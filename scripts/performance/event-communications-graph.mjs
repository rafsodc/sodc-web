#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { sha256 } from './event-communications-model.mjs';

export function auditGraph(graph) {
  const owners = {}, active = [], finished = new Set();
  const visit = file => {
    if (active.includes(file)) throw new Error(`static-cycle:${[...active.slice(active.indexOf(file)), file].join('->')}`);
    if (finished.has(file)) return;
    const asset = graph.assets[file];
    if (!asset) throw new Error(`unresolved-static-asset:${file}`);
    active.push(file);
    for (const dependency of asset.imports ?? []) visit(dependency);
    active.pop(); finished.add(file);
  };
  for (const [file, asset] of Object.entries(graph.assets)) {
    visit(file);
    for (const module of Object.keys(asset.modules ?? {})) {
      if (owners[module]) throw new Error(`duplicate-module-owner:${module}`);
      owners[module] = file;
    }
  }
  const totals = files => ({ requests: files.length,
    jsRequests: files.filter(file => graph.assets[file].kind === 'js').length,
    rawBytes: files.reduce((sum, file) => sum + graph.assets[file].rawBytes, 0),
    gzipBytes: files.reduce((sum, file) => sum + graph.assets[file].gzipBytes, 0) });
  return { modules: Object.keys(owners).sort(), moduleCount: Object.keys(owners).length, duplicateOwners: 0, staticCycles: 0,
    emittedJs: Object.values(graph.assets).filter(asset => asset.kind === 'js').length,
    groups: Object.fromEntries(['startup', 'initial', 'directCommunications', 'communicationsBeyondManagement'].map(name => [name, totals(graph.groups[name])])) };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw new Error('Usage: node scripts/performance/event-communications-graph.mjs <paired-assets-directory>');
  const directory = path.resolve(process.argv[2]);
  const build = JSON.parse(readFileSync(path.join(directory, 'build-report.json'))), graphs = {}, audits = {};
  for (const variant of ['baseline', 'candidate']) {
    const bytes = readFileSync(path.join(directory, `${variant}-graph.json`));
    if (sha256(bytes) !== build.variants[variant].graphSha256) throw new Error('graph-build-binding-mismatch');
    graphs[variant] = JSON.parse(bytes); audits[variant] = auditGraph(graphs[variant]);
  }
  const sameModuleSet = JSON.stringify(audits.baseline.modules) === JSON.stringify(audits.candidate.modules);
  const addedModules = audits.candidate.modules.filter(module => !audits.baseline.modules.includes(module));
  const removedModules = audits.baseline.modules.filter(module => !audits.candidate.modules.includes(module));
  const vendors = Object.fromEntries(['react-vendor', 'firebase-vendor', 'dataconnect-vendor', 'mui-vendor', 'mui-task', 'SafeMarkdown'].map(name => {
    const variants = Object.fromEntries(Object.entries(graphs).map(([variant, graph]) => {
      const assets = Object.entries(graph.assets).filter(([file]) => file.startsWith(`assets/${name}-`) && file.endsWith('.js'));
      if (assets.length !== 1) throw new Error('missing-or-duplicate-shared-chunk');
      return [variant, { file: assets[0][0], sha256: assets[0][1].sha256, gzipBytes: assets[0][1].gzipBytes }];
    }));
    return [name, { ...variants, identical: variants.baseline.sha256 === variants.candidate.sha256 }];
  }));
  const groups = Object.fromEntries(Object.keys(audits.baseline.groups).map(name => [name, { baseline: audits.baseline.groups[name], candidate: audits.candidate.groups[name],
    delta: Object.fromEntries(Object.entries(audits.baseline.groups[name]).map(([key, value]) => [key, audits.candidate.groups[name][key] - value])) }]));
  for (const audit of Object.values(audits)) delete audit.modules;
  process.stdout.write(JSON.stringify({ schema: 'sodc-event-communications-graph-audit/v1', buildReportSha256: sha256(readFileSync(path.join(directory, 'build-report.json'))),
    scriptSha256: sha256(readFileSync(fileURLToPath(import.meta.url))), sameModuleSet, addedModules, removedModules, audits, vendors, groups }, null, 2) + '\n');
}

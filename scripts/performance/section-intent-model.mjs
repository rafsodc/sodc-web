import { createHash } from 'node:crypto';
import { existsSync, lstatSync, readFileSync, readdirSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export const sha256 = value => createHash('sha256').update(value).digest('hex');
export const sectionModule = 'src/features/sections/components/SectionDetail.tsx';
export const homeModule = 'src/features/welcome/components/MemberWelcomePage.tsx';
export const journeys = Object.freeze(['cold-idle', 'hover', 'keyboard-focus', 'click-only', 'mouse-down', 'touch', 'abandon-short', 'abandon-long']);
export function assertFreshOutput(root, output) {
  const parent = path.join(root, '.firebase');
  if (!output.startsWith(parent + path.sep) || existsSync(output)) throw new Error('output-must-be-new-directory-under-candidate-firebase');
  let cursor = path.dirname(output);
  while (cursor !== root) {
    if (existsSync(cursor) && (!lstatSync(cursor).isDirectory() || lstatSync(cursor).isSymbolicLink())) throw new Error('output-ancestor-must-be-real-directory');
    cursor = path.dirname(cursor);
  }
}
export async function reserveReportOutput(root, output, initial) {
  assertFreshOutput(root, output);
  await mkdir(path.dirname(output), { recursive: true });
  // Both simultaneous invocations can pass the initial guard. Only the one
  // which exclusively creates the file may ever persist subsequent samples.
  await writeFile(output, initial, { flag: 'wx' });
}
export function sourceSnapshot(directory) {
  const files = ['index.html', 'package.json', 'package-lock.json', 'vite.config.ts', ...readdirSync(directory).filter(file => /^tsconfig.*\.json$/.test(file))];
  for (const file of ['scripts/build/chunk-graph.mjs', 'scripts/build/chunk-graph.d.mts']) {
    try { readFileSync(path.join(directory, file)); files.push(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  const walk = relative => {
    for (const entry of readdirSync(path.join(directory, relative), { withFileTypes: true })) {
      const next = `${relative}/${entry.name}`;
      if (entry.isDirectory()) { if (!['__tests__', 'test-utils'].includes(entry.name)) walk(next); }
      else if (!/\.(test|spec)\./.test(entry.name)) files.push(next);
    }
  };
  walk('src');
  const hashes = Object.fromEntries(files.sort().map(file => [file, sha256(readFileSync(path.join(directory, file)))]));
  return { sha256: sha256(JSON.stringify(hashes)), files: hashes };
}
export function owner(graph, module) {
  const found = Object.keys(graph.assets).filter(file => Object.hasOwn(graph.assets[file].modules ?? {}, module));
  if (found.length !== 1) throw new Error(`module-owner:${module}:${found.length}`);
  return found[0];
}
export function closure(graph, roots) {
  const found = new Set();
  const visit = file => {
    if (found.has(file)) return;
    const asset = graph.assets[file];
    if (!asset) throw new Error(`unresolved-asset:${file}`);
    found.add(file);
    for (const item of [...(asset.imports ?? []), ...(asset.css ?? []), ...(asset.linkedAssets ?? [])]) visit(item);
  };
  roots.forEach(visit);
  return [...found].sort();
}
export function validateAssetBinding(graph, files) {
  for (const [file, asset] of Object.entries(graph.assets)) {
    if (files[file] !== asset.sha256) throw new Error(`asset-graph-mismatch:${file}`);
  }
  if (!graph.entries?.length || graph.entries.some(file => !graph.assets[file]?.entry)) throw new Error('invalid-entries');
  closure(graph, Object.keys(graph.assets));
}
export function graphGroups(graph) {
  const startup = closure(graph, graph.entries);
  const home = closure(graph, [...graph.entries, owner(graph, homeModule)]);
  const section = closure(graph, [owner(graph, sectionModule)]);
  return { startup, home, sectionBeyondHome: section.filter(file => !home.includes(file)), sectionOwner: owner(graph, sectionModule) };
}
export function resourceTotals(resources) {
  const assets = resources.filter(item => item.path.startsWith('/assets/'));
  return { requests: assets.length, uniquePaths: [...new Set(assets.map(item => item.path))].sort(),
    encodedBodyBytes: assets.reduce((sum, item) => sum + item.encodedBodySize, 0),
    decodedBodyBytes: assets.reduce((sum, item) => sum + item.decodedBodySize, 0),
    transferBytes: assets.reduce((sum, item) => sum + item.transferSize, 0) };
}
export const median = values => {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
export function summarize(samples, profiles, selectedJourneys) {
  const result = [];
  for (const profile of profiles) for (const journey of selectedJourneys) {
    const maps = { baseline: new Map(), candidate: new Map() };
    for (const sample of samples.filter(item => item.profile === profile && item.journey === journey && item.status === 'passed')) {
      if (!Object.hasOwn(maps, sample.variant) || !Number.isInteger(sample.pair) || sample.pair < 1) throw new Error('invalid-pair');
      if (maps[sample.variant].has(sample.pair)) throw new Error('duplicate-pair');
      maps[sample.variant].set(sample.pair, sample);
    }
    const pairIds = [...maps.baseline.keys()].filter(pair => maps.candidate.has(pair)).sort((a, b) => a - b);
    const row = { profile, journey, baselineSamples: maps.baseline.size, candidateSamples: maps.candidate.size, pairedSamples: pairIds.length, pairIds,
      unmatchedPairs: Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, [...map.keys()].filter(pair => !pairIds.includes(pair)).sort((a, b) => a - b)])), metrics: {} };
    for (const metric of ['coldReadyMs', 'clickToReadyMs', 'intentToReadyMs', 'observedLeadMs', 'coldAssetBytes', 'intentAssetBytes', 'activationAssetBytes', 'totalAssetBytes', 'intentAssetRequests']) {
      const values = Object.fromEntries(Object.entries(maps).map(([name, map]) => [name, new Map([...map].filter(([, sample]) => sample.metrics[metric] != null).map(([pair, sample]) => {
        const value = sample.metrics[metric];
        if (!Number.isFinite(value) || value < 0) throw new Error('invalid-metric');
        return [pair, value];
      }))]));
      const matching = pairIds.filter(pair => values.baseline.has(pair) && values.candidate.has(pair));
      const differences = matching.map(pair => values.candidate.get(pair) - values.baseline.get(pair));
      row.metrics[metric] = { baselineMedian: median([...values.baseline.values()]), candidateMedian: median([...values.candidate.values()]),
        baselineSamples: values.baseline.size, candidateSamples: values.candidate.size, pairedSamples: matching.length, pairIds: matching,
        pairedDifferenceMedian: median(differences), pairedDifferences: differences };
    }
    result.push(row);
  }
  return result;
}

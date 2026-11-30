#!/usr/bin/env node
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { assertFreshOutput, graphGroups, sha256, sourceSnapshot } from './event-communications-model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const options = {};
for (let index = 0; index < args.length; index += 2) {
  if (!['--baseline-directory', '--baseline-ref', '--output'].includes(args[index]) || !args[index + 1] || args[index + 1].startsWith('--')) throw new Error('Usage: node scripts/performance/event-communications-build.mjs --baseline-directory <clean-installed-checkout> --baseline-ref <commit> --output <assets-directory>');
  options[args[index].slice(2)] = args[index + 1];
}
if (!options['baseline-directory'] || !options['baseline-ref'] || !options.output) throw new Error('baseline-directory, baseline-ref and output required');
if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('Use Node 24 for paired measurements');
const baseline = realpathSync(options['baseline-directory']);
const output = path.resolve(options.output);
assertFreshOutput(root, output);
const git = (directory, ...values) => execFileSync('git', values, { cwd: directory, encoding: 'utf8' }).trim();
const expectedCommit = git(root, 'rev-parse', `${options['baseline-ref']}^{commit}`);
if (git(baseline, 'rev-parse', 'HEAD') !== expectedCommit || git(baseline, 'status', '--porcelain', '--untracked-files=no')) throw new Error('baseline-must-be-exact-clean-ref');
for (const directory of [baseline, root]) {
  // A real install is necessary: a node_modules symlink can make Rollup build
  // candidate generated SDK modules into the purported baseline.
  if (realpathSync(path.join(directory, 'node_modules')) !== path.join(directory, 'node_modules')) throw new Error('symlinked-node-modules');
  if (realpathSync(path.join(directory, 'node_modules/@dataconnect/generated')) !== path.join(directory, 'src/dataconnect-generated')) throw new Error('generated-sdk-not-local-to-variant');
}
if (readFileSync(path.join(baseline, 'package-lock.json'), 'utf8') !== readFileSync(path.join(root, 'package-lock.json'), 'utf8')) throw new Error('lockfiles-differ');
const inputs = ['scripts/performance/event-communications-build.mjs', 'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs'];
const harness = Object.fromEntries(inputs.map(file => [file, sha256(readFileSync(path.join(root, file)))]));
const before = { baseline: sourceSnapshot(baseline), candidate: sourceSnapshot(root) };
const emptyEnv = mkdtempSync(path.join(tmpdir(), 'sodc-event-communications-env-'));
for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];
const inertConfig = {
  VITE_FIREBASE_API_KEY: 'bundle-measurement-public-placeholder', VITE_FIREBASE_AUTH_DOMAIN: 'bundle-measurement.invalid',
  VITE_FIREBASE_PROJECT_ID: 'bundle-measurement', VITE_FIREBASE_STORAGE_BUCKET: 'bundle-measurement.invalid',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789000', VITE_FIREBASE_APP_ID: '1:123456789000:web:bundle-measurement',
  VITE_FIREBASE_MEASUREMENT_ID: 'G-MEASUREMENT', VITE_RECAPTCHA_SITE_KEY: 'bundle-measurement-placeholder', VITE_USE_FIREBASE_EMULATORS: 'false',
};
const report = { schema: 'sodc-event-communications-build/v1', createdAt: new Date().toISOString(), node: process.versions.node,
  vite: JSON.parse(readFileSync(path.join(root, 'node_modules/vite/package.json'), 'utf8')).version, harness, variants: {} };
try {
  mkdirSync(output, { recursive: true });
  for (const [variant, directory] of [['baseline', baseline], ['candidate', root]]) {
    const commit = git(directory, 'rev-parse', 'HEAD');
    process.env.GITHUB_SHA = commit;
    let assets;
    await build({ root: directory, configFile: path.join(directory, 'vite.config.ts'), mode: 'production', envDir: emptyEnv, logLevel: 'warn',
      define: Object.fromEntries(Object.entries(inertConfig).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
      build: { outDir: path.join(output, variant), emptyOutDir: true },
      plugins: [{ name: 'event-communications-final-graph', enforce: 'post', writeBundle(_options, bundle) {
        assets = Object.fromEntries(Object.entries(bundle).map(([file, asset]) => {
          const bytes = asset.type === 'chunk' ? Buffer.from(asset.code) : Buffer.from(asset.source);
          return [file, { kind: asset.type === 'chunk' ? 'js' : file.endsWith('.css') ? 'css' : 'other', rawBytes: bytes.length,
            gzipBytes: gzipSync(bytes, { level: 9 }).length, sha256: sha256(bytes), ...(asset.type === 'chunk' ? {
              entry: asset.isEntry, imports: asset.imports, dynamicImports: asset.dynamicImports,
              css: [...(asset.viteMetadata?.importedCss ?? [])], linkedAssets: [...(asset.viteMetadata?.importedAssets ?? [])],
              modules: Object.fromEntries(Object.entries(asset.modules).map(([id, module]) => {
                const normalized = id.replaceAll('\\', '/');
                const packageIndex = normalized.lastIndexOf('/node_modules/');
                const name = packageIndex >= 0 ? normalized.slice(packageIndex + 1) : normalized.startsWith(directory + '/') ? normalized.slice(directory.length + 1) : normalized;
                return [name, { renderedLength: module.renderedLength }];
              })),
            } : {}) }];
        }));
      } }],
    });
    if (!assets) throw new Error('missing-final-graph');
    for (const [file, asset] of Object.entries(assets)) if (sha256(readFileSync(path.join(output, variant, file))) !== asset.sha256) throw new Error(`final-asset-changed:${variant}:${file}`);
    if (sourceSnapshot(directory).sha256 !== before[variant].sha256) throw new Error(`source-changed:${variant}`);
    const graph = { source: before[variant], commit, commitRole: variant === 'baseline' ? 'Exact clean source commit' : 'Checkout HEAD; source hash identifies measured working tree',
      dirty: Boolean(git(directory, 'status', '--porcelain', '--untracked-files=no')), entries: Object.keys(assets).filter(file => assets[file].entry), assets };
    if (graph.entries.length !== 1) throw new Error('expected-one-app-entry');
    graph.groups = graphGroups(graph);
    if (variant === 'candidate' && graph.groups.initial.includes(graph.groups.communicationsOwner)) throw new Error('communications-not-deferred-from-event-management');
    writeFileSync(path.join(output, `${variant}-graph.json`), JSON.stringify(graph, null, 2) + '\n');
    const totals = files => Object.fromEntries(['js', 'css', 'other'].map(kind => [kind, files.filter(file => assets[file].kind === kind).reduce((total, file) => ({ assets: total.assets + 1, rawBytes: total.rawBytes + assets[file].rawBytes, gzipBytes: total.gzipBytes + assets[file].gzipBytes }), { assets: 0, rawBytes: 0, gzipBytes: 0 })]));
    report.variants[variant] = { commit, sourceSha256: graph.source.sha256, graphSha256: sha256(readFileSync(path.join(output, `${variant}-graph.json`))),
      startup: totals(graph.groups.startup), eventManagement: totals(graph.groups.initial), communicationsBeyondManagement: totals(graph.groups.communicationsBeyondManagement), directCommunications: totals(graph.groups.directCommunications), groups: graph.groups };
  }
  for (const [variant, directory] of [['baseline', baseline], ['candidate', root]]) if (sourceSnapshot(directory).sha256 !== before[variant].sha256) throw new Error(`source-changed:${variant}`);
  for (const [file, hash] of Object.entries(harness)) if (sha256(readFileSync(path.join(root, file))) !== hash) throw new Error(`harness-changed:${file}`);
  report.completedAt = new Date().toISOString();
  writeFileSync(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ output, variants: report.variants }) + '\n');
} finally { rmSync(emptyEnv, { recursive: true, force: true }); }

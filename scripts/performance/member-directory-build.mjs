#!/usr/bin/env node
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { sourceSnapshot as applicationSnapshot } from './event-communications-model.mjs';
import { assertFreshOutput, sha256, sourceSnapshot } from './member-directory-model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const base = '6ec8bce28feb9888a63d40fa066b36f01b8f696d';
if (process.argv.length !== 4 || process.argv[2] !== '--output') throw new Error('Usage: node scripts/performance/member-directory-build.mjs --output <new-assets-directory>');
if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('node-24-required');
const output = path.resolve(process.argv[3]);
assertFreshOutput(root, output);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const applicationPaths = ['src', 'public', 'functions', 'dataconnect', 'index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.app.json', 'tsconfig.node.json', 'tsconfig.json', 'scripts/build'];
if (git('diff', '--name-only', base, '--', ...applicationPaths)) throw new Error('application-must-remain-at-reviewed-6ec8bce2');
if (git('ls-files', '--others', '--exclude-standard', '--', 'src', 'public', 'functions', 'dataconnect')) throw new Error('untracked-application-input');
if (realpathSync(path.join(root, 'node_modules')) !== path.join(root, 'node_modules') ||
  realpathSync(path.join(root, 'node_modules/@dataconnect/generated')) !== path.join(root, 'src/dataconnect-generated')) throw new Error('local-nonsymlinked-install-required');
const before = sourceSnapshot(root);
const harnessFiles = ['scripts/performance/member-directory-build.mjs', 'scripts/performance/member-directory-browser.mjs',
  'scripts/performance/member-directory-model.mjs', 'scripts/performance/event-communications-model.mjs',
  'scripts/performance/section-intent-model.mjs', 'e2e/performance/member-directory/fixture.mjs'];
const harness = Object.fromEntries(harnessFiles.map(file => [file, sha256(readFileSync(path.join(root, file)))]));
const emptyEnv = mkdtempSync(path.join(tmpdir(), 'sodc-member-directory-env-'));
for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];
process.env.GITHUB_SHA = base;
const inertConfig = {
  VITE_FIREBASE_API_KEY: 'bundle-measurement-public-placeholder', VITE_FIREBASE_AUTH_DOMAIN: 'bundle-measurement.invalid',
  VITE_FIREBASE_PROJECT_ID: 'bundle-measurement', VITE_FIREBASE_STORAGE_BUCKET: 'bundle-measurement.invalid',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789000', VITE_FIREBASE_APP_ID: '1:123456789000:web:bundle-measurement',
  VITE_FIREBASE_MEASUREMENT_ID: 'G-MEASUREMENT', VITE_RECAPTCHA_SITE_KEY: 'bundle-measurement-placeholder', VITE_USE_FIREBASE_EMULATORS: 'false',
};
mkdirSync(path.dirname(output), { recursive: true });
mkdirSync(output); // Exclusive: never replace another build or its evidence.
const report = { schema: 'sodc-member-directory-build/v1', status: 'building', appBase: base, checkoutHead: git('rev-parse', 'HEAD'),
  createdAt: new Date().toISOString(), node: process.versions.node, source: before, harness, applicationSource: applicationSnapshot(root), appSourceUnchangedFromBase: true, transformations: {common:'Only Functions SDK URL wired to the page loopback origin; no application optimization.'} };
writeFileSync(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
try {
  let assets, configurationTransforms = 0;
  await build({ root, configFile: path.join(root, 'vite.config.ts'), mode: 'production', envDir: emptyEnv, logLevel: 'warn',
    define: Object.fromEntries(Object.entries(inertConfig).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
    build: { outDir: path.join(output, 'app'), emptyOutDir: true },
    plugins: [{ name: 'member-directory-native-loopback', enforce: 'pre', transform(code, id) {
      if (id !== path.join(root, 'src/config/firebase.ts')) return;
      const needle = 'export const functions = getFunctions(firebaseApp, "europe-west2");';
      if (code.split(needle).length !== 2) throw new Error('configuration-transform-source-mismatch');
      configurationTransforms++;
      return code.replace(needle, needle + '\nif (window.location.protocol !== "http:" || window.location.hostname !== "127.0.0.1" || !window.location.port) throw new Error("loopback-experiment-required");\nconnectFunctionsEmulator(functions, "127.0.0.1", Number(window.location.port));');
    } }, { name: 'member-directory-final-graph', enforce: 'post', writeBundle(_options, bundle) {
      assets = Object.fromEntries(Object.entries(bundle).map(([file, asset]) => {
        const bytes = asset.type === 'chunk' ? Buffer.from(asset.code) : Buffer.from(asset.source);
        return [file, { kind: asset.type === 'chunk' ? 'js' : file.endsWith('.css') ? 'css' : 'other', rawBytes: bytes.length,
          gzipBytes: gzipSync(bytes, { level: 9 }).length, sha256: sha256(bytes), ...(asset.type === 'chunk' ? {
            entry: asset.isEntry, imports: asset.imports, dynamicImports: asset.dynamicImports,
            css: [...(asset.viteMetadata?.importedCss ?? [])], linkedAssets: [...(asset.viteMetadata?.importedAssets ?? [])],
            modules: Object.fromEntries(Object.entries(asset.modules).map(([id, module]) => {
              const normalized = id.replaceAll('\\', '/'), index = normalized.lastIndexOf('/node_modules/');
              const name = index >= 0 ? normalized.slice(index + 1) : normalized.startsWith(root + '/') ? normalized.slice(root.length + 1) : normalized;
              return [name, { renderedLength: module.renderedLength }];
            })),
          } : {}) }];
      }));
    } }],
  });
  if (!assets || configurationTransforms !== 1) throw new Error('missing-graph-or-exact-transport-transform');
  for (const [file, asset] of Object.entries(assets)) if (sha256(readFileSync(path.join(output, 'app', file))) !== asset.sha256) throw new Error('final-asset-changed:' + file);
  const graph = { schema: 'sodc-member-directory-graph/v1', appBase: base, source: before, configurationTransforms,
    entries: Object.keys(assets).filter(file => assets[file].entry), assets };
  if (graph.entries.length !== 1) throw new Error('expected-one-app-entry');
  if (sourceSnapshot(root).sha256 !== before.sha256 || git('diff', '--name-only', base, '--', ...applicationPaths)) throw new Error('source-changed-during-build');
  for (const [file, expected] of Object.entries(harness)) if (sha256(readFileSync(path.join(root, file))) !== expected) throw new Error('harness-changed-during-build:' + file);
  writeFileSync(path.join(output, 'app-graph.json'), JSON.stringify(graph, null, 2) + '\n', { flag: 'wx' });
  Object.assign(report, { status: 'built', completedAt: new Date().toISOString(), graphSha256: sha256(readFileSync(path.join(output, 'app-graph.json'))),
    vite: JSON.parse(readFileSync(path.join(root, 'node_modules/vite/package.json'))).version });
  writeFileSync(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
  process.stdout.write(JSON.stringify({ output, status: report.status, appBase: base, sourceSha256: before.sha256, graphSha256: report.graphSha256 }) + '\n');
} catch (error) {
  Object.assign(report, { status: 'failed', failure: error.message, failedAt: new Date().toISOString() });
  writeFileSync(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
  throw error;
} finally { rmSync(emptyEnv, { recursive: true, force: true }); }

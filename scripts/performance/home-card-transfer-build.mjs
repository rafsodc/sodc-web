#!/usr/bin/env node
import process from 'node:process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { build } from 'vite';
import { assertFreshOutput, sha256, sourceSnapshot } from './home-card-transfer-model.mjs';
import { sourceSnapshot as applicationSnapshot } from './event-communications-model.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const appBase = '6ec8bce28feb9888a63d40fa066b36f01b8f696d';
if (process.argv.length !== 4 || process.argv[2] !== '--output') throw new Error('Usage: node scripts/performance/home-card-transfer-build.mjs --output <new-directory>');
if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('node-24-required');
const output = path.resolve(process.argv[3]);
assertFreshOutput(root, output);
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
const applicationPaths = ['src', 'public', 'functions', 'dataconnect', 'index.html', 'package.json', 'package-lock.json', 'vite.config.ts', 'tsconfig.app.json', 'tsconfig.node.json', 'tsconfig.json', 'scripts/build'];
const unchanged = () => {
  if (git('diff', '--name-only', appBase, '--', ...applicationPaths) ||
      git('ls-files', '--others', '--exclude-standard', '--', 'src', 'public', 'functions', 'dataconnect')) throw new Error('application-must-remain-at-reviewed-base');
};
unchanged();
if (realpathSync(path.join(root, 'node_modules')) !== path.join(root, 'node_modules') ||
    realpathSync(path.join(root, 'node_modules/@dataconnect/generated')) !== path.join(root, 'src/dataconnect-generated')) throw new Error('local-nonsymlinked-install-required');
const source = sourceSnapshot(root);
const inputFiles = ['scripts/performance/home-card-transfer-build.mjs', 'scripts/performance/home-card-transfer-browser.mjs',
  'scripts/performance/home-card-transfer-model.mjs', 'scripts/performance/home-history-model.mjs',
  'scripts/performance/event-communications-model.mjs', 'scripts/performance/section-intent-model.mjs',
  'e2e/performance/home-card-transfer/fixture.mjs', 'e2e/performance/home-card-transfer/prototype.ts',
  'e2e/performance/home-history/fixture.mjs', 'e2e/performance/startup/fixture.mjs'];
const hashInputs = () => Object.fromEntries(inputFiles.map(file => [file, sha256(readFileSync(path.join(root, file)))]));
const harness = hashInputs();
const emptyEnv = mkdtempSync(path.join(tmpdir(), 'sodc-home-card-env-'));
for (const key of Object.keys(process.env)) if (key.startsWith('VITE_')) delete process.env[key];
process.env.GITHUB_SHA = appBase;
const inertConfig = {
  VITE_FIREBASE_API_KEY: 'bundle-measurement-public-placeholder', VITE_FIREBASE_AUTH_DOMAIN: 'bundle-measurement.invalid',
  VITE_FIREBASE_PROJECT_ID: 'bundle-measurement', VITE_FIREBASE_STORAGE_BUCKET: 'bundle-measurement.invalid',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789000', VITE_FIREBASE_APP_ID: '1:123456789000:web:bundle-measurement',
  VITE_FIREBASE_MEASUREMENT_ID: 'G-MEASUREMENT', VITE_RECAPTCHA_SITE_KEY: 'bundle-measurement-placeholder', VITE_USE_FIREBASE_EMULATORS: 'false',
};
mkdirSync(path.dirname(output), { recursive: true });
mkdirSync(output);
const report = { schema: 'sodc-home-card-transfer-build/v1', status: 'building', appBase, source, harness,
  applicationSource: applicationSnapshot(root),
  checkoutHead: git('rev-parse', 'HEAD'), createdAt: new Date().toISOString(), node: process.versions.node, variants: {},
  transformations: {
    common: 'Functions SDK emulator URL on the page loopback origin only; all other config/SDK code unchanged.',
    candidate: 'Only the Home hook loader import points to the six-field distinct-cache prototype. No application or deployed endpoint files are edited.',
  } };
const writeReport = () => writeFileSync(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n');
writeFileSync(path.join(output, 'build-report.json'), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
try {
  for (const variant of ['baseline', 'candidate']) {
    const transformed = { configuration: 0, hook: 0 };
    let assets;
    await build({ root, configFile: path.join(root, 'vite.config.ts'), mode: 'production', envDir: emptyEnv, logLevel: 'warn',
      define: Object.fromEntries(Object.entries(inertConfig).map(([key, value]) => [`import.meta.env.${key}`, JSON.stringify(value)])),
      build: { outDir: path.join(output, variant), emptyOutDir: true },
      plugins: [{ name: 'home-card-transfer-isolated-prototype', enforce: 'pre', transform(code, id) {
        if (id === path.join(root, 'src/config/firebase.ts')) {
          const needle = 'export const functions = getFunctions(firebaseApp, "europe-west2");';
          if (code.split(needle).length !== 2) throw new Error('configuration-transform-source-mismatch');
          transformed.configuration++;
          return code.replace(needle, needle + '\nif (window.location.protocol !== "http:" || window.location.hostname !== "127.0.0.1" || !window.location.port) throw new Error("loopback-experiment-required");\nconnectFunctionsEmulator(functions, "127.0.0.1", Number(window.location.port));');
        }
        if (variant === 'candidate' && id === path.join(root, 'src/features/welcome/hooks/useUpcomingEventsForUser.ts')) {
          const needle = 'import { loadSectionEventSummaries } from "../../../shared/query/sectionEventSummaries";';
          if (code.split(needle).length !== 2) throw new Error('home-loader-transform-source-mismatch');
          transformed.hook++;
          return code.replace(needle, 'import { loadSectionEventSummaries } from ' + JSON.stringify(path.join(root, 'e2e/performance/home-card-transfer/prototype.ts')) + ';');
        }
      } }, { name: 'home-card-transfer-final-graph', enforce: 'post', writeBundle(_options, bundle) {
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
    if (!assets || transformed.configuration !== 1 || transformed.hook !== (variant === 'candidate' ? 1 : 0)) throw new Error('missing-or-duplicate-transform');
    for (const [file, asset] of Object.entries(assets)) if (sha256(readFileSync(path.join(output, variant, file))) !== asset.sha256) throw new Error('final-asset-changed:' + file);
    const graph = { schema: 'sodc-home-card-transfer-graph/v1', appBase, source, variant, transformed,
      entries: Object.keys(assets).filter(file => assets[file].entry), assets };
    if (graph.entries.length !== 1) throw new Error('expected-one-app-entry');
    const graphFile = path.join(output, variant + '-graph.json');
    writeFileSync(graphFile, JSON.stringify(graph, null, 2) + '\n', { flag: 'wx' });
    report.variants[variant] = { graphSha256: sha256(readFileSync(graphFile)), sourceSha256: source.sha256, transformed };
    writeReport();
  }
  unchanged();
  if (sourceSnapshot(root).sha256 !== source.sha256 || JSON.stringify(hashInputs()) !== JSON.stringify(harness)) throw new Error('inputs-changed-during-build');
  Object.assign(report, { status: 'built', completedAt: new Date().toISOString(), vite: JSON.parse(readFileSync(path.join(root, 'node_modules/vite/package.json'))).version });
  writeReport();
  process.stdout.write(JSON.stringify({ output, status: report.status, appBase, sourceSha256: source.sha256, variants: report.variants }) + '\n');
} catch (error) {
  Object.assign(report, { status: 'failed', failure: error.message, failedAt: new Date().toISOString() }); writeReport(); throw error;
} finally { rmSync(emptyEnv, { recursive: true, force: true }); }

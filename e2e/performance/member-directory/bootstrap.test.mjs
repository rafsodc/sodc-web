import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { fixture, installSyntheticTransport } from '../startup/fixture.mjs';

async function install(options) {
  const scripts = [], routes = [];
  await installSyntheticTransport({
    addInitScript: async (fn, args) => scripts.push({ fn, args }),
    route: async (...args) => routes.push(args),
    routeWebSocket: async () => {},
  }, 'http://127.0.0.1:1234', { synthetic: [], blocked: [] }, options);
  return { scripts, routes };
}
function execute(script) {
  const state = { storage: new Map(), raf: 0, observers: 0, listeners: 0 };
  const sandbox = {
    window: {}, document: { cookie: '', addEventListener: () => state.listeners++ },
    localStorage: { setItem: (key, value) => state.storage.set(key, value), removeItem: key => state.storage.delete(key) },
    requestAnimationFrame: () => state.raf++,
    PerformanceObserver: class { constructor() { state.observers++; } observe() {} },
    performance: { now: () => 0 },
  };
  runInNewContext(`(${script.fn.toString()})(args)`, { ...sandbox, args: script.args });
  return { ...state, window: sandbox.window, cookie: sandbox.document.cookie };
}
test('the default still installs the legacy observer, identity seed and cookie preference', async () => {
  const { scripts, routes } = await install({});
  assert.equal(scripts.length, 1); assert.ok(routes.length > 0);
  const state = execute(scripts[0]);
  assert.equal(state.raf, 1); assert.equal(state.observers, 3); assert.equal(state.listeners, 1);
  assert.ok(state.window.__startupReadiness); assert.ok(state.window.__startupObservations);
  assert.equal(state.storage.size, 1); assert.match(state.cookie, /sodc-cookie-preferences=rejected/);
});
test('an ordinary-member measurement can replace only the legacy observer', async () => {
  const { scripts, routes } = await install({ journey: 'member', deployment: 'measurement', administrator: false,
    offlineAuthIframe: true, observeReadiness: false });
  const state = execute(scripts[0]);
  assert.equal(state.raf, 0); assert.equal(state.observers, 0); assert.equal(state.listeners, 0);
  assert.deepEqual(Object.keys(state.window), []); assert.ok(routes.length > 0);
  assert.equal(state.storage.size, 1); assert.match(state.cookie, /sodc-cookie-preferences=rejected/);
  assert.equal(scripts[0].args.seed.uid, fixture.uid);
});
for (const options of [
  { observeReadiness: 'false' }, { observeReadiness: false },
  { observeReadiness: false, journey: 'admin', administrator: false },
  { observeReadiness: false, journey: 'member', administrator: false, deployment: 'recovery' },
]) test('unexpected observer opt-out profile fails before context setup: ' + JSON.stringify(options), async () => {
  let calls = 0;
  await assert.rejects(installSyntheticTransport({ addInitScript: async () => calls++, route: async () => calls++ },
    'http://127.0.0.1:1234', { synthetic: [], blocked: [] }, options), /unlisted-synthetic-readiness-observer-profile/);
  assert.equal(calls, 0);
});

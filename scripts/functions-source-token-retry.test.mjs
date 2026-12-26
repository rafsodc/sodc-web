import { describe, expect, it, vi } from "vitest";
import adapter from "./functions-source-token-retry.cjs";

const { installSourceTokenRetry } = adapter;

// The hash-pinned CLI scraper's state machine, with logging removed and a call
// counter added. Real-vendor compatibility is tested separately, offline.
class Scraper {
  constructor() {
    this.promise = new Promise(resolve => { this.resolve = resolve; });
    this.fetchState = "NONE";
    this.calls = 0;
    this.tokenValidDurationMs = 1_500_000;
  }
  abort() { this.resolve({ aborted: true }); }
  async getToken() {
    this.calls++;
    if (this.fetchState === "NONE") {
      this.fetchState = "FETCHING";
      return undefined;
    }
    if (this.fetchState === "FETCHING") {
      const result = await this.promise;
      if (result.aborted) {
        this.promise = new Promise(resolve => { this.resolve = resolve; });
        return undefined;
      }
      return result.token;
    }
    if (this.fetchState === "VALID") {
      const result = await this.promise;
      if (Date.now() >= this.expiry) {
        this.fetchState = "FETCHING";
        this.promise = new Promise(resolve => { this.resolve = resolve; });
        return undefined;
      }
      return result.token;
    }
    throw new Error("unexpected-fixture-state");
  }
  get poller() {
    return op => {
      if (op.metadata?.sourceToken || op.done) {
        this.resolve({ token: op.metadata?.sourceToken, aborted: false });
        this.fetchState = "VALID";
        this.expiry = Date.now() + this.tokenValidDurationMs;
      }
    };
  }
}

function fixture() {
  const seen = [], originalPromise = Promise.resolve("vendor-result");
  class Fabricator {
    createV2Function(...args) { seen.push({ method: "create", receiver: this, args }); return originalPromise; }
    updateV2Function(...args) { seen.push({ method: "update", receiver: this, args }); return originalPromise; }
  }
  installSourceTokenRetry(Fabricator);
  const instance = new Fabricator();
  const lease = (scraper, method = "updateV2Function") => {
    const endpoint = { id: "syntheticEndpoint" }, extra = { synthetic: true };
    const returned = instance[method](endpoint, scraper, extra);
    return { facade: seen.at(-1).args[1], returned, endpoint, extra, observation: seen.at(-1) };
  };
  return { instance, Fabricator, lease, originalPromise };
}

const ready = (facade, value = "synthetic-image-token") => facade.poller({ done: true, metadata: { sourceToken: value } });
const flush = async () => { await Promise.resolve(); await Promise.resolve(); };
async function immediateWithoutToken(facade) {
  let settled = false, result;
  const pending = facade.getToken().then(value => { settled = true; result = value; });
  try {
    await flush();
    expect(settled, "the producer must not wait for its own source token").toBe(true);
    expect(result).toBeUndefined();
  } finally {
    // A broken adapter must fail an assertion rather than leave a hanging test.
    if (!settled) { ready(facade); await pending; }
  }
}

describe("scoped source-token retry adapter", () => {
  it.each(["createV2Function", "updateV2Function"])("returns %s's original promise with its receiver and other arguments intact", method => {
    const current = fixture(), scraper = new Scraper(), originalGetToken = scraper.getToken, originalAbort = scraper.abort;
    const { returned, endpoint, extra, observation } = current.lease(scraper, method);
    expect(returned).toBe(current.originalPromise);
    expect(observation.receiver).toBe(current.instance);
    expect(observation.args[0]).toBe(endpoint);
    expect(observation.args[2]).toBe(extra);
    expect(observation.args).toHaveLength(3);
    expect(observation.args[1]).not.toBe(scraper);
    expect(scraper.getToken).toBe(originalGetToken);
    expect(scraper.abort).toBe(originalAbort);
  });

  it.each(["createV2Function", "updateV2Function"])("lets only %s's producer retry proceed without waiting for itself", async method => {
    const current = fixture(), scraper = new Scraper();
    const { facade } = current.lease(scraper, method);
    await immediateWithoutToken(facade);
    expect(scraper.calls).toBe(1);
    expect(scraper.fetchState).toBe("FETCHING");
    const pending = scraper.promise;
    await immediateWithoutToken(facade);
    await immediateWithoutToken(facade);
    expect(scraper.calls).toBe(1);
    expect(scraper.promise).toBe(pending);
  });

  it("keeps a sibling waiting until polling publishes the source token", async () => {
    const current = fixture(), scraper = new Scraper();
    const producer = current.lease(scraper).facade, sibling = current.lease(scraper).facade;
    await producer.getToken();
    let settled = false;
    const waiting = sibling.getToken().then(value => { settled = true; return value; });
    await flush();
    expect(settled).toBe(false);
    expect(scraper.calls).toBe(2);
    await immediateWithoutToken(producer);
    expect(settled).toBe(false);
    expect(scraper.calls).toBe(2);
    ready(producer);
    expect(await waiting).toBe("synthetic-image-token");
    expect(await producer.getToken()).toBe("synthetic-image-token");
    expect(await sibling.getToken()).toBe("synthetic-image-token");
  });

  it("keeps create and update producers on the same shared scraper", async () => {
    const current = fixture(), scraper = new Scraper();
    const producer = current.lease(scraper, "createV2Function").facade;
    const sibling = current.lease(scraper, "updateV2Function").facade;
    await producer.getToken();
    let settled = false;
    const waiting = sibling.getToken().then(value => { settled = true; return value; });
    await flush();
    expect(settled).toBe(false);
    await immediateWithoutToken(producer);
    ready(producer);
    expect(await waiting).toBe("synthetic-image-token");
    expect(scraper.calls).toBe(2);
  });

  it("preserves cached token reuse rather than treating a completed poll as a producer retry", async () => {
    const current = fixture(), scraper = new Scraper(), { facade } = current.lease(scraper);
    await facade.getToken();
    ready(facade);
    expect(await facade.getToken()).toBe("synthetic-image-token");
    expect(await facade.getToken()).toBe("synthetic-image-token");
    expect(scraper.calls).toBe(3);
  });

  it("delegates a completed operation with no token to the original VALID branch", async () => {
    const current = fixture(), scraper = new Scraper(), { facade } = current.lease(scraper);
    await facade.getToken();
    facade.poller({ done: true });
    expect(scraper.fetchState).toBe("VALID");
    await immediateWithoutToken(facade);
    await immediateWithoutToken(facade);
    expect(scraper.calls).toBe(3);
  });

  it("waits for a replacement promise instead of reusing ownership from an old generation", async () => {
    const current = fixture(), scraper = new Scraper(), { facade } = current.lease(scraper);
    await facade.getToken();
    const old = scraper.promise;
    scraper.promise = new Promise(resolve => { scraper.resolve = resolve; });
    expect(scraper.promise).not.toBe(old);
    let settled = false;
    const waiting = facade.getToken().then(value => { settled = true; return value; });
    await flush();
    expect(settled).toBe(false);
    expect(scraper.calls).toBe(2);
    ready(facade, "synthetic-replacement-token");
    expect(await waiting).toBe("synthetic-replacement-token");
  });

  it("takes ownership of the new pending promise after token expiry", async () => {
    const current = fixture(), scraper = new Scraper(), { facade } = current.lease(scraper);
    await facade.getToken();
    ready(facade);
    const old = scraper.promise;
    scraper.expiry = Date.now() - 1;
    await immediateWithoutToken(facade);
    expect(scraper.promise).not.toBe(old);
    expect(scraper.fetchState).toBe("FETCHING");
    expect(scraper.calls).toBe(2);
    await immediateWithoutToken(facade);
    expect(scraper.calls).toBe(2);
    ready(facade, "synthetic-renewed-token");
    expect(await facade.getToken()).toBe("synthetic-renewed-token");
  });

  it.each([["createV2Function", "updateV2Function"], ["updateV2Function", "createV2Function"]])("invalidates %s ownership when %s aborts the shared promise", async (producerMethod, abortMethod) => {
    const current = fixture(), scraper = new Scraper();
    const producer = current.lease(scraper, producerMethod).facade, sibling = current.lease(scraper, abortMethod).facade;
    await producer.getToken();
    const old = scraper.promise;
    sibling.abort();
    await immediateWithoutToken(producer);
    expect(scraper.calls).toBe(2);
    expect(scraper.promise).not.toBe(old);
    await immediateWithoutToken(producer);
    expect(scraper.calls).toBe(2);
    ready(producer, "synthetic-after-abort-token");
    expect(await producer.getToken()).toBe("synthetic-after-abort-token");
  });

  it("does not claim an aborted promise when abort occurs before the first facade continuation", async () => {
    const current = fixture(), scraper = new Scraper();
    const producer = current.lease(scraper).facade, sibling = current.lease(scraper).facade;
    const acquiring = producer.getToken();
    const aborted = scraper.promise;
    sibling.abort();
    expect(await acquiring).toBeUndefined();
    expect(scraper.promise).toBe(aborted);
    await immediateWithoutToken(producer);
    expect(scraper.calls).toBe(2);
    expect(scraper.promise).not.toBe(aborted);
    await immediateWithoutToken(producer);
    expect(scraper.calls).toBe(2);
  });

  it("lets an aborted waiter own the new promise rather than stranding its next retry", async () => {
    const current = fixture(), scraper = new Scraper();
    const producer = current.lease(scraper).facade, sibling = current.lease(scraper).facade;
    await producer.getToken();
    const old = scraper.promise, waiting = sibling.getToken();
    producer.abort();
    expect(await waiting).toBeUndefined();
    expect(scraper.promise).not.toBe(old);
    await immediateWithoutToken(sibling);
    expect(scraper.calls).toBe(2);
    ready(sibling);
    expect(await producer.getToken()).toBe("synthetic-image-token");
  });

  it("handles a second abort between an awakened waiter's reset and its facade continuation", async () => {
    const current = fixture(), scraper = new Scraper();
    const producer = current.lease(scraper).facade, sibling = current.lease(scraper).facade;
    await producer.getToken();
    const waiting = sibling.getToken();
    producer.abort();
    queueMicrotask(() => producer.abort());
    expect(await waiting).toBeUndefined();
    const abortedReplacement = scraper.promise;
    await immediateWithoutToken(sibling);
    expect(scraper.promise).not.toBe(abortedReplacement);
    expect(scraper.calls).toBe(3);
    await immediateWithoutToken(sibling);
    expect(scraper.calls).toBe(3);
    ready(sibling);
    expect(await producer.getToken()).toBe("synthetic-image-token");
  });

  it("preserves the vendor's multiple producers after abort without making siblings bypass their first wait", async () => {
    const current = fixture(), scraper = new Scraper();
    const producer = current.lease(scraper).facade, first = current.lease(scraper).facade, second = current.lease(scraper).facade;
    await producer.getToken();
    const waiting = [first.getToken(), second.getToken()];
    producer.abort();
    expect(await Promise.all(waiting)).toEqual([undefined, undefined]);
    const calls = scraper.calls;
    await immediateWithoutToken(first);
    await immediateWithoutToken(second);
    expect(scraper.calls).toBe(calls);
    ready(first);
    expect(await second.getToken()).toBe("synthetic-image-token");
  });

  it("does not share producer ownership across scraper instances", async () => {
    const current = fixture(), first = new Scraper(), second = new Scraper();
    const one = current.lease(first).facade, two = current.lease(second).facade;
    await immediateWithoutToken(one);
    await immediateWithoutToken(two);
    await immediateWithoutToken(one);
    await immediateWithoutToken(two);
    expect(first.calls).toBe(1);
    expect(second.calls).toBe(1);
    ready(one, "synthetic-one");
    ready(two, "synthetic-two");
    expect(await one.getToken()).toBe("synthetic-one");
    expect(await two.getToken()).toBe("synthetic-two");
  });

  it("preserves a source-token rejection object", async () => {
    const current = fixture(), scraper = new Scraper(), failure = new Error("synthetic-failure");
    scraper.getToken = vi.fn(async () => { throw failure; });
    const { facade } = current.lease(scraper);
    await expect(facade.getToken()).rejects.toBe(failure);
    expect(scraper.getToken).toHaveBeenCalledOnce();
  });

  it("preserves synchronous vendor method errors and the original call receiver", () => {
    const failure = new Error("synthetic-vendor-failure");
    class Fabricator {
      createV2Function() { throw failure; }
      updateV2Function() { throw failure; }
    }
    installSourceTokenRetry(Fabricator);
    expect(() => new Fabricator().createV2Function({}, new Scraper())).toThrow(failure);
    expect(() => new Fabricator().updateV2Function({}, new Scraper())).toThrow(failure);
  });

  it("rejects missing contracts and duplicate installation", () => {
    expect(() => installSourceTokenRetry(null)).toThrow("functions-source-token-adapter-invalid");
    expect(() => installSourceTokenRetry(class {})).toThrow("functions-source-token-adapter-invalid");
    const current = fixture();
    expect(() => installSourceTokenRetry(current.Fabricator)).toThrow("functions-source-token-adapter-invalid");
    expect(() => current.lease({})).toThrow("functions-source-token-adapter-invalid");
  });
});

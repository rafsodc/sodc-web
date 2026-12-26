"use strict";
// Adapter for the hash-pinned Firebase CLI 15.22.3 SourceTokenScraper contract.
// Never edit vendor files, add requests, or change queue retries/backoff/concurrency.
const installed = new WeakSet();

function installSourceTokenRetry(Fabricator) {
  if (typeof Fabricator !== "function" || !Fabricator.prototype ||
    ["createV2Function", "updateV2Function"].some(name => typeof Fabricator.prototype[name] !== "function") || installed.has(Fabricator)) {
    throw new Error("functions-source-token-adapter-invalid");
  }
  const aborted = new WeakMap();
  function facade(scraper) {
    if (!scraper || typeof scraper.getToken !== "function" || typeof scraper.abort !== "function") {
      throw new Error("functions-source-token-adapter-invalid");
    }
    let promises = aborted.get(scraper);
    if (!promises) { promises = new WeakSet(); aborted.set(scraper, promises); }
    let ownedPromise;
    return {
      async getToken() {
        // Only a producer's own queued retry may proceed without its token.
        // Siblings still await the original shared scraper. A replaced promise
        // (expiry/reset) or abort invalidates this producer's ownership.
        if (ownedPromise !== undefined && scraper.fetchState === "FETCHING" && ownedPromise === scraper.promise && !promises.has(ownedPromise)) return undefined;
        const token = await scraper.getToken();
        if (token === undefined && scraper.fetchState === "FETCHING" && !promises.has(scraper.promise)) ownedPromise = scraper.promise;
        else ownedPromise = undefined;
        return token;
      },
      get poller() { return scraper.poller; },
      abort() { promises.add(scraper.promise); return scraper.abort(); },
    };
  }
  for (const name of ["createV2Function", "updateV2Function"]) {
    const original = Fabricator.prototype[name];
    Fabricator.prototype[name] = function (endpoint, scraper, ...args) {
      // Return the vendor Promise directly; only its scraper argument is scoped.
      return Reflect.apply(original, this, [endpoint, facade(scraper), ...args]);
    };
  }
  installed.add(Fabricator);
}

module.exports = { installSourceTokenRetry };

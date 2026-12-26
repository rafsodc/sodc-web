import {afterAll, beforeAll, beforeEach, describe, expect, it, vi} from "vitest";
import http from "node:http";
import express from "express";
import {gzipSync, gunzipSync} from "node:zlib";
import type {HttpsFunction} from "firebase-functions/v2/https";
import {withDirectoryResponseCompression} from "../../directoryResponseCompression";

vi.mock("node:zlib", async importOriginal => {
  const actual = await importOriginal<typeof import("node:zlib")>();
  return {...actual, gzipSync: vi.fn(actual.gzipSync)};
});

type HttpRequest = Parameters<HttpsFunction>[0];
type HttpResponse = Parameters<HttpsFunction>[1];
const large = Buffer.from(JSON.stringify({result: {description: "Invented synthetic directory ".repeat(200)}}));
const small = Buffer.from("{\"result\":true}");
const jsonBytes = (length: number) => Buffer.from(`"${"x".repeat(length - 2)}"`);
const gzip = vi.mocked(gzipSync);

function fixture(overrides: {method?: string; status?: number; headers?: Record<string, string>; accepts?: string | false; destroyed?: boolean; headersSent?: boolean} = {}) {
  const headers: Record<string, string> = {"content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "Origin", ...overrides.headers};
  const request = {method: overrides.method ?? "POST", headers: {}, acceptsEncodings: vi.fn(() => overrides.accepts ?? "gzip")} as unknown as HttpRequest;
  const originalEnd = vi.fn(function (this: HttpResponse, ...args: unknown[]) {
    for (const arg of args) if (typeof arg === "function") arg();
    return this;
  });
  const originalWrite = vi.fn(() => false), originalFlush = vi.fn();
  const response = {statusCode: overrides.status ?? 200, destroyed: overrides.destroyed ?? false, headersSent: overrides.headersSent ?? false,
    getHeader: vi.fn((name: string) => headers[name.toLowerCase()]),
    setHeader: vi.fn((name: string, value: string) => {headers[name.toLowerCase()] = String(value); return response;}),
    vary: vi.fn((field: string) => {headers.vary = headers.vary === "*" ? "*" : `${headers.vary}, ${field}`; return response;}),
    end: originalEnd, write: originalWrite, flushHeaders: originalFlush,
  } as unknown as HttpResponse;
  const run = (action: (request: HttpRequest, response: HttpResponse) => unknown = (_request, outgoing) => outgoing.end(large)) => {
    const callable = action as HttpsFunction;
    return withDirectoryResponseCompression(callable)(request, response);
  };
  return {request, response, headers, originalEnd, originalWrite, originalFlush, run};
}

beforeEach(() => {vi.clearAllMocks();});

describe("bounded directory compression", () => {
  it("compresses exact bytes at level six, keeps weak validators and private caching, and changes only wire headers", () => {
    const current = fixture({headers: {etag: "W/\"synthetic-weak\"", "content-length": String(large.length), "access-control-allow-origin": "https://example.invalid"}});
    const callback = vi.fn(); current.run((_request, response) => response.end(large, callback));
    expect(gzip).toHaveBeenCalledOnce(); expect(gzip).toHaveBeenCalledWith(large, {level: 6});
    const [encoded, forwarded] = current.originalEnd.mock.calls[0];
    expect(gunzipSync(encoded as Buffer)).toEqual(large); expect(forwarded).toBe(callback); expect(callback).toHaveBeenCalledOnce();
    expect(current.headers).toEqual({"content-type": "application/json; charset=utf-8", "cache-control": "private, no-store", vary: "Origin, Accept-Encoding",
      etag: "W/\"synthetic-weak\"", "content-length": String((encoded as Buffer).length), "content-encoding": "gzip", "access-control-allow-origin": "https://example.invalid"});
    expect(current.request.acceptsEncodings).toHaveBeenCalledExactlyOnceWith("gzip", "identity");
  });
  it.each([1024, 1024 * 1024])("includes the exact %i-byte boundary", length => {
    const current = fixture(), body = jsonBytes(length); current.run((_request, response) => response.end(body));
    expect(gzip).toHaveBeenCalledOnce(); expect(gunzipSync(current.originalEnd.mock.calls[0][0] as Buffer).equals(body)).toBe(true);
  });
  it.each([0, 1023, 1024 * 1024 + 1])("passes %i bytes through without compressing or adding Vary", length => {
    const current = fixture(), body = length === 0 ? Buffer.alloc(0) : jsonBytes(length);
    current.run((_request, response) => response.end(body));
    // The passthrough contract forwards the original object. Avoid deep-comparing
    // or formatting a one-megabyte Buffer just to establish that identity.
    expect(current.originalEnd.mock.calls.length).toBe(1);
    expect(current.originalEnd.mock.calls[0].length).toBe(1);
    expect(Object.is(current.originalEnd.mock.calls[0][0], body)).toBe(true);
    expect(gzip).not.toHaveBeenCalled(); expect(current.response.vary).not.toHaveBeenCalled();
  });
  it("does not allocate a duplicate of an oversized string", () => {
    const current = fixture(), body = "x".repeat(1024 * 1024 + 1), from = vi.spyOn(Buffer, "from");
    let converted: boolean;
    try {current.run((_request, response) => response.end(body)); converted = from.mock.calls.some(args => args[0] === body);}
    finally {from.mockRestore();}
    expect(converted).toBe(false); expect(gzip).not.toHaveBeenCalled();
    expect(current.originalEnd.mock.calls.length).toBe(1);
    expect(current.originalEnd.mock.calls[0].length).toBe(1);
    expect(Object.is(current.originalEnd.mock.calls[0][0], body)).toBe(true);
  });
  it.each([
    {bytes: 1022, compressed: false}, {bytes: 1024, compressed: true}, {bytes: 1026, compressed: true},
    {bytes: 1024 * 1024, compressed: true}, {bytes: 1024 * 1024 + 2, compressed: false},
  ])("uses UTF-8 bytes rather than character count at the $bytes-byte string boundary", ({bytes, compressed}) => {
    const current = fixture(), body = `"${"é".repeat((bytes - 2) / 2)}"`, expected = Buffer.from(body, "utf8");
    expect(expected.length).toBe(bytes); expect(body.length).toBeLessThan(bytes);
    current.run((_request, response) => response.end(body));
    expect(current.originalEnd.mock.calls.length).toBe(1);
    if (compressed) {
      expect(gzip).toHaveBeenCalledOnce();
      const encoded = current.originalEnd.mock.calls[0][0] as Buffer;
      expect(gunzipSync(encoded).equals(expected)).toBe(true);
      expect(current.headers["content-encoding"]).toBe("gzip");
      expect(Number(current.headers["content-length"])).toBe(encoded.length);
    } else {
      expect(current.originalEnd.mock.calls[0].length).toBe(1);
      expect(Object.is(current.originalEnd.mock.calls[0][0], body)).toBe(true);
      expect(gzip).not.toHaveBeenCalled(); expect(current.response.vary).not.toHaveBeenCalled();
      expect(current.headers["content-encoding"]).toBeUndefined();
    }
  });
  it.each(["utf8", "utf16le"] as const)("preserves string byte encoding and the three-argument callback (%s)", encoding => {
    const current = fixture(), body = "é😀".repeat(400), callback = vi.fn();
    current.run((_request, response) => response.end(body, encoding, callback));
    const [encoded, forwarded] = current.originalEnd.mock.calls[0];
    expect(gunzipSync(encoded as Buffer)).toEqual(Buffer.from(body, encoding)); expect(forwarded).toBe(callback); expect(callback).toHaveBeenCalledOnce();
  });
  it("compresses only a Uint8Array view's selected bytes", () => {
    const backing = Buffer.concat([small, large, small]), selected = new Uint8Array(backing.buffer, backing.byteOffset + small.length, large.length);
    const current = fixture(); current.run((_request, response) => response.end(selected));
    expect(gunzipSync(current.originalEnd.mock.calls[0][0] as Buffer)).toEqual(large);
  });
  it.each(["identity", false] as const)("keeps status and identity bytes when negotiation returns %s", selected => {
    const current = fixture({accepts: selected, status: 403});
    // false must remain false rather than taking the fixture's default.
    vi.mocked(current.request.acceptsEncodings).mockReturnValue(selected);
    current.run();
    expect(current.response.statusCode).toBe(403); expect(current.originalEnd).toHaveBeenCalledExactlyOnceWith(large);
    expect(current.headers["content-encoding"]).toBeUndefined(); expect(gzip).not.toHaveBeenCalled(); expect(current.response.vary).toHaveBeenCalledExactlyOnceWith("Accept-Encoding");
  });
  it("falls back before changing encoding or length if zlib fails, with no error disclosure", () => {
    const current = fixture({headers: {"content-length": String(large.length)}});
    gzip.mockImplementationOnce(() => {throw new Error("PRIVATE_ERROR_DO_NOT_LOG");});
    expect(() => current.run()).not.toThrow();
    expect(current.originalEnd).toHaveBeenCalledExactlyOnceWith(large); expect(current.headers["content-length"]).toBe(String(large.length));
    expect(current.headers["content-encoding"]).toBeUndefined(); expect(current.response.statusCode).toBe(200);
  });
  it("does not reinterpret a later gzip-eligible end call or replace an end return value", () => {
    const current = fixture(); let first: unknown, second: unknown;
    // The first body adds no encoding header, so that separate guard cannot
    // hide an accidental second compression attempt on the eligible body.
    current.run((_request, response) => {first = response.end(small); second = response.end(large);});
    expect(first).toBe(current.response); expect(second).toBe(current.response);
    expect(current.originalEnd.mock.calls.length).toBe(2);
    expect(current.originalEnd.mock.calls[0].length).toBe(1); expect(current.originalEnd.mock.calls[1].length).toBe(1);
    expect(Object.is(current.originalEnd.mock.calls[0][0], small)).toBe(true);
    expect(Object.is(current.originalEnd.mock.calls[1][0], large)).toBe(true);
    expect(gzip).not.toHaveBeenCalled(); expect(current.request.acceptsEncodings).not.toHaveBeenCalled();
  });
  it("preserves callback-only and unsupported-body end overloads", () => {
    const empty = fixture(), callback = vi.fn(); empty.run((_request, response) => response.end(callback));
    expect(empty.originalEnd).toHaveBeenCalledExactlyOnceWith(callback); expect(callback).toHaveBeenCalledOnce();
    const unsupported = fixture(), object = {not: "a Node response body"};
    unsupported.run((_request, response) => (response.end as (...args: unknown[]) => unknown)(object));
    expect(unsupported.originalEnd).toHaveBeenCalledExactlyOnceWith(object); expect(gzip).not.toHaveBeenCalled();
  });
});

describe("ineligible paths retain the original response", () => {
  const skips = [
    {name: "HEAD", method: "HEAD"}, {name: "OPTIONS", method: "OPTIONS"}, {name: "GET", method: "GET"},
    {name: "informational status", status: 103}, {name: "204", status: 204}, {name: "304", status: 304},
    {name: "destroyed response", destroyed: true}, {name: "already-sent headers", headersSent: true},
    {name: "SSE", headers: {"content-type": "text/event-stream"}}, {name: "text", headers: {"content-type": "text/plain"}},
    {name: "existing encoding", headers: {"content-encoding": "br"}},
    {name: "no-transform", headers: {"cache-control": "private, No-Transform, no-store"}},
    {name: "response range", headers: {"content-range": "bytes 0-10/100"}},
    {name: "strong ETag", headers: {etag: "\"synthetic-strong\""}},
  ];
  it.each(skips)("passes $name through without negotiation or header changes", options => {
    const current = fixture(options), headers = {...current.headers}; current.run();
    expect(current.originalEnd).toHaveBeenCalledExactlyOnceWith(large); expect(current.headers).toEqual(headers);
    expect(gzip).not.toHaveBeenCalled(); expect(current.request.acceptsEncodings).not.toHaveBeenCalled(); expect(current.response.vary).not.toHaveBeenCalled();
  });
  it("does not inspect or copy body bytes on an ineligible path", () => {
    const current = fixture({method: "HEAD"}), body = "x".repeat(1024 * 1024 + 1), from = vi.spyOn(Buffer, "from");
    let converted: boolean;
    try {current.run((_request, response) => response.end(body)); converted = from.mock.calls.some(args => args[0] === body);}
    finally {from.mockRestore();}
    expect(converted).toBe(false); expect(current.originalEnd).toHaveBeenCalledExactlyOnceWith(body);
  });
  it("passes request Range through even without a Content-Range response header", () => {
    const current = fixture(); current.request.headers.range = "bytes=0-100"; current.run();
    expect(current.originalEnd).toHaveBeenCalledExactlyOnceWith(large); expect(gzip).not.toHaveBeenCalled();
  });
  it("retains write backpressure, write arguments and streaming end bytes", () => {
    const current = fixture(), callback = vi.fn(); let backpressure: unknown;
    current.run((_request, response) => {backpressure = response.write(small, callback); return response.end(large);});
    expect(backpressure).toBe(false); expect(current.originalWrite).toHaveBeenCalledExactlyOnceWith(small, callback);
    expect(current.originalEnd).toHaveBeenCalledExactlyOnceWith(large); expect(gzip).not.toHaveBeenCalled();
  });
  it("keeps an explicit flush and its receiver, without relying on a mocked headersSent flag", () => {
    const current = fixture(); current.run((_request, response) => {response.flushHeaders(); return response.end(large);});
    expect(current.originalFlush).toHaveBeenCalledOnce(); expect(current.originalFlush.mock.contexts[0]).toBe(current.response);
    expect(current.originalEnd).toHaveBeenCalledExactlyOnceWith(large); expect(gzip).not.toHaveBeenCalled();
  });
  it("allows structured JSON media types and preserves error status", () => {
    const current = fixture({status: 500, headers: {"content-type": "application/problem+json; charset=utf-8"}}); current.run();
    expect(current.response.statusCode).toBe(500); expect(gunzipSync(current.originalEnd.mock.calls[0][0] as Buffer)).toEqual(large);
  });
});

describe("callable identity and metadata", () => {
  it("copies every own descriptor, including symbols, getters, intrinsic fields and SDK helpers without evaluating getters", () => {
    const trigger = vi.fn(() => ({httpsTrigger: {}})), run = vi.fn(), stream = vi.fn(), marker = Symbol("metadata");
    const original = function namedCallable(_request: HttpRequest, _response: HttpResponse) {} as HttpsFunction;
    Object.defineProperties(original, {__trigger: {get: trigger, enumerable: false, configurable: true},
      __endpoint: {value: {platform: "gcfv2", httpsTrigger: {}}, enumerable: true, configurable: true},
      run: {value: run}, stream: {value: stream}, [marker]: {value: "synthetic", enumerable: false}});
    const wrapped = withDirectoryResponseCompression(original);
    expect(wrapped).not.toBe(original); expect(Object.getOwnPropertyDescriptors(wrapped)).toEqual(Object.getOwnPropertyDescriptors(original));
    expect(trigger).not.toHaveBeenCalled(); expect((wrapped as HttpsFunction & {run: unknown}).run).toBe(run);
  });
  it("does not invent a prototype when the original is an arrow callable", () => {
    const original = ((_request: HttpRequest, _response: HttpResponse) => {}) as HttpsFunction;
    expect(Object.prototype.hasOwnProperty.call(withDirectoryResponseCompression(original), "prototype")).toBe(false);
  });
  it("preserves the receiver and the exact promise, result and rejection identities", async () => {
    const current = fixture(), receiver = {}, extra = {argument: "preserved"}, result = Promise.resolve("unchanged");
    const original = vi.fn(function (this: unknown, ...received: unknown[]) {expect(this).toBe(receiver); expect(received).toEqual([current.request, current.response, extra]); return result;}) as unknown as HttpsFunction;
    const wrapped = withDirectoryResponseCompression(original);
    expect(Reflect.apply(wrapped, receiver, [current.request, current.response, extra])).toBe(result); await expect(result).resolves.toBe("unchanged");
    const failure = new Error("original failure"), rejected = Promise.reject(failure);
    const failing = withDirectoryResponseCompression((() => rejected) as HttpsFunction);
    expect(failing(current.request, current.response)).toBe(rejected); await expect(rejected).rejects.toBe(failure);
    expect(() => withDirectoryResponseCompression((() => {throw failure;}) as HttpsFunction)(current.request, current.response)).toThrow(failure);
  });
});

describe("native HTTP protocol", () => {
  interface Plan {name: string; body?: Buffer; method?: string; status?: number; headers?: Record<string, string>; accept?: string | null; stream?: boolean; flush?: boolean; disconnect?: boolean; compressed?: boolean;}
  let server: http.Server, origin: string, selected: Plan;
  beforeAll(async () => {
    const application = express();
    application.all("/", (request, response) => {
      const plan = selected, body = plan.body ?? large;
      const callable = ((_request: HttpRequest, outgoing: HttpResponse) => {
        outgoing.statusCode = plan.status ?? 200;
        for (const [name, value] of Object.entries({"content-type": "application/json; charset=utf-8", "content-length": String(body.length + (plan.stream ? 1 : 0)),
          "cache-control": "private, no-store", vary: "Origin", "access-control-allow-origin": "https://example.invalid", ...plan.headers})) outgoing.setHeader(name, value);
        if (plan.stream) outgoing.write(" ");
        if (plan.flush) outgoing.flushHeaders();
        if (plan.disconnect) {outgoing.destroy(); return;}
        outgoing.end(body);
      }) as HttpsFunction;
      return withDirectoryResponseCompression(callable)(request as HttpRequest, response);
    });
    server = http.createServer(application);
    await new Promise<void>((resolve, reject) => {server.once("error", reject); server.listen(0, "127.0.0.1", resolve);});
    const address = server.address(); if (!address || typeof address === "string") throw new Error("Expected loopback HTTP address");
    origin = `http://127.0.0.1:${address.port}`;
  });
  afterAll(async () => {server.closeAllConnections(); await new Promise<void>(resolve => server.close(() => resolve()));});
  function invoke(plan: Plan): Promise<{status: number; headers: http.IncomingHttpHeaders; bytes: Buffer}> {
    selected = plan;
    return new Promise((resolve, reject) => {
      const request = http.request(origin, {method: plan.method ?? "POST", headers: plan.accept === null ? {} : {"accept-encoding": plan.accept ?? "gzip"}}, response => {
        const parts: Buffer[] = []; response.on("data", part => parts.push(part)); response.once("error", reject);
        response.once("end", () => resolve({status: response.statusCode!, headers: response.headers, bytes: Buffer.concat(parts)}));
      });
      request.once("error", reject); request.end();
    });
  }
  const plans: Plan[] = [
    {name: "large JSON", compressed: true}, {name: "wildcard", accept: "*", compressed: true},
    {name: "absent Accept-Encoding", accept: null}, {name: "gzip q=0", accept: "gzip;q=0, identity"},
    {name: "identity preferred", accept: "gzip;q=0.1, identity;q=1"}, {name: "unsupported br", accept: "br"},
    {name: "no acceptable supported coding retains status", accept: "gzip;q=0, identity;q=0, br"},
    {name: "Vary star", headers: {vary: "*"}, compressed: true},
    {name: "small JSON", body: small}, {name: "HEAD", method: "HEAD"}, {name: "OPTIONS", method: "OPTIONS", status: 204},
    {name: "204", status: 204}, {name: "304", status: 304}, {name: "500 JSON", status: 500, compressed: true},
    {name: "SSE", headers: {"content-type": "text/event-stream"}}, {name: "existing encoding", headers: {"content-encoding": "br"}},
    {name: "no-transform", headers: {"cache-control": "private, no-store, no-transform"}},
    {name: "strong ETag", headers: {etag: "\"synthetic-strong\""}}, {name: "weak ETag", headers: {etag: "W/\"synthetic-weak\""}, compressed: true},
    {name: "streaming write", stream: true}, {name: "flushed headers", flush: true},
  ];
  it.each(plans)("preserves native $name semantics", async plan => {
    const result = await invoke(plan), body = plan.body ?? large;
    expect(result.status).toBe(plan.status ?? 200); expect(result.headers["cache-control"]).toBe(plan.headers?.["cache-control"] ?? "private, no-store");
    expect(result.headers["access-control-allow-origin"]).toBe("https://example.invalid"); expect(result.headers.etag).toBe(plan.headers?.etag);
    if (plan.method === "HEAD" || [204, 304].includes(plan.status ?? 200)) expect(result.bytes.length).toBe(0);
    else if (plan.compressed) {
      expect(result.headers["content-encoding"]).toBe("gzip"); expect(Number(result.headers["content-length"])).toBe(result.bytes.length);
      expect(gunzipSync(result.bytes)).toEqual(body); expect(result.bytes.length).toBeLessThan(body.length);
    } else {
      expect(result.headers["content-encoding"]).toBe(plan.headers?.["content-encoding"]);
      expect(result.bytes).toEqual(plan.stream ? Buffer.concat([Buffer.from(" "), body]) : body);
    }
    if (plan.name === "Vary star") expect(result.headers.vary).toBe("*");
    else expect(result.headers.vary).toContain("Origin");
  });
  it("does not turn a native disconnect into a JSON response or attempt compression", async () => {
    await expect(invoke({name: "disconnect", disconnect: true})).rejects.toMatchObject({code: "ECONNRESET"});
    expect(gzip).not.toHaveBeenCalled();
  });
});

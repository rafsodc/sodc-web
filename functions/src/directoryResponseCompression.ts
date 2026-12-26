import {gzipSync} from "node:zlib";
import type {HttpsFunction} from "firebase-functions/v2/https";

type HttpRequest = Parameters<HttpsFunction>[0];
type HttpResponse = Parameters<HttpsFunction>[1];
const minimumBytes = 1024;
const maximumBytes = 1024 * 1024;

function bodyLength(chunk: unknown, encoding: unknown): number | null {
  if (chunk === undefined || chunk === null || typeof chunk === "function") return 0;
  if (typeof chunk === "string") return Buffer.byteLength(chunk, typeof encoding === "string" ? encoding as BufferEncoding : undefined);
  if (chunk instanceof Uint8Array) return chunk.byteLength;
  return null;
}

function bodyBuffer(chunk: string | Uint8Array, encoding: unknown): Buffer {
  if (typeof chunk === "string") return Buffer.from(chunk, typeof encoding === "string" ? encoding as BufferEncoding : undefined);
  return Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
}

/** Compress bounded, single-end JSON responses after the callable's existing checks. */
export function withDirectoryResponseCompression<T extends HttpsFunction>(callable: T): T {
  // A method has no own prototype; the original function's complete descriptors
  // can be copied without inventing one or evaluating SDK metadata accessors.
  const wrapped = {
    invoke(this: unknown, request: HttpRequest, response: HttpResponse, ...rest: unknown[]) {
      const originalEnd = response.end, originalWrite = response.write, originalFlushHeaders = response.flushHeaders;
      let streamed = false, flushed = false, ended = false;
      response.write = function (this: HttpResponse, ...args: any[]): boolean {
        streamed = true;
        return Reflect.apply(originalWrite, this, args);
      };
      response.flushHeaders = function (this: HttpResponse): void {
        flushed = true;
        return Reflect.apply(originalFlushHeaders, this, []);
      };
      response.end = function (this: HttpResponse, ...args: any[]): HttpResponse {
        if (ended) return Reflect.apply(originalEnd, this, args);
        ended = true;
        const [chunk, encodingOrCallback] = args;
        const header = (name: string) => String(this.getHeader(name) ?? "");
        if (request.method !== "POST" || this.statusCode < 200 || this.statusCode === 204 || this.statusCode === 304 ||
            this.destroyed || streamed || flushed || this.headersSent ||
            !/^application\/(?:[a-z0-9.+-]+\+)?json(?:\s*;|$)/i.test(header("content-type")) ||
            header("content-encoding") || /(?:^|,)\s*no-transform\s*(?:,|$)/i.test(header("cache-control")) ||
            request.headers.range || header("content-range") ||
            header("etag") && !/^W\//i.test(header("etag"))) {
          return Reflect.apply(originalEnd, this, args);
        }
        const length = bodyLength(chunk, encodingOrCallback);
        if (length === null || length < minimumBytes || length > maximumBytes) return Reflect.apply(originalEnd, this, args);
        this.vary("Accept-Encoding");
        // Keep the callable's identity/status contract when gzip is not selected;
        // this wrapper does not introduce a new 406 response path.
        if (request.acceptsEncodings("gzip", "identity") !== "gzip") return Reflect.apply(originalEnd, this, args);
        let encoded: Buffer;
        try {
          encoded = gzipSync(bodyBuffer(chunk, encodingOrCallback), {level: 6});
        } catch {
          // No encoding/length header has changed: a compression failure retains
          // the original response rather than replacing the callable's result.
          return Reflect.apply(originalEnd, this, args);
        }
        this.setHeader("Content-Encoding", "gzip");
        this.setHeader("Content-Length", String(encoded.length));
        return Reflect.apply(originalEnd, this, [encoded, typeof encodingOrCallback === "function" ? encodingOrCallback : args[2]]);
      };
      return Reflect.apply(callable, this, [request, response, ...rest]);
    },
  }.invoke;
  Object.defineProperties(wrapped, Object.getOwnPropertyDescriptors(callable));
  return wrapped as T;
}

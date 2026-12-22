"use strict";
/* global require, process, Buffer, URL, console, global */
/* eslint-disable @typescript-eslint/no-require-imports -- Portable Node preload for an isolated real-build test. */
const {Module, syncBuiltinESMExports} = require("node:module");
const fs = require("node:fs"), path = require("node:path"), {fileURLToPath} = require("node:url");
const counts = {network: 0, dns: 0, child: 0, worker: 0, addon: 0, secretValue: 0, filesystem: 0, output: 0};
function blocked(kind) {
  counts[kind]++;
  const error = new Error("STRIPE_LOADING_BLOCKED"); error.code = "STRIPE_LOADING_BLOCKED"; throw error;
}
const deny = kind => function () { return blocked(kind); };
for (const name of ["node:http", "node:https"]) {
  const api = require(name); api.request = deny("network"); api.get = deny("network");
  api.Agent.prototype.createConnection = deny("network"); api.Server.prototype.listen = deny("network");
}
const net = require("node:net"), tls = require("node:tls");
net.connect = net.createConnection = net.Socket.prototype.connect = deny("network");
net.Server.prototype.listen = deny("network"); tls.connect = deny("network");
require("node:http2").connect = deny("network"); require("node:dgram").createSocket = deny("network");
for (const api of [require("node:dns"), require("node:dns").promises]) {
  for (const key of Object.keys(api)) if (/^(lookup|resolve|reverse|setServers)/.test(key) && typeof api[key] === "function") api[key] = deny("dns");
  if (api.Resolver) for (const key of Object.getOwnPropertyNames(api.Resolver.prototype))
    if (/^(resolve|reverse|setServers)/.test(key)) api.Resolver.prototype[key] = deny("dns");
}
for (const key of ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]) require("node:child_process")[key] = deny("child");
require("node:worker_threads").Worker = deny("worker"); process.dlopen = deny("addon");
for (const key of ["fetch", "WebSocket", "EventSource"]) if (key in global) global[key] = deny("network");

function checkRead(value) {
  if (typeof value === "number") return blocked("filesystem");
  const name = value instanceof URL ? fileURLToPath(value) : Buffer.isBuffer(value) ? value.toString() : value;
  if (typeof name !== "string" || !process.permission.has("fs.read", path.resolve(name))) blocked("filesystem");
}
function wrapRead(api, key) {
  const original = api[key];
  if (typeof original !== "function") return;
  const wrapped = function (...args) { checkRead(args[0]); return Reflect.apply(original, this, args); };
  if (typeof original.native === "function") wrapped.native = function (...args) { checkRead(args[0]); return Reflect.apply(original.native, this, args); };
  api[key] = wrapped;
}
for (const key of ["readFileSync", "openSync", "accessSync", "existsSync", "statSync", "lstatSync", "realpathSync", "readdirSync", "readlinkSync", "createReadStream",
  "readFile", "open", "access", "stat", "lstat", "realpath", "readdir", "readlink"]) wrapRead(fs, key);
for (const key of ["readFile", "open", "access", "stat", "lstat", "realpath", "readdir", "readlink"]) wrapRead(fs.promises, key);
for (const key of ["writeFile", "appendFile", "mkdir", "mkdtemp", "rename", "unlink", "rm", "rmdir", "copyFile", "cp", "truncate", "chmod", "chown", "link", "symlink", "utimes"]) {
  if (typeof fs[key] === "function") fs[key] = deny("filesystem");
  if (typeof fs[key + "Sync"] === "function") fs[key + "Sync"] = deny("filesystem");
  if (typeof fs.promises[key] === "function") fs.promises[key] = deny("filesystem");
}
const originalLoad = Module._load;
Module._load = function (request, parent) {
  let result;
  try { result = Reflect.apply(originalLoad, this, arguments); }
  catch (error) { if (["ERR_ACCESS_DENIED", "EPERM"].includes(error.code)) counts.filesystem++; throw error; }
  if (/types(?:\.js)?$/.test(request) && parent?.filename?.includes("firebase-functions/lib/params") && result.SecretParam)
    result.SecretParam.prototype.value = deny("secretValue");
  return result;
};
for (const key of Object.keys(console)) if (key !== "Console" && typeof console[key] === "function") console[key] = () => { counts.output++; };
const output = process.stdout.write.bind(process.stdout);
function suppressed(_chunk, encoding, callback) {
  counts.output++; const done = typeof encoding === "function" ? encoding : callback; if (done) done(); return true;
}
process.stdout.write = suppressed; process.stderr.write = suppressed; process.emitWarning = () => { counts.output++; };
syncBuiltinESMExports();
// This supplements Node's filesystem/process/addon permission fence. Network
// hooks are source-level guards, not a claim of an OS-level network sandbox.
global.__stripeLoadingGuard = Object.freeze({snapshot: () => ({...counts}), emit: value => output(JSON.stringify(value) + "\n")});

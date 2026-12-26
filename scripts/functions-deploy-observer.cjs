"use strict";
/* eslint-disable @typescript-eslint/no-require-imports -- Loaded by Node --require before the pinned CommonJS CLI. */
const fs = require("node:fs");
const path = require("node:path");
const { validateContext, installObserver } = require("./functions-deploy-observer-lib.cjs");
const { installSourceTokenRetry } = require("./functions-source-token-retry.cjs");

try {
  const file = process.env.SODC_FUNCTIONS_DEPLOY_CONTEXT;
  if (typeof file !== "string" || !path.isAbsolute(file)) throw new Error();
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  let context;
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > 256 * 1024 || stat.nlink !== 1 || stat.mode & 0o077 || stat.uid !== process.getuid()) throw new Error();
    context = validateContext(JSON.parse(fs.readFileSync(fd, "utf8")));
  } finally { fs.closeSync(fd); }
  if (context.cliExecutable !== process.argv[1]) throw new Error();
  const cliRoot = path.resolve(path.dirname(context.cliExecutable), "../..");
  const { Fabricator } = require(path.join(cliRoot, "lib/deploy/functions/release/fabricator.js"));
  installSourceTokenRetry(Fabricator);
  const controller = installObserver(Fabricator, context, witness => {
    const bytes = Buffer.from(JSON.stringify(witness) + "\n");
    if (bytes.length > 256 * 1024) throw new Error();
    let offset = 0;
    while (offset < bytes.length) {
      const count = fs.writeSync(3, bytes, offset, bytes.length - offset);
      if (count <= 0) throw new Error();
      offset += count;
    }
  });
  process.once("beforeExit", () => {
    if (controller.reportBeforeExit() && !process.exitCode) process.exitCode = 1;
  });
} catch { throw new Error("functions-deploy-observer-initialization-failed"); }

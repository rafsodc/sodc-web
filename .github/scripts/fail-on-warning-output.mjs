#!/usr/bin/env node

import { spawn } from "node:child_process";
import { createWarningLineScanner } from "./warning-output-lines.mjs";

const args = process.argv.slice(2);
const separatorIndex = args.indexOf("--");

if (separatorIndex === -1 || separatorIndex === args.length - 1) {
  console.error("Usage: node .github/scripts/fail-on-warning-output.mjs [--cwd <path>] -- <command> [args...]");
  process.exit(2);
}

let cwd = process.cwd();
for (let i = 0; i < separatorIndex; i += 1) {
  if (args[i] !== "--cwd" || i + 1 >= separatorIndex) {
    console.error(`Unknown option: ${args[i]}`);
    process.exit(2);
  }
  cwd = args[i + 1];
  i += 1;
}

const command = args[separatorIndex + 1];
const commandArgs = args.slice(separatorIndex + 2);
// Each stream owns its unfinished line and UTF-8 decoder. Never combine a
// stdout fragment with stderr or let a chunk boundary hide a warning.
const warningLines = [];
const stdoutScanner = createWarningLineScanner(line => warningLines.push(line));
const stderrScanner = createWarningLineScanner(line => warningLines.push(line));

const child = spawn(command, commandArgs, {
  cwd,
  stdio: ["inherit", "pipe", "pipe"],
});

function handleOutput(stream, scanner, chunk) {
  stream.write(chunk);
  scanner.write(chunk);
}

child.stdout.on("data", (chunk) => handleOutput(process.stdout, stdoutScanner, chunk));
child.stderr.on("data", (chunk) => handleOutput(process.stderr, stderrScanner, chunk));

child.on("error", (error) => {
  console.error(error);
  process.exit(1);
});

child.on("close", (code, signal) => {
  stdoutScanner.end();
  stderrScanner.end();
  if (signal) {
    console.error(`Command terminated by signal ${signal}`);
    process.exit(1);
  }

  if (code !== 0) {
    process.exit(code ?? 1);
  }

  if (warningLines.length > 0) {
    console.error("::error::Command emitted warning output:");
    for (const line of warningLines) {
      console.error(line);
    }
    process.exit(1);
  }
});

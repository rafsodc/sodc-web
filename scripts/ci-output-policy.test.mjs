import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createWarningLineScanner } from "../.github/scripts/warning-output-lines.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const wrapper = path.join(root, ".github/scripts/fail-on-warning-output.mjs");
const summary = "Summary: 1 passed, 0 failed, 0 warnings, 0 skipped.";
const fixtureEnv = { ...process.env };
const children = new Set();
for (const name of ["FORCE_COLOR", "NO_COLOR", "NODE_OPTIONS", "NODE_NO_WARNINGS"]) delete fixtureEnv[name];

afterEach(async () => {
  await Promise.all([...children].map(child => new Promise(resolve => {
    child.once("close", resolve);
    child.stdin.destroy();
    child.kill();
  })));
});

function run(command, args = [], { prefix = [], acknowledge } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [wrapper, ...prefix, "--", command, ...args], {
      cwd: root, env: fixtureEnv, stdio: ["pipe", "pipe", "pipe"],
    });
    children.add(child);
    const stdout = [], stderr = [];
    child.stdin.on("error", () => {});
    child.on("error", reject);
    child.stdout.on("data", chunk => { stdout.push(chunk); acknowledge?.("stdout", Buffer.concat(stdout), child); });
    child.stderr.on("data", chunk => { stderr.push(chunk); acknowledge?.("stderr", Buffer.concat(stderr), child); });
    child.on("close", (code, signal) => {
      children.delete(child);
      child.stdin.destroy();
      resolve({ code, signal, stdout: Buffer.concat(stdout).toString("utf8"), stderr: Buffer.concat(stderr).toString("utf8") });
    });
  });
}
const node = (source, options) => run(process.execPath, ["-e", source], options);

/** Child waits for the test's acknowledgement after each forwarded fragment.
 * This forces actual wrapper data events, rather than hoping writes won't merge. */
function splitOutput(stream, chunks) {
  const parts = chunks.map(chunk => Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  let acknowledged = 0;
  const source = `
    const { once } = require("node:events");
    (async () => {
      const parts = ${JSON.stringify(parts.map(chunk => [...chunk]))};
      for (let index = 0; index < parts.length; index++) {
        process.${stream}.write(Buffer.from(parts[index]));
        if (index + 1 < parts.length) await once(process.stdin, "data");
      }
      process.stdin.pause();
    })().catch(error => { console.error(error); process.exitCode = 1; });`;
  return node(source, { acknowledge(name, bytes, child) {
    if (name !== stream || acknowledged >= parts.length - 1) return;
    const length = parts.slice(0, acknowledged + 1).reduce((n, part) => n + part.length, 0);
    if (bytes.length >= length) { acknowledged++; child.stdin.write("next\n"); }
  } });
}

describe("warning output logical-line scanner", () => {
  it("preserves split UTF-8 and detects a warning across every byte boundary", () => {
    const line = "☃ ExperimentalWarning: fixture\r\n", bytes = Buffer.from(line);
    for (let at = 1; at < bytes.length; at++) {
      const found = [], scanner = createWarningLineScanner(value => found.push(value));
      scanner.write(bytes.subarray(0, at)); scanner.write(bytes.subarray(at)); scanner.end(); scanner.end();
      expect(found).toEqual([line.trimEnd()]);
    }
  });

  it("accepts only a complete canonical passing summary across CRLF chunks", () => {
    const found = [], scanner = createWarningLineScanner(value => found.push(value));
    for (const chunk of ["Summary: 1 passed, 0 failed, 0 warn", "ings, 0 skipped.\r", "\n"]) scanner.write(Buffer.from(chunk));
    scanner.end(); expect(found).toEqual([]);
  });

  it("does not concatenate logical lines or independent streams", () => {
    const found = [], stdout = createWarningLineScanner(value => found.push(value)), stderr = createWarningLineScanner(value => found.push(value));
    stdout.write(Buffer.from("wa\nrning\nwar")); stderr.write(Buffer.from("ning\n")); stdout.end(); stderr.end();
    expect(found).toEqual([]);
  });
});

describe("warning wrapper child-process contract", () => {
  it.each(["stdout", "stderr"])("accepts the machine audit summary on %s with byte-identical output", async stream => {
    const text = summary + "\n", result = await node(`process.${stream}.write(${JSON.stringify(text)});`);
    expect(result.code).toBe(0); expect(result[stream]).toBe(text);
    expect(result[stream === "stdout" ? "stderr" : "stdout"]).toBe("");
  });

  it("accepts variable passing/skipped counts in the exact audit grammar", async () => {
    const result = await node('process.stdout.write("Summary: 28 passed, 0 failed, 0 warnings, 2 skipped.\\n");');
    expect(result.code).toBe(0);
  });

  it.each([
    "SUMMARY: 1 passed, 0 failed, 0 warnings, 0 skipped.",
    "Summary: 1 passed, 0 failed, 0 WARNINGS, 0 skipped.",
  ])("rejects case-variant audit text: %s", async line => {
    const result = await node(`process.stdout.write(${JSON.stringify(line + "\n")});`);
    expect(result.code).toBe(1); expect(result.stdout).toBe(line + "\n");
    expect(result.stderr).toContain("::error::Command emitted warning output:"); expect(result.stderr).toContain(line);
  });

  it.each([
    "warning: actual diagnostic", "WARN actual diagnostic", "DeprecationWarning: fixture", "ExperimentalWarning: fixture", "::warning::actual diagnostic",
    "There were 0 warnings but this is not the audit summary", "Summary: 1 passed, 0 failed, 1 warnings, 0 skipped.",
    "Summary: 1 passed, 1 failed, 0 warnings, 0 skipped.", "prefix " + summary, summary + " Warning: additional diagnostic",
    "::warning::" + summary, "\u001b[33m" + summary + "\u001b[0m",
  ])("fails genuine warnings or noncanonical exceptions: %s", async line => {
    const result = await node(`process.stdout.write(${JSON.stringify(line + "\n")});`);
    expect(result.code).toBe(1); expect(result.stdout).toBe(line + "\n");
    expect(result.stderr).toContain("::error::Command emitted warning output:"); expect(result.stderr).toContain(line);
  });

  it.each(["DeprecationWarning", "ExperimentalWarning"])("fails the genuine Node %s mechanism", async type => {
    const result = await node(`process.emitWarning("fixture", ${JSON.stringify(type)});`);
    expect(result.code).toBe(1); expect(result.stderr).toContain(type); expect(result.stderr).toContain("Command emitted warning output");
  });

  it.each(["stdout", "stderr"])("detects an unterminated warning split across real %s data events", async stream => {
    const result = await splitOutput(stream, ["wa", "rning: fixture"]);
    expect(result.code).toBe(1); expect(result[stream]).toContain("warning: fixture");
    expect(result.stderr).toContain("Command emitted warning output");
  });

  it("preserves a multibyte character split across real data events", async () => {
    const bytes = Buffer.from("☃ ordinary output\r\n");
    const result = await splitOutput("stdout", [bytes.subarray(0, 1), bytes.subarray(1, 2), bytes.subarray(2)]);
    expect(result.code).toBe(0); expect(result.stdout).toBe(bytes.toString("utf8")); expect(result.stderr).toBe("");
  });

  it("handles a canonical summary and CRLF split across real data events", async () => {
    const result = await splitOutput("stdout", [summary.slice(0, 36), summary.slice(36) + "\r", "\n"]);
    expect(result.code).toBe(0); expect(result.stdout).toBe(summary + "\r\n");
  });

  it("does not manufacture a warning by joining stdout and stderr", async () => {
    const result = await node('process.stdout.write("war"); process.stderr.write("ning\\n");');
    expect(result.code).toBe(0); expect(result.stdout).toBe("war"); expect(result.stderr).toBe("ning\n");
  });

  it("does not let a passing summary hide a warning from the other stream", async () => {
    const source = `process.stderr.write("warning: fixture\\n"); process.stdout.write(${JSON.stringify(summary + "\n")});`;
    const result = await node(source);
    expect(result.code).toBe(1); expect(result.stdout).toBe(summary + "\n");
    expect(result.stderr).toContain("::error::Command emitted warning output:\nwarning: fixture");
  });

  it("retains nonzero child exit status even when it also emits a warning", async () => {
    const result = await node('process.stdout.write("warning: fixture\\n"); process.exitCode = 23;');
    expect(result.code).toBe(23); expect(result.stdout).toBe("warning: fixture\n");
    expect(result.stderr).not.toContain("Command emitted warning output");
  });

  it("fails child termination by signal", async () => {
    const result = await node('process.kill(process.pid, "SIGTERM");');
    expect(result.code).toBe(1); expect(result.stderr).toContain("Command terminated by signal SIGTERM");
  });

  it("fails a spawn error", async () => {
    const result = await run(process.execPath + "-missing-fixture-command");
    expect(result.code).toBe(1); expect(result.stderr).toContain("ENOENT");
  });

  it("preserves the cwd option", async () => {
    const cwd = path.join(root, "scripts"), result = await node(`process.stdout.write(String(process.cwd() === ${JSON.stringify(cwd)}));`, { prefix: ["--cwd", cwd] });
    expect(result.code).toBe(0); expect(result.stdout).toBe("true");
  });
});

import { describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { spawn } from "node:child_process";
import { runFunctionsDeployment } from "./functions-deploy-process.mjs";
import { STDOUT_LIMIT, WITNESS_LIMIT, sanitizeProcessDiagnostics } from "./functions-deploy-diagnostics.mjs";

vi.mock("node:child_process", async importOriginal => {
  const original = await importOriginal();
  return {...original, spawn: vi.fn(original.spawn)};
});

async function fixture(action) {
  const root = await mkdtemp(path.join(tmpdir(), "functions-process-test-"));
  const executable = path.join(root, "fake-cli.cjs"), contextPath = path.join(root, "context.json"), observerPath = path.join(root, "fake-observer.cjs");
  const context = { schemaVersion: "sodc-functions-deploy-context/v1", attemptId: "a".repeat(32), bindingSha256: "b".repeat(64),
    guardSha256: "c".repeat(64), projectId: "sodc-web", region: "europe-west2", cliExecutable: executable,
    endpoints: [{ id: "getSectionForUser", kind: "existing" }] };
  await writeFile(contextPath, JSON.stringify(context), { mode: 0o600 });
  await writeFile(observerPath, `const fs=require('node:fs'),path=require('node:path');
const context=JSON.parse(fs.readFileSync(process.env.SODC_FUNCTIONS_DEPLOY_CONTEXT,'utf8'));
fs.appendFileSync(path.join(path.dirname(process.env.SODC_FUNCTIONS_DEPLOY_CONTEXT),'starts.txt'),'1\\n');
global.witnessText=(override={})=>JSON.stringify({schemaVersion:'sodc-functions-deploy-witness/v1',attemptId:context.attemptId,bindingSha256:context.bindingSha256,guardSha256:context.guardSha256,projectId:context.projectId,region:context.region,status:'COMPLETE',reason:null,endpoints:[{id:'getSectionForUser',operation:'update',outcome:'success'}],...override});
global.emitWitness=(override={})=>fs.writeSync(3,global.witnessText(override)+'\\n');
`);
  await writeFile(executable, `const fs=require('node:fs'),path=require('node:path');
const mode=process.argv[2],terminal='{"status":"success","result":{}}';
if(fs.realpathSync(process.cwd())!==fs.realpathSync(path.dirname(process.env.SODC_FUNCTIONS_DEPLOY_CONTEXT))||process.env.CLOUDSDK_CORE_DISABLE_PROMPTS!=='1'||process.argv[3]!=='--json'||process.argv[4]!=='literal argument')throw Error('incorrect child invocation');
const complete=()=>{emitWitness();fs.writeSync(1,terminal);};
if(mode==='complete')complete();
else if(mode==='interrupted'){emitWitness({status:'INTERRUPTED',reason:'apply-plan-pending-at-exit',endpoints:[{id:'getSectionForUser',operation:'update',outcome:'missing'}]});process.exitCode=1;}
else if(mode==='interrupted-not-started'){emitWitness({status:'INTERRUPTED',reason:'apply-plan-not-started-at-exit',endpoints:[]});process.exitCode=1;}
else if(mode==='partial'){emitWitness({status:'PARTIAL',reason:'incomplete-results',endpoints:[{id:'getSectionForUser',operation:'update',outcome:'missing'}]});fs.writeSync(1,terminal);}
else if(mode==='rejected'){emitWitness({status:'REJECTED',reason:'plan-rejected',endpoints:[]});fs.writeSync(1,terminal);}
else if(mode==='no-witness')fs.writeSync(1,terminal);
else if(mode==='no-terminal')emitWitness();
else if(mode==='no-output'){}
else if(mode==='duplicate-witness'){emitWitness();emitWitness();fs.writeSync(1,terminal);}
else if(mode==='truncated-witness'){fs.writeSync(3,witnessText());fs.writeSync(1,terminal);}
else if(mode==='malformed-witness'){fs.writeSync(3,'PRIVATE_WITNESS_MARKER\\n');fs.writeSync(1,terminal);}
else if(mode==='wrong-binding'){emitWitness({attemptId:'d'.repeat(32)});fs.writeSync(1,terminal);}
else if(mode==='private-extra-witness'){emitWitness({privateField:'PRIVATE_WITNESS_MARKER'});fs.writeSync(1,terminal);}
else if(mode==='terminal-error'){emitWitness();fs.writeSync(1,JSON.stringify({status:'error',error:'PRIVATE_TERMINAL_MARKER_🚀'}));}
else if(mode==='terminal-progress'){emitWitness();fs.writeSync(1,'PRIVATE_PROGRESS_MARKER\\n'+terminal);}
else if(mode==='duplicate-terminal'){emitWitness();fs.writeSync(1,terminal+'\\n'+terminal);}
else if(mode==='hosting-result'){emitWitness();fs.writeSync(1,JSON.stringify({status:'success',result:{hosting:'PRIVATE_HOSTING_MARKER'}}));}
else if(mode==='duplicate-terminal-member'){emitWitness();fs.writeSync(1,'{"status":"error","status":"success","result":{}}');}
else if(mode==='split'){const proof=Buffer.from(witnessText()+'\\n');for(let i=0;i<proof.length;i++)fs.writeSync(3,proof.subarray(i,i+1));const out=Buffer.from(terminal);for(let i=0;i<out.length;i++)fs.writeSync(1,out.subarray(i,i+1));}
else if(mode==='split-utf8-error'){emitWitness();const out=Buffer.from(JSON.stringify({status:'error',error:'PRIVATE_UTF8_🚀_MARKER'}));for(let i=0;i<out.length;i++)fs.writeSync(1,out.subarray(i,i+1));}
else if(mode==='nonzero'){complete();process.exitCode=7;}
else if(mode==='signal'){emitWitness();process.kill(process.pid,'SIGTERM');}
else if(mode==='runtime-error')throw new Error('PRIVATE_RUNTIME_MARKER');
else if(mode==='complete-private-stderr'){fs.writeSync(2,'PRIVATE_VALID_STDERR_MARKER');complete();}
else if(mode==='stdout-overflow'){fs.writeSync(1,Buffer.alloc(1024*1024+1,32));complete();}
else if(mode==='witness-overflow'){fs.writeSync(3,Buffer.alloc(512*1024+1,32));complete();}
else if(mode==='stderr-large'){fs.writeSync(2,Buffer.alloc(3*1024*1024,120));fs.writeSync(2,'PRIVATE_STDERR_🚀_MARKER');complete();}
else if(mode==='both-invalid'){fs.writeSync(1,'PRIVATE_TERMINAL_MARKER');fs.writeSync(3,'PRIVATE_WITNESS_MARKER\\n');process.exitCode=7;}
else if(mode==='both-overflow'){fs.writeSync(1,Buffer.alloc(3*1024*1024,32));fs.writeSync(3,Buffer.alloc(2*1024*1024,32));}
else if(mode==='stdout-exact'){fs.writeSync(1,' '.repeat(1024*1024-Buffer.byteLength(terminal)));complete();}
else if(mode==='witness-exact'){const proof=witnessText();fs.writeSync(3,proof+' '.repeat(512*1024-Buffer.byteLength(proof)-1)+'\\n');fs.writeSync(1,terminal);}
else throw Error('unlisted test mode');
fs.writeFileSync(path.join(process.cwd(),'finished.txt'),'finished');
`);
  const run = (mode, overrides = {}) => runFunctionsDeployment(executable, [mode, "--json", "literal argument"], { root, context, contextPath, observerPath, ...overrides });
  try { return await action({ root, run, context, contextPath, observerPath }); }
  finally { await rm(root, { recursive: true, force: true }); }
}

describe("interrupted deployment transport", () => {
  it.each(["interrupted", "interrupted-not-started"])("retains %s as unknown outcomes, independently of terminal absence", async mode => fixture(async ({run}) => {
    const result = await run(mode);
    expect(result.status).toBe(1);
    expect(result.completion.terminalSuccess).toBe(false);
    expect(result.completion.witness.status).toBe("INTERRUPTED");
    expect(result.completion.diagnostics).toMatchObject({childState: "EXIT_NONZERO", terminalState: "MISSING", witnessState: "INTERRUPTED",
      transportCode: "functions-process-exit-failed", stdoutBytesCapped: 0, outputReadFailed: false, stderrObserved: false});
    expect(sanitizeProcessDiagnostics(result.completion.diagnostics)).toEqual(result.completion.diagnostics);
  }));
});

async function captureParentStreamWrites(action) {
  const stdout = [], stderr = [];
  const capture = calls => (chunk, encoding, callback) => {
    calls.push(Buffer.isBuffer(chunk) ? chunk.toString("utf8") : String(chunk));
    const done = typeof encoding === "function" ? encoding : callback;
    if (typeof done === "function") done();
    return true;
  };
  const stdoutSpy = vi.spyOn(process.stdout, "write").mockImplementation(capture(stdout));
  const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(capture(stderr));
  let result;
  try { result = await action(); }
  finally { stdoutSpy.mockRestore(); stderrSpy.mockRestore(); }
  // Assertions run only after both real streams are restored, so failed tests
  // remain visible and Vitest's reporting cannot satisfy or hide these checks.
  return { result, stdout, stderr };
}

function expectUnavailableStart(result, childState, code, status = null) {
  expect(result).toEqual({ status, signal: null, error: code, completion: { code, diagnostics: {
    schemaVersion: "sodc-functions-process-diagnostics/v1", childState,
    terminalState: "UNAVAILABLE", witnessState: "UNAVAILABLE", transportCode: code,
    outputReadFailed: null, stdoutBytesCapped: null, witnessBytesCapped: null, stderrObserved: null } } });
  expect(result.completion).not.toHaveProperty("terminalSuccess");
  expect(result.completion).not.toHaveProperty("witness");
}

function writeCompleteChannels(child, context) {
  child.stdout.write('{"status":"success","result":{}}');
  child.stdio[3].write(`${JSON.stringify({schemaVersion: "sodc-functions-deploy-witness/v1", attemptId: context.attemptId,
    bindingSha256: context.bindingSha256, guardSha256: context.guardSha256, projectId: context.projectId, region: context.region,
    status: "COMPLETE", reason: null, endpoints: [{id: "getSectionForUser", operation: "update", outcome: "success"}]})}\n`);
}

describe("guarded Functions child process transport", () => {
  it("runs the required preload/arguments/env/cwd once and returns only strict completion evidence", async () => fixture(async ({ run, root }) => {
    const result = await run("complete");
    expect(result).toMatchObject({ status: 0, signal: null, completion: { terminalSuccess: true, code: null, witness: { status: "COMPLETE" } } });
    expect(Object.keys(result).sort()).toEqual(["status", "signal", "completion"].sort());
    expect(await readFile(path.join(root, "starts.txt"), "utf8")).toBe("1\n");
    expect(result).not.toHaveProperty("stdout"); expect(result).not.toHaveProperty("stderr");
  }));
  it.each(["partial", "rejected"])("retains a valid %s witness for the parent to classify", async mode => fixture(async ({ run }) => {
    const result = await run(mode);
    expect(result.status).toBe(0); expect(result.completion.terminalSuccess).toBe(true); expect(result.completion.code).toBeNull();
    expect(result.completion.witness.status).toBe(mode === "partial" ? "PARTIAL" : "REJECTED");
  }));
  it("handles independently split terminal/witness bytes", async () => fixture(async ({ run }) => {
    expect((await run("split")).completion).toMatchObject({ terminalSuccess: true, code: null, witness: { status: "COMPLETE" } });
  }));
  it.each([
    ["complete", "EXIT_ZERO", "SUCCESS", "COMPLETE", null],
    ["no-witness", "EXIT_ZERO", "SUCCESS", "MISSING", "functions-witness-missing"],
    ["no-terminal", "EXIT_ZERO", "MISSING", "COMPLETE", "functions-terminal-result-invalid"],
    ["no-output", "EXIT_ZERO", "MISSING", "MISSING", "functions-terminal-result-invalid"],
    ["duplicate-witness", "EXIT_ZERO", "SUCCESS", "FRAMING_INVALID", "functions-witness-framing-invalid"],
    ["malformed-witness", "EXIT_ZERO", "SUCCESS", "INVALID", "functions-witness-invalid"],
    ["terminal-error", "EXIT_ZERO", "INVALID", "COMPLETE", "functions-terminal-result-invalid"],
    ["nonzero", "EXIT_NONZERO", "SUCCESS", "COMPLETE", "functions-process-exit-failed"],
    ["signal", "SIGNALED", "MISSING", "COMPLETE", "functions-process-exit-failed"],
    ["both-invalid", "EXIT_NONZERO", "INVALID", "INVALID", "functions-process-exit-failed"],
    ["partial", "EXIT_ZERO", "SUCCESS", "PARTIAL", null],
    ["rejected", "EXIT_ZERO", "SUCCESS", "REJECTED", null],
  ])("keeps the independent channel observations for %s", async (mode, childState, terminalState, witnessState, transportCode) => fixture(async ({run}) => {
    const {completion} = await run(mode), diagnostics = completion.diagnostics;
    expect(diagnostics).toMatchObject({childState, terminalState, witnessState, transportCode, outputReadFailed: false});
    expect(sanitizeProcessDiagnostics(diagnostics)).toEqual(diagnostics);
    expect(completion.code).toBe(transportCode);
    if (terminalState === "MISSING") expect(diagnostics.stdoutBytesCapped).toBe(0);
    else expect(diagnostics.stdoutBytesCapped).toBeGreaterThan(0);
    if (witnessState === "MISSING") expect(diagnostics.witnessBytesCapped).toBe(0);
    else expect(diagnostics.witnessBytesCapped).toBeGreaterThan(0);
  }));
  it("retains simultaneous overflows with saturated counts while draining both pipes", async () => fixture(async ({run, root}) => {
    const {completion} = await run("both-overflow");
    expect(completion.diagnostics).toMatchObject({terminalState: "OVERFLOW", witnessState: "OVERFLOW",
      stdoutBytesCapped: STDOUT_LIMIT + 1, witnessBytesCapped: WITNESS_LIMIT + 1, transportCode: "functions-process-stdout-overflow"});
    expect(await readFile(path.join(root, "finished.txt"), "utf8")).toBe("finished");
    expect(await readFile(path.join(root, "starts.txt"), "utf8")).toBe("1\n");
  }));
  it.each([["stdout-exact", "stdoutBytesCapped", STDOUT_LIMIT], ["witness-exact", "witnessBytesCapped", WITNESS_LIMIT]])("accepts exactly the %s byte limit", async (mode, field, limit) => fixture(async ({run}) => {
    const {completion} = await run(mode);
    expect(completion).toMatchObject({terminalSuccess: true, code: null, witness: {status: "COMPLETE"}, diagnostics: {
      terminalState: "SUCCESS", witnessState: "COMPLETE", [field]: limit}});
  }));
  it.each([
    ["no-witness", "functions-witness-missing"], ["no-terminal", "functions-terminal-result-invalid"], ["no-output", "functions-terminal-result-invalid"],
    ["duplicate-witness", "functions-witness-framing-invalid"], ["truncated-witness", "functions-witness-framing-invalid"],
    ["malformed-witness", "functions-witness-invalid"], ["wrong-binding", "functions-witness-invalid"], ["private-extra-witness", "functions-witness-invalid"],
    ["terminal-error", "functions-terminal-result-invalid"], ["terminal-progress", "functions-terminal-result-invalid"],
    ["duplicate-terminal", "functions-terminal-result-invalid"], ["hosting-result", "functions-terminal-result-invalid"],
    ["duplicate-terminal-member", "functions-terminal-result-invalid"], ["split-utf8-error", "functions-terminal-result-invalid"],
  ])("rejects %s using a fixed code with no raw private output", async (mode, code) => fixture(async ({ run }) => {
    const result = await run(mode);
    expect(result.status).toBe(0); expect(result.completion.code).toBe(code);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_");
  }));
  it("reports a nonzero child exit while retaining only validated witness metadata", async () => fixture(async ({ run }) => {
    const result = await run("nonzero");
    expect(result).toMatchObject({ status: 7, signal: null, completion: { code: "functions-process-exit-failed", witness: { status: "COMPLETE" } } });
  }));
  it("reports signal termination without restarting the child", async () => fixture(async ({ run, root }) => {
    const result = await run("signal");
    expect(result).toMatchObject({ status: null, signal: "SIGTERM", completion: { code: "functions-process-exit-failed" } });
    expect(await readFile(path.join(root, "starts.txt"), "utf8")).toBe("1\n");
  }));
  it("sanitizes spawn failure rather than returning its error message or path", async () => fixture(async ({ run, root }) => {
    const previousCalls = spawn.mock.calls.length;
    const result = await run("complete", { root: path.join(root, "PRIVATE_MISSING_DIRECTORY") });
    expectUnavailableStart(result, "START_FAILED", "functions-process-start-failed", -2);
    expect(spawn).toHaveBeenCalledTimes(previousCalls + 1);
    await expect(readFile(path.join(root, "starts.txt"))).rejects.toThrow();
    expect(JSON.stringify(result)).not.toContain("PRIVATE_");
  }));
  it("records a synchronous spawn refusal without a child or raw error", async () => fixture(async ({run, root}) => {
    const previousCalls = spawn.mock.calls.length;
    const result = await run("complete", {root: 42});
    expectUnavailableStart(result, "START_FAILED", "functions-process-start-failed");
    expect(spawn).toHaveBeenCalledTimes(previousCalls + 1);
    expect(sanitizeProcessDiagnostics(result.completion.diagnostics)).toEqual(result.completion.diagnostics);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_");
    await expect(readFile(path.join(root, "starts.txt"))).rejects.toThrow();
  }));
  it("does not validate channel bytes after an asynchronous start failure", async () => fixture(async ({run, context, root}) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdio = [null, child.stdout, child.stderr, new PassThrough()];
    spawn.mockImplementationOnce(() => {
      queueMicrotask(() => {
        child.emit("error", new Error("PRIVATE_START_FAILURE"));
        writeCompleteChannels(child, context);
        child.emit("close", -2, null);
      });
      return child;
    });
    const captured = await captureParentStreamWrites(() => run("complete"));
    expectUnavailableStart(captured.result, "START_FAILED", "functions-process-start-failed", -2);
    await expect(readFile(path.join(root, "starts.txt"))).rejects.toThrow();
    expect(captured.stdout).toEqual([]); expect(captured.stderr).toEqual([]); expect(JSON.stringify(captured)).not.toContain("PRIVATE_");
  }));
  it.each([["stdout", 0], ["stderr", 0], ["witness", 0], ["stdout", 7], ["stderr", 7], ["witness", 7]])(
    "retains valid channels and read-failure priority for %s error with exit %i", async (stream, status) => fixture(async ({run, context}) => {
    const child = new EventEmitter(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.stdio = [null, child.stdout, child.stderr, new PassThrough()];
    spawn.mockImplementationOnce(() => {
      queueMicrotask(() => {
        writeCompleteChannels(child, context);
        ({stdout: child.stdout, stderr: child.stderr, witness: child.stdio[3]})[stream].emit("error", new Error("PRIVATE_STREAM_FAILURE"));
        child.emit("close", status, null);
      });
      return child;
    });
    const captured = await captureParentStreamWrites(() => run("complete"));
    expect(captured.result).toMatchObject({status, signal: null});
    expect(captured.result.completion).toMatchObject({terminalSuccess: true, witness: {status: "COMPLETE"}, code: "functions-process-output-read-failed",
      diagnostics: {childState: status === 0 ? "EXIT_ZERO" : "EXIT_NONZERO", terminalState: "SUCCESS", witnessState: "COMPLETE", outputReadFailed: true,
        transportCode: "functions-process-output-read-failed"}});
    expect(captured.stdout).toEqual([]); expect(captured.stderr).toEqual([]); expect(JSON.stringify(captured)).not.toContain("PRIVATE_");
  }));
  it("a private runtime error never reaches returned metadata or parent console", async () => fixture(async ({ run }) => {
    const log = vi.spyOn(console, "log"), error = vi.spyOn(console, "error");
    try {
      const result = await run("runtime-error");
      expect(result.status).not.toBe(0); expect(JSON.stringify(result)).not.toContain("PRIVATE_");
      expect(log).not.toHaveBeenCalled(); expect(error).not.toHaveBeenCalled();
    } finally { log.mockRestore(); error.mockRestore(); }
  }));
  it("does not forward valid CLI stdout or private stderr to parent streams", async () => fixture(async ({ run }) => {
    const captured = await captureParentStreamWrites(() => run("complete-private-stderr"));
    expect(captured.result).toMatchObject({ status: 0, completion: { terminalSuccess: true, code: null, witness: { status: "COMPLETE" } } });
    expect(captured.result.completion.diagnostics.stderrObserved).toBe(true);
    expect(captured.stdout).toEqual([]); expect(captured.stderr).toEqual([]);
    expect(JSON.stringify(captured)).not.toContain("PRIVATE_");
  }));
  it.each(["terminal-error", "terminal-progress", "runtime-error"])("does not forward %s private child output to parent streams", async mode => fixture(async ({ run }) => {
    const captured = await captureParentStreamWrites(() => run(mode));
    expect(captured.result.completion.terminalSuccess).toBe(false);
    if (mode === "runtime-error") expect(captured.result.status).not.toBe(0);
    else expect(captured.result.completion.code).toBe("functions-terminal-result-invalid");
    expect(captured.stdout).toEqual([]); expect(captured.stderr).toEqual([]);
    expect(JSON.stringify(captured)).not.toContain("PRIVATE_");
  }));
  it.each([["stdout-overflow", "functions-process-stdout-overflow"], ["witness-overflow", "functions-process-witness-overflow"]])("keeps draining %s without killing or retrying", async (mode, code) => fixture(async ({ run, root }) => {
    const result = await run(mode);
    expect(result.status).toBe(0); expect(result.completion.code).toBe(code);
    expect(await readFile(path.join(root, "finished.txt"), "utf8")).toBe("finished");
    expect(await readFile(path.join(root, "starts.txt"), "utf8")).toBe("1\n");
  }));
  it("drains large stderr without retaining it or deadlocking", async () => fixture(async ({ run, root }) => {
    const result = await run("stderr-large");
    expect(result).toMatchObject({ status: 0, completion: { code: null, witness: { status: "COMPLETE" } } });
    expect(result.completion.diagnostics.stderrObserved).toBe(true);
    expect(JSON.stringify(result)).not.toContain("PRIVATE_"); expect(await readFile(path.join(root, "finished.txt"), "utf8")).toBe("finished");
  }));
  it("invalid context blocks before starting any child", async () => fixture(async ({ run, context, root }) => {
    const previousCalls = spawn.mock.calls.length;
    const result = await run("complete", { context: { ...context, privateField: "PRIVATE_CONTEXT_MARKER" } });
    expectUnavailableStart(result, "NOT_STARTED", "functions-process-context-invalid");
    expect(spawn).toHaveBeenCalledTimes(previousCalls);
    await expect(readFile(path.join(root, "starts.txt"))).rejects.toThrow(); expect(JSON.stringify(result)).not.toContain("PRIVATE_");
  }));
});

import { StringDecoder } from "node:string_decoder";

const warningPattern = /(^|[^a-z])(?:warn|warnings?)([^a-z]|$)|[a-z]+warning\b|::warning::/i;
// Exact, uncoloured grammar emitted by deployment-check-lib. Failed audits and
// warnings embedded in other text/annotations still fail the wrapper.
const passingAuditSummary = /^Summary: (?:0|[1-9]\d*) passed, 0 failed, 0 warnings, (?:0|[1-9]\d*) skipped\.$/;

/** One instance per output stream: chunks are not logical lines or UTF-8 units. */
export function createWarningLineScanner(onWarning) {
  const decoder = new StringDecoder("utf8");
  let pending = "", ended = false;
  function inspect(line) {
    if (line.endsWith("\r")) line = line.slice(0, -1);
    if (warningPattern.test(line) && !passingAuditSummary.test(line)) onWarning(line);
  }
  function consume(text) {
    pending += text;
    let newline;
    while ((newline = pending.indexOf("\n")) !== -1) {
      inspect(pending.slice(0, newline));
      pending = pending.slice(newline + 1);
    }
  }
  return {
    write(chunk) {
      if (ended) throw new Error("Output stream already ended");
      consume(decoder.write(chunk));
    },
    end() {
      if (ended) return;
      ended = true;
      consume(decoder.end());
      if (pending) inspect(pending);
      pending = "";
    },
  };
}

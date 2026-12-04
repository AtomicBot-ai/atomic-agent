// ATO-2765: main/agent-exit-cause.ts, against the built output (npm run build first).
// The give-up card names a silent exit from its code instead of showing no cause.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { agentExitCauseLine, formatExitCode } = require("../out/main/agent-exit-cause.js");

test("a Windows exit 1 within seconds with no error line is named as ended from outside", () => {
  const line = agentExitCauseLine(null, { exitCode: 1, signal: null, uptimeMs: 3_000 }, 0, "win32");
  assert.match(line, /without reporting any error/);
  assert.match(line, /antivirus/);
  assert.match(line, /\(exit code 1\)$/);
});

test("the same exit off Windows does not blame antivirus", () => {
  const line = agentExitCauseLine(null, { exitCode: 1, signal: null, uptimeMs: 3_000 }, 0, "linux");
  assert.match(line, /without reporting any error/);
  assert.doesNotMatch(line, /antivirus/);
});

test("Windows status codes read as words, the code in hex", () => {
  const dll = agentExitCauseLine(null, { exitCode: 0xc0000142, signal: null, uptimeMs: 500 }, 0, "win32");
  assert.match(dll, /could not load/);
  assert.match(dll, /\(exit code 0xC0000142\)$/);
  const killed = agentExitCauseLine(null, { exitCode: 0x40010004, signal: null }, 0, "win32");
  assert.match(killed, /Another program ended the agent/);
});

test("the agent's own sentence wins and gets the exit code after it", () => {
  const line = agentExitCauseLine("The disk is full.", { exitCode: 1, signal: null, uptimeMs: 100 }, 2, "win32");
  assert.equal(line, "The disk is full. (exit code 1)");
});

test("error lines with no known cause are not called silent", () => {
  const line = agentExitCauseLine(null, { exitCode: 1, signal: null, uptimeMs: 100 }, 3, "win32");
  assert.doesNotMatch(line, /without reporting/);
  assert.match(line, /Collect logs/);
});

test("a long-running exit with no lines is not blamed on another program", () => {
  const line = agentExitCauseLine(null, { exitCode: 1, signal: null, uptimeMs: 3_600_000 }, 0, "win32");
  assert.doesNotMatch(line, /another program/);
});

test("no exit seen: the agent's sentence or nothing, as before", () => {
  assert.equal(agentExitCauseLine(null, null, 0, "win32"), null);
  assert.equal(agentExitCauseLine("x", null, 0, "win32"), "x");
});

test("codes print as Windows shows them", () => {
  assert.equal(formatExitCode(1), "1");
  assert.equal(formatExitCode(3221225794), "0xC0000142");
});

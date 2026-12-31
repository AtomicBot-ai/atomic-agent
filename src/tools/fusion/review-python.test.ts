import { it, expect, vi, afterEach, describe } from "vitest";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { inspectPython, combinePython, splitFragment, verifyContract } from "./review-python.js";
import { assembleDossier, sha } from "./review-contract.js";
import { runReview } from "./review-phases.js";
import { ReviewStore } from "./review-store.js";
const p = {
  file: "part.py",
  functions: { f: ["x"], test: [] },
  imports: ["math"],
  maxLines: 10,
  tests: ["ring"],
};
const code = "def f(x): return x\ndef test(): return True\n";
const win = process.platform === "win32";
const exe = spawnSync(win ? "where.exe" : "which", [win ? "python.exe" : "python3"], {
  encoding: "utf8",
}).stdout?.split(/\r?\n/)[0];
afterEach(() => vi.unstubAllEnvs());
it("only extracts an explicitly permitted single block", () => {
  const block = "~~~".replaceAll("~", String.fromCharCode(96));
  const x = block + "python\n" + code + block;
  expect(() => combinePython(x, p)).toThrow();
  expect(combinePython(x, { ...p, allowFence: true })).toBe(code);
  expect(() => combinePython(x + x, { ...p, allowFence: true })).toThrow();
  expect(() => verifyContract({ ...p, file: "../bad.py" })).toThrow();
  vi.stubEnv("ATOMIC_ADVISOR_PYTHON", "python");
  expect(() => inspectPython(code, p)).toThrow(/configured/);
});
describe.skipIf(!exe)("operator parser", () => {
  it.each([
    "def f(",
    "# def f(x)\ndef test(): return 1",
    "def f(y): return 3\ndef test(): return 1",
    "import os\n" + code,
    code + "def test(): pass",
    code + "#\n".repeat(12),
    code + "return 0",
  ])("rejects %s", (src) => {
    vi.stubEnv("ATOMIC_ADVISOR_PYTHON", exe);
    expect(() => inspectPython(src, p)).toThrow();
  });
  it("parses without execution and only joins a checked prefix", () => {
    vi.stubEnv("ATOMIC_ADVISOR_PYTHON", exe);
    inspectPython("raise SystemExit()\n" + code, p);
    expect(splitFragment("def f(x):\n return (\ndef test():", p)).toBeUndefined();
    const cut = splitFragment("def f(x): return x\ndef test():\n ret", p);
    expect(cut?.first).toBe("test");
    expect(() => combinePython(code, p, cut)).toThrow();
  });
  it.each(["length", "stop"])("verify interrupted replies and test-bound release (%s)", async (stop) => {
    vi.stubEnv("ATOMIC_ADVISOR_PYTHON", exe);
    const root = mkdtempSync(join(tmpdir(), "code-"));
    try {
      const store = new ReviewStore(root, root);
      const { plan, data } = assembleDossier(
        {
          source: "runtime",
          cycleId: "G36",
          mode: "full",
          scope: "offline",
          role: "build",
          python: p,
          mandate: "Python",
          criteria: [{ id: "A", reads: ["spec.txt"], requirement: "functions" }],
        },
        [{ name: "spec.txt", text: "functions required" }],
      );
      const id = store.create(plan, data);
      const pass = JSON.stringify({
        items: [
          {
            id: "A",
            grade: "PASS",
            reason: "functions ok",
            quotes: [{ file: "spec.txt", quote: "functions" }],
          },
        ],
      });
      const replies = [
        { content: "def f(x): return x\ndef test(): return (", stop },
        { stop: "stop", content: stop === "stop" ? code : "def test(): return True\n" },
        { content: pass },
        { content: pass },
      ];
      const end = await runReview(
        store,
        id,
        { model: "test", provider: "fixture", send: async () => replies.shift()! },
        new AbortController().signal,
      );
      expect(end.state).toBe("testing");
      expect(!!end.usage.entries[1]?.prefixSha256).toBe(stop === "length");
      expect(() => store.exportPython(id)).toThrow();
      expect(() => store.attest(id, { sha256: sha("other"), results: { ring: "ok" } })).toThrow();
      expect(() => store.attest(id, { sha256: sha(code), results: { ring: "bad" } })).toThrow();
      store.attest(id, { sha256: sha(code), results: { ring: "ok" } });
      expect(store.exportPython(id).code).toBe(code);
      expect(() => store.attest(id, { sha256: sha(code), results: { ring: "ok" } })).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

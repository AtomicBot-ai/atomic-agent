import { describe, expect, it } from "vitest";
import { parseDelegateArgs } from "./delegate-args.js";
import type { ExecutionEvidence } from "./judge-evidence.js";
import { checkRequiredReads, legacyRead, validRequiredReads } from "./required-reads.js";

type Action = NonNullable<ExecutionEvidence["actions"]>[number];
const path = "in/D1.md";
const whole = [{ path }];
const range = [{ path, startLine: 1, endLine: 10 }];
function read(first: number, last: number, id = "E1", total = 120): Action {
  return {
    id, sessionId: "s", phase: "initial", step: 1, tool: "os.fs.read",
    status: "ok", path, cwd: ".", terminal: false,
    readCoverage: {startLine: first, endLine: last, totalLines: total,
      truncated: false, numbered: false, prefixHash: "0123456789abcdef"},
  };
}
const execution = (...actions: Action[]): ExecutionEvidence => ({
  actions, omitted: false, shells: [], shellCalls: 0, terminalCalls: 0, operations: actions.length,
});

describe("Advisor V2.26 mandatory reads", () => {
  const parse = (requiredReads: unknown) => parseDelegateArgs({tasks: [
    {id: "d", instructions: "Review", files: ["out.txt"], requiredReads},
  ]});
  it("keeps explicit inclusive intervals in the task", () => {
    expect(parse(range)).toMatchObject({ok: true, tasks: [{requiredReads: range}]});
    expect(validRequiredReads(whole, [], "other")).toBe(false);
  });
  for (const [i, value] of [
    [], null, [null], [path], [...whole, ...whole], [{path: "../x"}], [{path: "out.txt"}],
    [{path: "secret.key"}], [{path: "x", limit: 1}], [{path, startLine: 1}],
    [{path, endLine: 10}], [{path, startLine: 2, endLine: 1}], [{path, startLine: 0, endLine: 1}],
    [{path, startLine: 1, endLine: 1.5}], Array.from({length: 13}, (_, n) => ({path: "file"+n})),
  ].entries()) it("rejects malformed or unsafe contract " + i, () => expect(parse(value).ok).toBe(false));

  it("only recognises the narrow legacy whole-file instruction", () => {
    expect(legacyRead("Read all of in/D1.md, write x", [])).toEqual(whole);
    expect(legacyRead("Leggi integralmente in/D1.md.", [])).toEqual(whole);
    expect(legacyRead("Do not read all of in/D1.md", [])).toBeUndefined();
    expect(legacyRead("Read all of in/D1.md except line 2", [])).toBeUndefined();
  });

  it.each([[1,60,61,120], [1,80,60,120], [61,120,1,60]])("merges %i-%i and %i-%i", (a,b,c,d) => {
    const result = checkRequiredReads(whole, execution(read(a,b), read(c,d,"E2")));
    expect(result.code).toBe("MATCH");
    expect(result.actionIds.sort()).toEqual(["E1","E2"]);
  });
  it("exposes the first gap and never counts a requested range as returned", () => {
    expect(checkRequiredReads(whole, execution(read(1,60),read(70,120,"E2"))))
      .toMatchObject({code:"INCOMPLETE", nextLine:61});
    expect(checkRequiredReads(range, execution(read(1,10))).code).toBe("MATCH");
    expect(checkRequiredReads(range, execution(read(1,9))).code).toBe("INCOMPLETE");
    expect(checkRequiredReads(whole, execution(read(0,0,"E1",0))).code).toBe("MATCH");
    expect(checkRequiredReads(range, execution(read(0,0,"E1",0))).code).toBe("INCOMPLETE");
    expect(checkRequiredReads(whole, execution(read(0,0))).code).toBe("INCOMPLETE");
  });
  it("does not confuse incidental reads with mandatory inputs", () => {
    const extra = {...read(1,10,"E2"), path:"other.md"};
    expect(checkRequiredReads(whole, execution(extra)).code).toBe("MISSING");
    expect(checkRequiredReads(whole, execution(read(1,120), extra)).code).toBe("MATCH");
    expect(checkRequiredReads([...whole,{path:extra.path}], execution(read(1,120),extra)).code).toBe("INCOMPLETE");
  });
  it("rejects omitted evidence and invalidates a read after a write", () => {
    const e = execution(read(1,120));
    expect(checkRequiredReads(whole, {...e, sessionsOmitted:true}).code).toBe("OMITTED");
    expect(checkRequiredReads(whole, undefined).code).toBe("MISSING");
    expect(checkRequiredReads(whole, execution(read(1,120), {...read(1,120,"E2"),tool:"os.fs.write"})).code).toBe("MISSING");
  });
  const tail = read(61,120,"E2");
  const c = tail.readCoverage!;
  for (const [i, patch] of ([
    {sessionId:"other"}, {sessionId:"unavailable"}, {phase:"takeover"}, {status:"error"},
    {readCoverage:null}, {readCoverage:{...c,totalLines:121}}, {readCoverage:{...c,prefixHash:"9876543210abcdef"}},
    {readCoverage:{...c,truncated:true}}, {readCoverage:{...c,startLine:0}}, {readCoverage:{...c,endLine:121}},
  ] satisfies Partial<Action>[]).entries()) {
    it("does not join incompatible or incomplete spans " + i, () => {
      expect(checkRequiredReads(whole,execution(read(1,60),{...tail,...patch})).code).not.toBe("MATCH");
    });
  }
});

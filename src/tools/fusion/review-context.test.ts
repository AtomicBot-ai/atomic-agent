import { requestedMeasurements } from "./review-context.js";
import { describe, expect, it } from "vitest";
import { join } from "node:path";
import { directOnly, reviewerContext, inconsistentVote } from "./review-context.js";
import { verifyReadPlan } from "./read-plan.js";
import { validVotes } from "./judge-format.js";
import { renderJudgePrompt } from "./judge.js";
import type { DelegateTask } from "./delegate-args.js";

const task = (id: string, instructions: string, role: DelegateTask["role"] = "explore"): DelegateTask => ({
  id,
  title: id,
  instructions,
  role,
});
describe("OP3 mandate", () => {
  it.each([
    "calcolo diretto",
    "solo risposta diretta senza strumenti",
    "non delegare",
    "senza deleghe",
    "senza alcuna delega",
    "do not delegate",
    "without tools",
  ])("veto %s", (message) => expect(directOnly(message)).toBe(true));
  it.each([
    'Spiega "non delegare"',
    "Usa fusion.delegate con due incarichi ciascuno senza strumenti",
    "Calcola il volume",
    "Chiama fusion.delegate con due incarichi di sola risposta",
  ])("no veto for %s", (message) => expect(directOnly(message)).toBe(false));
  it("passes the original dimensions to an independent judge after secret filtering", () => {
    const request = "Ø24 mm, h=64. Gioco 0.02 mm.\npassword: hidden123";
    const prompt = renderJudgePrompt({
      task: task("a", "Use shared dimensions"),
      items: [],
      facts: [],
      evidence: "x",
      request,
    });
    expect(prompt).toContain("Ø24 mm, h=64. Gioco 0.02 mm.");
    expect(prompt).not.toContain("hidden123");
    expect(reviewerContext(request)?.sha256).toHaveLength(64);
  });
  it("restores the requested roles independently of order or incomplete briefs", () => {
    const tasks = [task("A", "Decidi P2", "review"), task("B", "Decidi P2")];
    const p = verifyReadPlan(
      tasks,
      "Al ruolo explore assegna la lettura di misure-0.csv e la decisione per P2 con tolleranza 0.01 mm3. Al ruolo review assegna la lettura di misure-1.csv e la stessa decisione.",
    );
    expect(p.ok).toBe(true);
    expect(tasks.map((t) => t.requiredReads)).toEqual([
      [{ path: "misure-1.csv" }],
      [{ path: "misure-0.csv" }],
    ]);
  });
  it("rejects a swapped or ambiguous assignment", () => {
    const request = "explore legge a.csv e b.csv";
    for (const tasks of [
      [task("x", "Leggi a.csv", "review"), task("y", "Leggi b.csv")],
      [task("a", "x"), task("b", "y")],
    ]) {
      expect(verifyReadPlan(tasks, request).ok).toBe(false);
      expect(tasks.every((t) => !t.requiredReads)).toBe(true);
    }
  });
  it.each([true, false])("binds two CSVs to P4, with absolute brief %s", (absolute) => {
    const dir = process.cwd();
    const tasks = [
      task("a", "Non scrivere o leggere file", "build"),
      task(
        "b",
        "Leggi esclusivamente " +
          (absolute ? join(dir, "misure-0.csv") : "misure-0.csv") +
          " e misure-1.csv con os.fs.read, PASS o FAIL a 0.01 mm3",
      ),
      task("c", "Non leggere o scrivere file", "review"),
    ];
    const p = verifyReadPlan(
      tasks,
      "Plan deduce la correzione, explore legge misure-0.csv e misure-1.csv e decide P4 con tolleranza 0.01 mm3, review verifica.",
      true,
      dir,
    );
    expect(p.ok).toBe(true);
    expect(tasks.map((t) => t.requiredReads)).toEqual([
      undefined,
      [{ path: "misure-0.csv" }, { path: "misure-1.csv" }],
      undefined,
    ]);
  });
  it("does not grant a path outside the current workspace", () => {
    expect(
      verifyReadPlan([task("x", "Leggi " + join(process.cwd(), "..", "a.csv"))], "P4", true, process.cwd())
        .ok,
    ).toBe(false);
  });
  it.each([
    ["FAIL", "Quote corrette. Quindi PASS."],
    ["PASS", "Check. Final verdict: FAIL."],
    ["PASS", "RISERVA"],
    ["PARTIAL", "Therefore PASS"],
  ])("detects explicit conclusion %s %s", (grade, reason) => {
    expect(inconsistentVote(grade, reason)).toBe(true);
    expect(validVotes([{ id: "a", verdict: grade, why: reason }], ["a"], true)).toBe(false);
  });
  it("distinguishes findings from a vote", () => {
    expect(
      validVotes([{ id: "a", pass: true, why: "Correttamente classificato come FAIL." }], ["a"], false),
    ).toBe(true);
    expect(validVotes([{ id: "a", pass: true, why: "Quindi FAIL." }], ["a"], false)).toBe(false);
  });
});

it("understands explicit prohibitions in a mixed P3 job", () => {
  const tasks = [
    task("A", "Non leggere né scrivere file.", "build"),
    task("B", "Rispondi senza strumenti.", "review"),
  ];
  const p = verifyReadPlan(tasks, "Nessuna scrittura o lettura di file e nessuna esecuzione.");
  expect(p).toEqual({ ok: true, repairs: [] });
  expect(verifyReadPlan([task("A", "Leggi a.txt")], "Nessuna scrittura o lettura di file.").ok).toBe(false);
});
it.each(["id,x\nA,1\nA,2", "id,x\nA,formula", "id,x\nA,1,3", "id,x,x\nA,1,2", 'id,x\nA,"4"', "id,x\nB,2"])(
  "withholds ambiguous or unrequested cells %s",
  (data) => {
    expect(requestedMeasurements(data, "A x")).toBeUndefined();
  },
);

it("does not mistake the word file for a requested measurement", () => {
  const data =
    "id,file,volume_mm3,diff_mm3\nP2,test2.step,143605.557971,456.000000\nP3,test3.step,222.0,12.0\n";
  const v = requestedMeasurements(
    data,
    "P2: diff_mm3 con tolleranza 0.01 mm3. Niente scritture, shell o altri file.",
  );
  expect(v).toContain("P2,456.000000");
  expect(v).not.toMatch(/test2|volume|222|P3/);
});

describe("OP3 CSV read boundaries", () => {
  const request = "Al ruolo explore assegna la lettura di misure-0.csv. Al ruolo review assegna la lettura di misure-1.csv.";
  const suffix = ", nessuna scrittura, shell o accesso ad altri file";
  it("allows a closed restriction after the single assigned input without widening the read", () => {
    const tasks = (["explore", "review"] as const).map((role, i) =>
      task(role, 'Leggi esclusivamente misure-' + i + '.csv nel workspace mediante os.fs.read' + suffix + '. Riporta diff_mm3.', role),
    );
    expect(verifyReadPlan(tasks, request).ok).toBe(true);
    expect(tasks.map((t) => t.requiredReads)).toEqual([[{ path: "misure-0.csv" }], [{ path: "misure-1.csv" }]]);
  });
  it.each([" o altro.csv", " o altro.csv" + suffix, suffix + " o altro.csv"])(
    "keeps ambiguous alternatives blocked %s",
    (tail) => expect(verifyReadPlan([task("x", "Leggi misure-0.csv" + tail)]).ok).toBe(false),
  );
});

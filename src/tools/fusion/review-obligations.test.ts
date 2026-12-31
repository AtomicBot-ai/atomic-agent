import { describe, it, expect } from "vitest";
import { assembleDossier, freezePlan, type Plan } from "./review-contract.js";
import { technical } from "./review-facts.js";
import type { Measure } from "./review-obligations.js";
function inspect(
  values: Record<string, unknown>,
  rules: Measure[],
  goal = "Controlla la differenza simmetrica riportata in misure.json.",
  assurance?: Plan["assurance"],
) {
  const { plan, data } = assembleDossier(
    {
      source: "runtime",
      cycleId: "R1",
      scope: "offline",
      mode: "assisted",
      mandate: goal,
      assurance,
      criteria: [{ id: "A", reads: ["ordine.txt"], requirement: "prova" }],
      checks: rules,
    },
    [
      { name: "ordine.txt", text: "A" },
      { name: "misure.json", text: JSON.stringify(values) },
    ],
  );
  return technical(freezePlan(plan, data));
}
const local: Measure = {
  kind: "measure",
  criterion: "A",
  property: "local",
  file: "misure.json",
  path: ["scarto_mm3"],
  expected: 0,
  tolerance: 0.01,
  unit: "mm3",
};
const volume: Measure = { ...local, property: "volume", path: ["volume_mm3"], expected: 100 };
describe("independent measurements", () => {
  it("blocks missing local proof even with a passing volume", () =>
    expect(inspect({ volume_mm3: 100 }, [volume]).some((x) => !x.ok)).toBe(true));
  it.each([0, 0.01, 370.51978, -1, null, "0", false, undefined])("checks %s without coercion", (value) => {
    const [x] = inspect({ scarto_mm3: value }, [local]);
    expect(x!.ok).toBe(value === 0 || value === 0.01);
  });
  it("rejects a volume substituted as a local measurement", () =>
    expect(() => inspect({ volume_mm3: 0 }, [{ ...local, path: ["volume_mm3"] }])).toThrow());
  it("requires a proof per measured criterion", () =>
    expect(inspect({}, [], "Test", "measured")[0]?.ok).toBe(false));
  it("checks linked dimensions independently of the current number", () => {
    const dep: Measure = {
      ...local,
      property: "dependency",
      path: ["linked"],
      unit: "boolean",
      expected: true,
      tolerance: 0,
    };
    expect(
      inspect({ linked: false, major: 30 }, [dep], "Quota collegata indicata in misure.json")[0]?.ok,
    ).toBe(false);
  });
  it("rejects unit mismatch", () =>
    expect(() => inspect({ scarto_mm3: 0 }, [{ ...local, unit: "mm" }])).toThrow());
  it("requires the measured field to come from an authorised read", () =>
    expect(() => inspect({ scarto_mm3: 0 }, [local], "Verifica")).toThrow());
});

it.each([0, 5, null])("honours legacy exact local fields without accepting volume alone (%s)", (value) => {
  const { plan, data } = assembleDossier(
    {
      source: "runtime",
      cycleId: "P1",
      scope: "offline",
      mode: "full",
      mandate: "Scarto locale",
      criteria: [{ id: "A", reads: ["obs.json", "key.json"], requirement: "scarto locale" }],
      checks: [{ kind: "fields", file: "obs.json", expected: "key.json" }],
    },
    [
      { name: "obs.json", text: JSON.stringify({ volume_ok: true, scarto_mm3: value }) },
      { name: "key.json", text: '{"scarto_mm3":0}' },
    ],
  );
  expect(technical(freezePlan(plan, data)).every((f) => f.ok)).toBe(value === 0);
});

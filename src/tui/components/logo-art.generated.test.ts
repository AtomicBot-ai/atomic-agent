import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { CROSS_MARKS, type MarkScale } from "./logo-art.js";

/**
 * `logo-art.ts` is generated from `assets/logo.svg`. Hand-editing it is
 * how the old three hand-drawn copies drifted apart in the first place,
 * so re-run the generator and fail if the checked-in file has moved.
 */
describe("logo-art.ts", () => {
  it("is in sync with assets/logo.svg", () => {
    expect(() =>
      execFileSync("node", ["scripts/generate-logo-art.mjs", "--check"], {
        cwd: fileURLToPath(new URL("../../../", import.meta.url)),
        stdio: "pipe",
      }),
    ).not.toThrow();
  });

  const scales: readonly MarkScale[] = ["lg", "md", "sm", "xs"];

  it.each(scales)("draws %s the same size in both strokes", (scale) => {
    const block = CROSS_MARKS.block[scale];
    const ascii = CROSS_MARKS.ascii[scale];
    const measure = (rows: readonly string[]) => ({
      width: rows.reduce((acc, row) => Math.max(acc, row.length), 0),
      height: rows.length,
    });
    expect(measure(ascii)).toEqual(measure(block));
  });

  it("orders the scales strictly smallest-last", () => {
    const widths = scales.map((scale) =>
      CROSS_MARKS.ascii[scale].reduce((acc, r) => Math.max(acc, r.length), 0),
    );
    expect(widths[0]).toBeGreaterThan(widths[1]!);
    expect(widths[1]).toBeGreaterThan(widths[2]!);
    expect(widths[2]).toBeGreaterThan(widths[3]!);
  });

  it("draws SM as the three-row sign, fillets included", () => {
    // The rail uses this verbatim and `SIDEBAR_CHROME_ROWS` counts its
    // rows, so a change here is a change to the rail's budget.
    expect(CROSS_MARKS.block.sm).toHaveLength(3);
    expect(
      CROSS_MARKS.block.sm.reduce((acc, row) => Math.max(acc, row.length), 0),
    ).toBe(6);
    // The concave pair, and only the concave pair: filleting the hard
    // corners too would make the mark 4-fold symmetric.
    expect(CROSS_MARKS.block.sm[0]).toContain("▗");
    expect(CROSS_MARKS.block.sm[2]).toContain("▘");
    expect(CROSS_MARKS.block.sm.join("")).not.toContain("▖");
    expect(CROSS_MARKS.block.sm.join("")).not.toContain("▝");
  });

  it("draws XS as the two-row half-cell sign", () => {
    // The onboarding header's minimal tier and the splash's shortest
    // band both budget for exactly this footprint: 4 columns, 2 rows.
    const xs = CROSS_MARKS.block.xs;
    expect(xs).toHaveLength(2);
    expect(xs.reduce((acc, row) => Math.max(acc, row.length), 0)).toBe(4);
    // Same concave pair as SM — the corners that keep the sign
    // 180°-symmetric instead of collapsing into a generic 4-fold plus.
    expect(xs[0]).toContain("▗");
    expect(xs[1]).toContain("▘");
    expect(xs.join("")).not.toContain("▖");
    expect(xs.join("")).not.toContain("▝");
    // Face, half-cell face, shade — no wall tone at this size.
    for (const row of xs) {
      expect(row).toMatch(/^[ █░▗▘▄▀]*$/u);
    }
  });

  it("uses only ASCII in the ascii stroke", () => {
    for (const scale of scales) {
      for (const row of CROSS_MARKS.ascii[scale]) {
        expect(row).toMatch(/^[ #+.]*$/u);
      }
    }
  });
});

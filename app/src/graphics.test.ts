import { describe, expect, it } from "vitest";
import { graphicsIssues, guessGrid, imagePaths, mipLevels } from "./graphics";

describe("graphics", () => {
  it("mip levels", () => {
    expect(mipLevels(64, 64)).toBe(1);
    expect(mipLevels(120, 64)).toBe(4);
    expect(mipLevels(112, 64)).toBe(3);
    expect(mipLevels(100, 64)).toBe(0);
    expect(mipLevels(60, 30)).toBe(0);
  });
  it("issues", () => {
    expect(graphicsIssues("m/graphics/icons/a.png", 120, 64, 1000)).toEqual([]);
    expect(graphicsIssues("m/graphics/icons/a.png", 32, 32, 1000)[0].text).toMatch(/64 px/);
    expect(graphicsIssues("m/graphics/icons/a.png", 100, 64, 1000)[0].level).toBe("warn");
    expect(graphicsIssues("m/graphics/entity/hr-a.png", 512, 512, 1000)[0].text).toMatch(/hr_version/);
    expect(graphicsIssues("m/graphics/entity/a.png", 9000, 512, 1000)[0].text).toMatch(/8192/);
    expect(graphicsIssues("m/graphics/entity/a.png", 512, 512, 1000, 16)[0].text).toMatch(/16-bit/);
  });
  it("grid guesses", () => {
    expect(guessGrid(1024, 1024)).toEqual({ cols: 8, rows: 8 });
    expect(guessGrid(120, 64)).toEqual({ cols: 1, rows: 1 });
    expect(guessGrid(300, 77)).toEqual({ cols: 1, rows: 1 });
  });
  it("finds image paths in text", () => {
    const t = "Rendered `graphics/entity/elevator/elevator.png` and graphics/icons/elevator.png. See https://x.com/a.png";
    expect(imagePaths(t)).toEqual(["graphics/entity/elevator/elevator.png", "graphics/icons/elevator.png"]);
    expect(imagePaths("/tmp/out/shadow.png,")).toEqual(["/tmp/out/shadow.png"]);
  });
});

import { describe, expect, it } from "vitest";
import { classifyFileName, isProjectMarker } from "./classify-file-name.js";

describe("classifyFileName", () => {
  it("reads the last extension, case-insensitively", () => {
    expect(classifyFileName("Report.PDF")).toBe("pdf");
    expect(classifyFileName("archive.tar.gz")).toBe("archive");
    expect(classifyFileName("IMG_0001.HEIC")).toBe("image");
    expect(classifyFileName("sheet.xlsx")).toBe("spreadsheet");
  });

  it("is `other` without an extension, for a dotfile or a trailing dot", () => {
    expect(classifyFileName("Makefile")).toBe("other");
    expect(classifyFileName(".bashrc")).toBe("other");
    expect(classifyFileName("odd.")).toBe("other");
  });
});

describe("isProjectMarker", () => {
  it("knows manifests, READMEs, solutions and a git checkout", () => {
    for (const name of ["package.json", "Cargo.toml", "README.md", "readme", "App.sln", ".git"]) {
      expect(isProjectMarker(name)).toBe(true);
    }
    expect(isProjectMarker("notes.md")).toBe(false);
  });
});

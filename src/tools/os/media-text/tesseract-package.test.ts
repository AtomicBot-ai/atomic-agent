import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createTesseractLoader,
  isTesseractInstalled,
  loadTesseract,
  tesseractInstallCommand,
  tesseractLocation,
} from "./tesseract-package.js";

// ATO-2502: tesseract.js is optional and not shipped; the lookup must be
// the folder the install line names, or "how to enable" is not true.
let root: string;

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "atomic-tesseract-pkg-")));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function fakePackage(dir: string): void {
  const pkg = join(dir, "node_modules", "tesseract.js");
  mkdirSync(pkg, { recursive: true });
  writeFileSync(join(pkg, "package.json"), JSON.stringify({ name: "tesseract.js", main: "index.js" }));
  writeFileSync(join(pkg, "index.js"), "exports.createWorker = async () => ({ recognize: async () => ({ data: { text: '' } }), terminate: async () => {} });\n");
}

describe("tesseractLocation", () => {
  it("is the binary's folder in the single-file build", () => {
    expect(tesseractLocation({ isSea: () => true, execPath: "/opt/atomic-agent/atomic-agent" })).toEqual({ root: "/opt/atomic-agent", sea: true });
  });

  it("is the agent's own package otherwise", () => {
    mkdirSync(join(root, "dist", "tools"), { recursive: true });
    writeFileSync(join(root, "package.json"), "{}");
    expect(tesseractLocation({ isSea: () => false, moduleFile: join(root, "dist", "tools", "x.js") })).toEqual({ root, sea: false });
  });
});

describe("tesseractInstallCommand", () => {
  it("installs into <root>/node_modules, where the loader looks, without touching the agent's package.json", () => {
    expect(tesseractInstallCommand({ root: "/opt/atomic-agent", sea: true })).toBe('npm install --no-save --prefix "/opt/atomic-agent" tesseract.js@7.0.0');
  });
});

describe("createTesseractLoader", () => {
  it("answers undefined, not a throw, when nothing is installed at the location", async () => {
    const load = createTesseractLoader(() => ({ root, sea: true }));
    expect(await load()).toBeUndefined();
    expect(isTesseractInstalled({ root, sea: true })).toBe(false);
  });

  it("finds the package in <root>/node_modules, so the install line works without a restart", async () => {
    const load = createTesseractLoader(() => ({ root, sea: true }));
    expect(await load()).toBeUndefined();
    fakePackage(root);
    expect(isTesseractInstalled({ root, sea: true })).toBe(true);
    expect(typeof (await load())?.createWorker).toBe("function");
  });

  it("the default loader never throws on this checkout", async () => {
    const mod = await loadTesseract();
    expect(mod === undefined || typeof mod.createWorker === "function").toBe(true);
  });
});

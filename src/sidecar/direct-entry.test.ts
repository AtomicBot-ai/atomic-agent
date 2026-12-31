import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { isDirectEntry } from "./direct-entry.js";

describe("sidecar entry path", () => {
  it("recognises the native path of a directly invoked file", () => {
    expect(isDirectEntry(import.meta.url, fileURLToPath(import.meta.url))).toBe(true);
  });
  it("preserves spaces and reserved characters in a native path", () => {
    const url = new URL("./prova%20%23%C3%A8%25/main.js", import.meta.url);
    expect(isDirectEntry(url.href, fileURLToPath(url))).toBe(true);
  });
  it("leaves a host import and a missing argv alone", () => {
    expect(isDirectEntry(import.meta.url, undefined)).toBe(false);
    expect(isDirectEntry(import.meta.url, fileURLToPath(new URL("./host.js", import.meta.url)))).toBe(false);
  });
});

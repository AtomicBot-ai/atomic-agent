import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  INSTALL_PAGE_FILE,
  parseInstallPage,
  resolveInstallPage,
} from "./resolve-install-page.js";

describe("parseInstallPage", () => {
  it("accepts blog and compare article paths", () => {
    expect(parseInstallPage("/blog/best-local-ai-agents/")).toBe("/blog/best-local-ai-agents/");
    expect(parseInstallPage("/compare/atomic-agent-vs-openclaw/")).toBe(
      "/compare/atomic-agent-vs-openclaw/",
    );
  });

  it("strips the atomicagent.io origin", () => {
    expect(parseInstallPage("https://atomicagent.io/blog/local-agents/")).toBe(
      "/blog/local-agents/",
    );
  });

  it("drops a query string and a hash", () => {
    expect(parseInstallPage("/blog/local-agents/?utm_source=x&ref=y")).toBe("/blog/local-agents/");
    expect(parseInstallPage("https://atomicagent.io/compare/a-vs-b/#install")).toBe(
      "/compare/a-vs-b/",
    );
  });

  it("adds a missing trailing slash, lowercases and trims", () => {
    expect(parseInstallPage("/blog/local-agents")).toBe("/blog/local-agents/");
    expect(parseInstallPage("  ﻿/Blog/Local-Agents/\n")).toBe("/blog/local-agents/");
  });

  it("rejects other sections and other domains", () => {
    expect(parseInstallPage("/docs/install/")).toBeUndefined();
    expect(parseInstallPage("/")).toBeUndefined();
    expect(parseInstallPage("/blog/")).toBeUndefined();
    expect(parseInstallPage("https://example.com/blog/local-agents/")).toBeUndefined();
    expect(parseInstallPage("https://atomicagent.io.evil.com/blog/x/")).toBeUndefined();
    expect(parseInstallPage("http://atomicagent.io/blog/x/")).toBeUndefined();
    expect(parseInstallPage("/blog/a/b/")).toBeUndefined();
  });

  it("rejects path traversal and odd characters", () => {
    expect(parseInstallPage("/blog/../etc/")).toBeUndefined();
    expect(parseInstallPage("/blog/..%2f/")).toBeUndefined();
    expect(parseInstallPage("/blog/a_b/")).toBeUndefined();
    expect(parseInstallPage("/blog/a b/")).toBeUndefined();
  });

  it("rejects a slug longer than 80 characters", () => {
    expect(parseInstallPage(`/blog/${"a".repeat(80)}/`)).toBe(`/blog/${"a".repeat(80)}/`);
    expect(parseInstallPage(`/blog/${"a".repeat(81)}/`)).toBeUndefined();
  });

  it("rejects empty and non-string values", () => {
    expect(parseInstallPage("")).toBeUndefined();
    expect(parseInstallPage("   ")).toBeUndefined();
    expect(parseInstallPage(undefined)).toBeUndefined();
    expect(parseInstallPage(42)).toBeUndefined();
  });
});

describe("resolveInstallPage", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "atomic-install-page-"));
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns undefined with neither env nor marker", () => {
    expect(resolveInstallPage(dir, {})).toBeUndefined();
  });

  it("reads the first line of the marker", () => {
    writeFileSync(join(dir, INSTALL_PAGE_FILE), "/blog/from-file/\nextra\n");
    expect(resolveInstallPage(dir, {})).toBe("/blog/from-file/");
  });

  it("lets the env win over the marker", () => {
    writeFileSync(join(dir, INSTALL_PAGE_FILE), "/blog/from-file/\n");
    expect(
      resolveInstallPage(dir, { ATOMIC_AGENT_INSTALL_PAGE: "/compare/from-env/" }),
    ).toBe("/compare/from-env/");
  });

  it("falls back to the marker when the env value is invalid", () => {
    writeFileSync(join(dir, INSTALL_PAGE_FILE), "/blog/from-file/\n");
    expect(
      resolveInstallPage(dir, { ATOMIC_AGENT_INSTALL_PAGE: "/Users/me/secret" }),
    ).toBe("/blog/from-file/");
  });

  it("ignores an invalid marker", () => {
    writeFileSync(join(dir, INSTALL_PAGE_FILE), "https://evil.com/blog/x/\n");
    expect(resolveInstallPage(dir, {})).toBeUndefined();
  });
});

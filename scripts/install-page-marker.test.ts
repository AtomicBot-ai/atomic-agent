import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

/**
 * The install scripts write `<stateDir>/install-page`: the atomicagent.io
 * article an install came from. The runtime accepts only
 * `/blog/<slug>/` and `/compare/<slug>/` (src/analytics/resolve-install-page.ts),
 * so the scripts' own rule is pinned here.
 */
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const installSh = readFileSync(join(repoRoot, "scripts/install.sh"), "utf8");
const installPs1 = readFileSync(join(repoRoot, "scripts/install.ps1"), "utf8");
const RULE = "^/(blog|compare)/[a-z0-9-]{1,80}/";

describe("install page marker in the install scripts", () => {
  it("uses the runtime's rule in both scripts", () => {
    expect(installSh).toContain(`grep -Eq '${RULE}$'`);
    expect(installPs1).toContain(`$pattern = '${RULE}\\z'`);
    expect(installPs1).toMatch(/^Write-InstallPage\r?$/m);
  });
});

describe.skipIf(process.platform === "win32")(
  "install.sh record_install_page",
  () => {
    let stateDir: string;
    const fn = installSh.match(/^record_install_page\(\) \{[\s\S]*?^\}/m)?.[0];

    beforeEach(() => {
      stateDir = mkdtempSync(join(tmpdir(), "atomic-install-page-"));
    });

    afterEach(() => {
      rmSync(stateDir, { recursive: true, force: true });
    });

    function run(page: string): string | undefined {
      execFileSync("sh", ["-c", `set -eu\n${fn}\nrecord_install_page`], {
        env: {
          PATH: process.env.PATH,
          HOME: stateDir,
          ATOMIC_AGENT_INSTALL_PAGE: page,
          ATOMIC_AGENT_STATE_DIR: stateDir,
        },
      });
      try {
        return readFileSync(join(stateDir, "install-page"), "utf8");
      } catch {
        return undefined;
      }
    }

    it("writes a normalised article path", () => {
      expect(fn).toBeDefined();
      expect(run("https://atomicagent.io/Blog/Best-Local-Agents?utm_source=x#top")).toBe(
        "/blog/best-local-agents/\n",
      );
    });

    it("adds a missing trailing slash", () => {
      expect(run("/compare/a-vs-b")).toBe("/compare/a-vs-b/\n");
    });

    it("writes nothing for an empty or invalid value", () => {
      expect(run("")).toBeUndefined();
      expect(run("/docs/install/")).toBeUndefined();
      expect(run("https://example.com/blog/x/")).toBeUndefined();
      expect(run("/blog/../etc/")).toBeUndefined();
      expect(run(`/blog/${"a".repeat(81)}/`)).toBeUndefined();
      expect(run("/blog/a\n/blog/b/")).toBeUndefined();
      expect(run("/blog/x;rm -rf /")).toBeUndefined();
    });

    it("keeps the first recorded page", () => {
      run("/blog/first/");
      expect(run("/blog/second/")).toBe("/blog/first/\n");
    });

    it("replaces a marker that holds no valid page", () => {
      writeFileSync(join(stateDir, "install-page"), "junk\n");
      expect(run("/blog/x/")).toBe("/blog/x/\n");
    });
  },
);

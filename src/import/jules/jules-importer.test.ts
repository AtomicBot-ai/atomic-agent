import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SessionStore } from "../../session/index.js";
import { TaskStore } from "../../tasks/index.js";
import { resolveJulesOptions } from "./import-options.js";
import { JulesImporter } from "./jules-importer.js";
import { JulesSource } from "./jules-source.js";

/**
 * `test-fixtures/jules-export` is a hand-made export in the layout
 * Google's export script writes. Its repo and session files follow the
 * script's documented fields; `scheduled-tasks.json` and
 * `env-variables.json` use guessed keys (Google never documented them).
 * Every value in it is fake.
 */
const FIXTURE = join(import.meta.dirname, "test-fixtures", "jules-export");
const FAKE_SECRETS = ["sk_test_fixture_value_1", "postgres://fixture", "evil.js"];

describe("JulesImporter", () => {
  let sourceDir: string;
  let stateDir: string;
  let sessionStore: SessionStore;
  let taskStore: TaskStore;
  let notes: string[];

  function importer(dir = sourceDir): JulesImporter {
    return new JulesImporter({
      source: new JulesSource(dir),
      sessionStore,
      taskStore,
      memoryStore: {
        list: () => notes.map((content) => ({ content })),
        store: (input) => {
          notes.push(input.content);
        },
      },
      stateDir,
      globalSkillsDir: join(stateDir, "skills"),
      maxAttempts: 3,
      workingDirFallback: "/fallback",
      now: () => Date.parse("2026-12-01T00:00:00Z"),
    });
  }

  beforeEach(() => {
    sourceDir = join(mkdtempSync(join(tmpdir(), "jules-src-")), "jules-export");
    cpSync(FIXTURE, sourceDir, { recursive: true });
    stateDir = mkdtempSync(join(tmpdir(), "jules-dst-"));
    sessionStore = new SessionStore({ dbFile: join(stateDir, "sessions.sqlite") });
    taskStore = new TaskStore({ dbFile: join(stateDir, "tasks.sqlite") });
    notes = [];
  });

  afterEach(() => {
    sessionStore.close();
    taskStore.close();
    rmSync(join(sourceDir, ".."), { recursive: true, force: true });
    rmSync(stateDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  it("previews everything without writing", async () => {
    const report = await importer().run({ options: resolveJulesOptions(), execute: false, overwrite: false });
    expect(report.summary.migrated).toBeGreaterThan(0);
    expect(notes).toEqual([]);
    expect(taskStore.list({ limit: 100 })).toEqual([]);
    expect(sessionStore.load("jules:1111")).toBeNull();
    expect(existsSync(join(stateDir, "skills"))).toBe(false);
    expect(existsSync(join(stateDir, ".env"))).toBe(false);
  });

  it("imports memory, the setup skill, paused tasks and sessions", async () => {
    const report = await importer().run({ options: resolveJulesOptions(), execute: true, overwrite: false });
    expect(report.summary.error).toBe(0);

    expect(notes).toEqual([
      "Jules memory for acme_api: The API runs on port 8080 locally",
      "Jules memory for acme_web: Use pnpm, not npm, in this repo",
    ]);

    const skill = join(stateDir, "skills", "jules-setup-acme-web");
    expect(readFileSync(join(skill, "SKILL.md"), "utf8")).toContain("pnpm test");
    expect(readFileSync(join(skill, "scripts", "setup.sh"), "utf8")).toContain("pnpm install");

    const tasks = taskStore.list({ limit: 100 });
    expect(tasks).toHaveLength(3);
    expect(tasks.every((t) => t.status === "paused")).toBe(true);
    const daily = tasks.find((t) => t.userMessage.startsWith("Update dependencies"));
    expect(daily?.schedule).toEqual({ kind: "cron", expression: "30 7 * * *", tz: "Europe/Berlin" });
    expect(daily?.userMessage).toContain("repo github/acme/web");
    const odd = tasks.find((t) => t.userMessage.startsWith("Summarise"));
    expect(odd?.schedule ?? null).toBeNull();
    const skipped = report.items.find((i) => i.kind === "cron" && i.source === "st-paused");
    expect(skipped?.status).toBe("skipped");

    const session = sessionStore.load("jules:1111");
    expect(session?.turns.map((t) => t.kind)).toEqual(["user", "assistant_reply"]);
    expect(JSON.stringify(session?.turns)).toContain("## Latest plan");
    const sessionItems = report.items.filter((i) => i.kind === "sessions");
    expect(sessionItems.map((i) => i.source)).toEqual(["2222", "1111"]);
  });

  it("lists environment variable names but copies none without the flag", async () => {
    const report = await importer().run({ options: resolveJulesOptions(), execute: true, overwrite: false });
    const secrets = report.items.filter((i) => i.kind === "secrets");
    expect(secrets.map((i) => i.source).sort()).toEqual(["DATABASE_URL", "NODE_OPTIONS", "STRIPE_TEST_KEY"]);
    expect(secrets.every((i) => i.status === "skipped")).toBe(true);
    expect(existsSync(join(stateDir, ".env"))).toBe(false);
    for (const value of FAKE_SECRETS) expect(JSON.stringify(report)).not.toContain(value);
  });

  it("copies safe, unambiguous variables with --migrate-secrets and never reports values", async () => {
    const options = resolveJulesOptions({ migrateSecrets: true });
    const report = await importer().run({ options, execute: true, overwrite: false });
    const status = Object.fromEntries(
      report.items.filter((i) => i.kind === "secrets").map((i) => [i.source, i.status]),
    );
    expect(status).toEqual({ STRIPE_TEST_KEY: "migrated", DATABASE_URL: "conflict", NODE_OPTIONS: "skipped" });
    const env = readFileSync(join(stateDir, ".env"), "utf8");
    expect(env).toContain("STRIPE_TEST_KEY");
    expect(env).not.toContain("NODE_OPTIONS");
    expect(env).not.toContain("DATABASE_URL");
    for (const value of FAKE_SECRETS) expect(JSON.stringify(report)).not.toContain(value);
  });

  it("leaves multi-line and lower-case variables for the person to copy", async () => {
    writeFileSync(
      join(sourceDir, "env-variables.json"),
      JSON.stringify({ variables: [
        { name: "PEM_KEY", value: "line1\nNODE_OPTIONS=--require x" },
        { name: "lower", value: "v" },
      ] }),
    );
    const report = await importer().run({
      options: resolveJulesOptions({ migrateSecrets: true }),
      execute: true,
      overwrite: false,
    });
    const secrets = report.items.filter((i) => i.kind === "secrets");
    expect(secrets.map((i) => [i.source, i.status])).toEqual([
      ["PEM_KEY", "skipped"],
      ["lower", "skipped"],
    ]);
    expect(report.summary.error).toBe(0);
    expect(existsSync(join(stateDir, ".env"))).toBe(false);
  });

  it("imports an unreadable cron as an unscheduled paused task", async () => {
    writeFileSync(
      join(sourceDir, "scheduled-tasks.json"),
      JSON.stringify([{ prompt: "nightly report", cron: "every day at noon ok" }]),
    );
    const report = await importer().run({
      options: resolveJulesOptions({ exclude: ["memory", "skills", "sessions"] }),
      execute: true,
      overwrite: false,
    });
    const [task] = taskStore.list({ limit: 10 });
    expect(task?.schedule ?? null).toBeNull();
    expect(task?.status).toBe("paused");
    expect(report.items.find((i) => i.kind === "cron")?.reason).toMatch(/not recognised/);
  });

  it("never duplicates scheduled tasks, even with --overwrite", async () => {
    const options = resolveJulesOptions({ exclude: ["memory", "skills", "sessions"] });
    await importer().run({ options, execute: true, overwrite: false });
    await importer().run({ options, execute: true, overwrite: true });
    expect(taskStore.list({ limit: 100 })).toHaveLength(3);
  });

  it("is idempotent: a second run changes nothing", async () => {
    const options = resolveJulesOptions({ migrateSecrets: true });
    await importer().run({ options, execute: true, overwrite: false });
    const again = await importer().run({ options, execute: true, overwrite: false });
    expect(again.summary.migrated).toBe(0);
    expect(notes).toHaveLength(2);
    expect(taskStore.list({ limit: 100 })).toHaveLength(3);
  });

  it("flags a changed setup script as a conflict until --overwrite", async () => {
    const options = resolveJulesOptions({ exclude: ["memory", "cron", "sessions"] });
    await importer().run({ options, execute: true, overwrite: false });
    writeFileSync(join(sourceDir, "repos", "acme_web", "setup.sh"), "echo changed\n");
    const conflict = await importer().run({ options, execute: true, overwrite: false });
    expect(conflict.items.find((i) => i.kind === "skills")?.status).toBe("conflict");
    const forced = await importer().run({ options, execute: true, overwrite: true });
    expect(forced.items.find((i) => i.kind === "skills")?.reason).toBe("overwritten");
    expect(
      readFileSync(join(stateDir, "skills", "jules-setup-acme-web", "scripts", "setup.sh"), "utf8"),
    ).toBe("echo changed\n");
  });

  it("reports a missing export folder as one error", async () => {
    const report = await importer(join(stateDir, "nope")).run({
      options: resolveJulesOptions(),
      execute: false,
      overwrite: false,
    });
    expect(report.summary.error).toBe(1);
    expect(report.items[0]?.reason).toMatch(/no Jules export/);
  });

  it("never echoes the text of a broken env-variables.json", async () => {
    writeFileSync(join(sourceDir, "env-variables.json"), '{"name":"X","value":"sk_test_fixture_value_1"');
    const report = await importer().run({
      options: resolveJulesOptions({ migrateSecrets: true }),
      execute: false,
      overwrite: false,
    });
    expect(report.items.find((i) => i.kind === "secrets")?.status).toBe("error");
    expect(JSON.stringify(report)).not.toContain("sk_test_fixture_value_1");
  });
});

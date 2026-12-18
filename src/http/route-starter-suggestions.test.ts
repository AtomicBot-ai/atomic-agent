import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { startTestHarness, type Harness } from "./test-harness.js";

interface Answer {
  dir: string;
  folderName: string;
  specific: boolean;
  suggestions: { id: string; title: string; prompt: string; source: string }[];
}

describe("GET /api/starter-suggestions", () => {
  let harness: Harness;
  let dir: string;

  beforeEach(async () => {
    harness = await startTestHarness();
    dir = mkdtempSync(join(tmpdir(), "starter-route-"));
  });

  afterEach(async () => {
    await harness.cleanup();
    rmSync(dir, { recursive: true, force: true });
  });

  it("answers three folder-specific suggestions built from the folder's names", async () => {
    writeFileSync(join(dir, "package.json"), "{}");
    const res = await fetch(`${harness.baseUrl}/api/starter-suggestions?dir=${encodeURIComponent(dir)}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as Answer;
    expect(body.specific).toBe(true);
    expect(body.suggestions).toHaveLength(3);
    expect(body.suggestions[0]?.id).toBe("explain-project");
  });

  it("refuses a relative or missing folder", async () => {
    const relative = await fetch(`${harness.baseUrl}/api/starter-suggestions?dir=Downloads`);
    expect(relative.status).toBe(400);
    const missing = await fetch(`${harness.baseUrl}/api/starter-suggestions`);
    expect(missing.status).toBe(400);
  });
});

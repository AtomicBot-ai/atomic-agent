// ATO-2477 (desktop part of core #2180): the agent marks an indexed folder
// `unavailable: true` when its last pass could not read it (its drive is not
// mounted, its root is unreadable) and keeps the index. Settings › My files
// says so on the row instead of showing the old count as if all were well.
// Run: npm run build && npm run test:unit
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const F = require("../out/main/my-files.js");
const { mfFolderMeta, MF_UNAVAILABLE_TITLE } = require("../renderer/my-files.js");

test("the bridge keeps the agent's unavailable flag and nothing else that looks like it", () => {
  const off = F.parseFolder({ path: "/Volumes/Archive/docs", fileCount: 40, indexedCount: 40, addedAt: "2026-12-01T10:00:00Z", unavailable: true });
  assert.equal(off.unavailable, true);
  const on = F.parseFolder({ path: "/Users/me/docs", fileCount: 3, indexedCount: 3, addedAt: "" });
  assert.equal("unavailable" in on, false);
  // Only a literal true counts.
  assert.equal("unavailable" in F.parseFolder({ path: "/x", unavailable: "yes" }), false);
  const r = F.interpretList(200, JSON.stringify({ folders: [{ path: "/Volumes/Archive/docs", fileCount: 2, indexedCount: 2, addedAt: "", unavailable: true }] }));
  assert.equal(r.ok, true);
  assert.equal(r.folders[0].unavailable, true);
});

test("the row says Unavailable first and keeps the count it had", () => {
  assert.equal(mfFolderMeta({ fileCount: 40, indexedCount: 40, unavailable: true }), "Unavailable · 40 files");
  assert.equal(mfFolderMeta({ fileCount: 40, indexedCount: 12, unavailable: true }), "Unavailable · 12 of 40 files");
  assert.equal(mfFolderMeta({ fileCount: 40, indexedCount: 40 }), "40 files");
  assert.match(MF_UNAVAILABLE_TITLE, /drive may not be connected/);
  const src = readFileSync(new URL("../renderer/my-files.js", import.meta.url), "utf8");
  assert.match(src, /f\.unavailable \? ' title="' \+ esc\(MF_UNAVAILABLE_TITLE\) \+ '"' : ''/);
});

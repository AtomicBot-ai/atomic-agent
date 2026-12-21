import { describe, expect, it } from "vitest";
import * as desktop from "../../desktop/main/attachments";
import { buildAttachmentUserMessage, composeMessage, formatBytes, splitAttachments, type AttachmentOutcome } from "./attachments";
import { continuation, priorBundle } from "./development-desktop";

const ITEMS: AttachmentOutcome[][] = [
  [{ status: "saved", saved: { path: "/s/inbox/desktop/2026-12-21/101010-mod_0.15.0.zip", bytes: 2_100_000, mimeType: "application/zip" } }],
  [{ status: "saved", saved: { path: "/s/inbox/desktop/2026-12-21/101011-notes.md", bytes: 900, mimeType: "text/markdown" } },
   { status: "saved", saved: { path: "/s/inbox/desktop/2026-12-21/101012-blob", bytes: 30_000, mimeType: null } }],
  [{ status: "failed", name: "huge.bin", reason: "too large" }],
];

describe("attachment messages match Forgeworks AI", () => {
  it("builds the same text", () => {
    for (const items of ITEMS) for (const caption of ["cont", "", "  look at this  "]) {
      expect(buildAttachmentUserMessage(caption, items)).toBe(desktop.buildAttachmentUserMessage(caption, items as any));
    }
    for (const n of [0, 512, 1023, 1024, 14_000, 1_048_575, 1_048_576, 5_500_000]) expect(formatBytes(n)).toBe(desktop.formatBytes(n));
  });

  it("keeps cont a continuation, and a later cont finds the ZIP", () => {
    const ready = [{ path: "/s/inbox/desktop/2026-12-21/101010-mod_0.15.0.zip", name: "101010-mod_0.15.0.zip", bytes: 2_100_000, mimeType: "application/zip", kind: "document" }];
    const text = composeMessage("cont", ready, ["Imported-Ab12Cd"]);
    expect(continuation(text)).not.toBeNull();
    expect(priorBundle({ turns: [{ kind: "user", text }] }, "/s/inbox/desktop")).toContain("101010-mod_0.15.0.zip");
    expect(priorBundle({ turns: [{ kind: "user", text }] }, "/s/inbox/desktop")).toContain("Imported-Ab12Cd");
    expect(splitAttachments(text)).toEqual({ caption: "cont", files: [{ path: ready[0].path, name: "mod_0.15.0.zip", size: "2.0 MB" }] });
    expect(splitAttachments(composeMessage("", ready, [])).caption).toBe("");
    expect(splitAttachments("plain")).toEqual({ caption: "plain", files: [] });
  });
});

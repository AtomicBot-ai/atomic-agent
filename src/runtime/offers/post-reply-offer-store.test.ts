import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { emptyPostReplyOfferState, recordOfferDeclined, recordOfferShown } from "./post-reply-offer-policy.js";
import {
  postReplyOffersPath,
  readPostReplyOfferState,
  updatePostReplyOfferState,
} from "./post-reply-offer-store.js";

describe("post-reply offer store", () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "offer-store-"));
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads a missing or corrupt file as nothing yet", () => {
    expect(readPostReplyOfferState(dir)).toEqual(emptyPostReplyOfferState());
    writeFileSync(postReplyOffersPath(dir), "{not json");
    expect(readPostReplyOfferState(dir)).toEqual(emptyPostReplyOfferState());
  });

  it("writes a show and a refusal and reads them back", () => {
    updatePostReplyOfferState(dir, (s) => recordOfferShown(s, "repeat_task", 100));
    const written = updatePostReplyOfferState(dir, (s) => recordOfferDeclined(s, "connect_channel", 200));
    expect(written?.repeat_task.shownAt).toEqual([100]);
    expect(written?.connect_channel.declinedAt).toBe(200);
    expect(JSON.parse(readFileSync(postReplyOffersPath(dir), "utf8"))).toEqual(written);
  });

  it("keeps a refusal the other surface wrote meanwhile", () => {
    // The desktop wrote "no thanks" after this process last read the file.
    writeFileSync(
      postReplyOffersPath(dir),
      JSON.stringify(recordOfferDeclined(emptyPostReplyOfferState(), "repeat_task", 50)),
    );
    const next = updatePostReplyOfferState(dir, (s) => recordOfferShown(s, "connect_channel", 60));
    expect(next?.repeat_task.declinedAt).toBe(50);
  });

  it("returns null when it cannot write, so the show does not happen", () => {
    const blocked = join(dir, "file-not-dir");
    writeFileSync(blocked, "x");
    expect(updatePostReplyOfferState(blocked, (s) => recordOfferShown(s, "repeat_task", 1))).toBeNull();
  });
});

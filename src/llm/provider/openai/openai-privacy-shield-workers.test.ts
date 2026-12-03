import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createLocalNameDetector,
  linkPrivacyVault,
  privacyVaultFor,
  resetPrivacyVaults,
  setPrivacyNameDetector,
  type LocalNameModel,
} from "../../../privacy/index.js";
import { learnNamesForRequest, maskOpenAiBody } from "./openai-privacy-shield.js";

/**
 * ATO-2824: Fusion workers share their chat's vault. The first names
 * pass of one worker must not stop another worker's (or the chat's) own
 * past replies from being read: each session gets its own first pass.
 */

afterEach(() => resetPrivacyVaults());

function readingModel(known: { text: string; kind: string }[]) {
  const complete = vi.fn(async ({ user }: { user: string }) =>
    JSON.stringify({ spans: known.filter((s) => user.includes(s.text)) }),
  );
  const model: LocalNameModel = { id: "local", local: true, complete };
  return Object.assign(model, { complete });
}

describe("names pass with a shared vault (ATO-2824)", () => {
  it("reads a second worker's own past replies after the first worker's pass", async () => {
    const model = readingModel([{ text: "Мария Соколова", kind: "NAME" }]);
    setPrivacyNameDetector(createLocalNameDetector({ model: () => model }));
    linkPrivacyVault("w-1", "chat");
    linkPrivacyVault("w-2", "chat");
    const shared = privacyVaultFor("w-1");
    expect(privacyVaultFor("w-2")).toBe(shared);

    // Worker 1's first pass reads everything it has: nothing personal.
    await learnNamesForRequest(shared, () => [{ role: "user", content: "sum the invoices" }], undefined, "w-1");

    // Worker 2's transcript holds a reply the vault never saw.
    const messages = [
      { role: "user", content: "who asked for the bill?" },
      { role: "assistant", content: "Мария Соколова просит счёт" },
    ];
    await learnNamesForRequest(privacyVaultFor("w-2"), () => messages, undefined, "w-2");
    expect(model.complete.mock.calls.map((c) => c[0].user).join("\n")).toContain("Мария Соколова просит счёт");
    const body: Record<string, unknown> = { messages };
    maskOpenAiBody(body, shared);
    expect(JSON.stringify(body)).not.toContain("Соколова");
  });

  it("still skips a session's replies after its own complete first pass", async () => {
    const model = readingModel([]);
    setPrivacyNameDetector(createLocalNameDetector({ model: () => model }));
    const vault = privacyVaultFor("solo");
    const messages = [
      { role: "user", content: "first" },
      { role: "assistant", content: "a reply the cloud wrote" },
    ];
    await learnNamesForRequest(vault, () => messages, undefined, "solo");
    model.complete.mockClear();
    await learnNamesForRequest(vault, () => messages, undefined, "solo");
    expect(model.complete.mock.calls.map((c) => c[0].user).join("\n")).not.toContain("a reply the cloud wrote");
  });
});

import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { getLocalModelDef, STARTER_LOCAL_MODEL_ID, type LocalModelDef } from "../../local-llm/index.js";
import type { TuiAction } from "../tui-action.js";
import { StarterUpgradeOffer } from "./starter-upgrade-offer.js";
import type { StarterUpgradePlan } from "./starter-upgrade.js";
import { readStarterUpgradeMemory, writeStarterUpgradeMemory } from "./starter-upgrade-store.js";

const big = getLocalModelDef("gemma-4-26b-a4b");
const starter = { id: STARTER_LOCAL_MODEL_ID };

describe("StarterUpgradeOffer (ATO-4567)", () => {
  let dir: string;
  let memoryPath: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "starter-upgrade-offer-"));
    memoryPath = join(dir, "starter-upgrade.json");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function setup(opts: { plan?: StarterUpgradePlan; onDisk?: boolean; turnRunning?: () => boolean } = {}) {
    const actions: TuiAction[] = [];
    let onDisk = opts.onDisk ?? false;
    const download = vi.fn(async (_m: LocalModelDef) => {
      onDisk = true;
    });
    const switchTo = vi.fn(async (_m: LocalModelDef) => undefined);
    const plan = vi.fn(async (_landed: { id: string }, _declined: string | null): Promise<StarterUpgradePlan> => opts.plan ?? { kind: "ask", model: big });
    const offer = new StarterUpgradeOffer({
      emit: (a) => actions.push(a),
      memoryPath: () => memoryPath,
      download,
      isDownloaded: () => onDisk,
      switchTo,
      isTurnRunning: opts.turnRunning ?? (() => false),
      plan,
      holdPollMs: 1,
    });
    const said = () => actions.flatMap((a) => (a.type === "system_message" ? [a.text] : []));
    return { offer, download, switchTo, plan, said, fail: () => { download.mockImplementationOnce(async () => undefined); } };
  }

  it("asks first, downloads only on the answer, then asks to switch", async () => {
    const { offer, download, switchTo, said } = setup();
    await offer.afterStarterLanded(starter);
    expect(offer.phase).toBe("ask");
    expect(download).not.toHaveBeenCalled();
    expect(said().at(-1)).toContain("/model upgrade download");

    await offer.command("download");
    expect(download).toHaveBeenCalledWith(big);
    expect(offer.phase).toBe("ready");
    expect(said().at(-1)).toContain("/model upgrade switch");
    // The download never switched by itself.
    expect(switchTo).not.toHaveBeenCalled();

    await offer.command("switch");
    expect(switchTo).toHaveBeenCalledWith(big);
    expect(offer.phase).toBeNull();
  });

  it("remembers the download in flight, and forgets it once it ended", async () => {
    const { offer, download } = setup();
    download.mockImplementationOnce(async () => {
      expect(readStarterUpgradeMemory(memoryPath).downloadingId).toBe(big.id);
    });
    await offer.afterStarterLanded(starter);
    await offer.command("download");
    expect(readStarterUpgradeMemory(memoryPath).downloadingId).toBeNull();
  });

  it("not now is remembered across launches and not asked again", async () => {
    const first = setup();
    await first.offer.afterStarterLanded(starter);
    await first.offer.command("not-now");
    expect(first.offer.phase).toBeNull();
    expect(readStarterUpgradeMemory(memoryPath).declinedId).toBe(big.id);

    const next = setup();
    await next.offer.afterStarterLanded(starter);
    expect(next.plan).toHaveBeenCalledWith(starter, big.id);
  });

  it("later keeps the starter and says how to switch any time", async () => {
    const { offer, switchTo, said } = setup({ plan: { kind: "offer", model: big }, onDisk: true });
    await offer.afterStarterLanded(starter);
    expect(offer.phase).toBe("ready");
    await offer.command("later");
    expect(switchTo).not.toHaveBeenCalled();
    expect(said().at(-1)).toContain(`/model use ${big.id}`);
  });

  it("a failed download goes back to the question, so download is the retry", async () => {
    const { offer, fail, said } = setup();
    await offer.afterStarterLanded(starter);
    fail();
    await offer.command("download");
    expect(offer.phase).toBe("ask");
    expect(said().at(-1)).toContain("Could not download");
  });

  it("a switch asked for during a reply waits for the reply", async () => {
    let running = true;
    const { offer, switchTo, said } = setup({ plan: { kind: "offer", model: big }, onDisk: true, turnRunning: () => running });
    await offer.afterStarterLanded(starter);
    await offer.command("switch");
    expect(switchTo).not.toHaveBeenCalled();
    expect(said().at(-1)).toContain("when the current reply finishes");
    running = false;
    await vi.waitFor(() => expect(switchTo).toHaveBeenCalledWith(big));
  });

  it("answers a verb that does not fit, or no offer at all, with where it stands", async () => {
    const { offer, download, said } = setup();
    await offer.command("switch");
    expect(said().at(-1)).toBe("No bigger model is on offer right now.");
    await offer.afterStarterLanded(starter);
    await offer.command("switch");
    expect(download).not.toHaveBeenCalled();
    expect(said().at(-1)).toContain("/model upgrade download");
  });

  it("adopts only the download it started, and asks before switching", () => {
    const { offer, switchTo, said } = setup({ onDisk: true });
    expect(offer.adopt(big)).toBe(false);
    // A worker that outlived the TUI, started by the offer.
    writeStarterUpgradeMemory(memoryPath, { downloadingId: big.id });
    expect(offer.adopt(big)).toBe(true);
    expect(offer.phase).toBe("ready");
    expect(said().at(-1)).toContain("/model upgrade switch");
    expect(switchTo).not.toHaveBeenCalled();
  });
});

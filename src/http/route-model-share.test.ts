import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { readUserConfigFileSync, resetConfigCache } from "../config/index.js";
import { createHttpServer, type HttpServerHandle } from "./http-server.js";
import { ROUTE_SCOPES } from "./http-scopes.js";
import type { ModelShareListener, ShareListenerState } from "./model-share-listener.js";
import type { ModelShareSettings } from "./model-share-settings.js";
import { readModelShareKey } from "./model-share-key.js";
import { answerOf } from "./route-model-share.js";
import { buildRouteTable } from "./route-table.js";

/** ATO-2483: GET / POST /api/model-share, what Settings › Models "Share this model" reads and sets. */

const AGENT_KEY = "agent-key-0123456789abcdef";

let stateDir: string;
let handle: HttpServerHandle | null = null;

beforeEach(() => {
  stateDir = mkdtempSync(join(tmpdir(), "route-model-share-"));
  process.env.ATOMIC_AGENT_STATE_DIR = stateDir;
  resetConfigCache();
});

afterEach(async () => {
  if (handle) await handle.close();
  handle = null;
  delete process.env.ATOMIC_AGENT_STATE_DIR;
  resetConfigCache();
  rmSync(stateDir, { recursive: true, force: true });
});

function fakeListener(applied: ModelShareSettings[]): ModelShareListener {
  let state: ShareListenerState = { state: "off" };
  return {
    apply: async (settings) => {
      applied.push(settings);
      state = settings.mode === "off" ? { state: "off" } : { state: "listening", host: settings.mode === "network" ? "0.0.0.0" : "127.0.0.1", port: settings.port };
      return state;
    },
    current: () => state,
    close: async () => {},
  };
}

async function start(listener: ModelShareListener | null): Promise<string> {
  handle = await createHttpServer({
    runtime: {} as never,
    host: "127.0.0.1",
    port: 0,
    apiKey: AGENT_KEY,
    routes: buildRouteTable({ modelShare: listener }),
  });
  return `http://127.0.0.1:${handle.port}`;
}

const auth = { authorization: `Bearer ${AGENT_KEY}`, "content-type": "application/json" };

function set(base: string, body: unknown): Promise<Response> {
  return fetch(`${base}/api/model-share`, { method: "POST", headers: auth, body: JSON.stringify(body) });
}

interface Answer {
  mode: string;
  port: number;
  key: string | null;
  urls: { local: string; lan: string[] };
  listener: ShareListenerState | null;
}

describe("/api/model-share", () => {
  it("is off with no key until it is turned on", async () => {
    const base = await start(fakeListener([]));
    const res = await fetch(`${base}/api/model-share`, { headers: auth });
    expect(res.status).toBe(200);
    expect((await res.json()) as Answer).toMatchObject({ mode: "off", key: null, port: 8787, urls: { local: "http://127.0.0.1:8787/raw/v1", lan: [] } });
  });

  it("turns local sharing on: writes the file, makes the key, opens the listener", async () => {
    const applied: ModelShareSettings[] = [];
    const base = await start(fakeListener(applied));
    const body = (await (await set(base, { mode: "local" })).json()) as Answer;
    expect(body.mode).toBe("local");
    expect(body.key).toBe(readModelShareKey(stateDir));
    expect(body.key?.length).toBeGreaterThan(20);
    expect(body.urls.lan).toEqual([]);
    expect(body.listener).toEqual({ state: "listening", host: "127.0.0.1", port: 8787 });
    expect(applied).toEqual([{ mode: "local", port: 8787 }]);
    expect(readUserConfigFileSync(join(stateDir, "config.json"))?.localModels.managed.share).toBe(true);
  });

  it("keeps a later off request ordered behind a pending rotation", async () => {
    const applied: ModelShareSettings[] = [];
    const listener = fakeListener(applied);
    const apply = listener.apply;
    let finish!: () => void;
    let entered!: () => void;
    const hold = new Promise<void>(resolve => { finish = resolve; });
    const ready = new Promise<void>(resolve => { entered = resolve; });
    const base = await start({
      ...listener,
      apply: async settings => {
        if (settings.mode === "local") {
          entered();
          await hold;
        }
        return apply(settings);
      },
    });
    const rotating = set(base, { mode: "local", rotate: true });
    await Promise.race([ready, rotating.then(() => { throw Error("rotation ended before apply"); })]);
    const stopping = set(base, { mode: "off" });
    try {
      const current = await fetch(`${base}/api/model-share`, { headers: auth });
      expect(current.status).toBe(200);
      expect(((await current.json()) as Answer).mode).toBe("local");
    } finally {
      finish();
    }
    expect((await rotating).status).toBe(200);
    expect((await stopping).status).toBe(200);
    expect(applied.map(x => x.mode)).toEqual(["local", "off"]);
  });

  it("network mode lists the LAN addresses; rotate replaces the key; off forgets the network", async () => {
    const base = await start(fakeListener([]));
    const first = (await (await set(base, { mode: "network" })).json()) as Answer;
    expect(first.listener).toMatchObject({ host: "0.0.0.0" });
    const response = await set(base, { mode: "network", rotate: true });
    const rotated = (await response.json()) as Answer & { error?: { code?: string } };
    const stage = rotated.error?.code === "share_key_unwritable" ? "key"
      : rotated.error?.code === "share_setting_unwritable" ? "settings" : "response";
    expect(response.status, `rotate: ${stage}`).toBe(200);
    expect(typeof rotated.key).toBe("string");
    expect(rotated.key !== first.key, "rotation changed the key").toBe(true);
    expect(rotated.key === readModelShareKey(stateDir), "rotation persisted the key").toBe(true);

    const off = (await (await set(base, { mode: "off" })).json()) as Answer;
    expect(off).toMatchObject({ mode: "off", key: null, listener: { state: "off" } });
    expect(readUserConfigFileSync(join(stateDir, "config.json"))?.localModels.managed.shareNetwork).toBeUndefined();
  });

  it("refuses a mode it does not know, and a caller without the agent key", async () => {
    const base = await start(fakeListener([]));
    expect((await set(base, { mode: "everywhere" })).status).toBe(400);
    expect((await set(base, { mode: "local", rotate: "yes" })).status).toBe(400);
    expect((await fetch(`${base}/api/model-share`)).status).toBe(401);
  });

  it("needs the admin scope both ways, since the answer carries the key", () => {
    expect(ROUTE_SCOPES["GET /api/model-share"]).toBe("admin");
    expect(ROUTE_SCOPES["POST /api/model-share"]).toBe("admin");
  });
});

describe("answerOf (ATO-2483)", () => {
  const lan = (port: number): string[] => [`http://192.168.1.5:${port}`];
  it("lists no LAN address in local mode, even when serve itself listens on the network on the share port", () => {
    const main: ShareListenerState = { state: "main", port: 8787, network: true };
    expect(answerOf("local", 8787, "k", main, lan).urls.lan).toEqual([]);
    expect(answerOf("network", 8787, "k", main, lan).urls.lan).toEqual(["http://192.168.1.5:8787/raw/v1"]);
  });
});

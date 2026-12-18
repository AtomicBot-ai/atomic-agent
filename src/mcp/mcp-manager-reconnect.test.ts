import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { setDynamicResourceClassResolver } from "../agent/tool-resource-class.js";
import { ToolRegistry } from "../tools/tool-registry.js";

import { McpAuthRequiredError } from "./mcp-errors.js";
import type {
  McpServerCatalog,
  McpServerConfig,
  McpServerStatus,
  McpToolMeta,
} from "./mcp-types.js";

// Fake McpClient that keeps the per-server hooks the manager hands it,
// so a test can drop the connection the way the SDK's `onclose` does.
interface Fake {
  connect: (signal?: AbortSignal) => Promise<void>;
  /** Mirrors the real client's guard: a second connect while one runs throws. */
  connecting: boolean;
  catalog: McpServerCatalog;
  connects: number;
  closes: number;
  deps: {
    onConnectionLost?: (reason: string) => void;
    onSessionRenewed?: () => void;
    describeUnavailable?: () => string | undefined;
  };
}
const FAKES = new Map<string, Fake>();

vi.mock("./mcp-client.js", () => {
  class FakeMcpClient {
    constructor(private readonly config: McpServerConfig, deps: Fake["deps"] = {}) {
      FAKES.get(config.name)!.deps = deps;
    }
    get name() {
      return this.config.name;
    }
    async connect(signal?: AbortSignal): Promise<void> {
      const f = FAKES.get(this.config.name)!;
      if (f.connecting) throw new Error("connect() already in flight");
      f.connecting = true;
      f.connects += 1;
      try {
        await f.connect(signal);
      } finally {
        f.connecting = false;
      }
    }
    async close(): Promise<void> {
      FAKES.get(this.config.name)!.closes += 1;
    }
    getCatalog(): McpServerCatalog {
      return FAKES.get(this.config.name)!.catalog;
    }
  }
  return { McpClient: FakeMcpClient };
});

const { McpManager } = await import("./mcp-manager.js");

function meta(rawName: string): McpToolMeta {
  return {
    server: "docs",
    rawName,
    qualifiedName: `mcp.docs.${rawName}`,
    description: "",
    inputSchema: { type: "object" },
    resourceClass: "approval_gated",
  };
}

function fake(tools: string[]): Fake {
  const f: Fake = {
    connect: async () => {},
    connecting: false,
    catalog: { server: "docs", tools: tools.map(meta), resources: [], prompts: [] },
    connects: 0,
    closes: 0,
    deps: {},
  };
  FAKES.set("docs", f);
  return f;
}

const DOCS: McpServerConfig = {
  name: "docs",
  enabled: true,
  transport: { kind: "stdio", command: "/bin/true" },
};

async function started(f: Fake) {
  const tools = new ToolRegistry();
  const statuses: McpServerStatus[] = [];
  const catalogChanged: string[] = [];
  const mgr = new McpManager([DOCS], {
    toolRegistry: tools,
    onStatus: (s) => statuses.push(s),
    onCatalogChanged: (name) => catalogChanged.push(name),
    reconnectDelayMs: () => 1000,
  });
  await mgr.start();
  expect(f.connects).toBe(1);
  return { mgr, tools, statuses, catalogChanged };
}

describe("McpManager auto-reconnect (ATO-4082)", () => {
  beforeEach(() => {
    FAKES.clear();
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    setDynamicResourceClassResolver(null);
  });

  it("goes reconnecting with its tools kept, then back up", async () => {
    const f = fake(["search"]);
    const { mgr, tools, statuses, catalogChanged } = await started(f);
    f.connect = async () => { throw new Error("spawn failed"); };

    f.deps.onConnectionLost!("the server closed the connection");
    const status = mgr.listStatuses()[0]!;
    expect(status.state).toBe("reconnecting");
    expect(status.lastError).toContain("attempt 1 of 6");
    expect(tools.has("mcp.docs.search")).toBe(true);
    expect(mgr.listAllToolMeta().map((t) => t.rawName)).toEqual(["search"]);
    expect(f.deps.describeUnavailable!()).toContain("is reconnecting (attempt 1 of 6");

    await vi.advanceTimersByTimeAsync(1000);
    expect(f.connects).toBe(2);
    expect(mgr.listStatuses()[0]!.lastError).toContain("spawn failed");
    expect(mgr.listStatuses()[0]!.lastError).toContain("attempt 2 of 6");

    f.connect = async () => {};
    await vi.advanceTimersByTimeAsync(1000);
    expect(mgr.listStatuses()[0]!.state).toBe("up");
    expect(mgr.listStatuses()[0]!.lastError).toBeUndefined();
    expect(tools.list().filter((t) => t.name === "mcp.docs.search")).toHaveLength(1);
    expect(f.deps.describeUnavailable!()).toBeUndefined();
    // Same tool names: the prompt catalog has nothing to rebuild.
    expect(catalogChanged).toEqual([]);
    expect(statuses.map((s) => s.state)).toEqual(["up", "reconnecting", "reconnecting", "up"]);
  });

  it("re-registers and asks for a catalog rebuild when the tools changed", async () => {
    const f = fake(["search"]);
    const { tools, catalogChanged } = await started(f);
    f.catalog = { ...f.catalog, tools: [meta("search"), meta("fetch")] };
    f.deps.onConnectionLost!("the server closed the connection");
    await vi.advanceTimersByTimeAsync(1000);
    expect(tools.has("mcp.docs.fetch")).toBe(true);
    expect(catalogChanged).toEqual(["docs"]);
  });

  it("gives up after the last attempt: down, tools dropped, catalog rebuilt", async () => {
    const f = fake(["search"]);
    const { mgr, tools, catalogChanged } = await started(f);
    f.connect = async () => { throw new Error("still dead"); };
    f.deps.onConnectionLost!("the server closed the connection");
    await vi.advanceTimersByTimeAsync(6 * 1000);
    const status = mgr.listStatuses()[0]!;
    expect(f.connects).toBe(7);
    expect(status.state).toBe("down");
    expect(status.lastError).toContain("gave up after 6 reconnect attempts");
    expect(tools.has("mcp.docs.search")).toBe(false);
    expect(catalogChanged).toEqual(["docs"]);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(f.connects).toBe(7);
  });

  it("a server that now wants a sign-in stops reconnecting at needs_auth", async () => {
    const f = fake(["search"]);
    const { mgr, tools } = await started(f);
    f.connect = async () => { throw new McpAuthRequiredError("docs"); };
    f.deps.onConnectionLost!("the server closed the connection");
    await vi.advanceTimersByTimeAsync(1000);
    expect(mgr.listStatuses()[0]!.state).toBe("needs_auth");
    expect(tools.has("mcp.docs.search")).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.connects).toBe(2);
  });

  it("a restart during the wait cancels the pending attempt", async () => {
    const f = fake(["search"]);
    const { mgr } = await started(f);
    f.deps.onConnectionLost!("the server closed the connection");
    await mgr.restartServer("docs");
    expect(f.connects).toBe(2);
    expect(mgr.listStatuses()[0]!.state).toBe("up");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.connects).toBe(2);
  });

  it("a server that crashes right after every reconnect still ends down after the cap", async () => {
    const f = fake(["search"]);
    const { mgr, tools } = await started(f);
    for (let i = 0; i < 10; i += 1) {
      f.deps.onConnectionLost!("the server closed the connection");
      await vi.advanceTimersByTimeAsync(1000);
    }
    const status = mgr.listStatuses()[0]!;
    expect(status.state).toBe("down");
    expect(status.lastError).toContain("gave up after 6 reconnect attempts");
    expect(f.connects).toBe(7);
    expect(tools.has("mcp.docs.search")).toBe(false);
  });

  it("a server that stayed up past the stable window gets a fresh count", async () => {
    const f = fake(["search"]);
    const { mgr } = await started(f);
    for (let i = 0; i < 5; i += 1) {
      f.deps.onConnectionLost!("the server closed the connection");
      await vi.advanceTimersByTimeAsync(1000);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    f.deps.onConnectionLost!("the server closed the connection");
    expect(mgr.listStatuses()[0]!.lastError).toContain("attempt 1 of 6");
  });

  function slowConnect(ms: number) {
    return (signal?: AbortSignal) =>
      new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal?.addEventListener("abort", () => {
          clearTimeout(timer);
          reject(new Error("aborted"));
        });
      });
  }

  it("a restart while an attempt is connecting aborts it and comes up", async () => {
    const f = fake(["search"]);
    const { mgr } = await started(f);
    f.connect = slowConnect(500);
    f.deps.onConnectionLost!("the server closed the connection");
    await vi.advanceTimersByTimeAsync(1000);
    expect(f.connects).toBe(2);
    f.connect = async () => {};
    await mgr.restartServer("docs");
    const status = mgr.listStatuses()[0]!;
    expect(status.state).toBe("up");
    expect(status.lastError).toBeUndefined();
    expect(f.connects).toBe(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mgr.listStatuses()[0]!.state).toBe("up");
    expect(f.connects).toBe(3);
  });

  it("an enable while an attempt is connecting aborts it and comes up", async () => {
    const f = fake(["search"]);
    const { mgr } = await started(f);
    f.connect = slowConnect(500);
    f.deps.onConnectionLost!("the server closed the connection");
    await vi.advanceTimersByTimeAsync(1000);
    f.connect = async () => {};
    await mgr.setServerEnabled("docs", true);
    expect(mgr.listStatuses()[0]!.state).toBe("up");
    expect(mgr.listStatuses()[0]!.lastError).toBeUndefined();
  });

  it("ignores a lost connection on a server that was not serving", async () => {
    const f = fake(["search"]);
    const { mgr } = await started(f);
    await mgr.setServerEnabled("docs", false);
    f.deps.onConnectionLost!("late close");
    expect(mgr.listStatuses()[0]!.state).toBe("disabled");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.connects).toBe(1);
  });

  it("shutdown cancels a pending reconnect", async () => {
    const f = fake(["search"]);
    const { mgr } = await started(f);
    f.deps.onConnectionLost!("the server closed the connection");
    await mgr.shutdown();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(f.connects).toBe(1);
  });

  it("a renewed HTTP session re-registers changed tools (ATO-4056)", async () => {
    const f = fake(["search"]);
    const { tools, catalogChanged } = await started(f);
    f.catalog = { ...f.catalog, tools: [meta("lookup")] };
    f.deps.onSessionRenewed!();
    expect(tools.has("mcp.docs.search")).toBe(false);
    expect(tools.has("mcp.docs.lookup")).toBe(true);
    expect(catalogChanged).toEqual(["docs"]);
  });
});

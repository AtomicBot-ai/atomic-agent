import { afterEach, describe, expect, it } from "vitest";
import type { Browser } from "playwright-core";

import { agentProxyFrom, resetAgentProxyForTests, setAgentProxy } from "../../llm/agent-proxy.js";
import { PlaywrightBackend, type PlaywrightBackendOptions } from "./playwright-backend.js";

// ATO-2795, review round 1: the switch in PlaywrightBackend.renderHtml
// that sends os.web.fetch's browser step behind the guard proxy. The
// pinned read itself is covered in render-html-pinned.test.ts; these fail
// if the backend stops calling it. ATO-3672: with the user's own proxy set
// the read still goes behind the guard, which is handed that proxy.

class FakePage {
  closed = false;
  constructor(public href = "about:blank") {}
  url() {
    return this.href;
  }
  async title() {
    return "Title";
  }
  isClosed() {
    return this.closed;
  }
  on() {
    return this;
  }
  async goto(url: string) {
    this.href = url;
    return null;
  }
  async waitForLoadState() {}
  async waitForTimeout() {}
  async content() {
    return "<html><body>page</body></html>";
  }
  async close() {
    this.closed = true;
  }
  async bringToFront() {}
  frames() {
    return [];
  }
}

class FakeContext {
  closed = false;
  readonly all: FakePage[] = [];
  constructor(
    private readonly owner: FakeBrowser,
    readonly options?: unknown,
  ) {}
  pages() {
    return this.all.filter((page) => !page.closed);
  }
  async newPage() {
    const page = new FakePage();
    this.all.push(page);
    return page;
  }
  async storageState() {
    return { cookies: [], origins: [] };
  }
  async cookies() {
    return [];
  }
  async addCookies() {}
  async close() {
    this.closed = true;
    for (const page of this.all) page.closed = true;
  }
  browser() {
    return this.owner as unknown as Browser;
  }
}

class FakeBrowser {
  readonly main = new FakeContext(this);
  readonly extra: FakeContext[] = [];
  contexts() {
    return [this.main];
  }
  async newContext(options?: unknown) {
    const context = new FakeContext(this, options);
    this.extra.push(context);
    return context;
  }
  isConnected() {
    return true;
  }
  async close() {}
}

function backendWith(options: Partial<PlaywrightBackendOptions> = {}) {
  const browser = new FakeBrowser();
  const proxyEvents: string[] = [];
  const upstreams: unknown[] = [];
  const backend = new PlaywrightBackend({
    userDataDir: "/unused",
    channel: "chrome",
    headless: false,
    launchTimeoutMs: 1_000,
    cdpUrl: "http://127.0.0.1:9222",
    connectOverCdp: async () => browser as unknown as Browser,
    startGuardProxy: async (upstream) => {
      proxyEvents.push("start");
      upstreams.push(upstream);
      return {
        url: "http://127.0.0.1:41234",
        close: async () => {
          proxyEvents.push("close");
        },
      };
    },
    ...options,
  });
  return { backend, browser, proxyEvents, upstreams };
}

const INPUT = { url: "https://site.example/", timeoutMs: 5_000 };

afterEach(() => {
  resetAgentProxyForTests();
});

describe("PlaywrightBackend.renderHtml (ATO-2795)", () => {
  it("reads behind the guard proxy in a context of its own by default", async () => {
    const { backend, browser, proxyEvents } = backendWith();
    const result = await backend.renderHtml(INPUT);
    expect(result.url).toBe("https://site.example/");
    expect(proxyEvents).toEqual(["start", "close"]);
    expect(browser.extra).toHaveLength(1);
    expect(browser.extra[0]!.options).toMatchObject({
      proxy: { server: "http://127.0.0.1:41234" },
    });
    expect(browser.extra[0]!.closed).toBe(true);
    // Nothing was opened in the shared context the browser.* tools use.
    expect(browser.main.all).toHaveLength(0);
  });

  it("with the user's own proxy set, still reads behind the guard and hands it that proxy (ATO-3672)", async () => {
    const userProxy = agentProxyFrom({ url: "http://10.0.0.2:3128", noProxy: [] });
    setAgentProxy(userProxy);
    const { backend, browser, proxyEvents, upstreams } = backendWith();
    await backend.renderHtml(INPUT);
    expect(proxyEvents).toEqual(["start", "close"]);
    expect(upstreams).toEqual([userProxy]);
    expect(browser.extra).toHaveLength(1);
    // Never a tab of the shared context, proxy or not.
    expect(browser.main.all).toHaveLength(0);
  });

  it("without the user's proxy the guard gets no upstream", async () => {
    const { backend, upstreams } = backendWith();
    await backend.renderHtml(INPUT);
    expect(upstreams).toEqual([null]);
  });

  it("pinRenderReads: false goes back to the shared tab", async () => {
    const { backend, browser, proxyEvents } = backendWith({ pinRenderReads: false });
    await backend.renderHtml(INPUT);
    expect(proxyEvents).toEqual([]);
    expect(browser.extra).toHaveLength(0);
    expect(browser.main.all).toHaveLength(1);
  });
});

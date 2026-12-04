import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";

import { renderHtmlPinned } from "./render-html-pinned.js";

// ATO-2795 / ATO-3671: the browser step of os.web.fetch reads behind the
// guard proxy in its own context. These fail if the read goes back to a
// tab of the shared context (no proxy, nothing pinned).

function fakePage(url: string): Page {
  return {
    goto: async () => null,
    waitForLoadState: async () => undefined,
    content: async () => "<html><body>page</body></html>",
    waitForTimeout: async () => undefined,
    url: () => url,
    title: async () => "Title",
    frames: () => [{ url: () => url }],
  } as unknown as Page;
}

function setup(opts: { failRead?: boolean; noBrowser?: boolean } = {}) {
  const calls: string[] = [];
  const contextOptions: unknown[] = [];
  const addedBack: unknown[] = [];
  const page = fakePage("https://site.example/");
  if (opts.failRead) (page as unknown as { goto: () => Promise<never> }).goto = async () => {
    throw new Error("net::ERR_TUNNEL_CONNECTION_FAILED");
  };
  const throwaway = {
    newPage: async () => page,
    cookies: async () => [{ name: "cf_clearance", value: "v", domain: "site.example", path: "/" }],
    close: async () => {
      calls.push("context.close");
    },
  };
  const browser = {
    newContext: async (options: unknown) => {
      contextOptions.push(options);
      return throwaway;
    },
  };
  const shared = {
    browser: () => (opts.noBrowser ? null : browser),
    storageState: async () => ({ cookies: [{ name: "sid" }], origins: [] }),
    addCookies: async (cookies: unknown) => {
      addedBack.push(cookies);
    },
    newPage: async () => {
      calls.push("shared.newPage");
      return page;
    },
  } as unknown as BrowserContext;
  const startProxy = async () => ({
    url: "http://127.0.0.1:41234",
    close: async () => {
      calls.push("proxy.close");
    },
  });
  return { shared, calls, contextOptions, addedBack, startProxy };
}

describe("renderHtmlPinned (ATO-2795)", () => {
  it("reads in a throwaway context whose every connection, loopback too, goes through the guard", async () => {
    const { shared, calls, contextOptions, addedBack, startProxy } = setup();
    const result = await renderHtmlPinned(shared, { url: "https://site.example/", timeoutMs: 5_000 }, { startProxy });
    expect(result).toMatchObject({ url: "https://site.example/", title: "Title" });
    expect(contextOptions).toEqual([
      {
        proxy: { server: "http://127.0.0.1:41234", bypass: "<-loopback>" },
        storageState: { cookies: [{ name: "sid" }], origins: [] },
      },
    ]);
    expect(calls).not.toContain("shared.newPage");
    expect(calls).toEqual(["context.close", "proxy.close"]);
    // A cleared wall keeps working in the shared context, as before.
    expect(addedBack).toEqual([[{ name: "cf_clearance", value: "v", domain: "site.example", path: "/" }]]);
  });

  it("closes the context and the proxy when the read fails", async () => {
    const { shared, calls, startProxy } = setup({ failRead: true });
    await expect(
      renderHtmlPinned(shared, { url: "https://site.example/", timeoutMs: 5_000 }, { startProxy }),
    ).rejects.toThrow(/TUNNEL/);
    expect(calls).toEqual(["context.close", "proxy.close"]);
  });

  it("fails closed when no guarded context can be opened", async () => {
    const { shared, calls, startProxy } = setup({ noBrowser: true });
    await expect(
      renderHtmlPinned(shared, { url: "https://site.example/", timeoutMs: 5_000 }, { startProxy }),
    ).rejects.toThrow(/guarded context/);
    expect(calls).not.toContain("shared.newPage");
  });
});

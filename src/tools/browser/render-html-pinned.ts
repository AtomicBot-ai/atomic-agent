import type { BrowserContext as PwBrowserContext, Page } from "playwright-core";

import { startPinnedProxy, type PinnedProxy } from "../os/web/web-pinned-proxy.js";
import type { RenderHtmlInput, RenderHtmlResult } from "./browser-backend.js";

/**
 * The browser step of `os.web.fetch` / `os.web.crawl` behind the guard
 * proxy (ATO-2795, ATO-3671). A browser resolves names itself, so the
 * read now runs in a throwaway context whose every connection goes
 * through `startPinnedProxy`: checked by the same SSRF guard as the curl
 * path and dialled to the checked address, so a name that rebinds to
 * 127.0.0.1 after the check, a redirect to the router, or a page script's
 * `fetch("http://localhost:…")` never reaches the owner's machine.
 *
 * Proxies are set per context, never on the shared one, so `browser.*`
 * tools keep reaching a dev server on localhost as before.
 *
 * The throwaway context starts from the shared context's cookies and
 * storage and hands its cookies back when the read ends, so a cleared
 * bot wall and the signed-in state behave as they did in the shared tab
 * (whether this read should see the agent's sign-ins at all is ATO-3673,
 * left as it was).
 */

/** Chrome skips the proxy for loopback unless told not to; the guard must see those too. */
const PROXY_LOOPBACK = "<-loopback>";

export interface PinnedRenderDeps {
  /** Test seam; defaults to a fresh guard proxy per read. */
  startProxy?: () => Promise<PinnedProxy>;
  /** Told about the read's page while it is open (the backend keeps it off the model's tab list). */
  onPage?: (page: Page, open: boolean) => void;
}

/** Load `input.url` in `page` and read it, waiting out a JavaScript wall. */
export async function readRenderedPage(page: Page, input: RenderHtmlInput): Promise<RenderHtmlResult> {
  const deadline = Date.now() + Math.max(1_000, input.timeoutMs);
  await page.goto(input.url, {
    waitUntil: "domcontentloaded",
    timeout: Math.max(1_000, input.timeoutMs),
  });
  await page
    .waitForLoadState("networkidle", {
      timeout: Math.max(0, Math.min(5_000, deadline - Date.now())),
    })
    .catch(() => undefined);
  let html = await page.content();
  // A JavaScript challenge solves itself and reloads the page a few
  // seconds in; poll for that rather than sleeping a fixed time.
  while (input.isStillWalled?.(html) && Date.now() + 1_000 < deadline) {
    await page.waitForTimeout(1_000);
    html = await page.content().catch(() => html);
  }
  return {
    url: page.url(),
    title: await page.title().catch(() => ""),
    html,
    frameUrls: page.frames().map((frame) => frame.url()),
  };
}

/** `readRenderedPage` in a throwaway context behind the guard proxy. Fails closed. */
export async function renderHtmlPinned(
  shared: PwBrowserContext,
  input: RenderHtmlInput,
  deps: PinnedRenderDeps = {},
): Promise<RenderHtmlResult> {
  const browser = shared.browser();
  if (!browser) throw new Error("the browser step cannot open a guarded context here");
  const proxy = await (deps.startProxy ?? (() => startPinnedProxy()))();
  try {
    const context = await browser.newContext({
      proxy: { server: proxy.url, bypass: PROXY_LOOPBACK },
      storageState: await shared.storageState(),
    });
    try {
      const page = await context.newPage();
      deps.onPage?.(page, true);
      try {
        return await readRenderedPage(page, input);
      } finally {
        deps.onPage?.(page, false);
        const cookies = await context.cookies().catch(() => []);
        if (cookies.length > 0) await shared.addCookies(cookies).catch(() => undefined);
      }
    } finally {
      await context.close().catch(() => undefined);
    }
  } finally {
    await proxy.close();
  }
}

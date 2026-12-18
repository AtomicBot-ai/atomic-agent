import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * `install_page`: which atomicagent.io article an install came from, sent
 * on `app_installed` only. The one path-like value analytics sends, and a
 * narrow exception to ATO-419 approved by the product owner: it is always
 * one of our own public article paths (`/blog/<slug>/` or
 * `/compare/<slug>/`), never a URL, a host, a query string or anything the
 * operator typed. Anything else is dropped. Keep the rule in
 * `scripts/install.sh` and `scripts/install.ps1` in step with this one.
 */
export const INSTALL_PAGE_ENV = "ATOMIC_AGENT_INSTALL_PAGE";
/** Marker file written by the install scripts in the state dir. */
export const INSTALL_PAGE_FILE = "install-page";

const SITE_ORIGIN = "https://atomicagent.io";
const INSTALL_PAGE_PATTERN = /^\/(blog|compare)\/[a-z0-9-]{1,80}\/$/;

/**
 * Normalise a candidate to an article path, else `undefined`: strip a BOM
 * and whitespace, lowercase, drop `?query` / `#hash`, drop an optional
 * `https://atomicagent.io` origin, add the trailing slash, then require
 * exactly `/blog/<slug>/` or `/compare/<slug>/` with a slug of 1-80
 * characters from `a-z`, `0-9` and `-`.
 */
export function parseInstallPage(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  let page = value.replace(/^﻿/, "").trim().toLowerCase();
  page = page.split(/[?#]/, 1)[0] ?? "";
  if (page.startsWith(SITE_ORIGIN)) page = page.slice(SITE_ORIGIN.length);
  if (!page.endsWith("/")) page += "/";
  return INSTALL_PAGE_PATTERN.test(page) ? page : undefined;
}

/**
 * Resolve the article this install came from: the env wins, then the first
 * line of `<stateDir>/install-page`, else `undefined` (nothing is sent).
 */
export function resolveInstallPage(
  stateDir: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const fromEnv = parseInstallPage(env[INSTALL_PAGE_ENV]);
  if (fromEnv) return fromEnv;
  try {
    const raw = readFileSync(join(stateDir, INSTALL_PAGE_FILE), "utf8");
    return parseInstallPage(raw.split(/\r?\n/, 1)[0]);
  } catch {
    // Missing / unreadable marker → nothing to send.
    return undefined;
  }
}

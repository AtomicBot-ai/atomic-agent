/**
 * ATO-2517: reading a deck's parts for the pure-JS slide renderer: each part
 * parsed once (pptx-xml.ts), its relationships resolved to part names inside
 * the package. A relationship whose TargetMode is External, or whose target
 * is an absolute URI or leaves the package, resolves to nothing: the
 * renderer never fetches or opens anything outside the deck file.
 */

import { parseXml, type XEl } from "./pptx-xml.js";

/** The slice of office-preview.ts's openZip result this reads. */
export type DeckZip = {
  entries: ReadonlyMap<string, unknown>;
  read: (name: string) => string | null;
  bytes: (name: string) => Buffer | null;
};
export type Rel = { type: string; target: string };

/** A part name `target` resolves to from the part `from`, or null when it points outside the package. */
export function resolveTarget(from: string, target: string): string | null {
  if (!target || /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith("//") || target.includes("\\")) return null;
  const parts = target.startsWith("/") ? [] : from.split("/").slice(0, -1);
  for (const seg of target.replace(/^\/+/, "").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") { if (!parts.length) return null; parts.pop(); }
    else parts.push(seg);
  }
  return parts.length ? decodeURIComponentSafe(parts.join("/")) : null;
}

function decodeURIComponentSafe(s: string): string {
  try { return decodeURIComponent(s); } catch { return s; }
}

/** Where a part's relationships live: `ppt/slides/slide1.xml` -> `ppt/slides/_rels/slide1.xml.rels`. */
export function relsName(part: string): string {
  const i = part.lastIndexOf("/");
  return `${part.slice(0, i + 1)}_rels/${part.slice(i + 1)}.rels`;
}

/** Parts parsed once each, and their relationships by id. */
export class DeckParts {
  private xml = new Map<string, XEl | null>();
  private relMaps = new Map<string, Map<string, Rel>>();

  constructor(readonly zip: DeckZip) {}

  part(name: string | null | undefined): XEl | null {
    if (!name) return null;
    if (this.xml.has(name)) return this.xml.get(name) ?? null;
    const text = this.zip.read(name);
    const el = text === null ? null : parseXml(text);
    this.xml.set(name, el);
    return el;
  }

  rels(part: string): Map<string, Rel> {
    const hit = this.relMaps.get(part);
    if (hit) return hit;
    const out = new Map<string, Rel>();
    const root = this.part(relsName(part));
    for (const r of root ? root.kids : []) {
      if (r.name !== "Relationship") continue;
      if (r.attrs.TargetMode && r.attrs.TargetMode !== "Internal") continue;
      const target = resolveTarget(part, r.attrs.Target ?? "");
      if (target && r.attrs.Id) out.set(r.attrs.Id, { type: r.attrs.Type ?? "", target });
    }
    this.relMaps.set(part, out);
    return out;
  }

  /** The part a relationship id of `part` points at. */
  target(part: string, rid: string | undefined): string | null {
    return rid ? this.rels(part).get(rid)?.target ?? null : null;
  }

  /** The first relationship of `part` whose type ends with `/suffix` (`slideLayout`, `slideMaster`, `theme`). */
  byType(part: string | null, suffix: string): string | null {
    if (!part) return null;
    for (const r of this.rels(part).values()) if (r.type.endsWith("/" + suffix)) return r.target;
    return null;
  }
}

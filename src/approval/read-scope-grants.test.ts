import { resolve as nativePath } from "node:path";
import { describe, expect, it } from "vitest";

import { ApprovalGate } from "./approval-gate.js";
import { ReadScopeGrants } from "./read-scope-grants.js";

describe("ReadScopeGrants", () => {
  it("remembers a directory per session and keeps sessions apart", () => {
    const grants = new ReadScopeGrants();
    grants.widen("s-1", nativePath("/srv/homes/me/Desktop"));
    expect(grants.rootsFor("s-1")).toEqual([nativePath("/srv/homes/me/Desktop")]);
    expect(grants.rootsFor("s-2")).toEqual([]);
  });

  it("keeps the roots a disjoint set: a covered directory is a no-op, a wider one folds the narrower in", () => {
    const grants = new ReadScopeGrants();
    grants.widen("s", nativePath("/srv/homes/me/Desktop"));
    grants.widen("s", nativePath("/srv/homes/me/Desktop/reports"));
    expect(grants.rootsFor("s")).toEqual([nativePath("/srv/homes/me/Desktop")]);
    grants.widen("s", nativePath("/srv/homes/me"));
    expect(grants.rootsFor("s")).toEqual([nativePath("/srv/homes/me")]);
    // A sibling is its own root; a lookalike prefix is not containment.
    grants.widen("s", nativePath("/srv/homes/me-backup"));
    expect(grants.rootsFor("s")).toEqual([nativePath("/srv/homes/me"), nativePath("/srv/homes/me-backup")]);
  });

  it("ignores a relative directory", () => {
    const grants = new ReadScopeGrants();
    grants.widen("s", "Desktop");
    expect(grants.rootsFor("s")).toEqual([]);
  });

  it("clears one session or every session", () => {
    const grants = new ReadScopeGrants();
    grants.widen("s-1", nativePath("/a"));
    grants.widen("s-2", nativePath("/b"));
    grants.clear("s-1");
    expect(grants.rootsFor("s-1")).toEqual([]);
    expect(grants.rootsFor("s-2")).toEqual([nativePath("/b")]);
    grants.clear();
    expect(grants.rootsFor("s-2")).toEqual([]);
  });

  it("is dropped by the gate's clearSessionGrants, both forms, like the category grants", () => {
    const gate = new ApprovalGate({ emit: () => undefined });
    gate.readScopeGrants.widen("s-1", nativePath("/a"));
    gate.readScopeGrants.widen("s-2", nativePath("/b"));
    gate.clearSessionGrants("s-1");
    expect(gate.readScopeGrants.rootsFor("s-1")).toEqual([]);
    expect(gate.readScopeGrants.rootsFor("s-2")).toEqual([nativePath("/b")]);
    gate.clearSessionGrants();
    expect(gate.readScopeGrants.rootsFor("s-2")).toEqual([]);
  });
});

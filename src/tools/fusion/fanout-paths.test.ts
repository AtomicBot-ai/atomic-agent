import { resolve } from "node:path";
import { homedir } from "node:os";
import { describe, expect, it } from "vitest";

import { collapseScope, resolveFanoutScope } from "./fanout-paths.js";
import type { DelegateTask } from "./delegate-args.js";

function task(patch: Partial<DelegateTask> = {}): DelegateTask {
  return {
    id: "t1",
    title: "Write a module",
    instructions: "Do the thing.",
    ...patch,
  };
}

const CWD = resolve("/repo");

describe("resolveFanoutScope", () => {
  it("takes the directories a brief names in `files`", () => {
    const scope = resolveFanoutScope(
      [task({ files: [resolve("/tmp/rel-2/cart.js"), resolve("/tmp/rel-2/cart.test.js")] })],
      CWD,
    );
    expect(scope).toContain(resolve("/tmp/rel-2"));
  });

  it("reads paths out of the prose when `files` is empty", () => {
    // The session that exposed all of this: the orchestrator wrote every
    // path into the instructions and left `files` unset. Refusing to
    // read that would mean no scope and no fix.
    const scope = resolveFanoutScope(
      [
        task({
          instructions:
            "Create directory /tmp/rel-2 if needed. Write two files:\n" +
            `1. ${resolve(resolve("/tmp/rel-2/cart.js"))} — export function addItem(cart, item).\n` +
            `2. ${resolve(resolve("/tmp/rel-2/cart.test.js"))} — use node:test.`,
        }),
      ],
      CWD,
    );
    expect(scope).toContain(resolve("/tmp/rel-2"));
  });

  it("does not mistake prose for paths", () => {
    // A loose pattern over a model's writing finds version numbers and
    // sentence fragments, and every false positive widens what the
    // operator is about to authorise.
    const scope = resolveFanoutScope(
      [
        task({
          instructions:
            "Use node:test. Target v1.2.3 of the spec. Cover e.g. the empty case.",
        }),
      ],
      CWD,
    );
    expect(scope).toEqual([CWD]);
  });

  it("always includes the working directory as the floor", () => {
    expect(resolveFanoutScope([task()], CWD)).toEqual([CWD]);
  });

  it("resolves a relative path against the working directory", () => {
    const scope = resolveFanoutScope([task({ files: ["./src/a.ts"] })], CWD);
    expect(scope).toEqual([resolve("/repo")]);
  });

  it("normalises `..` in an absolute path before taking its directory", () => {
    // `/a/../b` is `/b`, whose directory `/` is too broad: never the scope.
    expect(resolveFanoutScope([task({ files: [resolve("/a") + "/../b"] })], CWD)).toEqual([CWD]);
    // Before the fix the directory `/a/..` passed the breadth check and
    // collapsed every other root under it.
    expect(resolveFanoutScope([task({ files: [resolve("/a") + "/../b"] })], CWD)).not.toContain("/a/..");
    expect(resolveFanoutScope([task({ files: [resolve("/tmp/x") + "/../y/z.ts"] })], CWD).sort()).toEqual(
      [resolve("/repo"), resolve("/tmp/y")],
    );
  });

  it("normalises `..` inside the working directory to the directory it names", () => {
    expect(resolveFanoutScope([task({ files: [`${CWD}/x/../y.ts`] })], CWD)).toEqual([CWD]);
  });

  it("refuses a relative climb that lands on home or root", () => {
    const work = resolve(homedir(), "proj/sub");
    expect(resolveFanoutScope([task({ files: ["../../x.ts"] })], work)).toEqual([work]);
    expect(resolveFanoutScope([task({ files: ["../../../.."] })], work)).toEqual([work]);
  });
});

describe("collapseScope", () => {
  it("keeps the shallowest directory that covers the others", () => {
    expect(collapseScope([resolve("/tmp/x/sub"), resolve("/tmp/x"), resolve("/tmp/x/sub/deeper")])).toEqual(
      [resolve("/tmp/x")],
    );
  });

  it("keeps genuinely separate roots apart", () => {
    expect(collapseScope([resolve("/tmp/a"), resolve("/tmp/b")]).sort()).toEqual([
      resolve("/tmp/a"),
      resolve("/tmp/b"),
    ]);
  });

  it("does not treat a sibling with a shared prefix as contained", () => {
    // `/tmp/rel-2-backup` is not inside `/tmp/rel-2`, however the
    // strings compare.
    expect(collapseScope([resolve("/tmp/rel-2"), resolve("/tmp/rel-2-backup")]).sort()).toEqual([
      resolve("/tmp/rel-2"),
      resolve("/tmp/rel-2-backup"),
    ]);
  });

  it("refuses roots too broad to hand to a fan-out", () => {
    // One prompt authorises several workers to write unattended. `/` and
    // the home directory are not scopes, they are the absence of one.
    expect(collapseScope(["/"])).toEqual([]);
    expect(collapseScope([homedir()])).toEqual([]);
    // However it is written.
    expect(collapseScope(["/a/.."])).toEqual([]);
    expect(collapseScope([`${homedir()}/x/..`])).toEqual([]);
  });
});

it("rejects a volume root and the parent of home, even when written as a climb", () => {
  expect(collapseScope([resolve("/"), resolve(homedir(),"..")])).toEqual([]);
  if (process.platform === "win32") {
    expect(collapseScope(["D:/","D:/project/..",homedir().toUpperCase()])).toEqual([]);
    expect(resolveFanoutScope([task({files:["/tmp/a.ts"]})], CWD)).toEqual([CWD]);
  }
});

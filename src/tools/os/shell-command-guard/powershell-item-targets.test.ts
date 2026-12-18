import { describe, expect, it } from "vitest";
import { powershellAliasTargets, powershellItemTargets } from "./powershell-item-targets.js";

const words = (texts: readonly string[]) => texts.map((text) => ({ text, dynamic: false }));
const targets = (name: string, ...args: string[]) =>
  powershellItemTargets(name, words(args))?.map((word) => word.text);

describe("powershellItemTargets (ATO-3444)", () => {
  it.each([
    // The line of the issue: `-Path` named, the destination positional.
    [["-Path", "a", "b"], ["b"]],
    [["-LiteralPath", "a", "b"], ["b"]],
    [["-Pa", "a", "b"], ["b"]],
    [["a", "b"], ["b"]],
    [["-Destination", "d", "s"], ["d"]],
    [["-Dest", "d", "s"], ["d"]],
    [["-Destination:d", "-Path:s"], ["d"]],
    [["-Recurse", "-Force", "a", "b"], ["b"]],
    [["a", "-Recurse", "b"], ["b"]],
    [["-Filter", "*.txt", "a", "b"], ["b"]],
    [["-ErrorAction", "Stop", "a", "b"], ["b"]],
    [["a"], []],
    // Failing closed: a word past the last parameter, an unknown flag read as a switch.
    [["a", "b", "c"], ["b", "c"]],
    [["-Unknown", "v", "a", "b"], ["a", "b"]],
  ])("Copy-Item %j changes %j", (args, expected) => {
    expect(targets("copy-item", ...args)).toEqual(expected);
    expect(targets("cpi", ...args)).toEqual(expected);
  });

  it("Move-Item changes both ends, by name or by place", () => {
    expect(targets("move-item", "-Path", "a", "b")).toEqual(["a", "b"]);
    expect(targets("mi", "a", "b")).toEqual(["a", "b"]);
    expect(targets("move-item", "-Destination:d", "s")).toEqual(["d", "s"]);
  });

  it("Remove-Item and New-Item name their path past switches and value parameters", () => {
    expect(targets("remove-item", "-Recurse", "-Force", "x")).toEqual(["x"]);
    expect(targets("ri", "-LiteralPath", "x")).toEqual(["x"]);
    expect(targets("new-item", "-ItemType", "File", "-Path", "x")).toEqual(["x"]);
    expect(targets("ni", "x", "-Value", "hi")).toEqual(["x"]);
  });

  it("New-Item -Name is a file inside -Path, its `..` collapsed (ATO-2823 review)", () => {
    expect(targets("new-item", "-Path", String.raw`C:\Users\me\Desktop`, "-Name", String.raw`..\.ssh\authorized_keys`, "-Value", "x")).toEqual([
      String.raw`C:\Users\me\Desktop`,
      String.raw`C:\Users\me\.ssh\authorized_keys`,
    ]);
    expect(targets("ni", "~/Desktop", "-Na:../.ssh/authorized_keys")).toEqual(["~/Desktop", "~/.ssh/authorized_keys"]);
    expect(targets("new-item", "-Name", "notes.txt")).toEqual(["notes.txt"]);
    expect(targets("new-item", "-Path", "build", "-Name", "../../x")).toEqual(["build", "../x"]);
    // Review round 2 (N2): `~` and a variable have a parent, so a `..` above them stays.
    expect(targets("new-item", "-Path", "~", "-Name", "../x")).toEqual(["~", "~/../x"]);
    expect(targets("new-item", "-Path", "~", "-Name", "../alice/.ssh/authorized_keys")).toEqual(["~", "~/../alice/.ssh/authorized_keys"]);
    expect(targets("new-item", "-Path", String.raw`$env:USERPROFILE`, "-Name", String.raw`..\..\x`)).toEqual([
      String.raw`$env:USERPROFILE`,
      String.raw`$env:USERPROFILE/..\..\x`,
    ]);
    // A root or a drive has no parent: the `..` is dropped.
    expect(targets("new-item", "-Path", "C:\\", "-Name", "..\\x")).toEqual(["C:\\", "C:\\x"]);
    expect(targets("new-item", "-Path", "/", "-Name", "../x")).toEqual(["/", "/x"]);
    // Copy-Item has no -Name to join.
    expect(targets("copy-item", "-Name", "x", "a", "b")).toEqual(["b"]);
  });

  it("keeps a word's dynamic mark on an inline value", () => {
    const found = powershellItemTargets("copy-item", [
      { text: "-Destination:$env:USERPROFILE\\.ssh\\id_rsa", dynamic: true },
      { text: "k", dynamic: false },
    ]);
    expect(found).toEqual([{ text: "$env:USERPROFILE\\.ssh\\id_rsa", dynamic: true }]);
  });

  it("is undefined for a command that is not an item cmdlet", () => {
    expect(targets("get-content", "x")).toBeUndefined();
    expect(targets("copy", "a", "b")).toBeUndefined();
  });
});

describe("powershellAliasTargets (ATO-3444)", () => {
  const alias = (name: string, ...args: string[]) =>
    powershellAliasTargets(name, words(args)).map((word) => word.text);

  it("reads cp / copy / mv / move with a PowerShell parameter name", () => {
    expect(alias("cp", "-Destination", "d", "s")).toEqual(["d"]);
    expect(alias("copy", "-Destination:d", "s")).toEqual(["d"]);
    expect(alias("mv", "-Path", "a", "b")).toEqual(["a", "b"]);
    expect(alias("move", "-LiteralPath", "a", "b")).toEqual(["a", "b"]);
  });

  it("leaves POSIX and cmd forms to their own readers", () => {
    expect(alias("cp", "-p", "a", "b")).toEqual([]);
    expect(alias("cp", "-pat", "dir", "a")).toEqual([]);
    expect(alias("copy", "/Y", "a", "b")).toEqual([]);
    expect(alias("tar", "-Path", "a")).toEqual([]);
  });
});

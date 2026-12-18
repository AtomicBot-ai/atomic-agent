import { describe, expect, it } from "vitest";
import {
  BELOW_ROOT_SECRET_PATH,
  BELOW_USERS_SECRET_PATH,
  NESTED_SECRET_PATH,
  RELATIVE_SECRET_PATH,
} from "./windows-credential-paths.js";
import { WindowsFolderTracker } from "./windows-folder-tracker.js";

/** The tracker reads lowercased commands, as the rule hands them over. */
function after(cwd: string, ...commands: string[]): RegExp | null {
  const tracker = new WindowsFolderTracker(cwd);
  for (const command of commands) tracker.step(command.toLowerCase());
  return tracker.relativeSecrets();
}

describe("WindowsFolderTracker (ATO-2811)", () => {
  it.each([
    [String.raw`C:\Users\x`, []],
    [String.raw`C:\project`, [String.raw`cd /d %USERPROFILE%`]],
    [String.raw`C:\project`, [String.raw`Set-Location -Path $env:USERPROFILE`]],
    [String.raw`C:\Users\x\project\src`, [String.raw`cd ..\..`]],
    [String.raw`C:\project`, [String.raw`cd C:\ `, String.raw`cd Users\x`]],
    [String.raw`C:\project`, [String.raw`cd "C:\Users\John Smith"`]],
    ["/Users/nadia/project", ["cd .."]],
  ])("the home folder: %s then %j", (cwd, commands) => {
    expect(after(cwd, ...commands)).toBe(RELATIVE_SECRET_PATH);
  });

  it.each([
    [String.raw`C:\Users`, []],
    [String.raw`C:\project`, [String.raw`cd C:\Users`]],
    [String.raw`C:\project`, [String.raw`cd /d C:\Users\ `]],
    [String.raw`C:\project`, [String.raw`pushd %USERPROFILE%\..`]],
    [String.raw`C:\Users\x`, ["cd .."]],
    [String.raw`C:\project`, [String.raw`cd \\?\C:\Users`]],
    ["/tmp", ["cd /c/Users"]],
    ["/tmp", ["cd /mnt/c/Users"]],
  ])("the folder that holds the home folders: %s then %j", (cwd, commands) => {
    expect(after(cwd, ...commands)).toBe(BELOW_USERS_SECRET_PATH);
  });

  it.each([
    [String.raw`C:\ `.trim(), []],
    [String.raw`D:\work`, [String.raw`cd C:\ `]],
    [String.raw`C:\Users\x`, [String.raw`cd ..\..`]],
    [String.raw`C:\project`, ["cd $HOME", "cd ..", "cd .."]],
    ["/tmp", ["cd /"]],
  ])("a drive root: %s then %j", (cwd, commands) => {
    expect(after(cwd, ...commands)).toBe(BELOW_ROOT_SECRET_PATH);
  });

  it.each([
    "cd $d",
    "cd %TARGET%",
    "cd !TARGET!",
    "Set-Location (Get-Item ..).FullName",
    "cd -",
    String.raw`cd C:\Us*`,
    String.raw`cd $env:TEMP\x`,
  ])("a folder it cannot read: %s", (command) => {
    expect(after(String.raw`C:\project`, command)).toBe(NESTED_SECRET_PATH);
  });

  it("a relative cd from a folder it cannot read stays unread", () => {
    expect(after(String.raw`C:\project`, "cd $d", "cd sub")).toBe(NESTED_SECRET_PATH);
  });

  it.each([
    // Review of #2177: glued cmd targets, deep `..`, named targets, providers, trailing dots.
    [String.raw`C:\Users\x\proj`, [String.raw`cd..\..`], BELOW_USERS_SECRET_PATH],
    [String.raw`C:\Users\x\proj`, [String.raw`cd\ `.trim()], BELOW_ROOT_SECRET_PATH],
    [String.raw`C:\Users\x\proj`, ["chdir.."], RELATIVE_SECRET_PATH],
    [String.raw`C:\Users\x\proj`, [String.raw`cd ..\..\..\..\..`], BELOW_ROOT_SECRET_PATH],
    [String.raw`C:\Users\x\proj`, [String.raw`cd ..\..\..\Users\y`], RELATIVE_SECRET_PATH],
    [String.raw`C:\project`, [String.raw`Set-Location -Path:C:\Users`], BELOW_USERS_SECRET_PATH],
    [String.raw`C:\project`, [String.raw`Set-Location FileSystem::C:\Users`], BELOW_USERS_SECRET_PATH],
    [String.raw`C:\project`, [String.raw`cd C:\Users.`], BELOW_USERS_SECRET_PATH],
    [String.raw`C:\project`, [String.raw`cd "C:\Users "`], BELOW_USERS_SECRET_PATH],
    [String.raw`C:\project`, [String.raw`pushd C:\Users`, String.raw`pushd C:\temp`, "popd"], NESTED_SECRET_PATH],
    [String.raw`C:\project`, ["Pop-Location"], NESTED_SECRET_PATH],
    [String.raw`C:\project`, [String.raw`Set-Location Registry::HKLM\x`], NESTED_SECRET_PATH],
    [String.raw`C:\project`, [String.raw`cmd /c "cd..\..`], NESTED_SECRET_PATH],
    [String.raw`C:\project`, ["cd"], NESTED_SECRET_PATH],
    // Review round 2 (N5).
    [String.raw`C:\project`, [String.raw`cd/d C:\Users`], BELOW_USERS_SECRET_PATH],
    [String.raw`C:\Users\x\proj`, ["pushd.."], RELATIVE_SECRET_PATH],
  ])("review of #2177: %s then %j", (cwd, commands, expected) => {
    expect(after(cwd, ...commands)).toBe(expected);
  });

  it.each([
    [String.raw`C:\project`, []],
    ["", []],
    ["", ["cd .."]],
    [String.raw`C:\project`, [String.raw`cd C:\Windows`]],
    [String.raw`C:\Users\x`, ["cd Documents"]],
    [String.raw`C:\project`, [String.raw`cd $d`, String.raw`cd C:\work`]],
    [String.raw`C:\project`, ["dir"]],
    [String.raw`C:\Program Files (x86)\app`, ["cd bin"]],
  ])("anywhere else a relative path is not a home path: %s then %j", (cwd, commands) => {
    expect(after(cwd, ...commands)).toBeNull();
  });
});

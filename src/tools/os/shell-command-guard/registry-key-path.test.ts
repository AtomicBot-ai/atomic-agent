import { describe, expect, it } from "vitest";
import { isRunKeyPath, joinRegistryPath, mentionsRunKey } from "./registry-key-path.js";

const CV = String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion`;

describe("isRunKeyPath resolves wildcards and dots as PowerShell does (ATO-2823 review)", () => {
  it.each([
    `${CV}\\Run`,
    `${CV}\\Ru?`,
    `${CV}\\R[u]n`,
    `${CV}\\R[a-z]nOnce`,
    `${CV}\\*`,
    `${CV}\\Run*`,
    `${CV}\\Explorer\\..\\Run`,
    `${CV}\\.\\Run`,
    String.raw`HKCU:\Soft*\Microsoft\Windows\CurrentVersion\Run`,
    String.raw`HKCU:\Software\Microsoft\Windows\CurrentVersion\Policies\Ex*\Run`,
    String.raw`HKCU:\..\..\Software\Microsoft\Windows\CurrentVersion\Run`,
    String.raw`Registry::HKEY_LOCAL_MACHINE\SOFTWARE\WOW6432Node\Microsoft\Windows\CurrentVersion\RunOnce\x`,
    String.raw`HKCU:Software\Microsoft\Windows\CurrentVersion\Run`,
  ])("%s is a Run key", (key) => {
    expect(isRunKeyPath(key)).toBe(true);
  });

  it.each([
    `${CV}\\Explorer`,
    `${CV}\\Explorer\\RunMRU`,
    `${CV}\\Run\\..\\Explorer`,
    `${CV}\\R?x`,
    `${CV}`,
    String.raw`HKCU:\Software\MyApp\*`,
    String.raw`C:\Software\Microsoft\Windows\CurrentVersion\Run`,
  ])("%s is not", (key) => {
    expect(isRunKeyPath(key)).toBe(false);
  });

  it("joins a relative key to a location, a leading backslash at the drive's root", () => {
    expect(joinRegistryPath(CV, "Run")).toBe(`${CV}\\Run`);
    expect(isRunKeyPath(joinRegistryPath(`${CV}\\Run`, "."))).toBe(true);
    expect(isRunKeyPath(joinRegistryPath(String.raw`HKCU:\Console`, String.raw`\Software\Microsoft\Windows\CurrentVersion\Run`))).toBe(true);
  });

  it("finds a Run key tail in a line, wildcards and dots included", () => {
    expect(mentionsRunKey(String.raw`Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Ru?' x calc`)).toBe(true);
    expect(mentionsRunKey(String.raw`Join-Path 'HKCU:\Software' 'CurrentVersion\Explorer\..\Run'`)).toBe(true);
    expect(mentionsRunKey(String.raw`reg add HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\RunMRU`)).toBe(false);
  });
});

/**
 * How a PowerShell variable is spelled where it is set and where it is
 * used (ATO-2809 review). `$d`, `${d}`, `$script:d` and `${script:d}` are
 * one variable to a script: a scope prefix (`script:`, `global:`,
 * `local:`, `private:`) names where it lives, not a different name, so it
 * is dropped. `env:` stays part of the name: `$env:k` is not `$k`.
 *
 * Reads lowercased text. `Set-Variable` / `sv` fill-in is not covered.
 */

const SCOPE = String.raw`(?:(?:script|global|local|private):)?`;
const BASE = String.raw`(?:env:)?[a-z_][a-z_0-9]*`;

/**
 * The variable being set, as a regex source: group 1 the name when braced
 * (`${d}`), group 2 when plain (`$d`, `$script:d`). Followed by `=`, not `==`.
 */
export const POWERSHELL_TARGET = String.raw`\$(?:\{${SCOPE}(${BASE})\}|${SCOPE}(${BASE}))\s*=(?!=)`;

const escapeRegex = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Every use of `name` (as `POWERSHELL_TARGET` captured it), not the places that set it. */
export function powershellUse(name: string): RegExp {
  const escaped = escapeRegex(name);
  return new RegExp(
    String.raw`\$(?:\{${SCOPE}${escaped}\}|${SCOPE}${escaped}(?![a-z_0-9:]))(?!\s*=(?!=))`,
    "g",
  );
}

/** `statement` sets a variable: its name and the text after `=`; null when it sets none. */
export function powershellAssignment(statement: string): { name: string; value: string } | null {
  const match = new RegExp(String.raw`^\s*(?:\[[^\]]*\]\s*)*${POWERSHELL_TARGET}(.*)$`, "s").exec(statement);
  if (match === null) return null;
  return { name: match[1] ?? match[2]!, value: match[3]! };
}

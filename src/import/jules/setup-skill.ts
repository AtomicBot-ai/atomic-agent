import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { JulesRepo } from "./jules-source.js";

export interface SetupSkillFiles {
  name: string;
  skillMd: string;
  script: string;
}

/**
 * A repo's Jules environment setup (`setup.sh`, plus `test-command.txt`
 * when recorded) as a skill: `jules-setup-<repo>` with the script under
 * `scripts/setup.sh`. The text is built deterministically, so a re-run
 * compares SKILL.md byte for byte and skips an unchanged skill.
 * The skill is marked dangerous: the script installs packages, and
 * running it stays behind the approval gate.
 */
export function buildSetupSkill(repo: JulesRepo): SetupSkillFiles | null {
  if (!repo.setupScript) return null;
  const name = setupSkillName(repo.key);
  const lines = [
    "---",
    `name: ${name}`,
    `description: Prepare a checkout of ${repo.key} the way Google Jules did (its environment setup script${repo.testCommand ? " and test command" : ""}). Use before building or testing this repo.`,
    "version: 1.0.0",
    "requires_tools:",
    "  - skill.run_script",
    "requires_scripts:",
    "  - setup.sh",
    "dangerous: true",
    "---",
    "",
    `# ${name}`,
    "",
    `Imported from a Google Jules export: the setup script Jules ran in its VM before working on \`${repo.key}\`.`,
    "",
    "## Steps",
    "",
    "1. Make sure the working folder is a checkout of this repository.",
    "2. Read `scripts/setup.sh` and tell the user what it installs; it was written for Jules' Ubuntu VM, so adjust commands that do not fit this machine.",
    "3. Run it with `skill.run_script` (script `setup.sh`) from the repository root.",
  ];
  if (repo.testCommand) {
    lines.push(
      "4. Check the setup with the test command Jules used:",
      "",
      "```bash",
      repo.testCommand,
      "```",
    );
  }
  return { name, skillMd: `${lines.join("\n")}\n`, script: repo.setupScript };
}

export function setupSkillName(repoKey: string): string {
  const slug = repoKey
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `jules-setup-${slug || "repo"}`.slice(0, 64).replace(/-+$/, "");
}

/** Write the skill into a fresh temp folder for `installSkill` to copy. */
export function stageSetupSkill(files: SetupSkillFiles): string {
  const root = mkdtempSync(join(tmpdir(), "jules-skill-"));
  const dir = join(root, files.name);
  mkdirSync(join(dir, "scripts"), { recursive: true });
  writeFileSync(join(dir, "SKILL.md"), files.skillMd);
  const script = join(dir, "scripts", "setup.sh");
  writeFileSync(script, files.script);
  chmodSync(script, 0o755);
  return dir;
}

/**
 * ATO-2769 review round 1 — what the agent refused, captured the moment it
 * said so.
 *
 * Repair removes one value from config.json, and the button stays on screen
 * after the file may have moved on: the person can fix it by hand (Open
 * settings file), or a second click can arrive before the restart clears the
 * card. Repairing by path alone would then remove whatever sits at that path
 * now, a valid entry that moved up an array or the person's own fix. So the
 * value at the path is read as soon as the agent's `invalid config:` line
 * arrives, and Repair only removes that same value (config-repair.ts
 * `expected`). Each refusal can be repaired once.
 */

import { readFileSync } from "node:fs";

import { configValueSnapshot, invalidConfigFieldOf, isRepairableRefusal, type InvalidConfigField } from "./config-repair.js";

export interface ConfigRefusal extends InvalidConfigField {
  /** The value's JSON text in the file when the agent refused it; null when there was none or the file could not be read. */
  value: string | null;
  /** Counts refusals seen, so a repair claims this one and not a later one. */
  seq: number;
}

/** The value at `field` in the file now, as JSON text, or null. */
export function readConfigValue(configPath: string, field: string): string | null {
  try {
    return configValueSnapshot(JSON.parse(readFileSync(configPath, "utf8")), field);
  } catch {
    return null;
  }
}

export class ConfigRefusalTracker {
  private last: ConfigRefusal | null = null;
  private seen = 0;
  private claimedSeq = 0;

  constructor(private readonly configPath: () => string) {}

  /** One of the agent's lines; an `invalid config:` line records a new refusal. */
  observe(line: string): void {
    const bad = invalidConfigFieldOf([line]);
    if (!bad) return;
    this.seen += 1;
    this.last = { ...bad, value: readConfigValue(this.configPath(), bad.field), seq: this.seen };
  }

  /** ATO-3959: whether the newest refusal can be fixed by removing its value (`isRepairableRefusal`). */
  repairable(): boolean {
    return this.last !== null && isRepairableRefusal(this.last, this.last.value);
  }

  /** The newest refusal, claimed or not. */
  current(): ConfigRefusal | null {
    return this.last;
  }

  /**
   * The newest refusal of `named`, once: a second claim for the same refusal
   * answers null. A new refusal (the agent started and refused again) can be
   * claimed afresh.
   */
  claim(named: InvalidConfigField): ConfigRefusal | null {
    const r = this.last;
    if (!r || r.seq === this.claimedSeq || r.field !== named.field || r.reason !== named.reason) return null;
    this.claimedSeq = r.seq;
    return r;
  }
}

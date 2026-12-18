/** `/model upgrade [verb]` (ATO-4567); `""` repeats where the offer stands. */
export const STARTER_UPGRADE_VERBS = ["", "download", "not-now", "switch", "later"] as const;
export type StarterUpgradeVerb = (typeof STARTER_UPGRADE_VERBS)[number];

export function isStarterUpgradeVerb(value: string): value is StarterUpgradeVerb {
  return (STARTER_UPGRADE_VERBS as readonly string[]).includes(value);
}

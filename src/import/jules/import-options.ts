/**
 * Jules-export import domains. Same shape as the other sources'
 * registries: the default set never holds `secrets`, which only the
 * explicit `--migrate-secrets` flag adds, so a broad run never copies
 * environment variable values on its own.
 */
export type JulesOptionId = "memory" | "skills" | "cron" | "sessions" | "secrets";

export interface JulesOptionMeta {
  id: JulesOptionId;
  label: string;
  description: string;
}

export const JULES_IMPORT_OPTIONS: readonly JulesOptionMeta[] = [
  {
    id: "memory",
    label: "Memory",
    description: "Saved memories -> memory notes",
  },
  {
    id: "skills",
    label: "Setup scripts",
    description: "Per-repo environment setup scripts -> one skill per repo",
  },
  {
    id: "cron",
    label: "Scheduled tasks",
    description: "Scheduled tasks -> durable tasks (cron / interval / at)",
  },
  {
    id: "sessions",
    label: "Sessions",
    description: "Session history -> read-only chats",
  },
  {
    id: "secrets",
    label: "Environment variables",
    description: "Repo environment variables -> <stateDir>/.env (names listed first)",
  },
];

export class JulesOptionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "JulesOptionError";
  }
}

const KNOWN_OPTION_IDS: ReadonlySet<string> = new Set(
  JULES_IMPORT_OPTIONS.map((o) => o.id),
);

const DEFAULT_OPTIONS: readonly JulesOptionId[] = [
  "memory",
  "skills",
  "cron",
  "sessions",
];

export interface ResolveJulesOptionsInput {
  include?: readonly string[];
  exclude?: readonly string[];
  /** When true, `secrets` is added to the resolved set. */
  migrateSecrets?: boolean;
}

/** Resolve the option set: default, `include` / `exclude`, then the secrets gate. */
export function resolveJulesOptions(
  input: ResolveJulesOptionsInput = {},
): JulesOptionId[] {
  const selected = new Set<JulesOptionId>(DEFAULT_OPTIONS);
  for (const raw of input.include ?? []) {
    const id = raw.trim();
    if (id.length === 0) continue;
    if (!KNOWN_OPTION_IDS.has(id)) {
      throw new JulesOptionError(`unknown option in --include: ${id}`);
    }
    if (id === "secrets") {
      throw new JulesOptionError(
        "secrets cannot be selected via --include; use --migrate-secrets",
      );
    }
    selected.add(id as JulesOptionId);
  }
  for (const raw of input.exclude ?? []) {
    const id = raw.trim();
    if (id.length === 0) continue;
    if (!KNOWN_OPTION_IDS.has(id)) {
      throw new JulesOptionError(`unknown option in --exclude: ${id}`);
    }
    selected.delete(id as JulesOptionId);
  }
  if (input.migrateSecrets) selected.add("secrets");
  else selected.delete("secrets");
  return JULES_IMPORT_OPTIONS.map((o) => o.id).filter((id) => selected.has(id));
}

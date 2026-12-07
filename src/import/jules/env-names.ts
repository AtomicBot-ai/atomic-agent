/**
 * Why an environment variable from a Jules export may not go into
 * `<stateDir>/.env`, or `null` when it may. Jules set these inside its
 * own VM; here `.env` loads into the agent's process, so a name that
 * steers the runtime, the loader or this agent's own settings is left
 * out and the report says so (by name, never by value).
 */
export function envNameRefusal(name: string): string | null {
  // The .env writer's own rule (dotenv-writer.ts): upper case only.
  if (!/^[A-Z_][A-Z0-9_]*$/.test(name)) return "not an upper-case variable name; copy it by hand";
  const upper = name.toUpperCase();
  if (RESERVED.has(upper)) return "reserved name; set it by hand if you need it";
  if (RESERVED_PREFIXES.some((p) => upper.startsWith(p))) {
    return "reserved prefix; set it by hand if you need it";
  }
  return null;
}

const RESERVED = new Set([
  "PATH",
  "HOME",
  "SHELL",
  "USER",
  "TMPDIR",
  "PWD",
  "NODE_OPTIONS",
  "NODE_PATH",
  "NODE_EXTRA_CA_CERTS",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "PYTHONPATH",
]);

const RESERVED_PREFIXES = ["ATOMIC_AGENT_", "LD_", "DYLD_", "NODE_TLS_"];

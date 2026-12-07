import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { execPath } from "node:process";
import { fileURLToPath } from "node:url";

/**
 * Where the optional tesseract.js package is looked for, and how to put
 * it there (ATO-2502). It is not a dependency of the agent and the SEA
 * binary does not carry it (`scripts/bundle-sea.ts` bundles nothing it
 * cannot see), so the OCR engine has to say plainly where it looked.
 *
 * The lookup is the one `@lydell/node-pty` and `@napi-rs/keyring` use
 * (`src/native/load-node-pty.ts`): CommonJS `require` anchored at
 *
 * - the folder of the agent binary when it runs as the single-file SEA
 *   build: `<binary folder>/node_modules/tesseract.js`;
 * - otherwise the agent's own package (an npm or source install):
 *   Node's usual lookup from the agent's files, which finds
 *   `<agent package>/node_modules/tesseract.js` first.
 *
 * `npm install --no-save --prefix "<root>" tesseract.js@7.0.0` puts the
 * package exactly there; {@link tesseractInstallCommand} prints that line.
 * `--no-save` (review round 1) keeps npm from writing the dependency
 * into the agent's own `package.json` and lockfile on an npm or source
 * install, where `<root>` is the agent's package.
 */

export const TESSERACT_PACKAGE = "tesseract.js";
/** The version measured in `docs/plans/ocr-russian-scans-benchmark.md`. */
export const TESSERACT_PACKAGE_VERSION = "7.0.0";

/** The part of a tesseract.js worker the OCR engine calls. */
export interface TesseractWorker {
  recognize(image: Buffer): Promise<{ data: { text: string; confidence?: number } }>;
  terminate(): Promise<unknown>;
}

export interface TesseractModule {
  createWorker(languages: string, oem: number, options: Record<string, unknown>): Promise<TesseractWorker>;
}

/** `undefined` when the package is not installed. */
export type TesseractLoader = () => Promise<TesseractModule | undefined>;

export interface TesseractLocation {
  /** The folder `npm install --no-save --prefix` takes; the package goes to `<root>/node_modules`. */
  root: string;
  /** True for the single-file binary. */
  sea: boolean;
}

export interface TesseractLocationDeps {
  isSea?: () => boolean;
  execPath?: string;
  /** The file the non-SEA lookup starts from. Default: this module. */
  moduleFile?: string;
}

const bootRequire = createRequire(import.meta.url);

function isRunningUnderSea(): boolean {
  try {
    const sea: typeof import("node:sea") = bootRequire("node:sea");
    return sea.isSea();
  } catch {
    return false;
  }
}

/** Where the package is looked for on this install. Reads only `package.json` presence. */
export function tesseractLocation(deps: TesseractLocationDeps = {}): TesseractLocation {
  if ((deps.isSea ?? isRunningUnderSea)()) return { root: dirname(deps.execPath ?? execPath), sea: true };
  const start = dirname(deps.moduleFile ?? fileURLToPath(import.meta.url));
  return { root: packageRoot(start) ?? start, sea: false };
}

/** The line that installs the package where {@link loadTesseract} looks. */
export function tesseractInstallCommand(location: TesseractLocation = tesseractLocation()): string {
  return `npm install --no-save --prefix "${location.root}" ${TESSERACT_PACKAGE}@${TESSERACT_PACKAGE_VERSION}`;
}

/** Node's lookup from `<root>`: `<root>/node_modules` first, then the folders above it. */
function requireFor(location: TesseractLocation): ReturnType<typeof createRequire> {
  return createRequire(join(location.root, "__atomic_tesseract_anchor__.js"));
}

/** Whether the package resolves, without loading it (doctor). */
export function isTesseractInstalled(location: TesseractLocation = tesseractLocation()): boolean {
  try {
    requireFor(location).resolve(TESSERACT_PACKAGE);
    return true;
  } catch {
    return false;
  }
}

interface TesseractExports {
  createWorker?: TesseractModule["createWorker"];
  default?: { createWorker?: TesseractModule["createWorker"] };
}

/**
 * A loader for the package where `location` says to look. Never throws;
 * `undefined` when it is not installed there. A success is kept for the
 * life of the loader; a miss is asked again, so an install takes effect
 * on the next file without a restart.
 */
export function createTesseractLoader(location: () => TesseractLocation = () => tesseractLocation()): TesseractLoader {
  let loaded: TesseractModule | undefined;
  return async () => {
    if (loaded) return loaded;
    try {
      const mod = requireFor(location())(TESSERACT_PACKAGE) as TesseractExports;
      const createWorker = mod.createWorker ?? mod.default?.createWorker;
      if (typeof createWorker !== "function") return undefined;
      loaded = { createWorker };
      return loaded;
    } catch {
      return undefined;
    }
  };
}

/** The package from where {@link tesseractLocation} looks on this install. */
export const loadTesseract: TesseractLoader = createTesseractLoader();

function packageRoot(start: string): string | undefined {
  let dir = start;
  for (;;) {
    if (existsSync(join(dir, "package.json"))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

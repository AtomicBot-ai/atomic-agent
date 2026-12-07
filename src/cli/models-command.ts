import { modelsEngineCommand, modelsStopEmbedding } from "./models-engine.js";
import { getConfig } from "../config/index.js";
import { withEngineTooOldHintFor } from "../local-llm/index.js";
import {
  readCliOption,
  runLocalModelsDevices,
  runLocalModelsList,
  runLocalModelsListEmbeddings,
  runLocalModelsPull,
  runLocalModelsPullEmbedding,
  runLocalModelsRemove,
  runLocalModelsStart,
  runLocalModelsStartEmbedding,
  runLocalModelsStatus,
  runLocalModelsStop,
  runLocalModelsUpdate,
  runLocalModelsUse,
  runLocalModelsUseDevice,
  runLocalModelsUseEmbedding,
} from "./models-handlers.js";
import {
  runLocalModelsDownloads,
  runLocalModelsPullWorker,
} from "./models-downloads.js";
import { runModelsSearch } from "./models-search-command.js";
import { runModelsCatalog } from "./models-catalog-command.js";
import { runLocalModelsCheck } from "./models-check.js";
import { runModelsRecommend, runModelsUpgrade } from "./models-recommend.js";
import { runLocalModelsPullAndRun } from "./models-pull-run.js";
import { runModelsAsk, runModelsToolcallBench } from "./models-toolcall-bench.js";
import { runModelsCouncil } from "./models-council-command.js";
import { runModelsTasks } from "./models-tasks-command.js";
import { runModelsFitTest } from "./models-fit-test-command.js";
import { runModelsRpcWorker } from "./models-rpc-worker.js";
import { runModelsShare } from "./models-share-command.js";
import { runModelsSampling } from "./models-sampling-command.js";
import { runModelsDir } from "./models-dir-command.js";

const HELP =
  [
    "atomic-agent models — manage the local-LLM runtime (llama.cpp backend + GGUF models)",
    "",
    '`start` and `update` refuse unless config.localModels.mode = "managed"; `use` switches',
    "to managed mode (see `atomic-agent config`).",
    "",
    "Subcommands:",
    "  list                          Show model catalog + disk presence (active marked with *)",
    "  pull <id> [--background]      Download a GGUF model from Hugging Face (resumes a partial;",
    "            [--mmproj] [--run]  --background keeps going after this terminal closes;",
    "                                --mmproj also fetches the vision projector;",
    "                                --draft also fetches its speculative-decoding draft",
    "                                model (implied when localModels.managed.draftModel is on);",
    "                                --run then makes it active and starts it, with the",
    "                                projector on a vision model (not with --background))",
    "  downloads [pause|resume|      List background downloads; pause one (partial kept),",
    "            cancel <id>|clear]  resume it, cancel it (partial deleted), or forget",
    "                                finished records",
    '  use <id>                      Set active model and switch mode to "managed"',
    "  recommend [--json]            What this machine has (RAM, GPU memory, free disk) and",
    "                                a fast / balanced / quality model for it",
    "  upgrade [--json] [--dry-run]  Fetch the quality model in the background when it beats",
    "                                the active one (never switches; 'use' does, when it lands)",
    "  status                        Show mode, backend version, active model, daemon/health",
    "  check [--json]                Ask localModels.url what answers there (llama.cpp, Ollama,",
    "                                still loading, not a model server); exit 1 unless llama.cpp",
    "  start                         Spawn detached llama-server daemon (writes .pid)",
    "                                --grow-context: on a GPU with its own memory, start the",
    "                                auto window at 32768 and record how far it may grow",
    "                                (for a client that grows it between turns)",
    "                                --context-at-least <n>: with --grow-context, after",
    "                                `models stop`, start the window at least this large",
    "  stop [--chat-only]            Stop daemon (SIGTERM → SIGKILL after 3s); --chat-only",
    "                                keeps the embedding model running for memory search",
    "  engine [status|check|atomic-core|llama-server]  Inspect or choose the local engine",
    "  stop-embedding                Stop the embedding model through its engine",
    "  update                        Install the supported engine and inference backend",
    "                                (stops daemon first; does not auto-restart)",
    "  remove <id>                   Delete a downloaded model (refuses if active + daemon running)",
    "  catalog [--refresh] [--json]  Models an external catalog adds (models-catalog.json in",
    "                                the state dir, or our hosted catalog; ATOMIC_AGENT_MODEL_",
    "                                CATALOG_URL overrides it), each with its fit for this",
    "                                machine; --refresh fetches the URL",
    "  share [--rotate] [--off]      Let other apps and devices use the local model through",
    "                                serve's /raw/v1 (OpenAI-compatible, its own key, off by",
    "                                default); prints the base URL and the key to paste",
    "  sampling <id> [--temperature <n> ...] [--reset]  Show or set one model's sampling",
    "                                (model default or your own; --thinking / --no-thinking",
    "                                for one mode; see models sampling --help)",
    "",
    "Fit-test subcommands:",
    "  tasks collect [--last <n>]    Write your last n tasks (default 10) as a test set;",
    "        [--out <file>] [--json] tasks that sent mail, pushed or posted are left out",
    "  fit-test --tasks <file>       Run the set on up to 3 models one at a time, score each",
    "    --models <a,b> --judge-url  reply with the judge, print score / time / peak memory.",
    "    <url> [--judge-model <id>]  Stops the local model while it runs and puts the",
    "    [--judge-key-env <NAME>]    active one back after. Tasks run in temp folders",
    "    [--timeout <s>] [--out <f>] with approvals refused.",
    "  fit-test --compare <before>   Score, time and token change per task between two",
    "    <after> [--json]            --out files of the same set (e.g. base vs base+LoRA)",
    "",
    "Cloud subcommands (no local runtime needed):",
    "  search <query>                Search configured cloud providers' models by id,",
    "                                vendor and capability (`claude vision`, `free tools`,",
    "                                `1m cache`). Flags: --provider <id> --limit <n>",
    "                                --json --refresh (pull live lists first)",
    "  toolcall-bench [--models a,b] Send fixed tool-call prompts to each model --tries times",
    "            [--tries n] [--json] (default 3) and count valid JSON, right tool, required",
    "                                args, parse failures. A model is <provider> or",
    "                                <provider>/<model> (<provider>:<model> works too);",
    "                                default the active provider",
    '  ask "<question>" --models a,b  One question, no tools, to several models at once;',
    "            [--json]            answers printed one after another",
    '  council "<question>"          Ask --models a,b (model*N = one model N times; default the',
    "    [--models a,b*2] [--judge c] active provider x3), then a judge lists Agree / Disagree /",
    "    [--chairman d|--no-chairman] Unique, members rank each other (names hidden), and a",
    "    [--no-rank] [--max-usd n]   chairman writes the final answer. The cost forecast prints",
    "    [--dry-run] [--json]        first; --dry-run stops there (also: ask --council)",
    "",
    "GPU subcommands:",
    "  devices                       List GPU devices (llama-server --list-devices); active marked with *",
    "  use-device <auto|cpu|Vulkan0> Set the managed daemon's GPU (auto-picks best discrete by default)",
    "  rpc-worker [--lan|--host <ip>] Lend this computer's memory and GPU to a model on another",
    "     [--port <n>] [--cache]     one (llama.cpp rpc-server, port 50052; loopback unless --lan,",
    "                                no password: trusted networks only). On the main computer",
    "                                list it in localModels.managed.rpcServers",
    "  dir [<folder>|--reset]        Show the models folder, or move every downloaded model to",
    "      [--json]                  <folder> (an external disk, say) and use it from then on;",
    "                                --reset moves them back to the default folder",
    "",
    "Embedding subcommands (memory-v2 phase 1B — second daemon for /embedding):",
    "  list-embeddings               Show embedding catalog + disk presence + daemon health",
    "  pull-embedding <id>           Download an embedding GGUF (--background as for pull)",
    "  use-embedding <id>|--disable  Enable + select an embedding model (or turn off)",
    "  start-embedding               Start the embedding daemon alone, beside a running chat one",
    "                                Note: 'start' brings both chat and embedding up;",
    "                                if the embedding daemon fails the chat one stays up.",
    "",
    "Examples:",
    "  atomic-agent models list",
    "  atomic-agent models search claude vision",
    "  atomic-agent models pull qwen-3.5-4b",
    "  atomic-agent models pull --background qwen-3.5-35b",
    "  atomic-agent models pull --run qwen-3.5-4b",
    "  atomic-agent models downloads",
    "  atomic-agent models recommend",
    "  atomic-agent models upgrade",
    "  atomic-agent models use qwen-3.5-4b",
    "  atomic-agent models pull-embedding nomic-embed-text-v1.5",
    "  atomic-agent models use-embedding nomic-embed-text-v1.5",
    "  atomic-agent models update",
    "  atomic-agent models start [--interactive] [--context-size <tokens>]",
    "  atomic-agent models status",
    "  atomic-agent models check",
  ].join("\n") + "\n";

/**
 * `models start` window flags: `--grow-context`, and
 * `--context-at-least <n>` (a positive integer; anything else is ignored).
 */
export function parseStartContextFlags(
  args: readonly string[],
): { growContext?: true; contextAtLeast?: number } {
  const raw = readCliOption([...args], "--context-at-least");
  const n = raw === undefined ? NaN : Number(raw);
  return {
    ...(args.includes("--grow-context") ? { growContext: true as const } : {}),
    ...(Number.isInteger(n) && n > 0 ? { contextAtLeast: n } : {}),
  };
}

export async function modelsCommand(args: string[]): Promise<number> {
  getConfig();
  const sub = args[0];
  if (!sub || sub === "-h" || sub === "--help") {
    process.stdout.write(HELP);
    return 0;
  }
  // ATO-4601: the engine log counts for a failed start only if written from here on.
  const startedAt = Date.now();
  const cancel = new AbortController();
  const cancelCore = () => cancel.abort();
  const handlesCancellation = getConfig().localModels.managed.engine === "atomic-core" && ["start", "start-embedding", "update"].includes(sub);
  if (handlesCancellation) { process.on("SIGINT", cancelCore); process.on("SIGTERM", cancelCore); }
  try {
    switch (sub) {
      case "engine":
        return await modelsEngineCommand(args.slice(1));
      case "stop-embedding":
        return await modelsStopEmbedding();
      case "search":
        return await runModelsSearch(args.slice(1));
      case "toolcall-bench":
        return await runModelsToolcallBench(args.slice(1));
      case "ask":
        if (args.includes("--council")) return await runModelsCouncil(args.slice(1));
        return await runModelsAsk(args.slice(1));
      case "council":
        return await runModelsCouncil(args.slice(1));
      case "tasks":
        return await runModelsTasks(args.slice(1));
      case "fit-test":
        return await runModelsFitTest(args.slice(1));
      case "share":
        return await runModelsShare(args.slice(1));
      case "sampling":
        return await runModelsSampling(args.slice(1));
      case "dir":
        return await runModelsDir(args.slice(1));
      case "list":
        return runLocalModelsList();
      case "catalog":
        return await runModelsCatalog(args.slice(1));
      case "pull":
        if (args.includes("--run")) return await runLocalModelsPullAndRun(args.slice(1));
        return runLocalModelsPull(args.slice(1));
      case "pull-worker":
        return runLocalModelsPullWorker(args.slice(1));
      case "downloads":
        return runLocalModelsDownloads(args.slice(1));
      case "use":
        return runLocalModelsUse(args[1]);
      case "recommend":
        return await runModelsRecommend(args.slice(1));
      case "upgrade":
        return await runModelsUpgrade(args.slice(1));
      case "status":
        return runLocalModelsStatus();
      case "check":
        return await runLocalModelsCheck(args.slice(1));
      case "start": {
        // `--context-size N`: this start only, not written to the config —
        // the desktop's restart after the model ran out of memory (ATO-334).
        const contextSize = readContextSizeFlag(args);
        if (contextSize === "invalid") {
          process.stderr.write("--context-size needs a whole number of tokens above 0\n");
          return 2;
        }
        return await runLocalModelsStart({
          interactive: args.includes("--interactive"),
          signal: cancel.signal,
          ...parseStartContextFlags(args),
          ...(contextSize !== null ? { contextSize } : {}),
        });
      }
      case "stop":
        return runLocalModelsStop({ chatOnly: args.includes("--chat-only") });
      case "update":
        return await runLocalModelsUpdate(cancel.signal);
      case "remove":
        return runLocalModelsRemove(args[1]);
      case "devices":
        return runLocalModelsDevices();
      case "use-device":
        return runLocalModelsUseDevice(args[1]);
      case "rpc-worker":
        return await runModelsRpcWorker(args.slice(1));
      case "list-embeddings":
        return runLocalModelsListEmbeddings();
      case "pull-embedding":
        return runLocalModelsPullEmbedding(args.slice(1));
      case "use-embedding":
        return runLocalModelsUseEmbedding(args[1]);
      case "start-embedding":
        return await runLocalModelsStartEmbedding(cancel.signal);
      default:
        process.stderr.write(`unknown subcommand: ${sub}\n`);
        process.stderr.write(HELP);
        return 1;
    }
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    // ATO-4601: a model newer than the engine is said in words (Core's answer may not say it).
    const modelId = getConfig().localModels.managed.modelId;
    const message = sub === "start" && modelId
      ? withEngineTooOldHintFor(raw, getConfig().paths.localModelsDataDir, { modelId, startedAt })
      : raw;
    process.stderr.write(`models ${sub} failed: ${message}\n`);
    return 1;
  } finally {
    if (handlesCancellation) { process.off("SIGINT", cancelCore); process.off("SIGTERM", cancelCore); }
  }
}

/**
 * The `--context-size <tokens>` of `models start`: `null` when absent,
 * `"invalid"` when it is not a whole number above 0.
 */
export function readContextSizeFlag(args: readonly string[]): number | null | "invalid" {
  const at = args.indexOf("--context-size");
  if (at === -1) return null;
  const raw = args[at + 1]?.trim() ?? "";
  if (!/^[1-9]\d*$/.test(raw)) return "invalid";
  const value = Number(raw);
  return Number.isSafeInteger(value) ? value : "invalid";
}

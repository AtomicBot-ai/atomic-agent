import { getConfig } from "../config/index.js";
import {
  assembleDossier,
  dossierParts,
  readJson,
  requireEvidence as check,
  shape,
} from "../tools/fusion/review-contract.js";
import type { Plan, Review } from "../tools/fusion/review-contract.js";
import { ReviewStore } from "../tools/fusion/review-store.js";
import { runReview } from "../tools/fusion/review-phases.js";
import { strata } from "../tools/fusion/review-local.js";

async function input() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    check(size <= 16 * 1024 * 1024, "input too large");
    chunks.push(Buffer.from(chunk));
  }
  const { value } = readJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  shape(value, ["plan", "data", "archive", "documents"]);
  if (value.documents !== undefined) {
    check(!Object.hasOwn(value, "data") && !Object.hasOwn(value, "archive"), "ambiguous dossier");
    return { ...assembleDossier(value.plan as Plan, value.documents), archive: undefined };
  }
  check(typeof value.data === "string", "UTF-8 dossier required");
  if (value.archive !== undefined) shape(value.archive, ["review", "response"]);
  return value as { plan: Plan; data: string; archive?: { review: Review; response: string } };
}

export async function evidenceCommand(args: string[]) {
  const [op, id, key, extra] = args;
  const store = new ReviewStore(getConfig().paths.stateDir, process.cwd());
  const emit = (result: unknown, code = 0) => {
    process.stdout.write(JSON.stringify(result) + "\n");
    return code;
  };
  try {
    check(!extra, "unexpected arguments");
    if (op === "prepare" && !id) {
      const { plan, data, archive } = await input();
      const run = store.create(plan, data, archive);
      return emit({ id: run, state: store.view(run).state });
    }
    if (op === "list" && !id) return emit(store.list());
    if (id) {
      if (op === "parts" && key && /^[1-9]\d*$/.test(key)) {
        check(store.view(id).state !== "revoked", "revoked");
        return emit(dossierParts(store.snapshot(id), Number(key)));
      }
      if (op === "show" && !key) return emit(store.view(id));
      if (op === "revoke" && !key) {
        store.revoke(id);
        return emit({ id, state: "revoked" });
      }
      if (op === "ack" && key) return emit({ id, first: store.acknowledge(id, key) });
      if (op === "interrupt" && key) {
        store.interrupt(id, key);
        return emit({ id, state: store.view(id).state });
      }
      if (op === "rearm-verified" && key) {
        store.rearm(id, key);
        return emit({ id, state: store.view(id).state });
      }
      if (op === "run" && key === "--local") {
        check(!store.snapshot(id).plan.reviewers, "explicit reviewer bindings require Fusion");
        const controller = new AbortController();
        const abort = () => controller.abort();
        process.once("SIGINT", abort);
        try {
          const result = await runReview(store, id, strata(store.snapshot(id).plan), controller.signal);
          return emit(result, result.state === "accepted" ? 0 : 2);
        } finally {
          process.removeListener("SIGINT", abort);
        }
      }
    }
    return emit(
      {
        usage:
          "advisor evidence prepare < request.json | list | show ID | parts ID MAX_BYTES | run ID --local | revoke ID | ack ID EVENT | interrupt ID ATTEMPT | rearm-verified ID ATTEMPT",
      },
      1,
    );
  } catch (e) {
    return emit(
      {
        error:
          e instanceof Error && e.message.startsWith("Evidence: ")
            ? e.message
            : "Evidence operation failed. Verify the input, profile and local service.",
      },
      1,
    );
  }
}

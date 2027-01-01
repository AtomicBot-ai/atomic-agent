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

import { importReceipts } from "../tools/fusion/review-trace.js";
async function stdinJson() {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of process.stdin) {
    size += chunk.length;
    check(size <= 16 * 1024 * 1024, "input too large");
    chunks.push(Buffer.from(chunk));
  }
  const { value } = readJson(new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)));
  return value;
}
async function input() {
  const value = await stdinJson();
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
  async function runLocal(run: string, channel: ReturnType<typeof strata>) {
    const controller = new AbortController();
    const abort = () => controller.abort();
    process.once("SIGINT", abort);
    try {
      const result = await runReview(store, run, channel, controller.signal);
      const view = store.view(run);
      return emit(
        { ...result, trace: view.trace, worker: view.reports.Worker?.response, delivery: view.delivery },
        result.state === "accepted" ? 0 : 2,
      );
    } finally {
      process.removeListener("SIGINT", abort);
    }
  }
  try {
    check(!extra, "unexpected arguments");
    if (op === "meter" && id && !key) {
      const imported = store.meter(id, importReceipts(await stdinJson()));
      return emit({ id, imported, usage: store.view(id).usage.total });
    }
    if (op === "submit" && id === "--local" && !key) {
      const { plan, data, archive } = await input();
      check(!archive && !plan.reviewers, "local runtime only");
      const channel = strata(plan);
      const run = store.create(plan, data);
      return await runLocal(run, channel);
    }
    if (op === "prepare" && !id) {
      const { plan, data, archive } = await input();
      const run = store.create(plan, data, archive);
      return emit({ id: run, state: store.view(run).state });
    }
    if (op === "costs" && !id) return emit(store.statistics());
    if (op === "list" && !id) return emit(store.list());
    if (id) {
      if (op === "parts" && key && /^[1-9]\d*$/.test(key)) {
        check(store.view(id).state !== "revoked", "revoked");
        return emit(dossierParts(store.snapshot(id), Number(key)));
      }
      if (op === "fail-tests" && !key) {
        const sha256 = store.failTests(id, await stdinJson());
        return emit({ id, sha256, state: store.view(id).state });
      }
      if (op === "attest" && !key) return emit({ id, sha256: store.attest(id, await stdinJson()) });
      if (op === "export" && !key) return emit(store.exportPython(id));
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
        return await runLocal(id, strata(store.snapshot(id).plan));
      }
    }
    return emit(
      {
        usage:
          "advisor evidence submit --local < request.json | meter ID < receipts.json | prepare < request.json | costs | list | show ID | attest ID < tests.json | fail-tests ID < tests.json | export ID | parts ID MAX_BYTES | run ID --local | revoke ID | ack ID EVENT | interrupt ID ATTEMPT | rearm-verified ID ATTEMPT",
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

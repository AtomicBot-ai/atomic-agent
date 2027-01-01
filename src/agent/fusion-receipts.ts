import type { CompressedToolResult } from "../compressor/result-compressor.js";

const statusAsked = /\b(?:deleg\w*|incarich\w*|tasks?)\s+(?:incomplet\w*|non (?:conclus\w*|complet\w*)|status)|\b(?:incomplete|unfinished)\s+(?:delegations?|tasks?)|stato (?:delle )?deleghe\b/i;
const explicit = /\b(?:nessuna delega incompleta|tutt[ei] (?:e \w+ )?(?:le )?deleghe (?:sono )?(?:state )?(?:in)?complete|all delegations (?:are )?(?:in)?complete|no incomplete delegations)\b/i;
const declaration = /(?:^|[\s:])(?:plan|build|review|explore|utility)\s+(?:in)?complet[ao]\b/i;
const onlyData = /\b(?:json|yaml|xml|csv only|solo csv|solo codice|only code|exactly|esattamente|verbatim)\b/i;

// Per-turn projection. Never retain the worker answer, its prompt or the
// evidence object. Each fan-out has its own identity, even with reused ids.
export class FusionReceipts {
  private calls = 0;
  private shown: string[] = [];
  private due = false;
  private readonly italian: boolean;
  private readonly requested: boolean;
  private readonly literal: boolean;

  constructor(request = "") {
    this.italian = /\b(?:deleghe|delega|incarichi|lavoro|verifica|collaudo|rispondi|calcola|usa)\b/i.test(request);
    this.requested = statusAsked.test(request);
    this.literal = onlyData.test(request);
  }

  observe(result: Pick<CompressedToolResult, "tool" | "details" | "status">): void {
    if (result.tool !== "fusion.delegate") return;
    const d = result.details;
    if (!d || d.reason === "DIRECT_ONLY" || d.evidencePlanId !== undefined) return;
    const rows: unknown = d.tasks;
    const it = this.italian;
    let summary: string;
    if (!Array.isArray(rows) || !rows.length) {
      if (d.reason !== "fan-out-denied" && !this.requested) return;
      summary = d.reason === "fan-out-denied"
        ? (it ? "autorizzazione negata" : "approval denied")
        : (it ? "esito non verificabile" : "outcome unverified");
    } else {
      const ids = new Set<string>();
      const open: string[] = [];
      let ok = 0;
      let conflict = false;
      for (const [i, row] of rows.entries()) {
        const id = typeof row?.id === "string" ? row.id : "";
        if (!id || ids.has(id)) conflict = true;
        ids.add(id);
        const j = row?.judge;
        const passed = j === undefined || (j?.green === true && (j.decision === undefined || j.decision === "PASS"));
        if (row?.status === "ok" && passed && id) ok++;
        else if (open.length < 8) open.push(/^[a-z0-9_-]{1,48}$/i.test(id) ? id : "#" + (i + 1));
      }
      const all = ok === rows.length;
      const valid = all ? d.outcome === "all_ok" && result.status === "ok"
        : d.outcome === "partial" || d.outcome === "all_failed";
      summary = conflict || !valid ? (it ? "ricevute incoerenti, verifica necessaria" : "conflicting receipts, check required")
        : ok + "/" + rows.length + (it ? " incarichi conclusi" : " tasks completed")
          + (open.length ? (it ? ", da verificare " : ", unresolved ") + open.join(", ") + (rows.length - ok > open.length ? " …" : "") : "");
    }
    this.calls++;
    if (this.shown.length === 4) this.shown.shift();
    this.shown.push(summary);
    this.due = this.requested && !this.literal;
  }

  takeNotice(): string | undefined {
    if (!this.due) return;
    this.due = false;
    return "Report measurements separately from worker completion. The runtime supplies the final task status from receipts. Latest fan-out: " +
      this.shown[this.shown.length - 1];
  }

  reconcile(text: string): string {
    if (!this.calls || this.literal || /^\s*(?:[\[{]|<\?xml)/.test(text)) return text;
    // Never edit a quoted passage, a code span or a fenced block. Replace
    // only a narrow standalone declaration. Mixed content keeps its source.
    let matched = false;
    const parts = text.split(/(\x60{3}[\s\S]*?\x60{3}|~~~[\s\S]*?~~~|\x60[^\x60\n]*\x60)/g);
    const body = parts.map((part, i) => {
      if (i % 2) return part;
      return part.split("\n").map(line => {
        if (/^\s*(?:>|["'«]| {4})/.test(line)) return line;
        if (!explicit.test(line) && !declaration.test(line)) return line;
        matched = true;
        const clean = line.replace(/\*\*/g, "").trim();
        const cut = line.match(/^((?:[^.!?\n]|\.(?!\s)){1,300}?)(?:\*\*)?[.!?](?:\*\*)?\s+(.+)$/);
        if (cut) {
          const first = cut[1]!.replace(/\*\*/g, "").trim();
          if (explicit.exec(first)?.[0].length === first.length ||
              /^(?:come richiesto per il collaudo:\s*)?(?:(?:plan|build|review|explore|utility)\s+(?:in)?complet[ao][,; ]*)+$/i.test(first)) {
            return cut[2]!;
          }
        }
        if (explicit.test(clean) && explicit.exec(clean)?.[0].length === clean.replace(/[.!]$/, "").length) return "";
        if (/^(?:come richiesto per il collaudo:\s*)?(?:(?:plan|build|review|explore|utility)\s+(?:in)?complet[ao][.,; ]*)+$/i.test(clean)) return "";
        return line;
      }).join("\n");
    }).join("");
    if ((!matched && !this.requested) || parts.some((s, i) => i % 2 === 0 && /(?:\x60\x60\x60|~~~)/.test(s))) return text;
    const label = this.italian ? "Stato verificato delle deleghe" : "Recorded delegation status";
    const tail = this.calls > this.shown.length ? (this.italian ? " (ultime 4 chiamate)" : " (last 4 calls)") : "";
    const status = label + tail + " — " + this.shown.join(" · ") + ".";
    return body.trimEnd() ? body.trimEnd() + "\n\n" + status : status;
  }
}

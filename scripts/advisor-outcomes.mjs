// Build-time projection for the two pinned Windows assets. The runtime keeps
// the original execution status. Labels come from Atomic, never from tool args.
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const seeds = {
  "renderer.js": "b4bb0f577bd0b4c59e0b12fbdb2539459ebdbc6227e6bc60101ef68ef0d113e8",
  "turn-summary.js": "505e688c16ef228bf7be4ba1bf99c6e18187b5865dfc2294ef5a0dadcb9cae7e",
};

function once(source, match, replacement) {
  if (source.split(match).length !== 2) throw Error("Unexpected desktop layout");
  return source.replace(match, () => replacement);
}

export function fusionDisposition(card) {
  if (!card || card.name !== "fusion.delegate" || card.ok === null || card.forced || card.outcome === "notrun") return "";
  const summary = String(card.out || "");
  if (card.outcome === "denied" || (card.ok === false && summary.startsWith("[Fusion/DENIED] "))) return "deny";
  if (card.ok === false && (summary.startsWith("[Fusion/VETO] ") ||
    summary === "Direct answer requested. Do not retry delegation.")) return "veto";
  if (summary.startsWith("[Fusion/REVIEW] ")) return "review";
  return "";
}

export function fusionLabel(state) {
  return state === "deny" ? "Autorizzazione negata" :
    state === "veto" ? "Risposta diretta · delega esclusa" :
    state === "review" ? "Verifica sospesa" : "";
}

export function fusionFold(fold, items) {
  const special = fold.rows.map(i => fusionDisposition(items[i])).filter(Boolean);
  if (!special.length) return fold;
  const labels = [...new Set(special)].map(s => {
    const n = special.filter(x => x === s).length;
    return fusionLabel(s) + (n > 1 ? " × " + n : "");
  });
  const other = fold.tools - special.length;
  if (other > 0) labels.unshift(other === 1 ? "1 altro strumento" : other + " altri strumenti");
  return { ...fold, fusionLabel: labels.join(" · ") };
}

export function project(name, data) {
  if (createHash("sha256").update(data).digest("hex") !== seeds[name]) throw Error("Unexpected desktop seed");
  let s = data.toString("utf8");
  if (name === "turn-summary.js") {
    return once(s, "function turnSumLabel(f) {", "function turnSumLabel(f) {\n  if (f.fusionLabel) return f.fusionLabel;");
  }
  s = once(s, "function toolState(m) {",
    [fusionDisposition, fusionLabel, fusionFold].map(String).join("\n") +
    "\nfunction toolState(m) {\n  const disposition = fusionDisposition(m);\n  if (disposition) return disposition;");
  s = once(s, "function toolStatus(state) {", [
    "function toolStatus(state) {",
    "  if (state === 'veto' || state === 'review') return '<span class=\"tl-st held\" title=\"' + fusionLabel(state) + '\">' + ic(state === 'veto' ? 'slash' : 'info') + '</span>';",
  ].join("\n"));
  s = once(s, "st === 'held' ? toolHeldLine(m)", "fusionLabel(fusionDisposition(m)) || (st === 'held' ? toolHeldLine(m)");
  s = once(s, "toolAwaitsApproval(m) ? 'wait' : st)) + '</span>'", "toolAwaitsApproval(m) ? 'wait' : st))) + '</span>'");
  s = once(s, "html += turnSumHTML(fold, open,", "html += turnSumHTML(fusionFold(fold, items), open,");
  s = once(s, "states.includes('deny') ? 'deny' : states.includes", "states.includes('deny') ? 'deny' : states.includes('review') ? 'review' : states.includes('veto') ? 'veto' : states.includes");
  return s;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  process.stdout.write(project(process.argv[2], readFileSync(0)));

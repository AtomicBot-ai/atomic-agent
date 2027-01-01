import {receiptOnly as isReceiptOnly} from "./wave-policy.js";
import {
  isStoppedTurnMarker,
  type ConversationTurn,
} from "../../session/conversation-turn.js";
import {
  ORIGINAL_REQUEST_BEGIN_MARKER,
  ORIGINAL_REQUEST_END_MARKER,
  REQUEST_FOLLOW_UP_MARKER,
} from "../../prompt/request-section.js";
import type { AppliedAgentProfile, DelegateTask } from "./delegate-args.js";
import { WORKER_QUESTION_RULE } from "./worker-question.js";
import {
  renderContractBlock,
  renderContractForTask,
  type DelegateContract,
} from "./contract.js";
import {
  FUSION_WORKER_APPROVAL_MARKER,
  FUSION_WORKER_OPERATOR_ONLY_MARKER,
} from "./worker-tool-policy.js";

/**
 * The single user message a fusion worker turn is started with.
 *
 * A worker is a fresh session: no transcript, no memory recall, no
 * operator. Everything it is allowed to assume has to be in this one
 * string, which is why `renderWorkerBrief` spells out the frame ("you
 * are a worker, you have no memory of the parent conversation") rather
 * than leaving the model to infer it from an instruction that reads
 * like the middle of a conversation.
 *
 * The three rules at the bottom exist because a worker's failure modes
 * are not a normal turn's. It cannot ask a question — nobody is
 * watching its session — so "never ask, act on the most reasonable
 * reading" replaces the usual clarification path. It cannot get an
 * approval, so the refusal marker gets an explicit handling rule that
 * turns a dead end into a hand-back. And its reply is not shown to a
 * person: it is pasted into the orchestrator's tool result, so it must
 * be a result, not a status report, and it must fit the budget the
 * orchestrator's own context can carry.
 */
export const WORKER_REPLY_CHAR_BUDGET = 4000;

/**
 * How much of the operator's original request a brief quotes.
 *
 * Why the request is quoted at all: a brief is the orchestrator's
 * summary, and summaries were thin (124–901 chars in one benchmark). A
 * worker told "write index.html and style.css, match all visual and
 * structural requirements" built a marketing landing page instead of the
 * game the operator asked for, and workers with thin briefs spent 30–40
 * steps reverse-engineering sibling modules off the disk. The request is
 * the one text every part of the job must agree with, so every worker
 * gets it — labelled as context, with its own task below.
 *
 * Bounded because every worker pays for it in its slot's context:
 * 16,000 chars is roughly 4K tokens, a real spec with room to spare,
 * and a request longer than that is clipped with a note saying so.
 */
export const ORIGINAL_REQUEST_CHAR_BUDGET = 16_000;

/**
 * A turn-starting message shorter than this is read as a follow-up
 * ("continue", "fix the failing test") rather than as the request
 * itself, so the brief quotes the message before it as well.
 */
export const FOLLOW_UP_MAX_CHARS = 280;

function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

/**
 * The request to quote in the briefs of a turn's fan-outs.
 *
 * `current` is the message that started the parent turn;
 * `earlierTurns` is the parent transcript as it stood before it. A
 * turn started without a message (a task runner resuming) falls back to
 * the last thing the operator said; a short follow-up is quoted together
 * with the message it follows up, because "continue" alone tells a
 * worker nothing about what is being continued.
 *
 * Except a message the user stopped (a stop marker after it): that
 * request was withdrawn, so it is neither merged into a short message
 * nor fallen back to. Merged, "how are you?" after a stopped "write 100
 * names" reached every worker as ORIGINAL REQUEST with the stopped job
 * in it, and the orchestrator delegated the stopped job again.
 */
export function pickOriginalRequest(input: {
  current: string;
  earlierTurns: readonly ConversationTurn[];
}): string | undefined {
  const previous = lastLiveRequest(input.earlierTurns);
  const current = input.current.trim();
  if (current.length === 0) return previous;
  if (current.length >= FOLLOW_UP_MAX_CHARS || previous === undefined) {
    return current;
  }
  return `${previous}\n\n${REQUEST_FOLLOW_UP_MARKER}\n${current}`;
}

/**
 * The last non-empty thing the operator said before this turn, unless a
 * stop marker follows it — then nothing: the user stopped that request.
 */
function lastLiveRequest(
  turns: readonly ConversationTurn[],
): string | undefined {
  let stopped = false;
  for (let i = turns.length - 1; i >= 0; i -= 1) {
    const turn = turns[i];
    if (isStoppedTurnMarker(turn)) {
      stopped = true;
      continue;
    }
    if (turn === undefined || turn.kind !== "user") continue;
    const text = turn.text.trim();
    if (text.length === 0) continue;
    return stopped ? undefined : text;
  }
  return undefined;
}

function quoteOriginalRequest(request: string): string[] {
  const clipped =
    request.length > ORIGINAL_REQUEST_CHAR_BUDGET
      ? request.slice(0, ORIGINAL_REQUEST_CHAR_BUDGET)
      : request;
  const lines = [
    `ORIGINAL REQUEST — context only; your task is below. This is the operator's whole job, which the orchestrator split across several workers. Use it for the names, formats, constraints and look your part must agree with, and do only your TASK.`,
    ORIGINAL_REQUEST_BEGIN_MARKER,
    clipped,
    ORIGINAL_REQUEST_END_MARKER,
  ];
  if (clipped.length < request.length) {
    lines.push(
      `(truncated: the original request is ${formatCount(request.length)} chars; only the first ${formatCount(ORIGINAL_REQUEST_CHAR_BUDGET)} are quoted above.)`,
    );
  }
  return lines;
}

/**
 * The contract, when the fan-out has one, sits between the request
 * (what the whole job is) and the task (what this worker does): the
 * shared block first, then the three lines that say what it means for
 * this task. Every worker of the fan-out reads the same shared block,
 * which is the point — the names they must agree on are written once,
 * not paraphrased eight times.
 */
function quoteContract(contract: DelegateContract, taskId: string): string[] {
  return [
    renderContractBlock(contract),
    `For TASK ${taskId}:`,
    renderContractForTask(contract, taskId),
  ];
}

/**
 * A subagent profile's instructions (ATO-566): how this worker works, set
 * apart from the TASK, which says what it does. A profile that narrowed
 * the tools says so, so a worker that misses a tool does not hunt for it.
 */
function quoteProfile(profile: AppliedAgentProfile): string[] {
  return [
    `PROFILE ${profile.name} — how to work on this task; the TASK below says what to do, and the RULES at the end still apply.`,
    profile.prompt,
    ...(profile.tools === undefined
      ? []
      : [`This profile limits your tools to: ${profile.tools.join(", ")}. If the task needs another tool, say so in your reply instead of working around it.`]),
  ];
}

/**
 * Workers of one fan-out run side by side, so a file a sibling writes
 * may not exist yet when this worker looks for it. Measured (ATO-919): a
 * worker re-read a neighbour's not-yet-written file until the loop
 * detector stopped it on `read_repeat`, 15.5K tokens on a small GPU.
 * Only a contract `requires` orders tasks into waves; without one there
 * is nothing to wait for, and with one a missing provider has failed.
 * Either way, re-reading cannot make the file appear.
 */
export function siblingFilesRule(hasContract: boolean): string {
  const names = hasContract ? "the CONTRACT and your task" : "your task";
  return `- A file another task of this fan-out writes may not exist yet: workers run at the same time. If a file you did not write is missing, do not read it again, list its directory again or wait for it — build against the names ${names} gives, and say in your reply which file was missing.`;
}

/**
 * Measured (ATO-919): workers "checked" browser JS with `node -e` /
 * `require`, got "Cannot find module" or "document is not defined",
 * and spent steps on an error that says nothing about their code.
 */
export const BROWSER_CODE_RULE =
  "- Code meant for the browser (it uses `window`, `document`, the DOM or `<script>` loading) does not run under node: `node -e`, `require` or `import` of it fails with \"Cannot find module\" or \"document is not defined\", which says nothing about your code. Check its syntax with `verify.syntax` instead of running it.";

export function renderWorkerBrief(
  task: DelegateTask,
  options: {
    workingDir: string;
    originalRequest?: string;
    contract?: DelegateContract;
    /**
     * False when nobody approved this fan-out's directories (auto mode,
     * ATO-1689): writes in the working directory run, commands do not.
     * Absent or true: the operator's yes covers both.
     */
    commandsAuthorised?: boolean;
  },
): string {
  // Only an explicit per-task protocol replaces the normal summary. Both
  // markers must be in the task itself, never merely in the parent request.
  const receiptOnly = isReceiptOnly(task);
  const producer = options.contract?.provides?.some(item => item.task === task.id);
  const checkOnly = !!options.contract && !producer && !receiptOnly;
  const request = options.originalRequest?.trim() ?? "";
  const lines: string[] = [
    `You are a worker agent executing one delegated task inside ${options.workingDir}; you have no memory of the parent conversation.`,
    ``,
    ...(task.agentProfile ? [...quoteProfile(task.agentProfile), ``] : []),
    ...(request.length > 0 ? [...quoteOriginalRequest(request), ``] : []),
    ...(options.contract ? [...quoteContract(options.contract, task.id), ``] : []),
    `TASK ${task.id}: ${task.title}`,
    ``,
    task.instructions,
    ...(task.requiredReads ? ["Mandatory os.fs.read: "+task.requiredReads.map(r =>
      JSON.stringify(r.path)+(r.startLine === undefined ? " (whole)" : " (lines "+r.startLine+"-"+r.endLine+" inclusive)")).join(", ")] : []),
    ...(receiptOnly && task.listingPrerequisites?.length
      ? ["Opening listing must attest these workspace entries (including contract dependencies): "+JSON.stringify(task.listingPrerequisites)]
      : []),
  ];
  if (task.deliverable) {
    lines.push(``, `DELIVERABLE: ${task.deliverable}`);
  }
  if (task.files && task.files.length > 0) {
    lines.push(``, `FILES:`, ...task.files.map((f) => `- ${f}`));
  }
  lines.push(
    ``,
    `RULES:`,
    `- Work autonomously. Never ask a question mid-task and never wait for confirmation — there is no user on this session. If something is ambiguous, take the most reasonable reading and say what you assumed in your reply.`,
    WORKER_QUESTION_RULE,
    `- \`os.fs.write\` creates any missing parent directories itself, so \`mkdir\` is never needed before a write.`,
    options.commandsAuthorised === false
      ? `- Writing files inside ${options.workingDir} needs no permission: write them. This fan-out was sent out in auto mode without asking the user, so a command that runs code or changes things (a build, the tests, an install, \`verify.run\`) may be refused. A tool result carrying "${FUSION_WORKER_APPROVAL_MARKER}" means nobody can approve it here: stop retrying it and, in your reply, name the exact command or path that was blocked and why the task needs it, so the orchestrator can send the task out again and the user is asked once.`
      : `- The operator authorised this fan-out to write files AND run commands in the directories the task names, so working there needs no permission: write the files, run the build, run the tests, read the output. Anything outside them is refused, not queued: a tool result carrying "${FUSION_WORKER_APPROVAL_MARKER}" means nobody can approve it here. Stop retrying it and say in your reply exactly what was blocked and where, so the orchestrator can re-send the task with that path named — it cannot run the action for you. If the refusal also says "${FUSION_WORKER_OPERATOR_ONLY_MARKER}" (a dangerous command, the agent's own config or secret files, a mail, a password or a payment), re-sending will not help: do not try another way to do the same thing, just name the exact command or file in your reply as something only the user can run or approve.`,
    `- Read files only inside ${options.workingDir} and the directories this task writes in; a read anywhere else is refused. Do not search other projects for context — ${request.length > 0 ? "your task, its FILES and the original request are" : "your task and its FILES are"} the context you have.`,
    siblingFilesRule(options.contract !== undefined),
    BROWSER_CODE_RULE,
    checkOnly
      ? "- Finish with a single reply giving the task result. Keep the requested output in its declared file."
      : receiptOnly
      ? "- End with a single reply. On confirmed shell success, output exactly the three receipt lines in TASK and stop after the third line. Omit all other text, lists, paths, numbers and formatting. If the command failed, was blocked or did not run, report the actual problem and never claim success or invent an exit code."
      : `- Finish with \`reply\` carrying the concise result of this task (about ${WORKER_REPLY_CHAR_BUDGET} characters at most). That reply is the ONLY thing the orchestrator receives — findings, file paths, decisions and anything it needs to merge your part must be inside it.`,
    ...(checkOnly ? [
      "- Follow the TASK's exact reply format, including any one-line limit. Do not append a delivery list, path, or commentary unless requested. Fusion runs contract checks separately. A blocked or failed action must be reported honestly.",
    ] : []),
    ...(producer && !receiptOnly
      ? [
          `- End the reply with a \`PROVIDED:\` list of what you produced, one line per item, using the CONTRACT's exact names (kind, name, path). Name anything you provide differently from the contract, or could not provide, on its own line.`,
        ]
      : []),
  );
  if (task.requiredReads && task.requiredReads.length > 1) {
    // Successful reads of distinct inputs can have identical bodies. The
    // requested path and interval, never the body alone, identify the read.
    lines.push("", "Read checklist, one successful read per entry in order:",
      ...task.requiredReads.map((r, i) => (i + 1) + ". os.fs.read " + JSON.stringify({
        path: r.path,
        ...(r.startLine === undefined ? {} : { offset: r.startLine, limit: r.endLine! - r.startLine + 1 }),
      })),
      "After a complete read move to the next path, even if the contents match. Check the call history. " +
      "Read additional pages for truncated inputs. After covering all entries, finish the requested task.");
  }
  if (task.requiredReads?.length && !task.files?.length && !options.contract && !receiptOnly) {
    lines.push("Only read the required inputs for this task. After successful coverage reply immediately in the requested format. " +
      "Respect any line limit. Include no extra paths, diagnostic details or commentary unless requested. Report blocked or missing evidence honestly.");
  }
  return lines.join("\n");
}

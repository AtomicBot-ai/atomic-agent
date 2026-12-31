import { OS_FS_READ_CONTRACT } from "../tools/os/fs/fs-read-contract.js";
import { OS_FS_LIST_CONTRACT } from "../tools/os/fs/fs-list-contract.js";
import { OS_FS_GLOB_CONTRACT } from "../tools/os/fs/fs-glob-contract.js";
import { OS_FS_GREP_CONTRACT } from "../tools/os/fs/fs-grep-contract.js";
import { OS_FS_DIFF_CONTRACT } from "../tools/os/fs/fs-diff-contract.js";
import { OS_FS_WATCH_CONTRACT } from "../tools/os/fs/fs-watch-contract.js";
import { OS_FS_WRITE_CONTRACT } from "../tools/os/fs/fs-write-contract.js";
import { OS_FS_EDIT_CONTRACT } from "../tools/os/fs/fs-edit-contract.js";
import { OS_FS_PATCH_CONTRACT } from "../tools/os/fs/fs-patch-contract.js";
import { OS_FS_TRASH_CONTRACT } from "../tools/os/fs/fs-trash-contract.js";
import { OS_FS_RESTORE_CONTRACT } from "../tools/os/fs/fs-restore-contract.js";
import { OS_FS_MOVE_CONTRACT } from "../tools/os/fs/fs-move-contract.js";
import { OS_FS_WRITE_PPTX_CONTRACT } from "../tools/os/pptx/pptx-contract.js";
import { OS_FS_DOCX_CONTRACT, OS_FS_XLSX_CONTRACT } from "../tools/os/office/office-contracts.js";
import { OS_FS_LOCATE_PROJECT_CONTRACT } from "../tools/os/fs/fs-locate-project-contract.js";
/**
 * Per-tool JSON Schemas for the cloud `native_tools` transport.
 *
 * The runtime keeps the canonical, human-readable `argsSchema` text on
 * each `ToolDescriptor` (rendered into the stable prefix and read by
 * the LLM). This module ships a parallel map of structured JSON
 * Schemas consumed by `descriptorsToOpenAiTools` so cloud providers
 * (OpenAI / OpenRouter / Together / DeepSeek / Qwen-Max) can validate
 * `tool_calls.arguments` against a real schema instead of an open
 * `{ additionalProperties: true }` shape. The latter is what we
 * shipped originally and it was load-bearing for the `os.shell.run`
 * silent-drop bug: the model double-serialised `args` into a JSON
 * string, the provider happily forwarded it, the tool coerced the
 * non-array to `[]` without warning, and the model never learned its
 * call was wrong.
 *
 * Local llama-server with GBNF does **not** consume these schemas;
 * the grammar there already constrains the shape and the prompt-side
 * `argsSchema` string is what the model reads.
 *
 * Conventions:
 *   - `additionalProperties: false` everywhere. Models that pad with
 *     stray keys ("explanation", "thoughts", "reasoning") get a clean
 *     400 from the provider and learn to stop.
 *   - Enums match the runtime validators verbatim.
 *   - Optional fields are absent from `required`.
 *   - Schemas are deliberately permissive on string lengths /
 *     numerics — runtime validators do the strict checks; the schema
 *     guards the **shape**.
 */

import { OS_FS_HASH_CONTRACT } from "../tools/os/fs/fs-hash-contract.js";
import { OS_FS_CODE_MAP_CONTRACT } from "../tools/os/code-map/code-map-contract.js";
import { OS_CODE_SEARCH_CONTRACT } from "../tools/os/code/code-search-contract.js";
import { OS_CODE_REWRITE_CONTRACT } from "../tools/os/code/code-rewrite-contract.js";
import { OS_CODE_LSP_CONTRACT } from "../tools/os/code/code-lsp-contract.js";
import { DOCUMENT_FORMATS } from "../tools/os/read-document/extractors/extractor-types.js";
import type { ToolDescriptor } from "./stable-prefix.js";
import { GITHUB_TOOL_ARGS_SCHEMAS } from "./github-tool-args-schemas.js";
import { SCREEN_TOOL_ARGS_SCHEMAS } from "./screen-tool-args-schemas.js";

type Schema = Record<string, unknown>;

const stringSchema: Schema = { type: "string" };
const stringArraySchema: Schema = {
  type: "array",
  items: { type: "string" },
};
const numberSchema: Schema = { type: "number" };
const integerSchema: Schema = { type: "integer" };
const booleanSchema: Schema = { type: "boolean" };

function obj(
  properties: Record<string, Schema>,
  required: readonly string[] = [],
): Schema {
  return {
    type: "object",
    properties,
    required: [...required],
    additionalProperties: false,
  };
}

function objOpen(properties: Record<string, Schema>): Schema {
  return {
    type: "object",
    properties,
    additionalProperties: true,
  };
}

const DEFAULT_TOOL_ARGS_SCHEMAS: ReadonlyMap<string, Schema> = new Map<
  string,
  Schema
>([
  // ── browser ──────────────────────────────────────────────────────────────
  ["browser.navigate", obj({ url: stringSchema }, ["url"])],
  ["browser.click", obj({ ref: stringSchema }, ["ref"])],
  [
    "browser.type",
    obj(
      {
        ref: stringSchema,
        text: stringSchema,
        pressEnter: booleanSchema,
      },
      ["ref", "text"],
    ),
  ],
  [
    "browser.read_aria",
    obj({
      mode: { type: "string", enum: ["full", "interactive", "diff", "region"] },
      ref: stringSchema,
    }),
  ],
  [
    "browser.search",
    obj({ query: stringSchema, engine: stringSchema }, ["query"]),
  ],
  [
    "browser.tabs",
    obj(
      {
        action: { type: "string", enum: ["list", "switch", "close", "new"] },
        index: integerSchema,
        url: stringSchema,
        profile: { type: "string", enum: ["agent", "temp"] },
      },
      ["action"],
    ),
  ],
  ["browser.screenshot", obj({ ref: stringSchema, fullPage: booleanSchema })],
  [
    "browser.act",
    obj(
      {
        action: {
          type: "string",
          enum: ["select", "upload", "back", "forward", "key", "hover", "dialog", "wait", "take_over"],
        },
        reason: stringSchema,
        ref: stringSchema,
        values: { type: "array", items: stringSchema },
        paths: { type: "array", items: stringSchema },
        key: stringSchema,
        accept: booleanSchema,
        text: stringSchema,
        state: { type: "string", enum: ["visible", "hidden"] },
        ms: numberSchema,
        timeoutMs: numberSchema,
      },
      ["action"],
    ),
  ],
  [
    "browser.extract",
    obj({ schema: { type: "object" }, instruction: stringSchema }, ["schema"]),
  ],
  [
    "browser.site_tools",
    obj(
      {
        action: { type: "string", enum: ["list", "call"] },
        name: stringSchema,
        arguments: { type: "object" },
        timeoutMs: numberSchema,
      },
      ["action"],
    ),
  ],
  [
    "browser.debug",
    obj(
      {
        action: { type: "string", enum: ["console", "network"] },
        errorsOnly: booleanSchema,
        limit: integerSchema,
        clear: booleanSchema,
      },
      ["action"],
    ),
  ],
  [
    "browser.annotate",
    obj(
      {
        action: { type: "string", enum: ["start", "read", "stop"] },
        crops: booleanSchema,
      },
      ["action"],
    ),
  ],
  [
    "browser.scenario",
    obj(
      {
        action: { type: "string", enum: ["start", "stop", "cancel", "run", "list", "delete"] },
        name: stringSchema,
        params: { type: "object" },
        timeoutMs: numberSchema,
      },
      ["action"],
    ),
  ],
  [
    "browser.scroll",
    obj(
      {
        direction: { type: "string", enum: ["up", "down", "top", "bottom"] },
        amount: {
          anyOf: [
            { type: "string", enum: ["page", "half"] },
            { type: "number" },
          ],
        },
      },
      ["direction"],
    ),
  ],

  // ── os.shell ─────────────────────────────────────────────────────────────
  [
    "os.shell.run",
    // The forms share one schema: `{cmd, args, …}` runs a command;
    // `{wait}`, `{kill}` and `{jobs}` act on a job the default timeout
    // detached (F47). Nothing is required at the schema level because
    // each form requires a different key; the tool refuses a call that
    // mixes them or names none.
    obj({
      cmd: stringSchema,
      args: stringArraySchema,
      cwd: stringSchema,
      timeoutMs: numberSchema,
      keep: booleanSchema,
      background: booleanSchema,
      wait: integerSchema,
      kill: integerSchema,
      jobs: booleanSchema,
      // ATO-2358: come back at the first output line matching it.
      until: stringSchema,
      // ATO-2277: an interactive job, and typing into it.
      tty: booleanSchema,
      write: integerSchema,
      text: stringSchema,
      eof: booleanSchema,
      // ATO-2436: keep listening to a job; matches arrive as notices later.
      monitor: integerSchema,
      // ATO-2486: what the job asks for; the user types the value.
      secret: stringSchema,
    }),
  ],

  // ── os.fs ────────────────────────────────────────────────────────────────
  [OS_FS_READ_CONTRACT.name, OS_FS_READ_CONTRACT.argsJsonSchema],
  [OS_FS_WRITE_CONTRACT.name, OS_FS_WRITE_CONTRACT.argsJsonSchema],
  [OS_FS_RESTORE_CONTRACT.name, OS_FS_RESTORE_CONTRACT.argsJsonSchema],
  [OS_FS_MOVE_CONTRACT.name, OS_FS_MOVE_CONTRACT.argsJsonSchema],
  [OS_FS_WRITE_PPTX_CONTRACT.name, OS_FS_WRITE_PPTX_CONTRACT.argsJsonSchema],
  [OS_FS_TRASH_CONTRACT.name, OS_FS_TRASH_CONTRACT.argsJsonSchema],
  [OS_FS_LIST_CONTRACT.name, OS_FS_LIST_CONTRACT.argsJsonSchema],
  [OS_FS_GLOB_CONTRACT.name, OS_FS_GLOB_CONTRACT.argsJsonSchema],
  [OS_FS_LOCATE_PROJECT_CONTRACT.name, OS_FS_LOCATE_PROJECT_CONTRACT.argsJsonSchema],
  [OS_FS_CODE_MAP_CONTRACT.name, OS_FS_CODE_MAP_CONTRACT.argsJsonSchema],
  [OS_CODE_SEARCH_CONTRACT.name, OS_CODE_SEARCH_CONTRACT.argsJsonSchema],
  [OS_CODE_REWRITE_CONTRACT.name, OS_CODE_REWRITE_CONTRACT.argsJsonSchema],
  [OS_CODE_LSP_CONTRACT.name, OS_CODE_LSP_CONTRACT.argsJsonSchema],
  [OS_FS_GREP_CONTRACT.name, OS_FS_GREP_CONTRACT.argsJsonSchema],
  [OS_FS_EDIT_CONTRACT.name, OS_FS_EDIT_CONTRACT.argsJsonSchema],
  [
    "os.fs.read_document",
    obj(
      {
        path: stringSchema,
        // Closed set, per the "enums match the runtime validators verbatim"
        // convention above: `detectFormat` accepts exactly DOCUMENT_FORMATS
        // and rejects anything else. Leaving it an open string is what let
        // models emit the invented `format: "text"` (issue #113).
        format: { type: "string", enum: [...DOCUMENT_FORMATS] },
        maxBytes: numberSchema,
        maxPages: numberSchema,
        pagesFrom: numberSchema,
        pagesTo: numberSchema,
        sheets: {
          type: "array",
          items: { anyOf: [stringSchema, numberSchema] },
        },
        pageSeparators: booleanSchema,
        includeTables: booleanSchema,
      },
      ["path"],
    ),
  ],
  [OS_FS_DOCX_CONTRACT.name, OS_FS_DOCX_CONTRACT.argsJsonSchema],
  [OS_FS_XLSX_CONTRACT.name, OS_FS_XLSX_CONTRACT.argsJsonSchema],
  [
    "os.fs.archive.list",
    obj(
      {
        path: stringSchema,
        format: { type: "string", enum: ["zip", "tar", "tar.gz", "gz"] },
      },
      ["path"],
    ),
  ],
  [
    "os.fs.archive.read_entry",
    obj(
      {
        path: stringSchema,
        entry: stringSchema,
        as: { type: "string", enum: ["utf8", "base64"] },
        maxBytes: numberSchema,
        format: { type: "string", enum: ["zip", "tar", "tar.gz", "gz"] },
      },
      ["path", "entry"],
    ),
  ],
  [
    "os.fs.archive.extract",
    obj(
      {
        path: stringSchema,
        destDir: stringSchema,
        overwrite: booleanSchema,
        followSymlinks: booleanSchema,
        include: stringArraySchema,
        limits: objOpen({
          maxTotalBytes: numberSchema,
          maxEntryBytes: numberSchema,
          maxEntries: numberSchema,
        }),
        format: { type: "string", enum: ["zip", "tar", "tar.gz", "gz"] },
      },
      ["path", "destDir"],
    ),
  ],
  [OS_FS_HASH_CONTRACT.name, OS_FS_HASH_CONTRACT.argsJsonSchema],
  [OS_FS_DIFF_CONTRACT.name, OS_FS_DIFF_CONTRACT.argsJsonSchema],
  [OS_FS_PATCH_CONTRACT.name, OS_FS_PATCH_CONTRACT.argsJsonSchema],
  [OS_FS_WATCH_CONTRACT.name, OS_FS_WATCH_CONTRACT.argsJsonSchema],

  // ── os.git ───────────────────────────────────────────────────────────────
  ["os.git.status", obj({ repo: stringSchema })],
  [
    "os.git.log",
    obj({
      repo: stringSchema,
      limit: numberSchema,
      revisionRange: stringSchema,
      path: stringSchema,
    }),
  ],
  [
    "os.git.diff",
    obj({
      repo: stringSchema,
      revisionRange: stringSchema,
      staged: booleanSchema,
      paths: stringArraySchema,
      context: numberSchema,
    }),
  ],
  [
    "os.git.show",
    obj({
      repo: stringSchema,
      revision: stringSchema,
      patch: booleanSchema,
    }),
  ],
  [
    "os.git.blame",
    obj(
      {
        repo: stringSchema,
        path: stringSchema,
        revision: stringSchema,
        startLine: numberSchema,
        endLine: numberSchema,
      },
      ["path"],
    ),
  ],
  [
    "os.git.branch",
    obj({
      repo: stringSchema,
      includeRemote: booleanSchema,
      contains: stringSchema,
      pattern: stringSchema,
    }),
  ],
  [
    "os.git.init",
    obj({
      path: stringSchema,
      initialBranch: stringSchema,
      userName: stringSchema,
      userEmail: stringSchema,
    }),
  ],
  [
    "os.git.add",
    obj({
      repo: stringSchema,
      paths: stringArraySchema,
      all: booleanSchema,
      unstage: booleanSchema,
    }),
  ],
  [
    "os.git.remote",
    obj({
      repo: stringSchema,
      action: { type: "string", enum: ["list", "add", "set-url", "remove"] },
      name: stringSchema,
      url: stringSchema,
    }),
  ],
  [
    "os.git.fetch",
    obj({
      repo: stringSchema,
      remote: stringSchema,
      all: booleanSchema,
      prune: booleanSchema,
    }),
  ],
  [
    "os.git.pull",
    obj({
      repo: stringSchema,
      remote: stringSchema,
      branch: stringSchema,
      rebase: booleanSchema,
    }),
  ],
  [
    "os.git.clone",
    obj(
      {
        url: stringSchema,
        dest: stringSchema,
        branch: stringSchema,
        depth: numberSchema,
      },
      ["url"],
    ),
  ],
  ...GITHUB_TOOL_ARGS_SCHEMAS,

  // ── os.proc ──────────────────────────────────────────────────────────────
  ["os.proc.list", obj({ filter: stringSchema, limit: numberSchema })],
  [
    "os.proc.kill",
    obj(
      {
        pid: numberSchema,
        signal: {
          type: "string",
          enum: ["SIGTERM", "SIGKILL", "SIGINT", "SIGHUP"],
        },
      },
      ["pid"],
    ),
  ],

  // ── os.http ──────────────────────────────────────────────────────────────
  [
    "os.http.request",
    obj(
      {
        url: stringSchema,
        method: { type: "string", enum: ["GET", "POST"] },
        headers: {
          type: "object",
          additionalProperties: { type: "string" },
        },
        body: {
          anyOf: [{ type: "string" }, { type: "object" }],
        },
        timeoutMs: numberSchema,
        followRedirects: booleanSchema,
      },
      ["url"],
    ),
  ],

  // ── os.web ───────────────────────────────────────────────────────────────
  [
    "os.web.search",
    obj(
      {
        query: stringSchema,
        maxResults: numberSchema,
      },
      ["query"],
    ),
  ],
  [
    "os.web.fetch",
    obj(
      {
        url: stringSchema,
        extractMode: { type: "string", enum: ["markdown", "text"] },
        maxChars: numberSchema,
        timeoutMs: numberSchema,
      },
      ["url"],
    ),
  ],
  [
    "os.web.crawl",
    obj(
      {
        url: stringSchema,
        maxPages: numberSchema,
        maxDepth: numberSchema,
        pathPrefix: stringSchema,
        useSitemap: booleanSchema,
        extractMode: { type: "string", enum: ["markdown", "text"] },
        maxCharsPerPage: numberSchema,
      },
      ["url"],
    ),
  ],

  // ── os.clipboard / os.window / os.notify ─────────────────────────────────
  ["os.clipboard.read", obj({})],
  ["os.clipboard.write", obj({ value: stringSchema }, ["value"])],
  ["os.window.list", obj({})],
  ["os.window.focus", obj({ title: stringSchema }, ["title"])],
  [
    "os.notify",
    obj({ title: stringSchema, message: stringSchema, sound: booleanSchema }, [
      "title",
      "message",
    ]),
  ],
  ["os.email.inbox", obj({ limit: numberSchema })],
  [
    "os.email.send",
    obj({ to: stringSchema, subject: stringSchema, text: stringSchema }, [
      "to",
      "subject",
      "text",
    ]),
  ],
  ...SCREEN_TOOL_ARGS_SCHEMAS,

  // ── skill / tool ─────────────────────────────────────────────────────────
  ["skill.view", obj({ name: stringSchema }, ["name"])],
  ["tool.view", obj({ name: stringSchema }, ["name"])],
  // ATO-486. The runtime caps the list (`PLAN_MAX_ITEMS`) and an empty
  // list is how the plan is cleared, so `minItems: 0` constrains nothing.
  // It is there because the items nest an object: a bound keeps this one
  // off the strict path (like `os.screen.point`), since the strict
  // null-drop and tagged-call narrowing walk the top level only
  // (openai-tool-call-adapter.test.ts pins it).
  [
    "plan.update",
    obj(
      {
        items: {
          type: "array",
          minItems: 0,
          items: obj(
            {
              step: stringSchema,
              status: {
                type: "string",
                enum: ["pending", "in_progress", "done"],
              },
            },
            ["step", "status"],
          ),
        },
      },
      ["items"],
    ),
  ],
  // ATO-489. `minItems` is a real bound here and, as for plan.update, it
  // keeps a schema whose items nest an object off the strict path. The
  // runtime still checks the count, labels and lengths
  // (`normalizeUserQuestion`).
  [
    "ask_user",
    obj(
      {
        question: stringSchema,
        options: {
          type: "array",
          minItems: 2,
          items: obj({ label: stringSchema, description: stringSchema }, ["label"]),
        },
        multiSelect: booleanSchema,
        allowOther: booleanSchema,
      },
      ["question", "options"],
    ),
  ],
  ["tool.search", obj({ query: stringSchema, limit: numberSchema }, ["query"])],
  // ATO-1137. `series` nests an object, so its bound keeps the schema off
  // the strict path like `plan.update`; the tool's parser owns the rest
  // (one value per label, `html` or `chart`, numbers sent as strings).
  [
    "canvas.render",
    obj(
      {
        title: stringSchema,
        chart: { type: "string", enum: ["bar", "line", "area", "pie", "table"] },
        labels: stringArraySchema,
        series: {
          type: "array",
          minItems: 1,
          maxItems: 8,
          items: obj(
            { name: stringSchema, values: { type: "array", items: numberSchema } },
            ["name", "values"],
          ),
        },
        values: { type: "array", items: numberSchema },
        html: stringSchema,
        subtitle: stringSchema,
        name: stringSchema,
      },
      ["title"],
    ),
  ],
  // ATO-2457. Nested arrays of objects keep it off the strict path like
  // canvas.render; the tool's parser owns bounds, bare-string labels and
  // the kind guessed from which list is given.
  [
    "ui.render",
    obj(
      {
        kind: { type: "string", enum: ["decision", "form", "cards"] },
        title: stringSchema,
        text: stringSchema,
        options: {
          type: "array",
          minItems: 2,
          maxItems: 8,
          items: obj({ label: stringSchema, description: stringSchema, message: stringSchema }, ["label"]),
        },
        fields: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: obj(
            {
              label: stringSchema,
              name: stringSchema,
              type: { type: "string", enum: ["text", "textarea", "number", "select", "checkbox", "date"] },
              options: stringArraySchema,
              placeholder: stringSchema,
              required: booleanSchema,
              value: stringSchema,
            },
            ["label"],
          ),
        },
        submit: stringSchema,
        cards: {
          type: "array",
          minItems: 1,
          maxItems: 12,
          items: obj(
            {
              title: stringSchema,
              text: stringSchema,
              meta: stringSchema,
              action: obj({ label: stringSchema, message: stringSchema }, ["label"]),
            },
            ["title"],
          ),
        },
      },
      ["kind", "title"],
    ),
  ],
  [
    "skill.run_script",
    obj(
      {
        skill: stringSchema,
        script: stringSchema,
        args: stringArraySchema,
        // The skill's own env_keys for this run (ATO-2530), a list of
        // {name, value}. Its items nest an object, so `maxItems` keeps the
        // tool off the strict path like `plan.update`.
        env: {
          type: "array",
          maxItems: 16,
          items: obj({ name: stringSchema, value: stringSchema }, ["name", "value"]),
        },
        timeoutMs: numberSchema,
      },
      ["skill", "script"],
    ),
  ],

  // ── memory.profile ───────────────────────────────────────────────────────
  [
    "memory.profile.set",
    obj(
      {
        key: stringSchema,
        value: stringSchema,
        pinned: booleanSchema,
        keywords: stringArraySchema,
      },
      ["key", "value"],
    ),
  ],
  ["memory.profile.remove", obj({ key: stringSchema }, ["key"])],
  ["memory.profile.list", obj({})],
  ["memory.profile.history", obj({ key: stringSchema }, ["key"])],

  // ── app (My apps, ATO-2459) ──────────────────────────────────────────────
  ["app.save", obj({ name: stringSchema, html: stringSchema }, ["name", "html"])],
  ["app.update", obj({ id: stringSchema, html: stringSchema, name: stringSchema, restoreVersion: integerSchema }, ["id"])],
  ["app.delete", obj({ id: stringSchema }, ["id"])],
  ["app.list", obj({ id: stringSchema })],
  // ── memory.notes ─────────────────────────────────────────────────────────
  [
    "memory.notes.store",
    obj({ content: stringSchema, tags: stringArraySchema }, ["content"]),
  ],
  [
    "memory.notes.recall",
    obj({
      query: stringSchema,
      id: numberSchema,
      k: numberSchema,
      scope: { type: "string", enum: ["project", "all"] },
      tags: stringArraySchema,
    }),
  ],
  ["memory.notes.forget", obj({ id: numberSchema }, ["id"])],

  // ── memory.lessons / memory.procedures ───────────────────────────────────
  [
    "memory.lessons.recall",
    obj({ id: numberSchema, query: stringSchema, k: numberSchema }),
  ],
  [
    "memory.procedures.recall",
    obj({ id: numberSchema, query: stringSchema, k: numberSchema }),
  ],
  [
    "memory.sessions.search",
    obj({
      query: stringSchema,
      scope: { type: "string", enum: ["all", "project"] },
      limit: numberSchema,
      sessionId: stringSchema,
      line: numberSchema,
      radius: numberSchema,
    }),
  ],
  [
    "conversation.history",
    obj({ query: stringSchema, limit: numberSchema, from: numberSchema, count: numberSchema }),
  ],
  [
    "files.search",
    obj({ query: stringSchema, folder: stringSchema, topK: numberSchema }, ["query"]),
  ],
  [
    "research.deep",
    obj(
      {
        question: stringSchema,
        sources: { type: "string", enum: ["web", "documents", "both"] },
        folder: stringSchema,
        maxSubQuestions: numberSchema,
        pagesPerQuestion: numberSchema,
        maxMinutes: numberSchema,
      },
      ["question"],
    ),
  ],
  [
    "logbook.query",
    obj({
      day: stringSchema,
      part: { type: "string", enum: ["morning", "afternoon", "evening"] },
      from: stringSchema,
      to: stringSchema,
      contains: stringSchema,
      limit: numberSchema,
    }),
  ],

  // ── tasks ────────────────────────────────────────────────────────────────
  [
    "tasks.schedule",
    obj(
      {
        userMessage: stringSchema,
        at: numberSchema,
        inSeconds: numberSchema,
        newSession: booleanSchema,
        notify: { type: "string", enum: ["telegram"] },
      },
      ["userMessage"],
    ),
  ],
  [
    "tasks.cron",
    obj(
      {
        userMessage: stringSchema,
        expression: stringSchema,
        tz: stringSchema,
        notify: { type: "string", enum: ["telegram"] },
      },
      ["userMessage", "expression"],
    ),
  ],
  [
    "tasks.list",
    obj({
      status: stringSchema,
      sessionId: stringSchema,
      limit: numberSchema,
    }),
  ],
  ["tasks.cancel", obj({ id: stringSchema }, ["id"])],
  ["tasks.show", obj({ id: stringSchema }, ["id"])],
  // ATO-2497: the running task's board card.
  ["tasks.request_review", obj({ note: stringSchema })],
  ["tasks.block", obj({ reason: stringSchema }, ["reason"])],
  ["tasks.comment", obj({ text: stringSchema }, ["text"])],

  // ── sessions (ATO-570) ───────────────────────────────────────────────────
  ["sessions.list", obj({ query: stringSchema, limit: numberSchema })],
  [
    "sessions.read",
    obj({ sessionId: stringSchema, limit: numberSchema }, ["sessionId"]),
  ],
  [
    "sessions.send",
    obj(
      {
        message: stringSchema,
        sessionId: stringSchema,
        newSession: booleanSchema,
      },
      ["message"],
    ),
  ],
  ["sessions.check", obj({ taskId: stringSchema }, ["taskId"])],

  // ── vision ───────────────────────────────────────────────────────────────
  [
    "vision.describe",
    obj(
      {
        prompt: stringSchema,
        path: stringSchema,
        // `maxItems` mirrors the DEFAULT of `config.vision.maxImagesPerCall`
        // (4). The runtime check in `buildVisionDescribeTool` reads the live
        // config and stays authoritative; this bound is a hint so cloud
        // providers and grammar-constrained decoding stop the model from
        // emitting a 20-image call it can only discover is invalid by failing.
        paths: { ...stringArraySchema, maxItems: 4 },
      },
      ["prompt"],
    ),
  ],
  // ── audio (ATO-497; gated by `vision.audioInput`, unset = local model that hears) ──
  ["audio.listen", obj({ path: stringSchema, prompt: stringSchema }, ["path"])],

  // ── image ────────────────────────────────────────────────────────────────
  // Plain types only, so the schema stays strict-convertible: the tool's
  // parser owns the 1..4 count bound and the size vocabulary.
  [
    "image.generate",
    obj(
      {
        prompt: stringSchema,
        size: stringSchema,
        count: integerSchema,
        seed: integerSchema,
        model: stringSchema,
      },
      ["prompt"],
    ),
  ],

  // ── video ────────────────────────────────────────────────────────────────
  // Plain types only, like image: the tool's parser owns the duration
  // bound and the aspect/resolution vocabularies.
  [
    "video.generate",
    obj(
      {
        prompt: stringSchema,
        image: stringSchema,
        duration: integerSchema,
        aspect: stringSchema,
        resolution: stringSchema,
        audio: booleanSchema,
        seed: integerSchema,
        model: stringSchema,
      },
      ["prompt"],
    ),
  ],
  [
    "audio.transcribe",
    obj(
      {
        path: stringSchema,
        language: stringSchema,
        model: stringSchema,
        translate: booleanSchema,
        make_default: booleanSchema,
      },
      ["path"],
    ),
  ],
  // ATO-1164: one of `path` / `html`, checked by `parseRenderHtmlArgs`.
  [
    "video.render_html",
    obj(
      {
        path: stringSchema,
        html: stringSchema,
        duration: numberSchema,
        fps: integerSchema,
        width: integerSchema,
        height: integerSchema,
        output: stringSchema,
      },
      [],
    ),
  ],

  // ── mcp aggregates ───────────────────────────────────────────────────────
  [
    "mcp.resource.list",
    obj({ server: stringSchema, limit: numberSchema }, ["server"]),
  ],
  [
    "mcp.resource.read",
    obj({ server: stringSchema, uri: stringSchema }, ["server", "uri"]),
  ],
  [
    "mcp.prompt.list",
    obj({ server: stringSchema, limit: numberSchema }, ["server"]),
  ],
  [
    "mcp.prompt.get",
    obj(
      {
        server: stringSchema,
        name: stringSchema,
        arguments: {
          type: "object",
          additionalProperties: { type: "string" },
        },
      },
      ["server", "name"],
    ),
  ],

  // ── fusion fan-out ───────────────────────────────────────────────────────
  [
    "fusion.delegate",
    obj(
      {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 16,
          items: obj(
            {
              id: stringSchema,
              // Optional since F44: the tool defaults it to the id.
              title: stringSchema,
              instructions: stringSchema,
              deliverable: stringSchema,
              files: { ...stringArraySchema, maxItems: 32 },
              requiredReads: {
                type: "array", minItems: 1, maxItems: 12,
                items: obj({
                  path: stringSchema,
                  startLine: { type: "integer", minimum: 1 },
                  endLine: { type: "integer", minimum: 1 },
                }, ["path"]),
              },
              listingPrerequisites: { ...stringArraySchema, minItems: 1, maxItems: 12 },
              evidenceInputs: { ...stringArraySchema, minItems: 1, maxItems: 12 },
              reportFiles: { ...stringArraySchema, minItems: 1, maxItems: 12 },
              requiredOutputs: { ...stringArraySchema, minItems: 1, maxItems: 32 },
              // The planner's time estimate (ATO-1363). Lower bound only,
              // like the budgets: `readEtaSeconds` drops an estimate over
              // a day silently, and a schema maximum would turn that
              // cosmetic guess into a refused fan-out.
              etaSeconds: { type: "integer", minimum: 1 },
              // Per-task budgets. No upper bound here: the runner
              // clamps them to a multiple of the configured default and
              // says so in the result, because a number too big is the
              // planner's estimate of the work, not a malformed call.
              maxSteps: { type: "integer", minimum: 1 },
              timeoutMs: { type: "integer", minimum: 1 },
              // The planner's output-size estimate (ATO-1363), checked
              // against the worker's time limit (`worker-fit.ts`).
              outputTokens: { type: "integer", minimum: 1, maximum: 1_000_000 },
              outputLines: { type: "integer", minimum: 1, maximum: 100_000 },
              // Models by role (ATO-943): the task runs on that role's
              // model, or on the named one from the `### fusion` list.
              role: {
                type: "string",
                enum: ["plan", "build", "review", "explore", "utility"],
              },
              model: stringSchema,
              // A subagent profile by name (ATO-566): explore, review,
              // research, or one the user defined.
              profile: stringSchema,
            },
            ["id", "instructions"],
          ),
        },
        // No upper bound: the orchestrator sizes its own fan-out and
        // the tool bounds the number by the task count and the server's
        // request slots. See `delegate-args.ts`.
        maxWorkers: { type: "integer", minimum: 1 },
        // The interface between the parts (`contract.ts`). `checks`
        // items are `verify.run` specs plus a `task`, so they stay open.
        contract: obj({
          // F51: the operator's own files; workers edit them in place.
          inputs: { ...stringArraySchema, maxItems: 32 },
          owners: {
            type: "object",
            additionalProperties: { type: "string" },
          },
          provides: {
            type: "array",
            maxItems: 64,
            items: obj(
              {
                task: stringSchema,
                kind: {
                  type: "string",
                  enum: [
                    "symbol",
                    "file",
                    "id",
                    "endpoint",
                    "env",
                    "flag",
                    "other",
                  ],
                },
                name: stringSchema,
                in: stringSchema,
                // What it IS, in one line — a signature or return shape.
                // Names match without meanings matching; this is the
                // only part of a provide that carries semantics.
                shape: stringSchema,
                // One small call and a condition over its result `r`,
                // run after the fan-out (ATO-1362). `page` for browser code.
                example: obj(
                  { call: stringSchema, expect: stringSchema, page: stringSchema },
                  ["call", "expect"],
                ),
              },
              ["task", "kind", "name"],
            ),
          },
          requires: {
            type: "array",
            items: obj({ task: stringSchema, name: stringSchema }, [
              "task",
              "name",
            ]),
          },
          checks: {
            type: "array",
            maxItems: 16,
            items: objOpen({ task: stringSchema }),
          },
        }),
        // ATO-617: continue a run cut off by a restart. With `resume`
        // the call's own arguments come from the run's checkpoint, so
        // `tasks` is not required here; `parseDelegateArgs` still
        // requires it on every call that is not a resume.
        evidencePlanId: stringSchema,
        resume: stringSchema,
        confirm: { ...stringArraySchema, maxItems: 16 },
      },
      [],
    ),
  ],
  // ── subagent (ATO-1670) ──────────────────────────────────────────────────
  // Item bounds as on fusion.delegate: they keep the nested task objects
  // off the strict native path, and `parseSubagentArgs` still refuses an
  // over-cap call in words. 4 = SUBAGENT_MAX_CHILDREN_PER_CALL.
  [
    "subagent.run",
    obj(
      {
        tasks: {
          type: "array",
          minItems: 1,
          maxItems: 4,
          items: obj(
            {
              id: stringSchema,
              title: stringSchema,
              instructions: stringSchema,
              profile: stringSchema,
              deliverable: stringSchema,
              files: stringArraySchema,
              // ATO-4179: another connected model for this task.
              model: stringSchema,
              provider: stringSchema,
            },
            ["id", "instructions"],
          ),
        },
      },
      ["tasks"],
    ),
  ],
  ["verify.syntax", obj({ files: stringArraySchema }, ["files"])],
  [
    "verify.run",
    obj(
      {
        kind: { type: "string", enum: ["command", "service", "page"] },
        cwd: stringSchema,
        // A map of arbitrary keys, like `os.http.request.headers`; the
        // strict converter refuses it, knowingly.
        env: { type: "object", additionalProperties: { type: "string" } },
        timeoutMs: numberSchema,
        network: booleanSchema,
        cmd: stringSchema,
        args: stringArraySchema,
        start: obj({ cmd: stringSchema, args: stringArraySchema }, ["cmd"]),
        ready: obj({ port: integerSchema, url: stringSchema, timeoutMs: numberSchema }),
        requests: {
          type: "array",
          items: obj({
            method: stringSchema,
            path: stringSchema,
            url: stringSchema,
            body: stringSchema,
            expectStatus: integerSchema,
            expectBody: stringSchema,
          }),
        },
        path: stringSchema,
        url: stringSchema,
        script: {
          type: "array",
          items: obj(
            {
              action: { type: "string", enum: ["click", "key", "type", "wait"] },
              selector: stringSchema,
              key: stringSchema,
              text: stringSchema,
              ms: numberSchema,
            },
            ["action"],
          ),
        },
        seconds: numberSchema,
        probes: {
          type: "array",
          items: obj({ name: stringSchema, expr: stringSchema }, ["name", "expr"]),
        },
        checks: stringArraySchema,
      },
      ["kind"],
    ),
  ],

  // ── terminal verbs ───────────────────────────────────────────────────────
  // The OpenAI adapter overrides these with hand-tuned schemas (see
  // `descriptorToJsonSchema` in openai-tool-call-adapter.ts), but we
  // keep entries here so the "every default tool ships a schema" pin
  // test stays exhaustive.
  [
    "reply",
    obj({ text: stringSchema, attachments: stringArraySchema }, ["text"]),
  ],
  ["finish", obj({ summary: stringSchema, text: stringSchema })],
]);

/**
 * Returns the structured JSON Schema for a default tool's `args`, or
 * `undefined` when none is registered (the OpenAI adapter falls back
 * to an open object in that case).
 */
export function getDefaultArgsJsonSchema(name: string): Schema | undefined {
  return DEFAULT_TOOL_ARGS_SCHEMAS.get(name);
}

/**
 * Returns a copy of `descriptor` with `argsJsonSchema` populated when
 * a default schema is registered. Existing schemas (e.g. dynamic MCP
 * descriptors carrying server-supplied `inputSchema`) are preserved
 * verbatim — the per-tool default never wins over an explicit override.
 */
export function attachDefaultArgsJsonSchema(
  descriptor: ToolDescriptor,
): ToolDescriptor {
  if (descriptor.argsJsonSchema) return descriptor;
  const schema = DEFAULT_TOOL_ARGS_SCHEMAS.get(descriptor.name);
  if (!schema) return descriptor;
  return { ...descriptor, argsJsonSchema: schema };
}

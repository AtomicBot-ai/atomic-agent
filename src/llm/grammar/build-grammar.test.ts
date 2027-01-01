import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { DEFAULT_TOOL_DESCRIPTORS } from "../../prompt/tool-descriptors.js";
import {
  GEMMA4_THINK_PROFILE,
  PLAIN_INSTRUCT_PROFILE,
  QWEN_THINK_PROFILE,
} from "../model-profile.js";
import {
  buildGrammar,
  buildGrammarForTools,
  grammarToolNames,
} from "./build-grammar.js";
import { gbnfAccepts } from "./gbnf-test-helpers.js";
import {
  withoutReasoningPrelude,
  withUnboundedReasoningPrelude,
} from "./reasoning-prelude.js";

const GRAMMAR_FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../grammars/tool-call.gbnf",
);

describe("string arguments under a reasoning profile (F37)", () => {
  const CALL = (path: string): string =>
    `[{"tool":"os.fs.list","args":{"path":${JSON.stringify(path)}}}]`;
  const GEMMA_COMPLETION = (path: string): string =>
    `<|channel>thought\nlist first<channel|>\n${CALL(path)}`;
  const LIVE_PATH = ".}}]<tool_call|>thought<|channel>thought---<channel|>";

  it("keeps the plain profile's grammar byte-identical to the file", async () => {
    const grammar = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(grammar).toBe((await readFile(GRAMMAR_FILE, "utf8")).replaceAll("\r\n", "\n"));
    expect(grammar).not.toContain("str-neutral");
  });

  it("the matcher reads the base grammar as llama.cpp would: a well-formed array in, a bare object out", async () => {
    const plain = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(gbnfAccepts(plain, "root", CALL("."))).toBe(true);
    expect(gbnfAccepts(plain, "root", '[{"tool":"os.fs.list","args":{"path":"a","n":1,"x":[true,null]}},{"tool":"reply","args":{"text":"ok"}}]')).toBe(true);
    expect(gbnfAccepts(plain, "root", '{"tool":"os.fs.list","args":{}}')).toBe(false);
    expect(gbnfAccepts(plain, "root", '[{"tool":"os.fs.nope","args":{}}]')).toBe(false);
    // The plain string body admits the marker: that grammar is unchanged.
    expect(gbnfAccepts(plain, "string", '"<|channel>"')).toBe(true);
  });

  it("rejects a string containing <|channel> and accepts a<b, a|b, <b> under gemma and qwen", async () => {
    for (const profile of [GEMMA4_THINK_PROFILE, QWEN_THINK_PROFILE]) {
      const grammar = await buildGrammar(profile);
      expect(grammar, profile.id).toContain("chars ::= str-neutral");
      expect(grammar, profile.id).not.toContain("chars ::= char*");
      for (const bad of [
        '"<|channel>"',
        '"x<|channel>"',
        '"<channel|>"',
        '"a<|"',
        '"|>a"',
        '"<<|channel>"',
        '"||>"',
        '"<|im_start|>"',
        `"${LIVE_PATH.replace(/"/g, '\\"')}"`,
      ]) {
        expect(gbnfAccepts(grammar, "string", bad), `${profile.id} ${bad}`).toBe(
          false,
        );
      }
      for (const good of [
        '""',
        '"a<b"',
        '"a|b"',
        '"<b>"',
        '"<>"',
        '"|<"',
        '"a<<b>>c||d"',
        '"<\\"|"',
        '"a\\"b\\\\c\\n\\u003c"',
        '"src/index.ts"',
      ]) {
        expect(gbnfAccepts(grammar, "string", good), `${profile.id} ${good}`).toBe(
          true,
        );
      }
    }
  });

  it("makes the live corruption unemittable in a whole gemma completion while the clean call passes", async () => {
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE);
    expect(gbnfAccepts(gemma, "root", GEMMA_COMPLETION("."))).toBe(true);
    expect(gbnfAccepts(gemma, "root", GEMMA_COMPLETION("a<b|c>d"))).toBe(true);
    expect(gbnfAccepts(gemma, "root", GEMMA_COMPLETION(LIVE_PATH))).toBe(false);
  });

  it("survives the per-request rewrite, which touches only the tool-name rule", async () => {
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE);
    const narrowed = buildGrammarForTools(gemma, ["os.fs.list"]);
    expect(narrowed).toContain("chars ::= str-neutral");
    expect(gbnfAccepts(narrowed, "root", GEMMA_COMPLETION("."))).toBe(true);
    expect(gbnfAccepts(narrowed, "root", GEMMA_COMPLETION(LIVE_PATH))).toBe(false);
  });
});

describe("reply text cannot close on an unescaped prose quote (#681)", () => {
  /**
   * Tokenizers merge ` "` and `:"` into one token. Under the generic
   * string rule that token is a legal close, so a reply quoting a word
   * (`stored in memory: "x"`) ended at `memory:`, `}}]` followed, and the
   * truncated reply parsed as a valid call with stop:true. The reply text
   * may not close right after a soft character (space, `:`, `(`, `[`,
   * `{`, `=`, `,`), so the merged token is no longer a way out.
   */
  const REPLY = (text: string, extra = ""): string =>
    `[{"tool":"reply","args":{"text":"${text}"${extra}}}]`;
  const TRAPS = [
    "These notes are stored in memory:",
    "These ensure my ",
    "see (",
    "set x=",
    "first,",
    "a [",
    "a {",
    "a: ",
    "",
  ];
  const CLEAN = [
    "Hello world.",
    'He said \\"hi\\".',
    'say \\"hi\\"',
    "list:\\n",
    "a: b",
    "a (b) [c] {d} e=f, g",
  ];

  const grammars = async (): Promise<Array<[string, string]>> => {
    const plain = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    const qwen = await buildGrammar(QWEN_THINK_PROFILE);
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE);
    const names = ["os.fs.read", "os.fs.write", "os.shell.run", "finish"];
    return [
      ["plain", plain],
      ["qwen", withoutReasoningPrelude(qwen)],
      ["gemma", withoutReasoningPrelude(gemma)],
      ["plain per-request", buildGrammarForTools(plain, names)],
      ["qwen per-request", buildGrammarForTools(withoutReasoningPrelude(qwen), names)],
      ["gemma per-request", buildGrammarForTools(withoutReasoningPrelude(gemma), names)],
    ];
  };

  it("rejects a reply whose text closes right after a soft character", async () => {
    for (const [id, grammar] of await grammars()) {
      for (const text of TRAPS) {
        expect(gbnfAccepts(grammar, "root", REPLY(text)), `${id} ${text}`).toBe(
          false,
        );
      }
    }
  });

  it("accepts clean text, escaped quotes inside and at the end, a trailing \\n, attachments and batches", async () => {
    for (const [id, grammar] of await grammars()) {
      for (const text of CLEAN) {
        expect(gbnfAccepts(grammar, "root", REPLY(text)), `${id} ${text}`).toBe(
          true,
        );
      }
      for (const accepted of [
        REPLY("here", ',"attachments":["/tmp/a b "]'),
        REPLY("x", ' , "attachments" : [] '),
        '[ {"tool" : "reply" , "args" : { "text" : "ok" } } ]',
        '[{"tool":"os.fs.read","args":{"path":"a"}},{"tool":"reply","args":{"text":"ok"}}]',
      ]) {
        expect(gbnfAccepts(grammar, "root", accepted), `${id} ${accepted}`).toBe(
          true,
        );
      }
    }
  });

  it("leaves other tools on the generic string: content may end in `:` or a space", async () => {
    for (const [id, grammar] of await grammars()) {
      for (const call of [
        '[{"tool":"os.fs.write","args":{"path":"a.py","content":"def f():"}}]',
        '[{"tool":"os.shell.run","args":{"cmd":"ls "}}]',
      ]) {
        expect(gbnfAccepts(grammar, "root", call), `${id} ${call}`).toBe(true);
      }
    }
  });

  it("guards the finish summary the same way: no close right after a soft character", async () => {
    const FINISH = (summary: string, extra = ""): string =>
      `[{"tool":"finish","args":{"summary":"${summary}"${extra}}}]`;
    for (const [id, grammar] of await grammars()) {
      for (const text of TRAPS) {
        expect(gbnfAccepts(grammar, "root", FINISH(text)), `${id} ${text}`).toBe(false);
        // The optional `text` is prose as well and shares the rule.
        expect(gbnfAccepts(grammar, "root", FINISH("ok", `,"text":"${text}"`)), `${id} text ${text}`).toBe(false);
      }
      for (const text of CLEAN) {
        expect(gbnfAccepts(grammar, "root", FINISH(text)), `${id} ${text}`).toBe(true);
      }
      expect(gbnfAccepts(grammar, "root", FINISH("Done.", ',"text":"Bye."')), id).toBe(true);
      expect(gbnfAccepts(grammar, "root", FINISH("Done.", ' , "text" : "Bye." ')), id).toBe(true);
    }
  });

  it("makes finish args strict: summary first, optional text, nothing else", async () => {
    for (const [id, grammar] of await grammars()) {
      for (const bad of [
        '[{"tool":"finish","args":{}}]',
        '[{"tool":"finish","args":{"summary":""}}]',
        '[{"tool":"finish","args":{"text":"x"}}]',
        '[{"tool":"finish","args":{"text":"x","summary":"y"}}]',
        '[{"tool":"finish","args":{"summary":"x","format":"md"}}]',
        '[{"tool":"finish","args":{"summary":5}}]',
      ]) {
        expect(gbnfAccepts(grammar, "root", bad), `${id} ${bad}`).toBe(false);
      }
      // The generic branch cannot carry `finish` around the guarded rule.
      expect(
        gbnfAccepts(grammar, "other-call", '{"tool":"finish","args":{"summary":"my "}}'),
        id,
      ).toBe(false);
    }
  });

  it("keeps F37 in the finish summary under gemma and qwen", async () => {
    for (const profile of [GEMMA4_THINK_PROFILE, QWEN_THINK_PROFILE]) {
      const base = await buildGrammar(profile);
      for (const grammar of [base, buildGrammarForTools(base, ["finish"])]) {
        expect(gbnfAccepts(grammar, "finish-args", '{"summary":"x <|channel> y"}'), profile.id).toBe(false);
        expect(gbnfAccepts(grammar, "finish-args", '{"summary":"a: "}'), profile.id).toBe(false);
        expect(gbnfAccepts(grammar, "finish-args", '{"summary":"a<b, a|b, <b>"}'), profile.id).toBe(true);
      }
    }
  });

  // ATO-2007: a note's `content` is durable prose too. Under
  // `required-string` the merged `:"` token closed it at `Preferred mode: `.
  it("guards the memory.notes.store content the same way, under every profile and per request", async () => {
    const NOTE = (content: string, extra = ""): string =>
      `[{"tool":"memory.notes.store","args":{"content":"${content}"${extra}}}]`;
    const variants: Array<[string, string]> = [];
    for (const profile of [PLAIN_INSTRUCT_PROFILE, QWEN_THINK_PROFILE, GEMMA4_THINK_PROFILE]) {
      const base = withoutReasoningPrelude(await buildGrammar(profile));
      variants.push([profile.id, base]);
      variants.push([`${profile.id} per-request`, buildGrammarForTools(base, ["memory.notes.store", "os.fs.read"])]);
    }
    for (const [id, grammar] of variants) {
      expect(grammar, id).toMatch(/^notes-store-call ::= .*"\\"content\\"" ws ":" ws reply-text /m);
      for (const text of [...TRAPS, "Preferred mode: "]) {
        expect(gbnfAccepts(grammar, "root", NOTE(text)), `${id} ${text}`).toBe(false);
      }
      for (const text of [...CLEAN, "Uses tabs.", "Preferred mode: dark"]) {
        expect(gbnfAccepts(grammar, "root", NOTE(text)), `${id} ${text}`).toBe(true);
      }
      expect(gbnfAccepts(grammar, "root", NOTE("Prefer pnpm", ',"tags":["prefs"]')), id).toBe(true);
      expect(gbnfAccepts(grammar, "root", NOTE("", ',"tags":["prefs"]')), id).toBe(false);
    }
    for (const profile of [GEMMA4_THINK_PROFILE, QWEN_THINK_PROFILE]) {
      const grammar = withoutReasoningPrelude(await buildGrammar(profile));
      expect(gbnfAccepts(grammar, "root", NOTE("x <|channel> y")), profile.id).toBe(false);
      expect(gbnfAccepts(grammar, "root", NOTE("a<b, a|b, <div>")), profile.id).toBe(true);
    }
  });

  it("makes reply args strict: text first, optional attachments, nothing else", async () => {
    for (const [id, grammar] of await grammars()) {
      for (const bad of [
        '[{"tool":"reply","args":{"text":"x","format":"md"}}]',
        '[{"tool":"reply","args":{"attachments":["a"],"text":"x"}}]',
        '[{"tool":"reply","args":{"text":5}}]',
        '[{"tool":"reply","args":{}}]',
      ]) {
        expect(gbnfAccepts(grammar, "root", bad), `${id} ${bad}`).toBe(false);
      }
      // The generic branch cannot carry `reply` around the guarded rule.
      expect(
        gbnfAccepts(grammar, "other-call", '{"tool":"reply","args":{"text":"my "}}'),
        id,
      ).toBe(false);
    }
  });

  it("keeps F37 in the reply body under gemma and qwen: no <| or |> (bar the ATO-800 pipe), and still no close after a soft char", async () => {
    for (const profile of [GEMMA4_THINK_PROFILE, QWEN_THINK_PROFILE]) {
      const base = await buildGrammar(profile);
      for (const grammar of [base, buildGrammarForTools(base, [])]) {
        for (const bad of [
          "x <|channel> y",
          "<channel|>",
          "a<|",
          "|>a",
          "<<|c",
          "||>",
          "a|>",
          "a ||>",
          "a <|",
          "a: ",
        ]) {
          expect(
            gbnfAccepts(grammar, "reply-text", `"${bad}"`),
            `${profile.id} ${bad}`,
          ).toBe(false);
        }
        for (const good of ["a<b, a|b, <b>", "a <", "a |", "<>", "|<", "a<<b>>c||d", "x: <b>"]) {
          expect(
            gbnfAccepts(grammar, "reply-text", `"${good}"`),
            `${profile.id} ${good}`,
          ).toBe(true);
        }
      }
    }
    // The plain profile's reply body is not F37-hardened, like its strings.
    const plain = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(gbnfAccepts(plain, "reply-text", '"x <|channel> y"')).toBe(true);
  });

  it("holds in a whole gemma completion: the trap is refused after the prelude", async () => {
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE);
    const completion = (text: string): string =>
      `<|channel>thought\nanswer<channel|>\n${REPLY(text)}`;
    expect(gbnfAccepts(gemma, "root", completion("Saved."))).toBe(true);
    expect(gbnfAccepts(gemma, "root", completion("stored in memory:"))).toBe(false);
  });
});

describe("the pipe operator after whitespace under a reasoning profile (ATO-800)", () => {
  /**
   * F37 took `|>` out of every string, so a thinking model could not
   * write `x |> f` (Elixir, F#, OCaml, R, Hack) and rewrote it as `| >`.
   * Every control marker has a name character before its `|>`, so the
   * grammar now admits `|>` right after a space or an escaped newline,
   * tab or carriage return, and nowhere else.
   */
  const PIPES = [
    "x |> f",
    "x |> f |> g",
    "list\\n  |> Enum.map(&f/1)\\n  |> Enum.sum()",
    "a\\n|> b",
    "a\\r\\n|> b",
    "a\\t|> b",
    " |>",
    "| |>",
    "x |>",
  ];
  const MARKERS = [
    "<channel|>",
    "turn|>",
    "<turn|>",
    "<|im_end|>",
    "a|>b",
    "|>a",
    "a ||>",
    "a\\n||>",
    "x <|channel>",
    "a <|",
    // An escaped backslash followed by `n` is not a newline.
    "a\\\\n|>",
    // A `\u0020` escape is not a pipe seam: only a literal space counts.
    "a\\u0020|>",
  ];

  it("admits ` |>` in a string and keeps every marker out, under gemma and qwen", async () => {
    for (const profile of [GEMMA4_THINK_PROFILE, QWEN_THINK_PROFILE]) {
      const base = await buildGrammar(profile);
      for (const grammar of [base, buildGrammarForTools(base, ["os.fs.write"])]) {
        for (const good of PIPES) {
          expect(gbnfAccepts(grammar, "string", `"${good}"`), `${profile.id} ${good}`).toBe(
            true,
          );
        }
        for (const bad of MARKERS) {
          expect(gbnfAccepts(grammar, "string", `"${bad}"`), `${profile.id} ${bad}`).toBe(
            false,
          );
        }
      }
    }
  });

  it("admits ` |>` in the reply text and keeps markers and the #681 quote trap out", async () => {
    for (const profile of [GEMMA4_THINK_PROFILE, QWEN_THINK_PROFILE]) {
      const base = await buildGrammar(profile);
      for (const grammar of [base, buildGrammarForTools(base, [])]) {
        for (const good of [...PIPES.filter((p) => !p.startsWith(" ")), "list:\\n"]) {
          expect(gbnfAccepts(grammar, "reply-text", `"${good}"`), `${profile.id} ${good}`).toBe(
            true,
          );
        }
        for (const bad of [
          ...MARKERS,
          // #681: still no close right after a soft character, the pipe's
          // own space included.
          "x |> ",
          "pipe it: ",
          "a ",
          "",
        ]) {
          expect(gbnfAccepts(grammar, "reply-text", `"${bad}"`), `${profile.id} ${bad}`).toBe(
            false,
          );
        }
      }
    }
  });

  it("writes an Elixir pipeline in a whole gemma completion while the live corruption stays out", async () => {
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE);
    const write = (content: string): string =>
      `<|channel>thought\nwrite it<channel|>\n[{"tool":"os.fs.write","args":{"path":"pipe.exs","content":${JSON.stringify(content)}}}]`;
    expect(
      gbnfAccepts(gemma, "root", write("def total(xs) do\n  xs\n  |> Enum.map(&(&1 * 2))\n  |> Enum.sum()\nend\n")),
    ).toBe(true);
    expect(gbnfAccepts(gemma, "root", write("x |> f<channel|>"))).toBe(false);
    expect(gbnfAccepts(gemma, "root", write("x |> f\n<|channel>thought"))).toBe(false);
  });

  it("leaves the plain profile byte-identical: its strings were never hardened", async () => {
    const plain = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(plain).not.toContain("str-after-ws");
    expect(gbnfAccepts(plain, "string", '"x |> f"')).toBe(true);
  });
});

describe("buildGrammar", () => {
  it("keeps the plain instruct grammar pinned to the array-only root", async () => {
    const grammar = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(grammar).toContain("root ::= tool-call-array");
    expect(grammar).toContain("tool-call-array");
    expect(grammar).not.toContain("think-prelude ::= think-body");
  });

  // GBNF masks EOG until the whole root is satisfied, so any unbounded
  // rule is an infinite legal move for a stuck sampler. `ws` appears at
  // ~10 seams inside the JSON body; unbounded it produced a silent
  // newline-until-n_predict hang that surfaced nothing to the UI.
  it("bounds the shared whitespace rule so it cannot loop forever", async () => {
    for (const profile of [
      PLAIN_INSTRUCT_PROFILE,
      QWEN_THINK_PROFILE,
      GEMMA4_THINK_PROFILE,
    ]) {
      const grammar = await buildGrammar(profile);
      const ws = grammar.match(/^ws ::= .*$/m);
      expect(ws, profile.id).not.toBeNull();
      expect(ws![0], profile.id).toMatch(/\{0,\d+\}\s*$/);
      expect(ws![0], profile.id).not.toMatch(/\*\s*$/);
    }
  });

  it("builds a qwen think grammar with a think prelude routed into the array", async () => {
    const grammar = await buildGrammar(QWEN_THINK_PROFILE);
    expect(grammar).toContain("root ::= think-prelude tool-call-array");
    expect(grammar).toContain(
      'think-prelude ::= think-body "</think>" prelude-trail-ws',
    );
    // The default budget is 0 (config v78), so the body is the unbounded
    // greedy fragment; the bounded `think-char` form is pinned in the
    // reasoning budget block below.
    expect(grammar).toContain('think-fragment ::= [^<]+ | "<" [^/]');
  });

  it("builds a gemma 4 grammar with a channel prelude that forces the model-emitted open tag", async () => {
    const grammar = await buildGrammar(GEMMA4_THINK_PROFILE);
    expect(grammar).toContain("root ::= channel-prelude tool-call-array");
    // The model emits its own `<|channel>thought\n` opener (no prompt
    // prefill), so the prelude leads with the open sentinel literal.
    expect(grammar).toContain(
      'channel-prelude ::= "<|channel>thought\\n" channel-body "<channel|>" prelude-trail-ws',
    );
    expect(grammar).toContain('channel-fragment ::= [^<]+ | "<" [^c]');
  });

  it("bounds the whitespace between the reasoning-close sentinel and the tool-call array", async () => {
    // Pinned anti-degenerate-loop guard: small reasoning-capable models
    // (Gemma 4 26B-A4B in particular) used to slide into an unbounded
    // whitespace tail after `<channel|>` because the global `ws` rule is
    // `[ \t\n\r]*`. We now route the trailing seam through a bounded
    // `prelude-trail-ws ::= ( [ \t\n\r] ){0,8}` rule so the sampler must
    // converge on `[` within at most eight whitespace tokens.
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE);
    expect(gemma).toContain("prelude-trail-ws ::= ( [ \\t\\n\\r] ){0,8}");
    expect(gemma).not.toMatch(
      /^channel-prelude ::= channel-body "<channel\|>" ws$/m,
    );

    const qwen = await buildGrammar(QWEN_THINK_PROFILE);
    expect(qwen).toContain("prelude-trail-ws ::= ( [ \\t\\n\\r] ){0,8}");
    expect(qwen).not.toMatch(/^think-prelude ::= think-body "<\/think>" ws$/m);
  });

  it("does not introduce a prelude-trail-ws rule for plain-instruct profiles", async () => {
    const grammar = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(grammar).not.toContain("prelude-trail-ws");
  });

  it("keeps browser-tool in the tool-name rule by default", async () => {
    const grammar = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(grammar).toMatch(/^tool-name ::= .*\bbrowser-tool\b/m);
  });

  it("strips browser-tool from the tool-name rule when browserEnabled is false", async () => {
    const grammar = await buildGrammar(PLAIN_INSTRUCT_PROFILE, undefined, {
      browserEnabled: false,
    });
    const toolNameLine = grammar
      .split("\n")
      .find((line) => line.startsWith("tool-name ::="));
    expect(toolNameLine).toBeDefined();
    expect(toolNameLine).not.toContain("browser-tool");
    // Sibling alternatives survive and the alternation stays well-formed.
    expect(toolNameLine).toContain("os-tool");
    expect(toolNameLine).not.toMatch(/\|\s*\|/);
    expect(toolNameLine).not.toMatch(/::=\s*\|/);
  });
});

describe("the reasoning budget (F49)", () => {
  const CALL = '[{"tool":"os.fs.list","args":{"path":"."}}]';
  const QWEN = (body: string): string => `${body}</think>\n${CALL}`;
  const GEMMA = (body: string): string =>
    `<|channel>thought\n${body}<channel|>\n${CALL}`;

  it("leaves the think prelude unbounded at the default budget (0 since config v78)", async () => {
    const qwen = await buildGrammar(QWEN_THINK_PROFILE);
    expect(qwen).toContain("think-body ::= think-fragment*");
    expect(qwen).not.toMatch(/think-char\{0,\d+\}/);
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE);
    expect(gemma).toContain("channel-body ::= channel-fragment*");
  });

  it("bounds the think prelude at the full configured budget, chained under llama.cpp's 1,999-repeat GBNF limit (#600, ATO-607)", async () => {
    const qwen = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 1500,
    });
    // 1,500 tokens = 6,000 chars: three full 1,999 links and a tail of 3.
    expect(qwen).toContain("think-body ::= think-char{0,1998} | think-char{1999} think-body-2");
    expect(qwen).toContain("think-body-4 ::= think-char{0,3}");
    expect(qwen).not.toContain("think-char{0,1999}");
    expect(qwen).toContain(
      'think-char ::= [^<] | "<" [^/] | "</" [^t] | "</t" [^h] | "</th" [^i] | "</thi" [^n] | "</thin" [^k] | "</think" [^>]',
    );
    expect(qwen).toContain(
      'think-prelude ::= think-body "</think>" prelude-trail-ws',
    );
    expect(qwen).not.toContain("think-fragment");
    // Gemma's channel prelude is bounded the same way.
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 1500,
    });
    expect(gemma).toContain("channel-body ::= channel-char{0,1998} | channel-char{1999} channel-body-2");
    expect(gemma).toContain("channel-body-4 ::= channel-char{0,3}");
    expect(gemma).toContain('channel-char ::= [^<] | "<" [^c]');
    expect(gemma).not.toContain("channel-fragment");
  });

  it("admits a body up to the bound and refuses one past it — the only way out is the sentinel", async () => {
    // Two tokens = eight characters, small enough to read.
    const qwen = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 2,
    });
    expect(qwen).toContain("think-body ::= think-char{0,8}");
    expect(gbnfAccepts(qwen, "root", QWEN(""))).toBe(true);
    expect(gbnfAccepts(qwen, "root", QWEN("12345678"))).toBe(true);
    expect(gbnfAccepts(qwen, "root", QWEN("123456789"))).toBe(false);
    // A `<`-led unit spans its whole prefix: `<b` is one unit, `</t` one.
    expect(gbnfAccepts(qwen, "root", QWEN("a<b</tc<d"))).toBe(true);
    // Reasoning text that merely resembles the sentinel is still body.
    expect(gbnfAccepts(qwen, "root", QWEN("</thinx"))).toBe(true);
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 2,
    });
    expect(gbnfAccepts(gemma, "root", GEMMA("12345678"))).toBe(true);
    expect(gbnfAccepts(gemma, "root", GEMMA("123456789"))).toBe(false);
  });

  it("keeps the unbounded form when the budget is 0", async () => {
    const qwen = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 0,
    });
    expect(qwen).toContain("think-body ::= think-fragment*");
    expect(qwen).toContain('think-fragment ::= [^<]+ | "<" [^/]');
    expect(qwen).not.toMatch(/think-char\{0,\d+\}/);
    // Longer than any small bound the tests above use; the test matcher
    // is quadratic in the body, so this stays short.
    expect(gbnfAccepts(qwen, "root", QWEN("x".repeat(300)))).toBe(true);
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 0,
    });
    expect(gemma).toContain("channel-body ::= channel-fragment*");
  });

  it("keeps the string small — llama.cpp expands {0,N} server-side, the request does not carry it", async () => {
    const bounded = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 1500,
    });
    expect(bounded).toContain("think-body-4 ::= think-char{0,3}");
    const unbounded = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 0,
    });
    // Four chained body rules, about 70 bytes each.
    expect(Math.abs(bounded.length - unbounded.length)).toBeLessThan(512);
    // A loose sanity ceiling, not a runtime limit: neither llama.cpp nor our
    // request code caps grammar size. The F49 guard is the bounded vs
    // unbounded delta above and the ceiling delta below; this number only
    // grows with the tool rules.
    expect(bounded.length).toBeLessThan(20 * 1024);
    // The config ceiling, 32,768 tokens: 66 body rules, still a few KB.
    const ceiling = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 32768,
    });
    expect(ceiling).toContain("think-body-66 ::= think-char{0,1137}");
    expect(ceiling).not.toContain("think-body-67");
    expect(ceiling.length - unbounded.length).toBeLessThan(8 * 1024);
  });

  it("admits a 1,500-token body in full and refuses one character past it (ATO-607)", async () => {
    const qwen = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 1500,
    });
    expect(gbnfAccepts(qwen, "root", QWEN("x".repeat(2000)))).toBe(true);
    expect(gbnfAccepts(qwen, "root", QWEN("x".repeat(6000)))).toBe(true);
    expect(gbnfAccepts(qwen, "root", QWEN("x".repeat(6001)))).toBe(false);
    // The final step lifts the whole chain.
    expect(gbnfAccepts(withUnboundedReasoningPrelude(qwen), "root", QWEN("x".repeat(6001)))).toBe(true);
  });

  it("withUnboundedReasoningPrelude lifts the bound for the final step and touches nothing else", async () => {
    const base = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 2,
    });
    const lifted = withUnboundedReasoningPrelude(base);
    expect(lifted).toContain("think-body ::= think-char*");
    expect(lifted).not.toContain("think-char{0,8}");
    expect(gbnfAccepts(lifted, "root", QWEN("123456789"))).toBe(true);
    const baseLines = base.split("\n");
    const liftedLines = lifted.split("\n");
    expect(liftedLines.length).toBe(baseLines.length);
    for (let i = 0; i < baseLines.length; i += 1) {
      if (!baseLines[i]!.startsWith("think-body ::=")) {
        expect(liftedLines[i]).toBe(baseLines[i]);
      }
    }
    // Same for gemma; a `reply`/`finish` step is never cut mid-thought.
    const gemma = await buildGrammar(GEMMA4_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 2,
    });
    expect(withUnboundedReasoningPrelude(gemma)).toContain(
      "channel-body ::= channel-char*",
    );
  });

  it("withUnboundedReasoningPrelude and withoutReasoningPrelude are the identity where there is nothing to change", async () => {
    const plain = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(withUnboundedReasoningPrelude(plain)).toBe(plain);
    expect(withoutReasoningPrelude(plain)).toBe(plain);
    const unbounded = await buildGrammar(QWEN_THINK_PROFILE, undefined, {
      reasoningBudgetTokens: 0,
    });
    expect(withUnboundedReasoningPrelude(unbounded)).toBe(unbounded);
  });

  it("withoutReasoningPrelude gives thinking: off the plain root — the completion starts on the call", async () => {
    const base = await buildGrammar(QWEN_THINK_PROFILE);
    const plainRoot = withoutReasoningPrelude(base);
    expect(plainRoot).toMatch(/^root ::= tool-call-array$/m);
    expect(plainRoot).not.toMatch(/^root ::= think-prelude/m);
    expect(gbnfAccepts(plainRoot, "root", CALL)).toBe(true);
    expect(gbnfAccepts(plainRoot, "root", QWEN("thoughts"))).toBe(false);
    // The F37 string hardening of the reasoning profile survives.
    expect(plainRoot).toContain("chars ::= str-neutral");
  });

  it("the per-request tool-name rewrite works on both variants", async () => {
    const base = await buildGrammar(QWEN_THINK_PROFILE);
    for (const variant of [
      withUnboundedReasoningPrelude(base),
      withoutReasoningPrelude(base),
    ]) {
      const narrowed = buildGrammarForTools(variant, ["finish"]);
      expect(grammarToolNames(narrowed)).toEqual(["finish", "reply"]);
      // the rewrite touches tool-name and, for the shell branch, tool-call
      const strip = (g: string): string => g.replace(/^tool-name ::= .*$/m, "").replace(/^tool-call ::= .*$/m, "");
      expect(strip(narrowed)).toBe(strip(variant));
      expect(narrowed).toMatch(/^tool-call ::= reply-call \| finish-call$/m);
    }
  });
});

describe("fusion.delegate in the local-model grammar", () => {
  /**
   * The grammar is the local model's ENTIRE vocabulary of tool names: a
   * name that is not in it cannot be sampled, whatever the catalog says.
   *
   * This went unnoticed for as long as the orchestrator was always a
   * cloud provider, which carries a native `tools` payload and no
   * grammar. The moment the legs swap and a local model orchestrates,
   * the one tool the whole mode depends on was the one it could not
   * emit: the trace shows it reasoning "I need to call fusion.delegate"
   * and then emitting `finish`, reporting a fan-out that never ran.
   */
  it("admits the fan-out a local orchestrator has to call", async () => {
    for (const profile of [
      PLAIN_INSTRUCT_PROFILE,
      QWEN_THINK_PROFILE,
      GEMMA4_THINK_PROFILE,
    ]) {
      const grammar = await buildGrammar(profile);
      const toolName =
        grammar.split("\n").find((l) => l.startsWith("tool-name ::=")) ?? "";
      expect(toolName, profile.id).toContain("fusion-tool");
      expect(grammar, profile.id).toMatch(
        /^fusion-tool ::= "\\"fusion\.delegate\\""$/m,
      );
    }
  });

  it("keeps it out of the browser rule, so disabling the browser cannot take it away", async () => {
    const grammar = await buildGrammar(PLAIN_INSTRUCT_PROFILE, undefined, {
      browserEnabled: false,
    });
    const toolName =
      grammar.split("\n").find((l) => l.startsWith("tool-name ::=")) ?? "";
    expect(toolName).toContain("fusion-tool");
    expect(toolName).not.toContain("browser-tool");
  });
});

describe("verify.* in the local-model grammar", () => {
  it("admits both verification tools, so a local orchestrator can review a fan-out", async () => {
    for (const profile of [
      PLAIN_INSTRUCT_PROFILE,
      QWEN_THINK_PROFILE,
      GEMMA4_THINK_PROFILE,
    ]) {
      const grammar = await buildGrammar(profile);
      const toolName =
        grammar.split("\n").find((l) => l.startsWith("tool-name ::=")) ?? "";
      expect(toolName, profile.id).toContain("verify-tool");
      const rule =
        grammar.split("\n").find((l) => l.startsWith("verify-tool ::=")) ?? "";
      expect(rule, profile.id).toContain('"syntax"');
      expect(rule, profile.id).toContain('"run"');
    }
  });
});

describe("os-tool names the local-model grammar admits", () => {
  it("includes the agent's e-mail tools — a descriptor the grammar cannot emit is a tool local models cannot call", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve } = require("node:path") as typeof import("node:path");
    const grammar = readFileSync(
      resolve(__dirname, "../../../grammars/tool-call.gbnf"),
      "utf8",
    );
    const osToolLine =
      grammar.split("\n").find((l) => l.startsWith("os-tool ::=")) ?? "";
    for (const name of ["email.inbox", "email.send", "notify"]) {
      expect(osToolLine).toContain(`"${name}"`);
    }
    // `os.web.fetch` has its own branch (ATO-1114), with a required `url`.
    expect(
      gbnfAccepts(grammar, "root", '[{"tool":"os.web.fetch","args":{"url":"https://example.com"}}]'),
    ).toBe(true);
  });

  it("includes os.fs.restore — the undo the replace guard's note tells the model to call", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve } = require("node:path") as typeof import("node:path");
    const grammar = readFileSync(
      resolve(__dirname, "../../../grammars/tool-call.gbnf"),
      "utf8",
    );
    const osToolLine =
      grammar.split("\n").find((l) => l.startsWith("os-tool ::=")) ?? "";
    expect(osToolLine).toContain('"fs.restore"');
    expect(
      gbnfAccepts(
        grammar,
        "root",
        '[{"tool":"os.fs.restore","args":{"path":"sales.csv"}}]',
      ),
    ).toBe(true);
  });

  it("includes os.fs.move, single and batched — the shell-free way to sort files (#602)", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve } = require("node:path") as typeof import("node:path");
    const grammar = readFileSync(
      resolve(__dirname, "../../../grammars/tool-call.gbnf"),
      "utf8",
    );
    // Its own branch since ATO-1114: `{}` is gone, both forms stay.
    expect(grammar).toMatch(/^tool-call ::= .*\bfs-move-call\b/m);
    expect(
      gbnfAccepts(
        grammar,
        "root",
        '[{"tool":"os.fs.move","args":{"from":"C:\\\\Users\\\\me\\\\Q1 report.pdf","to":"C:\\\\Users\\\\me\\\\Reports 2026\\\\"}}]',
      ),
    ).toBe(true);
    expect(
      gbnfAccepts(
        grammar,
        "root",
        '[{"tool":"os.fs.move","args":{"moves":[{"from":"a.pdf","to":"Docs/"},{"from":"b.jpg","to":"Images/"}]}}]',
      ),
    ).toBe(true);
  });

  it("includes os.fs.write_pptx, so a local model can build a deck (ATO-537)", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve } = require("node:path") as typeof import("node:path");
    const grammar = readFileSync(
      resolve(__dirname, "../../../grammars/tool-call.gbnf"),
      "utf8",
    );
    const osToolLine =
      grammar.split("\n").find((l) => l.startsWith("os-tool ::=")) ?? "";
    expect(osToolLine).toContain('"fs.write_pptx"');
    expect(
      gbnfAccepts(
        grammar,
        "root",
        '[{"tool":"os.fs.write_pptx","args":{"path":"deck.pptx","slides":[{"title":"Hello","bullets":["One","  Two"],"notes":"Say hi"}]}}]',
      ),
    ).toBe(true);
  });

  it("includes the git WRITE tools, not just the read half", () => {
    // Same class of bug as the missing `fusion.delegate`: the local-first
    // git tools were registered and described, and the grammar still only
    // named the read half — so a local model could inspect a repository
    // and never commit to one, with nothing in the logs saying why.
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve } = require("node:path") as typeof import("node:path");
    const grammar = readFileSync(
      resolve(__dirname, "../../../grammars/tool-call.gbnf"),
      "utf8",
    );
    const osToolLine =
      grammar.split("\n").find((l) => l.startsWith("os-tool ::=")) ?? "";
    for (const name of [
      "git.init",
      "git.add",
      "git.commit",
      "git.checkout",
      "git.clone",
      "git.remote",
      "git.fetch",
      "git.pull",
      "git.push",
    ]) {
      expect(osToolLine, name).toContain(`"${name}"`);
    }
  });
});

describe("buildGrammarForTools — the per-request grammar", () => {
  /**
   * The grammar travels with each request and is not part of the
   * KV-cached prefix, so a step can shrink the sampler's vocabulary
   * without touching the prompt. The rewrite must be surgical: one rule
   * replaced, every other byte identical, so the reasoning prelude and
   * the JSON body rules the profile invariants pin are untouched.
   */
  it("replaces only the tool-name rule and leaves every other line byte-identical", async () => {
    for (const profile of [
      PLAIN_INSTRUCT_PROFILE,
      QWEN_THINK_PROFILE,
      GEMMA4_THINK_PROFILE,
    ]) {
      const base = await buildGrammar(profile);
      const narrowed = buildGrammarForTools(base, ["os.git.status", "reply"]);
      const baseLines = base.split("\n");
      const narrowedLines = narrowed.split("\n");
      expect(narrowedLines.length, profile.id).toBe(baseLines.length);
      for (let i = 0; i < baseLines.length; i += 1) {
        if (baseLines[i]!.startsWith("tool-name ::=")) {
          // `reply` has its own branch (#681): `tool-name` lists the rest.
          expect(narrowedLines[i], profile.id).toBe(
            'tool-name ::= "\\"os.git.status\\""',
          );
        } else if (baseLines[i]!.startsWith("tool-call ::=")) {
          // No tool with a dedicated branch is in this set, so those branches are dropped.
          expect(narrowedLines[i], profile.id).toBe("tool-call ::= reply-call | other-call");
        } else {
          expect(narrowedLines[i], profile.id).toBe(baseLines[i]);
        }
      }
      expect(grammarToolNames(narrowed), profile.id).toEqual([
        "os.git.status",
        "reply",
      ]);
    }
  });

  it("sorts and deduplicates, so the same set is the same bytes whatever the order", async () => {
    const base = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    const a = buildGrammarForTools(base, ["reply", "os.fs.write", "os.fs.read"]);
    const b = buildGrammarForTools(base, [
      "os.fs.read",
      "os.fs.read",
      "reply",
      "os.fs.write",
    ]);
    expect(a).toBe(b);
    expect(grammarToolNames(a)).toEqual(["os.fs.read", "os.fs.write", "reply"]);
  });

  it("is cached by the sorted name list — the second build is the same string", async () => {
    const base = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    const first = buildGrammarForTools(base, ["finish", "reply"]);
    const second = buildGrammarForTools(base, ["reply", "finish"]);
    // Reference equality: the cache handed back the same object.
    expect(second).toBe(first);
  });

  it("always keeps reply — a grammar with no exit would trap the step", async () => {
    const base = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    const finish = buildGrammarForTools(base, ["finish"]);
    expect(grammarToolNames(finish)).toEqual(["finish", "reply"]);
    // `finish` has its own branch (#681), so no generic branch is left.
    expect(finish).toMatch(/^tool-call ::= reply-call \| finish-call$/m);
    expect(gbnfAccepts(finish, "root", '[{"tool":"reply","args":{"text":"ok"}}]')).toBe(true);
    expect(gbnfAccepts(finish, "root", '[{"tool":"finish","args":{"summary":"ok"}}]')).toBe(true);
    expect(gbnfAccepts(finish, "root", '[{"tool":"os.fs.read","args":{"path":"a"}}]')).toBe(false);
    // Reply alone: the generic branch is dropped (an empty `tool-name`
    // alternation is not valid GBNF), and `[]` / `["reply"]` are one set.
    for (const names of [[], ["reply"]]) {
      const only = buildGrammarForTools(base, names);
      expect(grammarToolNames(only), JSON.stringify(names)).toEqual(["reply"]);
      expect(only, JSON.stringify(names)).toMatch(/^tool-call ::= reply-call$/m);
      expect(gbnfAccepts(only, "root", '[{"tool":"reply","args":{"text":"ok"}}]')).toBe(true);
      expect(gbnfAccepts(only, "root", '[{"tool":"finish","args":{"summary":"ok"}}]')).toBe(false);
    }
    expect(buildGrammarForTools(base, ["reply"])).toBe(
      buildGrammarForTools(base, []),
    );
  });

  it("keeps reply in tool-name for a base without the reply branch (an older grammar)", () => {
    const legacy = buildGrammarForTools("tool-name ::= old\n", ["b", "a"]);
    expect(legacy).toContain('tool-name ::= "\\"a\\"" | "\\"b\\"" | "\\"reply\\""');
    expect(grammarToolNames(legacy)).toEqual(["a", "b", "reply"]);
  });

  it("keeps the profile/grammar invariants: the prelude root survives the rewrite", async () => {
    const { checkProfileGrammarAligned } = await import(
      "../profile-invariants.js"
    );
    for (const profile of [
      PLAIN_INSTRUCT_PROFILE,
      QWEN_THINK_PROFILE,
      GEMMA4_THINK_PROFILE,
    ]) {
      const base = await buildGrammar(profile);
      const narrowed = buildGrammarForTools(base, ["reply", "finish"]);
      expect(checkProfileGrammarAligned(profile, narrowed), profile.id).toEqual(
        [],
      );
    }
  });

  it("reports null for the static base grammar, whose rule is made of sub-rules", async () => {
    const base = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    expect(grammarToolNames(base)).toBeNull();
  });
});

describe("os.shell.run cannot be called with empty args", () => {
  /**
   * Under the generic `object` rule `{"tool":"os.shell.run","args":{}}` was
   * legal, and small local models took that way out instead of writing the
   * command they had just planned (Nemotron 3.5 Bolt E4B, 23.10.2026: the
   * call failed, the script never ran, the turn ended without its file).
   * The shell has its own branch: `cmd` first, a non-empty string.
   */
  const EMPTY = '[{"tool":"os.shell.run","args":{}}]';
  const EMPTY_CMD = '[{"tool":"os.shell.run","args":{"cmd":""}}]';
  const CMD = '[{"tool":"os.shell.run","args":{"cmd":"python3","args":["extract.py"]}}]';
  const CMD_ONLY = '[{"tool":"os.shell.run","args":{"cmd":"ls -la"}}]';

  it("rejects empty args and an empty cmd, and accepts a real command", async () => {
    const plain = buildGrammarForTools(await buildGrammar(PLAIN_INSTRUCT_PROFILE), ["os.shell.run", "os.fs.read"]);
    expect(gbnfAccepts(plain, "root", EMPTY)).toBe(false);
    expect(gbnfAccepts(plain, "root", EMPTY_CMD)).toBe(false);
    expect(gbnfAccepts(plain, "root", CMD)).toBe(true);
    expect(gbnfAccepts(plain, "root", CMD_ONLY)).toBe(true);
    // reasoning profiles share the branch; their roots start with a thought, so check the args rule itself
    for (const profile of [QWEN_THINK_PROFILE, GEMMA4_THINK_PROFILE]) {
      const g = await buildGrammar(profile);
      expect(gbnfAccepts(g, "shell-args", "{}"), profile.id).toBe(false);
      expect(gbnfAccepts(g, "shell-args", '{"cmd":""}'), profile.id).toBe(false);
      expect(gbnfAccepts(g, "shell-args", '{"cmd":"python3","args":["extract.py"]}'), profile.id).toBe(true);
      expect(gbnfAccepts(g, "shell-args", '{"cmd":"<|channel>"}'), profile.id).toBe(false);
    }
  });

  // ATO-2425: the job forms carry no `cmd` (the tool refuses one that
  // does), so before the fix a local model could not wait for, kill or
  // list a job at all.
  it("accepts the job forms {wait}, {kill}, {jobs} without a cmd", async () => {
    const plain = buildGrammarForTools(await buildGrammar(PLAIN_INSTRUCT_PROFILE), ["os.shell.run", "os.fs.read"]);
    expect(gbnfAccepts(plain, "root", '[{"tool":"os.shell.run","args":{"wait":3}}]')).toBe(true);
    expect(gbnfAccepts(plain, "root", '[{"tool":"os.shell.run","args":{"wait":12,"timeoutMs":60000,"keep":true}}]')).toBe(true);
    expect(gbnfAccepts(plain, "root", '[{"tool":"os.shell.run","args":{"kill":2}}]')).toBe(true);
    expect(gbnfAccepts(plain, "root", '[{"tool":"os.shell.run","args":{"jobs":true}}]')).toBe(true);
    for (const profile of [PLAIN_INSTRUCT_PROFILE, QWEN_THINK_PROFILE, GEMMA4_THINK_PROFILE]) {
      const g = await buildGrammar(profile);
      expect(gbnfAccepts(g, "shell-args", '{"wait":1}'), profile.id).toBe(true);
      expect(gbnfAccepts(g, "shell-args", '{"kill":40}'), profile.id).toBe(true);
      expect(gbnfAccepts(g, "shell-args", '{"jobs":true}'), profile.id).toBe(true);
      // ATO-2277: typing into an interactive job
      expect(gbnfAccepts(g, "shell-args", '{"write":2,"text":"y\\n"}'), profile.id).toBe(true);
      // still refused: no id, a zero or negative id, `jobs: false`, an empty cmd
      expect(gbnfAccepts(g, "shell-args", '{"wait":0}'), profile.id).toBe(false);
      expect(gbnfAccepts(g, "shell-args", '{"kill":-1}'), profile.id).toBe(false);
      expect(gbnfAccepts(g, "shell-args", '{"jobs":false}'), profile.id).toBe(false);
      expect(gbnfAccepts(g, "shell-args", '{"timeoutMs":5}'), profile.id).toBe(false);
      expect(gbnfAccepts(g, "shell-args", '{"cmd":""}'), profile.id).toBe(false);
    }
  });

  it("the static grammar file has no generic way to name os.shell.run", () => {
    const { readFileSync } = require("node:fs") as typeof import("node:fs");
    const { resolve } = require("node:path") as typeof import("node:path");
    const grammar = readFileSync(resolve(__dirname, "../../../grammars/tool-call.gbnf"), "utf8");
    const osToolLine = grammar.split("\n").find((l) => l.startsWith("os-tool ::=")) ?? "";
    expect(osToolLine).not.toContain('"shell.run"');
    expect(gbnfAccepts(grammar, "root", EMPTY)).toBe(false);
    expect(gbnfAccepts(grammar, "root", CMD)).toBe(true);
  });

  it("a request that admits the shell keeps its branch and lists it", async () => {
    const base = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    const g = buildGrammarForTools(base, ["os.git.status", "os.shell.run"]);
    expect(g).toMatch(/^tool-call ::= reply-call \| shell-call \| other-call$/m);
    expect(g).toMatch(/^tool-name ::= "\\"os\.git\.status\\""$/m);
    expect(grammarToolNames(g)).toEqual(["os.git.status", "os.shell.run", "reply"]);
  });

  it("a request without the shell drops its branch, so no shell call can be emitted", async () => {
    const base = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    const g = buildGrammarForTools(base, ["os.git.status"]);
    expect(g).toMatch(/^tool-call ::= reply-call \| other-call$/m);
    expect(grammarToolNames(g)).toEqual(["os.git.status", "reply"]);
    expect(gbnfAccepts(g, "root", CMD)).toBe(false);
  });

  it("shell plus reply only: no generic branch at all", async () => {
    const base = await buildGrammar(PLAIN_INSTRUCT_PROFILE);
    const g = buildGrammarForTools(base, ["os.shell.run"]);
    expect(g).toMatch(/^tool-call ::= reply-call \| shell-call$/m);
    expect(grammarToolNames(g)).toEqual(["os.shell.run", "reply"]);
    expect(gbnfAccepts(g, "root", CMD_ONLY)).toBe(true);
    expect(gbnfAccepts(g, "root", '[{"tool":"os.fs.read","args":{"path":"a"}}]')).toBe(false);
  });
});

describe("the base grammar's vocabulary", () => {
  // Older gaps, listed so the check below stays strict for anything new.
  // Remove a name here when the grammar learns it.
  const NOT_YET_IN_GRAMMAR = new Set([
    "browser.annotate",
    "browser.scenario",
    "browser.screenshot",
    "browser.site_tools",
    "github.issue.comment",
    "github.issue.create",
    "github.issue.list",
    "github.pr.autofix",
    "github.pr.checks",
    "github.pr.create",
    "github.pr.list",
    "github.pr.review.reply",
    "github.whoami",
    "video.generate",
  ]);

  const admits = (grammar: string, name: string): boolean =>
    gbnfAccepts(grammar, "tool-name", JSON.stringify(name)) ||
    // Tools with required args have their own `tool-call` branch.
    grammar.includes(`"\\"tool\\"" ws ":" ws "\\"${name}\\""`);

  it("admits every default tool descriptor, so a local model can call it", async () => {
    const grammar = (await readFile(GRAMMAR_FILE, "utf8")).replaceAll("\r\n", "\n");
    const missing = DEFAULT_TOOL_DESCRIPTORS.map((d) => d.name).filter(
      (name) => !NOT_YET_IN_GRAMMAR.has(name) && !admits(grammar, name),
    );
    expect(missing).toEqual([]);
  });

  it("admits the plan and screen tools through the generic branch", async () => {
    const grammar = (await readFile(GRAMMAR_FILE, "utf8")).replaceAll("\r\n", "\n");
    for (const name of [
      "plan.update",
      "os.screen.point",
      "os.screen.capture",
      "os.screen.click",
      "os.screen.type",
      "os.screen.key",
      "os.screen.elements",
      "os.screen.press",
    ]) {
      const call = `[{"tool":"${name}","args":{}}]`;
      expect(gbnfAccepts(grammar, "root", call), name).toBe(true);
    }
  });
});

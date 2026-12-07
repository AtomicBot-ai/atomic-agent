import { describe, expect, it } from "vitest";
import { looksLikeCallText, readEmitField, readProseEmitArgs } from "./emit-call-args.js";

const NAME = "emit_next_step";

function prose(content: string) {
  return { content };
}

describe("readEmitField", () => {
  it("reads tool_calls first, as every sub-call did", () => {
    const field = readEmitField(
      {
        content: 'emit_next_step({"next":"from prose"})',
        toolCalls: [{ id: "1", type: "function", function: { name: NAME, arguments: '{"next":"from tool"}' } }],
      },
      NAME,
      "next",
    );
    expect(field).toEqual({ text: "from tool", source: "tool" });
  });

  it("reads a call written out as prose: name({...})", () => {
    expect(readEmitField(prose('emit_next_step({"next":"Show REPORT.md"})'), NAME, "next")).toEqual({
      text: "Show REPORT.md",
      source: "prose",
    });
  });

  it("reads the call inside a code fence", () => {
    const text = '```python\nemit_next_step({"next": "Run the tests"})\n```';
    expect(readEmitField(prose(text), NAME, "next")?.text).toBe("Run the tests");
  });

  it("reads a Hermes <tool_call> block", () => {
    const text = '<tool_call>{"name": "emit_next_step", "arguments": {"next": "Open the log"}}</tool_call>';
    expect(readEmitField(prose(text), NAME, "next")?.text).toBe("Open the log");
  });

  it("reads a Qwen <tool_call><function=…> block", () => {
    const text =
      "<tool_call><function=emit_next_step><parameter=next>Open the log</parameter></function></tool_call>";
    expect(readEmitField(prose(text), NAME, "next")?.text).toBe("Open the log");
  });

  it("reads a bare JSON object carrying the expected key, fenced or not", () => {
    expect(readEmitField(prose('{"next": "Ship it"}'), NAME, "next")?.text).toBe("Ship it");
    expect(readEmitField(prose('```json\n{"next": "Ship it"}\n```'), NAME, "next")?.text).toBe("Ship it");
  });

  it("reads {name, arguments} with string arguments", () => {
    const text = '{"name":"emit_next_step","arguments":"{\\"next\\":\\"Ship it\\"}"}';
    expect(readEmitField(prose(text), NAME, "next")?.text).toBe("Ship it");
  });

  it("ignores a reasoning block before the call and braces inside strings", () => {
    const text = '<think>call the tool</think>emit_next_step({"next":"Fix {a} and }b{"})';
    expect(readEmitField(prose(text), NAME, "next")?.text).toBe("Fix {a} and }b{");
  });

  it("returns null for plain prose, another function, or a missing key", () => {
    expect(readEmitField(prose("Ship it"), NAME, "next")).toBeNull();
    expect(readEmitField(prose('other_tool({"next":"x"})'), NAME, "next")).toBeNull();
    expect(readEmitField(prose('{"other": "x"}'), NAME, "next")).toBeNull();
    expect(readEmitField(prose('emit_next_step({"next": "cut'), NAME, "next")).toBeNull();
  });

  it("honours bareObject: false and wholeAnswer: true", () => {
    const strict = { bareObject: false, wholeAnswer: true } as const;
    expect(readEmitField(prose('{"next": "x"}'), NAME, "next", strict)).toBeNull();
    expect(readEmitField(prose('You could call emit_next_step({"next":"x"}) here.'), NAME, "next", strict)).toBeNull();
    expect(readEmitField(prose('emit_next_step({"next":"x"});'), NAME, "next", strict)?.text).toBe("x");
    expect(
      readEmitField(prose('```\nemit_next_step({"next":"x"})\n```'), NAME, "next", strict)?.text,
    ).toBe("x");
  });
});

describe("readProseEmitArgs", () => {
  it("accepts the functions. prefix", () => {
    expect(readProseEmitArgs('functions.emit_next_step({"next":"x"})', NAME)).toEqual({ next: "x" });
  });
});

describe("looksLikeCallText", () => {
  it("flags calls and JSON", () => {
    expect(looksLikeCallText('emit_next_step({"next":"x"')).toBe(true);
    expect(looksLikeCallText("emit_next_step(next=x)")).toBe(true);
    expect(looksLikeCallText('{"next": "x"')).toBe(true);
    expect(looksLikeCallText("<tool_call>{")).toBe(true);
    expect(looksLikeCallText("```json")).toBe(true);
  });

  it("leaves sentences alone", () => {
    expect(looksLikeCallText("Explain (briefly) the parser")).toBe(false);
    expect(looksLikeCallText("Run tests (unit only)")).toBe(false);
    expect(looksLikeCallText("Покажи раздел REPORT.md про переходы")).toBe(false);
  });
});

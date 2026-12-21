import { describe, expect, it } from "vitest";
import { parseAddServerJson } from "../../src/config/mcp-server-commands";
import { describeTransport, isBridge, parsePastedServer } from "./connections";

const PASTES = [
  '{"mcpServers":{"github":{"command":"npx","args":["-y","@modelcontextprotocol/server-github"],"env":{"GITHUB_TOKEN":"x"}}}}',
  '{"mcpServers":{"bridge":{"url":"http://127.0.0.1:8001/mcp"}}}',
  '{"mcpServers":{"old":{"url":"https://example.com/sse","type":"sse","headers":{"Authorization":"Bearer t"}}}}',
  '{"name":"wiki","serverUrl":"https://mcp.deepwiki.com/mcp"}',
  '{"name":"echo-test","transport":{"kind":"stdio","command":"echo","args":["hi"]}}',
];

describe("pasted MCP servers", () => {
  it("normalise the way the agent's own parser does", () => {
    for (const raw of PASTES) {
      const ours = parsePastedServer(raw);
      expect(typeof ours, raw).toBe("object");
      expect(parseAddServerJson(JSON.stringify(ours))).toEqual(parseAddServerJson(raw));
    }
  });

  it("explain what is wrong", () => {
    expect(parsePastedServer("{")).toBe("That is not valid JSON.");
    expect(parsePastedServer('{"mcpServers":{"a":{"command":"x"},"b":{"command":"y"}}}')).toMatch(/one server at a time/);
    expect(parsePastedServer('{"command":"x"}')).toMatch(/needs a name/);
    expect(parsePastedServer('{"name":"xy"}')).toMatch(/command .* or a url/);
    expect(parsePastedServer('{"name":"My Server","command":"x"}')).toMatch(/lowercase letters/);
  });

  it("describe and recognise the Local Bridge", () => {
    const s = parsePastedServer(PASTES[1]) as any;
    expect(isBridge(s)).toBe(true);
    expect(describeTransport(s)).toBe("http://127.0.0.1:8001/mcp");
    expect(describeTransport(parsePastedServer(PASTES[0]) as any)).toBe("npx -y @modelcontextprotocol/server-github");
  });
});

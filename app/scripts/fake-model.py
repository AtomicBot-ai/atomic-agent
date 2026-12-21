"""A stand-in OpenAI-compatible model server for UI tests: streams a fixed report."""
import json, sys, time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

REPLY = ("**Orbital Industry 0.15.0: preclaim capture refusal**\n\n### Summary\nThe capture step now refuses a mirrored "
         "up/down row. A new development ZIP was built.\n\n### Changes\n- `scripts/cybersyn-route-candidate.lua` checks both surfaces.\n"
         "- New test `tests/test_recovery51_cs2_preclaim_capture.lua`.\n\n### Tests\n| Check | Result |\n|---|---|\n"
         "| Focused Lua tests | Pass 2/2 |\n| Full host suite | Pass 56/56 |\n| Native gameplay | Not run |\n\n### Still open\n"
         "- Native acceptance for CS2 and LTN.\n\n```lua\nlocal ok = source.surface.index == source_surface\n```\n")

class H(BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        body = json.dumps({"object": "list", "data": [{"id": "fake-model", "object": "model"}]}).encode()
        self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(body))); self.end_headers(); self.wfile.write(body)
    def do_POST(self):
        n = int(self.headers.get("content-length", 0)); req = json.loads(self.rfile.read(n) or b"{}")
        tools = [t.get("function", {}).get("name") for t in (req.get("tools") or [])]
        open(sys.argv[2], "a").write(json.dumps({"tools": tools, "stream": req.get("stream"), "last": (req.get("messages") or [{}])[-1].get("role"), "tail": json.dumps((req.get("messages") or [{}])[-1].get("content"))[-300:]}) + "\n")
        if req.get("stream") and "slow please" in json.dumps(req.get("messages")):
            time.sleep(60)
        if not req.get("stream"):
            body = json.dumps({"id": "x", "object": "chat.completion", "choices": [{"index": 0, "message": {"role": "assistant", "content": REPLY}, "finish_reason": "stop"}]}).encode()
            self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(body))); self.end_headers(); self.wfile.write(body); return
        self.send_response(200); self.send_header("content-type", "text/event-stream"); self.end_headers()
        last = (req.get("messages") or [{}])[-1]
        if last.get("role") != "tool" and "tools please" in json.dumps(req.get("messages")):
            calls = [
                {"index": 0, "id": "c1", "type": "function", "function": {"name": "os__fs__read", "arguments": json.dumps({"path": "/nonexistent/forgeworks/test.lua"})}},
                {"index": 1, "id": "c2", "type": "function", "function": {"name": "os__shell__run", "arguments": json.dumps({"cmd": "rm", "args": ["-rf", "/tmp/fw-approval-probe"]})}},
            ]
            chunk = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": calls}, "finish_reason": None}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            end = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}
            self.wfile.write(f"data: {json.dumps(end)}\n\ndata: [DONE]\n\n".encode()); return
        for i in range(0, len(REPLY), 24):
            chunk = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"content": REPLY[i:i+24]}, "finish_reason": None}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode()); self.wfile.flush(); time.sleep(0.03)
        end = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}
        self.wfile.write(f"data: {json.dumps(end)}\n\ndata: [DONE]\n\n".encode())

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()

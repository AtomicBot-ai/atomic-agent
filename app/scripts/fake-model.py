"""A stand-in OpenAI-compatible model server for UI tests: streams a fixed report."""
import json, os, sys, time, zipfile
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
        open(sys.argv[2], "a").write(json.dumps({"tools": tools, "stream": req.get("stream"), "effort": req.get("reasoning_effort"), "last": (req.get("messages") or [{}])[-1].get("role"), "tail": json.dumps((req.get("messages") or [{}])[-1].get("content"))[-300:], "head": next((json.dumps(m.get("content"))[:400] for m in reversed(req.get("messages") or []) if m.get("role") == "user"), "")}) + "\n")
        if req.get("stream"):
            json.dump(req.get("messages"), open(sys.argv[2] + ".last.json", "w"))
        if req.get("stream") and "slow please" in json.dumps(req.get("messages")):
            time.sleep(60)
        if not req.get("stream"):
            body = json.dumps({"id": "x", "object": "chat.completion", "choices": [{"index": 0, "message": {"role": "assistant", "content": REPLY}, "finish_reason": "stop"}]}).encode()
            self.send_response(200); self.send_header("content-type", "application/json"); self.send_header("content-length", str(len(body))); self.end_headers(); self.wfile.write(body); return
        self.send_response(200); self.send_header("content-type", "text/event-stream"); self.end_headers()
        last = (req.get("messages") or [{}])[-1]
        if "loop please" in json.dumps(req.get("messages")):
            # The same failing read on every step, for the Guard to catch.
            H.n = getattr(H, "n", 0) + 1
            calls = [{"index": 0, "id": f"l{H.n}", "type": "function", "function": {"name": "os__fs__read", "arguments": json.dumps({"path": "missing/never.lua"})}}]
            chunk = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": calls}, "finish_reason": None}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            end = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}
            self.wfile.write(f"data: {json.dumps(end)}\n\ndata: [DONE]\n\n".encode()); return
        if last.get("role") != "tool" and "zip please" in json.dumps(req.get("messages")) and os.environ.get("FAKE_ZIP_DIR"):
            # Build this run's packages in the chat folder, one of them corrupt, then reply with them attached.
            d = os.environ["FAKE_ZIP_DIR"]
            with zipfile.ZipFile(os.path.join(d, "orbital-industry_0.15.0.zip"), "w", zipfile.ZIP_DEFLATED) as z:
                z.writestr("orbital-industry/info.json", json.dumps({"name": "orbital-industry", "version": "0.15.0", "factorio_version": "2.1"}))
                z.writestr("orbital-industry/control.lua", "-- control\n" * 400)
                z.writestr("orbital-industry/scripts/cybersyn-route-candidate.lua", "local ok = true\n" * 200)
            with zipfile.ZipFile(os.path.join(d, "broken.zip"), "w", zipfile.ZIP_STORED) as z:
                z.writestr("broken/info.json", "{\"name\":\"broken\"}" * 20)
            raw = bytearray(open(os.path.join(d, "broken.zip"), "rb").read()); raw[40] ^= 0xFF
            open(os.path.join(d, "broken.zip"), "wb").write(raw)
            names = [n for n in ("orbital-industry_0.15.0.zip", "broken.zip", "older-build.zip") if os.path.exists(os.path.join(d, n))]
            calls = [{"index": 0, "id": "z1", "type": "function", "function": {"name": "reply", "arguments": json.dumps({"text": REPLY, "attachments": names})}}]
            chunk = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": calls}, "finish_reason": None}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            end = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}
            self.wfile.write(f"data: {json.dumps(end)}\n\ndata: [DONE]\n\n".encode()); return
        users = [m for m in req.get("messages", []) if m.get("role") == "user" and "Respond now." not in json.dumps(m)]
        tools_done = sum(1 for m in req.get("messages", []) if m.get("role") == "tool")
        if users and "narrate please" in json.dumps(users[-1]).split("User request")[-1] and tools_done < 3:
            notes = ["The screenshots show the agent built a DEV ZIP. I'll check the files for that build first.",
                     "I found the build. I'll read its info.json and run the checks.", ""]
            calls = []
            if notes[tools_done]:
                calls.append({"index": 0, "id": f"n{tools_done}", "type": "function", "function": {"name": "reply", "arguments": json.dumps({"text": notes[tools_done]})}})
            calls.append({"index": len(calls), "id": f"r{tools_done}", "type": "function", "function": {"name": "os__fs__read", "arguments": json.dumps({"path": f"/tmp/narrate-{tools_done}.txt"})}})
            time.sleep(1.5)
            chunk = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": calls}, "finish_reason": None}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            end = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}
            self.wfile.write(f"data: {json.dumps(end)}\n\ndata: [DONE]\n\n".encode()); return
        if last.get("role") != "tool" and users and "image please" in json.dumps(users[-1]).split("User request")[-1]:
            text = "Rendered the elevator: `modsrc/forgeworks-orbital-industry_0.15.0/graphics/entity/elevator/elevator.png` and the icon modsrc/forgeworks-orbital-industry_0.15.0/graphics/icons/elevator.png."
            calls = [{"index": 0, "id": "i1", "type": "function", "function": {"name": "reply", "arguments": json.dumps({"text": text})}}]
            chunk = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"role": "assistant", "tool_calls": calls}, "finish_reason": None}]}
            self.wfile.write(f"data: {json.dumps(chunk)}\n\n".encode())
            end = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "tool_calls"}]}
            self.wfile.write(f"data: {json.dumps(end)}\n\ndata: [DONE]\n\n".encode()); return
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
        end = {"id": "x", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
               "usage": {"prompt_tokens": 12345, "completion_tokens": 180, "total_tokens": 12525}}
        self.wfile.write(f"data: {json.dumps(end)}\n\ndata: [DONE]\n\n".encode())

ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()

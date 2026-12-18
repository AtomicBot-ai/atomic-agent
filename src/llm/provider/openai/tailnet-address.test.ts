import { describe, expect, it } from "vitest";
import { isTailnetUrl } from "./tailnet-address.js";

describe("isTailnetUrl (ATO-3439)", () => {
  it("matches Tailscale addresses and MagicDNS names", () => {
    for (const url of ["http://100.101.102.103:8080", "http://100.64.0.1", "http://100.127.255.254:1234",
      "http://linux-box.tail1234.ts.net:8080", "http://LINUX-BOX.TAIL1234.TS.NET.:8080/v1"]) {
      expect(isTailnetUrl(url), url).toBe(true);
    }
  });

  it("does not match LAN, loopback, public neighbours or garbage", () => {
    for (const url of ["http://192.168.1.20:8080", "http://10.0.0.5", "http://127.0.0.1:8080", "http://100.63.255.255",
      "http://100.128.0.1", "https://ts.net.example.com", "http://[fd7a:115c:a1e0::1]:8080", "not a url", "", undefined]) {
      expect(isTailnetUrl(url), String(url)).toBe(false);
    }
  });
});

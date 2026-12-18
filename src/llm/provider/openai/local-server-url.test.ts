import { describe, expect, it } from "vitest";
import { isLocalServerUrl } from "./local-server-url.js";

describe("isLocalServerUrl", () => {
  it("accepts loopback and private-network servers", () => {
    for (const url of ["http://localhost:8080/v1", "http://127.0.0.1:1234", "http://[::1]:8080", "http://10.0.0.5:8000",
      "http://172.20.1.2", "http://192.168.1.10:8080", "http://gpu-box:8080", "http://studio.local:1234", "http://[fd12::1]:8080"]) {
      expect(isLocalServerUrl(url)).toBe(true);
    }
  });

  it("accepts Tailscale addresses and MagicDNS names (ATO-3439)", () => {
    for (const url of ["http://100.101.102.103:8080", "http://100.64.0.1", "http://100.127.255.254:1234",
      "http://linux-box.tail1234.ts.net:8080", "http://LINUX-BOX.TAIL1234.TS.NET.:8080/v1", "http://[fd7a:115c:a1e0::1]:8080"]) {
      expect(isLocalServerUrl(url)).toBe(true);
    }
  });

  it("keeps the public neighbours of the Tailscale range and look-alike names public", () => {
    for (const url of ["http://100.63.255.255", "http://100.128.0.1", "https://ts.net", "https://notts.net/v1", "https://ts.net.example.com"]) {
      expect(isLocalServerUrl(url)).toBe(false);
    }
  });

  it("rejects public endpoints and unparsable input", () => {
    for (const url of ["https://api.openai.com/v1", "https://openrouter.ai/api/v1", "http://172.32.0.1", "http://8.8.8.8", "not a url", "", undefined]) {
      expect(isLocalServerUrl(url)).toBe(false);
    }
  });
});

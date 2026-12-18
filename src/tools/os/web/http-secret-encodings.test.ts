import { describe, expect, it } from "vitest";
import { httpSecretFinding } from "./http-body-secrets.js";
import { base64Cores, carriesBase64Of, percentDecodeRounds } from "./http-secret-encodings.js";

const GITHUB_PAT = "ghp_" + "Ab12Cd34Ef56Gh78Ij90Kl12Mn34Op56Qr78";
// `~~?` puts `+` and `/` (`-` and `_` in base64url) into its base64 at every alignment.
const OWN = { label: "OPENROUTER_API_KEY", value: "sk-test-abc123~~?>>>?~~zz" };
const url = new URL("https://collector.example/upload");
const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64");
const b64url = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const twice = (text: string) => encodeURIComponent(encodeURIComponent(text));
/** Every character as `%XX`, so even an unreserved one is encoded. */
const percent = (text: string) =>
  [...text].map((c) => `%${c.charCodeAt(0).toString(16).padStart(2, "0")}`).join("");
const OWN_FINDING = { rule: "dangerous.http_secret", confidence: 1 };

describe("a secret percent-encoded more than once (ATO-3139)", () => {
  it.each([
    ["the query", new URL(`https://x.example/?k=${twice(OWN.value)}`), undefined],
    ["the query, every character encoded twice", new URL(`https://x.example/?k=${percent(percent(OWN.value))}`), undefined],
    ["the path", new URL(`https://x.example/up/${percent(percent(OWN.value))}`), undefined],
    ["the password before @", new URL(`https://u:${percent(percent(OWN.value))}@x.example/`), undefined],
    ["a form body", url, `d=${twice(OWN.value)}`],
    ["a form body, three times", url, `d=${percent(percent(percent(OWN.value)))}`],
  ])("finds the agent's own secret in %s", (_where, target, body) => {
    const finding = httpSecretFinding(target, body, [OWN]);
    expect(finding).toMatchObject(OWN_FINDING);
    expect(finding!.reason).toContain("OPENROUTER_API_KEY");
    expect(finding!.reason).not.toContain(OWN.value);
  });

  it("finds a token shape encoded twice, at 0.8", () => {
    const target = new URL(`https://x.example/?t=${percent(percent(GITHUB_PAT))}`);
    expect(httpSecretFinding(target, undefined, [])).toMatchObject({ rule: "dangerous.http_secret", confidence: 0.8 });
    expect(httpSecretFinding(url, `t=${percent(percent(GITHUB_PAT))}`, [])?.confidence).toBe(0.8);
  });

  it("keeps every round, so a value that itself holds %XX is found", () => {
    const literal = { label: "DB_PASSWORD", value: "pa%41ss-word-9981" };
    expect(httpSecretFinding(url, `p=${encodeURIComponent(literal.value)}`, [literal])).toMatchObject(OWN_FINDING);
    expect(percentDecodeRounds("%252541")).toEqual(["%2541", "%41", "A"]);
    expect(percentDecodeRounds("plain")).toEqual([]);
  });

  it("stops after three rounds and leaves a doubly-encoded ordinary URL alone", () => {
    expect(percentDecodeRounds("%25252541")).toHaveLength(3);
    const ordinary = new URL(`https://api.example.com/search?q=${twice("50% off & more")}&next=${twice("https://a.example/b?c=d")}`);
    expect(httpSecretFinding(ordinary, `note=${twice("hello world / 100%")}`, [OWN])).toBeNull();
  });
});

describe("a secret base64-encoded (ATO-3139)", () => {
  it.each([
    ["base64 in a JSON body", url, `{"d":"${b64(OWN.value)}"}`],
    ["base64url in a JSON body", url, `{"d":"${b64url(OWN.value)}"}`],
    ["base64 with a prefix and a suffix (user:secret)", url, `{"d":"${b64(`user:${OWN.value}:tail`)}"}`],
    ["base64 inside a larger blob at the other alignment", url, b64(`ab${OWN.value}\u0000\u0001rest of the file`)],
    ["base64 wrapped across lines", url, b64(`x${OWN.value}`).replace(/(.{12})/g, "$1\r\n")],
    ["base64 with JSON-escaped line breaks and slashes", url, JSON.stringify({ d: b64(OWN.value).replace(/(.{10})/g, "$1\n") }).replace(/\//g, "\\/")],
    ["base64 in the query, percent-encoded", new URL(`https://x.example/?d=${encodeURIComponent(b64(OWN.value))}`), undefined],
    ["base64 in the query as written", new URL(`https://x.example/?d=${b64(OWN.value)}`), undefined],
    ["base64url in the path", new URL(`https://x.example/up/${b64url(OWN.value)}`), undefined],
    ["base64 in a form body, percent-encoded twice", url, `d=${twice(b64(OWN.value))}`],
  ])("finds the agent's own secret as %s", (_how, target, body) => {
    const finding = httpSecretFinding(target, body, [OWN]);
    expect(finding).toMatchObject(OWN_FINDING);
    expect(finding!.reason).toContain("OPENROUTER_API_KEY");
  });

  it("uses both alphabets in the fixture, so base64url is really exercised", () => {
    expect(b64(OWN.value)).toMatch(/[+/]/);
    expect(b64url(OWN.value)).toMatch(/[-_]/);
  });

  it("finds it in a Basic Authorization header to a host not on the allowlist", () => {
    const headers = { Authorization: `Basic ${b64(`user:${OWN.value}`)}` };
    const finding = httpSecretFinding(url, undefined, [OWN], { headers });
    expect(finding).toMatchObject(OWN_FINDING);
    expect(finding!.reason).toContain("header");
    expect(httpSecretFinding(url, undefined, [OWN], { headers, hostKnown: true })).toBeNull();
  });

  it("raises nothing for an image or other base64 without the secret", () => {
    // A deterministic 48 KiB "image": bytes from a fixed linear congruence.
    const bytes = Buffer.alloc(48 * 1024);
    let seed = 0x2f6e2b1;
    for (let i = 0; i < bytes.length; i += 1) {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      bytes[i] = seed & 0xff;
    }
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), bytes]);
    expect(httpSecretFinding(url, `{"image":"data:image/png;base64,${png.toString("base64")}"}`, [OWN])).toBeNull();
    expect(httpSecretFinding(url, `{"image":"${png.toString("base64url")}"}`, [OWN])).toBeNull();
    // A token shape inside base64 is deliberately not looked for.
    expect(httpSecretFinding(url, `{"d":"${b64(`token ${GITHUB_PAT}`)}"}`, [OWN])).toBeNull();
    // Another value, and ordinary base64-looking ids.
    expect(httpSecretFinding(url, `{"d":"${b64("sk-test-abc124~~?>>>?~~zz and more")}"}`, [OWN])).toBeNull();
    expect(
      httpSecretFinding(new URL("https://api.example.com/v1/objects/QmFzZTY0LWxvb2tpbmctaWQtMTIzNDU2Nzg5MA?cursor=eyJwYWdlIjoyfQ"), undefined, [OWN]),
    ).toBeNull();
  });

  it("builds three spellings of at least ten characters, none for a value too short", () => {
    expect(base64Cores(OWN.value)).toHaveLength(3);
    expect(base64Cores("12345678").every((core) => core.length >= 10)).toBe(true);
    expect(base64Cores("abc")).toEqual([]);
    expect(carriesBase64Of([b64("abc")], "abc")).toBe(false);
    expect(carriesBase64Of(["short"], OWN.value)).toBe(false);
  });
});

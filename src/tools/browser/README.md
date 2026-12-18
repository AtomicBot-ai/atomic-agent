# Browser tools

Status: current
Owner: src/tools/browser/

`browser.*` drives a Chromium-family browser through Playwright (`playwright-backend.ts`) behind the `BrowserBackend` interface, so tests run on a fake backend.

## Approval gate

- `browser.navigate` and `browser.tabs` new ask before a non-http(s) URL (`browser_nonweb`, level 5). A `javascript:` (or `vbscript:`) URL is refused outright: it runs code in the open page, so a `browser_nonweb` answer would otherwise stand in for the click/type gates below.
- `browser.click` and `browser.type` read the target first (`describeRef`, `describe-element.ts`): the nearest enclosing button / link / submit / menu item / tab (an icon inside a button counts as the button), its name (aria-label, aria-labelledby, label, text), form facts and the URL of the frame it is in. `classify-browser-action.ts` then decides. The check runs after the stale-ref preflight and before the backend acts.
  - `browser_commit` (level 4, grantable for the session): submit controls; clicks named send / post / publish / delete / save / confirm / allow / authorize / accept / merge / sign up and similar (English, Russian, basic German, Spanish, French, Portuguese, Italian, Chinese); Enter in a form or a non-search text field; a click on an element that could not be inspected (fail closed).
  - `browser_secret` (level 5, never granted): typing into password, one-time-code or payment card fields, or into an element that could not be inspected; clicks that pay (pay, buy now, checkout, place order, purchase…); any commit-like action on a payment page (a known payment host, or a checkout-like path such as `/checkout` or Amazon's `/gp/buy`). The preview shows the text length, never the text.
  - "Subscribe", "buy", "order", "book" and "donate" alone are `browser_commit`, and `browser_secret` only on a payment page: a YouTube or newsletter subscribe is not a payment.
  - Links, tabs, checkboxes, menus, typing without Enter and Enter in a search box do not ask.
- The session grant ("allow in this chat", `[s]`) for `browser_commit` and `browser_offsite` covers one site: the host the request names (`src/approval/site-grants.ts`, ATO-1181). A grant on `example.com` does not cover `mail.example.com` or any other host; a request that names no host is not offered the grant. "Always allow" is not offered for these two categories, since a saved rule has no site field.
- A browser call that was not approved stops the browser calls queued after it in the same batch (`agent/dispatch/batch-scheduler.ts`).
- Classification and previews rely on labels the page supplies, and a page can lie about them. The gate is a safety net, not a guarantee; secrets are never shown in a prompt either way.

## Domain lists

`browser.blockedDomains` and `browser.allowedDomains` in config.json (`browser-domain-policy.ts`). An entry matches its host and every subdomain.

- Blocked hosts are refused as a tool error (`blocked_domain`) at every approval level:
  - navigate, tabs new and search (the engine host), before the browser moves;
  - click / type on a page, or in a frame, on a blocked host, and a link or form (click or Enter) whose target is on one;
  - after navigate, tabs new, click, Enter and search, the page the browser landed on: a blocked landing clears the tab to `about:blank` (best effort for navigations that start after the action returns);
  - `browser.read_aria` and the world snapshot of a blocked page, or of a page that frames one (AI-mode snapshots include iframe content): no page content reaches the model.
- With a non-empty allow-list, navigate, tabs new, search, and a link or form target outside it ask first (`browser_offsite`, level 3).

## Offline mode

While offline mode is on (ATO-1084), navigate, tabs new and search refuse a URL that is not on this machine (`offline_mode`), a page that lands elsewhere is cleared, and a Chrome the agent starts gets a dead proxy for everything but loopback. An attached Chrome only gets the URL gate. See [offline mode](../../llm/docs/offline-network.md).

## Page text is outside data

The page in `### world` and the summaries of `browser.navigate`, `browser.read_aria` and `browser.tabs` (page titles) are framed as external content in a nonce-fenced block, like a fetched page (ATO-1378, `../untrusted-text.ts`). The framing lowers the odds that a page steers the model; the approval gates above are what stop an action.

## Screenshots

`browser.screenshot { ref?, fullPage? }` (`screenshot.ts`, `screenshot-geometry.ts`, ATO-515): a JPEG of the viewport, the whole page (cut at 8000 CSS px) or one element. Long side at most 1280 px, never upscaled; at most 900 KB, retaken smaller (quality 70 → 50 → 40) and refused if still over. Taken through CDP `Page.captureScreenshot` with a scaled clip, with card-number / one-time-code field values drawn as dots for the capture.

Saved under `<tmp>/atomic-agent-browser-shots/<session>/` (outside the working folder, inside the read roots). The model looks at it with `vision.describe`; the desktop and chat channels show it through `reply.attachments`. Read-only, no prompt in the agent's own profile: it shows only what `read_aria` already reads. It goes through the same page-read check as `read_aria` (`gate-page-read.ts`), so in the user's own Chrome a site not opened this session asks first.

A page on a blocked host is never captured. A capture is discarded, never saved, when the page or any of its frames is on a blocked host by the time the pixels are taken (a racing redirect, a blocked iframe).

## More page actions

`browser.act { action, … }` (`act.ts`, `page-action-args.ts`, `playwright-page-actions.ts`, ATO-957) holds the actions click / type do not cover, in one tool so the tool list and a local model's grammar stay small:

- `select` (`ref`, `values`: option values or labels), `upload` (`ref`, `paths`: a file input, or a button that opens a file chooser), `back`, `forward`, `key` (`key` in Playwright's syntax from a closed set, e.g. `Enter`, `Escape`, `Shift+Tab`, `Control+a`; optional `ref`), `hover` (`ref`), `dialog` (`accept`, optional `text` for a prompt), `wait` (`text` to appear, or with `state: "hidden"` to go; a `ref`; or `ms`, at most 10 s; `timeoutMs` at most 30 s).
- `dialog` answers the next alert / confirm / prompt on the active tab within 60 s, so it is called before the click that opens one. Without it Playwright dismisses every dialog, as before.
- Gates, before the backend acts: any action on a blocked host is refused. `upload` asks as `browser_secret` every time, with each file's name, size and full path in the preview; its paths are also checked like reads (`../read-scope/read-scope-targets.ts`), so the agent's own secret files and files outside the read scope ask first. `key` Enter / Space on a `ref` goes through the click / type gate above (Enter like `type` with Enter, Space like a click); without a `ref` the focused element cannot be read, so Enter / Space ask as `browser_commit`. Accepting a dialog asks as `browser_commit` (it may confirm a delete or a payment); dismissing does not. In the user's own Chrome these `browser_commit` prompts ask as `browser_secret`. select, hover, back, forward, wait and other keys do not ask.
- After select, key, back and forward the landed page is re-checked against the block list, like after a click.

## Take over

`browser.act { action: "take_over", reason }` (`take-over.ts`, ATO-508): the agent hands the browser to the user for one step it should not do itself (log in, a password, a one-time code, a captcha), waits, and reads the page again when they hand it back. Same idea as OpenWork's browser task (Take over, then Resume) and the "take control" of Claude's and ChatGPT's agent modes.

- The tab is made visible first (`BrowserBackend.prepareTakeOver`): the agent's own Chrome running without a window (`browser.headless: "auto"`, a background turn started it) is restarted with one and its pages reopened, even in a turn nobody watches; then the tab is brought to the front. In the user's own Chrome, or a `cdpUrl` Chrome, the tab is just brought to the front.
- Then the turn waits on an approval of category `browser_take_over`, so every surface that shows approvals (the TUI, the desktop app, Telegram) shows it: "Take over: <reason>. Do it in the browser window, then answer Continue." Allow is Continue, Deny is Stop.
- Only a person answers it: no approval level (bypass mode included), session grant, saved rule or risk reviewer does (`approval-level.ts`, like `user_question`).
- Continue: the page is read again in the `interactive` view, into `### world`, through the same page-read check as `read_aria` (a blocked page is not read; in your own Chrome a new site asks first). Refs from before may be gone.
- Stop: the model is told the user stopped, and not to retry or do the step itself. Like a denied approval, it stops the browser calls queued after it in the same batch.
- Nobody to hand to returns at once and says so, never that the step was done: a fusion worker (it also never restarts the shared Chrome), a session whose prompts are refused, a prompt that timed out, `browser.headless: true` (no window to show).
- `browser.type`'s description points the model here for passwords, codes and captchas; typing into such a field still asks as `browser_secret`.
- Not yet: the browser panel inside the desktop window (`WebContentsView` over CDP), an agent cursor, and a dedicated Take over / Resume button in the desktop app.


## Scenarios: record once, replay without the model

`browser.scenario { action, name?, params?, timeoutMs? }` (`scenario.ts`, `scenario-recorder.ts`, `scenario-format.ts`, `scenario-store.ts`, ATO-960). The idea is Stagehand's action cache and browser-use's workflow recordings: a task the model did once is replayed step by step with no model call, each element found the way Playwright codegen writes locators (`getByRole(role, { name })`).

- `start` records this chat's successful `navigate`, `search`, `click`, `type` and `act` calls (the recorder wraps those tools; a chat that is not recording pays nothing). Before each call it reads the target ref's role and name from the page's ARIA snapshot, plus the page URL and snapshot digest. On `run`, a step that acts on a page stops with `origin_changed` when the browser is not on the origin (scheme, host, port) the step was recorded on, so a redirect or a changed site never gets the recorded text; the digest is kept for information only. A call that fails, is refused or is denied is not recorded. `upload` is never recorded (local files stay out of scenarios); stop says so.
- `stop { name, params? }` saves the steps as `<stateDir>/browser-scenarios/<name>.json` (`{ version: 1, name, createdAt, params, steps }`, names `a-z0-9-_`, at most 200 steps). `params` turns typed text into a placeholder: `{ "query": "running shoes" }` makes each step that typed exactly "running shoes" type `{{query}}` at replay. `cancel` drops the recording.
- Text typed into a field the approval gate calls `browser_secret` (password, one-time code, card number, or a field that could not be read) is never written. The step names a secret parameter instead (from the field's label, e.g. `password`), and `run` refuses to start until it is supplied.
- `run { name, params?, timeoutMs? }` replays the steps in order. A step's element is looked up in the current snapshot by role and exact name, then by role and a name equal ignoring case and runs of spaces ("self-healing lite"); it waits up to `timeoutMs` (default 5 s, at most 30 s) for the element to appear. No match or more than one match stops the run with an error naming the step (`target_missing`, `target_ambiguous`), so the model or the user carries on from there. Falling back to the model on a miss is left for later.
- Every replayed step is a call to the same `browser.navigate` / `search` / `click` / `type` / `act` tool the model uses, so every gate above applies unchanged: `browser_commit` and `browser_secret` prompts (a secret parameter asks every time), blocked and allowed domains, offline mode, the landed-page re-check, the user's own Chrome rules. A denied prompt ends the run like a denied model call; a step that returns an error stops it with that tool's message.
- `list` shows the saved scenarios (a broken file is listed as unreadable); `delete { name }` removes one.
- On a schedule: a scheduled task whose message says "Run browser scenario `<name>`" replays it in a background turn (headless by default, see below). Prompts in that turn follow the task's usual approval handling, so a scenario that sends, posts or types a secret still needs a yes.
- Not yet: recording by hand in the desktop browser panel, and the model fallback on a miss.


## Extracting data

`browser.extract { schema, instruction? }` (`extract.ts`, `extract-request.ts`, ATO-699): structured data out of the active page in one call ("every plan's name and price") instead of a read / scroll chain. The page's full ARIA snapshot (cut to half of the window, 8k–200k chars; 48k when the window is unknown) and the caller's JSON Schema go to one side model call on the step's provider, outside the main slot:

- a grammar (llama-server) link gets GBNF built from the schema (`../../llm/grammar/json-schema-gbnf.ts`): object keys in declared order, required ones always, no others; arrays, enums, consts, unions; parts it does not shape fall back to any JSON;
- a native-tools link gets one `emit_extracted_data` function whose parameters are the schema (a non-object root rides under `data`).

The answer is validated against the full schema (`validateJsonSchemaValue`); a mismatch is an error that shows what came back. The page goes through the same check as `read_aria` (`gate-page-read.ts`), sits in an untrusted block in the side call's prompt, and the result is framed as page content. The model is bound by bootstrap after the tools are registered (`BrowserExtractModelRef`); without it the tool says to use `read_aria`.


## Site tools (WebMCP)

`browser.site_tools { action: "list" | "call", name?, arguments?, timeoutMs? }` (`site-tools.ts`, ATO-521): tools the open page declares for agents through WebMCP (`document.modelContext.registerTool`, from the W3C Web Machine Learning draft, or the older `navigator.modelContext` with `provideContext` / `registerTool` / `unregisterTool` / `clearContext`). One agent tool covers every site's tools.

- An init script (`site-tools-in-page.ts`) records the tools a page registers, before the page's own scripts run. A browser with its own `modelContext` keeps working (the methods are wrapped and still called); a browser without one gets a small stand-in, so a site written for WebMCP works today. In the agent's own browser it is installed on every page; in your own Chrome only on the agent's tabs. A page opened before the script was installed is asked with the browser's own `getTools` / `executeTool`, then Chrome's testing API (`navigator.modelContextTesting`).
- Main frame only: an iframe (an ad, a widget) cannot offer tools.
- Limits (`site-tools-sanitize.ts`): 32 tools shown (64 read), names `[A-Za-z0-9_.:-]` up to 64 characters, schema JSON up to 8000 characters, description up to 1000, arguments up to 16000 characters of JSON, answer up to 20000 characters, timeout 30 s by default (1–120 s). Tools that break a limit are listed as skipped with the reason.
- `list` is a page read: a blocked page, or one framing a blocked site, is refused; in your own Chrome a site not opened this session asks first (`gate-page-read.ts`).
- `call` re-reads the list, checks the arguments against the declared schema (required keys, top-level types, enums, `additionalProperties: false`), then asks as `browser_site_tool` (level 4 beside `browser_commit`; "allow in this chat" covers that one site, `src/approval/site-grants.ts`; never "always"). In your own Chrome it asks as `browser_secret`, every time. The site's `readOnlyHint` is shown, never trusted: every call asks. An answer is thrown away when the page moved to a blocked site.
- Descriptions, schemas and answers are the site's own text and are framed as outside data, like a page (`untrustedOutput`).


## Page debugging

`browser.debug { action: "console" | "network", errorsOnly?, limit?, clear? }` (`debug.ts`, ATO-701): for "why does my site not load". `console` lists console messages and uncaught page errors; `network` lists finished requests with their status and failed ones with the reason (`errorsOnly`: HTTP 4xx/5xx and failures). Newest last, at most `limit` (default 50, at most 200); `clear` empties that list after reading.

- Recorded by `PlaywrightBackend` from the attach on, from the context's `console`, `weberror`, `response` and `requestfailed` events (`watch-page-debug.ts`). In the user's own Chrome only the agent's own tabs are recorded.
- Bounded (`page-debug-log.ts`): the last 200 entries of each kind, plus the last 100 errors in a ring of their own so ordinary traffic does not push a failure out.
- Redacted on the way in: text through the secret detector (`../../error-reporting/secret-detector.ts`) and clipped; URLs lose user info, the values of query parameters whose name says secret (`token`, `api_key`, `sig`, `code`...) and any fragment with parameters. Headers and bodies are never kept.
- On the way out, entries from a page on a blocked host, or in the user's own Chrome from a site not opened this session, are left out (counted, not shown). The text is the site's own, so the result is framed as page content.

## Annotate

`browser.annotate { action: "start" | "read" | "stop", crops? }` (`annotate.ts`, ATO-518): the user marks up the page in the agent's browser window and the agent gets the pins back.

- `start` puts an overlay on the active page (`annotate-in-page.ts`). The user clicks an element and a numbered pin stays on it (click a pin to remove it). What should change about each pin is written in the agent's chat ("1: bigger, 2: drop it"), never on the page. A floating "Annotate" toggle with a badge of the pin count comes with the overlay (after the first `start` on the page) and stays until `stop`: a click turns picking off, another turns it back on. Asking in chat (`start`) is the other way in. While picking, clicks on the page are swallowed, so a pin never presses a button; the agent should not click or type there until `read` or `stop`.
- `read` returns each pin: its number, a CSS selector (shortest unique path, ids preferred), the element's tag and text, its box in document pixels and key computed styles. With `crops: true` it also saves a JPEG of each pinned element (up to 12, at most 900 KB each, secret fields boxed over, the overlay hidden for the shot) under the screenshot folder, for `vision.describe`.
- Pins are grouped by the DOM subtree they share (`annotate-pins.ts`): the nearest landmark around each element (main, section, article, header, footer, nav, aside, form, dialog or a matching role), else the first level under the root; nested regions merge. Each group can go to its own worker.
- `stop` removes the overlay and forgets the pins.
- The overlay runs in an isolated world of the main frame (CDP `Page.createIsolatedWorld`, `annotate-playwright.ts`) inside a closed shadow root, and only real input events count, so the page's scripts cannot read the saved pins or forge them. No text is typed on the page (ATO-1543): an earlier comment box in the overlay leaked every key, because key and input events in the page's document are composed and a page listener on `window` in the capture phase runs before anything in the overlay can stop them, isolated world and closed shadow root or not. So the page only does the picking and the words go through the agent's own chat, as with Playwright codegen's picker and Claude in Chrome. The overlay never takes focus. It is styled through `element.style`, so strict CSP pages still show it. Elements inside iframes cannot be pinned. A navigation or reload drops the pins.
- `start` and `read` are page reads (`gate-page-read.ts`): a blocked page is refused, and in your own Chrome a site not opened this session asks first. Nothing is clicked or typed on the site, so there is no other prompt. Element text, selectors and styles are the page's, so the result is framed as outside data.

## Page views

`browser.read_aria` takes `mode` (`aria-view.ts`, `compact-aria.ts`, ATO-956):

- `full`: the whole tree, as before.
- `interactive`: one line per control (interactive roles, plus any other ref'd node Playwright marks clickable) under landmark / heading headers; page text hidden. Refs are Playwright's own, so click / type resolve them exactly as from the full tree. Names that would read the same once clipped are shown longer.
- `diff`: changes by ref since this tab's last snapshot (`+` added, `~` changed with `was:`, `-` gone). Falls back to `interactive` on a new URL or without history.
- `region` with `ref`: the subtree under one ref.

Without `mode`, a local model or a window ≤ 32k tokens gets `interactive`; others get `full`. The same default applies to the world snapshot after navigate / search. The size budget is 4% of the window (2k–24k chars). Compact views read the whole tree before filtering; a name Playwright writes as a quoted YAML key (`- 'button "Pay: $5" [ref=e7]'`) is unquoted first, so such a control is never dropped. A blocked page, or one framing a blocked site (AI-mode snapshots include iframe content), is neither rendered nor remembered for `diff`.

## Web identity

One honest, fixed identity for the browser the agent launches and for the curl tools (`os.web.fetch`, `os.http.request`, web search), from `web-identity.ts` (ATO-969): Chrome's reduced User-Agent for this OS with the installed browser's major version (`chrome-version.ts`, else `FALLBACK_CHROME_MAJOR`), and Accept-Language from the system locale. The timezone is never overridden. Headless runs as `--headless=new` and gets that UA (only when the version is known), `--lang` and a 1440x900 window; a headed launch keeps Chrome's own. Fingerprints are never rotated or faked.


## Background runs and throwaway profiles

`browser.headless` in config.json (ATO-959, `browser-run-scope.ts`), default `"auto"`:

- A turn nobody watches (a scheduled task, a Telegram or Discord message, a webhook or a plain HTTP client) starts the agent's own Chrome without a window. The TUI, the desktop app and a terminal `run` start it with a window, as before. The runtime sets who the turn is for around each turn (`runInBrowserScope`); a fusion worker counts as the turn that fanned it out.
- One Chrome serves the whole process. A watched turn that finds the agent's Chrome running headless restarts it with a window and reopens its pages; a background turn that finds a window open uses it. A Chrome the agent did not start (`cdpUrl`, your own Chrome) is never restarted.
- `true` / `false` (or env `ATOMIC_AGENT_BROWSER_HEADLESS`, which wins when set) always / never run headless.

`browser.profile` (default `"agent"`, `temp-profiles.ts`): `"temp"` makes each chat browse in its own throwaway, logged-out profile: a separate browser context in the same Chrome, like an incognito window, with no cookies, storage or logins from the agent's profile and nothing written to disk. Per call, `browser.tabs { action: "new", profile: "temp" }` switches the chat to its throwaway profile and `profile: "agent"` back. A throwaway profile closes with its last tab, when more than four are open (oldest first), or with the browser. When the agent's Chrome restarts to show a window (a background chat asks for one, or `take_over`), each throwaway profile comes back with its cookies, local storage and web tabs, held in memory only. Not available in your own Chrome.

## Fusion workers: parallel tabs

`worker-tabs.ts` (ATO-961). The runtime marks a fusion worker's turn (`BrowserRunScope.workerOf`):

- A worker browses only in tabs it opened (and their pop-ups), named by its session: `browser.tabs` lists, switches and closes only those, and its page reads and actions go to its own active tab. It never sees another worker's tabs, and the orchestrator's chat does not see the workers' tabs. Workers running at once each have a tab, so five shops can be read side by side.
- When a worker's turn ends, its tabs close.
- `browser.workerIsolation`: `"tabs"` (default) keeps the workers in the agent's profile, with its logins; `"context"` gives each worker its own throwaway browser context (no cookies or logins shared). In your own Chrome workers always use tabs.
- `browser.maxTabs` (default 8, 1 to 50) caps the tabs the agent has open at once, throwaway profiles and workers included. One more fails with a plain error naming the setting, until a tab closes. Pop-ups a page opens are not refused.


## Rendering for os.web.fetch

`renderHtml` (`playwright-backend.ts`) and `render-page.ts` serve the `os.web.fetch` page-read ladder (ATO-968): a page that answered curl with a bot wall is loaded in a throwaway context of the agent's own browser behind the guard proxy ([render-html-pinned.ts](render-html-pinned.ts), ATO-2795: every connection checked and pinned like the curl path, through the user's own proxy by IP when one is set, ATO-3672; a clean profile with no cookies copied in or back, ATO-3673), its rendered HTML read once the challenge has cleared (polled, at most the fetch timeout) and the tab closed. The tab is left out of the tab list and is never the active page. It is not available with `browser.connect: "user-chrome"`, and the domain lists apply as for `browser.navigate` (a host outside a non-empty allow-list is skipped, not asked about).

## Your own Chrome

`browser.connect: "user-chrome"` in config.json (opt-in; default `"agent"`, the agent's own profile). The agent then works in the user's signed-in Chrome (`attach-user-chrome.ts`, `user-chrome-endpoint.ts`):

- Attach order: `browser.cdpUrl` (a Chrome the user started with `--remote-debugging-port`, loopback only), else the `DevToolsActivePort` file Chrome 144+ writes while remote debugging is on (Chrome / Beta / Canary / Chromium / Brave / Edge on macOS, Windows, Linux, or `browser.userDataDir`). Otherwise Chrome is opened once on `chrome://inspect/#remote-debugging` and the agent waits up to 60 s for the user to turn it on and allow Chrome's dialog. Chrome 136+ ignores a debugging port on the default profile, so the agent never launches it with one.
- Not reachable: a plain error with those steps; the next browser call retries. A Chrome that was quit or restarted is noticed on the next call, which drops the dead connection and attaches again from a fresh `DevToolsActivePort` read; if remote debugging is off in the new Chrome the call fails at once with the steps (no settings page, no wait). The shell refuses to script browsers, so the model cannot work around this (`../os/shell-command-guard/browser-bypass.ts`).
- The agent opens its own tab and only sees, switches to or closes its tabs and their pop-ups. Shutdown disconnects; the user's windows stay.
- Opening or reading a site the agent has not opened this session asks as `browser_secret` (`user-profile-sites.ts`): navigate, tabs new, search, a link or form to a new host, and `read_aria` (every view) or `screenshot` on a page that landed elsewhere; the world snapshot of such a page is skipped. One check (`gate-page-read.ts`) covers blocked frames and this. Once per site per session; hosts in `browser.allowedDomains` do not ask. Reading a signed-in site is reading the account, and a URL can carry what was read to another host.
- Every `browser_commit` (submit, send, post, delete, Enter in a form) asks as `browser_secret`: every time, never covered by a session grant. Non-web URLs (chrome://, file://, view-source:, data:…) are refused outright.
- Cookies, saved passwords and storage are never read. Values of password, one-time-code and card fields are masked in every snapshot, in both modes (`redact-secret-fields.ts`); a code field is also recognised by its name or label ("Verification code", "Код из SMS"), and typing into one asks as `browser_secret` with only the length in the preview.

Read [tool instructions](../AGENTS.md) and the adjacent tests before changing the classifier or the gate order.

# Build and maintenance scripts

Status: current
Owner: scripts/

Read [AGENTS.md](AGENTS.md) before script changes. [Bundling](docs/bundling.md) owns SEA/assets/signing/release details, including the Linux deb/rpm/AUR packages ([linux-packages.ts](linux-packages.ts)), their apt/dnf repository ([linux-repo.ts](linux-repo.ts)), the pure naming/layout module ([linux-packaging.ts](linux-packaging.ts), tested by vitest from `scripts/`) and the container smoke ([smoke-linux-package.sh](smoke-linux-package.sh)). The ACP registry entry for Zed and JetBrains ([acp-registry.ts](acp-registry.ts), pure part [acp-registry-manifest.ts](acp-registry-manifest.ts)) is generated from a release's digests and checked offline; submitting it is manual, see [packaging/acp-registry/README.md](../packaging/acp-registry/README.md). [Document checker](check-docs.mjs) is offline and validates active documentation; its self-test uses temporary fixtures. TypeScript script checks use tsconfig.scripts.json; production lint excludes scripts. Do not invoke release/signing/upload scripts merely to check documentation.

[Test types](check-test-types.mjs) reject new diagnostics against the explicit ledger; [self-test](check-test-types.selftest.mjs) uses temporary fixtures. [Test runner](run-tests.mjs) shares the quarantine registry with CI; [registry self-test](run-tests.selftest.mjs) verifies exclusions and workflow checks. See [local verification](../docs/testing/local-ci.md).

[Import checker](check-imports.mjs) resolves production dependencies with TypeScript, checks ownership even for type-only imports, and rejects runtime cycles. [Self-test](check-imports.selftest.mjs) uses disposable projects. [Boundary policy](../docs/architecture/import-boundaries.md) records scope and limitations.

[Offline process smoke](smoke-e2e.mjs): after `npm run build`, run `npm run smoke:e2e` (optional `-- --output /tmp/atomic-e2e-report`). It starts actual built CLI/sidecar processes, a loopback scripted LLM server and disposable state/workspaces. Assertions cover tools, approvals, streaming, repair, FIFO, steering, cancellation, persistence and clean exit. No credentials or model downloads are needed. It requires permission to bind localhost. See [the smoke report](../docs/testing/e2e-smoke.md) for the separately performed CLI, native provider and PTY checks and the limits of canned completions.

[Session-swap paint check](tui-session-swap-paint.py): after `npm run build`, `python3 scripts/tui-session-swap-paint.py` (needs `pyte`). It drives the built TUI in a 120x34 PTY into a pyte grid and counts the rows with a non-default background before and after `ctrl+g n`, with Ink incremental rendering forced on (`ATOMIC_AGENT_INK_INCREMENTAL=1`) and off. `INCREMENTAL_RENDERING` in `src/tui/ink-render-options.ts` stays `false` until it passes.


[models.dev snapshot](generate-models-dev-snapshot.ts): `npm run models:snapshot` refetches https://models.dev/api.json and rewrites `src/llm/provider/models-dev/models-dev-snapshot.ts`, keeping only the services listed in `models-dev-ids.ts` and only context/output limits and prices. It is the one script here that reaches the network; run it by hand and review the diff (ATO-647).

[Advisor solid adapter](advisor-solid.mjs) projects Engineering-CAD 0.4.5 receipts. It does not open files or run a CAD application. The operator supplies verified artifact digests.

[Advisor desktop adapter](advisor-desktop.mjs) reads the pinned 2.28 Markdown asset on stdin during local packaging. It preserves numeric products and appends separate recalculations to simple labelled arithmetic or equalities in plain paragraphs. Unsupported markup keeps the original renderer. A comparison checks arithmetic within the displayed last decimal, never the source dimensions, units or solid. Other asset digests are rejected. Run [the renderer check](check-advisor-desktop.mjs) with the seed renderer directory as its only argument.

[Advisor outcome labels](advisor-outcomes.mjs) project the pinned Windows
renderer and turn summary assets. [The offline check](check-advisor-outcomes.mjs)
takes the original 2.28 renderer folder and optionally the packaged 2.29 Stable folder.
It verifies both input digests, script parsing, mixed and single-call labels,
and the separation of actual failures from holds, refusals and direct answers.

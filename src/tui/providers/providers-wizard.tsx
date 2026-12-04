import { Box, Text } from "ink";
import { useEffect, useState, type ReactElement } from "react";
import {
  getCachedAimlapiChatPicks,
  refreshAimlapiChatCatalogFromApi,
} from "../../llm/provider/aimlapi/fetch-aimlapi-chat-catalog.js";
import { fetchOpenAiCompatModels } from "../../llm/provider/openai/fetch-openai-compat-models.js";
import { describeOtherComputerUnreachable } from "../../llm/provider/openai/network-server-address.js";
import { fetchGeminiModels } from "../../llm/provider/gemini/fetch-gemini-models.js";
import {
  getCachedOpenRouterChatPicks,
  refreshOpenRouterChatCatalogFromApi,
} from "../../llm/provider/openrouter/fetch-openrouter-chat-catalog.js";
import { listCompatChatModelPicks } from "./providers-wizard-key-bindings.js";
import {
  apiKeyForWizard,
  baseUrlForWizard,
  emptyKeyMeaningForWizard,
  envHintForWizard,
} from "./providers-wizard-target.js";
import { PasteFieldTarget } from "../context-menu/paste-field-target.js";
import { pasteIntoProvidersWizard } from "./providers-wizard-paste.js";
import { theme } from "../theme/theme.js";
import { findProviderPreset } from "./provider-presets.js";
import {
  visibleKindRows,
  visibleRowsForPhase,
} from "./providers-wizard-phases.js";
import {
  GEMINI_DEFAULT_CHAT_MODEL,
  OPENAI_COMPAT_DEFAULT_BASE_URL,
  OPENAI_COMPAT_DEFAULT_CHAT_MODEL,
} from "./providers-model-options.js";
import { CLAUDE_CLI_DEFAULT_CHAT_MODEL } from "../../llm/provider/subscription-cli/claude-cli-models.js";
import { subscriptionCliForWizardKind } from "./providers-wizard-state.js";
import { getConfig } from "../../config/index.js";
import {
  checkSubscriptionCli,
  configuredSubscriptionBinPath,
  registerBuiltInCliAdapters,
  resolveCliAdapter,
  type SubscriptionCliStatusReport,
} from "../../llm/provider/subscription-cli/index.js";
import { subscriptionCliStatusLine } from "./subscription-cli-status-line.js";
import type { ProvidersWizardState } from "./providers-wizard-state.js";
import type { WizardMouseRoute } from "./route-wizard-key.js";
import { CHECKING_KEY_HINT } from "./providers-wizard-measure.js";
import { pickListHints, renderPickList } from "./wizard-pick-list.js";
import { useLocalServerDetection } from "./use-local-server-detection.js";
import { BrandBadge } from "../brand/brand-badge.js";
import { modelBrand, providerBrand } from "../brand/brand-badges.js";

/**
 * Brand badges for a pick list's rows (ATO-1635): `brandOf` is asked only
 * for the rows on screen, so a 300-row catalog never builds 300 badges.
 * Every row gets the slot, branded or blank, so labels share a column.
 */
function brandLeading(
  ids: readonly string[],
  brandOf: (id: string) => ReturnType<typeof modelBrand>,
): (index: number) => ReactElement {
  return (index) => {
    const id = ids[index];
    return <BrandBadge brand={id === undefined ? null : brandOf(id)} />;
  };
}

/** Service name for headings: the preset label wins over the raw kind. */
function providerLabelForWizard(w: ProvidersWizardState): string {
  const preset = w.presetId ? findProviderPreset(w.presetId) : undefined;
  return preset?.label ?? w.kind ?? "provider";
}

/**
 * Turn a bare transport error into something actionable. `http 401` on
 * its own reads as a product failure, when it almost always means the
 * key belongs to a different service than the one selected.
 */
function explainModelListError(error: string, w: ProvidersWizardState): string {
  const service = providerLabelForWizard(w);
  // `http <status>` leads; the provider's own sentence may follow it, and
  // a number inside that sentence is not the status.
  const status = /^http (\d{3})\b/.exec(error)?.[1];
  // ATO-1066: a server on another computer that did not answer is about
  // that computer (asleep, server stopped, bound to 127.0.0.1, firewall).
  const unreachable = describeOtherComputerUnreachable(baseUrlForWizard(w), error);
  if (unreachable) return unreachable;
  if (status === "401" || status === "403") {
    return `${service} rejected this key, check it belongs to ${service}`;
  }
  if (status === "404") {
    return `${service} has no model list at this URL`;
  }
  return `could not list models from ${service} (${error})`;
}

function maskedKey(buffer: string): string {
  const masked = "•".repeat(Math.min(buffer.length, 48));
  const extra = buffer.length > 48 ? `+${buffer.length - 48}` : "";
  return masked + extra;
}

/**
 * Actions hint for a list screen, with the key check folded in.
 *
 * A pick screen is where the save happens for the curated kinds, so it
 * is also where the operator waits on the provider answering. Saying
 * nothing for those seconds is what made a refused key read as a frozen
 * wizard. While the check runs the normal actions are REPLACED rather
 * than appended to: every key but Esc is swallowed until it settles, so
 * listing them would be a lie, and the combined line was long enough to
 * lose "(Esc cancels)" off the right edge of a 100-column terminal.
 */
function listActionsHint(base: string, submitting: boolean): string {
  return submitting ? CHECKING_KEY_HINT : base;
}

/**
 * One labelled single-line field.
 *
 * The text in this file — titles, the typed value, the masked key —
 * reads `accent`. `accentSoft` is the house palette's fill (`#294793`),
 * which the design lifts to `accent` the moment the same hue has to be
 * read rather than sat on; painting text with it put these screens at
 * roughly 2:1 against the terminal. Box borders keep the fill tone:
 * the brief fences the lift to text, and a frame is chrome — looked
 * at, not read.
 */
function renderLineField(props: {
  title: string;
  value: string;
  placeholder: string;
  hint: string;
  error: string | null;
  /** ATO-1204: one status line (the subscription CLI's), above the hint. */
  status?: { text: string; tone: "ok" | "warn" | "muted" };
}): ReactElement {
  const display = props.value.length > 0 ? props.value : props.placeholder;
  const muted = props.value.length === 0;
  return (
    <Box
      flexDirection="column"
      borderStyle="round"
      borderColor={theme.colors.accentSoft}
      paddingX={1}
      marginY={1}
      width="100%"
    >
      <Text bold color={theme.colors.accent}>
        {props.title}
      </Text>
      {/* Right-click paste on the value line: every wizard mount routes
          the clipboard through the wizard's own key grammar. */}
      <PasteFieldTarget onPasteText={pasteIntoProvidersWizard}>
        <Text color={theme.colors.muted}>{"> "}</Text>
        <Text color={muted ? theme.colors.muted : theme.colors.accent}>
          {display}
        </Text>
      </PasteFieldTarget>
      {props.error ? (
        <Text color={theme.colors.error}>! {props.error}</Text>
      ) : null}
      {props.status ? (
        <Text
          color={
            props.status.tone === "ok"
              ? theme.colors.success
              : props.status.tone === "warn"
                ? theme.colors.warn
                : theme.colors.muted
          }
        >
          {props.status.text}
        </Text>
      ) : null}
      <Text color={theme.colors.muted}>{props.hint}</Text>
    </Box>
  );
}

/**
 * ATO-1204: is this subscription CLI installed and signed in? Asked once when
 * the step opens (`--version`, and `codex login status`; never a turn), the
 * same check as `atomic-agent providers status`.
 */
function useSubscriptionCliStatus(
  cli: "claude" | "codex" | null,
  providerId: string | null,
): SubscriptionCliStatusReport | null {
  const [report, setReport] = useState<SubscriptionCliStatusReport | null>(null);
  useEffect(() => {
    if (!cli) return;
    let alive = true;
    setReport(null);
    registerBuiltInCliAdapters();
    // The configured binPath, as `providers status` uses: a CLI installed
    // off PATH is not "missing" here while the agent runs it fine.
    let binPath: string | undefined;
    try {
      binPath = configuredSubscriptionBinPath(getConfig().llm?.providers, cli, providerId);
    } catch {
      binPath = undefined;
    }
    checkSubscriptionCli(resolveCliAdapter(cli), binPath ? { binPath } : {}).then(
      (r) => { if (alive) setReport(r); },
      () => { /* no line beats a wrong one */ },
    );
    return () => { alive = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [cli, providerId]);
  return report;
}

function CompatChatModelStep(props: {
  wizard: ProvidersWizardState;
  maxRows?: number;
  route?: WizardMouseRoute;
}): ReactElement {
  const w = props.wizard;
  // Before any early return: the hook order must not depend on the kind.
  const cliReport = useSubscriptionCliStatus(w.kind ? subscriptionCliForWizardKind(w.kind) : null, w.providerId);
  const baseUrl = baseUrlForWizard(w);
  const isCompat = w.kind === "openai-compatible";
  const isGemini = w.kind === "gemini";
  const canList = isCompat || isGemini;
  const [status, setStatus] = useState<{
    loading: boolean;
    error: string | null;
  }>({ loading: canList, error: null });

  useEffect(() => {
    // Only these kinds have a live model surface worth listing: openai-compatible
    // carries an operator-supplied base URL, gemini has a fixed host keyed by its
    // own key. Any other kind would fire at the default host with a stray key.
    if (!canList) return;
    let alive = true;
    setStatus({ loading: true, error: null });
    const apiKey = apiKeyForWizard(w);
    // A preset knows how its service wants credentials presented; without
    // it this probe would 401 for a vendor that is not Bearer-authenticated
    // and the operator would be told their valid key was rejected.
    const preset = w.presetId ? findProviderPreset(w.presetId) : undefined;
    const fetchModels = isGemini
      ? fetchGeminiModels(apiKey)
      : fetchOpenAiCompatModels(baseUrl, apiKey, preset);
    fetchModels.then(
      () => {
        if (alive) setStatus({ loading: false, error: null });
      },
      (err: unknown) => {
        if (alive) {
          setStatus({
            loading: false,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
    );
    return () => {
      alive = false;
    };
    // Re-fetch only when the server changes; the key is fixed for this wizard run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseUrl, isCompat, isGemini]);

  // A CLI-backed provider has no endpoint to list and no key screen
  // behind it, so this is the whole configure flow for one: the id the
  // CLI's own `--model` accepts. Naming the openai-compat placeholder
  // here would suggest `gpt-5.4-mini` is a valid answer for `claude`.
  const cli = w.kind ? subscriptionCliForWizardKind(w.kind) : null;
  if (cli) {
    return renderLineField({
      status: subscriptionCliStatusLine(cliReport, cli),
      title: `Chat model id — ${cli} CLI`,
      value: w.chatModelLine,
      placeholder:
        cli === "claude"
          ? CLAUDE_CLI_DEFAULT_CHAT_MODEL
          : "(empty — the CLI resolves the model)",
      hint: "enter to save · esc back · no API key: the CLI uses its own session",
      error: w.error,
    });
  }

  const picks = listCompatChatModelPicks(w);
  if (picks.length > 0) {
    const source = isGemini
      ? "from Gemini /v1beta/openai/models"
      : `from ${baseUrl}/v1/models`;
    return renderPickList({
      title: `Chat model — ${picks.length} ${source}`,
      options: picks.map((id) => ({ label: id })),
      leading: brandLeading(picks, modelBrand),
      cursor: w.cursor,
      wizard: w,
      ...(props.route === undefined ? {} : { route: props.route }),
      moveHint: "↑/↓ move",
      actionsHint: listActionsHint(
        "PgUp/PgDn jump · enter select · type to enter an id by hand · esc back",
        w.submitting,
      ),
      ...(props.maxRows === undefined ? {} : { maxRows: props.maxRows }),
      // A rejected submit (empty or non-ASCII key) leaves the wizard on
      // this step with `error` set; the pick list renders it inside the
      // box, so Enter never reads as doing nothing.
      error: w.error,
    });
  }

  const hint = w.submitting
    ? CHECKING_KEY_HINT
    : !canList
      ? "enter to save · esc back"
      : status.loading
        ? isGemini
          ? "listing models from Gemini…"
          : `listing models from ${baseUrl}/v1/models…`
        : status.error
          ? `${explainModelListError(status.error, w)} · type the id · Enter to save`
          : "enter to save · backspace to empty for the model list · esc back";
  return renderLineField({
    title: "Chat model id",
    value: w.chatModelLine,
    placeholder:
      w.kind === "gemini"
        ? GEMINI_DEFAULT_CHAT_MODEL
        : OPENAI_COMPAT_DEFAULT_CHAT_MODEL,
    hint,
    error: w.error,
  });
}

/**
 * Chat-model picker for the two curated cloud kinds. The static catalog
 * renders immediately; a live refresh runs in this component the moment
 * the step opens, because nothing else in the wizard flow is guaranteed
 * to have fetched it (the picker used to render whatever happened to be
 * in the module cache, which in a fresh TUI process was always the
 * short static list). While the fetch is in flight the hint says so;
 * when it lands, the state flip re-renders this component and the list
 * functions re-read the now-live cache. A failed fetch resolves `false`
 * and simply leaves the static list on screen.
 */
function CatalogChatModelStep(props: {
  wizard: ProvidersWizardState;
  kind: "openrouter" | "aimlapi";
  maxRows?: number;
  route?: WizardMouseRoute;
}): ReactElement {
  const { wizard: w, kind } = props;
  const getCached =
    kind === "openrouter"
      ? getCachedOpenRouterChatPicks
      : getCachedAimlapiChatPicks;
  const [loading, setLoading] = useState(() => getCached() === null);

  useEffect(() => {
    if (getCached() !== null) {
      setLoading(false);
      return;
    }
    let alive = true;
    setLoading(true);
    const refresh =
      kind === "openrouter"
        ? refreshOpenRouterChatCatalogFromApi
        : refreshAimlapiChatCatalogFromApi;
    refresh().then(
      () => {
        if (alive) setLoading(false);
      },
      () => {
        // `refresh` swallows its own errors, but a rejection here must
        // still clear the spinner rather than crash the wizard.
        if (alive) setLoading(false);
      },
    );
    return () => {
      alive = false;
    };
    // `getCached` is derived from `kind`; re-running on kind alone is exact.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kind]);

  const service =
    kind === "openrouter"
      ? "Chat model (OpenRouter)"
      : "Chat model (AI/ML API)";
  // The active price facet rides on the title so it stays visible even
  // while the search box owns the hint line: a list narrowed to free
  // rows must say so wherever the operator happens to be looking.
  const facet = w.pricingFilter === "all" ? "" : ` · ${w.pricingFilter} only`;
  // The refresh notice rides on the title rather than the hint line: it
  // describes the list, not a key, and the hint already runs to the edge
  // of a 100-column terminal once the search box has had its say.
  const title = loading
    ? `${service}${facet} · updating model list from API…`
    : `${service}${facet}`;
  // `p` is advertised only while the search box is closed; open, the
  // letter types into the query instead of cycling the facet.
  const hints = pickListHints(
    w.search,
    w.search === null
      ? `PgUp/PgDn jump · enter select · p price: ${w.pricingFilter}`
      : "PgUp/PgDn jump · enter select",
    "esc back",
    "esc clears search, again backs out",
  );
  const rows = visibleRowsForPhase(w);
  return renderPickList({
    title,
    options: rows,
    leading: brandLeading(
      rows.map((row) => row.id),
      modelBrand,
    ),
    cursor: w.cursor,
    wizard: w,
    ...(props.route === undefined ? {} : { route: props.route }),
    moveHint: hints.moveHint,
    actionsHint: listActionsHint(hints.actionsHint, w.submitting),
    search: w.search,
    ...(props.maxRows === undefined ? {} : { maxRows: props.maxRows }),
    error: w.error,
  });
}

/**
 * `maxRows` is the terminal budget the wizard must fit in, not a
 * preference. The wizard is a modal: `LlmPanel` hands it the whole tab
 * budget and renders nothing behind it, and every box below sizes
 * itself so the frame cannot outgrow the terminal. It used to be drawn
 * on top of the full LLM panel with no budget at all, and Ink 7 answers
 * an over-tall frame by painting later lines over earlier ones — which
 * is how a 24-row provider list arrived on screen as seven half-eaten
 * rows with OpenRouter's row wearing Codex's tail (reports #1 and #2).
 */
export function ProvidersWizard(props: {
  wizard: ProvidersWizardState;
  maxRows?: number;
  /**
   * How row clicks reach `wizard`. Omitted by the store-backed mounts,
   * whose wizard lives at `providersPanel.wizard` (the default route);
   * `CloudProviderOnboarding` keeps its wizard in component state and
   * must pass its own, or clicks would act on the wrong wizard slice.
   */
  mouseRoute?: WizardMouseRoute;
}): ReactElement {
  const w = props.wizard;
  // Before any early return: the hook order must not depend on the phase.
  useLocalServerDetection(w);
  const maxRows = props.maxRows === undefined ? {} : { maxRows: props.maxRows };
  const route =
    props.mouseRoute === undefined ? {} : { route: props.mouseRoute };
  const modeLabel =
    w.mode === "configure" ? `configure ${w.providerId}` : "add provider";

  if (w.phase === "pick_kind") {
    const kindRows = visibleKindRows(w.search, w.detectedLocal);
    return renderPickList({
      title: `LLM provider — ${modeLabel}`,
      options: kindRows,
      leading: brandLeading(
        kindRows.map((row) => row.id),
        providerBrand,
      ),
      cursor: w.cursor,
      wizard: w,
      ...route,
      ...pickListHints(
        w.search,
        "enter pick",
        "esc cancel",
        "esc clears search, again cancels",
      ),
      search: w.search,
      ...maxRows,
      error: w.error,
    });
  }

  if (w.phase === "api_key") {
    const envHint = envHintForWizard(w);
    const emptyMeans = emptyKeyMeaningForWizard(w);
    return (
      <Box
        flexDirection="column"
        borderStyle="round"
        borderColor={theme.colors.accentSoft}
        paddingX={1}
        marginY={1}
        width="100%"
      >
        <Text bold color={theme.colors.accent}>
          API key — {providerLabelForWizard(w)}
        </Text>
        <Text color={theme.colors.muted}>
          Saved to <Text color={theme.colors.accent}>{".env"}</Text> as{" "}
          {envHint} (mode 0600). {emptyMeans}
        </Text>
        {/* The api_key screen is where paste matters most: keys are
            never typed by hand. Same adapter, same burst path. */}
        <PasteFieldTarget onPasteText={pasteIntoProvidersWizard}>
          <Text color={theme.colors.muted}>{"> "}</Text>
          <Text color={theme.colors.accent}>{maskedKey(w.apiKeyBuffer)}</Text>
        </PasteFieldTarget>
        {w.error ? <Text color={theme.colors.error}>! {w.error}</Text> : null}
        <Text color={theme.colors.muted}>
          enter to continue · esc back · backspace edit
          {w.submitting ? ` · ${CHECKING_KEY_HINT}` : ""}
        </Text>
      </Box>
    );
  }

  if (
    w.phase === "pick_chat_model" &&
    (w.kind === "openrouter" || w.kind === "aimlapi")
  ) {
    return (
      <CatalogChatModelStep wizard={w} kind={w.kind} {...maxRows} {...route} />
    );
  }

  if (
    w.phase === "pick_embedding" &&
    (w.kind === "openrouter" || w.kind === "aimlapi")
  ) {
    // This is the last screen of the curated flow, so Enter here is the
    // save — and the save is what runs the key check.
    const hints = pickListHints(
      w.search,
      "PgUp/PgDn jump · enter finish",
      "esc back",
      "esc clears search, again backs out",
    );
    const embeddingRows = visibleRowsForPhase(w);
    return renderPickList({
      title: "Embedding backend",
      options: embeddingRows,
      leading: brandLeading(
        embeddingRows.map((row) => row.id),
        modelBrand,
      ),
      cursor: w.cursor,
      wizard: w,
      ...route,
      moveHint: hints.moveHint,
      actionsHint: listActionsHint(hints.actionsHint, w.submitting),
      search: w.search,
      ...maxRows,
      error: w.error,
    });
  }

  if (w.phase === "base_url") {
    // A per-account preset (Azure, Bedrock) says what to change in its
    // prefilled template; every other URL step keeps the plain hint.
    const endpointHint = w.presetId
      ? findProviderPreset(w.presetId)?.perAccountEndpoint?.hint
      : undefined;
    return renderLineField({
      title: "API base URL",
      value: w.baseUrlLine,
      placeholder: OPENAI_COMPAT_DEFAULT_BASE_URL,
      // ATO-1066: a model on another computer is this row too.
      hint: endpointHint
        ? `${endpointHint} · enter to continue · esc back`
        : "enter to continue · esc back · another computer: its address, e.g. 192.168.1.20:8080 or box.tailnet.ts.net:8080",
      error: w.error,
    });
  }

  if (w.phase === "chat_model_line") {
    return <CompatChatModelStep wizard={w} {...maxRows} {...route} />;
  }

  return (
    <Box paddingX={1}>
      <Text color={theme.colors.error}>Unknown wizard phase</Text>
    </Box>
  );
}

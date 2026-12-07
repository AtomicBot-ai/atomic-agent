/**
 * fixtures.mjs: the fixed data the visual screens put on screen.
 *
 * Pure data, no I/O. A screen that needs content (a usage report, a paired
 * phone, cards on the task board) gets it from here, so every run draws the
 * same rows. Dates are pinned to the frozen clock in stabilize.mjs
 * (27 Nov 2026 12:00 UTC): relative labels ("1 hour ago") come out the same
 * on every run. Nothing here is fetched; nothing points at a real host.
 */

import { FROZEN_TIME } from './stabilize.mjs';

const HOUR = 3600e3;
const DAY = 24 * HOUR;

/** Settings › Models › Fusion: a cloud planner, the local workers, two roles pinned. */
export const FUSION_CONFIG = {
  llm: {
    providers: [
      { id: 'openrouter', kind: 'openrouter', defaultChatModel: 'anthropic/claude-sonnet-4.5' },
      { id: 'local-llama', kind: 'llama-server' },
    ],
    activeTextProvider: 'openrouter',
    runMode: {
      mode: 'fusion',
      fusion: {
        workers: 2,
        roles: { build: 'openrouter', review: 'local-llama' },
        roleModels: { build: 'openai/gpt-5' },
      },
    },
  },
  localModels: { managed: { modelId: 'qwen3.5-4b' } },
};

/** The model list a cloud role shows, so the role row never waits on the network. */
export const FUSION_ROLE_MODELS = {
  openrouter: { status: 'ready', models: [{ id: 'anthropic/claude-sonnet-4.5' }, { id: 'openai/gpt-5' }, { id: 'google/gemini-3-pro' }] },
};

function usageDay(day, local, cloud, usd, sessions) {
  const models = [];
  if (local) models.push({ billing: 'local', providerId: 'local-llama', model: 'qwen3.5-4b', calls: Math.round(local / 900), inputTokens: Math.round(local * 0.8), outputTokens: Math.round(local * 0.2), usd: 0, pricedCalls: 0, unpricedCalls: 0 });
  if (cloud) models.push({ billing: 'cloud', providerId: 'openrouter', model: 'anthropic/claude-sonnet-4.5', calls: Math.round(cloud / 1200), inputTokens: Math.round(cloud * 0.85), outputTokens: Math.round(cloud * 0.15), usd, pricedCalls: Math.round(cloud / 1200), unpricedCalls: 0 });
  const calls = models.reduce((n, m) => n + m.calls, 0);
  return {
    day, calls, models, sessions,
    inputTokens: models.reduce((n, m) => n + m.inputTokens, 0),
    outputTokens: models.reduce((n, m) => n + m.outputTokens, 0),
    localTokens: local, cloudTokens: cloud, planTokens: 0,
    usd, pricedCalls: calls - (local ? Math.round(local / 900) : 0), unpricedCalls: 0,
  };
}

const USAGE_DAYS = [
  usageDay('2026-11-21', 42000, 0, 0, 2),
  usageDay('2026-11-22', 18000, 36000, 0.41, 3),
  usageDay('2026-11-23', 0, 0, 0, 0),
  usageDay('2026-11-24', 96000, 12000, 0.14, 5),
  usageDay('2026-11-25', 51000, 64000, 0.73, 4),
  usageDay('2026-11-26', 30000, 22000, 0.25, 2),
  usageDay('2026-11-27', 12000, 0, 0, 1),
];

function sum(key) { return USAGE_DAYS.reduce((n, d) => n + (d[key] || 0), 0); }

/** Settings › Usage: the report GET /api/usage answers (src/session/usage-history-report.ts), last 7 days. */
export const USAGE_REPORT = {
  days: USAGE_DAYS,
  total: {
    inputTokens: sum('inputTokens'), outputTokens: sum('outputTokens'),
    localTokens: sum('localTokens'), cloudTokens: sum('cloudTokens'), planTokens: 0,
    usd: Number(sum('usd').toFixed(2)), pricedCalls: 120, unpricedCalls: 0,
  },
  savedByLocal: {
    status: 'estimate', usd: 2.37, localInputTokens: 199200, localOutputTokens: 49800,
    reference: { provider: 'openrouter', model: 'anthropic/claude-sonnet-4.5' },
  },
  sessions: 17,
  tools: [
    { tool: 'os.fs.read', calls: 64, errors: 0, share: 0.41 },
    { tool: 'os.shell.run', calls: 38, errors: 3, share: 0.24 },
    { tool: 'os.web.search', calls: 21, errors: 0, share: 0.13 },
  ],
  projects: [
    { label: 'atag-visual-ws', calls: 98, inputTokens: 181000, outputTokens: 41000, localTokens: 160000, cloudTokens: 62000, planTokens: 0, usd: 0.82 },
    { label: 'Quarterly report', calls: 29, inputTokens: 74000, outputTokens: 15000, localTokens: 89000, cloudTokens: 72000, planTokens: 0, usd: 0.71 },
  ],
};

/** Settings › Connect phone: a pairing in progress and one paired phone. */
export const PHONE_STATE = {
  status: { ok: true, remote: false, enabled: true, listening: true, addresses: [] },
  pairing: { url: 'http://192.168.1.20:8787/pair/VISUALFIXEDTOKEN0001', code: 'ABCD-1234', expiresAt: new Date(FROZEN_TIME + 5 * 60e3).toISOString(), others: [] },
  devices: [{ id: '0a1b2c3d', name: 'iPhone', createdAt: new Date(FROZEN_TIME - 7 * DAY).toISOString(), lastSeenAt: new Date(FROZEN_TIME - 3 * HOUR).toISOString() }],
};

/** The Logbook day the feed shows (a fixed date, never "today": that is the agent's real clock).
    It lies ahead of the clock on purpose: the agent's retention prune deletes day
    files older than the last 14 days on its first tick, logbook off or on, so a past
    date stops being on disk two weeks after it was written (pruneLogbook). */
export const LOGBOOK_DAY = '2099-11-20';
export const LOGBOOK_ENTRIES = [
  { at: `${LOGBOOK_DAY}T09:05:00.000Z`, app: 'Mail', bundleId: 'com.apple.mail', text: 'Reading a reply from the design team about the new onboarding screens.' },
  { at: `${LOGBOOK_DAY}T09:40:00.000Z`, app: 'Safari', bundleId: 'com.apple.Safari', text: 'Comparing two pricing pages for local model hosting.' },
  { at: `${LOGBOOK_DAY}T11:15:00.000Z`, app: 'Xcode', bundleId: 'com.apple.dt.Xcode', text: 'Fixing a layout constraint in the settings view; the build failed once and then passed.' },
  { at: `${LOGBOOK_DAY}T14:30:00.000Z`, app: 'Numbers', bundleId: 'com.apple.iWork.Numbers', text: 'Filling in the November budget sheet, travel and hosting rows.' },
];

/** Settings › Privacy: two known hosts, one with every subdomain. */
export const KNOWN_HOSTS = ['github.com', '*.example.com'];
export const GUARD_MD = '---\nonFailure: ask\n---\nNever send files from ~/Documents/Private anywhere.\nAsk before running anything with sudo.\n';

/** Settings › My apps: one saved app. */
export const MY_APP = {
  id: 'currency-converter',
  manifest: { version: 1, id: 'currency-converter', name: 'Currency converter', createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z', bytes: 1200, entry: 'index.html' },
  html: '<!doctype html><title>Currency converter</title><p>EUR to USD</p>',
};

/** Settings › Meetings: one transcript with notes, named the way the recorder names them. */
export const MEETING_BASENAME = 'Meeting 2026-11-26 14-05 transcript';
export const MEETING_TRANSCRIPT = '[14:05] Anna: Let us go over the release list.\n[14:06] Max: The Windows build is signed now.\n';
export const MEETING_NOTES = '# Release sync\n\n- Windows build signed\n- Ship on Friday\n';

/** File previews: a short note for Compare, and the text it changes to on disk. */
export const NOTE_FILE = 'notes.md';
export const NOTE_BEFORE = '# Trip plan\n\n- Book the train\n- Pack the charger\n';
export const NOTE_ON_DISK = '# Trip plan\n\n- Book the train for Friday\n- Pack the charger\n- Print the tickets\n';
export const PARQUET_FILE = 'people.parquet';

/** The project tree: a few folders and files in the workspace. */
export const PROJECT_FILES = {
  'README.md': '# Visual fixture project\n',
  'package.json': '{ "name": "visual-fixture", "version": "1.0.0" }\n',
  'src/index.ts': 'export const hello = "world";\n',
  'src/util/format.ts': 'export function format(n: number) { return n.toFixed(2); }\n',
  'docs/guide.md': '# Guide\n',
};

/** A ui.render decision card, the tool_result frame the renderer reads (ui-render.js). */
export const UI_RENDER_FRAME = {
  tool: 'ui.render', status: 'ok',
  ui: {
    kind: 'decision', title: 'Deploy the site now?',
    text: 'The build passed and the preview looks right. Deploying replaces the live site.',
    options: [
      { label: 'Deploy now', description: 'Publish the preview to the live site.', message: 'Deploy now' },
      { label: 'Wait', description: 'Keep the preview and decide later.', message: 'Wait' },
    ],
  },
};

/** An MCP App card: a static page, no clock and no animation (the iframe is not frozen). */
export const MCP_APP_FRAME = {
  tool: 'mcp.weather.forecast', status: 'ok',
  mcp_app: {
    resourceUri: 'ui://weather/card', mimeType: 'text/html', toolInput: { city: 'Lisbon' }, toolResult: {},
    html: '<!doctype html><html><body style="margin:0;font:14px system-ui;padding:16px"><h3 style="margin:0 0 6px">Lisbon</h3><p style="margin:0">Sunny, 19°C. Light wind from the north.</p></body></html>',
  },
};

/** Task board cards, one per lane (workboard.js). updatedAt is relative to the frozen clock. */
export const BOARD_CARDS = [
  { lane: 'todo', assignee: 'researcher', note: '', commentCount: 0, waitingOn: [], dependsOn: [], task: { id: 't-visual-1', userMessage: 'Collect prices of three hosting plans', status: 'pending', recurring: false, updatedAt: FROZEN_TIME - 2 * HOUR } },
  { lane: 'doing', assignee: 'builder', note: 'Half of the rows are in.', commentCount: 2, waitingOn: [], dependsOn: [], task: { id: 't-visual-2', userMessage: 'Fill in the November budget sheet', status: 'pending', recurring: false, updatedAt: FROZEN_TIME - HOUR } },
  { lane: 'review', assignee: 'reviewer', note: '', commentCount: 1, waitingOn: [], dependsOn: [], task: { id: 't-visual-3', userMessage: 'Proofread the release notes', status: 'pending', recurring: false, updatedAt: FROZEN_TIME - 3 * HOUR } },
  { lane: 'blocked', assignee: 'builder', note: 'Waiting for the signing certificate.', commentCount: 0, waitingOn: ['t-visual-3'], dependsOn: [], task: { id: 't-visual-4', userMessage: 'Sign the Windows installer', status: 'pending', recurring: false, updatedAt: FROZEN_TIME - DAY } },
  { lane: 'done', assignee: 'researcher', note: '', commentCount: 3, waitingOn: [], dependsOn: [], task: { id: 't-visual-5', userMessage: 'Summarize the customer calls', status: 'completed', recurring: false, updatedAt: FROZEN_TIME - 2 * DAY } },
];

/** A chat in Trash, deleted two days before the frozen clock. */
export const TRASH_ENTRY = { id: 'visual-trash-1', title: 'Quarterly report draft', deletedAt: FROZEN_TIME - 2 * DAY };
export const TRASH_QUESTION = 'Draft the summary for the quarterly report.';
export const TRASH_ANSWER = 'Here is a first draft:\n\n- Revenue grew 12% on the quarter.\n- Two new regions opened.\n- Costs stayed flat.';

/** The confirm a destructive act raises (alertHTML): the danger-filled button. */
export const DANGER_ALERT = {
  title: 'Move “Quarterly report draft” to Trash?',
  msg: 'You can restore it from Trash at the bottom of the sidebar for 30 days. After that it is deleted for good.',
  ok: 'Move to Trash', act: 'close',
};

/** An MCP server that needs a browser sign-in: the catalog's OAuth entry at a loopback port nothing answers. */
export const MCP_AUTH_SERVER = { name: 'monid', json: '{"mcpServers":{"monid":{"url":"http://127.0.0.1:9/mcp"}}}' };
/** A local stdio server, for the remove button and the danger modal. */
export const MCP_FIXTURE_SERVER = { name: 'visual-fixture', json: JSON.stringify({ mcpServers: { 'visual-fixture': { command: 'echo', args: ['hi'], description: 'visual fixture' } } }) };
export const MCP_NO_MATCH_QUERY = 'zzzz no such server';
export const MCP_URL = 'https://mcp.example.com/mcp';

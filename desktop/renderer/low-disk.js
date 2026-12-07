/* ---------------- low disk banner (ATO-2820, part of ATO-2119) ----------------
   Main measures the data and models disks at start and every 10 minutes
   (main/low-disk.ts) and pushes `disk:low` {freeBytes, level, path} when the
   level or the shown GB changes; `app:diskLow` answers the level a window loading late
   missed. This file only draws it into #lowdisk, above the chat; render()
   never touches that element.

   low      -> "Your disk is almost full · 1.4 GB left"
   critical -> "Your disk is full. Chats and memory may not be saved until you free some space."
   Free up space opens Settings › Models (where models are deleted). The ×
   hides the banner until the next launch; a worse level shows it again, and
   room again (level null) takes it away and forgets the dismissal.
   Thresholds and wording follow OpenWork's low storage warning. */

const LOWDISK_GIB = 1024 * 1024 * 1024;
const LOWDISK_RANK = {low: 1, critical: 2};

/** "1.4 GB", floored so free space is never said to be more than it is. */
function lowDiskGb(bytes) {
  const tenths = Math.floor((Number(bytes) || 0) / LOWDISK_GIB * 10);
  return (tenths / 10).toFixed(1).replace(/\.0$/, '') + ' GB';
}

/** The next banner state for a report from main. `shown` is what to draw (null: nothing). */
function lowDiskNext(state, report) {
  const level = report && LOWDISK_RANK[report.level] ? report.level : null;
  if (!level) return {report: null, dismissed: null, shown: null};
  const dismissed = state && state.dismissed && LOWDISK_RANK[state.dismissed] >= LOWDISK_RANK[level] ? state.dismissed : null;
  return {report, dismissed, shown: dismissed ? null : report};
}

/** The × on the banner: hidden until the level gets worse or the app restarts. */
function lowDiskDismiss(state) {
  if (!state || !state.report) return state;
  return {report: state.report, dismissed: state.report.level, shown: null};
}

function lowDiskText(report) {
  return report.level === 'critical'
    ? "Your disk is full. Chats and memory may not be saved until you free some space."
    : 'Your disk is almost full · ' + lowDiskGb(report.freeBytes) + ' left';
}

/** The banner's markup; `icon` draws a kit icon by name (renderer.js ic). */
function lowDiskHTML(report, icon) {
  const draw = typeof icon === 'function' ? icon : () => '';
  return '<div class="tk-notice lowdisk lowdisk--' + report.level + '" role="status">'
    + draw('alert')
    + '<span class="grow">' + lowDiskText(report) + '</span>'
    + '<button class="btn btn-s sm" data-act="settings:models">Free up space</button>'
    + '<button class="iconbtn lowdisk-x" data-lowdisk-dismiss title="Dismiss" aria-label="Dismiss">' + draw('x') + '</button>'
    + '</div>';
}

const LOWDISK = {state: {report: null, dismissed: null, shown: null}, key: ''};

function lowDiskPaint() {
  const box = typeof document !== 'undefined' ? document.getElementById('lowdisk') : null;
  if (!box) return;
  const shown = LOWDISK.state.shown;
  const key = shown ? shown.level + '|' + lowDiskText(shown) : '';
  if (key === LOWDISK.key) return;
  LOWDISK.key = key;
  box.innerHTML = shown ? lowDiskHTML(shown, typeof ic === 'function' ? ic : null) : '';
  box.hidden = !shown;
}

function lowDiskApply(report) {
  LOWDISK.state = lowDiskNext(LOWDISK.state, report);
  lowDiskPaint();
}

function lowDiskBoot() {
  const br = typeof window !== 'undefined' ? window.atomic : null;
  if (!br || !br.diskLow) return;
  const box = document.getElementById('lowdisk');
  if (box) box.addEventListener('click', (e) => {
    if (!e.target.closest || !e.target.closest('[data-lowdisk-dismiss]')) return;
    e.stopPropagation();
    LOWDISK.state = lowDiskDismiss(LOWDISK.state);
    lowDiskPaint();
  });
  if (br.onDiskLow) br.onDiskLow(lowDiskApply);
  br.diskLow().then(lowDiskApply).catch(() => {});
}

if (typeof document !== 'undefined' && typeof window !== 'undefined') {
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', lowDiskBoot);
  else lowDiskBoot();
}

if (typeof module !== 'undefined') module.exports = {lowDiskGb, lowDiskNext, lowDiskDismiss, lowDiskText, lowDiskHTML};

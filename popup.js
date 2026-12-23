const extApi = globalThis.browser ?? globalThis.chrome;

const DEFAULT_SETTINGS = {
  commentText: "niche gc link in bio",
  commentPool: ["niche gc link in bio"],
  sessionLimit: 10,
  dryRun: true,
  panelVisible: true,
  assistantActive: true,
  autoAdvance: true,
  automationDelay: 8,
  randomTiming: false,
  delayMin: 2,
  delayMax: 8,
  nonstop: false,
  backgroundMode: true,
};

const DEFAULT_SESSION = {
  posted: 0,
  skipped: 0,
  failed: 0,
  dryRun: 0,
  status: "Idle",
  statusCode: "idle",
  lastMessage: "Open Instagram Reels to review and approve comments.",
  startedAt: new Date().toISOString(),
};

const el = {
  modeBadge: document.getElementById("mode-badge"),
  statusBadge: document.getElementById("status-badge"),
  statusText: document.getElementById("status-text"),
  statPosted: document.getElementById("stat-posted"),
  statPostedTotal: document.getElementById("stat-posted-total"),
  statSkipped: document.getElementById("stat-skipped"),
  statSkippedTotal: document.getElementById("stat-skipped-total"),
  statFailed: document.getElementById("stat-failed"),
  statFailedTotal: document.getElementById("stat-failed-total"),
  commentInput: document.getElementById("comment-input"),
  limitInput: document.getElementById("limit-input"),
  dryRunToggle: document.getElementById("dry-run-toggle"),
  autoAdvanceToggle: document.getElementById("auto-advance-toggle"),
  automationDelayInput: document.getElementById("automation-delay-input"),
  nonstopToggle: document.getElementById("nonstop-toggle"),
  panelVisibleToggle: document.getElementById("panel-visible-toggle"),
  backgroundModeToggle: document.getElementById("background-mode-toggle"),
  commentPool: document.getElementById("comment-pool"),
  poolCount: document.getElementById("pool-count"),
  randomTimingToggle: document.getElementById("random-timing-toggle"),
  delayMinInput: document.getElementById("delay-min"),
  delayMaxInput: document.getElementById("delay-max"),
  openReelsBtn: document.getElementById("open-reels-btn"),
  toggleActiveBtn: document.getElementById("toggle-active-btn"),
  resetSessionBtn: document.getElementById("reset-session-btn"),
  exportBtn: document.getElementById("export-btn"),
  clearLogsBtn: document.getElementById("clear-logs-btn"),
  logsList: document.getElementById("logs-list"),
};

function computeTotals(history) {
  const totals = { posted: 0, skipped: 0, failed: 0, dryRun: 0 };
  for (const rec of Object.values(history || {})) {
    if (rec?.status === "posted") totals.posted += 1;
    else if (rec?.status === "skipped") totals.skipped += 1;
    else if (rec?.status === "failed" || rec?.status === "rejected") totals.failed += 1;
    else if (rec?.status === "dry_run") totals.dryRun += 1;
  }
  return totals;
}

function statusBadgeClass(code) {
  if (code === "restricted" || code === "error") return "badge badge-red";
  if (code === "posted" || code === "completed") return "badge badge-green";
  if (code === "paused" || code === "login" || code === "awaiting") return "badge badge-amber";
  if (code === "active") return "badge badge-blue";
  return "badge badge-slate";
}

function render(state) {
  const settings = { ...DEFAULT_SETTINGS, ...(state.settings || {}) };
  const session = { ...DEFAULT_SESSION, ...(state.session || {}) };
  const totals = computeTotals(state.reelsHistory || {});

  el.modeBadge.textContent = settings.dryRun ? "DRY RUN" : "LIVE MODE";
  el.modeBadge.className = settings.dryRun ? "badge badge-amber" : "badge badge-green";

  el.statusBadge.textContent = session.status || "Idle";
  el.statusBadge.className = statusBadgeClass(session.statusCode);
  el.statusText.textContent = session.lastMessage || "";

  el.statPosted.textContent = String(session.posted || 0);
  el.statPostedTotal.textContent = settings.dryRun
    ? `Total: ${totals.posted} (dry: ${session.dryRun || 0})`
    : `Total: ${totals.posted}`;
  el.statSkipped.textContent = String(session.skipped || 0);
  el.statSkippedTotal.textContent = `Total: ${totals.skipped}`;
  el.statFailed.textContent = String(session.failed || 0);
  el.statFailedTotal.textContent = `Total: ${totals.failed}`;

  if (document.activeElement !== el.commentInput) {
    el.commentInput.value = settings.commentText;
  }
  if (document.activeElement !== el.limitInput) {
    el.limitInput.value = String(settings.sessionLimit);
  }
  el.dryRunToggle.checked = Boolean(settings.dryRun);
  el.autoAdvanceToggle.checked = Boolean(settings.autoAdvance);
  if (document.activeElement !== el.automationDelayInput) {
    el.automationDelayInput.value = String(settings.automationDelay ?? 8);
  }
  el.nonstopToggle.checked = Boolean(settings.nonstop);
  el.panelVisibleToggle.checked = Boolean(settings.panelVisible);
  el.backgroundModeToggle.checked = Boolean(settings.backgroundMode);

  const displayPool =
    Array.isArray(settings.commentPool) && settings.commentPool.length
      ? settings.commentPool
      : [settings.commentText || ""];
  if (document.activeElement !== el.commentPool) {
    el.commentPool.value = displayPool.join("\n");
  }
  const poolLen = Array.isArray(settings.commentPool) ? settings.commentPool.length : displayPool.length;
  el.poolCount.textContent = `${poolLen} comment${poolLen === 1 ? "" : "s"}`;
  el.randomTimingToggle.checked = Boolean(settings.randomTiming);
  const isRandomTiming = Boolean(settings.randomTiming);
  // Fixed delay and random timing are mutually exclusive.
  el.automationDelayInput.disabled = isRandomTiming;
  el.delayMinInput.disabled = !isRandomTiming;
  el.delayMaxInput.disabled = !isRandomTiming;
  if (document.activeElement !== el.delayMinInput) {
    el.delayMinInput.value = String(settings.delayMin ?? 2);
  }
  if (document.activeElement !== el.delayMaxInput) {
    el.delayMaxInput.value = String(settings.delayMax ?? 8);
  }

  if (settings.assistantActive) {
    el.toggleActiveBtn.textContent = "Pause";
    el.toggleActiveBtn.className = "btn btn-amber";
  } else {
    el.toggleActiveBtn.textContent = "Resume";
    el.toggleActiveBtn.className = "btn btn-green";
  }

  const logs = Array.isArray(state.logs) ? state.logs.slice(-40).reverse() : [];
  el.logsList.replaceChildren();
  if (logs.length === 0) {
    const empty = document.createElement("div");
    empty.className = "log-line";
    empty.textContent = "No activity yet.";
    el.logsList.appendChild(empty);
  } else {
    for (const entry of logs) {
      const row = document.createElement("div");
      const level = entry.level || "info";
      row.className = `log-line log-${level}`;
      row.textContent = `[${entry.time || "--:--:--"}] ${entry.message || ""}`;
      el.logsList.appendChild(row);
    }
  }
}

async function loadAndRender() {
  const state = await extApi.storage.local.get([
    "settings",
    "session",
    "reelsHistory",
    "logs",
  ]);
  render(state);
}

async function patchSettings(patch) {
  const { settings } = await extApi.storage.local.get(["settings"]);
  const next = { ...DEFAULT_SETTINGS, ...(settings || {}), ...patch };
  await extApi.storage.local.set({ settings: next });
}

el.commentInput.addEventListener("change", () => {
  const text = el.commentInput.value.trim();
  if (text && text.length <= 2200) {
    patchSettings({ commentText: text });
  }
});

el.commentInput.addEventListener("input", () => {
  const text = el.commentInput.value.trim();
  if (text && text.length <= 2200) {
    patchSettings({ commentText: text });
  }
});

el.limitInput.addEventListener("change", () => {
  const parsed = parseInt(el.limitInput.value, 10);
  const clamped = Number.isFinite(parsed) ? Math.max(1, Math.min(500, parsed)) : 10;
  el.limitInput.value = String(clamped);
  patchSettings({ sessionLimit: clamped });
});

el.dryRunToggle.addEventListener("change", () => {
  patchSettings({ dryRun: el.dryRunToggle.checked });
});

el.autoAdvanceToggle.addEventListener("change", () => {
  patchSettings({ autoAdvance: el.autoAdvanceToggle.checked });
});

el.automationDelayInput.addEventListener("change", () => {
  const parsed = Math.max(0, Math.floor(parseInt(el.automationDelayInput.value, 10)) || 0);
  el.automationDelayInput.value = String(parsed);
  patchSettings({ automationDelay: parsed });
});

el.nonstopToggle.addEventListener("change", () => {
  patchSettings({ nonstop: el.nonstopToggle.checked });
});

el.panelVisibleToggle.addEventListener("change", () => {
  patchSettings({ panelVisible: el.panelVisibleToggle.checked });
});

el.backgroundModeToggle.addEventListener("change", () => {
  patchSettings({ backgroundMode: el.backgroundModeToggle.checked });
});

function parsePool(text) {
  return String(text || "")
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

el.commentPool.addEventListener("input", () => {
  const pool = parsePool(el.commentPool.value);
  patchSettings({ commentPool: pool });
  el.poolCount.textContent = `${pool.length} comment${pool.length === 1 ? "" : "s"}`;
});

el.commentPool.addEventListener("change", () => {
  const pool = parsePool(el.commentPool.value);
  patchSettings({ commentPool: pool });
  el.poolCount.textContent = `${pool.length} comment${pool.length === 1 ? "" : "s"}`;
});

el.randomTimingToggle.addEventListener("change", () => {
  const isRandom = el.randomTimingToggle.checked;
  patchSettings({ randomTiming: isRandom });
  // Lock the fixed delay field when random timing is on, and lock the
  // min/max fields when it's off — mutual exclusivity, live (no popup reopen).
  el.automationDelayInput.disabled = isRandom;
  el.delayMinInput.disabled = !isRandom;
  el.delayMaxInput.disabled = !isRandom;
});

el.delayMinInput.addEventListener("change", () => {
  const parsed = Math.max(0, Math.min(8, Math.floor(parseInt(el.delayMinInput.value, 10)) || 0));
  el.delayMinInput.value = String(parsed);
  patchSettings({ delayMin: parsed });
});

el.delayMaxInput.addEventListener("change", () => {
  const parsed = Math.max(0, Math.min(8, Math.floor(parseInt(el.delayMaxInput.value, 10)) || 0));
  el.delayMaxInput.value = String(parsed);
  patchSettings({ delayMax: parsed });
});

el.openReelsBtn.addEventListener("click", () => {
  extApi.runtime.sendMessage({ type: "OPEN_REELS" });
});

el.toggleActiveBtn.addEventListener("click", async () => {
  const { settings, session } = await extApi.storage.local.get(["settings", "session"]);
  const cur = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  const nextActive = !cur.assistantActive;
  await extApi.storage.local.set({
    settings: { ...cur, assistantActive: nextActive },
    session: {
      ...DEFAULT_SESSION,
      ...(session || {}),
      status: nextActive ? "Active" : "Paused",
      statusCode: nextActive ? "active" : "paused",
      lastMessage: nextActive ? "Ready on Instagram Reels." : "Paused by user.",
    },
  });
});

el.resetSessionBtn.addEventListener("click", async () => {
  await extApi.storage.local.set({
    session: {
      ...DEFAULT_SESSION,
      startedAt: new Date().toISOString(),
      status: "Idle",
      statusCode: "idle",
      lastMessage: "Session counters reset. Saved reel history preserved.",
    },
  });
});

el.exportBtn.addEventListener("click", async () => {
  const { reelsHistory, session } = await extApi.storage.local.get([
    "reelsHistory",
    "session",
  ]);
  const payload = JSON.stringify(
    { exportedAt: new Date().toISOString(), session, reelsHistory },
    null,
    2
  );
  const blob = new Blob([payload], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "instagram_reels_history.json";
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});

el.clearLogsBtn.addEventListener("click", async () => {
  await extApi.storage.local.set({ logs: [] });
});

extApi.storage.onChanged.addListener(() => {
  loadAndRender();
});

loadAndRender();

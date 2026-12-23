// Background service worker.
// - Initializes default local storage state safely.
// - Hosts the offscreen timer hub that keeps Auto Run alive while Edge is
//   minimized, and relays its timer ticks back to the content script.
// Never reads cookies, passwords, or external sites.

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

const extApi = globalThis.browser ?? globalThis.chrome;

extApi.runtime.onInstalled.addListener(async () => {
  const existing = await extApi.storage.local.get([
    "settings",
    "session",
    "reelsHistory",
    "logs",
  ]);
  const updates = {};
  if (!existing.settings) {
    updates.settings = DEFAULT_SETTINGS;
  } else {
    const merged = { ...DEFAULT_SETTINGS, ...existing.settings };
    if (JSON.stringify(merged) !== JSON.stringify(existing.settings)) {
      updates.settings = merged;
    }
  }
  if (!existing.session) {
    updates.session = DEFAULT_SESSION;
  }
  if (!existing.reelsHistory) {
    updates.reelsHistory = {};
  }
  if (!Array.isArray(existing.logs)) {
    updates.logs = [];
  }
  if (Object.keys(updates).length > 0) {
    await extApi.storage.local.set(updates);
  }
});

// ── Offscreen timer hub ─────────────────────────────────────────────────────
// Content scripts cannot create workers from extension URLs (cross-origin), so
// the unthrottled worker lives in a hidden offscreen document owned by the
// extension. See offscreen.js / worker-timer.js.

let offscreenCreating = null;
let offscreenAssumed = false;

async function hasOffscreenDocument() {
  if (!extApi.offscreen) return false;
  try {
    if (typeof extApi.runtime.getContexts === "function") {
      const contexts = await extApi.runtime.getContexts({
        contextTypes: ["OFFSCREEN_DOCUMENT"],
        documentUrls: [extApi.runtime.getURL("offscreen.html")],
      });
      return contexts.length > 0;
    }
  } catch (_err) {
    // Fall through to the cached flag below.
  }
  return offscreenAssumed;
}

async function ensureOffscreenDocument() {
  if (!extApi.offscreen?.createDocument) return false;
  if (await hasOffscreenDocument()) return true;
  if (offscreenCreating) {
    await offscreenCreating;
    return hasOffscreenDocument();
  }
  offscreenCreating = (async () => {
    try {
      await extApi.offscreen.createDocument({
        url: "offscreen.html",
        reasons: ["WORKERS"],
        justification:
          "Runs an unthrottled timer worker so the Reels assistant keeps working while the Edge window is minimized.",
      });
      offscreenAssumed = true;
    } catch (err) {
      // "Only a single offscreen document may be created." — it already exists.
      if (String(err?.message || err).toLowerCase().includes("single offscreen")) {
        offscreenAssumed = true;
      }
    }
  })();
  try {
    await offscreenCreating;
  } finally {
    offscreenCreating = null;
  }
  return hasOffscreenDocument();
}

async function forwardTimerCommand(message, sender) {
  const tabId = sender?.tab?.id;
  if (typeof tabId !== "number") return { ok: false };

  const ready = await ensureOffscreenDocument();
  if (!ready) return { ok: false };

  const payload = {
    type: "IGRA_OFFSCREEN_CMD",
    cmd: message.cmd,
    tabId,
    frameId: sender.frameId || 0,
    clientId: message.clientId,
    id: message.id,
    ms: message.ms,
  };

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const res = await extApi.runtime.sendMessage(payload);
      if (res?.ok !== false) return { ok: true };
    } catch (_err) {
      // Offscreen listener may still be booting — retry once.
    }
    if (attempt === 0) {
      await new Promise((resolve) => setTimeout(resolve, 120));
    }
  }
  return { ok: false };
}

extApi.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message) return false;

  if (message.type === "OPEN_REELS") {
    extApi.tabs.create({ url: "https://www.instagram.com/reels/" });
    sendResponse({ ok: true });
    return true;
  }
  if (message.type === "UPDATE_BADGE") {
    const text = String(message.text || "");
    const color = String(message.color || "#3b82f6");
    extApi.action.setBadgeText({ text });
    extApi.action.setBadgeBackgroundColor({ color });
    sendResponse({ ok: true });
    return true;
  }

  // Content script asks whether the throttling-free timer hub can be used.
  if (message.type === "IGRA_TIMER_ENSURE") {
    ensureOffscreenDocument()
      .then((ok) => sendResponse({ ok }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Content script schedules / cancels a timer → relay to the offscreen worker.
  if (message.type === "IGRA_TIMER_CMD") {
    forwardTimerCommand(message, sender)
      .then((result) => sendResponse(result))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Offscreen worker timer fired → deliver the tick to the originating tab.
  if (message.type === "IGRA_TIMER_TICK") {
    const tabId = Number(message.tabId);
    const frameId = Math.max(0, Number(message.frameId) || 0);
    if (!Number.isFinite(tabId) || !extApi.tabs?.sendMessage) {
      sendResponse({ ok: false });
      return false;
    }
    extApi.tabs
      .sendMessage(
        tabId,
        { type: "IGRA_TIMER_TICK", clientId: message.clientId, id: message.id },
        { frameId }
      )
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  // Background mode keep-alive: pin the tab so memory pressure can't discard it
  // while Auto Run is working in the background.
  if (message.type === "IGRA_TAB_KEEPALIVE") {
    const tabId = sender?.tab?.id;
    if (typeof tabId !== "number" || !extApi.tabs?.update) {
      sendResponse({ ok: false });
      return false;
    }
    extApi.tabs
      .update(tabId, { autoDiscardable: !message.on })
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }

  return false;
});

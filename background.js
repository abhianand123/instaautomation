// Background service worker: initializes default local storage state safely.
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

extApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message?.type === "OPEN_REELS") {
    extApi.tabs.create({ url: "https://www.instagram.com/reels/" });
    sendResponse({ ok: true });
    return true;
  }
  if (message?.type === "UPDATE_BADGE") {
    const text = String(message.text || "");
    const color = String(message.color || "#3b82f6");
    extApi.action.setBadgeText({ text });
    extApi.action.setBadgeBackgroundColor({ color });
    sendResponse({ ok: true });
    return true;
  }
  return false;
});

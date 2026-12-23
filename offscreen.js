// Offscreen document (extension origin, no visible surface).
// It owns a dedicated Web Worker that schedules timers for content scripts.
// The worker keeps ticking at full speed while the Edge window is minimized,
// where normal page timers get throttled or frozen.
// Only handles timer bookkeeping — never touches Instagram or user data.

const extApi = globalThis.browser ?? globalThis.chrome;
const worker = new Worker("worker-timer.js");

// key -> { tabId, frameId, clientId, id, kind }
const timers = new Map();

function keyFor(tabId, frameId, clientId, id) {
  return `${tabId}:${frameId}:${clientId}:${id}`;
}

worker.onmessage = (event) => {
  const data = event.data || {};
  if (data.type !== "tick") return;
  const meta = timers.get(data.id);
  if (!meta) return;
  if (meta.kind === "timeout") {
    timers.delete(data.id);
  }
  // Wake the service worker, which relays the tick to the originating tab.
  extApi.runtime
    .sendMessage({
      type: "IGRA_TIMER_TICK",
      tabId: meta.tabId,
      frameId: meta.frameId,
      clientId: meta.clientId,
      id: meta.id,
    })
    .catch(() => {});
};

extApi.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (!message || message.type !== "IGRA_OFFSCREEN_CMD") return false;
  const { cmd, tabId, frameId, clientId, id, ms } = message;
  const frame = Number(frameId) || 0;

  if (cmd === "clearAll") {
    const prefix = `${tabId}:${frame}:${clientId}:`;
    for (const key of Array.from(timers.keys())) {
      if (key.startsWith(prefix)) {
        timers.delete(key);
        worker.postMessage({ cmd: "clearTimer", id: key });
      }
    }
    sendResponse({ ok: true });
    return true;
  }

  if (cmd === "setTimeout" || cmd === "setInterval") {
    const key = keyFor(tabId, frame, clientId, id);
    timers.set(key, {
      tabId,
      frameId: frame,
      clientId,
      id,
      kind: cmd === "setTimeout" ? "timeout" : "interval",
    });
    worker.postMessage({
      cmd,
      id: key,
      ms: Number(ms) || 0,
    });
    sendResponse({ ok: true });
    return true;
  }

  if (cmd === "clearTimer") {
    const key = keyFor(tabId, frame, clientId, id);
    timers.delete(key);
    worker.postMessage({ cmd: "clearTimer", id: key });
    sendResponse({ ok: true });
    return true;
  }

  return false;
});

// Dedicated timer worker hosted by the extension's offscreen document.
// Worker timers are NOT subject to the 1/sec (and after 5 minutes 1/min)
// background throttling Chromium applies to page timers when the browser
// window is minimized. The content script's sleeps are driven from here, so
// Auto Run keeps its rhythm while Edge is minimized.

const timeouts = new Map();
const intervals = new Map();

function clearTimer(id) {
  if (timeouts.has(id)) {
    clearTimeout(timeouts.get(id));
    timeouts.delete(id);
  }
  if (intervals.has(id)) {
    clearInterval(intervals.get(id));
    intervals.delete(id);
  }
}

self.onmessage = (event) => {
  const msg = event.data || {};
  const id = msg.id;

  if (msg.cmd === "setTimeout") {
    clearTimer(id);
    const delay = Math.max(0, Number(msg.ms) || 0);
    const handle = setTimeout(() => {
      timeouts.delete(id);
      self.postMessage({ type: "tick", id });
    }, delay);
    timeouts.set(id, handle);
    return;
  }

  if (msg.cmd === "setInterval") {
    clearTimer(id);
    const delay = Math.max(10, Number(msg.ms) || 0);
    const handle = setInterval(() => {
      self.postMessage({ type: "tick", id });
    }, delay);
    intervals.set(id, handle);
    return;
  }

  if (msg.cmd === "clearTimer") {
    clearTimer(id);
    return;
  }

  if (msg.cmd === "ping") {
    self.postMessage({ type: "pong", id: 0 });
  }
};

(() => {
  "use strict";

  if (window.__igraInitialized) {
    return;
  }
  window.__igraInitialized = true;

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
    lastMessage: "Ready on Instagram Reels.",
    startedAt: new Date().toISOString(),
  };

  const REEL_ID_RE = /\/(?:reels?|p)\/([A-Za-z0-9_-]{3,})(?:\/|$|\?)/;
  const RESERVED = new Set([
    "reel",
    "reels",
    "p",
    "explore",
    "direct",
    "accounts",
    "stories",
    "about",
    "legal",
  ]);

  const RESTRICTED_URL_MARKERS = [
    ["/challenge/", "checkpoint"],
    ["/checkpoint/", "checkpoint"],
    ["/captcha/", "captcha"],
    ["/accounts/suspended/", "action_block"],
    ["/accounts/disabled/", "action_block"],
    ["/accounts/onetap_challenge/", "checkpoint"],
  ];

  const CAPTCHA_MARKERS = [
    "confirm you're human",
    "confirm you are human",
    "i'm not a robot",
    "security check",
    "complete the captcha",
    "solve the captcha",
    "verify you are human",
  ];

  const CHECKPOINT_MARKERS = [
    "verify it's you",
    "verify it is you",
    "help us confirm you own this account",
    "suspicious activity",
    "unusual activity",
    "enter the confirmation code",
    "security checkpoint",
    "your account has been suspended",
    "your account has been disabled",
  ];

  const RATE_LIMIT_MARKERS = [
    "too many requests",
    "please wait a few minutes before you try again",
    "please wait a few minutes",
    "rate limit",
    "http error 429",
    "slow down",
  ];

  const ACTION_BLOCK_MARKERS = [
    "action blocked",
    "try again later",
    "we restrict certain activity",
    "temporarily blocked",
    "you can't comment right now",
    "commenting is temporarily restricted",
    "feature is temporarily unavailable",
    "this action was blocked",
  ];

  const COMMENT_REJECT_MARKERS = [
    "couldn't post comment",
    "could not post comment",
    "comment couldn't be posted",
    "comment could not be posted",
    "comment was removed",
    "comment looks like spam",
    "comment rejected",
    "failed to post comment",
    "couldn't post your comment",
    "not allowed to comment",
  ];

  const COMMENT_SUCCESS_MARKERS = [
    "comment posted",
    "your comment was posted",
    "posted successfully",
  ];

  const state = {
    settings: { ...DEFAULT_SETTINGS },
    session: { ...DEFAULT_SESSION },
    history: {},
    logs: [],
    currentReel: null,
    minimized: false,
    busy: false,
    automating: false,
    automationStopRequested: false,
    restrictedDetail: "",
    lastStatusMessage: "",
    lastRenderSig: "",
  };

  let ui = null;
  let lastUrl = window.location.href;
  let scanTimer = null;

  function norm(text) {
    return String(text || "").replace(/\s+/g, " ").trim();
  }

  function isVisible(node) {
    if (!node || typeof node.getBoundingClientRect !== "function") return false;
    const r = node.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return false;
    const style = window.getComputedStyle(node);
    return style.display !== "none" && style.visibility !== "hidden" && style.opacity !== "0";
  }

  function extractReelId(url) {
    if (!url) return null;
    let pathname = url;
    try {
      pathname = new URL(url, window.location.origin).pathname;
    } catch (_err) {
      pathname = String(url);
    }
    const match = REEL_ID_RE.exec(pathname);
    if (!match) return null;
    const id = match[1];
    return RESERVED.has(id.toLowerCase()) ? null : id;
  }

  function nowTime() {
    const d = new Date();
    return d.toTimeString().slice(0, 8);
  }

  // ── Background mode ──────────────────────────────────────────────────────
  // Chromium throttles page timers when the browser window is minimized or
  // hidden (at most 1 tick/sec, then 1 tick/minute after 5 minutes), which
  // stalls Auto Run. Background mode fixes that with two layers:
  //   1. Every sleep in this script is scheduled by a dedicated Web Worker
  //      living in an extension offscreen document (worker timers are never
  //      throttled). The content script talks to it through the service worker.
  //   2. While Auto Run is active, a near-silent (-56 dBFS) WebAudio heartbeat
  //      marks the tab as "playing audio" (above Chromium's -72 dBFS silence
  //      threshold but effectively inaudible), so Edge/Chrome neither
  //      intensely throttle nor freeze/sleep the tab; the tab is also pinned
  //      non-discardable so memory pressure can't unload it.
  const bgTimer = {
    clientId: `igra-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    seq: 0,
    pending: new Map(), // local id -> { fire }
    hubUsable: false,
    hubPromise: null,
  };

  const bgKeepAlive = {
    active: false,
    audioCtx: null,
    audioOsc: null,
    audioGain: null,
  };

  function ensureTimerHub() {
    if (!state.settings.backgroundMode) return Promise.resolve(false);
    if (!extApi?.runtime?.sendMessage) return Promise.resolve(false);
    if (bgTimer.hubUsable) return Promise.resolve(true);
    if (bgTimer.hubPromise) return bgTimer.hubPromise;
    bgTimer.hubPromise = Promise.resolve()
      .then(() => extApi.runtime.sendMessage({ type: "IGRA_TIMER_ENSURE" }))
      .then((res) => {
        bgTimer.hubUsable = Boolean(res?.ok);
        bgTimer.hubPromise = null;
        return bgTimer.hubUsable;
      })
      .catch(() => {
        bgTimer.hubUsable = false;
        bgTimer.hubPromise = null;
        return false;
      });
    return bgTimer.hubPromise;
  }

  function notifyBgTimerHub(message) {
    if (!bgTimer.hubUsable) return;
    const recover = () => {
      bgTimer.hubUsable = false;
      // Re-check the offscreen hub once (deduped) so later timers can use it.
      ensureTimerHub();
    };
    try {
      const maybePromise = extApi.runtime.sendMessage(message);
      if (maybePromise && typeof maybePromise.catch === "function") {
        maybePromise.catch(recover);
      }
    } catch (_err) {
      recover();
    }
  }

  // setTimeout that keeps accurate timing while the window is minimized.
  // Returns a cancel function. Falls back to a plain page timer when
  // background mode is off or the hub is unavailable.
  function scheduleTimer(fn, ms) {
    const delay = Math.max(0, Number(ms) || 0);
    if (state.settings.backgroundMode && bgTimer.hubUsable) {
      const id = ++bgTimer.seq;
      let settled = false;
      let localTimer = null;
      let usedLocalFallback = false;

      const fire = () => {
        if (settled) return;
        settled = true;
        bgTimer.pending.delete(id);
        if (localTimer) clearTimeout(localTimer);
        fn();
      };

      const fallbackToLocalTimer = () => {
        if (settled || usedLocalFallback) return;
        usedLocalFallback = true;
        bgTimer.pending.delete(id);
        if (localTimer) clearTimeout(localTimer);
        localTimer = setTimeout(fire, delay);
      };

      bgTimer.pending.set(id, { fire });

      // Emergency safety net in case the offscreen document disappears.
      localTimer = setTimeout(fire, delay + 6000);

      try {
        const sent = extApi.runtime.sendMessage({
          type: "IGRA_TIMER_CMD",
          cmd: "setTimeout",
          id,
          ms: delay,
          clientId: bgTimer.clientId,
        });
        if (sent && typeof sent.then === "function") {
          sent.then(
            (res) => {
              if (res && res.ok === false) {
                bgTimer.hubUsable = false;
                fallbackToLocalTimer();
              }
            },
            () => {
              bgTimer.hubUsable = false;
              fallbackToLocalTimer();
              ensureTimerHub();
            }
          );
        }
      } catch (_err) {
        bgTimer.hubUsable = false;
        fallbackToLocalTimer();
        ensureTimerHub();
      }

      return () => {
        if (settled) return;
        settled = true;
        bgTimer.pending.delete(id);
        if (localTimer) clearTimeout(localTimer);
        notifyBgTimerHub({
          type: "IGRA_TIMER_CMD",
          cmd: "clearTimer",
          id,
          clientId: bgTimer.clientId,
        });
      };
    }

    const nativeId = setTimeout(fn, delay);
    return () => clearTimeout(nativeId);
  }

  function sleep(ms) {
    return new Promise((resolve) => {
      scheduleTimer(resolve, ms);
    });
  }

  let pendingInterruptSleep = null;

  // Sleep that resolves early if the user stops automation.
  function interruptibleSleep(ms) {
    if (state.automationStopRequested || !state.automating) return Promise.resolve();
    return new Promise((resolve) => {
      let settled = false;
      let cancelTimer = null;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (cancelTimer) cancelTimer();
        if (pendingInterruptSleep === finish) pendingInterruptSleep = null;
        resolve();
      };
      pendingInterruptSleep = finish;
      cancelTimer = scheduleTimer(finish, ms);
    });
  }

  function ensureKeepAliveAudio() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      if (!bgKeepAlive.audioCtx) {
        bgKeepAlive.audioCtx = new AudioCtx();
        bgKeepAlive.audioOsc = bgKeepAlive.audioCtx.createOscillator();
        bgKeepAlive.audioOsc.type = "sine";
        bgKeepAlive.audioOsc.frequency.value = 440;
        bgKeepAlive.audioGain = bgKeepAlive.audioCtx.createGain();
        bgKeepAlive.audioGain.gain.value = 0;
        bgKeepAlive.audioOsc.connect(bgKeepAlive.audioGain);
        bgKeepAlive.audioGain.connect(bgKeepAlive.audioCtx.destination);
        bgKeepAlive.audioOsc.start();
      }
      // ~-56 dBFS RMS: above Chromium's -72 dBFS "audible" threshold (so the
      // tab counts as playing audio) but effectively inaudible to humans.
      bgKeepAlive.audioGain.gain.value = 0.002;
      if (bgKeepAlive.audioCtx.state !== "running") {
        bgKeepAlive.audioCtx.resume().catch(() => {});
      }
    } catch (_err) {
      // Audio keep-alive is best-effort; worker timers still run unthrottled.
    }
  }

  // Fully tear down the heartbeat AudioContext. Silencing the gain is not
  // enough: a live AudioContext keeps the tab flagged as "playing audio" (and
  // shows Edge's speaker icon), so we close it to release that exemption the
  // moment Auto Run stops.
  function teardownKeepAliveAudio() {
    const ctx = bgKeepAlive.audioCtx;
    const osc = bgKeepAlive.audioOsc;
    const gain = bgKeepAlive.audioGain;
    bgKeepAlive.audioCtx = null;
    bgKeepAlive.audioOsc = null;
    bgKeepAlive.audioGain = null;
    try {
      if (gain) {
        gain.gain.value = 0;
        gain.disconnect();
      }
    } catch (_err) {
      // ignore
    }
    try {
      if (osc) {
        osc.stop();
        osc.disconnect();
      }
    } catch (_err) {
      // ignore
    }
    try {
      if (ctx && ctx.state !== "closed") {
        ctx.close().catch(() => {});
      }
    } catch (_err) {
      // ignore
    }
  }

  function startBackgroundKeepAlive() {
    if (!state.settings.backgroundMode || bgKeepAlive.active) return;
    bgKeepAlive.active = true;
    // Retry the timer hub on every run start in case an earlier attempt failed.
    ensureTimerHub();
    // Must be called from the Auto Run click gesture so the AudioContext is
    // allowed to start (autoplay policy).
    ensureKeepAliveAudio();
    // Keep the tab pinned (not discardable) while automation runs.
    try {
      const sent = extApi.runtime.sendMessage({ type: "IGRA_TAB_KEEPALIVE", on: true });
      if (sent && typeof sent.catch === "function") sent.catch(() => {});
    } catch (_err) {
      // ignore
    }
    updateUI();
  }

  function stopBackgroundKeepAlive() {
    if (!bgKeepAlive.active) return;
    bgKeepAlive.active = false;
    teardownKeepAliveAudio();
    try {
      const sent = extApi.runtime.sendMessage({ type: "IGRA_TAB_KEEPALIVE", on: false });
      if (sent && typeof sent.catch === "function") sent.catch(() => {});
    } catch (_err) {
      // ignore
    }
    updateUI();
  }

  // Timer ticks relayed back from the offscreen worker.
  if (extApi?.runtime?.onMessage) {
    extApi.runtime.onMessage.addListener((message) => {
      if (!message || message.type !== "IGRA_TIMER_TICK") return false;
      if (message.clientId !== bgTimer.clientId) return false;
      const entry = bgTimer.pending.get(message.id);
      if (entry) entry.fire();
      return false;
    });
  }

  function hasExtensionStorage() {
    return Boolean(extApi && extApi.storage && extApi.storage.local);
  }

  async function loadStateFromStorage() {
    if (!hasExtensionStorage()) return;
    const data = await extApi.storage.local.get([
      "settings",
      "session",
      "reelsHistory",
      "logs",
    ]);
    state.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
    state.session = { ...DEFAULT_SESSION, ...(data.session || {}) };
    state.history = data.reelsHistory || {};
    state.logs = Array.isArray(data.logs) ? data.logs : [];
  }

  async function saveSettingsPatch(patch) {
    state.settings = { ...state.settings, ...patch };
    if (hasExtensionStorage()) {
      await extApi.storage.local.set({ settings: state.settings });
    }
    if (patch.backgroundMode === true) {
      ensureTimerHub().then((ok) => {
        if (ok && state.automating) startBackgroundKeepAlive();
      });
    } else if (patch.backgroundMode === false) {
      if (bgKeepAlive.active) stopBackgroundKeepAlive();
      bgTimer.hubUsable = false;
    }
    updateUI();
  }

  async function saveSessionAndLog(sessionPatch, logMessage, level = "info") {
    state.session = { ...state.session, ...sessionPatch };
    if (logMessage) {
      state.lastStatusMessage = logMessage;
      state.logs.push({ time: nowTime(), level, message: logMessage });
      if (state.logs.length > 200) {
        state.logs = state.logs.slice(-200);
      }
    }
    if (hasExtensionStorage()) {
      await extApi.storage.local.set({
        session: state.session,
        logs: state.logs,
      });
    }
    updateUI();
  }

  async function saveHistoryEntry(reelId, reelUrl, status, commentText, message) {
    const existing = state.history[reelId];
    if (existing && existing.status === "posted") {
      throw new Error(`Reel ${reelId} already has a posted comment.`);
    }
    if (existing && existing.status !== "dry_run" && status === "posted") {
      throw new Error(`Reel ${reelId} already recorded as '${existing.status}'.`);
    }
    const now = new Date().toISOString();
    state.history[reelId] = {
      reelId,
      reelUrl,
      status,
      commentText: commentText || "",
      message: message || "",
      dryRun: status === "dry_run",
      createdAt: existing?.createdAt || now,
      updatedAt: now,
    };
    if (hasExtensionStorage()) {
      await extApi.storage.local.set({ reelsHistory: state.history });
    }
  }

  function detectSafetyRestriction() {
    const url = (window.location.href || "").toLowerCase();
    for (const [marker, kind] of RESTRICTED_URL_MARKERS) {
      if (url.includes(marker)) {
        return { kind, detail: `Restricted URL (${marker})` };
      }
    }

    const captchaFrames = Array.from(
      document.querySelectorAll(
        "iframe[src*='recaptcha' i], iframe[src*='hcaptcha' i], iframe[src*='turnstile' i], iframe[src*='captcha' i]"
      )
    ).filter(isVisible);
    if (captchaFrames.length > 0) {
      return { kind: "captcha", detail: "Embedded CAPTCHA / anti-bot frame detected." };
    }

    const alertNodes = Array.from(
      document.querySelectorAll(
        "[role='alert'], [role='status'], [role='dialog'], [data-testid='restriction-banner'], [data-testid='comment-error']"
      )
    ).filter((n) => !n.closest("#igra-panel") && isVisible(n));
    const focused = norm(
      `${document.title || ""} ${alertNodes.map((n) => n.innerText || n.textContent || "").join(" ")}`
    ).toLowerCase();

    const hasVideo = Array.from(document.querySelectorAll("video")).some((v) => {
      const r = v.getBoundingClientRect();
      return r.width > 80 && r.height > 80;
    });
    const bodySlice = !hasVideo
      ? norm((document.body && document.body.innerText) || "").slice(0, 3500).toLowerCase()
      : norm(
          Array.from(document.querySelectorAll("main h1, main h2"))
            .map((h) => h.innerText || "")
            .join(" ")
        ).toLowerCase();
    const full = `${focused} ${bodySlice}`;

    for (const [markers, kind, target] of [
      [CAPTCHA_MARKERS, "captcha", full],
      [CHECKPOINT_MARKERS, "checkpoint", full],
      [RATE_LIMIT_MARKERS, "rate_limit", full],
      [ACTION_BLOCK_MARKERS, "action_block", focused],
    ]) {
      for (const marker of markers) {
        if (target.includes(marker)) {
          return { kind, detail: `Detected ${kind.replace("_", " ")}: "${marker}"` };
        }
      }
    }

    for (const marker of [
      "we restrict certain activity",
      "this action was blocked",
      "action blocked",
      "commenting is temporarily restricted",
    ]) {
      if (full.includes(marker)) {
        return { kind: "action_block", detail: `Detected action block: "${marker}"` };
      }
    }

    return null;
  }

  function isLoggedOut() {
    const url = (window.location.href || "").toLowerCase();
    if (url.includes("/accounts/login") || url.includes("/accounts/emailsignup")) {
      return true;
    }
    const pwInputs = Array.from(
      document.querySelectorAll("input[type='password'], input[name='password']")
    ).filter((el) => !el.closest("#igra-panel") && isVisible(el));
    return pwInputs.length > 0;
  }

  function visibleArea(el) {
    const vh = window.innerHeight || 800;
    const vw = window.innerWidth || 1200;
    const r = el.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) return 0;
    const x = Math.max(0, Math.min(r.right, vw) - Math.max(r.left, 0));
    const y = Math.max(0, Math.min(r.bottom, vh) - Math.max(r.top, 0));
    return x * y;
  }

  function detectVisibleReel() {
    const candidates = Array.from(
      document.querySelectorAll('[data-reel-id], article, main section, [data-testid="reel-card"]')
    ).filter((el) => {
      if (el.closest("#igra-panel")) return false;
      const r = el.getBoundingClientRect();
      return r.width >= 120 && r.height >= 120 && visibleArea(el) > 0;
    });

    let best = null;
    let bestArea = 0;
    for (const el of candidates) {
      const area = visibleArea(el);
      if (area > bestArea) {
        bestArea = area;
        best = el;
      }
    }

    if (!best) {
      const videos = Array.from(document.querySelectorAll("video")).filter((v) => visibleArea(v) > 0);
      for (const v of videos) {
        const area = visibleArea(v);
        if (area > bestArea) {
          bestArea = area;
          best = v.closest("[data-reel-id], article, section, main") || v.parentElement;
        }
      }
    }

    let reelId = "";
    let reelUrl = "";
    if (best) {
      const dataEl = best.hasAttribute("data-reel-id")
        ? best
        : best.querySelector("[data-reel-id]") || best.closest("[data-reel-id]");
      if (dataEl) {
        reelId = norm(dataEl.getAttribute("data-reel-id"));
      }
      const link =
        best.querySelector('a[href*="/reel/"], a[href*="/reels/"]') ||
        best.closest('a[href*="/reel/"], a[href*="/reels/"]');
      if (link && link.href) {
        reelUrl = link.href;
        if (!reelId) reelId = extractReelId(link.href) || "";
      }
    }

    const pageId = extractReelId(window.location.href);
    if (!reelId && pageId) {
      reelId = pageId;
      reelUrl = window.location.href;
    }

    if (!reelId) return null;
    if (!reelUrl) {
      reelUrl = `${window.location.origin}/reel/${reelId}/`;
    }
    return { reelId, reelUrl };
  }

  function isExcludedInput(el) {
    if (!el || el.closest("#igra-panel")) return true;
    const hint = `${el.getAttribute("aria-label") || ""} ${el.getAttribute("placeholder") || ""}`.toLowerCase();
    return hint.includes("search") || hint.includes("message") || hint.includes("ask meta ai");
  }

  function findCommentInput() {
    // Pass 1: explicit comment aria-label / placeholder selectors across entire document (including portals)
    const explicitSelector = [
      "input[placeholder*='comment' i]",
      "input[aria-label*='comment' i]",
      "textarea[placeholder*='comment' i]",
      "textarea[aria-label*='comment' i]",
      "[contenteditable='true'][aria-label*='comment' i]",
      "[contenteditable='true'][placeholder*='comment' i]",
      "[role='textbox'][aria-label*='comment' i]",
      "[contenteditable='true'][data-lexical-editor='true']",
    ].join(", ");
    const explicit = Array.from(document.querySelectorAll(explicitSelector)).find(
      (el) => !isExcludedInput(el) && isVisible(el)
    );
    if (explicit) return explicit;

    // Pass 2: generic input / textarea / contenteditable inside any Comments popover/dialog/portal
    const allInputs = Array.from(
      document.querySelectorAll(
        "input[type='text'], input:not([type]), textarea, div[contenteditable='true'], [role='textbox']"
      )
    );
    for (const el of allInputs) {
      if (isExcludedInput(el) || !isVisible(el)) continue;
      let curr = el.parentElement;
      for (let depth = 0; depth < 8 && curr && curr !== document.body; depth += 1) {
        const text = norm(curr.innerText || curr.textContent).toLowerCase();
        if (
          text.includes("add a comment") ||
          text.includes("comments") ||
          curr.matches("[role='dialog'], [data-testid='comments-panel'], form")
        ) {
          return el;
        }
        curr = curr.parentElement;
      }
    }
    return null;
  }

  async function activateCommentPlaceholder() {
    const candidates = Array.from(
      document.querySelectorAll("div, span, p, label, button, [role='button']")
    ).filter((el) => {
      if (el.closest("#igra-panel") || !isVisible(el)) return false;
      const t = norm(el.innerText || el.textContent).toLowerCase();
      return t === "add a comment..." || t === "add a comment…" || t === "add a comment";
    });
    if (candidates.length === 0) return null;
    // Prefer the innermost matching node
    const target = candidates[candidates.length - 1];
    target.click();
    const deadline = Date.now() + 900;
    while (Date.now() < deadline) {
      await sleep(100);
      const found = findCommentInput();
      if (found) return found;
    }
    return null;
  }

  function closestClickable(el) {
    if (!el) return null;
    return el.closest("button, [role='button'], a") || el;
  }

  function findCommentButton(reel) {
    const selector = [
      "button[data-testid='comment-button']",
      "button[aria-label='Comment']",
      "button[aria-label='Comments']",
      "button[aria-label='View comments']",
      "[role='button'][aria-label='Comment']",
      "[role='button'][aria-label='Comments']",
      "svg[aria-label='Comment']",
    ].join(", ");

    if (reel && reel.reelId) {
      const root = document.querySelector(`[data-reel-id="${CSS.escape(reel.reelId)}"]`);
      if (root) {
        const scoped = Array.from(root.querySelectorAll(selector)).find(
          (n) => !n.closest("#igra-panel") && isVisible(n)
        );
        if (scoped) return closestClickable(scoped);
      }
    }

    const candidates = Array.from(document.querySelectorAll(selector)).filter(
      (n) => !n.closest("#igra-panel") && isVisible(n)
    );
    if (candidates.length === 0) return null;
    const cy = (window.innerHeight || 800) / 2;
    candidates.sort((a, b) => {
      const ra = a.getBoundingClientRect();
      const rb = b.getBoundingClientRect();
      return Math.abs(ra.top + ra.height / 2 - cy) - Math.abs(rb.top + rb.height / 2 - cy);
    });
    return closestClickable(candidates[0]);
  }

  function readInputText(el) {
    if (!el) return "";
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      return el.value || "";
    }
    return el.textContent || "";
  }

  function setInputText(el, text) {
    const targetNorm = norm(text);
    el.click();
    el.focus();

    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      const proto =
        el.tagName === "TEXTAREA"
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) {
        setter.call(el, text);
      } else {
        el.value = text;
      }
      el.dispatchEvent(new Event("input", { bubbles: true }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
      el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
      return norm(readInputText(el)).includes(targetNorm);
    }

    // Meta Lexical / contenteditable rich-text editor sequence:
    const selectAll = () => {
      const sel = window.getSelection();
      if (sel) {
        const range = document.createRange();
        range.selectNodeContents(el);
        sel.removeAllRanges();
        sel.addRange(range);
      }
    };

    // Attempt 1: synthetic paste event (Lexical's clipboard plugin handles text/plain natively)
    try {
      selectAll();
      const dt = new DataTransfer();
      dt.setData("text/plain", text);
      const pasteEvent = new ClipboardEvent("paste", {
        clipboardData: dt,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      el.dispatchEvent(pasteEvent);
      if (norm(readInputText(el)).includes(targetNorm)) {
        el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
        return true;
      }
    } catch (_err) {
      // Proceed to next strategy.
    }

    // Attempt 2: beforeinput insertText event (Lexical input listener)
    try {
      selectAll();
      const beforeInput = new InputEvent("beforeinput", {
        inputType: "insertText",
        data: text,
        bubbles: true,
        cancelable: true,
        composed: true,
      });
      el.dispatchEvent(beforeInput);
      if (norm(readInputText(el)).includes(targetNorm)) {
        el.dispatchEvent(
          new InputEvent("input", {
            inputType: "insertText",
            data: text,
            bubbles: true,
            cancelable: true,
            composed: true,
          })
        );
        return true;
      }
    } catch (_err) {
      // Proceed to next strategy.
    }

    // Attempt 3: execCommand('insertText')
    try {
      selectAll();
      document.execCommand("insertText", false, text);
      if (norm(readInputText(el)).includes(targetNorm)) {
        el.dispatchEvent(
          new InputEvent("input", {
            inputType: "insertText",
            data: text,
            bubbles: true,
            cancelable: true,
            composed: true,
          })
        );
        el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
        return true;
      }
    } catch (_err) {
      // Proceed to DOM fallback.
    }

    // Attempt 4: direct text node + native InputEvent so React/Lexical syncs state
    const p = document.createElement("p");
    p.textContent = text;
    el.replaceChildren(p);
    el.dispatchEvent(
      new InputEvent("input", {
        bubbles: true,
        cancelable: true,
        composed: true,
        inputType: "insertText",
        data: text,
      })
    );
    el.dispatchEvent(new Event("change", { bubbles: true }));
    el.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: " " }));
    return norm(readInputText(el)).includes(targetNorm);
  }

  async function copyToClipboard(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (_err) {
      const temp = document.createElement("textarea");
      temp.value = text;
      temp.style.position = "fixed";
      temp.style.opacity = "0";
      document.body.appendChild(temp);
      temp.select();
      let ok = false;
      try {
        ok = document.execCommand("copy");
      } finally {
        temp.remove();
      }
      return ok;
    }
  }

  function countMatchingComments(commentText) {
    const target = norm(commentText).toLowerCase();
    if (!target) return 0;
    const containers = document.querySelectorAll(
      '[data-testid="comment-item"], [data-testid="comment-list"], [data-comment-list], [role="dialog"], section, ul'
    );
    const seen = new Set();
    let count = 0;

    for (const root of containers) {
      if (root.closest("#igra-panel")) continue;
      const nodes = root.querySelectorAll("span, p, div, li");
      for (const el of nodes) {
        if (seen.has(el) || el.closest("#igra-panel")) continue;
        const tag = el.tagName.toLowerCase();
        if (tag === "textarea" || tag === "input" || tag === "button") continue;
        if (el.isContentEditable || el.closest('[contenteditable="true"]')) continue;
        if (el.closest('button, [role="button"], form')) continue;
        if (!isVisible(el)) continue;
        if (norm(el.textContent).toLowerCase() !== target) continue;

        const hasMatchingChild = Array.from(el.querySelectorAll("span, p, div, li")).some(
          (child) => norm(child.textContent).toLowerCase() === target
        );
        if (hasMatchingChild) continue;

        seen.add(el);
        count += 1;
      }
    }
    return count;
  }

  function findPostButton(inputEl) {
    // Walk up up to 6 ancestors (handles sibling Post buttons outside <form>)
    const scopes = [];
    const form = inputEl.closest("form");
    const dialog = inputEl.closest('[role="dialog"]');
    const panel = inputEl.closest('[data-testid="comments-panel"]');
    if (form) scopes.push(form);
    if (panel) scopes.push(panel);
    if (dialog) scopes.push(dialog);
    let curr = inputEl.parentElement;
    for (let i = 0; i < 6 && curr && curr !== document.body; i += 1) {
      if (!scopes.includes(curr)) scopes.push(curr);
      curr = curr.parentElement;
    }

    for (const scope of scopes) {
      const candidates = Array.from(scope.querySelectorAll('button, [role="button"], svg[aria-label="Post"], svg[aria-label="Send"]'));
      for (const rawBtn of candidates) {
        if (rawBtn.closest("#igra-panel") || !isVisible(rawBtn)) continue;
        const btn = closestClickable(rawBtn);
        if (!btn || btn.closest("#igra-panel") || !isVisible(btn)) continue;
        const text = norm(btn.innerText || btn.textContent).toLowerCase();
        const label = norm(btn.getAttribute("aria-label") || rawBtn.getAttribute("aria-label")).toLowerCase();
        const isPost =
          text === "post" ||
          text === "post comment" ||
          label === "post" ||
          label === "post comment" ||
          label === "send" ||
          btn.getAttribute("type") === "submit";
        if (!isPost) continue;
        const disabled =
          Boolean(btn.disabled) ||
          btn.getAttribute("aria-disabled") === "true" ||
          window.getComputedStyle(btn).pointerEvents === "none";
        if (!disabled) return btn;
      }
    }
    return null;
  }

  async function waitForPostButton(inputEl, timeoutMs = 1500) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      const btn = findPostButton(inputEl);
      if (btn) return btn;
      await sleep(120);
    }
    return findPostButton(inputEl);
  }

  function readAlertTexts(selector) {
    return Array.from(document.querySelectorAll(selector))
      .filter((el) => !el.closest("#igra-panel") && isVisible(el))
      .map((el) => norm(el.innerText || el.textContent))
      .filter(Boolean);
  }

  async function openCommentsIfNeeded(reel) {
    let input = findCommentInput();
    if (input) return input;
    input = await activateCommentPlaceholder();
    if (input) return input;
    const btn = findCommentButton(reel);
    if (!btn) return null;
    btn.click();

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      await sleep(150);
      if (handleRestrictionCheck()) return null;
      input = findCommentInput();
      if (input) return input;
      if (Date.now() + 3500 > deadline) {
        input = await activateCommentPlaceholder();
        if (input) return input;
      }
    }
    return null;
  }

  async function fillCommentAndWait(inputEl, text) {
    const targetNorm = norm(text);
    const immediateOk = setInputText(inputEl, text);
    if (immediateOk) return findCommentInput() || inputEl;

    // React / Meta Lexical commits DOM updates asynchronously; poll briefly
    // before assuming auto-fill failed.
    const deadline = Date.now() + 650;
    while (Date.now() < deadline) {
      await sleep(80);
      const live = findCommentInput() || inputEl;
      if (norm(readInputText(live)).includes(targetNorm)) {
        return live;
      }
      if (findPostButton(live)) {
        // An enabled Post button confirms Lexical registered the text internally.
        return live;
      }
    }
    return null;
  }

  function submitWithEnterKey(inputEl) {
    inputEl.focus();
    const eventOpts = {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      which: 13,
      bubbles: true,
      cancelable: true,
      composed: true,
    };
    inputEl.dispatchEvent(new KeyboardEvent("keydown", eventOpts));
    inputEl.dispatchEvent(new KeyboardEvent("keypress", eventOpts));
    inputEl.dispatchEvent(new KeyboardEvent("keyup", eventOpts));
  }

  async function closeCommentsIfOpen() {
    const explicitClose = Array.from(
      document.querySelectorAll(
        '[role="dialog"] button[aria-label="Close"], button[data-testid="close-comments-button"], button[aria-label="Close comments" i], svg[aria-label="Close"]'
      )
    ).find((el) => {
      if (el.closest("#igra-panel") || !isVisible(el)) return false;
      // Ensure we only click a close icon inside a Comments popover/dialog, not an unrelated modal
      let curr = el.parentElement;
      for (let i = 0; i < 6 && curr && curr !== document.body; i += 1) {
        const text = norm(curr.innerText || curr.textContent).toLowerCase();
        if (text.includes("comments") || curr.matches('[role="dialog"], [data-testid="comments-panel"]')) {
          return true;
        }
        curr = curr.parentElement;
      }
      return false;
    });
    if (explicitClose) {
      closestClickable(explicitClose)?.click();
      await sleep(150);
    }
  }

  async function advanceToNextReel(previousReelId) {
    if (handleRestrictionCheck()) return false;
    await closeCommentsIfOpen();
    await sleep(150);

    const nextBtn = Array.from(
      document.querySelectorAll(
        'button[data-testid="next-reel-button"], button[aria-label*="next" i], [role="button"][aria-label*="next" i], svg[aria-label="Next"], svg[aria-label*="Down chevron" i], [aria-label*="Down chevron" i]'
      )
    ).find((el) => !el.closest("#igra-panel") && isVisible(el));

    if (nextBtn) {
      closestClickable(nextBtn)?.click();
    } else {
      document.body.dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowDown", code: "ArrowDown", bubbles: true })
      );
      if (document.hidden) {
        // Smooth scrolling can stall while minimized; apply the scroll jump
        // immediately so the next reel is laid out and detected.
        window.scrollBy(0, Math.max(window.innerHeight, 600));
      } else {
        window.scrollBy({ top: Math.max(window.innerHeight, 600), behavior: "smooth" });
      }
    }

    const deadline = Date.now() + 3000;
    while (Date.now() < deadline) {
      await sleep(150);
      const reel = detectVisibleReel();
      if (reel && reel.reelId !== previousReelId) {
        state.currentReel = reel;
        updateUI();
        return true;
      }
    }
    return false;
  }

  function handleRestrictionCheck() {
    const hit = detectSafetyRestriction();
    if (!hit) return false;
    state.restrictedDetail = hit.detail;
    state.settings.assistantActive = false;
    if (hasExtensionStorage()) {
      extApi.storage.local.set({ settings: state.settings });
    }
    saveSessionAndLog(
      {
        status: "Restricted",
        statusCode: "restricted",
        lastMessage: `STOPPED — ${hit.detail}`,
      },
      `IMMEDIATE STOP: ${hit.detail}`,
      "error"
    );
    return true;
  }

  function getProgressCount() {
    return state.settings.dryRun ? state.session.dryRun || 0 : state.session.posted || 0;
  }

  function isReelBlocked(reelId) {
    const rec = state.history[reelId];
    if (!rec) return false;
    if (rec.status === "posted") return true;
    if (state.settings.dryRun && rec.status === "dry_run") return true;
    return rec.status !== "dry_run";
  }

  function getValidatedComment() {
    const raw = (ui?.commentBox?.value || state.settings.commentText || "").trim();
    if (!raw) {
      throw new Error("Comment text cannot be empty.");
    }
    if (raw.length > 2200) {
      throw new Error("Comment exceeds 2200 characters.");
    }
    return raw;
  }

  // Parse a multi-line textarea into a clean comment pool (one comment per line).
  function parsePool(text) {
    return String(text || "")
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }

  function getCommentPool() {
    const pool = state.settings.commentPool;
    if (Array.isArray(pool)) {
      const arr = parsePool(pool.join("\n"));
      if (arr.length > 0) return arr;
    }
    const single = (state.settings.commentText || "").trim();
    return single ? [single] : [];
  }

  // Pick a comment at random from the pool — no pattern, same shuffle every run.
  function pickRandomComment() {
    const pool = getCommentPool();
    return pool.length === 0
      ? (state.settings.commentText || "").trim()
      : pool[Math.floor(Math.random() * pool.length)];
  }

  function validateComment(raw) {
    const t = (raw || "").trim();
    if (!t) {
      throw new Error("No comment available in pool.");
    }
    if (t.length > 2200) {
      throw new Error("Comment exceeds 2200 characters.");
    }
    return t;
  }

  // Random post timing: a random whole-second delay between min and max,
  // never more than 8 seconds. Falls back to the fixed delay when disabled.
  function computeWaitMs() {
    if (state.settings.randomTiming) {
      let lo = Math.max(0, Math.floor(Number(state.settings.delayMin) || 0));
      let hi = Math.min(8, Math.floor(Number(state.settings.delayMax) || 0));
      if (hi < lo) {
        const tmp = lo;
        lo = hi;
        hi = tmp;
      }
      lo = Math.min(lo, 8);
      hi = Math.max(lo, Math.min(hi, 8));
      const randSec = lo + Math.floor(Math.random() * (hi - lo + 1));
      return Math.max(0, randSec) * 1000;
    }
    return Math.max(0, Math.floor(Number(state.settings.automationDelay) || 0)) * 1000;
  }

  async function onPrepareComment() {
    if (state.busy || state.restrictedDetail) return;
    if (handleRestrictionCheck()) return;
    if (isLoggedOut()) {
      await saveSessionAndLog(
        { status: "Logged Out", statusCode: "login", lastMessage: "Please log in to Instagram first." },
        "Please log in to Instagram first.",
        "warning"
      );
      return;
    }

    let comment;
    try {
      comment = getValidatedComment();
    } catch (err) {
      await saveSessionAndLog({}, err.message, "warning");
      return;
    }
    await saveSettingsPatch({ commentText: comment });

    const reel = detectVisibleReel();
    if (!reel) {
      await saveSessionAndLog({}, "No visible reel found. Open a reel first.", "warning");
      return;
    }
    state.currentReel = reel;

    state.busy = true;
    updateUI();
    try {
      const input = await openCommentsIfNeeded(reel);
      if (!input) {
        await copyToClipboard(comment);
        await saveSessionAndLog(
          { status: "Ready", statusCode: "awaiting", lastMessage: "Comment box not found — copied comment to clipboard." },
          `Comment box not found on ${reel.reelId}. Copied text to clipboard.`,
          "warning"
        );
        return;
      }

      const filledInput = await fillCommentAndWait(input, comment);
      if (filledInput) {
        await saveSessionAndLog(
          {
            status: "Awaiting Approval",
            statusCode: "awaiting",
            lastMessage: `Prepared on ${reel.reelId}. Review and click Approve.`,
          },
          `Prepared comment on ${reel.reelId} (not posted yet).`,
          "info"
        );
      } else {
        await copyToClipboard(comment);
        await saveSessionAndLog(
          {
            status: "Copied",
            statusCode: "awaiting",
            lastMessage: "Press Ctrl+V in the comment box (Instagram blocked auto-fill).",
          },
          `Copied comment for ${reel.reelId} — paste with Ctrl+V.`,
          "warning"
        );
      }
    } finally {
      state.busy = false;
      updateUI();
    }
  }

  // Core single-reel live post: open comments, fill, submit once, verify.
  // Shared by the Approve button and the automation loop.
  // Returns { status: 'posted'|'rejected'|'failed'|'awaiting', detail }.
  async function postLiveReelOnce(reel, comment) {
    // Reset any stale comment drawer from the previous reel so the new reel's
    // comment section opens fresh (this is what breaks on the 2nd reel onward).
    try {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", code: "Escape", bubbles: true })
      );
    } catch (_err) {
      /* ignore */
    }
    await closeCommentsIfOpen();
    await sleep(250);

    const input = await openCommentsIfNeeded(reel);
    if (!input) {
      return { status: "failed", detail: "Could not open comments on " + reel.reelId };
    }

    let liveInput = input;
    if (!norm(readInputText(liveInput)).includes(norm(comment))) {
      const filledInput = await fillCommentAndWait(liveInput, comment);
      if (!filledInput) {
        await copyToClipboard(comment);
        return {
          status: "awaiting",
          detail: "Paste with Ctrl+V into the comment box, then click Approve.",
        };
      }
      liveInput = filledInput;
      await sleep(150);
    }

    const preCount = countMatchingComments(comment);
    const postBtn = await waitForPostButton(liveInput, 1500);
    if (postBtn) {
      // Submit ONCE via the enabled Post button — never auto-retry!
      postBtn.click();
    } else if (norm(readInputText(liveInput)).includes(norm(comment))) {
      // Fallback only when text IS present and no Post button exists.
      submitWithEnterKey(liveInput);
    } else {
      await copyToClipboard(comment);
      return {
        status: "awaiting",
        detail: "Post button stayed disabled. Comment copied — press Ctrl+V and click Post.",
      };
    }

    const deadline = Date.now() + 8000;
    let outcome = "unverified";
    let detail = "Could not confirm comment appeared after posting.";

    while (Date.now() < deadline) {
      await sleep(250);
      if (handleRestrictionCheck()) {
        return { status: "failed", detail: "Restriction detected while posting." };
      }
      const errTexts = readAlertTexts("[role='alert'], [data-testid='comment-error']");
      const rejectText = errTexts.find((t) =>
        COMMENT_REJECT_MARKERS.some((m) => t.toLowerCase().includes(m))
      );
      if (rejectText) {
        outcome = "rejected";
        detail = `Rejected: ${rejectText}`;
        break;
      }
      if (countMatchingComments(comment) > preCount) {
        outcome = "posted";
        detail = "Verified in comment list.";
        break;
      }
      const successTexts = readAlertTexts("[data-testid='comment-posted'], [role='status']");
      const liveInputNow = findCommentInput();
      const cleared = !liveInputNow || !norm(readInputText(liveInputNow));
      if (
        cleared &&
        successTexts.some((t) => COMMENT_SUCCESS_MARKERS.some((m) => t.toLowerCase().includes(m)))
      ) {
        outcome = "posted";
        detail = "Confirmed by Instagram status message.";
        break;
      }
    }

    return { status: outcome, detail };
  }

  // Stop the automation loop cleanly (used by the Stop button).
  function stopAutomation() {
    state.automationStopRequested = true;
    state.automating = false;
    if (pendingInterruptSleep) pendingInterruptSleep();
  }

  // Fully automated live posting loop: post current reel, wait the configured
  // delay, advance to the next reel, repeat. Honors Stop, restrictions, logout,
  // and (unless Nonstop) the session limit.
  async function runAutomation() {
    if (state.busy || state.automating || state.restrictedDetail) return;
    if (state.settings.dryRun) {
      await saveSessionAndLog(
        {},
        "Switch to LIVE mode before starting Auto Run.",
        "warning"
      );
      return;
    }
    if (!state.settings.assistantActive) {
      await saveSessionAndLog(
        {},
        "Resume the assistant before starting Auto Run.",
        "warning"
      );
      return;
    }
    const startReel = detectVisibleReel();
    if (!startReel) {
      await saveSessionAndLog(
        {},
        "No visible reel found. Open a reel first.",
        "warning"
      );
      return;
    }

    state.currentReel = startReel;
    state.automating = true;
    state.automationStopRequested = false;
    // Engage background mode synchronously inside the click gesture (allows
    // the keep-alive AudioContext to start) before any await below.
    startBackgroundKeepAlive();
    await saveSessionAndLog(
      {
        status: "Automating",
        statusCode: "active",
        lastMessage: "Auto Run running.",
      },
      `Auto Run started on ${startReel.reelId}.`,
      "info"
    );
    updateUI();

    const waitMs = computeWaitMs();
    const nonstop = Boolean(state.settings.nonstop);

    try {
      while (state.automating) {
        if (automationShouldStop()) break;
        if (handleRestrictionCheck()) break;
        if (isLoggedOut()) {
          await saveSessionAndLog(
            {
              status: "Logged Out",
              statusCode: "login",
              lastMessage: "Please log in to Instagram.",
            },
            "Auto Run paused: logged out.",
            "warning"
          );
          break;
        }

        const reel = detectVisibleReel();
        if (!reel) {
          await saveSessionAndLog(
            {},
            "No visible reel found. Stopping.",
            "warning"
          );
          break;
        }
        state.currentReel = reel;

        if (isReelBlocked(reel.reelId)) {
          const moved = await advanceToNextReel(reel.reelId);
          if (!moved) break;
          await interruptibleSleep(waitMs);
          continue;
        }

        if (!nonstop && getProgressCount() >= state.settings.sessionLimit) {
          await saveSessionAndLog(
            {
              status: "Limit Reached",
              statusCode: "completed",
              lastMessage: `Session limit reached (${state.settings.sessionLimit}).`,
            },
            `Auto Run stopped: session limit reached (${state.settings.sessionLimit}).`,
            "warning"
          );
          break;
        }

        // Per-reel retry so Auto Run survives transient failures instead of
        // dying after a few reels. Each attempt picks a fresh random comment
        // and re-runs the post (which resets any stale comment drawer). If a
        // reel still won't post after maxAttempts, we record it and MOVE ON to
        // the next reel rather than stopping the whole session.
        const maxAttempts = 2;
        let attempt = 0;
        let result = null;
        let posted = false;
        let comment = null;

        while (attempt < maxAttempts) {
          attempt += 1;
          try {
            comment = validateComment(pickRandomComment());
          } catch (err) {
            await saveSessionAndLog({}, err.message, "warning");
            break;
          }

          state.busy = true;
          updateUI();
          result = await postLiveReelOnce(reel, comment);
          state.busy = false;
          if (automationShouldStop()) break;
          updateUI();

          if (result.status === "posted") {
            posted = true;
            break;
          }

          // Restriction is a hard stop — Instagram is rate-limiting/banning.
          // Don't risk the account by hammering it.
          if (/restriction/i.test(result.detail || "")) {
            await saveSessionAndLog(
              {
                status: "Restricted",
                statusCode: "error",
                lastMessage: result.detail,
              },
              `Auto Run paused: restriction detected on ${reel.reelId}.`,
              "error"
            );
            break;
          }

          // awaiting / rejected / failed — treat as transient. Retry once, then
          // the loop falls through to "move on" below.
          if (attempt < maxAttempts) {
            await saveSessionAndLog(
              {
                status: "Retrying",
                statusCode: "active",
                lastMessage: `${result.detail} — retry (${attempt}/${maxAttempts}).`,
              },
              `Auto Run retrying ${reel.reelId} (${attempt}/${maxAttempts}): ${result.detail}`,
              "warning"
            );
            await interruptibleSleep(800);
          }
        }

        if (automationShouldStop()) break;

        if (posted) {
          await saveHistoryEntry(reel.reelId, reel.reelUrl, "posted", comment, result.detail);
          const nextPosted = (state.session.posted || 0) + 1;
          await saveSessionAndLog(
            {
              posted: nextPosted,
              status: "Posted",
              statusCode: "posted",
              lastMessage: `Posted & verified on ${reel.reelId}.`,
            },
            `Auto Run posted on ${reel.reelId} (${nextPosted}).`,
            "success"
          );
        } else if (/restriction/i.test(result.detail || "")) {
          // Already logged above — stop the session (account safety).
          break;
        } else {
          // Exhausted retries on a transient failure (awaiting/rejected/failed):
          // record it and MOVE ON to the next reel instead of stopping.
          await saveHistoryEntry(reel.reelId, reel.reelUrl, result.status, comment, result.detail);
          await saveSessionAndLog(
            {
              failed: (state.session.failed || 0) + 1,
              status: result.status === "rejected" ? "Rejected" : "Unverified",
              statusCode: "error",
              lastMessage: `${result.detail} (Moved on.)`,
            },
            `Auto Run skipped ${reel.reelId}: ${result.detail}. Moving on.`,
            "warning"
          );
          await interruptibleSleep(waitMs);
          if (automationShouldStop()) break;
          const moved = await advanceToNextReel(reel.reelId);
          if (!moved) {
            await saveSessionAndLog(
              {},
              "Could not advance to the next reel. Stopping.",
              "warning"
            );
            break;
          }
          continue;
        }

        if (automationShouldStop()) break;
        await interruptibleSleep(waitMs);
        if (automationShouldStop()) break;

        const moved = await advanceToNextReel(reel.reelId);
        if (!moved) {
          await saveSessionAndLog(
            {},
            "Could not advance to the next reel. Stopping.",
            "warning"
          );
          break;
        }
      }
    } finally {
      state.automating = false;
      state.busy = false;
      state.automationStopRequested = false;
      stopBackgroundKeepAlive();
      updateUI();
    }
  }

  function automationShouldStop() {
    return state.automationStopRequested || !state.automating || !state.settings.assistantActive;
  }

  async function onApprove() {
    if (state.busy || state.restrictedDetail || !state.settings.assistantActive) return;
    if (handleRestrictionCheck()) return;
    if (isLoggedOut()) {
      await saveSessionAndLog(
        { status: "Logged Out", statusCode: "login", lastMessage: "Please log in to Instagram first." },
        "Please log in to Instagram first.",
        "warning"
      );
      return;
    }

    const reel = detectVisibleReel();
    if (!reel) {
      await saveSessionAndLog({}, "No visible reel found.", "warning");
      return;
    }
    state.currentReel = reel;

    if (isReelBlocked(reel.reelId)) {
      const status = state.history[reel.reelId]?.status || "processed";
      await saveSessionAndLog({}, `Blocked duplicate on ${reel.reelId} (already '${status}').`, "warning");
      return;
    }

    if (getProgressCount() >= state.settings.sessionLimit) {
      await saveSessionAndLog(
        {
          status: "Limit Reached",
          statusCode: "completed",
          lastMessage: `Session limit reached (${state.settings.sessionLimit}).`,
        },
        `Session limit reached (${state.settings.sessionLimit}).`,
        "warning"
      );
      return;
    }

    const picked = pickRandomComment();
    if (ui && ui.commentBox && document.activeElement !== ui.commentBox) {
      ui.commentBox.value = picked;
    }
    let comment;
    try {
      comment = validateComment(picked);
    } catch (err) {
      await saveSessionAndLog({}, err.message, "warning");
      return;
    }
    await saveSettingsPatch({ commentText: comment });

    state.busy = true;
    updateUI();
    try {
      if (state.settings.dryRun) {
        await saveHistoryEntry(
          reel.reelId,
          reel.reelUrl,
          "dry_run",
          comment,
          "Dry run: prepared & approved, never published."
        );
        const nextDry = (state.session.dryRun || 0) + 1;
        await saveSessionAndLog(
          {
            dryRun: nextDry,
            status: nextDry >= state.settings.sessionLimit ? "Limit Reached" : "Active",
            statusCode: nextDry >= state.settings.sessionLimit ? "completed" : "active",
            lastMessage: `[DRY RUN] Recorded ${reel.reelId} (not posted).`,
          },
          `[DRY RUN] Approved ${reel.reelId} (not posted): ${comment}`,
          "success"
        );
        if (state.settings.autoAdvance && nextDry < state.settings.sessionLimit) {
          await sleep(250);
          await advanceToNextReel(reel.reelId);
        }
        return;
      }

      // LIVE MODE: post once via the reusable helper, then log/advance as before.
      const postResult = await postLiveReelOnce(reel, comment);
      if (postResult.status === "awaiting") {
        await copyToClipboard(comment);
        await saveSessionAndLog(
          { status: "Ready", statusCode: "awaiting", lastMessage: postResult.detail },
          `Could not auto-fill ${reel.reelId}; copied comment to clipboard.`,
          "warning"
        );
        return;
      }
      if (postResult.status === "failed") {
        await saveHistoryEntry(reel.reelId, reel.reelUrl, "failed", comment, postResult.detail);
        await saveSessionAndLog(
          { failed: (state.session.failed || 0) + 1, status: "Error", statusCode: "error", lastMessage: postResult.detail },
          `Failed opening comments on ${reel.reelId}.`,
          "error"
        );
        return;
      }

      if (postResult.status === "posted") {
        await saveHistoryEntry(reel.reelId, reel.reelUrl, "posted", comment, postResult.detail);
        const nextPosted = (state.session.posted || 0) + 1;
        const limitHit = nextPosted >= state.settings.sessionLimit;
        await saveSessionAndLog(
          {
            posted: nextPosted,
            status: limitHit ? "Limit Reached" : "Posted",
            statusCode: limitHit ? "completed" : "posted",
            lastMessage: limitHit
              ? `Session limit reached (${state.settings.sessionLimit}).`
              : `Posted & verified on ${reel.reelId}.`,
          },
          `Posted comment on ${reel.reelId} (${nextPosted}/${state.settings.sessionLimit}).`,
          "success"
        );
        if (state.settings.autoAdvance && !limitHit) {
          await sleep(300);
          await advanceToNextReel(reel.reelId);
        }
      } else {
        await saveHistoryEntry(reel.reelId, reel.reelUrl, "rejected", comment, postResult.detail);
        await saveSessionAndLog(
          {
            failed: (state.session.failed || 0) + 1,
            status: "Rejected",
            statusCode: "error",
            lastMessage: `${postResult.detail} (Not retrying automatically.)`,
          },
          `Comment rejected on ${reel.reelId}: ${postResult.detail}`,
          "error"
        );
      }
    } finally {
      state.busy = false;
      updateUI();
    }
  }

  async function onSkip() {
    if (state.busy || state.restrictedDetail) return;
    const reel = detectVisibleReel();
    if (!reel) {
      await saveSessionAndLog({}, "No visible reel to skip.", "warning");
      return;
    }
    state.currentReel = reel;
    if (!state.history[reel.reelId]) {
      await saveHistoryEntry(reel.reelId, reel.reelUrl, "skipped", "", "Skipped by user.");
    }
    await saveSessionAndLog(
      {
        skipped: (state.session.skipped || 0) + 1,
        status: "Active",
        statusCode: "active",
        lastMessage: `Skipped ${reel.reelId}.`,
      },
      `Skipped reel ${reel.reelId}.`,
      "info"
    );
    if (state.settings.autoAdvance) {
      await advanceToNextReel(reel.reelId);
    }
  }

  async function onCopy() {
    let comment;
    try {
      comment = getValidatedComment();
    } catch (err) {
      await saveSessionAndLog({}, err.message, "warning");
      return;
    }
    await saveSettingsPatch({ commentText: comment });
    const ok = await copyToClipboard(comment);
    await saveSessionAndLog(
      {},
      ok ? "Copied comment to clipboard." : "Could not access clipboard.",
      ok ? "success" : "warning"
    );
  }

  async function onNext() {
    const prev = detectVisibleReel()?.reelId || "";
    const moved = await advanceToNextReel(prev);
    if (!moved) {
      await saveSessionAndLog({}, "Could not detect a next reel.", "warning");
    }
  }

  async function onTogglePause() {
    if (state.restrictedDetail) return;
    const nextActive = !state.settings.assistantActive;
    await saveSettingsPatch({ assistantActive: nextActive });
    await saveSessionAndLog(
      {
        status: nextActive ? "Active" : "Paused",
        statusCode: nextActive ? "active" : "paused",
        lastMessage: nextActive ? "Resumed." : "Paused by user.",
      },
      nextActive ? "Assistant resumed." : "Assistant paused.",
      "info"
    );
  }

  function makeDraggable(panel, handle) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let startLeft = 0;
    let startTop = 0;

    handle.addEventListener("mousedown", (e) => {
      if (e.target.closest("button")) return;
      dragging = true;
      const rect = panel.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      startLeft = rect.left;
      startTop = rect.top;
      panel.style.right = "auto";
      panel.style.bottom = "auto";
      panel.style.left = `${rect.left}px`;
      panel.style.top = `${rect.top}px`;
      e.preventDefault();
    });

    window.addEventListener("mousemove", (e) => {
      if (!dragging) return;
      const nextLeft = Math.max(8, Math.min(window.innerWidth - 100, startLeft + (e.clientX - startX)));
      const nextTop = Math.max(8, Math.min(window.innerHeight - 50, startTop + (e.clientY - startY)));
      panel.style.left = `${nextLeft}px`;
      panel.style.top = `${nextTop}px`;
    });

    window.addEventListener("mouseup", () => {
      dragging = false;
    });
  }

  function mountUI() {
    const pill = document.createElement("button");
    pill.id = "igra-pill";
    pill.type = "button";
    pill.textContent = "Reels Assistant";
    pill.className = "igra-hidden";
    pill.addEventListener("click", () => {
      state.minimized = false;
      updateUI();
    });

    const panel = document.createElement("div");
    panel.id = "igra-panel";

    const header = document.createElement("div");
    header.className = "igra-header";
    const title = document.createElement("span");
    title.className = "igra-title";
    title.textContent = "Reels Assistant";

    const headerRight = document.createElement("div");
    headerRight.className = "igra-header-right";
    const bgBadge = document.createElement("span");
    bgBadge.className = "igra-badge igra-badge-blue igra-hidden";
    bgBadge.textContent = "BG ON";
    bgBadge.title = "Background mode active — Auto Run keeps working while Edge is minimized.";
    const modeBadge = document.createElement("span");
    modeBadge.className = "igra-badge igra-badge-amber";
    modeBadge.textContent = "DRY RUN";

    const minBtn = document.createElement("button");
    minBtn.type = "button";
    minBtn.className = "igra-icon-btn";
    minBtn.title = "Minimize";
    minBtn.textContent = "–";
    minBtn.addEventListener("click", () => {
      state.minimized = true;
      updateUI();
    });

    headerRight.append(bgBadge, modeBadge, minBtn);
    header.append(title, headerRight);

    const body = document.createElement("div");
    body.className = "igra-body";

    const reelRow = document.createElement("div");
    reelRow.className = "igra-reel-row";
    const reelIdEl = document.createElement("span");
    reelIdEl.className = "igra-reel-id";
    reelIdEl.textContent = "No reel detected";
    const reelBadge = document.createElement("span");
    reelBadge.className = "igra-badge igra-badge-slate";
    reelBadge.textContent = "WAIT";
    reelRow.append(reelIdEl, reelBadge);

    const alertBox = document.createElement("div");
    alertBox.className = "igra-alert igra-hidden";

    const commentBox = document.createElement("textarea");
    commentBox.className = "igra-comment-box";
    commentBox.placeholder = "niche gc link in bio";
    commentBox.value = state.settings.commentText;
    commentBox.addEventListener("input", () => {
      const val = commentBox.value.trim();
      if (val && val.length <= 2200) {
        saveSettingsPatch({ commentText: val });
      }
    });

    const poolBox = document.createElement("textarea");
    poolBox.className = "igra-comment-box igra-pool-box";
    poolBox.placeholder = "One comment per line — posted randomly";
    poolBox.value = getCommentPool().join("\n");
    poolBox.addEventListener("input", () => {
      const pool = parsePool(poolBox.value);
      saveSettingsPatch({ commentPool: pool });
      poolBox.dataset.count = String(pool.length);
    });
    poolBox.dataset.count = String(getCommentPool().length);

    const row1 = document.createElement("div");
    row1.className = "igra-btn-row igra-cols-2";
    const prepareBtn = document.createElement("button");
    prepareBtn.type = "button";
    prepareBtn.className = "igra-btn igra-btn-blue";
    prepareBtn.textContent = "Prepare";
    prepareBtn.addEventListener("click", onPrepareComment);

    const approveBtn = document.createElement("button");
    approveBtn.type = "button";
    approveBtn.className = "igra-btn igra-btn-amber";
    approveBtn.textContent = "Approve (Dry Run)";
    approveBtn.addEventListener("click", onApprove);
    row1.append(prepareBtn, approveBtn);

    const row2 = document.createElement("div");
    row2.className = "igra-btn-row igra-cols-3";
    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "igra-btn igra-btn-slate";
    skipBtn.textContent = "Skip";
    skipBtn.addEventListener("click", onSkip);

    const copyBtn = document.createElement("button");
    copyBtn.type = "button";
    copyBtn.className = "igra-btn igra-btn-slate";
    copyBtn.textContent = "Copy";
    copyBtn.addEventListener("click", onCopy);

    const nextBtn = document.createElement("button");
    nextBtn.type = "button";
    nextBtn.className = "igra-btn igra-btn-slate";
    nextBtn.textContent = "Next Reel";
    nextBtn.addEventListener("click", onNext);
    row2.append(skipBtn, copyBtn, nextBtn);

    const row3 = document.createElement("div");
    row3.className = "igra-btn-row igra-cols-2";
    const pauseBtn = document.createElement("button");
    pauseBtn.type = "button";
    pauseBtn.className = "igra-btn igra-btn-slate";
    pauseBtn.textContent = "Pause";
    pauseBtn.addEventListener("click", onTogglePause);

    const modeToggleBtn = document.createElement("button");
    modeToggleBtn.type = "button";
    modeToggleBtn.className = "igra-btn igra-btn-slate";
    modeToggleBtn.textContent = "Switch to Live";
    modeToggleBtn.addEventListener("click", () => {
      saveSettingsPatch({ dryRun: !state.settings.dryRun });
    });
    row3.append(pauseBtn, modeToggleBtn);

    // Automation controls (Live Run loop).
    const autoRow = document.createElement("div");
    autoRow.className = "igra-btn-row igra-cols-2";
    const autoRunBtn = document.createElement("button");
    autoRunBtn.type = "button";
    autoRunBtn.className = "igra-btn igra-btn-green";
    autoRunBtn.textContent = "Auto Run";
    autoRunBtn.addEventListener("click", runAutomation);

    const stopBtn = document.createElement("button");
    stopBtn.type = "button";
    stopBtn.className = "igra-btn igra-btn-red";
    stopBtn.textContent = "Stop";
    stopBtn.disabled = true;
    stopBtn.addEventListener("click", () => {
      stopAutomation();
      saveSessionAndLog(
        { status: "Stopped", statusCode: "paused", lastMessage: "Auto Run stopped by user." },
        "Auto Run stopped by user.",
        "info"
      );
    });
    autoRow.append(autoRunBtn, stopBtn);

    const delayRow = document.createElement("div");
    delayRow.className = "igra-btn-row igra-cols-2";
    const delayLabel = document.createElement("label");
    delayLabel.className = "igra-field-label";
    delayLabel.textContent = "Post delay (s)";
    const delayInput = document.createElement("input");
    delayInput.type = "number";
    delayInput.min = "0";
    delayInput.max = "3600";
    delayInput.className = "igra-delay-input";
    delayInput.value = String(state.settings.automationDelay ?? 8);
    delayInput.addEventListener("input", () => {
      const v = Math.max(0, Math.floor(Number(delayInput.value) || 0));
      delayInput.value = String(v);
      saveSettingsPatch({ automationDelay: v });
    });
    delayRow.append(delayLabel, delayInput);

    const randomRow = document.createElement("label");
    randomRow.className = "toggle-row igra-nonstop";
    const randomToggle = document.createElement("input");
    randomToggle.type = "checkbox";
    randomToggle.checked = Boolean(state.settings.randomTiming);
    randomToggle.addEventListener("change", () => {
      saveSettingsPatch({ randomTiming: randomToggle.checked });
    });
    const randomLabel = document.createElement("span");
    randomLabel.textContent = "Random post timing (max 8s)";
    randomRow.append(randomToggle, randomLabel);

    const delayRangeRow = document.createElement("div");
    delayRangeRow.className = "igra-btn-row igra-cols-2";
    const delayMinInput = document.createElement("input");
    delayMinInput.type = "number";
    delayMinInput.min = "0";
    delayMinInput.max = "8";
    delayMinInput.className = "igra-delay-input";
    delayMinInput.placeholder = "Min";
    delayMinInput.value = String(state.settings.delayMin ?? 2);
    delayMinInput.addEventListener("input", () => {
      const v = Math.max(0, Math.min(8, Math.floor(Number(delayMinInput.value) || 0)));
      delayMinInput.value = String(v);
      saveSettingsPatch({ delayMin: v });
    });
    const delayMaxInput = document.createElement("input");
    delayMaxInput.type = "number";
    delayMaxInput.min = "0";
    delayMaxInput.max = "8";
    delayMaxInput.className = "igra-delay-input";
    delayMaxInput.placeholder = "Max";
    delayMaxInput.value = String(state.settings.delayMax ?? 8);
    delayMaxInput.addEventListener("input", () => {
      const v = Math.max(0, Math.min(8, Math.floor(Number(delayMaxInput.value) || 0)));
      delayMaxInput.value = String(v);
      saveSettingsPatch({ delayMax: v });
    });
    delayRangeRow.append(delayMinInput, delayMaxInput);

    const nonstopRow = document.createElement("label");
    nonstopRow.className = "toggle-row igra-nonstop";
    const nonstopToggle = document.createElement("input");
    nonstopToggle.type = "checkbox";
    nonstopToggle.checked = Boolean(state.settings.nonstop);
    nonstopToggle.addEventListener("change", () => {
      saveSettingsPatch({ nonstop: nonstopToggle.checked });
    });
    const nonstopLabel = document.createElement("span");
    nonstopLabel.textContent = "Nonstop (ignore session limit)";
    nonstopRow.append(nonstopToggle, nonstopLabel);

    const bgModeRow = document.createElement("label");
    bgModeRow.className = "toggle-row igra-nonstop";
    const bgModeToggle = document.createElement("input");
    bgModeToggle.type = "checkbox";
    bgModeToggle.checked = Boolean(state.settings.backgroundMode);
    bgModeToggle.addEventListener("change", () => {
      saveSettingsPatch({ backgroundMode: bgModeToggle.checked });
    });
    const bgModeLabel = document.createElement("span");
    bgModeLabel.textContent = "Background mode (keeps running when minimized)";
    bgModeRow.append(bgModeToggle, bgModeLabel);

    const statusLine = document.createElement("div");
    statusLine.className = "igra-status-line";
    statusLine.textContent = "Ready on Instagram Reels.";

    const footer = document.createElement("div");
    footer.className = "igra-footer";
    const statsSpan = document.createElement("span");
    const limitSpan = document.createElement("span");
    footer.append(statsSpan, limitSpan);

    const credits = document.createElement("div");
    credits.className = "igra-credits";
    const authorSpan = document.createElement("span");
    authorSpan.textContent = "By ";
    const authorName = document.createElement("strong");
    authorName.textContent = "Abhi Anand";
    authorSpan.append(authorName);

    const linksSpan = document.createElement("span");
    const igLink = document.createElement("a");
    igLink.href = "https://www.instagram.com/begusaraikebhatar/";
    igLink.target = "_blank";
    igLink.rel = "noopener noreferrer";
    igLink.textContent = "Instagram";

    const sep = document.createTextNode(" • ");

    const ghLink = document.createElement("a");
    ghLink.href = "https://github.com/abhianand123";
    ghLink.target = "_blank";
    ghLink.rel = "noopener noreferrer";
    ghLink.textContent = "GitHub";

    linksSpan.append(igLink, sep, ghLink);
    credits.append(authorSpan, linksSpan);

    body.append(
      reelRow,
      alertBox,
      commentBox,
      poolBox,
      row1,
      row2,
      row3,
      autoRow,
      delayRow,
      randomRow,
      delayRangeRow,
      nonstopRow,
      bgModeRow,
      statusLine,
      footer,
      credits
    );
    panel.append(header, body);
    document.body.append(pill, panel);
    makeDraggable(panel, header);

    ui = {
      pill,
      panel,
      bgBadge,
      modeBadge,
      reelIdEl,
      reelBadge,
      alertBox,
      commentBox,
      prepareBtn,
      approveBtn,
      skipBtn,
      copyBtn,
      nextBtn,
      pauseBtn,
      modeToggleBtn,
      autoRunBtn,
      stopBtn,
      delayInput,
      randomToggle,
      delayMinInput,
      delayMaxInput,
      poolBox,
      nonstopToggle,
      bgModeToggle,
      statusLine,
      statsSpan,
      limitSpan,
    };
  }

  function updateUI() {
    if (!ui) return;

    const reel = state.currentReel;
    const rec = reel ? state.history[reel.reelId] : null;
    const blocked = Boolean(reel && isReelBlocked(reel.reelId));
    const limitReached = getProgressCount() >= state.settings.sessionLimit;
    const sig = JSON.stringify({
      panelVisible: state.settings.panelVisible,
      minimized: state.minimized,
      dryRun: state.settings.dryRun,
      active: state.settings.assistantActive,
      busy: state.busy,
      reelId: reel?.reelId || "",
      recStatus: rec?.status || "",
      blocked,
      limitReached,
      restricted: state.restrictedDetail,
      msg: state.lastStatusMessage || state.session.lastMessage,
      posted: state.session.posted,
      skipped: state.session.skipped,
      failed: state.session.failed,
      dryCount: state.session.dryRun,
      limit: state.settings.sessionLimit,
      nonstop: state.settings.nonstop,
      backgroundMode: state.settings.backgroundMode,
      bgActive: bgKeepAlive.active,
      hidden: document.hidden,
      commentText: state.settings.commentText || "",
      automationDelay: state.settings.automationDelay ?? 8,
      randomTiming: state.settings.randomTiming,
      delayMin: state.settings.delayMin ?? 2,
      delayMax: state.settings.delayMax ?? 8,
      poolSig: getCommentPool().join("\u0000"),
    });
    if (sig === state.lastRenderSig) return;
    state.lastRenderSig = sig;

    if (!state.settings.panelVisible) {
      ui.panel.classList.add("igra-hidden");
      ui.pill.classList.add("igra-hidden");
      return;
    }

    if (state.minimized) {
      ui.panel.classList.add("igra-hidden");
      ui.pill.classList.remove("igra-hidden");
      return;
    }

    ui.panel.classList.remove("igra-hidden");
    ui.pill.classList.add("igra-hidden");
    ui.bgBadge.classList.toggle("igra-hidden", !bgKeepAlive.active);

    ui.modeBadge.textContent = state.settings.dryRun ? "DRY RUN" : "LIVE";
    ui.modeBadge.className = state.settings.dryRun
      ? "igra-badge igra-badge-amber"
      : "igra-badge igra-badge-green";
    ui.modeToggleBtn.textContent = state.settings.dryRun ? "Switch to Live" : "Switch to Dry Run";

    if (document.activeElement !== ui.commentBox && ui.commentBox.value !== state.settings.commentText) {
      ui.commentBox.value = state.settings.commentText;
    }

    if (reel) {
      ui.reelIdEl.textContent = reel.reelId;
      if (rec?.status === "posted") {
        ui.reelBadge.textContent = "POSTED";
        ui.reelBadge.className = "igra-badge igra-badge-red";
      } else if (rec?.status === "dry_run" && state.settings.dryRun) {
        ui.reelBadge.textContent = "DRY RUN";
        ui.reelBadge.className = "igra-badge igra-badge-amber";
      } else if (rec?.status === "dry_run") {
        ui.reelBadge.textContent = "PREVIEWED";
        ui.reelBadge.className = "igra-badge igra-badge-amber";
      } else if (rec?.status) {
        ui.reelBadge.textContent = rec.status.toUpperCase();
        ui.reelBadge.className = "igra-badge igra-badge-amber";
      } else {
        ui.reelBadge.textContent = "NEW";
        ui.reelBadge.className = "igra-badge igra-badge-green";
      }
    } else {
      ui.reelIdEl.textContent = "No reel detected";
      ui.reelBadge.textContent = "WAIT";
      ui.reelBadge.className = "igra-badge igra-badge-slate";
    }

    if (state.restrictedDetail) {
      ui.alertBox.textContent = `STOPPED: ${state.restrictedDetail}. Do not bypass restrictions.`;
      ui.alertBox.classList.remove("igra-hidden");
    } else {
      ui.alertBox.classList.add("igra-hidden");
    }

    ui.approveBtn.textContent = state.settings.dryRun ? "Approve (Dry Run)" : "Approve & Post";
    ui.approveBtn.className = state.settings.dryRun
      ? "igra-btn igra-btn-amber"
      : "igra-btn igra-btn-green";

    const disableActions = state.busy || Boolean(state.restrictedDetail) || !state.settings.assistantActive;
    ui.prepareBtn.disabled = disableActions || !reel;
    ui.approveBtn.disabled = disableActions || !reel || blocked || limitReached;
    ui.skipBtn.disabled = state.busy || Boolean(state.restrictedDetail) || !reel;
    ui.nextBtn.disabled = state.busy || Boolean(state.restrictedDetail);
    ui.pauseBtn.disabled = Boolean(state.restrictedDetail);
    ui.pauseBtn.textContent = state.settings.assistantActive ? "Pause" : "Resume";

    // Automation controls.
    if (document.activeElement !== ui.delayInput) {
      ui.delayInput.value = String(state.settings.automationDelay ?? 8);
    }
    ui.nonstopToggle.checked = Boolean(state.settings.nonstop);
    ui.bgModeToggle.checked = Boolean(state.settings.backgroundMode);
    ui.randomToggle.checked = Boolean(state.settings.randomTiming);
    const isRandomTiming = Boolean(state.settings.randomTiming);
    // Fixed delay and random timing are mutually exclusive.
    ui.delayInput.disabled = isRandomTiming;
    ui.delayMinInput.disabled = !isRandomTiming;
    ui.delayMaxInput.disabled = !isRandomTiming;
    if (document.activeElement !== ui.delayMinInput) {
      ui.delayMinInput.value = String(state.settings.delayMin ?? 2);
    }
    if (document.activeElement !== ui.delayMaxInput) {
      ui.delayMaxInput.value = String(state.settings.delayMax ?? 8);
    }
    if (document.activeElement !== ui.poolBox) {
      ui.poolBox.value = getCommentPool().join("\n");
      ui.poolBox.dataset.count = String(getCommentPool().length);
    }
    const liveMode = !state.settings.dryRun;
    ui.autoRunBtn.disabled =
      state.busy || state.automating || Boolean(state.restrictedDetail) || !liveMode || !reel;
    ui.autoRunBtn.textContent = state.automating ? "Running…" : "Auto Run";
    ui.autoRunBtn.className = state.automating
      ? "igra-btn igra-btn-blue"
      : "igra-btn igra-btn-green";
    ui.stopBtn.disabled = !state.automating;

    if (state.automating) {
      ui.statusLine.textContent = `Auto Run running…  (P:${state.session.posted || 0}  S:${state.session.skipped || 0}  F:${state.session.failed || 0})`;
    } else {
      ui.statusLine.textContent = state.lastStatusMessage || state.session.lastMessage || "Ready.";
    }
    const timingNote = state.settings.randomTiming ? " • Random timing (≤8s)" : "";
    ui.statusLine.textContent += timingNote;
    const dryNote = state.settings.dryRun ? ` • Dry: ${state.session.dryRun || 0}` : "";
    ui.statsSpan.textContent = `P: ${state.session.posted || 0} • S: ${state.session.skipped || 0} • F: ${state.session.failed || 0}${dryNote}`;
    ui.limitSpan.textContent = `Limit: ${getProgressCount()}/${state.settings.sessionLimit}`;
  }

  function scanPage() {
    if (window.location.href !== lastUrl) {
      lastUrl = window.location.href;
    }
    const restriction = detectSafetyRestriction();
    if (restriction) {
      if (!state.restrictedDetail) {
        handleRestrictionCheck();
      }
      return;
    }
    const reel = detectVisibleReel();
    if ((reel?.reelId || "") !== (state.currentReel?.reelId || "")) {
      state.currentReel = reel;
    }
    updateUI();
  }

  async function init() {
    await loadStateFromStorage();
    if (state.settings.backgroundMode) {
      ensureTimerHub();
    }
    const path = window.location.pathname || "";
    state.minimized = !path.startsWith("/reel");
    mountUI();
    scanPage();

    if (hasExtensionStorage() && extApi.storage.onChanged) {
      extApi.storage.onChanged.addListener((changes) => {
        if (changes.settings?.newValue) {
          state.settings = { ...DEFAULT_SETTINGS, ...changes.settings.newValue };
          if (state.settings.backgroundMode) {
            ensureTimerHub();
            if (state.automating && !bgKeepAlive.active) {
              startBackgroundKeepAlive();
            }
          } else {
            if (bgKeepAlive.active) stopBackgroundKeepAlive();
            bgTimer.hubUsable = false;
          }
          if (!state.settings.assistantActive && pendingInterruptSleep) {
            pendingInterruptSleep();
          }
        }
        if (changes.session?.newValue) {
          state.session = { ...DEFAULT_SESSION, ...changes.session.newValue };
        }
        if (changes.reelsHistory?.newValue) {
          state.history = changes.reelsHistory.newValue;
        }
        if (changes.logs?.newValue) {
          state.logs = changes.logs.newValue;
        }
        updateUI();
      });
    }

    const observer = new MutationObserver(() => {
      if (scanTimer) return;
      scanTimer = setTimeout(() => {
        scanTimer = null;
        scanPage();
      }, 400);
    });
    observer.observe(document.body, { childList: true, subtree: true });

    // Background mode: if the page is shown/hidden while Auto Run is active,
    // make sure the keep-alive audio is still running and refresh the panel.
    document.addEventListener("visibilitychange", () => {
      if (bgKeepAlive.active) {
        ensureKeepAliveAudio();
      }
      updateUI();
    });

    // Release any timers / tab pin owned by this page when it unloads.
    window.addEventListener("pagehide", (event) => {
      if (event.persisted) return;
      try {
        if (bgTimer.hubUsable) {
          extApi.runtime.sendMessage({
            type: "IGRA_TIMER_CMD",
            cmd: "clearAll",
            clientId: bgTimer.clientId,
          });
        }
      } catch (_err) {
        // ignore
      }
      if (bgKeepAlive.active) {
        try {
          extApi.runtime.sendMessage({ type: "IGRA_TAB_KEEPALIVE", on: false });
        } catch (_err) {
          // ignore
        }
      }
      teardownKeepAliveAudio();
    });

    // Light URL-change check for Instagram SPA navigation (no DOM mutations).
    setInterval(() => {
      if (window.location.href !== lastUrl) {
        lastUrl = window.location.href;
        const pathNow = window.location.pathname || "";
        if (pathNow.startsWith("/reel") && state.minimized) {
          state.minimized = false;
        }
        scanPage();
      }
    }, 800);
  }

  init();
})();

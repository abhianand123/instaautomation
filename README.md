# Instagram Reels Comment Assistant — Edge / Chrome / Zen Browser Extension (MV3)

Runs natively inside **Microsoft Edge**, **Google Chrome**, and **Zen Browser** (Firefox/Gecko-based) — no Selenium, no extra browser profile, no WebDriver session, no separate login.

**Author:** Abhi Anand  
**Instagram:** https://www.instagram.com/begusaraikebhatar/  
**GitHub:** https://github.com/abhianand123

## Install in Microsoft Edge

1. Open Microsoft Edge and go to **`edge://extensions`** in the address bar.
2. Turn ON **Developer mode** (toggle in the left sidebar / bottom-left).
3. Click **Load unpacked**, then select this folder:
   ```text
   C:\Users\Abhi Anand\Desktop\automation\edge_extension
   ```

## Install in Google Chrome

1. Open Google Chrome and go to **`chrome://extensions`** in the address bar.
2. Turn ON **Developer mode** (top-right toggle).
3. Click **Load unpacked**, then select this folder:
   ```text
   C:\Users\Abhi Anand\Desktop\automation\edge_extension
   ```

## Install in Zen Browser (Firefox / Gecko-based)

1. Open Zen Browser and go to **`about:debugging#/runtime/this-firefox`**.
2. Click **Load Temporary Add-on...**.
3. Select the Zen/Firefox manifest file:
   ```text
   C:\Users\Abhi Anand\Desktop\automation\zen_extension\manifest.json
   ```

*(Chromium uses `background.service_worker` while Zen/Firefox uses `background.scripts`, so keeping `edge_extension\` for Edge/Chrome and `zen_extension\` for Zen ensures zero manifest warnings in all three browsers.)*

Pin the **Reels Assistant** icon to your toolbar if you want quick access to counters, settings, logs, and history export.

## How to Use

1. Open Instagram Reels (`https://www.instagram.com/reels/`) in your normal Edge browser (already logged in).
2. A compact dark **Reels Assistant** panel appears in the bottom-right corner (draggable by its header, collapsible to a small pill with `–`).
3. Keep **Dry-run mode** ON for your first test:
   - Click **Prepare** → opens the comment box and fills `niche gc link in bio` **without submitting**.
   - Click **Approve (Dry Run)** → logs the preview in local storage (never posts) and moves to the next reel.
   - Click **Skip** → records the reel as skipped and moves to the next reel.
   - Click **Copy** → copies the comment text to your clipboard anytime.
4. When ready to publish real comments, click **Switch to Live** (or toggle **Dry-run mode** off in the extension popup):
   - Every single reel still requires clicking **Approve & Post**.
   - Posts **once**, verifies the comment appeared, and blocks duplicate commenting on the same reel forever.
   - Rejected comments are recorded and **never retried automatically**.

## Auto Run (Live Automation)

Once you are in **LIVE MODE** (toggle **Switch to Live** or turn **Dry-run mode** off in the popup), the floating panel gains an automated loop:

1. Set your **Post delay (s)** — the timing between posting on each successive reel (e.g. `8`).
2. (Optional) Enable **Nonstop (ignore session limit)** to keep going past the session limit instead of stopping at it.
3. Open a reel, then click **Auto Run**.

The extension will, on each reel: open the comment section, paste your comment, and press Enter to post it — then wait your configured delay and move to the next reel, repeating the same comment across reels. This reuses the same comment-detection, posting, verification, and auto-next-reel logic (unchanged).

- **Stop** — click **Stop** at any time to end the automation immediately (even mid-delay).
- Automation also stops safely on CAPTCHA / action-block / rate-limit detection, logout, a rejected or unverified comment, or when no next reel can be found.
- The existing single-reel controls (**Prepare**, **Approve & Post**, **Skip**, **Copy**, **Next Reel**, **Pause**) are unaffected.

## Background Mode (Keeps Running When Edge Is Minimized)

By default the extension **keeps working even when the Edge window is minimized** (or the tab is in the background) while **Auto Run** is active.

Chromium normally throttles timers in hidden/minimized windows: down to one wake-up per second, and after 5 minutes to just **one wake-up per minute** — and Edge's *Sleeping tabs* can freeze the page completely. Background mode defeats all three:

1. **Unthrottled timer worker** — every wait in the assistant is scheduled by a dedicated Web Worker inside an extension offscreen document (worker timers are not throttled in minimized windows). The content script talks to it through the service worker.
2. **Near-silent audio heartbeat** — while Auto Run is running, a `-56 dBFS` WebAudio tone (above Chromium's `-72 dBFS` "audible" threshold, effectively inaudible) marks the tab as playing audio, so Chromium skips intensive throttling and Edge does not put the tab to sleep or freeze it. The AudioContext is fully closed the moment Auto Run stops.
3. **Non-discardable tab** — the tab is pinned with `autoDiscardable: false` for the duration of Auto Run so memory pressure cannot unload it.

How to use it:

1. Keep **Background mode** checked (it is ON by default in the popup and in the floating panel).
2. Switch to **LIVE** mode and click **Auto Run**.
3. Minimize Edge. The floating panel shows a blue **BG ON** badge while background mode is engaged.
4. Restore Edge at any time — counters, logs and the current reel are up to date.

Notes:

- You can turn it off any time with the **Background mode (keep running when minimized)** toggle in the popup or the **Background mode (keeps running when minimized)** checkbox in the panel.
- Keep the Instagram tab itself **open** (window minimized is fine; closing the tab stops any page automation).
- While Auto Run is active, Edge/Chrome may show the tab's audio (speaker) icon because of the heartbeat; it disappears as soon as Auto Run stops.
- If you updated from an older copy of the extension, reload it once from `edge://extensions` (or `chrome://extensions`) so the new `offscreen` permission is applied.
- Background mode needs the `offscreen` permission (Edge/Chrome 109+, Chromium 116+ recommended). If the offscreen timer hub cannot start, the assistant automatically falls back to normal page timers.
- For extra reliability on Edge, you can also add `instagram.com` to **Settings → System and performance → Never put these sites to sleep** (Edge's *Sleeping tabs*); background mode already keeps the tab audible and pinned, so this is optional.

## Safety & Privacy

- Minimal permissions: `storage`, `clipboardWrite`, `offscreen` (used only to host the timer worker for background mode), and host access limited strictly to `https://www.instagram.com/*`.
- Never reads cookies, passwords, or other websites.
- The audio heartbeat is a local oscillator only — no audio is recorded, played from files, or sent anywhere.
- All settings and reel history stay locally inside extension local storage (`storage.local`, exportable as JSON from the popup).
- Stops immediately and displays a red warning banner if Instagram shows a CAPTCHA, security checkpoint, action block, or rate limit. Never attempts to bypass platform restrictions.

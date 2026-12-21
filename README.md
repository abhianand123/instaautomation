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

## Safety & Privacy

- Minimal permissions: `storage`, `clipboardWrite`, and host access limited strictly to `https://www.instagram.com/*`.
- Never reads cookies, passwords, or other websites.
- All settings and reel history stay locally inside extension local storage (`storage.local`, exportable as JSON from the popup).
- Stops immediately and displays a red warning banner if Instagram shows a CAPTCHA, security checkpoint, action block, or rate limit. Never attempts to bypass platform restrictions.

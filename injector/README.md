# Neon Chess — chess.com mobile injector

Two ways to run the helper outside the Neon Chess WebView wrapper.

## 1. Web (desktop / mobile browser) — easiest

`NeonChessHelper.user.js` is a Tampermonkey/Violentmonkey userscript matching
`https://www.chess.com/*` and `https://chess.com/*`. Install it directly; no APK,
no root, no injector needed. This is the supported path for "web lain".

## 2. Official chess.com Android app — Frida WebView injector

Files:
- `chess_webview_injector.js` — Frida script: hooks `WebView.loadUrl` and
  `WebViewClient.onPageFinished`, then calls `evaluateJavascript(helperJs, null)`
  on chess.com WebViews. Also injects into WebViews already open at attach time.
- `inject.py` — Python loader: reads `../NeonChessHelper.user.js`, attaches or
  spawns the app, sends the helper source to the Frida script.

Requirements:
- Windows host with `frida` and `frida-tools` (`pip install frida frida-tools`)
- Rooted Android / emulator (MuMu with root works) running a matching `frida-server`
- chess.com app installed from Play Store

Run:
```bash
# attach to a running app
python inject.py --package com.chess --device usb

# or spawn it fresh (emulator serial example)
python inject.py --package com.chess --device 127.0.0.1:7555 --spawn
```

Confirm in logcat / Frida console: `[neon] helper JS loaded (...)` then
`[neon] injected into https://www.chess.com/...`.

## Stealth / anti-cheat evasion

`stealth.js` is prepended to the helper automatically by `inject.py`. It:
- patches `Event.prototype.isTrusted` so marked synthetic pointer events report true;
- routes the helper's `game.move({userGenerated:true})` call through
  `window.__neonPlayViaPointer`, which dispatches pointerdown/pointerup on the
  from/to squares instead of calling the game API directly;
- jitters the auto-move delay (`__neonHumanDelay`) by 250–1200 ms with occasional
  longer hesitation.

Verify in Frida console: `[+] stealth layer enabled (pointer move + human jitter)`.

Limits:
- The HUD is a DOM overlay. It only works where chess.com renders the board in a
  WebView. If a app screen is fully native, there is no DOM to hook and the HUD
  will not appear — use the userscript on the mobile website instead.
- Square lookup expects `[data-square="e2"]`, `square.e2` or `.square-e2`; adjust
  `squareEl()` in `stealth.js` if the board markup differs.
- Client-side evasion cannot change server-side move-timing analytics. Keep the
  auto-move delay realistic and prefer analysis-only HUD on accounts you value.
- Package id may differ by region/build; pass the real id with `--package`.
  Find it with `adb shell pm list packages | grep chess`.
- Use an account/device you own and operate.

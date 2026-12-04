# Chess Helper

A lightweight, fast Android APK and Tampermonkey userscript for Chess.com with **human-style move prediction**, crisp on-board arrows, and a clean minimal UI.

## What's New in v2.0.0

- **Fixed missing arrows across all modes (Bots, Live Human, Multiplayer):**
  - Arrows are now enabled by default (`Arrows: ON`) and stay independent from Human Drag mode.
  - Mounted the SVG arrow overlay on `document.body` (synced via `ResizeObserver`, `scroll`, and `resize`) so Shadow DOM, Canvas boards, and Chess.com re-renders never hide or clear arrows.
  - Added multi-layer board & FEN detection (`game.getFEN()` -> `fen` attribute -> `.piece` DOM reconstruction) and coordinate-based board flip detection.
  - Progressive analysis renders arrows in **< 150 ms** (depth 3+) instead of waiting for full search completion.
  - Bundled Stockfish 10.0.2 offline inside the APK (`www/stockfish.js`) so the engine works even under strict CSP or unstable mobile networks.
- **Human-Style Move Prediction (up to 99% human naturalness):**
  - Evaluates Stockfish Multi-PV candidates with real human chess psychology: recapture instinct, castling preference, minor-piece opening development, center control, simplifying when clearly ahead, open rook files, passed pawns, endgame king activity, and suppressing robotic computer-only moves.
  - Blunder-guarded by full-strength Stockfish (`Skill Level 20`): always spots forced Mate-in-1/2 and never picks moves outside the active ELO centipawn tolerance.
  - Deterministic per-position selection keeps arrows steady with zero flickering.
  - Includes **Auto Human** natural opening repertoire (Italian, Ruy Lopez, London, Sicilian, French, Caro-Kann, QGD, King's Indian) plus **Auto Gambit** and 16 manual White/Black gambits.
- **Clean, Simple UI (No Neon Theme):**
  - Rebuilt both the Android launcher (`www/index.html`) and the in-game floating HUD in a flat, matte charcoal + chess-green design.
  - Compact default HUD keeps the chessboard unobstructed; advanced controls tuck neatly behind the `⚙` Settings toggle.
- **Fixed Memory Leaks & Severe Lag:**
  - Cached legal move generation & SAN formatting per FEN (O(1) lookups instead of cloning thousands of board arrays per second during search).
  - Replaced 1.58 MB synchronous `localStorage` engine caching with async `IndexedDB` (and automatically clears legacy `nc_sf_10_0_2` bloat).
  - Added `movetime`-capped search budgets, reduced engine Hash to `16 MB`, and light opponent-turn analysis (`depth 6 / 260 ms`) to keep mobile devices cool and responsive.
  - Dirty-checked DOM/SVG updates, debounced `MutationObserver` (120 ms), visibility-aware background pausing, Blob URL revocation, WebWorker termination on unload, and full listener/observer teardown in both the HUD and Cordova `InAppBrowser`.

---

## All Features

### 1. Human-Style Move Prediction & Arrows
- **Primary Green Arrow (`HUMAN` / `BOOK`)**: Highlights the most natural human move for your chosen ELO level, along with a match percentage (e.g. `HUMAN 99%`) and reasoning (e.g. `Recapture`, `Castle`, `Develop`, `Simplify`, `Center`, `Check`, `Endgame`, `Mate`).
- **Gambit Mode (`GAMBIT` - Amber Arrow)**: Highlights verified sound gambit moves when using `Auto Gambit` or a locked gambit repertoire.
- **Secondary Subtle Arrows (`ALT` / `SAFE`)**: Displays backup lines with low opacity so the board stays uncluttered.
- **Opponent Turn Preview**: Displays a subtle dashed preview arrow on the opponent's turn using lightweight analysis so you always know tracking is live.

### 2. Opening Books & Gambits
Select your opening style inside `⚙ Settings -> Opening Book`:
- **Auto Human (Default)**: Plays popular, natural human mainlines (Italian Game, Ruy Lopez, London System, Open Sicilian, Classical French, Classical `1...e5`, Caro-Kann, Queen's Gambit Declined, King's Indian) and switches automatically to Stockfish if the opponent blunders.
- **Auto Gambit**: Automatically matches sound match gambits for White or Black via FEN transposition and verifies them against Stockfish.
- **Engine Only**: Pure human-scored Stockfish analysis from move 1.
- **Manual White Gambits**: Queen's Gambit, Vienna Gambit, Scotch Gambit, Evans Gambit, Smith-Morra Gambit, Milner-Barry Gambit, King's Gambit, Danish Gambit.
- **Manual Black Gambits**: Benko Gambit, Budapest Gambit, Jaenisch Gambit, Albin Countergambit, Icelandic Gambit, Rousseau Gambit, Stafford Gambit, Englund Gambit.

### 3. ELO Calibration Slider
Slide or tap between 5 human strength profiles (`400`, `800`, `1500`, `2000`, `2500`):
- **400 (Beginner)** / **800 (Novice)**: Straightforward natural human moves with relaxed tolerance, still avoiding self-mates.
- **1500 (Club - Default)**: Balanced human club strength with natural development, castling, recaptures, and clean endgame technique.
- **2000 (Expert)** / **2500 (Master)**: Near-optimal accuracy that breaks close centipawn ties strictly in favor of natural human moves.

### 4. Auto-Move, 1-Tap Play & Human Drag
- **1-Tap Play (`▶`)**: Tap `▶` on any of the 3 candidate rows to play that exact move on your turn.
- **Auto-Move (`Auto: ON/OFF`)**: Plays the selected tier automatically on your turn with natural jittered timing (`Delay: 0.4s – 2.2s`), locked once per position so depth updates never reset the timer.
- **Human Drag (`Drag: ON/OFF`)**: Sends realistic eased pointer drag events (`pointerdown` -> brief hold -> eased `pointermove` -> `pointerup` + `click`) directly on the piece square, falling back cleanly to `game.move()` for promotions or boards that ignore synthetic pointer input.

### 5. Clean Compact HUD Controls

```
+--------------------------------------+
| ● Chess Helper [W]    [+0.4] [⚙] [−] |  Drag handle, status dot, eval, settings, minimize
+--------------------------------------+
| You 54%      Your turn       46% Opp |  Color-aligned win probability bar
| [██████████████░░░░░░░░░░░░░░░░░░░░] |
| Castle · 1500 ELO D10                |  Live status & human reasoning
|                                      |
| 1 ♔ O-O   e1→g1   HUMAN 99% +0.4 [▶] |  Primary human pick (tap row to select, ▶ to play)
| 2 ♘ Nc3   b1→c3   ALT       +0.3 [▶] |  Engine best or 2nd human alternative
| 3 ♙ d3    d2→d3   SAFE      +0.2 [▶] |  Safe backup line
|                                      |
| [ Arrows: ON ] [ Auto: OFF ] [Scan]  |  Always-visible quick actions
+--------------------------------------+
```

| Control | Function |
| :--- | :--- |
| Header Bar | Drag anywhere on screen (viewport-clamped & saved). |
| `[⚙]` | Expands or collapses the Settings drawer (ELO slider, Opening Book, Delay, Depth, Human Drag). |
| `[−] / [+]` | Minimizes the HUD into a tiny floating pill showing the top move & eval; auto-minimizes when typing in login inputs. |
| `Arrows: ON/OFF` | Shows or hides the on-board SVG move arrows. |
| `Auto: ON/OFF` | Enables or disables automatic move execution on your turn. |
| `Scan` | Forces an immediate board re-scan and retries engine startup if needed. |
| `Delay` / `Depth` / `Drag` | Cycles auto-move delay (`0.4s`–`2.2s`), search depth (`8`–`14`), and human pointer drag mode. |

---

## Project Structure

```
neon-chess-apk/
├── .github/workflows/build.yml   # Runs tests, bundles Stockfish 10.0.2, builds Android APK
├── www/
│   ├── index.html                # Simple flat Cordova launcher & InAppBrowser bridge
│   └── Helper.js                 # Chess engine, Human Predictor, SVG arrows & HUD
├── NeonChessHelper.user.js       # Identical Tampermonkey userscript build
├── test/helper.test.js           # Node.js automated test suite
├── config.xml                    # Cordova Android config & mobile Chrome User-Agent
└── README.md                     # Documentation
```

---

## Installation & Build

### Option 1: Download Prebuilt APK / Userscript
Download the latest `ChessHelper-v2.0.0.apk` (Android) or `NeonChessHelper.user.js` (Tampermonkey) from the **Releases** page.

### Option 2: Automated Build (GitHub Actions)
1. Push to `main` or run **Build Android APK** manually from the **Actions** tab.
2. The workflow runs `test/helper.test.js`, bundles `stockfish.js` into `www/stockfish.js`, restores the fixed CI debug keystore (`ANDROID_DEBUG_KEYSTORE_B64` secret, if configured, so updates install smoothly over prior builds), and compiles `app-debug.apk`.
3. Download the `ChessHelper-APK` artifact when the workflow succeeds.

### Option 3: Local Build & Tests
Requires Node.js 22+, JDK 17, and Android SDK (API 34).

```bash
# Run syntax checks & unit tests
node --check www/Helper.js
node test/helper.test.js

# Bundle offline Stockfish for APK
curl -fsSL https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js -o www/stockfish.js

# Build Android APK via Cordova
npm install -g cordova
cordova platform add android@13.0.0
cordova plugin add cordova-plugin-inappbrowser
cordova build android --debug -- --packageType=apk
```

Output APK: `platforms/android/app/build/outputs/apk/debug/app-debug.apk`

---

## Premove Mode (v2.0.3)

Toggle **Premove: ON** in the HUD. While it is on, board arrows are hidden and the
HUD shows the top candidate as text (`PREMOVE: Nf3 (g1f3)`) during the opponent's
turn. The candidate is **our reply**, not the opponent's PV: the helper applies the
predicted opponent move and picks our most natural response from the resulting
position. A hollow piece-style marker shows the destination square (no arrow).
Press **SET** to queue that premove with pointer input — nothing is executed
automatically; chess.com then draws its own native hollow/ghost piece for the queued
premove. The setting persists in `localStorage`.

## Chess.com App Injector (v1.1.1)

`injector/` contains a Frida-based injector for the official chess.com Android app
and a stealth layer for the userscript build:

- `injector/inject.py` — attach/spawn the app and send the helper into its WebViews.
- `injector/chess_webview_injector.js` — hooks `WebView.loadUrl` and
  `WebViewClient.onPageFinished`.
- `injector/stealth.js` — trusted-pointer move routing, `isTrusted` spoof, and
  human-jittered auto-move delay.
- `injector/README.md` — full usage and limitations.

For the mobile/browser web site, install `NeonChessHelper.user.js` directly in
Tampermonkey/Violentmonkey — no root or injector needed.

## Disclaimer
Intended for educational purposes, opening practice, and WebWorker integration testing. Using live engine assistance during rated online matches violates Chess.com Fair Play policies.

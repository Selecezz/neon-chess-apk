#!/usr/bin/env python3
"""Attach Frida to the chess.com Android app and inject NeonChessHelper.user.js.

Usage:
  python inject.py --package com.chess --device usb
  python inject.py --package com.chess --device 127.0.0.1:7555 --spawn

Needs: frida + frida-tools on the host, frida-server running on a rooted
device/emulator. Set --helper to override the userscript path.
"""
from __future__ import annotations

import argparse
import pathlib
import sys
import time

try:
    import frida
except ImportError:
    sys.exit("frida is missing: pip install frida frida-tools")

HERE = pathlib.Path(__file__).resolve().parent
DEFAULT_HELPER = HERE.parent / "NeonChessHelper.user.js"
DEFAULT_SCRIPT = HERE / "chess_webview_injector.js"


def on_message(message, data):
    if message.get("type") == "error":
        print("[-] frida error:", message.get("stack") or message.get("description"))
    elif message.get("type") == "send":
        print("[app]", message.get("payload"))


def main() -> int:
    ap = argparse.ArgumentParser(description="Inject Neon Chess helper into chess.com Android WebViews")
    ap.add_argument("--package", default="com.chess", help="chess.com package id (default: com.chess)")
    ap.add_argument("--device", default="usb", help="usb, or adb serial like 127.0.0.1:7555")
    ap.add_argument("--helper", default=str(DEFAULT_HELPER), help="path to NeonChessHelper.user.js")
    ap.add_argument("--script", default=str(DEFAULT_SCRIPT), help="path to Frida injector script")
    ap.add_argument("--spawn", action="store_true", help="spawn the app instead of attaching to a running one")
    args = ap.parse_args()

    helper = pathlib.Path(args.helper)
    script_path = pathlib.Path(args.script)
    if not helper.is_file():
        print(f"[-] helper not found: {helper}")
        return 1
    if not script_path.is_file():
        print(f"[-] script not found: {script_path}")
        return 1

    helper_js = helper.read_text(encoding="utf-8", errors="replace")
    if "initNeonChessHelper" not in helper_js:
        print("[-] helper does not contain initNeonChessHelper")
        return 1

    # Stealth routing: use synthetic trusted pointer events instead of the direct
    # game.move({userGenerated:true}) call, and add human jitter to auto delays.
    stealth_path = HERE / "stealth.js"
    if stealth_path.is_file():
        helper_js = stealth_path.read_text(encoding="utf-8", errors="replace") + "\n" + helper_js
        helper_js = helper_js.replace(
            "game.move(payload);",
            "if (window.__neonPlayViaPointer && window.__neonPlayViaPointer(payload)) return true;\n                game.move(payload);",
            1,
        )
        jitter_old = "}, CONFIG.delayMs);"
        if jitter_old in helper_js:
            helper_js = helper_js.replace(
                jitter_old,
                "}, window.__neonHumanDelay ? window.__neonHumanDelay(CONFIG.delayMs) : CONFIG.delayMs);",
                1,
            )
            print("[+] auto-move delay patched with human jitter")
        else:
            print("[+] helper already uses humanDelay(); keeping its native timing")

    mgr = frida.get_device_manager()
    if args.device == "usb":
        dev = mgr.get_usb_device(timeout=10)
    elif args.device.startswith("local"):
        dev = mgr.get_local_device()
    else:
        dev = mgr.get_device(args.device, timeout=10)
    print(f"[*] device: {dev.id}")

    pid = 0
    if args.spawn:
        pid = dev.spawn([args.package])
        print(f"[*] spawned {args.package} pid={pid}")
    else:
        try:
            pid = dev.get_process(args.package).pid
        except Exception:
            print(f"[-] {args.package} not running; use --spawn")
            return 1

    session = dev.attach(pid)
    script = session.create_script(script_path.read_text(encoding="utf-8"))
    script.on("message", on_message)
    script.load()
    size = script.exports_sync.set_helper_js(helper_js)
    print(f"[+] helper sent: {size} bytes")

    if args.spawn:
        dev.resume(pid)
        print("[+] resumed")

    print("[*] attached. Press Ctrl+C to detach.")
    try:
        while True:
            time.sleep(1)
    except KeyboardInterrupt:
        print("[*] detaching")
    finally:
        session.detach()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())

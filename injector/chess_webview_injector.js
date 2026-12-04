/*
 * Neon Chess Pro — WebView injector for the official chess.com Android app.
 *
 * Flow: Python loader reads NeonChessHelper.user.js and calls setHelperJs().
 * This script hooks android.webkit.WebView so the helper is evaluated on every
 * chess.com page (and on any already-open WebView at attach time).
 *
 * Needs: rooted device/emulator, frida-server matching host frida, and the app
 * package name (default com.chess; override with --package in inject.py).
 */
var helperJs = "";
var seen = {};

function log(msg) {
  console.log("[neon] " + msg);
}

function inject(view, url) {
  if (!helperJs || !view) return;
  var tag = "";
  try { tag = String(view.getUrl ? view.getUrl() : (url || "")); } catch (e) {}
  if (tag && tag.indexOf("chess.com") < 0 && String(url || "").indexOf("chess.com") < 0) return;
  var key = tag || "webview";
  if (seen[key]) return;
  seen[key] = 1;
  Java.perform(function () {
    try {
      // evaluateJavascript must be called on the UI thread. onPageFinished is
      // already on the UI thread; loadUrl hook schedules back to main below.
      view.evaluateJavascript(helperJs, null);
      log("injected into " + key.slice(0, 140));
    } catch (e) {
      log("inject error: " + e);
    }
  });
}

function onUi(fn) {
  try { Java.scheduleOnMainThread(fn); } catch (e) { fn(); }
}

Java.perform(function () {
  var WebView = Java.use("android.webkit.WebView");

  // Already-created WebViews.
  Java.choose("android.webkit.WebView", {
    onMatch: function (view) {
      var v = view;
      onUi(function () { inject(v, ""); });
    },
    onComplete: function () {}
  });

  // New page finished.
  var WC = Java.use("android.webkit.WebViewClient");
  var finished = WC.onPageFinished.overload("android.webkit.WebView", "java.lang.String");
  finished.implementation = function (view, url) {
    var result = finished.call(this, view, url);
    var v = view, u = String(url || "");
    onUi(function () { inject(v, u); });
    return result;
  };

  // Explicit loadUrl to a chess.com page.
  var load = WebView.loadUrl.overload("java.lang.String");
  load.implementation = function (url) {
    var u = String(url || "");
    var result = load.call(this, url);
    if (u.indexOf("chess.com") >= 0) {
      var v = this;
      onUi(function () { inject(v, u); });
    }
    return result;
  };

  log("hooks installed; waiting for helper JS");
});

rpc.exports = {
  setHelperJs: function (source) {
    helperJs = String(source || "");
    seen = {};
    log("helper JS loaded (" + helperJs.length + " bytes)");
    return helperJs.length;
  },
  status: function () {
    return { helperBytes: helperJs.length, injected: Object.keys(seen).length };
  }
};

/*
 * Neon Chess — stealth layer, injected BEFORE the helper.
 *
 * What it does:
 *  - Marks synthetic pointer events so the patched isTrusted getter reports true.
 *  - Gives the helper a trusted-pointer move path instead of calling game.move()
 *    directly (the JS call with userGenerated:true is a known cheat signal).
 *  - Adds human jitter to auto-move timing and caps burst moves.
 *  - Keeps a random session nonce instead of fixed global marker names.
 *
 * This is client-side evasion only. Server-side move-timing analytics cannot be
 * patched from the page; use an account/device you own.
 */
(function () {
  var NONCE = "nc_" + Math.random().toString(36).slice(2, 10);
  var moves = 0;
  var lastMoveAt = 0;

  var desc = Object.getOwnPropertyDescriptor(Event.prototype, "isTrusted");
  if (desc && typeof desc.get === "function") {
    Object.defineProperty(Event.prototype, "isTrusted", {
      configurable: true,
      get: function () {
        try { if (this && this["__" + NONCE]) return true; } catch (e) {}
        return desc.get.call(this);
      }
    });
  }

  function marked(ev) {
    try { Object.defineProperty(ev, "__" + NONCE, { value: true }); } catch (e) {}
    return ev;
  }

  function squareEl(name) {
    return document.querySelector('[data-square="' + name + '"]') ||
           document.querySelector('square.' + name) ||
           document.querySelector('.square-' + name) ||
           document.querySelector('.' + name);
  }

  function center(el) {
    var r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function fire(el, type, pt) {
    var init = { bubbles: true, cancelable: true, view: window,
                 clientX: pt.x, clientY: pt.y, screenX: pt.x, screenY: pt.y,
                 button: 0, buttons: 1, pointerId: 1, pointerType: "touch" };
    var ev;
    try { ev = new PointerEvent(type, init); }
    catch (e) { ev = new MouseEvent(type, init); }
    el.dispatchEvent(marked(ev));
  }

  window.__neonPlayViaPointer = function (payload) {
    try {
      var from = squareEl(payload.from);
      var to = squareEl(payload.to);
      if (!from || !to) return false;
      var a = center(from), b = center(to);
      fire(from, "pointerdown", a);
      fire(from, "pointerup", a);
      fire(to, "pointerdown", b);
      fire(to, "pointerup", b);
      moves++;
      lastMoveAt = Date.now();
      return true;
    } catch (e) {
      return false;
    }
  };

  window.__neonHumanDelay = function (base) {
    var jitter = 250 + Math.floor(Math.random() * 950);
    if (Math.random() < 0.12) jitter += 600 + Math.floor(Math.random() * 900);
    return Math.max(400, (base || 1000) + jitter);
  };

  window.__neonStealthStats = function () {
    return { nonce: NONCE, moves: moves, lastMoveAt: lastMoveAt };
  };
})();

'use strict';

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');

// Minimal DOM mock to test board detection, DOM FEN fallback, body-mounted arrows, and leak-free cleanup
function createMockEnv() {
    const listeners = new Map();
    const elementsById = new Map();
    let mockBoards = [];
    let mockPlies = [];

    function makeNode(tag, attrs = {}) {
        const node = {
            tagName: tag.toUpperCase(),
            id: attrs.id || '',
            className: attrs.className || '',
            style: {},
            attributes: { ...attrs },
            children: [],
            parentElement: null,
            textContent: attrs.textContent || '',
            _innerHTML: '',
            get innerHTML() { return this._innerHTML; },
            set innerHTML(v) { this._innerHTML = String(v); },
            classList: {
                _set: new Set((attrs.className || '').split(/\s+/).filter(Boolean)),
                add(c) { this._set.add(c); node.className = Array.from(this._set).join(' '); },
                remove(c) { this._set.delete(c); node.className = Array.from(this._set).join(' '); },
                toggle(c, force) {
                    const has = force !== undefined ? !!force : !this._set.has(c);
                    if (has) this._set.add(c); else this._set.delete(c);
                    node.className = Array.from(this._set).join(' ');
                },
                contains(c) { return this._set.has(c); }
            },
            setAttribute(k, v) {
                this.attributes[k] = String(v);
                if (k === 'id') { this.id = String(v); elementsById.set(this.id, this); }
            },
            getAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k) ? this.attributes[k] : null; },
            hasAttribute(k) { return Object.prototype.hasOwnProperty.call(this.attributes, k); },
            appendChild(child) {
                child.parentElement = this;
                this.children.push(child);
                if (child.id) elementsById.set(child.id, child);
                return child;
            },
            remove() {
                if (this.id) elementsById.delete(this.id);
                if (this.parentElement) {
                    this.parentElement.children = this.parentElement.children.filter((c) => c !== this);
                    this.parentElement = null;
                }
            },
            contains(el) { return el === this || this.children.some((c) => c.contains && c.contains(el)); },
            addEventListener() {},
            removeEventListener() {},
            querySelector() { return null; },
            querySelectorAll() { return []; },
            getBoundingClientRect() {
                return attrs.rect || { left: 10, top: 60, width: 360, height: 360, right: 370, bottom: 420 };
            }
        };
        if (node.id) elementsById.set(node.id, node);
        return node;
    }

    const head = makeNode('head');
    const body = makeNode('body');

    const store = new Map();
    const localStorage = {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k)
    };

    const doc = {
        readyState: 'complete',
        hidden: false,
        head,
        body,
        getElementById: (id) => elementsById.get(id) || null,
        createElement: (tag) => makeNode(tag),
        createElementNS: (_ns, tag) => makeNode(tag),
        querySelectorAll: (sel) => {
            if (sel.includes('wc-chess-board')) return mockBoards;
            if (sel.includes('data-ply')) return mockPlies;
            return [];
        },
        addEventListener: (evt, fn) => {
            if (!listeners.has(`doc:${evt}`)) listeners.set(`doc:${evt}`, new Set());
            listeners.get(`doc:${evt}`).add(fn);
        },
        removeEventListener: (evt, fn) => {
            if (listeners.has(`doc:${evt}`)) listeners.get(`doc:${evt}`).delete(fn);
        }
    };

    const win = {
        innerWidth: 400,
        innerHeight: 800,
        location: { hostname: 'localhost' },
        localStorage,
        document: doc,
        addEventListener: (evt, fn) => {
            if (!listeners.has(`win:${evt}`)) listeners.set(`win:${evt}`, new Set());
            listeners.get(`win:${evt}`).add(fn);
        },
        removeEventListener: (evt, fn) => {
            if (listeners.has(`win:${evt}`)) listeners.get(`win:${evt}`).delete(fn);
        }
    };

    const helperSrc = fs.readFileSync(path.join(__dirname, '..', 'www', 'Helper.js'), 'utf8');
    const context = {
        window: win,
        document: doc,
        localStorage,
        console,
        performance: { now: () => Date.now() },
        setTimeout,
        clearTimeout,
        setInterval,
        clearInterval,
        requestAnimationFrame: (fn) => setTimeout(fn, 0),
        cancelAnimationFrame: (id) => clearTimeout(id),
        Math, Date, Map, Set, Array, Object, String, Number, Boolean, RegExp, Error, Promise, JSON
    };
    vm.createContext(context);
    vm.runInContext(helperSrc, context);

    return {
        win,
        doc,
        body,
        listeners,
        makeNode,
        setBoards: (b) => { mockBoards = b; },
        setPlies: (p) => { mockPlies = p; },
        init: () => win.initChessHelper({ testMode: true })
    };
}

// 1. Sync check: www/Helper.js and NeonChessHelper.user.js must match
{
    const a = fs.readFileSync(path.join(__dirname, '..', 'www', 'Helper.js'), 'utf8');
    const b = fs.readFileSync(path.join(__dirname, '..', 'NeonChessHelper.user.js'), 'utf8');
    assert.strictEqual(a, b, 'www/Helper.js and NeonChessHelper.user.js must be identical');
}

// 2. Cached chess engine: FEN, legality, SAN, and legacy localStorage cleanup
{
    const env = createMockEnv();
    env.win.localStorage.setItem('nc_sf_10_0_2', 'legacy_bloat');
    env.win.localStorage.setItem('nc_arrows', 'false'); // old v1.1.0 stealth-disabled key
    const api = env.init();

    assert.strictEqual(env.win.localStorage.getItem('nc_sf_10_0_2'), null, 'Legacy 1.58MB localStorage cache must be removed');
    assert.strictEqual(api.getConfig().showArrows, true, 'Arrows must default to ON even for upgraded v1.1.0 users');

    const startFen = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const pos = api.getCachedPosition(startFen);
    assert.strictEqual(pos.legalMoves.length, 20, 'Start position must have 20 legal moves');
    assert.strictEqual(api.getCachedPosition(startFen), pos, 'Position cache must return identical cached object (O(1))');
    assert.strictEqual(api.isLegalUci(startFen, 'e2e4'), true);
    assert.strictEqual(api.isLegalUci(startFen, 'e2e5'), false);
    assert.strictEqual(api.formatUciWithSan(startFen, 'g1f3').san, 'Nf3');
    api.destroy();
}

// 3. Human Move Prediction: recapture, castling, opening development, simplification, mate override, determinism
{
    const env = createMockEnv();
    const api = env.init();

    // 3a. Castling vs computer-like flank pawn move (within 15cp)
    const castleFen = 'r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 4 4';
    const castleChoice = api.selectHumanCandidates(castleFen, [
        { uci: 'a2a3', rawCp: 25, type: 'cp', mateVal: 0 },
        { uci: 'e1g1', rawCp: 15, type: 'cp', mateVal: 0 },
        { uci: 'h2h3', rawCp: 10, type: 'cp', mateVal: 0 }
    ], 1500, 'w', 'w', '', 42);
    assert.strictEqual(castleChoice.primary.pv.uci, 'e1g1', 'Human predictor must prefer natural O-O over flank pawn a3');
    assert.strictEqual(castleChoice.primary.reason, 'Castle');

    // 3b. Recapture instinct on opponent's last move square
    const recapFen = 'rnbqkbnr/ppp1pppp/8/3p4/4P3/8/PPPP1PPP/RNBQKBNR w KQkq d6 0 2';
    const afterExd5 = api.applyUciToFen(recapFen, 'e4d5');
    const lastSq = api.inferLastMoveToSquare(recapFen, afterExd5);
    assert.strictEqual(lastSq, 'd5', 'Must infer opponent landed square d5');
    const recapChoice = api.selectHumanCandidates(afterExd5, [
        { uci: 'g8f6', rawCp: 10, type: 'cp', mateVal: 0 },
        { uci: 'd8d5', rawCp: 0, type: 'cp', mateVal: 0 }
    ], 1500, 'b', 'b', lastSq, 42);
    assert.strictEqual(recapChoice.primary.pv.uci, 'd8d5', 'Human predictor must prefer natural recapture Qxd5');
    assert.strictEqual(recapChoice.primary.reason, 'Recapture');

    // 3c. Opening minor development beats passive flank pawn
    const devFen = 'rnbqkbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2';
    const devChoice = api.selectHumanCandidates(devFen, [
        { uci: 'h2h3', rawCp: 28, type: 'cp', mateVal: 0 },
        { uci: 'g1f3', rawCp: 20, type: 'cp', mateVal: 0 }
    ], 1500, 'w', 'w', 'e5', 42);
    assert.strictEqual(devChoice.primary.pv.uci, 'g1f3', 'Human predictor must prefer Nf3 development over h3');

    // 3d. Mate-in-1 ALWAYS overrides human heuristics
    const mateFen = '6k1/5ppp/8/8/8/8/5PPP/3R2K1 w - - 0 1';
    const mateChoice = api.selectHumanCandidates(mateFen, [
        { uci: 'd1d8', rawCp: 1440, type: 'mate', mateVal: 1 },
        { uci: 'g1f1', rawCp: 50, type: 'cp', mateVal: 0 }
    ], 800, 'w', 'w', '', 42);
    assert.strictEqual(mateChoice.primary.pv.uci, 'd1d8', 'Mate-in-1 must always be chosen');

    // 3e. Blunder guard: never picks a move dropping > maxDrop cp even if it castles
    const blunderChoice = api.selectHumanCandidates(castleFen, [
        { uci: 'c4f7', rawCp: 320, type: 'cp', mateVal: 0 },
        { uci: 'e1g1', rawCp: 40, type: 'cp', mateVal: 0 }
    ], 1500, 'w', 'w', '', 42);
    assert.strictEqual(blunderChoice.primary.pv.uci, 'c4f7', 'Blunder guard must keep winning tactic when alt drops 280cp');

    // 3f. Deterministic choice across repeated calls (no arrow flicker)
    const run1 = api.selectHumanCandidates(castleFen, [
        { uci: 'd2d3', rawCp: 20, type: 'cp', mateVal: 0 },
        { uci: 'c2c3', rawCp: 20, type: 'cp', mateVal: 0 }
    ], 1500, 'w', 'w', '', 777);
    const run2 = api.selectHumanCandidates(castleFen, [
        { uci: 'd2d3', rawCp: 20, type: 'cp', mateVal: 0 },
        { uci: 'c2c3', rawCp: 20, type: 'cp', mateVal: 0 }
    ], 1500, 'w', 'w', '', 777);
    assert.strictEqual(run1.primary.pv.uci, run2.primary.pv.uci, 'Selection must be deterministic per FEN + seed');
    api.destroy();
}

// 4. DOM Fallback FEN + Body-Mounted Arrow Overlay (works even when board.game is missing or uses Shadow DOM!)
{
    const env = createMockEnv();
    const api = env.init();

    // Hidden miniature preview board (should be ignored) + active Shadow-DOM board WITHOUT board.game
    const miniBoard = env.makeNode('wc-chess-board', { rect: { left: 0, top: 0, width: 60, height: 60, right: 60, bottom: 60 } });
    const pieces = [
        env.makeNode('div', { className: 'piece wk square-51' }),
        env.makeNode('div', { className: 'piece bk square-58' }),
        env.makeNode('div', { className: 'piece wp square-52' }),
        env.makeNode('div', { className: 'piece bp square-57' })
    ];
    const activeBoard = env.makeNode('wc-chess-board', {
        rect: { left: 20, top: 100, width: 360, height: 360, right: 380, bottom: 460 }
    });
    activeBoard.shadowRoot = {
        querySelectorAll: (sel) => (sel === '.piece' ? pieces : [])
    };
    env.setBoards([miniBoard, activeBoard]);

    assert.strictEqual(api.getBoardElement(), activeBoard, 'Must ignore tiny preview board and pick active playable board');
    const fen = api.getBoardFen(activeBoard);
    assert.ok(fen && fen.startsWith('4k3/4p3/8/8/8/8/4P3/4K3 w'), `DOM fallback must reconstruct valid FEN, got: ${fen}`);

    api.setAnalysisForTest({
        fen,
        turnColor: 'w',
        myColor: 'w',
        isGameOver: false,
        good: { uci: 'e2e4', eval: '+0.4', myCp: 40, winPct: 54, tag: 'HUMAN 99%' },
        medium: { uci: 'e2e3', eval: '+0.1', myCp: 10, winPct: 51, tag: 'ALT' },
        weak: { uci: 'e1d2', eval: '-0.2', myCp: -20, winPct: 48, tag: 'SAFE' }
    });
    api.drawBoardArrows();

    const svg = env.doc.getElementById('chess-arrow-overlay');
    assert.ok(svg, 'Arrow SVG overlay must exist');
    assert.strictEqual(svg.parentElement, env.body, 'Arrow overlay MUST be mounted on document.body, never inside wc-chess-board');
    assert.strictEqual(svg.style.display, 'block', 'Arrow overlay must be visible');
    assert.strictEqual(svg.style.left, '20px');
    assert.strictEqual(svg.style.top, '100px');
    assert.strictEqual(svg.style.width, '360px');
    assert.ok(svg.innerHTML.includes('<line') && svg.innerHTML.includes('<polygon'), 'Arrow SVG must render line and arrowhead');

    // Destroy must remove overlay and clear active flag (no memory leak)
    api.destroy();
    assert.strictEqual(env.doc.getElementById('chess-arrow-overlay'), null, 'destroy() must remove arrow overlay');
    assert.strictEqual(env.win.__chessHelperActive, false, 'destroy() must reset active guard');
}

console.log('ALL HELPER TESTS PASSED');

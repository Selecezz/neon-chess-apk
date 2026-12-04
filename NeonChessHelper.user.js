// ==UserScript==
// @name         Chess Helper (Human Move Prediction & Clean HUD)
// @namespace    https://github.com/Selecezz/neon-chess-apk
// @version      2.0.5
// @description  Fast, lag-free Chess.com move arrows with human-style move prediction, ELO calibration, and clean minimal UI
// @author       Selecezz
// @match        https://www.chess.com/*
// @match        https://chess.com/*
// @grant        GM_xmlhttpRequest
// @grant        unsafeWindow
// @connect      cdnjs.cloudflare.com
// @connect      cdn.jsdelivr.net
// @run-at       document-idle
// ==/UserScript==

/**
 * Chess Helper v2.0.1
 * - Works reliably across vs Bots, Live Human, and Multiplayer boards
 * - Human-style move prediction (recaptures, castling, development, simplification, blunder guard)
 * - Clean minimal flat UI (no neon theme)
 * - Cached O(1) move engine, async IndexedDB engine cache, full listener/worker cleanup
 */

function initChessHelper(options) {
    'use strict';

    const opts = options || {};
    if (!opts.testMode && window.__chessHelperActive) {
        if (typeof window.__chessEnsureHUD === 'function') {
            window.__chessEnsureHUD();
        }
        return window.__chessHelperApi || null;
    }
    window.__chessHelperActive = true;

    // --- 1. CACHED CHESS FEN, LEGAL MOVE & SAN ENGINE ---
    const START_FEN = 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1';
    const PIECE_VALUES = { P: 1, N: 3, B: 3, R: 5, Q: 9, K: 100 };
    const PIECE_ICONS = {
        P: '♙', N: '♘', B: '♗', R: '♖', Q: '♕', K: '♔',
        p: '♟', n: '♞', b: '♝', r: '♜', q: '♛', k: '♚'
    };

    function sqToRC(sq) {
        return [8 - parseInt(sq[1], 10), sq.charCodeAt(0) - 97];
    }

    function rcToSq(r, c) {
        return String.fromCharCode(97 + c) + (8 - r);
    }

    function pieceColor(p) {
        if (!p) return '';
        return p >= 'A' && p <= 'Z' ? 'w' : 'b';
    }

    function cloneBoard(b) {
        const out = new Array(8);
        for (let r = 0; r < 8; r++) out[r] = b[r].slice();
        return out;
    }

    function parseFen(fen) {
        if (!fen || typeof fen !== 'string') return null;
        const parts = fen.trim().split(/\s+/);
        if (parts.length < 2) return null;
        const rows = parts[0].split('/');
        if (rows.length !== 8) return null;

        const board = new Array(8);
        for (let r = 0; r < 8; r++) {
            const row = ['', '', '', '', '', '', '', ''];
            let c = 0;
            const rowStr = rows[r];
            for (let i = 0; i < rowStr.length; i++) {
                const ch = rowStr[i];
                if (ch >= '1' && ch <= '8') {
                    c += ch.charCodeAt(0) - 48;
                } else {
                    if (c >= 8) return null;
                    row[c++] = ch;
                }
            }
            if (c !== 8) return null;
            board[r] = row;
        }

        return {
            board,
            turn: parts[1] === 'b' ? 'b' : 'w',
            castling: parts[2] || '-',
            ep: parts[3] || '-',
            halfMove: parseInt(parts[4], 10) || 0,
            fullMove: parseInt(parts[5], 10) || 1
        };
    }

    function serializeState(state) {
        const rows = new Array(8);
        for (let r = 0; r < 8; r++) {
            let rowStr = '';
            let empty = 0;
            const row = state.board[r];
            for (let c = 0; c < 8; c++) {
                const p = row[c];
                if (!p) {
                    empty++;
                } else {
                    if (empty > 0) {
                        rowStr += empty;
                        empty = 0;
                    }
                    rowStr += p;
                }
            }
            if (empty > 0) rowStr += empty;
            rows[r] = rowStr;
        }
        return `${rows.join('/')} ${state.turn} ${state.castling || '-'} ${state.ep || '-'} ${state.halfMove} ${state.fullMove}`;
    }

    function toPosKey(fen) {
        const parts = (fen || '').trim().split(/\s+/);
        if (parts.length < 2) return '';
        return `${parts[0]} ${parts[1]} ${parts[2] || '-'}`;
    }

    function isSquareAttacked(b, r, c, byColor) {
        const pawnChar = byColor === 'w' ? 'P' : 'p';
        const pRow = byColor === 'w' ? r + 1 : r - 1;
        if (pRow >= 0 && pRow < 8) {
            if (c > 0 && b[pRow][c - 1] === pawnChar) return true;
            if (c < 7 && b[pRow][c + 1] === pawnChar) return true;
        }

        const knightChar = byColor === 'w' ? 'N' : 'n';
        const kOff = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
        for (let i = 0; i < 8; i++) {
            const nr = r + kOff[i][0];
            const nc = c + kOff[i][1];
            if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && b[nr][nc] === knightChar) return true;
        }

        const kingChar = byColor === 'w' ? 'K' : 'k';
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                if (dr === 0 && dc === 0) continue;
                const nr = r + dr;
                const nc = c + dc;
                if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && b[nr][nc] === kingChar) return true;
            }
        }

        const rookChar = byColor === 'w' ? 'R' : 'r';
        const queenChar = byColor === 'w' ? 'Q' : 'q';
        const ortho = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (let i = 0; i < 4; i++) {
            let nr = r + ortho[i][0];
            let nc = c + ortho[i][1];
            while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
                const p = b[nr][nc];
                if (p) {
                    if (p === rookChar || p === queenChar) return true;
                    break;
                }
                nr += ortho[i][0];
                nc += ortho[i][1];
            }
        }

        const bishopChar = byColor === 'w' ? 'B' : 'b';
        const diag = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
        for (let i = 0; i < 4; i++) {
            let nr = r + diag[i][0];
            let nc = c + diag[i][1];
            while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
                const p = b[nr][nc];
                if (p) {
                    if (p === bishopChar || p === queenChar) return true;
                    break;
                }
                nr += diag[i][0];
                nc += diag[i][1];
            }
        }

        return false;
    }

    function smallestAttackerValue(b, r, c, byColor) {
        const pawnChar = byColor === 'w' ? 'P' : 'p';
        const pRow = byColor === 'w' ? r + 1 : r - 1;
        if (pRow >= 0 && pRow < 8) {
            if ((c > 0 && b[pRow][c - 1] === pawnChar) || (c < 7 && b[pRow][c + 1] === pawnChar)) return 1;
        }
        const knightChar = byColor === 'w' ? 'N' : 'n';
        const kOff = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
        for (let i = 0; i < 8; i++) {
            const nr = r + kOff[i][0];
            const nc = c + kOff[i][1];
            if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && b[nr][nc] === knightChar) return 3;
        }
        const bishopChar = byColor === 'w' ? 'B' : 'b';
        const queenChar = byColor === 'w' ? 'Q' : 'q';
        let foundQueen = false;
        const diag = [[1, 1], [1, -1], [-1, 1], [-1, -1]];
        for (let i = 0; i < 4; i++) {
            let nr = r + diag[i][0];
            let nc = c + diag[i][1];
            while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
                const p = b[nr][nc];
                if (p) {
                    if (p === bishopChar) return 3;
                    if (p === queenChar) foundQueen = true;
                    break;
                }
                nr += diag[i][0];
                nc += diag[i][1];
            }
        }
        const rookChar = byColor === 'w' ? 'R' : 'r';
        const ortho = [[1, 0], [-1, 0], [0, 1], [0, -1]];
        for (let i = 0; i < 4; i++) {
            let nr = r + ortho[i][0];
            let nc = c + ortho[i][1];
            while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
                const p = b[nr][nc];
                if (p) {
                    if (p === rookChar) return 5;
                    if (p === queenChar) foundQueen = true;
                    break;
                }
                nr += ortho[i][0];
                nc += ortho[i][1];
            }
        }
        if (foundQueen) return 9;
        const kingChar = byColor === 'w' ? 'K' : 'k';
        for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
                if (dr === 0 && dc === 0) continue;
                const nr = r + dr;
                const nc = c + dc;
                if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && b[nr][nc] === kingChar) return 100;
            }
        }
        return 0;
    }

    function isKingInCheck(b, color) {
        const kingChar = color === 'w' ? 'K' : 'k';
        const opp = color === 'w' ? 'b' : 'w';
        for (let r = 0; r < 8; r++) {
            for (let c = 0; c < 8; c++) {
                if (b[r][c] === kingChar) return isSquareAttacked(b, r, c, opp);
            }
        }
        return false;
    }

    function applyMoveToState(state, move) {
        const b = cloneBoard(state.board);
        const { fr, fc, tr, tc, promo } = move;
        const piece = b[fr][fc];
        if (!piece) return null;
        const color = pieceColor(piece);
        const isPawn = piece === 'P' || piece === 'p';
        const isKing = piece === 'K' || piece === 'k';

        if (isPawn && fc !== tc && !b[tr][tc]) {
            b[fr][tc] = '';
        }

        if (isKing && Math.abs(tc - fc) === 2) {
            if (tc === 6) {
                b[fr][5] = b[fr][7];
                b[fr][7] = '';
            } else if (tc === 2) {
                b[fr][3] = b[fr][0];
                b[fr][0] = '';
            }
        }

        let placed = piece;
        if (isPawn && (tr === 0 || tr === 7)) {
            const pr = promo || 'q';
            placed = color === 'w' ? pr.toUpperCase() : pr.toLowerCase();
        }
        b[tr][tc] = placed;
        b[fr][fc] = '';

        let castling = state.castling === '-' ? '' : state.castling;
        if (piece === 'K') castling = castling.replace(/[KQ]/g, '');
        if (piece === 'k') castling = castling.replace(/[kq]/g, '');
        if ((fr === 7 && fc === 0) || (tr === 7 && tc === 0)) castling = castling.replace('Q', '');
        if ((fr === 7 && fc === 7) || (tr === 7 && tc === 7)) castling = castling.replace('K', '');
        if ((fr === 0 && fc === 0) || (tr === 0 && tc === 0)) castling = castling.replace('q', '');
        if ((fr === 0 && fc === 7) || (tr === 0 && tc === 7)) castling = castling.replace('k', '');
        if (!castling) castling = '-';

        let ep = '-';
        if (isPawn && Math.abs(tr - fr) === 2) {
            ep = rcToSq((fr + tr) / 2, fc);
        }

        return {
            board: b,
            turn: color === 'w' ? 'b' : 'w',
            castling,
            ep,
            halfMove: isPawn || state.board[tr][tc] ? 0 : state.halfMove + 1,
            fullMove: color === 'b' ? state.fullMove + 1 : state.fullMove
        };
    }

    function getLegalMovesFromState(state) {
        const b = state.board;
        const turn = state.turn;
        const opp = turn === 'w' ? 'b' : 'w';
        const pseudo = [];

        const pushMove = (fr, fc, tr, tc, promo = '') => {
            pseudo.push({ fr, fc, tr, tc, promo, uci: rcToSq(fr, fc) + rcToSq(tr, tc) + promo });
        };

        for (let r = 0; r < 8; r++) {
            for (let c = 0; c < 8; c++) {
                const p = b[r][c];
                if (!p || pieceColor(p) !== turn) continue;
                const upper = p.toUpperCase();

                if (upper === 'P') {
                    const dir = turn === 'w' ? -1 : 1;
                    const startRow = turn === 'w' ? 6 : 1;
                    const promoRow = turn === 'w' ? 0 : 7;
                    const nr = r + dir;
                    if (nr >= 0 && nr < 8) {
                        if (!b[nr][c]) {
                            if (nr === promoRow) {
                                pushMove(r, c, nr, c, 'q');
                                pushMove(r, c, nr, c, 'r');
                                pushMove(r, c, nr, c, 'b');
                                pushMove(r, c, nr, c, 'n');
                            } else {
                                pushMove(r, c, nr, c);
                                const nr2 = r + dir * 2;
                                if (r === startRow && !b[nr2][c]) pushMove(r, c, nr2, c);
                            }
                        }
                        for (let di = -1; di <= 1; di += 2) {
                            const nc = c + di;
                            if (nc < 0 || nc >= 8) continue;
                            const target = b[nr][nc];
                            const sq = rcToSq(nr, nc);
                            if ((target && pieceColor(target) === opp) || (state.ep && state.ep === sq)) {
                                if (nr === promoRow) {
                                    pushMove(r, c, nr, nc, 'q');
                                    pushMove(r, c, nr, nc, 'r');
                                    pushMove(r, c, nr, nc, 'b');
                                    pushMove(r, c, nr, nc, 'n');
                                } else {
                                    pushMove(r, c, nr, nc);
                                }
                            }
                        }
                    }
                } else if (upper === 'N') {
                    const offs = [[-2, -1], [-2, 1], [-1, -2], [-1, 2], [1, -2], [1, 2], [2, -1], [2, 1]];
                    for (let i = 0; i < 8; i++) {
                        const nr = r + offs[i][0];
                        const nc = c + offs[i][1];
                        if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && pieceColor(b[nr][nc]) !== turn) {
                            pushMove(r, c, nr, nc);
                        }
                    }
                } else if (upper === 'B' || upper === 'R' || upper === 'Q') {
                    const dirs = upper === 'B'
                        ? [[1, 1], [1, -1], [-1, 1], [-1, -1]]
                        : upper === 'R'
                            ? [[1, 0], [-1, 0], [0, 1], [0, -1]]
                            : [[1, 1], [1, -1], [-1, 1], [-1, -1], [1, 0], [-1, 0], [0, 1], [0, -1]];
                    for (let i = 0; i < dirs.length; i++) {
                        let nr = r + dirs[i][0];
                        let nc = c + dirs[i][1];
                        while (nr >= 0 && nr < 8 && nc >= 0 && nc < 8) {
                            const target = b[nr][nc];
                            if (!target) {
                                pushMove(r, c, nr, nc);
                            } else {
                                if (pieceColor(target) === opp) pushMove(r, c, nr, nc);
                                break;
                            }
                            nr += dirs[i][0];
                            nc += dirs[i][1];
                        }
                    }
                } else if (upper === 'K') {
                    for (let dr = -1; dr <= 1; dr++) {
                        for (let dc = -1; dc <= 1; dc++) {
                            if (dr === 0 && dc === 0) continue;
                            const nr = r + dr;
                            const nc = c + dc;
                            if (nr >= 0 && nr < 8 && nc >= 0 && nc < 8 && pieceColor(b[nr][nc]) !== turn) {
                                pushMove(r, c, nr, nc);
                            }
                        }
                    }
                    const homeRow = turn === 'w' ? 7 : 0;
                    if (r === homeRow && c === 4 && !isKingInCheck(b, turn)) {
                        const kSide = turn === 'w' ? 'K' : 'k';
                        const qSide = turn === 'w' ? 'Q' : 'q';
                        const rookChar = turn === 'w' ? 'R' : 'r';
                        if (state.castling.includes(kSide) && b[homeRow][7] === rookChar &&
                            !b[homeRow][5] && !b[homeRow][6] &&
                            !isSquareAttacked(b, homeRow, 5, opp) && !isSquareAttacked(b, homeRow, 6, opp)) {
                            pushMove(homeRow, 4, homeRow, 6);
                        }
                        if (state.castling.includes(qSide) && b[homeRow][0] === rookChar &&
                            !b[homeRow][1] && !b[homeRow][2] && !b[homeRow][3] &&
                            !isSquareAttacked(b, homeRow, 3, opp) && !isSquareAttacked(b, homeRow, 2, opp)) {
                            pushMove(homeRow, 4, homeRow, 2);
                        }
                    }
                }
            }
        }

        const legal = [];
        for (let i = 0; i < pseudo.length; i++) {
            const nextState = applyMoveToState(state, pseudo[i]);
            if (nextState && !isKingInCheck(nextState.board, turn)) {
                legal.push({ ...pseudo[i], nextState });
            }
        }
        return legal;
    }

    // Single-position cache: turns 200+/sec UCI legality & SAN checks into O(1) lookups (zero main-thread GC churn)
    let cachedPos = null;

    function getCachedPosition(fen) {
        if (!fen) return null;
        if (cachedPos && cachedPos.fen === fen) return cachedPos;
        const state = parseFen(fen);
        if (!state) return null;
        const legalMoves = getLegalMovesFromState(state);
        const legalByUci = new Map();
        for (let i = 0; i < legalMoves.length; i++) {
            const m = legalMoves[i];
            legalByUci.set(m.uci, m);
            if (m.promo === 'q') {
                const base = m.uci.slice(0, 4);
                if (!legalByUci.has(base)) legalByUci.set(base, m);
            }
        }
        cachedPos = { fen, state, legalMoves, legalByUci, sanCache: new Map() };
        return cachedPos;
    }

    function getLegalMove(fen, uci) {
        if (!fen || !uci || uci.length < 4) return null;
        const pos = getCachedPosition(fen);
        if (!pos) return null;
        return pos.legalByUci.get(uci) || null;
    }

    function isLegalUci(fen, uci) {
        return getLegalMove(fen, uci) !== null;
    }

    function applyUciToFen(fen, uci) {
        const move = getLegalMove(fen, uci);
        return move ? serializeState(move.nextState) : null;
    }

    function formatUciWithSan(fen, uci) {
        if (!uci || uci.length < 4) return { san: '-', coords: '', icon: '' };
        const pos = getCachedPosition(fen);
        if (pos && pos.sanCache.has(uci)) return pos.sanCache.get(uci);

        const coords = `${uci.slice(0, 2)}→${uci.slice(2, 4)}`;
        if (!pos) return { san: coords, coords: '', icon: '' };

        const move = pos.legalByUci.get(uci);
        if (!move) return { san: coords, coords: '', icon: '' };

        const { state, legalMoves } = pos;
        const { fr, fc, tr, tc } = move;
        const piece = state.board[fr][fc];
        const upper = piece.toUpperCase();
        const icon = PIECE_ICONS[piece] || '';
        const toSq = uci.slice(2, 4);
        const isCapture = !!state.board[tr][tc] || (upper === 'P' && fc !== tc);

        let san = '';
        if (upper === 'K' && Math.abs(tc - fc) === 2) {
            san = tc === 6 ? 'O-O' : 'O-O-O';
        } else if (upper === 'P') {
            san = isCapture ? `${uci[0]}x${toSq}` : toSq;
            if (move.promo) san += `=${move.promo.toUpperCase()}`;
        } else {
            const others = legalMoves.filter((m) =>
                m !== move &&
                m.tr === tr && m.tc === tc &&
                state.board[m.fr][m.fc] === piece
            );
            let disambig = '';
            if (others.length > 0) {
                const sameFile = others.some((m) => m.fc === fc);
                const sameRank = others.some((m) => m.fr === fr);
                if (!sameFile) disambig = uci[0];
                else if (!sameRank) disambig = uci[1];
                else disambig = uci.slice(0, 2);
            }
            san = `${upper}${disambig}${isCapture ? 'x' : ''}${toSq}`;
        }

        if (isKingInCheck(move.nextState.board, move.nextState.turn)) {
            const oppLegal = getLegalMovesFromState(move.nextState);
            san += oppLegal.length === 0 ? '#' : '+';
        }

        const formatted = { san, coords, icon };
        pos.sanCache.set(uci, formatted);
        return formatted;
    }

    function inferLastMoveToSquare(prevFen, curFen) {
        const a = parseFen(prevFen);
        const b = parseFen(curFen);
        if (!a || !b || a.turn === b.turn) return '';
        const moverColor = a.turn;
        let landedSq = '';
        let movedCount = 0;
        for (let r = 0; r < 8; r++) {
            for (let c = 0; c < 8; c++) {
                const before = a.board[r][c];
                const after = b.board[r][c];
                if (before !== after && after && pieceColor(after) === moverColor) {
                    movedCount++;
                    // Prefer non-rook destination when castling moved both king and rook
                    if (!landedSq || after.toUpperCase() === 'K') {
                        landedSq = rcToSq(r, c);
                    }
                }
            }
        }
        return movedCount > 0 && movedCount <= 2 ? landedSq : '';
    }

    // --- 2. HUMAN OPENING BOOK + GAMBIT BOOK (FEN-TRANSPOSITION INDEXED) ---
    const HUMAN_BOOK = {
        italian_game: {
            name: 'Italian Game',
            color: 'w',
            soundness: 98,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'c2c3', 'g8f6', 'd2d3'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'g8f6', 'd2d3', 'f8c5', 'e1g1']
            ]
        },
        ruy_lopez: {
            name: 'Ruy Lopez',
            color: 'w',
            soundness: 97,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6', 'e1g1'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'g8f6', 'e1g1', 'f8e7', 'd2d3']
            ]
        },
        london_system: {
            name: 'London System',
            color: 'w',
            soundness: 96,
            lines: [
                ['d2d4', 'd7d5', 'c1f4', 'g8f6', 'e2e3', 'c7c5', 'c2c3', 'b8c6', 'g1f3'],
                ['d2d4', 'g8f6', 'c1f4', 'd7d5', 'e2e3', 'e7e6', 'g1f3', 'f8d6', 'f4g3']
            ]
        },
        open_sicilian_w: {
            name: 'Open Sicilian',
            color: 'w',
            soundness: 97,
            lines: [
                ['e2e4', 'c7c5', 'g1f3', 'd7d6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3'],
                ['e2e4', 'c7c5', 'g1f3', 'b8c6', 'd2d4', 'c5d4', 'f3d4', 'g8f6', 'b1c3'],
                ['e2e4', 'c7c5', 'g1f3', 'e7e6', 'd2d4', 'c5d4', 'f3d4', 'b8c6', 'b1c3']
            ]
        },
        classical_french_w: {
            name: 'French Classical',
            color: 'w',
            soundness: 96,
            lines: [
                ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'b1c3', 'g8f6', 'c1g5'],
                ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'b1c3', 'd5e4', 'c3e4']
            ]
        },
        classical_e5_b: {
            name: 'Classical 1...e5',
            color: 'b',
            soundness: 98,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'e1g1', 'g8f6'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'a7a6', 'b5a4', 'g8f6'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f3d4', 'g8f6']
            ]
        },
        caro_kann_b: {
            name: 'Caro-Kann Defense',
            color: 'b',
            soundness: 96,
            lines: [
                ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'b1c3', 'd5e4', 'c3e4', 'c8f5'],
                ['e2e4', 'c7c6', 'd2d4', 'd7d5', 'e4e5', 'c8f5', 'g1f3', 'e7e6']
            ]
        },
        qgd_b: {
            name: "Queen's Gambit Declined",
            color: 'b',
            soundness: 98,
            lines: [
                ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6', 'g1f3', 'f8e7'],
                ['d2d4', 'd7d5', 'g1f3', 'g8f6', 'c1f4', 'e7e6', 'e2e3', 'f8d6'],
                ['d2d4', 'd7d5', 'c1f4', 'g8f6', 'e2e3', 'e7e6', 'g1f3', 'f8d6']
            ]
        },
        kings_indian_b: {
            name: "King's Indian Defense",
            color: 'b',
            soundness: 95,
            lines: [
                ['d2d4', 'g8f6', 'c2c4', 'g7g6', 'b1c3', 'f8g7', 'e2e4', 'd7d6', 'g1f3', 'e8g8']
            ]
        }
    };

    const GAMBIT_BOOK = {
        queens_gambit: {
            name: "Queen's Gambit",
            color: 'w',
            soundness: 98,
            autoEnabled: true,
            lines: [
                ['d2d4', 'd7d5', 'c2c4', 'd5c4', 'g1f3', 'g8f6', 'e2e3'],
                ['d2d4', 'd7d5', 'c2c4', 'e7e6', 'b1c3', 'g8f6', 'c1g5'],
                ['d2d4', 'd7d5', 'c2c4', 'c7c6', 'g1f3', 'g8f6', 'b1c3'],
                ['d2d4', 'g8f6', 'c2c4']
            ]
        },
        vienna_gambit: {
            name: 'Vienna Gambit',
            color: 'w',
            soundness: 92,
            autoEnabled: true,
            lines: [
                ['e2e4', 'e7e5', 'b1c3', 'g8f6', 'f2f4', 'd7d5', 'f4e5', 'f6e4', 'g1f3'],
                ['e2e4', 'e7e5', 'b1c3', 'g8f6', 'f2f4', 'e5f4', 'e4e5'],
                ['e2e4', 'e7e5', 'b1c3', 'b8c6', 'f2f4', 'e5f4', 'g1f3']
            ]
        },
        scotch_gambit: {
            name: 'Scotch Gambit',
            color: 'w',
            soundness: 91,
            autoEnabled: true,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f1c4', 'f8c5', 'c2c3'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f1c4', 'g8f6', 'e4e5', 'd7d5', 'c4b5'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'd2d4', 'e5d4', 'f1c4', 'f8b4', 'c2c3', 'd4c3', 'e1g1']
            ]
        },
        evans_gambit: {
            name: 'Evans Gambit',
            color: 'w',
            soundness: 90,
            autoEnabled: true,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'b2b4', 'c5b4', 'c2c3', 'b4a5', 'd2d4'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'b2b4', 'c5b4', 'c2c3', 'b4c5', 'd2d4'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f8c5', 'b2b4', 'c5b4', 'c2c3', 'b4e7', 'd2d4']
            ]
        },
        smith_morra: {
            name: 'Smith-Morra Gambit',
            color: 'w',
            soundness: 88,
            autoEnabled: true,
            lines: [
                ['e2e4', 'c7c5', 'd2d4', 'c5d4', 'c2c3', 'd4c3', 'b1c3', 'b8c6', 'g1f3', 'd7d6', 'f1c4'],
                ['e2e4', 'c7c5', 'd2d4', 'c5d4', 'c2c3', 'd4c3', 'b1c3', 'e7e6', 'g1f3', 'a7a6', 'f1c4'],
                ['e2e4', 'c7c5', 'd2d4', 'c5d4', 'c2c3', 'g8f6', 'e4e5', 'f6d5', 'c3d4'],
                ['e2e4', 'c7c5', 'd2d4', 'c5d4', 'c2c3', 'd7d5', 'e4d5', 'd8d5', 'c3d4']
            ]
        },
        milner_barry: {
            name: 'Milner-Barry Gambit',
            color: 'w',
            soundness: 86,
            autoEnabled: true,
            lines: [
                ['e2e4', 'e7e6', 'd2d4', 'd7d5', 'e4e5', 'c7c5', 'c2c3', 'b8c6', 'g1f3', 'd8b6', 'f1d3']
            ]
        },
        kings_gambit: {
            name: "King's Gambit",
            color: 'w',
            soundness: 78,
            autoEnabled: false,
            lines: [
                ['e2e4', 'e7e5', 'f2f4', 'e5f4', 'g1f3', 'g7g5', 'h2h4'],
                ['e2e4', 'e7e5', 'f2f4', 'e5f4', 'g1f3', 'd7d6', 'f1c4'],
                ['e2e4', 'e7e5', 'f2f4', 'd7d5', 'e4d5', 'e5f4', 'g1f3']
            ]
        },
        danish_gambit: {
            name: 'Danish Gambit',
            color: 'w',
            soundness: 74,
            autoEnabled: false,
            lines: [
                ['e2e4', 'e7e5', 'd2d4', 'e5d4', 'c2c3', 'd4c3', 'f1c4', 'c3b2', 'c1b2'],
                ['e2e4', 'e7e5', 'd2d4', 'e5d4', 'c2c3', 'd7d5', 'e4d5', 'd8d5', 'c3d4']
            ]
        },
        benko_gambit: {
            name: 'Benko Gambit',
            color: 'b',
            soundness: 94,
            autoEnabled: true,
            lines: [
                ['d2d4', 'g8f6', 'c2c4', 'c7c5', 'd4d5', 'b7b5', 'c4b5', 'a7a6', 'b5a6', 'c8a6'],
                ['d2d4', 'g8f6', 'c2c4', 'c7c5', 'd4d5', 'b7b5', 'g1f3', 'g7g6']
            ]
        },
        budapest_gambit: {
            name: 'Budapest Gambit',
            color: 'b',
            soundness: 90,
            autoEnabled: true,
            lines: [
                ['d2d4', 'g8f6', 'c2c4', 'e7e5', 'd4e5', 'f6g4', 'c1f4', 'b8c6', 'g1f3', 'f8b4'],
                ['d2d4', 'g8f6', 'c2c4', 'e7e5', 'd4e5', 'f6g4', 'g1f3', 'f8c5', 'e2e3', 'b8c6'],
                ['d2d4', 'g8f6', 'c2c4', 'e7e5', 'd4e5', 'f6g4', 'e2e4', 'g4e5', 'f2f4', 'e5c6']
            ]
        },
        jaenisch_gambit: {
            name: 'Jaenisch Gambit',
            color: 'b',
            soundness: 85,
            autoEnabled: true,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'f7f5', 'b1c3', 'f5e4', 'c3e4', 'd7d5'],
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1b5', 'f7f5', 'd2d3', 'f5e4', 'd3e4', 'g8f6']
            ]
        },
        albin_countergambit: {
            name: 'Albin Countergambit',
            color: 'b',
            soundness: 84,
            autoEnabled: true,
            lines: [
                ['d2d4', 'd7d5', 'c2c4', 'e7e5', 'd4e5', 'd5d4', 'g1f3', 'b8c6']
            ]
        },
        icelandic_gambit: {
            name: 'Icelandic Gambit',
            color: 'b',
            soundness: 83,
            autoEnabled: true,
            lines: [
                ['e2e4', 'd7d5', 'e4d5', 'g8f6', 'c2c4', 'e7e6', 'd5e6', 'c8e6'],
                ['e2e4', 'd7d5', 'e4d5', 'g8f6', 'd2d4', 'f6d5']
            ]
        },
        rousseau_gambit: {
            name: 'Rousseau Gambit',
            color: 'b',
            soundness: 76,
            autoEnabled: false,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'b8c6', 'f1c4', 'f7f5', 'd2d3', 'g8f6']
            ]
        },
        stafford_gambit: {
            name: 'Stafford Gambit',
            color: 'b',
            soundness: 64,
            autoEnabled: false,
            lines: [
                ['e2e4', 'e7e5', 'g1f3', 'g8f6', 'f3e5', 'b8c6', 'e5c6', 'd7c6', 'd2d3', 'f8c5']
            ]
        },
        englund_gambit: {
            name: 'Englund Gambit',
            color: 'b',
            soundness: 58,
            autoEnabled: false,
            lines: [
                ['d2d4', 'e7e5', 'd4e5', 'b8c6', 'g1f3', 'd8e7', 'c1f4', 'e7b4']
            ]
        }
    };

    const HUMAN_POS_INDEX = {};
    const GAMBIT_POS_INDEX = {};

    function indexBookLines(bookObj, targetIndex) {
        Object.entries(bookObj).forEach(([key, entry]) => {
            entry.lines.forEach((line) => {
                let fen = START_FEN;
                for (let ply = 0; ply < line.length; ply++) {
                    const uci = line[ply];
                    const turnColor = ply % 2 === 0 ? 'w' : 'b';
                    if (turnColor === entry.color) {
                        const posKey = toPosKey(fen);
                        if (!targetIndex[posKey]) targetIndex[posKey] = [];
                        const dup = targetIndex[posKey].some((e) => e.bookKey === key && e.uci === uci);
                        if (!dup) {
                            targetIndex[posKey].push({
                                bookKey: key,
                                uci,
                                color: entry.color,
                                soundness: entry.soundness,
                                autoEnabled: entry.autoEnabled !== false,
                                ply
                            });
                        }
                    }
                    const nextFen = applyUciToFen(fen, uci);
                    if (!nextFen) break;
                    fen = nextFen;
                }
            });
        });
    }

    indexBookLines(HUMAN_BOOK, HUMAN_POS_INDEX);
    indexBookLines(GAMBIT_BOOK, GAMBIT_POS_INDEX);

    // --- 3. SYSTEM CONFIGURATION ---
    let storage = null;
    try { storage = window.localStorage; } catch (e) {}
    const getStore = (k) => { try { return storage ? storage.getItem(k) : null; } catch (e) { return null; } };
    const setStore = (k, v) => { try { if (storage) storage.setItem(k, String(v)); } catch (e) {} };
    // Reclaim ~3.2 MB of legacy synchronous localStorage bloat from v1.1.0
    try { if (storage) storage.removeItem('nc_sf_10_0_2'); } catch (e) {}

    let savedOpening = getStore('ch_opening') || getStore('nc_gambit') || 'auto_human';
    if (savedOpening !== 'auto_human' && savedOpening !== 'auto' && savedOpening !== 'none' && !GAMBIT_BOOK[savedOpening]) {
        savedOpening = 'auto_human';
    }

    const ELO_LEVELS = [400, 800, 1500, 2000, 2500];
    // Stockfish always runs at full accuracy; ELO profiles govern the Human Naturalness tolerance
    const ELO_PROFILES = {
        400:  { depth: 6,  movetime: 450,  multiPV: 4, maxBookPly: 2,  maxDrop: 230, humanWeight: 1.45, label: 'Beginner' },
        800:  { depth: 8,  movetime: 650,  multiPV: 4, maxBookPly: 4,  maxDrop: 135, humanWeight: 1.30, label: 'Novice' },
        1500: { depth: 10, movetime: 900,  multiPV: 4, maxBookPly: 10, maxDrop: 75,  humanWeight: 1.15, label: 'Club' },
        2000: { depth: 12, movetime: 1150, multiPV: 3, maxBookPly: 14, maxDrop: 38,  humanWeight: 0.90, label: 'Expert' },
        2500: { depth: 13, movetime: 1400, multiPV: 3, maxBookPly: 16, maxDrop: 22,  humanWeight: 0.70, label: 'Master' }
    };

    const savedElo = parseInt(getStore('nc_elo'), 10);
    const initialElo = ELO_LEVELS.includes(savedElo) ? savedElo : 1500;
    const initialProfile = ELO_PROFILES[initialElo];
    const savedDepth = parseInt(getStore('nc_depth'), 10);

    const CONFIG = {
        elo: initialElo,
        depth: (savedDepth >= 6 && savedDepth <= 14) ? savedDepth : initialProfile.depth,
        multiPV: initialProfile.multiPV,
        autoMove: getStore('nc_auto') === 'true',
        delayMs: parseInt(getStore('nc_delay'), 10) || 1000,
        selectedTier: Math.min(3, Math.max(1, parseInt(getStore('nc_tier'), 10) || 1)),
        selectedOpening: savedOpening,
        isMinimized: getStore('nc_minimized') === 'true',
        settingsOpen: getStore('ch_settings_open') === 'true',
        // Human drag input (synthetic pointer drag) stays independent from arrow visibility
        humanDrag: getStore('nc_stealth') !== 'false',
        // New v2 key so existing users whose v1.1.0 forced nc_arrows=false see arrows immediately
        showArrows: getStore('ch_arrows_v2') !== 'false',
        // Premove mode: show the candidate as text in the HUD instead of a board
        // arrow, and let the user queue it themselves with the SET button.
        premoveMode: getStore('ch_premode') === 'true',
        premoveUci: ''
    };

    // --- 4. RUNTIME STATE & LEAK-FREE RESOURCE TRACKING ---
    let destroyed = false;
    let stockfish = null;
    let workerBlobUrl = null;
    let blobRevokeTimer = null;
    let engineState = 'loading';
    let engineInitInFlight = false;
    let engineReady = false;
    let engineSearching = false;
    let stopSent = false;
    let pendingSearch = null;
    let pendingNewGame = false;
    let pendingMultiPv = null;
    let activeSearchFen = '';
    let ignoringOutput = false;
    let searchWatchdogTimer = null;
    let engineRecoveryTimer = null;
    let engineRetryCount = 0;
    let lastProgressiveEvalMs = 0;

    let lastFen = '';
    let prevBoardFen = '';
    let lastOpponentToSq = '';
    let lastFullMove = 999;
    let lastDomBoardKey = '';
    let lastDomTurn = 'w';
    let lastDomFullMove = 1;

    let pvData = {};
    let highestPvDepth = 0;
    let matchSeed = Math.floor(Math.random() * 100000);
    let activeMatchBookKey = null;

    let renderRafId = 0;
    let overlaySyncRafId = 0;
    let lastRenderTime = 0;
    let lastHudSig = '';
    let lastArrowSig = '';
    let lastRectSig = '';

    let autoMoveTimer = null;
    let autoMoveScheduledFen = '';
    const activeDragTimers = new Set();

    let pollIntervalId = null;
    let observerDebounceTimer = null;
    let boardObserver = null;
    let boardResizeObserver = null;
    let observedBoardEl = null;

    let ui = null;
    let hudCleanupFns = [];
    const globalCleanupFns = [];

    function createEmptyAnalysis() {
        return {
            good: { uci: '', eval: '0.0', myCp: 0, winPct: 50, tag: 'HUMAN', humanPct: 99, reason: '' },
            medium: { uci: '', eval: '0.0', myCp: 0, winPct: 50, tag: 'ALT', humanPct: 90, reason: '' },
            weak: { uci: '', eval: '0.0', myCp: 0, winPct: 50, tag: 'SAFE', humanPct: 85, reason: '' },
            isBookMove: false,
            isGambitBook: false,
            bookCandidate: null,
            statusText: 'Ready',
            fen: '',
            turnColor: 'w',
            myColor: 'w',
            isGameOver: false
        };
    }

    let currentAnalysis = createEmptyAnalysis();

    function hashString(str) {
        let h = 2166136261;
        for (let i = 0; i < str.length; i++) {
            h ^= str.charCodeAt(i);
            h = Math.imul(h, 16777619);
        }
        return (h >>> 0) / 4294967295;
    }

    function getHostDocument() {
        return (typeof unsafeWindow !== 'undefined' && unsafeWindow && unsafeWindow.document)
            ? unsafeWindow.document
            : document;
    }

    // --- 5. BULLETPROOF BOARD & FEN DETECTION (BOTS, HUMAN, MULTIPLAYER) ---
    function getBoardGame(board) {
        if (!board) return null;
        try {
            return board.game || (board.wrappedJSObject && board.wrappedJSObject.game) || null;
        } catch (e) {
            return null;
        }
    }

    function queryBoardPieces(board) {
        if (!board) return [];
        const list = board.querySelectorAll ? board.querySelectorAll('.piece') : [];
        if (list && list.length > 0) return list;
        if (board.shadowRoot && board.shadowRoot.querySelectorAll) {
            return board.shadowRoot.querySelectorAll('.piece');
        }
        return [];
    }

    function getBoardElement() {
        const doc = getHostDocument();
        if (!doc || !doc.querySelectorAll) return null;
        const candidates = doc.querySelectorAll('wc-chess-board, chess-board, .board');
        let best = null;
        let bestScore = -1;

        for (let i = 0; i < candidates.length; i++) {
            const el = candidates[i];
            if (!el || !el.getBoundingClientRect) continue;
            const rect = el.getBoundingClientRect();
            if (rect.width < 120 || rect.height < 120) continue;
            let score = (rect.width * rect.height) / 1000;
            if (getBoardGame(el)) score += 2000;
            if (queryBoardPieces(el).length >= 2) score += 1000;
            if (el.tagName && /CHESS-BOARD/i.test(el.tagName)) score += 500;
            if (score > bestScore) {
                bestScore = score;
                best = el;
            }
        }
        return best;
    }

    function isBoardFlipped(board) {
        if (!board) return false;
        try {
            const raw = board.wrappedJSObject || board;
            if ((board.classList && board.classList.contains('flipped')) ||
                (board.hasAttribute && board.hasAttribute('flipped')) ||
                raw.flipped === true) {
                return true;
            }
            const game = getBoardGame(board);
            if (game && typeof game.getOptions === 'function') {
                const gOpts = game.getOptions();
                if (gOpts && gOpts.flipped) return true;
            }
            // Fallback: inspect SVG coordinate rank numbers ('1' above '8' means flipped)
            const root = board.shadowRoot || board;
            if (root && root.querySelectorAll) {
                const texts = root.querySelectorAll('svg.coordinates text, .coordinate-light, .coordinate-dark');
                let y1 = null;
                let y8 = null;
                for (let i = 0; i < texts.length; i++) {
                    const t = (texts[i].textContent || '').trim();
                    if (t === '1' || t === '8') {
                        const yAttr = parseFloat(texts[i].getAttribute('y'));
                        const yVal = Number.isFinite(yAttr)
                            ? yAttr
                            : (texts[i].getBoundingClientRect ? texts[i].getBoundingClientRect().top : NaN);
                        if (Number.isFinite(yVal)) {
                            if (t === '1') y1 = yVal;
                            if (t === '8') y8 = yVal;
                        }
                    }
                }
                if (y1 !== null && y8 !== null && y1 < y8) return true;
            }
        } catch (e) {}
        return false;
    }

    function getMyColor(board) {
        if (!board) return 'w';
        try {
            const game = getBoardGame(board);
            if (game) {
                if (typeof game.getPlayingAs === 'function') {
                    const p = game.getPlayingAs();
                    if (p === 1 || p === 'w' || p === 'white') return 'w';
                    if (p === 2 || p === 'b' || p === 'black') return 'b';
                }
                if (typeof game.getOptions === 'function') {
                    const gOpts = game.getOptions();
                    if (gOpts) {
                        const p = gOpts.playingAs;
                        if (p === 1 || p === 'w' || p === 'white') return 'w';
                        if (p === 2 || p === 'b' || p === 'black') return 'b';
                    }
                }
            }
        } catch (e) {}
        return isBoardFlipped(board) ? 'b' : 'w';
    }

    function readBoardPlacementFromDom(board) {
        const pieceEls = queryBoardPieces(board);
        if (!pieceEls || pieceEls.length < 2) return null;

        const grid = Array.from({ length: 8 }, () => ['', '', '', '', '', '', '', '']);
        let hasWK = false;
        let hasBK = false;

        for (let i = 0; i < pieceEls.length; i++) {
            const cls = (pieceEls[i].getAttribute && pieceEls[i].getAttribute('class')) ||
                (typeof pieceEls[i].className === 'string' ? pieceEls[i].className : '');
            if (!cls) continue;
            const pMatch = cls.match(/(?:^|\s)([wb])([pnbrqk])(?:\s|$)/i);
            const sMatch = cls.match(/(?:^|\s)square-([1-8])([1-8])(?:\s|$)/);
            if (!pMatch || !sMatch) continue;
            const col = parseInt(sMatch[1], 10) - 1;
            const rank = parseInt(sMatch[2], 10);
            const row = 8 - rank;
            const ch = pMatch[1].toLowerCase() === 'w' ? pMatch[2].toUpperCase() : pMatch[2].toLowerCase();
            grid[row][col] = ch;
            if (ch === 'K') hasWK = true;
            if (ch === 'k') hasBK = true;
        }
        if (!hasWK || !hasBK) return null;

        const placement = serializeState({ board: grid, turn: 'w', castling: '-', ep: '-', halfMove: 0, fullMove: 1 }).split(' ')[0];
        return { grid, placement };
    }

    function readMaxMoveListPly() {
        const doc = getHostDocument();
        if (!doc || !doc.querySelectorAll) return 0;
        const plies = doc.querySelectorAll('[data-ply], .main-line-ply');
        if (!plies || plies.length === 0) return 0;
        let maxPly = 0;
        for (let i = 0; i < plies.length; i++) {
            const raw = plies[i].getAttribute && plies[i].getAttribute('data-ply');
            const n = raw ? parseInt(raw, 10) : NaN;
            if (Number.isFinite(n) && n > maxPly) maxPly = n;
        }
        return maxPly > 0 ? maxPly : plies.length;
    }

    function extractFenFromDom(board, game, commit = false, preRead = null) {
        const snap = preRead || readBoardPlacementFromDom(board);
        if (!snap) return null;
        const { grid, placement } = snap;
        const startPlacement = START_FEN.split(' ')[0];
        const maxPly = readMaxMoveListPly();

        // Infer turn: game API -> unchanged board keeps turn -> DOM diff -> highlight -> move list
        let turn = '';
        try {
            if (game && typeof game.getTurn === 'function') {
                const t = game.getTurn();
                if (t === 1 || t === 'w') turn = 'w';
                else if (t === 2 || t === 'b') turn = 'b';
            }
        } catch (e) {}

        if (!turn && lastDomBoardKey && lastDomBoardKey === placement) {
            turn = lastDomTurn;
        }

        if (!turn && lastDomBoardKey && lastDomBoardKey !== placement) {
            const prevState = parseFen(`${lastDomBoardKey} ${lastDomTurn} - - 0 1`);
            if (prevState) {
                let wChanged = 0;
                let bChanged = 0;
                for (let r = 0; r < 8; r++) {
                    for (let c = 0; c < 8; c++) {
                        const a = prevState.board[r][c];
                        const cur = grid[r][c];
                        if (a !== cur) {
                            if (cur && pieceColor(cur) === 'w') wChanged++;
                            if (cur && pieceColor(cur) === 'b') bChanged++;
                        }
                    }
                }
                if (wChanged > 0 && bChanged === 0) turn = 'b';
                else if (bChanged > 0 && wChanged === 0) turn = 'w';
            }
        }

        if (!turn) {
            const root = board.shadowRoot || board;
            if (root && root.querySelectorAll) {
                const highlights = root.querySelectorAll('.highlight');
                for (let i = highlights.length - 1; i >= 0; i--) {
                    const cls = (highlights[i].getAttribute && highlights[i].getAttribute('class')) ||
                        (typeof highlights[i].className === 'string' ? highlights[i].className : '');
                    const hm = cls.match(/(?:^|\s)square-([1-8])([1-8])(?:\s|$)/);
                    if (!hm) continue;
                    const p = grid[8 - parseInt(hm[2], 10)][parseInt(hm[1], 10) - 1];
                    if (p) {
                        turn = pieceColor(p) === 'w' ? 'b' : 'w';
                        break;
                    }
                }
            }
        }

        if (!turn && maxPly > 0) {
            turn = maxPly % 2 === 0 ? 'w' : 'b';
        }

        if (!turn) {
            turn = placement === startPlacement ? 'w' : lastDomTurn;
        }

        // The side NOT to move can never legally be in check; self-correct turn before feeding Stockfish
        const oppTurn = turn === 'w' ? 'b' : 'w';
        if (isKingInCheck(grid, oppTurn) && !isKingInCheck(grid, turn)) {
            turn = oppTurn;
        }

        let nextFullMove = lastDomFullMove;
        if (placement === startPlacement) {
            nextFullMove = 1;
        } else if (maxPly > 0) {
            nextFullMove = Math.floor(maxPly / 2) + 1;
        } else if (placement !== lastDomBoardKey && lastDomTurn === 'b' && turn === 'w') {
            nextFullMove = lastDomFullMove + 1;
        }

        if (commit && (placement !== lastDomBoardKey || turn !== lastDomTurn)) {
            lastDomFullMove = nextFullMove;
            lastDomBoardKey = placement;
            lastDomTurn = turn;
        }

        let castling = '';
        if (grid[7][4] === 'K') {
            if (grid[7][7] === 'R') castling += 'K';
            if (grid[7][0] === 'R') castling += 'Q';
        }
        if (grid[0][4] === 'k') {
            if (grid[0][7] === 'r') castling += 'k';
            if (grid[0][0] === 'r') castling += 'q';
        }
        if (!castling) castling = '-';

        return `${placement} ${turn} ${castling} - 0 ${nextFullMove}`;
    }

    function getBoardFen(board, commit = false) {
        if (!board) return null;
        const game = getBoardGame(board);
        let attrOrPropFen = '';
        try {
            if (game) {
                if (typeof game.getFEN === 'function') {
                    const f = game.getFEN();
                    if (f && typeof f === 'string') return f;
                }
                if (typeof game.getFen === 'function') {
                    const f = game.getFen();
                    if (f && typeof f === 'string') return f;
                }
            }
            if (typeof board.getAttribute === 'function') {
                const attrFen = board.getAttribute('fen');
                if (attrFen && attrFen.includes('/')) attrOrPropFen = attrFen;
            }
            if (!attrOrPropFen) {
                const raw = board.wrappedJSObject || board;
                if (raw && typeof raw.fen === 'string' && raw.fen.includes('/')) attrOrPropFen = raw.fen;
            }
        } catch (e) {}

        const domSnap = readBoardPlacementFromDom(board);
        if (attrOrPropFen) {
            const attrPlacement = attrOrPropFen.trim().split(/\s+/)[0];
            // Ignore static initial fen attributes once live DOM pieces have moved away from them
            if (!domSnap || domSnap.placement === attrPlacement) return attrOrPropFen;
        }

        return extractFenFromDom(board, game, commit, domSnap);
    }

    function checkIsGameOver(board, fen) {
        try {
            const game = getBoardGame(board);
            if (game && typeof game.isGameOver === 'function' && game.isGameOver()) {
                return true;
            }
        } catch (e) {}
        const pos = getCachedPosition(fen);
        return !!(pos && pos.legalMoves.length === 0);
    }

    // --- 6. HUMAN MOVE NATURALNESS PREDICTION ENGINE ---
    function countNonPawnMaterial(board) {
        let total = 0;
        for (let r = 0; r < 8; r++) {
            for (let c = 0; c < 8; c++) {
                const p = board[r][c];
                if (!p) continue;
                const u = p.toUpperCase();
                if (u !== 'P' && u !== 'K') total += PIECE_VALUES[u] || 0;
            }
        }
        return total;
    }

    function countUndevelopedMinors(board, color) {
        const homeRow = color === 'w' ? 7 : 0;
        const nChar = color === 'w' ? 'N' : 'n';
        const bChar = color === 'w' ? 'B' : 'b';
        let count = 0;
        if (board[homeRow][1] === nChar) count++;
        if (board[homeRow][6] === nChar) count++;
        if (board[homeRow][2] === bChar) count++;
        if (board[homeRow][5] === bChar) count++;
        return count;
    }

    function hasFriendlyPawnOnFile(board, fileCol, color) {
        const pChar = color === 'w' ? 'P' : 'p';
        for (let r = 0; r < 8; r++) {
            if (board[r][fileCol] === pChar) return true;
        }
        return false;
    }

    function isPassedPawn(board, r, c, color) {
        const oppPawn = color === 'w' ? 'p' : 'P';
        const step = color === 'w' ? -1 : 1;
        for (let nr = r + step; nr >= 0 && nr < 8; nr += step) {
            for (let dc = -1; dc <= 1; dc++) {
                const nc = c + dc;
                if (nc >= 0 && nc < 8 && board[nr][nc] === oppPawn) return false;
            }
        }
        return true;
    }

    function scoreHumanCandidate(fen, pvItem, context) {
        const pos = getCachedPosition(fen);
        if (!pos) return { bonus: 0, reason: 'Natural' };
        const move = pos.legalByUci.get(pvItem.uci);
        if (!move) return { bonus: 0, reason: 'Natural' };

        const { state } = pos;
        const b = state.board;
        const { fr, fc, tr, tc, promo, nextState } = move;
        const piece = b[fr][fc];
        const upper = piece.toUpperCase();
        const color = state.turn;
        const opp = color === 'w' ? 'b' : 'w';
        const homeRow = color === 'w' ? 7 : 0;

        const targetPiece = b[tr][tc];
        const isEnPassant = upper === 'P' && fc !== tc && !targetPiece;
        const isCapture = !!targetPiece || isEnPassant;
        const capturedVal = isEnPassant ? 1 : (targetPiece ? (PIECE_VALUES[targetPiece.toUpperCase()] || 0) : 0);
        const movingVal = PIECE_VALUES[upper] || 1;
        const isCastle = upper === 'K' && Math.abs(tc - fc) === 2;
        const givesCheck = isKingInCheck(nextState.board, opp);
        const toSq = pvItem.uci.slice(2, 4);

        const nonPawnMat = context.nonPawnMat;
        const isOpening = state.fullMove <= 12;
        const isEndgame = nonPawnMat <= 26;
        const myCp = context.myCp || 0;

        let bonus = 0;
        let topTag = 'Natural';
        let topTagWeight = 0;
        const mark = (w, label) => {
            if (w > topTagWeight) {
                topTagWeight = w;
                topTag = label;
            }
        };

        // 1. Recapture reflex (strongest universal human move pattern)
        if (isCapture && context.lastOpponentToSq && toSq === context.lastOpponentToSq) {
            bonus += 42;
            mark(42, 'Recapture');
        }

        // 2. Castling preference
        if (isCastle) {
            const cBonus = tc === 6 ? 34 : 22;
            bonus += cBonus;
            mark(cBonus, 'Castle');
        }

        // 3. Opening naturalness: develop minors, claim center, avoid early Q/flank quirks
        if (isOpening) {
            if ((upper === 'N' || upper === 'B') && fr === homeRow) {
                const toRim = upper === 'N' && (tc === 0 || tc === 7);
                if (!toRim) {
                    bonus += 26;
                    mark(26, 'Develop');
                }
            }
            if (upper === 'P' && tc >= 2 && tc <= 5 && ((color === 'w' && (tr === 4 || tr === 5)) || (color === 'b' && (tr === 3 || tr === 2)))) {
                bonus += 18;
                mark(18, 'Center');
            }
            if (upper === 'Q' && state.fullMove <= 6 && !isCapture && !givesCheck) {
                bonus -= 24;
            }
            if (upper === 'P' && (fc === 0 || fc === 7) && !isCapture && context.undevelopedMinors >= 2) {
                bonus -= 18;
            }
        }

        // 4. Clean captures & winning simplification
        if (isCapture) {
            const oppAttacker = smallestAttackerValue(nextState.board, tr, tc, opp);
            if (oppAttacker === 0 || capturedVal >= movingVal) {
                bonus += 20;
                mark(20, 'Capture');
            }
            if (myCp >= 200 && capturedVal >= 3 && Math.abs(capturedVal - movingVal) <= 1) {
                const simpBonus = capturedVal >= 5 ? 28 : 18;
                bonus += simpBonus;
                mark(simpBonus, 'Simplify');
            }
        }

        // 5. Safe natural checks
        if (givesCheck) {
            const oppAttacker = smallestAttackerValue(nextState.board, tr, tc, opp);
            if (oppAttacker === 0 || oppAttacker >= movingVal) {
                bonus += 16;
                mark(16, 'Check');
            }
        }

        // 6. Positional human patterns (open files, passed pawns, endgame king activity)
        if (upper === 'R' && !hasFriendlyPawnOnFile(b, tc, color)) {
            bonus += 15;
            mark(15, 'Open file');
        }
        if (upper === 'P' && isEndgame) {
            const advRank = color === 'w' ? (7 - tr) : tr;
            if (isPassedPawn(nextState.board, tr, tc, color) || advRank >= 5) {
                bonus += 24;
                mark(24, 'Endgame');
            }
        }
        if (upper === 'K' && isEndgame && !isCastle) {
            const distBefore = Math.abs(fr - 3.5) + Math.abs(fc - 3.5);
            const distAfter = Math.abs(tr - 3.5) + Math.abs(tc - 3.5);
            if (distAfter < distBefore) {
                bonus += 16;
                mark(16, 'Endgame');
            }
        }
        if ((upper === 'N' || upper === 'B' || upper === 'Q') && tr >= 2 && tr <= 5 && tc >= 2 && tc <= 5) {
            bonus += 8;
        }

        // 7. Anti-robot penalties (suppress inhuman prophylaxis / quiet edge retreats)
        if (upper === 'N' && (tc === 0 || tc === 7) && !isCapture && !givesCheck) {
            bonus -= 14;
        }
        if ((upper === 'N' || upper === 'B' || upper === 'Q') && tr === homeRow && fr !== homeRow && !isCapture && !givesCheck) {
            if (!isSquareAttacked(b, fr, fc, opp)) {
                bonus -= 20;
            }
        }
        if (upper === 'K' && !isCastle && !isEndgame && !isKingInCheck(b, color) && !isCapture) {
            bonus -= 22;
        }
        if (promo && promo !== 'q' && !givesCheck) {
            bonus -= 45;
        }

        return { bonus, reason: topTag };
    }

    function selectHumanCandidates(fen, pvList, elo, turnColor, myColor, lastOppSq, seed) {
        if (!pvList || pvList.length === 0) return null;
        const topPv = pvList[0];
        const profile = ELO_PROFILES[elo] || ELO_PROFILES[1500];
        const pos = getCachedPosition(fen);
        const sign = turnColor === myColor ? 1 : -1;
        const topMyCp = topPv.rawCp * sign;

        const context = {
            nonPawnMat: pos ? countNonPawnMaterial(pos.state.board) : 60,
            undevelopedMinors: pos ? countUndevelopedMinors(pos.state.board, turnColor) : 0,
            myCp: topMyCp,
            lastOpponentToSq: lastOppSq || ''
        };

        const posSeedKey = `${toPosKey(fen)}#${seed || 0}`;

        // Mate-in-1 or Mate-in-2 is always spotted by humans immediately
        if (topPv.type === 'mate' && topPv.mateVal > 0 && topPv.mateVal <= 2) {
            const ranked = pvList.map((pv, idx) => ({
                pv,
                reason: idx === 0 ? 'Mate' : 'Alt',
                humanPct: idx === 0 ? 99 : 88
            }));
            return { primary: ranked[0], alt1: ranked[1] || ranked[0], alt2: ranked[2] || ranked[1] || ranked[0] };
        }

        const scored = pvList.map((pv) => {
            const drop = Math.max(0, topPv.rawCp - pv.rawCp);
            const unsafeMate = (pv.type === 'mate' && pv.mateVal < 0 && topPv.rawCp > -400) ||
                (topPv.type === 'mate' && topPv.mateVal > 0 && pv.rawCp < 250);
            const h = scoreHumanCandidate(fen, pv, context);
            // Tiny deterministic tie-breaker so the arrow never flickers across depth updates
            const detJitter = (hashString(`${posSeedKey}:${pv.uci}`) - 0.5) * 8;
            const withinTolerance = !unsafeMate && drop <= profile.maxDrop;
            const composite = withinTolerance
                ? (-drop + h.bonus * profile.humanWeight + detJitter)
                : (-10000 - drop);
            const rawPct = Math.round(99 - Math.min(14, drop / 18) + Math.min(4, Math.max(-6, h.bonus / 12)));
            const humanPct = Math.max(82, Math.min(99, rawPct));
            return { pv, drop, unsafeMate, withinTolerance, composite, bonus: h.bonus, reason: h.reason, humanPct };
        });

        const eligible = scored.filter((s) => s.withinTolerance);
        const pool = eligible.length > 0 ? eligible : [scored[0]];
        pool.sort((a, b) => b.composite - a.composite);
        const primary = pool[0];

        // Deduplicated alternatives: if Human Pick != Engine #1, show Engine #1 in row 2
        const rest = scored.filter((s) => s.pv.uci !== primary.pv.uci && !s.unsafeMate);
        const alt1 = (primary.pv.uci !== topPv.uci)
            ? scored[0]
            : (rest.find((s) => s.drop <= Math.max(150, profile.maxDrop + 70)) || rest[0] || primary);

        const alt2Pool = rest.filter((s) => s.pv.uci !== alt1.pv.uci);
        const alt2 = alt2Pool.find((s) => s.drop <= Math.max(240, profile.maxDrop + 140)) || alt2Pool[0] || alt1;

        return { primary, alt1, alt2 };
    }

    function findOpeningBookCandidate(fen, myColor) {
        if (CONFIG.selectedOpening === 'none') return null;

        const posKey = toPosKey(fen);
        const profile = ELO_PROFILES[CONFIG.elo] || ELO_PROFILES[1500];

        if (CONFIG.selectedOpening === 'auto_human') {
            const raw = HUMAN_POS_INDEX[posKey];
            if (!raw || raw.length === 0) return null;
            const legal = raw.filter((c) => c.color === myColor && c.ply < profile.maxBookPly && isLegalUci(fen, c.uci));
            if (legal.length === 0) return null;

            if (activeMatchBookKey) {
                const sticky = legal.find((c) => c.bookKey === activeMatchBookKey);
                if (sticky) return { ...sticky, book: HUMAN_BOOK[sticky.bookKey], isGambit: false };
            }
            // Deterministic per-game opening variety at move 1
            const idx = Math.floor(hashString(`${posKey}:${matchSeed}`) * legal.length);
            const chosen = legal[idx] || legal[0];
            activeMatchBookKey = chosen.bookKey;
            return { ...chosen, book: HUMAN_BOOK[chosen.bookKey], isGambit: false };
        }

        const rawG = GAMBIT_POS_INDEX[posKey];
        if (!rawG || rawG.length === 0) return null;
        const legalG = rawG.filter((c) => c.color === myColor && isLegalUci(fen, c.uci));
        if (legalG.length === 0) return null;

        if (CONFIG.selectedOpening !== 'auto') {
            const match = legalG.find((c) => c.bookKey === CONFIG.selectedOpening);
            return match ? { ...match, book: GAMBIT_BOOK[match.bookKey], isGambit: true } : null;
        }

        const sound = legalG.filter((c) => c.autoEnabled && c.ply < profile.maxBookPly);
        if (sound.length === 0) return null;
        if (activeMatchBookKey) {
            const sticky = sound.find((c) => c.bookKey === activeMatchBookKey);
            if (sticky) return { ...sticky, book: GAMBIT_BOOK[sticky.bookKey], isGambit: true };
        }
        sound.sort((a, b) => b.soundness - a.soundness);
        activeMatchBookKey = sound[0].bookKey;
        return { ...sound[0], book: GAMBIT_BOOK[sound[0].bookKey], isGambit: true };
    }

    function formatPerspectiveEval(pvItem, turnColor, myColor) {
        if (!pvItem) return { text: '0.0', myCp: 0, winPct: 50 };
        const sign = turnColor === myColor ? 1 : -1;
        const myCp = pvItem.rawCp * sign;

        if (pvItem.type === 'mate') {
            const m = pvItem.mateVal * sign;
            return { text: m > 0 ? `+M${m}` : `-M${Math.abs(m)}`, myCp, winPct: m > 0 ? 100 : 0 };
        }
        const pawns = myCp / 100;
        const text = myCp >= 0 ? `+${pawns.toFixed(1)}` : pawns.toFixed(1);
        const winPct = Math.min(99, Math.max(1, Math.round(50 + 50 * (2 / (1 + Math.exp(-0.00368208 * myCp)) - 1))));
        return { text, myCp, winPct };
    }

    function evaluateAndApplyAnalysis(isFinal) {
        const fen = currentAnalysis.fen;
        if (!fen) return;

        const turnColor = currentAnalysis.turnColor;
        const myColor = currentAnalysis.myColor;
        const cand = currentAnalysis.bookCandidate;

        const pvList = [];
        for (let r = 1; r <= CONFIG.multiPV; r++) {
            if (pvData[r] && pvData[r].depth >= Math.max(1, highestPvDepth - 1)) {
                pvList.push({ rank: r, ...pvData[r] });
            }
        }
        if (pvList.length === 0 && pvData[1]) {
            pvList.push({ rank: 1, ...pvData[1] });
        }

        const topPv = pvList[0] || null;
        const topFmt = formatPerspectiveEval(topPv, turnColor, myColor);

        // Verify book/gambit move against Stockfish so we never miss a tactical blunder by opponent
        let useBook = false;
        let bookNote = '';
        if (cand && turnColor === myColor) {
            const isManualGambit = CONFIG.selectedOpening !== 'auto_human' && CONFIG.selectedOpening !== 'auto';
            if (isManualGambit) {
                useBook = true;
            } else if (!topPv) {
                useBook = true;
            } else if (topFmt.myCp >= 180) {
                useBook = false;
                bookNote = 'Winning tactic found';
            } else {
                const pvMatch = pvList.find((p) => p.uci === cand.uci);
                if (pvMatch) {
                    const drop = topPv.rawCp - pvMatch.rawCp;
                    useBook = drop <= (cand.isGambit ? 120 : 55);
                    if (!useBook) bookNote = 'Sharper reply available';
                } else if (topPv.depth >= 5 && pvList.length >= 3) {
                    const lastPv = pvList[pvList.length - 1];
                    useBook = (topPv.rawCp - lastPv.rawCp <= 120) && topFmt.myCp > -100;
                    if (!useBook) bookNote = 'Out of book';
                } else {
                    useBook = true;
                }
            }
        }

        currentAnalysis.isBookMove = useBook;
        currentAnalysis.isGambitBook = useBook && !!(cand && cand.isGambit);

        if (useBook && cand) {
            const pvMatch = pvList.find((p) => p.uci === cand.uci);
            const refPv = pvMatch || topPv;
            const gFmt = refPv ? formatPerspectiveEval(refPv, turnColor, myColor) : { text: 'BOOK', myCp: 20, winPct: 52 };

            currentAnalysis.good = {
                uci: cand.uci,
                eval: refPv ? gFmt.text : 'BOOK',
                myCp: gFmt.myCp,
                winPct: gFmt.winPct,
                tag: cand.isGambit ? 'GAMBIT' : 'BOOK',
                humanPct: 99,
                reason: cand.book.name
            };
            currentAnalysis.statusText = `${cand.book.name}`;

            const alts = pvList.filter((p) => p.uci !== cand.uci);
            const m2 = alts[0] || topPv;
            const m3 = alts[1] || m2;
            if (m2) {
                const f2 = formatPerspectiveEval(m2, turnColor, myColor);
                currentAnalysis.medium = { uci: m2.uci, eval: f2.text, myCp: f2.myCp, winPct: f2.winPct, tag: 'ENGINE', humanPct: 94, reason: '' };
            } else {
                currentAnalysis.medium = { ...currentAnalysis.good, tag: 'ALT' };
            }
            if (m3) {
                const f3 = formatPerspectiveEval(m3, turnColor, myColor);
                currentAnalysis.weak = { uci: m3.uci, eval: f3.text, myCp: f3.myCp, winPct: f3.winPct, tag: 'SAFE', humanPct: 88, reason: '' };
            } else {
                currentAnalysis.weak = { ...currentAnalysis.medium, tag: 'SAFE' };
            }
        } else if (topPv) {
            const picked = selectHumanCandidates(fen, pvList, CONFIG.elo, turnColor, myColor, lastOpponentToSq, matchSeed);
            if (picked) {
                const f1 = formatPerspectiveEval(picked.primary.pv, turnColor, myColor);
                const f2 = formatPerspectiveEval(picked.alt1.pv, turnColor, myColor);
                const f3 = formatPerspectiveEval(picked.alt2.pv, turnColor, myColor);

                currentAnalysis.good = {
                    uci: picked.primary.pv.uci,
                    eval: f1.text,
                    myCp: f1.myCp,
                    winPct: f1.winPct,
                    tag: `HUMAN ${picked.primary.humanPct}%`,
                    humanPct: picked.primary.humanPct,
                    reason: picked.primary.reason
                };
                currentAnalysis.medium = {
                    uci: picked.alt1.pv.uci,
                    eval: f2.text,
                    myCp: f2.myCp,
                    winPct: f2.winPct,
                    tag: picked.alt1.pv.uci === topPv.uci && picked.primary.pv.uci !== topPv.uci ? 'ENGINE' : 'ALT',
                    humanPct: picked.alt1.humanPct,
                    reason: picked.alt1.reason
                };
                currentAnalysis.weak = {
                    uci: picked.alt2.pv.uci,
                    eval: f3.text,
                    myCp: f3.myCp,
                    winPct: f3.winPct,
                    tag: 'SAFE',
                    humanPct: picked.alt2.humanPct,
                    reason: picked.alt2.reason
                };

                const depthLabel = highestPvDepth > 0 ? `D${highestPvDepth}` : '';
                if (bookNote) {
                    currentAnalysis.statusText = `${bookNote} · ${depthLabel}`;
                } else if (turnColor === myColor) {
                    currentAnalysis.statusText = `${picked.primary.reason} · ${CONFIG.elo} ELO ${depthLabel}`.trim();
                } else {
                    currentAnalysis.statusText = `Opponent turn · ${depthLabel}`.trim();
                }
            }
        } else if (isFinal) {
            currentAnalysis.statusText = 'Analyzing...';
        }

        scheduleRender(isFinal);
    }

    // --- 7. ASYNC INDEXEDDB + OFFLINE BUNDLE + CDN STOCKFISH LOADER ---
    function isValidStockfishSource(src) {
        return typeof src === 'string' && src.length > 100000 && src.includes('uci_command');
    }

    function openEngineDb() {
        return new Promise((resolve) => {
            let settled = false;
            const done = (val) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                resolve(val);
            };
            const timer = setTimeout(() => done(null), 1500);
            try {
                if (typeof indexedDB === 'undefined') return done(null);
                const req = indexedDB.open('chess_helper_cache_v2', 1);
                req.onupgradeneeded = () => {
                    const db = req.result;
                    if (!db.objectStoreNames.contains('assets')) {
                        db.createObjectStore('assets');
                    }
                };
                req.onsuccess = () => done(req.result);
                req.onerror = () => done(null);
                req.onblocked = () => done(null);
            } catch (e) {
                done(null);
            }
        });
    }

    async function readCachedEngine() {
        const db = await openEngineDb();
        if (!db) return '';
        return new Promise((resolve) => {
            try {
                const tx = db.transaction('assets', 'readonly');
                const req = tx.objectStore('assets').get('sf_10_0_2');
                req.onsuccess = () => {
                    db.close();
                    resolve(isValidStockfishSource(req.result) ? req.result : '');
                };
                req.onerror = () => { db.close(); resolve(''); };
            } catch (e) {
                try { db.close(); } catch (_) {}
                resolve('');
            }
        });
    }

    async function writeCachedEngine(src) {
        if (!isValidStockfishSource(src)) return;
        const db = await openEngineDb();
        if (!db) return;
        return new Promise((resolve) => {
            try {
                const tx = db.transaction('assets', 'readwrite');
                tx.objectStore('assets').put(src, 'sf_10_0_2');
                tx.oncomplete = () => { db.close(); resolve(); };
                tx.onerror = () => { db.close(); resolve(); };
            } catch (e) {
                try { db.close(); } catch (_) {}
                resolve();
            }
        });
    }

    function requestBundledStockfish() {
        return new Promise((resolve) => {
            const bridge = window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.cordova_iab;
            if (!bridge || typeof bridge.postMessage !== 'function') {
                resolve('');
                return;
            }
            let settled = false;
            const timer = setTimeout(() => {
                if (!settled) {
                    settled = true;
                    delete window.__receiveStockfishSource;
                    resolve('');
                }
            }, 4500);
            window.__receiveStockfishSource = function (src) {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                delete window.__receiveStockfishSource;
                resolve(isValidStockfishSource(src) ? src : '');
            };
            try {
                bridge.postMessage(JSON.stringify({ type: 'REQUEST_STOCKFISH' }));
            } catch (e) {
                clearTimeout(timer);
                delete window.__receiveStockfishSource;
                resolve('');
            }
        });
    }

    function setEngineStatus(state) {
        engineState = state;
        if (!ui || !ui.dot) return;
        ui.dot.classList.remove('ready', 'thinking', 'error');
        if (state === 'ready' || state === 'thinking' || state === 'error') {
            ui.dot.classList.add(state);
        }
    }

    function revokeWorkerBlob() {
        clearTimeout(blobRevokeTimer);
        blobRevokeTimer = null;
        if (workerBlobUrl) {
            try { URL.revokeObjectURL(workerBlobUrl); } catch (e) {}
            workerBlobUrl = null;
        }
    }

    function terminateStockfish() {
        clearTimeout(searchWatchdogTimer);
        searchWatchdogTimer = null;
        clearTimeout(engineRecoveryTimer);
        engineRecoveryTimer = null;
        if (stockfish) {
            try { stockfish.onmessage = null; } catch (e) {}
            try { stockfish.onerror = null; } catch (e) {}
            try { stockfish.terminate(); } catch (e) {}
            stockfish = null;
        }
        revokeWorkerBlob();
        engineReady = false;
        engineSearching = false;
        stopSent = false;
        pendingSearch = null;
        pendingNewGame = false;
        pendingMultiPv = null;
        activeSearchFen = '';
        ignoringOutput = false;
    }

    function handleEngineFailure() {
        if (destroyed) return;
        terminateStockfish();
        setEngineStatus('error');
        if (!opts.testMode && engineRetryCount < 3) {
            engineRetryCount++;
            engineRecoveryTimer = setTimeout(() => {
                engineRecoveryTimer = null;
                if (!destroyed && !stockfish) initStockfish();
            }, 1200 * engineRetryCount);
        }
    }

    function requestEngineStop() {
        pendingSearch = null;
        ignoringOutput = true;
        if (!stockfish || !engineSearching || stopSent) return;
        stopSent = true;
        try { stockfish.postMessage('stop'); } catch (e) { handleEngineFailure(); return; }
        clearTimeout(searchWatchdogTimer);
        searchWatchdogTimer = setTimeout(() => {
            if (stockfish && engineSearching) handleEngineFailure();
        }, 2500);
    }

    function isLegalSearchFen(fen) {
        const pos = getCachedPosition(fen);
        if (!pos || pos.legalMoves.length === 0) return false;
        const opp = pos.state.turn === 'w' ? 'b' : 'w';
        return !isKingInCheck(pos.state.board, opp);
    }

    function launchPendingSearch() {
        if (!stockfish || !engineReady || engineSearching || !pendingSearch || document.hidden) return;
        const req = pendingSearch;
        pendingSearch = null;

        if (!isLegalSearchFen(req.fen)) {
            setEngineStatus('ready');
            return;
        }

        try {
            if (pendingNewGame) {
                pendingNewGame = false;
                stockfish.postMessage('ucinewgame');
            }
            if (pendingMultiPv !== null) {
                const mpv = pendingMultiPv;
                pendingMultiPv = null;
                stockfish.postMessage(`setoption name MultiPV value ${mpv}`);
            }

            activeSearchFen = req.fen;
            ignoringOutput = false;
            engineSearching = true;
            stopSent = false;
            setEngineStatus('thinking');
            stockfish.postMessage(`position fen ${req.fen}`);
            stockfish.postMessage(`go depth ${req.depth} movetime ${req.movetime}`);
        } catch (e) {
            handleEngineFailure();
            return;
        }

        clearTimeout(searchWatchdogTimer);
        searchWatchdogTimer = setTimeout(() => {
            if (!stockfish || !engineSearching) return;
            if (!stopSent) {
                stopSent = true;
                try { stockfish.postMessage('stop'); } catch (e) { handleEngineFailure(); return; }
                searchWatchdogTimer = setTimeout(() => {
                    if (stockfish && engineSearching) handleEngineFailure();
                }, 2200);
            } else {
                handleEngineFailure();
            }
        }, req.movetime + 1200);
    }

    function attachStockfishWorker(worker) {
        terminateStockfish();
        stockfish = worker;
        setEngineStatus('loading');

        stockfish.onerror = () => {
            handleEngineFailure();
        };

        stockfish.onmessage = function (event) {
            const line = event && event.data;
            if (!line || typeof line !== 'string') return;

            if (line === 'uciok') {
                revokeWorkerBlob();
                return;
            }

            if (line === 'readyok') {
                revokeWorkerBlob();
                clearTimeout(searchWatchdogTimer);
                searchWatchdogTimer = null;
                engineReady = true;
                engineRetryCount = 0;
                if (!engineSearching && pendingSearch && !document.hidden) {
                    launchPendingSearch();
                } else if (!engineSearching) {
                    setEngineStatus('ready');
                }
                return;
            }

            // stockfish.js 10.0.2 runs iterative deepening via emscripten_async_call; wait for bestmove
            // (or depth-0 terminal info) before starting the next search so two chains never overlap.
            if (line.startsWith('bestmove') || line.startsWith('info depth 0 score')) {
                clearTimeout(searchWatchdogTimer);
                searchWatchdogTimer = null;
                const wasCurrent = !ignoringOutput && activeSearchFen === currentAnalysis.fen;
                engineSearching = false;
                stopSent = false;

                if (wasCurrent && line.startsWith('bestmove')) {
                    const bmMatch = line.match(/^bestmove ([a-h][1-8][a-h][1-8][qrbn]?)/);
                    if (bmMatch && !pvData[1] && isLegalUci(activeSearchFen, bmMatch[1])) {
                        pvData[1] = { depth: 1, uci: bmMatch[1], type: 'cp', mateVal: 0, rawCp: 0 };
                        highestPvDepth = Math.max(highestPvDepth, 1);
                    }
                    evaluateAndApplyAnalysis(true);
                    if (CONFIG.autoMove) triggerAutoMoveIfMyTurn();
                }

                if (pendingSearch && engineReady && !document.hidden) {
                    launchPendingSearch();
                } else {
                    setEngineStatus('ready');
                }
                return;
            }

            if (ignoringOutput || !engineSearching || activeSearchFen !== currentAnalysis.fen) return;

            if (line.startsWith('info depth') && line.includes(' pv ')) {
                const depthMatch = line.match(/info depth (\d+)/);
                const multipvMatch = line.match(/multipv (\d+)/);
                const scoreMatch = line.match(/score (cp|mate) (-?\d+)/);
                const pvMatch = line.match(/ pv ([a-h][1-8][a-h][1-8][qrbn]?)/);

                if (depthMatch && scoreMatch && pvMatch) {
                    const d = parseInt(depthMatch[1], 10);
                    const rank = multipvMatch ? parseInt(multipvMatch[1], 10) : 1;
                    const type = scoreMatch[1];
                    const val = parseInt(scoreMatch[2], 10);
                    const uciMove = pvMatch[1];

                    if (!isLegalUci(activeSearchFen, uciMove)) return;
                    if (d > highestPvDepth) highestPvDepth = d;

                    const mateCp = type === 'mate'
                        ? (val > 0 ? 1500 - Math.max(0, val) * 60 : -1500 + Math.max(0, -val) * 60)
                        : val;

                    pvData[rank] = {
                        depth: d,
                        uci: uciMove,
                        type,
                        mateVal: type === 'mate' ? val : 0,
                        rawCp: type === 'mate' ? Math.max(-1500, Math.min(1500, mateCp)) : val
                    };

                    // Progressive live updates so arrows appear in <150ms (never waiting for full depth!)
                    const now = performance.now();
                    const hasPrimary = !!pvData[1];
                    if (hasPrimary && d >= 3 && (now - lastProgressiveEvalMs >= 150 || d === 3 || d === 6)) {
                        lastProgressiveEvalMs = now;
                        evaluateAndApplyAnalysis(false);
                        if (CONFIG.autoMove && d >= Math.min(6, CONFIG.depth)) {
                            triggerAutoMoveIfMyTurn();
                        }
                    }
                }
            }
        };

        // Do NOT send Threads or Hash to stockfish.js 10.0.2: both are fixed (1 / 16MB),
        // and setoption Threads destroys MainThread while scheduling async search on the freed pointer.
        stockfish.postMessage('uci');
        stockfish.postMessage('setoption name Contempt value 0');
        stockfish.postMessage('setoption name Skill Level value 20');
        stockfish.postMessage(`setoption name MultiPV value ${CONFIG.multiPV}`);
        stockfish.postMessage('isready');

        clearTimeout(searchWatchdogTimer);
        searchWatchdogTimer = setTimeout(() => {
            if (stockfish && !engineReady) handleEngineFailure();
        }, 8000);
    }

    async function initStockfish() {
        if (destroyed || opts.testMode || engineInitInFlight) return;
        engineInitInFlight = true;
        setEngineStatus('loading');

        try {
            let scriptText = await readCachedEngine();

            // 1. Prefer offline APK bundled stockfish.js (immune to CSP & works offline)
            if (!isValidStockfishSource(scriptText)) {
                scriptText = await requestBundledStockfish();
                if (isValidStockfishSource(scriptText)) {
                    writeCachedEngine(scriptText);
                }
            }

            // 2. Fallback to CDN fetch / GM_xmlhttpRequest (for Tampermonkey / browser)
            if (!isValidStockfishSource(scriptText)) {
                const urls = [
                    'https://cdnjs.cloudflare.com/ajax/libs/stockfish.js/10.0.2/stockfish.js',
                    'https://cdn.jsdelivr.net/npm/stockfish.js@10.0.2/stockfish.js'
                ];
                for (let i = 0; i < urls.length; i++) {
                    try {
                        const res = await fetch(urls[i]);
                        if (res && res.ok) {
                            const txt = await res.text();
                            if (isValidStockfishSource(txt)) {
                                scriptText = txt;
                                break;
                            }
                        }
                    } catch (e) {}

                    if (!isValidStockfishSource(scriptText) && typeof GM_xmlhttpRequest === 'function') {
                        try {
                            const txt = await new Promise((resolve) => {
                                GM_xmlhttpRequest({
                                    method: 'GET',
                                    url: urls[i],
                                    onload: (r) => resolve(r && r.status === 200 ? r.responseText : ''),
                                    onerror: () => resolve('')
                                });
                            });
                            if (isValidStockfishSource(txt)) {
                                scriptText = txt;
                                break;
                            }
                        } catch (e) {}
                    }
                }
                if (isValidStockfishSource(scriptText)) {
                    writeCachedEngine(scriptText);
                }
            }

            if (destroyed) return;
            if (!isValidStockfishSource(scriptText)) {
                handleEngineFailure();
                return;
            }

            terminateStockfish();
            const blob = new Blob([scriptText], { type: 'application/javascript' });
            scriptText = ''; // Release 1.58 MB string immediately for GC
            const blobUrl = URL.createObjectURL(blob);
            let worker;
            try {
                worker = new Worker(blobUrl);
            } catch (workerErr) {
                try { URL.revokeObjectURL(blobUrl); } catch (_) {}
                throw workerErr;
            }
            attachStockfishWorker(worker);
            workerBlobUrl = blobUrl;
            // Revoke Blob URL once Worker has fetched it (avoids 1.58 MB pinned leak)
            blobRevokeTimer = setTimeout(revokeWorkerBlob, 15000);

            if (lastFen) analyzeCurrentBoard(true);
        } catch (err) {
            handleEngineFailure();
            console.error('Stockfish init failed:', err);
        } finally {
            engineInitInFlight = false;
        }
    }

    function startStockfishSearch(fen, isMyTurn) {
        if (destroyed || document.hidden || !isLegalSearchFen(fen)) return;
        const profile = ELO_PROFILES[CONFIG.elo] || ELO_PROFILES[1500];
        const depth = isMyTurn ? CONFIG.depth : Math.min(6, CONFIG.depth);
        const movetime = isMyTurn ? profile.movetime : 260;

        pendingSearch = { fen, depth, movetime };
        ignoringOutput = true;

        if (!stockfish) {
            if (!engineInitInFlight && engineState === 'error' && engineRetryCount < 3) {
                initStockfish();
            }
            return;
        }

        if (!engineReady) {
            setEngineStatus('loading');
            return;
        }

        if (engineSearching) {
            setEngineStatus('thinking');
            if (!stopSent) {
                stopSent = true;
                try { stockfish.postMessage('stop'); } catch (e) { handleEngineFailure(); return; }
                clearTimeout(searchWatchdogTimer);
                searchWatchdogTimer = setTimeout(() => {
                    if (stockfish && engineSearching) handleEngineFailure();
                }, 2500);
            }
            return;
        }

        launchPendingSearch();
    }

    // --- 8. CLEAN, SIMPLE, FLAT HUD (ZERO NEON) ---
    function teardownHudListeners() {
        for (let i = 0; i < hudCleanupFns.length; i++) {
            try { hudCleanupFns[i](); } catch (e) {}
        }
        hudCleanupFns = [];
    }

    function injectStylesAndHUD() {
        if (destroyed || !document.head || !document.body) return;

        if (!document.getElementById('chess-helper-style')) {
            const style = document.createElement('style');
            style.id = 'chess-helper-style';
            style.textContent = `
                #chess-hud-panel {
                    position: fixed;
                    bottom: 14px;
                    left: 14px;
                    width: 266px;
                    max-width: calc(100vw - 24px);
                    box-sizing: border-box;
                    background: #16181d;
                    border: 1px solid #2e333e;
                    box-shadow: 0 6px 20px rgba(0, 0, 0, 0.45);
                    border-radius: 10px;
                    padding: 8px 10px;
                    font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
                    color: #f1f5f9;
                    z-index: 2147483647;
                    user-select: none;
                    touch-action: none;
                    transform: translate3d(0, 0, 0);
                }
                #chess-hud-panel.minimized {
                    width: auto;
                    padding: 6px 10px;
                    border-radius: 999px;
                }
                #chess-hud-panel.minimized #ch-body { display: none !important; }
                #chess-hud-panel.minimized .ch-header {
                    border-bottom: none;
                    padding-bottom: 0;
                    margin-bottom: 0;
                    gap: 8px;
                }
                .ch-mini-preview {
                    display: none;
                    font-size: 12px;
                    font-weight: 700;
                    color: #22c55e;
                    white-space: nowrap;
                }
                #chess-hud-panel.minimized .ch-mini-preview { display: inline-block; }
                .ch-header {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    border-bottom: 1px solid #262b35;
                    padding-bottom: 6px;
                    margin-bottom: 7px;
                    font-size: 12px;
                    cursor: move;
                }
                .ch-brand {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    font-weight: 700;
                    color: #f8fafc;
                }
                .ch-dot {
                    width: 7px;
                    height: 7px;
                    border-radius: 50%;
                    background: #f59e0b;
                    flex-shrink: 0;
                }
                .ch-dot.ready { background: #22c55e; }
                .ch-dot.thinking { background: #3b82f6; }
                .ch-dot.error { background: #ef4444; }
                .ch-side {
                    font-size: 10px;
                    font-weight: 700;
                    padding: 1px 5px;
                    border-radius: 4px;
                    background: #e2e8f0;
                    color: #0f172a;
                }
                .ch-side.black {
                    background: #2b303b;
                    color: #e2e8f0;
                    border: 1px solid #404756;
                }
                .ch-actions {
                    display: flex;
                    align-items: center;
                    gap: 5px;
                }
                .ch-eval {
                    font-size: 11px;
                    font-weight: 700;
                    font-variant-numeric: tabular-nums;
                    padding: 2px 6px;
                    border-radius: 5px;
                    background: #232730;
                    color: #e2e8f0;
                }
                .ch-eval.winning { background: rgba(34, 197, 94, 0.16); color: #4ade80; }
                .ch-eval.losing { background: rgba(239, 68, 68, 0.16); color: #f87171; }
                .ch-icon-btn {
                    width: 22px;
                    height: 22px;
                    border: 1px solid #323846;
                    background: #22262f;
                    color: #cbd5e1;
                    border-radius: 5px;
                    font-size: 12px;
                    font-weight: 700;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    padding: 0;
                    line-height: 1;
                }
                .ch-icon-btn.active {
                    background: #2d3442;
                    color: #f8fafc;
                    border-color: #4b5563;
                }
                .ch-pwr { margin-bottom: 7px; font-size: 10px; }
                .ch-pwr-top {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    margin-bottom: 4px;
                    color: #94a3b8;
                    font-weight: 600;
                    font-variant-numeric: tabular-nums;
                }
                .ch-turn {
                    font-size: 10px;
                    font-weight: 700;
                    padding: 1px 6px;
                    border-radius: 4px;
                    background: #232730;
                    color: #94a3b8;
                }
                .ch-turn.my-turn {
                    background: rgba(34, 197, 94, 0.16);
                    color: #4ade80;
                }
                .ch-bar-bg {
                    position: relative;
                    height: 5px;
                    background: #2d323d;
                    border-radius: 3px;
                    overflow: hidden;
                }
                .ch-bar-fill {
                    height: 100%;
                    background: #22c55e;
                    transition: width 0.18s ease-out;
                }
                .ch-status-line {
                    font-size: 10px;
                    color: #94a3b8;
                    margin-bottom: 6px;
                    white-space: nowrap;
                    overflow: hidden;
                    text-overflow: ellipsis;
                }
                .ch-row {
                    display: flex;
                    align-items: center;
                    gap: 6px;
                    padding: 5px 6px;
                    margin-bottom: 4px;
                    background: #1e2128;
                    border: 1px solid #292e38;
                    border-left: 3px solid #475569;
                    border-radius: 6px;
                    cursor: pointer;
                    font-size: 12px;
                }
                .ch-row.tier-1 { border-left-color: #22c55e; }
                .ch-row.tier-2 { border-left-color: #3b82f6; }
                .ch-row.tier-3 { border-left-color: #64748b; }
                .ch-row.selected {
                    background: #242a34;
                    border-color: #3f4858;
                }
                .ch-row.gambit-row { border-left-color: #f59e0b; }
                .ch-rank {
                    width: 16px;
                    height: 16px;
                    border-radius: 4px;
                    font-size: 10px;
                    font-weight: 700;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    background: #2c313d;
                    color: #e2e8f0;
                    flex-shrink: 0;
                }
                .ch-row.tier-1 .ch-rank { background: #22c55e; color: #052e16; }
                .ch-row.gambit-row .ch-rank { background: #f59e0b; color: #1c1917; }
                .ch-move-main {
                    flex: 1;
                    min-width: 0;
                    display: flex;
                    align-items: baseline;
                    gap: 5px;
                }
                .ch-san {
                    font-weight: 700;
                    color: #f8fafc;
                    white-space: nowrap;
                }
                .ch-coords {
                    font-size: 10px;
                    color: #64748b;
                    white-space: nowrap;
                }
                .ch-tag {
                    font-size: 9px;
                    font-weight: 700;
                    padding: 1px 4px;
                    border-radius: 4px;
                    background: #272c36;
                    color: #94a3b8;
                    white-space: nowrap;
                }
                .ch-tag.human { background: rgba(34, 197, 94, 0.15); color: #4ade80; }
                .ch-tag.gambit { background: rgba(245, 158, 11, 0.16); color: #fbbf24; }
                .ch-score {
                    font-size: 11px;
                    font-weight: 700;
                    font-variant-numeric: tabular-nums;
                    min-width: 34px;
                    text-align: right;
                    color: #cbd5e1;
                }
                .ch-play {
                    width: 21px;
                    height: 21px;
                    border: 1px solid #343b48;
                    background: #262b35;
                    color: #e2e8f0;
                    border-radius: 4px;
                    font-size: 9px;
                    cursor: pointer;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    padding: 0;
                    flex-shrink: 0;
                }
                .ch-play:active { background: #22c55e; color: #052e16; border-color: #22c55e; }
                .ch-grid {
                    display: grid;
                    grid-template-columns: repeat(3, 1fr);
                    gap: 5px;
                    margin-top: 6px;
                }
                .ch-btn {
                    background: #20242c;
                    border: 1px solid #303643;
                    color: #cbd5e1;
                    padding: 6px 4px;
                    font-size: 10px;
                    font-weight: 600;
                    font-family: inherit;
                    border-radius: 6px;
                    cursor: pointer;
                    text-align: center;
                }
                .ch-btn.active {
                    background: rgba(34, 197, 94, 0.18);
                    border-color: #22c55e;
                    color: #f0fdf4;
                }
                .ch-premove {
                    display: none;
                    align-items: center;
                    justify-content: space-between;
                    gap: 8px;
                    margin-top: 6px;
                    padding: 5px 8px;
                    border: 1px solid #3b82f6;
                    border-radius: 6px;
                    background: rgba(59, 130, 246, 0.12);
                    font-size: 10px;
                    font-weight: 700;
                    color: #bfdbfe;
                }
                .ch-premove.active { display: flex; }
                .ch-premove-set {
                    background: #3b82f6;
                    border: none;
                    border-radius: 4px;
                    color: #fff;
                    font-family: inherit;
                    font-size: 10px;
                    font-weight: 800;
                    padding: 4px 9px;
                    cursor: pointer;
                }
                .ch-premove-set:disabled { opacity: 0.45; cursor: default; }
                .ch-settings {
                    display: none;
                    margin-top: 7px;
                    padding-top: 7px;
                    border-top: 1px solid #262b35;
                }
                .ch-settings.open { display: block; }
                .ch-field { margin-bottom: 7px; }
                .ch-field-row {
                    display: flex;
                    justify-content: space-between;
                    align-items: center;
                    font-size: 10px;
                    color: #94a3b8;
                    font-weight: 600;
                    margin-bottom: 4px;
                }
                .ch-elo-val { color: #e2e8f0; font-weight: 700; }
                .ch-slider {
                    -webkit-appearance: none;
                    appearance: none;
                    width: 100%;
                    height: 5px;
                    border-radius: 3px;
                    background: #2d333f;
                    outline: none;
                    cursor: pointer;
                    touch-action: pan-x;
                }
                .ch-slider::-webkit-slider-thumb {
                    -webkit-appearance: none;
                    appearance: none;
                    width: 14px;
                    height: 14px;
                    border-radius: 50%;
                    background: #22c55e;
                    border: 2px solid #f8fafc;
                    cursor: pointer;
                }
                .ch-ticks {
                    display: flex;
                    justify-content: space-between;
                    font-size: 9px;
                    color: #64748b;
                    margin-top: 3px;
                }
                .ch-tick { cursor: pointer; padding: 1px 3px; border-radius: 3px; }
                .ch-tick.active { color: #f8fafc; background: #2c3240; font-weight: 700; }
                .ch-select {
                    width: 100%;
                    background: #20242c;
                    color: #f1f5f9;
                    border: 1px solid #303643;
                    border-radius: 6px;
                    padding: 5px 6px;
                    font-size: 11px;
                    font-family: inherit;
                    outline: none;
                }
                #chess-arrow-overlay {
                    position: fixed;
                    pointer-events: none;
                    z-index: 2147483640;
                    display: none;
                    overflow: visible;
                }
            `;
            document.head.appendChild(style);
        }

        if (document.getElementById('chess-hud-panel')) return;

        teardownHudListeners();

        const whiteGambits = Object.entries(GAMBIT_BOOK)
            .filter(([, g]) => g.color === 'w')
            .map(([k, g]) => `<option value="${k}" ${CONFIG.selectedOpening === k ? 'selected' : ''}>${g.name}</option>`)
            .join('');
        const blackGambits = Object.entries(GAMBIT_BOOK)
            .filter(([, g]) => g.color === 'b')
            .map(([k, g]) => `<option value="${k}" ${CONFIG.selectedOpening === k ? 'selected' : ''}>${g.name}</option>`)
            .join('');

        const hud = document.createElement('div');
        hud.id = 'chess-hud-panel';
        if (CONFIG.isMinimized) hud.classList.add('minimized');

        hud.innerHTML = `
            <div class="ch-header" id="ch-drag-handle">
                <div class="ch-brand">
                    <span class="ch-dot" id="ch-dot"></span>
                    <span>Chess Helper</span>
                    <span class="ch-side" id="ch-side">W</span>
                </div>
                <span class="ch-mini-preview" id="ch-mini">...</span>
                <div class="ch-actions">
                    <span class="ch-eval" id="ch-eval">0.0</span>
                    <button class="ch-icon-btn ${CONFIG.settingsOpen ? 'active' : ''}" id="ch-btn-settings" title="Settings">⚙</button>
                    <button class="ch-icon-btn" id="ch-btn-min" title="Minimize / Expand">${CONFIG.isMinimized ? '+' : '−'}</button>
                </div>
            </div>

            <div id="ch-body">
                <div class="ch-pwr">
                    <div class="ch-pwr-top">
                        <span id="ch-win">You 50%</span>
                        <span class="ch-turn" id="ch-turn">Waiting</span>
                        <span id="ch-loss">50% Opp</span>
                    </div>
                    <div class="ch-bar-bg">
                        <div class="ch-bar-fill" id="ch-bar" style="width: 50%;"></div>
                    </div>
                </div>

                <div class="ch-status-line" id="ch-status">Looking for board...</div>

                <div class="ch-row tier-1 ${CONFIG.selectedTier === 1 ? 'selected' : ''}" data-tier="1" id="ch-row-1">
                    <div class="ch-rank">1</div>
                    <div class="ch-move-main">
                        <span class="ch-san" id="ch-san-1">-</span>
                        <span class="ch-coords" id="ch-coords-1"></span>
                    </div>
                    <span class="ch-tag human" id="ch-tag-1">HUMAN</span>
                    <span class="ch-score" id="ch-score-1">0.0</span>
                    <button class="ch-play" data-play="1" title="Play move 1">▶</button>
                </div>

                <div class="ch-row tier-2 ${CONFIG.selectedTier === 2 ? 'selected' : ''}" data-tier="2" id="ch-row-2">
                    <div class="ch-rank">2</div>
                    <div class="ch-move-main">
                        <span class="ch-san" id="ch-san-2">-</span>
                        <span class="ch-coords" id="ch-coords-2"></span>
                    </div>
                    <span class="ch-tag" id="ch-tag-2">ALT</span>
                    <span class="ch-score" id="ch-score-2">0.0</span>
                    <button class="ch-play" data-play="2" title="Play move 2">▶</button>
                </div>

                <div class="ch-row tier-3 ${CONFIG.selectedTier === 3 ? 'selected' : ''}" data-tier="3" id="ch-row-3">
                    <div class="ch-rank">3</div>
                    <div class="ch-move-main">
                        <span class="ch-san" id="ch-san-3">-</span>
                        <span class="ch-coords" id="ch-coords-3"></span>
                    </div>
                    <span class="ch-tag" id="ch-tag-3">SAFE</span>
                    <span class="ch-score" id="ch-score-3">0.0</span>
                    <button class="ch-play" data-play="3" title="Play move 3">▶</button>
                </div>

                <div class="ch-premove ${CONFIG.premoveMode ? 'active' : ''}" id="ch-premove">
                    <span id="ch-premove-label">PREMOVE: —</span>
                    <button class="ch-premove-set" id="ch-premove-set" title="Queue this premove for your next turn">SET</button>
                </div>

                <div class="ch-grid">
                    <button class="ch-btn ${CONFIG.showArrows ? 'active' : ''}" id="ch-btn-arrows">Arrows: ${CONFIG.showArrows ? 'ON' : 'OFF'}</button>
                    <button class="ch-btn ${CONFIG.autoMove ? 'active' : ''}" id="ch-btn-auto">Auto: ${CONFIG.autoMove ? 'ON' : 'OFF'}</button>
                    <button class="ch-btn ${CONFIG.premoveMode ? 'active' : ''}" id="ch-btn-premove" title="Show premove as text instead of a board arrow">Premove: ${CONFIG.premoveMode ? 'ON' : 'OFF'}</button>
                    <button class="ch-btn" id="ch-btn-scan">Scan</button>
                </div>

                <div class="ch-settings ${CONFIG.settingsOpen ? 'open' : ''}" id="ch-settings">
                    <div class="ch-field">
                        <div class="ch-field-row">
                            <span>Human Level</span>
                            <span class="ch-elo-val" id="ch-elo-val">${CONFIG.elo} ELO · ${(ELO_PROFILES[CONFIG.elo] || ELO_PROFILES[1500]).label}</span>
                        </div>
                        <input type="range" class="ch-slider" id="ch-elo-slider" min="0" max="${ELO_LEVELS.length - 1}" step="1" value="${Math.max(0, ELO_LEVELS.indexOf(CONFIG.elo))}">
                        <div class="ch-ticks" id="ch-elo-ticks">
                            ${ELO_LEVELS.map((e, idx) => `<span class="ch-tick ${CONFIG.elo === e ? 'active' : ''}" data-idx="${idx}">${e}</span>`).join('')}
                        </div>
                    </div>

                    <div class="ch-field">
                        <div class="ch-field-row"><span>Opening Book</span></div>
                        <select class="ch-select" id="ch-select-opening">
                            <option value="auto_human" ${CONFIG.selectedOpening === 'auto_human' ? 'selected' : ''}>Auto Human (Natural Openings)</option>
                            <option value="auto" ${CONFIG.selectedOpening === 'auto' ? 'selected' : ''}>Auto Gambit (Smart Match)</option>
                            <option value="none" ${CONFIG.selectedOpening === 'none' ? 'selected' : ''}>Engine Only (No Book)</option>
                            <optgroup label="White Gambits">${whiteGambits}</optgroup>
                            <optgroup label="Black Gambits">${blackGambits}</optgroup>
                        </select>
                    </div>

                    <div class="ch-grid">
                        <button class="ch-btn" id="ch-btn-delay">Delay: ${(CONFIG.delayMs / 1000).toFixed(1)}s</button>
                        <button class="ch-btn" id="ch-btn-depth">Depth: ${CONFIG.depth}</button>
                        <button class="ch-btn ${CONFIG.humanDrag ? 'active' : ''}" id="ch-btn-drag" title="Human-like pointer drag for auto-moves">Drag: ${CONFIG.humanDrag ? 'ON' : 'OFF'}</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(hud);

        // Cache all HUD element references once to avoid repeated DOM queries
        ui = {
            hud,
            dot: hud.querySelector('#ch-dot'),
            side: hud.querySelector('#ch-side'),
            mini: hud.querySelector('#ch-mini'),
            evalBadge: hud.querySelector('#ch-eval'),
            win: hud.querySelector('#ch-win'),
            loss: hud.querySelector('#ch-loss'),
            turn: hud.querySelector('#ch-turn'),
            bar: hud.querySelector('#ch-bar'),
            status: hud.querySelector('#ch-status'),
            rows: [hud.querySelector('#ch-row-1'), hud.querySelector('#ch-row-2'), hud.querySelector('#ch-row-3')],
            sans: [hud.querySelector('#ch-san-1'), hud.querySelector('#ch-san-2'), hud.querySelector('#ch-san-3')],
            coords: [hud.querySelector('#ch-coords-1'), hud.querySelector('#ch-coords-2'), hud.querySelector('#ch-coords-3')],
            tags: [hud.querySelector('#ch-tag-1'), hud.querySelector('#ch-tag-2'), hud.querySelector('#ch-tag-3')],
            scores: [hud.querySelector('#ch-score-1'), hud.querySelector('#ch-score-2'), hud.querySelector('#ch-score-3')],
            btnMin: hud.querySelector('#ch-btn-min'),
            btnSettings: hud.querySelector('#ch-btn-settings'),
            settingsDrawer: hud.querySelector('#ch-settings'),
            btnArrows: hud.querySelector('#ch-btn-arrows'),
            btnAuto: hud.querySelector('#ch-btn-auto'),
            btnPremove: hud.querySelector('#ch-btn-premove'),
            btnPremoveSet: hud.querySelector('#ch-premove-set'),
            premoveBox: hud.querySelector('#ch-premove'),
            premoveLabel: hud.querySelector('#ch-premove-label'),
            btnScan: hud.querySelector('#ch-btn-scan'),
            eloSlider: hud.querySelector('#ch-elo-slider'),
            eloVal: hud.querySelector('#ch-elo-val'),
            eloTicks: hud.querySelectorAll('.ch-tick'),
            selectOpening: hud.querySelector('#ch-select-opening'),
            btnDelay: hud.querySelector('#ch-btn-delay'),
            btnDepth: hud.querySelector('#ch-btn-depth'),
            btnDrag: hud.querySelector('#ch-btn-drag')
        };

        setEngineStatus(engineState);
        setupHUDInteractions(hud);
        lastHudSig = '';
        scheduleRender(true);
    }

    function setupHUDInteractions(hud) {
        const selectTier = (tier) => {
            CONFIG.selectedTier = tier;
            setStore('nc_tier', tier);
            ui.rows.forEach((r, idx) => r && r.classList.toggle('selected', idx + 1 === tier));
            lastArrowSig = '';
            scheduleRender(true);
        };

        ui.rows.forEach((row, idx) => {
            const tier = idx + 1;
            if (row) row.addEventListener('click', () => selectTier(tier));
            const playBtn = hud.querySelector(`[data-play="${tier}"]`);
            if (playBtn) {
                playBtn.addEventListener('click', (e) => {
                    e.stopPropagation();
                    selectTier(tier);
                    executeMoveForTier(tier);
                });
            }
        });

        ui.btnMin.addEventListener('click', (e) => {
            e.stopPropagation();
            CONFIG.isMinimized = !CONFIG.isMinimized;
            setStore('nc_minimized', CONFIG.isMinimized);
            hud.classList.toggle('minimized', CONFIG.isMinimized);
            ui.btnMin.textContent = CONFIG.isMinimized ? '+' : '−';
            clampHudPosition();
        });

        ui.btnSettings.addEventListener('click', (e) => {
            e.stopPropagation();
            CONFIG.settingsOpen = !CONFIG.settingsOpen;
            setStore('ch_settings_open', CONFIG.settingsOpen);
            ui.settingsDrawer.classList.toggle('open', CONFIG.settingsOpen);
            ui.btnSettings.classList.toggle('active', CONFIG.settingsOpen);
            clampHudPosition();
        });

        ui.btnArrows.addEventListener('click', () => {
            CONFIG.showArrows = !CONFIG.showArrows;
            setStore('ch_arrows_v2', CONFIG.showArrows);
            ui.btnArrows.textContent = `Arrows: ${CONFIG.showArrows ? 'ON' : 'OFF'}`;
            ui.btnArrows.classList.toggle('active', CONFIG.showArrows);
            lastArrowSig = '';
            scheduleRender(true);
        });

        ui.btnAuto.addEventListener('click', () => {
            CONFIG.autoMove = !CONFIG.autoMove;
            setStore('nc_auto', CONFIG.autoMove);
            ui.btnAuto.textContent = `Auto: ${CONFIG.autoMove ? 'ON' : 'OFF'}`;
            ui.btnAuto.classList.toggle('active', CONFIG.autoMove);
            if (CONFIG.autoMove) triggerAutoMoveIfMyTurn();
            else clearAutoMoveTimer();
        });

        ui.btnPremove.addEventListener('click', () => {
            CONFIG.premoveMode = !CONFIG.premoveMode;
            setStore('ch_premode', CONFIG.premoveMode);
            ui.btnPremove.textContent = `Premove: ${CONFIG.premoveMode ? 'ON' : 'OFF'}`;
            ui.btnPremove.classList.toggle('active', CONFIG.premoveMode);
            ui.premoveBox.classList.toggle('active', CONFIG.premoveMode);
            if (!CONFIG.premoveMode) {
                CONFIG.premoveUci = '';
                updatePremoveUI();
            }
            lastArrowSig = '';
            lastHudSig = '';
            scheduleRender(true);
        });

        ui.btnPremoveSet.addEventListener('click', () => {
            const uci = CONFIG.premoveUci;
            if (!uci) return;
            if (setPremoveOnBoard(uci)) {
                ui.premoveLabel.textContent = `PREMOVE SET: ${uci}`;
                ui.btnPremoveSet.disabled = true;
                setTimeout(() => {
                    if (destroyed) return;
                    ui.btnPremoveSet.disabled = false;
                    updatePremoveUI();
                }, 1800);
            }
        });

        ui.btnScan.addEventListener('click', () => {
            engineRetryCount = 0;
            if (engineState === 'error' || !stockfish) {
                initStockfish();
            }
            lastArrowSig = '';
            lastRectSig = '';
            analyzeCurrentBoard(true);
        });

        const applyEloByIndex = (rawIdx) => {
            const idx = Math.max(0, Math.min(ELO_LEVELS.length - 1, parseInt(rawIdx, 10) || 0));
            const newElo = ELO_LEVELS[idx];
            const profile = ELO_PROFILES[newElo] || ELO_PROFILES[1500];
            CONFIG.elo = newElo;
            CONFIG.depth = profile.depth;
            CONFIG.multiPV = profile.multiPV;
            setStore('nc_elo', newElo);
            setStore('nc_depth', CONFIG.depth);

            ui.eloSlider.value = String(idx);
            ui.eloVal.textContent = `${newElo} ELO · ${profile.label}`;
            ui.btnDepth.textContent = `Depth: ${CONFIG.depth}`;
            ui.eloTicks.forEach((el, i) => el.classList.toggle('active', i === idx));

            pendingMultiPv = profile.multiPV;
            evaluateAndApplyAnalysis(false);
            analyzeCurrentBoard(true);
        };

        ui.eloSlider.addEventListener('change', (e) => applyEloByIndex(e.target.value));
        ui.eloSlider.addEventListener('input', (e) => {
            const idx = Math.max(0, Math.min(ELO_LEVELS.length - 1, parseInt(e.target.value, 10) || 0));
            const previewElo = ELO_LEVELS[idx];
            const prof = ELO_PROFILES[previewElo] || ELO_PROFILES[1500];
            ui.eloVal.textContent = `${previewElo} ELO · ${prof.label}`;
            ui.eloTicks.forEach((el, i) => el.classList.toggle('active', i === idx));
        });
        ui.eloTicks.forEach((tick) => {
            tick.addEventListener('click', () => applyEloByIndex(tick.getAttribute('data-idx')));
        });

        ui.selectOpening.addEventListener('change', (e) => {
            CONFIG.selectedOpening = e.target.value;
            setStore('ch_opening', CONFIG.selectedOpening);
            activeMatchBookKey = null;
            analyzeCurrentBoard(true);
        });

        ui.btnDelay.addEventListener('click', () => {
            const delays = [400, 700, 1000, 1500, 2200];
            const idx = delays.indexOf(CONFIG.delayMs);
            CONFIG.delayMs = delays[idx === -1 ? 2 : (idx + 1) % delays.length];
            setStore('nc_delay', CONFIG.delayMs);
            ui.btnDelay.textContent = `Delay: ${(CONFIG.delayMs / 1000).toFixed(1)}s`;
        });

        ui.btnDepth.addEventListener('click', () => {
            const depths = [8, 10, 12, 14];
            const idx = depths.indexOf(CONFIG.depth);
            CONFIG.depth = depths[idx === -1 ? 1 : (idx + 1) % depths.length];
            setStore('nc_depth', CONFIG.depth);
            ui.btnDepth.textContent = `Depth: ${CONFIG.depth}`;
            analyzeCurrentBoard(true);
        });

        ui.btnDrag.addEventListener('click', () => {
            CONFIG.humanDrag = !CONFIG.humanDrag;
            setStore('nc_stealth', CONFIG.humanDrag);
            ui.btnDrag.textContent = `Drag: ${CONFIG.humanDrag ? 'ON' : 'OFF'}`;
            ui.btnDrag.classList.toggle('active', CONFIG.humanDrag);
        });

        // Viewport-clamped dragging with tracked listeners (zero listener leak on HUD recreation)
        const handle = hud.querySelector('#ch-drag-handle');
        let isDragging = false;
        let startX = 0;
        let startY = 0;
        let offsetX = parseFloat(getStore('nc_hud_x')) || 0;
        let offsetY = parseFloat(getStore('nc_hud_y')) || 0;

        function clampOffset(x, y) {
            const rect = hud.getBoundingClientRect();
            const minX = -10;
            const maxX = Math.max(minX, window.innerWidth - rect.width - 18);
            const maxY = 10;
            const minY = Math.min(maxY, -(window.innerHeight - rect.height - 18));
            return {
                x: Math.min(maxX, Math.max(minX, x)),
                y: Math.min(maxY, Math.max(minY, y))
            };
        }

        function clampHudPosition() {
            const clamped = clampOffset(offsetX, offsetY);
            offsetX = clamped.x;
            offsetY = clamped.y;
            hud.style.transform = `translate3d(${offsetX}px, ${offsetY}px, 0)`;
        }

        clampHudPosition();

        const startDrag = (e) => {
            if (e.target === ui.btnMin || e.target === ui.btnSettings) return;
            isDragging = true;
            const pt = e.touches ? e.touches[0] : e;
            startX = pt.clientX - offsetX;
            startY = pt.clientY - offsetY;
        };
        const onDrag = (e) => {
            if (!isDragging) return;
            const pt = e.touches ? e.touches[0] : e;
            const clamped = clampOffset(pt.clientX - startX, pt.clientY - startY);
            offsetX = clamped.x;
            offsetY = clamped.y;
            hud.style.transform = `translate3d(${offsetX}px, ${offsetY}px, 0)`;
        };
        const stopDrag = () => {
            if (!isDragging) return;
            isDragging = false;
            setStore('nc_hud_x', Math.round(offsetX));
            setStore('nc_hud_y', Math.round(offsetY));
        };

        handle.addEventListener('mousedown', startDrag);
        handle.addEventListener('touchstart', startDrag, { passive: true });

        const bindWin = (evt, fn, opt) => {
            window.addEventListener(evt, fn, opt);
            hudCleanupFns.push(() => window.removeEventListener(evt, fn, opt));
        };
        bindWin('resize', clampHudPosition, { passive: true });
        bindWin('mousemove', onDrag, { passive: true });
        bindWin('mouseup', stopDrag);
        bindWin('touchmove', onDrag, { passive: true });
        bindWin('touchend', stopDrag);
    }

    window.__chessEnsureHUD = function () {
        if (destroyed) return;
        injectStylesAndHUD();
        if (!stockfish && !engineInitInFlight) {
            engineRetryCount = 0;
            initStockfish();
        }
        analyzeCurrentBoard(true);
    };
    window.__neonEnsureHUD = window.__chessEnsureHUD;

    // --- 9. DIRTY-CHECKED RENDERER & FIXED BODY-LEVEL ARROW OVERLAY ---
    function scheduleRender(forceImmediate = false) {
        if (destroyed) return;
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        if (!forceImmediate && (renderRafId || now - lastRenderTime < 90)) return;
        if (renderRafId) return;

        renderRafId = requestAnimationFrame(() => {
            renderRafId = 0;
            lastRenderTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
            updateHUDUI();
            drawBoardArrows();
        });
    }

    function updateHUDUI() {
        if (!ui || !ui.hud || !document.body.contains(ui.hud)) return;

        const fen = currentAnalysis.fen;
        const myColor = currentAnalysis.myColor;
        const turnColor = currentAnalysis.turnColor;
        const isMyTurn = !!fen && myColor === turnColor && !currentAnalysis.isGameOver;
        const g = currentAnalysis.good;
        const m2 = currentAnalysis.medium;
        const m3 = currentAnalysis.weak;

        const sig = [
            fen, myColor, turnColor, currentAnalysis.isGameOver, currentAnalysis.isBookMove,
            currentAnalysis.isGambitBook, currentAnalysis.statusText,
            g.uci, g.eval, g.tag, g.winPct,
            m2.uci, m2.eval, m2.tag,
            m3.uci, m3.eval, m3.tag,
            CONFIG.premoveMode
        ].join('|');

        if (sig === lastHudSig) return;
        lastHudSig = sig;

        ui.side.textContent = myColor === 'b' ? 'B' : 'W';
        ui.side.classList.toggle('black', myColor === 'b');

        if (currentAnalysis.isGameOver) {
            ui.turn.textContent = 'Game over';
            ui.turn.classList.remove('my-turn');
        } else if (!fen) {
            ui.turn.textContent = 'No board';
            ui.turn.classList.remove('my-turn');
        } else if (isMyTurn) {
            ui.turn.textContent = 'Your turn';
            ui.turn.classList.add('my-turn');
        } else {
            ui.turn.textContent = 'Opp turn';
            ui.turn.classList.remove('my-turn');
        }

        ui.status.textContent = currentAnalysis.statusText || 'Ready';

        const rowsData = [g, m2, m3];
        for (let i = 0; i < 3; i++) {
            const item = rowsData[i];
            const fmt = formatUciWithSan(fen, item.uci);
            ui.sans[i].textContent = fmt.icon ? `${fmt.icon} ${fmt.san}` : fmt.san;
            ui.coords[i].textContent = fmt.coords;
            ui.scores[i].textContent = item.eval || '0.0';
            ui.tags[i].textContent = item.tag || (i === 0 ? 'HUMAN' : i === 1 ? 'ALT' : 'SAFE');
            if (i === 0) {
                ui.tags[0].classList.toggle('gambit', !!currentAnalysis.isGambitBook);
                ui.tags[0].classList.toggle('human', !currentAnalysis.isGambitBook);
                ui.rows[0].classList.toggle('gambit-row', !!currentAnalysis.isGambitBook);
                ui.mini.textContent = item.uci ? `${fmt.san} (${item.eval})` : '...';
            }
        }

        ui.evalBadge.textContent = g.eval || '0.0';
        ui.evalBadge.classList.remove('winning', 'losing');
        if (typeof g.myCp === 'number') {
            if (g.myCp >= 80) ui.evalBadge.classList.add('winning');
            else if (g.myCp <= -80) ui.evalBadge.classList.add('losing');
        }

        const winPct = typeof g.winPct === 'number' ? g.winPct : 50;
        ui.win.textContent = `You ${winPct}%`;
        ui.loss.textContent = `${100 - winPct}% Opp`;
        ui.bar.style.width = `${winPct}%`;
        updatePremoveUI();
    }

    function ensureOverlaySvg() {
        let svg = document.getElementById('chess-arrow-overlay');
        if (!svg && document.body) {
            svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
            svg.id = 'chess-arrow-overlay';
            svg.setAttribute('viewBox', '0 0 100 100');
            svg.setAttribute('preserveAspectRatio', 'none');
            // Mount on document.body (outside wc-chess-board) so Shadow DOM / canvas / re-renders never hide arrows
            document.body.appendChild(svg);
            lastArrowSig = '';
            lastRectSig = '';
        }
        return svg;
    }

    function hideOverlaySvg() {
        const svg = document.getElementById('chess-arrow-overlay');
        if (svg) {
            svg.style.display = 'none';
            if (svg.innerHTML) svg.innerHTML = '';
        }
        lastArrowSig = '';
        lastRectSig = '';
    }

    function syncOverlayRect(board) {
        const svg = ensureOverlaySvg();
        if (!svg) return false;
        if (!board || !board.getBoundingClientRect) {
            svg.style.display = 'none';
            return false;
        }
        const rect = board.getBoundingClientRect();
        const visible = rect.width >= 80 && rect.height >= 80 &&
            rect.bottom > 0 && rect.top < window.innerHeight &&
            rect.right > 0 && rect.left < window.innerWidth;
        if (!visible) {
            svg.style.display = 'none';
            lastRectSig = '';
            return false;
        }
        const left = Math.round(rect.left * 2) / 2;
        const top = Math.round(rect.top * 2) / 2;
        const width = Math.round(rect.width * 2) / 2;
        const height = Math.round(rect.height * 2) / 2;
        const rectSig = `${left},${top},${width},${height}`;
        if (rectSig !== lastRectSig) {
            lastRectSig = rectSig;
            svg.style.left = `${left}px`;
            svg.style.top = `${top}px`;
            svg.style.width = `${width}px`;
            svg.style.height = `${height}px`;
        }
        svg.style.display = 'block';
        return true;
    }

    function uciToCoords(sq, isFlipped) {
        const file = sq.charCodeAt(0) - 97;
        const rank = parseInt(sq[1], 10) - 1;
        const col = isFlipped ? 7 - file : file;
        const row = isFlipped ? rank : 7 - rank;
        return { x: col * 12.5 + 6.25, y: row * 12.5 + 6.25 };
    }

    function premoveSquareEl(name) {
        return document.querySelector('[data-square="' + name + '"]') ||
               document.querySelector('square.' + name) ||
               document.querySelector('.square-' + name) ||
               document.querySelector('.' + name);
    }

    function premoveFire(el, type, pt) {
        const init = {
            bubbles: true, cancelable: true, view: window,
            clientX: pt.x, clientY: pt.y, screenX: pt.x, screenY: pt.y,
            button: 0, buttons: 1, pointerId: 1, pointerType: 'mouse'
        };
        let ev;
        try { ev = new PointerEvent(type, init); }
        catch (e) { ev = new MouseEvent(type, init); }
        el.dispatchEvent(ev);
    }

    // Queue a premove with trusted-looking pointer input on the opponent's turn.
    // Nothing is executed and no arrow is drawn — the user keeps the final say.
    function setPremoveOnBoard(uci) {
        if (!uci || uci.length < 4) return false;
        if (!currentAnalysis.fen || currentAnalysis.isGameOver) return false;
        if (currentAnalysis.myColor === currentAnalysis.turnColor) return false;
        const board = getBoardElement();
        if (!board) return false;
        const from = premoveSquareEl(uci.slice(0, 2));
        const to = premoveSquareEl(uci.slice(2, 4));
        if (!from || !to) return false;
        const rf = from.getBoundingClientRect();
        const rt = to.getBoundingClientRect();
        const a = { x: rf.left + rf.width / 2, y: rf.top + rf.height / 2 };
        const b = { x: rt.left + rt.width / 2, y: rt.top + rt.height / 2 };
        premoveFire(from, 'pointerdown', a);
        premoveFire(from, 'pointerup', a);
        premoveFire(to, 'pointerdown', b);
        premoveFire(to, 'pointerup', b);
        return true;
    }

    // The engine PV on the opponent's turn is the OPPONENT's best move. A
    // premove must be OUR reply, so apply that predicted reply to the board and
    // pick our most natural move from the resulting position.
    function predictUserPremove() {
        const fen = currentAnalysis.fen;
        const oppUci = currentAnalysis.good && currentAnalysis.good.uci;
        if (!fen || !oppUci || oppUci.length < 4) return '';
        if (!isLegalUci(fen, oppUci)) return '';
        const nextFen = applyUciToFen(fen, oppUci);
        if (!nextFen) return '';
        const parsed = parseFen(nextFen);
        if (!parsed || parsed.turn !== currentAnalysis.myColor) return '';

        const pos = getCachedPosition(nextFen);
        const moves = pos && pos.legalMoves;
        if (!moves || !moves.length) return '';
        const ctx = {
            nonPawnMat: 26,
            myCp: 0,
            lastOpponentToSq: oppUci.slice(2, 4)
        };
        let best = null;
        let bestScore = -Infinity;
        for (let i = 0; i < moves.length; i++) {
            const m = moves[i];
            const s = scoreHumanCandidate(nextFen, { uci: m.uci }, ctx);
            if (s && s.bonus > bestScore) {
                bestScore = s.bonus;
                best = m;
            }
        }
        return best ? best.uci : '';
    }

    function updatePremoveUI() {
        if (!ui || !ui.premoveBox) return;
        ui.premoveBox.classList.toggle('active', !!CONFIG.premoveMode);
        const myTurn = !!currentAnalysis.fen &&
            currentAnalysis.myColor === currentAnalysis.turnColor &&
            !currentAnalysis.isGameOver;
        const uci = CONFIG.premoveMode && !myTurn && !currentAnalysis.isGameOver
            ? predictUserPremove()
            : '';
        CONFIG.premoveUci = uci;
        const fmt = uci ? formatUciWithSan(currentAnalysis.fen, uci) : null;
        ui.premoveLabel.textContent = fmt
            ? `PREMOVE: ${fmt.san} (${uci})`
            : (CONFIG.premoveMode ? 'PREMOVE: wait for opponent' : 'PREMOVE: OFF');
        if (ui.btnPremoveSet) ui.btnPremoveSet.disabled = !uci;
    }

    // Hollow piece-style marker on the premove destination square. It is not an
    // arrow and it never moves a piece — chess.com itself renders the native
    // hollow/ghost piece once SET queues the premove.
    function drawPremoveGhost(svg, board) {
        const uci = CONFIG.premoveUci;
        const isFlipped = isBoardFlipped(board);
        const sig = ['ghost', uci, isFlipped].join('|');
        if (sig === lastArrowSig) return;
        lastArrowSig = sig;
        svg.innerHTML = '';
        if (!uci || uci.length < 4) return;

        const from = uciToCoords(uci.slice(0, 2), isFlipped);
        const to = uciToCoords(uci.slice(2, 4), isFlipped);
        const ns = 'http://www.w3.org/2000/svg';

        const src = document.createElementNS(ns, 'circle');
        src.setAttribute('cx', from.x);
        src.setAttribute('cy', from.y);
        src.setAttribute('r', '3.1');
        src.setAttribute('fill', 'none');
        src.setAttribute('stroke', '#bfdbfe');
        src.setAttribute('stroke-width', '0.9');
        src.setAttribute('stroke-dasharray', '1.6 1.4');
        src.setAttribute('opacity', '0.75');
        svg.appendChild(src);

        const halo = document.createElementNS(ns, 'circle');
        halo.setAttribute('cx', to.x);
        halo.setAttribute('cy', to.y);
        halo.setAttribute('r', '5.6');
        halo.setAttribute('fill', 'rgba(59,130,246,0.18)');
        halo.setAttribute('stroke', '#bfdbfe');
        halo.setAttribute('stroke-width', '1.1');
        svg.appendChild(halo);

        const hollow = document.createElementNS(ns, 'circle');
        hollow.setAttribute('cx', to.x);
        hollow.setAttribute('cy', to.y);
        hollow.setAttribute('r', '3.2');
        hollow.setAttribute('fill', 'none');
        hollow.setAttribute('stroke', '#eff6ff');
        hollow.setAttribute('stroke-width', '1.2');
        svg.appendChild(hollow);
    }

    function drawBoardArrows() {
        const board = getBoardElement();
        if (!board || currentAnalysis.isGameOver || !currentAnalysis.fen) {
            hideOverlaySvg();
            return;
        }

        if (!syncOverlayRect(board)) return;
        const svg = ensureOverlaySvg();
        if (!svg) return;

        // Premove mode: hollow ghost marker instead of an arrow.
        if (CONFIG.premoveMode) {
            drawPremoveGhost(svg, board);
            return;
        }
        if (!CONFIG.showArrows) {
            hideOverlaySvg();
            return;
        }

        const isFlipped = isBoardFlipped(board);
        const isMyTurn = currentAnalysis.myColor === currentAnalysis.turnColor;
        const primaryColor = currentAnalysis.isGambitBook ? '#f59e0b' : '#22c55e';

        const arrowSig = [
            isFlipped, isMyTurn, CONFIG.selectedTier, primaryColor,
            currentAnalysis.good.uci, currentAnalysis.medium.uci, currentAnalysis.weak.uci
        ].join('|');
        if (arrowSig === lastArrowSig) return;
        lastArrowSig = arrowSig;

        // Deduplicate by keeping highest-priority tier for each UCI, then draw secondary under primary
        const rawTiers = [
            { tier: 1, data: currentAnalysis.good, color: primaryColor },
            { tier: 2, data: currentAnalysis.medium, color: '#3b82f6' },
            { tier: 3, data: currentAnalysis.weak, color: '#94a3b8' }
        ];
        // Put selected tier first during dedup so it always wins its UCI
        rawTiers.sort((a, b) => (b.tier === CONFIG.selectedTier ? 1 : 0) - (a.tier === CONFIG.selectedTier ? 1 : 0));

        const seen = new Set();
        const toDraw = [];
        for (let i = 0; i < rawTiers.length; i++) {
            const item = rawTiers[i];
            const uci = item.data && item.data.uci;
            if (!uci || uci.length < 4 || seen.has(uci)) continue;
            seen.add(uci);
            toDraw.push({ ...item, uci, isSelected: item.tier === CONFIG.selectedTier });
        }
        // Paint secondary arrows first, primary selected arrow on top
        toDraw.reverse();

        let html = '';
        for (let i = 0; i < toDraw.length; i++) {
            const item = toDraw[i];
            if (!isMyTurn && !item.isSelected) continue; // Keep opponent turn clean: single subtle preview arrow

            const fromSq = uciToCoords(item.uci.slice(0, 2), isFlipped);
            const toSq = uciToCoords(item.uci.slice(2, 4), isFlipped);
            const dx = toSq.x - fromSq.x;
            const dy = toSq.y - fromSq.y;
            const len = Math.hypot(dx, dy);
            if (len < 1) continue;

            const ux = dx / len;
            const uy = dy / len;
            const headLen = item.isSelected ? 4.4 : 3.0;
            const headHalfW = item.isSelected ? 2.5 : 1.7;
            const sx = fromSq.x + ux * 1.4;
            const sy = fromSq.y + uy * 1.4;
            const ex = toSq.x - ux * (headLen * 0.82);
            const ey = toSq.y - uy * (headLen * 0.82);
            const bx = toSq.x - ux * headLen;
            const by = toSq.y - uy * headLen;

            const p1x = (bx - uy * headHalfW).toFixed(2);
            const p1y = (by + ux * headHalfW).toFixed(2);
            const p2x = (bx + uy * headHalfW).toFixed(2);
            const p2y = (by - ux * headHalfW).toFixed(2);

            const opacity = item.isSelected ? (isMyTurn ? '0.92' : '0.45') : (item.tier === 2 ? '0.32' : '0.20');
            const strokeW = item.isSelected ? (isMyTurn ? '2.2' : '1.4') : '1.15';
            const dash = !isMyTurn ? ' stroke-dasharray="2.4 1.8"' : '';

            if (item.isSelected && isMyTurn) {
                html += `<rect x="${(fromSq.x - 6.25).toFixed(2)}" y="${(fromSq.y - 6.25).toFixed(2)}" width="12.5" height="12.5" fill="${item.color}" fill-opacity="0.16" />` +
                    `<rect x="${(toSq.x - 6.25).toFixed(2)}" y="${(toSq.y - 6.25).toFixed(2)}" width="12.5" height="12.5" fill="${item.color}" fill-opacity="0.14" stroke="${item.color}" stroke-width="0.6" stroke-opacity="0.65" />`;
            }

            html += `<line x1="${sx.toFixed(2)}" y1="${sy.toFixed(2)}" x2="${ex.toFixed(2)}" y2="${ey.toFixed(2)}" stroke="${item.color}" stroke-width="${strokeW}" stroke-linecap="round"${dash} opacity="${opacity}" />` +
                `<polygon points="${toSq.x.toFixed(2)},${toSq.y.toFixed(2)} ${p1x},${p1y} ${p2x},${p2y}" fill="${item.color}" opacity="${opacity}" />`;
        }

        svg.innerHTML = html;
    }

    // --- 10. BOARD OBSERVER & POSITION ANALYSIS ---
    function detachBoardObservers() {
        if (boardObserver) {
            try { boardObserver.disconnect(); } catch (e) {}
            boardObserver = null;
        }
        if (boardResizeObserver) {
            try { boardResizeObserver.disconnect(); } catch (e) {}
            boardResizeObserver = null;
        }
        clearTimeout(observerDebounceTimer);
        observerDebounceTimer = null;
        observedBoardEl = null;
    }

    function attachBoardObserver(board) {
        if (!board || observedBoardEl === board) return;
        detachBoardObservers();
        observedBoardEl = board;

        if (typeof MutationObserver === 'function') {
            boardObserver = new MutationObserver(() => {
                if (observerDebounceTimer || document.hidden) return;
                // 120ms debounce prevents per-frame animation thrashing during piece drags
                observerDebounceTimer = setTimeout(() => {
                    observerDebounceTimer = null;
                    analyzeCurrentBoard(false);
                }, 120);
            });
            const obsOpts = {
                childList: true,
                subtree: true,
                attributes: true,
                attributeFilter: ['class', 'flipped', 'fen']
            };
            boardObserver.observe(board, obsOpts);
            if (board.shadowRoot) {
                boardObserver.observe(board.shadowRoot, obsOpts);
            }
        }

        if (typeof ResizeObserver === 'function') {
            boardResizeObserver = new ResizeObserver(() => {
                lastRectSig = '';
                syncOverlayRect(board);
            });
            boardResizeObserver.observe(board);
        }
    }

    function analyzeCurrentBoard(force = false) {
        if (destroyed) return;
        if (!document.getElementById('chess-hud-panel')) {
            injectStylesAndHUD();
        }

        const board = getBoardElement();
        if (!board) {
            // Board disappeared (user navigated to Home/Lobby): release detached board refs & hide arrows
            if (observedBoardEl || lastFen) {
                detachBoardObservers();
                clearAutoMoveTimer();
                cancelActiveDrags();
                requestEngineStop();
                lastFen = '';
                prevBoardFen = '';
                lastOpponentToSq = '';
                currentAnalysis = createEmptyAnalysis();
                currentAnalysis.statusText = 'Open a game to start';
                hideOverlaySvg();
                scheduleRender(true);
            }
            return;
        }

        attachBoardObserver(board);

        const currentFen = getBoardFen(board, true);
        if (!currentFen) return;
        if (!force && currentFen === lastFen) {
            // Keep overlay synced if viewport scrolled or board shifted
            if (CONFIG.showArrows) syncOverlayRect(board);
            return;
        }

        const parsed = parseFen(currentFen);
        if (!parsed) return;

        const fullMove = parsed.fullMove;
        if (toPosKey(currentFen) === toPosKey(START_FEN) || fullMove < lastFullMove) {
            activeMatchBookKey = null;
            matchSeed = Math.floor(Math.random() * 100000);
            lastOpponentToSq = '';
            prevBoardFen = '';
            pendingNewGame = true;
        } else if (prevBoardFen && prevBoardFen !== currentFen) {
            lastOpponentToSq = inferLastMoveToSquare(prevBoardFen, currentFen);
        }

        prevBoardFen = currentFen;
        lastFullMove = fullMove;
        lastFen = currentFen;

        clearAutoMoveTimer();
        cancelActiveDrags();

        pvData = {};
        highestPvDepth = 0;
        lastProgressiveEvalMs = 0;

        const turnColor = parsed.turn;
        const myColor = getMyColor(board);
        const isGameOver = checkIsGameOver(board, currentFen);
        const isMyTurn = turnColor === myColor;

        currentAnalysis = createEmptyAnalysis();
        currentAnalysis.fen = currentFen;
        currentAnalysis.turnColor = turnColor;
        currentAnalysis.myColor = myColor;
        currentAnalysis.isGameOver = isGameOver;

        if (isGameOver) {
            requestEngineStop();
            currentAnalysis.statusText = 'Match finished';
            hideOverlaySvg();
            scheduleRender(true);
            return;
        }

        const cand = isMyTurn ? findOpeningBookCandidate(currentFen, myColor) : null;
        currentAnalysis.bookCandidate = cand;

        if (cand) {
            evaluateAndApplyAnalysis(false);
        } else {
            currentAnalysis.statusText = isMyTurn ? 'Thinking...' : 'Opponent turn...';
            scheduleRender(true);
        }

        startStockfishSearch(currentFen, isMyTurn);
        if (!stockfish && cand && CONFIG.autoMove && isMyTurn) {
            triggerAutoMoveIfMyTurn();
        }
    }

    // --- 11. HUMAN-SHAPED AUTO-MOVE & SAFE DRAG EXECUTION ---
    function humanDelay(base) {
        if (!CONFIG.humanDrag) return base;
        const jitter = 0.65 + Math.random() * 0.9;
        const pause = Math.random() < 0.12 ? 300 + Math.random() * 800 : 0;
        return Math.max(200, Math.round(base * jitter + pause));
    }

    function getMoveUciForTier(tier) {
        if (tier === 2) return (currentAnalysis.medium && currentAnalysis.medium.uci) || (currentAnalysis.good && currentAnalysis.good.uci) || '';
        if (tier === 3) return (currentAnalysis.weak && currentAnalysis.weak.uci) || (currentAnalysis.medium && currentAnalysis.medium.uci) || (currentAnalysis.good && currentAnalysis.good.uci) || '';
        return (currentAnalysis.good && currentAnalysis.good.uci) || (currentAnalysis.medium && currentAnalysis.medium.uci) || '';
    }

    function squaredPoint(board, square, flipped) {
        const rect = board.getBoundingClientRect();
        const file = square.charCodeAt(0) - 97;
        const rank = parseInt(square[1], 10);
        const col = flipped ? 7 - file : file;
        const row = flipped ? rank - 1 : 8 - rank;
        return {
            x: rect.left + (col + 0.5) * (rect.width / 8),
            y: rect.top + (row + 0.5) * (rect.height / 8)
        };
    }

    function firePointer(target, type, x, y, buttons) {
        const init = {
            bubbles: true, cancelable: true, composed: true, view: window,
            clientX: x, clientY: y, screenX: x, screenY: y,
            pointerId: 1, pointerType: 'mouse', isPrimary: true,
            button: 0, buttons
        };
        let ev;
        try {
            ev = (typeof PointerEvent === 'function') ? new PointerEvent(type, init) : new MouseEvent(type, init);
        } catch (e) {
            ev = document.createEvent('MouseEvents');
            ev.initMouseEvent(type, true, true, window, 0, x, y, x, y, false, false, false, false, 0, null);
        }
        target.dispatchEvent(ev);
    }

    function trackDragTimer(fn, ms) {
        const id = setTimeout(() => {
            activeDragTimers.delete(id);
            if (!destroyed) fn();
        }, ms);
        activeDragTimers.add(id);
        return id;
    }

    function cancelActiveDrags() {
        activeDragTimers.forEach((id) => clearTimeout(id));
        activeDragTimers.clear();
    }

    function dispatchHumanMove(board, uci, expectedFen) {
        if (!board || !uci || uci.length !== 4) return Promise.resolve(false);
        try {
            const flipped = isBoardFlipped(board);
            const from = squaredPoint(board, uci.slice(0, 2), flipped);
            const to = squaredPoint(board, uci.slice(2, 4), flipped);
            const target = document.elementFromPoint(from.x, from.y) || board;
            const jx = (Math.random() - 0.5) * 6;
            const jy = (Math.random() - 0.5) * 6;

            firePointer(target, 'pointerover', from.x + jx, from.y + jy, 0);
            firePointer(target, 'pointermove', from.x + jx, from.y + jy, 0);
            firePointer(target, 'pointerdown', from.x, from.y, 1);
            firePointer(target, 'mousedown', from.x, from.y, 1);

            const hold = 45 + Math.random() * 100;
            return new Promise((resolve) => {
                trackDragTimer(() => {
                    if (expectedFen && getBoardFen(board) !== expectedFen) {
                        resolve(false);
                        return;
                    }
                    const steps = 3 + Math.floor(Math.random() * 3);
                    let i = 0;
                    const step = () => {
                        if (expectedFen && getBoardFen(board) !== expectedFen) {
                            resolve(false);
                            return;
                        }
                        i++;
                        const t = i / steps;
                        const eased = 1 - Math.pow(1 - t, 1.4);
                        const x = from.x + (to.x - from.x) * eased;
                        const y = from.y + (to.y - from.y) * eased;
                        firePointer(target, 'pointermove', x, y, 1);
                        firePointer(target, 'mousemove', x, y, 1);
                        if (i < steps) {
                            trackDragTimer(step, 16 + Math.random() * 24);
                        } else {
                            firePointer(target, 'pointerup', to.x, to.y, 0);
                            firePointer(target, 'mouseup', to.x, to.y, 0);
                            firePointer(target, 'click', to.x, to.y, 0);
                            trackDragTimer(() => {
                                // Verify the synthetic drag actually changed the FEN; fallback to game.move if ignored
                                const moved = !expectedFen || getBoardFen(board) !== expectedFen;
                                resolve(moved);
                            }, 60);
                        }
                    };
                    step();
                }, hold);
            });
        } catch (e) {
            return Promise.resolve(false);
        }
    }

    function executeMoveOnBoard(board, uci, expectedFen) {
        if (!board || !uci || uci.length < 4) return false;
        const liveFen = getBoardFen(board);
        if (expectedFen && liveFen !== expectedFen) return false;
        if (!isLegalUci(liveFen, uci)) return false;

        const directMove = () => {
            try {
                const game = getBoardGame(board);
                if (game && typeof game.move === 'function') {
                    const payload = {
                        from: uci.slice(0, 2),
                        to: uci.slice(2, 4),
                        animate: true,
                        userGenerated: true
                    };
                    if (uci.length > 4) payload.promotion = uci[4];
                    game.move(payload);
                    return true;
                }
            } catch (e) {}
            return false;
        };

        if (CONFIG.humanDrag && uci.length === 4) {
            dispatchHumanMove(board, uci, liveFen).then((moved) => {
                if (!moved && !destroyed && getBoardFen(board) === liveFen) {
                    directMove();
                }
            });
            return true;
        }
        return directMove();
    }

    function executeMoveForTier(tier) {
        const board = getBoardElement();
        if (!board) return;
        const liveFen = getBoardFen(board);
        if (!liveFen || checkIsGameOver(board, liveFen)) return;
        const parsed = parseFen(liveFen);
        if (!parsed || parsed.turn !== getMyColor(board)) return;
        const uci = getMoveUciForTier(tier);
        executeMoveOnBoard(board, uci, liveFen);
    }

    function clearAutoMoveTimer() {
        clearTimeout(autoMoveTimer);
        autoMoveTimer = null;
        autoMoveScheduledFen = '';
    }

    function triggerAutoMoveIfMyTurn() {
        if (!CONFIG.autoMove || destroyed) return;
        const board = getBoardElement();
        if (!board) return;

        const liveFen = getBoardFen(board);
        if (!liveFen || liveFen !== currentAnalysis.fen || checkIsGameOver(board, liveFen)) return;

        const parsed = parseFen(liveFen);
        if (!parsed || parsed.turn !== getMyColor(board)) return;
        if (autoMoveTimer && autoMoveScheduledFen === liveFen) return;

        const uci = getMoveUciForTier(CONFIG.selectedTier);
        if (!uci || uci.length < 4 || !isLegalUci(liveFen, uci)) return;

        clearAutoMoveTimer();
        autoMoveScheduledFen = liveFen;
        const targetFen = liveFen;
        autoMoveTimer = setTimeout(() => {
            clearAutoMoveTimer();
            if (!CONFIG.autoMove || destroyed) return;
            executeMoveOnBoard(getBoardElement(), uci, targetFen);
        }, humanDelay(CONFIG.delayMs));
    }

    // --- 12. GLOBAL LIFECYCLE & FULL MEMORY-LEAK TEARDOWN ---
    function bindGlobal(target, evt, fn, opt) {
        target.addEventListener(evt, fn, opt);
        globalCleanupFns.push(() => target.removeEventListener(evt, fn, opt));
    }

    function destroyHelper() {
        if (destroyed) return;
        destroyed = true;

        clearInterval(pollIntervalId);
        pollIntervalId = null;

        if (renderRafId) { cancelAnimationFrame(renderRafId); renderRafId = 0; }
        if (overlaySyncRafId) { cancelAnimationFrame(overlaySyncRafId); overlaySyncRafId = 0; }

        clearAutoMoveTimer();
        cancelActiveDrags();
        detachBoardObservers();
        terminateStockfish();
        teardownHudListeners();

        for (let i = 0; i < globalCleanupFns.length; i++) {
            try { globalCleanupFns[i](); } catch (e) {}
        }
        globalCleanupFns.length = 0;

        const hud = document.getElementById('chess-hud-panel');
        if (hud) hud.remove();
        const svg = document.getElementById('chess-arrow-overlay');
        if (svg) svg.remove();

        ui = null;
        cachedPos = null;
        pvData = {};
        window.__chessHelperActive = false;
    }

    function startHelper() {
        if (destroyed) return;
        injectStylesAndHUD();
        initStockfish();

        // Sync arrow overlay smoothly on scroll/resize without mutating the board
        const onViewportChange = () => {
            if (overlaySyncRafId || !CONFIG.showArrows || document.hidden) return;
            overlaySyncRafId = requestAnimationFrame(() => {
                overlaySyncRafId = 0;
                const b = getBoardElement();
                if (b && currentAnalysis.fen && !currentAnalysis.isGameOver) {
                    syncOverlayRect(b);
                } else {
                    hideOverlaySvg();
                }
            });
        };
        bindGlobal(window, 'scroll', onViewportChange, { passive: true, capture: true });
        bindGlobal(window, 'resize', onViewportChange, { passive: true });

        // Auto-collapse HUD when focusing external form inputs (e.g. email login)
        bindGlobal(document, 'focusin', (e) => {
            if (ui && ui.hud && e.target && !ui.hud.contains(e.target) &&
                (e.target.tagName === 'INPUT' || e.target.tagName === 'TEXTAREA')) {
                ui.hud.classList.add('minimized');
                if (ui.btnMin) ui.btnMin.textContent = '+';
            }
        });

        // Pause background CPU when tab/app goes inactive; re-scan cleanly when foregrounded
        bindGlobal(document, 'visibilitychange', () => {
            if (document.hidden) {
                requestEngineStop();
            } else {
                lastRectSig = '';
                analyzeCurrentBoard(!currentAnalysis.good.uci);
            }
        });

        // Free Worker RAM, timers, and observers on navigation / WebView close
        bindGlobal(window, 'pagehide', destroyHelper);
        bindGlobal(window, 'beforeunload', destroyHelper);

        // Lightweight 1000ms fallback poller (skips completely while hidden)
        pollIntervalId = setInterval(() => {
            if (!document.hidden && !destroyed) analyzeCurrentBoard(false);
        }, 1000);

        analyzeCurrentBoard(true);
    }

    const api = {
        parseFen,
        serializeState,
        getCachedPosition,
        isLegalUci,
        applyUciToFen,
        formatUciWithSan,
        inferLastMoveToSquare,
        extractFenFromDom,
        getBoardElement,
        isBoardFlipped,
        getBoardFen,
        scoreHumanCandidate,
        selectHumanCandidates,
        findOpeningBookCandidate,
        drawBoardArrows,
        analyzeCurrentBoard,
        evaluateAndApplyAnalysis,
        attachStockfishWorker,
        getEngineState: () => ({
            state: engineState,
            ready: engineReady,
            searching: engineSearching,
            hasWorker: !!stockfish
        }),
        getAnalysis: () => currentAnalysis,
        setAnalysisForTest: (patch) => {
            Object.assign(currentAnalysis, patch);
            lastArrowSig = '';
            lastRectSig = '';
        },
        getConfig: () => CONFIG,
        destroy: destroyHelper
    };

    window.__chessHelperApi = api;
    window.__chessHelperDestroy = destroyHelper;

    if (!opts.testMode) {
        if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => setTimeout(startHelper, 180), { once: true });
        } else {
            setTimeout(startHelper, 180);
        }
    }

    return api;
}

window.initChessHelper = initChessHelper;
window.initNeonChessHelper = initChessHelper;
if (typeof window !== 'undefined' && window.location && /chess\.com/i.test(window.location.hostname)) {
    initChessHelper();
}

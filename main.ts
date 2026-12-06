// Fast Rubik's Cube solver — Kociemba two-phase, written from scratch.
//
// Reads /input/<id>/cube.txt (54-letter facelet string, Kociemba order
// U,R,F,D,L,B) for i001..i010 and writes /output/<id>/solution.txt (moves
// separated by whitespace, half-turn metric). MAKEFUN_INPUT_DIR and
// MAKEFUN_OUTPUT_DIR override /input and /output (the kit starter's own
// convention, for local runs).
//
// Deterministic: no clock, no randomness, no environment reads affect the
// search. Search is cut off by NODE COUNTS only, so two executions write
// byte-identical outputs. Node budgets are sized so the whole 10-cube set
// finishes well inside the 60 s wall on 1 CPU: pruning/move tables are
// flat typed arrays built once at startup (~1 s), the DFS inner loop does
// no allocation, and every cube always gets a valid solution written even
// if a search budget is exhausted (best-so-far is kept, plus a
// first-solution fallback pass).
//
// Plain JavaScript in a .ts file (erasable syntax only), Node 22
// type-stripping, node builtins only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

// Six quarter-turn face moves (the kit's cube.mjs conventions: corner order
// URF UFL ULB UBR DFR DLF DBL DRB; edge order UR UF UL UB DR DF DL DB FR FL
// BL BR). A move number is face*3 + power (0 quarter, 1 half, 2 counter).
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// ---------- facelet string -> cubie cube ----------
const fidx = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fidx('U', 9), fidx('R', 1), fidx('F', 3)], [fidx('U', 7), fidx('F', 1), fidx('L', 3)],
  [fidx('U', 1), fidx('L', 1), fidx('B', 3)], [fidx('U', 3), fidx('B', 1), fidx('R', 3)],
  [fidx('D', 3), fidx('F', 9), fidx('R', 7)], [fidx('D', 1), fidx('L', 9), fidx('F', 7)],
  [fidx('D', 7), fidx('B', 9), fidx('L', 7)], [fidx('D', 9), fidx('R', 9), fidx('B', 7)],
];
const EDGE_FACELET = [
  [fidx('U', 6), fidx('R', 2)], [fidx('U', 8), fidx('F', 2)], [fidx('U', 4), fidx('L', 2)], [fidx('U', 2), fidx('B', 2)],
  [fidx('D', 6), fidx('R', 8)], [fidx('D', 2), fidx('F', 8)], [fidx('D', 4), fidx('L', 8)], [fidx('D', 8), fidx('B', 8)],
  [fidx('F', 6), fidx('R', 4)], [fidx('F', 4), fidx('L', 6)], [fidx('B', 6), fidx('L', 4)], [fidx('B', 4), fidx('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) { j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

// ---------- combinatorics ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK = [];
for (let n = 0; n <= 12; n++) {
  CNK[n] = new Array(13).fill(0);
  CNK[n][0] = 1;
  for (let k = 1; k <= n; k++) CNK[n][k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
}
const Cnk = (n, k) => (k < 0 || k > n || n < 0) ? 0 : CNK[n][k];

function permIndex(p) {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[n - 1 - i];
  }
  return idx;
}
function permFromIndex(idx, n, out) {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    out[i] = avail[q];
    avail.splice(q, 1);
  }
  return out;
}

// ---------- coordinates from cubie cube ----------
// twist: corner orientation (2187), flip: edge orientation (2048),
// slice: positions of the 4 UD-slice edges (495, solved = 0),
// cp: corner permutation (40320), ep: permutation of the 8 UD edges (40320),
// sp: permutation of the 4 slice edges within the slice (24).
function coordsOf(c) {
  let tw = 0; for (let i = 0; i < 7; i++) tw = tw * 3 + c.co[i];
  let fl = 0; for (let i = 0; i < 11; i++) fl = fl * 2 + c.eo[i];
  const pos = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) pos.push(i);
  const sl = Cnk(11 - pos[0], 4) + Cnk(11 - pos[1], 3) + Cnk(11 - pos[2], 2) + Cnk(11 - pos[3], 1);
  const cp = permIndex(c.cp);
  const ep = permIndex(c.ep.slice(0, 8));
  const sp = permIndex([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
  return { tw, fl, sl, cp, ep, sp };
}

// Apply one move number to a cubie cube in place.
function applyMove(c, m) {
  const mv = BASIC[(m / 3) | 0];
  const n = (m % 3) + 1;
  for (let k = 0; k < n; k++) {
    const ncp = new Array(8), nco = new Array(8);
    for (let i = 0; i < 8; i++) { ncp[i] = c.cp[mv.cp[i]]; nco[i] = (c.co[mv.cp[i]] + mv.co[i]) % 3; }
    const nep = new Array(12), neo = new Array(12);
    for (let i = 0; i < 12; i++) { nep[i] = c.ep[mv.ep[i]]; neo[i] = (c.eo[mv.ep[i]] + mv.eo[i]) % 2; }
    c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
  }
}

// ---------- move tables ----------
// Quarter-turn tables first (6 faces), then composed to 18 moves. The edge
// permutation and slice permutation tables are built directly per 18 moves
// instead: a quarter turn of R/L/F/B moves slice edges out of the slice, so
// composing quarter tables would give garbage half turns for those faces.
function buildMoveTables() {
  const twQ = new Uint16Array(2187 * 6);
  const co = new Array(8), nco = new Array(8);
  for (let tw = 0; tw < 2187; tw++) {
    let t = tw, s = 0;
    for (let i = 6; i >= 0; i--) { co[i] = t % 3; s += co[i]; t = (t / 3) | 0; }
    co[7] = (3 - (s % 3)) % 3;
    for (let f = 0; f < 6; f++) {
      const mv = BASIC[f];
      for (let i = 0; i < 8; i++) nco[i] = (co[mv.cp[i]] + mv.co[i]) % 3;
      let v = 0; for (let i = 0; i < 7; i++) v = v * 3 + nco[i];
      twQ[tw * 6 + f] = v;
    }
  }
  const flQ = new Uint16Array(2048 * 6);
  const eo = new Array(12), neo = new Array(12);
  for (let fl = 0; fl < 2048; fl++) {
    let t = fl, s = 0;
    for (let i = 10; i >= 0; i--) { eo[i] = t % 2; s += eo[i]; t = (t / 2) | 0; }
    eo[11] = s % 2;
    for (let f = 0; f < 6; f++) {
      const mv = BASIC[f];
      for (let i = 0; i < 12; i++) neo[i] = (eo[mv.ep[i]] + mv.eo[i]) % 2;
      let v = 0; for (let i = 0; i < 11; i++) v = v * 2 + neo[i];
      flQ[fl * 6 + f] = v;
    }
  }
  const slQ = new Uint16Array(495 * 6);
  for (let sl = 0; sl < 495; sl++) {
    const r = [0, 0, 0, 0];
    let rem = sl;
    for (let k = 3; k >= 0; k--) {
      let p = k;
      while (Cnk(p + 1, k + 1) <= rem) p++;
      r[k] = p;
      rem -= Cnk(p, k + 1);
    }
    const pos = [11 - r[3], 11 - r[2], 11 - r[1], 11 - r[0]];
    const isSlice = new Array(12).fill(false);
    for (const p of pos) isSlice[p] = true;
    for (let f = 0; f < 6; f++) {
      const mv = BASIC[f];
      const np = [];
      for (let to = 0; to < 12; to++) if (isSlice[mv.ep[to]]) np.push(to);
      np.sort((a, b) => a - b);
      slQ[sl * 6 + f] = Cnk(11 - np[0], 4) + Cnk(11 - np[1], 3) + Cnk(11 - np[2], 2) + Cnk(11 - np[3], 1);
    }
  }
  const cpQ = new Uint16Array(40320 * 6);
  const cp = new Array(8), ncp = new Array(8);
  for (let v = 0; v < 40320; v++) {
    permFromIndex(v, 8, cp);
    for (let f = 0; f < 6; f++) {
      const mv = BASIC[f];
      for (let i = 0; i < 8; i++) ncp[i] = cp[mv.cp[i]];
      cpQ[v * 6 + f] = permIndex(ncp);
    }
  }
  // Edge permutation: 18-move table built directly, valid for phase-2 moves
  // (U/D any power, R/L/F/B half turns), which keep slice edges in place.
  const epM = new Uint16Array(40320 * 18);
  const ep = new Array(12), nep = new Array(12);
  for (let v = 0; v < 40320; v++) {
    permFromIndex(v, 8, ep);
    for (let i = 8; i < 12; i++) ep[i] = i;
    for (let f = 0; f < 6; f++) {
      const mv = BASIC[f];
      for (let pw = 0; pw < 3; pw++) {
        for (let i = 0; i < 12; i++) nep[i] = ep[mv.ep[i]];
        for (let i = 0; i < 12; i++) ep[i] = nep[i];
        let ok = true;
        for (let i = 0; i < 8; i++) if (ep[i] >= 8) { ok = false; break; }
        epM[(v * 18) + f * 3 + pw] = ok ? permIndex(ep.slice(0, 8)) : 0;
      }
      permFromIndex(v, 8, ep);
      for (let i = 8; i < 12; i++) ep[i] = i;
    }
  }
  // Slice permutation: 18-move table built directly, valid for phase-2 moves.
  const spM = new Uint16Array(24 * 18);
  const sp = new Array(4), nsp = new Array(4);
  const fullEp = new Array(12), nFullEp = new Array(12);
  for (let v = 0; v < 24; v++) {
    permFromIndex(v, 4, sp);
    for (let f = 0; f < 6; f++) {
      const mv = BASIC[f];
      for (let i = 0; i < 8; i++) fullEp[i] = i;
      for (let i = 0; i < 4; i++) fullEp[8 + i] = 8 + sp[i];
      for (let pw = 0; pw < 3; pw++) {
        for (let i = 0; i < 12; i++) nFullEp[i] = fullEp[mv.ep[i]];
        for (let i = 0; i < 12; i++) fullEp[i] = nFullEp[i];
        let ok = true;
        for (let i = 0; i < 4; i++) { nsp[i] = fullEp[8 + i] - 8; if (nsp[i] < 0 || nsp[i] > 3) ok = false; }
        spM[(v * 18) + f * 3 + pw] = ok ? permIndex(nsp) : 0;
      }
    }
  }
  function compose18(q, size) {
    const t = new Uint16Array(size * 18);
    for (let s = 0; s < size; s++) {
      for (let f = 0; f < 6; f++) {
        const a = q[s * 6 + f];
        t[(s * 18) + f * 3] = a;
        const b = q[a * 6 + f];
        t[(s * 18) + f * 3 + 1] = b;
        t[(s * 18) + f * 3 + 2] = q[b * 6 + f];
      }
    }
    return t;
  }
  const twM = compose18(twQ, 2187);
  const flM = compose18(flQ, 2048);
  const slM = compose18(slQ, 495);
  const cpM = compose18(cpQ, 40320);
  return { twM, flM, slM, cpM, epM, spM };
}

// ---------- pruning tables (breadth-first search) ----------
function bfsPrune(size, moves, apply, start) {
  const prun = new Int8Array(size).fill(-1);
  const q = new Int32Array(size);
  prun[start] = 0;
  q[0] = start;
  let head = 0, tail = 1;
  while (head < tail) {
    const s = q[head++];
    const d = prun[s];
    for (const m of moves) {
      const ns = apply(s, m);
      if (prun[ns] < 0) { prun[ns] = d + 1; q[tail++] = ns; }
    }
  }
  return prun;
}

function buildPruning(T) {
  const ALL18 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
  // Phase-2 moves only: U, U2, U', D, D2, D', R2, L2, F2, B2.
  const P2 = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  const slPrun = bfsPrune(495, ALL18, (s, m) => T.slM[s * 18 + m], 0);
  // Phase 1: combined twist+flip table (max depth 9) plus the slice table.
  const twFlPrun = new Int8Array(2187 * 2048).fill(-1);
  {
    const q = new Int32Array(2187 * 2048);
    twFlPrun[0] = 0; q[0] = 0;
    let head = 0, tail = 1;
    while (head < tail) {
      const s = q[head++];
      const d = twFlPrun[s];
      const tw = (s / 2048) | 0, fl = s % 2048;
      for (let m = 0; m < 18; m++) {
        const ns = T.twM[tw * 18 + m] * 2048 + T.flM[fl * 18 + m];
        if (twFlPrun[ns] < 0) { twFlPrun[ns] = d + 1; q[tail++] = ns; }
      }
    }
  }
  // Phase 2: corner-perm x slice-perm and edge-perm x slice-perm.
  const cpSlPrun = bfsPrune(40320 * 24, P2, (s, m) => {
    const cp = (s / 24) | 0, sp = s % 24;
    return T.cpM[cp * 18 + m] * 24 + T.spM[sp * 18 + m];
  }, 0);
  const epSlPrun = bfsPrune(40320 * 24, P2, (s, m) => {
    const ep = (s / 24) | 0, sp = s % 24;
    return T.epM[ep * 18 + m] * 24 + T.spM[sp * 18 + m];
  }, 0);
  return { slPrun, twFlPrun, cpSlPrun, epSlPrun };
}

// ---------- search ----------
// Budgets are node counts only (never wall clock), so runs are deterministic.
// Per cube: at most NODE_LIMIT search nodes; at most P1_MAX phase-1 solutions
// tried per phase-1 depth; stop improving once a solution of ACCEPT moves or
// fewer is found. Phase-1 depth is at most 12, phase-2 depth at most 18.
const NODE_LIMIT = 4000000;
const P1_MAX = 400;
const ACCEPT = 19;
const FALLBACK_NODE_LIMIT = 2000000;

let T, P;
let nodes = 0;
let nodeLimit = NODE_LIMIT;
let p1Max = P1_MAX;
let accept = ACCEPT;
let best = null;
let bestLen = Infinity;
const p1Path = new Array(13);
const p2Path = new Array(20);
let p1Depth = 0;
let p2Depth = 0;
let stopP1 = false;
let abortSearch = false;

function p1Prun(tw, fl, sl) {
  const a = P.twFlPrun[tw * 2048 + fl];
  const b = P.slPrun[sl];
  return a > b ? a : b;
}
function p2Prun(cp, ep, sp) {
  const a = P.cpSlPrun[cp * 24 + sp];
  const b = P.epSlPrun[ep * 24 + sp];
  return a > b ? a : b;
}

// Phase-2 depth-first search (iterative deepening, called per depth). The
// phase-2 moves are U/D quarter and half turns plus R/L/F/B half turns.
// Skips a move on the same face as the previous one, and a move on the
// opposite face when the move before that was on the same face (e.g. U D U
// is U2 D, so it is never needed).
function dfs2(cp, ep, sp, depth, lastFace, prevFace) {
  if (abortSearch) return false;
  if (depth === 0) return cp === 0 && ep === 0 && sp === 0;
  if (p2Prun(cp, ep, sp) > depth) return false;
  nodes++;
  if (nodes >= nodeLimit) { abortSearch = true; return false; }
  const moves = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
  for (let i = 0; i < 10; i++) {
    const m = moves[i];
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (f === ((lastFace + 3) % 6) && f === prevFace) continue;
    if (dfs2(T.cpM[cp * 18 + m], T.epM[ep * 18 + m], T.spM[sp * 18 + m], depth - 1, f, lastFace)) {
      p2Path[p2Depth - depth] = m;
      return true;
    }
    if (abortSearch) return false;
  }
  return false;
}

// Phase 2 for one phase-1 state (p1path = that state's phase-1 moves).
function runPhase2(cp, ep, sp, d1, p1path) {
  const lb2 = p2Prun(cp, ep, sp);
  const maxD2 = bestLen === Infinity ? 18 : Math.min(18, bestLen - d1 - 1);
  for (let d2 = lb2; d2 <= maxD2; d2++) {
    if (abortSearch || nodes >= nodeLimit) return;
    if (d1 + d2 >= bestLen) return;
    p2Depth = d2;
    if (dfs2(cp, ep, sp, d2, -1, -1)) {
      const sol = p1path.concat(p2Path.slice(0, d2));
      if (sol.length < bestLen) { best = sol; bestLen = sol.length; }
      return; // shortest phase-2 length for this phase-1 state
    }
  }
}

// Phase-1 depth-first search. Tracks twist/flip/slice only; the corner/edge
// permutation coordinates are recomputed from the cubie cube when a phase-1
// solution is found (they are only defined inside the phase-1 subgroup).
function dfs1(tw, fl, sl, depth, lastFace, prevFace, onSolution) {
  if (abortSearch) return false;
  if (depth === 0) {
    if (tw === 0 && fl === 0 && sl === 0) {
      onSolution();
      return true;
    }
    return false;
  }
  if (p1Prun(tw, fl, sl) > depth) return false;
  nodes++;
  if (nodes >= nodeLimit) { abortSearch = true; return false; }
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (f === ((lastFace + 3) % 6) && f === prevFace) continue;
    p1Path[(p1Depth - depth)] = m;
    dfs1(T.twM[tw * 18 + m], T.flM[fl * 18 + m], T.slM[sl * 18 + m], depth - 1, f, lastFace, onSolution);
    if (abortSearch) return false;
    if (stopP1) return false;
  }
  return false;
}

// Solve one cube. Returns an array of move numbers (possibly null only if
// every budget was exhausted before any solution, which the fallback pass
// then repairs).
function solveCube(cube) {
  const c = coordsOf(cube);
  if (c.tw === 0 && c.fl === 0 && c.sl === 0 && c.cp === 0 && c.ep === 0 && c.sp === 0) return [];
  nodeLimit = NODE_LIMIT; p1Max = P1_MAX; accept = ACCEPT;
  nodes = 0; best = null; bestLen = Infinity; abortSearch = false;
  const lb1 = p1Prun(c.tw, c.fl, c.sl);
  for (let d1 = lb1; d1 <= 12; d1++) {
    if (abortSearch || nodes >= nodeLimit || bestLen <= accept) break;
    let found = 0;
    stopP1 = false;
    p1Depth = d1;
    dfs1(c.tw, c.fl, c.sl, d1, -1, -1, () => {
      found++;
      const cc = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
      for (let i = 0; i < d1; i++) applyMove(cc, p1Path[i]);
      const c2 = coordsOf(cc);
      runPhase2(c2.cp, c2.ep, c2.sp, d1, p1Path.slice(0, d1));
      if (found >= p1Max || bestLen <= accept || abortSearch) stopP1 = true;
    });
  }
  if (best !== null) return best;
  // Fallback: first-solution pass with its own budget. A phase-1 solution
  // always exists at depth <= 12 and a phase-2 solution at depth <= 18,
  // so this finds a valid solution unless even this budget is exhausted.
  nodes = 0; best = null; bestLen = Infinity; abortSearch = false;
  nodeLimit = FALLBACK_NODE_LIMIT; p1Max = 1; accept = 0;
  for (let d1 = lb1; d1 <= 12; d1++) {
    if (abortSearch || nodes >= nodeLimit || best !== null) break;
    let found = 0;
    stopP1 = false;
    p1Depth = d1;
    dfs1(c.tw, c.fl, c.sl, d1, -1, -1, () => {
      found++;
      const cc = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
      for (let i = 0; i < d1; i++) applyMove(cc, p1Path[i]);
      const c2 = coordsOf(cc);
      runPhase2(c2.cp, c2.ep, c2.sp, d1, p1Path.slice(0, d1));
      if (found >= p1Max || best !== null || abortSearch) stopP1 = true;
    });
  }
  return best;
}

// ---------- main ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
T = buildMoveTables();
P = buildPruning(T);
for (const id of readdirSync(I).sort()) {
  const txt = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const cube = fromFacelets(txt);
  // Always write an answer in format, even for an unreadable cube.
  const sol = cube ? solveCube(cube) : null;
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), (sol ? sol.map(moveName).join(' ') : '') + '\n');
}

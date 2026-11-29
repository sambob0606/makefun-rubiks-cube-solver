// Rubik's Cube solver for make.fun rubiks-cube-solver-01.
// Two-phase search (Kociemba's subgroup idea) with runtime-generated move and pruning tables.
// Phase 1 drives corner twist, edge flip and the UD-slice edges into the subgroup <U,D,R2,F2,L2,B2>;
// phase 2 then permutes corners, UD edges and slice edges inside that subgroup.
// The search budget is counted in visited nodes, never in wall-clock time, so two runs on the
// same input write byte-identical output. Input: /input/<id>/cube.txt (54-letter Kociemba
// facelet string, faces U R F D L B). Output: /output/<id>/solution.txt (space-separated moves).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------- cubie model ----------
// Corners URF UFL ULB UBR DFR DLF DBL DRB (0..7), edges UR UF UL UB DR DF DL DB FR FL BL BR (0..11).
// A move is face*3 + power, faces U R F D L B, power 0/1/2 = quarter / half / counter-quarter turn.
// BASIC[face] is the clockwise quarter turn of that face as cubie permutation + orientation delta.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function applyBasic(c, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { const f = b.cp[i]; cp[i] = c.cp[f]; co[i] = (c.co[f] + b.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { const f = b.ep[i]; ep[i] = c.ep[f]; eo[i] = (c.eo[f] + b.eo[i]) & 1; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
function applyMove(c, m) {
  const b = BASIC[(m / 3) | 0];
  for (let k = 0; k <= m % 3; k++) applyBasic(c, b);
}
function solvedCubie() {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
function inverseCubie(c) {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

// ---------- facelet string -> cubie ----------
// Facelet index = face*9 + (n-1) for face order U R F D L B and the net numbering of the kit.
const FACES = 'URFDLB';
const fi = (face, n) => 9 * FACES.indexOf(face) + n - 1;
const CORNER_FACELET = [
  [fi('U', 9), fi('R', 1), fi('F', 3)], [fi('U', 7), fi('F', 1), fi('L', 3)],
  [fi('U', 1), fi('L', 1), fi('B', 3)], [fi('U', 3), fi('B', 1), fi('R', 3)],
  [fi('D', 3), fi('F', 9), fi('R', 7)], [fi('D', 1), fi('L', 9), fi('F', 7)],
  [fi('D', 7), fi('B', 9), fi('L', 7)], [fi('D', 9), fi('R', 9), fi('B', 7)],
];
const EDGE_FACELET = [
  [fi('U', 6), fi('R', 2)], [fi('U', 8), fi('F', 2)], [fi('U', 4), fi('L', 2)], [fi('U', 2), fi('B', 2)],
  [fi('D', 6), fi('R', 8)], [fi('D', 2), fi('F', 8)], [fi('D', 4), fi('L', 8)], [fi('D', 8), fi('B', 8)],
  [fi('F', 6), fi('R', 4)], [fi('F', 4), fi('L', 6)], [fi('B', 6), fi('L', 4)], [fi('B', 4), fi('R', 6)],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function fromFacelets(s) {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const key = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(key);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j); c.cp[i] = j; c.co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b), o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j); c.ep[i] = j; c.eo[i] = o;
  }
  return c;
}

// ---------- coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) { BINOM.push(new Array(13).fill(0)); BINOM[n][0] = 1; for (let k = 1; k <= n; k++) BINOM[n][k] = BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }

function twistOf(co) { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; }
function flipOf(eo) { let f = 0; for (let i = 0; i < 11; i++) f = (f << 1) | eo[i]; return f; }
function sliceOf(ep) {
  let rank = 0, k = 1;
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) { rank += BINOM[i][k]; k++; }
  return rank;
}
const SLICE_SOLVED = sliceOf([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]); // 494
function permRank(p, n) {
  let rank = 0;
  for (let i = 0; i < n; i++) { let c = 0; for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++; rank += c * FACT[n - 1 - i]; }
  return rank;
}
function permUnrank(rank, n) {
  const p = new Array(n), used = new Array(n).fill(false);
  for (let i = 0; i < n; i++) {
    let c = (rank / FACT[n - 1 - i]) | 0; rank -= c * FACT[n - 1 - i];
    for (let v = 0; v < n; v++) if (!used[v]) { if (c === 0) { p[i] = v; used[v] = true; break; } c--; }
  }
  return p;
}

// ---------- move tables ----------
function buildMoveTables() {
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = new Array(8); let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    for (let m = 0; m < 18; m++) {
      const c = solvedCubie(); c.co = co.slice(); applyMove(c, m);
      twistMove[t * 18 + m] = twistOf(c.co);
    }
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = new Array(12); let parity = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (f >> (10 - i)) & 1; parity ^= eo[i]; }
    eo[11] = parity;
    for (let m = 0; m < 18; m++) {
      const c = solvedCubie(); c.eo = eo.slice(); applyMove(c, m);
      flipMove[f * 18 + m] = flipOf(c.eo);
    }
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const pos = []; let r = s;
    for (let k = 4; k >= 1; k--) { let p = k - 1; while (BINOM[p + 1][k] <= r) p++; pos.push(p); r -= BINOM[p][k]; }
    pos.reverse();
    const ep = new Array(12).fill(-1);
    let sliceEdge = 8, udEdge = 0;
    for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? sliceEdge++ : udEdge++;
    for (let m = 0; m < 18; m++) {
      const c = solvedCubie(); c.ep = ep.slice(); applyMove(c, m);
      sliceMove[s * 18 + m] = sliceOf(c.ep);
    }
  }
  const cornerMove = new Uint16Array(40320 * 18);
  for (let r = 0; r < 40320; r++) {
    const cp = permUnrank(r, 8);
    for (let m = 0; m < 18; m++) {
      const c = solvedCubie(); c.cp = cp.slice(); applyMove(c, m);
      cornerMove[r * 18 + m] = permRank(c.cp, 8);
    }
  }
  const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2
  const edgeUDMove = new Uint16Array(40320 * 10);
  const slicePermMove = new Uint16Array(24 * 10);
  for (let r = 0; r < 40320; r++) {
    const ep = permUnrank(r, 8).concat([8, 9, 10, 11]);
    PHASE2_MOVES.forEach((m, mi) => {
      const c = solvedCubie(); c.ep = ep.slice(); applyMove(c, m);
      edgeUDMove[r * 10 + mi] = permRank(c.ep.slice(0, 8), 8);
    });
  }
  for (let r = 0; r < 24; r++) {
    const ep = [0, 1, 2, 3, 4, 5, 6, 7].concat(permUnrank(r, 4).map((v) => v + 8));
    PHASE2_MOVES.forEach((m, mi) => {
      const c = solvedCubie(); c.ep = ep.slice(); applyMove(c, m);
      slicePermMove[r * 10 + mi] = permRank(c.ep.slice(8).map((v) => v - 8), 4);
    });
  }
  return { twistMove, flipMove, sliceMove, cornerMove, edgeUDMove, slicePermMove, PHASE2_MOVES };
}

// ---------- pruning tables (BFS distances) ----------
function bfs(size, start, neighbors) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[start] = 0; queue[tail++] = start;
  while (head < tail) {
    const cur = queue[head++], d = dist[cur] + 1;
    neighbors(cur, (n) => { if (dist[n] < 0) { dist[n] = d; queue[tail++] = n; } });
  }
  return dist;
}
function buildPruning(T) {
  const twistSlice = bfs(2187 * 495, SLICE_SOLVED, (cur, emit) => {
    const t = (cur / 495) | 0, s = cur % 495;
    for (let m = 0; m < 18; m++) emit(T.twistMove[t * 18 + m] * 495 + T.sliceMove[s * 18 + m]);
  });
  const flipSlice = bfs(2048 * 495, SLICE_SOLVED, (cur, emit) => {
    const f = (cur / 495) | 0, s = cur % 495;
    for (let m = 0; m < 18; m++) emit(T.flipMove[f * 18 + m] * 495 + T.sliceMove[s * 18 + m]);
  });
  const cornerSlice = bfs(40320 * 24, 0, (cur, emit) => {
    const cp = (cur / 24) | 0, sp = cur % 24;
    for (let mi = 0; mi < 10; mi++) emit(T.cornerMove[cp * 18 + T.PHASE2_MOVES[mi]] * 24 + T.slicePermMove[sp * 10 + mi]);
  });
  const edgeSlice = bfs(40320 * 24, 0, (cur, emit) => {
    const ep = (cur / 24) | 0, sp = cur % 24;
    for (let mi = 0; mi < 10; mi++) emit(T.edgeUDMove[ep * 10 + mi] * 24 + T.slicePermMove[sp * 10 + mi]);
  });
  const twistFlip = bfs(2187 * 2048, 0, (cur, emit) => {
    const t = (cur / 2048) | 0, f = cur % 2048;
    for (let m = 0; m < 18; m++) emit(T.twistMove[t * 18 + m] * 2048 + T.flipMove[f * 18 + m]);
  });
  return { twistSlice, flipSlice, twistFlip, cornerSlice, edgeSlice };
}

// ---------- search ----------
// Canonical move pruning: never repeat a face, and within an axis pair (U/D, R/L, F/B) only the
// lower face may follow the higher one is forbidden, so commuting pairs appear in one order only.
function moveAllowed(face, prevFace) {
  if (face === prevFace) return false;
  if (prevFace >= 0 && face % 3 === prevFace % 3 && face < prevFace) return false;
  return true;
}

const T = buildMoveTables();
const P = buildPruning(T);
let nodes = 0;
let nodeBudget = Infinity;

function phase2Search(cp, ep, sp, limit, depth, prevFace, path) {
  if (cp === 0 && ep === 0 && sp === 0) return true;
  if (depth === limit) return false;
  const h = Math.max(P.cornerSlice[cp * 24 + sp], P.edgeSlice[ep * 24 + sp]);
  if (depth + h > limit) return false;
  for (let mi = 0; mi < 10; mi++) {
    const m = T.PHASE2_MOVES[mi], face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace)) continue;
    nodes++;
    path[depth] = m;
    if (phase2Search(T.cornerMove[cp * 18 + m], T.edgeUDMove[ep * 10 + mi], T.slicePermMove[sp * 10 + mi], limit, depth + 1, face, path)) return true;
    if (nodes > nodeBudget) return false;
  }
  return false;
}
function phase2Optimal(cubie, cap) {
  const cp = permRank(cubie.cp, 8);
  const ep = permRank(cubie.ep.slice(0, 8), 8);
  const sp = permRank(cubie.ep.slice(8).map((v) => v - 8), 4);
  const h0 = Math.max(P.cornerSlice[cp * 24 + sp], P.edgeSlice[ep * 24 + sp]);
  const path = new Array(24);
  for (let limit = h0; limit <= cap; limit++) {
    if (phase2Search(cp, ep, sp, limit, 0, -1, path)) return path.slice(0, limit);
    if (nodes > nodeBudget) return null;
  }
  return null;
}

// Enumerates phase-1 solutions of exactly `limit` moves; onCandidate(moves) returns true to stop.
function phase1Enumerate(twist, flip, slice, limit, depth, prevFace, path, onCandidate) {
  if (depth === limit) {
    return twist === 0 && flip === 0 && slice === SLICE_SOLVED ? onCandidate(path.slice(0, limit)) : false;
  }
  const h = phase1Heuristic(twist, flip, slice);
  if (depth + h > limit) return false;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (!moveAllowed(face, prevFace)) continue;
    nodes++;
    path[depth] = m;
    if (phase1Enumerate(T.twistMove[twist * 18 + m], T.flipMove[flip * 18 + m], T.sliceMove[slice * 18 + m], limit, depth + 1, face, path, onCandidate)) return true;
    if (nodes > nodeBudget) return true;
  }
  return false;
}

function phase1Heuristic(twist, flip, slice) {
  return Math.max(P.twistSlice[twist * 495 + slice], P.flipSlice[flip * 495 + slice], P.twistFlip[twist * 2048 + flip]);
}

// Improvement search: enumerate phase-1 solutions by increasing depth; each candidate's phase 2
// is solved optimally under the cap set by the incumbent best total, so every improvement
// tightens the caps for the candidates that follow. Node-budgeted and deterministic.
function quickSolve(cubie) {
  if (isSolved(cubie)) return [];
  const twist = twistOf(cubie.co), flip = flipOf(cubie.eo), slice = sliceOf(cubie.ep);
  const h1 = phase1Heuristic(twist, flip, slice);
  const path = new Array(24);
  nodes = 0; nodeBudget = Infinity;
  let best = null;
  for (let d1 = h1; d1 <= 12 && best === null; d1++) {
    phase1Enumerate(twist, flip, slice, d1, 0, -1, path, (p1) => {
      const c = { cp: cubie.cp.slice(), co: cubie.co.slice(), ep: cubie.ep.slice(), eo: cubie.eo.slice() };
      for (const m of p1) applyMove(c, m);
      const p2 = phase2Optimal(c, 20);
      if (p2 !== null) { best = p1.concat(p2); return true; }
      return false;
    });
  }
  return best;
}

function improve(cubie, incumbentLen, budget) {
  const twist = twistOf(cubie.co), flip = flipOf(cubie.eo), slice = sliceOf(cubie.ep);
  const h1 = phase1Heuristic(twist, flip, slice);
  const path = new Array(24);
  const state = { best: null, bestLen: incumbentLen };
  nodes = 0; nodeBudget = budget;
  for (let d1 = h1; d1 < state.bestLen - 1 && nodes <= nodeBudget; d1++) {
    phase1Enumerate(twist, flip, slice, d1, 0, -1, path, (p1) => {
      const cap = state.bestLen - 1 - d1;
      if (cap < 0) return true;
      const c = { cp: cubie.cp.slice(), co: cubie.co.slice(), ep: cubie.ep.slice(), eo: cubie.eo.slice() };
      for (const m of p1) applyMove(c, m);
      const p2 = phase2Optimal(c, cap);
      if (p2 !== null && d1 + p2.length < state.bestLen) {
        state.best = p1.concat(p2);
        state.bestLen = state.best.length;
      }
      return nodes > nodeBudget;
    });
  }
  return state.best;
}

// Merge adjacent turns of the same face (the phase boundary can create them).
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0, q = (m % 3) + 1;
    if (out.length > 0 && ((out[out.length - 1] / 3) | 0) === face) {
      const nq = ((out[out.length - 1] % 3) + 1 + q) % 4;
      out.pop();
      if (nq !== 0) out.push(face * 3 + nq - 1);
    } else out.push(m);
  }
  return out;
}

const NODE_BUDGET = 14000000; // per cube, per direction; tuned so 10 cubes stay well inside 60 s

function solveOne(cubie) {
  let best = quickSolve(cubie);
  if (best === null) return null;
  const fwd = improve(cubie, best.length, NODE_BUDGET);
  if (fwd !== null) best = fwd;
  const invMoves = improve(inverseCubie(cubie), best.length, NODE_BUDGET);
  if (invMoves !== null) {
    best = invMoves.slice().reverse().map((m) => {
      const face = (m / 3) | 0, q = (m % 3) + 1;
      return face * 3 + ((4 - q) % 4) - 1;
    });
  }
  best = simplify(best);
  const check = { cp: cubie.cp.slice(), co: cubie.co.slice(), ep: cubie.ep.slice(), eo: cubie.eo.slice() };
  for (const m of best) applyMove(check, m);
  return isSolved(check) ? best : null;
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  let text = '\n';
  try {
    const cubie = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cubie !== null) {
      const moves = solveOne(cubie);
      if (moves !== null) text = moves.map(moveName).join(' ') + '\n';
    }
  } catch { /* keep the empty, format-valid answer */ }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), text);
}

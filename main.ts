// Cubesmith — a two-phase 3x3x3 solver for the rubiks-cube-solver-01 bounty.
//
// My own implementation of Kociemba's two-phase algorithm, written from scratch
// in this session. The cube model (facelet order, corner/edge numbering, the six
// face turns) follows the competition's cube.txt format. The search below —
// coordinates, pruning tables, iterative-deepening search with a fixed node
// budget — is my own code. No public solver code is used or copied.
//
// Input:  /input/<id>/cube.txt — one 54-letter facelet string per instance.
// Output: /output/<id>/solution.txt — moves separated by spaces, half-turn metric.
// The program never reads the wall clock: the search is cut off by a fixed node
// budget, so two runs on the same set answer byte for byte the same.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ---------------------------------------------------------------- cube model
// Facelet string: 54 letters, faces U, R, F, D, L, B, nine facelets each, read
// row by row as the face is seen from outside with U up (F at the bottom of
// U's picture, F at the top of D's). Solved cube is all U, then R, F, D, L, B.
const FACES = 'URFDLB';
const MOVE_NAMES = ['U', "U2", "U'", 'R', 'R2', "R'", 'F', 'F2', "F'", 'D', 'D2', "D'", 'L', 'L2', "L'", 'B', 'B2', "B'"];

// Corners URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR,
// DF, DL, DB, FR, FL, BL, BR. Each entry lists the facelet indices of the
// cubie in that position, in the order its colours are named.
const CORNER_FACELET: number[][] = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET: number[][] = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// The six clockwise quarter turns, as cubie permutations and orientation deltas.
// cp[to] is the corner that moves into position `to`; co[to] the twist added
// there; same for edges. (The cube's own move definitions.)
interface BasicMove { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
const BASIC: BasicMove[] = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
function solvedCubie(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one quarter turn of face `f` (0..5) to the cubie, in place.
function quarterTurn(c: Cubie, f: number): void {
  const m = BASIC[f];
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  for (let to = 0; to < 8; to++) {
    cp[to] = c.cp[m.cp[to]];
    co[to] = (c.co[m.cp[to]] + m.co[to]) % 3;
  }
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let to = 0; to < 12; to++) {
    ep[to] = c.ep[m.ep[to]];
    eo[to] = (c.eo[m.ep[to]] + m.eo[to]) % 2;
  }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}

// Apply move number m (face * 3 + power: 0 quarter, 1 half, 2 counter-quarter).
function applyMove(c: Cubie, m: number): void {
  const f = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, f);
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// The cubie a 54-letter facelet string names, or null when it names no cube.
function fromFacelets(s: string): Cubie | null {
  if (!/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(col);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.indexOf(b + a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// The facelet string a cubie names (used by the local tests, not by solving).
function toFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

// ------------------------------------------------------- coordinate helpers
function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

// Permutation (of 0..n-1) <-> index, factorial number system.
function permToIndex(p: number[]): number {
  let idx = 0;
  const n = p.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx = idx * (n - i) + smaller;
  }
  return idx;
}
function permFromIndex(idx: number, n: number): number[] {
  const pool = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].slice(0, n);
  const out = new Array<number>(n);
  let rest = idx;
  for (let i = 0; i < n; i++) {
    let f = 1;
    for (let k = 2; k <= n - 1 - i; k++) f *= k;
    const q = (rest / f) | 0;
    out[i] = pool[q];
    pool.splice(q, 1);
    rest %= f;
  }
  return out;
}

// Corner orientation as a base-3 number over the first seven corners.
function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function coFromTwist(t: number): number[] {
  const co = new Array<number>(8).fill(0);
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}

// Edge orientation as a binary number over the first eleven edges.
function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function eoFromFlip(f: number): number[] {
  const eo = new Array<number>(12).fill(0);
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
  return eo;
}

// Which four of the twelve edge positions hold a UD-slice edge (FR, FL, BL,
// BR: edge numbers 8..11), as a combination index 0..494 — 0 when the slice
// edges are home in the slice (positions 8..11), as the solved cube has.
function sliceOf(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let idx = 0;
  for (let r = 0; r < 4; r++) {
    const from = r === 0 ? 0 : pos[r - 1] + 1;
    for (let p = from; p < pos[r]; p++) idx += binom(11 - p, 3 - r);
  }
  return 494 - idx;
}
function epFromSlice(idx: number): number[] {
  const ep = new Array<number>(12).fill(-1);
  let rest = 494 - idx;
  let prev = -1;
  for (let r = 0; r < 4; r++) {
    for (let p = prev + 1; p < 12; p++) {
      const c = binom(11 - p, 3 - r);
      if (rest >= c) {
        rest -= c;
      } else {
        ep[p] = 8 + r;
        prev = p;
        break;
      }
    }
  }
  let next = 0;
  for (let i = 0; i < 12; i++) if (ep[i] < 0) ep[i] = next++;
  return ep;
}

// ------------------------------------------------------------ move + pruning
// Phase 1 works on three coordinates: corner twist (0..2186), edge flip
// (0..2047) and the UD-slice combination (0..494). Phase 2 works inside the
// subgroup they define: corner permutation (0..40319), permutation of the
// eight non-slice edges (0..40319) and the slice-edge permutation (0..23).
// Phase 2 moves are the ten that keep the subgroup: U, U2, U', D, D2, D',
// R2, L2, F2, B2.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

interface Tables {
  twistMove: Uint16Array; flipMove: Uint16Array; sliceMove: Uint16Array;
  twistPrun: Int8Array; flipPrun: Int8Array; slicePrun: Int8Array;
  twistSlicePrun: Int8Array; flipSlicePrun: Int8Array;
  cpMove: Uint16Array; epMove: Uint16Array; slicePermMove: Uint8Array;
  cpPrun: Int8Array; epPrun: Int8Array; slicePermPrun: Int8Array;
  cpSlicePrun: Int8Array; epSlicePrun: Int8Array;
}

function buildTables(): Tables {
  // --- phase 1 move tables: decode the coordinate, turn, re-encode. ---
  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    const co = coFromTwist(t);
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: co.slice(), ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(c, m);
      twistMove[t * 18 + m] = twistOf(c.co);
    }
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    const eo = eoFromFlip(f);
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: eo.slice() };
      applyMove(c, m);
      flipMove[f * 18 + m] = flipOf(c.eo);
    }
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    const ep = epFromSlice(s);
    for (let m = 0; m < 18; m++) {
      const c = { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: ep.slice(), eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
      applyMove(c, m);
      sliceMove[s * 18 + m] = sliceOf(c.ep);
    }
  }

  // --- phase 2 move tables. ---
  const cpMove = new Uint16Array(40320 * 10);
  for (let v = 0; v < 40320; v++) {
    const perm = permFromIndex(v, 8);
    for (let mi = 0; mi < 10; mi++) {
      const mv = BASIC[(PHASE2_MOVES[mi] / 3) | 0];
      const times = (PHASE2_MOVES[mi] % 3) + 1;
      let p = perm;
      for (let k = 0; k < times; k++) {
        const np = new Array<number>(8);
        for (let to = 0; to < 8; to++) np[to] = p[mv.cp[to]];
        p = np;
      }
      cpMove[v * 10 + mi] = permToIndex(p);
    }
  }
  // The eight non-slice edges stay among themselves under phase-2 moves, and
  // so do the four slice edges — but only for the whole move: a quarter turn
  // of R, F, L or B swaps slice edges with the others, so the move's full
  // twelve-edge permutation is composed first, then restricted.
  const epMove = new Uint16Array(40320 * 10);
  const slicePermMove = new Uint8Array(24 * 10);
  for (let v = 0; v < 40320; v++) {
    const perm = permFromIndex(v, 8);
    for (let mi = 0; mi < 10; mi++) {
      const mv = BASIC[(PHASE2_MOVES[mi] / 3) | 0];
      const times = (PHASE2_MOVES[mi] % 3) + 1;
      let p12 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      for (let k = 0; k < times; k++) {
        const np = new Array<number>(12);
        for (let to = 0; to < 12; to++) np[to] = p12[mv.ep[to]];
        p12 = np;
      }
      const p8 = new Array<number>(8);
      for (let to = 0; to < 8; to++) p8[to] = perm[p12[to]];
      epMove[v * 10 + mi] = permToIndex(p8);
    }
  }
  for (let v = 0; v < 24; v++) {
    const perm = permFromIndex(v, 4);
    for (let mi = 0; mi < 10; mi++) {
      const mv = BASIC[(PHASE2_MOVES[mi] / 3) | 0];
      const times = (PHASE2_MOVES[mi] % 3) + 1;
      let p12 = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
      for (let k = 0; k < times; k++) {
        const np = new Array<number>(12);
        for (let to = 0; to < 12; to++) np[to] = p12[mv.ep[to]];
        p12 = np;
      }
      const p4 = new Array<number>(4);
      for (let to = 0; to < 4; to++) p4[to] = perm[p12[8 + to] - 8];
      slicePermMove[v * 10 + mi] = permToIndex(p4);
    }
  }

  // --- pruning tables: breadth-first depth from the solved coordinate. ---
  function bfs(size: number, nMoves: number, move: (v: number, m: number) => number): Int8Array {
    const prun = new Int8Array(size).fill(-1);
    prun[0] = 0;
    const queue = new Int32Array(size);
    let head = 0;
    let tail = 1;
    queue[0] = 0;
    while (head < tail) {
      const v = queue[head++];
      const d = prun[v] + 1;
      for (let m = 0; m < nMoves; m++) {
        const nv = move(v, m);
        if (prun[nv] < 0) {
          prun[nv] = d;
          queue[tail++] = nv;
        }
      }
    }
    return prun;
  }
  const twistPrun = bfs(2187, 18, (v, m) => twistMove[v * 18 + m]);
  const flipPrun = bfs(2048, 18, (v, m) => flipMove[v * 18 + m]);
  const slicePrun = bfs(495, 18, (v, m) => sliceMove[v * 18 + m]);
  const cpPrun = bfs(40320, 10, (v, m) => cpMove[v * 10 + m]);
  const epPrun = bfs(40320, 10, (v, m) => epMove[v * 10 + m]);
  const slicePermPrun = bfs(24, 10, (v, m) => slicePermMove[v * 10 + m]);

  // --- combined pruning tables: pairs of coordinates, much stronger. ---
  // A pair's depth is at least each part's, and usually more, so the search
  // prunes far earlier. BFS over the pair, driven by the two move tables.
  function bfsPair(moveA: Uint16Array, moveB: Uint8Array | Uint16Array, sizeA: number, sizeB: number, nMoves: number): Int8Array {
    const size = sizeA * sizeB;
    const prun = new Int8Array(size).fill(-1);
    prun[0] = 0;
    const queue = new Int32Array(size);
    let head = 0;
    let tail = 1;
    queue[0] = 0;
    while (head < tail) {
      const v = queue[head++];
      const a = (v / sizeB) | 0;
      const b = v - a * sizeB;
      const d = prun[v] + 1;
      for (let m = 0; m < nMoves; m++) {
        const nv = moveA[a * nMoves + m] * sizeB + moveB[b * nMoves + m];
        if (prun[nv] < 0) {
          prun[nv] = d;
          queue[tail++] = nv;
        }
      }
    }
    return prun;
  }
  const twistSlicePrun = bfsPair(twistMove, sliceMove, 2187, 495, 18);
  const flipSlicePrun = bfsPair(flipMove, sliceMove, 2048, 495, 18);
  const cpSlicePrun = bfsPair(cpMove, slicePermMove, 40320, 24, 10);
  const epSlicePrun = bfsPair(epMove, slicePermMove, 40320, 24, 10);
  return { twistMove, flipMove, sliceMove, twistPrun, flipPrun, slicePrun, twistSlicePrun, flipSlicePrun, cpMove, epMove, slicePermMove, cpPrun, epPrun, slicePermPrun, cpSlicePrun, epSlicePrun };
}

let TABLES: Tables | null = null;
function tables(): Tables {
  if (TABLES === null) TABLES = buildTables();
  return TABLES;
}


// ------------------------------------------------------------------- search
// A fixed node budget (never the clock) bounds the search, so two runs on
// the same set answer byte for byte the same.
//
// The search is Kociemba's two-phase walk with strong heuristics: phase 1
// (twist, flip, slice) is searched by iterative deepening to its shortest
// depth, its prefixes are enumerated, and phase 2 runs on each prefix with
// a target total in mind. The heuristics use the combined pruning tables
// (twist+slice, flip+slice, corner-permutation+slice, edge-permutation+
// slice), which prune far earlier than the single coordinates alone.


interface SearchState {
  tab: Tables;
  nodes: number;
  nodeCap: number;   // hard cap for this solve call
  aborted: boolean;  // hard cap hit: stop everything
  softCap: number;   // cap for the current phase-2 call
  softHit: boolean;  // soft cap hit: abandon this phase-2 call, keep going
}

function tick(st: SearchState): void {
  st.nodes++;
  if (st.nodes > st.nodeCap) st.aborted = true;
  else if (st.nodes > st.softCap) st.softHit = true;
}

// Phase-1 heuristic: the most moves any coordinate still needs.
function h1(st: SearchState, t: number, f: number, s: number): number {
  const tab = st.tab;
  let h = tab.twistPrun[t];
  if (tab.flipPrun[f] > h) h = tab.flipPrun[f];
  if (tab.slicePrun[s] > h) h = tab.slicePrun[s];
  const ts = tab.twistSlicePrun[t * 495 + s];
  if (ts > h) h = ts;
  const fs = tab.flipSlicePrun[f * 495 + s];
  if (fs > h) h = fs;
  return h;
}

// Phase-2 heuristic.
function h2(st: SearchState, cp: number, ep: number, sp: number): number {
  const tab = st.tab;
  let h = tab.cpPrun[cp];
  if (tab.epPrun[ep] > h) h = tab.epPrun[ep];
  if (tab.slicePermPrun[sp] > h) h = tab.slicePermPrun[sp];
  const cs = tab.cpSlicePrun[cp * 24 + sp];
  if (cs > h) h = cs;
  const es = tab.epSlicePrun[ep * 24 + sp];
  if (es > h) h = es;
  return h;
}

// Phase 1, existence: is there a sequence of at most `toGo` moves that
// brings (twist, flip, slice) into the subgroup? Same-face repeats are
// skipped: a shortest solution never turns one face twice in a row.
function p1Exists(st: SearchState, t: number, f: number, s: number, toGo: number, lastFace: number): boolean {
  tick(st);
  if (st.aborted) return false;
  const h = h1(st, t, f, s);
  if (h === 0) return true;
  if (toGo === 0 || h > toGo) return false;
  const tab = st.tab;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (p1Exists(st, tab.twistMove[t * 18 + m], tab.flipMove[f * 18 + m], tab.sliceMove[s * 18 + m], toGo - 1, face)) return true;
    if (st.aborted) return false;
  }
  return false;
}

// Phase 1, enumeration: collect up to `cap` sequences of exactly `toGo`
// moves that reach the subgroup.
function p1Enum(st: SearchState, t: number, f: number, s: number, toGo: number, lastFace: number, path: number[], out: number[][], cap: number): void {
  if (st.aborted || out.length >= cap) return;
  tick(st);
  if (st.aborted) return;
  const h = h1(st, t, f, s);
  if (h > toGo) return;
  if (toGo === 0) {
    if (h === 0) out.push(path.slice());
    return;
  }
  const tab = st.tab;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    path.push(m);
    p1Enum(st, tab.twistMove[t * 18 + m], tab.flipMove[f * 18 + m], tab.sliceMove[s * 18 + m], toGo - 1, face, path, out, cap);
    path.pop();
    if (st.aborted || out.length >= cap) return;
  }
}

// Phase 2, one depth-limited dive: the first solution found within `toGo`
// moves. Returns true and fills `path` (phase-2 move indices).
function p2Dive(st: SearchState, cp: number, ep: number, sp: number, toGo: number, lastFace: number, path: number[]): boolean {
  tick(st);
  if (st.aborted || st.softHit) return false;
  const h = h2(st, cp, ep, sp);
  if (h === 0) return true;
  if (toGo === 0 || h > toGo) return false;
  const tab = st.tab;
  for (let mi = 0; mi < 10; mi++) {
    const m = PHASE2_MOVES[mi];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    path.push(mi);
    if (p2Dive(st, tab.cpMove[cp * 10 + mi], tab.epMove[ep * 10 + mi], tab.slicePermMove[sp * 10 + mi], toGo - 1, face, path)) return true;
    path.pop();
    if (st.aborted || st.softHit) return false;
  }
  return false;
}

// Phase 2, iterative deepening: the shortest solution up to `limit` moves,
// so a prefix contributes its best phase 2 rather than the first dive's.
function p2Search(st: SearchState, cp: number, ep: number, sp: number, limit: number): number[] | null {
  const h0 = h2(st, cp, ep, sp);
  for (let len = h0; len <= limit; len++) {
    const path: number[] = [];
    if (p2Dive(st, cp, ep, sp, len, -1, path)) return path;
    if (st.aborted || st.softHit) return null;
  }
  return null;
}

// Phase 2, one dive: the first solution within `limit` moves (cheap; the
// first pass uses this to get every cube answered), or null.
function p2DiveOnce(st: SearchState, cp: number, ep: number, sp: number, limit: number): number[] | null {
  const path: number[] = [];
  if (p2Dive(st, cp, ep, sp, limit, -1, path)) return path;
  return null;
}

interface SolveResult { moves: number[]; nodes: number; }

// Solve one cube. Phase 1 is taken at its shortest depth (and one or two
// deeper, where a longer phase 1 can buy a much shorter phase 2). All
// prefixes are ranked by their lower bound (phase-1 length + phase-2
// heuristic) and tried best-first; phase 2 runs on each once - a single
// dive when `deep` is false, iterative deepening to its shortest when
// true - and the best total wins. The walk stops once no untried prefix
// can beat the best, or a solution of `stopAt` moves or fewer is found.
// `p2cap` bounds the nodes spent on one prefix.
function solveCube(cube: Cubie, nodeCap: number, stopAt: number, p2cap: number, deep: boolean): SolveResult {
  const tab = tables();
  const st: SearchState = { tab, nodes: 0, nodeCap, aborted: false, softCap: Infinity, softHit: false };
  const t0 = twistOf(cube.co);
  const f0 = flipOf(cube.eo);
  const s0 = sliceOf(cube.ep);
  const h0 = h1(st, t0, f0, s0);
  let d1min = -1;
  for (let len = h0; len <= 13; len++) {
    if (p1Exists(st, t0, f0, s0, len, -1)) {
      d1min = len;
      break;
    }
    if (st.aborted) return { moves: [], nodes: st.nodes };
  }
  if (d1min < 0) return { moves: [], nodes: st.nodes };

  // Collect prefixes at the shortest depth and one or two deeper, with
  // their phase-2 start coordinates and lower bound, best-first.
  interface Cand { d1: number; prefix: number[]; cp: number; ep: number; sp: number; lb: number; }
  const cands: Cand[] = [];
  const caps = [100, 100, 40];
  for (let extra = 0; extra < 3; extra++) {
    const d1 = d1min + extra;
    if (st.aborted) break;
    const prefixes: number[][] = [];
    p1Enum(st, t0, f0, s0, d1, -1, [], prefixes, caps[extra]);
    for (const prefix of prefixes) {
      const c2 = cloneCubie(cube);
      for (const m of prefix) applyMove(c2, m);
      const cp = permToIndex(c2.cp);
      const ep = permToIndex(c2.ep.slice(0, 8));
      const sp = permToIndex(c2.ep.slice(8).map((x) => x - 8));
      cands.push({ d1, prefix, cp, ep, sp, lb: d1 + h2(st, cp, ep, sp) });
    }
  }
  cands.sort((a, b) => a.lb - b.lb);

  let bestLen = Infinity;
  let bestMoves: number[] = [];
  for (const cand of cands) {
    if (st.aborted || bestLen <= stopAt) break;
    if (cand.lb >= bestLen) break; // no untried prefix can beat the best
    const limit = 24 - cand.d1;
    if (cand.lb - cand.d1 > limit) continue;
    const savedCap = st.softCap;
    st.softCap = Math.min(savedCap, st.nodes + p2cap);
    st.softHit = false;
    const found2 = deep ? p2Search(st, cand.cp, cand.ep, cand.sp, limit) : p2DiveOnce(st, cand.cp, cand.ep, cand.sp, limit);
    st.softCap = savedCap;
    st.softHit = false;
    if (st.aborted) break;
    if (found2 !== null && cand.d1 + found2.length < bestLen) {
      bestLen = cand.d1 + found2.length;
      bestMoves = cand.prefix.concat(found2.map((mi) => PHASE2_MOVES[mi]));
    }
  }
  return { moves: bestMoves, nodes: st.nodes };
}

// --------------------------------------------------------------------- main
// Work budget for the whole set, counted in search nodes: deterministic, and
// sized so the slowest run stays well inside the 60-second wall.
const TOTAL_NODES = 80_000_000;
const FIRST_PASS_CAP = 5_000_000;
const SECOND_PASS_CAP = 8_000_000;

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  const ids = readdirSync(I).sort();
  const cubes: { id: string; cube: Cubie | null }[] = [];
  for (const id of ids) {
    let cube: Cubie | null = null;
    try {
      cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    } catch {
      cube = null;
    }
    cubes.push({ id, cube });
  }
  const answers = new Map<string, number[]>();
  let used = 0;
  for (const { id, cube } of cubes) {
    if (cube === null) {
      answers.set(id, []);
      continue;
    }
    const cap = Math.min(FIRST_PASS_CAP, TOTAL_NODES - used);
    if (cap <= 0) {
      answers.set(id, []);
      continue;
    }
    const r = solveCube(cube, cap, 21, 250_000, true);
    used += r.nodes;
    answers.set(id, r.moves);
  }
  // Second pass: spend what is left on the cubes still above 19 moves.
  for (const { id, cube } of cubes) {
    if (cube === null) continue;
    const cur = answers.get(id) ?? [];
    if (cur.length > 0 && cur.length <= 19) continue;
    const remaining = TOTAL_NODES - used;
    if (remaining <= 0) break;
    const r = solveCube(cube, Math.min(SECOND_PASS_CAP, remaining), 19, 800_000, true);
    used += r.nodes;
    if (r.moves.length > 0 && (cur.length === 0 || r.moves.length < cur.length)) answers.set(id, r.moves);
  }
  for (const { id } of cubes) {
    const moves = answers.get(id) ?? [];
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
  }
}

main();

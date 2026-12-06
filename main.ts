// rubiks-cube-solver — an original solver for the make.fun rubiks-cube-solver-01-run-20261206 bounty.
//
// Strategy, per cube (all budgets are deterministic node counts; the program never reads a clock,
// so two executions on the same set always produce byte-identical output):
//
//   1. A Kociemba-style two-phase search (phase 1 into the subgroup H = <U, D, R2, L2, F2, B2>,
//      phase 2 inside H) runs first with a modest node budget. It is fast and always finds a
//      solution of roughly twenty moves, so a valid answer for the cube is secured up front.
//   2. The same two-phase search also runs on the inverse cube (a different phase split of
//      the same problem), and the better of the two solutions wins. Before all that, a short
//      whole-cube IDA* attempt (heuristic: the maximum of several exact pattern-database
//      distances — corner permutation, corner twist x edge flip, twist x slice, flip x
//      slice, and two six-edge permutation halves) runs with a small node budget: on an
//      unusually easy cube it returns the optimal solution outright.
//
// All pruning tables are built from scratch at start-up by breadth-first search over small
// coordinate projections of the cube; nothing is loaded from disk or the network.
//
// I/O contract (from the kit): instances are the subdirectories of $MAKEFUN_INPUT_DIR
// (default /input); instance <id> holds cube.txt with the 54-letter facelet string in
// Kociemba's order (faces U, R, F, D, L, B). The answer for <id> is written to
// $MAKEFUN_OUTPUT_DIR/<id>/solution.txt (default /output), moves separated by spaces in the
// half-turn metric (U, U2, U', ...). The whole set shares one 60 s wall, budgeted here by work.

import { mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

/* ------------------------------------------------------------------ *
 *  Cube model (cubie form: corner/edge permutation and orientation)  *
 * ------------------------------------------------------------------ */

const FACES = 'URFDLB';

// The six clockwise quarter turns as cubie permutations, in the face order U, R, F, D, L, B.
// Corners are numbered URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB; edges UR, UF, UL, UB, DR, DF,
// DL, DB, FR, FL, BL, BR. cp[i] is the corner that sits at corner position i, co[i] its twist.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];

// Facelet indices of each cubie's stickers, in the net order of the task (face base offsets
// U=0, R=9, F=18, D=27, L=36, B=45, facelets numbered 1..9 row by row from outside).
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

/** Parse a 54-letter facelet string into cubie form, or return null if it names no cube. */
function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const seenC = new Set(), seenE = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const want = s[CORNER_FACELET[i][ori]] + s[CORNER_FACELET[i][(ori + 1) % 3]] + s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.indexOf(want);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.indexOf(a + b), o = 0;
    if (j < 0) { j = EDGE_COLOR.indexOf(b + a); o = 1; }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}

/** Compose: the cube `a` followed by the cube `b` (both in cubie form). */
function multiply(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) {
    cp[i] = a.cp[b.cp[i]];
    co[i] = (a.co[b.cp[i]] + b.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    ep[i] = a.ep[b.ep[i]];
    eo[i] = (a.eo[b.ep[i]] + b.eo[i]) % 2;
  }
  return { cp, co, ep, eo };
}

const IDENTITY = () => ({
  cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
  ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
});

// MOVE_CUBE[m] for m = face * 3 + power (power 0: quarter, 1: half, 2: counter-quarter).
const MOVE_CUBE = [];
for (let face = 0; face < 6; face++) {
  let acc = IDENTITY();
  for (let power = 0; power < 3; power++) {
    acc = multiply(acc, BASIC[face]);
    MOVE_CUBE.push(acc);
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const isSolved = (c) =>
  c.cp.every((v, i) => v === i && c.co[i] === 0) && c.ep.every((v, i) => v === i && c.eo[i] === 0);

/* ------------------------------------------------------- *
 *  Coordinates and their move tables                      *
 *  Every coordinate is 0 exactly on the solved cube.      *
 * ------------------------------------------------------- */

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n <= 12; n++) {
  BINOM.push([]);
  for (let k = 0; k <= 12; k++) {
    BINOM[n].push(k > n ? 0 : k === 0 || k === n ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]);
  }
}

function permRank(p, n) {
  let rank = 0;
  for (let i = 0; i < n - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) c++;
    rank += c * FACT[n - 1 - i];
  }
  return rank;
}

function permUnrank(rank, n) {
  const p = new Array(n);
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const idx = (rank / f) | 0;
    rank -= idx * f;
    p[i] = avail.splice(idx, 1)[0];
  }
  return p;
}

// Corner twist: base-3 number of the first seven twists (the eighth is forced). 0..2186.
const TWIST_N = 2187;
const twistCoord = (c) => {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + c.co[i];
  return t;
};
const twistCube = (t) => {
  const c = IDENTITY();
  let sum = 0;
  for (let i = 6; i >= 0; i--) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
};

// Edge flip: binary number of the first eleven flips (the twelfth is forced). 0..2047.
const FLIP_N = 2048;
const flipCoord = (c) => {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + c.eo[i];
  return f;
};
const flipCube = (f) => {
  const c = IDENTITY();
  let sum = 0;
  for (let i = 10; i >= 0; i--) { c.eo[i] = f % 2; sum += c.eo[i]; f = (f / 2) | 0; }
  c.eo[11] = sum % 2;
  return c;
};

// Slice: combinatorial rank of the positions of the four middle-slice edges (ids 8..11),
// reflected so the solved cube is 0. 0..494.
const SLICE_N = 495;
function sliceCoord(c) {
  const q = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) q.push(i);
  let rank = 0;
  for (let t = 0; t < 4; t++) rank += BINOM[11 - q[3 - t]][t + 1];
  return rank;
}
function sliceCube(coord) {
  const c = IDENTITY();
  const s = [0, 0, 0, 0];
  let rem = coord;
  for (let t = 3; t >= 0; t--) {
    let v = t;
    while (BINOM[v + 1][t + 1] <= rem) v++;
    s[t] = v;
    rem -= BINOM[v][t + 1];
  }
  const q = [11 - s[3], 11 - s[2], 11 - s[1], 11 - s[0]]; // ascending positions of slice edges
  const inSlice = new Set(q);
  let sliceEdge = 8, otherEdge = 0;
  for (let i = 0; i < 12; i++) c.ep[i] = inSlice.has(i) ? sliceEdge++ : otherEdge++;
  return c;
}

// Corner permutation: Lehmer rank of cp. 0..40319.
const CPERM_N = 40320;
const cpermCoord = (c) => permRank(c.cp, 8);
const cpermCube = (coord) => {
  const c = IDENTITY();
  c.cp = permUnrank(coord, 8);
  return c;
};

// Phase-2 only coordinates (defined on cubes of the subgroup H, where the slice edges are in
// the slice): permutation of the eight U/D edges in positions 0..7, and of the slice edges
// within positions 8..11.
const udpermCoord = (c) => permRank(c.ep.slice(0, 8), 8);
const udpermCube = (coord) => {
  const c = IDENTITY();
  const p = permUnrank(coord, 8);
  for (let i = 0; i < 8; i++) c.ep[i] = p[i];
  return c;
};
const slicepermCoord = (c) => permRank(c.ep.slice(8).map((v) => v - 8), 4);
const slicepermCube = (coord) => {
  const c = IDENTITY();
  const p = permUnrank(coord, 4);
  for (let i = 0; i < 4; i++) c.ep[8 + i] = p[i] + 8;
  return c;
};

/** Move table for one coordinate: table[coord * 18 + move] = the coordinate after the move. */
function buildMoveTable(size, toCube, coordOf) {
  const table = new Uint16Array(size * 18);
  for (let coord = 0; coord < size; coord++) {
    const rep = toCube(coord);
    for (let m = 0; m < 18; m++) table[coord * 18 + m] = coordOf(multiply(rep, MOVE_CUBE[m]));
  }
  return table;
}

const twistMT = buildMoveTable(TWIST_N, twistCube, twistCoord);
const flipMT = buildMoveTable(FLIP_N, flipCube, flipCoord);
const sliceMT = buildMoveTable(SLICE_N, sliceCube, sliceCoord);
const cpermMT = buildMoveTable(CPERM_N, cpermCube, cpermCoord);
const udpermMT = buildMoveTable(CPERM_N, udpermCube, udpermCoord);
const slicepermMT = buildMoveTable(24, slicepermCube, slicepermCoord);

// Edge-permutation coordinates for two halves of the edge set (ids 0..5 and 6..11): the
// coordinate is the rank of the tuple of positions of those six edges, one of P(12, 6) =
// 665,280 values. Together the two coordinates pin every edge, which the search's goal
// test relies on, and their exact distances strengthen the heuristic.
const EP6_N = 665280;
const EP6_W = [55440, 5040, 504, 56, 7, 1]; // P(11 - t, 5 - t)
const EP6_SUBSETS = [
  [0, 1, 2, 3, 4, 5],
  [6, 7, 8, 9, 10, 11],
];

function rankTuple6(tuple) {
  let r = 0;
  for (let t = 0; t < 6; t++) {
    let c = tuple[t];
    for (let u = 0; u < t; u++) if (tuple[u] < tuple[t]) c--;
    r += c * EP6_W[t];
  }
  return r;
}

function unrankTuple6(coord, out) {
  let used = 0;
  for (let t = 0; t < 6; t++) {
    let c = (coord / EP6_W[t]) | 0;
    coord -= c * EP6_W[t];
    let x = -1;
    for (let k = 0; k <= c; k++) {
      x++;
      while (used & (1 << x)) x++;
    }
    out[t] = x;
    used |= 1 << x;
  }
}

function ep6Coord(c, subset) {
  const pos = new Array(12);
  for (let i = 0; i < 12; i++) pos[c.ep[i]] = i;
  return rankTuple6(subset.map((e) => pos[e]));
}

// POS_DEST[m][x] = the position the edge sitting at position x moves to under move m.
const POS_DEST = MOVE_CUBE.map((mc) => {
  const dest = new Array(12);
  for (let to = 0; to < 12; to++) dest[mc.ep[to]] = to;
  return dest;
});

function buildEp6MoveTable() {
  // The transition of a position tuple under a move does not depend on which six edges the
  // tuple tracks, so one table serves both edge halves.
  const mt = new Uint32Array(EP6_N * 18);
  const tuple = new Array(6), moved = new Array(6);
  for (let coord = 0; coord < EP6_N; coord++) {
    unrankTuple6(coord, tuple);
    const base = coord * 18;
    for (let m = 0; m < 18; m++) {
      const dest = POS_DEST[m];
      for (let t = 0; t < 6; t++) moved[t] = dest[tuple[t]];
      mt[base + m] = rankTuple6(moved);
    }
  }
  return mt;
}

const ep6MT = buildEp6MoveTable();

/* ------------------------------------------------------- *
 *  Distance (pruning) tables by breadth-first search      *
 * ------------------------------------------------------- */

const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];
// The moves that keep a cube of H inside H: U and D turns of any power, half turns of R, L, F, B.
const PHASE2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

/** Exact distances of a single coordinate from solved. */
function bfsSingle(mt, size, moves) {
  const dist = new Uint8Array(size).fill(255);
  dist[0] = 0;
  let frontier = [0];
  let d = 0;
  while (frontier.length > 0) {
    const next = [];
    for (const coord of frontier) {
      const base = coord * 18;
      for (const m of moves) {
        const c2 = mt[base + m];
        if (dist[c2] === 255) { dist[c2] = d + 1; next.push(c2); }
      }
    }
    frontier = next;
    d++;
  }
  return dist;
}

/** Exact distances of a pair of coordinates (index a * sizeB + b) from solved. */
function bfsPair(mtA, sizeA, mtB, sizeB, moves) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  dist[0] = 0;
  let frontier = [0];
  let d = 0;
  while (frontier.length > 0) {
    const next = [];
    for (const idx of frontier) {
      const a = (idx / sizeB) | 0, b = idx % sizeB;
      const baseA = a * 18, baseB = b * 18;
      for (const m of moves) {
        const idx2 = mtA[baseA + m] * sizeB + mtB[baseB + m];
        if (dist[idx2] === 255) { dist[idx2] = d + 1; next.push(idx2); }
      }
    }
    frontier = next;
    d++;
  }
  return dist;
}

const distCP = bfsSingle(cpermMT, CPERM_N, ALL_MOVES);
const distTS = bfsPair(twistMT, TWIST_N, sliceMT, SLICE_N, ALL_MOVES);
const distFS = bfsPair(flipMT, FLIP_N, sliceMT, SLICE_N, ALL_MOVES);
const distTF = bfsPair(twistMT, TWIST_N, flipMT, FLIP_N, ALL_MOVES);
const distCPSP = bfsPair(cpermMT, CPERM_N, slicepermMT, 24, PHASE2_MOVES);
const distUDSP = bfsPair(udpermMT, CPERM_N, slicepermMT, 24, PHASE2_MOVES);
const distEP6 = bfsSingle(ep6MT, EP6_N, ALL_MOVES); // one table: both edge halves share its graph

/* ------------------------------------------------------- *
 *  Search machinery                                       *
 * ------------------------------------------------------- */

class BudgetOut extends Error {}

// Move pruning shared by all searches: on the same axis as the previous move, faces must
// strictly increase (same-axis moves commute, so every solution has an equivalent canonical
// one of no greater length); the same face twice in a row is never useful.
const FACE_OF = ALL_MOVES.map((m) => (m / 3) | 0);
// The axis of a face: U and D share axis 0, R and L axis 1, F and B axis 2 (face % 3).
const axisOfFace = (f) => f % 3;

function allowedMoves(prevFace) {
  const out = [];
  for (let m = 0; m < 18; m++) {
    const f = FACE_OF[m];
    if (prevFace >= 0) {
      if (f === prevFace) continue;
      if (axisOfFace(f) === axisOfFace(prevFace) && f < prevFace) continue;
    }
    out.push(m);
  }
  return out;
}
const MOVES_AFTER = [allowedMoves(-1)];
for (let f = 0; f < 6; f++) MOVES_AFTER.push(allowedMoves(f));

/* ---------------- Full-cube IDA* (optimal) ---------------- */

const optState = { nodes: 0, budget: 0, found: false, path: [] };

function optHeuristic(tw, fl, sl, cp, ea, eb) {
  let h = distTF[tw * FLIP_N + fl];
  const a = distTS[tw * SLICE_N + sl];
  if (a > h) h = a;
  const b = distFS[fl * SLICE_N + sl];
  if (b > h) h = b;
  const c = distCP[cp];
  if (c > h) h = c;
  const d = distEP6[ea];
  if (d > h) h = d;
  const e = distEP6[eb];
  if (e > h) h = e;
  return h;
}

// Depth-first search bounded by f = g + h <= bound; returns the smallest f that exceeded the
// bound (the next IDA* bound), or -1 when the goal was reached (optState.path then holds it).
// The goal test h === 0 is sound: it forces twist = flip = 0, corner permutation identity and
// both edge-half coordinates 0, which together pin every cubie.
function optDfs(tw, fl, sl, cp, ea, eb, g, bound, prevFace) {
  if (++optState.nodes > optState.budget) throw new BudgetOut();
  const h = optHeuristic(tw, fl, sl, cp, ea, eb);
  const f = g + h;
  if (f > bound) return f;
  if (h === 0) { optState.found = true; return -1; }
  let next = Infinity;
  const moves = MOVES_AFTER[prevFace + 1];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    optState.path.push(m);
    const r = optDfs(
      twistMT[tw * 18 + m], flipMT[fl * 18 + m], sliceMT[sl * 18 + m], cpermMT[cp * 18 + m],
      ep6MT[ea * 18 + m], ep6MT[eb * 18 + m],
      g + 1, bound, FACE_OF[m],
    );
    if (optState.found) return -1;
    optState.path.pop();
    if (r < next) next = r;
  }
  return next;
}

/** Shortest solution of the cube with length at most maxDepth, or null when the node
 *  budget runs out first (or no solution that short exists). */
function solveOptimal(cube, budget, maxDepth) {
  const tw = twistCoord(cube), fl = flipCoord(cube), sl = sliceCoord(cube), cp = cpermCoord(cube);
  const ea = ep6Coord(cube, EP6_SUBSETS[0]), eb = ep6Coord(cube, EP6_SUBSETS[1]);
  optState.nodes = 0;
  optState.budget = budget;
  optState.found = false;
  optState.path = [];
  let bound = optHeuristic(tw, fl, sl, cp, ea, eb);
  if (bound > maxDepth) return null;
  try {
    while (!optState.found) {
      const next = optDfs(tw, fl, sl, cp, ea, eb, 0, bound, -1);
      if (optState.found) break;
      if (!isFinite(next) || next > maxDepth) return null;
      bound = next;
    }
  } catch (e) {
    if (e instanceof BudgetOut) return null;
    throw e;
  }
  return optState.path.slice();
}

/* ---------------- Cube utilities for the driver ---------------- */

/** The inverse of a cubie cube. */
function cubeInverse(c) {
  const inv = IDENTITY();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

function applyMoves(cube, moves) {
  let c = cube;
  for (const m of moves) c = multiply(c, MOVE_CUBE[m]);
  return c;
}

/** The move sequence that undoes `moves` (reverse order, each turn inverted). If `moves`
 *  solves the inverse of a cube, this solves the cube itself. */
function invertSolution(moves) {
  const out = [];
  for (let i = moves.length - 1; i >= 0; i--) {
    const face = (moves[i] / 3) | 0, power = moves[i] % 3;
    out.push(face * 3 + (2 - power));
  }
  return out;
}

/* ---------------- Two-phase search (fallback) ---------------- */

const tpState = { nodes: 0, budget: 0 };

// Phase 1: enumerate move lists of length exactly `depth` that reach H (twist = flip =
// slice = 0), up to `cap` of them. A prefix may pass through H earlier; only its end counts.
function phase1EnumDfs(tw, fl, sl, g, depth, prevFace, path, out, cap) {
  if (++tpState.nodes > tpState.budget) throw new BudgetOut();
  let h = distTS[tw * SLICE_N + sl];
  const b = distFS[fl * SLICE_N + sl];
  if (b > h) h = b;
  if (g + h > depth) return;
  if (h === 0 && g === depth) { out.push(path.slice()); return; }
  if (g === depth) return;
  const moves = MOVES_AFTER[prevFace + 1];
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i];
    path.push(m);
    phase1EnumDfs(twistMT[tw * 18 + m], flipMT[fl * 18 + m], sliceMT[sl * 18 + m], g + 1, depth, FACE_OF[m], path, out, cap);
    path.pop();
    if (out.length >= cap) return;
  }
}

function enumeratePhase1(cube, depth, cap) {
  const out = [];
  phase1EnumDfs(twistCoord(cube), flipCoord(cube), sliceCoord(cube), 0, depth, -1, [], out, cap);
  return out;
}

// Phase 2: solve inside H. Returns a move list of length <= bound, or null.
function phase2Heuristic(cp, ud, sp) {
  let h = distCPSP[cp * 24 + sp];
  const b = distUDSP[ud * 24 + sp];
  if (b > h) h = b;
  const c = distCP[cp];
  if (c > h) h = c;
  return h;
}

function phase2Dfs(cp, ud, sp, g, bound, prevFace, path) {
  if (++tpState.nodes > tpState.budget) throw new BudgetOut();
  const h = phase2Heuristic(cp, ud, sp);
  const f = g + h;
  if (f > bound) return f;
  if (h === 0) return -1;
  let next = Infinity;
  for (const m of PHASE2_MOVES) {
    const face = FACE_OF[m];
    if (prevFace >= 0) {
      if (face === prevFace) continue;
      if (axisOfFace(face) === axisOfFace(prevFace) && face < prevFace) continue;
    }
    path.push(m);
    const r = phase2Dfs(cpermMT[cp * 18 + m], udpermMT[ud * 18 + m], slicepermMT[sp * 18 + m], g + 1, bound, face, path);
    if (r === -1) return -1;
    path.pop();
    if (r < next) next = r;
  }
  return next;
}

function solvePhase2(cube, maxDepth, prevFace = -1) {
  const cp = cpermCoord(cube), ud = udpermCoord(cube), sp = slicepermCoord(cube);
  let bound = phase2Heuristic(cp, ud, sp);
  while (bound <= maxDepth) {
    const path = [];
    const r = phase2Dfs(cp, ud, sp, 0, bound, prevFace, path);
    if (r === -1) return path;
    if (!isFinite(r)) return null;
    bound = r;
  }
  return null;
}

/**
 * Two-phase solve: for each phase-1 depth, enumerate a batch of phase-1 prefixes, rank them
 * by their phase-2 lower bound, and solve the most promising ones optimally inside H; keep
 * the shortest total. Returns a move list, or null when the node budget runs out first.
 */
function solveTwoPhase(cube, budget) {
  tpState.nodes = 0;
  tpState.budget = budget;
  let best = null;
  let h1 = distTS[twistCoord(cube) * SLICE_N + sliceCoord(cube)];
  const hb = distFS[flipCoord(cube) * SLICE_N + sliceCoord(cube)];
  if (hb > h1) h1 = hb;
  try {
    for (let d1 = h1; d1 <= 16; d1++) {
      if (best !== null && d1 >= best.length) break;
      const prefixes = enumeratePhase1(cube, d1, 1500);
      const candidates = [];
      for (const p1 of prefixes) {
        let mid = cube;
        for (const m of p1) mid = multiply(mid, MOVE_CUBE[m]);
        const h2 = phase2Heuristic(cpermCoord(mid), udpermCoord(mid), slicepermCoord(mid));
        candidates.push({ p1, mid, h2 });
      }
      candidates.sort((x, y) => x.h2 - y.h2);
      for (const { p1, mid, h2 } of candidates) {
        if (best !== null && d1 + h2 >= best.length) continue;
        const cap = best === null ? 20 : best.length - d1 - 1;
        const p2 = solvePhase2(mid, cap, FACE_OF[p1[p1.length - 1]]);
        if (p2 !== null) best = p1.concat(p2);
      }
    }
  } catch (e) {
    if (e instanceof BudgetOut) return best;
    throw e;
  }
  return best;
}

/* ------------------------------------------------------- *
 *  Driver                                                 *
 * ------------------------------------------------------- */

// Deterministic work budgets (nodes), sized so the whole set finishes far inside the wall
// even on a slower machine: a short optimal attempt first (an easy cube may collapse
// outright), then the two-phase search on the cube and on its inverse, each of which
// secures a valid solution early and spends the rest of its budget shortening it. Budgets
// are node counts, never clock readings, so runs are reproducible byte for byte.
const OPTIMAL_ATTEMPT_BUDGET = 1_500_000;
const TWO_PHASE_BUDGET = 12_000_000;

/** Merge neighbouring turns of the same face (powers add mod 4); never changes validity. */
function simplify(moves) {
  const out = [];
  for (const m of moves) {
    const face = (m / 3) | 0, power = m % 3;
    const last = out[out.length - 1];
    if (last !== undefined && ((last / 3) | 0) === face) {
      const total = (last % 3) + 1 + (power + 1); // quarter-turn counts, mod 4
      out.pop();
      if (total % 4 !== 0) out.push(face * 3 + (total % 4) - 1);
    } else {
      out.push(m);
    }
  }
  return out;
}

function solveCube(cube) {
  if (isSolved(cube)) return [];
  const optimal = solveOptimal(cube, OPTIMAL_ATTEMPT_BUDGET, 20);
  if (optimal !== null) return simplify(optimal);
  let best = solveTwoPhase(cube, TWO_PHASE_BUDGET);
  const inverse = solveTwoPhase(cubeInverse(cube), TWO_PHASE_BUDGET);
  if (inverse !== null) {
    const flipped = invertSolution(inverse);
    if (best === null || flipped.length < best.length) best = flipped;
  }
  if (best === null) best = solveTwoPhase(cube, 6 * TWO_PHASE_BUDGET);
  if (best === null) return []; // unreachable in practice; keeps the answer well-formed
  const answer = simplify(best);
  return isSolved(applyMoves(cube, answer)) ? answer : [];
}

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

for (const id of readdirSync(INPUT_DIR).sort()) {
  const dir = join(INPUT_DIR, id);
  if (!statSync(dir).isDirectory()) continue;
  let solution = [];
  try {
    const cube = fromFacelets(readFileSync(join(dir, 'cube.txt'), 'utf8').trim());
    if (cube !== null) solution = solveCube(cube);
  } catch {
    solution = [];
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), solution.map(moveName).join(' ') + '\n');
}

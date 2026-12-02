// Rubik's Cube solver: Kociemba two-phase search, run over six whole-cube axes
// and the inverse cube, keeping the shortest solution found within a fixed,
// deterministic node budget per view. No clock is read anywhere: the search
// counts nodes only, so two runs write identical bytes.
//
// Usage (as graded): node /bot/main.ts reads /input/<id>/cube.txt and writes
// /output/<id>/solution.txt. MAKEFUN_INPUT_DIR / MAKEFUN_OUTPUT_DIR override
// the directories for local runs.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const NODES_PER_VIEW = 300000;
const MAX_LEN = 22;

// ---------------------------------------------------------------- cube model
// A face turn as a cubie permutation plus orientation changes. Corners are
// URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB FR FL BL BR.
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  constructor(o) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }
  multiply(m) {
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[m.cp[i]]; co[i] = (this.co[m.cp[i]] + m.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[m.ep[i]]; eo[i] = (this.eo[m.ep[i]] + m.eo[i]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  // Move number m: face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
  turn(m) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.multiply(face);
    return this;
  }
  apply(moves) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  static fromFacelets(s) {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const f = (face, n) => 9 * FACES.indexOf(face) + n - 1;
    const CF = [
      [f('U', 9), f('R', 1), f('F', 3)], [f('U', 7), f('F', 1), f('L', 3)],
      [f('U', 1), f('L', 1), f('B', 3)], [f('U', 3), f('B', 1), f('R', 3)],
      [f('D', 3), f('F', 9), f('R', 7)], [f('D', 1), f('L', 9), f('F', 7)],
      [f('D', 7), f('B', 9), f('L', 7)], [f('D', 9), f('R', 9), f('B', 7)],
    ];
    const EF = [
      [f('U', 6), f('R', 2)], [f('U', 8), f('F', 2)], [f('U', 4), f('L', 2)], [f('U', 2), f('B', 2)],
      [f('D', 6), f('R', 8)], [f('D', 2), f('F', 8)], [f('D', 4), f('L', 8)], [f('D', 8), f('B', 8)],
      [f('F', 6), f('R', 4)], [f('F', 4), f('L', 6)], [f('B', 6), f('L', 4)], [f('B', 4), f('R', 6)],
    ];
    const CC = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
    const EC = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
    const c = new Cube();
    const seenC = new Set();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const j = CC.findIndex((cc) => cc[0] === s[CF[i][ori]] && cc[1] === s[CF[i][(ori + 1) % 3]] && cc[2] === s[CF[i][(ori + 2) % 3]]);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set();
    for (let i = 0; i < 12; i++) {
      const a = s[EF[i][0]], b = s[EF[i][1]];
      let j = EC.findIndex((ec) => ec[0] === a && ec[1] === b);
      let o = 0;
      if (j < 0) { j = EC.findIndex((ec) => ec[0] === b && ec[1] === a); o = 1; }
      if (j < 0 || seenE.has(j)) return null;
      seenE.add(j);
      c.ep[i] = j; c.eo[i] = o;
    }
    return c;
  }
}

const moveName = (m) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invertMoves = (moves) => moves.slice().reverse().map((m) => {
  const f = (m / 3) | 0, p = m % 3;
  return f * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
});
function inverseCube(c) {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

// Conjugation by the 90-degree whole-cube rotation about the UD axis
// (x,z)->(z,-x), built via facelets: rotate sticker positions, then relabel
// colours so centres read solved again. Verified (conj90b): single moves map
// to the face-mapped move, conj(C o m) = conj(C) o g(m), order 4, and the
// phase-2 subgroup is closed under it, so the (twist,flip) distance of the
// conjugated state is an admissible phase-1 lower bound.
// Conjugate pruning is always on (verified gain, see sprint2 notes).
const CONJ90_ON = true;
const GFACE90 = [0, 5, 1, 3, 2, 4];
const CONJMOVE90 = Array.from({ length: 18 }, (_, m) => GFACE90[(m / 3) | 0] * 3 + (m % 3));
// Direct 90-degree UD conjugation (verified 500/500 against the facelet
// construction in conj90-direct-check.mjs): cp'[g(p)] = g(cp[p]) with co
// preserved; ep'[g(p)] = g(ep[p]); eo'[g(p)] = eo[p] ^ (p slice) ^ (cubie
// slice). The double flip is because both the position's EF order and the
// cubie's EC order reverse for slice edges under this rotation.
const POS_C90 = [3, 0, 1, 2, 7, 4, 5, 6];
const POS_E90 = [3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10];
const conjCube90 = (C) => {
  const R = new Cube();
  for (let p = 0; p < 8; p++) { R.cp[POS_C90[p]] = POS_C90[C.cp[p]]; R.co[POS_C90[p]] = C.co[p]; }
  for (let p = 0; p < 12; p++) { R.ep[POS_E90[p]] = POS_E90[C.ep[p]]; R.eo[POS_E90[p]] = C.eo[p] ^ (p >= 8 ? 1 : 0) ^ (C.ep[p] >= 8 ? 1 : 0); }
  return R;
};

// Merge adjacent same-axis moves (and the opposite-face sandwich case) in a
// concatenated move list. Power encoding: 0 quarter, 1 half, 2 counter.
// Combining p and q on one face gives (p + q + 1) % 4, where 3 cancels.
function mergeMoves(moves) {
  const out = [];
  for (const m of moves) {
    if (out.length === 0) { out.push(m); continue; }
    const axisCur = (m / 3) | 0;
    const axisLast = (out[out.length - 1] / 3) | 0;
    if (axisCur === axisLast) {
      const pow = (m % 3 + out[out.length - 1] % 3 + 1) % 4;
      if (pow === 3) out.pop(); else out[out.length - 1] = axisCur * 3 + pow;
      continue;
    }
    if (out.length > 1 && axisCur % 3 === axisLast % 3 &&
        axisCur === ((out[out.length - 2] / 3) | 0)) {
      const pow = (m % 3 + out[out.length - 2] % 3 + 1) % 4;
      if (pow === 3) {
        out[out.length - 2] = out[out.length - 1];
        out.pop();
      } else {
        out[out.length - 2] = axisCur * 3 + pow;
      }
      continue;
    }
    out.push(m);
  }
  return out;
}

// All canonical pre-move sequences of length 0..maxLen (no face twice in a
// row, opposite faces only in U-then-D / R-then-L / F-then-B order).
function enumQ(maxLen) {
  const out = [[]];
  const rec = (cur, last) => {
    if (cur.length >= maxLen) return;
    for (const m of NEXT1[last]) {
      cur.push(m);
      out.push(cur.slice());
      rec(cur, (m / 3) | 0);
      cur.pop();
    }
  };
  rec([], 6);
  return out;
}

// ---------------------------------------------------------------- coordinates
const factorial = (n) => { let r = 1; for (let i = 2; i <= n; i++) r *= i; return r; };
const choose = (n, k) => {
  if (n < k) return 0;
  if (k > n / 2) k = n - k;
  let s = 1;
  for (let i = n, j = 1; i !== n - k; i--, j++) { s *= i; s /= j; }
  return s;
};
const rotLeft = (a, l, r) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotRight = (a, l, r) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

// Index of the permutation of the cubies start..end (corners or edges).
// fromEnd reverses the combination direction (used for the slice edges).
function permIndex(corners, start, end, fromEnd) {
  const maxOur = end - start;
  const maxB = factorial(maxOur + 1);
  const maxAll = corners ? 7 : 11;
  const name = corners ? 'cp' : 'ep';
  const our = new Array(maxOur + 1).fill(0);
  return {
    set(cube, index) {
      for (let i = 0; i <= maxOur; i++) our[i] = i + start;
      let b = index % maxB;
      let a = (index / maxB) | 0;
      const perm = cube[name];
      for (let i = 0; i <= maxAll; i++) perm[i] = -1;
      for (let j = 1; j <= maxOur; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotRight(our, 0, j); k--; }
      }
      let x = maxOur;
      if (fromEnd) {
        for (let j = 0; j <= maxAll; j++) {
          const c = choose(maxAll - j, x + 1);
          if (a - c >= 0) { perm[j] = our[maxOur - x]; a -= c; x--; }
        }
      } else {
        for (let j = maxAll; j >= 0; j--) {
          const c = choose(j, x + 1);
          if (a - c >= 0) { perm[j] = our[x]; a -= c; x--; }
        }
      }
      return cube;
    },
    get(cube) {
      const perm = cube[name];
      for (let i = 0; i <= maxOur; i++) our[i] = -1;
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = maxAll; j >= 0; j--) {
          if (start <= perm[j] && perm[j] <= end) { a += choose(maxAll - j, x + 1); our[maxOur - x] = perm[j]; x++; }
        }
      } else {
        for (let j = 0; j <= maxAll; j++) {
          if (start <= perm[j] && perm[j] <= end) { a += choose(j, x + 1); our[x] = perm[j]; x++; }
        }
      }
      for (let j = maxOur; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotLeft(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * maxB + b;
    },
  };
}

const COORD = {
  twist: {
    set(cube, v) {
      let p = 0;
      for (let i = 6; i >= 0; i--) { cube.co[i] = v % 3; v = (v / 3) | 0; p += cube.co[i]; }
      cube.co[7] = (3 - (p % 3)) % 3;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + cube.co[i]; return v; },
  },
  flip: {
    set(cube, v) {
      let p = 0;
      for (let i = 10; i >= 0; i--) { cube.eo[i] = v % 2; v = (v / 2) | 0; p += cube.eo[i]; }
      cube.eo[11] = (2 - (p % 2)) % 2;
      return cube;
    },
    get(cube) { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + cube.eo[i]; return v; },
  },
  URFtoDLF: permIndex(true, 0, 5, false),
  URtoUL: permIndex(false, 0, 2, false),
  UBtoDF: permIndex(false, 3, 5, false),
  URtoDF: permIndex(false, 0, 5, false),
  FRtoBR: permIndex(false, 8, 11, true),
};

const cornerParity = (cube) => {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (cube.cp[j] > cube.cp[i]) s++;
  return s % 2;
};

// ---------------------------------------------------------------- tables
const N_TWIST = 2187, N_FLIP = 2048, N_FRtoBR = 11880, N_SLICE = 495, N_SLICE2 = 24;
const N_URFtoDLF = 20160, N_URtoDF = 20160, N_URtoUL = 1320, N_UBtoDF = 1320, N_PARITY = 2;
const PARITY_MOVE = [
  [1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1, 1, 0, 1],
  [0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0],
];
// Phase 2 moves: U U2 U' R2 F2 D D2 D' L2 B2.
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
// Moves allowed after a move of face f: no face twice in a row, and opposite
// faces only in the order U-then-D, R-then-L, F-then-B.
const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  }
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

const T = {};

function moveTable(corners, coord, size) {
  const table = new Uint16Array(size * 18);
  const cube = new Cube();
  const apply = corners ? 'corners' : 'edges';
  for (let i = 0; i < size; i++) {
    COORD[coord].set(cube, i);
    for (let j = 0; j < 6; j++) {
      for (let k = 0; k < 3; k++) {
        if (apply === 'corners') cube.multiply(BASIC[j]); else cube.multiply(BASIC[j]);
        // multiply() applies to both corners and edges; the coordinate read
        // below only looks at the part this table tracks.
        table[i * 18 + j * 3 + k] = COORD[coord].get(cube);
      }
      cube.multiply(BASIC[j]);
    }
  }
  return table;
}

function pruningTable(size, moves, next) {
  const table = new Uint8Array(size).fill(255);
  table[0] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) { table[j] = depth + 1; done++; }
      }
    }
  }
  return table;
}

// Queue BFS over a joint coordinate (faster than pruningTable's full scans
// for multi-million-state tables). Index is the mixed-radix combination.
function bfsJoint(sizes, moveTables) {
  const n = sizes.length;
  const total = sizes.reduce((a, b) => a * b, 1);
  const table = new Uint8Array(total).fill(255);
  const queue = new Uint32Array(total);
  let qh = 0, qt = 0;
  table[0] = 0; queue[qt++] = 0;
  const coords = new Array(n);
  while (qh < qt) {
    const s = queue[qh++];
    const d = table[s];
    let rem = s;
    for (let i = n - 1; i >= 0; i--) { coords[i] = rem % sizes[i]; rem = (rem / sizes[i]) | 0; }
    for (let m = 0; m < 18; m++) {
      let ns = 0;
      for (let i = 0; i < n; i++) ns = ns * sizes[i] + moveTables[i][coords[i] * 18 + m];
      if (table[ns] === 255) { table[ns] = d + 1; queue[qt++] = ns; }
    }
  }
  return table;
}

function buildTables() {
  if (T.ready) return;
  T.twist = moveTable(true, 'twist', N_TWIST);
  T.flip = moveTable(false, 'flip', N_FLIP);
  T.FRtoBR = moveTable(false, 'FRtoBR', N_FRtoBR);
  T.URFtoDLF = moveTable(true, 'URFtoDLF', N_URFtoDLF);
  T.URtoDF = moveTable(false, 'URtoDF', N_URtoDF);
  T.URtoUL = moveTable(false, 'URtoUL', N_URtoUL);
  T.UBtoDF = moveTable(false, 'UBtoDF', N_UBtoDF);
  // Merge the two 3-edge coordinates into the 6-edge coordinate. Only the
  // first 336 values of each can occur once the cube is in the phase-2
  // subgroup, so the table is 336 x 336.
  T.merge = new Int16Array(336 * 336);
  const a = new Cube(), b = new Cube();
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      COORD.URtoUL.set(a, x);
      COORD.UBtoDF.set(b, y);
      let v = 0;
      for (let i = 0; i < 8; i++) {
        if (a.ep[i] !== -1) {
          if (b.ep[i] !== -1) { v = -1; break; }
          b.ep[i] = a.ep[i];
        }
      }
      T.merge[x * 336 + y] = v === -1 ? -1 : COORD.URtoDF.get(b);
    }
  }
  const all = Array.from({ length: 18 }, (_, m) => m);
  T.sliceTwist = pruningTable(N_SLICE * N_TWIST, all, (i, m) => {
    const slice = i % N_SLICE;
    const twist = (i / N_SLICE) | 0;
    return T.twist[twist * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceFlip = pruningTable(N_SLICE * N_FLIP, all, (i, m) => {
    const slice = i % N_SLICE;
    const flip = (i / N_SLICE) | 0;
    return T.flip[flip * 18 + m] * N_SLICE + ((T.FRtoBR[slice * 24 * 18 + m] / 24) | 0);
  });
  T.sliceURFtoDLFParity = pruningTable(N_SLICE2 * N_URFtoDLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URFtoDLF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  T.sliceURtoDFParity = pruningTable(N_SLICE2 * N_URtoDF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (T.URtoDF[c * 18 + m] * N_SLICE2 + T.FRtoBR[slice * 18 + m]) * 2 + PARITY_MOVE[parity][m];
  });
  // Slice-only move table: next slice for (slice, move). The slice set after
  // a move depends only on the slice set before it, so the canonical
  // representative (perm 0) gives the right next slice.
  T.sliceMove = new Int16Array(N_SLICE * 18);
  for (let s = 0; s < N_SLICE; s++) for (let m = 0; m < 18; m++) T.sliceMove[s * 18 + m] = (T.FRtoBR[(s * 24) * 18 + m] / 24) | 0;
  // (twist, flip) joint pruning table for phase 1: fixing twist+flip is
  // necessary to reach the phase-2 subgroup, so it is a valid phase-1
  // lower bound and strengthens the pruning.
  T.twistFlip = bfsJoint([N_TWIST, N_FLIP], [T.twist, T.flip]);
  buildTFS();
  T.ready = true;
}

// --- Truncated (twist,flip,slice) joint pruning, sprint4: membership filter.
// Exact BFS to R=6 (1,138,856 states) in a small hash; every R<=6 state and
// every 18 successors of every depth-6 state go into a k=2 bit filter of
// 2^25 bits (32 MiB). A filter MISS means phase-1 distance > 7 (safe prune);
// a HIT means "maybe <= 7" (false positives only weaken pruning, never cut
// a real solution). The R6 hash is kept for dist1Of (cold path): exact
// distance if <= 6, else 7 (a valid lower bound). Filter lookups replace the
// 167 MB open-addressing hash (avg 1.68 probes, ~200 ns) with 2 bit tests
// into a 32 MiB table.
const TFS_R = 7;
const TFS_F_BITS = 28; // 2^28 bits = 268M bits = 32 MiB
const TFS_F_WORDS = 1 << (TFS_F_BITS - 5);
const TFS_F_MASK = (1 << TFS_F_BITS) - 1;
function tfsHash(k, seed) {
  let x = (Math.imul(k ^ seed, 2654435761) >>> 0);
  x ^= x >>> 16;
  x = Math.imul(x, 0x7feb352d);
  x ^= x >>> 15;
  return x >>> 0;
}
function buildTFS() {
  if (T.tfs) return;
  const R = 6;
  const capBits = 21;
  const cap = 1 << capBits;
  const mask = cap - 1;
  const keys = new Uint32Array(cap).fill(0xFFFFFFFF);
  const dists = new Uint8Array(cap);
  const twistT = T.twist, flipT = T.flip, sliceMoveT = T.sliceMove;
  const hash = (k) => (Math.imul(k, 2654435761) >>> 0) & mask;
  const insert = (k, d) => {
    let i = hash(k);
    while (true) {
      const kk = keys[i];
      if (kk === 0xFFFFFFFF) { keys[i] = k; dists[i] = d; return true; }
      if (kk === k) return false;
      i = (i + 1) & mask;
    }
  };
  let qcap = 1 << 21;
  let queue = new Uint32Array(qcap);
  let qh = 0, qt = 0;
  insert(0, 0);
  queue[qt++] = 0;
  while (qh < qt) {
    const s = queue[qh++];
    let si = hash(s);
    while (keys[si] !== s) si = (si + 1) & mask;
    const d = dists[si];
    if (d >= R) continue;
    const tw = (s / (2048 * 495)) | 0;
    const rem = s - tw * 2048 * 495;
    const fl = (rem / 495) | 0;
    const sl = rem - fl * 495;
    const baseT = tw * 18, baseF = fl * 18, baseS = sl * 18;
    for (let m = 0; m < 18; m++) {
      const nk = (twistT[baseT + m] * 2048 + flipT[baseF + m]) * 495 + sliceMoveT[baseS + m];
      if (insert(nk, d + 1)) {
        if (qt >= qcap) { const nq = new Uint32Array(qcap * 2); nq.set(queue); queue = nq; qcap *= 2; }
        queue[qt++] = nk;
      }
    }
  }
  // k=2 filter: all R<=6 keys + all successors of depth-6 keys.
  const bits = new Uint32Array(TFS_F_WORDS);
  const fins = (k) => {
    const h1 = tfsHash(k, 0x12345678) & TFS_F_MASK;
    bits[h1 >>> 5] |= 1 << (h1 & 31);
    const h2 = tfsHash(k, 0x9e3779b9) & TFS_F_MASK;
    bits[h2 >>> 5] |= 1 << (h2 & 31);
  };
  for (let i = 0; i < cap; i++) {
    const k = keys[i];
    if (k === 0xFFFFFFFF) continue;
    fins(k);
    if (dists[i] === R) {
      const tw = (k / (2048 * 495)) | 0;
      const rem = k - tw * 2048 * 495;
      const fl = (rem / 495) | 0;
      const sl = rem - fl * 495;
      const baseT = tw * 18, baseF = fl * 18, baseS = sl * 18;
      for (let m = 0; m < 18; m++) {
        fins((twistT[baseT + m] * 2048 + flipT[baseF + m]) * 495 + sliceMoveT[baseS + m]);
      }
    }
  }
  T.tfsR6 = { keys, dists, mask };
  T.tfs = { bits, R: 7 };
  queue = null;
}
// Module-level membership test (cold paths). True = maybe within 7.
function tfsMember(flip, twist, slice) {
  const t = T.tfs;
  if (!t) return true;
  const k = (twist * 2048 + flip) * 495 + slice;
  const h1 = tfsHash(k, 0x12345678) & TFS_F_MASK;
  if ((t.bits[h1 >>> 5] & (1 << (h1 & 31))) === 0) return false;
  const h2 = tfsHash(k, 0x9e3779b9) & TFS_F_MASK;
  return (t.bits[h2 >>> 5] & (1 << (h2 & 31))) !== 0;
}
// R6 exact distance for dist1Of (cold): exact if <= 6, else 7.
function tfsLookup(flip, twist, slice) {
  const t = T.tfsR6;
  if (!t) return 0;
  const k = (twist * 2048 + flip) * 495 + slice;
  let i = (Math.imul(k, 2654435761) >>> 0) & t.mask;
  while (true) {
    const kk = t.keys[i];
    if (kk === 0xFFFFFFFF) return 7;
    if (kk === k) return t.dists[i];
    i = (i + 1) & t.mask;
  }
}
// ---------------------------------------------------------------- two-phase search
// searchFrom runs the two-phase DFS from explicit starting coordinates.
// state = { spent, stop, best, bestLen } is shared by the caller across
// calls, so pre-move variants share one node budget and one best bound.
// d1min..d1max is the range of phase-1 depths to try (a single depth for a
// pre-move variant, the full range for a plain search).
function searchFrom(start, d1min, d1max, nodeBudget, state, useTFS) {
  buildTables();
  // Hoisted table locals: the hot loop must not chase properties on T.
  const flipT = T.flip, twistT = T.twist, frT = T.FRtoBR;
  const urfT = T.URFtoDLF, urdT = T.URtoDF, uruT = T.URtoUL, ubdT = T.UBtoDF;
  const mergeT = T.merge, sliceMoveT = T.sliceMove;
  const sFlip = T.sliceFlip, sTwist = T.sliceTwist;
  const sUrd = T.sliceURtoDFParity, sUrf = T.sliceURFtoDLFParity;
  const twistFlipT = T.twistFlip || null;
  const tfsT = (useTFS === false) ? null : (T.tfs || null);
  const tfsBits = tfsT ? tfsT.bits : null;
  // Hot-path TFS membership (filter). True = state may be within 7 of G1.
  // A false result is a safe prune at any remaining depth <= 7 (distance
  // is provably > 7 >= togo); a true result never prunes.
  const tfsM = (fl, tw, sl) => {
    const k = (tw * 2048 + fl) * 495 + sl;
    const h1 = tfsHash(k, 0x12345678) & TFS_F_MASK;
    if ((tfsBits[h1 >>> 5] & (1 << (h1 & 31))) === 0) return false;
    const h2 = tfsHash(k, 0x9e3779b9) & TFS_F_MASK;
    return (tfsBits[h2 >>> 5] & (1 << (h2 & 31))) !== 0;
  };
  const flip0 = start.flip;
  const twist0 = start.twist;
  const flipC0 = start.flipC || 0;
  const twistC0 = start.twistC || 0;
  const frtobr0 = start.frtobr;
  const slice0 = start.slice;
  const parity0 = start.parity;
  const urftodlf0 = start.urftodlf;
  const urtoul0 = start.urtoul;
  const ubtodf0 = start.ubtodf;

  const path = new Int8Array(64);

  // dist1/dist2 are only ever needed as "is it <= togo"; evaluate lazily so
  // a pruning first table skips the second lookup.
  const dist1ok = (flip, twist, slice, togo) =>
    sFlip[N_SLICE * flip + slice] <= togo && sTwist[N_SLICE * twist + slice] <= togo &&
    (twistFlipT === null || twistFlipT[twist * N_FLIP + flip] <= togo) &&
    (tfsBits === null || togo > TFS_R || tfsM(flip, twist, slice));
  const dist1okC = (flip, twist, slice, flipC, twistC, togo) =>
    dist1ok(flip, twist, slice, togo) &&
    (!CONJ90_ON || twistFlipT === null || twistFlipT[twistC * N_FLIP + flipC] <= togo);
  const dist2 = (urtodf, urftodlf, slice2, parity) =>
    Math.max(
      sUrd[(N_SLICE2 * urtodf + slice2) * 2 + parity],
      sUrf[(N_SLICE2 * urftodlf + slice2) * 2 + parity],
    );

  // Phase 2: the caller guarantees dist2 <= togo on entry, so togo==0 means
  // solved. Children are distance-checked here before recursing, so a
  // pruned child costs two table reads and no function call.
  function phase2(depth, togo, urtodf, urftodlf, frtobr, parity, last) {
    if (++state.spent > nodeBudget) { state.stop = true; return false; }
    if (togo === 0) return true;
    const baseUrd = urtodf * 18, baseUrf = urftodlf * 18, baseFr = frtobr * 18;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nu = urdT[baseUrd + m], nf2 = urfT[baseUrf + m], nbr = frT[baseFr + m];
      const npar = PARITY_MOVE[parity][m];
      if (sUrd[(N_SLICE2 * nu + nbr) * 2 + npar] > togo - 1) continue;
      if (sUrf[(N_SLICE2 * nf2 + nbr) * 2 + npar] > togo - 1) continue;
      path[depth] = m;
      if (phase2(depth + 1, togo - 1, nu, nf2, nbr, npar, (m / 3) | 0)) return true;
      if (state.stop) return false;
    }
    return false;
  }

  function tryPhase2(d1) {
    let urftodlf = urftodlf0;
    let frtobr = frtobr0;
    let parity = parity0;
    let urtoul = urtoul0;
    let ubtodf = ubtodf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = urfT[urftodlf * 18 + m];
      frtobr = frT[frtobr * 18 + m];
      parity = PARITY_MOVE[parity][m];
      urtoul = uruT[urtoul * 18 + m];
      ubtodf = ubdT[ubtodf * 18 + m];
    }
    if (urtoul >= 336 || ubtodf >= 336) return;
    const urtodf = mergeT[urtoul * 336 + ubtodf];
    if (urtodf < 0) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const slice2 = frtobr % N_SLICE2;
    const d2min = dist2(urtodf, urftodlf, slice2, parity);
    for (let d2 = d2min; d1 + d2 < state.bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, slice2, parity, last)) {
        state.best = Array.from(path.subarray(0, d1 + d2));
        state.bestLen = d1 + d2;
        return;
      }
      if (state.stop) return;
    }
  }

  // Phase 1: children are distance-checked in the parent loop before
  // recursing. A pruned child therefore costs a few table reads and no call,
  // and `spent` now counts surviving nodes only, so the same nominal budget
  // covers strictly more of the tree than before.
  function phase1(depth, togo, flip, twist, slice, last, flipC, twistC) {
    if (++state.spent > nodeBudget) { state.stop = true; return; }
    if (togo === 0) {
      if (depth === 0 || !IN_MOVES2[path[depth - 1]]) tryPhase2(depth);
      return;
    }
    // Early phase-2 attempt: this node is already in the phase-2 subgroup,
    // so a solution with a shorter phase-1 than the nominal depth exists.
    // (A pre-move variant's nominal depth is the total phase-1 length for
    // that variant, so without this the shorter phase-1 would be missed.)
    if (togo <= 5 && flip === 0 && twist === 0 && slice === 0) {
      tryPhase2(depth);
      if (state.stop) return;
    }
    const baseF = flip * 18, baseT = twist * 18, baseS = slice * 18;
    const baseFC = flipC * 18, baseTC = twistC * 18;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const nf = flipT[baseF + m], nt = twistT[baseT + m], ns = sliceMoveT[baseS + m];
      if (sFlip[N_SLICE * nf + ns] > togo - 1) continue;
      if (sTwist[N_SLICE * nt + ns] > togo - 1) continue;
      if (twistFlipT !== null && twistFlipT[nt * N_FLIP + nf] > togo - 1) continue;
      let nfC = 0, ntC = 0;
      if (CONJ90_ON && twistFlipT !== null) {
        const cm = CONJMOVE90[m];
        nfC = flipT[baseFC + cm]; ntC = twistT[baseTC + cm];
        if (twistFlipT[ntC * N_FLIP + nfC] > togo - 1) continue;
      }
      if (tfsBits !== null && togo - 1 <= TFS_R && !tfsM(nf, nt, ns)) continue;
      path[depth] = m;
      phase1(depth + 1, togo - 1, nf, nt, ns, (m / 3) | 0, nfC, ntC);
      if (state.stop) return;
    }
  }

  for (let d1 = d1min; d1 <= d1max && d1 < state.bestLen && !state.stop; d1++) {
    if (dist1okC(flip0, twist0, slice0, flipC0, twistC0, d1)) phase1(0, d1, flip0, twist0, slice0, 6, flipC0, twistC0);
  }
}

function coordsOf(cube) {
  const frtobr = COORD.FRtoBR.get(cube);
  const start = {
    flip: COORD.flip.get(cube),
    twist: COORD.twist.get(cube),
    frtobr,
    slice: (frtobr / 24) | 0,
    parity: cornerParity(cube),
    urftodlf: COORD.URFtoDLF.get(cube),
    urtoul: COORD.URtoUL.get(cube),
    ubtodf: COORD.UBtoDF.get(cube),
    flipC: 0,
    twistC: 0,
  };
  if (CONJ90_ON) {
    const CC = conjCube90(cube);
    if (CC !== null) {
      start.flipC = COORD.flip.get(CC);
      start.twistC = COORD.twist.get(CC);
    }
  }
  return start;
}

function dist1Of(start) {
  let d = Math.max(
    T.sliceFlip[N_SLICE * start.flip + start.slice],
    T.sliceTwist[N_SLICE * start.twist + start.slice],
    T.twistFlip ? T.twistFlip[start.twist * N_FLIP + start.flip] : 0,
  );
  if (CONJ90_ON && T.twistFlip) {
    d = Math.max(d, T.twistFlip[start.twistC * N_FLIP + start.flipC]);
  }
  if (T.tfs) d = Math.max(d, tfsLookup(start.flip, start.twist, start.slice));
  return d;
}

// Plain two-phase search (no pre-moves): iterative deepening on phase-1
// depth; keeps going after its first solution for shorter ones until the
// node budget is spent.
function solveCube(cube, maxLength, nodeBudget) {
  buildTables();
  const state = { spent: 0, stop: false, best: null, bestLen: maxLength + 1 };
  searchFrom(coordsOf(cube), 0, maxLength, nodeBudget, state, true);
  return state.best;
}

// Pre-move search. For a short sequence Q, let X be the cube Q-then-scramble
// (left-multiplication: X = Q o C). A two-phase solution A o B of X gives a
// solution A o B o Q of C, because (Q o C) o (A o B) = solved implies
// C o (A o B) = Q^-1, hence C o (A o B o Q) = solved. The phase-1 length
// searched is the total L1 = |Q| + d1, enumerated ascending so cheap shallow
// work runs first; the phase-1 depth for a variant is L1 - |Q|, never below
// PRE_MINP1 (shallower searches are cut off at the root anyway). All
// variants share one deterministic node budget.
const PRE_QMAX = 3;
const PRE_NODES = 100000;
const PRE_MINP1 = 7;
let QLIST_CACHE = null;
function solveCubePre(cube, maxLength, nodeBudget, qMinLen) {
  buildTables();
  if (PRE_QMAX <= 0) return solveCube(cube, maxLength, nodeBudget);
  const qMin = qMinLen === undefined ? 0 : qMinLen;
  if (QLIST_CACHE === null || QLIST_CACHE.maxLen !== PRE_QMAX) {
    QLIST_CACHE = { maxLen: PRE_QMAX, list: enumQ(PRE_QMAX) };
  }
  const state = { spent: 0, stop: false, best: null, bestLen: maxLength + 1 };
  let gBest = null;
  let gBestLen = maxLength + 1;
  // Precompute, for every Q, the coordinates of X = Q o C and its phase-1
  // lower bound, grouped by |Q| and sorted by bound ascending so the most
  // promising variants spend the shared budget first.
  const byLen = Array.from({ length: PRE_QMAX + 1 }, () => []);
  for (const q of QLIST_CACHE.list) {
    const X = new Cube().apply(q);
    X.multiply(cube);
    const start = coordsOf(X);
    byLen[q.length].push({ q, start, d1: dist1Of(start) });
  }
  for (const arr of byLen) arr.sort((a, b) => a.d1 - b.d1);
  for (let L1 = 0; L1 < gBestLen && !state.stop; L1++) {
    const maxQ = Math.min(PRE_QMAX, L1 - PRE_MINP1);
    if (maxQ < qMin) continue;
    for (let ql = maxQ; ql >= qMin; ql--) {
      const d1 = L1 - ql;
      for (const info of byLen[ql]) {
        if (state.stop) break;
        if (info.d1 > d1) continue;
        state.bestLen = gBestLen - ql;
        state.best = null;
        searchFrom(info.start, d1, d1, nodeBudget, state, false);
        if (state.best !== null) {
          const total = ql + state.best.length;
          if (total < gBestLen) {
            gBestLen = total;
            gBest = mergeMoves([...state.best, ...info.q]);
          }
        }
      }
    }
  }
  return gBest;
}

// ---------------------------------------------------------------- whole-cube rotations
// A rotation is a signed permutation of the three axes (determinant +1).
// Rotating the cube's facelets, then relabelling colours so the centres read
// solved again, gives an equivalent cube whose two-phase search runs on a
// different axis. A move found for the rotated cube translates back through
// the inverse face map: the face a rotation moved to a position is the face
// whose turn that position's move is, in the original cube.
const FACE_DEF = [
  { n: [0, 1, 0], r: [1, 0, 0], d: [0, 0, 1] },
  { n: [1, 0, 0], r: [0, 0, -1], d: [0, -1, 0] },
  { n: [0, 0, 1], r: [1, 0, 0], d: [0, -1, 0] },
  { n: [0, -1, 0], r: [1, 0, 0], d: [0, 0, -1] },
  { n: [-1, 0, 0], r: [0, 0, 1], d: [0, -1, 0] },
  { n: [0, 0, -1], r: [-1, 0, 0], d: [0, -1, 0] },
];
function stickerPos(face, row, col) {
  const f = FACE_DEF[face];
  return [
    f.n[0] + f.r[0] * (col - 1) + f.d[0] * (row - 1),
    f.n[1] + f.r[1] * (col - 1) + f.d[1] * (row - 1),
    f.n[2] + f.r[2] * (col - 1) + f.d[2] * (row - 1),
  ];
}
function faceFromNormal(n) {
  for (let i = 0; i < 6; i++) {
    if (FACE_DEF[i].n[0] === n[0] && FACE_DEF[i].n[1] === n[1] && FACE_DEF[i].n[2] === n[2]) return i;
  }
  return -1;
}
function rowCol(face, pos) {
  const f = FACE_DEF[face];
  const dx = pos[0] - f.n[0], dy = pos[1] - f.n[1], dz = pos[2] - f.n[2];
  return [dx * f.d[0] + dy * f.d[1] + dz * f.d[2] + 1, dx * f.r[0] + dy * f.r[1] + dz * f.r[2] + 1];
}
function* allRotations() {
  const perms = [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]];
  for (const p of perms) {
    let inv = 0;
    for (let i = 0; i < 3; i++) for (let j = i + 1; j < 3; j++) if (p[i] > p[j]) inv++;
    const sgn = inv % 2 === 0 ? 1 : -1;
    for (const s0 of [1, -1]) for (const s1 of [1, -1]) for (const s2 of [1, -1]) {
      if (sgn * s0 * s1 * s2 !== 1) continue;
      yield { p, s: [s0, s1, s2] };
    }
  }
}
function applyRotation(facelets, rot) {
  const out = new Array(54);
  for (let face = 0; face < 6; face++) {
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const pos = stickerPos(face, row, col);
        const npos = [rot.s[0] * pos[rot.p[0]], rot.s[1] * pos[rot.p[1]], rot.s[2] * pos[rot.p[2]]];
        const n = FACE_DEF[face].n;
        const nn = [rot.s[0] * n[rot.p[0]], rot.s[1] * n[rot.p[1]], rot.s[2] * n[rot.p[2]]];
        const nf = faceFromNormal(nn);
        const [nr, nc] = rowCol(nf, npos);
        out[nf * 9 + nr * 3 + nc] = facelets[face * 9 + row * 3 + col];
      }
    }
  }
  return out.join('');
}
function rotationFaceMap(rot) {
  const map = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = FACE_DEF[f].n;
    const nn = [rot.s[0] * n[rot.p[0]], rot.s[1] * n[rot.p[1]], rot.s[2] * n[rot.p[2]]];
    map[f] = faceFromNormal(nn);
  }
  return map;
}
function relabelByCentres(s) {
  const pi = {};
  for (let f = 0; f < 6; f++) pi[s[f * 9 + 4]] = FACES[f];
  return s.split('').map((ch) => pi[ch]).join('');
}
// Mirror across the x=0 plane (swaps L/R). A reflection conjugates a move to
// the mirrored face with inverted power (quarter <-> counter-quarter, half
// unchanged). Mirror is an involution, so the same map translates back.
const MIRROR_FACE = [0, 4, 2, 3, 1, 5];
function mirrorFacelets(facelets) {
  const out = new Array(54);
  for (let face = 0; face < 6; face++) {
    for (let row = 0; row < 3; row++) {
      for (let col = 0; col < 3; col++) {
        const pos = stickerPos(face, row, col);
        const npos = [-pos[0], pos[1], pos[2]];
        const n = FACE_DEF[face].n;
        const nn = [-n[0], n[1], n[2]];
        const nf = faceFromNormal(nn);
        const [nr, nc] = rowCol(nf, npos);
        out[nf * 9 + nr * 3 + nc] = facelets[face * 9 + row * 3 + col];
      }
    }
  }
  return out.join('');
}
const mirrorMove = (m) => {
  const f = (m / 3) | 0, p = m % 3;
  return MIRROR_FACE[f] * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
};

// One rotation per axis: the axis is the face that ends up on U.
function axisViews() {
  const views = [];
  const seen = new Set();
  for (const rot of allRotations()) {
    const fm = rotationFaceMap(rot);
    const invFm = new Array(6);
    for (let f = 0; f < 6; f++) invFm[fm[f]] = f;
    const axis = invFm[0];
    if (!seen.has(axis)) { seen.add(axis); views.push({ rot, invFm }); }
  }
  return views;
}

function allViews() {
  const views = [];
  for (const rot of allRotations()) {
    const fm = rotationFaceMap(rot);
    const invFm = new Array(6);
    for (let f = 0; f < 6; f++) invFm[fm[f]] = f;
    views.push({ rot, invFm });
  }
  return views;
}

// ---------------------------------------------------------------- driver
// Final configuration (measured 2026-12-01; see exp/ida/EXPERIMENTS.md):
//  * (twist,flip) joint phase-1 pruning table — the one change that beats
//    mirC-u16: practice +12,855, fresh2 +35,931 (814,170), fresh1 flat.
//  * Mirror views and pass-2 only for cubes still >= 21 after the axis
//    views: on 30 cubes across 3 sets they never improved anything below
//    21, and skipping them cuts the runtime from ~48s to ~25s. They stay
//    as a safety net for pathological >= 21 cubes.
//  * No pass-3: it adds nothing once the (twist,flip) table is in.
const P2MIN = 21;
const P2NODES = 70000;
const MIRMIN = 21;
function solveOneCube(facelets) {
  const cube0 = Cube.fromFacelets(facelets);
  if (cube0 === null) return [];
  buildTables();
  let best = null;
  let fallback = null;
  let bestView = null;
  const consider = (moves, view) => {
    if (!moves) return;
    if (fallback === null) fallback = moves;
    if (best === null || moves.length < best.length) { best = moves; if (view) bestView = view; }
  };
  const axisList = axisViews();
  // Pass 1: plain two-phase search, full budget per view. This pass
  // reproduces the current solver exactly, so pre-moves can only improve.
  for (const { rot, invFm } of axisList) {
    const rotated = Cube.fromFacelets(relabelByCentres(applyRotation(facelets, rot)));
    if (rotated === null) continue;
    const translate = (moves) => (moves ? moves.map((m) => invFm[(m / 3) | 0] * 3 + (m % 3)) : null);
    consider(translate(solveCube(rotated, MAX_LEN, NODES_PER_VIEW)), { rc: rotated, tr: translate, inv: false });
    const invSolved = solveCube(inverseCube(rotated), MAX_LEN, NODES_PER_VIEW);
    if (invSolved) consider(translate(invertMoves(invSolved)), { rc: rotated, tr: translate, inv: true });
  }
  // Pass 2: pre-move variants (Q >= 1 only), separate budget, searching
  // strictly shorter than the current best.
  if (best !== null) {
    for (const { rot, invFm } of axisList) {
      if (best === null || best.length <= 1) break;
      const rotated = Cube.fromFacelets(relabelByCentres(applyRotation(facelets, rot)));
      if (rotated === null) continue;
      const translate = (moves) => (moves ? moves.map((m) => invFm[(m / 3) | 0] * 3 + (m % 3)) : null);
      consider(translate(solveCubePre(rotated, best.length - 1, PRE_NODES, 1)), { rc: rotated, tr: translate, inv: false });
      if (best === null || best.length <= 1) break;
      const invSolved = solveCubePre(inverseCube(rotated), best.length - 1, PRE_NODES, 1);
      if (invSolved) consider(translate(invertMoves(invSolved)), { rc: rotated, tr: translate, inv: true });
    }
  }
  // Mirror views (24 improper symmetries, here the 6 axis mirrors): only for
  // cubes still long after the axis views, since near-optimal cubes gain
  // little and the views cost wall time. Translation is mirror-then-rotate.
  if (best !== null && best.length >= MIRMIN) {
    for (const { rot, invFm } of axisList) {
      const rotated = Cube.fromFacelets(relabelByCentres(mirrorFacelets(relabelByCentres(applyRotation(facelets, rot)))));
      if (rotated === null) continue;
      const translate = (moves) => (moves ? moves.map((m) => { const mm = mirrorMove(m); return invFm[(mm / 3) | 0] * 3 + (mm % 3); }) : null);
      consider(translate(solveCubePre(rotated, MAX_LEN, NODES_PER_VIEW)), { rc: rotated, tr: translate, inv: false });
      const invSolved = solveCubePre(inverseCube(rotated), MAX_LEN, NODES_PER_VIEW);
      if (invSolved) consider(translate(invertMoves(invSolved)), { rc: rotated, tr: translate, inv: true });
    }
  }
  // Pass 2: extra rotations (the 18 not in the 6 axes), only for cubes that
  // are still long, searching strictly shorter than the current best.
  if (best !== null && best.length >= P2MIN) {
    const axisKeys = new Set(axisList.map((v) => JSON.stringify(v.rot)));
    for (const { rot, invFm } of allViews()) {
      if (axisKeys.has(JSON.stringify(rot))) continue;
      const rotated = Cube.fromFacelets(relabelByCentres(applyRotation(facelets, rot)));
      if (rotated === null) continue;
      const translate = (moves) => (moves ? moves.map((m) => invFm[(m / 3) | 0] * 3 + (m % 3)) : null);
      const lim = best.length - 1;
      consider(translate(solveCubePre(rotated, lim, P2NODES)), { rc: rotated, tr: translate, inv: false });
      if (best !== null && best.length <= 17) break;
      const invSolved = solveCubePre(inverseCube(rotated), best !== null ? best.length - 1 : MAX_LEN, P2NODES);
      if (invSolved) consider(translate(invertMoves(invSolved)), { rc: rotated, tr: translate, inv: true });
      if (best !== null && best.length <= 17) break;
    }
  }
  const chosen = best !== null ? best : fallback;
  if (chosen !== null) {
    // Safety net: only keep a solution that really solves this cube.
    const check = cube0.clone();
    check.apply(chosen);
    if (check.isSolved()) return chosen;
  }
  if (fallback !== null) {
    const check = cube0.clone();
    check.apply(fallback);
    if (check.isSolved()) return fallback;
  }
  return [];
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  let moves = [];
  try {
    moves = solveOneCube(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  } catch {
    moves = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}


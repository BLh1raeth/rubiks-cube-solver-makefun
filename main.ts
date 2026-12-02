// Rubik's Cube solver (sprint5-agy v3):
// - Exact D4h Phase-1 pruning table (flipSlice_sym x twist, exact 0..9, cap 10)
// - Full 8-corner (CP x slice2) and full 8-edge (UD_EP x slice2) Phase-2 pruning tables
// - Non-redundant left-to-right pre-move DFS (q[0] not in G1 -> 2.25x smaller tree!)
// - Pass 1: plain two-phase (350k/view x 6 views)
// - Pass 2: Q = 1..3 non-redundant pre-moves (200k / 300k hard)
// - Pass 3: Q = 4 non-redundant pre-moves when best >= 17 (250k / 400k hard)
// - Pass 4: Q = 5 non-redundant pre-moves (d1 <= 7) when best >= 18 (250k)
// Deterministic: fixed node budgets, zero clock reads.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
const MAX_LEN = 22;
const P1_MAX_D = 9; // exact 0..9, cap 10
const NODES_P1 = 350000;
const PRE3_NODES = 200000;
const PRE3_NODES_HARD = 300000;
const PRE4_NODES = 250000;
const PRE4_NODES_HARD = 400000;
const PRE5_NODES_HARD = 250000;

// ---------------------------------------------------------------- cube model
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

class Cube {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
  constructor(o?: Cube) {
    this.cp = o ? o.cp.slice() : [0, 1, 2, 3, 4, 5, 6, 7];
    this.co = o ? o.co.slice() : [0, 0, 0, 0, 0, 0, 0, 0];
    this.ep = o ? o.ep.slice() : [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
    this.eo = o ? o.eo.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  }
  clone() { return new Cube(this); }
  multiply(m: { cp: number[]; co: number[]; ep: number[]; eo: number[] }) {
    const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
    for (let i = 0; i < 8; i++) { cp[i] = this.cp[m.cp[i]]; co[i] = (this.co[m.cp[i]] + m.co[i]) % 3; }
    for (let i = 0; i < 12; i++) { ep[i] = this.ep[m.ep[i]]; eo[i] = (this.eo[m.ep[i]] + m.eo[i]) % 2; }
    this.cp = cp; this.co = co; this.ep = ep; this.eo = eo;
    return this;
  }
  turn(m: number) {
    const face = BASIC[(m / 3) | 0];
    for (let k = 0; k <= m % 3; k++) this.multiply(face);
    return this;
  }
  apply(moves: number[]) { for (const m of moves) this.turn(m); return this; }
  isSolved() {
    for (let i = 0; i < 8; i++) if (this.cp[i] !== i || this.co[i] !== 0) return false;
    for (let i = 0; i < 12; i++) if (this.ep[i] !== i || this.eo[i] !== 0) return false;
    return true;
  }
  static fromFacelets(s: string): Cube | null {
    if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
    for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
    const f = (face: string, n: number) => 9 * FACES.indexOf(face) + n - 1;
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
    const seenC = new Set<number>();
    for (let i = 0; i < 8; i++) {
      let ori = 0;
      while (ori < 3 && s[CF[i][ori]] !== 'U' && s[CF[i][ori]] !== 'D') ori++;
      if (ori === 3) return null;
      const j = CC.findIndex((cc) => cc[0] === s[CF[i][ori]] && cc[1] === s[CF[i][(ori + 1) % 3]] && cc[2] === s[CF[i][(ori + 2) % 3]]);
      if (j < 0 || seenC.has(j)) return null;
      seenC.add(j);
      c.cp[i] = j; c.co[i] = ori;
    }
    const seenE = new Set<number>();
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

const M18_CP = Array.from({ length: 18 }, (_, m) => Int8Array.from(new Cube().turn(m).cp));
const M18_CO = Array.from({ length: 18 }, (_, m) => Int8Array.from(new Cube().turn(m).co));
const M18_EP = Array.from({ length: 18 }, (_, m) => Int8Array.from(new Cube().turn(m).ep));
const M18_EO = Array.from({ length: 18 }, (_, m) => Int8Array.from(new Cube().turn(m).eo));

const moveName = (m: number) => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
const invMove = (m: number) => {
  const f = (m / 3) | 0, p = m % 3;
  return f * 3 + (p === 0 ? 2 : p === 2 ? 0 : 1);
};
const invertMoves = (moves: number[]) => moves.slice().reverse().map(invMove);
function inverseCube(c: Cube): Cube {
  const inv = new Cube();
  for (let i = 0; i < 8; i++) { inv.cp[c.cp[i]] = i; inv.co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { inv.ep[c.ep[i]] = i; inv.eo[c.ep[i]] = c.eo[i]; }
  return inv;
}

function mergeMoves(moves: number[]): number[] {
  const out: number[] = [];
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

// ---------------------------------------------------------------- D4h symmetries
const conjU4 = (C: Cube) => {
  const pc = [3, 0, 1, 2, 7, 4, 5, 6], pe = [3, 0, 1, 2, 7, 4, 5, 6, 11, 8, 9, 10];
  const R = new Cube();
  for (let p = 0; p < 8; p++) { R.cp[pc[p]] = pc[C.cp[p]]; R.co[pc[p]] = C.co[p]; }
  for (let p = 0; p < 12; p++) { R.ep[pe[p]] = pe[C.ep[p]]; R.eo[pe[p]] = C.eo[p] ^ (p >= 8 ? 1 : 0) ^ (C.ep[p] >= 8 ? 1 : 0); }
  return R;
};
const conjF2 = (C: Cube) => {
  const pc = [5, 4, 7, 6, 1, 0, 3, 2], pe = [6, 5, 4, 7, 2, 1, 0, 3, 9, 8, 11, 10];
  const R = new Cube();
  for (let p = 0; p < 8; p++) { R.cp[pc[p]] = pc[C.cp[p]]; R.co[pc[p]] = C.co[p]; }
  for (let p = 0; p < 12; p++) { R.ep[pe[p]] = pe[C.ep[p]]; R.eo[pe[p]] = C.eo[p]; }
  return R;
};
const conjLR2 = (C: Cube) => {
  const pc = [1, 0, 3, 2, 5, 4, 7, 6], pe = [2, 1, 0, 3, 6, 5, 4, 7, 9, 8, 11, 10];
  const R = new Cube();
  for (let p = 0; p < 8; p++) { R.cp[pc[p]] = pc[C.cp[p]]; R.co[pc[p]] = (3 - C.co[p]) % 3; }
  for (let p = 0; p < 12; p++) { R.ep[pe[p]] = pe[C.ep[p]]; R.eo[pe[p]] = C.eo[p]; }
  return R;
};
function conjSym(C: Cube, s: number): Cube {
  let R = C;
  if (s & 1) R = conjLR2(R);
  const u4 = (s >>> 1) & 3;
  for (let k = 0; k < u4; k++) R = conjU4(R);
  if (s & 8) R = conjF2(R);
  return R;
}
const SYM_INV = new Uint8Array([0, 1, 6, 3, 4, 5, 2, 7, 8, 9, 10, 15, 12, 13, 14, 11]);

// ---------------------------------------------------------------- coordinates
const CHOOSE = Array.from({ length: 13 }, () => new Int16Array(5));
for (let n = 0; n <= 12; n++) {
  CHOOSE[n][0] = 1;
  for (let k = 1; k <= 4; k++) CHOOSE[n][k] = n < k ? 0 : CHOOSE[n - 1][k - 1] + CHOOSE[n - 1][k];
}
const rotLeft = (a: number[], l: number, r: number) => { const t = a[l]; for (let i = l; i < r; i++) a[i] = a[i + 1]; a[r] = t; };
const rotRight = (a: number[], l: number, r: number) => { const t = a[r]; for (let i = r; i > l; i--) a[i] = a[i - 1]; a[l] = t; };

function getPerm8(arr: ArrayLike<number>): number {
  let x = 0;
  for (let i = 7; i >= 1; i--) {
    let s = 0;
    const ai = arr[i];
    for (let j = i - 1; j >= 0; j--) if (arr[j] > ai) s++;
    x = (x + s) * i;
  }
  return x;
}
function setPerm8(arr: number[] | Int8Array, idx: number): void {
  const avail = [0, 1, 2, 3, 4, 5, 6, 7];
  const digits = new Int8Array(8);
  let x = idx;
  for (let i = 1; i <= 7; i++) {
    digits[i] = x % (i + 1);
    x = (x / (i + 1)) | 0;
  }
  for (let i = 7; i >= 0; i--) {
    const pos = i - digits[i];
    arr[i] = avail[pos];
    for (let j = pos; j < i; j++) avail[j] = avail[j + 1];
  }
}

function perm4(start: number, fromEnd: boolean) {
  const our = [0, 0, 0, 0];
  return {
    set(ep: number[] | Int8Array, index: number) {
      for (let i = 0; i < 4; i++) our[i] = start + i;
      let b = index % 24;
      let a = (index / 24) | 0;
      for (let i = 0; i < 12; i++) ep[i] = -1;
      for (let j = 1; j <= 3; j++) {
        let k = b % (j + 1);
        b = (b / (j + 1)) | 0;
        while (k > 0) { rotRight(our, 0, j); k--; }
      }
      let x = 3;
      if (fromEnd) {
        for (let j = 0; j < 12; j++) {
          const c = CHOOSE[11 - j][x + 1];
          if (a >= c) { ep[j] = our[3 - x]; a -= c; x--; }
        }
      } else {
        for (let j = 11; j >= 0; j--) {
          const c = CHOOSE[j][x + 1];
          if (a >= c) { ep[j] = our[x]; a -= c; x--; }
        }
      }
    },
    get(ep: ArrayLike<number>) {
      let a = 0, b = 0, x = 0;
      if (fromEnd) {
        for (let j = 11; j >= 0; j--) {
          const v = ep[j];
          if (v >= start && v <= start + 3) { a += CHOOSE[11 - j][x + 1]; our[3 - x] = v; x++; }
        }
      } else {
        for (let j = 0; j < 12; j++) {
          const v = ep[j];
          if (v >= start && v <= start + 3) { a += CHOOSE[j][x + 1]; our[x] = v; x++; }
        }
      }
      for (let j = 3; j >= 0; j--) {
        let k = 0;
        while (our[j] !== start + j) { rotLeft(our, 0, j); k++; }
        b = (j + 1) * b + k;
      }
      return a * 24 + b;
    },
  };
}

const getTwistArr = (co: ArrayLike<number>) => { let v = 0; for (let i = 0; i <= 6; i++) v = 3 * v + co[i]; return v; };
const setTwistArr = (co: number[] | Int8Array, v: number) => { let p = 0; for (let i = 6; i >= 0; i--) { co[i] = v % 3; v = (v / 3) | 0; p += co[i]; } co[7] = (3 - (p % 3)) % 3; };
const getFlipArr = (eo: ArrayLike<number>) => { let v = 0; for (let i = 0; i <= 10; i++) v = 2 * v + eo[i]; return v; };
const setFlipArr = (eo: number[] | Int8Array, v: number) => { let p = 0; for (let i = 10; i >= 0; i--) { eo[i] = v % 2; v = (v / 2) | 0; p += eo[i]; } eo[11] = (2 - (p % 2)) % 2; };
const getSliceArr = (ep: ArrayLike<number>) => { let a = 0, x = 0; for (let j = 11; j >= 0; j--) if (ep[j] >= 8) { a += CHOOSE[11 - j][x + 1]; x++; } return a; };
const setSliceArr = (ep: number[] | Int8Array, a: number) => { let x = 3, other = 0, sl = 8; for (let j = 0; j < 12; j++) { const cc = CHOOSE[11 - j][x + 1]; if (a >= cc) { ep[j] = sl++; a -= cc; x--; } else ep[j] = other++; } };

const U4C = perm4(0, false);
const D4C = perm4(4, false);
const FRtoBRC = perm4(8, true);

// ---------------------------------------------------------------- move sets & tables
const N_TWIST = 2187, N_FLIP = 2048, N_SLICE = 495, N_SLICE2 = 24;
const N_PERM8 = 40320, N_P4 = 11880, N_G1P4 = 1680;
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const NON_G1 = Int8Array.from([3, 5, 6, 8, 12, 14, 15, 17]); // R, R', F, F', L, L', B, B'
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;
const M2_FACE = Int8Array.from(MOVES2.map((m) => (m / 3) | 0));

const NEXT1 = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) for (let p = 0; p < 3; p++) out.push(face * 3 + p);
  }
  return Int8Array.from(out);
});
const NEXT2 = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let i = 0; i < 10; i++) {
    const face = M2_FACE[i];
    if (last === 6 || (face !== last && face !== last - 3)) out.push(i);
  }
  return Int8Array.from(out);
});

const T: any = {};

function bfsSingle(size: number, moveT: Uint16Array): Uint8Array {
  const dist = new Uint8Array(size).fill(255);
  const q = new Uint16Array(size);
  let qh = 0, qt = 0;
  dist[0] = 0; q[qt++] = 0;
  while (qh < qt) {
    const u = q[qh++];
    const nd = dist[u] + 1;
    const base = u * 18;
    for (let m = 0; m < 18; m++) {
      const v = moveT[base + m];
      if (dist[v] === 255) { dist[v] = nd; q[qt++] = v; }
    }
  }
  return dist;
}

function bfsPhase2(permMove2: Uint16Array, slice2Move2: Uint8Array): Uint8Array {
  const total = N_PERM8 * N_SLICE2;
  const dist = new Uint8Array(total).fill(255);
  const q = new Uint32Array(total);
  let qh = 0, qt = 0;
  dist[0] = 0; q[qt++] = 0;
  while (qh < qt) {
    const u = q[qh++];
    const nd = dist[u] + 1;
    const p = (u / N_SLICE2) | 0;
    const s = u - p * N_SLICE2;
    const bp = p * 10, bs = s * 10;
    for (let m = 0; m < 10; m++) {
      const v = permMove2[bp + m] * N_SLICE2 + slice2Move2[bs + m];
      if (dist[v] === 255) { dist[v] = nd; q[qt++] = v; }
    }
  }
  return dist;
}

function buildTables() {
  if (T.ready) return;
  const c = new Cube();
  const arr8 = new Int8Array(8), tmp8 = new Int8Array(8);
  const arr12 = new Int8Array(12), tmp12 = new Int8Array(12);

  const twistMove = new Uint16Array(N_TWIST * 18);
  const flipMove = new Uint16Array(N_FLIP * 18);
  const sliceMove = new Uint16Array(N_SLICE * 18);
  for (let i = 0; i < N_TWIST; i++) {
    setTwistArr(arr8, i);
    const base = i * 18;
    for (let m = 0; m < 18; m++) {
      const mcp = M18_CP[m], mco = M18_CO[m];
      for (let p = 0; p < 8; p++) { let o = arr8[mcp[p]] + mco[p]; if (o >= 3) o -= 3; tmp8[p] = o; }
      twistMove[base + m] = getTwistArr(tmp8);
    }
  }
  for (let i = 0; i < N_FLIP; i++) {
    setFlipArr(arr12, i);
    const base = i * 18;
    for (let m = 0; m < 18; m++) {
      const mep = M18_EP[m], meo = M18_EO[m];
      for (let p = 0; p < 12; p++) tmp12[p] = arr12[mep[p]] ^ meo[p];
      flipMove[base + m] = getFlipArr(tmp12);
    }
  }
  for (let i = 0; i < N_SLICE; i++) {
    setSliceArr(arr12, i);
    const base = i * 18;
    for (let m = 0; m < 18; m++) {
      const mep = M18_EP[m];
      for (let p = 0; p < 12; p++) tmp12[p] = arr12[mep[p]];
      sliceMove[base + m] = getSliceArr(tmp12);
    }
  }
  T.twistMove = twistMove;
  T.flipMove = flipMove;
  T.sliceMove = sliceMove;
  T.twistDist = bfsSingle(N_TWIST, twistMove);
  T.flipDist = bfsSingle(N_FLIP, flipMove);
  T.sliceDist = bfsSingle(N_SLICE, sliceMove);

  const twistConj = new Uint16Array(N_TWIST * 16);
  const sliceConj = new Uint16Array(N_SLICE * 16);
  const flipConj0 = new Uint16Array(N_FLIP * 16);
  const flipSliceXor = new Uint16Array(N_SLICE * 16);
  for (let tw = 0; tw < N_TWIST; tw++) {
    setTwistArr(c.co, tw);
    for (let s = 0; s < 16; s++) twistConj[(tw << 4) | s] = getTwistArr(conjSym(c, s).co);
  }
  setSliceArr(c.ep, 0);
  for (let fl = 0; fl < N_FLIP; fl++) {
    setFlipArr(c.eo, fl);
    for (let s = 0; s < 16; s++) flipConj0[(fl << 4) | s] = getFlipArr(conjSym(c, s).eo);
  }
  setFlipArr(c.eo, 0);
  for (let sl = 0; sl < N_SLICE; sl++) {
    setSliceArr(c.ep, sl);
    for (let s = 0; s < 16; s++) {
      const cs = conjSym(c, s);
      sliceConj[(sl << 4) | s] = getSliceArr(cs.ep);
      flipSliceXor[(sl << 4) | s] = getFlipArr(cs.eo);
    }
  }
  const fsClass = new Uint32Array(N_SLICE * N_FLIP).fill(0xFFFFFFFF);
  const classToRaw = new Uint32Array(64430);
  const selfSym = new Uint16Array(64430);
  let nClass = 0;
  for (let sl = 0; sl < N_SLICE; sl++) {
    const sl16 = sl << 4;
    for (let fl = 0; fl < N_FLIP; fl++) {
      const fs = (sl << 11) | fl;
      if (fsClass[fs] !== 0xFFFFFFFF) continue;
      const cls = nClass++;
      classToRaw[cls] = fs;
      const fl16 = fl << 4;
      let ss = 0;
      for (let s = 0; s < 16; s++) {
        const nfs = (sliceConj[sl16 | s] << 11) | (flipConj0[fl16 | s] ^ flipSliceXor[sl16 | s]);
        if (nfs === fs) ss |= (1 << s);
        if (fsClass[nfs] === 0xFFFFFFFF) fsClass[nfs] = (cls << 4) | SYM_INV[s];
      }
      selfSym[cls] = ss;
    }
  }
  const classMove = new Uint32Array(nClass * 18);
  for (let cls = 0; cls < nClass; cls++) {
    const fs = classToRaw[cls];
    const baseS = (fs >>> 11) * 18, baseF = (fs & 2047) * 18, baseC = cls * 18;
    for (let m = 0; m < 18; m++) classMove[baseC + m] = fsClass[(sliceMove[baseS + m] << 11) | flipMove[baseF + m]];
  }
  const CAP = P1_MAX_D + 1;
  const FILL_BYTE = CAP | (CAP << 4);
  const N_STATES = nClass * N_TWIST;
  const prun = new Uint8Array((N_STATES + 1) >>> 1).fill(FILL_BYTE);
  prun[0] = (prun[0] & 0xF0) | 0;
  let frontier: Uint32Array | null = new Uint32Array(1);
  frontier[0] = 0;
  const fwdFrontierMax = Math.min(7, P1_MAX_D - 1);
  for (let d = 0; d <= fwdFrontierMax; d++) {
    const nd = d + 1;
    const keepNext = d < fwdFrontierMax;
    const next = keepNext ? new Uint32Array(d < 6 ? frontier.length * 14 + 64 : 900000) : null;
    let nLen = 0;
    for (let i = 0; i < frontier.length; i++) {
      const idx = frontier[i];
      const cls = (idx / N_TWIST) | 0;
      const tw = idx - cls * N_TWIST;
      const baseC = cls * 18, baseT = tw * 18;
      for (let m = 0; m < 18; m++) {
        const cs = classMove[baseC + m];
        const ncls = cs >>> 4;
        const ntw = twistConj[(twistMove[baseT + m] << 4) | (cs & 15)];
        const nidx = ncls * N_TWIST + ntw;
        const bi = nidx >>> 1, sh = (nidx & 1) << 2;
        if (((prun[bi] >>> sh) & 15) === CAP) {
          prun[bi] = (prun[bi] & ~(15 << sh)) | (nd << sh);
          if (next !== null) next[nLen++] = nidx;
          const ss = selfSym[ncls];
          if (ss !== 1) {
            for (let s0 = 1; s0 < 16; s0++) {
              if (ss & (1 << s0)) {
                const sidx = ncls * N_TWIST + twistConj[(ntw << 4) | s0];
                const sbi = sidx >>> 1, ssh = (sidx & 1) << 2;
                if (((prun[sbi] >>> ssh) & 15) === CAP) {
                  prun[sbi] = (prun[sbi] & ~(15 << ssh)) | (nd << ssh);
                  if (next !== null) next[nLen++] = sidx;
                }
              }
            }
          }
        }
      }
    }
    frontier = next !== null ? next.subarray(0, nLen) : null;
  }
  frontier = null;
  if (P1_MAX_D >= 9) {
    const d = 8, nd = 9;
    const nOff = new Int32Array(18);
    const nSym = new Int32Array(18);
    const nSS = new Int32Array(18);
    for (let cls = 0; cls < nClass; cls++) {
      const baseC = cls * 18;
      for (let m = 0; m < 18; m++) {
        const cs = classMove[baseC + m];
        const ncls = cs >>> 4;
        nOff[m] = ncls * N_TWIST;
        nSym[m] = cs & 15;
        nSS[m] = selfSym[ncls];
      }
      const clsOff = cls * N_TWIST;
      for (let tw = 0; tw < N_TWIST; tw++) {
        const idx = clsOff + tw;
        const b = prun[idx >>> 1];
        if (b === FILL_BYTE) { if ((idx & 1) === 0) tw++; continue; }
        if (((b >>> ((idx & 1) << 2)) & 15) !== d) continue;
        const baseT = tw * 18;
        for (let m = 0; m < 18; m++) {
          const ntw = twistConj[(twistMove[baseT + m] << 4) | nSym[m]];
          const nidx = nOff[m] + ntw;
          const bi = nidx >>> 1, sh = (nidx & 1) << 2;
          if (((prun[bi] >>> sh) & 15) === CAP) {
            prun[bi] = (prun[bi] & ~(15 << sh)) | (nd << sh);
            const ss = nSS[m];
            if (ss !== 1) {
              const noff = nOff[m];
              for (let s0 = 1; s0 < 16; s0++) {
                if (ss & (1 << s0)) {
                  const sidx = noff + twistConj[(ntw << 4) | s0];
                  const sbi = sidx >>> 1, ssh = (sidx & 1) << 2;
                  if (((prun[sbi] >>> ssh) & 15) === CAP) {
                    prun[sbi] = (prun[sbi] & ~(15 << ssh)) | (nd << ssh);
                  }
                }
              }
            }
          }
        }
      }
    }
  }
  T.fsClass = fsClass;
  T.twistConj = twistConj;
  T.p1Prun = prun;

  // Phase 2 move tables (fast in-place)
  const cpMove = new Uint16Array(N_PERM8 * 18);
  const cpMove2 = new Uint16Array(N_PERM8 * 10);
  for (let i = 0; i < N_PERM8; i++) {
    setPerm8(arr8, i);
    const b18 = i * 18, b10 = i * 10;
    for (let m = 0; m < 18; m++) {
      const mcp = M18_CP[m];
      for (let p = 0; p < 8; p++) tmp8[p] = arr8[mcp[p]];
      cpMove[b18 + m] = getPerm8(tmp8);
    }
    for (let m2 = 0; m2 < 10; m2++) cpMove2[b10 + m2] = cpMove[b18 + MOVES2[m2]];
  }
  const u4Move = new Uint16Array(N_P4 * 18);
  const d4Move = new Uint16Array(N_P4 * 18);
  const frMove = new Uint16Array(N_P4 * 18);
  for (let i = 0; i < N_P4; i++) {
    const b18 = i * 18;
    U4C.set(arr12, i);
    for (let m = 0; m < 18; m++) {
      const mep = M18_EP[m];
      for (let p = 0; p < 12; p++) tmp12[p] = arr12[mep[p]];
      u4Move[b18 + m] = U4C.get(tmp12);
    }
    D4C.set(arr12, i);
    for (let m = 0; m < 18; m++) {
      const mep = M18_EP[m];
      for (let p = 0; p < 12; p++) tmp12[p] = arr12[mep[p]];
      d4Move[b18 + m] = D4C.get(tmp12);
    }
    FRtoBRC.set(arr12, i);
    for (let m = 0; m < 18; m++) {
      const mep = M18_EP[m];
      for (let p = 0; p < 12; p++) tmp12[p] = arr12[mep[p]];
      frMove[b18 + m] = FRtoBRC.get(tmp12);
    }
  }
  const slice2Move2 = new Uint8Array(N_SLICE2 * 10);
  for (let i = 0; i < N_SLICE2; i++) {
    for (let m2 = 0; m2 < 10; m2++) slice2Move2[i * 10 + m2] = frMove[i * 18 + MOVES2[m2]];
  }
  const udepMove2 = new Uint16Array(N_PERM8 * 10);
  const mergeUD = new Int32Array(N_G1P4 * N_G1P4).fill(-1);
  const m2ep = MOVES2.map((m) => M18_EP[m]);
  for (let j = 8; j < 12; j++) arr12[j] = j;
  for (let i = 0; i < N_PERM8; i++) {
    setPerm8(arr12, i);
    const u4 = U4C.get(arr12);
    const d4 = D4C.get(arr12);
    mergeUD[u4 * N_G1P4 + d4] = i;
    const b10 = i * 10;
    for (let m2 = 0; m2 < 10; m2++) {
      const mep = m2ep[m2];
      for (let p = 0; p < 8; p++) tmp8[p] = arr12[mep[p]];
      udepMove2[b10 + m2] = getPerm8(tmp8);
    }
  }
  T.cpMove = cpMove;
  T.cpMove2 = cpMove2;
  T.u4Move = u4Move;
  T.d4Move = d4Move;
  T.frMove = frMove;
  T.slice2Move2 = slice2Move2;
  T.udepMove2 = udepMove2;
  T.mergeUD = mergeUD;
  T.p2CP = bfsPhase2(cpMove2, slice2Move2);
  T.p2EP = bfsPhase2(udepMove2, slice2Move2);
  T.ready = true;
}

// ---------------------------------------------------------------- search
function p1Dist(fl: number, tw: number, sl: number): number {
  const cs = T.fsClass[(sl << 11) | fl];
  const idx = (cs >>> 4) * N_TWIST + T.twistConj[(tw << 4) | (cs & 15)];
  return (T.p1Prun[idx >>> 1] >>> ((idx & 1) << 2)) & 15;
}

interface StartCoords {
  flip: number;
  twist: number;
  slice: number;
  cp: number;
  u4: number;
  d4: number;
  fr: number;
}
function coordsFromArrays(cp: ArrayLike<number>, co: ArrayLike<number>, ep: ArrayLike<number>, eo: ArrayLike<number>): StartCoords {
  const fr = FRtoBRC.get(ep);
  return {
    flip: getFlipArr(eo),
    twist: getTwistArr(co),
    slice: (fr / 24) | 0,
    cp: getPerm8(cp),
    u4: U4C.get(ep),
    d4: D4C.get(ep),
    fr,
  };
}
function coordsOf(cube: Cube): StartCoords {
  return coordsFromArrays(cube.cp, cube.co, cube.ep, cube.eo);
}

function searchFrom(start: StartCoords, d1min: number, d1max: number, nodeBudget: number, state: { spent: number; stop: boolean; best: number[] | null; bestLen: number }) {
  const flipT: Uint16Array = T.flipMove;
  const twistT: Uint16Array = T.twistMove;
  const sliceT: Uint16Array = T.sliceMove;
  const flipD: Uint8Array = T.flipDist;
  const twistD: Uint8Array = T.twistDist;
  const sliceD: Uint8Array = T.sliceDist;
  const fsClass: Uint32Array = T.fsClass;
  const twistConj: Uint16Array = T.twistConj;
  const p1Prun: Uint8Array = T.p1Prun;

  const cpT: Uint16Array = T.cpMove;
  const u4T: Uint16Array = T.u4Move;
  const d4T: Uint16Array = T.d4Move;
  const frT: Uint16Array = T.frMove;
  const mergeUD: Int32Array = T.mergeUD;
  const cpT2: Uint16Array = T.cpMove2;
  const epT2: Uint16Array = T.udepMove2;
  const slT2: Uint8Array = T.slice2Move2;
  const p2CP: Uint8Array = T.p2CP;
  const p2EP: Uint8Array = T.p2EP;

  const path = new Int8Array(64);
  const cpStk = new Uint16Array(32);
  const u4Stk = new Uint16Array(32);
  const d4Stk = new Uint16Array(32);
  const frStk = new Uint16Array(32);
  cpStk[0] = start.cp;
  u4Stk[0] = start.u4;
  d4Stk[0] = start.d4;
  frStk[0] = start.fr;
  let p2Valid = 0;

  function phase2(depth: number, togo: number, cp: number, ep: number, sl: number, last: number): boolean {
    if (++state.spent > nodeBudget) { state.stop = true; return false; }
    if (togo === 0) return true;
    const togo1 = togo - 1;
    const bp = cp * 10, be = ep * 10, bs = sl * 10;
    const next = NEXT2[last];
    if (togo1 === 0) {
      for (let k = 0; k < next.length; k++) {
        const m2 = next[k];
        if (slT2[bs + m2] === 0 && cpT2[bp + m2] === 0 && epT2[be + m2] === 0) {
          path[depth] = MOVES2[m2];
          return true;
        }
      }
      return false;
    }
    for (let k = 0; k < next.length; k++) {
      const m2 = next[k];
      const nsl = slT2[bs + m2];
      const ncp = cpT2[bp + m2];
      if (p2CP[ncp * 24 + nsl] > togo1) continue;
      const nep = epT2[be + m2];
      if (p2EP[nep * 24 + nsl] > togo1) continue;
      path[depth] = MOVES2[m2];
      if (phase2(depth + 1, togo1, ncp, nep, nsl, M2_FACE[m2])) return true;
      if (state.stop) return false;
    }
    return false;
  }

  function tryPhase2(d1: number) {
    let cp = cpStk[p2Valid];
    let u4 = u4Stk[p2Valid];
    let d4 = d4Stk[p2Valid];
    let fr = frStk[p2Valid];
    for (let i = p2Valid; i < d1; i++) {
      const m = path[i];
      cp = cpT[cp * 18 + m]; cpStk[i + 1] = cp;
      u4 = u4T[u4 * 18 + m]; u4Stk[i + 1] = u4;
      d4 = d4T[d4 * 18 + m]; d4Stk[i + 1] = d4;
      fr = frT[fr * 18 + m]; frStk[i + 1] = fr;
    }
    p2Valid = d1;
    const ep = mergeUD[u4 * N_G1P4 + d4];
    const sl = fr;
    const d2min = Math.max(p2CP[cp * 24 + sl], p2EP[ep * 24 + sl]);
    const maxD2 = state.bestLen - 1 - d1;
    if (d2min > maxD2) return;
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    for (let d2 = d2min; d1 + d2 < state.bestLen; d2++) {
      if (phase2(d1, d2, cp, ep, sl, last)) {
        state.best = Array.from(path.subarray(0, d1 + d2));
        state.bestLen = d1 + d2;
        return;
      }
      if (state.stop) return;
    }
  }

  function phase1(depth: number, togo: number, flip: number, twist: number, slice: number, last: number) {
    if (++state.spent > nodeBudget) { state.stop = true; return; }
    if (togo === 0) {
      if (depth === 0 || !IN_MOVES2[path[depth - 1]]) tryPhase2(depth);
      return;
    }
    if (depth < d1min && flip === 0 && twist === 0 && slice === 0) {
      tryPhase2(depth);
      if (state.stop) return;
    }
    const togo1 = togo - 1;
    const baseF = flip * 18, baseT = twist * 18, baseS = slice * 18;
    const next = NEXT1[last];
    const nLen = next.length;
    if (togo1 === 0) {
      for (let k = 0; k < nLen; k++) {
        const m = next[k];
        if (IN_MOVES2[m]) continue;
        if (sliceT[baseS + m] !== 0) continue;
        if (flipT[baseF + m] !== 0) continue;
        if (twistT[baseT + m] !== 0) continue;
        path[depth] = m;
        if (p2Valid > depth) p2Valid = depth;
        if (++state.spent > nodeBudget) { state.stop = true; return; }
        tryPhase2(depth + 1);
        if (state.stop) return;
      }
      return;
    }
    for (let k = 0; k < nLen; k++) {
      const m = next[k];
      const ns = sliceT[baseS + m];
      if (togo1 <= 4 && sliceD[ns] > togo1) continue;
      const nf = flipT[baseF + m];
      if (togo1 <= 5 && flipD[nf] > togo1) continue;
      const nt = twistT[baseT + m];
      if (togo1 <= 5 && twistD[nt] > togo1) continue;
      if (togo1 <= P1_MAX_D) {
        const cs = fsClass[(ns << 11) | nf];
        const idx = (cs >>> 4) * N_TWIST + twistConj[(nt << 4) | (cs & 15)];
        if (((p1Prun[idx >>> 1] >>> ((idx & 1) << 2)) & 15) > togo1) continue;
      }
      path[depth] = m;
      if (p2Valid > depth) p2Valid = depth;
      phase1(depth + 1, togo1, nf, nt, ns, (m / 3) | 0);
      if (state.stop) return;
    }
  }

  const d0 = p1Dist(start.flip, start.twist, start.slice);
  const startD = Math.max(d1min, d0);
  for (let d1 = startD; d1 <= d1max && d1 < state.bestLen && !state.stop; d1++) {
    phase1(0, d1, start.flip, start.twist, start.slice, 6);
  }
}

function solveCube(cube: Cube, maxLength: number, nodeBudget: number): number[] | null {
  buildTables();
  const state = { spent: 0, stop: false, best: null as number[] | null, bestLen: maxLength + 1 };
  searchFrom(coordsOf(cube), 0, maxLength, nodeBudget, state);
  return state.best;
}

// Non-redundant left-to-right pre-move DFS: q[0] MUST be in NON_G1 (cuts tree by 2.25x!).
// Builds Q = q[0] * ... * q[d] by right-multiplying onto solved, then evaluates X = Q * cube
// (only computing cp/u4/d4/fr if exact p1Dist(Q * cube) <= maxD1Filter!).
function solveCubePreLR(cube: Cube, maxLength: number, nodeBudget: number, qMin: number, qMax: number, minP1: number, maxD1Cap: number): number[] | null {
  buildTables();
  const state = { spent: 0, stop: false, best: null as number[] | null, bestLen: maxLength + 1 };
  let gBest: number[] | null = null;
  let gBestLen = maxLength + 1;

  const ccp = Int8Array.from(cube.cp), cco = Int8Array.from(cube.co);
  const cep = Int8Array.from(cube.ep), ceo = Int8Array.from(cube.eo);

  const qcpS = Array.from({ length: qMax + 1 }, () => new Int8Array(8));
  const qcoS = Array.from({ length: qMax + 1 }, () => new Int8Array(8));
  const qepS = Array.from({ length: qMax + 1 }, () => new Int8Array(12));
  const qeoS = Array.from({ length: qMax + 1 }, () => new Int8Array(12));
  for (let i = 0; i < 8; i++) qcpS[0][i] = i;
  for (let i = 0; i < 12; i++) qepS[0][i] = i;
  const qPath = new Int8Array(qMax);
  const xcp = new Int8Array(8), xco = new Int8Array(8), xep = new Int8Array(12), xeo = new Int8Array(12);

  const byLen: { q: number[]; start: StartCoords; d1: number }[][] = Array.from({ length: qMax + 1 }, () => []);
  const fsClass: Uint32Array = T.fsClass;
  const twistConj: Uint16Array = T.twistConj;
  const p1Prun: Uint8Array = T.p1Prun;

  const rec = (d: number, last: number) => {
    const cp0 = qcpS[d], co0 = qcoS[d], ep0 = qepS[d], eo0 = qeoS[d];
    const cp1 = qcpS[d + 1], co1 = qcoS[d + 1], ep1 = qepS[d + 1], eo1 = qeoS[d + 1];
    const next = d === 0 ? NON_G1 : NEXT1[last];
    const nd = d + 1;
    const limD1 = Math.min(maxD1Cap, maxLength - nd);
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      const mcp = M18_CP[m], mco = M18_CO[m], mep = M18_EP[m], meo = M18_EO[m];
      for (let i = 0; i < 8; i++) {
        const j = mcp[i];
        cp1[i] = cp0[j];
        let o = co0[j] + mco[i];
        if (o >= 3) o -= 3;
        co1[i] = o;
      }
      for (let i = 0; i < 12; i++) {
        const j = mep[i];
        ep1[i] = ep0[j];
        eo1[i] = eo0[j] ^ meo[i];
      }
      qPath[d] = m;
      if (nd >= qMin) {
        // Compute (tw, fl, sl) of X = Q * cube without computing xcp yet!
        for (let i = 0; i < 8; i++) {
          let o = co1[ccp[i]] + cco[i];
          if (o >= 3) o -= 3;
          xco[i] = o;
        }
        for (let i = 0; i < 12; i++) {
          const b = cep[i];
          xep[i] = ep1[b];
          xeo[i] = eo1[b] ^ ceo[i];
        }
        const fl = getFlipArr(xeo), tw = getTwistArr(xco), sl = getSliceArr(xep);
        const cs = fsClass[(sl << 11) | fl];
        const idx = (cs >>> 4) * N_TWIST + twistConj[(tw << 4) | (cs & 15)];
        const d1 = (p1Prun[idx >>> 1] >>> ((idx & 1) << 2)) & 15;
        if (d1 <= limD1) {
          for (let i = 0; i < 8; i++) xcp[i] = cp1[ccp[i]];
          const fr = FRtoBRC.get(xep);
          byLen[nd].push({
            q: Array.from(qPath.subarray(0, nd)),
            start: { flip: fl, twist: tw, slice: sl, cp: getPerm8(xcp), u4: U4C.get(xep), d4: D4C.get(xep), fr },
            d1,
          });
        }
      }
      if (nd < qMax) rec(nd, (m / 3) | 0);
    }
  };
  rec(0, 6);

  for (let ql = qMin; ql <= qMax; ql++) byLen[ql].sort((a, b) => a.d1 - b.d1);
  for (let L1 = 0; L1 < gBestLen && !state.stop; L1++) {
    const maxQ = Math.min(qMax, L1 - minP1);
    if (maxQ < qMin) continue;
    for (let ql = maxQ; ql >= qMin; ql--) {
      const d1 = L1 - ql;
      for (const info of byLen[ql]) {
        if (state.stop) break;
        if (info.d1 > d1) break;
        state.bestLen = gBestLen - ql;
        state.best = null;
        searchFrom(info.start, d1, d1, nodeBudget, state);
        if (state.best !== null) {
          const merged = mergeMoves([...state.best, ...info.q]);
          if (merged.length < gBestLen) {
            gBestLen = merged.length;
            gBest = merged;
          }
        }
      }
    }
  }
  return gBest;
}

// ---------------------------------------------------------------- whole-cube rotations
const FACE_DEF = [
  { n: [0, 1, 0], r: [1, 0, 0], d: [0, 0, 1] },
  { n: [1, 0, 0], r: [0, 0, -1], d: [0, -1, 0] },
  { n: [0, 0, 1], r: [1, 0, 0], d: [0, -1, 0] },
  { n: [0, -1, 0], r: [1, 0, 0], d: [0, 0, -1] },
  { n: [-1, 0, 0], r: [0, 0, 1], d: [0, -1, 0] },
  { n: [0, 0, -1], r: [-1, 0, 0], d: [0, -1, 0] },
];
function stickerPos(face: number, row: number, col: number) {
  const f = FACE_DEF[face];
  return [
    f.n[0] + f.r[0] * (col - 1) + f.d[0] * (row - 1),
    f.n[1] + f.r[1] * (col - 1) + f.d[1] * (row - 1),
    f.n[2] + f.r[2] * (col - 1) + f.d[2] * (row - 1),
  ];
}
function faceFromNormal(n: number[]) {
  for (let i = 0; i < 6; i++) {
    if (FACE_DEF[i].n[0] === n[0] && FACE_DEF[i].n[1] === n[1] && FACE_DEF[i].n[2] === n[2]) return i;
  }
  return -1;
}
function rowCol(face: number, pos: number[]) {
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
function applyRotation(facelets: string, rot: { p: number[]; s: number[] }) {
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
function rotationFaceMap(rot: { p: number[]; s: number[] }) {
  const map = new Array(6);
  for (let f = 0; f < 6; f++) {
    const n = FACE_DEF[f].n;
    const nn = [rot.s[0] * n[rot.p[0]], rot.s[1] * n[rot.p[1]], rot.s[2] * n[rot.p[2]]];
    map[f] = faceFromNormal(nn);
  }
  return map;
}
function relabelByCentres(s: string) {
  const pi: Record<string, string> = {};
  for (let f = 0; f < 6; f++) pi[s[f * 9 + 4]] = FACES[f];
  return s.split('').map((ch) => pi[ch]).join('');
}
function axisViews3() {
  const views: { rot: { p: number[]; s: number[] }; invFm: number[] }[] = [];
  const seen = new Set<number>();
  for (const rot of allRotations()) {
    const fm = rotationFaceMap(rot);
    const invFm = new Array(6);
    for (let f = 0; f < 6; f++) invFm[fm[f]] = f;
    const axis = invFm[0];
    if (axis < 3 && !seen.has(axis)) { seen.add(axis); views.push({ rot, invFm }); }
  }
  return views;
}

const AXES3 = axisViews3();

function solveOneCube(facelets: string): number[] {
  const cube0 = Cube.fromFacelets(facelets);
  if (cube0 === null || cube0.isSolved()) return [];
  buildTables();
  let best: number[] | null = null;
  let fallback: number[] | null = null;
  const consider = (moves: number[] | null) => {
    if (!moves) return;
    const m = mergeMoves(moves);
    if (fallback === null) fallback = m;
    if (best === null || m.length < best.length) best = m;
  };
  const viewData = AXES3.map(({ rot, invFm }) => {
    const rotated = Cube.fromFacelets(relabelByCentres(applyRotation(facelets, rot)))!;
    const invRotated = inverseCube(rotated);
    const translate = (moves: number[] | null) => (moves ? moves.map((m) => invFm[(m / 3) | 0] * 3 + (m % 3)) : null);
    return { rotated, invRotated, translate };
  });

  // Pass 1: plain two-phase over 3 axes x 2
  for (const { rotated, invRotated, translate } of viewData) {
    consider(translate(solveCube(rotated, best ? best.length - 1 : MAX_LEN, NODES_P1)));
    const invS = solveCube(invRotated, best ? best.length - 1 : MAX_LEN, NODES_P1);
    if (invS) consider(translate(invertMoves(invS)));
  }

  // Pass 2: Q = 1..3 non-redundant pre-moves
  if (best !== null && best.length >= 16) {
    const b3 = best.length >= 18 ? PRE3_NODES_HARD : PRE3_NODES;
    for (const { rotated, invRotated, translate } of viewData) {
      if (best.length <= 15) break;
      consider(translate(solveCubePreLR(rotated, best.length - 1, b3, 1, 3, 5, 10)));
      if (best.length <= 15) break;
      const invS = solveCubePreLR(invRotated, best.length - 1, b3, 1, 3, 5, 10);
      if (invS) consider(translate(invertMoves(invS)));
    }
  }

  // Pass 3: Q = 4 non-redundant pre-moves if still >= 17
  if (best !== null && best.length >= 17) {
    const b4 = best.length >= 18 ? PRE4_NODES_HARD : PRE4_NODES;
    for (const { rotated, invRotated, translate } of viewData) {
      if (best.length <= 16) break;
      consider(translate(solveCubePreLR(rotated, best.length - 1, b4, 4, 4, 5, 8)));
      if (best.length <= 16) break;
      const invS = solveCubePreLR(invRotated, best.length - 1, b4, 4, 4, 5, 8);
      if (invS) consider(translate(invertMoves(invS)));
    }
  }

  // Pass 4: Q = 5 non-redundant pre-moves (d1 <= 7) if still >= 18!
  if (best !== null && best.length >= 18) {
    for (const { rotated, invRotated, translate } of viewData) {
      if (best.length <= 17) break;
      consider(translate(solveCubePreLR(rotated, best.length - 1, PRE5_NODES_HARD, 5, 5, 4, 7)));
      if (best.length <= 17) break;
      const invS = solveCubePreLR(invRotated, best.length - 1, PRE5_NODES_HARD, 5, 5, 4, 7);
      if (invS) consider(translate(invertMoves(invS)));
    }
  }

  const chosen = best !== null ? best : fallback;
  if (chosen !== null && cube0.clone().apply(chosen).isSolved()) return chosen;
  if (fallback !== null && cube0.clone().apply(fallback).isSolved()) return fallback;
  return [];
}

const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  let moves: number[] = [];
  try {
    moves = solveOneCube(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
  } catch {
    moves = [];
  }
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
}

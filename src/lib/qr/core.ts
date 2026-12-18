/**
 * core.ts — a QR encoder built for animation, ported from qr-core.js.
 *
 * QR codes holding short content have spare data capacity, filled with
 * padding ("filler") codewords. Decoders stop at the terminator and ignore
 * them, so they can be set freely. This encoder exposes those filler bits as
 * module positions: each frame, the caller decides what colour every filler
 * module should be, the matching byte values are derived (undoing the mask),
 * and the Reed–Solomon error-correction codewords are recomputed. Every frame
 * is a complete, standards-valid QR code.
 *
 * Module classes: 0 function pattern, 1 content data, 2 filler (animated),
 * 3 error correction (solved each frame), 4 remainder bits (ignored, animated).
 */

export type Ecl = "L" | "M" | "Q" | "H";

const ECL: Record<Ecl, { bits: number; i: number }> = {
  L: { bits: 1, i: 0 },
  M: { bits: 0, i: 1 },
  Q: { bits: 3, i: 2 },
  H: { bits: 2, i: 3 },
};

// Error-correction codewords per block and block counts, per version (index 0 unused), for L, M, Q, H.
const EC_PER_BLOCK: number[][] = [
  [-1, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [-1, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [-1, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
];
const NUM_BLOCKS: number[][] = [
  [-1, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [-1, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [-1, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [-1, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
];

function rawDataModules(ver: number): number {
  let r = (16 * ver + 128) * ver + 64;
  if (ver >= 2) {
    const n = Math.floor(ver / 7) + 2;
    r -= (25 * n - 10) * n - 55;
    if (ver >= 7) r -= 36;
  }
  return r;
}
export function dataCodewords(ver: number, ecl: Ecl): number {
  const e = ECL[ecl].i;
  return Math.floor(rawDataModules(ver) / 8) - EC_PER_BLOCK[e][ver] * NUM_BLOCKS[e][ver];
}

// ---- GF(256) and Reed–Solomon ----
function gmul(x: number, y: number): number {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11d);
    z ^= ((y >>> i) & 1) * x;
  }
  return z & 0xff;
}
// Precomputed multiplication table: MUL[a*256+b]
const MUL = new Uint8Array(65536);
for (let a = 0; a < 256; a++) for (let b = 0; b < 256; b++) MUL[a * 256 + b] = gmul(a, b);

const divisorCache = new Map<number, Uint8Array>();
function rsDivisor(degree: number): Uint8Array {
  const cached = divisorCache.get(degree);
  if (cached) return cached;
  const r = new Uint8Array(degree);
  r[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      r[j] = MUL[r[j] * 256 + root];
      if (j + 1 < degree) r[j] ^= r[j + 1];
    }
    root = MUL[root * 256 + 2];
  }
  divisorCache.set(degree, r);
  return r;
}
// Writes the remainder of data (start..end) into out (length = degree).
function rsRemainder(data: Uint8Array, start: number, end: number, div: Uint8Array, out: Uint8Array): void {
  const n = div.length;
  out.fill(0);
  for (let k = start; k < end; k++) {
    const f = data[k] ^ out[0];
    out.copyWithin(0, 1);
    out[n - 1] = 0;
    const row = f * 256;
    for (let i = 0; i < n; i++) out[i] ^= MUL[row + div[i]];
  }
}

// ---- data encoding (byte mode, UTF-8) ----
function utf8(str: string): Uint8Array {
  return new TextEncoder().encode(str);
}
function contentBits(bytes: Uint8Array, ver: number): number {
  return 4 + (ver < 10 ? 8 : 16) + bytes.length * 8;
}
// Returns content codewords: mode, count, data, terminator, bit padding.
function encodeContent(bytes: Uint8Array, ver: number, cap: number): Uint8Array {
  const bits: number[] = [];
  const put = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((v >>> i) & 1);
  };
  put(4, 4);
  put(bytes.length, ver < 10 ? 8 : 16);
  for (const b of bytes) put(b, 8);
  const term = Math.min(4, cap * 8 - bits.length);
  put(0, term);
  while (bits.length % 8) bits.push(0);
  const out = new Uint8Array(bits.length / 8);
  for (let i = 0; i < bits.length; i++) out[i >>> 3] |= bits[i] << (7 - (i & 7));
  return out;
}

export function minVersion(bytes: Uint8Array, ecl: Ecl, minV?: number): number {
  for (let v = Math.max(1, minV || 1); v <= 40; v++) {
    if (contentBits(bytes, v) <= dataCodewords(v, ecl) * 8) return v;
  }
  return -1;
}

// ---- masks ----
const MASKS: ((x: number, y: number) => boolean)[] = [
  (x, y) => (x + y) % 2 === 0,
  (_x, y) => y % 2 === 0,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars -- the mask formula uses x only; keep the (x, y) signature
  (x, _y) => x % 3 === 0,
  (x, y) => (x + y) % 3 === 0,
  (x, y) => (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0,
  (x, y) => ((x * y) % 2) + ((x * y) % 3) === 0,
  (x, y) => (((x * y) % 2) + ((x * y) % 3)) % 2 === 0,
  (x, y) => (((x + y) % 2) + ((x * y) % 3)) % 2 === 0,
];

function alignmentPositions(ver: number, size: number): number[] {
  if (ver === 1) return [];
  const n = Math.floor(ver / 7) + 2;
  const step = ver === 32 ? 26 : Math.ceil((ver * 4 + 4) / (n * 2 - 2)) * 2;
  const r = [6];
  for (let p = size - 7; r.length < n; p -= step) r.splice(1, 0, p);
  return r;
}

export interface Block {
  start: number;
  len: number;
}

/** Everything about a code that does not change from frame to frame. */
export interface Layout {
  text: string;
  version: number;
  ecl: Ecl;
  size: number;
  N: number;
  isFunc: Uint8Array;
  base: Uint8Array;
  /** Module class per cell: 0 function, 1 content, 2 filler, 3 error correction, 4 remainder. */
  cls: Uint8Array;
  order: number[];
  seq: number[];
  blocks: Block[];
  ecLen: number;
  cap: number;
  content: Uint8Array;
  /** Number of content codewords. */
  C: number;
  cwCells: Int32Array;
  cwOfData: Int32Array;
  fillerCells: Int32Array;
  remainder: Int32Array;
  maskBits: Uint8Array;
  mask: number;
  counts: number[];
  data: Uint8Array;
  ec: Uint8Array;
  tmp: Uint8Array;
  div: Uint8Array;
  /** The current frame, 1 = dark. Written by renderStatic and frame. */
  modules: Uint8Array;
}

export interface BuildOptions {
  text: string;
  ecl?: Ecl;
  version?: number | "auto";
  minVersion?: number;
  mask?: number | "auto";
}

/**
 * Build a layout: everything that does not change from frame to frame.
 * opts: { text, ecl: 'L'|'M'|'Q'|'H', version: 'auto' | n, minVersion: n, mask: 'auto' | 0..7 }
 */
export function build(opts: BuildOptions): Layout {
  const ecl = opts.ecl || "M";
  const e = ECL[ecl].i;
  const bytes = utf8(opts.text || "");
  const v = opts.version;
  const ver = v === "auto" || !v ? minVersion(bytes, ecl, opts.minVersion) : v;
  if (ver < 1) throw new Error("Content is too long for any QR version at level " + ecl + ".");
  if (contentBits(bytes, ver) > dataCodewords(ver, ecl) * 8) {
    const need = minVersion(bytes, ecl);
    throw new Error(
      "Content does not fit version " + ver + " at level " + ecl + (need > 0 ? " (needs " + need + "+)." : "."),
    );
  }
  const size = ver * 4 + 17;
  const N = size * size;
  const isFunc = new Uint8Array(N);
  const base = new Uint8Array(N);
  const set = (x: number, y: number, dark: boolean | number) => {
    base[y * size + x] = dark ? 1 : 0;
    isFunc[y * size + x] = 1;
  };

  // timing
  for (let i = 0; i < size; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  // finders (with separators)
  for (const [cx, cy] of [
    [3, 3],
    [size - 4, 3],
    [3, size - 4],
  ]) {
    for (let dy = -4; dy <= 4; dy++)
      for (let dx = -4; dx <= 4; dx++) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        const xx = cx + dx;
        const yy = cy + dy;
        if (xx >= 0 && xx < size && yy >= 0 && yy < size) set(xx, yy, d !== 2 && d !== 4);
      }
  }
  // alignment
  const ap = alignmentPositions(ver, size);
  const na = ap.length;
  for (let i = 0; i < na; i++)
    for (let j = 0; j < na; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === na - 1) || (i === na - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++)
        for (let dx = -2; dx <= 2; dx++) set(ap[i] + dx, ap[j] + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  // reserve format areas (filled per mask later)
  for (let i = 0; i < 9; i++) {
    set(8, i, 0);
    set(i, 8, 0);
  }
  for (let i = 0; i < 8; i++) {
    set(size - 1 - i, 8, 0);
    set(8, size - 1 - i, 0);
  }
  set(8, size - 8, 1); // dark module
  // version info
  if (ver >= 7) {
    let rem = ver;
    for (let i = 0; i < 12; i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
    const bits = (ver << 12) | rem;
    for (let i = 0; i < 18; i++) {
      const b = (bits >>> i) & 1;
      const a = size - 11 + (i % 3);
      const c = Math.floor(i / 3);
      set(a, c, b);
      set(c, a, b);
    }
  }

  // zigzag placement order of data bits
  const order: number[] = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let v2 = 0; v2 < size; v2++)
      for (let j = 0; j < 2; j++) {
        const x = right - j;
        const up = ((right + 1) & 2) === 0;
        const y = up ? size - 1 - v2 : v2;
        if (!isFunc[y * size + x]) order.push(y * size + x);
      }
  }

  // block structure
  const ecLen = EC_PER_BLOCK[e][ver];
  const nb = NUM_BLOCKS[e][ver];
  const rawCw = Math.floor(rawDataModules(ver) / 8);
  const nShort = nb - (rawCw % nb);
  const shortLen = Math.floor(rawCw / nb);
  const blocks: Block[] = []; // {start, len} into the data array
  let k = 0;
  for (let i = 0; i < nb; i++) {
    const len = shortLen - ecLen + (i < nShort ? 0 : 1);
    blocks.push({ start: k, len });
    k += len;
  }
  const cap = k;
  // interleaved sequence: each entry is data index (>=0) or -(1 + ecIndex) for EC.
  const seq: number[] = [];
  const maxLen = shortLen - ecLen + 1;
  for (let i = 0; i < maxLen; i++) for (let b = 0; b < nb; b++) if (i < blocks[b].len) seq.push(blocks[b].start + i);
  for (let i = 0; i < ecLen; i++) for (let b = 0; b < nb; b++) seq.push(-(1 + b * ecLen + i));

  const content = encodeContent(bytes, ver, cap);
  const C = content.length;

  // per-module class and codeword-bit mapping
  const cls = new Uint8Array(N); // 0 func
  const cwOfData = new Int32Array(cap); // data index -> seq position
  const cwCells = new Int32Array(seq.length * 8);
  for (let n = 0; n < seq.length; n++) {
    const s = seq[n];
    if (s >= 0) cwOfData[s] = n;
    for (let b = 0; b < 8; b++) {
      const cell = order[n * 8 + b];
      cwCells[n * 8 + b] = cell;
      cls[cell] = s < 0 ? 3 : s < C ? 1 : 2;
    }
  }
  const remainder = order.slice(seq.length * 8);
  for (const c of remainder) cls[c] = 4;

  // filler cells: in data order, 8 per free codeword (MSB first)
  const fillerCells: number[] = [];
  for (let d = C; d < cap; d++) for (let b = 0; b < 8; b++) fillerCells.push(cwCells[cwOfData[d] * 8 + b]);

  const L: Layout = {
    text: opts.text,
    version: ver,
    ecl,
    size,
    N,
    isFunc,
    base,
    cls,
    order,
    seq,
    blocks,
    ecLen,
    cap,
    content,
    C,
    cwCells,
    cwOfData,
    fillerCells: Int32Array.from(fillerCells),
    remainder: Int32Array.from(remainder),
    maskBits: new Uint8Array(0),
    mask: 0,
    counts: [],
    data: new Uint8Array(cap),
    ec: new Uint8Array(nb * ecLen),
    tmp: new Uint8Array(ecLen),
    div: rsDivisor(ecLen),
    modules: new Uint8Array(N),
  };
  L.data.set(content);
  // Spec-style padding as a default filler
  for (let d = C, p = 0; d < cap; d++, p++) L.data[d] = p % 2 ? 0x11 : 0xec;

  const counts = [0, 0, 0, 0, 0];
  for (let i = 0; i < N; i++) counts[cls[i]]++;
  L.counts = counts;

  let mask = opts.mask;
  if (mask === "auto" || mask === undefined) {
    let best = 0;
    let bestP = Infinity;
    for (let m = 0; m < 8; m++) {
      setMask(L, m);
      renderStatic(L);
      const p = penalty(L.modules, size);
      if (p < bestP) {
        bestP = p;
        best = m;
      }
    }
    mask = best;
  }
  setMask(L, mask);
  renderStatic(L);
  return L;
}

export function setMask(L: Layout, m: number): void {
  const { size, N } = L;
  L.mask = m;
  const mb = new Uint8Array(N);
  const f = MASKS[m];
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) mb[y * size + x] = f(x, y) ? 1 : 0;
  L.maskBits = mb;
  // format bits
  const data = (ECL[L.ecl].bits << 3) | m;
  let rem = data;
  for (let i = 0; i < 10; i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  const bits = ((data << 10) | rem) ^ 0x5412;
  const b = (i: number) => (bits >>> i) & 1;
  const s = L.size;
  const base = L.base;
  const put = (x: number, y: number, v: number) => {
    base[y * s + x] = v;
  };
  for (let i = 0; i <= 5; i++) put(8, i, b(i));
  put(8, 7, b(6));
  put(8, 8, b(7));
  put(7, 8, b(8));
  for (let i = 9; i < 15; i++) put(14 - i, 8, b(i));
  for (let i = 0; i < 8; i++) put(s - 1 - i, 8, b(i));
  for (let i = 8; i < 15; i++) put(8, s - 15 + i, b(i));
  put(8, s - 8, 1);
}

/** Lay out L.data (+ freshly computed EC) into L.modules. */
export function renderStatic(L: Layout): Uint8Array {
  const { blocks, ecLen, data, ec, tmp, div, seq, cwCells, maskBits, modules, base } = L;
  for (let b = 0; b < blocks.length; b++) {
    rsRemainder(data, blocks[b].start, blocks[b].start + blocks[b].len, div, tmp);
    ec.set(tmp, b * ecLen);
  }
  modules.set(base);
  for (let n = 0; n < seq.length; n++) {
    const s = seq[n];
    const byte = s >= 0 ? data[s] : ec[-1 - s];
    for (let k = 0; k < 8; k++) {
      const c = cwCells[n * 8 + k];
      modules[c] = ((byte >>> (7 - k)) & 1) ^ maskBits[c];
    }
  }
  for (const c of L.remainder) modules[c] = 0;
  return modules;
}

/**
 * Produce one frame. want(x, y) returns true (dark) or false (light) for each
 * filler/remainder module. Returns L.modules (1 = dark), a valid QR code.
 */
export function frame(L: Layout, want: (x: number, y: number) => boolean): Uint8Array {
  const { size, fillerCells, maskBits, data, C, cap } = L;
  let p = 0;
  for (let d = C; d < cap; d++) {
    let byte = 0;
    for (let b = 0; b < 8; b++, p++) {
      const c = fillerCells[p];
      const bit = (want(c % size, Math.floor(c / size)) ? 1 : 0) ^ maskBits[c];
      byte = (byte << 1) | bit;
    }
    data[d] = byte;
  }
  renderStatic(L);
  for (const c of L.remainder) L.modules[c] = want(c % size, Math.floor(c / size)) ? 1 : 0;
  return L.modules;
}

// Standard mask penalty (used for automatic mask choice).
function penalty(m: Uint8Array, size: number): number {
  let r = 0;
  const at = (x: number, y: number) => m[y * size + x];
  for (let pass = 0; pass < 2; pass++) {
    for (let a = 0; a < size; a++) {
      let run = 0;
      let color = -1;
      const line: number[] = [];
      for (let b = 0; b < size; b++) line.push(pass ? at(a, b) : at(b, a));
      for (let b = 0; b < size; b++) {
        if (line[b] === color) {
          run++;
          if (run === 5) r += 3;
          else if (run > 5) r++;
        } else {
          color = line[b];
          run = 1;
        }
      }
      // finder-like 1:1:3:1:1 with 4 light either side
      const s = line.join("");
      let idx = -1;
      while ((idx = s.indexOf("1011101", idx + 1)) >= 0) {
        const before = s.slice(Math.max(0, idx - 4), idx);
        const after = s.slice(idx + 7, idx + 11);
        if (idx < 4 || before === "0000" || idx + 11 > size || after === "0000") r += 40;
      }
    }
  }
  for (let y = 0; y < size - 1; y++)
    for (let x = 0; x < size - 1; x++) {
      const c = at(x, y);
      if (c === at(x + 1, y) && c === at(x, y + 1) && c === at(x + 1, y + 1)) r += 3;
    }
  let dark = 0;
  for (let i = 0; i < m.length; i++) dark += m[i];
  const k = Math.ceil(Math.abs(dark * 20 - m.length * 10) / m.length) - 1;
  r += Math.max(0, k) * 10;
  return r;
}

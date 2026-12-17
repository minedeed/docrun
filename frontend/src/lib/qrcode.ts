/**
 * Minimal, zero-dependency ISO/IEC 18004 QR Code (Byte mode, ECC Level L, Versions 1..10)
 * SVG matrix generator for 100% offline LAN Companion phone pairing.
 */

// Total data codewords & EC codewords per block for ECC Level L (1-block for V1..V2, multi-block supported)
interface QrSpec {
  version: number;
  size: number;
  totalDataBytes: number;
  ecBytesPerBlock: number;
  blocksGroup1: number;
  dataBytesGroup1: number;
  blocksGroup2: number;
  dataBytesGroup2: number;
  alignCenters: number[];
}

const QR_SPECS_L: QrSpec[] = [
  { version: 1, size: 21, totalDataBytes: 19, ecBytesPerBlock: 7, blocksGroup1: 1, dataBytesGroup1: 19, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [] },
  { version: 2, size: 25, totalDataBytes: 34, ecBytesPerBlock: 10, blocksGroup1: 1, dataBytesGroup1: 34, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 18] },
  { version: 3, size: 29, totalDataBytes: 55, ecBytesPerBlock: 15, blocksGroup1: 1, dataBytesGroup1: 55, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 22] },
  { version: 4, size: 33, totalDataBytes: 80, ecBytesPerBlock: 20, blocksGroup1: 1, dataBytesGroup1: 80, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 26] },
  { version: 5, size: 37, totalDataBytes: 108, ecBytesPerBlock: 26, blocksGroup1: 1, dataBytesGroup1: 108, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 30] },
  { version: 6, size: 41, totalDataBytes: 136, ecBytesPerBlock: 18, blocksGroup1: 2, dataBytesGroup1: 68, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 34] },
  { version: 7, size: 45, totalDataBytes: 156, ecBytesPerBlock: 20, blocksGroup1: 2, dataBytesGroup1: 78, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 22, 38] },
  { version: 8, size: 49, totalDataBytes: 194, ecBytesPerBlock: 24, blocksGroup1: 2, dataBytesGroup1: 97, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 24, 42] },
  { version: 9, size: 53, totalDataBytes: 232, ecBytesPerBlock: 30, blocksGroup1: 2, dataBytesGroup1: 116, blocksGroup2: 0, dataBytesGroup2: 0, alignCenters: [6, 26, 46] },
  { version: 10, size: 57, totalDataBytes: 274, ecBytesPerBlock: 18, blocksGroup1: 2, dataBytesGroup1: 68, blocksGroup2: 2, dataBytesGroup2: 69, alignCenters: [6, 28, 50] },
];

// GF(256) with primitive polynomial 0x11D
const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
}

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    for (let j = 0; j < ecLen; j++) {
      rem[j] ^= gfMul(gen[j + 1], factor);
    }
  }
  return rem;
}

function buildFormatBits(mask: number): number {
  // ECC Level L = 01
  const data = (0b01 << 3) | (mask & 0b111);
  let rem = data << 10;
  const poly = 0b10100110111;
  for (let i = 14; i >= 10; i--) {
    if ((rem >> i) & 1) rem ^= poly << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

function buildVersionBits(version: number): number {
  let rem = version << 12;
  const poly = 0b1111100100101;
  for (let i = 17; i >= 12; i--) {
    if ((rem >> i) & 1) rem ^= poly << (i - 12);
  }
  return (version << 12) | rem;
}

export function generateQrMatrix(text: string): boolean[][] {
  const utf8 = new TextEncoder().encode(text);
  // Byte mode: 4-bit mode (0100) + 8-bit (v1..9) or 16-bit (v10) char count
  const spec = QR_SPECS_L.find((s) => {
    const headerBits = 4 + (s.version <= 9 ? 8 : 16);
    const totalBits = headerBits + utf8.length * 8;
    return Math.ceil(totalBits / 8) <= s.totalDataBytes;
  });
  if (!spec) {
    throw new Error("二维码内容过长");
  }

  // Pack bitstream
  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >> i) & 1);
  };
  pushBits(0b0100, 4);
  pushBits(utf8.length, spec.version <= 9 ? 8 : 16);
  for (const b of utf8) pushBits(b, 8);

  const capacityBits = spec.totalDataBytes * 8;
  const termLen = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataBytes = new Uint8Array(spec.totalDataBytes);
  let byteIdx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let k = 0; k < 8; k++) v = (v << 1) | bits[i + k];
    dataBytes[byteIdx++] = v;
  }
  const padBytes = [0xec, 0x11];
  let padTurn = 0;
  while (byteIdx < spec.totalDataBytes) {
    dataBytes[byteIdx++] = padBytes[padTurn % 2];
    padTurn++;
  }

  // Split into RS blocks & interleave
  const blocks: Uint8Array[] = [];
  const eccs: Uint8Array[] = [];
  let offset = 0;
  for (let i = 0; i < spec.blocksGroup1; i++) {
    const blk = dataBytes.slice(offset, offset + spec.dataBytesGroup1);
    offset += spec.dataBytesGroup1;
    blocks.push(blk);
    eccs.push(rsComputeEcc(blk, spec.ecBytesPerBlock));
  }
  for (let i = 0; i < spec.blocksGroup2; i++) {
    const blk = dataBytes.slice(offset, offset + spec.dataBytesGroup2);
    offset += spec.dataBytesGroup2;
    blocks.push(blk);
    eccs.push(rsComputeEcc(blk, spec.ecBytesPerBlock));
  }

  const finalBytes: number[] = [];
  const maxDataLen = Math.max(spec.dataBytesGroup1, spec.dataBytesGroup2);
  for (let i = 0; i < maxDataLen; i++) {
    for (const blk of blocks) {
      if (i < blk.length) finalBytes.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecBytesPerBlock; i++) {
    for (const ec of eccs) finalBytes.push(ec[i]);
  }

  // Create matrix + function module mask
  const size = spec.size;
  const modules: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false)
  );
  const isFunc: boolean[][] = Array.from({ length: size }, () =>
    Array<boolean>(size).fill(false)
  );

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && r < size && c >= 0 && c < size) {
      modules[r][c] = dark;
      isFunc[r][c] = true;
    }
  };

  // Finder patterns + separators
  const drawFinder = (top: number, left: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || r >= size || c < 0 || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Alignment patterns
  const centers = spec.alignCenters;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      const cr = centers[i];
      const cc = centers[j];
      // Skip corners overlapping finders
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist !== 1);
        }
      }
    }
  }

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Dark module & reserve format info areas
  setFunc(size - 8, 8, true);
  for (let i = 0; i < 9; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    setFunc(8, size - 1 - i, false);
    setFunc(size - 1 - i, 8, false);
  }

  // Version info for v >= 7
  if (spec.version >= 7) {
    const vBits = buildVersionBits(spec.version);
    for (let i = 0; i < 18; i++) {
      const dark = ((vBits >> i) & 1) === 1;
      const a = size - 11 + (i % 3);
      const b = Math.floor(i / 3);
      setFunc(a, b, dark);
      setFunc(b, a, dark);
    }
  }

  // Place data bits (zigzag upward/downward) + apply Mask 0 `(r + c) % 2 === 0`
  const mask = 0;
  let bitPos = 0;
  const totalBits = finalBytes.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let step = 0; step < size; step++) {
      const r = upward ? size - 1 - step : step;
      for (let k = 0; k < 2; k++) {
        const c = right - k;
        if (isFunc[r][c]) continue;
        let dark = false;
        if (bitPos < totalBits) {
          dark = ((finalBytes[bitPos >> 3] >> (7 - (bitPos & 7))) & 1) === 1;
          bitPos++;
        }
        if ((r + c) % 2 === 0) dark = !dark;
        modules[r][c] = dark;
      }
    }
    upward = !upward;
  }

  // Write Format Info bits for Mask 0
  const fmt = buildFormatBits(mask);
  for (let i = 0; i <= 5; i++) modules[8][i] = ((fmt >> (14 - i)) & 1) === 1;
  modules[8][7] = ((fmt >> 8) & 1) === 1;
  modules[8][8] = ((fmt >> 7) & 1) === 1;
  modules[7][8] = ((fmt >> 6) & 1) === 1;
  for (let i = 9; i < 15; i++) modules[14 - i][8] = ((fmt >> (14 - i)) & 1) === 1;

  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = ((fmt >> i) & 1) === 1;
  for (let i = 0; i < 7; i++) modules[size - 7 + i][8] = ((fmt >> (14 - i)) & 1) === 1;

  return modules;
}

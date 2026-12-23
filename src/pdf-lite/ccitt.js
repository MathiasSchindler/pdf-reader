// T.4 terminating codes, indexed by run length.
const WHITE = `00110101 000111 0111 1000 1011 1100 1110 1111 10011 10100 00111 01000 001000 000011 110100 110101
101010 101011 0100111 0001100 0001000 0010111 0000011 0000100 0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010
00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000 00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010
00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000 01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100`;
const BLACK = `0000110111 010 11 10 011 0011 0010 00011 000101 000100 0000100 0000101 0000111 00000100 00000111 000011000
0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000 00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001
000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111 000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111
000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111 000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111`;
// Make-up codes are successive multiples of 64; lengths from 1792 are shared.
const WHITE_MAKEUP = `11011 10010 010111 0110111 00110110 00110111 01100100 01100101 01101000 01100111 011001100 011001101 011010010 011010011
011010100 011010101 011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001 010011010 011000 010011011`;
const BLACK_MAKEUP = `0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100 0000001101101 0000001001010 0000001001011
0000001001100 0000001001101 0000001110010 0000001110011 0000001110100 0000001110101 0000001110110 0000001110111 0000001010010
0000001010011 0000001010100 0000001010101 0000001011010 0000001011011 0000001100100 0000001100101`;
const SHARED = `00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101 000000010110 000000010111 000000011100 000000011101 000000011110 000000011111`;

function codeKey(code) {
  return parseInt(`1${code}`, 2);
}

function runTable(terminating, makeup) {
  return new Map([
    ...terminating.split(/\s+/).map((code, index) => [codeKey(code), index]),
    ...`${makeup} ${SHARED}`.split(/\s+/).map((code, index) => [codeKey(code), (index + 1) * 64]),
  ]);
}

const RUNS = [runTable(WHITE, WHITE_MAKEUP), runTable(BLACK, BLACK_MAKEUP)];
const MODES = new Map([
  ["1", 0], ["011", 1], ["010", -1], ["000011", 2], ["000010", -2],
  ["0000011", 3], ["0000010", -3], ["001", "horizontal"], ["0001", "pass"],
].map(([code, mode]) => [codeKey(code), mode]));

export function decodeCcitt(bytes, width, height, parameters, checkpoint) {
  const { K = 0, Columns = 1728, Rows = 0, EndOfLine = false, EncodedByteAlign = false, BlackIs1 = false,
    DamagedRowsBeforeError = 0 } = parameters;
  if (!Number.isInteger(K) || Columns !== width || Rows !== 0 && Rows !== height || DamagedRowsBeforeError) {
    throw new Error("Unsupported CCITT fax parameters");
  }
  const stride = Math.ceil(width / 8);
  const output = new Uint8Array(stride * height);
  if (!BlackIs1) output.fill(255);
  let bit = 0;
  const readBit = () => {
    if (bit >= bytes.length * 8) throw new Error("Truncated CCITT fax image");
    const index = bit++;
    return (bytes[index >>> 3] >>> (7 - (index & 7))) & 1;
  };
  const readCode = (table, maxBits) => {
    let key = 1;
    for (let count = 0; count < maxBits; count++) {
      key = (key << 1) | readBit();
      const code = table.get(key);
      if (code !== undefined) return code;
    }
    throw new Error("Invalid CCITT fax code");
  };
  const readRun = (color, max) => {
    let run = 0, segment;
    do {
      segment = readCode(RUNS[color], 13);
      run += segment;
      if (run > max) throw new Error("CCITT run exceeds row width");
    } while (segment >= 64);
    return run;
  };
  let previous = [];
  for (let y = 0; y < height; y++) {
    checkpoint();
    if (EndOfLine || K > 0) {
      let zeros = 0;
      while (readBit() === 0) {
        if (++zeros > 32) throw new Error("Unsupported CCITT end-of-line padding");
      }
      if (zeros < 11) throw new Error("Invalid CCITT end-of-line code");
    }
    const oneDimensional = K === 0 || K > 0 && readBit() === 1;
    const changes = [];
    let x = 0, color = 0, cursor = 0, initial = true;
    const advance = (end, change) => {
      if (end < x || end > width) throw new Error("Invalid CCITT changing element");
      if (color) {
        for (let column = x; column < end; column++) {
          output[y * stride + (column >> 3)] ^= 128 >> (column & 7);
        }
      }
      x = end;
      if (change) {
        changes.push(end);
        color ^= 1;
      }
    };
    for (let codes = 0; x < width; codes++) {
      if (codes > 2 * width + 2) throw new Error("Too many CCITT codes in a row");
      if (oneDimensional) {
        advance(x + readRun(color, width - x), true);
      } else {
        while (cursor < previous.length && (initial ? previous[cursor] < x : previous[cursor] <= x)) cursor++;
        const index = cursor + ((cursor & 1) === color ? 0 : 1);
        const b1 = previous[index] ?? width;
        const b2 = previous[index + 1] ?? width;
        const mode = readCode(MODES, 7);
        if (mode === "horizontal") {
          advance(x + readRun(color, width - x), true);
          advance(x + readRun(color, width - x), true);
        } else if (mode === "pass") {
          advance(b2, false);
        } else {
          advance(b1 + mode, true);
        }
      }
      initial = false;
    }
    if (EncodedByteAlign) bit = Math.ceil(bit / 8) * 8;
    previous = changes;
  }
  return output;
}

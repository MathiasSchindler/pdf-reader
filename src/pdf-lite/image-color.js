const D50 = [0.9642, 1, 0.8249];
const D65 = [0.95047, 1, 1.08883];
const BRADFORD = [0.8951, 0.2664, -0.1614, -0.7502, 1.7135, 0.0367, 0.0389, -0.0685, 1.0296];
const INVERSE_BRADFORD = [0.986993, -0.147054, 0.159963, 0.432305, 0.51836, 0.049291, -0.008529, 0.040043, 0.968487];
const XYZ_TO_SRGB = [3.240454, -1.537139, -0.498531, -0.969266, 1.876011, 0.041556, 0.055643, -0.204026, 1.057225];

function multiply(matrix, a, b, c) {
  return [
    matrix[0] * a + matrix[1] * b + matrix[2] * c,
    matrix[3] * a + matrix[4] * b + matrix[5] * c,
    matrix[6] * a + matrix[7] * b + matrix[8] * c,
  ];
}

function converter(white) {
  const source = multiply(BRADFORD, ...white);
  const destination = multiply(BRADFORD, ...D65);
  const gains = destination.map((value, index) => value / source[index]);
  return (xyz) => {
    const [l, m, s] = multiply(BRADFORD, ...xyz);
    const rgb = multiply(XYZ_TO_SRGB, ...multiply(INVERSE_BRADFORD, l * gains[0], m * gains[1], s * gains[2]));
    return rgb.map((value) => Math.round(255 * Math.max(0, Math.min(1, value <= 0.0031308 ?
      12.92 * value : 1.055 * value ** (1 / 2.4) - 0.055))));
  };
}

function validNumbers(value, count) {
  return Array.isArray(value) && value.length === count && value.every(Number.isFinite);
}

export function calibratedImageColor(space) {
  if (!Array.isArray(space) || !["CalGray", "CalRGB", "Lab"].includes(space[0])) return null;
  const [name, params] = space;
  const white = params?.WhitePoint;
  if (!validNumbers(white, 3) || white.some((value) => value <= 0)) return null;
  const rgb = converter(white);
  if (name === "CalGray") {
    const gamma = params.Gamma ?? 1;
    if (!Number.isFinite(gamma) || gamma <= 0) return null;
    return { ranges: [0, 1], convert: (a) => rgb(white.map((value) => value * a ** gamma)) };
  }
  if (name === "Lab") {
    const range = params.Range ?? [-100, 100, -100, 100];
    if (!validNumbers(range, 4) || range[0] > range[1] || range[2] > range[3]) return null;
    const lab = (value) => value >= 6 / 29 ? value ** 3 : (108 / 841) * (value - 4 / 29);
    return {
      ranges: [0, 100, ...range],
      convert: (l, a, b) => {
        const m = (l + 16) / 116;
        return rgb([white[0] * lab(m + a / 500), white[1] * lab(m), white[2] * lab(m - b / 200)]);
      },
    };
  }
  const gamma = params.Gamma ?? [1, 1, 1], matrix = params.Matrix ?? [1, 0, 0, 0, 1, 0, 0, 0, 1];
  if (!validNumbers(gamma, 3) || gamma.some((value) => value <= 0) || !validNumbers(matrix, 9)) return null;
  const transposed = [matrix[0], matrix[3], matrix[6], matrix[1], matrix[4], matrix[7], matrix[2], matrix[5], matrix[8]];
  return { ranges: [0, 1, 0, 1, 0, 1], convert: (a, b, c) => rgb(multiply(transposed, a ** gamma[0], b ** gamma[1], c ** gamma[2])) };
}

export function iccImageColor(bytes, components) {
  if (bytes.length < 132 || ![1, 3].includes(components)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (offset) => view.getUint32(offset);
  const fixed = (offset) => view.getInt32(offset) / 65536;
  const length = uint(0), count = uint(128);
  const tag = (offset) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
  if (tag(36) !== "acsp" || tag(20) !== "XYZ " || tag(16) !== (components === 1 ? "GRAY" : "RGB ") ||
      length > bytes.length || count > 256 || 132 + count * 12 > length) return null;
  const tags = new Map();
  for (let index = 0; index < count; index++) {
    const record = 132 + index * 12;
    const offset = uint(record + 4), size = uint(record + 8);
    if (offset >= 132 && size >= 12 && offset + size <= length) tags.set(tag(record), [offset, size]);
  }
  if (["A2B0", "A2B1", "A2B2", "D2B0", "D2B1", "D2B2", "D2B3"].some((key) => tags.has(key))) return null;
  const curve = (name) => {
    const [offset, size] = tags.get(name) ?? [0, 0];
    if (size >= 12 && tag(offset) === "curv") {
      const entries = uint(offset + 8);
      if (12 + entries * 2 > size) return null;
      if (!entries) return (value) => value;
      if (entries === 1) {
        const gamma = view.getUint16(offset + 12) / 256;
        return gamma > 0 ? (value) => value ** gamma : null;
      }
      return (value) => {
        const position = value * (entries - 1), left = Math.floor(position), fraction = position - left;
        return ((1 - fraction) * view.getUint16(offset + 12 + left * 2) +
          fraction * view.getUint16(offset + 12 + Math.min(left + 1, entries - 1) * 2)) / 65535;
      };
    }
    if (size >= 16 && tag(offset) === "para") {
      const kind = view.getUint16(offset + 8), parameters = [1, 3, 4, 5, 7][kind];
      if (!parameters || 12 + 4 * parameters > size) return null;
      const [g, a, b, c, d, e, f] = Array.from({ length: parameters }, (_, index) => fixed(offset + 12 + 4 * index));
      if (!(g > 0) || kind && !(a > 0)) return null;
      if (!kind) return (value) => value ** g;
      if (kind === 1) return (value) => value >= -b / a ? Math.max(0, a * value + b) ** g : 0;
      if (kind === 2) return (value) => value >= -b / a ? Math.max(0, a * value + b) ** g + c : c;
      return (value) => value >= d ? Math.max(0, a * value + b) ** g + (e ?? 0) : c * value + (f ?? 0);
    }
    return null;
  };
  const rgb = converter(D50);
  if (components === 1) {
    const gray = curve("kTRC");
    return gray && { ranges: [0, 1], convert: (value) => rgb(D50.map((component) => component * gray(value))) };
  }
  const curves = ["rTRC", "gTRC", "bTRC"].map(curve);
  const columns = ["rXYZ", "gXYZ", "bXYZ"].map((name) => {
    const [offset, size] = tags.get(name) ?? [0, 0];
    return size >= 20 && tag(offset) === "XYZ " ? [fixed(offset + 8), fixed(offset + 12), fixed(offset + 16)] : null;
  });
  if (curves.some((value) => !value) || columns.some((value) => !value)) return null;
  const matrix = columns[0].flatMap((_, index) => columns.map((column) => column[index]));
  return { ranges: [0, 1, 0, 1, 0, 1], convert: (a, b, c) => rgb(multiply(matrix, curves[0](a), curves[1](b), curves[2](c))) };
}

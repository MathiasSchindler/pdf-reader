function text(bytes) {
  return new TextDecoder("latin1").decode(bytes);
}

function type1Bytes(bytes, initial, discard) {
  const result = new Uint8Array(Math.max(0, bytes.length - discard));
  let state = initial;
  for (let index = 0; index < bytes.length; index++) {
    const value = bytes[index], decoded = value ^ (state >>> 8);
    state = ((value + state) * 52845 + 22719) & 65535;
    if (index >= discard) result[index - discard] = decoded;
  }
  return result;
}

function segments(bytes, length1, length2) {
  if (bytes[0] !== 128) {
    if (!Number.isSafeInteger(length1) || !Number.isSafeInteger(length2) || length1 <= 0 ||
        length2 <= 4 || length1 + length2 > bytes.length) throw new Error("Invalid embedded Type 1 segment lengths");
    const header = text(bytes.subarray(0, length1));
    if (!/\beexec\b/.test(header)) throw new Error("Missing embedded Type 1 private dictionary");
    let data = bytes.subarray(length1, length1 + length2);
    if (data[0] >= 48 && data[0] <= 102) {
      const source = text(data);
      if (/^[\da-fA-F\s]+$/.test(source)) {
        const hex = source.replace(/\s+/g, "");
        if (hex.length % 2) throw new Error("Invalid Type 1 ASCII segment");
        data = new Uint8Array(hex.length / 2);
        for (let index = 0; index < data.length; index++) data[index] = parseInt(hex.slice(index * 2, index * 2 + 2), 16);
      }
    }
    return [header, data];
  }
  const encrypted = [];
  let header = "", length = 0;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let offset = 0; offset + 2 <= bytes.length && bytes[offset] === 128;) {
    const kind = bytes[offset + 1];
    if (kind === 3 || kind === 1 && encrypted.length) break;
    if (offset + 6 > bytes.length || ![1, 2].includes(kind)) throw new Error("Invalid Type 1 PFB segment");
    const size = view.getUint32(offset + 2, true), start = offset + 6;
    offset = start + size;
    if (!size || offset > bytes.length) throw new Error("Truncated Type 1 PFB segment");
    const data = bytes.subarray(start, offset);
    if (kind === 1) header += text(data);
    else {
      encrypted.push(data);
      length += size;
    }
  }
  if (!/\beexec\b/.test(header) || length <= 4) throw new Error("Missing Type 1 PFB private dictionary");
  const data = new Uint8Array(length);
  for (let i = 0, offset = 0; i < encrypted.length; i++) {
    data.set(encrypted[i], offset);
    offset += encrypted[i].length;
  }
  return [header, data];
}

export function parseType1Outlines(bytes, length1, length2) {
  const [header, encrypted] = segments(bytes, length1, length2);
  const data = type1Bytes(encrypted, 55665, 4), source = text(data);
  const marker = /\/CharStrings\s+(\d{1,5})\s+dict\b/.exec(source);
  if (!marker) throw new Error("Missing Type 1 CharStrings dictionary");
  const lenIV = Number(/\/lenIV\s+(-?\d{1,2})\s+def\b/.exec(source.slice(0, marker.index))?.[1] ?? 4);
  if (lenIV < -1 || lenIV > 32) throw new Error("Unsupported Type 1 CharString prefix length");
  const subrs = new Map(), glyphs = new Map(), encoding = new Map();
  for (const match of header.matchAll(/\bdup\s+(\d{1,3})\s+\/([A-Za-z0-9._-]+)\s+put\b/g)) {
    if (Number(match[1]) < 256) encoding.set(Number(match[1]), match[2]);
  }
  const subrsMarker = /\/Subrs\s+(\d{1,5})\s+array\b/.exec(source.slice(0, marker.index));
  const read = (pattern, start, end, count, target, key) => {
    pattern.lastIndex = start;
    for (let index = 0; index < count; index++) {
      const match = pattern.exec(source);
      if (!match || match.index >= end) break;
      const size = Number(match[2]), begin = pattern.lastIndex;
      if (size <= 0 || begin + size > end) throw new Error("Invalid Type 1 CharString data length");
      target.set(key(match[1]), data.subarray(begin, begin + size));
      pattern.lastIndex = begin + size;
    }
  };
  if (subrsMarker) {
    read(/\bdup\s+(\d{1,5})\s+(\d{1,8})\s+(?:RD|-\|)(?:\r\n|\s)/g,
      subrsMarker.index + subrsMarker[0].length, marker.index, Number(subrsMarker[1]), subrs, Number);
  }
  read(/\/([A-Za-z0-9._-]+)\s+(\d{1,8})\s+(?:RD|-\|)(?:\r\n|\s)/g,
    marker.index + marker[0].length, data.length, Number(marker[1]), glyphs, String);
  if (!glyphs.size) throw new Error("No usable Type 1 CharStrings");
  const matrix = /\/FontMatrix\s*[[{]([^\]}]+)[\]}]/.exec(header)?.[1]?.trim().split(/\s+/).map(Number);
  const fontMatrix = matrix?.length === 6 && matrix.every(Number.isFinite) ? matrix : [0.001, 0, 0, 0.001, 0, 0];
  return { kind: "type1", unitsPerEm: 1000, fontMatrix, glyphs, subrs, lenIV, encoding, glyphCache: new Map() };
}

export function type1GlyphOutline(font, name, charge) {
  const key = font.glyphs.has(name) ? name : ".notdef";
  if (font.glyphCache.has(key)) return font.glyphCache.get(key);
  const program = font.glyphs.get(key);
  if (!program) return null;
  const commands = [], values = [], results = [];
  let x = 0, y = 0, contourX = 0, contourY = 0, remaining = 4096;
  let flex = null;
  const move = (dx, dy) => {
    x += dx; y += dy;
    if (flex) return;
    contourX = x; contourY = y;
    commands.push(["M", x, y]);
  };
  const line = (dx, dy) => {
    x += dx; y += dy;
    commands.push(["L", x, y]);
  };
  const curve = (x1, y1, x2, y2, x3, y3) => {
    const a = x + x1, b = y + y1, c = a + x2, d = b + y2;
    x = c + x3; y = d + y3;
    commands.push(["C", a, b, c, d, x, y]);
  };
  const run = (encrypted, depth) => {
    if (depth > 10 || encrypted.length > 65536) return false;
    const bytes = font.lenIV === -1 ? encrypted : type1Bytes(encrypted, 4330, font.lenIV);
    for (let offset = 0; offset < bytes.length;) {
      charge();
      if (--remaining < 0 || values.length > 24) return false;
      const op = bytes[offset++];
      if (op >= 32) {
        if (op < 247) values.push(op - 139);
        else if (op < 255 && offset < bytes.length) {
          values.push(op < 251 ? (op - 247) * 256 + bytes[offset++] + 108 : -(op - 251) * 256 - bytes[offset++] - 108);
        } else if (op === 255 && offset + 4 <= bytes.length) {
          values.push(new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getInt32(0));
          offset += 4;
        } else return false;
        continue;
      }
      if (op === 10) {
        const subroutine = font.subrs.get(values.pop());
        if (!subroutine || !run(subroutine, depth + 1)) return false;
        continue;
      }
      if (op === 11) return depth > 0;
      if (op === 14) return true;
      if (op === 12) {
        const escape = bytes[offset++];
        if (escape === 12 && values.length >= 2 && values.at(-1) !== 0) {
          const divisor = values.pop(), value = values.pop();
          values.push(value / divisor);
          continue;
        }
        if (escape === 16 && values.length >= 2) {
          const subroutine = values.pop(), count = values.pop();
          if (!Number.isInteger(count) || count < 0 || count > values.length) return false;
          const args = values.splice(values.length - count, count);
          if (subroutine === 1 && count === 0 && !flex) {
            flex = [];
          } else if (subroutine === 2 && count === 0 && flex && flex.length < 7) {
            flex.push([x, y]);
          } else if (subroutine === 0 && count === 3 && flex?.length === 7) {
            // The first point is the flex reference point; the next six
            // are the controls and endpoints of the two cubic curves.
            commands.push(["C", ...flex[1], ...flex[2], ...flex[3]], ["C", ...flex[4], ...flex[5], ...flex[6]]);
            [x, y] = flex[6];
            results.push(y, x);
            flex = null;
          } else if (subroutine === 3 && count === 1) {
            results.push(args[0]);
          } else return false;
          continue;
        }
        if (escape === 17 && results.length) {
          values.push(results.pop());
          continue;
        }
        if (escape === 33 && values.length === 2) {
          [x, y] = values;
          values.length = 0;
          continue;
        }
        if (escape === 7 && values.length === 4) {
          [x, y] = values;
        } else if (![0, 1, 2].includes(escape)) return false;
      } else if (op === 13 && values.length === 2) {
        x = values[0]; y = 0;
      } else if (op === 4 && values.length === 1) move(0, values[0]);
      else if (op === 21 && values.length === 2) move(...values);
      else if (op === 22 && values.length === 1) move(values[0], 0);
      else if (op === 5 && values.length === 2) line(...values);
      else if (op === 6 && values.length === 1) line(values[0], 0);
      else if (op === 7 && values.length === 1) line(0, values[0]);
      else if (op === 8 && values.length === 6) curve(...values);
      else if (op === 30 && values.length === 4) curve(0, values[0], values[1], values[2], values[3], 0);
      else if (op === 31 && values.length === 4) curve(values[0], 0, values[1], values[2], 0, values[3]);
      else if (op === 9) {
        commands.push(["Z"]);
        x = contourX; y = contourY;
      } else if (![1, 3].includes(op)) return false;
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false;
      values.length = 0;
    }
    return false;
  };
  const outline = run(program, 0) ? { commands } : null;
  if (font.glyphCache.size < 256) font.glyphCache.set(key, outline);
  return outline;
}

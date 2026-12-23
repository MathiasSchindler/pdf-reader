function bitReader(bytes) {
  let position = 0;
  const end = bytes.length * 8;
  return {
    get remaining() { return end - position; },
    read(bits) {
      if (position + bits > end) throw new Error("Truncated PDF mesh record");
      let value = 0;
      while (bits) {
        const offset = position % 8;
        const take = Math.min(bits, 8 - offset);
        value = value * 2 ** take + ((bytes[Math.floor(position / 8)] >> (8 - offset - take)) & ((1 << take) - 1));
        bits -= take;
        position += take;
      }
      return value;
    },
    align() { position = Math.ceil(position / 8) * 8; },
  };
}

export function readMesh(bytes, options, project, chargeRecord) {
  const { type, coordinateBits, componentBits, flagBits, decode, components, columns } = options;
  if (![4, 5, 6, 7].includes(type) || ![1, 2, 4, 8, 12, 16, 24, 32].includes(coordinateBits) ||
      ![1, 2, 4, 8, 12, 16].includes(componentBits) ||
      (type === 5 ? !Number.isInteger(columns) || columns < 2 : ![2, 4, 8].includes(flagBits)) ||
      !Array.isArray(decode) || decode.length !== 4 + 2 * components || !decode.every(Number.isFinite)) {
    throw new Error("Invalid PDF mesh dictionary");
  }
  const bits = bitReader(bytes), maximumCoordinate = 2 ** coordinateBits - 1, maximumComponent = 2 ** componentBits - 1;
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  const sample = (pair, width, max) => {
    const min = decode[pair * 2], maxValue = decode[pair * 2 + 1], fraction = bits.read(width) / max;
    return min * (1 - fraction) + maxValue * fraction;
  };
  const point = () => {
    const [x, y] = project(sample(0, coordinateBits, maximumCoordinate), sample(1, coordinateBits, maximumCoordinate));
    if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error("Invalid PDF mesh coordinate");
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
    return [x, y];
  };
  const color = () => Array.from({ length: components }, (_, index) => sample(index + 2, componentBits, maximumComponent));
  const vertex = () => [...point(), ...color()];
  const triangles = [], patches = [];
  if (type === 4) {
    const readVertex = () => {
      chargeRecord();
      const flag = bits.read(flagBits), value = vertex();
      bits.align();
      return { flag, value };
    };
    while (bits.remaining) {
      const { flag, value } = readVertex();
      const previous = triangles.at(-1);
      if (flag === 0) triangles.push([value, readVertex().value, readVertex().value]);
      else if (previous && (flag === 1 || flag === 2)) triangles.push([previous[2 - flag], previous[2], value]);
      else throw new Error("Invalid PDF triangle mesh flag");
    }
  } else if (type === 5) {
    const vertices = [];
    while (bits.remaining >= 2 * coordinateBits + components * componentBits) {
      chargeRecord();
      vertices.push(vertex());
    }
    if (vertices.length % columns || bits.remaining > 7) throw new Error("Incomplete PDF lattice mesh row");
    for (let index = 0; index + columns + 1 < vertices.length; index++) {
      if (index % columns === columns - 1) continue;
      const a = vertices[index], b = vertices[index + 1], c = vertices[index + columns], d = vertices[index + columns + 1];
      triangles.push([a, b, c], [b, d, c]);
    }
  } else {
    const pointCount = type === 6 ? 12 : 16;
    while (bits.remaining > 7) {
      chargeRecord();
      const flag = bits.read(flagBits);
      const previous = patches.at(-1);
      if (flag > 3 || flag && !previous) throw new Error("Invalid PDF patch mesh flag");
      const points = flag ? Array.from({ length: 4 }, (_, n) => previous.points[(3 * flag + n) % 12]) : [];
      const colors = flag ? [previous.colors[flag], previous.colors[(flag + 1) % 4]] : [];
      while (points.length < pointCount) points.push(point());
      while (colors.length < 4) colors.push(color());
      patches.push({ points, colors });
    }
  }
  return { type, bounds, triangles, patches };
}

const mix = (a, b, t) => a * (1 - t) + b * t;
const cubic = (a, b, c, d, t) => {
  const k = 1 - t;
  return a * k ** 3 + 3 * b * t * k ** 2 + 3 * c * t ** 2 * k + d * t ** 3;
};

function patchVertex({ points, colors }, type, u, v) {
  const output = [0, 0];
  for (let axis = 0; axis < 2; axis++) {
    const coordinate = (index) => points[index][axis];
    if (type === 6) {
      const top = cubic(coordinate(0), coordinate(1), coordinate(2), coordinate(3), u);
      const bottom = cubic(coordinate(9), coordinate(8), coordinate(7), coordinate(6), u);
      const left = cubic(coordinate(0), coordinate(11), coordinate(10), coordinate(9), v);
      const right = cubic(coordinate(3), coordinate(4), coordinate(5), coordinate(6), v);
      output[axis] = mix(top, bottom, v) + mix(left, right, u) -
        mix(mix(coordinate(0), coordinate(3), u), mix(coordinate(9), coordinate(6), u), v);
    } else {
      output[axis] = cubic(
        cubic(coordinate(0), coordinate(1), coordinate(2), coordinate(3), u),
        cubic(coordinate(11), coordinate(12), coordinate(13), coordinate(4), u),
        cubic(coordinate(10), coordinate(15), coordinate(14), coordinate(5), u),
        cubic(coordinate(9), coordinate(8), coordinate(7), coordinate(6), u), v);
    }
  }
  for (let i = 0; i < colors[0].length; i++) {
    output.push(mix(mix(colors[0][i], colors[1][i], u), mix(colors[3][i], colors[2][i], u), v));
  }
  return output;
}

export function rasterizeMesh(mesh, raster, convert, charge) {
  const { left, top, sx, sy, width, height, data } = raster;
  const convertVertex = (vertex) => [(vertex[0] - left) / sx, (vertex[1] - top) / sy];
  const samples = [];
  const paint = (a, b, c) => {
    const [ax, ay] = convertVertex(a), [bx, by] = convertVertex(b), [cx, cy] = convertVertex(c);
    const area = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (!Number.isFinite(area) || Math.abs(area) < 1e-12) return;
    const x0 = Math.max(0, Math.floor(Math.min(ax, bx, cx))), x1 = Math.min(width, Math.ceil(Math.max(ax, bx, cx)));
    const y0 = Math.max(0, Math.floor(Math.min(ay, by, cy))), y1 = Math.min(height, Math.ceil(Math.max(ay, by, cy)));
    if (x1 <= x0 || y1 <= y0) return;
    charge((x1 - x0) * (y1 - y0));
    samples.length = a.length - 2;
    for (let y = y0; y < y1; y++) {
      const dy = y + 0.5 - cy;
      for (let x = x0; x < x1; x++) {
        const dx = x + 0.5 - cx;
        const wa = ((by - cy) * dx + (cx - bx) * dy) / area;
        const wb = ((cy - ay) * dx + (ax - cx) * dy) / area, wc = 1 - wa - wb;
        if (wa < -1e-8 || wb < -1e-8 || wc < -1e-8) continue;
        for (let i = 2; i < a.length; i++) samples[i - 2] = wa * a[i] + wb * b[i] + wc * c[i];
        const rgb = convert(samples);
        if (!rgb) return false;
        const index = 4 * (y * width + x);
        data[index] = rgb[0];
        data[index + 1] = rgb[1];
        data[index + 2] = rgb[2];
        data[index + 3] = rgb[3] ?? 255;
      }
    }
  };
  for (const [a, b, c] of mesh.triangles) if (paint(a, b, c) === false) return false;
  for (const patch of mesh.patches) {
    const size = Math.max(...[0, 1].map((axis) => {
      const coordinates = patch.points.map((point) => point[axis]);
      return (Math.max(...coordinates) - Math.min(...coordinates)) / (axis ? sy : sx);
    }));
    const count = Math.max(4, Math.min(20, Math.ceil(size / 8)));
    charge(2 * count * count);
    const row = (y) => Array.from({ length: count + 1 }, (_, x) => patchVertex(patch, mesh.type, x / count, y / count));
    let previous = row(0);
    for (let y = 1; y <= count; y++) {
      const next = row(y);
      for (let x = 0; x < count; x++) {
        if (paint(previous[x], previous[x + 1], next[x]) === false ||
            paint(previous[x + 1], next[x + 1], next[x]) === false) return false;
      }
      previous = next;
    }
  }
  return true;
}

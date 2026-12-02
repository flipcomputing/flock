export const LINE_POINTS = [
  [0, 0, 0],
  [1, 1, 0],
  [2, 0, 0],
];
export const MAX_LINE_POINTS = 1000;
export const COLOUR_SPREADS = ['smooth', 'bands', 'repeat'];
export const LINE_STYLES = ['solid', 'dashed', 'dotted'];
export const LINE_ENDS = ['none', 'end', 'start', 'both'];

const CURVE_STEPS = 12;
const ARROW_LENGTH = 3;
const ARROW_WIDTH = 3;
const MAX_ARROW_SHARE = 0.45;
const ARROW_STEP = 0.001;
const DASH_PERIOD = { dashed: 6, dotted: 2 };
const DASH_GAP = { dashed: 0.4, dotted: 0.5 };
const SMOOTH_SAMPLES = { min: 256, max: 4096, perPoint: 4 };

export function linePointList(points) {
  if (!Array.isArray(points)) return null;
  const list = points.map((p) => {
    const [x, y, z] = Array.isArray(p) ? p : [p?.x, p?.y, p?.z];
    return [Number(x), Number(y), Number(z ?? 0)];
  });
  return list.every((p) => p.every(Number.isFinite)) ? list : null;
}

export function lineError(points) {
  const list = linePointList(points);
  if (!list) return 'points must be numbers';
  if (list.length < 2) return 'a line needs at least 2 points';
  return null;
}

const columnIndex = (columns, names) =>
  columns.findIndex((c) => names.includes(String(c).trim().toLowerCase()));

export function tableLine(table) {
  if (!table || !Array.isArray(table.columns) || !Array.isArray(table.rows)) return null;
  const x = columnIndex(table.columns, ['x']);
  const y = columnIndex(table.columns, ['y']);
  if (x === -1 || y === -1) return null;
  const z = columnIndex(table.columns, ['z']);
  const colour = columnIndex(table.columns, ['colour', 'color']);
  const value = (row, c) => (c === -1 || row[c] === '' ? 0 : Number(row[c]));
  const points = table.rows.map((row) => [value(row, x), value(row, y), value(row, z)]);
  const colours = colour === -1 ? null : table.rows.map((row) => row[colour]);
  return { points, colours };
}

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add = (a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scale = (a, s) => [a[0] * s, a[1] * s, a[2] * s];
const length = (a) => Math.hypot(a[0], a[1], a[2]);
const lerp = (a, b, t) => add(a, scale(sub(b, a), t));

function catmullRom(p0, p1, p2, p3, t) {
  const t2 = t * t;
  const t3 = t2 * t;
  return [0, 1, 2].map(
    (i) =>
      0.5 *
      (2 * p1[i] +
        (p2[i] - p0[i]) * t +
        (2 * p0[i] - 5 * p1[i] + 4 * p2[i] - p3[i]) * t2 +
        (3 * p1[i] - p0[i] - 3 * p2[i] + p3[i]) * t3)
  );
}

export function linePath(points, { curved = false, closed = false } = {}) {
  const n = points.length;
  const segments = closed ? n : n - 1;
  const at = (i) => (closed ? points[(i + n) % n] : points[Math.max(0, Math.min(n - 1, i))]);
  const out = [];
  const source = [];
  for (let j = 0; j < segments; j++) {
    if (!curved) {
      out.push(at(j));
      source.push(j);
      continue;
    }
    const p1 = at(j);
    const p2 = at(j + 1);
    const p0 = closed || j > 0 ? at(j - 1) : sub(scale(p1, 2), p2);
    const p3 = closed || j + 2 < n ? at(j + 2) : sub(scale(p2, 2), p1);
    for (let k = 0; k < CURVE_STEPS; k++) {
      out.push(catmullRom(p0, p1, p2, p3, k / CURVE_STEPS));
      source.push(j + k / CURVE_STEPS);
    }
  }
  out.push(at(segments));
  source.push(segments);

  const kept = [0];
  for (let i = 1; i < out.length; i++) {
    if (length(sub(out[i], out[kept[kept.length - 1]])) > 1e-9) kept.push(i);
  }
  return { points: kept.map((i) => out[i]), source: kept.map((i) => source[i]), segments };
}

const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const clamp01 = (v) => Math.max(0, Math.min(1, v));

export function rayToSegment(origin, direction, a, b) {
  const u = sub(b, a);
  const w = sub(a, origin);
  const uu = dot(u, u);
  const uv = dot(u, direction);
  const vv = dot(direction, direction);
  const uw = dot(u, w);
  const vw = dot(direction, w);
  const denominator = uu * vv - uv * uv;
  let t = uu === 0 ? 0 : denominator > 1e-12 ? clamp01((uv * vw - vv * uw) / denominator) : 0;
  const s = Math.max(0, (uv * t + vw) / vv);
  if (uu !== 0) t = clamp01((s * uv - uw) / uu);
  const onSegment = add(a, scale(u, t));
  const onRay = add(origin, scale(direction, s));
  return { t, point: onSegment, distance: length(sub(onSegment, onRay)) };
}

export function insertIndexAt(source, segments) {
  return Math.min(Math.floor(source), segments - 1) + 1;
}

export function pathLengths(points) {
  const lengths = [0];
  for (let i = 1; i < points.length; i++) {
    lengths.push(lengths[i - 1] + length(sub(points[i], points[i - 1])));
  }
  return lengths;
}

function stopsAt(count, segments) {
  if (count === 1) return [0];
  return Array.from({ length: count }, (_, k) => (k * segments) / (count - 1));
}

function interpolate(values, stops, s, mix) {
  if (values.length === 1 || s <= stops[0]) return values[0];
  for (let k = 1; k < stops.length; k++) {
    if (s <= stops[k]) {
      const t = (s - stops[k - 1]) / (stops[k] - stops[k - 1] || 1);
      return mix(values[k - 1], values[k], t);
    }
  }
  return values[values.length - 1];
}

const mixNumber = (a, b, t) => a + (b - a) * t;

function spread(values, segments, closed) {
  if (closed && values.length === segments) {
    return { list: [...values, values[0]], stops: stopsAt(segments + 1, segments) };
  }
  return { list: values, stops: stopsAt(values.length, segments) };
}

export function widthAt(widths, s, segments, closed = false) {
  const { list, stops } = spread(widths, segments, closed);
  return interpolate(list, stops, s, mixNumber);
}

function hexToRgb(hex) {
  const h = String(hex).replace('#', '');
  const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h.slice(0, 6);
  const n = parseInt(full, 16);
  return Number.isNaN(n) ? [1, 1, 1] : [(n >> 16) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

const mixRgb = (a, b, t) => [0, 1, 2].map((i) => a[i] + (b[i] - a[i]) * t);

export function colourAt(colours, s, segments, closed = false) {
  const { list, stops } = spread(colours.map(hexToRgb), segments, closed);
  return interpolate(list, stops, s, mixRgb);
}

export function bandColour(colours, segment, segments, mode) {
  const rgb = colours.map(hexToRgb);
  if (mode === 'repeat') return rgb[segment % rgb.length];
  if (rgb.length === segments) return rgb[segment];
  return rgb[Math.min(rgb.length - 1, Math.floor((segment * rgb.length) / segments))];
}

function addArrow(points, source, widths, atStart) {
  const pts = atStart ? [...points].reverse() : [...points];
  const src = atStart ? [...source].reverse() : [...source];
  const wid = atStart ? [...widths].reverse() : [...widths];
  const lengths = pathLengths(pts);
  const total = lengths[lengths.length - 1];
  const tip = pts[pts.length - 1];
  const tipSource = src[src.length - 1];
  const lineWidth = wid[wid.length - 1];
  const arrowLength = Math.min(lineWidth * ARROW_LENGTH, total * MAX_ARROW_SHARE);
  if (!(arrowLength > 0)) return { points, source, widths };

  const cut = total - arrowLength;
  let i = lengths.findIndex((l) => l >= cut);
  if (i <= 0) i = 1;
  const t = (cut - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1);
  const base = lerp(pts[i - 1], pts[i], t);
  const baseSource = mixNumber(src[i - 1], src[i], t);
  const baseWidth = mixNumber(wid[i - 1], wid[i], t);
  const direction = scale(sub(tip, base), 1 / (length(sub(tip, base)) || 1));
  const step = add(base, scale(direction, arrowLength * ARROW_STEP));

  const keep = i;
  const outPoints = [...pts.slice(0, keep), base, step, tip];
  const outSource = [...src.slice(0, keep), baseSource, tipSource, tipSource];
  const outWidths = [...wid.slice(0, keep), baseWidth, lineWidth * ARROW_WIDTH, 0];
  return atStart
    ? { points: outPoints.reverse(), source: outSource.reverse(), widths: outWidths.reverse() }
    : { points: outPoints, source: outSource, widths: outWidths };
}

function smoothTable(colours, path, lengths, segments, closed) {
  const total = lengths[lengths.length - 1] || 1;
  const count = Math.min(
    SMOOTH_SAMPLES.max,
    Math.max(SMOOTH_SAMPLES.min, path.points.length * SMOOTH_SAMPLES.perPoint)
  );
  const table = [];
  let i = 1;
  for (let k = 0; k < count; k++) {
    const d = ((k + 0.5) / count) * total;
    while (i < lengths.length - 1 && lengths[i] < d) i++;
    const t = (d - lengths[i - 1]) / (lengths[i] - lengths[i - 1] || 1);
    const s = mixNumber(path.source[i - 1], path.source[i], Math.max(0, Math.min(1, t)));
    table.push(colourAt(colours, s, segments, closed));
  }
  return table;
}

export function lineShape(
  points,
  {
    colours = ['#ffffff'],
    colourSpread = 'smooth',
    widths = [0.1],
    style = 'solid',
    ends = 'none',
    curved = false,
    closed = false,
  } = {}
) {
  const isClosed = closed && points.length > 2;
  const path = linePath(points, { curved, closed: isClosed });
  if (path.points.length < 2) {
    const [x, y, z] = path.points[0];
    return {
      points: [
        [x, y, z],
        [x + 1e-4, y, z],
      ],
      widths: [0, 0],
      colour: null,
      dash: null,
      length: 0,
    };
  }
  const segments = path.segments;
  let shape = {
    points: path.points,
    source: path.source,
    widths: path.source.map((s) => Math.max(0, widthAt(widths, s, segments, isClosed))),
  };
  if (!isClosed && path.points.length > 1) {
    if (ends === 'end' || ends === 'both')
      shape = addArrow(shape.points, shape.source, shape.widths, false);
    if (ends === 'start' || ends === 'both')
      shape = addArrow(shape.points, shape.source, shape.widths, true);
  }

  const lengths = pathLengths(shape.points);
  const total = lengths[lengths.length - 1];

  let colour = null;
  if (colours.length > 1) {
    if (colourSpread === 'smooth') {
      colour = { type: 'line', table: smoothTable(colours, shape, lengths, segments, isClosed) };
    } else {
      const table = shape.source.map((s, i) => {
        const next = shape.source[i + 1] ?? s;
        const segment = Math.min(segments - 1, Math.floor((s + next) / 2));
        return bandColour(colours, Math.max(0, segment), segments, colourSpread);
      });
      colour = { type: 'segment', table };
    }
  }

  let dash = null;
  if (DASH_PERIOD[style] && total > 0) {
    const average = widths.reduce((a, b) => a + Number(b), 0) / widths.length;
    const period = Math.max(average, 1e-3) * DASH_PERIOD[style];
    dash = { count: Math.max(1, Math.round(total / period)), gap: DASH_GAP[style] };
  }

  return { points: shape.points, widths: shape.widths, colour, dash, length: total };
}

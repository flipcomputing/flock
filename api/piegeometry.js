import { normaliseColourInput } from '../blocks/colourvalidation.js';

export const PIE_COUNT_ROWS = '__count_rows__';
export const PIE_DEFAULT_COLOURS = '__default__';
export const PIE_PALETTE = ['#ef476f', '#118ab2', '#ffd166', '#06d6a0', '#9b5de5', '#f78c6b'];
export const PIE_EMPTY_COLOUR = '#9ca3af';
export const MAX_PIE_SLICES = 30;
export const PIE_RADIUS = 2;
export const PIE_THICKNESS = 0.6;

const FULL_CIRCLE_SEGMENTS = 64;

export function pieColumnDefaults(specs) {
  const names = specs.map((spec) => spec?.name).filter((name) => typeof name === 'string');
  const numeric = specs.find((spec) => ['number', 'money'].includes(spec?.type))?.name;
  const untyped = specs.slice(1).find((spec) => !spec?.type)?.name;
  return {
    LABELS: names[0],
    SIZES: numeric ?? untyped ?? PIE_COUNT_ROWS,
    COLOURS: PIE_DEFAULT_COLOURS,
  };
}

export function columnIndex(columns, name) {
  if (typeof name !== 'string' || name === '') return -1;
  const exact = columns.indexOf(name);
  if (exact !== -1) return exact;
  const lower = name.toLowerCase();
  return columns.findIndex((c) => String(c).toLowerCase() === lower);
}

export function sizeOf(value) {
  if (typeof value === 'number') return value;
  if (typeof value !== 'string' || value.trim() === '') return NaN;
  return Number(value);
}

export function paletteColours(count) {
  const colours = Array.from({ length: count }, (_, i) => PIE_PALETTE[i % PIE_PALETTE.length]);
  if (count > 1 && colours[count - 1] === colours[0]) {
    colours[count - 1] = PIE_PALETTE[count % PIE_PALETTE.length];
  }
  return colours;
}

export function pieSlices(table, { labels, sizes, colours = PIE_DEFAULT_COLOURS } = {}) {
  const columns = Array.isArray(table?.columns) ? table.columns.map(String) : [];
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  const labelAt = columnIndex(columns, labels);
  if (labelAt === -1) return [];
  const counting = sizes === PIE_COUNT_ROWS;
  const sizeAt = counting ? -1 : columnIndex(columns, sizes);
  if (!counting && sizeAt === -1) return [];
  const colourAt = colours === PIE_DEFAULT_COLOURS ? -1 : columnIndex(columns, colours);

  const byLabel = new Map();
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const raw = row[labelAt];
    const label = String(raw ?? '').trim();
    if (label === '') continue;
    const value = counting ? 1 : sizeOf(row[sizeAt]);
    if (!Number.isFinite(value) || value <= 0) continue;
    const slice = byLabel.get(label);
    if (slice) {
      slice.value += value;
    } else if (byLabel.size < MAX_PIE_SLICES) {
      const colour = colourAt === -1 ? null : normaliseColourInput(String(row[colourAt] ?? ''));
      const entry = { label, value, colour };
      if (typeof raw === 'boolean') entry.ticked = raw;
      byLabel.set(label, entry);
    }
  }

  const slices = [...byLabel.values()];
  const total = slices.reduce((sum, slice) => sum + slice.value, 0);
  const fallback = paletteColours(slices.length);
  let start = 0;
  return slices.map((slice, i) => {
    const fraction = slice.value / total;
    const end = i === slices.length - 1 ? 1 : start + fraction;
    const result = { ...slice, colour: slice.colour ?? fallback[i], fraction, start, end };
    start = end;
    return result;
  });
}

export function percentText(fraction) {
  const percent = Math.round(fraction * 100);
  return percent === 0 && fraction > 0 ? '<1%' : `${percent}%`;
}

const pointAt = (turn, radius) => {
  const angle = turn * Math.PI * 2;
  return [Math.sin(angle) * radius, Math.cos(angle) * radius];
};

export function pieGeometry(slices, { radius = PIE_RADIUS, thickness = PIE_THICKNESS } = {}) {
  const parts = slices.length ? slices : [{ start: 0, end: 1 }];
  const whole = parts.length === 1;
  const front = -thickness / 2;
  const back = thickness / 2;
  const positions = [];
  const normals = [];
  const indices = [];
  const sliceIndex = [];

  const vertex = (index, [x, y, z], [nx, ny, nz]) => {
    positions.push(x, y, z);
    normals.push(nx, ny, nz);
    sliceIndex.push(index);
    return sliceIndex.length - 1;
  };

  parts.forEach(({ start, end }, index) => {
    const steps = Math.max(2, Math.ceil(FULL_CIRCLE_SEGMENTS * (end - start)));
    const turns = Array.from({ length: steps + 1 }, (_, s) => start + ((end - start) * s) / steps);
    const rim = turns.map((turn) => pointAt(turn, radius));

    for (const [z, nz] of [
      [front, -1],
      [back, 1],
    ]) {
      const centre = vertex(index, [0, 0, z], [0, 0, nz]);
      const ring = rim.map(([x, y]) => vertex(index, [x, y, z], [0, 0, nz]));
      for (let s = 0; s < steps; s++) {
        if (nz < 0) indices.push(centre, ring[s + 1], ring[s]);
        else indices.push(centre, ring[s], ring[s + 1]);
      }
    }

    const wall = rim.map(([x, y]) => {
      const normal = [x / radius, y / radius, 0];
      return [vertex(index, [x, y, front], normal), vertex(index, [x, y, back], normal)];
    });
    for (let s = 0; s < steps; s++) {
      const [f0, b0] = wall[s];
      const [f1, b1] = wall[s + 1];
      indices.push(f0, f1, b1, f0, b1, b0);
    }

    if (whole) return;
    for (const [turn, side] of [
      [start, -1],
      [end, 1],
    ]) {
      const angle = turn * Math.PI * 2;
      const normal = [Math.cos(angle) * side, -Math.sin(angle) * side, 0];
      const [x, y] = pointAt(turn, radius);
      const cf = vertex(index, [0, 0, front], normal);
      const cb = vertex(index, [0, 0, back], normal);
      const pf = vertex(index, [x, y, front], normal);
      const pb = vertex(index, [x, y, back], normal);
      if (side < 0) indices.push(cf, pf, pb, cf, pb, cb);
      else indices.push(cf, pb, pf, cf, cb, pb);
    }
  });

  return { positions, normals, indices, sliceIndex };
}

export function labelAnchor(slice, { radius = PIE_RADIUS, width = 0, height = 0, gap = 0 } = {}) {
  const middle = (slice.start + slice.end) / 2;
  const [dx, dy] = pointAt(middle, 1);
  const reach = radius + gap + (Math.abs(dx) * width) / 2 + (Math.abs(dy) * height) / 2;
  return [dx * reach, dy * reach];
}

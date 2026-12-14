import { normaliseColourInput } from '../blocks/colourvalidation.js';
import { normaliseEmoji } from '../blocks/emoji.js';
import { materialFile } from './tables.js';
import {
  columnIndex,
  MAX_PIE_SLICES,
  paletteColours,
  PIE_COUNT_ROWS,
  PIE_DEFAULT_COLOURS,
  sizeOf,
} from './piegeometry.js';

export const PICTOGRAM_NONE = '__none__';
export const PICTOGRAM_SHAPES = ['cube', 'disc'];
export const PICTOGRAM_LAYOUTS = ['ROW', 'STACK'];
export const PICTOGRAM_SIZE = 1;
export const PICTOGRAM_EACH = 1;
export const MAX_ROW_ICONS = 50;
export const ICON_STEP = 1.2;
export const ROW_STEP = 1.3;
export const DISC_DEPTH = 0.25;
export const KEY_LIFT = 0.5;

const DECAL_LIFT = 0.01;
const CIRCLE_SEGMENTS = 48;
const WHOLE = 1e-6;
const NICE_STEPS = [1, 2, 2.5, 5];

export function pictogramColumnDefaults(specs) {
  const names = specs.map((spec) => spec?.name).filter((name) => typeof name === 'string');
  const numeric = specs.find((spec) => ['number', 'money'].includes(spec?.type))?.name;
  const untyped = specs.slice(1).find((spec) => !spec?.type)?.name;
  const emoji = specs.find((spec) => spec?.type === 'emoji')?.name;
  const colour = specs.find((spec) => spec?.type === 'color')?.name;
  const material = specs.find((spec) => spec?.type === 'material')?.name;
  return {
    LABELS: names[0],
    SIZES: numeric ?? untyped ?? PIE_COUNT_ROWS,
    EMOJI: emoji ?? PICTOGRAM_NONE,
    COLOURS: colour ?? (emoji ? PICTOGRAM_NONE : PIE_DEFAULT_COLOURS),
    MATERIAL: material ?? PICTOGRAM_NONE,
  };
}

const linked = (columns, name) =>
  name === PICTOGRAM_NONE || name === PIE_DEFAULT_COLOURS ? -1 : columnIndex(columns, name);

export function pictogramRows(
  table,
  {
    labels,
    sizes,
    emoji = PICTOGRAM_NONE,
    colours = PIE_DEFAULT_COLOURS,
    material = PICTOGRAM_NONE,
  } = {}
) {
  const columns = Array.isArray(table?.columns) ? table.columns.map(String) : [];
  const rows = Array.isArray(table?.rows) ? table.rows : [];
  const labelAt = columnIndex(columns, labels);
  if (labelAt === -1) return [];
  const counting = sizes === PIE_COUNT_ROWS;
  const sizeAt = counting ? -1 : columnIndex(columns, sizes);
  if (!counting && sizeAt === -1) return [];
  const emojiAt = linked(columns, emoji);
  const colourAt = linked(columns, colours);
  const materialAt = linked(columns, material);

  const byLabel = new Map();
  for (const row of rows) {
    if (!Array.isArray(row)) continue;
    const raw = row[labelAt];
    const label = String(raw ?? '').trim();
    if (label === '') continue;
    const value = counting ? 1 : sizeOf(row[sizeAt]);
    if (!Number.isFinite(value) || value <= 0) continue;
    const entry = byLabel.get(label);
    if (entry) {
      entry.value += value;
    } else if (byLabel.size < MAX_PIE_SLICES) {
      const cell = (at) => (at === -1 ? '' : String(row[at] ?? ''));
      const made = {
        label,
        value,
        emoji: emojiAt === -1 ? null : normaliseEmoji(cell(emojiAt)),
        colour: colourAt === -1 ? null : normaliseColourInput(cell(colourAt)),
        material: materialAt === -1 ? null : materialFile(cell(materialAt)),
      };
      if (typeof raw === 'boolean') made.ticked = raw;
      byLabel.set(label, made);
    }
  }

  const result = [...byLabel.values()];
  const palette = paletteColours(result.length);
  const usePalette = colours === PIE_DEFAULT_COLOURS || colourAt !== -1;
  return result.map((row, i) => ({
    ...row,
    colour: row.colour ?? (usePalette ? palette[i] : null),
  }));
}

function niceAtLeast(value) {
  let scale = 1;
  while (scale * 10 < value) scale *= 10;
  for (;;) {
    for (const step of NICE_STEPS) {
      if (step * scale >= value) return step * scale;
    }
    scale *= 10;
  }
}

export function iconValue(rows, each = PICTOGRAM_EACH) {
  const asked = Number(each);
  const value = Number.isFinite(asked) && asked > 0 ? asked : PICTOGRAM_EACH;
  const largest = Math.max(0, ...rows.map((row) => row.value));
  if (largest / value <= MAX_ROW_ICONS) return value;
  return niceAtLeast(largest / MAX_ROW_ICONS);
}

export function iconCounts(value, each) {
  const exact = value / each;
  const whole = Math.floor(exact + WHOLE);
  const part = exact - whole;
  return part > WHOLE ? [...Array(whole).fill(1), part] : Array(whole).fill(1);
}

export function pictogramLayout(
  rows,
  {
    each = PICTOGRAM_EACH,
    size = PICTOGRAM_SIZE,
    layout = 'ROW',
    numbers: scale = true,
    key = true,
  } = {}
) {
  const value = iconValue(rows, each);
  const count = rows.length;
  const stack = layout === 'STACK';
  const icons = [];
  const labels = [];
  const numbers = [];
  let levels = 0;
  rows.forEach((row, r) => {
    const across = stack ? r * size * ROW_STEP : 0;
    const up = stack ? 0 : (count - 1 - r) * size * ROW_STEP;
    const counts = iconCounts(row.value, value);
    levels = Math.max(levels, counts.length);
    counts.forEach((fraction, i) => {
      const along = i * size * ICON_STEP;
      icons.push({
        row: r,
        left: stack ? across : along,
        bottom: stack ? along : up,
        fraction,
        cut: stack ? 'y' : 'x',
      });
    });
    labels.push(
      stack
        ? { x: across + size / 2, y: 0, side: 'below', room: size * ROW_STEP * Math.SQRT1_2 }
        : { x: 0, y: up + size / 2, side: 'left', room: size * ROW_STEP }
    );
  });
  const top = stack
    ? levels * size * ICON_STEP - (ICON_STEP - 1) * size
    : (count - 1) * size * ROW_STEP + size;
  if (scale) {
    for (let i = 0; i < levels; i++) {
      const along = i * size * ICON_STEP + size / 2;
      const number = { room: size * ICON_STEP, value: (i + 1) * value };
      numbers.push(
        stack
          ? { ...number, x: 0, y: along, side: 'left' }
          : { ...number, x: along, y: top, side: 'above', fit: 'width' }
      );
    }
  }
  let keyLabel = null;
  if (key && value !== 1 && count) {
    const bottom = top + size * (!stack && scale && levels ? KEY_LIFT + ICON_STEP : KEY_LIFT);
    icons.push({ row: count, left: 0, bottom, fraction: 1, cut: 'x' });
    keyLabel = { x: size, y: bottom + size / 2, side: 'right', room: size * ROW_STEP, value };
  }
  const width = Math.max(size, ...icons.map((icon) => icon.left + iconWidth(icon, size)));
  const start = -width / 2;
  for (const icon of icons) icon.left += start;
  for (const label of [...labels, ...numbers, ...(keyLabel ? [keyLabel] : [])]) label.x += start;
  return { each: value, icons, labels, numbers, key: keyLabel, start, width };
}

const iconWidth = (icon, size) => (icon.cut === 'x' ? size * icon.fraction : size);
const iconHeight = (icon, size) => (icon.cut === 'y' ? size * icon.fraction : size);

export const iconDepth = (shape, size) => (shape === 'disc' ? size * DISC_DEPTH : size);

function builder() {
  const positions = [];
  const normals = [];
  const uvs = [];
  const indices = [];
  const rowIndex = [];
  const vertex = (row, [x, y, z], [nx, ny, nz], [u, v]) => {
    positions.push(x, y, z);
    normals.push(nx, ny, nz);
    uvs.push(u, v);
    rowIndex.push(row);
    return rowIndex.length - 1;
  };
  const triangle = (a, b, c, [nx, ny, nz]) => {
    const p = (i) => positions.slice(i * 3, i * 3 + 3);
    const [ax, ay, az] = p(a);
    const [bx, by, bz] = p(b);
    const [cx, cy, cz] = p(c);
    const [ux, uy, uz] = [bx - ax, by - ay, bz - az];
    const [vx, vy, vz] = [cx - ax, cy - ay, cz - az];
    const dot = (uy * vz - uz * vy) * nx + (uz * vx - ux * vz) * ny + (ux * vy - uy * vx) * nz;
    if (dot > 0) indices.push(a, c, b);
    else indices.push(a, b, c);
  };
  const quad = (row, corners, normal, cornerUvs) => {
    const [a, b, c, d] = corners.map((corner, i) => vertex(row, corner, normal, cornerUvs[i]));
    triangle(a, b, c, normal);
    triangle(a, c, d, normal);
  };
  return { positions, normals, uvs, indices, rowIndex, vertex, triangle, quad };
}

function iconBox(icon, size) {
  const x0 = icon.left;
  const y0 = icon.bottom;
  return { x0, y0, x1: x0 + iconWidth(icon, size), y1: y0 + iconHeight(icon, size) };
}

const faceUv = (icon, size) => (x, y) => [(x - icon.left) / size, (y - icon.bottom) / size];

function cubeBody(b, icon, size) {
  const { x0, y0, x1, y1 } = iconBox(icon, size);
  const z0 = -size / 2;
  const z1 = size / 2;
  const row = icon.row;
  const uv = faceUv(icon, size);
  for (const [z, nz] of [
    [z0, -1],
    [z1, 1],
  ]) {
    b.quad(
      row,
      [
        [x0, y0, z],
        [x1, y0, z],
        [x1, y1, z],
        [x0, y1, z],
      ],
      [0, 0, nz],
      [uv(x0, y0), uv(x1, y0), uv(x1, y1), uv(x0, y1)]
    );
  }
  for (const [y, ny] of [
    [y0, -1],
    [y1, 1],
  ]) {
    const u1 = (x1 - x0) / size;
    b.quad(
      row,
      [
        [x0, y, z0],
        [x1, y, z0],
        [x1, y, z1],
        [x0, y, z1],
      ],
      [0, ny, 0],
      [
        [0, 0],
        [u1, 0],
        [u1, 1],
        [0, 1],
      ]
    );
  }
  for (const [x, nx] of [
    [x0, -1],
    [x1, 1],
  ]) {
    const v1 = (y1 - y0) / size;
    b.quad(
      row,
      [
        [x, y0, z0],
        [x, y0, z1],
        [x, y1, z1],
        [x, y1, z0],
      ],
      [nx, 0, 0],
      [
        [0, 0],
        [1, 0],
        [1, v1],
        [0, v1],
      ]
    );
  }
}

function discOutline(icon, size) {
  const radius = size / 2;
  const cx = icon.left + radius;
  const cy = icon.bottom + radius;
  const { x1, y1 } = iconBox(icon, size);
  const points = [];
  for (let s = 0; s < CIRCLE_SEGMENTS; s++) {
    const angle = (s / CIRCLE_SEGMENTS) * Math.PI * 2;
    const x = cx + Math.cos(angle) * radius;
    const y = cy + Math.sin(angle) * radius;
    const clipped = x > x1 || y > y1;
    const point = { x: Math.min(x, x1), y: Math.min(y, y1), clipped };
    const last = points[points.length - 1];
    if (!last || Math.hypot(last.x - point.x, last.y - point.y) > 1e-9) points.push(point);
  }
  const first = points[0];
  const last = points[points.length - 1];
  if (points.length > 1 && Math.hypot(last.x - first.x, last.y - first.y) <= 1e-9) points.pop();
  return { points, cx, cy, radius };
}

function discBody(b, icon, size) {
  const { points, cx, cy, radius } = discOutline(icon, size);
  const row = icon.row;
  const half = iconDepth('disc', size) / 2;
  const uv = faceUv(icon, size);
  const middle = {
    x: points.reduce((sum, p) => sum + p.x, 0) / points.length,
    y: points.reduce((sum, p) => sum + p.y, 0) / points.length,
  };
  for (const [z, nz] of [
    [-half, -1],
    [half, 1],
  ]) {
    const normal = [0, 0, nz];
    const centre = b.vertex(row, [middle.x, middle.y, z], normal, uv(middle.x, middle.y));
    const ring = points.map((p) => b.vertex(row, [p.x, p.y, z], normal, uv(p.x, p.y)));
    ring.forEach((at, i) => b.triangle(centre, at, ring[(i + 1) % ring.length], normal));
  }
  points.forEach((p, i) => {
    const q = points[(i + 1) % points.length];
    const onRim = !p.clipped && !q.clipped;
    const length = Math.hypot(q.x - p.x, q.y - p.y);
    const flat = [(q.y - p.y) / length, -(q.x - p.x) / length, 0];
    const radial = (point) => [(point.x - cx) / radius, (point.y - cy) / radius, 0];
    const np = onRim ? radial(p) : flat;
    const nq = onRim ? radial(q) : flat;
    const u0 = i / points.length;
    const u1 = (i + 1) / points.length;
    const a = b.vertex(row, [p.x, p.y, -half], np, [u0, 0]);
    const c = b.vertex(row, [q.x, q.y, -half], nq, [u1, 0]);
    const d = b.vertex(row, [q.x, q.y, half], nq, [u1, 1]);
    const e = b.vertex(row, [p.x, p.y, half], np, [u0, 1]);
    b.triangle(a, c, d, flat);
    b.triangle(a, d, e, flat);
  });
}

function decal(b, icon, size, depth) {
  const { x0, y0, x1, y1 } = iconBox(icon, size);
  const uv = faceUv(icon, size);
  const uvs = [uv(x0, y0), uv(x1, y0), uv(x1, y1), uv(x0, y1)];
  const faces = [
    [-depth / 2 - size * DECAL_LIFT, -1],
    [depth / 2 + size * DECAL_LIFT, 1],
  ];
  for (const [z, nz] of faces) {
    b.quad(
      icon.row,
      [
        [x0, y0, z],
        [x1, y0, z],
        [x1, y1, z],
        [x0, y1, z],
      ],
      [0, 0, nz],
      uvs
    );
  }
}

export function pictogramGeometry(
  layout,
  { shape = 'cube', size = PICTOGRAM_SIZE, bodies = [], decals = [] } = {}
) {
  const b = builder();
  const groups = [];
  const depth = iconDepth(shape, size);
  const rowCount = layout.labels.length + (layout.key ? 1 : 0);
  const group = (row, part, add) => {
    const start = b.indices.length;
    for (const icon of layout.icons) if (icon.row === row) add(icon);
    const count = b.indices.length - start;
    if (count) groups.push({ row, part, start, count });
  };
  for (let row = 0; row < rowCount; row++) {
    if (bodies[row] || row >= layout.labels.length) {
      group(row, 'body', (icon) =>
        shape === 'disc' ? discBody(b, icon, size) : cubeBody(b, icon, size)
      );
    }
    if (decals[row]) {
      group(row, 'decal', (icon) => decal(b, icon, size, depth));
    }
  }
  return {
    positions: b.positions,
    normals: b.normals,
    uvs: b.uvs,
    indices: b.indices,
    rowIndex: b.rowIndex,
    groups,
  };
}

import {
  cellNumber,
  liveTable,
  materialFile,
  observeTableRenames,
  observeTables,
} from './tables.js';
import { PIE_PALETTE } from './piegeometry.js';
import { normaliseColourInput } from '../blocks/colourvalidation.js';
import {
  createLabel,
  disposeLabel,
  fitLabel,
  LABEL_GAP_SHARE,
  LABEL_HIDE_DISTANCE,
  labelPixels,
  paintLabel,
  sameContent,
  shortLabel,
  whenLabelFontReady,
  worldPerPixel,
} from './dataLabels.js';
import { teleportBodyToMesh } from './physics.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

export const MAX_COPIES = 500;
export const COPY_LAYOUTS = ['ROW', 'STACK', 'GRID', 'CIRCLE'];

export function copyCount(count) {
  const n = Math.floor(Number(count));
  return Number.isFinite(n) ? Math.min(Math.max(n, 0), MAX_COPIES) : 0;
}

// Offset of copy i along the template's own x, y and z axes; copy 0 is the template.
export function copyOffset(layout, i, count, spacing, { width, height, depth }, perRow = 3) {
  const n = copyCount(count);
  const step = Number.isFinite(Number(spacing)) ? Number(spacing) : 1.2;
  switch (layout) {
    case 'STACK':
      return [0, i * step * height, 0];
    case 'GRID': {
      const columns = Math.max(1, copyCount(perRow));
      return [(i % columns) * step * width, 0, Math.floor(i / columns) * step * depth];
    }
    case 'CIRCLE': {
      const radius = (n * step * width) / (2 * Math.PI);
      const angle = (2 * Math.PI * i) / n;
      return [radius * Math.sin(-angle) + 0, 0, radius * (1 - Math.cos(angle))];
    }
    default:
      return [i * step * width, 0, 0];
  }
}

export function copyOffsets(layout, count, spacing, dims, perRow = 3) {
  return Array.from({ length: copyCount(count) }, (_, i) =>
    copyOffset(layout, i, count, spacing, dims, perRow)
  );
}

export const TABLE_COPIES_TYPE = 'create_table_copies';
export const COPIES_TYPES = new Set(['create_copies', TABLE_COPIES_TYPE]);
export const NO_LINK = '__none__';
export const COPY_LINKS = [
  'width',
  'height',
  'depth',
  'size',
  'colour',
  'material',
  'alpha',
  'label',
  'note',
];
const AXIS_LINKS = { width: 'x', height: 'y', depth: 'z' };
const LONGEST = 3;
const SHORTEST = 0.01;
const BIGGEST = 2;
const LOWEST_NOTE = 48;
const HIGHEST_NOTE = 72;
const NOTE_BEATS = 0.5;
const FALLBACK_COLOUR = PIE_PALETTE[1];
const RESYNC_DELAY = 100;

export function copyColumnDefaults(specs) {
  const numeric = specs.find((spec) => ['number', 'money'].includes(spec?.type))?.name;
  const untyped = specs.slice(1).find((spec) => spec?.name && !spec.type)?.name;
  return {
    WIDTH: NO_LINK,
    HEIGHT: numeric ?? untyped ?? NO_LINK,
    DEPTH: NO_LINK,
    SIZE: NO_LINK,
    COLOR: NO_LINK,
    MATERIAL: NO_LINK,
    ALPHA: NO_LINK,
    LABEL: NO_LINK,
    NOTE: NO_LINK,
  };
}

export function copyLinks(links) {
  const clean = {};
  for (const key of COPY_LINKS) {
    const column = links?.[key];
    if (typeof column === 'string' && column !== '' && column !== NO_LINK) clean[key] = column;
  }
  return clean;
}

function columnIndex(columns, name) {
  const exact = columns.indexOf(name);
  if (exact !== -1) return exact;
  const lower = name.toLowerCase();
  return columns.findIndex((column) => String(column).toLowerCase() === lower);
}

const isBlank = (value) => value === '' || value === null || value === undefined;

function columnKind(spec, cells) {
  if (['number', 'money'].includes(spec?.type)) return 'number';
  if (spec?.type === 'color') return 'colour';
  if (spec?.type) return 'category';
  const filled = cells.filter((value) => !isBlank(value));
  if (filled.length && filled.every((value) => cellNumber(value) !== null)) return 'number';
  if (filled.length && filled.every((value) => normaliseColourInput(String(value)))) {
    return 'colour';
  }
  return 'category';
}

function hexChannels(hex) {
  return [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
}

function mixHex(from, to, t) {
  const a = hexChannels(from);
  const b = hexChannels(to);
  return `#${a
    .map((channel, i) =>
      Math.round(channel + (b[i] - channel) * t)
        .toString(16)
        .padStart(2, '0')
    )
    .join('')}`;
}

export function colourShade(base, t) {
  const colour = /^#[0-9a-f]{6}$/i.test(base ?? '') ? base.toLowerCase() : FALLBACK_COLOUR;
  const light = mixHex(colour, '#ffffff', 0.75);
  const dark = mixHex(colour, '#000000', 0.5);
  return t <= 0.5 ? mixHex(light, colour, t * 2) : mixHex(colour, dark, (t - 0.5) * 2);
}

function numberRange(values) {
  const numbers = values.filter((value) => value !== null);
  return numbers.length ? [Math.min(...numbers), Math.max(...numbers)] : null;
}

function colourValues(cells, spec, base) {
  const kind = columnKind(spec, cells);
  if (kind === 'colour') {
    return cells.map((value) => normaliseColourInput(String(value ?? '')) || undefined);
  }
  if (kind === 'number') {
    const numbers = cells.map(cellNumber);
    const range = numberRange(numbers);
    if (!range) return cells.map(() => undefined);
    const [low, high] = range;
    return numbers.map((value) =>
      value === null
        ? undefined
        : colourShade(base, high > low ? (value - low) / (high - low) : 0.5)
    );
  }
  const keys = spec?.type === 'category' ? [...spec.values] : [];
  for (const value of cells) {
    const key = String(value ?? '');
    if (key !== '' && !keys.includes(key)) keys.push(key);
  }
  return cells.map((value) => {
    const key = String(value ?? '');
    return key === '' ? undefined : PIE_PALETTE[keys.indexOf(key) % PIE_PALETTE.length];
  });
}

function labelContent(cell) {
  if (typeof cell === 'boolean') return { text: '', ticked: cell };
  const text = String(cell ?? '').trim();
  return text ? { text: shortLabel(text) } : null;
}

export function copyScale(scale) {
  const per = Number(scale);
  return scale !== null && scale !== undefined && scale !== '' && Number.isFinite(per) && per > 0
    ? per
    : null;
}

// One entry per row: the width, height, depth and size factors (from zero,
// size by volume; or, with units, so a value of units.per is one world unit
// long, or one cubic unit, for a template units.size across), the colour, material, alpha (a percentage, or from zero)
// label and note (lowest to highest value over two octaves); a missing
// entry keeps the template's own.
export function copyLinkValues(table, links, count, baseColour, units = null) {
  const columns = Array.isArray(table?.columns) ? table.columns.map(String) : [];
  const rows = (Array.isArray(table?.rows) ? table.rows : []).slice(0, Math.max(0, count));
  const values = rows.map(() => ({}));
  const cellsOf = (name) => {
    const at = name ? columnIndex(columns, name) : -1;
    return at === -1 ? null : { cells: rows.map((row) => row?.[at]), spec: table.specs?.[at] };
  };
  const fromZero = (key, factor) => {
    const column = cellsOf(links[key]);
    if (!column || columnKind(column.spec, column.cells) !== 'number') return;
    const numbers = column.cells.map(cellNumber);
    const highest = numberRange(numbers)?.[1] ?? 0;
    if (highest <= 0) return;
    numbers.forEach((value, i) => {
      if (value !== null) values[i][key] = factor(Math.max(value / highest, SHORTEST));
    });
  };
  const inUnits = (key, factor) => {
    const column = cellsOf(links[key]);
    if (!column || columnKind(column.spec, column.cells) !== 'number') return;
    column.cells.map(cellNumber).forEach((value, i) => {
      if (value !== null) values[i][key] = factor(Math.max(value / units.per, SHORTEST));
    });
  };
  if (units) {
    const { x, y, z } = units.size;
    for (const [key, axis] of Object.entries(AXIS_LINKS)) {
      const across = units.size[axis];
      if (across > 0) inUnits(key, (length) => length / across);
    }
    if (x * y * z > 0) inUnits('size', (amount) => Math.cbrt(amount / (x * y * z)));
  } else {
    for (const key of Object.keys(AXIS_LINKS)) fromZero(key, (share) => share * LONGEST);
    fromZero('size', (share) => Math.cbrt(share) * BIGGEST);
  }
  const colour = cellsOf(links.colour);
  if (colour) {
    colourValues(colour.cells, colour.spec, baseColour).forEach((value, i) => {
      if (value) values[i].colour = value;
    });
  }
  cellsOf(links.material)?.cells.forEach((cell, i) => {
    const file = isBlank(cell) ? null : materialFile(cell);
    if (file) values[i].material = file;
  });
  const alpha = cellsOf(links.alpha);
  if (alpha && columnKind(alpha.spec, alpha.cells) === 'number') {
    const numbers = alpha.cells.map(cellNumber);
    const percent = alpha.spec?.format === 'percent';
    const highest = numberRange(numbers)?.[1] ?? 0;
    numbers.forEach((value, i) => {
      if (value === null || (!percent && highest <= 0)) return;
      values[i].alpha = Math.min(1, Math.max(0, percent ? value / 100 : value / highest));
    });
  }
  cellsOf(links.label)?.cells.forEach((cell, i) => {
    const content = labelContent(cell);
    if (content) values[i].label = content;
  });
  const note = cellsOf(links.note);
  if (note && columnKind(note.spec, note.cells) === 'number') {
    const numbers = note.cells.map(cellNumber);
    const [low, high] = numberRange(numbers) ?? [0, 0];
    numbers.forEach((value, i) => {
      if (value === null) return;
      const share = high > low ? (value - low) / (high - low) : 0.5;
      values[i].note = Math.round(LOWEST_NOTE + share * (HIGHEST_NOTE - LOWEST_NOTE));
    });
  }
  return values;
}

const hexOf = (material) =>
  (material?.diffuseColor ?? material?.albedoColor)?.toHexString().toLowerCase();

// The template's materials in the order a colour list is given to its parts.
function meshMaterials(mesh) {
  const materials = [];
  const slots = flock.getColorSlots(mesh, { includeInstances: false });
  for (const { mesh: part, index } of slots) {
    if (hexOf(part.material) && materials[index] === undefined) materials[index] = part.material;
  }
  const own = materials.filter(Boolean);
  if (own.length) return own;
  const nodes = [...new Set([flock._lookTarget(mesh), ...(mesh.getDescendants?.() ?? [])])];
  return nodes.map((node) => node.material).filter(hexOf);
}

const meshColours = (mesh) => meshMaterials(mesh).map(hexOf);

// One alpha when every part shares it, otherwise one per colour.
function meshAlpha(mesh) {
  const alphas = meshMaterials(mesh).map((material) => material.alpha ?? 1);
  return alphas.every((alpha) => alpha === alphas[0]) ? (alphas[0] ?? 1) : alphas;
}

function paint(mesh, look, plain) {
  if (plain && typeof look === 'string') {
    flock.changeColorMesh(mesh, look);
    return;
  }
  flock.applyMaterialToHierarchy(mesh, look, { applyColor: true, lineColours: true });
}

function linkedColour(colour, own) {
  return colour ?? (own.length > 1 ? own : own[0]);
}

function withLook(colour, materialName, alpha) {
  if (!materialName && alpha === undefined) return colour;
  const perPart = Array.isArray(alpha);
  let colours = Array.isArray(colour) ? colour : [colour ?? '#ffffff'];
  if (perPart && colours.length < alpha.length) {
    colours = alpha.map((_, i) => colours[i % colours.length]);
  }
  const looks = colours.map((color, i) => ({
    color,
    ...(materialName ? { materialName } : {}),
    ...(alpha === undefined ? {} : { alpha: perPart ? alpha[i % alpha.length] : alpha }),
  }));
  return looks.length === 1 ? looks[0] : looks;
}

const isDescribed = (look) => [look].flat().some((each) => each && typeof each === 'object');

function keepBottom(mesh, change) {
  const bottom = flock.getEffectiveWorldBounds(mesh).min.y;
  change();
  mesh.computeWorldMatrix(true);
  mesh.position.y += bottom - flock.getEffectiveWorldBounds(mesh).min.y;
  mesh.computeWorldMatrix(true);
}

function unscaledSize(mesh) {
  const saved = mesh.metadata?.originalMin && mesh.metadata?.originalMax;
  const { min, max } = saved
    ? { min: mesh.metadata.originalMin, max: mesh.metadata.originalMax }
    : mesh.getTotalVertices() > 0
      ? {
          min: mesh.getBoundingInfo().boundingBox.minimum,
          max: mesh.getBoundingInfo().boundingBox.maximum,
        }
      : flock.getHierarchyLocalBounds(mesh);
  return max.subtract(min);
}

function resized(mesh) {
  flock.retileTextures?.(mesh);
  flock.updatePhysics?.(mesh);
}

const tableSyncs = new Set();

// Keeps a table collection's items in step with its table: one item per
// row, with linked columns applied again whenever the table changes.
function startTableSync({
  template,
  table,
  links,
  scale,
  blockKey,
  copiesId,
  addCopy,
  startTemplate,
}) {
  for (const other of tableSyncs) if (other.template === template) other.stop();
  const scales = (each) => ['size', ...Object.keys(AXIS_LINKS)].some((key) => each[key]);
  let scaled = scales(links);
  const paints = (each) => Boolean(each.colour || each.material || each.alpha);
  let coloured = paints(links);
  const lastColour = new WeakMap();
  const described = new WeakSet();
  const repaint = (mesh, look) => {
    const plain = !described.has(mesh);
    if (isDescribed(look)) described.add(mesh);
    else described.delete(mesh);
    flock._applyLinked(mesh, 'colour', (target) => paint(target, look, plain));
  };
  let own = null;
  let values = [];
  let extent = { x: 1, y: 1, z: 1 };
  let timer = null;
  let stopWatchers = () => {};
  const labels = new Map();
  let frontNumber = null;
  let labelWatchers = null;
  let labelPoint = null;
  const sizeLabels = () => {
    const scene = flock.scene;
    const camera = scene?.activeCamera;
    const engine = scene?.getEngine();
    if (!camera || !engine || !labels.size) return;
    const { Vector3 } = flock.BABYLON;
    labelPoint ??= new Vector3();
    const font = labelPixels();
    for (const [number, label] of labels) {
      const item = label.item;
      if (!item || item.isDisposed()) {
        disposeLabel(label);
        labels.delete(number);
        continue;
      }
      if (label.font !== font) paintLabel(label, font);
      if (!label.rise) {
        item.computeWorldMatrix(true);
        const { min, max } = flock.getEffectiveWorldBounds(item);
        const at = item.getAbsolutePosition();
        label.rise = new Vector3(
          (min.x + max.x) / 2 - at.x,
          max.y - at.y,
          (min.z + max.z) / 2 - at.z
        );
      }
      item.getAbsolutePosition().addToRef(label.rise, labelPoint);
      const view = worldPerPixel(camera, engine, labelPoint);
      const shown = Boolean(view) && view.depth <= LABEL_HIDE_DISTANCE && flock._isShown(item);
      label.plane.isVisible = shown;
      if (!shown) continue;
      labelPoint.y += (font * LABEL_GAP_SHARE + label.layout.bubbleHeight / 2) * view.unit;
      label.anchor.position.copyFrom(labelPoint);
      fitLabel(label, {
        unit: view.unit,
        front: number === frontNumber,
        camera,
        perspective: Boolean(view.depth),
      });
    }
  };
  const itemNumber = (mesh) => {
    for (let node = mesh; node; node = node.parent) {
      for (const [number, label] of labels) if (label.item === node) return number;
    }
    return null;
  };
  const watchLabels = () => {
    const scene = flock.scene;
    if (labelWatchers || !scene) return;
    const { PointerEventTypes } = flock.BABYLON;
    labelWatchers = {
      sizer: scene.onBeforeRenderObservable.add(sizeLabels),
      picker: scene.onPointerObservable.add((info) => {
        const pick = info.pickInfo?.hit
          ? info.pickInfo
          : scene.pick(scene.pointerX, scene.pointerY);
        const number = itemNumber(pick?.pickedMesh);
        if (number !== null) frontNumber = number;
      }, PointerEventTypes.POINTERTAP),
    };
    whenLabelFontReady(() => {
      for (const label of labels.values()) label.font = null;
    });
  };
  const dropLabel = (number) => {
    const label = labels.get(number);
    if (!label) return;
    disposeLabel(label);
    labels.delete(number);
  };
  const clearLabels = () => {
    for (const number of [...labels.keys()]) dropLabel(number);
    if (labelWatchers) {
      flock.scene?.onBeforeRenderObservable.remove(labelWatchers.sizer);
      flock.scene?.onPointerObservable.remove(labelWatchers.picker);
      labelWatchers = null;
    }
  };
  const labelItem = (mesh, number, content) => {
    let label = labels.get(number);
    if (label && !sameContent(label.content, content)) {
      dropLabel(number);
      label = null;
    }
    if (!content) return;
    if (!label) {
      label = createLabel(`${copiesId}_label${number}`, content, {
        metadata: { collectionLabel: true },
      });
      label.plane.isVisible = false;
      labels.set(number, label);
      watchLabels();
    }
    label.item = mesh;
    label.rise = null;
  };
  let notePicker = null;
  let stopNoteCursor = null;
  const noteOf = (mesh) => {
    const item = sync.itemOf(mesh);
    return item ? values[item.number - 1]?.note : undefined;
  };
  const stopNotes = () => {
    if (notePicker) flock.scene?.onPointerObservable.remove(notePicker);
    notePicker = null;
    stopNoteCursor?.();
    stopNoteCursor = null;
  };
  const watchNotes = () => {
    const scene = flock.scene;
    if (!links.note) stopNotes();
    if (!links.note || notePicker || !scene) return;
    notePicker = scene.onPointerObservable.add((info) => {
      const pick = info.pickInfo?.hit ? info.pickInfo : scene.pick(scene.pointerX, scene.pointerY);
      const note = noteOf(pick?.pickedMesh);
      if (note !== undefined) flock._playTapNote(note, NOTE_BEATS);
    }, flock.BABYLON.PointerEventTypes.POINTERTAP);
    stopNoteCursor = flock._showHoverCursor((mesh) => noteOf(mesh) !== undefined);
  };
  const sync = {
    template,
    table,
    blockKey,
    copiesId,
    names: new Map(),
    made: 0,
    stopped: false,
    count() {
      const live = liveTable(sync.table);
      return live ? copyCount(live.rows.length) : 0;
    },
    row(number) {
      return number <= sync.count() ? flock.getTableRow(sync.table, number) : '';
    },
    capture() {
      template.computeWorldMatrix(true);
      const scaleY = template.scaling.y || 1;
      const bottom = flock.getEffectiveWorldBounds(template).min.y;
      const colours = coloured ? meshColours(template) : [];
      const keepColours = own?.colours && colours[0] === own.applied;
      const keepScaling = own?.scaled?.equalsWithEpsilon(template.scaling, 1e-6);
      const scaling = keepScaling ? own.scaling : template.scaling.clone();
      const size = unscaledSize(template).multiplyInPlace(scaling);
      if (template.parent) {
        const parentScale = new flock.BABYLON.Vector3();
        template.parent.computeWorldMatrix(true).decompose(parentScale);
        size.multiplyInPlace(parentScale);
      }
      own = {
        scaling,
        scaled: keepScaling ? own.scaled : null,
        size: { x: Math.abs(size.x), y: Math.abs(size.y), z: Math.abs(size.z) },
        k: (bottom - template.getAbsolutePosition().y) / scaleY,
        colours: keepColours ? own.colours : colours,
        applied: keepColours ? own.applied : null,
        alpha: own && described.has(template) ? own.alpha : meshAlpha(template),
      };
    },
    compute() {
      const base = flock.getColorFromString(own.colours[0] ?? FALLBACK_COLOUR);
      const units = scale ? { per: scale, size: own.size } : null;
      values = copyLinkValues(liveTable(sync.table), links, sync.count(), base, units);
      extent = {};
      for (const [key, axis] of Object.entries(AXIS_LINKS)) {
        extent[axis] = Math.max(1, ...values.map((value) => (value[key] ?? 1) * (value.size ?? 1)));
      }
    },
    layoutDims({ width, height, depth }) {
      if (!own) return { width, height, depth };
      const ratio = (axis) =>
        template.scaling[axis] ? own.scaling[axis] / template.scaling[axis] : 1;
      return {
        width: width * ratio('x') * extent.x,
        height: height * ratio('y') * extent.y,
        depth: depth * ratio('z') * extent.z,
      };
    },
    lift(mesh) {
      return own ? own.k * (template.scaling.y - mesh.scaling.y) : 0;
    },
    applyTo(mesh, number) {
      if (!own || !mesh || mesh.isDisposed()) return;
      const value = values[number - 1] ?? {};
      const isTemplate = mesh === template;
      if (scaled) {
        const target = own.scaling.scale(value.size ?? 1);
        for (const [key, axis] of Object.entries(AXIS_LINKS)) target[axis] *= value[key] ?? 1;
        if (!mesh.scaling.equalsWithEpsilon(target, 1e-6)) {
          if (isTemplate) {
            keepBottom(mesh, () => mesh.scaling.copyFrom(target));
          } else {
            for (const axis of ['x', 'y', 'z']) flock._claimLinked(mesh, `size.${axis}`);
            mesh.scaling.copyFrom(target);
            mesh.computeWorldMatrix(true);
          }
          resized(mesh);
        }
        if (isTemplate) own.scaled = target;
      }
      if (coloured) {
        const alpha = value.alpha ?? (described.has(mesh) ? own.alpha : undefined);
        const look = withLook(linkedColour(value.colour, own.colours), value.material, alpha);
        const key = JSON.stringify(look ?? null);
        if (look && lastColour.get(mesh) !== key) {
          lastColour.set(mesh, key);
          repaint(mesh, look);
        }
        if (isTemplate) own.applied = meshColours(template)[0] ?? null;
      }
      labelItem(mesh, number, value.label);
    },
    itemOf(mesh) {
      for (let node = mesh; node; node = node.parent) {
        if (node === template) return sync.made > 0 ? { number: 1, name: template.name } : null;
        if (node.metadata?.copiesId !== copiesId) continue;
        for (const [number, name] of sync.names) if (node.name === name) return { number, name };
      }
      return null;
    },
    applyCopy(name, number) {
      sync.applyTo(flock.scene?.getMeshByName(name), number);
    },
    applyAll() {
      if (!own || template.isDisposed()) return;
      sync.compute();
      for (const number of [...labels.keys()]) if (number > sync.made) dropLabel(number);
      for (const [number, name] of sync.names) sync.applyCopy(name, number);
      if (sync.made > 0) sync.applyTo(template, 1);
      else sync.restore();
      for (const name of sync.names.values()) flock._snapLinked(name);
    },
    restore() {
      if (!own || template.isDisposed()) return;
      if (scaled && !template.scaling.equalsWithEpsilon(own.scaling, 1e-6)) {
        keepBottom(template, () => template.scaling.copyFrom(own.scaling));
        own.scaled = null;
        resized(template);
      }
      if (coloured && own.applied && own.colours.length) {
        const colour = own.colours.length > 1 ? own.colours : own.colours[0];
        repaint(template, withLook(colour, null, described.has(template) ? own.alpha : undefined));
        own.applied = null;
        lastColour.delete(template);
      }
    },
    resync() {
      timer = null;
      if (sync.stopped) return;
      if (template.isDisposed() || flock.abortController?.signal?.aborted) {
        sync.stop();
        return;
      }
      const count = sync.count();
      for (const [number, name] of [...sync.names]) {
        if (number <= count) continue;
        sync.names.delete(number);
        const mesh = flock.scene?.getMeshByName(name);
        if (mesh && !mesh.isDisposed()) flock.disposeMesh(mesh);
      }
      const before = sync.made;
      sync.made = count;
      sync.applyAll();
      if (before === 0 && count > 0) startTemplate();
      for (let number = Math.max(before, 1) + 1; number <= count; number++) addCopy(number - 1);
    },
    schedule() {
      if (!sync.stopped) timer ??= setTimeout(resyncUnturned, RESYNC_DELAY);
    },
    stop() {
      sync.stopped = true;
      clearTimeout(timer);
      timer = null;
      stopTables();
      stopRenames();
      stopWatchers();
      clearLabels();
      stopNotes();
      tableSyncs.delete(sync);
    },
    release() {
      sync.stop();
      sync.restore();
    },
    relink(next, nextScale) {
      links = next;
      scale = nextScale;
      scaled ||= scales(links);
      coloured ||= paints(links);
      watchNotes();
      sync.capture();
      sync.applyAll();
    },
  };
  const resyncUnturned = () => {
    const before = new Set(sync.names.values());
    const release = holdUnturned(turnGroups(blockKey, true));
    try {
      sync.resync();
    } finally {
      releaseWhenBuilt(
        release,
        [...sync.names.values()].filter((name) => !before.has(name))
      );
    }
  };
  const stopTables = observeTables((name) => {
    if (name === null || name === sync.table) sync.schedule();
  });
  const stopRenames = observeTableRenames((from, to) => {
    if (from === sync.table) sync.table = to;
  });
  const scene = flock.scene;
  const templateGone = template.onDisposeObservable.addOnce(() => sync.stop());
  const sceneGone = scene?.onDisposeObservable.addOnce(() => sync.stop());
  stopWatchers = () => {
    template.onDisposeObservable.remove(templateGone);
    scene?.onDisposeObservable.remove(sceneGone);
  };
  watchNotes();
  tableSyncs.add(sync);
  return sync;
}

// Collection id -> { sources, pending, disposed }, so a collection can be disposed as a whole. A block run
// repeatedly reuses its id, so every run under one id shares the record.
const collections = new Map();

function layoutCopies(template) {
  if (!template || template.isDisposed?.()) return [];
  return (flock.scene?.meshes ?? []).filter(
    (mesh) => mesh !== template && flock._layoutSource(mesh) === template
  );
}

function worldRotation(mesh, result) {
  mesh.computeWorldMatrix(true);
  mesh.getWorldMatrix().decompose(undefined, result);
  return result;
}

function setWorldRotation(mesh, rotation) {
  const { Quaternion } = flock.BABYLON;
  mesh.rotationQuaternion = mesh.parent
    ? Quaternion.Inverse(worldRotation(mesh.parent, new Quaternion())).multiply(rotation)
    : rotation;
  mesh.computeWorldMatrix(true);
}

function sameRotation(a, b) {
  return Math.abs(flock.BABYLON.Quaternion.Dot(a, b)) > 1 - 1e-10;
}

// Average of the template and the copies still in its layout.
function centreOf(template, copies) {
  const centre = template.getAbsolutePosition().clone();
  for (const copy of copies) {
    flock._snapLinked(copy);
    centre.addInPlace(copy.getAbsolutePosition());
  }
  return centre.scaleInPlace(1 / (copies.length + 1));
}

function liveTemplate(source) {
  return source?.template && !source.template.isDisposed() ? source.template : null;
}

function sourceOf(mesh) {
  const template = flock._layoutSource(mesh) ?? mesh;
  let found = null;
  for (const collection of collections.values()) {
    if (collection.disposed) continue;
    for (const source of collection.sources) if (source.template === template) found = source;
  }
  return found;
}

function latestSource(copiesId) {
  const collection = collections.get(copiesId);
  if (!collection || collection.disposed) return null;
  return [...collection.sources].reverse().find(liveTemplate) ?? null;
}

// Turns the whole layout, template included, about its centre so the
// layout's own rotation becomes `rotation`.
function turnSource(source, rotation) {
  const template = liveTemplate(source);
  if (!template) return;
  const { Quaternion } = flock.BABYLON;
  const delta = rotation.multiply(Quaternion.Inverse(source.frame.rotation)).normalize();
  const copies = layoutCopies(template);
  const centre = centreOf(template, copies);
  source.frame.rotation.copyFrom(rotation);
  if (sameRotation(delta, Quaternion.Identity())) return;
  setWorldRotation(template, delta.multiply(worldRotation(template, new Quaternion())));
  const arm = template.getAbsolutePosition().subtract(centre).applyRotationQuaternion(delta);
  template.setAbsolutePosition(centre.add(arm));
  template.computeWorldMatrix(true);
  teleportBodyToMesh(template);
  for (const copy of copies) flock._snapLinked(copy);
  fitTurner(source, centre);
}

// The runs of one collection block that share a template turn together.
function runsOf(template, blockKey) {
  const runs = [];
  for (const collection of collections.values()) {
    if (collection.disposed) continue;
    for (const source of collection.sources) {
      if (source.ready && source.template === template && source.blockKey === blockKey) {
        runs.push(source);
      }
    }
  }
  return runs;
}

function turnRuns(runs, rotation) {
  const driver = runs.at(-1);
  if (!liveTemplate(driver)) return;
  for (const run of runs) if (run !== driver) run.frame.rotation.copyFrom(rotation);
  turnSource(driver, rotation.clone());
  for (const run of runs) if (run.turner && !run.turner.isDisposed()) fitTurner(run);
}

// Template and collection block of every turnable collection that blockKey
// builds, or whose template blockKey builds.
function turnGroups(blockKey, own = false) {
  const groups = new Map();
  for (const collection of collections.values()) {
    if (collection.disposed) continue;
    for (const source of collection.sources) {
      const template = source.ready && liveTemplate(source);
      if (!template) continue;
      const mine = source.blockKey === blockKey;
      if (!mine && (own || template.metadata?.blockKey !== blockKey)) continue;
      groups.set(`${template.uniqueId}:${source.blockKey}`, { template, blockKey: source.blockKey });
    }
  }
  return groups;
}

const unturnedHolds = new Map();

const isHeld = (template, blockKey) => unturnedHolds.has(`${template.uniqueId}:${blockKey}`);

// Turns the groups back to their block's pose until the returned release is
// called, so edits read and write the template as its own block places it.
function holdUnturned(groups) {
  const { Quaternion } = flock.BABYLON;
  for (const [key, { template, blockKey }] of groups) {
    const depth = unturnedHolds.get(key) ?? 0;
    unturnedHolds.set(key, depth + 1);
    if (depth === 0) turnRuns(runsOf(template, blockKey), Quaternion.Identity());
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    for (const [key, { template, blockKey }] of groups) {
      const depth = (unturnedHolds.get(key) ?? 1) - 1;
      if (depth > 0) {
        unturnedHolds.set(key, depth);
        continue;
      }
      unturnedHolds.delete(key);
      if (template.isDisposed()) continue;
      const runs = runsOf(template, blockKey);
      if (runs.length) turnRuns(runs, runs.at(-1).turn);
    }
  };
}

function whileUnturned(groups, fn) {
  if (!groups.size) return fn();
  const release = holdUnturned(groups);
  try {
    return fn();
  } finally {
    release();
  }
}

// Releases once the named copies are built, so a turn is about their centre.
function releaseWhenBuilt(release, names) {
  const built = Promise.all(names.map(whenReady));
  const late = new Promise((resolve) => setTimeout(resolve, 5000));
  Promise.race([built, late]).finally(release);
}

// The turner stands at the layout's centre with the layout's rotation;
// turning it turns the layout.
const turnerSources = new WeakMap();

// The layout's bounds in its own frame, about its centre.
function layoutBox(source, centre = null) {
  const template = liveTemplate(source);
  if (!template) return null;
  const { Quaternion, Vector3 } = flock.BABYLON;
  const copies = layoutCopies(template);
  const middle = centre ?? centreOf(template, copies);
  const toLocal = Quaternion.Inverse(source.frame.rotation);
  const min = new Vector3(Infinity, Infinity, Infinity);
  const max = new Vector3(-Infinity, -Infinity, -Infinity);
  for (const mesh of [template, ...copies]) {
    const bounds = flock.getEffectiveWorldBounds(mesh);
    for (const x of [bounds.min.x, bounds.max.x]) {
      for (const y of [bounds.min.y, bounds.max.y]) {
        for (const z of [bounds.min.z, bounds.max.z]) {
          const local = new Vector3(x, y, z).subtractInPlace(middle).applyRotationQuaternion(toLocal);
          min.minimizeInPlace(local);
          max.maximizeInPlace(local);
        }
      }
    }
  }
  return Number.isFinite(min.x) ? { centre: middle, min, max, toLocal } : null;
}

// Distance along the ray to the box, or Infinity when it misses.
function rayToBox(origin, direction, min, max) {
  let near = 0;
  let far = Infinity;
  for (const axis of ['x', 'y', 'z']) {
    const d = direction[axis];
    if (Math.abs(d) < 1e-12) {
      if (origin[axis] < min[axis] || origin[axis] > max[axis]) return Infinity;
      continue;
    }
    const a = (min[axis] - origin[axis]) / d;
    const b = (max[axis] - origin[axis]) / d;
    near = Math.max(near, Math.min(a, b));
    far = Math.min(far, Math.max(a, b));
    if (near > far) return Infinity;
  }
  return near;
}

function fitTurner(source, centre = null) {
  const turner = source.turner;
  if (!turner || turner.isDisposed()) return;
  const box = layoutBox(source, centre);
  if (!box) return;
  turner.position.copyFrom(box.centre);
  if (turner.rotationQuaternion) turner.rotationQuaternion.copyFrom(source.frame.rotation);
  else turner.rotationQuaternion = source.frame.rotation.clone();
  turner.setBoundingInfo(new flock.BABYLON.BoundingInfo(box.min, box.max));
  turner.computeWorldMatrix(true);
}

function followTurner(source) {
  const turner = source.turner;
  if (!turner || turner.isDisposed() || !turner.rotationQuaternion) return;
  const template = liveTemplate(source);
  if (!template || isHeld(template, source.blockKey)) return;
  if (sameRotation(turner.rotationQuaternion, source.frame.rotation)) return;
  const turn = turner.rotationQuaternion.clone().normalize();
  const runs = runsOf(template, source.blockKey);
  for (const run of runs) run.turn = turn.clone();
  turnRuns(runs, turn);
}

function turnerOf(source) {
  const template = liveTemplate(source);
  if (!template) return null;
  if (source.turner && !source.turner.isDisposed()) {
    fitTurner(source);
    return source.turner;
  }
  const scene = flock.scene;
  const turner = new flock.BABYLON.Mesh(`${source.copiesId}__turn`, scene);
  turner.isPickable = false;
  turner.metadata = { blockKey: source.blockKey, collectionTurner: true };
  source.turner = turner;
  turnerSources.set(turner, source);
  const follow = scene.onAfterAnimationsObservable.add(() => followTurner(source));
  const dropTurner = () => {
    if (!turner.isDisposed()) turner.dispose();
  };
  const templateGone = template.onDisposeObservable.addOnce(dropTurner);
  turner.onDisposeObservable.addOnce(() => {
    scene.onAfterAnimationsObservable.remove(follow);
    template.onDisposeObservable.remove(templateGone);
    if (source.turner === turner) source.turner = null;
  });
  fitTurner(source);
  return turner;
}

function layoutParams({ layout, spacing, perRow }) {
  return { shape: COPY_LAYOUTS.includes(layout) ? layout : 'ROW', spacing, perRow };
}

function whenReady(name) {
  return new Promise((resolve) => flock.whenModelReady(name, () => resolve()));
}

export const flockCopies = {
  createCopies({
    sourceMeshName,
    copiesId,
    count = 1,
    table = null,
    links = null,
    scale = null,
    layout = 'ROW',
    spacing = 1.2,
    perRow = 3,
    blockKey = copiesId,
    rotation = null,
    callback = null,
    then = null,
  } = {}) {
    if (
      !flock._validObjectId(sourceMeshName, 'createCopies', 'sourceMeshName') ||
      !flock._validObjectId(copiesId, 'createCopies', 'copiesId')
    ) {
      return null;
    }
    if (table != null && typeof table !== 'string') {
      console.warn('createCopies: invalid table');
      return null;
    }
    if (callback != null && typeof callback !== 'function') {
      console.warn('createCopies: callback must be a function');
      callback = null;
    }
    if (then != null && typeof then !== 'function') {
      console.warn('createCopies: then must be a function');
      then = null;
    }
    const fromTable = table != null;
    let n = copyCount(count);
    const signal = flock.abortController?.signal;
    let collection = collections.get(copiesId);
    if (!collection || collection.disposed) {
      const scene = flock.scene;
      const record = { sources: [], pending: 0, disposed: false };
      collection = record;
      collections.set(copiesId, record);
      const gone = scene?.onDisposeObservable.addOnce(() => {
        if (collections.get(copiesId) === record) collections.delete(copiesId);
      });
      record.stopWatching = () => scene?.onDisposeObservable.remove(gone);
    }
    const turn = rotation
      ? flock.eulerDegreesToQuat(
          Number(rotation.x) || 0,
          Number(rotation.y) || 0,
          Number(rotation.z) || 0
        )
      : flock.BABYLON.Quaternion.Identity();
    const source = {
      sourceMeshName,
      copiesId,
      template: null,
      frame: { rotation: flock.BABYLON.Quaternion.Identity() },
      turn,
      ready: false,
      turner: null,
      blockKey,
      params: layoutParams({ layout, spacing, perRow }),
      names: new Map(),
      recount: () => false,
    };
    let markTurned;
    const turned = new Promise((resolve) => {
      markTurned = resolve;
    });
    collection.sources.push(source);
    collection.pending++;
    let sync = null;
    const stopped = () => signal?.aborted || collection.disposed || Boolean(sync?.stopped);
    const rowArgs = (number) => (sync ? [sync.row(number)] : []);
    const total = () => (sync ? sync.made : n);

    const makeCopy = (i) => {
      const number = i + 1;
      const name = flock.cloneMesh({
        sourceMeshName,
        cloneId: `${copiesId}_${number}`,
        blockKey,
        mode: 'linked',
        transform: (clone) => {
          if (stopped()) {
            flock.disposeMesh(clone);
            return false;
          }
          clone.metadata.copiesId = copiesId;
          flock._layoutLinked(clone, (dims) => {
            const { shape, spacing, perRow } = source.params;
            const offset = copyOffset(
              shape,
              i,
              total(),
              spacing,
              sync ? sync.layoutDims(dims) : dims,
              perRow
            );
            if (sync) offset[1] += sync.lift(clone);
            return offset;
          }, source.frame);
        },
        callback: async (copyName) => {
          sync?.applyCopy(copyName, number);
          flock._snapLinked(copyName);
          await turned;
          return callback?.(copyName, number, ...rowArgs(number));
        },
        then: then ? (copyName) => then(copyName, number, ...rowArgs(number)) : null,
      });
      if (!name || name.startsWith('error_')) return null;
      source.names.set(number, name);
      sync?.names.set(number, name);
      return name;
    };

    source.recount = (next) => {
      if (fromTable || stopped() || !source.template || source.template.isDisposed()) return false;
      const wanted = copyCount(next);
      for (const [number, name] of [...source.names]) {
        if (number <= wanted) continue;
        source.names.delete(number);
        const mesh = flock.scene?.getMeshByName(name);
        if (mesh && !mesh.isDisposed()) flock.disposeMesh(mesh);
      }
      const before = n;
      n = wanted;
      const added = [];
      for (let i = Math.max(before, 1); i < n; i++) added.push(makeCopy(i));
      for (const name of source.names.values()) flock._snapLinked(name);
      source.added = added.filter(Boolean);
      if (n > 0 && !templateStarted) startTemplate();
      return true;
    };

    let templateStarted = false;
    const startTemplate = async () => {
      if (stopped() || source.template?.isDisposed()) return;
      templateStarted = true;
      await callback?.(sourceMeshName, 1, ...rowArgs(1));
      if (stopped() || source.template?.isDisposed()) return;
      await then?.(sourceMeshName, 1, ...rowArgs(1));
    };

    const makeCopies = async (template) => {
      if (!template || template.isDisposed?.() || stopped()) return false;
      source.template = template;
      const turnedAlready = runsOf(template, blockKey).at(-1);
      if (turnedAlready) source.frame.rotation.copyFrom(turnedAlready.frame.rotation);
      template.onDisposeObservable.addOnce(() => {
        const at = collection.sources.indexOf(source);
        if (at !== -1) collection.sources.splice(at, 1);
      });
      await flock._whenHierarchySettled(template);
      if (stopped() || template.isDisposed()) return false;
      if (fromTable) {
        sync = startTableSync({
          template,
          table,
          links: copyLinks(links),
          scale: copyScale(scale),
          blockKey,
          copiesId,
          addCopy: makeCopy,
          startTemplate,
        });
        sync.made = sync.count();
        sync.capture();
        sync.applyAll();
      }
      if (total() === 0) return false;

      const copies = [];
      for (let i = 1; i < total(); i++) {
        const name = makeCopy(i);
        if (!name) break;
        copies.push(name);
      }

      await Promise.all(copies.map(whenReady));
      return true;
    };

    flock.whenModelReady(sourceMeshName, async (template) => {
      if (!flock.requireMesh(template, { api: 'createCopies', name: sourceMeshName })) {
        collection.pending--;
        return;
      }
      let made;
      try {
        made = await makeCopies(template);
        if (source.template && !stopped() && !template.isDisposed()) {
          source.ready = true;
          if (!isHeld(template, blockKey)) turnRuns(runsOf(template, blockKey), source.turn);
        }
      } finally {
        collection.pending--;
        markTurned();
      }
      if (!made || stopped() || template.isDisposed()) return;
      await startTemplate();
    });

    return copiesId;
  },
  // The collection's block is going: its template goes back to its own block's pose.
  _releaseCollection(blockKey) {
    const groups = turnGroups(blockKey, true);
    holdUnturned(groups);
    for (const sync of [...tableSyncs]) if (sync.blockKey === blockKey) sync.release();
    for (const key of groups.keys()) unturnedHolds.delete(key);
    for (const collection of collections.values()) {
      for (const source of [...collection.sources]) {
        if (source.blockKey !== blockKey || !source.ready) continue;
        if (source.turner && !source.turner.isDisposed()) source.turner.dispose();
        collection.sources.splice(collection.sources.indexOf(source), 1);
      }
    }
  },
  _collectionTemplate(copiesId) {
    const sources = collections.get(copiesId)?.sources;
    return sources?.[sources.length - 1]?.sourceMeshName;
  },
  _refreshCollection(blockKey) {
    whileUnturned(turnGroups(blockKey, true), () => {
      for (const sync of [...tableSyncs]) {
        if (sync.blockKey !== blockKey) continue;
        sync.capture();
        sync.applyAll();
      }
    });
  },
  _relinkCollection(blockKey, links, scale = null) {
    const syncs = [...tableSyncs].filter((sync) => sync.blockKey === blockKey);
    whileUnturned(turnGroups(blockKey, true), () => {
      for (const sync of syncs) sync.relink(copyLinks(links), copyScale(scale));
    });
    return syncs.length > 0;
  },
  _recountCollection(blockKey, count) {
    const found = [...collections.values()].filter((collection) =>
      collection.sources.some((source) => source.blockKey === blockKey)
    );
    if (!found.length || found.some((collection) => collection.pending > 0)) return false;
    const own = found
      .flatMap((collection) => collection.sources)
      .filter((source) => source.blockKey === blockKey);
    const release = holdUnturned(turnGroups(blockKey, true));
    try {
      return own.every((source) => source.recount(count));
    } finally {
      const added = own.flatMap((source) => source.added ?? []);
      for (const source of own) source.added = null;
      releaseWhenBuilt(release, added);
    }
  },
  _relayoutCollection(blockKey, params) {
    const found = [...collections].filter(([, collection]) =>
      collection.sources.some((source) => source.blockKey === blockKey)
    );
    if (!found.length || found.some(([, collection]) => collection.pending > 0)) return false;
    whileUnturned(turnGroups(blockKey, true), () => {
      for (const [copiesId, collection] of found) {
        for (const source of collection.sources) {
          if (source.blockKey === blockKey) source.params = layoutParams(params);
        }
        for (const mesh of [...(flock.scene?.meshes ?? [])]) {
          if (mesh.metadata?.copiesId !== copiesId || mesh.isDisposed()) continue;
          flock._snapLinked(mesh.name);
        }
      }
    });
    return true;
  },
  _collectionCentre(copiesId) {
    const template = liveTemplate(latestSource(copiesId));
    return template ? centreOf(template, layoutCopies(template)) : null;
  },
  _collectionTurner(copiesId) {
    const source = latestSource(copiesId);
    return source ? turnerOf(source) : null;
  },
  _turnerFor(mesh) {
    const source = mesh && sourceOf(mesh);
    return source ? turnerOf(source) : null;
  },
  // The turner of the nearest collection whose bounds the ray enters before maxDistance.
  _collectionAtRay(ray, maxDistance = Infinity) {
    let best = null;
    let bestDistance = maxDistance;
    for (const copiesId of collections.keys()) {
      const source = latestSource(copiesId);
      const box = source && layoutBox(source);
      if (!box) continue;
      const origin = ray.origin.subtract(box.centre).applyRotationQuaternion(box.toLocal);
      const direction = ray.direction.applyRotationQuaternion(box.toLocal);
      const distance = rayToBox(origin, direction, box.min, box.max);
      if (distance < bestDistance) {
        best = source;
        bestDistance = distance;
      }
    }
    return best ? turnerOf(best) : null;
  },
  // Runs fn with the collections that blockKey builds, or builds the template
  // of, turned back to their blocks' poses.
  _whileUnturned(blockKey, fn) {
    return whileUnturned(turnGroups(blockKey), fn);
  },
  _isCollectionTurner(mesh) {
    return Boolean(mesh && turnerSources.has(mesh));
  },
  _turnerTemplate(turner) {
    return liveTemplate(turnerSources.get(turner));
  },
  _applyCollectionTurn(turner) {
    const source = turnerSources.get(turner);
    if (source) followTurner(source);
  },
  // Turns every run of the block's collection about its centre.
  _turnCollectionTo(blockKey, rotation) {
    const turn = flock.eulerDegreesToQuat(
      Number(rotation?.x) || 0,
      Number(rotation?.y) || 0,
      Number(rotation?.z) || 0
    );
    for (const collection of collections.values()) {
      if (collection.disposed) continue;
      for (const source of collection.sources) {
        if (source.blockKey === blockKey) source.turn = turn.clone();
      }
    }
    for (const { template } of turnGroups(blockKey, true).values()) {
      if (!isHeld(template, blockKey)) turnRuns(runsOf(template, blockKey), turn);
    }
  },
  _collectionExists(copiesId) {
    const collection = collections.get(copiesId);
    if (!collection) return undefined;
    return !collection.disposed && collection.pending === 0;
  },
  _disposeCollection(copiesId) {
    const collection = collections.get(copiesId);
    if (!collection) return false;
    collections.delete(copiesId);
    collection.disposed = true;
    collection.stopWatching?.();
    for (const sync of [...tableSyncs]) if (sync.copiesId === copiesId) sync.stop();
    for (const mesh of [...(flock.scene?.meshes ?? [])]) {
      if (mesh.metadata?.copiesId === copiesId && !mesh.isDisposed()) flock.disposeMesh(mesh);
    }
    for (const { sourceMeshName, template, turner } of [...collection.sources]) {
      if (turner && !turner.isDisposed()) turner.dispose();
      if (!template) flock.dispose(sourceMeshName);
      else if (!template.isDisposed()) flock.disposeMesh(template);
    }
    return true;
  },
};

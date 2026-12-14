import { liveTable, observeTableRenames, observeTables } from './tables.js';
import { followTable } from './tableViews.js';
import { meshRect } from './boards.js';
import {
  labelAnchor,
  percentText,
  PIE_COUNT_ROWS,
  PIE_DEFAULT_COLOURS,
  PIE_EMPTY_COLOUR,
  PIE_RADIUS,
  PIE_THICKNESS,
  pieGeometry,
  pieSlices,
} from './piegeometry.js';
import {
  iconDepth,
  PICTOGRAM_EACH,
  PICTOGRAM_LAYOUTS,
  PICTOGRAM_NONE,
  PICTOGRAM_SHAPES,
  PICTOGRAM_SIZE,
  pictogramGeometry,
  pictogramLayout,
  pictogramRows,
} from './pictogramgeometry.js';
import { TEXTURE_TILE_SIZE } from '../config.js';
import {
  registerUITable,
  setUIControlHidden,
  unregisterUIControl,
} from '../accessibility/uiA11y.js';
import { translate } from '../main/translation.js';
import {
  createLabel,
  disposeLabel,
  fitLabel,
  LABEL_GAP_SHARE,
  LABEL_HIDE_DISTANCE,
  labelPixels,
  paintLabel,
  shortLabel,
  whenLabelFontReady,
  worldPerPixel,
} from './dataLabels.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

const REDRAW_INTERVAL = 100;

const charts = new Map();
const dirty = new Set();
let redrawTimer = null;
let stopObserving = null;

const size = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

function pieData(pie) {
  return liveTable(pie.table) ?? { columns: [], rows: [] };
}

function paintColours(pie, slices) {
  const override = pie.mesh.metadata?.pieColours;
  const colours = slices.length
    ? slices.map((slice, i) => (override ? override[i % override.length] : slice.colour))
    : [PIE_EMPTY_COLOUR];
  return colours.map((c) => flock.BABYLON.Color3.FromHexString(flock.getColorFromString(c)));
}

function vertexColours(pie, slices, sliceIndex) {
  const palette = paintColours(pie, slices);
  const data = new Float32Array(sliceIndex.length * 4);
  sliceIndex.forEach((slice, i) => {
    const c = palette[slice];
    data.set([c.r, c.g, c.b, 1], i * 4);
  });
  return data;
}

const isBoxed = (slice) => typeof slice.ticked === 'boolean';

function sliceContent(slice) {
  const percent = percentText(slice.fraction);
  return isBoxed(slice)
    ? { text: percent, ticked: slice.ticked }
    : { text: `${shortLabel(slice.label)} ${percent}` };
}

function sliceName(slice) {
  if (!isBoxed(slice)) return slice.label;
  return translate(slice.ticked ? 'table_checkbox_ticked' : 'table_checkbox_unticked');
}

function addLabel(pie, slice, index) {
  const label = createLabel(`${pie.mesh.name}_label${index}`, sliceContent(slice), {
    parent: pie.mesh,
    metadata: { pieLabel: true },
  });
  return Object.assign(label, { slice });
}

let worldScale = null;
let basePoint = null;

function sizeLabels(pie) {
  const scene = flock.scene;
  const camera = scene?.activeCamera;
  const engine = scene?.getEngine();
  if (!camera || !engine || !pie.labelParts.length) return;
  const view = worldPerPixel(camera, engine, pie.mesh.getAbsolutePosition());
  if (!view) return;
  worldScale ??= new flock.BABYLON.Vector3();
  pie.mesh.getWorldMatrix().decompose(worldScale);
  const across = (Math.abs(worldScale.x) + Math.abs(worldScale.y)) / 2 || 1;
  const font = labelPixels();
  const near = view.depth <= LABEL_HIDE_DISTANCE;
  for (const label of pie.labelParts) {
    const front = pie.frontLabel !== undefined && sliceName(label.slice) === pie.frontLabel;
    if (label.font !== font) paintLabel(label, font);
    label.plane.isVisible = near;
    label.base ??= label.anchor.position.clone();
    basePoint ??= new flock.BABYLON.Vector3();
    flock.BABYLON.Vector3.TransformCoordinatesToRef(
      label.base,
      pie.mesh.getWorldMatrix(),
      basePoint
    );
    const own = worldPerPixel(camera, engine, basePoint);
    const unit = (own ?? view).unit;
    const { bubbleWidth, bubbleHeight } = label.layout;
    const [x, y] = labelAnchor(label.slice, {
      radius: pie.radius,
      width: (bubbleWidth * unit) / across,
      height: (bubbleHeight * unit) / across,
      gap: (font * LABEL_GAP_SHARE * unit) / across,
    });
    label.base.set(x, y, -pie.thickness / 2);
    label.anchor.position.copyFrom(label.base);
    fitLabel(label, { unit, front, camera, perspective: Boolean(view.depth), scale: worldScale });
  }
}

function clearLabels(pie) {
  for (const label of pie.labelParts) disposeLabel(label);
  pie.labelParts = [];
}

function columnHeading(pie) {
  return pie.sizes === PIE_COUNT_ROWS ? translate('pie_count_heading') : pie.sizes;
}

function updateTwin(pie, slices) {
  registerUITable(
    pie.twinId,
    {
      caption: pie.table,
      columns: [pie.labelColumn, columnHeading(pie), translate('pie_percent_heading')],
      rows: slices.map((slice) => [
        sliceName(slice),
        String(slice.value),
        percentText(slice.fraction),
      ]),
      footer: slices.length ? '' : translate('board_no_table'),
    },
    () => meshRect(pie.mesh)
  );
}

function build(pie) {
  const { BABYLON } = flock;
  const slices = pieSlices(pieData(pie), {
    labels: pie.labelColumn,
    sizes: pie.sizes,
    colours: pie.colours,
  });
  const key = JSON.stringify([
    pie.table,
    slices.map((slice) => [slice.label, slice.value, slice.colour]),
    pie.radius,
    pie.thickness,
  ]);
  if (key === pie.builtKey) return;
  pie.builtKey = key;
  const geometry = pieGeometry(slices, { radius: pie.radius, thickness: pie.thickness });
  const vertexData = new BABYLON.VertexData();
  vertexData.positions = geometry.positions;
  vertexData.normals = geometry.normals;
  vertexData.indices = geometry.indices;
  vertexData.colors = vertexColours(pie, slices, geometry.sliceIndex);
  vertexData.applyToMesh(pie.mesh, true);
  pie.mesh.refreshBoundingInfo();
  pie.sliceIndex = geometry.sliceIndex;
  pie.slices = slices;

  clearLabels(pie);
  pie.labelParts = slices.map((slice, i) => addLabel(pie, slice, i));
  sizeLabels(pie);
  sizeLabels(pie);
  updateTwin(pie, slices);
}

function repaint(pie) {
  pie.mesh.setVerticesData(
    flock.BABYLON.VertexBuffer.ColorKind,
    vertexColours(pie, pie.slices, pie.sliceIndex),
    true
  );
}

function redrawDirty() {
  redrawTimer = null;
  for (const chart of dirty) {
    if (!charts.has(chart.mesh)) continue;
    followTable(chart);
    chart.rebuild();
  }
  dirty.clear();
}

function markDirty(chart) {
  dirty.add(chart);
  redrawTimer ??= setTimeout(redrawDirty, REDRAW_INTERVAL);
}

observeTableRenames((from, to) => {
  for (const chart of charts.values()) if (chart.table === from) chart.table = to;
});

function tableChanged(name) {
  for (const chart of charts.values()) {
    if (name === null || chart.table === name) markDirty(chart);
  }
}

function whenFontReady(chart) {
  whenLabelFontReady(() => {
    if (!charts.has(chart.mesh)) return;
    chart.builtKey = null;
    markDirty(chart);
  });
}

function disposeOwnMaterial(mesh) {
  const material = mesh.material;
  if (!material || material.isDisposed?.()) return;
  const stillUsed = flock.scene?.meshes.some(
    (other) => other !== mesh && !other.isDisposed() && other.material === material
  );
  if (!stillUsed) material.dispose();
}

function sliceAt(pie, pick) {
  if (pick?.pickedMesh !== pie.mesh || pick.faceId == null || pick.faceId < 0) return null;
  const vertex = pie.mesh.getIndices()?.[pick.faceId * 3];
  return vertex === undefined ? null : (pie.slices[pie.sliceIndex[vertex]] ?? null);
}

function watchSliceClicks(pie) {
  const { scene, BABYLON } = flock;
  pie.picker = scene.onPointerObservable.add((info) => {
    const pick = info.pickInfo?.hit ? info.pickInfo : scene.pick(scene.pointerX, scene.pointerY);
    const slice = sliceAt(pie, pick);
    if (slice) pie.frontLabel = sliceName(slice);
  }, BABYLON.PointerEventTypes.POINTERTAP);
}

function removeChart(chart) {
  charts.delete(chart.mesh);
  flock.scene?.onPointerObservable.remove(chart.picker);
  dirty.delete(chart);
  clearLabels(chart);
  disposeOwnMaterial(chart.mesh);
  chart.dispose?.();
  flock.scene?.onBeforeRenderObservable.remove(chart.sizer);
  unregisterUIControl(chart.twinId);
  chart.cleanup?.();
  if (charts.size === 0) {
    stopObserving?.();
    stopObserving = null;
  }
}

function pieColourList(input) {
  if (typeof input === 'string') return [input];
  if (Array.isArray(input)) {
    const list = input.flat(Infinity);
    return list.length && list.every((c) => typeof c === 'string') ? list : null;
  }
  return null;
}

const pictogramShape = (shape) => (PICTOGRAM_SHAPES.includes(shape) ? shape : 'cube');
const pictogramArrangement = (layout) => {
  const upper = String(layout ?? '').toUpperCase();
  return PICTOGRAM_LAYOUTS.includes(upper) ? upper : 'ROW';
};

const emptyRow = () => ({
  label: '',
  value: 1,
  emoji: null,
  colour: PIE_EMPTY_COLOUR,
  material: null,
});

function rowName(row) {
  if (typeof row.ticked !== 'boolean') return row.label;
  return translate(row.ticked ? 'table_checkbox_ticked' : 'table_checkbox_unticked');
}

function emojiMaterial(pic, emoji) {
  const kept = pic.emojiMaterials.get(emoji);
  if (kept) return kept;
  const material = flock.getOrCreateTextMaterial(
    {
      text: emoji,
      color: '#000000',
      background: '#ffffff',
      alpha: 0,
      scale: TEXTURE_TILE_SIZE,
      angle: 0,
      size: 0,
    },
    { cached: false }
  );
  material.diffuseTexture.hasAlpha = true;
  material.useAlphaFromDiffuseTexture = true;
  material.transparencyMode = flock.BABYLON.Material.MATERIAL_ALPHABLEND;
  material.needDepthPrePass = false;
  material.metadata.isManaged = false;
  pic.emojiMaterials.set(emoji, material);
  return material;
}

function pruneEmojiMaterials(pic, used) {
  for (const [emoji, material] of pic.emojiMaterials) {
    if (used.has(emoji)) continue;
    material.diffuseTexture?.dispose();
    material.dispose();
    pic.emojiMaterials.delete(emoji);
  }
}

function lookMaterial(pic, row, index) {
  const override = pic.override;
  let look;
  if (Array.isArray(override)) look = override[index % override.length];
  else if (override) look = override;
  else if (row.material) look = { color: row.colour ?? '#ffffff', materialName: row.material };
  else look = row.colour ?? '#ffffff';
  return flock.getOrCreateMaterial(look, 1);
}

const LABEL_TILT = Math.PI / 4;
const LABEL_ROOM_SHARE = 0.9;

const amountText = (value) => String(Number(value.toFixed(2)));

function addPictogramLabel(pic, name, text, place) {
  const label = createLabel(
    `${pic.mesh.name}_${name}`,
    { text },
    {
      parent: pic.mesh,
      metadata: { pictogramLabel: true },
    }
  );
  return Object.assign(label, { place });
}

function sizeRowLabels(pic) {
  const scene = flock.scene;
  const camera = scene?.activeCamera;
  const engine = scene?.getEngine();
  if (!camera || !engine || !pic.labelParts.length) return;
  const view = worldPerPixel(camera, engine, pic.mesh.getAbsolutePosition());
  if (!view) return;
  worldScale ??= new flock.BABYLON.Vector3();
  pic.mesh.getWorldMatrix().decompose(worldScale);
  const across = (Math.abs(worldScale.x) + Math.abs(worldScale.y)) / 2 || 1;
  const font = labelPixels();
  const near = view.depth <= LABEL_HIDE_DISTANCE;
  const front = -iconDepth(pic.shape, pic.size) / 2;
  basePoint ??= new flock.BABYLON.Vector3();
  let widest = 0;
  for (const label of pic.labelParts) {
    if (label.font !== font) paintLabel(label, font);
    if (label.place.fit === 'width') widest = Math.max(widest, label.layout.bubbleWidth);
  }
  for (const label of pic.labelParts) {
    label.plane.isVisible = near;
    const place = label.place;
    basePoint.set(place.x, place.y, front);
    flock.BABYLON.Vector3.TransformCoordinatesToRef(
      basePoint,
      pic.mesh.getWorldMatrix(),
      basePoint
    );
    const screenUnit = (worldPerPixel(camera, engine, basePoint) ?? view).unit;
    const extent = place.fit === 'width' ? widest : label.layout.bubbleHeight;
    const fits = (place.room * LABEL_ROOM_SHARE * across) / extent;
    const unit = Math.min(screenUnit, fits);
    const gap = (font * LABEL_GAP_SHARE * unit) / across;
    const tilted = place.side === 'below';
    label.plane.rotation.z = tilted ? LABEL_TILT : 0;
    if (tilted) {
      const width = (label.layout.bubbleWidth * unit) / across;
      const height = (label.layout.bubbleHeight * unit) / across;
      const reach = width / 2 - height / 2;
      label.anchor.position.set(
        place.x - reach * Math.cos(LABEL_TILT),
        place.y - gap - height / 2 - reach * Math.sin(LABEL_TILT),
        front
      );
    } else if (place.side === 'above') {
      const height = (label.layout.bubbleHeight * unit) / across;
      label.anchor.position.set(place.x, place.y + gap + height / 2, front);
    } else {
      const width = (label.layout.bubbleWidth * unit) / across;
      const side = place.side === 'right' ? 1 : -1;
      label.anchor.position.set(place.x + side * (gap + width / 2), place.y, front);
    }
    fitLabel(label, {
      unit,
      front: false,
      camera,
      perspective: Boolean(view.depth),
      scale: worldScale,
    });
  }
}

function updatePictogramTwin(pic, rows) {
  registerUITable(
    pic.twinId,
    {
      caption: pic.table,
      columns: [pic.labelColumn, columnHeading(pic)],
      rows: rows.map((row) => [rowName(row), amountText(row.value)]),
      footer: rows.length ? '' : translate('board_no_table'),
    },
    () => meshRect(pic.mesh)
  );
}

function boundsKey(mesh) {
  const { minimum, maximum } = mesh.getBoundingInfo().boundingBox;
  return [minimum, maximum].map((v) => [v.x, v.y, v.z].map((n) => n.toFixed(4)).join()).join();
}

function buildPictogram(pic) {
  const { BABYLON } = flock;
  const found = pictogramRows(pieData(pic), {
    labels: pic.labelColumn,
    sizes: pic.sizes,
    emoji: pic.emoji,
    colours: pic.colours,
    material: pic.material,
  });
  const rows = found.length ? found : [emptyRow()];
  const key = JSON.stringify([
    pic.table,
    rows.map((row) => [row.label, row.value, row.emoji, row.colour, row.material]),
    pic.shape,
    pic.arrangement,
    pic.each,
    pic.size,
    pic.numbers,
    pic.override,
  ]);
  if (key === pic.builtKey) return;
  pic.builtKey = key;

  const layout = pictogramLayout(rows, {
    each: pic.each,
    size: pic.size,
    layout: pic.arrangement,
    numbers: pic.numbers && found.length > 0,
    key: found.length > 0,
  });
  const bodies = rows.map(() => true);
  const decals = rows.map((row) => Boolean(row.emoji));
  const geometry = pictogramGeometry(layout, {
    shape: pic.shape,
    size: pic.size,
    bodies,
    decals,
  });
  const vertexData = new BABYLON.VertexData();
  vertexData.positions = geometry.positions;
  vertexData.normals = geometry.normals;
  vertexData.uvs = geometry.uvs;
  vertexData.indices = geometry.indices;
  vertexData.applyToMesh(pic.mesh, true);

  const used = new Set();
  pic.multi.subMaterials = geometry.groups.map((group) => {
    const row = rows[group.row];
    if (!row) return flock.getOrCreateMaterial('#ffffff', 1);
    if (group.part !== 'decal') return lookMaterial(pic, row, group.row);
    used.add(row.emoji);
    return emojiMaterial(pic, row.emoji);
  });
  pruneEmojiMaterials(pic, used);
  pic.mesh.releaseSubMeshes();
  const vertices = geometry.positions.length / 3;
  geometry.groups.forEach(
    (group, i) => new BABYLON.SubMesh(i, 0, vertices, group.start, group.count, pic.mesh)
  );
  pic.mesh.refreshBoundingInfo();
  pic.rows = found;
  pic.rowIndex = geometry.rowIndex;
  pic.layout = layout;

  clearLabels(pic);
  pic.labelParts = [
    ...found.map((row, i) =>
      addPictogramLabel(pic, `label${i}`, shortLabel(rowName(row)), layout.labels[i])
    ),
    ...layout.numbers.map((place, i) =>
      addPictogramLabel(pic, `number${i}`, amountText(place.value), place)
    ),
  ];
  if (layout.key) {
    pic.labelParts.push(
      addPictogramLabel(pic, 'key', `= ${amountText(layout.key.value)}`, layout.key)
    );
  }
  sizeRowLabels(pic);
  updatePictogramTwin(pic, found);

  const bounds = boundsKey(pic.mesh);
  if (pic.bounds !== undefined && pic.bounds !== bounds) flock.updatePhysics?.(pic.mesh);
  pic.bounds = bounds;
}

function applyPictogramLook(pic, colorInput) {
  const colours = pieColourList(colorInput);
  const described = typeof colorInput === 'object' && colorInput !== null;
  if (!colours && !described) return false;
  pic.override = colours ?? colorInput;
  pic.builtKey = null;
  buildPictogram(pic);
  return true;
}

function readPictogramOptions(pic, options) {
  if ('table' in options) pic.table = String(options.table ?? '');
  if ('labels' in options) pic.labelColumn = String(options.labels ?? '');
  if ('sizes' in options) pic.sizes = String(options.sizes ?? PIE_COUNT_ROWS);
  if ('emoji' in options) pic.emoji = String(options.emoji ?? PICTOGRAM_NONE);
  if ('colours' in options) pic.colours = String(options.colours ?? PIE_DEFAULT_COLOURS);
  if ('material' in options) pic.material = String(options.material ?? PICTOGRAM_NONE);
  if ('shape' in options) pic.shape = pictogramShape(options.shape);
  if ('layout' in options) pic.arrangement = pictogramArrangement(options.layout);
  if ('each' in options) pic.each = size(options.each, PICTOGRAM_EACH);
  if ('size' in options) pic.size = size(options.size, PICTOGRAM_SIZE);
  if ('numbers' in options) pic.numbers = options.numbers !== false;
}

export const flockCharts = {
  isPieChart(mesh) {
    return charts.get(mesh)?.kind === 'pie';
  },

  isPictogram(mesh) {
    return charts.get(mesh)?.kind === 'pictogram';
  },

  _applyPieColours(mesh, colorInput) {
    const chart = charts.get(mesh);
    if (chart?.kind === 'pictogram') return applyPictogramLook(chart, colorInput);
    const pie = chart;
    if (!pie) return false;
    const colours = pieColourList(colorInput);
    if (!colours) return false;
    mesh.metadata.pieColours = colours;
    const material = mesh.material;
    if (material?.diffuseColor) material.diffuseColor = flock.BABYLON.Color3.White();
    if (material?.albedoColor) material.albedoColor = flock.BABYLON.Color3.White();
    repaint(pie);
    return true;
  },

  setPieChartShape(mesh, options = {}) {
    const pie = charts.get(mesh);
    if (pie?.kind !== 'pie') return;
    if ('table' in options) pie.table = String(options.table ?? '');
    if ('labels' in options) pie.labelColumn = String(options.labels ?? '');
    if ('sizes' in options) pie.sizes = String(options.sizes ?? PIE_COUNT_ROWS);
    if ('colours' in options) pie.colours = String(options.colours ?? PIE_DEFAULT_COLOURS);
    if ('radius' in options) pie.radius = size(options.radius, PIE_RADIUS);
    if ('thickness' in options) pie.thickness = size(options.thickness, PIE_THICKNESS);
    followTable(pie);
    build(pie);
  },

  setPictogramShape(mesh, options = {}) {
    const pic = charts.get(mesh);
    if (pic?.kind !== 'pictogram') return;
    readPictogramOptions(pic, options);
    followTable(pic);
    buildPictogram(pic);
  },

  createPictogram(
    pictogramId,
    {
      table = '',
      labels = '',
      sizes = PIE_COUNT_ROWS,
      emoji = PICTOGRAM_NONE,
      colours = PIE_DEFAULT_COLOURS,
      material = PICTOGRAM_NONE,
      shape = 'cube',
      layout = 'ROW',
      numbers = true,
      each = PICTOGRAM_EACH,
      size: iconSize = PICTOGRAM_SIZE,
      position = [0, 0, 0],
      rotation = null,
      callback = null,
      hasDo = false,
    } = {}
  ) {
    if (!pictogramId || typeof pictogramId !== 'string' || pictogramId.length > 100) {
      console.warn('createPictogram: invalid id');
      return null;
    }
    const { BABYLON, scene } = flock;

    let blockKey;
    [pictogramId, blockKey] = flock._splitBlockKey(pictogramId);
    const groupName = pictogramId;
    pictogramId = flock._reserveName(pictogramId);

    if (flock.maxMeshesReached()) return null;
    flock._recycleOldestByKey(blockKey);

    const mesh = new BABYLON.Mesh(pictogramId, scene);
    mesh.metadata = { pictogram: true };
    const multi = new BABYLON.MultiMaterial(`${pictogramId}_materials`, scene);
    const pic = {
      kind: 'pictogram',
      mesh,
      multi,
      labelParts: [],
      rows: [],
      rowIndex: [],
      emojiMaterials: new Map(),
      override: null,
      twinId: `pictogram:${mesh.uniqueId}`,
      isShown: () => flock._isShown(mesh),
      setShown: (shown) => flock._setShown(mesh, shown),
    };
    readPictogramOptions(pic, {
      table,
      labels,
      sizes,
      emoji,
      colours,
      material,
      shape,
      layout,
      numbers,
      each,
      size: iconSize,
    });
    pic.rebuild = () => buildPictogram(pic);
    pic.dispose = () => pruneEmojiMaterials(pic, new Set());
    charts.set(mesh, pic);
    buildPictogram(pic);
    pic.sizer = scene.onBeforeRenderObservable.add(() => sizeRowLabels(pic));

    flock.initializeMesh(mesh, position, null, 'Pictogram', 1, false, { rotation });
    mesh.material = multi;

    mesh.metadata.blockKey = blockKey;
    mesh.metadata.sectionOwner = flock._currentSection;
    mesh.metadata.sharedMaterial = false;
    mesh.metadata.sharedGeometry = false;

    flock.deferBody(mesh, (target) =>
      flock.applyPhysics(target, new BABYLON.PhysicsShapeConvexHull(target, scene))
    );
    mesh.metadata.physicsShapeType = 'CONVEX_HULL';

    stopObserving ??= observeTables(tableChanged);
    const enabledObserver = mesh.onEnabledStateChangedObservable.add((enabled) =>
      setUIControlHidden(pic.twinId, !enabled)
    );
    pic.cleanup = () => mesh.onEnabledStateChangedObservable.remove(enabledObserver);
    mesh.onDisposeObservable.add(() => removeChart(pic));
    setUIControlHidden(pic.twinId, !mesh.isEnabled());
    whenFontReady(pic);

    flock._awaitDo(mesh, hasDo);
    followTable(pic);
    flock.announceMeshReady(mesh.name, groupName);
    flock._registerInstance(blockKey, mesh.name, mesh);

    if (callback) requestAnimationFrame(() => callback());
    return mesh.name;
  },

  createPieChart(
    pieId,
    {
      table = '',
      labels = '',
      sizes = PIE_COUNT_ROWS,
      colours = PIE_DEFAULT_COLOURS,
      radius = PIE_RADIUS,
      thickness = PIE_THICKNESS,
      position = [0, 0, 0],
      rotation = null,
      callback = null,
      hasDo = false,
    } = {}
  ) {
    if (!pieId || typeof pieId !== 'string' || pieId.length > 100) {
      console.warn('createPieChart: invalid id');
      return null;
    }
    const { BABYLON, scene } = flock;

    let blockKey;
    [pieId, blockKey] = flock._splitBlockKey(pieId);
    const groupName = pieId;
    pieId = flock._reserveName(pieId);

    if (flock.maxMeshesReached()) return null;
    flock._recycleOldestByKey(blockKey);

    const mesh = new BABYLON.Mesh(pieId, scene);
    mesh.metadata = { pieChart: true };
    const pie = {
      kind: 'pie',
      mesh,
      table: String(table ?? ''),
      labelColumn: String(labels ?? ''),
      sizes: String(sizes ?? PIE_COUNT_ROWS),
      colours: String(colours ?? PIE_DEFAULT_COLOURS),
      radius: size(radius, PIE_RADIUS),
      thickness: size(thickness, PIE_THICKNESS),
      labelParts: [],
      slices: [],
      sliceIndex: [],
      twinId: `pie:${mesh.uniqueId}`,
      isShown: () => flock._isShown(mesh),
      setShown: (shown) => flock._setShown(mesh, shown),
    };
    pie.rebuild = () => build(pie);
    charts.set(mesh, pie);
    build(pie);
    pie.sizer = scene.onBeforeRenderObservable.add(() => sizeLabels(pie));
    watchSliceClicks(pie);

    flock.initializeMesh(mesh, position, null, 'PieChart', 1, false, { rotation });

    const material = new BABYLON.StandardMaterial(`${pieId}_material`, scene);
    material.diffuseColor = BABYLON.Color3.White();
    material.specularColor = new BABYLON.Color3(0.15, 0.15, 0.15);
    mesh.material = material;

    mesh.metadata.blockKey = blockKey;
    mesh.metadata.sectionOwner = flock._currentSection;
    mesh.metadata.sharedMaterial = false;
    mesh.metadata.sharedGeometry = false;

    flock.deferBody(mesh, (target) =>
      flock.applyPhysics(target, new BABYLON.PhysicsShapeConvexHull(target, scene))
    );
    mesh.metadata.physicsShapeType = 'CONVEX_HULL';

    stopObserving ??= observeTables(tableChanged);
    const enabledObserver = mesh.onEnabledStateChangedObservable.add((enabled) =>
      setUIControlHidden(pie.twinId, !enabled)
    );
    pie.cleanup = () => mesh.onEnabledStateChangedObservable.remove(enabledObserver);
    mesh.onDisposeObservable.add(() => removeChart(pie));
    setUIControlHidden(pie.twinId, !mesh.isEnabled());
    whenFontReady(pie);

    flock._awaitDo(mesh, hasDo);
    followTable(pie);
    flock.announceMeshReady(mesh.name, groupName);
    flock._registerInstance(blockKey, mesh.name, mesh);

    if (callback) requestAnimationFrame(() => callback());
    return mesh.name;
  },
};

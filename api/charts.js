import { liveTable, observeTables } from './tables.js';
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
  registerUITable,
  setUIControlHidden,
  unregisterUIControl,
} from '../accessibility/uiA11y.js';
import { translate } from '../main/translation.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

const LABEL_FONT_FAMILY = 'Atkinson Hyperlegible Next';
const LABEL_PIXELS = 48;
const LABEL_SIZE = 0.2;
const LABEL_GAP = 0.3;
const REDRAW_INTERVAL = 100;

const pies = new Map();
const dirty = new Set();
let redrawTimer = null;
let stopObserving = null;

const size = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

const labelFont = () => `600 ${LABEL_PIXELS}px "${LABEL_FONT_FAMILY}", sans-serif`;

function pieData(pie) {
  return liveTable(pie.table) ?? pie.data;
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

function roundedRect(context, width, height) {
  const r = height / 2;
  context.beginPath();
  context.moveTo(r, 0);
  context.lineTo(width - r, 0);
  context.arc(width - r, r, r, -Math.PI / 2, Math.PI / 2);
  context.lineTo(r, height);
  context.arc(r, r, r, Math.PI / 2, (Math.PI * 3) / 2);
  context.closePath();
}

let measureContext = null;

function labelPixels(text) {
  measureContext ??= document.createElement('canvas').getContext('2d');
  measureContext.font = labelFont();
  const textWidth = measureContext.measureText(text).width;
  const height = Math.ceil(LABEL_PIXELS * 1.7);
  return { width: Math.ceil(textWidth + LABEL_PIXELS * 1.2), height };
}

function excludeFromEffects(plane) {
  try {
    flock.highlighter?.addExcludedMesh?.(plane);
  } catch {
    // Highlight layer may not exist yet.
  }
  try {
    flock.glowLayer?.addExcludedMesh?.(plane);
  } catch {
    // Glow layer is created lazily.
  }
}

function addLabel(pie, slice, index) {
  const { BABYLON, scene } = flock;
  const text = `${slice.label} ${percentText(slice.fraction)}`;
  const pixels = labelPixels(text);
  const texture = new BABYLON.DynamicTexture(`${pie.mesh.name}_label${index}`, pixels, scene, true);
  texture.hasAlpha = true;
  const context = texture.getContext();
  context.clearRect(0, 0, pixels.width, pixels.height);
  roundedRect(context, pixels.width, pixels.height);
  context.fillStyle = '#000000';
  context.fill();
  context.font = labelFont();
  context.fillStyle = '#ffffff';
  context.textAlign = 'center';
  context.textBaseline = 'middle';
  context.fillText(text, pixels.width / 2, pixels.height / 2);
  texture.update();

  const material = new BABYLON.StandardMaterial(`${pie.mesh.name}_label${index}`, scene);
  material.diffuseTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.emissiveColor = BABYLON.Color3.White();
  material.specularColor = BABYLON.Color3.Black();
  material.disableLighting = true;
  material.backFaceCulling = false;

  const height = (pie.radius * LABEL_SIZE * pixels.height) / LABEL_PIXELS;
  const width = (height * pixels.width) / pixels.height;
  const anchor = new BABYLON.TransformNode(`${pie.mesh.name}_labelAnchor${index}`, scene);
  anchor.parent = pie.mesh;
  const [x, y] = labelAnchor(slice, { radius: pie.radius, width, height, gap: LABEL_GAP });
  anchor.position.set(x, y, -pie.thickness / 2);

  const plane = BABYLON.MeshBuilder.CreatePlane(
    `${pie.mesh.name}_label${index}`,
    { width, height },
    scene
  );
  plane.parent = anchor;
  plane.material = material;
  plane.billboardMode = BABYLON.Mesh.BILLBOARDMODE_ALL;
  plane.isPickable = false;
  plane.checkCollisions = false;
  plane.receiveShadows = false;
  plane.metadata = { isTextPlane: true, pieLabel: true };
  excludeFromEffects(plane);
  return { anchor, plane, material, texture };
}

function clearLabels(pie) {
  for (const label of pie.labelParts) {
    if (!label.plane.isDisposed()) label.plane.dispose();
    if (!label.anchor.isDisposed()) label.anchor.dispose();
    label.material.dispose();
    label.texture.dispose();
  }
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
      rows: slices.map((slice) => [slice.label, String(slice.value), percentText(slice.fraction)]),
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
  for (const pie of dirty) if (pies.has(pie.mesh)) build(pie);
  dirty.clear();
}

function markDirty(pie) {
  dirty.add(pie);
  redrawTimer ??= setTimeout(redrawDirty, REDRAW_INTERVAL);
}

function tableChanged(name) {
  for (const pie of pies.values()) {
    if (name === null || pie.table === name) markDirty(pie);
  }
}

function whenFontReady(pie) {
  const fonts = globalThis.document?.fonts;
  if (!fonts?.load || fonts.check?.(labelFont())) return;
  fonts
    .load(labelFont())
    .then(() => {
      if (pies.has(pie.mesh)) markDirty(pie);
    })
    .catch(() => {});
}

function disposeOwnMaterial(mesh) {
  const material = mesh.material;
  if (!material || material.isDisposed?.()) return;
  const stillUsed = flock.scene?.meshes.some(
    (other) => other !== mesh && !other.isDisposed() && other.material === material
  );
  if (!stillUsed) material.dispose();
}

function removePie(pie) {
  pies.delete(pie.mesh);
  dirty.delete(pie);
  clearLabels(pie);
  disposeOwnMaterial(pie.mesh);
  unregisterUIControl(pie.twinId);
  pie.cleanup?.();
  if (pies.size === 0) {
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

export const flockCharts = {
  isPieChart(mesh) {
    return pies.has(mesh);
  },

  _applyPieColours(mesh, colorInput) {
    const pie = pies.get(mesh);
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
    const pie = pies.get(mesh);
    if (!pie) return;
    if ('table' in options) pie.table = String(options.table ?? '');
    if ('data' in options) pie.data = options.data ?? null;
    if ('labels' in options) pie.labelColumn = String(options.labels ?? '');
    if ('sizes' in options) pie.sizes = String(options.sizes ?? PIE_COUNT_ROWS);
    if ('colours' in options) pie.colours = String(options.colours ?? PIE_DEFAULT_COLOURS);
    if ('radius' in options) pie.radius = size(options.radius, PIE_RADIUS);
    if ('thickness' in options) pie.thickness = size(options.thickness, PIE_THICKNESS);
    build(pie);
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
      data = null,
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
      mesh,
      table: String(table ?? ''),
      data,
      labelColumn: String(labels ?? ''),
      sizes: String(sizes ?? PIE_COUNT_ROWS),
      colours: String(colours ?? PIE_DEFAULT_COLOURS),
      radius: size(radius, PIE_RADIUS),
      thickness: size(thickness, PIE_THICKNESS),
      labelParts: [],
      slices: [],
      sliceIndex: [],
      twinId: `pie:${mesh.uniqueId}`,
    };
    pies.set(mesh, pie);
    build(pie);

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
    mesh.onDisposeObservable.add(() => removePie(pie));
    setUIControlHidden(pie.twinId, !mesh.isEnabled());
    whenFontReady(pie);

    flock._awaitDo(mesh, hasDo);
    flock.announceMeshReady(mesh.name, groupName);
    flock._registerInstance(blockKey, mesh.name, mesh);

    if (callback) requestAnimationFrame(() => callback());
    return mesh.name;
  },
};

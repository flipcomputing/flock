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
  registerUITable,
  setUIControlHidden,
  unregisterUIControl,
} from '../accessibility/uiA11y.js';
import { translate } from '../main/translation.js';
import { drawCheckbox } from '../ui/checkboxMarks.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

const LABEL_FONT_FAMILY = 'Atkinson Hyperlegible Next';
const LABEL_SCREEN_PIXELS = 18;
const LABEL_GAP_SHARE = 0.7;
const LABEL_HIDE_DISTANCE = 40;
const LABEL_FRONT_SHARE = 0.02;
const BUBBLE_FILL = 'rgba(255, 255, 255, 0.95)';
const BUBBLE_TEXT = '#333333';
const BUBBLE_HEIGHT_SHARE = 1.7;
const BUBBLE_MARGIN_SHARE = 0.6;
const REDRAW_INTERVAL = 100;

const pies = new Map();
const dirty = new Set();
let redrawTimer = null;
let stopObserving = null;

const size = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

const labelFont = (font = LABEL_SCREEN_PIXELS) =>
  `400 ${font}px "${LABEL_FONT_FAMILY}", sans-serif`;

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

function roundedRect(context, x, y, width, height, r) {
  context.beginPath();
  context.moveTo(x + r, y);
  context.arcTo(x + width, y, x + width, y + height, r);
  context.arcTo(x + width, y + height, x, y + height, r);
  context.arcTo(x, y + height, x, y, r);
  context.arcTo(x, y, x + width, y, r);
  context.closePath();
}

let measureContext = null;

const LABEL_BOX_SHARE = 1.15;

const isBoxed = (slice) => typeof slice.ticked === 'boolean';

function sliceName(slice) {
  if (!isBoxed(slice)) return slice.label;
  return translate(slice.ticked ? 'table_checkbox_ticked' : 'table_checkbox_unticked');
}

function bubbleLayout(slice, font) {
  const boxed = isBoxed(slice);
  const percent = percentText(slice.fraction);
  const text = boxed ? percent : `${slice.label} ${percent}`;
  const box = boxed ? font * LABEL_BOX_SHARE : 0;
  measureContext ??= document.createElement('canvas').getContext('2d');
  measureContext.font = labelFont(font);
  const textWidth = measureContext.measureText(text).width;
  const margin = font * BUBBLE_MARGIN_SHARE;
  const bubbleWidth = Math.ceil(textWidth + box + margin * 2);
  const bubbleHeight = Math.round(font * BUBBLE_HEIGHT_SHARE);
  return {
    text,
    box,
    margin,
    bubbleWidth,
    bubbleHeight,
    width: bubbleWidth,
    height: bubbleHeight,
  };
}

function paintLabel(label, font) {
  const { slice, texture } = label;
  const layout = bubbleLayout(slice, font);
  const size = texture.getSize();
  if (size.width !== layout.width || size.height !== layout.height) {
    texture.scaleTo(layout.width, layout.height);
  }
  const { text, box, margin, bubbleWidth, bubbleHeight } = layout;
  const context = texture.getContext();
  context.clearRect(0, 0, layout.width, layout.height);
  roundedRect(context, 0, 0, bubbleWidth, bubbleHeight, bubbleHeight / 2);
  context.fillStyle = BUBBLE_FILL;
  context.fill();
  const middle = bubbleHeight / 2;
  context.fillStyle = BUBBLE_TEXT;
  if (box) drawCheckbox(context, slice.ticked, margin, middle, font);
  context.font = labelFont(font);
  context.textBaseline = 'middle';
  context.textAlign = 'left';
  context.fillText(text, margin + box, middle);
  texture.update();
  label.font = font;
  label.layout = layout;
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
  const texture = new BABYLON.DynamicTexture(
    `${pie.mesh.name}_label${index}`,
    { width: 1, height: 1 },
    scene,
    false,
    BABYLON.Texture.BILINEAR_SAMPLINGMODE
  );
  texture.hasAlpha = true;
  const label = { slice, texture };
  paintLabel(label, LABEL_SCREEN_PIXELS * (flock.displayScale ?? 1));

  const material = new BABYLON.StandardMaterial(`${pie.mesh.name}_label${index}`, scene);
  material.diffuseTexture = texture;
  material.useAlphaFromDiffuseTexture = true;
  material.emissiveColor = BABYLON.Color3.White();
  material.specularColor = BABYLON.Color3.Black();
  material.disableLighting = true;
  material.backFaceCulling = false;

  const anchor = new BABYLON.TransformNode(`${pie.mesh.name}_labelAnchor${index}`, scene);
  anchor.parent = pie.mesh;

  const plane = BABYLON.MeshBuilder.CreatePlane(
    `${pie.mesh.name}_label${index}`,
    { width: 1, height: 1 },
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
  return Object.assign(label, { anchor, plane, material });
}

let viewPoint = null;
let worldScale = null;
let basePoint = null;

function worldPerPixel(camera, engine, point) {
  const { Camera, Vector3 } = flock.BABYLON;
  const viewport = camera.viewport;
  if (camera.mode === Camera.ORTHOGRAPHIC_CAMERA) {
    const pixels = engine.getRenderHeight() * viewport.height;
    if (!pixels) return null;
    const half = engine.getRenderHeight() / 2;
    const top = camera.orthoTop ?? half;
    const bottom = camera.orthoBottom ?? -half;
    return { unit: Math.abs(top - bottom) / pixels, depth: 0 };
  }
  const horizontal = camera.fovMode === Camera.FOVMODE_HORIZONTAL_FIXED;
  const pixels = horizontal
    ? engine.getRenderWidth() * viewport.width
    : engine.getRenderHeight() * viewport.height;
  if (!pixels) return null;
  viewPoint ??= new Vector3();
  Vector3.TransformCoordinatesToRef(point, camera.getViewMatrix(), viewPoint);
  if (!(viewPoint.z > 0)) return null;
  return { unit: (2 * viewPoint.z * Math.tan(camera.fov / 2)) / pixels, depth: viewPoint.z };
}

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
  const font = LABEL_SCREEN_PIXELS * (flock.displayScale ?? 1);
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
    const { width, height, bubbleWidth, bubbleHeight } = label.layout;
    const [x, y] = labelAnchor(label.slice, {
      radius: pie.radius,
      width: (bubbleWidth * unit) / across,
      height: (bubbleHeight * unit) / across,
      gap: (font * LABEL_GAP_SHARE * unit) / across,
    });
    label.base.set(x, y, -pie.thickness / 2);
    label.anchor.position.copyFrom(label.base);
    let size = unit;
    if (front) {
      label.anchor.computeWorldMatrix(true);
      const at = label.anchor.getAbsolutePosition();
      const toCamera = camera.globalPosition.subtract(at).scaleInPlace(LABEL_FRONT_SHARE);
      label.anchor.setAbsolutePosition(at.add(toCamera));
      if (view.depth) size = unit * (1 - LABEL_FRONT_SHARE);
    }
    label.plane.scaling.set(
      (width * size) / (worldScale.x || 1),
      (height * size) / (worldScale.y || 1),
      (height * size) / (worldScale.z || 1)
    );
  }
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
  for (const pie of dirty) {
    if (!pies.has(pie.mesh)) continue;
    followTable(pie);
    build(pie);
  }
  dirty.clear();
}

function markDirty(pie) {
  dirty.add(pie);
  redrawTimer ??= setTimeout(redrawDirty, REDRAW_INTERVAL);
}

observeTableRenames((from, to) => {
  for (const pie of pies.values()) if (pie.table === from) pie.table = to;
});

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
      if (!pies.has(pie.mesh)) return;
      pie.builtKey = null;
      markDirty(pie);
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

function removePie(pie) {
  pies.delete(pie.mesh);
  flock.scene?.onPointerObservable.remove(pie.picker);
  dirty.delete(pie);
  clearLabels(pie);
  disposeOwnMaterial(pie.mesh);
  flock.scene?.onBeforeRenderObservable.remove(pie.sizer);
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
    if ('labels' in options) pie.labelColumn = String(options.labels ?? '');
    if ('sizes' in options) pie.sizes = String(options.sizes ?? PIE_COUNT_ROWS);
    if ('colours' in options) pie.colours = String(options.colours ?? PIE_DEFAULT_COLOURS);
    if ('radius' in options) pie.radius = size(options.radius, PIE_RADIUS);
    if ('thickness' in options) pie.thickness = size(options.thickness, PIE_THICKNESS);
    followTable(pie);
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
    pies.set(mesh, pie);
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
    mesh.onDisposeObservable.add(() => removePie(pie));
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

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

const pies = new Map();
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
  whenLabelFontReady(() => {
    if (!pies.has(pie.mesh)) return;
    pie.builtKey = null;
    markDirty(pie);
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

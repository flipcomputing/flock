import { liveTable, observeTables } from './tables.js';
import { cellText } from '../ui/tableCellText.js';
import { boardFont, boardLayout, drawBoard } from '../ui/boardRender.js';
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

export const BOARD_DEPTH = 0.1;
const PIXELS_PER_UNIT = 256;
const MAX_TEXTURE_SIZE = 2048;
const MIN_TEXTURE_SIZE = 64;
export const MAX_BOARD_ROWS = 30;
const REDRAW_INTERVAL = 100;
const DEFAULT_BACKGROUND = '#1f2937';

const boards = new Set();
const dirty = new Set();
let redrawTimer = null;
let stopObserving = null;

const size = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

function textureSize(width, height) {
  const scale = Math.min(PIXELS_PER_UNIT, MAX_TEXTURE_SIZE / Math.max(width, height));
  return {
    width: Math.max(MIN_TEXTURE_SIZE, Math.round(width * scale)),
    height: Math.max(MIN_TEXTURE_SIZE, Math.round(height * scale)),
  };
}

function boardData(board) {
  const table = liveTable(board.table);
  const columns = table ? [...table.columns] : [];
  const specs = table ? table.specs : [];
  const rows = table ? table.rows : [];
  const hidden = Math.max(0, rows.length - board.rows);
  return {
    caption: board.table,
    columns,
    specs,
    rows,
    moreText:
      hidden === 0
        ? ''
        : hidden === 1
          ? translate('board_more_rows_one')
          : translate('board_more_rows').replace('%1', String(hidden)),
    emptyText: translate(table ? 'board_no_columns' : 'board_no_table'),
  };
}

function screenRect(mesh) {
  const scene = flock?.scene;
  const camera = scene?.activeCamera;
  const engine = scene?.getEngine();
  const canvas = engine?.getRenderingCanvas();
  if (!camera || !canvas || mesh.isDisposed()) return null;
  const width = engine.getRenderWidth();
  const height = engine.getRenderHeight();
  const viewport = camera.viewport.toGlobal(width, height);
  const transform = scene.getTransformMatrix();
  mesh.computeWorldMatrix(true);
  const { BABYLON } = flock;
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  for (const corner of mesh.getBoundingInfo().boundingBox.vectorsWorld) {
    const point = BABYLON.Vector3.Project(
      corner,
      BABYLON.Matrix.IdentityReadOnly,
      transform,
      viewport
    );
    if (point.z < 0 || point.z > 1) return null;
    left = Math.min(left, point.x);
    right = Math.max(right, point.x);
    top = Math.min(top, point.y);
    bottom = Math.max(bottom, point.y);
  }
  const box = canvas.getBoundingClientRect();
  const sx = box.width / width;
  const sy = box.height / height;
  const clampX = (x) => Math.min(Math.max(x, 0), width);
  const clampY = (y) => Math.min(Math.max(y, 0), height);
  left = clampX(left);
  right = clampX(right);
  top = clampY(top);
  bottom = clampY(bottom);
  if (right - left < 1 || bottom - top < 1) return null;
  return {
    left: box.left + left * sx,
    top: box.top + top * sy,
    width: (right - left) * sx,
    height: (bottom - top) * sy,
  };
}

function updateTwin(board, data) {
  const shown = data.rows.slice(0, board.rows);
  registerUITable(
    board.twinId,
    {
      caption: data.caption,
      columns: data.columns,
      rows: shown.map((row) => data.columns.map((_, c) => cellText(data.specs[c], row[c] ?? ''))),
      footer: data.columns.length ? data.moreText : data.emptyText,
    },
    () => screenRect(board.face)
  );
}

function draw(board) {
  const data = boardData(board);
  const ctx = board.texture.getContext();
  drawBoard(ctx, {
    width: board.pixels.width,
    height: board.pixels.height,
    maxRows: board.rows,
    background: board.background,
    ...data,
  });
  board.texture.update();
  updateTwin(board, data);
}

function redrawDirty() {
  redrawTimer = null;
  for (const board of dirty) if (boards.has(board)) draw(board);
  dirty.clear();
}

function markDirty(board) {
  dirty.add(board);
  redrawTimer ??= setTimeout(redrawDirty, REDRAW_INTERVAL);
}

function tableChanged(name) {
  for (const board of boards) {
    if (name === null || board.table === name) markDirty(board);
  }
}

function whenFontReady(board) {
  const fonts = globalThis.document?.fonts;
  if (!fonts?.load) return;
  const { fontSize } = boardLayout({ ...board.pixels, maxRows: board.rows });
  const font = boardFont(fontSize);
  if (fonts.check?.(font)) return;
  fonts
    .load(font)
    .then(() => fonts.load(boardFont(fontSize, true)))
    .then(() => {
      if (boards.has(board)) markDirty(board);
    })
    .catch(() => {});
}

function removeBoard(board) {
  boards.delete(board);
  dirty.delete(board);
  unregisterUIControl(board.twinId);
  if (board.enabledObserver)
    board.box.onEnabledStateChangedObservable.remove(board.enabledObserver);
  if (boards.size === 0) {
    stopObserving?.();
    stopObserving = null;
  }
}

function addFace(box, board) {
  const { BABYLON, scene } = flock;
  const face = BABYLON.MeshBuilder.CreatePlane(
    `${box.name}_face`,
    { width: board.width, height: board.height },
    scene
  );
  face.parent = box;
  face.position.z = -(BOARD_DEPTH / 2 + 0.002);
  face.isPickable = false;
  face.metadata = { boardFace: true };

  const texture = new BABYLON.DynamicTexture(
    `${box.name}_board`,
    board.pixels,
    scene,
    true,
    BABYLON.Texture.TRILINEAR_SAMPLINGMODE
  );
  texture.hasAlpha = false;
  const material = new BABYLON.StandardMaterial(`${box.name}_board`, scene);
  material.emissiveTexture = texture;
  material.diffuseColor = BABYLON.Color3.Black();
  material.specularColor = BABYLON.Color3.Black();
  material.disableLighting = true;
  face.material = material;

  face.onDisposeObservable.add(() => {
    const stillUsed = scene.meshes.some(
      (mesh) => mesh !== face && !mesh.isDisposed() && mesh.material === material
    );
    if (stillUsed) return;
    material.dispose();
    texture.dispose();
  });
  return { face, texture };
}

export const flockBoards = {
  createBoard(
    boardId,
    {
      table = '',
      width = 4,
      height = 3,
      rows = 10,
      color = DEFAULT_BACKGROUND,
      position = [0, 0, 0],
      rotation = null,
      callback = null,
      hasDo = false,
    } = {}
  ) {
    width = size(width, 4);
    height = size(height, 3);
    const name = flock.createBox(boardId, {
      width,
      height,
      depth: BOARD_DEPTH,
      color,
      position,
      rotation,
      callback,
      hasDo,
    });
    const box = name ? flock.scene.getMeshByName(name) : null;
    if (!box) return name;

    const board = {
      table: String(table ?? ''),
      width,
      height,
      rows: Math.min(MAX_BOARD_ROWS, Math.max(1, Math.round(Number(rows) || 0))),
      background: typeof color === 'string' && color ? color : DEFAULT_BACKGROUND,
      pixels: textureSize(width, height),
      twinId: `board:${box.uniqueId}`,
      box,
    };
    Object.assign(board, addFace(box, board));
    box.metadata ??= {};
    box.metadata.board = { table: board.table };

    boards.add(board);
    stopObserving ??= observeTables(tableChanged);
    box.onDisposeObservable.add(() => removeBoard(board));
    draw(board);
    setUIControlHidden(board.twinId, !box.isEnabled());
    board.enabledObserver = box.onEnabledStateChangedObservable.add((enabled) =>
      setUIControlHidden(board.twinId, !enabled)
    );
    whenFontReady(board);
    return name;
  },
};

import { liveTable, observeTableRenames, observeTables, tableLabel } from './tables.js';
import { followTable } from './tableViews.js';
import { cellText } from '../ui/tableCellText.js';
import { uiColour } from '../blocks/colourvalidation.js';
import { boardFont, boardHeightForFont, boardLayout, drawBoard } from '../ui/boardRender.js';
import {
  registerUITable,
  setUIControlHidden,
  unregisterUIControl,
} from '../accessibility/uiA11y.js';
import { translate } from '../main/translation.js';
import {
  anchorAxis,
  anchorControl,
  claimUIControl,
  ensureUITexture,
  registerUILayout,
  storeLayout,
} from './ui.js';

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
export const SCREEN_BOARD_FONT = 20;
const SAY_SIZE_PER_UNIT = 32;
const SCREEN_EDGE = 8;

const boards = new Set();
const boardsByMesh = new WeakMap();
const dirty = new Set();
let redrawTimer = null;
let stopObserving = null;

const size = (value, fallback) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : fallback;
};

const textSize = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

const rowCount = (rows) => Math.min(MAX_BOARD_ROWS, Math.max(1, Math.round(Number(rows) || 0)));

const background = (color) => uiColour(color, DEFAULT_BACKGROUND);

function textureSize(width, height) {
  const scale = Math.min(PIXELS_PER_UNIT, MAX_TEXTURE_SIZE / Math.max(width, height));
  return {
    width: Math.max(MIN_TEXTURE_SIZE, Math.round(width * scale)),
    height: Math.max(MIN_TEXTURE_SIZE, Math.round(height * scale)),
  };
}

function textPixels(board) {
  if (board.screen || !board.size) return 0;
  return (board.size * board.pixels.height) / board.height / SAY_SIZE_PER_UNIT;
}

const maxRowsOf = (board) => (textPixels(board) ? MAX_BOARD_ROWS : board.rows);

function layoutOf(board) {
  return boardLayout({
    ...board.pixels,
    maxRows: maxRowsOf(board),
    fontSize: textPixels(board),
    dataRows: liveTable(board.table)?.rows.length ?? 0,
  });
}

function boardData(board, shownRows) {
  const table = liveTable(board.table);
  const columns = table ? [...table.columns] : [];
  const specs = table ? table.specs : [];
  const rows = table ? table.rows : [];
  const hidden = Math.max(0, rows.length - shownRows);
  return {
    caption: tableLabel(board.table),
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

export function meshRect(mesh) {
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

function controlRect(control) {
  const texture = control.host;
  const canvas = flock?.scene?.getEngine()?.getRenderingCanvas();
  if (!texture || !canvas || !control.isVisible) return null;
  const { width, height } = texture.getSize();
  const measure = control._currentMeasure;
  if (!width || !height || measure.width < 1 || measure.height < 1) return null;
  const box = canvas.getBoundingClientRect();
  const sx = box.width / width;
  const sy = box.height / height;
  return {
    left: box.left + measure.left * sx,
    top: box.top + measure.top * sy,
    width: measure.width * sx,
    height: measure.height * sy,
  };
}

function updateTwin(board, data, shownRows) {
  const shown = data.rows.slice(0, shownRows);
  registerUITable(
    board.twinId,
    {
      caption: data.caption,
      columns: data.columns,
      rows: shown.map((row) => data.columns.map((_, c) => cellText(data.specs[c], row[c] ?? ''))),
      footer: data.columns.length ? data.moreText : data.emptyText,
    },
    board.rect
  );
}

function draw(board) {
  followTable(board);
  const shownRows = layoutOf(board).rows;
  const data = boardData(board, shownRows);
  drawBoard(board.context(), {
    width: board.pixels.width,
    height: board.pixels.height,
    maxRows: maxRowsOf(board),
    textSize: textPixels(board),
    background: board.background,
    ...data,
  });
  board.commit();
  updateTwin(board, data, shownRows);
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
  const { fontSize } = layoutOf(board);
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

observeTableRenames((from, to) => {
  for (const board of boards) {
    if (board.table !== from) continue;
    board.table = to;
    board.renamed(to);
  }
});

function trackBoard(board) {
  boards.add(board);
  stopObserving ??= observeTables(tableChanged);
  draw(board);
  setUIControlHidden(board.twinId, !board.isShown());
  whenFontReady(board);
}

function removeBoard(board) {
  boards.delete(board);
  dirty.delete(board);
  unregisterUIControl(board.twinId);
  board.cleanup?.();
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
  texture.anisotropicFilteringLevel = 16;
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

let BoardControl = null;

function boardControl(name, canvas) {
  BoardControl ??= class extends flock.GUI.Control {
    _getTypeName() {
      return 'BoardControl';
    }

    _draw(context) {
      const { boardCanvas } = this;
      if (!boardCanvas?.width || !boardCanvas.height) return;
      const { left, top, width, height } = this._currentMeasure;
      context.drawImage(boardCanvas, Math.round(left), Math.round(top), width, height);
    }
  };
  const control = new BoardControl(name);
  control.boardCanvas = canvas;
  control.isPointerBlocker = false;
  return control;
}

function axisRoom(space, offset, align, endName, margin) {
  const { edge, px } = anchorAxis(Number(offset) || 0, align, endName);
  const taken = Math.abs(px) + margin;
  return Math.max(1, space - (edge === 'center' ? taken * 2 : taken));
}

function axisStart(space, length, offset, align, endName) {
  const { edge, px } = anchorAxis(Number(offset) || 0, align, endName);
  if (edge === 'center') return (space - length) / 2 + px;
  if (edge === 'end') return space - length + px;
  return px;
}

export function screenBoardRect({ width, height, rows, size }, scale, space, layout = {}) {
  const boardHeight = boardHeightForFont((size || SCREEN_BOARD_FONT) * scale, rows);
  const boardWidth = (boardHeight * width) / height;
  const margin = SCREEN_EDGE * scale;
  const fit = Math.min(
    1,
    axisRoom(space.width, layout.x, layout.hAlign, 'RIGHT', margin) / boardWidth,
    axisRoom(space.height, layout.y, layout.vAlign, 'BOTTOM', margin) / boardHeight
  );
  const fitted = {
    width: Math.max(1, Math.round(boardWidth * fit)),
    height: Math.max(1, Math.round(boardHeight * fit)),
  };
  return {
    left: axisStart(space.width, fitted.width, layout.x, layout.hAlign, 'RIGHT'),
    top: axisStart(space.height, fitted.height, layout.y, layout.vAlign, 'BOTTOM'),
    ...fitted,
  };
}

function layoutScreenBoard(control, options) {
  const board = control.board;
  if (!board) return;
  const layout = storeLayout(control, options);
  board.table = String(layout.table ?? '');
  board.width = size(layout.width, 4);
  board.height = size(layout.height, 3);
  board.rows = rowCount(layout.rows);
  board.size = textSize(layout.size);
  board.background = background(layout.color);
  const { width, height } = screenBoardRect(
    board,
    flock.displayScale ?? 1,
    control.host.getSize(),
    layout
  );
  board.pixels = { width, height };
  board.canvas.width = board.pixels.width;
  board.canvas.height = board.pixels.height;
  control.widthInPixels = board.pixels.width;
  control.heightInPixels = board.pixels.height;
  anchorControl(control, layout.x, layout.y, layout);
  if (boards.has(board)) draw(board);
}

registerUILayout('board', layoutScreenBoard);

export const flockBoards = {
  createBoard(boardId, options = {}) {
    if (options.placement === 'screen') {
      return flockBoards.createScreenBoard({ ...options, id: boardId });
    }
    let {
      table = '',
      width = 4,
      height = 3,
      rows = 10,
      size: fontSize = 0,
      color = DEFAULT_BACKGROUND,
      position = [0, 0, 0],
      rotation = null,
      callback = null,
      hasDo = false,
    } = options;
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
      rows: rowCount(rows),
      size: textSize(fontSize),
      background: background(color),
      pixels: textureSize(width, height),
      twinId: `board:${box.uniqueId}`,
    };
    Object.assign(board, addFace(box, board));
    board.faceSize = { width, height };
    boardsByMesh.set(box, board);
    board.context = () => board.texture.getContext();
    board.commit = () => board.texture.update();
    board.rect = () => meshRect(board.face);
    board.isShown = () => flock._isShown(box);
    board.setShown = (shown) => flock._setShown(box, shown);
    box.metadata ??= {};
    box.metadata.board = { table: board.table };
    board.renamed = (to) => {
      box.metadata.board.table = to;
    };

    const enabledObserver = box.onEnabledStateChangedObservable.add((enabled) =>
      setUIControlHidden(board.twinId, !enabled)
    );
    board.cleanup = () => box.onEnabledStateChangedObservable.remove(enabledObserver);
    box.onDisposeObservable.add(() => removeBoard(board));
    trackBoard(board);
    return name;
  },

  setBoardShape(mesh, { table, width, height, rows, size: fontSize, color } = {}) {
    const board = boardsByMesh.get(mesh);
    if (!board || !boards.has(board)) return;
    if (table !== undefined && String(table) !== board.table) {
      board.table = String(table);
      board.renamed(board.table);
    }
    if (rows !== undefined) board.rows = rowCount(rows);
    if (fontSize !== undefined) board.size = textSize(fontSize);
    if (color !== undefined) board.background = background(color);
    const newWidth = size(width, board.width);
    const newHeight = size(height, board.height);
    if (newWidth !== board.width || newHeight !== board.height) {
      board.width = newWidth;
      board.height = newHeight;
      board.face.scaling.set(newWidth / board.faceSize.width, newHeight / board.faceSize.height, 1);
      board.pixels = textureSize(newWidth, newHeight);
      board.texture.scaleTo(board.pixels.width, board.pixels.height);
    }
    draw(board);
    whenFontReady(board);
  },

  _recolourBoard(mesh, color) {
    if (typeof color === 'string') flockBoards.setBoardShape(mesh, { color });
  },

  createScreenBoard({
    id,
    table = '',
    width = 4,
    height = 3,
    rows = 10,
    size = 0,
    color = DEFAULT_BACKGROUND,
    x = 20,
    y = 20,
    hAlign = 'RIGHT',
    vAlign = 'TOP',
    blockKey = null,
    editorPreview = false,
  } = {}) {
    if (!flock.scene || !flock.GUI || !flock._validObjectId(id, 'createScreenBoard')) return null;
    const name = id;
    const texture = ensureUITexture();
    texture.getControlByName(name)?.dispose();

    const canvas = document.createElement('canvas');
    const control = boardControl(name, canvas);
    control.sectionOwner = flock._currentSection;
    claimUIControl(control, 'board', blockKey, editorPreview);
    texture.addControl(control);

    const board = {
      screen: true,
      canvas,
      twinId: `board:${name}`,
      context: () => canvas.getContext('2d'),
      commit: () => control.markAsDirty(),
      rect: () => controlRect(control),
      isShown: () => control.isVisible,
      setShown: (shown) => {
        control.isVisible = shown;
      },
      renamed: (to) => {
        if (control.metadata?.layout) control.metadata.layout.table = to;
      },
    };
    control.board = board;
    layoutScreenBoard(control, {
      table,
      width,
      height,
      rows,
      size,
      color,
      x,
      y,
      hAlign,
      vAlign,
    });

    const engine = flock.scene.getEngine();
    const resizeObserver = engine.onResizeObservable.add(() =>
      flock._restyleUIControl(control, {})
    );
    const visibleObserver = control.onIsVisibleChangedObservable.add((visible) =>
      setUIControlHidden(board.twinId, !visible)
    );
    board.cleanup = () => {
      engine.onResizeObservable.remove(resizeObserver);
      control.onIsVisibleChangedObservable.remove(visibleObserver);
    };
    control.onDisposeObservable.add(() => removeBoard(board));
    trackBoard(board);
    return name;
  },
};

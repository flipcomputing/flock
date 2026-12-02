import * as Blockly from 'blockly';
import { flock } from '../flock.js';
import { getMeshFromBlock } from './blockmesh.js';
import { readBlockPosition, writeMovedPosition } from './initialTransform.js';
import { roundToOneDecimal } from './meshhelpers.js';
import { registerPointEditor } from './freeformedit.js';
import { insertIndexAt, linePath, rayToSegment } from '../api/linegeometry.js';

const POINT_SIZE_PER_DISTANCE = 0.025;
const SELECTED_GROWTH = 1.4;
const POINT_COLOR = '#ffcc33';
const SELECTED_COLOR = '#ffffff';
const ENGINE_RETRY_MS = 250;

const TOOL_BUTTONS = [
  'positionButton',
  'rotationButton',
  'scaleButton',
  'selectButton',
  'colorPickerButton',
  'deleteButton',
  'duplicateButton',
  'positionPinButton',
];

const toolActive = () =>
  TOOL_BUTTONS.some((id) => document.getElementById(id)?.classList.contains('active'));

const editors = new Map();
const pendingStarts = new Set();

const roundPoint = (v) => [v.x, v.y, v.z].map((n) => roundToOneDecimal(n) + 0);

const editablePoints = (block) => {
  const numbers = block.getPointNumberBlocks();
  return numbers.length > 0 && numbers.every(Boolean);
};

export function setLineEditing(block, on) {
  const editor = editors.get(block.id);
  if (!on) {
    editor?.stop();
    return;
  }
  if (editor) return;
  if (!flock.engine) {
    if (!pendingStarts.has(block.id)) {
      pendingStarts.add(block.id);
      setTimeout(() => {
        pendingStarts.delete(block.id);
        if (!block.disposed && block.getFieldValue('EDIT') === 'TRUE') {
          setLineEditing(block, true);
        }
      }, ENGINE_RETRY_MS);
    }
    return;
  }

  let mesh = null;
  let detach = null;
  const release = () => {
    detach?.();
    detach = null;
    mesh = null;
  };
  const tick = flock.engine.onBeginFrameObservable.add(() => {
    if (block.disposed || block.getFieldValue('EDIT') !== 'TRUE') {
      stop();
      return;
    }
    const current = getMeshFromBlock(block);
    const editable =
      flock.isLine(current) &&
      !document.body.classList.contains('play-mode') &&
      editablePoints(block);
    if (current !== mesh || !editable) release();
    if (!detach && editable && !current.isDisposed()) {
      mesh = current;
      detach = attachEditor(mesh, block);
    }
  });
  const stop = () => {
    flock.engine?.onBeginFrameObservable.remove(tick);
    release();
    editors.delete(block.id);
  };
  editors.set(block.id, { stop });
}

function attachEditor(mesh, block) {
  const BABYLON = flock.BABYLON;
  const scene = mesh.getScene();
  const handleScene = BABYLON.UtilityLayerRenderer.DefaultUtilityLayer.utilityLayerScene;

  const material = (name, color) => {
    const m = new BABYLON.StandardMaterial(name, handleScene);
    m.disableLighting = true;
    m.emissiveColor = BABYLON.Color3.FromHexString(color);
    return m;
  };
  const pointMaterial = material('linePointMaterial', POINT_COLOR);
  const selectedMaterial = material('lineSelectedMaterial', SELECTED_COLOR);

  const points = () => mesh.metadata.line.points;
  const toLocal = (world) =>
    BABYLON.Vector3.TransformCoordinates(world, mesh.computeWorldMatrix(true).clone().invert());
  const toWorld = (point) =>
    BABYLON.Vector3.TransformCoordinates(
      BABYLON.Vector3.FromArray(point),
      mesh.computeWorldMatrix(true)
    );

  let drag = null;
  let markers = [];
  let builtFor = 0;

  const startPointEdit = (index) => {
    drag = { index, base: points().map((p) => [...p]) };
  };

  const movePoint = (world) => {
    const moved = drag.base.map((p) => [...p]);
    moved[drag.index] = roundPoint(toLocal(world));
    flock.setLineShape(mesh, { ...mesh.metadata.line, points: moved });
  };

  const finishDrag = () => {
    if (!drag) return;
    drag = null;
    if (mesh.isDisposed() || block.disposed) return;
    commitPoints(mesh, block);
  };

  const api = {
    mesh,
    selection: null,
    onSelectionChange: null,
    pointNode: new BABYLON.TransformNode('linePointHandle', scene),

    select(selection) {
      const same =
        selection?.kind === this.selection?.kind && selection?.index === this.selection?.index;
      if (same) return;
      this.selection = selection;
      if (selection?.kind === 'point') {
        this.pointNode.position.copyFrom(toWorld(points()[selection.index]));
      }
      this.onSelectionChange?.(selection);
    },

    beginPointDrag() {
      if (this.selection?.kind === 'point') startPointEdit(this.selection.index);
    },
    dragPointTo(world) {
      if (drag?.index !== this.selection?.index || mesh.isDisposed()) return;
      movePoint(world);
    },
    endPointDrag: () => finishDrag(),

    nudgePoint(dx, dy, dz) {
      if (this.selection?.kind !== 'point' || drag) return;
      const index = this.selection.index;
      startPointEdit(index);
      movePoint(toWorld(drag.base[index]).add(new BABYLON.Vector3(dx, dy, dz)));
      finishDrag();
    },

    extrudeSelected() {},

    deleteSelected() {
      if (this.selection?.kind !== 'point' || drag || points().length <= 2) return;
      const { index } = this.selection;
      const remaining = points().filter((_, i) => i !== index);
      flock.setLineShape(mesh, { ...mesh.metadata.line, points: remaining });
      commitPoints(mesh, block);
      this.select(null);
    },
  };

  const makeMarker = (index) => {
    const marker = BABYLON.MeshBuilder.CreateSphere(
      `linePoint${index}`,
      { diameter: 1, segments: 8 },
      handleScene
    );
    marker.material = pointMaterial;
    marker.metadata = { freeformHandle: { editor: api, selection: { kind: 'point', index } } };

    const behaviour = new BABYLON.PointerDragBehavior();
    behaviour.moveAttached = false;
    behaviour.updateDragPlane = false;
    marker.addBehavior(behaviour);

    let startWorld = null;
    let startPlanePoint = null;
    behaviour.onDragStartObservable.add((event) => {
      api.select({ kind: 'point', index });
      startPointEdit(index);
      startWorld = marker.position.clone();
      startPlanePoint = event.dragPlanePoint.clone();
    });
    behaviour.onDragObservable.add((event) => {
      if (drag?.index !== index || mesh.isDisposed()) return;
      movePoint(startWorld.add(event.dragPlanePoint.subtract(startPlanePoint)));
    });
    behaviour.onDragEndObservable.add(finishDrag);
    return marker;
  };

  const build = () => {
    markers.forEach((marker) => marker.dispose());
    markers = points().map((_, index) => makeMarker(index));
    builtFor = markers.length;
    if (api.selection && api.selection.index >= markers.length) api.select(null);
  };

  const syncObserver = scene.onBeforeRenderObservable.add(() => {
    if (mesh.isDisposed()) return;
    if (!drag && builtFor !== points().length) build();
    const world = mesh.computeWorldMatrix(true);
    const cameraPosition = scene.activeCamera?.globalPosition;
    if (!cameraPosition) return;
    const { selection } = api;
    points().forEach((point, index) => {
      const marker = markers[index];
      if (!marker) return;
      BABYLON.Vector3.TransformCoordinatesToRef(
        BABYLON.Vector3.FromArray(point),
        world,
        marker.position
      );
      const selected = selection?.kind === 'point' && selection.index === index;
      marker.material = selected ? selectedMaterial : pointMaterial;
      const grow = selected ? SELECTED_GROWTH : 1;
      marker.scaling.setAll(
        BABYLON.Vector3.Distance(cameraPosition, marker.position) * POINT_SIZE_PER_DISTANCE * grow
      );
      if (selected && !drag) api.pointNode.position.copyFrom(marker.position);
    });
  });

  const pointOnLine = () => {
    const camera = scene.activeCamera;
    if (!camera) return null;
    const ray = scene.createPickingRay(scene.pointerX, scene.pointerY, null, camera);
    const settings = mesh.metadata.line;
    const path = linePath(settings.points, {
      curved: settings.curved,
      closed: settings.closed && settings.points.length > 2,
    });
    const world = mesh.computeWorldMatrix(true);
    const along = path.points.map((p) =>
      BABYLON.Vector3.TransformCoordinates(BABYLON.Vector3.FromArray(p), world).asArray()
    );
    const halfWidth = Math.max(...settings.widths) / 2;
    let best = null;
    for (let i = 0; i < along.length - 1; i++) {
      const hit = rayToSegment(
        ray.origin.asArray(),
        ray.direction.asArray(),
        along[i],
        along[i + 1]
      );
      const fromCamera = BABYLON.Vector3.Distance(
        camera.globalPosition,
        BABYLON.Vector3.FromArray(hit.point)
      );
      const reach = Math.max(halfWidth, fromCamera * POINT_SIZE_PER_DISTANCE);
      if (hit.distance <= reach && (!best || hit.distance < best.distance)) {
        const source = path.source[i] + hit.t * (path.source[i + 1] - path.source[i]);
        best = { ...hit, index: insertIndexAt(source, path.segments) };
      }
    }
    return best;
  };

  const onHandle = () =>
    handleScene.pick(scene.pointerX, scene.pointerY, (m) => markers.includes(m) && m.isEnabled())
      ?.hit;

  const { POINTERTAP, POINTERDOUBLETAP } = BABYLON.PointerEventTypes;
  const tapObserver = scene.onPointerObservable.add((pointerInfo) => {
    if (pointerInfo.type !== POINTERTAP && pointerInfo.type !== POINTERDOUBLETAP) return;
    if (pointerInfo.event?.button !== 0 || drag || mesh.isDisposed() || onHandle()) return;
    const adds = toolActive()
      ? pointerInfo.type === POINTERDOUBLETAP
      : pointerInfo.type === POINTERTAP;
    const hit = adds ? pointOnLine() : null;
    if (!hit) {
      if (pointerInfo.type === POINTERTAP) api.select(null);
      return;
    }
    const added = points().map((p) => [...p]);
    added.splice(hit.index, 0, roundPoint(toLocal(BABYLON.Vector3.FromArray(hit.point))));
    flock.setLineShape(mesh, { ...mesh.metadata.line, points: added });
    commitPoints(mesh, block);
    api.select({ kind: 'point', index: hit.index });
  });

  const unregister = registerPointEditor(mesh, api);

  return () => {
    scene.onBeforeRenderObservable.remove(syncObserver);
    scene.onPointerObservable.remove(tapObserver);
    finishDrag();
    api.select(null);
    unregister();
    markers.forEach((marker) => marker.dispose());
    api.pointNode.dispose();
    pointMaterial.dispose();
    selectedMaterial.dispose();
  };
}

function commitPoints(mesh, block) {
  Blockly.Events.setGroup(true);
  try {
    block.writePoints(mesh.metadata.line.points);
    writeMovedPosition(block, readBlockPosition(mesh, block));
  } finally {
    Blockly.Events.setGroup(false);
  }
}

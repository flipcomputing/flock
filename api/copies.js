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
      return [radius * Math.sin(angle), 0, radius * (1 - Math.cos(angle))];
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

// Collection id -> { sources, pending, disposed }, so a collection can be disposed as a whole. A block run
// repeatedly reuses its id, so every run under one id shares the record.
const collections = new Map();

function whenReady(name) {
  return new Promise((resolve) => flock.whenModelReady(name, () => resolve()));
}

const placements = new WeakMap();
const placedByBlock = new Map();

function worldRotation(mesh) {
  const rotation = new flock.BABYLON.Quaternion();
  mesh.computeWorldMatrix(true);
  mesh.getWorldMatrix().decompose(undefined, rotation);
  return rotation;
}

function setWorldRotation(mesh, rotation) {
  const { Quaternion } = flock.BABYLON;
  mesh.rotationQuaternion = mesh.parent
    ? Quaternion.Inverse(worldRotation(mesh.parent)).multiply(rotation)
    : rotation;
  mesh.computeWorldMatrix(true);
}

function transformOf(mesh) {
  return {
    position: mesh.position.clone(),
    rotation: rotationOf(mesh).clone(),
    scaling: mesh.scaling.clone(),
  };
}

function rotationOf(mesh) {
  return mesh.rotationQuaternion ?? flock.BABYLON.Quaternion.FromEulerVector(mesh.rotation);
}

function sameRotation(a, b) {
  const dot = flock.BABYLON.Quaternion.Dot(a, b) / (a.length() * b.length());
  return Math.abs(dot) > 1 - 1e-8;
}

function restoreUnchanged(mesh, { own, applied }) {
  if (!own || !applied) return;
  if (mesh.position.equalsWithEpsilon(applied.position, 1e-4)) {
    mesh.position.copyFrom(own.position);
  }
  if (sameRotation(rotationOf(mesh), applied.rotation)) {
    mesh.rotationQuaternion = own.rotation.clone();
  }
  if (mesh.scaling.equalsWithEpsilon(applied.scaling, 1e-4)) {
    const resized = !mesh.scaling.equalsWithEpsilon(own.scaling, 1e-6);
    mesh.scaling.copyFrom(own.scaling);
    if (resized) {
      mesh.computeWorldMatrix(true);
      flock.retileTextures?.(mesh);
      flock.updatePhysics?.(mesh);
    }
  }
  mesh.computeWorldMatrix(true);
}

const degreesToQuat = (rotation) =>
  flock.eulerDegreesToQuat(
    Number(rotation.x) || 0,
    Number(rotation.y) || 0,
    Number(rotation.z) || 0
  );

function placeTemplate(template, placement, rows) {
  restoreUnchanged(template, placement);
  placement.own = transformOf(template);
  placement.inner = worldRotation(template);
  placement.rows = rows;
  const { position, rotation, size } = rows;
  const anchor = flock._getAnchor(template);
  if (size) flock._applyInitialTransform(template, { size });
  if (rotation) setWorldRotation(template, degreesToQuat(rotation).multiply(placement.inner));
  const target =
    position || rotation || size
      ? { x: position?.x ?? anchor.x, y: position?.y ?? anchor.y, z: position?.z ?? anchor.z }
      : null;
  flock._applyInitialTransform(template, { position: target });
  placement.applied = transformOf(template);
}

function placeCollection(template, blockKey, rows) {
  let placement = placements.get(template);
  if (!placement) placements.set(template, (placement = {}));
  placement.blockKey = blockKey;
  placedByBlock.set(blockKey, template);
  placeTemplate(template, placement, rows);
  return placement;
}

function placedTemplate(blockKey) {
  const template = placedByBlock.get(blockKey);
  return template && !template.isDisposed() && placements.has(template) ? template : null;
}

export const flockCopies = {
  createCopies({
    sourceMeshName,
    copiesId,
    count = 1,
    layout = 'ROW',
    spacing = 1.2,
    perRow = 3,
    blockKey = copiesId,
    position = null,
    rotation = null,
    size = null,
    callback = null,
    then = null,
  } = {}) {
    if (!sourceMeshName || typeof sourceMeshName !== 'string' || sourceMeshName.length > 100) {
      console.warn('createCopies: invalid sourceMeshName');
      return null;
    }
    if (!copiesId || typeof copiesId !== 'string' || copiesId.length > 90) {
      console.warn('createCopies: invalid copiesId');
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
    const n = copyCount(count);
    const shape = COPY_LAYOUTS.includes(layout) ? layout : 'ROW';
    const signal = flock.abortController?.signal;
    let collection = collections.get(copiesId);
    if (!collection || collection.disposed) {
      const scene = flock.scene;
      const record = { sources: [], pending: 0, disposed: false };
      collection = record;
      collections.set(copiesId, record);
      scene?.onDisposeObservable.addOnce(() => {
        if (collections.get(copiesId) === record) collections.delete(copiesId);
      });
    }
    const source = { sourceMeshName, template: null };
    collection.sources.push(source);
    collection.pending++;
    const stopped = () => signal?.aborted || collection.disposed;

    const makeCopies = async (template) => {
      if (!template || template.isDisposed?.() || stopped()) return false;
      source.template = template;
      await flock._whenHierarchySettled(template);
      if (stopped() || template.isDisposed()) return false;
      const frame = placeCollection(template, blockKey, { position, rotation, size });
      if (n === 0) return false;

      const copies = [];
      for (let i = 1; i < n; i++) {
        const number = i + 1;
        const name = flock.cloneMesh({
          sourceMeshName,
          cloneId: `${copiesId}_${number}`,
          blockKey,
          mode: 'linked',
          transform: (clone) => {
            if (collection.disposed) {
              flock.disposeMesh(clone);
              return false;
            }
            clone.metadata.copiesId = copiesId;
            flock._layoutLinked(
              clone,
              (dims) => copyOffset(shape, i, n, spacing, dims, perRow),
              frame
            );
          },
          callback: (copyName) => {
            flock._snapLinked(copyName);
            return callback?.(copyName, number);
          },
          then: then ? (copyName) => then(copyName, number) : null,
        });
        if (!name || name.startsWith('error_')) break;
        copies.push(name);
      }

      await Promise.all(copies.map(whenReady));
      return true;
    };

    flock.whenModelReady(sourceMeshName, async (template) => {
      let made;
      try {
        made = await makeCopies(template);
      } finally {
        collection.pending--;
      }
      if (!made || stopped() || template.isDisposed()) return;
      await callback?.(sourceMeshName, 1);
      if (stopped() || template.isDisposed()) return;
      await then?.(sourceMeshName, 1);
    });

    return copiesId;
  },
  _collectionTemplate(copiesId) {
    const sources = collections.get(copiesId)?.sources;
    return sources?.[sources.length - 1]?.sourceMeshName;
  },
  _collectionOf(mesh) {
    const template = mesh && placements.has(mesh) ? mesh : flock._layoutSource?.(mesh);
    const placement = template && !template.isDisposed() && placements.get(template);
    if (!placement) return null;
    const own = worldRotation(template).multiply(flock.BABYLON.Quaternion.Inverse(placement.inner));
    return { template, blockKey: placement.blockKey, rotation: flock.quatToEulerDegrees(own) };
  },
  _turnCollection(template, rotation) {
    const placement = placements.get(template);
    if (!placement || template.isDisposed()) return;
    const anchor = flock._getAnchor(template);
    setWorldRotation(template, degreesToQuat(rotation).multiply(placement.inner));
    flock._applyInitialTransform(template, { position: anchor });
    placement.applied = transformOf(template);
  },
  _collectionEdited(template) {
    const placement = placements.get(template);
    if (placement && !template.isDisposed()) placement.applied = transformOf(template);
  },
  _placeCollection(blockKey, rows) {
    const template = placedTemplate(blockKey);
    if (!template) return false;
    placeTemplate(template, placements.get(template), rows);
    return true;
  },
  _refreshCollection(blockKey) {
    const template = placedTemplate(blockKey);
    if (!template) return false;
    const placement = placements.get(template);
    placeTemplate(template, placement, placement.rows);
    return true;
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
    for (const mesh of [...(flock.scene?.meshes ?? [])]) {
      if (mesh.metadata?.copiesId === copiesId && !mesh.isDisposed()) flock.disposeMesh(mesh);
    }
    for (const { sourceMeshName, template } of collection.sources) {
      if (!template) flock.dispose(sourceMeshName);
      else if (!template.isDisposed()) flock.disposeMesh(template);
    }
    return true;
  },
};

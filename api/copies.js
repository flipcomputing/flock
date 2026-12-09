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

// Offsets along the template's own x, y and z axes; copy 0 is the template.
export function copyOffsets(layout, count, spacing, { width, height, depth }, perRow = 3) {
  const n = copyCount(count);
  const step = Number.isFinite(Number(spacing)) ? Number(spacing) : 1.2;
  const offsets = [];
  const columns = Math.max(1, copyCount(perRow));
  const radius = (n * step * width) / (2 * Math.PI);
  for (let i = 0; i < n; i++) {
    switch (layout) {
      case 'STACK':
        offsets.push([0, i * step * height, 0]);
        break;
      case 'GRID':
        offsets.push([(i % columns) * step * width, 0, Math.floor(i / columns) * step * depth]);
        break;
      case 'CIRCLE': {
        const angle = (2 * Math.PI * i) / n;
        offsets.push([radius * Math.sin(angle), 0, radius * (1 - Math.cos(angle))]);
        break;
      }
      default:
        offsets.push([i * step * width, 0, 0]);
    }
  }
  return offsets;
}

// Collection id -> { sources, disposed }, so a collection can be disposed as a whole. A block run
// repeatedly reuses its id, so every run under one id shares the record.
const collections = new Map();

function whenReady(name) {
  return new Promise((resolve) => flock.whenModelReady(name, () => resolve()));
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
      const record = { sources: [], disposed: false };
      collection = record;
      collections.set(copiesId, record);
      scene?.onDisposeObservable.addOnce(() => {
        if (collections.get(copiesId) === record) collections.delete(copiesId);
      });
    }
    const source = { sourceMeshName, template: null };
    collection.sources.push(source);
    const stopped = () => signal?.aborted || collection.disposed;

    flock.whenModelReady(sourceMeshName, async (template) => {
      if (!template || template.isDisposed?.() || n === 0 || stopped()) return;
      source.template = template;
      await flock._whenHierarchySettled(template);
      if (stopped() || template.isDisposed()) return;

      const { halfAxes } = flock._worldHalfAxes(template);
      const units = [flock.BABYLON.Axis.X, flock.BABYLON.Axis.Y, flock.BABYLON.Axis.Z];
      const axes = halfAxes.map((v, i) => (v.length() > 1e-6 ? v.normalizeToNew() : units[i]));
      const [width, height, depth] = halfAxes.map((v) => 2 * v.length());
      const offsets = copyOffsets(shape, n, spacing, { width, height, depth }, perRow);

      const copies = [];
      for (let i = 1; i < n; i++) {
        const number = i + 1;
        const [x, y, z] = offsets[i];
        const offset = axes[0].scale(x).add(axes[1].scale(y)).add(axes[2].scale(z));
        let placed = null;
        let target = null;
        const place = () => {
          if (!placed || placed.isDisposed()) return;
          placed.position.copyFrom(target);
          placed.computeWorldMatrix(true);
        };
        const name = flock.cloneMesh({
          sourceMeshName,
          cloneId: `${copiesId}_${number}`,
          blockKey,
          transform: (clone) => {
            if (collection.disposed) {
              flock.disposeMesh(clone);
              return false;
            }
            clone.metadata.copiesId = copiesId;
            placed = clone;
            target = clone.position.add(offset);
            place();
          },
          // Runs after the template's own replayed DO, which may have moved the copy.
          callback: (copyName) => {
            place();
            return callback?.(copyName, number);
          },
          then: then ? (copyName) => then(copyName, number) : null,
        });
        if (!name || name.startsWith('error_')) break;
        copies.push(name);
      }

      if (callback || then) {
        await Promise.all(copies.map(whenReady));
        if (stopped() || template.isDisposed()) return;
        await callback?.(sourceMeshName, 1);
        if (stopped() || template.isDisposed()) return;
        await then?.(sourceMeshName, 1);
      }
    });

    return copiesId;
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

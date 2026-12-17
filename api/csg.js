import { TEXTURE_TILE_SIZE } from '../config.js';

let flock;

const WELD_TOLERANCE = 0.002;

export function setFlockReference(ref) {
  flock = ref;
}

/**
 * Prepares a mesh for CSG operations by ensuring it has valid geometry.
 * Handles 3D text and other composite meshes that may have children with geometry
 * but no geometry on the parent mesh itself.
 * @param {BABYLON.Mesh} mesh - The mesh to prepare
 * @returns {BABYLON.Mesh|null} - A mesh suitable for CSG operations, or null if no valid geometry found
 */
function prepareMeshForCSG(mesh) {
  if (!mesh) return null;

  // Check if mesh itself has valid geometry using multiple methods
  const hasPositions =
    mesh.getVerticesData && mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
  const hasIndices = mesh.getIndices && mesh.getIndices();

  // If mesh has positions but no indices, it might need conversion
  if (hasPositions && !hasIndices) {
    // Try to create indices if mesh has non-indexed geometry
    try {
      mesh.convertToUnIndexedMesh();
      mesh.forceSharedVertices();
    } catch (error) {
      console.warn('[prepareMeshForCSG] Failed to convert mesh geometry:', error);
    }
  }

  // Re-check after potential conversion
  const hasValidGeometry =
    mesh.getTotalVertices &&
    mesh.getTotalVertices() > 0 &&
    mesh.getIndices &&
    mesh.getIndices() &&
    mesh.getIndices().length > 0;

  if (hasValidGeometry) {
    return mesh;
  }

  // Mesh has no geometry, check for children with geometry
  const children = mesh.getChildMeshes ? mesh.getChildMeshes(false) : [];
  const meshesWithGeometry = children.filter((child) => {
    const childHasVertices = child.getTotalVertices && child.getTotalVertices() > 0;
    const childHasIndices = child.getIndices && child.getIndices() && child.getIndices().length > 0;
    return childHasVertices && childHasIndices;
  });

  // Also check for children that might have positions but need processing
  if (meshesWithGeometry.length === 0) {
    const childrenWithPositions = children.filter((child) => {
      const positions =
        child.getVerticesData && child.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
      return positions && positions.length > 0;
    });

    if (childrenWithPositions.length > 0) {
      // Try to use these children
      childrenWithPositions.forEach((child) => {
        try {
          if (!child.getIndices() || child.getIndices().length === 0) {
            child.forceSharedVertices();
          }
          if (child.getTotalVertices() > 0 && child.getIndices() && child.getIndices().length > 0) {
            meshesWithGeometry.push(child);
          }
        } catch (error) {
          console.warn('[prepareMeshForCSG] Failed to process child mesh geometry:', error);
        }
      });
    }
  }

  if (meshesWithGeometry.length === 0) {
    console.warn(`[prepareMeshForCSG] No valid geometry found for mesh: ${mesh.name}`);
    return null;
  }

  if (meshesWithGeometry.length === 1) {
    return meshesWithGeometry[0];
  }

  // Multiple children with geometry - merge them into one mesh
  // Clone and prepare each mesh for merging
  const clones = meshesWithGeometry.map((m, i) => {
    m.computeWorldMatrix(true);
    const worldMatrix = m.getWorldMatrix();
    const clone = m.clone(`${mesh.name}_part_${i}`);
    clone.setParent(null);
    clone.bakeTransformIntoVertices(worldMatrix);
    clone.position.set(0, 0, 0);
    clone.rotation.set(0, 0, 0);
    clone.rotationQuaternion = null;
    clone.scaling.set(1, 1, 1);
    return clone;
  });

  const merged = flock.BABYLON.Mesh.MergeMeshes(
    clones,
    true, // disposeSource
    true, // allow32BitsIndices
    undefined,
    false,
    true
  );

  if (merged) {
    // Copy transform from original mesh
    mesh.computeWorldMatrix(true);
    merged.position.copyFrom(mesh.position);
    merged.rotation.copyFrom(mesh.rotation);
    if (mesh.rotationQuaternion) {
      merged.rotationQuaternion = mesh.rotationQuaternion.clone();
    }
    merged.scaling.copyFrom(mesh.scaling);
    merged.computeWorldMatrix(true);
  }

  return merged;
}

function weldVerticesWithinTolerance(mesh, relativeTolerance = WELD_TOLERANCE) {
  const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
  const indices = mesh.getIndices();
  if (!positions || !indices?.length) return;

  mesh.refreshBoundingInfo();
  const { minimum, maximum } = mesh.getBoundingInfo().boundingBox;
  const tolerance = maximum.subtract(minimum).length() * relativeTolerance;
  if (!(tolerance > 0)) return;

  const toleranceSq = tolerance * tolerance;
  const cellOf = (c) => Math.floor(c / tolerance);
  const cells = new Map();
  const remap = new Int32Array(positions.length / 3);
  const weldedPositions = [];
  const sourceVertices = [];

  for (let v = 0; v < remap.length; v++) {
    const x = positions[v * 3];
    const y = positions[v * 3 + 1];
    const z = positions[v * 3 + 2];
    const cx = cellOf(x);
    const cy = cellOf(y);
    const cz = cellOf(z);
    let match = -1;
    for (let dx = -1; dx <= 1 && match < 0; dx++) {
      for (let dy = -1; dy <= 1 && match < 0; dy++) {
        for (let dz = -1; dz <= 1 && match < 0; dz++) {
          const candidates = cells.get(String(cx + dx) + ',' + (cy + dy) + ',' + (cz + dz));
          if (!candidates) continue;
          for (const w of candidates) {
            const ex = weldedPositions[w * 3] - x;
            const ey = weldedPositions[w * 3 + 1] - y;
            const ez = weldedPositions[w * 3 + 2] - z;
            if (ex * ex + ey * ey + ez * ez <= toleranceSq) {
              match = w;
              break;
            }
          }
        }
      }
    }
    if (match < 0) {
      match = weldedPositions.length / 3;
      weldedPositions.push(x, y, z);
      sourceVertices.push(v);
      const key = String(cx) + ',' + cy + ',' + cz;
      if (!cells.has(key)) cells.set(key, []);
      cells.get(key).push(match);
    }
    remap[v] = match;
  }

  const subMeshes = mesh.subMeshes?.length
    ? mesh.subMeshes
    : [{ materialIndex: 0, indexStart: 0, indexCount: indices.length }];
  const weldedIndices = [];
  const ranges = subMeshes.map(({ materialIndex, indexStart, indexCount }) => {
    const start = weldedIndices.length;
    for (let i = indexStart; i < indexStart + indexCount; i += 3) {
      const a = remap[indices[i]];
      const b = remap[indices[i + 1]];
      const c = remap[indices[i + 2]];
      if (a !== b && b !== c && a !== c) {
        weldedIndices.push(indices[i], indices[i + 1], indices[i + 2]);
      }
    }
    return { materialIndex, start, count: weldedIndices.length - start };
  });

  const snappedPositions = new Float32Array(positions.length);
  for (let v = 0; v < remap.length; v++) {
    const source = sourceVertices[remap[v]];
    snappedPositions[v * 3] = positions[source * 3];
    snappedPositions[v * 3 + 1] = positions[source * 3 + 1];
    snappedPositions[v * 3 + 2] = positions[source * 3 + 2];
  }
  mesh.setVerticesData(flock.BABYLON.VertexBuffer.PositionKind, snappedPositions, true);
  mesh.setIndices(weldedIndices, remap.length);

  const vertexCount = remap.length;
  mesh.subMeshes = [];
  ranges.forEach(({ materialIndex, start, count }) => {
    if (count > 0) {
      new flock.BABYLON.SubMesh(materialIndex, 0, vertexCount, start, count, mesh);
    }
  });
}

function collectMaterialMeshesDeep(root) {
  const out = [];
  const stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (!node) continue;
    if (node.getTotalVertices && node.getTotalVertices() > 0 && node.material) out.push(node);
    const kids = node.getChildren ? node.getChildren() : [];
    for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]);
  }
  return out;
}

function cloneForCSG(src, name, { stripAttributes = true } = {}) {
  src.computeWorldMatrix(true);
  const worldMatrix = src.getWorldMatrix();
  const dup = src.clone(name);
  dup.setParent(null);
  dup.makeGeometryUnique();
  dup.bakeTransformIntoVertices(worldMatrix);
  dup.position.set(0, 0, 0);
  dup.rotation.set(0, 0, 0);
  dup.rotationQuaternion = null;
  dup.scaling.set(1, 1, 1);
  dup.computeWorldMatrix(true);

  const { Material } = flock.BABYLON;
  const defaultOrientation = dup.getScene().useRightHandedSystem
    ? Material.ClockWiseSideOrientation
    : Material.CounterClockWiseSideOrientation;
  if (dup.sideOrientation !== defaultOrientation) {
    dup.flipFaces();
    dup.sideOrientation = defaultOrientation;
  }

  if (stripAttributes) {
    [
      flock.BABYLON.VertexBuffer.UVKind,
      flock.BABYLON.VertexBuffer.ColorKind,
      flock.BABYLON.VertexBuffer.TangentKind,
    ].forEach((kind) => {
      if (dup.isVerticesDataPresent(kind)) dup.removeVerticesData(kind);
    });
  }
  return dup;
}

function modelCloneForCSG(model, name, options) {
  const parts = collectMaterialMeshesDeep(model).map((part, i) =>
    cloneForCSG(part, `${name}_${i}`, options)
  );
  if (!parts.length) return null;
  normalizeMeshAttributesForMerge(parts, { logWarning: false });
  const merged =
    parts.length > 1
      ? flock.BABYLON.Mesh.MergeMeshes(parts, true, true, undefined, false, true)
      : parts[0];
  if (merged) weldVerticesWithinTolerance(merged);
  return merged;
}

function csgSourceFor(mesh, name, temporaries, options = { stripAttributes: false }) {
  if (mesh.metadata?.modelName) {
    const clone = modelCloneForCSG(mesh, name, options);
    if (clone) {
      temporaries.push(clone);
      return clone;
    }
  }
  return prepareMeshForCSG(mesh);
}

function csgFromMesh(mesh) {
  const csg = flock.BABYLON.CSG2.FromMesh(mesh, false);
  if (!(csg._manifold?.volume?.() < 0)) return csg;
  csg.dispose();
  const flipped = mesh.clone(`${mesh.name}_flipped`, mesh.parent, true);
  try {
    flipped.makeGeometryUnique();
    flipped.flipFaces();
    return flock.BABYLON.CSG2.FromMesh(flipped, false);
  } finally {
    flipped.dispose();
  }
}

function csgApply(csg, operation, mesh) {
  const other = csgFromMesh(mesh);
  try {
    const result = csg[operation](other);
    csg.dispose();
    return result;
  } finally {
    other.dispose();
  }
}

function materialReferenceFor(mesh) {
  return mesh.metadata?.modelName ? flock._findFirstDescendantWithMaterial(mesh) || mesh : mesh;
}

function getMeshAttributeKinds(mesh) {
  if (!mesh || !mesh.getVerticesDataKinds) return [];
  return mesh.getVerticesDataKinds() || [];
}

function getMeshKindsSummary(meshes) {
  return meshes.map((mesh) => ({
    name: mesh?.name,
    kinds: getMeshAttributeKinds(mesh),
  }));
}

function recenterMeshLocalOrigin(mesh) {
  if (!mesh) return;

  mesh.computeWorldMatrix?.(true);
  mesh.refreshBoundingInfo?.();

  const boundingInfo = mesh.getBoundingInfo ? mesh.getBoundingInfo() : null;
  const worldCenter = boundingInfo?.boundingBox?.centerWorld;
  if (!worldCenter) return;

  mesh.bakeTransformIntoVertices(
    flock.BABYLON.Matrix.Translation(-worldCenter.x, -worldCenter.y, -worldCenter.z)
  );
  mesh.position.copyFrom(worldCenter);
  mesh.computeWorldMatrix?.(true);
  mesh.refreshBoundingInfo?.();
}

function applyBoxProjectionUV(mesh, uvScale = 1) {
  if (!mesh?.getVerticesData || typeof flock.setSizeBasedBoxUVs !== 'function') return;

  // Ensure per-face UV projection behaves predictably:
  // indexed meshes share vertices across hard edges, which can blend normals
  // and cause face-axis switching/stretching on interior CSG surfaces.
  // Unindex first so each triangle has unique vertices for stable face mapping.
  const currentIndices = mesh.getIndices ? mesh.getIndices() : null;
  if (
    currentIndices &&
    currentIndices.length > 0 &&
    currentIndices.length !==
      (mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind)?.length || 0) / 3 &&
    typeof mesh.convertToUnIndexedMesh === 'function'
  ) {
    mesh.convertToUnIndexedMesh();
  }

  const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
  if (!positions || positions.length === 0) return;

  const indices = mesh.getIndices ? mesh.getIndices() : null;
  const localIndices =
    indices && indices.length > 0
      ? indices
      : Array.from({ length: positions.length / 3 }, (_, i) => i);

  const normalKind = flock.BABYLON.VertexBuffer.NormalKind;
  const normals = [];
  flock.BABYLON.VertexData.ComputeNormals(positions, localIndices, normals);
  mesh.setVerticesData(normalKind, normals, true);

  // Keep UV behavior aligned with regular box/material workflows:
  // createBox uses setSizeBasedBoxUVs(..., TEXTURE_TILE_SIZE) by default.
  const scale = Number.isFinite(uvScale) && uvScale !== 0 ? uvScale : 1;
  const texturePhysicalSize = TEXTURE_TILE_SIZE / scale;

  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;
  for (let i = 0; i < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const width = Math.max(maxX - minX, 1e-6);
  const height = Math.max(maxY - minY, 1e-6);
  const depth = Math.max(maxZ - minZ, 1e-6);

  flock.setSizeBasedBoxUVs(mesh, width, height, depth, texturePhysicalSize);
}

function hasUsableUVs(mesh) {
  if (!mesh?.getVerticesData) return false;

  const uvs = mesh.getVerticesData(flock.BABYLON.VertexBuffer.UVKind);
  if (!uvs || uvs.length < 4) return false;

  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;

  for (let i = 0; i < uvs.length; i += 2) {
    const u = uvs[i];
    const v = uvs[i + 1];
    if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
  }

  return maxU - minU > 1e-5 || maxV - minV > 1e-5;
}

// A boolean keeps one property set per merged coplanar face, so a union of
// touching boxes can leave triangles whose UVs collapse to a line or a point.
// Those sample a single texel across the whole triangle, which shows up as a
// solid block of colour under a patterned material.
function hasCollapsedUVTriangles(mesh) {
  const uvs = mesh?.getVerticesData?.(flock.BABYLON.VertexBuffer.UVKind);
  const positions = mesh?.getVerticesData?.(flock.BABYLON.VertexBuffer.PositionKind);
  const indices = mesh?.getIndices?.();
  if (!uvs || !positions || !indices) return false;

  for (let i = 0; i < indices.length; i += 3) {
    const [a, b, c] = [indices[i], indices[i + 1], indices[i + 2]];

    const uvArea = Math.abs(
      (uvs[b * 2] - uvs[a * 2]) * (uvs[c * 2 + 1] - uvs[a * 2 + 1]) -
        (uvs[c * 2] - uvs[a * 2]) * (uvs[b * 2 + 1] - uvs[a * 2 + 1])
    );
    if (uvArea > 1e-9) continue;

    // Triangles with no surface area of their own are harmless.
    const e1 = [
      positions[b * 3] - positions[a * 3],
      positions[b * 3 + 1] - positions[a * 3 + 1],
      positions[b * 3 + 2] - positions[a * 3 + 2],
    ];
    const e2 = [
      positions[c * 3] - positions[a * 3],
      positions[c * 3 + 1] - positions[a * 3 + 1],
      positions[c * 3 + 2] - positions[a * 3 + 2],
    ];
    const area = Math.hypot(
      e1[1] * e2[2] - e1[2] * e2[1],
      e1[2] * e2[0] - e1[0] * e2[2],
      e1[0] * e2[1] - e1[1] * e2[0]
    );
    if (area > 1e-9) return true;
  }

  return false;
}

// Textures are still pending while they load, so a material that is about to
// show a pattern counts as textured.
function materialHasTexture(material) {
  const hasRenderableTexture = (texture) => {
    if (!texture) return false;
    const textureName = String(texture.name || '').toLowerCase();
    if (!textureName) return false;
    if (textureName.endsWith('undefined')) return false;
    if (textureName.includes('none.png')) return false;
    return true;
  };

  if (!material) return false;
  if (
    hasRenderableTexture(material.diffuseTexture) ||
    hasRenderableTexture(material.albedoTexture) ||
    hasRenderableTexture(material.metadata?.pendingTexture)
  )
    return true;
  if (material.subMaterials && Array.isArray(material.subMaterials)) {
    return material.subMaterials.some((sub) => materialHasTexture(sub));
  }
  return false;
}

function shouldApplyBoxProjection(resultMesh, options = {}) {
  if (options.uvProjection === 'box') return true;
  if (options.uvProjection !== 'auto') return false;

  return materialHasTexture(resultMesh.material) && !hasUsableUVs(resultMesh);
}

function normalizeMeshAttributesForMerge(meshes, { logWarning = true } = {}) {
  if (!meshes || meshes.length < 2) return;

  const kindUnion = new Set();
  meshes.forEach((mesh) => {
    getMeshAttributeKinds(mesh).forEach((kind) => kindUnion.add(kind));
  });

  let normalizationRequired = false;
  meshes.forEach((mesh) => {
    const meshKinds = new Set(getMeshAttributeKinds(mesh));
    for (const kind of kindUnion) {
      if (!meshKinds.has(kind)) {
        normalizationRequired = true;
        break;
      }
    }
  });

  if (!normalizationRequired) return;

  if (logWarning) {
    console.warn('[mergeMeshes] Normalizing vertex attributes before fallback merge', {
      meshes: getMeshKindsSummary(meshes),
      requiredKinds: Array.from(kindUnion),
    });
  }

  const vertexBuffer = flock.BABYLON.VertexBuffer;

  const strideByKind = new Map([
    [vertexBuffer.UVKind, 2],
    [vertexBuffer.UV2Kind, 2],
    [vertexBuffer.UV3Kind, 2],
    [vertexBuffer.UV4Kind, 2],
    [vertexBuffer.UV5Kind, 2],
    [vertexBuffer.UV6Kind, 2],
    [vertexBuffer.ColorKind, 4],
    [vertexBuffer.MatricesIndicesKind, 4],
    [vertexBuffer.MatricesWeightsKind, 4],
    [vertexBuffer.MatricesIndicesExtraKind, 4],
    [vertexBuffer.MatricesWeightsExtraKind, 4],
  ]);

  meshes.forEach((mesh) => {
    const vertexCount = mesh.getTotalVertices ? mesh.getTotalVertices() : 0;
    if (!vertexCount) return;

    const existingKinds = new Set(getMeshAttributeKinds(mesh));

    for (const kind of kindUnion) {
      if (existingKinds.has(kind)) continue;

      if (kind === vertexBuffer.NormalKind) {
        const positions = mesh.getVerticesData(vertexBuffer.PositionKind);
        const indices = mesh.getIndices();
        if (positions && indices && indices.length) {
          const normals = [];
          flock.BABYLON.VertexData.ComputeNormals(positions, indices, normals);
          mesh.setVerticesData(vertexBuffer.NormalKind, normals, true);
        }
        continue;
      }

      const stride = strideByKind.get(kind);
      if (!stride) continue;

      const buffer = new Float32Array(vertexCount * stride);
      if (kind === vertexBuffer.ColorKind) {
        for (let i = 3; i < buffer.length; i += 4) {
          buffer[i] = 1;
        }
      }

      mesh.setVerticesData(kind, buffer, true);
    }

    mesh.refreshBoundingInfo?.();
    mesh.computeWorldMatrix?.(true);
  });
}

function hasNonFinitePositions(mesh) {
  if (!mesh?.getVerticesData) return true;
  const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
  if (!positions || positions.length === 0) return true;
  for (let i = 0; i < positions.length; i++) {
    if (!Number.isFinite(positions[i])) return true;
  }
  return false;
}

function arrayHasNonFiniteValues(values) {
  if (!values) return false;
  for (let i = 0; i < values.length; i++) {
    if (!Number.isFinite(values[i])) return true;
  }
  return false;
}

function sanitizeMeshVertexDataForCSG(mesh) {
  if (!mesh?.getVerticesData || !mesh?.getVerticesDataKinds) return false;

  const positionKind = flock.BABYLON.VertexBuffer.PositionKind;
  const normalKind = flock.BABYLON.VertexBuffer.NormalKind;
  const positions = mesh.getVerticesData(positionKind);
  if (!positions || positions.length === 0 || arrayHasNonFiniteValues(positions)) {
    return false;
  }

  const kinds = mesh.getVerticesDataKinds() || [];
  let indices = mesh.getIndices ? mesh.getIndices() : null;
  if ((!indices || indices.length === 0) && typeof mesh.setIndices === 'function') {
    indices = Array.from({ length: positions.length / 3 }, (_, i) => i);
    mesh.setIndices(indices);
  }
  if (!indices || indices.length === 0) return false;

  kinds.forEach((kind) => {
    if (kind === positionKind) return;
    const values = mesh.getVerticesData(kind);
    if (!arrayHasNonFiniteValues(values)) return;

    if (kind === normalKind && indices && indices.length > 0) {
      const normals = [];
      flock.BABYLON.VertexData.ComputeNormals(positions, indices, normals);
      mesh.setVerticesData(normalKind, normals, true);
      return;
    }

    if (mesh.removeVerticesData) {
      mesh.removeVerticesData(kind);
    }
  });

  return true;
}

function resolveCsgModelIdentity(requestedModelId, api) {
  const parsed = flock._parseObjectId(requestedModelId, api);
  if (!parsed) return null;
  const [name, blockKey] = parsed;
  return { modelId: flock._reserveName(name), blockKey };
}

// prepareMeshes renames each tool mesh to the result's identity; capture the
// original name/blockKey first so a ghosted mesh (see below) can restore it.
function captureOriginalIdentities(meshNames) {
  return Promise.all(
    (meshNames || []).map(
      (name) =>
        new Promise((resolve) => {
          flock.whenModelReady(name, (found) => {
            const mesh = found && flock._standalone(found);
            resolve(mesh ? [mesh, { name: mesh.name, blockKey: mesh.metadata?.blockKey }] : null);
          });
        })
    )
  ).then((entries) => new Map(entries.filter(Boolean)));
}

function resolveMeshes(meshNames, api) {
  return Promise.all(
    (meshNames || []).map(
      (name) =>
        new Promise((resolve) =>
          flock.whenModelReady(name, (mesh) =>
            resolve(flock.requireObject(mesh, { api, name }) && flock._standalone(mesh))
          )
        )
    )
  ).then((meshes) => meshes.filter(Boolean));
}

// Embedding keeps the tool meshes, so they mustn't be renamed to the result.
function prepareSubtractTools(modelId, meshNames, blockKey, keepTools, api) {
  if (keepTools) {
    return resolveMeshes(meshNames, api).then((validMeshes) => ({ validMeshes }));
  }
  return captureOriginalIdentities(meshNames).then((originalIdentities) =>
    flock
      .prepareMeshes(modelId, meshNames, blockKey, api)
      .then((validMeshes) => ({ validMeshes, originalIdentities }))
  );
}

// Kept tools parented under the base would otherwise go with it when it's disposed.
function detachFromBase(baseMesh, meshes) {
  meshes.forEach((mesh) => {
    if (mesh.isDescendantOf(baseMesh)) mesh.setParent(baseMesh.parent);
  });
}

function isDescendantOfGroup(mesh) {
  let node = mesh?.parent;
  while (node) {
    if (node.metadata?.shapeType === 'Group') return true;
    node = node.parent;
  }
  return false;
}

async function collectCombineParts(build, blockKey) {
  if (typeof build !== 'function') return [];
  const groupName = flock.createGroup(`combine__${blockKey}_parts`);
  if (!groupName) return [];
  const group = flock.scene.getMeshByName(groupName);
  group.setEnabled(false);
  try {
    await build(groupName);
    await flock._whenHierarchySettled(group);
    return takeCombineParts(group).map((mesh) => mesh.name);
  } finally {
    flock.disposeMesh(group);
  }
}

function takeCombineParts(group) {
  const objects = group
    .getChildMeshes(true)
    .flatMap((child) => [
      child,
      ...child.getChildMeshes(false).filter((mesh) => flock._nameRegistry.has(mesh.name)),
    ]);
  objects.forEach((mesh) => mesh.setParent(null));
  return objects.filter((mesh) => {
    if (mesh.metadata?.shapeType !== 'Group') return true;
    flock.disposeMesh(mesh);
    return false;
  });
}

function inheritPrefabMaterialIndex(mergedMesh, sources) {
  const [index, ...rest] = sources.map((mesh) => mesh.metadata?.prefabMaterialIndex);
  if (index !== undefined && rest.every((other) => other === index)) {
    mergedMesh.metadata.prefabMaterialIndex = index;
  }
}

// Keeps a CSG source mesh alive (hidden, no physics) instead of disposing it
// when it's inside a group, so the gizmo group-move sync can still write its
// new position back to its own block.
function ghostOrDisposeCsgSource(mesh, originalIdentities) {
  if (!mesh || mesh.isDisposed?.()) return;
  if (!isDescendantOfGroup(mesh)) {
    mesh.dispose();
    return;
  }
  const parts = [mesh, ...(mesh.getChildMeshes ? mesh.getChildMeshes(false) : [])];
  parts.forEach((part) => {
    flock.disposeMeshPhysics?.(part);
    part.isVisible = false;
    part.isPickable = false;
    part.setEnabled?.(false);
    part.metadata = part.metadata || {};
    part.metadata.isGhost = true;
  });

  const original = originalIdentities?.get(mesh);
  if (original) {
    mesh.name = original.name;
    mesh.metadata.blockKey = original.blockKey;
  }
}

function announceCsgResult(modelId) {
  flock.announceMeshReady(modelId, modelId);
  return modelId;
}

export const flockCSG = {
  shouldPreserveToolMaterialForSubtract(meshes) {
    if (!Array.isArray(meshes) || meshes.length === 0) return false;
    return meshes.some((meshOrName) => {
      const raw =
        typeof meshOrName === 'string'
          ? meshOrName
          : meshOrName?.name || meshOrName?.metadata?.modelName || '';
      const name = raw.toLowerCase();
      const modelName =
        typeof meshOrName === 'string'
          ? ''
          : meshOrName?.metadata?.modelName?.toLowerCase?.() || '';
      return name.includes('3dtext') || modelName.includes('3dtext') || modelName.includes('text');
    });
  },
  toolMeshesUseTextures(meshes) {
    if (!Array.isArray(meshes) || meshes.length === 0) return false;
    return meshes.some((mesh) => {
      if (materialHasTexture(mesh?.material)) return true;
      if (!mesh?.getChildMeshes) return false;
      return mesh.getChildMeshes().some((child) => materialHasTexture(child?.material));
    });
  },
  mergeCompositeMesh(meshes) {
    if (!meshes || meshes.length === 0) return null;

    // Merge all parts into one single mesh
    const merged = flock.BABYLON.Mesh.MergeMeshes(
      meshes,
      true, // disposeSource
      true, // allow32BitsIndices
      null, // meshSubclass
      false, // subdivideWithSubMeshes (Set to false for CSG)
      true // multiMultiMaterials
    );

    return merged;
  },
  mergeMeshes(modelId, meshList) {
    meshList = [meshList].flat(Infinity);
    const identity = resolveCsgModelIdentity(modelId, 'mergeMeshes');
    if (!identity) return Promise.resolve(null);
    const { modelId: resolvedModelId, blockKey } = identity;
    modelId = resolvedModelId;

    return captureOriginalIdentities(meshList).then((originalIdentities) =>
      flock.prepareMeshes(modelId, meshList, blockKey, 'mergeMeshes').then((validMeshes) => {
        if (validMeshes.length) {
          const meshesToMerge = [];
          const temporaries = [];
          const disposeTemporaries = () => temporaries.forEach((mesh) => mesh.dispose());
          let referenceMesh = validMeshes[0];

          validMeshes.forEach((mesh, index) => {
            const targetMesh =
              validMeshes.length > 1
                ? csgSourceFor(mesh, `merge_${index}`, temporaries)
                : prepareMeshForCSG(materialReferenceFor(mesh));
            if (!targetMesh) return;

            targetMesh.computeWorldMatrix(true);

            if (targetMesh.getTotalVertices() > 0) {
              meshesToMerge.push(targetMesh);
            }
          });

          if (meshesToMerge.length === 0) {
            disposeTemporaries();
            return null;
          }

          if (meshesToMerge.length === 1) {
            const singleMesh = meshesToMerge[0];
            let mergedMesh = singleMesh.clone(modelId);
            if (!mergedMesh) mergedMesh = singleMesh;
            if (temporaries.includes(singleMesh)) {
              recenterMeshLocalOrigin(mergedMesh);
              disposeTemporaries();
            }

            mergedMesh.name = modelId;
            mergedMesh.metadata = mergedMesh.metadata || {};
            mergedMesh.metadata.blockKey = blockKey;
            mergedMesh.metadata.sectionOwner = flock._currentSection;
            mergedMesh.metadata.sharedMaterial = false;
            inheritPrefabMaterialIndex(mergedMesh, validMeshes);

            if (mergedMesh !== singleMesh) {
              mergedMesh.setParent(null);
              try {
                const physicsShape = new flock.BABYLON.PhysicsShapeMesh(mergedMesh, flock.scene);
                flock.applyPhysics(mergedMesh, physicsShape);
              } catch (e) {
                console.warn('Suppressed non-critical error:', e);
              }
              validMeshes.forEach((mesh) => ghostOrDisposeCsgSource(mesh, originalIdentities));
            }

            return announceCsgResult(modelId);
          }

          const originalMaterial = referenceMesh.material;
          let mergedMesh = null;
          let csgSucceeded = false;

          normalizeMeshAttributesForMerge(meshesToMerge, { logWarning: false });

          const csgUnsafe = meshesToMerge.some((mesh) => {
            const positionsFinite = !hasNonFinitePositions(mesh);
            if (!positionsFinite) return true;
            return !sanitizeMeshVertexDataForCSG(mesh);
          });

          if (!csgUnsafe) {
            let currentMesh = meshesToMerge[0];
            try {
              for (let i = 1; i < meshesToMerge.length; i++) {
                const nextMesh = meshesToMerge[i];

                // Perform pairwise normalization to prevent property mismatch
                const pair = [currentMesh, nextMesh];
                normalizeMeshAttributesForMerge(pair, { logWarning: false });

                const oldIntermediate = currentMesh;

                let stepCSG = csgFromMesh(currentMesh);
                try {
                  stepCSG = csgApply(stepCSG, 'add', nextMesh);

                  // Convert back to mesh to "bake" geometry before the next addition
                  currentMesh = stepCSG.toMesh('temp_step_' + i, referenceMesh.getScene(), {
                    centerMesh: false,
                    rebuildNormals: true,
                  });
                } finally {
                  stepCSG.dispose();
                }

                // Dispose the intermediate mesh if it's not part of the original source list
                if (i > 1 || oldIntermediate !== meshesToMerge[0]) {
                  oldIntermediate.dispose();
                }
              }

              mergedMesh = currentMesh;

              if (mergedMesh && mergedMesh.getTotalVertices() > 0) {
                csgSucceeded = true;
              } else {
                if (mergedMesh) mergedMesh.dispose();
                mergedMesh = null;
              }
            } catch (error) {
              if (!meshesToMerge.includes(currentMesh)) currentMesh.dispose();
              const emptyMeshes = flock.scene.meshes.filter(
                (m) => m.name === modelId && m.getTotalVertices() === 0
              );
              emptyMeshes.forEach((m) => m.dispose());

              if (
                !String(error?.message || '').includes('same number of properties') ||
                flock?.materialsDebug
              ) {
                console.warn('[mergeMeshes] Pairwise CSG attempt failed:', error);
              }
              csgSucceeded = false;
            }
          }

          if (!csgSucceeded) {
            try {
              normalizeMeshAttributesForMerge(meshesToMerge, {
                logWarning: false,
              });
              mergedMesh = flock.BABYLON.Mesh.MergeMeshes(
                meshesToMerge,
                false,
                true,
                undefined,
                true,
                true
              );
            } catch (mergeError) {
              console.warn('[mergeMeshes] Mesh.MergeMeshes fallback failed:', mergeError);
              disposeTemporaries();
              return null;
            }
          }
          disposeTemporaries();

          if (!mergedMesh) return null;

          recenterMeshLocalOrigin(mergedMesh);

          mergedMesh.name = modelId;
          mergedMesh.metadata = mergedMesh.metadata || {};
          mergedMesh.metadata.blockKey = blockKey;
          mergedMesh.metadata.sectionOwner = flock._currentSection;
          mergedMesh.metadata.sharedMaterial = false;
          inheritPrefabMaterialIndex(mergedMesh, validMeshes);

          const isDefaultMaterial = (material) => {
            return (
              material instanceof flock.BABYLON.StandardMaterial &&
              material.name === 'default material'
            );
          };

          if (mergedMesh.material) {
            if (mergedMesh.material instanceof flock.BABYLON.MultiMaterial) {
              mergedMesh.material.subMaterials = mergedMesh.material.subMaterials.map(
                (subMaterial) => {
                  if (subMaterial && isDefaultMaterial(subMaterial) && originalMaterial) {
                    const replacement = flock.inheritPendingTexture(
                      originalMaterial,
                      originalMaterial.clone(modelId + '_material')
                    );
                    replacement.backFaceCulling = false;
                    return replacement;
                  }
                  return subMaterial;
                }
              );
            } else if (isDefaultMaterial(mergedMesh.material) && originalMaterial) {
              const newMat = flock.inheritPendingTexture(
                originalMaterial,
                originalMaterial.clone(modelId + '_material')
              );
              newMat.backFaceCulling = false;
              mergedMesh.material = newMat;
            }
          } else if (originalMaterial) {
            const newMat = flock.inheritPendingTexture(
              originalMaterial,
              originalMaterial.clone(modelId + '_material')
            );
            newMat.backFaceCulling = false;
            mergedMesh.material = newMat;
          }

          mergedMesh.createNormals(true);

          // Shapes are box-mapped when they are built, so re-projecting is the
          // same mapping over the merged bounds; models carry their own UVs and
          // must keep them.
          const allSourcesAreShapes = validMeshes.every((mesh) => !mesh.metadata?.modelName);
          if (
            allSourcesAreShapes &&
            materialHasTexture(mergedMesh.material) &&
            hasCollapsedUVTriangles(mergedMesh)
          ) {
            applyBoxProjectionUV(mergedMesh);
          }

          try {
            const physicsShape = new flock.BABYLON.PhysicsShapeMesh(mergedMesh, flock.scene);
            flock.applyPhysics(mergedMesh, physicsShape);
          } catch (e) {
            console.warn('Suppressed non-critical error:', e);
          }

          validMeshes.forEach((mesh) => {
            if (mesh !== mergedMesh) ghostOrDisposeCsgSource(mesh, originalIdentities);
          });

          return announceCsgResult(modelId);
        } else {
          return null;
        }
      })
    );
  },
  subtractMeshesMerge(modelId, baseMeshName, meshNames, options = {}) {
    const identity = resolveCsgModelIdentity(modelId, 'subtractMeshesMerge');
    if (!identity) return Promise.resolve(null);
    const { modelId: resolvedModelId, blockKey } = identity;
    modelId = resolvedModelId;
    const keepTools = options.keepTools === true;
    const api = 'subtractMeshesMerge';

    return new Promise((resolve) => {
      flock.whenModelReady(baseMeshName, (found) => {
        if (!flock.requireObject(found, { api, name: baseMeshName })) return resolve(null);
        const baseMesh = flock._standalone(found);
        let actualBase = baseMesh.metadata?.modelName
          ? flock._findFirstDescendantWithMaterial(baseMesh) || baseMesh
          : baseMesh;

        // Ensure base mesh has valid geometry for CSG
        actualBase = prepareMeshForCSG(actualBase);
        if (!actualBase) {
          console.warn('[subtractMeshesMerge] Base mesh has no valid geometry for CSG.');
          return resolve(null);
        }

        prepareSubtractTools(modelId, meshNames, blockKey, keepTools, api).then(
          ({ validMeshes, originalIdentities }) => {
            const inferredUvProjection =
              options.uvProjection === undefined && flock.toolMeshesUseTextures(validMeshes)
                ? 'auto'
                : options.uvProjection;
            const scene = baseMesh.getScene();
            const baseDuplicate =
              (baseMesh.metadata?.modelName && modelCloneForCSG(baseMesh, 'baseDuplicate')) ||
              cloneForCSG(actualBase, 'baseDuplicate');
            let outerCSG = csgFromMesh(baseDuplicate);
            const subtractDuplicates = [];

            validMeshes.forEach((mesh, meshIndex) => {
              const parts = collectMaterialMeshesDeep(mesh);

              // Check if mesh itself has valid geometry (e.g., manifold text meshes)
              const meshHasGeometry = mesh.getTotalVertices && mesh.getTotalVertices() > 0;

              if (parts.length > 0) {
                const isDonut =
                  mesh.name.toLowerCase().includes('donut') ||
                  mesh.metadata?.modelName?.toLowerCase().includes('donut');

                if (isDonut) {
                  parts.forEach((p, i) =>
                    subtractDuplicates.push(cloneForCSG(p, `temp_${meshIndex}_${i}`))
                  );
                } else if (mesh.metadata?.modelName) {
                  const unified = modelCloneForCSG(mesh, `temp_${meshIndex}`);
                  if (unified) subtractDuplicates.push(unified);
                } else {
                  const partClones = parts.map((p, i) => cloneForCSG(p, `temp_${meshIndex}_${i}`));
                  const unified =
                    partClones.length > 1
                      ? flock.BABYLON.Mesh.MergeMeshes(
                          partClones,
                          true,
                          true,
                          undefined,
                          false,
                          true
                        )
                      : partClones[0];
                  if (unified) subtractDuplicates.push(unified);
                }
              } else if (meshHasGeometry) {
                // Direct mesh without children (e.g., manifold text mesh)
                const clone = cloneForCSG(mesh, `direct_tool_${meshIndex}`);
                subtractDuplicates.push(clone);
              }
            });

            subtractDuplicates.forEach((m, idx) => {
              try {
                outerCSG = csgApply(outerCSG, 'subtract', m);
              } catch (e) {
                console.warn(`[subtractMeshesMerge] Subtraction ${idx} failed:`, e.message);
              }
            });

            let resultMesh;
            try {
              resultMesh = outerCSG.toMesh('resultMesh', scene, {
                centerMesh: false,
              });

              if (!resultMesh || resultMesh.getTotalVertices() === 0) {
                throw new Error('CSG produced empty mesh');
              }
            } catch (e) {
              flock.reportBlockError({
                key: 'csg_empty_result',
                api: 'subtractMeshesMerge',
                values: {
                  hint: 'CSG requires watertight (manifold) geometry; 3D text and merged meshes are typically non-manifold.',
                },
                error: e,
              });

              // Clean up any empty meshes
              flock.scene.meshes
                .filter((m) => m.name === 'resultMesh' && m.getTotalVertices() === 0)
                .forEach((m) => m.dispose());

              baseDuplicate.dispose();
              subtractDuplicates.forEach((m) => m.dispose());
              return resolve(null);
            } finally {
              outerCSG.dispose();
            }

            resultMesh.position.set(0, 0, 0);
            resultMesh.rotation.set(0, 0, 0);
            resultMesh.scaling.set(1, 1, 1);
            resultMesh.computeWorldMatrix(true);
            flock.applyResultMeshProperties(resultMesh, actualBase, modelId, blockKey, {
              forceReferenceMaterial: options.forceReferenceMaterial === true,
              flattenNonReferenceSubMaterials: options.flattenNonReferenceSubMaterials === true,
            });
            if (
              shouldApplyBoxProjection(resultMesh, {
                ...options,
                uvProjection: inferredUvProjection,
              })
            ) {
              applyBoxProjectionUV(resultMesh, options.uvScale);
            }

            baseDuplicate.dispose();
            subtractDuplicates.forEach((m) => m.dispose());
            if (keepTools) detachFromBase(baseMesh, validMeshes);
            ghostOrDisposeCsgSource(baseMesh);
            if (!keepTools) {
              validMeshes.forEach((m) => ghostOrDisposeCsgSource(m, originalIdentities));
            }
            resolve(announceCsgResult(modelId));
          }
        );
      });
    });
  },
  subtractMeshesIndividual(modelId, baseMeshName, meshNames, options = {}) {
    const identity = resolveCsgModelIdentity(modelId, 'subtractMeshesIndividual');
    if (!identity) return Promise.resolve(null);
    const { modelId: resolvedModelId, blockKey } = identity;
    modelId = resolvedModelId;
    const keepTools = options.keepTools === true;
    const keepAttributes = { stripAttributes: false };
    const api = 'subtractMeshesIndividual';

    return new Promise((resolve) => {
      flock.whenModelReady(baseMeshName, (found) => {
        if (!flock.requireObject(found, { api, name: baseMeshName })) return resolve(null);
        const baseMesh = flock._standalone(found);

        // Ensure base mesh has valid geometry for CSG
        const actualBase = prepareMeshForCSG(materialReferenceFor(baseMesh));
        if (!actualBase) {
          console.warn('[subtractMeshesIndividual] Base mesh has no valid geometry for CSG.');
          return resolve(null);
        }

        prepareSubtractTools(modelId, meshNames, blockKey, keepTools, api).then(
          ({ validMeshes, originalIdentities }) => {
            const inferredUvProjection =
              options.uvProjection === undefined && flock.toolMeshesUseTextures(validMeshes)
                ? 'auto'
                : options.uvProjection;
            const scene = baseMesh.getScene();
            let baseDuplicate =
              baseMesh.metadata?.modelName &&
              modelCloneForCSG(baseMesh, 'baseDuplicate', keepAttributes);
            if (!baseDuplicate) {
              baseDuplicate = actualBase.clone('baseDuplicate');
              baseDuplicate.setParent(null);
              baseDuplicate.position = actualBase.getAbsolutePosition().clone();
              baseDuplicate.rotationQuaternion = null;
              baseDuplicate.rotation = actualBase.absoluteRotationQuaternion
                ? actualBase.absoluteRotationQuaternion.toEulerAngles()
                : actualBase.rotation.clone();
              baseDuplicate.computeWorldMatrix(true);
            }

            let outerCSG = csgFromMesh(baseDuplicate);
            const allToolParts = [];
            validMeshes.forEach((mesh, meshIndex) => {
              if (mesh.metadata?.modelName) {
                const unified = modelCloneForCSG(mesh, `partDup_${meshIndex}`, keepAttributes);
                if (unified) allToolParts.push(unified);
                return;
              }
              collectMaterialMeshesDeep(mesh).forEach((p, i) => {
                allToolParts.push(cloneForCSG(p, `partDup_${meshIndex}_${i}`, keepAttributes));
              });
            });

            allToolParts.forEach((part) => {
              try {
                outerCSG = csgApply(outerCSG, 'subtract', part);
              } catch (e) {
                console.warn(e);
              }
            });

            let resultMesh;
            try {
              resultMesh = outerCSG.toMesh('resultMesh', scene, {
                centerMesh: false,
              });

              if (!resultMesh || resultMesh.getTotalVertices() === 0) {
                throw new Error('CSG produced empty mesh');
              }
            } catch (e) {
              flock.reportBlockError({
                key: 'csg_empty_result',
                api: 'subtractMeshesIndividual',
                values: {
                  hint: 'CSG requires watertight (manifold) geometry; 3D text and merged meshes are typically non-manifold.',
                },
                error: e,
              });

              // Clean up any empty meshes
              flock.scene.meshes
                .filter((m) => m.name === 'resultMesh' && m.getTotalVertices() === 0)
                .forEach((m) => m.dispose());

              baseDuplicate.dispose();
              allToolParts.forEach((t) => t.dispose());
              return resolve(null);
            } finally {
              outerCSG.dispose();
            }

            const localCenter = resultMesh.getBoundingInfo().boundingBox.center.clone();
            resultMesh.setPivotMatrix(
              flock.BABYLON.Matrix.Translation(localCenter.x, localCenter.y, localCenter.z),
              false
            );
            resultMesh.position.subtractInPlace(localCenter);
            resultMesh.computeWorldMatrix(true);
            flock.applyResultMeshProperties(resultMesh, actualBase, modelId, blockKey, {
              forceReferenceMaterial: options.forceReferenceMaterial === true,
              flattenNonReferenceSubMaterials: options.flattenNonReferenceSubMaterials === true,
            });
            if (
              shouldApplyBoxProjection(resultMesh, {
                ...options,
                uvProjection: inferredUvProjection,
              })
            ) {
              applyBoxProjectionUV(resultMesh, options.uvScale);
            }

            baseDuplicate.dispose();
            allToolParts.forEach((t) => t.dispose());
            if (keepTools) detachFromBase(baseMesh, validMeshes);
            ghostOrDisposeCsgSource(baseMesh);
            if (!keepTools) {
              validMeshes.forEach((m) => ghostOrDisposeCsgSource(m, originalIdentities));
            }
            resolve(announceCsgResult(modelId));
          }
        );
      });
    });
  },
  subtractMeshes(modelId, baseMeshName, meshNames, optionsOrApproach = 'merge') {
    meshNames = [meshNames].flat(Infinity);
    const options =
      optionsOrApproach && typeof optionsOrApproach === 'object' ? optionsOrApproach : {};
    const approach =
      typeof optionsOrApproach === 'string' ? optionsOrApproach : options.approach || 'merge';

    if (approach === 'individual') {
      return this.subtractMeshesIndividual(modelId, baseMeshName, meshNames, options);
    } else {
      return this.subtractMeshesMerge(modelId, baseMeshName, meshNames, options);
    }
  },
  embedMeshes(modelId, baseMeshName, meshNames, options = {}) {
    return this.subtractMeshes(modelId, baseMeshName, meshNames, { ...options, keepTools: true });
  },
  intersectMeshes(modelId, meshList) {
    meshList = [meshList].flat(Infinity);
    const identity = resolveCsgModelIdentity(modelId, 'intersectMeshes');
    if (!identity) return Promise.resolve(null);
    const { modelId: resolvedModelId, blockKey } = identity;
    modelId = resolvedModelId;

    return captureOriginalIdentities(meshList).then((originalIdentities) =>
      flock.prepareMeshes(modelId, meshList, blockKey, 'intersectMeshes').then((validMeshes) => {
        if (validMeshes.length) {
          const temporaries = [];
          const disposeTemporaries = () => temporaries.forEach((mesh) => mesh.dispose());

          // Ensure mesh has valid geometry for CSG
          const firstMesh = csgSourceFor(validMeshes[0], 'intersect_0', temporaries);
          if (!firstMesh) {
            console.warn('First mesh has no valid geometry for CSG intersect.');
            return null;
          }
          const referenceMesh = temporaries.includes(firstMesh)
            ? materialReferenceFor(validMeshes[0])
            : firstMesh;

          // Create the base CSG
          let baseCSG;
          try {
            baseCSG = csgFromMesh(firstMesh);
          } catch (e) {
            console.warn('[intersectMeshes] CSG2.FromMesh failed on first mesh:', e.message);
            console.warn(
              '[intersectMeshes] Note: CSG operations require watertight (manifold) geometry. 3D text and merged meshes are typically non-manifold.'
            );
            disposeTemporaries();
            return null;
          }

          // Intersect each subsequent mesh
          let csgFailed = false;
          validMeshes.slice(1).forEach((mesh, index) => {
            if (csgFailed) return;

            // Ensure mesh has valid geometry for CSG
            const source = csgSourceFor(mesh, `intersect_${index + 1}`, temporaries);
            if (!source) {
              console.warn('Skipping mesh with no valid geometry for CSG intersect.');
              return;
            }

            try {
              baseCSG = csgApply(baseCSG, 'intersect', source);
            } catch (e) {
              console.warn('[intersectMeshes] CSG intersect failed:', e.message);
              csgFailed = true;
            }
          });
          disposeTemporaries();

          if (csgFailed) {
            baseCSG.dispose();
            console.warn(
              '[intersectMeshes] Note: CSG operations require watertight (manifold) geometry.'
            );
            return null;
          }

          // Generate the resulting intersected mesh
          let intersectedMesh;
          try {
            intersectedMesh = baseCSG.toMesh('intersectedMesh', validMeshes[0].getScene(), {
              centerMesh: false,
              rebuildNormals: true,
            });

            if (!intersectedMesh || intersectedMesh.getTotalVertices() === 0) {
              throw new Error('CSG produced empty mesh');
            }
          } catch (e) {
            flock.reportBlockError({
              key: 'csg_empty_result',
              api: 'intersectMeshes',
              values: {
                hint: 'CSG requires watertight (manifold) geometry.',
              },
              error: e,
            });

            // Clean up any empty meshes
            flock.scene.meshes
              .filter((m) => m.name === 'intersectedMesh' && m.getTotalVertices() === 0)
              .forEach((m) => m.dispose());

            return null;
          } finally {
            baseCSG.dispose();
          }

          // Keep local origin aligned with mesh bounds while preserving world placement.
          recenterMeshLocalOrigin(intersectedMesh);

          // Apply properties to the resulting mesh
          flock.applyResultMeshProperties(intersectedMesh, referenceMesh, modelId, blockKey);

          validMeshes.forEach((mesh) => ghostOrDisposeCsgSource(mesh, originalIdentities));

          return announceCsgResult(modelId);
        } else {
          console.warn('No valid meshes to intersect.');
          return null;
        }
      })
    );
  },
  createHull(modelId, meshList) {
    meshList = [meshList].flat(Infinity);
    const identity = resolveCsgModelIdentity(modelId, 'createHull');
    if (!identity) return Promise.resolve(null);
    const { modelId: resolvedModelId, blockKey } = identity;
    modelId = resolvedModelId;

    return captureOriginalIdentities(meshList).then((originalIdentities) =>
      flock.prepareMeshes(modelId, meshList, blockKey, 'createHull').then((validMeshes) => {
        if (validMeshes.length) {
          // Calculate the combined bounding box centre
          let min = validMeshes[0].getBoundingInfo().boundingBox.minimumWorld.clone();
          let max = validMeshes[0].getBoundingInfo().boundingBox.maximumWorld.clone();

          validMeshes.forEach((mesh) => {
            const boundingInfo = mesh.getBoundingInfo();
            const meshMin = boundingInfo.boundingBox.minimumWorld;
            const meshMax = boundingInfo.boundingBox.maximumWorld;

            min = flock.BABYLON.Vector3.Minimize(min, meshMin);
            max = flock.BABYLON.Vector3.Maximize(max, meshMax);
          });

          const combinedCentre = min.add(max).scale(0.5);

          // Merge the valid meshes into a single mesh
          const sources = validMeshes
            .map((mesh, index) =>
              mesh.metadata?.modelName
                ? modelCloneForCSG(mesh, `hull_${index}`)
                : cloneForCSG(mesh, `hull_${index}`)
            )
            .filter(Boolean);
          const referenceMesh = materialReferenceFor(validMeshes[0]);

          normalizeMeshAttributesForMerge(sources, { logWarning: false });
          const mergedMesh = flock.BABYLON.Mesh.MergeMeshes(sources, false, true);
          sources.forEach((mesh) => mesh.dispose());

          if (!mergedMesh) {
            console.warn('Failed to merge meshes for hull creation.');
            return null;
          }

          // Offset the merged mesh to be locally centred
          mergedMesh.bakeTransformIntoVertices(
            flock.BABYLON.Matrix.Translation(
              -combinedCentre.x,
              -combinedCentre.y,
              -combinedCentre.z
            )
          );

          // Apply the material of the first mesh to the merged mesh
          mergedMesh.material = referenceMesh.material;

          // Create the convex hull physics aggregate
          const hullAggregate = new flock.BABYLON.PhysicsAggregate(
            mergedMesh,
            flock.BABYLON.PhysicsShapeType.CONVEX_HULL,
            { mass: 0 }, // Adjust mass based on use case
            flock.scene
          );

          // Create a debug mesh to visualize the convex hull
          const hullMesh = flock.hullMeshFromBody(hullAggregate.body);

          // Offset the debug mesh to the original world position
          hullMesh.position = combinedCentre;

          hullMesh.material = referenceMesh.material;

          // Apply properties to the resulting mesh
          flock.applyResultMeshProperties(hullMesh, referenceMesh, modelId, blockKey);
          // Dispose of original meshes after creating the hull
          validMeshes.forEach((mesh) => ghostOrDisposeCsgSource(mesh, originalIdentities));
          mergedMesh.dispose();

          return announceCsgResult(modelId);
        } else {
          console.warn('No valid meshes to create a hull.');
          return null;
        }
      })
    );
  },
  hullMeshFromBody(body) {
    const bodyInfoGeom = flock.hk.getBodyGeometry(body);
    const { positions, indices } = bodyInfoGeom;

    const hullMesh = new flock.BABYLON.Mesh('custom', flock.scene);
    indices.reverse();

    const vertexData = new flock.BABYLON.VertexData();
    vertexData.positions = positions;
    vertexData.indices = indices;

    vertexData.applyToMesh(hullMesh);

    return hullMesh;
  },
  async combineMeshes(modelId, { operation = 'merge', build = null, tools = null } = {}) {
    const parsed = flock._parseObjectId(modelId, 'combineMeshes');
    if (!parsed) return null;
    const [name, blockKey] = parsed;

    const parts = await collectCombineParts(build, blockKey);
    if (operation === 'subtract' || operation === 'embed') {
      const toolParts = await collectCombineParts(tools, blockKey);
      if (!parts.length) return null;
      const base =
        parts.length > 1 ? await this.mergeMeshes(`${name}_base__${blockKey}`, parts) : parts[0];
      if (!base) return null;
      return operation === 'embed'
        ? this.embedMeshes(modelId, base, toolParts)
        : this.subtractMeshes(modelId, base, toolParts);
    }

    const combines = { merge: 'mergeMeshes', intersect: 'intersectMeshes', hull: 'createHull' };
    const combine = Object.hasOwn(combines, operation) ? combines[operation] : null;
    if (!combine || !parts.length) return null;
    return this[combine](modelId, parts);
  },
  prepareMeshes(modelId, meshNames, blockId, api) {
    return Promise.all(
      meshNames.map((meshName) => {
        return new Promise((resolve) => {
          flock.whenModelReady(meshName, (found) => {
            const mesh =
              flock.requireObject(found, { api, name: meshName }) && flock._standalone(found);
            if (mesh) {
              mesh.name = modelId;
              mesh.metadata = mesh.metadata || {};
              mesh.metadata.blockKey = blockId;
              mesh.metadata.sectionOwner = flock._currentSection;
              resolve(mesh);
            } else {
              resolve(null);
            }
          });
        });
      })
    ).then((meshes) => meshes.filter((mesh) => mesh !== null));
  },
  applyResultMeshProperties(
    resultMesh,
    referenceMesh,
    modelId,
    blockId,
    { forceReferenceMaterial = false, flattenNonReferenceSubMaterials = false } = {}
  ) {
    // Copy transformation properties
    referenceMesh.material.backFaceCulling = false;

    resultMesh.name = modelId;
    resultMesh.metadata = resultMesh.metadata || {};
    resultMesh.metadata.blockKey = blockId;
    resultMesh.metadata.sectionOwner = flock._currentSection;

    // Apply physics
    flock.applyPhysics(resultMesh, new flock.BABYLON.PhysicsShapeMesh(resultMesh, flock.scene));

    // Log and replace default materials
    const isDefaultMaterial = (material) => {
      return (
        material instanceof flock.BABYLON.StandardMaterial && material.name === 'default material'
      );
    };

    const replaceMaterial = () => {
      return flock.inheritPendingTexture(
        referenceMesh.material,
        referenceMesh.material.clone('clonedMaterial')
      );
    };

    if (forceReferenceMaterial) {
      resultMesh.material = flock.inheritPendingTexture(
        referenceMesh.material,
        referenceMesh.material.clone('csgResultMaterial')
      );
      resultMesh.material.backFaceCulling = false;
      const textureName = String(
        flock.materialTexture(resultMesh.material)?.name || ''
      ).toLowerCase();
      const hasRenderableTexture =
        textureName && !textureName.endsWith('undefined') && !textureName.includes('none.png');
      if (!hasRenderableTexture && resultMesh.convertToFlatShadedMesh) {
        try {
          resultMesh.convertToFlatShadedMesh();
          resultMesh.computeWorldMatrix?.(true);
          resultMesh.refreshBoundingInfo?.();
        } catch {
          // Keep default shading if flat shading conversion fails
        }
      }
      return;
    }

    if (resultMesh.material) {
      if (resultMesh.material instanceof flock.BABYLON.MultiMaterial) {
        resultMesh.material.subMaterials = resultMesh.material.subMaterials.map((subMaterial) => {
          if (subMaterial && isDefaultMaterial(subMaterial)) {
            return replaceMaterial();
          }
          return subMaterial;
        });
      } else if (isDefaultMaterial(resultMesh.material)) {
        resultMesh.material = replaceMaterial();
        resultMesh.material.backFaceCulling = false;
      }
    } else {
      // No material assigned by CSG - copy from reference mesh
      resultMesh.material = flock.inheritPendingTexture(
        referenceMesh.material,
        referenceMesh.material.clone('csgResultMaterial')
      );
      resultMesh.material.backFaceCulling = false;
    }

    if (
      flattenNonReferenceSubMaterials &&
      resultMesh.material instanceof flock.BABYLON.MultiMaterial
    ) {
      const baseName = referenceMesh.material?.name;
      resultMesh.material.subMaterials = resultMesh.material.subMaterials.map((subMaterial) => {
        if (!subMaterial) return subMaterial;
        if (baseName && subMaterial.name === baseName) return subMaterial;

        if (typeof subMaterial.clone === 'function') {
          subMaterial = flock.inheritPendingTexture(
            subMaterial,
            subMaterial.clone(`${subMaterial.name}_csg`)
          );
        }

        if (subMaterial.diffuseColor) {
          subMaterial.emissiveColor = subMaterial.diffuseColor.scale(0.2);
        }
        subMaterial.disableLighting = false;
        if (subMaterial.specularColor) {
          subMaterial.specularColor = flock.BABYLON.Color3.Black();
        }
        subMaterial.backFaceCulling = false;
        return subMaterial;
      });
    }
  },
};

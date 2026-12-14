import { attachSockets, clampToRange, objectColliderShapes, TEXTURE_TILE_SIZE } from '../config.js';
import { driveBody, joinActiveDrives, teleportBodyToMesh } from './physics.js';
import {
  CUBE_POINTS,
  CUBE_FACES,
  topologyError,
  roundedShape,
  faceNormal,
  fitBox,
} from './freeformgeometry.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

const MIN_SIZE = 0.01;

function toDim(value, fallback) {
  if (value == null || value === '') return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(0, n) : fallback;
}

function toSides(value) {
  return clampToRange(Math.round(toDim(value, 24)), 'sides');
}

const TILING_PRIMITIVES = new Set([
  'Box',
  'Wedge',
  'Freeform',
  'Sphere',
  'Cylinder',
  'Capsule',
  'Plane',
  'Ring',
]);

function primitiveShape(mesh) {
  return mesh?.metadata?.shapeType || (mesh?.metadata?.shape === 'plane' ? 'Plane' : null);
}

function aroundFractions(positions, indices, include = () => true) {
  const count = positions.length / 3;
  const TWO_PI = Math.PI * 2;
  const angles = new Float64Array(count);
  const radii = new Float64Array(count);
  let maxRadius = 0;
  for (let i = 0; i < count; i++) {
    radii[i] = Math.hypot(positions[i * 3], positions[i * 3 + 2]);
    angles[i] = Math.atan2(positions[i * 3 + 2], positions[i * 3]);
    if (include(i)) maxRadius = Math.max(maxRadius, radii[i]);
  }
  const isPole = (i) => radii[i] <= maxRadius * 1e-4;

  let seamAngle = Math.PI;
  const seen = new Set();
  for (let i = 0; i < count; i++) {
    if (!include(i) || isPole(i)) continue;
    const key = [0, 1, 2].map((k) => Math.round(positions[i * 3 + k] * 1e4) || 0).join(',');
    if (seen.has(key)) {
      seamAngle = angles[i];
      break;
    }
    seen.add(key);
  }

  const fractions = new Float64Array(count).fill(NaN);
  const unresolved = [];
  const poles = [];
  for (let i = 0; i < count; i++) {
    if (!include(i)) continue;
    if (isPole(i)) {
      poles.push(i);
      continue;
    }
    const t = (((angles[i] - seamAngle) % TWO_PI) + TWO_PI) % TWO_PI;
    if (t < 1e-6 || TWO_PI - t < 1e-6) unresolved.push(i);
    else fractions[i] = t / TWO_PI;
  }

  const triangles = indices ?? Array.from({ length: count }, (_, i) => i);
  const neighbours = new Map([...unresolved, ...poles].map((i) => [i, []]));
  for (let t = 0; t + 2 < triangles.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const list = neighbours.get(triangles[t + k]);
      if (list) list.push(triangles[t + ((k + 1) % 3)], triangles[t + ((k + 2) % 3)]);
    }
  }
  const neighbourMean = (i) => {
    const known = neighbours.get(i).filter((j) => Number.isFinite(fractions[j]));
    return known.length ? known.reduce((sum, j) => sum + fractions[j], 0) / known.length : 0;
  };

  for (const i of unresolved) fractions[i] = neighbourMean(i) > 0.5 ? 1 : 0;
  for (const i of poles) fractions[i] = neighbourMean(i);
  return fractions;
}

const socketsBySkinnedMesh = new WeakMap();

const LEGACY_FOLLOW_SIDES = { TOP: 'on_top', CENTER: 'center', BOTTOM: 'at' };

// Follow ignores rotation: points come from world bounds, not the object's own axes.
function followPoint(mesh, side, face) {
  if (side !== 'center' && side !== 'on_top') {
    const anchor = flock._getAnchor(mesh);
    return new flock.BABYLON.Vector3(anchor.x, anchor.y, anchor.z);
  }
  mesh.computeWorldMatrix(true);
  const { min, max } =
    mesh.getTotalVertices() > 0
      ? {
          min: mesh.getBoundingInfo().boundingBox.minimumWorld,
          max: mesh.getBoundingInfo().boundingBox.maximumWorld,
        }
      : mesh.getHierarchyBoundingVectors(true);
  const point = min.add(max).scale(0.5);
  if (side === 'on_top') point.y = face === 'top' ? max.y : min.y;
  return point;
}

function endFollow(followerMesh) {
  const end = followerMesh._endFollow;
  followerMesh._endFollow = null;
  followerMesh._followObserver = null;
  end?.();
}

function skinnedMeshOf(target) {
  return target.skeleton ? target : target.getChildMeshes().find((mesh) => mesh.skeleton);
}

function boneNamed(skeleton, name) {
  return skeleton.bones[skeleton.getBoneIndexByName(name)] ?? null;
}

function socketSpecsFor(target) {
  return target.metadata?.modelName?.startsWith('Character')
    ? attachSockets.block
    : attachSockets.mixamo;
}

function authoredSocket(target, logicalName) {
  const name = `Socket_${logicalName}`;
  return target.getDescendants(false).find((node) => node.name === name) ?? null;
}

function buildSocket(target, skinned, logicalName, spec) {
  const B = flock.BABYLON;
  const skeleton = skinned.skeleton;
  const bone = boneNamed(skeleton, spec.bone);
  if (!bone) return null;

  const skinnedToTarget = skinned
    .computeWorldMatrix(true)
    .multiply(target.computeWorldMatrix(true).clone().invert());
  const restInTarget = (b) =>
    b.getAbsoluteInverseBindMatrix().clone().invert().multiply(skinnedToTarget);

  const originBones = [spec.origin ?? spec.bone]
    .flat()
    .map((name) => boneNamed(skeleton, name))
    .filter(Boolean);
  const origin = originBones
    .reduce((sum, b) => sum.addInPlace(restInTarget(b).getTranslation()), B.Vector3.Zero())
    .scaleInPlace(1 / originBones.length);

  const [rx, ry, rz] = (spec.rotation ?? [0, 0, 0]).map((deg) => B.Tools.ToRadians(deg));
  const socketInTarget = B.Matrix.Translation(...(spec.offset ?? [0, 0, 0]))
    .multiply(B.Quaternion.FromEulerAngles(rx, ry, rz).toRotationMatrix(new B.Matrix()))
    .multiply(B.Matrix.Translation(origin.x, origin.y, origin.z));

  const socket = new B.TransformNode(`${target.name}_socket_${logicalName}`, flock.scene);
  socket.rotationQuaternion = new B.Quaternion();
  socketInTarget
    .multiply(restInTarget(bone).invert())
    .decompose(socket.scaling, socket.rotationQuaternion, socket.position);
  socket.attachToBone(bone, skinned);
  return socket;
}

function characterSocket(target, logicalName, spec) {
  const authored = authoredSocket(target, logicalName);
  if (authored) return authored;

  const skinned = skinnedMeshOf(target);
  if (!skinned || !spec) return null;

  let sockets = socketsBySkinnedMesh.get(skinned);
  if (!sockets) {
    sockets = new Map();
    socketsBySkinnedMesh.set(skinned, sockets);
    skinned.onDisposeObservable.addOnce(() => sockets.forEach((socket) => socket.dispose(true)));
  }
  const existing = sockets.get(logicalName);
  if (existing && !existing.isDisposed()) return existing;

  const socket = buildSocket(target, skinned, logicalName, spec);
  if (socket) sockets.set(logicalName, socket);
  return socket;
}

function restOnSocket(mesh, socket, baseY) {
  const toSocket = socket.computeWorldMatrix(true).clone().invert();
  mesh.computeWorldMatrix(true);
  const parts = [mesh, ...mesh.getChildMeshes(false)].filter(
    (part) => part.getTotalVertices?.() > 0
  );
  let lowest = Infinity;
  for (const part of parts) {
    part.computeWorldMatrix(true);
    for (const corner of part.getBoundingInfo().boundingBox.vectorsWorld) {
      lowest = Math.min(lowest, flock.BABYLON.Vector3.TransformCoordinates(corner, toSocket).y);
    }
  }
  if (Number.isFinite(lowest)) mesh.position.y += baseY - lowest;
}

// Group shells have no body of their own, so their members' bodies must go too.
function removeAttachedPhysics(root) {
  const M = flock.BABYLON.PhysicsMotionType;
  const motionTypeNames = {
    [M.STATIC]: 'STATIC',
    [M.ANIMATED]: 'ANIMATED',
    [M.DYNAMIC]: 'DYNAMIC',
  };
  [root, ...root.getChildMeshes(false)].forEach((mesh) => {
    const pending = mesh._pendingBody && mesh.metadata?.physicsType !== 'NONE';
    if ((!mesh.physics && !pending) || mesh.metadata?.isGhost) return;
    (mesh.metadata ||= {})._preAttachPhysicsType =
      mesh.metadata.physicsType || motionTypeNames[mesh.physics?.getMotionType?.()] || 'STATIC';
    flock.setPhysicsForMesh(mesh, 'NONE');
  });
}

function restoreAttachedPhysics(root) {
  [root, ...root.getChildMeshes(false)].forEach((mesh) => {
    const physicsType = mesh.metadata?._preAttachPhysicsType;
    if (!physicsType) return;
    delete mesh.metadata._preAttachPhysicsType;
    mesh.computeWorldMatrix(true);
    flock.setPhysicsForMesh(mesh, physicsType);
  });
}

// Members joining or leaving an attached group after attach would otherwise
// keep pushing the character, or be missed by drop.
function syncAttachedPhysics(mesh) {
  for (let node = mesh; node; node = node.parent) {
    if (node.metadata?._attachedTargetName) {
      removeAttachedPhysics(mesh);
      return;
    }
  }
  restoreAttachedPhysics(mesh);
}

function attachToCharacter(api, meshToAttach, targetMesh, logicalName, specFor, { x, y, z }) {
  return new Promise((resolve) => {
    flock.whenModelReady(targetMesh, (targetMeshInstance) => {
      flock.whenModelReady(meshToAttach, (meshToAttachInstance) => {
        if (
          !flock.requireMesh(targetMeshInstance, { api, name: targetMesh }) ||
          !flock.requireMesh(meshToAttachInstance, { api, name: meshToAttach })
        ) {
          resolve();
          return;
        }
        const spec = specFor(targetMeshInstance);
        const socket = characterSocket(targetMeshInstance, logicalName, spec);
        if (!socket) {
          resolve();
          return;
        }

        const alreadyAttached = !!meshToAttachInstance.metadata?._attachedTargetName;
        if (!alreadyAttached) {
          const rotation = new flock.BABYLON.Quaternion();
          meshToAttachInstance.getWorldMatrix(true).decompose(undefined, rotation);
          (meshToAttachInstance.metadata ||= {})._preAttachWorldRotation = rotation;
          removeAttachedPhysics(meshToAttachInstance);
        }

        if (meshToAttachInstance._transformToBoneReferal) meshToAttachInstance.detachFromBone();
        meshToAttachInstance.parent = socket;
        meshToAttachInstance.rotationQuaternion = flock.BABYLON.Quaternion.Identity();
        meshToAttachInstance.position = new flock.BABYLON.Vector3(x, y, z);
        if (spec?.restOnBase) restOnSocket(meshToAttachInstance, socket, Number(y || 0));
        meshToAttachInstance.computeWorldMatrix(true);

        meshToAttachInstance.metadata._attachedBoneName = logicalName;
        meshToAttachInstance.metadata._attachedTargetName = targetMesh;
        meshToAttachInstance.metadata._attachedOffset = { x, y, z };

        (targetMeshInstance.metadata ||= {})._boneAttachments = (
          targetMeshInstance.metadata._boneAttachments || []
        ).filter((e) => e.meshName !== meshToAttach);
        targetMeshInstance.metadata._boneAttachments.push({
          meshName: meshToAttach,
          boneName: logicalName,
          offset: { x, y, z },
        });

        flock._applyXRViewVisibility?.();
        flock._syncTeleportMeshHierarchy?.(meshToAttachInstance);
        resolve();
      });
    });
  });
}

const isGroupNode = (node) => node?.metadata?.shapeType === 'Group';

function attachToParent(parentModelName, childModelName, api, { keepOwnParent = false } = {}) {
  if (Array.isArray(childModelName)) {
    return Promise.all(
      childModelName.map((child) => attachToParent(parentModelName, child, api, { keepOwnParent }))
    ).then(() => {});
  }
  const attached = new Promise((resolve) => {
    flock.whenModelReady(parentModelName, (parentMesh) => {
      flock.whenModelReady(childModelName, (childMesh) => {
        if (
          !flock.requireMesh(parentMesh, { api, name: parentModelName }) ||
          !flock.requireMesh(childMesh, { api, name: childModelName })
        ) {
          resolve();
          return;
        }
        const oldParent = childMesh.parent;
        if (keepOwnParent && oldParent && oldParent !== parentMesh && !isGroupNode(oldParent)) {
          resolve();
          return;
        }
        childMesh.setParent(parentMesh);
        if (oldParent !== parentMesh) joinActiveDrives(childMesh);
        syncAttachedPhysics(childMesh);

        if (isGroupNode(parentMesh)) flock.recomputeGroupGeometry(parentMesh);
        if (oldParent !== parentMesh && isGroupNode(oldParent) && !oldParent.isDisposed()) {
          flock.recomputeGroupGeometry(oldParent);
        }

        resolve();
      });
    });
  });
  flock._trackPendingChild(parentModelName, attached);
  return attached;
}

export const flockMesh = {
  createCapsuleFromBoundingBox(mesh, scene) {
    const CAPSULE_DEGENERATE_EPSILON = 0.01;

    mesh.computeWorldMatrix(true);
    const boundingInfo = mesh.getBoundingInfo();

    // Use LOCAL bounding box coordinates
    const localMin = boundingInfo.boundingBox.minimum;
    const localMax = boundingInfo.boundingBox.maximum;

    // Apply the mesh's scaling to get actual dimensions
    const height = (localMax.y - localMin.y) * Math.abs(mesh.scaling.y);
    const width = (localMax.x - localMin.x) * Math.abs(mesh.scaling.x);
    const depth = (localMax.z - localMin.z) * Math.abs(mesh.scaling.z);

    const radius = Math.min(width, depth) / 2;

    // Shrink the capsule vertically to allow intersections
    const shrinkAmount = 0.01;
    const adjustedHeight = Math.max(0, height - shrinkAmount);

    // Use raw height for fallback decision, clamped height for capsule segment construction
    const rawCylinderHeight = adjustedHeight - 2 * radius;
    const cylinderHeight = Math.max(0, rawCylinderHeight);

    // Center in LOCAL space
    const localCenter = new flock.BABYLON.Vector3(
      (localMin.x + localMax.x) / 2,
      (localMin.y + localMax.y) / 2,
      (localMin.z + localMax.z) / 2
    ).multiplyInPlace(mesh.scaling);

    const segmentStart = new flock.BABYLON.Vector3(
      localCenter.x,
      localCenter.y - cylinderHeight / 2,
      localCenter.z
    );
    const segmentEnd = new flock.BABYLON.Vector3(
      localCenter.x,
      localCenter.y + cylinderHeight / 2,
      localCenter.z
    );

    let shape;
    if (rawCylinderHeight <= CAPSULE_DEGENERATE_EPSILON) {
      const cylinderStart = new flock.BABYLON.Vector3(
        localCenter.x,
        localCenter.y - adjustedHeight / 2,
        localCenter.z
      );
      const cylinderEnd = new flock.BABYLON.Vector3(
        localCenter.x,
        localCenter.y + adjustedHeight / 2,
        localCenter.z
      );

      shape = new flock.BABYLON.PhysicsShapeCylinder(cylinderStart, cylinderEnd, radius, scene);
    } else {
      shape = new flock.BABYLON.PhysicsShapeCapsule(segmentStart, segmentEnd, radius, scene);
    }

    if (!mesh.metadata) mesh.metadata = {};
    mesh.metadata.physicsCapsule = {
      radius,
      height: adjustedHeight,
      baseY: localCenter.y - adjustedHeight / 2,
      localCenter,
    };

    return shape;
  },
  createBoxFromBoundingBox(mesh, scene) {
    mesh.computeWorldMatrix(true);
    const boundingInfo = mesh.getBoundingInfo();
    const localMin = boundingInfo.boundingBox.minimum;
    const localMax = boundingInfo.boundingBox.maximum;

    const width = (localMax.x - localMin.x) * Math.abs(mesh.scaling.x);
    const height = (localMax.y - localMin.y) * Math.abs(mesh.scaling.y);
    const depth = (localMax.z - localMin.z) * Math.abs(mesh.scaling.z);

    const localCenter = new flock.BABYLON.Vector3(
      (localMin.x + localMax.x) / 2,
      (localMin.y + localMax.y) / 2,
      (localMin.z + localMax.z) / 2
    ).multiplyInPlace(mesh.scaling);

    return new flock.BABYLON.PhysicsShapeBox(
      localCenter,
      flock.BABYLON.Quaternion.Identity(),
      new flock.BABYLON.Vector3(width, height, depth),
      scene
    );
  },
  // A freeform's box is fitted to the surface it draws, and may lie at an
  // angle, so a diagonal plank gets a plank-shaped box rather than a big
  // square one around it.
  createFreeformBox(mesh, scene) {
    const B = flock.BABYLON;
    const positions = mesh.getVerticesData(B.VertexBuffer.PositionKind) ?? [];
    if (!positions.length) return flock.createBoxFromBoundingBox(mesh, scene);
    const { x: sx, y: sy, z: sz } = mesh.scaling;
    const points = [];
    for (let i = 0; i < positions.length; i += 3) {
      points.push([positions[i] * sx, positions[i + 1] * sy, positions[i + 2] * sz]);
    }
    const { freeformPoints, freeformFaces } = mesh.metadata ?? {};
    const normals = freeformFaces?.map((face) => faceNormal(freeformPoints, face)) ?? [];
    const { centre, axes, size } = fitBox(points, normals);
    const [xAxis, yAxis, zAxis] = axes.map((axis) => B.Vector3.FromArray(axis));
    const frame = new B.Matrix();
    B.Matrix.FromXYZAxesToRef(xAxis, yAxis, zAxis, frame);
    return new B.PhysicsShapeBox(
      B.Vector3.FromArray(centre),
      B.Quaternion.FromRotationMatrix(frame),
      B.Vector3.FromArray(size),
      scene
    );
  },
  createSphereFromBoundingBox(mesh, scene) {
    mesh.computeWorldMatrix(true);
    const boundingInfo = mesh.getBoundingInfo();
    const localMin = boundingInfo.boundingBox.minimum;
    const localMax = boundingInfo.boundingBox.maximum;

    const width = (localMax.x - localMin.x) * Math.abs(mesh.scaling.x);
    const height = (localMax.y - localMin.y) * Math.abs(mesh.scaling.y);
    const depth = (localMax.z - localMin.z) * Math.abs(mesh.scaling.z);

    const localCenter = new flock.BABYLON.Vector3(
      (localMin.x + localMax.x) / 2,
      (localMin.y + localMax.y) / 2,
      (localMin.z + localMax.z) / 2
    ).multiplyInPlace(mesh.scaling);

    return new flock.BABYLON.PhysicsShapeSphere(
      localCenter,
      Math.max(width, height, depth) / 2,
      scene
    );
  },
  createCylinderFromBoundingBox(mesh, scene) {
    mesh.computeWorldMatrix(true);
    const boundingInfo = mesh.getBoundingInfo();
    const localMin = boundingInfo.boundingBox.minimum;
    const localMax = boundingInfo.boundingBox.maximum;

    const width = (localMax.x - localMin.x) * Math.abs(mesh.scaling.x);
    const height = (localMax.y - localMin.y) * Math.abs(mesh.scaling.y);
    const depth = (localMax.z - localMin.z) * Math.abs(mesh.scaling.z);

    const localCenter = new flock.BABYLON.Vector3(
      (localMin.x + localMax.x) / 2,
      (localMin.y + localMax.y) / 2,
      (localMin.z + localMax.z) / 2
    ).multiplyInPlace(mesh.scaling);

    return new flock.BABYLON.PhysicsShapeCylinder(
      new flock.BABYLON.Vector3(localCenter.x, localCenter.y - height / 2, localCenter.z),
      new flock.BABYLON.Vector3(localCenter.x, localCenter.y + height / 2, localCenter.z),
      Math.max(width, depth) / 2,
      scene
    );
  },
  createHorizontalCapsuleFromBoundingBox(mesh, scene, yOffsetFactor = 0) {
    // Get dimensions from the current vertical capsule
    let radius, height, localCenter, baseY;

    const physicsMesh = mesh.physics ? mesh : mesh.parent?.physics ? mesh.parent : null;

    if (physicsMesh?.physics?.shape instanceof flock.BABYLON.PhysicsShapeCapsule) {
      const currentShape = physicsMesh.physics.shape;
      if (currentShape.pointA && currentShape.pointB && currentShape.radius !== undefined) {
        const cylinderLength = flock.BABYLON.Vector3.Distance(
          currentShape.pointA,
          currentShape.pointB
        );
        radius = currentShape.radius;
        height = cylinderLength + 2 * radius;
        const centerY = (currentShape.pointA.y + currentShape.pointB.y) / 2 || 0;
        baseY = centerY - radius;
      }
    }

    const capsuleMetadata = mesh.metadata?.physicsCapsule || physicsMesh?.metadata?.physicsCapsule;
    if (!radius || !height) {
      if (capsuleMetadata) {
        radius = capsuleMetadata.radius;
        height = capsuleMetadata.height;
        localCenter = capsuleMetadata.localCenter;
        baseY = capsuleMetadata.baseY;
      } else {
        mesh.computeWorldMatrix(true);
        const boundingInfo = mesh.getBoundingInfo();
        const bb = boundingInfo.boundingBox;

        const localMin = bb.minimum;
        const localMax = bb.maximum;

        height = (localMax.y - localMin.y) * Math.abs(mesh.scaling.y);
        const width = (localMax.x - localMin.x) * Math.abs(mesh.scaling.x);
        const depth = (localMax.z - localMin.z) * Math.abs(mesh.scaling.z);
        radius = Math.min(width, depth) / 2;

        localCenter = bb.center.multiply(mesh.scaling);
        baseY = localCenter.y - height / 2;

        mesh.metadata = mesh.metadata || {};
        mesh.metadata.physicsCapsule = {
          radius,
          height,
          localCenter,
          baseY,
        };
      }
    }

    if (!localCenter) {
      mesh.computeWorldMatrix(true);
      const boundingInfo = mesh.getBoundingInfo();
      localCenter = boundingInfo.boundingBox.center.multiply(mesh.scaling);
    }

    if (baseY === undefined) {
      baseY = localCenter.y - height / 2;
    }

    // Create horizontal capsule with same dimensions as vertical, rotated along Z-axis
    const cylinderLength = Math.max(0, height - 2 * radius);

    // Calculate Y offset relative to mesh height
    const yOffset = yOffsetFactor * height;
    const centerY = baseY + radius + yOffset;

    const segmentStart = new flock.BABYLON.Vector3(
      localCenter.x,
      centerY,
      localCenter.z - cylinderLength / 2
    );
    const segmentEnd = new flock.BABYLON.Vector3(
      localCenter.x,
      centerY,
      localCenter.z + cylinderLength / 2
    );

    let shape;
    if (cylinderLength <= 0) {
      const cylinderStart = new flock.BABYLON.Vector3(
        localCenter.x,
        localCenter.y - height / 2,
        localCenter.z
      );
      const cylinderEnd = new flock.BABYLON.Vector3(
        localCenter.x,
        localCenter.y + height / 2,
        localCenter.z
      );
      shape = new flock.BABYLON.PhysicsShapeCylinder(cylinderStart, cylinderEnd, radius, scene);
      /*console.warn(
        "[Physics Capsule Debug] Capsule degenerated to sphere; using cylinder fallback",
        {
          meshName: mesh.name,
          meshId: mesh.id,
          height,
          radius,
        },
      );*/
    } else {
      shape = new flock.BABYLON.PhysicsShapeCapsule(segmentStart, segmentEnd, radius, scene);
    }

    return shape;
  },
  // backRatio: signed fraction of mesh size along the chosen axis (e.g., 0.25 = 25% back; -0.25 = 25% forward)
  createSittingCapsuleFromSkeleton(mesh, scene) {
    const nodes = mesh.getDescendants(false);
    const find = (name) => nodes.find((n) => n.name.endsWith(`:${name}`));
    const joints = ['Hips', 'LeftUpLeg', 'LeftLeg', 'LeftFoot'].map(find);
    if (joints.some((j) => !j)) return null;

    mesh.computeWorldMatrix(true);
    const origin = mesh.getAbsolutePosition();
    const inverseRotation = (
      mesh.rotationQuaternion ?? flock.BABYLON.Quaternion.FromEulerVector(mesh.rotation)
    )
      .clone()
      .invert();
    const [hips, upLeg, knee, foot] = joints.map((n) => {
      n.computeWorldMatrix(true);
      return n.getAbsolutePosition().subtract(origin).applyRotationQuaternion(inverseRotation);
    });

    const legLength =
      flock.BABYLON.Vector3.Distance(upLeg, knee) + flock.BABYLON.Vector3.Distance(knee, foot);
    if (!(legLength > 1e-4)) return null;

    const bb = mesh.getBoundingInfo().boundingBox;
    const scaleY = Math.abs(mesh.scaling.y);
    const radius = legLength * 0.5;
    const bottom = bb.minimum.y * scaleY + legLength * 0.71;
    const top = Math.max(bottom + 2 * radius + 1e-3, bb.maximum.y * scaleY - legLength * 0.42);
    const z = hips.z + legLength * 0.68;

    return new flock.BABYLON.PhysicsShapeCapsule(
      new flock.BABYLON.Vector3(hips.x, bottom + radius, z),
      new flock.BABYLON.Vector3(hips.x, top - radius, z),
      radius,
      scene
    );
  },
  createSittingCapsuleFromBoundingBox(mesh, scene, { backRatio = -1, axis = 'z' } = {}) {
    const skeletonShape = flock.createSittingCapsuleFromSkeleton(mesh, scene);
    if (skeletonShape) return skeletonShape;

    mesh.computeWorldMatrix(true);

    const boundingInfo = mesh.getBoundingInfo();
    const bb = boundingInfo.boundingBox;

    // Local-space extents
    const localMin = bb.minimum;
    const localMax = bb.maximum;

    const localHeight = localMax.y - localMin.y;
    const localWidth = localMax.x - localMin.x;
    const localDepth = localMax.z - localMin.z;

    // Capsule sizing for sitting pose
    const radius = Math.max(1e-5, Math.min(localWidth, localDepth) * 0.5);
    const targetHeight = Math.max(0, localHeight * 0.65);
    const cylinderHeight = Math.max(0, targetHeight - 2 * radius);
    const halfCylinder = cylinderHeight * 0.5;

    // Base center in LOCAL space
    const centerLocal = bb.center.clone();

    // Small upward nudge
    const centerYOffset = localHeight * 0.02;

    // Signed backward/forward offset relative to mesh size on chosen axis
    const sizeAlongAxis = axis === 'x' ? localWidth : localDepth;
    const signedUnits = backRatio * sizeAlongAxis; // negative values move the other way

    const offsetX = axis === 'x' ? -signedUnits : 0; // "-signedUnits" so positive backRatio = move toward local -axis
    const offsetZ = axis === 'z' ? -signedUnits : 0;

    const segmentStart = new flock.BABYLON.Vector3(
      centerLocal.x + offsetX,
      centerLocal.y + centerYOffset - halfCylinder,
      centerLocal.z + offsetZ
    );

    const segmentEnd = new flock.BABYLON.Vector3(
      centerLocal.x + offsetX,
      centerLocal.y + centerYOffset + halfCylinder,
      centerLocal.z + offsetZ
    );

    if (segmentStart.equals(segmentEnd)) {
      segmentEnd.y += 1e-3; // guard against degenerate segment
    }

    return new flock.BABYLON.PhysicsShapeCapsule(segmentStart, segmentEnd, radius, scene);
  },

  coerceToMaterialIfNeeded(spec) {
    // Already a Babylon Material?
    if (spec && typeof spec === 'object' && typeof spec.getClassName === 'function') {
      return spec;
    }
    // Plain spec like { materialName, color, alpha } → build it
    if (spec && typeof spec === 'object' && !Array.isArray(spec) && spec.materialName) {
      return flock.createMaterial(spec);
    }
    return null;
  },

  initializeMesh(
    mesh,
    position,
    color,
    shapeType,
    alpha = 1,
    applyColor = true,
    { rotation = null } = {}
  ) {
    const px = Array.isArray(position) ? position[0] : (position?.x ?? 0);
    const py = Array.isArray(position) ? position[1] : (position?.y ?? 0);
    const pz = Array.isArray(position) ? position[2] : (position?.z ?? 0);
    const groundLevelSentinel = -999999;
    const numericY = typeof py === 'string' ? Number(py) : py;
    const shouldResolveGroundLevel = py === '__ground__level__' || numericY === groundLevelSentinel;
    const resolvedY = shouldResolveGroundLevel ? flock.getGroundLevelAt(px, pz) : py;

    flock.setBlockPositionOnMesh(mesh, {
      x: px,
      y: resolvedY,
      z: pz,
      useY: true,
    });

    mesh.metadata = { ...(mesh.metadata || {}), shapeType };
    mesh.metadata.blockKey = mesh.name;
    mesh.metadata.sectionOwner = flock._currentSection;

    if (rotation) flock._applyInitialTransform(mesh, { position, rotation });

    if (applyColor) {
      const colorInput = Array.isArray(color) ? color.flat() : color;
      flock.applyMaterialToHierarchy(mesh, colorInput, {
        applyColor: true,
        blockKey: mesh.metadata.blockKey,
        alpha,
      });
    }

    if (color?.__prefabSlot !== undefined) mesh.metadata.prefabMaterialIndex = color.__prefabSlot;
    mesh.metadata.sharedMaterial = !applyColor;
    mesh.isVisible = true;
    mesh.setEnabled(true);

    // Receive shadows by default; harmless until a ShadowGenerator exists.
    mesh.receiveShadows = true;

    if (alpha > 0 && mesh.material) {
      flock.setDepthPrePass(mesh.material, true);
    }

    mesh.metadata.sharedGeometry = true;

    if (shouldResolveGroundLevel && !flock._isGroundReady() && !rotation) {
      flock.waitForGroundReady().then(() => {
        const groundY = flock.getGroundLevelAt(px, pz);
        flock.setBlockPositionOnMesh(mesh, {
          x: px,
          y: groundY,
          z: pz,
          useY: true,
        });
        if (mesh.physics) {
          mesh.physics.setTargetTransform(mesh.position, mesh.rotationQuaternion);
        }
        mesh.computeWorldMatrix(true);
      });
    }
  },

  // 1 tile = `texturePhysicalSize` world units
  // Sets edge-aligned, per-face planar UVs for a bSox so the pattern has constant physical size.
  // Works for non-cubes (width ≠ height ≠ depth). Keeps seams consistent by flipping some faces.
  setSizeBasedBoxUVs(
    mesh,
    width,
    height,
    depth,
    texturePhysicalSize = TEXTURE_TILE_SIZE,
    scale = null
  ) {
    // Ensure we can read/write UVs
    const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
    const normals = mesh.getVerticesData(flock.BABYLON.VertexBuffer.NormalKind);
    let uvs = mesh.getVerticesData(flock.BABYLON.VertexBuffer.UVKind);
    if (!positions || !normals) return;
    if (!uvs) uvs = new Float32Array((positions.length / 3) * 2);

    // Optional per-axis scale: lets the live scale gizmo re-tile against the
    // mesh's *scaled* (world) size while the local geometry stays at creation
    // size, so textures keep a constant physical tile size instead of stretching.
    const sx = scale ? Math.abs(scale.x) : 1;
    const sy = scale ? Math.abs(scale.y) : 1;
    const sz = scale ? Math.abs(scale.z) : 1;

    // Compute local-space AABB to align tiles to edges (not the centre).
    // This makes (min edge) map to UV 0, so every face starts on a tile boundary.
    let minX = +Infinity,
      maxX = -Infinity;
    let minY = +Infinity,
      maxY = -Infinity;
    let minZ = +Infinity,
      maxZ = -Infinity;
    for (let i = 0; i < positions.length; i += 3) {
      const x = positions[i],
        y = positions[i + 1],
        z = positions[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    // Fallback to provided sizes if the geometry AABB is degenerate
    const spanX = Number.isFinite(minX) && Number.isFinite(maxX) ? maxX - minX : width;
    const spanZ = Number.isFinite(minZ) && Number.isFinite(maxZ) ? maxZ - minZ : depth;

    // Scale factor: converts world/local distance → UV repeats
    // 1 tile per `texturePhysicalSize` units. Fold in the per-axis mesh scale
    // so the tile size is measured in world units.
    const invTile = 1 / texturePhysicalSize;
    const fx = invTile * sx;
    const fy = invTile * sy;
    const fz = invTile * sz;

    // Assign per-vertex UVs based on dominant normal (face detection).
    // Orientation choices below keep seams continuous:
    // - Front (+Z):   U=X increasing +, V=Y increasing +
    // - Back  (-Z):   U=X flipped,      V=Y increasing +
    // - Right (+X):   U=Z flipped,      V=Y increasing +
    // - Left  (-X):   U=Z increasing +, V=Y increasing +
    // - Top   (+Y):   U=X increasing +, V=Z flipped
    // - Bottom(-Y):   U=X increasing +, V=Z increasing +
    for (let i = 0, vi = 0; i < positions.length; i += 3, vi += 2) {
      const nx = normals[i],
        ny = normals[i + 1],
        nz = normals[i + 2];
      const x = positions[i],
        y = positions[i + 1],
        z = positions[i + 2];

      // Decide which axis the face is aligned to
      const ax = Math.abs(nx),
        ay = Math.abs(ny),
        az = Math.abs(nz);

      let u, v;

      if (az >= ax && az >= ay) {
        // Z faces (front/back) → map X × Y
        // edge-aligned: subtract min edge so 0 at the border
        const uRaw = (x - minX) * fx; // 0..spanX*sx/texturePhysicalSize
        const vRaw = (y - minY) * fy; // 0..spanY*sy/texturePhysicalSize
        if (nz >= 0) {
          // Front (+Z): no flip
          u = uRaw;
          v = vRaw;
        } else {
          // Back (-Z): flip U to keep seam continuity
          u = spanX * fx - uRaw;
          v = vRaw;
        }
      } else if (ax >= ay && ax >= az) {
        // X faces (left/right) → map Z × Y
        const uRaw = (z - minZ) * fz; // 0..spanZ*sz/texturePhysicalSize
        const vRaw = (y - minY) * fy; // 0..spanY*sy/texturePhysicalSize
        if (nx >= 0) {
          // Right (+X): flip U so front-right edge matches
          u = spanZ * fz - uRaw;
          v = vRaw;
        } else {
          // Left (-X): no flip
          u = uRaw;
          v = vRaw;
        }
      } else {
        // Y faces (top/bottom) → map X × Z
        const uRaw = (x - minX) * fx; // 0..spanX*sx/texturePhysicalSize
        const vRaw = (z - minZ) * fz; // 0..spanZ*sz/texturePhysicalSize
        if (ny >= 0) {
          // Top (+Y): flip V so front-top edge matches
          u = uRaw;
          v = spanZ * fz - vRaw;
        } else {
          // Bottom (-Y): no flip
          u = uRaw;
          v = vRaw;
        }
      }

      uvs[vi] = u;
      uvs[vi + 1] = v;
    }

    // Apply updated UVs
    mesh.setVerticesData(flock.BABYLON.VertexBuffer.UVKind, uvs, true);
  },
  setSphereUVs(mesh, diameter, texturePhysicalSize = TEXTURE_TILE_SIZE, scale = null) {
    const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
    const uvs =
      mesh.getVerticesData(flock.BABYLON.VertexBuffer.UVKind) ||
      new Array((positions.length / 3) * 2).fill(0);

    // Optional per-axis scale (a Vector3-like) lets the live scale gizmo map UVs
    // as if the local geometry were baked to its scaled (world) size. Guard
    // against a non-vector being passed positionally so it can't yield NaN.
    const sx = scale && typeof scale.x === 'number' ? Math.abs(scale.x) : 1;
    const sy = scale && typeof scale.y === 'number' ? Math.abs(scale.y) : 1;
    const sz = scale && typeof scale.z === 'number' ? Math.abs(scale.z) : 1;

    let rx = 0;
    let ry = 0;
    let rz = 0;
    for (let i = 0; i < positions.length; i += 3) {
      rx = Math.max(rx, Math.abs(positions[i]));
      ry = Math.max(ry, Math.abs(positions[i + 1]));
      rz = Math.max(rz, Math.abs(positions[i + 2]));
    }
    ry ||= diameter / 2 || 1;

    // Tile by physical size (1 tile per texturePhysicalSize world units), like
    // the box/cylinder/plane mappers, so bigger spheres get more repeats instead
    // of stretched ones.
    const horizontalRadius = (rx * sx + rz * sz) / 2;
    const circumference = 2 * Math.PI * horizontalRadius; // around the equator
    const meridian = (Math.PI * (horizontalRadius + ry * sy)) / 2; // pole-to-pole arc length
    const around = aroundFractions(positions, mesh.getIndices());

    for (let i = 0; i < positions.length / 3; i++) {
      const phi = Math.acos(Math.max(-1, Math.min(1, positions[i * 3 + 1] / ry))); // Latitude angle

      uvs[i * 2] = around[i] * (circumference / texturePhysicalSize); // U
      uvs[i * 2 + 1] = (phi / Math.PI) * (meridian / texturePhysicalSize); // V
    }

    mesh.setVerticesData(flock.BABYLON.VertexBuffer.UVKind, uvs, true);
  },

  // Quad base with a ridge line above it. The ridge stays a line at every peak,
  // so no value in the range produces a degenerate face.
  wedgeGeometryData({ width = 1, height = 1, depth = 1, peak = 0, axis = 'X' } = {}) {
    const hw = width / 2;
    const hh = height / 2;
    const hd = depth / 2;
    const p = Math.min(1, Math.max(0, Number(peak) || 0));

    if (String(axis).toUpperCase() === 'Z') {
      const pz = -hd + p * depth;
      return {
        vertex: [
          [-hw, -hh, -hd],
          [-hw, -hh, hd],
          [hw, -hh, hd],
          [hw, -hh, -hd],
          [-hw, hh, pz],
          [hw, hh, pz],
        ],
        face: [
          [3, 2, 1, 0],
          [1, 4, 0],
          [5, 2, 3],
          [4, 5, 3, 0],
          [2, 5, 4, 1],
        ],
      };
    }

    const px = -hw + p * width;
    return {
      vertex: [
        [-hw, -hh, -hd],
        [hw, -hh, -hd],
        [hw, -hh, hd],
        [-hw, -hh, hd],
        [px, hh, -hd],
        [px, hh, hd],
      ],
      face: [
        [0, 1, 2, 3],
        [0, 4, 1],
        [3, 2, 5],
        [0, 3, 5, 4],
        [1, 4, 5, 2],
      ],
    };
  },

  freeformShape(vertices, faces = CUBE_FACES) {
    const points = Array.isArray(vertices)
      ? vertices.map((v) => {
          const [x, y, z] = Array.isArray(v) ? v : [v?.x, v?.y, v?.z];
          return [Number(x), Number(y), Number(z)];
        })
      : [];
    const error = points.every((p) => p.every(Number.isFinite))
      ? topologyError(points.length, faces)
      : 'points must be numbers';
    if (error) {
      if (vertices != null) console.warn(`createFreeform: ${error}, using a cube`);
      return { points: CUBE_POINTS.map((p) => [...p]), faces: CUBE_FACES.map((f) => [...f]) };
    }
    return { points, faces: faces.map((f) => [...f]) };
  },

  // Flat faces get their own corners; a rounded surface shares them so it
  // shades smoothly. `rounding` is { rounding, radius }.
  freeformVertexData(points, faces, rounding = null) {
    const positions = [];
    const indices = [];
    const surface = rounding ? roundedShape(points, faces, rounding) : { points, faces };
    if (surface.faces === faces) {
      for (const face of faces) {
        const start = positions.length / 3;
        for (const i of face) positions.push(...points[i]);
        for (let k = 1; k < face.length - 1; k++) indices.push(start, start + k + 1, start + k);
      }
    } else {
      for (const point of surface.points) positions.push(...point);
      for (const face of surface.faces) {
        for (let k = 1; k < face.length - 1; k++) indices.push(face[0], face[k + 1], face[k]);
      }
    }
    const normals = [];
    flock.BABYLON.VertexData.ComputeNormals(positions, indices, normals);
    const vertexData = new flock.BABYLON.VertexData();
    vertexData.positions = positions;
    vertexData.indices = indices;
    vertexData.normals = normals;
    vertexData.uvs = new Array((positions.length / 3) * 2).fill(0);
    return vertexData;
  },

  wallDimensions({ diameter, innerDiameter, thickness }, defaults, maxWallFraction = 0.9) {
    const outer = Math.max(MIN_SIZE, toDim(diameter, defaults.diameter));
    const givenWall = toDim(thickness, NaN);
    const requestedWall = Number.isFinite(givenWall)
      ? givenWall
      : (outer - toDim(innerDiameter, outer - 2 * defaults.thickness)) / 2;
    const wall = Math.min(Math.max(MIN_SIZE, requestedWall), (outer / 2) * maxWallFraction);

    return { diameter: outer, innerDiameter: Math.max(0, outer - 2 * wall), thickness: wall };
  },

  donutDimensions({ diameter, innerDiameter, thickness, tessellation } = {}) {
    return {
      ...flock.wallDimensions(
        { diameter, innerDiameter, thickness },
        { diameter: 1.5, thickness: 0.5 },
        1
      ),
      tessellation: toSides(tessellation),
    };
  },

  donutTorusOptions({ diameter, thickness, tessellation }) {
    return { diameter: diameter - thickness, thickness, tessellation };
  },

  ringDimensions({ diameter, innerDiameter, thickness, height, tessellation } = {}) {
    return {
      ...flock.wallDimensions(
        { diameter, innerDiameter, thickness },
        { diameter: 2, thickness: 0.25 }
      ),
      height: Math.max(MIN_SIZE, toDim(height, 0.5)),
      tessellation: toSides(tessellation),
    };
  },

  ringVertexData({ diameter, innerDiameter, height, tessellation }) {
    const outerRadius = diameter / 2;
    const innerRadius = innerDiameter / 2;
    const top = height / 2;
    const bottom = -top;
    const faces = [
      { from: [outerRadius, bottom], to: [outerRadius, top], normal: [1, 0] },
      { from: [innerRadius, top], to: [innerRadius, bottom], normal: [-1, 0] },
      { from: [outerRadius, top], to: [innerRadius, top], normal: [0, 1] },
      { from: [innerRadius, bottom], to: [outerRadius, bottom], normal: [0, -1] },
    ];

    const positions = [];
    const normals = [];
    const indices = [];

    for (const { from, to, normal } of faces) {
      const base = positions.length / 3;
      for (let i = 0; i <= tessellation; i++) {
        const angle = (i / tessellation) * Math.PI * 2;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        for (const [radius, y] of [from, to]) {
          positions.push(radius * cos, y, radius * sin);
          normals.push(normal[0] * cos, normal[1], normal[0] * sin);
        }
      }
      for (let i = 0; i < tessellation; i++) {
        const a = base + i * 2;
        indices.push(a, a + 2, a + 1, a + 1, a + 2, a + 3);
      }
    }

    const vertexData = new flock.BABYLON.VertexData();
    vertexData.positions = positions;
    vertexData.normals = normals;
    vertexData.indices = indices;
    vertexData.uvs = flock.ringUVs(positions);
    return vertexData;
  },

  ringUVs(positions, texturePhysicalSize = TEXTURE_TILE_SIZE, scale = null) {
    const sx = scale ? Math.abs(scale.x) : 1;
    const sy = scale ? Math.abs(scale.y) : 1;
    const sz = scale ? Math.abs(scale.z) : 1;
    const vertexCount = positions.length / 3;
    const verticesPerFace = vertexCount / 4;
    const tessellation = verticesPerFace / 2 - 1;
    const uvs = new Array(vertexCount * 2);

    for (let k = 0; k < vertexCount; k++) {
      const x = positions[k * 3];
      const y = positions[k * 3 + 1];
      const z = positions[k * 3 + 2];
      const isWall = Math.floor(k / verticesPerFace) < 2;

      if (isWall) {
        const around = Math.floor((k % verticesPerFace) / 2) / tessellation;
        const radius = Math.hypot(x, z) * ((sx + sz) / 2);
        uvs[k * 2] = (around * 2 * Math.PI * radius) / texturePhysicalSize;
        uvs[k * 2 + 1] = (y * sy) / texturePhysicalSize;
      } else {
        uvs[k * 2] = (x * sx) / texturePhysicalSize;
        uvs[k * 2 + 1] = (z * sz) / texturePhysicalSize;
      }
    }
    return uvs;
  },

  setRingUVs(mesh, texturePhysicalSize = TEXTURE_TILE_SIZE, scale = null) {
    const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
    if (!positions) return;
    mesh.setVerticesData(
      flock.BABYLON.VertexBuffer.UVKind,
      flock.ringUVs(positions, texturePhysicalSize, scale),
      true
    );
  },

  getOrCreateGeometry(shapeType, dimensions, scene) {
    const geometryKey = `${shapeType}_${Object.values(dimensions).join('_')}`;

    if (!flock.geometryCache) return;

    if (!flock.geometryCache[geometryKey]) {
      let initialMesh;

      // Create the initial mesh based on shape type
      if (shapeType === 'Box') {
        initialMesh = flock.BABYLON.MeshBuilder.CreateBox(geometryKey, dimensions, scene);
      } else if (shapeType === 'Sphere') {
        initialMesh = flock.BABYLON.MeshBuilder.CreateSphere(geometryKey, dimensions, scene);
      } else if (shapeType === 'Cylinder') {
        initialMesh = flock.BABYLON.MeshBuilder.CreateCylinder(geometryKey, dimensions, scene);
      } else if (shapeType === 'Capsule') {
        initialMesh = flock.BABYLON.MeshBuilder.CreateCapsule(geometryKey, dimensions, scene);
      } else if (shapeType === 'Donut') {
        initialMesh = flock.BABYLON.MeshBuilder.CreateTorus(geometryKey, dimensions, scene);
      } else if (shapeType === 'Ring') {
        flock.geometryCache[geometryKey] = flock.ringVertexData(dimensions);
        return flock.geometryCache[geometryKey];
      } else if (shapeType === 'Wedge') {
        initialMesh = flock.BABYLON.MeshBuilder.CreatePolyhedron(
          geometryKey,
          { custom: flock.wedgeGeometryData(dimensions) },
          scene
        );
      } else {
        throw new Error(`Unsupported shape type: ${shapeType}`);
      }

      // Extract and cache the VertexData from the initial mesh, then dispose the mesh
      flock.geometryCache[geometryKey] = flock.BABYLON.VertexData.ExtractFromMesh(initialMesh);
      initialMesh.dispose(); // Dispose of the initial mesh to keep only VertexData
    }

    // Return the cached VertexData
    return flock.geometryCache[geometryKey];
  },

  setSizeBasedCylinderUVs(
    mesh,
    height,
    diameterTop,
    diameterBottom,
    texturePhysicalSize = TEXTURE_TILE_SIZE,
    scale = null
  ) {
    const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
    const normals = mesh.getVerticesData(flock.BABYLON.VertexBuffer.NormalKind);
    const uvs =
      mesh.getVerticesData(flock.BABYLON.VertexBuffer.UVKind) ||
      new Array((positions.length / 3) * 2).fill(0);

    // Optional per-axis scale lets the live scale gizmo map UVs as if the local
    // geometry were baked to its scaled (world) size, so textures don't stretch.
    // The caller passes scaled (effective) dimensions to match.
    const sx = scale ? Math.abs(scale.x) : 1;
    const sy = scale ? Math.abs(scale.y) : 1;
    const sz = scale ? Math.abs(scale.z) : 1;

    const averageRadius = (diameterTop + diameterBottom) / 4;
    const circumference = 2 * Math.PI * averageRadius;
    const isSide = (i) =>
      Math.abs(normals[i * 3 + 1]) <
      Math.max(Math.abs(normals[i * 3]), Math.abs(normals[i * 3 + 2]));
    const around = aroundFractions(positions, mesh.getIndices(), isSide);

    for (let i = 0; i < positions.length / 3; i++) {
      const x = positions[i * 3] * sx;
      const y = positions[i * 3 + 1] * sy;
      const z = positions[i * 3 + 2] * sz;

      if (isSide(i)) {
        uvs[i * 2] = around[i] * (circumference / texturePhysicalSize);
        uvs[i * 2 + 1] = (y + height / 2) / texturePhysicalSize;
      } else {
        uvs[i * 2] = x / texturePhysicalSize;
        uvs[i * 2 + 1] = z / texturePhysicalSize;
      }
    }

    // Apply updated UV mapping
    mesh.setVerticesData(flock.BABYLON.VertexBuffer.UVKind, uvs, true);
  },

  setCapsuleUVs(mesh, radius, height, texturePhysicalSize = TEXTURE_TILE_SIZE, scale = null) {
    const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
    const uvs =
      mesh.getVerticesData(flock.BABYLON.VertexBuffer.UVKind) ||
      new Array((positions.length / 3) * 2).fill(0);

    // Optional per-axis scale (a Vector3-like) lets the live scale gizmo map UVs
    // as if the local geometry were baked to its scaled (world) size. Guard
    // against a non-vector being passed positionally so it can't yield NaN.
    const sy = scale && typeof scale.y === 'number' ? Math.abs(scale.y) : 1;

    const circumference = 2 * Math.PI * radius; // Circumference of the cylinder
    const around = aroundFractions(positions, mesh.getIndices());

    for (let i = 0; i < positions.length / 3; i++) {
      const y = positions[i * 3 + 1] * sy;

      // Tile by physical size (1 tile per texturePhysicalSize world units), like
      // the cylinder mapper: U around the circumference, V linearly along height.
      // This keeps vertical tiles constant in world units instead of being
      // normalised to the body height (which stretched on resize).
      uvs[i * 2] = around[i] * (circumference / texturePhysicalSize); // U
      uvs[i * 2 + 1] = (y + height / 2) / texturePhysicalSize; // V
    }
    mesh.setVerticesData(flock.BABYLON.VertexBuffer.UVKind, uvs, true);
  },

  // A say() texture covers the whole plane once, read left to right from the front.
  setPlaneUnitUVs(mesh) {
    const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
    if (!positions) return;
    const { minimum, maximum } = mesh.getBoundingInfo().boundingBox;
    const width = maximum.x - minimum.x || 1;
    const height = maximum.y - minimum.y || 1;
    const uvs = new Float32Array((positions.length / 3) * 2);
    for (let i = 0; i < positions.length / 3; i++) {
      uvs[i * 2] = (positions[i * 3] - minimum.x) / width;
      uvs[i * 2 + 1] = (positions[i * 3 + 1] - minimum.y) / height;
    }
    mesh.setVerticesData(flock.BABYLON.VertexBuffer.UVKind, uvs, true);
  },
  setSizeBasedPlaneUVs(mesh, width, height, texturePhysicalSize = TEXTURE_TILE_SIZE, scale = null) {
    if (mesh.metadata?.hasSayTexture) {
      flock.setPlaneUnitUVs(mesh);
      return;
    }
    const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
    const uvs =
      mesh.getVerticesData(flock.BABYLON.VertexBuffer.UVKind) ||
      new Array((positions.length / 3) * 2).fill(0);

    // Optional per-axis scale lets the live scale gizmo map UVs as if the local
    // geometry were baked to its scaled (world) size, so textures don't stretch.
    const sx = scale ? Math.abs(scale.x) : 1;
    const sy = scale ? Math.abs(scale.y) : 1;

    // Edge-aligned like box faces, with U running right to left as seen from
    // the front so text tiles read the right way round.
    for (let i = 0; i < positions.length / 3; i++) {
      const x = positions[i * 3] * sx;
      const y = positions[i * 3 + 1] * sy;
      uvs[i * 2] = (width / 2 - x) / texturePhysicalSize;
      uvs[i * 2 + 1] = (y + height / 2) / texturePhysicalSize;
    }

    // Apply updated UV mapping
    mesh.setVerticesData(flock.BABYLON.VertexBuffer.UVKind, uvs, true);
  },
  // Re-tile a primitive's per-vertex (size-based) UVs for its current world
  // size, optionally folding in a live per-axis scale. Single source of truth
  // for the scale gizmo and resize() so primitives keep using per-vertex UVs
  // and never get the uScale/vScale tiling meant for models (which would
  // double-tile them). Returns true if the mesh was a recognised primitive.
  retilePrimitiveUVs(
    mesh,
    { width, height, depth },
    scale = null,
    texturePhysicalSize = TEXTURE_TILE_SIZE
  ) {
    if (!mesh) return false;
    switch (primitiveShape(mesh)) {
      case 'Box':
      case 'Wedge':
      case 'Freeform':
        flock.setSizeBasedBoxUVs(mesh, width, height, depth, texturePhysicalSize, scale);
        return true;
      case 'Sphere':
        flock.setSphereUVs(mesh, width, texturePhysicalSize, scale);
        return true;
      case 'Cylinder':
        flock.setSizeBasedCylinderUVs(mesh, height, width, width, texturePhysicalSize, scale);
        return true;
      case 'Capsule':
        flock.setCapsuleUVs(mesh, width / 2, height, texturePhysicalSize, scale);
        return true;
      case 'Plane':
        flock.setSizeBasedPlaneUVs(mesh, width, height, texturePhysicalSize, scale);
        return true;
      case 'Ring':
        flock.setRingUVs(mesh, texturePhysicalSize, scale);
        return true;
      default:
        return false;
    }
  },
  isTilingPrimitive(mesh) {
    return TILING_PRIMITIVES.has(primitiveShape(mesh));
  },
  retileMeshTexture(mesh) {
    if (!(mesh instanceof flock.BABYLON.Mesh) || mesh.metadata?.skipAutoTiling) return;
    if (!mesh.getTotalVertices()) return;
    const primitive = flock.isTilingPrimitive(mesh);
    const texName = mesh.material?.metadata?.texName;
    if (!primitive && (!texName || texName === 'none.png')) return;

    if (mesh.metadata?.sharedGeometry) flock.ensureUniqueGeometry(mesh);
    if (!primitive && mesh.geometry?.meshes.length > 1) {
      mesh.makeGeometryUnique();
      mesh.metadata = { ...mesh.metadata, sharedGeometry: false };
    }

    mesh.computeWorldMatrix(true);
    const scale = mesh.absoluteScaling;
    const { minimum, maximum } = mesh.getBoundingInfo().boundingBox;
    const width = (maximum.x - minimum.x) * Math.abs(scale.x);
    const height = (maximum.y - minimum.y) * Math.abs(scale.y);
    const depth = (maximum.z - minimum.z) * Math.abs(scale.z);

    if (!flock.retilePrimitiveUVs(mesh, { width, height, depth }, scale)) {
      flock.setSizeBasedBoxUVs(mesh, width, height, depth, TEXTURE_TILE_SIZE, scale);
    }
  },
  retileTextures(rootMesh) {
    if (!rootMesh) return;
    [rootMesh, ...rootMesh.getDescendants(false)].forEach((m) => flock.retileMeshTexture(m));
  },
  ensureUniqueGeometry(mesh) {
    // Add safety checks
    if (!mesh || mesh.isDisposed()) {
      console.warn('Cannot ensure unique geometry: mesh is null or disposed');
      return false;
    }

    if (mesh.metadata?.sharedGeometry) {
      try {
        // Check if mesh has valid geometry before extracting
        const positions = mesh.getVerticesData(flock.BABYLON.VertexBuffer.PositionKind);
        if (!positions || positions.length === 0) {
          console.warn('Mesh has no valid position data');
          return false;
        }

        // Extract vertex data from mesh
        const vertexData = flock.BABYLON.VertexData.ExtractFromMesh(mesh, true, true);

        // Validate vertex data
        if (!vertexData) {
          console.warn('Failed to extract vertex data');
          return false;
        }

        if (mesh.geometry?.meshes.length > 1) mesh.makeGeometryUnique();
        vertexData.applyToMesh(mesh, true); // `true` = updatable

        // Mark the geometry as no longer shared
        mesh.metadata.sharedGeometry = false;

        return true;
      } catch (error) {
        console.error('Error ensuring unique geometry:', error);
        return false;
      }
    }

    return true; // Already has unique geometry
  },
  rebuildGroupGeometry(mesh, width, height, depth) {
    const w = Math.max(width, 0.01);
    const h = Math.max(height, 0.01);
    const d = Math.max(depth, 0.01);

    const vertexData = flock.BABYLON.VertexData.CreateBox({ width: w, height: h, depth: d });
    vertexData.applyToMesh(mesh, true);
    mesh.refreshBoundingInfo();
    if (mesh.metadata) {
      delete mesh.metadata.originalMin;
      delete mesh.metadata.originalMax;
    }
  },
  // The members' extent in the group's own space, so a scaled or rotated
  // group still fits them. Ghosted CSG source meshes are left out.
  _groupLocalBounds(groupMesh) {
    const directChildren = groupMesh?.getChildMeshes(true) ?? [];
    if (!directChildren.length) return null;
    const { Matrix, Vector3 } = flock.BABYLON;
    const toLocal = Matrix.Invert(groupMesh.computeWorldMatrix(true));
    const isNotGhost = (node) => !node.metadata?.isGhost;
    const boundsChildren = directChildren.filter(isNotGhost);
    let min = null;
    let max = null;
    const extend = (worldPoint) => {
      const p = Vector3.TransformCoordinates(worldPoint, toLocal);
      if (!min) {
        min = p.clone();
        max = p.clone();
      } else {
        Vector3.CheckExtends(p, min, max);
      }
    };
    for (const child of boundsChildren.length ? boundsChildren : directChildren) {
      child.computeWorldMatrix(true);
      if (child.subMeshes) child.getBoundingInfo().boundingBox.vectorsWorld.forEach(extend);
      else extend(child.absolutePosition);
      for (const node of child.getDescendants(false)) {
        if (!isNotGhost(node) || !node.getBoundingInfo || node.getTotalVertices() === 0) continue;
        node.computeWorldMatrix(true);
        node.getBoundingInfo().boundingBox.vectorsWorld.forEach(extend);
      }
    }
    return { min, max };
  },
  recomputeGroupGeometry(groupMesh) {
    if (!groupMesh || groupMesh.metadata?.shapeType !== 'Group') return null;
    const directChildren = groupMesh.getChildMeshes(true);
    const bounds = flock._groupLocalBounds(groupMesh);
    if (!bounds) return null;

    // Ghosts still go through the recentre below, so their position stays correct.
    const size = bounds.max.subtract(bounds.min);
    const newOrigin = flock.BABYLON.Vector3.TransformCoordinates(
      bounds.min.add(bounds.max).scale(0.5),
      groupMesh.getWorldMatrix()
    );

    directChildren.forEach((child) => child.setParent(null));
    groupMesh.setAbsolutePosition(newOrigin);
    groupMesh.computeWorldMatrix(true);
    directChildren.forEach((child) => child.setParent(groupMesh));

    flock.rebuildGroupGeometry(groupMesh, size.x, size.y, size.z);
    flock.updatePhysics?.(groupMesh);
    // Children keep their world transforms through the setParent calls
    // above, so their physics bodies need no rebuild here; rebuilding every
    // recompute re-creates Havok bodies from intermediate bounds and drifts.

    return { directChildren };
  },
  getEffectiveWorldBounds(mesh) {
    mesh.computeWorldMatrix(true);
    if (mesh.getTotalVertices() > 0) {
      mesh.refreshBoundingInfo();
      const bb = mesh.getBoundingInfo().boundingBox;
      return { min: bb.minimumWorld, max: bb.maximumWorld };
    }
    return mesh.getHierarchyBoundingVectors(true);
  },
  getHierarchyLocalBounds(mesh) {
    const savedPosition = mesh.position.clone();
    const savedRotationQuaternion = mesh.rotationQuaternion
      ? mesh.rotationQuaternion.clone()
      : null;
    const savedRotation = mesh.rotation.clone();
    const savedScaling = mesh.scaling.clone();

    mesh.position.set(0, 0, 0);
    if (mesh.rotationQuaternion) mesh.rotationQuaternion.set(0, 0, 0, 1);
    mesh.rotation.set(0, 0, 0);
    mesh.scaling.set(1, 1, 1);
    mesh.computeWorldMatrix(true);

    const bounds = mesh.getHierarchyBoundingVectors(true);

    mesh.position.copyFrom(savedPosition);
    if (savedRotationQuaternion) mesh.rotationQuaternion.copyFrom(savedRotationQuaternion);
    mesh.rotation.copyFrom(savedRotation);
    mesh.scaling.copyFrom(savedScaling);
    mesh.computeWorldMatrix(true);

    return bounds;
  },
  setupMesh(mesh, modelName, modelId, blockId, scale, x, y, z) {
    mesh.scaling = new flock.BABYLON.Vector3(scale, scale, scale);

    const bb = flock.BABYLON.BoundingBoxGizmo.MakeNotPickableAndWrapInBoundingBox(mesh);

    bb.name = modelId;
    bb.metadata = bb.metadata || {};
    bb.metadata.blockKey = blockId;
    bb.metadata.sectionOwner = flock._currentSection;

    bb.isPickable = false;

    const objectNames = ['Star.glb', 'Heart.glb', 'Coin.glb', 'Gem1.glb', 'Gem2.glb', 'Gem3.glb'];

    if (!objectNames.includes(modelName)) {
      const boundingInfo = bb.getBoundingInfo();
      const halfHeight = boundingInfo.boundingBox.extendSizeWorld.y;

      bb.position.y -= halfHeight;
    }
    bb.bakeCurrentTransformIntoVertices();
    bb.scaling.set(1, 1, 1);

    const groundLevelSentinel = -999999;
    const numericY = typeof y === 'string' ? Number(y) : y;
    const shouldResolveGroundLevel = y === '__ground__level__' || numericY === groundLevelSentinel;
    const resolvedY = shouldResolveGroundLevel ? flock.getGroundLevelAt(x, z) : y;

    bb.position = new flock.BABYLON.Vector3(x, resolvedY, z);

    const alignMeshBaseToY = (targetY) => {
      bb.computeWorldMatrix(true);
      bb.refreshBoundingInfo();

      const minWorldY = bb.getBoundingInfo().boundingBox.minimumWorld.y;
      const deltaY = targetY - minWorldY;

      if (Math.abs(deltaY) > 1e-6) {
        bb.position.y += deltaY;
        bb.computeWorldMatrix(true);
        bb.refreshBoundingInfo();
      }
    };

    alignMeshBaseToY(resolvedY);

    mesh.computeWorldMatrix(true);
    mesh.refreshBoundingInfo();
    mesh.isPickable = true;
    mesh.getDescendants().forEach((child) => {
      child.isPickable = true;
    });

    const displayName = flock.getModelDisplayName?.(modelName) || modelName;

    bb.metadata = bb.metadata || {};
    bb.metadata.modelName = modelName;
    bb.metadata.displayName = displayName;
    flock.stopAnimationsTargetingMesh(flock.scene, mesh);

    const setMetadata = (mesh) => {
      // Ensure metadata exists
      mesh.metadata = mesh.metadata || {};

      // Add or update specific properties without overwriting existing metadata
      mesh.metadata.displayName = displayName;
      mesh.metadata.sharedMaterial = true;
      mesh.metadata.sharedGeometry = true;
    };

    // Set metadata on the root mesh
    setMetadata(bb);

    if (shouldResolveGroundLevel && !flock._isGroundReady()) {
      flock.waitForGroundReady().then(() => {
        const groundY = flock.getGroundLevelAt(x, z);
        bb.position.y = groundY;
        alignMeshBaseToY(groundY);
        if (bb.physics) {
          bb.physics.setTargetTransform(bb.position, bb.rotationQuaternion);
        }
        bb.computeWorldMatrix(true);
        bb.refreshBoundingInfo();
      });
    }

    // Set metadata on all descendants
    bb.getDescendants().forEach((descendant) => {
      setMetadata(descendant);
    });

    const colliderShapeOverride = Object.hasOwn(objectColliderShapes, modelName)
      ? objectColliderShapes[modelName]
      : null;

    // Cache key includes scale: baked shape dimensions are fixed to this call's scale.
    const shapeCacheKey = modelName ? `${modelName}::${scale}` : null;

    flock.deferBody(bb, (target) => {
      const boxBody = new flock.BABYLON.PhysicsBody(
        target,
        flock.BABYLON.PhysicsMotionType.STATIC,
        false,
        flock.scene
      );

      // A DO may have resized the object before its body is built.
      const cacheable = shapeCacheKey && target.scaling.equalsToFloats(1, 1, 1);
      let boxShape;
      const cachedShape = cacheable ? flock.physicsShapeCache?.[shapeCacheKey] : null;
      if (cachedShape && !cachedShape._isDisposed) {
        boxShape = cachedShape;
      } else {
        boxShape =
          colliderShapeOverride === 'BOX'
            ? flock.createBoxFromBoundingBox(target, flock.scene)
            : flock.createCapsuleFromBoundingBox(target, flock.scene);
        if (cacheable) {
          boxShape._isShared = true;
          flock.physicsShapeCache[shapeCacheKey] = boxShape;
        }
      }

      boxBody.shape = boxShape;
      flock.applyMass(boxBody, target);
      flock.applyBounciness(boxBody, target);
      boxBody.disablePreStep = true;
      target.physics = boxBody;
    });

    return bb;
  },
  hold(meshToAttach, targetMesh, xOffset = 0, yOffset = 0, zOffset = 0) {
    return attachToCharacter('hold', meshToAttach, targetMesh, 'Hold', () => ({ bone: 'Hold' }), {
      x: xOffset,
      y: yOffset,
      z: zOffset,
    });
  },
  attach(meshToAttach, targetMesh, { boneName = 'LeftHand', x = 0, y = 0, z = 0 } = {}) {
    return attachToCharacter(
      'attach',
      meshToAttach,
      targetMesh,
      boneName,
      (target) => {
        const specs = socketSpecsFor(target);
        return Object.hasOwn(specs, boneName) ? specs[boneName] : undefined;
      },
      { x, y, z }
    );
  },
  drop(meshToDetach) {
    return new Promise((resolve) => {
      flock.whenModelReady(meshToDetach, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'drop', name: meshToDetach })) {
          resolve();
          return;
        }
        const worldMatrix = mesh.getWorldMatrix(true).clone();
        const scale = new flock.BABYLON.Vector3();
        const rotationNow = new flock.BABYLON.Quaternion();
        const position = new flock.BABYLON.Vector3();
        worldMatrix.decompose(scale, rotationNow, position);

        const md = mesh.metadata || {};
        const restoreRotation = md._preAttachWorldRotation || rotationNow;

        // Remove from target's attachment tracking list
        const targetName = md._attachedTargetName;
        if (targetName) {
          const targetM = flock.scene?.getMeshByName?.(targetName);
          if (targetM?.metadata?._boneAttachments) {
            targetM.metadata._boneAttachments = targetM.metadata._boneAttachments.filter(
              (e) => e.meshName !== meshToDetach
            );
          }
        }

        if (mesh._transformToBoneReferal) mesh.detachFromBone();
        mesh.parent = null;
        flock._restoreXREmbodiedMesh?.(mesh);

        // A later attach must re-capture rotation and re-remove the body below.
        if (mesh.metadata) {
          delete mesh.metadata._attachedTargetName;
          delete mesh.metadata._attachedBoneName;
          delete mesh.metadata._attachedOffset;
          delete mesh.metadata._preAttachWorldRotation;
        }
        flock._syncTeleportMeshHierarchy?.(mesh);

        mesh.rotationQuaternion = restoreRotation.clone();
        mesh.scaling = scale;
        mesh.position = position.add(new flock.BABYLON.Vector3(0, 0.002, 0));
        mesh.computeWorldMatrix(true);

        restoreAttachedPhysics(mesh);
        resolve();
      });
    });
  },
  _syncAttachedPhysics(mesh) {
    syncAttachedPhysics(mesh);
  },
  setParent(parentModelName, childModelName) {
    return attachToParent(parentModelName, childModelName, 'setParent');
  },
  // Group membership from block nesting: an explicit parent outranks it,
  // whichever runs first.
  joinGroup(groupName, childName) {
    return attachToParent(groupName, childName, 'joinGroup', { keepOwnParent: true });
  },
  parentChild(parentModelName, childModelName, offsetX = 0, offsetY = 0, offsetZ = 0) {
    return new Promise((resolve) => {
      flock.whenModelReady(parentModelName, (parentMesh) => {
        flock.whenModelReady(childModelName, (childMesh) => {
          if (
            !flock.requireMesh(parentMesh, { api: 'parentChild', name: parentModelName }) ||
            !flock.requireMesh(childMesh, { api: 'parentChild', name: childModelName })
          ) {
            resolve();
            return;
          }

          const offsetLocal = new flock.BABYLON.Vector3(offsetX, offsetY, offsetZ);
          const parentPivotLocal = flock._resolveAnchorLocal(parentMesh);
          const childPivotLocal = flock._resolveAnchorLocal(childMesh);

          const desiredChildLocalPos = parentPivotLocal.add(offsetLocal).subtract(childPivotLocal);

          childMesh.parent = parentMesh;
          childMesh.position.copyFrom(desiredChildLocalPos);
          childMesh.computeWorldMatrix(true);
          teleportBodyToMesh(childMesh);
          resolve();
        });
      });
    });
  },
  removeParent(childModelName) {
    return new Promise((resolve) => {
      flock.whenModelReady(childModelName, (childMesh) => {
        if (!flock.requireMesh(childMesh, { api: 'removeParent', name: childModelName })) {
          resolve();
          return;
        }
        childMesh.setParent(null);
        syncAttachedPhysics(childMesh);
        resolve();
      });
    });
  },
  makeFollow(
    followerModelName,
    targetModelName,
    followPosition,
    offsetX = 0,
    offsetY = 0,
    offsetZ = 0,
    __owningSignal = flock.sectionSignal()
  ) {
    return new Promise((resolve) => {
      flock.whenModelReady(followerModelName, (followerMesh) => {
        flock.whenModelReady(targetModelName, (targetMesh) => {
          if (
            !flock.requireMesh(followerMesh, { api: 'makeFollow', name: followerModelName }) ||
            !flock.requireMesh(targetMesh, { api: 'makeFollow', name: targetModelName })
          ) {
            resolve();
            return;
          }
          endFollow(followerMesh);

          const side = Object.hasOwn(LEGACY_FOLLOW_SIDES, followPosition)
            ? LEGACY_FOLLOW_SIDES[followPosition]
            : followPosition;
          const offset = new flock.BABYLON.Vector3(
            parseFloat(offsetX) || 0,
            parseFloat(offsetY) || 0,
            parseFloat(offsetZ) || 0
          );

          const drive = driveBody(followerMesh);
          const observer = flock.scene.onBeforeRenderObservable.add(() => {
            if (flock.isPaused()) return;
            const goal = followPoint(targetMesh, side, 'top').addInPlace(offset);
            const from = followPoint(followerMesh, side, 'bottom');
            followerMesh.setAbsolutePosition(
              followerMesh.getAbsolutePosition().add(goal.subtract(from))
            );
          });
          const end = () => endFollow(followerMesh);
          const followerDisposed = followerMesh.onDisposeObservable.addOnce(end);
          const targetDisposed = targetMesh.onDisposeObservable.addOnce(end);
          followerMesh._followObserver = observer;
          const endThisFollow = () => {
            flock.scene.onBeforeRenderObservable.remove(observer);
            followerMesh.onDisposeObservable.remove(followerDisposed);
            targetMesh.onDisposeObservable.remove(targetDisposed);
            drive.release();
          };
          followerMesh._endFollow = endThisFollow;
          flock.onSectionStop(() => {
            if (followerMesh._endFollow === endThisFollow) endFollow(followerMesh);
          }, __owningSignal);
          resolve();
        });
      });
    });
  },
  stopFollow(followerModelName) {
    return new Promise((resolve) => {
      flock.whenModelReady(followerModelName, (followerMesh) => {
        if (!flock.requireMesh(followerMesh, { api: 'stopFollow', name: followerModelName })) {
          resolve();
          return;
        }
        endFollow(followerMesh);
        resolve();
      });
    });
  },
};

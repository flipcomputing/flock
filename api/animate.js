import { blockNames, modelAnimationNames } from '../config.js';
import { assetName } from './assets.js';
import { driveBody, isBodyAlive, releaseShape, teleportBodyToMesh } from './physics.js';
import { isVector } from './math.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

// A clone's nodes carry its name as a prefix; animation files use the originals.
const mapNode = (tnMap, node) => {
  tnMap[node.name] = node;
  const original = node.metadata?.originalNodeName;
  if (original) tnMap[original] ??= node;
};

const MATERIAL_PROPERTIES = new Set(['color', 'diffuseColor', 'albedoColor', 'alpha']);

// Babylon walks a dotted path and sets the last part, so any other string could
// write to an arbitrary host object.
const ANIMATABLE_PROPERTIES = new Set([
  ...MATERIAL_PROPERTIES,
  'emissiveColor',
  'ambientColor',
  'specularColor',
  'position',
  'rotation',
  'scaling',
  'position.x',
  'position.y',
  'position.z',
  'rotation.x',
  'rotation.y',
  'rotation.z',
  'scaling.x',
  'scaling.y',
  'scaling.z',
  'drawn',
]);
const isAnimatableProperty = (property, api) => {
  if (ANIMATABLE_PROPERTIES.has(property)) return true;
  console.warn(`${api}: invalid property`);
  return false;
};
const LINE_DRAWN_PATH = 'greasedLineMaterial.visibility';
const LINE_COLOUR_PATH = 'material.emissiveColor';
const canAnimate = (mesh, property) => property !== 'drawn' || flock.isLine(mesh);
const animationTarget = (mesh, property) => {
  if (!MATERIAL_PROPERTIES.has(property)) return mesh;
  flock._claimLinked(mesh, property === 'alpha' ? 'alpha' : 'colour');
  return flock._lookTarget(mesh);
};

const isScalingAnimation = (animatable) =>
  animatable.getAnimations().some((ra) => ra.animation.targetProperty.startsWith('scaling'));

// Babylon scales about the origin (the pivot); animated scaling holds the
// anchor still instead. Only animated frames are compensated: scale and
// resize blocks place the mesh themselves.
// Keyed by instance, not metadata: clones copy metadata but need their own observer.
const anchorHeldMeshes = new WeakSet();

const holdAnchorWhileScaling = (mesh) => {
  if (anchorHeldMeshes.has(mesh)) return;
  anchorHeldMeshes.add(mesh);

  const scene = flock.scene;
  let last = mesh.scaling.clone();
  let wasAnimating = false;
  const observer = scene.onAfterAnimationsObservable.add(
    () => {
      const animating = scene.getAllAnimatablesByTarget(mesh).some(isScalingAnimation);
      // The final frame lands as the animation ends, so cover one more frame.
      if ((animating || wasAnimating) && !mesh.scaling.equals(last)) {
        const step = last.subtract(mesh.scaling).multiplyInPlace(flock._resolveAnchorLocal(mesh));
        const rotation =
          mesh.rotationQuaternion ?? flock.BABYLON.Quaternion.FromEulerVector(mesh.rotation);
        mesh.position.addInPlace(step.applyRotationQuaternion(rotation));
      }
      last.copyFrom(mesh.scaling);
      wasAnimating = animating;
    },
    undefined,
    true
  );
  mesh.onDisposeObservable.addOnce(() => scene.onAfterAnimationsObservable.remove(observer));
};

const interruptMotion = (mesh, slot) => {
  const active = mesh.metadata?.[slot];
  if (!active) return null;
  active.interrupted = true;
  active.animatable.stop();
  return active;
};

const joinIfSame = (mesh, slot, key) => {
  const active = mesh.metadata?.[slot];
  if (!key || active?.key !== key) return null;
  return new Promise((resolve) => active.animatable.onAnimationEndObservable.add(() => resolve()));
};

const motionKey = ({ x, y, z, duration, reverse, loop, easing }) =>
  reverse && !loop ? null : JSON.stringify([x, y, z, duration, reverse, loop, easing]);

const mirrorKeyframes = (forward) => {
  if (forward.length < 2) return [];
  const end = forward[forward.length - 1].frame;
  return forward
    .slice(0, -1)
    .reverse()
    .map((kf) => ({ frame: 2 * end - kf.frame, value: kf.value }));
};

const remainingFraction =(remaining, full) =>
  full > 1e-3 ? Math.min(1, remaining / full) : 1;

const determineDesiredShapeType = (animationName) => {
  if (animationName === 'Fly') return 'horizontal-fly';
  if (animationName === 'Fall') return 'horizontal-fall';
  if (animationName === 'Sitting' || animationName === 'Sit_Down') {
    return 'sitting';
  }
  return 'vertical';
};

const updateCapsuleShapeForAnimation = (physicsMesh, animationName) => {
  if (
    !physicsMesh ||
    !physicsMesh.physics ||
    !isBodyAlive(physicsMesh.physics) ||
    !physicsMesh.physics.shape ||
    !(
      flock?.BABYLON?.PhysicsShapeCapsule &&
      physicsMesh.physics.shape instanceof flock.BABYLON.PhysicsShapeCapsule
    )
  ) {
    return;
  }

  const desiredShapeType = determineDesiredShapeType(animationName);
  if (!physicsMesh.metadata) physicsMesh.metadata = {};

  if (physicsMesh.metadata.currentPhysicsShapeType === desiredShapeType) {
    return;
  }

  // Capture pre-switch bottom Y (world)
  physicsMesh.computeWorldMatrix?.(true);
  physicsMesh.refreshBoundingInfo?.(true);
  const preMinY = physicsMesh.getBoundingInfo?.()?.boundingBox?.minimumWorld?.y ?? null;

  const motionType = physicsMesh.physics.getMotionType();
  const massProps = physicsMesh.physics.getMassProperties();
  const disablePreStep = physicsMesh.physics.disablePreStep;

  let newShape;
  if (desiredShapeType === 'horizontal-fly') {
    newShape = flock.createHorizontalCapsuleFromBoundingBox(physicsMesh, flock.scene, 0);
  } else if (desiredShapeType === 'horizontal-fall') {
    newShape = flock.createHorizontalCapsuleFromBoundingBox(physicsMesh, flock.scene, 0);
  } else if (desiredShapeType === 'sitting') {
    newShape = flock.createSittingCapsuleFromBoundingBox(physicsMesh, flock.scene);
  } else {
    newShape = flock.createCapsuleFromBoundingBox(physicsMesh, flock.scene);
  }

  const oldShape = physicsMesh.physics.shape;
  physicsMesh.physics.shape = newShape;
  if (oldShape && oldShape !== newShape) {
    try {
      releaseShape(oldShape);
    } catch (e) {
      console.warn('Error disposing previous physics shape:', e);
    }
  }

  physicsMesh.physics.setMotionType(motionType);
  physicsMesh.physics.setMassProperties(massProps);
  // New capsule shape has a default material — re-apply the mesh's bounciness.
  flock.applyBounciness(physicsMesh.physics, physicsMesh);
  physicsMesh.physics.disablePreStep = disablePreStep;

  // Correct transform so bottom Y stays unchanged after shape swap
  physicsMesh.computeWorldMatrix?.(true);
  physicsMesh.refreshBoundingInfo?.(true);
  const postMinY = physicsMesh.getBoundingInfo?.()?.boundingBox?.minimumWorld?.y ?? null;

  if (Number.isFinite(preMinY) && Number.isFinite(postMinY)) {
    const deltaY = preMinY - postMinY;
    if (Math.abs(deltaY) > 1e-5) {
      physicsMesh.position.y += deltaY;
      physicsMesh.computeWorldMatrix?.(true);

      if (physicsMesh.physics?._pluginData?.hpBodyId) {
        physicsMesh.physics.setTargetTransform(
          physicsMesh.absolutePosition ?? physicsMesh.position,
          physicsMesh.absoluteRotationQuaternion ||
            flock.BABYLON.Quaternion.FromEulerVector(physicsMesh.rotation)
        );
      }
    }
  }

  physicsMesh.metadata.currentPhysicsShapeType = desiredShapeType;
};

export const flockAnimate = {
  async playAnimation(
    meshName,
    { animationName, loop = false, restart = true, blendDuration = 0.3 } = {}
  ) {
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, async (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'playAnimation', name: meshName })) {
          resolve();
          return;
        }
        const options = { animationName, loop, restart, blendDuration };
        const playOn = (target) =>
          !modelAnimationNames.includes(target.metadata?.modelName) && flock.separateAnimations
            ? flock._playAnimationLoad(target.name, options)
            : flock._playAnimationModel(target.name, options);

        await Promise.all(flock._applyLinked(mesh, 'animation', playOn));
        resolve();
      });
    });
  },
  switchAnimation(
    meshName,
    { animationName, loop = true, restart = false, blendDuration = 0.3 } = {}
  ) {
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, async (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'switchAnimation', name: meshName })) {
          resolve();
          return;
        }
        await Promise.all(
          flock._applyLinked(mesh, 'animation', (target) =>
            flock.switchToAnimation(
              flock.scene,
              target,
              animationName,
              loop,
              restart,
              true,
              blendDuration
            )
          )
        );
        resolve();
      });
    });
  },
  async rotateAnim(
    meshName,
    {
      x = 0,
      y = 0,
      z = 0,
      duration = 1,
      reverse = false,
      loop = false,
      easing = 'Linear',
      __owningSignal = flock.sectionSignal(),
    } = {}
  ) {
    const rawDuration = Number(duration);
    duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 1;
    const instant = Number.isFinite(rawDuration) && rawDuration <= 0;
    const angle = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n)) return 0;
      if (Math.abs(n) <= 360) return n;
      return n % 360 || Math.sign(n) * 360;
    };
    x = angle(x);
    y = angle(y);
    z = angle(z);

    return new Promise((resolve) => {
      flock.whenModelReady(meshName, async (mesh) => {
        if (!mesh) {
          flock.reportBlockError({
            key: 'object_not_found',
            api: 'rotateAnim',
            values: { object: meshName },
          });
          resolve();
          return;
        }
        const turner = flock._collectionTurner?.(meshName);
        if (turner) mesh = turner;

        const key = instant ? null : motionKey({ x, y, z, duration, reverse, loop, easing });
        const joined = joinIfSame(mesh, '_activeRotate', key);
        if (joined) {
          joined.then(resolve);
          return;
        }

        const targetQuat = flock.eulerDegreesToQuat(x, y, z);
        const prior = interruptMotion(mesh, '_activeRotate');
        const followTurn = () => turner && flock._applyCollectionTurn(turner);

        if (instant) {
          if (!reverse) mesh.rotationQuaternion = targetQuat;
          mesh.computeWorldMatrix(true);
          teleportBodyToMesh(mesh);
          followTurn();
          resolve();
          return;
        }

        const drive = driveBody(mesh);

        const children = mesh.getChildMeshes();

        // Slerp the quaternion; animating the Euler vector restarts from zero
        // and wraps the long way across ±180°.
        const startQuat = flock.ensureQuaternion(mesh).clone();
        const homeQuat = reverse || loop ? (prior?.home ?? startQuat).clone() : null;
        const originQuat = homeQuat ?? prior?.origin ?? startQuat;

        const fps = 30;
        const frames = fps * duration;

        const rotateAnimation = new flock.BABYLON.Animation(
          'rotate',
          'rotationQuaternion',
          fps,
          flock.BABYLON.Animation.ANIMATIONTYPE_QUATERNION,
          loop
            ? flock.BABYLON.Animation.ANIMATIONLOOPMODE_CYCLE
            : flock.BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT
        );

        let ease = null;
        if (
          easing !== 'Linear' &&
          typeof flock.BABYLON[easing] === 'function' &&
          flock.BABYLON[easing].prototype instanceof flock.BABYLON.EasingFunction
        ) {
          ease = new flock.BABYLON[easing]();
          ease.setEasingMode(flock.BABYLON.EasingFunction.EASINGMODE_EASEINOUT);
        }

        const eulerPath = (fromQuat) => {
          const fromEuler = flock.quatToEulerDegrees(fromQuat);
          let longWay = false;
          const start = {};
          const delta = {};
          for (const [axis, target] of [
            ['x', x],
            ['y', y],
            ['z', z],
          ]) {
            let s = fromEuler[axis];
            if (Math.abs(target) < 180) {
              let d = target - s;
              d -= 360 * Math.round(d / 360);
              delta[axis] = d;
            } else {
              if (target > 0) {
                if (s < 0) s += 360;
                if (s > 360 - 1e-6) s -= 360;
              } else {
                if (s > 0) s -= 360;
                if (s < -360 + 1e-6) s += 360;
              }
              delta[axis] = target - s;
            }
            start[axis] = s;
            if (Math.abs(delta[axis]) >= 180) longWay = true;
          }
          return { start, delta, longWay };
        };

        const outPath = eulerPath(startQuat);
        const homePath = homeQuat ? eulerPath(homeQuat) : outPath;
        const longWay = outPath.longWay || homePath.longWay;
        const maxDelta = Math.max(
          ...[outPath, homePath].flatMap((p) => Object.values(p.delta).map(Math.abs))
        );
        const steps = longWay ? Math.max(60, Math.ceil(maxDelta / 5)) : 1;
        const span = (path) => Math.max(...Object.values(path.delta).map(Math.abs));
        const outFrames =
          prior && !loop
            ? Math.max(1, frames * remainingFraction(span(outPath), span(eulerPath(originQuat))))
            : frames;

        const legValues = (path, fromQuat, toQuat, invert) => {
          const values = [fromQuat.clone()];
          for (let i = 1; i < steps; i++) {
            const t = ease ? ease.ease(i / steps) : i / steps;
            const u = invert ? 1 - t : t;
            values.push(
              flock.eulerDegreesToQuat(
                path.start.x + path.delta.x * u,
                path.start.y + path.delta.y * u,
                path.start.z + path.delta.z * u
              )
            );
          }
          values.push(toQuat.clone());
          return values;
        };

        const rotateKeys = legValues(outPath, startQuat, targetQuat, false).map((value, i) => ({
          frame: (outFrames * i) / steps,
          value,
        }));
        if (reverse) {
          legValues(homePath, targetQuat, homeQuat, true)
            .slice(1)
            .forEach((value, i) =>
              rotateKeys.push({ frame: outFrames + (frames * (i + 1)) / steps, value })
            );
        }
        if (ease && !longWay) rotateAnimation.setEasingFunction(ease);
        rotateAnimation.setKeys(rotateKeys);

        const syncObserver = flock.scene.onAfterAnimationsObservable.add(() => {
          mesh.computeWorldMatrix(true);
          followTurn();
          children.forEach((c) => c.computeWorldMatrix(true));
        });

        const animatable = flock.scene.beginDirectAnimation(
          mesh,
          [rotateAnimation],
          0,
          reverse ? outFrames + frames : outFrames,
          loop
        );

        const motion = { animatable, key, home: homeQuat, origin: originQuat, interrupted: false };
        mesh.metadata = mesh.metadata || {};
        mesh.metadata._activeRotate = motion;
        flock.onSectionStop(() => {
          if (mesh.metadata?._activeRotate === motion) interruptMotion(mesh, '_activeRotate');
        }, __owningSignal);

        if (homeQuat && !homeQuat.equalsWithEpsilon(startQuat)) {
          animatable.onAnimationLoopObservable.addOnce(() => {
            legValues(homePath, homeQuat, targetQuat, false).forEach((value, i) => {
              rotateKeys[i].value = value;
            });
          });
        }
        animatable.onAnimationLoopObservable.add(() => drive.teleport());
        animatable.onAnimationEndObservable.add(() => {
          flock.scene.onAfterAnimationsObservable.remove(syncObserver);
          if (mesh.metadata?._activeRotate === motion) mesh.metadata._activeRotate = null;
          if (!motion.interrupted) {
            mesh.rotationQuaternion = (reverse ? homeQuat : targetQuat).clone();
            followTurn();
          }
          drive.release();
          resolve();
        });
      });
    });
  },
  async glideTo(
    meshName,
    {
      x = 0,
      y = 0,
      z = 0,
      duration = 1,
      reverse = false,
      loop = false,
      easing = 'Linear',
      __owningSignal = flock.sectionSignal(),
    } = {}
  ) {
    const rawDuration = Number(duration);
    duration = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : 1;
    const instant = Number.isFinite(rawDuration) && rawDuration <= 0;
    const keepX = x === '__current__';
    const keepY = y === '__current__';
    const keepZ = z === '__current__';
    if (!keepX) x = Number.isFinite(Number(x)) ? Number(x) : 0;
    if (!keepZ) z = Number.isFinite(Number(z)) ? Number(z) : 0;
    if (!keepY && y !== '__ground__level__') {
      y = Number.isFinite(Number(y)) ? Number(y) : 0;
    }

    await flock.whenModelReady(meshName, async (mesh) => {
      if (!flock.requireObject(mesh, { api: 'glideTo', name: meshName })) return;

      mesh.metadata = mesh.metadata || {};
      const ticket = (mesh.metadata._glideTicket ?? 0) + 1;
      mesh.metadata._glideTicket = ticket;

      const groundLevelSentinel = -999999;
      const numericY = typeof y === 'string' ? Number(y) : y;
      if (y === '__ground__level__' || numericY === groundLevelSentinel) {
        await flock.waitForGroundReady();
        if (mesh.metadata?._glideTicket !== ticket) return;
        y = flock.getGroundLevelAt(x, z);
      }

      const key = instant ? null : motionKey({ x, y, z, duration, reverse, loop, easing });
      const joined = joinIfSame(mesh, '_activeGlide', key);
      if (joined) return joined;

      const prior = interruptMotion(mesh, '_activeGlide');
      const children = mesh.getChildMeshes();

      const startAnchor = flock._getAnchor(mesh);
      if (keepX) x = startAnchor.x;
      if (keepY) y = startAnchor.y;
      if (keepZ) z = startAnchor.z;
      const targetAnchor = new flock.BABYLON.Vector3(x, y, z);
      const anchorDelta = targetAnchor.subtract(
        new flock.BABYLON.Vector3(startAnchor.x, startAnchor.y, startAnchor.z)
      );
      const startPosition = mesh.position.clone();
      const homePosition = reverse || loop ? (prior?.home ?? startPosition).clone() : null;
      const originPosition = homePosition ?? prior?.origin ?? startPosition;
      // mesh.position lives in the parent's frame but anchorDelta is world-space:
      // express the delta locally so glides on rotated/scaled members (e.g.
      // prefab parts) travel the intended world direction. Unparented meshes
      // keep the previous behaviour exactly.
      const parent = mesh.parent;
      let localDelta = anchorDelta;
      if (parent?.getWorldMatrix) {
        parent.computeWorldMatrix(true);
        localDelta = flock.BABYLON.Vector3.TransformNormal(
          anchorDelta,
          parent.getWorldMatrix().clone().invert()
        );
      }
      const endPosition = startPosition.add(localDelta);

      if (instant) {
        if (!reverse) mesh.position = endPosition;
        mesh.computeWorldMatrix(true);
        children.forEach((c) => c.computeWorldMatrix(true));
        teleportBodyToMesh(mesh);
        return;
      }

      const drive = driveBody(mesh);
      const fps = 30;
      const frames = fps * duration;
      const outFrames =
        prior && !loop
          ? Math.max(
              1,
              frames *
                remainingFraction(
                  flock.BABYLON.Vector3.Distance(startPosition, endPosition),
                  flock.BABYLON.Vector3.Distance(originPosition, endPosition)
                )
            )
          : frames;

      const glideAnimation = new flock.BABYLON.Animation(
        'glide',
        'position',
        fps,
        flock.BABYLON.Animation.ANIMATIONTYPE_VECTOR3,
        loop || reverse
          ? flock.BABYLON.Animation.ANIMATIONLOOPMODE_CYCLE
          : flock.BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT
      );

      const glideKeys = [
        { frame: 0, value: startPosition },
        { frame: outFrames, value: endPosition },
      ];
      if (reverse) glideKeys.push({ frame: outFrames + frames, value: homePosition });
      glideAnimation.setKeys(glideKeys);

      if (
        easing !== 'Linear' &&
        typeof flock.BABYLON[easing] === 'function' &&
        flock.BABYLON[easing].prototype instanceof flock.BABYLON.EasingFunction
      ) {
        let ease = new flock.BABYLON[easing]();
        ease.setEasingMode(flock.BABYLON.EasingFunction.EASINGMODE_EASEINOUT);
        glideAnimation.setEasingFunction(ease);
      }

      const syncObserver = flock.scene.onAfterAnimationsObservable.add(() => {
        mesh.computeWorldMatrix(true);
        children.forEach((c) => c.computeWorldMatrix(true));
      });

      const animatable = flock.scene.beginDirectAnimation(
        mesh,
        [glideAnimation],
        0,
        reverse ? outFrames + frames : outFrames,
        loop
      );

      const motion = {
        animatable,
        key,
        home: homePosition,
        origin: originPosition,
        interrupted: false,
      };
      mesh.metadata = mesh.metadata || {};
      mesh.metadata._activeGlide = motion;
      flock.onSectionStop(() => {
        if (mesh.metadata?._activeGlide === motion) interruptMotion(mesh, '_activeGlide');
      }, __owningSignal);

      if (homePosition && !homePosition.equalsWithEpsilon(startPosition)) {
        animatable.onAnimationLoopObservable.addOnce(() => {
          glideKeys[0].value = homePosition.clone();
        });
      }
      animatable.onAnimationLoopObservable.add(() => drive.teleport());

      return new Promise((resolve) => {
        animatable.onAnimationEndObservable.add(() => {
          flock.scene.onAfterAnimationsObservable.remove(syncObserver);
          if (mesh.metadata?._activeGlide === motion) mesh.metadata._activeGlide = null;
          // Snap exactly onto the intended resting position so float drift can't
          // leave the mesh slightly off: the target for a one-way glide, or home for
          // a reverse (there-and-back) glide.
          if (!loop && !motion.interrupted) {
            mesh.position = (reverse ? homePosition : endPosition).clone();
          }
          drive.release();
          resolve();
        });
      });
    });
  },
  async glideToObject(
    meshName1,
    meshName2,
    {
      offsetX = 0,
      offsetY = 0,
      offsetZ = 0,
      offsetSpace = 'local',
      side = null,
      gap = 0,
      duration = 1,
      reverse = false,
      loop = false,
      easing = 'Linear',
      __owningSignal = flock.sectionSignal(),
    } = {}
  ) {
    const mesh1 = await flock.whenModelReady(meshName1);
    if (!flock.requireObject(mesh1, { api: 'glideToObject', name: meshName1 })) return;

    const mesh2 = await flock.whenModelReady(meshName2);
    if (!flock.requireObject(mesh2, { api: 'glideToObject', name: meshName2 })) return;

    const offset = flock._targetOffset(mesh2, { x: offsetX, y: offsetY, z: offsetZ }, offsetSpace);

    // Camera to camera: the first camera moves onto the second one's view.
    const isCamera = mesh1 instanceof flock.BABYLON.Camera || mesh1.metadata?.shape === 'camera';
    if (isCamera && mesh2.metadata?.shape === 'camera') {
      await mesh1.metadata?.cameraReady;
      await flock._glideCameraTo(mesh1, mesh2, {
        offset,
        duration,
        easing,
        reverse,
        loop,
        __owningSignal,
      });
      return;
    }

    const goal = flock._anchorGoal(mesh1, mesh2, isCamera ? null : side, gap);
    await this.glideTo(meshName1, {
      x: goal.x + offset.x,
      y: goal.y + offset.y,
      z: goal.z + offset.z,
      duration,
      reverse,
      loop,
      easing,
      __owningSignal,
    });
  },
  async glideDirection(
    meshName,
    {
      direction = 'forward',
      distance = 1,
      duration = 1,
      reverse = false,
      loop = false,
      easing = 'Linear',
      __owningSignal = flock.sectionSignal(),
    } = {}
  ) {
    const mesh = await flock.whenModelReady(meshName);
    if (!flock.requireObject(mesh, { api: 'glideDirection', name: meshName })) return;

    const anchor = flock._getAnchor(mesh);
    mesh.computeWorldMatrix(true);

    let dir;
    if (direction === 'forward') dir = mesh.forward.negate();
    else if (direction === 'sideways') dir = mesh.right.negate();
    else dir = mesh.up;

    await this.glideTo(meshName, {
      x: anchor.x + distance * dir.x,
      y: anchor.y + distance * dir.y,
      z: anchor.z + distance * dir.z,
      duration,
      reverse,
      loop,
      easing,
      __owningSignal,
    });
  },
  async rotateToObject(
    meshName1,
    meshName2,
    {
      mode = 'towards',
      duration = 1,
      reverse = false,
      loop = false,
      easing = 'Linear',
      __owningSignal = flock.sectionSignal(),
    } = {}
  ) {
    const mesh1 = await flock.whenModelReady(meshName1);
    if (!flock.requireObject(mesh1, { api: 'rotateToObject', name: meshName1 })) return;

    const mesh2 = await flock.whenModelReady(meshName2);
    if (!flock.requireObject(mesh2, { api: 'rotateToObject', name: meshName2 })) return;

    let targetQuaternion;
    const normalizedMode = String(mode || 'towards').toLowerCase();

    if (normalizedMode === 'same_rotation') {
      mesh2.computeWorldMatrix(true);
      targetQuaternion = new flock.BABYLON.Quaternion();
      mesh2.getWorldMatrix().decompose(undefined, targetQuaternion);
    } else {
      const p1 =
        flock._collectionCentre?.(meshName1) ??
        mesh1.getAbsolutePosition?.() ??
        mesh1.absolutePosition;
      const p2 =
        flock._collectionCentre?.(meshName2) ??
        mesh2.getAbsolutePosition?.() ??
        mesh2.absolutePosition;
      const dir = p2.subtract(p1);

      if (dir.lengthSquared() === 0) return;

      dir.normalize();
      targetQuaternion = flock.BABYLON.Quaternion.FromLookDirectionLH(dir, flock.BABYLON.Axis.Y);
    }

    if (mesh1.parent?.getWorldMatrix && !flock._collectionTurner?.(meshName1)) {
      mesh1.parent.computeWorldMatrix(true);
      const parentRotation = new flock.BABYLON.Quaternion();
      mesh1.parent.getWorldMatrix().decompose(undefined, parentRotation);
      targetQuaternion = parentRotation.conjugate().multiply(targetQuaternion).normalize();
    }

    await this.rotateAnim(meshName1, {
      ...flock.quatToEulerDegrees(targetQuaternion),
      duration,
      reverse,
      loop,
      easing,
      __owningSignal,
    });
  },
  async animateKeyFrames(
    meshName,
    {
      keyframes,
      property,
      easing = 'Linear',
      loop = false,
      reverse = false,
      __owningSignal = flock.sectionSignal(),
    } = {}
  ) {
    if (!isAnimatableProperty(property, 'animateKeyFrames')) return;
    let mesh = await flock.whenModelReady(meshName);
    if (!flock.requireObject(mesh, { api: 'animateKeyFrames', name: meshName })) return;
    if (!canAnimate(mesh, property)) return;

    // Track active animations by property name to allow simultaneous
    // animations (e.g., moving and changing color at the same time)
    const activeKey = `_activeAnim_${property}`;
    if (mesh.metadata?.[activeKey]) {
      mesh.metadata[activeKey].stop();
    }

    // Material resolution for color/alpha properties
    if (property === 'color' || property === 'alpha') {
      const findFirstDescendantWithMaterial = (m) => {
        if (m.material) return m;
        const descendants = m.getDescendants();
        for (const descendant of descendants) {
          if (descendant.material) return descendant;
        }
        return null;
      };
      mesh = findFirstDescendantWithMaterial(mesh) || mesh;
    }

    let propertyToAnimate;
    if (property === 'color') {
      if (flock.isLine(mesh)) flock.ownLineMaterial(mesh);
      propertyToAnimate = flock.isLine(mesh)
        ? LINE_COLOUR_PATH
        : mesh.material?.diffuseColor !== undefined
          ? 'material.diffuseColor'
          : 'material.albedoColor';
    } else if (property === 'alpha') {
      propertyToAnimate = 'material.alpha';
    } else if (property === 'drawn') {
      flock.ownLineMaterial(mesh);
      propertyToAnimate = LINE_DRAWN_PATH;
    } else {
      propertyToAnimate = property;
    }

    const fps = 30;
    const animationType =
      property === 'color'
        ? flock.BABYLON.Animation.ANIMATIONTYPE_COLOR3
        : ['position', 'rotation', 'scaling'].includes(property)
          ? flock.BABYLON.Animation.ANIMATIONTYPE_VECTOR3
          : flock.BABYLON.Animation.ANIMATIONTYPE_FLOAT;

    const keyframeAnimation = new flock.BABYLON.Animation(
      'keyframeAnimation',
      propertyToAnimate,
      fps,
      animationType,
      flock.BABYLON.Animation.ANIMATIONLOOPMODE_CYCLE
    );

    // Apply the requested easing function
    if (
      easing !== 'Linear' &&
      typeof flock.BABYLON[easing] === 'function' &&
      flock.BABYLON[easing].prototype instanceof flock.BABYLON.EasingFunction
    ) {
      const ease = new flock.BABYLON[easing]();
      ease.setEasingMode(flock.BABYLON.EasingFunction.EASINGMODE_EASEINOUT);
      keyframeAnimation.setEasingFunction(ease);
    }

    let currentFrame = 0;
    const forwardKeyframes = keyframes.map((keyframe) => {
      let value;
      if (property === 'color') {
        value = flock.BABYLON.Color3.FromHexString(flock.getColorFromString(keyframe.value));
      } else if (['position', 'rotation', 'scaling'].includes(property)) {
        if (isVector(keyframe.value)) {
          value =
            property === 'rotation'
              ? new flock.BABYLON.Vector3(
                  flock.BABYLON.Tools.ToRadians(keyframe.value.x),
                  flock.BABYLON.Tools.ToRadians(keyframe.value.y),
                  flock.BABYLON.Tools.ToRadians(keyframe.value.z)
                )
              : new flock.BABYLON.Vector3(keyframe.value.x, keyframe.value.y, keyframe.value.z);
        } else if (typeof keyframe.value === 'string') {
          const v = keyframe.value.match(/-?\d+(\.\d+)?/g).map(parseFloat);
          value =
            property === 'rotation'
              ? new flock.BABYLON.Vector3(
                  flock.BABYLON.Tools.ToRadians(v[0] || 0),
                  flock.BABYLON.Tools.ToRadians(v[1] || 0),
                  flock.BABYLON.Tools.ToRadians(v[2] || 0)
                )
              : new flock.BABYLON.Vector3(v[0] || 0, v[1] || 0, v[2] || 0);
        }
      } else if (property === 'drawn') {
        value = flock._parseKeyframeValue(property, keyframe.value, mesh);
      } else {
        value = parseFloat(keyframe.value);
      }

      const frame = currentFrame;
      currentFrame += Math.round((keyframe.duration || 1) * fps);
      return { frame, value };
    });

    // Handle smooth looping by returning to the start value
    if (loop && !reverse && forwardKeyframes.length > 0) {
      forwardKeyframes.push({
        frame: currentFrame,
        value: forwardKeyframes[0].value,
      });
      currentFrame += fps;
    }

    const reverseKeyframes = reverse ? mirrorKeyframes(forwardKeyframes) : [];

    const allKeyframes = [...forwardKeyframes, ...reverseKeyframes];
    if (allKeyframes.length <= 1) return;

    keyframeAnimation.setKeys(allKeyframes);

    if (property === 'alpha' && mesh.material) {
      flock._prepareMaterialForAlphaAnimation(mesh);
    }

    const lastFrame = allKeyframes[allKeyframes.length - 1].frame;
    if (property.startsWith('scaling')) holdAnchorWhileScaling(mesh);
    const movesBody = property === 'position' || property === 'rotation';
    const drive = movesBody ? driveBody(mesh) : null;

    const animatable = flock.scene.beginDirectAnimation(
      mesh,
      [keyframeAnimation],
      0,
      lastFrame,
      loop
    );
    if (drive) animatable.onAnimationLoopObservable.add(() => drive.teleport());

    mesh.metadata = mesh.metadata || {};
    mesh.metadata[activeKey] = animatable;
    flock.onSectionStop(() => {
      if (mesh.metadata?.[activeKey] === animatable) animatable.stop();
    }, __owningSignal);

    return new Promise((resolve) => {
      animatable.onAnimationEndObservable.add(() => {
        if (mesh.metadata[activeKey] === animatable) {
          mesh.metadata[activeKey] = null;
        }
        drive?.release();
        resolve();
      });
    });
  },
  async createAnimation(
    animationGroupName,
    meshName,
    {
      property,
      keyframes,
      easing = 'Linear',
      loop = false,
      reverse = false,
      mode = 'START',
      // Captured here, before any real await - tags the group for
      // unloadSection's sweep, so a reload/unload race doesn't matter here
      // the way it does for signal-based cleanup (see onStop).
      __owningSection = flock._currentSection,
    } = {}
  ) {
    if (!isAnimatableProperty(property, 'createAnimation')) return animationGroupName;
    // Generate a unique name if one isn't provided
    animationGroupName = animationGroupName || `animation_${flock.scene.getUniqueId()}`;

    // Get or create the animation group
    let animationGroup = flock.scene.getAnimationGroupByName(animationGroupName);
    if (!animationGroup) {
      animationGroup = new flock.BABYLON.AnimationGroup(animationGroupName, flock.scene);
    }
    // Reassigned every call, not just on creation, so reuse transfers ownership.
    animationGroup.sectionOwner = __owningSection;

    const named = await flock.whenModelReady(meshName);
    if (!flock.requireMesh(named, { api: 'createAnimation', name: meshName })) {
      return animationGroupName;
    }
    const mesh = animationTarget(named, property);
    if (!canAnimate(mesh, property)) return animationGroupName;

    if (property === 'alpha') {
      flock.ensureUniqueMaterial(mesh);
    }

    // Determine target meshes (handling alpha for descendants)
    const meshesToAnimate =
      property === 'alpha' ? [mesh, ...mesh.getDescendants()].filter((m) => m.material) : [mesh];

    for (const targetMesh of meshesToAnimate) {
      const propertyToAnimate = flock._resolvePropertyToAnimate(property, targetMesh);
      const fps = 30;
      const animationType = flock._determineAnimationType(property);
      const loopMode = flock.BABYLON.Animation.ANIMATIONLOOPMODE_CYCLE;

      const keyframeAnimation = new flock.BABYLON.Animation(
        `${animationGroupName}_${property}`,
        propertyToAnimate,
        fps,
        animationType,
        loopMode
      );

      // Convert seconds to frames
      const forwardKeyframes = keyframes.map((keyframe) => ({
        frame: Math.round((keyframe.duration || 0) * fps),
        value: flock._parseKeyframeValue(property, keyframe.value, targetMesh),
      }));

      // Ensure a starting keyframe at frame 0
      if (!forwardKeyframes.some((k) => k.frame === 0)) {
        let currentValue;
        if (property === 'alpha') {
          currentValue = targetMesh.material?.alpha ?? 1;
        } else if (property === 'drawn') {
          currentValue = targetMesh.greasedLineMaterial?.visibility ?? 1;
        } else if (['color', 'colour', 'diffuseColor'].includes(property)) {
          currentValue =
            (flock.isLine(targetMesh) && targetMesh.material.emissiveColor.clone()) ||
            targetMesh.material?.diffuseColor?.clone() ||
            flock.BABYLON.Color3.FromHexString('#ffffff');
        } else {
          currentValue = targetMesh[propertyToAnimate];
          if (currentValue?.clone) currentValue = currentValue.clone();
        }

        forwardKeyframes.unshift({ frame: 0, value: currentValue });
      }

      // Generate reverse keyframes
      const reverseKeyframes = reverse ? mirrorKeyframes(forwardKeyframes) : [];

      const allKeyframes = [...forwardKeyframes, ...reverseKeyframes];

      // Descendants are targets too, and a say label's text plane needs blending
      // whether or not its own keyframes build anything.
      if (property === 'alpha' && targetMesh.material) {
        flock._prepareMaterialForAlphaAnimation(targetMesh);
      }

      if (allKeyframes.length > 1) {
        keyframeAnimation.setKeys(allKeyframes);
      } else {
        continue;
      }

      // Apply easing using the internal helper
      flock._applyEasing(keyframeAnimation, easing);

      // Link animation to group
      if (property.startsWith('scaling')) holdAnchorWhileScaling(targetMesh);
      flock._addAnimationToGroup(animationGroup, keyframeAnimation, targetMesh);
    }

    if (animationGroup.targetedAnimations.length === 0) {
      return animationGroupName;
    }

    // Handle Playback Modes
    if (mode === 'START' || mode === 'AWAIT') {
      animationGroup.play(loop);

      if (mode === 'AWAIT') {
        return new Promise((resolve) => {
          animationGroup.onAnimationEndObservable.addOnce(() => {
            resolve(animationGroupName);
          });
        });
      }
    } else if (mode === 'CREATE') {
      animationGroup.stop();
      animationGroup.onAnimationGroupPlayObservable.clear();
    }

    return animationGroupName;
  },
  async animateProperty(
    meshName,
    {
      property,
      targetValue,
      duration = 1,
      reverse = false,
      loop = false,
      easing = 'Linear',
      mode = 'AWAIT',
    } = {}
  ) {
    if (!isAnimatableProperty(property, 'animateProperty')) return;
    const named = await flock.whenModelReady(meshName);
    if (!flock.requireObject(named, { api: 'animateProperty', name: meshName })) return;
    const mesh = animationTarget(named, property);
    if (!canAnimate(mesh, property)) return;

    // Track active animations by property to allow cancellation of
    // overlapping animations on the same property (e.g., two scale changes)
    const activeKey = `_activeAnim_${property}`;
    if (mesh.metadata?.[activeKey]) {
      mesh.metadata[activeKey].stop();
    }

    const fps = 30;
    const frames = fps * duration;
    const propertyToAnimate = flock._resolvePropertyToAnimate(property, mesh);
    const animationType = flock._determineAnimationType(property);

    const animation = new flock.BABYLON.Animation(
      `anim_${property}_${flock.scene.getUniqueId()}`,
      propertyToAnimate,
      fps,
      animationType,
      loop || reverse
        ? flock.BABYLON.Animation.ANIMATIONLOOPMODE_CYCLE
        : flock.BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT
    );

    // Apply easing
    if (
      easing !== 'Linear' &&
      typeof flock.BABYLON[easing] === 'function' &&
      flock.BABYLON[easing].prototype instanceof flock.BABYLON.EasingFunction
    ) {
      const ease = new flock.BABYLON[easing]();
      ease.setEasingMode(flock.BABYLON.EasingFunction.EASINGMODE_EASEINOUT);
      animation.setEasingFunction(ease);
    }

    // Capture the current starting value
    let startValue = flock._getCurrentPropertyValue(mesh, property, propertyToAnimate);
    if (startValue?.clone) startValue = startValue.clone();

    // Parse the target value (handling hex strings for colors, etc.)
    const parsedTarget = flock._parseKeyframeValue(property, targetValue, mesh);

    const keys = [
      { frame: 0, value: startValue },
      { frame: frames, value: parsedTarget },
    ];

    if (reverse) {
      keys.push({ frame: frames * 2, value: startValue });
    }

    animation.setKeys(keys);

    if (property === 'alpha' && mesh.material) {
      flock._prepareMaterialForAlphaAnimation(mesh);
    }
    if (property.startsWith('scaling')) holdAnchorWhileScaling(mesh);

    const animatable = flock.scene.beginDirectAnimation(
      mesh,
      [animation],
      0,
      reverse ? frames * 2 : frames,
      loop
    );

    mesh.metadata = mesh.metadata || {};
    mesh.metadata[activeKey] = animatable;

    if (mode === 'AWAIT') {
      return new Promise((resolve) => {
        animatable.onAnimationEndObservable.addOnce(() => {
          if (mesh.metadata[activeKey] === animatable) {
            mesh.metadata[activeKey] = null;
          }
          // Ensure final state is set explicitly if not reversing/looping
          if (!reverse && !loop) {
            flock._setPropertyValue(mesh, propertyToAnimate, parsedTarget);
          }
          resolve();
        });
      });
    }
  },
  playAnimationGroup(groupName) {
    const animationGroup = flock.scene.getAnimationGroupByName(groupName);
    if (animationGroup) {
      animationGroup.start();
    } else {
      flock.reportBlockError({
        key: 'animation_group_not_found',
        api: 'playAnimationGroup',
        values: { group: groupName },
      });
    }
  },
  pauseAnimationGroup(groupName) {
    const animationGroup = flock.scene.getAnimationGroupByName(groupName);
    if (animationGroup) {
      animationGroup.pause();
    } else {
      flock.reportBlockError({
        key: 'animation_group_not_found',
        api: 'pauseAnimationGroup',
        values: { group: groupName },
      });
    }
  },
  stopAnimationGroup(groupName) {
    const animationGroup = flock.scene.getAnimationGroupByName(groupName);
    if (animationGroup) {
      animationGroup.stop();
    } else {
      flock.reportBlockError({
        key: 'animation_group_not_found',
        api: 'stopAnimationGroup',
        values: { group: groupName },
      });
    }
  },
  _isUnsafePropertyPath(parts) {
    // Guard against prototype pollution via crafted property paths
    // (e.g. "__proto__.polluted" or "constructor.prototype.polluted").
    return parts.some(
      (part) => part === '__proto__' || part === 'constructor' || part === 'prototype'
    );
  },
  _getCurrentPropertyValue(mesh, property, propertyToAnimate) {
    const parts = propertyToAnimate.split('.');
    if (flock._isUnsafePropertyPath(parts)) return undefined;
    let obj = mesh;
    for (const part of parts) {
      if (obj == null) return undefined;
      obj = obj[part];
    }
    return obj;
  },
  _setPropertyValue(mesh, propertyToAnimate, value) {
    const parts = propertyToAnimate.split('.');
    if (flock._isUnsafePropertyPath(parts)) return;
    let obj = mesh;
    for (let i = 0; i < parts.length - 1; i++) {
      if (obj == null) return;
      obj = obj[parts[i]];
    }
    if (obj != null) {
      obj[parts[parts.length - 1]] = value;
    }
  },
  // An alpha animation writes material.alpha directly, so nothing else sets up
  // the blending it needs.
  _prepareMaterialForAlphaAnimation(mesh) {
    const material = mesh.material;
    if (!material) return;
    material.transparencyMode = flock.BABYLON.Material.MATERIAL_ALPHABLEND;
    material.markAsDirty(flock.BABYLON.Material.MiscDirtyFlag);
  },
  _resolvePropertyToAnimate(property, mesh) {
    if (!mesh) {
      flock.reportBlockError({
        key: 'object_not_found',
        api: 'animate',
      });
      return null;
    }

    switch (property) {
      case 'color':
        flock.ensureUniqueMaterial(mesh);
        if (flock.isLine(mesh)) return LINE_COLOUR_PATH;
        return mesh.material?.diffuseColor !== undefined
          ? 'material.diffuseColor'
          : 'material.albedoColor';

      case 'diffuseColor':
        flock.ensureUniqueMaterial(mesh);
        return 'material.diffuseColor';

      case 'albedoColor':
        flock.ensureUniqueMaterial(mesh);
        return 'material.albedoColor';

      case 'alpha':
        return 'material.alpha';

      case 'drawn':
        flock.ownLineMaterial(mesh);
        return LINE_DRAWN_PATH;

      default:
        // Handle rotation.x, rotation.y, rotation.z with quaternions
        if (
          ['rotation.x', 'rotation.y', 'rotation.z'].includes(property) &&
          mesh.rotationQuaternion // Only applies if using quaternions
        ) {
          return 'rotationQuaternion'; // Map to rotationQuaternion
        }

        // Leave everything else unchanged
        return property;
    }
  },
  _determineAnimationType(property) {
    // Handle rotation.x, rotation.y, rotation.z with quaternions
    if (['rotation.x', 'rotation.y', 'rotation.z'].includes(property)) {
      return flock.BABYLON.Animation.ANIMATIONTYPE_QUATERNION; // Quaternion type
    }

    switch (property) {
      case 'color':
      case 'diffuseColor':
      case 'albedoColor':
        return flock.BABYLON.Animation.ANIMATIONTYPE_COLOR3;

      case 'position':
      case 'rotation':
      case 'scaling':
        return flock.BABYLON.Animation.ANIMATIONTYPE_VECTOR3; // Full Vector3 properties

      default:
        return flock.BABYLON.Animation.ANIMATIONTYPE_FLOAT; // Scalars like position.x and scaling.x
    }
  },
  _parseKeyframeValue(property, value, mesh) {
    // Handle quaternion rotation for rotation.x, rotation.y, and rotation.z
    if (
      ['rotation.x', 'rotation.y', 'rotation.z'].includes(property) &&
      mesh.rotationQuaternion // Only applies if using quaternions
    ) {
      // Ensure the quaternion exists
      if (!mesh.rotationQuaternion) {
        mesh.rotationQuaternion = flock.BABYLON.Quaternion.FromEulerVector(
          mesh.rotation || flock.BABYLON.Vector3.Zero()
        );
      }

      // Convert quaternion to Euler angles
      const euler = mesh.rotationQuaternion.toEulerAngles();

      // Update the specified axis (convert degrees to radians)
      const radians = flock.BABYLON.Tools.ToRadians(value); // Degrees → Radians
      switch (property) {
        case 'rotation.x':
          euler.x = radians;
          break;
        case 'rotation.y':
          euler.y = radians;
          break;
        case 'rotation.z':
          euler.z = radians;
          break;
      }

      // Return the updated quaternion
      return flock.BABYLON.Quaternion.RotationYawPitchRoll(euler.y, euler.x, euler.z);
    }

    // Handle full Vector3 rotations
    if (property.startsWith('rotation')) {
      if (isVector(value)) {
        return new flock.BABYLON.Vector3(
          flock.BABYLON.Tools.ToRadians(value.x || 0),
          flock.BABYLON.Tools.ToRadians(value.y || 0),
          flock.BABYLON.Tools.ToRadians(value.z || 0)
        );
      } else if (typeof value === 'string') {
        const vectorValues = value.match(/-?\d+(\.\d+)?/g).map(Number);
        return new flock.BABYLON.Vector3(
          flock.BABYLON.Tools.ToRadians(vectorValues[0] || 0),
          flock.BABYLON.Tools.ToRadians(vectorValues[1] || 0),
          flock.BABYLON.Tools.ToRadians(vectorValues[2] || 0)
        );
      }
    }

    if (property === 'drawn') {
      const percent = parseFloat(value);
      return Number.isFinite(percent) ? Math.max(0, Math.min(1, percent / 100)) : 1;
    }

    // Colors remain unchanged
    if (['color', 'diffuseColor', 'albedoColor'].includes(property)) {
      return flock.BABYLON.Color3.FromHexString(flock.getColorFromString(value));
    }

    // Handle position and scaling as Vector3
    if (['position', 'scaling'].some((p) => property.startsWith(p))) {
      if (isVector(value)) {
        return new flock.BABYLON.Vector3(value.x, value.y, value.z);
      } else if (typeof value === 'string') {
        const vectorValues = value.match(/-?\d+(\.\d+)?/g).map(Number);
        return new flock.BABYLON.Vector3(
          vectorValues[0] || 0,
          vectorValues[1] || 0,
          vectorValues[2] || 0
        );
      }
    }

    // Scalar values for properties like position.x, scaling.x
    if (/\.(x|y|z)$/.test(property)) {
      return parseFloat(value); // Scalar values remain unchanged
    }

    return parseFloat(value); // Default for scalar properties
  },
  _findFirstDescendantWithMaterial(mesh) {
    if (mesh.material) return mesh;
    const descendants = mesh.getDescendants();
    return descendants.find((descendant) => descendant.material) || null;
  },
  _addAnimationToGroup(animationGroup, animation, target) {
    const stale = animationGroup.targetedAnimations.filter(
      (ta) => ta.target === target && ta.animation.targetProperty === animation.targetProperty
    );
    if (stale.length) {
      for (const ta of stale) animationGroup.removeTargetedAnimation(ta.animation);
      const keySets = [
        ...animationGroup.targetedAnimations.map((ta) => ta.animation.getKeys()),
        animation.getKeys(),
      ];
      animationGroup.from = Math.min(...keySets.map((keys) => keys[0].frame));
      animationGroup.to = Math.max(...keySets.map((keys) => keys[keys.length - 1].frame));
    }

    // Add the animation to the group
    animationGroup.addTargetedAnimation(animation, target);

    if (animationGroup.isStarted) {
      // Get the current frame of the first animation in the group
      const currentFrame =
        animationGroup.targetedAnimations[0]?.animation.runtimeAnimations[0]?.currentFrame;

      if (currentFrame !== undefined) {
        // Find the RuntimeAnimation for the newly added animation
        const runtimeAnimation = animation.runtimeAnimations.find((ra) => ra.target === target);

        if (runtimeAnimation) {
          runtimeAnimation.goToFrame(currentFrame);
        }
      } else {
        console.warn('Could not retrieve the current frame for synchronisation.');
      }
    }
  },
  animateFrom(groupName, timeInSeconds) {
    const animationGroup = flock.scene.getAnimationGroupByName(groupName);
    if (animationGroup) {
      const animation = animationGroup.targetedAnimations[0]?.animation;
      if (!animation) {
        console.warn(`Animation group '${groupName}' has no animations.`);
        return;
      }

      const fps = animation.framePerSecond;
      const frame = timeInSeconds * fps;

      animationGroup.goToFrame(frame);
      animationGroup.play();
    } else {
      console.warn(`Animation group '${groupName}' not found.`);
    }
  },
  _applyEasing(animation, easing) {
    let easingFunction;

    switch (easing.toLowerCase()) {
      case 'ease-in':
        easingFunction = new flock.BABYLON.QuadraticEase();
        easingFunction.setEasingMode(flock.BABYLON.EasingFunction.EASINGMODE_EASEIN);
        break;
      case 'ease-out':
        easingFunction = new flock.BABYLON.QuadraticEase();
        easingFunction.setEasingMode(flock.BABYLON.EasingFunction.EASINGMODE_EASEOUT);
        break;
      case 'ease-in-out':
        easingFunction = new flock.BABYLON.QuadraticEase();
        easingFunction.setEasingMode(flock.BABYLON.EasingFunction.EASINGMODE_EASEINOUT);
        break;
      case 'linear':
      default:
        easingFunction = null; // No easing for linear
        break;
    }

    if (easingFunction) {
      animation.setEasingFunction(easingFunction);
    }
  },
  stopAnimations(modelName) {
    return new Promise((resolve) => {
      flock.whenModelReady(modelName, (mesh) => {
        if (!flock.requireObject(mesh, { api: 'stopAnimations', name: modelName })) {
          resolve();
          return;
        }
        if (mesh.animations) {
          flock.scene.stopAnimation(mesh);
        }

        if (mesh.animationGroups) {
          mesh.animationGroups.forEach((group) => {
            group.stop();
          });
        }
        resolve();
      });
    });
  },
  stopAnimationsTargetingMesh(scene, mesh) {
    scene.animationGroups.forEach(function (animationGroup) {
      let targets = animationGroup.targetedAnimations.map(function (targetedAnimation) {
        return targetedAnimation.target;
      });

      if (targets.includes(mesh) || flock._animationGroupTargetsDescendant(animationGroup, mesh)) {
        animationGroup.stop();
      }
    });
  },
  _animationGroupTargetsDescendant(animationGroup, parentMesh) {
    let descendants = parentMesh.getDescendants();
    for (let targetedAnimation of animationGroup.targetedAnimations) {
      let target = targetedAnimation.target;
      if (descendants.includes(target)) {
        return true;
      }
    }
    return false;
  },
  _activateAnimation(
    mesh,
    meshOrGroup,
    retargetedGroup,
    animationName,
    loop,
    restart,
    requestCounter
  ) {
    // Verify this is still the current request
    if (mesh.metadata?.requestCounter !== requestCounter) {
      return; // Newer request superseded this one
    }

    if (mesh.metadata?.requestedAnimationName !== animationName) {
      return; // Different animation now requested
    }

    // Stop previous animation
    if (
      mesh._currentAnimGroup &&
      mesh._currentAnimGroup !== retargetedGroup &&
      mesh._currentAnimGroup.isPlaying
    ) {
      mesh._currentAnimGroup.stop();
      mesh._currentAnimGroup = null;
    }

    mesh._currentAnimGroup = retargetedGroup;
    mesh.metadata.currentAnimationName = animationName;

    // Update physics shape
    const physicsMesh = meshOrGroup;
    updateCapsuleShapeForAnimation(physicsMesh, animationName);

    // Start animation
    if (!retargetedGroup.isPlaying || restart) {
      retargetedGroup.stop();
      retargetedGroup.reset();
      retargetedGroup.start(loop);
    }
  },
  _getCurrentAnimationInfo(meshOrGroup) {
    const findMeshWithSkeleton = (rootMesh) => {
      if (rootMesh?.skeleton) return rootMesh;
      if (rootMesh?.getChildMeshes) {
        for (const child of rootMesh.getChildMeshes()) {
          if (child.skeleton) return child;
        }
      }
      return null;
    };

    const mesh = findMeshWithSkeleton(meshOrGroup);
    if (!mesh || !mesh.metadata) return null;

    const scene = mesh.getScene?.();
    const animName = mesh.metadata.currentAnimationName || null;
    if (!animName || !scene) return { name: null, isLooping: false, isPlaying: false };

    // groups are named like `${mesh.name}.${animName}`
    const expectedGroupName = `${mesh.name}.${animName}`;

    const group =
      scene.getAnimationGroupByName?.(expectedGroupName) ||
      scene.animationGroups?.find((g) => g.name === expectedGroupName) ||
      // fallback if naming ever changes:
      scene.animationGroups?.find((g) => g.name?.endsWith?.(`.${animName}`)) ||
      null;

    return {
      name: animName,
      isLooping: group ? !!group.loopAnimation : false,
      isPlaying: group ? !!group.isPlaying : false,
      groupName: group?.name ?? null,
    };
  },
  async _switchToAnimationLoad(
    scene,
    meshOrGroup,
    animationName,
    loop = true,
    restart = false,
    play = true,
    blendDuration = 0.3
  ) {
    const findMeshWithSkeleton = (rootMesh) => {
      if (rootMesh?.skeleton) return rootMesh;
      if (rootMesh?.getChildMeshes) {
        for (const child of rootMesh.getChildMeshes()) {
          if (child.skeleton) return child;
        }
      }
      return null;
    };

    const mesh = findMeshWithSkeleton(meshOrGroup);
    if (!mesh || !mesh.skeleton) return null;

    if (!mesh.metadata) mesh.metadata = {};
    if (!mesh.metadata.animationGroups) mesh.metadata.animationGroups = Object.create(null);
    const cache = mesh.metadata.animationGroups;

    // Only record "intent" when we actually plan to play something now.
    if (play) {
      mesh.metadata.requestedAnimationName = animationName;
    }

    // Resolve or load the animation group (promise-cached)
    let retargetedGroup;
    if (cache[animationName]) {
      retargetedGroup =
        typeof cache[animationName].then === 'function'
          ? await cache[animationName]
          : cache[animationName];
    } else {
      cache[animationName] = (async () => {
        const modelName = meshOrGroup.metadata?.modelName;
        const animationFile =
          typeof blockNames !== 'undefined' && blockNames.includes(modelName)
            ? animationName + '_Block'
            : animationName;

        let animImport;
        try {
          animImport = await flock.BABYLON.SceneLoader.LoadAssetContainerAsync(
            flock.animationPath,
            assetName(animationFile + '.glb'),
            flock.scene,
            undefined,
            undefined,
            {
              gltf: {
                animationStartMode: flock.BABYLON_LOADER.GLTFLoaderAnimationStartMode.NONE,
              },
            }
          );
        } catch {
          if (flock.isDebugLoggingEnabled()) {
            console.warn(
              `Animation '${animationName}' is not available for '${meshOrGroup.name}'.`
            );
          }
          return null;
        }

        const animGroup = animImport.animationGroups.find(
          (ag) => ag.name === animationName && ag.targetedAnimations.length > 0
        );
        if (!animGroup) {
          animImport.dispose();
          return null;
        }

        const skeleton = mesh.skeleton;
        if (!skeleton || !skeleton.bones) {
          animImport.dispose();
          return null;
        }

        const boneMap = {};
        const tnMap = {};
        skeleton.bones.forEach((b) => {
          boneMap[b.name] = b;
          if (b._linkedTransformNode) mapNode(tnMap, b._linkedTransformNode);
        });

        const newGroup = new flock.BABYLON.AnimationGroup(`${mesh.name}.${animationName}`, scene);
        for (const ta of animGroup.targetedAnimations) {
          let target = null;
          if (ta.target instanceof flock.BABYLON.Bone) target = boneMap[ta.target.name];
          else if (ta.target instanceof flock.BABYLON.TransformNode) target = tnMap[ta.target.name];
          if (target && ta.animation?.targetProperty !== 'scaling') {
            const animCopy = ta.animation.clone(`${ta.animation.name}_${mesh.name}`);
            newGroup.addTargetedAnimation(animCopy, target);
          }
        }

        animImport.dispose();
        return newGroup;
      })();

      retargetedGroup = await cache[animationName];
      cache[animationName] = retargetedGroup;
    }

    if (!retargetedGroup) return null;

    // If this was a preload (play === false), do NOT switch or start anything.
    if (!play) {
      return retargetedGroup;
    }

    // Only activate if this is still the latest requested animation.
    if (mesh.metadata.requestedAnimationName !== animationName) {
      return retargetedGroup;
    }

    const previousGroup = mesh._currentAnimGroup;
    const outgoingGroup =
      previousGroup && previousGroup !== retargetedGroup && previousGroup.isPlaying
        ? previousGroup
        : null;

    mesh._currentAnimGroup = retargetedGroup;
    mesh.metadata.currentAnimationName = animationName;

    // Update physics shape based on animation
    const physicsMesh = meshOrGroup;

    updateCapsuleShapeForAnimation(physicsMesh, animationName);

    const shouldBlend =
      blendDuration > 0 &&
      previousGroup !== null &&
      previousGroup !== retargetedGroup &&
      mesh._animationEverPlayed;
    if (shouldBlend) {
      // Always stop the outgoing animation immediately and freeze its pose
      if (outgoingGroup) {
        outgoingGroup.stop();
      }
      const snap = flock._createCurrentPoseGroup(mesh, scene);
      let effectiveOutgoing = null;
      if (snap) {
        snap._isSnapshot = true;
        snap.start(true, 1.0, 0, 1, false);
        snap.setWeightForAllAnimatables(1);
        effectiveOutgoing = snap;
      }
      mesh._animationEverPlayed = true;
      retargetedGroup.stop();
      retargetedGroup.start(loop);
      flock._blendAnimationGroups(effectiveOutgoing, retargetedGroup, blendDuration, scene, mesh);
    } else {
      if (outgoingGroup) {
        outgoingGroup.stop();
      }
      if (!retargetedGroup.isPlaying || restart) {
        retargetedGroup.stop();
        retargetedGroup.reset();
        retargetedGroup.start(loop);
        retargetedGroup.setWeightForAllAnimatables(1);
        mesh._animationEverPlayed = true;
      }
    }

    return retargetedGroup;
  },

  async _playAnimationLoad(
    meshName,
    { animationName, loop = false, restart = true, blendDuration = 0.3 } = {}
  ) {
    if (!animationName) {
      console.warn(`No animationName provided for playAnimation on mesh '${meshName}'.`);
      return;
    }
    const mesh = flock.scene.getMeshByName(meshName);
    if (!mesh) {
      console.error(`Mesh '${meshName}' not found for animation.`);
      return;
    }
    // Await the AnimationGroup from switchToAnimationLoad, which handles caching and remap
    const animGroup = await flock._switchToAnimationLoad(
      flock.scene,
      mesh,
      animationName,
      loop,
      restart,
      true,
      blendDuration
    );
    if (!animGroup) {
      if (flock.isDebugLoggingEnabled())
        console.warn(`Animation '${animationName}' not found or failed for mesh '${meshName}'.`);
      return;
    }
    return new Promise((resolve) => {
      if (animGroup.onAnimationGroupEndObservable) {
        const observer = animGroup.onAnimationGroupEndObservable.add(() => {
          animGroup.onAnimationGroupEndObservable.remove(observer);
          resolve();
        });
      } else {
        resolve();
      }
    });
  },
  switchToAnimation(
    scene,
    meshOrGroup,
    animationName,
    loop = true,
    restart = false,
    play = true,
    blendDuration = 0.3
  ) {
    const modelName = meshOrGroup.metadata?.modelName;

    if (modelAnimationNames.includes(modelName)) {
      return flock._switchToAnimationModel(
        scene,
        meshOrGroup,
        animationName,
        loop,
        restart,
        blendDuration,
        play
      );
    } else if (flock.separateAnimations) {
      return flock._switchToAnimationLoad(
        scene,
        meshOrGroup,
        animationName,
        loop,
        restart,
        play,
        blendDuration
      );
    } else {
      return flock._switchToAnimationModel(
        scene,
        meshOrGroup,
        animationName,
        loop,
        restart,
        blendDuration,
        play
      );
    }
  },

  _createCurrentPoseGroup(skeletonMesh, scene) {
    const skeleton = skeletonMesh.skeleton;
    if (!skeleton) return null;

    const group = new flock.BABYLON.AnimationGroup('__pose_snapshot__', scene);

    for (const bone of skeleton.bones) {
      const tn = bone._linkedTransformNode;
      if (!tn) continue;

      if (tn.rotationQuaternion) {
        const q = tn.rotationQuaternion.clone();
        const anim = new flock.BABYLON.Animation(
          `__pose_rot_${bone.name}`,
          'rotationQuaternion',
          30,
          flock.BABYLON.Animation.ANIMATIONTYPE_QUATERNION,
          flock.BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT
        );
        anim.setKeys([
          { frame: 0, value: q },
          { frame: 1, value: q },
        ]);
        group.addTargetedAnimation(anim, tn);
      }

      {
        const p = tn.position.clone();
        const anim = new flock.BABYLON.Animation(
          `__pose_pos_${bone.name}`,
          'position',
          30,
          flock.BABYLON.Animation.ANIMATIONTYPE_VECTOR3,
          flock.BABYLON.Animation.ANIMATIONLOOPMODE_CONSTANT
        );
        anim.setKeys([
          { frame: 0, value: p },
          { frame: 1, value: p },
        ]);
        group.addTargetedAnimation(anim, tn);
      }
    }

    if (group.targetedAnimations.length === 0) {
      group.dispose();
      return null;
    }

    return group;
  },

  _blendAnimationGroups(outgoingGroup, incomingGroup, blendDuration, scene, mesh, onComplete) {
    if (!incomingGroup || blendDuration <= 0) return;

    if (mesh && mesh._activeBlend) {
      const prev = mesh._activeBlend;
      scene.onBeforeRenderObservable.remove(prev.observer);
      if (prev.outgoingGroup && prev.outgoingGroup !== incomingGroup) {
        prev.outgoingGroup.stop();
        if (prev.outgoingGroup._isSnapshot) prev.outgoingGroup.dispose();
      }
      if (prev.incomingGroup !== incomingGroup) {
        prev.incomingGroup.setWeightForAllAnimatables(1);
      }
      mesh._activeBlend = null;
    }

    let elapsed = 0;
    let lastBlendTime = performance.now();
    incomingGroup.setWeightForAllAnimatables(0);
    const observer = scene.onBeforeRenderObservable.add(() => {
      const now = performance.now();
      const dt = (now - lastBlendTime) / 1000;
      lastBlendTime = now;
      if (flock.isPaused()) return;
      elapsed += dt;
      const t = Math.min(elapsed / blendDuration, 1);
      incomingGroup.setWeightForAllAnimatables(t);
      if (outgoingGroup) outgoingGroup.setWeightForAllAnimatables(1 - t);
      if (t >= 1) {
        scene.onBeforeRenderObservable.remove(observer);
        if (mesh) mesh._activeBlend = null;
        if (outgoingGroup) {
          outgoingGroup.stop();
          if (outgoingGroup._isSnapshot) outgoingGroup.dispose();
        }
        incomingGroup.setWeightForAllAnimatables(1);
        if (onComplete) onComplete();
      }
    });

    if (mesh) mesh._activeBlend = { observer, outgoingGroup, incomingGroup };
  },
  _switchToAnimationModel(
    scene,
    meshOrGroup,
    animationName,
    loop = true,
    restart = false,
    blendDuration = 0.3,
    play = true
  ) {
    const newAnimationName = animationName;
    const findMeshWithSkeleton = (candidateRoot) => {
      if (candidateRoot?.skeleton) return candidateRoot;
      if (candidateRoot?.getChildMeshes) {
        for (const child of candidateRoot.getChildMeshes()) {
          if (child.skeleton) return child;
        }
      }
      return null;
    };
    const rootMesh = meshOrGroup;
    const skeletonMesh = findMeshWithSkeleton(rootMesh);

    if (!rootMesh) {
      console.error(`Mesh ${rootMesh?.name} not found.`);
      return null;
    }

    if (flock.flockNotReady) return null;

    if (!play) return null;

    let targetAnimationGroup = flock.scene?.animationGroups?.find(
      (group) =>
        group.name === newAnimationName && flock._animationGroupTargetsDescendant(group, rootMesh)
    );

    if (!targetAnimationGroup) {
      rootMesh.metadata = rootMesh.metadata || {};
      rootMesh.metadata.embeddedAnimationGroups =
        rootMesh.metadata.embeddedAnimationGroups || Object.create(null);

      targetAnimationGroup = rootMesh.metadata.embeddedAnimationGroups[newAnimationName] || null;

      if (!targetAnimationGroup) {
        const candidates =
          flock.scene?.animationGroups?.filter(
            (group) =>
              (group.name === newAnimationName || group.name?.endsWith?.(`.${newAnimationName}`)) &&
              group.targetedAnimations?.length > 0
          ) ?? [];
        const modelName = rootMesh.metadata?.modelName;
        const sourceGroup =
          candidates.find((group) =>
            group.targetedAnimations.some((ta) => ta.target?.metadata?.templateTag === modelName)
          ) ?? candidates[0];

        if (sourceGroup) {
          const boneMap = {};
          const tnMap = {};

          skeletonMesh?.skeleton?.bones?.forEach((b) => {
            boneMap[b.name] = b;
            if (b._linkedTransformNode) {
              mapNode(tnMap, b._linkedTransformNode);
            }
          });

          if (rootMesh.getDescendants) {
            rootMesh.getDescendants(false).forEach((node) => {
              if (node?.name) mapNode(tnMap, node);
            });
          }
          if (rootMesh?.name) {
            tnMap[rootMesh.name] = rootMesh;
          }

          const retargetedGroup = new flock.BABYLON.AnimationGroup(
            `${rootMesh.name}.${newAnimationName}`,
            scene
          );

          for (const ta of sourceGroup.targetedAnimations) {
            let target = null;
            if (ta.target instanceof flock.BABYLON.Bone) {
              target = boneMap[ta.target.name];
            } else if (ta.target instanceof flock.BABYLON.TransformNode) {
              target = tnMap[ta.target.name];
            }
            if (!target && ta.target?.name) {
              target = tnMap[ta.target.name] || null;
            }
            if (target && ta.animation) {
              const animCopy = ta.animation.clone(`${ta.animation.name}_${rootMesh.name}`);
              retargetedGroup.addTargetedAnimation(animCopy, target);
            }
          }

          if (retargetedGroup.targetedAnimations.length > 0) {
            rootMesh.metadata.embeddedAnimationGroups[newAnimationName] = retargetedGroup;
            targetAnimationGroup = retargetedGroup;
          } else {
            retargetedGroup.dispose();
          }
        }
      }
    }

    if (!targetAnimationGroup) {
      return flock._switchToAnimationLoad(
        scene,
        rootMesh,
        newAnimationName,
        loop,
        restart,
        true,
        blendDuration
      );
    }

    if (!rootMesh.animationGroups) {
      rootMesh.animationGroups = [];
      flock.stopAnimationsTargetingMesh(scene, rootMesh);
    }

    const previousGroup = rootMesh.animationGroups[0] ?? null;
    const outgoingGroup =
      previousGroup && previousGroup !== targetAnimationGroup && previousGroup.isPlaying
        ? previousGroup
        : null;

    const shouldBlend =
      blendDuration > 0 &&
      previousGroup !== null &&
      previousGroup !== targetAnimationGroup &&
      skeletonMesh?._animationEverPlayed;
    if (shouldBlend) {
      if (outgoingGroup) {
        outgoingGroup.stop();
      }
      let effectiveOutgoing = null;
      if (skeletonMesh) {
        const snap = flock._createCurrentPoseGroup(skeletonMesh, scene);
        if (snap) {
          snap._isSnapshot = true;
          snap.start(true, 1.0, 0, 1, false);
          snap.setWeightForAllAnimatables(1);
          effectiveOutgoing = snap;
        }
      }
      if (skeletonMesh) skeletonMesh._animationEverPlayed = true;
      rootMesh.animationGroups[0] = targetAnimationGroup;
      targetAnimationGroup.stop();
      targetAnimationGroup.start(
        loop,
        1.0,
        targetAnimationGroup.from,
        targetAnimationGroup.to,
        false
      );
      flock._blendAnimationGroups(
        effectiveOutgoing,
        targetAnimationGroup,
        blendDuration,
        scene,
        rootMesh
      );
    } else {
      if (outgoingGroup) {
        flock.stopAnimationsTargetingMesh(scene, rootMesh);
        outgoingGroup.stop();
        rootMesh.animationGroups = [];
      } else if (
        rootMesh.animationGroups[0] &&
        rootMesh.animationGroups[0] !== targetAnimationGroup
      ) {
        flock.stopAnimationsTargetingMesh(scene, rootMesh);
        rootMesh.animationGroups[0].stop();
        rootMesh.animationGroups = [];
      }

      if (
        !rootMesh.animationGroups[0] ||
        (rootMesh.animationGroups[0] === targetAnimationGroup && restart)
      ) {
        flock.stopAnimationsTargetingMesh(scene, rootMesh);
        rootMesh.animationGroups[0] = targetAnimationGroup;
        rootMesh.animationGroups[0].reset();
        rootMesh.animationGroups[0].stop();
        rootMesh.animationGroups[0].start(
          loop,
          1.0,
          targetAnimationGroup.from,
          targetAnimationGroup.to,
          false
        );
        rootMesh.animationGroups[0].setWeightForAllAnimatables(1);
        if (skeletonMesh) skeletonMesh._animationEverPlayed = true;
      }
    }

    // Update physics shape based on animation
    const physicsMesh = rootMesh;

    updateCapsuleShapeForAnimation(physicsMesh, animationName);

    return targetAnimationGroup;
  },

  async _playAnimationModel(
    meshName,
    { animationName, loop = false, restart = true, blendDuration = 0.3 } = {}
  ) {
    if (!animationName) {
      console.warn(`No animationName provided for playAnimation on mesh '${meshName}'.`);
      return;
    }
    const mesh = flock.scene.getMeshByName(meshName);
    if (!mesh) {
      console.error(`Mesh '${meshName}' not found for animation.`);
      return;
    }
    const animGroup = await Promise.resolve(
      flock.switchToAnimation(flock.scene, mesh, animationName, loop, restart, true, blendDuration)
    );
    if (!animGroup) {
      if (flock.isDebugLoggingEnabled())
        console.warn(`Animation '${animationName}' not found for mesh '${meshName}'.`);
      return;
    }
    return new Promise((resolve) => {
      animGroup.onAnimationEndObservable.addOnce(() => resolve());
    });
  },
};

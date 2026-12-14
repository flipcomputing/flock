import { expect } from 'chai';
import { useMockPhysicsScene } from './utils/mockSceneTestUtils.js';
import * as Blockly from 'blockly';
import { meshMap } from '../generators/generators.js';
import { bakeGroupScale, healGroupOrigin, settleGroupRotation, updateChildBlockRotations, updateScaleBlock, setGizmoManager, gizmoManager, translateGroupedMesh } from '../ui/gizmos.js';
import { suppressBlockLiveUpdates, unsuppressBlockLiveUpdates, updateMeshFromBlock, syncGroupParentOnMove, findEnclosingGroupBlock, setGroupSelectionFollower, getColorRoot, handleMaterialOrColorChange, updateBlockColorAndHighlight } from '../ui/blockmesh.js';
import { findInitialSize, getInitialSizeValues } from '../ui/initialTransform.js';
import { getArrangeMembers } from '../ui/groupArrange.js';

function configureDraco(BABYLON) {
  const base = import.meta?.env?.BASE_URL ?? '/';
  const root = base.endsWith('/') ? base : `${base}/`;

  BABYLON.DracoCompression.DefaultNumWorkers = 0;
  BABYLON.DracoCompression.Configuration = {
    decoder: {
      wasmUrl: `${root}draco/draco_wasm_wrapper_gltf.js`,
      wasmBinaryUrl: `${root}draco/draco_decoder_gltf.wasm`,
      fallbackUrl: `${root}draco/draco_decoder_gltf.js`,
    },
  };
}

async function pumpAnimation(flock, promise) {
  const interval = setInterval(() => {
    flock.scene.render();
  }, 0);
  try {
    await promise;
    flock.scene.render();
    flock.scene.render();
  } finally {
    clearInterval(interval);
  }
}

function waitForModel(flock, meshId) {
  return new Promise((resolve) => flock.whenModelReady(meshId, resolve));
}

export function runMeshHierarchyTests(flock) {
  describe('Mesh Hierarchy API @meshhierarchy', function () {
    const meshIds = [];

    afterEach(function () {
      meshIds.forEach((id) => {
        try {
          flock.dispose(id);
        } catch (e) {
          console.warn(`Failed to dispose ${id}:`, e);
        }
      });
      meshIds.length = 0;
    });

    describe('parentChild', function () {
      it('should set the child mesh parent to the parent mesh', async function () {
        const parentId = 'hierarchyParent1';
        const childId = 'hierarchyChild1';

        await flock.createBox(parentId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.createBox(childId, {
          width: 0.5,
          height: 0.5,
          depth: 0.5,
          position: [2, 0, 0],
        });
        meshIds.push(parentId, childId);

        await flock.parentChild(parentId, childId);

        const parentMesh = flock.scene.getMeshByName(parentId);
        const childMesh = flock.scene.getMeshByName(childId);
        expect(childMesh.parent).to.equal(parentMesh);
      });

      it('should keep a child turned with a parent rotated before parenting', async function () {
        const parentId = 'hierarchyPreRotParent';
        const childId = 'hierarchyPreRotChild';
        await flock.createBox(parentId, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
        await flock.createBox(childId, { width: 0.5, height: 0.5, depth: 0.5, position: [0, 1, 0] });
        meshIds.push(parentId, childId);

        await flock.rotateTo(parentId, { x: 0, y: 45, z: 0, world: true });
        await flock.rotateTo(childId, { x: 0, y: 20, z: 0, world: true });
        await flock.parentChild(parentId, childId);
        await new Promise((resolve) => setTimeout(resolve, 200));

        const childMesh = flock.scene.getMeshByName(childId);
        childMesh.computeWorldMatrix(true);
        const expected = flock.eulerDegreesToQuat(0, 65, 0);
        const worldRot = childMesh.absoluteRotationQuaternion;
        expect(
          Math.abs(flock.BABYLON.Quaternion.Dot(worldRot, expected)),
          'child world yaw'
        ).to.be.closeTo(1, 1e-3);

        const [, bodyRotation] = flock.hk._hknp.HP_Body_GetQTransform(
          childMesh.physics._pluginData.hpBodyId
        )[1];
        const dot =
          bodyRotation[0] * worldRot.x +
          bodyRotation[1] * worldRot.y +
          bodyRotation[2] * worldRot.z +
          bodyRotation[3] * worldRot.w;
        expect(Math.abs(dot), 'body follows child').to.be.closeTo(1, 1e-3);
      });

      it("should keep a child's own DO rotation relative when the DO runs after parenting", async function () {
        const boxId = 'hierarchyLateDoBox';
        await flock.createBox(boxId, { width: 1, height: 1, depth: 1, position: [0, 0, -1] });
        let doRan = false;
        let constructed;
        const doFinished = new Promise((resolve) => (constructed = resolve));
        const childId = flock.createObject({
          modelName: 'Heart.glb',
          modelId: 'hierarchyLateDoHeart',
          position: { x: 0, y: 1, z: -1 },
          callback: async (name) => {
            doRan = true;
            await flock.rotateTo(name, { x: 0, y: 57.3, z: 0 });
            constructed();
          },
        });
        meshIds.push(childId, boxId);

        await pumpAnimation(flock, flock.setParent(boxId, childId));
        expect(doRan, 'DO still pending when parented').to.equal(false);
        await flock.rotateTo(boxId, { x: -74.7, y: 0, z: 0 });
        await pumpAnimation(flock, doFinished);

        const boxMesh = flock.scene.getMeshByName(boxId);
        const childMesh = flock.scene.getMeshByName(childId);
        expect(childMesh.parent).to.equal(boxMesh);
        const sameRotation = (a, b) => Math.abs(flock.BABYLON.Quaternion.Dot(a, b));
        expect(
          sameRotation(childMesh.rotationQuaternion, flock.eulerDegreesToQuat(0, 57.3, 0)),
          'child local rotation'
        ).to.be.closeTo(1, 1e-3);
        childMesh.computeWorldMatrix(true);
        expect(
          sameRotation(childMesh.absoluteRotationQuaternion, flock.eulerDegreesToQuat(0, 57.3, 0)),
          'child keeps the box tilt'
        ).to.be.below(0.99);
      });

      it('should ignore parenting to a non-mesh target', async function () {
        const childId = 'hierarchyChildNonMesh';
        await flock.createBox(childId, {
          width: 0.5,
          height: 0.5,
          depth: 0.5,
          position: [2, 0, 0],
        });
        meshIds.push(childId);

        const group = new flock.BABYLON.AnimationGroup('parentNonMeshGroup', flock.scene);

        const reported = [];
        const previousOnBlockError = flock.onBlockError;
        flock.onBlockError = (info) => reported.push(info);
        try {
          await flock.parentChild('parentNonMeshGroup', childId);

          const childMesh = flock.scene.getMeshByName(childId);
          expect(childMesh.parent).to.not.equal(group);
          expect(reported).to.have.lengthOf(1);
          expect(reported[0].key).to.equal('target_not_a_mesh');
        } finally {
          flock.onBlockError = previousOnBlockError;
          group.dispose();
        }
      });

      it('should apply position offsets to the child', async function () {
        const parentId = 'hierarchyParent2';
        const childId = 'hierarchyChild2';

        await flock.createBox(parentId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.createBox(childId, {
          width: 0.5,
          height: 0.5,
          depth: 0.5,
          position: [0, 0, 0],
        });
        meshIds.push(parentId, childId);

        await flock.parentChild(parentId, childId, 1, 0, 0);

        const childMesh = flock.scene.getMeshByName(childId);
        expect(childMesh.parent).to.exist;
        // The x offset of 1 is applied directly in local space.
        // y/z are also adjusted by parent and child pivot alignments.
        expect(childMesh.position.x).to.be.closeTo(1, 0.01);
        expect(childMesh.position.z).to.be.closeTo(0, 0.01);
      });

      it("should place the child's anchor on an anchored parent's anchor", async function () {
        const parentId = 'hierarchyAnchoredParent';
        const childId = 'hierarchyAnchoredChild';

        await flock.createBox(parentId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.createBox(childId, {
          width: 0.5,
          height: 0.5,
          depth: 0.5,
          position: [3, 0, 3],
        });
        meshIds.push(parentId, childId);

        await flock.setAnchor(parentId, { x: 'MIN', y: 'MIN', z: 'MIN' });
        await flock.parentChild(parentId, childId);

        const childMesh = flock.scene.getMeshByName(childId);
        childMesh.computeWorldMatrix(true);
        const { minimumWorld, maximumWorld } = childMesh.getBoundingInfo().boundingBox;
        expect((minimumWorld.x + maximumWorld.x) / 2).to.be.closeTo(-0.5, 0.01);
        expect(minimumWorld.y).to.be.closeTo(0, 0.01);
        expect((minimumWorld.z + maximumWorld.z) / 2).to.be.closeTo(-0.5, 0.01);
      });

      it('should offset a plane child from its centre', async function () {
        const parentId = 'hierarchyPlaneHinge';
        const childId = 'hierarchyPlaneCard';

        await flock.createSphere(parentId, {
          diameterX: 0.01,
          diameterY: 0.01,
          diameterZ: 0.01,
          position: [-3, -1, -0.01],
        });
        await flock.createPlane(childId, { width: 6, height: 8, position: [0, -1, 0] });
        meshIds.push(parentId, childId);

        await flock.parentChild(parentId, childId, 3, 0, -0.01);

        const childMesh = flock.scene.getMeshByName(childId);
        childMesh.computeWorldMatrix(true);
        const center = childMesh.getBoundingInfo().boundingBox.centerWorld;
        expect(center.x).to.be.closeTo(0, 0.01);
        expect(center.y).to.be.closeTo(-1, 0.01);
        expect(center.z).to.be.closeTo(-0.02, 0.01);
      });

      it('should keep a child in place when its size is edited under a spinning parent', async function () {
        this.timeout(15000);
        const parentId = 'hierarchySizeEditParent';
        const childId = 'hierarchySizeEditChild';
        await flock.createBox(parentId, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
        await flock.createBox(childId, { width: 1, height: 2, depth: 1, position: [2, 0, 0] });
        meshIds.push(parentId, childId);

        await flock.parentChild(parentId, childId, 2, 0, 0);
        await flock.rotateTo(parentId, { x: 40, y: 0, z: 0, world: true });

        if (!Blockly.getMainWorkspace()) {
          Blockly.common?.setMainWorkspace?.(new Blockly.Workspace());
        }
        const ws = Blockly.getMainWorkspace();
        const block = ws.newBlock('create_box');
        const shadows = Object.fromEntries(
          Object.entries({ WIDTH: 1, HEIGHT: 2, DEPTH: 1 }).map(([input, v]) => {
            const n = ws.newBlock('math_number');
            n.setFieldValue(String(v), 'NUM');
            n.setShadow(true);
            block.getInput(input).connection.connect(n.outputConnection);
            return [input, n];
          })
        );
        const edit = (input, v) => {
          shadows[input].setFieldValue(String(v), 'NUM');
          updateMeshFromBlock([childMesh], block, {
            type: Blockly.Events.BLOCK_CHANGE,
            element: 'field',
            name: 'NUM',
            blockId: shadows[input].id,
          });
        };

        const parentMesh = flock.scene.getMeshByName(parentId);
        const childMesh = flock.scene.getMeshByName(childId);
        const frames = async (n) => {
          for (let i = 0; i < n; i++) {
            flock.scene.render();
            await new Promise((resolve) => setTimeout(resolve, 16));
          }
        };
        const localBase = () => {
          childMesh.computeWorldMatrix(true);
          childMesh.refreshBoundingInfo();
          const minY = childMesh.getBoundingInfo().boundingBox.minimum.y;
          const p = childMesh.position;
          return { x: p.x, y: p.y + minY * childMesh.scaling.y, z: p.z };
        };

        flock.rotateAnim(parentId, { x: 40, y: 180, z: 0, duration: 0.5, loop: true });
        try {
          await frames(10);
          const beforeQ = flock.ensureQuaternion(childMesh).clone();
          const beforeBase = localBase();

          edit('WIDTH', 3);
          await frames(5);
          edit('HEIGHT', 4);
          await frames(20);

          childMesh.refreshBoundingInfo();
          const local = childMesh.getBoundingInfo().boundingBox;
          expect(local.maximum.x - local.minimum.x, 'width applied').to.be.closeTo(3, 0.05);
          expect(local.maximum.y - local.minimum.y, 'height applied').to.be.closeTo(4, 0.05);

          const [, [shapeMin, shapeMax]] = flock.hk._hknp.HP_Shape_GetBoundingBox(
            childMesh.physics.shape._pluginData,
            [[0, 0, 0], [0, 0, 0, 1]]
          );
          expect(shapeMax[0] - shapeMin[0], 'shape width').to.be.closeTo(3, 0.1);
          expect(shapeMax[1] - shapeMin[1], 'shape height').to.be.closeTo(4, 0.1);
          expect(shapeMax[2] - shapeMin[2], 'shape depth').to.be.closeTo(1, 0.1);

          const after = localBase();
          expect(after.x, 'local anchor x').to.be.closeTo(beforeBase.x, 0.01);
          expect(after.y, 'local anchor y').to.be.closeTo(beforeBase.y, 0.01);
          expect(after.z, 'local anchor z').to.be.closeTo(beforeBase.z, 0.01);
          expect(
            Math.abs(flock.BABYLON.Quaternion.Dot(beforeQ, flock.ensureQuaternion(childMesh))),
            'local orientation preserved'
          ).to.be.closeTo(1, 0.001);
          expect(childMesh.parent).to.equal(parentMesh);
        } finally {
          flock.scene.stopAnimation(parentMesh);
          [block, ...Object.values(shadows)].forEach((b) => {
            try {
              b.dispose();
            } catch {
              /* already gone */
            }
          });
        }
      });
    });

    describe('updateChildBlockRotations with a non-group parent', function () {
      async function setUp(suffix, childNestedInParentDo) {
        const parentId = `rotSkipParent${suffix}`;
        const childId = `rotSkipChild${suffix}`;
        await flock.createBox(parentId, { width: 4, height: 1, depth: 4, position: [0, 0, 0] });
        await flock.createBox(childId, { width: 1, height: 1, depth: 1, position: [1, 0, 0] });
        meshIds.push(parentId, childId);
        const parentMesh = flock.scene.getMeshByName(parentId);
        const childMesh = flock.scene.getMeshByName(childId);
        childMesh.setParent(parentMesh);

        const rotY = { _v: 0 };
        const rotInputs = {};
        for (const name of ['X', 'Y', 'Z']) {
          const holder = name === 'Y' ? rotY : { _v: 0 };
          rotInputs[name] = {
            connection: {
              targetBlock: () => ({
                getField: (f) => (f === 'NUM' ? {} : null),
                getFieldValue: () => String(holder._v),
                setFieldValue: (nv) => {
                  holder._v = Number(nv);
                },
              }),
            },
          };
        }
        const rotateBlock = {
          id: `rotSkipRotate${suffix}`,
          type: 'rotate_to',
          disposed: false,
          getFieldValue: (f) => (f === 'MODEL' ? `rotSkipVar${suffix}` : null),
          getInput: (name) => rotInputs[name] || null,
          getNextBlock: () => null,
        };
        const parentBlock = {
          id: `rotSkipParentBlock${suffix}`,
          type: 'create_box',
          disposed: false,
          getSurroundParent: () => null,
        };
        const childBlock = {
          id: `rotSkipChildBlock${suffix}`,
          type: 'create_box',
          disposed: false,
          getFieldValue: (f) => (f === 'ID_VAR' ? `rotSkipVar${suffix}` : null),
          getInput: (name) =>
            name === 'DO' ? { connection: { targetBlock: () => rotateBlock } } : null,
          getSurroundParent: () => (childNestedInParentDo ? parentBlock : null),
        };
        parentMesh.metadata.blockKey = parentBlock.id;
        childMesh.metadata.blockKey = childBlock.id;
        meshMap[parentBlock.id] = parentBlock;
        meshMap[childBlock.id] = childBlock;

        parentMesh.rotationQuaternion = flock.eulerDegreesToQuat(0, 90, 0);
        parentMesh.computeWorldMatrix(true);

        return {
          rotY,
          cleanup: () => {
            delete meshMap[parentBlock.id];
            delete meshMap[childBlock.id];
          },
        };
      }

      it("should not write a rotation for a child created inside the parent's DO", async function () {
        const { rotY, cleanup } = await setUp('Nested', true);
        try {
          updateChildBlockRotations(flock.scene.getMeshByName('rotSkipParentNested'));
          expect(rotY._v, 'child rotate_to untouched').to.equal(0);
        } finally {
          cleanup();
        }
      });

      it('should not write a rotation for a child created elsewhere', async function () {
        const { rotY, cleanup } = await setUp('Outside', false);
        try {
          updateChildBlockRotations(flock.scene.getMeshByName('rotSkipParentOutside'));
          expect(rotY._v, 'child rotate_to untouched').to.equal(0);
        } finally {
          cleanup();
        }
      });
    });

    describe('createGroup', function () {
      const mockBoxBlock = (values) => {
        const holders = {};
        const inputs = {};
        for (const [name, v] of Object.entries(values)) {
          const holder = { _v: v };
          holders[name] = holder;
          inputs[name] = {
            connection: {
              targetBlock: () => ({
                getField: (f) => (f === 'NUM' ? {} : null),
                getFieldValue: () => String(holder._v),
                setFieldValue: (nv) => {
                  holder._v = Number(nv);
                },
              }),
            },
          };
        }
        return {
          block: {
            id: `bakeBlock_${Math.random().toString(36).slice(2)}`,
            type: 'create_box',
            disposed: false,
            getInput: (name) => inputs[name] || null,
            getFieldValue: () => null,
          },
          holders,
        };
      };

      it('should create an invisible mesh with a small placeholder box at the given position', async function () {
        const groupId = 'hierarchyGroup1';

        const returnedId = await flock.createGroup(groupId, { position: [1, 2, 3] });
        meshIds.push(groupId);

        expect(returnedId).to.equal(groupId);
        const groupMesh = flock.scene.getMeshByName(groupId);
        expect(groupMesh).to.exist;
        expect(groupMesh.getTotalVertices()).to.be.greaterThan(0);
        expect(groupMesh.visibility).to.equal(0);
        expect(groupMesh.position.x).to.be.closeTo(1, 0.01);
        expect(groupMesh.position.y).to.be.closeTo(2, 0.01);
        expect(groupMesh.position.z).to.be.closeTo(3, 0.01);
      });

      it('should align a rotated round member by its true extent', async function () {
        const id = 'arrangeTurnedCylinder';
        flock.createCylinder(id, {
          color: '#ffffff',
          height: 1,
          diameterTop: 2,
          diameterBottom: 2,
          position: [0, 0, 0],
        });
        meshIds.push(id);
        const cylinder = flock.scene.getMeshByName(id);
        cylinder.metadata.blockKey = id;
        cylinder.rotationQuaternion = flock.BABYLON.Quaternion.RotationAxis(
          flock.BABYLON.Vector3.Up(),
          Math.PI / 4
        );
        const literal = { getField: (f) => (f === 'NUM' ? {} : null) };
        const member = {
          id,
          type: 'create_cylinder',
          isEnabled: () => true,
          getNextBlock: () => null,
          getInputTargetBlock: (name) => (['X', 'Y', 'Z'].includes(name) ? literal : null),
        };
        const groupBlock = { getInputTargetBlock: (name) => (name === 'DO' ? member : null) };

        const [{ bounds }] = getArrangeMembers(groupBlock);
        expect(bounds.max.x - bounds.min.x).to.be.closeTo(2, 0.01);
        expect(bounds.max.z - bounds.min.z).to.be.closeTo(2, 0.01);
      });

      it('should fit its shell to the members when the group is scaled or rotated', async function () {
        const { Vector3, Quaternion } = flock.BABYLON;
        await flock.createGroup('localBoundsGroup', { position: [0, 0, 0] });
        await flock.createBox('localBoundsA', { width: 2, height: 1, depth: 1, position: [-3, 0, 0] });
        await flock.createBox('localBoundsB', { width: 2, height: 1, depth: 1, position: [3, 0, 0] });
        meshIds.push('localBoundsGroup', 'localBoundsA', 'localBoundsB');
        await flock.joinGroup('localBoundsGroup', 'localBoundsA');
        await flock.joinGroup('localBoundsGroup', 'localBoundsB');
        const group = flock.scene.getMeshByName('localBoundsGroup');
        const worldExtent = () => {
          group.computeWorldMatrix(true);
          group.refreshBoundingInfo();
          const bb = group.getBoundingInfo().boundingBox;
          return bb.maximumWorld.subtract(bb.minimumWorld);
        };
        const before = worldExtent();

        group.scaling = new Vector3(2, 2, 2);
        flock.recomputeGroupGeometry(group);
        const scaled = worldExtent();
        expect(scaled.x, 'scaled width').to.be.closeTo(before.x * 2, 0.01);
        expect(scaled.y, 'scaled height').to.be.closeTo(before.y * 2, 0.01);

        group.scaling = new Vector3(1, 1, 1);
        group.rotationQuaternion = Quaternion.RotationAxis(Vector3.Up(), Math.PI / 2);
        flock.recomputeGroupGeometry(group);
        const turned = worldExtent();
        expect(turned.x, 'turned shell spans the old depth').to.be.closeTo(before.z, 0.01);
        expect(turned.z, 'turned shell spans the old width').to.be.closeTo(before.x, 0.01);
      });

      it('should not recompute a centred nested group when healing its origin', async function () {
        await flock.createGroup('healOuter', { position: [0, 0, 0] });
        await flock.createGroup('healInner', { position: [0, 0, 0] });
        await flock.createBox('healInnerA', { width: 1, height: 1, depth: 1, position: [5, 0, 0] });
        await flock.createBox('healOuterB', { width: 1, height: 1, depth: 1, position: [-1, 0, 0] });
        meshIds.push('healOuter', 'healInner', 'healInnerA', 'healOuterB');
        await flock.joinGroup('healInner', 'healInnerA');
        await flock.joinGroup('healOuter', 'healOuterB');
        await flock.joinGroup('healOuter', 'healInner');
        const inner = flock.scene.getMeshByName('healInner');
        expect(inner.position.x, 'inner position is relative to the outer group').to.not.be.closeTo(
          inner.getAbsolutePosition().x,
          0.01
        );

        const original = flock.recomputeGroupGeometry;
        let calls = 0;
        flock.recomputeGroupGeometry = (...args) => {
          calls++;
          return original.apply(flock, args);
        };
        try {
          healGroupOrigin(inner);
        } finally {
          flock.recomputeGroupGeometry = original;
        }
        expect(calls).to.equal(0);
      });

      it('should let an explicit parent outrank group membership, in either order', async function () {
        const box = (id, x) =>
          flock.createBox(id, { width: 1, height: 1, depth: 1, position: [x, 0, 0] });
        await flock.createGroup('joinGroupG', { position: [0, 0, 0] });
        await box('joinGroupA', -4);
        await box('joinGroupMember', 4);
        await flock.joinGroup('joinGroupG', 'joinGroupMember');
        meshIds.push('joinGroupG', 'joinGroupA', 'joinGroupMember');
        const group = flock.scene.getMeshByName('joinGroupG');
        const owner = flock.scene.getMeshByName('joinGroupA');

        // Parent block after the add block: the parent wins.
        await box('joinGroupLate', 0);
        meshIds.push('joinGroupLate');
        await flock.joinGroup('joinGroupG', 'joinGroupLate');
        expect(flock.scene.getMeshByName('joinGroupLate').parent).to.equal(group);
        await flock.setParent('joinGroupA', 'joinGroupLate');
        expect(flock.scene.getMeshByName('joinGroupLate').parent).to.equal(owner);
        expect(group.position.x, 'group re-centres on its remaining member').to.be.closeTo(4, 0.01);

        // Parent block before the add block: still the parent.
        const early = flock.setParent('joinGroupA', 'joinGroupEarly');
        await box('joinGroupEarly', 1);
        meshIds.push('joinGroupEarly');
        await flock.joinGroup('joinGroupG', 'joinGroupEarly');
        await early;
        expect(flock.scene.getMeshByName('joinGroupEarly').parent).to.equal(owner);
      });

      it('should keep a child at its own world position when parented, and re-centre itself onto it', async function () {
        const groupId = 'hierarchyGroup2';
        const childId = 'hierarchyGroupChild2';

        await flock.createGroup(groupId, { position: [5, 0, 0] });
        await flock.createBox(childId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [7, 0, 0],
        });
        meshIds.push(groupId, childId);

        const groupMesh = flock.scene.getMeshByName(groupId);
        const childMesh = flock.scene.getMeshByName(childId);
        const worldPosBefore = childMesh.getAbsolutePosition().clone();

        await flock.setParent(groupId, childId);

        expect(childMesh.parent).to.equal(groupMesh);
        const worldPosAfter = childMesh.getAbsolutePosition();
        expect(worldPosAfter.x).to.be.closeTo(worldPosBefore.x, 0.01);
        expect(worldPosAfter.y).to.be.closeTo(worldPosBefore.y, 0.01);
        expect(worldPosAfter.z).to.be.closeTo(worldPosBefore.z, 0.01);

        // Gaining a child also re-centres the group onto it.
        expect(groupMesh.position.x).to.be.closeTo(7, 0.01);
        expect(groupMesh.position.y).to.be.closeTo(0.5, 0.01);
        expect(groupMesh.position.z).to.be.closeTo(0, 0.01);
      });

      it('should parent every child in a list, keeping world positions', async function () {
        const groupId = 'hierarchyGroupList';
        const childIdA = 'hierarchyGroupListA';
        const childIdB = 'hierarchyGroupListB';

        await flock.createGroup(groupId, { position: [2, 0, 0] });
        await flock.createBox(childIdA, { width: 1, height: 1, depth: 1, position: [0, 1, 0] });
        await flock.createBox(childIdB, { width: 1, height: 1, depth: 1, position: [3, 1, 0] });
        meshIds.push(groupId, childIdA, childIdB);

        await flock.setParent(groupId, [childIdA, childIdB]);

        const groupMesh = flock.scene.getMeshByName(groupId);
        const childMeshA = flock.scene.getMeshByName(childIdA);
        const childMeshB = flock.scene.getMeshByName(childIdB);
        expect(childMeshA.parent).to.equal(groupMesh);
        expect(childMeshB.parent).to.equal(groupMesh);
        expect(childMeshA.getAbsolutePosition().x).to.be.closeTo(0, 0.01);
        expect(childMeshB.getAbsolutePosition().x).to.be.closeTo(3, 0.01);
      });

      it('should place two children with different world positions at their own correct positions, regardless of add order', async function () {
        const groupId = 'hierarchyGroup7';
        const childIdA = 'hierarchyGroupChild7a';
        const childIdB = 'hierarchyGroupChild7b';

        await flock.createGroup(groupId, { position: [7.3, 1, -9.7] });
        await flock.createBox(childIdA, { width: 1, height: 1, depth: 1, position: [0, 1, 0] });
        await flock.setParent(groupId, childIdA);
        await flock.createBox(childIdB, { width: 1, height: 1, depth: 1, position: [3, 1, 0] });
        await flock.setParent(groupId, childIdB);
        meshIds.push(groupId, childIdA, childIdB);

        const childMeshA = flock.scene.getMeshByName(childIdA);
        const childMeshB = flock.scene.getMeshByName(childIdB);

        expect(childMeshA.getAbsolutePosition().x).to.be.closeTo(0, 0.01);
        expect(childMeshA.getAbsolutePosition().y).to.be.closeTo(1.5, 0.01);
        expect(childMeshB.getAbsolutePosition().x).to.be.closeTo(3, 0.01);
        expect(childMeshB.getAbsolutePosition().y).to.be.closeTo(1.5, 0.01);
      });

      it('should keep its own origin (where the gizmo attaches) at the geometric centre of its bounding box', async function () {
        const groupId = 'hierarchyGroup8';
        const childIdA = 'hierarchyGroupChild8a';
        const childIdB = 'hierarchyGroupChild8b';

        await flock.createGroup(groupId, { position: [0.4, 2.5, 0] });
        await flock.createBox(childIdA, { width: 1, height: 1, depth: 1, position: [0, 0.5, 0.5] });
        await flock.setParent(groupId, childIdA);
        await flock.createBox(childIdB, { width: 1, height: 1, depth: 1, position: [0, 1.5, 0] });
        await flock.setParent(groupId, childIdB);
        meshIds.push(groupId, childIdA, childIdB);

        const groupMesh = flock.scene.getMeshByName(groupId);
        groupMesh.computeWorldMatrix(true);
        const bb = groupMesh.getBoundingInfo().boundingBox;

        expect(groupMesh.position.x).to.be.closeTo((bb.minimumWorld.x + bb.maximumWorld.x) / 2, 0.01);
        expect(groupMesh.position.y).to.be.closeTo((bb.minimumWorld.y + bb.maximumWorld.y) / 2, 0.01);
        expect(groupMesh.position.z).to.be.closeTo((bb.minimumWorld.z + bb.maximumWorld.z) / 2, 0.01);
      });

      it('should resize its own placeholder geometry to fit a child on setParent, at runtime with no live-edit involved', async function () {
        const groupId = 'hierarchyGroup5';
        const childId = 'hierarchyGroupChild5';

        await flock.createGroup(groupId, { position: [0, 0, 0] });
        await flock.createBox(childId, {
          width: 2,
          height: 3,
          depth: 4,
          position: [0, 0, 0],
        });
        meshIds.push(groupId, childId);

        const groupMesh = flock.scene.getMeshByName(groupId);
        const childMesh = flock.scene.getMeshByName(childId);

        const bbBefore = groupMesh.getBoundingInfo().boundingBox;
        const sizeBefore = bbBefore.maximum.subtract(bbBefore.minimum);
        expect(Math.max(sizeBefore.x, sizeBefore.y, sizeBefore.z)).to.be.lessThan(1);

        const worldPosBefore = childMesh.getAbsolutePosition().clone();
        await flock.setParent(groupId, childId);

        const bbAfter = groupMesh.getBoundingInfo().boundingBox;
        const sizeAfter = bbAfter.maximum.subtract(bbAfter.minimum);
        expect(sizeAfter.x).to.be.closeTo(2, 0.05);
        expect(sizeAfter.y).to.be.closeTo(3, 0.05);
        expect(sizeAfter.z).to.be.closeTo(4, 0.05);

        const worldPosAfter = childMesh.getAbsolutePosition();
        expect(worldPosAfter.x).to.be.closeTo(worldPosBefore.x, 0.05);
        expect(worldPosAfter.y).to.be.closeTo(worldPosBefore.y, 0.05);
        expect(worldPosAfter.z).to.be.closeTo(worldPosBefore.z, 0.05);
      });

      it("should refit to a member rotated in its own DO, even when parented before the DO ends", async function () {
        const groupId = 'hierarchyGroupLateDo';
        const childId = 'hierarchyGroupLateDoChild';

        await flock.createGroup(groupId, { position: [0, 0, 0] });
        flock.createBox(childId, {
          width: 4,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
          hasDo: true,
        });
        meshIds.push(groupId, childId);
        await flock.setParent(groupId, childId);

        let release;
        const gate = new Promise((resolve) => (release = resolve));
        const done = flock.runDo(childId, async (name) => {
          await gate;
          await flock.rotateTo(name, { x: 0, y: 90, z: 0 });
        });

        const groupMesh = flock.scene.getMeshByName(groupId);
        const sizeOf = () => {
          const bb = groupMesh.getBoundingInfo().boundingBox;
          return bb.maximum.subtract(bb.minimum);
        };
        expect(sizeOf().x, 'before the DO ends').to.be.closeTo(4, 0.05);

        release();
        await done;
        expect(sizeOf().x).to.be.closeTo(1, 0.05);
        expect(sizeOf().z).to.be.closeTo(4, 0.05);
      });

      it('should refit to a model rotated in its own DO after it joined the group', async function () {
        this.timeout(10000);
        const groupId = 'hierarchyGroupLateDoModel';
        await flock.createGroup(groupId, { position: [0, 0, 0] });

        let release;
        const gate = new Promise((resolve) => (release = resolve));
        let constructed;
        const doFinished = new Promise((resolve) => (constructed = resolve));
        const childId = flock.createObject({
          modelName: 'Heart.glb',
          modelId: 'hierarchyGroupLateDoHeart',
          position: { x: 0, y: 0, z: 0 },
          callback: async (name) => {
            await gate;
            await flock.rotateTo(name, { x: 0, y: 90, z: 0 });
            constructed();
          },
        });
        meshIds.push(groupId, childId);
        await waitForModel(flock, childId);
        await flock.setParent(groupId, childId);

        const groupMesh = flock.scene.getMeshByName(groupId);
        const childMesh = flock.scene.getMeshByName(childId);
        const groupSize = () => {
          const bb = groupMesh.getBoundingInfo().boundingBox;
          return bb.maximum.subtract(bb.minimum);
        };
        const childSize = () => {
          const { min, max } = childMesh.getHierarchyBoundingVectors(true);
          return max.subtract(min);
        };
        const before = childSize();
        expect(Math.abs(before.x - before.z), 'model is not square').to.be.above(0.05);
        expect(groupSize().x, 'before the DO ends').to.be.closeTo(before.x, 0.05);

        release();
        await pumpAnimation(flock, doFinished);
        const refitted = new Promise((resolve) => {
          const started = Date.now();
          const check = () =>
            Math.abs(groupSize().x - childSize().x) < 0.05 || Date.now() - started > 3000
              ? resolve()
              : setTimeout(check, 20);
          check();
        });
        await pumpAnimation(flock, refitted);

        const after = childSize();
        expect(after.x, 'child turned').to.be.closeTo(before.z, 0.05);
        expect(groupSize().x).to.be.closeTo(after.x, 0.05);
        expect(groupSize().z).to.be.closeTo(after.z, 0.05);
      });

      it('should apply rotateTo in world space regardless of the group\'s own rotation', async function () {
        const groupId = 'hierarchyGroup9';
        const childId = 'hierarchyGroupChild9';

        await flock.createGroup(groupId, { position: [0, 0, 0] });
        await flock.rotateTo(groupId, { x: 0, y: 90, z: 0 });

        await flock.createBox(childId, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
        await flock.setParent(groupId, childId);
        meshIds.push(groupId, childId);

        const childMesh = flock.scene.getMeshByName(childId);
        await flock.rotateTo(childId, { x: 0, y: 45, z: 0 });

        childMesh.computeWorldMatrix(true);
        const worldRotation = new flock.BABYLON.Quaternion();
        const worldScale = new flock.BABYLON.Vector3();
        const worldPos = new flock.BABYLON.Vector3();
        childMesh.getWorldMatrix().decompose(worldScale, worldRotation, worldPos);
        const worldEuler = flock.quatToEulerDegrees(worldRotation);

        expect(worldEuler.y).to.be.closeTo(45, 0.5);
      });

      it('should reproduce a group rotation from baked member world orientations with the group at identity', async function () {
        const groupId = 'hierarchyGroup10';
        const childId = 'hierarchyGroupChild10';

        await flock.createGroup(groupId, { position: [0, 0, 0] });
        await flock.createBox(childId, { width: 1, height: 1, depth: 1, position: [2, 0, 0] });
        await flock.setParent(groupId, childId);
        meshIds.push(groupId, childId);

        await flock.rotateTo(groupId, { x: 0, y: 90, z: 0 });

        const childMesh = flock.scene.getMeshByName(childId);
        childMesh.computeWorldMatrix(true);
        const bakedRotation = new flock.BABYLON.Quaternion();
        const bakedScale = new flock.BABYLON.Vector3();
        const bakedPos = new flock.BABYLON.Vector3();
        childMesh.getWorldMatrix().decompose(bakedScale, bakedRotation, bakedPos);
        const bakedEuler = flock.quatToEulerDegrees(bakedRotation);
        const bakedWorldPos = childMesh.getAbsolutePosition().clone();

        await flock.rotateTo(groupId, { x: 0, y: 0, z: 0 });
        await flock.rotateTo(childId, { x: bakedEuler.x, y: bakedEuler.y, z: bakedEuler.z });

        childMesh.computeWorldMatrix(true);
        const finalRotation = new flock.BABYLON.Quaternion();
        const finalScale = new flock.BABYLON.Vector3();
        const finalPos = new flock.BABYLON.Vector3();
        childMesh.getWorldMatrix().decompose(finalScale, finalRotation, finalPos);
        const finalEuler = flock.quatToEulerDegrees(finalRotation);

        expect(finalEuler.y).to.be.closeTo(bakedEuler.y, 0.5);
        expect(childMesh.getAbsolutePosition().x).to.be.closeTo(bakedWorldPos.x, 0.05);
        expect(childMesh.getAbsolutePosition().z).to.be.closeTo(bakedWorldPos.z, 0.05);
      });

      it('should rebuild a rotated non-cubic member at its baked base, matching the live scene', async function () {
        // Live: a tall member parented to a group, group pitched 90 degrees
        // about X. The bake (updateChildBlockRotations) stores the member's
        // unrotated base Y in its block. Play rebuilds from those baked values
        // in generated order: create (base-anchored) -> setParent -> rotateTo.
        // The rebuild must land where the gizmo showed it.
        const groupId = 'hierarchyGroupRotBase';
        const childId = 'hierarchyGroupRotBaseChild';

        await flock.createGroup(groupId, { position: [0, 0, 0] });
        await flock.createBox(childId, {
          width: 1,
          height: 2,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.setParent(groupId, childId);
        meshIds.push(groupId, childId);

        await flock.rotateTo(groupId, { x: 90, y: 0, z: 0 });

        const childMesh = flock.scene.getMeshByName(childId);
        const baked = flock.getBlockPositionFromMesh(childMesh);
        const worldQuat = new flock.BABYLON.Quaternion();
        const worldScale = new flock.BABYLON.Vector3();
        const worldPos = new flock.BABYLON.Vector3();
        childMesh.computeWorldMatrix(true);
        childMesh.getWorldMatrix().decompose(worldScale, worldQuat, worldPos);
        const bakedEuler = flock.quatToEulerDegrees(worldQuat);

        // Play: fresh build from the baked block values.
        const groupId2 = 'hierarchyGroupRotBase2';
        const childId2 = 'hierarchyGroupRotBaseChild2';
        await flock.createGroup(groupId2, { position: [0, 0, 0] });
        await flock.createBox(childId2, {
          width: 1,
          height: 2,
          depth: 1,
          position: [baked.x, baked.y, baked.z],
        });
        await flock.setParent(groupId2, childId2);
        meshIds.push(groupId2, childId2);
        await flock.rotateTo(childId2, {
          x: bakedEuler.x,
          y: bakedEuler.y,
          z: bakedEuler.z,
        });

        const rebuiltMesh = flock.scene.getMeshByName(childId2);
        const rebuilt = flock.getBlockPositionFromMesh(rebuiltMesh);
        expect(rebuilt.y).to.be.closeTo(baked.y, 0.05);
        expect(rebuilt.x).to.be.closeTo(baked.x, 0.05);
        expect(rebuilt.z).to.be.closeTo(baked.z, 0.05);
      });

      it('should notify the selection follower when a drop groups a mesh', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupFollower', { position: [0, 0, 0] });
        const childName = await flock.createBox('hierarchyGroupFollowerChild', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMesh = flock.scene.getMeshByName(childName);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMesh, 'child created').to.exist;
        groupMesh.metadata = groupMesh.metadata || {};
        groupMesh.metadata.blockKey = 'followerGroup';
        childMesh.metadata = childMesh.metadata || {};
        childMesh.metadata.blockKey = 'followerChild';
        meshIds.push(groupName, childName);

        const memberMock = {
          id: 'followerChild',
          type: 'create_box',
          disposed: false,
          getSurroundParent: () => groupMock,
          getNextBlock: () => null,
        };
        const groupMock = {
          id: 'followerGroup',
          type: 'create_group',
          disposed: false,
          getFieldValue: (f) => (f === 'ACTIVE' ? 'TRUE' : null),
          getInput: (name) =>
            name === 'DO' ? { connection: { targetBlock: () => memberMock } } : null,
        };

        const calls = [];
        setGroupSelectionFollower((m, g) => calls.push([m, g]));
        try {
          const result = syncGroupParentOnMove(childMesh, memberMock);
          expect(childMesh.parent).to.equal(groupMesh);
          expect(result).to.equal(groupMesh);
          expect(calls).to.have.lengthOf(1);
          expect(calls[0][0]).to.equal(childMesh);
          expect(calls[0][1]).to.equal(groupMesh);

          // Already grouped: no-op, no second notification.
          syncGroupParentOnMove(childMesh, memberMock);
          expect(calls).to.have.lengthOf(1);

          // Dragged back out: unparents, and the follower stays silent.
          memberMock.getSurroundParent = () => null;
          expect(syncGroupParentOnMove(childMesh, memberMock)).to.equal(null);
          expect(childMesh.parent).to.equal(null);
          expect(calls).to.have.lengthOf(1);
        } finally {
          // No other test in this harness depends on the app's own
          // registration (set at setGizmoManager time).
          setGroupSelectionFollower(null);
        }
      });

      it('should group a mesh nested inside a group DO, like Play', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupNested', { position: [0, 0, 0] });
        const childName = await flock.createBox('hierarchyGroupNestedChild', {
          width: 1,
          height: 1,
          depth: 1,
          position: [2, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMesh = flock.scene.getMeshByName(childName);
        groupMesh.metadata.blockKey = 'nestedGroup';
        childMesh.metadata.blockKey = 'nestedChild';
        meshIds.push(groupName, childName);

        const container = (type, active, parent) => ({
          type,
          getFieldValue: (f) => (f === 'ACTIVE' ? (active ? 'TRUE' : 'FALSE') : null),
          getSurroundParent: () => parent,
        });
        const groupMock = { id: 'nestedGroup', disposed: false, ...container('create_group', true, null) };
        const memberMock = { id: 'nestedChild', type: 'create_box', disposed: false };

        memberMock.getSurroundParent = () => container('controls_repeat_ext', true, groupMock);
        expect(findEnclosingGroupBlock(memberMock)).to.equal(groupMock);
        syncGroupParentOnMove(childMesh, memberMock);
        expect(childMesh.parent).to.equal(groupMesh);

        memberMock.getSurroundParent = () => container('combine', true, groupMock);
        expect(findEnclosingGroupBlock(memberMock)).to.equal(null);
        memberMock.getSurroundParent = () => container('combine', false, groupMock);
        expect(findEnclosingGroupBlock(memberMock)).to.equal(groupMock);

        const inner = container('create_group', false, groupMock);
        memberMock.getSurroundParent = () => inner;
        expect(findEnclosingGroupBlock(memberMock)).to.equal(null);
        syncGroupParentOnMove(childMesh, memberMock);
        expect(childMesh.parent).to.equal(null);

        // Explicitly parented to the box whose DO holds it: that parent stays.
        const ownerName = await flock.createBox('hierarchyGroupNestedOwner', {
          width: 1,
          height: 1,
          depth: 1,
          position: [-2, 0, 0],
        });
        meshIds.push(ownerName);
        const ownerMesh = flock.scene.getMeshByName(ownerName);
        childMesh.setParent(ownerMesh);
        memberMock.getSurroundParent = () => container('create_box', true, groupMock);
        expect(syncGroupParentOnMove(childMesh, memberMock)).to.equal(null);
        expect(childMesh.parent).to.equal(ownerMesh);
      });

      it('should resolve colour to the member, not the group', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupColorRoot', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupColorRootA', {
          width: 1, height: 1, depth: 1, position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupColorRootB', {
          width: 1, height: 1, depth: 1, position: [4, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        expect(getColorRoot(childMeshA)).to.equal(childMeshA);
        expect(getColorRoot(childMeshB)).to.equal(childMeshB);
        expect(getColorRoot(groupMesh)).to.equal(groupMesh);

        const partName = await flock.createBox('hierarchyGroupColorRootPart', {
          width: 0.5, height: 0.5, depth: 0.5, position: [0, 2, 0],
        });
        const partMesh = flock.scene.getMeshByName(partName);
        partMesh.setParent(childMeshA);
        try {
          expect(getColorRoot(partMesh)).to.equal(partMesh);
        } finally {
          partMesh.setParent(null);
          flock.dispose(partName);
        }

        childMeshB.setParent(null);
        childMeshB.setParent(childMeshA);
        try {
          expect(getColorRoot(childMeshB)).to.equal(childMeshB);
          expect(getColorRoot(childMeshA)).to.equal(childMeshA);
        } finally {
          childMeshB.setParent(null);
          childMeshB.setParent(groupMesh);
        }
      });

      it('should paint only the edited member of a group', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupColorPaint', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupColorPaintA', {
          width: 1, height: 1, depth: 1, position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupColorPaintB', {
          width: 1, height: 1, depth: 1, position: [4, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        const diffuse = (m) => m.material?.diffuseColor?.toHexString?.() ?? null;
        const beforeB = diffuse(childMeshB);

        handleMaterialOrColorChange(childMeshA, {}, 'COLOR', '#ff0000', null);

        expect(diffuse(childMeshA)?.toLowerCase()).to.equal('#ff0000');
        expect(diffuse(childMeshB)).to.equal(beforeB);
      });

      it('should paint a parent and its child object independently', async function () {
        const parentId = 'hierarchyColorParent';
        const childId = 'hierarchyColorChild';
        await flock.createBox(parentId, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
        await flock.createBox(childId, { width: 1, height: 1, depth: 1, position: [2, 0, 0] });
        meshIds.push(parentId, childId);
        await flock.parentChild(parentId, childId, 2, 0, 0);

        const parentMesh = flock.scene.getMeshByName(parentId);
        const childMesh = flock.scene.getMeshByName(childId);
        const diffuse = (m) => m.material?.diffuseColor?.toHexString?.()?.toLowerCase() ?? null;

        handleMaterialOrColorChange(parentMesh, {}, 'COLOR', '#ff0000', null);
        expect(diffuse(parentMesh), 'parent painted').to.equal('#ff0000');
        expect(diffuse(childMesh), 'child untouched').to.not.equal('#ff0000');

        handleMaterialOrColorChange(childMesh, {}, 'COLOR', '#00ff00', null);
        expect(diffuse(childMesh), 'child painted').to.equal('#00ff00');
        expect(diffuse(parentMesh), 'parent untouched').to.equal('#ff0000');
      });

      it("should write the picked member's own colour target, not the group's", async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupColorPick', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupColorPickA', {
          width: 1, height: 1, depth: 1, position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupColorPickB', {
          width: 1, height: 1, depth: 1, position: [4, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        const colorTarget = () => {
          const state = { _c: null };
          return {
            state,
            block: {
              getField: (f) => (f === 'COLOR' ? {} : null),
              setFieldValue: (v) => {
                state._c = v;
              },
            },
          };
        };
        const memberMock = (id, target) => ({
          id,
          type: 'create_box',
          disposed: false,
          getSurroundParent: () => null,
          inputList: [{ name: 'COLOR', connection: { targetBlock: () => target.block } }],
        });
        const targetA = colorTarget();
        const targetB = colorTarget();
        const mockA = memberMock('colorPickA', targetA);
        const mockB = memberMock('colorPickB', targetB);
        // The group resolves first pre-fix and writes the DO chain's first
        // member; keep it registered so the test is faithful to the app.
        const groupMock = {
          id: 'colorPickGroup',
          type: 'create_group',
          disposed: false,
          getSurroundParent: () => null,
          inputList: [{ name: 'DO', connection: { targetBlock: () => mockA } }],
        };
        groupMesh.metadata = groupMesh.metadata || {};
        groupMesh.metadata.blockKey = groupMock.id;
        childMeshA.metadata = childMeshA.metadata || {};
        childMeshA.metadata.blockKey = mockA.id;
        childMeshB.metadata = childMeshB.metadata || {};
        childMeshB.metadata.blockKey = mockB.id;
        meshMap[groupMock.id] = groupMock;
        meshMap[mockA.id] = mockA;
        meshMap[mockB.id] = mockB;
        try {
          updateBlockColorAndHighlight(childMeshB, '#00ff00');
          expect(targetB.state._c).to.equal('#00ff00');
          expect(targetA.state._c).to.equal(null);
        } finally {
          delete meshMap[groupMock.id];
          delete meshMap[mockA.id];
          delete meshMap[mockB.id];
        }
      });

      it('should fold a group scale into member blocks and reset the group to identity', async function () {        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupBake', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupBakeChildA', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupBakeChildB', {
          width: 1,
          height: 1,
          depth: 1,
          position: [4, 0, 0],
        });
        // Parent synchronously: the async setParent API is covered by the
        // tests above; bakeGroupScale itself is fully synchronous.
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        // Disposing the group disposes its children too - pushing the
        // children as well would hang awaiting an already-disposed mesh.
        meshIds.push(groupName);

        childMeshA.metadata = childMeshA.metadata || {};
        childMeshA.metadata.blockKey = 'bakeKeyA';
        childMeshB.metadata = childMeshB.metadata || {};
        childMeshB.metadata.blockKey = 'bakeKeyB';

        const mockA = mockBoxBlock({ WIDTH: 1, HEIGHT: 1, DEPTH: 1, X: 0, Y: 0, Z: 0 });
        const mockB = mockBoxBlock({ WIDTH: 1, HEIGHT: 1, DEPTH: 1, X: 4, Y: 0, Z: 0 });
        meshMap['bakeKeyA'] = mockA.block;
        meshMap['bakeKeyB'] = mockB.block;
        try {
          groupMesh.scaling.set(2, 2, 2);
          groupMesh.computeWorldMatrix(true);

          expect(bakeGroupScale(groupMesh)).to.be.true;

          expect(groupMesh.scaling.x).to.be.closeTo(1, 1e-6);
          expect(groupMesh.scaling.y).to.be.closeTo(1, 1e-6);
          expect(groupMesh.scaling.z).to.be.closeTo(1, 1e-6);

          expect(childMeshA.getAbsolutePosition().x).to.be.closeTo(-2, 0.05);
          expect(childMeshB.getAbsolutePosition().x).to.be.closeTo(6, 0.05);
          expect(childMeshA.getAbsolutePosition().y).to.be.closeTo(0.5, 0.05);
          expect(childMeshB.getAbsolutePosition().y).to.be.closeTo(0.5, 0.05);

          expect(mockA.holders.WIDTH._v).to.be.closeTo(2, 0.05);
          expect(mockB.holders.WIDTH._v).to.be.closeTo(2, 0.05);
          expect(mockA.holders.X._v).to.be.closeTo(-2, 0.05);
          expect(mockB.holders.X._v).to.be.closeTo(6, 0.05);
          expect(mockA.holders.Y._v).to.be.closeTo(-0.5, 0.05);

          const keysBefore = Object.keys(meshMap);
          expect(bakeGroupScale(groupMesh)).to.be.false;
          expect(groupMesh.scaling.x).to.be.closeTo(1, 1e-6);
          expect(Object.keys(meshMap)).to.deep.equal(keysBefore);
        } finally {
          delete meshMap['bakeKeyA'];
          delete meshMap['bakeKeyB'];
        }
      });

      it('should scale a mesh parented to a member when baking a group scale', async function () {
        const groupName = await flock.createGroup('bakeParentedGroup', { position: [0, 0, 0] });
        const ownerName = await flock.createBox('bakeParentedOwner', { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
        const riderName = await flock.createBox('bakeParentedRider', { width: 1, height: 1, depth: 1, position: [2, 0, 0] });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const owner = flock.scene.getMeshByName(ownerName);
        const rider = flock.scene.getMeshByName(riderName);
        owner.setParent(groupMesh);
        rider.setParent(owner);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);
        owner.metadata.blockKey = 'bakeParentedOwnerKey';
        rider.metadata.blockKey = 'bakeParentedRiderKey';
        const ownerMock = mockBoxBlock({ WIDTH: 1, HEIGHT: 1, DEPTH: 1, X: 0, Y: 0, Z: 0 });
        const riderMock = mockBoxBlock({ WIDTH: 1, HEIGHT: 1, DEPTH: 1, X: 2, Y: 0, Z: 0 });
        meshMap['bakeParentedOwnerKey'] = ownerMock.block;
        meshMap['bakeParentedRiderKey'] = riderMock.block;
        try {
          groupMesh.scaling.set(2, 2, 2);
          groupMesh.computeWorldMatrix(true);
          expect(bakeGroupScale(groupMesh)).to.be.true;
          expect(ownerMock.holders.WIDTH._v).to.be.closeTo(2, 1e-4);
          expect(riderMock.holders.WIDTH._v, 'rider size').to.be.closeTo(2, 1e-4);
          expect(riderMock.holders.X._v, 'rider position').to.be.closeTo(
            flock.getBlockPositionFromMesh(rider).x,
            1e-3
          );
        } finally {
          delete meshMap['bakeParentedOwnerKey'];
          delete meshMap['bakeParentedRiderKey'];
        }
      });

      it('should keep ground level members on the ground under their new place when a group moves', async function () {
        const groupName = await flock.createGroup('groundMoveGroup', { position: [0, 0, 0] });
        const memberName = await flock.createBox('groundMoveMember', { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const member = flock.scene.getMeshByName(memberName);
        member.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);
        member.metadata.blockKey = 'groundMoveKey';

        const holders = { X: { _v: 0 }, Y: null, Z: { _v: 0 } };
        const num = (holder) => ({
          getField: (f) => (f === 'NUM' ? {} : null),
          getFieldValue: () => String(holder._v),
          setFieldValue: (nv) => {
            holder._v = Number(nv);
          },
        });
        let yTarget = {
          type: 'ground_level',
          dispose: () => {
            holders.Y = { _v: 0 };
            yTarget = num(holders.Y);
          },
        };
        const targets = { X: () => num(holders.X), Y: () => yTarget, Z: () => num(holders.Z) };
        meshMap['groundMoveKey'] = {
          id: 'groundMoveKey',
          type: 'create_box',
          disposed: false,
          getFieldValue: () => null,
          getInput: (name) => (targets[name] ? { connection: { targetBlock: targets[name] } } : null),
          getInputTargetBlock: (name) => targets[name]?.() ?? null,
        };
        const originalGround = flock.getGroundLevelAt;
        flock.getGroundLevelAt = (x) => (x > 3 ? 1 : 0);
        try {
          translateGroupedMesh(groupMesh, new flock.BABYLON.Vector3(2, 0, 0));
          expect(holders.X._v).to.be.closeTo(2, 1e-4);
          expect(yTarget.type, 'level ground keeps ground level').to.equal('ground_level');

          translateGroupedMesh(groupMesh, new flock.BABYLON.Vector3(2, 0, 0));
          expect(holders.X._v).to.be.closeTo(4, 1e-4);
          expect(yTarget.type, 'higher ground keeps ground level').to.equal('ground_level');
          expect(member.getAbsolutePosition().y, 'stands on the higher ground').to.be.closeTo(1.5, 1e-4);
        } finally {
          flock.getGroundLevelAt = originalGround;
          delete meshMap['groundMoveKey'];
        }
      });

      it('should write scale-baked member values at 4dp and snap live onto them', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupBake1dp', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupBake1dpA', {
          width: 1,
          height: 1,
          depth: 1,
          position: [1, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupBake1dpB', {
          width: 1,
          height: 1,
          depth: 1,
          position: [3, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        childMeshA.metadata = childMeshA.metadata || {};
        childMeshA.metadata.blockKey = 'bake1dpA';
        childMeshB.metadata = childMeshB.metadata || {};
        childMeshB.metadata.blockKey = 'bake1dpB';

        const mockA = mockBoxBlock({ WIDTH: 1, HEIGHT: 1, DEPTH: 1, X: 1, Y: 0, Z: 0 });
        const mockB = mockBoxBlock({ WIDTH: 1, HEIGHT: 1, DEPTH: 1, X: 3, Y: 0, Z: 0 });
        meshMap['bake1dpA'] = mockA.block;
        meshMap['bake1dpB'] = mockB.block;
        try {
          // Irrational factor: exact live values cannot be 4dp, so the blocks
          // must round and the scene must snap onto the rounded values.
          groupMesh.scaling.set(Math.SQRT2, Math.SQRT2, Math.SQRT2);
          groupMesh.computeWorldMatrix(true);

          expect(bakeGroupScale(groupMesh)).to.be.true;

          const is4dp = (v) => Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6;
          for (const holders of [mockA.holders, mockB.holders]) {
            for (const v of Object.values(holders).map((h) => h._v)) {
              expect(v, 'baked block value at 4dp').to.satisfy(is4dp);
            }
          }
          expect(mockA.holders.WIDTH._v).to.equal(1.4142);

          // Live matches the baked block values.
          for (const [mesh, holders] of [
            [childMeshA, mockA.holders],
            [childMeshB, mockB.holders],
          ]) {
            const live = flock.getBlockPositionFromMesh(mesh);
            expect(live.x).to.be.closeTo(holders.X._v, 1e-4);
            expect(live.y).to.be.closeTo(holders.Y._v, 1e-4);
            expect(live.z).to.be.closeTo(holders.Z._v, 1e-4);
          }
        } finally {
          delete meshMap['bake1dpA'];
          delete meshMap['bake1dpB'];
        }
      });

      // A group with one box member at x=2, its blocks mocked so baked values can be read.
      async function setupRotatingGroup(baseName) {
        const groupName = await flock.createGroup(baseName, { position: [0, 0, 0] });
        const childName = await flock.createBox(`${baseName}Child`, {
          width: 1,
          height: 1,
          depth: 1,
          position: [2, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMesh = flock.scene.getMeshByName(childName);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMesh, 'child created').to.exist;
        childMesh.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);
        groupMesh.metadata = groupMesh.metadata || {};
        groupMesh.metadata.blockKey = 'rot1dpGroup';

        const mockRotBlock = () => {
          const holders = {};
          const inputs = {};
          for (const name of ['X', 'Y', 'Z']) {
            const holder = { _v: 0 };
            holders[name] = holder;
            inputs[name] = {
              connection: {
                targetBlock: () => ({
                  getField: (f) => (f === 'NUM' ? {} : null),
                  getFieldValue: () => String(holder._v),
                  setFieldValue: (nv) => {
                    holder._v = Number(nv);
                  },
                }),
              },
            };
          }
          return {
            holders,
            block: {
              id: 'rot_rot1dpChild',
              type: 'rotate_to',
              disposed: false,
              getFieldValue: (f) => (f === 'MODEL' ? 'rot1dpVar' : null),
              getInput: (name) => inputs[name] || null,
              getNextBlock: () => null,
            },
          };
        };
        const rot = mockRotBlock();
        const memberHolders = {};
        const memberInputs = {};
        for (const [name, v] of Object.entries({ X: 2, Y: 0, Z: 0 })) {
          const holder = { _v: v };
          memberHolders[name] = holder;
          memberInputs[name] = {
            connection: {
              targetBlock: () => ({
                getField: (f) => (f === 'NUM' ? {} : null),
                getFieldValue: () => String(holder._v),
                setFieldValue: (nv) => {
                  holder._v = Number(nv);
                },
              }),
            },
          };
        }
        memberInputs.DO = { connection: { targetBlock: () => rot.block } };
        const memberBlock = {
          id: 'rot1dpChild',
          type: 'create_box',
          disposed: false,
          getFieldValue: (f) => (f === 'ID_VAR' ? 'rot1dpVar' : null),
          getInput: (name) => memberInputs[name] || null,
        };
        childMesh.metadata = childMesh.metadata || {};
        childMesh.metadata.blockKey = memberBlock.id;
        meshMap[memberBlock.id] = memberBlock;
        return { groupMesh, childMesh, rot, memberHolders, memberBlock };
      }

      it('should write rotation-baked member positions at 4dp and snap live onto them', async function () {
        this.timeout(15000);

        const { groupMesh, childMesh, rot, memberHolders, memberBlock } =
          await setupRotatingGroup('hierarchyGroupRot1dp');
        try {
          // 45 degrees orbits the member to irrational coordinates.
          groupMesh.rotationQuaternion = flock.eulerDegreesToQuat(0, 45, 0);
          groupMesh.computeWorldMatrix(true);

          updateChildBlockRotations(groupMesh);

          const is2dp = (v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6;
          const is4dp = (v) => Math.abs(v * 1e4 - Math.round(v * 1e4)) < 1e-6;
          for (const v of Object.values(memberHolders).map((h) => h._v)) {
            expect(v, 'baked position at 4dp').to.satisfy(is4dp);
          }
          for (const v of Object.values(rot.holders).map((h) => h._v)) {
            expect(v, 'baked rotation at 2dp').to.satisfy(is2dp);
          }
          expect(rot.holders.Y._v).to.be.closeTo(45, 0.1);

          const live = flock.getBlockPositionFromMesh(childMesh);
          expect(live.x).to.be.closeTo(memberHolders.X._v, 1e-4);
          expect(live.y).to.be.closeTo(memberHolders.Y._v, 1e-4);
          expect(live.z).to.be.closeTo(memberHolders.Z._v, 1e-4);
        } finally {
          delete meshMap[memberBlock.id];
        }
      });

      it('should write member rotations to hundredths of a degree', async function () {
        this.timeout(15000);

        const { groupMesh, rot, memberBlock } = await setupRotatingGroup('hierarchyGroupRot2dp');
        try {
          groupMesh.rotationQuaternion = flock.eulerDegreesToQuat(0, 33.333, 0);
          groupMesh.computeWorldMatrix(true);
          updateChildBlockRotations(groupMesh);
          expect(rot.holders.Y._v).to.be.closeTo(33.33, 1e-6);
        } finally {
          delete meshMap[memberBlock.id];
        }
      });

      it('should not accumulate rounding over a many-step group rotation', async function () {
        this.timeout(15000);

        const { groupMesh, rot, memberHolders, memberBlock } =
          await setupRotatingGroup('hierarchyGroupRotSteps');
        try {
          // Like a slider drag: many small steps, each written without a
          // snap, then one snap when the session ends.
          const steps = 130;
          for (let k = 1; k <= steps; k++) {
            groupMesh.rotationQuaternion = flock.eulerDegreesToQuat(0, (90 * k) / steps, 0);
            groupMesh.computeWorldMatrix(true);
            updateChildBlockRotations(groupMesh, { snap: false });
          }
          updateChildBlockRotations(groupMesh);

          expect(rot.holders.Y._v).to.equal(90);
          expect(memberHolders.X._v).to.equal(2);
          expect(memberHolders.Z._v).to.equal(0);
        } finally {
          delete meshMap[memberBlock.id];
        }
      });

      it('should settle a rotated group to identity, keeping members and nested groups in place', async function () {
        this.timeout(15000);

        const outerName = await flock.createGroup('hierarchySettleOuter', { position: [0, 0, 0] });
        const innerName = await flock.createGroup('hierarchySettleInner', { position: [0, 0, 0] });
        const aName = await flock.createBox('hierarchySettleA', {
          width: 1,
          height: 2,
          depth: 1,
          position: [2, 0, 0],
        });
        const bName = await flock.createBox('hierarchySettleB', {
          width: 1,
          height: 1,
          depth: 3,
          position: [-2, 1, 1],
        });
        meshIds.push(bName, aName, innerName, outerName);
        await flock.setParent(innerName, bName);
        await flock.setParent(outerName, aName);
        await flock.setParent(outerName, innerName);

        const outer = flock.scene.getMeshByName(outerName);
        const inner = flock.scene.getMeshByName(innerName);
        const members = [aName, bName].map((n) => flock.scene.getMeshByName(n));

        outer.rotationQuaternion = flock.eulerDegreesToQuat(90, 30, 0);
        outer.computeWorldMatrix(true);
        const worldPose = (m) => {
          m.computeWorldMatrix(true);
          const scale = new flock.BABYLON.Vector3();
          const quat = new flock.BABYLON.Quaternion();
          const pos = new flock.BABYLON.Vector3();
          m.getWorldMatrix().decompose(scale, quat, pos);
          return { pos, quat };
        };
        const before = members.map(worldPose);

        settleGroupRotation(outer);

        for (const g of [outer, inner]) {
          g.computeWorldMatrix(true);
          const q = worldPose(g).quat;
          expect(Math.abs(q.w), `${g.name} world rotation`).to.be.closeTo(1, 1e-4);
        }
        members.forEach((m, i) => {
          const after = worldPose(m);
          expect(after.pos.subtract(before[i].pos).length(), `${m.name} position`).to.be.below(1e-3);
          expect(Math.abs(flock.BABYLON.Quaternion.Dot(after.quat, before[i].quat)), `${m.name} rotation`).to.be.closeTo(1, 1e-4);
        });
        expect(members[1].parent).to.equal(inner);
        expect(inner.parent).to.equal(outer);
        const bBounds = members[1].getHierarchyBoundingVectors(true);
        const bCentre = bBounds.min.add(bBounds.max).scale(0.5);
        expect(inner.getAbsolutePosition().subtract(bCentre).length()).to.be.below(0.01);
      });

      it('should chain repeated uniform group scale bakes into member blocks', async function () {
        this.timeout(30000);

        const groupName = await flock.createGroup('hierarchyGroupBakeRepeat', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupBakeRepeatA', {
          width: 4,
          height: 4,
          depth: 4,
          position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupBakeRepeatB', {
          width: 2,
          height: 2,
          depth: 2,
          position: [6, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        childMeshA.metadata = childMeshA.metadata || {};
        childMeshA.metadata.blockKey = 'bakeRepeatKeyA';
        childMeshB.metadata = childMeshB.metadata || {};
        childMeshB.metadata.blockKey = 'bakeRepeatKeyB';
        const mockA = mockBoxBlock({ WIDTH: 4, HEIGHT: 4, DEPTH: 4, X: 0, Y: 0, Z: 0 });
        const mockB = mockBoxBlock({ WIDTH: 2, HEIGHT: 2, DEPTH: 2, X: 6, Y: 0, Z: 0 });
        meshMap['bakeRepeatKeyA'] = mockA.block;
        meshMap['bakeRepeatKeyB'] = mockB.block;
        try {
          let expectedAX = 0;
          let expectedBX = 6;
          let expectedWA = 4;
          let expectedWB = 2;
          for (let i = 0; i < 5; i++) {
            groupMesh.scaling.set(1.5, 1.5, 1.5);
            groupMesh.computeWorldMatrix(true);
            expect(bakeGroupScale(groupMesh), `bake ${i}`).to.be.true;
            expectedAX = 2.5 + 1.5 * (expectedAX - 2.5);
            expectedBX = 2.5 + 1.5 * (expectedBX - 2.5);
            expectedWA *= 1.5;
            expectedWB *= 1.5;
            expect(childMeshA.getAbsolutePosition().x).to.be.closeTo(expectedAX, 0.1);
            expect(childMeshB.getAbsolutePosition().x).to.be.closeTo(expectedBX, 0.1);
            expect(groupMesh.scaling.x).to.be.closeTo(1, 1e-6);
            expect(mockA.holders.WIDTH._v).to.be.closeTo(expectedWA, 0.2);
            expect(mockB.holders.WIDTH._v).to.be.closeTo(expectedWB, 0.2);
          }
        } finally {
          delete meshMap['bakeRepeatKeyA'];
          delete meshMap['bakeRepeatKeyB'];
        }
      });

      it('should bake past nested meshes that own no blocks', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupBakeNested', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupBakeNestedA', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupBakeNestedB', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 2, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        // A nested mesh with no block of its own, like a model part: it must
        // neither block the bake nor receive size writes, just ride along.
        delete childMeshB.metadata.blockKey;
        childMeshB.setParent(childMeshA);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        childMeshA.metadata = childMeshA.metadata || {};
        childMeshA.metadata.blockKey = 'bakeNestedKey';
        const mock = mockBoxBlock({ WIDTH: 1, HEIGHT: 1, DEPTH: 1, X: 0, Y: 0, Z: 0 });
        meshMap['bakeNestedKey'] = mock.block;
        try {
          groupMesh.scaling.set(2, 2, 2);
          groupMesh.computeWorldMatrix(true);

          expect(bakeGroupScale(groupMesh)).to.be.true;

          expect(groupMesh.scaling.x).to.be.closeTo(1, 1e-6);
          expect(mock.holders.WIDTH._v).to.be.closeTo(2, 0.05);
          expect(childMeshB.getAbsolutePosition().y).to.be.closeTo(3.5, 0.05);
        } finally {
          delete meshMap['bakeNestedKey'];
        }
      });

      it('should bake member world positions when the group rotates', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupRotBake', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupRotBakeA', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupRotBakeB', {
          width: 1,
          height: 1,
          depth: 1,
          position: [4, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        const mockRotBlock = (modelVar) => {
          const holders = {};
          const inputs = {};
          for (const name of ['X', 'Y', 'Z']) {
            const holder = { _v: 0 };
            holders[name] = holder;
            inputs[name] = {
              connection: {
                targetBlock: () => ({
                  getField: (f) => (f === 'NUM' ? {} : null),
                  getFieldValue: () => String(holder._v),
                  setFieldValue: (nv) => {
                    holder._v = Number(nv);
                  },
                }),
              },
            };
          }
          return {
            holders,
            block: {
              id: `rot_${modelVar}`,
              type: 'rotate_to',
              disposed: false,
              getFieldValue: (f) => (f === 'MODEL' ? modelVar : null),
              getInput: (name) => inputs[name] || null,
              getNextBlock: () => null,
            },
          };
        };
        const mockMember = (modelVar, values) => {
          const holders = {};
          const inputs = {};
          for (const [name, v] of Object.entries(values)) {
            const holder = { _v: v };
            holders[name] = holder;
            inputs[name] = {
              connection: {
                targetBlock: () => ({
                  getField: (f) => (f === 'NUM' ? {} : null),
                  getFieldValue: () => String(holder._v),
                  setFieldValue: (nv) => {
                    holder._v = Number(nv);
                  },
                }),
              },
            };
          }
          const rot = mockRotBlock(modelVar);
          inputs.DO = { connection: { targetBlock: () => rot.block } };
          return {
            holders,
            rotHolders: rot.holders,
            block: {
              id: `member_${modelVar}`,
              type: 'create_box',
              disposed: false,
              getFieldValue: (f) => (f === 'ID_VAR' ? modelVar : null),
              getInput: (name) => inputs[name] || null,
            },
          };
        };
        const mockA = mockMember('rotVarA', { X: 0, Y: 0, Z: 0 });
        const mockB = mockMember('rotVarB', { X: 4, Y: 0, Z: 0 });
        childMeshA.metadata = childMeshA.metadata || {};
        childMeshA.metadata.blockKey = mockA.block.id;
        childMeshB.metadata = childMeshB.metadata || {};
        childMeshB.metadata.blockKey = mockB.block.id;
        meshMap[mockA.block.id] = mockA.block;
        meshMap[mockB.block.id] = mockB.block;
        try {
          groupMesh.rotationQuaternion = flock.eulerDegreesToQuat(0, 90, 0);
          groupMesh.computeWorldMatrix(true);

          updateChildBlockRotations(groupMesh);

          const liveA = childMeshA.getAbsolutePosition();
          const liveB = childMeshB.getAbsolutePosition();
          expect(mockA.holders.X._v).to.be.closeTo(liveA.x, 0.05);
          expect(mockA.holders.Z._v).to.be.closeTo(liveA.z, 0.05);
          expect(mockB.holders.X._v).to.be.closeTo(liveB.x, 0.05);
          expect(mockB.holders.Z._v).to.be.closeTo(liveB.z, 0.05);
          expect(mockA.rotHolders.Y._v).to.be.closeTo(90, 0.5);
          expect(liveA.x).to.not.be.closeTo(0, 0.5);
        } finally {
          delete meshMap[mockA.block.id];
          delete meshMap[mockB.block.id];
        }
      });

      it('should re-anchor a drifted group origin to its members', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupHeal', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupHealA', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupHealB', {
          width: 1,
          height: 1,
          depth: 1,
          position: [4, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        // Drift the origin alone (members detached so they hold still),
        // then reattach: this is the state that would multiply offsets on
        // the next scale if left in place.
        childMeshA.setParent(null);
        childMeshB.setParent(null);
        const beforeA = childMeshA.getAbsolutePosition().clone();
        const beforeB = childMeshB.getAbsolutePosition().clone();
        groupMesh.position.x += 7.5;
        groupMesh.computeWorldMatrix(true);
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);

        healGroupOrigin(groupMesh);

        expect(groupMesh.position.x).to.be.closeTo(2, 0.05);
        expect(childMeshA.getAbsolutePosition().x).to.be.closeTo(beforeA.x, 0.05);
        expect(childMeshB.getAbsolutePosition().x).to.be.closeTo(beforeB.x, 0.05);

        // Already aligned: no-op.
        const ox = groupMesh.position.x;
        healGroupOrigin(groupMesh);
        expect(groupMesh.position.x).to.be.closeTo(ox, 1e-6);
      });

      it('should commit a gizmo scale drag without creating a group resize block', async function () {        this.timeout(15000);
        if (!Blockly.getMainWorkspace()) {
          Blockly.common?.setMainWorkspace?.(new Blockly.Workspace());
        }

        const ws = new Blockly.Workspace();
        const vnum = (parent, input, v) => {
          const holder = { _v: v };
          const n = ws.newBlock('math_number');
          n.setFieldValue(String(v), 'NUM');
          n.setShadow(true);
          parent.getInput(input).connection.connect(n.outputConnection);
          return holder;
        };
        const holders = {};
        const rbox = (idVar, x) => {
          const b = ws.newBlock('create_box');
          const vm = ws.getVariableMap();
          let v = vm.getVariable(idVar);
          if (!v) v = vm.createVariable(idVar);
          b.getField('ID_VAR').setValue(typeof v.getId === 'function' ? v.getId() : v.id);
          holders[idVar] = {};
          for (const [name, val] of [
            ['WIDTH', 1],
            ['HEIGHT', 1],
            ['DEPTH', 1],
            ['X', x],
            ['Y', 0],
            ['Z', 0],
          ]) {
            holders[idVar][name] = vnum(b, name, val);
          }
          return b;
        };

        const groupName = await flock.createGroup('hierarchyGroupCommit', { position: [0, 0, 0] });
        const childNameA = await flock.createBox('hierarchyGroupCommitA', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const childNameB = await flock.createBox('hierarchyGroupCommitB', {
          width: 1,
          height: 1,
          depth: 1,
          position: [4, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMeshA = flock.scene.getMeshByName(childNameA);
        const childMeshB = flock.scene.getMeshByName(childNameB);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMeshA, 'child A created').to.exist;
        expect(childMeshB, 'child B created').to.exist;
        childMeshA.setParent(groupMesh);
        childMeshB.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        const boxBlockA = rbox('commitBoxA', 0);
        const boxBlockB = rbox('commitBoxB', 4);
        childMeshA.metadata = childMeshA.metadata || {};
        childMeshA.metadata.blockKey = boxBlockA.id;
        childMeshB.metadata = childMeshB.metadata || {};
        childMeshB.metadata.blockKey = boxBlockB.id;
        meshMap[boxBlockA.id] = boxBlockA;
        meshMap[boxBlockB.id] = boxBlockB;
        const groupBlock = ws.newBlock('create_group');
        const gvm = ws.getVariableMap();
        let gv = gvm.getVariable('commitGroup');
        if (!gv) gv = gvm.createVariable('commitGroup');
        groupBlock.getField('ID_VAR').setValue(typeof gv.getId === 'function' ? gv.getId() : gv.id);
        groupMesh.metadata = groupMesh.metadata || {};
        groupMesh.metadata.blockKey = groupBlock.id;
        meshMap[groupBlock.id] = groupBlock;
        const bottomY = flock.getEffectiveWorldBounds(groupMesh).min.y;
        try {
          // Drag: scale the group node.
          groupMesh.scaling.set(2, 2, 2);
          groupMesh.computeWorldMatrix(true);
          // Drag-end commit through the real updateScaleBlock path.
          updateScaleBlock(groupMesh, bottomY);

          expect(groupMesh.scaling.x).to.be.closeTo(1, 1e-6);
          expect(childMeshA.getAbsolutePosition().x).to.be.closeTo(-2, 0.05);
          expect(childMeshB.getAbsolutePosition().x).to.be.closeTo(6, 0.05);
          const numVal = (b, name) =>
            Number(b.getInput(name).connection.targetBlock().getFieldValue('NUM'));
          expect(numVal(boxBlockA, 'WIDTH')).to.be.closeTo(2, 0.05);
          expect(numVal(boxBlockB, 'WIDTH')).to.be.closeTo(2, 0.05);
          expect(numVal(boxBlockA, 'X')).to.be.closeTo(-2, 0.05);
          expect(numVal(boxBlockB, 'X')).to.be.closeTo(6, 0.05);
          const resizeBlocks = ws
            .getAllBlocks(false)
            .filter((b) => b.type === 'resize');
          expect(resizeBlocks).to.have.lengthOf(0);
        } finally {
          delete meshMap[boxBlockA.id];
          delete meshMap[boxBlockB.id];
          delete meshMap[groupBlock.id];
          ws.dispose();
        }
      });

      it('should move gizmo attachment to the group when its mesh is grouped', async function () {
        this.timeout(15000);

        // The attach wrapper installed by setGizmoManager reads the main
        // workspace; the commit test above guarantees one exists by now.
        const ws = Blockly.getMainWorkspace();
        expect(ws, 'main workspace present').to.exist;

        const groupName = await flock.createGroup('hierarchyGroupAttach', { position: [0, 0, 0] });
        const childName = await flock.createBox('hierarchyGroupAttachChild', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMesh = flock.scene.getMeshByName(childName);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMesh, 'child created').to.exist;
        groupMesh.metadata = groupMesh.metadata || {};
        groupMesh.metadata.blockKey = 'attachGroup';
        childMesh.metadata = childMesh.metadata || {};
        childMesh.metadata.blockKey = 'attachChild';
        meshIds.push(groupName, childName);

        const memberMock = {
          id: 'attachChild',
          type: 'create_box',
          disposed: false,
          getSurroundParent: () => groupMock,
          getNextBlock: () => null,
        };
        const groupMock = {
          id: 'attachGroup',
          type: 'create_group',
          disposed: false,
          getFieldValue: (f) => (f === 'ACTIVE' ? 'TRUE' : null),
          getInput: (name) =>
            name === 'DO' ? { connection: { targetBlock: () => memberMock } } : null,
        };

        // Stand-in for the real GizmoManager: records what it is told to
        // attach. The wrapper installed by setGizmoManager climbs to the
        // root, skips locked-mesh handling (no tool active) and records.
        const fake = {
          attachedMesh: childMesh,
          attachedTo: null,
          attachToMesh(m) {
            this.attachedTo = m;
          },
        };
        const previousGizmoManager = gizmoManager;
        setGizmoManager(fake);
        try {
          syncGroupParentOnMove(childMesh, memberMock);
          expect(childMesh.parent).to.equal(groupMesh);
          expect(fake.attachedTo).to.equal(groupMesh);
        } finally {
          fake.attachedMesh = null;
          fake.attachedTo = null;
          setGizmoManager(previousGizmoManager);
        }
      });

      it('should scale a grouped member locally, matching a fresh build', async function () {
        this.timeout(15000);

        // The change event resolves its shadow through the main workspace.
        const ws = Blockly.getMainWorkspace();
        expect(ws, 'main workspace present').to.exist;

        const numShadow = (parent, input, v) => {
          const n = ws.newBlock('math_number');
          n.setFieldValue(String(v), 'NUM');
          n.setShadow(true);
          parent.getInput(input).connection.connect(n.outputConnection);
          return n;
        };
        const memberBlock = (width) => {
          const b = ws.newBlock('create_box');
          numShadow(b, 'WIDTH', width);
          numShadow(b, 'HEIGHT', 2);
          numShadow(b, 'DEPTH', 1);
          return b;
        };

        for (const [tag, groupEuler] of [
          ['rotated', { x: 0, y: 30, z: 0 }],
          ['identity', { x: 0, y: 0, z: 0 }],
        ]) {
          const groupName = await flock.createGroup(`hierarchyGroupScaleEdit${tag}`, {
            position: [0, 0, 0],
          });
          const childName = await flock.createBox(`hierarchyGroupScaleEditChild${tag}`, {
            width: 1,
            height: 2,
            depth: 1,
            position: [2, 0, 0],
          });
          const groupMesh = flock.scene.getMeshByName(groupName);
          const childMesh = flock.scene.getMeshByName(childName);
          expect(groupMesh, 'group mesh created').to.exist;
          expect(childMesh, 'child created').to.exist;
          childMesh.setParent(groupMesh);
          flock.recomputeGroupGeometry(groupMesh);
          meshIds.push(groupName, childName);

          await flock.rotateTo(groupName, groupEuler);

          const b = memberBlock(3);
          const widthShadow = b.getInput('WIDTH').connection.targetBlock();
          const groupMock = {
            id: groupMesh.metadata.blockKey,
            type: 'create_group',
            disposed: false,
          };
          meshMap[groupMock.id] = groupMock;
          const blocksToDispose = [b, widthShadow];
          try {
            childMesh.computeWorldMatrix(true);
            const beforeQ = new flock.BABYLON.Quaternion();
            const beforeS = new flock.BABYLON.Vector3();
            const beforeP = new flock.BABYLON.Vector3();
            childMesh.getWorldMatrix().decompose(beforeS, beforeQ, beforeP);
            const beforeBase = flock.getBlockPositionFromMesh(childMesh);

            updateMeshFromBlock([childMesh], b, {
              type: Blockly.Events.BLOCK_CHANGE,
              element: 'field',
              name: 'NUM',
              blockId: widthShadow.id,
            });

            // Geometry applies synchronously; the re-anchor runs async.
            childMesh.computeWorldMatrix(true);
            childMesh.refreshBoundingInfo();
            const local = childMesh.getBoundingInfo().boundingBox;
            expect(
              (local.maximum.x - local.minimum.x) * Math.abs(childMesh.scaling.x),
              `${tag} width applied`
            ).to.be.closeTo(3, 0.05);

            const start = Date.now();
            let live = flock.getBlockPositionFromMesh(childMesh);
            while (
              Math.abs(live.x - beforeBase.x) > 0.05 ||
              Math.abs(live.y - beforeBase.y) > 0.05 ||
              Math.abs(live.z - beforeBase.z) > 0.05
            ) {
              if (Date.now() - start > 5000) break;
              await new Promise((r) => setTimeout(r, 50));
              live = flock.getBlockPositionFromMesh(childMesh);
            }
            expect(live.x, `${tag} anchor x`).to.be.closeTo(beforeBase.x, 0.05);
            expect(live.y, `${tag} anchor y`).to.be.closeTo(beforeBase.y, 0.05);
            expect(live.z, `${tag} anchor z`).to.be.closeTo(beforeBase.z, 0.05);

            // Orientation untouched: scaling is local, like a fresh build.
            childMesh.computeWorldMatrix(true);
            const afterQ = new flock.BABYLON.Quaternion();
            const afterS = new flock.BABYLON.Vector3();
            const afterP = new flock.BABYLON.Vector3();
            childMesh.getWorldMatrix().decompose(afterS, afterQ, afterP);
            expect(
              Math.abs(flock.BABYLON.Quaternion.Dot(beforeQ, afterQ)),
              `${tag} orientation preserved`
            ).to.be.closeTo(1, 0.001);

            // Still grouped, pivot recomputed onto the resized member.
            expect(childMesh.parent).to.equal(groupMesh);
            expect(groupMesh.position.y, `${tag} pivot recentred`).to.be.closeTo(live.y + 1, 0.1);
          } finally {
            delete meshMap[groupMock.id];
            for (const created of blocksToDispose) {
              try {
                created.dispose();
              } catch {
                /* already gone */
              }
            }
          }
        }
      });

      it('should resync the group pivot after a member resize block edit', async function () {
        this.timeout(15000);

        const ws = Blockly.getMainWorkspace();
        expect(ws, 'main workspace present').to.exist;

        const groupName = await flock.createGroup('hierarchyGroupResizePivot', {
          position: [0, 0, 0],
        });
        const childName = await flock.createBox('hierarchyGroupResizePivotChild', {
          width: 1,
          height: 1,
          depth: 1,
          position: [2, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMesh = flock.scene.getMeshByName(childName);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMesh, 'child created').to.exist;
        childMesh.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName, childName);
        const staleOriginY = groupMesh.position.y;

        const resizeBlock = ws.newBlock('resize');
        const yShadow = ws.newBlock('math_number');
        yShadow.setFieldValue('2', 'NUM');
        yShadow.setShadow(true);
        resizeBlock.getInput('Y').connection.connect(yShadow.outputConnection);
        const mockMember = {
          type: 'create_box',
          disposed: false,
          getInputTargetBlock: () => null,
          getInput: () => null,
        };
        const groupMock = {
          id: groupMesh.metadata.blockKey,
          type: 'create_group',
          disposed: false,
        };
        meshMap[groupMock.id] = groupMock;
        try {
          updateMeshFromBlock([childMesh], mockMember, {
            type: Blockly.Events.BLOCK_CHANGE,
            element: 'field',
            name: 'NUM',
            blockId: yShadow.id,
          });

          // Height doubled about the base, and the pivot followed.
          const bounds = flock.getEffectiveWorldBounds(childMesh);
          expect(bounds.max.y - bounds.min.y).to.be.closeTo(2, 0.05);
          expect(childMesh.parent).to.equal(groupMesh);
          expect(groupMesh.position.y).to.be.closeTo(1, 0.05);
          expect(groupMesh.position.y).to.not.be.closeTo(staleOriginY, 0.2);
        } finally {
          delete meshMap[groupMock.id];
          try {
            resizeBlock.dispose();
          } catch {
            /* already gone */
          }
          try {
            yShadow.dispose();
          } catch {
            /* already gone */
          }
        }
      });

      it('should target the world pose, not the local one, for grouped member physics', async function () {
        this.timeout(15000);

        const groupName = await flock.createGroup('hierarchyGroupPhysTarget', { position: [0, 0, 0] });
        const childName = await flock.createBox('hierarchyGroupPhysTargetChild', {
          width: 1,
          height: 1,
          depth: 1,
          position: [2, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMesh = flock.scene.getMeshByName(childName);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMesh, 'child created').to.exist;
        childMesh.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName, childName);

        await flock.rotateTo(groupName, { x: 0, y: 30, z: 0 });

        const settle = () => new Promise((resolve) => setTimeout(resolve, 200));
        const expectBodyAtWorldPose = (label) => {
          childMesh.computeWorldMatrix(true);
          const [bodyPosition, bodyRotation] = flock.hk._hknp.HP_Body_GetQTransform(
            childMesh.physics._pluginData.hpBodyId
          )[1];
          const origin = childMesh.physics._pluginData.worldRegion?.floatingOrigin ?? {
            x: 0,
            y: 0,
            z: 0,
          };
          const worldPos = childMesh.getAbsolutePosition();
          expect(bodyPosition[0] + origin.x, `${label} x`).to.be.closeTo(worldPos.x, 1e-3);
          expect(bodyPosition[1] + origin.y, `${label} y`).to.be.closeTo(worldPos.y, 1e-3);
          expect(bodyPosition[2] + origin.z, `${label} z`).to.be.closeTo(worldPos.z, 1e-3);
          const worldRot = childMesh.absoluteRotationQuaternion;
          const dot =
            bodyRotation[0] * worldRot.x +
            bodyRotation[1] * worldRot.y +
            bodyRotation[2] * worldRot.z +
            bodyRotation[3] * worldRot.w;
          expect(Math.abs(dot), `${label} rotation`).to.be.closeTo(1, 1e-3);
          return worldPos;
        };

        expect(childMesh.physics, 'child physics body').to.exist;

        await flock.positionAt(childName, { x: 2, y: 0, z: 0, useY: true });
        await settle();
        const worldPos = expectBodyAtWorldPose('positionAt');
        // Local and world differ here (translated, rotated group) - a body
        // placed at the local pose would be nowhere near the world pose.
        expect(worldPos.x).to.not.be.closeTo(childMesh.position.x, 0.1);

        await flock.rotateTo(childName, { x: 0, y: 45, z: 0 });
        await settle();
        expectBodyAtWorldPose('rotateTo');
      });

      it('should fold a group scale into a model-type member exactly once', async function () {
        this.timeout(15000);

        // findOrCreateResizeBlock seeds a *brand-new* resize block from the
        // member's current (already-scaled) size, since that's the right
        // baseline for a standalone model resize. bakeGroupScale reads that
        // member post-unparent, when its own local scaling already carries
        // the group's factor - so a fresh seed must not then be multiplied
        // by that same factor again, or the resize block ends up at
        // factor^2 instead of factor.
        //
        // findOrCreateResizeBlock's from-scratch path calls initSvg/render,
        // which need a rendered Blockly.WorkspaceSvg; this suite's main
        // workspace is headless, so those are stubbed no-ops for the
        // duration of this test (mirroring how BlockSvg behaves when
        // block.rendered is false elsewhere in the app's own code).
        const ws = Blockly.getMainWorkspace();
        expect(ws, 'main workspace present').to.exist;
        const hadInitSvg = Object.prototype.hasOwnProperty.call(Blockly.Block.prototype, 'initSvg');
        const hadRender = Object.prototype.hasOwnProperty.call(Blockly.Block.prototype, 'render');
        if (!Blockly.Block.prototype.initSvg) Blockly.Block.prototype.initSvg = function () {};
        if (!Blockly.Block.prototype.render) Blockly.Block.prototype.render = function () {};

        const groupName = await flock.createGroup('hierarchyGroupModelFold', { position: [0, 0, 0] });
        // Stand-in for a loaded model: any mesh with real geometry works for
        // exercising the resize-block math, since the block type (not the
        // mesh type) selects the load_model code path in scaleMemberSizeInputs.
        const childName = await flock.createBox('hierarchyGroupModelFoldChild', {
          width: 1.5,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const groupMesh = flock.scene.getMeshByName(groupName);
        const childMesh = flock.scene.getMeshByName(childName);
        expect(groupMesh, 'group mesh created').to.exist;
        expect(childMesh, 'child created').to.exist;
        childMesh.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        meshIds.push(groupName);

        const modelBlock = ws.newBlock('load_model');
        const vm = ws.getVariableMap();
        let v = vm.getVariable('modelFoldVar');
        if (!v) v = vm.createVariable('modelFoldVar');
        modelBlock.getField('ID_VAR').setValue(typeof v.getId === 'function' ? v.getId() : v.id);
        childMesh.metadata = childMesh.metadata || {};
        childMesh.metadata.blockKey = modelBlock.id;
        meshMap[modelBlock.id] = modelBlock;

        const groupBlock = ws.newBlock('create_group');
        const gvm = ws.getVariableMap();
        let gv = gvm.getVariable('modelFoldGroup');
        if (!gv) gv = gvm.createVariable('modelFoldGroup');
        groupBlock.getField('ID_VAR').setValue(typeof gv.getId === 'function' ? gv.getId() : gv.id);
        groupMesh.metadata = groupMesh.metadata || {};
        groupMesh.metadata.blockKey = groupBlock.id;
        meshMap[groupBlock.id] = groupBlock;

        const findResizeBlock = () => findInitialSize(modelBlock, null);
        const numVal = (b, name) => getInitialSizeValues(b)[name.toLowerCase()];

        try {
          // First bake: no resize block exists yet - findOrCreateResizeBlock
          // must create one, seeded so it lands on a single application.
          groupMesh.scaling.set(2, 2, 2);
          groupMesh.computeWorldMatrix(true);
          expect(bakeGroupScale(groupMesh)).to.be.true;

          const resizeBlock = findResizeBlock();
          expect(resizeBlock, 'resize block created').to.exist;
          expect(numVal(resizeBlock, 'X')).to.be.closeTo(3, 0.05); // 1.5 * 2, not * 4
          expect(numVal(resizeBlock, 'Y')).to.be.closeTo(2, 0.05);
          expect(numVal(resizeBlock, 'Z')).to.be.closeTo(2, 0.05);

          // Second bake: the resize block now exists, so the multiply path
          // applies and should chain onto the first result.
          groupMesh.scaling.set(1.5, 1.5, 1.5);
          groupMesh.computeWorldMatrix(true);
          expect(bakeGroupScale(groupMesh)).to.be.true;

          expect(numVal(resizeBlock, 'X')).to.be.closeTo(4.5, 0.1); // 3 * 1.5
          expect(numVal(resizeBlock, 'Y')).to.be.closeTo(3, 0.1);
          expect(numVal(resizeBlock, 'Z')).to.be.closeTo(3, 0.1);
        } finally {
          delete meshMap[modelBlock.id];
          delete meshMap[groupBlock.id];
          // Disposing the top-level blocks cascades to their connected
          // children (DO section, resize block, shadow numbers), so nothing
          // else in `created` needs disposing separately.
          if (!modelBlock.disposed) modelBlock.dispose(true);
          if (!groupBlock.disposed) groupBlock.dispose(true);
          if (!hadInitSvg) delete Blockly.Block.prototype.initSvg;
          if (!hadRender) delete Blockly.Block.prototype.render;
        }
      });

      it('should freeze the live pipeline while suppressed', async function () {
        this.timeout(15000);
        const ws = Blockly.getMainWorkspace();
        expect(ws, 'main workspace present').to.exist;
        const created = [];
        const track = (b) => {
          created.push(b);
          return b;
        };
        const numShadow = (parent, input, v) => {
          const n = track(ws.newBlock('math_number'));
          n.setFieldValue(String(v), 'NUM');
          n.setShadow(true);
          parent.getInput(input).connection.connect(n.outputConnection);
          return n;
        };
        const boxBlock = track(ws.newBlock('create_box'));
        const vm = ws.getVariableMap();
        let v = vm.getVariable('suppressBoxVar');
        if (!v) v = vm.createVariable('suppressBoxVar');
        boxBlock.getField('ID_VAR').setValue(typeof v.getId === 'function' ? v.getId() : v.id);
        let widthNum = null;
        for (const [name, val] of [
          ['WIDTH', 3],
          ['HEIGHT', 1],
          ['DEPTH', 1],
          ['X', 0],
          ['Y', 0],
          ['Z', 0],
        ]) {
          const n = numShadow(boxBlock, name, val);
          if (name === 'WIDTH') widthNum = n;
        }
        try {
          const meshName = await flock.createBox('suppressMesh', {
            width: 1,
            height: 1,
            depth: 1,
            position: [0, 0, 0],
          });
          meshIds.push(meshName);
          const mesh = flock.scene.getMeshByName(meshName);
          expect(mesh, 'mesh created').to.exist;
          const evt = {
            type: Blockly.Events.BLOCK_CHANGE,
            element: 'field',
            blockId: widthNum.id,
            name: 'NUM',
          };
          const halfExtent = () => mesh.getBoundingInfo().boundingBox.extendSize.x;

          suppressBlockLiveUpdates(boxBlock.id);
          updateMeshFromBlock([mesh], boxBlock, evt);
          expect(halfExtent()).to.be.closeTo(0.5, 0.02);

          unsuppressBlockLiveUpdates(boxBlock.id);
          updateMeshFromBlock([mesh], boxBlock, evt);
          expect(halfExtent()).to.be.closeTo(1.5, 0.05);
        } finally {
          unsuppressBlockLiveUpdates(boxBlock.id);
          for (const b of created.reverse()) {
            try {
              if (!b.disposed) b.dispose();
            } catch {
              /* already gone */
            }
          }
        }
      });

      it('should not suppress an unrelated block while another is suppressed', async function () {
        // A bulk operation (e.g. bakeGroupScale) suppresses only the blocks
        // it is actively writing to. Suppressed field-change events are
        // dropped, not queued for later replay, so a blanket flag would risk
        // silently eating a real, concurrent edit to a *different* block -
        // e.g. the user dropping a new object into the group a moment later.
        this.timeout(15000);
        const ws = Blockly.getMainWorkspace();
        expect(ws, 'main workspace present').to.exist;
        const created = [];
        const track = (b) => {
          created.push(b);
          return b;
        };
        const numShadow = (parent, input, v) => {
          const n = track(ws.newBlock('math_number'));
          n.setFieldValue(String(v), 'NUM');
          n.setShadow(true);
          parent.getInput(input).connection.connect(n.outputConnection);
          return n;
        };
        const makeBoxBlock = (varName, width) => {
          const b = track(ws.newBlock('create_box'));
          const vm = ws.getVariableMap();
          let v = vm.getVariable(varName);
          if (!v) v = vm.createVariable(varName);
          b.getField('ID_VAR').setValue(typeof v.getId === 'function' ? v.getId() : v.id);
          let widthNum = null;
          for (const [name, val] of [
            ['WIDTH', width],
            ['HEIGHT', 1],
            ['DEPTH', 1],
            ['X', 0],
            ['Y', 0],
            ['Z', 0],
          ]) {
            const n = numShadow(b, name, val);
            if (name === 'WIDTH') widthNum = n;
          }
          return { block: b, widthNum };
        };

        const suppressed = makeBoxBlock('unrelatedSuppressedVar', 3);
        const other = makeBoxBlock('unrelatedOtherVar', 3);

        try {
          const suppressedMeshName = await flock.createBox('unrelatedSuppressedMesh', {
            width: 1,
            height: 1,
            depth: 1,
            position: [0, 0, 0],
          });
          const otherMeshName = await flock.createBox('unrelatedOtherMesh', {
            width: 1,
            height: 1,
            depth: 1,
            position: [4, 0, 0],
          });
          meshIds.push(suppressedMeshName, otherMeshName);
          const suppressedMesh = flock.scene.getMeshByName(suppressedMeshName);
          const otherMesh = flock.scene.getMeshByName(otherMeshName);
          const halfExtent = (m) => m.getBoundingInfo().boundingBox.extendSize.x;

          suppressBlockLiveUpdates(suppressed.block.id);
          try {
            updateMeshFromBlock(
              [suppressedMesh],
              suppressed.block,
              { type: Blockly.Events.BLOCK_CHANGE, element: 'field', blockId: suppressed.widthNum.id, name: 'NUM' }
            );
            // suppressed block: no change while its own suppression is active.
            expect(halfExtent(suppressedMesh)).to.be.closeTo(0.5, 0.02);

            // A different block's field change, arriving in the same window,
            // must go through unaffected.
            updateMeshFromBlock(
              [otherMesh],
              other.block,
              { type: Blockly.Events.BLOCK_CHANGE, element: 'field', blockId: other.widthNum.id, name: 'NUM' }
            );
            expect(halfExtent(otherMesh)).to.be.closeTo(1.5, 0.05);
          } finally {
            unsuppressBlockLiveUpdates(suppressed.block.id);
          }
        } finally {
          for (const b of created.reverse()) {
            try {
              if (!b.disposed) b.dispose();
            } catch {
              /* already gone */
            }
          }
        }
      });

      it('should keep its outline aligned with two children at different world positions', async function () {
        const groupId = 'hierarchyGroup6';
        const childId1 = 'hierarchyGroupChild6a';
        const childId2 = 'hierarchyGroupChild6b';

        await flock.createGroup(groupId, { position: [4.6, 0.6, -9.4] });
        await flock.createBox(childId2, {
          width: 1,
          height: 1,
          depth: 1,
          position: [4.6, 1, -9.8],
        });
        await flock.setParent(groupId, childId2);
        await flock.createBox(childId1, {
          width: 1,
          height: 1,
          depth: 1,
          position: [4.6, 0.5, -9.0],
        });
        await flock.setParent(groupId, childId1);
        meshIds.push(groupId, childId1, childId2);

        const groupMesh = flock.scene.getMeshByName(groupId);
        const childMesh1 = flock.scene.getMeshByName(childId1);
        const childMesh2 = flock.scene.getMeshByName(childId2);

        const childBounds = childMesh1.getHierarchyBoundingVectors(true);
        flock.BABYLON.Vector3.CheckExtends(
          childMesh2.getHierarchyBoundingVectors(true).min,
          childBounds.min,
          childBounds.max
        );
        flock.BABYLON.Vector3.CheckExtends(
          childMesh2.getHierarchyBoundingVectors(true).max,
          childBounds.min,
          childBounds.max
        );

        groupMesh.computeWorldMatrix(true);
        const groupBB = groupMesh.getBoundingInfo().boundingBox;

        expect(groupBB.minimumWorld.x).to.be.closeTo(childBounds.min.x, 0.05);
        expect(groupBB.maximumWorld.x).to.be.closeTo(childBounds.max.x, 0.05);
        expect(groupBB.minimumWorld.y).to.be.closeTo(childBounds.min.y, 0.05);
        expect(groupBB.maximumWorld.y).to.be.closeTo(childBounds.max.y, 0.05);
        expect(groupBB.minimumWorld.z).to.be.closeTo(childBounds.min.z, 0.05);
        expect(groupBB.maximumWorld.z).to.be.closeTo(childBounds.max.z, 0.05);
      });

      it('should dispose the group and its children together', async function () {
        const groupId = 'hierarchyGroup3';
        const childId = 'hierarchyGroupChild3';

        await flock.createGroup(groupId, { position: [0, 0, 0] });
        await flock.createBox(childId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.setParent(groupId, childId);

        const childMesh = flock.scene.getMeshByName(childId);

        flock.dispose(groupId);

        expect(childMesh.isDisposed()).to.be.true;
        expect(flock.scene.getMeshByName(groupId)).to.not.exist;
      });

      it('should rebuild its own geometry to a centered box matching a given size', async function () {
        const groupId = 'hierarchyGroup4';

        await flock.createGroup(groupId, { position: [0, 2, 0] });
        meshIds.push(groupId);
        const groupMesh = flock.scene.getMeshByName(groupId);

        flock.rebuildGroupGeometry(groupMesh, 2, 3, 4);

        const bb = groupMesh.getBoundingInfo().boundingBox;
        expect(bb.minimum.y).to.be.closeTo(-1.5, 0.01);
        expect(bb.maximum.y).to.be.closeTo(1.5, 0.01);
        expect(bb.minimum.x).to.be.closeTo(-1, 0.01);
        expect(bb.maximum.x).to.be.closeTo(1, 0.01);
        expect(bb.minimum.z).to.be.closeTo(-2, 0.01);
        expect(bb.maximum.z).to.be.closeTo(2, 0.01);
      });
    });

    describe('removeParent', function () {
      it('should remove the parent from the child mesh', async function () {
        const parentId = 'hierarchyParent3';
        const childId = 'hierarchyChild3';

        await flock.createBox(parentId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.createBox(childId, {
          width: 0.5,
          height: 0.5,
          depth: 0.5,
          position: [0, 0, 0],
        });
        meshIds.push(parentId, childId);

        await flock.parentChild(parentId, childId);

        const childMesh = flock.scene.getMeshByName(childId);
        expect(childMesh.parent).to.exist;

        await flock.removeParent(childId);

        expect(childMesh.parent).to.be.null;
      });

      it('should preserve world position after removing parent', async function () {
        const parentId = 'hierarchyParent4';
        const childId = 'hierarchyChild4';

        await flock.createBox(parentId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [5, 0, 0],
        });
        await flock.createBox(childId, {
          width: 0.5,
          height: 0.5,
          depth: 0.5,
          position: [5, 0, 0],
        });
        meshIds.push(parentId, childId);

        await flock.parentChild(parentId, childId);
        const childMesh = flock.scene.getMeshByName(childId);
        const worldPosBefore = childMesh.getAbsolutePosition().clone();

        await flock.removeParent(childId);

        const worldPosAfter = childMesh.getAbsolutePosition();
        expect(worldPosAfter.x).to.be.closeTo(worldPosBefore.x, 0.1);
        expect(worldPosAfter.y).to.be.closeTo(worldPosBefore.y, 0.1);
        expect(worldPosAfter.z).to.be.closeTo(worldPosBefore.z, 0.1);
      });
    });

    describe('makeFollow and stopFollow', function () {
      it('should set a _followObserver on the follower mesh', async function () {
        const followerId = 'follower1';
        const targetId = 'followTarget1';

        await flock.createBox(followerId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.createBox(targetId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [3, 0, 0],
        });
        meshIds.push(followerId, targetId);

        await flock.makeFollow(followerId, targetId, 'CENTER');

        const followerMesh = flock.scene.getMeshByName(followerId);
        expect(followerMesh._followObserver).to.exist;
      });

      it('should clear the _followObserver when stopFollow is called', async function () {
        const followerId = 'follower2';
        const targetId = 'followTarget2';

        await flock.createBox(followerId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await flock.createBox(targetId, {
          width: 1,
          height: 1,
          depth: 1,
          position: [3, 0, 0],
        });
        meshIds.push(followerId, targetId);

        await flock.makeFollow(followerId, targetId, 'CENTER');
        await flock.stopFollow(followerId);

        const followerMesh = flock.scene.getMeshByName(followerId);
        expect(followerMesh._followObserver).to.not.exist;
      });

      const followerBounds = async (followerId, targetId, position, offsetY = 0) => {
        await flock.makeFollow(followerId, targetId, position, 0, offsetY, 0);
        flock.scene.onBeforeRenderObservable.notifyObservers(flock.scene);
        return flock.getEffectiveWorldBounds(flock.scene.getMeshByName(followerId));
      };

      const createFollowPair = async (suffix) => {
        const followerId = `followerAt${suffix}`;
        const targetId = `followTargetAt${suffix}`;
        await flock.createBox(followerId, {
          width: 0.5,
          height: 0.5,
          depth: 0.5,
          position: [0, 0, 0],
        });
        await flock.createBox(targetId, {
          width: 1,
          height: 2,
          depth: 1,
          position: [3, 0, 1],
        });
        meshIds.push(followerId, targetId);
        return { followerId, targetId };
      };

      it('should rest the follower base on the top of the target', async function () {
        const { followerId, targetId } = await createFollowPair('Top');
        const { min, max } = await followerBounds(followerId, targetId, 'on_top');

        expect(min.y).to.be.closeTo(2, 0.001);
        expect((min.x + max.x) / 2).to.be.closeTo(3, 0.001);
        expect((min.z + max.z) / 2).to.be.closeTo(1, 0.001);
      });

      it('should line up the centres, or the anchors at the target', async function () {
        const centre = await createFollowPair('Centre');
        const centreBounds = await followerBounds(centre.followerId, centre.targetId, 'center');
        expect((centreBounds.min.y + centreBounds.max.y) / 2).to.be.closeTo(1, 0.001);

        const at = await createFollowPair('At');
        const atBounds = await followerBounds(at.followerId, at.targetId, 'at');
        expect(atBounds.min.y).to.be.closeTo(0, 0.001);
      });

      it('should still accept the old top, center and bottom names', async function () {
        const top = await createFollowPair('OldTop');
        expect((await followerBounds(top.followerId, top.targetId, 'TOP')).min.y).to.be.closeTo(
          2,
          0.001
        );
        const bottom = await createFollowPair('OldBottom');
        expect(
          (await followerBounds(bottom.followerId, bottom.targetId, 'BOTTOM')).min.y
        ).to.be.closeTo(0, 0.001);
      });

      it('should add the offset to the follow point', async function () {
        const { followerId, targetId } = await createFollowPair('Offset');
        const { min } = await followerBounds(followerId, targetId, 'on_top', 0.5);

        expect(min.y).to.be.closeTo(2.5, 0.001);
      });

      it('should follow the top of a target scaled about its base pivot', async function () {
        const { followerId, targetId } = await createFollowPair('Scaled');
        await flock.setPivot(targetId, { x: 'CENTER', y: 'MIN', z: 'CENTER' });
        flock.scene.getMeshByName(targetId).scaling.y = 3;

        const { min } = await followerBounds(followerId, targetId, 'on_top');

        expect(min.y).to.be.closeTo(6, 0.001);
      });

      it('should place the follower by its own anchor at the target', async function () {
        const { followerId, targetId } = await createFollowPair('Anchor');
        await flock.setAnchor(followerId, { x: 'CENTER', y: 'CENTER', z: 'CENTER' });

        const { min, max } = await followerBounds(followerId, targetId, 'at');

        expect((min.y + max.y) / 2).to.be.closeTo(0, 0.001);
      });

      it('should keep the follower turned its own way when the target turns', async function () {
        const { followerId, targetId } = await createFollowPair('Rotating');
        const { Quaternion } = flock.BABYLON;
        const follower = flock.scene.getMeshByName(followerId);
        const target = flock.scene.getMeshByName(targetId);
        const own = Quaternion.RotationYawPitchRoll(0, 0, Math.PI / 2);
        follower.rotationQuaternion = own.clone();

        await followerBounds(followerId, targetId, 'on_top');
        target.rotationQuaternion = Quaternion.RotationYawPitchRoll(Math.PI / 2, 0, 0);
        flock.scene.onBeforeRenderObservable.notifyObservers(flock.scene);

        expect(Math.abs(Quaternion.Dot(follower.rotationQuaternion, own))).to.be.closeTo(1, 0.001);
      });

      it('should stop following when the target is disposed', async function () {
        const { followerId, targetId } = await createFollowPair('TargetGone');
        await followerBounds(followerId, targetId, 'on_top');
        const follower = flock.scene.getMeshByName(followerId);
        const observer = follower._followObserver;

        flock.scene.getMeshByName(targetId).dispose();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(follower._followObserver).to.not.exist;
        expect(flock.scene.onBeforeRenderObservable.observers).to.not.include(observer);
      });

      it('should stop following when the follower is disposed', async function () {
        const { followerId, targetId } = await createFollowPair('FollowerGone');
        await followerBounds(followerId, targetId, 'on_top');
        const follower = flock.scene.getMeshByName(followerId);
        const observer = follower._followObserver;

        follower.dispose();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(flock.scene.onBeforeRenderObservable.observers).to.not.include(observer);
      });

      it('should drive a dynamic follower while following and restore it at rest after', async function () {
        const { followerId, targetId } = await createFollowPair('Dynamic');
        await flock.setPhysics(followerId, 'DYNAMIC');
        const { PhysicsMotionType, Vector3 } = flock.BABYLON;
        const body = flock.scene.getMeshByName(followerId).physics;

        await followerBounds(followerId, targetId, 'on_top');
        expect(body.getMotionType()).to.equal(PhysicsMotionType.ANIMATED);

        await flock.stopFollow(followerId);
        expect(body.getMotionType()).to.equal(PhysicsMotionType.DYNAMIC);
        expect(body.getLinearVelocity().equals(Vector3.Zero())).to.be.true;
      });

      it('should keep the offset in world axes as the target turns', async function () {
        const { followerId, targetId } = await createFollowPair('Turning');
        await flock.makeFollow(followerId, targetId, 'at', 2, 0, 0);
        const target = flock.scene.getMeshByName(targetId);
        target.rotationQuaternion = flock.BABYLON.Quaternion.RotationYawPitchRoll(Math.PI / 2, 0, 0);
        flock.scene.onBeforeRenderObservable.notifyObservers(flock.scene);
        const { min, max } = flock.getEffectiveWorldBounds(flock.scene.getMeshByName(followerId));

        expect((min.x + max.x) / 2).to.be.closeTo(5, 0.001);
        expect((min.z + max.z) / 2).to.be.closeTo(1, 0.001);
      });

      it('should stay on top of a tipped-over target in world terms', async function () {
        const { followerId, targetId } = await createFollowPair('Tipped');
        const target = flock.scene.getMeshByName(targetId);
        target.rotationQuaternion = flock.BABYLON.Quaternion.RotationYawPitchRoll(0, 0, Math.PI / 2);
        const goal = flock.getEffectiveWorldBounds(target);

        const { min, max } = await followerBounds(followerId, targetId, 'on_top');

        expect(min.y).to.be.closeTo(goal.max.y, 0.001);
        expect((min.x + max.x) / 2).to.be.closeTo((goal.min.x + goal.max.x) / 2, 0.001);
        expect((min.z + max.z) / 2).to.be.closeTo((goal.min.z + goal.max.z) / 2, 0.001);
      });
    });

    describe('hold, attach, and drop @slow', function () {
      this.timeout(30000);

      let lizId, treeId;
      let restoreScene;

      before(async function () {
        restoreScene = useMockPhysicsScene(flock);
        configureDraco(flock.BABYLON);

        lizId = flock.createCharacter({
          modelName: 'Liz3.glb',
          modelId: 'holdTestLiz',
          position: { x: 0, y: 0, z: 0 },
        });

        treeId = flock.createObject({
          modelName: 'tree.glb',
          modelId: 'holdTestTree',
          position: { x: 0, y: 0, z: 0 },
        });

        await pumpAnimation(
          flock,
          Promise.all([waitForModel(flock, lizId), waitForModel(flock, treeId)])
        );
      });

      beforeEach(async function () {
        // Reset tree attachment state before each test
        const treeMesh = flock.scene.getMeshByName(treeId);
        if (treeMesh) {
          treeMesh.detachFromBone?.();
          treeMesh.parent = null;
        }
      });

      after(function () {
        flock.dispose(lizId);
        flock.dispose(treeId);
        restoreScene();
      });

      // hold uses the bone name "Hold" directly (no mapping). Liz3.glb is a
      // mixamo model — its left-hand bone is "mixamorig:LeftHand", not "Hold".
      // hold therefore resolves without attaching; use attach for mixamo models.
      it('hold should resolve without error even when character has no matching Hold bone', async function () {
        await pumpAnimation(flock, flock.hold(treeId, lizId));

        const treeMesh = flock.scene.getMeshByName(treeId);
        // Liz3 (mixamo) has no "Hold" bone — tree stays detached
        expect(treeMesh.parent).to.be.null;
      });

      it("attach should parent the tree to a socket on Liz's skeleton", async function () {
        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Hold' }));

        const treeMesh = flock.scene.getMeshByName(treeId);
        expect(treeMesh.parent, 'tree should be parented to a socket').to.exist;
        expect(treeMesh.parent._transformToBoneReferal, "socket should refer to Liz's skeleton mesh").to
          .exist;
      });

      it('attached mesh should follow Liz when she moves', async function () {
        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Hold' }));

        const lizMesh = flock.scene.getMeshByName(lizId);
        lizMesh.position.x = 10;
        flock.scene.render();

        const treeWorldPos = flock.scene.getMeshByName(treeId).getAbsolutePosition();
        expect(treeWorldPos.x).to.be.closeTo(10, 2);
      });

      it('attach to Head should parent to the real head bone, not the crown tip', async function () {
        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Head' }));

        const treeMesh = flock.scene.getMeshByName(treeId);
        const skeleton = treeMesh.parent._transformToBoneReferal.skeleton;
        expect(skeleton.bones.indexOf(treeMesh.parent.parent)).to.equal(
          skeleton.getBoneIndexByName('mixamorig:Head')
        );
      });

      it('attach to a hand holds the object upright, turned like the character, in the hold pose', async function () {
        const B = flock.BABYLON;
        const idleLizId = flock.createCharacter({
          modelName: 'Liz3.glb',
          modelId: 'socketIdleLiz',
          position: { x: 0, y: 0, z: 0 },
        });
        const boxId = flock.createBox('socketIdleBox', {
          width: 0.1,
          height: 0.5,
          depth: 0.2,
          position: [0, 0, 0],
        });
        meshIds.push(idleLizId, boxId);
        await pumpAnimation(flock, waitForModel(flock, idleLizId));
        const idleLiz = flock.scene.getMeshByName(idleLizId);
        idleLiz.rotationQuaternion = B.Quaternion.FromEulerAngles(0, 0.7, 0);
        const animationPath = flock.animationPath;
        flock.animationPath = '../animations/';
        await pumpAnimation(
          flock,
          flock.switchAnimation(idleLizId, { animationName: 'Idle_Hold', blendDuration: 0 })
        );
        flock.animationPath = animationPath;
        await pumpAnimation(flock, new Promise((resolve) => setTimeout(resolve, 500)));
        const playing = flock.scene.animationGroups.filter((group) => group.isPlaying);
        playing.forEach((group) => group.pause());

        try {
          const box = flock.scene.getMeshByName(boxId);
          for (const boneName of ['LeftHand', 'RightHand']) {
            await pumpAnimation(flock, flock.attach(boxId, idleLizId, { boneName }));
            const world = box.computeWorldMatrix(true);
            const up = B.Vector3.TransformNormal(B.Axis.Y, world).normalize();
            const forward = B.Vector3.TransformNormal(B.Axis.Z, world).normalize();
            expect(up.y, `${boneName} up`).to.be.greaterThan(0.95);
            expect(
              B.Vector3.Dot(forward, idleLiz.forward),
              `${boneName} forward`
            ).to.be.greaterThan(0.95);

            const atOrigin = box.getAbsolutePosition().clone();
            await pumpAnimation(flock, flock.attach(boxId, idleLizId, { boneName, y: 0.3 }));
            const moved = box.getAbsolutePosition().subtract(atOrigin);
            expect(moved.y, `${boneName} offset up`).to.be.closeTo(0.3, 0.03);
            expect(Math.hypot(moved.x, moved.z), `${boneName} offset sideways`).to.be.lessThan(
              0.03
            );
          }
        } finally {
          playing.forEach((group) => group.stop());
        }
      });

      it('attach uses a Socket_ node from the model instead of building one', async function () {
        const lizMesh = flock.scene.getMeshByName(lizId);
        const authored = new flock.BABYLON.TransformNode('Socket_Head', flock.scene);
        authored.parent = lizMesh;
        try {
          await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Head' }));
          expect(flock.scene.getMeshByName(treeId).parent).to.equal(authored);
        } finally {
          await pumpAnimation(flock, flock.drop(treeId));
          authored.dispose(true);
        }
      });

      const renderedBaseY = (id) => {
        const m = flock.scene.getMeshByName(id);
        return m.getHierarchyBoundingVectors(true, (n) => n !== m).min.y;
      };

      it('attach to Head rests the accessory on its base and adds the Y offset on top', async function () {
        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, { boneName: 'Head', x: 0, y: 0, z: 0 })
        );
        const restedBaseY = renderedBaseY(treeId);

        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, { boneName: 'Head', x: 0, y: 0.25, z: 0 })
        );

        const treeMesh = flock.scene.getMeshByName(treeId);
        expect(treeMesh.position.x).to.equal(0);
        expect(treeMesh.position.z).to.equal(0);
        expect(renderedBaseY(treeId)).to.be.closeTo(restedBaseY + 0.25, 1e-3);
      });

      it('attach to Head fits a tilted character as it would an upright one', async function () {
        const lizMesh = flock.scene.getMeshByName(lizId);
        const treeMesh = flock.scene.getMeshByName(treeId);
        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Head' }));
        const uprightPosition = treeMesh.position.clone();
        const uprightRotation = treeMesh.rotationQuaternion.clone();

        treeMesh.detachFromBone?.();
        treeMesh.parent = null;
        const savedRotation = lizMesh.rotationQuaternion?.clone() ?? null;
        lizMesh.rotationQuaternion = flock.eulerDegreesToQuat(35, -10, 0);
        try {
          await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Head' }));
          expect(treeMesh.position.subtract(uprightPosition).length()).to.be.lessThan(1e-4);
          expect(
            Math.abs(flock.BABYLON.Quaternion.Dot(treeMesh.rotationQuaternion, uprightRotation))
          ).to.be.closeTo(1, 1e-6);
          expect(
            Math.abs(
              flock.BABYLON.Quaternion.Dot(
                lizMesh.rotationQuaternion,
                flock.eulerDegreesToQuat(35, -10, 0)
              )
            )
          ).to.be.closeTo(1, 1e-6);
        } finally {
          lizMesh.rotationQuaternion = savedRotation;
        }
      });

      it('attach to Head fits a character under a tilted parent as it would an upright one', async function () {
        const lizMesh = flock.scene.getMeshByName(lizId);
        const treeMesh = flock.scene.getMeshByName(treeId);
        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Head' }));
        const uprightPosition = treeMesh.position.clone();
        const uprightRotation = treeMesh.rotationQuaternion.clone();

        treeMesh.detachFromBone?.();
        treeMesh.parent = null;
        const parent = new flock.BABYLON.TransformNode('tiltedAttachParent', flock.scene);
        parent.rotationQuaternion = flock.eulerDegreesToQuat(30, 0, 20);
        lizMesh.setParent(parent);
        const localRotation = lizMesh.rotationQuaternion.clone();
        try {
          await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Head' }));
          expect(treeMesh.position.subtract(uprightPosition).length()).to.be.lessThan(1e-4);
          expect(
            Math.abs(flock.BABYLON.Quaternion.Dot(treeMesh.rotationQuaternion, uprightRotation))
          ).to.be.closeTo(1, 1e-6);
          expect(
            Math.abs(flock.BABYLON.Quaternion.Dot(lizMesh.rotationQuaternion, localRotation))
          ).to.be.closeTo(1, 1e-6);
        } finally {
          lizMesh.setParent(null);
          parent.dispose();
        }
      });

      it('attach should record the raw offset for model-switch re-attachment', async function () {
        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, { boneName: 'Head', x: 0, y: 0.25, z: 0 })
        );
        const landedY = flock.scene.getMeshByName(treeId).position.y;

        const lizMesh = flock.scene.getMeshByName(lizId);
        const entry = lizMesh.metadata._boneAttachments.find((e) => e.meshName === treeId);
        expect(entry.boneName).to.equal('Head');
        expect(entry.offset).to.deep.equal({ x: 0, y: 0.25, z: 0 });

        // Replaying the tracked offset (what a live model change does) must
        // land in the same place as the original attach.
        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, {
            boneName: entry.boneName,
            x: entry.offset.x,
            y: entry.offset.y,
            z: entry.offset.z,
          })
        );
        expect(flock.scene.getMeshByName(treeId).position.y).to.be.closeTo(landedY, 1e-6);
      });

      it('replaying attach should restore the bone offset after the tree is moved', async function () {
        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, { boneName: 'Head', x: 0, y: 0.25, z: 0 })
        );

        const treeMesh = flock.scene.getMeshByName(treeId);
        const landedY = treeMesh.position.y;
        treeMesh.position.set(1, 2, 3);

        const md = treeMesh.metadata;
        await pumpAnimation(
          flock,
          flock.attach(treeId, md._attachedTargetName, {
            boneName: md._attachedBoneName,
            x: md._attachedOffset.x,
            y: md._attachedOffset.y,
            z: md._attachedOffset.z,
          })
        );

        expect(treeMesh.position.x).to.equal(0);
        expect(treeMesh.position.y).to.be.closeTo(landedY, 1e-6);
        expect(treeMesh.position.z).to.equal(0);
      });

      it('attach to Head rests a centre-origin object base on the attachment point', async function () {
        const gemId = flock.createObject({
          modelName: 'Gem2.glb',
          modelId: 'headTestGem',
          position: { x: 0, y: 0, z: 0 },
        });
        meshIds.push(gemId);
        await pumpAnimation(flock, waitForModel(flock, gemId));
        await pumpAnimation(
          flock,
          flock.attach(gemId, lizId, { boneName: 'Head', x: 0, y: 0, z: 0 })
        );

        const gemMesh = flock.scene.getMeshByName(gemId);
        const skeleton = gemMesh.parent._transformToBoneReferal.skeleton;
        const crownBone = skeleton.bones[skeleton.getBoneIndexByName('mixamorig:HeadTop_End')];
        const anchorY = crownBone.getAbsolutePosition(gemMesh.parent._transformToBoneReferal).y;

        expect(renderedBaseY(gemId)).to.be.closeTo(anchorY, 0.05);
      });

      it('attach to Head lands on a scaled character, not somewhere down its body', async function () {
        const scaledLizId = flock.createCharacter({
          modelName: 'Liz3.glb',
          modelId: 'headTestScaledLiz',
          scale: 2,
          position: { x: 0, y: 0, z: 0 },
        });
        meshIds.push(scaledLizId);
        await pumpAnimation(flock, waitForModel(flock, scaledLizId));

        const gemId = flock.createObject({
          modelName: 'Gem2.glb',
          modelId: 'headTestScaledGem',
          position: { x: 0, y: 0, z: 0 },
        });
        meshIds.push(gemId);
        await pumpAnimation(flock, waitForModel(flock, gemId));
        await pumpAnimation(
          flock,
          flock.attach(gemId, scaledLizId, { boneName: 'Head', x: 0, y: 0, z: 0 })
        );

        const gemMesh = flock.scene.getMeshByName(gemId);
        const skeleton = gemMesh.parent._transformToBoneReferal.skeleton;
        const crownBone = skeleton.bones[skeleton.getBoneIndexByName('mixamorig:HeadTop_End')];
        const anchorY = crownBone.getAbsolutePosition(gemMesh.parent._transformToBoneReferal).y;

        // At scale 1 the neck joint (Head bone) sits well below the crown; if the fix for
        // scaled characters regresses, the gem lands near the neck instead, which would
        // still be closeTo some Y but far from the crown's actual (scaled) height.
        expect(renderedBaseY(gemId)).to.be.closeTo(anchorY, 0.1);
      });

      it('replaying attach should keep the original pre-attach rotation for drop', async function () {
        const treeMesh = flock.scene.getMeshByName(treeId);
        delete treeMesh.metadata?._attachedTargetName;
        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, { boneName: 'Head', x: 0, y: 0.25, z: 0 })
        );
        const firstPreAttach = treeMesh.metadata._preAttachWorldRotation.clone();

        // Rotate Liz, or a re-capture would be indistinguishable
        const lizMesh = flock.scene.getMeshByName(lizId);
        lizMesh.rotationQuaternion = flock.BABYLON.Quaternion.FromEulerAngles(0, 1, 0);
        flock.scene.render();

        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, { boneName: 'Head', x: 0, y: 0.25, z: 0 })
        );

        const after = treeMesh.metadata._preAttachWorldRotation;
        expect(after.x).to.be.closeTo(firstPreAttach.x, 1e-6);
        expect(after.y).to.be.closeTo(firstPreAttach.y, 1e-6);
        expect(after.z).to.be.closeTo(firstPreAttach.z, 1e-6);
        expect(after.w).to.be.closeTo(firstPreAttach.w, 1e-6);

        lizMesh.rotationQuaternion = flock.BABYLON.Quaternion.Identity();
        flock.scene.render();
      });

      it('live model swap on an attached object should land where a re-run does', async function () {
        this.timeout(60000);
        const { updateMeshFromBlock } = await import('../ui/blockmesh.js');

        const attachOpts = { boneName: 'Head', x: 0, y: 0.25, z: 0 };
        // The wrapper's geometry is stale after a swap
        const renderedBoundsOf = (id) => {
          const min = new flock.BABYLON.Vector3(1e9, 1e9, 1e9);
          const max = new flock.BABYLON.Vector3(-1e9, -1e9, -1e9);
          const visit = (node) => {
            const drawn = ['Mesh', 'InstancedMesh'].includes(node.getClassName?.());
            if (drawn && node.getTotalVertices?.()) {
              node.computeWorldMatrix(true);
              node.refreshBoundingInfo?.();
              const bbox = node.getBoundingInfo().boundingBox;
              min.minimizeInPlace(bbox.minimumWorld);
              max.maximizeInPlace(bbox.maximumWorld);
            }
            (node.getChildren?.() || []).forEach(visit);
          };
          (flock.scene.getMeshByName(id).getChildren() || []).forEach(visit);
          expect(max.x, `${id} has drawn geometry`).to.be.greaterThan(min.x);
          return { min, max, centre: min.add(max).scale(0.5) };
        };
        const loadAndAttach = async (modelName, modelId) => {
          const id = flock.createObject({
            modelName,
            modelId,
            position: { x: 0, y: 0, z: 0 },
          });
          meshIds.push(id);
          await pumpAnimation(flock, waitForModel(flock, id));
          await pumpAnimation(flock, flock.attach(id, lizId, attachOpts));
          flock.scene.render();
          return id;
        };

        const rerunId = await loadAndAttach('Heart.glb', 'swapRerunHeart');
        const rerunCentre = renderedBoundsOf(rerunId).centre;

        // Undefined ids keep updateMeshFromBlock off getMainWorkspace()
        const liveId = await loadAndAttach('starboppers.glb', 'swapLiveHeart');
        const block = {
          type: 'load_object',
          getFieldValue: (name) => (name === 'MODELS' ? 'Heart.glb' : null),
          getInput: () => null,
          getInputTargetBlock: () => null,
          inputList: [],
          getParent: () => null,
        };
        const changeEvent = {
          type: 'change',
          element: 'field',
          name: 'MODELS',
        };

        updateMeshFromBlock(flock.scene.getMeshByName(liveId), block, changeEvent);
        await pumpAnimation(flock, new Promise((resolve) => setTimeout(resolve, 2000)));

        const liveCentre = renderedBoundsOf(liveId).centre;
        expect(liveCentre.y).to.be.closeTo(rerunCentre.y, 0.01);
        expect(liveCentre.x).to.be.closeTo(rerunCentre.x, 0.01);
        expect(liveCentre.z).to.be.closeTo(rerunCentre.z, 0.01);
      });

      it('drop should clear the attachment record so a later attach starts fresh', async function () {
        await pumpAnimation(
          flock,
          flock.attach(treeId, lizId, { boneName: 'Head', x: 0, y: 0.25, z: 0 })
        );
        await pumpAnimation(flock, flock.drop(treeId));

        const treeMesh = flock.scene.getMeshByName(treeId);
        expect(treeMesh.metadata._attachedTargetName).to.be.undefined;
        expect(treeMesh.metadata._preAttachWorldRotation).to.be.undefined;
      });

      it('attach should remove physics and drop should restore the previous physics type', async function () {
        await pumpAnimation(flock, flock.drop(treeId));
        await pumpAnimation(flock, flock.setPhysics(treeId, 'STATIC'));

        const treeMesh = flock.scene.getMeshByName(treeId);
        expect(treeMesh.physics, 'physics before attach').to.exist;

        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Hold' }));
        expect(treeMesh.physics, 'physics while attached').to.not.exist;

        await pumpAnimation(flock, flock.drop(treeId));
        expect(treeMesh.physics, 'physics after drop').to.exist;
        expect(treeMesh.metadata.physicsType).to.equal('STATIC');
        expect(treeMesh.metadata._preAttachPhysicsType).to.be.undefined;
      });

      it('attach should remove physics from group members and drop should restore it', async function () {
        const groupId = flock.createGroup('holdTestGroup');
        const boxId = flock.createBox('holdTestGroupBox', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await pumpAnimation(flock, flock.setParent(groupId, boxId));
        await pumpAnimation(flock, flock.setPhysics(boxId, 'STATIC'));

        try {
          const boxMesh = flock.scene.getMeshByName(boxId);
          expect(boxMesh.physics, 'member physics before attach').to.exist;

          await pumpAnimation(flock, flock.attach(groupId, lizId, { boneName: 'Hold' }));
          expect(boxMesh.physics, 'member physics while attached').to.not.exist;

          await pumpAnimation(flock, flock.drop(groupId));
          expect(boxMesh.physics, 'member physics after drop').to.exist;
          expect(boxMesh.metadata.physicsType).to.equal('STATIC');
          expect(boxMesh.metadata._preAttachPhysicsType).to.be.undefined;
        } finally {
          flock.dispose(boxId);
          flock.dispose(groupId);
        }
      });

      it('removing a member from an attached group should restore its physics', async function () {
        const groupId = flock.createGroup('holdTestGroupLeave');
        const boxId = flock.createBox('holdTestGroupLeaveBox', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        await pumpAnimation(flock, flock.setParent(groupId, boxId));
        await pumpAnimation(flock, flock.setPhysics(boxId, 'STATIC'));

        try {
          const boxMesh = flock.scene.getMeshByName(boxId);
          await pumpAnimation(flock, flock.attach(groupId, lizId, { boneName: 'Hold' }));
          expect(boxMesh.physics, 'member physics while attached').to.not.exist;

          await pumpAnimation(flock, flock.removeParent(boxId));
          expect(boxMesh.physics, 'member physics after leaving').to.exist;
          expect(boxMesh.metadata.physicsType).to.equal('STATIC');
          expect(boxMesh.metadata._preAttachPhysicsType).to.be.undefined;

          await pumpAnimation(flock, flock.drop(groupId));
        } finally {
          flock.dispose(boxId);
          flock.dispose(groupId);
        }
      });

      it('adding a member to an attached group should remove its physics until drop', async function () {
        const groupId = flock.createGroup('holdTestGroupJoin');
        const firstId = flock.createBox('holdTestGroupJoinFirst', {
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        const lateId = flock.createBox('holdTestGroupJoinLate', {
          width: 1,
          height: 1,
          depth: 1,
          position: [2, 0, 0],
        });
        await pumpAnimation(flock, flock.setParent(groupId, firstId));
        await pumpAnimation(flock, flock.setPhysics(lateId, 'STATIC'));

        try {
          const lateMesh = flock.scene.getMeshByName(lateId);
          await pumpAnimation(flock, flock.attach(groupId, lizId, { boneName: 'Hold' }));
          expect(lateMesh.physics, 'late member physics before joining').to.exist;

          await pumpAnimation(flock, flock.setParent(groupId, lateId));
          expect(lateMesh.physics, 'late member physics after joining').to.not.exist;

          await pumpAnimation(flock, flock.drop(groupId));
          expect(lateMesh.physics, 'late member physics after drop').to.exist;
          expect(lateMesh.metadata.physicsType).to.equal('STATIC');
          expect(lateMesh.metadata._preAttachPhysicsType).to.be.undefined;
        } finally {
          flock.dispose(firstId);
          flock.dispose(lateId);
          flock.dispose(groupId);
        }
      });

      it('attach to a missing bone should keep physics', async function () {
        await pumpAnimation(flock, flock.drop(treeId));
        await pumpAnimation(flock, flock.setPhysics(treeId, 'STATIC'));

        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'NoSuchBone' }));

        const treeMesh = flock.scene.getMeshByName(treeId);
        expect(treeMesh.parent).to.be.null;
        expect(treeMesh.physics).to.exist;
        expect(treeMesh.metadata._preAttachPhysicsType).to.be.undefined;
      });

      it('drop should detach the tree so it no longer follows Liz', async function () {
        await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Hold' }));
        await pumpAnimation(flock, flock.drop(treeId));

        const treeMesh = flock.scene.getMeshByName(treeId);
        expect(treeMesh.parent).to.be.null;

        const lizMesh = flock.scene.getMeshByName(lizId);
        const posBeforeMove = treeMesh.getAbsolutePosition().clone();

        lizMesh.position.x = 30;
        flock.scene.render();

        const posAfterMove = treeMesh.getAbsolutePosition();
        expect(posAfterMove.x).to.be.closeTo(posBeforeMove.x, 0.5);
      });

      it('attaching to an embodied player in VR should hide the attachment', async function () {
        const lizMesh = flock.scene.getMeshByName(lizId);
        const xrState = {
          mode: flock._xrViewMode,
          xrMode: flock._xrMode,
          sessionActive: flock._xrSessionActive,
          target: flock._xrFollowTarget,
        };
        try {
          flock._xrMode = 'VR';
          flock._xrSessionActive = true;
          flock._xrViewMode = 'embody';
          flock._xrFollowTarget = lizMesh;

          await pumpAnimation(flock, flock.attach(treeId, lizId, { boneName: 'Head' }));

          const treeMesh = flock.scene.getMeshByName(treeId);
          const treeParts = [treeMesh, ...treeMesh.getChildMeshes(false)];
          expect(treeParts.every((part) => part.isVisible === false)).to.be.true;

          await pumpAnimation(flock, flock.drop(treeId));
          expect(treeParts.every((part) => part.isVisible === true)).to.be.true;
        } finally {
          flock._restoreXREmbodiedVisibility();
          flock._xrViewMode = xrState.mode;
          flock._xrMode = xrState.xrMode;
          flock._xrSessionActive = xrState.sessionActive;
          flock._xrFollowTarget = xrState.target;
        }
      });
    });
  });
}

import { expect } from 'chai';
import * as Blockly from 'blockly';
import {
  gizmoManager,
  setGizmoManager,
  disposeGizmoManager,
  disableGizmos,
  exitGizmoState,
  configurePositionGizmo,
  configureRotationGizmo,
  configureScaleGizmo,
  viewMeshWithCamera,
  focusOnMesh,
  toggleGizmo,
  enableGizmos,
  updateRotationBlock,
  updateScaleBlock,
  translateGroupedMesh,
} from '../ui/gizmos.js';
import { getPlaceOnGroundEnabled, setPlaceOnGroundEnabled } from '../ui/controlPreferences.js';
import { defineSensingBlocks } from '../blocks/sensing.js';
import { defineModifyBlocks } from '../blocks/modify.js';
import { showStatus, clearStatus } from '../ui/status.js';
import { getNumberInput } from '../ui/blocklyutil.js';
import { ensureOwnMove } from '../ui/initialTransform.js';
import { meshMap } from '../generators/generators.js';
import {
  blockHandlerRegistry,
  dispatchBlockEvent,
  enableBlockHandlers,
} from '../blocks/blocks.js';
import {
  updateMeshFromBlock,
  updateBlockColorAndHighlight,
  applyInitialTransformRows,
} from '../ui/blockmesh.js';
import { topHandler, makeKeyEvent, dispatchKeyup } from './utils/keyboardDispatcherTestUtils.js';
import { KeyboardDispatcher } from '../main/keyboardDispatcher.js';
import { getCanvasCircle } from '../ui/canvas-utils.js';

export function runGizmoTests(flock) {
  const BABYLON = flock.BABYLON;

  describe('Gizmo Tests @gizmos', function () {
    this.timeout(10000);

    let mgr; // the GizmoManager handed to setGizmoManager() each test
    let createdMeshes;
    let workspace; // headless Blockly workspace (see before())

    before(function () {
      // When the gizmo manager switches or clears its attached mesh it calls
      // Blockly.getMainWorkspace().getBlockById(...). The test harness loads
      // flock but never injects a Blockly UI, so getMainWorkspace() would be
      // null and that call would throw. Provide a headless main workspace so
      // the detach/dispose code paths can run.
      if (Blockly.common?.setMainWorkspace && !Blockly.getMainWorkspace()) {
        workspace = new Blockly.Workspace();
        Blockly.common.setMainWorkspace(workspace);
      }
      enableBlockHandlers(Blockly.getMainWorkspace());
    });

    after(function () {
      if (workspace) {
        workspace.dispose();
        workspace = null;
      }
    });

    beforeEach(function () {
      createdMeshes = [];
      mgr = new BABYLON.GizmoManager(flock.scene, 8);
      setGizmoManager(mgr);
    });

    afterEach(function () {
      createdMeshes.forEach((m) => {
        if (m && !m.isDisposed()) m.dispose();
      });
      createdMeshes = [];
      // Tears down the manager and clears the module-level reference. Safe to
      // call even if a test already disposed it (it null-guards internally).
      disposeGizmoManager();
    });

    function withHeadlessBlocks(fn) {
      const stubs = ['initSvg', 'render'].filter((name) => !Blockly.Block.prototype[name]);
      stubs.forEach((name) => (Blockly.Block.prototype[name] = function () {}));
      try {
        fn();
      } finally {
        stubs.forEach((name) => delete Blockly.Block.prototype[name]);
      }
    }

    function makeBox(name = 'gizmoTestBox') {
      const box = BABYLON.MeshBuilder.CreateBox(name, { size: 1 }, flock.scene);
      createdMeshes.push(box);
      return box;
    }

    // A minimal stand-in for the DOM event PointerInfo wraps — Babylon's own
    // internal pointer-input observers (e.g. the active camera's) also react
    // to notifyObservers() and call preventDefault()/stopPropagation() on it.
    function fakeMouseEvent(button = 0) {
      return { button, preventDefault() {}, stopPropagation() {} };
    }

    // ─── setGizmoManager / attachToMesh wrapper ──────────────────────────────

    describe('setGizmoManager', function () {
      it('exposes the manager through the gizmoManager binding', function () {
        expect(gizmoManager).to.equal(mgr);
      });

      it('attaches a top-level mesh', function () {
        const box = makeBox();
        mgr.attachToMesh(box);
        expect(gizmoManager.attachedMesh).to.equal(box);
      });

      it('detaches when passed null', function () {
        const box = makeBox();
        mgr.attachToMesh(box);
        expect(gizmoManager.attachedMesh).to.equal(box);
        mgr.attachToMesh(null);
        expect(gizmoManager.attachedMesh).to.be.null;
      });

      it('never attaches the ground mesh and turns gizmos off', function () {
        mgr.positionGizmoEnabled = true;
        const ground = makeBox('ground');
        mgr.attachToMesh(ground);
        expect(gizmoManager.attachedMesh).to.be.null;
        expect(mgr.positionGizmoEnabled).to.be.false;
      });

      it('attaches the root mesh when a child is picked', function () {
        const parent = makeBox('parentBox');
        const child = makeBox('childBox');
        child.parent = parent;
        mgr.attachToMesh(child);
        expect(gizmoManager.attachedMesh).to.equal(parent);
      });

      it('re-attaching the same mesh is a no-op', function () {
        const box = makeBox();
        mgr.attachToMesh(box);
        expect(() => mgr.attachToMesh(box)).to.not.throw();
        expect(gizmoManager.attachedMesh).to.equal(box);
      });

      it('re-enables prestep on a mesh that has physics', function () {
        const box = makeBox();
        box.physics = { disablePreStep: true };
        mgr.attachToMesh(box);
        expect(box.physics.disablePreStep).to.be.false;
      });

      it('turns gizmos off when the attached mesh is disposed', function () {
        mgr.positionGizmoEnabled = true;
        const box = makeBox();
        mgr.attachToMesh(box);
        expect(gizmoManager.attachedMesh).to.equal(box);

        box.dispose();

        expect(gizmoManager.attachedMesh).to.be.null;
        expect(mgr.positionGizmoEnabled).to.be.false;
      });
    });

    // ─── configurePositionGizmo ──────────────────────────────────────────────

    describe('configurePositionGizmo', function () {
      it('does nothing (no throw) when the manager is null', function () {
        expect(() => configurePositionGizmo(null)).to.not.throw();
      });

      it('enables the position gizmo by default', function () {
        configurePositionGizmo(mgr);
        expect(mgr.positionGizmoEnabled).to.be.true;
      });

      it('can disable the position gizmo', function () {
        configurePositionGizmo(mgr, { enable: false });
        expect(mgr.positionGizmoEnabled).to.be.false;
      });

      it('applies the snap distance', function () {
        configurePositionGizmo(mgr, { snapDistance: 0.5 });
        expect(mgr.gizmos.positionGizmo.snapDistance).to.equal(0.5);
      });

      it('applies custom axis colours', function () {
        const xColor = BABYLON.Color3.Red();
        configurePositionGizmo(mgr, { xColor });
        const mat = mgr.gizmos.positionGizmo.xGizmo._coloredMaterial;
        expect(mat).to.exist;
        expect(mat.diffuseColor.equals(xColor)).to.be.true;
      });

      it('tracks the attached mesh position but not its rotation', function () {
        configurePositionGizmo(mgr, { updateToMatchAttachedMesh: true });
        const pg = mgr.gizmos.positionGizmo;
        expect(pg.updateGizmoPositionToMatchAttachedMesh).to.be.true;
        expect(pg.updateGizmoRotationToMatchAttachedMesh).to.be.false;
      });
    });

    // ─── configureRotationGizmo ──────────────────────────────────────────────

    describe('configureRotationGizmo', function () {
      it('does nothing (no throw) when the manager is null', function () {
        expect(() => configureRotationGizmo(null)).to.not.throw();
      });

      it('enables the rotation gizmo by default', function () {
        configureRotationGizmo(mgr);
        expect(mgr.rotationGizmoEnabled).to.be.true;
      });

      it('applies custom axis colours', function () {
        const yColor = BABYLON.Color3.Green();
        configureRotationGizmo(mgr, { yColor });
        const mat = mgr.gizmos.rotationGizmo.yGizmo._coloredMaterial;
        expect(mat).to.exist;
        expect(mat.diffuseColor.equals(yColor)).to.be.true;
      });

      it('sets updateGizmoRotationToMatchAttachedMesh from the option', function () {
        configureRotationGizmo(mgr, { updateToMatchAttachedMesh: true });
        expect(mgr.gizmos.rotationGizmo.updateGizmoRotationToMatchAttachedMesh).to.be.true;
      });
    });

    // ─── configureScaleGizmo ─────────────────────────────────────────────────

    describe('configureScaleGizmo', function () {
      it('does nothing (no throw) when the manager is null', function () {
        expect(() => configureScaleGizmo(null)).to.not.throw();
      });

      it('enables the scale gizmo by default', function () {
        configureScaleGizmo(mgr);
        expect(mgr.scaleGizmoEnabled).to.be.true;
      });

      it('applies PreserveScaling and sensitivity', function () {
        configureScaleGizmo(mgr, { preserveScaling: false, sensitivity: 9 });
        const sg = mgr.gizmos.scaleGizmo;
        expect(sg.PreserveScaling).to.be.false;
        expect(sg.sensitivity).to.equal(9);
      });

      it('applies the uniform scale ratio', function () {
        configureScaleGizmo(mgr, { uniformScaleRatio: 3.5 });
        const sg = mgr.gizmos.scaleGizmo;
        if (sg.uniformScaleGizmo) {
          expect(sg.uniformScaleGizmo.scaleRatio).to.equal(3.5);
        }
      });

      it('applies custom axis colours', function () {
        const zColor = BABYLON.Color3.Blue();
        configureScaleGizmo(mgr, { zColor });
        const mat = mgr.gizmos.scaleGizmo.zGizmo._coloredMaterial;
        expect(mat).to.exist;
        expect(mat.diffuseColor.equals(zColor)).to.be.true;
      });
    });

    // ─── disableGizmos / exitGizmoState ──────────────────────────────────────

    describe('disableGizmos', function () {
      it('turns every gizmo off', function () {
        mgr.positionGizmoEnabled = true;
        mgr.rotationGizmoEnabled = true;
        mgr.scaleGizmoEnabled = true;
        mgr.boundingBoxGizmoEnabled = true;

        disableGizmos();

        expect(mgr.positionGizmoEnabled).to.be.false;
        expect(mgr.rotationGizmoEnabled).to.be.false;
        expect(mgr.scaleGizmoEnabled).to.be.false;
        expect(mgr.boundingBoxGizmoEnabled).to.be.false;
      });
    });

    describe('exitGizmoState', function () {
      it('disables the active gizmo', function () {
        mgr.positionGizmoEnabled = true;
        exitGizmoState();
        expect(mgr.positionGizmoEnabled).to.be.false;
      });

      it('clears the position readout, which the next tool would not update', function () {
        const status = document.createElement('p');
        status.id = 'gizmoStatus';
        document.body.appendChild(status);
        try {
          showStatus('Position: x: 0.6 y: 1.2 z: 0', { owner: 'position-readout' });
          exitGizmoState();
          expect(status.textContent).to.equal('');
        } finally {
          clearStatus();
          status.remove();
        }
      });
    });

    // ─── toggleGizmo ─────────────────────────────────────────────────────────

    describe('toggleGizmo', function () {
      let buttons;

      function addButton(id, { active = false } = {}) {
        const btn = document.createElement('button');
        btn.id = id;
        btn.className = active ? 'gizmo-button active' : 'gizmo-button';
        document.body.appendChild(btn);
        buttons.push(btn);
        return btn;
      }

      beforeEach(function () {
        buttons = [];
      });

      afterEach(function () {
        buttons.forEach((b) => b.remove());
        buttons = [];
      });

      it('activates the position gizmo and highlights its button', function () {
        addButton('positionButton');
        toggleGizmo('position');
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.true;
        expect(mgr.positionGizmoEnabled).to.be.true;
      });

      it('pressing the same gizmo again toggles it off', function () {
        addButton('positionButton');
        toggleGizmo('position');
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.true;
        expect(mgr.positionGizmoEnabled).to.be.true;
        toggleGizmo('position');
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.false;
        expect(mgr.positionGizmoEnabled).to.be.false;
      });

      it('switching to a different gizmo un-highlights the previous button', function () {
        addButton('positionButton');
        addButton('rotationButton');
        toggleGizmo('position');
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.true;
        expect(document.getElementById('rotationButton').classList.contains('active')).to.be.false;
        toggleGizmo('rotation');
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.false;
        expect(document.getElementById('rotationButton').classList.contains('active')).to.be.true;
      });

      it('turning a gizmo off disables every gizmo flag, not just its own', function () {
        addButton('positionButton');
        toggleGizmo('position');
        expect(mgr.positionGizmoEnabled).to.be.true;
        // Force the other flags on first, so asserting they're off afterward
        // actually demonstrates the toggle-off reset them, rather than
        // trivially passing because they were already false.
        mgr.rotationGizmoEnabled = true;
        mgr.scaleGizmoEnabled = true;
        toggleGizmo('position');
        expect(mgr.positionGizmoEnabled).to.be.false;
        expect(mgr.rotationGizmoEnabled).to.be.false;
        expect(mgr.scaleGizmoEnabled).to.be.false;
      });
    });

    describe('group transform tools', function () {
      let buttons;
      let groupMesh;
      let memberMesh;

      beforeEach(async function () {
        buttons = ['rotationButton', 'scaleButton'].map((id) => {
          const btn = document.createElement('button');
          btn.id = id;
          document.body.appendChild(btn);
          return btn;
        });
        const groupName = await flock.createGroup('gizmoToolGroup', { position: [0, 0, 0] });
        const memberName = await flock.createBox('gizmoToolMember', {
          width: 1,
          height: 2,
          depth: 1,
          position: [2, 0, 0],
        });
        groupMesh = flock.scene.getMeshByName(groupName);
        memberMesh = flock.scene.getMeshByName(memberName);
        memberMesh.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);
        createdMeshes.push(memberMesh, groupMesh);
      });

      afterEach(function () {
        exitGizmoState();
        buttons.forEach((b) => b.remove());
      });

      it('scale offers only the uniform handle for a group, and all handles again for a mesh', function () {
        const box = makeBox('gizmoToolLoose');
        mgr.attachToMesh(groupMesh);
        toggleGizmo('scale');
        const sg = mgr.gizmos.scaleGizmo;
        for (const g of [sg.xGizmo, sg.yGizmo, sg.zGizmo]) {
          expect(g.isEnabled).to.be.false;
          expect(g.attachedMesh).to.equal(null);
        }
        expect(sg.uniformScaleGizmo.attachedMesh).to.equal(groupMesh);

        mgr.attachToMesh(box);
        for (const g of [sg.xGizmo, sg.yGizmo, sg.zGizmo]) {
          expect(g.isEnabled).to.be.true;
          expect(g.attachedMesh).to.equal(box);
        }
      });

      it('rotate offers only the y ring for a group, and all rings again for a mesh', function () {
        const box = makeBox('gizmoToolRotateLoose');
        mgr.attachToMesh(groupMesh);
        toggleGizmo('rotation');
        const rg = mgr.gizmos.rotationGizmo;
        expect(rg.xGizmo.isEnabled).to.be.false;
        expect(rg.zGizmo.isEnabled).to.be.false;
        expect(rg.yGizmo.isEnabled).to.be.true;
        expect(rg.yGizmo.attachedMesh).to.equal(groupMesh);

        mgr.attachToMesh(box);
        for (const g of [rg.xGizmo, rg.yGizmo, rg.zGizmo]) {
          expect(g.isEnabled).to.be.true;
          expect(g.attachedMesh).to.equal(box);
        }
      });

      it('transform tools refuse a collection copy but take its template', async function () {
        const templateName = flock.createBox('gizmoCopiesTemplate', {
          color: '#cc3333',
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 5],
        });
        const id = flock.createCopies({
          sourceMeshName: templateName,
          copiesId: 'gizmoCopies',
          count: 3,
        });
        const start = Date.now();
        while (!flock.meshExists(id) && Date.now() - start < 3000) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const template = flock.scene.getMeshByName(templateName);
        const [copy] = flock.scene.meshes.filter(
          (m) => m.metadata?.copiesId === 'gizmoCopies' && !m.metadata.lookVisual
        );
        createdMeshes.push(copy, template);
        try {
          for (const tool of ['position', 'scale']) {
            mgr.attachToMesh(null);
            toggleGizmo(tool);
            mgr.attachToMesh(copy);
            expect(mgr.attachedMesh, tool).to.be.null;
            mgr.attachToMesh(template);
            expect(mgr.attachedMesh, tool).to.equal(template);
          }
          mgr.attachToMesh(null);
          toggleGizmo('rotation');
          mgr.attachToMesh(copy);
          expect(flock._isCollectionTurner(mgr.attachedMesh)).to.be.true;
          toggleGizmo('select');
          mgr.attachToMesh(copy);
          expect(mgr.attachedMesh).to.equal(copy);
        } finally {
          flock.dispose(id);
        }
      });

      it('turns a collection about its centre when its template is rotated', async function () {
        const templateName = flock.createBox('gizmoTurnTemplate', {
          color: '#cc3333',
          position: [0, 0, 5],
        });
        const id = flock.createCopies({
          sourceMeshName: templateName,
          copiesId: 'gizmoTurnCopies',
          count: 3,
        });
        const start = Date.now();
        while (!flock.meshExists(id) && Date.now() - start < 3000) {
          await new Promise((resolve) => setTimeout(resolve, 20));
        }
        const template = flock.scene.getMeshByName(templateName);
        const items = () =>
          flock.scene.meshes.filter(
            (m) =>
              m === template || (m.metadata?.copiesId === 'gizmoTurnCopies' && !m.metadata.lookVisual)
          );
        const centre = () => {
          const sum = new BABYLON.Vector3();
          items().forEach((m) => sum.addInPlace(m.getAbsolutePosition()));
          return sum.scaleInPlace(1 / items().length);
        };
        createdMeshes.push(template);
        try {
          flock.scene.render();
          const before = centre();
          mgr.attachToMesh(null);
          toggleGizmo('rotation');
          const [, copy] = items();
          mgr.attachToMesh(copy);
          const turner = mgr.attachedMesh;
          expect(flock._isCollectionTurner(turner)).to.be.true;
          expect(turner.position.subtract(before).length()).to.be.below(1e-4);
          mgr.attachToMesh(template);
          expect(mgr.attachedMesh).to.equal(turner);
          const rg = mgr.gizmos.rotationGizmo;
          rg.onDragStartObservable.notifyObservers({});
          turner.rotationQuaternion = flock.eulerDegreesToQuat(0, 90, 0);
          rg.onDragObservable.notifyObservers({});
          rg.onDragEndObservable.notifyObservers({});
          flock.scene.render();
          expect(items()).to.have.length(3);
          expect(centre().subtract(before).length()).to.be.below(1e-4);
          const turned = flock.eulerDegreesToQuat(0, 90, 0);
          items().forEach((m) =>
            expect(Math.abs(BABYLON.Quaternion.Dot(m.absoluteRotationQuaternion, turned))).to.be.closeTo(1, 1e-4)
          );
          toggleGizmo('position');
          expect(mgr.attachedMesh).to.equal(template);
        } finally {
          mgr.attachToMesh(null);
          flock.dispose(id);
        }
      });

      it('clears the gizmo from the group or its members when active is toggled, leaving others alone', async function () {
        const ws = Blockly.getMainWorkspace();
        const groupBlock = Blockly.serialization.blocks.append(
          {
            type: 'create_group',
            extraState: '<mutation xmlns="http://www.w3.org/1999/xhtml" has_do="true"></mutation>',
            fields: { ID_VAR: { name: 'toggleGroupVar' }, ACTIVE: 'TRUE' },
            inputs: {
              DO: { block: { type: 'create_box', fields: { ID_VAR: { name: 'toggleMemberVar' } } } },
            },
          },
          ws
        );
        const memberBlock = groupBlock.getInputTargetBlock('DO');
        const toggledGroup = flock.scene.getMeshByName(
          await flock.createGroup(`toggleGroup__${groupBlock.id}`)
        );
        const toggledMember = flock.scene.getMeshByName(
          await flock.createBox(`toggleMember__${memberBlock.id}`, { position: [3, 0, 0] })
        );
        toggledMember.setParent(toggledGroup);
        flock.recomputeGroupGeometry(toggledGroup);
        createdMeshes.push(toggledMember, toggledGroup);
        const toggle = (value) => {
          groupBlock.setFieldValue(value, 'ACTIVE');
          updateMeshFromBlock([toggledGroup], groupBlock, {
            type: Blockly.Events.BLOCK_CHANGE,
            element: 'field',
            name: 'ACTIVE',
            blockId: groupBlock.id,
          });
        };
        try {
          mgr.attachToMesh(toggledGroup);
          toggleGizmo('position');
          toggle('FALSE');
          expect(toggledMember.parent).to.equal(null);
          expect(mgr.attachedMesh).to.equal(null);

          mgr.attachToMesh(toggledMember);
          toggle('TRUE');
          expect(toggledMember.parent).to.equal(toggledGroup);
          expect(mgr.attachedMesh).to.equal(null);

          const other = makeBox('toggleOther');
          mgr.attachToMesh(other);
          toggle('FALSE');
          expect(mgr.attachedMesh).to.equal(other);
        } finally {
          groupBlock.dispose();
        }
      });

      it('scale restores all axis handles when the tool closes on a group', function () {
        mgr.attachToMesh(groupMesh);
        toggleGizmo('scale');
        const sg = mgr.gizmos.scaleGizmo;
        expect(sg.xGizmo.isEnabled).to.be.false;

        exitGizmoState();
        for (const g of [sg.xGizmo, sg.yGizmo, sg.zGizmo]) {
          expect(g.isEnabled).to.be.true;
        }
      });

      it('scale keeps the depth handle off for a plane, even after a group', function () {
        const plane = makeBox('gizmoToolPlane');
        plane.metadata = { blockKey: 'gizmoToolPlaneKey' };
        meshMap.gizmoToolPlaneKey = { type: 'create_plane' };
        try {
          mgr.attachToMesh(groupMesh);
          toggleGizmo('scale');
          mgr.attachToMesh(plane);
          const sg = mgr.gizmos.scaleGizmo;
          expect(sg.xGizmo.isEnabled).to.be.true;
          expect(sg.yGizmo.isEnabled).to.be.true;
          expect(sg.zGizmo.isEnabled).to.be.false;
          expect(sg.xGizmo.attachedMesh).to.equal(plane);
        } finally {
          delete meshMap.gizmoToolPlaneKey;
        }
      });

      it('rotate settles the group to identity when the tool closes, leaving members in place', function () {
        mgr.attachToMesh(groupMesh);
        toggleGizmo('rotation');
        groupMesh.rotationQuaternion = flock.eulerDegreesToQuat(0, 30, 20);
        groupMesh.computeWorldMatrix(true);
        memberMesh.computeWorldMatrix(true);
        const before = memberMesh.getAbsolutePosition().clone();

        exitGizmoState();

        const q = groupMesh.rotationQuaternion;
        expect(Math.abs(q.w)).to.be.closeTo(1, 1e-6);
        memberMesh.computeWorldMatrix(true);
        expect(memberMesh.getAbsolutePosition().subtract(before).length()).to.be.below(1e-3);
        expect(memberMesh.parent).to.equal(groupMesh);
      });
    });

    describe('uniform scale steps', function () {
      let scaleButton;

      beforeEach(function () {
        scaleButton = document.createElement('button');
        scaleButton.id = 'scaleButton';
        document.body.appendChild(scaleButton);
      });

      afterEach(function () {
        exitGizmoState();
        scaleButton.remove();
      });

      function pressArrowDown(times, shiftKey) {
        for (let i = 0; i < times; i++) {
          topHandler()(makeKeyEvent({ key: 'ArrowDown', shiftKey }));
        }
      }

      it('keeps the proportions of a mesh whose axes start at different scales', function () {
        const box = makeBox('uniformScaleBox');
        box.scaling.set(0.5, 1, 1);
        mgr.attachToMesh(box);
        toggleGizmo('scale');

        pressArrowDown(3, true);
        expect(box.scaling.z).to.be.below(1);
        expect(box.scaling.x / box.scaling.z).to.be.closeTo(0.5, 1e-6);
        expect(box.scaling.y / box.scaling.z).to.be.closeTo(1, 1e-6);

        pressArrowDown(10, false);
        expect(box.scaling.x).to.be.closeTo(0.01, 1e-6);
        expect(box.scaling.x / box.scaling.z).to.be.closeTo(0.5, 1e-6);
        expect(box.scaling.y / box.scaling.z).to.be.closeTo(1, 1e-6);
      });

      it('recovers a zero axis instead of producing NaN', function () {
        const box = makeBox('uniformScaleZeroBox');
        box.scaling.set(0, 1, 1);
        mgr.attachToMesh(box);
        toggleGizmo('scale');

        pressArrowDown(1, true);
        for (const v of [box.scaling.x, box.scaling.y, box.scaling.z]) {
          expect(Number.isFinite(v)).to.be.true;
          expect(v).to.be.at.least(0.01);
        }
      });
    });

    // ─── ground level placement ──────────────────────────────────────────

    describe('ground level placement', function () {
      let positionButton;
      let codePanel;
      let savedGroundLevelAt;
      let savedPlaceOnGround;
      const blocks = [];
      const keys = [];
      const slope = (x) => x / 2;

      before(function () {
        if (!Blockly.Blocks['ground_level']) defineSensingBlocks();
        if (!Blockly.Blocks['combine']) defineModifyBlocks();
      });

      beforeEach(function () {
        positionButton = document.createElement('button');
        positionButton.id = 'positionButton';
        document.body.appendChild(positionButton);
        // Hidden code view: moving then skips highlighting blocks, which needs SVG.
        codePanel = document.createElement('div');
        codePanel.id = 'codePanel';
        codePanel.style.display = 'none';
        document.body.appendChild(codePanel);
        savedGroundLevelAt = flock.getGroundLevelAt;
        flock.getGroundLevelAt = (x) => slope(x);
        savedPlaceOnGround = getPlaceOnGroundEnabled();
      });

      afterEach(function () {
        exitGizmoState();
        positionButton.remove();
        codePanel.remove();
        flock.getGroundLevelAt = savedGroundLevelAt;
        setPlaceOnGroundEnabled(savedPlaceOnGround);
        blocks.splice(0).forEach((b) => !b.disposed && b.dispose(false));
        keys.splice(0).forEach((key) => delete meshMap[key]);
      });

      const number = (value) => ({ shadow: { type: 'math_number', fields: { NUM: value } } });
      const boxState = ({ x, y = 0, onGround = true }) => ({
        type: 'create_box',
        inputs: {
          X: number(x),
          Y: { ...number(y), ...(onGround ? { block: { type: 'ground_level' } } : {}) },
          Z: number(0),
          WIDTH: number(1),
          HEIGHT: number(1),
          DEPTH: number(1),
        },
      });

      function append(state) {
        const block = Blockly.serialization.blocks.append(state, Blockly.getMainWorkspace());
        blocks.push(block);
        return block;
      }

      async function meshFor(block, name, { x, y }) {
        const mesh = flock.scene.getMeshByName(
          await flock.createBox(name, { width: 1, height: 1, depth: 1, position: [x, y, 0] })
        );
        createdMeshes.push(mesh);
        const key = `${name}Key`;
        mesh.metadata = { ...mesh.metadata, blockKey: key };
        meshMap[key] = block;
        keys.push(key);
        return mesh;
      }

      async function groundedBox(x, { y = slope(x), onGround = true } = {}) {
        const block = append(boxState({ x, y, onGround }));
        const mesh = await meshFor(block, `groundBox${blocks.length}`, { x, y });
        return { block, mesh };
      }

      function bottom(mesh) {
        mesh.computeWorldMatrix(true);
        mesh.refreshBoundingInfo();
        return mesh.getBoundingInfo().boundingBox.minimumWorld.y;
      }

      const heightAboveGround = (mesh) => bottom(mesh) - slope(mesh.getAbsolutePosition().x);
      const yTarget = (block) => block.getInputTargetBlock('Y');

      function drag(mesh, dx, dy, steps = 4) {
        const pg = mgr.gizmos.positionGizmo;
        const heights = [];
        pg.onDragStartObservable.notifyObservers({});
        for (let i = 0; i < steps; i++) {
          mesh.position.x += dx / steps;
          mesh.position.y += dy / steps;
          pg.onDragObservable.notifyObservers({});
          heights.push(heightAboveGround(mesh));
        }
        pg.onDragEndObservable.notifyObservers({});
        return heights;
      }

      function startMoving(mesh) {
        mgr.attachToMesh(mesh);
        toggleGizmo('position');
      }

      it('keeps ground level and follows the ground while dragged sideways', async function () {
        const { block, mesh } = await groundedBox(2);
        startMoving(mesh);
        const heights = drag(mesh, 2, 0);
        heights.forEach((h) => expect(h).to.be.closeTo(0, 1e-3));
        expect(yTarget(block).type).to.equal('ground_level');
        expect(getNumberInput(block, 'X')).to.equal(4);
        expect(heightAboveGround(mesh)).to.be.closeTo(0, 1e-3);
      });

      it('turns ground level into a number when lifted', async function () {
        const { block, mesh } = await groundedBox(2);
        startMoving(mesh);
        drag(mesh, 0, 2);
        expect(yTarget(block).type).to.equal('math_number');
        expect(getNumberInput(block, 'Y')).to.be.closeTo(slope(2) + 2, 0.05);
      });

      it('snaps back to ground level near the ground with place on ground on', async function () {
        setPlaceOnGroundEnabled(true);
        const { block, mesh } = await groundedBox(2, { y: slope(2) + 2, onGround: false });
        startMoving(mesh);
        drag(mesh, 0, -1.95);
        expect(yTarget(block).type).to.equal('ground_level');
        expect(heightAboveGround(mesh)).to.be.closeTo(0, 1e-3);
      });

      it('keeps a number near the ground with place on ground off', async function () {
        setPlaceOnGroundEnabled(false);
        const { block, mesh } = await groundedBox(2, { y: slope(2) + 2, onGround: false });
        startMoving(mesh);
        drag(mesh, 0, -1.95);
        expect(yTarget(block).type).to.equal('math_number');
      });

      it('keeps ground level and follows the ground for keyboard moves', async function () {
        const { block, mesh } = await groundedBox(2);
        startMoving(mesh);
        topHandler()(makeKeyEvent({ key: 'ArrowRight' }));
        topHandler()(makeKeyEvent({ key: 'ArrowRight' }));
        expect(mesh.getAbsolutePosition().x).to.be.above(2);
        expect(yTarget(block).type).to.equal('ground_level');
        expect(heightAboveGround(mesh)).to.be.closeTo(0, 1e-3);
      });

      it('puts ground level members of a moved group on the ground at their new place', async function () {
        const groupBlock = append({
          type: 'create_group',
          extraState: '<mutation xmlns="http://www.w3.org/1999/xhtml" has_do="true"></mutation>',
          inputs: { DO: { block: boxState({ x: 2, y: slope(2) }) } },
        });
        const memberBlock = groupBlock.getInputTargetBlock('DO');
        const groupMesh = flock.scene.getMeshByName(
          await flock.createGroup('groundGroup', { position: [0, 0, 0] })
        );
        createdMeshes.push(groupMesh);
        groupMesh.metadata = { ...groupMesh.metadata, blockKey: 'groundGroupKey' };
        meshMap.groundGroupKey = groupBlock;
        keys.push('groundGroupKey');
        const member = await meshFor(memberBlock, 'groundGroupMember', { x: 2, y: slope(2) });
        member.setParent(groupMesh);
        flock.recomputeGroupGeometry(groupMesh);

        startMoving(groupMesh);
        drag(groupMesh, 2, 0);
        expect(yTarget(memberBlock).type).to.equal('ground_level');
        expect(getNumberInput(memberBlock, 'X')).to.be.closeTo(4, 1e-3);
        expect(heightAboveGround(member)).to.be.closeTo(0, 1e-3);
      });

      it('gives combine parts a number when the combined mesh moves, keeping its shape', async function () {
        const combineBlock = append({
          type: 'combine',
          inputs: { PARTS: { block: boxState({ x: 2, y: slope(2) }) } },
        });
        const part = combineBlock.getInputTargetBlock('PARTS');
        const combined = await meshFor(combineBlock, 'groundCombined', { x: 2, y: slope(2) });
        translateGroupedMesh(combined, new BABYLON.Vector3(2, 0, 0));
        expect(yTarget(part).type).to.equal('math_number');
        expect(getNumberInput(part, 'Y')).to.be.closeTo(slope(2), 1e-3);
        expect(getNumberInput(part, 'X')).to.be.closeTo(4, 1e-3);
      });
    });

    // ─── click away from the canvas ──────────────────────────────────────

    describe('click away from canvas', function () {
      let buttons;

      function addButton(id) {
        const btn = document.createElement('button');
        btn.id = id;
        btn.className = 'gizmo-button';
        document.body.appendChild(btn);
        buttons.push(btn);
        return btn;
      }

      function canvasCenter() {
        const canvas =
          flock.scene?.getEngine?.().getRenderingCanvas?.() ??
          document.getElementById('renderCanvas');
        const rect = canvas.getBoundingClientRect();
        return {
          canvas,
          x: (rect.left + rect.right) / 2,
          y: (rect.top + rect.bottom) / 2,
        };
      }

      function clickAt(x, y) {
        window.dispatchEvent(
          new MouseEvent('click', { bubbles: true, cancelable: true, clientX: x, clientY: y })
        );
      }

      const waitForWatcher = () => new Promise((r) => setTimeout(r, 120));

      beforeEach(function () {
        buttons = [];
      });

      afterEach(function () {
        buttons.forEach((b) => b.remove());
        buttons = [];
      });

      it('a click outside the canvas exits the active gizmo', async function () {
        addButton('positionButton');
        toggleGizmo('position');
        expect(mgr.positionGizmoEnabled).to.be.true;
        await waitForWatcher();
        clickAt(-1000, -1000);
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.false;
        expect(mgr.positionGizmoEnabled).to.be.false;
      });

      it('a click outside the canvas with a mesh attached exits and deselects', async function () {
        addButton('positionButton');
        const box = makeBox();
        mgr.attachToMesh(box);
        toggleGizmo('position');
        expect(mgr.positionGizmoEnabled).to.be.true;
        await waitForWatcher();
        clickAt(-1000, -1000);
        expect(mgr.positionGizmoEnabled).to.be.false;
        expect(mgr.attachedMesh).to.be.null;
      });

      it('a click inside the canvas keeps the active gizmo', async function () {
        addButton('positionButton');
        toggleGizmo('position');
        expect(mgr.positionGizmoEnabled).to.be.true;
        await waitForWatcher();
        const { x, y } = canvasCenter();
        clickAt(x, y);
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.true;
        expect(mgr.positionGizmoEnabled).to.be.true;
      });

      it('leaves fly-camera mode alone when it is the only active button', async function () {
        addButton('positionButton');
        addButton('cameraButton');
        toggleGizmo('position');
        expect(mgr.positionGizmoEnabled).to.be.true;
        await waitForWatcher();
        document.getElementById('positionButton').classList.remove('active');
        document.getElementById('cameraButton').classList.add('active');
        clickAt(-1000, -1000);
        expect(document.getElementById('cameraButton').classList.contains('active')).to.be.true;
        expect(mgr.positionGizmoEnabled).to.be.true;
        document.getElementById('positionButton').classList.add('active');
        clickAt(-1000, -1000);
        expect(mgr.positionGizmoEnabled).to.be.false;
      });
    });

    // ─── viewMeshWithCamera: orbit view ──────────────────────────────────────

    describe('viewMeshWithCamera (orbit view)', function () {
      let freeCamera;
      let prevActiveCamera;
      let prevSavedCamera;
      let prevCurrentBlock;

      beforeEach(function () {
        prevActiveCamera = flock.scene.activeCamera;
        prevSavedCamera = flock.savedCamera;
        // viewMeshWithCamera falls back to window.currentBlock when nothing is
        // selected; clear it so the "no selection" case is deterministic.
        prevCurrentBlock = window.currentBlock;
        window.currentBlock = null;

        // A free camera (no metadata.following) selects the orbit-view branch.
        freeCamera = new BABYLON.FreeCamera(
          'orbitTestFreeCamera',
          new BABYLON.Vector3(0, 5, -10),
          flock.scene
        );
        flock.scene.activeCamera = freeCamera;
      });

      afterEach(function () {
        // Orbit no longer tracks gizmo selection, so detach alone does not
        // exit it — always run the full teardown.
        exitGizmoState();
        flock.scene.activeCamera = prevActiveCamera;
        flock.savedCamera = prevSavedCamera;
        window.currentBlock = prevCurrentBlock;
        if (freeCamera && !freeCamera.isDisposed()) freeCamera.dispose();
        freeCamera = null;
      });

      // Select a box and press V (orbit-view on).
      function orbitBox(name = 'orbitBox') {
        const box = makeBox(name);
        mgr.attachToMesh(box);
        viewMeshWithCamera();
        return box;
      }

      it('attaches an ArcRotateCamera tagged orbitView and frames the mesh', function () {
        orbitBox();
        const cam = flock.scene.activeCamera;
        expect(cam).to.be.an.instanceof(BABYLON.ArcRotateCamera);
        expect(cam.metadata?.orbitView).to.be.true;
        // Unit box at the origin: radius clamps to the 8 minimum, target centred.
        expect(cam.radius).to.equal(8);
        expect(cam.target.x).to.be.closeTo(0, 1e-6);
        expect(cam.target.y).to.be.closeTo(0, 1e-6);
        expect(cam.target.z).to.be.closeTo(0, 1e-6);
        // Beta is unconstrained so the user can orbit fully.
        expect(cam.lowerBetaLimit).to.be.null;
        expect(cam.upperBetaLimit).to.be.null;
      });

      it('disables pointer-to-attach while orbiting (drag no longer disconnects)', function () {
        mgr.usePointerToAttachGizmos = true;
        orbitBox();
        expect(mgr.usePointerToAttachGizmos).to.be.false;
      });

      it('V again toggles back to the free camera and restores pointer-to-attach', function () {
        mgr.usePointerToAttachGizmos = true;
        const box = orbitBox();
        mgr.attachToMesh(box);
        viewMeshWithCamera(); // toggle off
        expect(flock.scene.activeCamera).to.equal(freeCamera);
        expect(mgr.usePointerToAttachGizmos).to.be.true;
      });

      it('orbiting does not select the orbited mesh, and ending orbit does not select it either', function () {
        const box = orbitBox();
        expect(window.orbitMesh).to.equal(box);
        expect(mgr.attachedMesh).to.be.null;
        expect(box.showBoundingBox).to.be.true;
        viewMeshWithCamera(); // toggle off
        expect(flock.scene.activeCamera).to.equal(freeCamera);
        expect(mgr.attachedMesh).to.be.null;
        expect(box.showBoundingBox).to.not.be.true;
      });

      it('deselecting the gizmo keeps the orbit camera (independent selection)', function () {
        const box = orbitBox();
        expect(flock.scene.activeCamera).to.not.equal(freeCamera);
        mgr.attachToMesh(null);
        expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
        expect(window.orbitMesh).to.equal(box);
      });

      it('selecting a different mesh keeps the orbit camera on its target', function () {
        const box = orbitBox();
        const other = makeBox('orbitOtherBox');
        mgr.attachToMesh(other);
        expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
        expect(window.orbitMesh).to.equal(box);
        expect(mgr.attachedMesh).to.equal(other);
      });

      it('disposing the orbited mesh exits orbit', function () {
        const box = orbitBox();
        expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
        box.dispose();
        expect(flock.scene.activeCamera).to.equal(freeCamera);
        expect(flock.scene.activeCamera.metadata?.orbitView).to.not.equal(true);
      });

      it('does nothing when no mesh is selected', function () {
        mgr.attachToMesh(null);
        viewMeshWithCamera();
        expect(flock.scene.activeCamera).to.equal(freeCamera);
        expect(flock.scene.activeCamera.metadata?.orbitView).to.not.equal(true);
      });

      it('leaves the play camera (flock.savedCamera) untouched while orbiting', function () {
        const playCamera = new BABYLON.FreeCamera(
          'orbitTestPlayCamera',
          new BABYLON.Vector3(0, 0, 0),
          flock.scene
        );
        flock.savedCamera = playCamera;
        orbitBox();
        expect(flock.savedCamera).to.equal(playCamera);
        playCamera.dispose();
      });

      describe('orbit-preserving tools', function () {
        let buttons;

        function addButton(id) {
          const btn = document.createElement('button');
          btn.id = id;
          btn.className = 'gizmo-button';
          document.body.appendChild(btn);
          buttons.push(btn);
          return btn;
        }

        beforeEach(function () {
          buttons = [];
          ['positionButton', 'rotationButton', 'scaleButton', 'selectButton', 'eyeButton'].forEach(
            addButton
          );
        });

        afterEach(function () {
          buttons.forEach((b) => b.remove());
          buttons = [];
          // toggleGizmo('position'|'rotation'|'scale') registers a
          // click-away watcher on a timer; exitGizmoState clears it.
          exitGizmoState();
        });

        function orbitWithButtons(name = 'orbitPreserveBox') {
          return orbitBox(name);
        }

        it('ending orbit hides the previous orbit mesh box once the gizmo has moved elsewhere', function () {
          const orbitMeshA = orbitWithButtons('orbitEndA');
          toggleGizmo('position');
          const gizmoMeshC = makeBox('orbitEndC');
          // Retarget the position gizmo to C while still orbiting A (a real click).
          flock.scene.onPointerObservable.notifyObservers(
            new BABYLON.PointerInfo(BABYLON.PointerEventTypes.POINTERPICK, fakeMouseEvent(0), {
              pickedMesh: gizmoMeshC,
            })
          );
          expect(mgr.attachedMesh).to.equal(gizmoMeshC);
          // Kept alive by the orbit-preserving fix even though the gizmo moved.
          expect(orbitMeshA.showBoundingBox).to.be.true;

          // End orbit (eye button toggled off — the same disconnectOrbitView()
          // path a "switch orbit target to a different mesh" also goes
          // through) while the gizmo is still on C.
          toggleGizmo('eye');

          expect(flock.scene.activeCamera.metadata?.orbitView).to.not.be.true;
          // A was only kept boxed because it was the orbit target — orbit has
          // ended, and nothing else is tracking it, so its box should not be
          // left on indefinitely.
          expect(orbitMeshA.showBoundingBox).to.not.be.true;
          // The gizmo's own target is untouched by orbit ending.
          expect(mgr.attachedMesh).to.equal(gizmoMeshC);
        });

        it('eye button with no selection orbits the origin', function () {
          mgr.attachToMesh(null);
          toggleGizmo('eye');
          const cam = flock.scene.activeCamera;
          expect(cam.metadata?.orbitView).to.be.true;
          expect(cam.target.length()).to.be.closeTo(0, 1e-6);
          expect(cam.radius).to.be.greaterThan(50);
          expect(window.orbitMesh).to.be.null;
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
        });

        it('clicking a mesh while orbiting the origin retargets orbit to it', function () {
          mgr.attachToMesh(null);
          toggleGizmo('eye');
          const box = makeBox('orbitFromOriginBox');
          box.position.set(5, 0, 0);
          box.computeWorldMatrix(true);
          flock.scene.onPointerObservable.notifyObservers(
            new BABYLON.PointerInfo(BABYLON.PointerEventTypes.POINTERPICK, fakeMouseEvent(0), {
              pickedMesh: box,
            })
          );
          const cam = flock.scene.activeCamera;
          expect(cam.metadata?.orbitView).to.be.true;
          expect(window.orbitMesh).to.equal(box);
          expect(cam.target.x).to.be.closeTo(5, 1e-6);
        });

        describe('eye keyboard cursor', function () {
          const nextTick = () => new Promise((resolve) => setTimeout(resolve, 0));
          const cursorModeActive = () => KeyboardDispatcher._modeStack.at(-1)?.name === 'canvas-cursor';

          function press(key) {
            topHandler()(makeKeyEvent({ key }));
            dispatchKeyup(key);
          }

          async function eyeOnOrigin() {
            mgr.attachToMesh(null);
            toggleGizmo('eye');
            await nextTick();
          }

          it('arrow keys show the canvas cursor while eye is the only tool', async function () {
            await eyeOnOrigin();
            expect(cursorModeActive()).to.be.true;
            press('ArrowRight');
            expect(getCanvasCircle()).to.exist;
          });

          it('Enter over a mesh retargets orbit and hides the cursor so the canvas has focus for WASD', async function () {
            await eyeOnOrigin();
            const box = makeBox('orbitKeyboardRetargetBox');
            box.position.set(5, 0, 0);
            box.computeWorldMatrix(true);
            flock.scene.pick = () => ({ hit: true, pickedMesh: box });
            try {
              press('ArrowRight');
              press('Enter');
            } finally {
              delete flock.scene.pick;
            }
            expect(window.orbitMesh).to.equal(box);
            expect(flock.scene.activeCamera.target.x).to.be.closeTo(5, 1e-6);
            expect(getCanvasCircle()).to.be.null;
            const canvas = flock.scene.getEngine().getRenderingCanvas();
            if (canvas) expect(document.activeElement).to.equal(canvas);
            await nextTick();
            expect(cursorModeActive()).to.be.true;
          });

          it('eye gets the cursor back when a transform closes by clicking away', async function () {
            await eyeOnOrigin();
            toggleGizmo('position');
            await new Promise((resolve) => setTimeout(resolve, 120));
            window.dispatchEvent(
              new MouseEvent('click', { bubbles: true, cancelable: true, clientX: -1000, clientY: -1000 })
            );
            expect(document.getElementById('positionButton').classList.contains('active')).to.be.false;
            expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
            await nextTick();
            expect(cursorModeActive()).to.be.true;
          });

          it('turning eye off ends the cursor mode', async function () {
            await eyeOnOrigin();
            toggleGizmo('eye');
            expect(cursorModeActive()).to.be.false;
          });
        });

        it('position keeps the orbit camera with both buttons lit', function () {
          orbitWithButtons();
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          toggleGizmo('position');
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
          expect(document.getElementById('positionButton').classList.contains('active')).to.be.true;
          expect(mgr.positionGizmoEnabled).to.be.true;
        });

        it('rotation keeps the orbit camera with both buttons lit', function () {
          orbitWithButtons();
          toggleGizmo('rotation');
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
          expect(document.getElementById('rotationButton').classList.contains('active')).to.be.true;
          expect(mgr.rotationGizmoEnabled).to.be.true;
        });

        it('scale keeps the orbit camera with both buttons lit', function () {
          orbitWithButtons();
          toggleGizmo('scale');
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
          expect(document.getElementById('scaleButton').classList.contains('active')).to.be.true;
          expect(mgr.scaleGizmoEnabled).to.be.true;
        });

        it('duplicate keeps the orbit camera with both buttons lit', function () {
          addButton('duplicateButton');
          orbitWithButtons();
          toggleGizmo('duplicate');
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
          expect(document.getElementById('duplicateButton').classList.contains('active')).to.be.true;
        });

        it('toggling the transform off stays in orbit', function () {
          orbitWithButtons();
          toggleGizmo('position');
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          toggleGizmo('position'); // toggle off
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
          expect(document.getElementById('positionButton').classList.contains('active')).to.be.false;
        });

        it('eye toggle-off keeps the transform picked while orbiting', function () {
          orbitWithButtons();
          toggleGizmo('position');
          expect(mgr.positionGizmoEnabled).to.be.true;
          toggleGizmo('eye'); // orbit off
          expect(flock.scene.activeCamera).to.equal(freeCamera);
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.false;
          expect(document.getElementById('positionButton').classList.contains('active')).to.be.true;
          expect(mgr.positionGizmoEnabled).to.be.true;
        });

        it('select keeps the orbit camera with both buttons lit', function () {
          orbitWithButtons();
          toggleGizmo('select');
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
          expect(document.getElementById('selectButton').classList.contains('active')).to.be.true;
        });

        it('add menu keeps the orbit camera with the eye still lit', function () {
          // enableGizmos only wires when every required button exists.
          [
            'duplicateButton',
            'deleteButton',
            'cameraButton',
            'showShapesButton',
            'scrollShapesLeftButton',
            'scrollShapesRightButton',
            'scrollModelsLeftButton',
            'scrollModelsRightButton',
            'scrollObjectsLeftButton',
            'scrollObjectsRightButton',
            'scrollCharactersLeftButton',
            'scrollCharactersRightButton',
          ].forEach(addButton);
          enableGizmos();
          let called = false;
          const saved = window.showShapes;
          window.showShapes = () => (called = true);
          try {
            orbitWithButtons();
            expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
            document.getElementById('showShapesButton').click();
            expect(called).to.be.true;
            expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
            expect(document.getElementById('eyeButton').classList.contains('active')).to.be.true;
          } finally {
            window.showShapes = saved;
          }
        });

        it('a transform started while orbiting begins with nothing picked', function () {
          orbitWithButtons('orbitNothingPicked');
          toggleGizmo('position');
          expect(mgr.attachedMesh).to.be.null;
          expect(mgr.positionGizmoEnabled).to.be.true;
        });

        it('transform can retarget to another mesh without leaving orbit', function () {
          const first = orbitWithButtons('orbitRetargetA');
          mgr.attachToMesh(first);
          toggleGizmo('position');
          expect(mgr.attachedMesh).to.equal(first);
          const second = makeBox('orbitRetargetB');
          mgr.attachToMesh(second);
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(window.orbitMesh).to.equal(first);
          expect(mgr.attachedMesh).to.equal(second);
          expect(mgr.positionGizmoEnabled).to.be.true;
        });

        it('a real click retargets the transform gizmo and keeps the orbited mesh boxed (not the new target)', function () {
          const first = orbitWithButtons('orbitClickRetargetA');
          toggleGizmo('position');
          const second = makeBox('orbitClickRetargetB');

          flock.scene.onPointerObservable.notifyObservers(
            new BABYLON.PointerInfo(BABYLON.PointerEventTypes.POINTERPICK, fakeMouseEvent(0), { pickedMesh: second })
          );

          expect(mgr.attachedMesh).to.equal(second);
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(window.orbitMesh).to.equal(first);
          // The orbited mesh's box would otherwise be hidden by
          // resetAttachedMesh() switching the gizmo away from it.
          expect(first.showBoundingBox).to.be.true;
          // The new gizmo target gets no box of its own — only the orbited
          // mesh keeps one, matching how retargeting behaved before this.
          expect(second.showBoundingBox).to.not.be.true;
        });

        it('a drag (POINTERDOWN with no matching POINTERPICK) does not retarget the gizmo', function () {
          const first = orbitWithButtons('orbitDragNoRetargetA');
          mgr.attachToMesh(first);
          toggleGizmo('position');
          const second = makeBox('orbitDragNoRetargetB');

          // A drag never fires POINTERPICK; simulate the raw pointerdown that
          // Babylon's built-in usePointerToAttachGizmos would have reacted to,
          // to prove this observer (POINTERPICK-only) ignores it.
          flock.scene.onPointerObservable.notifyObservers(
            new BABYLON.PointerInfo(BABYLON.PointerEventTypes.POINTERDOWN, fakeMouseEvent(0), { pickedMesh: second })
          );

          expect(mgr.attachedMesh).to.equal(first);
        });

        it('a secondary-button (right) click does not retarget the gizmo', function () {
          const first = orbitWithButtons('orbitRightClickNoRetargetA');
          mgr.attachToMesh(first);
          toggleGizmo('position');
          const second = makeBox('orbitRightClickNoRetargetB');

          // Babylon's click detection doesn't filter by button, so a
          // right-click that doesn't drag still fires POINTERPICK.
          flock.scene.onPointerObservable.notifyObservers(
            new BABYLON.PointerInfo(BABYLON.PointerEventTypes.POINTERPICK, fakeMouseEvent(2), { pickedMesh: second })
          );

          expect(mgr.attachedMesh).to.equal(first);
        });

        it('transform leaves pointer attach off while orbiting, so a drag to rotate never exits the gizmo', function () {
          orbitWithButtons();
          expect(mgr.usePointerToAttachGizmos).to.be.false;
          toggleGizmo('position');
          expect(mgr.usePointerToAttachGizmos).to.be.false;
          toggleGizmo('position'); // transform off
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          expect(mgr.usePointerToAttachGizmos).to.be.false;
        });

        it('exiting orbit keeps the retargeted transform selection', function () {
          orbitWithButtons('orbitKeepA');
          toggleGizmo('position');
          const second = makeBox('orbitKeepB');
          mgr.attachToMesh(second);
          toggleGizmo('eye'); // orbit off
          expect(flock.scene.activeCamera).to.equal(freeCamera);
          expect(mgr.attachedMesh).to.equal(second);
          expect(mgr.positionGizmoEnabled).to.be.true;
        });
      });

      describe('camera button while orbiting', function () {
        let cameraButton;

        beforeEach(function () {
          cameraButton = document.createElement('button');
          cameraButton.id = 'cameraButton';
          cameraButton.className = 'gizmo-button';
          document.body.appendChild(cameraButton);
        });

        afterEach(function () {
          cameraButton.remove();
        });

        it('exits orbit and returns to the previous camera, not fly mode', function () {
          orbitBox();
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
          toggleGizmo('camera');
          expect(flock.scene.activeCamera).to.equal(freeCamera);
          expect(flock.scene.activeCamera.metadata?.orbitView).to.not.equal(true);
          expect(cameraButton.classList.contains('active')).to.be.false;
        });

        it('returns to a follow camera if that was active before orbiting', function () {
          const player = makeBox('cameraButtonFollowPlayer');
          const followCamera = new BABYLON.FreeCamera(
            'cameraButtonFollowCamera',
            new BABYLON.Vector3(0, 5, -10),
            flock.scene
          );
          followCamera.metadata = { following: player };
          flock.scene.activeCamera = followCamera;

          orbitBox('cameraButtonFollowBox');
          expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;

          toggleGizmo('camera');
          expect(flock.scene.activeCamera).to.equal(followCamera);
          expect(cameraButton.classList.contains('active')).to.be.false;

          followCamera.dispose();
        });
      });

      it('focusOnMesh (J) during orbit exits orbit instead of mutating the orbit camera', function () {
        const box = orbitBox('focusDuringOrbitBox');
        expect(flock.scene.activeCamera.metadata?.orbitView).to.be.true;
        mgr.attachToMesh(box);
        focusOnMesh();
        expect(flock.scene.activeCamera.metadata?.orbitView).to.not.equal(true);
        expect(flock.scene.activeCamera).to.equal(freeCamera);
        expect(window.orbitMesh).to.be.null;
      });
    });

    // ─── enableGizmos ────────────────────────────────────────────────────────

    describe('enableGizmos', function () {
      const REQUIRED_IDS = [
        'positionButton',
        'rotationButton',
        'scaleButton',
        'selectButton',
        'duplicateButton',
        'deleteButton',
        'cameraButton',
        'eyeButton',
        'showShapesButton',
        'scrollShapesLeftButton',
        'scrollShapesRightButton',
        'scrollModelsLeftButton',
        'scrollModelsRightButton',
        'scrollObjectsLeftButton',
        'scrollObjectsRightButton',
        'scrollCharactersLeftButton',
        'scrollCharactersRightButton',
      ];

      let created;

      beforeEach(function () {
        created = [];
      });

      afterEach(function () {
        created.forEach((el) => el.remove());
        created = [];
      });

      function addButton(id, { disabled = true } = {}) {
        const btn = document.createElement('button');
        btn.id = id;
        if (disabled) btn.setAttribute('disabled', '');
        document.body.appendChild(btn);
        created.push(btn);
        return btn;
      }

      it('does nothing when a required button is missing from the DOM', function () {
        REQUIRED_IDS.slice(1).forEach((id) => addButton(id));
        expect(() => enableGizmos()).to.not.throw();
        expect(document.getElementById(REQUIRED_IDS[1]).hasAttribute('disabled')).to.be.true;
      });

      it('removes the disabled attribute from every button once all required ones exist', function () {
        REQUIRED_IDS.forEach((id) => addButton(id));
        enableGizmos();
        REQUIRED_IDS.forEach((id) => {
          expect(document.getElementById(id).hasAttribute('disabled'), id).to.be.false;
        });
      });

      it('wires the position button click through to toggleGizmo', function () {
        REQUIRED_IDS.forEach((id) => addButton(id));
        enableGizmos();
        document.getElementById('positionButton').click();
        expect(document.getElementById('positionButton').classList.contains('active')).to.be.true;
        expect(mgr.positionGizmoEnabled).to.be.true;
      });

      it('wires the "show shapes" button to exitGizmoState + window.showShapes', function () {
        REQUIRED_IDS.forEach((id) => addButton(id));
        mgr.positionGizmoEnabled = true;
        let called = false;
        const saved = window.showShapes;
        window.showShapes = () => (called = true);
        try {
          enableGizmos();
          document.getElementById('showShapesButton').click();
          expect(called).to.be.true;
          expect(mgr.positionGizmoEnabled).to.be.false;
        } finally {
          window.showShapes = saved;
        }
      });

      it('wires the scroll buttons to window.scrollShapes/scrollModels/scrollObjects/scrollCharacters', function () {
        REQUIRED_IDS.forEach((id) => addButton(id));
        const calls = [];
        const saved = {
          scrollShapes: window.scrollShapes,
          scrollModels: window.scrollModels,
          scrollObjects: window.scrollObjects,
          scrollCharacters: window.scrollCharacters,
        };
        window.scrollShapes = (dir) => calls.push(['shapes', dir]);
        window.scrollModels = (dir) => calls.push(['models', dir]);
        window.scrollObjects = (dir) => calls.push(['objects', dir]);
        window.scrollCharacters = (dir) => calls.push(['characters', dir]);
        try {
          enableGizmos();
          document.getElementById('scrollShapesLeftButton').click();
          document.getElementById('scrollShapesRightButton').click();
          document.getElementById('scrollModelsLeftButton').click();
          document.getElementById('scrollObjectsRightButton').click();
          document.getElementById('scrollCharactersLeftButton').click();
          expect(calls).to.deep.equal([
            ['shapes', -1],
            ['shapes', 1],
            ['models', -1],
            ['objects', 1],
            ['characters', -1],
          ]);
        } finally {
          Object.assign(window, saved);
        }
      });
    });

    // ─── disposeGizmoManager ─────────────────────────────────────────────────

    describe('disposeGizmoManager', function () {
      it('clears the module-level gizmoManager reference', function () {
        disposeGizmoManager();
        expect(gizmoManager).to.be.null;
      });
    });

    // ─── rotate/resize replay order ──────────────────────────────────────────

    describe('rotate/resize replay order', function () {
      // flock.resize() anchors from the mesh's *current* world-space box
      // while rotateTo preserves position, so each op is state-dependent:
      // Play must replay them in the order the gizmos were dragged. A fixed
      // canonical order reproduces one drag sequence and visibly shifts a
      // tilted model on the other. These tests run both drag orders through
      // the real flock API and compare against the live gizmo transforms.
      const DIMS = { width: 1, height: 3, depth: 1 };
      const BASE_Y = DIMS.height / 2; // ground-aligned: base sits at y=0
      const TILT = { x: 30, y: 0, z: 0 };
      const SCALE = { x: 2, y: 1.5, z: 2 };
      const SIZE = {
        width: DIMS.width * SCALE.x,
        height: DIMS.height * SCALE.y,
        depth: DIMS.depth * SCALE.z,
      };
      let seq = 0;

      function freshBox() {
        seq += 1;
        return flock.createBox(`gizmoOrderBox${seq}`, {
          color: '#FFFFFF',
          ...DIMS,
          position: [0, BASE_Y, 0],
        });
      }

      // rotation gizmo: orientation only, position untouched.
      function liveTilt(mesh) {
        mesh.rotationQuaternion = flock.eulerDegreesToQuat(TILT.x, TILT.y, TILT.z);
        mesh.computeWorldMatrix(true);
      }

      // scale gizmo drag: local scaling, Y re-anchored to the current
      // (possibly rotated) base, X/Z untouched.
      function liveScale(mesh) {
        const bottomBefore = flock.getEffectiveWorldBounds(mesh).min.y;
        mesh.scaling.set(SCALE.x, SCALE.y, SCALE.z);
        const bottomAfter = flock.getEffectiveWorldBounds(mesh).min.y;
        mesh.position.y += bottomBefore - bottomAfter;
        mesh.computeWorldMatrix(true);
      }

      async function replay(order) {
        const id = freshBox();
        try {
          if (order === 'tilt-first') {
            await flock.rotateTo(id, { ...TILT });
            await flock.resize(id, { ...SIZE });
          } else {
            await flock.resize(id, { ...SIZE });
            await flock.rotateTo(id, { ...TILT });
          }
          return flock.scene.getMeshByID(id).position.clone();
        } finally {
          flock.dispose(id);
        }
      }

      it('replaying tilt-then-scale matches the live gizmos', async function () {
        const id = freshBox();
        let live;
        try {
          const mesh = flock.scene.getMeshByID(id);
          liveTilt(mesh);
          liveScale(mesh);
          live = mesh.position.clone();
        } finally {
          flock.dispose(id);
        }
        const replayed = await replay('tilt-first');
        expect(replayed.subtract(live).length()).to.be.lessThan(0.001);
      });

      it('replaying scale-then-tilt matches the live gizmos', async function () {
        const id = freshBox();
        let live;
        try {
          const mesh = flock.scene.getMeshByID(id);
          liveScale(mesh);
          liveTilt(mesh);
          live = mesh.position.clone();
        } finally {
          flock.dispose(id);
        }
        const replayed = await replay('scale-first');
        expect(replayed.subtract(live).length()).to.be.lessThan(0.001);
      });
    });

    // ─── rotate/resize block ordering ───────────────────────────────────────

    describe('add block rotate and resize rows', function () {
      function makeModelFixture(ws, varName) {
        // Stand-in for an imported model (e.g. a tree): the block type, not
        // the mesh type, decides the resize code path (see
        // findOrCreateResizeBlock / scaleMemberSizeInputs).
        const mesh = makeBox('gizmoOrderTree');
        const modelBlock = ws.newBlock('load_model');
        const vm = ws.getVariableMap();
        let v = vm.getVariable(varName);
        if (!v) v = vm.createVariable(varName);
        modelBlock.getField('ID_VAR').setValue(typeof v.getId === 'function' ? v.getId() : v.id);
        mesh.metadata = mesh.metadata || {};
        mesh.metadata.blockKey = modelBlock.id;
        meshMap[modelBlock.id] = modelBlock;
        return { mesh, modelBlock };
      }

      function expectRows(ws, varName, first, second) {
        withHeadlessBlocks(() => {
          const { mesh, modelBlock } = makeModelFixture(ws, varName);
          try {
            first(mesh);
            second(mesh);
            expect(modelBlock.getInputTargetBlock('DO')).to.be.null;
            expect(modelBlock.rotateShown_).to.be.true;
            expect(modelBlock.resizeShown_).to.be.true;
          } finally {
            delete meshMap[modelBlock.id];
            if (!modelBlock.disposed) modelBlock.dispose(true);
          }
        });
      }

      it('writes rotate then resize into the rows, not DO', function () {
        const ws = Blockly.getMainWorkspace();
        expectRows(ws, 'gizmoOrderTreeVarA', updateRotationBlock, updateScaleBlock);
      });

      it('writes resize then rotate into the rows, not DO', function () {
        const ws = Blockly.getMainWorkspace();
        expectRows(ws, 'gizmoOrderTreeVarB', updateScaleBlock, updateRotationBlock);
      });

      it('keeps a plane off its surface when rotated', function () {
        withHeadlessBlocks(() => {
          const ws = Blockly.getMainWorkspace();
          const number = (n) => ({ shadow: { type: 'math_number', fields: { NUM: n } } });
          const planeBlock = Blockly.serialization.blocks.append(
            { type: 'create_plane', inputs: { X: number(0), Y: number(0.5), Z: number(-0.52) } },
            ws
          );
          const id = flock.createPlane(`gizmoRotatedPlane__${planeBlock.id}`, {
            width: 1,
            height: 1,
            position: [0, 0.5, -0.52],
          });
          const plane = flock.scene.getMeshByName(id);
          meshMap[planeBlock.id] = planeBlock;
          try {
            plane.rotationQuaternion = flock.eulerDegreesToQuat(0, 0, 45);
            plane.computeWorldMatrix(true);
            updateRotationBlock(plane);

            expect(getNumberInput(planeBlock, 'ROTATE_Z')).to.be.closeTo(45, 0.05);
            expect(getNumberInput(planeBlock, 'Z')).to.equal(-0.52);
          } finally {
            delete meshMap[planeBlock.id];
            flock.dispose(id);
            if (!planeBlock.disposed) planeBlock.dispose(true);
          }
        });
      });

      it('turns a collection from its block and leaves the template’s block alone', async function () {
        const ws = Blockly.getMainWorkspace();
        const number = (n) => ({ shadow: { type: 'math_number', fields: { NUM: n } } });
        let startBlock;
        let boxBlock;
        let copiesBlock;
        Blockly.Events.disable();
        try {
          withHeadlessBlocks(() => {
            const copies = { type: 'create_copies', inputs: { COUNT: number(3) } };
            const box = {
              type: 'create_box',
              inputs: { X: number(0), Y: number(0), Z: number(0) },
              next: { block: copies },
            };
            startBlock = Blockly.serialization.blocks.append(
              { type: 'start', inputs: { DO: { block: box } } },
              ws
            );
            boxBlock = startBlock.getInputTargetBlock('DO');
            copiesBlock = boxBlock.getNextBlock();
          });
        } finally {
          Blockly.Events.enable();
        }
        const boxId = flock.createBox(`gizmoTurnBlockBox__${boxBlock.id}`, { position: [0, 0, 0] });
        const template = flock.scene.getMeshByName(boxId);
        template.metadata.blockKey = boxBlock.id;
        meshMap[boxBlock.id] = boxBlock;
        meshMap[copiesBlock.id] = copiesBlock;
        const id = flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'gizmoTurnBlockCopies',
          count: 3,
          blockKey: copiesBlock.id,
        });
        const settle = () => new Promise((resolve) => setTimeout(resolve, 400));
        const start = Date.now();
        while (!flock._collectionExists(id) && Date.now() - start < 3000) await settle();
        const read = (block, name) => getNumberInput(block, name);
        const dispatch = (event) => dispatchBlockEvent(ws, event);
        ws.addChangeListener(dispatch);
        const bottomOf = (mesh) => flock.getEffectiveWorldBounds(mesh).min.y;
        const bottomBefore = bottomOf(template);
        const stubSelect = !Blockly.Block.prototype.select;
        if (stubSelect) Blockly.Block.prototype.select = function () {};
        const hiddenCode = document.getElementById('codePanel')
          ? null
          : Object.assign(document.createElement('div'), { id: 'codePanel' });
        if (hiddenCode) {
          hiddenCode.style.display = 'none';
          document.body.appendChild(hiddenCode);
        }
        try {
          withHeadlessBlocks(() => {
            mgr.attachToMesh(null);
            toggleGizmo('rotation');
            mgr.attachToMesh(template);
            const turner = mgr.attachedMesh;
            const rg = mgr.gizmos.rotationGizmo;
            rg.onDragStartObservable.notifyObservers({});
            turner.rotationQuaternion = flock.eulerDegreesToQuat(0, 90, 0);
            rg.onDragObservable.notifyObservers({});
            rg.onDragEndObservable.notifyObservers({});
          });
          await settle();
          expect(copiesBlock.rotateShown_).to.be.true;
          expect(read(copiesBlock, 'ROTATE_Y')).to.be.closeTo(90, 0.05);
          expect(boxBlock.rotateShown_).to.not.be.true;
          expect(read(boxBlock, 'X')).to.equal(0);
          expect(read(boxBlock, 'Z')).to.equal(0);
          const at = template.getAbsolutePosition();
          expect(at.x).to.be.closeTo(1.2, 1e-3);
          expect(at.z).to.be.closeTo(1.2, 1e-3);
          expect(bottomOf(template)).to.be.closeTo(bottomBefore, 0.01);

          withHeadlessBlocks(() => boxBlock.getInputTargetBlock('X').setFieldValue(2, 'NUM'));
          await settle();
          expect(read(boxBlock, 'X')).to.equal(2);
          expect(boxBlock.rotateShown_).to.not.be.true;
          expect(template.getAbsolutePosition().x).to.be.closeTo(3.2, 1e-3);
          expect(template.getAbsolutePosition().z).to.be.closeTo(1.2, 1e-3);

          withHeadlessBlocks(() => copiesBlock.getInputTargetBlock('ROTATE_Y').setFieldValue(0, 'NUM'));
          await settle();
          expect(boxBlock.rotateShown_).to.not.be.true;
          expect(template.getAbsolutePosition().x).to.be.closeTo(2, 1e-3);
          expect(template.getAbsolutePosition().z).to.be.closeTo(0, 1e-3);
          expect(bottomOf(template)).to.be.closeTo(bottomBefore, 0.01);
        } finally {
          ws.removeChangeListener(dispatch);
          mgr.attachToMesh(null);
          if (stubSelect) delete Blockly.Block.prototype.select;
          hiddenCode?.remove();
          flock.dispose(id);
          delete meshMap[boxBlock.id];
          delete meshMap[copiesBlock.id];
          if (!startBlock.disposed) startBlock.dispose(false);
        }
      });

      it('writes the anchor of a tilted mesh into its position', function () {
        withHeadlessBlocks(() => {
          const ws = Blockly.getMainWorkspace();
          const { mesh, modelBlock } = makeModelFixture(ws, 'gizmoAnchorTreeVar');
          try {
            for (const name of ['X', 'Y', 'Z']) {
              modelBlock.getInput(name).connection.setShadowState({ type: 'math_number' });
            }
            mesh.rotationQuaternion = flock.eulerDegreesToQuat(0, 0, 45);
            mesh.computeWorldMatrix(true);
            updateRotationBlock(mesh);

            const anchor = flock._getAnchor(mesh);
            const read = (name) => getNumberInput(modelBlock, name);
            expect(read('ROTATE_Z')).to.be.closeTo(45, 0.05);
            expect(read('X')).to.be.closeTo(anchor.x, 0.05);
            expect(read('Y')).to.be.closeTo(anchor.y, 0.05);
            expect(read('Z')).to.be.closeTo(anchor.z, 0.05);
          } finally {
            delete meshMap[modelBlock.id];
            if (!modelBlock.disposed) modelBlock.dispose(true);
          }
        });
      });
    });

    describe('clone blocks', function () {
      let seq = 0;
      let fixture;
      let codePanel;
      let addedCodePanel = false;
      let codePanelDisplay;

      // highlightBlockById only selects/scrolls while the code view is
      // visible, which a headless workspace cannot do.
      before(function () {
        codePanel = document.getElementById('codePanel');
        if (!codePanel) {
          codePanel = document.createElement('div');
          codePanel.id = 'codePanel';
          document.body.appendChild(codePanel);
          addedCodePanel = true;
        }
        codePanelDisplay = codePanel.style.display;
        codePanel.style.display = 'none';
      });

      after(function () {
        if (addedCodePanel) codePanel.remove();
        else codePanel.style.display = codePanelDisplay;
      });

      async function makeCloneFixture({ group = false, sourceBlock = false, mode } = {}) {
        seq += 1;
        const ws = Blockly.getMainWorkspace();
        const cloneBlock = ws.newBlock('clone_mesh');
        const cloneVar = ws.getVariableMap().createVariable(`gizmoCloneVar${seq}`);
        cloneBlock.getField('CLONE_VAR').setValue(cloneVar.getId());
        meshMap[cloneBlock.id] = cloneBlock;

        const ids = [];
        const blocks = [cloneBlock];
        let sourceId;
        if (group) {
          sourceId = flock.createGroup(`gizmoCloneGroup${seq}`);
          ids.push(sourceId);
          [
            ['#ff0000', 0],
            ['#0000ff', 2],
          ].forEach(([color, x], i) => {
            const memberId = flock.createBox(`gizmoCloneMember${seq}_${i}`, {
              color,
              position: [x, 0, 0],
            });
            ids.push(memberId);
            flock.setParent(sourceId, memberId);
          });
        } else if (sourceBlock) {
          const boxBlock = ws.newBlock('create_box');
          blocks.push(boxBlock);
          const boxVar = ws.getVariableMap().createVariable(`gizmoCloneSrcVar${seq}`);
          boxBlock.getField('ID_VAR').setValue(boxVar.getId());
          cloneBlock.getField('SOURCE_MESH').setValue(boxVar.getId());
          sourceId = flock.createBox(`gizmoCloneSrc${seq}__${boxBlock.id}`, { color: '#ff0000' });
          ids.push(sourceId);
        } else {
          sourceId = flock.createBox(`gizmoCloneSrc${seq}`, { color: '#ff0000' });
          ids.push(sourceId);
        }

        const cloneId = flock.cloneMesh({
          sourceMeshName: sourceId,
          cloneId: `gizmoClone${seq}`,
          blockKey: cloneBlock.id,
          mode,
        });
        ids.push(cloneId);
        const clone = await flock.whenModelReady(cloneId);
        fixture = { cloneBlock, cloneVarId: cloneVar.getId(), clone, sourceId, ids, blocks };
        return fixture;
      }

      function doBlocks(block) {
        const blocks = [];
        for (let cur = block.getInputTargetBlock('DO'); cur; cur = cur.getNextBlock()) {
          blocks.push(cur);
        }
        return blocks;
      }

      afterEach(function () {
        if (!fixture) return;
        fixture.ids.forEach((id) => flock.dispose(id));
        delete meshMap[fixture.cloneBlock.id];
        fixture.blocks.forEach((block) => block.disposed || block.dispose(true));
        fixture = null;
      });

      it('writes a clone rotation into its rotation row, adding no move when it stays put', async function () {
        const { cloneBlock, clone } = await makeCloneFixture({ sourceBlock: true });
        clone.rotationQuaternion = flock.eulerDegreesToQuat(0, 45, 0);
        withHeadlessBlocks(() => updateRotationBlock(clone));

        expect(cloneBlock.rotateShown_).to.be.true;
        expect(getNumberInput(cloneBlock, 'ROTATE_Y')).to.be.closeTo(45, 0.1);
        expect(doBlocks(cloneBlock)).to.be.empty;
      });

      it('writes a clone move into its position row', async function () {
        const { cloneBlock, clone } = await makeCloneFixture();
        clone.rotationQuaternion = flock.eulerDegreesToQuat(0, 30, 0);
        withHeadlessBlocks(() => updateRotationBlock(clone));

        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        const dragEnd = () =>
          withHeadlessBlocks(() => mgr.gizmos.positionGizmo.onDragEndObservable.notifyObservers({}));
        clone.position.x = 4;
        dragEnd();
        clone.position.x = 5;
        dragEnd();

        expect(cloneBlock.positionShown_).to.be.true;
        expect(getNumberInput(cloneBlock, 'POSITION_X')).to.equal(5);
        expect(doBlocks(cloneBlock)).to.be.empty;
      });

      it('writes only the moved axis of a clone into its position row', async function () {
        const { cloneBlock, clone } = await makeCloneFixture({ sourceBlock: true });
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        clone.position.x = 4;
        withHeadlessBlocks(() => mgr.gizmos.positionGizmo.onDragEndObservable.notifyObservers({}));

        expect(getNumberInput(cloneBlock, 'POSITION_X')).to.equal(4);
        expect(cloneBlock.getInputTargetBlock('POSITION_Y').getFieldValue('NUM')).to.equal('');
        expect(cloneBlock.getInputTargetBlock('POSITION_Z').getFieldValue('NUM')).to.equal('');
      });

      it("writes a clone move into the clone's existing move_to_xyz", async function () {
        const { cloneBlock, cloneVarId, clone } = await makeCloneFixture();
        withHeadlessBlocks(() => ensureOwnMove(cloneBlock));
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        clone.position.x = 5;
        withHeadlessBlocks(() => mgr.gizmos.positionGizmo.onDragEndObservable.notifyObservers({}));

        const blocks = doBlocks(cloneBlock);
        expect(blocks.map((b) => b.type)).to.deep.equal(['move_to_xyz']);
        expect(blocks[0].getFieldValue('MODEL')).to.equal(cloneVarId);
        expect(Number(blocks[0].getInputTargetBlock('X').getFieldValue('NUM'))).to.equal(5);
        expect(cloneBlock.positionShown_).to.not.be.true;
      });

      it('keeps the position row when rotation and size are added later', async function () {
        const { cloneBlock, clone } = await makeCloneFixture();
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        clone.position.x = 4;
        withHeadlessBlocks(() => mgr.gizmos.positionGizmo.onDragEndObservable.notifyObservers({}));

        clone.rotationQuaternion = flock.eulerDegreesToQuat(0, 30, 0);
        withHeadlessBlocks(() => updateRotationBlock(clone));
        clone.scaling.set(2, 1, 1);
        withHeadlessBlocks(() => updateScaleBlock(clone));

        expect(cloneBlock.positionShown_).to.be.true;
        expect(getNumberInput(cloneBlock, 'POSITION_X')).to.be.closeTo(4, 0.1);
        expect(cloneBlock.rotateShown_).to.be.true;
        expect(cloneBlock.resizeShown_).to.be.true;
        expect(doBlocks(cloneBlock)).to.be.empty;
      });

      it('writes the anchor of a tilted clone into its position row', async function () {
        const { cloneBlock, clone } = await makeCloneFixture();
        clone.rotationQuaternion = flock.eulerDegreesToQuat(0, 0, 45);
        withHeadlessBlocks(() => updateRotationBlock(clone));
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        clone.position.y = 3;
        withHeadlessBlocks(() => mgr.gizmos.positionGizmo.onDragEndObservable.notifyObservers({}));

        clone.computeWorldMatrix(true);
        clone.refreshBoundingInfo();
        expect(getNumberInput(cloneBlock, 'POSITION_Y')).to.be.closeTo(
          clone.getBoundingInfo().boundingBox.minimumWorld.y,
          0.05
        );
      });

      async function editField(ownerBlock, targetBlock, fieldName, value) {
        targetBlock.setFieldValue(value, fieldName);
        blockHandlerRegistry.get(ownerBlock.id)({
          type: Blockly.Events.BLOCK_CHANGE,
          element: 'field',
          name: fieldName,
          blockId: targetBlock.id,
          workspaceId: ownerBlock.workspace.id,
          recordUndo: true,
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
      }

      it('moves the clone when its position row is edited', async function () {
        const { cloneBlock, clone } = await makeCloneFixture();
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        clone.position.x = 4;
        withHeadlessBlocks(() => mgr.gizmos.positionGizmo.onDragEndObservable.notifyObservers({}));

        await editField(cloneBlock, cloneBlock.getInputTargetBlock('POSITION_X'), 'NUM', 7);
        expect(clone.position.x).to.be.closeTo(7, 0.01);
      });

      function dragWith(gizmo, change) {
        withHeadlessBlocks(() => {
          gizmo.onDragStartObservable.notifyObservers({});
          change();
          gizmo.onDragObservable.notifyObservers({});
          gizmo.onDragEndObservable.notifyObservers({});
        });
        flock.scene.render();
      }

      it('moves the original, not the linked clone, when a linked clone is dragged', async function () {
        const { cloneBlock, clone, sourceId } = await makeCloneFixture({ mode: 'linked' });
        const source = flock.scene.getMeshByName(sourceId);
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        dragWith(mgr.gizmos.positionGizmo, () => (clone.position.x += 3));

        expect(source.position.x).to.be.closeTo(3, 0.01);
        expect(clone.position.x).to.be.closeTo(3, 0.01);
        expect(doBlocks(cloneBlock)).to.be.empty;
        await flock.moveByVector(sourceId, { y: 1 });
        flock.scene.render();
        expect(clone.position.y).to.be.closeTo(source.position.y, 0.01);
      });

      it('moves a linked clone itself once it has its own position', async function () {
        const { cloneBlock, clone, sourceId } = await makeCloneFixture({ mode: 'linked' });
        const source = flock.scene.getMeshByName(sourceId);
        await flock.moveByVector(clone.name, { x: 2 });
        flock.scene.render();
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('position'));
        dragWith(mgr.gizmos.positionGizmo, () => (clone.position.x += 3));

        expect(source.position.x).to.be.closeTo(0, 0.01);
        expect(clone.position.x).to.be.closeTo(5, 0.01);
        expect(cloneBlock.positionShown_).to.be.true;
        expect(getNumberInput(cloneBlock, 'POSITION_X')).to.be.closeTo(5, 0.1);
        expect(doBlocks(cloneBlock)).to.be.empty;
      });

      it('resizes the original when a linked clone is scaled', async function () {
        const { cloneBlock, clone, sourceId } = await makeCloneFixture({ mode: 'linked' });
        const source = flock.scene.getMeshByName(sourceId);
        await flock.moveByVector(clone.name, { x: 4 });
        flock.scene.render();
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('scale'));
        dragWith(mgr.gizmos.scaleGizmo, () => clone.scaling.set(2, 1, 1));

        expect(source.scaling.x).to.be.closeTo(2, 0.01);
        expect(clone.scaling.x).to.be.closeTo(2, 0.01);
        expect(clone.position.x).to.be.closeTo(4, 0.01);
        expect(cloneBlock.resizeShown_).to.not.be.true;
      });

      it('rotates the original when a linked clone is rotated', async function () {
        const { cloneBlock, clone, sourceId } = await makeCloneFixture({ mode: 'linked' });
        const source = flock.scene.getMeshByName(sourceId);
        await flock.moveByVector(clone.name, { x: 4 });
        flock.scene.render();
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('rotation'));
        dragWith(mgr.gizmos.rotationGizmo, () => {
          clone.rotationQuaternion = flock.eulerDegreesToQuat(0, 45, 0);
        });

        const turned = flock.eulerDegreesToQuat(0, 45, 0);
        expect(Math.abs(BABYLON.Quaternion.Dot(source.rotationQuaternion, turned))).to.be.closeTo(1, 1e-4);
        expect(Math.abs(BABYLON.Quaternion.Dot(clone.rotationQuaternion, turned))).to.be.closeTo(1, 1e-4);
        expect(cloneBlock.rotateShown_).to.not.be.true;
      });

      it('recolours the original when a linked clone is painted', async function () {
        const { cloneBlock, clone, sourceId } = await makeCloneFixture({ mode: 'linked', sourceBlock: true });
        const part = flock._linkedPart(clone, 'colour');
        expect(part.name).to.equal(sourceId);
        withHeadlessBlocks(() => updateBlockColorAndHighlight(part, '#00ff00'));
        expect(doBlocks(cloneBlock)).to.be.empty;
      });

      it('recolours the clone when its change_color list is edited', async function () {
        const { cloneBlock, clone } = await makeCloneFixture();
        withHeadlessBlocks(() => updateBlockColorAndHighlight(clone, '#00ff00'));

        const [change] = doBlocks(cloneBlock);
        const entry = change.getInputTargetBlock('COLOR').getInputTargetBlock('ADD0');
        await editField(change, entry, 'COLOR', '#123456');
        expect(clone.material.diffuseColor.toHexString().toLowerCase()).to.equal('#123456');
      });

      it('applies a move_to_xyz dropped into the clone DO with the stack above it', async function () {
        const { cloneBlock, cloneVarId, clone } = await makeCloneFixture();
        const ws = Blockly.getMainWorkspace();
        const number = (n) => ({ shadow: { type: 'math_number', fields: { NUM: n } } });
        const head = Blockly.serialization.blocks.append(
          {
            type: 'rotate_to',
            fields: { MODEL: { id: cloneVarId } },
            inputs: { X: number(0), Y: number(0), Z: number(0) },
            next: {
              block: {
                type: 'move_to_xyz',
                fields: { MODEL: { id: cloneVarId } },
                inputs: { X: number(6), Y: number(0), Z: number(0) },
              },
            },
          },
          ws
        );
        withHeadlessBlocks(() => {
          if (!cloneBlock.getInput('DO')) cloneBlock.toggleDoBlock();
        });
        cloneBlock.getInput('DO').connection.connect(head.previousConnection);
        const move = head.getNextBlock();

        blockHandlerRegistry.get(move.id)({
          type: Blockly.Events.BLOCK_MOVE,
          blockId: head.id,
          newParentId: cloneBlock.id,
          workspaceId: ws.id,
          recordUndo: true,
        });
        await new Promise((resolve) => setTimeout(resolve, 50));
        expect(clone.position.x).to.be.closeTo(6, 0.01);
      });

      it('turns off every scale handle and keyboard scaling for a cloned group', async function () {
        const { clone } = await makeCloneFixture({ group: true });
        mgr.attachToMesh(clone);
        withHeadlessBlocks(() => toggleGizmo('scale'));

        const sg = mgr.gizmos.scaleGizmo;
        for (const g of [sg.xGizmo, sg.yGizmo, sg.zGizmo, sg.uniformScaleGizmo]) {
          expect(g.isEnabled).to.be.false;
        }
      });

      it('writes a primitive clone resize into its size row', async function () {
        const { cloneBlock, clone } = await makeCloneFixture();
        clone.scaling.set(2, 1, 1);
        withHeadlessBlocks(() => updateScaleBlock(clone));

        expect(cloneBlock.resizeShown_).to.be.true;
        expect(getNumberInput(cloneBlock, 'SIZE_X')).to.be.closeTo(2, 0.1);
        expect(doBlocks(cloneBlock)).to.be.empty;
      });

      it('keeps each loop copy on its own computed axis when the clone is resized', async function () {
        const { cloneBlock, cloneVarId, clone, sourceId, ids } = await makeCloneFixture();
        const second = await flock.whenModelReady(
          flock.cloneMesh({ sourceMeshName: sourceId, cloneId: `${clone.name}_b`, blockKey: cloneBlock.id })
        );
        ids.push(second.name);
        const ws = Blockly.getMainWorkspace();
        const number = (n) => ({ shadow: { type: 'math_number', fields: { NUM: n } } });
        const move = Blockly.serialization.blocks.append(
          {
            type: 'move_to_xyz',
            fields: { MODEL: { id: cloneVarId } },
            inputs: {
              X: { block: { type: 'math_random_int', inputs: { FROM: number(-5), TO: number(5) } } },
              Y: number(0),
              Z: number(3),
            },
          },
          ws
        );
        withHeadlessBlocks(() => {
          if (!cloneBlock.getInput('DO')) cloneBlock.toggleDoBlock();
        });
        cloneBlock.getInput('DO').connection.connect(move.previousConnection);
        flock.positionAt(clone.name, { x: -4, y: 0, z: 0, useY: true });
        flock.positionAt(second.name, { x: 4, y: 0, z: 0, useY: true });

        withHeadlessBlocks(() => cloneBlock.setResizeShown(true, { x: 2, y: 1, z: 1 }));
        applyInitialTransformRows(cloneBlock, [clone, second]);

        const anchors = [clone, second].map((m) => flock._getAnchor(m));
        expect(anchors.map((a) => Math.round(a.x))).to.deep.equal([-4, 4]);
        expect(anchors.map((a) => a.z)).to.satisfy((zs) => zs.every((z) => Math.abs(z - 3) < 0.01));
      });

      it('writes no resize for a cloned group', async function () {
        const { cloneBlock, clone } = await makeCloneFixture({ group: true });
        withHeadlessBlocks(() => updateScaleBlock(clone));
        expect(doBlocks(cloneBlock)).to.be.empty;
      });

      it('gives a single-colour clone a one-colour list and keeps entries the user adds', async function () {
        const { cloneBlock, clone } = await makeCloneFixture();
        const listColours = () => {
          const list = doBlocks(cloneBlock)[0].getInputTargetBlock('COLOR');
          return list.inputList
            .filter((inp) => inp.name.startsWith('ADD'))
            .map((inp) => inp.connection.targetBlock().getFieldValue('COLOR').toLowerCase());
        };

        withHeadlessBlocks(() => updateBlockColorAndHighlight(clone, '#00ff00'));
        expect(listColours()).to.deep.equal(['#00ff00']);

        const list = doBlocks(cloneBlock)[0].getInputTargetBlock('COLOR');
        list.loadExtraState({ itemCount: 2 });
        const extra = Blockly.serialization.blocks.append(
          { type: 'colour', fields: { COLOR: '#123456' } },
          Blockly.getMainWorkspace()
        );
        list.getInput('ADD1').connection.connect(extra.outputConnection);

        withHeadlessBlocks(() => updateBlockColorAndHighlight(clone, '#0000ff'));
        expect(listColours()).to.deep.equal(['#0000ff', '#123456']);
        expect(clone.material.diffuseColor.toHexString().toLowerCase()).to.equal('#0000ff');
      });

      it('gives a clone of a multi-mesh single-colour object a one-colour list', async function () {
        const { cloneBlock, clone, sourceId } = await makeCloneFixture({ group: true });
        const sourceKey = flock.scene.getMeshByName(sourceId).metadata.blockKey;
        meshMap[sourceKey] = { type: 'load_object' };
        try {
          const picked = flock.getColorSlots(clone)[1].mesh;
          withHeadlessBlocks(() => updateBlockColorAndHighlight(picked, '#00ff00'));

          const list = doBlocks(cloneBlock)[0].getInputTargetBlock('COLOR');
          expect(list.inputList.filter((inp) => inp.name.startsWith('ADD'))).to.have.length(1);
          flock
            .getColorSlots(clone)
            .forEach(({ mesh }) =>
              expect(mesh.material.diffuseColor.toHexString().toLowerCase()).to.equal('#00ff00')
            );
        } finally {
          delete meshMap[sourceKey];
        }
      });

      it('writes a colour into the clone change_color list at the part slot', async function () {
        const { cloneBlock, cloneVarId, clone, sourceId } = await makeCloneFixture({
          group: true,
        });
        const slots = flock.getColorSlots(clone);
        const picked = slots[1];
        withHeadlessBlocks(() => updateBlockColorAndHighlight(picked.mesh, '#00ff00'));

        const [change] = doBlocks(cloneBlock);
        expect(change.type).to.equal('change_color');
        expect(change.getFieldValue('MODEL_VAR')).to.equal(cloneVarId);
        const list = change.getInputTargetBlock('COLOR');
        const listColours = slots.map((_, i) =>
          list.getInputTargetBlock(`ADD${i}`).getFieldValue('COLOR').toLowerCase()
        );
        expect(listColours[picked.index]).to.equal('#00ff00');
        expect(listColours[slots[0].index]).to.not.equal('#00ff00');

        const hex = (m) => m.material.diffuseColor.toHexString().toLowerCase();
        expect(hex(picked.mesh)).to.equal('#00ff00');
        expect(hex(slots[0].mesh)).to.equal(listColours[slots[0].index]);
        const source = flock.scene.getMeshByName(sourceId);
        source.getChildMeshes(true).forEach((m) => expect(hex(m)).to.not.equal('#00ff00'));
      });
    });

    // ─── reposition after tilt+scale ─────────────────────────────────────────

    describe('reposition after tilt+scale', function () {
      // Tilt, then scale, then move a tree: the move commits the live
      // (already anchor-shifted) position in the unrotated-base convention,
      // so Play must resize (upright box) before it rotates - otherwise the
      // rotated anchor shift applies twice and the tree jumps up.
      // NOTE: createObject names meshes by the pre-__ part of modelId
      // (api/models.js), so every lookup below uses the RETURNED mesh name -
      // reusing the modelId can resolve to another same-model mesh.
      this.timeout(30000);

      async function waitTree(meshName) {
        const t0 = Date.now();
        while (Date.now() - t0 < 25000) {
          const m = flock.scene.getMeshByName(meshName);
          if (m && m.getChildMeshes && m.getChildMeshes(false).length > 0) {
            try {
              m.computeWorldMatrix(true);
              const b = flock.getEffectiveWorldBounds(m);
              if (Number.isFinite(b.min.y) && Number.isFinite(b.max.y)) return m;
            } catch { /* not ready */ }
          }
          await new Promise((r) => setTimeout(r, 150));
        }
        throw new Error('timeout waiting for ' + meshName);
      }

      it('replays without jumping up', async function () {
        const r1 = (v) => Math.round(v * 10) / 10;
        // live gizmo sequence on a real tree: tilt, scale, sidestep.
        const liveName = flock.createObject({
          modelName: 'tree.glb',
          modelId: 'tree.glb__reproLive',
          color: ['#cd853f', '#66cdaa'],
          position: { x: 0, y: 0, z: 0 },
        });
        const live = await waitTree(liveName);
        try {
          live.rotationQuaternion = flock.eulerDegreesToQuat(30, 0, 0);
          live.computeWorldMatrix(true);
          const b0 = flock.getEffectiveWorldBounds(live).min.y;
          live.scaling.set(2, 2, 2);
          live.computeWorldMatrix(true);
          const b1 = flock.getEffectiveWorldBounds(live).min.y;
          live.position.y += b0 - b1;
          live.position.x += 3;
          live.computeWorldMatrix(true);
          const livePos = live.position.clone();

          // what the position gizmo commits.
          const commit = flock.getBlockPositionFromMesh(live);
          // sizes as updateScaleBlock writes them (1dp of local size × scale).
          const bb = live.getBoundingInfo().boundingBox;
          const sz = {
            width: r1((bb.maximum.x - bb.minimum.x) * 2),
            height: r1((bb.maximum.y - bb.minimum.y) * 2),
            depth: r1((bb.maximum.z - bb.minimum.z) * 2),
          };

          // Play: creation base-rule apply, then resize before rotate.
          const replayName = flock.createObject({
            modelName: 'tree.glb',
            modelId: 'tree.glb__reproReplay',
            color: ['#cd853f', '#66cdaa'],
            position: { x: 0, y: 0, z: 0 },
          });
          try {
            await waitTree(replayName);
            await flock.positionAt(replayName, {
              x: commit.x,
              y: commit.y,
              z: commit.z,
              useY: true,
            });
            await flock.resize(replayName, { width: sz.width, height: sz.height, depth: sz.depth });
            await flock.rotateTo(replayName, { x: 30, y: 0, z: 0 });
            const replayed = flock.scene.getMeshByName(replayName).position.clone();
            expect(replayed.subtract(livePos).length()).to.be.lessThan(0.1);
          } finally {
            flock.dispose(replayName);
          }
        } finally {
          flock.dispose(liveName);
        }
      });
    });
  });
}

import { expect } from 'chai';
import * as Blockly from 'blockly';
import { javascriptGenerator } from 'blockly/javascript';
import { defineGenerators } from '../generators/generators.js';
import { blockKeyByBlockId, meshBlockIdMap, meshMap } from '../generators/generators.js';
import {
  clonePrefabInstanceForDuplicate,
  deleteMeshFromBlock,
  updateBlockColorAndHighlight,
} from '../ui/blockmesh.js';
import { dispatchBlockEvent, enableBlockHandlers } from '../blocks/blocks.js';
import { setAsideBlockHandlers } from './utils/blockHandlerTestUtils.js';
import { findOwnerWithBlockId } from '../ui/blocklyutil.js';
import { defineMaterialsBlocks } from '../blocks/materials.js';
import { defineColourBlocks } from '../blocks/colour.js';
import { defineShapeBlocks } from '../blocks/shapes.js';
import { localVariableIds } from '../blocks/variableScope.js';
import { definePhysicsBlocks } from '../blocks/physics.js';
import {
  definePrefabBlocks,
  prefabFlyoutItems,
  PREFAB_DEF_TYPE,
  PREFAB_CALL_TYPE,
  MATERIAL_ARG,
} from '../blocks/prefabs.js';
import { getWorkspaceProcedures, procedureDefDefaultFields } from '../main/blocksearch.js';
import { isProjectLoading, setProjectLoading } from '../main/projectLoading.js';
import { compileBlocks } from '../runtime/engine/run.js';

function appendDefinition(workspace, params = [], extra = {}) {
  return Blockly.serialization.blocks.append(
    {
      type: PREFAB_DEF_TYPE,
      fields: { NAME: 'bookcase' },
      ...(params.length && {
        extraState: {
          params: [
            ...params.map((name) => ({ name, argId: name })),
            { name: 'material', argId: MATERIAL_ARG },
          ],
        },
      }),
      ...extra,
    },
    workspace
  );
}

function appendCaller(workspace, params, extra = {}) {
  return Blockly.serialization.blocks.append(
    {
      type: PREFAB_CALL_TYPE,
      extraState: { name: 'bookcase', params: [...params, 'material'] },
      fields: { ID_VAR: { name: 'bookcase1' } },
      ...extra,
    },
    workspace
  );
}

const inputNames = (block) => block.inputList.map((input) => input.name).filter(Boolean);

export function runPrefabTests(flock) {
  describe('Prefab blocks @prefabs', function () {
    let workspace;
    let savedLoadingCode;

    before(function () {
      if (!Blockly.Blocks['material']) defineMaterialsBlocks();
      if (!Blockly.Blocks['colour']) defineColourBlocks();
      if (!Blockly.Blocks['create_box']) defineShapeBlocks();
      if (!Blockly.Blocks['add_physics']) definePhysicsBlocks();
      if (!Blockly.Blocks[PREFAB_DEF_TYPE]) definePrefabBlocks();
      if (!javascriptGenerator.forBlock[PREFAB_CALL_TYPE]) defineGenerators();
    });

    beforeEach(function () {
      savedLoadingCode = isProjectLoading();
      setProjectLoading(false);
      workspace = new Blockly.Workspace();
    });

    afterEach(function () {
      workspace.dispose();
      setProjectLoading(savedLoadingCode);
    });

    it('gives a new definition a fixed material parameter above x, y and z', function () {
      const definition = appendDefinition(workspace);
      expect(definition.argData_.map((arg) => arg.argId)).to.deep.equal([MATERIAL_ARG]);
      expect(definition.getField(MATERIAL_ARG).EDITABLE).to.equal(false);
      expect(definition.getField(MATERIAL_ARG).SERIALIZABLE).to.equal(false);
      const expected = [
        'PARAMS_ROW',
        MATERIAL_ARG,
        'TRANSFORM_ROW',
        'X',
        'Y',
        'Z',
        'ROTATE_Y',
        'STACK',
      ];
      expect(definition.getInput(`${MATERIAL_ARG}_ROW`)).to.equal(null);
      expect(inputNames(definition).filter((name) => expected.includes(name))).to.deep.equal(
        expected
      );
    });

    it('starts material on its own row without doubling a break on the last parameter', function () {
      const definition = appendDefinition(workspace, ['width', 'height']);
      const before = (name) => inputNames(definition)[inputNames(definition).indexOf(name) - 1];
      expect(before(MATERIAL_ARG)).to.equal('PARAMS_ROW');
      definition.setRowBreak_('height', true);
      expect(definition.getInput('PARAMS_ROW')).to.equal(null);
      expect(before(MATERIAL_ARG)).to.equal('height_ROW');
      definition.removeArg_('height');
      expect(before(MATERIAL_ARG)).to.equal('PARAMS_ROW');
    });

    it('defaults the material to a material shadow', function () {
      const material = appendDefinition(workspace).getInputTargetBlock(MATERIAL_ARG);
      expect(material.type).to.equal('material');
      expect(material.isShadow()).to.equal(true);
    });

    it('puts added parameters before the fixed inputs', function () {
      const definition = appendDefinition(workspace);
      definition.plus();
      expect(definition.argData_.at(-1).argId).to.equal(MATERIAL_ARG);
      const names = inputNames(definition);
      expect(names.indexOf(definition.argData_[0].argId)).to.be.below(names.indexOf('X'));
    });

    it('round-trips custom parameters and row breaks with material last', function () {
      const definition = appendDefinition(workspace, ['width', 'shelves']);
      definition.setRowBreak_('width', true);
      const state = Blockly.serialization.blocks.save(definition);
      const copy = Blockly.serialization.blocks.append(state, workspace);
      expect(copy.argData_.map((arg) => arg.argId)).to.deep.equal([
        'width',
        'shelves',
        MATERIAL_ARG,
      ]);
      expect(copy.argData_[0].rowBreak).to.equal(true);
      expect(copy.getProcedureDef()[1]).to.deep.equal(['width', 'shelves', 'material']);
    });

    it('lays out the add block as parameters, then material, then pin, position and rotation', function () {
      appendDefinition(workspace, ['width']);
      const caller = appendCaller(workspace, ['width']);
      expect(inputNames(caller)).to.deep.equal([
        'TOPROW',
        'ARG0',
        'PARAMS_ROW',
        'ARG1',
        'TRANSFORM_ROW',
        'PICK',
        'X',
        'Y',
        'Z',
        'ROTATE_Y',
      ]);
      expect(caller.getField('WITH')).to.equal(null);
      expect(caller.getFieldValue('NAME')).to.equal('bookcase');
    });

    it('does not add a second break before material for a row break on the last parameter', function () {
      const definition = appendDefinition(workspace, ['width', 'height']);
      const caller = appendCaller(workspace, ['width', 'height']);
      definition.setRowBreak_('width', true);
      definition.setRowBreak_('height', true);
      Blockly.Procedures.mutateCallers(definition);
      expect(inputNames(caller).slice(1, 6)).to.deep.equal([
        'ARG0',
        'ROW_0',
        'ARG1',
        'PARAMS_ROW',
        'ARG2',
      ]);
    });

    it('copies the material default to a new add block', function () {
      appendDefinition(workspace, ['width']);
      const caller = appendCaller(workspace, ['width']);
      const material = caller.getInputTargetBlock('ARG1');
      expect(material.type).to.equal('material');
      expect(material.isShadow()).to.equal(true);
    });

    it('follows the definition when parameters change and it is renamed', function () {
      const definition = appendDefinition(workspace, ['width']);
      const caller = appendCaller(workspace, ['width']);
      definition.plus();
      expect(caller.arguments_).to.have.length(3);
      expect(caller.arguments_.at(-1)).to.equal('material');
      expect(inputNames(caller).slice(1, 5)).to.deep.equal(['ARG0', 'ARG1', 'PARAMS_ROW', 'ARG2']);

      definition.setFieldValue('shelf', 'NAME');
      expect(caller.getProcedureCall()).to.equal('shelf');
    });

    it('removes the material input from the definition and its add blocks', function () {
      const definition = appendDefinition(workspace, ['width']);
      const caller = appendCaller(workspace, ['width']);
      definition.minus(MATERIAL_ARG);

      expect(definition.argData_.map((arg) => arg.argId)).to.deep.equal(['width']);
      expect(definition.getInput(MATERIAL_ARG)).to.equal(null);
      expect(definition.getInput('PARAMS_ROW')).to.equal(null);
      expect(caller.arguments_).to.deep.equal(['width']);
      expect(inputNames(caller)).to.deep.equal([
        'TOPROW',
        'ARG0',
        'TRANSFORM_ROW',
        'PICK',
        'X',
        'Y',
        'Z',
        'ROTATE_Y',
      ]);
    });

    it('does not add a second break before x for a row break on the last parameter', function () {
      const definition = appendDefinition(workspace, ['width']);
      definition.minus(MATERIAL_ARG);
      definition.setRowBreak_('width', true);
      const names = inputNames(definition);
      expect(names.slice(names.indexOf('width'), names.indexOf('X') + 1)).to.deep.equal([
        'width',
        'width_ROW',
        'X',
      ]);
    });

    it('keeps the material removed after saving a prefab with no other inputs', function () {
      const definition = appendDefinition(workspace);
      definition.minus(MATERIAL_ARG);
      const state = Blockly.serialization.blocks.save(definition);
      expect(state.extraState.params).to.deep.equal([]);
      definition.dispose();

      const copy = Blockly.serialization.blocks.append(state, workspace);
      expect(copy.argData_).to.deep.equal([]);
      expect(copy.getInput(MATERIAL_ARG)).to.equal(null);
    });

    it('adds the material input back from the context menu', function () {
      const definition = appendDefinition(workspace, ['width']);
      const caller = appendCaller(workspace, ['width']);
      const item = Blockly.ContextMenuRegistry.registry.getItem('prefabAddMaterial');
      expect(item.preconditionFn({ block: definition })).to.equal('hidden');
      definition.minus(MATERIAL_ARG);
      expect(item.preconditionFn({ block: definition })).to.equal('enabled');

      item.callback({ block: definition });

      expect(definition.argData_.map((arg) => arg.argId)).to.deep.equal(['width', MATERIAL_ARG]);
      expect(caller.arguments_).to.deep.equal(['width', 'material']);
      expect(caller.getInputTargetBlock('ARG1').type).to.equal('material');
      expect(inputNames(caller).slice(1, 5)).to.deep.equal(['ARG0', 'PARAMS_ROW', 'ARG1', 'TRANSFORM_ROW']);
      expect(item.preconditionFn({ block: definition })).to.equal('hidden');
    });

    it('tells addPrefab when the prefab has no material', function () {
      const definition = appendDefinition(workspace, ['label']);
      definition.minus(MATERIAL_ARG);
      const caller = appendCaller(workspace, ['label']);
      caller.loadExtraState({ name: 'bookcase', params: ['label'] });
      javascriptGenerator.init(workspace);
      expect(javascriptGenerator.blockToCode(caller)).to.include('material: false,');
    });

    it('lists the definition and one add block per prefab in the flyout', function () {
      appendDefinition(workspace, [], {
        inputs: { X: { shadow: { type: 'math_number', fields: { NUM: 4 } } } },
      });
      const { definition, callers } = prefabFlyoutItems(workspace, (name) => `${name}1`);
      expect(definition.type).to.equal(PREFAB_DEF_TYPE);
      expect(callers).to.have.length(1);
      expect(callers[0]).to.deep.include({
        type: PREFAB_CALL_TYPE,
        extraState: { name: 'bookcase', params: ['material'] },
        fields: { ID_VAR: { name: 'bookcase1' } },
      });
      expect(callers[0].inputs.X.shadow.fields.NUM).to.equal(4);
    });

    it('offers prefabs to block search', function () {
      appendDefinition(workspace);
      expect(getWorkspaceProcedures(workspace)).to.deep.include({
        name: 'bookcase',
        params: ['material'],
        hasReturn: false,
        isPrefab: true,
      });
      expect(procedureDefDefaultFields(PREFAB_DEF_TYPE)).to.have.property('NAME');
    });

    it('generates a function that builds into the group and an addPrefab call', function () {
      const definition = appendDefinition(workspace, ['width']);
      const caller = appendCaller(workspace, ['width'], {
        inputs: {
          ARG0: { shadow: { type: 'math_number', fields: { NUM: 2 } } },
          X: { shadow: { type: 'math_number', fields: { NUM: 3 } } },
          ROTATE_Y: { shadow: { type: 'math_number', fields: { NUM: 90 } } },
        },
      });
      javascriptGenerator.init(workspace);
      const defCode = javascriptGenerator.blockToCode(definition);
      const callCode = javascriptGenerator.blockToCode(caller);

      const [, params] = defCode.match(/^async function bookcase\((.*)\)/);
      const groupParam = params.split(', ').at(-1);
      expect(params.split(', ')).to.have.length(3);
      const meshId = JSON.stringify(`bookcase1__${caller.id}`);
      expect(callCode.startsWith(`bookcase1 = await addPrefab(${meshId}, {`)).to.equal(true);
      expect(callCode).to.include('x: 3');
      expect(callCode).to.include('rotationY: 90');
      expect(callCode).to.match(/args: \[2, \{.*\}\],\n/s);
      expect(callCode).to.match(
        /build: async function \((prefab\w*), (args\w*)\) \{\n\s*await bookcase\(\.\.\.\2, \1\);/
      );
      expect(groupParam).to.match(/^prefab/);
    });

    it('builds each pasted add block as its own instance at the same position', function () {
      appendDefinition(workspace, [], {
        inputs: {
          STACK: {
            block: {
              type: 'create_box',
              fields: { ID_VAR: { name: 'shelf' } },
              next: {
                block: {
                  type: 'add_physics',
                  fields: { MODEL_VAR: { name: 'shelf' }, PHYSICS_TYPE: 'DYNAMIC' },
                },
              },
            },
          },
        },
      });
      const start = Blockly.serialization.blocks.append({ type: 'start' }, workspace);
      const first = appendCaller(workspace, [], {
        inputs: { X: { shadow: { type: 'math_number', fields: { NUM: 3 } } } },
      });
      start.getInput('DO').connection.connect(first.previousConnection);
      // Paste duplicates the call block, copying its position inputs.
      const pasted = Blockly.serialization.blocks.append(
        Blockly.serialization.blocks.save(first),
        workspace
      );
      // The editor mints a fresh variable for the duplicate; same spot, no offset.
      const fresh =
        workspace.getVariableMap().getVariable('bookcase2') ||
        workspace.getVariableMap().createVariable('bookcase2', '');
      pasted.getField('ID_VAR').setValue(fresh.getId());
      first.nextConnection.connect(pasted.previousConnection);

      expect(Number(pasted.getInputTargetBlock('X')?.getFieldValue('NUM'))).to.equal(3);

      const code = javascriptGenerator.workspaceToCode(workspace);
      const ids = [...code.matchAll(/addPrefab\("([^"]+)"/g)].map((match) => match[1]);
      expect(ids).to.have.length(2);
      expect(new Set(ids).size).to.equal(2);
      expect(ids.some((id) => id.startsWith('bookcase1__'))).to.equal(true);
      expect(ids.some((id) => id.startsWith('bookcase2__'))).to.equal(true);
      // Both instances build at the pasted position; physics comes from the
      // definition once, so both inherit it.
      expect(code.match(/x: 3/g)?.length).to.equal(2);
      expect(code).to.match(/setPhysics\(.*"DYNAMIC"/s);
    });

    it('declares the add block variable', function () {
      appendDefinition(workspace);
      const start = Blockly.serialization.blocks.append({ type: 'start' }, workspace);
      const caller = appendCaller(workspace, []);
      start.getInput('DO').connection.connect(caller.previousConnection);
      expect(javascriptGenerator.workspaceToCode(workspace)).to.match(/^let .*\bbookcase1\b/m);
    });

    describe('add blocks inside a prefab', function () {
      let restoreBlockHandlers;

      beforeEach(function () {
        restoreBlockHandlers = setAsideBlockHandlers();
        enableBlockHandlers(workspace);
      });

      afterEach(function () {
        restoreBlockHandlers();
      });

      it('disables an add block inside a prefab and enables it again when moved out', function () {
        const definition = appendDefinition(workspace);
        const caller = appendCaller(workspace, []);
        definition.getInput('STACK').connection.connect(caller.previousConnection);
        dispatchBlockEvent(workspace, { type: Blockly.Events.FINISHED_LOADING });

        expect(caller.isEnabled()).to.equal(false);
        expect(caller.getDisabledReasons().has('PREFAB_INSIDE_PREFAB')).to.equal(true);
        javascriptGenerator.init(workspace);
        expect(javascriptGenerator.blockToCode(definition)).to.not.include('addPrefab');

        caller.unplug();
        dispatchBlockEvent(workspace, { type: Blockly.Events.BLOCK_MOVE, blockId: caller.id });

        expect(caller.isEnabled()).to.equal(true);
      });

      it('lays out an add block loaded before its prefab once loading finishes', function () {
        const caller = appendCaller(workspace, ['width']);
        const definition = appendDefinition(workspace, ['width']);
        definition.minus(MATERIAL_ARG);
        caller.loadExtraState({ name: 'bookcase', params: ['width'] });
        caller.appendEndRowInput('PARAMS_ROW');
        dispatchBlockEvent(workspace, { type: Blockly.Events.FINISHED_LOADING });

        expect(caller.getInput('PARAMS_ROW')).to.equal(null);
      });

      it('disables an add block inside a prefab that is itself inline in a stack', function () {
        const start = Blockly.serialization.blocks.append({ type: 'start' }, workspace);
        const definition = appendDefinition(workspace);
        definition.updateInlineShape_(true);
        start.getInput('DO').connection.connect(definition.previousConnection);
        const caller = appendCaller(workspace, []);
        definition.getInput('STACK').connection.connect(caller.previousConnection);
        const after = appendCaller(workspace, []);
        definition.nextConnection.connect(after.previousConnection);
        dispatchBlockEvent(workspace, { type: Blockly.Events.FINISHED_LOADING });

        expect(caller.isEnabled()).to.equal(false);
        expect(after.getDisabledReasons().has('PREFAB_INSIDE_PREFAB')).to.equal(false);
      });
    });

    it('parents body meshes to the group parameter', function () {
      const definition = appendDefinition(workspace, [], {
        inputs: {
          STACK: {
            block: {
              type: 'variables_set',
              fields: { VAR: { name: 'n' } },
              inputs: { VALUE: { shadow: { type: 'math_number', fields: { NUM: 1 } } } },
            },
          },
        },
      });
      javascriptGenerator.init(workspace);
      const code = javascriptGenerator.blockToCode(definition);
      expect(code).to.match(/^async function bookcase\(material, prefab\w*\)/);
    });

    describe('add blocks in the body', function () {
      const getter = (variable) => ({
        type: 'variables_get',
        fields: { VAR: { id: variable.getId() } },
      });
      const optionNames = (block) =>
        block
          .getField('VAR')
          .getOptions(false)
          .map(([name]) => name);
      const appendWithShelf = () =>
        appendDefinition(workspace, [], {
          inputs: {
            STACK: {
              block: {
                type: 'create_box',
                fields: { ID_VAR: { name: 'shelf' } },
                next: { block: { type: 'variables_set', fields: { VAR: { name: 'shelf' } } } },
              },
            },
          },
        });

      it('lists the variable only inside the prefab', function () {
        const definition = appendWithShelf();
        const shelf = workspace.getVariableMap().getVariable('shelf');
        const score = workspace.getVariableMap().createVariable('score');
        const inside = definition.getInput('STACK').connection.targetBlock().getNextBlock();
        const outside = Blockly.serialization.blocks.append(getter(score), workspace);

        expect(localVariableIds(workspace).has(shelf.getId())).to.equal(true);
        expect(optionNames(inside)).to.include('shelf');
        expect(optionNames(outside)).to.not.include('shelf');
      });

      it('treats the variable as global once it is used outside the prefab', function () {
        appendWithShelf();
        const shelf = workspace.getVariableMap().getVariable('shelf');
        Blockly.serialization.blocks.append(getter(shelf), workspace);

        expect(localVariableIds(workspace).has(shelf.getId())).to.equal(false);
      });

      it('declares the variable inside the prefab function', function () {
        const definition = appendWithShelf();
        javascriptGenerator.init(workspace);
        const code = javascriptGenerator.blockToCode(definition);
        expect(code).to.match(/^async function bookcase\([^)]*\) \{\n {2}let shelf = "shelf";\n/);

        Blockly.serialization.blocks.append(
          getter(workspace.getVariableMap().getVariable('shelf')),
          workspace
        );
        javascriptGenerator.init(workspace);
        expect(javascriptGenerator.blockToCode(definition)).to.not.include('let shelf');
      });
    });
  });

  describe('addPrefab API @prefabs', function () {
    const created = [];

    afterEach(function () {
      created.splice(0).forEach((name) => flock.disposeMesh(flock.scene.getMeshByName(name)));
    });

    it('keeps the group hidden until it is placed', async function () {
      let enabledDuringBuild = null;
      const name = await flock.addPrefab('shelfA__prefabblock1', {
        x: 4,
        y: 0,
        z: -2,
        rotationY: 90,
        build: async (group) => {
          const box = flock.createBox('shelfPart__inner1', { width: 1, height: 1, depth: 1 });
          await flock.setParent(group, box);
          enabledDuringBuild = flock.scene.getMeshByName(group).isEnabled();
        },
      });
      created.push(name);
      const group = flock.scene.getMeshByName(name);

      expect(enabledDuringBuild).to.equal(false);
      expect(group.isEnabled()).to.equal(true);
      expect(group.metadata.isPrefab).to.equal(true);
      expect(group.metadata.blockKey).to.equal('prefabblock1');
      expect(group.getChildMeshes()).to.have.length(1);
      expect(group.position.x).to.be.closeTo(4, 0.01);
      expect(group.position.z).to.be.closeTo(-2, 0.01);
      const bounds = group.getHierarchyBoundingVectors(true);
      expect(bounds.min.y).to.be.closeTo(0, 0.01);
      const yaw = group.rotationQuaternion.toEulerAngles().y;
      expect(flock.BABYLON.Tools.ToDegrees(yaw)).to.be.closeTo(90, 0.5);
    });

    it('tags each use of a shared material separately without changing it', async function () {
      const shared = { color: '#00ff00', materialName: 'none.png', alpha: 1 };
      const name = await flock.addPrefab('shelfC__prefabblock3', {
        args: [shared, shared],
        build: async (group, [shelfMaterial, material]) => {
          const shelf = flock.createBox('partC__inner4', { color: shelfMaterial });
          const frame = flock.createBox('partD__inner5', { color: material });
          await flock.setParent(group, shelf);
          await flock.setParent(group, frame);
        },
      });
      created.push(name);
      const parts = flock.scene.getMeshByName(name).getChildMeshes();
      expect(parts.map((part) => part.metadata.prefabMaterialIndex)).to.deep.equal([0, 1]);
      expect(Object.getOwnPropertyNames(shared)).to.not.include('__prefabSlot');
    });

    it('records which material argument each part was made with', async function () {
      const name = await flock.addPrefab('shelfB__prefabblock2', {
        args: [2, { color: '#00ff00', materialName: 'none.png', alpha: 1 }, '#ff0000'],
        build: async (group, [width, shelfMaterial, material]) => {
          const shelf = flock.createBox('partA__inner2', { width, color: shelfMaterial });
          const frame = flock.createBox('partB__inner3', { color: material });
          await flock.setParent(group, shelf);
          await flock.setParent(group, frame);
        },
      });
      created.push(name);
      const parts = flock.scene.getMeshByName(name).getChildMeshes();
      expect(parts.map((part) => part.metadata.prefabMaterialIndex)).to.deep.equal([1, 2]);
    });

    // A prefab whose definition holds two box blocks, an add block for it, and
    // a box block outside the prefab, all registered as the blocks behind meshes.
    function prefabBlocks() {
      const workspace = new Blockly.Workspace();
      const box = (name) => ({ type: 'create_box', fields: { ID_VAR: { name } } });
      const definition = appendDefinition(workspace, [], {
        inputs: { STACK: { block: { ...box('tinted'), next: { block: box('fixed') } } } },
      });
      const caller = appendCaller(workspace, []);
      const outside = Blockly.serialization.blocks.append(box('indie'), workspace);
      const tinted = definition.getInputTargetBlock('STACK');
      const fixed = tinted.getNextBlock();
      const blocks = { caller, tinted, fixed, outside };
      Object.values(blocks).forEach((block) => (meshMap[block.id] = block));
      return {
        ...blocks,
        dispose() {
          Object.values(blocks).forEach((block) => delete meshMap[block.id]);
          workspace.dispose();
        },
      };
    }

    async function addPrefabWithParts(blocks) {
      const name = await flock.addPrefab(`parts__${blocks.caller.id}`, {
        args: [{ color: '#00ff00', materialName: 'none.png', alpha: 1 }],
        build: async (group, [material]) => {
          const tinted = flock.createBox(`tinted__${blocks.tinted.id}`, { color: material });
          const fixed = flock.createBox(`fixed__${blocks.fixed.id}`, { color: '#123456' });
          await flock.setParent(group, tinted);
          await flock.setParent(group, fixed);
        },
      });
      const indie = flock.createBox(`indie__${blocks.outside.id}`, { width: 1, height: 1, depth: 1 });
      await flock.setParent(name, indie);
      created.push(name, indie);
      const group = flock.scene.getMeshByName(name);
      const find = (prefix) => group.getChildMeshes().find((mesh) => mesh.name.startsWith(prefix));
      return { group, tinted: find('tinted'), fixed: find('fixed'), indie: find('indie') };
    }

    it('resolves a part to the prefab, but not a mesh parented to it', async function () {
      const blocks = prefabBlocks();
      try {
        const { group, tinted, indie } = await addPrefabWithParts(blocks);
        expect(findOwnerWithBlockId(tinted)).to.equal(group);
        expect(findOwnerWithBlockId(indie)).to.equal(indie);
      } finally {
        blocks.dispose();
      }
    });

    it('colours only the material input a picked part uses', async function () {
      const blocks = prefabBlocks();
      const baseColour = () =>
        blocks.caller
          .getInputTargetBlock('ARG0')
          .getInputTargetBlock('BASE_COLOR')
          .getFieldValue('COLOR');
      try {
        const { tinted, fixed, indie } = await addPrefabWithParts(blocks);
        const before = baseColour();

        updateBlockColorAndHighlight(fixed, '#ff0000');
        updateBlockColorAndHighlight(indie, '#ff0000');
        expect(baseColour()).to.equal(before);

        updateBlockColorAndHighlight(tinted, '#ff0000');
        expect(baseColour().toLowerCase()).to.equal('#ff0000');
      } finally {
        blocks.dispose();
      }
    });

    it('records the material input of a part made by a prefab run on the block engine', async function () {
      this.timeout(10000);
      const workspace = new Blockly.Workspace();
      const registered = [];
      try {
        const definition = appendDefinition(workspace);
        const material = definition.argData_.find((arg) => arg.argId === MATERIAL_ARG).model;
        const part = Blockly.serialization.blocks.append(
          {
            type: 'create_box',
            fields: { ID_VAR: { name: 'part' } },
            inputs: {
              COLOR: { block: { type: 'variables_get', fields: { VAR: { id: material.getId() } } } },
            },
          },
          workspace
        );
        definition.getInput('STACK').connection.connect(part.previousConnection);
        const caller = appendCaller(workspace, []);
        registered.push(part.id, caller.id);
        const baseColour = () =>
          caller.getInputTargetBlock('ARG0').getInputTargetBlock('BASE_COLOR').getFieldValue('COLOR');

        const program = compileBlocks(workspace);
        expect(program.unsupported).to.deep.equal([]);
        await flock.runBlocks(program, { focusCanvas: false });

        const group = flock.scene.meshes.find(
          (mesh) => mesh.metadata?.isPrefab && mesh.metadata?.blockKey === caller.id
        );
        expect(group, 'prefab group').to.exist;
        created.push(group.name);
        const [made] = group.getChildMeshes();
        expect(made.metadata.prefabMaterialIndex).to.equal(0);

        updateBlockColorAndHighlight(made, '#ff0000');
        expect(baseColour().toLowerCase()).to.equal('#ff0000');
      } finally {
        registered.forEach((id) => delete meshMap[id]);
        workspace.dispose();
      }
    });

    it('passes a last string argument through when the prefab has no material', async function () {
      let received;
      const name = await flock.addPrefab('noMaterial__prefabblock4', {
        args: ['#ff0000'],
        material: false,
        build: async (group, args) => {
          received = args;
        },
      });
      created.push(name);
      expect(received).to.deep.equal(['#ff0000']);
    });

    it('builds a pasted second instance at the same position with the same physics', async function () {
      const build = async (group) => {
        const part = flock.createBox('pastePart', { width: 1, height: 1, depth: 1 });
        await flock.setParent(group, part);
      };
      const options = { y: 0, z: 0, rotationY: 0, args: [], build };
      const a = await flock.addPrefab('pasteA__pasteblockA', { x: 3, ...options });
      const b = await flock.addPrefab('pasteB__pasteblockB', { x: 3, ...options });
      created.push(a, b);
      const groupA = flock.scene.getMeshByName(a);
      const groupB = flock.scene.getMeshByName(b);

      expect(a).to.not.equal(b);
      expect(groupA.position.x).to.be.closeTo(3, 0.01);
      expect(groupB.position.x).to.be.closeTo(3, 0.01);
      const [partA] = groupA.getChildMeshes();
      const [partB] = groupB.getChildMeshes();
      expect(partA).to.exist;
      expect(partB).to.exist;
      await flock.setPhysics(partA.name, 'DYNAMIC');
      await flock.setPhysics(partB.name, 'DYNAMIC');
      expect(partA.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.DYNAMIC);
      expect(partB.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.DYNAMIC);
    });
    it('clones a gizmo-duplicated instance live under the new block', async function () {
      this.timeout(10000);
      const build = async (group) => {
        const part = flock.createBox('gizmoPart', { width: 1, height: 1, depth: 1 });
        await flock.setParent(group, part);
      };
      const name = await flock.addPrefab('gizmoA__gizmoblockA', {
        x: 1,
        y: 0,
        z: 0,
        rotationY: 0,
        args: [],
        build,
      });
      created.push(name);
      const sourceGroup = flock.scene.getMeshByName(name);
      const [sourcePart] = sourceGroup.getChildMeshes();
      await flock.setPhysics(sourcePart.name, 'DYNAMIC');

      const newBlock = {
        id: 'gizmoblockB',
        disposed: false,
        getField: (field) => (field === 'ID_VAR' ? { getText: () => 'gizmo1' } : null),
        getInputTargetBlock: (input) => ({
          getFieldValue: () => ({ X: 5, Y: 0, Z: 0, ROTATE_Y: 0 })[input],
        }),
      };
      blockKeyByBlockId.set('gizmoblockB', 'gizmoblockB');
      try {
        // Awaiting the helper covers the clone's positioning too, so the
        // transform assertions below cannot read the source position.
        const clone = await clonePrefabInstanceForDuplicate({ id: 'gizmoblockA' }, newBlock);
        expect(clone, 'duplicated mesh').to.exist;
        created.push(clone.name);
        // The clone lands on the new block's position; the source is untouched.
        expect(clone.position.x).to.be.closeTo(5, 0.2);
        expect(sourceGroup.position.x).to.be.closeTo(1, 0.01);
        const [clonePart] = clone.getChildMeshes();
        expect(clonePart).to.exist;
        expect(clonePart.physics?.getMotionType?.()).to.equal(
          flock.BABYLON.PhysicsMotionType.DYNAMIC
        );
        expect(meshBlockIdMap.gizmoblockB).to.equal('gizmoblockB');
        expect(meshMap.gizmoblockB).to.equal(newBlock);
        // Undoing the duplicate removes only the clone.
        newBlock.disposed = true;
        deleteMeshFromBlock('gizmoblockB');
        expect(flock.scene.getMeshByName(clone.name)).to.not.exist;
        expect(flock.scene.getMeshByName(name)).to.exist;
      } finally {
        blockKeyByBlockId.delete('gizmoblockB');
      }
    });
  });
}

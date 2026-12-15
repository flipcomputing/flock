import * as Blockly from 'blockly';
import { categoryColours } from '../toolbox.js';
import { getHelpUrlFor, applyInputAriaLabels } from './blocks.js';
import { translate, getTooltip } from '../main/translation.js';
import {
  GrabbableVariableField,
  grabVariableOnDrag,
  makeVariableFieldGrabbable,
} from './procedureParams.js';
import { isProjectLoading } from '../main/projectLoading.js';

export function defineControlBlocks() {
  Blockly.Blocks['wait'] = {
    init: function () {
      this.jsonInit({
        type: 'wait',
        message0: translate('wait'),
        args0: [
          {
            type: 'input_value',
            name: 'DURATION',
            check: 'Number',
          },
        ],
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Control'],
        tooltip: getTooltip('wait'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('control_blocks');
    },
  };

  Blockly.Blocks['wait_seconds'] = {
    init: function () {
      this.jsonInit({
        type: 'wait',
        message0: translate('wait_seconds'),
        args0: [
          {
            type: 'input_value',
            name: 'DURATION',
            check: 'Number',
          },
        ],
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Control'],
        tooltip: getTooltip('wait_seconds'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('control_blocks');
    },
  };

  Blockly.Blocks['wait_until'] = {
    init: function () {
      this.jsonInit({
        type: 'wait_until',
        message0: translate('wait_until'),
        args0: [
          {
            type: 'input_value',
            name: 'CONDITION',
            check: 'Boolean',
          },
        ],
        previousStatement: null,
        nextStatement: null,
        //colour: categoryColours["Control"],
        tooltip: getTooltip('wait_until'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('control_blocks');
    },
  };

  Blockly.Blocks['local_variable'] = {
    init: function () {
      this.jsonInit({
        type: 'local_variable',
        message0: translate('local_variable'),
        args0: [
          {
            type: 'field_grabbable_variable',
            name: 'VAR',
            variable: 'item', // default variable name
          },
          {
            type: 'input_value',
            name: 'VALUE',
          },
        ],
        inputsInline: true,
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Variables'],
        tooltip: getTooltip('local_variable'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('variable_blocks');
      grabVariableOnDrag(this);
    },
  };

  Blockly.Blocks['tag_object'] = {
    init: function () {
      this.jsonInit({
        type: 'tag_object',
        message0: translate('tag_object'),
        args0: [
          {
            type: 'input_value',
            name: 'OBJECTS',
            check: 'Array',
          },
          {
            type: 'field_variable',
            name: 'TAG_VAR',
            variable: 'tag1',
          },
        ],
        inputsInline: true,
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Control'],
        tooltip: getTooltip('tag_object'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('control_blocks');
    },
  };

  Blockly.Blocks['all_with_tag'] = {
    init: function () {
      this.jsonInit({
        type: 'all_with_tag',
        message0: translate('all_with_tag'),
        args0: [
          {
            type: 'field_variable',
            name: 'TAG_VAR',
            variable: 'tag1',
          },
        ],
        output: 'Array',
        colour: categoryColours['Lists'],
        tooltip: getTooltip('all_with_tag'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('list_blocks');
    },
  };

  Blockly.Blocks['all_clones_of'] = {
    init: function () {
      this.jsonInit({
        type: 'all_clones_of',
        message0: translate('all_clones_of'),
        args0: [
          {
            type: 'field_variable',
            name: 'MESH',
            variable: window.currentMesh,
          },
        ],
        output: 'Array',
        colour: categoryColours['Lists'],
        tooltip: getTooltip('all_clones_of'),
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('list_blocks');
    },
  };

  const MODE = { IF: 'IF', ELSEIF: 'ELSEIF', ELSE: 'ELSE' };
  const INVALID_IF_STACK_REASON = 'INVALID_IF_STACK';

  Blockly.Blocks['if_clause'] = {
    init: function () {
      this.setStyle('logic_blocks');
      this.setPreviousStatement(true);
      this.setNextStatement(true);
      this.setInputsInline(true);
      this.setTooltip(getTooltip('if_clause'));

      this._stashedCondState = null;

      // True while Blockly is constructing/rehydrating the block graph.
      this._isRestoring = true;

      this.appendDummyInput('HEAD').appendField(
        new Blockly.FieldDropdown(
          [
            ['%{BKY_CONTROLS_IF_MSG_IF}', MODE.IF],
            ['%{BKY_CONTROLS_IF_MSG_ELSEIF}', MODE.ELSEIF],
            ['%{BKY_CONTROLS_IF_MSG_ELSE}', MODE.ELSE],
          ],
          (newValue) => {
            this.updateShape_(newValue);
            return newValue;
          }
        ),
        'MODE'
      );

      this.appendValueInput('COND').setCheck('Boolean');
      this.appendStatementInput('DO');

      this.updateShape_(this.getFieldValue('MODE') ?? MODE.IF);

      // COND's context is the MODE dropdown (not a label field), so it can't be
      // auto-derived — give it an explicit ARIA label.
      applyInputAriaLabels(this, { COND: 'condition' });

      // Clear restore flag after Blockly has had a chance to reconnect blocks.
      setTimeout(() => {
        this._isRestoring = false;
        this.recomputeIfClauseValidity_();
      }, 0);
    },

    saveExtraState: function () {
      return {
        mode: this.getFieldValue('MODE'),
        stashedCondState: this._stashedCondState ?? null,
      };
    },

    loadExtraState: function (state) {
      // Stay in restoring mode while Blockly reconnects child blocks.
      this._isRestoring = true;

      this._stashedCondState = state?.stashedCondState ?? null;

      const mode = state?.mode ?? MODE.IF;
      this.setFieldValue(mode, 'MODE');

      // Only show/hide here; no dispose/restore while restoring.
      this.updateShape_(mode);

      setTimeout(() => {
        this._isRestoring = false;
        this.recomputeIfClauseValidity_();
      }, 0);
    },

    updateShape_: function (mode) {
      const wantsCond = mode !== MODE.ELSE;

      const condInput = this.getInput('COND');
      if (!condInput) return;

      // During restore: never stash/dispose/append; only toggle visibility.
      if (this._isRestoring) {
        condInput.setVisible(wantsCond);
        return;
      }

      // Handle condition input visibility
      if (!wantsCond) {
        const attached = condInput.connection?.targetBlock();
        if (attached) {
          // Save state for restoring later
          this._stashedCondState = Blockly.serialization.blocks.save(attached, {
            addInputBlocks: true,
            addNextBlocks: true,
            doFullSerialization: true,
            saveIds: false,
          });

          // Disconnect without recording undo (we handle it via field change)
          const eventsWereEnabled = Blockly.Events.isEnabled();
          Blockly.Events.disable();
          attached.unplug(false);
          attached.dispose(true);
          if (eventsWereEnabled) {
            Blockly.Events.enable();
          }
        }
        condInput.setVisible(false);
      } else {
        condInput.setVisible(true);

        const alreadyHasCond = !!condInput.connection?.targetBlock();
        if (!alreadyHasCond && this._stashedCondState) {
          const eventsWereEnabled = Blockly.Events.isEnabled();
          Blockly.Events.disable();

          const restored = Blockly.serialization.blocks.append(
            this._stashedCondState,
            this.workspace,
            { recordUndo: false }
          );

          if (restored?.outputConnection && condInput.connection) {
            restored.outputConnection.connect(condInput.connection);
          }

          if (eventsWereEnabled) {
            Blockly.Events.enable();
          }

          this._stashedCondState = null;
        }
      }

      // Recompute validity (disables invalid blocks in-place; does not disconnect).
      this.recomputeIfClauseValidity_();

      if (this.rendered) this.render();
    },

    onchange: function (event) {
      if (!this.workspace || this._isRestoring || this.isDisposed()) {
        return;
      }

      const isRelevantEvent =
        event.type === Blockly.Events.BLOCK_MOVE ||
        event.type === Blockly.Events.BLOCK_CHANGE ||
        event.type === Blockly.Events.BLOCK_CREATE;

      if (!isRelevantEvent) {
        return;
      }

      // Ignore block-level disabled toggles to avoid event loops and undo noise.
      if (event.type === Blockly.Events.BLOCK_CHANGE && event.element === 'disabled') {
        return;
      }

      this.recomputeIfClauseValidity_();
    },

    getRealTargetBlock_: function (connection) {
      const maybeTarget = connection?.targetBlock?.();
      if (
        maybeTarget &&
        typeof maybeTarget.isInsertionMarker === 'function' &&
        maybeTarget.isInsertionMarker()
      ) {
        return null;
      }
      return maybeTarget || null;
    },

    getIfClauseChainHead_: function () {
      let head = this;
      let prev = this.getRealTargetBlock_(head.previousConnection);
      while (prev?.type === 'if_clause' && prev.nextConnection === head.previousConnection.targetConnection) {
        head = prev;
        prev = this.getRealTargetBlock_(head.previousConnection);
      }
      return head;
    },

    getContiguousIfClauseChainFrom_: function (head) {
      const chain = [];
      let current = head;

      while (current?.type === 'if_clause') {
        chain.push(current);
        current = this.getRealTargetBlock_(current.nextConnection);
      }

      return chain;
    },

    recomputeIfClauseValidity_: function () {
      if (!this.workspace || this._isRestoring || this.isDisposed()) {
        return;
      }

      const head = this.getIfClauseChainHead_();
      const chain = this.getContiguousIfClauseChainFrom_(head);
      let hasIfHead = false;
      let seenElse = false;

      const eventsWereEnabled = Blockly.Events.isEnabled();
      Blockly.Events.disable();

      try {
        for (const block of chain) {
          const mode = block.getFieldValue('MODE');
          let isValid = false;

          if (mode === MODE.IF) {
            isValid = true;
            hasIfHead = true;
            seenElse = false;
          } else if (mode === MODE.ELSEIF) {
            isValid = hasIfHead && !seenElse;
          } else if (mode === MODE.ELSE) {
            isValid = hasIfHead && !seenElse;
            if (isValid) {
              seenElse = true;
            }
          }

          block.setDisabledReason(!isValid, INVALID_IF_STACK_REASON);
        }
      } finally {
        if (eventsWereEnabled) {
          Blockly.Events.enable();
        }
      }
    },
  };
}

const builtInControlBlocks = [
  'controls_if',
  'controls_ifelse',
  'controls_repeat_ext',
  'controls_whileUntil',
  'controls_for',
  'controls_flow_statements',
  'controls_forEach',
];

const LOOP_VARIABLE_FIELDS = {
  controls_for: { VAR: 'count' },
  controls_forEach: { VAR: 'element' },
  table_for_each_row: { VAR: 'row', INDEX: 'count' },
};

builtInControlBlocks.forEach((typeName) => {
  const blockDef = Blockly.Blocks[typeName];
  if (!blockDef) return;
  const originalInit = blockDef.init;

  blockDef.init = function (...args) {
    originalInit.apply(this, args);
    this.setStyle('control_blocks');
    if (!LOOP_VARIABLE_FIELDS[typeName]) return;
    makeVariableFieldGrabbable(this, 'VAR');
    const varField = this.getField('VAR');
    if (varField) varField.defaultVariableName = LOOP_VARIABLE_FIELDS[typeName].VAR;
    grabVariableOnDrag(this);
  };
});

function loopVariables(block) {
  return Object.keys(LOOP_VARIABLE_FIELDS[block.type] ?? {})
    .map((name) => block.getField(name))
    .filter((field) => field?.getVariable?.());
}

function isLoopVariable(loop, varId) {
  return loopVariables(loop).some((field) => field.getValue() === varId);
}

function enclosingLoops(block) {
  const loops = [];
  for (let parent = block.getSurroundParent(); parent; parent = parent.getSurroundParent()) {
    if (loopVariables(parent).length) loops.push(parent);
  }
  return loops;
}

function loopNames(loops) {
  return new Set(
    loops.flatMap(loopVariables).map((field) => field.getVariable().getName().toLowerCase())
  );
}

function referencesVariable(block, varId) {
  return [...block.getFields()].some(
    (field) => field instanceof Blockly.FieldVariable && field.getValue() === varId
  );
}

function usedOutsideLoops(workspace, varId) {
  return workspace.getAllBlocks(false).some((block) => {
    if (isLoopVariable(block, varId) || !referencesVariable(block, varId)) {
      return false;
    }
    return !enclosingLoops(block).some((loop) => isLoopVariable(loop, varId));
  });
}

function retargetLoopBody(loop, fromId, toId) {
  const body = loop.getInputTargetBlock('DO')?.getDescendants(false) ?? [];
  for (const block of body) {
    for (const field of block.getFields()) {
      if (field instanceof Blockly.FieldVariable && field.getValue() === fromId) {
        field.setValue(toId);
      }
    }
  }
}

function separateFromEnclosingLoops(loop) {
  for (const field of loopVariables(loop)) {
    separateLoopVariable(loop, field, LOOP_VARIABLE_FIELDS[loop.type][field.name]);
  }
}

function isFreeLoopName(workspace, candidate, taken) {
  if (taken.has(candidate.toLowerCase())) return false;
  const existing = workspace.getVariableMap().getVariable(candidate, '');
  return !existing || !usedOutsideLoops(workspace, existing.getId());
}

function loopVariableNamed(workspace, name) {
  const variableMap = workspace.getVariableMap();
  return variableMap.getVariable(name, '') ?? variableMap.createVariable(name, '');
}

function separateLoopVariable(loop, field, base) {
  const name = field.getVariable().getName();
  if (!new RegExp(`^${base}\\d*$`, 'i').test(name)) return;
  const enclosing = loopNames(enclosingLoops(loop));
  if (!enclosing.has(name.toLowerCase())) return;

  const nested = loopNames(
    loop.getDescendants(false).filter((b) => b !== loop && loopVariables(b).length)
  );
  const taken = new Set([...enclosing, ...nested]);
  let n = 2;
  while (!isFreeLoopName(loop.workspace, `${base}${n}`, taken)) n += 1;
  const variable = loopVariableNamed(loop.workspace, `${base}${n}`);
  const oldId = field.getValue();
  field.setValue(variable.getId());
  retargetLoopBody(loop, oldId, variable.getId());
}

function pillFields(block) {
  return [...block.getFields()].filter(
    (field) => field instanceof GrabbableVariableField && field.getVariable()
  );
}

function freshPillName(block, base, taken) {
  if (isFreeLoopName(block.workspace, base, taken)) return base;
  let n = 2;
  while (!isFreeLoopName(block.workspace, `${base}${n}`, taken)) n += 1;
  return `${base}${n}`;
}

export function separateClashingPills(event) {
  if (event.type !== Blockly.Events.BLOCK_CHANGE || event.element !== 'field') return;
  if (event.isUiEvent || !event.recordUndo || isProjectLoading()) return;
  const workspace = Blockly.Workspace.getById(event.workspaceId);
  const block = workspace?.getBlockById(event.blockId);
  if (!block || workspace.isFlyout) return;
  const chosen = block.getField(event.name);
  if (!(chosen instanceof GrabbableVariableField)) return;
  const pills = pillFields(block);
  const clashing = pills.filter(
    (field) => field !== chosen && field.getValue() === chosen.getValue()
  );
  if (!clashing.length) return;

  const taken = new Set([
    ...loopNames(enclosingLoops(block)),
    ...pills.map((field) => field.getVariable().getName().toLowerCase()),
  ]);
  const previousGroup = Blockly.Events.getGroup();
  Blockly.Events.setGroup(event.group || previousGroup);
  try {
    for (const field of clashing) {
      const name = freshPillName(block, field.defaultVariableName || 'item', taken);
      taken.add(name.toLowerCase());
      field.setValue(loopVariableNamed(workspace, name).getId());
    }
  } finally {
    Blockly.Events.setGroup(previousGroup);
  }
}

export function separateNestedLoopVariables(event) {
  if (event.type !== Blockly.Events.BLOCK_MOVE || !event.newParentId) return;
  if (event.isUiEvent || !event.recordUndo || isProjectLoading()) return;
  const workspace = Blockly.Workspace.getById(event.workspaceId);
  const moved = workspace?.getBlockById(event.blockId);
  if (!moved || workspace.isFlyout) return;

  const previousGroup = Blockly.Events.getGroup();
  Blockly.Events.setGroup(event.group || previousGroup);
  try {
    for (const block of moved.getDescendants(false)) {
      if (loopVariables(block).length) separateFromEnclosingLoops(block);
    }
  } finally {
    Blockly.Events.setGroup(previousGroup);
  }
}

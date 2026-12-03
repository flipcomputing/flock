import * as Blockly from 'blockly';
import { categoryColours } from '../toolbox.js';
import {
  DISCLOSURE_CLOSED,
  getHelpUrlFor,
  registerBlockHandler,
  setDisclosureIcon,
} from './blocks.js';
import { localVariableIds } from './variableScope.js';
import {
  handleUIControlBlockEvent,
  refreshUIControlPreview,
  removeUIControlsForBlock,
} from '../ui/uicontrolgizmo.js';
import { addUIAlignment } from './uiAlignment.js';
import { translate, getTooltip } from '../main/translation.js';
import { MONITOR_DEFAULTS } from './monitorOptions.js';

const OPTION_INPUTS = ['LABEL', 'COLOR', 'OPTIONS_END', 'X', 'Y', 'ALIGN'];

const SHADOW_DEFAULTS = [
  ['LABEL', 'TEXT', ''],
  ['COLOR', 'COLOR', MONITOR_DEFAULTS.color],
  ['X', 'NUM', MONITOR_DEFAULTS.x],
  ['Y', 'NUM', MONITOR_DEFAULTS.y],
];

const FIELD_DEFAULTS = [
  ['STYLE', 'NORMAL'],
  ['H_ALIGN', 'LEFT'],
  ['V_ALIGN', 'TOP'],
];

function recentVariableName(block) {
  const workspace = block.workspace?.targetWorkspace ?? block.workspace;
  const variables = workspace?.getVariableMap?.().getVariablesOfType('');
  if (!variables?.length) return undefined;
  const local = localVariableIds(workspace);
  return variables.filter((variable) => !local.has(variable.getId())).at(-1)?.name;
}

function handleMonitorBlockEvent(block, event) {
  if (block.disposed || event.workspaceId !== block.workspace.id) return;
  const picksVariable =
    event.type === Blockly.Events.BLOCK_CHANGE &&
    event.blockId === block.id &&
    event.element === 'field' &&
    (event.name === 'VAR' || event.name === 'MODE');
  if (!picksVariable) {
    handleUIControlBlockEvent(block, event);
    return;
  }
  removeUIControlsForBlock(block.id);
  refreshUIControlPreview(block);
}

export function defineVariableMonitorBlocks() {
  Blockly.Blocks['show_variable'] = {
    init: function () {
      this.jsonInit({
        type: 'show_variable',
        message0: translate('show_variable'),
        args0: [
          {
            type: 'field_dropdown',
            name: 'MODE',
            options: [
              [translate('show_variable_show_option'), 'SHOW'],
              [translate('show_variable_hide_option'), 'HIDE'],
            ],
          },
          { type: 'field_variable', name: 'VAR', variable: recentVariableName(this) },
          { type: 'input_end_row', name: 'MAIN' },
        ],
        message1: translate('show_variable_options'),
        args1: [
          {
            type: 'field_dropdown',
            name: 'STYLE',
            options: [
              [translate('show_variable_normal_option'), 'NORMAL'],
              [translate('show_variable_large_option'), 'LARGE'],
            ],
          },
          { type: 'input_value', name: 'LABEL', check: 'String' },
          { type: 'input_value', name: 'COLOR', check: 'Colour' },
          { type: 'input_end_row', name: 'OPTIONS_END' },
        ],
        message2: translate('show_variable_position'),
        args2: [
          { type: 'input_value', name: 'X', check: 'Number' },
          { type: 'input_value', name: 'Y', check: 'Number' },
        ],
        inputsInline: true,
        previousStatement: null,
        nextStatement: null,
        colour: categoryColours['Variables'],
        tooltip: getTooltip('show_variable'),
      });
      addUIAlignment(this);
      this.getInput('MAIN').appendField(
        new Blockly.FieldImage(DISCLOSURE_CLOSED, 24, 24, 'show options', () =>
          this.toggleOptions_()
        ),
        'OPTIONS_BUTTON'
      );
      this.getField('MODE').setValidator((mode) => {
        this.syncOptions_(mode);
        return mode;
      });
      this.setHelpUrl(getHelpUrlFor(this.type));
      this.setStyle('variable_blocks');
      this.optionsShown_ = false;
      this.syncOptions_();
      registerBlockHandler(this, (event) => handleMonitorBlockEvent(this, event));
    },

    saveExtraState: function () {
      return this.optionsShown_ ? { options: true } : null;
    },

    loadExtraState: function (state) {
      this.optionsShown_ = state?.options === true;
      this.syncOptions_();
    },

    syncOptions_: function (mode = this.getFieldValue('MODE')) {
      const showing = mode !== 'HIDE';
      for (const name of OPTION_INPUTS) {
        this.getInput(name)?.setVisible(showing && this.optionsShown_);
      }
      this.getField('OPTIONS_BUTTON')?.setVisible(showing);
      this.syncDisclosureIcons_();
      if (this.rendered) {
        this.render();
        this.bumpNeighbours();
      }
    },

    syncDisclosureIcons_: function () {
      const changed =
        FIELD_DEFAULTS.some(([name, value]) => this.getFieldValue(name) !== value) ||
        SHADOW_DEFAULTS.some(([input, field, value]) => {
          const target = this.getInputTargetBlock(input);
          if (!target) return false;
          if (!target.isShadow()) return true;
          return String(target.getFieldValue(field)).toLowerCase() !== String(value);
        });
      setDisclosureIcon(this.getField('OPTIONS_BUTTON'), this.optionsShown_, changed, 'options', {
        inline: true,
      });
    },

    toggleOptions_: function () {
      const oldState = JSON.stringify(this.saveExtraState());
      this.optionsShown_ = !this.optionsShown_;
      this.syncOptions_();
      const newState = JSON.stringify(this.saveExtraState());
      Blockly.Events.fire(
        new Blockly.Events.BlockChange(this, 'mutation', null, oldState, newState)
      );
    },
  };
}

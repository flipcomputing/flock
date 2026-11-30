import * as Blockly from 'blockly';
import { translate, getDropdownOption } from '../main/translation.js';

export function addUIAlignment(block, { after: afterInput = 'Y', hAlign = 'LEFT' } = {}) {
  const after = block.inputList.findIndex((input) => input.name === afterInput) + 1;
  const horizontal = new Blockly.FieldDropdown([
    getDropdownOption('LEFT'),
    getDropdownOption('CENTER'),
    getDropdownOption('RIGHT'),
  ]);
  horizontal.setValue(hAlign);
  block
    .appendDummyInput('ALIGN')
    .appendField(translate('ui_align'))
    .appendField(horizontal, 'H_ALIGN')
    .appendField(
      new Blockly.FieldDropdown([
        getDropdownOption('TOP'),
        getDropdownOption('CENTER'),
        getDropdownOption('BOTTOM'),
      ]),
      'V_ALIGN'
    );
  const last = block.inputList.length - 1;
  if (after > 0 && after < last) block.moveNumberedInputBefore(last, after);
}

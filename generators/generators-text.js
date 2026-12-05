import * as Blockly from 'blockly';
import { textMultiline, FieldMultilineInput } from '@blockly/field-multilineinput';
import { meshMap, meshBlockIdMap } from './mesh-state.js';
import {
  getFieldValue,
  toLineComment,
  getVariableInfo,
  maybeParentToGroup,
  getThenCallback,
  getInitialTransformParams,
  requireKnownOption,
} from './generators-utilities.js';

function alignOptions(block) {
  const hAlign = JSON.stringify(block.getFieldValue('H_ALIGN') || 'LEFT');
  const vAlign = JSON.stringify(block.getFieldValue('V_ALIGN') || 'TOP');
  return `hAlign: ${hAlign},\nvAlign: ${vAlign},`;
}

export function registerTextGenerators(javascriptGenerator) {
  textMultiline.installBlock({ javascript: javascriptGenerator });
  requireKnownOption(javascriptGenerator, 'text_changeCase', 'CASE');
  requireKnownOption(javascriptGenerator, 'text_trim', 'MODE');

  // Drop the plugin's default pilcrow icon.
  Blockly.Blocks['text_multiline'] = {
    init: function () {
      this.jsonInit({
        type: 'text_multiline',
        message0: '%1',
        args0: [{ type: 'field_multilinetext', name: 'TEXT', text: '' }],
        output: 'String',
        style: 'text_blocks',
        helpUrl: '%{BKY_TEXT_TEXT_HELPURL}',
        tooltip: '%{BKY_TEXT_TEXT_TOOLTIP}',
        extensions: ['parent_tooltip_when_inline'],
      });
    },
  };

  FieldMultilineInput.showHint = false;

  // -------------------------------
  // TEXT
  // -------------------------------
  // Print --------------------------------------------------
  javascriptGenerator.forBlock['print_text'] = function (block) {
    const textCode =
      javascriptGenerator.valueToCode(block, 'TEXT', javascriptGenerator.ORDER_NONE) || "''";
    const durationCode =
      javascriptGenerator.valueToCode(block, 'DURATION', javascriptGenerator.ORDER_NONE) || '0';

    const color = getFieldValue(block, 'COLOR', '"#9932CC"');

    return `printText({ text: ${textCode}, duration: ${durationCode}, color: ${color} });\n`;
  };

  // Subtitle -----------------------------------------------
  javascriptGenerator.forBlock['subtitle'] = function (block) {
    const textCode =
      javascriptGenerator.valueToCode(block, 'TEXT', javascriptGenerator.ORDER_NONE) || "''";
    const durationCode =
      javascriptGenerator.valueToCode(block, 'DURATION', javascriptGenerator.ORDER_NONE) || '0';

    return `showSubtitle(${textCode}, ${durationCode});\n`;
  };

  // Say ----------------------------------------------------
  javascriptGenerator.forBlock['say'] = function (block) {
    const textCode =
      javascriptGenerator.valueToCode(block, 'TEXT', javascriptGenerator.ORDER_ATOMIC) || '""';
    const durationCode =
      javascriptGenerator.valueToCode(block, 'DURATION', javascriptGenerator.ORDER_ATOMIC) || '0';
    const alphaCode =
      javascriptGenerator.valueToCode(block, 'ALPHA', javascriptGenerator.ORDER_ATOMIC) || '1';
    const sizeCode =
      javascriptGenerator.valueToCode(block, 'SIZE', javascriptGenerator.ORDER_ATOMIC) || '24';

    const meshVariable = javascriptGenerator.nameDB_.getName(
      block.getFieldValue('MESH_VAR'),
      Blockly.Names.NameType.VARIABLE
    );

    const textColor = getFieldValue(block, 'TEXT_COLOR', '"#000000"');
    const backgroundColor = getFieldValue(block, 'BACKGROUND_COLOR', '"#ffffff"');

    const mode = block.getFieldValue('MODE') || '';
    const asyncMode = block.getFieldValue('ASYNC');
    const asyncWrapper = asyncMode === 'AWAIT' ? 'await ' : '';

    return `${asyncWrapper}say(${meshVariable}, { text: ${textCode}, duration: ${durationCode}, textColor: ${textColor}, backgroundColor: ${backgroundColor}, alpha: ${alphaCode}, size: ${sizeCode}, mode: ${JSON.stringify(mode)}, blockKey: ${JSON.stringify(block.id)} });\n`;
  };

  // UI Text ------------------------------------------------
  javascriptGenerator.forBlock['ui_text'] = function (block) {
    const textCode =
      javascriptGenerator.valueToCode(block, 'TEXT', javascriptGenerator.ORDER_ATOMIC) || '""';
    const xCode =
      javascriptGenerator.valueToCode(block, 'X', javascriptGenerator.ORDER_ATOMIC) || '0';
    const yCode =
      javascriptGenerator.valueToCode(block, 'Y', javascriptGenerator.ORDER_ATOMIC) || '0';
    const fontSizeCode =
      javascriptGenerator.valueToCode(block, 'FONT_SIZE', javascriptGenerator.ORDER_ATOMIC) || '24';
    const durationCode =
      javascriptGenerator.valueToCode(block, 'DURATION', javascriptGenerator.ORDER_ATOMIC) || '0';
    const colorCode =
      javascriptGenerator.valueToCode(block, 'COLOR', javascriptGenerator.ORDER_ATOMIC) || '""';
    const backgroundColorCode =
      javascriptGenerator.valueToCode(
        block,
        'BACKGROUND_COLOR',
        javascriptGenerator.ORDER_ATOMIC
      ) || '"#ffffff"';
    const alphaCode =
      javascriptGenerator.valueToCode(block, 'ALPHA', javascriptGenerator.ORDER_ATOMIC) || '1';

    const textBlockVar = javascriptGenerator.nameDB_.getName(
      block.getFieldValue('TEXTBLOCK_VAR'),
      Blockly.VARIABLE_CATEGORY_NAME
    );

    return `${textBlockVar} = UIText({
            text: ${textCode},
            x: ${xCode},
            y: ${yCode},
            fontSize: ${fontSizeCode},
            color: ${colorCode},
            backgroundColor: ${backgroundColorCode},
            alpha: ${alphaCode},
            duration: ${durationCode},
            id: ${textBlockVar},
            ${alignOptions(block)}
            blockKey: ${JSON.stringify(block.id)}
          });\n`;
  };

  // UI Button ----------------------------------------------
  javascriptGenerator.forBlock['ui_button'] = function (block) {
    // Retrieve values from the block
    const text = getFieldValue(block, 'TEXT', '""');
    const x = getFieldValue(block, 'X', '0');
    const y = getFieldValue(block, 'Y', '0');
    const width = JSON.stringify(block.getFieldValue('SIZE')); // Fix: Use "SIZE" instead of "WIDTH"
    const textSize = JSON.stringify(block.getFieldValue('TEXT_SIZE')); // Fix: Add text size support
    const textColor = getFieldValue(block, 'TEXT_COLOR', '""');
    const backgroundColor = getFieldValue(block, 'BACKGROUND_COLOR', '""');

    const { generatedName: buttonVar, userVariableName } = getVariableInfo(block, 'BUTTON_VAR');

    const buttonId = `${userVariableName}__${block.id}`;

    const code = `${buttonVar} = UIButton({
                    text: ${text},
                    x: ${x},
                    y: ${y},
                    width: ${width},
                    textSize: ${textSize},
                    textColor: ${textColor},
                    backgroundColor: ${backgroundColor},
                    buttonId: ${JSON.stringify(buttonId)},
                    ${alignOptions(block)}
                    blockKey: ${JSON.stringify(block.id)}
                  });\n`;
    return code;
  };

  // UI Input -----------------------------------------------
  javascriptGenerator.forBlock['ui_input'] = function (block) {
    const varName = javascriptGenerator.nameDB_.getName(
      block.getFieldValue('INPUT_VAR'),
      Blockly.VARIABLE_CATEGORY_NAME
    );

    const textCode =
      javascriptGenerator.valueToCode(block, 'TEXT', javascriptGenerator.ORDER_ATOMIC) || '""';
    const xCode =
      javascriptGenerator.valueToCode(block, 'X', javascriptGenerator.ORDER_ATOMIC) || '0';
    const yCode =
      javascriptGenerator.valueToCode(block, 'Y', javascriptGenerator.ORDER_ATOMIC) || '0';
    const fontSizeCode =
      javascriptGenerator.valueToCode(block, 'TEXT_SIZE', javascriptGenerator.ORDER_ATOMIC) || '24';
    const textColorCode =
      javascriptGenerator.valueToCode(block, 'TEXT_COLOR', javascriptGenerator.ORDER_ATOMIC) ||
      '"#000000"';
    const backgroundColorCode =
      javascriptGenerator.valueToCode(
        block,
        'BACKGROUND_COLOR',
        javascriptGenerator.ORDER_ATOMIC
      ) || '"#ffffff"';

    const size = block.getFieldValue('SIZE') || 'medium';

    return `${varName} = await UIInput({
              text: ${textCode},
              x: ${xCode},
              y: ${yCode},
              size: ${JSON.stringify(size)},
              fontSize: ${fontSizeCode},
              textColor: ${textColorCode},
              backgroundColor: ${backgroundColorCode},
              id: ${varName},
              ${alignOptions(block)}
              blockKey: ${JSON.stringify(block.id)}
            });\n`;
  };

  // UI Slider ----------------------------------------------
  javascriptGenerator.forBlock['ui_slider'] = function (block) {
    const varName = javascriptGenerator.nameDB_.getName(
      block.getFieldValue('SLIDER_VAR'),
      Blockly.Names.NameType.VARIABLE
    );

    const min = javascriptGenerator.valueToCode(block, 'MIN', javascriptGenerator.ORDER_NONE) || 0;
    const max =
      javascriptGenerator.valueToCode(block, 'MAX', javascriptGenerator.ORDER_NONE) || 100;
    const value =
      javascriptGenerator.valueToCode(block, 'VALUE', javascriptGenerator.ORDER_NONE) || 50;
    const x = javascriptGenerator.valueToCode(block, 'X', javascriptGenerator.ORDER_NONE) || 100;
    const y = javascriptGenerator.valueToCode(block, 'Y', javascriptGenerator.ORDER_NONE) || 50;
    const color =
      javascriptGenerator.valueToCode(block, 'COLOR', javascriptGenerator.ORDER_NONE) ||
      '"#000000"';
    const background =
      javascriptGenerator.valueToCode(block, 'BACKGROUND', javascriptGenerator.ORDER_NONE) ||
      '"#ffffff"';
    const size = JSON.stringify(block.getFieldValue('SIZE') || 'MEDIUM');

    const id = JSON.stringify(`${varName}_slider`);
    const code = `
                  ${varName} = ${value};
                  UISlider({
                    id: ${id},
                    min: ${min},
                    max: ${max},
                    value: ${value},
                    x: ${x},
                    y: ${y},
                    size: ${size},
                    ${alignOptions(block)}
                    textColor: ${color},
                    backgroundColor: ${background},
                    blockKey: ${JSON.stringify(block.id)},
                    onChange: (value) => {
                      try { ${varName} = Math.round(value * 100) / 100; } catch (e) { console.warn('Variable not declared:', ${JSON.stringify(varName)}); }
                    },
                    getValue: () => ${varName}
                  });
                  `;

    return code;
  };

  javascriptGenerator.forBlock['show_variable'] = function (block) {
    const { generatedName, userVariableName } = getVariableInfo(block, 'VAR');
    const name = JSON.stringify(userVariableName);
    if (block.getFieldValue('MODE') === 'HIDE') {
      return `hideVariable(${name});\n`;
    }
    const value = (input, fallback) =>
      javascriptGenerator.valueToCode(block, input, javascriptGenerator.ORDER_NONE) || fallback;
    return `showVariable({
      name: ${name},
      label: ${value('LABEL', '""')},
      style: ${JSON.stringify(block.getFieldValue('STYLE') || 'NORMAL')},
      color: ${value('COLOR', '""')},
      x: ${value('X', '10')},
      y: ${value('Y', '10')},
      ${alignOptions(block)}
      blockKey: ${JSON.stringify(block.id)},
      getValue: () => ${generatedName},
    });\n`;
  };

  // String -------------------------------------------------
  // Uses Blockly default

  // Comment ------------------------------------------------
  javascriptGenerator.forBlock['comment'] = function (block) {
    const commentChild = block.getInputTargetBlock('COMMENT');

    let rawText;
    if (commentChild?.type === 'text_multiline') {
      rawText = commentChild.getFieldValue('TEXT') ?? '';
    } else {
      const raw =
        javascriptGenerator.valueToCode(block, 'COMMENT', javascriptGenerator.ORDER_ATOMIC) || "''";
      const m = raw.match(/^(['"`])(.*)\1$/s);
      rawText = m ? m[2] : raw;
    }

    return toLineComment(rawText);
  };
  // Describe -----------------------------------------------
  javascriptGenerator.forBlock['describe'] = function (block) {
    const textCode =
      javascriptGenerator.valueToCode(block, 'TEXT', javascriptGenerator.ORDER_ATOMIC) || '""';

    const meshVariable = javascriptGenerator.nameDB_.getName(
      block.getFieldValue('MESH_VAR'),
      Blockly.Names.NameType.VARIABLE
    );

    return `await describeMesh(${meshVariable}, ${textCode});\n`;
  };

  // Add 3D text --------------------------------------------
  javascriptGenerator.forBlock['create_3d_text'] = function (block) {
    const { generatedName: variableName, userVariableName } = getVariableInfo(block, 'ID_VAR');

    const text = getFieldValue(block, 'TEXT', JSON.stringify('Hello World'));

    const fontKey = block.getFieldValue('FONT') || '__fonts_FreeSans_Bold_json';
    const size = getFieldValue(block, 'SIZE', '50');
    const depth = getFieldValue(block, 'DEPTH', '1.0');
    const spacing = getFieldValue(block, 'SPACING', '0');
    const x = getFieldValue(block, 'X', '0');
    const y = getFieldValue(block, 'Y', '0');
    const z = getFieldValue(block, 'Z', '0');
    const color = getFieldValue(block, 'COLOR', '"#FFFFFF"');
    const horizontal = block.getFieldValue('HORIZONTAL') === 'TRUE';

    let font = './fonts/FreeSans_Bold.json';
    if (fontKey === '__fonts_FreeSans_Bold_json') font = './fonts/FreeSans_Bold.json';

    const meshId = `${userVariableName}__${block.id}`;
    meshMap[block.id] = block;
    meshBlockIdMap[block.id] = block.id;

    let doCode = '';
    if (block.getInput('DO')) {
      doCode = javascriptGenerator.statementToCode(block, 'DO') || '';
    }
    doCode = doCode ? `async function(${variableName}) {\n${doCode}\n}` : '';

    const initialTransform = getInitialTransformParams(block)
      .map((param) => `\n            ${param},`)
      .join('');

    return `${variableName} = create3DText({
            text: ${text},
            font: ${JSON.stringify(font)},
            color: ${color},
            size: ${size},
            depth: ${depth},
            spacing: ${spacing},
            position: { x: ${x}, y: ${y}, z: ${z} },${horizontal ? '\n            horizontal: true,' : ''}${initialTransform}
            modelId: ${JSON.stringify(meshId)}${doCode ? `,\n  callback: ${doCode}` : ''}${getThenCallback(block, variableName)}
          });\n${maybeParentToGroup(variableName)}`;
  };

  // -------------------------------
  // STRINGS
  // -------------------------------

  // All use Blockly defaults

  // Concatenate --------------------------------------------
  // Append text --------------------------------------------
  // Length of string ---------------------------------------
  // Empty string? ------------------------------------------
  // Find needle in haystack --------------------------------
  // Find letter at position x ------------------------------
  // Substring ----------------------------------------------
  // Case format --------------------------------------------
  // Trim ---------------------------------------------------
  // Count substring occurrences in string ------------------
  // Replace substring in string ----------------------------
  // Reverse string -----------------------------------------
}

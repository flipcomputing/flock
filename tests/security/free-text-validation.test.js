import { expect } from 'chai';
import * as Blockly from 'blockly';
import { javascriptGenerator } from 'blockly/javascript';
import { parse } from 'acorn';
import { initializeBlocks } from '../../main/blocklyinit.js';
import { flockSandbox, SANDBOX_RESERVED_NAMES } from '../../runtime/sandbox.js';

initializeBlocks(); // registers all Flock custom blocks + generators

// Assert the code is a single expression statement and return its expression,
// so the payload can be checked structurally rather than by executing it.
function soleExpression(code) {
  const program = parse(code, { ecmaVersion: 'latest' });
  expect(program.body).to.have.lengthOf(1);
  expect(program.body[0].type).to.equal('ExpressionStatement');
  return program.body[0].expression;
}

function classifyField(field) {
  if (field instanceof Blockly.FieldVariable) return 'variable-name';
  if (field instanceof Blockly.FieldDropdown) return 'dropdown';
  if (field instanceof Blockly.FieldTextInput) return 'free-text';
  if (
    field instanceof Blockly.FieldLabel ||
    field instanceof Blockly.FieldImage ||
    field instanceof Blockly.FieldCheckbox ||
    field instanceof Blockly.FieldNumber
  ) {
    return null;
  }
  return 'custom';
}

function scanRegisteredBlocks(workspace, kind = 'free-text') {
  const found = [];
  for (const type of Object.keys(Blockly.Blocks)) {
    let block;
    try {
      block = workspace.newBlock(type);
    } catch {
      continue; // blocks whose init needs a full UI environment
    }
    for (const input of block.inputList) {
      for (const field of input.fieldRow) {
        if (classifyField(field) === kind) {
          found.push(`${type}.${field.name}`);
        }
      }
    }
    block.dispose();
  }
  return found.sort();
}

// Fields that are neither Blockly's text, dropdown nor variable fields keep their own
// value rules, so each one needs a test that its value can't become code.
const TESTED_CUSTOM_FIELDS = ['emoji_value.EMOJI', 'microbit_show_image.IMAGE'];

const TESTED_TEXT_FIELDS = [
  'text.TEXT',
  'colour_from_string.COLOR',
  'procedures_defnoreturn.NAME',
  'procedures_defreturn.NAME',
  'procedures_mutatorarg.NAME',
  'procedures_defprefab.NAME',
  'procedures_defprefab.MATERIAL',
  'text_prompt.TEXT',
  'play_tune.ABC_TEXT',
  'keyword.KEYWORD',
  'keyword_value.KEYWORD',
  'section.NAME',
  'section.COMMENT',
  'text_multiline.TEXT',
  'date_value.DATE',
  'time_value.TIME',
  'datetime_value.DATETIME',
  'money_value.AMOUNT',
  'table_add_column.UNIT',
  'to_number.UNIT',
];

function dataOnly(node) {
  if (node.type === 'Literal') return true;
  if (node.type === 'UnaryExpression') return node.operator === '-' && dataOnly(node.argument);
  if (node.type === 'ArrayExpression') return node.elements.every(dataOnly);
  if (node.type !== 'ObjectExpression') return false;
  return node.properties.every(
    (property) =>
      property.type === 'Property' &&
      property.kind === 'init' &&
      !property.computed &&
      !property.method &&
      dataOnly(property.value)
  );
}

function unitOf(objectNode) {
  const property = objectNode.properties.find(
    (candidate) => (candidate.key.name ?? candidate.key.value) === 'unit'
  );
  return property?.value.value;
}

const payload = '"; alert(1); //';

export function runTextFieldValidationTests() {
  describe('Text Field Validation @security', function () {
    this.timeout(5000);

    let workspace = new Blockly.Workspace();

    after(function () {
      workspace.dispose();
    });

    afterEach(function () {
      workspace.clear();
    });

    // all tested blocks are  value blocks, so blockToCode returns
    // [code, order] — unwrap to just the code string.
    function generate(block) {
      javascriptGenerator.init(workspace);
      const code = javascriptGenerator.blockToCode(block);
      return Array.isArray(code) ? code[0] : code;
    }

    it('renames variables and functions whose names the sandbox rejects', function () {
      // The check refuses a name nothing declares, so each name is declared and read back.
      expect(() => flockSandbox.prepareUserCode('require;')).to.throw();

      Blockly.serialization.blocks.append(
        { type: 'procedures_defnoreturn', fields: { NAME: 'require' } },
        workspace
      );
      const start = Blockly.serialization.blocks.append({ type: 'start' }, workspace);
      let connection = start.getInput('DO').connection;
      const append = (state) => {
        const block = Blockly.serialization.blocks.append(state, workspace);
        connection.connect(block.previousConnection);
        connection = block.nextConnection;
      };
      append({ type: 'procedures_callnoreturn', extraState: { name: 'require' } });
      for (const name of SANDBOX_RESERVED_NAMES) {
        const id = workspace.createVariable(name).getId();
        append({
          type: 'variables_set',
          fields: { VAR: { id } },
          inputs: { VALUE: { block: { type: 'variables_get', fields: { VAR: { id } } } } },
        });
      }

      javascriptGenerator.init(workspace);
      const code = javascriptGenerator.workspaceToCode(workspace);
      expect(() => flockSandbox.prepareUserCode(code)).not.to.throw();
    });

    for (const block of scanRegisteredBlocks(workspace)) {
      it(block + ' has a test', function () {
        expect(TESTED_TEXT_FIELDS).to.include(block);
      });
    }

    for (const block of scanRegisteredBlocks(workspace, 'custom')) {
      it(block + ' (a custom field) has a test', function () {
        expect(TESTED_CUSTOM_FIELDS).to.include(block);
      });
    }

    it('emoji_value generates only a string literal', function () {
      const block = Blockly.serialization.blocks.append(
        { type: 'emoji_value', fields: { EMOJI: payload } },
        workspace
      );
      const expression = soleExpression(generate(block));
      expect(expression.type).to.equal('Literal');
      expect(expression.value).to.equal(block.getFieldValue('EMOJI'));
    });

    it('microbit_show_image passes its pattern only as a string literal', function () {
      const block = Blockly.serialization.blocks.append(
        { type: 'microbit_show_image', fields: { IMAGE: payload } },
        workspace
      );
      const call = soleExpression(generate(block));
      expect(call.type).to.equal('CallExpression');
      expect(call.callee.name).to.equal('microbitShowImage');
      for (const argument of call.arguments) expect(argument.type).to.equal('Literal');
      expect(call.arguments[1].value).to.equal(block.getFieldValue('IMAGE'));
    });

    it('stringifies text field', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'text',
          fields: { TEXT: payload },
        },
        workspace
      );
      const expression = soleExpression(generate(block));
      expect(expression.type).to.equal('Literal');
      expect(expression.value).to.equal(payload);
    });

    it('stringifies multiline text field', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'text_multiline',
          fields: { TEXT: payload },
        },
        workspace
      );
      const expression = soleExpression(generate(block));
      expect(expression.type).to.equal('Literal');
      expect(expression.value).to.equal(payload);
    });

    for (const sep of ['\n', '\r', '\u2028', '\u2029']) {
      it(`comment block generates no code (separator U+${sep.charCodeAt(0).toString(16)})`, function () {
        const block = Blockly.serialization.blocks.append(
          {
            type: 'comment',
            inputs: {
              COMMENT: {
                shadow: {
                  type: 'text_multiline',
                  fields: { TEXT: `safe first line${sep}alert(1);${sep}*/ evil() /*` },
                },
              },
            },
          },
          workspace
        );

        expect(generate(block)).to.equal('');
      });
    }

    it('fixes name of procedure without return', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'procedures_defnoreturn',
          fields: { NAME: payload },
        },
        workspace
      );
      block.argData_ = [];
      expect(generate(block)).not.to.include(payload);
    });

    it('fixes name of procedure with return', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'procedures_defreturn',
          fields: { NAME: payload },
        },
        workspace
      );
      block.argData_ = [];
      expect(generate(block)).not.to.include(payload);
    });

    it('sanitizes a procedure argument name', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'procedures_defnoreturn',
          extraState: { params: [{ name: payload, id: 'arg1' }] },
          fields: { NAME: 'safe' },
        },
        workspace
      );
      expect(generate(block)).not.to.include(payload);
    });

    it('fixes name of prefab', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'procedures_defprefab',
          fields: { NAME: payload },
        },
        workspace
      );
      expect(generate(block)).not.to.include(payload);
    });

    it('sanitizes the prefab material argument name', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'procedures_defprefab',
          extraState: { params: [{ name: payload, id: 'arg1', argId: 'MATERIAL' }] },
          fields: { NAME: 'safe' },
        },
        workspace
      );
      expect(block.getFieldValue('MATERIAL')).to.equal(payload);
      expect(generate(block)).not.to.include(payload);
    });

    it('stringifies text prompt input', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'text_prompt',
          fields: { TEXT: payload },
        },
        workspace
      );
      const call = soleExpression(generate(block));
      expect(call.type).to.equal('CallExpression');
      expect(call.callee.type).to.equal('MemberExpression');
      expect(call.callee.computed).to.equal(false);
      expect(call.callee.object.name).to.equal('window');
      expect(call.callee.property.name).to.equal('prompt');
      expect(call.arguments).to.have.lengthOf(1);
      expect(call.arguments[0].type).to.equal('Literal');
      expect(call.arguments[0].value).to.equal(payload);
    });

    it('the play tune block generates an empty string', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'play_tune',
        },
        workspace
      );
      expect(generate(block)).to.equal('');
    });

    it('an unresolved keyword block generates nothing, not its typed text', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'keyword',
          fields: { KEYWORD: payload },
        },
        workspace
      );
      expect(generate(block)).to.equal('');
    });

    it('an unresolved value keyword block generates null, not its typed text', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'keyword_value',
          fields: { KEYWORD: payload },
        },
        workspace
      );
      expect(generate(block)).to.equal('null');
    });

    it('section name is never emitted into generated code', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'section',
          fields: { NAME: payload },
        },
        workspace
      );
      expect(generate(block)).not.to.include(payload);
    });

    it('section comment is never emitted into generated code', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'section',
          fields: { COMMENT: payload },
        },
        workspace
      );
      expect(generate(block)).not.to.include(payload);
    });

    for (const [type, field] of [
      ['date_value', 'DATE'],
      ['time_value', 'TIME'],
      ['datetime_value', 'DATETIME'],
    ]) {
      it(`${type} generates only a string literal`, function () {
        const block = Blockly.serialization.blocks.append({ type, fields: { [field]: payload } }, workspace);
        const expression = soleExpression(generate(block));
        expect(expression.type).to.equal('Literal');
        expect(expression.value).to.equal(block.getFieldValue(field));
      });
    }

    it('money_value generates only a number', function () {
      for (const amount of [payload, '-12.5', '1e999']) {
        const block = Blockly.serialization.blocks.append(
          { type: 'money_value', fields: { AMOUNT: amount } },
          workspace
        );
        let expression = soleExpression(generate(block));
        if (expression.type === 'UnaryExpression') {
          expect(expression.operator).to.equal('-');
          expression = expression.argument;
        }
        expect(expression.type).to.equal('Literal');
        expect(expression.value).to.be.a('number');
        expect(Number.isFinite(expression.value)).to.equal(true);
      }
    });

    it('table_add_column passes its unit only as data', function () {
      const block = Blockly.serialization.blocks.append(
        { type: 'table_add_column', fields: { TYPE: 'NUMBER', UNIT: payload } },
        workspace
      );
      const call = soleExpression(generate(block));
      expect(call.type).to.equal('CallExpression');
      expect(call.callee.name).to.equal('addTableColumn');
      const type = call.arguments.at(-1);
      expect(type.type).to.equal('ObjectExpression');
      expect(dataOnly(type)).to.equal(true);
      expect(unitOf(type)).to.equal(block.getFieldValue('UNIT'));
    });

    it('to_number passes its unit only as data', function () {
      const block = Blockly.serialization.blocks.append(
        { type: 'to_number', fields: { TYPE: 'FLOAT', AS: 'TEXT', UNIT: payload } },
        workspace
      );
      const call = soleExpression(generate(block));
      expect(call.type).to.equal('CallExpression');
      expect(call.callee.name).to.equal('convertTo');
      expect(call.arguments.slice(1).every(dataOnly)).to.equal(true);
      expect(call.arguments[1].type).to.equal('ObjectExpression');
      expect(unitOf(call.arguments[1])).to.equal(block.getFieldValue('UNIT'));
    });

    it('an unresolved keyword block does not stop the blocks below it', function () {
      const block = Blockly.serialization.blocks.append(
        {
          type: 'keyword',
          fields: { KEYWORD: payload },
          next: { block: { type: 'wait_seconds' } },
        },
        workspace
      );
      const code = generate(block);
      expect(code).not.to.include(payload);
      expect(code).to.include('wait');
    });
  });
}

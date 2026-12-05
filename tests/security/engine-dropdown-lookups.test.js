import { expect } from 'chai';
import * as Blockly from 'blockly';
import { compileBlocks } from '../../runtime/engine/run.js';
import { optionValue } from '../../runtime/engine/data.js';
import { PROTOTYPE_KEYS } from './dropdown-injection.test.js';

const BUILT_INS = new Set([
  Object,
  Object.prototype,
  Function.prototype,
  ...Object.getOwnPropertyNames(Object.prototype)
    .map((key) => Object.getOwnPropertyDescriptor(Object.prototype, key).value)
    .filter((value) => typeof value === 'function'),
]);

function findBuiltIn(value, seen = new Set(), depth = 0) {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return null;
  if (BUILT_INS.has(value)) return value;
  if (typeof value === 'function' || seen.has(value) || depth > 8) return null;
  seen.add(value);
  const proto = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) {
    if (!(value instanceof Promise)) return value;
    return null;
  }
  for (const item of Object.values(value)) {
    const found = findBuiltIn(item, seen, depth + 1);
    if (found) return found;
  }
  return null;
}

function dropdownFields(workspace) {
  const found = [];
  for (const type of Object.keys(Blockly.Blocks)) {
    let block;
    try {
      block = workspace.newBlock(type);
    } catch {
      continue;
    }
    for (const input of block.inputList) {
      for (const field of input.fieldRow) {
        if (field instanceof Blockly.FieldDropdown && field.name) {
          found.push([type, field.name, !!block.outputConnection]);
        }
      }
    }
    block.dispose();
  }
  return found;
}

async function runWithStubApi(program) {
  const calls = [];
  const controller = new AbortController();
  const { rt } = program;
  rt.signal = controller.signal;
  rt.api = new Proxy(
    {},
    {
      get: (_target, name) =>
        (...args) => {
          calls.push([name, args]);
          return undefined;
        },
    }
  );
  const later = (resolve) => {
    if (!controller.signal.aborted) setTimeout(resolve, 0);
  };
  rt.loopYield = later;
  rt.loopPacer = () => later;
  rt.reportHost = () => {};
  rt.reportProject = () => {};
  const run = Promise.resolve()
    .then(() => program.run())
    .catch(() => {});
  await Promise.race([run, new Promise((resolve) => setTimeout(resolve, 20))]);
  controller.abort();
  return calls;
}

export function runEngineDropdownLookupTests() {
  describe('Block engine dropdown lookups @security', function () {
    this.timeout(60000);

    const workspace = new Blockly.Workspace();

    after(function () {
      workspace.dispose();
    });

    afterEach(function () {
      workspace.clear();
    });

    it('optionValue only returns a table’s own entries', function () {
      const table = { PI: 3 };
      expect(optionValue(table, 'PI')).to.equal(3);
      for (const key of PROTOTYPE_KEYS) expect(optionValue(table, key)).to.equal(undefined);
      expect(optionValue(table, { toString: () => 'PI' })).to.equal(undefined);
    });

    for (const [type, fieldName, isValue] of dropdownFields(workspace)) {
      it(`${type}.${fieldName} never hands a project an inherited built-in`, async function () {
        for (const key of PROTOTYPE_KEYS) {
          workspace.clear();
          const variable = workspace.createVariable('result');
          const block = workspace.newBlock(type);
          block.getField(fieldName).value_ = key;
          if (isValue) {
            const set = workspace.newBlock('variables_set');
            set.setFieldValue(variable.getId(), 'VAR');
            set.getInput('VALUE').connection.connect(block.outputConnection);
          }

          let program;
          try {
            program = compileBlocks(workspace);
          } catch {
            continue;
          }
          if (program.unsupported.length) this.skip();

          const calls = await runWithStubApi(program);
          for (const [name, args] of calls) {
            const found = findBuiltIn(args);
            expect(found, `${key} gave ${name} a built-in`).to.equal(null);
          }
          if (isValue) {
            const found = findBuiltIn([program.readGlobal(variable.getId())]);
            expect(found, `${key} gave the project a built-in`).to.equal(null);
          }
        }
      });
    }
  });
}

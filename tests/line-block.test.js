import { expect } from 'chai';
import * as Blockly from 'blockly';
import { javascriptGenerator } from 'blockly/javascript';
import { defineGenerators } from '../generators/generators.js';
import { defineBlocks } from '../blocks/blocks.js';
import { defineShapeBlocks } from '../blocks/shapes.js';
import { isProjectLoading, setProjectLoading } from '../main/projectLoading.js';

const num = (NUM) => ({ shadow: { type: 'math_number', fields: { NUM } } });
const vectorState = (x, y, z) => ({
  block: { type: 'vector', inputs: { X: num(x), Y: num(y), Z: num(z) } },
});
const zigzag = [
  [-1, 0, 0],
  [0, 1, 0],
  [1, 0, 0],
];

function lineState(items = zigzag.map((p) => vectorState(...p)), fields = {}) {
  return {
    type: 'create_line',
    fields,
    inputs: {
      COLOR: { shadow: { type: 'colour', fields: { COLOR: '#66cc99' } } },
      WIDTH: num(0.2),
      POINTS: {
        block: {
          type: 'lists_create_with',
          extraState: { itemCount: items.length },
          inputs: Object.fromEntries(items.map((item, i) => [`ADD${i}`, item])),
        },
      },
      X: num(0),
      Y: num(0),
      Z: num(0),
    },
  };
}

export function runLineBlockTests() {
  describe('blocks/create_line @lineblock', function () {
    let workspace;
    let savedLoadingCode;

    before(function () {
      if (!Blockly.Blocks['vector']) defineBlocks();
      if (!Blockly.Blocks['create_line']) defineShapeBlocks();
      if (!javascriptGenerator.forBlock['create_line']) defineGenerators();
    });

    beforeEach(function () {
      savedLoadingCode = isProjectLoading();
      setProjectLoading(true);
      workspace = new Blockly.Workspace();
    });

    afterEach(function () {
      workspace.dispose();
      setProjectLoading(savedLoadingCode);
    });

    const generate = (block) => {
      javascriptGenerator.init(workspace);
      return javascriptGenerator.blockToCode(block);
    };

    it('passes colour, width and points to createLine', function () {
      const code = generate(Blockly.serialization.blocks.append(lineState(), workspace));
      expect(code).to.include('createLine(');
      expect(code).to.include('color: "#66cc99"');
      expect(code).to.include('width: 0.2');
      expect(code).to.include('points: [createVector3((-1), 0, 0), ');
      expect(code).to.include('position: [0, 0, 0]');
    });

    it('leaves out options that are at their defaults', function () {
      const code = generate(Blockly.serialization.blocks.append(lineState(), workspace));
      ['colorSpread', 'style', 'ends', 'curved', 'closed'].forEach((key) =>
        expect(code).to.not.include(`${key}:`)
      );
    });

    it('passes the options that are changed', function () {
      const block = Blockly.serialization.blocks.append(
        lineState(undefined, {
          COLOR_SPREAD: 'repeat',
          STYLE: 'dotted',
          ENDS: 'both',
          CURVED: true,
          CLOSED: true,
        }),
        workspace
      );
      const code = generate(block);
      expect(code).to.include('colorSpread: "repeat"');
      expect(code).to.include('style: "dotted"');
      expect(code).to.include('ends: "both"');
      expect(code).to.include('curved: true');
      expect(code).to.include('closed: true');
    });

    it('generates addLinePoint', function () {
      const block = Blockly.serialization.blocks.append(
        { type: 'add_line_point', inputs: { POINT: vectorState(1, 2, 3) } },
        workspace
      );
      expect(generate(block)).to.match(/await addLinePoint\(\w+, createVector3\(1, 2, 3\)\);/);
    });

    it('reads the points as numbers', function () {
      const block = Blockly.serialization.blocks.append(lineState(), workspace);
      expect(block.getPoints()).to.deep.equal(zigzag);
    });

    it('gives no points when they come from code', function () {
      const items = zigzag.map((p) => vectorState(...p));
      items[1] = { block: { type: 'variables_get', fields: { VAR: { name: 'peak' } } } };
      const block = Blockly.serialization.blocks.append(lineState(items), workspace);
      expect(block.getPoints()).to.equal(null);
    });

    it('writes dragged points back to the vectors', function () {
      const block = Blockly.serialization.blocks.append(lineState(), workspace);
      const moved = zigzag.map((p) => [...p]);
      moved[1] = [0.5, 2, -1];
      block.writePoints(moved);
      expect(block.getPoints()).to.deep.equal(moved);
    });

    it('grows the list when a point is added', function () {
      const block = Blockly.serialization.blocks.append(lineState(), workspace);
      const added = [zigzag[0], [-0.5, 0.5, 0], ...zigzag.slice(1)];
      block.writePoints(added);
      expect(block.getPoints()).to.deep.equal(added);
    });

    it('shrinks the list when a point is deleted', function () {
      const block = Blockly.serialization.blocks.append(lineState(), workspace);
      const remaining = [zigzag[0], zigzag[2]];
      block.writePoints(remaining);
      expect(block.getPoints()).to.deep.equal(remaining);
      expect(block.getInputTargetBlock('POINTS').itemCount_).to.equal(2);
    });

    it('hides the points and options until opened, and remembers them', function () {
      const block = Blockly.serialization.blocks.append(lineState(), workspace);
      expect(block.getInput('POINTS').isVisible()).to.equal(false);
      expect(block.getInput('LINE_OPTIONS').isVisible()).to.equal(false);

      block.togglePoints_();
      block.toggleDoBlock();
      expect(block.getInput('POINTS').isVisible()).to.equal(true);
      expect(block.getInput('LINE_OPTIONS').isVisible()).to.equal(true);

      const state = Blockly.serialization.blocks.save(block);
      block.dispose();
      const restored = Blockly.serialization.blocks.append(state, workspace);
      expect(restored.getInput('POINTS').isVisible()).to.equal(true);
      expect(restored.getInput('LINE_OPTIONS').isVisible()).to.equal(true);
    });
  });
}

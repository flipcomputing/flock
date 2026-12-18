import { expect } from 'chai';
import * as Blockly from 'blockly';
import { createMeshOnCanvas } from '../ui/addmeshes.js';
import { dispatchBlockEvent, enableBlockHandlers } from '../blocks/blocks.js';
import { meshMap } from '../generators/generators.js';
import {
  colourShade,
  copyColumnDefaults,
  copyCount,
  copyLinkValues,
  copyOffsets,
  copyScale,
  MAX_COPIES,
  NO_LINK,
} from '../api/copies.js';
import { PIE_PALETTE } from '../api/piegeometry.js';
import { registerTable, tableKey } from '../api/tables.js';
import { blockTable } from '../blocks/tableData.js';

const box = { width: 1, height: 2, depth: 3 };

async function pollUntil(predicate, timeout = 3000) {
  const start = Date.now();
  while (!predicate() && Date.now() - start < timeout) {
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return predicate();
}

export function runCopiesTests(flock) {
  describe('api/copies @copies', function () {
    describe('copyOffsets', function () {
      it('puts the template first at no offset', function () {
        for (const layout of ['ROW', 'STACK', 'GRID', 'CIRCLE']) {
          expect(copyOffsets(layout, 4, 1.2, box)[0]).to.deep.equal([0, 0, 0]);
        }
      });

      it('spaces a row by object widths along x', function () {
        const xs = copyOffsets('ROW', 3, 2, box).map(([x, y, z]) => [x, y, z]);
        expect(xs).to.deep.equal([
          [0, 0, 0],
          [2, 0, 0],
          [4, 0, 0],
        ]);
      });

      it('stacks by object heights along y', function () {
        expect(copyOffsets('STACK', 3, 1, box).map(([, y]) => y)).to.deep.equal([0, 2, 4]);
      });

      it('fills a grid a row at a time, going back in z', function () {
        const offsets = copyOffsets('GRID', 5, 1, box, 3);
        expect(offsets).to.deep.equal([
          [0, 0, 0],
          [1, 0, 0],
          [2, 0, 0],
          [0, 0, 3],
          [1, 0, 3],
        ]);
      });

      it('places a circle so neighbours are spacing apart along the curve', function () {
        const offsets = copyOffsets('CIRCLE', 8, 1, box);
        const radius = 8 / (2 * Math.PI);
        for (const [x, y, z] of offsets) {
          expect(Math.hypot(x, z - radius)).to.be.closeTo(radius, 1e-9);
          expect(y).to.equal(0);
        }
      });

      it('clamps the count', function () {
        expect(copyCount(-3)).to.equal(0);
        expect(copyCount(2.7)).to.equal(2);
        expect(copyCount('lots')).to.equal(0);
        expect(copyCount(1e9)).to.equal(MAX_COPIES);
      });
    });

    describe('copyLinkValues', function () {
      const table = (columns, rows, specs = []) => ({ columns, rows, specs });

      it('scales height from zero so the largest is three times as tall', function () {
        const values = copyLinkValues(
          table(['Height'], [[10], [5], [0], ['']]),
          { height: 'Height' },
          4,
          '#ff0000'
        );
        expect(values.map((value) => value.height)).to.deep.equal([3, 1.5, 0.03, undefined]);
      });

      it('scales size from zero by volume so the largest is twice as big', function () {
        const values = copyLinkValues(table(['Pop'], [[1], [2], [8]]), { size: 'pop' }, 3, '');
        expect(values.map((value) => value.size)).to.deep.equal([1, Math.cbrt(0.25) * 2, 2]);
      });

      it('sizes axes in world units when given a scale', function () {
        const values = copyLinkValues(
          table(['H'], [[10], [5], [0], [-2], ['']]),
          { height: 'H', width: 'H' },
          5,
          '',
          { per: 5, size: { x: 2, y: 0.5, z: 1 } }
        );
        expect(values.map((value) => value.height)).to.deep.equal([4, 2, 0.02, 0.02, undefined]);
        expect(values.map((value) => value.width)).to.deep.equal([1, 0.5, 0.005, 0.005, undefined]);
      });

      it('sizes by volume in cubic world units when given a scale', function () {
        const values = copyLinkValues(table(['V'], [[8], [27]]), { size: 'V' }, 2, '', {
          per: 1,
          size: { x: 1, y: 1, z: 1 },
        });
        expect(values[0].size).to.be.closeTo(2, 1e-9);
        expect(values[1].size).to.be.closeTo(3, 1e-9);
      });

      it('uses the same scale for tables with different largest values', function () {
        const units = { per: 10, size: { x: 1, y: 1, z: 1 } };
        const small = copyLinkValues(table(['N'], [[10], [20]]), { height: 'N' }, 2, '', units);
        const big = copyLinkValues(table(['N'], [[20], [40]]), { height: 'N' }, 2, '', units);
        expect(small.map((value) => value.height)).to.deep.equal([1, 2]);
        expect(big.map((value) => value.height)).to.deep.equal([2, 4]);
      });

      it('treats a missing or non-positive scale as auto', function () {
        for (const scale of [null, undefined, '', 0, -1, 'big', NaN, Infinity]) {
          expect(copyScale(scale)).to.equal(null);
        }
        expect(copyScale(2.5)).to.equal(2.5);
        expect(copyScale('4')).to.equal(4);
      });

      it('scales width and depth from zero like height', function () {
        const values = copyLinkValues(
          table(
            ['W', 'D'],
            [
              [4, 1],
              [2, 2],
            ]
          ),
          { width: 'W', depth: 'D' },
          2,
          ''
        );
        expect(values).to.deep.equal([
          { width: 3, depth: 1.5 },
          { width: 1.5, depth: 3 },
        ]);
      });

      it('sets alpha from zero so the highest is solid', function () {
        const values = copyLinkValues(
          table(['Fog'], [[2], [8], [''], [-1]]),
          { alpha: 'Fog' },
          4,
          ''
        );
        expect(values.map((value) => value.alpha)).to.deep.equal([0.25, 1, undefined, 0]);
      });

      it('sets alpha from a percent column as that percentage', function () {
        const values = copyLinkValues(
          table(['Fog'], [[50], [25], [150]], [{ name: 'Fog', type: 'number', format: 'percent' }]),
          { alpha: 'Fog' },
          3,
          ''
        );
        expect(values.map((value) => value.alpha)).to.deep.equal([0.5, 0.25, 1]);
      });

      it('gives each row the texture file for its material and skips the rest', function () {
        const values = copyLinkValues(
          table(['Wall'], [['Bricks'], ['marble.png'], [''], ['cheese']]),
          { material: 'Wall' },
          4,
          ''
        );
        expect(values.map((value) => value.material)).to.deep.equal([
          'bricks.png',
          'marble.png',
          undefined,
          undefined,
        ]);
      });

      it('gives each number a note over two octaves from the lowest to the highest', function () {
        const values = copyLinkValues(
          table(['Temp'], [[-5], [10], [''], [25], ['warm']], [{ name: 'Temp', type: 'number' }]),
          { note: 'Temp' },
          5,
          ''
        );
        expect(values.map((value) => value.note)).to.deep.equal([48, 60, undefined, 72, undefined]);
        const same = copyLinkValues(table(['Temp'], [[3], [3]]), { note: 'Temp' }, 2, '');
        expect(same.map((value) => value.note)).to.deep.equal([60, 60]);
      });

      it('labels each row from its cell, with a box for checkboxes and none when blank', function () {
        const values = copyLinkValues(
          table(
            ['Name', 'Done'],
            [
              [' Oak ', true],
              ['', false],
              [7, ''],
            ]
          ),
          { label: 'Name' },
          3,
          ''
        );
        expect(values.map((value) => value.label)).to.deep.equal([
          { text: 'Oak' },
          undefined,
          { text: '7' },
        ]);
        const boxes = copyLinkValues(table(['Done'], [[true], [false]]), { label: 'Done' }, 2, '');
        expect(boxes.map((value) => value.label)).to.deep.equal([
          { text: '', ticked: true },
          { text: '', ticked: false },
        ]);
      });

      it('shortens long labels without splitting an emoji', function () {
        const long = `${'a'.repeat(29)}👩‍🚀 and more`;
        const values = copyLinkValues(table(['Name'], [[long]]), { label: 'Name' }, 1, '');
        expect(values[0].label).to.deep.equal({ text: `${'a'.repeat(29)}👩‍🚀…` });
      });

      it('ignores height and size for columns that are not numbers', function () {
        const values = copyLinkValues(
          table(['Name'], [['a'], ['b']]),
          { height: 'Name', size: 'Name' },
          2,
          ''
        );
        expect(values).to.deep.equal([{}, {}]);
      });

      it('gives each category a palette colour, in the column type order first', function () {
        const values = copyLinkValues(
          table(
            ['Kind'],
            [['oak'], ['ash'], ['oak'], ['']],
            [{ name: 'Kind', type: 'category', values: ['ash', 'oak'] }]
          ),
          { colour: 'Kind' },
          4,
          ''
        );
        expect(values.map((value) => value.colour)).to.deep.equal([
          PIE_PALETTE[1],
          PIE_PALETTE[0],
          PIE_PALETTE[1],
          undefined,
        ]);
      });

      it('uses colour columns as they are', function () {
        const values = copyLinkValues(table(['C'], [['#00ff00'], ['red']]), { colour: 'C' }, 2, '');
        expect(values.map((value) => value.colour)).to.deep.equal(['#00ff00', 'red']);
      });

      it('shades number colours from light to dark around the base colour', function () {
        const values = copyLinkValues(
          table(['N'], [[0], [5], [10]]),
          { colour: 'N' },
          3,
          '#336699'
        );
        expect(values[0].colour).to.equal(colourShade('#336699', 0));
        expect(values[1].colour).to.equal('#336699');
        expect(values[2].colour).to.equal(colourShade('#336699', 1));
      });

      it('only covers the rows that get copies', function () {
        expect(copyLinkValues(table(['N'], [[1], [2], [3]]), {}, 2, '')).to.have.length(2);
      });

      it('starts height on the first number column', function () {
        expect(
          copyColumnDefaults([
            { name: 'Name', type: 'text' },
            { name: 'Height', type: 'number' },
          ])
        ).to.deep.equal({
          WIDTH: NO_LINK,
          HEIGHT: 'Height',
          DEPTH: NO_LINK,
          SIZE: NO_LINK,
          COLOR: NO_LINK,
          MATERIAL: NO_LINK,
          ALPHA: NO_LINK,
          LABEL: NO_LINK,
          NOTE: NO_LINK,
        });
        expect(copyColumnDefaults([{ name: 'Name', type: 'text' }]).HEIGHT).to.equal(NO_LINK);
      });
    });

    describe('createCopies', function () {
      const created = [];

      afterEach(function () {
        for (const mesh of [...flock.scene.meshes]) {
          if (mesh.metadata?.copiesId?.startsWith('copiesTest')) flock.disposeMesh(mesh);
        }
        created.forEach((id) => flock.dispose(id));
        created.length = 0;
      });

      const colourOf = (mesh) => {
        const { material } = flock._lookTarget(mesh);
        return (material.diffuseColor ?? material.albedoColor).toHexString().toLowerCase();
      };

      const copiesOf = (id) =>
        flock.scene.meshes.filter(
          (m) => m.metadata?.copiesId === id && !m.metadata.lookVisual && !m.isDisposed()
        );

      function makeBox(name) {
        const id = flock.createBox(name, {
          color: '#cc3333',
          width: 1,
          height: 1,
          depth: 1,
          position: [0, 0, 0],
        });
        created.push(id);
        return id;
      }

      it('returns only the collection id', function () {
        const boxId = makeBox('copiesSrc__1');
        const id = flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest1',
          count: 3,
        });
        expect(id).to.equal('copiesTest1');
      });

      it('refuses missing names', function () {
        expect(flock.createCopies({ copiesId: 'copiesTestX' })).to.be.null;
        expect(flock.createCopies({ sourceMeshName: 'a' })).to.be.null;
      });

      it('adds count - 1 copies in a row, keyed to the block', async function () {
        const boxId = makeBox('copiesSrc__2');
        flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest2',
          count: 4,
          spacing: 1.5,
          blockKey: 'copiesBlock2',
        });
        expect(await pollUntil(() => copiesOf('copiesTest2').length === 3)).to.be.true;
        const template = flock.scene.getMeshByName(boxId);
        const xs = copiesOf('copiesTest2')
          .map((m) => flock._getAnchor(m).x - flock._getAnchor(template).x)
          .sort((a, b) => a - b);
        xs.forEach((x, i) => expect(x).to.be.closeTo(1.5 * (i + 1), 1e-6));
        copiesOf('copiesTest2').forEach((m) =>
          expect(m.metadata.blockKey).to.equal('copiesBlock2')
        );
      });

      it('turns each item in place with an already turned template', async function () {
        const boxId = makeBox('copiesSrc__3');
        const template = flock.scene.getMeshByName(boxId);
        template.rotationQuaternion = flock.eulerDegreesToQuat(0, 90, 0);
        template.computeWorldMatrix(true);
        flock.createCopies({ sourceMeshName: boxId, copiesId: 'copiesTest3', count: 3 });
        expect(await pollUntil(() => copiesOf('copiesTest3').length === 2)).to.be.true;
        const start = flock._getAnchor(template);
        for (const copy of copiesOf('copiesTest3')) {
          const at = flock._getAnchor(copy);
          expect(at.z - start.z).to.be.closeTo(0, 1e-5);
          expect(Math.abs(at.x - start.x)).to.be.greaterThan(1);
          const same = flock.BABYLON.Quaternion.Dot(
            copy.absoluteRotationQuaternion,
            template.absoluteRotationQuaternion
          );
          expect(Math.abs(same)).to.be.closeTo(1, 1e-4);
        }
      });

      it('builds a rotated collection turned about its centre', async function () {
        const boxId = makeBox('copiesSrc__38');
        const template = flock.scene.getMeshByName(boxId);
        const id = flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest38',
          count: 3,
          rotation: { x: 0, y: 90, z: 0 },
        });
        expect(await pollUntil(() => flock._collectionExists(id))).to.be.true;
        const turned = flock.BABYLON.Quaternion.Dot(
          template.absoluteRotationQuaternion,
          flock.eulerDegreesToQuat(0, 90, 0)
        );
        expect(Math.abs(turned)).to.be.closeTo(1, 1e-6);
        const centre = [template, ...copiesOf('copiesTest38')]
          .reduce((sum, m) => sum.addInPlace(m.getAbsolutePosition()), new flock.BABYLON.Vector3())
          .scaleInPlace(1 / 3);
        expect(centre.x).to.be.closeTo(1.2, 1e-4);
        expect(centre.z).to.be.closeTo(0, 1e-4);
        const start = flock._getAnchor(template);
        for (const copy of copiesOf('copiesTest38')) {
          const at = flock._getAnchor(copy);
          expect(at.x - start.x).to.be.closeTo(0, 1e-5);
          expect(Math.abs(at.z - start.z)).to.be.greaterThan(1);
          const same = flock.BABYLON.Quaternion.Dot(
            copy.absoluteRotationQuaternion,
            template.absoluteRotationQuaternion
          );
          expect(Math.abs(same)).to.be.closeTo(1, 1e-4);
        }
      });

      it('calls back for every object with its number, template first', async function () {
        const boxId = makeBox('copiesSrc__4');
        const calls = [];
        flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest4',
          count: 4,
          callback: (name, number) => calls.push([name, number]),
        });
        expect(await pollUntil(() => calls.length === 4)).to.be.true;
        expect(calls.map(([, n]) => n).sort()).to.deep.equal([1, 2, 3, 4]);
        expect(calls.find(([, n]) => n === 1)[0]).to.equal(boxId);
        calls.forEach(([name]) => expect(name).to.be.a('string'));
      });

      it('runs then after the first section for each object', async function () {
        const boxId = makeBox('copiesSrc__5');
        const calls = [];
        flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest5',
          count: 3,
          callback: (name, number) => calls.push(['do', number]),
          then: (name, number) => calls.push(['then', number]),
        });
        expect(await pollUntil(() => calls.length === 6)).to.be.true;
        for (const number of [1, 2, 3]) {
          const first = calls.findIndex(([, n]) => n === number);
          expect(calls[first][0]).to.equal('do');
          expect(calls.findIndex(([kind, n]) => kind === 'then' && n === number)).to.be.greaterThan(
            first
          );
        }
      });

      it('keeps the layout when the template’s own first section moves it', async function () {
        const boxId = makeBox('copiesSrc__7');
        flock._rememberConstruction(flock.scene.getMeshByName(boxId), {
          dos: [(name) => flock.positionAt(name, { x: 0, y: 0, z: 0 })],
          thens: [],
        });
        const calls = [];
        flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest7',
          count: 3,
          callback: (name, number) => calls.push(number),
        });
        expect(await pollUntil(() => calls.length === 3)).to.be.true;
        const start = flock._getAnchor(flock.scene.getMeshByName(boxId));
        const xs = copiesOf('copiesTest7')
          .map((m) => flock._getAnchor(m).x - start.x)
          .sort((a, b) => a - b);
        expect(xs[0]).to.be.closeTo(1.2, 1e-6);
        expect(xs[1]).to.be.closeTo(2.4, 1e-6);
      });

      it('disposes the whole collection, template included', async function () {
        const boxId = makeBox('copiesSrc__8');
        const otherId = makeBox('copiesOther__8');
        const id = flock.createCopies({ sourceMeshName: boxId, copiesId: 'copiesTest8', count: 3 });
        expect(await pollUntil(() => copiesOf('copiesTest8').length === 2)).to.be.true;
        flock.dispose(id);
        expect(copiesOf('copiesTest8')).to.have.length(0);
        expect(flock.scene.getMeshByName(boxId)).to.be.null;
        expect(flock.scene.getMeshByName(otherId)).to.not.be.null;
      });

      it('disposes a collection that is still being made', async function () {
        const boxId = makeBox('copiesSrc__9');
        const id = flock.createCopies({ sourceMeshName: boxId, copiesId: 'copiesTest9', count: 4 });
        flock.dispose(id);
        expect(await pollUntil(() => !flock.scene.getMeshByName(boxId))).to.be.true;
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(copiesOf('copiesTest9')).to.have.length(0);
      });

      it('still disposes the copies after the template was disposed on its own', async function () {
        const boxId = makeBox('copiesSrc__11');
        const id = flock.createCopies({ sourceMeshName: boxId, copiesId: 'copiesTest11', count: 3 });
        expect(await pollUntil(() => copiesOf('copiesTest11').length === 2)).to.be.true;
        flock.dispose(boxId);
        flock.dispose(id);
        expect(copiesOf('copiesTest11')).to.have.length(0);
      });

      it('keeps the copies it has when the count changes', async function () {
        const boxId = makeBox('copiesSrc__recount');
        flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTestRecount',
          count: 3,
          blockKey: 'copiesTestRecountKey',
        });
        expect(await pollUntil(() => copiesOf('copiesTestRecount').length === 2)).to.be.true;
        const [second] = copiesOf('copiesTestRecount').sort((a, b) => a.position.x - b.position.x);
        expect(flock._recountCollection('copiesTestRecountKey', 2)).to.be.true;
        expect(copiesOf('copiesTestRecount')).to.deep.equal([second]);
        expect(flock._recountCollection('copiesTestRecountKey', 4)).to.be.true;
        expect(await pollUntil(() => copiesOf('copiesTestRecount').length === 3)).to.be.true;
        expect(copiesOf('copiesTestRecount')).to.include(second);
      });

      it('runs the first item once when the count goes up from zero', async function () {
        const boxId = makeBox('copiesSrc__fromzero');
        const numbers = [];
        flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTestFromZero',
          count: 0,
          blockKey: 'copiesTestFromZeroKey',
          callback: (name, number) => numbers.push(number),
        });
        expect(await pollUntil(() => flock._collectionExists('copiesTestFromZero'))).to.be.true;
        expect(flock._recountCollection('copiesTestFromZeroKey', 2)).to.be.true;
        expect(await pollUntil(() => numbers.length === 2)).to.be.true;
        flock._recountCollection('copiesTestFromZeroKey', 0);
        flock._recountCollection('copiesTestFromZeroKey', 2);
        expect(await pollUntil(() => numbers.length === 3)).to.be.true;
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(numbers.sort()).to.deep.equal([1, 2, 2]);
      });

      it('stops every run that shares a collection id', async function () {
        const firstId = makeBox('copiesSrc__12');
        const secondId = makeBox('copiesSrc__13');
        flock.createCopies({ sourceMeshName: firstId, copiesId: 'copiesTest12', count: 3 });
        const id = flock.createCopies({
          sourceMeshName: secondId,
          copiesId: 'copiesTest12',
          count: 3,
        });
        flock.dispose(id);
        expect(
          await pollUntil(
            () => !flock.scene.getMeshByName(firstId) && !flock.scene.getMeshByName(secondId)
          )
        ).to.be.true;
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(copiesOf('copiesTest12')).to.have.length(0);
      });

      it('forgets a run whose template was disposed, so the count can still change', async function () {
        const firstId = makeBox('copiesSrc__gone1');
        const secondId = makeBox('copiesSrc__gone2');
        const options = { copiesId: 'copiesTestGone', count: 2, blockKey: 'copiesTestGoneKey' };
        flock.createCopies({ ...options, sourceMeshName: firstId });
        flock.createCopies({ ...options, sourceMeshName: secondId, count: 1 });
        expect(await pollUntil(() => flock._collectionExists('copiesTestGone'))).to.be.true;
        flock.disposeMesh(flock.scene.getMeshByName(secondId));
        const moved = () => flock._collectionTemplate('copiesTestGone') === firstId;
        expect(await pollUntil(moved)).to.be.true;
        expect(flock._recountCollection('copiesTestGoneKey', 3)).to.be.true;
        flock._disposeCollection('copiesTestGone');
      });

      it('exists once every item is in the scene, and not after dispose', async function () {
        const boxId = makeBox('copiesSrc__14');
        const id = flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest14',
          count: 4,
        });
        expect(flock.meshExists(id)).to.be.false;
        expect(await pollUntil(() => flock.meshExists(id))).to.be.true;
        expect(copiesOf('copiesTest14')).to.have.length(3);
        flock.dispose(id);
        expect(flock.meshExists(id)).to.be.false;
      });

      it('exists when an item was disposed in its first section', async function () {
        const boxId = makeBox('copiesSrc__15');
        const id = flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest15',
          count: 3,
          callback: (name, number) => {
            if (number === 2) flock.dispose(name);
          },
        });
        expect(await pollUntil(() => flock.meshExists(id))).to.be.true;
      });

      async function makeCollection(name, copiesId, options = {}) {
        const boxId = makeBox(name);
        const id = flock.createCopies({ sourceMeshName: boxId, copiesId, count: 3, ...options });
        expect(await pollUntil(() => flock.meshExists(id))).to.be.true;
        const template = flock.scene.getMeshByName(boxId);
        const items = () => [template, ...copiesOf(copiesId)];
        return { id, boxId, template, items };
      }

      const nextFrame = () =>
        new Promise((resolve) => flock.scene.onAfterRenderObservable.addOnce(() => resolve()));

      async function frames(count = 3) {
        for (let i = 0; i < count; i++) await nextFrame();
      }

      function offsetsFrom(template, meshes) {
        const start = template.getAbsolutePosition();
        return meshes
          .map((m) => m.getAbsolutePosition().subtract(start))
          .sort((a, b) => a.length() - b.length());
      }

      it('hides and shows every item through the collection', async function () {
        const { id, items } = await makeCollection('copiesSrc__16', 'copiesTest16');
        await flock.hide(id);
        await frames();
        items().forEach((m) => expect(flock._isShown(m), m.name).to.be.false);
        await flock.show(id);
        await frames();
        items().forEach((m) => expect(flock._isShown(m), m.name).to.be.true);
      });

      it('colours every item through the collection', async function () {
        const { id, items } = await makeCollection('copiesSrc__17', 'copiesTest17');
        await flock.changeColor(id, { color: '#3366cc' });
        items().forEach((m) => expect(colourOf(m), m.name).to.equal('#3366cc'));
      });

      it('keeps an item colour set in its first section', async function () {
        const { id, template } = await makeCollection('copiesSrc__18', 'copiesTest18', {
          callback: (name, number) =>
            number === 2 ? flock.changeColor(name, { color: '#33cc33' }) : null,
        });
        await pollUntil(() => copiesOf('copiesTest18').some((m) => colourOf(m) === '#33cc33'));
        await flock.changeColor(id, { color: '#3366cc' });
        const colours = copiesOf('copiesTest18').map(colourOf).sort();
        expect(colours).to.deep.equal(['#3366cc', '#33cc33']);
        expect(colourOf(template)).to.equal('#3366cc');
      });

      it('sets the physics type of every item through the collection', async function () {
        const { id, items } = await makeCollection('copiesSrc__19', 'copiesTest19');
        await flock.setPhysics(id, 'ANIMATED');
        items().forEach((m) =>
          expect(m.physics?.getMotionType(), m.name).to.equal(
            flock.BABYLON.PhysicsMotionType.ANIMATED
          )
        );
      });

      it('moves the whole layout with the template', async function () {
        const { id, template } = await makeCollection('copiesSrc__20', 'copiesTest20');
        const before = offsetsFrom(template, copiesOf('copiesTest20'));
        await flock.positionAt(id, { x: 5, y: 2, z: -3 });
        await frames();
        const after = offsetsFrom(template, copiesOf('copiesTest20'));
        after.forEach((v, i) => expect(v.subtract(before[i]).length()).to.be.below(1e-4));
      });

      it('turns the whole layout with the template', async function () {
        const { id, template } = await makeCollection('copiesSrc__21', 'copiesTest21');
        await flock.rotateTo(id, { x: 0, y: 90, z: 0 });
        await frames();
        const [first, second] = offsetsFrom(template, copiesOf('copiesTest21'));
        expect(Math.abs(first.x)).to.be.below(1e-4);
        expect(Math.abs(first.z)).to.be.closeTo(1.2, 1e-4);
        expect(Math.abs(second.z)).to.be.closeTo(2.4, 1e-4);
        for (const copy of copiesOf('copiesTest21')) {
          const turned = flock.BABYLON.Quaternion.Dot(
            copy.absoluteRotationQuaternion,
            template.absoluteRotationQuaternion
          );
          expect(Math.abs(turned)).to.be.closeTo(1, 1e-4);
        }
      });

      it('turns the whole layout of a model template', async function () {
        this.timeout(20000);
        const modelId = flock.createObject({
          modelName: 'tree.glb',
          modelId: 'copiesModel__28',
          position: { x: 0, y: 0, z: 0 },
        });
        created.push(modelId);
        const id = flock.createCopies({
          sourceMeshName: modelId,
          copiesId: 'copiesTest28',
          count: 3,
        });
        expect(await pollUntil(() => flock.meshExists(id), 15000)).to.be.true;
        const template = flock.scene.getMeshByName(modelId);
        const before = offsetsFrom(template, copiesOf('copiesTest28'));
        await flock.rotateTo(id, { x: 0, y: 90, z: 0 });
        await frames();
        const after = offsetsFrom(template, copiesOf('copiesTest28'));
        after.forEach((v, i) => {
          expect(v.length()).to.be.closeTo(before[i].length(), 1e-3);
          expect(Math.abs(v.x), 'turned off the x axis').to.be.below(1e-3);
        });
      });

      function centreOf(meshes) {
        const sum = new flock.BABYLON.Vector3();
        meshes.forEach((m) => sum.addInPlace(m.getAbsolutePosition()));
        return sum.scaleInPlace(1 / meshes.length);
      }

      it('turns the collection about its centre', async function () {
        const { id, items } = await makeCollection('copiesSrc__36', 'copiesTest36');
        const before = centreOf(items());
        await flock.rotateTo(id, { x: 0, y: 90, z: 0 });
        await flock.rotate(id, { x: 30, y: 0, z: 0 });
        await frames();
        expect(centreOf(items()).subtract(before).length()).to.be.below(1e-4);
      });

      it('turns the template’s own rotation in place, not the layout', async function () {
        const { template } = await makeCollection('copiesSrc__39', 'copiesTest39');
        const before = offsetsFrom(template, copiesOf('copiesTest39'));
        await flock.rotateTo(template.name, { x: 0, y: 90, z: 0 });
        await frames();
        const after = offsetsFrom(template, copiesOf('copiesTest39'));
        after.forEach((v, i) => expect(v.subtract(before[i]).length()).to.be.below(1e-4));
      });

      it('turns the collection block’s templates about their centre', async function () {
        const { items } = await makeCollection('copiesSrc__40', 'copiesTest40', {
          blockKey: 'copiesTest40Key',
        });
        const template = items()[0];
        const before = centreOf(items());
        flock._turnCollectionTo('copiesTest40Key', { x: 0, y: 90, z: 0 });
        await frames();
        expect(centreOf(items()).subtract(before).length()).to.be.below(1e-4);
        const [first] = offsetsFrom(template, copiesOf('copiesTest40'));
        expect(Math.abs(first.x)).to.be.below(1e-4);
      });

      it('shows edits the template as its own block places it', async function () {
        const { template } = await makeCollection('copiesSrc__41', 'copiesTest41', {
          blockKey: 'copiesTest41Key',
        });
        template.metadata.blockKey = 'copiesTest41Box';
        const home = template.getAbsolutePosition().clone();
        flock._turnCollectionTo('copiesTest41Key', { x: 0, y: 90, z: 0 });
        const turned = template.getAbsolutePosition().clone();
        expect(turned.subtract(home).length()).to.be.greaterThan(1);
        const seen = flock._whileUnturned('copiesTest41Box', () => ({
          at: template.getAbsolutePosition().clone(),
          rotation: template.absoluteRotationQuaternion.clone(),
        }));
        expect(seen.at.subtract(home).length()).to.be.below(1e-4);
        expect(Math.abs(seen.rotation.w)).to.be.closeTo(1, 1e-6);
        expect(template.getAbsolutePosition().subtract(turned).length()).to.be.below(1e-4);
      });

      it('recounts a turned collection as a fresh build would place it', async function () {
        const rotation = { x: 0, y: 90, z: 0 };
        const { template } = await makeCollection('copiesSrc__42', 'copiesTest42', {
          blockKey: 'copiesTest42Key',
          rotation,
        });
        expect(flock._recountCollection('copiesTest42Key', 4)).to.be.true;
        expect(await pollUntil(() => copiesOf('copiesTest42').length === 3)).to.be.true;
        await frames(5);
        const fresh = await makeCollection('copiesSrc__43', 'copiesTest43', {
          count: 4,
          rotation,
        });
        await frames();
        const recounted = offsetsFrom(template, copiesOf('copiesTest42'));
        const built = offsetsFrom(fresh.template, copiesOf('copiesTest43'));
        recounted.forEach((v, i) => expect(v.subtract(built[i]).length()).to.be.below(1e-4));
        const shift = template.getAbsolutePosition().subtract(fresh.template.getAbsolutePosition());
        expect(shift.length()).to.be.below(1e-4);
      });

      it('keeps the centre through an animated turn', async function () {
        const { id, items } = await makeCollection('copiesSrc__37', 'copiesTest37', {
          layout: 'CIRCLE',
        });
        const before = centreOf(items());
        await flock.rotateAnim(id, { x: 0, y: 120, z: 0, duration: 0.2 });
        await frames();
        expect(centreOf(items()).subtract(before).length()).to.be.below(1e-4);
      });

      it('keeps every item turning with the template through a gradual turn', async function () {
        const { template, items } = await makeCollection('copiesSrc__35', 'copiesTest35');
        for (let degrees = 5; degrees <= 45; degrees += 5) {
          template.rotationQuaternion = flock.eulerDegreesToQuat(degrees, 0, 0);
          await frames(2);
        }
        const target = flock.eulerDegreesToQuat(45, 0, 0);
        items().forEach((mesh) => {
          mesh.computeWorldMatrix(true);
          const q = mesh.absoluteRotationQuaternion;
          const match = Math.abs(flock.BABYLON.Quaternion.Dot(q, target)) / q.length();
          expect(match, mesh.name).to.be.closeTo(1, 1e-6);
        });
      });

      it('spaces the layout by the template’s new size', async function () {
        const { id, template } = await makeCollection('copiesSrc__22', 'copiesTest22');
        await flock.resize(id, { width: 2 });
        await frames();
        const [first, second] = offsetsFrom(template, copiesOf('copiesTest22'));
        expect(first.x).to.be.closeTo(2.4, 1e-4);
        expect(second.x).to.be.closeTo(4.8, 1e-4);
        copiesOf('copiesTest22').forEach((m) =>
          expect(m.scaling.asArray()).to.deep.equal(template.scaling.asArray())
        );
      });

      it('respaces the layout when the template’s own shape gets wider', async function () {
        const { template } = await makeCollection('copiesSrc__26', 'copiesTest26');
        const kind = flock.BABYLON.VertexBuffer.PositionKind;
        const positions = template.getVerticesData(kind).map((v, i) => (i % 3 === 0 ? v * 2 : v));
        template.setVerticesData(kind, positions);
        template.refreshBoundingInfo();
        await frames();
        const [first, second] = offsetsFrom(template, copiesOf('copiesTest26'));
        expect(first.x).to.be.closeTo(2.4, 1e-4);
        expect(second.x).to.be.closeTo(4.8, 1e-4);
      });

      it('lets a dynamic item go free of the layout', async function () {
        const { id, template } = await makeCollection('copiesSrc__23', 'copiesTest23', {
          callback: (name, number) => (number === 2 ? flock.setPhysics(name, 'DYNAMIC') : null),
        });
        const free = copiesOf('copiesTest23').find(
          (m) => m.physics?.getMotionType() === flock.BABYLON.PhysicsMotionType.DYNAMIC
        );
        expect(free).to.exist;
        const freeAt = free.getAbsolutePosition().clone();
        const held = copiesOf('copiesTest23').find((m) => m !== free);
        await flock.setPhysics(id, 'STATIC');
        await flock.positionAt(id, { x: 0, y: 20, z: 0 });
        await frames();
        expect(free.getAbsolutePosition().y).to.be.at.most(freeAt.y + 1e-4);
        expect(held.getAbsolutePosition().y - template.getAbsolutePosition().y).to.be.closeTo(
          0,
          1e-4
        );
      });

      it('stacks a flat template without changing the shared axes', async function () {
        const planeId = flock.createPlane('copiesPlane__24', {
          color: '#cc3333',
          width: 1,
          height: 1,
          position: [0, 0, 0],
        });
        created.push(planeId);
        const id = flock.createCopies({
          sourceMeshName: planeId,
          copiesId: 'copiesTest24',
          count: 3,
          layout: 'GRID',
          perRow: 1,
        });
        expect(await pollUntil(() => flock.meshExists(id))).to.be.true;
        await frames();
        expect(flock.BABYLON.Axis.X.asArray()).to.deep.equal([1, 0, 0]);
        expect(flock.BABYLON.Axis.Y.asArray()).to.deep.equal([0, 1, 0]);
        expect(flock.BABYLON.Axis.Z.asArray()).to.deep.equal([0, 0, 1]);
      });

      it('keeps a moving item dynamic when the collection physics changes', async function () {
        const { id } = await makeCollection('copiesSrc__25', 'copiesTest25');
        const [moving, other] = copiesOf('copiesTest25');
        flock.setSpeed(moving.name, 'forward', 1);
        await flock.setPhysics(id, 'STATIC');
        const { DYNAMIC, STATIC } = flock.BABYLON.PhysicsMotionType;
        expect(moving.physics.getMotionType()).to.equal(DYNAMIC);
        expect(other.physics.getMotionType()).to.equal(STATIC);
        flock.setSpeed(moving.name, 'all', 0);
      });

      it('lets one item be disposed without touching the rest', async function () {
        const boxId = makeBox('copiesSrc__10');
        flock.createCopies({
          sourceMeshName: boxId,
          copiesId: 'copiesTest10',
          count: 3,
          callback: (name, number) => {
            if (number === 2) flock.dispose(name);
          },
        });
        expect(await pollUntil(() => copiesOf('copiesTest10').length === 1)).to.be.true;
        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(copiesOf('copiesTest10')).to.have.length(1);
        expect(flock.scene.getMeshByName(boxId)).to.not.be.null;
      });

      it('copies look like the template', async function () {
        const boxId = makeBox('copiesSrc__6');
        flock.createCopies({ sourceMeshName: boxId, copiesId: 'copiesTest6', count: 3 });
        expect(await pollUntil(() => copiesOf('copiesTest6').length === 2)).to.be.true;
        const template = flock.scene.getMeshByName(boxId);
        for (const copy of copiesOf('copiesTest6')) {
          expect(colourOf(copy)).to.equal(colourOf(template));
          expect(copy.scaling.asArray()).to.deep.equal(template.scaling.asArray());
        }
      });

      describe('from a table', function () {
        const tables = [];
        afterEach(function () {
          tables.forEach((name) => flock.tables?.delete(name));
          tables.length = 0;
        });

        function makeTable(name, rows) {
          tables.push(name);
          flock.createTable(name, ['Name', 'Height', 'Kind'], rows, {
            Height: { type: 'number' },
          });
          return name;
        }

        const bottomOf = (mesh) => flock.getEffectiveWorldBounds(mesh).min.y;

        it('makes one item per row with heights from the column', async function () {
          const boxId = makeBox('copiesSrc__t1');
          const table = makeTable('copiesTable1', [
            ['a', 4, 'x'],
            ['b', 2, 'y'],
            ['c', 1, 'x'],
          ]);
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: 'copiesTestT1',
            table,
            links: { height: 'Height', size: NO_LINK, colour: 'Kind' },
          });
          expect(await pollUntil(() => copiesOf('copiesTestT1').length === 2)).to.be.true;
          const template = flock.scene.getMeshByName(boxId);
          await pollUntil(() => copiesOf('copiesTestT1').every((m) => m.scaling.y < 3));
          const items = [template, ...copiesOf('copiesTestT1')].sort(
            (a, b) => flock._getAnchor(a).x - flock._getAnchor(b).x
          );
          expect(items.map((m) => m.scaling.y)).to.deep.equal([3, 1.5, 0.75]);
          await new Promise((resolve) => requestAnimationFrame(resolve));
          for (const item of items) expect(bottomOf(item)).to.be.closeTo(bottomOf(template), 1e-4);
          expect(colourOf(items[0])).to.equal(colourOf(items[2]));
          expect(colourOf(items[0])).to.not.equal(colourOf(items[1]));
        });

        it('leaves no scene or template watchers behind once disposed', async function () {
          const tick = () => new Promise((resolve) => setTimeout(resolve, 0));
          const boxId = makeBox('copiesSrc__watch');
          const template = flock.scene.getMeshByName(boxId);
          await tick();
          const sceneWatchers = flock.scene.onDisposeObservable.observers.length;
          const templateWatchers = () => template.onDisposeObservable.observers.length;
          const before = templateWatchers();
          const table = makeTable('copiesTableWatch', [
            ['a', 4, 'x'],
            ['b', 2, 'y'],
          ]);
          const options = { sourceMeshName: boxId, copiesId: 'copiesTestWatch', table };
          flock.createCopies({ ...options, links: { height: 'Height' } });
          expect(await pollUntil(() => flock._collectionExists('copiesTestWatch'))).to.be.true;
          flock.createCopies({ ...options, links: { colour: 'Kind' } });
          expect(await pollUntil(() => flock._collectionExists('copiesTestWatch'))).to.be.true;
          await tick();
          expect(templateWatchers()).to.equal(before + 3);
          flock._disposeCollection('copiesTestWatch');
          await tick();
          expect(flock.scene.onDisposeObservable.observers.length).to.equal(sceneWatchers);
        });

        it('applies a percent alpha column when it is linked later', async function () {
          const boxId = makeBox('copiesSrc__alpha');
          tables.push('copiesTableAlpha');
          flock.createTable(
            'copiesTableAlpha',
            ['Name', 'Height', 'Fog'],
            [
              ['a', 4, '50%'],
              ['b', 2, '25%'],
            ],
            { Height: { type: 'number' }, Fog: { type: 'number', format: 'percent' } }
          );
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: 'copiesTestAlpha',
            table: 'copiesTableAlpha',
            links: { height: 'Height' },
            blockKey: 'copiesTestAlphaKey',
          });
          expect(await pollUntil(() => copiesOf('copiesTestAlpha').length === 1)).to.be.true;
          const template = flock.scene.getMeshByName(boxId);
          const [copy] = copiesOf('copiesTestAlpha');
          expect(flock._relinkCollection('copiesTestAlphaKey', { height: 'Height', alpha: 'Fog' }))
            .to.be.true;
          const slotAlpha = (mesh) =>
            flock.getColorSlots(mesh, { includeInstances: false })[0]?.mesh.material?.alpha;
          const alphas = () => [template, copy].map(slotAlpha);
          await pollUntil(() => alphas()[1] === 0.25);
          expect(alphas()).to.deep.equal([0.5, 0.25]);
          flock._relinkCollection('copiesTestAlphaKey', { height: 'Height' });
          await pollUntil(() => alphas()[0] === 1);
          expect(alphas()).to.deep.equal([1, 1]);
        });

        async function linkedScales(id, links, layout = 'ROW', scale = null) {
          const boxId = makeBox(`copiesSrc__${id}`);
          const table = makeTable(`copiesTable${id}`, [
            ['a', 4, 'x'],
            ['b', 2, 'x'],
          ]);
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: id,
            table,
            links,
            layout,
            scale,
            blockKey: `${id}Key`,
          });
          expect(await pollUntil(() => copiesOf(id).length === 1)).to.be.true;
          const template = flock.scene.getMeshByName(boxId);
          const [copy] = copiesOf(id);
          await pollUntil(() => copy.scaling.x !== 1 || copy.scaling.y !== 1);
          return { template, copy, scales: [template, copy].map((m) => m.scaling.asArray()) };
        }

        it('scales each linked axis from zero', async function () {
          const { template, copy, scales } = await linkedScales(
            'copiesTestWidth',
            { width: 'Height' },
            'STACK'
          );
          expect(scales).to.deep.equal([
            [3, 1, 1],
            [1.5, 1, 1],
          ]);
          const x = (mesh) => mesh.getAbsolutePosition().x;
          expect(x(copy)).to.be.closeTo(x(template), 1e-4);
          expect(copy.getAbsolutePosition().y).to.be.greaterThan(template.getAbsolutePosition().y);
        });

        it('scales size evenly by volume from zero', async function () {
          const { scales } = await linkedScales('copiesTestSize', { size: 'Height' });
          const half = Math.cbrt(0.5) * 2;
          expect(scales[0]).to.deep.equal([2, 2, 2]);
          for (const value of scales[1]) expect(value).to.be.closeTo(half, 1e-6);
        });

        it('sizes linked axes in world units with a scale', async function () {
          const { template, copy, scales } = await linkedScales(
            'copiesTestUnits',
            { height: 'Height' },
            'ROW',
            1
          );
          expect(scales).to.deep.equal([
            [1, 4, 1],
            [1, 2, 1],
          ]);
          const tall = (mesh) => {
            const { min, max } = flock.getEffectiveWorldBounds(mesh);
            return max.y - min.y;
          };
          expect(tall(template)).to.be.closeTo(4, 1e-4);
          expect(tall(copy)).to.be.closeTo(2, 1e-4);
          expect(flock._relinkCollection('copiesTestUnitsKey', { height: 'Height' }, 4)).to.be.true;
          expect(tall(template)).to.be.closeTo(1, 1e-4);
          expect(tall(copy)).to.be.closeTo(0.5, 1e-4);
          flock._relinkCollection('copiesTestUnitsKey', { height: 'Height' });
          expect(template.scaling.y).to.equal(3);
        });

        for (const pivot of ['MIN', 'MAX', 'CENTER']) {
          it(`sizes in world units with the template pivot at ${pivot}`, async function () {
            const id = `copiesTestPivot${pivot}`;
            const boxId = makeBox(`copiesSrc__${id}`);
            await flock.setPivot(boxId, { x: 'CENTER', y: pivot, z: 'CENTER' });
            const template = flock.scene.getMeshByName(boxId);
            const bottomBefore = bottomOf(template);
            const table = makeTable(`copiesTable${id}`, [
              ['a', 4, 'x'],
              ['b', 2, 'x'],
            ]);
            flock.createCopies({
              sourceMeshName: boxId,
              copiesId: id,
              table,
              links: { height: 'Height' },
              scale: 1,
              blockKey: `${id}Key`,
            });
            expect(await pollUntil(() => copiesOf(id).length === 1)).to.be.true;
            const [copy] = copiesOf(id);
            const tall = (mesh) => {
              mesh.computeWorldMatrix(true);
              const { min, max } = flock.getEffectiveWorldBounds(mesh);
              return max.y - min.y;
            };
            await pollUntil(() => Math.abs(tall(copy) - 2) < 1e-3, 1500);
            expect([tall(template), tall(copy)].map((h) => +h.toFixed(4))).to.deep.equal([4, 2]);
            expect(bottomOf(template)).to.be.closeTo(bottomBefore, 1e-3);
            expect(bottomOf(copy)).to.be.closeTo(bottomBefore, 1e-3);
            flock._relinkCollection(`${id}Key`, { height: 'Height' }, 4);
            expect([tall(template), tall(copy)].map((h) => +h.toFixed(4))).to.deep.equal([1, 0.5]);
            expect(bottomOf(template)).to.be.closeTo(bottomBefore, 1e-3);
            expect(bottomOf(copy)).to.be.closeTo(bottomBefore, 1e-3);
          });
        }

        it('sizes in world units inside a scaled parent', async function () {
          const parentId = makeBox('copiesSrc__unitsParent');
          const boxId = makeBox('copiesSrc__unitsChild');
          const parent = flock.scene.getMeshByName(parentId);
          parent.scaling.set(2, 2, 2);
          parent.computeWorldMatrix(true);
          await flock.setParent(parentId, boxId);
          const table = makeTable('copiesTableUnitsParent', [
            ['a', 4, 'x'],
            ['b', 2, 'x'],
          ]);
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: 'copiesTestUnitsParent',
            table,
            links: { height: 'Height' },
            scale: 1,
            blockKey: 'copiesTestUnitsParentKey',
          });
          expect(await pollUntil(() => copiesOf('copiesTestUnitsParent').length === 1)).to.be.true;
          const template = flock.scene.getMeshByName(boxId);
          const tall = (mesh) => {
            mesh.computeWorldMatrix(true);
            const { min, max } = flock.getEffectiveWorldBounds(mesh);
            return max.y - min.y;
          };
          await pollUntil(() => Math.abs(tall(template) - 4) < 1e-3, 1200);
          expect(tall(template)).to.be.closeTo(4, 1e-3);
          flock._relinkCollection('copiesTestUnitsParentKey', { height: 'Height' }, 2);
          expect(tall(template)).to.be.closeTo(2, 1e-3);
        });

        it('changes links on the items it already made', async function () {
          const { template, copy } = await linkedScales('copiesTestRelink', { height: 'Height' });
          copy.metadata.marked = true;
          expect(flock._relinkCollection('copiesTestRelinkKey', { size: 'Height' })).to.be.true;
          expect(copiesOf('copiesTestRelink')).to.deep.equal([copy]);
          expect(copy.metadata.marked).to.be.true;
          expect(template.scaling.asArray()).to.deep.equal([2, 2, 2]);
          flock._relinkCollection('copiesTestRelinkKey', {});
          expect([template, copy].map((m) => m.scaling.asArray())).to.deep.equal([
            [1, 1, 1],
            [1, 1, 1],
          ]);
        });

        it('follows rows being added, changed and deleted', async function () {
          const boxId = makeBox('copiesSrc__t2');
          const table = makeTable('copiesTable2', [
            ['a', 2, 'x'],
            ['b', 1, 'x'],
          ]);
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: 'copiesTestT2',
            table,
            links: { height: 'Height' },
          });
          expect(await pollUntil(() => copiesOf('copiesTestT2').length === 1)).to.be.true;
          flock.addTableRow(table, ['c', 4, 'x']);
          expect(await pollUntil(() => copiesOf('copiesTestT2').length === 2)).to.be.true;
          const template = flock.scene.getMeshByName(boxId);
          expect(await pollUntil(() => template.scaling.y === 1.5)).to.be.true;
          flock.setTableValue(table, 1, 'Height', 8);
          expect(await pollUntil(() => template.scaling.y === 3)).to.be.true;
          flock.deleteTableRow(table, 3);
          flock.deleteTableRow(table, 2);
          expect(await pollUntil(() => copiesOf('copiesTestT2').length === 0)).to.be.true;
          flock.deleteAllTableRows(table);
          expect(await pollUntil(() => template.scaling.y === 1)).to.be.true;
        });

        it('plays the note of the item that is tapped, until the link is removed', async function () {
          const boxId = makeBox('copiesSrc__note');
          const table = makeTable('copiesTableNote', [
            ['a', 4, 'x'],
            ['b', 2, 'x'],
          ]);
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: 'copiesTestNote',
            table,
            links: { note: 'Height' },
            blockKey: 'copiesTestNoteKey',
          });
          expect(await pollUntil(() => copiesOf('copiesTestNote').length === 1)).to.be.true;
          const template = flock.scene.getMeshByName(boxId);
          const [copy] = copiesOf('copiesTestNote');
          const played = [];
          const playTapNote = flock._playTapNote;
          flock._playTapNote = (note, beats) => played.push([note, beats]);
          const { PointerEventTypes } = flock.BABYLON;
          const tap = (mesh) =>
            flock.scene.onPointerObservable.notifyObservers(
              { type: PointerEventTypes.POINTERTAP, pickInfo: { hit: true, pickedMesh: mesh } },
              PointerEventTypes.POINTERTAP
            );
          try {
            tap(copy);
            tap(template);
            flock._relinkCollection('copiesTestNoteKey', {});
            tap(copy);
          } finally {
            flock._playTapNote = playTapNote;
          }
          expect(played).to.deep.equal([
            [48, 0.5],
            [72, 0.5],
          ]);
        });

        it('passes each item its row', async function () {
          const boxId = makeBox('copiesSrc__t3');
          const table = makeTable('copiesTable3', [
            ['a', 1, 'x'],
            ['b', 2, 'y'],
          ]);
          const seen = [];
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: 'copiesTestT3',
            table,
            links: {},
            callback: (name, number, row) => {
              seen.push([number, flock.getRowValue(row, 'Name')]);
            },
          });
          expect(await pollUntil(() => seen.length === 2)).to.be.true;
          expect(seen.sort()).to.deep.equal([
            [1, 'a'],
            [2, 'b'],
          ]);
        });

        it('puts the template back when the collection is released', async function () {
          const boxId = makeBox('copiesSrc__t4');
          const table = makeTable('copiesTable4', [['a', 5, 'x']]);
          flock.createCopies({
            sourceMeshName: boxId,
            copiesId: 'copiesTestT4',
            table,
            blockKey: 'copiesBlockT4',
            links: { height: 'Height' },
          });
          const template = flock.scene.getMeshByName(boxId);
          expect(await pollUntil(() => template.scaling.y === 3)).to.be.true;
          const bottom = bottomOf(template);
          flock._releaseCollection('copiesBlockT4');
          expect(template.scaling.y).to.equal(1);
          expect(bottomOf(template)).to.be.closeTo(bottom, 1e-4);
          flock.addTableRow(table, ['b', 1, 'x']);
          await new Promise((resolve) => setTimeout(resolve, 300));
          expect(copiesOf('copiesTestT4')).to.have.length(0);
        });
      });
    });

    describe('table collection block in the editor', function () {
      this.timeout(10000);
      let ws;
      let ownWorkspace = null;
      let startBlock;
      let dispatch;
      let otherTable = null;
      const number = (n) => ({ shadow: { type: 'math_number', fields: { NUM: n } } });
      const copiesId = 'scaleForest';
      const copiesOf = (id) =>
        flock.scene.meshes.filter(
          (m) => m.metadata?.copiesId === id && !m.metadata.lookVisual && !m.isDisposed()
        );

      function withHeadlessBlocks(fn) {
        const stubs = ['initSvg', 'render'].filter((name) => !Blockly.Block.prototype[name]);
        stubs.forEach((name) => (Blockly.Block.prototype[name] = function () {}));
        try {
          return fn();
        } finally {
          stubs.forEach((name) => delete Blockly.Block.prototype[name]);
        }
      }

      before(function () {
        if (Blockly.common?.setMainWorkspace && !Blockly.getMainWorkspace()) {
          ownWorkspace = new Blockly.Workspace();
          Blockly.common.setMainWorkspace(ownWorkspace);
        }
        ws = Blockly.getMainWorkspace();
        enableBlockHandlers(ws);
      });

      after(function () {
        ownWorkspace?.dispose();
      });

      beforeEach(function () {
        flock.createTable('scaleTrees', ['Name', 'Height'], [['a', 4], ['b', 2]], {
          Height: { type: 'number' },
        });
        startBlock = null;
      });

      afterEach(function () {
        if (dispatch) ws.removeChangeListener(dispatch);
        dispatch = null;
        flock._disposeCollection(copiesId);
        const box = startBlock?.getInputTargetBlock('DO');
        if (box) {
          flock.scene.meshes
            .filter((m) => m.metadata?.blockKey === box.id && !m.isDisposed())
            .forEach((m) => flock.disposeMesh(m));
          delete meshMap[box.id];
          delete meshMap[box.getNextBlock()?.id];
        }
        Blockly.Events.disable();
        try {
          startBlock?.dispose(false);
          otherTable?.dispose(false);
          otherTable = null;
          for (const id of ['v_scaleBox', 'v_scaleForest', 'v_scaleTrees', 'v_scaleTrees2', 'v_scaleAmount']) {
            if (ws.getVariableById(id)) ws.deleteVariableById(id);
          }
        } finally {
          Blockly.Events.enable();
        }
        flock.tables?.delete('scaleTrees');
        flock.tables?.delete('scaleTrees2');
      });

      async function buildInEditor(scaleMode, scale = 1) {
        Blockly.Events.disable();
        try {
          ws.createVariable('scaleBox', '', 'v_scaleBox');
          ws.createVariable(copiesId, '', 'v_scaleForest');
          ws.createVariable('scaleTrees', 'Table', 'v_scaleTrees');
          const copies = {
            type: 'create_table_copies',
            fields: {
              ID_VAR: { id: 'v_scaleForest' },
              SOURCE_MESH: { id: 'v_scaleBox' },
              TABLE: { id: 'v_scaleTrees' },
              HEIGHT: 'Height',
              SIZE: '__none__',
              LAYOUT: 'ROW',
              SCALE_MODE: scaleMode,
            },
            inputs: { SPACING: number(1.2), PER_ROW: number(3), SCALE: number(scale) },
          };
          const box = {
            type: 'create_box',
            fields: { ID_VAR: { id: 'v_scaleBox' } },
            inputs: {
              WIDTH: number(1),
              HEIGHT: number(1),
              DEPTH: number(1),
              X: number(0),
              Y: number(0),
              Z: number(0),
            },
            next: { block: copies },
          };
          startBlock = withHeadlessBlocks(() =>
            Blockly.serialization.blocks.append(
              { type: 'start', inputs: { DO: { block: box } } },
              ws
            )
          );
        } finally {
          Blockly.Events.enable();
        }
        const boxBlock = startBlock.getInputTargetBlock('DO');
        const copiesBlock = boxBlock.getNextBlock();
        withHeadlessBlocks(() => createMeshOnCanvas(boxBlock));
        withHeadlessBlocks(() => createMeshOnCanvas(copiesBlock));
        expect(await pollUntil(() => flock._collectionExists(copiesId) === true)).to.be.true;
        const template = flock.scene.meshes.find(
          (m) => m.metadata?.blockKey === boxBlock.id && !m.metadata?.copiesId && !m.isDisposed()
        );
        dispatch = (event) => dispatchBlockEvent(ws, event);
        ws.addChangeListener(dispatch);
        return { copiesBlock, template };
      }

      const tall = (mesh) => {
        mesh.computeWorldMatrix(true);
        const { min, max } = flock.getEffectiveWorldBounds(mesh);
        return max.y - min.y;
      };
      const tallest = (template) =>
        Math.max(tall(template), ...copiesOf(copiesId).map(tall));

      it('loads older blocks as auto and saves the scale', function () {
        Blockly.Events.disable();
        try {
          ws.createVariable('scaleTrees', 'Table', 'v_scaleTrees');
          const old = withHeadlessBlocks(() =>
            Blockly.serialization.blocks.append(
              {
                type: 'create_table_copies',
                fields: { TABLE: { id: 'v_scaleTrees' }, HEIGHT: 'Height', SIZE: '__none__' },
              },
              ws
            )
          );
          expect(old.getFieldValue('SCALE_MODE')).to.equal('AUTO');
          expect(old.getInput('SCALE').isVisible()).to.be.false;
          expect(old.getInputTargetBlock('SCALE')?.getFieldValue('NUM')).to.equal(1);
          withHeadlessBlocks(() => {
            old.setFieldValue('UNIT', 'SCALE_MODE');
            old.getInputTargetBlock('SCALE').setFieldValue(25, 'NUM');
          });
          expect(old.getInput('SCALE').isVisible()).to.be.true;
          const saved = Blockly.serialization.blocks.save(old);
          old.dispose(false);
          const loaded = withHeadlessBlocks(() => Blockly.serialization.blocks.append(saved, ws));
          expect(loaded.getFieldValue('SCALE_MODE')).to.equal('UNIT');
          expect(loaded.getInput('SCALE').isVisible()).to.be.true;
          expect(loaded.getInputTargetBlock('SCALE').getFieldValue('NUM')).to.equal(25);
          loaded.dispose(false);
        } finally {
          Blockly.Events.enable();
        }
      });

      it('builds with the scale set on the block', async function () {
        const { template } = await buildInEditor('UNIT', 1);
        expect(await pollUntil(() => Math.abs(tall(template) - 4) < 1e-3, 1500)).to.be.true;
        const [copy] = copiesOf(copiesId);
        expect(await pollUntil(() => Math.abs(tall(copy) - 2) < 1e-3, 1500)).to.be.true;
      });

      it('builds with auto scale by default', async function () {
        const { template } = await buildInEditor('AUTO', 1);
        expect(await pollUntil(() => Math.abs(tall(template) - 3) < 1e-3, 1500)).to.be.true;
      });

      it('changes the scale live from the block', async function () {
        const { copiesBlock, template } = await buildInEditor('UNIT', 1);
        expect(await pollUntil(() => Math.abs(tall(template) - 4) < 1e-3, 1500)).to.be.true;
        withHeadlessBlocks(() => copiesBlock.getInputTargetBlock('SCALE').setFieldValue(4, 'NUM'));
        expect(await pollUntil(() => Math.abs(tall(template) - 1) < 1e-3, 1500)).to.be.true;
        withHeadlessBlocks(() => copiesBlock.setFieldValue('AUTO', 'SCALE_MODE'));
        expect(await pollUntil(() => Math.abs(tallest(template) - 3) < 1e-3, 1500)).to.be.true;
        expect(tall(template)).to.be.closeTo(3, 1e-3);
      });

      const plugVariable = (block, inputName) =>
        withHeadlessBlocks(() => {
          if (!ws.getVariableById('v_scaleAmount')) {
            ws.createVariable('scaleAmount', '', 'v_scaleAmount');
          }
          const amount = ws.newBlock('variables_get');
          amount.setFieldValue('v_scaleAmount', 'VAR');
          block.getInput(inputName).connection.connect(amount.outputConnection);
          return amount;
        });
      const settle = () => new Promise((resolve) => setTimeout(resolve, 600));

      for (const removal of ['unplug', 'delete']) {
        it(`keeps the preview while a variable is plugged in and removed (${removal})`, async function () {
          const { copiesBlock, template } = await buildInEditor('UNIT', 2);
          expect(await pollUntil(() => Math.abs(tall(template) - 2) < 1e-3, 1500)).to.be.true;
          const amount = plugVariable(copiesBlock, 'SCALE');
          await settle();
          expect(await pollUntil(() => copiesOf(copiesId).length === 1, 3000)).to.be.true;
          expect(await pollUntil(() => Math.abs(tall(template) - 2) < 1e-3, 1500)).to.be.true;
          withHeadlessBlocks(() => (removal === 'unplug' ? amount.unplug() : amount.dispose(false)));
          await settle();
          expect(await pollUntil(() => copiesOf(copiesId).length === 1, 3000)).to.be.true;
          expect(await pollUntil(() => Math.abs(tall(template) - 2) < 1e-3, 1500)).to.be.true;
          const copyTall = () => tall(copiesOf(copiesId)[0]);
          await pollUntil(() => Math.abs(copyTall() - 1) < 1e-3, 1500);
          expect(copyTall()).to.be.closeTo(1, 1e-3);
          if (removal === 'unplug') withHeadlessBlocks(() => amount.dispose(false));
        });
      }

      it('uses the number under a variable when the layout changes', async function () {
        const { copiesBlock, template } = await buildInEditor('UNIT', 2);
        expect(await pollUntil(() => copiesOf(copiesId).length === 1, 3000)).to.be.true;
        const copyAt = () => copiesOf(copiesId)[0]?.getAbsolutePosition();
        const stacked = () =>
          copyAt() && Math.abs(copyAt().x - template.getAbsolutePosition().x) < 1e-3;
        const rise = () => copyAt().y - template.getAbsolutePosition().y;
        withHeadlessBlocks(() => {
          copiesBlock.getInputTargetBlock('SPACING').setFieldValue(3, 'NUM');
          copiesBlock.setFieldValue('STACK', 'LAYOUT');
        });
        expect(await pollUntil(stacked, 3000)).to.be.true;
        await settle();
        const literalRise = rise();
        withHeadlessBlocks(() => copiesBlock.setFieldValue('ROW', 'LAYOUT'));
        expect(await pollUntil(() => !stacked(), 3000)).to.be.true;
        const amount = plugVariable(copiesBlock, 'SPACING');
        await settle();
        withHeadlessBlocks(() => copiesBlock.setFieldValue('STACK', 'LAYOUT'));
        expect(await pollUntil(stacked, 3000)).to.be.true;
        await settle();
        expect(rise()).to.be.closeTo(literalRise, 1e-3);
        expect(rise()).to.not.be.closeTo((literalRise * 1.2) / 3, 1e-3);
        withHeadlessBlocks(() => amount.dispose(false));
      });

      it('keeps the scale when changing the table rebuilds the collection', async function () {
        const { copiesBlock, template } = await buildInEditor('UNIT', 2);
        expect(await pollUntil(() => Math.abs(tall(template) - 2) < 1e-3, 1500)).to.be.true;
        withHeadlessBlocks(() => {
          ws.createVariable('scaleTrees2', 'Table', 'v_scaleTrees2');
          otherTable = Blockly.serialization.blocks.append(
            {
              type: 'table_create',
              fields: { VAR: { id: 'v_scaleTrees2' } },
              extraState: {
                columns: ['Name', 'Height'],
                rows: [
                  ['a', 8],
                  ['b', 6],
                ],
                types: [['Height', { type: 'number' }]],
              },
            },
            ws
          );
          registerTable(tableKey('scaleTrees2', otherTable.id), blockTable(otherTable));
          copiesBlock.setFieldValue('v_scaleTrees2', 'TABLE');
        });
        expect(await pollUntil(() => Math.abs(tall(template) - 4) < 1e-3, 3000)).to.be.true;
        expect(await pollUntil(() => copiesOf(copiesId).length === 1, 3000)).to.be.true;
        const copyTall = () => tall(copiesOf(copiesId)[0]);
        await pollUntil(() => Math.abs(copyTall() - 3) < 1e-3, 1500);
        expect(copyTall()).to.be.closeTo(3, 1e-3);
      });
    });
  });
}

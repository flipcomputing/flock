import { expect } from 'chai';
import { copyCount, copyOffsets, MAX_COPIES } from '../api/copies.js';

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

    describe('createCopies', function () {
      const created = [];

      afterEach(function () {
        for (const mesh of [...flock.scene.meshes]) {
          if (mesh.metadata?.copiesId?.startsWith('copiesTest')) flock.disposeMesh(mesh);
        }
        created.forEach((id) => flock.dispose(id));
        created.length = 0;
      });

      const colourOf = (mesh) =>
        (mesh.material.diffuseColor ?? mesh.material.albedoColor).toHexString().toLowerCase();

      const copiesOf = (id) =>
        flock.scene.meshes.filter((m) => m.metadata?.copiesId === id && !m.isDisposed());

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

      it('follows the template’s own axes', async function () {
        const boxId = makeBox('copiesSrc__3');
        const template = flock.scene.getMeshByName(boxId);
        template.rotationQuaternion = flock.eulerDegreesToQuat(0, 90, 0);
        template.computeWorldMatrix(true);
        flock.createCopies({ sourceMeshName: boxId, copiesId: 'copiesTest3', count: 3 });
        expect(await pollUntil(() => copiesOf('copiesTest3').length === 2)).to.be.true;
        const start = flock._getAnchor(template);
        for (const copy of copiesOf('copiesTest3')) {
          const at = flock._getAnchor(copy);
          expect(at.x - start.x).to.be.closeTo(0, 1e-6);
          expect(Math.abs(at.z - start.z)).to.be.greaterThan(1);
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
    });
  });
}

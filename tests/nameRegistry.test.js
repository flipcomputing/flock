import { expect } from 'chai';

function configureDraco(BABYLON) {
  const base = import.meta?.env?.BASE_URL ?? '/';
  const root = base.endsWith('/') ? base : `${base}/`;

  BABYLON.DracoCompression.DefaultNumWorkers = 0;
  BABYLON.DracoCompression.Configuration = {
    decoder: {
      wasmUrl: `${root}draco/draco_wasm_wrapper_gltf.js`,
      wasmBinaryUrl: `${root}draco/draco_decoder_gltf.wasm`,
      fallbackUrl: `${root}draco/draco_decoder_gltf.js`,
    },
  };
}

async function pumpAnimation(flock, promise) {
  const interval = setInterval(() => {
    flock.scene.render();
  }, 0);
  try {
    await promise;
    flock.scene.render();
    flock.scene.render();
  } finally {
    clearInterval(interval);
  }
}

function waitForModel(flock, meshId) {
  return new Promise((resolve) => flock.whenModelReady(meshId, resolve));
}

export function runNameRegistryTests(flock) {
  describe('Name registry @nameregistry', function () {
    const createdIds = [];

    const makeBox = (name) => {
      const id = flock.createBox(name, {
        color: '#996633',
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0.5, 0],
      });
      createdIds.push(id);
      return id;
    };

    afterEach(function () {
      createdIds.forEach((id) => {
        try {
          flock.dispose(id);
        } catch (e) {
          console.warn(`Failed to dispose ${id}:`, e);
        }
      });
      createdIds.length = 0;
    });

    it('registers created meshes and runs callbacks synchronously on the hit path', function () {
      const id = makeBox('registrySteady');
      expect(flock._liveNameCache.has(id)).to.be.true;

      let ran = false;
      flock.whenModelReady(id, () => {
        ran = true;
      });
      // Steady state contract: the callback ran within the call, no await.
      expect(ran).to.be.true;
    });

    it('performs no mesh scans on the steady-state hit path', async function () {
      const id = makeBox('registryNoScan');
      await flock.whenModelReady(id, () => {});

      const original = flock.scene.getMeshByName;
      let scans = 0;
      flock.scene.getMeshByName = function (...args) {
        scans++;
        return original.apply(this, args);
      };
      try {
        for (let i = 0; i < 100; i++) {
          await flock.whenModelReady(id, () => {});
        }
      } finally {
        flock.scene.getMeshByName = original;
      }
      expect(scans).to.equal(0);
    });

    it('resolves .then() with the mesh on hit and miss paths and repopulates after a miss', async function () {
      const id = makeBox('registryThen');

      const hit = await flock.whenModelReady(id).then((m) => m);
      expect(hit).to.exist;
      expect(hit.name).to.equal(id);

      // Force a miss: the full lookup must still resolve and re-cache.
      flock._liveNameCache.delete(id);
      const missed = await flock.whenModelReady(id).then((m) => m);
      expect(missed).to.exist;
      expect(missed.name).to.equal(id);
      expect(flock._liveNameCache.get(id)).to.equal(missed);
    });

    it('does not use a cached alias after the alias becomes ambiguous', function () {
      const firstId = makeBox('registryAliasFirst');
      const secondId = makeBox('registryAliasSecond');
      const first = flock.scene.getMeshByName(firstId);
      const second = flock.scene.getMeshByName(secondId);
      const alias = 'registrySharedAlias';

      flock._registerLiveName(alias, first);
      expect(flock._liveNameCache.get(alias)).to.equal(first);

      flock._registerLiveName(alias, second);
      expect(flock._liveNameCache.has(alias)).to.be.false;
      expect(flock._ambiguousLiveNames.has(alias)).to.be.true;

      let resolved = null;
      flock.whenModelReady(alias, (mesh) => {
        resolved = mesh;
      });
      expect(resolved).to.not.equal(first);
    });

    it('waits for async callbacks before resolving on the hit path', async function () {
      const id = makeBox('registryAsyncCb');
      expect(flock._liveNameCache.has(id)).to.be.true;

      let finished = false;
      await flock.whenModelReady(id, async () => {
        await new Promise((resolve) => setTimeout(resolve, 20));
        finished = true;
      });
      expect(finished).to.be.true;
    });

    it('rejects when the callback throws on the hit path', async function () {
      const id = makeBox('registryThrow');
      expect(flock._liveNameCache.has(id)).to.be.true;

      let rejected = false;
      await flock
        .whenModelReady(id, () => {
          throw new Error('boom');
        })
        .catch(() => {
          rejected = true;
        });
      expect(rejected).to.be.true;
    });

    it('evicts entries when the mesh is disposed', function () {
      const id = flock.createBox('registryDispose', {
        color: '#996633',
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0.5, 0],
      });
      expect(flock._liveNameCache.has(id)).to.be.true;

      flock.disposeMesh(flock.scene.getMeshByName(id));
      expect(flock._liveNameCache.has(id)).to.be.false;
    });

    it('treats a stale entry for a disposed mesh as a miss and re-resolves the new mesh', async function () {
      const id = flock.createBox('registryStale', {
        color: '#996633',
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0.5, 0],
      });
      const oldMesh = flock.scene.getMeshByName(id);
      oldMesh.dispose();

      // Simulate a missed eviction (a write point we failed to cover):
      // the lazy isDisposed check must evict and fall through.
      flock._liveNameCache.set(id, oldMesh);

      const replacement = flock.BABYLON.MeshBuilder.CreateBox(id, { size: 1 }, flock.scene);
      try {
        const resolved = await flock.whenModelReady(id);
        expect(resolved).to.equal(replacement);
        expect(flock._liveNameCache.get(id)).to.equal(replacement);
      } finally {
        flock._liveNameCache.delete(id);
        replacement.dispose();
      }
    });

    it('resolves waiters registered before the mesh exists (forward reference)', async function () {
      let resolvedMesh = null;
      const pending = flock.whenModelReady('registryFutureBox', (m) => {
        resolvedMesh = m;
      });

      const id = makeBox('registryFutureBox');
      await pending;
      expect(resolvedMesh).to.exist;
      expect(resolvedMesh.name).to.equal(id);
    });

    it('creates, finds and clones an object with a 100-character name', async function () {
      const name = 'a very long box name '.repeat(5).slice(0, 100);
      const id = makeBox(`${name}__a1B2c3D4e5F6g7H8i9J0`);
      expect(id).to.equal(name);
      const resolved = await flock.whenModelReady(name);
      expect(resolved.name).to.equal(name);

      const cloneId = flock.cloneMesh({ sourceMeshName: name, cloneId: `${name}_copy` });
      createdIds.push(cloneId);
      expect(await flock.whenModelReady(cloneId)).to.exist;
    });

    it('finds a name with spaces only as written', async function () {
      const plain = makeBox('registryspacedbox');
      const spaced = makeBox('registry spaced box');
      expect(spaced).to.equal('registry spaced box');

      const resolved = await flock.whenModelReady('registry spaced box');
      expect(resolved.name).to.equal(spaced);
      expect(resolved.name).to.not.equal(plain);
    });

    it('does not run callbacks on the hit path when the run is aborted', function () {
      const id = makeBox('registryAbort');
      expect(flock._liveNameCache.has(id)).to.be.true;

      const previousController = flock.abortController;
      const controller = new AbortController();
      controller.abort();
      flock.abortController = controller;
      try {
        let ran = false;
        flock.whenModelReady(id, () => {
          ran = true;
        });
        expect(ran).to.be.false;
      } finally {
        flock.abortController = previousController;
      }
    });

    describe('generated ids', function () {
      // Blockly IDs are 20 characters and can contain "__".
      const BLOCK_ID = 'a1B2c3D4e5F6g7H8i9J0';
      const UNDERSCORE_ID = 'ab__cdEFghIJklMNopQR';

      it('splits a generated id into the name and block key', function () {
        expect(flock._splitBlockKey(`box1__${BLOCK_ID}`)).to.deep.equal(['box1', BLOCK_ID]);
      });

      it('keeps __ in the name the user wrote', function () {
        expect(flock._splitBlockKey(`my__box__${BLOCK_ID}`)).to.deep.equal(['my__box', BLOCK_ID]);
      });

      it('keeps a block ID that contains __ whole', function () {
        expect(flock._splitBlockKey(`box1__${UNDERSCORE_ID}`)).to.deep.equal([
          'box1',
          UNDERSCORE_ID,
        ]);
      });

      it('splits other ids at the last __, and uses an id without __ as its own key', function () {
        expect(flock._splitBlockKey('box__123')).to.deep.equal(['box', '123']);
        expect(flock._splitBlockKey('plain')).to.deep.equal(['plain', 'plain']);
        expect(flock._splitBlockKey('trailing__')).to.deep.equal(['trailing__', 'trailing__']);
      });

      it('gives the name the user wrote from a create id', function () {
        expect(flock._userName(`my__box__${BLOCK_ID}`)).to.equal('my__box');
        expect(flock._userName(`box1__${UNDERSCORE_ID}`)).to.equal('box1');
        // Hand-written IDs in older projects aren't 20 characters.
        expect(flock._userName('button1__bx00000wl905zg75')).to.equal('button1');
        expect(flock._userName('box1_17')).to.equal('box1_17');
      });

      it("keeps a real object's name whole, even with __ in it", function () {
        const name = flock._reserveName('gen_my__box');
        try {
          expect(flock._userName(name)).to.equal('gen_my__box');
        } finally {
          flock._releaseName(name);
        }
      });

      it('creates an object named as written and keyed to its block', function () {
        const name = makeBox(`my__box__${UNDERSCORE_ID}`);
        const mesh = flock.scene.getMeshByName(name);
        expect(name).to.equal('my__box');
        expect(mesh.metadata.blockKey).to.equal(UNDERSCORE_ID);
        expect(flock._familyOf(name)).to.equal('my__box');
      });
    });

    describe('character names @slow', function () {
      this.timeout(20000);

      it('keeps a character name as written, apart from the same name without spaces', async function () {
        configureDraco(flock.BABYLON);

        const plain = makeBox('registryspacedliz');
        const name = 'registry spaced liz';
        let early = null;
        const waiting = flock.whenModelReady(name, (m) => {
          early = m;
        });

        const meshId = flock.createCharacter({
          modelName: 'Liz3.glb',
          modelId: `${name}__regSpacedBlock`,
          position: { x: 0, y: 0, z: 0 },
        });
        createdIds.push(meshId);
        expect(meshId).to.equal(name);

        await pumpAnimation(flock, waiting);
        const mesh = flock.scene.getMeshByName(meshId);
        expect(mesh).to.exist;
        expect(early).to.equal(mesh);
        expect(flock.scene.getMeshByName(plain)).to.not.equal(mesh);
      });

      it('finds objects named with punctuation after a fresh, shared and cached load', async function () {
        configureDraco(flock.BABYLON);
        const modelName = 'pumpkin.glb';
        expect(flock.modelCache[modelName], 'already cached').to.equal(undefined);

        const create = (name, key) => {
          const id = flock.createObject({
            modelName,
            modelId: `${name}__${key}`,
            position: { x: 0, y: 0, z: 0 },
          });
          createdIds.push(id);
          return id;
        };

        const fresh = create('oak !', 'oakFresh');
        const shared = create('oak ?', 'oakShared');
        expect(flock.modelsBeingLoaded[modelName]).to.exist;
        await pumpAnimation(
          flock,
          Promise.all([waitForModel(flock, fresh), waitForModel(flock, shared)])
        );

        expect(flock.modelCache[modelName]).to.exist;
        const cached = create('oak #', 'oakCached');
        await pumpAnimation(flock, waitForModel(flock, cached));

        expect([fresh, shared, cached]).to.deep.equal(['oak !', 'oak ?', 'oak #']);
        for (const [id, key] of [
          [fresh, 'oakFresh'],
          [shared, 'oakShared'],
          [cached, 'oakCached'],
        ]) {
          expect(flock.scene.getMeshByName(id)?.metadata?.blockKey, id).to.equal(key);
        }
      });

      it('keeps same-model duplicate characters independent', async function () {
        configureDraco(flock.BABYLON);

        // Two "add character" blocks using the SAME model.
        const meshAId = flock.createCharacter({
          modelName: 'Liz3.glb',
          modelId: 'Liz3__dupBlockA',
          position: { x: 0, y: 0, z: 0 },
        });
        const meshBId = flock.createCharacter({
          modelName: 'Liz3.glb',
          modelId: 'Liz3__dupBlockB',
          position: { x: 0, y: 0, z: 0 },
        });
        createdIds.push(meshAId, meshBId);

        // First instance keeps the bare name; second gets a collision suffix.
        expect(meshAId).to.equal('Liz3');
        expect(meshBId).to.not.equal(meshAId);
        expect(meshBId.startsWith('Liz3_')).to.be.true;

        await pumpAnimation(
          flock,
          Promise.all([waitForModel(flock, meshAId), waitForModel(flock, meshBId)])
        );

        const meshA = flock.scene.getMeshByName(meshAId);
        const meshB = flock.scene.getMeshByName(meshBId);
        expect(meshA).to.exist;
        expect(meshB).to.exist;
        expect(meshA).to.not.equal(meshB);
        expect(meshA.name).to.not.equal(meshB.name);
        expect(meshA.metadata.blockKey).to.equal('dupBlockA');
        expect(meshB.metadata.blockKey).to.equal('dupBlockB');
        expect(meshA.metadata.blockKey).to.not.equal(meshB.metadata.blockKey);

        expect(flock._liveNameCache.has('Liz3')).to.be.true; // the real "Liz3" mesh
        expect(flock._liveNameCache.get('Liz3')).to.equal(meshA);

        // Moving character A (as the position gizmo does) must move ONLY meshA.
        const meshBxBefore = meshB.position.x;
        await flock.positionAt(meshAId, { x: 5, y: 0, z: 0 });
        flock.scene.render();
        expect(flock._getAnchor(meshA).x).to.be.closeTo(5, 1e-3);
        expect(meshB.position.x).to.equal(meshBxBefore);

        // Each name resolves to its own mesh, after the move too.
        let resolvedA = null;
        let resolvedB = null;
        flock.whenModelReady(meshAId, (m) => {
          resolvedA = m;
        });
        flock.whenModelReady(meshBId, (m) => {
          resolvedB = m;
        });
        expect(resolvedA).to.equal(meshA);
        expect(resolvedB).to.equal(meshB);
      });
    });
  });
}

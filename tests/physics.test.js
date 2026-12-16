import { expect } from 'chai';

export function runPhysicsTests(flock) {
  describe('onTrigger @physics', function () {
    const boxIds = [];

    beforeEach(async function () {
      flock.scene ??= {};
    });

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should call callback on trigger', async function () {
      const boxId = 'boxTriggerTest';
      await flock.createBox(boxId, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(boxId);

      let triggered = false;

      flock.onTrigger(boxId, {
        trigger: 'OnPickTrigger',
        callback: () => {
          triggered = true;
        },
      });

      // Simulate trigger
      const mesh = flock.scene.getMeshByName(boxId);
      expect(mesh).to.exist;
      mesh.actionManager.processTrigger(flock.BABYLON.ActionManager.OnPickTrigger);

      expect(triggered).to.be.true;
    });

    it("should only call callback once when mode is 'once'", async function () {
      const boxId = 'boxTriggerOnce';
      await flock.createBox(boxId, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(boxId);

      let count = 0;

      flock.onTrigger(boxId, {
        trigger: 'OnPickTrigger',
        callback: () => {
          count++;
        },
        mode: 'once',
      });

      const mesh = flock.scene.getMeshByName(boxId);
      expect(mesh).to.exist;

      mesh.actionManager.processTrigger(flock.BABYLON.ActionManager.OnPickTrigger);
      mesh.actionManager.processTrigger(flock.BABYLON.ActionManager.OnPickTrigger);

      expect(count).to.equal(1);
    });
  });

  describe('onIntersect @physics', function () {
    const boxIds = [];

    beforeEach(async function () {
      flock.scene ??= {};
    });

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should call callback on intersection', async function () {
      const box1 = 'boxIntersect1';
      const box2 = 'boxIntersect2';

      await flock.createBox(box1, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      await flock.createBox(box2, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(box1, box2);

      let intersected = false;

      await flock.onIntersect(box1, box2, {
        trigger: 'OnIntersectionEnterTrigger',
        callback: () => {
          intersected = true;
        },
      });

      const mesh = flock.scene.getMeshByName(box1);
      const otherMesh = flock.scene.getMeshByName(box2);
      expect(mesh).to.exist;
      expect(otherMesh).to.exist;

      mesh.actionManager.processTrigger(flock.BABYLON.ActionManager.OnIntersectionEnterTrigger, {
        mesh: otherMesh,
      });

      expect(intersected).to.be.true;
    });

    const box = (id, x = 0) =>
      flock.createBox(id, { width: 1, height: 1, depth: 1, position: [x, 0, 0] });
    const enter = (name, otherName) =>
      flock.scene
        .getMeshByName(name)
        ?.actionManager?.processTrigger(flock.BABYLON.ActionManager.OnIntersectionEnterTrigger, {
          mesh: flock.scene.getMeshByName(otherName),
        });

    it('should register intersections for all matching right-hand group meshes', async function () {
      const source = await box('colliderSource__b0');
      const groupA = await box('groupTarget__b1');
      const groupB = await box('groupTarget__b1');
      boxIds.push(source, groupA, groupB);

      let count = 0;
      await flock.onIntersect(source, groupA, {
        trigger: 'OnIntersectionEnterTrigger',
        applyToGroupOther: true,
        callback: () => {
          count++;
        },
      });

      enter(source, groupA);
      enter(source, groupB);

      expect(count).to.equal(2);
    });

    it('should skip self-pair when expanding right-hand collision group', async function () {
      const source = await box('selfPair__b1');
      const other = await box('selfPair__b1');
      boxIds.push(source, other);

      let count = 0;
      await flock.onIntersect(source, source, {
        trigger: 'OnIntersectionEnterTrigger',
        applyToGroupOther: true,
        callback: () => {
          count++;
        },
      });

      enter(source, other);

      expect(count).to.equal(1);
    });

    it('should apply right-hand group intersections when targets are created later', async function () {
      const source = await box('lateSource__b0');
      boxIds.push(source);

      let count = 0;
      await flock.onIntersect(source, 'lateTarget', {
        trigger: 'OnIntersectionEnterTrigger',
        applyToGroupOther: true,
        callback: () => {
          count++;
        },
      });

      const otherA = await box('lateTarget__b1');
      const otherB = await box('lateTarget__b1');
      boxIds.push(otherA, otherB);

      enter(source, otherA);
      enter(source, otherB);

      expect(count).to.equal(2);
    });

    it('should canonicalize unsanitized RHS names for pending group registration', async function () {
      const source = await box('canonSource__b0');
      boxIds.push(source);
      const unsanitizedAlias = 'canon target !@#';
      const normalizedAlias = 'canontarget';

      // Mirror whenModelReady alias support: unsanitized id resolves through
      // the normalized key present in modelReadyPromises.
      flock.modelReadyPromises.set(normalizedAlias, Promise.resolve(null));

      let count = 0;
      await flock.onIntersect(source, unsanitizedAlias, {
        trigger: 'OnIntersectionEnterTrigger',
        applyToGroupOther: true,
        callback: () => {
          count++;
        },
      });

      const createdTarget = await box('canontarget__b1');
      boxIds.push(createdTarget);

      enter(source, createdTarget);

      expect(count).to.equal(1);
      flock.modelReadyPromises.delete(normalizedAlias);
    });

    it('should keep right-hand families with a shared underscore prefix apart', async function () {
      const source = await box('underSource__b0');
      const coin = await box('undercoin__b1', 10);
      const goldA = await box('undercoin_gold__b2', 20);
      const goldB = await box('undercoin_gold__b2', 30);
      boxIds.push(source, coin, goldA, goldB);

      const hits = [];
      await flock.onIntersect(source, goldA, {
        trigger: 'OnIntersectionEnterTrigger',
        applyToGroupOther: true,
        callback: (_self, other) => {
          hits.push(other);
        },
      });

      enter(source, coin);
      enter(source, goldA);
      enter(source, goldB);

      expect(hits).to.have.members([goldA, goldB]);
    });

    it('should apply self-group intersections within one family only', async function () {
      const ballA = await box('selfball_red__b1');
      const ballB = await box('selfball_red__b1', 10);
      const other = await box('selfball__b2', 20);
      boxIds.push(ballA, ballB, other);

      let count = 0;
      await flock.onIntersect(ballA, ballA, {
        trigger: 'OnIntersectionEnterTrigger',
        applyToGroupSelf: true,
        callback: () => {
          count++;
        },
      });

      enter(ballA, ballB);
      enter(ballB, ballA);
      enter(ballA, other);
      enter(other, ballA);

      expect(count).to.equal(1);
    });

    it('should add later family members to self-group intersections', async function () {
      const ballA = await box('lateselfball_blue__b1');
      boxIds.push(ballA);

      let count = 0;
      await flock.onIntersect(ballA, ballA, {
        trigger: 'OnIntersectionEnterTrigger',
        applyToGroupSelf: true,
        callback: () => {
          count++;
        },
      });

      const ballB = await box('lateselfball_blue__b1', 10);
      const other = await box('lateselfball__b2', 20);
      boxIds.push(ballB, other);
      await new Promise((resolve) => setTimeout(resolve, 50));

      enter(ballA, ballB);
      enter(ballB, ballA);
      enter(ballA, other);
      enter(other, ballA);

      expect(count).to.equal(1);
    });
  });

  describe('falling out of the world @physics', function () {
    const ids = [];
    const until = async (predicate, timeout = 5000) => {
      const start = Date.now();
      while (!predicate() && Date.now() - start < timeout) {
        await new Promise((r) => setTimeout(r, 50));
      }
    };

    afterEach(function () {
      ids.forEach((id) => flock.dispose(id));
      ids.length = 0;
    });

    it('parks a body that falls far below the world and wakes it when moved', async function () {
      this.timeout(10000);
      const id = 'boxFallsOutOfWorld';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, -995, 0] });
      ids.push(id);
      await flock.setPhysics(id, 'DYNAMIC');
      const mesh = flock.scene.getMeshByName(id);

      await until(() => mesh.physics._flockFallen);
      expect(mesh.physics._flockFallen, 'parked').to.exist;
      expect(mesh.physics.getLinearVelocity().length()).to.equal(0);
      const parkedY = mesh.position.y;
      expect(parkedY).to.be.below(-1000);
      await new Promise((r) => setTimeout(r, 300));
      expect(mesh.position.y).to.be.closeTo(parkedY, 1e-6);

      await flock.positionAt(id, { x: 0, y: 5, z: 0 });
      const movedY = mesh.position.y;
      await until(() => mesh.position.y < movedY - 0.1, 2000);
      expect(mesh.physics._flockFallen, 'woken').to.be.undefined;
      expect(mesh.position.y).to.be.below(movedY - 0.1);
    });
  });

  describe('applyForce method @physics', function () {
    const boxIds = [];

    beforeEach(async function () {
      flock.scene ??= {};
    });

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should apply force to a mesh with default values (no movement) @slow', async function () {
      const id = 'boxApplyForceDefault';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh).to.exist;

      const initialVelocity = mesh.physics.getLinearVelocity().clone();

      await flock.applyForce(id, {});

      await new Promise((r) => setTimeout(r, 200));

      const finalVelocity = mesh.physics.getLinearVelocity();

      expect(finalVelocity.x).to.be.closeTo(initialVelocity.x, 0.01);
      expect(finalVelocity.y).to.be.closeTo(initialVelocity.y, 0.01);
      expect(finalVelocity.z).to.be.closeTo(initialVelocity.z, 0.01);
    });

    it('should apply specific forces to a mesh', async function () {
      const id = 'boxApplyForce';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      await flock.setPhysics(id, 'DYNAMIC');

      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh).to.exist;

      await flock.applyForce(id, { forceX: 10, forceY: 5, forceZ: -3 });

      // Read the velocity the impulse imparts immediately. Physics no longer
      // runs in lockstep (Havok steps by the real frame delta for better
      // mobile performance), so waiting wall-clock time before sampling makes
      // the result nondeterministic: under load a single oversized step lets
      // gravity and ground-contact resolution corrupt the x/z components.
      // The impulse itself is what this test verifies, so sample it directly.
      const velocity = mesh.physics.getLinearVelocity();
      expect(velocity.x).to.be.greaterThan(0);
      expect(velocity.y).to.be.greaterThan(0);
      expect(velocity.z).to.be.lessThan(0);
    });

    it('should handle missing physics gracefully', async function () {
      const id = 'boxNoPhysics';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh).to.exist;

      // Remove physics to simulate missing physics
      mesh.physics.dispose();
      mesh.physics = null;

      let errorLogged = false;
      const originalConsoleError = console.error;
      console.error = (...args) => {
        errorLogged = true;
        originalConsoleError(...args);
      };

      await flock.applyForce(id, { forceX: 1, forceY: 1, forceZ: 1 });

      console.error = originalConsoleError;

      expect(errorLogged).to.be.true;
    });
  });

  describe('setSpeed method @physics', function () {
    const boxIds = [];

    beforeEach(async function () {
      flock.scene ??= {};
    });

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    // Create a static ground plus a dynamic box resting on it, ready to drive.
    async function makeGroundAndBox(groundId, boxId) {
      await flock.createBox(groundId, {
        width: 100,
        height: 1,
        depth: 100,
        position: [0, -0.5, 0],
      });
      await flock.setPhysics(groundId, 'STATIC');
      boxIds.push(groundId);
      await flock.createBox(boxId, { width: 1, height: 1, depth: 1, position: [0, 0.5, 0] });
      await flock.setPhysics(boxId, 'DYNAMIC');
      boxIds.push(boxId);
      // Let it settle so the ground check sees it as grounded.
      await new Promise((r) => setTimeout(r, 200));
      return flock.scene.getMeshByName(boxId);
    }

    // Frame-counted rather than timed, so it holds under load.
    function waitFrames(count) {
      return new Promise((r) => {
        let seen = 0;
        const cb = () => {
          if (++seen < count) return;
          flock.scene.onAfterRenderObservable.removeCallback(cb);
          r();
        };
        flock.scene.onAfterRenderObservable.add(cb);
      });
    }

    it("drives along the object's local direction when grounded", async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndBox('velGndA', 'boxSetVelocity');
      // Unrotated box: local "forward" is -Z (the glide-direction convention).
      flock.setSpeed('boxSetVelocity', 'forward', 5);
      await new Promise((r) => setTimeout(r, 200));

      const v = mesh.physics.getLinearVelocity();
      expect(v.x).to.be.closeTo(0, 0.3);
      expect(v.z).to.be.closeTo(-5, 0.5);
    });

    it('makes a static object dynamic so it moves', async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndBox('velGndStatic', 'boxSetVelocityStatic');
      await flock.setPhysics('boxSetVelocityStatic', 'STATIC');
      const start = mesh.position.clone();

      flock.setSpeed('boxSetVelocityStatic', 'forward', 5);
      await new Promise((r) => setTimeout(r, 400));

      expect(mesh.metadata.physicsType).to.equal('DYNAMIC');
      expect(flock.BABYLON.Vector3.Distance(mesh.position, start)).to.be.greaterThan(1);
    });

    it('combines forward and sideways into one heading', async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndBox('velGndB', 'boxSetVelocityCombine');
      // forward -> -Z, sideways -> -X for an unrotated box.
      flock.setSpeed('boxSetVelocityCombine', 'forward', 5);
      flock.setSpeed('boxSetVelocityCombine', 'sideways', 3);
      await new Promise((r) => setTimeout(r, 200));

      const v = mesh.physics.getLinearVelocity();
      expect(v.x).to.be.closeTo(-3, 0.5);
      expect(v.z).to.be.closeTo(-5, 0.5);
    });

    it('moves the object across the ground', async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndBox('velGndC', 'boxSetVelocityMoves');
      const start = mesh.position.clone();

      flock.setSpeed('boxSetVelocityMoves', 'forward', 8);
      await new Promise((r) => setTimeout(r, 400));

      expect(flock.BABYLON.Vector3.Distance(mesh.position, start)).to.be.greaterThan(1);
    });

    it('maintains the speed on a ground instead of friction stopping it', async function () {
      this.timeout(10000);
      const id = 'velDriver';
      const mesh = await makeGroundAndBox('velGround', id);
      flock.setSpeed(id, 'forward', 5);

      // After well over a second on the ground, a one-shot would have stopped.
      // The maintained speed should still be moving at ~5 (forward = -Z).
      await new Promise((r) => setTimeout(r, 1500));
      expect(mesh.physics.getLinearVelocity().z).to.be.closeTo(-5, 0.5);

      // Setting it to 0 stops it.
      flock.setSpeed(id, 'forward', 0);
      await new Promise((r) => setTimeout(r, 600));
      expect(mesh.physics.getLinearVelocity().z).to.be.closeTo(0, 0.5);
    });

    it('maintains a world axis (x) on a ground', async function () {
      this.timeout(10000);
      const id = 'velDriverX';
      const mesh = await makeGroundAndBox('velGroundX', id);
      flock.setSpeed(id, 'x_coordinate', 5); // world +X

      await new Promise((r) => setTimeout(r, 1500));
      expect(mesh.physics.getLinearVelocity().x).to.be.closeTo(5, 0.5);
    });

    it('keeps a driven object upright (like move forward)', async function () {
      this.timeout(10000);
      const id = 'velUpright';
      const mesh = await makeGroundAndBox('velGroundUp', id);
      const B = flock.BABYLON;
      flock.setSpeed(id, 'forward', 5);

      // Try to tip it over (pitch + roll, plus a tumbling spin).
      mesh.rotationQuaternion = B.Quaternion.RotationAxis(B.Axis.X, 0.9);
      mesh.physics.setAngularVelocity(new B.Vector3(6, 0, 6));

      await new Promise((r) => setTimeout(r, 800));

      // The drive should have snapped it back upright (no pitch/roll).
      const q = mesh.rotationQuaternion;
      expect(Math.abs(q.x)).to.be.lessThan(0.05);
      expect(Math.abs(q.z)).to.be.lessThan(0.05);
    });

    it("clamps vertical speed so a slope can't launch it", async function () {
      this.timeout(10000);
      const id = 'velClamp';
      const mesh = await makeGroundAndBox('velGroundClamp', id);
      flock.setSpeed(id, 'forward', 5); // horizontal drive, no vertical set

      // Simulate a ramp kicking it sharply upward.
      mesh.physics.setLinearVelocity(new flock.BABYLON.Vector3(0, 12, -5));
      await new Promise((r) => setTimeout(r, 300));

      // The drive should have capped the upward speed (~3), not let it launch.
      expect(mesh.physics.getLinearVelocity().y).to.be.at.most(3.1);
    });

    it('does not clamp an explicit vertical (up) drive', async function () {
      this.timeout(8000);
      const id = 'velUpDrive';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 5, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      flock.setSpeed(id, 'up', 10); // explicit vertical drive

      await new Promise((r) => setTimeout(r, 300));
      // Explicitly driven vertical is respected, not capped at 3.
      expect(mesh.physics.getLinearVelocity().y).to.be.greaterThan(8);
    });

    it('holds height exactly with up 0 and restores gravity after a full stop', async function () {
      this.timeout(8000);
      const id = 'velHoldHeight';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 5, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      const gravityBefore = mesh.physics.getGravityFactor();
      const startY = mesh.position.y;
      flock.setSpeed(id, 'up', 0);
      expect(mesh.physics.getGravityFactor()).to.equal(0);

      await waitFrames(60);
      expect(mesh.position.y).to.be.closeTo(startY, 0.01);

      flock.setSpeed(id, 'all', 0);
      expect(mesh.physics.getGravityFactor()).to.equal(gravityBefore);
      await waitFrames(20);
      expect(mesh.position.y).to.be.lessThan(startY - 0.1);
    });

    it('lets move stop on release while an up speed is kept', async function () {
      this.timeout(8000);
      const id = 'velFlyMove';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 5, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      const startY = mesh.position.y;
      flock.setSpeed(id, 'up', 0);

      const drive = () => flock.moveForward(id, 5);
      flock.scene.onBeforeRenderObservable.add(drive);
      await waitFrames(20);
      const moving = mesh.physics.getLinearVelocity();
      expect(Math.hypot(moving.x, moving.z)).to.be.closeTo(5, 0.3);

      flock.scene.onBeforeRenderObservable.removeCallback(drive);
      await waitFrames(3);
      const stopped = mesh.physics.getLinearVelocity();
      expect(Math.hypot(stopped.x, stopped.z)).to.be.lessThan(0.01);
      expect(mesh.position.y).to.be.closeTo(startY, 0.05);
    });

    it('does not jump while an up speed is kept', async function () {
      this.timeout(8000);
      const id = 'velNoJump';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 5, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      flock.setSpeed(id, 'up', 0);
      const startY = mesh.position.y;
      flock.jump(id);
      expect(mesh.physics.getLinearVelocity().y).to.equal(0);
      await waitFrames(10);
      expect(mesh.position.y).to.be.closeTo(startY, 0.01);
    });

    it('assigns a physics capsule like move forward', async function () {
      const id = 'velCapsule';
      // 2 x 4 x 6 box: capsule radius = min(2,6)/2 = 1, height = 4 - 0.01.
      await flock.createBox(id, { width: 2, height: 4, depth: 6, position: [0, 2, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.metadata.physicsCapsule).to.be.undefined; // none yet

      flock.setSpeed(id, 'forward', 5);

      const cap = mesh.metadata.physicsCapsule;
      expect(cap).to.exist;
      expect(cap.radius).to.be.closeTo(1, 0.01);
      expect(cap.height).to.be.closeTo(3.99, 0.01);
      expect(cap.localCenter).to.exist;
    });

    it("'all' to 0 is a full stop that lets physics resume", async function () {
      this.timeout(8000);
      const id = 'boxSetVelocityAll';
      const mesh = await makeGroundAndBox('velGroundAll', id);
      flock.setSpeed(id, 'forward', 6);

      // Forward is -Z for an unrotated box, and the drive applies immediately.
      expect(mesh.physics.getLinearVelocity().z).to.be.closeTo(-6, 0.5);

      flock.setSpeed(id, 'all', 0);

      // Zeroed synchronously; a timed wait would measure settling instead.
      expect(mesh.physics.getLinearVelocity().length()).to.be.closeTo(0, 1e-6);

      await waitFrames(5);
      // Settling leaves its own jitter, so compare against the drive speed.
      const settled = mesh.physics.getLinearVelocity();
      expect(Math.abs(settled.x)).to.be.lessThan(1);
      expect(Math.abs(settled.z)).to.be.lessThan(1);
      // The maintained drive is cleared, so the body is free again.
      expect(mesh.metadata.velocityDrive).to.be.undefined;
    });

    it('can be driven again after a full stop', async function () {
      this.timeout(8000);
      const id = 'boxSetVelocityRedrive';
      const mesh = await makeGroundAndBox('velGroundRedrive', id);
      flock.setSpeed(id, 'forward', 6);
      flock.setSpeed(id, 'all', 0);

      flock.setSpeed(id, 'forward', 4);
      expect(mesh.physics.getLinearVelocity().z).to.be.closeTo(-4, 0.5);

      // Long enough that friction would have eaten a one-off write, so this
      // only holds if the per-step observer survived the stop.
      await waitFrames(30);
      expect(mesh.physics.getLinearVelocity().z).to.be.closeTo(-4, 0.5);
    });

    it('gives an object with no physics a dynamic body', async function () {
      const id = 'boxSetVelocityNoPhysics';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.physics.dispose();
      mesh.physics = null;

      flock.setSpeed(id, 'forward', 1);

      expect(mesh.physics).to.exist;
      expect(mesh.metadata.physicsType).to.equal('DYNAMIC');
    });
  });

  describe('moveToObject method @physics', function () {
    const ids = [];

    afterEach(function () {
      ids.forEach((id) => flock.dispose(id));
      ids.length = 0;
    });

    async function makeBox(id, position, physics) {
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position });
      await flock.setPhysics(id, physics);
      ids.push(id);
      return flock.scene.getMeshByName(id);
    }

    async function makeScene(prefix, targetPosition, targetPhysics = 'STATIC') {
      await flock.createBox(`${prefix}Gnd`, {
        width: 100,
        height: 1,
        depth: 100,
        position: [0, -0.5, 0],
      });
      await flock.setPhysics(`${prefix}Gnd`, 'STATIC');
      ids.push(`${prefix}Gnd`);
      const mover = await makeBox(`${prefix}Mover`, [0, 0.5, 0], 'DYNAMIC');
      const target = await makeBox(`${prefix}Target`, targetPosition, targetPhysics);
      await new Promise((r) => setTimeout(r, 200));
      return { mover, target };
    }

    it('stops against a solid target and faces it', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoA', [6, 0.5, 0]);
      await flock.moveToObject('mtoAMover', 'mtoATarget', { speed: 4 });

      expect(mover.position.x).to.be.within(4.5, 5.2);
      expect(mover.position.z).to.be.closeTo(0, 0.2);
      const v = mover.physics.getLinearVelocity();
      expect(Math.hypot(v.x, v.z)).to.be.below(0.5);
      const facing = mover.forward.negate();
      expect(facing.x).to.be.above(0.9);
    });

    it('arrives on a target without physics', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoB', [0, 0.5, -5], 'NONE');
      await flock.moveToObject('mtoBMover', 'mtoBTarget', { speed: 5 });

      expect(mover.position.x).to.be.closeTo(0, 0.15);
      expect(mover.position.z).to.be.closeTo(-5, 0.15);
    });

    it('turns round before setting off towards a target behind it', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoM', [0, 0.5, 4], 'NONE');
      const facingZ = () => {
        mover.computeWorldMatrix(true);
        return -mover.forward.z;
      };
      expect(facingZ()).to.be.below(-0.9);
      let zWhenSideways = null;
      const tracking = flock.scene.onAfterPhysicsObservable.add(() => {
        if (zWhenSideways === null && facingZ() > 0) zWhenSideways = mover.position.z;
      });
      await flock.moveToObject('mtoMMover', 'mtoMTarget', { speed: 4 });
      flock.scene.onAfterPhysicsObservable.remove(tracking);

      expect(zWhenSideways).to.be.below(0.1);
      expect(mover.position.z).to.be.closeTo(4, 0.15);
      expect(facingZ()).to.be.above(0.95);
    });

    it('slows down as it arrives', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoI', [0, 0.5, -6], 'NONE');
      const samples = [];
      const observer = flock.scene.onAfterPhysicsObservable.add(() => {
        const v = mover.physics.getLinearVelocity();
        samples.push({ z: mover.position.z, speed: Math.hypot(v.x, v.z) });
      });
      await flock.moveToObject('mtoIMover', 'mtoITarget', { speed: 4 });
      flock.scene.onAfterPhysicsObservable.remove(observer);

      const cruising = samples.filter((s) => s.z < -1 && s.z > -3);
      const arriving = samples.filter((s) => s.z < -5.6 && s.z > -5.9);
      expect(Math.max(...cruising.map((s) => s.speed))).to.be.above(3.5);
      expect(arriving.length).to.be.above(0);
      expect(Math.max(...arriving.map((s) => s.speed))).to.be.below(2);
      expect(mover.position.z).to.be.closeTo(-6, 0.15);
    });

    it('heads off a target crossing in front', async function () {
      this.timeout(10000);
      const { mover, target } = await makeScene('mtoJ', [-6, 0.5, -6], 'NONE');
      const crossing = flock.scene.onBeforeRenderObservable.add(() => {
        const dt = flock.scene.getEngine().getDeltaTime() / 1000;
        target.position.x = Math.min(target.position.x + 3 * dt, 3);
      });
      let minX = 0;
      const tracking = flock.scene.onAfterPhysicsObservable.add(() => {
        minX = Math.min(minX, mover.position.x);
      });
      await flock.moveToObject('mtoJMover', 'mtoJTarget', { speed: 4 });
      flock.scene.onBeforeRenderObservable.remove(crossing);
      flock.scene.onAfterPhysicsObservable.remove(tracking);

      expect(minX).to.be.above(-1.6);
      expect(mover.position.x).to.be.closeTo(target.position.x, 0.15);
      expect(mover.position.z).to.be.closeTo(-6, 0.15);
    });

    it('measures target speed correctly on slow frames', async function () {
      this.timeout(10000);
      const { target } = await makeScene('mtoL', [0, 0.5, -30], 'NONE');
      const engine = flock.scene.getEngine();
      const getDeltaTime = engine.getDeltaTime;
      engine.getDeltaTime = () => 200;
      const crossing = flock.scene.onBeforeRenderObservable.add(() => {
        target.position.x += 12 * 0.2;
      });
      let targetVX;
      try {
        flock.moveToObject('mtoLMover', 'mtoLTarget', { speed: 4 });
        await new Promise((r) => setTimeout(r, 500));
        targetVX = flock.scene.getMeshByName('mtoLMover')._moveToObject?.targetVX;
      } finally {
        flock.scene.onBeforeRenderObservable.remove(crossing);
        engine.getDeltaTime = getDeltaTime;
        flock.setSpeed('mtoLMover', 'all', 0);
      }

      expect(targetVX).to.be.closeTo(12, 1);
    });

    it('wanders off the straight line and still arrives', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoK', [0, 0.5, -10], 'NONE');
      let maxSideways = 0;
      const tracking = flock.scene.onAfterPhysicsObservable.add(() => {
        maxSideways = Math.max(maxSideways, Math.abs(mover.position.x));
      });
      const random = Math.random;
      Math.random = () => 0;
      let arrived;
      try {
        arrived = flock.moveToObject('mtoKMover', 'mtoKTarget', { speed: 4, wander: true });
        while (!mover._moveToObject) await new Promise((r) => setTimeout(r, 0));
      } finally {
        Math.random = random;
      }
      await arrived;
      flock.scene.onAfterPhysicsObservable.remove(tracking);

      expect(maxSideways).to.be.above(0.5);
      expect(mover.position.x).to.be.closeTo(0, 0.15);
      expect(mover.position.z).to.be.closeTo(-10, 0.15);
    });

    it('stops a gap away on the near side', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoC', [-6, 0.5, 0]);
      await flock.moveToObject('mtoCMover', 'mtoCTarget', { side: 'near', gap: 1, speed: 4 });

      expect(mover.position.x).to.be.closeTo(-4, 0.2);
    });

    it('follows a target that moves', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoD', [0, 0.5, 6], 'NONE');
      const arrived = flock.moveToObject('mtoDMover', 'mtoDTarget', { speed: 4 });
      await new Promise((r) => setTimeout(r, 300));
      await flock.positionAt('mtoDTarget', { x: 5, y: 0, z: 0 });
      await arrived;

      expect(mover.position.x).to.be.closeTo(5, 0.15);
      expect(mover.position.z).to.be.closeTo(0, 0.15);
    });

    it('stays upright climbing a step', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoH', [8, 0.5, 0], 'NONE');
      await flock.createBox('mtoHStep', { width: 2, height: 0.3, depth: 6, position: [3, 0, 0] });
      await flock.setPhysics('mtoHStep', 'STATIC');
      ids.push('mtoHStep');
      await flock.moveToObject('mtoHMover', 'mtoHTarget', { speed: 4 });

      expect(mover.position.x).to.be.closeTo(8, 0.15);
      const up = flock.BABYLON.Vector3.TransformNormal(
        flock.BABYLON.Vector3.Up(),
        mover.computeWorldMatrix(true)
      ).normalize();
      expect(up.y).to.be.above(0.99);
    });

    it('keeps going when the target moves away faster', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoG', [0, 0.5, -3], 'NONE');
      const arrived = flock.moveToObject('mtoGMover', 'mtoGTarget', { speed: 3 });
      for (let i = 1; i <= 8; i++) {
        await new Promise((r) => setTimeout(r, 100));
        await flock.positionAt('mtoGTarget', { x: 0, y: 0, z: -3 - i });
      }
      expect(mover._moveToObject).to.exist;
      await arrived;
      expect(mover.position.z).to.be.closeTo(-11, 0.15);
    });

    it('ends when set speed takes over', async function () {
      this.timeout(10000);
      const { mover } = await makeScene('mtoE', [20, 0.5, 0]);
      let ended = false;
      flock.moveToObject('mtoEMover', 'mtoETarget', { speed: 3 }).then(() => (ended = true));
      await new Promise((r) => setTimeout(r, 300));
      flock.setSpeed('mtoEMover', 'all', 0);
      await new Promise((r) => setTimeout(r, 50));

      expect(ended).to.be.true;
      const x = mover.position.x;
      await new Promise((r) => setTimeout(r, 300));
      expect(mover.position.x).to.be.closeTo(x, 0.1);
    });
  });

  describe('setBounciness method @physics', function () {
    const boxIds = [];

    beforeEach(async function () {
      flock.scene ??= {};
    });

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it("sets restitution on the body's shape material", async function () {
      const id = 'boxBounciness';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      flock.setBounciness(id, 0.9);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.shape.material.restitution).to.be.closeTo(0.9, 1e-6);
      expect(mesh.metadata.bounciness).to.be.closeTo(0.9, 1e-6);
    });

    it('forces MAXIMUM restitution combine so the bounciest surface wins', async function () {
      const id = 'boxBouncinessCombine';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      flock.setBounciness(id, 0.5);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.shape.material.restitutionCombine).to.equal(
        flock.BABYLON.PhysicsMaterialCombineMode.MAXIMUM
      );
    });

    it('preserves the existing friction when changing bounciness', async function () {
      const id = 'boxBouncinessFriction';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.physics.shape.material = { ...mesh.physics.shape.material, friction: 0.42 };

      flock.setBounciness(id, 0.3);

      expect(mesh.physics.shape.material.restitution).to.be.closeTo(0.3, 1e-6);
      expect(mesh.physics.shape.material.friction).to.be.closeTo(0.42, 1e-6);
    });

    it('clamps the value to the 0..1 range', async function () {
      const id = 'boxBouncinessClamp';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);

      flock.setBounciness(id, 5);
      expect(mesh.physics.shape.material.restitution).to.equal(1);

      flock.setBounciness(id, -2);
      expect(mesh.physics.shape.material.restitution).to.equal(0);
    });

    it('defaults a fresh body to no bounce (restitution 0)', async function () {
      const id = 'boxBouncinessDefault';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.shape.material.restitution).to.equal(0);
    });

    it('keeps bounciness through a physics shape (capsule) swap', async function () {
      const id = 'boxBouncinessCapsule';
      await flock.createBox(id, { width: 1, height: 2, depth: 1, position: [0, 1, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      flock.setBounciness(id, 0.6);
      await flock.setPhysicsShape(id, 'CAPSULE');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.metadata.physicsShapeType).to.equal('CAPSULE');
      expect(mesh.physics.shape.material.restitution).to.be.closeTo(0.6, 1e-6);
    });

    it('re-applies the stored bounciness after a physics rebuild', async function () {
      const id = 'boxBouncinessRebuild';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      flock.setBounciness(id, 0.8);

      // Drop physics and re-add it — the new shape starts with the default
      // material, so without re-application the bounciness would be lost.
      await flock.setPhysics(id, 'NONE');
      await flock.setPhysics(id, 'DYNAMIC');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.shape.material.restitution).to.be.closeTo(0.8, 1e-6);
    });

    it('should handle missing physics gracefully', async function () {
      const id = 'boxBouncinessNoPhysics';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.physics.dispose();
      mesh.physics = null;

      let errorLogged = false;
      const originalConsoleError = console.error;
      console.error = () => {
        errorLogged = true;
      };

      flock.setBounciness(id, 0.5);

      console.error = originalConsoleError;
      expect(errorLogged).to.be.true;
    });
  });

  describe('setMass method @physics', function () {
    const boxIds = [];

    beforeEach(async function () {
      flock.scene ??= {};
    });

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it("sets mass on the body's mass properties", async function () {
      const id = 'boxMass';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      flock.setMass(id, 5);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.metadata.mass).to.equal(5);
      expect(mesh.physics.getMassProperties().mass).to.be.closeTo(5, 1e-6);
    });

    it('defaults a fresh body to mass 1', async function () {
      const id = 'boxMassDefault';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.getMassProperties().mass).to.be.closeTo(1, 1e-6);
    });

    it('clamps to a small positive minimum', async function () {
      const id = 'boxMassClamp';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);

      flock.setMass(id, 0);
      expect(mesh.physics.getMassProperties().mass).to.be.greaterThan(0);

      flock.setMass(id, -3);
      expect(mesh.physics.getMassProperties().mass).to.be.greaterThan(0);
    });

    it('same impulse moves a heavy object less than a light one', async function () {
      const lightId = 'boxMassLight';
      const heavyId = 'boxMassHeavy';
      await flock.createBox(lightId, { width: 1, height: 1, depth: 1, position: [0, 5, 0] });
      await flock.createBox(heavyId, { width: 1, height: 1, depth: 1, position: [0, 5, 0] });
      await flock.setPhysics(lightId, 'DYNAMIC');
      await flock.setPhysics(heavyId, 'DYNAMIC');
      boxIds.push(lightId, heavyId);

      flock.setMass(lightId, 1);
      flock.setMass(heavyId, 10);

      await flock.applyForce(lightId, { forceX: 10, forceY: 0, forceZ: 0 });
      await flock.applyForce(heavyId, { forceX: 10, forceY: 0, forceZ: 0 });

      const lightV = flock.scene.getMeshByName(lightId).physics.getLinearVelocity();
      const heavyV = flock.scene.getMeshByName(heavyId).physics.getLinearVelocity();
      expect(lightV.x).to.be.greaterThan(heavyV.x);
      expect(heavyV.x).to.be.greaterThan(0);
    });

    it('keeps mass through a physics shape (capsule) swap', async function () {
      const id = 'boxMassCapsule';
      await flock.createBox(id, { width: 1, height: 2, depth: 1, position: [0, 1, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      flock.setMass(id, 4);
      await flock.setPhysicsShape(id, 'CAPSULE');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.getMassProperties().mass).to.be.closeTo(4, 1e-6);
    });

    it('re-applies the stored mass after a physics rebuild', async function () {
      const id = 'boxMassRebuild';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      flock.setMass(id, 7);

      await flock.setPhysics(id, 'NONE');
      await flock.setPhysics(id, 'DYNAMIC');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.getMassProperties().mass).to.be.closeTo(7, 1e-6);
    });

    it('should handle missing physics gracefully', async function () {
      const id = 'boxMassNoPhysics';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.physics.dispose();
      mesh.physics = null;

      let errorLogged = false;
      const originalConsoleError = console.error;
      console.error = () => {
        errorLogged = true;
      };

      flock.setMass(id, 5);

      console.error = originalConsoleError;
      expect(errorLogged).to.be.true;
    });
  });

  describe('meshExists @physics', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should return true for an existing mesh', async function () {
      const id = 'boxMeshExists';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(id);

      expect(flock.meshExists(id)).to.be.true;
    });

    it('should return false for a non-existent mesh', function () {
      expect(flock.meshExists('doesNotExist')).to.be.false;
    });
  });

  describe('checkMeshesTouching @physics', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should return true when two meshes overlap', async function () {
      const id1 = 'boxTouching1';
      const id2 = 'boxTouching2';
      await flock.createBox(id1, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      await flock.createBox(id2, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(id1, id2);

      expect(flock.checkMeshesTouching(id1, id2)).to.be.true;
    });

    it('should return false when meshes do not overlap', async function () {
      const id1 = 'boxNotTouching1';
      const id2 = 'boxNotTouching2';
      await flock.createBox(id1, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      await flock.createBox(id2, {
        width: 1,
        height: 1,
        depth: 1,
        position: [100, 0, 0],
      });
      boxIds.push(id1, id2);

      expect(flock.checkMeshesTouching(id1, id2)).to.be.false;
    });
  });

  describe('up method @physics', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should apply upward impulse to a dynamic mesh @slow', async function () {
      const id = 'boxUp';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh).to.exist;

      flock.up(id, 10);

      await new Promise((r) => setTimeout(r, 200));

      const velocity = mesh.physics.getLinearVelocity();
      expect(velocity.y).to.be.greaterThan(0);
    });

    it('should log when mesh not found', function () {
      let logged = false;
      const originalConsoleLog = console.log;
      console.log = (...args) => {
        logged = true;
        originalConsoleLog(...args);
      };

      flock.up('nonExistentMesh', 5);

      console.log = originalConsoleLog;

      expect(logged).to.be.true;
    });
  });

  describe('setPhysics @physics', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should set motion type to STATIC', async function () {
      const id = 'boxSetPhysicsStatic';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(id);

      await flock.setPhysics(id, 'STATIC');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.STATIC);
    });

    it('should set motion type to DYNAMIC', async function () {
      const id = 'boxSetPhysicsDynamic';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(id);

      await flock.setPhysics(id, 'DYNAMIC');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.DYNAMIC);
    });

    it('should dispose physics body when set to NONE', async function () {
      const id = 'boxSetPhysicsNone';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
      });
      boxIds.push(id);

      await flock.setPhysics(id, 'NONE');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.physics).to.be.null;
    });

    describe('FLOATING', function () {
      function waitFrames(count) {
        return new Promise((r) => {
          let seen = 0;
          const cb = () => {
            if (++seen < count) return;
            flock.scene.onAfterRenderObservable.removeCallback(cb);
            r();
          };
          flock.scene.onAfterRenderObservable.add(cb);
        });
      }

      async function makeFloating(id) {
        await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 5, 0] });
        boxIds.push(id);
        await flock.setPhysics(id, 'FLOATING');
        return flock.scene.getMeshByName(id);
      }

      it('is dynamic with no gravity and stays at its height', async function () {
        this.timeout(8000);
        const mesh = await makeFloating('boxFloatHold');
        expect(mesh.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.DYNAMIC);
        expect(mesh.physics.getGravityFactor()).to.equal(0);
        const startY = mesh.position.y;
        await waitFrames(30);
        expect(mesh.position.y).to.be.closeTo(startY, 0.01);
      });

      it('falls again when set back to dynamic', async function () {
        this.timeout(8000);
        const mesh = await makeFloating('boxFloatBack');
        const startY = mesh.position.y;
        await flock.setPhysics('boxFloatBack', 'DYNAMIC');
        expect(mesh.physics.getGravityFactor()).to.equal(1);
        await waitFrames(20);
        expect(mesh.position.y).to.be.lessThan(startY - 0.1);
      });

      it('stays floating when set speed or move drive it', async function () {
        this.timeout(8000);
        const mesh = await makeFloating('boxFloatDrive');
        flock.setSpeed('boxFloatDrive', 'forward', 3);
        expect(mesh.metadata.physicsType).to.equal('FLOATING');
        flock.setSpeed('boxFloatDrive', 'all', 0);
        flock.moveForward('boxFloatDrive', 3);
        expect(mesh.metadata.physicsType).to.equal('FLOATING');
        expect(mesh.physics.getGravityFactor()).to.equal(0);
      });

      it('moves like on the ground and stops dead when move stops', async function () {
        this.timeout(8000);
        const mesh = await makeFloating('boxFloatMove');
        const startY = mesh.position.y;
        const drive = () => flock.moveForward('boxFloatMove', 5);
        flock.scene.onBeforeRenderObservable.add(drive);
        await waitFrames(20);
        const moving = mesh.physics.getLinearVelocity();
        expect(Math.hypot(moving.x, moving.z)).to.be.closeTo(5, 0.3);

        flock.scene.onBeforeRenderObservable.removeCallback(drive);
        mesh.physics.setLinearVelocity(new flock.BABYLON.Vector3(0, 2, 0));
        await waitFrames(3);
        expect(mesh.physics.getLinearVelocity().length()).to.be.lessThan(0.01);
        expect(mesh.position.y).to.be.closeTo(startY, 0.1);
      });

      it('restores character gravity when a moved object goes back to dynamic', async function () {
        this.timeout(8000);
        const mesh = await makeFloating('boxFloatChar');
        flock.moveForward('boxFloatChar', 3);
        expect(mesh.physics.getGravityFactor()).to.equal(0);
        await flock.setPhysics('boxFloatChar', 'DYNAMIC');
        expect(mesh.physics.getGravityFactor()).to.equal(3);
      });

      it('does not jump', async function () {
        this.timeout(8000);
        const mesh = await makeFloating('boxFloatJump');
        const startY = mesh.position.y;
        flock.jump('boxFloatJump');
        expect(mesh.physics.getLinearVelocity().y).to.equal(0);
        await waitFrames(10);
        expect(mesh.position.y).to.be.closeTo(startY, 0.01);
      });

      it('keeps no gravity when the physics shape is rebuilt', async function () {
        const mesh = await makeFloating('boxFloatShape');
        flock.setPhysicsShape('boxFloatShape', 'CAPSULE');
        expect(mesh.metadata.physicsType).to.equal('FLOATING');
        expect(mesh.physics.getGravityFactor()).to.equal(0);
      });

      it('passes no gravity on to clones', async function () {
        await makeFloating('boxFloatSrc');
        const cloneName = flock.cloneMesh({
          sourceMeshName: 'boxFloatSrc',
          cloneId: 'boxFloatSrc__1',
          cloneName: 'boxFloatClone',
        });
        const clone = await flock.whenModelReady(cloneName);
        boxIds.push(clone.name);
        expect(clone.metadata.physicsType).to.equal('FLOATING');
        expect(clone.physics.getGravityFactor()).to.equal(0);
      });
    });
  });

  describe('isTouchingSurface @physics', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((boxId) => {
        flock.dispose(boxId);
      });
      boxIds.length = 0;
    });

    it('should return false when mesh is in the air', async function () {
      const id = 'boxInAir';
      await flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 10, 0],
      });
      boxIds.push(id);

      expect(flock.isTouchingSurface(id)).to.be.false;
    });

    it('should return false and log when mesh does not exist', function () {
      let logged = false;
      const originalConsoleLog = console.log;
      console.log = (...args) => {
        logged = true;
        originalConsoleLog(...args);
      };

      const result = flock.isTouchingSurface('nonExistentMesh');

      console.log = originalConsoleLog;

      expect(result).to.be.false;
      expect(logged).to.be.true;
    });
  });

  describe('setPhysicsShape @physics', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((id) => {
        try {
          flock.dispose(id);
        } catch (e) {
          console.warn(`Failed to dispose ${id}:`, e);
        }
      });
      boxIds.length = 0;
    });

    it('should set physicsShapeType to CAPSULE on the mesh metadata', async function () {
      const id = 'physicsShapeBox1';
      flock.createBox(id, {
        width: 1,
        height: 2,
        depth: 1,
        position: [0, 1, 0],
      });
      boxIds.push(id);

      await flock.setPhysicsShape(id, 'CAPSULE');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.metadata.physicsShapeType).to.equal('CAPSULE');
    });

    it('should set physicsShapeType to MESH on the mesh metadata', async function () {
      const id = 'physicsShapeBox2';
      flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [3, 0, 0],
      });
      boxIds.push(id);

      await flock.setPhysicsShape(id, 'MESH');

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh.metadata.physicsShapeType).to.equal('MESH');
    });
  });

  describe('showPhysics @physics', function () {
    it('should not throw when called', function () {
      expect(() => flock.showPhysics()).to.not.throw();
    });

    it('should not throw when called with false', function () {
      expect(() => flock.showPhysics(false)).to.not.throw();
    });
  });

  describe('jump method @physics', function () {
    const ids = [];
    const V3 = (x, y, z) => new flock.BABYLON.Vector3(x, y, z);
    // Characters fall at 3x scene gravity (CHARACTER_GRAVITY_FACTOR in api/movement.js).
    const G = 9.81 * 3;

    beforeEach(function () {
      flock.scene ??= {};
    });

    afterEach(function () {
      ids.forEach((id) => flock.dispose(id));
      ids.length = 0;
    });

    // Static ground + a dynamic 1x1x1 character resting on it, settled so the
    // ground check reports it grounded.
    async function makeGroundAndChar(groundId, charId, pos = [0, 0.5, 0]) {
      await flock.createBox(groundId, {
        width: 100,
        height: 1,
        depth: 100,
        position: [0, -0.5, 0],
      });
      await flock.setPhysics(groundId, 'STATIC');
      ids.push(groundId);
      await flock.createBox(charId, { width: 1, height: 1, depth: 1, position: pos });
      await flock.setPhysics(charId, 'DYNAMIC');
      ids.push(charId);
      await new Promise((r) => setTimeout(r, 250));
      return flock.scene.getMeshByName(charId);
    }

    it('sets an upward takeoff velocity for the requested height (v = sqrt(2gh))', async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndChar('jGndHeight', 'jCharHeight');
      flock.jump('jCharHeight', { jumpHeight: 1.5 });
      // Sample immediately — the takeoff velocity is what we assert, not the arc.
      const v = mesh.physics.getLinearVelocity();
      expect(v.y).to.be.closeTo(Math.sqrt(2 * G * 1.5), 0.4);
    });

    it('preserves horizontal velocity (carries run speed as momentum)', async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndChar('jGndMom', 'jCharMom');
      mesh.physics.setLinearVelocity(V3(4, 0, -2));
      flock.jump('jCharMom', { jumpHeight: 1.5 });
      const v = mesh.physics.getLinearVelocity();
      expect(v.x).to.be.closeTo(4, 0.05);
      expect(v.z).to.be.closeTo(-2, 0.05);
      expect(v.y).to.be.greaterThan(4);
    });

    it('carries movement momentum into the jump', async function () {
      this.timeout(10000);
      const mesh = await makeGroundAndChar('jGndMove', 'jCharMove');
      // Drive it horizontally through the shared movement core (same path the
      // move blocks use), so the body has real movement velocity.
      flock.setSpeed('jCharMove', 'x_coordinate', 5); // world +X
      await new Promise((r) => setTimeout(r, 800));
      const vBefore = mesh.physics.getLinearVelocity();
      expect(vBefore.x).to.be.closeTo(5, 1); // actually moving

      flock.jump('jCharMove', { jumpHeight: 1.5 });
      const vAfter = mesh.physics.getLinearVelocity();
      expect(vAfter.x).to.be.closeTo(vBefore.x, 0.6); // horizontal momentum carried
      expect(vAfter.y).to.be.greaterThan(4); // and it took off
    });

    it('jump velocity survives a following movement update (clamp exemption)', async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndChar('jGndClamp', 'jCharClamp');
      flock.jump('jCharClamp', { jumpHeight: 2.0 }); // v ~ 6.26, above the 3 m/s clamp
      const vJump = mesh.physics.getLinearVelocity().y;
      expect(vJump).to.be.greaterThan(3.5);
      // A normal movement frame clamps vertical to <= 3 to stop ramp-launching;
      // the in-progress jump must be exempt so the takeoff survives.
      flock.applyGroundedMovement(mesh, V3(3, 0, 0));
      expect(mesh.physics.getLinearVelocity().y).to.be.greaterThan(3.5);
    });

    it('air control converges the same amount regardless of frame rate', async function () {
      this.timeout(8000);
      const mesh = await makeGroundAndChar('jGndFps', 'jCharFps');

      // Drive the airborne air-control path at two frame granularities over the
      // same total simulated time; the dt-normalised formulas should converge to
      // (nearly) the same horizontal velocity. Fake "airborne" by lifting the
      // mesh above the ground and expiring coyote time; no physics steps run
      // between the synchronous calls, so only our math changes the velocity.
      const runSteps = (steps, dtMs) => {
        mesh.position.y = 20; // ground check misses -> airborne branch
        mesh._lastGroundedAt = 0; // expire coyote
        mesh._jumpUntilGrounded = false;
        mesh.physics.setLinearVelocity(V3(5, 0, 0)); // initial momentum along +x
        for (let i = 0; i < steps; i++) {
          // Pretend the previous movement frame was dtMs ago.
          mesh._lastMoveForwardMs =
            (typeof performance !== 'undefined' && performance.now
              ? performance.now()
              : Date.now()) - dtMs;
          flock.applyGroundedMovement(mesh, V3(0, 0, 5)); // steer toward +z
        }
        return mesh.physics.getLinearVelocity().clone();
      };

      // Both cover the same 0.3s of simulated time, and both per-step dts stay
      // within applyGroundedMovement's [1/240, 1/15] clamp so neither run is
      // truncated — otherwise the coarse run would be clamped and never converge.
      const coarse = runSteps(6, 50); // 6 x 50ms = 0.3s (50ms < 1/15s ≈ 66.7ms)
      const fine = runSteps(30, 10); // 30 x 10ms = 0.3s

      expect(fine.x).to.be.closeTo(coarse.x, 0.4);
      expect(fine.z).to.be.closeTo(coarse.z, 0.4);
    });

    it('does nothing when the mesh does not exist', function () {
      expect(() => flock.jump('nonExistentJumpMesh', { jumpHeight: 1 })).to.not.throw();
    });
  });

  describe('static bodies follow movement blocks @physics', function () {
    const ids = [];
    const settle = () => new Promise((resolve) => setTimeout(resolve, 300));

    const createStaticBox = async (id, position = [0, 0, 0]) => {
      flock.createBox(id, { width: 1, height: 1, depth: 2, position });
      ids.push(id);
      await flock.setPhysics(id, 'STATIC');
      return flock.scene.getMeshByName(id);
    };

    const expectBodyOnMesh = (mesh) => {
      mesh.computeWorldMatrix(true);
      const [bodyPosition, bodyRotation] = flock.hk._hknp.HP_Body_GetQTransform(
        mesh.physics._pluginData.hpBodyId
      )[1];
      const origin = mesh.physics._pluginData.worldRegion?.floatingOrigin ?? { x: 0, y: 0, z: 0 };
      const position = mesh.getAbsolutePosition();
      expect(bodyPosition[0] + origin.x, 'body x').to.be.closeTo(position.x, 0.01);
      expect(bodyPosition[1] + origin.y, 'body y').to.be.closeTo(position.y, 0.01);
      expect(bodyPosition[2] + origin.z, 'body z').to.be.closeTo(position.z, 0.01);
      const rotation = mesh.absoluteRotationQuaternion;
      const dot =
        bodyRotation[0] * rotation.x +
        bodyRotation[1] * rotation.y +
        bodyRotation[2] * rotation.z +
        bodyRotation[3] * rotation.w;
      expect(Math.abs(dot), 'body rotation').to.be.closeTo(1, 0.001);
    };

    const expectStatic = (mesh) => {
      expect(mesh.physics.getMotionType(), 'motion type').to.equal(
        flock.BABYLON.PhysicsMotionType.STATIC
      );
    };

    afterEach(function () {
      ids.forEach((id) => flock.dispose(id));
      ids.length = 0;
    });

    const cases = {
      positionAt: (id) => flock.positionAt(id, { x: 3, y: 0, z: 2 }),
      moveByVector: (id) => flock.moveByVector(id, { x: 2, y: 0, z: 1 }),
      moveTo: async (id) => {
        await createStaticBox(`${id}Target`, [4, 0, -2]);
        await flock.moveTo(id, { target: `${id}Target` });
      },
      rotate: (id) => flock.rotate(id, { y: 90 }),
      rotateTo: (id) => flock.rotateTo(id, { x: 0, y: 90, z: 0 }),
      glideTo: (id) => flock.glideTo(id, { x: 3, y: 0, z: 2, duration: 0.2 }),
      rotateAnim: (id) => flock.rotateAnim(id, { y: 90, duration: 0.2 }),
      positionKeyFrames: (id) =>
        flock.animateKeyFrames(id, {
          keyframes: [
            { duration: 0, value: '0 0 0' },
            { duration: 0.2, value: '3 0 2' },
          ],
          property: 'position',
        }),
      rotationKeyFrames: (id) =>
        flock.animateKeyFrames(id, {
          keyframes: [
            { duration: 0, value: '0 0 0' },
            { duration: 0.2, value: '0 90 0' },
          ],
          property: 'rotation',
        }),
      lookAt: async (id) => {
        await createStaticBox(`${id}Target`, [4, 0, 4]);
        await flock.lookAt(id, { target: `${id}Target` });
      },
      reverseGlide: (id) => flock.glideTo(id, { x: 3, y: 0, z: 2, duration: 0.2, reverse: true }),
      glideWhileSpinning: (id) =>
        Promise.all([
          flock.glideTo(id, { x: 3, y: 0, z: 2, duration: 0.2 }),
          flock.rotateAnim(id, { y: 90, duration: 0.4 }),
        ]),
    };

    Object.entries(cases).forEach(([name, move]) => {
      it(`${name} moves the collider and leaves the body static`, async function () {
        const id = `staticFollow_${name}`;
        const mesh = await createStaticBox(id);
        await move(id);
        await settle();
        expectBodyOnMesh(mesh);
        expectStatic(mesh);
      });
    });

    const childCases = {
      rotateAnim: (id) => flock.rotateAnim(id, { y: 90, duration: 0.2 }),
      positionAt: (id) => flock.positionAt(id, { x: 3, y: 0, z: 2 }),
    };

    it('keeps a physics type set during a glide once the glide ends', async function () {
      const id = 'staticFollow_setDuringGlide';
      const mesh = await createStaticBox(id);
      await flock.setPhysics(id, 'ANIMATED');
      const glide = flock.glideTo(id, { x: 3, y: 0, z: 2, duration: 0.4 });
      await new Promise((resolve) => setTimeout(resolve, 150));
      await flock.setPhysics(id, 'STATIC');
      await glide;
      await settle();
      expectBodyOnMesh(mesh);
      expectStatic(mesh);
    });

    it('restores a body rebuilt during a glide', async function () {
      const id = 'staticFollow_rebuildDuringGlide';
      const mesh = await createStaticBox(id);
      const glide = flock.glideTo(id, { x: 3, y: 0, z: 2, duration: 0.4 });
      await new Promise((resolve) => setTimeout(resolve, 150));
      await flock.scale(id, { x: 1.5, y: 1.5, z: 1.5 });
      await glide;
      await settle();
      expectBodyOnMesh(mesh);
      expectStatic(mesh);
    });

    it('a looping glide jumps its collider back to the start instead of sweeping it', async function () {
      const id = 'staticFollow_loopWrap';
      const mesh = await createStaticBox(id);
      let maxSpeed = 0;
      const observer = flock.scene.onAfterPhysicsObservable.add(() => {
        const velocity = mesh.physics?.getLinearVelocity?.();
        if (velocity) maxSpeed = Math.max(maxSpeed, velocity.length());
      });
      flock.glideTo(id, { x: 0, y: 0, z: 5, duration: 0.25, loop: true });
      await new Promise((resolve) => setTimeout(resolve, 800));
      flock.scene.onAfterPhysicsObservable.remove(observer);
      flock.scene.stopAnimation(mesh);
      await settle();

      expect(maxSpeed, 'collider speed').to.be.lessThan(40);
      expectStatic(mesh);
    });

    Object.entries(childCases).forEach(([name, move]) => {
      it(`${name} of a parent moves a static child's collider too`, async function () {
        const id = `staticFollowParent_${name}`;
        await createStaticBox(id);
        const child = await createStaticBox(`${id}Child`, [0, 0, 3]);
        await flock.setParent(id, `${id}Child`);
        await move(id);
        await settle();
        expectBodyOnMesh(child);
        expectStatic(child);
      });
    });
  });

  describe('physics added after DO @physics', function () {
    const ids = [];

    afterEach(function () {
      ids.forEach((id) => flock.dispose(id));
      ids.length = 0;
    });

    const bodyCount = () => flock.scene.getPhysicsEngine().getBodies().length;
    const frames = (count) =>
      new Promise((resolve) => {
        let left = count;
        const tick = () => (--left <= 0 ? resolve() : requestAnimationFrame(tick));
        requestAnimationFrame(tick);
      });
    const until = async (condition) => {
      for (let i = 0; i < 120 && !condition(); i++) await frames(1);
    };

    function createBox(id, options = {}) {
      const name = flock.createBox(id, {
        width: 1,
        height: 1,
        depth: 1,
        position: [0, 0, 0],
        ...options,
      });
      ids.push(name);
      return flock.scene.getMeshByName(name);
    }

    it('gives an object without a DO its body straight away', function () {
      const mesh = createBox('afterDo_noDo');
      expect(mesh.physics).to.exist;
      expect(mesh.isEnabled()).to.be.true;
    });

    it('never builds a body when the DO sets physics none', async function () {
      const before = bodyCount();
      const mesh = createBox('afterDo_none', { hasDo: true });
      let duringDo;
      await flock.runDo(mesh.name, async (name) => {
        await flock.setPhysics(name, 'NONE');
        duringDo = { physics: mesh.physics, visible: mesh.isEnabled() };
      });

      expect(duringDo.physics).to.not.exist;
      expect(duringDo.visible).to.be.false;
      expect(mesh.physics).to.not.exist;
      expect(mesh.isEnabled()).to.be.true;
      expect(bodyCount()).to.equal(before);
    });

    it('builds the body after the DO with the motion type it set', async function () {
      const mesh = createBox('afterDo_dynamic', { hasDo: true });
      let duringDo;
      await flock.runDo(mesh.name, async (name) => {
        await flock.setPhysics(name, 'DYNAMIC');
        duringDo = mesh.physics;
      });

      expect(duringDo).to.not.exist;
      expect(mesh.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.DYNAMIC);
    });

    it('builds a body later for an object whose DO set physics none', async function () {
      const mesh = createBox('afterDo_noneThenStatic', { hasDo: true });
      await flock.runDo(mesh.name, (name) => flock.setPhysics(name, 'NONE'));
      await flock.setPhysics(mesh.name, 'STATIC');

      expect(mesh.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.STATIC);
      expect(mesh.physics.shape).to.be.instanceOf(flock.BABYLON.PhysicsShapeBox);
    });

    it('applies mass set in the DO to the body built after it', async function () {
      const mesh = createBox('afterDo_mass', { hasDo: true });
      await flock.runDo(mesh.name, async (name) => {
        await flock.setPhysics(name, 'DYNAMIC');
        flock.setMass(name, 3);
      });

      expect(mesh.physics.getMassProperties().mass).to.be.closeTo(3, 1e-6);
    });

    it('builds the body early for a force applied in the DO', async function () {
      const mesh = createBox('afterDo_force', { hasDo: true });
      let duringDo;
      await flock.runDo(mesh.name, async (name) => {
        await flock.setPhysics(name, 'DYNAMIC');
        flock.applyForce(name, { forceY: 1 });
        duringDo = mesh.physics;
      });

      expect(duringDo).to.exist;
      expect(mesh.physics).to.equal(duringDo);
      expect(mesh.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.DYNAMIC);
    });

    it('fits the body to a resize made in the DO', async function () {
      const mesh = createBox('afterDo_resize', { hasDo: true });
      await flock.runDo(mesh.name, (name) => flock.resize(name, { width: 4, height: 1, depth: 1 }));

      const { minimum, maximum } = mesh.physics.shape.getBoundingBox();
      expect(maximum.x - minimum.x).to.be.closeTo(4, 1e-3);
    });

    it('gives clones of an object whose DO set physics none no body', async function () {
      const source = createBox('afterDo_cloneSrc', { hasDo: true });
      await flock.runDo(source.name, (name) => flock.setPhysics(name, 'NONE'));
      const before = bodyCount();

      const cloneName = flock.cloneMesh({ sourceMeshName: source.name, cloneId: 'afterDo_clone' });
      ids.push(cloneName);
      const clone = await flock.whenModelReady(cloneName);
      await frames(3);

      expect(clone.physics).to.not.exist;
      expect(bodyCount()).to.equal(before);
    });

    it('keeps a hide made in the DO once the DO ends', async function () {
      const mesh = createBox('afterDo_hide', { hasDo: true });
      await flock.runDo(mesh.name, (name) => flock.hide(name));

      expect(mesh.isEnabled()).to.be.false;
      expect(mesh.physics).to.exist;
      await flock.show(mesh.name);
      expect(mesh.isEnabled()).to.be.true;
    });

    it('hides a clone and holds its body until its DO has run', async function () {
      const source = createBox('afterDo_hiddenCloneSrc');
      let duringDo;
      const cloneName = flock.cloneMesh({
        sourceMeshName: source.name,
        cloneId: 'afterDo_hiddenClone',
        callback: async (name) => {
          const clone = flock.scene.getMeshByName(name);
          duringDo = { physics: clone.physics, shown: clone.isEnabled() };
          await flock.setPhysics(name, 'DYNAMIC');
        },
      });
      ids.push(cloneName);
      const clone = await flock.whenModelReady(cloneName);
      expect(clone.isEnabled()).to.be.false;
      await until(() => clone.physics);

      expect(duringDo.physics).to.not.exist;
      expect(duringDo.shown).to.be.false;
      expect(clone.isEnabled()).to.be.true;
      expect(clone.physics.getMotionType()).to.equal(flock.BABYLON.PhysicsMotionType.DYNAMIC);
    });

    it('lets a linked clone hidden during its DO keep following its source', async function () {
      const source = createBox('afterDo_linkedSrc');
      const cloneName = flock.cloneMesh({
        sourceMeshName: source.name,
        cloneId: 'afterDo_linked',
        mode: 'linked',
        callback: () => {},
      });
      ids.push(cloneName);
      const clone = await flock.whenModelReady(cloneName);
      await until(() => clone.isEnabled());
      await frames(2);
      expect(clone.isEnabled()).to.be.true;

      await flock.hide(source.name);
      await frames(2);
      expect(clone.isEnabled()).to.be.false;
    });

    it('sets the physics type of linked clones with their source', async function () {
      const source = createBox('afterDo_linkedPhysicsSrc');
      const linkedName = flock.cloneMesh({
        sourceMeshName: source.name,
        cloneId: 'afterDo_linkedPhysics',
        mode: 'linked',
      });
      const ownName = flock.cloneMesh({
        sourceMeshName: source.name,
        cloneId: 'afterDo_linkedPhysicsOwn',
        mode: 'linked',
      });
      const copyName = flock.cloneMesh({
        sourceMeshName: source.name,
        cloneId: 'afterDo_linkedPhysicsCopy',
      });
      ids.push(linkedName, ownName, copyName);
      const [linked, own, copy] = await Promise.all(
        [linkedName, ownName, copyName].map((name) => flock.whenModelReady(name))
      );
      await flock.setPhysics(ownName, 'STATIC');
      await flock.setPhysics(source.name, 'ANIMATED');

      const { ANIMATED, STATIC } = flock.BABYLON.PhysicsMotionType;
      expect(linked.physics.getMotionType()).to.equal(ANIMATED);
      expect(own.physics.getMotionType()).to.equal(STATIC);
      expect(copy.physics.getMotionType()).to.not.equal(ANIMATED);
    });

    it('gives clones of an object with a body their own body', async function () {
      const source = createBox('afterDo_cloneBodySrc');
      const cloneName = flock.cloneMesh({
        sourceMeshName: source.name,
        cloneId: 'afterDo_cloneBody',
      });
      ids.push(cloneName);
      const clone = await flock.whenModelReady(cloneName);

      expect(clone.physics).to.exist;
      expect(clone.physics).to.not.equal(source.physics);
      expect(clone.physics.shape).to.equal(source.physics.shape);
    });

    it('never builds a body for a model whose DO sets physics none', async function () {
      this.timeout(20000);
      const id = flock.createObject({
        modelName: 'tree.glb',
        modelId: 'afterDo_tree',
        position: { x: 5, y: 0, z: 5 },
        callback: (name) => flock.setPhysics(name, 'NONE'),
      });
      ids.push(id);
      const tree = await flock.whenModelReady(id);
      await flock._whenHierarchySettled(tree);

      expect(tree.physics).to.not.exist;
    });

    it('gives a model without a DO its body', async function () {
      this.timeout(20000);
      const id = flock.createObject({
        modelName: 'tree.glb',
        modelId: 'afterDo_treeBody',
        position: { x: -5, y: 0, z: 5 },
      });
      ids.push(id);
      const tree = await flock.whenModelReady(id);

      expect(tree.physics).to.exist;
    });
  });
}

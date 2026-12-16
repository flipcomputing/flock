import { expect } from 'chai';

async function driveForward(flock, id, speed, durationMs, callIntervalMs) {
  const mesh = flock.scene.getMeshByName(id);
  const startX = mesh.position.x;
  const startZ = mesh.position.z;
  const start = Date.now();
  while (Date.now() - start < durationMs) {
    flock.moveForward(id, speed);
    await new Promise((r) => setTimeout(r, callIntervalMs));
  }
  return { x: mesh.position.x - startX, z: mesh.position.z - startZ };
}

export function runMovementTests(flock) {
  describe('moveForward @movement', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((id) => flock.dispose(id));
      boxIds.length = 0;
    });

    it('should do nothing when mesh does not exist', function () {
      expect(() => flock.moveForward('nonExistentMesh', 5)).to.not.throw();
    });

    it('should do nothing when speed is 0', async function () {
      const id = 'boxMoveForwardZeroSpeed';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      await new Promise((r) => setTimeout(r, 200));

      expect(() => flock.moveForward(id, 0)).to.not.throw();
    });

    // A phone aimed down at an AR diorama leaves forward almost vertical, so its horizontal part
    // is noise. The heading has to come from the level right vector instead.
    it('steers by the right vector when the camera looks straight down', async function () {
      const groundId = 'groundLookDownSteering';
      await flock.createBox(groundId, { width: 20, height: 1, depth: 20, position: [0, -1, 0] });
      await flock.setPhysics(groundId, 'STATIC');
      boxIds.push(groundId);

      const id = 'boxLookDownSteering';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);
      await new Promise((r) => setTimeout(r, 200));

      const mesh = flock.scene.getMeshByName(id);
      const camera = flock.scene.activeCamera;
      const realGetDirection = camera.getDirectionToRef.bind(camera);
      // Aimed 85 degrees down and rolled 30 degrees. Forward's horizontal part is 0.087 long and
      // points +Z; the level right vector puts the screen's own forward 30 degrees off that.
      camera.getDirectionToRef = (axis, result) =>
        axis.z === 1 ? result.set(0, -0.996, 0.0872) : result.set(0.866, 0.0436, 0.498);

      try {
        flock.moveForward(id, 5);
      } finally {
        camera.getDirectionToRef = realGetDirection;
      }

      // Square to that right is (-0.498, 0, 0.866). Flattening forward would have given +Z.
      const velocity = mesh.physics.getLinearVelocity();
      expect(velocity.x).to.be.lessThan(-1);
      expect(velocity.z).to.be.greaterThan(1);
    });

    it('moves an object that has no physics capsule yet', async function () {
      const groundId = 'groundMoveForwardNoCapsule';
      await flock.createBox(groundId, { width: 20, height: 1, depth: 20, position: [0, -1, 0] });
      await flock.setPhysics(groundId, 'STATIC');
      boxIds.push(groundId);

      const id = 'boxMoveForwardNoCapsule';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      await new Promise((r) => setTimeout(r, 200));

      const mesh = flock.scene.getMeshByName(id);
      expect(mesh).to.exist;
      expect(mesh.metadata?.physicsCapsule).to.be.undefined;

      flock.moveForward(id, 5);

      expect(mesh.metadata.physicsCapsule.radius).to.be.closeTo(0.5, 0.01);
      const velAfter = mesh.physics.getLinearVelocity();
      expect(Math.hypot(velAfter.x, velAfter.z)).to.be.closeTo(5, 0.3);
    });

    it('ground walking distance is independent of call rate @slow', async function () {
      this.timeout(5000);

      const groundId = 'boxGroundWalkGround';
      await flock.createBox(groundId, {
        width: 100,
        height: 0.5,
        depth: 100,
        position: [0, -0.25, 0],
      });
      await flock.setPhysics(groundId, 'STATIC');
      boxIds.push(groundId);

      const id = 'boxGroundWalkRate';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0.5, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.metadata = mesh.metadata || {};
      mesh.metadata.constraint = true; // skip stabiliser so velocity persists between physics steps
      mesh.metadata.physicsCapsule = {
        radius: 0.5,
        height: 0.9,
        localCenter: { x: 0, y: 0, z: 0 },
      };

      await new Promise((r) => setTimeout(r, 300));

      const B = flock.BABYLON;
      const speed = 5;
      const duration = 1000;
      const distances = [];

      for (const interval of [6, 16, 33]) {
        mesh.position.set(0, 0.5, 0);
        mesh._lastMoveForwardMs = undefined;
        mesh.physics.setLinearVelocity(new B.Vector3(0, 0, 0));
        mesh.physics.setAngularVelocity(new B.Vector3(0, 0, 0));
        await new Promise((r) => setTimeout(r, 150));

        const disp = await driveForward(flock, id, speed, duration, interval);
        distances.push(Math.sqrt(disp.x * disp.x + disp.z * disp.z));
      }

      const [d165, d60, d30] = distances;
      expect(d165).to.be.greaterThan(0);
      expect(d60 / d165).to.be.within(0.9, 1.1);
      expect(d30 / d165).to.be.within(0.9, 1.1);
    });

    it('airborne horizontal distance is independent of call rate @slow', async function () {
      this.timeout(5000);
      const id = 'boxAirborneRate';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 10, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.metadata = mesh.metadata || {};
      mesh.metadata.constraint = true; // skip stabiliser so velocity persists between physics steps
      mesh.metadata.physicsCapsule = {
        radius: 0.5,
        height: 0.9,
        localCenter: { x: 0, y: 0, z: 0 },
      };

      const B = flock.BABYLON;
      const speed = 5;
      const duration = 1000;
      const distances = [];

      const cam = flock.scene.activeCamera;
      const camForward = new B.Vector3();
      cam.getDirectionToRef(B.Vector3.Forward(), camForward);
      const hForward = new B.Vector3(camForward.x, 0, camForward.z).normalize();

      for (const interval of [6, 16, 33]) {
        mesh.position.set(0, 10, 0);
        mesh._lastGroundedAt = 0;
        mesh._lastMoveForwardMs = undefined;
        mesh.physics.setLinearVelocity(hForward.scale(speed));
        mesh.physics.setAngularVelocity(new B.Vector3(0, 0, 0));
        await new Promise((r) => setTimeout(r, 150));

        const disp = await driveForward(flock, id, speed, duration, interval);
        distances.push(Math.sqrt(disp.x * disp.x + disp.z * disp.z));
      }

      const [d165, d60, d30] = distances;
      expect(d165).to.be.greaterThan(0);
      expect(d60 / d165).to.be.within(0.85, 1.15);
      // 30 Hz holds velocity for ~2 physics steps per call vs ~0.37 steps at 165 Hz;
      // the left-Riemann-sum overshoot is ~10–20 % depending on physics step alignment,
      // so this tolerance is wider than the 60 Hz comparison.
      expect(d30 / d165).to.be.within(0.75, 1.25);
    });

    it('air drag decays horizontal velocity while airborne @slow', async function () {
      this.timeout(5000);
      const id = 'boxAirdragDecay';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 10, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.metadata = mesh.metadata || {};
      mesh.metadata.constraint = true; // skip stabiliser so velocity persists between physics steps
      mesh.metadata.physicsCapsule = {
        radius: 0.5,
        height: 0.9,
        localCenter: { x: 0, y: 0, z: 0 },
      };

      const B = flock.BABYLON;
      const speed = 5;

      const cam = flock.scene.activeCamera;
      const camForward = new B.Vector3();
      cam.getDirectionToRef(B.Vector3.Forward(), camForward);
      const hForward = new B.Vector3(camForward.x, 0, camForward.z).normalize();

      mesh._lastGroundedAt = 0;
      mesh._lastMoveForwardMs = undefined;
      mesh.physics.setLinearVelocity(hForward.scale(speed));
      await new Promise((r) => setTimeout(r, 150));

      let sample1 = null;
      let sample2 = null;
      const startTime = Date.now();

      while (Date.now() - startTime < 1000) {
        flock.moveForward(id, speed);
        const elapsed = Date.now() - startTime;
        const vel = mesh.physics.getLinearVelocity();
        const hSpeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
        if (elapsed >= 200 && sample1 === null) sample1 = hSpeed;
        if (elapsed >= 400 && sample2 === null) sample2 = hSpeed;
        await new Promise((r) => setTimeout(r, 16));
      }

      expect(sample1).to.be.greaterThan(0);
      expect(sample2).to.be.lessThan(sample1);
    });

    it('a long single frame does not collapse airborne velocity to zero @slow', async function () {
      this.timeout(5000);
      const id = 'boxLongFrame';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 10, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      const mesh = flock.scene.getMeshByName(id);
      mesh.metadata = mesh.metadata || {};
      mesh.metadata.constraint = true; // skip stabiliser so velocity persists between physics steps
      mesh.metadata.physicsCapsule = {
        radius: 0.5,
        height: 0.9,
        localCenter: { x: 0, y: 0, z: 0 },
      };

      const B = flock.BABYLON;
      const speed = 5;

      const cam = flock.scene.activeCamera;
      const camForward = new B.Vector3();
      cam.getDirectionToRef(B.Vector3.Forward(), camForward);
      const hForward = new B.Vector3(camForward.x, 0, camForward.z).normalize();

      mesh._lastGroundedAt = 0;
      mesh.physics.setLinearVelocity(hForward.scale(speed));
      await new Promise((r) => setTimeout(r, 150));

      // Simulate a 5 s gap since last call — should clamp to 1/15 s max drag
      mesh._lastMoveForwardMs =
        (typeof performance !== 'undefined' ? performance.now() : Date.now()) - 5000;
      flock.moveForward(id, speed);

      const vel = mesh.physics.getLinearVelocity();
      const hSpeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
      expect(hSpeed).to.be.greaterThan(0);
    });
  });

  describe('moveSideways @movement', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((id) => flock.dispose(id));
      boxIds.length = 0;
    });

    it('should do nothing when mesh does not exist', function () {
      expect(() => flock.moveSideways('nonExistentMesh', 5)).to.not.throw();
    });

    it('should do nothing when speed is 0', async function () {
      const id = 'boxMoveSidewaysZeroSpeed';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      await new Promise((r) => setTimeout(r, 200));

      expect(() => flock.moveSideways(id, 0)).to.not.throw();
    });

    it('should set non-zero horizontal linear velocity when called with positive speed @slow', async function () {
      this.timeout(3000);
      const id = 'boxMoveSidewaysPositive';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      await new Promise((r) => setTimeout(r, 200));

      flock.moveSideways(id, 5);

      const mesh = flock.scene.getMeshByName(id);
      const vel = mesh.physics.getLinearVelocity();
      const horizontalSpeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
      expect(horizontalSpeed).to.be.greaterThan(0);
    });

    it('should preserve existing Y velocity when called @slow', async function () {
      this.timeout(3000);
      const id = 'boxMoveSidewaysPreserveY';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      await new Promise((r) => setTimeout(r, 200));

      const mesh = flock.scene.getMeshByName(id);
      const velBefore = mesh.physics.getLinearVelocity().y;
      flock.moveSideways(id, 5);

      const vel = mesh.physics.getLinearVelocity();
      expect(vel.y).to.be.closeTo(velBefore, 0.1);
    });
  });

  describe('strafe @movement', function () {
    const boxIds = [];

    afterEach(function () {
      boxIds.forEach((id) => flock.dispose(id));
      boxIds.length = 0;
    });

    it('should do nothing when mesh does not exist', function () {
      expect(() => flock.strafe('nonExistentMesh', 5)).to.not.throw();
    });

    it('should do nothing when speed is 0', async function () {
      const id = 'boxStrafeZeroSpeed';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      await new Promise((r) => setTimeout(r, 200));

      expect(() => flock.strafe(id, 0)).to.not.throw();
    });

    it('should set non-zero horizontal linear velocity when called with positive speed @slow', async function () {
      this.timeout(3000);
      const id = 'boxStrafePositive';
      await flock.createBox(id, { width: 1, height: 1, depth: 1, position: [0, 0, 0] });
      await flock.setPhysics(id, 'DYNAMIC');
      boxIds.push(id);

      await new Promise((r) => setTimeout(r, 200));

      flock.strafe(id, 5);

      const mesh = flock.scene.getMeshByName(id);
      const vel = mesh.physics.getLinearVelocity();
      const horizontalSpeed = Math.sqrt(vel.x * vel.x + vel.z * vel.z);
      expect(horizontalSpeed).to.be.greaterThan(0);
    });
  });

  describe('every shape can be moved @movement', function () {
    const ids = [];

    afterEach(function () {
      ids.forEach((id) => flock.dispose(id));
      ids.length = 0;
    });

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

    const shapes = {
      sphere: (id) => flock.createSphere(id, { position: [0, 0, 0] }),
      cylinder: (id) =>
        flock.createCylinder(id, {
          height: 1,
          diameterTop: 1,
          diameterBottom: 1,
          position: [0, 0, 0],
        }),
      capsule: (id) => flock.createCapsule(id, { diameter: 1, height: 2, position: [0, 0, 0] }),
      wedge: (id) => flock.createWedge(id, { position: [0, 0, 0] }),
      donut: (id) => flock.createDonut(id, { position: [0, 0, 0] }),
      ring: (id) => flock.createRing(id, { position: [0, 0, 0] }),
      plane: (id) => flock.createPlane(id, { width: 1, height: 1, position: [0, 0, 0] }),
    };

    Object.entries(shapes).forEach(([shape, create]) => {
      it(`moves a ${shape} forward, sideways and by strafe`, async function () {
        this.timeout(10000);
        const groundId = `groundMoveShape_${shape}`;
        await flock.createBox(groundId, { width: 40, height: 1, depth: 40, position: [0, -1, 0] });
        await flock.setPhysics(groundId, 'STATIC');
        ids.push(groundId);

        const id = `moveShape_${shape}`;
        await create(id);
        ids.push(id);
        await flock.setPhysics(id, 'DYNAMIC');
        await waitFrames(10);
        const mesh = flock.scene.getMeshByName(id);

        for (const move of ['moveForward', 'moveSideways', 'strafe']) {
          const start = mesh.position.clone();
          const drive = () => flock[move](id, 4);
          flock.scene.onBeforeRenderObservable.add(drive);
          await waitFrames(15);
          flock.scene.onBeforeRenderObservable.removeCallback(drive);
          const moved = Math.hypot(mesh.position.x - start.x, mesh.position.z - start.z);
          expect(moved, `${shape} ${move}`).to.be.greaterThan(0.3);
          await waitFrames(5);
        }
      });
    });

    it('moves a group with its members, forward, sideways and by strafe', async function () {
      this.timeout(10000);
      const groundId = 'groundMoveGroup';
      await flock.createBox(groundId, { width: 40, height: 1, depth: 40, position: [0, -1, 0] });
      await flock.setPhysics(groundId, 'STATIC');
      ids.push(groundId);

      const groupId = flock.createGroup('moveGroup');
      ids.push(groupId);
      for (const [name, x] of [
        ['moveGroupFront', 0],
        ['moveGroupBack', 1.2],
      ]) {
        await flock.createBox(name, { width: 1, height: 1, depth: 1, position: [x, 0, 0] });
        ids.push(name);
        await flock.joinGroup(groupId, name);
      }
      await waitFrames(10);
      const group = flock.scene.getMeshByName(groupId);
      const member = flock.scene.getMeshByName('moveGroupBack');
      const gap = () =>
        flock.BABYLON.Vector3.Distance(group.getAbsolutePosition(), member.getAbsolutePosition());
      const startGap = gap();

      for (const move of ['moveForward', 'moveSideways', 'strafe']) {
        const start = group.position.clone();
        const drive = () => flock[move](groupId, 4);
        flock.scene.onBeforeRenderObservable.add(drive);
        await waitFrames(15);
        flock.scene.onBeforeRenderObservable.removeCallback(drive);
        const moved = Math.hypot(group.position.x - start.x, group.position.z - start.z);
        expect(moved, move).to.be.greaterThan(0.3);
        expect(gap(), move).to.be.closeTo(startGap, 0.01);
        await waitFrames(5);
      }
    });
  });
}

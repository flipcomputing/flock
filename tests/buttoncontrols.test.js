import { expect } from 'chai';

export function runButtonControlsTests(flock) {
  describe('buttonControls function tests', function () {
    beforeEach(function () {
      flock.displayScale = 1;
    });

    afterEach(function () {
      if (flock._controlsResizeEngine && flock._controlsResizeObserver) {
        flock._controlsResizeEngine.onResizeObservable.remove(flock._controlsResizeObserver);
      }
      flock._controlsResizeEngine = null;
      flock._controlsResizeObserver = null;
      flock._controlsLayout = null;
      if (flock.controlsTexture) {
        flock.controlsTexture.dispose();
        flock.controlsTexture = null;
      }
      flock.inputManager._clearAllKeys();
    });

    // buttonControls tests
    describe('buttonControls function tests', function () {
      it('should create controlsTexture when mode is "ENABLED"', function () {
        flock.buttonControls('BOTH', 'ENABLED');
        expect(flock.controlsTexture).to.exist;
      });

      it('should not create controlsTexture when mode is "DISABLED"', function () {
        flock.buttonControls('BOTH', 'DISABLED');
        expect(flock.controlsTexture).to.be.null;
      });

      it('should dispose an existing controlsTexture when mode is "DISABLED"', function () {
        flock.buttonControls('BOTH', 'ENABLED');
        const first = flock.controlsTexture;
        expect(first).to.exist;
        flock.buttonControls('BOTH', 'DISABLED');
        expect(flock.controlsTexture).to.be.null;
      });

      it('should add arrow controls when control is "ARROWS"', function () {
        flock.buttonControls('ARROWS', 'ENABLED');
        expect(flock.controlsTexture).to.exist;
        expect(flock.controlsTexture.getDescendants().length).to.be.greaterThan(0);
      });

      it('should add action controls when control is "ACTIONS"', function () {
        flock.buttonControls('ACTIONS', 'ENABLED');
        expect(flock.controlsTexture).to.exist;
        expect(flock.controlsTexture.getDescendants().length).to.be.greaterThan(0);
      });

      it('uses the default colour for text that is not a colour', function () {
        flock.buttonControls('ARROWS', 'ENABLED', 'red } body { x: y }');
        const buttons = flock.controlsTexture
          .getDescendants()
          .filter((control) => control.getClassName() === 'Button');
        expect(buttons.length).to.be.greaterThan(0);
        for (const button of buttons) expect(button.color).to.equal('#ffffff');
      });

      it('should replace the previous texture when called twice', function () {
        flock.buttonControls('BOTH', 'ENABLED');
        const first = flock.controlsTexture;
        flock.buttonControls('BOTH', 'ENABLED');
        expect(flock.controlsTexture).to.exist;
        expect(flock.controlsTexture).to.not.equal(first);
      });
    });

    // createSmallButton tests
    describe('createSmallButton function tests', function () {
      beforeEach(function () {
        flock.controlsTexture = flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
          'TestControls',
          true,
          flock.scene
        );
      });

      it('should return undefined when controlsTexture is missing', function () {
        flock.controlsTexture.dispose();
        flock.controlsTexture = null;
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        expect(button).to.be.undefined;
      });

      it('should return a button with the correct text', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        expect(button).to.exist;
        expect(button.textBlock.text).to.equal('△');
      });

      it('should set width and height to 62px at default displayScale', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        expect(button.width).to.equal('62px');
        expect(button.height).to.equal('62px');
      });

      it('should set font size to 36px at default displayScale', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        expect(button.fontSize).to.equal('36px');
      });

      it('should apply the specified color', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', 'red');
        expect(button.color).to.equal('red');
      });

      it('should register key in inputManager on pointer down', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        button.onPointerDownObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('ArrowUp')).to.be.true;
      });

      it('should clear key from inputManager on pointer up', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        button.onPointerDownObservable.notifyObservers({});
        button.onPointerUpObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('ArrowUp')).to.be.false;
      });

      it('should clear key from inputManager when a touch slides out', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        button.onPointerDownObservable.notifyObservers({ pointerType: 'touch' });
        button.onPointerOutObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('ArrowUp')).to.be.false;
      });

      it('should keep key held when a mouse pointer moves out', function () {
        const button = flock.createSmallButton('△', 'ArrowUp', '#ffffff');
        button.onPointerDownObservable.notifyObservers({ pointerType: 'mouse' });
        button.onPointerOutObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('ArrowUp')).to.be.true;
      });

      it('should register all keys in inputManager when an array is provided', function () {
        const button = flock.createSmallButton('△', ['w', 'ArrowUp'], '#ffffff');
        button.onPointerDownObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('w')).to.be.true;
        expect(flock.inputManager.isKeyDown('ArrowUp')).to.be.true;
      });

      it('should clear all keys from inputManager on release when an array is provided', function () {
        const button = flock.createSmallButton('△', ['w', 'ArrowUp'], '#ffffff');
        button.onPointerDownObservable.notifyObservers({});
        button.onPointerUpObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('w')).to.be.false;
        expect(flock.inputManager.isKeyDown('ArrowUp')).to.be.false;
      });
    });

    // createArrowControls tests
    describe('createArrowControls function tests', function () {
      it('should return early without error when controlsTexture is missing', function () {
        expect(() => flock.createArrowControls('#ffffff')).to.not.throw();
      });

      it('should add controls to controlsTexture', function () {
        flock.controlsTexture = flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
          'TestControls',
          true,
          flock.scene
        );
        flock.createArrowControls('#ffffff');
        expect(flock.controlsTexture.getDescendants().length).to.be.greaterThan(0);
      });

      it('should create an up arrow button that registers ArrowUp in inputManager', function () {
        flock.controlsTexture = flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
          'TestControls',
          true,
          flock.scene
        );
        flock.createArrowControls('#ffffff');
        const upBtn = flock.controlsTexture.getDescendants().find((c) => c.textBlock?.text === '△');
        expect(upBtn).to.exist;
        upBtn.onPointerDownObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('ArrowUp')).to.be.true;
      });
    });

    // createButtonControls tests
    describe('createButtonControls function tests', function () {
      it('should return early without error when controlsTexture is missing', function () {
        expect(() => flock.createButtonControls('#ffffff')).to.not.throw();
      });

      it('should add controls to controlsTexture', function () {
        flock.controlsTexture = flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
          'TestControls',
          true,
          flock.scene
        );
        flock.createButtonControls('#ffffff');
        expect(flock.controlsTexture.getDescendants().length).to.be.greaterThan(0);
      });

      it('should create a "1" button that registers the r key in inputManager', function () {
        flock.controlsTexture = flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
          'TestControls',
          true,
          flock.scene
        );
        flock.createButtonControls('#ffffff');
        const btn1 = flock.controlsTexture.getDescendants().find((c) => c.textBlock?.text === '1');
        expect(btn1).to.exist;
        btn1.onPointerDownObservable.notifyObservers({});
        expect(flock.inputManager.isKeyDown('r')).to.be.true;
      });

      it('should draw the action buttons as plain digits in a full-round border matching the arrows', function () {
        flock.controlsTexture = flock.GUI.AdvancedDynamicTexture.CreateFullscreenUI(
          'TestControls',
          true,
          flock.scene
        );
        flock.createButtonControls('#ffffff');
        const actionButtons = flock.controlsTexture
          .getDescendants()
          .filter((c) => ['1', '2', '3', '4'].includes(c.textBlock?.text));
        expect(actionButtons).to.have.lengthOf(4);
        actionButtons.forEach((btn) => {
          expect(btn.thickness).to.equal(3);
          expect(btn.cornerRadius).to.equal(31);
          expect(btn.fontSize).to.equal('30px');
          expect(btn.widthInPixels).to.equal(62);
        });
      });
    });
  });
}

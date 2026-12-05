import { expect } from 'chai';
import { assetName, assetUrl, isAssetName } from '../../api/assets.js';

const HOSTILE_NAMES = [
  'https://evil.example/x.png',
  '//evil.example/x.png',
  '../secret.png',
  'sub/dir.png',
  'back\\slash.png',
  'data:image/png;base64,AAAA',
  '.hidden',
  '',
];

export function runAssetRequestTests(flock) {
  describe('Asset requests @security', function () {
    this.timeout(10000);

    describe('assetName', function () {
      it('accepts the names Flock ships', function () {
        for (const name of ['bricks.png', 'Character1.glb', 'FreeSans_Bold.json', 'Walk_Block.glb']) {
          expect(assetName(name)).to.equal(name);
        }
        expect(assetUrl('./sounds/', 'test.mp3')).to.equal('./sounds/test.mp3');
      });

      for (const name of [...HOSTILE_NAMES, null, undefined, 42, 'a'.repeat(101)]) {
        it(`refuses ${JSON.stringify(name) ?? String(name)}`, function () {
          expect(isAssetName(name)).to.equal(false);
          expect(() => assetName(name)).to.throw(TypeError, /not an asset file name/);
        });
      }
    });

    describe('loaders given hostile names', function () {
      let requested;
      let originalFetch;
      let originalOpen;
      let imageSrc;
      let originalReport;

      before(async function () {
        await flock.disposeOldScene();
        await flock.initializeNewScene();
      });

      beforeEach(function () {
        requested = [];
        originalFetch = window.fetch;
        window.fetch = (input, init) => {
          requested.push(String(input?.url ?? input));
          return originalFetch.call(window, input, init);
        };
        originalOpen = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (method, url, ...rest) {
          requested.push(String(url));
          return originalOpen.call(this, method, url, ...rest);
        };
        imageSrc = Object.getOwnPropertyDescriptor(HTMLImageElement.prototype, 'src');
        Object.defineProperty(HTMLImageElement.prototype, 'src', {
          ...imageSrc,
          set(value) {
            requested.push(String(value));
            imageSrc.set.call(this, value);
          },
        });
        originalReport = flock.reportBlockError;
        flock.reportBlockError = () => {};
      });

      afterEach(function () {
        window.fetch = originalFetch;
        XMLHttpRequest.prototype.open = originalOpen;
        Object.defineProperty(HTMLImageElement.prototype, 'src', imageSrc);
        flock.reportBlockError = originalReport;
      });

      const ASSET_FOLDER = /\/(models|animations|sounds|textures|fonts)\/[A-Za-z0-9_][A-Za-z0-9_.-]*$/;
      const expectNoOutsideRequests = () => {
        const outside = requested.filter((url) => {
          const resolved = new URL(url, document.baseURI);
          return resolved.origin !== location.origin || !ASSET_FOLDER.test(resolved.pathname);
        });
        expect(outside).to.deep.equal([]);
      };

      for (const name of HOSTILE_NAMES) {
        it(`makes no request outside Flock's folders for ${JSON.stringify(name)}`, async function () {
          expect(() => flock.createMaterial({ materialName: name, color: '#ff0000' })).to.throw(
            TypeError
          );
          expect(() => flock.changeMaterial('nothing', name, '#ff0000')).to.throw(TypeError);
          expect(() => flock.updateParticleEffect({ metadata: {} }, { shape: name })).to.throw(
            TypeError
          );
          const ground = flock.ground;
          expect(() => flock.createMap(name, '#71BC78')).to.throw(TypeError);
          expect(flock.ground).to.equal(ground);
          expect(flock.create3DText({ text: 'Hi', font: name, modelId: 'text__a' })).to.equal(null);
          expect(flock.create3DText({ text: 'Hi', font: `fonts/${name}`, modelId: 'text__b' })).to.equal(
            null
          );
          await flock.playSound('__everywhere__', { soundName: name });

          const object = flock.createObject({ modelName: name, modelId: 'obj__c' });
          const character = flock.createCharacter({ modelName: name, modelId: 'chr__d' });
          if (!isAssetName(name.replace(/[^a-zA-Z0-9._-]/g, ''))) {
            expect(object).to.match(/^error_/);
            expect(character).to.match(/^error_/);
          }

          await new Promise((resolve) => setTimeout(resolve, 200));
          expectNoOutsideRequests();
        });
      }

      it('still loads a real texture, sound and font', async function () {
        const material = flock.createMaterial({ materialName: 'bricks.png', color: '#ffffff' });
        expect(material).to.exist;
        expect(flock.create3DText({ text: 'Hi', font: './fonts/FreeSans_Bold.json', modelId: 'text__e' })).to.be.a(
          'string'
        );
        material.dispose();
      });
    });
  });
}

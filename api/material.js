import { clampToRange, TEXTURE_TILE_SIZE } from '../config.js';
import { assetUrl } from './assets.js';

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

// Gradient direction follows CSS linear-gradient: 0 is bottom to top, increasing
// clockwise, rotating within each mesh's own local XY plane.
function gradientAxisFor(direction) {
  const radians = ((Number(direction) || 0) * Math.PI) / 180;
  return { x: Math.sin(radians), y: Math.cos(radians) };
}

export function isHeightDirection(direction) {
  return direction === 'height';
}

function isGradientDirection(direction) {
  return Number.isFinite(direction) || isHeightDirection(direction);
}

// The angle is part of a gradient's identity, so it has to reach the material cache key.
function withGradientDirection(colorKey, direction, { bands = false, noise = 0 } = {}) {
  if (!isGradientDirection(direction)) return colorKey;
  return `${colorKey}@${direction}${bands ? '@bands' : ''}${noise ? `@n${noise}` : ''}`;
}

// Built on first use: the class needs BABYLON, which arrives with the flock ref.
let gradientPlugin = null;

function gradientPluginClass() {
  if (gradientPlugin) return gradientPlugin;

  gradientPlugin = class FlockGradientPlugin extends flock.BABYLON.MaterialPluginBase {
    constructor(material) {
      super(material, 'FlockGradient', 200, { FLOCK_GRADIENT: true }, true, true);
      this.colors = [];
      this.direction = 0;
      this.height = false;
      this.bands = false;
      this.noise = 0;
      this.ramp = null;
      this.axis = gradientAxisFor(0);
    }

    getClassName() {
      return 'FlockGradientPlugin';
    }

    prepareDefines(defines) {
      defines.FLOCK_GRADIENT = true;
    }

    getSamplers(samplers) {
      samplers.push('gradientRamp');
    }

    getActiveTextures(activeTextures) {
      if (this.ramp) activeTextures.push(this.ramp);
    }

    hasTexture(texture) {
      return this.ramp === texture;
    }

    getUniforms() {
      return {
        ubo: [
          { name: 'gradientAxis', size: 3, type: 'vec3' },
          { name: 'gradientRange', size: 2, type: 'vec2' },
          { name: 'gradientHeight', size: 1, type: 'float' },
          { name: 'gradientNoise', size: 2, type: 'vec2' },
        ],
        fragment:
          'uniform vec3 gradientAxis;\nuniform vec2 gradientRange;\nuniform float gradientHeight;\nuniform vec2 gradientNoise;\n',
      };
    }

    // Per draw, so meshes sharing this material get their own range; it spans
    // the whole mesh, so submeshes of one mesh share it.
    bindForSubMesh(uniformBuffer, scene, engine, subMesh) {
      const mesh = subMesh?.getMesh?.();
      const flat = mesh?.metadata?.blockKey === 'ground';
      const axis = flat
        ? { x: this.axis.x, y: 0, z: this.axis.y }
        : { x: this.axis.x, y: this.axis.y, z: 0 };
      let low = -1;
      let high = 1;
      let extent = 1;

      if (mesh) {
        const size = mesh.getBoundingInfo().boundingBox.extendSize;
        extent = Math.max(size.x, size.y, size.z) * 2 || 1;
      }

      if (mesh && this.height) {
        const bb = mesh.getBoundingInfo().boundingBox;
        low = bb.minimumWorld.y;
        high = bb.maximumWorld.y;
      } else if (mesh) {
        const bb = mesh.getBoundingInfo().boundingBox;
        low = Infinity;
        high = -Infinity;
        for (const x of [bb.minimum.x, bb.maximum.x]) {
          for (const y of [bb.minimum.y, bb.maximum.y]) {
            for (const z of [bb.minimum.z, bb.maximum.z]) {
              const projected = x * axis.x + y * axis.y + z * axis.z;
              low = Math.min(low, projected);
              high = Math.max(high, projected);
            }
          }
        }
      }

      uniformBuffer.updateFloat3('gradientAxis', axis.x, axis.y, axis.z);
      uniformBuffer.updateFloat2('gradientRange', low, high);
      uniformBuffer.updateFloat('gradientHeight', this.height ? 1 : 0);
      uniformBuffer.updateFloat2(
        'gradientNoise',
        this.noise / Math.max(1, this.colors.length - (this.bands ? 0 : 1)),
        6 / extent
      );
      if (this.ramp) uniformBuffer.setTexture('gradientRamp', this.ramp);
    }

    getCustomCode(shaderType) {
      if (shaderType === 'vertex') {
        return {
          CUSTOM_VERTEX_DEFINITIONS:
            'varying vec3 vGradientPosition;\nvarying float vGradientWorldY;\n',
          CUSTOM_VERTEX_UPDATE_POSITION: 'vGradientPosition = positionUpdated;\n',
          CUSTOM_VERTEX_UPDATE_WORLDPOS: 'vGradientWorldY = worldPos.y;\n',
        };
      }

      return {
        CUSTOM_FRAGMENT_DEFINITIONS:
          `varying vec3 vGradientPosition;
          varying float vGradientWorldY;
          uniform sampler2D gradientRamp;
          float flockGradientHash(vec3 p) {
            p = fract(p * 0.3183099 + 0.1);
            p *= 17.0;
            return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
          }
          float flockGradientValueNoise(vec3 p) {
            vec3 i = floor(p);
            vec3 f = fract(p);
            f = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(
                mix(flockGradientHash(i), flockGradientHash(i + vec3(1.0, 0.0, 0.0)), f.x),
                mix(flockGradientHash(i + vec3(0.0, 1.0, 0.0)), flockGradientHash(i + vec3(1.0, 1.0, 0.0)), f.x),
                f.y),
              mix(
                mix(flockGradientHash(i + vec3(0.0, 0.0, 1.0)), flockGradientHash(i + vec3(1.0, 0.0, 1.0)), f.x),
                mix(flockGradientHash(i + vec3(0.0, 1.0, 1.0)), flockGradientHash(i + 1.0), f.x),
                f.y),
              f.z);
          }
          `,
        CUSTOM_FRAGMENT_UPDATE_DIFFUSE: `
          float gradientSpan = max(1e-5, gradientRange.y - gradientRange.x);
          float gradientCoord = gradientHeight > 0.5
            ? vGradientWorldY
            : dot(vGradientPosition, gradientAxis);
          float gradientT = (gradientCoord - gradientRange.x) / gradientSpan;
          if (gradientNoise.x > 0.0) {
            vec3 noiseAt = vGradientPosition * gradientNoise.y;
            float wobble = 0.5 * flockGradientValueNoise(noiseAt)
              + 0.25 * flockGradientValueNoise(noiseAt * 2.03)
              + 0.125 * flockGradientValueNoise(noiseAt * 4.01)
              + 0.0625 * flockGradientValueNoise(noiseAt * 8.07);
            float offset = (wobble / 0.9375 - 0.5) * 2.0;
            #ifdef DIFFUSE
              vec3 lumaWeights = vec3(0.299, 0.587, 0.114);
              float textureAverage = dot(
                texture2D(diffuseSampler, vDiffuseUV + uvOffset, 16.0).rgb, lumaWeights);
              float textureLift = clamp(
                (dot(baseColor.rgb, lumaWeights) - textureAverage) * 4.0, -1.0, 1.0);
              offset = 0.5 * offset + 0.5 * textureLift;
            #endif
            gradientT += offset * gradientNoise.x;
          }
          gradientT = clamp(gradientT, 0.0, 1.0);
          baseColor.rgb *= texture2D(gradientRamp, vec2(0.5, gradientT)).rgb;
        `,
      };
    }

    setColors(colors, direction, { bands = false, noise = 0 } = {}) {
      this.colors = colors.slice();
      this.bands = bands === true;
      this.noise = Number(noise) || 0;
      this.height = isHeightDirection(direction);
      this.direction = this.height ? direction : Number(direction) || 0;
      this.axis = gradientAxisFor(this.height ? 0 : this.direction);

      const previous = this.ramp;
      this.ramp = flock.createLinearGradientTexture(colors, {
        size: 256,
        horizontal: false,
        bands: this.bands,
      });
      if (this.ramp) {
        this.ramp.wrapU = flock.BABYLON.Texture.CLAMP_ADDRESSMODE;
        this.ramp.wrapV = flock.BABYLON.Texture.CLAMP_ADDRESSMODE;
      }
      previous?.dispose();

      this.markAllDefinesAsDirty();
    }

    serialize() {
      return {
        name: this.name,
        colors: this.colors,
        direction: this.direction,
        bands: this.bands,
        noise: this.noise,
      };
    }

    parse(source) {
      if (source?.colors?.length) {
        this.setColors(source.colors, source.direction, {
          bands: source.bands,
          noise: source.noise,
        });
      }
    }

    dispose() {
      this.ramp?.dispose();
      this.ramp = null;
    }
  };

  // Lets a material parsed back from a serialised scene rebuild its gradient.
  flock.BABYLON.RegisterClass?.('BABYLON.FlockGradientPlugin', gradientPlugin);

  return gradientPlugin;
}

function gradientPluginOn(material) {
  return (
    material?.pluginManager?._plugins?.find((p) => p.getClassName() === 'FlockGradientPlugin') ??
    null
  );
}

function readGradientDirection(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  return isGradientDirection(value.direction) ? value.direction : undefined;
}

function readGradientStyle(value) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { bands: false, noise: 0 };
  }
  const noise = Number(value.noise);
  return {
    bands: value.bands === true,
    noise: Number.isFinite(noise) ? clampToRange(noise, 'unit') : 0,
  };
}

const characterPartOriginals = new WeakMap();
// Held off-mesh for later reuse, so replacing them on a mesh must not dispose them.
const retainedMaterials = new WeakSet();

function readTextureOption(value, key) {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return undefined;
  const inner = value.color ?? value.baseColor;
  const isInnerObject = typeof inner === 'object' && inner !== null && !Array.isArray(inner);
  return Number(isInnerObject && inner[key] !== undefined ? inner[key] : value[key]);
}

const textureTilingFactors = {
  'tiles.png': 0.8,
};

function readTextureScale(value) {
  const scale = readTextureOption(value, 'scale');
  return Number.isFinite(scale) && scale > 0 ? scale : 1;
}

function readTextureAngle(value) {
  const angle = readTextureOption(value, 'angle');
  return Number.isFinite(angle) ? ((angle % 360) + 360) % 360 : 0;
}

function gradientWithAngle(rawColor, texName, direction, angle, style = {}) {
  const isGradient =
    Array.isArray(rawColor) && rawColor.length >= 2 && ['none.png', 'NONE'].includes(texName);
  if (isGradient && direction === undefined && (style.bands || style.noise)) direction = 0;
  if (!isGradient || angle === 0) return { direction, angle };
  if (isHeightDirection(direction)) return { direction, angle: 0 };
  return { direction: ((direction ?? 0) + angle) % 360, angle: 0 };
}

function materialCacheKey(colorKey, alpha, texName, glow, scale = 1, angle = 0) {
  const alphaKey = parseFloat(alpha).toFixed(2);
  const scaleKey = scale === 1 ? '' : `~s${scale}`;
  const angleKey = angle === 0 ? '' : `~a${angle}`;
  const glowKey = glow ? 'glow' : 'noglow';
  return `mat_${colorKey}_${alphaKey}_${texName}_${glowKey}${scaleKey}${angleKey}`.toLowerCase();
}

function isTextDescriptor(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && 'text' in value;
}

function readTextParams(value, alpha) {
  return {
    text: String(value.text ?? ''),
    color: flock.getColorFromString(value.color || '#000000'),
    background: flock.getColorFromString(value.background || '#ffffff'),
    alpha: clampToRange(Number(value.alpha ?? alpha ?? 1), 'unit'),
    scale: readTextureScale(value),
    angle: readTextureAngle(value),
    size: Math.max(0, Number(value.size) || 0),
  };
}

function textMaterialCacheKey(params) {
  const { text, color, background, alpha, scale, angle, size } = params;
  return `txt_${JSON.stringify([text, color, background, alpha.toFixed(2), scale, angle, size])}`;
}

const TEXT_TEXTURE_SIZE = 512;
const TEXT_FILL = 0.8;
const TEXT_FONT = 'sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji"';

// With a size, the font is size/128 of the tile, as say() sizes text on a
// plane, shrinking only if the text would not fit; texts share the font's
// line so they match. Without one, each text is fitted to the tile on its own.
function drawTextTile(ctx, { text, color, background, alpha, size: textSize = 0 }) {
  const size = TEXT_TEXTURE_SIZE;
  ctx.clearRect(0, 0, size, size);
  ctx.globalAlpha = alpha;
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, size, size);
  ctx.globalAlpha = 1;
  if (!text.trim()) return;

  const probe = 100;
  ctx.font = `bold ${probe}px ${TEXT_FONT}`;
  const m = ctx.measureText(text);
  const width = m.actualBoundingBoxLeft + m.actualBoundingBoxRight;
  const height = m.actualBoundingBoxAscent + m.actualBoundingBoxDescent;
  const fit = (size * TEXT_FILL) / Math.max(width, height, 1);
  const fixed = textSize > 0 ? Math.min((textSize * size) / 128 / probe, fit) : 0;
  const k = fixed || fit;
  const ascent = fixed
    ? (m.fontBoundingBoxAscent ?? m.actualBoundingBoxAscent)
    : m.actualBoundingBoxAscent;
  const descent = fixed
    ? (m.fontBoundingBoxDescent ?? m.actualBoundingBoxDescent)
    : m.actualBoundingBoxDescent;

  ctx.save();
  // Shape UVs run right to left as seen from outside, so the tile is drawn mirrored.
  ctx.translate(size, 0);
  ctx.scale(-1, 1);
  ctx.font = `bold ${probe * k}px ${TEXT_FONT}`;
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = color;
  ctx.fillText(
    text,
    size / 2 + ((m.actualBoundingBoxLeft - m.actualBoundingBoxRight) * k) / 2,
    size / 2 + ((ascent - descent) * k) / 2
  );
  ctx.restore();
}

// 3D text takes a plain colour list one letter at a time rather than as a
// gradient. Returns the list when it applies to this mesh, otherwise null.
function textLetterColors(mesh, colorInput) {
  if (!mesh?.metadata?.textLetterIndex) return null;
  if (readGradientDirection(colorInput) !== undefined) return null;
  const isDescriptor =
    typeof colorInput === 'object' && colorInput !== null && !Array.isArray(colorInput);
  if (isDescriptor) {
    const texture = colorInput.materialName ?? colorInput.textureSet;
    if (texture && texture !== 'none.png' && texture !== 'NONE') return null;
  }
  const raw = isDescriptor ? (colorInput.color ?? colorInput.baseColor) : colorInput;
  if (!Array.isArray(raw) || raw.length < 2) return null;
  return raw.every((c) => typeof c === 'string') ? raw : null;
}

function normalizeColorInput(input) {
  if (Array.isArray(input)) return input;
  if (typeof input === 'string') {
    const trimmed = input.trim();
    if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
      try {
        return JSON.parse(trimmed.replace(/'/g, '"'));
      } catch {
        return input;
      }
    }
  }
  return input;
}

export const flockMaterial = {
  // The floating billboard plane created by say(), or a plane using a say GUI
  // texture. These helpers must never take part in tint/highlight/glow.
  // Metadata decides: a user mesh merely named 'textPlane' is still a real
  // target unless it carries a say relationship.
  _isSayHelperMesh(mesh) {
    if (!mesh) return false;
    if (mesh.metadata?.isTextPlane || mesh.metadata?.hasSayTexture) return true;
    return mesh.name === 'textPlane' && mesh.metadata?.sayTarget != null;
  },
  _paintTextLetters(mesh, colors) {
    const letterIndex = mesh.metadata.textLetterIndex;
    const palette = colors.map((c) =>
      flock.BABYLON.Color3.FromHexString(flock.getColorFromString(c))
    );
    const data = new Float32Array(letterIndex.length * 4);
    letterIndex.forEach((letter, i) => {
      const c = palette[letter % palette.length];
      data.set([c.r, c.g, c.b, 1], i * 4);
    });
    mesh.setVerticesData(flock.BABYLON.VertexBuffer.ColorKind, data, true);
    mesh.metadata.textLetterColors = [...colors];
  },
  _clearTextLetters(mesh) {
    if (!mesh?.metadata?.textLetterColors) return;
    mesh.removeVerticesData(flock.BABYLON.VertexBuffer.ColorKind);
    delete mesh.metadata.textLetterColors;
  },
  // Paints a colour list onto 3D text letters over a white base material.
  // Returns false (after clearing any letter colours) when the input is
  // not a letter list, so the caller applies it normally.
  _applyTextLetterColors(mesh, colorInput, opts = {}) {
    const colors = textLetterColors(mesh, colorInput);
    if (!colors) {
      flock._clearTextLetters(mesh);
      return false;
    }
    const alpha = colorInput?.alpha ?? opts.alpha;
    const white = alpha === undefined ? '#ffffff' : { color: '#ffffff', alpha };
    flock.applyMaterialToHierarchy(mesh, white, { ...opts, applyColor: true });
    flock._paintTextLetters(mesh, colors);
    return true;
  },
  adjustMaterialTilingToMesh(mesh, material, _unitsPerTile = null) {
    return; // Don't scale textures - need to change the mesh UVs instead
  },
  adjustMaterialTilingForHierarchy(mesh, unitsPerTile) {
    if (!mesh) return;
    const targets = [mesh, ...(mesh.getDescendants?.() || [])];
    targets.forEach((m) => {
      const mat =
        m.material || (m.getClassName?.() === 'InstancedMesh' ? m.sourceMesh?.material : null);
      flock.adjustMaterialTilingToMesh(m, mat, unitsPerTile);
    });
  },
  randomColour() {
    const letters = '0123456789ABCDEF';
    let colour = '#';
    for (let i = 0; i < 6; i++) {
      colour += letters[Math.floor(Math.random() * 16)];
    }
    if (flock.materialsDebug) console.log(`  Generated the random colour ${colour}`);
    return colour.toLowerCase();
  },
  rgbToHex(rgb) {
    const matches = rgb.match(/\d+/g);
    if (!matches || matches.length < 3) {
      return '#000000'; // fallback to black for invalid input
    }
    const result = matches.slice(0, 3).map(function (x) {
      const num = parseInt(x);
      if (isNaN(num)) return '00';
      const hex = Math.max(0, Math.min(255, num)).toString(16);
      return hex.length === 1 ? '0' + hex : hex;
    });
    return '#' + result.join('');
  },
  hexToRgba(hex, alpha) {
    hex = flock.getColorFromString(hex).replace(/^#/, '');
    let r = parseInt(hex.substring(0, 2), 16);
    let g = parseInt(hex.substring(2, 4), 16);
    let b = parseInt(hex.substring(4, 6), 16);
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  },
  getColorFromString(colourString) {
    // A colour list or a material/gradient descriptor can reach solid-colour APIs
    // such as tint and highlight; fall back to the first colour rather than black.
    if (Array.isArray(colourString)) {
      return flock.getColorFromString(colourString[0]);
    }

    if (typeof colourString === 'object' && colourString !== null) {
      const inner = colourString.color ?? colourString.baseColor;
      return inner === undefined ? '#000000' : flock.getColorFromString(inner);
    }

    if (typeof colourString !== 'string') {
      return '#000000';
    }

    if (!colourString) {
      return '#000000';
    }

    // Babylon's Color3.fromHexString only accepts #RRGGBB, so expand the
    // #RGB shorthand (e.g. #f0c -> #ff00cc) and drop any alpha digits.
    const hex = /^#?([0-9A-F]{3,4}|[0-9A-F]{6}|[0-9A-F]{8})$/i.exec(colourString)?.[1];
    if (hex) {
      const full = hex.length <= 4 ? hex.replace(/(.)/g, '$1$1') : hex;
      return `#${full.slice(0, 6).toLowerCase()}`;
    }

    try {
      const colorDiv = flock.document.createElement('div');
      colorDiv.style.color = colourString;
      flock.document.body.appendChild(colorDiv);
      const computedColor = getComputedStyle(colorDiv).color;

      flock.document.body.removeChild(colorDiv);
      // Parse the rgb(r, g, b) string and convert to individual numbers
      const matches = computedColor.match(/\d+/g);
      if (!matches || matches.length < 3) {
        return '#000000';
      }
      const r = parseInt(matches[0]);
      const g = parseInt(matches[1]);
      const b = parseInt(matches[2]);
      const result = flock.rgbToHex(`rgb(${r}, ${g}, ${b})`);
      return result.toLowerCase();
    } catch (error) {
      console.warn('Failed to parse color to hex; using default black:', error);
      return '#000000';
    }
  },

  tint(meshName, { color } = {}) {
    if (flock.materialsDebug) console.log(`Changing tint of ${meshName} by ${color}`);
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'tint', name: meshName })) {
          resolve();
          return;
        }
        flock._applyLinked(mesh, 'effects', (target) => {
          [target, ...target.getChildMeshes()].forEach((part) => {
            if (part.material && !flock._isSayHelperMesh(part)) {
              part.renderOverlay = true;
              part.overlayAlpha = 0.5;
              part.overlayColor = flock.BABYLON.Color3.FromHexString(
                flock.getColorFromString(color)
              );
            }
          });
        });
        resolve();
      });
    });
  },
  highlight(meshName, { color } = {}) {
    if (flock.materialsDebug) console.log(`Highlighting ${meshName} with ${color}`);
    const applyHighlight = (mesh) => {
      if (mesh.material && !flock._isSayHelperMesh(mesh)) {
        flock.highlighter.addMesh(
          mesh,
          flock.BABYLON.Color3.FromHexString(flock.getColorFromString(color))
        );
      }
    };

    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'highlight', name: meshName })) {
          resolve();
          return;
        }
        flock._applyLinked(mesh, 'effects', (target) => {
          applyHighlight(target);
          target.getChildMeshes().forEach(applyHighlight);
        });
        resolve();
      });
    });
  },
  glow(meshName, { color } = {}) {
    if (flock.materialsDebug) console.log(`Making ${meshName} glow`);
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'glow', name: meshName })) {
          resolve();
          return;
        }
        if (!flock.glowLayer) {
          flock.glowLayer = new flock.BABYLON.GlowLayer('glowLayer', flock.scene);
          flock.glowLayer.intensity = 0.5;
          if (flock.sky) {
            flock.glowLayer.addExcludedMesh(flock.sky);
          }
          // Say helpers created before this layer existed were never excluded.
          for (const m of flock.scene.meshes) {
            if (flock._isSayHelperMesh(m)) {
              try {
                flock.glowLayer.addExcludedMesh(m);
              } catch {
                // Non-fatal: glowMesh() still skips helpers.
              }
            }
          }
          flock.glowLayer.customEmissiveColorSelector = (
            glowingMesh,
            _subMesh,
            _material,
            result
          ) => {
            const glowColor = glowingMesh.metadata?.glowColor;
            if (glowColor) {
              const c = flock.BABYLON.Color3.FromHexString(glowColor);
              result.set(c.r, c.g, c.b, 1);
            } else {
              result.set(0, 0, 0, 0);
            }
          };
        }
        // The layer is kept for the lifetime of the scene and toggled with
        // isEnabled rather than disposed/recreated: every GlowLayer burns
        // render pass ids from a never-reused page-global counter, which makes
        // each submesh's draw-wrapper array grow and slows every later run.
        flock.glowLayer.isEnabled = true;

        flock._applyLinked(mesh, 'effects', (target) => flock.glowMesh(target, color));
        resolve();
      });
    });
  },
  getMaterialParamsFromMesh(mesh) {
    const mat = mesh.material;
    if (!mat) return null;

    if (mat.metadata?.textParams) {
      return { ...mat.metadata.textParams };
    }

    const scale = mat.metadata?.textureScale ?? 1;
    const angle = mat.metadata?.textureAngle ?? 0;
    const withScale = (params) => ({
      ...params,
      ...(scale === 1 ? {} : { scale }),
      ...(angle === 0 ? {} : { angle }),
    });

    if (mat.metadata?.cacheKey) {
      const parts = mat.metadata.cacheKey.split('~')[0].split('_');
      const lastPart = parts[parts.length - 1];
      const hasGlowPart = lastPart === 'glow' || lastPart === 'noglow';
      const [colorPart, directionPart, ...styleParts] = parts[1].split('@');
      const noisePart = styleParts.find((part) => part.startsWith('n'));
      const color = colorPart.includes('-') ? colorPart.split('-') : colorPart;
      const parsedDirection = isHeightDirection(directionPart)
        ? directionPart
        : parseFloat(directionPart);
      const parsedAlpha = parseFloat(parts[2]);
      return withScale({
        color,
        ...(isGradientDirection(parsedDirection) ? { direction: parsedDirection } : {}),
        ...(styleParts.includes('bands') ? { bands: true } : {}),
        ...(noisePart ? { noise: parseFloat(noisePart.slice(1)) } : {}),
        materialName:
          mat.metadata.texName ||
          parts.slice(3, hasGlowPart ? -1 : parts.length).join('_') ||
          'none.png',
        alpha: Number.isFinite(parsedAlpha) ? parsedAlpha : (mat.alpha ?? 1),
        glow: hasGlowPart ? lastPart === 'glow' : (mesh.metadata?.glow ?? false),
      });
    }

    const matColor = mat.diffuseColor || mat.albedoColor;
    const textureName = flock.materialTexture(mat)?.name?.split('/').pop() || 'none.png';
    return withScale({
      color: matColor ? '#' + matColor.toHexString().slice(1) : '#ffffff',
      materialName: textureName,
      alpha: mat.alpha ?? 1,
      glow: mesh.metadata?.glow ?? false,
    });
  },
  glowMesh(mesh, glowColor = null) {
    const applyGlow = (m) => {
      // Don't glow the separate say helper plane or planes using say GUI textures.
      if (flock._isSayHelperMesh(m)) {
        return;
      }

      m.metadata = m.metadata || {};
      m.metadata.glow = true;

      const params = m.material ? flock.getMaterialParamsFromMesh(m) : null;
      const baseColor = params?.color;

      m.metadata.glowColor = glowColor
        ? flock.getColorFromString(glowColor)
        : Array.isArray(baseColor)
          ? flock.getColorFromString(baseColor[0])
          : baseColor
            ? flock.getColorFromString(baseColor)
            : '#ffffff';

      // The halo comes from the glow layer, not the material, so rebuilding one
      // without an emissive channel just costs a duplicate.
      const canEmit =
        m.material?.emissiveColor !== undefined &&
        !m.material?.metadata?.gradientColors &&
        !m.material?.metadata?.textParams;

      if (params && canEmit) {
        const materialParams = {
          ...params,
          color:
            glowColor && !Array.isArray(baseColor)
              ? flock.getColorFromString(glowColor)
              : baseColor,
          glow: true,
        };
        flock.setMaterialWithCleanup(m, materialParams);
      }
    };

    applyGlow(mesh);
    mesh.getChildMeshes().forEach(applyGlow);
  },
  setAlpha(meshName, { value = 1 } = {}) {
    value = Math.max(0, Math.min(1, value));

    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'setAlpha', name: meshName })) {
          resolve();
          return;
        }
        const isTextPlaneMesh = (part) => part?.name === 'textPlane' || part?.metadata?.isTextPlane;
        const meshesOf = (target) =>
          [target, ...target.getDescendants()].filter(
            (m) => m instanceof flock.BABYLON.Mesh && m.getTotalVertices() > 0
          );

        const setOne = (nextMesh) => {
          if (!nextMesh.material) return;

          if (flock.isLine(nextMesh)) {
            flock.ownLineMaterial(nextMesh);
            nextMesh.material.alpha = value;
          } else if (!nextMesh.metadata?.hasSayTexture && !isTextPlaneMesh(nextMesh)) {
            const params = flock.getMaterialParamsFromMesh(nextMesh);
            const materialParams = { ...params, alpha: value };

            flock.setMaterialWithCleanup(nextMesh, materialParams);
          } else {
            nextMesh.material.alpha = value;
          }

          if (nextMesh.material) {
            nextMesh.material.transparencyMode =
              value < 1 ? flock.BABYLON.Material.MATERIAL_ALPHABLEND : null;
            flock.setDepthPrePass(
              nextMesh.material,
              !flock.isLine(nextMesh) && value > 0 && value < 1
            );
          }
        };
        flock._applyLinked(mesh, 'alpha', (target) => meshesOf(target).forEach(setOne));
        resolve();
      });
    });
  },
  clearEffects(meshName) {
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'clearEffects', name: meshName })) {
          resolve();
          return;
        }
        if (flock.materialsDebug) console.log(`Clear effects from ${meshName}:`);
        const isTextPlaneMesh = (part) => part?.name === 'textPlane' || part?.metadata?.isTextPlane;
        const removeEffects = (targetMesh) => {
          targetMesh.metadata = targetMesh.metadata || {};

          if (
            targetMesh.material &&
            !targetMesh.metadata.hasSayTexture &&
            !isTextPlaneMesh(targetMesh)
          ) {
            const params = flock.getMaterialParamsFromMesh(targetMesh);
            const materialParams = { ...params, alpha: 1, glow: false };

            flock.setMaterialWithCleanup(targetMesh, materialParams);

            if (targetMesh.material) {
              targetMesh.material.transparencyMode = null;
              flock.setDepthPrePass(targetMesh.material, false);
            }
          }

          targetMesh.metadata = targetMesh.metadata || {};
          targetMesh.metadata.glow = false;
          delete targetMesh.metadata.glowColor;

          if (flock.glowLayer) {
            const anyGlowing = flock.scene.meshes.some((m) => m !== targetMesh && m.metadata?.glow);
            if (!anyGlowing) {
              flock.glowLayer.isEnabled = false;
            }
          }

          flock.highlighter.removeMesh(targetMesh);
          targetMesh.renderOverlay = false;
        };

        flock._applyLinked(mesh, 'effects', (target) => {
          removeEffects(target);
          target.getChildMeshes().forEach(removeEffects);
        });
        resolve();
      });
    });
  },
  ensureUniqueMaterial(mesh) {
    if (flock.isLine(mesh)) {
      flock.ownLineMaterial(mesh);
      return;
    }
    // Helper function to clone material for a mesh
    const cloneMaterial = (originalMaterial) => {
      const clone = originalMaterial.clone(`${originalMaterial.name}`);
      // Babylon copies metadata by reference and doesn't clone plugins at all.
      clone.metadata = { ...(originalMaterial.metadata || {}) };
      if (clone.metadata.gradientColors) {
        const plugin = gradientPluginOn(clone) ?? new (gradientPluginClass())(clone);
        plugin.setColors(clone.metadata.gradientColors, clone.metadata.gradientDirection, {
          bands: clone.metadata.gradientBands,
          noise: clone.metadata.gradientNoise,
        });
      }
      return flock.inheritPendingTexture(originalMaterial, clone);
    };

    // Recursive function to collect all meshes in the hierarchy
    const collectMeshes = (node, meshes = []) => {
      if (node instanceof flock.BABYLON.Mesh) {
        meshes.push(node);
      }
      if (node.getChildren) {
        node.getChildren().forEach((child) => collectMeshes(child, meshes));
      }
      return meshes;
    };

    // Collect all meshes in the hierarchy (root + descendants)
    const allMeshes = collectMeshes(mesh);

    // Create a mapping of original materials to their clones
    const materialMapping = new Map();

    // Iterate through all collected meshes
    allMeshes.forEach((currentMesh) => {
      if (currentMesh.material && currentMesh.metadata?.sharedMaterial) {
        // Check if the material has already been cloned
        if (!materialMapping.has(currentMesh.material)) {
          // Clone the material and store it in the mapping
          if (flock.materialsDebug)
            console.log(` Cloning material, ${currentMesh.material}, of ${currentMesh.name}`);
          const clonedMaterial = cloneMaterial(currentMesh.material);
          materialMapping.set(currentMesh.material, clonedMaterial);
        }

        // Assign the cloned material to the current mesh
        currentMesh.material = materialMapping.get(currentMesh.material);
        currentMesh.metadata.sharedMaterial = false; // Material is now unique to this hierarchy
      }
    });
  },
  ensureStandardMaterial(mesh) {
    if (!mesh) return;
    // Set to track replaced materials and their corresponding replacements
    const replacedMaterialsMap = new Map();
    // Default material to use as the replacement base
    const defaultMaterial =
      flock.scene.defaultMaterial ||
      new flock.BABYLON.StandardMaterial('defaultMaterial', flock.scene);
    defaultMaterial.backFaceCulling = false;

    // Helper function to copy color properties from PBR to Standard material
    const copyColorProperties = (pbrMaterial, standardMaterial) => {
      // Check for albedoColor first
      if (pbrMaterial.albedoColor) {
        standardMaterial.diffuseColor = pbrMaterial.albedoColor.clone();
      }
      // Fallback to baseColor if albedoColor doesn't exist
      else if (pbrMaterial.baseColor) {
        standardMaterial.diffuseColor = pbrMaterial.baseColor.clone();
      }

      // Check for albedoTexture first
      if (pbrMaterial.albedoTexture) {
        standardMaterial.diffuseTexture = pbrMaterial.albedoTexture;
      }
      // Fallback to baseTexture
      else if (pbrMaterial.baseTexture) {
        standardMaterial.diffuseTexture = pbrMaterial.baseTexture;
      }

      if (pbrMaterial.emissiveColor) {
        standardMaterial.emissiveColor = pbrMaterial.emissiveColor.clone();
      }
      if (pbrMaterial.emissiveTexture) {
        standardMaterial.emissiveTexture = pbrMaterial.emissiveTexture;
      }
      // Copy metallicFactor as specular influence
      if (pbrMaterial.metallicFactor !== undefined) {
        standardMaterial.specularPower = (1 - pbrMaterial.metallicFactor) * 64;
      }
      // Copy roughnessFactor
      if (pbrMaterial.roughnessFactor !== undefined) {
        standardMaterial.specularPower = (1 - pbrMaterial.roughnessFactor) * 64;
      }
    };

    const replaceIfPBRMaterial = (targetMesh) => {
      const material = targetMesh.material;
      if (material && material.getClassName() === 'PBRMaterial') {
        if (!replacedMaterialsMap.has(material)) {
          // Replace with a cloned default material, preserving the name
          const originalName = material.name;
          const newMaterial = defaultMaterial.clone(originalName);

          // Check if this is a target material and copy colors
          const materialNameLower = originalName.toLowerCase();
          const targetMaterials = ['black', 'white', 'mouth', 'nose'];
          const isTargetMaterial = targetMaterials.some((target) =>
            materialNameLower.includes(target)
          );

          if (isTargetMaterial) {
            copyColorProperties(material, newMaterial);
          }

          replacedMaterialsMap.set(material, newMaterial);
        }
        // Assign the replaced material to the mesh
        targetMesh.material = replacedMaterialsMap.get(material);
        targetMesh.backFaceCulling = false;

        // Only override alpha if this isn't a target material
        const materialNameLower = targetMesh.material.name.toLowerCase();
        const targetMaterials = ['black', 'white', 'mouth', 'nose'];
        const isTargetMaterial = targetMaterials.some((target) =>
          materialNameLower.includes(target)
        );

        if (!isTargetMaterial) {
          targetMesh.material.alpha = 1;
        }

        targetMesh.material.transparencyMode = flock.BABYLON.Material.MATERIAL_OPAQUE;
        // targetMesh.material.alphaMode = undefined;
        //targetMesh.material.reflectionTexture = null;
        flock.setDepthPrePass(targetMesh.material, false);
        targetMesh.material.specularColor = new flock.BABYLON.Color3(0, 0, 0);
      }
    };
    // Replace material on the main mesh
    replaceIfPBRMaterial(mesh);
    // Replace materials on all child meshes
    mesh.getChildMeshes().forEach(replaceIfPBRMaterial);
    // The cached template may still hold the same material objects.
    replacedMaterialsMap.forEach((_, oldMaterial) => flock.disposeOldMaterial(oldMaterial));
  },
  changeColor(meshName, { color } = {}) {
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (flock.materialsDebug) console.log(`Change colour of ${meshName} to ${color}:`);
        if (!mesh) {
          flock.scene.clearColor = flock.BABYLON.Color3.FromHexString(
            flock.getColorFromString(color)
          );
          resolve();
          return;
        }
        // null sets the background above; a non-mesh object is a wrong target.
        if (!flock.requireMesh(mesh, { api: 'changeColor', name: meshName })) {
          resolve();
          return;
        }

        flock._applyLinked(mesh, 'colour', (target) => flock.changeColorMesh(target, color));
        resolve();
      });
    });
  },
  changeColorMesh(mesh, color) {
    if (!mesh) {
      flock.scene.clearColor = flock.BABYLON.Color3.FromHexString(flock.getColorFromString(color));
      return;
    }

    if (flock.isLine(mesh)) {
      flock.changeLineColor(mesh, color);
      return;
    }

    if (flock._applyPieColours?.(mesh, normalizeColorInput(color))) return;
    flock._recolourBoard?.(mesh, color);

    if (flock._applyTextLetterColors(mesh, color)) {
      if (mesh.metadata?.glow) flock.glowMesh(mesh);
      return;
    }

    // One material on every part rather than a colour each. Each mesh in the
    // hierarchy spans the gradient across its own bounds, not the model's.
    if (readGradientDirection(color) !== undefined) {
      flock.applyMaterialToHierarchy(mesh, color, { applyColor: true, lineColours: true });
      if (mesh.metadata?.glow) flock.glowMesh(mesh);
      return;
    }

    const getPartNameFromMesh = flock.getCanonicalPartName;

    const getRootMesh = (node) => {
      let current = node;
      while (current?.parent) current = current.parent;
      return current || node;
    };

    const isCharacterMesh = (node) => {
      const root = getRootMesh(node);
      const modelName = root?.metadata?.modelName;
      const meshName = root?.metadata?.meshName;
      return flock.characterNames.includes(modelName || meshName);
    };

    const isCharacterLikeMesh = (node) => {
      const root = getRootMesh(node);
      const meshes = [root, ...root.getChildMeshes()];
      for (const part of meshes) {
        if (getPartNameFromMesh(part)) return true;
      }
      return false;
    };

    const isCharacterLike = isCharacterMesh(mesh) || isCharacterLikeMesh(mesh);
    const isTextPlaneMesh = (part) =>
      part?.name === 'textPlane' || part?.metadata?.isTextPlane || part?.metadata?.boardFace;

    if (isCharacterLike) {
      const root = getRootMesh(mesh);
      flock.ensureStandardMaterial(root);
    }

    if (mesh.metadata?.sharedMaterial) flock.ensureUniqueMaterial(mesh);

    const normalizedColor = normalizeColorInput(color);
    const colors = Array.isArray(normalizedColor) ? normalizedColor : [normalizedColor];

    const useColorSlots = !isCharacterLike && colors.length > 1;
    let colorIndex = 0;

    if (flock.materialsDebug) console.log(` Changing the colour of ${mesh.name} to ${colors}`);

    // Map to keep track of materials and their assigned colours and indices
    const materialToColorMap = new Map();

    function applyColorInOrder(part) {
      if (isTextPlaneMesh(part)) return;

      if (flock.isLine(part)) {
        flock.changeLineColor(part, colors[colorIndex % colors.length]);
        colorIndex++;
      } else if (part.material) {
        // Check if the material is already processed
        if (!materialToColorMap.has(part.material)) {
          const currentIndex = colorIndex % colors.length;

          const hexColor = flock.getColorFromString(colors[currentIndex]);

          // Use setMaterialWithCleanup to request a new material with the color
          flock.setMaterialWithCleanup(part, { color: hexColor });

          // Map the original material to the colour and its assigned index
          materialToColorMap.set(part.material, {
            hexColor,
            index: currentIndex,
          });

          // Set metadata on this mesh with its colour index
          if (!part.metadata) {
            part.metadata = {};
          }
          if (!part.metadata.materialIndex) {
            part.metadata.materialIndex = colorIndex;
          }

          colorIndex++;
        } else {
          // Material already processed, reapply the existing index
          if (!part.metadata) {
            part.metadata = {};
          }

          if (part.metadata.materialIndex === undefined) {
            part.metadata.materialIndex = colorIndex;
          }
        }
      }

      // Process the submeshes (children) of the current mesh, sorted alphabetically
      const sortedChildMeshes = part
        .getChildMeshes()
        .filter((child) => !isTextPlaneMesh(child))
        .sort((a, b) => a.name.localeCompare(b.name));
      sortedChildMeshes.forEach((child) => applyColorInOrder(child));
    }

    // Start applying colours to the main mesh and its hierarchy

    if (useColorSlots) {
      flock.applyMaterialToHierarchy(mesh, colors, {
        applyColor: true,
        includeRoot: true,
        lineColours: true,
      });
    } else if (!isCharacterLike) {
      applyColorInOrder(mesh);
    } else {
      const root = getRootMesh(mesh);
      const currentPalette = {};
      const parts = [root, ...root.getChildMeshes()];
      parts.forEach((part) => {
        const partName = getPartNameFromMesh(part);
        if (!partName || currentPalette[partName]) return;
        const mat = part.material;
        const color = mat?.albedoColor || mat?.diffuseColor || null;
        if (color?.toHexString) currentPalette[partName] = color.toHexString();
      });

      let characterColors;
      if (Array.isArray(color) && color.length > 1) {
        characterColors = {
          hair: colors[0] ?? currentPalette.hair,
          skin: colors[1] ?? currentPalette.skin,
          eyes: colors[2] ?? currentPalette.eyes,
          tshirt: colors[3] ?? currentPalette.tshirt,
          shorts: colors[4] ?? currentPalette.shorts,
          sleeves: colors[5] ?? currentPalette.sleeves,
        };
      } else {
        const singleColor = Array.isArray(color) ? color[0] : color;
        characterColors = {
          hair: singleColor,
          skin: singleColor,
          eyes: singleColor,
          tshirt: singleColor,
          shorts: singleColor,
          sleeves: singleColor,
        };
      }

      flock.applyColorsToCharacter(mesh, characterColors);
      return;
    }

    // If no material was found, create a new one and set metadata
    if (!useColorSlots && materialToColorMap.size === 0) {
      flock.setMaterialWithCleanup(mesh, { color: colors[0] });
      mesh.metadata = mesh.metadata || {};
      if (mesh.metadata.materialIndex === undefined) {
        mesh.metadata.materialIndex = 0;
      }
    }

    try {
      if (mesh.metadata.shapeType === 'Cylinder') {
        mesh.forceSharedVertices();
        mesh.convertToFlatShadedMesh();
        mesh.refreshBoundingInfo();
      }
    } catch (e) {
      console.log('Error converting mesh to flat shaded:', e);
    }

    if (mesh.metadata?.glow) {
      flock.glowMesh(mesh);
    }
  },
  // Map a raw name (mesh/material/metadata) onto one of the canonical
  // character part names (hair, skin, eyes, tshirt, shorts, sleeves), or null
  // if it isn't a recognised character part.
  canonicalizePartName(name = '') {
    const CHARACTER_PART_ALIASES = {
      hair: 'hair',
      skin: 'skin',
      eyes: 'eyes',
      shorts: 'shorts',
      tshirt: 'tshirt',
      't-shirt': 'tshirt',
      tee: 'tshirt',
      sleeves: 'sleeves',
      sleeve: 'sleeves',
      detail: 'sleeves',
      shoes: 'sleeves',
    };

    const s = String(name).toLowerCase();
    for (const key of Object.keys(CHARACTER_PART_ALIASES)) {
      if (s === key || s.includes(key)) return CHARACTER_PART_ALIASES[key];
    }
    return null;
  },
  getCanonicalPartName(node) {
    return (
      flock.canonicalizePartName(node?.metadata?.materialPartName) ||
      flock.canonicalizePartName(node?.material?.name) ||
      flock.canonicalizePartName(node?.name)
    );
  },
  applyColorToMaterial(part, materialName, color) {
    const targetPart = flock.canonicalizePartName(materialName);
    const partName = flock.getCanonicalPartName(part);

    if (part.material && targetPart && partName === targetPart) {
      part.metadata = part.metadata || {};
      part.metadata.materialPartName = targetPart;
      if (typeof color === 'object' && color !== null && !Array.isArray(color)) {
        flock.applyMaterialToCharacterPart(part, color);
      } else {
        flock.restoreCharacterPartMaterial(part);
        part.material.diffuseColor = flock.BABYLON.Color3.FromHexString(
          flock.getColorFromString(color)
        );
        part.material.albedoColor = flock.BABYLON.Color3.FromHexString(
          flock.getColorFromString(color)
        );
      }
    }

    part.getChildMeshes().forEach((child) => {
      flock.applyColorToMaterial(child, materialName, color);
    });
  },
  applyMaterialToCharacterPart(part, descriptor) {
    if (!part.material.metadata?.isManaged && !characterPartOriginals.has(part)) {
      const original = part.material;
      characterPartOriginals.set(part, {
        material: original,
        uvs: Array.from(part.getVerticesData(flock.BABYLON.VertexBuffer.UVKind) ?? []),
      });
      flock.retainMaterial(original);
      part.onDisposeObservable.addOnce(() => {
        retainedMaterials.delete(original);
        flock.disposeOldMaterial(original, [part]);
      });
    }
    flock.setMaterialWithCleanup(part, descriptor);
    flock.retileMeshTexture(part);
  },
  restoreCharacterPartMaterial(part) {
    const replaced = part.material;
    if (!replaced?.metadata?.isManaged) return;

    const saved = characterPartOriginals.get(part);
    if (saved && flock.scene.materials.includes(saved.material)) {
      part.material = saved.material;
      if (saved.uvs.length) {
        part.setVerticesData(flock.BABYLON.VertexBuffer.UVKind, saved.uvs, true);
      }
    } else {
      part.material = new flock.BABYLON.StandardMaterial(`${part.name}_colour`, flock.scene);
      part.material.backFaceCulling = replaced.backFaceCulling;
    }
    flock.disposeOldMaterial(replaced, [part]);
  },
  applyColorsToCharacter(mesh, colors) {
    const {
      hair: hairColor,
      skin: skinColor,
      eyes: eyesColor,
      sleeves: sleevesColor,
      shorts: shortsColor,
      tshirt: tshirtColor,
    } = colors;

    const seedPartMetadata = (part, label) => {
      if (!part) return;
      part.metadata = part.metadata || {};
      if (!part.metadata.materialPartName) {
        part.metadata.materialPartName = label;
      }
    };

    const ensurePartMetadata = (root) => {
      if (!root) return;
      const parts = [root, ...root.getChildMeshes()];
      parts.forEach((part) => {
        if (!part) return;
        const rawName = part.metadata?.materialPartName || part.material?.name || part.name;
        const lower = String(rawName || '').toLowerCase();
        if (lower.includes('hair')) seedPartMetadata(part, 'hair');
        else if (lower.includes('skin')) seedPartMetadata(part, 'skin');
        else if (lower.includes('eyes')) seedPartMetadata(part, 'eyes');
        else if (lower.includes('shorts')) seedPartMetadata(part, 'shorts');
        else if (lower.includes('tshirt') || lower.includes('t-shirt') || lower.includes('tee'))
          seedPartMetadata(part, 'tshirt');
        else if (
          lower.includes('sleeves') ||
          lower.includes('sleeve') ||
          lower.includes('detail') ||
          lower.includes('shoes')
        )
          seedPartMetadata(part, 'sleeves');
      });
    };

    ensurePartMetadata(mesh);

    if (hairColor != null) flock.applyColorToMaterial(mesh, 'Hair', hairColor);
    if (skinColor != null) flock.applyColorToMaterial(mesh, 'Skin', skinColor);
    if (eyesColor != null) flock.applyColorToMaterial(mesh, 'Eyes', eyesColor);
    if (sleevesColor != null) flock.applyColorToMaterial(mesh, 'Detail', sleevesColor);
    if (shortsColor != null) flock.applyColorToMaterial(mesh, 'Shorts', shortsColor);
    if (tshirtColor != null) flock.applyColorToMaterial(mesh, 'TShirt', tshirtColor);
    if (tshirtColor != null) flock.applyColorToMaterial(mesh, 'Tshirt', tshirtColor);
    if (sleevesColor != null) flock.applyColorToMaterial(mesh, 'Sleeves', sleevesColor);
    if (sleevesColor != null) flock.applyColorToMaterial(mesh, 'Shoes', sleevesColor);
  },
  changeMaterial(meshName, materialName, color) {
    const texturePath = assetUrl(flock.texturePath, materialName);
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'changeMaterial', name: meshName })) {
          resolve();
          return;
        }
        if (flock.materialsDebug)
          console.log(`Changing material of ${meshName} to ${materialName}`);
        flock._applyLinked(mesh, 'material', (target) =>
          flock.changeMaterialMesh(target, materialName, texturePath, color)
        );
        resolve();
      });
    });
  },
  hexToRgb(hex) {
    const result = /^#?([a-f\d]{2})([a-f\d]{2})([a-f\d]{2})$/i.exec(hex);
    return result
      ? {
          r: parseInt(result[1], 16),
          g: parseInt(result[2], 16),
          b: parseInt(result[3], 16),
        }
      : null;
  },
  // The depth pre-pass shader paints opaque black, so hot swapping must not be
  // allowed to stand it in for the colour variant while that one compiles.
  setDepthPrePass(material, enabled) {
    if (!material) return;
    material.needDepthPrePass = enabled;
    material.allowShaderHotSwapping = !enabled;
  },
  // Babylon skips a mesh until every texture on its material has loaded, so
  // attaching up front leaves a hole where the mesh should be. Show the flat
  // colour immediately and attach once the image is in.
  attachTextureWhenLoaded(material, texture) {
    if (!material || !texture) return texture;

    if (texture.isReady()) {
      material.diffuseTexture = texture;
      return texture;
    }

    material.metadata ??= {};
    material.metadata.pendingTexture = texture;

    let loaded = false;
    const observer = texture.onLoadObservable.addOnce(() => {
      loaded = true;
      material.diffuseTexture = texture;
      if (material.metadata?.pendingTexture === texture) {
        delete material.metadata.pendingTexture;
      }
    });
    material.onDisposeObservable.addOnce(() => {
      texture.onLoadObservable.remove(observer);
      if (!loaded) flock._disposeTextureIfUnused(texture);
    });

    return texture;
  },
  // A clone taken mid-load waits for the same load, then takes its own texture copy.
  inheritPendingTexture(source, clone) {
    const pending = source?.metadata?.pendingTexture;
    if (!pending || !clone || clone.diffuseTexture) return clone;

    if (pending.isReady()) {
      clone.diffuseTexture = pending.clone();
      return clone;
    }

    clone.metadata ??= {};
    clone.metadata.pendingTexture = pending;

    let loaded = false;
    const observer = pending.onLoadObservable.addOnce(() => {
      loaded = true;
      clone.diffuseTexture = pending.clone();
      if (clone.metadata?.pendingTexture === pending) {
        delete clone.metadata.pendingTexture;
      }
    });
    clone.onDisposeObservable.addOnce(() => {
      pending.onLoadObservable.remove(observer);
      if (!loaded) flock._disposeTextureIfUnused(pending);
    });

    return clone;
  },
  // 1x1 white stand-in for shader materials, which sample the texture directly
  // and so can't defer it. Scene-owned so it dies with the scene.
  whitePlaceholderTexture() {
    const scene = flock.scene;
    if (!scene) return null;

    const store = (scene.reservedDataStore ??= {});
    if (!store.flockWhitePlaceholder || store.flockWhitePlaceholder.isDisposed?.()) {
      const texture = new flock.BABYLON.DynamicTexture(
        'flockTexturePlaceholder',
        { width: 1, height: 1 },
        scene,
        false
      );
      const ctx = texture.getContext();
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, 1, 1);
      texture.update();
      store.flockWhitePlaceholder = texture;
    }
    return store.flockWhitePlaceholder;
  },
  // The texture a material renders with, which mid-load is still pending.
  materialTexture(material) {
    if (!material) return null;
    return (
      material.diffuseTexture ||
      material.albedoTexture ||
      material.baseTexture ||
      material.metadata?.pendingTexture ||
      null
    );
  },
  changeMaterialMesh(mesh, materialName, texturePath, color, alpha = 1) {
    if (flock.isLine(mesh)) return;
    if (flock.materialsDebug) console.log('Change material', materialName, color);
    flock.ensureUniqueMaterial(mesh);

    // Create a new material
    const material = new flock.BABYLON.StandardMaterial(materialName, flock.scene);

    // Load the texture if provided
    if (texturePath) {
      flock.attachTextureWhenLoaded(material, new flock.BABYLON.Texture(texturePath, flock.scene));
    }

    // Set colour if provided
    if (color) {
      const hexColor = flock.getColorFromString(color);
      const babylonColor = flock.BABYLON.Color3.FromHexString(hexColor);
      material.diffuseColor = babylonColor;
    }

    material.alpha = alpha;
    material.backFaceCulling = false;

    const isTextPlaneMesh = (part) => part?.name === 'textPlane' || part?.metadata?.isTextPlane;

    // Assign the material to the mesh and its descendants
    const allMeshes = [mesh]
      .concat(mesh.getDescendants())
      .filter((part) => !isTextPlaneMesh(part) && !flock.isLine(part));
    const oldMaterials = new Set(allMeshes.map((part) => part.material).filter(Boolean));
    allMeshes.forEach((part) => {
      part.material = material;
      flock.adjustMaterialTilingToMesh(part, material);
    });
    oldMaterials.forEach((old) => flock.disposeOldMaterial(old));

    if (mesh.metadata?.glow) {
      flock.glowMesh(mesh);
    }

    return material;
  },

  setMaterial(meshName, materials) {
    const materialArray = Array.isArray(materials) ? materials : [materials];

    flock.setMaterialInternal(meshName, materialArray);
  },
  setMaterialInternal(meshName, materials) {
    return new Promise((resolve) => {
      flock.whenModelReady(meshName, (mesh) => {
        if (!flock.requireMesh(mesh, { api: 'setMaterial', name: meshName })) {
          resolve();
          return;
        }
        flock._applyLinked(mesh, 'material', (target) => {
          flock.applyMaterialToHierarchy(target, materials, {
            applyColor: true,
            blockKey: null,
          });

          if (target.metadata?.glow) {
            flock.glowMesh(target);
          }
        });
        resolve();
      });
    });
  },
  createMaterial({
    color,
    materialName,
    alpha,
    glow = false,
    direction,
    bands = false,
    noise = 0,
    scale = 1,
    angle = 0,
  } = {}) {
    const tiling =
      (Object.hasOwn(textureTilingFactors, materialName) ? textureTilingFactors[materialName] : 1) /
      (Number.isFinite(scale) && scale > 0 ? scale : 1);
    const rotation = ((Number(angle) || 0) * Math.PI) / 180;
    if (flock?.materialsDebug) console.log(`Create material: ${materialName}`);
    let material;
    const texturePath = materialName == null ? null : assetUrl(flock.texturePath, materialName);

    // Normalize single-element array to plain value
    if (Array.isArray(color) && color.length === 1) color = color[0];
    if (Array.isArray(color) && color.length >= 2) {
      const normalizedColors = color.map((c) => flock.getColorFromString(c).toLowerCase());
      const allColorsIdentical = normalizedColors.every((c) => c === normalizedColors[0]);
      if (allColorsIdentical) {
        color = normalizedColors[0];
      }
    }

    const attachTiledTexture = (target) => {
      const texture = new flock.BABYLON.Texture(texturePath, flock.scene);
      texture.uScale = tiling;
      texture.vScale = tiling;
      texture.wAng = rotation;
      texture.wrapU = flock.BABYLON.Texture.WRAP_ADDRESSMODE;
      texture.wrapV = flock.BABYLON.Texture.WRAP_ADDRESSMODE;
      flock.attachTextureWhenLoaded(target, texture);
    };

    if (Array.isArray(color) && color.length >= 2) {
      const textured = texturePath !== null && materialName !== 'none.png';
      if (!textured || isGradientDirection(direction)) {
        material = flock.createGradientMaterial(
          materialName,
          color,
          textured || isHeightDirection(direction)
            ? direction
            : ((Number(direction) || 0) + (Number(angle) || 0)) % 360,
          { bands, noise }
        );
        if (textured) attachTiledTexture(material);
        material.backFaceCulling = false;
      } else {
        // Use shader-based color replacement for patterned materials
        material = flock.createColorReplaceShaderMaterial(
          materialName,
          texturePath,
          color,
          tiling,
          rotation
        );
        material.backFaceCulling = false;
      }
    } else {
      // Default to StandardMaterial for single color or no color
      material = new flock.BABYLON.StandardMaterial(materialName, flock.scene);

      // Load texture if provided
      if (texturePath) attachTiledTexture(material);

      // Set single color if provided
      if (color) {
        const hexColor = flock.getColorFromString(color);
        const babylonColor = flock.BABYLON.Color3.FromHexString(hexColor);
        material.diffuseColor = babylonColor;
      }

      material.backFaceCulling = false;
    }

    material.alpha = alpha;

    // Update alpha for shader materials
    if (material.setFloat && alpha !== undefined) {
      material.setFloat('alpha', alpha);
    }

    // Emissive would flatten a gradient, so those glow through the halo alone.
    if (glow && material.emissiveColor !== undefined && !Array.isArray(color)) {
      material.emissiveColor = color
        ? flock.BABYLON.Color3.FromHexString(flock.getColorFromString(color))
        : flock.BABYLON.Color3.White();
      material.emissiveIntensity = 1.0;
    }

    if (flock.materialsDebug) console.log(`Created the material: ${material.name}`);
    return material;
  },
  // A gradient material is shared between meshes, so the range it spans has to be
  // set per draw call. Every route that produces one must attach this, or the
  // gradient keeps the placeholder bounds it was constructed with.
  createGradientMaterial(name, colors, direction, { bands = false, noise = 0 } = {}) {
    const material = new flock.BABYLON.StandardMaterial(name, flock.scene);
    const plugin = gradientPluginOn(material) ?? new (gradientPluginClass())(material);
    plugin.setColors(colors, direction, { bands, noise });

    material.metadata = {
      ...(material.metadata || {}),
      gradientDirection: isHeightDirection(direction) ? direction : Number(direction) || 0,
      gradientColors: colors.slice(),
      gradientBands: bands === true,
      gradientNoise: Number(noise) || 0,
    };

    return material;
  },
  // Create shader material for color replacement
  registerFogAwareShaderMaterial(material) {
    if (!material) return;
    flock._fogAwareShaderMaterials ??= new Set();
    flock._fogAwareShaderMaterials.add(material);
    material.onDisposeObservable?.add(() => {
      flock._fogAwareShaderMaterials?.delete(material);
    });
  },
  updateFogUniformsForShaderMaterial(material) {
    if (!material?.setVector3 || !material?.setFloat || !material?.setInt) return;

    const scene = flock.scene;
    const fogColor = scene?.fogColor || flock.BABYLON.Color3.Black();

    material.setVector3('fogColor', new flock.BABYLON.Vector3(fogColor.r, fogColor.g, fogColor.b));
    material.setFloat('fogDensity', scene?.fogDensity ?? 0);
    material.setFloat('fogStart', scene?.fogStart ?? 0);
    material.setFloat('fogEnd', scene?.fogEnd ?? 0);
    material.setInt('fogMode', scene?.fogMode ?? flock.BABYLON.Scene.FOGMODE_NONE);
  },
  updateFogAwareShaderMaterials() {
    if (!flock._fogAwareShaderMaterials) return;
    flock._fogAwareShaderMaterials.forEach((material) => {
      flock.updateFogUniformsForShaderMaterial(material);
    });
  },
  createColorReplaceShaderMaterial(materialName, texturePath, colors, tiling = 1, rotation = 0) {
    // Define vertex shader
    const vertexShader = `
      precision highp float;
      attribute vec3 position;
      attribute vec2 uv;
      #include<bonesDeclaration>

      uniform mat4 world;
      uniform mat4 view;
      uniform mat4 viewProjection;

      varying vec2 vUV;
      varying vec3 vFogPosition;

      void main(void) {
        mat4 finalWorld = world;
        #include<bonesVertex>
        vec4 worldPosition = finalWorld * vec4(position, 1.0);
        vec4 viewPosition = view * worldPosition;
        gl_Position = viewProjection * worldPosition;
        vUV = uv;
        vFogPosition = viewPosition.xyz;
      }
    `;

    // Define updated fragment shader
    const fragmentShader = `
      precision highp float;

      varying vec2 vUV;

      uniform sampler2D textureSampler;
      uniform vec3 lightColor;      // Replaces white
      uniform vec3 greyTintColor;   // Tints greys in proportion
      uniform vec3 darkColor;       // Replaces black (when colorCount >= 3)
      uniform int colorCount;
      uniform float alpha;
      uniform float uScale;         // Horizontal tiling
      uniform float vScale;         // Vertical tiling
      uniform float uvAngle;
      uniform vec3 fogColor;
      uniform float fogDensity;
      uniform float fogStart;
      uniform float fogEnd;
      uniform int fogMode;

      varying vec3 vFogPosition;

      void main(void) {
        vec2 tiledUV = vec2(vUV.x * uScale, vUV.y * vScale);
        float c = cos(uvAngle);
        float s = sin(uvAngle);
        vec2 scaledUV = vec2(c * tiledUV.x - s * tiledUV.y, s * tiledUV.x + c * tiledUV.y);
        vec4 texColor = texture2D(textureSampler, scaledUV);

        if (texColor.a < 0.5) {
          discard;
        }

        float brightness = (texColor.r + texColor.g + texColor.b) / 3.0;
        float colorDiff = max(
          max(abs(texColor.r - texColor.g), abs(texColor.r - texColor.b)),
          abs(texColor.g - texColor.b)
        );

        vec3 finalColor;
        if (brightness > 0.95 && colorDiff < 0.05) {
          // Replace near-white
          finalColor = lightColor;
        } else if (colorCount >= 3 && brightness < 0.2 && colorDiff < 0.2) {
          // Replace near-black (third color)
          finalColor = darkColor;
        } else if (colorDiff < 0.2) {
          // Tint greys
          finalColor = brightness * greyTintColor;
        } else {
          // Leave as is
          finalColor = texColor.rgb;
        }

        float fogDistance = length(vFogPosition);
        float fogFactor = 1.0;
        if (fogMode == 1) {
          fogFactor = exp(-fogDensity * fogDistance);
        } else if (fogMode == 2) {
          fogFactor = exp(-pow(fogDensity * fogDistance, 2.0));
        } else if (fogMode == 3) {
          fogFactor = (fogEnd - fogDistance) / max(0.0001, fogEnd - fogStart);
        }
        fogFactor = clamp(fogFactor, 0.0, 1.0);

        vec3 foggedColor = mix(fogColor, finalColor, fogFactor);
        gl_FragColor = vec4(foggedColor, texColor.a * alpha);
      }
    `;

    // Create shader material
    const shaderMaterial = new flock.BABYLON.ShaderMaterial(
      materialName + '_shader',
      flock.scene,
      {
        vertex: 'colorReplace',
        fragment: 'colorReplace',
      },
      {
        attributes: ['position', 'uv'],
        uniforms: [
          'viewProjection',
          'world',
          'view',
          'textureSampler',
          'lightColor',
          'greyTintColor',
          'darkColor',
          'colorCount',
          'alpha',
          'uScale',
          'vScale',
          'uvAngle',
          'fogColor',
          'fogDensity',
          'fogStart',
          'fogEnd',
          'fogMode',
        ],
        needAlphaBlending: false,
      }
    );

    // Register shaders
    flock.BABYLON.Effect.ShadersStore['colorReplaceVertexShader'] = vertexShader;
    flock.BABYLON.Effect.ShadersStore['colorReplaceFragmentShader'] = fragmentShader;

    // Set texture
    if (texturePath) {
      const texture = new flock.BABYLON.Texture(texturePath, flock.scene);
      texture.wrapU = flock.BABYLON.Texture.WRAP_ADDRESSMODE;
      texture.wrapV = flock.BABYLON.Texture.WRAP_ADDRESSMODE;
      const placeholder = texture.isReady() ? null : flock.whitePlaceholderTexture();
      if (placeholder) {
        // White resolves to the first colour below, so the mesh shows flat
        // colour rather than vanishing until the image arrives.
        shaderMaterial.setTexture('textureSampler', placeholder);
        let loaded = false;
        const observer = texture.onLoadObservable.addOnce(() => {
          loaded = true;
          shaderMaterial.setTexture('textureSampler', texture);
        });
        shaderMaterial.onDisposeObservable.addOnce(() => {
          texture.onLoadObservable.remove(observer);
          if (!loaded) flock._disposeTextureIfUnused(texture);
        });
      } else {
        shaderMaterial.setTexture('textureSampler', texture);
      }
      // Apply tiling through shader uniforms (shader materials don't automatically use texture matrix)
      shaderMaterial.setFloat('uScale', tiling);
      shaderMaterial.setFloat('vScale', tiling);
      shaderMaterial.setFloat('uvAngle', rotation);
    }

    // Convert colors and set uniforms
    const colorLight = flock.hexToRgb(flock.getColorFromString(colors[0])); // replaces white
    const colorGrey = flock.hexToRgb(flock.getColorFromString(colors[1])); // tints greys

    shaderMaterial.setVector3(
      'lightColor',
      new flock.BABYLON.Vector3(colorLight.r / 255.0, colorLight.g / 255.0, colorLight.b / 255.0)
    );

    shaderMaterial.setVector3(
      'greyTintColor',
      new flock.BABYLON.Vector3(colorGrey.r / 255.0, colorGrey.g / 255.0, colorGrey.b / 255.0)
    );

    const colorDark =
      colors.length >= 3
        ? flock.hexToRgb(flock.getColorFromString(colors[2]))
        : { r: 0, g: 0, b: 0 };
    shaderMaterial.setVector3(
      'darkColor',
      new flock.BABYLON.Vector3(colorDark.r / 255.0, colorDark.g / 255.0, colorDark.b / 255.0)
    );
    shaderMaterial.setInt('colorCount', colors.length);

    shaderMaterial.setFloat('alpha', 1.0);
    flock.registerFogAwareShaderMaterial(shaderMaterial);
    flock.updateFogUniformsForShaderMaterial(shaderMaterial);
    shaderMaterial.onBindObservable?.add(() => {
      flock.updateFogUniformsForShaderMaterial(shaderMaterial);
    });

    return shaderMaterial;
  },
  createMultiGradientShaderMaterial(materialName, colors) {
    // Vertex Shader
    const vertexShader = `
      precision highp float;
      attribute vec3 position;
      attribute vec2 uv;

      uniform mat4 worldViewProjection;
      varying vec2 vUV;

      void main(void) {
        gl_Position = worldViewProjection * vec4(position, 1.0);
        vUV = uv;
      }
    `;

    // Fixed Fragment Shader with unrolled blending logic
    const fragmentShader = `
      precision highp float;

      varying vec2 vUV;
      uniform vec3 color[6];
      uniform int colorCount;
      uniform float alpha;

      void main(void) {
        float y = clamp(vUV.y, 0.0, 1.0);
        float step = 1.0 / float(colorCount - 1);
        vec3 finalColor = color[colorCount - 1];

        if (colorCount >= 2) {
          float lower = 0.0 * step;
          float upper = 1.0 * step;
          if (y >= lower && y <= upper) {
            float t = (y - lower) / step;
            finalColor = mix(color[0], color[1], t);
          }
        }

        if (colorCount >= 3) {
          float lower = 1.0 * step;
          float upper = 2.0 * step;
          if (y >= lower && y <= upper) {
            float t = (y - lower) / step;
            finalColor = mix(color[1], color[2], t);
          }
        }

        if (colorCount >= 4) {
          float lower = 2.0 * step;
          float upper = 3.0 * step;
          if (y >= lower && y <= upper) {
            float t = (y - lower) / step;
            finalColor = mix(color[2], color[3], t);
          }
        }

        if (colorCount >= 5) {
          float lower = 3.0 * step;
          float upper = 4.0 * step;
          if (y >= lower && y <= upper) {
            float t = (y - lower) / step;
            finalColor = mix(color[3], color[4], t);
          }
        }

        if (colorCount >= 6) {
          float lower = 4.0 * step;
          float upper = 5.0 * step;
          if (y >= lower && y <= upper) {
            float t = (y - lower) / step;
            finalColor = mix(color[4], color[5], t);
          }
        }

        gl_FragColor = vec4(finalColor, alpha);
      }
    `;

    // Register shaders once
    if (!flock.BABYLON.Effect.ShadersStore['multiGradientVertexShader']) {
      flock.BABYLON.Effect.ShadersStore['multiGradientVertexShader'] = vertexShader;
    }
    if (!flock.BABYLON.Effect.ShadersStore['multiGradientFragmentShader']) {
      flock.BABYLON.Effect.ShadersStore['multiGradientFragmentShader'] = fragmentShader;
    }

    // Create shader material
    const shaderMaterial = new flock.BABYLON.ShaderMaterial(
      materialName + '_multiGradient',
      flock.scene,
      {
        vertex: 'multiGradient',
        fragment: 'multiGradient',
      },
      {
        attributes: ['position', 'uv'],
        uniforms: ['worldViewProjection', 'color', 'colorCount', 'alpha'],
        needAlphaBlending: false,
      }
    );

    // Clamp to max 6 colors
    const clampedColors = colors.slice(0, 6);
    const count = clampedColors.length;

    for (let i = 0; i < 6; i++) {
      const hex = flock.getColorFromString(clampedColors[i] || clampedColors[count - 1]);
      const rgb = flock.hexToRgb(hex);
      shaderMaterial.setVector3(
        `color[${i}]`,
        new flock.BABYLON.Vector3(rgb.r / 255.0, rgb.g / 255.0, rgb.b / 255.0)
      );
    }

    shaderMaterial.setInt('colorCount', count);
    shaderMaterial.setFloat('alpha', 1.0);

    return shaderMaterial;
  },
  isMaterialStillInUse(material, excludeMeshes = []) {
    return flock.scene.meshes.some((m) => {
      if (excludeMeshes.includes(m) || m.isDisposed() || !m.material) return false;
      if (m.material === material) return true;
      return (
        m.material instanceof flock.BABYLON.MultiMaterial &&
        m.material.subMaterials.includes(material)
      );
    });
  },
  retainMaterial(material) {
    if (material) retainedMaterials.add(material);
  },
  // A texture another material samples, or is still waiting to load, stays alive.
  _disposeTextureIfUnused(texture) {
    const scene = texture?.getScene?.();
    if (!scene?.textures.includes(texture)) return;
    if (texture === scene.reservedDataStore?.flockWhitePlaceholder) return;
    const inUse = scene.materials.some(
      (m) => m.hasTexture?.(texture) || m.metadata?.pendingTexture === texture
    );
    if (!inUse) texture.dispose();
  },
  disposeOldMaterial(material, excludeMeshes = []) {
    const scene = material?.getScene?.();
    const isMulti = material instanceof flock.BABYLON.MultiMaterial;
    if (!(isMulti ? scene?.multiMaterials : scene?.materials)?.includes(material)) return;
    if (material === scene._defaultMaterial || retainedMaterials.has(material)) return;
    if (flock.isMaterialStillInUse(material, excludeMeshes)) return;

    const cacheKey = material.metadata?.cacheKey;
    if (cacheKey && flock.materialCache?.[cacheKey] === material) {
      delete flock.materialCache[cacheKey];
    }

    if (isMulti) {
      const subMaterials = material.subMaterials.filter(Boolean);
      material.dispose();
      subMaterials.forEach((sub) => flock.disposeOldMaterial(sub, excludeMeshes));
      return;
    }

    const textures = material.getActiveTextures?.() ?? [];
    material.dispose();
    textures.forEach((texture) => flock._disposeTextureIfUnused(texture));
  },
  setMaterialWithCleanup(mesh, materialData) {
    if (!mesh || mesh.getClassName?.() === 'InstancedMesh') return;

    const oldMat = mesh.material;

    // Transparency belongs to the object: a colour naming no alpha keeps the
    // mesh's own.
    const newMat = flock.getOrCreateMaterial(materialData, oldMat?.alpha ?? 1);

    if (oldMat === newMat) return;

    mesh.material = newMat;
    flock.disposeOldMaterial(oldMat, [mesh]);
  },
  getOrCreateMaterial(colorInput, alpha = 1, { cached = true } = {}) {
    if (isTextDescriptor(colorInput?.color)) {
      const inner = colorInput.color;
      colorInput = { ...inner, alpha: inner.alpha ?? colorInput.alpha };
    }
    if (isTextDescriptor(colorInput)) {
      return flock.getOrCreateTextMaterial(readTextParams(colorInput, alpha), { cached });
    }

    const isObject =
      typeof colorInput === 'object' && colorInput !== null && !Array.isArray(colorInput);

    let rawColor;
    let texName = 'none.png';
    let finalAlpha = alpha;
    let finalGlow = false;
    let finalDirection;
    let finalStyle = readGradientStyle(null);

    if (isObject) {
      const inner = colorInput.color || colorInput.baseColor;
      const isInnerObject = typeof inner === 'object' && inner !== null && !Array.isArray(inner);

      if (isInnerObject) {
        rawColor = inner.color || inner.baseColor || '#ffffff';
        texName =
          inner.materialName ||
          inner.textureSet ||
          colorInput.materialName ||
          colorInput.textureSet ||
          'none.png';
        finalAlpha =
          inner.alpha !== undefined
            ? inner.alpha
            : colorInput.alpha !== undefined
              ? colorInput.alpha
              : alpha;
        finalGlow = inner.glow !== undefined ? inner.glow : (colorInput.glow ?? false);
        finalDirection = readGradientDirection(inner) ?? readGradientDirection(colorInput);
        const innerStyle = readGradientStyle(inner);
        const outerStyle = readGradientStyle(colorInput);
        finalStyle = {
          bands: innerStyle.bands || outerStyle.bands,
          noise: innerStyle.noise || outerStyle.noise,
        };
      } else {
        rawColor = inner || '#ffffff';
        texName = colorInput.materialName || colorInput.textureSet || 'none.png';
        finalAlpha = colorInput.alpha !== undefined ? colorInput.alpha : alpha;
        finalGlow = colorInput.glow ?? false;
        finalDirection = readGradientDirection(colorInput);
        finalStyle = readGradientStyle(colorInput);
      }
    } else {
      rawColor = colorInput || '#ffffff';
    }

    const folded = gradientWithAngle(
      rawColor,
      texName,
      finalDirection,
      readTextureAngle(colorInput),
      finalStyle
    );
    finalDirection = folded.direction;
    const numericAlpha =
      typeof finalAlpha === 'string' && finalAlpha.trim() !== '' ? Number(finalAlpha) : finalAlpha;
    if (Number.isFinite(numericAlpha)) finalAlpha = clampToRange(numericAlpha, 'unit');
    const finalAngle = folded.angle;
    const colorKey = withGradientDirection(
      Array.isArray(rawColor) ? rawColor.join('-') : rawColor,
      finalDirection,
      finalStyle
    );
    const finalScale = readTextureScale(colorInput);
    const cacheKey = materialCacheKey(
      colorKey,
      finalAlpha,
      texName,
      finalGlow,
      finalScale,
      finalAngle
    );

    if (!flock.materialCache) flock.materialCache = Object.create(null);
    if (cached && flock.materialCache[cacheKey]) return flock.materialCache[cacheKey];

    const materialParams = {
      color: rawColor,
      materialName: texName,
      alpha: finalAlpha,
      glow: finalGlow,
      scale: finalScale,
      angle: finalAngle,
      ...(isGradientDirection(finalDirection) ? { direction: finalDirection } : {}),
      ...(finalStyle.bands ? { bands: true } : {}),
      ...(finalStyle.noise ? { noise: finalStyle.noise } : {}),
    };

    const newMat = flock.createMaterial(materialParams);

    newMat.name = cacheKey;
    newMat.alpha = finalAlpha;

    if (!newMat.metadata) newMat.metadata = {};
    newMat.metadata.cacheKey = cacheKey;
    newMat.metadata.isManaged = true;
    newMat.metadata.texName = texName;
    if (finalScale !== 1) newMat.metadata.textureScale = finalScale;
    if (finalAngle !== 0) newMat.metadata.textureAngle = finalAngle;

    if (finalAlpha < 1) {
      newMat.transparencyMode = flock.BABYLON.Material.MATERIAL_ALPHABLEND;
      flock.setDepthPrePass(newMat, true);
    }

    if (cached) flock.materialCache[cacheKey] = newMat;
    return newMat;
  },
  getOrCreateTextMaterial(params, { cached = true } = {}) {
    const cacheKey = textMaterialCacheKey(params);
    if (!flock.materialCache) flock.materialCache = Object.create(null);
    if (cached && flock.materialCache[cacheKey]) return flock.materialCache[cacheKey];

    const texture = new flock.BABYLON.DynamicTexture(
      'textMaterialTexture',
      { width: TEXT_TEXTURE_SIZE, height: TEXT_TEXTURE_SIZE },
      flock.scene,
      true
    );
    drawTextTile(texture.getContext(), params);
    texture.update();
    texture.wrapU = flock.BABYLON.Texture.WRAP_ADDRESSMODE;
    texture.wrapV = flock.BABYLON.Texture.WRAP_ADDRESSMODE;
    texture.uScale = TEXTURE_TILE_SIZE / params.scale;
    texture.vScale = TEXTURE_TILE_SIZE / params.scale;
    texture.wAng = (params.angle * Math.PI) / 180;

    const material = new flock.BABYLON.StandardMaterial(cacheKey, flock.scene);
    material.diffuseTexture = texture;
    material.backFaceCulling = false;
    if (params.alpha < 1) {
      texture.hasAlpha = true;
      material.useAlphaFromDiffuseTexture = true;
      material.transparencyMode = flock.BABYLON.Material.MATERIAL_ALPHABLEND;
      flock.setDepthPrePass(material, true);
    }

    material.metadata = {
      cacheKey,
      isManaged: true,
      texName: 'text',
      textParams: { ...params },
    };

    if (cached) flock.materialCache[cacheKey] = material;
    return material;
  },
  _ownerBlockKey(node) {
    for (let current = node; current; current = current.parent) {
      if (current.metadata?.blockKey !== undefined) return current.metadata.blockKey;
    }
    return undefined;
  },
  _isSeparateObject(node) {
    const key = node?.metadata?.blockKey;
    if (key === undefined || !node.parent) return false;
    return key !== flock._ownerBlockKey(node.parent);
  },
  _ownDescendants(rootMesh) {
    const own = [];
    const walk = (node) => {
      for (const child of node.getChildren()) {
        if (flock._isSeparateObject(child)) continue;
        own.push(child);
        walk(child);
      }
    };
    walk(rootMesh);
    return own;
  },
  getColorSlots(rootMesh, { includeRoot = false, ownOnly = false, includeInstances = true } = {}) {
    const isTextPlaneMesh = (part) => part?.name === 'textPlane' || part?.metadata?.isTextPlane;
    const hasGeometry = (n) =>
      (n instanceof flock.BABYLON.Mesh ||
        (includeInstances && n instanceof flock.BABYLON.InstancedMesh)) &&
      n.getTotalVertices() > 0 &&
      !isTextPlaneMesh(n) &&
      !n.metadata?.boardFace;

    const descendants = ownOnly ? flock._ownDescendants(rootMesh) : rootMesh.getDescendants(false);
    const geometryMeshes = descendants
      .filter(hasGeometry)
      .sort((a, b) =>
        a.name.localeCompare(b.name, undefined, {
          numeric: true,
          sensitivity: 'base',
        })
      );

    // Creation leaves a model's own root out of the list; changeColor keeps
    // a primitive parent that has geometry of its own as the first slot.
    const rootIsSlot =
      includeRoot && hasGeometry(rootMesh) && rootMesh.metadata?.shapeType !== 'Group';
    const withRoot = rootIsSlot ? [rootMesh, ...geometryMeshes] : geometryMeshes;
    const targets = withRoot.length ? withRoot : [rootMesh];

    // Character models split a single logical part (e.g. the shorts) across
    // several sub-meshes. Group those by canonical part name so the whole
    // part draws one entry from the list, mirroring how the colour list is
    // distributed; otherwise the top and bottom of the shorts would land on
    // adjacent indices and get different materials. Meshes with no recognised
    // part name fall back to one slot each, preserving the per-mesh ordering
    // used by ordinary multi-mesh objects.
    const isCharacterLike = targets.some((m) => flock.getCanonicalPartName(m));

    if (isCharacterLike) {
      const groupIndexByKey = new Map();
      return targets.map((mesh) => {
        const part = flock.getCanonicalPartName(mesh);
        if (part) {
          mesh.metadata = mesh.metadata || {};
          mesh.metadata.materialPartName ||= part;
        }
        const key = part || `mesh:${mesh.uniqueId}`;
        let index = groupIndexByKey.get(key);
        if (index === undefined) {
          index = groupIndexByKey.size;
          groupIndexByKey.set(key, index);
        }
        return { mesh, index };
      });
    }

    return targets.map((mesh, index) => ({ mesh, index }));
  },
  applyMaterialToHierarchy(rootMesh, colorInput, opts = {}) {
    const applyColor = opts.applyColor ?? true;
    if (!applyColor || !rootMesh || !colorInput) return rootMesh;
    if (flock.isLine(rootMesh)) return rootMesh;
    if (flock._applyPieColours?.(rootMesh, normalizeColorInput(colorInput))) return rootMesh;
    if (flock._applyTextLetterColors(rootMesh, colorInput, opts)) return rootMesh;
    flock._claimLinked?.(rootMesh, 'colour');

    const slots = flock.getColorSlots(rootMesh, {
      includeRoot: opts.includeRoot,
      ownOnly: opts.ownOnly,
      includeInstances: false,
    });

    const isMaterialDescriptor = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);

    const getRawColor = (v) => {
      const raw = isMaterialDescriptor(v) ? v.color || v.baseColor : v;
      // A single-element colour list produces ["#rrggbb"]; normalise to a string
      // so that downstream callers like getColorFromString receive a plain string.
      return Array.isArray(raw) && raw.length === 1 ? raw[0] : raw;
    };

    const getTexName = (v) =>
      isMaterialDescriptor(v) ? v.materialName || v.textureSet || 'NONE' : 'NONE';

    const getAlpha = (v, m) =>
      (isMaterialDescriptor(v) ? (v.alpha ?? opts.alpha) : opts.alpha) ?? m?.material?.alpha ?? 1;

    const makeTargetCacheKey = (v, m) => {
      if (isTextDescriptor(v)) return textMaterialCacheKey(readTextParams(v, getAlpha(v, m)));
      const rawColor = getRawColor(v);
      const texName = String(getTexName(v));
      const style = readGradientStyle(v);
      const { direction, angle } = gradientWithAngle(
        rawColor,
        texName,
        readGradientDirection(v),
        readTextureAngle(v),
        style
      );
      const colorKey = withGradientDirection(
        Array.isArray(rawColor)
          ? rawColor.join('-')
          : flock.getColorFromString(rawColor) || '#ffffff',
        direction,
        style
      );
      const glow =
        typeof v === 'object' && v !== null && !Array.isArray(v) ? (v.glow ?? false) : false;

      return materialCacheKey(colorKey, getAlpha(v, m), texName, glow, readTextureScale(v), angle);
    };

    const applyOne = (m, v, index) => {
      if (!(m instanceof flock.BABYLON.Mesh)) return;
      if (flock.isLine(m)) {
        if (opts.lineColours) flock.changeLineColor(m, getRawColor(v));
        return;
      }

      m.metadata = m.metadata || {};

      if (index !== undefined) m.metadata.materialIndex = index;
      else if (m.metadata.materialIndex !== undefined) delete m.metadata.materialIndex;

      const targetCacheKey = makeTargetCacheKey(v, m);
      if (m.material?.metadata?.cacheKey === targetCacheKey) return;

      flock.setMaterialWithCleanup(m, v);

      if (m.material) {
        if (!flock.isTilingPrimitive(m)) flock.retileMeshTexture(m);
        flock.setDepthPrePass(m.material, getAlpha(v, m) > 0);
      }
    };

    if (Array.isArray(colorInput)) {
      const flat = colorInput.flat();
      if (!flat.length) return rootMesh;

      slots.forEach(({ mesh, index }) => applyOne(mesh, flat[index % flat.length], index));
    } else {
      slots.forEach(({ mesh }) => applyOne(mesh, colorInput));
    }

    return rootMesh;
  },
};

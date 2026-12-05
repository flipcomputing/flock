import { hideFromInspector } from '../ui/inspectorVisibility.js';
import { clampToRange } from '../config.js';
import { isAssetName } from './assets.js';

let flock;

const toModelScale = (scale) =>
  typeof scale === 'number' && Number.isFinite(scale) ? clampToRange(scale, 'modelScale') : 1;

export function setFlockReference(ref) {
  flock = ref;
}

function pairClonedNodes(source, clone, pairs = new Map()) {
  pairs.set(source, clone);
  const cloneChildren = clone.getDescendants(true);
  source
    .getDescendants(true)
    .filter((child) => child.clone)
    .forEach((child, i) => {
      if (cloneChildren[i]) pairClonedNodes(child, cloneChildren[i], pairs);
    });
  return pairs;
}

export const flockModels = {
  _cloneSkeletons(source, mesh) {
    const parts = [mesh, ...mesh.getChildMeshes(false)];
    if (!parts.some((part) => part.skeleton)) return;
    const clonedNodes = source ? pairClonedNodes(source, mesh) : new Map();
    const clones = new Map();
    parts.forEach((part) => {
      const original = part.skeleton;
      if (!original) return;
      let skeleton = clones.get(original);
      if (!skeleton) {
        skeleton = original.clone(`${original.name}_${mesh.uniqueId}`);
        skeleton.bones.forEach((bone, i) => {
          const linked = original.bones[i].getTransformNode();
          const target = linked && clonedNodes.get(linked);
          if (target) bone.linkTransformNode(target);
        });
        mesh.onDisposeObservable.addOnce(() => skeleton.dispose());
        clones.set(original, skeleton);
      }
      part.skeleton = skeleton;
    });
  },
  createCharacter({
    modelName,
    modelId,
    scale = 1,
    position = { x: 0, y: 0, z: 0 },
    colors = {
      hair: '#000000',
      skin: '#a15c33',
      eyes: '#0000ff',
      sleeves: '#ff0000',
      shorts: '#00ff00',
      tshirt: '#0000ff',
    },
    rotation = null,
    size = null,
    callback = () => {},
    then = null,
  }) {
    // Drop container references (do NOT dispose after addAllToScene)
    const releaseContainer = (container) => {
      try {
        container.meshes = [];
        container.materials = [];
        container.textures = [];
        container.skeletons = [];
        container.animationGroups = [];
      } catch (_) {
        console.warn('Suppressed non-critical error:', _);
      }
    };

    // --- bail if there is no live scene (e.g. called during dispose) ---
    if (!flock.scene || flock.scene.isDisposed) {
      console.warn('createCharacter: no active scene');
      return 'error_no_scene';
    }

    // --- validate ---
    if (!modelName || typeof modelName !== 'string' || modelName.length > 100) {
      console.warn('createCharacter: invalid modelName');
      return 'error_' + flock.scene.getUniqueId();
    }
    if (!modelId || typeof modelId !== 'string' || modelId.length > 100) {
      console.warn('createCharacter: invalid modelId');
      return 'error_' + flock.scene.getUniqueId();
    }

    // --- parse BEFORE sanitizing so blockKey remains RAW ---
    // e.g. "player__j9#WY5..."; without "__" the id is its own key.
    let [desiredBase, blockKey] = flock._splitBlockKey(modelId);

    // --- sanitize ONLY modelName + BASE (NOT the blockKey) ---
    modelName = modelName.replace(/[^a-zA-Z0-9._-]/g, '');
    if (!isAssetName(modelName)) {
      console.warn('createCharacter: invalid modelName');
      return 'error_' + flock.scene.getUniqueId();
    }
    // Capture the original base name before sanitization so we can register it as
    // an alias in modelReadyPromises. This lets whenModelReady("dimnnd monkey", ...)
    // resolve correctly even though the actual mesh name is "dimnndmonkey".
    const originalBase = desiredBase;
    desiredBase = desiredBase.replace(/[^a-zA-Z0-9._-]/g, '');
    // The sanitized base, captured before _reserveName may append a collision
    // suffix. The bare-base alias must only bridge a genuine sanitization
    // difference (originalBase !== sanitizedBase); it must NOT be registered for
    // pure duplicates where the names differ only by a collision suffix, which
    // would otherwise alias the bare model name onto the wrong instance.
    const sanitizedBase = desiredBase;

    if (flock.maxMeshesReached()) return 'error_' + flock.scene.getUniqueId();

    flock._recycleOldestByKey(modelName);

    // --- compose final runtime name using RAW key, and reserve it ---
    const desiredFinalName = desiredBase;
    const meshName = flock._reserveName(desiredFinalName); // may suffix on true collision
    const groupName = desiredBase; // group by base for onTrigger applyToGroup

    const x = Number.isFinite(position?.x) ? position.x : 0;
    const groundLevelSentinel = -999999;
    const numericY = typeof position?.y === 'string' ? Number(position.y) : position?.y;
    const y =
      position?.y === '__ground__level__' || numericY === groundLevelSentinel
        ? position.y
        : Number.isFinite(position?.y)
          ? position.y
          : 0;
    const z = Number.isFinite(position?.z) ? position.z : 0;
    scale = toModelScale(scale);

    // --- create readiness deferred (resolve OR reject) + abort hookup ---
    let resolveReady, rejectReady;
    const readyPromise = new Promise((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });
    // Aborted loads reject this promise; attach a benign catch so the
    // rejection never surfaces as an unhandled rejection when no
    // whenModelReady consumer attached a handler. Real consumers still
    // observe the rejection via their own .then/.catch registrations.
    readyPromise.catch(() => {});
    flock.modelReadyPromises.set(meshName, readyPromise);
    // Also register the pre-sanitization name (e.g. "dimnnd monkey" → "dimnndmonkey").
    // This lets event handlers declared before createCharacter (which still hold the
    // original variable value) resolve correctly via whenModelReady.
    // Guard A: only when there is a genuine sanitization difference, never for a
    // pure collision-suffix duplicate. Guard B: non-clobbering — the first writer
    // keeps the friendly alias rather than last-writer-wins.
    if (originalBase !== sanitizedBase && !flock.modelReadyPromises.has(originalBase)) {
      flock.modelReadyPromises.set(originalBase, readyPromise);
    }

    const signal = flock.abortController?.signal;
    const onAbort = () => {
      try {
        rejectReady(new Error('aborted'));
      } catch (error) {
        console.warn('Suppressed non-critical error:', error);
      }
      flock.modelReadyPromises.delete(meshName);
      if (
        originalBase !== sanitizedBase &&
        flock.modelReadyPromises.get(originalBase) === readyPromise
      )
        flock.modelReadyPromises.delete(originalBase);
      flock._releaseName?.(meshName);
      signal?.removeEventListener('abort', onAbort);
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const cleanupAbort = () => signal?.removeEventListener('abort', onAbort);

    // --- single load path ---
    flock.BABYLON.SceneLoader.LoadAssetContainerAsync(
      flock.modelPath,
      modelName,
      flock.scene,
      null,
      null,
      { signal: flock.abortController?.signal }
    )
      .then((container) => {
        // The scene was disposed / the load was aborted while this
        // container was still loading. Drop it without touching the
        // (now null) scene. On the abort path onAbort has already
        // rejected readyPromise and released the reserved name; on the
        // disposed-without-abort path we must do that cleanup here so
        // whenModelReady waiters settle and the name isn't leaked.
        if (signal?.aborted || !flock.scene || flock.scene.isDisposed) {
          try {
            container?.dispose?.();
          } catch (_) {
            console.warn('Suppressed non-critical error:', _);
          }
          if (!signal?.aborted) {
            rejectReady(new Error('scene disposed'));
            flock.modelReadyPromises.delete(meshName);
            if (
              originalBase !== sanitizedBase &&
              flock.modelReadyPromises.get(originalBase) === readyPromise
            ) {
              flock.modelReadyPromises.delete(originalBase);
            }
            flock._releaseName?.(meshName);
          }
          cleanupAbort();
          return;
        }

        if (!container.meshes.length) {
          container.dispose();
          throw new Error(`The model file ${modelName} has no meshes`);
        }

        container.addAllToScene();

        const mesh = container.meshes[0];
        const bb = flock.setupMesh(mesh, modelName, meshName, blockKey, scale, x, y, z);
        if (callback) flock.holdBody(bb);
        else flock.ensureBody(bb);
        if (rotation || size) {
          flock._applyInitialTransform(bb, { position: { x, y, z }, rotation, size });
        }
        flock._rememberConstruction(bb, { dos: [callback], thens: [then] });

        // materials & colors
        flock.ensureStandardMaterial(mesh);
        flock.applyColorsToCharacter(mesh, colors);

        // make descendants interactive
        const descendants = mesh.getChildMeshes(false);
        descendants.forEach((childMesh) => {
          if (childMesh.getTotalVertices() > 0) {
            childMesh.isPickable = true;
            childMesh.flipFaces(true);
          }
        });

        // Hide initially (readiness still announced so others can wire up)
        mesh.setEnabled(false);

        // Preload animations (non-blocking for readiness)
        const animationPromises = ['Walk', 'Jump', 'Idle'].map((name) =>
          flock.switchToAnimation(flock.scene, bb, name, false, false, false)
        );

        // After anims, run optional callback (await if it returns a promise),
        // show, then run the optional "then" section.
        flock
          ._trackReveal(
            mesh,
            Promise.all(animationPromises)
              .then(async () => {
                if (callback) {
                  try {
                    const result = callback(meshName);
                    if (result && typeof result.then === 'function') await result;
                  } catch (err) {
                    console.error('Callback error:', err);
                  }
                }
              })
              .then(() => {
                flock.releaseBody(bb);
                mesh.setEnabled(true);
                if (callback) flock._refitGroupsAbove(bb);
              })
          )
          .then(async () => {
            if (!then) return;
            try {
              const result = then(meshName);
              if (result && typeof result.then === 'function') await result;
            } catch (err) {
              console.error('Character then() error:', err);
            }
          });

        // Announce readiness as soon as mesh is configured
        flock.announceMeshReady(meshName, groupName);
        // Mirror the modelReadyPromises aliasing above: the pre-sanitization
        // name must keep resolving after the 5s TTL cleanup. setupMesh names
        // the bounding box wrapper, so look the target up by meshName.
        // Guard A: only for a genuine sanitization difference, never for a pure
        // collision-suffix duplicate (which would alias the bare model name onto
        // this instance even though another live mesh is genuinely named it).
        // Guard B: non-clobbering — do not overwrite a live alias that still
        // resolves to a different, non-disposed mesh.
        if (originalBase !== sanitizedBase) {
          const target = flock.scene?.getMeshByName(meshName);
          const existing = flock._liveNameCache.get(originalBase);
          if (!existing || existing.isDisposed?.() || existing === target) {
            flock._registerLiveName(originalBase, target);
          }
        }
        flock._markNameCreated(meshName);
        resolveReady(mesh);
        cleanupAbort();

        flock._registerInstance(modelName, meshName, mesh);

        // Allow the container to be GC'd (anims/skeletons are now in the scene)
        releaseContainer(container);
      })
      .catch((error) => {
        if (!signal?.aborted) {
          flock.reportBlockError({
            key: 'model_load_failed',
            api: 'createCharacter',
            values: { model: modelName },
            error,
          });
        }
        rejectReady(error);
        flock._releaseName(meshName);
        flock.modelReadyPromises.delete(meshName);
        if (
          originalBase !== sanitizedBase &&
          flock.modelReadyPromises.get(originalBase) === readyPromise
        )
          flock.modelReadyPromises.delete(originalBase);
        cleanupAbort();
      })
      .finally(() => {
        // Optional: drop resolved entry after a short TTL to avoid map growth
        setTimeout(() => {
          flock.modelReadyPromises.delete(meshName);
          if (
            originalBase !== sanitizedBase &&
            flock.modelReadyPromises.get(originalBase) === readyPromise
          )
            flock.modelReadyPromises.delete(originalBase);
        }, 5000);
      });

    // Return the final (possibly suffixed) id
    return meshName;
  },
  createObject({
    modelName,
    modelId,
    color = null,
    scale = 1,
    position = { x: 0, y: 0, z: 0 },
    rotation = null,
    size = null,
    callback = null,
    then = null,
    applyColor = true,
  } = {}) {
    scale = toModelScale(scale);
    const releaseContainer = (container) => {
      try {
        container.meshes = [];
        container.materials = [];
        container.textures = [];
        container.skeletons = [];
        container.animationGroups = [];
      } catch (_) {
        console.warn('Suppressed non-critical error:', _);
      }
    };

    const applyMaterialToHierarchy = (mesh, colorInput) => {
      if (!colorInput) return;

      flock.applyMaterialToHierarchy(mesh, colorInput);
    };

    const setTemplateFlags = (node, tag) => {
      hideFromInspector(node);
      const list = [node, ...node.getDescendants(false)];
      list.forEach((m) => {
        m.metadata = m.metadata || {};
        m.metadata.originalNodeName = m.metadata.originalNodeName || m.name;
        m.metadata.isTemplate = true;
        m.metadata.templateTag = tag;
        if ('isPickable' in m) m.isPickable = false;
        if (typeof m.setEnabled === 'function') m.setEnabled(false);
        if ('isVisible' in m) m.isVisible = false;
        if ('visibility' in m) m.visibility = 0;
      });
    };

    const setInstanceFlags = (node) => {
      const list = [node, ...node.getDescendants(false)];
      list.forEach((m) => {
        if (m.metadata?.isTemplate) {
          m.metadata = { ...m.metadata, isTemplate: false };
        }
        if ('isPickable' in m) m.isPickable = true;
        if (typeof m.setEnabled === 'function') m.setEnabled(true);
        if ('isVisible' in m) m.isVisible = true;
        if ('visibility' in m) m.visibility = 1;
      });
    };

    // An object can draw black on the first frames after its material is made,
    // so it stays hidden until the materials report ready; the deadline covers
    // one that never gets there.
    const revealWhenDrawable = (mesh) => {
      const parts = [mesh, ...mesh.getDescendants(false)].filter(
        (m) => m.material && m.getTotalVertices?.() > 0
      );
      if (!parts.length) {
        setInstanceFlags(mesh);
        return Promise.resolve();
      }

      const signal = flock.abortController?.signal;
      const compiled = parts.map((m) =>
        m.material.forceCompilationAsync
          ? m.material.forceCompilationAsync(m).catch(() => {})
          : Promise.resolve()
      );
      const deadline = new Promise((resolve) => setTimeout(resolve, 2000));

      return Promise.race([Promise.all(compiled), deadline]).then(() => {
        if (signal?.aborted || mesh.isDisposed()) return;
        // A hide() during this window disables the wrapper; don't undo it.
        if (mesh.parent?.isEnabled?.(false) === false) return;
        setInstanceFlags(mesh);
      });
    };

    // The "then" mutator section: runs once the constructor callback has
    // finished and the object has been revealed.
    const runThen = (mesh, mName) => {
      if (!then) return;
      if (flock.abortController?.signal?.aborted || mesh.isDisposed()) return;
      try {
        const result = then(mName);
        if (result && typeof result.then === 'function') {
          result.catch((err) => console.error('Add object then() error:', err));
        }
      } catch (err) {
        console.error('Add object then() error:', err);
      }
    };

    const copyFromCache = () => {
      const cache = flock.modelCache[modelName];
      const parts = [cache, ...cache.getChildMeshes(false)];
      if (!flock.autoInstanceModels || parts.some((m) => m.skeleton || m.morphTargetManager)) {
        return { mesh: cache.clone(cache.name), template: null };
      }
      const templates = (flock.scene._flockModelTemplates ??= new Map());
      const firstCopies = (flock.scene._flockFirstModelCopies ??= new Map());
      const key = `${modelName}|${applyColor}|${JSON.stringify(color)}`;
      let template = templates.get(key);
      if (!template || template.isDisposed()) {
        const first = firstCopies.get(key);
        if (!first || first.isDisposed()) {
          const mesh = cache.clone(cache.name);
          firstCopies.set(key, mesh);
          return { mesh, template: null };
        }
        template = cache.clone(cache.name);
        template.scaling.setAll(1);
        const nodes = [template, ...template.getDescendants(false)];
        nodes.forEach((node) => {
          if (node.metadata?.originalNodeName) node.name = node.metadata.originalNodeName;
        });
        applyMaterialToHierarchy(template, color);
        nodes.forEach((node) => {
          hideFromInspector(node);
          node.metadata = { ...node.metadata, isTemplate: true, templateTag: modelName };
          node.setEnabled(true);
          if ('isPickable' in node) node.isPickable = false;
          if ('isVisible' in node) node.isVisible = false;
          if ('visibility' in node) node.visibility = 1;
        });
        templates.set(key, template);
      }
      const mesh = flock._instantiateTemplate(template, template.name);
      [mesh, ...mesh.getDescendants(false)].forEach((node) => {
        node.metadata = { ...node.metadata, isTemplate: false };
        node.setEnabled(false);
        if ('isVisible' in node) node.isVisible = false;
      });
      return { mesh, template };
    };

    const finalizeMesh = (mesh, mName, gName, bKey, template = null) => {
      const allNodes = [mesh, ...mesh.getDescendants(false)];
      allNodes.forEach((node) => {
        if (node?.metadata?.originalNodeName) {
          node.name = node.metadata.originalNodeName;
        }
      });
      flock._cloneSkeletons(flock.modelCache[modelName], mesh);

      const root = flock.setupMesh(
        mesh,
        modelName,
        mName,
        bKey,
        scale,
        position.x,
        position.y,
        position.z,
        color
      );
      if (template) flock._linkToTemplate(template, root);
      if (callback) flock.holdBody(root);
      else flock.ensureBody(root);
      if (rotation || size) flock._applyInitialTransform(root, { position, rotation, size });
      if (!template) applyMaterialToHierarchy(mesh, color);
      mesh.computeWorldMatrix(true);
      mesh.refreshBoundingInfo(true);
      flock.announceMeshReady(mName, gName);
      flock._markNameCreated(mName);
      flock._rememberConstruction(root, { dos: [callback], thens: [then] });

      if (!callback) {
        flock._trackReveal(mesh, revealWhenDrawable(mesh)).then(() => runThen(mesh, mName));
        return;
      }

      // Run the DO-part blocks while the mesh is still hidden, then reveal, so
      // the object appears in its constructed state. Otherwise async model
      // decoding lets the mesh show before the callback runs and an initial
      // rotation (or similar) is visible as a snap.
      const runConstructor = new Promise((resolve) => {
        requestAnimationFrame(() => {
          try {
            const result = callback(mName);
            if (result && typeof result.then === 'function') {
              result.then(resolve, (err) => {
                console.error('Add object callback error:', err);
                resolve();
              });
            } else {
              resolve();
            }
          } catch (err) {
            console.error('Add object callback error:', err);
            resolve();
          }
        });
      });

      flock
        ._trackReveal(
          mesh,
          runConstructor.then(() => {
            if (flock.abortController?.signal?.aborted || mesh.isDisposed()) return;
            flock.releaseBody(root);
            flock._refitGroupsAbove(root);
            return revealWhenDrawable(mesh);
          })
        )
        .then(() => runThen(mesh, mName));
    };

    try {
      if (!flock.scene || flock.scene.isDisposed) {
        console.warn('createObject: no active scene');
        return 'error_no_scene';
      }
      if (flock.maxMeshesReached()) return 'error_' + flock.scene.getUniqueId();

      let [desiredBase, bKey] = flock._splitBlockKey(modelId);
      modelName = modelName.replace(/[^a-zA-Z0-9._-]/g, '');
      desiredBase = desiredBase.replace(/[^a-zA-Z0-9._-]/g, '');
      if (!isAssetName(modelName)) {
        console.warn('createObject: invalid modelName');
        return 'error_' + flock.scene.getUniqueId();
      }

      const meshName = flock._reserveName(desiredBase);
      const groupName = desiredBase;

      if (applyColor && !color) {
        color = flock.objectColours?.[modelName] || ['#FFFFFF', '#FFFFFF'];
      }

      let resolveReady, rejectReady;
      const readyPromise = new Promise((res, rej) => {
        resolveReady = res;
        rejectReady = rej;
      });
      readyPromise.catch(() => {});
      flock.modelReadyPromises.set(meshName, readyPromise);
      const failLoad = (error) => {
        rejectReady(error);
        if (flock.modelReadyPromises.get(meshName) === readyPromise) {
          flock.modelReadyPromises.delete(meshName);
        }
        flock._releaseName?.(meshName);
        if (flock.abortController?.signal?.aborted || !flock.scene || flock.scene.isDisposed) return;
        flock.reportBlockError({
          key: 'model_load_failed',
          api: 'createObject',
          values: { model: modelName },
          error,
        });
      };

      if (flock.modelCache[modelName]) {
        flock._recycleOldestByKey(modelName);
        const { mesh, template } = copyFromCache();
        flock._registerInstance(modelName, meshName, mesh);
        finalizeMesh(mesh, meshName, groupName, bKey, template);
        resolveReady(mesh);
        return meshName;
      }

      if (flock.modelsBeingLoaded[modelName]) {
        flock.modelsBeingLoaded[modelName].then(() => {
          if (!flock.scene || flock.scene.isDisposed) return;
          flock._recycleOldestByKey(modelName);
          const { mesh, template } = copyFromCache();
          flock._registerInstance(modelName, meshName, mesh);
          finalizeMesh(mesh, meshName, groupName, bKey, template);
          resolveReady(mesh);
        }, failLoad);
        return meshName;
      }

      const loadPromise = flock.BABYLON.SceneLoader.LoadAssetContainerAsync(
        flock.modelPath,
        modelName,
        flock.scene
      ).then((container) => {
        if (!container.meshes.length) {
          container.dispose();
          throw new Error(`The model file ${modelName} has no meshes`);
        }
        return container;
      });
      flock.modelsBeingLoaded[modelName] = loadPromise;

      loadPromise.then((container) => {
        // Scene disposed while the container was loading: drop it.
        if (!flock.scene || flock.scene.isDisposed) {
          try {
            container?.dispose?.();
          } catch (_) {
            console.warn('Suppressed non-critical error:', _);
          }
          delete flock.modelsBeingLoaded[modelName];
          return;
        }

        container.addAllToScene();
        container.animationGroups.forEach((ag) => ag.stop());
        container.meshes.forEach((m) => {
          m.metadata = m.metadata || {};
          m.metadata.isTemplate = true;
          m.metadata.templateTag = modelName;

          // Only clear materials if we are intending to apply our own color system
          if (applyColor) {
            if (m.material) {
              m.material.dispose(true, true);
              m.material = null;
            }
          }

          m.isPickable = false;
        });

        const root = container.meshes[0];

        // Only force standard material if we are applying custom colors
        if (applyColor) {
          flock.ensureStandardMaterial(root);
        }

        setTemplateFlags(root, modelName);
        flock.modelCache[modelName] = root;

        const { mesh, template } = copyFromCache();
        flock._registerInstance(modelName, meshName, mesh);

        finalizeMesh(mesh, meshName, groupName, bKey, template);
        resolveReady(mesh);
        releaseContainer(container);
        delete flock.modelsBeingLoaded[modelName];
      }, (error) => {
        delete flock.modelsBeingLoaded[modelName];
        failLoad(error);
      });

      return meshName;
    } catch (error) {
      console.warn('createObject failed; returning error id:', error);
      return 'error_' + flock.scene.getUniqueId();
    }
  },
  createModel({
    modelName,
    modelId,
    colors = null,
    scale = 1,
    position = { x: 0, y: 0, z: 0 },
    rotation = null,
    size = null,
    callback = null,
    then = null,
  }) {
    return flock.createObject({
      modelName,
      modelId,
      color: colors,
      scale,
      position,
      rotation,
      size,
      callback,
      then,
      applyColor: false,
    });
  },
  releaseContainer(container, { disposeAnims = false } = {}) {
    try {
      if (disposeAnims) {
        container.animationGroups?.forEach((ag) => ag.dispose?.());
      }
      // Drop references so the container itself can be GC’d
      container.meshes = [];
      container.materials = [];
      container.textures = [];
      container.skeletons = [];
      container.animationGroups = [];
    } catch (error) {
      console.warn('releaseContainer cleanup failed:', error);
    }
  },
};

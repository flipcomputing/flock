import { AutoReleaseWorkerPool, DracoDecoder, Tools } from '@babylonjs/core';
import { _GetDefaultNumWorkers } from '@babylonjs/core/Meshes/Compression/dracoCodec.js';
import {
  DecodeMesh,
  DecoderWorkerFunction,
  initializeWebWorker,
} from '@babylonjs/core/Meshes/Compression/dracoCompressionWorker.js';

const TRUSTED_TYPES_PRELUDE =
  "if (self.trustedTypes) self.trustedTypes.createPolicy('default', { createScriptURL: (url) => (new URL(url).origin === self.location.origin ? url : null) });\n";

export function trustedDracoDecoderConfiguration(urls) {
  const numWorkers = _GetDefaultNumWorkers();
  if (!numWorkers) return urls;
  const scriptUrl = Tools.GetBabylonScriptURL(urls.wasmUrl, true);
  const binaryUrl = Tools.GetBabylonScriptURL(urls.wasmBinaryUrl, true);
  const workerSource = `${TRUSTED_TYPES_PRELUDE}${DecodeMesh}(${DecoderWorkerFunction})()`;
  const workerUrl = URL.createObjectURL(
    new Blob([workerSource], { type: 'application/javascript' })
  );
  let workerPool;
  return {
    ...urls,
    get workerPool() {
      workerPool ??= Tools.LoadFileAsync(binaryUrl).then(
        (wasmBinary) =>
          new AutoReleaseWorkerPool(numWorkers, () =>
            initializeWebWorker(new Worker(workerUrl), wasmBinary, scriptUrl)
          ),
        (error) => {
          workerPool = undefined;
          DracoDecoder.ResetDefault(true);
          throw error;
        }
      );
      return workerPool;
    },
  };
}

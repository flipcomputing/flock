import { compileWorkspace } from './compiler.js';
import { registerCoreExecutors } from './coreBlocks.js';
import { registerFlockExecutors } from './flockBlocks.js';
import { registerLanguageExecutors } from './languageBlocks.js';
import { registerApiExecutors } from './apiBlocks.js';
import { handleError, isBenignAbort, isReported, markReported } from '../../ui/notifications.js';

const executors = new Map();
registerCoreExecutors(executors);
registerFlockExecutors(executors);
registerLanguageExecutors(executors);
registerApiExecutors(executors);

let flock;

export function setFlockReference(ref) {
  flock = ref;
}

export function compileBlocks(workspace) {
  const rt = {
    api: null,
    signal: null,
    programFrame: null,
    loopYield: null,
    loopPacer: null,
    reportHost: (error) => {
      if (!isBenignAbort(error)) Promise.reject(error);
    },
    reportProject: (error) =>
      flock.reportBlockError({ key: 'unhandled_rejection', api: 'user-code', error }),
  };
  return { ...compileWorkspace(workspace, executors, rt), rt };
}

export const flockEngine = {
  _readVariable(id) {
    return this.useBlockEngine ? this._runningProgram?.readGlobal?.(id) : undefined;
  },
  claimRun() {
    this.__runToken = (this.__runToken || 0) + 1;
    return this.__runToken;
  },
  cancelRun() {
    this.claimRun();
    this.abortController?.abort?.();
  },
  async runBlocks(program, options = {}) {
    const { focusCanvas = true, startCamera = null } = options;
    const { rt } = program;
    let setupSource = 'run-setup';
    let timeoutId;
    const runToken = this.claimRun();

    try {
      await flock.disposeOldScene();
      await this.initializeNewScene?.();
      if (runToken !== this.__runToken) return;
      if (startCamera && this.defaultCamera) {
        this.defaultCamera.position.copyFrom(startCamera.position);
        this.defaultCamera.setTarget(startCamera.target);
      }
      if (this.memoryDebug) this.startMemoryMonitoring?.();

      this.abortController?.abort?.();
      this.abortController = new AbortController();
      const signal = this.abortController.signal;
      const guard =
        (fn) =>
        (...args) => {
          if (signal.aborted || runToken !== this.__runToken) return;
          return fn(...args);
        };

      rt.signal = signal;
      rt.api = this.createWhitelist({ guard });
      this._runningProgram = program;
      rt.loopYield = flock.makeLoopYield(guard, signal);
      rt.loopPacer = () => {
        const pace = flock.makeLoopPacer(signal);
        return (callback) => pace(guard(callback));
      };

      setupSource = null;
      await Promise.race([
        program.run(),
        new Promise((resolve) => signal.addEventListener('abort', resolve, { once: true })),
        new Promise((_, reject) => {
          timeoutId = window.setTimeout(() => {
            setupSource = 'run-setup';
            reject(new Error('User code timed out'));
          }, this.userCodeTimeoutMs);
        }),
      ]);
      window.clearTimeout(timeoutId);
      if (signal.aborted) return;

      if (focusCanvas === true) document.getElementById('renderCanvas')?.focus();

      try {
        await this._showXRButtonOnHeadset?.();
      } catch (xrError) {
        console.error('XR button setup failed:', xrError);
      }
    } catch (error) {
      window.clearTimeout(timeoutId);
      if (setupSource && !isReported(error) && !isBenignAbort(error)) {
        handleError(error, { source: setupSource, fatal: true });
        markReported(error);
      }
      console.error('Block engine error:', this.sanitizeError?.(error) ?? error);
      try {
        this.abortController?.abort?.();
        this.stopAllSounds?.();
        this.engine?.stopRenderLoop?.();
        this.removeEventListeners?.();
      } catch (cleanupError) {
        console.error('Error during cleanup:', cleanupError);
      }
      throw error;
    }
  },
};

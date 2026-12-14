#!/usr/bin/env node

import { chromium } from 'playwright';
import { spawn, execFileSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

/**
 * CLI Test Runner for Flock XR API Tests
 * Runs mocha tests in tests.html using Playwright headless browser
 */

// Available test suites (from tests/tests.html)
const AVAILABLE_SUITES = [
  {
    id: '@notslow',
    name: '🚀 Run Most Tests (97 tests, ~1s)',
    pattern: '/^(?!.*@slow).*$/',
  },
  { id: '@onlyslow', name: '🐌 Run Slow Tests Only', pattern: '@slow' },
  { id: '@new', name: '🆕 Run Tests tagged @new', pattern: '@new' },
  {
    id: 'babylon',
    name: 'Basic Babylon Tests (3 tests)',
    pattern: 'Flock API Tests',
  },
  { id: 'sound', name: 'Sound Tests (1 test)', pattern: '@sound' },
  {
    id: 'sound-integration',
    name: 'Sound Integration Tests',
    pattern: '@sound-integration',
  },
  {
    id: 'sound-verification',
    name: 'Sound Verification Tests',
    pattern: '@sound-verification',
  },
  { id: 'physics', name: 'Physics Tests (6 tests)', pattern: '@physics' },
  { id: 'navigation', name: 'Navigation Tests (move to object)', pattern: '@navigation' },
  { id: 'sound2', name: 'Sound2 Tests (BPM and speech)', pattern: '@sound2' },
  { id: 'camera', name: 'Camera API Tests', pattern: '@camera' },
  { id: 'control', name: 'Control API Tests', pattern: '@control' },
  { id: 'ifclause', name: 'If Clause Tests', pattern: '@ifclause' },
  { id: 'xr', name: 'XR API Tests', pattern: '@xr' },
  {
    id: 'materials',
    name: 'Materials Tests (22 tests)',
    pattern: '@materials',
  },
  { id: 'effects', name: 'Effects Tests (3 tests)', pattern: 'Effects API' },
  {
    id: 'property',
    name: 'Sensing getProperty Tests',
    pattern: '@property',
  },
  { id: 'scale', name: 'Scale Tests (45 tests)', pattern: '@scale' },
  { id: 'rotation', name: 'Rotation Tests', pattern: '@rotation' },
  {
    id: 'translation',
    name: 'Translation/Movement Tests',
    pattern: '@translation',
  },
  {
    id: 'translate',
    name: 'Translation/Movement Tests (alias)',
    pattern: '@translation',
  },
  {
    id: 'animate',
    name: 'Animation API Tests',
    pattern: 'Animation API Tests',
  },
  {
    id: 'glide',
    name: 'Glide Animation Tests',
    pattern: 'glideTo function tests',
  },
  {
    id: 'ui',
    name: 'UI Text/Button Tests',
    pattern: 'UIText, UIButton, UIInput, and UISlider function tests',
  },
  {
    id: 'printtext',
    name: 'printText Tests',
    pattern: 'printText function tests',
  },
  {
    id: 'buttoncontrols',
    name: 'Button Controls Tests',
    pattern: 'buttonControls function tests',
  },
  {
    id: 'stress',
    name: 'Stress Tests (Boxes)',
    pattern: 'Stress test for many boxes',
  },
  {
    id: 'objects',
    name: 'Object Creation Tests',
    pattern: 'createObject tests',
  },
  {
    id: 'concurrency',
    name: 'Concurrency Tests',
    pattern: 'Concurrency and Stress Tests',
  },
  { id: 'blocks', name: 'Block Tests', pattern: 'blocks.js tests' },
  { id: 'variablenames', name: 'Variable Naming Tests', pattern: '@variablenames' },
  {
    id: 'xr-export',
    name: 'XR Export Tests',
    pattern: 'XR exportMesh GLB tests',
  },
  {
    id: 'meshhierarchy',
    name: 'Mesh Hierarchy Tests',
    pattern: '@meshhierarchy',
  },
  {
    id: 'characterAnimations',
    name: 'Character Animation API',
    pattern: 'Character Animation API',
  },
  {
    id: 'math',
    name: 'Math API Tests',
    pattern: '@math',
  },
  {
    id: 'tables',
    name: 'Table Tests',
    pattern: '@tables',
  },
  {
    id: 'emoji',
    name: 'Emoji Tests',
    pattern: '@emoji',
  },
  {
    id: 'boards',
    name: 'Board Tests',
    pattern: '@boards',
  },
  {
    id: 'monitors',
    name: 'Variable Monitor Tests',
    pattern: '@monitors',
  },
  {
    id: 'charts',
    name: 'Pie Chart Tests',
    pattern: '@charts',
  },
  {
    id: 'piegeometry',
    name: 'Pie Geometry Tests',
    pattern: '@piegeometry',
  },
  {
    id: 'pictogramgeometry',
    name: 'Pictogram Geometry Tests',
    pattern: '@pictogramgeometry',
  },
  {
    id: 'terrain',
    name: 'Terrain From Table Tests',
    pattern: '@terrain',
  },
  {
    id: 'sandbox',
    name: 'Sandbox Boundary Tests',
    pattern: '@sandbox',
  },
  {
    id: 'memory',
    name: 'Memory Between Runs Tests',
    pattern: '@memory',
  },
  {
    id: 'shapes',
    name: 'Shapes API Tests',
    pattern: '@shapes',
  },
  {
    id: 'sensing',
    name: 'Sensing API Tests',
    pattern: '@sensing',
  },
  {
    id: 'nameregistry',
    name: 'Name Registry Tests',
    pattern: '@nameregistry',
  },
  {
    id: 'nameregistrybench',
    name: 'Name Registry Benchmark',
    pattern: '@nameregistrybench',
  },
  {
    id: 'gizmos',
    name: 'Gizmo Tests',
    pattern: '@gizmos',
  },
  {
    id: 'listreorder',
    name: 'List Reorder Tests',
    pattern: '@listReorder',
  },
  {
    id: 'freeformgeometry',
    name: 'Freeform Geometry Tests',
    pattern: '@freeformgeometry',
  },
  {
    id: 'linegeometry',
    name: 'Line Geometry Tests',
    pattern: '@linegeometry',
  },
  {
    id: 'lines',
    name: 'Lines API Tests',
    pattern: '@lines',
  },
  {
    id: 'lineblock',
    name: 'Line Block Tests',
    pattern: '@lineblock',
  },
  {
    id: 'freeformblock',
    name: 'Freeform Block Tests',
    pattern: '@freeformblock',
  },
  {
    id: 'procedureparams',
    name: 'Function Parameter Tests',
    pattern: '@procedureParams',
  },
  {
    id: 'prefabs',
    name: 'Prefab Tests',
    pattern: '@prefabs',
  },
  {
    id: 'combine',
    name: 'Combine Tests',
    pattern: '@combine',
  },
  {
    id: 'microbit',
    name: 'micro:bit Tests',
    pattern: '@microbit',
  },
];

const args = process.argv.slice(2);
const showHelp = args.includes('--help') || args.includes('-h');
const watch = args.includes('--watch');
const verbose = args.includes('--verbose') || args.includes('-v');
const logTests = args.includes('--log-tests');
const logApi = args.includes('--log-api');
const logAll = args.includes('--log-all');
const requestedSuite = args.find((arg) => !arg.startsWith('--')) || 'all';
const suiteAliases = {
  translate: 'translation',
};

// Resolve a requested suite ID against the live dropdown contents from
// tests.html. Some dropdown entries are "@"-prefixed (e.g. "@new",
// "@notslow"); most use a bare name and keep "@" only for the mocha grep
// pattern. Accept either form so a user passing "@sensing" finds the
// "sensing" entry rather than timing out for 30s on a missing dropdown
// option. Returns the resolved ID if found, or null if neither the input
// (after alias) nor its bare-form fallback matches a dropdown option.
function resolveSuite(id, dropdownIds) {
  const aliased = suiteAliases[id] || id;
  if (dropdownIds.includes(aliased)) return aliased;
  if (aliased.startsWith('@')) {
    const bare = aliased.slice(1);
    if (dropdownIds.includes(bare)) return bare;
  } else {
    const withAt = '@' + aliased;
    if (dropdownIds.includes(withAt)) return withAt;
  }

  return null;
}
// Resolution against the dropdown happens after the page loads — see runTests.
const suite = requestedSuite;

// Enable both logs if --log-all is specified
if (logAll) {
  console.log('📊 Logging enabled: Tests + API calls\n');
}

if (showHelp) {
  console.log('\n╔════════════════════════════════════════════════════════════════╗');
  console.log('║             Flock XR API Test Runner - Help                   ║');
  console.log('╚════════════════════════════════════════════════════════════════╝\n');

  console.log('Usage: npm run test:api [suite] [options]\n');

  console.log('Available Test Suites:');
  console.log('─────────────────────────────────────────────────────────────────\n');

  AVAILABLE_SUITES.forEach((s) => {
    const paddedId = s.id.padEnd(15);
    console.log(`  ${paddedId} ${s.name}`);
  });

  console.log('\nOptions:');
  console.log('  --help, -h       Show this help message');
  console.log('  --verbose, -v    Show detailed output');
  console.log('  --log-tests      Log which tests are executed (saves to logs/tests.log)');
  console.log(
    '  --log-api        Log API method calls with counters (saves to logs/api-calls.log)'
  );
  console.log('  --log-all        Enable both test and API logging');
  console.log('  --watch          Watch mode (not yet implemented)');

  console.log('\nExamples:');
  console.log('  npm run test:api                         # Run all tests');
  console.log('  npm run test:api babylon                 # Run Basic Babylon Tests');
  console.log('  npm run test:api sound                   # Run Sound Tests');
  console.log('  npm run test:api @onlyslow -- --log-all  # Run slow tests with logging');
  console.log('  npm run test:api materials -- --log-api  # Log API calls only');
  console.log('  npm run test:api -- --help               # Show this help');

  console.log('\nLogging:');
  console.log('  Test logs:      logs/test-execution.log  (which tests ran)');
  console.log('  API call logs:  logs/api-calls.log       (which API methods called)');
  console.log('  View logs:      cat logs/test-execution.log\n');

  process.exit(0);
}

console.log('\n╔════════════════════════════════════════════════════════════════╗');
console.log('║             Flock XR API Test Runner                          ║');
console.log('╚════════════════════════════════════════════════════════════════╝\n');

if (watch) {
  console.log('⚠️  Watch mode not yet implemented\n');
}

let server;
let browser;
let serverReady = false;

/**
 * Check if server is responsive by making an HTTP request
 */
async function checkServerHealth(url, maxAttempts = 30) {
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      if (verbose) {
        console.log(`   Attempt ${attempt}/${maxAttempts}: Checking ${url}`);
      }

      // Use AbortController for timeout since Node's fetch doesn't have a timeout option
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 2000);

      const response = await fetch(url, { signal: controller.signal });
      clearTimeout(timeoutId);

      if (response.ok || response.status === 304) {
        return true;
      }
    } catch (error) {
      // Server not ready yet, continue trying
      if (verbose && attempt % 5 === 0) {
        console.log(`   Still waiting... (${error.message})`);
      }
    }

    // Wait 1 second between attempts
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }

  return false;
}

/**
 * Start the Vite development server
 */
async function startServer() {
  const alreadyRunning = await checkServerHealth('http://127.0.0.1:5173', 3);
  if (alreadyRunning) {
    console.log('✅ Reusing existing development server\n');
    serverReady = true;
    return;
  }

  return new Promise((resolve, reject) => {
    console.log('🚀 Starting development server...');

    const isCI = process.env.CI === 'true' || process.env.GITHUB_ACTIONS === 'true';
    if (isCI) {
      console.log('   📋 CI environment detected');
    }

    // Capture all output for diagnostics
    const outputBuffer = [];
    const errorBuffer = [];

    // On Windows, `npm` is a .cmd launcher: spawning "npm" directly (no
    // shell) throws ENOENT, and spawning "npm.cmd" directly (no shell)
    // throws EINVAL — recent Node versions require shell:true to launch
    // .cmd/.bat files at all. That's Windows-only; on POSIX, `npm` resolves
    // and execs directly from PATH, so keep the original argv-array spawn
    // there rather than routing everything through `sh -c` unconditionally.
    // Using a single command string with shell:true (rather than shell:true
    // with an args array) avoids the Node DEP0190 deprecation.
    // `detached: true` puts npm and its child vite/esbuild processes in their
    // own process group so cleanup() can kill the whole group. Without this,
    // server.kill() only signals npm, leaving an orphaned vite holding port
    // 5173 that the next run wrongly "reuses".
    const spawnOptions = {
      cwd: path.resolve(__dirname, '..'),
      stdio: 'pipe',
      detached: true,
      env: { ...process.env },
    };
    server =
      process.platform === 'win32'
        ? spawn('npm run dev', { ...spawnOptions, shell: true })
        : spawn('npm', ['run', 'dev'], spawnOptions);

    server.stdout.on('data', (data) => {
      const output = data.toString();
      outputBuffer.push(output);

      if (verbose) {
        console.log('   [stdout]', output.trim());
      }

      // Look for Vite server ready message
      if (output.includes('Local:') && !serverReady) {
        serverReady = true;
        console.log('   ✓ Vite ready message detected');
        verifyServerWithHealthCheck();
      }
    });

    server.stderr.on('data', (data) => {
      // Vite outputs to stderr for some messages
      const output = data.toString();
      errorBuffer.push(output);

      if (verbose) {
        console.log('   [stderr]', output.trim());
      }

      if (output.includes('Local:') && !serverReady) {
        serverReady = true;
        console.log('   ✓ Vite ready message detected');
        verifyServerWithHealthCheck();
      }
    });

    server.on('error', (error) => {
      reject(new Error(`Failed to start server: ${error.message}`));
    });

    server.on('exit', (code, signal) => {
      if (!serverReady) {
        console.error('❌ Server exited prematurely');
        console.error(`   Exit code: ${code}, Signal: ${signal}`);
        console.error('\n   Last stdout output:');
        outputBuffer.slice(-5).forEach((line) => console.error('   ', line.trim()));
        console.error('\n   Last stderr output:');
        errorBuffer.slice(-5).forEach((line) => console.error('   ', line.trim()));
        reject(new Error(`Server exited with code ${code}`));
      }
    });

    // Health check function that verifies server is actually responding
    async function verifyServerWithHealthCheck() {
      console.log('   🔍 Verifying server is responsive...');

      const isHealthy = await checkServerHealth('http://127.0.0.1:5173', 10);

      if (isHealthy) {
        console.log('✅ Development server started and responding\n');
        resolve();
      } else {
        reject(new Error('Server appeared to start but is not responding to HTTP requests'));
      }
    }

    // In CI environments or if verbose, also try health check after a delay
    // even if we haven't seen the "Local:" message
    const fallbackHealthCheckDelay = isCI ? 5000 : 10000;

    setTimeout(async () => {
      if (!serverReady) {
        console.log('   ⚠️  No "Local:" message detected yet, trying health check...');
        console.log('   📊 Output received so far:');
        console.log('      stdout lines:', outputBuffer.length);
        console.log('      stderr lines:', errorBuffer.length);

        if (outputBuffer.length > 0) {
          console.log('   Last stdout:', outputBuffer[outputBuffer.length - 1].trim());
        }
        if (errorBuffer.length > 0) {
          console.log('   Last stderr:', errorBuffer[errorBuffer.length - 1].trim());
        }

        const isHealthy = await checkServerHealth('http://127.0.0.1:5173', 20);

        if (isHealthy) {
          serverReady = true;
          console.log('✅ Development server started and responding (detected via health check)\n');
          resolve();
        }
      }
    }, fallbackHealthCheckDelay);

    // Final timeout after 30 seconds
    setTimeout(() => {
      if (!serverReady) {
        console.error('❌ Server failed to start within 30 seconds');
        console.error('\n📊 Diagnostic Information:');
        console.error(`   Environment: ${isCI ? 'CI' : 'Local'}`);
        console.error(`   stdout lines captured: ${outputBuffer.length}`);
        console.error(`   stderr lines captured: ${errorBuffer.length}`);

        if (outputBuffer.length > 0) {
          console.error('\n   Recent stdout:');
          outputBuffer.slice(-10).forEach((line) => console.error('   ', line.trim()));
        } else {
          console.error('\n   ⚠️  No stdout captured (buffering issue?)');
        }

        if (errorBuffer.length > 0) {
          console.error('\n   Recent stderr:');
          errorBuffer.slice(-10).forEach((line) => console.error('   ', line.trim()));
        } else {
          console.error('\n   ⚠️  No stderr captured');
        }

        reject(new Error('Server failed to start within 30 seconds - see diagnostic output above'));
      }
    }, 30000);
  });
}

/**
 * Run tests in headless browser
 */
async function loadTestPage() {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 720 },
  });

  const page = await context.newPage();
  page.on('console', (msg) => {
    console.log(`[browser:${msg.type()}] ${msg.text()}`);
  });

  page.on('pageerror', (err) => {
    console.log('[browser:pageerror]', err);
  });

  // Inject script to expose flock globally when it's created
  if (logApi || logAll) {
    await page.addInitScript(() => {
      // Override the module import to expose flock globally
      // Hook into module loading to capture flock when it's imported
      const observer = new MutationObserver(() => {
        const iframe = document.getElementById('flock-iframe');
        if (iframe && iframe.contentWindow && iframe.contentWindow.flock) {
          window.__testFlock = iframe.contentWindow.flock;
          observer.disconnect();
        }
      });

      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
      });
    });
  }

  // Collect console messages
  const consoleMessages = [];
  page.on('console', (msg) => {
    consoleMessages.push({
      type: msg.type(),
      text: msg.text(),
    });
  });

  // Navigate to test page
  console.log('📄 Loading test page...');
  await page.goto('http://127.0.0.1:5173/tests/tests.html', {
    waitUntil: 'networkidle',
    timeout: 60000,
  });

  // Wait for test infrastructure to be ready
  console.log('⏳ Waiting for test page to load...');
  try {
    // First wait for mocha to be available
    await page.waitForFunction(
      () => {
        return (
          typeof window.mocha !== 'undefined' && document.getElementById('testSelect') !== null
        );
      },
      { timeout: 30000 }
    );

    console.log('✅ Test page loaded');

    // Then wait for flock to initialize
    console.log('⏳ Waiting for Flock to initialize...');

    // First wait for flock object to exist
    await page.waitForFunction(
      () => {
        return typeof window.flock !== 'undefined';
      },
      { timeout: 30000 }
    );

    console.log('   ✓ Flock object available');

    // Wait for flock initialization to complete
    // The test page puts flock in an iframe, so we need to check if initialization finished
    // by waiting for test definitions to be loaded (which happens after flock init)
    console.log('   ✓ Waiting for test suite definitions...');

    await page.waitForFunction(
      () => {
        // Check if test suites have been loaded (they load after flock initializes)
        // Set by tests.html once every suite is imported and the selection
        // listener is attached; options appear earlier, while imports run.
        return window.testSuitesReady === true;
      },
      { timeout: 90000 }
    );

    console.log('✅ Flock initialized and tests loaded\n');
  } catch (error) {
    console.error('❌ Failed to load test page');
    console.error('\nRecent console messages:');
    consoleMessages.slice(-15).forEach((msg) => {
      const prefix = msg.type === 'error' ? '❌' : msg.type === 'warning' ? '⚠️ ' : '  ';
      console.log(`  ${prefix} [${msg.type}] ${msg.text}`);
    });
    throw error;
  }

  return { page, context };
}

/**
 * Resolve, select, run, and collect results for one suite on a loaded page.
 * When restrictTitles is given, the run is narrowed to exactly those test
 * fullTitles so tests shared across suites (tag overlap) run only once.
 */
async function runSuiteOnPage(page, suiteId, restrictTitles = null) {
  // Resolve the requested suite against the dropdown's actual options. The
  // dropdown in tests.html fills incrementally (loadAllTests awaits each
  // suite's import()), so a one-shot read may miss entries near the end of
  // the list. Poll up to 30s — matching Playwright's default selectOption
  // timeout — but on miss we throw an immediate, descriptive error instead
  // of Playwright's misleading "did not find some options" message. Lets
  // users pass either "@sensing" or "sensing" interchangeably.
  const readDropdownIds = () =>
    page.evaluate(() => {
      const sel = document.getElementById('testSelect');
      return sel
        ? Array.from(sel.options)
            .map((o) => o.value)
            .filter((v) => v)
        : [];
    });
  let dropdownIds = await readDropdownIds();
  let resolvedSuiteId = resolveSuite(suiteId, dropdownIds);
  const resolveDeadline = Date.now() + 30000;
  while (!resolvedSuiteId && Date.now() < resolveDeadline) {
    await page.waitForTimeout(200);
    dropdownIds = await readDropdownIds();
    resolvedSuiteId = resolveSuite(suiteId, dropdownIds);
  }
  if (!resolvedSuiteId) {
    throw new Error(
      `Suite "${suiteId}" is not in the test page dropdown after waiting 30s. ` +
        `Available IDs: ${dropdownIds.join(', ')}. ` +
        `Tip: pass the bare suite ID (e.g. "sensing") rather than its mocha tag ("@sensing").`
    );
  }

  // Find suite info for diagnostics
  const suiteInfo = AVAILABLE_SUITES.find((s) => s.id === resolvedSuiteId);
  const patternInfo = suiteInfo ? suiteInfo.pattern : 'unknown';

  // Select test suite
  if (resolvedSuiteId !== suiteId) {
    console.log(`🧪 Running test suite: ${suiteId} → ${resolvedSuiteId}`);
  } else {
    console.log(`🧪 Running test suite: ${resolvedSuiteId}`);
  }
  if (verbose) {
    console.log(`   Suite: ${suiteInfo?.name || 'Unknown'}`);
    console.log(`   Pattern: ${patternInfo || 'none (all tests)'}`);
  }
  console.log();

  await page.selectOption('#testSelect', resolvedSuiteId);

  // Wait for the selection to register and grep filter to be applied
  await page.waitForTimeout(1000);

  // Narrow to owned titles (overlap dedupe) by replacing the suite's grep with
  // an anchored alternation of exact fullTitles.
  if (restrictTitles) {
    await page.evaluate((titles) => {
      const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(titles.map((t) => '^' + esc(t) + '$').join('|'));
      window.mocha.grep(re);
    }, restrictTitles);
  }

  // Wait for mocha to update its test count after grep is applied
  let matchedTests = 0;
  let attempts = 0;
  const maxAttempts = 10;

  while (attempts < maxAttempts) {
    const testCount = await page.evaluate(() => {
      // Mocha suite.total() includes all tests, we need filtered count
      if (window.mocha && window.mocha.options.grep) {
        const grep = window.mocha.options.grep;
        let count = 0;

        function countMatchingTests(suite) {
          suite.tests.forEach((test) => {
            const title = test.fullTitle();
            if (grep.test(title)) {
              count++;
            }
          });
          suite.suites.forEach((s) => countMatchingTests(s));
        }

        if (window.mocha.suite) {
          countMatchingTests(window.mocha.suite);
        }
        return count;
      }
      return window.mocha?.suite?.total() || 0;
    });

    if (testCount > 0) {
      matchedTests = testCount;
      break;
    }

    await page.waitForTimeout(200);
    attempts++;
  }

  if (verbose || matchedTests === 0) {
    const preRunState = await page.evaluate(() => {
      return {
        mochaExists: typeof window.mocha !== 'undefined',
        grepValue: window.mocha?.options?.grep?.toString(),
        totalRegistered: window.mocha?.suite?.total(),
      };
    });
    console.log('   Pre-run mocha state:', JSON.stringify(preRunState, null, 2));
    console.log(`   Matching tests found: ${matchedTests}`);

    if (matchedTests === 0) {
      console.warn('   ⚠️  Warning: No tests match the pattern. They may not be registered yet.');
    }
  }

  // Set up logging if requested
  if (logTests || logAll) {
    await page.evaluate(() => {
      window.testExecutionLog = [];
      window.testExecutionLog.push('=== Test Execution Log ===');
      window.testExecutionLog.push(`Suite: ${document.getElementById('testSelect').value}`);
      window.testExecutionLog.push(`Started: ${new Date().toISOString()}`);
      window.testExecutionLog.push('');
    });
  }

  if (logApi || logAll) {
    const diagnostics = await page.evaluate(() => {
      window.apiCallLog = [];
      window.apiCallCounts = {};
      window.apiCallLog.push('=== API Call Log ===');
      window.apiCallLog.push(`Suite: ${document.getElementById('testSelect').value}`);
      window.apiCallLog.push(`Started: ${new Date().toISOString()}`);
      window.apiCallLog.push('');

      // Access flock from the window (exposed by tests.html)
      const flock = window.__flockForLogging;

      if (!flock) {
        return {
          error: 'Flock not found - window.__flockForLogging is not set',
          flockExists: false,
        };
      }

      // Diagnostic info
      const diag = {
        flockExists: true,
        methodCount: 0,
        wrappedMethods: [],
      };

      // Store original methods in the main window (so they survive test runs)
      if (!window._originalFlockMethods) {
        window._originalFlockMethods = {};
      }

      // Iterate over all own properties and prototype methods
      const allProps = [
        ...Object.keys(flock), // Own properties
        ...Object.getOwnPropertyNames(Object.getPrototypeOf(flock) || {}), // Prototype
      ];

      for (const prop of allProps) {
        try {
          if (typeof flock[prop] === 'function' && prop !== 'constructor') {
            diag.methodCount++;
            if (diag.wrappedMethods.length < 10) {
              diag.wrappedMethods.push(prop);
            }

            // Store original method
            if (!window._originalFlockMethods[prop]) {
              window._originalFlockMethods[prop] = flock[prop].bind(flock);
            }

            // Wrap the method in place
            flock[prop] = (function (methodName, originalMethod) {
              return function (...args) {
                // Increment counter
                if (!window.apiCallCounts[methodName]) {
                  window.apiCallCounts[methodName] = 0;
                }
                window.apiCallCounts[methodName]++;

                // Log the call
                const count = window.apiCallCounts[methodName];
                const timestamp = new Date().toISOString().split('T')[1].slice(0, -1);
                try {
                  const argsStr = args.length > 0 ? JSON.stringify(args).slice(0, 100) : '()';
                  window.apiCallLog.push(`[${timestamp}] ${methodName} (#${count}) ${argsStr}`);
                } catch (error) {
                  console.warn('Failed to serialize API call arguments for logging:', error);
                  window.apiCallLog.push(`[${timestamp}] ${methodName} (#${count})`);
                }

                // Call the original function
                return originalMethod.apply(this, args);
              };
            })(prop, window._originalFlockMethods[prop]);
          }
        } catch (error) {
          console.warn('Skipping inaccessible flock property during instrumentation:', error);
        }
      }

      return diag;
    });

    if (verbose) {
      console.log('   API Logging diagnostics:', JSON.stringify(diagnostics, null, 2));
    }
  }

  // The runner 'end' event is the completion signal: the DOM stats bar exposes
  // only passes + failures, so pending/skipped tests keep a count-vs-total poll
  // from ever converging. runner.stats includes pending, so snapshot it here.
  await page.evaluate((wantLogging) => {
    // Mocha is in the main window, not the iframe
    if (!window.mocha) return;

    window.__flockRunComplete = false;
    window.__flockRunStats = null;

    const originalRun = window.mocha.run.bind(window.mocha);
    window.mocha.run = function (...args) {
      const runner = originalRun(...args);

      if (wantLogging) {
        runner.on('test', function (test) {
          window.testExecutionLog.push(`▶ START: ${test.fullTitle()}`);
        });

        runner.on('pass', function (test) {
          window.testExecutionLog.push(`  ✅ PASS: ${test.fullTitle()} (${test.duration}ms)`);
        });

        runner.on('fail', function (test, err) {
          window.testExecutionLog.push(`  ❌ FAIL: ${test.fullTitle()}`);
          window.testExecutionLog.push(`     Error: ${err.message}`);
        });
      }

      runner.on('end', function () {
        const s = runner.stats || {};
        window.__flockRunStats = {
          passes: s.passes || 0,
          failures: s.failures || 0,
          pending: s.pending || 0,
          durationMs: s.duration || 0,
        };
        window.__flockRunComplete = true;

        if (wantLogging) {
          window.testExecutionLog.push('');
          window.testExecutionLog.push('=== Test Execution Complete ===');
          window.testExecutionLog.push(`Completed: ${new Date().toISOString()}`);
        }
      });

      return runner;
    };
  }, logTests || logAll);

  // Click run button
  await page.click('#runTestBtn');

  // Wait for tests to start running
  await page.waitForTimeout(1500);

  // Wait for tests to complete
  console.log('⏳ Running tests...\n');

  const results = await page.waitForFunction(
    () => {
      if (!window.__flockRunComplete || !window.__flockRunStats) return null;

      const { passes, failures, pending, durationMs } = window.__flockRunStats;

      const failureElements = Array.from(document.querySelectorAll('.test.fail'));
      const failureDetails = failureElements.map((el) => {
        const titleEl = el.querySelector('h2');
        const errorEl = el.querySelector('.error');

        return {
          title: titleEl ? titleEl.textContent : 'Unknown test',
          error: errorEl ? errorEl.textContent : 'No error message',
        };
      });

      return {
        passes,
        failures,
        pending,
        total: passes + failures + pending,
        duration: `${(durationMs / 1000).toFixed(2)}s`,
        failureDetails,
      };
    },
    undefined,
    { timeout: 600000 }
  );

  const testResults = await results.jsonValue();

  // Retrieve and save logs if logging was enabled
  if (logTests || logAll) {
    const testLog = await page.evaluate(() => {
      return window.testExecutionLog ? window.testExecutionLog.join('\n') : '';
    });

    if (testLog) {
      const logsDir = path.resolve(process.cwd(), 'logs');
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }

      const testLogPath = path.join(logsDir, 'test-execution.log');
      fs.writeFileSync(testLogPath, testLog);
      console.log(`📝 Test execution log saved to: ${testLogPath}\n`);
    }
  }

  if (logApi || logAll) {
    const apiLog = await page.evaluate(() => {
      return window.apiCallLog ? window.apiCallLog.join('\n') : '';
    });

    const apiCounts = await page.evaluate(() => {
      return window.apiCallCounts || {};
    });

    if (apiLog) {
      const logsDir = path.resolve(process.cwd(), 'logs');
      if (!fs.existsSync(logsDir)) {
        fs.mkdirSync(logsDir, { recursive: true });
      }

      // Save detailed API call log
      const apiLogPath = path.join(logsDir, 'api-calls.log');
      let fullLog = apiLog + '\n\n';
      fullLog += '=== API Call Summary ===\n';
      fullLog += 'Method Call Counts:\n';

      const sortedCounts = Object.entries(apiCounts).sort((a, b) => b[1] - a[1]);
      sortedCounts.forEach(([method, count]) => {
        fullLog += `  ${method}: ${count}\n`;
      });

      fs.writeFileSync(apiLogPath, fullLog);
      console.log(`📝 API call log saved to: ${apiLogPath}`);

      // Print summary
      if (sortedCounts.length > 0) {
        console.log('\n📊 API Call Summary:');
        sortedCounts.slice(0, 10).forEach(([method, count]) => {
          console.log(`   ${method}: ${count} call${count > 1 ? 's' : ''}`);
        });
        if (sortedCounts.length > 10) {
          console.log(`   ... and ${sortedCounts.length - 10} more methods`);
        }
        console.log();
      }
    }
  }

  return testResults;
}

function printSummary(stats) {
  console.log('┌─────────────────────────────────────────┐');
  console.log('│              Test Results               │');
  console.log('└─────────────────────────────────────────┘\n');

  console.log(`  Total Tests:     ${stats.total}`);
  console.log(`  ✅ Passing:      ${stats.passes}`);
  console.log(`  ❌ Failing:      ${stats.failures}`);
  console.log(`  ⏭️  Pending:      ${stats.pending}`);
  console.log(`  ⏱️  Duration:     ${stats.duration}\n`);

  if (stats.failures > 0) {
    console.log('┌─────────────────────────────────────────┐');
    console.log('│              Failed Tests               │');
    console.log('└─────────────────────────────────────────┘\n');

    stats.failureDetails.forEach((failure, index) => {
      const suiteTag = failure.suite ? `[${failure.suite}] ` : '';
      console.log(`  ${index + 1}. ${suiteTag}${failure.title}`);
      console.log(`     Error: ${failure.error}\n`);
    });
  }
}

/**
 * Launch the browser and run either a single suite, or (for "all") every
 * concrete suite in its own fresh page. Isolating each suite stops engine and
 * WebGL state accumulating across the whole run, which otherwise slows late
 * tests past their timeouts and degrades the GPU context.
 */
async function runTests(suiteId = 'all') {
  console.log('🌐 Launching headless browser...');

  browser = await chromium.launch({
    headless: false, // must be false to use --headless=old
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--headless=old', // old headless mode retains WebGL support (new headless shell drops it)
    ],
  });

  try {
    if (suiteId === 'all') {
      return await runAllBatched();
    }

    const { page, context } = await loadTestPage();
    const stats = await runSuiteOnPage(page, suiteId);
    printSummary(stats);
    await context.close();
    if (stats.total === 0) console.log(`❌ Suite "${suiteId}" ran no tests (did it fail to load?)\n`);
    return { success: stats.failures === 0 && stats.total > 0, stats };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

async function runAllBatched() {
  const probe = await loadTestPage();
  const concreteIds = await probe.page.evaluate(() =>
    Array.from(document.getElementById('testSelect').options)
      .map((o) => o.value)
      .filter((v) => v && v !== 'all' && !v.startsWith('@'))
  );
  const fullTotal = await probe.page.evaluate(() => window.mocha?.suite?.total() || 0);

  // Collect each suite's matching test fullTitles, then assign every title to
  // the first suite that claims it so tag-overlap tests aren't run twice.
  const seen = new Set();
  const ownedBySuite = {};
  const trimmedSuites = {};
  for (const id of concreteIds) {
    const prevGrep = await probe.page.evaluate(
      () => window.mocha?.options?.grep?.toString() ?? null
    );
    await probe.page.selectOption('#testSelect', id);
    await probe.page
      .waitForFunction(
        (prev) => (window.mocha?.options?.grep?.toString() ?? null) !== prev,
        prevGrep,
        { timeout: 5000 }
      )
      .catch(() => {});
    const titles = await probe.page.evaluate(() => {
      const grep = window.mocha?.options?.grep;
      const out = [];
      const walk = (suite) => {
        suite.tests.forEach((t) => {
          const title = t.fullTitle();
          if (!grep || grep.test(title)) out.push(title);
        });
        suite.suites.forEach(walk);
      };
      if (window.mocha?.suite) walk(window.mocha.suite);
      return out;
    });
    const owned = titles.filter((t) => !seen.has(t));
    owned.forEach((t) => seen.add(t));
    ownedBySuite[id] = owned;
    trimmedSuites[id] = owned.length < titles.length;
  }
  await probe.context.close();

  const runnableIds = concreteIds.filter((id) => ownedBySuite[id].length > 0);
  console.log(
    `\n📦 Batched run: ${runnableIds.length} suites in fresh pages ` +
      `(${fullTotal} tests, ${seen.size} after de-duping overlap)\n`
  );

  const agg = { passes: 0, failures: 0, pending: 0, failureDetails: [] };
  const wallStart = Date.now();

  for (const id of runnableIds) {
    // Only override grep when overlap was trimmed; otherwise keep the suite's
    // own pattern to stay closest to a plain single-suite run.
    const restrict = trimmedSuites[id] ? ownedBySuite[id] : null;
    let context = null;
    try {
      const loaded = await loadTestPage();
      context = loaded.context;
      const r = await runSuiteOnPage(loaded.page, id, restrict);
      agg.passes += r.passes;
      agg.failures += r.failures;
      agg.pending += r.pending;
      r.failureDetails.forEach((f) => agg.failureDetails.push({ ...f, suite: id }));
      console.log(
        `  ▸ ${id.padEnd(20)} ${r.passes}✅  ${r.failures}❌  ${r.pending}⏭   (${r.duration})`
      );
    } catch (error) {
      agg.failures += 1;
      agg.failureDetails.push({
        suite: id,
        title: `suite "${id}" did not complete`,
        error: error.message,
      });
      console.log(`  ▸ ${id.padEnd(20)} ⚠️  suite errored: ${error.message}`);
    } finally {
      if (context) await context.close();
    }
  }

  const ran = agg.passes + agg.failures + agg.pending;
  const stats = {
    passes: agg.passes,
    failures: agg.failures,
    pending: agg.pending,
    total: ran,
    duration: `${((Date.now() - wallStart) / 1000).toFixed(2)}s`,
    failureDetails: agg.failureDetails,
  };

  printSummary(stats);

  if (seen.size < fullTotal) {
    console.log(
      `  ⚠️  Coverage: ${fullTotal - seen.size} of ${fullTotal} registered tests match no suite.\n`
    );
  }
  if (ran < seen.size) {
    console.log(
      `  ⚠️  Coverage: ran ${ran} of ${seen.size} de-duped tests ` +
        `(${seen.size - ran} owned tests did not run).\n`
    );
  }

  if (ran === 0) console.log('❌ No tests ran (did the suites fail to load?)\n');
  return { success: agg.failures === 0 && ran > 0, stats };
}

/**
 * Cleanup and exit
 */
function cleanup() {
  if (server) {
    console.log('\n🛑 Stopping development server...');
    // Kill the whole tree (npm + child vite/esbuild). server.kill() alone
    // only signals the immediate child and leaves vite orphaned on port 5173.
    // On Windows, negative-pid process-group kill is a no-op (Windows PIDs
    // are never negative) and TerminateProcess doesn't cascade to children,
    // so `taskkill /T` is used instead to walk the whole descendant tree.
    try {
      if (server.pid && process.platform === 'win32') {
        execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], {
          stdio: 'ignore',
        });
      } else if (server.pid) {
        process.kill(-server.pid, 'SIGTERM');
      } else {
        server.kill('SIGTERM');
      }
    } catch {
      // Group/tree may already be gone; fall back to signalling the child.
      server.kill('SIGTERM');
    }
  }
  if (browser) {
    browser.close().catch(() => {});
  }
}

/**
 * Main execution
 */
async function main() {
  try {
    // Start server
    await startServer();

    // Give server a moment to fully start
    await new Promise((resolve) => setTimeout(resolve, 2000));

    // Run tests
    const { success, stats } = await runTests(suite);

    // Cleanup
    cleanup();

    // Exit with appropriate code
    if (success) {
      console.log('✅ All tests passed!\n');
      process.exit(0);
    } else {
      console.log(`❌ ${stats.failures} test(s) failed\n`);
      process.exit(1);
    }
  } catch (error) {
    console.error(`\n❌ Error: ${error.message}\n`);
    console.error(error.stack);
    cleanup();
    process.exit(1);
  }
}

// Handle interrupts
process.on('SIGINT', () => {
  console.log('\n\n⚠️  Test run interrupted by user');
  cleanup();
  process.exit(1);
});

process.on('SIGTERM', () => {
  cleanup();
  process.exit(1);
});

// Run
main().catch((error) => {
  console.error(`Fatal error: ${error.message}`);
  cleanup();
  process.exit(1);
});

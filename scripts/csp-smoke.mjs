import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';

const PORT = Number(process.env.CSP_SMOKE_PORT || 4173);
const BASE_URL = `http://127.0.0.1:${PORT}`;

const SAMPLE_TEXT = 'csp smoke';
const SAMPLE_PROJECT = {
  blocks: {
    languageVersion: 0,
    blocks: [
      {
        type: 'start',
        x: 10,
        y: 10,
        inputs: {
          DO: {
            block: {
              type: 'create_box',
              fields: { ID_VAR: { name: 'box1' } },
              next: {
                block: {
                  type: 'print_text',
                  inputs: { TEXT: { block: { type: 'text', fields: { TEXT: SAMPLE_TEXT } } } },
                },
              },
            },
          },
        },
      },
    ],
  },
};

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitForServer(url, timeoutMs = 30_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {
      // Ignore during startup.
    }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for preview server at ${url}`);
}

try {
  await fs.access('dist/index.html');
} catch {
  throw new Error('No build found: run `npm run build` before `npm run test:csp-smoke`.');
}

function originOf(url) {
  try {
    return new URL(url).origin;
  } catch {
    return url;
  }
}

function hostnameMatches(hostname, domain) {
  return hostname === domain || hostname.endsWith(`.${domain}`);
}

function isAnalyticsOrigin(origin) {
  try {
    const hostname = new URL(origin).hostname;
    return (
      hostnameMatches(hostname, 'googletagmanager.com') ||
      hostnameMatches(hostname, 'google-analytics.com') ||
      hostnameMatches(hostname, 'doubleclick.net')
    );
  } catch {
    return false;
  }
}

// On Windows, `npm` is a .cmd launcher: spawning "npm" directly (no shell)
// throws ENOENT, so shell:true is required there (see scripts/run-api-tests.mjs).
// `detached: true` puts npx and its child vite process in their own process
// group so cleanup can kill the whole tree, not just the immediate child.
const spawnOptions = { stdio: 'pipe', detached: true, env: { ...process.env, FORCE_COLOR: '0' } };
const devServer =
  process.platform === 'win32'
    ? spawn(`npx vite preview --host 127.0.0.1 --port ${PORT} --strictPort`, {
        ...spawnOptions,
        shell: true,
      })
    : spawn(
        'npx',
        ['vite', 'preview', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
        spawnOptions
      );

let browser;
let context;

try {
  await waitForServer(BASE_URL);

  browser = await chromium.launch({ headless: true });
  context = await browser.newContext();
  const page = await context.newPage();

  const cspViolations = [];
  const requestSources = {
    document: new Set(),
    script: new Set(),
    stylesheet: new Set(),
    image: new Set(),
    font: new Set(),
    media: new Set(),
    fetch: new Set(),
    xhr: new Set(),
    websocket: new Set(),
    frame: new Set(),
    other: new Set(),
  };

  page.on('request', (request) => {
    const type = request.resourceType();
    const origin = originOf(request.url());
    if (requestSources[type]) requestSources[type].add(origin);
    else requestSources.other.add(origin);
  });

  const runErrors = [];
  let projectPrinted = false;
  const dialogs = [];
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    dialog.accept();
  });
  page.on('pageerror', (error) => runErrors.push(error.message));
  page.on('console', (message) => {
    if (message.text() === SAMPLE_TEXT) projectPrinted = true;
    if (/Block engine error|Engine not ready/.test(message.text())) runErrors.push(message.text());
  });

  await page.exposeFunction('recordCspViolation', (eventData) => {
    cspViolations.push(eventData);
  });

  await page.addInitScript(() => {
    window.addEventListener('securitypolicyviolation', (event) => {
      window.recordCspViolation({
        blockedURI: event.blockedURI,
        violatedDirective: event.violatedDirective,
        effectiveDirective: event.effectiveDirective,
      });
    });
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#renderCanvas', { state: 'attached' });
  await page.waitForSelector('#blocklyDiv', { state: 'attached' });

  await page.waitForSelector('#blocklyDiv [role="treeitem"]', {
    state: 'attached',
  });
  await page.locator('#blocklyDiv [role="treeitem"]').nth(1).click({ force: true });

  await page.waitForSelector('#fileInput:not([disabled])', { state: 'attached' });
  await page.waitForFunction(() => window.loadingCode === false, null, { timeout: 60_000 });
  await page.setInputFiles('#fileInput', {
    name: 'csp-smoke-sample.flock',
    mimeType: 'application/json',
    buffer: Buffer.from(JSON.stringify(SAMPLE_PROJECT), 'utf8'),
  });
  await page.waitForFunction(
    (text) =>
      window.loadingCode === false &&
      window.mainWorkspace
        ?.getAllBlocks(false)
        .some((block) => block.type === 'text' && block.getFieldValue('TEXT') === text),
    SAMPLE_TEXT,
    { timeout: 20_000 }
  );
  for (let tries = 0; !projectPrinted && tries < 40; tries++) {
    await page.evaluate(() => window.executeCode());
    await sleep(250);
  }
  const sandboxIframe = await page.evaluate(() => !!document.getElementById('flock-iframe'));

  await page.evaluate(() => document.getElementById('exportCodeButton').click());
  await page.waitForTimeout(500);

  const analyticsOriginsSeen = new Set();
  for (const origin of [
    ...requestSources.script,
    ...requestSources.fetch,
    ...requestSources.xhr,
    ...requestSources.image,
  ]) {
    if (isAnalyticsOrigin(origin)) {
      analyticsOriginsSeen.add(origin);
    }
  }

  const summary = {
    baseUrl: BASE_URL,
    cspViolations: [...cspViolations],
    runtimeSources: Object.fromEntries(
      Object.entries(requestSources).map(([key, set]) => [key, [...set].sort()])
    ),
    analyticsOriginsSeen: [...analyticsOriginsSeen].sort(),
    dialogs,
    runErrors,
    projectPrinted,
    sandboxIframe,
  };

  // Strict CSP: the editor page itself can't compile strings, only the sandbox document can.
  // Checked after a timer, because DevTools allows eval while an evaluate call starts, and
  // after the summary copies the violations, because this one is expected.
  summary.editorEval = await page.evaluate(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
    try {
      (0, eval)('1');
      return 'allowed';
    } catch {
      return 'blocked';
    }
  });

  await fs.mkdir('artifacts', { recursive: true });
  await fs.writeFile('artifacts/csp-smoke-summary.json', JSON.stringify(summary, null, 2));

  if (summary.cspViolations.length > 0) {
    throw new Error(
      `Detected ${summary.cspViolations.length} CSP violation(s). See artifacts/csp-smoke-summary.json`
    );
  }

  if (summary.runErrors.length > 0 || !summary.projectPrinted) {
    throw new Error('The project run failed. See artifacts/csp-smoke-summary.json');
  }

  if (summary.sandboxIframe) {
    throw new Error('The project ran in the SES sandbox, not the block engine.');
  }

  if (summary.editorEval !== 'blocked') {
    throw new Error('The editor page allows eval. See artifacts/csp-smoke-summary.json');
  }

  if (summary.analyticsOriginsSeen.length === 0) {
    throw new Error(
      'No analytics request origin observed during smoke run. See artifacts/csp-smoke-summary.json'
    );
  }

  console.log('CSP smoke summary written to artifacts/csp-smoke-summary.json');
} finally {
  await context?.close().catch(() => {});
  await browser?.close().catch(() => {});
  try {
    if (devServer.pid && process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(devServer.pid), '/T', '/F'], { stdio: 'ignore' });
    } else if (devServer.pid) {
      process.kill(-devServer.pid, 'SIGTERM');
    }
  } catch {
    // Already exited.
  }
}

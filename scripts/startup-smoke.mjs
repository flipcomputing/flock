import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';

const PORT = 5173;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const SETTLE_MS = 2000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function isUp(url, timeoutMs = 5000) {
  try {
    return (await fetch(url, { signal: AbortSignal.timeout(Math.max(1, timeoutMs)) })).ok;
  } catch {
    return false;
  }
}

async function waitForServer(url, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await isUp(url, Math.min(5000, deadline - Date.now()))) return;
    await sleep(400);
  }
  throw new Error(`Timed out waiting for the dev server at ${url}`);
}

async function waitUntil(page, check, what, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await page.evaluate(check).catch(() => false)) return;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${what}`);
}

function stopServer(server) {
  if (!server?.pid) return false;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-server.pid, 'SIGTERM');
    }
    return true;
  } catch {
    return false;
  }
}

let server = null;
let browser;
const problems = [];
const dialogs = [];

try {
  if (await isUp(BASE_URL)) {
    console.log(`Using the dev server already running at ${BASE_URL}`);
  } else {
    const command = `npx vite --host 127.0.0.1 --port ${PORT} --strictPort`;
    const options = { stdio: 'ignore', detached: true, env: { ...process.env, FORCE_COLOR: '0' } };
    server =
      process.platform === 'win32'
        ? spawn(command, { ...options, shell: true })
        : spawn('npx', command.split(' ').slice(1), options);
    await waitForServer(BASE_URL);
  }

  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  page.on('pageerror', (error) => problems.push(`Uncaught: ${error.stack || error.message}`));
  page.on('console', (message) => {
    if (/Block engine error|Engine not ready/.test(message.text())) {
      problems.push(`Console: ${message.text()}`);
    }
  });
  page.on('dialog', (dialog) => {
    dialogs.push(dialog.message());
    dialog.accept();
  });

  await page.goto(BASE_URL, { waitUntil: 'domcontentloaded' });
  await waitUntil(
    page,
    () => !!window.mainWorkspace && document.body.getAttribute('aria-busy') === 'false',
    'Flock to finish starting'
  );
  await waitUntil(page, () => window.loadingCode === false, 'the starting project to load');
  await sleep(SETTLE_MS);
} catch (error) {
  problems.push(`Start-up did not finish: ${error.message}`);
} finally {
  await browser?.close().catch(() => {});
  stopServer(server);
}

for (const message of dialogs) console.log(`Dialog shown: ${message}`);
if (problems.length) {
  console.error(`Start-up smoke check failed with ${problems.length} problem(s):\n`);
  for (const problem of problems) console.error(`${problem}\n`);
  process.exit(1);
}
console.log('Start-up smoke check passed: the app loaded with no uncaught errors.');

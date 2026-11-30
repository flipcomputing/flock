import { chromium } from 'playwright';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { cases } from './block-engine-cases.mjs';

// Runs each case on the code generator and on the block engine and compares
// what they print and every Flock API call they make.
// Usage: node scripts/block-engine-check.mjs [case ...] [--no-cases] [--examples name,name] [--seconds n]
//   [--ignore regex] (drop calls whose arguments depend on the clock)
// BLOCK_ENGINE_BASE=http://localhost:5173 reuses a running dev server.

const args = process.argv.slice(2);
const flag = (name) => {
  const i = args.indexOf(name);
  return i === -1 ? null : args.splice(i, 2)[1];
};
const exampleNames = flag('--examples')?.split(',').filter(Boolean) ?? [];
const seconds = Number(flag('--seconds') ?? 8);
const ignore = flag('--ignore');
const ignored = ignore ? new RegExp(ignore) : null;
const noCases = args.includes('--no-cases');
const only = args.filter((arg) => arg !== '--no-cases');
const unknown = only.filter((name) => !Object.hasOwn(cases, name));
if (unknown.length) {
  console.error(`Unknown case(s): ${unknown.join(', ')}. Known: ${Object.keys(cases).join(', ')}`);
  process.exit(2);
}

// BLOCK_ENGINE_PAIR=sandbox,sandbox compares an engine with itself to show
// how much a project varies from run to run.
const ENGINE_PAIR = (process.env.BLOCK_ENGINE_PAIR ?? 'sandbox,blocks').split(',');

const PORT = Number(process.env.BLOCK_ENGINE_PORT || 4175);
const BASE_URL = process.env.BLOCK_ENGINE_BASE || `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function withIds(project) {
  let next = 0;
  const visit = (block) => {
    if (!block) return;
    block.id ??= `b${next++}`;
    for (const input of Object.values(block.inputs ?? {})) {
      visit(input.block);
      visit(input.shadow);
    }
    visit(block.next?.block);
  };
  const copy = structuredClone(project);
  copy.blocks.blocks.forEach(visit);
  return copy;
}

async function waitForServer(url, timeoutMs = 60_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      if ((await fetch(url)).ok) return;
    } catch {
      // Ignore during startup.
    }
    await sleep(400);
  }
  throw new Error(`Timed out waiting for dev server at ${url}`);
}

function startServer() {
  if (process.env.BLOCK_ENGINE_BASE) return null;
  const options = { stdio: 'pipe', detached: true, env: { ...process.env, FORCE_COLOR: '0' } };
  return process.platform === 'win32'
    ? spawn(`npm run dev -- --host 127.0.0.1 --port ${PORT} --strictPort`, {
        ...options,
        shell: true,
      })
    : spawn(
        'npm',
        ['run', 'dev', '--', '--host', '127.0.0.1', '--port', String(PORT), '--strictPort'],
        options
      );
}

function stopServer(server) {
  if (!server?.pid) return;
  try {
    if (process.platform === 'win32') {
      execFileSync('taskkill', ['/pid', String(server.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      process.kill(-server.pid, 'SIGTERM');
    }
  } catch {
    // Already exited.
  }
}

const NOISE =
  /^\[vite\]|Babylon|^BJS|googletagmanager|Service Worker|unsupported MIME|Download the|^%c|^SES |Removing intrinsics|console\.groupEnd|No scene to dispose|vp\[resize\]/;

async function runOnEngine(page, logs, pageErrors, json, engine, waitMs) {
  logs.length = 0;
  pageErrors.length = 0;
  const error = await page.evaluate(
    async ({ json, engine }) => {
      try {
        const resources = performance.getEntriesByType('resource').map((e) => e.name);
        const { flock } = await import(resources.find((n) => /\/flock\.js(\?|$)/.test(n)));
        flock.useBlockEngine = engine === 'blocks';
        window.__flockApiTrace = [];
        window.__flockEngineLabel = engine;
        Math.random = () => 0.5;
        const url = resources.find((n) => /\.vite\/deps\/blockly\.js/.test(n));
        const Blockly = await import(url);
        window.mainWorkspace.clear();
        Blockly.serialization.workspaces.load(JSON.parse(json), window.mainWorkspace);
        await window.executeCode();
        return null;
      } catch (e) {
        return String(e?.stack ?? e);
      }
    },
    { json: JSON.stringify(json), engine }
  );
  await sleep(waitMs);
  const trace = normaliseIds(await page.evaluate(() => window.__flockApiTrace.splice(0))).filter(
    (call) => !ignored?.test(call)
  );
  const printed = logs.filter((line) => !NOISE.test(line));
  return { error, printed, trace, pageErrors: [...pageErrors] };
}

// Ids the API makes from scene-wide counters differ between runs, so number
// them by first appearance instead.
function normaliseIds(trace) {
  const seen = new Map();
  return trace.map((call) =>
    call
      .replace(/animation_\d+/g, (id) => {
        if (!seen.has(id)) seen.set(id, `animation#${seen.size}`);
        return seen.get(id);
      })
      .replace(/__\d+(?=["_])/g, (id) => {
        if (!seen.has(id)) seen.set(id, `__clone#${seen.size}`);
        return seen.get(id);
      })
  );
}

async function installTrace(page) {
  await page.evaluate(async () => {
    const url = performance
      .getEntriesByType('resource')
      .map((e) => e.name)
      .find((n) => /\/flock\.js(\?|$)/.test(n));
    const { flock } = await import(url);
    const original = flock.createWhitelist;
    const describe = (value) =>
      JSON.stringify(value, (_key, v) => (typeof v === 'function' ? '[fn]' : v));
    let latest = 0;
    window.__flockStaleCalls = {};
    flock.createWhitelist = function (options) {
      const api = original.call(this, options);
      const run = ++latest;
      const engine = window.__flockEngineLabel;
      const traced = {};
      for (const [name, fn] of Object.entries(api)) {
        traced[name] =
          typeof fn === 'function'
            ? (...callArgs) => {
                if (run === latest) {
                  window.__flockApiTrace?.push(`${name}(${callArgs.map(describe).join(', ')})`);
                } else {
                  const key = `${engine} ${name}`;
                  window.__flockStaleCalls[key] = (window.__flockStaleCalls[key] ?? 0) + 1;
                }
                return fn(...callArgs);
              }
            : fn;
      }
      return traced;
    };
  });
}

// Scripts started together can interleave differently, and a timed run cuts
// both traces at slightly different points, so compare which calls were made
// (with a margin at the cut) rather than their exact order.
const CUT_MARGIN = 40;

function countCalls(trace) {
  const counts = new Map();
  for (const call of trace) counts.set(call, (counts.get(call) ?? 0) + 1);
  return counts;
}

function unmatchedCalls(a, b) {
  const shortest = Math.min(a.length, b.length);
  const longest = Math.max(a.length, b.length);
  const head = Math.max(0, shortest - CUT_MARGIN);
  const report = [];
  // A run that ended well short of the other has stopped, not just been cut.
  if (longest - shortest > Math.max(CUT_MARGIN, longest * 0.1)) {
    report.push(`one run made far fewer calls (${a.length} against ${b.length})`);
  }
  for (const [label, from, to] of [
    [`${ENGINE_PAIR[0]} only`, a, b],
    [`${ENGINE_PAIR[1]} only`, b, a],
  ]) {
    const available = countCalls(to.slice(0, shortest + CUT_MARGIN));
    for (const [call, count] of countCalls(from.slice(0, head))) {
      const matched = available.get(call) ?? 0;
      // Per-frame calls repeat a few more or fewer times between runs; one-off
      // calls must match exactly.
      const most = Math.max(count, matched);
      const slack = most >= 20 ? Math.max(2, Math.floor(0.03 * most)) : 0;
      const extra = count - matched;
      if (extra > slack) report.push(`${label} (${extra}x): ${call}`);
    }
  }
  return report.slice(0, 8);
}

function firstDifference(a, b) {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return -1;
}

const server = startServer();
let browser;
let failures = 0;
try {
  await waitForServer(BASE_URL);
  browser = await chromium.launch({
    headless: false,
    args: ['--no-sandbox', '--disable-setuid-sandbox', '--headless=old'],
  });
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  const logs = [];
  page.on('console', (m) => logs.push(m.text()));
  const pageErrors = [];
  page.on('pageerror', (e) => {
    if (e.name !== 'AbortError' && e.message !== 'aborted') pageErrors.push(e.message);
  });

  await page.goto(`${BASE_URL}/?autoplay=false`);
  for (let i = 0; i < 240; i++) {
    if (
      await page
        .evaluate(() => !!window.mainWorkspace && window.loadingCode === false)
        .catch(() => false)
    )
      break;
    await sleep(250);
  }
  await sleep(2000);
  await installTrace(page);

  const jobs = [
    ...Object.entries(cases)
      .filter(([name]) => !noCases && (!only.length || only.includes(name)))
      .map(([name, json]) => ({ name, json: withIds(json), waitMs: 2500, compare: 'all' })),
    ...exampleNames.map((name) => ({
      name: `example ${name}`,
      json: JSON.parse(readFileSync(new URL(`../examples/${name}.flock`, import.meta.url), 'utf8')),
      waitMs: seconds * 1000,
      compare: 'prefix',
    })),
  ];

  for (const job of jobs) {
    const problems = [];
    const codegen = await runOnEngine(page, logs, pageErrors, job.json, ENGINE_PAIR[0], job.waitMs);
    const blocks = await runOnEngine(page, logs, pageErrors, job.json, ENGINE_PAIR[1], job.waitMs);
    for (const [engine, result] of [
      [ENGINE_PAIR[0], codegen],
      [ENGINE_PAIR[1], blocks],
    ]) {
      if (result.pageErrors.length) {
        problems.push(`uncaught page errors on ${engine}: ${result.pageErrors.join(' | ')}`);
      }
    }
    if (codegen.error || blocks.error)
      problems.push(`setup error: ${codegen.error ?? blocks.error}`);
    const fellBack = blocks.printed.find((line) =>
      line.startsWith('Block engine: not yet supported')
    );
    if (fellBack) problems.push(fellBack);
    const notes = [];
    if (job.compare === 'all') {
      const at = firstDifference(codegen.trace, blocks.trace);
      if (at !== -1) {
        problems.push(
          `API calls differ at #${at}:\n    ${ENGINE_PAIR[0]}: ${codegen.trace[at]}\n    ${ENGINE_PAIR[1]}: ${blocks.trace[at]}`
        );
      }
    } else {
      const missing = unmatchedCalls(codegen.trace, blocks.trace);
      if (missing.length) problems.push(`API calls differ:\n    ${missing.join('\n    ')}`);
      const limit = Math.min(codegen.trace.length, blocks.trace.length);
      const at = firstDifference(codegen.trace.slice(0, limit), blocks.trace.slice(0, limit));
      if (at !== -1) {
        notes.push(
          `order first differs at #${at}:\n    ${ENGINE_PAIR[0]}: ${codegen.trace[at]}\n    ${ENGINE_PAIR[1]}: ${blocks.trace[at]}`
        );
      }
    }
    if (
      job.compare === 'all' &&
      JSON.stringify(codegen.printed) !== JSON.stringify(blocks.printed)
    ) {
      problems.push(
        `printed output differs:\n    ${ENGINE_PAIR[0]}: ${JSON.stringify(codegen.printed)}\n    ${ENGINE_PAIR[1]}: ${JSON.stringify(blocks.printed)}`
      );
    }
    if (process.env.BLOCK_ENGINE_DUMP) {
      const base = `${process.env.BLOCK_ENGINE_DUMP}/${job.name.replace(/\W+/g, '_')}`;
      writeFileSync(`${base}.${ENGINE_PAIR[0]}.txt`, codegen.trace.join('\n'));
      writeFileSync(`${base}.${ENGINE_PAIR[1]}.2.txt`, blocks.trace.join('\n'));
    }
    const counts = `${codegen.trace.length}/${blocks.trace.length} API calls`;
    if (problems.length) {
      failures++;
      console.log(`FAIL ${job.name} (${counts})\n  ${problems.join('\n  ')}`);
    } else {
      console.log(`ok   ${job.name} (${counts})`);
    }
    if (notes.length && process.env.BLOCK_ENGINE_NOTES)
      console.log(`  note: ${notes.join('\n  ')}`);
  }
  const stale = await page.evaluate(() => window.__flockStaleCalls);
  if (Object.keys(stale).length)
    console.log('calls made by runs after a newer run started:', stale);
} finally {
  await browser?.close().catch(() => {});
  stopServer(server);
}
process.exit(failures ? 1 : 0);

import { test, expect } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';

// A trusted project= URL can still redirect to an untrusted origin; fetch()
// follows redirects transparently, so the trust check has to be re-applied
// to the response's final URL, not just the one the user typed/clicked. This
// stubs fetch to hand back a response whose `.url` reports a different,
// untrusted origin — exactly what a real HTTP redirect produces — since
// simulating an actual cross-origin redirect chain through Playwright's
// network mocking is unreliable for fetch() requests.
const TRUSTED_REQUEST_URL =
  'https://raw.githubusercontent.com/flipcomputing/flockxr-projects/main/redirect-test.flock';
const UNTRUSTED_FINAL_URL = 'https://evil.example.com/payload.flock';
// Same host as the trusted repo, but outside it: trust is by path there, not origin.
const SAME_ORIGIN_UNTRUSTED_FINAL_URL =
  'https://raw.githubusercontent.com/someone/other-repo/main/payload.flock';

const PROJECT_FIXTURE_BODY = fs.readFileSync(path.resolve('examples/new.flock'), 'utf8');

async function installRedirectingFetchStub(page, finalUrl = UNTRUSTED_FINAL_URL) {
  await page.addInitScript(
    ({ trustedUrl, finalUrl, body }) => {
      const originalFetch = window.fetch.bind(window);
      window.__fetchCalls = [];
      window.fetch = async (input, init) => {
        const requested =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.href
              : (input?.url ?? String(input));
        window.__fetchCalls.push(requested);

        if (requested === trustedUrl) {
          return {
            ok: true,
            status: 200,
            statusText: 'OK',
            url: finalUrl,
            headers: {
              get: (name) => (name.toLowerCase() === 'content-type' ? 'application/json' : null),
            },
            text: async () => body,
          };
        }

        return originalFetch(input, init);
      };
    },
    { trustedUrl: TRUSTED_REQUEST_URL, finalUrl, body: PROJECT_FIXTURE_BODY }
  );
}

async function expectRefused(page) {
  await page.goto(`/?project=${encodeURIComponent(TRUSTED_REQUEST_URL)}`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForFunction(() => (window.__fetchCalls || []).includes('examples/starter.flock'), {
    timeout: 20000,
  });
  await expect(page.locator('#untrustedProjectUrlModal')).toHaveClass(/hidden/);
}

test.describe('project= URL that redirects away after passing the trust check', () => {
  test('falls back to the starter project when redirected to another site', async ({ page }) => {
    await installRedirectingFetchStub(page);
    await expectRefused(page);
  });
});

test.describe('project= URL that redirects out of the trusted repo on the same host', () => {
  test('asks before running it', async ({ page }) => {
    await installRedirectingFetchStub(page, SAME_ORIGIN_UNTRUSTED_FINAL_URL);
    await page.goto(`/?project=${encodeURIComponent(TRUSTED_REQUEST_URL)}`, {
      waitUntil: 'domcontentloaded',
    });

    const modal = page.locator('#untrustedProjectUrlModal');
    await expect(modal).not.toHaveClass(/hidden/, { timeout: 20000 });
    await expect(page.locator('#untrustedProjectUrlOrigin')).toHaveText(
      'https://raw.githubusercontent.com'
    );
  });
});

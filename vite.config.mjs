import { VitePWA } from 'vite-plugin-pwa';
import { viteStaticCopy } from 'vite-plugin-static-copy';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { createHash } from 'node:crypto';
import cssInjectedByJsPlugin from 'vite-plugin-css-injected-by-js';
import { writeFileSync, mkdirSync } from 'fs';
import { appendFile, rename, stat } from 'fs/promises';

// Determine if we are in production mode
const isProduction = process.env.NODE_ENV === 'production';
const BASE_URL = process.env.VITE_BASE_URL || '/';

const SES_LOCKDOWN_PATH = 'node_modules/ses/dist/lockdown.umd.min.js';
const SES_LOCKDOWN_SRI = `sha256-${createHash('sha256')
  .update(readFileSync(SES_LOCKDOWN_PATH))
  .digest('base64')}`;

// Chunk basenames reachable only through the Inspector's dynamic import. The
// find-inspector-chunks plugin computes these for the service worker manifest.
const inspectorOnlyChunks = new Set();

const scriptHash = (source) => `'sha256-${createHash('sha256').update(source).digest('base64')}'`;

// The sandbox iframe's own document. Only it allows 'unsafe-eval', which SES needs to run project
// code; a srcdoc iframe would inherit the editor's policy instead. The hashes are the two scripts
// runtime/sandbox.js injects. runCode refuses a document without data-flock-sandbox.
const SANDBOX_PATH = `${BASE_URL}sandbox.html`;

function sandboxDocument() {
  const hashes = [`'${SES_LOCKDOWN_SRI}'`, scriptHash(readFileSync('runtime/sandboxWrap.js'))];
  const policy = `default-src 'none'; base-uri 'none'; form-action 'none'; style-src 'unsafe-inline'; script-src ${hashes.join(' ')} 'unsafe-eval'`;
  return `<!doctype html>
<html data-flock-sandbox>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${policy}">
<canvas id="renderCanvas"></canvas>
</html>
`;
}

function inlineScriptHashes(html) {
  return [...html.matchAll(/<script\b(?![^>]*\bsrc\s*=)[^>]*>([\s\S]*?)<\/script>/gi)]
    .map(([, source]) => source)
    .filter((source) => source.trim())
    .map(scriptHash);
}

// 'strict-dynamic' trusts only hashed scripts and what they create, so a script tag with a src is
// blocked, and so are the imports of a hashed inline module. A hashed loader at the end of the
// body creates each module entry instead; a modulepreload link keeps its fetch early. It must
// run while the page parses: Firefox doesn't hold the load event for a script created later.
// Modules created this way can run after DOMContentLoaded (see main/domReady.js).
// Any other script tag with a src fails the build.
function loadModuleEntriesByScript(html, fileName) {
  const entries = [];
  const preloaded = html.replace(
    /<script type="module" crossorigin src="([^"]+)"><\/script>/g,
    (_, src) => {
      entries.push(src);
      return `<link rel="modulepreload" crossorigin href="${src}">`;
    }
  );
  const external = preloaded.match(/<script\b[^>]*\bsrc\s*=[^>]*>/i);
  if (external) throw new Error(`${fileName} loads a script by tag, which 'strict-dynamic' blocks: ${external[0]}`);
  if (!entries.length) return preloaded;
  const loader = `<script>for (const src of ${JSON.stringify(entries)}) { const s = document.createElement('script'); s.type = 'module'; s.src = src; document.body.append(s); }</script>`;
  if (!preloaded.includes('</body>')) throw new Error(`${fileName} has no </body> for the module loader`);
  return preloaded.replace('</body>', `${loader}\n</body>`);
}

const PROJECT_SOURCE = 'https://raw.githubusercontent.com';

const XR_MODEL_SOURCES = [
  'https://immersive-web.github.io/webxr-input-profiles/',
  'https://controllers.babylonjs.com',
  'https://assets.babylonjs.com/core/HandMeshes/',
].join(' ');

const TRUSTED_TYPES_POLICY = "require-trusted-types-for 'script'; trusted-types default";

// `frame-ancestors` is only enforced from HTTP headers (ignored in CSP meta tags).
// Browsers that support 'strict-dynamic' ignore 'self' and the Tag Manager host; they are a
// fallback for browsers that don't.
function productionMetaPolicy(pageScriptHashes) {
  const scriptHashes = [...new Set(pageScriptHashes)].join(' ');
  return `default-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; script-src 'self' ${scriptHashes} 'strict-dynamic' 'wasm-unsafe-eval' https://www.googletagmanager.com; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://*.google-analytics.com https://*.googletagmanager.com; font-src 'self' data:; connect-src 'self' ${PROJECT_SOURCE} ${XR_MODEL_SOURCES} https://*.google-analytics.com https://*.analytics.google.com https://*.googletagmanager.com https://stats.g.doubleclick.net; media-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self'; manifest-src 'self'; ${TRUSTED_TYPES_POLICY}`;
}

let productionHeaderPolicy = null;

// Dev server CSP: no analytics domains, ws: added for Vite HMR WebSocket, and 'unsafe-eval'
// because the browser tests compile generated code with new Function.
const CSP_DEV_META_POLICY =
  `default-src 'self'; base-uri 'none'; form-action 'none'; object-src 'none'; script-src 'self' 'unsafe-inline' 'unsafe-eval' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self' ${PROJECT_SOURCE} ${XR_MODEL_SOURCES} ws:; media-src 'self' data: blob:; worker-src 'self' blob:; frame-src 'self'; manifest-src 'self'`;
const CSP_DEV_POLICY = `${CSP_DEV_META_POLICY}; frame-ancestors 'self'`;
const CSP_DEV_INDEX_META_POLICY = `${CSP_DEV_META_POLICY}; ${TRUSTED_TYPES_POLICY}`;
const CSP_META_PLACEHOLDER = '__FLOCK_CSP_META__';

// An Origin that will not parse is not this server's.
function sameHost(origin, host) {
  try {
    return new URL(origin).host === host;
  } catch {
    return false;
  }
}

export default {
  // Ensure assets/chunk URLs are correct in standalone/PWA and under subpaths
  base: BASE_URL,

  define: {
    __FLOCK_SES_SRI__: JSON.stringify(SES_LOCKDOWN_SRI),
  },

  plugins: [
    {
      name: 'inject-csp-meta',
      enforce: 'post',
      transformIndexHtml: {
        order: 'pre',
        handler(html, ctx) {
          return ctx.server ? html.replaceAll(CSP_META_PLACEHOLDER, CSP_DEV_INDEX_META_POLICY) : html;
        },
      },
      generateBundle(_options, bundle) {
        const htmlFiles = Object.values(bundle).filter((file) => file.fileName.endsWith('.html'));
        for (const file of htmlFiles) file.source = loadModuleEntriesByScript(String(file.source), file.fileName);
        const pageScriptHashes = htmlFiles.flatMap((file) => inlineScriptHashes(String(file.source)));
        const metaPolicy = productionMetaPolicy(pageScriptHashes);
        productionHeaderPolicy = `${metaPolicy}; frame-ancestors 'self'`;
        for (const file of htmlFiles) {
          file.source = String(file.source).replaceAll(CSP_META_PLACEHOLDER, metaPolicy);
          if (file.source.includes(CSP_META_PLACEHOLDER)) {
            throw new Error(`CSP meta placeholder left in ${file.fileName}`);
          }
        }
        this.emitFile({ type: 'asset', fileName: 'sandbox.html', source: sandboxDocument() });
      },
      // Served here, not as a page, so Vite doesn't add its client script, and hashed per request
      // so editing sandboxWrap.js never leaves a stale hash.
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          if (req.url.split('?')[0] !== SANDBOX_PATH) return next();
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.end(sandboxDocument());
        });
      },
      configurePreviewServer(server) {
        const headers = readFileSync(resolve(server.config.build.outDir, '_headers'), 'utf8');
        const policy = headers.match(/Content-Security-Policy: (.*)/)?.[1];
        if (!policy) throw new Error('No Content-Security-Policy in the built _headers');
        server.middlewares.use((req, res, next) => {
          if (req.url.split('?')[0] !== SANDBOX_PATH) res.setHeader('Content-Security-Policy', policy);
          next();
        });
      },
    },
    // Dev-only sink: on-device XR samples land in logs/xr-debug.log.
    {
      name: 'xr-debug-sink',
      apply: 'serve',
      configureServer(server) {
        const LOG_PATH = 'logs/xr-debug.log';
        const MAX_SAMPLE_BYTES = 100_000;
        const MAX_LOG_BYTES = 5_000_000;
        mkdirSync('logs', { recursive: true });
        // Chained, not parallel: the server must not stall on disk, and a trace must stay in order.
        let appending = Promise.resolve();

        server.middlewares.use('/__xr-debug', (req, res) => {
          if (req.method !== 'POST') {
            res.statusCode = 405;
            res.end();
            return;
          }
          // A browser always sends an Origin, so a mismatch is forged; tools that send none are local.
          const { origin, host } = req.headers;
          if (origin && !sameHost(origin, host)) {
            res.statusCode = 403;
            res.end();
            return;
          }

          let body = '';
          req.on('data', (chunk) => {
            body += chunk;
            if (body.length > MAX_SAMPLE_BYTES) req.destroy();
          });
          req.on('end', () => {
            const line = `${new Date().toISOString()} ${body}\n`;
            appending = appending
              .then(async () => {
                const size = await stat(LOG_PATH).then(
                  (info) => info.size,
                  () => 0
                );
                // One rotation bounds the log without losing the recent trace.
                if (size + line.length > MAX_LOG_BYTES) await rename(LOG_PATH, `${LOG_PATH}.1`);
                await appendFile(LOG_PATH, line);
              })
              .catch(() => {
                // The log is a convenience; never fail the request over it.
              });
            res.statusCode = 204;
            res.end();
          });
        });
      },
    },
    cssInjectedByJsPlugin(),
    viteStaticCopy({
      targets: [
        { src: 'models/*.{glb,gltf}', dest: 'models' },
        { src: 'animations/*.{glb,gltf}', dest: 'animations' },
        { src: 'sounds/*.{mp3,aac,wav}', dest: 'sounds' },
        { src: 'images/*.*', dest: 'images' },
        // Flat glob above, so the project tile thumbnails need their own target.
        { src: 'images/thumbnails/*.webp', dest: 'images/thumbnails' },
        { src: 'examples/*.flock', dest: 'examples' },
        { src: 'textures/*.png', dest: 'textures' },
        { src: 'fonts/*.{json,woff2,ttf}', dest: 'fonts' },
        // Flock micro:bit firmware (universal hex built in MakeCode).
        // Precached so first-use flashing works in the offline PWA.
        { src: 'util/microbit-flockusb.hex', dest: 'util' },
        { src: 'node_modules/manifold-3d/manifold.wasm', dest: 'wasm' },
        { src: 'node_modules/blockly/media/*', dest: 'blockly/media' },
        { src: 'images/dropdown-arrow.svg', dest: 'blockly/media' },
        {
          src: 'node_modules/ses/dist/lockdown.umd.min.js',
          dest: 'vendor/ses', // => served at /vendor/ses/lockdown.umd.min.js
        },
        // Copy the Draco decoder files from Babylon's package
        {
          src: 'node_modules/@babylonjs/core/assets/Draco/*',
          dest: 'draco', // will be served from /draco/
        },
      ].map((target) => ({ ...target, rename: { stripBase: true } })),
    }),
    VitePWA({
      base: BASE_URL,
      registerType: 'autoUpdate',
      // Inline, so the build hashes it: 'strict-dynamic' blocks a registerSW.js tag.
      injectRegister: 'inline',
      devOptions: { enabled: false },

      includeAssets: [
        '**/*.glb',
        '**/*.gltf',
        '**/*.aac',
        '**/*.mp3',
        '**/*.json',
        '**/*.flock',
        '**/*.png',
        '**/*.woff',
        '**/*.woff2',
        '**/*.css',
        '**/*.svg',
        '**/*.wasm',
      ],

      manifest: {
        name: 'Flock XR - Creative coding in 3D',
        short_name: 'Flock XR',
        description: 'Create 3D apps with code blocks',
        theme_color: '#511d91',
        background_color: '#ffffff',
        display: 'standalone',

        start_url: BASE_URL,
        id: BASE_URL,
        scope: BASE_URL,

        orientation: 'any',
        categories: ['education', 'games'],
        // Maskable icons must be opaque, bird inside the centre 80% circle.
        icons: [
          {
            src: 'images/icon_192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'images/icon_512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'any',
          },
          {
            src: 'images/icon_maskable_192x192.png',
            sizes: '192x192',
            type: 'image/png',
            purpose: 'maskable',
          },
          {
            src: 'images/icon_maskable_512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },

      workbox: {
        maximumFileSizeToCacheInBytes: 25_000_000,
        // Cache the optional Inspector on first use. Its generated chunk names
        // are unpredictable, so the plugin below removes them from precache.
        manifestTransforms: [
          (entries) => ({
            manifest: entries.filter(
              (entry) => !inspectorOnlyChunks.has(entry.url.split('/').pop())
            ),
          }),
        ],
        navigateFallback: `${BASE_URL}index.html`,
        navigateFallbackAllowlist: [new RegExp(`^${BASE_URL.replace(/\/$/, '')}/(?!api|assets/)`)],
        navigateFallbackDenylist: [/\/sandbox(\.html)?$/],
        globPatterns: [
          '**/*.{js,css,html,ico,png,svg,glb,gltf,mp3,aac,wasm,json,woff,woff2}',
          'models/**/*',
          'sounds/**/*.{mp3,aac,wav}',
          'images/**/*',
          'examples/**/*',
          'textures/**/*',
          'fonts/**/*',
          'blockly/media/**/*',
          'wasm/**/*',
          'util/microbit-flockusb.hex',
        ],
        modifyURLPrefix: isProduction ? { '': BASE_URL } : {},

        // Safe runtime caching: NetworkFirst for navigations; CacheFirst for real static assets
        runtimeCaching: [
          {
            // HTML shell (navigations)
            urlPattern: ({ request }) => request.mode === 'navigate',
            handler: 'NetworkFirst',
            options: {
              cacheName: 'pages',
              networkTimeoutSeconds: 5,
            },
          },
          {
            // The profile index must be able to learn about hardware released after this build.
            urlPattern: ({ url }) =>
              url.origin === 'https://immersive-web.github.io' &&
              url.pathname.endsWith('/profilesList.json'),
            handler: 'StaleWhileRevalidate',
            options: {
              cacheName: 'xr-profiles-index',
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          {
            // XR input models, cached on first use (see dev-docs/INPUT.md). Babylon fetches
            // them by XHR, whose empty `destination` the rule below cannot match; status 0
            // keeps an opaque response cacheable.
            urlPattern: ({ url }) =>
              (url.origin === 'https://immersive-web.github.io' &&
                url.pathname.startsWith('/webxr-input-profiles/')) ||
              (url.origin === 'https://assets.babylonjs.com' &&
                url.pathname.startsWith('/core/HandMeshes/')) ||
              url.origin === 'https://controllers.babylonjs.com',
            handler: 'CacheFirst',
            options: {
              cacheName: 'xr-input-models',
              expiration: {
                maxEntries: 50,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
              cacheableResponse: { statuses: [0, 200] },
            },
          },
          // Fine-grained caches first: Workbox uses the first matching route, and
          // these path-based rules would otherwise be shadowed by the broader
          // destination-based rule below (e.g. sounds loaded via <audio> would
          // never reach sounds-cache's rangeRequests: true).
          {
            urlPattern: /\/models\/.*/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'models-cache',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
            },
          },
          {
            urlPattern: /\/sounds\/.*/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'sounds-cache',
              rangeRequests: true,
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
            },
          },
          {
            urlPattern: /\/textures\/.*/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'textures-cache',
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
            },
          },
          {
            urlPattern: /\/examples\/.*/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'examples-cache',
              expiration: { maxEntries: 50, maxAgeSeconds: 365 * 24 * 60 * 60 },
            },
          },
          {
            urlPattern: /\/blockly\/media\/.*/,
            handler: 'CacheFirst',
            options: {
              cacheName: 'blockly-media',
              expiration: { maxEntries: 50, maxAgeSeconds: 365 * 24 * 60 * 60 },
            },
          },
          {
            // Catch-all for static assets not covered by a path above.
            urlPattern: ({ request }) =>
              ['script', 'style', 'image', 'font', 'audio', 'video', 'worker'].includes(
                request.destination
              ),
            handler: 'CacheFirst',
            options: {
              cacheName: 'static-assets',
              expiration: {
                maxEntries: 1000,
                maxAgeSeconds: 365 * 24 * 60 * 60,
              },
            },
          },
        ],

        cleanupOutdatedCaches: true,
      },
    }),

    // Works out which chunks exist only to serve the Inspector. Inspector v2
    // ships unbundled, so it arrives as a spray of anonymous chunks (React,
    // FluentUI and their transitive deps) whose names can't be predicted --
    // walking the import graph avoids hard-coding a package list that would
    // silently rot the next time Babylon changes its dependencies.
    {
      name: 'find-inspector-chunks',
      generateBundle(_options, bundle) {
        const chunks = Object.entries(bundle).filter(([, c]) => c.type === 'chunk');
        const edges = (file) => {
          const chunk = bundle[file];
          return chunk ? [...chunk.imports, ...chunk.dynamicImports] : [];
        };
        const walk = (roots, skip = new Set()) => {
          const seen = new Set();
          const queue = [...roots];
          while (queue.length) {
            const file = queue.pop();
            if (seen.has(file) || skip.has(file)) continue;
            seen.add(file);
            queue.push(...edges(file));
          }
          return seen;
        };

        const inspectorRoots = chunks
          .filter(([, c]) => (c.moduleIds ?? []).some((id) => id.includes('@babylonjs/inspector')))
          .map(([file]) => file);
        if (!inspectorRoots.length) {
          this.warn('no inspector chunk found; the whole bundle will be precached');
          return;
        }

        const rootSet = new Set(inspectorRoots);
        const appEntries = chunks.filter(([, c]) => c.isEntry).map(([file]) => file);
        const reachableWithoutInspector = walk(appEntries, rootSet);

        inspectorOnlyChunks.clear();
        for (const file of walk(inspectorRoots)) {
          if (!reachableWithoutInspector.has(file)) {
            inspectorOnlyChunks.add(file.split('/').pop());
          }
        }
      },
    },

    // Generate Cloudflare Pages _headers
    {
      name: 'copy-library-files',
      writeBundle(options) {
        const outDir = options.dir ?? 'dist';
        if (!productionHeaderPolicy) throw new Error('Production CSP was not computed');
        // Generate _headers for Cloudflare Pages (and any static host that supports it).
        // The Vite dev/preview server sets these headers directly; the _headers file
        // ensures the same headers are served in production.
        // Note: frame-ancestors is only enforced via HTTP headers, not CSP meta tags.
        // The sandbox document keeps only its meta policy: the page policy as well would
        // block its eval. Cloudflare also serves it without the .html extension.
        const headersContent = `/*
  Content-Security-Policy: ${productionHeaderPolicy}
  Strict-Transport-Security: max-age=31536000
  Cross-Origin-Opener-Policy: same-origin
  X-Content-Type-Options: nosniff
  X-Frame-Options: SAMEORIGIN
  Referrer-Policy: strict-origin-when-cross-origin
  Permissions-Policy: geolocation=(), payment=(), usb=(self), gamepad=(self)

/examples/*
  Access-Control-Allow-Origin: *

${SANDBOX_PATH}
  ! Content-Security-Policy

${SANDBOX_PATH.replace(/\.html$/, '')}
  ! Content-Security-Policy
`;
        writeFileSync(resolve(outDir, '_headers'), headersContent);
      },
    },
  ],

  server: {
    host: '0.0.0.0',
    headers: {
      'Content-Security-Policy': CSP_DEV_POLICY,
      'Cross-Origin-Opener-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      // usb=(self) permits WebUSB for the micro:bit connect flow (same origin
      // only) — gamepad=(self) explicitly permits the Gamepad API for controllers
      'Permissions-Policy': 'geolocation=(), payment=(), usb=(self), gamepad=(self)',
    },
    fs: { allow: ['../..'] },
    allowedHosts: [
      '27c4c3b0-9860-47aa-a95d-03ca8acd6af0-00-2qj22wjmgrujn.picard.replit.dev',
      '1099a351-df60-40b5-bf61-4999bad0d153-00-4np7mg24c4rr.janeway.replit.dev',
      '.app.github.dev',
    ],
  },

  preview: {
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'X-Content-Type-Options': 'nosniff',
      'X-Frame-Options': 'SAMEORIGIN',
      'Referrer-Policy': 'strict-origin-when-cross-origin',
      // usb=(self) permits WebUSB for the micro:bit connect flow (same origin
      // only) — gamepad=(self) explicitly permits the Gamepad API for controllers
      'Permissions-Policy': 'geolocation=(), payment=(), usb=(self), gamepad=(self)',
    },
  },

  optimizeDeps: {
    exclude: ['@babylonjs/havok', 'manifold-3d'],
  },

  build: {
    assetsInlineLimit: 100000, // include font files inline if needed
    cssCodeSplit: false, // inline CSS into JS
    rollupOptions: { input: 'index.html' },
  },
};

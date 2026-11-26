import { defineConfig } from 'vite';
import fs from 'fs';
import react from '@vitejs/plugin-react';
import terser from '@rollup/plugin-terser';
import compressPlugin from 'vite-plugin-compression';
import { VitePWA } from 'vite-plugin-pwa';
import { stageOfENV } from './src/Settings';
import { resolve } from 'path';

const ReactCompilerConfig = {
  target: '18', // '17' | '18' | '19'
};

function checkStagePlugin() {
  return {
    name: 'check-stage-of-env',
    config(_, { command }) {
      if (command === 'build' && stageOfENV !== 'prod') {
        throw new Error(
          `❌  stageOfENV = "${stageOfENV}"，Can't build non-prod env！\n` +
          `Please set stageOfENV = "prod" in src/Settings.jsx and try again.`
        );
      }
    }
  };
}

/**
 * Keeps the WebXR emulator out of production builds.
 *
 * @react-three/xr's store can load Meta's emulator (`iwer`, with five scanned rooms to stand
 * in) through a dynamic `import('./emulate.js')`. The game creates its store with
 * `emulate: false` (src/game/xr/vrState.js), so nothing ever asks for it - but the bundler
 * cannot know that, and built it anyway: six chunks, 6.3 MB, which the service worker then
 * fetched for every visitor as part of its precache. In a build the import resolves to a few
 * lines that say so instead. The dev server is left alone (tools/game-perf uses the emulator).
 */
function dropXrEmulatorPlugin() {
  const STUB_ID = '\0xr-emulator-stub';
  const XR_STORE = /[\\/]@pmndrs[\\/]xr[\\/]dist[\\/]store\.js$/;
  return {
    name: 'drop-xr-emulator',
    apply: 'build',
    enforce: 'pre',
    resolveId(source, importer) {
      if (source === './emulate.js' && importer && XR_STORE.test(importer.split('?')[0])) return STUB_ID;
      return null;
    },
    load(id) {
      if (id !== STUB_ID) return null;
      return 'export function emulate() { throw new Error("The WebXR emulator is not part of production builds (vite.config.js dropXrEmulatorPlugin)."); }';
    },
  };
}

function staticFilePlugin() {
  return {
    name: 'serve-static-files',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        if (
          req.url === '/robots.txt' ||
          req.url === '/sitemap.xml'
        ) {
          res.setHeader(
            'Content-Type',
            req.url.endsWith('.xml')
              ? 'application/xml'
              : 'text/plain'
          );

          res.end(
            fs.readFileSync(`public${req.url}`)
          );

          return;
        }

        next();
      });
    }
  };
}

export default defineConfig(({ command, mode }) => {
  const isBuild = command === 'build';

  return {
    publicDir: resolve(__dirname, 'public'),

    // Dependencies are looked for from the site's own page only. Left to itself, the dev server
    // scans every .html under the project, and tools/game-models has pages of its own next to a
    // node_modules of its own: the site's `import ... from 'three'` was then served from that
    // second copy of three while drei, fiber and three-mesh-bvh kept the first, so what
    // CanvasProvider adds to three's classes (computeBoundsTree) was missing on every loaded model.
    optimizeDeps: {
      entries: ['index.html'],
    },

    server: {
      https: {
        key: fs.readFileSync('localhost-key.pem'),
        cert: fs.readFileSync('localhost.pem'),
      },
      host: true, // 允许局域网访问
      // Echoes of Dawn's multiplayer lobby: other devices on the Wi-Fi open the game from this
      // dev server and cannot reach "localhost:5133" themselves, so the hub goes through here.
      proxy: {
        '/connect/echoes-lan': { target: 'http://localhost:5133', ws: true, changeOrigin: true },
        // ...and so do the game's sign-in and a pilot's career (src/game/net/account/accountStore.js).
        // (Patterns, not prefixes: the game's own page is /echoes_of_dawn.)
        '^/auth/': { target: 'http://localhost:5133', changeOrigin: true },
        '^/echoes/': { target: 'http://localhost:5133', changeOrigin: true },
      },
    },

    plugins: [
      checkStagePlugin(),
      dropXrEmulatorPlugin(),
      staticFilePlugin(),
      react({
        babel: {
          plugins: [
            ["babel-plugin-react-compiler", ReactCompilerConfig],
          ],
        },
      }),
      // build 时添加 compression & PWA
      ...(isBuild ? [
        compressPlugin({
          algorithm: 'gzip',
          ext: '.gz',
          threshold: 1025,
          deleteOriginFile: false
        }),
        VitePWA({
          registerType: 'autoUpdate',
          manifest: {
            name: "Welcome to Tim Bi's world!",
            short_name: 'Tim Bi',
            description: "Welcome to Tim Bi's world!",
            theme_color: '#ffffff',
            start_url: "/",
            display: "standalone",
            scope: "/"
          },
          workbox: {
            navigateFallbackDenylist: [
              /^\/robots\.txt$/,
              /^\/sitemap\.xml$/,
              /^\/Tim_Bi_resume\.pdf$/
            ],
            maximumFileSizeToCacheInBytes: 4_000_000,
            runtimeCaching: [
              {
                urlPattern: /\.(js|css|woff2?|eot|ttf|otf|svg)$/,
                handler: 'CacheFirst',
                options: {
                  cacheName: 'core-assets',
                  expiration: {
                    maxEntries: 50,
                    maxAgeSeconds: 60 * 60 * 24 * 7, // 7 天
                  },
                },
              },
            ],
          },
        })
      ] : [])
    ],

    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      rollupOptions: {
        output: {
          entryFileNames: 'assets/js/[name].js',
          chunkFileNames: 'assets/js/[name].js',
          assetFileNames: ({ name }) => {
            if (!name) return 'assets/[name].[hash][extname]';
            if (/\.(gif|jpe?g|png|svg)$/.test(name)) {
              return 'assets/images/[name].[hash][extname]';
            }
            if (/\.css$/.test(name)) {
              return 'assets/css/[name].[hash][extname]';
            }
            if (/\.(woff2?|eot|ttf|otf)$/.test(name)) {
              return 'assets/fonts/[name].[hash][extname]';
            }
            return 'assets/[name].[hash][extname]';
          },
        },
        plugins: [
          terser({
            compress: {
              drop_console: true,
            },
          }),
        ],
      },
      minify: false,

    },
  };
});

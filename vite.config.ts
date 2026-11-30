import { version } from './package.json'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import electron from 'vite-plugin-electron'

export default defineConfig(({ mode }) => ({
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  // Keep the dev server on the port declared in src-tauri/tauri.conf.json.
  server: mode === 'tauri' ? { port: 1420, strictPort: true } : undefined,
  plugins: [
    react(),
    // Tauri builds the Rust side itself; only Electron builds need these three
    // main-process bundles.
    ...(mode === 'tauri'
      ? []
      : [
          electron([
            {
              entry: 'electron/main.ts',
              vite: {
                build: {
                  // undici lazily requires node:sqlite; bundling turns that into a
                  // static import which Electron 30 (Node 20) cannot load.
                  rollupOptions: { external: ['onnxruntime-node', 'undici'] },
                },
                define: {
                  // Baked at build time for packaged apps; runtime env var still wins at dev.
                  __GOOGLE_CLIENT_ID__: JSON.stringify(process.env.GOOGLE_CLIENT_ID ?? ''),
                  __GOOGLE_CLIENT_SECRET__: JSON.stringify(process.env.GOOGLE_CLIENT_SECRET ?? ''),
                },
              },
            },
            {
              vite: {
                build: {
                  rollupOptions: {
                    external: ['onnxruntime-node'],
                    input: { 'separation-worker': 'electron/separation-worker.ts' },
                    output: {
                      entryFileNames: 'separation-worker.cjs',
                      format: 'cjs',
                      inlineDynamicImports: true,
                    },
                  },
                },
              },
            },
            {
              onstart: ({ reload }) => reload(),
              vite: {
                build: {
                  rollupOptions: {
                    input: { 'preload/index': 'electron/preload.ts' },
                    output: {
                      entryFileNames: 'preload/index.cjs',
                      format: 'cjs',
                    },
                  },
                },
              },
            },
          ]),
        ]),
  ],
}))

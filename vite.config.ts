import { version } from './package.json'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  // Keep the dev server on the port declared in src-tauri/tauri.conf.json.
  server: { port: 1420, strictPort: true },
  define: {
    __APP_VERSION__: JSON.stringify(version),
  },
  plugins: [react()],
})

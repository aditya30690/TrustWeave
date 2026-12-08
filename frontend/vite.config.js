import process from 'node:process'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'

// Matches a package folder inside node_modules on any OS (forward or back slashes).
const pkg = (names) => new RegExp(`[/\\\\]node_modules[/\\\\](${names.join('|')})[/\\\\]`)

// A production build without VITE_API_BASE_URL would call http://localhost:8000 from the visitors' browsers.
// Warn loudly (without failing, so local test builds still work). Set it in Vercel > Project > Environment Variables.
function warnMissingApiUrl(mode) {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  if (mode === 'production' && !env.VITE_API_BASE_URL) {
    console.warn('[TrustWeave] VITE_API_BASE_URL is not set: the built site will call http://localhost:8000. See frontend/.env.example.')
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), { name: 'trustweave-env-check', apply: 'build', configResolved: () => warnMissingApiUrl(mode) }],
  build: {
    rolldownOptions: {
      output: {
        // Long-lived vendor chunks: library code changes far less often than TrustWeave's own code, so browsers keep
        // these cached across deployments. three.js and the React Three Fiber helpers are only needed by the landing
        // 3D scene, which is itself lazy-loaded, so they are never downloaded by the other pages.
        codeSplitting: {
          groups: [
            { name: 'vendor-react', test: pkg(['react', 'react-dom', 'react-router', 'react-router-dom', 'scheduler']), priority: 30 },
            { name: 'vendor-three', test: pkg(['three']), priority: 20 },
            {
              name: 'vendor-r3f',
              test: pkg([
                '@react-three', 'three-stdlib', 'three-mesh-bvh', 'troika-[^/\\\\]+', 'camera-controls', 'maath', 'meshline',
                'zustand', 'its-fine', 'suspend-react', '@monogrid', 'stats-gl', 'stats\\.js', '@use-gesture', 'tunnel-rat',
                'detect-gpu', 'hls\\.js', '@mediapipe',
              ]),
              priority: 10,
            },
          ],
        },
      },
    },
    // The only chunk above Vite's 500 kB default is three.js itself (one library, about 200 kB gzip), which is
    // loaded lazily by the landing 3D scene only. Every other chunk stays under 500 kB.
    chunkSizeWarningLimit: 800,
  },
}))

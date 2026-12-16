import process from 'node:process'
import react from '@vitejs/plugin-react'
import { defineConfig, loadEnv } from 'vite'
import { productionApiUrlProblems } from './src/api/apiUrl.js'

// Matches a package folder inside node_modules on any OS (forward or back slashes).
const pkg = (names) => new RegExp(`[/\\\\]node_modules[/\\\\](${names.join('|')})[/\\\\]`)

// Production API guard. An earlier version only printed a warning, which Vercel builds ignore, so a bundle that called
// http://localhost:8000 reached production. A production build now FAILS when VITE_API_BASE_URL points at a developer
// machine or is not https. Leaving it unset is correct for Vercel: requests then go to the site's own /api/... paths,
// which frontend/vercel.json forwards to the backend.
function checkProductionApiUrl(mode) {
  if (mode !== 'production') return
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const problems = productionApiUrlProblems(env.VITE_API_BASE_URL)
  if (problems.length) {
    throw new Error(`[TrustWeave] Refusing to build for production:\n  - ${problems.join('\n  - ')}\n` +
      'Unset VITE_API_BASE_URL for Vercel (same-origin proxy), or set an https:// backend URL. ' +
      'For local API settings use .env.development.local, which production builds do not read.')
  }
}

// https://vite.dev/config/
export default defineConfig(({ mode }) => ({
  plugins: [react(), { name: 'trustweave-api-guard', apply: 'build', configResolved: () => checkProductionApiUrl(mode) }],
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

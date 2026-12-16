// Post-build deployment check (runs as part of `npm run build`, so a failing check stops the Vercel deployment).
//  1. No localhost:<port> / 127.0.0.1 URL may be inside the production bundle (the bug that broke login on the live site).
//     A bare "http://localhost" without a port is allowed: React Router uses it internally as a URL-parsing base.
//  2. vercel.json must forward /api and /health to the backend BEFORE the single-page-app fallback, and keep the
//     fallback so deep links such as /verify/ai-image work after a refresh.
// Usage: node scripts/check-dist.mjs [distDir]
import { readFileSync, readdirSync, statSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import process from 'node:process';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dist = process.argv[2] || join(root, 'dist');
const problems = [];

function* files(dir) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else yield path;
  }
}

export function findLocalUrls(text) {
  return [...new Set(text.match(/https?:\/\/(?:localhost:\d+|127\.0\.0\.1(?::\d+)?|0\.0\.0\.0(?::\d+)?)/gi) || [])];
}

// The backend accepts only requests that carry the X-Origin-Secret header (see deploy/oracle/Caddyfile.template).
// Vercel adds it from the server-side environment variable ORIGIN_SECRET, so the value is never in the repository.
function addsOriginSecret(route) {
  return (route.transforms || []).some((t) =>
    t.type === 'request.headers' && t.op === 'set' && String(t.target?.key).toLowerCase() === 'x-origin-secret'
    && t.args === '$ORIGIN_SECRET' && Array.isArray(t.env) && t.env.includes('ORIGIN_SECRET'));
}

export function vercelRoutingProblems(config) {
  const out = [];
  if (config?.rewrites || config?.headers || config?.redirects) {
    out.push('vercel.json mixes "routes" with "rewrites"/"headers"/"redirects"; Vercel rejects that. Use "routes" only.');
  }
  const routes = Array.isArray(config?.routes) ? config.routes : [];
  const filesystem = routes.findIndex((r) => r.handle === 'filesystem');
  const fallback = routes.findIndex((r, i) => i > filesystem && r.dest === '/index.html');
  if (filesystem < 0 || fallback < 0) {
    out.push('vercel.json has no single-page-app fallback to /index.html after {"handle":"filesystem"} (deep links would 404).');
  }
  for (const prefix of ['/api/', '/health']) {
    const at = routes.findIndex((r) => String(r.src || '').startsWith(prefix) && r.dest);
    if (at < 0) { out.push(`vercel.json does not forward ${prefix}… to the backend (the site would have no API).`); continue; }
    if (filesystem >= 0 && at > filesystem) out.push(`vercel.json forwards ${prefix}… AFTER the filesystem/fallback routes, so it never applies.`);
    const target = String(routes[at].dest);
    if (!/^https:\/\//.test(target)) out.push(`vercel.json sends ${prefix}… to ${target}; it must be an https:// backend.`);
    if (/localhost|127\.0\.0\.1|0\.0\.0\.0/.test(target)) out.push(`vercel.json sends ${prefix}… to a local address.`);
    if (/__[A-Z_]+__/.test(target)) out.push(`vercel.json sends ${prefix}… to the placeholder ${target}; put the real backend address in.`);
    if (!addsOriginSecret(routes[at])) out.push(`vercel.json does not add the x-origin-secret header (from $ORIGIN_SECRET) to ${prefix}…; the backend would refuse it.`);
  }
  return out;
}

// The proxy secret must never reach the browser: fail if its value (available to the build on Vercel) is in the bundle.
export function secretLeaks(text, secret) {
  return Boolean(secret && secret.length >= 16 && text.includes(secret));
}

if (import.meta.url === `file:///${process.argv[1].replace(/\\/g, '/')}` || process.argv[1]?.endsWith('check-dist.mjs')) {
  if (!existsSync(join(dist, 'index.html'))) problems.push(`${dist}/index.html is missing.`);
  else {
    for (const file of files(dist)) {
      if (!/\.(js|html|css)$/.test(file)) continue;
      const text = readFileSync(file, 'utf8');
      const urls = findLocalUrls(text);
      if (urls.length) problems.push(`${file.slice(dist.length + 1)} contains ${urls.join(', ')}`);
      if (secretLeaks(text, process.env.ORIGIN_SECRET)) problems.push(`${file.slice(dist.length + 1)} contains the ORIGIN_SECRET value.`);
    }
  }
  const vercelText = readFileSync(join(root, 'vercel.json'), 'utf8');
  if (secretLeaks(vercelText, process.env.ORIGIN_SECRET)) problems.push('vercel.json contains the ORIGIN_SECRET value; use "$ORIGIN_SECRET".');
  const vercel = JSON.parse(vercelText);
  problems.push(...vercelRoutingProblems(vercel));
  if (problems.length) {
    console.error(`\n[TrustWeave] Deployment check FAILED:\n  - ${problems.join('\n  - ')}\n`);
    process.exit(1);
  }
  console.log('[TrustWeave] Deployment check passed: no localhost URLs in the bundle; API proxy and SPA fallback are configured.');
}

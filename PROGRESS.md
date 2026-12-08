# TrustWeave — development progress

Kept up to date after every major phase so an interrupted session can resume. Newest phase last.

## Rules in force
- No browser of any kind (no Chrome/Edge/Brave/Firefox, no Playwright/Puppeteer, no screenshots). Terminal checks only.
- No writes to the real Supabase database during tests (tests use fake sessions). Never read or print `.env` secrets.
- Do not change AI models, weights, thresholds or voting. Use E: for temp/caches (C: is nearly full).

## Phase 1 — memory crashes (2026-12-05) — DONE
Measured: 15.4 GB RAM, commit limit 32.4 GB (auto-managed page file on D:), C: 5.4 GB free.
Running at the time: backend worker 6.95 GB commit (all models preloaded), VoiceGuard worker 1.79 GB, Vite 1.45 GB,
two other Node/Next.js projects, Chrome, VS Code.

Root causes
- "The memory could not be written" = native access violation in `torch.jit.load` (UnivFD CLIP) while the test suite
  loaded a second copy of the models with the commit limit exhausted (test log: `Windows fatal exception: access violation`).
- The backend's start-up warm-up (added earlier this day) preloaded every model (~7 GB + 1.8 GB) permanently.
- The test suite loaded the real Smaug/UnivFD models in payment tests (not stubbed).
- Chrome "Aw, Snap! Out of Memory": most likely the same system-wide commit exhaustion (no TrustWeave code path found that
  allocates without bound; the landing page has one WebGL canvas, disposed on unmount).

Fixes
- `app/services/model_warmup.py`, `app/core/config.py`, `app/main.py`: `AI_MODEL_PRELOAD` = none | light (default,
  Detectra only) | all (needs `AI_PRELOAD_MIN_FREE_GB`, default 10 GB free, otherwise skipped). `PRELOAD_VOICEGUARD`
  default false.
- `tests/conftest.py`: Smaug and UnivFD replaced by labelled stand-ins in tests (`@pytest.mark.real_models` opts out).
- Result: full suite 447 passed in 139 s (was 256–381 s and could crash).

## Earlier phases (same day)
- Black screen on Back: cause = a page module failing to load (a syntax error in Settings.jsx introduced by an automated
  edit, or any chunk failure) unmounted the whole app; fixed Settings.jsx, added `features/ErrorBoundary.jsx` (keyed by
  path) and `features/lazyPage.jsx` (retryable lazy pages). Verified earlier with a headless browser (since disallowed).
- Dashboard shield visual `features/TrustShieldVisual.jsx` (SVG/CSS). Profile avatar overlap fix (ProfileMenu.css).
- Profile page object-URL leak fixed (`PendingPhotoPreview`).

## Phase 2 — realistic 3D head — DONE (not visually verified: browsers are not allowed)
- Asset: Lee Perry-Smith head scan, CC BY 3.0 (see ASSETS.md), 689 KB in `frontend/public/models/lee-perry-smith/`.
- `frontend/src/components/RealisticHead.jsx`: one continuous head; left half authentic (skin texture, normal map,
  physical material), right half synthetic (shader: digital tone, grid, scan band, rim, seam), wireframe + landmark
  points on the synthetic half only; idle motion, cursor/touch follow with return, reduced-motion static pose.
- `TrustFabric.jsx`: error boundary + Suspense; fallbacks = old geometric head (model failure) or static WebP
  (no WebGL); context-loss restore; low-power devices get dpr 1 and no antialiasing; render loop pauses off-screen.
- `Hero.jsx/.css`: labels name the halves, "Illustration · not a live detection result", CC BY credit.
- Shader injection points verified against three 0.186 (`temp/shader_check.mjs`). Build OK, lint OK.

## Phases 4–6 — Security Center — DONE (2026-12-05/06)
- Migration `backend/sql/013_security_center.sql` (+ `_rollback.sql`): session details, `security_events`,
  `totp_recovery_codes`; validated against Supabase in a rolled-back transaction. **User must apply it.**
- Backend: `app/api/security_center.py` (status, sessions, revoke one/others/all, events, export, delete-account),
  `app/services/security_events.py`, 2FA disable / recovery codes / recovery-code login (`two_factor.py`), passkey
  list/remove (`passkeys.py`), audit hooks + Secure cookie in production (`auth.py`), CSRF origin check (`main.py`).
- Frontend: `pages/Security.jsx/.css` (Security Center), `api/security.js`, 2FA step in `pages/Login.jsx`, `api/auth.js`.
- Tests: `tests/test_security_center.py` (42). Full suite 492 passed.

## Landing character v2 — DONE (2026-12-06, not visually verified: no browser allowed)
- Asset: CC0 MakeHuman character via kblood/CharacterCreator (`output/base_body.glb` + `hair_bob01.glb`), built by
  `scripts/build_landing_head.py` into `frontend/public/models/trustweave-head/trustweave-head.glb` (3.65 MB,
  ~20k triangles, 6 morphs: blink + look). License files in that folder; ASSETS.md updated.
- `components/RealisticHead.jsx` rewritten: open eyes, hair, brows, lashes, PBR skin + env reflections; synthetic half
  (holographic tone, grid, scan band, moving seam, iris glow, wireframe, landmarks, neural lines, data particles, back
  glow); blinking, eye tracking + saccades, breathing, cursor follow; ~1.5x larger. Low-power: no particle/line layers.
- `TrustFabric.jsx`: PerformanceMonitor adaptive DPR (1.5 -> 1), pause when tab hidden or off-screen.

## Pending / known
- Visual tuning of the character (scale, colours) after the user's manual browser check.

## Landing character v3 + background — DONE (2026-12-06, not visually verified: no browser allowed)
- Cause of the plastic/white look: the exported MakeHuman skin albedo is almost white (mean RGB 206/205/204), plus a
  0.5 ambient light and strong env/specular. Fixed at the source: albedo colour-graded to a natural warm tone
  (190/151/133) in `scripts/build_landing_head.py`; ambient 0.14; lower specular, warm sheen and scatter in the shader.
- Asset v3: ponytail (face and both eyes fully visible), charcoal t-shirt (shoulders no longer bare/jagged; they fade
  into the background between 1.245 and 1.385 m). 3.8 MB, ~19k triangles.
- `RealisticHead.jsx` v3: realistic materials (hazel iris, off-white sclera, glossy cornea, brown hair), synthetic half
  keeps ~40% of the real surface, soft 2.4 cm transition, finer dimmer grid, fewer landmarks, subtle connections and
  particles; front-facing motion, minimal breathing, blink + occasional slight squint, eye flicks; new lighting.
- Background: quieter trust network (opacity halved, 45 particles), CSS midnight/charcoal gradient + glows + vignette.
- Hero: labels beside their own half (>=1024 px only), illustration note above the chatbot zone, credit bottom-left.

## Landing character v4 — DONE (2026-12-06; geometry inspected offline, browser look still needs the user's check)
- Investigation: an offline software renderer `scripts/preview_head.py` (NumPy/Pillow, no browser/GPU) showed the v3 GLB
  on disk already had the ponytail; the bob the user saw = the v2 model still cached under the same unversioned URL
  (`trustweave-head.glb`). The fallback photo has tied-back hair, so it was not the cause. The render also exposed real
  v3 defects: t-shirt still blue with a logo (grading not applied), crew neck, skin visible below the shirt, zig-zag
  bottom edge (whole triangles kept), and the fade only darkened RGB (no alpha) so the jagged silhouette stayed visible.
- Fixes (`scripts/build_landing_head.py`): exact plane clipping (triangles split, straight cut edges); t-shirt dropped; a
  charcoal ribbed high-neck long-sleeve top generated from the body surface (offset 5.5-8 mm, Laplacian-relaxed so it
  reads as fabric, rolled and closed collar just under the jaw, procedural knit albedo + normal map); skin under it
  removed; cut at 1.235 m (upper chest). Output name `trustweave-head.<sha256-10>.glb`, older files deleted,
  `frontend/src/components/headModelAsset.js` generated.
- `RealisticHead.jsx`: uses `HEAD_MODEL_URL`; the top is a transparent material and its alpha (not RGB) goes 0 -> 1
  between 1.24 and 1.34 m; no other surface reaches the fade zone. Shader cache keys bumped to v4.
- `TrustFabric.jsx`: deterministic particle layout (lint purity fix). Lint clean on touched files; build OK; shader
  injection check OK. Previews: `temp/makehuman/preview_v4*.png`, `preview_final_0.png`.

## Premium pass + rendering-bug fix — DONE (2026-12-06; offline-verified, browser look pending the user's check)
Backup of the previous landing page/character/chatbot: `backups/landing-2026-12-06/` (README inside).
- Stretched polygons (head/hair/eyes = exactly the morph-target meshes): GLB data and three.js's own CPU morph maths
  verified clean for every animation (`frontend/scripts/check-head-geometry.mjs`), so the fault was in the GPU morph
  path. Morphs now run on the CPU (`components/cpuMorph.js`); the GPU draws static geometry only. All-zero hair
  morphs dropped in the build. Runtime geometry guard (edge > 12 cm -> static picture). URL test switches:
  `/?head=still`, `/?head=blink`, `/?head=look`, `/?head=motion`, `/?head=scan` (comma-separated).
- Synthetic half restrained (x/y grid on head only, no contour curves, fine wireframe 0.2, small iris glow/seam/rim),
  natural brown hair. Constants mirrored in `scripts/render_fallback.py` (offline proxy of the live shader, ACES).
- Static fallback rendered from the same model, same content hash (`trustweave-head.<hash>.webp`); replaces the
  IdentityCore/stock-photo fallback for both "no WebGL" and "3D head failed".
- Landing: About section (`AboutTrustWeave.jsx/.css`, nav link "About"), footer (`LandingFooter.jsx/.css`), hero
  buttons, duplicate `id="how-it-works"` fixed (ScrollStory -> `trust-story`).
- Weave AI rewritten (same Gemini endpoint/limits): guest sign-in card, new/clear conversation, copy, retry, stop,
  safe Markdown subset (headings, lists, bold/italic/code), suggested questions, full-screen on phones.
- Dashboard: left stack (recent verifications + reports) beside quick actions (stretch), account strip full width.
- Themes: `.verify[data-theme]` tokens retuned (dark: midnight navy/charcoal, less violet; light: pearl/silver/
  blue-grey, no cream/peach). Buttons: one system for .tw-btn / .verify__btn / .sc-btn / login / register.

## Dashboard, branding and button pass — DONE (2026-12-06; build/lint/SSR-checked, browser look pending the user's check)
Backup before this pass: `backups/stable-2026-12-06b/` (frontend/src, index.html, removed Vite template icons).
- Primary-button text bug: `.verify a { color: inherit }` (specificity 0,1,1) beat `.tw-btn--primary { color: #fff }`
  (0,1,0) on every `<Link>` button. The reset is now `:where(.verify) a` (0,0,1), so all button classes win.
- Dashboard blank area: caused by the previous pass's `.tw-db__columns { align-items: stretch }` (the quick-actions
  card grew to the height of the history column). Replaced by `.tw-db__grid` (align-items: start) with two
  independent column stacks of content-sized cards; with < 3 records the tips card moves to the main column.
- New dashboard sections (real data only): overview + "tools used", SVG activity chart (7/30 days, stacked by kind,
  tooltips, arrow-key navigation, screen-reader table; `features/dashboard/ActivityChart.jsx`), result breakdown
  (separate groups, AI = prediction not proof), account protection (2FA/passkeys from /api/auth/security/status,
  "Not available" when unconfirmed), Ask Weave AI (window event `trustweave:ask-weave` fills the chat box, never
  sends), trust tips, "View all" toggles. Panels: `features/dashboard/DashboardPanels.jsx`.
- Branding: original shield + T/W weave mark (`scripts/build_brand.py` -> `frontend/public/brand/`, version
  `?v=bdf9514714` in index.html), `components/BrandMark.jsx` in navbar, app top bar, login/register/verify-email,
  footer, loading screen; vector mark in provenance PDF and signature PDF (`utils/brandMarkPdf.js`).
- Light theme cards are pearl (#fcfdfe -> #f6f8fb) on #edf1f6 instead of pure white.

## Smart Photo Comparison upgrade — DONE (2026-12-06; tests/build pass, real-model run + browser look pending)
Backup: `backups/photo-compare-2026-12-06/` (old frontend files; reconstructed original backend files).
- Backend `/api/image/compare`: each image assessed by Detectra + Smaug + UnivFD (shared, already-loaded models,
  sequential, server-wide `INFERENCE_LOCK`; identical files assessed once). Verdicts from votes only
  (`services/photo_forensics.py`): likely authentic / likely AI-generated / mixed signals / inconclusive;
  "possible AI modification" only when pHash/SSIM say same scene AND the other image is likely authentic.
  Adds SSIM + 64-bit pHash (`structure`), C2PA per image, optional form field `save_to_history` (default true for
  API compatibility; the page sends the user's consent). Old `ai_detection` field kept. Tests:
  `backend/tests/test_photo_forensics.py` (full suite 508 passed).
- Frontend `features/photo-compare/` replaces `components/PhotoCompare.jsx` on /verify/photo-comparison:
  image cards (AI assessment, detectors, image information, full-screen zoom), result summary, Interactive Before &
  After (slider, opacity, A, B, side by side, changes; synchronised zoom/pan, fullscreen), Highlighted Image Changes
  (highlight / heatmap / overlay / mask, sensitivity, legend, merged change regions, PNG download), What We Found,
  Authenticity Evidence, Advanced Forensic Details, PDF report (jsPDF lazy chunk), swap without re-inference,
  Ask Weave AI (prefill only). Logic tests: `node --test frontend/scripts/test-photo-compare.mjs` (11 pass).

## Smart Photo Comparison UI/UX refinement — DONE (2026-12-07; tests/lint/build pass, browser look not verified by Claude)
No change to models, thresholds, comparison algorithms or backend. Frontend only:
- New `features/photo-compare/ResultSummary.jsx`: result-summary hero headline, per-image verdict pills with
  detector vote chips (Detectra / Smaug / UnivFD: dot + name + AI/Real/Unsure/N/A, "2 of 3 say AI-generated"),
  measurement tiles with bars (visual similarity banded, changed pixels in the change-map colour, SSIM with a
  plain-language band and the real value, fingerprint), "Overall Findings" section, and `AnalysisStages`
  (upload with real XHR %, server stage with elapsed time only; no invented % or remaining time).
- "Analysis in progress" replaces "Not analysed yet" in pills, image cards, Overall Findings and evidence while busy.
- Pure helpers in `findings.js`: `detectorVotes`, `votesSentence`, `ssimExplanation` (0.95 / 0.8 / 0.5 bands,
  descriptive only), `similarityBand`, `overallHeadline`, `overallFindings`. PDF adds headline, votes, SSIM words,
  Overall findings (Latin-1 safe text). Tests: 14 pass.
- CSS: solid card surfaces, stronger borders and larger type; background grid at 30% opacity on this page only
  (`.verify:has(.pc)`); phone layout rules (stacked sliders, full-width buttons, single-column info lists).

## Performance and stability pass — DONE (2026-12-07; lint/tests/build pass; no browser verification by Claude)
No change to models, thresholds, algorithms or results. Recoverable copies: `backups/unused-2026-12-07/`.
- Bundles: landing 3D scene lazy-loaded (`Hero.jsx` → `TrustFabric` chunk; static picture for Save-Data);
  vendor chunks `vendor-react` / `vendor-three` / `vendor-r3f` (`vite.config.js`, `chunkSizeWarningLimit` 800 because
  only lazy three.js exceeds 500 kB). Entry JS 1,310 kB (365 kB gzip) → 313 kB (98 kB gzip). DigitalSignature loads
  jsPDF on click. 3.36 MB of unused public assets + dead source moved to backups.
- ESLint: 31 errors + 2 warnings → 0 (useAuth → `auth/authContextValue.js`, useRequest → `hooks/useRequest.js`,
  derived state instead of setState-in-effect, unused code removed).
- Low-power mode: `utils/deviceProfile.js` adds `tw-lite` (Save-Data, ≤2 GB RAM or ≤2 cores): no backdrop blur,
  decorative loops paused. Phones (coarse pointer ≤760 px): no backdrop blur, solid panel fallbacks.
- Passkey requests: 20 s timeout and readable errors.
- Backend: `services/inference_guard.py` shared RLock + `run_locked`; AI image (Smaug/UnivFD were run in parallel),
  /api/image/analyze and video frames now serialised. `core/temp_storage.py`: uploads in `TRUSTWEAVE_TEMP_DIR`
  (default `E:\TrustWave\temp\runtime`), own leftovers >6 h removed at start. Tests: backend 512 passed.

## Landing character realism pass — DONE (2026-12-07; offline-validated; browser look not verified by Claude)
- Backup of the previous character: `backups/character-2026-12-07/` (GLB, webp, JSX, scripts).
- Model (`scripts/build_landing_head.py` + new `scripts/head_features.py`): skin Loop-subdivided (8.4k -> 33.8k tris),
  regional skin tones, softer hairline, 3 procedural micro-expressions, 18 landmarks + 24 surface paths, sparse morph
  accessors; GLB 3.97 MB (`trustweave-head.6310c6b2b6.glb`).
- `RealisticHead.jsx`: wrapped-diffuse subsurface approximation, runtime tri-planar pore/mottling detail, T-zone
  roughness, landmark/path/wire overlays sharing the CPU-morphed buffers (follow blinks and expressions exactly),
  fixed seam (no flicker), 30 Hz throttled CPU morphs, disposal of all new resources.
- New `faceAnimation.js`: irregular/double/partial blinks, saccades, lids follow gaze, breathing, micro-expressions,
  restrained cursor following. `TrustFabric.jsx`: head scale 0.92 / 0.75 / 0.56.
- Fallback/preview renderers mirror the new shading and overlays.
- Checks: check-head-geometry ALL PASS, ESLint 0, frontend 14/14, build OK (TrustFabric chunk 26.67 kB), backend 512 passed.
- Photoreal blocker: no free, web-licensed scanned head with eyes/hair/blink rig; purchases not allowed; MetaHuman EULA
  is Unreal-only. Rocketbox still not integrated (needs approval).


## Public GitHub + Vercel preparation — DONE locally (2026-12-08; nothing committed or pushed)
- Root `.gitignore` hardened (secrets, venvs, caches, model weights, nested third-party repos, backups, Final Report,
  raw screenshots, ad-hoc backend scripts). Publishable set: ~300 files, ~7.9 MB; largest = 4.06 MB 3D head.
- Git history (4 commits) scanned: no secrets. Real receipt data in `backend/tests/test_payment_screenshot.py`
  replaced with fictional values (84 tests still pass).
- New: README.md (banner, screenshots with blurred avatar in `docs/`), `docs/DEPLOYMENT.md`, `frontend/vercel.json`,
  `frontend/.env.example`, complete `backend/.env.example`, `backend/requirements-dev.txt`, completed
  `backend/requirements.txt`, `voice_detection/requirements.txt`, `scripts/setup_third_party.ps1`, `third_party/`.
- Checks: clean-copy backend 512 passed, frontend 14/14, ESLint 0, build OK. Originals in `backups/public-prep-2026-12-08/`.

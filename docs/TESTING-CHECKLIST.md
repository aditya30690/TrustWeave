# Manual end-to-end checklist (live site)

Automated tests prove the code behaves as written; they do not prove the live site, the hosting or the AI detectors'
accuracy. Run this list on **https://trust-weave.vercel.app** on a phone (Android or iPhone) **and** a laptop.
Note the date, device and browser for each run.

## 0. Connectivity (1 minute)
- [ ] `https://trust-weave.vercel.app/health/ready` shows the database as reachable (open it in the browser yourself).
- [ ] Landing page loads; the 3D head appears (or the static picture on low-power devices); no console errors.
- [ ] Refresh on a deep link, e.g. `/verify/ai-image` — the page loads (no 404).

## 1. Accounts
- [ ] Register a new account → verification email arrives → link verifies the account.
- [ ] Log in, refresh the page → still logged in. Log out → protected pages redirect to login.
- [ ] Log in on a **second device** with the same account → same dashboard history.
- [ ] Forgot password → email arrives → reset works → old password rejected.
- [ ] Security page: turn on two-factor (authenticator app) → log out → login asks for the code.
- [ ] Register a passkey (fingerprint/face/PIN) → log out → sign in with the passkey.
- [ ] Security page shows HTTPS for the page and the server; sign out, then confirm the old session no longer works (refresh shows the login page).
- [ ] Wrong password several times in a row → rate-limit message (not a crash).

## 2. Profile
- [ ] Upload a profile photo → shown in the header → still there after logout/login and on the second device.
- [ ] Replace it with another photo → the new one is shown everywhere.

## 3. Verification tools
- [ ] Create fingerprint (image or PDF) → record saved → appears in dashboard history.
- [ ] Compare with saved record: same file → MATCH; edited copy → MISMATCH.
- [ ] Digital signature: sign a record → verify the original (VALID) and a changed file (INVALID) → download receipt PDF.
- [ ] Provenance: open the record → timeline → download PDF report.
- [ ] AI image detection: one real photo and one AI image → three detector results (Detectra, Smaug, UnivFD) + agreement.
- [ ] AI video detection: short MP4 (< 30 s) with a face, DeepGuard ticked → frame results + DeepGuard section.
- [ ] Voice check: WAV/MP3 recording → bona fide / spoof scores.
- [ ] Smart Photo Comparison: two photos → change map in the browser → server analysis → PDF.
- [ ] Payment screenshot check → result with explanations.
- [ ] Risk assessment → score breakdown → saved in history.
- [ ] Email analysis → indicators listed.
- [ ] Weave AI: ask "What does a valid digital signature prove?" → answer appears.

## 4. Errors are handled
- [ ] Upload an unsupported file type and an oversized file → clear message, page keeps working.
- [ ] While an analysis runs, use the Back button → no blank page.
- [ ] First request after the backend was idle may take longer (models loading) → progress shown, no crash.

## 5. Layout and themes
- [ ] Light and dark theme on every page you visited; text readable, no overlap.
- [ ] Phone portrait and landscape, tablet, laptop: menus, buttons and tables usable; no horizontal scrolling.

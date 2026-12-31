# Final M.Tech documentation — outline

The existing report and slides are in `Final Report/`. This outline lists what the final version should contain
and where the material lives. Items marked ⚠ must be updated when Phase 8 is finished.

1. **Introduction**: the misinformation and synthetic-media problem; objectives; scope.
2. **Literature review**: AI-image detectors (UnivFD, CLIP-based probes), audio anti-spoofing (AASIST),
   provenance (C2PA), explainability. Cite only sources actually read (README "References").
3. **Requirements and design**: architecture diagrams (README, `docs/ARCHITECTURE.md`), technology stack, security model, data
   minimisation.
4. **Implementation**: authentication (Argon2id, TOTP, passkeys); integrity (SHA-256, Ed25519, C2PA); image, video
   and voice detection; payment and email analysis; risk assessment; Smart Photo Comparison; Weave AI; Research
   Lab; memory management (lazy PyTorch, load headroom guard, idle unload).
5. **Research methodology** (draft chapter: `docs/research/METHODOLOGY.md`): datasets and licences; sampling and seeds; leakage control; metrics; fusion methods;
   robustness transforms; model-version tracking and answer-cache integrity (Phase 8 report §3).
6. **Results**: Detectra and VoiceGuard pilots; validation studies (lip-sync, regions, XAI) ⚠ three-detector
   comparison, voting, fusion and robustness.
7. **Testing**: `docs/TESTING_REPORT.md`.
8. **Deployment**: Vercel frontend; laptop backend through a Cloudflare Quick Tunnel and a watchdog (a temporary
   demo, not 24/7 hosting); `docs/DEPLOYMENT.md`.
9. **Limitations**: small pilots; detectors are pretrained and not retrained; memory needs; the laptop must stay
   on; not penetration-tested.
10. **Conclusion and future work**.
Appendices: commands to reproduce each experiment, result JSON file names, dataset provenance CSVs.

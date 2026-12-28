# Final M.Tech report and presentation: audit and revision (2026-12-28)

The originals in `Final Report/` (24–25 Nov 2026) are unchanged. Revised copies were made with Word and PowerPoint
so that the existing styles are kept:

- `TrustWeave_Final_MTech_Project_Report_Revised_2026-12-28.docx` / `.pdf` (61 pages; the original has 56)
- `TrustWeave_Final_MTech_Presentation_Revised_2026-12-28.pptx` / `.pdf` (22 slides; the original has 21)

`Final Report/` is gitignored, so these files are local only.

## Outdated or missing items found

| Item in the November version | Current state | Action |
|---|---|---|
| "passed all 428 test cases" (abstract, conclusion, slides 4 and 18) | 637 backend tests pass (28 Dec 2026) | Both figures are stated; Chapter 6 keeps 428 as the record of the November audit |
| "no large-scale benchmark … accuracy not claimed" | Small pilots measured (Detectra, VoiceGuard, lip-sync, regions, XAI); Smaug/UnivFD pending | New Section 6.5 and Table 6.8 with the measured figures only; Smaug, UnivFD, voting and fusion marked pending |
| 2FA "set-up screen not yet available" | QR set-up flow exists in the Security Center | Corrected |
| "tested locally over HTTP; not deployed" | Vercel frontend over HTTPS; laptop backend through a Cloudflare tunnel (temporary demo) | Corrected; states that it is not permanent hosting |
| Future scope: fusion, localisation, lip-sync, e-mail analyser link, TOTP screen, HTTPS deployment | Implemented (experimentally where stated) | Bullets marked "started" or moved to done; the remaining work is kept |
| Research Lab, fusion, robustness, XAI, regions, AV sync, version-checked cache, memory work | Not described at all | Summarised in Section 6.5 and on the new slide 19 |
| Contents page, list of tables | Static tables | 6.5 and Table 6.8 added; page numbers recomputed from where each heading lands (entries before 6.5 were unchanged, which checks the method) |

## Not changed (still accurate as history, or needs the author)
- Chapter 6 describes the November test audit (428 tests, 256 s) and the scenario tests; these are accurate records.
- Architecture, literature review and references are unchanged; no new citations were added.
- The new pages were checked as rendered images (slides 4, 18, 19, 20). The report's new pages were checked in
  Word but not visually reviewed page by page. **Please read Section 6.5 and pages 44–48 before submission.**

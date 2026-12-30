# Language switcher and Telugu typography refinements

Latest typography update: [larger Telugu hero headings and seven-viewport verification](HERO-TYPOGRAPHY.md). Earlier sizes and regression counts below document the preceding implementation baseline.

Implemented the six requested refinements from the supplied image references. No deployment or database operation was performed for this follow-up.

- The single landing-navbar language control now sits immediately left of the desktop Book Appointment button. It remains visible beside the hamburger on mobile; the existing mobile booking action is unchanged.
- Replaced the native select appearance with the existing Radix accessible non-modal menu primitives: white rounded trigger and dropdown, globe, state-aware chevron, pale orange selected row and orange checkmark. Keyboard navigation, Escape, focus return, language persistence and cross-tab behavior are retained.
- Telugu hero headings share one responsive size across all four slides: 28–32 px on phones, 38 px on tablets and 46 px from 1024 px. Every desktop slide, including the longest second slide, fits within two lines. English heading sizes remain 38/54/64 px at the original breakpoints.
- Doctor qualifications remain in English abbreviations in Telugu mode, including B.A.M.S. (Gold Medalist), M.D., Ph.D., F.R.A.V. and D.Yoga where already present. Updated the hero and biography prose, About heading, footer and standalone information-page resources. English resources, names and medical records are unchanged.

The subsequent [scroll stability fix](SCROLL-STABILITY-FIX.md) prevents scrollbar compensation and page-width changes when this dropdown opens.

## Validation

- 44 database-free frontend/contact unit tests passed.
- 24 mocked Playwright browser tests passed, with no failures, skips or retries.
- New checks cover 320, 390, 768, 1024, 1280, 1440 and 1906 px. Each width cycles through all four real hero slides and checks consistent Telugu font size, separation from the description and page overflow. Desktop headings are asserted to use at most two lines.
- Dropdown checks cover selected background/checkmark, rounded menu, keyboard selection, Escape/focus return, viewport containment and placement before the desktop booking button.
- English hero font size, family, line height and letter spacing are checked before and after switching languages. About and footer qualifications are asserted to remain English in Telugu mode.
- Localization audit, resource parity, TypeScript and production frontend build passed. Existing tooltip sourcemap and bundle-size warnings remain.
- All API traffic in browser tests is mocked. No live patient records or database-backed tests were used. The earlier database-test incident remains documented in IMPLEMENTATION.md and was not cleaned up or altered by this work.

## Screenshots

[English dropdown](screenshots/refinements/language-menu-en-desktop.png) · [Telugu dropdown](screenshots/refinements/language-menu-te-1440.png) · [Mobile dropdown](screenshots/refinements/language-menu-te-390.png) · [Tablet dropdown](screenshots/refinements/language-menu-te-768.png)

[Desktop slide 1](screenshots/refinements/hero-te-slide-0-1440.png) · [Desktop slide 2](screenshots/refinements/hero-te-slide-1-1440.png) · [Desktop slide 3](screenshots/refinements/hero-te-slide-2-1440.png) · [Desktop slide 4](screenshots/refinements/hero-te-slide-3-1440.png)

[Longest heading on mobile](screenshots/refinements/hero-te-slide-1-390.png) · [Tablet](screenshots/refinements/hero-te-slide-1-768.png) · [Small desktop](screenshots/refinements/hero-te-slide-1-1024.png)

External resources are blocked in these synthetic browser tests, so existing remote English fonts can fall back in screenshots. Their production CSS is unchanged. Telugu uses the locally hosted font.

## Follow-up source scope

- artifacts/susruta-hospital/src/components/LanguageSwitcher.tsx
- artifacts/susruta-hospital/src/components/layout/PublicLayout.tsx
- artifacts/susruta-hospital/src/index.css
- artifacts/susruta-hospital/src/locales/te.json
- artifacts/susruta-hospital/src/locales/articles/te.json
- Generated Telugu standalone pages under artifacts/susruta-hospital/public/te/
- artifacts/susruta-hospital/tests/language.spec.ts
- This report, the main implementation report, verification.json and screenshots

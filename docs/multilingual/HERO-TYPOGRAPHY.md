# Larger Telugu hero headings

Increased only the landing-page Telugu carousel heading sizes. English font sizes, family, line height, letter spacing and carousel behavior are unchanged.

| Viewport | Previous Telugu size | New Telugu size |
| --- | --- | --- |
| Phones | 28–32 px | 32–36 px |
| Tablets, from 768 px | 38 px | 44 px |
| Desktop, from 1024 px | 46 px | 54 px |

All four slides use the same size at each breakpoint, with the existing 1.45 Telugu line height. The heading container reserves enough responsive line space plus the existing bottom spacing, including while an outgoing heading is replaced. This keeps the heading area, description and booking button at fixed document coordinates across slide changes. Desktop text remains within two lines; mobile text wraps responsively.

## Verification for this follow-up

- Seven existing browser layout cases passed: 1024 and 1440 px in one run, then 320, 390, 768, 1280 and 1906 px in a second run. Each case cycles through all four real slides.
- Checks assert the increased sizes, consistency across slides, at most two desktop lines, no page overflow or heading/description overlap, and unchanged heading-area/description/button positions between slides.
- English computed typography is checked before and after switching back from Telugu and retains the original 38/54/64 px sizes.
- Frontend TypeScript, production build and git diff whitespace checks passed. The build retains the existing tooltip sourcemap and large-chunk warnings.
- The broader regression result recorded elsewhere is the preceding dropdown-fix baseline. This typography-only follow-up reran the seven relevant viewport cases, not the full application suite.
- Browser traffic uses the existing synthetic fixtures and mocked APIs. No database operations or deployment were performed.

## Previews

[Desktop slide 1](screenshots/hero-enlarged/hero-te-slide-0-1440.png) · [Longest desktop heading](screenshots/hero-enlarged/hero-te-slide-1-1440.png) · [Desktop slide 3](screenshots/hero-enlarged/hero-te-slide-2-1440.png) · [Desktop slide 4](screenshots/hero-enlarged/hero-te-slide-3-1440.png)

[Mobile](screenshots/hero-enlarged/hero-te-slide-1-390.png) · [Tablet](screenshots/hero-enlarged/hero-te-slide-1-768.png) · [Small desktop](screenshots/hero-enlarged/hero-te-slide-1-1024.png)

## Source scope

- artifacts/susruta-hospital/src/index.css: hero sizing and reserved-height rules scoped to Telugu.
- artifacts/susruta-hospital/src/pages/home.tsx: one class on the existing heading container.
- artifacts/susruta-hospital/tests/language.spec.ts: stronger size and stable-layout assertions in the existing seven responsive cases.

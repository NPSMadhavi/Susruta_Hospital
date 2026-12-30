# Language dropdown scroll stability fix

The supplied recording was reviewed. Opening the previous Radix Select activated RemoveScroll, disabled body scrolling and outside pointer events, and inserted scrollbar compensation. With a real 15 px desktop scrollbar, the reproduced body width dropped from 1425 px to 1410 px while the menu was open. The body gained `margin-right: 15px`, `overflow-y: hidden`, `pointer-events: none`, `data-scroll-locked="1"` and a 15 px scrollbar-compensation variable.

## Change

- Replaced only the navbar language Select with the existing Radix DropdownMenu primitives using `modal={false}` and a radio group for the selected language.
- Preserved the trigger dimensions, globe and chevron, menu alignment and rounded corners, selected highlight/checkmark, language persistence and keyboard support.
- The menu no longer installs a scroll lock, scrollbar compensation or outside-pointer blocking. No global padding/margin resets or changes to real modal dialogs were needed.
- The accessible control now uses button/menu/menuitemradio semantics appropriate to a non-modal language menu.

## Verification

Desktop measurement after the fix: body width 1425 px closed and 1425 px open; native scrollbar width 15 px throughout; body right margin 0px throughout.

- Six dedicated regressions cover English and Telugu in desktop (1440×900), touch-enabled mobile (390×844) and tablet (768×1024) browser contexts.
- Each test checks top-of-page and 480 px scrolled positions, repeated opening and closing through Escape, trigger toggle, outside interaction and selecting the current language.
- Compared page/client/body widths, scrollbar width, horizontal and vertical scroll offsets, body/HTML overflow, padding, margins, inline styles, pointer events, compensation variables and lock attributes, plus navbar/logo/trigger/booking coordinates.
- Desktop tests require a real nonzero native scrollbar and verify that wheel scrolling remains available with the menu open.
- Playwright now keeps native desktop scrollbars visible, so future runs cannot hide this regression behind the default headless scrollbar suppression.
- Final checks: 24 browser tests, 44 database-free unit tests, localization audit, TypeScript and production frontend build passed. Existing tooltip sourcemap and large-chunk build warnings remain.
- All browser API traffic is mocked. No database-backed tests, data cleanup or deployment were performed in this follow-up.

[Recorded layout metrics](scroll-layout-metrics.json)

## Screenshots

| Device | English | Telugu |
| --- | --- | --- |
| desktop | [View](screenshots/scroll-fix/language-menu-stable-en-desktop.png) | [View](screenshots/scroll-fix/language-menu-stable-te-desktop.png) |
| mobile | [View](screenshots/scroll-fix/language-menu-stable-en-mobile.png) | [View](screenshots/scroll-fix/language-menu-stable-te-mobile.png) |
| tablet | [View](screenshots/scroll-fix/language-menu-stable-en-tablet.png) | [View](screenshots/scroll-fix/language-menu-stable-te-tablet.png) |

External resources are blocked in synthetic browser checks. Existing remote English fonts may fall back in these screenshots; production font styling is unchanged.

## Follow-up source scope

- artifacts/susruta-hospital/src/components/LanguageSwitcher.tsx
- artifacts/susruta-hospital/tests/language.spec.ts
- artifacts/susruta-hospital/playwright.config.ts
- Reports, verification data and screenshots under docs/multilingual/

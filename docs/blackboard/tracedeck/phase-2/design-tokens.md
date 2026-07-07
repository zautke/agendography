# tracedeck V1 — Design Tokens (TRC-002, Dashboard UX Architect)

Philosophy: **Swiss/functionalist, dark-first, dense.** This is a local developer observability tool, not a marketing surface — restraint, one functional accent, hairline borders over shadows, flat status color as the only permitted "decoration." Explicitly avoiding the generic-AI cliché (purple gradients, Inter, soft glowing cards): the one accent is a technical cyan-blue, "thinking" violet is used only as an 8%-alpha wash + border stripe (never a gradient fill), and typography is IBM Plex (Sans + Mono pairing), not Inter.

**Deviation from skill defaults, stated explicitly:** this is a desktop-first tool (local Node server + browser, developer working at a workstation to watch their own agent sessions). Mobile breakpoints are out of scope for V1 — no phone-sized layout is planned, so the 16px-minimum-body / 44px-touch-target mobile rules are not applied. Base font size is 13px, matching dense developer tools (VS Code, Chrome DevTools), not the 16px web-content default. This is a deliberate scope choice, not an oversight, and should be revisited only if a mobile/tablet use case is ever requested.

Format: Tailwind 4.3 CSS-first (`@theme`), per phase-1 stack pin (`tailwindcss@4.3.2`).

```css
@import "tailwindcss";
@custom-variant dark (&:where([data-theme=dark], [data-theme=dark] *));

@theme {
  /* ---------- Color: dark (default) ---------- */
  --color-bg-primary:      #0b0e14;  /* page background — near-black, cool slate */
  --color-bg-secondary:    #12161f;  /* cards, panels, Inspector */
  --color-bg-tertiary:     #1a2030;  /* wells, inputs, code blocks */
  --color-bg-inverse:      #e6e9ef;

  --color-text-primary:    #e6e9ef;  /* off-white, not pure white */
  --color-text-secondary:  #9aa4b6;
  --color-text-tertiary:   #5b6478;  /* placeholder/disabled ONLY — see contrast note */
  --color-text-inverse:    #0b0e14;
  --color-text-link:       #6fb3ff;

  --color-border-primary:   #232a3b;
  --color-border-secondary: #1a2030;
  --color-border-focus:     #4da8ff;

  --color-accent-primary:        #3aa0ff;
  --color-accent-primary-hover:  #5cb2ff;
  --color-accent-primary-active: #1e8fe6;
  --color-accent-secondary:      #7d8598;

  --color-status-success: #3ecf8e;
  --color-status-warning: #e8b23d;
  --color-status-error:   #ff5c5c;
  --color-status-info:    #4da8ff;

  /* Data/event status — 5 states, distinct from generic semantic set above.
     "waiting" maps to Claude Code's own OTel span state `tool.blocked_on_user`
     (research-memo.md §1) — not an invented category. */
  --color-data-running: #4da8ff;
  --color-data-success: #3ecf8e;
  --color-data-failed:  #ff5c5c;
  --color-data-skipped: #7d8598;
  --color-data-waiting: #e8b23d;

  /* Lane tints — thinking vs. tool vs. text (plain assistant text = no tint, the unmarked case) */
  --color-lane-thinking-bg:     rgb(139 124 246 / 8%);
  --color-lane-thinking-border: rgb(139 124 246 / 50%);
  --color-lane-tool-bg:         rgb(77 168 255 / 7%);
  --color-lane-tool-border:     rgb(77 168 255 / 50%);

  --color-surface-overlay: rgb(11 14 20 / 70%);

  /* ---------- Spacing (4px base, dense) ---------- */
  --space-0:  0px;
  --space-1:  2px;
  --space-2:  4px;
  --space-3:  6px;
  --space-4:  8px;
  --space-5:  12px;
  --space-6:  16px;
  --space-7:  24px;
  --space-8:  32px;
  --space-9:  48px;
  --space-10: 64px;
  --space-11: 96px;
  --space-12: 128px;

  /* ---------- Typography ---------- */
  --font-family-display: "IBM Plex Sans", system-ui, sans-serif;
  --font-family-body:    "IBM Plex Sans", system-ui, sans-serif;
  --font-family-mono:    "IBM Plex Mono", ui-monospace, monospace; /* payloads, raw, code, timestamps, IDs */

  --font-size-xs:  11px; /* timestamps, seq numbers */
  --font-size-sm:  12px; /* badges, secondary labels */
  --font-size-base: 13px; /* default body + monospace payload text */
  --font-size-md:  14px; /* primary UI text */
  --font-size-lg:  16px; /* section headers */
  --font-size-xl:  20px; /* page titles */
  --font-size-2xl: 24px;
  --font-size-3xl: 32px;
  --font-size-4xl: 40px; /* rare — session-list hero counts only */

  --font-weight-normal:   400;
  --font-weight-medium:   500;
  --font-weight-semibold: 600;
  --font-weight-bold:     700;

  --line-height-tight:   1.2;  /* headings, badges */
  --line-height-normal:  1.5;  /* UI text */
  --line-height-relaxed: 1.7;  /* prose in Inspector/help copy */

  --letter-spacing-tight:  -0.01em; /* headings */
  --letter-spacing-normal: 0;
  --letter-spacing-wide:   0.05em;  /* all-caps status badges, THINKING/labels */

  /* ---------- Layout ---------- */
  --max-width-content: 720px;  /* prose/help text only */
  --max-width-wide:    1400px; /* AgentLanes slide-over cap on ultrawide */
  --max-width-page:    100%;   /* dashboard is edge-to-edge, not centered */

  --border-radius-sm:   3px;
  --border-radius-md:   6px;
  --border-radius-lg:   10px;
  --border-radius-full: 999px;

  --shadow-sm: 0 1px 2px rgb(0 0 0 / 40%);
  --shadow-md: 0 4px 12px rgb(0 0 0 / 45%);
  --shadow-lg: 0 12px 32px rgb(0 0 0 / 50%);
  --shadow-focus: 0 0 0 2px var(--color-bg-primary), 0 0 0 4px var(--color-border-focus);

  /* ---------- Motion ---------- */
  --duration-instant: 50ms;
  --duration-fast:    150ms; /* new-row insert fade — functional, no bounce */
  --duration-normal:  250ms;
  --duration-slow:    400ms;
  --duration-slower:  600ms;

  --easing-default: cubic-bezier(0.4, 0, 0.2, 1);
  --easing-in:      cubic-bezier(0.4, 0, 1, 1);
  --easing-out:     cubic-bezier(0, 0, 0.2, 1);
  /* no --easing-bounce token defined — deliberately: this is a Rams/Swiss-restraint
     tool, bounce easing has no place in a dense observability UI */

  /* ---------- Breakpoints (desktop-first; see deviation note above) ---------- */
  --breakpoint-lg:  1024px; /* minimum supported width */
  --breakpoint-xl:  1280px;
  --breakpoint-2xl: 1536px; /* AgentLanes slide-over gets more room */
}

@media (prefers-reduced-motion: reduce) {
  * { animation-duration: 0.01ms !important; transition-duration: 0.01ms !important; }
}
```

## Light mode (secondary — tool is dark-first, but not dark-only)

```css
[data-theme="light"] {
  --color-bg-primary:   #f7f8fa;
  --color-bg-secondary: #ffffff;
  --color-bg-tertiary:  #eef0f4;

  --color-text-primary:   #14171f;
  --color-text-secondary: #4a5265;
  --color-text-tertiary:  #7d8598;
  --color-text-link:      #1c6fd6;

  --color-border-primary:   #dde1e8;
  --color-border-secondary: #eef0f4;

  --color-accent-primary: #1c7ed6; /* darkened for AA on white */

  --color-data-running: #1c7ed6;
  --color-data-success: #1f9d5c;
  --color-data-failed:  #d63939;
  --color-data-skipped: #6b7385;
  --color-data-waiting: #b8790a;

  --shadow-sm: 0 1px 2px rgb(0 0 0 / 8%);
  --shadow-md: 0 4px 12px rgb(0 0 0 / 10%);
  --shadow-lg: 0 12px 32px rgb(0 0 0 / 12%);
}
```
Light-mode status hues are darkened versions of the dark-mode set (not simple inversion) to hold ≥4.5:1 on `#ffffff`/`#f7f8fa` — full recompute owed before ship if light mode is actually built for V1; dark is the shipping default and got the full contrast pass below.

## WCAG contrast — computed against `--color-bg-primary` (#0b0e14), dark mode

| Token | Hex | Contrast ratio | AA normal text (4.5:1)? |
|---|---|---|---|
| `--color-text-primary` | `#e6e9ef` | ~16:1 | ✓ (AAA too) |
| `--color-text-secondary` | `#9aa4b6` | ~7.7:1 | ✓ (AAA too) |
| `--color-text-tertiary` | `#5b6478` | ~3.3:1 | ✗ — **restricted to placeholder/disabled text only, never body copy**; passes AA-large (3:1) for ≥18px/bold use |
| `--color-text-link` | `#6fb3ff` | ~8.8:1 | ✓ |
| `--color-accent-primary` | `#3aa0ff` | ~7.0:1 | ✓ |
| `--color-data-running` | `#4da8ff` | ~7.7:1 | ✓ |
| `--color-data-success` | `#3ecf8e` | ~9.7:1 | ✓ |
| `--color-data-failed` | `#ff5c5c` | ~6.4:1 | ✓ |
| `--color-data-skipped` | `#7d8598` | ~5.2:1 | ✓ |
| `--color-data-waiting` | `#e8b23d` | ~10.0:1 | ✓ |

All 5 data-status colors clear AA comfortably — they double as both text and icon/dot fills without a second "readable" variant. `text-tertiary` is the one intentional exception, scoped narrowly (placeholder/disabled) so its sub-AA ratio never touches load-bearing content — status/thinking/tool distinction is never conveyed by color alone regardless (paired with icon/label chips per ux-plan.md (a)), so this isn't a colorblind-safety gap either.

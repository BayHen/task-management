# TaskFlow Design System

## Product direction

An expressive everyday workspace with a graphite navigation rail, a single vermilion accent family and clear, quiet content surfaces. Original linked-loop artwork represents people and plans coming together. Source of direction: the user's request for a livelier, less generic redesign using design-taste-frontend, interpreted for product UI rather than applying marketing layouts indiscriminately.

## Tokens

| Role              | Light   | Dark    |
| ----------------- | ------- | ------- |
| Canvas            | #f8f9fb | #191a20 |
| Surface           | #ffffff | #22232b |
| Primary text      | #24252b | #f3f2f6 |
| Secondary text    | #676b75 | #b2b3c1 |
| Borders           | #e7e8ed | #383944 |
| Button background | #bc3d29 | #c54730 |
| Accent text       | #9e321f | #ffae96 |
| Accent surface    | #fff0eb | #3b2827 |
| Sidebar           | #25262d | #121318 |

Auth poster: #ff8d73 base, #392923 primary text, #83281e large display accent; dark equivalents are #31221f, #ffd5c5 and #f08a6b. Button foreground is white in both themes. Use accent text tokens for small text instead of reusing button backgrounds.

## Typography and shape

Self-hosted Manrope Variable, 200–800, font-display swap, including Vietnamese glyphs. No remote font service at runtime. Body is 16px; dashboard labels and form controls use 12–14px according to hierarchy; small metadata 10–11px is secondary only. Inputs become 16px on phones to prevent browser auto-zoom. Display headings use tight letter spacing and generous line height for Vietnamese accents. Numerical data uses tabular numerals.

Spacing: 4/8/12/16/20/24/32/40px. Controls have 10px corners, panels 14–16px, auth poster 22px; avatars are circles. Elevation is limited to modal separation and the decorative empty-state paper object. Main data groups rely on spacing and structural dividers, not repeated nested cards.

## Layout and interactions

- Preserve routes /login, /register, /dashboard and the actual authentication protocol.
- Wide dashboard: 240px graphite navigation, personal greeting and compact linked-loop artwork, one statistics band, projects and activity/completion columns.
- Medium widths: compact 78px rail; tablet content collapses vertically.
- Phones: sticky 68px toolbar, expandable workspace menu with dismissible scrim and automatic close on section selection, two-column statistics, stacked content.
- Auth: a visual poster and a compact form; phone layout prioritizes the real form and brand identity. Name/workspace fields pair on desktop and stack on phones. Password visibility is a keyboard-accessible, localized toggle.
- Loading, errors, empty states, command search, notification shell, workspace selector, theme/language controls and logout remain available.
- All metrics are actual API values. Completion rate is derived from actual completed/total tasks; zero tasks show an honest fresh-start message. No fabricated tasks or demo charts in production UI.

## Motion and accessibility

Short 450ms content entrance and 750ms brand artwork entrance establish hierarchy; there is no continuous decorative motion. Only loading indicators loop while needed. Reduced motion disables animation and transitions. Visible focus, labels, localized icon names, native dialog keyboard behavior and semantic landmarks remain supported. Critical token contrast pairs were measured; full automated accessibility and cross-browser certification are not claimed.

## Implementation

Tailwind 4 with semantic CSS variables; existing shadcn-compatible Radix/CVA Button and Lucide family retained. TanStack Query owns server data, Zustand owns UI preferences, React Hook Form/Zod owns form input. Abstract artwork is a lightweight presentational component, not a fake product screenshot. Preferences currently reset on reload; access tokens must never be persisted in browser storage.

## Localization and documentation

Vietnamese default and English messages have matching typed keys. Labels for search, navigation, themes, password visibility and close controls are translated. Technical source/docs are English. See DESIGN_REDESIGN.md for the audit and rationale, DESIGN_VALIDATION.md for actual checks, and ROADMAP.md for future modules.

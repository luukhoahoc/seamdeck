---
name: Seamdeck
description: A working surface for reading why the code is the way it is.
colors:
  bg: "#ffffff"
  panel: "#f1f5f6"
  raised: "#f1f3f5"
  fg: "#1f2328"
  muted: "#5f6872"
  border: "#e5e8eb"
  border-strong: "#d1d7dd"
  accent: "#076860"
  accent-strong: "#085950"
  accent-soft: "#dcefeb"
  accent-fg: "#ffffff"
  ok: "#1a7f37"
  warn: "#9a6700"
  danger: "#cf222e"
  merged: "#8250df"
  bg-dark: "#11171d"
  panel-dark: "#0d1319"
  surface-dark: "#19222b"
  fg-dark: "#f7f8f8"
  muted-dark: "#a0afba"
  accent-dark: "#69dbc7"
  accent-soft-dark: "#153c3a"
typography:
  body:
    fontFamily: "IBM Plex Sans, Inter, system-ui, sans-serif"
    fontSize: "12.5px"
  label:
    fontFamily: "IBM Plex Sans, Inter, system-ui, sans-serif"
    fontSize: "12px"
  mono:
    fontFamily: "JetBrains Mono, ui-monospace, monospace"
    fontSize: "12px"
rounded:
  sm: "4px"
  control: "6px"
  md: "8px"
components:
  button:
    backgroundColor: "{colors.bg}"
    textColor: "{colors.fg}"
    rounded: "{rounded.control}"
    height: "28px"
    padding: "0 10px"
  button-primary:
    backgroundColor: "{colors.accent-strong}"
    textColor: "{colors.accent-fg}"
    rounded: "{rounded.control}"
---

# Review workspace

Use the working surface for evidence, not dashboard decoration. The left rail locates a saved view, the toolbar changes its scope, and the detail pane explains the selection. Keep host fonts and theme overrides. Use cool ink on paper or graphite, a teal selection edge, tabular counts, and monospace identifiers. Reserve red and amber for problems, never as the only cue. Counts in the topic queue are topics, not checks; a topic may need several actions. On a narrow surface stack each topic’s evidence under its title instead of hiding it. Keep search and risk independent from filters inside a check list.

## Colors

Neutral surfaces and one teal accent. Tokens live in `ui/src/styles.css` as `--sd-*`, and a host may override any of them.

- **Teal** (`accent`): selection, links between nodes, and primary actions.
- **Status** (`ok`, `warn`, `danger`, `merged`): status only.
- **Dark** steps surfaces by luminance with hairline borders. **Light** uses flat neutrals.

## Typography

The host font wins. Body text is compact (12px to 12.5px in the shipped UI). Identifiers, paths and command output use the mono stack. Counts use tabular numerals.

## Elevation & Depth

Flat. A single hairline shadow marks controls; a larger one is for menus and popovers only.

## Shapes

Controls 6px, panels 8px, small marks 4px. Pills are for small counters.

## Components

- **Button:** 28px high, 1px strong border, raised background on hover, half opacity when disabled.
- **Primary button:** teal fill, one per view.
- **Graph node:** an icon disc with its name beside it. The centre node is larger. Kind shows by shape and icon, not by colour alone: file (rounded square), decision (tinted circle), issue (circle), lesson (dashed circle).
- **Graph edge:** teal for a recorded link, grey for files changed together. Width grows with how often.

## Motion

Motion explains a relationship or a change of place. Nodes keep their position and slide when the centre changes, edges draw from the centre, and a route plays one hop at a time. Easing is `cubic-bezier(0.16, 1, 0.3, 1)`. Running dots can be paused, and `prefers-reduced-motion` removes movement while keeping every state.

This section and the two graph components come from the approved wireframe; they are not built yet.

## Do's and Don'ts

### Do:
- **Do** show a failed read as a failure with a way to retry.
- **Do** keep a list usable with a keyboard only.

### Don't:
- **Don't** use red or amber as the only cue.
- **Don't** let decoration compete with the evidence.

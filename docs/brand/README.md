# Brand

Source: Gemini, 2026-12-12, logo round 2 (`sd` puzzle monogram). Round 1 (cyan S in an indigo hexagon) was dropped. Adopted 2026-12-12 (`06-growth-roadmap.md` Q4). On 2026-12-30 the `d` got a yellow apricot blossom (hoa mai) in its counter, the signature all of Leo's projects share, and the icon got a tile. The letters did not change.

| File | What | Use |
|---|---|---|
| `reference.webp` | Gemini raster, 1024 px | Reference only. Its tagline has broken glyphs (`N` drawn as `n`, odd `W`, `&`) |
| `icon.svg` | Monogram and blossom on a Frost tile. Works on light and dark | 32 px and up: README, plugin cards, app icon, social card |
| `mark.svg` | Monogram and blossom, square, no tile, for light backgrounds | 32 px and up, where a tile does not fit |
| `mark-dark.svg` | Same, `s` in `#E6F2EC`, for dark backgrounds | Same, on dark |
| `lockup.svg` | Monogram + wordmark `seam`/`deck`, light | Wide headers |
| `lockup-dark.svg` | Same, dark | Wide headers on dark |
| `glyph.svg` | `sd` drawn by hand on a 16 px grid, no puzzle tab and no blossom (it would be about 2 px wide); follows `prefers-color-scheme` | 16 and 32 px only (other sizes land off-grid and blur) |

Where the glyph is used: web favicon (`ui/src/web/favicon.svg`), the app sidebar brand (`ui/src/app/Mark.tsx`, `s` = `--sd-fg`, `d` = `--sd-brand-d`), and the Codex rail and ••• menu (`hosts/codex/host.js`, monochrome `currentColor` with `d` at 60% opacity, pinned to 16 px). The Codex plugin card uses `hosts/codex/plugin/assets/` (`composer-icon.svg` = glyph, `logo.svg` and `logo-dark.svg` = `icon.svg`).

The SVGs are a vector trace of the Gemini raster: per colour, 3× upscale + blur + threshold, then `vtracer` (spline, cutout). Against the raster: RMSE 1.9% for the monogram and 2.5% for the wordmark. The tagline is **not** in the SVGs: write it as text, `THE WORK & INSIGHT DECK FOR CODING AGENTS`, caps, wide tracking.

## Concept

- `s` (dark) and `d` (mint) lock together with a jigsaw tab: the **seam**.
- The wordmark repeats the split: `seam` dark, `deck` mint.

- The blossom sits in the counter of `d`. It is its own group, `<g id="mai">`: delete it to get the plain mark.

## Palette (measured from the raster)

| Name | Hex | Role |
|---|---|---|
| Forest | `#25372B` | `s`, `seam`, tagline (light bg) |
| Mint | `#82BCA3` | `d`, `deck` |
| Frost | `#E6F2EC` | `s`, `seam` on dark bg (picked, not in the raster) |
| Apricot | `#F6B81A` | The blossom (picked, not in the raster) |
| Deep mint | `#4F9A78` | `d` in small icons on light bg (mint is only ~2.2:1 on white) |

## Checked (rsvg-convert, white and `#1E1E1E`)

- Lockups: aligned, nothing clipped, both readable.
- Mark at 64 px: clean, the puzzle tab reads. 32 px: `sd` reads, the tab is just a bump. 16 px: the `s` smears.
- Mint on white is about 2.2:1. That is fine at logo size but under the 3:1 non-text minimum for small icons.

## Not done

- Plugin card logo in Codex: the manifest points at the SVGs, but the card itself has not been seen (Codex reads it when it reinstalls the plugin).
- Sharper corners and cleaner joins (`m`, `k`, `a`). The trace rounds them slightly; you only notice above about 400 px.
- Social preview 1280×640.

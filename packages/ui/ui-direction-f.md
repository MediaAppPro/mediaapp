# UI direction F — "Living Surface" (approved by the owner, 2026-12-10)

This is the visual and motion specification for MediaApp. Everything in
`packages/ui` and every module page uses these tokens. No module defines its own
colours, radii, shadows, durations or easings.

Reference boards: Design canvas "MediaApp — visual directions", row F
(light/dark, English/Arabic).

## 1. Principles

1. Neutral surfaces. The accent colour appears in very few places per screen:
   the one thing that matters most now (one highlighted card, the "now" marker,
   the current column of a chart, the account avatar).
2. Workflow stages are shown by a small colour bar or icon colour, never by
   filling a whole block.
3. Surfaces are separated by a 1px inner light edge ("rim"), not by drop
   shadows. A drop shadow appears only while an element is lifted on hover.
4. Large radii, pill-shaped controls.
5. Motion is short, consistent and never decorative on its own. Every motion
   rule below is disabled under `prefers-reduced-motion: reduce`.
6. Logical properties only (already enforced by lint). The logo mark is never
   mirrored in RTL.

## 2. Colour tokens

| Token        | Light     | Dark      | Use                                      |
| ------------ | --------- | --------- | ---------------------------------------- |
| `shell`      | `#EFEEF1` | `#0A0A0B` | page background behind the main sheet    |
| `sheet`      | `#FFFFFF` | `#141416` | main content surface, active segment     |
| `well`       | `#F3F2F5` | `#1C1C20` | cards, buttons, segmented-control track  |
| `tint`       | `#F7F6F8` | `#1A1A1D` | row hover on the sheet                   |
| `block`      | `#EFEEF2` | `#232327` | timeline blocks, button hover, tag hover |
| `line`       | `#E6E4E9` | `#29292E` | hairlines between rows                   |
| `text`       | `#1B1A1E` | `#F2F1F4` | primary text                             |
| `text-muted` | `#5C5862` | `#A8A5AE` | secondary text                           |
| `strong`     | `#1B1A1E` | `#F2F1F4` | primary button, active rail item         |
| `on-strong`  | `#FFFFFF` | `#141416` | text/icon on `strong`                    |
| `dot-off`    | `#DDDBE1` | `#34343A` | empty dots in dot charts and counters    |
| `accent`     | `#00697D` | `#46C2D4` | see principle 1                          |
| `on-accent`  | `#FFFFFF` | `#06222A` | text/icon on `accent`                    |

Stage colours (bar or icon only):

| Stage   | Light     | Dark      |
| ------- | --------- | --------- |
| script  | `#6A4BE0` | `#A894FF` |
| shoot   | `#2F6BDB` | `#7FAEFF` |
| edit    | `#0E8C7F` | `#5FD3C4` |
| review  | `#A86F00` | `#F2C14E` |
| publish | `#C94A30` | `#FF9B85` |

Map these onto the shadcn theme variables (`--background`, `--card`,
`--primary`, `--muted`, `--border`, …) rather than adding a parallel system;
add extra variables only for tokens shadcn has no slot for (`well`, `tint`,
`block`, `rim`, stage colours).

Rim and lift:

- `rim` light: `inset 1px 1px 0 0 rgba(255,255,255,.95), inset -1px -1px 0 0 rgba(255,255,255,.55)`
- `rim` dark: `inset 1px 1px 0 0 rgba(255,255,255,.09), inset -1px -1px 0 0 rgba(255,255,255,.03)`
- `lift` light: `0 10px 28px -14px rgba(27,26,30,.28)`
- `lift` dark: `0 12px 30px -14px rgba(0,0,0,.7)`

## 3. Type, radius, size

- Fonts: Geist (Latin), IBM Plex Sans Arabic (Arabic). Weights 400/500/600.
  Self-host them; no runtime request to a font CDN.
- Sizes: 12 (meta), 13–14 (body, controls), 16 (card title), 26 (page title),
  44 (big number, weight 500, letter-spacing -0.02em).
- Digits are Latin (0-9) in both languages, everywhere: numbers, dates and
  times. Arabic text never switches to Arabic-Indic digits (٠-٩), whatever
  regional Arabic locale is in use (for example `ar-IQ` or `ar-SA`).
- Radius: sheet 28, card 20, row 16, timeline block 14, icon chip 12, logo tile
  16, controls and tags fully round.
- The logo mark is half the size of its tile.
- Minimum hit target 44×44. Small round buttons (32) are allowed only inside a
  card that is itself clickable.
- Layout: 12px shell padding, 72px icon rail, sheet padding 20/24, 12px gaps
  between cards, 16px between sections.

## 4. Motion tokens

| Token         | Value                            |
| ------------- | -------------------------------- |
| `ease-out`    | `cubic-bezier(.22, 1, .36, 1)`   |
| `ease-spring` | `cubic-bezier(.34, 1.3, .64, 1)` |
| `dur-fast`    | 150ms (press, scale)             |
| `dur-base`    | 200ms (colour, hover, lift)      |
| `dur-glide`   | 200ms (sliding indicator)        |
| `dur-enter`   | 500ms (page entrance)            |

## 5. Motion rules per element

| Element           | Hover                                                                                                                                       | Press                              |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------- |
| Pill button       | background `well` → `block`, `dur-base`                                                                                                     | move down 1px (100ms), icon to 90% |
| Round icon button | scale 1.1, `dur-fast`                                                                                                                       | scale .95                          |
| Rail item         | icon colour → `text`                                                                                                                        | scale .92                          |
| Card (clickable)  | move up 2px + `lift`, `dur-base`                                                                                                            | —                                  |
| Timeline block    | move up 2px + `lift`, `dur-base`                                                                                                            | —                                  |
| List row          | background → `tint` (on a card: → `sheet`); the hairline above it and the hairline of the next row fade out; tags inside go one step darker | —                                  |
| Dot chart column  | filled dots scale 1.2                                                                                                                       | —                                  |

- Hairlines fade out immediately on hover and fade back with a 150ms delay, so
  moving the pointer down a list does not flicker.
- Sliding indicator (tabs, segmented controls, icon rail): one element that
  moves and resizes to the active item with `dur-glide` + `ease-spring`.
  It must measure the active item (any number of items, any label length) and
  work in RTL. One shared implementation in `packages/ui`.
- Hover in tabs and segmented controls: one lighter background that appears
  under the pointer and follows it from item to item, `dur-fast` +
  `ease-out`. It lies under the sliding indicator and is not shown for a
  finger.
- Page tabs (`PageTabs`) stay in place while their pages change, so the
  indicator slides from the page being left to the one being opened. They are
  always one line. When they do not fit, the line scrolls: it fades at each
  end that has more, a round button there scrolls it for a mouse, and the
  current tab is brought into view. There is no overflow menu.
- Content that changes in place (a page under its tabs, a filtered list, a
  tab's panel): a cross-fade, `dur-fast` + `ease-out` (`CrossFade`). It never
  slides, and the new content is there and usable from the first moment.
- Page entrance: sections fade in and rise 12px, `dur-enter` + `ease-out`,
  staggered 55ms. Timeline blocks the same, 60ms stagger. Dots pop in
  (scale .4 → 1, 400ms, `ease-spring`, 18–40ms stagger). Runs once per page
  load, not on every data refresh.
- "Now" marker: line draws from top (600ms), dot has a slow ping (1.6s loop).
- Overlays (menu, dialog, popover, tooltip): fade + small scale/offset in,
  150–200ms `ease-out`; exit faster than enter.
- Rail item card (`HoverCard`): icon, title and one line on what the item is
  for. It opens 300ms after the pointer rests on the item or the keyboard
  reaches it, stays while the pointer is on the item or the card, and closes
  200ms after it left. No illustration.
- Focus: 2px `accent` outline, 2px offset, on every interactive element.

## 6. Sound

Not specified yet. Do not add sounds until the owner approves a sound set.

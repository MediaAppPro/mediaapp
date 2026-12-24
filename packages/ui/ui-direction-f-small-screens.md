# UI direction F — small screens (approved by the owner, 2026-12-12)

This extends `ui-direction-f.md`. Colours, type, radii, rim, motion tokens and
the "accent in very few places" principle are unchanged. This file says how
the same product is laid out on phones and tablets.

The spec was drawn from eight HTML mock-ups (390 × 844; light/English and
dark/Arabic for each of four screens), which are not kept in the repository.
`apps/web/layout.html` shows the pages as built, at any width.

## 1. Breakpoints

| Name  | Width         | Layout                                            |
| ----- | ------------- | ------------------------------------------------- |
| small | below 1024px  | the layout in this file: bottom bar, no side rail |
| large | 1024px and up | the desktop layout of `ui-direction-f.md`         |

- Phones and tablets both use the small layout. Tablets are not designed
  separately unless a serious problem shows up.
- From 768px, the small layout centres its content at a maximum width of
  720px, and card grids may use more columns (stat cards four across instead
  of two by two). Nothing else changes.
- Layout follows the viewport width only. Do not detect devices or touch.
- Every page must work from 320px wide with no horizontal page scroll.

## 2. Shell

- The icon rail is replaced by a floating bottom bar: a pill, 16px from the
  inline edges, 18px from the bottom plus the safe-area inset, with rim and a
  lift shadow.
- The bar has exactly four items, whatever modules are on: Home, Items,
  Inbox and "More" (#92, decision 6). Items is shown only to people who may
  read items; without it the bar has three. Inbox carries the unread count
  (nothing at 0, "99+" above 99) and opens the inbox page. Each item is an
  icon above a 11px label, at least 52px high. The active item uses the
  shared sliding indicator (`strong` fill).
- Module navigation entries are never in the bar. They are listed on the
  Home page and in the "More" sheet.
- "More" opens a bottom sheet with what the desktop account menu has and
  the destinations the bar has no room for, in this order: who is signed in
  (name, email, organization role); the modules' navigation entries, the
  profile and, for whoever is shown them, the settings; appearance and
  language, each a choice in its row; "Report a bug" and "Send feedback";
  "Sign out". The two feedback entries are always present, as on desktop.
- While a newer version of the app is ready, "More" carries a dot and its
  sheet starts with the "Update" row (#49). On desktop the same action is a
  round button in the rail, above the inbox.
- The page header is one row: logo tile (44px), page title (20px) with one
  muted line under it, and at most two round buttons. Page-level tabs go
  under it as a full-width segmented control, which scrolls sideways in one
  line when its tabs do not fit.
- Page padding is 16px. Scrolling content gets enough bottom padding to clear
  the bar, and fades out behind it.
- The logo mark is never mirrored in RTL; everything else mirrors.

## 3. Patterns

| Desktop                        | Small screens                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------------- |
| Side rail                      | Bottom bar + "More" sheet                                                                                           |
| Dropdown menu, popover, dialog | Bottom sheet (see below)                                                                                            |
| Table                          | List of rows: avatar or icon, two lines of text, one tag, one "more" button that opens the row's actions in a sheet |
| Row of four stat cards         | Two by two grid; four across from 768px                                                                             |
| People-by-hour timeline        | One row per person with a "day strip" (see below); details in a sheet                                               |
| Several header buttons         | One primary action, full width, near the bottom or directly under the header; the rest inside "More" or a sheet     |
| Hover states                   | None. Press states only                                                                                             |
| Tooltip, rail item card        | None. Every icon-only button has an accessible name, and bar items have visible labels                              |

### Bottom sheet

- Slides up from the bottom, `dur-enter` shortened to 420ms, `ease-out`; the
  scrim fades in over 250ms. Closes faster than it opens.
- Top corners 28px, a 40 × 5 grab handle, 16px inline padding, bottom padding
  of 22px plus the safe-area inset.
- Maximum height 90% of the viewport; its own content scrolls.
- Closes by the close button, by tapping the scrim, by Escape, and by dragging
  down. Focus is trapped while open and returns to the opener.
- One sheet at a time. A sheet never opens another sheet on top of itself;
  it replaces its content instead.

### Day strip

- A 10px high, fully rounded track that stands for the working day.
- One segment per task, placed by start and end time, filled with the task's
  stage colour.
- A 2px `accent` marker at the current time, slightly taller than the track.
- The strip is decorative for assistive technology: the row's text already
  says what the person is doing now, and the sheet lists the tasks with times.
- In RTL the day runs from right to left, like the desktop timeline.

## 4. Sizes

- Hit targets: at least 44 × 44. Round buttons 44, primary and secondary
  buttons 48 high, segmented-control items 44 high, list rows at least 64.
- Type: body 15, secondary 13, tags 12, bar labels 11, page title 20, sheet
  title 18, big number 30.
- Radius: cards 20, stat cards 18, grouped list blocks 18, task blocks 16,
  sheet top corners 28, controls fully round.
- Text inputs use a font size of at least 16px, so that iOS does not zoom the
  page on focus.

## 5. Motion and input

- The motion tokens are the desktop ones. Press: buttons move down 1px and
  scale to .98, round buttons and bar items scale to about .92.
- Page entrance is the same fade-and-rise, staggered.
- All of it is switched off under `prefers-reduced-motion: reduce`.
- No hover-only behaviour anywhere: anything a hover reveals on desktop must
  be reachable by a tap here.

## 6. What is not designed yet

- The "Timeline" tab on small screens (an hour-by-hour vertical view).
- Sign in, first-run setup and invitation pages: they are single-column forms
  already; they only need the sizes in section 4.

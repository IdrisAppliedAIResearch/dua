# Dua — Interaction Workflow

The complete state machine of a session. Nothing outside this document is user-visible.

## States

### CLOSED (resting state)
- Book lies on the desk, front cover up, centered. No UI. No page numbers, no buttons.
- Enter state: click cover · `Enter` · `Space`. Cover leaf turns once; book shifts to
  the open footprint and reveals the first page.

### VIEW (default reading state)
- Left = verso, right = recto, gutter shadow, faint folios at outer bottom corners.
- Navigation (invisible 50/50 screen zones — tap the left half of the screen
  to turn back, the right half to turn forward; works identically on phones):
  - `→` `Space` `PgDn` next · `←` `PgUp` previous · `End` last page · `Home`/`Esc` close the book
- Hover affordances (only on mouse devices while hovering the relevant object):
  - outer page corner lifts slightly = the turn direction hint
  - a page gains a faint pencil glyph in the outer margin
- On touch devices the pencil is always faintly visible and finger-sized; it is the
  way to edit on a phone (double-click-to-edit is mouse-only, so rapid page-turning
  taps never open the editor by accident).
- The blank final page carries a faint embossed seal with a **+**: click → edit the
  note at its end.
- Double-click any page's text → EDIT the note at that page (mouse only).
- `e` edits the note at the current page; `n` writes at the end of the note.
- `i` or the small-caps **Index** tab at the top opens the INDEX OVERLAY: one
  scrollable page listing the one note — its short label and page range; a row click
  travels to page one. A fixed bar at the bottom (always visible, not at the end of
  the list) holds a page-number field + **Go to page** for fast travel, ✕ to close,
  and a **+** button that opens the same note at its end.

### EDIT (the whole book is one note)
- The book does NOT jump: editing starts on the page the author is standing on, and
  the caret lands at the end of that page's last words. The whole note becomes
  editable at once — every paragraph on every page — so writing flows across pages
  like a Notes app. There are no per-entry boxes and no paragraph boxes; the page
  darkens a hair to signal editing, and the caret is the only focus mark.
  (Double-click first turns the page, so the pair's pre-click spread is restored
  before the editor opens.)
- Icon rail fades in on the page under the caret (bottom-outer corner on desktop,
  top-outer on phones where the keyboard covers the page bottom) — icons only:
  - ✓ **save** — collect the pages into one body; POST when the note is new, PUT when
    it exists; remove legacy extra rows; relayout; stay where the author stands;
    return to VIEW.
  - ✕ **cancel** — revert to the snapshot taken at enter; return to VIEW.
  - 🗑 **delete** — click arms the icon (it inverts); click again commits DELETE of
    the whole note, leaving the book empty. A stray click anywhere or `Esc` disarms.
- The Notes keys, everywhere in the book: **Enter** breaks a paragraph at the caret ·
  **Backspace** at a paragraph start joins it to the one above — across pages as
  readily as within one, because the page break is visual. An **empty tail** left by
  Enter, or an empty note opened by + / seal / `n`, is discarded by Backspace at its
  start, the way Notes drops an empty note — it never reaches the server. Deletes are
  decided after the browser has had its say (mid-word = the browser's delete; a press
  that changes nothing at a block edge = the Notes behavior), so the key never
  freezes on any browser.
- Typing: plain text; a blank line = new paragraph. There is no date line or title
  line in the note, so nothing dated is rendered or edited.
- `Ctrl/Cmd+S` save · `Esc` disarms first, then cancels · while editing, a tap on the
  face margins (outside the text column) turns the page and the caret follows; a tap
  inside the text column places the caret — on empty paper below the face's last
  words it goes to the end. `Ctrl+←/→` turns too.
- Growing text re-paginates LIVE while editing: after a short typing pause, anything
  that spills past a page's bottom moves onto the next page (new pages are created
  when the book runs out), and the book flips to keep the writing on screen. No save
  cycle is needed just to keep writing; the words themselves are never altered, only
  placed.

### Transitions
```
CLOSED ↔ VIEW; VIEW → EDIT(note) → VIEW
```
There is no separate draft state: + and `n` open the same note at its end. There is no
other mode, panel, dialog, toast or modal. Confirmations are icon-state changes, never
popups.

## Failure behavior
- Server down: dry ink blot at the book's fore-edge; a failed save leaves the edit
  open, and saving again retries. No error dialogs.
- Empty book: first content page shows a faint embossed seal inviting the first words
  (click the seal, or the **+** in the Index bar).
- Empty note: Backspace at its start discards it and returns to VIEW; saving empty
  text restores the snapshot instead of writing a row.

## Visual identity
- Deep emerald leather cover, blind-debossed double rule frame, letter-spaced
  serif title over the Arabic دعاء, gold eight-point star (rub el Hizb) ornament.
- Cream paper with subtle grain; deep pine desk; hairline gold folios and rules;
  deep-green hovers, garnet only for an armed delete.
- EB Garamond throughout; old-style figures for folios.
- Motion: one easing curve for all turns (cubic-bezier(.4,.05,.2,1), ~750ms);
  affordances fade 150–250ms. Nothing bounces. Timeless, not playful.

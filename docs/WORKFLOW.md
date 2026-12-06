# Dua — Interaction Workflow

The complete state machine of a session. Nothing outside this document is user-visible.

## States

### CLOSED (resting state)
- Book lies on the desk, front cover up, centered. No UI. No page numbers, no buttons.
- Enter state: click cover · `Enter` · `Space`. Cover leaf turns once; book shifts to
  the open footprint (centered spread) and reveals the first spread.

### VIEW (default reading state)
- Left = verso, right = recto, gutter shadow, faint folios at outer bottom corners.
- Navigation (invisible 50/50 screen zones — tap the left half of the screen
  to turn back, the right half to turn forward; works identically on phones):
  - `→` `Space` `PgDn` next · `←` `PgUp` previous · `End` last page · `Home`/`Esc` close the book
- Hover affordances (only on mouse devices, while hovering the relevant object):
  - outer page corner lifts slightly = the turn direction hint
  - an entry gains a faint pencil glyph in the outer margin
- On touch devices the pencil is always faintly visible and finger-sized; it is
  the way to edit on a phone (double-click-to-edit is mouse-only, so rapid
  page-turning taps never open the editor by accident).
- The blank final page carries a faint embossed seal with a **+**: click → NEW-ENTRY edit.
- Double-click an entry's text → EDIT that entry (mouse only).
- `e` edits the first entry visible on the current spread; `n` = new entry.
- `i` or the small-caps **Index** tab at the top opens the INDEX OVERLAY: one
  scrollable page (not a leaf) listing each entry's short name and page number;
  a row click travels to that entry; a fixed bar at the bottom (always visible,
  not at the end of the list) holds a page-number field + **Go to page** for
  fast travel, ✕ to close, and a **+** button that opens a draft at the very
  end of the book.

### EDIT (the whole book is one note)
- The book does NOT jump: editing starts on the page the author is standing
  on, and the caret lands at the end of that page's last words. The whole book
  becomes editable at once — every entry's paragraphs, every page — so writing
  flows across entries and pages like a Notes app; there are no per-entry boxes.
  (Double-click first turns the page, so the pair's pre-click spread is
  restored before the editor opens.) The paper darkens a hair to signal it, and
  only the paragraph holding the caret is tinted.
- Icon rail fades in on the page under the caret (top-outer corner and larger
  on touch devices, where the keyboard covers the page bottom) — icons only:
  - ✓ **save** — POST new / PUT changed / DELETE absorbed; relayout; stay where
    the author stands; return to VIEW. Entries nobody touched are never re-sent.
  - ✕ **cancel** — revert to the snapshot taken at enter; return to VIEW
  - 🗑 **delete** — click arms the icon (it inverts); click again commits DELETE
    of the entry the caret stands in; a stray click anywhere or `Esc` disarms first
- The Notes keys, everywhere in the book: **Enter** breaks a paragraph at the
  caret · **Backspace** at a paragraph start joins it to the one above — across
  pages as readily as within one, because the page break is visual · at an
  **entry boundary** the same press merges the lower entry into the one above —
  a saved entry arms first (garnet), the second press commits, and the save
  writes the merged words into one entry and deletes the absorbed one · an
  **empty draft** (+ / seal / `n`) is discarded by Backspace at its start, the
  way Notes drops an empty note — it never reaches the server. Deletes are
  decided after the browser has had its say (mid-word = the browser's delete; a
  press that changes nothing at a block edge = the Notes behavior), so the key
  never freezes on any browser.
- Typing: plain text; blank line = new paragraph; a dated entry's date line is also editable
  (click on it) so a late entry can be backdated; undated entries show no date line.
- `Ctrl/Cmd+S` save · `Esc` disarms first, then cancels · while editing, a tap on
  the face margins (outside the text column) turns the page and the caret follows;
  a tap inside the text column places the caret — on empty paper below the face's
  last words it goes to the end. `Ctrl+←/→` turns too.
- Growing text re-paginates LIVE while editing: after a short typing pause,
  anything that spills past a page's bottom moves onto the next page (new pages
  are created when the book runs out), and the book flips to keep the writing on
  screen. No save cycle is needed just to keep writing; the words themselves are
  never altered, only placed.

### Transitions
```
CLOSED ↔ VIEW; VIEW → EDIT(book) → VIEW; VIEW → EDIT(new draft) → VIEW
(first save persists; an empty draft never does)
```
There is no other mode, panel, dialog, toast or modal. Confirmations are
icon-state changes, never popups.

## Failure behavior
- Server down: dry ink blot at the book's fore-edge; saves queue in memory and retry
  on next save attempt; no error dialogs.
- Empty book: first content page shows a faint embossed seal inviting a first entry
  (click the seal, or the **+** in the Index bar).

## Visual identity
- Deep emerald leather cover, blind-debossed double rule frame, letter-spaced
  serif title over the Arabic دعاء, gold eight-point star (rub el Hizb) ornament.
- Cream paper with subtle grain; deep pine desk; hairline gold folios and
  rules; deep-green date lines and hovers, garnet only for an armed delete.
- EB Garamond throughout; old-style figures for folios and dates.
- Motion: one easing curve for all turns (cubic-bezier(.4,.05,.2,1), ~750ms);
  affordances fade 150–250ms. Nothing bounces. Timeless, not playful.

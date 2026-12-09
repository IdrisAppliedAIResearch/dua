# Dua — Architecture

A private book of dua that behaves like a physical book. This document is the foundation;
code must not diverge from it without updating it.

## Design principles

1. **Local-first & durable.** One SQLite file, one JSON export endpoint. No accounts,
   no network dependencies, no build step. The app must still open in ten years with
   `python main.py`.
2. **The book is the interface.** Cover, leaves, gutters, folios, and a blank
   final page carrying a faint seal.
   Every affordance is *diegetic* — part of the book (corners, page seal, margin pencil),
   plus one labeled + button inside the Index bar. Default view mode shows zero UI chrome.
3. **Icons, not words.** Nowhere in the book is a control labeled with text.
   The Index overlay is the one exception: its bottom bar labels **Go to page**
   and ✕ beside the bare **+** (write at the end of the note).
4. **Two modes only.** `view` (clean, canonical) and `edit` (temporary, in-place).
   There is no third "management" surface — you edit the book itself.

## Stack

| Layer | Choice | Why |
|---|---|---|
| Server | FastAPI + uvicorn (stdlib `sqlite3`, no ORM) | minimal deps, stable API surface |
| Client | Vanilla ES modules, no framework, no bundler | longevity, zero build |
| Typesetting | Self-written pagination engine | flow text into fixed book pages |
| Turn animation | CSS 3D transforms on leaf elements | hardware accelerated, no lib |
| Fonts | Locally vendored EB Garamond woff2 + serif system fallback | offline timelessness |

## Directory layout

```
dua/
  main.py               entry point: starts uvicorn, opens browser
  dua/
    __init__.py
    app.py              FastAPI factory: REST API + /media route + static mount
    store.py            sqlite repository (schema, CRUD, export, picture bytes)
    media_add.py        CLI: put picture files into a running app over HTTP
  web/
    index.html          single page shell
    css/dua.css design system + book geometry + mode states
    js/main.js          boot: wires modules together
    js/api.js           fetch wrapper (only network code)
    js/state.js         one-note store and mode state machine
    js/layout.js        pagination engine (one note body -> pages)
    js/book.js          leaf/spread model + turn animation + navigation
    js/editor.js       note-level continuous editing: caret, Notes keys, rail
    fonts/              vendored woff2 + fonts.css
  data/                 dua.db — tracked, and it IS the book: one file holding the
                        note's words and, in a media table, its pictures
  tests/test_api.py     CRUD workflow tests (pytest)
  tests/test_media.py   picture storage + media-line round-trip tests (pytest)
  qa/shot.mjs           headless-Chrome screenshot tool (raw CDP)
  qa/workflow.mjs       scripted end-to-end user-workflow test (raw CDP)
  docs/ARCHITECTURE.md  this file
  docs/WORKFLOW.md      mode/interaction state machine, keyboard map
```

## Data model

Two tables in one file: the words as text, the pictures as bytes. The book of dua is
**one note**. Its words live in one `entries` row; the client never treats rows as
separate articles, pages, or boxes. Rows left over from older versions are folded
into one body at boot, and the next save writes that body into the first row and
removes the others. Date and title columns remain for compatibility but are not
rendered on the page.

```sql
entries(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  date TEXT,                     -- legacy datum, not rendered by the one-note book
  title TEXT NOT NULL DEFAULT '',-- legacy metadata, not rendered
  name TEXT NOT NULL DEFAULT '', -- legacy short label, not rendered
  body TEXT NOT NULL,            -- plain text; paragraphs separated by \n\n
  created_at TEXT NOT NULL,      -- ISO-8601 UTC
  updated_at TEXT NOT NULL       -- ISO-8601 UTC
)

media(
  name TEXT PRIMARY KEY,         -- what a body line names: "01-IMG_1578.jpg". A key,
                                 -- never a path — there is no directory to traverse
  mime TEXT NOT NULL,            -- from the name's extension, never sniffed from bytes
  bytes BLOB NOT NULL,           -- the picture itself, in this file, beside the words
  sha256 TEXT NOT NULL,          -- the ETag for /media/<name>
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)
```

No rich text, no markdown: plain text is the most durable format. Paragraphs = blank
lines. The client renders them typographically; the server never interprets them.

**The one extension: an embedded picture is a paragraph that names a picture.** A body
paragraph whose entire text matches `media/<name>.<jpg|jpeg|png|webp|gif>` (letter or
digit first, no leading path, no spaces around it) is stored as that exact line and
rendered as the picture instead of as words. Nothing else about the format changes:

- The API and the export still carry plain text. The line *is* the reference, so a
  backup of the SQLite file or an `/api/export` JSON still says which picture belongs
  where — even if the picture itself is gone.
- The bytes live in a `media` table **in the same database file** as the entries:
  `name` (primary key, and the only thing a body line names), `mime`, `bytes`,
  `sha256`, `created_at`, `updated_at`. There is no picture folder to keep in step
  with the book, so the `.db` file *is* the whole book — what gets shipped to the
  deployment host, what a backup restores, what an export of the words does not
  have to carry.
  `python -m dua.media_add FILE…` puts pictures in over HTTP, so the app stays the
  only writer of its own database. The words in a picture stay inside the picture:
  there is no alt text, because a caption field would be a second place the author's
  words could drift.
- `/media/<name>` is a route, not a static mount: it looks the name up and answers
  with the stored bytes, the stored mime, an `ETag` of the `sha256` and
  `Cache-Control: no-cache` (honouring `If-None-Match`). A name is a table key and
  never a path, so there is no directory to traverse; an unknown name is a plain 404
  and the client turns that back into the line it came from.
- Type comes from the name, never sniffed from the bytes, and only what a browser can
  decode is accepted: `.jpg .jpeg .png .webp .gif`. An iPhone `.heic` must be
  re-encoded first; the layout then scales whatever arrives.
- The server never rewrites or validates these lines — it has no idea they are
  special. Only `layout.js` recognizes them (`MEDIA_RE`). Anything that merely *looks*
  like a marker — `media/x.jpg extra words`, `Media/x.jpg`, a nested path — stays an
  ordinary line of text.

**Committing the database file.** The store runs in WAL mode, so the newest bytes —
after `media_add`, sometimes every picture in the book — can be sitting in
`dua.db-wal` while `dua.db` itself is still the old, smaller file. SQLite folds them
back on its own once the last connection closes, but `git add data/dua.db` reads the
main file at whatever instant it is asked to. Checkpoint first, then look at the size
before trusting the commit: a book with eleven pictures in it is not 32 KiB.

```
python -c "import sqlite3; print(sqlite3.connect('data/dua.db').execute('pragma wal_checkpoint(TRUNCATE)').fetchone())"
```

### REST surface (`/api`)

| Method | Path | Behavior |
|---|---|---|
| GET | `/api/entries` | all entries ordered by `(undated first,) date, id` |
| POST | `/api/entries` | `{date?, title?, name?, body}` → 201 + created entry |
| GET | `/api/entries/{id}` | 200 or 404 |
| PUT | `/api/entries/{id}` | full update `{date?, title?, name?, body}`; `name` or `date` omitted = keep stored one |
| DELETE | `/api/entries/{id}` | 204 or 404 |
| GET | `/api/export` | versioned JSON snapshot (Content-Disposition download) |
| GET | `/api/media` | every picture's `name, mime, bytes, sha256, created_at, updated_at` — never the bytes |
| POST | `/api/media` | `{name, data_b64}` → 201, or 200 if that name already existed (its bytes are replaced); 422 for a bad name or type |
| GET | `/api/media/{name}` | one picture's metadata, 200 or 404 |
| DELETE | `/api/media/{name}` | 204 or 404; bodies naming it are left exactly as they are |

Validation: `date`, if present, must parse as `YYYY-MM-DD`; on POST a missing/`null`
date makes the entry undated (on PUT, omitting `date` keeps the stored one);
`body` must be non-empty; the client never saves an empty note, so empty
client-side state never reaches the server as a row.
Errors: 422 invalid payload, 404 unknown id. Last-write-wins on conflict (single user).

`store.py` is a plain class with WAL mode and a short busy timeout; `app.py` owns the
connection lifecycle. FastAPI runs the sync endpoints on its threadpool, so every
store operation is serialized behind one reentrant lock (the single shared
connection is never touched concurrently). Unexpected exceptions return an opaque
500 and are logged with traceback on the server. Everything else talks HTTP.

Runtime config is env-only: `DUA_PORT` (8644), `DUA_HOST`
(127.0.0.1), `DUA_DB` (data/dua.db).

Outside `/api` there is one static mount, `/` (the `web/` shell), plus the
`/media/<name>` route described above. A middleware sets `Cache-Control`:
`no-store` on `/api/` **and on the shell** (`/`, `*.html`), `no-cache` on `/js/`
and `/css/`, and `no-cache` + `ETag` on a picture. That is not tidiness. A cached
`index.html` pins last week's JavaScript, and last week's JavaScript renders a
picture line as a sentence. The shell is `no-store` rather than `no-cache`
because a copy saved before any freshness header existed is governed purely by
browser heuristics — Safari took a six-day-old shell as fresh for hours and asked
the server for nothing in that window, so a header added later could not reach
it. A picture is the one response worth keeping in the browser: it revalidates by
`sha256` and answers 304 instead of arriving again at a hundred kilobytes.

## Client model — codex terminology

- **face** — one printed side of paper (a page).
- **leaf** — a physical sheet with a front and back face; the unit that turns.
- **spread** — what the eye sees: two facing leaves' inner faces, or the closed cover.
- **folio** — page number printed in the outer bottom corner.

Face sequence: `F0` front cover → `F1` endpaper/inside cover → `F2..Fn-1` content
pages → `Fn` colophon page → `Fn+1` rear endpaper → back cover (static).
Leaf *j* carries faces `F(2j)` (front) and `F(2j+1)` (back).

`spread s` (s ≥ 1) shows left face `F(2s-1)` and right face `F(2s)`; `spread 0` is
the closed book (only `F0`, centered). Turns animate leaf `s` rotating −180° about
the spine (its left edge); CSS `backface-visibility` swaps front/back automatically.
In single-page mode (< 900px) the container is one page wide and only recto faces
are rendered.

### Layout engine (`layout.js`)

The book is read and edited as **one continuous note**: the body flows across pages
wherever the column fills, and a page break is visual — never a wall for the editor
(a paragraph that starts a new page still joins the one above on Backspace). There is
no chapter-style entry layout; one body is split into paragraphs once, then filled.

| Paragraph | Routine | Split rule |
|---|---|---|
| prose | `fillProse` | binary-search the largest **word** prefix that fits; the remainder carries to the next page |
| contains a newline (a stanza / hard-broken line) | `fillStanza` | **line-atomic**: whole lines only, never mid-line |
| `media/<file>` | `fillImage` | **block-atomic**: a picture never splits; if it does not fit, it moves whole |

Heights are measured, not estimated: `blockHeight()` renders into the offscreen
`#measure` with identical typography and asks for its height. Output is an ordered
array of page descriptors `{ paras[], cont }` consumed by `book.js`; **`cont` is the
seam marker** — one space when a prose section was cut mid-sentence, one newline when
a stanza was cut mid-stanza, absent when this page starts a new section. `cont` is
what lets the editor tell "this page starts a new paragraph" apart from "this page
continues the paragraph above", which is a distinction the *stored text* has to
survive. The empty book is not a page of empty words; it renders the faint seal.

Re-layout triggers: body mutations, window resize (debounced), font load, and — for
pictures — the arrival of a real `naturalWidth/naturalHeight` (the aspect-ratio cache
bumps an `aspectEpoch`, debounced re-paginate), because a picture's height is not
knowable before it loads. Layout is memoized per `colW x colH x aspectEpoch` and
validated by the body signature.
Folios and pagination are pure functions of the one body — the server never knows
about pages.

### The body is invariant

The author's words are devotional text: a save must keep them **word for word**, and
an edit that only changes one line must not rewrite words or turn another page seam
into a paragraph break. Paragraph-edge whitespace is normalized by the editor so an
empty tail can be dropped, but the words themselves are never reformatted.
Three rules keep that true, all guarded by tests:

1. **A page seam is not a paragraph break.** `editor.collectBody()` reads the faces
   back into body text. Where two faces continue one section (the `cont` marker above),
   the separator is restored from `data-cont` (space or newline), *not* from the blank
   line that visually separates paragraphs — otherwise merely opening and saving a long
   note would weld or split sections at wherever the last window size happened to cut.
   Guarded by `qa/workflow.mjs` (the page seams restore the author's text).
2. **Never use `innerText` to read a page back.** Off-screen faces are `display:none`,
   where `innerText` silently drops every hard line break. `paraText()` walks child
   nodes instead (text, `BR`, block elements) so a stanza on page nine survives the
   same as one on page one.
3. **Save writes the one body, from the words on the page.** Reflow keeps the in-memory
   body current while typing, so the save collects the faces and writes the result to
   the note's one row (POST when new, PUT when it exists). Any legacy extra rows are
   removed after that write. An empty result never writes; it restores the snapshot
   taken at enter. A failed save leaves the edit open and marks the book offline, so a
   retry is possible; it never silently destroys the words already on the page.

### State machine (`state.js`)

```
CLOSED ──open──▶ VIEW ──⌁ pencil / dbl-click / `e`──▶ EDIT(note)
   ▲               ▲  ◀──⌁ save/cancel──┘
   └──close────────┘
          └── Index + / page seal + / `n` ──▶ EDIT(note) at its end
```

Any single mutation, then exactly one of save / cancel, before another. There is no
separate draft object: `+` and `n` open the same note at its end. An empty note or an
empty tail is never saved; it is discarded like an empty Notes note.

### Rendering & interaction (`book.js`, `editor.js`)

- DOM built per spread from the pages computed for the one body (a book of years
  stays in the low hundreds of faces; no windowing needed). Turn animation rotates
  whole leaf elements.
- View mode: double-click any page's text → EDIT the note at that page. Hover reveals
  a faint margin pencil beside the page (click = same as double-click). Hovering the
  outer page corner lifts a subtle curl; clicking the corner (or right/left half,
  arrow keys) turns a leaf. Write at the end via the **+** button in the Index
  overlay's bottom bar, or the faint seal on the blank final page — always at the
  end of the same note.
- Edit mode is **note-level**: the whole note becomes one continuous editable flow —
  every paragraph on every page gains `contenteditable` at once, and the caret moves
  across pages like a Notes app. There are no per-entry boxes and no paragraph boxes.
  A vertical icon rail fades in on the page under the caret (bottom on desktop; top
  on phones where the keyboard covers the page bottom): ✓ save · ✕ cancel ·
  🗑 delete (two-step: first click arms the icon, second click commits; delete removes
  the whole note, leaving the book empty). Ctrl/Cmd+S saves. Esc disarms whatever is
  armed, else cancels (reverts to the snapshot taken at enter).
- The Notes keys, book-wide: Enter breaks a paragraph at the caret; Backspace at a
  paragraph start joins it to the one above — across pages as readily as within one,
  because the page break is visual. An empty tail or an empty note is discarded by
  Backspace at its start, the way Notes drops an empty note. Deletes are decided
  **after the browser has had its say**: a mid-word press is the browser's delete and
  is kept; a press that changes nothing at a block edge — where a browser cannot reach
  across — is the signal to apply the Notes behavior. Nothing guesses the caret's
  position up front, so the key behaves the same on every browser.
- Save collects the pages into the one body and writes it to the note's row (POST
  when new, PUT when it exists); legacy extra rows are removed after the write. An
  empty result restores the snapshot and writes nothing. A failed save leaves the
  edit open and marks the book offline; retrying writes again.
- Pictures in edit mode are stones, not text: the `<img>` block is
  `contenteditable=false` and unmarked, so the caret flows around it. Two gestures
  remove one, both two-step: Backspace/Delete at the edge of the text beside it
  arms it, and a second press removes the marker line — or, when a picture has no
  text beside it (a run of them, one after another, which is how the author keeps
  hers), a click arms it and the next delete key commits. The click is consumed by
  the editor so it cannot also turn the page. Either way only the line leaves the
  body; the picture in the database is never touched — deleting a picture is its own
  deliberate call (`DELETE /api/media/{name}`). That second gesture exists because a
  `contenteditable=false` island produces no `beforeinput` of its own, so the
  delete key for an armed picture is listened for on the document, not the page.
  A `media/…` line whose picture is not in the database renders as its own text, so
  the reference stays visible and editable rather than showing a broken-image glyph.
- Keyboard: `→`/`Space`/`PgDn` next · `←`/`PgUp` prev · `Home` close (to cover,
  from first spread) · `End` last page · `Enter`/`Space` on cover opens · `e` edit
  the note at the current page · `n` write at the end.

### Permanence & failure

- If the API is unreachable the book renders from cached in-memory data and shows a
  dry-ink blot in the corner (only then — silence in the happy path).
- Export endpoint guarantees the dua outlive this codebase.

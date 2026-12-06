// INVARIANT: entry text is the author's, verbatim. Nothing here may rewrite,
// correct, or reformat a saved entry's words — only the author's own edits change them.
//
// THE BOOK IS ONE NOTE. Editing is book-level: every entry's text is one
// continuous editable flow, typed into like a Notes app. There are no per-entry
// islands: Enter breaks a paragraph, Backspace at a paragraph start joins it to
// the one above — across pages, and across entry boundaries too (a saved entry
// met with Backspace at its start is armed first, then merged into the entry
// above on the second press, exactly the two-step language the trash and the
// pictures use). An empty draft — the + button's — is not a box: Backspace at
// its start discards it, the way Notes drops an empty note.
import { state, sortEntries, findEntry } from "./state.js?v=20261205a";
import { api } from "./api.js?v=20261205a";
import { todayISO, parseDay, mediaSrc } from "./layout.js?v=20261205a";
import { book } from "./book.js?v=20261205a";

function svg(paths) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

const ICONS = {
  check: svg('<path d="M4 12.5l5 5L20 6.5"/>'),
  cross: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  trash: svg('<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 11v5.5M13.5 11v5.5"/>'),
};

let tempId = 1_000_000_000_000;

// build stamp: the Index bar shows it, so a stale tab can be told apart from
// a fresh one without opening a debugger
export const EDITOR_BUILD = "20261206b";

// every rendered paragraph in the book, in reading order (dormant faces are
// display:none but still in the DOM in order)
function bookParagraphs() {
  return [...book.el.querySelectorAll(".entry")].flatMap((a) => [
    ...a.querySelectorAll("p"),
  ]);
}

function articlesOf(id) {
  return [...book.el.querySelectorAll(`.entry[data-id="${id}"]`)];
}

export const editor = {
  active: null, // { snap: deep copy of entries at enter, absorbed: [saved ids to DELETE on save] }
  hooks: null,
  delTimer: null,
  mediaTimer: null,
  reflowTimer: null,
  mergeTimer: null,
  armedMerge: null, // id of the entry whose boundary merge is armed
  suppressChar: false,

  init(hooks) {
    this.hooks = hooks;
    // typing that spills past the bottom of a page re-paginates the book live:
    // the continuation appears on the next leaf and the book follows the
    // caret, so writing continues across pages without saving
    book.el.addEventListener("input", () => {
      if (this.active) {
        this.disarmMerge();
        this.scheduleReflow();
      }
    });
    // iOS reports a collapsed caret's container inconsistently enough that
    // reading it at event time can come back empty; remember the last
    // editable paragraph the selection actually rested in and fall back to it
    document.addEventListener("selectionchange", () => {
      if (!this.active) {
        this.lastCaretP = null;
        return;
      }
      const sel = window.getSelection();
      if (!sel.rangeCount) return;
      const node = sel.focusNode || sel.anchorNode;
      if (!node) return;
      const host = node.nodeType === 3 ? node.parentElement : node;
      const p = host && host.closest ? host.closest("p") : null;
      if (p && p.isContentEditable && p.closest(".entry")) this.lastCaretP = p;
    });
    // The Notes keys, book-wide — decided AFTER the browser has had its say.
    // A delete press is handed to the browser first: mid-word it deletes a
    // letter and we keep that answer. At a block edge — where a browser cannot
    // reach across — it changes nothing, and that silence is our signal to
    // apply the Notes behavior ourselves. Deciding afterward, from the DOM
    // rather than from the selection, is the only version that behaves the
    // same everywhere: Safari reports a collapsed caret differently enough
    // that guessing the edge up front freezes the key on phones.
    book.el.addEventListener("beforeinput", (ev) => {
      if (!this.active || ev.isComposing) return;
      const back = ev.inputType === "deleteContentBackward";
      const fwd = ev.inputType === "deleteContentForward";
      if (!back && !fwd) return;
      let p = this.caretParagraph();
      if (!p && this.lastCaretP && this.lastCaretP.isConnected && this.lastCaretP.isContentEditable) {
        p = this.lastCaretP;
      }
      if (!p) return;
      const before = this.collectAll();
      setTimeout(() => this.afterDelete(back, p, before), 0);
    });
    // Clicking a picture is how you reach one that has no text beside it (a
    // run of them, laid out one after another): the block arms, and the next
    // delete key removes its line. The click is consumed here so it cannot
    // also turn the page. Any other click disarms pictures and armed merges.
    book.el.addEventListener(
      "click",
      (ev) => {
        if (!this.active) return;
        const t = ev.target && ev.target.closest ? ev.target : null;
        const media = t && t.closest ? t.closest(".e-media") : null;
        if (!media) {
          this.disarmMedia();
          this.disarmMerge();
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        // the click consumes the caret: arming a picture is a gesture on the
        // block, not on the text — the delete key that follows belongs to the
        // armed block, never to a paragraph
        const sel = window.getSelection();
        sel.removeAllRanges();
        this.armMedia(media);
      },
      true
    );
    // A picture armed by that click takes the next delete key. This has to sit
    // on the document: clicking a picture leaves the caret outside every
    // editable host, and a delete key with no editable focus never produces a
    // beforeinput for the page to intercept. The caret path (a picture next to
    // text) is excluded below so the two never both act on one keypress.
    document.addEventListener("keydown", (ev) => {
      if (!this.active || (ev.key !== "Backspace" && ev.key !== "Delete")) return;
      const armed = book.el.querySelector(".e-media.armed");
      if (!armed || this.caretParagraph()) return;
      ev.preventDefault();
      this.commitMediaDelete(armed, ev.key === "Backspace");
    });
    // Enter is the author's blank line: it splits the paragraph right at the
    // caret so a Notes-style gap opens there, and the caret moves to the new
    // line. Shift+Enter stays the literal hard break inside a paragraph.
    book.el.addEventListener("keydown", (ev) => {
      if (!this.active || ev.key !== "Enter" || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
      const p = this.caretParagraph();
      if (p) {
        ev.preventDefault();
        this.splitSection(p);
        return;
      }
      const t = ev.target && ev.target.closest ? ev.target : null;
      const head = t && t.closest ? t.closest(".e-title,.e-date") : null;
      if (head) {
        // Enter never writes a newline into the header: from the title it
        // moves the caret into the body, on the date it does nothing
        ev.preventDefault();
        if (head.classList.contains("e-title")) {
          const art = head.closest(".entry");
          const first = art && art.querySelector("p");
          if (first) this.setCaretIn(first, 0);
        }
      }
    });
    // iOS and some IMEs deliver Enter as a paragraph-insert input rather
    // than a handled keypress — same blank-line semantics
    book.el.addEventListener("beforeinput", (ev) => {
      if (!this.active || ev.inputType !== "insertParagraph") return;
      const p = this.caretParagraph();
      if (!p) return;
      ev.preventDefault();
      this.splitSection(p);
    });
  },

  // After a delete press has had the browser's say: if the DOM changed, the
  // browser was right and we keep its answer. If it changed nothing, the caret
  // stood at a block edge — where a browser cannot reach across — and the
  // Notes behavior applies. Decided from the DOM, never from the selection's
  // shape, so every browser gets the same key.
  afterDelete(back, p, before) {
    if (!this.active || !p.isConnected) return;
    const after = this.collectAll();
    if (before.size !== after.size) return;
    for (const [id, b] of after) {
      const a = before.get(id);
      if (!a || a.body !== b.body || a.title !== b.title) return; // native delete: keep it
    }
    this.edgeBehavior(back, p);
  },

  // The Notes behavior at a block edge: a page seam is not a paragraph break
  // (merging would weld two words together across the turn); an empty draft
  // goes away; an entry boundary arms and then merges; a picture beside the
  // edge is armed on the same two-step terms; otherwise the paragraphs join —
  // across pages as readily as within one, because the page break is visual.
  edgeBehavior(back, p) {
    const paras = bookParagraphs();
    const idx = paras.indexOf(p);
    if (idx < 0) return;
    const other = back ? paras[idx - 1] : paras[idx + 1];
    const seam = back ? p : other;
    if (seam && seam.dataset && seam.dataset.cont !== undefined) return;
    if (!other) {
      if (back) this.discardIfEmptyDraft(p);
      return;
    }
    const art = p.closest(".entry");
    const otherArt = other.closest(".entry");
    const pEntry = art && findEntry(Number(art.dataset.id));
    const otherEntry = otherArt && findEntry(Number(otherArt.dataset.id));
    // a draft's edge is immediate: its words join the flow above, or the empty
    // draft goes away — exactly one side being a draft is the test
    const pIsDraft = !!(pEntry && pEntry.draft);
    const otherIsDraft = !!(otherEntry && otherEntry.draft);
    if (pIsDraft !== otherIsDraft) {
      const draft = pEntry && pEntry.draft ? pEntry : otherEntry;
      const absorber = draft === pEntry ? otherEntry : pEntry;
      const collected = this.collectEntry(draft.id);
      if (!(collected.body || "").trim()) this.discardDraft(draft);
      else if (absorber) this.commitMerge(draft, absorber);
      return;
    }
    // an entry boundary: the lower entry merges into the one above, saved
    // entries armed first — a stray press never eats a chapter
    if (pEntry && otherEntry && pEntry.id !== otherEntry.id) {
      const absorbed = back ? pEntry : otherEntry;
      const absorber = back ? otherEntry : pEntry;
      if (this.armedMerge === absorbed.id && this.armedMergeEl && this.armedMergeEl.isConnected) {
        this.commitMerge(absorbed, absorber);
      } else {
        this.armMerge(absorbed, back ? p : other);
      }
      return;
    }
    // a picture beside the edge is a block, not a paragraph to merge into
    if (other.classList.contains("e-media")) {
      this.deleteMedia(other, back);
      return;
    }
    this.mergeSections(back ? other : p, back ? p : other);
  },

  // the editable paragraph currently holding the caret, anywhere in the book
  caretParagraph() {
    if (!this.active) return null;
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.focusNode) return null;
    const node = sel.focusNode;
    const host = node.nodeType === 3 ? node.parentElement : node;
    const p = host && host.closest ? host.closest("p") : null;
    if (!p || !p.isContentEditable) return null;
    if (!p.closest(".entry")) return null;
    return p;
  },

  // ------------------------------------------------------------- merging

  // join curP directly onto prevP's end — the Notes behavior for deleting a
  // paragraph gap — then repaginate and put the caret at the seam
  mergeSections(prevP, curP) {
    const art = curP.closest(".entry");
    const entry = art && findEntry(Number(art.dataset.id));
    if (!entry) return;
    const seam = document.createRange();
    seam.selectNodeContents(prevP);
    seam.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(seam);
    const caret = this.caretOffset();
    const frag = document.createDocumentFragment();
    while (curP.firstChild) frag.appendChild(curP.firstChild);
    prevP.append(frag);
    curP.remove();
    Object.assign(entry, this.collectEntry(entry.id));
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    if (caret !== null) this.followCaret(caret);
  },

  // Arm an entry-boundary merge: the paragraph the press stands at (the lower
  // entry's first paragraph when merging upward) takes the same garnet arm the
  // pictures and the trash use. The next press at the same edge commits;
  // anything else disarms.
  armMerge(absorbed, paraEl) {
    this.disarmMerge();
    this.armedMerge = absorbed.id;
    this.armedMergeEl = paraEl;
    paraEl.classList.add("armed");
    clearTimeout(this.mergeTimer);
    this.mergeTimer = setTimeout(() => this.disarmMerge(), 4000);
  },

  disarmMerge() {
    clearTimeout(this.mergeTimer);
    this.armedMerge = null;
    this.armedMergeEl = null;
    for (const el of book.el.querySelectorAll("p.armed")) el.classList.remove("armed");
  },

  // Merge `absorbed` into `absorber` for real: its paragraphs move into the
  // absorber's flow (so the words read as one continuous text from here on),
  // the absorber's collected body takes them over verbatim, and the absorbed
  // entry leaves the book. A saved absorbed entry is remembered for DELETE on
  // save — after the absorber's PUT, so a failed save can only ever duplicate,
  // never destroy. An unsaved (draft) absorbed entry needs no API call at all.
  commitMerge(absorbed, absorber) {
    if (!absorbed || !absorber || absorbed.id === absorber.id) return;
    const caret = this.caretOffset();
    const absArts = articlesOf(absorbed.id);
    const abArts = articlesOf(absorber.id);
    if (!absArts.length || !abArts.length) return;
    const moved = absArts.flatMap((a) => [...a.querySelectorAll("p")]);
    if (!moved.length) {
      // an absorbed entry with nothing in it: just drop it
      this.dropAbsorbed(absorbed, absorber);
      return;
    }
    // insert the moved paragraphs after the absorber's last paragraph, in the
    // last absorber article that holds one; the first moved paragraph loses any
    // page-seam marker — across the new boundary the join is the author's
    // blank line, and the entries' own words stay untouched
    delete moved[0].dataset.cont;
    const lastPara = (() => {
      for (let i = abArts.length - 1; i >= 0; i--) {
        const ps = abArts[i].querySelectorAll("p");
        if (ps.length) return ps[ps.length - 1];
      }
      return null;
    })();
    if (lastPara) lastPara.after(...moved);
    else abArts[0].prepend(...moved);
    const collected = this.collectEntry(absorber.id);
    Object.assign(absorber, collected);
    this.dropAbsorbed(absorbed, absorber);
    this.disarmMerge();
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    if (caret !== null) this.followCaret(caret);
  },

  dropAbsorbed(absorbed, absorber) {
    const wasSaved = !absorbed.draft;
    const i = state.entries.indexOf(absorbed);
    if (i >= 0) state.entries.splice(i, 1);
    if (wasSaved && this.active && !this.active.absorbed.includes(absorbed.id)) {
      this.active.absorbed.push(absorbed.id);
    }
    for (const a of articlesOf(absorbed.id)) a.remove();
    // an absorber that is itself a draft keeps its place at the end of the
    // book; nothing else to do — the re-render rebuilds from the entry list
  },

  // The + button's draft, gone: Backspace at the start of an empty draft
  // discards it and leaves the edit, the way Notes drops an empty note. No
  // box to be stuck in.
  discardDraft(draft) {
    const i = state.entries.indexOf(draft);
    if (i >= 0) state.entries.splice(i, 1);
    this.finish();
    this.hooks.rerender();
  },

  discardIfEmptyDraft(p) {
    if (!this.active) return;
    const art = p.closest(".entry");
    const entry = art && findEntry(Number(art.dataset.id));
    if (!entry || !entry.draft) return;
    const collected = this.collectEntry(entry.id);
    if (!(collected.body || "").trim()) this.discardDraft(entry);
  },

  // Removing a picture is a two-step on the same terms as deleting an entry:
  // the first press marks the block that is about to go, the second lets it
  // go, and either way the body loses exactly its own file line.
  deleteMedia(mediaEl, back) {
    if (!mediaEl.classList.contains("armed")) {
      this.armMedia(mediaEl);
      return;
    }
    this.commitMediaDelete(mediaEl, back);
  },

  armMedia(mediaEl) {
    this.disarmMedia();
    mediaEl.classList.add("armed");
    clearTimeout(this.mediaTimer);
    this.mediaTimer = setTimeout(() => this.disarmMedia(), 4000);
  },

  disarmMedia() {
    clearTimeout(this.mediaTimer);
    for (const el of book.el.querySelectorAll(".e-media.armed")) el.classList.remove("armed");
  },

  commitMediaDelete(mediaEl, back) {
    clearTimeout(this.mediaTimer);
    const art = mediaEl.closest(".entry");
    const entry = art && findEntry(Number(art.dataset.id));
    if (!entry) return;
    const caret = this.caretOffset();
    const paras = bookParagraphs();
    const at = paras.indexOf(mediaEl);
    // removing the block removes its text and the separator that joined it
    const shift =
      this.paraText(mediaEl).length +
      (at + 1 < paras.length ? this.sepBefore(paras[at + 1]).length : this.sepBefore(mediaEl).length);
    mediaEl.remove();
    Object.assign(entry, this.collectEntry(entry.id));
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    if (caret !== null) this.followCaret(back ? Math.max(0, caret - shift) : caret);
  },

  // the Notes blank line: one Enter breaks the paragraph in two right where
  // the caret sits — the gap appears live — then the book repaginates and the
  // caret continues at the top of the lower half
  splitSection(p) {
    const art = p.closest(".entry");
    const entry = art && findEntry(Number(art.dataset.id));
    const sel = window.getSelection();
    if (!entry || !sel.rangeCount) return;
    const paras = bookParagraphs();
    const idx = paras.indexOf(p);
    if (idx < 0) return;
    const caret = sel.getRangeAt(0).cloneRange();
    const tail = document.createRange();
    tail.selectNodeContents(p);
    try {
      tail.setStart(caret.startContainer, caret.startOffset);
    } catch (_) {
      return;
    }
    const np = document.createElement("p");
    np.append(tail.extractContents());
    p.after(np);
    Object.assign(entry, this.collectEntry(entry.id));
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    const after = bookParagraphs();
    const target = after[idx + 1] || after[idx];
    if (!target) return;
    this.revealFace(target);
    this.setCaretIn(target, 0);
  },

  // bring the spread that shows el into view (single-page mode: a jump)
  revealFace(el) {
    const face = el.closest(".face");
    if (!face) return;
    const leafIdx = book.leaves.findIndex((l) => l.front === face || l.back === face);
    if (leafIdx < 0) return;
    const faceIdx = 2 * leafIdx + (book.leaves[leafIdx].front === face ? 0 : 1);
    const s = state.spread;
    if (faceIdx !== 2 * s - 1 && faceIdx !== 2 * s) book.gotoInstant(Math.ceil(faceIdx / 2));
  },

  scheduleReflow() {
    clearTimeout(this.reflowTimer);
    this.reflowTimer = setTimeout(() => this.reflow(), 350);
  },

  reflow() {
    if (!this.active || state.editing !== true) return;
    const wraps = [...book.el.querySelectorAll(".page-body")];
    const overflowing = wraps.some((w) => w.scrollHeight - w.clientHeight > 1);
    // a section that has just become (or stopped being) a picture changes the
    // page breaks without overflowing, so it needs its own relayout trigger:
    // typing media/foo.jpg turns into the picture itself
    const changedMedia = bookParagraphs().some(
      (p) => !!mediaSrc(this.paraText(p)) !== p.classList.contains("e-media"),
    );
    if (!overflowing && !changedMedia) return;
    if (book.busy) {
      this.scheduleReflow();
      return;
    }
    const caret = this.caretOffset();
    for (const entry of state.entries) {
      if (!articlesOf(entry.id).length) continue;
      Object.assign(entry, this.collectEntry(entry.id));
    }
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    if (caret !== null) this.followCaret(caret);
  },

  // ------------------------------------------------------- caret mapping

  // one global character offset for the whole book — entries joined with the
  // same blank line collect() writes between them — so a re-pagination can
  // rebuild every face and still put the caret back exactly where it was
  caretOffset() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.focusNode) return null;
    const node = sel.focusNode;
    const host = node.nodeType === 3 ? node.parentElement : node;
    const p = host && host.closest ? host.closest("p") : null;
    if (!p) return null;
    const art = p.closest(".entry");
    if (!art) return null;
    const entryId = Number(art.dataset.id);
    let acc = 0;
    for (const e of state.entries) {
      if (e.id === entryId) break;
      acc += (e.body || "").length + 2; // the blank line between entries
    }
    const arts = articlesOf(entryId);
    const entryParas = arts.flatMap((a) => [...a.querySelectorAll("p")]);
    const idx = entryParas.indexOf(p);
    if (idx < 0) return null;
    for (let i = 0; i < idx; i++) {
      acc += this.paraText(entryParas[i]).length + this.sepBefore(entryParas[i + 1] || p).length;
    }
    let local = 0;
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let n;
    while ((n = walker.nextNode())) {
      if (n === node) {
        local += sel.focusOffset;
        break;
      }
      local += n.length;
    }
    return acc + Math.min(local, this.paraText(p).length);
  },

  // Sections holding a picture carry no caret: a page break that lands there
  // parks the caret at the start of the next real paragraph.
  followCaret(globalOffset) {
    let remaining = globalOffset;
    for (const entry of state.entries) {
      const arts = articlesOf(entry.id);
      if (!arts.length) continue;
      const paras = arts.flatMap((a) => [...a.querySelectorAll("p")]);
      if (!paras.length) continue;
      // the entry's collected length in the same character space
      let bodyLen = 0;
      for (let i = 0; i < paras.length; i++) {
        if (i) bodyLen += this.sepBefore(paras[i]).length;
        bodyLen += this.paraText(paras[i]).length;
      }
      if (remaining <= bodyLen) {
        let acc = 0;
        let target = null;
        let local = 0;
        for (let i = 0; i < paras.length; i++) {
          const p = paras[i];
          acc += i === 0 ? 0 : this.sepBefore(p).length;
          const len = this.paraText(p).length;
          if (remaining <= acc + len) {
            target = p;
            local = remaining - acc;
            break;
          }
          acc += len;
        }
        if (!target || target.classList.contains("e-media")) {
          // continue in the nearest section made of words: the one right after
          // the picture, else the one before it
          const i = target ? paras.indexOf(target) : paras.length - 1;
          const next = paras.slice(i + 1).find((p) => !p.classList.contains("e-media"));
          if (next) {
            target = next;
            local = 0;
          } else {
            const prev = paras.slice(0, i).reverse().find((p) => !p.classList.contains("e-media"));
            if (!prev) break;
            target = prev;
            local = this.paraText(prev).length;
          }
        }
        this.revealFace(target);
        this.setCaretIn(target, Math.min(local, this.paraText(target).length));
        return;
      }
      remaining -= bodyLen + 2;
    }
    // past the end of the book: the caret rests at the end of the last words
    const all = bookParagraphs().filter((p) => !p.classList.contains("e-media"));
    if (all.length) {
      const last = all[all.length - 1];
      this.revealFace(last);
      this.setCaretIn(last, this.paraText(last).length);
    }
  },

  setCaretIn(p, target) {
    p.focus();
    const walker = document.createTreeWalker(p, NodeFilter.SHOW_TEXT);
    let n;
    let acc = 0;
    while ((n = walker.nextNode())) {
      if (acc + n.length >= target) {
        const range = document.createRange();
        range.setStart(n, Math.min(target - acc, n.length));
        range.collapse(true);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return;
      }
      acc += n.length;
    }
    const range = document.createRange();
    range.selectNodeContents(p);
    range.collapse(false);
    const sel = window.getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  },

  // ------------------------------------------------------------ session

  // opts.draft — open the + draft at the end of the book (the seal and the
  // Index + do the same); otherwise the whole book becomes editable where the
  // author stands. An empty book's invitation opens the draft.
  async enter(opts = {}) {
    if (this.active) this.finish(); // heal inconsistent state
    if (book.busy) return;
    // the server's own words, remembered at enter: reflow keeps the in-memory
    // entries current while typing, so save() must diff against what the
    // server actually holds, not against the edited memory
    const server = new Map(
      state.entries.filter((e) => !e.draft).map((e) => [e.id, { body: e.body, date: e.date, title: e.title }])
    );
    if (opts.draft || !state.entries.length) {
      const entry = { id: ++tempId, date: todayISO(), title: "", body: "", draft: true, created_at: null, updated_at: null };
      state.entries.push(entry);
      sortEntries();
      this.active = { snap: JSON.parse(JSON.stringify(state.entries.filter((e) => !e.draft))), absorbed: [], server };
      state.editing = true;
      document.body.classList.add("mode-edit");
      this.hooks.rerender();
      await book.gotoEntry(entry.id);
      this.mark();
      return;
    }
    this.active = { snap: JSON.parse(JSON.stringify(state.entries)), absorbed: [], server };
    state.editing = true;
    document.body.classList.add("mode-edit");
    this.mark();
  },

  mark() {
    this.unmarkDom();
    let facesDone = new Set();
    book.el.querySelectorAll(".entry").forEach((art) => {
      art.classList.add("editing");
      const id = Number(art.dataset.id);
      const entry = findEntry(id);
      if (!art.querySelector("p") && entry && entry.draft) {
        const p = document.createElement("p");
        p.textContent = "";
        art.append(p); // an empty draft still needs one editable paragraph
      }
      art.querySelectorAll(".e-date,.e-title,p").forEach((el2) => {
        // a picture is a block, not text: the caret never goes inside one
        if (el2.classList.contains("e-media")) return;
        el2.setAttribute("contenteditable", "plaintext-only");
      });
      const face = art.closest(".face");
      if (face && !facesDone.has(face)) {
        facesDone.add(face);
        face.classList.add("editing-page");
        this.rail(face);
      }
    });
    const first = this.focusSpread();
    if (first && this.suppressChar) {
      // the same keystroke that opened the editor must not type into it
      this.suppressChar = false;
      const guard = (ev) => {
        if (ev.inputType === "insertText" && (ev.data || "").length === 1) {
          ev.preventDefault();
        }
      };
      first.addEventListener("beforeinput", guard);
      setTimeout(() => first.removeEventListener("beforeinput", guard), 400);
    } else if (this.suppressChar) {
      this.suppressChar = false;
    }
  },

  // caret goes to the end of the last words on the face actually on screen —
  // the natural continuation point. A face with no words (a run of pictures)
  // gets no caret: the author taps the text they mean, and a caret invented
  // elsewhere would steal the delete key from an armed picture. The recto is
  // checked first: in single-page mode the verso back face is hidden.
  focusSpread() {
    if (!this.active) return null;
    const faces = [...book.el.querySelectorAll(".face.cur-right"), ...book.el.querySelectorAll(".face.cur-left")];
    for (const face of faces) {
      const paras = [...face.querySelectorAll(".entry p")].filter((p) => !p.classList.contains("e-media"));
      if (paras.length) {
        const p = paras[paras.length - 1];
        p.focus();
        const range = document.createRange();
        range.selectNodeContents(p);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        return p;
      }
    }
    return null;
  },

  rail(face) {
    const rail = document.createElement("div");
    rail.className = "icon-rail " + (face.classList.contains("recto") ? "right" : "left");
    rail.dataset.id = "book";
    rail.innerHTML =
      `<button data-act="save" aria-label="save">${ICONS.check}</button>` +
      `<button data-act="cancel" aria-label="cancel">${ICONS.cross}</button>` +
      `<button data-act="delete" aria-label="delete">${ICONS.trash}</button>`;
    face.append(rail);
    requestAnimationFrame(() => rail.classList.add("shown"));
  },

  unmarkDom() {
    book.el.querySelectorAll(".face.editing-page").forEach((f) => {
      f.classList.remove("editing-page");
      f.querySelectorAll(".icon-rail").forEach((r) => r.remove());
    });
    book.el.querySelectorAll(".entry.editing").forEach((art) => {
      art.classList.remove("editing");
      art.querySelectorAll("[contenteditable]").forEach((el2) => el2.removeAttribute("contenteditable"));
    });
  },

  finish() {
    clearTimeout(this.delTimer);
    clearTimeout(this.reflowTimer);
    this.disarmMedia();
    this.disarmMerge();
    this.unmarkDom();
    document.body.classList.remove("mode-edit");
    state.editing = null;
    this.active = null;
    this.lastCaretP = null;
  },

  // what stands between two rendered paragraphs in the stored text: the
  // author's blank line, or the seam the paginator made when it broke one
  // paragraph across a page turn (carried on the tail paragraph as data-cont)
  sepBefore(el) {
    const c = el.dataset ? el.dataset.cont : undefined;
    return c === "\n" ? "\n" : c === " " ? " " : "\n\n";
  },

  // The text a paragraph element stands for in the saved body: a picture
  // stands for its own file line, everything else for its own nodes. This
  // deliberately does NOT use innerText: innerText is computed from rendering,
  // and every page except the one on screen is display:none — where it quietly
  // drops each <br>, so saving would delete the author's hard breaks on the
  // pages they were not standing on. Whitespace is collapsed the way
  // splitParas() collapses it, so the DOM and the saved text agree.
  paraText(el) {
    if (el.classList.contains("e-media")) return el.dataset.src || "";
    let out = "";
    const walk = (parent) => {
      for (const c of parent.childNodes) {
        if (c.nodeType === 3) out += c.data;
        else if (c.nodeName === "BR") out += "\n";
        else if (c.nodeName === "DIV" || c.nodeName === "P") {
          if (out && !out.endsWith("\n")) out += "\n";
          walk(c);
        } else walk(c);
      }
    };
    walk(el);
    return out
      .replace(/\u00a0/g, " ")
      .replace(/\u200b/g, "")
      .replace(/[ \t]+/g, " ")
      .trim();
  },

  // one entry's stored fields read back from its rendered paragraphs: the
  // same fidelity rules as before — seams restore their own separator, empty
  // paragraphs survive, the ends are trimmed only at save
  collectEntry(id) {
    const arts = articlesOf(id);
    if (!arts.length) return null;
    const dateText = arts[0].querySelector('[data-role="date"]')
      ? arts[0].querySelector('[data-role="date"]').innerText
      : null;
    const title = arts[0].querySelector('[data-role="title"]')
      ? arts[0].querySelector('[data-role="title"]').innerText.trim()
      : "";
    const parts = [];
    for (const p of arts.flatMap((a) => [...a.querySelectorAll("p")])) {
      const t = this.paraText(p);
      if (!parts.length) parts.push(t);
      else parts[parts.length - 1] += this.sepBefore(p) + t;
    }
    const body = parts.join("\n\n");
    const entry = findEntry(id);
    const date = dateText ? parseDay(dateText, entry.date) : entry.date;
    return { date, title, body };
  },

  collectAll() {
    const map = new Map();
    for (const entry of state.entries) {
      const c = this.collectEntry(entry.id);
      if (c) map.set(entry.id, c);
    }
    return map;
  },

  // ------------------------------------------------------------ actions

  async save() {
    if (!this.active) return;
    const plan = this.collectAll();
    const absorbed = this.active.absorbed.slice();
    const server = this.active.server;
    const creates = [];
    const updates = [];
    const discards = [];
    for (const entry of state.entries) {
      const p = plan.get(entry.id);
      if (!p) continue;
      const body = (p.body || "").trim();
      if (entry.draft) {
        if (body) creates.push({ entry, p, body });
        else discards.push(entry); // an empty draft is not saved, it is dropped
      } else {
        // the server keeps a body non-empty: an entry emptied by hand keeps
        // its saved words until the author deletes the entry deliberately
        if (!body) continue;
        // diff against the server's own words — the in-memory entry has been
        // kept current by reflow while typing, so it proves nothing
        const srv = server.get(entry.id);
        if (!srv || body !== srv.body || p.date !== srv.date || p.title !== srv.title) {
          updates.push({ entry, p });
        }
      }
    }
    try {
      for (const { entry, p, body } of creates) {
        const created = await api.create({ date: p.date, title: p.title, body });
        const i = state.entries.indexOf(entry);
        if (i >= 0) state.entries.splice(i, 1, created);
        server.set(created.id, { body: created.body, date: created.date, title: created.title });
      }
      for (const { entry, p } of updates) {
        const updated = await api.update(entry.id, {
          date: p.date,
          title: p.title,
          body: (p.body || "").trim(),
        });
        Object.assign(entry, updated);
        server.set(entry.id, { body: updated.body, date: updated.date, title: updated.title });
      }
      for (const id of absorbed) {
        await api.remove(id);
        const e = state.entries.find((x) => x.id === id);
        if (e) state.entries.splice(state.entries.indexOf(e), 1);
        server.delete(id);
      }
      for (const e of discards) {
        const i = state.entries.indexOf(e);
        if (i >= 0) state.entries.splice(i, 1);
      }
      sortEntries();
      this.hooks.setOffline(false);
      this.finish();
      this.hooks.rerender();
    } catch (err) {
      // the blot means unreachable: an HTTP error (4xx/5xx) still has a
      // reachable server, so do not mislabel a validation failure as offline
      this.hooks.setOffline(!err || err.status == null);
    }
  },

  cancel() {
    if (!this.active) {
      // wedged edit state (active lost but editing set): clear the UI
      this.finish();
      this.hooks.rerender();
      return;
    }
    state.entries.length = 0;
    state.entries.push(...this.active.snap);
    sortEntries();
    this.finish();
    this.hooks.rerender();
  },

  // the trash deletes the entry the caret stands in — two-step, as always
  del(btn) {
    if (!this.active) return;
    if (!btn.classList.contains("armed")) {
      btn.classList.add("armed");
      clearTimeout(this.delTimer);
      this.delTimer = setTimeout(() => btn.classList.remove("armed"), 4000);
      return;
    }
    clearTimeout(this.delTimer);
    const p = this.caretParagraph();
    const art = p && p.closest(".entry");
    const id = art ? Number(art.dataset.id) : this.visibleEntryId();
    const entry = id != null ? findEntry(id) : null;
    if (!entry) return;
    this.finish();
    const commit = async () => {
      if (!entry.draft) {
        try {
          await api.remove(id);
          this.hooks.setOffline(false);
        } catch (err) {
          // the server still has the entry; removing it locally anyway would
          // only make it reappear on the next reload — keep it visible
          this.hooks.setOffline(!err || err.status == null);
          return;
        }
      }
      const i = state.entries.indexOf(entry);
      if (i >= 0) state.entries.splice(i, 1);
      this.hooks.rerender();
      if (state.spread > book.max) book.gotoInstant(book.max);
    };
    commit();
  },

  visibleEntryId() {
    const faces = [...book.el.querySelectorAll(".face.cur-right"), ...book.el.querySelectorAll(".face.cur-left")];
    for (const face of faces) {
      const art = face.querySelector(".entry");
      if (art) return Number(art.dataset.id);
    }
    return null;
  },

  railAction(btn) {
    const act = btn.dataset.act;
    if (act === "save") this.save();
    else if (act === "cancel") this.cancel();
    else if (act === "delete") this.del(btn);
  },

  // Esc / a stray click: disarm whatever is armed (a merge boundary, a
  // picture, the trash) before anything else gives way
  disarm() {
    const hadMerge = this.armedMerge !== null;
    const armedRail = book.el.querySelector(".icon-rail button.armed");
    const hadMedia = !!book.el.querySelector(".e-media.armed");
    this.disarmMerge();
    if (armedRail) armedRail.classList.remove("armed");
    if (hadMedia) this.disarmMedia();
    return hadMerge || !!armedRail || hadMedia;
  },
};
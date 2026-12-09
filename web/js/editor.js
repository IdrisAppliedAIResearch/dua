// INVARIANT: the note text is the author's, verbatim. Nothing here may rewrite,
// correct, or reformat saved words — only the author's own edits change them.
//
// ONE NOTE. The book is one continuous document. Every paragraph is part of the
// same flow, and a page break is only where the paginator placed a visual break.
// There are no per-entry islands, no date boxes, and no empty draft boxes: typing
// anywhere extends the same note, and Enter opens a Notes-style blank line right
// where the caret stands.
import { state } from "./state.js?v=20261208a";
import { api } from "./api.js?v=20261208a";
import { mediaSrc } from "./layout.js?v=20261208a";
import { book } from "./book.js?v=20261208a";

function svg(paths) {
  return `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`;
}

const ICONS = {
  check: svg('<path d="M4 12.5l5 5L20 6.5"/>'),
  cross: svg('<path d="M6 6l12 12M18 6L6 18"/>'),
  trash: svg('<path d="M4 7h16M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 11v5.5M13.5 11v5.5"/>'),
};

export const EDITOR_BUILD = "20261208a";

// every rendered paragraph in the book, in reading order. Dormant faces are
// display:none but the paragraphs are still in the DOM in order.
function bookParagraphs() {
  return [...book.el.querySelectorAll(".page-body p")];
}

export const editor = {
  active: null, // { snapBody, snapId }
  hooks: null,
  delTimer: null,
  mediaTimer: null,
  reflowTimer: null,
  suppressChar: false,

  init(hooks) {
    this.hooks = hooks;

    // typing that spills past the bottom of a page re-paginates the note live:
    // the continuation appears on the next leaf and the book follows the caret
    book.el.addEventListener("input", () => {
      if (this.active) this.scheduleReflow();
    });

    // remember the last editable paragraph the selection rested in; iOS can
    // report a collapsed caret's container inconsistently at event time
    document.addEventListener("selectionchange", () => {
      if (!this.active) return;
      const sel = window.getSelection();
      if (!sel.rangeCount) return;
      const node = sel.focusNode || sel.anchorNode;
      if (!node) return;
      const host = node.nodeType === 3 ? node.parentElement : node;
      const p = host && host.closest ? host.closest("p") : null;
      if (p && p.closest(".page-body")) this.lastCaretP = p;
    });

    // Backspace/Delete: let the browser act first. If it changed the note, keep
    // that answer. If it changed nothing, the caret is at a block edge and the
    // Notes behavior applies. `beforeinput` is not reliable on iOS Safari when
    // there is no character to delete at the edge, so keydown is a second path;
    // both defer until after the browser's default action.
    const scheduleEdge = (back, ev) => {
      if (!this.active || ev.isComposing) return;
      let p = this.caretParagraph();
      if (!p && this.lastCaretP && this.lastCaretP.isConnected) p = this.lastCaretP;
      if (!p) return;
      const before = this.collectBody();
      setTimeout(() => this.afterDelete(back, p, before), 0);
    };

    book.el.addEventListener("beforeinput", (ev) => {
      const back = ev.inputType === "deleteContentBackward";
      const fwd = ev.inputType === "deleteContentForward";
      if (!back && !fwd) return;
      scheduleEdge(back, ev);
    });

    book.el.addEventListener("keydown", (ev) => {
      if (ev.key !== "Backspace" && ev.key !== "Delete") return;
      scheduleEdge(ev.key === "Backspace", ev);
    });

    // Clicking a picture arms it for removal; the delete key that follows
    // removes its line. A stray click disarms.
    book.el.addEventListener(
      "click",
      (ev) => {
        if (!this.active) return;
        const t = ev.target && ev.target.closest ? ev.target : null;
        const media = t && t.closest ? t.closest(".e-media") : null;
        if (!media) {
          this.disarmMedia();
          return;
        }
        ev.preventDefault();
        ev.stopPropagation();
        const sel = window.getSelection();
        sel.removeAllRanges();
        this.armMedia(media);
      },
      true
    );

    document.addEventListener("keydown", (ev) => {
      if (!this.active || (ev.key !== "Backspace" && ev.key !== "Delete")) return;
      const armed = book.el.querySelector(".e-media.armed");
      if (!armed || this.caretParagraph()) return;
      ev.preventDefault();
      this.commitMediaDelete(armed, ev.key === "Backspace");
    });

    // Enter is the author's blank line: split the paragraph right at the caret.
    // Shift+Enter stays the literal hard break inside a paragraph.
    book.el.addEventListener("keydown", (ev) => {
      if (!this.active || ev.key !== "Enter" || ev.shiftKey || ev.isComposing || ev.keyCode === 229) return;
      const p = this.caretParagraph();
      if (p) {
        ev.preventDefault();
        this.splitSection(p);
      }
    });

    // iOS and some IMEs deliver Enter as a paragraph-insert input
    book.el.addEventListener("beforeinput", (ev) => {
      if (!this.active || ev.inputType !== "insertParagraph") return;
      const p = this.caretParagraph();
      if (!p) return;
      ev.preventDefault();
      this.splitSection(p);
    });
  },

  // ------------------------------------------------------------- text model

  // What stands between two rendered paragraphs in the stored text: the
  // author's blank line, or the seam the paginator made when it broke one
  // paragraph across a page turn (carried on the tail paragraph as data-cont).
  sepBefore(el) {
    const c = el.dataset ? el.dataset.cont : undefined;
    return c === "\n" ? "\n" : c === " " ? " " : "\n\n";
  },

  // The text a paragraph element stands for. This deliberately does NOT use
  // innerText: innerText is computed from rendering, and every page except the
  // one on screen is display:none — where it quietly drops each <br>. Walk the
  // nodes instead, and collapse whitespace the way splitParas() does.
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

  collectBody() {
    let body = "";
    let first = true;
    for (const p of bookParagraphs()) {
      const t = this.paraText(p);
      if (first) {
        body = t;
        first = false;
      } else {
        body += this.sepBefore(p) + t;
      }
    }
    return body;
  },

  // ------------------------------------------------------- caret mapping

  caretParagraph() {
    if (!this.active) return null;
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.focusNode) return null;
    const node = sel.focusNode;
    const host = node.nodeType === 3 ? node.parentElement : node;
    const p = host && host.closest ? host.closest("p") : null;
    if (!p || !p.isContentEditable || !p.closest(".page-body")) return null;
    return p;
  },

  // one global character offset for the whole note, matching the text
  // collectBody() would write, so a re-pagination can rebuild every face and
  // still put the caret back exactly where it was
  caretOffset() {
    const sel = window.getSelection();
    if (!sel.rangeCount || !sel.focusNode) return null;
    const node = sel.focusNode;
    const host = node.nodeType === 3 ? node.parentElement : node;
    const p = host && host.closest ? host.closest("p") : null;
    if (!p) return null;
    const paras = bookParagraphs();
    const idx = paras.indexOf(p);
    if (idx < 0) return null;

    let acc = 0;
    for (let i = 1; i <= idx; i++) {
      acc += this.paraText(paras[i - 1]).length + this.sepBefore(paras[i]).length;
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

  // Sections holding a picture carry no caret: a re-pagination that lands there
  // parks the caret at the start of the next real paragraph.
  followCaret(globalOffset) {
    const paras = bookParagraphs();
    let acc = 0;
    for (let i = 0; i < paras.length; i++) {
      const p = paras[i];
      if (i > 0) acc += this.sepBefore(p).length;
      const len = this.paraText(p);
      if (globalOffset <= acc + len) {
        let target = p;
        let local = globalOffset - acc;
        if (p.classList.contains("e-media")) {
          const next = paras.slice(i + 1).find((q) => !q.classList.contains("e-media"));
          if (next) {
            target = next;
            local = 0;
          } else {
            const prev = paras.slice(0, i).reverse().find((q) => !q.classList.contains("e-media"));
            if (!prev) return;
            target = prev;
            local = this.paraText(prev).length;
          }
        }
        this.revealFace(target);
        this.setCaretIn(target, Math.min(local, this.paraText(target).length));
        return;
      }
      acc += len;
    }
    const words = paras.filter((p) => !p.classList.contains("e-media"));
    if (words.length) {
      const last = words[words.length - 1];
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

  revealFace(el) {
    const face = el.closest(".face");
    if (!face) return;
    const leafIdx = book.leaves.findIndex((l) => l.front === face || l.back === face);
    if (leafIdx < 0) return;
    const faceIdx = 2 * leafIdx + (book.leaves[leafIdx].front === face ? 0 : 1);
    const s = state.spread;
    if (faceIdx !== 2 * s - 1 && faceIdx !== 2 * s) book.gotoInstant(Math.ceil(faceIdx / 2));
  },

  // ------------------------------------------------------- Notes key logic

  afterDelete(back, p, before) {
    if (!this.active || !p.isConnected) return;
    const after = this.collectBody();
    if (before !== after) return; // the browser deleted something; keep it
    this.edgeBehavior(back, p);
  },

  // At a block edge where the browser could not reach across: a page seam is
  // not a paragraph break, a picture is a block, otherwise the paragraphs join.
  edgeBehavior(back, p) {
    const paras = bookParagraphs();
    const idx = paras.indexOf(p);
    if (idx < 0) return;
    const other = back ? paras[idx - 1] : paras[idx + 1];
    const seam = back ? p : other;
    if (seam && seam.dataset && seam.dataset.cont !== undefined) return;
    if (!other) {
      if (back) this.discardIfEmpty();
      return;
    }
    if (other.classList.contains("e-media")) {
      this.deleteMedia(other, back);
      return;
    }
    this.mergeSections(back ? other : p, back ? p : other);
  },

  mergeSections(prevP, curP) {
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

    state.note.body = this.collectBody();
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    if (caret !== null) this.followCaret(caret);
  },

  // Enter breaks the paragraph at the caret: the gap opens there and the caret
  // moves into the lower half.
  splitSection(p) {
    const sel = window.getSelection();
    if (!sel.rangeCount) return;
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

    const beforeParas = bookParagraphs();
    const idx = beforeParas.indexOf(p);
    state.note.body = this.collectBody();
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();

    const after = bookParagraphs();
    const target = after[idx + 1] || after[idx];
    if (!target) return;
    this.revealFace(target);
    this.setCaretIn(target, 0);
  },

  // ------------------------------------------------------------ reflow

  scheduleReflow() {
    clearTimeout(this.reflowTimer);
    this.reflowTimer = setTimeout(() => this.reflow(), 350);
  },

  reflow() {
    if (!this.active || !state.editing) return;
    const wraps = [...book.el.querySelectorAll(".page-body")];
    const overflowing = wraps.some((w) => w.scrollHeight - w.clientHeight > 1);
    // typing media/foo.jpg turns a paragraph into the picture itself
    const changedMedia = bookParagraphs().some(
      (p) => !!mediaSrc(this.paraText(p)) !== p.classList.contains("e-media"),
    );
    if (!overflowing && !changedMedia) return;
    if (book.busy) {
      this.scheduleReflow();
      return;
    }
    const caret = this.caretOffset();
    state.note.body = this.collectBody();
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    if (caret !== null) this.followCaret(caret);
  },

  // ------------------------------------------------------------ pictures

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
    const caret = this.caretOffset();
    const paras = bookParagraphs();
    const at = paras.indexOf(mediaEl);
    const shift =
      this.paraText(mediaEl).length +
      (at + 1 < paras.length ? this.sepBefore(paras[at + 1]).length : this.sepBefore(mediaEl).length);
    mediaEl.remove();
    state.note.body = this.collectBody();
    this.unmarkDom();
    this.hooks.rerender();
    this.mark();
    if (caret !== null) this.followCaret(back ? Math.max(0, caret - shift) : caret);
  },

  // ------------------------------------------------------------ session

  // enter({append:true}) — open the note at its last page, where a new paragraph
  // naturally continues the same note. There is no draft entry and no box.
  async enter(opts = {}) {
    if (this.active) this.finish();
    if (book.busy) return;

    this.active = { snapBody: state.note.body, snapId: state.note.id };
    state.editing = true;
    document.body.classList.add("mode-edit");
    this.hooks.rerender();

    if (opts.append || !state.note.body.trim()) book.gotoInstant(book.max);
    this.mark();
    if (opts.append || !state.note.body.trim()) this.focusEnd();
    else this.focusSpread();
  },

  mark() {
    this.unmarkDom();
    for (const face of book.el.querySelectorAll(".face.page")) {
      const body = face.querySelector(".page-body");
      if (!body) continue;
      face.classList.add("editing-page");
      let ps = [...body.querySelectorAll("p")];
      if (!ps.length) {
        const p = document.createElement("p");
        body.append(p);
        ps = [p];
      }
      for (const el2 of ps) {
        if (el2.classList.contains("e-media")) continue;
        el2.setAttribute("contenteditable", "plaintext-only");
      }
      this.rail(face);
    }
  },

  // caret goes to the end of the last words on the face actually on screen
  focusSpread() {
    if (!this.active) return null;
    const faces = [...book.el.querySelectorAll(".face.cur-right"), ...book.el.querySelectorAll(".face.cur-left")];
    for (const face of faces) {
      const paras = [...face.querySelectorAll(".page-body p")].filter(
        (p) => !p.classList.contains("e-media"),
      );
      if (paras.length) {
        const p = paras[paras.length - 1];
        p.focus();
        const range = document.createRange();
        range.selectNodeContents(p);
        range.collapse(false);
        const sel = window.getSelection();
        sel.removeAllRanges();
        sel.addRange(range);
        this.armSuppress(p);
        return p;
      }
    }
    return null;
  },

  focusEnd() {
    const paras = bookParagraphs().filter((p) => !p.classList.contains("e-media"));
    if (!paras.length) return this.focusSpread();
    const last = paras[paras.length - 1];
    this.revealFace(last);
    this.setCaretIn(last, this.paraText(last).length);
    this.armSuppress(last);
    return last;
  },

  armSuppress(p) {
    if (!this.suppressChar) return;
    this.suppressChar = false;
    const guard = (ev) => {
      if (ev.inputType === "insertText" && (ev.data || "").length === 1) ev.preventDefault();
    };
    p.addEventListener("beforeinput", guard);
    setTimeout(() => p.removeEventListener("beforeinput", guard), 400);
  },

  rail(face) {
    const rail = document.createElement("div");
    rail.className = "icon-rail " + (face.classList.contains("recto") ? "right" : "left");
    rail.dataset.id = "note";
    rail.innerHTML =
      `<button data-act="save" aria-label="save">${ICONS.check}</button>` +
      `<button data-act="cancel" aria-label="cancel">${ICONS.cross}</button>` +
      `<button data-act="delete" aria-label="delete note">${ICONS.trash}</button>`;
    face.append(rail);
    requestAnimationFrame(() => rail.classList.add("shown"));
  },

  unmarkDom() {
    book.el.querySelectorAll(".face.editing-page").forEach((f) => {
      f.classList.remove("editing-page");
      f.querySelectorAll(".icon-rail").forEach((r) => r.remove());
    });
    book.el.querySelectorAll(".page-body p[contenteditable]").forEach((el2) => {
      el2.removeAttribute("contenteditable");
    });
  },

  finish() {
    clearTimeout(this.delTimer);
    clearTimeout(this.reflowTimer);
    this.disarmMedia();
    this.unmarkDom();
    document.body.classList.remove("mode-edit");
    state.editing = false;
    this.active = null;
    this.lastCaretP = null;
  },

  // ------------------------------------------------------------ actions

  async save() {
    if (!this.active) return;
    const body = this.collectBody().trim();
    if (!body) {
      // An empty note is not saved; it goes back to the snapshot, like Notes
      // discarding an empty note. Deliberate removal is the trash's job.
      state.note.body = this.active.snapBody;
      this.finish();
      this.hooks.rerender();
      return;
    }
    try {
      let updated;
      if (state.note.id == null) {
        updated = await api.create({ date: null, title: "", body });
        state.entries = [updated];
      } else {
        updated = await api.update(state.note.id, { date: null, title: "", body });
        const extras = state.entries.filter((e) => e.id !== updated.id).map((e) => e.id);
        for (const id of extras) await api.remove(id);
        state.entries = [updated];
      }
      state.note = { id: updated.id, body: updated.body };
      this.hooks.setOffline(false);
      this.finish();
      this.hooks.rerender();
    } catch (err) {
      // an HTTP error still has a reachable server; only a missing status is offline
      this.hooks.setOffline(!err || err.status == null);
    }
  },

  cancel() {
    if (!this.active) {
      this.finish();
      this.hooks.rerender();
      return;
    }
    state.note.body = this.active.snapBody;
    this.finish();
    this.hooks.rerender();
  },

  discardIfEmpty() {
    if (this.collectBody().trim()) return;
    state.note.body = this.active ? this.active.snapBody : "";
    this.finish();
    this.hooks.rerender();
  },

  // the trash deletes the whole note — two-step, as always
  del(btn) {
    if (!this.active) return;
    if (!btn.classList.contains("armed")) {
      btn.classList.add("armed");
      clearTimeout(this.delTimer);
      this.delTimer = setTimeout(() => btn.classList.remove("armed"), 4000);
      return;
    }
    clearTimeout(this.delTimer);
    this.finish();
    const commit = async () => {
      if (state.note.id != null) {
        try {
          await api.remove(state.note.id);
          this.hooks.setOffline(false);
        } catch (err) {
          this.hooks.setOffline(!err || err.status == null);
          return;
        }
      }
      state.note = { id: null, body: "" };
      state.entries = [];
      this.hooks.rerender();
    };
    commit();
  },

  railAction(btn) {
    const act = btn.dataset.act;
    if (act === "save") this.save();
    else if (act === "cancel") this.cancel();
    else if (act === "delete") this.del(btn);
  },

  disarm() {
    const armedRail = book.el.querySelector(".icon-rail button.armed");
    const hadMedia = !!book.el.querySelector(".e-media.armed");
    if (armedRail) armedRail.classList.remove("armed");
    if (hadMedia) this.disarmMedia();
    return !!armedRail || hadMedia;
  },
};

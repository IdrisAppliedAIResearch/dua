import { state, combineEntries } from "./state.js?v=20261208a";
import { api } from "./api.js?v=20261208a";
import { computePages, onMediaAspects } from "./layout.js?v=20261208a";
import { book } from "./book.js?v=20261208a";
import { editor } from "./editor.js?v=20261208a";
import { indexPanel } from "./index.js?v=20261208a";

const offlineEl = document.getElementById("offline");
const stage = document.getElementById("stage");

let lastSingle = null;
let lastTap = { t: 0, type: "", s: 0, inBody: false };

function setOffline(v) {
  state.offline = v;
  offlineEl.hidden = !v;
}

function rerender() {
  const geom = book.geom();
  if (lastSingle !== null && geom.single !== lastSingle) {
    book.gotoInstant(Math.min(state.spread, 1));
  }
  lastSingle = geom.single;
  const pages = computePages(state.note.body, geom.colH, geom.colW);
  book.build(pages, geom);
  if (indexPanel.visible) indexPanel.render();
}

// A picture's true height is only known once its file has decoded, so the
// first paint may have measured it with an assumed ratio: re-paginate for the
// corrected breaks. Never under an open edit — that rebuilds the DOM out from
// under the caret; finishing the edit rerenders anyway.
onMediaAspects(() => {
  if (state.editing) return;
  rerender();
});

async function boot() {
  editor.init({ rerender, setOffline });
  try {
    state.entries = await api.list();
    state.note = combineEntries(state.entries);
    setOffline(false);
  } catch (err) {
    state.entries = [];
    state.note = { id: null, body: "" };
    setOffline(true);
  }
  if (document.fonts && document.fonts.ready) await document.fonts.ready;
  rerender();
  window.__dua = { state, book, editor, rerender };
  window.__duaReady = true;
}

function openBook() {
  return book.open();
}

const waitBookIdle = async () => {
  while (book.busy) await new Promise((r) => setTimeout(r, 150));
};

stage.addEventListener("click", async (e) => {
  if (book.busy) return;

  const railBtn = e.target.closest(".icon-rail button");
  if (railBtn) {
    editor.railAction(railBtn);
    return;
  }
  if (state.editing) {
    if (e.target.closest(".icon-rail")) return;
    // a stray click disarms whatever is armed before anything else gives way
    const armed = book.el.querySelector(".icon-rail button.armed");
    if (armed) {
      armed.classList.remove("armed");
      return;
    }
    if (editor.disarm()) return;

    // taps inside the text column place the caret; on the empty paper below
    // the last words the caret goes to the end — the Notes gesture
    const bodyEl = e.target.closest(".page-body");
    if (bodyEl) {
      if (e.target.closest("[contenteditable]")) return;
      const paras = [...bodyEl.querySelectorAll("p")].filter(
        (p) => !p.classList.contains("e-media"),
      );
      if (paras.length) {
        const last = paras[paras.length - 1];
        editor.setCaretIn(last, editor.paraText(last).length);
      }
      return;
    }
    // tapping the face margins turns the book; the caret follows
    const dir = e.clientX < window.innerWidth / 2 ? -1 : 1;
    if (dir < 0 && state.spread <= 1) return;
    if (book.turn(dir)) editor.focusSpread();
    return;
  }

  if (e.target.closest(".invitation")) {
    if (state.spread === 0) {
      openBook();
      await waitBookIdle();
    }
    editor.enter({});
    return;
  }
  const pencil = e.target.closest(".pencil");
  if (pencil) {
    editor.enter({});
    return;
  }
  const cover = e.target.closest(".cover");
  if (cover && state.spread === 0) {
    openBook();
    return;
  }
  if (state.spread === 0) return;

  // invisible 50/50 zones: tap left half to turn back, right half forward.
  // Double-click-to-edit is mouse-only; remember the spread before the first
  // click so a double-click can restore the page the user aimed at.
  const pointerType =
    e.pointerType || (window.matchMedia("(hover: hover)").matches ? "mouse" : "touch");
  const pairSpread = lastTap && Date.now() - lastTap.t < 500 ? lastTap.s : state.spread;
  lastTap = {
    t: Date.now(),
    type: pointerType,
    s: pairSpread,
    inBody: !!e.target.closest(".page-body"),
  };
  const dir = e.clientX < window.innerWidth / 2 ? -1 : 1;
  book.turn(dir);
});

stage.addEventListener("dblclick", async (e) => {
  if (state.editing) return;
  if (lastTap.type !== "mouse") return;
  if (!lastTap.inBody) return;
  const deadline = Date.now() + 2500;
  while (book.busy && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
  }
  if (book.busy) return;
  if (typeof lastTap.s === "number" && state.spread !== lastTap.s) book.gotoInstant(lastTap.s);
  editor.enter({});
});

document.addEventListener("keydown", (e) => {
  if (e.target.tagName === "INPUT") return;
  const inField = e.target.isContentEditable;

  if (state.editing) {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
      e.preventDefault();
      editor.save();
      return;
    }
    if (e.key === "Escape") {
      if (!editor.disarm()) editor.cancel();
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "ArrowRight" && book.turn(1)) editor.focusSpread();
    if ((e.ctrlKey || e.metaKey) && e.key === "ArrowLeft" && state.spread > 1 && book.turn(-1)) editor.focusSpread();
    return;
  }
  if (inField) return;

  if (indexPanel.visible) {
    if (e.key === "Escape") indexPanel.hide();
    return;
  }

  const k = e.key;
  if (state.spread === 0) {
    if (k === "Enter" || k === " ") {
      e.preventDefault();
      openBook();
    }
    if (k === "i" || k === "I") indexPanel.toggle();
    return;
  }
  if (k === "ArrowRight" || k === " " || k === "PageDown") {
    e.preventDefault();
    book.turn(1);
  } else if (k === "ArrowLeft" || k === "PageUp") {
    e.preventDefault();
    book.turn(-1);
  } else if (k === "End") {
    book.gotoInstant(book.max);
  } else if (k === "Home") {
    book.close();
  } else if (k === "Escape") {
    book.close();
  } else if (k === "n" || k === "N") {
    editor.suppressChar = true;
    editor.enter({ append: true });
  } else if (k === "e" || k === "E") {
    editor.suppressChar = true;
    editor.enter({});
  } else if (k === "i" || k === "I") {
    indexPanel.toggle();
  }
});

let resizeTimer = null;
window.addEventListener("resize", () => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(() => {
    if (state.editing) return;
    rerender();
  }, 250);
});

// the page is a fixed viewport: the book never scrolls
window.addEventListener("scroll", () => window.scrollTo(0, 0), { passive: true });

document.addEventListener("visibilitychange", () => {
  if (document.visibilityState === "visible") book.recover();
});

boot();

// Scrollable index overlay + fast travel by page number.
// The book is one note, so the index has one row: the note's first words and
// the page range it occupies.
import { state } from "./state.js?v=20261208a";
import { mediaSrc } from "./layout.js?v=20261208a";
import { book } from "./book.js?v=20261208a";
import { editor } from "./editor.js?v=20261208a";

const tab = document.getElementById("index-tab");
const overlay = document.getElementById("index-overlay");
const list = document.getElementById("index-list");
const pageInput = document.getElementById("index-page");
const goBtn = document.getElementById("index-go-btn");
const newBtn = document.getElementById("index-new");
const closeBtn = document.getElementById("index-close");
const scrollEl = document.getElementById("index-scroll");

let lastScroll = 0;
scrollEl.addEventListener("scroll", () => {
  lastScroll = Date.now();
});
const justScrolled = () => Date.now() - lastScroll < 350;

export function noteLabel(body) {
  const sections = (body || "")
    .split(/\n[ \t\u00a0]*\n/)
    .filter((s) => s.trim().length > 0);
  const words = sections.filter((s) => !mediaSrc(s));
  if (!words.length) return sections.length ? `${sections.length} pictures` : "Empty note";
  return words.join("\n\n").trim().split(/\s+/).slice(0, 6).join(" ") + "…";
}

export const indexPanel = {
  get visible() {
    return !overlay.hidden;
  },
  show() {
    this.render();
    overlay.hidden = false;
  },
  hide() {
    overlay.hidden = true;
    pageInput.value = "";
    pageInput.blur();
  },
  toggle() {
    if (this.visible) this.hide();
    else this.show();
  },
  render() {
    list.textContent = "";
    if (!state.note.body.trim()) return;
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.className = "idx-name";
    name.textContent = noteLabel(state.note.body);
    const page = document.createElement("span");
    page.className = "idx-page";
    page.textContent = book.maxPage() > 1 ? `1–${book.maxPage()}` : "1";
    li.append(name, page);
    li.addEventListener("click", () => {
      if (justScrolled()) return;
      this.jumpToPage(1);
    });
    list.append(li);
  },
  jumpToPage(num) {
    const i = book.faceIndexByPage(num);
    if (i < 0) return;
    book.gotoInstant(Math.ceil(i / 2));
    this.hide();
  },
  go() {
    // strict travel: only a bare page number counts
    if (!/^\d+$/.test(pageInput.value.trim())) return;
    const n = parseInt(pageInput.value, 10);
    if (n < 1) return;
    this.jumpToPage(Math.min(n, book.maxPage()));
  },
  async writeAtEnd() {
    this.hide();
    if (book.open()) {
      while (book.busy) await new Promise((r) => setTimeout(r, 150));
    }
    editor.enter({ append: true });
  },
};

tab.addEventListener("click", (e) => {
  e.stopPropagation();
  indexPanel.toggle();
});
closeBtn.addEventListener("click", () => indexPanel.hide());
goBtn.addEventListener("click", () => indexPanel.go());
newBtn.addEventListener("click", () => indexPanel.writeAtEnd());
pageInput.addEventListener("keydown", (e) => {
  e.stopPropagation();
  if (e.key === "Enter") indexPanel.go();
});

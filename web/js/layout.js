export const PAD = { inner: 0.13, outer: 0.115, top: 0.115, bottom: 0.145 };

const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

const measureEl = document.getElementById("measure");

export function todayISO() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function formatDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
}

export function parseDay(text, fallback) {
  const t = (text || "").trim();
  let m = t.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/);
  if (m) {
    return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
  }
  m = t.match(/^(\d{1,2})\s+([A-Za-z]+)\.?\s+(\d{4})$/);
  if (m) {
    const mi = MONTHS.findIndex((x) => x.toLowerCase().startsWith(m[2].toLowerCase()));
    if (mi >= 0) {
      return `${m[3]}-${String(mi + 1).padStart(2, "0")}-${String(m[1]).padStart(2, "0")}`;
    }
  }
  return fallback;
}

// A blank line separates paragraphs; a single newline inside one is a hard
// line break the author wrote. An empty section between two filled ones is an
// intentional blank line (the author's double Enter): it renders as a
// zero-height paragraph, so the gap around it reads as one extra empty line.
// Ends are trimmed when the note is saved.
export function splitParas(body) {
  const text = (body || "").replace(/\r\n/g, "\n");
  if (!text.trim()) return [];
  return text
    .split(/\n[ \t\u00a0]*\n/)
    .map((p) =>
      p
        .split(/\n+/)
        .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
        .filter((line) => line.length > 0)
        .join("\n"),
    );
}

// An embedded picture is a section whose entire text is a media file path:
//   media/01-IMG_1578.jpg
const MEDIA_RE = /^media\/[A-Za-z0-9][A-Za-z0-9 ._[\]-]*\.(?:jpe?g|png|webp|gif)$/i;

export function mediaSrc(section) {
  const t = (section || "").trim();
  return MEDIA_RE.test(t) ? t : null;
}

// Pagination needs a block's height before the browser has decoded the file,
// so every rendered aspect ratio is remembered here. A ratio that arrives
// late bumps the layout epoch and asks for one debounced re-pagination.
const aspects = new Map();
let aspectEpoch = 0;
let aspectsChanged = null;
let aspectsTimer = null;

export function onMediaAspects(fn) {
  aspectsChanged = fn;
}

export function mediaAspect(src) {
  return aspects.get(src) || 0;
}

export function noteMediaAspect(src, w, h) {
  if (!w || !h) return;
  const r = w / h;
  const old = aspects.get(src);
  if (old && Math.abs(old - r) < 0.01) return;
  aspects.set(src, r);
  aspectEpoch++;
  clearTimeout(aspectsTimer);
  aspectsTimer = setTimeout(() => {
    if (aspectsChanged) aspectsChanged();
  }, 150);
}

const esc = (s) =>
  s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function setMeasure(html) {
  measureEl.innerHTML = html;
  return measureEl;
}

// A page's height is the sum of its block boxes plus their margins: the
// Notes-style inter-section gap is a margin-top on every paragraph that
// follows another (p + p), so it is counted between sections here — and in a
// fresh page the candidate is the first child, has no margin-top, and the gap
// correctly drops at the break, exactly as it renders.
function blockHeight(html) {
  setMeasure(html);
  let h = 0;
  for (const ch of measureEl.children) {
    const cs = getComputedStyle(ch);
    h +=
      ch.getBoundingClientRect().height +
      parseFloat(cs.marginTop) +
      parseFloat(cs.marginBottom);
  }
  return h;
}

// The measure copy of a picture must be typographically identical to the one
// book.js puts on the page, or the paginator mis-measures the block.
function mediaHtml(src) {
  const r = mediaAspect(src);
  const style = r ? ` style="aspect-ratio:${r.toFixed(4)}"` : "";
  return `<p class="e-media" data-src="${esc(src)}"><img src="${esc(src)}" alt=""${style}></p>`;
}

function parasHtml(strings) {
  return strings
    .map((s) => {
      const src = mediaSrc(s);
      return src ? mediaHtml(src) : `<p>${esc(s).replace(/\n/g, "<br>")}</p>`;
    })
    .join("");
}

// The note is one continuous body: paragraphs are separated only by the
// author's blank lines. A page break is visual, so a prose paragraph can be
// split between pages; the first paragraph on the next page carries `cont`
// (" " for a word break, "\n" for a stanza line break) so the editor and the
// saver know the seam is not an author's paragraph gap.
function layoutNote(body, colH) {
  const paras = splitParas(body);
  if (paras.length === 0) return [];

  const pages = [];
  let cur = [];
  let avail = colH;
  let cont = "";
  let page = { paras: cur, cont: "", header: false };
  pages.push(page);

  const newPage = (carry = "") => {
    cur = [];
    cont = carry;
    page = { paras: cur, cont };
    pages.push(page);
    avail = colH;
  };

  // prose: fill the current page with as many words as fit, continue after
  const fillProse = (para) => {
    let words = para.split(" ");
    let placed = false;
    while (words.length) {
      if (blockHeight(parasHtml(cur.concat([words.join(" ")]))) <= avail) {
        cur.push(words.join(" "));
        break;
      }
      let lo = 0;
      let hi = words.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (blockHeight(parasHtml(cur.concat([words.slice(0, mid).join(" ")]))) <= avail) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      if (lo === 0 && cur.length === 0) lo = 1;
      if (lo > 0) {
        cur.push(words.slice(0, lo).join(" "));
        placed = true;
      }
      words = words.slice(lo);
      if (!words.length) break;
      newPage(placed ? " " : "");
    }
  };

  // hard-broken paragraph: page-breaks land only between whole lines
  const fillStanza = (para) => {
    let lines = para.split("\n");
    let placed = false;
    while (lines.length) {
      if (blockHeight(parasHtml(cur.concat([lines.join("\n")]))) <= avail) {
        cur.push(lines.join("\n"));
        return;
      }
      let lo = 0;
      let hi = lines.length;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (blockHeight(parasHtml(cur.concat([lines.slice(0, mid).join("\n")]))) <= avail) {
          lo = mid;
        } else {
          hi = mid - 1;
        }
      }
      if (lo === 0) {
        if (cur.length > 0) {
          newPage(placed ? "\n" : "");
          continue;
        }
        // fresh page and the first line alone overflows the column:
        // word-fill so pagination always makes progress
        const words = lines[0].split(" ");
        let wlo = 0;
        let whi = words.length;
        while (wlo < whi) {
          const mid = (wlo + whi + 1) >> 1;
          if (blockHeight(parasHtml([words.slice(0, mid).join(" ")])) <= avail) {
            wlo = mid;
          } else {
            whi = mid - 1;
          }
        }
        if (wlo === 0) wlo = 1;
        cur.push(words.slice(0, wlo).join(" "));
        placed = true;
        const left = words.slice(wlo).join(" ");
        lines = left ? [left].concat(lines.slice(1)) : lines.slice(1);
        newPage(" ");
        continue;
      }
      cur.push(lines.slice(0, lo).join("\n"));
      placed = true;
      lines = lines.slice(lo);
      if (lines.length) newPage("\n");
    }
  };

  // a picture is one atomic block
  const fillImage = (para) => {
    if (blockHeight(parasHtml(cur.concat([para]))) <= avail) {
      cur.push(para);
      return;
    }
    if (cur.length) newPage();
    cur.push(para);
  };

  for (const para of paras) {
    if (mediaSrc(para)) fillImage(para);
    else if (para.includes("\n")) fillStanza(para);
    else fillProse(para);
  }
  return pages;
}

let cache = null;

export function computePages(body, colH, colW) {
  const geomKey = `${colW}x${colH}x${aspectEpoch}`;
  if (cache && cache.geomKey === geomKey && cache.sig === body) return cache.pages;
  const pages = layoutNote(body, colH);
  cache = { geomKey, sig: body, pages };
  return pages;
}

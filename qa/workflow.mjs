// End-to-end user workflow for the one-note book.
//
// The book is a single continuous note: no per-entry boxes, no date boxes, no
// separate draft entry, and page breaks are pure pagination seams. This harness
// exercises view, edit, append-at-end, Enters/Backspaces, picture deletion,
// consolidation of legacy entry rows, and phone behavior.
import { spawn } from "node:child_process";
import { startChrome, CDP, sleep, assert } from "./lib.mjs";

const PORT = 8647;
const CDP_PORT = 9335 + (process.pid % 50);
const APP_URL = `http://127.0.0.1:${PORT}/`;
const DB = process.env.TEMP + "/dua-e2e-" + Date.now() + ".db";

// a real (tiny) PNG, so the API stores real bytes and the <img> decodes
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVR4nGP8z8DAwMDAxMDAwMAAAA" +
    "wAAwA6eQx8AAAAAElFTkSuQmCC",
  "base64"
);

const server = spawn(
  "python",
  ["-c", `import uvicorn;from dua.app import create_app;uvicorn.run(create_app(),port=${PORT},log_level='warning')`],
  { env: { ...process.env, DUA_DB: DB }, stdio: "ignore", cwd: "C:/Users/muzaf/PycharmProjects/dua" }
);

let chrome = null;

const assertNoBoxes = async (cdp, label) => {
  assert(
    await cdp.eval("document.querySelectorAll('.entry,.e-date,.e-title').length === 0"),
    label
  );
};

const assertNoOverflow = async (cdp, label) => {
  assert(
    await cdp.eval(
      `[...document.querySelectorAll('.page-body')].every(b => b.scrollHeight - b.clientHeight <= 1)`
    ),
    label
  );
};

const insert = async (cdp, text) => {
  await cdp.eval(
    `document.execCommand('insertText', false, ${JSON.stringify(text)})`
  );
};

const save = async (cdp) => {
  await cdp.key("s", { modifiers: 2, text: "s" });
  const ok = await cdp.waitFor("window.__dua.state.editing === false", 12000);
  assert(ok, "save returns to view");
  await cdp.waitIdle();
};

const openBook = async (cdp) => {
  await cdp.key("Enter");
  await sleep(950);
  await cdp.waitIdle();
};

try {
  let up = false;
  for (let i = 0; i < 60 && !up; i++) {
    try {
      up = (await fetch(APP_URL + "api/entries")).ok;
    } catch (_) {}
    if (!up) await sleep(200);
  }
  if (!up) throw new Error("server never came up");

  for (const name of ["p1.png", "p2.png", "p3.png"]) {
    const put = await fetch(APP_URL + "api/media", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, data_b64: PNG.toString("base64") }),
    });
    if (!put.ok) throw new Error(`could not add ${name}: HTTP ${put.status}`);
  }

  chrome = await startChrome(CDP_PORT, "1440,900");
  const cdp = await CDP.connect(CDP_PORT);
  // headless Chrome defaults to hover:none; make this session behave like a
  // real desktop browser so double-click-to-edit paths are exercised.
  await cdp.cmd("Emulation.setEmulatedMedia", {
    features: [
      { name: "hover", value: "hover" },
      { name: "pointer", value: "fine" },
    ],
  });
  await cdp.goto(APP_URL);

  const count = () =>
    cdp.eval(`fetch('/api/entries').then(r=>r.json()).then(a=>a.length)`);
  const bodyAll = () =>
    cdp.eval(
      `fetch('/api/entries').then(r=>r.json()).then(a=>a.map(e=>e.body).join('\\n\\n'))`
    );

  assert((await count()) === 0, "starts with empty dua");
  assert(await cdp.eval("window.__dua.state.spread === 0"), "starts closed");
  assert(await cdp.eval("window.__dua.book.single === true"), "one page at a time");
  assertNoBoxes(cdp, "cover has no entry boxes");

  await openBook(cdp);
  assert(await cdp.eval("window.__dua.state.spread === 1"), "cover opens to page one");
  assert(
    await cdp.eval(
      `Math.abs(document.querySelector('.book').getBoundingClientRect().width - parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-w'))) < 1.5`
    ),
    "open book is one page wide"
  );
  assert(await cdp.eval("document.querySelectorAll('.invitation').length >= 1"), "blank book has the seal");

  // Index + opens a blank page of the same note; no dated entry box.
  await cdp.key("i");
  await cdp.waitFor("!document.getElementById('index-overlay').hidden");
  await cdp.clickSel("#index-new");
  assert(await cdp.waitFor("window.__dua.state.editing === true"), "plus opens editing");
  assert(
    await cdp.waitFor(
      "document.querySelectorAll('.page-body p[contenteditable]').length === 1"
    ),
    "blank edit page has exactly one editable paragraph"
  );
  assert(
    await cdp.eval("document.querySelectorAll('.page-body p:empty').length === 1"),
    "blank edit page is genuinely empty — not a dated box"
  );
  assertNoBoxes(cdp, "no draft entry/date/title box exists");
  assert(
    await cdp.eval("document.querySelectorAll('.icon-rail').length === 1"),
    "one rail, not one per entry"
  );

  await insert(
    cdp,
    "First light on the lake this morning. The mist came off the water like paper burning."
  );
  await save(cdp);
  assert((await count()) === 1, "empty draft becomes one note on save");
  assert((await bodyAll()).startsWith("First light"), "saved body round-trips");
  assertNoBoxes(cdp, "rendered note has no per-entry article/date boxes");
  assertNoOverflow(cdp, "first note page fits its column");

  // n appends at the end of the SAME note; no second entry and no box.
  await cdp.key("n");
  assert(await cdp.waitFor("window.__dua.state.editing === true"), "n opens append edit");
  assert(
    await cdp.eval("window.__dua.state.spread === window.__dua.book.max"),
    "append edit lands on the last page"
  );
  assert(
    await cdp.eval("document.querySelectorAll('.page-body p[contenteditable]').length >= 1"),
    "append edit is editable"
  );
  await insert(cdp, " A quiet second thought continues the same note.");
  await save(cdp);
  assert((await count()) === 1, "appending does not create a second entry");
  const appended = await bodyAll();
  assert(appended.includes("First light"), "original words survive append");
  assert(appended.includes("A quiet second thought"), "appended words saved");
  assertNoBoxes(cdp, "append view has no boxes");

  // Long text spills across pages and re-paginates. The caret follows.
  await cdp.key("n");
  await cdp.waitFor("window.__dua.state.editing === true");
  const long =
    "A long day, the kind that needs a whole leaf and more. " +
    "The garden held the heat until well past ten, and even the cats lay flat as ironing. " +
    "I mended the gate latch twice; the second time properly. Supper was lentils and bread, eaten " +
    "standing up out of sheer tiredness. " +
    "Late, a thunder came up from the south and dragged its furniture across the whole sky. " +
    "The rain that followed smelled of hot dust forgiven. I sat on the step until the last grumble " +
    "went out behind the pines, and then I remembered I had never written any of this down before. " +
    "Here it is, then, in ink that is somehow still wet. ".repeat(3).trim();
  await insert(cdp, " " + long);
  await sleep(900);
  await cdp.waitIdle();
  assert(await cdp.eval("window.__dua.book.max > 1"), "long note splits across pages");
  assertNoOverflow(cdp, "split note pages do not overflow");
  assertNoBoxes(cdp, "split note still has no boxes");
  await save(cdp);
  assert((await bodyAll()).includes("Late, a thunder"), "long body persists");
  assert((await count()) === 1, "still one note after long flow");

  // Page turn navigation from page one.
  await cdp.eval("window.__dua.book.gotoInstant(1)");
  await cdp.waitIdle();
  await sleep(300);
  const sBefore = await cdp.eval("window.__dua.state.spread");
  await cdp.key("ArrowRight");
  await sleep(1050);
  await cdp.waitIdle();
  assert(
    await cdp.eval(`window.__dua.state.spread === ${sBefore} + 1`),
    "arrow key turns a leaf"
  );
  assert(
    await cdp.eval(`(() => {
      const b = document.querySelector('.book').getBoundingClientRect();
      const pw = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-w'));
      const els = document.elementsFromPoint(b.left - pw / 2, b.top + b.height / 2);
      return els.every((e) => !(e.classList && e.classList.contains('face')));
    })()`),
    "no blank pad overhangs the single page"
  );
  await cdp.key("ArrowLeft");
  await sleep(1050);
  await cdp.waitIdle();
  assert(
    await cdp.eval(`window.__dua.state.spread === ${sBefore}`),
    "turn back works"
  );

  // Double-click edits the whole book on the visible page.
  await cdp.dblClickSel(".face.cur-right .page-body p");
  assert(await cdp.waitFor("window.__dua.state.editing === true"), "double-click edits note");
  await sleep(1400);
  assert(
    await cdp.eval(`window.__dua.state.spread === ${sBefore}`),
    "double-click restores the page the user aimed at"
  );
  await cdp.waitIdle();
  assert(
    await cdp.eval("document.querySelectorAll('.page-body p[contenteditable]').length >= 1"),
    "whole note becomes editable"
  );
  assert(
    typeof (await cdp.eval("window.__dua.editor.caretOffset()")) === "number",
    "caret offset is a number"
  );

  // Notes Enter at the end of the note: split the last paragraph, leaving a
  // real blank line at the tail that Backspace can remove.
  await cdp.eval("window.__dua.book.gotoInstant(window.__dua.book.max)");
  await cdp.waitIdle();
  await sleep(400);
  const pcountBefore = await cdp.eval(
    "document.querySelectorAll('.page-body p[contenteditable]').length"
  );
  await cdp.eval(`(() => {
    const ps = [...document.querySelectorAll('.page-body p[contenteditable]')];
    const p = ps[ps.length - 1];
    p.focus();
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(false);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);
  await cdp.key("Enter", { noChar: true });
  await sleep(500);
  assert(
    await cdp.waitFor(
      `document.querySelectorAll('.page-body p[contenteditable]').length > ${pcountBefore}`
    ),
    "Enter opens a blank line"
  );
  const emptyAfterEnter = await cdp.eval(
    "document.querySelectorAll('.page-body p[contenteditable]:empty').length"
  );
  assert(emptyAfterEnter >= 1, "the blank line is an empty paragraph");

  // Backspace at the start of that empty paragraph removes it — not a stuck box.
  await cdp.eval(`(() => {
    const ps = [...document.querySelectorAll('.page-body p[contenteditable]')];
    const p = ps[ps.length - 1];
    p.focus();
    const r = document.createRange();
    r.selectNodeContents(p);
    r.collapse(true);
    const s = getSelection();
    s.removeAllRanges();
    s.addRange(r);
  })()`);
  await cdp.key("Backspace");
  await sleep(800);
  assert(
    await cdp.waitFor(
      "document.querySelectorAll('.page-body p[contenteditable]:empty').length === 0"
    ),
    "Backspace deletes the empty box"
  );
  await save(cdp);

  // A picture is a block; remove its body line two-step, and keep the bytes.
  await cdp.key("n");
  await cdp.waitFor("window.__dua.state.editing === true");
  await cdp.key("Enter", { noChar: true });
  await sleep(400);
  await insert(cdp, "media/p1.png");
  await sleep(900);
  assert(
    await cdp.waitFor("document.querySelectorAll('.page-body p.e-media').length >= 1"),
    "media line becomes a picture block"
  );
  await cdp.eval("window.__dua.book.gotoInstant(window.__dua.book.max)");
  await cdp.waitIdle();
  await sleep(400);
  assert(
    await cdp.eval(
      "[...document.querySelectorAll('.page-body p.e-media')].every(p => p.isContentEditable === false)"
    ),
    "picture block is not caret-editable"
  );
  await cdp.clickSel(".face.cur-right .page-body p.e-media");
  assert(
    await cdp.waitFor("document.querySelectorAll('.e-media.armed').length === 1"),
    "picture is armed by click"
  );
  await cdp.key("Delete");
  await sleep(800);
  assert(
    await cdp.waitFor("document.querySelectorAll('.page-body p.e-media').length === 0"),
    "second delete removes the picture line"
  );
  await save(cdp);
  const noMediaBody = await bodyAll();
  assert(!noMediaBody.includes("media/p1.png"), "picture line leaves the note body");
  assert(
    (await cdp.eval("fetch('/api/media').then(r=>r.json()).then(a=>a.find(m=>m.name==='p1.png'))")) !==
      null,
    "picture bytes remain in the database"
  );

  // Legacy multiple entry rows are folded into one note. Saving consolidates
  // them into the first row and removes the absorbed rows.
  await cdp.eval(`fetch('/api/entries', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '2026-10-01', title: 'legacy', body: 'Legacy second entry.' }),
  })`);
  assert((await count()) === 2, "legacy second row exists");
  await cdp.goto(APP_URL);
  assert((await count()) === 2, "boot sees two rows");
  assert(
    await cdp.eval("window.__dua.state.note.body.includes('Legacy second entry.')"),
    "boot folds legacy rows into the one note"
  );
  assertNoBoxes(cdp, "folded legacy rows render with no date/title boxes");
  await cdp.key("Enter");
  await sleep(950);
  await cdp.waitIdle();
  await cdp.key("e");
  await cdp.waitFor("window.__dua.state.editing === true");
  await cdp.waitIdle();
  await save(cdp);
  assert((await count()) === 1, "save consolidates to one row");
  const merged = await bodyAll();
  assert(merged.includes("First light"), "first row words remain");
  assert(merged.includes("Legacy second entry."), "legacy row words remain");
  assertNoBoxes(cdp, "consolidated book has no boxes");

  // The index row is one note with a page range, not a list of entries.
  await cdp.key("i");
  await cdp.waitFor("!document.getElementById('index-overlay').hidden");
  assert(
    await cdp.eval("document.querySelectorAll('#index-list li').length === 1"),
    "index lists exactly one note"
  );
  assert(
    await cdp.eval("document.querySelector('#index-list .idx-page').textContent.includes('1')"),
    "index shows a page range"
  );

  // Phone: one page, no overflow, edit page fits.
  cdp.close();
  chrome.kill();
  chrome = await startChrome(CDP_PORT + 1, "420,820");
  const phone = await CDP.connect(CDP_PORT + 1);
  await phone.goto(APP_URL);
  assert(await phone.eval("window.__dua.book.single === true"), "phone is one page at a time");
  await openBook(phone);
  assertNoOverflow(phone, "phone view page fits");
  await phone.key("i");
  await phone.waitFor("!document.getElementById('index-overlay').hidden");
  await phone.clickSel("#index-new");
  assert(await phone.waitFor("window.__dua.state.editing === true"), "phone plus opens edit");
  assertNoOverflow(phone, "phone edit page fits");
  assert(
    await phone.eval("document.querySelectorAll('.page-body p[contenteditable]').length >= 1"),
    "phone edit is editable"
  );
  await phone.eval(`window.__dua.book.gotoInstant(1)`);
  await phone.waitIdle();
  assertNoOverflow(phone, "phone page one fits with text");

  console.log("exceptions", cdp.exceptions.concat(phone.exceptions));
  phone.close();
} finally {
  if (chrome) chrome.kill();
  server.kill();
}

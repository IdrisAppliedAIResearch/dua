// ONE NOTE. The book is a single continuous document, not a list of entries.
// The server still stores entries (the exported JSON is an archive), but the
// client folds them into one note on boot: their bodies in reading order,
// separated by the blank line that the author's own paragraphs use.
export const state = {
  entries: [],          // raw rows from /api/entries
  note: { id: null, body: "" },
  mode: "closed",
  spread: 0,
  editing: false,
  offline: false,
};

export function combineEntries(entries) {
  const bodies = entries.map((e) => (e.body || "").trim()).filter((b) => b.length);
  return {
    id: entries.length ? entries[0].id : null,
    body: bodies.join("\n\n"),
  };
}

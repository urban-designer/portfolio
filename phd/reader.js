"use strict";

const manuscript = document.querySelector("#manuscript");
const contents = document.querySelector("#contents-list");
const paperStyle = document.querySelector("#paper-style");
const dialog = document.querySelector("#figure-dialog");
const isLocal = ["127.0.0.1", "localhost"].includes(location.hostname);
const isPreview = isLocal && new URLSearchParams(location.search).get("preview") === "1";
const sourceNumbers = new Map();
const sourcesById = new Map();
const figuresById = new Map();
const occurrences = new Map();
let citationNote, activeMarker;

function el(tag, value = "", className = "") {
  const element = document.createElement(tag);
  if (value) element.textContent = value;
  if (className) element.className = className;
  return element;
}

function safeURL(value) {
  try {
    const url = new URL(value);
    if (["https:", "http:"].includes(url.protocol)) return url.href;
  } catch { /* Keep incomplete addresses as plain text in the preview. */ }
  return "";
}

function textWithLinks(parent, text) {
  const pattern = /\[\[(fig:)?([a-z0-9-]+)\]\]|https?:\/\/[^\s<>"\[\]]+/g;
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    parent.append(text.slice(end, match.index));
    if (match[1] && figuresById.has(match[2])) {
      const {item, number} = figuresById.get(match[2]);
      const link = el("a", "Fig. " + number, "fig-mark");
      link.href = "#figure-" + item.id;
      link.addEventListener("click", event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || !item.src) return;
        event.preventDefault();
        openFigure(item, number, item.src);
      });
      parent.append(link);
    } else if (match[2]) {
      const id = match[2];
      const number = sourceNumbers.get(id);
      if (number && !match[1]) {
        const link = el("a", "[" + number + "]", "ref-mark");
        link.href = "#source-" + id;
        const uses = occurrences.get(id);
        link.id = "cite-" + id + "-" + (uses.length + 1);
        uses.push(link);
        link.setAttribute("aria-label", "Inspect reference " + number + ", " + sourcesById.get(id).title);
        link.setAttribute("aria-expanded", "false");
        link.addEventListener("click", event => {
          if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
          event.preventDefault();
          inspectSource(link, id);
        });
        parent.append(link);
      } else {
        parent.append(el("span", match[0], "missing-citation"));
      }
    } else {
      const clean = match[0].replace(/[.,;:!?]+$/, "");
      const url = safeURL(clean);
      if (url) {
        const link = el("a", clean);
        link.href = url;
        parent.append(link, match[0].slice(clean.length));
      } else parent.append(match[0]);
    }
    end = match.index + match[0].length;
  }
  parent.append(text.slice(end));
  return parent;
}

function prose(text) {
  const block = el("div", "", "prose");
  for (const paragraph of text.trim().split(/\n\s*\n/).filter(Boolean)) {
    block.append(textWithLinks(el("p"), paragraph));
  }
  return block;
}

function jump(target, label, page) {
  const item = el("li", "", page ? "sub" : "");
  const link = el("a");
  link.href = "#" + target;
  if (page) link.append(el("span", String(page).padStart(2, "0")), el("span", label));
  else link.textContent = label;
  item.append(link);
  contents.append(item);
}

function printScope(scope) {
  document.body.dataset.print = scope;
  if (scope === "proposal") {
    // Measure using the actual print stylesheet and A4 content width before opening the dialog.
    paperStyle.media = "all";
    const ruler = el("div", "", "paper-height");
    document.body.append(ruler);
    const maxHeight = ruler.getBoundingClientRect().height;
    const longPages = Array.from(document.querySelectorAll(".leaf")).flatMap((page, i) =>
      page.getBoundingClientRect().height > maxHeight + 1 ? [i + 1] : []);
    ruler.remove();
    paperStyle.media = "print";
    if (longPages.length && !window.confirm("Page " + longPages.join(", ") +
        " runs beyond one A4 sheet. Edit the text to keep the main proposal to four pages, or continue to inspect the print preview.")) {
      delete document.body.dataset.print;
      return;
    }
  }
  window.print();
}
window.addEventListener("afterprint", () => { delete document.body.dataset.print; });

function section(id, title, printLabel, printMode) {
  const block = el("section", "", "document");
  block.id = id;
  const tools = el("div", "", "document-header");
  tools.append(el("h2", title, "section-title"));
  if (printLabel) {
    const print = el("button", printLabel, "print-button");
    print.type = "button";
    print.addEventListener("click", () => printScope(printMode));
    tools.append(print);
  }
  block.append(tools);
  manuscript.append(block);
  jump(id, title);
  return block;
}

function editionMeta(copy, className = "edition-meta") {
  return el("p", copy, className);
}

function wordCount(value) {
  return value.replace(/\[\[[^\]]+\]\]/g, " ").trim().split(/\s+/).filter(Boolean).length;
}

function renderDocuments(data) {
  data.sources.forEach((source, i) => {
    sourceNumbers.set(source.id, i + 1);
    sourcesById.set(source.id, source);
    occurrences.set(source.id, []);
  });
  data.figures.forEach((item, i) => figuresById.set(item.id, {item, number: i + 1}));
  const status = data.status === "Application edition" ? data.status : "Working draft";
  document.querySelector("#edition-status").textContent = status;
  const signature = "Seunghu Kim · ETH Zürich · " + status;
  const statement = section("motivation", "Motivation statement", "Print statement", "motivation");
  statement.append(editionMeta(wordCount(data.motivation) + " / 200 words"), editionMeta(signature, "print-only byline"), prose(data.motivation));
  for (const mark of statement.querySelectorAll(".ref-mark")) {
    const source = sourcesById.get(mark.hash.slice("#source-".length));
    const url = safeURL(source.url);
    const footnote = el(url ? "a" : "span", url ? mark.textContent : " (" + source.title + ")", "statement-ref");
    if (url) footnote.href = url;
    mark.after(footnote);
  }
  const outline = section("proposal", data.title || "Research proposal", "Print proposal + addenda", "proposal");
  if (data.subtitle) outline.append(editionMeta(data.subtitle));
  // The document title can be freely edited; keep the navigation label predictable.
  contents.lastElementChild.firstChild.textContent = "Research proposal";
  for (const [i, page] of data.pages.entries()) {
    const leaf = el("section", "", "leaf");
    leaf.id = "page-" + (i + 1);
    leaf.append(el("div", "Page " + (i + 1) + " of " + data.pages.length, "folio"));
    if (i === 0) {
      leaf.append(el("h2", data.title || "Research proposal", "print-only paper-title"));
      if (data.subtitle) leaf.append(el("p", data.subtitle, "print-only paper-subtitle"));
      leaf.append(editionMeta(signature, "print-only byline"));
    }
    leaf.append(textWithLinks(el("h3"), page.heading || "Untitled page"));
    for (const part of page.sections) {
      if (part.heading) leaf.append(textWithLinks(el("h4"), part.heading));
      leaf.append(prose(part.body));
    }
    outline.append(leaf);
    jump(leaf.id, page.heading.replace(/\[\[[^\]]+\]\]/g, "").trim() || "Untitled page", i + 1);
  }
}

function closeNote(returnFocus = true) {
  if (!citationNote) return;
  citationNote.remove();
  activeMarker.setAttribute("aria-expanded", "false");
  activeMarker.removeAttribute("aria-controls");
  if (returnFocus) activeMarker.focus({preventScroll: true});
  activeMarker = citationNote = null;
}

function inspectSource(marker, id) {
  const wasOpen = marker === activeMarker;
  closeNote(false);
  if (wasOpen) return;
  const source = sourcesById.get(id);
  const number = sourceNumbers.get(id);
  const note = el("aside", "", "citation-note");
  note.id = "citation-note";
  note.setAttribute("aria-label", "Reference " + number);
  note.tabIndex = -1;
  const bar = el("div", "", "note-bar");
  bar.append(el("strong", "Reference " + number));
  const close = el("button", "Close ×");
  close.type = "button";
  close.addEventListener("click", () => closeNote());
  bar.append(close);
  note.append(bar, el("cite", source.title));
  note.append(el("div", [source.author, source.publication, source.year].filter(Boolean).join(" · ")));
  if (source.locator) note.append(el("div", source.locator, "source-locator"));
  for (const {item, number: figureNumber} of figuresById.values()) {
    if (item.sourceId !== id || !item.src) continue;
    const plate = el("button", "", "source-plate");
    plate.type = "button";
    const thumbnail = el("img");
    thumbnail.alt = item.alt;
    thumbnail.src = item.src;
    plate.append(thumbnail, el("span", "Fig. " + figureNumber + ". " + item.caption));
    plate.addEventListener("click", () => openFigure(item, figureNumber, item.src));
    note.append(plate);
  }
  const actions = el("div", "", "note-actions");
  if (safeURL(source.url)) {
    const original = el("a", "Open source ↗");
    original.href = safeURL(source.url);
    original.target = "_blank"; original.rel = "noopener noreferrer";
    actions.append(original);
  }
  const entry = el("a", "Bibliography entry");
  entry.href = "#source-" + id;
  actions.append(entry);
  note.append(actions);
  const paragraph = marker.closest("p, h3, h4, figcaption");
  (paragraph || marker).after(note);
  marker.setAttribute("aria-expanded", "true");
  marker.setAttribute("aria-controls", note.id);
  activeMarker = marker; citationNote = note;
  note.focus({preventScroll:true});
  if (note.getBoundingClientRect().bottom > innerHeight) note.scrollIntoView({block:"nearest"});
}

function addHeading(parent, id, title) {
  const heading = el("h3", title);
  heading.id = id;
  parent.append(heading);
  jump(id, title);
  contents.lastElementChild.className = "supplement";
}

function citationIndex() {
  const chapters = [["motivation", "Statement"], ...[1, 2, 3, 4].map(n => ["page-" + n, "p. " + n]), ["addenda", "Addenda"]];
  const matrix = el("details", "", "citation-index");
  matrix.append(el("summary", "Explore citations by page"));
  const table = el("table");
  table.setAttribute("aria-label", "Citation locations by source and page");
  const head = table.createTHead().insertRow();
  for (const label of ["Source", ...chapters.map(ch => ch[1])]) {
    const th = el("th", label); th.scope = "col"; head.append(th);
  }
  const body = table.createTBody();
  for (const [id, source] of sourcesById) {
    const row = body.insertRow();
    const title = el("th"); title.scope = "row";
    const entry = el("a", "[" + sourceNumbers.get(id) + "] " + source.title);
    entry.href = "#source-" + id; title.append(entry); row.append(title);
    for (const [chapterId, label] of chapters) {
      const uses = occurrences.get(id).filter(mark => mark.closest(".leaf, .document")?.id === chapterId);
      const cell = row.insertCell();
      if (!uses.length) { cell.textContent = "–"; continue; }
      const link = el("a", String(uses.length));
      link.href = "#" + uses[0].id;
      link.setAttribute("aria-label", source.title + ", " + label + ", " + uses.length + " citation(s). Go to first passage.");
      link.addEventListener("click", () => inspectSource(uses[0], id));
      cell.append(link);
    }
  }
  const wrap = el("div", "", "matrix-scroll"); wrap.append(table); matrix.append(wrap);
  return matrix;
}

function openFigure(item, number, src) {
  const image = document.querySelector("#large-figure");
  image.src = src;
  image.alt = item.alt;
  document.querySelector("#figure-label").textContent = "Figure " + number;
  document.querySelector("#large-caption").textContent = [item.caption, item.credit].filter(Boolean).join(" · ");
  dialog.showModal();
}

function renderAddenda(data) {
  if (!data.sources.length && !data.figures.length && !data.timeline.trim()) return;
  const extra = section("addenda", "Addenda", "Print addenda", "addenda");
  if (data.figures.length) {
    addHeading(extra, "illustrations", "Illustrations");
    const list = el("ol", "", "plates");
    data.figures.forEach((item, i) => {
      const entry = el("li");
      const figure = el("figure");
      figure.id = "figure-" + item.id;
      if (item.src) {
        const image = el("img");
        image.alt = item.alt;
        image.src = item.src;
        const button = el("button", "", "enlarge");
        button.type = "button";
        button.setAttribute("aria-label", "Enlarge figure " + (i + 1) + ". " + item.alt);
        button.append(image);
        button.addEventListener("click", () => openFigure(item, i + 1, image.src));
        figure.append(button);
      }
      const caption = el("figcaption", "Figure " + (i + 1) + ". " + item.caption, "figure-caption");
      if (item.credit) caption.append(el("span", item.credit, "figure-credit"));
      if (item.sourceId && sourcesById.has(item.sourceId)) {
        const credit = el("span", "Source ");
        textWithLinks(credit, "[[" + item.sourceId + "]]");
        caption.append(credit);
      }
      figure.append(caption);
      entry.append(figure);
      list.append(entry);
    });
    extra.append(list);
  }
  if (data.sources.length) {
    addHeading(extra, "bibliography", "Bibliography");
    const list = el("ol", "", "ref-list");
    for (const source of data.sources) {
      const item = el("li");
      item.id = "source-" + source.id;
      if (source.author) item.append(source.author + ". ");
      const cite = el("cite", source.title || "Untitled source");
      const url = safeURL(source.url);
      if (url) {
        const link = el("a");
        link.href = url;
        link.append(cite);
        item.append(link);
      } else item.append(cite);
      const publication = [source.publication, source.year].filter(Boolean).join(", ");
      if (publication) item.append(". " + publication);
      if (source.locator) item.append(". " + source.locator);
      list.append(item);
    }
    extra.append(list);
  }
  if (data.timeline.trim()) {
    addHeading(extra, "timeline", "Project timeline");
    extra.append(prose(data.timeline));
  }
  if (data.sources.length) document.getElementById("bibliography").after(citationIndex());
}

function syncLocation() {
  for (const link of contents.querySelectorAll("a")) {
    if (link.hash === location.hash) link.setAttribute("aria-current", "location");
    else link.removeAttribute("aria-current");
  }
}
document.querySelector("#close-figure").addEventListener("click", () => dialog.close());
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && citationNote && !dialog.open) closeNote();
});
const compact = matchMedia("(max-width: 700px)");
const toc = document.querySelector("details.sticky");
function fitContents() { toc.open = !compact.matches; }
fitContents();
compact.addEventListener("change", fitContents);
contents.addEventListener("click", event => {
  if (compact.matches && event.target.closest("a")) toc.open = false;
});
window.addEventListener("hashchange", syncLocation);

async function readEdition() {
  if (isPreview) document.querySelector("#preview-notice").hidden = false;
  try {
    const response = await fetch(isPreview ? "/api/preview" : "edition.json", { cache: "no-cache" });
    if (!response.ok) throw new Error();
    const data = await response.json();
    manuscript.replaceChildren();
    if (!data) {
      manuscript.append(el("h2", "Manuscript in preparation"), el("p", "The motivation statement and research outline will appear here when the first edition is ready."));
      return;
    }
    contents.replaceChildren();
    renderDocuments(data);
    renderAddenda(data);
    syncLocation();
    if (location.hash) document.getElementById(location.hash.slice(1))?.scrollIntoView();
  } catch {
    manuscript.replaceChildren(el("p", "The manuscript could not be loaded. Refresh the page to try again."));
  } finally {
    manuscript.setAttribute("aria-busy", "false");
  }
}
readEdition();

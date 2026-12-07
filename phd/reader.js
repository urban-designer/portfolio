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
let notePinned = false;
let markerLine = 0;
let leaveTimer;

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

function sourceLabel(source) {
  if (source.citationLabel?.trim()) return source.citationLabel.trim();
  const author = source.author?.trim() || source.title?.trim() || "Untitled source";
  return author + ", " + (source.year?.trim() || "n.d.");
}

function referenceLink(token) {
  const key = token.slice(2, -2);
  if (key.startsWith("fig:")) {
    const figure = figuresById.get(key.slice(4));
    if (figure) {
      const {item, number} = figure;
      const link = el("a", "Fig. " + number, "fig-mark");
      link.href = "#figure-" + item.id;
      link.setAttribute("aria-label", "View figure " + number + ", " + item.caption);
      enablePreview(link, item.sourceId, figure);
      return link;
    }
  } else if (sourcesById.has(key)) {
    const source = sourcesById.get(key);
    const number = sourceNumbers.get(key);
    const label = sourceLabel(source);
    const link = el("a", "", "ref-mark");
    link.href = "#source-" + key;
    link.append(el("span", label, "citation-screen"), el("span", "[" + number + "]", "citation-print"));
    const uses = occurrences.get(key);
    link.id = "cite-" + key + "-" + (uses.length + 1);
    uses.push(link);
    link.setAttribute("aria-label", "Inspect reference " + number + ", " + source.title + ", " + label);
    enablePreview(link, key);
    return link;
  }
  return el("span", token, "missing-citation");
}

function textWithLinks(parent, text) {
  const pattern = /\[\[(?:fig:)?[a-z0-9-]+\]\](?:[ \t]*\[\[(?:fig:)?[a-z0-9-]+\]\])*|https?:\/\/[^\s<>"\[\]]+/g;
  let end = 0;
  for (const match of text.matchAll(pattern)) {
    const before = text.slice(end, match.index);
    end = match.index + match[0].length;
    if (match[0].startsWith("[[")) {
      const links = match[0].match(/\[\[(?:fig:)?[a-z0-9-]+\]\]/g).map(referenceLink);
      const hasSource = links.some(link => link.classList.contains("ref-mark"));
      const wrapped = /\(\s*$/.test(before) && /^\s*\)/.test(text.slice(end));
      const wrap = hasSource && !wrapped;
      // Older draft text commonly places the citation just after a sentence-ending period.
      const stop = wrap && before.match(/([.!?])([ \t]*)$/);
      parent.append(stop ? before.slice(0, stop.index) + (stop[2] || " ") : before);
      if (wrap && !stop && /[\p{L}\p{N})\]"'”’]$/u.test(before)) parent.append(" ");
      if (wrap) parent.append(el("span", "(", "citation-screen"));
      for (const [index, link] of links.entries()) {
        if (index) {
          if (hasSource) parent.append(el("span", ";", "citation-screen"));
          parent.append(" ");
        }
        parent.append(link);
      }
      if (wrap) parent.append(el("span", ")", "citation-screen"));
      if (stop) parent.append(stop[1]);
    } else {
      parent.append(before);
      const clean = match[0].replace(/[.,;:!?]+$/, "");
      const url = safeURL(clean);
      if (url) {
        const link = el("a", clean);
        link.href = url;
        parent.append(link, match[0].slice(clean.length));
      } else parent.append(match[0]);
    }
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
  const title = data.title.trim();
  if (title && !/^(?:phd|research) proposal$/i.test(title)) {
    document.querySelector("#manuscript-title").textContent = title;
    document.title = title + " · Seunghu Kim";
  }
  const subtitle = data.subtitle?.trim() || "";
  const subtitleLine = document.querySelector("#manuscript-subtitle");
  subtitleLine.textContent = subtitle;
  subtitleLine.hidden = !subtitle;
  const signature = "Seunghu Kim · " + status;
  const motivation = data.motivation.trim();
  const statement = section("motivation", "Short motivation statement", motivation && "Print statement", "motivation");
  if (motivation) {
    statement.append(editionMeta(wordCount(motivation) + " / 200 words"), editionMeta(signature, "print-only byline"), prose(motivation));
  } else {
    statement.classList.add("empty-document");
  }
  for (const mark of statement.querySelectorAll(".ref-mark")) {
    const source = sourcesById.get(mark.hash.slice("#source-".length));
    const url = safeURL(source.url);
    const footnote = el(url ? "a" : "span", url ? "[" + sourceNumbers.get(source.id) + "]" : " (" + source.title + ")", "statement-ref");
    if (url) footnote.href = url;
    mark.after(footnote);
  }
  const pages = data.pages.map((page, index) => ({
    id: "page-" + (index + 1),
    heading: page.heading.trim(),
    sections: page.sections.filter(part => part.body.trim()),
  })).filter(page => page.sections.length);
  const hasAddenda = data.sources.length || data.figures.length || data.timeline.trim();
  const printLabel = hasAddenda ? "Print proposal + addenda" : "Print proposal";
  const outline = section("proposal", "Research proposal", pages.length && printLabel, "proposal");
  if (!pages.length) {
    outline.classList.add("empty-document");
    return;
  }
  for (const [i, page] of pages.entries()) {
    const leaf = el("section", "", "leaf");
    leaf.id = page.id;
    const pageLabel = "Page " + (i + 1);
    leaf.append(el("div", pageLabel + " of " + pages.length, "folio"));
    if (i === 0) {
      leaf.append(el("h2", data.title || "Research proposal", "print-only paper-title"));
      if (subtitle) leaf.append(el("p", subtitle, "print-only paper-subtitle"));
      leaf.append(editionMeta(signature, "print-only byline"));
    }
    if (page.heading) {
      const heading = el("h3");
      heading.append(el("span", (i + 1) + ".", "section-number"));
      leaf.append(textWithLinks(heading, page.heading));
    }
    const shownFigures = new Set();
    for (const part of page.sections) {
      if (part.heading) leaf.append(textWithLinks(el("h4"), part.heading));
      const body = prose(part.body);
      for (const paragraph of body.querySelectorAll("p")) {
        const plates = [];
        for (const ref of paragraph.querySelectorAll(".fig-mark")) {
          const id = ref.hash.slice("#figure-".length);
          const figure = figuresById.get(id);
          if (figure && !shownFigures.has(id)) {
            shownFigures.add(id);
            plates.push(figurePlate(figure.item, figure.number, true));
          }
        }
        paragraph.after(...plates);
      }
      leaf.append(body);
    }
    outline.append(leaf);
    jump(leaf.id, page.heading.replace(/\[\[[^\]]+\]\]/g, "").trim() || pageLabel, i + 1);
  }
}

function closeNote(returnFocus = false) {
  clearTimeout(leaveTimer);
  if (!citationNote) return;
  citationNote.remove();
  activeMarker.setAttribute("aria-expanded", "false");
  activeMarker.removeAttribute("aria-controls");
  if (returnFocus) activeMarker.focus({preventScroll: true});
  activeMarker = citationNote = null;
  notePinned = false;
}

function positionNote() {
  if (!citationNote || dialog.open) return;
  const lines = activeMarker.getClientRects();
  const anchor = lines[Math.min(markerLine, lines.length - 1)] || activeMarker.getBoundingClientRect();
  const viewport = window.visualViewport;
  const left = viewport?.offsetLeft || 0;
  const top = viewport?.offsetTop || 0;
  const right = left + (viewport?.width || document.documentElement.clientWidth);
  const bottom = top + (viewport?.height || innerHeight);
  if (anchor.bottom <= top || anchor.top >= bottom || anchor.right <= left || anchor.left >= right) {
    closeNote();
    return;
  }
  const inset = 8;
  const below = bottom - anchor.bottom - inset;
  const above = anchor.top - top - inset;
  citationNote.style.maxWidth = (right - left - inset * 2) + "px";
  citationNote.style.maxHeight = Math.max(1, below, above) + "px";
  const card = citationNote.getBoundingClientRect();
  const x = Math.min(right - inset - card.width, Math.max(left + inset, anchor.left - 12));
  // Keep the card touching the marker so a slow pointer can cross into it.
  const y = below >= card.height || below >= above ? anchor.bottom : anchor.top - card.height;
  citationNote.style.left = x + "px";
  citationNote.style.top = y + "px";
}

function scheduleClose() {
  clearTimeout(leaveTimer);
  leaveTimer = setTimeout(() => {
    if (!citationNote || notePinned || dialog.open) return;
    const focus = document.activeElement;
    if (activeMarker !== focus && !citationNote.contains(focus) &&
        !activeMarker.matches(":hover") && !citationNote.matches(":hover")) closeNote();
  }, 220);
}

function modifiedClick(event) {
  return event.metaKey || event.ctrlKey || event.shiftKey || event.altKey;
}

function enablePreview(marker, id, figure) {
  marker.setAttribute("aria-expanded", "false");
  marker.addEventListener("pointerenter", event => {
    if (event.pointerType === "touch" || notePinned || citationNote?.contains(document.activeElement)) return;
    inspectReference(marker, id, figure, event);
  });
  marker.addEventListener("pointerleave", scheduleClose);
  marker.addEventListener("focus", () => inspectReference(marker, id, figure));
  marker.addEventListener("click", event => {
    if (modifiedClick(event)) return;
    if (figure) {
      if (!figure.item.src) return;
      event.preventDefault();
      marker.focus({preventScroll: true});
      notePinned = true;
      openFigure(figure.item, figure.number, figure.item.src);
      return;
    }
    event.preventDefault();
    if (activeMarker === marker && notePinned) {
      closeNote();
      return;
    }
    inspectReference(marker, id);
    notePinned = true;
  });
}

function inspectReference(marker, id, figure, pointer) {
  clearTimeout(leaveTimer);
  if (marker === activeMarker) return;
  closeNote();
  const source = sourcesById.get(id);
  const label = figure ? "Figure " + figure.number : "Reference " + sourceNumbers.get(id);
  const note = el("span", "", "citation-note");
  note.id = "citation-note";
  note.setAttribute("role", "region");
  note.setAttribute("aria-label", label);
  const bar = el("span", "", "note-bar");
  bar.append(el("strong", label));
  const close = el("button", "Close ×");
  close.type = "button";
  close.addEventListener("click", () => closeNote(true));
  bar.append(close);
  note.append(bar);
  if (source) {
    note.append(el("cite", source.title));
    note.append(el("span", [source.author, source.publication, source.year].filter(Boolean).join(" · "), "source-author"));
    if (source.locator) note.append(el("span", source.locator, "source-locator"));
  }
  const plates = figure ? [figure] : [...figuresById.values()].filter(record => record.item.sourceId === id);
  for (const {item, number: figureNumber} of plates) {
    if (!item.src) continue;
    const plate = el("button", "", "source-plate");
    plate.type = "button";
    const thumbnail = el("img");
    thumbnail.alt = item.alt;
    thumbnail.src = item.src;
    plate.append(thumbnail, el("span", "Fig. " + figureNumber + ". " + item.caption));
    plate.addEventListener("click", () => {
      notePinned = true;
      plate.focus({preventScroll: true});
      openFigure(item, figureNumber, item.src);
    });
    note.append(plate);
    if (item.credit) note.append(el("span", item.credit, "plate-credit"));
  }
  const actions = el("span", "", "note-actions");
  if (source && safeURL(source.url)) {
    const original = el("a", "Open source ↗");
    original.href = safeURL(source.url);
    original.target = "_blank"; original.rel = "noopener noreferrer";
    actions.append(original);
  }
  const entry = el("a", figure ? "Figure in addenda" : "Bibliography entry");
  entry.href = figure ? "#figure-" + figure.item.id : "#source-" + id;
  entry.addEventListener("click", event => {
    if (!modifiedClick(event)) requestAnimationFrame(() => closeNote());
  });
  actions.append(entry);
  note.append(actions);
  note.addEventListener("pointerenter", () => clearTimeout(leaveTimer));
  note.addEventListener("pointerleave", scheduleClose);
  marker.after(note);
  marker.setAttribute("aria-expanded", "true");
  marker.setAttribute("aria-controls", note.id);
  activeMarker = marker; citationNote = note;
  markerLine = pointer ? Math.max(0, Array.from(marker.getClientRects()).findIndex(rect =>
    pointer.clientX >= rect.left && pointer.clientX <= rect.right &&
    pointer.clientY >= rect.top && pointer.clientY <= rect.bottom)) : 0;
  positionNote();
}

function addHeading(parent, id, title) {
  const heading = el("h3", title);
  heading.id = id;
  parent.append(heading);
  jump(id, title);
  contents.lastElementChild.className = "supplement";
}

function citationIndex() {
  const chapters = [];
  if (!document.getElementById("motivation").classList.contains("empty-document")) chapters.push(["motivation", "Statement"]);
  document.querySelectorAll(".leaf").forEach((page, index) => chapters.push([page.id, "p. " + (index + 1)]));
  chapters.push(["addenda", "Addenda"]);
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
      link.addEventListener("click", event => {
        if (modifiedClick(event)) return;
        requestAnimationFrame(() => {
          uses[0].focus({preventScroll: true});
          inspectReference(uses[0], id);
          notePinned = true;
        });
      });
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

function figurePlate(item, number, inText) {
  const figure = el("figure", "", inText ? "text-plate" : "");
  if (!inText) figure.id = "figure-" + item.id;
  if (item.src) {
    const image = el("img");
    image.alt = item.alt;
    image.src = item.src;
    const button = el("button", "", "enlarge");
    button.type = "button";
    button.setAttribute("aria-label", "Enlarge figure " + number + ". " + item.alt);
    button.append(image);
    button.addEventListener("click", () => openFigure(item, number, image.src));
    figure.append(button);
  }
  const caption = el("figcaption", "", "figure-caption");
  caption.append(el("strong", "Fig. " + number + ". "), item.caption);
  if (item.credit) caption.append(el("span", item.credit, "figure-credit"));
  if (inText) {
    const entry = el("a", "Figure record");
    entry.href = "#figure-" + item.id;
    caption.append(entry);
  } else if (item.sourceId && sourcesById.has(item.sourceId)) {
    const credit = el("span", "Source ");
    textWithLinks(credit, "[[" + item.sourceId + "]]");
    caption.append(credit);
  }
  figure.append(caption);
  return figure;
}

function renderAddenda(data) {
  if (!data.sources.length && !data.figures.length && !data.timeline.trim()) return;
  const extra = section("addenda", "Addenda", "Print addenda", "addenda");
  if (data.figures.length) {
    addHeading(extra, "illustrations", "Illustrations");
    const list = el("ol", "", "plates");
    data.figures.forEach((item, i) => {
      const entry = el("li");
      entry.append(figurePlate(item, i + 1, false));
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
      const labelledDate = source.citationLabel?.match(/(?:^|,\s*)((?:\d{4}|n\.d\.)-?[a-z]?)$/i)?.[1];
      const publication = [source.publication, labelledDate || source.year || "n.d."].filter(Boolean).join(", ");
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
  if (event.key === "Escape" && citationNote && !dialog.open) {
    closeNote(citationNote.contains(document.activeElement));
  }
});
function dismissOutside(event) {
  if (citationNote && !dialog.open && !activeMarker.contains(event.target) && !citationNote.contains(event.target)) closeNote();
}
document.addEventListener("pointerdown", dismissOutside);
document.addEventListener("focusin", dismissOutside);
window.addEventListener("resize", positionNote);
window.addEventListener("scroll", positionNote, {passive: true});
window.visualViewport?.addEventListener("resize", positionNote);
window.visualViewport?.addEventListener("scroll", positionNote);
window.addEventListener("beforeprint", () => closeNote());
const toc = document.querySelector(".paper-menu");
contents.addEventListener("click", event => {
  if (event.target.closest("a")) toc.open = false;
});
document.addEventListener("pointerdown", event => {
  if (toc.open && !toc.contains(event.target)) toc.open = false;
});
toc.addEventListener("keydown", event => {
  if (event.key === "Escape") {
    toc.open = false;
    toc.querySelector("summary").focus();
  }
});
window.addEventListener("hashchange", syncLocation);

async function readEdition() {
  if (isPreview) document.querySelector("#preview-notice").hidden = false;
  try {
    const response = await fetch(isPreview ? "/api/preview" : "edition.json?v=10", { cache: "no-cache" });
    if (!response.ok) throw new Error();
    const data = (await response.json()) ?? {
      title: "", motivation: "", pages: [], sources: [], figures: [], timeline: ""
    };
    manuscript.replaceChildren();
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

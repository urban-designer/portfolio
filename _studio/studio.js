"use strict";

const get = (id) => document.getElementById(id);
const workspace = get("workspace");
const dialog = get("dialog");
const state = {
  revision: null, draft: null, dirty: false, busy: false, conflict: false,
  view: "manuscript", page: -1, source: null, figure: null, addendum: "figures", query: "",
};
let fieldCounter = 0;
let loadingImage = false;
let editNumber = 0;
let autosaveTimer;
let pendingSave;

function node(tag, className, value) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  if (value !== undefined) element.textContent = value;
  return element;
}
function action(label, onClick, className = "quiet") {
  const element = node("button", className, label);
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
}
function field(label, control, hint = "") {
  const wrap = node("div", "field");
  const id = "studio-field-" + (++fieldCounter);
  const title = node("label", "", label);
  title.htmlFor = id;
  control.id = id;
  wrap.append(title, control);
  if (hint) {
    const description = node("p", "hint", hint);
    description.id = id + "-hint";
    control.setAttribute("aria-describedby", description.id);
    wrap.append(description);
  }
  return wrap;
}
function bound(record, key, options = {}) {
  const element = node(options.rows ? "textarea" : "input", options.prose ? "prose" : "");
  if (options.rows) element.rows = options.rows;
  else element.type = options.type || "text";
  element.value = record[key] || "";
  element.addEventListener("input", () => {
    record[key] = element.value;
    changed();
    if (options.after) options.after(element.value);
  });
  return element;
}
function heading(title, description = "") {
  const wrap = node("div", "section-head");
  const text = node("div");
  text.append(node("h2", "", title));
  if (description) text.append(node("p", "hint", description));
  wrap.append(text);
  return wrap;
}
function pick(options, value) {
  const select = node("select");
  for (const [id, name] of options) {
    const option = node("option", "", name);
    option.value = id;
    select.append(option);
  }
  select.value = value;
  return select;
}
function railButton(label, selected, onClick) {
  const element = action(label, onClick);
  if (selected) element.setAttribute("aria-current", "true");
  return element;
}
function layout(label) {
  const wrap = node("div", "layout");
  const rail = node("nav", "rail");
  rail.setAttribute("aria-label", label);
  rail.append(node("p", "rail-heading", label));
  const paper = node("section", "paper");
  wrap.append(rail, paper);
  workspace.replaceChildren(wrap);
  return {rail, paper};
}
function notify(message, kind = "") {
  if (get("state").textContent !== message) get("state").textContent = message;
  get("state").parentElement.dataset.kind = kind;
}
function controls() {
  const unavailable = state.busy || !state.draft || loadingImage;
  get("save").disabled = unavailable || state.conflict || !state.dirty;
  get("release").disabled = get("preview").disabled = unavailable || state.conflict;
  get("backup").hidden = !state.conflict;
  get("reload").hidden = !state.conflict && !!state.draft;
  get("reload").disabled = state.busy;
  workspace.setAttribute("aria-busy", String(state.busy || !state.draft));
}
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  if (state.conflict || state.busy) return;
  autosaveTimer = setTimeout(() => saveSnapshot().catch(showError), 950);
}
function changed() {
  editNumber++;
  state.dirty = true;
  get("handoff").hidden = true;
  if (!state.conflict) notify("Unsaved changes");
  scheduleAutosave();
  controls();
}
function confirmAction(title, copy, label) {
  get("dialog-heading").textContent = title;
  get("dialog-copy").textContent = copy;
  get("dialog-confirm").textContent = label;
  dialog.returnValue = "cancel";
  return new Promise(resolve => {
    dialog.addEventListener("close", () => resolve(dialog.returnValue === "confirm"), {once: true});
    dialog.showModal();
  });
}
async function api(path, method = "GET", data) {
  const options = {method, cache: "no-store"};
  if (data !== undefined) {
    options.headers = {"Content-Type": "application/json"};
    options.body = JSON.stringify(data);
  }
  const res = await fetch("/api/" + path, options);
  const result = await res.json().catch(() => ({}));
  if (!res.ok) {
    const error = new Error(result.error || "The server could not complete this action.");
    error.status = res.status;
    throw error;
  }
  return result;
}
function showError(error) {
  if (error.status === 409) {
    state.conflict = true;
    clearTimeout(autosaveTimer);
    controls();
    notify("A newer draft exists. Download your edits, then reload the saved draft.", "error");
  } else {
    notify(error instanceof TypeError ? "Cannot reach the studio. Restart the local server, then retry." : error.message, "error");
  }
}
async function run(work) {
  if (state.busy) return false;
  state.busy = true;
  workspace.inert = true;
  controls();
  try {
    await work();
    return true;
  } catch (error) {
    showError(error);
    return false;
  } finally {
    state.busy = false;
    workspace.inert = false;
    controls();
  }
}
async function loadDraft() {
  await run(async () => {
    const data = await api("draft");
    state.revision = data.revision;
    state.draft = data.draft;
    const lastPage = Number(sessionStorage.getItem("studio-page") ?? -1);
    state.page = Number.isInteger(lastPage) && lastPage >= -1 && lastPage < state.draft.pages.length ? lastPage : -1;
    state.conflict = state.dirty = false;
    state.source = state.draft.sources[0]?.id;
    state.figure = state.draft.figures[0]?.id;
    render();
    get("handoff").hidden = true;
    notify("Draft loaded · Private autosave on");
  });
}
function saveSnapshot() {
  if (pendingSave) return pendingSave;
  if (!state.dirty || state.conflict) return Promise.resolve();
  const snapshotNumber = editNumber;
  notify("Saving private draft…");
  pendingSave = api("draft", "PUT", {revision: state.revision, draft: state.draft})
    .then(data => {
      state.revision = data.revision;
      state.dirty = editNumber !== snapshotNumber;
      notify(state.dirty ? "Unsaved changes" : "Private draft saved");
      if (state.dirty) scheduleAutosave();
    })
    .finally(() => {
      pendingSave = null;
      controls();
    });
  return pendingSave;
}
async function save() {
  clearTimeout(autosaveTimer);
  // A background write may contain an earlier version of the open form.
  while (state.dirty && !state.conflict) await saveSnapshot();
  if (state.conflict) throw Object.assign(new Error("Reload the latest draft."), {status: 409});
}
function words(text) {
  return text.replace(/\[\[[^\[\]\n]*\]\]/g, " ").trim().split(/\s+/).filter(Boolean).length;
}
function uniqueId(prefix) {
  return prefix + "-" + crypto.randomUUID().slice(0, 12);
}
function sourceName(source) {
  return [source.author, source.title, source.year, source.locator].filter(Boolean).join(" · ") || "Untitled source";
}
function sourceOptions() {
  return state.draft.sources.map(source => [source.id, sourceName(source)]);
}
function citeToken(source) { return "[[" + source.id + "]]"; }
function countUses(source) {
  const content = [state.draft.motivation, state.draft.timeline,
    ...state.draft.pages.flatMap(page => [page.heading, ...page.sections.flatMap(section => [section.heading, section.body])])];
  return content.reduce((sum, text) => sum + (text || "").split(citeToken(source)).length - 1, 0);
}
function counter(input, read, limit) {
  const count = node("p", "field-meta");
  function update() {
    const value = words(read());
    count.textContent = limit ? value + " / " + limit + " words" : value + " words";
    count.classList.toggle("over", Boolean(limit && value > limit));
  }
  update();
  input.addEventListener("input", update);
  return count;
}
function writingBlock(record, key, label, limit, includeFigures = false) {
  const block = node("div", "writing-block");
  const editor = writingSurface(record, key);
  editor.setAttribute("aria-label", label);
  const tools = node("div", "writing-tools");
  const cite = action("Cite evidence", () => openEvidencePicker(editor), "text-action");
  // Keep the insertion point when the author reaches for a toolbar control.
  cite.addEventListener("mousedown", event => event.preventDefault());
  editor.addEventListener("keydown", event => {
    if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "e") {
      event.preventDefault();
      openEvidencePicker(editor);
    }
  });
  cite.setAttribute("aria-keyshortcuts", "Control+Shift+E Meta+Shift+E");
  cite.title = "Search or add a passage (⌘/Ctrl + Shift + E)";
  tools.append(cite);
  const figures = includeFigures ? state.draft.figures.filter(figure => figure.include) : [];
  if (figures.length) {
    const figure = pick([["", "Insert figure…"], ...figures.map((item, i) =>
      [item.id, "Figure " + (i + 1) + (item.caption ? " · " + item.caption : "")])], "");
    figure.setAttribute("aria-label", "Insert figure");
    let restoreFigureSelection;
    figure.addEventListener("pointerdown", () => { restoreFigureSelection = captureWritingSelection(editor); });
    figure.addEventListener("change", () => {
      if (!figure.value) return;
      editor.focus();
      restoreFigureSelection?.();
      putWritingMarker(editor, "fig:" + figure.value);
      figure.value = "";
    });
    tools.append(figure);
  }
  tools.append(counter(editor, () => record[key], limit));
  block.append(editor, tools);
  return block;
}
function selectPage(index) {
  state.page = index;
  sessionStorage.setItem("studio-page", String(index));
  render();
  workspace.querySelector("h2")?.scrollIntoView({block: "nearest"});
}
function manuscript() {
  const {rail, paper} = layout("Document contents");
  const draft = state.draft;
  rail.classList.add("document-rail");
  const jump = get("chapter-jump");
  jump.replaceChildren(new Option("Short motivation statement", "-1"));
  draft.pages.forEach((page, idx) => jump.add(new Option((idx + 1) + ". " + (page.heading || "Untitled page"), String(idx))));
  jump.value = String(state.page);
  rail.append(railButton("Short motivation statement", state.page === -1, () => selectPage(-1)));
  draft.pages.forEach((page, idx) => {
    rail.append(railButton((idx + 1) + ". " + (page.heading || "Untitled page"), state.page === idx, () => selectPage(idx)));
  });
  paper.classList.add("manuscript-paper");
  if (state.page === -1) {
    paper.append(heading("Short motivation statement"), writingBlock(draft, "motivation", "Statement", 200));
    return;
  }
  const page = draft.pages[state.page];
  const pageNumber = state.page + 1;
  const pageLabel = () => page.heading.trim() || "Proposal page " + pageNumber;
  const title = heading(pageLabel());
  const settings = node("details", "source-details page-settings");
  settings.append(node("summary", "", "Page settings"));
  settings.append(field("Page heading", bound(page, "heading", {after: () => {
    title.querySelector("h2").textContent = pageLabel();
    const navLabel = pageNumber + ". " + pageLabel();
    rail.querySelectorAll("button")[pageNumber].textContent = navLabel;
    jump.options[pageNumber].text = navLabel;
  }})));
  if (state.page === 0) {
    const status = pick([["Working draft", "Working draft"], ["Application edition", "Application edition"]], draft.status);
    status.addEventListener("change", () => {draft.status = status.value; changed();});
    settings.append(field("Research title", bound(draft, "title")), field("Subtitle", bound(draft, "subtitle")),
      field("Edition status", status));
  }
  paper.append(node("p", "folio-label", "Proposal · " + pageNumber + " of 4"), title);
  page.sections.forEach((section, index) => {
    const sectionLabel = () => section.heading.trim() || "Section " + (index + 1);
    const subheading = node("h3", "writing-heading", sectionLabel());
    const block = writingBlock(section, "body", sectionLabel(), undefined, true);
    const sectionSettings = node("div", "section-settings");
    sectionSettings.append(field("Section " + (index + 1) + " heading", bound(section, "heading", {after: () => {
      subheading.textContent = sectionLabel();
      block.querySelector(".writing-surface").setAttribute("aria-label", sectionLabel());
    }})));
    if (page.sections.length > 1) {
      sectionSettings.append(action("Remove section", async () => {
        if (!await confirmAction("Remove this section?", "Its heading and text will be removed from the draft.", "Remove section")) return;
        page.sections.splice(index, 1);
        changed(); render();
      }, "quiet remove"));
    }
    settings.append(sectionSettings);
    paper.append(subheading, block);
  });
  settings.append(action("Add section", () => {
    page.sections.push({heading: "", body: ""});
    changed(); render();
    const details = workspace.querySelector(".page-settings");
    details.open = true;
    const inputs = details.querySelectorAll(".section-settings input");
    inputs[inputs.length - 1].focus();
  }));
  paper.append(settings);
}

function createSourceRecord(previous) {
  return {
    id: uniqueId("source"), title: previous?.title || "", author: previous?.author || "",
    year: previous?.year || "", publication: previous?.publication || "", url: previous?.url || "",
    citationLabel: previous?.citationLabel || "",
    locator: "", quote: "", notes: "", tags: [],
  };
}
function matchesSource(source, query = "") {
  const terms = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  const searchable = [sourceName(source), source.citationLabel, source.publication, source.url,
    source.quote, source.notes, ...source.tags.map(tag => "#" + tag)].join(" ").toLowerCase();
  return terms.every(term => searchable.includes(term));
}
function addSource(previous) {
  const source = createSourceRecord(previous);
  state.draft.sources.push(source);
  state.source = source.id;
  state.query = "";
  changed();
  render();
  workspace.querySelector(previous ? "[data-locator]" : ".paper input")?.focus();
}
function evidence() {
  const {rail, paper} = layout("Sources & reading notes");
  const list = node("div", "collection");
  const search = node("input");
  search.type = "search";
  search.value = state.query;
  const redraw = () => {
    list.replaceChildren();
    for (const source of state.draft.sources) {
      if (!matchesSource(source, state.query)) continue;
      const button = action("", () => {state.source = source.id; render();}, "record-button");
      button.append(node("strong", "", source.title || "Untitled source"));
      const detail = [source.author, source.year, source.locator, ...source.tags.map(tag => "#" + tag)].filter(Boolean).join(" · ");
      if (detail) button.append(node("small", "", detail));
      if (source.id === state.source) button.setAttribute("aria-current", "true");
      list.append(button);
    }
    if (!list.children.length) list.append(node("p", "hint", state.query.trim() ? "No matching sources." : "Your library is empty."));
  };
  search.addEventListener("input", () => {state.query = search.value; redraw();});
  const add = action("Add source", () => addSource());
  rail.append(field("Search evidence", search), add, list);
  redraw();
  const source = state.draft.sources.find(item => item.id === state.source);
  if (!source) {
    paper.append(heading("Evidence library"), node("p", "empty", "Choose Add source to record a passage."));
    return;
  }
  const title = heading(source.title || "Untitled source");
  title.append(action("Add another passage", () => addSource(source)));
  const locator = bound(source, "locator", {after: redraw});
  locator.dataset.locator = "";
  const book = field("Source title", bound(source, "title", {after: value => {
    title.querySelector("h2").textContent = value || "Untitled source"; redraw();
  }}));
  const tags = node("input");
  tags.value = source.tags.join(", ");
  tags.addEventListener("input", () => {
    source.tags = [...new Set(tags.value.split(",").map(tag => tag.trim()).filter(Boolean))];
    changed(); redraw();
  });
  const quote = bound(source, "quote", {rows: 4, prose: true, after: redraw});
  const locationAndTags = node("div", "field-grid");
  locationAndTags.append(field("Page or other locator", locator), field("Tags", tags, "Separate tags with commas."));
  paper.append(title, book, field("Quoted passage", quote), locationAndTags);
  const bibliography = node("details", "source-details");
  bibliography.append(node("summary", "", "Author, source link and publication details"));
  const grid = node("div", "field-grid");
  grid.append(field("Author or organisation", bound(source, "author", {after: redraw})),
    field("Year", bound(source, "year", {after: redraw})),
    field("Publisher or publication", bound(source, "publication", {after: redraw})),
    field("Source link", bound(source, "url", {type: "url", after: redraw})));
  bibliography.append(grid, field("In-text citation label (optional)", bound(source, "citationLabel", {after: redraw}),
    "For example, da Cunha, 2018."));
  const notes = node("details", "source-details");
  notes.append(node("summary", "", "Private reading notes"), field("Reading notes", bound(source, "notes", {rows: 4, after: redraw})));
  const options = node("details", "source-details");
  options.append(node("summary", "", "Citation and source options"));
  const copy = node("div", "citation-row");
  const token = node("input");
  token.readOnly = true; token.value = citeToken(source);
  copy.append(field("Citation marker", token), action("Copy citation", async () => {
    try { await navigator.clipboard.writeText(token.value); notify("Citation copied"); }
    catch {token.focus(); token.select(); notify("Citation selected. Use your copy shortcut.");}
  }));
  options.append(copy);
  const uses = countUses(source);
  const figures = state.draft.figures.filter(figure => figure.sourceId === source.id).length;
  const remove = action("Remove source", async () => {
    if (!await confirmAction("Remove this source?", "Its quotation, notes and tags will be removed from the draft.", "Remove source")) return;
    state.draft.sources = state.draft.sources.filter(item => item.id !== source.id);
    state.source = state.draft.sources[0]?.id;
    changed(); render();
  }, "quiet remove");
  remove.disabled = uses + figures > 0;
  const bottom = node("div", "row");
  const usage = [];
  if (uses) usage.push(uses + (uses === 1 ? " manuscript citation" : " manuscript citations"));
  if (figures) usage.push(figures + (figures === 1 ? " linked illustration" : " linked illustrations"));
  const message = usage.length ? usage.join(" and ") + ". Remove these links before deleting the source." : "This source is currently private.";
  bottom.append(node("p", "hint", message), remove);
  options.append(bottom);
  paper.append(bibliography, notes, options);
}
function figurePreview(src) {
  if (/^data:image\/(jpeg|png|webp);base64,/i.test(src)) return src;
  if (/^\.\.\/files\/[\w.%'-]+\.(png|jpe?g|webp)$/i.test(src)) return new URL(src, location.origin + "/phd/").href;
  try {
    const url = new URL(src);
    if (url.protocol === "https:") return url.href;
  } catch {}
  return "";
}
function addenda() {
  const {rail, paper} = layout("Supplementary material");
  const draft = state.draft;
  rail.append(railButton("Project timeline", state.addendum === "timeline", () => {state.addendum = "timeline"; render();}));
  for (const [index, item] of draft.figures.entries()) {
    rail.append(railButton("Figure " + (index + 1) + (item.include ? " · Selected" : ""),
      state.addendum === "figures" && state.figure === item.id, () => {state.figure = item.id; state.addendum = "figures"; render();}));
  }
  rail.append(action("Add figure", () => {
    const figure = {id: uniqueId("figure"), src: "", alt: "", caption: "", credit: "", sourceId: "", include: false};
    draft.figures.push(figure);
    state.figure = figure.id; state.addendum = "figures"; changed(); render();
    workspace.querySelector('input[type="file"]')?.focus();
  }));
  if (state.addendum === "timeline") {
    paper.append(heading("Project timeline"), writingBlock(draft, "timeline", "Timeline"));
    return;
  }
  const item = draft.figures.find(figure => figure.id === state.figure);
  if (!item) {
    paper.append(heading("Illustrations"), node("p", "empty", "Collect photographs, maps and drawings here. Select up to three to accompany your proposal."));
    return;
  }
  const number = draft.figures.indexOf(item) + 1;
  paper.append(heading("Figure " + number));
  const file = node("input");
  file.type = "file"; file.accept = "image/png,image/jpeg,image/webp";
  file.addEventListener("change", async () => {
    const image = file.files[0];
    if (!image) return;
    if (image.size > 2 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(image.type)) {
      notify("Choose a JPEG, PNG or WebP image up to 2 MiB.", "error"); file.value = ""; return;
    }
    loadingImage = true; controls(); file.disabled = true;
    try {
      const reader = new FileReader();
      const src = await new Promise((resolve, reject) => {
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(new Error("The image could not be read."));
        reader.readAsDataURL(image);
      });
      const testImage = new Image();
      testImage.src = src;
      await testImage.decode();
      item.src = src;
      changed(); render();
    } catch { notify("The browser could not open this image. Choose a valid JPEG, PNG or WebP.", "error"); }
    finally { loadingImage = false; file.disabled = false; controls(); }
  });
  const preview = figurePreview(item.src);
  const img = node("img", "photo");
  img.alt = item.alt || "Preview of the selected figure"; img.referrerPolicy = "no-referrer";
  img.hidden = !preview;
  if (preview) img.src = preview;
  paper.append(img);
  paper.append(field(item.src ? "Replace image" : "Upload image", file, "JPEG, PNG or WebP, up to 2 MiB each."));
  const url = node("input");
  url.type = "text";
  url.value = item.src.startsWith("data:") ? "" : item.src;
  url.addEventListener("input", () => {item.src = url.value.trim(); changed();});
  url.addEventListener("change", () => {
    const next = figurePreview(item.src);
    img.hidden = !next;
    if (next) img.src = next;
    else img.removeAttribute("src");
  });
  const source = pick([["", "No linked source"], ...sourceOptions()], item.sourceId || "");
  source.addEventListener("change", () => {item.sourceId = source.value; changed();});
  paper.append(field("Or link an image", url, "Enter an HTTPS image URL or an existing image path in ../files/."),
    field("Alternative text", bound(item, "alt"), "Describe the visual information a reader needs."),
    field("Caption", bound(item, "caption", {rows: 2})),
    field("Credit and permissions", bound(item, "credit")),
    field("Source for this illustration", source, "Optional. Links a selected illustration to its reference in the public edition."));
  const check = node("input"); check.type = "checkbox"; check.checked = item.include;
  const n = draft.figures.filter(figure => figure.include).length;
  check.disabled = !item.include && n >= 3;
  const label = node("label", "check"); label.append(check, document.createTextNode("Include in public edition"));
  check.addEventListener("change", () => {item.include = check.checked; changed(); render(); workspace.querySelector('input[type="checkbox"]')?.focus();});
  paper.append(label, node("p", "hint", n + " of 3 illustrations selected."));
  paper.append(action("Remove figure", async () => {
    if (!await confirmAction("Remove this figure?", "Its image, caption and credit will be removed from this draft.", "Remove figure")) return;
    draft.figures = draft.figures.filter(figure => figure.id !== item.id);
    state.figure = draft.figures[0]?.id; changed(); render();
  }, "quiet remove"));
}
function render() {
  if (!state.draft) return;
  const view = location.hash.slice(1);
  state.view = ["manuscript", "evidence", "addenda"].includes(view) ? view : "manuscript";
  const writing = state.view === "manuscript";
  get("chapter-jump").parentElement.hidden = !writing;
  get("focus-mode").hidden = !writing;
  if (!writing) setWritingFocus(false);
  for (const link of document.querySelectorAll("[data-view]")) {
    if (link.dataset.view === state.view) link.setAttribute("aria-current", "page");
    else link.removeAttribute("aria-current");
  }
  if (state.view === "evidence") evidence();
  else if (state.view === "addenda") addenda();
  else manuscript();
}
get("chapter-jump").addEventListener("change", event => selectPage(Number(event.target.value)));
function setWritingFocus(active) {
  document.body.classList.toggle("writing-focus", active);
  const control = get("focus-mode");
  control.setAttribute("aria-pressed", String(active));
  control.textContent = active ? "Exit focus" : "Focus";
}
let lastWritingSurface;
workspace.addEventListener("focusin", event => {
  if (event.target.matches(".writing-surface")) lastWritingSurface = event.target;
});
get("focus-mode").addEventListener("mousedown", event => event.preventDefault());
get("focus-mode").addEventListener("click", () => {
  const active = !document.body.classList.contains("writing-focus");
  setWritingFocus(active);
  const editor = lastWritingSurface?.isConnected ? lastWritingSurface : workspace.querySelector(".writing-surface");
  editor?.focus({preventScroll: true});
});
const fileMenu = document.querySelector(".file-menu");
fileMenu.addEventListener("click", event => { if (event.target.closest("button")) fileMenu.open = false; });
document.addEventListener("pointerdown", event => {
  if (fileMenu.open && !fileMenu.contains(event.target)) fileMenu.open = false;
});
document.addEventListener("keydown", event => {
  if (event.key !== "Escape" || document.querySelector("dialog[open]")) return;
  if (fileMenu.open) {
    fileMenu.open = false;
    fileMenu.querySelector("summary").focus();
  } else if (document.body.classList.contains("writing-focus")) {
    setWritingFocus(false);
    get("focus-mode").focus();
  }
});
const stickyTools = document.querySelector(".sticky-tools");
new ResizeObserver(() => {
  document.documentElement.style.setProperty("--tools-height", stickyTools.offsetHeight + "px");
}).observe(stickyTools);
get("save").addEventListener("click", () => run(save));
get("preview").addEventListener("click", async () => {
  if (await run(save)) location.assign("/phd/?preview=1");
});
get("release").addEventListener("click", async () => {
  const ok = await confirmAction("Export the public edition?",
    "This saves your draft and replaces the reader’s local edition with your statement, four proposal pages, cited references, timeline and selected figures. Reading notes, tags and uncited sources stay private. The site updates when the edition is deployed.",
    "Export edition");
  if (!ok) return;
  await run(async () => {
    await save();
    await api("publish", "POST", {revision: state.revision});
    get("handoff").hidden = false;
    notify("Public edition exported");
  });
});
get("backup").addEventListener("click", () => {
  const file = new Blob([JSON.stringify({revision: state.revision, draft: state.draft}, null, 2)], {type: "application/json"});
  const url = URL.createObjectURL(file);
  const anchor = node("a"); anchor.href = url; anchor.download = "private-research-draft.json"; anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  notify("Your private draft download includes your reading notes and figures.");
});
get("reload").addEventListener("click", async () => {
  if (state.dirty && !await confirmAction("Reload the saved draft?", "This replaces the edits in this tab with the most recently saved version.", "Reload draft")) return;
  await loadDraft();
});
window.addEventListener("beforeunload", event => {
  if (state.dirty || loadingImage) { event.preventDefault(); event.returnValue = ""; }
});
window.addEventListener("hashchange", render);
loadDraft();

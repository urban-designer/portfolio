"use strict";

function openEvidencePicker(textarea) {
  const restoreSelection = captureWritingSelection(textarea);
  const picker = node("dialog", "evidence-picker");
  const title = node("h2", "", "Cite a passage");
  title.id = "evidence-picker-title";
  picker.setAttribute("aria-labelledby", title.id);
  const header = node("div", "picker-heading");
  header.append(title, action("Close", () => picker.close()));
  const panel = node("div", "picker-panel");
  picker.append(header, panel);

  let citation = null;
  function cite(source) {
    citation = source.id;
    picker.close();
  }
  picker.addEventListener("keydown", event => {
    if (event.key === "Escape" && !event.isComposing) {
      event.preventDefault();
      picker.close();
    }
  });
  picker.addEventListener("close", () => {
    picker.remove();
    if (!textarea.isConnected) return;
    restoreSelection();
    if (citation) putWritingMarker(textarea, citation);
  }, {once: true});

  const search = node("input");
  search.type = "search";
  const results = node("ul", "picker-results");
  const empty = node("p", "hint");
  empty.setAttribute("role", "status");
  function filterResults() {
    const items = [];
    for (const source of state.draft.sources) {
      if (!matchesSource(source, search.value)) continue;
      const row = node("li", "picker-result");
      const text = node("div");
      text.append(node("strong", "", sourceName(source)));
      if (source.quote) text.append(node("blockquote", "", source.quote));
      const button = action("Cite", () => cite(source));
      button.setAttribute("aria-label", "Cite " + sourceName(source));
      row.append(text, button);
      items.push(row);
    }
    results.replaceChildren(...items);
    empty.hidden = Boolean(items.length);
    empty.textContent = items.length ? "" : search.value.trim() ? "No matching passages." : "Your evidence library is empty.";
  }
  const newPassage = action("New passage", () => {
    title.textContent = "New passage";
    const form = passageCaptureForm((source, shouldCite) => {
      state.draft.sources.push(source);
      state.source = source.id;
      changed();
      if (shouldCite) cite(source);
      else picker.close();
    });
    panel.replaceChildren(form, action("Back to passages", showLibrary));
    form.querySelector("input").focus();
  });
  const searchField = field("Search passages", search);
  function showLibrary() {
    title.textContent = "Cite a passage";
    const tools = node("div", "picker-search");
    tools.append(searchField, newPassage);
    panel.replaceChildren(tools, results, empty);
    filterResults();
    search.focus();
  }
  search.addEventListener("input", filterResults);
  search.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      results.querySelector("button")?.click();
    }
  });
  document.body.append(picker);
  showLibrary();
  picker.showModal();
  search.focus();
}

function passageCaptureForm(onSave) {
  const form = node("form", "passage-capture");
  const title = node("input");
  title.required = true;
  title.addEventListener("input", () => title.setCustomValidity(""));
  const quote = node("textarea", "prose");
  quote.rows = 3;
  const locator = node("input");
  const author = node("input");
  const link = node("input");
  link.type = "url";
  const tags = node("input");
  const more = node("details");
  more.append(node("summary", "", "Author, link and tags"),
    field("Author or organisation", author), field("Source link", link),
    field("Tags", tags, "Separate tags with commas."));
  more.addEventListener("invalid", () => { more.open = true; }, true);
  const actions = node("div", "dialog-actions");
  const save = node("button", "", "Save passage");
  const saveAndCite = node("button", "primary", "Save and cite");
  save.type = saveAndCite.type = "submit";
  actions.append(save, saveAndCite);
  form.append(field("Source title", title), field("Quoted passage", quote),
    field("Page or other locator", locator), more, actions);
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (!title.value.trim()) {
      title.setCustomValidity("Enter a source title.");
      title.reportValidity();
      return;
    }
    const source = createSourceRecord();
    source.title = title.value.trim();
    source.quote = quote.value.trim();
    source.locator = locator.value.trim();
    source.author = author.value.trim();
    source.url = link.value.trim();
    source.tags = [...new Set(tags.value.split(",").map(tag => tag.trim()).filter(Boolean))];
    onSave(source, event.submitter === saveAndCite);
  });
  return form;
}

function inspectWritingSource(editor, marker, source) {
  const sheet = node("dialog", "evidence-picker source-inspector");
  const heading = node("div", "picker-heading");
  const title = node("h2", "", source.title.trim() || "Source details");
  title.id = "inspected-source-title";
  sheet.setAttribute("aria-labelledby", title.id);
  const close = action("Close", () => sheet.close());
  heading.append(title, close);
  sheet.append(heading);

  const byline = [source.author, source.publication, source.year].filter(Boolean).join(" · ");
  if (byline) sheet.append(node("p", "source-byline", byline));
  if (source.locator) sheet.append(node("p", "source-locator", source.locator));
  if (source.quote) sheet.append(node("blockquote", "source-passage", source.quote));
  if (source.notes) sheet.append(node("h3", "", "Reading notes"), node("p", "source-notes", source.notes));
  if (source.tags.length) sheet.append(node("h3", "", "Tags"), node("p", "", source.tags.join(", ")));
  if (/^https?:\/\//i.test(source.url)) {
    const link = node("a", "", "Open source");
    link.href = source.url;
    if (link.hostname && (link.protocol === "https:" || link.protocol === "http:")) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      sheet.append(link);
    }
  }
  sheet.addEventListener("close", () => {
    sheet.remove();
    if (!editor.contains(marker) || !editor.isConnected) return;
    editor.focus({preventScroll: true});
    const caret = document.createRange();
    caret.setStartAfter(marker);
    caret.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(caret);
  }, {once: true});
  document.body.append(sheet);
  sheet.showModal();
}

"use strict";

const manuscriptClipboard = "application/x-research-studio-manuscript";

function writingFragment(text) {
  const fragment = document.createDocumentFragment();
  const figures = state.draft.figures.filter(figure => figure.include);
  const sources = new Map(state.draft.sources.map(source => [source.id, source]));
  let end = 0;
  for (const match of text.matchAll(/\[\[([^\[\]\n]+)\]\]/g)) {
    const id = match[1];
    const source = sources.get(id);
    const index = id.startsWith("fig:") ? figures.findIndex(figure => figure.id === id.slice(4)) : -1;
    if (!source && index < 0) continue;
    const marker = document.createElement("span");
    marker.className = "writing-marker";
    marker.contentEditable = "false";
    marker.dataset.writingId = id;
    if (source) {
      const author = source.author.trim() || source.title.trim() || "Untitled source";
      const label = source.citationLabel?.trim() || author + ", " + (source.year.trim() || "n.d.");
      marker.textContent = "(" + [label, source.locator.trim()].filter(Boolean).join(", ") + ")";
      marker.title = [source.title, source.locator].filter(Boolean).join(" · ");
      marker.tabIndex = 0;
      marker.setAttribute("role", "button");
      marker.setAttribute("aria-label", "View source " + marker.textContent);
    } else {
      marker.textContent = "Fig. " + (index + 1);
      marker.title = figures[index].caption;
    }
    fragment.append(text.slice(end, match.index), marker);
    end = match.index + match[0].length;
  }
  fragment.append(text.slice(end));
  return fragment;
}

// Browsers use block elements for Enter and a final <br> to place the caret on an empty line.
function writingText(container, labels = false) {
  let text = "";
  let previousBlock = false;
  let hasLine = false;
  for (const child of container.childNodes) {
    if (child.nodeType === Node.TEXT_NODE && !child.data) continue;
    const block = child.nodeName === "DIV" || child.nodeName === "P";
    if (hasLine && (block || previousBlock)) text += "\n";
    if (child.nodeType === Node.TEXT_NODE) text += child.data;
    else if (child.dataset?.writingId) text += labels ? child.textContent : "[[" + child.dataset.writingId + "]]";
    else if (child.nodeName === "BR") text += child.nextSibling ? "\n" : "";
    else text += writingText(child, labels);
    previousBlock = block;
    hasLine = true;
  }
  return text;
}

function captureWritingSelection(editor) {
  const selection = window.getSelection();
  const range = document.createRange();
  if (selection.rangeCount && editor.contains(selection.getRangeAt(0).commonAncestorContainer)) {
    const active = selection.getRangeAt(0);
    range.setStart(active.startContainer, active.startOffset);
    range.setEnd(active.endContainer, active.endOffset);
  } else {
    range.selectNodeContents(editor);
    range.collapse(false);
  }
  return () => {
    if (!editor.isConnected) return;
    editor.focus({preventScroll: true});
    selection.removeAllRanges();
    selection.addRange(range);
  };
}

function insertWritingText(text) {
  const wrapper = document.createElement("span");
  wrapper.append(writingFragment(text));
  // A native edit keeps the browser's undo/redo transaction and moves the caret after the insertion.
  document.execCommand("insertHTML", false, wrapper.innerHTML);
  const selection = window.getSelection();
  const end = selection.focusNode;
  const marker = (end?.parentElement)?.closest("[data-writing-id]");
  if (marker) {
    const caret = document.createRange();
    caret.setStartAfter(marker);
    caret.collapse(true);
    selection.removeAllRanges();
    selection.addRange(caret);
  }
}

function putWritingMarker(editor, id) {
  captureWritingSelection(editor)();
  const range = window.getSelection().getRangeAt(0).cloneRange();
  range.collapse(true);
  range.setStart(editor, 0);
  const before = writingText(range.cloneContents());
  const space = before && !/\s$/.test(before) ? " " : "";
  insertWritingText(space + "[[" + id + "]]");
}

function writingSurface(record, key) {
  const editor = document.createElement("div");
  editor.className = "writing-surface";
  editor.contentEditable = "true";
  editor.setAttribute("role", "textbox");
  editor.setAttribute("aria-multiline", "true");
  editor.spellcheck = true;
  editor.style.whiteSpace = "pre-wrap";
  editor.append(writingFragment(record[key]));
  function inspect(event) {
    if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return;
    const marker = event.target.closest?.(".writing-marker[role=button]");
    if (!marker || !editor.contains(marker)) return;
    if (event.type === "click") {
      if (!window.getSelection().isCollapsed) return;
    } else if (event.repeat || !["Enter", " "].includes(event.key)) return;
    const source = state.draft.sources.find(item => item.id === marker.dataset.writingId);
    if (source) {
      event.preventDefault();
      inspectWritingSource(editor, marker, source);
    }
  }
  editor.addEventListener("click", inspect);
  editor.addEventListener("keydown", inspect);
  editor.addEventListener("input", () => {
    const text = writingText(editor);
    if (record[key] !== text) {
      record[key] = text;
      changed();
    }
  });
  editor.addEventListener("beforeinput", event => {
    if (event.inputType === "insertLineBreak") {
      event.preventDefault();
      document.execCommand("insertParagraph");
    } else if (event.inputType.startsWith("format") || ["insertOrderedList", "insertUnorderedList"].includes(event.inputType)) {
      event.preventDefault();
    }
  });
  function copy(event) {
    const selection = window.getSelection();
    if (!event.clipboardData || !selection.rangeCount || selection.isCollapsed) return;
    const range = selection.getRangeAt(0);
    if (!editor.contains(range.commonAncestorContainer)) return;
    const contents = range.cloneContents();
    event.clipboardData.setData("text/plain", writingText(contents, true));
    event.clipboardData.setData(manuscriptClipboard, writingText(contents));
    event.preventDefault();
    if (event.type === "cut") document.execCommand("delete");
  }
  editor.addEventListener("copy", copy);
  editor.addEventListener("cut", copy);
  editor.addEventListener("paste", event => {
    if (!event.clipboardData) return;
    event.preventDefault();
    const text = event.clipboardData.getData(manuscriptClipboard) || event.clipboardData.getData("text/plain");
    if (text) insertWritingText(text.replace(/\r\n?/g, "\n"));
  });
  // Only text and the library's own markers belong in the manuscript.
  editor.addEventListener("drop", event => event.preventDefault());
  return editor;
}

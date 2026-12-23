import { loadPdfLite } from "./pdf-lite/index.js";
import { formatDifference, loadPdfJsDocument, paintDifferenceCanvas, renderPdfJsPage } from "./comparison.js";

const defaultManifestPath = new URL("../samples.js", import.meta.url).href;
const defaultPdfBasePath = new URL("../pdf-files", import.meta.url).href;

const documentSelect = document.getElementById("document-select");
const uploadInput = document.getElementById("upload-input");
const scaleInput = document.getElementById("scale-input");
const pageRangeInput = document.getElementById("page-range-input");
const viewModeSelect = document.getElementById("view-mode-select");
const fontModeSelect = document.getElementById("font-mode-select");
const renderButton = document.getElementById("render-button");
const statusView = document.getElementById("status");
const documentOutput = document.getElementById("document-output");
const auditOutput = document.getElementById("audit-output");
const operatorOutput = document.getElementById("operator-output");
const differenceOutput = document.getElementById("difference-output");
const pageStack = document.getElementById("page-stack");

let documents = [];
let renderToken = 0;
let renderController = null;
let loadedPdfEntry = null;
let pdfjsEntry = null;
let uploadedDocumentUrl = null;

init();

async function init() {
  try {
    documents = await loadDocuments();
    renderDocumentOptions();
    const fromHash = location.hash.replace(/^#/, "");
    if (documents.some((document) => document.id === fromHash)) {
      documentSelect.value = fromHash;
    }
    renderButton.addEventListener("click", renderSelectedDocument);
    documentSelect.addEventListener("change", () => {
      location.hash = documentSelect.value;
      renderSelectedDocument();
    });
    uploadInput.addEventListener("change", () => {
      const file = uploadInput.files?.[0];
      if (file) {
        addUploadedDocument(file);
      }
    });
    scaleInput.addEventListener("input", renderSelectedDocument);
    pageRangeInput.addEventListener("change", renderSelectedDocument);
    pageRangeInput.addEventListener("keydown", (event) => {
      if (event.key === "Enter") {
        renderSelectedDocument();
      }
    });
    viewModeSelect.addEventListener("change", renderSelectedDocument);
    fontModeSelect.addEventListener("change", renderSelectedDocument);
    window.addEventListener("hashchange", renderDocumentFromHash);
    await renderSelectedDocument();
  } catch (error) {
    setStatus(error.stack || error.message, true);
  }
}

class UserInputError extends Error {
  constructor(message) {
    super(message);
    this.userInput = true;
  }
}

async function loadDocuments() {
  const params = new URLSearchParams(location.search);
  const manifestPath = params.get("manifest") || defaultManifestPath;
  const pdfBasePath = params.get("base") || defaultPdfBasePath;
  const response = await fetch(manifestPath, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Could not load manifest ${manifestPath}: ${response.status}`);
  }
  const source = await response.text();
  const manifest = Function(`${source}; return typeof BT_DRUCKSACHEN !== "undefined" ? BT_DRUCKSACHEN : [];`)();
  return manifest.map((document) => ({
    ...document,
    pdfUrl: document.pdfUrl ? resolveUrl(document.pdfUrl, manifestPath) : joinUrlPath(pdfBasePath, document.pdfPath),
  }));
}

function renderDocumentOptions() {
  documentSelect.innerHTML = documents.map((document) => `
    <option value="${escapeHtml(document.id)}">${escapeHtml(documentLabel(document))}</option>
  `).join("");
}

function addUploadedDocument(file) {
  if (uploadedDocumentUrl) {
    URL.revokeObjectURL(uploadedDocumentUrl);
  }
  uploadedDocumentUrl = URL.createObjectURL(file);
  const document = {
    id: `upload-${Date.now()}`,
    number: "upload",
    type: "local file",
    title: file.name,
    pdfUrl: uploadedDocumentUrl,
    fileSize: file.size,
    uploaded: true,
  };
  documents = [document, ...documents.filter((candidate) => !candidate.uploaded)];
  renderDocumentOptions();
  documentSelect.value = document.id;
  location.hash = document.id;
  renderSelectedDocument();
}

function renderDocumentFromHash() {
  const fromHash = location.hash.replace(/^#/, "");
  if (fromHash && documents.some((document) => document.id === fromHash)) {
    documentSelect.value = fromHash;
    renderSelectedDocument();
  }
}

function parsePageRange(value, pageCount) {
  const source = String(value || "").trim().toLowerCase();
  if (!source || source === "all" || source === "*") {
    return Array.from({ length: pageCount }, (_, index) => index);
  }
  const pages = new Set();
  for (const part of source.split(",")) {
    const token = part.trim();
    if (!token) {
      continue;
    }
    const range = token.match(/^(\d+)\s*-\s*(\d+)$/);
    const single = token.match(/^\d+$/);
    if (range) {
      const start = Number(range[1]);
      const end = Number(range[2]);
      validatePageBounds(start, end, pageCount);
      for (let page = start; page <= end; page += 1) {
        pages.add(page - 1);
      }
    } else if (single) {
      const page = Number(token);
      validatePageBounds(page, page, pageCount);
      pages.add(page - 1);
    } else {
      throw new UserInputError(`Invalid page range "${value}". Use values like all, 1, 1-3, or 1,3,7-9.`);
    }
  }
  if (!pages.size) {
    throw new UserInputError("Page range did not include any pages.");
  }
  return Array.from(pages).sort((left, right) => left - right);
}

function validatePageBounds(start, end, pageCount) {
  if (start < 1 || end < 1 || start > pageCount || end > pageCount || start > end) {
    throw new UserInputError(`Page range must be between 1 and ${pageCount}, with ranges in ascending order.`);
  }
}

function formatPageSelection(pageIndexes, pageCount) {
  if (pageIndexes.length === pageCount) {
    return `${pageCount} pages`;
  }
  return `${pageIndexes.length} of ${pageCount} pages (${compactPageList(pageIndexes)})`;
}

function compactPageList(pageIndexes) {
  const ranges = [];
  for (let offset = 0; offset < pageIndexes.length;) {
    const start = pageIndexes[offset] + 1;
    let end = start;
    offset += 1;
    while (offset < pageIndexes.length && pageIndexes[offset] + 1 === end + 1) {
      end = pageIndexes[offset] + 1;
      offset += 1;
    }
    ranges.push(start === end ? String(start) : `${start}-${end}`);
  }
  return ranges.join(",");
}

async function renderSelectedDocument() {
  const selectedDocument = documents.find((candidate) => candidate.id === documentSelect.value) || documents[0];
  if (!selectedDocument) {
    setStatus("No documents available", true);
    return;
  }
  const token = ++renderToken;
  renderController?.abort();
  const controller = new AbortController();
  renderController = controller;
  const scale = Number(scaleInput.value) || 1;
  const viewMode = viewModeSelect.value || "lite";
  const fontMode = fontModeSelect.value || "stable";
  setStatus(`Loading ${selectedDocument.number || selectedDocument.id}`);
  pageStack.innerHTML = "";
  auditOutput.textContent = "";
  operatorOutput.textContent = "";
  differenceOutput.textContent = "";
  documentOutput.textContent = formatObject(documentSummary(selectedDocument));
  let activePdfjsEntry = null;
  try {
    const pdf = await getLoadedPdf(selectedDocument.pdfUrl);
    if (token !== renderToken) {
      return;
    }
    const summary = pdf.audit();
    auditOutput.textContent = formatObject(summary);
    const pageIndexes = parsePageRange(pageRangeInput.value, pdf.pages.length);
    const pageSelection = formatPageSelection(pageIndexes, pdf.pages.length);
    if (viewMode === "lite" && pageIndexes.length > 12 && typeof IntersectionObserver !== "undefined") {
      showVisiblePages(pdf, pageIndexes, { scale, fontMode, signal: controller.signal });
      setStatus(`Parsed ${documentLabel(selectedDocument)}: ${summary.pages} pages. Rendering ${pageSelection} as you scroll.`);
      return;
    }
    activePdfjsEntry = viewMode === "lite" ? null : await acquirePdfJsDocument(selectedDocument.pdfUrl);
    const pdfjsDocument = activePdfjsEntry?.document || null;
    if (token !== renderToken) {
      return;
    }
    setStatus(`Parsed ${documentLabel(selectedDocument)}: ${summary.pages} pages, ${summary.objects} objects. Rendering ${pageSelection} in ${viewModeLabel(viewMode)} mode with ${fontModeLabel(fontMode)} fonts.`);
    const unsupported = new Map();
    const differences = [];
    for (const index of pageIndexes) {
      if (token !== renderToken) {
        return;
      }
      const frame = document.createElement("article");
      frame.className = "page-frame";
      const label = document.createElement("div");
      label.className = "page-label";
      label.textContent = `Page ${index + 1}`;
      const canvas = document.createElement("canvas");
      frame.append(label, canvas);
      pageStack.appendChild(frame);
      const result = await renderPageForMode({ pdf, pdfjsDocument, index, canvas, scale, viewMode, fontMode, signal: controller.signal });
      if (token !== renderToken) {
        return;
      }
      for (const [operator, count] of result.unsupportedOperators) {
        unsupported.set(operator, (unsupported.get(operator) || 0) + count);
      }
      if (result.difference) {
        differences.push({ page: index + 1, ...result.difference });
        label.textContent = `Page ${index + 1} · ${formatDifference(result.difference)}`;
      }
    }
    operatorOutput.textContent = formatUnsupported(unsupported);
    differenceOutput.textContent = formatDifferences(differences);
    setStatus(`Rendered ${documentLabel(selectedDocument)}: ${pageSelection} in ${viewModeLabel(viewMode)} mode with ${fontModeLabel(fontMode)} fonts`);
  } catch (error) {
    if (token === renderToken) {
      setStatus(error.userInput ? error.message : error.stack || error.message, true);
    }
  } finally {
    if (activePdfjsEntry) {
      releasePdfJsDocument(activePdfjsEntry);
    }
  }
}

function showVisiblePages(pdf, pageIndexes, { scale, fontMode, signal }) {
  const states = new Map(), queue = new Set(), inspected = new Set(), operators = new Map();
  const sizer = document.createDocumentFragment();
  let running = false, active = null;
  for (const index of pageIndexes) {
    const page = pdf.pages[index], box = page.cropBox || page.mediaBox;
    const rotated = page.rotate === 90 || page.rotate === 270;
    const dimension = (a, b) => Math.round(Math.max(1, Math.min(16384, Math.abs(box[a] - box[b]) * page.userUnit * scale)));
    const frame = document.createElement("article");
    frame.className = "page-frame";
    const label = document.createElement("div");
    label.className = "page-label";
    label.textContent = `Page ${index + 1}`;
    const placeholder = document.createElement("div");
    placeholder.className = "page-placeholder";
    placeholder.style.width = `${dimension(rotated ? 1 : 0, rotated ? 3 : 2)}px`;
    placeholder.style.height = `${dimension(rotated ? 0 : 1, rotated ? 2 : 3)}px`;
    frame.append(label, placeholder);
    states.set(frame, { index, placeholder, label, visible: false, canvas: null, failed: false });
    sizer.append(frame);
  }
  pageStack.append(sizer);
  const observer = new IntersectionObserver((entries) => {
    for (const { target, isIntersecting } of entries) {
      const state = states.get(target);
      state.visible = isIntersecting;
      if (isIntersecting) {
        if (!state.canvas && !state.failed && active?.state !== state) queue.add(state);
      } else {
        queue.delete(state);
        if (active?.state === state) active.controller.abort();
        if (state.canvas) {
          state.canvas.remove();
          state.canvas.width = state.canvas.height = 0;
          state.canvas = null;
        }
      }
    }
    drain();
  }, { rootMargin: "600px 0px" });
  for (const frame of states.keys()) observer.observe(frame);
  signal.addEventListener("abort", () => {
    observer.disconnect();
    queue.clear();
    for (const state of states.values()) if (state.canvas) state.canvas.width = state.canvas.height = 0;
  }, { once: true });

  async function drain() {
    if (running) return;
    running = true;
    try {
      while (queue.size && !signal.aborted) {
        const state = queue.values().next().value;
        queue.delete(state);
        const controller = new AbortController();
        const renderSignal = AbortSignal.any([signal, controller.signal]);
        active = { state, controller };
        const canvas = document.createElement("canvas");
        try {
          const result = await pdf.renderPage(state.index, canvas, { scale, fontMode, signal: renderSignal });
          if (!renderSignal.aborted && state.visible) {
            state.canvas = canvas;
            state.placeholder.append(canvas);
            if (!inspected.has(state.index)) {
              inspected.add(state.index);
              for (const [operator, count] of result.unsupportedOperators) operators.set(operator, (operators.get(operator) || 0) + count);
              operatorOutput.textContent = formatUnsupported(operators);
            }
          }
        } catch (error) {
          if (!renderSignal.aborted) {
            state.failed = true;
            state.label.textContent = `Page ${state.index + 1}: ${error.message}`;
          }
        } finally {
          if (state.canvas !== canvas) canvas.width = canvas.height = 0;
          if (state.visible && controller.signal.aborted && !signal.aborted) queue.add(state);
          active = null;
        }
      }
    } finally {
      running = false;
    }
  }
}

function getLoadedPdf(url) {
  if (loadedPdfEntry?.url !== url) {
    retirePdfJsDocument();
    const previous = loadedPdfEntry;
    previous?.controller.abort();
    previous?.document?.destroy();
    const controller = new AbortController();
    const entry = { url, controller, promise: null, document: null };
    entry.promise = loadPdfLite(url, { signal: controller.signal }).then((document) => {
      entry.document = document;
      if (controller.signal.aborted) {
        document.destroy();
        throw controller.signal.reason;
      }
      return document;
    });
    loadedPdfEntry = entry;
  }
  const entry = loadedPdfEntry;
  return entry.promise.catch((error) => {
    if (loadedPdfEntry === entry) loadedPdfEntry = null;
    throw error;
  });
}

async function acquirePdfJsDocument(url) {
  if (pdfjsEntry?.url !== url) {
    retirePdfJsDocument();
    pdfjsEntry = { url, promise: loadPdfJsDocument(url), document: null, users: 0, retired: false };
  }
  const entry = pdfjsEntry;
  entry.users += 1;
  try {
    entry.document = await entry.promise;
    return entry;
  } catch (error) {
    releasePdfJsDocument(entry);
    if (pdfjsEntry === entry) pdfjsEntry = null;
    throw error;
  }
}

function releasePdfJsDocument(entry) {
  entry.users -= 1;
  if (entry.retired && entry.users === 0 && entry.document) {
    entry.document.destroy().catch((error) => console.error("Could not close PDF.js document:", error));
  }
}

function retirePdfJsDocument() {
  if (!pdfjsEntry) return;
  const entry = pdfjsEntry;
  pdfjsEntry = null;
  entry.retired = true;
  if (entry.users === 0 && entry.document) {
    entry.document.destroy().catch((error) => console.error("Could not close PDF.js document:", error));
  }
}

async function renderPageForMode({ pdf, pdfjsDocument, index, canvas, scale, viewMode, fontMode, signal }) {
  if (viewMode === "pdfjs") {
    await renderPdfJsPage(pdfjsDocument, index, canvas, scale);
    return { unsupportedOperators: new Map() };
  }
  if (viewMode === "diff") {
    return renderDifferencePage(pdf, pdfjsDocument, index, canvas, scale, fontMode, signal);
  }
  return pdf.renderPage(index, canvas, { scale, fontMode, signal });
}

async function renderDifferencePage(pdf, pdfjsDocument, index, canvas, scale, fontMode, signal) {
  const liteCanvas = document.createElement("canvas");
  const result = await pdf.renderPage(index, liteCanvas, { scale, fontMode, signal });
  const pdfjsCanvas = document.createElement("canvas");
  await renderPdfJsPage(pdfjsDocument, index, pdfjsCanvas, scale);
  const difference = paintDifferenceCanvas(canvas, liteCanvas, pdfjsCanvas);
  return { unsupportedOperators: result.unsupportedOperators, difference };
}

function viewModeLabel(mode) {
  return ({ lite: "pdf-crumb", pdfjs: "PDF.js", diff: "difference" })[mode] || mode;
}

function fontModeLabel(mode) {
  return ({ stable: "stable", embedded: "embedded outline" })[mode] || mode;
}

function formatDifferences(differences) {
  if (!differences.length) {
    return "Not rendered in difference mode.";
  }
  const totals = differences.reduce((sum, difference) => ({
    changedPixels: sum.changedPixels + difference.changedPixels,
    totalPixels: sum.totalPixels + difference.totalPixels,
    redPixels: sum.redPixels + difference.redPixels,
    greenPixels: sum.greenPixels + difference.greenPixels,
    weightedDelta: sum.weightedDelta + difference.meanDelta * difference.changedPixels,
    maxDelta: Math.max(sum.maxDelta, difference.maxDelta),
  }), { changedPixels: 0, totalPixels: 0, redPixels: 0, greenPixels: 0, weightedDelta: 0, maxDelta: 0 });
  const aggregate = {
    ...totals,
    meanDelta: totals.changedPixels ? totals.weightedDelta / totals.changedPixels : 0,
  };
  return [
    `All pages: ${formatDifference(aggregate)}`,
    ...differences.map((difference) => `Page ${difference.page}: ${formatDifference(difference)}`),
  ].join("\n");
}

function documentLabel(document) {
  return [document.number, document.type, document.title].filter(Boolean).join(" · ") || document.id || "Untitled PDF";
}

function documentSummary(document) {
  return {
    id: document.id,
    number: document.number,
    type: document.type,
    title: document.title,
    pdfUrl: document.pdfUrl,
    fileSize: document.fileSize,
  };
}

function formatUnsupported(operators) {
  if (!operators.size) {
    return "None seen in interpreted content streams.";
  }
  return Array.from(operators)
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .map(([operator, count]) => `${operator}: ${count}`)
    .join("\n");
}

function joinUrlPath(base, path) {
  return `${String(base || "").replace(/\/$/, "")}/${String(path || "").replace(/^\//, "")}`;
}

function resolveUrl(path, base) {
  try {
    return new URL(path, base).href;
  } catch {
    return path;
  }
}

function setStatus(message, isError = false) {
  statusView.textContent = message;
  statusView.classList.toggle("error", isError);
}

function formatObject(value) {
  return JSON.stringify(value, null, 2);
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

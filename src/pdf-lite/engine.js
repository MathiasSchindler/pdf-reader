import { decodeCcitt } from "./ccitt.js";
import { calibratedImageColor, iccImageColor } from "./image-color.js";
import { compileColorCalculator } from "./color-calculator.js";
import { parseType1Outlines, type1GlyphOutline } from "./type1.js";
import { rasterizeMesh, readMesh } from "./mesh-shading.js";

const WHITESPACE = new Set([0, 9, 10, 12, 13, 32]);
const DELIMITERS = new Set([40, 41, 60, 62, 91, 93, 123, 125, 47, 37]);
const WIN_ANSI = new Map([
  [0x80, "€"], [0x82, "‚"], [0x83, "ƒ"], [0x84, "„"], [0x85, "…"], [0x86, "†"], [0x87, "‡"],
  [0x88, "ˆ"], [0x89, "‰"], [0x8a, "Š"], [0x8b, "‹"], [0x8c, "Œ"], [0x8e, "Ž"], [0x91, "‘"],
  [0x92, "’"], [0x93, "“"], [0x94, "”"], [0x95, "•"], [0x96, "–"], [0x97, "—"], [0x98, "˜"],
  [0x99, "™"], [0x9a, "š"], [0x9b, "›"], [0x9c, "œ"], [0x9e, "ž"], [0x9f, "Ÿ"]
]);

const ENABLE_DIAGNOSTICS = typeof PDF_LITE_DIAGNOSTICS === "boolean" ? PDF_LITE_DIAGNOSTICS : true;
const ENABLE_EXPERIMENTAL_OUTLINES = typeof PDF_LITE_EXPERIMENTAL_OUTLINES === "boolean" ? PDF_LITE_EXPERIMENTAL_OUTLINES : true;
const ENABLE_IMAGES = typeof PDF_LITE_IMAGES === "boolean" ? PDF_LITE_IMAGES : true;
let nextEmbeddedFontId = 0;
const PASSWORD_PADDING = Uint8Array.from([
  0x28, 0xbf, 0x4e, 0x5e, 0x4e, 0x75, 0x8a, 0x41, 0x64, 0x00, 0x4e, 0x56, 0xff, 0xfa, 0x01, 0x08,
  0x2e, 0x2e, 0x00, 0xb6, 0xd0, 0x68, 0x3e, 0x80, 0x2f, 0x0c, 0xa9, 0xfe, 0x64, 0x53, 0x69, 0x7a,
]);
const MD5_CONSTANTS = Uint32Array.from({ length: 64 }, (_, index) => Math.floor(Math.abs(Math.sin(index + 1)) * 0x100000000));
const MD5_SHIFTS = [
  7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
  5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
  4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
  6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21,
];

// --- Defensive limits -------------------------------------------------------
// Generous caps for complex real-world PDFs that still keep pathological or
// adversarial inputs bounded. These turn would-be hangs and runaway
// allocations into fast, deterministic errors.
export const DEFAULT_SECURITY_LIMITS = Object.freeze({
  maxInputBytes: 128 * 1024 * 1024,
  maxObjects: 200_000,
  maxXrefSections: 128,
  maxValueDepth: 64,
  maxObjectStreams: 4096,
  maxObjectsPerObjectStream: 10_000,
  maxPages: 10_000,
  maxPageDepth: 64,
  maxPageKids: 8192,
  maxPageDimensionPx: 16_384,
  maxPagePixels: 16_000_000,
  maxTransparencyPixels: 4_000_000,
  maxActiveTransparencyPixels: 12_000_000,
  maxRenderPatternPixels: 12_000_000,
  maxMeshRecords: 65_536,
  maxMeshPixelWork: 8_000_000,
  maxColorFunctionNodes: 4096,
  maxColorFunctionSteps: 4_000_000,
  maxOutlineSteps: 1_000_000,
  maxCachedContentBytes: 16 * 1024 * 1024,
  maxCachedImagePixels: 4_000_000,
  maxContentStreamBytes: 64 * 1024 * 1024,
  maxContentTokens: 1_000_000,
  maxContentOperators: 250_000,
  maxOperands: 4096,
  maxGraphicsStackDepth: 256,
  maxFormXObjectDepth: 12,
  maxDecodedStreamBytes: 128 * 1024 * 1024,
  maxDecodedDocumentBytes: 256 * 1024 * 1024,
  maxDecodedWorkBytes: 256 * 1024 * 1024,
  maxOpaqueMaskProbeBytes: 160 * 1024 * 1024,
  maxImageDimension: 8192,
  maxImagePixels: 40_000_000,
  maxFontBytes: 32 * 1024 * 1024,
  maxCMapEntries: 65_536,
  maxIndexedPaletteEntries: 4096,
  maxAuditNodes: 200_000,
});

const ACTIVE_CONTENT_KEYS = new Set(["OpenAction", "AA", "JavaScript", "JS", "Launch", "SubmitForm", "GoToR", "URI", "EmbeddedFile", "RichMedia", "XFA"]);
const ACTIVE_CONTENT_TYPES = new Set(["Action", "Filespec", "EmbeddedFile", "RichMedia", "XFA", "JavaScript", "Launch", "SubmitForm", "GoToR", "URI"]);
const CANVAS_BLEND_MODES = Object.freeze({
  Normal: "source-over", Compatible: "source-over", Multiply: "multiply", Screen: "screen",
  Overlay: "overlay", Darken: "darken", Lighten: "lighten", ColorDodge: "color-dodge",
  ColorBurn: "color-burn", HardLight: "hard-light", SoftLight: "soft-light",
  Difference: "difference", Exclusion: "exclusion", Hue: "hue",
  Saturation: "saturation", Color: "color", Luminosity: "luminosity",
});
const CENSUS_KNOWN_OPERATORS = new Set(
  "q Q cm w M d J j rg g RG G cs CS sc scn SC SCN ri i BT ET Tc Tw Tz TL Ts Td TD Tm T* Tj TJ ' \" m l c v y re h W W* S s f F f* B B* b b* n BDC BMC EMC MP DP ID EI".split(" ")
);
const DIRECT_PAINT_OPERATORS = new Set(["Tj", "TJ", "'", "\"", "S", "s", "f", "F", "f*", "B", "B*", "b", "b*"]);
const KNOCKOUT_COMPLEX_OPERATORS = new Set(["sh", "Tj", "TJ", "'", "\"", "B", "B*", "b", "b*"]);
const VECTOR_SHAPE_OPERATORS = new Set("q Q cm w M d J j rg g RG G k K m l c v y re h W W* S s f F f* B B* b b* n BMC BDC EMC MP DP ri i BX EX".split(" "));
const COLOR_OPERATORS = new Set(["g", "G", "rg", "RG", "k", "K", "cs", "CS", "sc", "SC", "scn", "SCN", "sh"]);

export async function loadPdfLite(url, options = {}) {
  const limits = securityLimits(options.limits);
  assertNotAborted(options.signal);
  const response = await fetch(url, { signal: options.signal });
  if (!response.ok) {
    throw new Error(`Could not fetch ${url}: ${response.status}`);
  }
  const bytes = await readBoundedStream(response.body, "Input PDF size", limits.maxInputBytes, options.signal);
  if (!bytes.subarray(0, 1024).some((byte, index, prefix) =>
    byte === 37 && prefix[index + 1] === 80 && prefix[index + 2] === 68 && prefix[index + 3] === 70 && prefix[index + 4] === 45)) {
    throw new Error("Invalid PDF: missing %PDF- header.");
  }
  const pdf = new PdfLiteDocument(bytes, url, { limits, signal: options.signal, password: options.password,
    repair: options.repair, eagerFonts: options.eagerFonts });
  try {
    await pdf.parse();
    if (pdf.objects.size === 0) throw new Error("Invalid PDF: no objects could be parsed.");
    if (pdf.pages.length === 0) throw new Error("Invalid PDF: no pages found.");
    return pdf;
  } catch (error) {
    pdf.destroy();
    throw error;
  }
}

class PdfLiteDocument {
  constructor(bytes, url, options = {}) {
    this.bytes = bytes;
    this.url = url;
    this.limits = securityLimits(options.limits);
    this.lifetime = new AbortController();
    this.signal = options.signal ? AbortSignal.any([options.signal, this.lifetime.signal]) : this.lifetime.signal;
    this.password = options.password ?? "";
    this.repair = options.repair !== false;
    this.eagerFonts = options.eagerFonts ?? ENABLE_DIAGNOSTICS;
    this.source = bytesToBinaryString(bytes);
    this.objects = new Map();
    this.directObjects = 0;
    this.objectStreams = 0;
    this.decodedObjectStreams = 0;
    this.filters = new Map();
    this.fonts = new Map();
    this.fontTasks = new Map();
    this.preparedPageFonts = new WeakSet();
    this.fontFaces = [];
    this.pages = [];
    this.warnings = [];
    this.activeContent = new Map();
    this.decodedBytes = 0;
    this.decodedStreamCache = new Map();
    this.pendingDecodes = new Map();
    this.opaqueMasks = new WeakSet();
    this.decodeBudget = { bytes: 0, signal: this.signal };
    this.contentTokenCache = new Map();
    this.cachedContentBytes = 0;
    if (ENABLE_IMAGES) {
      this.imageCache = new Map();
      this.cachedImagePixels = 0;
    }
  }

  async parse() {
    this.checkpoint();
    try {
      await this.readXref();
      this.readIndexedObjects();
      this.parseMode = "xref";
    } catch (error) {
      if (!this.repair || this.signal.aborted || error instanceof PdfLimitError) throw error;
      this.objects.clear();
      this.filters.clear();
      this.directObjects = 0;
      this.xref = null;
      this.trailer = null;
      this.parseMode = "repair";
      this.warnings.push(`Cross-reference repair: ${error.message}`);
      this.readDirectObjects();
    }
    try {
      this.decryptStandardDocument();
    } finally {
      this.password = null;
    }
    await this.readObjectStreams();
    this.collectPages();
    if (this.eagerFonts) await this.collectFonts();
    this.auditActiveContent();
    this.decodeBudget = null;
  }

  checkpoint() {
    assertNotAborted(this.signal);
  }

  destroy() {
    this.lifetime.abort();
    for (const [fontSet, face] of this.fontFaces) fontSet.delete(face);
    this.fontFaces.length = 0;
    if (ENABLE_IMAGES) for (const entry of this.imageCache.values()) evictImage(this, entry);
    this.contentTokenCache.clear();
    this.cachedContentBytes = 0;
    this.decodedStreamCache.clear();
    this.pendingDecodes.clear();
    this.decodedBytes = 0;
    this.objects.clear();
    this.fonts.clear();
    this.fontTasks.clear();
    this.pages.length = 0;
    this.source = "";
    this.bytes = null;
  }

  limit(name, value, maximum) {
    assertWithinLimit(name, value, maximum);
  }

  audit() {
    if (!ENABLE_DIAGNOSTICS) {
      return {
        url: this.url,
        version: this.source.match(/%PDF-([^\r\n]+)/)?.[1] || "unknown",
        pages: this.pages.length,
        parseMode: this.parseMode,
      };
    }
    return {
      url: this.url,
      version: this.source.match(/%PDF-([^\r\n]+)/)?.[1] || "unknown",
      objects: this.objects.size,
      directObjects: this.directObjects,
      objectStreams: this.objectStreams,
      decodedObjectStreams: this.decodedObjectStreams,
      pages: this.pages.length,
      parseMode: this.parseMode,
      filters: Object.fromEntries(Array.from(this.filters).sort()),
      fonts: Array.from(this.fonts.values()).map((font) => ({
        name: font.resourceName,
        subtype: font.subtype,
        baseFont: font.baseFont,
        hasEmbeddedFont: font.hasEmbeddedFont,
        embeddedFontFormat: font.embeddedFontFormat,
        embeddedFontLoaded: font.embeddedFontLoaded,
        embeddedFontError: font.embeddedFontError,
        embeddedOutlineLoaded: font.embeddedOutlineLoaded,
        embeddedOutlineUsable: font.embeddedOutlineUsable,
        embeddedOutlineExperimental: font.embeddedOutlineExperimental,
        hasToUnicode: Boolean(font.toUnicode),
        cmapEntries: font.toUnicode?.size || 0,
        hasWidths: font.widths.size > 0,
        defaultWidth: font.defaultWidth,
      })),
      images: this.imageAudit(),
      activeContent: Object.fromEntries(Array.from(this.activeContent).sort()),
      limits: { ...this.limits },
      warnings: this.warnings,
    };
  }

  imageAudit() {
    if (!ENABLE_DIAGNOSTICS) {
      return [];
    }
    return Array.from(this.objects.values())
      .filter((object) => object.value?.Subtype === "Image")
      .map((object) => ({
        object: object.id,
        width: this.resolve(object.value.Width),
        height: this.resolve(object.value.Height),
        bitsPerComponent: this.resolve(object.value.BitsPerComponent),
        filters: normalizeFilters(this.resolve(object.value.Filter)),
        colorSpace: colorSpaceLabel(this.resolveColorSpace(object.value.ColorSpace)),
        hasMask: Boolean(object.value.Mask),
        hasSoftMask: Boolean(object.value.SMask),
        imageMask: Boolean(object.value.ImageMask),
      }));
  }

  async censusPage(index) {
      if (!ENABLE_DIAGNOSTICS) throw new Error("PDF census requires the full diagnostics build.");
      this.checkpoint();
      const page = this.pages[index];
      if (!page) throw new Error(`Page ${index + 1} not found`);
      const features = new Map();
      const errors = [];
      const activeForms = new Set();
      const budget = { bytes: 0, signal: this.signal };
      let operators = 0;
      const record = (name) => features.set(name, (features.get(name) || 0) + 1);
      const inspect = async (tokens, resources, depth) => {
        const operands = [];
        for (const token of tokens) {
          this.checkpoint();
          if (token.type === "image") {
            this.limit("Census content operators", ++operators, this.limits.maxContentOperators);
            record("image:inline");
            for (const filter of normalizeFilters(token.value.value.Filter)) record(`image:filter:${filter}`);
            operands.length = 0;
            continue;
          }
          if (token.type === "value") {
            operands.push(token.value);
            if (operands.length > this.limits.maxOperands) throw new Error(`PDF limit exceeded: content operands > ${this.limits.maxOperands}`);
            continue;
          }
          this.limit("Census content operators", ++operators, this.limits.maxContentOperators);
          const values = operands.splice(0);
          const name = values.at(-1);
          switch (token.value) {
            case "k":
              record("color:DeviceCMYK-fill");
              break;
            case "K":
              record("color:DeviceCMYK-stroke");
              break;
            case "sh": {
              record("shading:paint");
              const shading = this.resolve(this.resolve(resources?.Shading)?.[name]);
              if (shading?.ShadingType === 2) record("shading:axial");
              else if (shading?.ShadingType === 3) record("shading:radial");
              else if (shading?.ShadingType === 1) record("shading:function-based");
              else if ([4, 5, 6, 7].includes(shading?.ShadingType)) record("shading:mesh");
              else record(`shading:unsupported-type:${shading?.ShadingType || "unknown"}`);
              break;
            }
            case "scn":
            case "SCN": {
              const pattern = this.resolve(this.resolve(resources?.Pattern)?.[name]);
              if (pattern) record(`pattern:${pattern.PatternType}:${pattern.PaintType ?? "shading"}`);
              break;
            }
            case "Tr":
              if ([4, 5, 6, 7].includes(Number(name))) record("text:clip-mode");
              break;
            case "Tf": {
              const fontRef = this.resolve(resources?.Font)?.[values[0]];
              const font = this.resolve(fontRef);
              if (!font) {
                errors.push(`Missing font resource ${values[0]}`);
                break;
              }
              record(`font:${font.Subtype || "unknown"}`);
              const installed = this.fonts.get(fontRef?.ref || fontRef);
              const unverified = installed && !installed.embeddedFontLoaded &&
                (["Type1C", "CIDFontType0C"].includes(installed.embeddedFontFormat) && !installed.embeddedFontError ||
                  installed.embeddedFontFormat === "truetype" && installed.embeddedFontError ===
                    "TrueType subset is missing browser-required OS/2 table");
              if (unverified && !installed.embeddedOutlineUsable) record("font:browser-install-unverified");
              else if (installed?.embeddedFontError && !installed.embeddedOutlineUsable) record("font:embedded-fallback");
              if (depth > 0 && !installed) record("font:form-resource-uncollected");
              break;
            }
            case "gs": {
              const state = this.resolve(this.resolve(resources?.ExtGState)?.[name]);
              if (!state) {
                errors.push(`Missing graphics state ${name}`);
                break;
              }
              if (state.SMask && state.SMask !== "None") {
                record("transparency:soft-mask");
                const mask = this.resolve(state.SMask);
                if (!["Alpha", "Luminosity"].includes(mask?.S)) record("transparency:unsupported-soft-mask");
              }
              if (state.BM && state.BM !== "Normal" && state.BM !== "Compatible") {
                record("transparency:blend-mode");
                if (!(Array.isArray(state.BM) ? state.BM : [state.BM])
                  .some((mode) => Object.hasOwn(CANVAS_BLEND_MODES, mode))) record("transparency:unsupported-blend-mode");
              }
              if (state.ca !== undefined && state.ca !== 1 || state.CA !== undefined && state.CA !== 1) record("transparency:alpha");
              break;
            }
            case "Do": {
              const object = this.objectFor(this.resolve(resources?.XObject)?.[name]);
              if (!object?.stream) {
                errors.push(`Missing XObject ${name}`);
                break;
              }
              const dictionary = object.value;
              if (dictionary.Subtype === "Image") {
                record("image:xobject");
                const bits = this.resolve(dictionary.BitsPerComponent);
                if (bits !== undefined) record(`image:bits:${bits}`);
                for (const filter of normalizeFilters(this.resolve(dictionary.Filter))) record(`image:filter:${filter}`);
                if (dictionary.ColorSpace) record(`image:color:${colorSpaceLabel(this.resolveImageColorSpace(dictionary.ColorSpace, resources))}`);
                if (dictionary.SMask) record("image:soft-mask");
                if (dictionary.Mask != null) {
                  record("image:mask");
                  record(Array.isArray(this.resolve(dictionary.Mask)) ? "image:mask:color-key" : "image:mask:explicit");
                }
                if (dictionary.ImageMask) record("image:stencil");
              } else if (dictionary.Subtype === "Form") {
                record("form:xobject");
                const group = this.resolve(dictionary.Group);
                if (group?.S === "Transparency") {
                  record("transparency:group");
                  if (group.I !== true) record("transparency:nonisolated-group");
                  if (group.K === true) record("transparency:knockout-group");
                }
                if (activeForms.has(object.id)) {
                  errors.push(`Cyclic Form XObject ${object.id}`);
                } else if (depth >= this.limits.maxFormXObjectDepth) {
                  errors.push(`Form XObject depth limit (${this.limits.maxFormXObjectDepth}) reached`);
                } else {
                  activeForms.add(object.id);
                  try {
                    const bytes = await this.decodeStream(object.stream.bytes, dictionary, this.limits.maxContentStreamBytes, budget);
                    const formTokens = this.tokenizeCached(dictionary, bytesToBinaryString(bytes));
                    await inspect(formTokens, this.resolve(dictionary.Resources) || resources, depth + 1);
                  } catch (error) {
                    if (this.signal.aborted || error instanceof PdfLimitError) throw error;
                    errors.push(`Form XObject ${object.id}: ${error.message}`);
                  } finally {
                    activeForms.delete(object.id);
                  }
                }
              } else {
                record(`xobject:${dictionary.Subtype || "unknown"}`);
              }
              break;
            }
            default:
              if (!CENSUS_KNOWN_OPERATORS.has(token.value)) record(`operator:${token.value}`);
          }
        }
      };
      await inspect(await this.pageTokens(page, index, budget), page.resources, 0);
      const annotations = this.resolve(page.object.Annots);
      if (Array.isArray(annotations)) {
        for (const ref of annotations) {
          const annotation = this.resolve(ref);
          if (annotation) record(`annotation:${annotation.Subtype || "unknown"}`);
        }
        for (const { object } of this.annotationAppearances(page)) {
          if (!object) continue;
          record("annotation:normal-appearance");
          const bytes = await this.decodeStream(object.stream.bytes, object.value, this.limits.maxContentStreamBytes, budget);
          await inspect(this.tokenizeCached(object.value, bytesToBinaryString(bytes)), this.resolve(object.value.Resources) || page.resources, 1);
        }
      }
      return { features: Object.fromEntries(Array.from(features).sort()), errors };
  }

  auditActiveContent() {
    if (!ENABLE_DIAGNOSTICS) {
      return;
    }
    const visited = new Set();
    let scanned = 0;
    const record = (name) => {
      this.activeContent.set(name, (this.activeContent.get(name) || 0) + 1);
    };
    const pending = [];
    for (const object of this.objects.values()) {
      pending.push(object.value);
      while (pending.length && scanned < this.limits.maxAuditNodes) {
        this.checkpoint();
        const value = this.resolve(pending.pop());
        if (!value || typeof value !== "object" || visited.has(value)) continue;
        visited.add(value);
        scanned++;
        if (Array.isArray(value)) {
          for (const item of value) if (item && typeof item === "object") pending.push(item);
          continue;
        }
        for (const marker of [value.Type, value.Subtype, value.S]) {
          const resolved = this.resolve(marker);
          if (ACTIVE_CONTENT_TYPES.has(resolved)) record(resolved);
        }
        for (const [key, child] of Object.entries(value)) {
          if (ACTIVE_CONTENT_KEYS.has(key)) record(key);
          if (child && typeof child === "object") pending.push(child);
        }
      }
      if (scanned >= this.limits.maxAuditNodes) {
        this.warnings.push(`Active-content audit truncated at ${this.limits.maxAuditNodes} nodes.`);
        break;
      }
    }
  }

  resolveColorSpace(value) {
    const colorSpace = this.resolve(value);
    if (Array.isArray(colorSpace)) {
      return colorSpace.map((part, index) => index === 0 ? part : this.resolve(part));
    }
    return colorSpace;
  }

  resolveImageColorSpace(value, resources) {
    const space = this.resolve(value);
    const aliases = { G: "DeviceGray", RGB: "DeviceRGB", CMYK: "DeviceCMYK" };
    return this.resolve(typeof space === "string" ?
      this.resolve(resources?.ColorSpace)?.[space] ?? aliases[space] ?? space : space);
  }

  async decodeImageStream(object, width, height, budget) {
    const { value: dictionary, stream } = object;
    const filters = normalizeFilters(this.resolve(dictionary.Filter));
    if (filters.at(-1) === "CCITTFaxDecode" || filters.at(-1) === "CCF") {
      const parameters = this.resolve(dictionary.DecodeParms ?? dictionary.DP);
      const params = this.resolve(Array.isArray(parameters) ? parameters.at(-1) : parameters) ?? {};
      const length = Math.ceil(width / 8) * height;
      this.limit("Decoded CCITT image bytes", length, this.limits.maxDecodedStreamBytes);
      return this.cacheDecoded(dictionary, this.limits.maxDecodedStreamBytes, budget, async () => {
        const encoded = await this.decodeFilters(stream.bytes, filters.slice(0, -1), this.limits.maxDecodedStreamBytes, budget);
        this.chargeDecodeWork(budget, length);
        return decodeCcitt(encoded, width, height, params, () => assertNotAborted(budget?.signal ?? this.signal));
      });
    }
    return applyImageDecodeParms(await this.decodeStream(stream.bytes, dictionary, this.limits.maxDecodedStreamBytes, budget), dictionary, width, height, this);
  }

  async renderPage(index, canvas, options = {}) {
    this.checkpoint();
    const page = this.pages[index];
    if (!page) {
      throw new Error(`Page ${index + 1} not found`);
    }
    const zoom = options.scale ?? 1;
    const scale = zoom * page.userUnit;
    const pixelRatio = options.pixelRatio ?? globalThis.devicePixelRatio ?? 1;
    if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(pixelRatio) || pixelRatio <= 0) {
      throw new Error("Invalid PDF render scale or pixel ratio.");
    }
    const mediaBox = page.mediaBox || [0, 0, 595, 842];
    const pageBox = page.cropBox || mediaBox;
    const rawWidth = Math.abs(pageBox[2] - pageBox[0]);
    const rawHeight = Math.abs(pageBox[3] - pageBox[1]);
    // Reject pathologically tiny or NaN boxes; clamp huge ones so we never
    // attempt a multi-gigapixel canvas allocation.
    const safeWidth = clampDimension(rawWidth, 595);
    const safeHeight = clampDimension(rawHeight, 842);
    const rotation = normalizeRotation(page.rotate);
    const boxWidth = safeWidth;
    const boxHeight = safeHeight;
    const width = rotation === 90 || rotation === 270 ? boxHeight : boxWidth;
    const height = rotation === 90 || rotation === 270 ? boxWidth : boxHeight;
    const pixelWidth = Math.max(1, Math.floor(width * scale * pixelRatio));
    const pixelHeight = Math.max(1, Math.floor(height * scale * pixelRatio));
    this.limit("Page canvas pixels", pixelWidth * pixelHeight, this.limits.maxPagePixels);
    this.limit("Page canvas dimension", Math.max(pixelWidth, pixelHeight), this.limits.maxPageDimensionPx);
    canvas.width = pixelWidth;
    canvas.height = pixelHeight;
    if (canvas.style) {
      canvas.style.width = `${Math.floor(width * scale)}px`;
      canvas.style.height = `${Math.floor(height * scale)}px`;
    }
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not allocate PDF canvas context.");
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
    context.fillStyle = "#fff";
    context.fillRect(0, 0, width * scale, height * scale);
    const renderer = new ContentRenderer(this, page, context, { scale, width, height, boxWidth, boxHeight, rotation, originX: pageBox[0], originY: pageBox[1], pixelRatio, fontMode: options.fontMode || "stable", signal: options.signal });
    assertNotAborted(renderer.signal);
    context.save();
    try {
      const tokens = await this.pageTokens(page, index, renderer.work.decoding);
      this.checkpoint();
      if (!this.eagerFonts) await this.preparePageFonts(page, tokens, renderer.work.decoding);
      await renderer.interpret(tokens);
    } finally {
      renderer.clearStack();
      context.restore();
    }
    await renderer.paintAnnotations();
    return { unsupportedOperators: renderer.unsupportedOperators, incomplete: renderer.unsupportedOperators.size > 0 };
  }

  async pageTokens(page, index, budget) {
    const cached = this.cachedTokens(page);
    if (cached) return cached;
    const decoded = await this.getPageContentStreams(page, index, budget);
    const existing = this.cachedTokens(page);
    if (existing) return existing;
    return this.tokenizeCached(page, decoded.map((stream) => bytesToBinaryString(stream)).join("\n"));
  }

  cachedTokens(key) {
    const entry = this.contentTokenCache.get(key);
    if (!entry) return null;
    this.contentTokenCache.delete(key);
    this.contentTokenCache.set(key, entry);
    return entry.tokens;
  }

  tokenizeCached(key, content) {
    const tokens = tokenizeContent(content, this.limits);
    const bytes = content.length * 2 + tokens.length * 48;
    if (bytes <= this.limits.maxCachedContentBytes) {
      while (this.cachedContentBytes + bytes > this.limits.maxCachedContentBytes) {
        const oldest = this.contentTokenCache.keys().next().value;
        this.cachedContentBytes -= this.contentTokenCache.get(oldest).bytes;
        this.contentTokenCache.delete(oldest);
      }
      this.contentTokenCache.set(key, { tokens, bytes });
      this.cachedContentBytes += bytes;
    }
    return tokens;
  }

  async readXref() {
    const start = this.source.lastIndexOf("startxref");
    const tail = start < 0 ? null : /^startxref\s+(\d+)\s+%%EOF\b/.exec(this.source.slice(start, start + 80));
    if (!tail) throw new Error("Missing startxref.");
    const entries = new Map(), visited = new Set(), trailer = Object.create(null);
    let rows = 0;
    const charge = (count) => {
      rows += count;
      this.limit("Cross-reference rows", rows, this.limits.maxObjects);
    };
    const readSection = async (offset) => {
      this.checkpoint();
      if (!Number.isSafeInteger(offset) || offset <= 0 || offset >= this.bytes.length || visited.has(offset)) {
        throw new Error("Invalid or circular cross-reference offset.");
      }
      visited.add(offset);
      this.limit("Cross-reference sections", visited.size, this.limits.maxXrefSections);
      if (this.source.startsWith("xref", offset) && isPdfDelimiter(this.source.charCodeAt(offset + 4))) {
        const parser = new PdfValueParser(this.source, offset + 4, this.limits.maxValueDepth);
        const section = new Map();
        for (;;) {
          parser.skipWhitespace();
          if (this.source.startsWith("trailer", parser.position)) {
            parser.position += 7;
            const dictionary = parser.parseValue();
            if (!dictionary || typeof dictionary !== "object" || Array.isArray(dictionary)) throw new Error("Invalid PDF trailer.");
            return { section, dictionary };
          }
          const first = readXrefInteger(parser);
          const count = readXrefInteger(parser);
          charge(count);
          for (let index = 0; index < count; index++) {
            const position = readXrefInteger(parser);
            const generation = readXrefInteger(parser);
            const type = parser.readAtom();
            if (type !== "n" && type !== "f") throw new Error("Invalid cross-reference table entry.");
            section.set(first + index, { type: type === "n" ? 1 : 0, position, generation });
          }
        }
      }
      const { value: dictionary, stream } = this.indirectObjectAt(offset);
      const widths = dictionary?.W;
      const rowSize = Array.isArray(widths) && widths.length === 3 &&
        widths.every((width) => Number.isInteger(width) && width >= 0 && width <= 6) && widths.reduce((a, b) => a + b, 0);
      const ranges = dictionary?.Index ?? [0, dictionary?.Size];
      if (dictionary?.Type !== "XRef" || !stream || !rowSize || !Array.isArray(ranges) || ranges.length % 2 !== 0 ||
          !ranges.every((value) => Number.isSafeInteger(value) && value >= 0)) throw new Error("Invalid cross-reference stream.");
      let size = 0;
      for (let index = 1; index < ranges.length; index += 2) size += ranges[index];
      charge(size);
      let bytes = await this.decodeStream(stream.bytes, dictionary);
      const params = dictionary.DecodeParms;
      if (params?.Predictor > 1) bytes = applyImageDecodeParms(bytes, dictionary, rowSize, size, this);
      if (bytes.length !== size * rowSize) throw new Error("Invalid cross-reference stream length.");
      const section = new Map();
      let cursor = 0;
      const field = (width) => {
        let value = 0;
        for (let index = 0; index < width; index++) value = value * 256 + bytes[cursor++];
        return value;
      };
      for (let range = 0; range < ranges.length; range += 2) {
        for (let index = 0; index < ranges[range + 1]; index++) {
          const type = widths[0] ? field(widths[0]) : 1;
          const position = field(widths[1]), generation = field(widths[2]);
          section.set(ranges[range] + index, { type, position, generation });
        }
      }
      return { section, dictionary };
    };
    let offset = Number(tail[1]);
    while (offset !== undefined) {
      const { section, dictionary } = await readSection(offset);
      if (dictionary.XRefStm !== undefined) {
        const hybrid = await readSection(dictionary.XRefStm);
        for (const [id, entry] of hybrid.section) section.set(id, entry);
      }
      for (const [id, entry] of section) if (!entries.has(id)) entries.set(id, entry);
      for (const [key, value] of Object.entries(dictionary)) if (!(key in trailer)) trailer[key] = value;
      offset = dictionary.Prev;
    }
    if (!trailer.Root?.ref || !entries.has(trailer.Root.ref)) throw new Error("Missing cross-reference catalog.");
    this.xref = entries;
    this.trailer = trailer;
  }

  indirectObjectAt(offset, lengthFor = null) {
    const header = /(\d+)[\x00\t\n\f\r ]+(\d+)[\x00\t\n\f\r ]+obj\b/y;
    header.lastIndex = offset;
    const match = header.exec(this.source);
    if (!match) throw new Error(`Missing PDF object header at byte ${offset}.`);
    const parser = new PdfValueParser(this.source, header.lastIndex, this.limits.maxValueDepth);
    const value = parser.parseValue();
    parser.skipWhitespace();
    const stream = extractStream(this.source, this.bytes, parser.position, value, lengthFor);
    parser.position = stream?.end ?? parser.position;
    parser.skipWhitespace();
    if (!this.source.startsWith("endobj", parser.position)) throw new Error(`Unterminated PDF object ${match[1]}.`);
    return { id: Number(match[1]), generation: Number(match[2]), value, stream };
  }

  readIndexedObjects() {
    const loading = new Set();
    const read = (id, generation) => {
      this.checkpoint();
      const entry = this.xref.get(id);
      if (entry?.type !== 1 || entry.generation !== generation) return null;
      if (this.objects.has(id)) return this.objects.get(id);
      if (loading.has(id)) throw new Error("Circular PDF stream length.");
      this.limit("Stream length reference depth", loading.size + 1, this.limits.maxValueDepth);
      loading.add(id);
      try {
        const object = this.indirectObjectAt(entry.position, (reference) => read(reference.ref, reference.generation)?.value);
        if (object.id !== id || object.generation !== generation) throw new Error(`Cross-reference does not match object ${id}.`);
        this.objects.set(id, object);
        this.directObjects++;
        recordFilter(this.filters, object.value);
        return object;
      } finally {
        loading.delete(id);
      }
    };
    for (const [id, entry] of this.xref) if (entry.type === 1) read(id, entry.generation);
  }

  readDirectObjects() {
    const objectPattern = /(?<!\d)(\d{1,15})[\x00\t\n\f\r ]+(\d{1,5})[\x00\t\n\f\r ]+obj\b/g;
    let match;
    while ((match = objectPattern.exec(this.source))) {
      this.checkpoint();
      this.limit("Objects in repair scan", this.directObjects + 1, this.limits.maxObjects);
      const id = Number(match[1]);
      const generation = Number(match[2]);
      const start = match.index + match[0].length;
      const parser = new PdfValueParser(this.source, start, this.limits.maxValueDepth);
      const value = parser.parseValue();
      parser.skipWhitespace();
      const stream = extractStream(this.source, this.bytes, parser.position, value);
      const end = this.source.indexOf("endobj", stream?.end ?? parser.position);
      if (end < 0) {
        continue;
      }
      this.objects.set(id, { id, generation, value, stream });
      this.directObjects += 1;
      recordFilter(this.filters, value);
      objectPattern.lastIndex = end + 6;
    }
  }

  decryptStandardDocument() {
    const startxref = this.source.lastIndexOf("startxref");
    let trailerIndex = this.source.lastIndexOf("trailer", startxref);
    let trailer = this.trailer;
    while (!this.trailer && trailerIndex >= 0 && !trailer?.Encrypt) {
      trailer = new PdfValueParser(this.source, trailerIndex + 7, this.limits.maxValueDepth).parseValue();
      trailerIndex = trailerIndex ? this.source.lastIndexOf("trailer", trailerIndex - 1) : -1;
    }
    if (!this.trailer && !trailer?.Encrypt) {
      trailer = Array.from(this.objects.values()).reverse().find((object) => object.value?.Type === "XRef" && object.value.Encrypt)?.value;
    }
    if (!trailer?.Encrypt) return;
    const encryptRef = trailer.Encrypt;
    const encryption = this.objectFor(encryptRef)?.value;
    if (!encryptRef?.ref || !encryption) throw new Error("Invalid PDF encryption dictionary.");
    if (encryption.Filter !== "Standard" || encryption.R !== 2 || encryption.V !== 1 ||
        (encryption.Length !== undefined && encryption.Length !== 40)) {
      throw new Error(`Unsupported PDF encryption: ${encryption.Filter || "unknown"} revision ${encryption.R ?? "unknown"} (V ${encryption.V ?? "unknown"}).`);
    }
    if (typeof this.password !== "string" || [...this.password].some((char) => char.charCodeAt(0) > 255)) {
      throw new Error("PDF password must be a byte string.");
    }
    const owner = pdfStringBytes(encryption.O);
    const user = pdfStringBytes(encryption.U);
    const id = pdfStringBytes(trailer.ID?.[0]);
    if (owner.length !== 32 || user.length !== 32 || !id.length || !Number.isInteger(encryption.P)) {
      throw new Error("Invalid Standard PDF encryption parameters.");
    }
    const padded = new Uint8Array(32);
    const password = Uint8Array.from(this.password, (char) => char.charCodeAt(0));
    padded.set(password.subarray(0, 32));
    padded.set(PASSWORD_PADDING.subarray(0, 32 - Math.min(32, password.length)), Math.min(32, password.length));
    const permissions = new Uint8Array(4);
    writeLittleEndian(permissions, 0, encryption.P, 4);
    const deriveKey = (userPassword) => md5(concatBytes(userPassword, owner, permissions, id)).subarray(0, 5);
    const validKey = (key) => rc4(key, PASSWORD_PADDING).every((byte, index) => byte === user[index]);
    let fileKey = deriveKey(padded);
    if (!validKey(fileKey)) {
      // An owner password recovers the padded user password through the O entry.
      fileKey = deriveKey(rc4(md5(padded).subarray(0, 5), owner));
      if (!validKey(fileKey)) throw new Error("Cannot decrypt PDF: a valid password is required.");
    }
    for (const object of this.objects.values()) {
      this.checkpoint();
      if (object.id === encryptRef.ref) continue;
      const suffix = new Uint8Array(5);
      writeLittleEndian(suffix, 0, object.id, 3);
      writeLittleEndian(suffix, 3, object.generation, 2);
      const objectKey = md5(concatBytes(fileKey, suffix)).subarray(0, 10);
      object.value = decryptPdfStrings(object.value, objectKey);
      if (object.stream) object.stream.bytes = rc4(objectKey, object.stream.bytes, this.signal);
    }
  }

  async readObjectStreams() {
    const streams = Array.from(this.objects.values()).filter((object) => object.value?.Type === "ObjStm" && object.stream);
    this.objectStreams = streams.length;
    this.limit("Object streams", streams.length, this.limits.maxObjectStreams);
    for (const object of streams) {
      this.checkpoint();
      try {
        const decoded = await this.decodeStream(object.stream.bytes, object.value);
        const headerLength = Number(resolvePrimitive(this, object.value.First)) || 0;
        const declaredObjectCount = Number(resolvePrimitive(this, object.value.N)) || 0;
        this.limit("Objects per object stream", declaredObjectCount, this.limits.maxObjectsPerObjectStream);
        const decodedText = bytesToBinaryString(decoded);
        const header = decodedText.slice(0, headerLength).trim().split(/\s+/).map(Number);
        const body = decodedText.slice(headerLength);
        for (let index = 0; index < declaredObjectCount; index += 1) {
          const objectId = header[index * 2];
          const offset = header[index * 2 + 1];
          if (!Number.isFinite(objectId) || !Number.isFinite(offset)) {
            continue;
          }
          const entry = this.xref?.get(objectId);
          if (this.xref && (entry?.type !== 2 || entry.position !== object.id || entry.generation !== index)) continue;
          const parser = new PdfValueParser(body, offset, this.limits.maxValueDepth);
          const value = parser.parseValue();
          if (!this.objects.has(objectId)) {
            this.limit("Objects", this.objects.size + 1, this.limits.maxObjects);
            this.objects.set(objectId, { id: objectId, generation: 0, value, stream: null, compressedIn: object.id });
            recordFilter(this.filters, value);
          }
        }
        this.decodedObjectStreams += 1;
      } catch (error) {
        if (this.signal.aborted || error instanceof PdfLimitError) throw error;
        if (ENABLE_DIAGNOSTICS) {
          this.warnings.push(`Could not decode object stream ${object.id}: ${error.message}`);
        }
      }
    }
  }

  collectPages() {
    const catalog = this.xref ? this.resolve(this.trailer.Root) :
      Array.from(this.objects.values()).find((object) => object.value?.Type === "Catalog")?.value;
    const pagesRoot = this.resolve(catalog?.Pages);
    this.pages = [];
    this.walkPages(pagesRoot, {}, 0, new Set());
  }

  walkPages(node, inherited, depth = 0, visited = new Set()) {
    this.checkpoint();
    if (!node) {
      return;
    }
    this.limit("Page tree depth", depth, this.limits.maxPageDepth);
    if (typeof node === "object" && node !== null) {
      if (visited.has(node)) {
        if (ENABLE_DIAGNOSTICS) this.warnings.push("Cycle detected in page tree; bailing out of branch.");
        return;
      }
      visited.add(node);
    }
    const nextInherited = {
      resources: this.resolve(node.Resources) || inherited.resources,
      mediaBox: numericArray(this.resolve(node.MediaBox)) || inherited.mediaBox,
      cropBox: numericArray(this.resolve(node.CropBox)) || inherited.cropBox,
      rotate: normalizeRotation(this.resolve(node.Rotate) ?? inherited.rotate ?? 0),
    };
    if (node.Type === "Page") {
      this.limit("Page count", this.pages.length + 1, this.limits.maxPages);
      this.pages.push({
        object: node,
        resources: nextInherited.resources,
        mediaBox: orderedBox(nextInherited.mediaBox) || [0, 0, 595, 842],
        cropBox: intersectPageBoxes(nextInherited.mediaBox, nextInherited.cropBox),
        rotate: nextInherited.rotate,
        userUnit: positiveNumber(this.resolve(node.UserUnit)) ?? 1,
        contents: node.Contents,
      });
      return;
    }
    const kids = this.resolve(node.Kids) || [];
    this.limit("Page children", kids.length, this.limits.maxPageKids);
    for (let index = 0; index < kids.length; index += 1) {
      this.walkPages(this.resolve(kids[index]), nextInherited, depth + 1, visited);
    }
  }

  async collectFonts() {
    const visitedResources = new Map();
    const visitedForms = new Map();
    const collect = async (resources, depth) => {
      this.checkpoint();
      resources = this.resolve(resources);
      if (!resources || (visitedResources.get(resources) ?? Infinity) <= depth) return;
      visitedResources.set(resources, depth);
      const fonts = this.resolve(resources.Font) || {};
      for (const [resourceName, fontRef] of Object.entries(fonts)) {
        await this.ensureFont(resourceName, fontRef, this.decodeBudget);
      }
      if (depth >= this.limits.maxFormXObjectDepth) {
        if (ENABLE_DIAGNOSTICS && Object.keys(this.resolve(resources.XObject) || {}).length) {
          this.warnings.push(`Form font discovery depth limit (${this.limits.maxFormXObjectDepth}) reached.`);
        }
        return;
      }
      for (const ref of Object.values(this.resolve(resources.XObject) || {})) {
        const object = this.objectFor(ref);
        if (object?.value?.Subtype !== "Form" || (visitedForms.get(object.id) ?? Infinity) <= depth) continue;
        visitedForms.set(object.id, depth);
        await collect(this.resolve(object.value.Resources) || resources, depth + 1);
      }
      for (const ref of Object.values(this.resolve(resources.Pattern) || {})) {
        const object = this.objectFor(ref);
        if (object?.value?.PatternType === 1) await collect(object.value.Resources, depth + 1);
      }
    };
    for (const page of this.pages) {
      await collect(page.resources, 0);
      for (const { object } of this.annotationAppearances(page)) if (object) await collect(object.value.Resources, 0);
    }
  }

  ensureFont(resourceName, fontRef, budget) {
    if (!fontRef) return;
    const objectId = fontRef.ref || fontRef;
    if (this.fonts.has(objectId)) return;
    const pending = this.fontTasks.get(objectId);
    if (pending) return pending;
    const shared = budget && {
      get bytes() { return budget.bytes; },
      set bytes(value) { budget.bytes = value; },
      signal: this.signal,
    };
    const task = this.prepareFont(resourceName, fontRef, objectId, shared).finally(() => this.fontTasks.delete(objectId));
    this.fontTasks.set(objectId, task);
    return task;
  }

  async preparePageFonts(page, tokens, budget) {
    if (this.preparedPageFonts.has(page)) return;
    const resources = this.resolve(page.resources?.Font);
    if (resources) {
      const requested = new Set();
      for (let index = 2; index < tokens.length; index++) {
        const token = tokens[index];
        if (token.type !== "operator" || token.value !== "Tf" ||
            tokens[index - 1].type !== "value" || tokens[index - 2].type !== "value") continue;
        const name = tokens[index - 2].value;
        if (typeof name === "string" && Object.hasOwn(resources, name)) requested.add(name);
      }
      const names = [...requested];
      for (let index = 0; index < names.length; index += 3) {
        assertNotAborted(budget.signal);
        await Promise.all(names.slice(index, index + 3).map((name) => this.ensureFont(name, resources[name], budget)));
      }
    }
    this.preparedPageFonts.add(page);
  }

  async prepareFont(resourceName, fontRef, objectId, budget) {
    const font = this.resolve(fontRef) || {};
    let toUnicode = null;
    const cmapObject = this.objectFor(font.ToUnicode);
    if (cmapObject?.stream) {
      try {
        const cmapBytes = await this.decodeStream(cmapObject.stream.bytes, cmapObject.value, this.limits.maxDecodedStreamBytes, budget);
        toUnicode = parseToUnicodeCMap(bytesToBinaryString(cmapBytes), this.limits.maxCMapEntries);
      } catch (error) {
        if (this.signal.aborted || error instanceof PdfLimitError) throw error;
        if (ENABLE_DIAGNOSTICS) {
          this.warnings.push(`Could not decode ToUnicode map for ${resourceName}: ${error.message}`);
        }
      }
    }
    const descendantFont = Array.isArray(font.DescendantFonts) ? this.resolve(font.DescendantFonts[0]) : null;
    const descriptor = this.resolve(font.FontDescriptor) || this.resolve(descendantFont?.FontDescriptor) || null;
    const embeddedFont = await this.loadEmbeddedFont(resourceName, font, descendantFont, descriptor, budget);
    const type3 = font.Subtype === "Type3";
    const metrics = buildFontMetrics(type3 ? {
      ...font, Encoding: this.resolve(font.Encoding), FirstChar: this.resolve(font.FirstChar), Widths: this.resolve(font.Widths),
    } : font, descendantFont, toUnicode);
    await installEmbeddedBrowserFont(this, embeddedFont, metrics, toUnicode, font, descendantFont, budget);
    const embeddedOutlineUsable = Boolean(embeddedFont?.outlineFont && !metrics.isCidFont &&
      (embeddedFont.format === "type1" || embeddedFont.format === "truetype" && embeddedFont.outlineFont.cmap.size));
    const embeddedOutlineExperimental = Boolean(ENABLE_EXPERIMENTAL_OUTLINES && embeddedFont?.outlineFont?.kind === "cff" && !metrics.isCidFont && toUnicode?.size);
    if (embeddedOutlineUsable && embeddedFont?.error === embeddedFont.outlineFont.browserInstallableError) embeddedFont.error = null;
    if (embeddedFont?.error) {
      this.warnings.push(`Font ${resourceName} (${font.BaseFont || "unknown"}): ${embeddedFont.error}`);
    }
    this.checkpoint();
    this.fonts.set(objectId, {
      objectId,
      resourceName,
      subtype: font.Subtype || "unknown",
      glyphProcedures: type3 ? this.resolve(font.CharProcs) : null,
      glyphMatrix: type3 ? numericArray(this.resolve(font.FontMatrix)) || [0.001, 0, 0, 0.001, 0, 0] : null,
      glyphResources: type3 ? font.Resources : null,
      baseFont: font.BaseFont || "unknown",
      hasEmbeddedFont: Boolean(embeddedFont),
      embeddedFontFamily: embeddedFont?.family || null,
      embeddedFontFormat: embeddedFont?.format || null,
      embeddedFontLoaded: Boolean(embeddedFont?.loaded),
      paintCodes: embeddedFont?.loaded ? embeddedFont.paintCodes : null,
      embeddedFontError: embeddedFont?.error || null,
      embeddedOutlineFont: embeddedFont?.outlineFont || null,
      outlineGids: embeddedFont?.outlineGids || null,
      embeddedOutlineLoaded: Boolean(embeddedFont?.outlineFont),
      embeddedOutlineUsable,
      embeddedOutlineExperimental,
      toUnicode,
      widths: metrics.widths,
      defaultWidth: metrics.defaultWidth,
      hasExplicitDefaultWidth: metrics.hasExplicitDefaultWidth,
      codeByteWidths: metrics.codeByteWidths,
      glyphMaps: numericGlyphMaps(toUnicode),
      codeToGlyphName: embeddedFont?.format === "type1" && !font.Encoding && embeddedFont.outlineFont?.encoding.size ?
        embeddedFont.outlineFont.encoding : metrics.codeToGlyphName,
      isCidFont: metrics.isCidFont,
    });
  }

  *annotationAppearances(page) {
    const annotations = this.resolve(page.object.Annots);
    if (!Array.isArray(annotations)) return;
    for (const reference of annotations) {
      const annotation = this.resolve(reference);
      if (!annotation || (Number(annotation.F) & (1 | 2 | 32))) continue;
      const normal = this.resolve(annotation.AP)?.N;
      const states = this.resolve(normal);
      const appearance = this.objectFor(normal)?.stream ? normal : states?.[annotation.AS];
      const object = appearance && this.objectFor(appearance);
      yield { annotation, object: object?.stream && object.value.Subtype === "Form" ? object : null };
    }
  }

  async loadEmbeddedFont(resourceName, font, descendantFont, descriptor, budget) {
    const entry = embeddedFontEntry(descriptor);
    if (!entry) {
      return null;
    }
    const object = this.objectFor(entry.ref);
    if (!object?.stream) {
      return null;
    }
    const format = entry.format === "fontfile3" ? object.value.Subtype || entry.format : entry.format;
    const family = `PdfLite-${++nextEmbeddedFontId}-${resourceName}-${object.id}`;
    const embedded = { family, format, loaded: false, error: null, outlineFont: null, bytes: null };
    let bytes;
    try {
      bytes = await this.decodeStream(object.stream.bytes, object.value, this.limits.maxFontBytes, budget);
      if (format === "OpenType") {
        const cff = trueTypeTables(bytes).get("CFF ");
        if (cff && cff.offset + cff.length <= bytes.length) {
          bytes = bytes.subarray(cff.offset, cff.offset + cff.length);
          embedded.format = descendantFont?.Subtype === "CIDFontType0" ? "CIDFontType0C" : "Type1C";
        } else {
          embedded.format = "truetype";
        }
      }
      this.limit(`Embedded font ${object.id} size`, bytes.byteLength, this.limits.maxFontBytes);
      embedded.bytes = bytes;
      if (embedded.format === "truetype") {
        embedded.outlineFont = parseTrueTypeFont(bytes);
      } else if (embedded.format === "Type1C" || embedded.format === "CIDFontType0C") {
        embedded.outlineFont = parseCffFont(bytes);
        if (!embedded.outlineFont || (embedded.format === "CIDFontType0C") !== embedded.outlineFont.cidKeyed) {
          throw new Error(`Invalid ${embedded.format} font data`);
        }
      } else if (embedded.format === "type1") {
        embedded.outlineFont = parseType1Outlines(bytes, this.resolve(object.value.Length1), this.resolve(object.value.Length2));
      } else {
        embedded.error = `Unsupported embedded font format ${format}`;
      }
    } catch (error) {
      if (this.signal.aborted || error instanceof PdfLimitError) throw error;
      embedded.error = error.message;
      return embedded;
    }
    if (embedded.format === "truetype") embedded.error ||= embedded.outlineFont?.browserInstallableError || null;
    return embedded;
  }

  async getPageContentStreams(page, index, budget) {
    const contents = page.contents;
    const resolvedContents = this.resolve(contents);
    const refs = Array.isArray(contents) ? contents : Array.isArray(resolvedContents) ? resolvedContents : [contents];
    const streams = [];
    let totalBytes = 0;
    for (const ref of refs) {
      const object = this.objectFor(ref);
      if (object?.stream) {
        const stream = await this.decodeStream(object.stream.bytes, object.value, this.limits.maxContentStreamBytes - totalBytes, budget);
        totalBytes += stream.length;
        this.limit(`Page ${index + 1} content stream bytes`, totalBytes, this.limits.maxContentStreamBytes);
        streams.push(stream);
      }
    }
    return streams;
  }

  async decodeStream(bytes, dictionary = {}, maxBytes = this.limits.maxDecodedStreamBytes, budget = this.decodeBudget) {
    const filters = normalizeFilters(this.resolve(dictionary.Filter));
    if (!filters.length) {
      this.limit("Decoded stream size", bytes.byteLength, Math.min(maxBytes, this.limits.maxDecodedStreamBytes));
      assertNotAborted(budget?.signal ?? this.signal);
      return bytes;
    }
    return this.cacheDecoded(dictionary, maxBytes, budget, () => this.decodeFilters(bytes, filters, maxBytes, budget));
  }

  async cacheDecoded(key, maxBytes, budget, decode) {
    assertNotAborted(budget?.signal ?? this.signal);
    const cached = this.decodedStreamCache.get(key);
    if (cached) {
      this.limit("Decoded stream size", cached.byteLength, maxBytes);
      this.decodedStreamCache.delete(key);
      this.decodedStreamCache.set(key, cached);
      return cached;
    }
    const pending = this.pendingDecodes.get(key);
    if (pending && pending.budget === budget && pending.maxBytes === maxBytes) {
      return pending.promise;
    }
    const entry = { budget, maxBytes, promise: decode() };
    if (!pending) this.pendingDecodes.set(key, entry);
    try {
      const output = await entry.promise;
      assertNotAborted(budget?.signal ?? this.signal);
      if (output.byteLength && output.byteLength <= this.limits.maxDecodedDocumentBytes && !this.decodedStreamCache.has(key)) {
        while (this.decodedBytes + output.byteLength > this.limits.maxDecodedDocumentBytes) {
          const oldest = this.decodedStreamCache.keys().next().value;
          this.decodedBytes -= this.decodedStreamCache.get(oldest).byteLength;
          this.decodedStreamCache.delete(oldest);
        }
        this.decodedStreamCache.set(key, output);
        this.decodedBytes += output.byteLength;
      }
      return output;
    } finally {
      if (this.pendingDecodes.get(key) === entry) this.pendingDecodes.delete(key);
    }
  }

  chargeDecodeWork(budget, bytes) {
    if (!budget) return;
    this.limit("Decoded work bytes", budget.bytes + bytes, this.limits.maxDecodedWorkBytes);
    budget.bytes += bytes;
  }

  async decodeFilters(bytes, filters, maxBytes, budget) {
    let output = bytes;
    for (const filter of filters) {
      const signal = budget?.signal ?? this.signal;
      assertNotAborted(signal);
      const remaining = budget ? this.limits.maxDecodedWorkBytes - budget.bytes : Infinity;
      const limit = Math.min(maxBytes, this.limits.maxDecodedStreamBytes, remaining);
      if (filter === "FlateDecode" || filter === "Fl") {
        output = await inflate(output, limit, signal);
      } else if (filter === "ASCIIHexDecode" || filter === "AHx") {
        output = decodeAsciiHex(output, limit);
      } else if (filter === "ASCII85Decode" || filter === "A85") {
        output = decodeAscii85(output, limit);
      } else if (filter === "RunLengthDecode" || filter === "RL") {
        output = decodeRunLength(output, limit);
      } else {
        throw new Error(`Unsupported stream filter ${filter}`);
      }
      this.chargeDecodeWork(budget, output.byteLength);
    }
    return output;
  }

  objectFor(value) {
    if (value?.ref === undefined) return null;
    const object = this.objects.get(value.ref);
    return object?.generation === value.generation ? object : null;
  }

  resolve(value, depth = 0) {
    if (depth > 20) {
      return value;
    }
    if (value?.ref) {
      return this.resolve(this.objectFor(value)?.value, depth + 1);
    }
    return value;
  }
}

class ContentRenderer {
  constructor(pdf, page, context, metrics) {
    this.pdf = pdf;
    this.page = page;
    this.context = context;
    this.scale = metrics.scale;
    this.pageWidth = metrics.width;
    this.pageHeight = metrics.height;
    this.pageBoxWidth = metrics.boxWidth || metrics.width;
    this.pageBoxHeight = metrics.boxHeight || metrics.height;
    this.rotation = metrics.rotation || 0;
    this.originX = metrics.originX || 0;
    this.originY = metrics.originY || 0;
    this.pixelRatio = metrics.pixelRatio || 1;
    this.transparencyBudget = metrics.transparencyBudget || { pixels: 0 };
    this.layerX = metrics.layerX ?? 0;
    this.layerY = metrics.layerY ?? 0;
    this.opaqueBackdrop = metrics.opaqueBackdrop ?? true;
    this.activeMaskKey = null;
    this.nonIsolatedGroupDepth = 0;
    this.fontMode = metrics.fontMode || "stable";
    this.signal = metrics.signal ? AbortSignal.any([metrics.signal, pdf.signal]) : pdf.signal;
    this.work = metrics.work || { operators: 0, tokens: 0, patternPixels: 0, colorFunctions: 0, colorSteps: 0, outlineSteps: 0, meshRecords: 0, meshWork: 0,
      decoding: { bytes: 0, signal: this.signal } };
    this.stack = [];
    this.state = this.defaultState();
    this.unsupportedOperators = new Map();
    this.resources = page.resources || {};
    this.resourceStack = [];
    this.activeForms = metrics.activeForms || new Set();
    this.patternBase = [1, 0, 0, 1, 0, 0];
    this.textClip = null;
    this.resetPath();
    this.glyphWidths = new Map();
    this.patternMatrices = new WeakMap();
    this.vectorColors = new WeakMap();
  }

  defaultState() {
    return {
      ctm: [1, 0, 0, 1, 0, 0],
      fill: "#000",
      stroke: "#000",
      fillColorSpace: "DeviceGray",
      strokeColorSpace: "DeviceGray",
      fillAlpha: 1,
      strokeAlpha: 1,
      alphaIsShape: false,
      blendMode: "Normal",
      softMask: null,
      lineWidth: 1,
      lineDash: [],
      lineDashOffset: 0,
      miterLimit: 10,
      lineCap: "butt",
      lineJoin: "miter",
      fontName: null,
      fontSize: 10,
      charSpacing: 0,
      wordSpacing: 0,
      horizontalScale: 1,
      leading: 0,
      textRenderingMode: 0,
      textRise: 0,
      textMatrix: [1, 0, 0, 1, 0, 0],
      lineMatrix: [1, 0, 0, 1, 0, 0],
    };
  }

  async interpret(content) {
    assertNotAborted(this.signal);
    const tokens = typeof content === "string" ? tokenizeContent(content, this.pdf.limits) : content;
    const operands = [];
    for (const token of tokens) {
      assertNotAborted(this.signal);
      if (++this.work.tokens % 4096 === 0) {
        await new Promise((resolve) => setTimeout(resolve, 0));
        assertNotAborted(this.signal);
      }
      if (token.type === "value") {
        operands.push(token.value);
        if (operands.length > this.pdf.limits.maxOperands) {
          throw new Error(`PDF limit exceeded: content operands > ${this.pdf.limits.maxOperands}`);
        }
        continue;
      }
      this.chargeOperator();
      if (this.knockoutGroup && (token.type === "image" || KNOCKOUT_COMPLEX_OPERATORS.has(token.value))) {
        this.unsupported("Do/TransparencyKnockout");
      }
      const task = token.type === "image" ? this.paintInlineImage(token.value) : this.applyOperator(token.value, operands);
      if (task) await task;
      operands.length = 0;
    }
  }

  chargeOperator() {
    if (++this.work.operators > this.pdf.limits.maxContentOperators) {
      throw new PdfLimitError(`PDF limit exceeded: content operators > ${this.pdf.limits.maxContentOperators}`);
    }
  }

  applyOperator(operator, operands) {
    if (this.glyphProcedure?.uncolored && COLOR_OPERATORS.has(operator)) return;
    if (this.state.softMask && this.activeMaskKey !== softMaskKey(this.state.softMask) && DIRECT_PAINT_OPERATORS.has(operator)) {
      return this.paintMaskedOperator(operator, operands);
    }
    switch (operator) {
      case "q":
        if (this.stack.length >= this.pdf.limits.maxGraphicsStackDepth) {
          this.pdf.limit("Graphics stack depth", this.stack.length + 1, this.pdf.limits.maxGraphicsStackDepth);
        }
        this.stack.push({ ...this.state });
        this.context.save();
        break;
      case "Q":
        if (this.stack.length) {
          const { textMatrix, lineMatrix } = this.state;
          this.state = this.stack.pop();
          this.state.textMatrix = textMatrix;
          this.state.lineMatrix = lineMatrix;
          this.context.restore();
        } else {
          this.unsupported("Q/Unbalanced");
        }
        break;
      case "cm":
        this.state.ctm = multiplyMatrix(this.state.ctm, operands.slice(-6).map(Number));
        break;
      case "w":
        this.state.lineWidth = Math.max(0, Number(operands.at(-1)) || 0);
        break;
      case "M":
        this.state.miterLimit = Number(operands.at(-1)) || 10;
        break;
      case "d":
        this.state.lineDash = Array.isArray(operands[0]) ? operands[0].map(Number) : [];
        this.state.lineDashOffset = Number(operands[1]) || 0;
        break;
      case "J":
        this.state.lineCap = ["butt", "round", "square"][Number(operands.at(-1))] || "butt";
        break;
      case "j":
        this.state.lineJoin = ["miter", "round", "bevel"][Number(operands.at(-1))] || "miter";
        break;
      case "rg":
      case "g":
        this.state.fillColorSpace = operator === "g" ? "DeviceGray" : "DeviceRGB";
        this.state.fill = colorFromOperands(operator, operands);
        break;
      case "RG":
      case "G":
        this.state.strokeColorSpace = operator === "G" ? "DeviceGray" : "DeviceRGB";
        this.state.stroke = colorFromOperands(operator, operands);
        break;
      case "k":
        this.state.fillColorSpace = "DeviceCMYK";
        this.state.fill = colorFromColorSpace("DeviceCMYK", operands);
        break;
      case "K":
        this.state.strokeColorSpace = "DeviceCMYK";
        this.state.stroke = colorFromColorSpace("DeviceCMYK", operands);
        break;
      case "cs":
        this.state.fillColorSpace = operands.at(-1) || this.state.fillColorSpace;
        break;
      case "CS":
        this.state.strokeColorSpace = operands.at(-1) || this.state.strokeColorSpace;
        break;
      case "sc":
      case "scn":
        return this.setColor("fill", operands);
      case "SC":
      case "SCN":
        return this.setColor("stroke", operands);
      case "gs":
        this.applyGraphicsState(operands.at(-1));
        break;
      case "sh":
        return this.paintShading(operands.at(-1));
      case "BX":
      case "EX":
        break;
      case "ri":
      case "i":
        break;
      case "BT":
        this.state.textMatrix = [1, 0, 0, 1, 0, 0];
        this.state.lineMatrix = [1, 0, 0, 1, 0, 0];
        this.textClip = null;
        break;
      case "ET":
        if (this.textClip?.path && !this.textClip.failed) this.context.clip(this.textClip.path);
        this.textClip = null;
        break;
      case "Tf":
        this.state.fontName = operands[0];
        if (typeof operands[1] === "number" && Number.isFinite(operands[1])) this.state.fontSize = operands[1];
        return this.pdf.ensureFont(this.state.fontName, this.pdf.resolve(this.resources?.Font)?.[this.state.fontName], this.work.decoding);
      case "Tc":
        this.state.charSpacing = Number(operands[0]) || 0;
        break;
      case "Tw":
        this.state.wordSpacing = Number(operands[0]) || 0;
        break;
      case "Tz":
        if (typeof operands[0] === "number" && Number.isFinite(operands[0])) this.state.horizontalScale = operands[0] / 100;
        break;
      case "TL":
        this.state.leading = Number(operands[0]) || 0;
        break;
      case "Tr":
        this.state.textRenderingMode = Number(operands[0]) || 0;
        break;
      case "Ts":
        this.state.textRise = Number(operands[0]) || 0;
        break;
      case "Td":
        this.moveText(Number(operands[0]) || 0, Number(operands[1]) || 0);
        break;
      case "TD": {
        const leading = Number(operands[1]) || 0;
        this.state.leading = -leading;
        this.moveText(Number(operands[0]) || 0, leading);
        break;
      }
      case "Tm":
        this.state.textMatrix = operands.slice(0, 6).map(Number);
        this.state.lineMatrix = this.state.textMatrix.slice();
        break;
      case "T*":
        this.moveText(0, -this.state.leading);
        break;
      case "Tj":
        return this.showText(operands.at(-1));
      case "'":
        this.moveText(0, -this.state.leading);
        return this.showText(operands.at(-1));
      case "\"":
        this.state.wordSpacing = Number(operands[0]) || 0;
        this.state.charSpacing = Number(operands[1]) || 0;
        this.moveText(0, -this.state.leading);
        return this.showText(operands.at(-1));
      case "TJ":
        return this.showTextArray(operands.at(-1));
      case "d0":
      case "d1":
        this.setGlyphMetrics(operator, operands);
        break;
      case "Do":
        return this.paintXObject(operands.at(-1));
      case "m":
        this.pathMove(operands);
        break;
      case "l":
        this.pathLine(operands);
        break;
      case "c":
        this.pathCurve(operands);
        break;
      case "v":
        this.pathCurveFromCurrent(operands);
        break;
      case "y":
        this.pathCurveToFinalPoint(operands);
        break;
      case "re":
        this.pathRect(operands);
        break;
      case "h":
        this.path.closePath();
        this.currentPoint = this.currentSubpathStart;
        break;
      case "W":
        this.pendingClip = "nonzero";
        break;
      case "W*":
        this.pendingClip = "evenodd";
        break;
      case "S":
        this.stroke();
        break;
      case "s":
        this.path.closePath();
        this.stroke();
        break;
      case "f":
      case "F":
        this.fill();
        break;
      case "f*":
        this.fill("evenodd");
        break;
      case "B":
        this.fill("nonzero", false);
        this.stroke(false);
        break;
      case "B*":
        this.fill("evenodd", false);
        this.stroke(false);
        break;
      case "b":
        this.path.closePath();
        this.fill("nonzero", false);
        this.stroke(false);
        break;
      case "b*":
        this.path.closePath();
        this.fill("evenodd", false);
        this.stroke(false);
        break;
      case "n":
        this.endPath();
        break;
      case "BDC":
      case "BMC":
      case "EMC":
      case "MP":
      case "DP":
        break;
      default:
        this.unsupported(operator);
    }
  }

  async paintMaskedOperator(operator, operands) {
    const text = operator === "Tj" || operator === "TJ" || operator === "'" || operator === "\"";
    const clip = text ? null : this.pendingClip, path = this.path;
    const bounds = text ? null : this.pathBounds;
    const erasePath = this.knockoutGroup && ["f", "F", "f*"].includes(operator) &&
      this.canKnockOutColor(this.state.fill) ? { path, rule: operator === "f*" ? "evenodd" : "nonzero" } : null;
    if (this.knockoutGroup && !erasePath) this.unsupported("Do/TransparencyKnockout");
    let padding = 1;
    if (!text && "SsBb".includes(operator[0])) {
      const [a, b, c, d] = this.state.ctm;
      padding += Math.max(this.state.lineWidth * Math.hypot(a, b, c, d) * this.scale, 1) * Math.max(this.state.miterLimit, 1);
    }
    if (!text) this.pendingClip = null;
    const drawn = await this.paintIsolated(() => this.applyOperator(operator, operands), this.state.softMask,
      bounds?.map((value, index) => value + (index < 2 ? -padding : padding)), { erasePath });
    if (!drawn) {
      if (text) throw new Error("Missing soft mask painting layer.");
      this.resetPath();
    }
    if (clip) this.context.clip(path, clip);
  }

  moveText(x, y) {
    const next = multiplyMatrix(this.state.lineMatrix, [1, 0, 0, 1, x, y]);
    this.state.lineMatrix = next;
    this.state.textMatrix = next.slice();
  }

  showTextArray(parts) {
    if (!Array.isArray(parts)) {
      return;
    }
    if (this.currentFont()?.subtype === "Type3") return this.showType3TextArray(parts);
    for (const part of parts) {
      if (typeof part === "number") {
        this.advanceText(-(part / 1000) * this.state.fontSize * this.state.horizontalScale);
      } else {
        this.showText(part);
      }
    }
  }

  async showType3TextArray(parts) {
    for (const part of parts) {
      if (typeof part === "number") this.advanceText(-(part / 1000) * this.state.fontSize * this.state.horizontalScale);
      else await this.showText(part);
    }
  }

  showText(value) {
    const glyphs = this.decodeGlyphRun(value);
    if (!glyphs.length) return;
    const font = this.currentFont();
    if (font?.subtype === "Type3") return this.paintType3Glyphs(font, glyphs);
    if (this.state.fontSize === 0 || this.state.horizontalScale === 0) return;
    const textMatrix = multiplyMatrix(this.state.ctm, this.state.textMatrix);
    const textYScale = Math.hypot(textMatrix[2], textMatrix[3]) || Math.hypot(textMatrix[0], textMatrix[1]) || 1;
    const fontSize = Math.abs(this.state.fontSize * textYScale * this.scale) || 1;
    this.context.save();
    this.context.fillStyle = this.state.fill;
    this.context.globalAlpha = this.state.fillAlpha;
    this.context.strokeStyle = this.state.stroke;
    const [a, b, c, d] = this.state.ctm;
    const xSquared = a * a + b * b, ySquared = c * c + d * d;
    const uniformlyScaled = xSquared > 0 && Math.abs(xSquared - ySquared) <= xSquared * 1e-10 &&
      Math.abs(a * c + b * d) <= xSquared * 1e-10;
    this.context.lineWidth = this.state.lineWidth * this.scale * (uniformlyScaled ? Math.sqrt(xSquared) : 1);
    this.context.lineCap = this.state.lineCap;
    this.context.lineJoin = this.state.lineJoin;
    this.context.font = canvasFontFor(font, fontSize);
    const [originX, originY] = transformPoint(textMatrix, 0, this.state.textRise);
    const [canvasX, canvasY] = this.pagePoint(originX, originY);
    const [textXAxisX, textXAxisY] = this.pageVector(textMatrix[0], textMatrix[1]);
    const [textYAxisX, textYAxisY] = this.pageVector(textMatrix[2], textMatrix[3]);
    const unitScale = Math.hypot(textYAxisX, textYAxisY) || Math.hypot(textXAxisX, textXAxisY) || this.scale || 1;
    this.context.translate(canvasX, canvasY);
    this.context.transform(textXAxisX / unitScale, textXAxisY / unitScale, -textYAxisX / unitScale, -textYAxisY / unitScale, 0, 0);
    this.context.scale(this.state.horizontalScale, 1);
    const clipMatrix = this.state.textRenderingMode >= 4 ? new DOMMatrix([
      this.state.horizontalScale * textXAxisX / unitScale, this.state.horizontalScale * textXAxisY / unitScale,
      -textYAxisX / unitScale, -textYAxisY / unitScale, canvasX, canvasY,
    ]) : null;
    let advance;
    let advanceIncludesSpacing = false;
    if (clipMatrix || font?.paintCodes || font?.embeddedOutlineUsable || glyphs.some((glyph) => Number.isFinite(glyph.width))) {
      advance = this.paintGlyphRun(glyphs, unitScale, fontSize, clipMatrix);
      advanceIncludesSpacing = true;
    } else {
      const text = glyphs.map((glyph) => glyph.text).join("");
      this.paintText(text, 0, 0);
      advance = this.textAdvance(text, this.context.measureText(text).width / unitScale);
    }
    this.context.restore();
    this.advanceText(advanceIncludesSpacing ? advance * this.state.horizontalScale : advance);
  }

  async paintType3Glyphs(font, glyphs) {
    const matrix = font.glyphMatrix;
    if (!font.glyphProcedures || matrix.length !== 6 || !matrix.every(Number.isFinite)) {
      this.unsupported("Tf/Type3Resources");
      return;
    }
    const { fontSize, horizontalScale, textRise, textRenderingMode, charSpacing, wordSpacing } = this.state;
    for (const glyph of glyphs) {
      assertNotAborted(this.signal);
      this.chargeOperator();
      const name = glyph.glyphName;
      const procedure = this.pdf.objectFor(font.glyphProcedures[name] ?? font.glyphProcedures[".notdef"]);
      let width = font.widths.get(glyph.code);
      if (procedure?.stream && fontSize && horizontalScale && textRenderingMode !== 3 && textRenderingMode !== 7) {
        if (this.activeForms.has(procedure)) {
          this.unsupported("Tf/Type3Cycle");
        } else {
          const transform = multiplyMatrix(this.state.textMatrix,
            multiplyMatrix([fontSize * horizontalScale, 0, 0, fontSize, 0, textRise], matrix));
          const advance = await this.paintType3Glyph(procedure, transform, font.glyphResources);
          width ??= advance;
        }
      } else if (!procedure?.stream && glyph.code !== 32) {
        this.unsupported("Tf/Type3Glyph");
      }
      this.advanceText(((width ?? 0) * matrix[0] * fontSize + charSpacing +
        (glyph.code === 32 ? wordSpacing : 0)) * horizontalScale);
    }
  }

  async paintType3Glyph(procedure, matrix, resources) {
    this.pdf.limit("Glyph and Form depth", this.activeForms.size + 1, this.pdf.limits.maxFormXObjectDepth);
    let tokens = this.pdf.cachedTokens(procedure.value);
    if (!tokens) {
      try {
        const bytes = await this.pdf.decodeStream(procedure.stream.bytes, procedure.value, this.pdf.limits.maxContentStreamBytes, this.work.decoding);
        tokens = this.pdf.tokenizeCached(procedure.value, bytesToBinaryString(bytes));
      } catch (error) {
        if (error instanceof PdfLimitError || this.signal.aborted) throw error;
        this.unsupported("Tf/Type3GlyphDecode");
        return null;
      }
    }
    const previousProcedure = this.glyphProcedure;
    const glyph = { width: null, uncolored: false };
    this.activeForms.add(procedure);
    this.glyphProcedure = glyph;
    try {
      await this.paintFormContent({ Matrix: matrix, Resources: resources }, tokens);
      return glyph.width;
    } finally {
      this.glyphProcedure = previousProcedure;
      this.activeForms.delete(procedure);
    }
  }

  setGlyphMetrics(operator, operands) {
    const procedure = this.glyphProcedure;
    if (!procedure || procedure.width !== null || operands.length !== (operator === "d0" ? 2 : 6) ||
        !operands.every(Number.isFinite)) {
      this.unsupported(procedure ? "Tf/Type3Metrics" : operator);
      return;
    }
    procedure.width = operands[0];
    if (operator === "d1") {
      procedure.uncolored = true;
      this.clipBox(operands.slice(2));
    }
  }

  paintGlyphRun(glyphs, unitScale, fontSize, clipMatrix) {
    const font = this.currentFont();
    let x = 0;
    let batch = "";
    let batchX = 0;
    let batchError = 0;
    const simpleCff = font?.embeddedFontLoaded && ["Type1C", "CIDFontType0C"].includes(font.embeddedFontFormat) &&
      !(this.fontMode === "embedded" && font.embeddedOutlineExperimental);
    const canBatch = "fontKerning" in this.context && this.state.charSpacing === 0 &&
      this.state.wordSpacing === 0 && this.state.textRenderingMode < 4 &&
      !(font?.hasEmbeddedFont && !font.embeddedFontLoaded) &&
      !font?.embeddedOutlineUsable && !(this.fontMode === "embedded" && font?.embeddedOutlineExperimental);
    const first = glyphs[0];
    if (canBatch && glyphs.length > 1 && first.paint.toLowerCase() !== "f" &&
        glyphs.every((glyph) => glyph.paint === first.paint && glyph.width === first.width) &&
        this.canBatchGlyph(first, unitScale)) {
      this.context.fontKerning = "none";
      this.paintText(first.paint.repeat(glyphs.length), 0, 0);
      return this.glyphAdvance(first, unitScale) * glyphs.length;
    }
    const flush = () => {
      if (batch) {
        if (batch.length > 1) this.context.fontKerning = "none";
        this.paintText(batch, batchX * unitScale, 0);
        batch = "";
        batchError = 0;
      }
    };
    for (const glyph of glyphs) {
      if (clipMatrix && !this.textClip?.failed) this.appendTextClip(font, glyph, x * unitScale, fontSize, clipMatrix);
      const latin = simpleCff && /^[A-Za-z]$/.test(glyph.paint);
      const advance = this.glyphAdvance(glyph, unitScale);
      const error = latin && canBatch && Number.isFinite(glyph.width) ?
        Math.abs(this.measureGlyph(glyph.paint) - advance * unitScale) : Infinity;
      if (latin && batchError + error > 0.002) flush();
      const eligible = canBatch && (latin && error <= 0.002 ||
        /^[0-9]$/.test(glyph.paint) && this.canBatchGlyph(glyph, unitScale));
      if (!eligible) flush();
      if (eligible) {
        if (!batch) batchX = x;
        batch += glyph.paint;
        if (latin) batchError += error;
      } else if (glyph.paint) {
        if (!this.paintEmbeddedGlyph(font, glyph, x * unitScale, fontSize)) {
          this.paintText(glyph.paint, x * unitScale, 0);
        }
      }
      x += advance + this.state.charSpacing +
        (glyph.code === 32 && glyph.byteWidth === 1 ? this.state.wordSpacing : 0);
    }
    flush();
    return x;
  }

  canBatchGlyph(glyph, unitScale) {
    if (!Number.isFinite(glyph.width) || !/^[A-Za-z0-9]$/.test(glyph.paint)) return false;
    return Math.abs(this.measureGlyph(glyph.paint) - this.glyphAdvance(glyph, unitScale) * unitScale) < 0.02;
  }

  measureGlyph(text) {
    const font = this.context.font;
    let widths = this.glyphWidths.get(font);
    if (!widths) {
      widths = new Map();
      this.glyphWidths.set(font, widths);
    }
    if (!widths.has(text)) {
      widths.set(text, this.context.measureText(text).width);
    }
    return widths.get(text);
  }

  paintEmbeddedGlyph(font, glyph, x, fontSize) {
    const outlineFont = font?.embeddedOutlineFont;
    if (!outlineFont || !this.canPaintEmbeddedGlyph(font, outlineFont) || !Number.isFinite(glyph.code)) {
      return false;
    }
    const outline = this.glyphOutline(font, glyph);
    if (!outline) {
      if (outlineFont.kind === "type1") this.unsupported("Tf/Type1CharString");
      return false;
    }
    this.unsupportedDirectMask();
    const scale = fontSize / outlineFont.unitsPerEm;
    const mode = this.state.textRenderingMode;
    const paintMode = mode >= 4 ? mode - 4 : mode;
    this.context.beginPath();
    appendGlyphPath(this.context, outline, x, scale, fontSize, outlineFont);
    if (paintMode === 0 || paintMode === 2) {
      this.context.fill();
    }
    if (paintMode === 1 || paintMode === 2) {
      const previousAlpha = this.context.globalAlpha;
      this.context.globalAlpha = this.state.strokeAlpha;
      this.context.stroke();
      this.context.globalAlpha = previousAlpha;
    }
    return true;
  }

  glyphOutline(font, glyph, clipping = false) {
    const outlineFont = font?.embeddedOutlineFont;
    if (!outlineFont) return null;
    const charge = (steps = 1) => this.pdf.limit("Render glyph outline steps", this.work.outlineSteps += steps, this.pdf.limits.maxOutlineSteps);
    if (outlineFont.kind === "type1") return type1GlyphOutline(outlineFont, glyph.glyphName, charge);
    return glyphOutlineForGlyph(outlineFont, glyph, clipping ? font.outlineGids?.get(glyph.code) : undefined, charge, clipping);
  }

  appendTextClip(font, glyph, x, fontSize, matrix) {
    const outlineFont = font?.embeddedOutlineFont;
    const outline = this.glyphOutline(font, glyph, true);
    if (!outline) {
      if (glyph.code === 32 && glyph.byteWidth === 1 && glyph.glyphName === "space") return;
      this.textClip = { failed: true };
      this.unsupported("Tr/TextClip");
      return;
    }
    if (!outline.length && !outline.commands?.length) return;
    const steps = outline.commands?.length ?? outline.reduce((n, contour) => n + contour.length, 0);
    this.pdf.limit("Render glyph outline steps", this.work.outlineSteps += steps, this.pdf.limits.maxOutlineSteps);
    const path = new Path2D();
    appendGlyphPath(path, outline, x, fontSize / outlineFont.unitsPerEm, fontSize, outlineFont);
    this.textClip ??= { path: new Path2D() };
    this.textClip.path.addPath(path, matrix);
  }

  canPaintEmbeddedGlyph(font, outlineFont) {
    if (outlineFont.kind === "type1") return font.embeddedOutlineUsable;
    if (ENABLE_EXPERIMENTAL_OUTLINES && this.fontMode === "embedded") {
      return Boolean(!font.isCidFont && font.toUnicode?.size && outlineFont.kind !== "truetype-cid");
    }
    return Boolean(font.embeddedOutlineUsable);
  }

  paintText(text, x, y) {
    this.unsupportedDirectMask();
    const mode = this.state.textRenderingMode;
    const paintMode = mode >= 4 ? mode - 4 : mode;
    if (paintMode === 0 || paintMode === 2) {
      this.context.fillText(text, x, y);
    }
    if (paintMode === 1 || paintMode === 2) {
      const previousAlpha = this.context.globalAlpha;
      this.context.globalAlpha = this.state.strokeAlpha;
      this.context.strokeText(text, x, y);
      this.context.globalAlpha = previousAlpha;
    }
  }

  textAdvance(text, measuredWidth) {
    return (measuredWidth + this.spacingAdvance(text)) * this.state.horizontalScale;
  }

  spacingAdvance(text) {
    const chars = Array.from(text);
    const spaces = chars.filter((char) => char === " ").length;
    return chars.length * this.state.charSpacing + spaces * this.state.wordSpacing;
  }

  glyphAdvance(glyph, unitScale) {
    if (Number.isFinite(glyph.width)) {
      return (glyph.width / 1000) * this.state.fontSize;
    }
    return this.measureGlyph(glyph.paint) / unitScale;
  }

  advanceText(amount) {
    this.state.textMatrix = multiplyMatrix(this.state.textMatrix, [1, 0, 0, 1, amount, 0]);
  }

  decodeText(value) {
    return this.decodeGlyphRun(value).map((glyph) => glyph.text).join("");
  }

  decodeGlyphRun(value) {
    return decodeGlyphRun(textTokenToBytes(value), this.currentFont());
  }

  currentFont() {
    const fonts = this.pdf.resolve(this.resources?.Font) || {};
    const ref = fonts[this.state.fontName];
    if (!ref) {
      return null;
    }
    return this.pdf.fonts.get(ref.ref || ref);
  }

  colorSpace(name) {
    const colorSpaces = this.pdf.resolve(this.resources?.ColorSpace) || {};
    return this.pdf.resolve(colorSpaces[name]) || name;
  }

  setColor(channel, operands) {
    const space = this.colorSpace(this.state[`${channel}ColorSpace`]);
    if ((Array.isArray(space) ? space[0] : space) === "Pattern") {
      return this.setPattern(channel, operands);
    }
    const color = colorFromColorSpace(space, operands);
    if (color !== null) {
      this.state[channel] = color;
      return;
    }
    return this.applyComplexColor(channel, space, operands);
  }

  async applyComplexColor(channel, space, operands) {
    const model = await this.vectorColor(space);
    const color = cssColor(model?.convert(...operands));
    if (!color) this.unsupported("sc/ColorSpace");
    this.state[channel] = color ?? "#000";
  }

  async vectorColor(space, depth = 0) {
    if (typeof space === "string") {
      const count = { DeviceGray: 1, DeviceRGB: 3, DeviceCMYK: 4 }[space];
      return count ? {
        ranges: Array.from({ length: count }, () => [0, 1]).flat(),
        convert: (...values) => rgbFromColorSpace(space, values),
      } : null;
    }
    if (!Array.isArray(space) || depth > 4) return null;
    if (this.vectorColors.has(space)) return this.vectorColors.get(space);
    const [name, selector, alternate, reference] = space;
    let model = calibratedImageColor(this.pdf.resolveColorSpace(space));
    if (name === "ICCBased") {
      model = await embeddedImageColor(this, space);
      if (!model) {
        this.unsupported("sc/ICCProfileFallback");
        const dictionary = this.pdf.resolve(selector);
        const fallback = this.pdf.resolve(dictionary?.Alternate) ??
          ({ 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" })[this.pdf.resolve(dictionary?.N)];
        return this.vectorColor(fallback, depth + 1);
      }
    }
    let transform = null;
    if (model) {
      transform = {
        ranges: model.ranges,
        convert: (...values) => values.length !== model.ranges.length / 2 || !values.every(Number.isFinite) ? null :
          model.convert(...values.map((value, index) =>
            Math.max(model.ranges[index * 2], Math.min(model.ranges[index * 2 + 1], value)))),
      };
    } else if (["Separation", "DeviceN"].includes(name)) {
      const channels = name === "Separation" ? [selector] : this.pdf.resolve(selector);
      if (!Array.isArray(channels) || !channels.length || channels.length > 16) return null;
      const ranges = channels.flatMap(() => [0, 1]);
      if (channels.every((channel) => channel === "None")) {
        transform = { ranges, convert: () => [0, 0, 0, 0] };
      } else {
        const target = await this.vectorColor(this.pdf.resolve(alternate), depth + 1);
        const evaluate = target && await this.colorFunction(reference, channels.length);
        if (evaluate) transform = {
          ranges,
          convert: (...values) => values.length === channels.length && values.every(Number.isFinite) ?
            target.convert(...evaluate(values.length === 1 ? values[0] : values)) : null,
        };
      }
    }
    this.vectorColors.set(space, transform);
    return transform;
  }

  colorFunction(reference, inputs) {
    return pdfColorFunction(this.pdf, reference, () => {
      this.pdf.limit("Render color function nodes", ++this.work.colorFunctions, this.pdf.limits.maxColorFunctionNodes);
      assertNotAborted(this.signal);
    }, () => this.pdf.limit("Render color function steps", ++this.work.colorSteps, this.pdf.limits.maxColorFunctionSteps),
    this.work.decoding, inputs);
  }

  async paintShading(name) {
    if (this.nonIsolatedGroupDepth && this.activeMaskKey) {
      this.unsupported("sh/NonIsolatedSoftMask");
      return;
    }
    if (this.state.softMask && this.activeMaskKey !== softMaskKey(this.state.softMask)) {
      await this.paintIsolated(() => this.paintShadingContent(name), this.state.softMask);
      return;
    }
    await this.paintShadingContent(name);
  }

  async paintShadingContent(name) {
    const reference = this.pdf.resolve(this.resources?.Shading)?.[name];
    await this.drawShading(this.pdf.resolve(reference), reference);
  }

  async drawShading(shading, reference) {
    if (shading?.ShadingType === 1) return this.drawFunctionShading(shading);
    if ([4, 5, 6, 7].includes(shading?.ShadingType)) return this.drawMeshShading(shading, reference);
    const radial = shading?.ShadingType === 3;
    const coordinates = this.pdf.resolve(shading?.Coords);
    if (!shading || ![2, 3].includes(shading.ShadingType) || !Array.isArray(coordinates) ||
        coordinates.length !== (radial ? 6 : 4) || !coordinates.every(Number.isFinite)) {
      this.unsupported("sh/ShadingType");
      return;
    }
    const color = await this.vectorColor(this.pdf.resolve(shading.ColorSpace));
    if (!color) {
      this.unsupported("sh/ColorSpace");
      return;
    }
    const extend = this.pdf.resolve(shading.Extend) ?? [false, false];
    const evaluate = await this.colorFunction(shading.Function, 1);
    if (!evaluate) {
      this.unsupported("sh/Function");
      return;
    }
    if (radial ? coordinates[2] < 0 || coordinates[5] < 0 ||
      coordinates[0] === coordinates[3] && coordinates[1] === coordinates[4] && coordinates[2] === coordinates[5] :
      coordinates[0] === coordinates[2] && coordinates[1] === coordinates[3]) {
      this.unsupported("sh/Coords");
      return;
    }
    const gradient = radial ? this.context.createRadialGradient(...coordinates) : this.context.createLinearGradient(...coordinates);
    const domain = shading.Domain || [0, 1];
    if (domain.length !== 2 || !domain.every(Number.isFinite) || domain[0] >= domain[1]) {
      this.unsupported("sh/Domain");
      return;
    }
    const [low, high] = domain;
    for (let index = 0; index <= 128; index += 1) {
      this.pdf.checkpoint();
      const fraction = index / 128;
      const components = evaluate(low + (high - low) * fraction);
      const stop = cssColor(color.convert(...components));
      if (!stop) {
        this.unsupported("sh/ColorSpace");
        return;
      }
      gradient.addColorStop(fraction, stop);
    }
    const matrix = new DOMMatrix(this.canvasMatrix()), inverse = matrix.inverse();
    if (!Number.isFinite(inverse.a)) return;
    const width = this.pageWidth * this.scale, height = this.pageHeight * this.scale;
    let polygon = [[0, 0], [width, 0], [width, height], [0, height]].map(([x, y]) =>
      inverse.transformPoint({ x, y }));
    let outer = null, inner = null;
    if (!radial) {
      const [x0, y0, x1, y1] = coordinates;
      const dx = x1 - x0, dy = y1 - y0;
      if (!extend[0]) polygon = clipPolygon(polygon, (point) => (point.x - x0) * dx + (point.y - y0) * dy);
      if (!extend[1]) polygon = clipPolygon(polygon, (point) => (x1 - point.x) * dx + (y1 - point.y) * dy);
    } else if (!extend[0] || !extend[1]) {
      const start = coordinates.slice(0, 3), end = coordinates.slice(3);
      const ascending = end[2] >= start[2];
      const small = ascending ? start : end, large = ascending ? end : start;
      if (Math.hypot(small[0] - large[0], small[1] - large[1]) > large[2] - small[2]) {
        this.unsupported("sh/RadialNonNestedExtend");
        return;
      }
      if (!extend[ascending ? 1 : 0]) outer = large;
      if (!extend[ascending ? 0 : 1] && small[2] > 0) inner = small;
    }
    if (!polygon.length) return;
    const coverage = new Path2D();
    polygon.forEach(({ x, y }, index) => index ? coverage.lineTo(x, y) : coverage.moveTo(x, y));
    coverage.closePath();
    this.context.save();
    try {
      this.context.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
      if (outer) {
        const path = new Path2D();
        path.arc(...outer, 0, 2 * Math.PI);
        this.context.clip(path);
      }
      if (inner) {
        const path = new Path2D(coverage);
        path.moveTo(inner[0] + inner[2], inner[1]);
        path.arc(...inner, 0, 2 * Math.PI);
        this.context.clip(path, "evenodd");
      }
      const box = orderedBox(numericArray(this.pdf.resolve(shading.BBox)));
      if (box) {
        const path = new Path2D();
        path.rect(box[0], box[1], box[2] - box[0], box[3] - box[1]);
        this.context.clip(path);
      }
      this.context.fillStyle = gradient;
      this.context.globalAlpha = this.state.fillAlpha;
      this.context.fill(coverage);
    } finally {
      this.context.restore();
    }
  }

  async drawMeshShading(shading, reference) {
    const pdf = this.pdf;
    const object = pdf.objectFor(reference);
    const color = await this.vectorColor(pdf.resolve(shading.ColorSpace));
    if (!object?.stream || !color) {
      this.unsupported(color ? "sh/MeshData" : "sh/ColorSpace");
      return;
    }
    const evaluate = shading.Function ? await this.colorFunction(shading.Function, 1) : null;
    if (shading.Function && !evaluate) {
      this.unsupported("sh/Function");
      return;
    }
    const device = this.context.getTransform().multiply(new DOMMatrix(this.canvasMatrix()));
    let mesh;
    try {
      const bytes = await pdf.decodeStream(object.stream.bytes, shading, pdf.limits.maxDecodedStreamBytes, this.work.decoding);
      mesh = readMesh(bytes, {
        type: shading.ShadingType,
        coordinateBits: pdf.resolve(shading.BitsPerCoordinate),
        componentBits: pdf.resolve(shading.BitsPerComponent),
        flagBits: pdf.resolve(shading.BitsPerFlag),
        decode: pdf.resolve(shading.Decode),
        columns: pdf.resolve(shading.VerticesPerRow),
        components: evaluate ? 1 : color.ranges.length / 2,
      }, (x, y) => [device.a * x + device.c * y + device.e, device.b * x + device.d * y + device.f],
      () => pdf.limit("Render mesh records", ++this.work.meshRecords, pdf.limits.maxMeshRecords));
    } catch (error) {
      if (error instanceof PdfLimitError || this.signal.aborted) throw error;
      this.unsupported("sh/MeshData");
      return;
    }
    const raster = this.shadingRaster(mesh.bounds, 524_288, 2048);
    if (!raster) return;
    const { pixels, ...layout } = raster;
    const ok = rasterizeMesh(mesh, { ...layout, width: pixels.width, height: pixels.height, data: pixels.data },
      (samples) => color.convert(...(evaluate ? evaluate(samples[0]) : samples)),
      (work) => {
        assertNotAborted(this.signal);
        pdf.limit("Render mesh pixel work", this.work.meshWork += work, pdf.limits.maxMeshPixelWork);
      });
    if (!ok) {
      this.unsupported("sh/ColorSpace");
      return;
    }
    this.paintShadingRaster(raster, shading);
  }

  async drawFunctionShading(shading) {
    const domain = this.pdf.resolve(shading.Domain) ?? [0, 1, 0, 1];
    const matrix = this.pdf.resolve(shading.Matrix) ?? [1, 0, 0, 1, 0, 0];
    if (!Array.isArray(domain) || domain.length !== 4 || !domain.every(Number.isFinite) ||
        domain[0] >= domain[1] || domain[2] >= domain[3] ||
        !Array.isArray(matrix) || matrix.length !== 6 || !matrix.every(Number.isFinite)) {
      this.unsupported("sh/Domain");
      return;
    }
    const color = await this.vectorColor(this.pdf.resolve(shading.ColorSpace));
    const evaluate = await this.colorFunction(shading.Function, 2);
    if (!color || !evaluate) {
      this.unsupported(color ? "sh/Function" : "sh/ColorSpace");
      return;
    }
    const context = this.context;
    const device = context.getTransform().multiply(new DOMMatrix(this.canvasMatrix())).multiply(new DOMMatrix(matrix));
    const inverse = device.inverse();
    if (!Number.isFinite(inverse.a)) return;
    const [x0, x1, y0, y1] = domain;
    const corners = [[x0, y0], [x1, y0], [x1, y1], [x0, y1]].map(([x, y]) => device.transformPoint({ x, y }));
    const layout = this.shadingRaster([
      Math.min(...corners.map((point) => point.x)), Math.min(...corners.map((point) => point.y)),
      Math.max(...corners.map((point) => point.x)), Math.max(...corners.map((point) => point.y)),
    ], 32_768, 512);
    if (!layout) return;
    const { pixels, left, top, sx, sy } = layout;
    for (let y = 0, offset = 0; y < pixels.height; y++) {
      assertNotAborted(this.signal);
      const sampleY = top + (y + 0.5) * sy;
      for (let x = 0; x < pixels.width; x++, offset += 4) {
        const sampleX = left + (x + 0.5) * sx;
        const u = inverse.a * sampleX + inverse.c * sampleY + inverse.e;
        const v = inverse.b * sampleX + inverse.d * sampleY + inverse.f;
        const rgb = color.convert(...evaluate([Math.max(x0, Math.min(x1, u)), Math.max(y0, Math.min(y1, v))]));
        if (!rgb) {
          this.unsupported("sh/ColorSpace");
          return;
        }
        pixels.data[offset] = rgb[0];
        pixels.data[offset + 1] = rgb[1];
        pixels.data[offset + 2] = rgb[2];
        pixels.data[offset + 3] = rgb[3] ?? 255;
      }
    }
    this.paintShadingRaster(layout, shading, corners);
  }

  shadingRaster([x0, y0, x1, y1], samples, axis) {
    const left = Math.max(0, Math.floor(x0)), top = Math.max(0, Math.floor(y0));
    const width = Math.min(this.context.canvas.width, Math.ceil(x1)) - left;
    const height = Math.min(this.context.canvas.height, Math.ceil(y1)) - top;
    if (!(width > 0) || !(height > 0)) return null;
    const step = Math.max(1, Math.sqrt(width * height / samples), width / axis, height / axis);
    const rasterWidth = Math.ceil(width / step), rasterHeight = Math.ceil(height / step);
    const area = rasterWidth * rasterHeight;
    this.pdf.limit("Shading raster pixels", area, this.pdf.limits.maxTransparencyPixels);
    this.pdf.limit("Active transparency pixels", this.transparencyBudget.pixels + area, this.pdf.limits.maxActiveTransparencyPixels);
    this.work.patternPixels += area;
    this.pdf.limit("Render shading pixels", this.work.patternPixels, this.pdf.limits.maxRenderPatternPixels);
    return { pixels: new ImageData(rasterWidth, rasterHeight), left, top, width, height, sx: width / rasterWidth, sy: height / rasterHeight };
  }

  paintShadingRaster({ pixels, left, top, width, height }, shading, corners) {
    const context = this.context;
    const raster = createCanvas(pixels.width, pixels.height);
    const layer = raster.getContext("2d");
    if (!layer) throw new Error("Could not allocate PDF shading raster context.");
    layer.putImageData(pixels, 0, 0);
    context.save();
    try {
      const box = orderedBox(numericArray(this.pdf.resolve(shading.BBox)));
      if (box) this.clipBox(box);
      context.resetTransform();
      if (corners) {
        const clip = new Path2D();
        clip.moveTo(corners[0].x, corners[0].y);
        for (const point of corners.slice(1)) clip.lineTo(point.x, point.y);
        clip.closePath();
        context.clip(clip);
      }
      context.imageSmoothingEnabled = true;
      context.globalAlpha = this.state.fillAlpha;
      context.drawImage(raster, left, top, width, height);
    } finally {
      context.restore();
      raster.width = raster.height = 0;
    }
  }

  async setPattern(channel, operands) {
    const reference = this.pdf.resolve(this.resources?.Pattern)?.[operands.at(-1)];
    const pattern = this.pdf.objectFor(reference);
    const dictionary = this.pdf.resolve(reference);
    const box = orderedBox(numericArray(this.pdf.resolve(dictionary?.BBox)));
    const xStep = positiveNumber(Math.abs(dictionary?.XStep)), yStep = positiveNumber(Math.abs(dictionary?.YStep));
    const matrix = numericArray(this.pdf.resolve(dictionary?.Matrix)) || [1, 0, 0, 1, 0, 0];
    if (dictionary?.PatternType === 2 && matrix.length === 6) {
      await this.setShadingPattern(channel, dictionary, matrix);
      return;
    }
    const uncolored = dictionary?.PaintType === 2;
    const space = this.colorSpace(this.state[`${channel}ColorSpace`]);
    const base = uncolored ? colorFromColorSpace(Array.isArray(space) ? space[1] : null, operands) : "#000";
    if (!pattern?.stream || dictionary.PatternType !== 1 || ![1, 2].includes(dictionary.PaintType) || !base || !box ||
        !xStep || !yStep || matrix.length !== 6) {
      this.unsupported("scn/Pattern");
      this.state[channel] = "transparent";
      return;
    }
    const pageMatrix = new DOMMatrix([...this.pageVector(1, 0), ...this.pageVector(0, 1), ...this.pagePoint(0, 0)]);
    const toPage = pageMatrix.multiply(new DOMMatrix(multiplyMatrix(this.patternBase, matrix)));
    const density = Math.max(1, Math.hypot(toPage.a, toPage.b), Math.hypot(toPage.c, toPage.d)) * this.pixelRatio;
    const width = Math.ceil(xStep * density), height = Math.ceil(yStep * density);
    const boxWidth = box[2] - box[0], boxHeight = box[3] - box[1];
    if (!(boxWidth > 0) || !(boxHeight > 0)) {
      this.state[channel] = "transparent";
      return;
    }
    const paintColumns = Math.max(1, Math.ceil(boxWidth / xStep));
    const paintRows = Math.max(1, Math.ceil(boxHeight / yStep));
    const overlaps = paintColumns > 1 || paintRows > 1;
    const sparse = !overlaps && (Math.max(width, height) > this.pdf.limits.maxPageDimensionPx ||
      width * height > this.pdf.limits.maxTransparencyPixels);
    const paintWidth = sparse ? boxWidth : Math.max(xStep, boxWidth);
    const paintHeight = sparse ? boxHeight : Math.max(yStep, boxHeight);
    const tileWidth = Math.ceil(paintWidth * density), tileHeight = Math.ceil(paintHeight * density);
    const pixels = tileWidth * tileHeight + (overlaps ? width * height : 0);
    if (paintColumns * paintRows > 64) {
      this.unsupported("scn/PatternOverlap");
      this.state[channel] = "transparent";
      return;
    }
    this.pdf.limit("Pattern canvas dimension", Math.max(tileWidth, tileHeight), this.pdf.limits.maxPageDimensionPx);
    this.pdf.limit("Pattern tile pixels", pixels, this.pdf.limits.maxTransparencyPixels);
    this.work.patternPixels += pixels;
    this.pdf.limit("Render pattern pixels", this.work.patternPixels, this.pdf.limits.maxRenderPatternPixels);
    this.pdf.limit("Active transparency pixels", this.transparencyBudget.pixels + pixels, this.pdf.limits.maxActiveTransparencyPixels);
    const canvas = createCanvas(tileWidth, tileHeight);
    const context = canvas.getContext("2d");
    if (!context) throw new Error("Could not allocate PDF pattern canvas context.");
    context.setTransform(tileWidth / paintWidth, 0, 0, tileHeight / paintHeight, 0, 0);
    const renderer = new ContentRenderer(this.pdf, this.page, context, {
      scale: 1, width: paintWidth, height: paintHeight, originX: box[0], originY: box[1],
      pixelRatio: 1, signal: this.signal, work: this.work, activeForms: this.activeForms, transparencyBudget: this.transparencyBudget,
    });
    renderer.unsupportedOperators = this.unsupportedOperators;
    renderer.resources = this.resources;
    renderer.state.fill = renderer.state.stroke = base;
    this.transparencyBudget.pixels += pixels;
    try {
      await renderer.paintFormXObject(pattern);
      if (sparse) {
        this.state[channel] = this.sparseTilingPattern(canvas, toPage, box, xStep, yStep) ?? "transparent";
        return;
      }
      let cell = canvas;
      if (overlaps) {
        cell = createCanvas(width, height);
        const cellContext = cell.getContext("2d");
        if (!cellContext) throw new Error("Could not allocate repeating PDF pattern cell.");
        const cellTileWidth = paintWidth * width / xStep, cellTileHeight = paintHeight * height / yStep;
        for (let row = paintRows - 1; row >= 0; row--) {
          for (let column = paintColumns - 1; column >= 0; column--) {
            cellContext.drawImage(canvas, -column * width, height - cellTileHeight + row * height, cellTileWidth, cellTileHeight);
          }
        }
      }
      const style = this.context.createPattern(cell, "repeat");
      if (!style) throw new Error("Could not create PDF canvas pattern.");
      const transform = toPage.translate(box[0], box[1] + yStep).scale(xStep / width, -yStep / height);
      style.setTransform(transform);
      this.patternMatrices.set(style, transform);
      this.state[channel] = style;
    } finally {
      this.transparencyBudget.pixels -= pixels;
    }
  }

  sparseTilingPattern(tile, toPage, box, xStep, yStep) {
    const context = this.context, view = context.getTransform();
    const device = view.multiply(toPage), inverse = device.inverse();
    if (!Number.isFinite(inverse.a)) return null;
    const corners = [[0, 0], [context.canvas.width, 0], [0, context.canvas.height], [context.canvas.width, context.canvas.height]]
      .map(([x, y]) => inverse.transformPoint({ x, y }));
    const columns = corners.map((point) => point.x), rows = corners.map((point) => point.y);
    const firstX = Math.floor((Math.min(...columns) - box[2]) / xStep) + 1;
    const lastX = Math.ceil((Math.max(...columns) - box[0]) / xStep) - 1;
    const firstY = Math.floor((Math.min(...rows) - box[3]) / yStep) + 1;
    const lastY = Math.ceil((Math.max(...rows) - box[1]) / yStep) - 1;
    if (![firstX, lastX, firstY, lastY].every(Number.isSafeInteger) ||
        (lastX - firstX + 1) * (lastY - firstY + 1) > 256) {
      this.unsupported("scn/PatternRepeatLimit");
      return null;
    }
    if (firstX > lastX || firstY > lastY) return null;
    const layer = this.transparencyLayer();
    try {
      this.work.patternPixels += layer.width * layer.height;
      this.pdf.limit("Render pattern pixels", this.work.patternPixels, this.pdf.limits.maxRenderPatternPixels);
      layer.context.setTransform(device);
      layer.context.scale(1, -1);
      for (let y = firstY; y <= lastY; y++) {
        for (let x = firstX; x <= lastX; x++) {
          this.chargeOperator();
          layer.context.drawImage(tile, box[0] + x * xStep, -box[3] - y * yStep, box[2] - box[0], box[3] - box[1]);
        }
      }
      const style = context.createPattern(layer.canvas, "no-repeat");
      if (!style) throw new Error("Could not create clipped PDF tiling pattern.");
      const transform = view.inverse();
      style.setTransform(transform);
      this.patternMatrices.set(style, transform);
      return style;
    } finally {
      layer.release();
    }
  }

  async setShadingPattern(channel, dictionary, matrix) {
    const layer = this.transparencyLayer();
    this.work.patternPixels += layer.canvas.width * layer.canvas.height;
    try {
      this.pdf.limit("Render pattern pixels", this.work.patternPixels, this.pdf.limits.maxRenderPatternPixels);
      const renderer = new ContentRenderer(this.pdf, this.page, layer.context, {
        scale: this.scale, width: this.pageWidth, height: this.pageHeight, boxWidth: this.pageBoxWidth,
        boxHeight: this.pageBoxHeight, rotation: this.rotation, originX: this.originX, originY: this.originY,
        pixelRatio: this.pixelRatio, signal: this.signal, work: this.work, activeForms: this.activeForms,
        layerX: layer.x, layerY: layer.y, opaqueBackdrop: false,
      });
      renderer.unsupportedOperators = this.unsupportedOperators;
      renderer.state.ctm = multiplyMatrix(this.patternBase, matrix);
      if (dictionary.ExtGState) this.unsupported("scn/ShadingPatternExtGState");
      await renderer.drawShading(this.pdf.resolve(dictionary.Shading), dictionary.Shading);
      const pattern = this.context.createPattern(layer.canvas, "no-repeat");
      if (!pattern) throw new Error("Could not create PDF shading pattern.");
      const transform = new DOMMatrix([1 / this.pixelRatio, 0, 0, 1 / this.pixelRatio,
        layer.x / this.pixelRatio, layer.y / this.pixelRatio]);
      pattern.setTransform(transform);
      this.patternMatrices.set(pattern, transform);
      this.state[channel] = pattern;
    } finally {
      layer.release();
    }
  }

  applyGraphicsState(name) {
    const states = this.pdf.resolve(this.resources?.ExtGState) || {};
    const graphicsState = this.pdf.resolve(states[name]);
    if (!graphicsState) {
      return;
    }
    if (typeof graphicsState.ca === "number") {
      this.state.fillAlpha = graphicsState.ca;
    }
    if (typeof graphicsState.CA === "number") {
      this.state.strokeAlpha = graphicsState.CA;
    }
    if (typeof graphicsState.AIS === "boolean") {
      this.state.alphaIsShape = graphicsState.AIS;
    }
    if (graphicsState.BM) {
      const mode = (Array.isArray(graphicsState.BM) ? graphicsState.BM : [graphicsState.BM])
        .find((candidate) => Object.hasOwn(CANVAS_BLEND_MODES, candidate));
      if (mode) {
        this.state.blendMode = mode;
        this.context.globalCompositeOperation = CANVAS_BLEND_MODES[mode];
      } else {
        this.unsupported("gs/BlendMode");
      }
    }
    if (graphicsState.SMask !== undefined) {
      if (graphicsState.SMask === "None") {
        this.state.softMask = null;
      } else {
        const mask = this.pdf.resolve(graphicsState.SMask);
        if (["Alpha", "Luminosity"].includes(mask?.S) && mask.G) {
          this.state.softMask = { dictionary: mask, ctm: this.state.ctm.slice() };
        } else {
          this.unsupported("gs/SoftMask");
        }
      }
    }
    if (typeof graphicsState.LW === "number") {
      this.state.lineWidth = graphicsState.LW;
    }
    if (typeof graphicsState.LC === "number") {
      this.state.lineCap = ["butt", "round", "square"][graphicsState.LC] || "butt";
    }
    if (typeof graphicsState.LJ === "number") {
      this.state.lineJoin = ["miter", "round", "bevel"][graphicsState.LJ] || "miter";
    }
    if (typeof graphicsState.ML === "number") {
      this.state.miterLimit = graphicsState.ML;
    }
    if (Array.isArray(graphicsState.D)) {
      this.state.lineDash = Array.isArray(graphicsState.D[0]) ? graphicsState.D[0].map(Number) : [];
      this.state.lineDashOffset = Number(graphicsState.D[1]) || 0;
    }
  }

  async paintXObject(name) {
    const xObjects = this.pdf.resolve(this.resources?.XObject) || {};
    const object = this.pdf.objectFor(xObjects[name]);
    const dictionary = object?.value;
    if (!object?.stream || !dictionary) {
      this.unsupported("Do");
      return;
    }
    if (dictionary.Subtype === "Form") {
      await this.paintFormXObject(object);
      return;
    }
    if (dictionary.Subtype === "Image") {
      if (this.knockoutGroup) this.unsupported("Do/TransparencyKnockout");
      if (this.glyphProcedure?.uncolored && !dictionary.ImageMask) {
        this.unsupported("d1/ColorImage");
        return;
      }
      if (!ENABLE_IMAGES) {
        this.unsupported("Do/ImageDisabled");
        return;
      }
      if (this.state.softMask && this.activeMaskKey !== softMaskKey(this.state.softMask)) {
        await this.paintIsolated(() => paintImageXObject(this, object), this.state.softMask, this.objectBounds([0, 0, 1, 1]));
      } else {
        await paintImageXObject(this, object);
      }
      return;
    }
    this.unsupported(`Do/${dictionary.Subtype || "unknown"}`);
  }

  async paintInlineImage(object) {
    if (this.glyphProcedure?.uncolored && !object.value.ImageMask) {
      this.unsupported("d1/ColorImage");
      return;
    }
    if (!ENABLE_IMAGES) {
      this.unsupported("BI/ImageDisabled");
      return;
    }
    const paint = () => paintImageXObject(this, object, true);
    if (this.state.softMask && this.activeMaskKey !== softMaskKey(this.state.softMask)) {
      await this.paintIsolated(paint, this.state.softMask, this.objectBounds([0, 0, 1, 1]));
    } else {
      await paint();
    }
  }

  async paintFormXObject(object) {
    if (this.activeForms.has(object)) {
      this.unsupported("Do/FormCycle");
      return;
    }
    this.pdf.limit("Form XObject depth", this.activeForms.size + 1, this.pdf.limits.maxFormXObjectDepth);
    this.activeForms.add(object);
    try {
      await this.paintForm(object);
    } finally {
      this.activeForms.delete(object);
    }
  }

  async paintForm(object) {
    const dictionary = object.value;
    let tokens = this.pdf.cachedTokens(dictionary);
    if (!tokens) {
      let stream;
      try {
        stream = await this.pdf.decodeStream(object.stream.bytes, dictionary, this.pdf.limits.maxContentStreamBytes, this.work.decoding);
      } catch (error) {
        if (this.signal.aborted || error instanceof PdfLimitError) throw error;
        this.unsupported("Do/FormFilter");
        return;
      }
      tokens = this.pdf.tokenizeCached(dictionary, bytesToBinaryString(stream));
    }
    const group = this.pdf.resolve(dictionary.Group);
    const mask = this.state.softMask && this.activeMaskKey !== softMaskKey(this.state.softMask)
      ? this.state.softMask : null;
    const box = orderedBox(numericArray(this.pdf.resolve(dictionary.BBox)));
    const transform = numericArray(this.pdf.resolve(dictionary.Matrix));
    const matrix = transform?.length === 6 ? multiplyMatrix(this.state.ctm, transform) : this.state.ctm;
    const bounds = this.objectBounds(box, matrix);
    const isolated = group?.S === "Transparency" && group.I === true;
    const childShape = this.knockoutGroup && isolated && !mask &&
      this.canKnockOutColor(this.state.fill) && this.canKnockOutColor(this.state.stroke) &&
      this.isVectorShape(tokens, this.pdf.resolve(dictionary.Resources) || this.resources);
    if (this.knockoutGroup && !childShape) this.unsupported("Do/TransparencyKnockout");
    const backdrop = group?.S === "Transparency" && !isolated && group.K !== true && !mask &&
      [undefined, "DeviceRGB"].includes(this.pdf.resolve(group.CS)) &&
      !this.activeMaskKey && this.opaqueBackdrop && ["Normal", "Compatible"].includes(this.state.blendMode);
    if (group?.S === "Transparency") {
      if (!isolated && !backdrop) this.unsupported("Do/TransparencyNonIsolated");
      if (group.K === true && !isolated) this.unsupported("Do/TransparencyKnockout");
    }
    const draw = async () => {
      const outerState = this.state;
      if (backdrop || isolated) {
        this.state = { ...outerState, fillAlpha: 1, strokeAlpha: 1, softMask: null, blendMode: "Normal" };
      }
      if (group?.S === "Transparency" && group.I !== true) this.nonIsolatedGroupDepth += 1;
      try {
        await this.paintFormContent(dictionary, tokens, isolated && group.K === true);
      } finally {
        if (group?.S === "Transparency" && group.I !== true) this.nonIsolatedGroupDepth -= 1;
        if (backdrop || isolated) this.state = outerState;
      }
    };
    if (backdrop) {
      await this.paintIsolated(draw, null, bounds, { backdrop: true, opacity: this.state.fillAlpha });
    } else if (isolated || mask) {
      await this.paintIsolated(draw, mask, bounds, {
        opacity: isolated ? this.state.fillAlpha : undefined,
        shape: childShape ? (layer) => this.renderVectorShape(layer, dictionary, tokens) : null,
      });
    } else {
      await draw();
    }
  }

  isVectorShape(tokens, resources) {
    let name;
    for (const token of tokens) {
      if (token.type === "value") {
        name = token.value;
      } else if (token.type === "operator" && token.value === "gs") {
        if (typeof name !== "string") return false;
        const state = this.pdf.resolve(this.pdf.resolve(resources?.ExtGState)?.[name]);
        const smask = this.pdf.resolve(state?.SMask), blend = this.pdf.resolve(state?.BM);
        if (!state || this.pdf.resolve(state.AIS) === true || smask && smask !== "None" ||
            blend && !["Normal", "Compatible"].includes(blend)) return false;
      } else if (token.type !== "operator" || !VECTOR_SHAPE_OPERATORS.has(token.value)) {
        return false;
      }
      if (token.type === "operator") name = undefined;
    }
    return true;
  }

  async renderVectorShape(layer, dictionary, tokens) {
    const shape = this.transparencyLayer(layer);
    try {
      const renderer = new ContentRenderer(this.pdf, this.page, shape.context, {
        scale: this.scale, width: this.pageWidth, height: this.pageHeight, boxWidth: this.pageBoxWidth,
        boxHeight: this.pageBoxHeight, rotation: this.rotation, originX: this.originX, originY: this.originY,
        pixelRatio: this.pixelRatio, signal: this.signal, transparencyBudget: this.transparencyBudget,
        work: this.work, activeForms: this.activeForms, layerX: layer.x, layerY: layer.y, opaqueBackdrop: false,
      });
      renderer.state = { ...this.state, fill: "#000", stroke: "#000", blendMode: "Normal", softMask: null };
      renderer.resources = this.resources;
      renderer.shapeOnly = true;
      await renderer.paintFormContent(dictionary, tokens);
      return shape;
    } catch (error) {
      shape.release();
      throw error;
    }
  }

  async paintFormContent(dictionary, tokens, knockout = false) {
    this.context.save();
    this.resourceStack.push(this.resources);
    const previousState = { ...this.state };
    const previousPath = [this.path, this.pendingClip, this.currentPoint, this.currentSubpathStart, this.pathBounds];
    const previousStack = this.stack;
    const previousPatternBase = this.patternBase;
    const previousTextClip = this.textClip;
    const previousKnockout = this.knockoutGroup;
    this.stack = [];
    this.textClip = null;
    this.knockoutGroup = knockout;
    this.resetPath();
    try {
      this.resources = this.pdf.resolve(dictionary.Resources) || this.resources;
      const matrix = dictionary.PatternType === 1 ? null : numericArray(this.pdf.resolve(dictionary.Matrix));
      if (matrix) this.state.ctm = multiplyMatrix(this.state.ctm, matrix);
      this.patternBase = this.state.ctm;
      const box = numericArray(this.pdf.resolve(dictionary.BBox));
      if (box?.length === 4) this.clipBox(box);
      await this.interpret(tokens);
    } finally {
      this.clearStack();
      this.stack = previousStack;
      this.patternBase = previousPatternBase;
      this.textClip = previousTextClip;
      this.knockoutGroup = previousKnockout;
      [this.path, this.pendingClip, this.currentPoint, this.currentSubpathStart, this.pathBounds] = previousPath;
      this.state = previousState;
      this.resources = this.resourceStack.pop();
      this.context.restore();
    }
  }

  clipBox([x0, y0, x1, y1]) {
    const path = new Path2D();
    path.moveTo(...this.point(x0, y0));
    path.lineTo(...this.point(x1, y0));
    path.lineTo(...this.point(x1, y1));
    path.lineTo(...this.point(x0, y1));
    path.closePath();
    this.context.clip(path);
  }

  objectBounds(box, matrix = this.state.ctm) {
    if (!box) return null;
    const [x0, y0, x1, y1] = box;
    const corners = [[x0, y0], [x0, y1], [x1, y0], [x1, y1]]
      .map(([x, y]) => this.pagePoint(...transformPoint(matrix, x, y)));
    const xs = corners.map((corner) => corner[0]), ys = corners.map((corner) => corner[1]);
    return [Math.min(...xs) - 1, Math.min(...ys) - 1, Math.max(...xs) + 1, Math.max(...ys) + 1];
  }

  transparencyLayer(region) {
    const x = region?.x ?? this.layerX, y = region?.y ?? this.layerY;
    const width = region?.width ?? this.context.canvas.width;
    const height = region?.height ?? this.context.canvas.height;
    const pixels = width * height;
    this.pdf.limit("Transparency layer pixels", pixels, this.pdf.limits.maxTransparencyPixels);
    this.pdf.limit("Active transparency pixels", this.transparencyBudget.pixels + pixels,
      this.pdf.limits.maxActiveTransparencyPixels);
    const canvas = createCanvas(width, height);
    const context = canvas.getContext("2d", { willReadFrequently: true });
    if (!context) throw new Error("Could not allocate PDF transparency canvas context.");
    context.setTransform(this.pixelRatio, 0, 0, this.pixelRatio, -x, -y);
    this.transparencyBudget.pixels += pixels;
    return { canvas, context, x, y, width, height, release: () => {
      this.transparencyBudget.pixels -= pixels;
      canvas.width = 0;
      canvas.height = 0;
    } };
  }

  async paintIsolated(draw, mask, bounds, { backdrop = false, opacity, erasePath, shape } = {}) {
    const parent = this.context;
    const oldX = this.layerX, oldY = this.layerY, opaqueBackdrop = this.opaqueBackdrop;
    const ratio = this.pixelRatio;
    const rect = bounds?.every(Number.isFinite) ? bounds : null;
    const x = rect ? Math.max(oldX, Math.floor(rect[0] * ratio)) : oldX;
    const y = rect ? Math.max(oldY, Math.floor(rect[1] * ratio)) : oldY;
    const width = Math.min(oldX + parent.canvas.width, rect ? Math.ceil(rect[2] * ratio) : Infinity) - x;
    const height = Math.min(oldY + parent.canvas.height, rect ? Math.ceil(rect[3] * ratio) : Infinity) - y;
    if (width <= 0 || height <= 0) return false;
    const layer = this.transparencyLayer({ x, y, width, height });
    const previousMaskKey = this.activeMaskKey;
    const previousKnockout = this.knockoutGroup;
    let shapeLayer;
    try {
      if (backdrop) {
        layer.context.save();
        layer.context.resetTransform();
        layer.context.drawImage(parent.canvas, x - oldX, y - oldY, width, height, 0, 0, width, height);
        layer.context.restore();
      }
      this.context = layer.context;
      this.layerX = x;
      this.layerY = y;
      this.opaqueBackdrop = backdrop;
      this.knockoutGroup = false;
      if (mask) this.activeMaskKey = softMaskKey(mask);
      await draw();
      this.context = parent;
      this.layerX = oldX;
      this.layerY = oldY;
      this.opaqueBackdrop = opaqueBackdrop;
      this.activeMaskKey = previousMaskKey;
      this.knockoutGroup = previousKnockout;
      if (mask) await this.applySoftMask(layer, mask);
      if (shape) shapeLayer = await shape(layer);
      parent.save();
      if (erasePath) {
        parent.globalAlpha = 1;
        parent.globalCompositeOperation = "destination-out";
        parent.fillStyle = "#000";
        parent.fill(erasePath.path, erasePath.rule);
      }
      parent.setTransform(1, 0, 0, 1, 0, 0);
      if (shapeLayer) {
        parent.globalAlpha = 1;
        parent.globalCompositeOperation = "destination-out";
        parent.drawImage(shapeLayer.canvas, x - oldX, y - oldY);
      }
      parent.globalCompositeOperation = erasePath || shapeLayer ? "lighter" : CANVAS_BLEND_MODES[this.state.blendMode];
      parent.globalAlpha = opacity ?? 1;
      parent.drawImage(layer.canvas, x - oldX, y - oldY);
      parent.restore();
      return true;
    } finally {
      this.context = parent;
      this.activeMaskKey = previousMaskKey;
      this.layerX = oldX;
      this.layerY = oldY;
      this.opaqueBackdrop = opaqueBackdrop;
      this.knockoutGroup = previousKnockout;
      shapeLayer?.release();
      layer.release();
    }
  }

  async applySoftMask(layer, mask) {
    const form = this.pdf.objectFor(mask.dictionary.G);
    const group = this.pdf.resolve(form?.value.Group);
    if (!form?.stream || form.value.Subtype !== "Form" || group?.S !== "Transparency") {
      this.unsupported("gs/SoftMaskGroup");
      return;
    }
    const alphaOnly = mask.dictionary.S === "Alpha";
    const transfer = await this.softMaskTransfer(mask.dictionary.TR);
    const backdrop = alphaOnly ? null : softMaskBackdrop(this.pdf, mask.dictionary.BC, group.CS);
    if (!alphaOnly && !backdrop) this.unsupported("gs/SoftMaskBackdrop");
    const image = this.transparencyLayer(layer);
    try {
      const renderer = new ContentRenderer(this.pdf, this.page, image.context, {
        scale: this.scale, width: this.pageWidth, height: this.pageHeight, boxWidth: this.pageBoxWidth,
        boxHeight: this.pageBoxHeight, rotation: this.rotation, originX: this.originX, originY: this.originY,
        pixelRatio: this.pixelRatio, fontMode: this.fontMode, signal: this.signal,
        transparencyBudget: this.transparencyBudget, work: this.work, activeForms: this.activeForms,
        layerX: layer.x, layerY: layer.y, opaqueBackdrop: false,
      });
      renderer.state = { ...this.state };
      renderer.state.ctm = mask.ctm;
      renderer.state.softMask = null;
      renderer.state.blendMode = "Normal";
      renderer.state.fillAlpha = renderer.state.strokeAlpha = 1;
      renderer.resources = this.resources;
      await renderer.paintFormXObject(form);
      for (const [operator, count] of renderer.unsupportedOperators || []) {
        this.unsupportedOperators.set(operator, (this.unsupportedOperators.get(operator) || 0) + count);
      }
      if (alphaOnly && !transfer) {
        layer.context.save();
        try {
          layer.context.resetTransform();
          layer.context.globalCompositeOperation = "destination-in";
          layer.context.globalAlpha = 1;
          layer.context.drawImage(image.canvas, 0, 0);
        } finally {
          layer.context.restore();
        }
        return;
      }
      const content = layer.context.getImageData(0, 0, layer.canvas.width, layer.canvas.height);
      const maskPixels = image.context.getImageData(0, 0, image.canvas.width, image.canvas.height).data;
      const [red, green, blue] = backdrop || [0, 0, 0];
      const backdropLuma = 0.2126 * red + 0.7152 * green + 0.0722 * blue;
      for (let offset = 0; offset < content.data.length; offset += 4) {
        if (offset % 16384 === 0) assertNotAborted(this.signal);
        const opacity = maskPixels[offset + 3];
        const alpha = opacity / 255;
        const sample = alphaOnly ? opacity : alpha *
          (0.2126 * maskPixels[offset] + 0.7152 * maskPixels[offset + 1] + 0.0722 * maskPixels[offset + 2]) +
          (1 - alpha) * backdropLuma;
        const factor = transfer ? transfer[Math.min(255, Math.max(0, Math.round(sample)))] : sample / 255;
        content.data[offset + 3] = Math.round(content.data[offset + 3] * factor);
      }
      layer.context.putImageData(content, 0, 0);
    } finally {
      image.release();
    }
  }

  async softMaskTransfer(reference) {
    const transfer = this.pdf.resolve(reference);
    if (reference == null || transfer === "Identity") return null;
    const evaluate = await this.colorFunction(reference, 1);
    if (!evaluate) {
      this.unsupported("gs/SoftMaskTransfer");
      return null;
    }
    const table = new Float32Array(256);
    for (let index = 0; index < table.length; index++) {
      const output = evaluate(index / 255);
      if (output.length !== 1 || !Number.isFinite(output[0])) {
        this.unsupported("gs/SoftMaskTransfer");
        return null;
      }
      table[index] = clamp01(output[0]);
    }
    return table;
  }

  unsupported(operator) {
    this.unsupportedOperators.set(operator, (this.unsupportedOperators.get(operator) || 0) + 1);
  }

  unsupportedDirectMask() {
    if (this.state.softMask && this.activeMaskKey !== softMaskKey(this.state.softMask)) {
      this.unsupported("gs/SoftMaskNonXObject");
    }
  }

  async paintAnnotations() {
    for (const { annotation, object } of this.pdf.annotationAppearances(this.page)) {
      assertNotAborted(this.signal);
      this.chargeOperator();
      if (!object) {
        if (annotation.Subtype === "Widget" && this.paintStaticWidget(annotation)) continue;
        if (annotation.AP || annotation.Subtype === "Widget") this.unsupported("Annot/NoAppearance");
        continue;
      }
      const rect = orderedBox(numericArray(this.pdf.resolve(annotation.Rect)));
      const box = orderedBox(numericArray(this.pdf.resolve(object.value.BBox)));
      const matrix = numericArray(this.pdf.resolve(object.value.Matrix)) || [1, 0, 0, 1, 0, 0];
      if (!rect || !box || matrix.length !== 6) {
        this.unsupported("Annot/AppearanceGeometry");
        continue;
      }
      const corners = [[box[0], box[1]], [box[0], box[3]], [box[2], box[1]], [box[2], box[3]]]
        .map(([x, y]) => transformPoint(matrix, x, y));
      const xs = corners.map((corner) => corner[0]);
      const ys = corners.map((corner) => corner[1]);
      const x = Math.min(...xs), y = Math.min(...ys);
      const width = Math.max(...xs) - x, height = Math.max(...ys) - y;
      if (!(width > 0 && height > 0)) {
        this.unsupported("Annot/AppearanceGeometry");
        continue;
      }
      this.state = this.defaultState();
      this.resetPath();
      const sx = (rect[2] - rect[0]) / width, sy = (rect[3] - rect[1]) / height;
      this.state.ctm = [sx, 0, 0, sy, rect[0] - x * sx, rect[1] - y * sy];
      await this.paintFormXObject(object);
    }
  }

  paintStaticWidget(annotation) {
    const rect = orderedBox(numericArray(this.pdf.resolve(annotation.Rect)));
    if (!rect || rect[0] === rect[2] || rect[1] === rect[3]) return false;
    const field = Object.create(null);
    const visited = new Set();
    for (let node = annotation; node && !visited.has(node) && visited.size < this.pdf.limits.maxValueDepth;
      node = this.pdf.resolve(node.Parent)) {
      visited.add(node);
      for (const key of ["FT", "Ff", "DA", "V", "Q"]) {
        if (!(key in field) && node[key] !== undefined) field[key] = this.pdf.resolve(node[key]);
      }
    }
    const flags = Number(field.Ff) || 0;
    const checkbox = field.FT === "Btn" && !(flags & ((1 << 15) | (1 << 16)));
    if (!checkbox && (field.FT !== "Tx" || flags & ((1 << 24) | (1 << 25)))) return false;
    let text = checkbox ? field.V && field.V !== "Off" ? "\u2713" : "" : widgetString(field.V);
    if (flags & (1 << 13)) text = "\u2022".repeat(text.length);
    const multiline = field.FT === "Tx" && (flags & (1 << 12)) !== 0;
    const style = widgetString(field.DA);
    const size = Number(/(?:^|\s)(\d+(?:\.\d+)?)\s+Tf\b/.exec(style)?.[1]) || 0;
    const black = "0 0 0";
    const rgb = /(?:^|\s)([\d.]+\s+[\d.]+\s+[\d.]+)\s+rg\b/.exec(style)?.[1] || black;
    const appearance = this.pdf.resolve(annotation.MK);
    const color = (values) => {
      if (!Array.isArray(values)) return null;
      const space = ({ 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" })[values.length];
      return colorFromColorSpace(space, values);
    };
    const width = rect[2] - rect[0], height = rect[3] - rect[1];
    const [a, b] = this.pageVector(1, 0), [c, d] = this.pageVector(0, -1), [x, y] = this.pagePoint(rect[0], rect[3]);
    const context = this.context;
    context.save();
    try {
      context.transform(a, b, c, d, x, y);
      const clip = new Path2D();
      clip.rect(0, 0, width, height);
      context.clip(clip);
      const background = color(this.pdf.resolve(appearance?.BG));
      if (background) {
        context.fillStyle = background;
        context.fillRect(0, 0, width, height);
      }
      const border = color(this.pdf.resolve(appearance?.BC));
      const borderWidth = Number(this.pdf.resolve(annotation.BS)?.W ?? this.pdf.resolve(annotation.Border)?.[2] ?? (border ? 1 : 0));
      if (border && borderWidth > 0) {
        context.strokeStyle = border;
        context.lineWidth = borderWidth;
        context.strokeRect(borderWidth / 2, borderWidth / 2, width - borderWidth, height - borderWidth);
      }
      if (!text) return true;
      const inset = Math.min(Math.max(2, borderWidth + 1), width / 4);
      const fontSize = Math.min(size || (multiline ? 12 : height * 0.66), height);
      context.font = `${fontSize}px sans-serif`;
      context.textBaseline = multiline ? "top" : "middle";
      context.textAlign = checkbox || field.Q === 1 ? "center" : field.Q === 2 ? "right" : "left";
      context.fillStyle = colorFromColorSpace("DeviceRGB", rgb.split(/\s+/).map(Number));
      const at = context.textAlign === "center" ? width / 2 : context.textAlign === "right" ? width - inset : inset;
      const lines = multiline ? text.split(/\r\n?|\n/) : [text.replace(/\s+/g, " ")];
      const step = fontSize * 1.15;
      const count = multiline ? Math.min(lines.length, Math.ceil(height / step)) : 1;
      for (let index = 0; index < count; index++) {
        context.fillText(lines[index], at, multiline ? inset + index * step : height / 2, width - inset * 2);
      }
      return true;
    } finally {
      context.restore();
    }
  }

  pathMove(operands) {
    const [x, y] = this.point(operands[0], operands[1]);
    this.path.moveTo(x, y);
    this.includePathPoint(x, y);
    this.currentPoint = this.currentSubpathStart = [x, y];
  }

  pathLine(operands) {
    const [x, y] = this.point(operands[0], operands[1]);
    this.path.lineTo(x, y);
    this.includePathPoint(x, y);
    this.currentPoint = [x, y];
  }

  pathCurve(operands) {
    const [x1, y1] = this.point(operands[0], operands[1]);
    const [x2, y2] = this.point(operands[2], operands[3]);
    const [x3, y3] = this.point(operands[4], operands[5]);
    this.path.bezierCurveTo(x1, y1, x2, y2, x3, y3);
    this.includePathPoint(x1, y1);
    this.includePathPoint(x2, y2);
    this.includePathPoint(x3, y3);
    this.currentPoint = [x3, y3];
  }

  pathCurveFromCurrent(operands) {
    const [x1, y1] = this.currentPoint || this.point(0, 0);
    const [x2, y2] = this.point(operands[0], operands[1]);
    const [x3, y3] = this.point(operands[2], operands[3]);
    this.path.bezierCurveTo(x1, y1, x2, y2, x3, y3);
    this.includePathPoint(x1, y1);
    this.includePathPoint(x2, y2);
    this.includePathPoint(x3, y3);
    this.currentPoint = [x3, y3];
  }

  pathCurveToFinalPoint(operands) {
    const [x1, y1] = this.point(operands[0], operands[1]);
    const [x2, y2] = this.point(operands[2], operands[3]);
    this.path.bezierCurveTo(x1, y1, x2, y2, x2, y2);
    this.includePathPoint(x1, y1);
    this.includePathPoint(x2, y2);
    this.currentPoint = [x2, y2];
  }

  pathRect(operands) {
    const x = Number(operands[0]) || 0;
    const y = Number(operands[1]) || 0;
    const width = Number(operands[2]) || 0;
    const height = Number(operands[3]) || 0;
    const [x1, y1] = this.point(x, y);
    const [x2, y2] = this.point(x + width, y);
    const [x3, y3] = this.point(x + width, y + height);
    const [x4, y4] = this.point(x, y + height);
    this.path.moveTo(x1, y1);
    this.path.lineTo(x2, y2);
    this.path.lineTo(x3, y3);
    this.path.lineTo(x4, y4);
    this.path.closePath();
    this.includePathPoint(x1, y1);
    this.includePathPoint(x2, y2);
    this.includePathPoint(x3, y3);
    this.includePathPoint(x4, y4);
    this.currentPoint = this.currentSubpathStart = [x1, y1];
  }

  point(x, y) {
    const point = transformPoint(this.state.ctm, Number(x) || 0, Number(y) || 0);
    return this.pagePoint(point[0], point[1]);
  }

  pagePoint(x, y) {
    const relativeX = x - this.originX;
    const relativeY = y - this.originY;
    if (this.rotation === 90) {
      return [relativeY * this.scale, relativeX * this.scale];
    }
    if (this.rotation === 180) {
      return [(this.pageBoxWidth - relativeX) * this.scale, relativeY * this.scale];
    }
    if (this.rotation === 270) {
      return [(this.pageBoxHeight - relativeY) * this.scale, (this.pageBoxWidth - relativeX) * this.scale];
    }
    return [relativeX * this.scale, (this.pageBoxHeight - relativeY) * this.scale];
  }

  pageVector(x, y) {
    if (this.rotation === 90) {
      return [y * this.scale, x * this.scale];
    }
    if (this.rotation === 180) {
      return [-x * this.scale, y * this.scale];
    }
    if (this.rotation === 270) {
      return [-y * this.scale, -x * this.scale];
    }
    return [x * this.scale, -y * this.scale];
  }

  resetPath() {
    this.path = new Path2D();
    this.pendingClip = this.currentPoint = this.currentSubpathStart = null;
    this.pathBounds = null;
  }

  includePathPoint(x, y) {
    const bounds = this.pathBounds;
    if (!bounds) this.pathBounds = [x, y, x, y];
    else {
      bounds[0] = Math.min(bounds[0], x);
      bounds[1] = Math.min(bounds[1], y);
      bounds[2] = Math.max(bounds[2], x);
      bounds[3] = Math.max(bounds[3], y);
    }
  }

  endPath() {
    if (this.pendingClip) this.context.clip(this.path, this.pendingClip);
    this.resetPath();
  }

  clearStack() {
    while (this.stack.length) {
      this.context.restore();
      this.stack.pop();
    }
  }

  canvasMatrix() {
    const [a, b, c, d, x, y] = this.state.ctm;
    return [...this.pageVector(a, b), ...this.pageVector(c, d), ...this.pagePoint(x, y)];
  }

  canKnockOutColor(style) {
    return typeof style === "string" && style !== "transparent" && !this.state.alphaIsShape &&
      ["Normal", "Compatible"].includes(this.state.blendMode);
  }

  knockOutPath(style, colorProperty, paint) {
    if (style === "transparent") return;
    if (!this.canKnockOutColor(style) || this.state.softMask) {
      this.unsupported("Do/TransparencyKnockout");
      return;
    }
    this.chargeOperator();
    const context = this.context;
    context.save();
    try {
      context.globalCompositeOperation = "destination-out";
      context.globalAlpha = 1;
      context[colorProperty] = "#000";
      paint();
    } finally {
      context.restore();
    }
    // At partially covered edges, the surviving backdrop is already attenuated
    // by the object's shape. Add the source contribution without attenuating it twice.
    context.globalCompositeOperation = "lighter";
  }

  stroke(knockout = true) {
    this.unsupportedDirectMask();
    this.context.save();
    this.context.strokeStyle = this.state.stroke;
    this.context.globalAlpha = this.shapeOnly ? 1 : this.state.strokeAlpha;
    const coefficients = this.canvasMatrix();
    const [a, b, c, d] = coefficients;
    const squared = a * a + b * b;
    const uniform = squared > 0 && Number.isFinite(squared) &&
      Math.abs(squared - c * c - d * d) <= squared * 1e-12 && Math.abs(a * c + b * d) <= squared * 1e-12;
    const matrix = !uniform && this.state.lineWidth > 0 ? new DOMMatrix(coefficients) : null;
    const inverse = matrix?.inverse();
    const transformed = Number.isFinite(inverse?.a);
    const path = transformed ? new Path2D() : this.path;
    if (transformed) {
      path.addPath(this.path, inverse);
      this.context.transform(matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f);
    }
    this.context.lineWidth = this.state.lineWidth > 0 && (uniform || transformed) ?
      this.state.lineWidth * (uniform ? Math.sqrt(squared) : 1) : 1 / this.pixelRatio;
    this.context.miterLimit = this.state.miterLimit;
    this.context.lineCap = this.state.lineCap;
    this.context.lineJoin = this.state.lineJoin;
    const dashScale = transformed ? 1 : Math.hypot(a, b);
    this.context.setLineDash(this.state.lineDash.map((value) => value * dashScale));
    this.context.lineDashOffset = this.state.lineDashOffset * dashScale;
    const pattern = this.state.stroke;
    const patternMatrix = transformed ? this.patternMatrices.get(pattern) : null;
    if (patternMatrix) pattern.setTransform(inverse.multiply(patternMatrix));
    try {
      if (knockout && this.knockoutGroup) this.knockOutPath(pattern, "strokeStyle", () => this.context.stroke(path));
      this.context.stroke(path);
    } finally {
      if (patternMatrix) pattern.setTransform(patternMatrix);
    }
    this.context.restore();
    this.endPath();
  }

  fill(rule = "nonzero", clearPath = true) {
    this.unsupportedDirectMask();
    this.context.save();
    this.context.fillStyle = this.state.fill;
    this.context.globalAlpha = this.shapeOnly ? 1 : this.state.fillAlpha;
    if (clearPath && this.knockoutGroup) this.knockOutPath(this.state.fill, "fillStyle", () => this.context.fill(this.path, rule));
    this.context.fill(this.path, rule);
    this.context.restore();
    if (clearPath) {
      this.endPath();
    }
  }
}

async function paintImageXObject(renderer, object, inline = false) {
  const filters = normalizeFilters(renderer.pdf.resolve(object.value.Filter));
  const nativeFormat = nativeImageFormat(filters);
  if (nativeFormat && imageMaskSpec(renderer.pdf, object.value)?.type === "key") {
    renderer.unsupported("Do/NativeImageColorKey");
  }
  try {
    const withinBudget = validateImageBudget(renderer, object.value);
    const resize = !withinBudget && nativeFormat === "jpeg" ? oversizedJpegTarget(renderer, object.value) : null;
    if (!withinBudget && !resize) {
      renderer.unsupported("Do/ImageLimit");
      return;
    }
    if (object.value.ImageMask) {
      await paintStencilImage(renderer, object);
      return;
    }
    const colorSpace = renderer.pdf.resolve(object.value.ColorSpace);
    const scopedColor = typeof colorSpace === "string" && !["DeviceGray", "DeviceRGB", "DeviceCMYK"].includes(colorSpace);
    if (inline || scopedColor || resize) {
      const result = await imageBitmapForXObject(renderer, object, filters, resize);
      if (result) {
        try {
          drawUnitImage(renderer, result.bitmap, { smoothing: result.smoothing });
        } finally {
          result.bitmap.close();
        }
        return;
      }
    } else if (await paintCachedImage(renderer, object, filters)) {
      return;
    }
    renderer.unsupported(`Do/Image/${filters.join("+") || "raw"}`);
  } catch (error) {
    if (renderer.signal.aborted || error instanceof PdfLimitError) throw error;
    renderer.unsupported("Do/ImageDecode");
  }
}

function oversizedJpegTarget(renderer, dictionary) {
  const pdf = renderer.pdf, width = pdf.resolve(dictionary.Width), height = pdf.resolve(dictionary.Height);
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0 ||
      width > 65535 || height > 65535 || width * height > pdf.limits.maxImagePixels ||
      imageMaskSpec(pdf, dictionary)) return null;
  const [a, b, c, d] = renderer.state.ctm;
  const resizeWidth = Math.max(1, Math.min(width, Math.ceil(Math.hypot(...renderer.pageVector(a, b)) * renderer.pixelRatio)));
  const resizeHeight = Math.max(1, Math.min(height, Math.ceil(Math.hypot(...renderer.pageVector(c, d)) * renderer.pixelRatio)));
  if (![resizeWidth, resizeHeight].every((side) => Number.isInteger(side) && side <= pdf.limits.maxImageDimension)) return null;
  return { resizeWidth, resizeHeight, resizeQuality: "high" };
}

async function paintCachedImage(renderer, object, filters) {
  const pdf = renderer.pdf;
  const key = object.value;
  let entry = pdf.imageCache.get(key);
  if (entry) {
    pdf.imageCache.delete(key);
    pdf.imageCache.set(key, entry);
  } else {
    const pixels = Number(pdf.resolve(key.Width)) * Number(pdf.resolve(key.Height));
    entry = { key, pixels, users: 0, evicted: pixels > pdf.limits.maxCachedImagePixels, bitmap: null,
      promise: imageBitmapForXObject(renderer, object, filters) };
    if (!entry.evicted) {
      while (pdf.cachedImagePixels + pixels > pdf.limits.maxCachedImagePixels) {
        evictImage(pdf, pdf.imageCache.values().next().value);
      }
      pdf.imageCache.set(key, entry);
      pdf.cachedImagePixels += pixels;
    }
  }
  entry.users += 1;
  try {
    const result = await entry.promise;
    entry.bitmap = result?.bitmap || null;
    if (!result) {
      evictImage(pdf, entry);
      return false;
    }
    drawUnitImage(renderer, result.bitmap, { smoothing: result.smoothing });
    return true;
  } catch (error) {
    evictImage(pdf, entry);
    throw error;
  } finally {
    entry.users -= 1;
    if (entry.evicted && entry.users === 0) entry.bitmap?.close();
  }
}

function evictImage(pdf, entry) {
  if (entry.evicted) return;
  entry.evicted = true;
  if (pdf.imageCache.get(entry.key) === entry) {
    pdf.imageCache.delete(entry.key);
    pdf.cachedImagePixels -= entry.pixels;
  }
  if (entry.users === 0) entry.bitmap?.close();
}

async function imageBitmapForXObject(renderer, object, filters, resize) {
  const smoothing = imageSmoothingFor(renderer, object.value);
  const native = nativeImageFormat(filters);
  if (native) {
    const colorSpace = renderer.pdf.resolveImageColorSpace(object.value.ColorSpace, renderer.resources);
    const pdf = renderer.pdf;
    const model = Array.isArray(colorSpace) && colorSpace[0] === "ICCBased" ? await embeddedImageColor(renderer, colorSpace) : null;
    if (Array.isArray(colorSpace) && colorSpace[0] === "ICCBased" && !model) renderer.unsupported("Do/NativeImageICCProfile");
    const components = model ? model.ranges.length / 2 : colorSpace === "DeviceGray" ? 1 : colorSpace === "DeviceRGB" ? 3 : 0;
    const requestedDecode = pdf.resolve(object.value.Decode);
    const decode = components && Array.isArray(requestedDecode) && requestedDecode.length === components * 2 &&
      requestedDecode.every(Number.isFinite) ? requestedDecode : null;
    if (requestedDecode !== undefined && !decode) renderer.unsupported("Do/NativeImageDecode");
    const mask = imageMaskSpec(pdf, object.value);
    const bitmap = await decodeNativeImage(renderer, object, filters, native, Boolean(model), resize);
    if (!bitmap) return null;
    if ((!mask || mask.type === "key") && !decode && !model) return { bitmap, smoothing };
    let keepBitmap = false;
    try {
      const width = bitmap.width, height = bitmap.height;
      const alpha = await imageAlphaForXObject(renderer, mask, width, height);
      if (alpha === null) return null;
      if (!alpha && !decode && !model) {
        keepBitmap = true;
        return { bitmap, smoothing };
      }
      const matte = imageMatte(renderer, object.value, components);
      const canvas = createCanvas(width, height);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      const pixels = context.getImageData(0, 0, width, height);
      for (let pixel = 0, offset = 0; offset < pixels.data.length; pixel++, offset += 4) {
        const opacity = alpha?.[pixel] ?? pixels.data[offset + 3];
        if (decode || model || matte) {
          const sample = (index) => unmatte(
            decodeImageComponent(pixels.data[offset + index], decode?.[index * 2], decode?.[index * 2 + 1]) / 255,
            matte?.[index], opacity
          );
          const rgb = components === 1 ?
            model?.convert(sample(0)) ?? Array(3).fill(Math.round(255 * sample(0))) :
            model?.convert(sample(0), sample(1), sample(2)) ?? [sample(0) * 255, sample(1) * 255, sample(2) * 255];
          pixels.data[offset] = rgb[0];
          pixels.data[offset + 1] = rgb[1];
          pixels.data[offset + 2] = rgb[2];
        }
        pixels.data[offset + 3] = opacity;
      }
      canvas.width = canvas.height = 0;
      return { bitmap: await createImageBitmap(pixels), smoothing };
    } finally {
      if (!keepBitmap) bitmap.close();
    }
  }
  if (filters.every(isDataImageFilter)) {
    const imageData = await imageDataForXObject(renderer, object);
    if (imageData) {
      return {
        bitmap: await createImageBitmap(imageData),
        smoothing,
      };
    }
  }
  return null;
}

function imageSmoothingFor(renderer, dictionary) {
  const pdf = renderer.pdf, interpolate = pdf.resolve(dictionary.Interpolate);
  if (typeof interpolate === "boolean") return interpolate;
  const space = pdf.resolveImageColorSpace(dictionary.ColorSpace, renderer.resources);
  // Auto-filter minified continuous-tone images, not stencils or palettes.
  return space === "DeviceRGB" && pdf.resolve(dictionary.BitsPerComponent) === 8 &&
    dictionary.Mask == null ? undefined : false;
}

function nativeImageFormat(filters) {
  const last = filters.at(-1);
  if (last === "DCTDecode" || last === "DCT") return "jpeg";
  if (last === "JPXDecode") return "jp2";
  return null;
}

async function decodeNativeImage(renderer, object, filters, format, rawColor = false, resize) {
  const pdf = renderer.pdf;
  const bytes = await pdf.decodeFilters(object.stream.bytes, filters.slice(0, -1), pdf.limits.maxDecodedStreamBytes, renderer.work.decoding);
  const parameters = pdf.resolve(object.value.DecodeParms);
  const colorTransform = pdf.resolve(pdf.resolve(Array.isArray(parameters) ? parameters.at(-1) : parameters)?.ColorTransform);
  const jpeg = format === "jpeg" ? jpegFrame(bytes, colorTransform !== undefined) : null;
  const dimensions = jpeg?.dimensions ?? (format === "jp2" ? jp2Dimensions(bytes) : null);
  const width = pdf.resolve(object.value.Width), height = pdf.resolve(object.value.Height);
  if (!dimensions || dimensions[0] !== width || dimensions[1] !== height) {
    renderer.unsupported(format === "jpeg" ? "Do/JpegDimensions" : "Do/JpxDimensions");
    return null;
  }
  let parts = [bytes];
  if (jpeg && colorTransform !== undefined && jpeg.components !== 1) {
    if (jpeg.components === 3 && [0, 1].includes(colorTransform)) {
      // An Adobe APP14 marker takes precedence over DecodeParms. Remove any
      // conflicting JFIF hint when passing RGB-coded components to native decoders.
      const transform = jpeg.adobe ?? colorTransform;
      if (transform === 0 || !jpeg.adobe && !jpeg.jfif.length) {
        parts = [bytes.subarray(0, 2)];
        if (jpeg.adobe === undefined) parts.push(Uint8Array.of(255, 238, 0, 14, 65, 100, 111, 98, 101, 0, 100, 0, 0, 0, 0, transform));
        let start = 2;
        if (transform === 0) {
          for (const [first, end] of jpeg.jfif) {
            parts.push(bytes.subarray(start, first));
            start = end;
          }
        }
        parts.push(bytes.subarray(start));
      }
    } else {
      renderer.unsupported("Do/JpegColorTransform");
    }
  }
  try {
    const bitmap = await createImageBitmap(new Blob(parts, { type: `image/${format}` }), {
      colorSpaceConversion: rawColor ? "none" : "default", imageOrientation: "none", ...resize,
    });
    if (bitmap.width === (resize?.resizeWidth ?? width) && bitmap.height === (resize?.resizeHeight ?? height)) return bitmap;
    bitmap.close();
    return null;
  } catch (error) {
    if (format !== "jp2" || renderer.signal.aborted) throw error;
    renderer.unsupported("Do/JpxNativeDecoder");
    return null;
  }
}

function jpegFrame(bytes, colorHints) {
  if (bytes[0] !== 255 || bytes[1] !== 216) throw new Error("Missing JPEG start marker");
  const info = { dimensions: null, components: 0, adobe: undefined, jfif: [] };
  for (let offset = 2; offset + 4 < bytes.length;) {
    const start = offset;
    if (bytes[offset++] !== 255) break;
    while (bytes[offset] === 255) offset++;
    const marker = bytes[offset++];
    const length = (bytes[offset] << 8) | bytes[offset + 1];
    if (length < 2 || offset + length > bytes.length) break;
    if (marker >= 192 && marker <= 207 && ![196, 200, 204].includes(marker)) {
      if (length < 8) break;
      const height = (bytes[offset + 3] << 8) | bytes[offset + 4];
      const width = (bytes[offset + 5] << 8) | bytes[offset + 6];
      info.dimensions = [width, height];
      info.components = bytes[offset + 7];
      if (!colorHints) return info;
    } else if (colorHints && marker === 224 && length >= 7 && readTag(bytes, offset + 2) === "JFIF" && !bytes[offset + 6]) {
      if (info.jfif.length >= 16) throw new Error("Too many JPEG JFIF headers");
      info.jfif.push([start, offset + length]);
    } else if (colorHints && marker === 238 && length >= 14 && readTag(bytes, offset + 2) === "Adob" && bytes[offset + 6] === 101) {
      info.adobe = bytes[offset + 13];
    }
    if (marker === 218 || marker === 217) break;
    offset += length;
  }
  if (!info.dimensions) throw new Error("Missing JPEG frame dimensions");
  return info;
}

function jp2Dimensions(bytes) {
  const codestream = (start, end) => {
    if (start + 40 > end || readUint32(bytes, start) !== 0xff4fff51) return null;
    return [readUint32(bytes, start + 8) - readUint32(bytes, start + 16),
      readUint32(bytes, start + 12) - readUint32(bytes, start + 20)];
  };
  if (readUint16(bytes, 0) === 0xff4f) return codestream(0, bytes.length);
  let boxDimensions = null;
  for (let offset = 0; offset + 8 <= bytes.length;) {
    const size = readUint32(bytes, offset) || bytes.length - offset;
    if (size < 8 || size > bytes.length - offset) return null;
    const type = readTag(bytes, offset + 4);
    if (type === "jp2h" && size >= 30 && readTag(bytes, offset + 12) === "ihdr") {
      boxDimensions = [readUint32(bytes, offset + 20), readUint32(bytes, offset + 16)];
    }
    if (type === "jp2c") {
      const dimensions = codestream(offset + 8, offset + size);
      if (dimensions && boxDimensions?.every((dimension, index) => dimension === dimensions[index])) return dimensions;
      return null;
    }
    offset += size;
  }
  return null;
}

async function embeddedImageColor(renderer, space) {
  const pdf = renderer.pdf, profile = pdf.objectFor(space[1]);
  if (!profile?.stream) return null;
  try {
    const bytes = await pdf.decodeStream(profile.stream.bytes, profile.value, pdf.limits.maxDecodedStreamBytes, renderer.work.decoding);
    return iccImageColor(bytes, pdf.resolve(profile.value.N));
  } catch (error) {
    if (error instanceof PdfLimitError || renderer.signal.aborted) throw error;
    return null;
  }
}

function imageMatte(renderer, dictionary, components) {
  const matte = renderer.pdf.resolve(renderer.pdf.resolve(dictionary.SMask)?.Matte);
  if (matte === undefined) return null;
  if (components && Array.isArray(matte) && matte.length === components && matte.every(Number.isFinite)) return matte;
  renderer.unsupported("Do/ImageMatteColorSpace");
  return null;
}

function unmatte(sample, background, opacity) {
  return background === undefined ? sample : opacity ? clamp01(background + (sample - background) * 255 / opacity) : 0;
}

async function paintStencilImage(renderer, object) {
  const dictionary = object.value;
  const width = renderer.pdf.resolve(dictionary.Width), height = renderer.pdf.resolve(dictionary.Height);
  const bits = renderer.pdf.resolve(dictionary.BitsPerComponent) ?? 1;
  const stride = Math.ceil(width / 8);
  if (bits !== 1) {
    renderer.unsupported("Do/StencilBits");
    return;
  }
  const bytes = await renderer.pdf.decodeImageStream(object, width, height, renderer.work.decoding);
  if (bytes.length < stride * height) throw new Error("Truncated PDF image stencil");
  if (typeof renderer.state.fill !== "string") {
    renderer.unsupported("Do/StencilPattern");
    return;
  }
  const canvas = createCanvas(width, height);
  const context = canvas.getContext("2d");
  const mask = new ImageData(width, height);
  const paintBit = renderer.pdf.resolve(dictionary.Decode)?.[0] === 1 ? 1 : 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const bit = (bytes[y * stride + (x >> 3)] >> (7 - (x & 7))) & 1;
      mask.data[(y * width + x) * 4 + 3] = bit === paintBit ? 255 : 0;
    }
  }
  context.putImageData(mask, 0, 0);
  context.globalCompositeOperation = "source-in";
  context.fillStyle = renderer.state.fill;
  context.fillRect(0, 0, width, height);
  drawUnitImage(renderer, canvas, { smoothing: renderer.pdf.resolve(dictionary.Interpolate) === true });
  canvas.width = canvas.height = 0;
}

function drawUnitImage(renderer, image, options = {}) {
  const [a, b, c, d, e, f] = renderer.state.ctm;
  const [canvasX, canvasY] = renderer.pagePoint(e, f);
  const [xA, xB] = renderer.pageVector(a, b);
  const [yA, yB] = renderer.pageVector(c, d);
  renderer.context.save();
  const minified = options.smoothing === undefined &&
    Math.hypot(xA, xB) * renderer.pixelRatio <= image.width * 0.75 &&
    Math.hypot(yA, yB) * renderer.pixelRatio <= image.height * 0.75;
  renderer.context.imageSmoothingEnabled = options.smoothing === true || minified;
  renderer.context.globalAlpha = renderer.state.fillAlpha;
  renderer.context.transform(xA, xB, yA, yB, canvasX, canvasY);
  renderer.context.transform(1, 0, 0, -1, 0, 1);
  renderer.context.drawImage(image, 0, 0, 1, 1);
  renderer.context.restore();
}

function validateImageBudget(renderer, dictionary) {
  const width = Number(renderer.pdf.resolve(dictionary.Width));
  const height = Number(renderer.pdf.resolve(dictionary.Height));
  if (!Number.isInteger(width) || !Number.isInteger(height) || width <= 0 || height <= 0) {
    return false;
  }
  if (width > renderer.pdf.limits.maxImageDimension || height > renderer.pdf.limits.maxImageDimension) {
    return false;
  }
  if (width * height > renderer.pdf.limits.maxImagePixels) {
    return false;
  }
  return true;
}

async function imageDataForXObject(renderer, object) {
  const dictionary = object.value;
  const width = Number(renderer.pdf.resolve(dictionary.Width));
  const height = Number(renderer.pdf.resolve(dictionary.Height));
  const bits = Number(renderer.pdf.resolve(dictionary.BitsPerComponent));
  if (!validateImageBudget(renderer, dictionary) || !Number.isFinite(bits)) {
    return null;
  }
  let colorSpace = renderer.pdf.resolveImageColorSpace(dictionary.ColorSpace, renderer.resources);
  const tintImage = Array.isArray(colorSpace) && ["Separation", "DeviceN"].includes(colorSpace[0]);
  let colorModel = calibratedImageColor(renderer.pdf.resolveColorSpace(colorSpace));
  if (tintImage) {
    colorModel = await renderer.vectorColor(colorSpace);
    if (!colorModel) {
      renderer.unsupported("Do/ImageTintSpace");
      return null;
    }
  }
  if (Array.isArray(colorSpace) && colorSpace[0] === "ICCBased") {
    const profile = renderer.pdf.objectFor(colorSpace[1]);
    const components = renderer.pdf.resolve(profile?.value?.N);
    colorModel = await embeddedImageColor(renderer, colorSpace);
    if (!colorModel) {
      renderer.unsupported("Do/ICCProfileFallback");
      colorSpace = renderer.pdf.resolve(profile?.value?.Alternate) ??
        ({ 1: "DeviceGray", 3: "DeviceRGB", 4: "DeviceCMYK" })[components];
      colorModel = calibratedImageColor(renderer.pdf.resolveColorSpace(colorSpace));
    }
  }
  const palette = await indexedColorPalette(renderer.pdf, colorSpace);
  const mask = imageMaskSpec(renderer.pdf, dictionary);
  if (palette) {
    if (![1, 2, 4, 8].includes(bits)) return null;
    const bytes = await renderer.pdf.decodeImageStream(object, width, height, renderer.work.decoding);
    if (bytes.length < Math.ceil(width * bits / 8) * height) return null;
    const samples = unpackIndexedSamples(bytes, bits, width, height);
    const pixels = applyIndexedDecode(samples, renderer.pdf.resolve(dictionary.Decode), bits);
    const alpha = await imageAlphaForXObject(renderer, mask, width, height);
    if (alpha === null) return null;
    const key = imageColorKey(renderer, mask, 1, bits);
    imageMatte(renderer, dictionary, 0);
    const imageData = new ImageData(width, height);
    for (let pixelIndex = 0; pixelIndex < width * height; pixelIndex += 1) {
      const color = palette.colors[pixels[pixelIndex]] || palette.colors[0] || [0, 0, 0];
      const targetIndex = pixelIndex * 4;
      imageData.data[targetIndex] = color[0];
      imageData.data[targetIndex + 1] = color[1];
      imageData.data[targetIndex + 2] = color[2];
      imageData.data[targetIndex + 3] = key && samples[pixelIndex] >= key[0] && samples[pixelIndex] <= key[1] ?
        0 : alpha?.[pixelIndex] ?? 255;
    }
    return imageData;
  }
  if (bits !== 8 && (![1, 2, 4].includes(bits) || colorSpace !== "DeviceGray" && colorModel?.ranges.length !== 2)) {
    return null;
  }
  let pixels = await renderer.pdf.decodeImageStream(object, width, height, renderer.work.decoding);
  if (bits < 8 && colorSpace === "DeviceGray" && !colorModel) {
    const stride = Math.ceil(width * bits / 8);
    if (pixels.length < stride * height) return null;
    const alpha = await imageAlphaForXObject(renderer, mask, width, height);
    if (alpha === null) return null;
    return packedGrayImage(pixels, width, height, bits, stride, renderer.pdf.resolve(dictionary.Decode), alpha,
      imageMatte(renderer, dictionary, 1), imageColorKey(renderer, mask, 1, bits));
  }
  if (bits !== 8) {
    if (pixels.length < Math.ceil(width * bits / 8) * height) return null;
    const maxSample = (1 << bits) - 1;
    pixels = Uint8Array.from(unpackIndexedSamples(pixels, bits, width, height), (sample) => Math.round(sample * 255 / maxSample));
  }
  const components = colorModel ? colorModel.ranges.length / 2 : imageComponents(colorSpace, pixels.length, width, height);
  if (colorModel ? components < 1 || components > 16 : ![1, 3, 4].includes(components)) {
    return null;
  }
  const expectedLength = width * height * components;
  if (pixels.length < expectedLength) {
    return null;
  }
  const alpha = await imageAlphaForXObject(renderer, mask, width, height);
  if (alpha === null) return null;
  const key = imageColorKey(renderer, mask, components, bits)?.map((value) => Math.round(value * 255 / (2 ** bits - 1)));
  const decode = renderer.pdf.resolve(dictionary.Decode);
  const matte = imageMatte(renderer, dictionary, colorModel ? 0 : components);
  if (!colorModel && !decode && !matte && !key && (components === 1 || components === 3)) {
    return deviceImageData(pixels, width, height, components, alpha);
  }
  const imageData = new ImageData(width, height);
  const values = colorModel ? Array(components) : null;
  for (let pixelIndex = 0; pixelIndex < width * height; pixelIndex += 1) {
    if (tintImage && pixelIndex && pixelIndex % 8192 === 0) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      assertNotAborted(renderer.signal);
    }
    const sourceIndex = pixelIndex * components;
    const targetIndex = pixelIndex * 4;
    let opacity = key && matchesColorKey(pixels, sourceIndex, key) ? 0 : alpha?.[pixelIndex] ?? 255;
    const sample = (index) => {
      const value = decodeImageComponent(pixels[sourceIndex + index], decode?.[index * 2], decode?.[index * 2 + 1]);
      return matte ? Math.round(255 * unmatte(value / 255, matte[index], opacity)) : value;
    };
    if (colorModel) {
      for (let index = 0; index < components; index++) {
        const low = decode?.[index * 2] ?? colorModel.ranges[index * 2];
        const high = decode?.[index * 2 + 1] ?? colorModel.ranges[index * 2 + 1];
        const value = low + pixels[sourceIndex + index] / 255 * (high - low);
        values[index] = Math.max(colorModel.ranges[index * 2], Math.min(colorModel.ranges[index * 2 + 1], value));
      }
      const rgb = colorModel.convert(...values);
      if (!rgb) {
        renderer.unsupported("Do/ImageTintSpace");
        return null;
      }
      const [r, g, b, coverage] = rgb;
      imageData.data[targetIndex] = r;
      imageData.data[targetIndex + 1] = g;
      imageData.data[targetIndex + 2] = b;
      if (coverage === 0) opacity = 0;
    } else if (components === 1) {
      const gray = sample(0);
      imageData.data[targetIndex] = gray;
      imageData.data[targetIndex + 1] = gray;
      imageData.data[targetIndex + 2] = gray;
    } else if (components === 4) {
      const [red, green, blue] = cmykToRgb(sample(0), sample(1), sample(2), sample(3));
      imageData.data[targetIndex] = red;
      imageData.data[targetIndex + 1] = green;
      imageData.data[targetIndex + 2] = blue;
    } else {
      imageData.data[targetIndex] = sample(0);
      imageData.data[targetIndex + 1] = sample(1);
      imageData.data[targetIndex + 2] = sample(2);
    }
    imageData.data[targetIndex + 3] = opacity;
  }
  return imageData;
}

function deviceImageData(bytes, width, height, components, alpha) {
  const image = new ImageData(width, height), data = image.data;
  if (components === 1) {
    for (let pixel = 0, target = 0; target < data.length; pixel++, target += 4) {
      data[target] = data[target + 1] = data[target + 2] = bytes[pixel];
      data[target + 3] = alpha ? alpha[pixel] : 255;
    }
  } else {
    for (let pixel = 0, source = 0, target = 0; target < data.length; pixel++, source += 3, target += 4) {
      data[target] = bytes[source];
      data[target + 1] = bytes[source + 1];
      data[target + 2] = bytes[source + 2];
      data[target + 3] = alpha ? alpha[pixel] : 255;
    }
  }
  return image;
}

function packedGrayImage(bytes, width, height, bits, stride, decode, alpha, matte, key) {
  const image = new ImageData(width, height);
  const data = image.data;
  const max = (1 << bits) - 1;
  const gray = Uint8Array.from({ length: max + 1 }, (_, sample) =>
    decodeImageComponent(Math.round(sample * 255 / max), decode?.[0], decode?.[1]));
  let pixel = 0;
  for (let y = 0; y < height; y++) {
    const row = y * stride;
    for (let x = 0, bit = 0; x < width; x++, bit += bits, pixel++) {
      const sample = (bytes[row + (bit >> 3)] >> (8 - bits - (bit & 7))) & max;
      const offset = pixel * 4;
      const opacity = key && sample >= key[0] && sample <= key[1] ? 0 : alpha ? alpha[pixel] : 255;
      data[offset] = data[offset + 1] = data[offset + 2] =
        matte ? Math.round(255 * unmatte(gray[sample] / 255, matte[0], opacity)) : gray[sample];
      data[offset + 3] = opacity;
    }
  }
  return image;
}

function imageMaskSpec(pdf, dictionary) {
  const soft = dictionary.SMask;
  const resolvedSoft = pdf.resolve(soft);
  if (soft != null && resolvedSoft !== null && resolvedSoft !== "None") return { type: "soft", ref: soft };
  if (dictionary.Mask == null) return null;
  const mask = pdf.resolve(dictionary.Mask);
  if (mask === null) return null;
  return Array.isArray(mask) ? { type: "key", values: mask } : { type: "explicit", ref: dictionary.Mask };
}

function imageColorKey(renderer, mask, components, bits) {
  if (mask?.type !== "key") return null;
  const limit = 2 ** bits - 1;
  if (mask.values.length !== 2 * components || !mask.values.every((value, index) =>
    Number.isInteger(value) && value >= 0 && value <= limit && (index % 2 === 0 || value >= mask.values[index - 1]))) {
    renderer.unsupported("Do/ImageColorKey");
    return null;
  }
  return mask.values;
}

function softMaskBackdrop(pdf, reference, colorSpace) {
  if (reference == null) return [0, 0, 0];
  const array = pdf.resolve(reference);
  if (!Array.isArray(array) || ![1, 3, 4].includes(array.length)) return null;
  const values = array.map((value) => pdf.resolve(value));
  if (!values.every(Number.isFinite)) return null;
  const components = values.map(colorComponent);
  const space = pdf.resolve(colorSpace);
  if (space === "DeviceCMYK" && components.length === 4) return cmykToRgb(...components);
  if (components.length === 1 && (space === "DeviceGray" || space === undefined)) return Array(3).fill(components[0]);
  return components.length === 3 && (space === "DeviceRGB" || space === undefined) ? components : null;
}

function matchesColorKey(bytes, offset, key) {
  for (let index = 0; index < key.length; index += 2) {
    const sample = bytes[offset++];
    if (sample < key[index] || sample > key[index + 1]) return false;
  }
  return true;
}

async function imageAlphaForXObject(renderer, spec, width, height) {
  if (!spec || spec.type === "key") return undefined;
  const object = renderer.pdf.objectFor(spec.ref);
  const alpha = object?.stream ? await decodeImageAlpha(renderer, object, width, height, spec.type === "explicit") : null;
  if (alpha === null) renderer.unsupported(spec.type === "soft" ? "Do/ImageSoftMask" : "Do/ImageMask");
  return alpha;
}

async function verifyOpaqueMask(renderer, object, width, height, filters, decode) {
  const { pdf, signal } = renderer;
  const work = renderer.work.decoding;
  const length = width * height;
  const limit = Math.min(pdf.limits.maxOpaqueMaskProbeBytes, pdf.limits.maxDecodedWorkBytes - work.bytes);
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width <= 0 || height <= 0 ||
      !Number.isSafeInteger(length) || length > limit || filters.length !== 1 || !["FlateDecode", "Fl"].includes(filters[0])) {
    return false;
  }
  const allParams = pdf.resolve(object.value.DecodeParms ?? object.value.DP);
  const params = pdf.resolve(Array.isArray(allParams) ? allParams[0] : allParams);
  if (params && params.Predictor !== undefined && params.Predictor !== 1) return false;
  const low = decode?.[0] ?? 0, high = decode?.[1] ?? 1;
  const span = high - low;
  if (!Number.isFinite(span) || low < 1 && high < 1) return false;
  const reader = flateStream(object.stream.bytes, signal).getReader();
  let total = 0, ended = false;
  try {
    while (true) {
      assertNotAborted(signal);
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        return total === length;
      }
      total += value.byteLength;
      pdf.chargeDecodeWork(work, value.byteLength);
      if (total > length) return false;
      if (low === 0 && high === 1) {
        if (value.some((sample) => sample !== 255)) return false;
      } else if (low === 1 && high === 0) {
        if (value.some((sample) => sample !== 0)) return false;
      } else if (Math.min(low, high) < 1 && value.some((sample) => low + sample / 255 * span < 1)) {
        return false;
      }
    }
  } finally {
    if (!ended) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

async function decodeImageAlpha(renderer, maskObject, width, height, explicit) {
  const mask = maskObject.value, pdf = renderer.pdf;
  const maskWidth = pdf.resolve(mask.Width), maskHeight = pdf.resolve(mask.Height);
  const bits = pdf.resolve(mask.BitsPerComponent) ?? (explicit ? 1 : undefined);
  if (explicit ? bits !== 1 || pdf.resolve(mask.ImageMask) !== true :
    ![1, 2, 4, 8, 16].includes(bits) || pdf.resolve(mask.ColorSpace) !== "DeviceGray") {
    return null;
  }
  const decode = pdf.resolve(mask.Decode);
  if (decode !== undefined && (!Array.isArray(decode) || decode.length !== 2 || !decode.every(Number.isFinite))) return null;
  const filters = normalizeFilters(pdf.resolve(mask.Filter));
  const estimatedBytes = Math.ceil(maskWidth * bits / 8) * maskHeight;
  if (!validateImageBudget(renderer, mask) || estimatedBytes > pdf.limits.maxDecodedStreamBytes) {
    if (!explicit && bits === 8 && (pdf.opaqueMasks.has(maskObject) ||
        await verifyOpaqueMask(renderer, maskObject, maskWidth, maskHeight, filters, decode))) {
      pdf.opaqueMasks.add(maskObject);
      return undefined;
    }
    return null;
  }
  let pixels;
  const format = nativeImageFormat(filters);
  if (format) {
    if (bits !== 8) return null;
    const bitmap = await decodeNativeImage(renderer, maskObject, filters, format, true);
    if (!bitmap) return null;
    try {
      const canvas = createCanvas(maskWidth, maskHeight);
      const context = canvas.getContext("2d", { willReadFrequently: true });
      context.drawImage(bitmap, 0, 0);
      const rgba = context.getImageData(0, 0, maskWidth, maskHeight).data;
      canvas.width = canvas.height = 0;
      pixels = new Uint8Array(maskWidth * maskHeight);
      for (let index = 0; index < pixels.length; index += 1) pixels[index] = rgba[index * 4];
    } finally {
      bitmap.close();
    }
  } else if (filters.every(isDataImageFilter)) {
    pixels = await renderer.pdf.decodeImageStream(maskObject, maskWidth, maskHeight, renderer.work.decoding);
  } else {
    return null;
  }
  const stride = Math.ceil(maskWidth * bits / 8), max = 2 ** bits - 1;
  if (pixels.length < stride * maskHeight) return null;
  if (maskWidth === width && maskHeight === height && bits === 8 && !decode) return pixels.subarray(0, width * height);
  const samples = new Uint8Array(maskWidth * maskHeight);
  const low = decode?.[0] ?? 0, high = decode?.[1] ?? 1;
  for (let y = 0, i = 0; y < maskHeight; y++) {
    const row = y * stride;
    for (let x = 0, bit = 0; x < maskWidth; x++, bit += bits, i++) {
      const byte = row + (bit >> 3);
      const value = bits === 16 ? readUint16(pixels, byte) : (pixels[byte] >> (8 - bits - (bit & 7))) & max;
      const decoded = colorComponent(low + value / max * (high - low));
      samples[i] = explicit ? 255 - decoded : decoded;
    }
  }
  if (maskWidth === width && maskHeight === height) return samples;
  const alpha = new Uint8Array(width * height);
  const smooth = renderer.pdf.resolve(mask.Interpolate) === true;
  for (let y = 0, i = 0; y < height; y++) {
    const sy = Math.max(0, Math.min(maskHeight - 1, (y + 0.5) * maskHeight / height - 0.5));
    const top = Math.floor(sy), bottom = Math.min(maskHeight - 1, top + 1), dy = sy - top;
    for (let x = 0; x < width; x++, i++) {
      const sx = Math.max(0, Math.min(maskWidth - 1, (x + 0.5) * maskWidth / width - 0.5));
      if (!smooth) {
        alpha[i] = samples[Math.round(sy) * maskWidth + Math.round(sx)];
        continue;
      }
      const left = Math.floor(sx), right = Math.min(maskWidth - 1, left + 1), dx = sx - left;
      const upper = samples[top * maskWidth + left] * (1 - dx) + samples[top * maskWidth + right] * dx;
      const lower = samples[bottom * maskWidth + left] * (1 - dx) + samples[bottom * maskWidth + right] * dx;
      alpha[i] = Math.round(upper * (1 - dy) + lower * dy);
    }
  }
  return alpha;
}

class PdfValueParser {
  constructor(source, position = 0, maxDepth = DEFAULT_SECURITY_LIMITS.maxValueDepth) {
    this.source = source;
    this.position = position;
    this.maxDepth = maxDepth;
  }

  parseValue(depth = 0) {
    assertWithinLimit("PDF value nesting", depth, this.maxDepth);
    this.skipWhitespace();
    const char = this.source[this.position];
    if (char === "<" && this.source[this.position + 1] === "<") {
      return this.parseDictionary(depth);
    }
    if (char === "[") {
      return this.parseArray(depth);
    }
    if (char === "/") {
      return this.parseName();
    }
    if (char === "(") {
      return this.parseString();
    }
    if (char === "<") {
      return this.parseHexString();
    }
    return this.parseAtomOrReference();
  }

  parseDictionary(depth) {
    const dictionary = Object.create(null);
    this.position += 2;
    while (this.position < this.source.length) {
      this.skipWhitespace();
      if (this.source[this.position] === ">" && this.source[this.position + 1] === ">") {
        this.position += 2;
        break;
      }
      const key = this.parseName();
      dictionary[key] = this.parseValue(depth + 1);
    }
    return dictionary;
  }

  parseArray(depth) {
    const array = [];
    this.position += 1;
    while (this.position < this.source.length) {
      this.skipWhitespace();
      if (this.source[this.position] === "]") {
        this.position += 1;
        break;
      }
      array.push(this.parseValue(depth + 1));
    }
    return array;
  }

  parseName() {
    this.position += 1;
    const start = this.position;
    while (this.position < this.source.length && !isPdfDelimiter(this.source.charCodeAt(this.position))) {
      this.position += 1;
    }
    return decodePdfName(this.source.slice(start, this.position));
  }

  parseString() {
    let depth = 1;
    let value = "";
    this.position += 1;
    while (this.position < this.source.length && depth > 0) {
      const char = this.source[this.position++];
      if (char === "\\") {
        value += this.parseStringEscape();
      } else if (char === "(") {
        depth += 1;
        value += char;
      } else if (char === ")") {
        depth -= 1;
        if (depth > 0) {
          value += char;
        }
      } else {
        value += char;
      }
    }
    return { string: value };
  }

  parseStringEscape() {
    const char = this.source[this.position++] || "";
    if (/[0-7]/.test(char)) {
      let octal = char;
      for (let count = 0; count < 2 && /[0-7]/.test(this.source[this.position] || ""); count += 1) {
        octal += this.source[this.position++];
      }
      return String.fromCharCode(parseInt(octal, 8) & 0xff);
    }
    if (char === "\r" && this.source[this.position] === "\n") {
      this.position += 1;
      return "";
    }
    if (char === "\n" || char === "\r") {
      return "";
    }
    return decodeEscape(char);
  }

  parseHexString() {
    this.position += 1;
    const start = this.position;
    const end = this.source.indexOf(">", start);
    this.position = end >= 0 ? end + 1 : this.source.length;
    return { hex: this.source.slice(start, end >= 0 ? end : this.source.length).replace(/\s+/g, "") };
  }

  parseAtomOrReference() {
    const first = this.readAtom();
    const firstNumber = Number(first);
    if (!Number.isFinite(firstNumber)) {
      if (first === "true") {
        return true;
      }
      if (first === "false") {
        return false;
      }
      if (first === "null") {
        return null;
      }
      return first;
    }
    const checkpoint = this.position;
    this.skipWhitespace();
    const second = this.readAtom();
    const secondNumber = Number(second);
    this.skipWhitespace();
    if (Number.isFinite(firstNumber) && Number.isFinite(secondNumber) && this.source[this.position] === "R") {
      this.position += 1;
      return { ref: firstNumber, generation: secondNumber };
    }
    this.position = checkpoint;
    return firstNumber;
  }

  readAtom() {
    this.skipWhitespace();
    const start = this.position;
    while (this.position < this.source.length && !isPdfDelimiter(this.source.charCodeAt(this.position))) {
      this.position += 1;
    }
    if (this.position === start && this.position < this.source.length) {
      this.position += 1;
    }
    return this.source.slice(start, this.position);
  }

  skipWhitespace() {
    while (this.position < this.source.length) {
      const code = this.source.charCodeAt(this.position);
      if (WHITESPACE.has(code)) {
        this.position += 1;
      } else if (code === 37) {
        while (this.position < this.source.length && ![10, 13].includes(this.source.charCodeAt(this.position))) {
          this.position += 1;
        }
      } else {
        break;
      }
    }
  }
}

function extractStream(source, bytes, streamIndex, dictionary, lengthFor = null) {
  if (!source.startsWith("stream", streamIndex) || !["\r", "\n"].includes(source[streamIndex + 6]) ||
      !dictionary || typeof dictionary !== "object") {
    return null;
  }
  let dataStart = streamIndex + 6;
  if (source[dataStart] === "\r" && source[dataStart + 1] === "\n") {
    dataStart += 2;
  } else if (source[dataStart] === "\n" || source[dataStart] === "\r") {
    dataStart += 1;
  }
  const declaredLength = lengthFor && dictionary.Length?.ref !== undefined ?
    lengthFor(dictionary.Length) : streamLength(source, dictionary.Length);
  const hasLength = Number.isInteger(declaredLength) && declaredLength >= 0;
  let dataEnd = hasLength ? dataStart + declaredLength : source.indexOf("endstream", dataStart);
  if (dataEnd < 0 || dataEnd > bytes.length) {
    return null;
  }
  let endstream = dataEnd;
  if (hasLength) {
    while (WHITESPACE.has(source.charCodeAt(endstream))) {
      endstream += 1;
    }
  }
  if (!source.startsWith("endstream", endstream)) {
    return null;
  }
  if (!hasLength) {
    while (dataEnd > dataStart && [10, 13].includes(bytes[dataEnd - 1])) {
      dataEnd -= 1;
    }
  }
  return { bytes: bytes.subarray(dataStart, dataEnd), end: endstream + 9 };
}

function readXrefInteger(parser) {
  const token = parser.readAtom();
  const value = Number(token);
  if (!/^\d+$/.test(token) || !Number.isSafeInteger(value)) throw new Error("Invalid cross-reference integer.");
  return value;
}

function streamLength(source, value) {
  if (typeof value === "number") {
    return value;
  }
  if (!value?.ref) {
    return Number(value);
  }
  const pattern = new RegExp(`\\b${value.ref}\\s+${value.generation || 0}\\s+obj\\s+([+-]?(?:\\d+\\.?\\d*|\\.\\d+))\\s+endobj\\b`);
  const match = source.match(pattern);
  return match ? Number(match[1]) : NaN;
}

const INLINE_IMAGE_KEYS = Object.freeze({
  BPC: "BitsPerComponent", CS: "ColorSpace", D: "Decode", DP: "DecodeParms", F: "Filter",
  H: "Height", IM: "ImageMask", I: "Interpolate", W: "Width",
});

function parseInlineImage(parser, limits) {
  const { source } = parser;
  const value = Object.create(null);
  for (let count = 0; ; count++) {
    assertWithinLimit("Inline image dictionary entries", count, limits.maxOperands);
    parser.skipWhitespace();
    if (source.startsWith("ID", parser.position) && WHITESPACE.has(source.charCodeAt(parser.position + 2))) break;
    if (source[parser.position] !== "/") throw new Error("Invalid PDF inline image dictionary");
    const key = parser.parseName();
    value[Object.hasOwn(INLINE_IMAGE_KEYS, key) ? INLINE_IMAGE_KEYS[key] : key] = parser.parseValue();
  }
  parser.position += 3;
  if (source[parser.position - 1] === "\r" && source[parser.position] === "\n") parser.position++;
  const start = parser.position;
  let end = -1;
  const filter = normalizeFilters(value.Filter)[0];
  if (!filter) {
    const components = value.ImageMask || ["G", "DeviceGray", "Indexed", "I"].includes(value.ColorSpace) ? 1 :
      ["CMYK", "DeviceCMYK"].includes(value.ColorSpace) ? 4 : ["RGB", "DeviceRGB"].includes(value.ColorSpace) ? 3 : 0;
    const bits = value.ImageMask ? 1 : value.BitsPerComponent;
    if (components && Number.isSafeInteger(value.Width) && Number.isSafeInteger(value.Height) &&
      value.Width > 0 && value.Height > 0 && [1, 2, 4, 8, 16].includes(bits)) {
      const length = Math.ceil(value.Width * components * bits / 8) * value.Height;
      assertWithinLimit("Inline image bytes", length, limits.maxDecodedStreamBytes);
      end = start + length;
    }
  }
  if (end < 0) {
    const terminator = ["AHx", "ASCIIHexDecode"].includes(filter) ? ">" :
      ["A85", "ASCII85Decode"].includes(filter) ? "~>" : ["DCT", "DCTDecode"].includes(filter) ? "\xff\xd9" : null;
    if (terminator) {
      const position = source.indexOf(terminator, start);
      if (position >= 0) end = position + terminator.length;
    } else {
      for (let candidate = source.indexOf("EI", start); candidate >= 0; candidate = source.indexOf("EI", candidate + 2)) {
        if (WHITESPACE.has(source.charCodeAt(candidate - 1)) &&
            (candidate + 2 === source.length || WHITESPACE.has(source.charCodeAt(candidate + 2)))) {
          end = candidate - 1;
          break;
        }
      }
    }
  }
  if (end < start) throw new Error("Missing inline image end marker");
  assertWithinLimit("Inline image bytes", end - start, limits.maxDecodedStreamBytes);
  parser.position = end;
  parser.skipWhitespace();
  if (parser.readAtom() !== "EI") throw new Error("Invalid PDF inline image end marker");
  return { value, stream: { bytes: Uint8Array.from(source.slice(start, end), (char) => char.charCodeAt(0)) } };
}

function tokenizeContent(source, limits) {
  const parser = new PdfValueParser(source, 0, limits.maxValueDepth);
  const tokens = [];
  while (parser.position < source.length) {
    if (tokens.length >= limits.maxContentTokens) {
      throw new PdfLimitError(`PDF limit exceeded: content tokens > ${limits.maxContentTokens}`);
    }
    parser.skipWhitespace();
    if (parser.position >= source.length) {
      break;
    }
    const char = source[parser.position];
    if (char === "/" || char === "[" || char === "(" || char === "<") {
      tokens.push({ type: "value", value: parser.parseValue() });
      continue;
    }
    const atom = parser.readAtom();
    const number = Number(atom);
    if (atom === "BI") {
      tokens.push({ type: "image", value: parseInlineImage(parser, limits) });
    } else if (Number.isFinite(number)) {
      tokens.push({ type: "value", value: number });
    } else {
      tokens.push({ type: "operator", value: atom });
    }
  }
  return tokens;
}

function flateStream(bytes, signal) {
  const Decompression = globalThis.DecompressionStream;
  if (!Decompression) {
    throw new Error("This browser does not expose DecompressionStream for FlateDecode");
  }
  return new Blob([bytes]).stream().pipeThrough(new Decompression("deflate"), { signal });
}

async function inflate(bytes, maxBytes = DEFAULT_SECURITY_LIMITS.maxDecodedStreamBytes, signal = null) {
  return readBoundedStream(flateStream(bytes, signal), "Decoded Flate stream size", maxBytes, signal);
}

async function readBoundedStream(stream, label, maxBytes, signal) {
  if (!stream) return new Uint8Array();
  const reader = stream.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      assertNotAborted(signal);
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      assertWithinLimit(label, total, maxBytes);
      if (value.byteLength) chunks.push(value);
    }
  } catch (error) {
    await reader.cancel(error).catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
  const output = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return output;
}

function decodeAsciiHex(bytes, maxBytes = DEFAULT_SECURITY_LIMITS.maxDecodedStreamBytes) {
  const source = bytesToBinaryString(bytes).replace(/\s+/g, "");
  const hex = source.replace(/>.*/, "");
  const padded = hex.length % 2 ? `${hex}0` : hex;
  assertWithinLimit("Decoded ASCIIHex stream size", padded.length / 2, maxBytes);
  const output = new Uint8Array(padded.length / 2);
  for (let index = 0; index < padded.length; index += 2) {
    output[index / 2] = parseInt(padded.slice(index, index + 2), 16) || 0;
  }
  return output;
}

function decodeAscii85(bytes, maxBytes = DEFAULT_SECURITY_LIMITS.maxDecodedStreamBytes) {
  const source = bytesToBinaryString(bytes).replace(/\s+/g, "").replace(/^<~/, "").replace(/~>$/, "");
  const output = [];
  let group = [];
  for (const char of source) {
    if (char === "z" && !group.length) {
      output.push(0, 0, 0, 0);
      assertWithinLimit("Decoded ASCII85 stream size", output.length, maxBytes);
      continue;
    }
    const code = char.charCodeAt(0);
    if (code < 33 || code > 117) {
      continue;
    }
    group.push(code - 33);
    if (group.length === 5) {
      appendAscii85Group(output, group, 4);
      assertWithinLimit("Decoded ASCII85 stream size", output.length, maxBytes);
      group = [];
    }
  }
  if (group.length) {
    const outputBytes = group.length - 1;
    while (group.length < 5) {
      group.push(84);
    }
    appendAscii85Group(output, group, outputBytes);
    assertWithinLimit("Decoded ASCII85 stream size", output.length, maxBytes);
  }
  return new Uint8Array(output);
}

function appendAscii85Group(output, group, byteCount) {
  let value = 0;
  for (const digit of group) {
    value = value * 85 + digit;
  }
  output.push((value >>> 24) & 0xff);
  if (byteCount > 1) output.push((value >>> 16) & 0xff);
  if (byteCount > 2) output.push((value >>> 8) & 0xff);
  if (byteCount > 3) output.push(value & 0xff);
}

function decodeRunLength(bytes, maxBytes = DEFAULT_SECURITY_LIMITS.maxDecodedStreamBytes) {
  const output = [];
  for (let index = 0; index < bytes.length;) {
    const length = bytes[index++];
    if (length === 128) {
      break;
    }
    if (length <= 127) {
      const count = length + 1;
      output.push(...bytes.slice(index, index + count));
      index += count;
    } else {
      const count = 257 - length;
      const value = bytes[index++];
      for (let repeat = 0; repeat < count; repeat += 1) {
        output.push(value);
      }
    }
    assertWithinLimit("Decoded RunLength stream size", output.length, maxBytes);
  }
  return new Uint8Array(output);
}

function bytesToBinaryString(bytes) {
  const chunks = [];
  const native = typeof bytes.toBase64 === "function" && typeof atob === "function";
  const block = native ? 0x100000 : 0x8000;
  for (let index = 0; index < bytes.length; index += block) {
    const chunk = bytes.subarray(index, index + block);
    chunks.push(native ? atob(chunk.toBase64()) : String.fromCharCode(...chunk));
  }
  return chunks.join("");
}

function pdfStringBytes(value) {
  if (value?.hex !== undefined) return hexStringToBytes(value.hex);
  if (value?.string !== undefined) return Uint8Array.from(value.string, (char) => char.charCodeAt(0));
  return new Uint8Array();
}

function decryptPdfStrings(value, key) {
  if (value?.hex !== undefined) {
    return { hex: Array.from(rc4(key, pdfStringBytes(value)), (byte) => byte.toString(16).padStart(2, "0")).join("") };
  }
  if (value?.string !== undefined) {
    return { string: bytesToBinaryString(rc4(key, pdfStringBytes(value))) };
  }
  if (Array.isArray(value)) return value.map((entry) => decryptPdfStrings(entry, key));
  if (value && typeof value === "object" && !value.ref) {
    return Object.fromEntries(Object.entries(value).map(([name, entry]) => [name, decryptPdfStrings(entry, key)]));
  }
  return value;
}

function concatBytes(...parts) {
  const result = new Uint8Array(parts.reduce((length, part) => length + part.length, 0));
  let offset = 0;
  for (const part of parts) {
    result.set(part, offset);
    offset += part.length;
  }
  return result;
}

function writeLittleEndian(bytes, offset, value, length) {
  for (let index = 0; index < length; index += 1) {
    bytes[offset + index] = Math.floor(value / 256 ** index) & 0xff;
  }
}

function md5(bytes) {
  const padded = new Uint8Array(Math.ceil((bytes.length + 9) / 64) * 64);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  writeLittleEndian(padded, padded.length - 8, bytes.length * 8, 8);
  const state = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476];
  for (let offset = 0; offset < padded.length; offset += 64) {
    const words = new Uint32Array(16);
    for (let index = 0; index < 16; index += 1) {
      const start = offset + index * 4;
      words[index] = (padded[start] | padded[start + 1] << 8 | padded[start + 2] << 16 | padded[start + 3] << 24) >>> 0;
    }
    let [a, b, c, d] = state;
    for (let index = 0; index < 64; index += 1) {
      let f;
      let word;
      if (index < 16) {
        f = (b & c) | (~b & d);
        word = index;
      } else if (index < 32) {
        f = (d & b) | (~d & c);
        word = (5 * index + 1) % 16;
      } else if (index < 48) {
        f = b ^ c ^ d;
        word = (3 * index + 5) % 16;
      } else {
        f = c ^ (b | ~d);
        word = (7 * index) % 16;
      }
      const value = (a + f + MD5_CONSTANTS[index] + words[word]) >>> 0;
      [a, b, c, d] = [d, (b + ((value << MD5_SHIFTS[index]) | (value >>> (32 - MD5_SHIFTS[index])))) >>> 0, b, c];
    }
    state[0] = (state[0] + a) >>> 0;
    state[1] = (state[1] + b) >>> 0;
    state[2] = (state[2] + c) >>> 0;
    state[3] = (state[3] + d) >>> 0;
  }
  const result = new Uint8Array(16);
  state.forEach((word, index) => writeLittleEndian(result, index * 4, word, 4));
  return result;
}

function rc4(key, bytes, signal = null) {
  const permutation = Uint8Array.from({ length: 256 }, (_, index) => index);
  let position = 0;
  for (let index = 0; index < 256; index += 1) {
    position = (position + permutation[index] + key[index % key.length]) & 255;
    [permutation[index], permutation[position]] = [permutation[position], permutation[index]];
  }
  const result = new Uint8Array(bytes.length);
  let left = 0;
  let right = 0;
  for (let index = 0; index < bytes.length; index += 1) {
    if ((index & 0x7fff) === 0) assertNotAborted(signal);
    left = (left + 1) & 255;
    right = (right + permutation[left]) & 255;
    [permutation[left], permutation[right]] = [permutation[right], permutation[left]];
    result[index] = bytes[index] ^ permutation[(permutation[left] + permutation[right]) & 255];
  }
  return result;
}

function isPdfDelimiter(code) {
  return WHITESPACE.has(code) || DELIMITERS.has(code);
}

function decodePdfName(name) {
  return name.replace(/#([0-9a-fA-F]{2})/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
}

function decodeEscape(char) {
  return ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" })[char] || char;
}

function normalizeFilters(filter) {
  if (!filter) {
    return [];
  }
  return Array.isArray(filter) ? filter : [filter];
}

function isDataImageFilter(filter) {
  return ["FlateDecode", "Fl", "ASCIIHexDecode", "AHx", "ASCII85Decode", "A85", "RunLengthDecode", "RL", "CCITTFaxDecode", "CCF"].includes(filter);
}

function recordFilter(filters, value) {
  for (const filter of normalizeFilters(value?.Filter)) {
    filters.set(filter, (filters.get(filter) || 0) + 1);
  }
}

function resolvePrimitive(pdf, value) {
  return pdf.resolve(value);
}

function numericArray(value) {
  return Array.isArray(value) && value.every((item) => typeof item === "number") ? value : null;
}

function buildFontMetrics(font, descendantFont, toUnicode) {
  const isCidFont = font.Subtype === "Type0" || Boolean(descendantFont);
  const widths = isCidFont ? cidWidthMap(descendantFont?.W) : simpleWidthMap(font.FirstChar, font.Widths);
  const explicitDefaultWidth = Number(isCidFont ? descendantFont?.DW : font.MissingWidth);
  return {
    widths,
    defaultWidth: Number.isFinite(explicitDefaultWidth) ? explicitDefaultWidth : isCidFont ? 1000 : 500,
    hasExplicitDefaultWidth: Number.isFinite(explicitDefaultWidth),
    codeByteWidths: fontCodeByteWidths(toUnicode, isCidFont),
    codeToGlyphName: isCidFont ? new Map() : fontEncodingMap(font.Encoding),
    isCidFont,
  };
}

function simpleWidthMap(firstChar, widths) {
  const map = new Map();
  if (!Array.isArray(widths)) {
    return map;
  }
  const first = Number(firstChar) || 0;
  widths.forEach((width, index) => {
    if (Number.isFinite(width)) {
      map.set(first + index, width);
    }
  });
  return map;
}

function cidWidthMap(widths) {
  const map = new Map();
  if (!Array.isArray(widths)) {
    return map;
  }
  for (let index = 0; index < widths.length;) {
    const first = Number(widths[index++]);
    const next = widths[index++];
    if (!Number.isFinite(first)) {
      continue;
    }
    if (Array.isArray(next)) {
      next.forEach((width, offset) => {
        if (Number.isFinite(width)) {
          map.set(first + offset, width);
        }
      });
      continue;
    }
    const last = Number(next);
    const width = Number(widths[index++]);
    if (!Number.isFinite(last) || !Number.isFinite(width)) {
      continue;
    }
    for (let code = first; code <= last; code += 1) {
      map.set(code, width);
    }
  }
  return map;
}

function fontEncodingMap(encoding) {
  const map = new Map();
  for (let code = 0; code < 256; code += 1) {
    const name = standardGlyphName(code);
    if (name) {
      map.set(code, name);
    }
  }
  if (encoding && typeof encoding === "object" && Array.isArray(encoding.Differences)) {
    let code = 0;
    for (const item of encoding.Differences) {
      if (typeof item === "number") {
        code = item;
      } else if (typeof item === "string") {
        map.set(code, item);
        code += 1;
      }
    }
  }
  return map;
}

function standardGlyphName(code) {
  if (code >= 65 && code <= 90) return String.fromCharCode(code);
  if (code >= 97 && code <= 122) return String.fromCharCode(code);
  if (code >= 48 && code <= 57) return ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"][code - 48];
  return MAC_ROMAN_GLYPH_NAMES[code] || null;
}

const MAC_ROMAN_GLYPH_NAMES = {
  32: "space", 33: "exclam", 34: "quotedbl", 35: "numbersign", 36: "dollar", 37: "percent", 38: "ampersand", 39: "quotesingle",
  40: "parenleft", 41: "parenright", 42: "asterisk", 43: "plus", 44: "comma", 45: "hyphen", 46: "period", 47: "slash",
  58: "colon", 59: "semicolon", 60: "less", 61: "equal", 62: "greater", 63: "question", 64: "at", 91: "bracketleft", 92: "backslash", 93: "bracketright", 94: "asciicircum", 95: "underscore", 96: "grave", 123: "braceleft", 124: "bar", 125: "braceright", 126: "asciitilde",
  128: "Adieresis", 129: "Aring", 130: "Ccedilla", 131: "Eacute", 132: "Ntilde", 133: "Odieresis", 134: "Udieresis", 135: "aacute", 136: "agrave", 137: "acircumflex", 138: "adieresis", 139: "atilde", 140: "aring", 141: "ccedilla", 142: "eacute", 143: "egrave", 144: "ecircumflex", 145: "edieresis", 146: "iacute", 147: "igrave", 148: "icircumflex", 149: "idieresis", 150: "ntilde", 151: "oacute", 152: "ograve", 153: "ocircumflex", 154: "odieresis", 155: "otilde", 156: "uacute", 157: "ugrave", 158: "ucircumflex", 159: "udieresis",
  160: "dagger", 161: "degree", 162: "cent", 163: "sterling", 164: "section", 165: "bullet", 166: "paragraph", 167: "germandbls", 168: "registered", 169: "copyright", 170: "trademark", 171: "acute", 172: "dieresis", 173: "notequal", 174: "AE", 175: "Oslash", 176: "infinity", 177: "plusminus", 178: "lessequal", 179: "greaterequal", 180: "yen", 181: "mu", 182: "partialdiff", 183: "summation", 184: "product", 185: "pi", 186: "integral", 187: "ordfeminine", 188: "ordmasculine", 189: "Omega", 190: "ae", 191: "oslash",
  192: "questiondown", 193: "exclamdown", 194: "logicalnot", 195: "radical", 196: "florin", 197: "approxequal", 198: "Delta", 199: "guillemotleft", 200: "guillemotright", 201: "ellipsis", 202: "space", 203: "Agrave", 204: "Atilde", 205: "Otilde", 206: "OE", 207: "oe", 208: "endash", 209: "emdash", 210: "quotedblleft", 211: "quotedblright", 212: "quoteleft", 213: "quoteright", 214: "divide", 215: "lozenge", 216: "ydieresis", 217: "Ydieresis", 218: "fraction", 219: "currency", 220: "guilsinglleft", 221: "guilsinglright", 222: "fi", 223: "fl",
  224: "daggerdbl", 225: "periodcentered", 226: "quotesinglbase", 227: "quotedblbase", 228: "perthousand", 229: "Acircumflex", 230: "Ecircumflex", 231: "Aacute", 232: "Edieresis", 233: "Egrave", 234: "Iacute", 235: "Icircumflex", 236: "Idieresis", 237: "Igrave", 238: "Oacute", 239: "Ocircumflex", 240: "apple", 241: "Ograve", 242: "Uacute", 243: "Ucircumflex", 244: "Ugrave", 245: "dotlessi", 246: "circumflex", 247: "tilde", 248: "macron", 249: "breve", 250: "dotaccent", 251: "ring", 252: "cedilla", 253: "hungarumlaut", 254: "ogonek", 255: "caron",
};

const CFF_STANDARD_STRINGS = [
  ".notdef", "space", "exclam", "quotedbl", "numbersign", "dollar", "percent", "ampersand", "quoteright", "parenleft", "parenright", "asterisk", "plus", "comma", "hyphen", "period", "slash",
  "zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "colon", "semicolon", "less", "equal", "greater", "question", "at",
  "A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L", "M", "N", "O", "P", "Q", "R", "S", "T", "U", "V", "W", "X", "Y", "Z",
  "bracketleft", "backslash", "bracketright", "asciicircum", "underscore", "quoteleft",
  "a", "b", "c", "d", "e", "f", "g", "h", "i", "j", "k", "l", "m", "n", "o", "p", "q", "r", "s", "t", "u", "v", "w", "x", "y", "z",
  "braceleft", "bar", "braceright", "asciitilde", "exclamdown", "cent", "sterling", "fraction", "yen", "florin", "section", "currency", "quotesingle", "quotedblleft", "guillemotleft", "guilsinglleft", "guilsinglright", "fi", "fl", "endash", "dagger", "daggerdbl", "periodcentered", "paragraph", "bullet", "quotesinglbase", "quotedblbase", "quotedblright", "guillemotright", "ellipsis", "perthousand", "questiondown", "grave", "acute", "circumflex", "tilde", "macron", "breve", "dotaccent", "dieresis", "ring", "cedilla", "hungarumlaut", "ogonek", "caron", "emdash",
  "AE", "ordfeminine", "Lslash", "Oslash", "OE", "ordmasculine", "ae", "dotlessi", "lslash", "oslash", "oe", "germandbls", "onesuperior", "logicalnot", "mu", "trademark", "Eth", "onehalf", "plusminus", "Thorn", "onequarter", "divide", "brokenbar", "degree", "thorn", "threequarters", "twosuperior", "registered", "minus", "eth", "multiply", "threesuperior", "copyright", "Aacute", "Acircumflex", "Adieresis", "Agrave", "Aring", "Atilde", "Ccedilla", "Eacute", "Ecircumflex", "Edieresis", "Egrave", "Iacute", "Icircumflex", "Idieresis", "Igrave", "Ntilde", "Oacute", "Ocircumflex", "Odieresis", "Ograve", "Otilde", "Scaron", "Uacute", "Ucircumflex", "Udieresis", "Ugrave", "Yacute", "Ydieresis", "Zcaron", "aacute", "acircumflex", "adieresis", "agrave", "aring", "atilde", "ccedilla", "eacute", "ecircumflex", "edieresis", "egrave", "iacute", "icircumflex", "idieresis", "igrave", "ntilde", "oacute", "ocircumflex", "odieresis", "ograve", "otilde", "scaron", "uacute", "ucircumflex", "udieresis", "ugrave", "yacute", "ydieresis", "zcaron"
];

const CFF_ISO_ADOBE_CHARSET = CFF_STANDARD_STRINGS.slice(0, 229);

function fontCodeByteWidths(toUnicode, isCidFont) {
  if (toUnicode?.size) {
    return Array.from(new Set(Array.from(toUnicode.keys()).map((key) => key.length / 2))).sort((left, right) => right - left);
  }
  return isCidFont ? [2] : [1];
}

function normalizeRotation(value) {
  const rotation = Number(value) || 0;
  return ((rotation % 360) + 360) % 360;
}

function clampDimension(value, fallback) {
  // Reject NaN/Infinity/non-positive box sides and clamp to a generous upper
  // bound. PDF user-space units cap; canvas pixel clamp is applied separately.
  if (!Number.isFinite(value) || value <= 0) return fallback;
  if (value > 1_000_000) return fallback;
  return value;
}

function positiveNumber(value) {
  return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : null;
}

function orderedBox(box) {
  if (box?.length !== 4 || !box.every(Number.isFinite)) return null;
  const [a, b, c, d] = box;
  return [Math.min(a, c), Math.min(b, d), Math.max(a, c), Math.max(b, d)];
}

function intersectPageBoxes(mediaBox, cropBox) {
  const crop = orderedBox(cropBox);
  const media = orderedBox(mediaBox);
  if (!crop || !media) return crop;
  const box = [Math.max(media[0], crop[0]), Math.max(media[1], crop[1]), Math.min(media[2], crop[2]), Math.min(media[3], crop[3])];
  return box[2] > box[0] && box[3] > box[1] ? box : media;
}

function createCanvas(width, height) {
  if (!globalThis.document) return new OffscreenCanvas(width, height);
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

async function indexedColorPalette(pdf, colorSpace) {
  if (!isIndexedColorSpace(colorSpace)) {
    return null;
  }
  const baseColorSpace = pdf.resolve(colorSpace[1]);
  const highValue = Number(pdf.resolve(colorSpace[2]));
  const lookup = colorSpace[3];
  const componentCount = paletteComponentCount(baseColorSpace);
  if (!Number.isFinite(highValue) || componentCount < 1) {
    return null;
  }
  if (highValue + 1 > pdf.limits.maxIndexedPaletteEntries) {
    return null;
  }
  const lookupBytes = await lookupBytesFor(pdf, lookup);
  if (!lookupBytes.length) {
    return null;
  }
  const colors = [];
  for (let index = 0; index <= highValue; index += 1) {
    const offset = index * componentCount;
    const components = Array.from(lookupBytes.slice(offset, offset + componentCount));
    colors.push(rgbFromPaletteComponents(baseColorSpace, components));
  }
  return { colors };
}

function isIndexedColorSpace(colorSpace) {
  return Array.isArray(colorSpace) && ["Indexed", "I"].includes(colorSpace[0]);
}

function paletteComponentCount(colorSpace) {
  const name = Array.isArray(colorSpace) ? colorSpace[0] : colorSpace;
  if (name === "DeviceGray") {
    return 1;
  }
  if (name === "DeviceRGB") {
    return 3;
  }
  if (name === "DeviceCMYK") {
    return 4;
  }
  if (name === "ICCBased") {
    const components = Number(colorSpace?.[1]?.N);
    return [1, 3, 4].includes(components) ? components : 0;
  }
  return 0;
}

async function lookupBytesFor(pdf, lookup) {
  const resolved = pdf.resolve(lookup);
  if (resolved?.hex) {
    return hexStringToBytes(resolved.hex);
  }
  if (resolved?.string) {
    return new Uint8Array(textTokenToBytes(resolved));
  }
  const object = pdf.objectFor(lookup);
  if (object?.stream) {
    return pdf.decodeStream(object.stream.bytes, object.value);
  }
  return new Uint8Array();
}

function rgbFromPaletteComponents(colorSpace, components) {
  const name = Array.isArray(colorSpace) ? colorSpace[0] : colorSpace;
  if (name === "DeviceGray") {
    const gray = components[0] || 0;
    return [gray, gray, gray];
  }
  if (name === "DeviceCMYK") {
    return cmykToRgb(components[0] || 0, components[1] || 0, components[2] || 0, components[3] || 0);
  }
  return [components[0] || 0, components[1] || 0, components[2] || 0];
}

function unpackIndexedSamples(bytes, bits, width, height, decode) {
  const sampleCount = width * height;
  const output = new Uint8Array(sampleCount);
  if (bits === 8) {
    output.set(bytes.slice(0, sampleCount));
    return applyIndexedDecode(output, decode, bits);
  }
  if (![1, 2, 4].includes(bits)) {
    return output;
  }
  const mask = (1 << bits) - 1;
  const rowBytes = Math.ceil(width * bits / 8);
  for (let row = 0; row < height; row += 1) {
    for (let column = 0; column < width; column += 1) {
      const bitOffset = column * bits;
      const byte = bytes[row * rowBytes + (bitOffset >> 3)] || 0;
      output[row * width + column] = (byte >> (8 - bits - (bitOffset & 7))) & mask;
    }
  }
  return applyIndexedDecode(output, decode, bits);
}

function applyIndexedDecode(samples, decode, bits) {
  if (!Array.isArray(decode) || typeof decode[0] !== "number" || typeof decode[1] !== "number") {
    return samples;
  }
  const maxSample = (1 << bits) - 1;
  const low = decode[0];
  const high = decode[1];
  return samples.map((sample) => Math.round(low + (sample / maxSample) * (high - low)));
}

function imageComponents(colorSpace, byteLength, width, height) {
  const name = Array.isArray(colorSpace) ? colorSpace[0] : colorSpace;
  if (name === "DeviceGray") {
    return 1;
  }
  if (name === "DeviceRGB") {
    return 3;
  }
  if (name === "DeviceCMYK") {
    return 4;
  }
  if (name === "ICCBased") {
    const profile = colorSpace?.[1];
    const components = Number(profile?.N);
    if ([1, 3, 4].includes(components)) {
      return components;
    }
  }
  const inferred = byteLength / Math.max(1, width * height);
  return Number.isInteger(inferred) ? inferred : 0;
}

function cmykToRgb(cyanByte, magentaByte, yellowByte, blackByte) {
  const cyan = cyanByte / 255;
  const magenta = magentaByte / 255;
  const yellow = yellowByte / 255;
  const black = blackByte / 255;
  return [
    Math.round(255 * (1 - cyan) * (1 - black)),
    Math.round(255 * (1 - magenta) * (1 - black)),
    Math.round(255 * (1 - yellow) * (1 - black)),
  ];
}

function applyImageDecodeParms(bytes, dictionary, width, height, pdf) {
  const allParams = pdf.resolve(dictionary.DecodeParms ?? dictionary.DP);
  const filters = normalizeFilters(pdf.resolve(dictionary.Filter));
  const index = filters.findIndex((filter) => filter === "FlateDecode" || filter === "Fl");
  const params = pdf.resolve(Array.isArray(allParams) ? allParams[index] : allParams);
  const predictor = Number(params?.Predictor) || 1;
  if (predictor <= 1) {
    return bytes;
  }
  const colors = params.Colors ?? 1;
  const bits = params.BitsPerComponent ?? 8;
  const columns = params.Columns ?? 1;
  const imageBits = pdf.resolve(dictionary.BitsPerComponent) ?? (pdf.resolve(dictionary.ImageMask) ? 1 : 8);
  if (![1, 2, 4, 8, 16].includes(bits) || !Number.isInteger(colors) || colors < 1 || colors > 16 ||
      columns !== width || bits !== imageBits) {
    throw new Error("Invalid PDF image predictor geometry");
  }
  const rowLength = Math.ceil(colors * columns * bits / 8);
  pdf.limit("Image predictor bytes", rowLength * height, pdf.limits.maxDecodedStreamBytes);
  if (predictor === 2 && bits === 8 && bytes.length === rowLength * height) {
    return applyTiffPredictor(bytes, colors, columns, height);
  }
  if (predictor >= 10 && predictor <= 15 && bytes.length === (rowLength + 1) * height) {
    return applyPngPredictor(bytes, Math.ceil(colors * bits / 8), rowLength, height);
  }
  throw new Error("Unsupported or truncated PDF image predictor");
}

function applyTiffPredictor(bytes, colors, columns, rows) {
  const rowLength = colors * columns;
  const output = new Uint8Array(bytes);
  for (let row = 0; row < rows; row += 1) {
    const rowStart = row * rowLength;
    for (let index = colors; index < rowLength; index += 1) {
      output[rowStart + index] = (output[rowStart + index] + output[rowStart + index - colors]) & 0xff;
    }
  }
  return output;
}

function applyPngPredictor(bytes, stride, rowLength, rows) {
  const output = new Uint8Array(rowLength * rows);
  for (let row = 0, input = 0, start = 0; row < rows; row++, input += rowLength + 1, start += rowLength) {
    const raw = input + 1, end = start + rowLength;
    const filter = bytes[input];
    if (filter === 0 || filter === 2 && row === 0) {
      output.set(bytes.subarray(raw, raw + rowLength), start);
    } else if (filter === 1 || filter === 4 && row === 0) {
      output.set(bytes.subarray(raw, raw + stride), start);
      for (let index = start + stride; index < end; index++) {
        output[index] = bytes[raw + index - start] + output[index - stride];
      }
    } else if (filter === 2) {
      for (let index = start; index < end; index++) {
        output[index] = bytes[raw + index - start] + output[index - rowLength];
      }
    } else if (filter === 3) {
      for (let index = start; index < end; index++) {
        const left = index - start >= stride ? output[index - stride] : 0;
        const up = row ? output[index - rowLength] : 0;
        output[index] = bytes[raw + index - start] + ((left + up) >> 1);
      }
    } else if (filter === 4) {
      for (let index = start; index < start + stride; index++) {
        output[index] = bytes[raw + index - start] + output[index - rowLength];
      }
      for (let index = start + stride; index < end; index++) {
        const previous = index - rowLength;
        output[index] = bytes[raw + index - start] + paethPredictor(output[index - stride], output[previous], output[previous - stride]);
      }
    } else {
      throw new Error("Invalid PNG predictor row type");
    }
  }
  return output;
}

function paethPredictor(left, up, upperLeft) {
  const estimate = left + up - upperLeft;
  const leftDistance = Math.abs(estimate - left);
  const upDistance = Math.abs(estimate - up);
  const upperLeftDistance = Math.abs(estimate - upperLeft);
  if (leftDistance <= upDistance && leftDistance <= upperLeftDistance) {
    return left;
  }
  return upDistance <= upperLeftDistance ? up : upperLeft;
}

function decodeImageComponent(value, low, high) {
  if (typeof low !== "number" || typeof high !== "number") {
    return value;
  }
  return colorComponent(low + (value / 255) * (high - low));
}

function parseToUnicodeCMap(source, maxEntries = DEFAULT_SECURITY_LIMITS.maxCMapEntries) {
  const map = new Map();
  const bfcharPattern = /beginbfchar([\s\S]*?)endbfchar/g;
  let match;
  while ((match = bfcharPattern.exec(source))) {
    const pairs = Array.from(match[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g));
    for (const pair of pairs) {
      if (map.size >= maxEntries) return map;
      map.set(pair[1].toUpperCase(), hexToUnicode(pair[2]));
    }
  }
  const bfrangePattern = /beginbfrange([\s\S]*?)endbfrange/g;
  while ((match = bfrangePattern.exec(source))) {
    const ranges = Array.from(match[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>/g));
    for (const range of ranges) {
      const start = parseInt(range[1], 16);
      const end = parseInt(range[2], 16);
      const target = hexToUnicode(range[3]);
      const width = range[1].length;
      for (let code = start; code <= end && code - start < 512; code += 1) {
        if (map.size >= maxEntries) return map;
        map.set(code.toString(16).toUpperCase().padStart(width, "0"), incrementUnicodeString(target, code - start));
      }
    }
    const arrayRanges = Array.from(match[1].matchAll(/<([0-9a-fA-F]+)>\s*<([0-9a-fA-F]+)>\s*\[([^\]]+)\]/g));
    for (const range of arrayRanges) {
      const start = parseInt(range[1], 16);
      const end = parseInt(range[2], 16);
      const width = range[1].length;
      const targets = Array.from(range[3].matchAll(/<([0-9a-fA-F]+)>/g)).map((target) => target[1]);
      for (let offset = 0; offset < targets.length && start + offset <= end; offset += 1) {
        if (map.size >= maxEntries) return map;
        map.set((start + offset).toString(16).toUpperCase().padStart(width, "0"), hexToUnicode(targets[offset]));
      }
    }
  }
  return map;
}

function hexToUnicode(hex) {
  const chars = [];
  for (let index = 0; index < hex.length; index += 4) {
    chars.push(String.fromCharCode(parseInt(hex.slice(index, index + 4), 16)));
  }
  return chars.join("");
}

function incrementUnicodeString(text, offset) {
  if (!offset) {
    return text;
  }
  const chars = Array.from(text);
  const last = chars.pop() || "";
  const codePoint = last.codePointAt(0);
  if (!Number.isFinite(codePoint)) {
    return text;
  }
  return `${chars.join("")}${String.fromCodePoint(codePoint + offset)}`;
}

function textTokenToBytes(value) {
  if (value?.hex) {
    return Array.from(hexStringToBytes(value.hex));
  }
  if (value?.string) {
    return Array.from(value.string).map((char) => char.charCodeAt(0) & 0xff);
  }
  return [];
}

function widgetString(value) {
  const bytes = textTokenToBytes(value).slice(0, 8192);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder("utf-16be").decode(Uint8Array.from(bytes.slice(2)));
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return new TextDecoder().decode(Uint8Array.from(bytes.slice(3)));
  return decodeWinAnsi(bytes);
}

function hexStringToBytes(value) {
  const hex = value.length % 2 ? `${value}0` : value;
  const bytes = new Uint8Array(hex.length / 2);
  for (let index = 0; index < hex.length; index += 2) {
    bytes[index / 2] = parseInt(hex.slice(index, index + 2), 16) || 0;
  }
  return bytes;
}

function decodeWithCMap(bytes, cmap) {
  const hex = bytes.map((byte) => byte.toString(16).toUpperCase().padStart(2, "0")).join("");
  const widths = Array.from(new Set(Array.from(cmap.keys()).map((key) => key.length))).sort((left, right) => right - left);
  let output = "";
  let index = 0;
  while (index < hex.length) {
    let matched = false;
    for (const width of widths) {
      const key = hex.slice(index, index + width);
      if (cmap.has(key)) {
        output += cmap.get(key);
        index += width;
        matched = true;
        break;
      }
    }
    if (!matched) {
      output += decodeWinAnsi([parseInt(hex.slice(index, index + 2), 16)]);
      index += 2;
    }
  }
  return output;
}

function decodeGlyphRun(bytes, font) {
  if (!bytes.length) {
    return [];
  }
  if (!font) {
    return bytes.map((byte) => {
      const text = decodeWinAnsi([byte]);
      return { code: byte, byteWidth: 1, glyphName: standardGlyphName(byte), text, paint: text, width: null };
    });
  }
  const glyphs = [];
  const codeByteWidths = font.codeByteWidths?.length ? font.codeByteWidths : font.isCidFont ? [2] : [1];
  for (let index = 0; index < bytes.length;) {
    const match = matchMappedGlyph(bytes, index, codeByteWidths, font);
    if (match) {
      glyphs.push(match.glyph);
      index += match.byteWidth;
      continue;
    }
    const byteWidth = font.isCidFont && index + 1 < bytes.length ? 2 : 1;
    const codeBytes = bytes.slice(index, index + byteWidth);
    const code = codeFromBytes(codeBytes);
    const text = font.isCidFont ? String.fromCharCode(code) : decodeWinAnsi([codeBytes[0]]);
    glyphs.push({
      code,
      byteWidth,
      glyphName: font.codeToGlyphName?.get(code) || standardGlyphName(code),
      text,
      paint: font.paintCodes?.get(code) ?? text,
      width: fontWidth(font, code),
    });
    index += byteWidth;
  }
  return glyphs;
}

function matchMappedGlyph(bytes, index, codeByteWidths, font) {
  if (!font.glyphMaps) {
    return null;
  }
  for (const byteWidth of codeByteWidths) {
    if (index + byteWidth > bytes.length) {
      continue;
    }
    let code = 0;
    for (let offset = 0; offset < byteWidth; offset++) code = code * 256 + bytes[index + offset];
    const text = font.glyphMaps.get(byteWidth)?.get(code);
    if (text === undefined) {
      continue;
    }
    return {
      byteWidth,
      glyph: {
        code,
        byteWidth,
        glyphName: font.codeToGlyphName?.get(code) || standardGlyphName(code),
        text,
        paint: font.paintCodes?.get(code) ?? text,
        width: fontWidth(font, code),
      },
    };
  }
  return null;
}

function numericGlyphMaps(cmap) {
  if (!cmap?.size) return null;
  const maps = new Map();
  for (const [hex, text] of cmap) {
    const width = hex.length / 2;
    if (!Number.isInteger(width) || width < 1 || width > 4) continue;
    if (!maps.has(width)) maps.set(width, new Map());
    maps.get(width).set(parseInt(hex, 16), text);
  }
  return maps;
}

function codeFromBytes(bytes) {
  return bytes.reduce((code, byte) => (code << 8) | byte, 0);
}

function fontWidth(font, code) {
  if (!Number.isFinite(code)) {
    return null;
  }
  if (font.widths?.has(code)) {
    return font.widths.get(code);
  }
  if (font.widths?.size > 0) {
    return Number.isFinite(font.defaultWidth) ? font.defaultWidth : null;
  }
  return null;
}

function decodeWinAnsi(bytes) {
  return bytes.map((byte) => WIN_ANSI.get(byte) || String.fromCharCode(byte)).join("");
}

function multiplyMatrix(left, right) {
  return [
    left[0] * right[0] + left[2] * right[1],
    left[1] * right[0] + left[3] * right[1],
    left[0] * right[2] + left[2] * right[3],
    left[1] * right[2] + left[3] * right[3],
    left[0] * right[4] + left[2] * right[5] + left[4],
    left[1] * right[4] + left[3] * right[5] + left[5],
  ];
}

function transformPoint(matrix, x, y) {
  return [matrix[0] * x + matrix[2] * y + matrix[4], matrix[1] * x + matrix[3] * y + matrix[5]];
}

function clipPolygon(vertices, distance) {
  const clipped = [];
  for (let index = 0; index < vertices.length; index++) {
    const current = vertices[index], next = vertices[(index + 1) % vertices.length];
    const a = distance(current), b = distance(next);
    if (a >= 0) clipped.push(current);
    if ((a < 0) !== (b < 0)) {
      const t = a / (a - b);
      clipped.push({ x: current.x + t * (next.x - current.x), y: current.y + t * (next.y - current.y) });
    }
  }
  return clipped;
}

function softMaskKey(mask) {
  return `${mask.dictionary.G?.ref || "direct"}:${mask.dictionary.S}:${mask.ctm.join(",")}`;
}

async function pdfColorFunction(pdf, reference, checkpoint, charge, budget, inputCount, visited = new Set(), depth = 0) {
  checkpoint();
  if (depth > 8) return null;
  const dictionary = pdf.resolve(reference);
  if (!dictionary || visited.has(dictionary)) return null;
  const next = new Set(visited);
  next.add(dictionary);
  if (Array.isArray(dictionary)) {
    const functions = [];
    for (const item of dictionary) functions.push(await pdfColorFunction(pdf, item, checkpoint, charge, budget, inputCount, next, depth + 1));
    return functions.every(Boolean) ? (input) => functions.flatMap((fn) => fn(input)) : null;
  }
  const domain = pdf.resolve(dictionary.Domain) || [0, 1];
  const validPairs = (values) => Array.isArray(values) && values.length > 0 && values.length % 2 === 0 &&
    values.every((value, index) => Number.isFinite(value) && (index % 2 === 0 || values[index - 1] <= value));
  if (!validPairs(domain) || domain.length > (dictionary.FunctionType === 0 ? 64 : 32)) return null;
  const inputs = domain.length / 2;
  if (inputCount !== undefined && inputs !== inputCount) return null;
  const bounded = (input) => {
    const values = Array.isArray(input) ? input : [input];
    if (values.length !== inputs || !values.every(Number.isFinite)) throw new Error("Invalid PDF color function input");
    return values.map((value, index) => Math.min(domain[index * 2 + 1], Math.max(domain[index * 2], value)));
  };
  if ([2, 3].includes(dictionary.FunctionType) && inputs !== 1) return null;
  if (dictionary.FunctionType === 2) {
    const start = pdf.resolve(dictionary.C0) || [0];
    const end = pdf.resolve(dictionary.C1) || [1];
    const range = pdf.resolve(dictionary.Range);
    if (start.length !== end.length || !start.length || !Number.isFinite(dictionary.N) || dictionary.N <= 0 ||
        !start.every(Number.isFinite) || !end.every(Number.isFinite) ||
        range && (!validPairs(range) || range.length !== start.length * 2)) return null;
    return (input) => {
      const [value] = bounded(input);
      const weight = value ** dictionary.N;
      return start.map((value, index) => {
        const output = value + weight * (end[index] - value);
        return range ? Math.max(range[index * 2], Math.min(range[index * 2 + 1], output)) : output;
      });
    };
  }
  if (dictionary.FunctionType === 3) {
    const bounds = [domain[0], ...(pdf.resolve(dictionary.Bounds) || []), domain[1]];
    const encode = pdf.resolve(dictionary.Encode);
    const parts = pdf.resolve(dictionary.Functions);
    if (!Array.isArray(parts) || !parts.length || !Array.isArray(encode) || encode.length !== parts.length * 2 ||
        !encode.every(Number.isFinite) || bounds.length !== parts.length + 1 ||
        bounds.some((bound, index) => !Number.isFinite(bound) || index && bound < bounds[index - 1])) return null;
    const functions = [];
    for (const item of parts) functions.push(await pdfColorFunction(pdf, item, checkpoint, charge, budget, 1, next, depth + 1));
    if (functions.some((fn) => !fn)) return null;
    return (input) => {
      const [value] = bounded(input);
      let index = 0;
      while (index < parts.length - 1 && value >= bounds[index + 1]) index += 1;
      const width = bounds[index + 1] - bounds[index];
      const fraction = width > 0 ? (value - bounds[index]) / width : 0;
      return functions[index](encode[index * 2] + fraction * (encode[index * 2 + 1] - encode[index * 2]));
    };
  }
  const range = pdf.resolve(dictionary.Range);
  if (!validPairs(range) || range.length > 32) return null;
  const outputCount = range.length / 2;
  const stream = pdf.objectFor(reference)?.stream;
  if (!stream) return null;
  const clampOutput = (value, index) => Math.min(range[index * 2 + 1], Math.max(range[index * 2], value));
  if (dictionary.FunctionType === 4) {
    const bytes = await pdf.decodeStream(stream.bytes, dictionary, 8192, budget);
    const calculate = compileColorCalculator(bytesToBinaryString(bytes), outputCount, charge);
    return calculate ? (input) => calculate(bounded(input)).map(clampOutput) : null;
  }
  const sizes = pdf.resolve(dictionary.Size);
  if (dictionary.FunctionType !== 0 || dictionary.Order && dictionary.Order !== 1 ||
      !Array.isArray(sizes) || sizes.length !== inputs ||
      !sizes.every((value) => Number.isSafeInteger(value) && value >= 1) ||
      ![1, 2, 4, 8, 12, 16, 24, 32].includes(dictionary.BitsPerSample)) return null;
  const varying = [];
  const steps = [];
  let samplesCount = 1;
  for (const [axis, size] of sizes.entries()) {
    if (size > 1) varying.push(axis);
    steps.push(samplesCount);
    samplesCount *= size;
  }
  if (varying.length > 8) return null;
  const bits = dictionary.BitsPerSample;
  const expected = Math.ceil(samplesCount * outputCount * bits / 8);
  pdf.limit("Sampled color function bytes", expected, pdf.limits.maxDecodedStreamBytes);
  const samples = await pdf.decodeStream(stream.bytes, dictionary, pdf.limits.maxDecodedStreamBytes, budget);
  if (samples.length < expected) throw new Error("Truncated sampled PDF color function");
  const encode = pdf.resolve(dictionary.Encode) || sizes.flatMap((size) => [0, size - 1]);
  const decode = pdf.resolve(dictionary.Decode) || range;
  if (encode.length !== inputs * 2 || decode.length !== range.length || !encode.every(Number.isFinite) ||
      !decode.every(Number.isFinite)) return null;
  const maxSample = 2 ** bits - 1;
  const read = (index, component) => {
    const bit = (index * outputCount + component) * bits;
    const start = Math.floor(bit / 8), end = Math.ceil((bit + bits) / 8);
    let value = 0;
    for (let offset = start; offset < end; offset++) value = value * 256 + samples[offset];
    const sample = Math.floor(value / 2 ** (end * 8 - bit - bits)) % (maxSample + 1);
    return decode[component * 2] + (sample / maxSample) * (decode[component * 2 + 1] - decode[component * 2]);
  };
  if (!varying.length) {
    const constant = Array.from({ length: outputCount }, (_, component) => clampOutput(read(0, component), component));
    return () => {
      charge();
      return constant;
    };
  }
  return (input) => {
    const values = Array.isArray(input) ? input : [input];
    if (values.length !== inputs || !values.every(Number.isFinite)) {
      throw new Error("Invalid PDF sampled color function input");
    }
    const positions = varying.map((index) => {
      const low = domain[index * 2], high = domain[index * 2 + 1];
      const value = Math.min(high, Math.max(low, values[index]));
      const fraction = high > low ? (value - low) / (high - low) : 0;
      return Math.min(sizes[index] - 1, Math.max(0, encode[index * 2] +
        fraction * (encode[index * 2 + 1] - encode[index * 2])));
    });
    const output = Array(outputCount).fill(0);
    const interpolate = (axis, sample, weight) => {
      if (!weight) return;
      if (axis === varying.length) {
        charge();
        for (let component = 0; component < outputCount; component++) output[component] += read(sample, component) * weight;
        return;
      }
      const lower = Math.floor(positions[axis]), delta = positions[axis] - lower;
      const stride = steps[varying[axis]];
      interpolate(axis + 1, sample + lower * stride, weight * (1 - delta));
      if (delta) interpolate(axis + 1, sample + (lower + 1) * stride, weight * delta);
    };
    interpolate(0, 0, 1);
    return output.map(clampOutput);
  };
}

function colorFromOperands(operator, operands) {
  if (operator === "g" || operator === "G") {
    const value = Math.round((Number(operands[0]) || 0) * 255);
    return `rgb(${value}, ${value}, ${value})`;
  }
  const [red, green, blue] = operands.slice(-3).map((value) => Math.round((Number(value) || 0) * 255));
  return `rgb(${red}, ${green}, ${blue})`;
}

function colorFromColorSpace(colorSpace, operands) {
  return cssColor(rgbFromColorSpace(colorSpace, operands));
}

function cssColor(rgb) {
  return !rgb ? null : rgb[3] === 0 ? "transparent" : `rgb(${rgb[0]}, ${rgb[1]}, ${rgb[2]})`;
}

function rgbFromColorSpace(colorSpace, operands) {
  const components = operands.filter((operand) => typeof operand === "number");
  const name = Array.isArray(colorSpace) ? colorSpace[0] : colorSpace;
  if (name === "DeviceGray") {
    const value = colorComponent(components[0]);
    return [value, value, value];
  }
  if (name === "DeviceCMYK") {
    const [cyan, magenta, yellow, black] = components.map((value) => clamp01(value));
    const red = colorComponent((1 - cyan) * (1 - black));
    const green = colorComponent((1 - magenta) * (1 - black));
    const blue = colorComponent((1 - yellow) * (1 - black));
    return [red, green, blue];
  }
  if (name !== "DeviceRGB") return null;
  const [red, green, blue] = components.slice(-3).map(colorComponent);
  return [red || 0, green || 0, blue || 0];
}

function colorSpaceLabel(colorSpace) {
  if (Array.isArray(colorSpace)) {
    const name = colorSpace[0];
    if (name === "ICCBased") {
      return `ICCBased(${Number(colorSpace[1]?.N) || "unknown"})`;
    }
    if (name === "Indexed" || name === "I") {
      return `Indexed(${colorSpaceLabel(colorSpace[1])})`;
    }
    return name || "unknown";
  }
  return colorSpace || "unknown";
}

function colorComponent(value) {
  return Math.round(clamp01(value) * 255);
}

function clamp01(value) {
  return Math.min(1, Math.max(0, Number(value) || 0));
}

function securityLimits(overrides = {}) {
  const limits = { ...DEFAULT_SECURITY_LIMITS };
  for (const [key, value] of Object.entries(overrides || {})) {
    if (key in limits && Number.isFinite(Number(value)) && Number(value) > 0) {
      limits[key] = Number(value);
    }
  }
  return Object.freeze(limits);
}

function assertNotAborted(signal) {
  if (signal?.aborted) {
    throw signal.reason instanceof Error ? signal.reason : new Error("PDF operation aborted");
  }
}

class PdfLimitError extends Error {}

function assertWithinLimit(name, value, maximum) {
  if (Number.isFinite(maximum) && value > maximum) {
    throw new PdfLimitError(`PDF limit exceeded: ${name} ${value} > ${maximum}`);
  }
}

function canvasFontFor(font, fontSize) {
  return `${fontStyleFor(font)} ${fontWeightFor(font)} ${fontSize}px ${fontFamilyFor(font)}`;
}

function fontStyleFor(font) {
  const base = normalizedFontName(font);
  return base.includes("italic") || base.includes("oblique") ? "italic" : "normal";
}

function fontWeightFor(font) {
  const base = normalizedFontName(font);
  if (base.includes("black") || base.includes("heavy")) {
    return "900";
  }
  if (base.includes("semibold") || base.includes("demibold")) {
    return "600";
  }
  if (base.includes("bold")) {
    return "700";
  }
  if (base.includes("medium")) {
    return "500";
  }
  if (base.includes("light")) {
    return "300";
  }
  return "400";
}

function fontFamilyFor(font) {
  if (font?.embeddedFontLoaded && font.embeddedFontFamily) {
    return quoteCssFontFamily(font.embeddedFontFamily);
  }
  const base = normalizedFontName(font);
  if (base.includes("lora")) {
    return "Lora, Georgia, Times New Roman, serif";
  }
  if (base.includes("merriweather")) {
    return "Merriweather, Georgia, Times New Roman, serif";
  }
  if (base.includes("satyr") || base.includes("faunus") || base.includes("crimson")) {
    return "Georgia, Times New Roman, serif";
  }
  if (base.includes("poppins")) {
    return "Poppins, Avenir Next, Helvetica Neue, Arial, sans-serif";
  }
  if (base.includes("roboto")) {
    return base.includes("mono") ? "Roboto Mono, ui-monospace, monospace" : "Roboto, Helvetica Neue, Arial, sans-serif";
  }
  if (base.includes("courier") || base.includes("mono")) {
    return "Courier New, ui-monospace, monospace";
  }
  if (base.includes("times")) {
    return "Times New Roman, Times, serif";
  }
  if (base.includes("serif") || base.includes("georgia") || base.includes("mincho")) {
    return "Georgia, Times New Roman, serif";
  }
  if (base.includes("arial")) {
    return "Arial, Helvetica, sans-serif";
  }
  return "Arial, Helvetica, sans-serif";
}

function quoteCssFontFamily(value) {
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, "\\\"")}"`;
}

function embeddedFontEntry(descriptor) {
  if (!descriptor) {
    return null;
  }
  if (descriptor.FontFile2) {
    return { ref: descriptor.FontFile2, format: "truetype" };
  }
  if (descriptor.FontFile3) {
    return { ref: descriptor.FontFile3, format: descriptor.Subtype || "fontfile3" };
  }
  if (descriptor.FontFile) {
    return { ref: descriptor.FontFile, format: "type1" };
  }
  return null;
}

async function installEmbeddedBrowserFont(pdf, embedded, metrics, toUnicode, font, descendantFont, budget) {
  if (!embedded?.bytes || embedded.loaded || !["Type1C", "CIDFontType0C", "truetype"].includes(embedded.format)) {
    return;
  }
  const fontSet = globalThis.fonts ?? globalThis.document?.fonts;
  if (!fontSet || typeof FontFace === "undefined") {
    if (typeof process !== "undefined" && process.versions?.node) return;
    embedded.error = "Browser font installation is unavailable";
    return;
  }
  if (embedded.format === "CIDFontType0C" && (!metrics.isCidFont || font.Encoding !== "Identity-H")) {
    embedded.error = `Unsupported CID CFF encoding ${String(font.Encoding || "unknown")}`;
    return;
  }
  try {
    const mappings = embedded.format === "truetype" ?
      await trueTypeGlyphMapping(pdf, embedded.outlineFont, font, descendantFont, metrics, budget) :
      cffGlyphMapping(embedded.outlineFont, metrics);
    embedded.outlineGids = mappings;
    const { cmap, paintCodes } = browserGlyphMapping(mappings, toUnicode, metrics);
    const fontBytes = embedded.format === "truetype"
      ? buildOpenTypeTrueTypeFont(embedded.outlineFont, cmap, embedded.family)
      : buildOpenTypeCffFont(embedded.bytes, embedded.outlineFont, metrics, cmap, embedded.family);
    const fontFace = new FontFace(embedded.family, fontBytes.buffer.slice(fontBytes.byteOffset, fontBytes.byteOffset + fontBytes.byteLength), {
      weight: fontWeightFor({ baseFont: font.BaseFont }),
      style: fontStyleFor({ baseFont: font.BaseFont }),
    });
    await fontFace.load();
    pdf.checkpoint();
    fontSet.add(fontFace);
    pdf.fontFaces.push([fontSet, fontFace]);
    embedded.loaded = true;
    embedded.paintCodes = paintCodes;
    embedded.error = null;
  } catch (error) {
    if (error.name === "AbortError" || error instanceof PdfLimitError) throw error;
    embedded.error = `Could not install embedded ${embedded.format} font: ${error.message}`;
  }
}

async function trueTypeGlyphMapping(pdf, outlineFont, font, descendantFont, metrics, budget) {
  if (!outlineFont) throw new Error("Missing TrueType outlines");
  const mapping = new Map();
  const set = (code, glyph) => {
    if (Number.isInteger(glyph) && glyph > 0 && glyph < outlineFont.glyphCount) mapping.set(code, glyph);
  };
  if (metrics.isCidFont) {
    if (pdf.resolve(font.Encoding) !== "Identity-H") throw new Error("Unsupported CID TrueType encoding");
    const ref = descendantFont?.CIDToGIDMap;
    if (ref === undefined || pdf.resolve(ref) === "Identity") {
      for (let glyph = 1; glyph < outlineFont.glyphCount; glyph++) set(glyph, glyph);
    } else {
      const object = pdf.objectFor(ref);
      if (!object?.stream) throw new Error("Invalid CIDToGIDMap stream");
      const bytes = await pdf.decodeStream(object.stream.bytes, object.value, 131072, budget);
      if (bytes.length % 2) throw new Error("Invalid CIDToGIDMap length");
      for (let offset = 0; offset < bytes.length; offset += 2) set(offset / 2, readUint16(bytes, offset));
    }
  } else {
    for (let code = 0; code < 256; code++) {
      const unicode = unicodeForGlyphName(metrics.codeToGlyphName?.get(code)) ?? decodeWinAnsi([code]).codePointAt(0);
      set(code, outlineFont.cmap.get(unicode) || outlineFont.cmap.get(code) || outlineFont.cmap.get(0xf000 + code));
    }
  }
  return mapping;
}

function browserGlyphMapping(mapping, toUnicode, metrics) {
  const cmap = new Map(), paintCodes = new Map(), unsupported = [];
  for (const [code, glyph] of mapping) {
    const hex = code.toString(16).toUpperCase().padStart(metrics.isCidFont ? 4 : 2, "0");
    const text = toUnicode?.get(hex);
    const chars = text ? Array.from(text) : [];
    const unicode = chars.length === 1 ? chars[0].codePointAt(0) :
      metrics.isCidFont ? null : unicodeForGlyphName(metrics.codeToGlyphName?.get(code)) ?? decodeWinAnsi([code]).codePointAt(0);
    if (unicode === null || unicode < 32 || (unicode >= 0x7f && unicode <= 0x9f) ||
        (unicode >= 0x202a && unicode <= 0x202e) || (unicode >= 0x2066 && unicode <= 0x2069) ||
        (cmap.has(unicode) && cmap.get(unicode) !== glyph)) {
      unsupported.push([code, glyph]);
    } else {
      cmap.set(unicode, glyph);
      paintCodes.set(code, String.fromCodePoint(unicode));
    }
  }
  let slot = 0xe000;
  for (const [code, glyph] of unsupported) {
    while (cmap.has(slot) || slot === 0xf900) slot = slot === 0xf900 ? 0xf0000 : slot + 1;
    cmap.set(slot, glyph);
    paintCodes.set(code, String.fromCodePoint(slot++));
  }
  if (!cmap.size) throw new Error("No usable glyph mappings in embedded font");
  return { cmap, paintCodes };
}

function buildOpenTypeTrueTypeFont(outlineFont, cmap, family) {
  const tables = new Map();
  for (const [tag, table] of outlineFont.tables) {
    if (table.offset + table.length > outlineFont.bytes.length) throw new Error(`Invalid TrueType table ${tag}`);
    if (tag !== "cmap" && tag !== "name" && tag !== "OS/2") {
      const bytes = outlineFont.bytes.slice(table.offset, table.offset + table.length);
      if (tag === "head") writeUint32(bytes, 8, 0);
      tables.set(tag, bytes);
    }
  }
  for (const tag of ["head", "hhea", "hmtx", "maxp", "glyf", "loca"]) {
    if (!tables.has(tag)) throw new Error(`Missing TrueType table ${tag}`);
  }
  tables.set("cmap", buildCmapTable(cmap));
  tables.set("name", buildNameTable(family));
  tables.set("OS/2", buildOs2Table(cmap));
  if (!tables.has("post")) tables.set("post", buildPostTable());
  return buildSfnt("\x00\x01\x00\x00", tables);
}

function buildOpenTypeCffFont(cffBytes, cffFont, metrics, cmap, family) {
  const glyphCount = cffFont.charStrings.length;
  const widths = cffGlyphWidths(cffFont, metrics);
  const tables = new Map([
    ["CFF ", cffBytes],
    ["OS/2", buildOs2Table(cmap)],
    ["cmap", buildCmapTable(cmap)],
    ["head", buildHeadTable()],
    ["hhea", buildHheaTable(glyphCount, widths)],
    ["hmtx", buildHmtxTable(widths)],
    ["maxp", buildMaxpTable(glyphCount)],
    ["name", buildNameTable(family)],
    ["post", buildPostTable()],
  ]);
  return buildSfnt("OTTO", tables);
}

function cffGlyphMapping(cffFont, metrics) {
  if (!cffFont) throw new Error("Missing CFF outlines");
  const map = new Map();
  if (cffFont.cidKeyed) {
    return new Map([...cffFont.cidToGlyph].filter(([, glyph]) => glyph > 0));
  }
  for (const [code, glyphName] of metrics.codeToGlyphName || []) {
    const glyphIndex = cffFont.nameToGlyph.get(glyphName);
    if (glyphIndex > 0) map.set(code, glyphIndex);
  }
  return map;
}

function unicodeForPdfCode(code, toUnicode) {
  if (!toUnicode?.size) {
    return null;
  }
  const width = code > 0xff ? 4 : 2;
  const text = toUnicode.get(code.toString(16).toUpperCase().padStart(width, "0"));
  const chars = text ? Array.from(text) : [];
  return chars.length === 1 ? chars[0].codePointAt(0) : null;
}

function unicodeForGlyphName(name) {
  if (!name) {
    return null;
  }
  if (name.length === 1) {
    return name.codePointAt(0);
  }
  const digit = ["zero", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine"].indexOf(name);
  return digit >= 0 ? 48 + digit : null;
}

function cffGlyphWidths(cffFont, metrics) {
  const widths = new Array(cffFont.charStrings.length).fill(Number.isFinite(metrics.defaultWidth) ? metrics.defaultWidth : 500);
  if (cffFont.cidKeyed) {
    for (const [cid, glyphIndex] of cffFont.cidToGlyph) {
      widths[glyphIndex] = metrics.widths.get(cid) ?? widths[glyphIndex];
    }
  }
  for (const [code, glyphName] of metrics.codeToGlyphName || []) {
    const glyphIndex = cffFont.nameToGlyph.get(glyphName);
    if (Number.isFinite(glyphIndex)) {
      widths[glyphIndex] = metrics.widths.get(code) ?? widths[glyphIndex];
    }
  }
  widths[0] = widths[0] || 500;
  return widths.map((width) => Math.max(0, Math.min(0xffff, Math.round(width))));
}

function buildSfnt(version, tableMap) {
  const entries = Array.from(tableMap.entries()).sort(([left], [right]) => left.localeCompare(right));
  const tableCount = entries.length;
  const entrySelector = Math.floor(Math.log2(tableCount));
  const searchRange = 16 * (1 << entrySelector);
  const rangeShift = tableCount * 16 - searchRange;
  let offset = 12 + tableCount * 16;
  const records = [];
  const tableBytes = [];
  for (const [tag, bytes] of entries) {
    const data = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const padded = paddedTable(data);
    records.push({ tag, checksum: tableChecksum(padded), offset, length: data.length });
    tableBytes.push(padded);
    offset += padded.length;
  }
  const output = new Uint8Array(offset);
  const writer = new BinaryWriter(output);
  writer.tag(version);
  writer.uint16(tableCount);
  writer.uint16(searchRange);
  writer.uint16(entrySelector);
  writer.uint16(rangeShift);
  for (const record of records) {
    writer.tag(record.tag);
    writer.uint32(record.checksum);
    writer.uint32(record.offset);
    writer.uint32(record.length);
  }
  for (const table of tableBytes) {
    output.set(table, writer.offset);
    writer.offset += table.length;
  }
  const headRecord = records.find((record) => record.tag === "head");
  writeUint32(output, headRecord.offset + 8, (0xb1b0afba - tableChecksum(output)) >>> 0);
  return output;
}

function paddedTable(bytes) {
  const padded = new Uint8Array(Math.ceil(bytes.length / 4) * 4);
  padded.set(bytes);
  return padded;
}

function tableChecksum(bytes) {
  let sum = 0;
  for (let offset = 0; offset < bytes.length; offset += 4) {
    sum = (sum + readUint32(bytes, offset)) >>> 0;
  }
  return sum;
}

function buildCmapTable(map) {
  const codes = Array.from(map.keys()).sort((left, right) => left - right);
  if (codes.at(-1) >= 0xffff || codes.length > 8188) {
    const groups = [];
    for (const code of codes) {
      const glyph = map.get(code), last = groups.at(-1);
      if (last && code === last[1] + 1 && glyph === last[2] + code - last[0]) last[1] = code;
      else groups.push([code, code, glyph]);
    }
    const length = 16 + 12 * groups.length;
    const bytes = new Uint8Array(12 + length);
    const writer = new BinaryWriter(bytes);
    writer.uint16(0); writer.uint16(1); writer.uint16(3); writer.uint16(10); writer.uint32(12);
    writer.uint16(12); writer.uint16(0); writer.uint32(length); writer.uint32(0); writer.uint32(groups.length);
    for (const group of groups) for (const field of group) writer.uint32(field);
    return bytes;
  }
  const segCount = codes.length + 1;
  const entrySelector = Math.floor(Math.log2(segCount));
  const searchRange = 2 * (1 << entrySelector);
  const rangeShift = segCount * 2 - searchRange;
  const length = 16 + segCount * 8;
  const bytes = new Uint8Array(12 + length);
  const writer = new BinaryWriter(bytes);
  writer.uint16(0);
  writer.uint16(1);
  writer.uint16(3);
  writer.uint16(1);
  writer.uint32(12);
  writer.uint16(4);
  writer.uint16(length);
  writer.uint16(0);
  writer.uint16(segCount * 2);
  writer.uint16(searchRange);
  writer.uint16(entrySelector);
  writer.uint16(rangeShift);
  for (const code of codes) writer.uint16(code);
  writer.uint16(0xffff);
  writer.uint16(0);
  for (const code of codes) writer.uint16(code);
  writer.uint16(0xffff);
  for (const code of codes) writer.int16(((map.get(code) - code) & 0xffff) << 16 >> 16);
  writer.int16(1);
  for (let index = 0; index < segCount; index += 1) writer.uint16(0);
  return bytes;
}

function buildHeadTable() {
  const writer = new BinaryWriter(new Uint8Array(54));
  writer.fixed(1);
  writer.fixed(1);
  writer.uint32(0);
  writer.uint32(0x5f0f3cf5);
  writer.uint16(0);
  writer.uint16(1000);
  writer.longDateTime(0);
  writer.longDateTime(0);
  writer.int16(-1000);
  writer.int16(-500);
  writer.int16(2000);
  writer.int16(1200);
  writer.uint16(0);
  writer.uint16(8);
  writer.int16(2);
  writer.int16(0);
  writer.int16(0);
  return writer.bytes;
}

function buildHheaTable(glyphCount, widths) {
  const writer = new BinaryWriter(new Uint8Array(36));
  writer.fixed(1);
  writer.int16(800);
  writer.int16(-250);
  writer.int16(200);
  writer.uint16(Math.max(...widths, 500));
  writer.int16(0);
  writer.int16(0);
  writer.int16(Math.max(...widths, 500));
  writer.int16(1);
  writer.int16(0);
  writer.int16(0);
  for (let index = 0; index < 4; index += 1) writer.int16(0);
  writer.int16(0);
  writer.uint16(glyphCount);
  return writer.bytes;
}

function buildHmtxTable(widths) {
  const writer = new BinaryWriter(new Uint8Array(widths.length * 4));
  for (const width of widths) {
    writer.uint16(width);
    writer.int16(0);
  }
  return writer.bytes;
}

function buildMaxpTable(glyphCount) {
  const writer = new BinaryWriter(new Uint8Array(6));
  writer.uint32(0x00005000);
  writer.uint16(glyphCount);
  return writer.bytes;
}

function buildNameTable(family) {
  const records = [1, 2, 4, 6].map((id) => ({ id, text: id === 2 ? "Regular" : family.replace(/[^A-Za-z0-9-]/g, "") }));
  const strings = records.map((record) => utf16Be(record.text));
  const stringOffset = 6 + records.length * 12;
  const length = stringOffset + strings.reduce((sum, bytes) => sum + bytes.length, 0);
  const writer = new BinaryWriter(new Uint8Array(length));
  writer.uint16(0);
  writer.uint16(records.length);
  writer.uint16(stringOffset);
  let offset = 0;
  records.forEach((record, index) => {
    writer.uint16(3);
    writer.uint16(1);
    writer.uint16(0x0409);
    writer.uint16(record.id);
    writer.uint16(strings[index].length);
    writer.uint16(offset);
    offset += strings[index].length;
  });
  for (const bytes of strings) {
    writer.bytes.set(bytes, writer.offset);
    writer.offset += bytes.length;
  }
  return writer.bytes;
}

function utf16Be(text) {
  const bytes = new Uint8Array(text.length * 2);
  for (let index = 0; index < text.length; index += 1) {
    writeUint16(bytes, index * 2, text.charCodeAt(index));
  }
  return bytes;
}

function buildOs2Table(map) {
  const codes = Array.from(map.keys());
  const first = codes.length ? Math.min(0xffff, ...codes) : 0;
  const last = codes.length ? Math.min(0xffff, Math.max(...codes)) : 0;
  const writer = new BinaryWriter(new Uint8Array(96));
  writer.uint16(3);
  writer.int16(500);
  writer.uint16(400);
  writer.uint16(5);
  writer.uint16(0);
  for (let index = 0; index < 11; index += 1) writer.int16(0);
  writer.bytes.set(new Uint8Array(10), writer.offset); writer.offset += 10;
  writer.uint32(1);
  writer.uint32(0);
  writer.uint32(0);
  writer.uint32(0);
  writer.tag("PDFL");
  writer.uint16(0x0040);
  writer.uint16(first);
  writer.uint16(last);
  writer.int16(800);
  writer.int16(-250);
  writer.int16(200);
  writer.uint16(1000);
  writer.uint16(300);
  writer.uint32(0);
  writer.uint32(0);
  writer.int16(500);
  writer.int16(700);
  writer.uint16(0);
  writer.uint16(32);
  writer.uint16(1);
  return writer.bytes;
}

function buildPostTable() {
  const writer = new BinaryWriter(new Uint8Array(32));
  writer.fixed(3);
  writer.fixed(0);
  writer.int16(-100);
  writer.int16(50);
  writer.uint32(0);
  writer.uint32(0);
  writer.uint32(0);
  writer.uint32(0);
  writer.uint32(0);
  return writer.bytes;
}

function parseCffFont(bytes) {
  const headerSize = bytes[2] || 4;
  let offset = headerSize;
  const nameIndex = readCffIndex(bytes, offset); offset = nameIndex.end;
  const topIndex = readCffIndex(bytes, offset); offset = topIndex.end;
  const stringIndex = readCffIndex(bytes, offset); offset = stringIndex.end;
  const globalSubrIndex = readCffIndex(bytes, offset);
  const topDict = parseCffDict(topIndex.objects[0] || new Uint8Array());
  const charStringsOffset = topDict.CharStrings;
  if (!charStringsOffset) {
    return null;
  }
  const charStrings = readCffIndex(bytes, charStringsOffset).objects;
  const strings = stringIndex.objects.map((value) => bytesToBinaryString(value));
  const cidKeyed = Array.isArray(topDict.ROS);
  const charset = cidKeyed
    ? readCffCidCharset(bytes, topDict.charset, charStrings.length)
    : readCffCharset(bytes, topDict.charset || 0, charStrings.length, strings);
  let localSubrs = [];
  if (ENABLE_EXPERIMENTAL_OUTLINES && Array.isArray(topDict.Private)) {
    const privateOffset = topDict.Private[1];
    const privateSize = topDict.Private[0];
    const privateDict = parseCffDict(bytes.slice(privateOffset, privateOffset + privateSize));
    if (privateDict.Subrs) {
      localSubrs = readCffIndex(bytes, privateOffset + privateDict.Subrs).objects;
    }
  }
  return {
    kind: "cff",
    cidKeyed,
    cidToGlyph: cidKeyed ? new Map(charset.map((cid, index) => [cid, index])) : null,
    unitsPerEm: 1000,
    fontMatrix: cffFontMatrix(topDict.FontMatrix),
    charStrings,
    charset,
    nameToGlyph: cidKeyed ? new Map() : new Map(charset.map((name, index) => [name, index])),
    localSubrs,
    localSubrBias: cffSubrBias(localSubrs.length),
    globalSubrs: globalSubrIndex.objects,
    globalSubrBias: cffSubrBias(globalSubrIndex.objects.length),
    glyphCache: new Map(),
    browserInstallable: false,
    browserInstallableError: "Type1C/CFF outlines are rendered directly, not installed as browser fonts",
  };
}

function cffFontMatrix(value) {
  if (!Array.isArray(value) || value.length < 6 || !value.every(Number.isFinite)) {
    return [0.001, 0, 0, 0.001, 0, 0];
  }
  return value.slice(0, 6);
}

function readCffIndex(bytes, offset) {
  const count = readUint16(bytes, offset);
  offset += 2;
  if (!count) {
    return { objects: [], end: offset };
  }
  const offSize = bytes[offset++];
  const offsets = [];
  for (let index = 0; index <= count; index += 1) {
    let value = 0;
    for (let byteIndex = 0; byteIndex < offSize; byteIndex += 1) {
      value = (value << 8) | bytes[offset++];
    }
    offsets.push(value);
  }
  const dataStart = offset;
  const objects = [];
  for (let index = 0; index < count; index += 1) {
    objects.push(bytes.slice(dataStart + offsets[index] - 1, dataStart + offsets[index + 1] - 1));
  }
  return { objects, end: dataStart + offsets[count] - 1 };
}

function parseCffDict(bytes) {
  const dict = {};
  const stack = [];
  for (let index = 0; index < bytes.length;) {
    const byte = bytes[index++];
    if (byte <= 21) {
      const operator = byte === 12 ? `12 ${bytes[index++]}` : String(byte);
      assignCffDictOperator(dict, operator, stack.splice(0));
      continue;
    }
    const parsed = readCffNumber(bytes, index - 1);
    stack.push(parsed.value);
    index = parsed.offset;
  }
  return dict;
}

function assignCffDictOperator(dict, operator, operands) {
  const value = operands.length === 1 ? operands[0] : operands;
  if (operator === "12 7") dict.FontMatrix = operands;
  if (operator === "15") dict.charset = value;
  if (operator === "17") dict.CharStrings = value;
  if (operator === "18") dict.Private = operands;
  if (operator === "19") dict.Subrs = value;
  if (operator === "12 30") dict.ROS = operands;
}

function readCffNumber(bytes, offset) {
  const byte = bytes[offset++];
  if (byte >= 32 && byte <= 246) return { value: byte - 139, offset };
  if (byte >= 247 && byte <= 250) return { value: (byte - 247) * 256 + bytes[offset++] + 108, offset };
  if (byte >= 251 && byte <= 254) return { value: -(byte - 251) * 256 - bytes[offset++] - 108, offset };
  if (byte === 28) {
    const value = readInt16(bytes, offset);
    return { value, offset: offset + 2 };
  }
  if (byte === 29) {
    const value = readUint32(bytes, offset);
    return { value, offset: offset + 4 };
  }
  if (byte === 30) return readCffRealNumber(bytes, offset);
  return { value: 0, offset };
}

function readCffRealNumber(bytes, offset) {
  let value = "";
  while (offset < bytes.length) {
    const byte = bytes[offset++];
    for (const nibble of [byte >> 4, byte & 0x0f]) {
      if (nibble === 0x0f) {
        const number = Number(value);
        return { value: Number.isFinite(number) ? number : 0, offset };
      }
      value += cffRealNibble(nibble);
    }
  }
  const number = Number(value);
  return { value: Number.isFinite(number) ? number : 0, offset };
}

function cffRealNibble(nibble) {
  if (nibble <= 9) return String(nibble);
  if (nibble === 0x0a) return ".";
  if (nibble === 0x0b) return "E";
  if (nibble === 0x0c) return "E-";
  if (nibble === 0x0e) return "-";
  return "";
}

function readCffCharset(bytes, offset, glyphCount, strings) {
  if (offset === 0) {
    return CFF_ISO_ADOBE_CHARSET.slice(0, glyphCount);
  }
  const names = [".notdef"];
  const format = bytes[offset++];
  if (format === 0) {
    while (names.length < glyphCount) {
      names.push(cffString(readUint16(bytes, offset), strings));
      offset += 2;
    }
  } else if (format === 1 || format === 2) {
    while (names.length < glyphCount) {
      let sid = readUint16(bytes, offset); offset += 2;
      const left = format === 1 ? bytes[offset++] : readUint16(bytes, offset);
      if (format === 2) offset += 2;
      for (let index = 0; index <= left && names.length < glyphCount; index += 1) {
        names.push(cffString(sid + index, strings));
      }
    }
  }
  return names;
}

function readCffCidCharset(bytes, offset, glyphCount) {
  if (!Number.isInteger(offset) || offset <= 0 || offset >= bytes.length) {
    throw new Error("CID CFF charset is missing");
  }
  const cids = [0];
  const format = bytes[offset++];
  if (![0, 1, 2].includes(format)) throw new Error(`Unsupported CID CFF charset format ${format}`);
  while (cids.length < glyphCount) {
    const rangeBytes = format === 0 ? 2 : format === 1 ? 3 : 4;
    if (offset + rangeBytes > bytes.length) throw new Error("Truncated CID CFF charset");
    const first = readUint16(bytes, offset);
    offset += 2;
    const additional = format === 0 ? 0 : format === 1 ? bytes[offset++] : readUint16(bytes, offset);
    if (format === 2) offset += 2;
    if (first + additional > 0xffff || cids.length + additional + 1 > glyphCount) {
      throw new Error("Invalid CID CFF charset range");
    }
    for (let cid = first; cid <= first + additional; cid += 1) cids.push(cid);
  }
  return cids;
}

function cffString(sid, strings) {
  return CFF_STANDARD_STRINGS[sid] || strings[sid - 391] || `.sid${sid}`;
}

function cffSubrBias(count) {
  return count < 1240 ? 107 : count < 33900 ? 1131 : 32768;
}

function cffGlyphOutline(font, glyphIndex, charge) {
  if (!Number.isFinite(glyphIndex)) {
    return null;
  }
  if (font.glyphCache.has(glyphIndex)) return font.glyphCache.get(glyphIndex);
  const outline = parseType2CharString(font, glyphIndex, charge);
  if (font.glyphCache.size < 64) font.glyphCache.set(glyphIndex, outline);
  return outline;
}

function parseType2CharString(font, glyphIndex, charge) {
  const state = { x: 0, y: 0, stack: [], stems: 0, commands: [], charge, remaining: 8192, invalid: false };
  interpretType2Bytes(font, font.charStrings[glyphIndex], state, 0);
  return state.invalid ? null : { commands: state.commands };
}

function interpretType2Bytes(font, bytes, state, depth) {
  if (!bytes || depth > 10) {
    state.invalid = true;
    return;
  }
  for (let offset = 0; offset < bytes.length && !state.invalid;) {
    state.charge();
    if (--state.remaining < 0 || state.stack.length > 48) {
      state.invalid = true;
      return;
    }
    const byte = bytes[offset++];
    if (byte >= 32 || byte === 28 || byte === 255) {
      const parsed = readType2Number(bytes, offset - 1);
      state.stack.push(parsed.value);
      offset = parsed.offset;
      continue;
    }
    if (byte === 12) {
      interpretType2Escape(bytes[offset++], state);
      continue;
    }
    if (byte === 10 || byte === 29) {
      const operand = state.stack.pop();
      const subrs = byte === 10 ? font.localSubrs : font.globalSubrs;
      const bias = byte === 10 ? font.localSubrBias : font.globalSubrBias;
      interpretType2Bytes(font, subrs[operand + bias], state, depth + 1);
      continue;
    }
    if (byte === 11) return;
    offset = interpretType2Operator(byte, bytes, offset, state);
  }
}

function readType2Number(bytes, offset) {
  const byte = bytes[offset++];
  if (byte >= 32 && byte <= 246) return { value: byte - 139, offset };
  if (byte >= 247 && byte <= 250) return { value: (byte - 247) * 256 + bytes[offset++] + 108, offset };
  if (byte >= 251 && byte <= 254) return { value: -(byte - 251) * 256 - bytes[offset++] - 108, offset };
  if (byte === 28) return { value: readInt16(bytes, offset), offset: offset + 2 };
  if (byte === 255) return { value: readInt16(bytes, offset) + readUint16(bytes, offset + 2) / 65536, offset: offset + 4 };
  return { value: 0, offset };
}

function interpretType2Operator(operator, bytes, offset, state) {
  const stack = state.stack;
  if ([1, 3, 18, 23].includes(operator)) {
    state.stems += type2StemCount(stack);
    stack.length = 0;
    return offset;
  }
  if (operator === 19 || operator === 20) {
    state.stems += type2StemCount(stack);
    stack.length = 0;
    return offset + Math.ceil(state.stems / 8);
  }
  if (operator === 13) state.x += stack[0] || 0;
  if (operator === 4) moveType2(state, 0, stack.pop() || 0);
  else if (operator === 21) moveType2(state, stack.at(-2) || 0, stack.at(-1) || 0);
  else if (operator === 22) moveType2(state, stack.pop() || 0, 0);
  else if (operator === 5) type2LinePairs(state, stack);
  else if (operator === 6) type2AlternatingLines(state, stack, true);
  else if (operator === 7) type2AlternatingLines(state, stack, false);
  else if (operator === 8) type2CurveGroups(state, stack);
  else if (operator === 14) return bytes.length;
  else if (operator === 24) type2CurveLine(state, stack);
  else if (operator === 25) type2LineCurve(state, stack);
  else if (operator === 26) type2VVCurve(state, stack);
  else if (operator === 27) type2HHCurve(state, stack);
  else if (operator === 30) type2VHCurve(state, stack, false);
  else if (operator === 31) type2VHCurve(state, stack, true);
  stack.length = 0;
  return offset;
}

function type2StemCount(stack) {
  return Math.floor((stack.length % 2 ? stack.length - 1 : stack.length) / 2);
}

function interpretType2Escape(operator, state) {
  const values = state.stack;
  if (operator === 34 && values.length >= 7) {
    const [dx1, dx2, dy2, dx3, dx4, dx5, dx6] = values;
    curveType2(state, dx1, 0, dx2, dy2, dx3, 0);
    curveType2(state, dx4, 0, dx5, -dy2, dx6, 0);
  } else if (operator === 35 && values.length >= 13) {
    curveType2(state, values[0], values[1], values[2], values[3], values[4], values[5]);
    curveType2(state, values[6], values[7], values[8], values[9], values[10], values[11]);
  } else if (operator === 36 && values.length >= 9) {
    curveType2(state, values[0], values[1], values[2], values[3], values[4], 0);
    curveType2(state, values[5], 0, values[6], values[7], values[8], -(values[1] + values[3] + values[7]));
  } else if (operator === 37 && values.length >= 11) {
    const dx = values[0] + values[2] + values[4] + values[6] + values[8];
    const dy = values[1] + values[3] + values[5] + values[7] + values[9];
    const horizontalLast = Math.abs(dx) > Math.abs(dy);
    curveType2(state, values[0], values[1], values[2], values[3], values[4], values[5]);
    curveType2(state, values[6], values[7], values[8], values[9], horizontalLast ? values[10] : -dx, horizontalLast ? -dy : values[10]);
  }
  state.stack.length = 0;
}

function moveType2(state, dx, dy) {
  state.x += dx;
  state.y += dy;
  state.commands.push(["M", state.x, state.y]);
}

function lineType2(state, dx, dy) {
  state.x += dx;
  state.y += dy;
  state.commands.push(["L", state.x, state.y]);
}

function curveType2(state, dx1, dy1, dx2, dy2, dx3, dy3) {
  const x1 = state.x + dx1;
  const y1 = state.y + dy1;
  const x2 = x1 + dx2;
  const y2 = y1 + dy2;
  state.x = x2 + dx3;
  state.y = y2 + dy3;
  state.commands.push(["C", x1, y1, x2, y2, state.x, state.y]);
}

function type2LinePairs(state, values) {
  for (let index = 0; index + 1 < values.length; index += 2) lineType2(state, values[index], values[index + 1]);
}

function type2AlternatingLines(state, values, horizontalFirst) {
  values.forEach((value, index) => lineType2(state, (index % 2 === 0) === horizontalFirst ? value : 0, (index % 2 === 0) === horizontalFirst ? 0 : value));
}

function type2CurveGroups(state, values) {
  for (let index = 0; index + 5 < values.length; index += 6) curveType2(state, values[index], values[index + 1], values[index + 2], values[index + 3], values[index + 4], values[index + 5]);
}

function type2CurveLine(state, values) {
  type2CurveGroups(state, values.slice(0, -2));
  lineType2(state, values.at(-2) || 0, values.at(-1) || 0);
}

function type2LineCurve(state, values) {
  type2LinePairs(state, values.slice(0, -6));
  type2CurveGroups(state, values.slice(-6));
}

function type2VVCurve(state, values) {
  let index = values.length % 2 ? 1 : 0;
  if (index) curveType2(state, values[0], values[1], values[2], values[3], 0, values[4]);
  for (; index + 3 < values.length; index += 4) curveType2(state, 0, values[index], values[index + 1], values[index + 2], 0, values[index + 3]);
}

function type2HHCurve(state, values) {
  let index = values.length % 2 ? 1 : 0;
  if (index) curveType2(state, values[1], values[0], values[2], values[3], values[4], 0);
  for (; index + 3 < values.length; index += 4) curveType2(state, values[index], 0, values[index + 1], values[index + 2], values[index + 3], 0);
}

function type2VHCurve(state, values, horizontalFirst) {
  let index = 0;
  while (index + 3 < values.length) {
    const remainingAfterCurve = values.length - index - 4;
    const finalDelta = remainingAfterCurve === 1 ? values[index + 4] : 0;
    if (horizontalFirst) {
      curveType2(state, values[index], 0, values[index + 1], values[index + 2], finalDelta, values[index + 3]);
    } else {
      curveType2(state, 0, values[index], values[index + 1], values[index + 2], values[index + 3], finalDelta);
    }
    index += finalDelta ? 5 : 4;
    horizontalFirst = !horizontalFirst;
  }
}

function parseTrueTypeFont(bytes) {
  const tables = trueTypeTables(bytes);
  const head = tables.get("head");
  const maxp = tables.get("maxp");
  const loca = tables.get("loca");
  const glyf = tables.get("glyf");
  const cmap = tables.get("cmap");
  if (!head || !maxp || !loca || !glyf) {
    return null;
  }
  const unitsPerEm = readUint16(bytes, head.offset + 18) || 1000;
  const indexToLocFormat = readInt16(bytes, head.offset + 50);
  const glyphCount = readUint16(bytes, maxp.offset + 4);
  return {
    bytes,
    tables,
    unitsPerEm,
    indexToLocFormat,
    glyphCount,
    cmap: cmap ? parseTrueTypeCmap(bytes, cmap) : new Map(),
    glyphCache: new Map(),
    browserInstallable: tables.has("OS/2"),
    browserInstallableError: tables.has("OS/2") ? null : "TrueType subset is missing browser-required OS/2 table",
  };
}

function trueTypeTables(bytes) {
  const tables = new Map();
  const tableCount = readUint16(bytes, 4);
  if (12 + tableCount * 16 > bytes.length) return tables;
  for (let tableIndex = 0; tableIndex < tableCount; tableIndex += 1) {
    const offset = 12 + tableIndex * 16;
    tables.set(readTag(bytes, offset), {
      offset: readUint32(bytes, offset + 8),
      length: readUint32(bytes, offset + 12),
    });
  }
  return tables;
}

function parseTrueTypeCmap(bytes, table) {
  const maps = [];
  const subtableCount = readUint16(bytes, table.offset + 2);
  for (let recordIndex = 0; recordIndex < subtableCount; recordIndex += 1) {
    const recordOffset = table.offset + 4 + recordIndex * 8;
    const platform = readUint16(bytes, recordOffset);
    const encoding = readUint16(bytes, recordOffset + 2);
    const subtableOffset = table.offset + readUint32(bytes, recordOffset + 4);
    const format = readUint16(bytes, subtableOffset);
    const map = format === 0 ? parseCmapFormat0(bytes, subtableOffset) : format === 4 ? parseCmapFormat4(bytes, subtableOffset) : null;
    if (map) {
      maps.push({ platform, encoding, map });
    }
  }
  return maps.find((entry) => entry.platform === 1)?.map || maps[0]?.map || new Map();
}

function parseCmapFormat0(bytes, offset) {
  const map = new Map();
  for (let code = 0; code < 256; code += 1) {
    map.set(code, bytes[offset + 6 + code] || 0);
  }
  return map;
}

function parseCmapFormat4(bytes, offset) {
  const map = new Map();
  const segmentCount = readUint16(bytes, offset + 6) / 2;
  const endCodesOffset = offset + 14;
  const startCodesOffset = endCodesOffset + segmentCount * 2 + 2;
  const idDeltasOffset = startCodesOffset + segmentCount * 2;
  const idRangeOffsetsOffset = idDeltasOffset + segmentCount * 2;
  for (let segmentIndex = 0; segmentIndex < segmentCount; segmentIndex += 1) {
    const endCode = readUint16(bytes, endCodesOffset + segmentIndex * 2);
    const startCode = readUint16(bytes, startCodesOffset + segmentIndex * 2);
    const idDelta = readInt16(bytes, idDeltasOffset + segmentIndex * 2);
    const idRangeOffsetLocation = idRangeOffsetsOffset + segmentIndex * 2;
    const idRangeOffset = readUint16(bytes, idRangeOffsetLocation);
    for (let code = startCode; code <= endCode && code !== 0xffff; code += 1) {
      let glyphIndex = 0;
      if (idRangeOffset === 0) {
        glyphIndex = (code + idDelta) & 0xffff;
      } else {
        const glyphOffset = idRangeOffsetLocation + idRangeOffset + (code - startCode) * 2;
        glyphIndex = readUint16(bytes, glyphOffset);
        if (glyphIndex) {
          glyphIndex = (glyphIndex + idDelta) & 0xffff;
        }
      }
      map.set(code, glyphIndex);
    }
  }
  return map;
}

function glyphOutlineForGlyph(font, glyph, mapped, charge, clipping) {
  if (font.kind === "cff") {
    // CID CFF can select a different local subroutine set for each glyph.
    return font.cidKeyed ? null : cffGlyphOutline(font, mapped ?? font.nameToGlyph.get(glyph.glyphName), charge);
  }
  const glyphIndex = mapped ?? font.cmap.get(glyph.code);
  if (!Number.isInteger(glyphIndex)) return null;
  if (!clipping) {
    const location = glyphLocation(font, glyphIndex);
    const glyf = font.tables.get("glyf");
    if (!location || location.end - location.start < 10 || location.end > glyf.length ||
        readInt16(font.bytes, glyf.offset + location.start) <= 0) return null;
  }
  if (font.glyphCache.has(glyphIndex)) return font.glyphCache.get(glyphIndex);
  const outline = parseGlyphOutline(font, glyphIndex, charge, new Set());
  if (font.glyphCache.size < 64) font.glyphCache.set(glyphIndex, outline);
  return outline;
}

function parseGlyphOutline(font, glyphIndex, charge, active) {
  if (active.has(glyphIndex) || active.size >= 12) return null;
  const location = glyphLocation(font, glyphIndex);
  const glyf = font.tables.get("glyf");
  if (!location || location.end < location.start || location.end > glyf.length ||
      glyf.offset + location.end > font.bytes.length) return null;
  if (location.start === location.end) return [];
  const bytes = font.bytes.subarray(glyf.offset + location.start, glyf.offset + location.end);
  if (bytes.length < 10) return null;
  const contourCount = readInt16(bytes, 0);
  if (contourCount < 0) {
    active.add(glyphIndex);
    try { return compositeGlyphOutline(font, bytes, charge, active); }
    finally { active.delete(glyphIndex); }
  }
  if (!contourCount) return [];
  let offset = 10 + contourCount * 2;
  if (offset + 2 > bytes.length) return null;
  const contourEnds = [];
  for (let contourIndex = 0; contourIndex < contourCount; contourIndex += 1) {
    const end = readUint16(bytes, 10 + contourIndex * 2);
    if (end <= (contourEnds.at(-1) ?? -1)) return null;
    contourEnds.push(end);
  }
  const pointCount = contourEnds.at(-1) + 1;
  if (pointCount > 8192) return null;
  charge(pointCount);
  offset += 2 + readUint16(bytes, offset);
  const flags = [];
  while (flags.length < pointCount) {
    if (offset >= bytes.length) return null;
    const flag = bytes[offset++];
    flags.push(flag);
    if (flag & 8) {
      const repeat = bytes[offset++];
      if (repeat === undefined || flags.length + repeat > pointCount) return null;
      for (let i = 0; i < repeat; i++) flags.push(flag);
    }
  }
  const xs = readGlyphCoordinates(bytes, flags, offset, 2, 16);
  if (!xs) return null;
  const ys = readGlyphCoordinates(bytes, flags, xs.offset, 4, 32);
  if (!ys) return null;
  const points = flags.map((flag, pointIndex) => ({ x: xs.values[pointIndex], y: ys.values[pointIndex], on: Boolean(flag & 1) }));
  const contours = [];
  let contourStart = 0;
  for (const contourEnd of contourEnds) {
    contours.push(points.slice(contourStart, contourEnd + 1));
    contourStart = contourEnd + 1;
  }
  return contours;
}

function compositeGlyphOutline(font, bytes, charge, active) {
  const contours = [], points = [];
  let offset = 10, flags, count = 0;
  const fixed = (at) => readInt16(bytes, at) / 16384;
  do {
    charge();
    if (++count > 128 || offset + 4 > bytes.length) return null;
    flags = readUint16(bytes, offset);
    const index = readUint16(bytes, offset + 2), xy = flags & 2, words = flags & 1;
    offset += 4;
    if (offset + (words ? 4 : 2) > bytes.length) return null;
    const readArgument = () => {
      if (words) {
        const value = xy ? readInt16(bytes, offset) : readUint16(bytes, offset);
        offset += 2;
        return value;
      }
      const value = bytes[offset++];
      return xy ? value << 24 >> 24 : value;
    };
    const first = readArgument(), second = readArgument();
    let a = 1, b = 0, c = 0, d = 1;
    const transformBytes = flags & 128 ? 8 : flags & 64 ? 4 : flags & 8 ? 2 : 0;
    if (offset + transformBytes > bytes.length) return null;
    if (transformBytes === 8) {
      a = fixed(offset); b = fixed(offset + 2); c = fixed(offset + 4); d = fixed(offset + 6);
    } else if (transformBytes) {
      a = fixed(offset); d = transformBytes === 4 ? fixed(offset + 2) : a;
    }
    offset += transformBytes;
    const outline = parseGlyphOutline(font, index, charge, active);
    if (!outline) return null;
    let dx = first, dy = second;
    if (!xy) {
      const anchor = points[first];
      let child = null, position = second;
      for (const contour of outline) {
        if (position < contour.length) {
          child = contour[position];
          break;
        }
        position -= contour.length;
      }
      if (!anchor || !child) return null;
      dx = anchor.x - (a * child.x + c * child.y);
      dy = anchor.y - (b * child.x + d * child.y);
    } else if (flags & 2048) {
      dx = a * first + c * second;
      dy = b * first + d * second;
    }
    if (flags & 4) {
      dx = Math.round(dx);
      dy = Math.round(dy);
    }
    for (const contour of outline) {
      if (points.length + contour.length > 8192) return null;
      charge(contour.length);
      const transformed = contour.map(({ x, y, on }) => ({ x: a * x + c * y + dx, y: b * x + d * y + dy, on }));
      contours.push(transformed);
      points.push(...transformed);
    }
  } while (flags & 32);
  return contours;
}

function readGlyphCoordinates(bytes, flags, offset, shortFlag, sameFlag) {
  const values = [];
  let value = 0;
  for (const flag of flags) {
    let delta = 0;
    if (flag & shortFlag) {
      if (offset >= bytes.length) return null;
      delta = bytes[offset++];
      if (!(flag & sameFlag)) {
        delta = -delta;
      }
    } else if (!(flag & sameFlag)) {
      if (offset + 2 > bytes.length) return null;
      delta = readInt16(bytes, offset);
      offset += 2;
    }
    value += delta;
    values.push(value);
  }
  return { values, offset };
}

function glyphLocation(font, glyphIndex) {
  if (glyphIndex < 0 || glyphIndex >= font.glyphCount) {
    return null;
  }
  const loca = font.tables.get("loca"), locaOffset = loca.offset;
  const bytesPerOffset = font.indexToLocFormat === 0 ? 2 : 4;
  if ((glyphIndex + 2) * bytesPerOffset > loca.length || loca.offset + loca.length > font.bytes.length) return null;
  if (font.indexToLocFormat === 0) {
    return {
      start: readUint16(font.bytes, locaOffset + glyphIndex * 2) * 2,
      end: readUint16(font.bytes, locaOffset + glyphIndex * 2 + 2) * 2,
    };
  }
  return {
    start: readUint32(font.bytes, locaOffset + glyphIndex * 4),
    end: readUint32(font.bytes, locaOffset + glyphIndex * 4 + 4),
  };
}

function appendGlyphPath(context, contours, x, scale, fontSize = 1, outlineFont = null) {
  if (contours?.commands) {
    appendCommandGlyphPath(context, contours.commands, x, scale, fontSize, outlineFont?.fontMatrix);
    return;
  }
  for (const contour of contours) {
    appendGlyphContour(context, contour, x, scale);
  }
}

function appendCommandGlyphPath(context, commands, x, scale, fontSize, fontMatrix) {
  for (const command of commands) {
    if (command[0] === "M") {
      const [pointX, pointY] = glyphCommandPoint(command[1], command[2], x, scale, fontSize, fontMatrix);
      context.moveTo(pointX, pointY);
    }
    if (command[0] === "L") {
      const [pointX, pointY] = glyphCommandPoint(command[1], command[2], x, scale, fontSize, fontMatrix);
      context.lineTo(pointX, pointY);
    }
    if (command[0] === "C") {
      const first = glyphCommandPoint(command[1], command[2], x, scale, fontSize, fontMatrix);
      const second = glyphCommandPoint(command[3], command[4], x, scale, fontSize, fontMatrix);
      const third = glyphCommandPoint(command[5], command[6], x, scale, fontSize, fontMatrix);
      context.bezierCurveTo(first[0], first[1], second[0], second[1], third[0], third[1]);
    }
    if (command[0] === "Z") context.closePath();
  }
}

function glyphCommandPoint(glyphX, glyphY, x, scale, fontSize, fontMatrix) {
  if (!fontMatrix) {
    return [x + glyphX * scale, -glyphY * scale];
  }
  const [a, b, c, d, e, f] = fontMatrix;
  return [x + (glyphX * a + glyphY * c + e) * fontSize, -(glyphX * b + glyphY * d + f) * fontSize];
}

function appendGlyphContour(context, contour, x, scale) {
  if (!contour.length) {
    return;
  }
  const first = contour[0];
  const last = contour.at(-1);
  const start = first.on ? first : last.on ? last : midpoint(first, last);
  context.moveTo(x + start.x * scale, -start.y * scale);
  let pointIndex = first.on ? 1 : 0;
  while (pointIndex < contour.length) {
    const point = contour[pointIndex];
    if (point.on) {
      context.lineTo(x + point.x * scale, -point.y * scale);
      pointIndex += 1;
      continue;
    }
    const next = contour[(pointIndex + 1) % contour.length];
    const end = next.on ? next : midpoint(point, next);
    context.quadraticCurveTo(x + point.x * scale, -point.y * scale, x + end.x * scale, -end.y * scale);
    pointIndex += next.on ? 2 : 1;
  }
  context.closePath();
}

function midpoint(first, second) {
  return { x: (first.x + second.x) / 2, y: (first.y + second.y) / 2, on: true };
}

function readTag(bytes, offset) {
  return String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
}

class BinaryWriter {
  constructor(bytes) {
    this.bytes = bytes;
    this.offset = 0;
  }

  tag(value) {
    for (let index = 0; index < 4; index += 1) {
      this.bytes[this.offset++] = value.charCodeAt(index) || 0;
    }
  }

  uint16(value) {
    writeUint16(this.bytes, this.offset, value);
    this.offset += 2;
  }

  int16(value) {
    writeUint16(this.bytes, this.offset, value & 0xffff);
    this.offset += 2;
  }

  uint32(value) {
    writeUint32(this.bytes, this.offset, value);
    this.offset += 4;
  }

  fixed(value) {
    this.uint32(Math.round(value * 65536) >>> 0);
  }

  longDateTime(value) {
    this.uint32(0);
    this.uint32(value >>> 0);
  }
}

function writeUint16(bytes, offset, value) {
  bytes[offset] = (value >>> 8) & 0xff;
  bytes[offset + 1] = value & 0xff;
}

function writeUint32(bytes, offset, value) {
  bytes[offset] = (value >>> 24) & 0xff;
  bytes[offset + 1] = (value >>> 16) & 0xff;
  bytes[offset + 2] = (value >>> 8) & 0xff;
  bytes[offset + 3] = value & 0xff;
}

function readUint16(bytes, offset) {
  return ((bytes[offset] || 0) << 8) | (bytes[offset + 1] || 0);
}

function readInt16(bytes, offset) {
  const value = readUint16(bytes, offset);
  return value & 0x8000 ? value - 0x10000 : value;
}

function readUint32(bytes, offset) {
  return (((bytes[offset] || 0) * 0x1000000) + (((bytes[offset + 1] || 0) << 16) | ((bytes[offset + 2] || 0) << 8) | (bytes[offset + 3] || 0))) >>> 0;
}

function normalizedFontName(font) {
  const base = String(font?.baseFont || "").toLowerCase();
  return base.replace(/^[a-z]{6}\+/, "").replace(/[,_-]/g, "");
}
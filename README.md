# pdf-crumb.js

pdf-crumb.js is a small dependency-free PDF renderer experiment for the browser. It parses PDF objects and page content streams directly, then renders pages to canvas.

The project is not a conformance-grade PDF implementation. It is useful as a compact renderer, a learning code base, and a development playground for understanding the pieces involved in PDF display.

## License And Provenance

This project is released under CC0-1.0. See [LICENSE](LICENSE).

The code base was written with substantial LLM assistance, mostly GPT-5.5, with human direction, testing, and review throughout. See [NOTICE.md](NOTICE.md) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Try It

Start a static server from this directory:

```text
ruby -run -e httpd . -p 8787
```

Open the project page:

```text
http://localhost:8787/
```

Useful local pages:

- `http://localhost:8787/`: project page with a live pdf-crumb.js render of `pdf-files/PDF.pdf`.
- `http://localhost:8787/dist/demo/`: minimal distribution demo using the viewer bundle, the same sample PDF, file upload, and drag/drop.
- `http://localhost:8787/dev/`: development reader with sample selection, PDF.js comparison mode, difference view, renderer audit, and font-mode controls.
- `http://localhost:8787/compare/`: side-by-side page for investigating a local PDF in both renderers and copying a page-specific discrepancy report.

## Install And Build

Install development dependencies once:

```text
npm install
```

Build all distribution profiles:

```text
npm run build
```

`npm run size` runs the same build and prints raw, gzip, and brotli sizes.

The build uses esbuild plus Terser. The source stays modular enough for development, while each distribution profile is emitted as one minified JavaScript file.

Run the browser renderer regression tests with `npm run test:regression`. They cover cross-references, graphics and image pixels, embedded fonts, Worker rendering, reader load races, and the comparison page. The parser uses the live cross-reference table or stream and the trailer's `/Root`, including incremental revisions. If that index cannot be read, the default repair scan adds a warning and reports `pdf.audit().parseMode === "repair"`; pass `{ repair: false }` to reject instead.

The default canvas budget is 16 million pixels (`maxPagePixels`). `renderPage(index, canvas, { scale, pixelRatio, signal })` accepts either an HTML canvas or an `OffscreenCanvas`, honors page units, rotation and the visible page box, and returns `{ incomplete, unsupportedOperators }` in every build. The full build also provides detailed document audits. When finished with a document, call `pdf.destroy()` to cancel work, close cached bitmaps, and remove installed fonts. In a module Worker, use a transferred `OffscreenCanvas` or create one in the Worker; pass the host's pixel ratio explicitly if needed.

Transparency Forms and alpha/luminosity soft masks on Forms, images, paths, and text use bounded off-screen canvases. Isolated groups apply the calling opacity and blend mode at compositing, rather than inheriting them for each child. Isolated knockout supports solid path fills and strokes, soft-masked solid fills, and nested isolated groups whose vector shape can be rendered separately. Complex knockout and non-isolated groups remain partial. Soft masks resolve indirect backdrop colors and support transfer functions implemented by the renderer. The backdrop color affects luminosity masks but not alpha masks. Image and Form bounds and direct path bounds can limit the layer size; masked text can still need a full layer. Non-isolated DeviceRGB groups can reuse an opaque backdrop when the outer blend is normal and there is no outer soft mask. The renderer supports axial and radial shadings, samples function-based shadings into bounded rasters, and paints colored and uncolored tiling patterns, including bounded overlaps. A non-overlapping pattern with a large repeat interval can paint the visible tiles without allocating the whole interval. Free-form and lattice triangle meshes and Coons and tensor-product patches use bounded rasterization; patch tessellation and color management are approximate. Shading-pattern graphics-state effects, overprint, and arbitrary PostScript are not implemented.

The development reader reuses the loaded documents and only retains nearby canvases when more than 12 pages are selected in pdf-crumb mode. The renderer caches page/Form tokens, decoded image bitmaps, and decoded streams. `maxDecodedDocumentBytes` limits retained decoded stream bytes with eviction, while `maxDecodedWorkBytes` bounds fresh expansion during load or an individual render. `maxCachedContentBytes` and `maxCachedImagePixels` tune the other caches. The viewer normally installs fonts on first use; set `{ eagerFonts: true }` to preload them, or set `{ eagerFonts: false }` on the full build to defer them. Glyph batching remains conditional on measured browser advances, and is restricted by font format and placement.

Embedded CFF and TrueType fonts can paint from glyph names or from Identity-H CIDs and explicit TrueType CID-to-glyph streams, without depending on ToUnicode. A generated browser cmap uses private-use code points where needed. Embedded Type 1 fonts can render supported CharStrings, including standard flex curves, without evaluating PostScript. Text clipping accumulates available embedded glyph outlines and applies them at `ET`, including bounded compound TrueType outlines. It does not derive outlines from browser fallback fonts or support all CID CFF subroutine sets. Type 3 glyphs use their PDF procedures and advances, within the same render and recursion limits as Forms. Composite accents, vertical writing, unsupported CID encodings, and invalid embedded data are not fully supported. Inspect `pdf.warnings` and the development reader's font audit.

Standard PDF encryption revision 2 (`V=1`, 40-bit RC4) is decrypted before parsing page streams and object strings. Empty-password documents open normally; for a document with a user or owner password, pass `{ password: "..." }` to `loadPdfCrumb`. Other encryption revisions and incorrect passwords produce an explicit load error instead of a blank page. The comparison page does not ask for passwords, so it can open encrypted documents only when the empty password is valid. Packed 1-, 2-, and 4-bit grayscale images (including barcodes) are supported with row padding and `/Decode` polarity.

JPEG images can be wrapped in lossless filters such as Flate or ASCII85. Native JPEGs can use RGB/Gray `/Decode` arrays, supported matrix/TRC ICC profiles, and three-channel PDF color transforms when no Adobe marker overrides them. An unmasked JPEG over the dimension limit may be decoded to a smaller display footprint, but its source pixel count must still fit the image budget. Continuous-tone 8-bit DeviceRGB images with no explicit `/Interpolate` setting are filtered when substantially reduced on both axes. Explicit interpolation settings and stencil behavior are preserved. CMYK sample-level overrides are not applied. Decoded sample images support Separation and DeviceN tint transforms. Dimension-checked JPEG 2000 images are decoded only where the browser provides a native decoder. Image `/Mask` supports explicit one-bit stencils and, on decoded sample images, color-key ranges evaluated before `/Decode` and palette lookup. Soft `/SMask` takes precedence: DeviceGray soft masks support packed 1/2/4-bit and 8/16-bit data, resampling, `/Decode`, and `/Matte` for supported device-space images. For an oversized 8-bit Flate mask without a predictor, a streamed probe can establish full opacity without allocating the mask; it must verify the exact declared byte count and fit `maxOpaqueMaskProbeBytes` and the remaining `maxDecodedWorkBytes`. An image with an undecodable explicit or soft mask is reported and skipped rather than drawn opaque.

Inline images reuse the image decoders, and one-bit stencil masks paint with the current solid fill. The standalone CCITT decoder handles Group 3/4 rows with matching image dimensions; damaged-row recovery is not supported. Unsupported ICC profiles report the approximation. Visible annotations and widgets with normal `/AP` streams are rendered as static content. Basic text fields and checkboxes without a usable appearance get a read-only approximation. The renderer does not make widgets interactive or follow annotation actions.

Run `npm run bench:render -- --runs=9` to benchmark load, cold and warm public-sample renders, compatible-font text, a generated high-resolution scan, an RGB image with PNG prediction, and a vector-heavy page. The benchmark reports median render time, text draw calls, pixel hashes, and p95 time through Canvas readback and the next browser paint opportunity (a frame-latency proxy, not a display timing measurement).

Run `npm run census` to scan `pdf-files/` locally without rendering pages. It writes an ignored `pdf-files/census.json` report with per-page feature counts, parse failures, warnings, exact SHA-256 duplicates, and a ranking by distinct PDFs and affected pages with example locations. Pass a directory and output filename with `npm run census -- <directory> <output.json>`; keep reports for private collections outside tracked paths. The scanner follows invoked Forms and normal annotation appearances and records inline-image filters, image color spaces, patterns, and other features. It does not decode image pixels or prove that observed features render faithfully. `unsupported` and `fallback` labels indicate known gaps; `partial` flags supported subsets with remaining limitations, `unverified` marks browser font installations that cannot be checked by the Node-based scanner, and `observed` is not a claim of faithful support. Use `npm run test:census` for synthetic scanner regressions.

The [public PDF.js fixtures](https://github.com/mozilla/pdf.js/tree/fee7cd0a70f98f3b3daed070ea6a3e16596b842d/test/pdfs) are useful for cross-engine checks. The `smaskdim`, `smask_alpha_oob`, `smask_alpha_bc`, and `smask_luminosity_oob_transfer` cases exercise mask semantics. For alpha-mask backdrop comparisons, note that the vendored PDF.js 4.10.38 and PDF.js 6.5.438 behave differently; use the newer reference for those cases. The public fixtures and newer comparator are not viewer dependencies or bundled assets.

The [next pinned public batch](https://github.com/mozilla/pdf.js/tree/1a0156cce42e89aa626525409d03985b72ac2691/test/pdfs) includes useful Type 3, DeviceN, shading, and large-JPEG cases. `colorspace_cos`, `colorspace_sin`, `colorspace_atan`, `type3_advance`, `issue6113`, and `large_jpeg_downscale` exercise those paths. Use a second reference for large disagreements: for example, PDF.js 6.5.438 and macOS Core Graphics render `issue22616` and `tiling_shading_ctm` differently.

## Distribution Files

The public bundle names use `pdf-crumb`:

```text
dist/pdf-crumb.min.js                    full ESM bundle
dist/pdf-crumb.global.min.js             full script-tag bundle
dist/pdf-crumb.viewer.min.js             viewer ESM bundle
dist/pdf-crumb.viewer.global.min.js      viewer script-tag bundle
dist/pdf-crumb.text.min.js               text/vector-only ESM bundle
dist/pdf-crumb.text.global.min.js        text/vector-only script-tag bundle
```

Profiles:

```text
full     development/comparison build with audit data and experimental embedded outline mode
viewer   default third-party viewer build; stable rendering, images, fonts, concise render diagnostics
text     smallest build for text/vector-only PDFs; image painting disabled
```

Use `dist/pdf-crumb.viewer.min.js` as the normal single-file renderer for third-party pages that can load JavaScript modules:

```html
<canvas id="page"></canvas>
<script type="module">
  import { loadPdfCrumb } from "./dist/pdf-crumb.viewer.min.js";

  const pdf = await loadPdfCrumb("./example.pdf");
  await pdf.renderPage(0, document.getElementById("page"), { scale: 1.5 });
</script>
```

Use `dist/pdf-crumb.viewer.global.min.js` when the host page wants a plain script tag:

```html
<canvas id="page"></canvas>
<script src="./dist/pdf-crumb.viewer.global.min.js"></script>
<script>
  (async () => {
    const pdf = await PdfCrumb.load("./example.pdf");
    await pdf.renderPage(0, document.getElementById("page"), { scale: 1.5 });
  })();
</script>
```

The old `loadPdfLite` ESM export remains as a compatibility alias. The global build exposes `PdfCrumb`; `PdfLite` is kept as a compatibility alias when no existing `PdfLite` global is present.

The root UI, sample manifest, PDF.js comparator, and difference view are not bundled into any distribution file. The bundles contain the renderer API only.

## Project Shape

```text
pdf-reader/
  index.html                 project page
  dev/index.html             development reader UI
  compare/index.html         side-by-side comparison UI
  dist/demo/index.html       minimal embeddable demo
  pdf-files/PDF.pdf          freely licensed public sample PDF
  samples.js                 local development manifest
  styles.css                 development reader styles
  fixtures/                  commit-safe fixture PDFs
  src/
    reader-app.js            development reader behavior
    compare-app.js           comparison page behavior
    comparison.js            shared PDF.js and pixel-difference helpers
    pdf-lite.js              compatibility re-export
    pdf-lite/
      index.js               public source entry
      engine.js              parser and canvas renderer implementation
      global.js              script-tag bundle entry
  scripts/build.js           distribution profile build script
```

The renderer source should stay independent of the development reader UI. It should not know about sample manifests, PDF.js, Meltdown, or quality-comparison tools.

## Development Reader

The development reader loads `samples.js` by default. The default manifest includes only generated fixture PDFs from `fixtures/` and the public `pdf-files/PDF.pdf` Wikipedia sample, so a fresh checkout does not list private or copyright-sensitive local corpus files.

The `Pages` control accepts `all`, a single page such as `3`, a range such as `1-5`, or a comma-separated list such as `1,3,7-9`. The `View` control switches between pdf-crumb, PDF.js, and Difference. The difference view renders the same selected pages through both engines, compares pixels, and paints matching pixels black. Pixels where pdf-crumb is brighter are red; pixels where PDF.js is brighter are green.

PDF.js is only a development comparator in this project. It is not a fallback renderer for pdf-crumb, and production behavior should not silently switch to PDF.js when pdf-crumb lacks a feature. The vendored files in `vendor/pdfjs/` retain the Mozilla Foundation copyright and Apache-2.0 license notices; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## Side-by-side comparison

Open `http://localhost:8787/compare/` from a static server started at the project root. Enter a PDF path served by that same server (for example `../pdf-files/PDF.pdf`), or select a PDF from your computer. A path, page, scale, and font mode can be bookmarked as `http://localhost:8787/compare/?pdf=../pdf-files/PDF.pdf&page=3&scale=1.5&font=stable`. Uploads are accessed through a temporary browser blob URL; they are not uploaded to a service, added to the sample manifest, or included in the shareable URL. If you send someone an uploaded-PDF report, they will need their own copy of that PDF.

The page renders pdf-crumb and PDF.js simultaneously, with a red/green difference map. Click a location in either canvas or the difference map to mark the same relative position in all three views. Use **Copy report** to share the PDF name, page, scale, marked coordinates, error messages, and renderer warnings without sharing the PDF bytes. A same-origin path in the report is useful for a local discussion but is not accessible to another person unless they serve that PDF at the same path.

The pixel report counts differences above **2/255** in any colour channel and separately counts strong differences above **20/255**; it is a diagnostic, not a quality score. Font antialiasing and dimensions may cause many cosmetic differences. The stronger count and the marked location help distinguish those from missing or seriously misrendered content. If the rendered canvas dimensions differ, the map cannot align the pages and the report says so. To avoid excessive memory use, this comparison page limits each canvas to four million pixels; reduce the scale for large pages.

Use a separate local manifest for private test corpora. The manifest and PDF base path can be overridden from the development reader URL:

```text
http://localhost:8787/dev/?manifest=../bt-drucksachen/manifest.js&base=../bt-drucksachen
```

The manifest is expected to define `BT_DRUCKSACHEN`, with entries containing at least:

```js
{
  id: "21-5219",
  number: "21/5219",
  title: "...",
  type: "...",
  pdfPath: "pdfs/21-5219.pdf"
}
```

Entries can also provide `pdfUrl` directly.

## Defensive Fuzzing

This repository includes a local fuzzing harness for defensive robustness testing of pdf-crumb against malformed or adversarial PDF inputs. The harness mutates the project's own fixture PDFs, feeds the mutated bytes to the parser and renderer, and reports crashes, hangs, uncaught browser exceptions, and semantic disagreements with PDF.js. It is intended to harden this reader against untrusted third-party PDF content; it does not generate exploits or target other software or systems.

Run the fast parser smoke test:

```text
npm run fuzz:smoke -- --seed=20260428
```

Run broader parser, browser-render, and PDF.js oracle fuzzing:

```text
npm run fuzz -- --seed=20260428
npm run fuzz:render -- --cases=300 --seed=20260428
npm run fuzz:oracle -- --cases=300 --seed=20260428
```

Useful options:

```text
--cases=N       number of generated inputs
--seed=N        deterministic random seed for reproduction
--timeout=MS    per-case timeout budget
--replay=PATH   parser-stage replay of a saved artifact
```

Unexpected parser outcomes are saved under `fuzz/artifacts/`, browser-render findings under `fuzz/artifacts-render/`, and oracle mismatches under `fuzz/artifacts-oracle/`. These paths are ignored by git because fuzz artifacts are generated inputs and may be numerous. A finding should be treated as a local robustness bug until investigated: timeouts usually point to missing bounds, page errors to uncaught renderer faults, and oracle mismatches to parser behavior that should be compared against the reference implementation before changing accept/reject policy.

Minimized artifacts that should become permanent coverage can be copied into `fixtures/regression/` and replayed with:

```text
npm run fuzz:regression
```

Deterministic browser security checks cover active-content auditing, input limits, abort handling, decoded stream limits, image allocation limits, and content-operator limits:

```text
npm run test:security
```

The public loader accepts optional `limits` and `signal` settings. See [SECURITY.md](SECURITY.md) for the security boundary, default defensive posture, and deployment recommendations for untrusted PDFs.

## Repository Hygiene

The repository intentionally ignores:

- most of `vendor/`, while allowing `vendor/pdfjs/` so a fresh checkout can run the development PDF.js comparison view with its original license notices intact.
- most of `pdf-files/`, because the local PDF corpus may contain copyrighted documents. `pdf-files/PDF.pdf` is allowed as the public freely licensed sample.
- `node_modules/`, because dependencies are restored through `npm install`.

Keep generated or self-authored fixtures in `fixtures/` when they are safe to commit.

## Current Renderer Scope

Currently useful capabilities include:

- direct PDF object parsing
- Flate, ASCIIHex, ASCII85, and RunLength stream decoding
- page tree walking with inherited MediaBox/CropBox/Rotate handling
- page content stream concatenation
- basic `ToUnicode` CMap reading
- PDF font width-table handling for simple fonts and Type0/CID descendant fonts
- browser-loaded wrapped Type1C/CFF embedded fonts in stable mode when accepted by `FontFace`
- direct outline rendering for safe simple TrueType subsets
- experimental CFF/Type2 outline diagnostics in the full development build
- a subset of text, path, clipping, form XObject, color, graphics-state, and image XObject rendering
- isolated transparency Forms, common Canvas blend modes, Form/image soft masks, and extended axial gradients in supported device color spaces
- `k` and `K` DeviceCMYK fill/stroke operators, using the same approximate CMYK-to-RGB conversion as `sc` and `SC`
- JPEG image XObject rendering through browser image decoding
- simple raw image XObject rendering for gray, RGB, ICC-like, CMYK-like, and Indexed data

Known gaps include:

- full PDF font shaping and all font program formats
- JPX/JPEG 2000 and complex masked image XObjects
- full external graphics state handling
- text clipping modes
- calibrated, ICC, indexed, separation, and pattern color spaces beyond the currently implemented subset
- color-managed CMYK conversion; supported CMYK painting can differ noticeably from PDF.js hues
- advanced clipping interactions
- non-isolated/knockout group compositing, direct path/text soft masking, and radial/mesh shadings
- less common stream filters beyond Flate, ASCIIHex, ASCII85, and RunLength

Treat the output as an experimental rendering, not archival or legally reliable PDF reproduction.

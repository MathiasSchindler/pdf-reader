# Security Policy

pdf-crumb is an experimental browser PDF renderer that may be used with untrusted PDF files. The security goal is to render supported visual content while bounding parser and renderer resource use and ignoring active PDF features.

## Supported Defensive Boundary

The renderer does not execute PDF JavaScript, launch files, submit forms, navigate remote actions, or process embedded active content. Active-content markers such as `/OpenAction`, `/AA`, `/JavaScript`, `/Launch`, `/SubmitForm`, `/GoToR`, `/URI`, `/EmbeddedFile`, `/RichMedia`, and `/XFA` are reported through `pdf.audit().activeContent` when diagnostics are enabled, but they are not acted on.

Default security limits bound streamed input size, parser value nesting, cross-reference and object expansion, decoded bytes, page geometry, graphics stack depth, and render-wide work across Forms, masks, and patterns. The renderer validates predictor geometry and checks native JPEG frame dimensions against the already bounded image dictionary before requesting a bitmap. Callers can tighten these limits:

```js
import { loadPdfCrumb } from "./dist/pdf-crumb.viewer.min.js";

const controller = new AbortController();
const pdf = await loadPdfCrumb(url, {
  signal: controller.signal,
  limits: {
    maxInputBytes: 32 * 1024 * 1024,
    maxDecodedStreamBytes: 16 * 1024 * 1024,
    maxImagePixels: 8_000_000,
  },
});
```

Pass an `AbortSignal` to cancel loading, or pass `signal` to `renderPage` to cancel a single render. `destroy()` cancels the document and releases its installed fonts and cached bitmaps. Inspect `renderPage`'s `incomplete` flag and `unsupportedOperators` in production as well as development; unsupported or skipped content is not a guarantee of faithful rendering. Pass `{ repair: false }` if malformed or missing cross-references should be rejected rather than scanned and repaired.

Decoded streams use an evicting residency limit (`maxDecodedDocumentBytes`) plus a separate expansion budget (`maxDecodedWorkBytes`) for loading and each render. Color calculator and Type 1 glyph programs are interpreted with operation and nesting limits; they are not executed as PostScript or JavaScript.

Type 3 glyph procedures share the content operator, stream, and recursion limits with Forms. DeviceN conversions and shading functions share the per-render `maxColorFunctionSteps` budget. Native JPEG resizing is only used after validating the declared size against the JPEG frame and applying the source pixel budget; the requested output bitmap must fit the normal image dimension limit.

Compound glyph outlines have nesting, point, and work limits; recursive components are not followed. Mesh shading limits both encoded records (`maxMeshRecords`) and the total triangle raster work (`maxMeshPixelWork`) separately from the canvas allocation budget.

The oversized opaque-mask probe is a streaming check, not an allocation-limit override. It counts bytes against the render's decode budget and has its own `maxOpaqueMaskProbeBytes` cap. Only an exact-length, fully opaque mask can be elided; unsupported or unverified masks still prevent the image from being painted as opaque.

## Recommended Deployment

For untrusted third-party PDFs, load the viewer ESM in a dedicated module Worker and render to an `OffscreenCanvas`. The host can terminate the Worker at an application deadline, and parsing does not block the UI thread. A Worker is not a security sandbox: consider a separate origin for untrusted documents, apply a restrictive Content Security Policy, and keep the browser updated. The in-process limits still apply.

Use the `viewer` or `text` distribution profiles for production embedding. The full profile includes diagnostics intended for development and comparison workflows.

## Reporting Issues

Please report crashes, hangs, unbounded memory growth, uncaught exceptions, or cases where active PDF content is executed or followed. Include the command or browser workflow, the PDF or minimized fuzz artifact if shareable, the seed if fuzz-generated, and the observed result.

Generated fuzz artifacts belong in ignored local directories. Minimized artifacts that should become permanent regression coverage can be copied into `fixtures/regression/` and checked with:

```text
npm run fuzz:regression
npm run test:security
```

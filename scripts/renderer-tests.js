#!/usr/bin/env node
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { deflateSync } from "node:zlib";
import { chromium } from "playwright";

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const server = createServer(async (req, res) => {
  try {
    const pathname = decodeURIComponent(new URL(req.url, "http://localhost").pathname);
    if (pathname === "/") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(`<!doctype html><canvas id="page"></canvas><script type="module">
        import { loadPdfCrumb } from "/src/pdf-lite/index.js";
        window.renderPdf = async (base64, limits) => {
          const pdf = await loadPdfCrumb("data:application/pdf;base64," + base64, { limits });
          const canvas = document.getElementById("page");
          await pdf.renderPage(0, canvas);
          const context = canvas.getContext("2d");
          const pixel = (x, y) => Array.from(context.getImageData(x, y, 1, 1).data);
          return { pages: pdf.pages.length, width: canvas.width,
            center: pixel(10, 10), edge: pixel(5, 5), bottom: pixel(10, 30) };
        };
        window.renderMetrics = async (base64, limits) => {
          const pdf = await loadPdfCrumb("data:application/pdf;base64," + base64, { limits });
          const canvas = document.getElementById("page");
          const originalBitmap = createImageBitmap;
          const originalFillText = CanvasRenderingContext2D.prototype.fillText;
          let bitmapCalls = 0;
          let textCalls = 0;
          globalThis.createImageBitmap = (...args) => {
            bitmapCalls += 1;
            return originalBitmap(...args);
          };
          CanvasRenderingContext2D.prototype.fillText = function (...args) {
            textCalls += 1;
            return originalFillText.apply(this, args);
          };
          try {
            await pdf.renderPage(0, canvas);
            const first = { bitmapCalls, textCalls, cachedTokens: pdf.contentTokenCache.size,
              cachedImages: pdf.imageCache.size };
            await pdf.renderPage(0, canvas);
            return { first, bitmapCalls, textCalls, cachedTokens: pdf.contentTokenCache.size,
              cachedImages: pdf.imageCache.size };
          } finally {
            globalThis.createImageBitmap = originalBitmap;
            CanvasRenderingContext2D.prototype.fillText = originalFillText;
          }
        };
        window.renderThenAbort = async (base64) => {
          const pdf = await loadPdfCrumb("data:application/pdf;base64," + base64);
          const canvas = document.getElementById("page");
          await pdf.renderPage(0, canvas);
          const controller = new AbortController();
          controller.abort(new Error("render cancelled"));
          await pdf.renderPage(0, canvas, { signal: controller.signal });
        };
      </script>`);
      return;
    }
    const filePath = path.resolve(rootDir, `.${pathname}`);
    if (!filePath.startsWith(`${rootDir}${path.sep}`)) {
      res.writeHead(403); res.end(); return;
    }
    const body = await readFile(filePath);
    const contentType = filePath.endsWith(".html") ? "text/html" :
      filePath.endsWith(".js") || filePath.endsWith(".mjs") ? "application/javascript" :
        filePath.endsWith(".css") ? "text/css" : "application/pdf";
    res.writeHead(200, { "content-type": contentType });
    res.end(body);
  } catch (error) {
    res.writeHead(404); res.end(error.message);
  }
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));

let browser;
try {
  browser = await chromium.launch({ headless: true });
  const page = await browser.newPage();
  const origin = `http://127.0.0.1:${server.address().port}`;
  await page.goto(origin);
  await page.waitForFunction(() => typeof window.renderPdf === "function");

  const tests = [
    ["applies isolated group opacity once to overlapping fills", async () => {
      const pdf = graphicsPdf("/Half gs /G Do",
        "/ExtGState << /Half << /ca 0.5 >> >> /XObject << /G 5 0 R >>", [
          [5, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true /CS /DeviceRGB >>",
            "1 0 0 rg 10 10 50 80 re f 40 10 50 80 re f")],
        ]);
      const result = await probe(page, pdf, [[20, 50], [50, 50], [80, 50], [95, 50]]);
      const expected = [[255, 127, 127, 255], [255, 127, 127, 255], [255, 127, 127, 255], [255, 255, 255, 255]];
      assert.ok(result.pixels.every((pixel, index) => pixel.every((value, channel) =>
        Math.abs(value - expected[index][channel]) <= 1)), JSON.stringify(result));
      assert.deepEqual(result.unsupported, []);
      const reference = await probeReference(page, pdf, [[20, 50], [50, 50], [80, 50], [95, 50]]);
      assert.ok(result.pixels.every((pixel, index) => pixel.every((value, channel) =>
        Math.abs(value - reference[index][channel]) <= 1)), JSON.stringify({ result, reference }));
    }],
    ["knocks out the earlier fill at the later object's shape, not its opacity", async () => {
      const pdf = graphicsPdf("/G Do", "/XObject << /G 5 0 R >>", [
        [5, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true /K true /CS /DeviceRGB >> /Resources << /ExtGState << /Half << /ca 0.5 >> >> >>",
          "/Half gs 1 0 0 rg 10 10 50 80 re f 0 0 1 rg 40 10 50 80 re f")],
      ]);
      const result = await probe(page, pdf, [[20, 50], [50, 50], [80, 50], [95, 50]]);
      assert.deepEqual(result.pixels, [[255, 127, 127, 255], [127, 127, 255, 255], [127, 127, 255, 255], [255, 255, 255, 255]]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["uses the unmasked shape of a nested vector group and a soft-masked fill", async () => {
      const pdf = graphicsPdf("/G Do", "/XObject << /G 5 0 R >>", [
        [5, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true /K true >> /Resources << /XObject << /Child 6 0 R >> /ExtGState << /Mask << /SMask << /S /Alpha /G 7 0 R >> >> >> >>",
          "1 0 0 rg 10 10 80 80 re f /Child Do /Mask gs 0 1 0 rg 60 10 20 80 re f")],
        [6, pdfStream("/Type /XObject /Subtype /Form /BBox [30 10 55 90] /Group << /S /Transparency /I true >> /Resources << /ExtGState << /Half << /ca 0.5 >> >> >>",
          "/Half gs 0 0 1 rg 30 10 25 80 re f")],
        [7, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true >> /Resources << /ExtGState << /Half << /ca 0.5 >> >> >>",
          "/Half gs 0 0 100 100 re f")],
      ]);
      const result = await probe(page, pdf, [[20, 50], [40, 50], [65, 50], [85, 50]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, [[255, 0, 0, 255], [127, 127, 255, 255], [127, 255, 127, 255], [255, 0, 0, 255]]);
    }],
    ["filters downscaled RGB photos by default without overriding explicit image interpolation", async () => {
      const pixels = Buffer.from([0, 255, 0, 255].flatMap(() => [0, 255, 0, 255].flatMap(value => [value, value, value]))).toString("latin1");
      const make = (interpolate) => graphicsPdf("q 2 0 0 2 10 10 cm /Photo Do Q", "/XObject << /Photo 5 0 R >>", [
        [5, pdfStream(`/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /Width 4 /Height 4 /BitsPerComponent 8 ${interpolate}`, pixels)],
      ]);
      const points = [[10, 88], [11, 88]];
      const automatic = await probe(page, make(""), points);
      assert.ok(automatic.pixels.every(([r, g, b, a]) => Math.abs(r - 128) <= 1 && g === r && b === r && a === 255));
      const explicit = await probe(page, make("/Interpolate false"), points);
      assert.ok(explicit.pixels.every(([value]) => value === 0 || value === 255));
      assert.deepEqual(explicit.unsupported, []);
    }],
    ["paints sparse patterns without allocating the entire repeat interval", async () => {
      const pdf = graphicsPdf("/Pattern cs /Tile scn 0 0 100 100 re f",
        "/Pattern << /Tile 5 0 R >>", [
          [5, pdfStream("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 50000 /YStep 20 /Matrix [1 0 0 1 5 5]",
            "1 0 0 rg 0 0 10 10 re f")],
        ]);
      const points = [[8, 92], [8, 81], [8, 72], [30, 72]];
      const result = await probe(page, pdf, points, { limits: { maxPageDimensionPx: 128, maxTransparencyPixels: 10_000 } });
      assert.deepEqual(result.pixels, [[255, 0, 0, 255], [255, 255, 255, 255], [255, 0, 0, 255], [255, 255, 255, 255]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, await probeReference(page, pdf, points));
    }],
    ["rasterizes free-form, lattice, and patch meshes with their decoded vertex colors", async () => {
      const positions = [[10, 10], [90, 10], [10, 90], [90, 90]];
      const colors = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
      const records = positions.map((point, index) => [...point, ...colors[index]]);
      const boundary = [[10, 10], [37, 10], [63, 10], [90, 10], [90, 37], [90, 63],
        [90, 90], [63, 90], [37, 90], [10, 90], [10, 63], [10, 37]];
      for (const [type, bytes, specific] of [
        [4, records.flatMap((record, index) => [index === 3 ? 1 : 0, ...record]), "/BitsPerFlag 8"],
        [5, records.flat(), "/VerticesPerRow 2"],
        [6, [0, ...boundary.flat(), ...[colors[0], colors[1], colors[3], colors[2]].flat()], "/BitsPerFlag 8"],
        [7, [0, ...boundary.flat(), 37, 37, 63, 37, 63, 63, 37, 63,
          ...[colors[0], colors[1], colors[3], colors[2]].flat()], "/BitsPerFlag 8"],
      ]) {
        const pdf = graphicsPdf("/Sh sh", "/Shading << /Sh 5 0 R >>", [
          [5, pdfStream(`/ShadingType ${type} /ColorSpace /DeviceRGB /Filter /ASCIIHexDecode /BitsPerCoordinate 8 /BitsPerComponent 8 ${specific} /Decode [0 255 0 255 0 1 0 1 0 1]`,
            `${Buffer.from(bytes).toString("hex")}>`)],
        ]);
        const points = [[5, 5], [15, 85], [84, 85], [15, 16], [84, 16]];
        const result = await probe(page, pdf, points);
        assert.deepEqual(result.unsupported, []);
        assert.deepEqual(result.pixels[0], [255, 255, 255, 255]);
        const reference = await probeReference(page, pdf, points);
        assert.ok(reference.every((pixel, index) => pixel.every((value, channel) =>
          Math.abs(value - result.pixels[index][channel]) <= 12)), JSON.stringify({ type, reference, ours: result.pixels }));
      }
    }],
    ["unites embedded glyph clips at ET and restores the previous clip at Q", async () => {
      const pdf = subsetTrueTypePdf(false, false, {
        text: "q BT /F1 30 Tf 7 Tr 10 10 Td (A) Tj 24 0 Td (A) Tj ET 1 0 0 rg 0 0 80 60 re f Q 0 1 0 rg 70 0 10 10 re f",
      });
      const points = [[15, 42], [31, 42], [41, 42], [75, 55]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.pixels, [[255, 0, 0, 255], [255, 255, 255, 255], [255, 0, 0, 255], [0, 255, 0, 255]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, await probeReference(page, pdf, points));
    }],
    ["uses the transformed component outline for compound TrueType text clipping", async () => {
      const pdf = subsetTrueTypePdf(false, false, {
        compound: true, text: "BT /F1 30 Tf 7 Tr 10 10 Td (A) Tj ET 0 0 1 rg 0 0 80 60 re f",
      });
      const points = [[12, 45], [16, 43], [24, 40]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.pixels, [[255, 255, 255, 255], [0, 0, 255, 255], [255, 255, 255, 255]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, await probeReference(page, pdf, points));
    }],
    ["paints colored and stencil Type 3 glyph procedures with their PDF advances", async () => {
      const pdf = graphicsPdf("0 0 1 rg BT /Glyph 20 Tf 10 20 Td (AB) Tj 3 Tr (A) Tj 0 Tr (B) Tj ET",
        "/Font << /Glyph 5 0 R >>", [
          [5, "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 100 100] /FontMatrix [0.01 0 0 0.01 0 0] /FirstChar 65 /LastChar 66 /Widths [100 100] /Encoding 6 0 R /CharProcs << /Red 7 0 R /Stencil 8 0 R >> >>"],
          [6, "<< /Differences [65 /Red /Stencil] >>"],
          [7, pdfStream("", "100 0 d0 1 0 0 rg 0 0 60 100 re f")],
          [8, pdfStream("", "100 0 0 0 60 100 d1 1 0 0 rg 0 0 100 100 re f")],
        ]);
      const result = await probe(page, pdf, [[15, 70], [35, 70], [45, 70], [55, 70], [75, 70]]);
      assert.deepEqual(result.pixels, [
        [255, 0, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255], [255, 255, 255, 255], [0, 0, 255, 255],
      ]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["skips a malformed Type 3 glyph program without losing following glyphs", async () => {
      const pdf = graphicsPdf("0 1 0 rg BT /Glyph 20 Tf 10 20 Td (AB) Tj ET",
        "/Font << /Glyph 5 0 R >>", [
          [5, "<< /Type /Font /Subtype /Type3 /FontBBox [0 0 100 100] /FontMatrix [0.01 0 0 0.01 0 0] /FirstChar 65 /LastChar 66 /Widths [100 100] /Encoding << /Differences [65 /Bad /Good] >> /CharProcs << /Bad 6 0 R /Good 7 0 R >> >>"],
          [6, pdfStream("", "100 0 d0 BI /W 1 /H 1 /BPC 8 /CS /RGB /F /Fl ID x")],
          [7, pdfStream("", "100 0 0 0 60 100 d1 0 0 60 100 re f")],
        ]);
      const result = await probe(page, pdf, [[15, 70], [35, 70]]);
      assert.deepEqual(result.pixels, [[255, 255, 255, 255], [0, 255, 0, 255]]);
      assert.deepEqual(result.unsupported, ["Tf/Type3GlyphDecode"]);
    }],
    ["rasterizes a bounded function-based shading through its affine matrix", async () => {
      const pdf = graphicsPdf("/Sh sh", "/Shading << /Sh 5 0 R >>", [
        [5, "<< /ShadingType 1 /ColorSpace /DeviceRGB /Matrix [60 0 0 60 20 20] /Domain [0 1 0 1] /Function 6 0 R >>"],
        [6, pdfStream("/FunctionType 4 /Domain [0 1 0 1] /Range [0 1 0 1 0 1]", "{ exch 0 }")],
      ]);
      const points = [[10, 10], [35, 35], [65, 65]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.pixels[0], [255, 255, 255, 255]);
      assert.ok(result.pixels[1][0] > 170 && result.pixels[1][1] < 80);
      assert.ok(result.pixels[2][1] > 170 && result.pixels[2][0] < 80);
      assert.deepEqual(result.unsupported, []);
    }],
    ["evaluates singleton sampled functions without expanding irrelevant axes", async () => {
      const count = 16;
      const domain = Array(count).fill("0 1").join(" ");
      const sizes = Array(count).fill(1).join(" ");
      const channels = Array.from({ length: count }, (_, index) => `/Ink${index}`).join(" ");
      const pdf = graphicsPdf(`/Spot cs ${Array(count).fill(0).join(" ")} scn 0 0 100 100 re f`,
        `/ColorSpace << /Spot [/DeviceN [${channels}] /DeviceGray 5 0 R] >>`, [
          [5, pdfStream(`/FunctionType 0 /Domain [${domain}] /Range [0 1] /Size [${sizes}] /BitsPerSample 8`, "\x60")],
      ]);
      const points = [[15, 50], [85, 50]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.pixels, [[96, 96, 96, 255], [96, 96, 96, 255]]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["uses the last stitched interval at a repeated domain endpoint", async () => {
      const pdf = graphicsPdf("/Sh sh", "/Shading << /Sh 5 0 R >>", [
        [5, "<< /ShadingType 2 /ColorSpace /DeviceGray /Coords [10 0 50 0] /Extend [true true] /Function 6 0 R >>"],
        [6, "<< /FunctionType 3 /Domain [0 1] /Functions [7 0 R 8 0 R] /Bounds [1] /Encode [0 1 0 1] >>"],
        [7, "<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [0.25] /C1 [0.25] >>"],
        [8, "<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [0.75] /C1 [1] >>"],
      ]);
      const result = await probe(page, pdf, [[20, 50], [80, 50]]);
      assert.deepEqual(result.pixels, [[64, 64, 64, 255], [191, 191, 191, 255]]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["applies a tiling-pattern matrix once rather than transforming the tile twice", async () => {
      const pdf = graphicsPdf("/Pattern cs /Tile scn 0 0 100 100 re f", "/Pattern << /Tile 5 0 R >>", [
        [5, pdfStream("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10 /Matrix [1 0 0 1 5 0]",
          "1 0 0 rg 0 0 4 10 re f")],
      ]);
      const points = [[1, 50], [6, 50], [9, 50], [16, 50]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.pixels, [[255, 255, 255, 255], [255, 0, 0, 255], [255, 255, 255, 255], [255, 0, 0, 255]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, await probeReference(page, pdf, points));
    }],
    ["wraps the portion of a pattern tile that extends past its repeat step", async () => {
      const pdf = graphicsPdf("/Pattern cs /Tile scn 0 0 100 100 re f", "/Pattern << /Tile 5 0 R >>", [
        [5, pdfStream("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 15 10] /XStep 10 /YStep 10",
          "1 0 0 rg 11 0 3 10 re f")],
      ]);
      const result = await probe(page, pdf, [[2, 50], [7, 50], [12, 50], [17, 50]]);
      assert.deepEqual(result.pixels, [[255, 0, 0, 255], [255, 255, 255, 255], [255, 0, 0, 255], [255, 255, 255, 255]]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["resizes an over-wide JPEG to its display footprint without lifting the source pixel budget", async () => {
      const jpeg = Buffer.from(await page.evaluate(async () => {
        const canvas = new OffscreenCanvas(16, 4);
        const context = canvas.getContext("2d");
        context.fillStyle = "red";
        context.fillRect(0, 0, 16, 4);
        return [...new Uint8Array(await (await canvas.convertToBlob({ type: "image/jpeg" })).arrayBuffer())];
      }));
      const pdf = graphicsPdf("q 4 0 0 4 0 0 cm /Im Do Q", "/XObject << /Im 5 0 R >>", [
        [5, pdfStream("/Type /XObject /Subtype /Image /ColorSpace /DeviceRGB /Width 16 /Height 4 /BitsPerComponent 8 /Filter /DCTDecode", jpeg.toString("latin1"))],
      ]);
      const points = [[2, 98]];
      const result = await probe(page, pdf, points, { limits: { maxImageDimension: 4, maxImagePixels: 64 } });
      assert.deepEqual(result.unsupported, []);
      assert.ok(result.pixels[0][0] > 250 && result.pixels[0][1] < 5 && result.pixels[0][2] < 5);
      const blocked = await probe(page, pdf, points, { limits: { maxImageDimension: 4, maxImagePixels: 63 } });
      assert.ok(blocked.unsupported.includes("Do/ImageLimit"));
      assert.deepEqual(blocked.pixels, [[255, 255, 255, 255]]);
    }],
    ["uses the same DeviceN tint conversion for images and axial shadings", async () => {
      const pdf = graphicsPdf("q 100 0 0 50 0 50 cm /Photo Do Q q 0 0 100 50 re W n /Sh sh Q",
        "/XObject << /Photo 5 0 R >> /Shading << /Sh 7 0 R >>", [
          [5, pdfStream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/DeviceN [/A /B /C] /DeviceRGB 6 0 R]", "\xff\0\xff")],
          [6, pdfStream("/FunctionType 4 /Domain [0 1 0 1 0 1] /Range [0 1 0 1 0 1]", "{ pop exch 0 }")],
          [7, "<< /ShadingType 2 /ColorSpace [/DeviceN [/A /B /C] /DeviceRGB 6 0 R] /Coords [0 0 100 0] /Extend [true true] /Function 8 0 R >>"],
          [8, "<< /FunctionType 2 /Domain [0 1] /N 1 /C0 [1 0 1] /C1 [1 0 1] >>"],
        ]);
      const points = [[50, 25], [50, 75]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, [[0, 255, 0, 255], [0, 255, 0, 255]]);
      assert.deepEqual(result.pixels, await probeReference(page, pdf, points));
    }],
    ["streams oversized grayscale soft masks only when every sample is provably opaque", async () => {
      function fixture(samples, entries = "") {
        return graphicsPdf("0 0 1 rg 0 0 100 100 re f q 100 0 0 100 0 0 cm /Im Do Q",
          "/XObject << /Im 5 0 R >>", [
            [5, pdfStream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /SMask 6 0 R", "\xff\0\0")],
            [6, pdfStream(`/Type /XObject /Subtype /Image /Width 8 /Height 8 /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode ${entries}`,
              deflateSync(Buffer.from(samples)).toString("latin1"))],
          ]);
      }
      const limits = { maxImageDimension: 4, maxDecodedStreamBytes: 128, maxOpaqueMaskProbeBytes: 64 };
      const points = [[50, 50]];
      for (const [samples, entries] of [
        [Array(64).fill(255), ""],
        [Array(64).fill(0), "/Decode [1 0]"],
      ]) {
        const pdf = fixture(samples, entries);
        const result = await probe(page, pdf, points, { limits });
        assert.deepEqual(result.pixels, [[255, 0, 0, 255]]);
        assert.deepEqual(result.unsupported, []);
      }
      for (const [samples, budget] of [
        [[...Array(63).fill(255), 128], 64],
        [Array(63).fill(255), 64],
        [Array(65).fill(255), 64],
        [Array(64).fill(255), 63],
      ]) {
        const result = await probe(page, fixture(samples), points, { limits: { ...limits, maxOpaqueMaskProbeBytes: budget } });
        assert.deepEqual(result.pixels, [[0, 0, 255, 255]]);
        assert.ok(result.unsupported.includes("Do/ImageSoftMask"));
      }
    }],
    ["resolves an indirect luminosity backdrop without erasing the group", async () => {
      const pdf = graphicsPdf("0 0 1 rg 0 0 100 100 re f /GS gs 1 0 0 rg 0 0 100 100 re f",
        "/ExtGState << /GS << /SMask << /S /Luminosity /G 5 0 R /BC 6 0 R >> >> >>", [
          [5, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 100 100] /Group << /S /Transparency /I true /CS /DeviceRGB >>",
            "1 g 0 0 50 100 re f")],
          [6, "[0.2 0.2 0.2]"],
        ]);
      const points = [[25, 50], [75, 50]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.pixels, [[255, 0, 0, 255], [51, 0, 204, 255]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, await probeReference(page, pdf, points));
    }],
    ["applies a luminosity transfer to both painted mask pixels and the backdrop", async () => {
      const pdf = graphicsPdf("0 0 1 rg 0 0 100 100 re f /GS gs 1 0 0 rg 0 0 100 100 re f",
        "/ExtGState << /GS << /SMask << /S /Luminosity /G 5 0 R /BC [1] /TR 6 0 R >> >> >>", [
          [5, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 50 100] /Group << /S /Transparency /I true /CS /DeviceGray >>",
            "0 g 0 0 50 100 re f")],
          [6, "<< /FunctionType 2 /Domain [0 1] /Range [0 1] /C0 [0.25] /C1 [0.75] /N 1 >>"],
        ]);
      const points = [[25, 50], [75, 50]];
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, [[64, 0, 191, 255], [191, 0, 64, 255]]);
      const reference = await probeReference(page, pdf, points);
      assert.ok(reference.every((pixel, index) => pixel.every((value, channel) =>
        Math.abs(value - result.pixels[index][channel]) <= 1)), JSON.stringify(reference));
    }],
    ["applies an alpha-mask transfer outside its bounds without using the color backdrop", async () => {
      const pdf = graphicsPdf("0 0 1 rg 0 0 100 100 re f /GS gs 1 0 0 rg 0 0 100 100 re f",
        "/ExtGState << /GS << /SMask << /S /Alpha /G 5 0 R /BC [1] /TR 6 0 R >> >> >>", [
          [5, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 50 100] /Group << /S /Transparency /I true /CS /DeviceGray >>",
            "0 g 0 0 50 100 re f")],
          [6, "<< /FunctionType 2 /Domain [0 1] /Range [0 1] /C0 [0.25] /C1 [0.75] /N 1 >>"],
        ]);
      const result = await probe(page, pdf, [[25, 50], [75, 50]]);
      assert.deepEqual(result.pixels, [[191, 0, 64, 255], [64, 0, 191, 255]]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["resamples explicit stencil masks with PDF polarity and matches PDF.js", async () => {
      for (const [decode, expected] of [
        ["", [[255, 0, 0, 255], [0, 0, 255, 255]]],
        ["/Decode [1 0]", [[0, 0, 255, 255], [0, 255, 0, 255]]],
      ]) {
        const pdf = graphicsPdf("0 0 1 rg 0 0 100 100 re f q 100 0 0 100 0 0 cm /Im Do Q",
          "/XObject << /Im 5 0 R >>", [
            [5, pdfStream("/Type /XObject /Subtype /Image /Width 4 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Mask 6 0 R",
              "\xff\0\0\xff\0\0\0\xff\0\0\xff\0")],
            [6, pdfStream(`/Type /XObject /Subtype /Image /Width 2 /Height 1 /ImageMask true ${decode}`, "\x40")],
          ]);
        const points = [[12, 50], [87, 50]];
        const current = await probe(page, pdf, points);
        assert.deepEqual(current.unsupported, []);
        assert.equal(current.census["image:mask:explicit"], 1);
        assert.deepEqual(current.pixels, expected);
        assert.deepEqual(await probeReference(page, pdf, points), expected);
      }
    }],
    ["compares color-key ranges before RGB Decode and indexed palette lookup", async () => {
      const pdf = graphicsPdf(
        "0 0 1 rg 0 0 100 100 re f q 100 0 0 50 0 50 cm /Rgb Do Q q 100 0 0 50 0 0 cm /Indexed Do Q",
        "/XObject << /Rgb 5 0 R /Indexed 6 0 R >>", [
          [5, pdfStream("/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Mask [255 255 0 0 0 0] /Decode [1 0 1 0 1 0]",
            "\xff\0\0\0\0\xff")],
          [6, pdfStream("/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 1 /ColorSpace [/Indexed /DeviceRGB 1 <FF0000FF0000>] /Mask [0 0] /Decode [1 0]", "\x40")],
        ]);
      const points = [[15, 25], [85, 25], [15, 75], [85, 75]];
      const expected = [[0, 0, 255, 255], [255, 255, 0, 255], [0, 0, 255, 255], [255, 0, 0, 255]];
      const current = await probe(page, pdf, points);
      assert.deepEqual(current.pixels, expected);
      assert.deepEqual(current.unsupported, []);
      assert.equal(current.census["image:mask:color-key"], 2);
      assert.deepEqual(await probeReference(page, pdf, points), expected);
    }],
    ["preserves all five PNG predictor row filters and matches PDF.js", async () => {
      const width = 4;
      const rows = [
        [201, 49, 88, 123], [128, 222, 201, 78], [11, 55, 199, 222],
        [110, 231, 154, 90], [254, 44, 71, 133], [33, 242, 87, 14],
      ];
      const sequence = [4, 0, 1, 2, 3, 4];
      const encoded = Buffer.from(rows.flatMap((values, y) => [sequence[y], ...values.map((value, x) => {
        const left = values[x - 1] ?? 0, up = rows[y - 1]?.[x] ?? 0, upperLeft = rows[y - 1]?.[x - 1] ?? 0;
        const estimate = left + up - upperLeft;
        const paeth = [left, up, upperLeft].reduce((best, current) =>
          Math.abs(estimate - current) < Math.abs(estimate - best) ? current : best, left);
        return (value - [0, left, up, (left + up) >> 1, paeth][sequence[y]]) & 255;
      })]));
      const pdf = graphicsPdf("q 100 0 0 100 0 0 cm /Im Do Q", "/XObject << /Im 5 0 R >>", [
        [5, pdfStream(`/Type /XObject /Subtype /Image /Width ${width} /Height ${rows.length} /BitsPerComponent 8 /ColorSpace /DeviceGray /Filter /FlateDecode /DecodeParms << /Predictor 15 /Columns ${width} >>`,
          deflateSync(encoded).toString("latin1"))],
      ]);
      const points = rows.flatMap((row, y) => row.map((_, x) =>
        [Math.floor((x + 0.5) * 100 / width), Math.floor((y + 0.5) * 100 / rows.length)]));
      const expected = rows.flat().map((gray) => [gray, gray, gray, 255]);
      const result = await probe(page, pdf, points);
      assert.deepEqual(result.pixels, expected);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(await probeReference(page, pdf, points), expected);
    }],
    ["decodes wrapped JPEG filters and applies PDF component Decode values", async () => {
      const jpeg = Buffer.from(await page.evaluate(() => {
        const canvas = new OffscreenCanvas(2, 1), context = canvas.getContext("2d");
        context.fillStyle = "red";
        context.fillRect(0, 0, 2, 1);
        return canvas.convertToBlob({ type: "image/jpeg" }).then(async (blob) => [...new Uint8Array(await blob.arrayBuffer())]);
      }));
      const pdf = graphicsPdf("q 100 0 0 100 0 0 cm /Im Do Q", "/XObject << /Im 5 0 R >>", [
        [5, pdfStream("/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter [/FlateDecode /DCTDecode] /Decode [1 0 1 0 1 0]",
          deflateSync(jpeg).toString("latin1"))],
      ]);
      const result = await probe(page, pdf, [[40, 40]]);
      assert.deepEqual(result.unsupported, []);
      assert.ok(result.pixels[0][0] < 5 && result.pixels[0][1] > 250 && result.pixels[0][2] > 250, JSON.stringify(result));
      const noTransform = graphicsPdf("q 100 0 0 100 0 0 cm /Im Do Q", "/XObject << /Im 5 0 R >>", [
        [5, pdfStream("/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter [/FlateDecode /DCTDecode] /DecodeParms [null << /ColorTransform 0 >>]",
          deflateSync(jpeg).toString("latin1"))],
      ]);
      const points = [[40, 40]];
      const raw = await probe(page, noTransform, points);
      assert.deepEqual(raw.unsupported, []);
      assert.deepEqual(raw.pixels, await probeReference(page, noTransform, points));
      assert.ok(raw.pixels[0][0] < 100 && raw.pixels[0][2] > 250, JSON.stringify(raw));
    }],
    ["resamples a packed soft mask and removes its matte before compositing", async () => {
      const pdf = graphicsPdf("0 0 1 rg 0 0 100 100 re f q 100 0 0 100 0 0 cm /Im Do Q", "/XObject << /Im 5 0 R >>", [
        [5, pdfStream("/Type /XObject /Subtype /Image /Width 4 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /SMask 6 0 R",
          Buffer.from([255, 170, 170, 255, 170, 170, 255, 85, 85, 255, 85, 85]).toString("latin1"))],
        [6, pdfStream("/Type /XObject /Subtype /Image /Width 2 /Height 1 /BitsPerComponent 2 /ColorSpace /DeviceGray /Matte [1 1 1]",
          "\x60")],
      ]);
      const result = await probe(page, pdf, [[10, 50], [90, 50]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, [[85, 0, 170, 255], [170, 0, 85, 255]]);
    }],
    ["paints TrueType glyph IDs without ToUnicode and defers unused fonts", async () => {
      const result = await probe(page, subsetTrueTypePdf(true, true), [[15, 42]], { eagerFonts: false });
      assert.deepEqual(result.pixels, [[0, 0, 0, 255]]);
      assert.equal(result.fontsBeforeRender, 0);
      assert.equal(result.installedFonts, 1);
    }],
    ["paints a simple embedded Type 1 CharString without using a browser font", async () => {
      const header = "%!FontType1-1.0: Demo 1.0\n/FontMatrix [0.001 0 0 0.001 0 0] def\ncurrentfile eexec\n";
      const glyph = Buffer.from([139, 248, 236, 13, 139, 139, 21, 248, 236, 6, 248, 236, 7, 252, 236, 6, 9, 14]);
      const plain = Buffer.concat([Buffer.alloc(4), Buffer.from(`/lenIV -1 def\n/CharStrings 1 dict dup begin\n/A ${glyph.length} RD `),
        glyph, Buffer.from(" ND\nend\n")]);
      let state = 55665;
      const section = Uint8Array.from(plain, (value) => {
        const byte = value ^ (state >>> 8);
        state = ((byte + state) * 52845 + 22719) & 65535;
        return byte;
      });
      const font = header + Buffer.from(section).toString("latin1");
      const pdf = graphicsPdf("BT /F1 40 Tf 10 10 Td (A) Tj ET", "/Font << /F1 5 0 R >>", [
        [5, "<< /Type /Font /Subtype /Type1 /BaseFont /Demo /FirstChar 65 /LastChar 65 /Widths [600] /FontDescriptor 6 0 R >>"],
        [6, "<< /Type /FontDescriptor /FontName /Demo /FontFile 7 0 R >>"],
        [7, pdfStream(`/Length1 ${header.length} /Length2 ${section.length} /Length3 0`, font)],
      ]);
      const result = await probe(page, pdf, [[15, 75], [45, 75]]);
      assert.deepEqual(result.pixels, [[0, 0, 0, 255], [255, 255, 255, 255]]);
      assert.equal(result.installedFonts, 0);
      assert.deepEqual(result.unsupported, []);
    }],
    ["evaluates Separation calculator tints and multidimensional sampled DeviceN tints", async () => {
      const pdf = graphicsPdf(
        "/Spot cs 0.75 scn 0 0 50 100 re f /Multi cs 0 1 scn 50 0 50 100 re f",
        "/ColorSpace << /Spot [/Separation /SpotInk /DeviceRGB 5 0 R] /Multi [/DeviceN [/One /Two] /DeviceRGB 6 0 R] >>", [
          [5, pdfStream("/FunctionType 4 /Domain [0 1] /Range [0 1 0 1 0 1]", "{ 0 0 }")],
          [6, pdfStream("/FunctionType 0 /Domain [0 1 0 1] /Range [0 1 0 1 0 1] /Size [2 2] /BitsPerSample 8",
            "\0\0\0\xff\0\0\0\xff\0\xff\xff\0")],
        ]
      );
      const result = await probe(page, pdf, [[25, 50], [75, 50]]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels, [[191, 0, 0, 255], [0, 255, 0, 255]]);
    }],
    ["applies direct soft masks and composites a small non-isolated group over its backdrop", async () => {
      const pdf = graphicsPdf(
        "0 0 1 rg 0 0 100 100 re f q /Mask gs 1 0 0 rg 0 0 100 60 re f Q /GroupAlpha gs /G Do",
        "/ExtGState << /Mask << /SMask << /S /Alpha /G 5 0 R >> >> /GroupAlpha << /ca 0.5 >> >> /XObject << /G 6 0 R >>", [
          [5, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 40 60] /Group << /S /Transparency /I true >>", "0 0 40 60 re f")],
          [6, pdfStream("/Type /XObject /Subtype /Form /BBox [15 75 35 95] /Group << /S /Transparency /I false >> /Resources << /ExtGState << /Mul << /BM /Multiply >> >> >>",
            "/Mul gs 1 0 0 rg 15 75 20 20 re f 15 75 20 20 re f")],
        ]
      );
      const result = await probe(page, pdf, [[25, 70], [75, 70], [25, 15], [75, 15]], {
        limits: { maxTransparencyPixels: 6500 },
      });
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels.slice(0, 2), [[255, 0, 0, 255], [0, 0, 255, 255]]);
      assert.ok(result.pixels[2][2] >= 126 && result.pixels[2][2] <= 129, JSON.stringify(result));
      assert.deepEqual(result.pixels[3], [0, 0, 255, 255]);
    }],
    ["draws static text widget values with no appearance stream", async () => {
      const pdf = graphicsPdf("", "", [
        [5, "<< /Type /Annot /Subtype /Widget /Rect [25 25 75 75] /Parent 6 0 R /MK << /BG [1 1 0] >> >>"],
        [6, "<< /FT /Tx /V (TEXT) /Q 1 /DA (/F1 14 Tf 0 g) >>"],
      ], "/Annots [5 0 R]");
      const points = Array.from({ length: 60 }, (_, index) => [31 + index % 20 * 2, 46 + Math.floor(index / 20) * 3]);
      const result = await probe(page, pdf, [[28, 29], [10, 10], ...points]);
      assert.deepEqual(result.unsupported, []);
      assert.deepEqual(result.pixels.slice(0, 2), [[255, 255, 0, 255], [255, 255, 255, 255]]);
      assert.ok(result.pixels.slice(2).some(([r, g]) => r < 100 && g < 100));
    }],
    ["uses the latest trailer and object generations from an incremental cross-reference table", async () => {
      const base = pagePdf("1 0 0 rg 0 0 20 20 re f").toString("latin1");
      const previous = Number(/startxref\n(\d+)/.exec(base)[1]);
      const content = "0 0 1 rg 0 0 20 20 re f";
      const update = [
        [2, 0, "<< /Type /Pages /Kids [3 1 R] /Count 1 >>"],
        [3, 1, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Contents 6 0 R >>"],
        [5, 0, "<< /Type /Catalog /Pages 2 0 R >>"],
        [6, 0, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
      ];
      let source = base;
      const entries = update.map(([id, generation, value]) => {
        const offset = source.length;
        source += `${id} ${generation} obj\n${value}\nendobj\n`;
        return `${id} 1\n${String(offset).padStart(10, "0")} ${String(generation).padStart(5, "0")} n \n`;
      });
      const offset = source.length;
      source += `xref\n${entries.join("")}trailer\n<< /Size 7 /Root 5 0 R /Prev ${previous} >>\nstartxref\n${offset}\n%%EOF\n`;
      const result = await probe(page, Buffer.from(source, "latin1"), [[10, 10]], { repair: false });
      assert.equal(result.parseMode, "xref");
      assert.deepEqual(result.pixels, [[0, 0, 255, 255]]);
    }],
    ["resolves compressed page objects through a predicted cross-reference stream", async () => {
      const result = await probe(page, xrefStreamPdf(), [[10, 10]], { repair: false });
      assert.equal(result.parseMode, "xref");
      assert.deepEqual(result.pixels, [[0, 0, 0, 255]]);
    }],
    ["honors page units, transformed strokes, and deferred clipping", async () => {
      const pdf = graphicsPdf("10 w 25 25 50 50 re W S 0 1 0 rg 0 0 100 100 re f", "", [], "/UserUnit 2");
      const result = await probe(page, pdf, [[44, 100], [100, 100], [20, 100]]);
      assert.deepEqual(result.size, [200, 200]);
      assert.deepEqual(result.pixels, [[0, 0, 0, 255], [0, 255, 0, 255], [255, 255, 255, 255]]);
      const stroke = await probe(page, graphicsPdf("2 0 0 2 0 0 cm 4 w 10 25 m 40 25 l S"), [[50, 47], [50, 44]]);
      assert.deepEqual(stroke.pixels, [[0, 0, 0, 255], [255, 255, 255, 255]]);
    }],
    ["renders normal annotation appearances in their transformed rectangles", async () => {
      const content = "1 0 0 rg 0 0 10 20 re f";
      const pdf = graphicsPdf("", "", [
        [5, "<< /Type /Annot /Subtype /Widget /Rect [20 20 80 80] /AS /On /AP << /N << /On 6 0 R >> >> >>"],
        [6, pdfStream("/Type /XObject /Subtype /Form /BBox [0 0 10 20] /Matrix [0 1 -1 0 0 0]", content)],
      ], "/Annots [5 0 R]");
      const result = await probe(page, pdf, [[40, 40], [10, 10]]);
      assert.deepEqual(result.pixels, [[255, 0, 0, 255], [255, 255, 255, 255]]);
    }],
    ["paints raw and encoded inline images without interpreting their data as operators", async () => {
      const pdf = graphicsPdf(
        "q 50 0 0 100 0 0 cm BI /W 1 /H 1 /BPC 8 /CS /RGB ID \xff\0\0\nEI Q\n" +
        "q 50 0 0 100 50 0 cm BI /W 1 /H 1 /BPC 8 /CS /RGB /F /AHx ID 0000FF>\nEI Q"
      );
      const result = await probe(page, pdf, [[25, 50], [75, 50]]);
      assert.deepEqual(result.pixels, [[255, 0, 0, 255], [0, 0, 255, 255]]);
      assert.deepEqual(result.unsupported, []);
      assert.equal(result.census["image:inline"], 2);
    }],
    ["renders CCITT Group 3 and Group 4 runs and uses stencil polarity and fill color", async () => {
      const fax = (bits) => Buffer.from(bits.padEnd(Math.ceil(bits.length / 8) * 8, "0").match(/.{8}/g).map((octet) => parseInt(octet, 2))).toString("latin1");
      const image = (k, bytes, extra) => pdfStream(
        `/Type /XObject /Subtype /Image /Width 8 /Height 2 /BitsPerComponent 1 /Filter /CCITTFaxDecode /DecodeParms << /Columns 8 /K ${k} >> ${extra}`,
        fax(bytes)
      );
      const pdf = graphicsPdf(
        "q 100 0 0 50 0 50 cm /Scan Do Q q 0 0 1 rg 100 0 0 50 0 0 cm /Stencil Do Q",
        "/XObject << /Scan 5 0 R /Stencil 6 0 R >>", [
          [5, image(-1, "001101101111", "/ColorSpace /DeviceGray")],
          [6, image(0, "10110111011011", "/ImageMask true /Decode [1 0]")],
        ]
      );
      const result = await probe(page, pdf, [[25, 25], [75, 25], [25, 75], [75, 75]]);
      assert.deepEqual(result.pixels, [[255, 255, 255, 255], [0, 0, 0, 255], [0, 0, 255, 255], [255, 255, 255, 255]]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["paints a radial gradient, a colored tiling pattern, and a Gray matrix/TRC profile", async () => {
      const profile = Buffer.alloc(158);
      profile.writeUInt32BE(profile.length);
      profile.write("GRAY", 16); profile.write("XYZ ", 20); profile.write("acsp", 36);
      profile.writeUInt32BE(1, 128); profile.write("kTRC", 132);
      profile.writeUInt32BE(144, 136); profile.writeUInt32BE(14, 140);
      profile.write("curv", 144); profile.writeUInt32BE(1, 152); profile.writeUInt16BE(4 * 256, 156);
      const pdf = graphicsPdf(
        "q 0 50 100 50 re W n /Sh sh Q /Pattern cs /P scn 0 0 50 50 re f q 50 0 0 50 50 0 cm /Gray Do Q",
        "/Shading << /Sh 5 0 R >> /Pattern << /P 6 0 R >> /XObject << /Gray 7 0 R >>", [
          [5, "<< /ShadingType 3 /ColorSpace /DeviceRGB /Coords [50 75 0 50 75 25] /Extend [true true] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [0 0 1] /N 1 >> >>"],
          [6, pdfStream("/Type /Pattern /PatternType 1 /PaintType 1 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10", "0 1 0 rg 0 0 5 10 re f")],
          [7, pdfStream("/Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace [/ICCBased 8 0 R]", "\x80")],
          [8, pdfStream("/N 1", profile.toString("latin1"))],
        ]
      );
      const result = await probe(page, pdf, [[50, 25], [10, 25], [12, 72], [18, 72], [75, 75]]);
      assert.ok(result.pixels[0][0] > 240 && result.pixels[0][2] < 16, JSON.stringify(result));
      assert.deepEqual(result.pixels.slice(1, 4), [[0, 0, 255, 255], [0, 255, 0, 255], [255, 255, 255, 255]]);
      assert.ok(result.pixels[4].slice(0, 3).every((channel) => channel >= 69 && channel <= 73), JSON.stringify(result));
      assert.deepEqual(result.unsupported, []);
    }],
    ["clips unextended shadings and paints shading and uncolored tiling patterns", async () => {
      const gradient = "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [20 0 80 0] /Function << /FunctionType 2 /Domain [0 1] /C0 [1 0 0] /C1 [1 0 0] /N 1 >> >>";
      const pdf = graphicsPdf(
        "q /Pattern cs /Axial scn 0 50 100 50 re f Q /PC cs 0 0 1 /Tile scn 0 0 100 50 re f",
        `/ColorSpace << /PC [/Pattern /DeviceRGB] >> /Pattern << /Axial << /PatternType 2 /Shading ${gradient} >> /Tile 5 0 R >>`,
        [[5, pdfStream("/Type /Pattern /PatternType 1 /PaintType 2 /TilingType 1 /BBox [0 0 10 10] /XStep 10 /YStep 10", "0 0 5 10 re f")]]
      );
      const result = await probe(page, pdf, [[10, 25], [50, 25], [90, 25], [12, 72], [18, 72]]);
      assert.deepEqual(result.pixels, [
        [255, 255, 255, 255], [255, 0, 0, 255], [255, 255, 255, 255], [0, 0, 255, 255], [255, 255, 255, 255],
      ]);
      assert.deepEqual(result.unsupported, []);
    }],
    ["installs complete CID TrueType fonts in a Worker and releases them on destroy", async () => {
      const result = await page.evaluate(async () => {
        const module = new URL("/src/pdf-lite/index.js", location.href).href;
        const sample = new URL("/pdf-files/PDF.pdf", location.href).href;
        const blob = URL.createObjectURL(new Blob([`
          import { loadPdfCrumb } from ${JSON.stringify(module)};
          try {
            const pdf = await loadPdfCrumb(${JSON.stringify(sample)}, { repair: false });
            const canvas = new OffscreenCanvas(1, 1);
            await pdf.renderPage(0, canvas, { pixelRatio: 1 });
            const installed = pdf.audit().fonts.filter((font) => font.embeddedFontLoaded).length;
            const faces = self.fonts.size;
            pdf.destroy();
            let closed = false;
            try { await pdf.renderPage(0, canvas); } catch (error) { closed = error.name === "AbortError"; }
            postMessage({ width: canvas.width, installed, faces, remaining: self.fonts.size, closed });
          } catch (error) { postMessage({ error: error.message }); }
        `], { type: "application/javascript" }));
        const worker = new Worker(blob, { type: "module" });
        try {
          return await new Promise((resolve, reject) => {
            worker.onmessage = ({ data }) => resolve(data);
            worker.onerror = (error) => reject(new Error(error.message));
          });
        } finally {
          worker.terminate();
          URL.revokeObjectURL(blob);
        }
      });
      assert.deepEqual(result, { width: 595, installed: 7, faces: 7, remaining: 0, closed: true });
    }],
    ["keeps object delimiters inside a content stream", async () => {
      const result = await render(page, pagePdf("0 0 20 20 re f\n% endobj endstream\n"));
      assert.equal(result.pages, 1);
      assert.deepEqual(result.center, [0, 0, 0, 255]);
    }],
    ["paints fill and stroke on the same path", async () => {
      for (const operator of ["B", "B*", "b", "b*"]) {
        const result = await render(page, pagePdf(`5 5 10 10 re 1 0 0 rg 0 0 0 RG 2 w ${operator}`));
        assert.deepEqual(result.center, [255, 0, 0, 255], operator);
        assert.deepEqual(result.edge, [0, 0, 0, 255], operator);
      }
    }],
    ["paints CMYK fill and stroke and updates device color spaces", async () => {
      const content = [
        "0 1 1 0 k 0 0 20 20 re f",
        "0 0 0 1 K 2 w 3 3 14 14 re S",
        "1 0 1 0 k 20 0 20 20 re f",
        "1 1 0 0 k 40 0 20 20 re f",
        "0 0 0 1 k 60 0 20 20 re f",
        "0 0 0 0 k 80 0 20 20 re f",
        "1 1 0 0 k 1 0 0 rg 0 1 0 sc 0 20 20 20 re f",
        "0 1 1 0 k 0 g 0.5 sc 20 20 20 20 re f",
        "0 g q 0 0 0 1 k Q 0.5 sc 40 20 20 20 re f",
        "0 1 1 0 K 0 G 0.5 SC 2 w 65 24 10 10 re S",
      ].join("\n");
      const result = await page.evaluate(async (base64) => {
        const url = `data:application/pdf;base64,${base64}`;
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const { loadPdfJsDocument, renderPdfJsPage } = await import("/src/comparison.js");
        const pdf = await loadPdfCrumb(url);
        const reference = await loadPdfJsDocument(url);
        try {
          const actual = document.createElement("canvas");
          const expected = document.createElement("canvas");
          await pdf.renderPage(0, actual);
          await renderPdfJsPage(reference, 0, expected, 1);
          const points = [[10, 30], [3, 30], [30, 30], [50, 30], [70, 30], [90, 30],
            [10, 10], [30, 10], [50, 10], [65, 10]];
          const sample = (canvas) => {
            const context = canvas.getContext("2d");
            return points.map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data));
          };
          return {
            actual: sample(actual),
            expected: sample(expected),
            unsupported: Array.from((await pdf.renderPage(0, actual)).unsupportedOperators.keys()),
            features: (await pdf.censusPage(0)).features,
          };
        } finally {
          await reference.destroy();
        }
      }, pagePdf(content, [0, 0, 100, 40]).toString("base64"));
      assert.deepEqual(result.actual, [
        [255, 0, 0, 255], [0, 0, 0, 255], [0, 255, 0, 255],
        [0, 0, 255, 255], [0, 0, 0, 255], [255, 255, 255, 255],
        [0, 255, 0, 255], [128, 128, 128, 255], [128, 128, 128, 255],
        [128, 128, 128, 255],
      ]);
      for (const index of [5, 6, 7, 8, 9]) assert.deepEqual(result.actual[index], result.expected[index]);
      assert.ok(result.expected[0][0] > result.expected[0][1] && result.expected[0][0] > result.expected[0][2]);
      assert.ok(result.expected[2][1] > result.expected[2][0] && result.expected[2][1] > result.expected[2][2]);
      assert.ok(result.expected[3][2] > result.expected[3][0] && result.expected[3][2] > result.expected[3][1]);
      for (const index of [1, 4]) assert.ok(Math.max(...result.expected[index].slice(0, 3)) < 100);
      assert.deepEqual(result.unsupported, []);
      assert.equal(result.features["color:DeviceCMYK-fill"], 8);
      assert.equal(result.features["color:DeviceCMYK-stroke"], 2);
      assert.equal(result.features["operator:k"], undefined);
      assert.equal(result.features["operator:K"], undefined);
    }],
    ["composites isolated Forms with blend modes and luminosity soft masks", async () => {
      for (const variant of ["blend", "mask", "alpha", "shading"]) {
        const result = await page.evaluate(async (base64) => {
          const url = `data:application/pdf;base64,${base64}`;
          const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
          const { loadPdfJsDocument, renderPdfJsPage, paintDifferenceCanvas } = await import("/src/comparison.js");
          const pdf = await loadPdfCrumb(url);
          const reference = await loadPdfJsDocument(url);
          try {
            const left = document.createElement("canvas");
            const right = document.createElement("canvas");
            const output = await pdf.renderPage(0, left);
            await renderPdfJsPage(reference, 0, right, 1);
            const sample = (canvas) => [[10, 10], [30, 10]]
              .map(([x, y]) => Array.from(canvas.getContext("2d").getImageData(x, y, 1, 1).data));
            const diff = paintDifferenceCanvas(document.createElement("canvas"), left, right);
            return {
              actual: sample(left), expected: sample(right),
              strong: diff.substantialPixels / diff.totalPixels,
              unsupported: [...output.unsupportedOperators],
            };
          } finally {
            await reference.destroy();
          }
        }, transparencyPdf(variant).toString("base64"));
        assert.deepEqual(result.unsupported, [], JSON.stringify({ variant, result }));
        if (variant === "blend") {
          assert.deepEqual(result.actual, [[0, 0, 0, 255], [0, 0, 0, 255]]);
        } else if (variant === "alpha") {
          assert.deepEqual(result.actual, [[255, 0, 0, 255], [255, 0, 0, 255]]);
        } else {
          assert.deepEqual(result.actual[1], [0, 0, 255, 255]);
          if (variant === "mask") assert.deepEqual(result.actual[0], [255, 0, 0, 255]);
        }
        assert.ok(result.strong < 0.08, JSON.stringify({ variant, result }));
      }
      await assert.rejects(page.evaluate(async (base64) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const pdf = await loadPdfCrumb(`data:application/pdf;base64,${base64}`, {
          limits: { maxTransparencyPixels: 100 },
        });
        await pdf.renderPage(0, document.createElement("canvas"));
      }, transparencyPdf("mask").toString("base64")), /Transparency layer pixels/);
      await assert.rejects(page.evaluate(async (base64) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const pdf = await loadPdfCrumb(`data:application/pdf;base64,${base64}`, {
          limits: { maxActiveTransparencyPixels: 1500 },
        });
        await pdf.renderPage(0, document.createElement("canvas"));
      }, transparencyPdf("mask").toString("base64")), /Active transparency pixels/);
      const unsupported = await page.evaluate(async (base64) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const pdf = await loadPdfCrumb(`data:application/pdf;base64,${base64}`);
        const canvas = document.createElement("canvas");
        const output = await pdf.renderPage(0, canvas);
        return {
          operators: [...output.unsupportedOperators.keys()],
          pixel: Array.from(canvas.getContext("2d").getImageData(10, 10, 1, 1).data),
        };
      }, transparencyPdf("nonisolated-shading").toString("base64"));
      assert.ok(unsupported.operators.includes("Do/TransparencyNonIsolated"));
      assert.ok(unsupported.operators.includes("sh/NonIsolatedSoftMask"));
      assert.deepEqual(unsupported.pixel, [0, 0, 255, 255]);
    }],
    ["applies JPEG and decoded image soft masks before covering existing text", async () => {
      const jpeg = Buffer.from(await page.evaluate(() => {
        const canvas = document.createElement("canvas");
        canvas.width = 20;
        canvas.height = 1;
        const context = canvas.getContext("2d");
        context.fillStyle = "red";
        context.fillRect(0, 0, 20, 1);
        return canvas.toDataURL("image/jpeg").split(",")[1];
      }), "base64");
      // One-channel JPEG mask: ten black pixels followed by ten white pixels.
      const legacyJpegMask = Buffer.from(
        "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQEBAQH/wAALCAABABQBAREA/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/9oACAEBAAA/AP8AP/r/AF+v+DXH/lBR+wz/AN3M/wDrYf7QVfv9X//Z",
        "base64"
      );
      // Remove padding that was outside the declared quantization segment.
      const jpegMask = Buffer.concat([legacyJpegMask.subarray(0, 89), legacyJpegMask.subarray(101)]);
      const flateImage = deflateSync(Buffer.from(Array.from({ length: 20 }, () => [255, 0, 0]).flat()));
      for (const format of ["jpeg", "flate"]) {
        for (const maskFormat of ["flate", "jpeg"]) {
          for (const invert of [false, true]) {
            const pdf = maskedImagePdf(format === "jpeg" ? jpeg : flateImage, format, invert,
              false, maskFormat === "jpeg" ? jpegMask : null);
            const result = await page.evaluate(async (base64) => {
              const url = `data:application/pdf;base64,${base64}`;
              const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
              const { loadPdfJsDocument, renderPdfJsPage, paintDifferenceCanvas } = await import("/src/comparison.js");
              const document = await loadPdfCrumb(url);
              const reference = await loadPdfJsDocument(url);
              try {
                const actual = window.document.createElement("canvas");
                const expected = window.document.createElement("canvas");
                const output = await document.renderPage(0, actual);
                await renderPdfJsPage(reference, 0, expected, 1);
                const sample = (canvas) => [10, 30].map((x) =>
                  Array.from(canvas.getContext("2d").getImageData(x, 10, 1, 1).data));
                const difference = paintDifferenceCanvas(window.document.createElement("canvas"), actual, expected);
                return { actual: sample(actual), expected: sample(expected),
                  unsupported: [...output.unsupportedOperators.keys()],
                  strong: difference.substantialPixels / difference.totalPixels };
              } finally {
                await reference.destroy();
              }
            }, pdf.toString("base64"));
            assert.deepEqual(result.unsupported, [], JSON.stringify({ format, maskFormat, invert, result }));
            assert.deepEqual(result.actual[invert ? 1 : 0], [0, 0, 255, 255]);
            assert.ok(result.actual[invert ? 0 : 1][0] > 230, JSON.stringify(result));
            assert.ok(result.strong < 0.08, JSON.stringify({ format, maskFormat, invert, result }));
          }
        }
      }
      const invalid = await page.evaluate(async (base64) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const pdf = await loadPdfCrumb(`data:application/pdf;base64,${base64}`);
        const canvas = document.createElement("canvas");
        const output = await pdf.renderPage(0, canvas);
        return {
          unsupported: [...output.unsupportedOperators.keys()],
          pixel: Array.from(canvas.getContext("2d").getImageData(30, 10, 1, 1).data),
        };
      }, maskedImagePdf(jpeg, "jpeg", false, true).toString("base64"));
      assert.ok(invalid.unsupported.includes("Do/ImageSoftMask"));
      assert.deepEqual(invalid.pixel, [0, 0, 255, 255]);
    }],
    ["rejects canvas allocations above the pixel budget", async () => {
      assert.equal((await render(page, pagePdf(""), { maxPagePixels: 400 })).width, 20);
      await assert.rejects(
        render(page, pagePdf(""), { maxPagePixels: 399 }),
        /Page canvas pixels/
      );
      await assert.rejects(render(page, pagePdf("", [0, 0, 5000, 5000])), /Page canvas pixels/);
    }],
    ["respects row padding in packed indexed images", async () => {
      const result = await render(page, indexedImagePdf());
      assert.deepEqual(result.center, [255, 255, 255, 255]);
      assert.deepEqual(result.bottom, [255, 255, 255, 255]);
    }],
    ["renders padded grayscale images with their Decode polarity", async () => {
      for (const invert of [false, true]) {
        const result = await page.evaluate(async (base64) => {
          const url = `data:application/pdf;base64,${base64}`;
          const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
          const { loadPdfJsDocument, renderPdfJsPage } = await import("/src/comparison.js");
          const pdf = await loadPdfCrumb(url);
          const reference = await loadPdfJsDocument(url);
          try {
            const first = document.createElement("canvas");
            const second = document.createElement("canvas");
            await pdf.renderPage(0, first);
            await renderPdfJsPage(reference, 0, second, 1);
            const sample = (canvas) => {
              const context = canvas.getContext("2d");
              return [[5, 5], [15, 5], [5, 15], [15, 15]]
                .map(([x, y]) => Array.from(context.getImageData(x, y, 1, 1).data));
            };
            return { actual: sample(first), expected: sample(second) };
          } finally {
            await reference.destroy();
          }
        }, grayscaleImagePdf(invert).toString("base64"));
        const black = [0, 0, 0, 255];
        const white = [255, 255, 255, 255];
        assert.deepEqual(result.actual, invert
          ? [white, black, black, white]
          : [black, white, white, black]);
        assert.deepEqual(result.actual, result.expected);
      }
    }],
    ["reuses parsed page content and decoded image bitmaps within budget", async () => {
      const pdf = indexedImagePdf();
      const cached = await metrics(page, pdf);
      assert.equal(cached.first.bitmapCalls, 1);
      assert.equal(cached.bitmapCalls, 1);
      assert.equal(cached.cachedImages, 1);
      assert.equal(cached.cachedTokens, 1);
      const uncached = await metrics(page, pdf, { maxCachedContentBytes: 1, maxCachedImagePixels: 1 });
      assert.equal(uncached.bitmapCalls, 2);
      assert.equal(uncached.cachedImages, 0);
      assert.equal(uncached.cachedTokens, 0);
    }],
    ["evicts decoded images when the cache pixel budget fills", async () => {
      const result = await metrics(page, twoImagePdf(), { maxCachedImagePixels: 2 });
      assert.equal(result.first.bitmapCalls, 2);
      assert.equal(result.bitmapCalls, 4);
      assert.equal(result.cachedImages, 1);
    }],
    ["caches form tokens but still checks aborts on repeated renders", async () => {
      const pdf = formPdf();
      const result = await metrics(page, pdf);
      assert.equal(result.cachedTokens, 2);
      await assert.rejects(
        page.evaluate((base64) => window.renderThenAbort(base64), pdf.toString("base64")),
        /render cancelled/
      );
    }],
    ["batches glyphs only when font widths match browser advances", async () => {
      const browserWidth = await page.evaluate(() => {
        const context = document.createElement("canvas").getContext("2d");
        context.font = "normal 400 20px Arial, Helvetica, sans-serif";
        return context.measureText("A").width * 50;
      });
      const batched = await metrics(page, textPdf(browserWidth));
      assert.equal(batched.first.textCalls, 1);
      assert.equal(batched.textCalls, 2);
      const separate = await metrics(page, textPdf(browserWidth + 20));
      assert.equal(separate.first.textCalls, 12);
      const digitWidths = await page.evaluate(() => {
        const context = document.createElement("canvas").getContext("2d");
        context.font = "normal 400 20px Arial, Helvetica, sans-serif";
        return Array.from({ length: 10 }, (_, index) => context.measureText(String(index)).width * 50);
      });
      const digits = await metrics(page, textPdf(digitWidths.join(" "), "202620262026", 48));
      assert.equal(digits.first.textCalls, 1);
    }],
    ["renders embedded CID CFF glyphs with their PDF widths", async () => {
      for (const format of [0, 1, 2]) {
        const result = await page.evaluate(async (base64) => {
          const url = `data:application/pdf;base64,${base64}`;
          const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
          const { loadPdfJsDocument, paintDifferenceCanvas, renderPdfJsPage } = await import("/src/comparison.js");
          const lite = await loadPdfCrumb(url);
          const reference = await loadPdfJsDocument(url);
          try {
            const left = document.createElement("canvas");
            const right = document.createElement("canvas");
            await lite.renderPage(0, left);
            await renderPdfJsPage(reference, 0, right, 1);
            const { changedPixels, substantialPixels, totalPixels } =
              paintDifferenceCanvas(document.createElement("canvas"), left, right);
            const pixel = (canvas, x) => Array.from(canvas.getContext("2d").getImageData(x, 40, 1, 1).data);
            return {
              font: lite.audit().fonts[0], warnings: lite.warnings, changedPixels, substantialPixels,
              totalPixels, litePixel: pixel(left, 18), referencePixel: pixel(right, 18),
              secondLitePixel: pixel(left, 38), secondReferencePixel: pixel(right, 38),
            };
          } finally {
            await reference.destroy();
          }
        }, cidCffPdf("Identity-H", format).toString("base64"));
        assert.equal(result.font.embeddedFontFormat, "CIDFontType0C");
        assert.equal(result.font.embeddedFontLoaded, true, result.font.embeddedFontError);
        assert.deepEqual(result.warnings, []);
        assert.deepEqual(result.litePixel, [0, 0, 0, 255]);
        assert.deepEqual(result.referencePixel, [0, 0, 0, 255]);
        assert.deepEqual(result.secondLitePixel, [0, 0, 0, 255]);
        assert.deepEqual(result.secondReferencePixel, [0, 0, 0, 255]);
        assert.ok(result.substantialPixels / result.totalPixels < 0.05, JSON.stringify(result));
      }
    }],
    ["loads fonts declared only in nested Form resources", async () => {
      const result = await page.evaluate(async (base64) => {
        const url = `data:application/pdf;base64,${base64}`;
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const { loadPdfJsDocument, renderPdfJsPage, paintDifferenceCanvas } = await import("/src/comparison.js");
        const pdf = await loadPdfCrumb(url);
        const reference = await loadPdfJsDocument(url);
        try {
          const left = document.createElement("canvas");
          const right = document.createElement("canvas");
          await pdf.renderPage(0, left);
          await renderPdfJsPage(reference, 0, right, 1);
          const difference = paintDifferenceCanvas(document.createElement("canvas"), left, right);
          const census = await pdf.censusPage(0);
          return {
            fonts: pdf.audit().fonts, warnings: pdf.warnings,
            changedFraction: difference.substantialPixels / difference.totalPixels,
            formFontMissing: census.features["font:form-resource-uncollected"] || 0,
          };
        } finally {
          await reference.destroy();
        }
      }, cidCffPdf("Identity-H", 0, "rectangle", true).toString("base64"));
      assert.equal(result.fonts.length, 1);
      assert.equal(result.fonts[0].embeddedFontLoaded, true, result.fonts[0].embeddedFontError);
      assert.equal(result.formFontMissing, 0);
      assert.deepEqual(result.warnings, []);
      assert.ok(result.changedFraction < 0.05, JSON.stringify(result));
    }],
    ["installs embedded TrueType subsets without OS/2 for simple and CID text", async () => {
      for (const cid of [false, true]) {
        const result = await page.evaluate(async (base64) => {
          const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
          const pdf = await loadPdfCrumb(`data:application/pdf;base64,${base64}`);
          const canvas = document.createElement("canvas");
          await pdf.renderPage(0, canvas);
          const pixels = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
          let ink = 0;
          for (let index = 0; index < pixels.length; index += 4) if (pixels[index] < 128) ink += 1;
          return {
            font: pdf.audit().fonts[0],
            warnings: pdf.warnings,
            ink,
            pixel: Array.from(canvas.getContext("2d").getImageData(18, 40, 1, 1).data),
          };
        }, subsetTrueTypePdf(cid).toString("base64"));
        assert.equal(result.font.embeddedFontLoaded, true, JSON.stringify(result));
        assert.deepEqual(result.warnings, []);
        assert.deepEqual(result.pixel, [0, 0, 0, 255], JSON.stringify({ cid, result }));
      }
    }],
    ["reports CID CFF fonts that cannot be installed", async () => {
      for (const encoding of ["UnsupportedEncoding", "Identity-V"]) {
        const result = await page.evaluate(async (base64) => {
          const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
          const pdf = await loadPdfCrumb(`data:application/pdf;base64,${base64}`);
          return { font: pdf.audit().fonts[0], warnings: pdf.warnings };
        }, cidCffPdf(encoding).toString("base64"));
        assert.equal(result.font.embeddedFontLoaded, false);
        assert.match(result.font.embeddedFontError, new RegExp(`Unsupported CID CFF encoding ${encoding}`));
        assert.match(result.warnings.join("\n"), /Font F1 .*Unsupported CID CFF encoding/);
      }
    }],
    ["keeps embedded font families distinct between documents", async () => {
      const result = await page.evaluate(async ([firstBytes, secondBytes]) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const first = await loadPdfCrumb(`data:application/pdf;base64,${firstBytes}`);
        const second = await loadPdfCrumb(`data:application/pdf;base64,${secondBytes}`);
        const render = async (pdf) => {
          const canvas = document.createElement("canvas");
          await pdf.renderPage(0, canvas);
          return Array.from(canvas.getContext("2d").getImageData(12, 37, 1, 1).data);
        };
        return {
          firstFamily: [...first.fonts.values()][0].embeddedFontFamily,
          secondFamily: [...second.fonts.values()][0].embeddedFontFamily,
          firstPixel: await render(first),
          secondPixel: await render(second),
        };
      }, [cidCffPdf().toString("base64"), cidCffPdf("Identity-H", 0, "triangle").toString("base64")]);
      assert.notEqual(result.firstFamily, result.secondFamily);
      assert.deepEqual(result.firstPixel, [0, 0, 0, 255]);
      assert.deepEqual(result.secondPixel, [255, 255, 255, 255]);
    }],
    ["decrypts Standard R2 streams and strings before rendering", async () => {
      const result = await page.evaluate(async (base64) => {
        const url = `data:application/pdf;base64,${base64}`;
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const { loadPdfJsDocument, renderPdfJsPage, paintDifferenceCanvas } = await import("/src/comparison.js");
        const pdf = await loadPdfCrumb(url);
        const reference = await loadPdfJsDocument(url);
        try {
          const first = document.createElement("canvas");
          const second = document.createElement("canvas");
          await pdf.renderPage(0, first);
          await renderPdfJsPage(reference, 0, second, 1);
          const difference = paintDifferenceCanvas(document.createElement("canvas"), first, second);
          const pixel = (canvas) => Array.from(canvas.getContext("2d").getImageData(10, 10, 1, 1).data);
          return {
            pages: pdf.pages.length, title: pdf.objects.get(7).value.Title.hex,
            subject: pdf.objects.get(7).value.Subject.string,
            firstPixel: pixel(first), secondPixel: pixel(second),
            changedPixels: difference.changedPixels,
          };
        } finally {
          await reference.destroy();
        }
      }, standardR2Pdf().toString("base64"));
      assert.equal(result.pages, 1);
      assert.equal(Buffer.from(result.title, "hex").toString("latin1"), "Private title");
      assert.equal(result.subject, "Private subject");
      assert.deepEqual(result.firstPixel, [0, 0, 0, 255]);
      assert.deepEqual(result.secondPixel, [0, 0, 0, 255]);
      assert.ok(result.changedPixels < 80, JSON.stringify(result));
    }],
    ["rejects wrong passwords and unsupported encryption instead of rendering blank pages", async () => {
      const secured = standardR2Pdf({ password: "reader" }).toString("base64");
      const unsupported = standardR2Pdf({ revision: 3 }).toString("base64");
      await assert.rejects(page.evaluate(async (base64) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        await loadPdfCrumb(`data:application/pdf;base64,${base64}`);
      }, secured), /valid password is required/);
      await assert.rejects(page.evaluate(async (base64) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        await loadPdfCrumb(`data:application/pdf;base64,${base64}`);
      }, unsupported), /Unsupported PDF encryption/);
      const pageCounts = await page.evaluate(async (base64) => {
        const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
        const url = `data:application/pdf;base64,${base64}`;
        const user = await loadPdfCrumb(url, { password: "reader" });
        const owner = await loadPdfCrumb(url, { password: "owner" });
        return [user.pages.length, owner.pages.length, user.password, owner.password];
      }, secured);
      assert.deepEqual(pageCounts, [1, 1, null, null]);
    }],
    ["reuses the selected PDF across reader controls and invalidates on document change", async () => {
      const dev = await browser.newPage();
      let requests = 0;
      dev.on("request", (request) => {
        if (request.url().endsWith("/fixtures/pdf-lite-smoke.pdf")) requests += 1;
      });
      const rendered = () => dev.waitForFunction(() => document.getElementById("status").textContent.startsWith("Rendered "));
      try {
        await dev.goto(`${origin}/dev/index.html`);
        await rendered();
        assert.equal(requests, 1);
        await dev.locator("#scale-input").evaluate((input) => {
          input.value = "1.1";
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await dev.waitForFunction(() => document.getElementById("status").textContent.includes("Rendered ") &&
          document.querySelector("#page-stack canvas")?.style.width !== "0px");
        assert.equal(requests, 1);
        await dev.locator("#view-mode-select").selectOption("pdfjs");
        await rendered();
        const withPdfJs = requests;
        await dev.locator("#scale-input").evaluate((input) => {
          input.value = "1.2";
          input.dispatchEvent(new Event("input", { bubbles: true }));
        });
        await dev.waitForFunction(() => document.getElementById("status").textContent.includes("PDF.js mode") &&
          document.getElementById("status").textContent.startsWith("Rendered "));
        assert.equal(requests, withPdfJs);
        await dev.locator("#document-select").selectOption("pdf-lite-rotation");
        await dev.waitForFunction(() => document.getElementById("status").textContent.includes("rotation fixture") &&
          document.getElementById("status").textContent.startsWith("Rendered "));
        await dev.locator("#document-select").selectOption("pdf-lite-smoke");
        await rendered();
        assert.equal(requests, withPdfJs + 2);
      } finally {
        await dev.close();
      }
    }],
    ["renders only nearby canvases when the development reader scrolls a long PDF", async () => {
      const dev = await browser.newPage({ viewport: { width: 1100, height: 700 } });
      const pdf = pagePdf("0 0 20 20 re f", [0, 0, 640, 800], 18);
      await dev.route("**/fixtures/pdf-lite-smoke.pdf", (route) =>
        route.fulfill({ contentType: "application/pdf", body: pdf }));
      try {
        await dev.goto(`${origin}/dev/index.html`);
        await dev.locator("#page-range-input").fill("all");
        await dev.locator("#page-range-input").press("Enter");
        const frames = dev.locator("#page-stack .page-frame");
        await frames.nth(17).waitFor();
        await frames.first().locator("canvas").waitFor();
        assert.ok(await dev.locator("#page-stack canvas").count() < 5);
        await frames.last().scrollIntoViewIfNeeded();
        await frames.last().locator("canvas").waitFor();
        await frames.first().locator("canvas").waitFor({ state: "detached" });
        assert.ok(await dev.locator("#page-stack canvas").count() < 5);
      } finally {
        await dev.close();
      }
    }],
    ["compares local paths and marks shareable page coordinates", async () => {
      const compare = await browser.newPage();
      let pdfRequests = 0;
      let externalRequests = 0;
      compare.on("request", (request) => {
        if (request.url().endsWith("/fixtures/pdf-lite-smoke.pdf")) pdfRequests += 1;
        if (request.url().startsWith("https://example.com/")) externalRequests += 1;
      });
      try {
        await compare.goto(`${origin}/compare/index.html?pdf=../fixtures/pdf-lite-smoke.pdf&page=1&scale=1.25&font=stable`);
        await compare.waitForFunction(() => document.getElementById("status").textContent.startsWith("Rendered page 1"));
        assert.equal(await compare.locator("#scale").inputValue(), "1.25");
        assert.equal(await compare.locator("#font-mode").inputValue(), "stable");
        assert.equal(await compare.locator("#lite-pane canvas").count(), 1);
        assert.equal(await compare.locator("#pdfjs-pane canvas").count(), 1);
        assert.equal(await compare.locator("#difference-pane canvas").count(), 1);
        assert.match(await compare.locator("#report-output").inputValue(), /Strong differences \(>20\/255\): \d+ \/ \d+/);
        const loadedRequests = pdfRequests;
        await compare.locator("#lite-pane canvas").click({ position: { x: 8, y: 8 } });
        assert.equal(await compare.locator(".compare-marker").count(), 3);
        assert.match(await compare.locator("#report-output").inputValue(), /Marked location: \d+ × \d+ on pdf-crumb canvas/);
        await compare.locator("#scale").selectOption("1.5");
        await compare.waitForFunction(() => document.getElementById("report-output").value.includes("Scale: 1.5") &&
          document.getElementById("status").textContent.startsWith("Rendered page"));
        assert.equal(pdfRequests, loadedRequests);
        assert.equal(new URL(compare.url()).searchParams.get("scale"), "1.5");
        await compare.locator("#source-path").fill("https://example.com/private.pdf");
        await compare.locator("#source-form button").click();
        await compare.waitForFunction(() => document.getElementById("status").textContent.includes("Enter a PDF path on this server"));
        assert.equal(externalRequests, 0);
      } finally {
        await compare.close();
      }
    }],
    ["counts strong pixel differences separately from cosmetic differences", async () => {
      const result = await page.evaluate(async () => {
        const { paintDifferenceCanvas } = await import("/src/comparison.js");
        const left = document.createElement("canvas");
        const right = document.createElement("canvas");
        left.width = right.width = 2;
        left.height = right.height = 1;
        left.getContext("2d").fillStyle = "#ffffff";
        left.getContext("2d").fillRect(0, 0, 2, 1);
        const context = right.getContext("2d");
        context.fillStyle = "#eeeeee";
        context.fillRect(0, 0, 1, 1);
        context.fillStyle = "#dddddd";
        context.fillRect(1, 0, 1, 1);
        const { changedPixels, substantialPixels, totalPixels, redPixels, greenPixels } =
          paintDifferenceCanvas(document.createElement("canvas"), left, right);
        return { changedPixels, substantialPixels, totalPixels, redPixels, greenPixels };
      });
      assert.deepEqual(result, { changedPixels: 2, substantialPixels: 1, totalPixels: 2, redPixels: 2, greenPixels: 0 });
    }],
    ["compares an upload, navigates pages and copies a report without a blob URL", async () => {
      const compare = await browser.newPage();
      try {
        await compare.goto(`${origin}/compare/index.html?pdf=../fixtures/pdf-lite-smoke.pdf`);
        await compare.waitForFunction(() => document.getElementById("status").textContent.startsWith("Rendered page"));
        await compare.locator("#file-input").setInputFiles({
          name: "sample-upload.pdf",
          mimeType: "application/pdf",
          buffer: pagePdf("0 0 10 10 re f", [0, 0, 20, 20], 2),
        });
        await compare.waitForFunction(() => document.getElementById("status").textContent.startsWith("Rendered page 1 of 2"));
        await compare.locator("#next-page").click();
        await compare.waitForFunction(() => document.getElementById("status").textContent.startsWith("Rendered page 2 of 2"));
        const report = await compare.locator("#report-output").inputValue();
        assert.match(report, /PDF: sample-upload\.pdf/);
        assert.match(report, /Page: 2 \/ pdf-crumb 2, PDF\.js 2/);
        assert.match(report, /Local upload \(re-upload required; no shareable URL\)/);
        assert.doesNotMatch(report, /blob:/);
        await compare.context().grantPermissions(["clipboard-read", "clipboard-write"], { origin });
        await compare.locator("#copy-report").click();
        assert.equal((await compare.evaluate(() => navigator.clipboard.readText())).replace(/\r\n/g, "\n"), report);
        assert.equal(new URL(compare.url()).search, "");
        await compare.locator("#source-path").fill("../fixtures/pdf-lite-smoke.pdf");
        await compare.locator("#source-form button").click();
        await compare.waitForFunction(() => document.getElementById("status").textContent.startsWith("Rendered page 1 of 1"));
      } finally {
        await compare.close();
      }
    }],
    ["reports load failures instead of presenting an empty successful comparison", async () => {
      const compare = await browser.newPage();
      try {
        await compare.goto(`${origin}/compare/index.html?pdf=../pdf-files/missing.pdf`);
        await compare.waitForFunction(() => document.getElementById("status").textContent.includes("Neither renderer could open"));
        const report = await compare.locator("#report-output").inputValue();
        assert.match(report, /lite error: Could not fetch/);
        assert.match(report, /pdfjs error:/);
        assert.equal(await compare.locator("#difference-pane canvas").count(), 0);
      } finally {
        await compare.close();
      }
    }],
    ["rejects comparison canvases beyond the page pixel budget", async () => {
      const compare = await browser.newPage();
      try {
        await compare.goto(`${origin}/compare/index.html`);
        await compare.locator("#file-input").setInputFiles({
          name: "oversized.pdf",
          mimeType: "application/pdf",
          buffer: pagePdf("", [0, 0, 2100, 2100]),
        });
        await compare.waitForFunction(() => document.getElementById("status").textContent.includes("Comparison incomplete"));
        const report = await compare.locator("#report-output").inputValue();
        assert.match(report, /lite error: PDF limit exceeded: Page canvas pixels/);
        assert.match(report, /pdfjs error: Comparison page exceeds 4000000 pixels/);
        assert.equal(await compare.locator("#lite-pane canvas, #pdfjs-pane canvas").count(), 0);
      } finally {
        await compare.close();
      }
    }],
    ["does not replace an uploaded PDF when an older load finishes", async () => {
      let releaseSample;
      let sampleRequested;
      const requested = new Promise((resolve) => { sampleRequested = resolve; });
      const demo = await browser.newPage();
      await demo.route("**/pdf-files/PDF.pdf", (route) => {
        releaseSample = () => route.fulfill({
          status: 200,
          contentType: "application/pdf",
          body: pagePdf("", [0, 0, 20, 20], 2),
        });
        sampleRequested();
      });
      try {
        await demo.goto(`${origin}/dist/demo/index.html`);
        await requested;
        await demo.locator("#file-input").setInputFiles({
          name: "chosen.pdf",
          mimeType: "application/pdf",
          buffer: pagePdf("0 0 20 20 re f"),
        });
        await demo.getByText("1 / 1", { exact: true }).waitFor();
        await releaseSample();
        await demo.waitForLoadState("networkidle");
        assert.equal(await demo.locator("#status").textContent(), "1 / 1");
        assert.equal(await demo.locator("#next-button").isDisabled(), true);
      } finally {
        await demo.close();
      }
    }],
  ];

  for (const [name, test] of tests) {
    await test();
    console.log(`ok - ${name}`);
  }
} finally {
  await browser?.close();
  server.close();
}

function render(page, pdf, limits) {
  return page.evaluate(({ base64, limits }) => window.renderPdf(base64, limits), {
    base64: pdf.toString("base64"),
    limits,
  });
}

function probe(page, pdf, points, options = {}) {
  return page.evaluate(async ({ base64, points, options }) => {
    const { loadPdfCrumb } = await import("/src/pdf-lite/index.js");
    const pdf = await loadPdfCrumb(`data:application/pdf;base64,${base64}`, options);
    const canvas = document.createElement("canvas");
    try {
      const fontsBeforeRender = pdf.audit().fonts.length;
      const result = await pdf.renderPage(0, canvas, { pixelRatio: 1 });
      const context = canvas.getContext("2d");
      return {
        parseMode: pdf.audit().parseMode,
        fontsBeforeRender,
        installedFonts: pdf.audit().fonts.filter((font) => font.embeddedFontLoaded).length,
        size: [canvas.width, canvas.height],
        pixels: points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]),
        unsupported: [...result.unsupportedOperators.keys()],
        census: (await pdf.censusPage(0)).features,
      };
    } finally {
      pdf.destroy();
    }
  }, { base64: pdf.toString("base64"), points, options });
}

function probeReference(page, pdf, points) {
  return page.evaluate(async ({ base64, points }) => {
    const { loadPdfJsDocument, renderPdfJsPage } = await import("/src/comparison.js");
    const reference = await loadPdfJsDocument(`data:application/pdf;base64,${base64}`);
    const canvas = document.createElement("canvas");
    try {
      await renderPdfJsPage(reference, 0, canvas, 1);
      const context = canvas.getContext("2d");
      return points.map(([x, y]) => [...context.getImageData(x, y, 1, 1).data]);
    } finally {
      await reference.destroy();
    }
  }, { base64: pdf.toString("base64"), points });
}

function pdfStream(dictionary, content) {
  return `<< ${dictionary} /Length ${content.length} >>\nstream\n${content}\nendstream`;
}

function graphicsPdf(content, resources = "", objects = [], pageEntries = "") {
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Contents 4 0 R /Resources << ${resources} >> ${pageEntries} >>`],
    [4, pdfStream("", content)],
    ...objects,
  ]);
}

function xrefStreamPdf() {
  const page = "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Contents 4 0 R >>";
  const objects = [
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [4, pdfStream("", "0 0 20 20 re f")],
    [5, pdfStream("/Type /ObjStm /N 1 /First 4", `3 0 ${page}`)],
  ];
  let source = "%PDF-1.7\n";
  const offsets = new Map();
  for (const [id, value] of objects) {
    offsets.set(id, source.length);
    source += `${id} 0 obj\n${value}\nendobj\n`;
  }
  offsets.set(6, source.length);
  const rows = Buffer.alloc(7 * 5);
  for (const [id, offset] of offsets) {
    rows[id * 5 + 1] = 1;
    rows.writeUInt16BE(offset, id * 5 + 2);
  }
  rows[3 * 5 + 1] = 2;
  rows.writeUInt16BE(5, 3 * 5 + 2);
  const encoded = deflateSync(rows).toString("latin1");
  source += `6 0 obj\n${pdfStream("/Type /XRef /Size 7 /W [1 2 1] /Root 1 0 R /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 4 >>", encoded)}\nendobj\n`;
  source += `startxref\n${offsets.get(6)}\n%%EOF\n`;
  return Buffer.from(source, "latin1");
}

function metrics(page, pdf, limits) {
  return page.evaluate(({ base64, limits }) => window.renderMetrics(base64, limits), {
    base64: pdf.toString("base64"),
    limits,
  });
}

function textPdf(width, text = "AAAAAAAAAAAA", firstChar = 65) {
  const content = `BT /F1 20 Tf 1 3 Td (${text}) Tj ET`;
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 300 30] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"],
    [4, `<< /Type /Font /Subtype /Type1 /BaseFont /Arial /FirstChar ${firstChar} /Widths [${width}] >>`],
    [5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);
}

function pagePdf(content, mediaBox = [0, 0, 20, 20], count = 1) {
  const stream = Buffer.from(content, "latin1");
  const kids = Array.from({ length: count }, (_, index) => `${index + 5} 0 R`).join(" ");
  const pages = Array.from({ length: count }, (_, index) => [
    index + 5,
    `<< /Type /Page /Parent 2 0 R /MediaBox [${mediaBox.join(" ")}] /Resources << >> /Contents 4 0 R >>`,
  ]);
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, `<< /Type /Pages /Kids [${kids}] /Count ${count} >>`],
    [4, `<< /Length ${stream.length} >>\nstream\n${stream.toString("latin1")}\nendstream`],
    ...pages,
  ]);
}

function transparencyPdf(variant) {
  const background = "0 0 1 rg 0 0 40 20 re f";
  const pageContent = `${background} q /${variant === "blend" ? "Multiply" : "Mask"} gs /Fm Do Q`;
  const formContent = ["shading", "nonisolated-shading"].includes(variant) ? "/Sh sh" : "1 0 0 rg 0 0 40 20 re f";
  const maskContent = "1 g 0 0 20 20 re f 0 g 20 0 20 20 re f";
  const samples = Buffer.from([255, 0, 0, 0, 0, 255]);
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 40 20] /Resources << /XObject << /Fm 5 0 R >> /ExtGState << /Mask 6 0 R /Multiply 8 0 R >> >> /Contents 4 0 R >>"],
    [4, `<< /Length ${pageContent.length} >>\nstream\n${pageContent}\nendstream`],
    [5, `<< /Type /XObject /Subtype /Form /BBox [0 0 40 20] /Group << /S /Transparency ${variant === "nonisolated-shading" ? "" : "/I true"} /CS /DeviceRGB >> /Resources << /Shading << /Sh 9 0 R >> >> /Length ${formContent.length} >>\nstream\n${formContent}\nendstream`],
    [6, `<< /Type /ExtGState /SMask << /S /${variant === "alpha" ? "Alpha" : "Luminosity"} /G 7 0 R /BC [0 0 0] >> >>`],
    [7, `<< /Type /XObject /Subtype /Form /BBox [0 0 40 20] /Group << /S /Transparency /I true /CS /DeviceRGB >> /Length ${maskContent.length} >>\nstream\n${maskContent}\nendstream`],
    [8, "<< /Type /ExtGState /BM /Multiply >>"],
    [9, "<< /ShadingType 2 /ColorSpace /DeviceRGB /Coords [0 0 40 0] /Function 10 0 R /Extend [true true] >>"],
    [10, "<< /FunctionType 3 /Domain [0 1] /Functions [11 0 R] /Bounds [] /Encode [0 1] >>"],
    [11, `<< /FunctionType 0 /Domain [0 1] /Range [0 1 0 1 0 1] /Size [2] /BitsPerSample 8 /Decode [0 1 0 1 0 1] /Encode [0 1] /Length ${samples.length} >>\nstream\n${samples.toString("latin1")}\nendstream`],
  ]);
}

function maskedImagePdf(image, format, invert, invalidMask = false, jpegMask = null) {
  const content = "0 0 1 rg 0 0 40 20 re f q 40 0 0 20 0 0 cm /Im Do Q";
  const alpha = jpegMask || deflateSync(Buffer.from(Array.from({ length: 20 }, (_, index) => index < 10 ? 0 : 255)));
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 40 20] /Resources << /XObject << /Im 5 0 R >> >> /Contents 4 0 R >>"],
    [4, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [5, `<< /Type /XObject /Subtype /Image /Width 20 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /${format === "jpeg" ? "DCTDecode" : "FlateDecode"} /SMask 6 0 R /Length ${image.length} >>\nstream\n${image.toString("latin1")}\nendstream`],
    [6, `<< /Type /XObject /Subtype /Image /Width 20 /Height 1 /BitsPerComponent 8 /ColorSpace /${invalidMask ? "DeviceRGB" : "DeviceGray"} /Filter /${jpegMask ? "DCTDecode" : "FlateDecode"} ${invert ? "/Decode [1 0]" : ""} /Length ${alpha.length} >>\nstream\n${alpha.toString("latin1")}\nendstream`],
  ]);
}

function indexedImagePdf() {
  const content = "q 20 0 0 40 0 0 cm /Im1 Do Q";
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 40] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>"],
    [4, "<< /Type /XObject /Subtype /Image /Width 1 /Height 2 /BitsPerComponent 1 /ColorSpace [/Indexed /DeviceRGB 1 <000000FFFFFF>] /Length 2 >>\nstream\n\x80\x80\nendstream"],
    [5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);
}

function grayscaleImagePdf(invert) {
  const content = "q 30 0 0 20 0 0 cm /Im1 Do Q";
  const decode = invert ? "/Decode [1 0] " : "";
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 30 20] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>"],
    [4, `<< /Type /XObject /Subtype /Image /Width 3 /Height 2 /BitsPerComponent 1 /ColorSpace /DeviceGray ${decode}/Length 2 >>\nstream\n\x40\xA0\nendstream`],
    [5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);
}

function twoImagePdf() {
  const image = "<< /Type /XObject /Subtype /Image /Width 1 /Height 2 /BitsPerComponent 1 /ColorSpace [/Indexed /DeviceRGB 1 <000000FFFFFF>] /Length 2 >>\nstream\n\x80\x80\nendstream";
  const content = "q 10 0 0 40 0 0 cm /Im1 Do Q q 10 0 0 40 10 0 cm /Im2 Do Q";
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 40] /Resources << /XObject << /Im1 4 0 R /Im2 6 0 R >> >> /Contents 5 0 R >>"],
    [4, image],
    [5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
    [6, image],
  ]);
}

function formPdf() {
  const content = "/Fm1 Do";
  const form = "0 0 20 20 re f";
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Resources << /XObject << /Fm1 4 0 R >> >> /Contents 5 0 R >>"],
    [4, `<< /Type /XObject /Subtype /Form /BBox [0 0 20 20] /Length ${form.length} >>\nstream\n${form}\nendstream`],
    [5, `<< /Length ${content.length} >>\nstream\n${content}\nendstream`],
  ]);
}

function cidCffPdf(encoding = "Identity-H", charsetFormat = 0, shape = "rectangle", nestedForm = false) {
  const cff = cidCffFont(charsetFormat, shape);
  const text = "BT /F1 30 Tf 1 0 0 1 10 10 Tm <00410041> Tj ET";
  const pageContent = nestedForm ? "/Outer Do" : text;
  const toUnicode = "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfchar\n<0041> <0041>\nendbfchar\nendcmap\nend\nend";
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 80 60] /Resources << ${nestedForm ? "/XObject << /Outer 10 0 R >>" : "/Font << /F1 4 0 R >>"} >> /Contents 5 0 R >>`],
    [4, `<< /Type /Font /Subtype /Type0 /BaseFont /SyntheticCID /Encoding /${encoding} /DescendantFonts [6 0 R] /ToUnicode 8 0 R >>`],
    [5, `<< /Length ${pageContent.length} >>\nstream\n${pageContent}\nendstream`],
    [6, "<< /Type /Font /Subtype /CIDFontType0 /BaseFont /SyntheticCID /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 300 /W [65 [600]] >>"],
    [7, "<< /Type /FontDescriptor /FontName /SyntheticCID /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile3 9 0 R >>"],
    [8, `<< /Length ${toUnicode.length} >>\nstream\n${toUnicode}\nendstream`],
    [9, `<< /Length ${cff.length} /Subtype /CIDFontType0C >>\nstream\n${cff.toString("latin1")}\nendstream`],
    ...(nestedForm ? [
      [10, "<< /Type /XObject /Subtype /Form /BBox [0 0 80 60] /Resources << /XObject << /Inner 11 0 R >> >> /Length 9 >>\nstream\n/Inner Do\nendstream"],
      [11, `<< /Type /XObject /Subtype /Form /BBox [0 0 80 60] /Resources << /Font << /F1 4 0 R >> >> /Length ${text.length} >>\nstream\n${text}\nendstream`],
    ] : []),
  ]);
}

function subsetTrueTypePdf(cid, withGlyphIdsOnly = false, options = {}) {
  const font = syntheticTrueTypeSubset(options.compound);
  const glyphIds = Buffer.alloc(132);
  glyphIds.writeUInt16BE(1, 130);
  const text = options.text ?? `BT /F1 30 Tf 1 0 0 1 10 10 Tm ${cid ? withGlyphIdsOnly ? "<0041>" : "<0001>" : "(A)"} Tj ET`;
  const cmap = "/CIDInit /ProcSet findresource begin\nbegincmap\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n1 beginbfchar\n<0001> <0041>\nendbfchar\nendcmap\nend";
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 80 60] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>"],
    [4, cid
      ? `<< /Type /Font /Subtype /Type0 /BaseFont /SubsetTT /Encoding /Identity-H /DescendantFonts [6 0 R] ${withGlyphIdsOnly ? "" : "/ToUnicode 8 0 R"} >>`
      : "<< /Type /Font /Subtype /TrueType /BaseFont /SubsetTT /FirstChar 65 /LastChar 65 /Widths [600] /FontDescriptor 7 0 R >>"],
    [5, `<< /Length ${text.length} >>\nstream\n${text}\nendstream`],
    [6, `<< /Type /Font /Subtype /CIDFontType2 /BaseFont /SubsetTT /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor 7 0 R /DW 600 /W [65 [600]] /CIDToGIDMap ${withGlyphIdsOnly ? "10 0 R" : "/Identity"} >>`],
    [7, "<< /Type /FontDescriptor /FontName /SubsetTT /Flags 4 /FontBBox [0 0 1000 1000] /ItalicAngle 0 /Ascent 800 /Descent -200 /CapHeight 700 /StemV 80 /FontFile2 9 0 R >>"],
    [8, `<< /Length ${cmap.length} >>\nstream\n${cmap}\nendstream`],
    [9, `<< /Length ${font.length} >>\nstream\n${font.toString("latin1")}\nendstream`],
    ...(withGlyphIdsOnly ? [[10, pdfStream("", glyphIds.toString("latin1"))]] : []),
  ]);
}

function syntheticTrueTypeSubset(compound = false) {
  const glyphCount = compound ? 3 : 2;
  const head = Buffer.alloc(54);
  head.writeUInt32BE(0x00010000);
  head.writeUInt32BE(0x5f0f3cf5, 12);
  head.writeUInt16BE(1000, 18);
  head.writeInt16BE(600, 40);
  head.writeInt16BE(600, 42);
  head.writeInt16BE(1, 50);
  const hhea = Buffer.alloc(36);
  hhea.writeUInt32BE(0x00010000);
  hhea.writeInt16BE(800, 4);
  hhea.writeInt16BE(-200, 6);
  hhea.writeUInt16BE(600, 10);
  hhea.writeInt16BE(600, 16);
  hhea.writeUInt16BE(glyphCount, 34);
  const hmtx = Buffer.alloc(4 * glyphCount);
  for (let index = 0; index < glyphCount; index++) hmtx.writeUInt16BE(600, index * 4);
  const maxp = Buffer.alloc(32);
  maxp.writeUInt32BE(0x00010000);
  maxp.writeUInt16BE(glyphCount, 4);
  maxp.writeUInt16BE(4, 6);
  maxp.writeUInt16BE(1, 8);
  const glyph = Buffer.alloc(34);
  glyph.writeInt16BE(1, 0);
  glyph.writeInt16BE(600, 6);
  glyph.writeInt16BE(600, 8);
  glyph.writeUInt16BE(3, 10);
  glyph.fill(1, 14, 18);
  for (const [index, value] of [0, 600, 0, -600, 0, 0, 600, 0].entries()) {
    glyph.writeInt16BE(value, 18 + index * 2);
  }
  let glyf = glyph;
  const loca = Buffer.alloc(4 * (glyphCount + 1));
  loca.writeUInt32BE(glyph.length, 8);
  if (compound) {
    const component = Buffer.alloc(20);
    for (const [index, value] of [-1, 100, 100, 400, 400, 11, 1, 100, 100, 8192].entries()) {
      component.writeInt16BE(value, index * 2);
    }
    glyf = Buffer.concat([glyph, component]);
    loca.writeUInt32BE(glyf.length, 12);
  }
  const cmap = Buffer.alloc(274);
  cmap.writeUInt16BE(1, 2);
  cmap.writeUInt16BE(1, 4);
  cmap.writeUInt32BE(12, 8);
  cmap.writeUInt16BE(0, 12);
  cmap.writeUInt16BE(262, 14);
  cmap[18 + 65] = compound ? 2 : 1;
  const tables = new Map([["cmap", cmap], ["glyf", glyf], ["head", head], ["hhea", hhea],
    ["hmtx", hmtx], ["loca", loca], ["maxp", maxp]]);
  const entries = Array.from(tables).sort(([a], [b]) => a.localeCompare(b));
  const output = Buffer.alloc(12 + entries.length * 16 + entries.reduce((sum, [, bytes]) => sum + Math.ceil(bytes.length / 4) * 4, 0));
  output.writeUInt32BE(0x00010000);
  output.writeUInt16BE(entries.length, 4);
  let offset = 12 + entries.length * 16;
  entries.forEach(([tag, bytes], index) => {
    const record = 12 + index * 16;
    output.write(tag, record, 4, "latin1");
    output.writeUInt32BE(offset, record + 8);
    output.writeUInt32BE(bytes.length, record + 12);
    bytes.copy(output, offset);
    offset += Math.ceil(bytes.length / 4) * 4;
  });
  return output;
}

function cidCffFont(charsetFormat, shape) {
  const number = (value) => [28, (value >> 8) & 255, value & 255];
  const rectangle = [
    ...number(0), ...number(0), 21,
    ...number(600), ...number(0), ...number(0), ...number(600),
    ...number(-600), ...number(0), ...number(0), ...number(-600), 5, 14,
  ];
  const triangle = [
    ...number(0), ...number(0), 21,
    ...number(600), ...number(0), ...number(-300), ...number(600),
    ...number(-300), ...number(-600), 5, 14,
  ];
  const header = Buffer.from([1, 0, 4, 4]);
  const name = cffIndex([Buffer.from("SyntheticCID")]);
  const strings = cffIndex([Buffer.from("Adobe"), Buffer.from("Identity")]);
  const globalSubrs = Buffer.from([0, 0]);
  const charset = Buffer.from(charsetFormat === 0 ? [0, 0, 65] :
    charsetFormat === 1 ? [1, 0, 65, 0] : [2, 0, 65, 0, 0]);
  const fdSelect = Buffer.from([0, 0, 0]);
  const fdArray = cffIndex([Buffer.from([...number(0), ...number(0), 18])]);
  const charStrings = cffIndex([Buffer.from([14]), Buffer.from(shape === "triangle" ? triangle : rectangle)]);
  const topLength = 11 + 5 + 6 + 6 + 7 + 7;
  const topSize = cffIndex([Buffer.alloc(topLength)]).length;
  let offset = header.length + name.length + topSize + strings.length + globalSubrs.length;
  const charsetOffset = offset; offset += charset.length;
  const fdSelectOffset = offset; offset += fdSelect.length;
  const fdArrayOffset = offset; offset += fdArray.length;
  const charStringsOffset = offset;
  const long = (value) => [29, (value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255];
  const top = Buffer.from([
    ...number(391), ...number(392), ...number(0), 12, 30,
    ...number(66), 12, 34,
    ...long(charsetOffset), 15,
    ...long(charStringsOffset), 17,
    ...long(fdArrayOffset), 12, 36,
    ...long(fdSelectOffset), 12, 37,
  ]);
  assert.equal(top.length, topLength);
  return Buffer.concat([header, name, cffIndex([top]), strings, globalSubrs, charset, fdSelect, fdArray, charStrings]);
}

function cffIndex(entries) {
  const offsets = [1];
  for (const entry of entries) offsets.push(offsets.at(-1) + entry.length);
  assert.ok(offsets.at(-1) < 256);
  return Buffer.concat([Buffer.from([0, entries.length, 1, ...offsets]), ...entries]);
}

function standardR2Pdf({ password = "", revision = 2 } = {}) {
  const padding = Buffer.from("28bf4e5e4e758a4164004e56fffa01082e2e00b6d0683e802f0ca9fe6453697a", "hex");
  const padded = (text) => Buffer.concat([Buffer.from(text, "latin1"), padding]).subarray(0, 32);
  const hash = (data) => createHash("md5").update(data).digest();
  const owner = testRc4(hash(padded("owner")).subarray(0, 5), padded(password));
  const id = Buffer.from("112233445566778899aabbccddeeff00", "hex");
  const permissions = Buffer.alloc(4);
  permissions.writeInt32LE(-4);
  const key = hash(Buffer.concat([padded(password), owner, permissions, id])).subarray(0, 5);
  const user = testRc4(key, padding);
  const objectKey = (id) => hash(Buffer.concat([key, Buffer.from([id & 255, id >> 8 & 255, id >> 16 & 255, 0, 0])])).subarray(0, 10);
  const text = "q 20 0 0 20 0 0 cm /Im0 Do Q";
  const image = deflateSync(Buffer.from([0, 0, 0]));
  const encryptedText = testRc4(objectKey(4), Buffer.from(text, "latin1"));
  const encryptedImage = testRc4(objectKey(5), image);
  const encryptedTitle = testRc4(objectKey(7), Buffer.from("Private title", "latin1"));
  const encryptedSubject = testRc4(objectKey(7), Buffer.from("Private subject", "latin1"));
  const subjectLiteral = Array.from(encryptedSubject, (byte) => `\\${byte.toString(8).padStart(3, "0")}`).join("");
  return buildPdf([
    [1, "<< /Type /Catalog /Pages 2 0 R >>"],
    [2, "<< /Type /Pages /Kids [3 0 R] /Count 1 >>"],
    [3, "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 20 20] /Resources << /XObject << /Im0 5 0 R >> >> /Contents 4 0 R >>"],
    [4, `<< /Length ${encryptedText.length} >>\nstream\n${encryptedText.toString("latin1")}\nendstream`],
    [5, `<< /Type /XObject /Subtype /Image /Width 1 /Height 1 /BitsPerComponent 8 /ColorSpace /DeviceRGB /Filter /FlateDecode /Length ${encryptedImage.length} >>\nstream\n${encryptedImage.toString("latin1")}\nendstream`],
    [6, `<< /Filter /Standard /V ${revision === 2 ? 1 : 2} /R ${revision} /O <${owner.toString("hex")}> /U <${user.toString("hex")}> /P -4 >>`],
    [7, `<< /Title <${encryptedTitle.toString("hex")}> /Subject (${subjectLiteral}) >>`],
  ], `/Encrypt 6 0 R /ID [<${id.toString("hex")}> <${id.toString("hex")}>] /Info 7 0 R`);
}

function testRc4(key, input) {
  const state = Array.from({ length: 256 }, (_, index) => index);
  let j = 0;
  for (let i = 0; i < 256; i += 1) {
    j = (j + state[i] + key[i % key.length]) % 256;
    [state[i], state[j]] = [state[j], state[i]];
  }
  let i = 0;
  j = 0;
  return Buffer.from(Uint8Array.from(input, (byte) => {
    i = (i + 1) % 256;
    j = (j + state[i]) % 256;
    [state[i], state[j]] = [state[j], state[i]];
    return byte ^ state[(state[i] + state[j]) % 256];
  }));
}

function buildPdf(objects, trailerEntries = "") {
  let source = "%PDF-1.4\n";
  const offsets = new Map();
  for (const [id, value] of objects) {
    offsets.set(id, source.length);
    source += `${id} 0 obj\n${value}\nendobj\n`;
  }
  const xrefOffset = source.length;
  const size = Math.max(...offsets.keys()) + 1;
  source += `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let id = 1; id < size; id += 1) {
    source += offsets.has(id) ? `${String(offsets.get(id)).padStart(10, "0")} 00000 n \n` : "0000000000 00000 f \n";
  }
  source += `trailer\n<< /Size ${size} /Root 1 0 R ${trailerEntries} >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  return Buffer.from(source, "latin1");
}

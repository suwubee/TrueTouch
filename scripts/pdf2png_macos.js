// Render every page of a PDF to PNG with macOS PDFKit.
// usage: osascript -l JavaScript pdf2png.js <in.pdf> <outDir> <prefix> [scale]
ObjC.import('Quartz');
ObjC.import('AppKit');
function run(argv) {
  const [inPath, outDir, prefix, scaleArg] = argv;
  const scale = Number(scaleArg || 2.5);
  const doc = $.PDFDocument.alloc.initWithURL($.NSURL.fileURLWithPath(inPath));
  if (!doc || doc.isNil()) return 'cannot open ' + inPath;
  const n = doc.pageCount;
  const out = [];
  for (let i = 0; i < n; i++) {
    const page = doc.pageAtIndex(i);
    const box = page.boundsForBox($.kPDFDisplayBoxMediaBox);
    const w = Math.round(box.size.width * scale), h = Math.round(box.size.height * scale);
    const rep = $.NSBitmapImageRep.alloc.initWithBitmapDataPlanesPixelsWidePixelsHighBitsPerSampleSamplesPerPixelHasAlphaIsPlanarColorSpaceNameBytesPerRowBitsPerPixel(
      null, w, h, 8, 4, true, false, $.NSDeviceRGBColorSpace, 0, 0);
    const ctx = $.NSGraphicsContext.graphicsContextWithBitmapImageRep(rep);
    $.NSGraphicsContext.saveGraphicsState;
    $.NSGraphicsContext.setCurrentContext(ctx);
    const cg = ctx.CGContext;
    $.CGContextSetRGBFillColor(cg, 1, 1, 1, 1);
    $.CGContextFillRect(cg, $.CGRectMake(0, 0, w, h));
    $.CGContextScaleCTM(cg, scale, scale);
    page.drawWithBoxToContext($.kPDFDisplayBoxMediaBox, cg);
    $.NSGraphicsContext.restoreGraphicsState;
    const png = rep.representationUsingTypeProperties($.NSBitmapImageFileTypePNG, $());
    const file = outDir + '/' + prefix + '-p' + (i + 1) + '.png';
    png.writeToFileAtomically(file, true);
    out.push(file + ' ' + w + 'x' + h);
  }
  return out.join('\n');
}

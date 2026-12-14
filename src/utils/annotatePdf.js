// Writes the reader's highlights into a copy of the PDF as standard Highlight
// annotations, so they show up (with colour and comment) in any PDF reader.
import { EncryptedPDFError, PDFDocument, PDFHexString, PDFName, PDFString } from "pdf-lib"
import { mergeHighlightRects } from "./highlightRects.js"

// Swatch colours of the viewer; on screen they are painted at this opacity.
const HIGHLIGHT_RGB = {
  yellow: [250, 204, 21],
  green: [74, 222, 128],
  blue: [96, 165, 250],
  pink: [244, 114, 182],
}
const SCREEN_ALPHA = 0.38
const AUTHOR = "Paper Vault"

export class ProtectedPdfError extends Error {}

// The swatch colour as it looks over white paper in the viewer, ready to be
// multiplied over the page: the same tint, and the text stays readable.
export function inkColor(name) {
  const rgb = HIGHLIGHT_RGB[name] || HIGHLIGHT_RGB.yellow
  return rgb.map(channel => Math.round((1 - SCREEN_ALPHA * (1 - channel / 255)) * 1000) / 1000)
}

// A point given as fractions of the displayed page (left→right, top→bottom),
// in PDF user space. `view` is the visible box [x0, y0, x1, y1], as pdf.js uses.
export function displayToPdf(u, v, view, rotation = 0) {
  const [x0, y0, x1, y1] = view
  const width = x1 - x0
  const height = y1 - y0
  switch (((rotation % 360) + 360) % 360) {
    case 90: return [x0 + v * width, y0 + u * height]
    case 180: return [x0 + (1 - u) * width, y0 + v * height]
    case 270: return [x0 + (1 - v) * width, y0 + (1 - u) * height]
    default: return [x0 + u * width, y0 + (1 - v) * height]
  }
}

// QuadPoints run top-left, top-right, bottom-left, bottom-right in reading order.
export function rectToQuad(rect, view, rotation) {
  const left = rect.x
  const right = rect.x + rect.width
  const top = rect.y
  const bottom = rect.y + rect.height
  return [
    ...displayToPdf(left, top, view, rotation),
    ...displayToPdf(right, top, view, rotation),
    ...displayToPdf(left, bottom, view, rotation),
    ...displayToPdf(right, bottom, view, rotation),
  ].map(n => Math.round(n * 100) / 100)
}

function quadBounds(quads) {
  const xs = quads.flatMap(q => [q[0], q[2], q[4], q[6]])
  const ys = quads.flatMap(q => [q[1], q[3], q[5], q[7]])
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)]
}

// Same box pdf.js shows: the crop box clipped to the media box.
function visibleBox(page) {
  const crop = page.getCropBox()
  const media = page.getMediaBox()
  const x0 = Math.max(crop.x, media.x)
  const y0 = Math.max(crop.y, media.y)
  const x1 = Math.min(crop.x + crop.width, media.x + media.width)
  const y1 = Math.min(crop.y + crop.height, media.y + media.height)
  return x1 > x0 && y1 > y0 ? [x0, y0, x1, y1] : [media.x, media.y, media.x + media.width, media.y + media.height]
}

function addHighlightAnnotation(doc, page, highlight, quads, withComment) {
  const context = doc.context
  const color = inkColor(highlight.color)
  const rect = quadBounds(quads)

  // Explicit appearance, so readers that do not draw highlights themselves still show it.
  const fill = quads.map(q => {
    const [x0, y0, x1, y1] = quadBounds([q])
    return `${x0} ${y0} ${x1 - x0} ${y1 - y0} re`
  }).join("\n")
  const appearance = context.register(context.stream(`/GS0 gs\n${color.join(" ")} rg\n${fill}\nf\n`, {
    Type: "XObject",
    Subtype: "Form",
    BBox: rect,
    Resources: { ExtGState: { GS0: { Type: "ExtGState", BM: "Multiply", CA: 1, ca: 1 } } },
  }))

  const annotation = context.obj({
    Type: "Annot",
    Subtype: "Highlight",
    Rect: rect,
    QuadPoints: quads.flat(),
    C: color,
    CA: 1,
    F: 4, // print
    AP: { N: appearance },
  })
  annotation.set(PDFName.of("P"), page.ref)
  annotation.set(PDFName.of("T"), PDFHexString.fromText(AUTHOR))
  annotation.set(PDFName.of("NM"), PDFHexString.fromText(`paper-vault-${highlight.id}`))
  const created = new Date(highlight.createdAt)
  if (!Number.isNaN(created.getTime())) annotation.set(PDFName.of("M"), PDFString.fromDate(created))
  const comment = withComment ? String(highlight.comment || "").trim() : ""
  if (comment) annotation.set(PDFName.of("Contents"), PDFHexString.fromText(comment))

  page.node.addAnnot(context.register(annotation))
}

// Returns the annotated PDF bytes and how many highlights went into it.
export async function annotatePdf(bytes, highlights = []) {
  let doc
  try {
    doc = await PDFDocument.load(bytes, { updateMetadata: false })
  } catch (error) {
    if (error instanceof EncryptedPDFError) throw new ProtectedPdfError("PDF protegido")
    throw error
  }

  const pages = doc.getPages()
  let count = 0
  for (const highlight of highlights) {
    const byPage = new Map()
    for (const rect of mergeHighlightRects(highlight?.rects)) {
      const page = pages[rect.page - 1]
      if (!page) continue
      if (!byPage.has(page)) byPage.set(page, [])
      byPage.get(page).push(rect)
    }
    // A passage that crosses pages becomes one annotation per page; the comment goes on the first.
    let first = true
    for (const [page, rects] of byPage) {
      const view = visibleBox(page)
      const rotation = page.getRotation().angle
      addHighlightAnnotation(doc, page, highlight, rects.map(rect => rectToQuad(rect, view, rotation)), first)
      first = false
    }
    if (byPage.size > 0) count++
  }

  return { bytes: await doc.save(), count }
}

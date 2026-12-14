import test from 'node:test'
import assert from 'node:assert/strict'
import { PDFDocument, PDFName, degrees } from 'pdf-lib'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { annotatePdf, displayToPdf, inkColor } from '../src/utils/annotatePdf.js'

const close = (actual, expected, message) => assert.ok(Math.abs(actual - expected) < 1e-3, `${message}: ${actual} ≠ ${expected}`)

async function fixture(setup) {
  const doc = await PDFDocument.create()
  setup(doc)
  return doc.save()
}

async function open(bytes) {
  return getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise
}

test('display fractions map back to the same spot pdf.js shows, at every rotation', async () => {
  for (const rotation of [0, 90, 180, 270]) {
    const bytes = await fixture(doc => {
      const page = doc.addPage([300, 500])
      page.setCropBox(20, 40, 250, 400)
      page.setRotation(degrees(rotation))
    })
    const pdf = await open(bytes)
    const page = await pdf.getPage(1)
    const viewport = page.getViewport({ scale: 1 })
    for (const [u, v] of [[0, 0], [1, 1], [0.25, 0.7], [0.9, 0.1]]) {
      const [x, y] = displayToPdf(u, v, page.view, rotation)
      const [vx, vy] = viewport.convertToViewportPoint(x, y)
      close(vx / viewport.width, u, `rotation ${rotation} u`)
      close(vy / viewport.height, v, `rotation ${rotation} v`)
    }
    await pdf.destroy()
  }
})

test('highlights become Highlight annotations with colour, comment and position', async () => {
  const bytes = await fixture(doc => {
    doc.addPage([200, 400])
    doc.addPage([200, 400]).setRotation(degrees(90))
  })
  const highlights = [
    {
      id: 'a1', color: 'green', comment: 'Ponto central — ver §2', text: 'trecho', createdAt: '2026-12-01T10:00:00Z',
      rects: [
        { page: 1, x: 0.1, y: 0.2, width: 0.5, height: 0.05 },
        { page: 2, x: 0.3, y: 0.6, width: 0.2, height: 0.04 },
      ],
    },
    { id: 'b2', color: 'unknown', comment: '', text: 'x', rects: [{ page: 1, x: 0.2, y: 0.5, width: 0.3, height: 0.05 }] },
    { id: 'gone', color: 'blue', comment: '', text: 'y', rects: [{ page: 9, x: 0, y: 0, width: 0.1, height: 0.1 }] },
  ]

  const { bytes: out, count } = await annotatePdf(bytes, highlights)
  assert.equal(count, 2)

  const pdf = await open(out)
  const page1 = await pdf.getPage(1)
  const page2 = await pdf.getPage(2)
  const annots1 = (await page1.getAnnotations()).filter(a => a.subtype === 'Highlight')
  const annots2 = (await page2.getAnnotations()).filter(a => a.subtype === 'Highlight')
  assert.equal(annots1.length, 2)
  assert.equal(annots2.length, 1)

  const green = annots1.find(a => a.contentsObj.str)
  assert.equal(green.contentsObj.str, 'Ponto central — ver §2')
  assert.equal(green.titleObj.str, 'Paper Vault')
  assert.deepEqual(Array.from(green.color), inkColor('green').map(c => Math.round(c * 255)))
  // Comment only on the first page of a passage that spans pages.
  assert.equal(annots2[0].contentsObj.str, '')

  // Unknown colours fall back to yellow.
  const fallback = annots1.find(a => !a.contentsObj.str)
  assert.deepEqual(Array.from(fallback.color), inkColor('yellow').map(c => Math.round(c * 255)))

  // The annotation lands where the reader marked it, including on the rotated page.
  for (const [page, annot, rect] of [[page1, green, highlights[0].rects[0]], [page2, annots2[0], highlights[0].rects[1]]]) {
    const viewport = page.getViewport({ scale: 1 })
    const [left, top, right, bottom] = viewport.convertToViewportRectangle(annot.rect)
    close(Math.min(left, right) / viewport.width, rect.x, 'left')
    close(Math.min(top, bottom) / viewport.height, rect.y, 'top')
    close(Math.abs(right - left) / viewport.width, rect.width, 'width')
    close(Math.abs(bottom - top) / viewport.height, rect.height, 'height')
  }
  await pdf.destroy()

  // Highlights are drawn with an appearance stream that multiplies over the page.
  const doc = await PDFDocument.load(out)
  const annotDict = doc.getPage(0).node.Annots().lookup(0)
  assert.ok(annotDict.lookup(PDFName.of('AP')).lookup(PDFName.of('N')))
})

test('keeps the existing annotations of the page', async () => {
  const bytes = await fixture(doc => {
    const page = doc.addPage([200, 200])
    const link = doc.context.register(doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [10, 10, 50, 30], Border: [0, 0, 0] }))
    page.node.addAnnot(link)
  })
  const { bytes: out } = await annotatePdf(bytes, [{ id: 'c', color: 'pink', rects: [{ page: 1, x: 0.5, y: 0.5, width: 0.2, height: 0.1 }] }])
  const pdf = await open(out)
  const subtypes = (await (await pdf.getPage(1)).getAnnotations()).map(a => a.subtype).sort()
  assert.deepEqual(subtypes, ['Highlight', 'Link'])
  await pdf.destroy()
})

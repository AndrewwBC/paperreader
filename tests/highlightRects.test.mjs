import test from 'node:test'
import assert from 'node:assert/strict'
import { mergeHighlightRects } from '../src/utils/highlightRects.js'

const area = r => r.width * r.height
function overlapArea(a, b) {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y)
  return Math.max(0, w) * Math.max(0, h)
}

test('overlapping, nested and duplicate rects of a line become one box', () => {
  const out = mergeHighlightRects([
    { page: 1, x: 0.1, y: 0.10, width: 0.20, height: 0.02 },
    { page: 1, x: 0.25, y: 0.101, width: 0.20, height: 0.019 },
    { page: 1, x: 0.1, y: 0.10, width: 0.20, height: 0.02 },
    { page: 1, x: 0.15, y: 0.098, width: 0.05, height: 0.026 },
  ])
  assert.equal(out.length, 1)
  assert.ok(Math.abs(out[0].x - 0.1) < 1e-9 && Math.abs(out[0].width - 0.35) < 1e-9)
})

test('result never overlaps itself and keeps pages and lines separate', () => {
  const out = mergeHighlightRects([
    { page: 1, x: 0.1, y: 0.10, width: 0.5, height: 0.022 },
    { page: 1, x: 0.1, y: 0.115, width: 0.5, height: 0.022 },
    { page: 1, x: 0.1, y: 0.13, width: 0.3, height: 0.022 },
    { page: 2, x: 0.1, y: 0.10, width: 0.5, height: 0.022 },
  ])
  assert.equal(out.filter(r => r.page === 2).length, 1)
  const p1 = out.filter(r => r.page === 1)
  assert.ok(p1.length >= 2)
  for (let i = 0; i < p1.length; i++) for (let j = i + 1; j < p1.length; j++) {
    assert.ok(overlapArea(p1[i], p1[j]) < 1e-12)
  }
  assert.ok(out.every(r => area(r) > 0))
})

// Merges overlapping selection rectangles (fractions of the page) into
// non-overlapping line boxes, so a highlight paints each pixel only once.
const LINE_OVERLAP = 0.5   // vertical overlap (of the shorter rect) to share a line
const H_GAP = 0.004        // horizontal gap (page fraction) bridged inside a line

const bottom = r => r.y + r.height
const right = r => r.x + r.width

function mergePage(rects) {
  const sorted = rects.slice().sort((a, b) => a.y - b.y || a.x - b.x)

  // 1. Group into lines by vertical overlap.
  const lines = []
  for (const rect of sorted) {
    const line = lines.find(l => {
      const overlap = Math.min(bottom(l), bottom(rect)) - Math.max(l.y, rect.y)
      return overlap >= LINE_OVERLAP * Math.min(l.height, rect.height)
    })
    if (line) {
      line.items.push(rect)
      const top = Math.min(line.y, rect.y)
      line.height = Math.max(bottom(line), bottom(rect)) - top
      line.y = top
    } else {
      lines.push({ y: rect.y, height: rect.height, items: [rect] })
    }
  }

  // 2. Union horizontally overlapping / touching items of each line.
  const boxes = []
  for (const line of lines) {
    const items = line.items.slice().sort((a, b) => a.x - b.x)
    let current = null
    for (const item of items) {
      if (current && item.x <= current.right + H_GAP) {
        current.right = Math.max(current.right, right(item))
      } else {
        if (current) boxes.push(current)
        current = { x: item.x, right: right(item), y: line.y, bottom: line.y + line.height }
      }
    }
    if (current) boxes.push(current)
  }

  // 3. Trim vertical overlap between boxes of neighbouring lines.
  boxes.sort((a, b) => a.y - b.y || a.x - b.x)
  for (let i = 0; i < boxes.length; i++) {
    for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i]
      const b = boxes[j]
      if (b.y >= a.bottom) continue
      if (b.x >= a.right || a.x >= b.right) continue
      if (b.y >= a.y && b.bottom <= a.bottom) continue
      const mid = (Math.max(a.y, b.y) + Math.min(a.bottom, b.bottom)) / 2
      if (b.y > a.y) {
        a.bottom = mid
        b.y = mid
      }
    }
  }

  return boxes
}

export function mergeHighlightRects(rects = []) {
  const byPage = new Map()
  for (const rect of rects) {
    if (![rect?.x, rect?.y, rect?.width, rect?.height].every(Number.isFinite)) continue
    if (!byPage.has(rect.page)) byPage.set(rect.page, [])
    byPage.get(rect.page).push(rect)
  }

  const result = []
  for (const [page, list] of byPage) {
    for (const box of mergePage(list)) {
      if (box.bottom - box.y <= 0 || box.right - box.x <= 0) continue
      result.push({ page, x: box.x, y: box.y, width: box.right - box.x, height: box.bottom - box.y })
    }
  }
  return result
}

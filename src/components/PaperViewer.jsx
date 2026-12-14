import { useEffect, useRef, useState, useCallback } from "react"
import { getDocument, TextLayer } from "../utils/pdfjs"
import { mergeHighlightRects } from "../utils/highlightRects"
import styles from "./PaperViewer.module.css"

const MIN_SCALE = 0.5
const MAX_SCALE = 4.0
const STEP = 0.25
// Same per-canvas pixel budget the PDF.js viewer uses on desktop.
const MAX_CANVAS_PIXELS = 2 ** 25
// Wait for the zoom gesture to settle before re-rendering at full resolution.
const RENDER_DEBOUNCE_MS = 120
// Keep a destination slightly below the toolbar instead of flush against it.
const LINK_TARGET_OFFSET = 40

const clamp01 = value => Math.max(0, Math.min(1, value))
const clampScale = value => Math.min(MAX_SCALE, Math.max(MIN_SCALE, Math.round(value * 100) / 100))
const currentDpr = () => window.devicePixelRatio || 1

function sizePage(div, base, scale) {
  div.style.setProperty("--total-scale-factor", String(scale))
  div.style.width = `${Math.floor(base.width * scale)}px`
  div.style.height = `${Math.floor(base.height * scale)}px`
}

// Device pixels per CSS pixel: the screen's density, limited by the canvas budget.
function outputScaleFor(base, scale) {
  const cssPixels = base.width * base.height * scale * scale
  return Math.min(currentDpr(), Math.sqrt(MAX_CANVAS_PIXELS / cssPixels))
}

// Reading position as a point on a page, so it survives zoom changes.
function locatePoint(container, scroll, offsetX, offsetY) {
  const bounds = scroll.getBoundingClientRect()
  const clientX = bounds.left + offsetX
  const clientY = bounds.top + offsetY
  const pages = container.querySelectorAll("[data-page-number]")
  let found = null
  for (const div of pages) {
    found = div
    if (clientY <= div.getBoundingClientRect().bottom) break
  }
  if (!found) return null
  const rect = found.getBoundingClientRect()
  return {
    page: Number(found.dataset.pageNumber),
    // Not clamped: a point in the gap between pages must come back to the same spot.
    fx: (clientX - rect.left) / rect.width,
    fy: (clientY - rect.top) / rect.height,
    offsetX,
    offsetY,
  }
}

function restorePoint(container, scroll, anchor) {
  const page = container.querySelector(`[data-page-number="${anchor.page}"]`)
  if (!page) return
  const bounds = scroll.getBoundingClientRect()
  const rect = page.getBoundingClientRect()
  scroll.scrollTop += rect.top + anchor.fy * rect.height - (bounds.top + anchor.offsetY)
  scroll.scrollLeft += rect.left + anchor.fx * rect.width - (bounds.left + anchor.offsetX)
}

// Clickable areas of a link annotation, as fractions of the page.
function linkBoxes(annotation, base) {
  const quads = annotation.quadPoints?.length >= 8 ? annotation.quadPoints : null
  const rects = []
  if (quads) {
    for (let i = 0; i + 7 < quads.length; i += 8) {
      const xs = [quads[i], quads[i + 2], quads[i + 4], quads[i + 6]]
      const ys = [quads[i + 1], quads[i + 3], quads[i + 5], quads[i + 7]]
      rects.push([Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)])
    }
  } else {
    rects.push(annotation.rect)
  }
  return rects.map(rect => {
    const [x1, y1, x2, y2] = base.convertToViewportRectangle(rect)
    const left = clamp01(Math.min(x1, x2) / base.width)
    const top = clamp01(Math.min(y1, y2) / base.height)
    return {
      left,
      top,
      width: clamp01(Math.max(x1, x2) / base.width) - left,
      height: clamp01(Math.max(y1, y2) / base.height) - top,
    }
  }).filter(box => box.width > 0 && box.height > 0)
}

// "Artigo.pdf" -> "Artigo (anotado).pdf"
function annotatedFileName(name) {
  const stem = String(name || "paper").replace(/\.pdf$/i, "")
  return `${stem} (anotado).pdf`
}

const HIGHLIGHT_COLORS = ["yellow", "green", "blue", "pink"]
const HIGHLIGHT_LABELS = { yellow: "Amarelo", green: "Verde", blue: "Azul", pink: "Rosa" }

export function PaperViewer({
  srcUrl,
  downloadUrl,
  fileName,
  highlights = [],
  onHighlightsChange,
  focusHighlightRequest,
}) {
  const containerRef = useRef(null)
  const scrollRef = useRef(null)
  const pdfRef = useRef(null)
  const scaleRef = useRef(1.5)
  const highlightsRef = useRef(highlights)
  const onHighlightsChangeRef = useRef(onHighlightsChange)
  const pageMetaRef = useRef(new Map()) // pageNumber -> { page, baseViewport }
  const observerRef = useRef(null)
  const renderQueueRef = useRef([])
  const renderingRef = useRef(false)
  const disposedRef = useRef(false)
  const zoomAnchorRef = useRef(null)
  const appliedScaleRef = useRef(1.5)
  const backStackRef = useRef([])
  const [backCount, setBackCount] = useState(0)
  const [scale, setScale] = useState(1.5)
  const [ready, setReady] = useState(false)
  const [loadError, setLoadError] = useState(null)
  const [selectionCandidate, setSelectionCandidate] = useState(null)
  const [highlightColor, setHighlightColor] = useState("yellow")
  const [exporting, setExporting] = useState(false)
  const [exportError, setExportError] = useState(null)

  useEffect(() => {
    highlightsRef.current = highlights
  }, [highlights])

  useEffect(() => {
    onHighlightsChangeRef.current = onHighlightsChange
  }, [onHighlightsChange])

  useEffect(() => {
    if (focusHighlightRequest?.id == null) return

    const highlight = highlightsRef.current.find(item => String(item.id) === String(focusHighlightRequest.id))
    const firstRect = highlight?.rects?.[0]
    const container = containerRef.current
    const scroll = scrollRef.current
    const page = container?.querySelector(`[data-page-number="${firstRect?.page}"]`)
    if (firstRect == null || page == null || scroll == null) return

    container.querySelectorAll(`.${styles.highlightMarkActive}`).forEach(mark => {
      mark.classList.remove(styles.highlightMarkActive)
    })
    container.querySelectorAll(`[data-highlight-id="${CSS.escape(String(highlight.id))}"]`).forEach(mark => {
      mark.classList.add(styles.highlightMarkActive)
    })

    const scrollBounds = scroll.getBoundingClientRect()
    const pageBounds = page.getBoundingClientRect()
    const target = scroll.scrollTop
      + pageBounds.top
      - scrollBounds.top
      + firstRect.y * pageBounds.height
      - scroll.clientHeight * 0.3

    scroll.scrollTo({
      top: Math.max(0, target),
      behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
    })
  }, [focusHighlightRequest, ready])

  const removeHighlight = useCallback(id => {
    const next = highlightsRef.current.filter(highlight => highlight.id !== id)
    highlightsRef.current = next
    onHighlightsChangeRef.current?.(next)
  }, [])

  const renderHighlightOverlays = useCallback(() => {
    const container = containerRef.current
    if (!container) return

    container.querySelectorAll(`.${styles.highlightLayer}`).forEach(layer => {
      layer.innerHTML = ""
    })

    container.querySelectorAll(`.${styles.highlightInkLayer}`).forEach(canvas => {
      canvas.remove()
    })

    for (const highlight of highlightsRef.current) {
      for (const rect of mergeHighlightRects(highlight.rects)) {
        const page = container.querySelector(`[data-page-number="${rect.page}"]`)
        const layer = page?.querySelector(`.${styles.highlightLayer}`)
        if (!layer) continue

        const pageCanvas = page.querySelector(`:scope > .${styles.pageCanvas}`)
        let inkCanvas = page.querySelector(`.${styles.highlightInkLayer}`)

        if (pageCanvas && !inkCanvas) {
          inkCanvas = document.createElement("canvas")
          inkCanvas.className = styles.highlightInkLayer
          inkCanvas.width = pageCanvas.width
          inkCanvas.height = pageCanvas.height
          page.appendChild(inkCanvas)
        }

        const mark = document.createElement("button")
        mark.type = "button"
        mark.className = styles.highlightMark
        mark.dataset.color = highlight.color || "yellow"
        mark.dataset.highlightId = highlight.id
        mark.style.left = `${rect.x * 100}%`
        mark.style.top = `${rect.y * 100}%`
        mark.style.width = `${rect.width * 100}%`
        mark.style.height = `${rect.height * 100}%`
        mark.title = "Remover marcação"
        mark.setAttribute("aria-label", `Remover marcação: ${highlight.text.slice(0, 80)}`)
        mark.addEventListener("click", event => {
          event.preventDefault()
          event.stopPropagation()
          removeHighlight(highlight.id)
        })
        layer.appendChild(mark)

        if (pageCanvas && inkCanvas) {
          const x = Math.max(0, Math.floor(rect.x * pageCanvas.width))
          const y = Math.max(0, Math.floor(rect.y * pageCanvas.height))
          const width = Math.min(pageCanvas.width - x, Math.ceil(rect.width * pageCanvas.width))
          const height = Math.min(pageCanvas.height - y, Math.ceil(rect.height * pageCanvas.height))

          if (width > 0 && height > 0) {
            inkCanvas.getContext("2d")?.drawImage(
              pageCanvas,
              x, y, width, height,
              x, y, width, height
            )
          }
        }
      }
    }
  }, [removeHighlight])

  const clearPage = useCallback(div => {
    div.pdfRenderTask?.cancel()
    div.pdfTextLayer?.cancel()
    div.pdfTextLayer = null
    div.querySelectorAll("canvas").forEach(canvas => {
      canvas.width = 0
      canvas.height = 0
      canvas.remove()
    })
    div.querySelectorAll(`.${styles.textLayer}`).forEach(layer => layer.remove())
    div.dataset.renderedScale = ""
    div.dataset.renderedDpr = ""
  }, [])

  const isRenderCurrent = useCallback(div => (
    div.dataset.renderedScale === String(scaleRef.current)
    && div.dataset.renderedDpr === String(currentDpr())
  ), [])

  const enqueueRender = useCallback(pageNumber => {
    const div = containerRef.current?.querySelector(`[data-page-number="${pageNumber}"]`)
    if (!div || !pageMetaRef.current.has(pageNumber)) return
    if (isRenderCurrent(div)) return
    if (div.dataset.visible !== "1") return
    if (!renderQueueRef.current.includes(pageNumber)) renderQueueRef.current.push(pageNumber)
  }, [isRenderCurrent])

  const scrollToPagePoint = useCallback((pageNumber, fy, fx = null) => {
    const scroll = scrollRef.current
    const page = containerRef.current?.querySelector(`[data-page-number="${pageNumber}"]`)
    if (!scroll || !page) return null

    const bounds = scroll.getBoundingClientRect()
    const rect = page.getBoundingClientRect()
    const position = {
      top: Math.max(0, scroll.scrollTop + rect.top - bounds.top + fy * rect.height - LINK_TARGET_OFFSET),
    }
    if (fx != null && rect.width > scroll.clientWidth) {
      position.left = Math.max(0, scroll.scrollLeft + rect.left - bounds.left + fx * rect.width - LINK_TARGET_OFFSET)
    }
    scroll.scrollTo(position)
    return page
  }, [])

  const followDestination = useCallback(async dest => {
    const pdf = pdfRef.current
    const container = containerRef.current
    const scroll = scrollRef.current
    if (!pdf || !container || !scroll) return

    const explicit = typeof dest === "string" ? await pdf.getDestination(dest) : dest
    if (!Array.isArray(explicit) || pdfRef.current !== pdf) return

    const [ref, mode, ...args] = explicit
    let pageIndex = null
    if (Number.isInteger(ref)) pageIndex = ref
    else if (ref && typeof ref === "object") pageIndex = await pdf.getPageIndex(ref).catch(() => null)
    const meta = pageMetaRef.current.get((pageIndex ?? -1) + 1)
    if (!meta || pdfRef.current !== pdf) return

    let x = null
    let y = null
    switch (mode?.name) {
      case "XYZ": [x, y] = args; break
      case "FitH":
      case "FitBH": [y] = args; break
      case "FitV":
      case "FitBV": [x] = args; break
      case "FitR": x = args[0]; y = args[3]; break
      default: break
    }
    const [vx, vy] = meta.base.convertToViewportPoint(x ?? 0, y ?? 0)
    const fx = x == null ? null : clamp01(vx / meta.base.width)
    const fy = y == null ? 0 : clamp01(vy / meta.base.height)

    const here = locatePoint(container, scroll, scroll.clientWidth / 2, 0)
    if (here) {
      backStackRef.current.push(here)
      setBackCount(backStackRef.current.length)
    }

    const page = scrollToPagePoint(pageIndex + 1, fy, fx)
    if (!page) return
    const flash = document.createElement("div")
    flash.className = styles.linkTargetFlash
    flash.style.top = `${fy * 100}%`
    page.appendChild(flash)
    flash.addEventListener("animationend", () => flash.remove())
    setTimeout(() => flash.remove(), 3000)
  }, [scrollToPagePoint])

  function goBack() {
    const container = containerRef.current
    const scroll = scrollRef.current
    const position = backStackRef.current.pop()
    setBackCount(backStackRef.current.length)
    if (position && container && scroll) restorePoint(container, scroll, position)
  }

  const ensureLinkLayer = useCallback(async (div, meta) => {
    if (div.querySelector(`.${styles.linkLayer}`)) return
    meta.linksPromise ??= meta.page.getAnnotations({ intent: "display" })
      .then(annotations => annotations.filter(annotation =>
        annotation.subtype === "Link" && (annotation.url || annotation.dest != null)
      ))
      .catch(() => [])
    const links = await meta.linksPromise
    if (!div.isConnected || links.length === 0 || div.querySelector(`.${styles.linkLayer}`)) return

    const layer = document.createElement("div")
    layer.className = styles.linkLayer
    for (const link of links) {
      for (const box of linkBoxes(link, meta.base)) {
        let area
        if (link.url) {
          area = document.createElement("a")
          area.href = link.url
          area.target = "_blank"
          area.rel = "noopener noreferrer"
          area.title = link.url
        } else {
          area = document.createElement("button")
          area.type = "button"
          area.title = "Ir para a referência"
          area.addEventListener("click", event => {
            event.preventDefault()
            void followDestination(link.dest)
          })
        }
        area.className = styles.linkArea
        area.setAttribute("aria-label", area.title)
        area.style.left = `${box.left * 100}%`
        area.style.top = `${box.top * 100}%`
        area.style.width = `${box.width * 100}%`
        area.style.height = `${box.height * 100}%`
        layer.appendChild(area)
      }
    }
    div.appendChild(layer)
  }, [followDestination])

  const renderPage = useCallback(async (pageNumber, targetScale) => {
    const meta = pageMetaRef.current.get(pageNumber)
    const div = containerRef.current?.querySelector(`[data-page-number="${pageNumber}"]`)
    if (!meta || !div) return

    void ensureLinkLayer(div, meta)

    const dpr = currentDpr()
    const viewport = meta.page.getViewport({ scale: targetScale })
    const cssWidth = Math.floor(viewport.width)
    const cssHeight = Math.floor(viewport.height)
    const outputScale = outputScaleFor(meta.base, targetScale)

    // Render off-screen; the previous canvas stays (stretched) until this one is ready.
    const canvas = document.createElement("canvas")
    canvas.className = styles.pageCanvas
    canvas.width = Math.max(1, Math.floor(cssWidth * outputScale))
    canvas.height = Math.max(1, Math.floor(cssHeight * outputScale))
    const sx = canvas.width / cssWidth
    const sy = canvas.height / cssHeight

    const renderTask = meta.page.render({
      canvasContext: canvas.getContext("2d"),
      viewport,
      transform: [sx, 0, 0, sy, 0, 0],
    })
    div.pdfRenderTask = renderTask
    try {
      await renderTask.promise
    } finally {
      if (div.pdfRenderTask === renderTask) div.pdfRenderTask = null
    }
    if (!div.isConnected || div.dataset.visible !== "1") {
      canvas.width = 0
      canvas.height = 0
      return
    }

    const oldCanvas = div.querySelector(`:scope > .${styles.pageCanvas}`)
    if (oldCanvas) {
      oldCanvas.replaceWith(canvas)
      oldCanvas.width = 0
      oldCanvas.height = 0
    } else {
      div.appendChild(canvas)
    }

    if (div.pdfTextLayer && div.querySelector(`.${styles.textLayer}`)) {
      div.pdfTextLayer.update({ viewport })
    } else {
      div.querySelectorAll(`.${styles.textLayer}`).forEach(layer => layer.remove())
      const textDiv = document.createElement("div")
      textDiv.className = styles.textLayer
      div.appendChild(textDiv)
      meta.textContent ??= await meta.page.getTextContent()
      if (!canvas.isConnected) return
      const textLayer = new TextLayer({ textContentSource: meta.textContent, container: textDiv, viewport })
      div.pdfTextLayer = textLayer
      await textLayer.render()
      if (!canvas.isConnected) return
    }

    div.dataset.renderedScale = String(targetScale)
    div.dataset.renderedDpr = String(dpr)
  }, [ensureLinkLayer])


  const pumpQueue = useCallback(async () => {
    if (renderingRef.current) return
    renderingRef.current = true
    try {
      while (renderQueueRef.current.length > 0) {
        if (disposedRef.current) return
        const pageNumber = renderQueueRef.current.shift()
        const div = containerRef.current?.querySelector(`[data-page-number="${pageNumber}"]`)
        if (!div || div.dataset.visible !== "1") continue
        if (isRenderCurrent(div)) continue
        try {
          await renderPage(pageNumber, scaleRef.current)
          renderHighlightOverlays()
        } catch (error) {
          if (!disposedRef.current && div.isConnected && error?.name !== "RenderingCancelledException") {
            setLoadError(error?.message || "Falha ao renderizar a página.")
          }
        }
      }
    } finally {
      renderingRef.current = false
    }
  }, [renderPage, renderHighlightOverlays, isRenderCurrent])

  const requeueVisible = useCallback(() => {
    for (const pageNumber of pageMetaRef.current.keys()) enqueueRender(pageNumber)
    void pumpQueue()
  }, [enqueueRender, pumpQueue])

  const setupObserver = useCallback(() => {
    observerRef.current?.disconnect()
    const container = containerRef.current
    const scroll = scrollRef.current
    if (!container || !scroll) return

    const io = new IntersectionObserver(entries => {
      let scheduled = false
      for (const entry of entries) {
        const pageNumber = Number(entry.target.dataset.pageNumber)
        if (entry.isIntersecting) {
          entry.target.dataset.visible = "1"
          enqueueRender(pageNumber)
          scheduled = true
        } else {
          entry.target.dataset.visible = ""
          clearPage(entry.target)
        }
      }
      if (scheduled) pumpQueue()
    }, { root: scroll, rootMargin: "150% 0px" })

    container.querySelectorAll("[data-page-number]").forEach(div => io.observe(div))
    observerRef.current = io
  }, [enqueueRender, clearPage, pumpQueue])

  const buildPages = useCallback(async (pdf, targetScale, isCancelled) => {
    const container = containerRef.current
    if (!container) return
    container.innerHTML = ""
    pageMetaRef.current = new Map()

    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n)
      if (isCancelled()) return
      const base = page.getViewport({ scale: 1 })

      const pageDiv = document.createElement("div")
      pageDiv.className = styles.page
      pageDiv.dataset.pageNumber = String(n)
      pageDiv.dataset.visible = ""
      pageDiv.dataset.renderedScale = ""
      sizePage(pageDiv, base, targetScale)

      const highlightDiv = document.createElement("div")
      highlightDiv.className = styles.highlightLayer
      pageDiv.appendChild(highlightDiv)
      container.appendChild(pageDiv)

      pageMetaRef.current.set(n, { page, base })
    }

    setupObserver()
    renderHighlightOverlays()
  }, [setupObserver, renderHighlightOverlays])

  useEffect(() => {
    disposedRef.current = false
    setReady(false)
    setLoadError(null)
    if (!srcUrl) return

    let cancelled = false
    const container = containerRef.current
    if (container) container.innerHTML = ""
    observerRef.current?.disconnect()
    renderQueueRef.current = []
    pageMetaRef.current = new Map()
    backStackRef.current = []
    setBackCount(0)

    const loadingTask = getDocument({
      url: srcUrl,
      rangeChunkSize: 262144,
    })
    loadingTask.promise.then(async pdf => {
      if (cancelled) { pdf.destroy(); return }
      pdfRef.current = pdf
      await buildPages(pdf, scaleRef.current, () => cancelled)
      if (cancelled) return
      setReady(true)
    }).catch(error => {
      if (!cancelled) setLoadError(error?.message || "Falha ao carregar o PDF.")
    })

    return () => {
      cancelled = true
      disposedRef.current = true
      pdfRef.current = null
      void loadingTask.destroy()
      observerRef.current?.disconnect()
      container?.querySelectorAll("[data-page-number]").forEach(clearPage)
      renderQueueRef.current = []
    }
  }, [srcUrl, buildPages, clearPage])

  useEffect(() => {
    scaleRef.current = scale
    const container = containerRef.current
    const scroll = scrollRef.current
    if (!pdfRef.current || !container || !scroll || !ready) return

    const anchor = zoomAnchorRef.current
    zoomAnchorRef.current = null
    if (appliedScaleRef.current !== scale) {
      appliedScaleRef.current = scale
      // Resize at once (the current canvases stretch), then render sharp pages after the gesture.
      for (const [pageNumber, meta] of pageMetaRef.current) {
        const div = container.querySelector(`[data-page-number="${pageNumber}"]`)
        if (!div) continue
        div.pdfRenderTask?.cancel()
        sizePage(div, meta.base, scale)
      }
      if (anchor) restorePoint(container, scroll, anchor)
    }

    const timer = setTimeout(requeueVisible, RENDER_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [scale, ready, requeueVisible])

  // Browser zoom or moving the window to another screen changes the pixel density.
  useEffect(() => {
    let query = null
    function onChange() {
      listen()
      requeueVisible()
    }
    function listen() {
      query?.removeEventListener("change", onChange)
      query = window.matchMedia(`(resolution: ${currentDpr()}dppx)`)
      query.addEventListener("change", onChange)
    }
    listen()
    return () => query?.removeEventListener("change", onChange)
  }, [requeueVisible])

  const zoomTo = useCallback((update, offsetX, offsetY) => {
    const container = containerRef.current
    const scroll = scrollRef.current
    if (!container || !scroll) return
    setSelectionCandidate(null)
    zoomAnchorRef.current = locatePoint(
      container,
      scroll,
      offsetX ?? scroll.clientWidth / 2,
      offsetY ?? scroll.clientHeight / 2,
    )
    setScale(current => clampScale(update(current)))
  }, [])

  // Pinch (trackpad) and Ctrl + wheel zoom the PDF around the pointer, not the whole app.
  useEffect(() => {
    const scroll = scrollRef.current
    if (!scroll) return
    function onWheel(event) {
      if (!event.ctrlKey) return
      event.preventDefault()
      const bounds = scroll.getBoundingClientRect()
      const unit = event.deltaMode === 1 ? 0.05 : event.deltaMode === 2 ? 1 : 0.0025
      const factor = Math.exp(-event.deltaY * unit)
      zoomTo(current => current * factor, event.clientX - bounds.left, event.clientY - bounds.top)
    }
    scroll.addEventListener("wheel", onWheel, { passive: false })
    return () => scroll.removeEventListener("wheel", onWheel)
  }, [zoomTo])

  useEffect(() => {
    renderHighlightOverlays()
  }, [highlights, renderHighlightOverlays])

  function captureSelection() {
    const selection = window.getSelection()
    const container = containerRef.current
    if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !container) {
      return
    }

    const range = selection.getRangeAt(0)
    if (!container.contains(range.commonAncestorContainer)) {
      return
    }

    const text = selection.toString().replace(/\s+/g, " ").trim()
    if (!text) {
      return
    }

    const pages = Array.from(container.querySelectorAll("[data-page-number]")).map(page => ({
      page: Number(page.dataset.pageNumber),
      bounds: page.getBoundingClientRect(),
    }))

    function pageForRect(rect) {
      let bestPage = null
      let bestIntersection = 0

      for (const page of pages) {
        const left = Math.max(rect.left, page.bounds.left)
        const right = Math.min(rect.right, page.bounds.right)
        const top = Math.max(rect.top, page.bounds.top)
        const bottom = Math.min(rect.bottom, page.bounds.bottom)
        const intersection = Math.max(0, right - left) * Math.max(0, bottom - top)

        if (intersection > bestIntersection) {
          bestIntersection = intersection
          bestPage = page
        }
      }

      if (bestPage) return bestPage

      return pages.reduce((closest, page) => {
        const pageCenterX = page.bounds.left + page.bounds.width / 2
        const pageCenterY = page.bounds.top + page.bounds.height / 2
        const rectCenterX = rect.left + rect.width / 2
        const rectCenterY = rect.top + rect.height / 2
        const distance = Math.hypot(pageCenterX - rectCenterX, pageCenterY - rectCenterY)
        return !closest || distance < closest.distance
          ? { page, distance }
          : closest
      }, null)?.page
    }

    const rects = Array.from(range.getClientRects())
      .filter(rect => rect.width > 1 && rect.height > 1)
      .map(rect => {
        const page = pageForRect(rect)
        if (!page) return null

        const left = Math.max(0, Math.min(1, (rect.left - page.bounds.left) / page.bounds.width))
        const right = Math.max(left, Math.min(1, (rect.right - page.bounds.left) / page.bounds.width))
        const top = Math.max(0, Math.min(1, (rect.top - page.bounds.top) / page.bounds.height))
        const bottom = Math.max(top, Math.min(1, (rect.bottom - page.bounds.top) / page.bounds.height))

        return {
          page: page.page,
          x: left,
          y: top,
          width: Math.max(0.002, right - left),
          height: Math.max(0.002, bottom - top),
        }
      })
      .filter(Boolean)

    if (rects.length === 0) {
      return
    }

    const mergedRects = mergeHighlightRects(rects)

    const bounds = range.getBoundingClientRect()
    setSelectionCandidate({
      text,
      rects: mergedRects,
      left: Math.min(bounds.right, window.innerWidth - 150),
      top: Math.max(8, bounds.top - 42),
    })
  }

  function addHighlight() {
    if (!selectionCandidate) return

    const candidate = selectionCandidate
    setSelectionCandidate(null)
    window.getSelection()?.removeAllRanges()
    const next = [
      ...highlightsRef.current,
      {
        id: `${Date.now()}-${Math.random().toString(36).slice(2)}`,
        text: candidate.text,
        color: highlightColor,
        comment: "",
        rects: candidate.rects,
        createdAt: new Date().toISOString(),
      },
    ]

    highlightsRef.current = next
    onHighlightsChangeRef.current?.(next)
    requestAnimationFrame(renderHighlightOverlays)
  }

  // Builds a copy of the PDF with the highlights written in as real annotations.
  async function downloadAnnotated() {
    if (exporting) return
    setExporting(true)
    setExportError(null)
    try {
      const loadBytes = pdfRef.current
        ? pdfRef.current.getData()
        : fetch(downloadUrl).then(response => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`)
          return response.arrayBuffer()
        })
      const [{ annotatePdf }, bytes] = await Promise.all([import("../utils/annotatePdf"), loadBytes])
      const { bytes: annotated } = await annotatePdf(bytes, highlightsRef.current)
      const url = URL.createObjectURL(new Blob([annotated], { type: "application/pdf" }))
      const link = document.createElement("a")
      link.href = url
      link.download = annotatedFileName(fileName)
      document.body.appendChild(link)
      link.click()
      link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
    } catch (error) {
      setExportError(error?.name === "ProtectedPdfError"
        ? "Este PDF é protegido e não aceita marcações. Baixe o original."
        : "Não foi possível gerar o PDF com marcações.")
    } finally {
      setExporting(false)
    }
  }

  // Buttons move to the next multiple of STEP, even after a free pinch zoom.
  function zoom(direction) {
    zoomTo(current => direction > 0
      ? (Math.floor(current / STEP + 1e-6) + 1) * STEP
      : (Math.ceil(current / STEP - 1e-6) - 1) * STEP)
  }

  return (
    <div className={styles.viewer}>
      <div className={styles.toolbar}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/>
          <polyline points="14 2 14 8 20 8"/>
        </svg>
        <span className={styles.toolbarName}>{fileName}</span>

        {highlights.length > 0 && (
          <span className={styles.highlightCount} title="Marcações neste paper">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-7.5 7.5L4.5 9.5 12 2z"/>
            </svg>
            {highlights.length}
          </span>
        )}

        {backCount > 0 && (
          <button type="button" className={styles.backBtn} onClick={goBack} title="Voltar ao ponto de leitura anterior">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M19 12H5"/><polyline points="12 19 5 12 12 5"/>
            </svg>
            Voltar
          </button>
        )}

        <div className={styles.zoomControls}>
          <button className={styles.zoomBtn} onClick={() => zoom(-1)} disabled={scale <= MIN_SCALE} title="Diminuir zoom">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </button>
          <span className={styles.zoomLevel}>{Math.round(scale * 100)}%</span>
          <button className={styles.zoomBtn} onClick={() => zoom(1)} disabled={scale >= MAX_SCALE} title="Aumentar zoom">
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <line x1="12" y1="5" x2="12" y2="19"/><line x1="5" y1="12" x2="19" y2="12"/>
            </svg>
          </button>
        </div>

        {exportError && <span className={styles.exportError} role="alert">{exportError}</span>}

        {highlights.length > 0 && (
          <button
            type="button"
            className={styles.backBtn}
            onClick={downloadAnnotated}
            disabled={exporting}
            aria-busy={exporting}
            title="Baixar o PDF com as marcações e comentários"
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
              <polyline points="7 10 12 15 17 10"/>
              <line x1="12" y1="15" x2="12" y2="3"/>
            </svg>
            {exporting ? "Gerando…" : "PDF anotado"}
          </button>
        )}

        <a href={downloadUrl} download={fileName} className={styles.downloadBtn} title="Baixar PDF original" aria-label="Baixar PDF original">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"/>
            <polyline points="7 10 12 15 17 10"/>
            <line x1="12" y1="15" x2="12" y2="3"/>
          </svg>
        </a>
      </div>

      {loadError && <div className={styles.loading} role="alert">Erro ao carregar o PDF: {loadError}</div>}
      {!loadError && (!srcUrl || !ready) && <div role="status">Carregando...</div>}
      <div ref={scrollRef} className={styles.scroll} onScroll={() => setSelectionCandidate(null)}>
        <div
          ref={containerRef}
          className={styles.pagesContainer}
          onMouseUp={() => requestAnimationFrame(captureSelection)}
        />
      </div>

      {selectionCandidate && (
        <div
          className={styles.selectionMenu}
          onMouseDown={event => event.preventDefault()}
          style={{ left: selectionCandidate.left, top: selectionCandidate.top }}
        >
          <div className={styles.colorChoices} aria-label="Cor da marcação">
            {HIGHLIGHT_COLORS.map(color => (
              <button
                key={color}
                type="button"
                className={`${styles.colorChoice} ${highlightColor === color ? styles.colorChoiceActive : ""}`}
                data-color={color}
                onClick={() => setHighlightColor(color)}
                title={HIGHLIGHT_LABELS[color]}
                aria-label={HIGHLIGHT_LABELS[color]}
              />
            ))}
          </div>
          <button onClick={addHighlight}>
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-7.5 7.5L4.5 9.5 12 2z"/>
            </svg>
            Marcar trecho
          </button>
        </div>
      )}
    </div>
  )
}

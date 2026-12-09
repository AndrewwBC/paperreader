import { navigationHref, followLink } from '../hooks/useNavigation'
import { useEffect, useState } from 'react'
import styles from './MetadataPanel.module.css'
import { Icon } from './Icon'

const TASKS = ['', 'ABSA', 'SSA', 'DA']
const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink']
const HIGHLIGHT_LABELS = { yellow: 'Amarelo', green: 'Verde', blue: 'Azul', pink: 'Rosa' }

function TagInput({ value, onChange, placeholder, colorClass }) {
  const [input, setInput] = useState('')

  function add() {
    const trimmed = input.trim()
    if (trimmed && !value.includes(trimmed)) {
      onChange([...value, trimmed])
    }
    setInput('')
  }

  return (
    <div className={styles.tagInput}>
      <div className={styles.tags}>
        {value.map((tag, i) => (
          <span key={i} className={`${styles.tag} ${colorClass ? styles[colorClass] : ''}`}>
            {typeof tag === 'string' ? tag : tag?.name ?? JSON.stringify(tag)}
            <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} aria-label={`Remover ${typeof tag === 'string' ? tag : tag?.name ?? ''}`} title="Remover"><Icon name="close" size={13} /></button>
          </span>
        ))}
      </div>
      <input
        value={input}
        onChange={e => setInput(e.target.value)}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ',') { e.preventDefault(); add() }
        }}
        placeholder={value.length === 0 ? placeholder : 'Adicionar outro…'}
      />
    </div>
  )
}

function MetricRow({ metric, onUpdate, onDelete }) {
  return (
    <div className={styles.metricRow}>
      <input
        className={styles.metricName}
        value={metric.name}
        onChange={e => onUpdate({ ...metric, name: e.target.value })}
        placeholder="Métrica (ex.: F1)"
        aria-label="Métrica"
      />
      <input
        className={styles.metricVal}
        value={metric.value}
        onChange={e => onUpdate({ ...metric, value: e.target.value })}
        placeholder="Valor"
        aria-label="Valor"
      />
      <input
        className={styles.metricDataset}
        value={metric.dataset || ''}
        onChange={e => onUpdate({ ...metric, dataset: e.target.value })}
        placeholder="Dataset"
        aria-label="Dataset da métrica"
      />
      <button type="button" className={styles.metricDelete} onClick={onDelete} aria-label="Remover métrica" title="Remover métrica"><Icon name="close" size={14} /></button>
    </div>
  )
}

function LinkRow({ link, onUpdate, onDelete }) {
  return (
    <div className={styles.linkRow}>
      <select
        value={link.type}
        onChange={e => onUpdate({ ...link, type: e.target.value })}
        aria-label="Tipo de link"
      >
        <option value="arxiv">arXiv</option>
        <option value="github">GitHub</option>
        <option value="website">Site</option>
        <option value="huggingface">Hugging Face</option>
        <option value="other">Outro</option>
      </select>
      <input
        value={link.url}
        onChange={e => onUpdate({ ...link, url: e.target.value })}
        placeholder="https://…"
        aria-label="URL"
        type="url"
      />
      <button type="button" className={styles.metricDelete} onClick={onDelete} aria-label="Remover link" title="Remover link"><Icon name="close" size={14} /></button>
    </div>
  )
}

function generateBibtex(meta, fileName) {
  const firstAuthor = meta.authors
    ? meta.authors.split(/,|and/)[0].trim().split(' ').pop()
    : fileName?.replace(/\.pdf$/i, '').split(/\s+/)[0] || 'unknown'
  const year = meta.year || 'XXXX'
  const key = (firstAuthor + year).replace(/[^a-zA-Z0-9]/g, '')

  const hasVenue = !!meta.venue
  const type = hasVenue ? '@inproceedings' : '@misc'

  const arxivLink = meta.links?.find(l => l.type === 'arxiv' && l.url)
  const doiMatch = arxivLink?.url?.match(/doi\.org\/(.+)/)
  const doi = doiMatch?.[1]
  const url = arxivLink?.url

  const lines = [`${type}{${key},`]
  if (meta.title)   lines.push(`  title     = {${meta.title}},`)
  if (meta.authors) lines.push(`  author    = {${meta.authors}},`)
  if (year !== 'XXXX') lines.push(`  year      = {${year}},`)
  if (hasVenue)     lines.push(`  booktitle = {${meta.venue}},`)
  if (doi)          lines.push(`  doi       = {${doi}},`)
  if (url && !doi)  lines.push(`  url       = {${url}},`)
  lines.push('}')

  return lines.join('\n')
}

export function MetadataPanel({ paper, onUpdate, onSelectHighlight, activeTab = 'reading', onTabChange, selectedAnnotationId }) {
  const meta = paper.meta
  const highlights = meta.highlights || []
  const set = (field, val) => onUpdate({ [field]: val })
  const tab = activeTab
  const setTab = onTabChange
  const [jsonText, setJsonText] = useState(() => JSON.stringify(meta, null, 2))
  const [jsonError, setJsonError] = useState(null)
  const [highlightIndex, setHighlightIndex] = useState(0)
  const [copied, setCopied] = useState(null)
  const linkedHighlightIndex = highlights.findIndex(item => String(item.id) === selectedAnnotationId)
  const activeHighlightIndex = linkedHighlightIndex >= 0 ? linkedHighlightIndex : Math.min(highlightIndex, Math.max(0, highlights.length - 1))
  const activeHighlight = highlights[activeHighlightIndex]

  const activeHighlightId = activeHighlight?.id
  const [discussions, setDiscussions] = useState([])
  const [discussionBody, setDiscussionBody] = useState('')
  const [discussionBusy, setDiscussionBusy] = useState(false)
  const [discussionError, setDiscussionError] = useState('')
  useEffect(() => {
    if (!activeHighlightId) { setDiscussions([]); return }
    let cancelled = false
    fetch(`/api/papers/${encodeURIComponent(paper.id)}/discussions?annotationId=${encodeURIComponent(activeHighlightId)}`, { credentials: 'include' })
      .then(async response => { const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Não foi possível carregar a discussão.'); return data })
      .then(data => { if (!cancelled) { setDiscussions(data); setDiscussionError('') } })
      .catch(error => { if (!cancelled) setDiscussionError(error.message) })
    return () => { cancelled = true }
  }, [paper.id, activeHighlightId])
  async function addDiscussion(event) {
    event.preventDefault(); const body = discussionBody.trim(); if (!body) return
    setDiscussionBusy(true); setDiscussionError('')
    try { const response = await fetch(`/api/papers/${encodeURIComponent(paper.id)}/discussions`, { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ annotationId: activeHighlight.id, body }) }); const data = await response.json(); if (!response.ok) throw new Error(data.error || 'Não foi possível publicar.'); setDiscussions(items => [...items, data]); setDiscussionBody('') }
    catch (error) { setDiscussionError(error.message) } finally { setDiscussionBusy(false) }
  }
  async function removeDiscussion(id) { await fetch(`/api/papers/${encodeURIComponent(paper.id)}/discussions/${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'include' }); setDiscussions(items => items.filter(item => item.id !== id)) }


  function openJson() {
    setJsonText(JSON.stringify(meta, null, 2))
    setJsonError(null)
    setTab('json')
  }

  function handleJsonChange(val) {
    setJsonText(val)
    try {
      JSON.parse(val)
      setJsonError(null)
    } catch (e) {
      setJsonError(e.message)
    }
  }

  function applyJson() {
    try {
      const parsed = JSON.parse(jsonText)
      onUpdate(parsed)
      setJsonError(null)
      setTab('form')
    } catch (e) {
      setJsonError(e.message)
    }
  }

  function copyJson() {
    navigator.clipboard.writeText(JSON.stringify(meta, null, 2))
    flashCopied('json')
  }

  function flashCopied(kind) {
    setCopied(kind)
    setTimeout(() => setCopied(current => current === kind ? null : current), 1600)
  }

  function addMetric() {
    onUpdate({ metrics: [...meta.metrics, { id: Date.now(), name: '', value: '', dataset: '' }] })
  }
  function updateMetric(id, data) {
    onUpdate({ metrics: meta.metrics.map(m => m.id === id ? { ...m, ...data } : m) })
  }
  function deleteMetric(id) {
    onUpdate({ metrics: meta.metrics.filter(m => m.id !== id) })
  }

  function addLink() {
    onUpdate({ links: [...meta.links, { id: Date.now(), type: 'arxiv', url: '' }] })
  }
  function updateLink(id, data) {
    onUpdate({ links: meta.links.map(l => l.id === id ? { ...l, ...data } : l) })
  }
  function deleteLink(id) {
    onUpdate({ links: meta.links.filter(l => l.id !== id) })
  }

  function updateHighlight(id, updates) {
    set('highlights', highlights.map(item => item.id === id ? { ...item, ...updates } : item))
  }

  function selectHighlight(index) {
    if (highlights.length === 0) return
    const nextIndex = Math.min(Math.max(index, 0), highlights.length - 1)
    setHighlightIndex(nextIndex)
    onSelectHighlight?.(highlights[nextIndex])
  }

  function openHighlights() {
    if (activeHighlight) onSelectHighlight?.(activeHighlight)
    else setTab('highlights')
  }

  function removeHighlight(id) {
    const next = highlights.filter(item => item.id !== id)
    set('highlights', next)
    setHighlightIndex(current => Math.min(current, Math.max(0, next.length - 1)))
  }

  return (
    <div className={styles.panel}>
      <button
        className={`${styles.citedToggle} ${meta.cited ? styles.citedToggleActive : ''}`}
        onClick={() => set('cited', !meta.cited)}
        aria-pressed={meta.cited}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={meta.cited ? 2.4 : 1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <polyline points="20 6 9 17 4 12"/>
        </svg>
        {meta.cited ? 'Citado no trabalho' : 'Marcar como citado'}
      </button>

      <div className={styles.panelHeader}>
        <div className={styles.tabs} role="navigation" aria-label="Seções do painel">
          <button
            className={[styles.tab, tab === "reading" ? styles.tabActive : ""].join(" ")}
            aria-current={tab === "reading" ? "page" : undefined}
            onClick={() => setTab("reading")}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
            Leitura
          </button>
          <button
            className={[styles.tab, tab === "highlights" ? styles.tabActive : ""].join(" ")}
            aria-current={tab === "highlights" ? "page" : undefined}
            onClick={openHighlights}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="m9 11-6 6v3h9l3-3"/><path d="m22 12-7.5 7.5L4.5 9.5 12 2z"/>
            </svg>
            Trechos
            <span className={styles.tabCount}>{highlights.length}</span>
          </button>
          <button
            className={[styles.tab, tab === "form" ? styles.tabActive : ""].join(" ")}
            aria-current={tab === "form" ? "page" : undefined}
            onClick={() => setTab("form")}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <line x1="8" y1="6" x2="21" y2="6"/><line x1="8" y1="12" x2="21" y2="12"/><line x1="8" y1="18" x2="21" y2="18"/>
              <line x1="3" y1="6" x2="3.01" y2="6"/><line x1="3" y1="12" x2="3.01" y2="12"/><line x1="3" y1="18" x2="3.01" y2="18"/>
            </svg>
            Dados
          </button>
          <button
            className={[styles.tab, tab === "json" ? styles.tabActive : ""].join(" ")}
            aria-current={tab === "json" ? "page" : undefined}
            onClick={openJson}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/>
            </svg>
            JSON
          </button>
          <button
            className={[styles.tab, tab === "cite" ? styles.tabActive : ""].join(" ")}
            aria-current={tab === "cite" ? "page" : undefined}
            onClick={() => setTab("cite")}
          >
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M3 21c3 0 7-1 7-8V5c0-1.25-.756-2.017-2-2H4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2 1 0 1 0 1 1v1c0 1-1 2-2 2s-1 .008-1 1.031V20c0 1 0 1 1 1z"/>
              <path d="M15 21c3 0 7-1 7-8V5c0-1.25-.757-2.017-2-2h-4c-1.25 0-2 .75-2 1.972V11c0 1.25.75 2 2 2h.75c0 2.25.25 4-2.75 4v3c0 1 0 1 1 1z"/>
            </svg>
            Citar
          </button>
        </div>
        {tab === "json" && (
          <div className={styles.jsonActions}>
            <button className={styles.jsonBtn} onClick={copyJson} title="Copiar JSON" aria-live="polite">{copied === 'json' ? 'Copiado' : 'Copiar'}</button>
            <button
              className={[styles.jsonBtn, styles.jsonBtnApply].join(" ")}
              onClick={applyJson}
              disabled={!!jsonError}
              title={jsonError ? 'Corrija o JSON para aplicar' : 'Aplicar alterações'}
            >
              Aplicar
            </button>
          </div>
        )}
      </div>

      {tab === "reading" && (
        <div className={styles.writingView}>
          <header className={styles.writingHeader}>
            <h2>Resumo e insights</h2>
            <p>Registre sua síntese enquanto lê o paper.</p>
          </header>
          <label className={styles.writingField}>
            <span>Resumo</span>
            <textarea
              value={meta.summary || ""}
              onChange={event => set("summary", event.target.value)}
              placeholder="Síntese do problema, método e resultados…"
            />
          </label>
          <label className={styles.writingField}>
            <span>Insights</span>
            <textarea
              value={meta.insights || ""}
              onChange={event => set("insights", event.target.value)}
              placeholder="Conexões, hipóteses, limitações e ideias para testar…"
            />
          </label>
        </div>
      )}

      {tab === "highlights" && (
        <div className={styles.highlightsView}>
          {selectedAnnotationId && linkedHighlightIndex < 0 && <p role="status" className={styles.notice}>A anotação deste link foi removida ou não está disponível.</p>}
          <header className={styles.highlightsViewHeader}>
            <div>
              <h2>Trechos marcados</h2>
              <span>{highlights.length > 0 ? `${activeHighlightIndex + 1} / ${highlights.length}` : '0 / 0'}</span>
            </div>
            <div className={styles.highlightNavigation}>
              <button
                type="button"
                onClick={() => selectHighlight(activeHighlightIndex - 1)}
                disabled={activeHighlightIndex === 0}
                title="Trecho anterior"
                aria-label="Trecho anterior"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="15 18 9 12 15 6"/>
                </svg>
              </button>
              <button
                type="button"
                onClick={() => selectHighlight(activeHighlightIndex + 1)}
                disabled={highlights.length === 0 || activeHighlightIndex === highlights.length - 1}
                title="Próximo trecho"
                aria-label="Próximo trecho"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <polyline points="9 18 15 12 9 6"/>
                </svg>
              </button>
            </div>
          </header>

          {activeHighlight ? (
            <article className={styles.highlightItem}>
              <div className={styles.highlightItemHeader}>
                <span className={styles.highlightLocation}>
                  <i className={styles.highlightSwatch} data-color={activeHighlight.color || "yellow"} />
                  <a
                    href={navigationHref({ studyId: paper.studyId, paperId: paper.id, annotationId: activeHighlight.id, tab: 'highlights' })}
                    onClick={event => followLink(event, () => onSelectHighlight?.(activeHighlight))}
                    title="Link permanente deste trecho"
                  >Trecho {String(activeHighlightIndex + 1).padStart(2, '0')}</a>
                  {activeHighlight.rects?.[0]?.page ? ` · Página ${activeHighlight.rects[0].page}` : ''}
                </span>
                <div className={styles.highlightActions}>
                  <div className={styles.highlightColorChoices} role="group" aria-label="Cor do trecho marcado">
                    {HIGHLIGHT_COLORS.map(color => (
                      <button
                        key={color}
                        type="button"
                        className={`${styles.highlightColorChoice} ${activeHighlight.color === color || (!activeHighlight.color && color === "yellow") ? styles.highlightColorChoiceActive : ""}`}
                        data-color={color}
                        onClick={() => updateHighlight(activeHighlight.id, { color })}
                        aria-pressed={activeHighlight.color === color || (!activeHighlight.color && color === "yellow")}
                        title={HIGHLIGHT_LABELS[color]}
                        aria-label={`Alterar cor para ${HIGHLIGHT_LABELS[color]}`}
                      />
                    ))}
                  </div>
                  <button
                    className={styles.highlightRemove}
                    onClick={() => removeHighlight(activeHighlight.id)}
                    title="Remover trecho marcado"
                    aria-label="Remover trecho marcado"
                  >
                    <Icon name="trash" size={14} />
                  </button>
                </div>
              </div>
              <blockquote>{activeHighlight.text}</blockquote>
              <label className={styles.highlightComment}>
                <span>Comentário</span>
                <textarea
                  value={activeHighlight.comment || ''}
                  onChange={event => updateHighlight(activeHighlight.id, { comment: event.target.value })}
                  placeholder="Escreva sua análise deste trecho…"
                />
              </label>
              <section className={styles.discussion} aria-label="Discussão da anotação">
                <header><h3>Discussão</h3><span>{discussions.length} {discussions.length === 1 ? 'mensagem' : 'mensagens'}</span></header>
                {discussionError && <p className={styles.discussionError} role="alert">{discussionError}</p>}
                {discussions.length === 0 && !discussionError && <p className={styles.discussionEmpty}>Nenhuma mensagem ainda.</p>}
                {discussions.map(item => <article key={item.id} className={styles.discussionMessage}><div><strong>{item.user.name || item.user.email}</strong><time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString('pt-BR')}</time></div><p>{item.body}</p>{item.canDelete && <button type="button" onClick={() => removeDiscussion(item.id)}>Excluir mensagem</button>}</article>)}
                <form onSubmit={addDiscussion}><textarea aria-label="Nova mensagem na discussão" value={discussionBody} onChange={event => setDiscussionBody(event.target.value)} maxLength={5000} placeholder="Inicie uma discussão sobre este trecho…" disabled={discussionBusy} /><button type="submit" disabled={discussionBusy || !discussionBody.trim()}>{discussionBusy ? 'Publicando…' : 'Comentar'}</button></form>
              </section>
            </article>
          ) : (
            <div className={styles.highlightsEmpty}><strong>Nenhum trecho marcado</strong><span>Selecione um texto no PDF para marcá-lo e comentar aqui.</span></div>
          )}
        </div>
      )}

      {tab === "json" && (
        <div className={styles.jsonView}>
          {jsonError && <div className={styles.jsonError} role="alert">JSON inválido: {jsonError}</div>}
          <textarea
            className={styles.jsonEditor}
            aria-label="Metadados em JSON"
            aria-invalid={Boolean(jsonError)}
            value={jsonText}
            onChange={event => handleJsonChange(event.target.value)}
            spellCheck={false}
          />
        </div>
      )}

      {tab === "cite" && (
        <div className={styles.jsonView}>
          <div className={`${styles.jsonActions} ${styles.citeActions}`}>
            <button
              className={styles.jsonBtn}
              onClick={() => { navigator.clipboard.writeText(meta.bibtex || generateBibtex(meta, paper.fileName)); flashCopied('bibtex') }}
              aria-live="polite"
            >
              {copied === 'bibtex' ? 'BibTeX copiado' : 'Copiar BibTeX'}
            </button>
            {meta.bibtex && (
              <button className={styles.jsonBtn} onClick={() => set("bibtex", "")} title="Descartar edições e gerar o BibTeX a partir dos metadados">Restaurar gerado</button>
            )}
          </div>
          <textarea
            className={styles.jsonEditor}
            aria-label="BibTeX"
            value={meta.bibtex || generateBibtex(meta, paper.fileName)}
            onChange={event => set("bibtex", event.target.value)}
            spellCheck={false}
          />
        </div>
      )}

      <div className={styles.scroll} style={tab !== "form" ? { display: "none" } : {}}>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M12 20h9"/><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"/>
            </svg>
            Identificação
          </h3>

          <label className={styles.field}>
            <span>Título</span>
            <textarea
              rows={2}
              value={meta.title}
              onChange={e => set('title', e.target.value)}
              placeholder="Título completo do paper…"
            />
          </label>

          <label className={styles.field}>
            <span>Autores</span>
            <input
              value={meta.authors}
              onChange={e => set('authors', e.target.value)}
              placeholder="Autor A, Autor B, …"
            />
          </label>

          <div className={styles.row}>
            <label className={styles.field}>
              <span>Ano</span>
              <input
                type="number"
                value={meta.year}
                onChange={e => set('year', e.target.value)}
                placeholder="2025"
                min="1900"
                max="2100"
              />
            </label>
            <label className={styles.field}>
              <span>Evento / periódico</span>
              <input
                value={meta.venue}
                onChange={e => set('venue', e.target.value)}
                placeholder="BRACIS, ACL, EMNLP…"
              />
            </label>
          </div>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M9 3H5a2 2 0 0 0-2 2v4m6-6h10a2 2 0 0 1 2 2v4M9 3v18m0 0h10a2 2 0 0 0 2-2V9M9 21H5a2 2 0 0 1-2-2V9m0 0h18"/>
            </svg>
            Pesquisa
          </h3>

          <label className={styles.field}>
            <span>Tarefa</span>
            <select value={meta.task} onChange={e => set('task', e.target.value)}>
              {TASKS.map(t => <option key={t} value={t}>{t || '— selecione —'}</option>)}
            </select>
          </label>

          <label className={styles.field}>
            <span>Problema / questão de pesquisa</span>
            <textarea
              rows={3}
              value={meta.problem}
              onChange={e => set('problem', e.target.value)}
              placeholder="Que problema este paper aborda?"
            />
          </label>

          <label className={styles.field}>
            <span>Modelo / método</span>
            <input
              value={meta.model}
              onChange={e => set('model', e.target.value)}
              placeholder="BERTimbau, GPT-4, LSTM…"
            />
          </label>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <ellipse cx="12" cy="5" rx="9" ry="3"/><path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3"/>
              <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5"/>
            </svg>
            Datasets
          </h3>
          <label className={styles.field}>
            <span>Datasets usados <small>(Enter ou vírgula para adicionar)</small></span>
            <TagInput
              value={meta.datasets}
              onChange={val => set('datasets', val)}
              placeholder="Ex.: HAREM, MilkCow…"
              colorClass="tagGreen"
            />
          </label>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/>
            </svg>
            Resultados
          </h3>
          {meta.metrics.length > 0 && <div className={styles.metricHeader} aria-hidden="true">
            <span className={styles.metricCol}>Métrica</span>
            <span className={styles.metricCol}>Valor</span>
            <span className={styles.metricCol}>Dataset</span>
          </div>}
          {meta.metrics.map(m => (
            <MetricRow
              key={m.id}
              metric={m}
              onUpdate={data => updateMetric(m.id, data)}
              onDelete={() => deleteMetric(m.id)}
            />
          ))}
          <button className={styles.addRowBtn} onClick={addMetric}>
            + Adicionar métrica
          </button>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M20.59 13.41l-7.17 7.17a2 2 0 0 1-2.83 0L2 12V2h10l8.59 8.59a2 2 0 0 1 0 2.82z"/>
              <line x1="7" y1="7" x2="7.01" y2="7"/>
            </svg>
            Tags
          </h3>
          <div className={styles.tags} role="group" aria-label="Tags">
            {['ABSA', 'SSA', 'DA'].map(tag => {
              const active = meta.tags.includes(tag)
              return (
                <button
                  type="button"
                  key={tag}
                  className={`${styles.tag} ${styles.tagToggle} ${active ? styles.tagPurple : styles.tagInactive}`}
                  aria-pressed={active}
                  onClick={() => set('tags', active ? meta.tags.filter(t => t !== tag) : [...meta.tags, tag])}
                >
                  {active && <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>}
                  {tag}
                </button>
              )
            })}
          </div>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/>
              <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>
            </svg>
            Links
          </h3>
          {meta.links.map(l => (
            <LinkRow
              key={l.id}
              link={l}
              onUpdate={data => updateLink(l.id, data)}
              onDelete={() => deleteLink(l.id)}
            />
          ))}
          <button className={styles.addRowBtn} onClick={addLink}>
            + Adicionar link
          </button>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/>
            </svg>
            Notas
          </h3>
          <textarea
            rows={5}
            value={meta.notes}
            onChange={e => set('notes', e.target.value)}
            placeholder="Observações, limitações, ideias…"
            aria-label="Notas"
            className={styles.notes}
          />
        </section>

      </div>
    </div>
  )
}

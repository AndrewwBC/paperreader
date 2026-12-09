import { useState } from "react"
import { Icon } from "./Icon"
import styles from "./Sidebar.module.css"

export function Sidebar({
  studies,
  isHome,
  selectedStudyId,
  onSelectStudy,
  onCreateStudy,
  onHome,
  onAdd,
  canEdit = true,
}) {
  const [creatingStudy, setCreatingStudy] = useState(false)
  const [studyName, setStudyName] = useState("")

  async function submitStudy(event) {
    event.preventDefault()
    const name = studyName.trim()
    if (!name) return
    await onCreateStudy(name)
    setStudyName("")
    setCreatingStudy(false)
  }

  return (
    <aside className={styles.sidebar}>
      <div className={styles.header}>
        <button className={styles.logo} onClick={onHome} title="Início: todos os estudos" aria-current={isHome ? 'page' : undefined}>
          <span className={styles.logoIcon}><Icon name="library" size={20} /></span>
          <div>
            <span className={styles.logoTitle}>Paper Vault</span>
            <span className={styles.logoSub}>Biblioteca de pesquisa</span>
          </div>
        </button>
        <button className={styles.addBtn} onClick={onAdd} title="Adicionar PDFs" aria-label="Adicionar PDFs ao estudo aberto" disabled={isHome || !canEdit}>
          <Icon name="plus" />
        </button>
      </div>

      <section className={styles.studies}>
        <div className={styles.sectionHead}>
          <h2 id="sidebar-studies-title">Estudos</h2>
          <button
            className={styles.smallIconBtn}
            onClick={() => setCreatingStudy(true)}
            title="Novo estudo"
            aria-label="Novo estudo"
            aria-expanded={creatingStudy}
          >
            <Icon name="plus" size={14} />
          </button>
        </div>

        {creatingStudy && (
          <form className={styles.studyForm} onSubmit={submitStudy}>
            <input
              value={studyName}
              onChange={event => setStudyName(event.target.value)}
              placeholder="Nome do estudo"
              aria-label="Nome do novo estudo"
              maxLength={80}
              autoFocus
            />
            <button type="submit" disabled={!studyName.trim()}>Criar</button>
          </form>
        )}

        <nav className={styles.studyList} aria-labelledby="sidebar-studies-title">
          {studies.map(study => (
            <button
              key={study.id}
              className={`${styles.studyItem} ${study.id === selectedStudyId ? styles.studySelected : ""}`}
              onClick={() => onSelectStudy(study.id)}
              aria-current={study.id === selectedStudyId ? 'page' : undefined}
              title={study.name}
            >
              <span className={styles.studyName}>{study.name}</span>
              <span className={styles.studyCount}>{study.paperCount}</span>
            </button>
          ))}
          {studies.length === 0 && <p className={styles.emptyList}>Nenhum estudo ainda. Crie o primeiro com +.</p>}
        </nav>
      </section>

      <div className={styles.homeHint}>
        {isHome ? "Selecione um estudo para ver seus papers." : "Os papers do estudo selecionado aparecem na área principal."}
      </div>
    </aside>
  )
}

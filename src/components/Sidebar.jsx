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
        <button className={styles.logo} onClick={onHome} title="Home">
          <span className={styles.logoIcon}><Icon name="library" size={20} /></span>
          <div>
            <span className={styles.logoTitle}>Paper Vault</span>
            <span className={styles.logoSub}>Home</span>
          </div>
        </button>
        <button className={styles.addBtn} onClick={onAdd} title="Adicionar PDFs" disabled={isHome || !canEdit}>
          <Icon name="plus" />
        </button>
      </div>

      <section className={styles.studies}>
        <div className={styles.sectionHead}>
          <span>Estudos</span>
          <button
            className={styles.smallIconBtn}
            onClick={() => setCreatingStudy(true)}
            title="Novo estudo"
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
              autoFocus
            />
            <button type="submit">Criar</button>
          </form>
        )}

        <div className={styles.studyList}>
          {studies.map(study => (
            <button
              key={study.id}
              className={`${styles.studyItem} ${study.id === selectedStudyId ? styles.studySelected : ""}`}
              onClick={() => onSelectStudy(study.id)}
            >
              <span className={styles.studyName}>{study.name}</span>
              <span className={styles.studyCount}>{study.paperCount}</span>
            </button>
          ))}
        </div>
      </section>

      <div className={styles.homeHint}>
        {isHome ? "Selecione um estudo para ver seus papers." : "Os papers deste estudo aparecem na área principal."}
      </div>
    </aside>
  )
}

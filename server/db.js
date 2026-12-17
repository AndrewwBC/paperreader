import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'url'
import { dirname, join } from 'path'
import { mkdirSync } from 'fs'

const __dirname = dirname(fileURLToPath(import.meta.url))
const dataDir = join(__dirname, '../data')
mkdirSync(dataDir, { recursive: true })

const db = new DatabaseSync(process.env.PAPER_VAULT_DB || join(dataDir, 'papers.db'))

db.exec('PRAGMA foreign_keys = ON')

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
`)

db.exec(`
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
`)

const userColumns = db.prepare('PRAGMA table_info(users)').all()
if (!userColumns.some(column => column.name === 'email_verified_at')) {
  db.exec('ALTER TABLE users ADD COLUMN email_verified_at TEXT')
}
db.exec(`
  CREATE TABLE IF NOT EXISTS email_verification_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS verification_user_idx ON email_verification_tokens(user_id);
`)

db.exec(`
  CREATE TABLE IF NOT EXISTS password_reset_tokens (
    token_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
  );

  CREATE INDEX IF NOT EXISTS password_reset_tokens_user_id_idx ON password_reset_tokens(user_id);
  CREATE INDEX IF NOT EXISTS password_reset_tokens_expires_at_idx ON password_reset_tokens(expires_at);
`)

db.exec(`
  CREATE TABLE IF NOT EXISTS studies (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    created_at TEXT NOT NULL,
    owner_id TEXT
  )
`)

db.exec(`
  CREATE TABLE IF NOT EXISTS annotation_discussions (
    id TEXT PRIMARY KEY,
    paper_id TEXT NOT NULL REFERENCES papers(id) ON DELETE CASCADE,
    annotation_id TEXT NOT NULL,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS annotation_discussions_idx ON annotation_discussions(paper_id, annotation_id, created_at);
`)

db.exec(`
  CREATE TABLE IF NOT EXISTS papers (
    id TEXT PRIMARY KEY,
    study_id TEXT,
    file_name TEXT NOT NULL,
    added_at TEXT NOT NULL,
    pdf_data BLOB NOT NULL,
    meta TEXT NOT NULL DEFAULT '{}',
    FOREIGN KEY (study_id) REFERENCES studies(id) ON DELETE SET NULL
  )
`)

const studyColumns = db.prepare('PRAGMA table_info(studies)').all()
if (!studyColumns.some(col => col.name === 'owner_id')) {
  db.exec('ALTER TABLE studies ADD COLUMN owner_id TEXT')
}
db.exec('CREATE INDEX IF NOT EXISTS studies_owner_id_idx ON studies(owner_id)')

db.exec(`
  CREATE TABLE IF NOT EXISTS study_members (
    study_id TEXT NOT NULL REFERENCES studies(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
    created_at TEXT NOT NULL,
    PRIMARY KEY (study_id, user_id)
  );
  CREATE INDEX IF NOT EXISTS study_members_user_idx ON study_members(user_id);
  CREATE TABLE IF NOT EXISTS study_invitations (
    id TEXT PRIMARY KEY,
    study_id TEXT NOT NULL REFERENCES studies(id) ON DELETE CASCADE,
    email TEXT NOT NULL COLLATE NOCASE,
    role TEXT NOT NULL CHECK (role IN ('viewer', 'editor')),
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE INDEX IF NOT EXISTS study_invitations_study_idx ON study_invitations(study_id);
`)


const paperColumns = db.prepare('PRAGMA table_info(papers)').all()
if (!paperColumns.some(col => col.name === 'study_id')) {
  db.exec('ALTER TABLE papers ADD COLUMN study_id TEXT')
}

const legacyPaperCount = db.prepare(`
  SELECT COUNT(*) AS count
  FROM papers
  WHERE study_id IS NULL OR study_id = '' OR study_id = 'default-study'
`).get().count

if (legacyPaperCount > 0) {
  let annotationStudy = db.prepare('SELECT id FROM studies WHERE LOWER(name) = ?').get('annotation')
  if (!annotationStudy) {
    annotationStudy = { id: 'annotation-study' }
    db.prepare('INSERT INTO studies (id, name, created_at) VALUES (?, ?, ?)')
      .run(annotationStudy.id, 'Annotation', new Date().toISOString())
  }

  db.prepare(`
    UPDATE papers
    SET study_id = ?
    WHERE study_id IS NULL OR study_id = '' OR study_id = 'default-study'
  `).run(annotationStudy.id)
}

db.prepare('DELETE FROM studies WHERE id = ?').run('default-study')

function shortenedPaperName(metaText, currentName) {
  try {
    const title = JSON.parse(metaText)?.title?.trim()
    if (!title) return currentName
    const base = title.split(/\s+/).filter(Boolean).slice(0, 5).join(" ")
      .replace(/[<>:"/\\|?*]/g, "").replace(/\s+/g, " ").trim()
    return base ? `${base}.pdf` : currentName
  } catch {
    return currentName
  }
}

// One-time rename of legacy papers to their shortened title. Runs only once:
// reading meta walks past each pdf_data blob, so it reads every PDF in the
// database, and re-running it would also undo names users set themselves.
if (db.prepare('PRAGMA user_version').get().user_version < 1) {
  const namedPapers = db.prepare("SELECT id, file_name, meta FROM papers").all()
  const updatePaperName = db.prepare("UPDATE papers SET file_name = ? WHERE id = ?")
  for (const paper of namedPapers) {
    const fileName = shortenedPaperName(paper.meta, paper.file_name)
    if (fileName !== paper.file_name) updatePaperName.run(fileName, paper.id)
  }
  db.exec('PRAGMA user_version = 1')
}

export default db

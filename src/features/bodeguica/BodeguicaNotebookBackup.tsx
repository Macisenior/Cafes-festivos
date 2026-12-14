import { notebookArchiveHeader, openNotebookArchive, type NotebookManifest } from './notebook-archive'
import { useRef, useState } from 'react'
import { NOTEBOOK_BACKUP_LIMIT, NOTEBOOK_FILE_LIMIT, notebookBackupSize, type NotebookDocument } from '../../domain/bodeguica-notebook-documents'
import { bytesFromBase64, downloadNotebookBlob, notebookError, type ExecuteNotebook } from './BodeguicaNotebookDocuments'

interface Preview {
  notes: number
  documents: number
  links: number
  revision: string
}
type Archive = Awaited<ReturnType<typeof openNotebookArchive>>

async function hashBytes(bytes: Uint8Array<ArrayBuffer>) {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, (value) => value.toString(16).padStart(2, '0')).join('')
}

interface Recovery {
  key: string
  restoreId: string
  revision: string
}

const recoveryStorage = (groupId: string) => 'v4-cuaderno-restauracion:' + groupId
function readRecovery(groupId: string): Recovery | null {
  try {
    const saved = window.sessionStorage.getItem(recoveryStorage(groupId))
    return saved ? JSON.parse(saved) as Recovery : null
  } catch { return null }
}
function saveRecovery(groupId: string, recovery: Recovery | null) {
  try {
    if (recovery) window.sessionStorage.setItem(recoveryStorage(groupId), JSON.stringify(recovery))
    else window.sessionStorage.removeItem(recoveryStorage(groupId))
  } catch { /* La restauración sigue disponible mientras permanezca abierta esta pantalla. */ }
}

async function verifiedBytes(base64: string, document: NotebookDocument) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(NOTEBOOK_FILE_LIMIT / 3) * 4) throw new Error('Un archivo supera el límite admitido.')
  const bytes = bytesFromBase64(base64)
  if (bytes.length > NOTEBOOK_FILE_LIMIT || bytes.length !== document.size) throw new Error(`Tamaño incorrecto en «${document.name}».`)
  if (await hashBytes(bytes) !== document.sha256) {
    throw new Error(`No coincide la huella de «${document.name}».`)
  }
  return bytes
}

export function BodeguicaNotebookBackup({ execute, onRestore, disabled }: { execute: ExecuteNotebook; onRestore(): Promise<void>; disabled: boolean }) {
  const input = useRef<HTMLInputElement>(null)
  const locked = useRef(false)
  const [confirmCleanup, setConfirmCleanup] = useState(false)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [prepared, setPrepared] = useState<{ backup: Archive; preview: Preview; recovery: Recovery } | null>(null)

  async function run(task: () => Promise<void>) {
    if (locked.current || disabled) return
    locked.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try { await task() }
    catch (reason) { setError(notebookError(reason)) }
    finally { locked.current = false; setBusy(false) }
  }

  async function exportBackup() {
    const manifest = await execute<NotebookManifest>({ action: 'exportNotebookManifest' })
    if (notebookBackupSize(manifest) > NOTEBOOK_BACKUP_LIMIT) throw new Error('La copia supera los 200 MB admitidos por esta versión.')
    const parts: BlobPart[] = [notebookArchiveHeader(manifest)]
    for (const [index, document] of manifest.documents.entries()) {
      setMessage(`Verificando documento ${index + 1} de ${manifest.documents.length}…`)
      const { base64 } = await execute<{ base64: string }>({ action: 'readNotebookDocument', input: document })
      parts.push(new Blob([await verifiedBytes(base64, document)]))
    }
    const final = await execute<NotebookManifest>({ action: 'exportNotebookManifest' })
    if (JSON.stringify(manifest) !== JSON.stringify(final)) throw new Error('El cuaderno cambió durante la copia. Vuelve a descargarla.')
    const archive = new Blob(parts, { type: 'application/octet-stream' })
    if (archive.size > NOTEBOOK_BACKUP_LIMIT) throw new Error('La copia supera los 200 MB admitidos por esta versión.')
    downloadNotebookBlob(archive, `cuaderno-bodeguica-${new Date().toISOString().slice(0, 10)}.bqcuaderno`)
    setMessage('Copia completa verificada y descargada.')
  }

  async function prepare(file: File) {
    setPrepared(null)
    const backup = await openNotebookArchive(file)
    for (const document of backup.manifest.documents) {
      await verifiedBytes(await backup.fileById(document.id), document)
    }
    const key = await hashBytes(new TextEncoder().encode(JSON.stringify(backup.manifest)))
    const saved = readRecovery(backup.manifest.groupId)
    if (saved?.key === key) {
      const status = await execute<{ completed: boolean }>({ action: 'notebookRestoreStatus', input: { restoreId: saved.restoreId } })
      if (status.completed) {
        saveRecovery(backup.manifest.groupId, null)
        setMessage('La restauración anterior ya se completó.')
        await onRestore()
        return
      }
    }
    const preview = await execute<Preview>({ action: 'checkNotebookBackup', input: { manifest: backup.manifest } })
    const recovery = saved?.key === key && saved.revision === preview.revision
      ? saved : { key, restoreId: crypto.randomUUID(), revision: preview.revision }
    setPrepared({ backup, preview, recovery })
    setMessage('La estructura y las huellas de todos los archivos son válidas.')
  }

  async function restore() {
    if (!prepared) return
    const { backup, preview, recovery } = prepared
    const { restoreId } = recovery
    saveRecovery(backup.manifest.groupId, recovery)
    for (const [index, document] of backup.manifest.documents.entries()) {
      setMessage(`Preparando documento ${index + 1} de ${preview.documents}…`)
      await execute({
        action: 'stageNotebookDocument', input: {
          document, restoreId, name: document.name, type: document.type, base64: await backup.fileById(document.id),
        },
      })
    }
    await execute({
      action: 'restoreNotebookBackup', input: { manifest: backup.manifest, restoreId, revision: preview.revision },
    })
    saveRecovery(backup.manifest.groupId, null)
    setPrepared(null)
    setMessage('Cuaderno restaurado y documentos verificados.')
    try { await onRestore() }
    catch { setError('La restauración se guardó. Pulsa Actualizar en el cuaderno para verla.') }
  }

  return <details className="notebook-entry notebook-backup">
    <summary><strong>Copia del cuaderno y sus documentos</strong></summary>
    <p>La copia contiene información privada. Guárdala en un lugar seguro.</p>
    <div className="notebook-actions">
      <button type="button" className="bodeguica-secondary-button" disabled={busy || disabled} onClick={() => void run(exportBackup)}>Descargar copia</button>
      <button type="button" className="bodeguica-secondary-button" disabled={busy || disabled} onClick={() => input.current?.click()}>Seleccionar copia</button>
    </div>
    <input ref={input} hidden type="file" accept=".bqcuaderno,.json,application/json" onChange={(event) => {
      const file = event.target.files?.[0]
      event.target.value = ''
      if (file) void run(() => prepare(file))
    }} />
    {prepared && <div className="notebook-confirmation">
      <p>Se recuperarán {prepared.preview.notes} anotaciones y {prepared.preview.documents} documentos. Se sustituirán las versiones coincidentes y se conservarán las entradas que solo existen en el cuaderno actual.</p>
      <div className="notebook-actions">
        <button type="button" className="bodeguica-primary-button" disabled={busy || disabled} onClick={() => void run(restore)}>Confirmar restauración</button>
        <button type="button" className="bodeguica-secondary-button" disabled={busy || disabled} onClick={() => { setPrepared(null); setMessage('') }}>Cancelar</button>
      </div>
    </div>}
    <details>
      <summary>Mantenimiento del almacenamiento</summary>
      <p>Retira archivos de intentos abandonados y versiones cuyo plazo de recuperación terminó. Los documentos vinculados siguen disponibles.</p>
      {!confirmCleanup ? <button type="button" disabled={busy || disabled} onClick={() => setConfirmCleanup(true)}>Revisar y limpiar archivos vencidos</button> :
        <div className="notebook-confirmation">
          <button type="button" disabled={busy || disabled} onClick={() => void run(async () => {
            const result = await execute<{ removed: number; pending: number; more: boolean }>({ action: 'cleanupNotebookDocuments' })
            setConfirmCleanup(false)
            setMessage(`Archivos retirados: ${result.removed}. Pendientes de reintento: ${result.pending}.${result.more ? ' Repite para revisar el lote siguiente.' : ''}`)
          })}>Confirmar limpieza</button>
          <button type="button" disabled={busy} onClick={() => setConfirmCleanup(false)}>Cancelar</button>
        </div>}
    </details>
    {message && <p role="status">{message}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </details>
}

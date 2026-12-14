import { useEffect, useRef, useState } from 'react'
import { NOTEBOOK_FILE_LIMIT, NOTEBOOK_FILE_TYPES, type NotebookDocument, type NotebookDocumentBody, type NotebookRequest } from '../../domain/bodeguica-notebook-documents'

export type ExecuteNotebook = <T>(request: NotebookRequest) => Promise<T>
const extensions: Record<string, string> = { pdf: 'application/pdf', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif' }
export const notebookError = (reason: unknown) => reason instanceof Error ? reason.message : 'No se pudo completar la operación.'

export async function encodeNotebookFile(file: File): Promise<NotebookDocumentBody> {
  if (file.size === 0 || file.size > NOTEBOOK_FILE_LIMIT) throw new Error(`«${file.name}» debe ocupar como máximo 5 MB.`)
  const type = file.type || extensions[file.name.split('.').at(-1)?.toLowerCase() ?? '']
  if (!NOTEBOOK_FILE_TYPES.some((accepted) => type === accepted)) throw new Error('Selecciona un PDF o una imagen JPEG, PNG, WebP o GIF.')
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve({ name: file.name, type, base64: String(reader.result).split(',')[1] })
    reader.onerror = () => reject(new Error('No se pudo leer el archivo seleccionado.'))
    reader.readAsDataURL(file)
  })
}

export function bytesFromBase64(content: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(content), (character) => character.charCodeAt(0))
}

export function downloadNotebookBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000)
}

export function BodeguicaNotebookDocuments({ noteId, execute, disabled, revision }: {
  noteId: string; execute: ExecuteNotebook; disabled: boolean; revision: number
}) {
  const [retired, setRetired] = useState<(NotebookDocument & { recoverUntil: number })[] | null>(null)
  const [files, setFiles] = useState<NotebookDocument[] | null>(null)
  const [preview, setPreview] = useState<{ file: NotebookDocument; url: string } | null>(null)
  const [remove, setRemove] = useState<NotebookDocument | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const locked = useRef(false)
  const filesInput = useRef<HTMLInputElement>(null)
  const replacementInput = useRef<HTMLInputElement>(null)
  const replacement = useRef<NotebookDocument | null>(null)

  async function reload() {
    const input = { noteId }
    const [active, removed] = await Promise.all([
      execute<NotebookDocument[]>({ action: 'listNotebookDocuments', input }),
      execute<(NotebookDocument & { recoverUntil: number })[]>({ action: 'listRetiredNotebookDocuments', input }),
    ])
    setFiles(active)
    setRetired(removed)
  }

  useEffect(() => {
    if (!preview) return
    return () => URL.revokeObjectURL(preview.url)
  }, [preview])
  useEffect(() => {
    setFiles(null)
    setRetired(null)
    setPreview(null)
    setRemove(null)
  }, [revision])

  async function run(task: () => Promise<void>, changed = false) {
    if (locked.current || disabled) return
    locked.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try { await task() }
    catch (reason) { setError(notebookError(reason)) }
    finally {
      if (changed) {
        try { await reload() }
        catch { setError((current) => current || 'No se pudo actualizar la lista. Pulsa Actualizar documentos.') }
      }
      setBusy(false)
      locked.current = false
    }
  }

  function upload(selected: File[], current?: NotebookDocument) {
    if (!selected.length) return
    void run(async () => {
      // Valida toda la selección antes de iniciar la primera subida.
      const bodies: NotebookDocumentBody[] = []
      for (const file of selected) bodies.push(await encodeNotebookFile(file))
      let saved = 0
      let cleanupPending = false
      try {
        for (const body of bodies) {
          const result = await execute<{ cleanupPending: boolean }>({
            action: 'saveNotebookDocument',
            input: { ...body, id: current?.id ?? crypto.randomUUID(), noteId, expectedVersion: current?.version ?? null },
          })
          saved++
          cleanupPending ||= result.cleanupPending
        }
      } catch (reason) {
        if (saved) setMessage(`${saved} de ${bodies.length} documentos guardados.`)
        throw reason
      }
      setPreview(null)
      setMessage(cleanupPending ? 'Documento guardado. Queda pendiente retirar la versión anterior del almacenamiento.' :
        current ? 'Documento sustituido.' : saved === 1 ? 'Documento adjuntado.' : `${saved} documentos adjuntados.`)
    }, true)
  }

  function show(file: NotebookDocument, download: boolean) {
    void run(async () => {
      const { base64 } = await execute<{ base64: string }>({ action: 'readNotebookDocument', input: file })
      const blob = new Blob([bytesFromBase64(base64)], { type: file.type })
      if (download) downloadNotebookBlob(blob, file.name)
      else setPreview({ file, url: URL.createObjectURL(blob) })
    })
  }

  return <section className="notebook-documents" aria-label="Documentos de la anotación">
    <div className="notebook-actions">
      <button className="bodeguica-secondary-button" type="button" disabled={busy || disabled} onClick={() => void run(reload)}>
        {files ? 'Actualizar documentos' : 'Ver documentos'}
      </button>
      <button className="bodeguica-secondary-button" type="button" disabled={busy || disabled} onClick={() => filesInput.current?.click()}>Adjuntar archivos</button>
    </div>
    <input ref={filesInput} type="file" multiple hidden accept={NOTEBOOK_FILE_TYPES.join(',')} onChange={(event) => {
      const selected = Array.from(event.target.files ?? [])
      event.target.value = ''
      upload(selected)
    }} />
    <input ref={replacementInput} type="file" hidden accept={NOTEBOOK_FILE_TYPES.join(',')} onChange={(event) => {
      const selected = Array.from(event.target.files ?? [])
      event.target.value = ''
      if (replacement.current) upload(selected, replacement.current)
      replacement.current = null
    }} />
    {files?.length === 0 && <p>Esta anotación no tiene documentos.</p>}
    {files?.map((file) => <div key={file.id} className="notebook-document">
      <strong>{file.name}</strong><small>{(file.size / 1024).toLocaleString('es-ES', { maximumFractionDigits: 1 })} KB</small>
      <div className="notebook-actions">
        <button type="button" disabled={busy || disabled} onClick={() => show(file, false)}>Consultar</button>
        <button type="button" disabled={busy || disabled} onClick={() => show(file, true)}>Descargar</button>
        <button type="button" disabled={busy || disabled} onClick={() => { replacement.current = file; replacementInput.current?.click() }}>Sustituir</button>
        <button type="button" disabled={busy || disabled} onClick={() => setRemove(file)}>Eliminar</button>
      </div>
    </div>)}
    {retired && retired.length > 0 && <details>
      <summary>Documentos recuperables ({retired.length})</summary>
      {retired.map((file) => <div key={file.id + '/' + file.version} className="notebook-document">
        <strong>{file.name}</strong>
        <small>Recuperable hasta {new Date(file.recoverUntil).toLocaleString('es')}</small>
        <button type="button" disabled={busy || disabled || files?.some((active) => active.id === file.id)}
          onClick={() => void run(async () => {
            await execute({ action: 'restoreDeletedNotebookDocument', input: file })
            setMessage('Documento recuperado en su anotación.')
          }, true)}>Recuperar documento</button>
        {files?.some((active) => active.id === file.id) && <small>Hay una versión activa de este documento.</small>}
      </div>)}
    </details>}
    {remove && <div className="notebook-confirmation">
      <p>¿Eliminar «{remove.name}» de la anotación?</p>
      <div className="notebook-actions">
        <button type="button" disabled={busy || disabled} onClick={() => void run(async () => {
          await execute({ action: 'deleteNotebookDocument', input: remove })
          setPreview(null)
          setRemove(null)
          setMessage('Documento retirado. Puedes recuperarlo durante siete días.')
        }, true)}>Confirmar eliminación</button>
        <button type="button" disabled={busy || disabled} onClick={() => setRemove(null)}>Cancelar</button>
      </div>
    </div>}
    {preview && <div className="notebook-document-preview">
      <strong>{preview.file.name}</strong>
      {preview.file.type === 'application/pdf'
        ? <p><a href={preview.url} target="_blank" rel="noopener noreferrer">Abrir PDF en el visor</a></p>
        : <img alt={preview.file.name} src={preview.url} />}
      <button type="button" onClick={() => setPreview(null)}>Cerrar vista</button>
    </div>}
    {busy && <p role="status">Procesando documentos…</p>}
    {message && <p className="operation-message" role="status">{message}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>
}

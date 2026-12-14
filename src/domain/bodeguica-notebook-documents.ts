import type { BodeguicaNotebookRequest } from './bodeguica-notebook'

export const NOTEBOOK_FILE_LIMIT = 5 * 1024 * 1024
export const NOTEBOOK_FILE_TYPES = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp', 'image/gif'] as const
export const NOTEBOOK_BACKUP_FORMAT = 'bodeguica-cuaderno'
export const NOTEBOOK_BACKUP_LIMIT = 200 * 1024 * 1024
export const NOTEBOOK_BACKUP_MAX_ENTRIES = 450
export const NOTEBOOK_MANIFEST_LIMIT = 8 * 1024 * 1024

export type NotebookCapacity = {
  label: string
  used: number
  limit: number
  unit: 'MiB' | 'unidades'
}[]

export function notebookBackupSize(manifest: { documents: Pick<NotebookDocument, 'id' | 'size'>[] }): number {
  const encoder = new TextEncoder()
  const envelope = encoder.encode(JSON.stringify({ manifest, files: [] })).length
  return envelope + manifest.documents.reduce((sum, doc, index) => sum +
    encoder.encode(JSON.stringify({ id: doc.id, base64: '' })).length + Math.ceil(doc.size / 3) * 4 + Number(index > 0), 0)
}

export interface NotebookDocument {
  id: string
  noteId: string
  version: string
  name: string
  type: typeof NOTEBOOK_FILE_TYPES[number]
  size: number
  sha256: string
}

export interface NotebookDocumentBody {
  name: string
  type: string
  base64: string
}

export type NotebookDocumentsRequest =
  | { action: 'listNotebookDocuments' | 'listRetiredNotebookDocuments'; input: { noteId: string } }
  | { action: 'readNotebookDocument' | 'deleteNotebookDocument' | 'restoreDeletedNotebookDocument'; input: Pick<NotebookDocument, 'id' | 'noteId' | 'version'> }
  | { action: 'saveNotebookDocument'; input: NotebookDocumentBody & { noteId: string; id: string; expectedVersion: string | null } }
  | { action: 'exportNotebookManifest' | 'cleanupNotebookDocuments' | 'notebookCapacity' }
  | { action: 'checkNotebookBackup'; input: { manifest: unknown } }
  | { action: 'stageNotebookDocument'; input: NotebookDocumentBody & { document: NotebookDocument; restoreId: string } }
  | { action: 'notebookRestoreStatus'; input: { restoreId: string } }
  | { action: 'restoreNotebookBackup'; input: { manifest: unknown; restoreId: string; revision: string } }

export type NotebookRequest = BodeguicaNotebookRequest | NotebookDocumentsRequest

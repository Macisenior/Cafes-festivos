import { NOTEBOOK_BACKUP_FORMAT, NOTEBOOK_BACKUP_LIMIT, NOTEBOOK_BACKUP_MAX_ENTRIES, NOTEBOOK_FILE_LIMIT, NOTEBOOK_MANIFEST_LIMIT, type NotebookDocument } from '../../domain/bodeguica-notebook-documents'

export interface NotebookManifest {
  format: string
  version: number
  groupId: string
  documents: NotebookDocument[]
}

const signature = 'BQCUADERNO2\n'
const magic = new TextEncoder().encode(signature)
const headerLength = magic.length + 4
const manifestLimit = NOTEBOOK_MANIFEST_LIMIT

export function notebookArchiveHeader(manifest: NotebookManifest): Blob {
  const json = new TextEncoder().encode(JSON.stringify(manifest))
  if (json.length > manifestLimit) throw new Error('El manifiesto excede el tamaño de una copia recuperable.')
  const header = new Uint8Array(headerLength)
  header.set(magic)
  new DataView(header.buffer).setUint32(magic.length, json.length)
  return new Blob([header, json])
}

function validateManifest(manifest: NotebookManifest) {
  if (manifest?.format !== NOTEBOOK_BACKUP_FORMAT || !(manifest.version === 1 || manifest.version === 2) || !Array.isArray(manifest.documents) ||
      manifest.documents.length > NOTEBOOK_BACKUP_MAX_ENTRIES) throw new Error('Selecciona una copia válida del Cuaderno de Bodeguica.')
}

function readBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1])
    reader.onerror = () => reject(new Error('No se pudo leer un adjunto de la copia.'))
    reader.readAsDataURL(blob)
  })
}

export async function openNotebookArchive(file: Blob) {
  if (file.size > NOTEBOOK_BACKUP_LIMIT) throw new Error('La copia supera los 200 MiB admitidos por esta versión.')
  const prefix = await file.slice(0, headerLength).arrayBuffer()
  if (prefix.byteLength < headerLength || new TextDecoder().decode(prefix.slice(0, magic.length)) !== signature) {
    const legacy = JSON.parse(await file.text()) as { manifest: NotebookManifest; files: { id: string; base64: string }[] }
    validateManifest(legacy.manifest)
    if (!Array.isArray(legacy.files)) throw new Error('La copia no contiene los archivos esperados.')
    const byId = new Map(legacy.files.map(entry => [entry.id, entry.base64]))
    if (byId.size !== legacy.files.length || byId.size !== legacy.manifest.documents.length) throw new Error('Faltan archivos en la copia o hay archivos repetidos.')
    return {
      manifest: legacy.manifest,
      async fileById(id: string) {
        const base64 = byId.get(id)
        if (!base64) throw new Error('Falta un documento de la copia.')
        return base64
      },
    }
  }

  const size = new DataView(prefix).getUint32(magic.length)
  if (size === 0 || size > manifestLimit || headerLength + size > file.size) throw new Error('El manifiesto está incompleto.')
  const manifest = JSON.parse(await file.slice(headerLength, headerLength + size).text()) as NotebookManifest
  validateManifest(manifest)
  let offset = headerLength + size
  const files = new Map<string, Blob>()
  for (const doc of manifest.documents) {
    if (!doc?.id || !Number.isSafeInteger(doc.size) || doc.size < 1 || doc.size > NOTEBOOK_FILE_LIMIT ||
        offset + doc.size > file.size || files.has(doc.id)) throw new Error('La copia contiene archivos truncados, repetidos o inválidos.')
    files.set(doc.id, file.slice(offset, offset + doc.size))
    offset += doc.size
  }
  if (offset !== file.size) throw new Error('La copia contiene datos adicionales.')
  return {
    manifest,
    async fileById(id: string) {
      const blob = files.get(id)
      if (!blob) throw new Error('Falta un documento de la copia.')
      return readBase64(blob)
    },
  }
}

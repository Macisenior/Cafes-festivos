import { expect, it } from 'vitest'
import { notebookBackupSize } from './bodeguica-notebook-documents'

it('mide el JSON de copia por bytes, incluidas las comillas y los caracteres multibyte', () => {
  const manifest = { notes: [{ concept: 'Piñón 🥘' }], documents: [{ id: 'a"\\ñ', size: 2 }, { id: 'b', size: 4 }] }
  const bytes = new TextEncoder().encode(JSON.stringify({
    manifest, files: [{ id: 'a"\\ñ', base64: 'AAA=' }, { id: 'b', base64: 'AAAAAA==' }],
  })).length
  expect(notebookBackupSize(manifest)).toBe(bytes)
})

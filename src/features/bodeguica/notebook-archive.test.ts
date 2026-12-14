import { afterEach, describe, expect, it, vi } from 'vitest'
import { notebookArchiveHeader, openNotebookArchive, type NotebookManifest } from './notebook-archive'

const manifest: NotebookManifest = {
  format: 'bodeguica-cuaderno',
  version: 1,
  groupId: 'demo',
  documents: [
    { id: 'primero', noteId: 'nota', version: 'v1', type: 'application/pdf', name: 'uno.pdf', size: 3, sha256: '0'.repeat(64) },
    { id: 'segundo', noteId: 'nota', version: 'v2', type: 'image/png', name: 'dos.png', size: 4, sha256: '1'.repeat(64) },
  ],
}

afterEach(() => vi.unstubAllGlobals())

describe('Copia del Cuaderno', () => {
  it('recupera adjuntos binarios por separado y sin convertir toda la copia en texto', async () => {
    vi.stubGlobal('FileReader', class {
      result = ''
      onload?: () => void
      async readAsDataURL(blob: Blob) {
        this.result = 'data:application/octet-stream;base64,' + Buffer.from(await blob.arrayBuffer()).toString('base64')
        this.onload?.()
      }
    })
    const archive = new Blob([notebookArchiveHeader(manifest), Uint8Array.of(0, 250, 255), Uint8Array.of(3, 4, 5, 6)])
    const text = vi.spyOn(archive, 'text')
    const restored = await openNotebookArchive(archive)
    expect(restored.manifest).toEqual(manifest)
    expect(await restored.fileById('segundo')).toBe('AwQFBg==')
    expect(await restored.fileById('primero')).toBe('APr/')
    expect(text).not.toHaveBeenCalled()
  })

  it('admite la copia JSON anterior y rechaza los datos truncados o añadidos', async () => {
    const json = new Blob([JSON.stringify({ manifest, files: [
      { id: 'primero', base64: 'APr/' }, { id: 'segundo', base64: 'AwQFBg==' },
    ] })])
    const restored = await openNotebookArchive(json)
    expect(await restored.fileById('primero')).toBe('APr/')
    for (const size of [6, 8]) {
      await expect(openNotebookArchive(new Blob([notebookArchiveHeader(manifest), new Uint8Array(size)]))).rejects.toThrow()
    }
  })
})

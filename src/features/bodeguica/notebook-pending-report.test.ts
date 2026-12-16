import { expect, it } from 'vitest'
import type { NotebookNote } from '../../domain/bodeguica-notebook'
import { createNotebookPendingPdf, notebookPendingReport } from './notebook-pending-report'

const note: NotebookNote = {
  id: 'a', revision: 'r', date: '2026-12-15', concept: 'Verduras', notes: '',
  archived: false, amountInCents: 1500, registeredInCents: 300, purchaseIds: [],
}

it('incluye pendientes archivados de otras fechas y excluye lo que no tiene importe pendiente', async () => {
  const report = notebookPendingReport([
    note,
    { ...note, id: 'b', date: '2025-01-02', concept: 'Arroz', archived: true, amountInCents: 750, registeredInCents: 0 },
    { ...note, id: 'c', concept: 'Completa', registeredInCents: 1500 },
    { ...note, id: 'd', concept: 'Sin importe', amountInCents: null },
  ])
  expect(report.rows.map(({ id, archived, amountInCents }) => [id, archived, amountInCents])).toEqual([
    ['a', false, 1200], ['b', true, 750],
  ])
  expect(report.totalInCents).toBe(1950)
  const pdf = await createNotebookPendingPdf(report, '15/12/2026').text()
  expect(pdf).toContain('Archivada')
  expect(pdf).toContain('Arroz')
  expect(pdf).toContain('19,50')
  expect(pdf).not.toContain('Completa')
})

it('permite generar el informe con total cero', async () => {
  const report = notebookPendingReport([])
  expect(report).toEqual({ rows: [], totalInCents: 0 })
  expect(await createNotebookPendingPdf(report, '15/12/2026').text()).toContain('0,00')
})

it('muestra en pantalla y en el PDF las unidades de las anotaciones archivadas', async () => {
  const report = notebookPendingReport([{ ...note, archived: true, amountInCents: 2156, registeredInCents: 578, totalUnits: 56, registeredUnits: 15 }])
  expect(report.rows[0]).toMatchObject({pendingUnits:41,amountInCents:1578})
  expect(report.totalInCents).toBe(1578)
  const pdf = await createNotebookPendingPdf(report, '16/12/2026').text()
  expect(pdf).toContain('Unidades pendientes: 41')
  expect(pdf).toContain('15,78')
})

import type { NotebookNote } from '../../domain/bodeguica-notebook'
import { createStyledPdfDocument, formatPdfDate } from '../administracion/historical-pdf'

export function notebookPendingReport(notes: readonly NotebookNote[]) {
  const rows = notes.flatMap(({ id, concept, date, archived, amountInCents, registeredInCents, totalUnits, registeredUnits }) => {
    if (amountInCents === null || amountInCents <= registeredInCents) return []
    return [{ id, concept, date, archived, amountInCents: amountInCents - registeredInCents,
      ...(totalUnits === undefined ? {} : { pendingUnits: totalUnits - (registeredUnits ?? 0) }) }]
  }).sort((a, b) => b.date.localeCompare(a.date) || a.concept.localeCompare(b.concept, 'es') || a.id.localeCompare(b.id))

  return { rows, totalInCents: rows.reduce((total, row) => total + row.amountInCents, 0) }
}

export function createNotebookPendingPdf(report: ReturnType<typeof notebookPendingReport>, generatedOn: string) {
  return createStyledPdfDocument({
    title: 'Pendientes del Cuaderno',
    sectionTitle: 'CUADERNO DE BODEGUICA',
    groupName: 'Bodeguica',
    generatedOn,
    filters: ['Todas las fechas · Incluye anotaciones archivadas'],
    rows: report.rows.map((row) => ({
      title: row.concept,
      detail: formatPdfDate(row.date) + (row.archived ? ' · Archivada' : '') + (row.pendingUnits === undefined ? '' : ' · Unidades pendientes: ' + row.pendingUnits),
      amountInCents: row.amountInCents,
    })),
    summary: [{ label: 'Total pendiente de asignar', amountInCents: report.totalInCents }],
  })
}

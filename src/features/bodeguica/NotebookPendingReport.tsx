import { useState } from 'react'
import type { NotebookNote } from '../../domain/bodeguica-notebook'
import { formatPdfDate, formatPdfMoney } from '../administracion/historical-pdf'
import { downloadNotebookBlob } from './BodeguicaNotebookDocuments'
import { createNotebookPendingPdf, notebookPendingReport } from './notebook-pending-report'

export function NotebookPendingReport({ notes }: { notes: readonly NotebookNote[] }) {
  const [open, setOpen] = useState(false)
  const report = notebookPendingReport(notes)

  function download() {
    const generatedOn = new Date().toLocaleString('es-ES', { timeZone: 'Europe/Madrid' })
    downloadNotebookBlob(createNotebookPendingPdf(report, generatedOn), 'bodeguica-pendientes-del-cuaderno.pdf')
  }

  return <details className="notebook-entry notebook-pending-report" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><strong>Informe de pendientes del Cuaderno</strong></summary>
    {open && <>
      <div className="notebook-actions">
        <p><strong>Total pendiente de asignar · {formatPdfMoney(report.totalInCents)}</strong></p>
        <button type="button" className="bodeguica-secondary-button" onClick={download}>Descargar PDF de pendientes</button>
      </div>
      {report.rows.length ? <ul className="bodeguica-records">
        {report.rows.map((row) => <li key={row.id}>
          <div className="bodeguica-record-heading">
            <strong>{row.concept}</strong>
            <strong>{formatPdfMoney(row.amountInCents)}</strong>
          </div>
          <time dateTime={row.date}>{formatPdfDate(row.date)}</time>
          {row.pendingUnits !== undefined && <small className="notebook-pending-archived">Unidades pendientes: {row.pendingUnits}</small>}
          {row.archived && <small className="notebook-pending-archived">Archivada</small>}
        </li>)}
      </ul> : <p>No hay anotaciones con importe pendiente de asignar.</p>}
    </>}
  </details>
}

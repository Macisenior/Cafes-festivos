import { useMemo, useState } from 'react'
import type { BodeguicaBackup } from '../../domain/bodeguica-administration'
import { createBodeguicaManagementReport } from '../../domain/bodeguica-management-report'
import { isBodeguicaDateRangeValid } from '../../domain/bodeguica-report'
import { formatPdfMoney } from '../administracion/historical-pdf'
import { createBodeguicaManagementPdf, managementReportPeriod, managementReportSections } from './bodeguica-management-report-view'

export function BodeguicaManagementReport({ data }: { data: BodeguicaBackup }) {
  const [open, setOpen] = useState(false)
  const [byDates, setByDates] = useState(false)
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const valid = !byDates || Boolean(from && to && isBodeguicaDateRangeValid({ from, to }))
  const report = useMemo(() => open && valid
    ? createBodeguicaManagementReport(data, byDates ? { from, to } : { from: '', to: '' })
    : null, [data, open, valid, byDates, from, to])

  function download() {
    if (!report) return
    const timestamp = new Date(data.generatedAt).toLocaleString('es-ES')
    const url = URL.createObjectURL(createBodeguicaManagementPdf(report, data.group.name, timestamp))
    const link = document.createElement('a')
    link.href = url
    link.download = byDates ? `bodeguica-gestion-${from}-${to}.pdf` : 'bodeguica-gestion-desde-el-inicio.pdf'
    link.click()
    window.setTimeout(() => URL.revokeObjectURL(url), 1000)
  }

  return <details className="bodeguica-panel bodeguica-admin-panel bodeguica-disclosure" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary><strong>Informe general de gestión</strong></summary>
    {open && <div className="bodeguica-disclosure-content">
      <div className="bodeguica-admin-fields">
        <label>Período<select value={byDates ? 'dates' : 'all'} onChange={(event) => setByDates(event.target.value === 'dates')}>
          <option value="all">Desde el inicio</option>
          <option value="dates">Por fechas</option>
        </select></label>
        {byDates && <>
          <label>Desde<input type="date" value={from} max={to || undefined} onChange={(event) => setFrom(event.target.value)} /></label>
          <label>Hasta<input type="date" value={to} min={from || undefined} onChange={(event) => setTo(event.target.value)} /></label>
        </>}
      </div>
      {!valid && <p role="status">Indica las dos fechas en orden para consultar el período.</p>}
      {report && <>
        <div className="bodeguica-admin-person">
          <div><strong>{managementReportPeriod(report.range)}</strong>
            <p className={report.reconciled ? 'positive' : 'negative'}>{report.reconciled ? 'Cuadre correcto' : 'Cuadre pendiente de revisión'}</p>
          </div>
          <button type="button" className="bodeguica-admin-primary" onClick={download}>Descargar PDF</button>
        </div>
        {managementReportSections(report).map(({ title, rows }, index) => <details key={title} className="bodeguica-admin-form" open={index === 0 ? true : undefined}>
          <summary>{title}</summary>
          {rows.length ? <ul className="bodeguica-records">
            {rows.map((row, index) => <li key={index}>
              <div className="bodeguica-record-heading"><strong>{row.title}</strong>
                <strong className={row.amountInCents < 0 ? 'negative' : undefined}>{formatPdfMoney(row.amountInCents)}</strong></div>
              {row.detail && <small>{row.detail}</small>}
            </li>)}
          </ul> : <p>Sin movimientos en esta sección.</p>}
        </details>)}
      </>}
    </div>}
  </details>
}

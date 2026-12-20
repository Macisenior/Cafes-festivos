import { useEffect, useRef, useState } from 'react'
import type { BodeguicaConsumption, BodeguicaInformationState } from '../../domain/bodeguica'
import type { ConsumptionPdfSelection } from '../../domain/bodeguica-administration'
import { formatPdfDate } from '../administracion/historical-pdf'
import { createPdfFile, sharePdfBlob } from '../administracion/native-pdf-share'
import {
  consumptionReportDate, consumptionReportNote, consumptionReportTitles, consumptionReportToday, createBodeguicaConsumptionPdf,
  includedConsumptionSessions, prepareLocalAccumulatedConsumptionReport, prepareLocalConsumptionReport,
  type CompleteConsumptionPdf, type ConsumptionReport, type ConsumptionReportMode, type ConsumptionReportScope,
} from './bodeguica-consumption-pdf'
import './bodeguica-consumption-share.css'

export interface ConsumptionShareProps {
  item: BodeguicaConsumption
  groupName: string
  purchaseNames: ReadonlyMap<string, string>
  personNames: ReadonlyMap<string, string>
  allConsumptions: readonly BodeguicaConsumption[]
  loadComplete?: (selection: ConsumptionPdfSelection) => Promise<CompleteConsumptionPdf>
  refresh?: () => Promise<BodeguicaInformationState>
}

const publicModes = ['resumido', 'detallado', 'individual'] as const
const adminModes = [...publicModes, 'completo'] as const
const guidance: Record<ConsumptionReportMode, string> = {
  resumido: 'Para compartir en el grupo. Incluye los recuentos y el total.',
  detallado: 'Para compartir en el grupo. Revisa si algún concepto contiene datos personales.',
  individual: 'Para envío privado. Revisa el nombre y elige tú el destinatario.',
  completo: 'Consulta de Administración. Incluye los cargos de todos los participantes.',
}

interface PreviewData { report: ConsumptionReport; pdf: Blob }

function ConsumptionPdfPreview({ report, pdf }: PreviewData) {
  const [url, setUrl] = useState('')
  const [message, setMessage] = useState('')
  const [sharing, setSharing] = useState(false)
  const inFlight = useRef(false)
  const filename = `bodeguica-${report.mode}${report.scope === 'accumulated' ? '-acumulado' : ''}-${report.date}.pdf`
  const title = consumptionReportTitles[report.mode]
  useEffect(() => {
    const objectUrl = URL.createObjectURL(pdf)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL(objectUrl)
  }, [pdf])

  let canShare = false
  if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
    try { canShare = navigator.canShare?.({ files: [createPdfFile(pdf, filename)] }) === true } catch { /* queda la descarga */ }
  }
  async function share() {
    if (inFlight.current) return
    inFlight.current = true
    setSharing(true)
    setMessage('')
    try {
      const result = await sharePdfBlob(pdf, filename, 'Informe de consumo de Bodeguica')
      if (result === 'unsupported') setMessage('Este navegador no puede compartir el archivo. Puedes descargar el PDF.')
    } catch {
      setMessage('No se pudo abrir el menú de compartir. Puedes descargar el PDF.')
    } finally {
      inFlight.current = false
      setSharing(false)
    }
  }

  return <section className="bodeguica-consumption-preview-panel" aria-label="Vista previa del PDF">
    <div className="bodeguica-consumption-preview-paper">
      <header><small>Gastos del Grupo · Bodeguica</small><h4>{title}</h4>
        <p>{report.groupName} · {consumptionReportDate(report)}</p>
        {consumptionReportNote(report.mode) && <small>{consumptionReportNote(report.mode)}</small>}
      </header>
      {report.sections.map(({ title, rows }) => <section key={title}>
        <h5>{title}</h5>
        <dl>{rows.map(({ label, value }, index) => <div key={index}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
      </section>)}
      {report.total && <dl className="bodeguica-consumption-preview-total"><div><dt>{report.total.label}</dt>
        <dd data-balance-tone={report.total.tone}>{report.total.value}</dd></div></dl>}
    </div>
    <div className="bodeguica-consumption-share-actions">
      {canShare && <button type="button" className="bodeguica-primary-button" disabled={sharing} onClick={() => void share()}>Compartir PDF</button>}
      {url && <><a className="bodeguica-secondary-button" href={url} download={filename}>Descargar PDF</a>
        <a href={url} target="_blank" rel="noopener noreferrer">Abrir PDF original</a></>}
    </div>
    {message && <p role="status">{message}</p>}
  </section>
}

function ConsumptionShareForm({ item, groupName, purchaseNames, personNames, allConsumptions, loadComplete, refresh }: ConsumptionShareProps) {
  const [mode, setMode] = useState<ConsumptionReportMode>('resumido')
  const [scope, setScope] = useState<ConsumptionReportScope>('single')
  const [personId, setPersonId] = useState('')
  const [preview, setPreview] = useState<PreviewData | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const through = consumptionReportToday()
  const sessions = scope === 'accumulated' ? includedConsumptionSessions(allConsumptions, through) : [item]
  const participants = [...new Set(sessions.flatMap((session) => session.allocations.map(({ personId }) => personId)))]
    .filter((id) => personNames.has(id))
    .sort((a, b) => personNames.get(a)!.localeCompare(personNames.get(b)!, 'es'))

  async function generate() {
    if (busy) return
    setBusy(true)
    setError('')
    setPreview(null)
    try {
      if (mode === 'completo') {
        if (!loadComplete) return
        const { report, pdfBase64 } = await loadComplete(scope === 'single' ? { scope, id: item.id } : { scope })
        const bytes = Uint8Array.from(atob(pdfBase64), (char) => char.charCodeAt(0))
        setPreview({ report, pdf: new Blob([bytes], { type: 'application/pdf' }) })
      } else {
        const latest = await refresh?.()
        const current = latest ? latest.consumptions.find(({ id }) => id === item.id) : item
        const source = {
          groupName,
          purchaseNames: latest ? new Map(latest.purchases.map(({ id, concept }) => [id, concept])) : purchaseNames,
          personNames: latest ? new Map(latest.people.map(({ id, name }) => [id, name])) : personNames,
        }
        const report = scope === 'accumulated'
          ? prepareLocalAccumulatedConsumptionReport({ ...source, through, items: latest?.consumptions ?? allConsumptions, accountState: latest }, mode, personId)
          : current && prepareLocalConsumptionReport({ ...source, item: current }, mode, personId)
        if (!report) throw new Error('Informe no disponible.')
        setPreview({ report, pdf: createBodeguicaConsumptionPdf(report) })
      }
    } catch {
      setError('No se pudo preparar el PDF. Actualiza el historial y vuelve a intentarlo.')
    } finally {
      setBusy(false)
    }
  }

  return <div className="bodeguica-consumption-share-body">
    <div className="bodeguica-consumption-share-fields">
      <label>Alcance<select value={scope} disabled={busy} onChange={(event) => {
        setScope(event.target.value as ConsumptionReportScope); setPersonId(''); setPreview(null); setError('')
      }}>
        <option value="single">Este consumo</option>
        <option value="accumulated">Todos hasta hoy ({formatPdfDate(through)})</option>
      </select></label>
      <label>Modalidad<select value={mode} disabled={busy} onChange={(event) => {
        setMode(event.target.value as ConsumptionReportMode); setPreview(null); setError('')
      }}>
        {(loadComplete ? adminModes : publicModes).map((id) => <option value={id} key={id}>{consumptionReportTitles[id]}</option>)}
      </select></label>
      {mode === 'individual' && <label>Participante<select value={personId} disabled={busy} onChange={(event) => {
        setPersonId(event.target.value); setPreview(null); setError('')
      }}>
        <option value="">Selecciona un participante</option>
        {participants.map((id) => <option value={id} key={id}>{personNames.get(id)}</option>)}
      </select></label>}
      <p>{guidance[mode]}</p>
      <button type="button" className="bodeguica-secondary-button" disabled={busy || (mode === 'individual' && !personId)}
        onClick={() => void generate()}>{busy ? 'Preparando…' : 'Ver vista previa'}</button>
      {error && <p className="form-error" role="alert">{error}</p>}
    </div>
    {preview && <ConsumptionPdfPreview {...preview} />}
  </div>
}

export function BodeguicaConsumptionShare(props: ConsumptionShareProps) {
  const [open, setOpen] = useState(false)
  if (props.item.cancelled) return null
  return <details className="bodeguica-consumption-share" onToggle={(event) => setOpen(event.currentTarget.open)}>
    <summary>Compartir informe</summary>
    {open && <ConsumptionShareForm key={props.item.revision ?? props.item.id} {...props} />}
  </details>
}

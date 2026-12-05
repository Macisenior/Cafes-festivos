import { useEffect, useRef, useState, type FormEvent } from 'react'
import { remainingPurchaseInCents, type BodeguicaConsumption, type BodeguicaPurchase } from '../../domain/bodeguica'
import type { BodeguicaAdministrationRequest, BodeguicaAudit, BodeguicaBackup, BodeguicaBackupCounts, BodeguicaCorrectionRequest, BodeguicaRestorePreview } from '../../domain/bodeguica-administration'
import type { Group } from '../../domain/entities'
import { FirestoreV4AdministrationFunctionsClient } from '../../infrastructure/functions/firestore-v4-administration-functions-client'
import { formatPdfDate, formatPdfMoney } from '../administracion/historical-pdf'
import { eurosToCents } from '../aportaciones/cash-contribution-request'
import './bodeguica-information.css'

const client = new FirestoreV4AdministrationFunctionsClient()

type Selection = { kind: 'purchase' | 'consumption'; id: string }
type PreparedRestore = { backup: unknown; preview: BodeguicaRestorePreview; operationId: string }

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : 'Error desconocido.'
}

function euros(cents: number): string {
  return (cents / 100).toFixed(2).replace('.', ',')
}

function download(backup: BodeguicaBackup) {
  const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `bodeguica-${backup.group.id}-${backup.generatedAt.replace(/[:.]/g, '-')}.json`
  link.click()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function RestoreSummary({ label, data }: { label: string; data: BodeguicaBackupCounts }) {
  return <li><strong>{label}</strong> · {data.people} personas · {data.contributions} aportaciones · {data.purchases} compras · {data.consumptions} consumos · Caja {formatPdfMoney(data.cashInCents)} · Pendiente {formatPdfMoney(data.pendingInCents)}</li>
}

function EditMovement({ selection, data, busy, onSave }: {
  selection: Selection
  data: BodeguicaBackup
  busy: boolean
  onSave(operation: BodeguicaCorrectionRequest): Promise<void>
}) {
  const [formError, setFormError] = useState('')
  const operationId = useRef<string | null>(null)
  const purchase = selection.kind === 'purchase' ? data.purchases.find((item) => item.id === selection.id) : undefined
  const consumption = selection.kind === 'consumption' ? data.consumptions.find((item) => item.id === selection.id) : undefined
  const movement = purchase ?? consumption
  if (!movement) return null

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy || !movement) return
    const values = new FormData(event.currentTarget)
    setFormError('')
    try {
      const base = {
        operationId: operationId.current ??= crypto.randomUUID(),
        expectedRevision: movement.revision ?? null,
        id: movement.id, date: String(values.get('date')), reason: String(values.get('reason')),
      }
      if (purchase) {
        await onSave({ action: 'correctPurchase', input: {
          ...base, concept: String(values.get('concept')), originalAmountInCents: eurosToCents(String(values.get('amount'))),
        } })
      } else {
        const lines = data.purchases.flatMap((item) => {
          const value = String(values.get(`purchase-${item.id}`) ?? '').trim()
          return value ? [{ purchaseId: item.id, amountInCents: eurosToCents(value) }] : []
        })
        await onSave({ action: 'correctConsumption', input: { ...base, lines, participantIds: values.getAll('participant').map(String) } })
      }
    } catch (reason) {
      setFormError(errorText(reason))
    }
  }

  return <form className="expense-form" onSubmit={(event) => void submit(event)}>
    <fieldset className="expense-form" disabled={busy}>
      <legend>{purchase ? 'Corregir compra' : 'Corregir consumo'}</legend>
      <label>Fecha<input type="date" name="date" defaultValue={movement.date} required /></label>
      {purchase && <>
        <label>Concepto<input name="concept" defaultValue={purchase.concept} required /></label>
        <label>Importe de la compra (€)<input name="amount" inputMode="decimal" defaultValue={euros(purchase.originalAmountInCents)} required /></label>
      </>}
      {consumption && <>
        <fieldset><legend>Compras e importes consumidos (€)</legend>
          {data.purchases.map((item) => {
            const previous = consumption.lines.find((line) => line.purchaseId === item.id)?.amountInCents ?? 0
            const available = remainingPurchaseInCents(item) + previous
            return available > 0 && <label key={item.id}>{item.concept} · hasta {formatPdfMoney(available)}
              <input name={`purchase-${item.id}`} inputMode="decimal" defaultValue={previous ? euros(previous) : ''} />
            </label>
          })}
        </fieldset>
        <fieldset><legend>Participantes · reparto a partes iguales</legend>
          {data.people.filter((person) => person.isActive || consumption.participantIds.includes(person.id)).map((person) => <label key={person.id}>
            <input type="checkbox" name="participant" value={person.id} defaultChecked={consumption.participantIds.includes(person.id)} />
            {person.name}{person.isActive ? '' : ' (inactiva)'}</label>)}
        </fieldset>
      </>}
      <label>Motivo de la corrección<input name="reason" required /></label>
      <button type="submit">Guardar corrección</button>
    </fieldset>
    {formError && <p className="form-error" role="alert">{formError}</p>}
  </form>
}

function describeAudit(entry: BodeguicaAudit): string {
  if (entry.kind === 'restore') return 'Copia del ' + new Date(entry.sourceGeneratedAt).toLocaleString('es-ES')
  if (entry.kind === 'purchase') {
    const label = (item: BodeguicaPurchase) => `${item.concept} · ${formatPdfDate(item.date)} · ${formatPdfMoney(item.originalAmountInCents)}`
    return `${label(entry.before)} → ${label(entry.after)}`
  }
  const label = (item: BodeguicaConsumption) => `${formatPdfDate(item.date)} · ${item.participantIds.length} participantes · ${formatPdfMoney(item.lines.reduce((sum, line) => sum + line.amountInCents, 0))}`
  return `${label(entry.before)} → ${label(entry.after)}`
}

export function BodeguicaAdministrationPage({ group, pin }: { group: Group; pin: string }) {
  const [data, setData] = useState<BodeguicaBackup | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [prepared, setPrepared] = useState<PreparedRestore | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const locked = useRef(true)

  useEffect(() => {
    let cancelled = false
    void client.executeBodeguicaAdministration<BodeguicaBackup>(pin, group.id, { action: 'export' })
      .then((snapshot) => { if (!cancelled) setData(snapshot) })
      .catch((reason: unknown) => { if (!cancelled) setError(errorText(reason)) })
      .finally(() => { if (!cancelled) { locked.current = false; setBusy(false) } })
    return () => { cancelled = true }
  }, [group.id, pin])

  async function action(run: () => Promise<void>) {
    if (locked.current) return
    locked.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try { await run() } catch (reason) { setError(errorText(reason)) }
    finally { locked.current = false; setBusy(false) }
  }

  function execute<T>(request: BodeguicaAdministrationRequest) {
    return client.executeBodeguicaAdministration<T>(pin, group.id, request)
  }

  async function reload() {
    try { setData(await execute<BodeguicaBackup>({ action: 'export' })) }
    catch (reason) { setError(`No se ha podido actualizar la vista: ${errorText(reason)}`) }
  }

  function correct(request: BodeguicaCorrectionRequest) {
    return action(async () => {
      await execute<BodeguicaAudit>(request)
      setSelection(null)
      setPrepared(null)
      setMessage('Corrección registrada en la auditoría.')
      await reload()
    })
  }

  function previewFile(file: File) {
    return action(async () => {
      setPrepared(null)
      if (file.size > 2_000_000) throw new Error('El archivo de copia supera el tamaño admitido.')
      const backup: unknown = JSON.parse(await file.text())
      const preview = await execute<BodeguicaRestorePreview>({ action: 'previewRestore', backup })
      setPrepared({ backup, preview, operationId: crypto.randomUUID() })
    })
  }

  function restore() {
    return action(async () => {
      if (!prepared) return
      await execute<BodeguicaAudit>({ action: 'restore', backup: prepared.backup, token: prepared.preview.token, operationId: prepared.operationId })
      setPrepared(null)
      setSelection(null)
      setMessage('Restauración completada. La copia previa se puede descargar desde la auditoría.')
      await reload()
    })
  }

  const selectedRevision = selection?.kind === 'purchase'
    ? data?.purchases.find((item) => item.id === selection.id)?.revision
    : data?.consumptions.find((item) => item.id === selection?.id)?.revision

  return <section className="expense-section bodeguica-administration" aria-labelledby="bodeguica-admin-title">
    <div className="section-heading">
      <h2 id="bodeguica-admin-title">{group.name} · Administración</h2>
      <button type="button" disabled={busy} onClick={() => void action(reload)}>Actualizar datos</button>
    </div>
    {error && <p className="form-error" role="alert">{error}</p>}
    {message && <p className="operation-message" role="status">{message}</p>}
    {data && <>
      <section aria-labelledby="bodeguica-corrections-title">
        <h3 id="bodeguica-corrections-title">Correcciones</h3>
        <div className="history-filters">
          <label>Compra<select value={selection?.kind === 'purchase' ? selection.id : ''} disabled={busy}
            onChange={(event) => setSelection(event.target.value ? { kind: 'purchase', id: event.target.value } : null)}>
            <option value="">Selecciona una compra</option>
            {data.purchases.map((item) => <option key={item.id} value={item.id}>{formatPdfDate(item.date)} · {item.concept}</option>)}
          </select></label>
          <label>Consumo<select value={selection?.kind === 'consumption' ? selection.id : ''} disabled={busy}
            onChange={(event) => setSelection(event.target.value ? { kind: 'consumption', id: event.target.value } : null)}>
            <option value="">Selecciona un consumo</option>
            {data.consumptions.map((item) => <option key={item.id} value={item.id}>
              {formatPdfDate(item.date)} · {formatPdfMoney(item.lines.reduce((sum, line) => sum + line.amountInCents, 0))}
            </option>)}
          </select></label>
        </div>
        {selection && <EditMovement key={selection.kind + selection.id + (selectedRevision ?? '')} selection={selection} data={data} busy={busy} onSave={correct} />}
      </section>

      <section aria-labelledby="bodeguica-backup-title">
        <h3 id="bodeguica-backup-title">Copia y restauración de este grupo</h3>
        <div className="history-filters">
          <button type="button" disabled={busy} onClick={() => void action(async () => download(await execute<BodeguicaBackup>({ action: 'export' })))}>Descargar copia</button>
          <label>Archivo de copia<input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void previewFile(file)
          }} /></label>
        </div>
        {prepared && <div>
          <p>La restauración reemplaza los datos de {group.name}. Se guardará una copia previa y se conservará la auditoría.</p>
          <ul><RestoreSummary label="Estado actual" data={prepared.preview.before} /><RestoreSummary label="Estado de la copia" data={prepared.preview.after} /></ul>
          <button type="button" disabled={busy} onClick={() => void restore()}>Confirmar restauración de {group.name}</button>{' '}
          <button type="button" disabled={busy} onClick={() => setPrepared(null)}>Cancelar</button>
        </div>}
      </section>

      <section aria-labelledby="bodeguica-audit-title">
        <h3 id="bodeguica-audit-title">Auditoría</h3>
        {data.audit.length === 0 && <p>No hay correcciones ni restauraciones registradas.</p>}
        <ul className="bodeguica-records">
          {[...data.audit].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).map((entry) => <li key={entry.id}>
            <strong>{entry.kind === 'restore' ? 'Restauración' : entry.kind === 'purchase' ? 'Corrección de compra' : 'Corrección de consumo'}</strong>
            <p>{entry.reason} · {new Date(entry.recordedAt).toLocaleString('es-ES')}</p>
            <p>{describeAudit(entry)}</p>
            <details><summary>Detalle de auditoría</summary>
              <p>Usuario: {entry.actorUid}</p>
              {entry.kind !== 'restore' && <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify({ anterior: entry.before, posterior: entry.after }, null, 2)}</pre>}
            </details>
            {entry.kind === 'restore' && <button type="button" disabled={busy} onClick={() => void action(async () => {
              download(await execute<BodeguicaBackup>({ action: 'checkpoint', operationId: entry.id }))
            })}>Descargar copia previa</button>}
          </li>)}
        </ul>
      </section>
    </>}
  </section>
}

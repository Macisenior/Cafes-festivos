import { useEffect, useRef, useState, type FormEvent } from 'react'
import { remainingPurchaseInCents, type BodeguicaConsumption, type BodeguicaPurchase } from '../../domain/bodeguica'
import type { BodeguicaAdministrationRequest, BodeguicaAudit, BodeguicaBackup, BodeguicaBackupCounts, BodeguicaContribution, BodeguicaCorrectionRequest, BodeguicaPersonCandidate, BodeguicaPersonRequest, BodeguicaRestorePreview } from '../../domain/bodeguica-administration'
import type { Group, Person } from '../../domain/entities'
import { FirestoreV4AdministrationFunctionsClient } from '../../infrastructure/functions/firestore-v4-administration-functions-client'
import { formatPdfDate, formatPdfMoney } from '../administracion/historical-pdf'
import { eurosToCents } from '../aportaciones/cash-contribution-request'
import { BodeguicaNotebook } from './BodeguicaNotebook'
import { BodeguicaManagementReport } from './BodeguicaManagementReport'
import { BodeguicaConsumptionHistory } from './BodeguicaConsumptionHistory'
import type { CompleteConsumptionPdf } from './bodeguica-consumption-pdf'
import { BodeguicaPeople } from './BodeguicaPeople'
import './bodeguica-information.css'

const client = new FirestoreV4AdministrationFunctionsClient()

type AdministrationSnapshot = BodeguicaBackup & { cancelPurchaseEnabled?: boolean; cancelConsumptionEnabled?: boolean }

type Selection = { kind: 'contribution' | 'purchase' | 'consumption'; id: string }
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
  const contribution = selection.kind === 'contribution' ? data.contributions.find((item) => item.id === selection.id) : undefined
  const purchase = selection.kind === 'purchase' ? data.purchases.find((item) => item.id === selection.id) : undefined
  const consumption = selection.kind === 'consumption' ? data.consumptions.find((item) => item.id === selection.id) : undefined
  const movement = contribution ?? purchase ?? consumption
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
      if (contribution) {
        await onSave({ action: 'correctContribution', input: {
          ...base, personId: String(values.get('personId')), amountInCents: eurosToCents(String(values.get('amount'))),
        } })
      } else if (purchase) {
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

  return <form className="expense-form bodeguica-admin-form" onSubmit={(event) => void submit(event)}>
    <fieldset className="expense-form" disabled={busy}>
      <legend>{contribution ? 'Corregir aportación' : purchase ? 'Corregir compra' : 'Corregir consumo'}</legend>
      <label>Fecha<input type="date" name="date" defaultValue={movement.date ?? ''} required /></label>
      {contribution && <>
        <label>Persona<select name="personId" defaultValue={contribution.personId} required>
          {data.people.filter((person) => person.isActive || person.id === contribution.personId).map((person) => <option key={person.id} value={person.id}>
            {person.name}{person.isActive ? '' : ' (de baja)'}
          </option>)}
        </select></label>
        <label>Importe de la aportación (€)<input name="amount" inputMode="decimal" defaultValue={euros(contribution.amountInCents)} required /></label>
      </>}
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
      <button type="submit" className="bodeguica-admin-primary">Guardar corrección</button>
    </fieldset>
    {formError && <p className="form-error" role="alert">{formError}</p>}
  </form>
}

function CancelPurchase({ purchase, busy, onSave }: {
  purchase: BodeguicaPurchase
  busy: boolean
  onSave(operation: BodeguicaCorrectionRequest): Promise<void>
}) {
  const operationId = useRef<string | null>(null)
  if (purchase.consumedAmountInCents > 0) return <p>Esta compra tiene consumos asociados y no se puede anular.</p>

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim()
    if (busy || !reason) return
    void onSave({ action: 'cancelPurchase', input: {
      id: purchase.id, operationId: operationId.current ??= crypto.randomUUID(),
      expectedRevision: purchase.revision ?? null, reason,
    } })
  }

  return <details className="bodeguica-admin-form">
    <summary>Anular compra</summary>
    <form className="expense-form" onSubmit={confirm}>
      <p>Se reintegrarán <strong>{formatPdfMoney(purchase.originalAmountInCents)}</strong> en caja con efecto desde el {formatPdfDate(purchase.date)}. Se conservará la compra en la auditoría. Si está vinculada al Cuaderno, volverá a quedar pendiente de asignar.</p>
      <label>Motivo de la anulación<input name="reason" maxLength={300} disabled={busy} required /></label>
      <button type="submit" className="bodeguica-admin-primary" disabled={busy}>Confirmar anulación</button>
    </form>
  </details>
}

function CancelConsumption({ session, data, busy, onSave }: {
  session: BodeguicaConsumption
  data: BodeguicaBackup
  busy: boolean
  onSave(operation: BodeguicaCorrectionRequest): Promise<void>
}) {
  const attempt = useRef<{ reason: string; id: string } | null>(null)

  function confirm(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const reason = String(new FormData(event.currentTarget).get('reason') ?? '').trim()
    if (busy || !reason) return
    if (attempt.current?.reason !== reason) attempt.current = { reason, id: crypto.randomUUID() }
    void onSave({ action: 'cancelConsumption', input: {
      id: session.id, operationId: attempt.current.id, expectedRevision: session.revision ?? null, reason,
    } })
  }

  return <details className="bodeguica-admin-form">
    <summary>Anular consumo</summary>
    <form className="expense-form" onSubmit={confirm}>
      <p>La anulación tendrá efecto desde el {formatPdfDate(session.date)} y quedará registrada en Auditoría.</p>
      <div>
        <strong>Importes que volverán a quedar pendientes</strong>
        <ul>{session.lines.map((line) => <li key={line.purchaseId}>
          {data.purchases.find((item) => item.id === line.purchaseId)?.concept ?? line.purchaseId} · {formatPdfMoney(line.amountInCents)}
        </li>)}</ul>
      </div>
      <div>
        <strong>Cargos que se revertirán</strong>
        <ul>{session.allocations.map((share) => <li key={share.personId}>
          {data.people.find((person) => person.id === share.personId)?.name ?? share.personId} · {formatPdfMoney(share.amountInCents)}
        </li>)}</ul>
      </div>
      <label>Motivo de la anulación<input name="reason" maxLength={300} disabled={busy} required /></label>
      <button type="submit" className="bodeguica-admin-primary" disabled={busy}>Confirmar anulación del consumo</button>
    </form>
  </details>
}

function contributionLabel(item: BodeguicaContribution, people: readonly Person[]): string {
  const name = people.find((person) => person.id === item.personId)?.name ?? item.personId
  return `${name} · ${formatPdfDate(item.date)} · ${formatPdfMoney(item.amountInCents)}`
}

const auditLabels = {
  contribution: 'Corrección de aportación',
  purchase: 'Corrección de compra',
  purchaseCancellation: 'Anulación de compra',
  consumption: 'Corrección de consumo',
  consumptionCancellation: 'Anulación de consumo',
  restore: 'Restauración',
}

function describeAudit(entry: BodeguicaAudit, people: readonly Person[]): string {
  if (entry.kind === 'restore') return 'Copia del ' + new Date(entry.sourceGeneratedAt).toLocaleString('es-ES')
  if (entry.kind === 'contribution') return contributionLabel(entry.before, people) + ' → ' + contributionLabel(entry.after, people)
  if (entry.kind === 'purchaseCancellation') return entry.before.concept + ' · ' + formatPdfDate(entry.before.date) + ' · Reintegrado ' + formatPdfMoney(entry.before.originalAmountInCents)
  if (entry.kind === 'purchase') {
    const label = (item: BodeguicaPurchase) => `${item.concept} · ${formatPdfDate(item.date)} · ${formatPdfMoney(item.originalAmountInCents)}`
    return `${label(entry.before)} → ${label(entry.after)}`
  }
  const label = (item: BodeguicaConsumption) => `${formatPdfDate(item.date)} · ${item.participantIds.length} participantes · ${formatPdfMoney(item.lines.reduce((sum, line) => sum + line.amountInCents, 0))}`
  if (entry.kind === 'consumptionCancellation') return label(entry.before)
  return `${label(entry.before)} → ${label(entry.after)}`
}

export function BodeguicaAdministrationPage({ group, pin }: { group: Group; pin: string }) {
  const [notebookAvailable, setNotebookAvailable] = useState(false)
  const [notebookUnitsEnabled, setNotebookUnitsEnabled] = useState(false)
  const [data, setData] = useState<AdministrationSnapshot | null>(null)
  const [selection, setSelection] = useState<Selection | null>(null)
  const [prepared, setPrepared] = useState<PreparedRestore | null>(null)
  const [busy, setBusy] = useState(true)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const locked = useRef(true)

  useEffect(() => {
    let cancelled = false
    void client.executeBodeguicaAdministration<AdministrationSnapshot>(pin, group.id, { action: 'export' })
      .then((snapshot) => { if (!cancelled) setData(snapshot) })
      .catch((reason: unknown) => { if (!cancelled) setError(errorText(reason)) })
      .finally(() => { if (!cancelled) { locked.current = false; setBusy(false) } })
    return () => { cancelled = true }
  }, [group.id, pin])

  async function action(run: () => Promise<void>) {
    if (locked.current) return false
    locked.current = true
    setBusy(true)
    setError('')
    setMessage('')
    try { await run(); return true }
    catch (reason) { setError(errorText(reason)); return false }
    finally { locked.current = false; setBusy(false) }
  }

  useEffect(() => {
    let active = true
    void client.executeBodeguicaAdministration<{ enabled: boolean; unitsEnabled?: boolean }>(pin, group.id, { action: 'notebookStatus' })
      .then(({ enabled, unitsEnabled }) => { if (active) { setNotebookAvailable(enabled); setNotebookUnitsEnabled(unitsEnabled === true) } })
      .catch(() => { if (active) { setNotebookAvailable(false); setNotebookUnitsEnabled(false) } })
    return () => { active = false }
  }, [group.id, pin, data?.generatedAt])

  function execute<T>(request: BodeguicaAdministrationRequest) {
    return client.executeBodeguicaAdministration<T>(pin, group.id, request)
  }

  async function reload() {
    try { setData(await execute<AdministrationSnapshot>({ action: 'export' })) }
    catch (reason) { setError(`No se ha podido actualizar la vista: ${errorText(reason)}`) }
  }

  async function correct(request: BodeguicaCorrectionRequest) {
    await action(async () => {
      await execute<BodeguicaAudit>(request)
      setSelection(null)
      setPrepared(null)
      const message = {
        cancelPurchase: 'Compra anulada y registrada en la auditoría.',
        cancelConsumption: 'Consumo anulado y registrado en la auditoría.',
      }
      setMessage(request.action === 'cancelPurchase' || request.action === 'cancelConsumption'
        ? message[request.action] : 'Corrección registrada en la auditoría.')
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

  function savePerson(request: BodeguicaPersonRequest) {
    return action(async () => {
      const updated = await execute<Person>(request)
      setData((current) => current && {
        ...current,
        people: [...current.people.filter(({ id }) => id !== updated.id), updated],
      })
      setPrepared(null)
      setMessage(request.action === 'deactivatePerson' ? 'Baja registrada. Se conservan el saldo y el historial.'
        : request.action === 'reactivatePerson' ? 'Participante reactivado.'
        : request.action === 'editPerson' ? 'Datos actualizados.' : 'Participante añadido a Bodeguica.')
    })
  }

  async function listCandidates() {
    let result: readonly BodeguicaPersonCandidate[] = []
    await action(async () => { result = await execute<BodeguicaPersonCandidate[]>({ action: 'listPersonCandidates' }) })
    return result
  }

  const activePurchases = data?.purchases.filter((purchase) => !purchase.cancelled) ?? []
  const selectedPurchase = selection?.kind === 'purchase' ? activePurchases.find((purchase) => purchase.id === selection.id) : undefined
  const activePeople = data?.people.filter((person) => person.isActive).length ?? 0
  const activeConsumptions = data?.consumptions.filter((session) => !session.cancelled) ?? []
  const selectedConsumption = selection?.kind === 'consumption' ? activeConsumptions.find((session) => session.id === selection.id) : undefined
  const movements = { contribution: data?.contributions, purchase: activePurchases, consumption: activeConsumptions }
  const selectedMovement = selection && movements[selection.kind]?.find((item) => item.id === selection.id)
  const selectedRevision = selectedMovement?.revision

  return <section className="bodeguica-administration" aria-labelledby="bodeguica-admin-title">
    <div className="section-heading bodeguica-page-heading">
      <div><p className="bodeguica-context">Administración</p><h2 id="bodeguica-admin-title">{group.name}</h2></div>
      <button type="button" className="bodeguica-secondary-button" disabled={busy} onClick={() => void action(reload)}>Actualizar datos</button>
    </div>
    {busy && !data && <p role="status">Cargando la administración de Bodeguica…</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    {message && <p className="operation-message" role="status">{message}</p>}
    {data && <>
      <details className="bodeguica-panel bodeguica-admin-panel bodeguica-disclosure">
        <summary><strong>Personas</strong><small>{activePeople} en activo · {data.people.length - activePeople} de baja</small></summary>
        <div className="bodeguica-disclosure-content">
          <BodeguicaPeople key={data.generatedAt} people={data.people} busy={busy} onListCandidates={listCandidates} onSave={savePerson} />
        </div>
      </details>
      {notebookAvailable && <BodeguicaNotebook unitsEnabled={notebookUnitsEnabled} execute={execute} onPurchase={reload} disabled={busy} revision={data.generatedAt} />}
      <BodeguicaManagementReport data={data} />
      <details className="bodeguica-panel bodeguica-admin-panel bodeguica-disclosure">
        <summary><strong>Historial de consumos</strong><small>{activeConsumptions.length}</small></summary>
        <div className="bodeguica-disclosure-content">
          <BodeguicaConsumptionHistory {...data} groupName={data.group.name}
            consumptions={[...activeConsumptions].sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))}
            loadComplete={(input) => execute<CompleteConsumptionPdf>({ action: 'completeConsumptionPdf', input })}
            refresh={() => execute<BodeguicaBackup>({ action: 'export' })} />
        </div>
      </details>
      <section className="bodeguica-panel bodeguica-admin-panel" aria-labelledby="bodeguica-corrections-title">
        <h3 id="bodeguica-corrections-title">Correcciones</h3>
        <div className="bodeguica-admin-fields bodeguica-correction-fields">
          <label>Aportación<select value={selection?.kind === 'contribution' ? selection.id : ''} disabled={busy}
            onChange={(event) => setSelection(event.target.value ? { kind: 'contribution', id: event.target.value } : null)}>
            <option value="">Selecciona una aportación</option>
            {data.contributions.map((item) => <option key={item.id} value={item.id}>{contributionLabel(item, data.people)}</option>)}
          </select></label>
          <label>Compra<select value={selection?.kind === 'purchase' ? selection.id : ''} disabled={busy}
            onChange={(event) => setSelection(event.target.value ? { kind: 'purchase', id: event.target.value } : null)}>
            <option value="">Selecciona una compra</option>
            {activePurchases.map((item) => <option key={item.id} value={item.id}>{formatPdfDate(item.date)} · {item.concept}</option>)}
          </select></label>
          <label>Consumo<select value={selection?.kind === 'consumption' ? selection.id : ''} disabled={busy}
            onChange={(event) => setSelection(event.target.value ? { kind: 'consumption', id: event.target.value } : null)}>
            <option value="">Selecciona un consumo</option>
            {activeConsumptions.map((item) => <option key={item.id} value={item.id}>
              {formatPdfDate(item.date)} · {formatPdfMoney(item.lines.reduce((sum, line) => sum + line.amountInCents, 0))}
            </option>)}
          </select></label>
        </div>
        {selection && selectedMovement && <EditMovement key={selection.kind + selection.id + (selectedRevision ?? '')} selection={selection} data={data} busy={busy} onSave={correct} />}
        {selectedPurchase && data.cancelPurchaseEnabled === true && <CancelPurchase key={selectedPurchase.id + (selectedRevision ?? '')} purchase={selectedPurchase} busy={busy} onSave={correct} />}
        {selectedConsumption && data.cancelConsumptionEnabled === true && <CancelConsumption key={selectedConsumption.id + (selectedRevision ?? '')} session={selectedConsumption} data={data} busy={busy} onSave={correct} />}
      </section>

      <section className="bodeguica-panel bodeguica-admin-panel" aria-labelledby="bodeguica-backup-title">
        <h3 id="bodeguica-backup-title">Copia y restauración de este grupo</h3>
        <div className="bodeguica-admin-actions">
          <button type="button" className="bodeguica-secondary-button" disabled={busy} onClick={() => void action(async () => download(await execute<BodeguicaBackup>({ action: 'export' })))}>Descargar copia</button>
          <label>Archivo de copia<input type="file" accept=".json,application/json" disabled={busy} onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ''
            if (file) void previewFile(file)
          }} /></label>
        </div>
        {prepared && <div className="bodeguica-admin-form">
          <p>La restauración reemplaza los datos de {group.name}. Se guardará una copia previa y se conservará la auditoría.</p>
          <ul><RestoreSummary label="Estado actual" data={prepared.preview.before} /><RestoreSummary label="Estado de la copia" data={prepared.preview.after} /></ul>
          <div className="bodeguica-admin-actions"><button type="button" className="bodeguica-admin-primary" disabled={busy} onClick={() => void restore()}>Confirmar restauración de {group.name}</button>{' '}
          <button type="button" className="bodeguica-secondary-button" disabled={busy} onClick={() => setPrepared(null)}>Cancelar</button></div>
        </div>}
      </section>

      <details className="bodeguica-panel bodeguica-admin-panel bodeguica-disclosure">
        <summary><strong>Auditoría</strong></summary>
        <div className="bodeguica-disclosure-content">
          {data.audit.length === 0 && <p>No hay correcciones, anulaciones ni restauraciones registradas.</p>}
          <ul className="bodeguica-records">
            {[...data.audit].sort((a, b) => b.recordedAt.localeCompare(a.recordedAt)).map((entry) => <li key={entry.id}>
              <strong>{auditLabels[entry.kind]}</strong>
              <p>{entry.reason} · {new Date(entry.recordedAt).toLocaleString('es-ES')}</p>
              <p>{describeAudit(entry, data.people)}</p>
              <details><summary>Detalle de auditoría</summary>
                <p>Usuario: {entry.actorUid}</p>
                {entry.kind !== 'restore' && <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{JSON.stringify({ anterior: entry.before, posterior: entry.after }, null, 2)}</pre>}
              </details>
              {entry.kind === 'restore' && <button type="button" disabled={busy} onClick={() => void action(async () => {
                download(await execute<BodeguicaBackup>({ action: 'checkpoint', operationId: entry.id }))
              })}>Descargar copia previa</button>}
            </li>)}
          </ul>
        </div>
      </details>
    </>}
  </section>
}

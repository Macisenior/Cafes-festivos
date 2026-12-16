import { useEffect, useEffectEvent, useState, type FormEvent } from 'react'
import type { NotebookCapacity } from '../../domain/bodeguica-notebook-documents'
import { isNotebookUnits, notebookAllocatedCents, type NotebookNote, type NotebookPurchaseInput } from '../../domain/bodeguica-notebook'
import { eurosToCents } from '../aportaciones/cash-contribution-request'
import { BodeguicaPurchaseFields } from './BodeguicaPurchaseFields'
import { BodeguicaNotebookDocuments, type ExecuteNotebook } from './BodeguicaNotebookDocuments'
import { BodeguicaNotebookBackup } from './BodeguicaNotebookBackup'
import { NotebookPendingReport } from './NotebookPendingReport'
import './bodeguica-notebook.css'

const currency = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' })
const euros = (amount: number) => currency.format(amount / 100)
const asInput = (amount: number) => (amount / 100).toFixed(2).replace('.', ',')
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' })
const labelDate = (date: string) => date.split('-').reverse().join('/')

type Editor = { kind: 'note'; note: NotebookNote | null } | { kind: 'purchase'; note: NotebookNote; id: string }

export function BodeguicaNotebook({ execute: send, onPurchase, disabled, revision, unitsEnabled }: { unitsEnabled: boolean; execute: ExecuteNotebook; onPurchase(): Promise<void>; disabled: boolean; revision: string }) {
  const [documentsRevision, setDocumentsRevision] = useState(0)
  const [notes, setNotes] = useState<NotebookNote[] | null>(null)
  const [editor, setEditor] = useState<Editor | null>(null)
  const [unitsToBuy, setUnitsToBuy] = useState('')
  const [confirmation, setConfirmation] = useState<NotebookPurchaseInput | null>(null)
  const [showArchived, setShowArchived] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const blocked = busy || disabled

  const [capacity, setCapacity] = useState<NotebookCapacity | null>(null)
  const [capacityError, setCapacityError] = useState(false)

  async function refreshCapacity() {
    try {
      setCapacity(await send<NotebookCapacity>({ action: 'notebookCapacity' }))
      setCapacityError(false)
    } catch { setCapacityError(true) }
  }

  const execute: ExecuteNotebook = async <T,>(request: Parameters<ExecuteNotebook>[0]) => {
    const result = await send<T>(request)
    if (['saveNotebookDocument', 'deleteNotebookDocument', 'restoreDeletedNotebookDocument',
      'cleanupNotebookDocuments'].includes(request.action)) void refreshCapacity()
    return result
  }

  async function refresh() {
    setNotes(await send<NotebookNote[]>({ action: 'listNotes' }))
    await refreshCapacity()
  }

  const refreshOpenNotebook = useEffectEvent(() => {
    if (notes) void refresh().catch(() => setError('No se pudo actualizar el cuaderno.'))
  })
  useEffect(() => { refreshOpenNotebook() }, [revision])

  async function run(task: () => Promise<void>, success?: string, refreshAfter = false, reloadPurchases = false) {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      await task()
      if (success) setMessage(success)
      if (refreshAfter) {
        try {
          await refresh()
          if (reloadPurchases) await onPurchase()
        } catch { setError('El cambio se guardó. Pulsa Actualizar para recargar los datos.') }
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'No se pudo completar la operación.') }
    finally { setBusy(false) }
  }

  function edit(next: Editor) {
    setError('')
    setMessage('')
    setUnitsToBuy('')
    setEditor(next)
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (!editor || blocked) return
    const fields = new FormData(event.currentTarget)
    const date = String(fields.get('date'))
    const concept = String(fields.get('concept')).trim()
    const amount = String(fields.get('amount')).trim()
    try {
      if (editor.kind === 'purchase') {
        if (unitPurchase && proportionalAmount === null) throw new Error('Introduce un número de unidades dentro del pendiente.')
        setConfirmation({
          id: editor.id, noteId: editor.note.id, expectedRevision: editor.note.revision,
          date, concept, originalAmountInCents: proportionalAmount ?? eurosToCents(amount),
          ...(unitPurchase ? { units: requestedUnits } : {}),
        })
      } else {
        const input = {
          id: editor.note?.id ?? crypto.randomUUID(), expectedRevision: editor.note?.revision ?? null,
          date, concept, notes: String(fields.get('notes')), amountInCents: amount ? eurosToCents(amount) : null,
          ...(fields.has('totalUnits') ? { totalUnits: fields.get('totalUnits') ? Number(fields.get('totalUnits')) : null } : {}),
        }
        void run(async () => { await execute({ action: 'saveNote', input }); setEditor(null) }, 'Anotación guardada.', true)
      }
    } catch (reason) { setError(reason instanceof Error ? reason.message : 'Revisa el importe.') }
  }

  function register() {
    if (!confirmation || blocked) return
    void run(async () => {
      try { await execute({ action: 'purchaseFromNote', input: confirmation }) }
      catch (reason) {
        const code = (reason as { code?: string } | null)?.code
        if (code === 'functions/failed-precondition' || code === 'functions/invalid-argument') setConfirmation(null)
        throw reason
      }
      setEditor(null)
      setConfirmation(null)
    }, 'Compra registrada.', true, true)
  }

  const visible = notes?.filter((note) => note.archived === showArchived) ?? []
  const pending = editor?.note?.amountInCents == null ? 0 : editor.note.amountInCents - editor.note.registeredInCents
  const unitPurchase = editor?.kind === 'purchase' && editor.note.totalUnits !== undefined ? editor.note : null
  const requestedUnits = Number(unitsToBuy)
  const pendingUnits = (unitPurchase?.totalUnits ?? 0) - (unitPurchase?.registeredUnits ?? 0)
  const proportionalAmount = unitPurchase?.totalUnits !== undefined && unitPurchase.amountInCents !== null &&
    isNotebookUnits(requestedUnits) && requestedUnits <= pendingUnits
    ? notebookAllocatedCents(unitPurchase.amountInCents, unitPurchase.totalUnits, (unitPurchase.registeredUnits ?? 0) + requestedUnits) - unitPurchase.registeredInCents
    : null
  return <section className="bodeguica-panel bodeguica-admin-panel notebook" aria-labelledby="notebook-title">
    <div className="section-heading">
      <h3 id="notebook-title">Cuaderno de Bodeguica</h3>
      <button type="button" className="bodeguica-secondary-button" disabled={blocked || Boolean(editor)} onClick={() => void run(refresh)}>
        {notes ? 'Actualizar' : 'Abrir cuaderno'}
      </button>
    </div>
    {notes && <>
      {capacityError && <p role="status">No se pudo actualizar la capacidad. Pulsa Actualizar para consultarla.</p>}
      {capacity && <details className="notebook-entry">
        <summary><strong>Capacidad del Cuaderno</strong>
          <span>{Math.floor(Math.max(...capacity.map(({ used, limit }) => used * 100 / limit)))} % del límite más próximo</span>
        </summary>
        <dl>{capacity.map(({ label, used, limit, unit }) => {
          const format = (value: number) => new Intl.NumberFormat('es-ES', { maximumFractionDigits: 2 })
            .format(unit === 'MiB' ? value / (1024 * 1024) : value)
          return <div key={label}>
            <dt>{label}</dt>
            <dd>{format(used)} / {format(limit)} {unit} · {format(Math.max(0, limit - used))} disponibles</dd>
          </div>
        })}</dl>
      </details>}
      {capacity?.some(({ used, limit }) => used >= limit * 0.8) && (
        <p className="notebook-confirmation" role="status">El Cuaderno ha alcanzado el 80 % de al menos un límite.
          Consulta la capacidad disponible antes de añadir más anotaciones o adjuntos.</p>
      )}
      <NotebookPendingReport notes={notes} />
      <BodeguicaNotebookBackup execute={execute} disabled={blocked || Boolean(editor)} onRestore={async () => {
        setDocumentsRevision((value) => value + 1)
        await refresh()
      }} />
      <div className="notebook-actions">
        <button type="button" className="bodeguica-primary-button" disabled={blocked || Boolean(editor)} onClick={() => edit({ kind: 'note', note: null })}>Nueva anotación</button>
        <button type="button" className="bodeguica-secondary-button" disabled={blocked || Boolean(editor)} aria-pressed={showArchived}
          onClick={() => setShowArchived(!showArchived)}>{showArchived ? 'Ver activas' : 'Ver archivadas'}</button>
      </div>
      {visible.length === 0 && !editor && <p>{showArchived ? 'No hay anotaciones archivadas.' : 'Todavía no hay anotaciones activas.'}</p>}
      {editor ? <>
        <h4>{editor.kind === 'purchase' ? 'Preparar compra' : editor.note ? 'Editar anotación' : 'Nueva anotación'}</h4>
        <form key={editor.kind + (editor.note?.id ?? 'new')} className="notebook-form" onSubmit={submit}>
          <fieldset disabled={blocked || confirmation !== null}>
            {editor.kind === 'purchase' ? <div className="bodeguica-admin-fields">
              {unitPurchase ? <>
                <label>Fecha<input name="date" type="date" defaultValue={editor.note.date} required /></label>
                <label>Concepto<input name="concept" defaultValue={editor.note.concept} required /></label>
                <label>Unidades a asignar<input type="number" min={1} max={pendingUnits} step={1} required
                  value={unitsToBuy} onChange={(event) => setUnitsToBuy(event.target.value)} /></label>
                <p>Disponibles {pendingUnits} · Importe calculado {proportionalAmount === null ? '—' : euros(proportionalAmount)}</p>
              </> : <BodeguicaPurchaseFields date={editor.note.date} concept={editor.note.concept} amount={asInput(pending)} />}
            </div> : <>
              <div className="bodeguica-admin-fields">
                <label>Fecha<input name="date" type="date" defaultValue={editor.note?.date ?? today()} required /></label>
                <label>Concepto<input name="concept" maxLength={160} defaultValue={editor.note?.concept ?? ''} required /></label>
                <label>Importe total (€)<input name="amount" inputMode="decimal" placeholder="Opcional"
                  defaultValue={editor.note?.amountInCents == null ? '' : asInput(editor.note.amountInCents)}
                  readOnly={Boolean(editor.note?.totalUnits && editor.note.purchaseIds.length)} /></label>
                {((unitsEnabled && !editor.note?.purchaseIds.length) || editor.note?.totalUnits !== undefined) &&
                  <label>Unidades totales (opcional)<input name="totalUnits" type="number" min={1} step={1}
                    defaultValue={editor.note?.totalUnits ?? ''} readOnly={!unitsEnabled || Boolean(editor.note?.purchaseIds.length)} /></label>}
              </div>
              <label>Notas<textarea name="notes" rows={4} maxLength={4000} defaultValue={editor.note?.notes ?? ''} /></label>
            </>}
            <div className="notebook-actions">
              <button className="bodeguica-primary-button" type="submit">{editor.kind === 'purchase' ? 'Revisar compra' : 'Guardar anotación'}</button>
              <button className="bodeguica-secondary-button" type="button" onClick={() => setEditor(null)}>Cancelar</button>
            </div>
          </fieldset>
        </form>
        {confirmation && <div className="notebook-confirmation">
          {confirmation.units !== undefined && <p>Asignarás {confirmation.units} unidades. Quedarán {pendingUnits - confirmation.units} unidades y {euros(pending - confirmation.originalAmountInCents)} pendientes.</p>}
          <p>Registrarás una compra de <strong>{euros(confirmation.originalAmountInCents)}</strong> el {labelDate(confirmation.date)}. Se descontará de la caja de Bodeguica.</p>
          <div className="notebook-actions">
            <button type="button" className="bodeguica-primary-button" disabled={blocked} onClick={register}>Registrar compra</button>
            <button type="button" className="bodeguica-secondary-button" disabled={blocked || Boolean(error)} onClick={() => setConfirmation(null)}>Volver al formulario</button>
          </div>
        </div>}
      </> : visible.map((note) => <details className="notebook-entry" key={note.id}>
        <summary><strong>{note.concept}</strong><time dateTime={note.date}>{labelDate(note.date)}</time></summary>
        <dl>
          <div><dt>Anotado</dt><dd>{note.amountInCents === null ? 'Sin importe' : euros(note.amountInCents)}</dd></div>
          <div><dt>Registrado</dt><dd>{euros(note.registeredInCents)}</dd></div>
          <div><dt>Por decidir</dt><dd>{note.amountInCents === null ? '—' : euros(note.amountInCents - note.registeredInCents)}</dd></div>
        </dl>
        {note.totalUnits !== undefined && <p>Unidades totales: {note.totalUnits} · Asignadas: {note.registeredUnits ?? 0} · Pendientes: {note.totalUnits - (note.registeredUnits ?? 0)}</p>}
        {note.notes && <p className="notebook-note">{note.notes}</p>}
        <BodeguicaNotebookDocuments noteId={note.id} execute={execute} disabled={blocked} revision={documentsRevision} />
        {note.purchaseIds.length > 0 && <p>{note.purchaseIds.length} {note.purchaseIds.length === 1 ? 'compra vinculada' : 'compras vinculadas'}
          {Boolean(note.cancelledPurchaseCount) && <> · {note.cancelledPurchaseCount} {note.cancelledPurchaseCount === 1 ? 'anulada' : 'anuladas'}</>}
        </p>}
        <div className="notebook-actions">
          {!note.archived && <>
            <button className="bodeguica-secondary-button" type="button" disabled={blocked}
              onClick={() => edit({ kind: 'note', note })}>Editar</button>
            <button className="bodeguica-primary-button" type="button" disabled={blocked || note.amountInCents === null || note.amountInCents <= note.registeredInCents || (note.totalUnits !== undefined && !unitsEnabled)}
              onClick={() => edit({ kind: 'purchase', note, id: crypto.randomUUID() })}>Preparar compra</button>
          </>}
          <button className="bodeguica-secondary-button" type="button" disabled={blocked} onClick={() => void run(
            () => execute({ action: 'archiveNote', input: { id: note.id, expectedRevision: note.revision, archived: !note.archived } }),
            note.archived ? 'Anotación recuperada.' : 'Anotación archivada.', true,
          )}>{note.archived ? 'Recuperar' : 'Archivar'}</button>
        </div>
      </details>)}
    </>}
    {busy && <p role="status">Actualizando el cuaderno…</p>}
    {message && <p className="operation-message" role="status">{message}</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </section>
}

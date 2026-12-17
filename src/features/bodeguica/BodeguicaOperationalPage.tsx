import { useEffect, useRef, useState, type FormEvent } from 'react'
import { remainingPurchaseInCents, type BodeguicaConsumptionLine, type BodeguicaOperation, type BodeguicaOperationalState, type BodeguicaPurchase } from '../../domain/bodeguica'
import { calculateEqualAllocations } from '../../domain/financial-engine'
import type { Group } from '../../domain/entities'
import { FirestoreV4OperationalFunctionsClient, type OperationalCredential } from '../../infrastructure/functions/firestore-v4-operational-functions-client'
import { eurosToCents } from '../aportaciones/cash-contribution-request'
import { BodeguicaPurchaseCard } from './BodeguicaPurchaseCard'
import './bodeguica-information.css'

const client = new FirestoreV4OperationalFunctionsClient()
const currency = new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' })
const formatAmount = (cents: number) => currency.format(cents / 100)
const today = () => new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' })

function errorText(reason: unknown): string {
  return reason instanceof Error ? reason.message : 'Error desconocido.'
}

function isDefinitiveRejection(reason: unknown): boolean {
  const code = (reason as { code?: string } | null)?.code
  return code === 'functions/invalid-argument' || code === 'functions/failed-precondition' ||
    code === 'functions/permission-denied' || code === 'functions/unauthenticated' || code === 'functions/already-exists'
}

function readPending(key: string): BodeguicaOperation | null {
  try {
    const value = window.sessionStorage.getItem(key)
    return value ? JSON.parse(value) as BodeguicaOperation : null
  } catch {
    return null
  }
}

const operations = [
  { id: 'contribute', label: 'Aportación', submitLabel: 'Registrar aportación' },
  { id: 'purchase', label: 'Compra', submitLabel: 'Registrar compra' },
  { id: 'consume', label: 'Consumo', submitLabel: 'Guardar consumo' },
] as const

function previewConsumption(purchases: readonly BodeguicaPurchase[], amounts: Readonly<Record<string, string>>, participantIds: readonly string[]) {
  const lines: BodeguicaConsumptionLine[] = []
  let total = 0

  try {
    for (const purchase of purchases) {
      const value = amounts[purchase.id]?.trim()
      if (!value) continue
      const amountInCents = eurosToCents(value)
      if (amountInCents > remainingPurchaseInCents(purchase)) {
        return { error: `El importe de «${purchase.concept}» supera lo que queda por consumir.` }
      }
      total += amountInCents
      if (!Number.isSafeInteger(total)) return { error: 'El total del consumo supera el importe admitido.' }
      lines.push({ purchaseId: purchase.id, amountInCents })
    }
  } catch (reason) {
    return { error: errorText(reason) }
  }

  const allocations = total > 0 && participantIds.length > 0 ? calculateEqualAllocations(total, participantIds) : []
  return { lines, total, allocations }
}
export function BodeguicaOperationalPage({ group, pin }: { group: Group; pin: OperationalCredential }) {
  const storageKey = `bodeguica:pendiente:${group.id}`
  const [pending, setPending] = useState(() => readPending(storageKey))
  const [view, setView] = useState<BodeguicaOperationalState | null>(null)
  const [mode, setMode] = useState<BodeguicaOperation['action']>('contribute')
  const [amounts, setAmounts] = useState<Readonly<Record<string, string>>>({})
  const [selectedParticipants, setSelectedParticipants] = useState<readonly string[]>([])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<string | null>(null)
  const form = useRef<HTMLFormElement>(null)
  const inFlight = useRef(false)

  useEffect(() => {
    let cancelled = false
    void client.readBodeguica(pin, group.id).then(
      (snapshot) => { if (!cancelled) setView(snapshot) },
      (reason: unknown) => { if (!cancelled) setError(`No se ha podido cargar Bodeguica: ${errorText(reason)}`) },
    )
    return () => { cancelled = true }
  }, [group.id, pin])

  function remember(operation: BodeguicaOperation | null) {
    setPending(operation)
    try {
      if (operation === null) window.sessionStorage.removeItem(storageKey)
      else window.sessionStorage.setItem(storageKey, JSON.stringify(operation))
    } catch {
      // La operación sigue disponible para reintentar en esta pantalla.
    }
  }

  async function reload() {
    try {
      setView(await client.readBodeguica(pin, group.id))
      setError(null)
    } catch (reason) {
      setView(null)
      setError(`No se ha podido actualizar la vista: ${errorText(reason)}`)
    }
  }

  async function run(operation: BodeguicaOperation) {
    if (inFlight.current) return
    inFlight.current = true
    setBusy(true)
    setError(null)
    setMessage(null)
    remember(operation)
    try {
      try {
        await client.executeBodeguica(pin, group.id, operation)
      } catch (reason) {
        if (isDefinitiveRejection(reason)) remember(null)
        setError(isDefinitiveRejection(reason)
          ? errorText(reason)
          : `No se pudo confirmar la operación: ${errorText(reason)}. Reintenta la misma operación para evitar duplicarla.`)
        return
      }
      remember(null)
      form.current?.reset()
      if (operation.action === 'consume') { setAmounts({}); setSelectedParticipants([]) }
      setMessage(({ contribute: 'Aportación registrada.', purchase: 'Compra registrada.', consume: 'Consumo registrado.' })[operation.action])
      await reload()
    } finally {
      inFlight.current = false
      setBusy(false)
    }
  }

  const pendingPurchases = view?.purchases.filter((purchase) => remainingPurchaseInCents(purchase) > 0) ?? []
  const participants = (view?.people ?? []).filter((person) => selectedParticipants.includes(person.id))
  const participantIds = participants.map((person) => person.id).sort()
  const consumption = mode === 'consume' ? previewConsumption(pendingPurchases, amounts, participantIds) : null

  function selectOperation(action: BodeguicaOperation['action']) {
    setMode(action)
    setError(null)
    setMessage(null)
  }

  function toggleParticipant(personId: string) {
    setSelectedParticipants((current) => current.includes(personId)
      ? current.filter((id) => id !== personId)
      : [...current, personId])
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (pending || inFlight.current || !view) return
    setMessage(null)
    try {
      const fields = new FormData(event.currentTarget)
      const input = { id: crypto.randomUUID(), date: String(fields.get('date')) }
      if (mode === 'contribute') {
        void run({ action: mode, input: { ...input, personId: String(fields.get('person')), amountInCents: eurosToCents(String(fields.get('amount'))) } })
      } else if (mode === 'purchase') {
        void run({ action: mode, input: { ...input, concept: String(fields.get('concept')), originalAmountInCents: eurosToCents(String(fields.get('amount'))) } })
      } else if (consumption?.allocations?.length && consumption.lines) {
        void run({ action: mode, input: { ...input, lines: consumption.lines, participantIds } })
      }
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  const formDisabled = busy || pending !== null || !view
  const canSaveConsumption = !!consumption?.allocations?.length
  const selectedOperation = operations.find(({ id }) => id === mode)
  const firstShare = consumption?.allocations?.[0]
  const lastShare = consumption?.allocations?.at(-1)
  const uneven = firstShare?.amountInCents !== lastShare?.amountInCents

  return (
    <section className="bodeguica-operation-page" aria-labelledby="bodeguica-operational-title">
      <div className="bodeguica-page-heading">
        <div><p className="bodeguica-context">Operativa</p><h2 id="bodeguica-operational-title">{group.name}</h2></div>
        {view && <div className="bodeguica-operational-cash"><span>Caja disponible</span><strong>{formatAmount(view.cashInCents)}</strong></div>}
      </div>
      <div className="bodeguica-operation-tabs" role="group" aria-label="Tipo de movimiento">
        {operations.map((operation) => <button key={operation.id} type="button" aria-pressed={mode === operation.id}
          disabled={busy || pending !== null} onClick={() => selectOperation(operation.id)}>{operation.label}</button>)}
      </div>

      {message && <p className="operation-message" role="status">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
      {pending && !busy && <button className="bodeguica-secondary-button" type="button" onClick={() => void run(pending)}>Reintentar operación pendiente</button>}
      {!view && !pending && <button className="bodeguica-secondary-button" type="button" disabled={busy} onClick={() => void reload()}>Actualizar vista</button>}

      <form ref={form} className="bodeguica-operation-form" onSubmit={submit}>
        <fieldset disabled={formDisabled} className="bodeguica-operation-fields">
          <legend className="bodeguica-visually-hidden">{selectedOperation?.label}</legend>
          <div className="bodeguica-primary-fields">
            <label>Fecha<input name="date" type="date" defaultValue={today()} required /></label>
            {mode === 'contribute' && <label>Quién aporta<select name="person" defaultValue="" required>
              <option value="">Selecciona una persona</option>
              {view?.people.map((person) => <option key={person.id} value={person.id}>{person.name}</option>)}
            </select></label>}
            {mode === 'purchase' && <label>Concepto<input name="concept" required /></label>}
            {mode !== 'consume' && <label>Importe (€)<input key={mode} name="amount" inputMode="decimal" placeholder="0,00" required /></label>}
          </div>
          {mode === 'consume' && <>
            <fieldset className="bodeguica-operation-block">
              <legend>Compras pendientes</legend>
              {pendingPurchases.length === 0 && <p>No hay compras pendientes de consumir.</p>}
              <div className="bodeguica-purchase-grid">
                {pendingPurchases.map((purchase) => {
                  const amount = amounts[purchase.id] ?? ''
                  return <details key={purchase.id} className="bodeguica-purchase-disclosure">
                    <summary>
                      <strong>{purchase.concept}</strong>
                      <span className="bodeguica-purchase-summary-amounts">
                        <span>Restante {formatAmount(remainingPurchaseInCents(purchase))}</span>
                        {amount.trim() && <strong>Introducido {amount.trim()} €</strong>}
                      </span>
                    </summary>
                    <BodeguicaPurchaseCard purchase={purchase}>
                      <label className="bodeguica-purchase-input">
                        Importe consumido hoy (€)
                        <input aria-label={`Importe consumido hoy de ${purchase.concept} (€)`}
                          name={`purchase-${purchase.id}`} inputMode="decimal" placeholder="0,00" value={amount}
                          onChange={(event) => {
                            const nextAmount = event.target.value
                            setAmounts((current) => ({ ...current, [purchase.id]: nextAmount }))
                          }} />
                      </label>
                    </BodeguicaPurchaseCard>
                  </details>
                })}
              </div>
            </fieldset>

            <fieldset className="bodeguica-operation-block">
              <legend>Participantes</legend>
              <div className="bodeguica-participants">
                {view?.people.map((person) => <button key={person.id} type="button" aria-pressed={selectedParticipants.includes(person.id)}
                  onClick={() => toggleParticipant(person.id)}>
                  <span className="bodeguica-selection-mark" aria-hidden="true">{selectedParticipants.includes(person.id) ? '✓' : ''}</span>
                  {person.name}
                </button>)}
              </div>
            </fieldset>

            <div className="bodeguica-consumption-preview" aria-live="polite">
              <div className="bodeguica-preview-totals">
                <div><span>Total consumido</span><strong>{consumption?.total === undefined ? '—' : formatAmount(consumption.total)}</strong></div>
                <div><span>Por participante</span><strong>{firstShare && lastShare
                  ? uneven ? `${formatAmount(lastShare.amountInCents)}–${formatAmount(firstShare.amountInCents)}` : formatAmount(firstShare.amountInCents)
                  : '—'}</strong></div>
              </div>
              {consumption?.error && <p className="form-error">{consumption.error}</p>}
              {canSaveConsumption && <p>{participants.length} {participants.length === 1 ? 'participante' : 'participantes'} · Reparto a partes iguales</p>}
              {uneven && <ul className="bodeguica-preview-shares">
                {consumption?.allocations?.map((share) => <li key={share.personId}>
                  <span>{participants.find(({ id }) => id === share.personId)?.name}</span><strong>{formatAmount(share.amountInCents)}</strong>
                </li>)}
              </ul>}
              {!canSaveConsumption && !consumption?.error && <p>Indica lo consumido y selecciona a los asistentes.</p>}
            </div>
          </>}
          <button className="bodeguica-primary-button" type="submit" disabled={mode === 'consume' && !canSaveConsumption}>
            {busy ? 'Guardando…' : selectedOperation?.submitLabel}
          </button>
        </fieldset>
      </form>
    </section>
  )
}

import { useEffect, useState, type FormEvent } from 'react'
import type { Expense, Group, Person } from '../../domain/entities'
import type { ExpenseDistributionMode, PersonId } from '../../domain/reparto'
import { FirestoreV4AdministrationFunctionsClient } from '../../infrastructure/functions/firestore-v4-administration-functions-client'
import { expenseEditSites } from './admin-expense-list'
import { createExpenseMutation, type ExpenseMutationState } from './expense-mutation'
import { eurosToCents } from '../aportaciones/cash-contribution-request'
import {
  individualAmountsInCents,
  summarizeIndividualAmounts,
  type IndividualAmountSummary,
} from '../gastos/expense-form-inputs'

interface EditExpenseFormProps {
  group: Group
  people: readonly Person[]
  expense: Expense
  administrationPin: string
  onGroupChanged(): Promise<void>
  onPendingChange(pending: boolean): void
  onSaved(expense: Expense): void
  onClose(): void
}

function centsToInput(amountInCents: number): string {
  const absoluteAmount = Math.abs(amountInCents)
  return `${amountInCents < 0 ? '-' : ''}${Math.floor(absoluteAmount / 100)},${String(absoluteAmount % 100).padStart(2, '0')}`
}

function formatCurrency(amountInCents: number): string {
  return new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(amountInCents / 100)
}

function distributionValues(expense: Expense): {
  mode: ExpenseDistributionMode
  consumptions: Readonly<Record<PersonId, string>>
  individualAmounts: Readonly<Record<PersonId, string>>
} {
  switch (expense.distribution.mode) {
    case 'igual':
      return { mode: 'igual', consumptions: {}, individualAmounts: {} }
    case 'consumiciones':
      {
        const consumptionsByPersonId = expense.distribution.consumptionsByPersonId
      return {
        mode: 'consumiciones',
        consumptions: Object.fromEntries(
          expense.participantIds.map((personId) => [personId, String(consumptionsByPersonId[personId] ?? '')]),
        ),
        individualAmounts: {},
      }
      }
    case 'importe':
      {
        const amountsByPersonId = expense.distribution.amountsByPersonId
      return {
        mode: 'importe',
        consumptions: {},
        individualAmounts: Object.fromEntries(
          expense.participantIds.map((personId) => [personId, centsToInput(amountsByPersonId[personId] ?? 0)]),
        ),
      }
      }
  }
}

/** Editor administrativo: solo prepara datos; el dominio vuelve a calcular el reparto final. */
export function EditExpenseForm({
  group,
  people,
  expense,
  administrationPin,
  onGroupChanged,
  onPendingChange,
  onSaved,
  onClose,
}: EditExpenseFormProps) {
  const [date, setDate] = useState(expense.date)
  const [siteName, setSiteName] = useState(expense.siteName)
  const [concept, setConcept] = useState(expense.concept)
  const [totalInEuros, setTotalInEuros] = useState(centsToInput(expense.totalInCents))
  const [participantIds, setParticipantIds] = useState<readonly PersonId[]>(expense.participantIds)
  const initialDistribution = distributionValues(expense)
  const [mode, setMode] = useState<ExpenseDistributionMode>(initialDistribution.mode)
  const [consumptions, setConsumptions] = useState<Readonly<Record<PersonId, string>>>(initialDistribution.consumptions)
  const [individualAmounts, setIndividualAmounts] = useState<Readonly<Record<PersonId, string>>>(initialDistribution.individualAmounts)
  const [mutation, setMutation] = useState<ExpenseMutationState<Expense>>({ phase: 'idle' })
  const [operation] = useState(() => createExpenseMutation(setMutation))
  const isSaving = mutation.phase === 'writing'
  const editingLocked = isSaving || mutation.phase === 'refreshing' || mutation.phase === 'refresh-error' || mutation.phase === 'complete'
  const siteOptions = expenseEditSites(group.siteOptions, expense.siteName)

  useEffect(() => {
    const values = distributionValues(expense)
    setDate(expense.date)
    setSiteName(expense.siteName)
    setConcept(expense.concept)
    setTotalInEuros(centsToInput(expense.totalInCents))
    setParticipantIds(expense.participantIds)
    setMode(values.mode)
    setConsumptions(values.consumptions)
    setIndividualAmounts(values.individualAmounts)
  }, [expense])

  const selectablePeople = people.filter(
    (person) => person.groupId === group.id && (person.isActive || expense.participantIds.includes(person.id)),
  )

  function personName(personId: PersonId): string {
    return selectablePeople.find((person) => person.id === personId)?.name ?? personId
  }

  function toggleParticipant(personId: PersonId, isSelected: boolean) {
    setParticipantIds((current) => isSelected ? [...current, personId] : current.filter((id) => id !== personId))
    if (isSelected) {
      setConsumptions((current) => ({ ...current, [personId]: current[personId] ?? '1' }))
      setIndividualAmounts((current) => ({ ...current, [personId]: current[personId] ?? '' }))
    }
  }

  function createDistribution() {
    switch (mode) {
      case 'igual':
        return { mode: 'igual' as const }
      case 'consumiciones':
        return {
          mode: 'consumiciones' as const,
          consumptionsByPersonId: Object.fromEntries(
            participantIds.map((personId) => [personId, Number(consumptions[personId] ?? '')]),
          ),
        }
      case 'importe':
        return {
          mode: 'importe' as const,
          amountsByPersonId: individualAmountsInCents(participantIds, individualAmounts),
        }
    }
  }

  let individualSummary: IndividualAmountSummary | null = null
  if (mode === 'importe' && participantIds.length > 0) {
    try {
      individualSummary = summarizeIndividualAmounts(totalInEuros, participantIds, individualAmounts)
    } catch {
      individualSummary = null
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (editingLocked) return

    onPendingChange(true)
    const result = await operation.run(
      () => new FirestoreV4AdministrationFunctionsClient().execute<Expense>(
        administrationPin,
        'editExpense',
        group.id,
        {
          expenseId: expense.id,
          input: {
            date,
            siteName,
            concept,
            totalInCents: eurosToCents(totalInEuros),
            participantIds,
            distribution: createDistribution(),
          },
        },
      ),
      onGroupChanged,
    )
    if (result?.phase === 'write-error' || result?.phase === 'complete') onPendingChange(false)
    if (result?.phase === 'complete') onSaved(result.value)
  }

  async function retryRefresh() {
    const result = await operation.retryRefresh(onGroupChanged)
    if (result?.phase === 'complete') {
      onPendingChange(false)
      onSaved(result.value)
    }
  }

  return (
    <section className="expense-section" aria-labelledby="edit-expense-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Gastos</p>
          <h2 id="edit-expense-title">Editar gasto</h2>
        </div>
        <button type="button" disabled={editingLocked} onClick={onClose}>Cerrar edición</button>
      </div>
      <form className="expense-form" onSubmit={handleSubmit}>
        <label>Fecha<input type="date" value={date} disabled={editingLocked} onChange={(event) => setDate(event.target.value)} required /></label>
        <label>Sitio<select value={siteName} disabled={editingLocked} onChange={(event) => setSiteName(event.target.value)} required><option value="">Selecciona un sitio</option>{siteOptions.map((site) => <option key={site} value={site}>{site}</option>)}</select></label>
        <label>Concepto<input value={concept} disabled={editingLocked} onChange={(event) => setConcept(event.target.value)} required /></label>
        <label>Importe total (€)<input value={totalInEuros} disabled={editingLocked} onChange={(event) => setTotalInEuros(event.target.value)} inputMode="decimal" placeholder="0,00" required /></label>
        <fieldset disabled={editingLocked}>
          <legend>Participantes</legend>
          {selectablePeople.map((person) => <label key={person.id}><input type="checkbox" checked={participantIds.includes(person.id)} onChange={(event) => toggleParticipant(person.id, event.target.checked)} />{person.name}{!person.isActive ? ' (inactiva histórica)' : ''}</label>)}
        </fieldset>
        <label>Reparto<select value={mode} disabled={editingLocked} onChange={(event) => setMode(event.target.value as ExpenseDistributionMode)}><option value="igual">Igual</option><option value="consumiciones">Consumiciones</option><option value="importe">Importe por persona</option></select></label>
        {mode === 'consumiciones' && <div className="distribution-fields">{participantIds.map((personId) => <label key={personId}>Consumiciones de {personName(personId)}<input type="number" min="1" step="1" disabled={editingLocked} required value={consumptions[personId] ?? ''} onChange={(event) => setConsumptions((current) => ({ ...current, [personId]: event.target.value }))} /></label>)}</div>}
        {mode === 'importe' && <div className="distribution-fields">{participantIds.map((personId) => <label key={personId}>Importe de {personName(personId)} (€)<input inputMode="decimal" disabled={editingLocked} required value={individualAmounts[personId] ?? ''} onChange={(event) => setIndividualAmounts((current) => ({ ...current, [personId]: event.target.value }))} /></label>)}</div>}
        {mode === 'importe' && individualSummary && <p className={`individual-amount-summary ${individualSummary.matchesTotal ? 'matches' : 'mismatch'}`}>Suma individual: {formatCurrency(individualSummary.assignedInCents)} · Total: {formatCurrency(individualSummary.totalInCents)}{individualSummary.matchesTotal ? ' ✓' : ' — debe coincidir exactamente'}</p>}
        <button type="submit" disabled={editingLocked || (mode === 'importe' && individualSummary !== null && !individualSummary.matchesTotal)}>{isSaving ? 'Guardando…' : 'Guardar cambios'}</button>
      </form>
      {mutation.phase === 'write-error' && <p className="form-error" role="alert">No se ha podido actualizar el gasto: {mutation.error}</p>}
      {mutation.phase === 'refreshing' && <p className="operation-message" role="status">Gasto guardado. Actualizando la vista…</p>}
      {mutation.phase === 'refresh-error' && (
        <div>
          <p className="form-error" role="alert">El gasto se ha guardado, pero no se ha podido actualizar la vista: {mutation.error}</p>
          <button type="button" onClick={() => void retryRefresh()}>Reintentar recarga</button>
        </div>
      )}
    </section>
  )
}

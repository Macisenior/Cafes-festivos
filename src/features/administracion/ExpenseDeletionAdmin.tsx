import { Fragment, useRef, useState } from 'react'
import type { Expense, Group, Person } from '../../domain/entities'
import {
  compactExpenseParticipants,
  expenseAllocationDetails,
  expenseDistributionLabel,
  visibleAdminExpenses,
  withExpenseDeletionNotice,
  type AdminExpensePeriod,
} from './admin-expense-list'
import { FirestoreV4AdministrationFunctionsClient } from '../../infrastructure/functions/firestore-v4-administration-functions-client'
import { EditExpenseForm } from './EditExpenseForm'
import { createExpenseMutation, type ExpenseMutationState } from './expense-mutation'
import { ExpenseShareCard } from './ExpenseShareCard'
import { createExpenseShareCardData } from './expense-share-card'
import { createExpenseShareFilename, createExpenseShareImageFile, shareExpenseImage } from './expense-share-image'

interface ExpenseDeletionAdminProps {
  group: Group
  people: readonly Person[]
  expenses: readonly Expense[]
  onGroupChanged(): Promise<void>
  administrationPin: string
}

function formatCurrency(amountInCents: number): string {
  return new Intl.NumberFormat('es-ES', { style: 'currency', currency: 'EUR' }).format(amountInCents / 100)
}

function formatDate(date: string): string {
  return new Intl.DateTimeFormat('es-ES', { timeZone: 'UTC' }).format(new Date(`${date}T00:00:00Z`))
}

/** Administración V4: consulta, edición y eliminación aisladas al grupo activo. */
export function ExpenseDeletionAdmin({ group, people, expenses, administrationPin, onGroupChanged }: ExpenseDeletionAdminProps) {
  const groupId = group.id
  const [deletion, setDeletion] = useState<{ expense: Expense; index: number } | null>(null)
  const [editingExpense, setEditingExpense] = useState<Expense | null>(null)
  const [viewingExpense, setViewingExpense] = useState<Expense | null>(null)
  const [period, setPeriod] = useState<AdminExpensePeriod>('current-month')
  const [mutation, setMutation] = useState<ExpenseMutationState<unknown>>({ phase: 'idle' })
  const [operation] = useState(() => createExpenseMutation(setMutation))
  const [editingLocked, setEditingLocked] = useState(false)
  const [isSharing, setIsSharing] = useState(false)
  const shareCardRef = useRef<HTMLDivElement>(null)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const listedExpenses = visibleAdminExpenses(expenses, groupId, period)
  const deletionRecorded = mutation.phase === 'refreshing' || mutation.phase === 'refresh-error' || mutation.phase === 'complete'
  const rows = withExpenseDeletionNotice(listedExpenses, deletionRecorded ? deletion : null)
  const actionsLocked = editingLocked || mutation.phase === 'writing' || mutation.phase === 'refreshing' || mutation.phase === 'refresh-error'
  const viewingExpenseShareData = viewingExpense === null ? null : createExpenseShareCardData(group.name, viewingExpense, people)

  async function shareViewingExpense() {
    if (viewingExpense === null || viewingExpense.groupId !== groupId || shareCardRef.current === null || isSharing) return

    setMessage(null)
    setError(null)
    setIsSharing(true)
    try {
      const image = await createExpenseShareImageFile(shareCardRef.current, createExpenseShareFilename(group.name, viewingExpense))
      const result = await shareExpenseImage(image, `Detalle de gasto · ${viewingExpense.siteName}`)
      if (result === 'downloaded') setMessage('Tu navegador no puede compartir imágenes directamente. Se ha descargado el PNG.')
    } catch (reason) {
      if (!(reason instanceof DOMException && reason.name === 'AbortError')) {
        setError(reason instanceof Error ? `No se ha podido preparar la imagen: ${reason.message}` : 'No se ha podido preparar la imagen del gasto.')
      }
    } finally {
      setIsSharing(false)
    }
  }

  function selectExpenseForDeletion(expense: Expense, index: number) {
    operation.reset()
    setDeletion({ expense, index })
    setEditingExpense(null)
    setViewingExpense(null)
    setMessage(null)
    setError(null)
  }

  async function deleteSelectedExpense() {
    if (deletion === null || deletion.expense.groupId !== groupId) return

    await operation.run(
      () => new FirestoreV4AdministrationFunctionsClient().execute(administrationPin, 'deleteExpense', groupId, { expenseId: deletion.expense.id }),
      onGroupChanged,
    )
  }

  function closeDeletion() {
    operation.reset()
    setDeletion(null)
  }

  return (
    <section className="expense-deletion-admin" aria-labelledby="expense-deletion-admin-title">
      <div className="section-heading">
        <div>
          <p className="eyebrow">Gastos</p>
          <h2 id="expense-deletion-admin-title">Gestionar gastos</h2>
        </div>
      </div>
      <div className="admin-expense-period">
        <p className="expense-deletion-note">{period === 'current-month' ? 'Mostrando únicamente los gastos del mes actual.' : 'Mostrando todos los gastos del grupo activo.'}</p>
        <button type="button" disabled={actionsLocked} onClick={() => { closeDeletion(); setPeriod((current) => current === 'current-month' ? 'all' : 'current-month') }}>{period === 'current-month' ? 'Ver todos los gastos' : 'Ver mes actual'}</button>
      </div>

      {rows.length === 0 ? <p className="history-empty-state">{period === 'current-month' ? 'No hay gastos en el mes actual.' : 'Este grupo no tiene gastos.'}</p> : <ul className="admin-expense-list">
        {rows.map((expense, index) => {
          const selectedForDeletion = deletion?.expense.id === expense.id
          const participants = compactExpenseParticipants(expense, people)
          return <Fragment key={expense.id}>
            {!(selectedForDeletion && deletionRecorded) && <li className="admin-expense-card">
              <div className="admin-expense-card-main">
                <div className="admin-expense-card-title"><strong>{expense.siteName}</strong><span>{expense.concept}</span></div>
                <div className="admin-expense-card-meta"><span>{formatDate(expense.date)}</span><span>{expense.participantIds.length} participantes</span><span>{expenseDistributionLabel(expense.distribution.mode)}</span></div>
                <p className="admin-expense-card-participants">{participants.visibleNames.join(', ')}{participants.extraCount > 0 && <span> +{participants.extraCount} más</span>}</p>
              </div>
              <div className="admin-expense-card-actions">
                <strong>{formatCurrency(expense.totalInCents)}</strong>
                <div>
                  <button type="button" className="admin-expense-detail-button" disabled={actionsLocked} onClick={() => { closeDeletion(); setViewingExpense(expense); setEditingExpense(null) }}>Ver detalle</button>
                  <button type="button" disabled={actionsLocked} onClick={() => { closeDeletion(); setEditingExpense(expense); setViewingExpense(null) }}>Editar</button>
                  <button type="button" disabled={actionsLocked} onClick={() => selectExpenseForDeletion(expense, index)}>Eliminar</button>
                </div>
              </div>
            </li>}
            {selectedForDeletion && <li className="expense-delete-confirmation">
              {deletionRecorded ? (
                <>
                  <p role="status">Gasto eliminado: {expense.concept} ({formatCurrency(expense.totalInCents)}).</p>
                  {mutation.phase === 'refreshing' && <p role="status">Actualizando la vista…</p>}
                  {mutation.phase === 'refresh-error' && (
                    <>
                      <p className="form-error" role="alert">No se ha podido actualizar la vista tras eliminar el gasto: {mutation.error}</p>
                      <button type="button" onClick={() => void operation.retryRefresh(onGroupChanged)}>Reintentar recarga</button>
                    </>
                  )}
                  {mutation.phase === 'complete' && <button type="button" onClick={closeDeletion}>Cerrar aviso</button>}
                </>
              ) : (
                <>
                  <p>Vas a eliminar este gasto:</p>
                  <strong>{formatDate(expense.date)} · {expense.siteName} · {expense.concept} · {formatCurrency(expense.totalInCents)}</strong>
                  {mutation.phase === 'write-error' && <p className="form-error" role="alert">No se ha podido eliminar el gasto: {mutation.error}</p>}
                  <div>
                    <button type="button" autoFocus disabled={mutation.phase === 'writing'} onClick={closeDeletion}>Cancelar</button>
                    <button type="button" disabled={mutation.phase === 'writing'} onClick={() => void deleteSelectedExpense()}>{mutation.phase === 'writing' ? 'Eliminando…' : 'Confirmar eliminación'}</button>
                  </div>
                </>
              )}
            </li>}
            {editingExpense?.id === expense.id && <li className="admin-expense-inline-editor">
              <EditExpenseForm
                group={group}
                people={people}
                expense={editingExpense}
                administrationPin={administrationPin}
                onGroupChanged={onGroupChanged}
                onPendingChange={setEditingLocked}
                onClose={() => setEditingExpense(null)}
                onSaved={(updatedExpense) => {
                  setEditingExpense(null)
                  setMessage(`Gasto actualizado: ${updatedExpense.concept} (${formatCurrency(updatedExpense.totalInCents)}).`)
                }}
              />
            </li>}
          </Fragment>
        })}
      </ul>}

      {viewingExpense && (
        <aside className="expense-detail-modal" role="dialog" aria-modal="true" aria-labelledby="expense-detail-title">
          <div className="expense-detail-panel">
            <header><div><p className="eyebrow">Detalle de gasto</p><h3 id="expense-detail-title">{viewingExpense.siteName}</h3></div><button type="button" onClick={() => setViewingExpense(null)}>Cerrar</button></header>
            <dl className="expense-detail-summary">
              <div><dt>Fecha</dt><dd>{formatDate(viewingExpense.date)}</dd></div>
              <div><dt>Concepto</dt><dd>{viewingExpense.concept}</dd></div>
              <div><dt>Importe total</dt><dd>{formatCurrency(viewingExpense.totalInCents)}</dd></div>
              <div><dt>Reparto</dt><dd>{expenseDistributionLabel(viewingExpense.distribution.mode)}</dd></div>
            </dl>
            <div className="expense-detail-allocations"><strong>Participantes y asignación final</strong><ul>{expenseAllocationDetails(viewingExpense, people).map((allocation) => <li key={allocation.personId}><span>{allocation.personName}</span><strong>{formatCurrency(allocation.amountInCents)}</strong></li>)}</ul></div>
            <footer className="expense-detail-actions"><button type="button" disabled={isSharing} onClick={() => void shareViewingExpense()}>{isSharing ? 'Preparando imagen…' : 'WhatsApp'}</button></footer>
            {viewingExpenseShareData && <div className="expense-share-card-host" aria-hidden="true"><ExpenseShareCard ref={shareCardRef} detail={viewingExpenseShareData} /></div>}
          </div>
        </aside>
      )}

      {message && <p className="operation-message">{message}</p>}
      {error && <p className="form-error" role="alert">{error}</p>}
    </section>
  )
}

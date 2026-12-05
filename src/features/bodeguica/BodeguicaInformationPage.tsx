import { useEffect, useMemo, useState } from 'react'
import type { BodeguicaInformationState } from '../../domain/bodeguica'
import { remainingPurchaseInCents } from '../../domain/bodeguica'
import { createBodeguicaStatement, createBodeguicaSummary, inBodeguicaDateRange, isBodeguicaDateRangeValid } from '../../domain/bodeguica-report'
import type { DateRange } from '../../domain/dates'
import type { Group } from '../../domain/entities'
import { FirestoreV4OperationalFunctionsClient } from '../../infrastructure/functions/firestore-v4-operational-functions-client'
import { formatPdfDate, formatPdfMoney } from '../administracion/historical-pdf'
import { BodeguicaPurchaseCard } from './BodeguicaPurchaseCard'
import './bodeguica-information.css'

const client = new FirestoreV4OperationalFunctionsClient()
const emptyRange: DateRange = { from: '', to: '' }

function moneyTone(amount: number): string {
  return amount < 0 ? 'negative' : amount > 0 ? 'positive' : ''
}

function BodeguicaReports({ data }: { data: BodeguicaInformationState }) {
  const [range, setRange] = useState(emptyRange)
  const [personId, setPersonId] = useState('')
  const summary = useMemo(() => createBodeguicaSummary(data), [data])
  const people = useMemo(() => [...summary.balances].sort((a, b) => a.name.localeCompare(b.name, 'es')), [summary])
  const purchaseNames = useMemo(() => new Map(data.purchases.map((item) => [item.id, item.concept])), [data.purchases])
  const personNames = useMemo(() => new Map(data.people.map((item) => [item.id, item.name])), [data.people])
  const selectedPerson = people.find((person) => person.id === personId) ?? people[0]
  const validRange = isBodeguicaDateRangeValid(range)
  const statement = selectedPerson && validRange ? createBodeguicaStatement(data, selectedPerson.id, range) : null
  const purchases = validRange ? data.purchases.filter((item) => inBodeguicaDateRange(item.date, range))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)) : []
  const consumptions = validRange ? data.consumptions.filter((item) => inBodeguicaDateRange(item.date, range))
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id)) : []
  const pendingPurchases = [...data.purchases].filter((item) => remainingPurchaseInCents(item) > 0)
    .sort((a, b) => b.date.localeCompare(a.date) || b.id.localeCompare(a.id))
  const totals = [
    { label: 'Total aportado', amount: summary.totalContributedInCents },
    { label: 'Total comprado', amount: summary.totalPurchasedInCents },
    { label: 'Total consumido', amount: summary.totalConsumedInCents },
    { label: 'Valor pendiente de consumir', amount: summary.pendingInCents },
  ]

  return <>
    <section className="bodeguica-treasury" aria-labelledby="bodeguica-summary-title">
      <div className="bodeguica-cash">
        <h3 id="bodeguica-summary-title">Dinero disponible en caja</h3>
        <strong>{formatPdfMoney(summary.cashInCents)}</strong>
      </div>
      <dl className="bodeguica-metrics">
        {totals.map(({ label, amount }) => <div key={label}><dt>{label}</dt><dd>{formatPdfMoney(amount)}</dd></div>)}
      </dl>
    </section>
    {!summary.reconciled && <p className="form-error" role="alert">La caja, los saldos y el pendiente necesitan revisión.</p>}

    <section className="expense-section bodeguica-panel" aria-labelledby="bodeguica-accounts-title">
      <div className="bodeguica-panel-heading"><h3 id="bodeguica-accounts-title">Saldos individuales</h3></div>
      {people.length === 0 ? <p>No hay personas en el grupo.</p> : <ul className="bodeguica-account-grid">
        {people.map((person) => {
          const tone = person.balanceInCents < 0 ? 'negative' : person.balanceInCents > 0 ? 'positive' : 'neutral'
          return <li className={`account-card account-card--${tone} bodeguica-account`} key={person.id}>
            <div className="bodeguica-account-top">
              <span className={`bodeguica-avatar ${tone}`} aria-hidden="true">{Array.from(person.name.trim())[0]?.toLocaleUpperCase('es')}</span>
              <div><strong>{person.name}</strong>{!person.isActive && <small>Inactiva</small>}</div>
              <strong className={`person-balance ${tone}`}>{formatPdfMoney(person.balanceInCents)}</strong>
            </div>
            <dl className="bodeguica-account-totals">
              <div><dt>Aportado</dt><dd>{formatPdfMoney(person.contributedInCents)}</dd></div>
              <div><dt>Consumido</dt><dd>{formatPdfMoney(person.chargedInCents)}</dd></div>
            </dl>
          </li>
        })}
      </ul>}
    </section>

    <section className="expense-section bodeguica-panel" aria-labelledby="bodeguica-pending-title">
      <div className="bodeguica-panel-heading"><h3 id="bodeguica-pending-title">Compras pendientes</h3></div>
      {pendingPurchases.length === 0 ? <p>No hay compras pendientes de consumir.</p> : <div className="bodeguica-purchase-grid">
        {pendingPurchases.map((purchase) => <BodeguicaPurchaseCard key={purchase.id} purchase={purchase} />)}
      </div>}
    </section>

    <section className="expense-section bodeguica-panel" aria-labelledby="bodeguica-range-title">
      <h3 id="bodeguica-range-title">Fechas de extractos e historiales</h3>
      <div className="history-filters bodeguica-date-filters">
        <label>Desde<input type="date" value={range.from} onChange={(event) => setRange({ ...range, from: event.target.value })} /></label>
        <label>Hasta<input type="date" value={range.to} onChange={(event) => setRange({ ...range, to: event.target.value })} /></label>
        <button type="button" disabled={!range.from && !range.to} onClick={() => setRange(emptyRange)}>Quitar filtro</button>
      </div>
      {!validRange && <p className="form-error" role="alert">La fecha Desde debe ser igual o anterior a la fecha Hasta.</p>}
    </section>

    <section className="expense-section bodeguica-panel" aria-labelledby="bodeguica-statement-title">
      <h3 id="bodeguica-statement-title">Extracto individual</h3>
      {selectedPerson && <label className="bodeguica-statement-person">Persona<select value={selectedPerson.id} onChange={(event) => setPersonId(event.target.value)}>
        {people.map((person) => <option key={person.id} value={person.id}>{person.name}{person.isActive ? '' : ' (inactiva)'}</option>)}
      </select></label>}
      {!selectedPerson && <p>No hay personas para consultar.</p>}
      {statement && <>
        <div className="expense-report-total bodeguica-statement-total"><strong>Saldo inicial</strong><strong className={moneyTone(statement.openingInCents)}>{formatPdfMoney(statement.openingInCents)}</strong></div>
        {statement.entries.length === 0 ? <p>No hay movimientos en las fechas seleccionadas.</p> : <ol className="bodeguica-records bodeguica-history">
          {statement.entries.map((entry) => <li key={entry.id}>
            <div className="bodeguica-record-heading"><strong>{entry.label}</strong><strong className={moneyTone(entry.amountInCents)}>{formatPdfMoney(entry.amountInCents)}</strong></div>
            <small>{entry.date ? formatPdfDate(entry.date) : 'Sin fecha histórica'} · Saldo <span className={moneyTone(entry.balanceInCents)}>{formatPdfMoney(entry.balanceInCents)}</span></small>
          </li>)}
        </ol>}
        <div className="expense-report-total bodeguica-statement-total"><strong>Saldo final</strong><strong className={moneyTone(statement.closingInCents)}>{formatPdfMoney(statement.closingInCents)}</strong></div>
      </>}
    </section>

    {validRange && <>
      <section className="expense-section bodeguica-panel" aria-labelledby="bodeguica-purchases-title">
        <h3 id="bodeguica-purchases-title">Historial de compras</h3>
        {purchases.length === 0 ? <p>No hay compras en las fechas seleccionadas.</p> : <div className="bodeguica-purchase-grid">
          {purchases.map((item) => <BodeguicaPurchaseCard key={item.id} purchase={item} />)}
        </div>}
      </section>
      <section className="expense-section bodeguica-panel" aria-labelledby="bodeguica-consumptions-title">
        <h3 id="bodeguica-consumptions-title">Historial de consumos</h3>
        {consumptions.length === 0 ? <p>No hay consumos en las fechas seleccionadas.</p> : <ul className="bodeguica-records bodeguica-history">
          {consumptions.map((item) => <li key={item.id}>
            <div className="bodeguica-record-heading"><strong>{formatPdfDate(item.date)}</strong>
              <strong>{formatPdfMoney(item.lines.reduce((total, line) => total + line.amountInCents, 0))}</strong></div>
            <details><summary>Compras y reparto</summary>
              <ul>{item.lines.map((line) => <li key={line.purchaseId}>{purchaseNames.get(line.purchaseId) ?? line.purchaseId} · {formatPdfMoney(line.amountInCents)}</li>)}</ul>
              <ul>{item.allocations.map((line) => <li key={line.personId}>{personNames.get(line.personId) ?? line.personId} · {formatPdfMoney(line.amountInCents)}</li>)}</ul>
            </details>
          </li>)}
        </ul>}
      </section>
    </>}
  </>
}

export function BodeguicaInformationPage({ group, pin }: { group: Group; pin: string }) {
  const [attempt, setAttempt] = useState(0)
  const [data, setData] = useState<BodeguicaInformationState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    void client.readBodeguicaInformation(pin, group.id).then(
      (snapshot) => { if (!cancelled) { setData(snapshot); setLoading(false) } },
      (reason: unknown) => {
        if (!cancelled) {
          setError(reason instanceof Error ? reason.message : 'Error desconocido.')
          setLoading(false)
        }
      },
    )
    return () => { cancelled = true }
  }, [group.id, pin, attempt])

  return <section className="information-page bodeguica-information" aria-labelledby="bodeguica-information-title">
    <div className="section-heading bodeguica-page-heading">
      <div><p className="bodeguica-context">Información</p><h2 id="bodeguica-information-title">{group.name}</h2></div>
      <button type="button" disabled={loading} onClick={() => { setError(null); setLoading(true); setAttempt((value) => value + 1) }} className="bodeguica-secondary-button">Actualizar</button>
    </div>
    {loading && <p role="status">Cargando la información de Bodeguica…</p>}
    {error && <p className="form-error" role="alert">No se ha podido cargar Bodeguica: {error}</p>}
    {data && <BodeguicaReports data={data} />}
  </section>
}

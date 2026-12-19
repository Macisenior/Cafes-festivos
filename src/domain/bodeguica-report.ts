import type { BodeguicaInformationState } from './bodeguica'
import type { DateRange } from './dates'
import type { PersonId } from './reparto'
import { effectivePurchaseAmountInCents, remainingPurchaseInCents } from './bodeguica'

function sum<T>(items: readonly T[], amount: (item: T) => number): number {
  return items.reduce((total, item) => total + amount(item), 0)
}

export function inBodeguicaDateRange(date: string, range: DateRange): boolean {
  return (!range.from || date >= range.from) && (!range.to || date <= range.to)
}

export function isBodeguicaDateRangeValid({ from, to }: DateRange): boolean {
  return !from || !to || from <= to
}

export function createBodeguicaSummary(state: BodeguicaInformationState) {
  const totalContributedInCents = sum(state.contributions, (item) => item.amountInCents)
  const totalPurchasedInCents = sum(state.purchases, effectivePurchaseAmountInCents)
  const consumptions = state.consumptions.filter((session) => !session.cancelled)
  const totalConsumedInCents = sum(consumptions, (session) => sum(session.lines, (line) => line.amountInCents))
  const pendingInCents = sum(state.purchases, remainingPurchaseInCents)
  const contributedByPerson = new Map<PersonId, number>()
  const allocatedByPerson = new Map<PersonId, number>()
  const consumedByPurchase = new Map<string, number>()

  function accumulate(totals: Map<string, number>, key: string, amount: number) {
    totals.set(key, (totals.get(key) ?? 0) + amount)
  }

  state.contributions.forEach((item) => accumulate(contributedByPerson, item.personId, item.amountInCents))
  consumptions.forEach((session) => {
    session.lines.forEach((line) => accumulate(consumedByPurchase, line.purchaseId, line.amountInCents))
    session.allocations.forEach((item) => accumulate(allocatedByPerson, item.personId, item.amountInCents))
  })
  const balances = state.people.map((person) => {
    const contributedInCents = contributedByPerson.get(person.id) ?? 0
    const chargedInCents = allocatedByPerson.get(person.id) ?? 0
    return { ...person, contributedInCents, chargedInCents, balanceInCents: contributedInCents - chargedInCents }
  })
  const cashInCents = totalContributedInCents - totalPurchasedInCents
  const reconciled = cashInCents >= 0 &&
    pendingInCents === totalPurchasedInCents - totalConsumedInCents &&
    sum(balances, (person) => person.balanceInCents) === cashInCents + pendingInCents &&
    state.purchases.every((item) => item.consumedAmountInCents === (consumedByPurchase.get(item.id) ?? 0) && remainingPurchaseInCents(item) >= 0)

  return { totalContributedInCents, totalPurchasedInCents, cashInCents, totalConsumedInCents, pendingInCents, balances, reconciled }
}

export function createBodeguicaStatement(state: BodeguicaInformationState, personId: PersonId, range: DateRange) {
  const contributions = state.contributions.filter((item) => item.personId === personId).map((item) => ({
    id: 'aportacion-' + item.id,
    date: item.date,
    label: item.date === null ? 'Aportación sin fecha' : 'Aportación',
    amountInCents: item.amountInCents,
  }))
  const charges = state.consumptions.filter((session) => !session.cancelled).flatMap((session) => session.allocations.filter((item) => item.personId === personId).map((item) => ({
    id: 'consumo-' + session.id,
    date: session.date,
    label: 'Consumo',
    amountInCents: -item.amountInCents,
  })))
  const all = [...contributions, ...charges]
  const openingInCents = range.from ? sum(all.filter((item) => item.date === null || item.date < range.from), (item) => item.amountInCents) : 0
  let balanceInCents = openingInCents
  const entries = all
    .filter((item) => item.date === null ? !range.from : inBodeguicaDateRange(item.date, range))
    .sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id.localeCompare(b.id))
    .map((item) => {
      balanceInCents += item.amountInCents
      return { ...item, balanceInCents }
    })
  return { openingInCents, closingInCents: balanceInCents, entries }
}

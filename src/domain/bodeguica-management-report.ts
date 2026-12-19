import type { BodeguicaInformationState } from './bodeguica'
import { remainingPurchaseInCents } from './bodeguica'
import { createBodeguicaSummary, inBodeguicaDateRange, isBodeguicaDateRangeValid } from './bodeguica-report'
import type { DateRange } from './dates'

function snapshot(state: BodeguicaInformationState, includes: (date: string | null) => boolean) {
  const consumptions = state.consumptions.filter((item) => !item.cancelled && includes(item.date))
  const consumed = new Map<string, number>()
  for (const session of consumptions) {
    for (const line of session.lines) consumed.set(line.purchaseId, (consumed.get(line.purchaseId) ?? 0) + line.amountInCents)
  }
  return {
    ...state,
    contributions: state.contributions.filter((item) => includes(item.date)),
    consumptions,
    purchases: state.purchases.filter((item) => !item.cancelled && includes(item.date)).map((item) => ({
      ...item, consumedAmountInCents: consumed.get(item.id) ?? 0,
    })),
  }
}

export function createBodeguicaManagementReport(state: BodeguicaInformationState, range: DateRange) {
  if (!isBodeguicaDateRangeValid(range)) throw new Error('El período del informe no es válido.')
  const opening = createBodeguicaSummary(snapshot(state, (date) => Boolean(range.from && (date === null || date < range.from))))
  const throughClose = snapshot(state, (date) => !date || !range.to || date <= range.to)
  const closing = createBodeguicaSummary(throughClose)
  const inside = (date: string | null) => date === null ? !range.from : inBodeguicaDateRange(date, range)
  const contributions = throughClose.contributions.filter((item) => inside(item.date))
  const purchases = throughClose.purchases.filter((item) => inside(item.date))
  const consumptions = throughClose.consumptions.filter((item) => inside(item.date))
  const pending = throughClose.purchases.filter((item) => remainingPurchaseInCents(item) > 0)
  const openings = new Map(opening.balances.map((person) => [person.id, person]))
  const balances = closing.balances.map((person) => {
    const start = openings.get(person.id)
    return {
      ...person,
      openingInCents: start?.balanceInCents ?? 0,
      periodContributedInCents: person.contributedInCents - (start?.contributedInCents ?? 0),
      periodChargedInCents: person.chargedInCents - (start?.chargedInCents ?? 0),
    }
  })
  const periodContributedInCents = closing.totalContributedInCents - opening.totalContributedInCents
  const periodPurchasedInCents = closing.totalPurchasedInCents - opening.totalPurchasedInCents
  const periodConsumedInCents = closing.totalConsumedInCents - opening.totalConsumedInCents
  const cashDifferenceInCents = closing.cashInCents - (opening.cashInCents + periodContributedInCents - periodPurchasedInCents)
  const balancesDifferenceInCents = balances.reduce((sum, item) => sum + item.balanceInCents, 0) - closing.cashInCents - closing.pendingInCents
  const purchaseDates = new Map(throughClose.purchases.map((item) => [item.id, item.date]))
  const linksValid = throughClose.consumptions.every((item) => item.lines.every((line) => {
    const date = purchaseDates.get(line.purchaseId)
    return date !== undefined && date <= item.date
  }) && item.allocations.reduce((sum, line) => sum + line.amountInCents, 0) === item.lines.reduce((sum, line) => sum + line.amountInCents, 0))
  const reconciled = opening.reconciled && closing.reconciled && linksValid && cashDifferenceInCents === 0 &&
    balancesDifferenceInCents === 0 && (Boolean(range.to) || createBodeguicaSummary(state).reconciled)
  return {
    range, opening, closing, balances, contributions, purchases, consumptions, pending,
    periodContributedInCents, periodPurchasedInCents, periodConsumedInCents, cashDifferenceInCents,
    balancesDifferenceInCents, reconciled, purchasesAtClose: throughClose.purchases,
  }
}

export type BodeguicaManagementReport = ReturnType<typeof createBodeguicaManagementReport>

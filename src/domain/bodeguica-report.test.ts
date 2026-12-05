import { describe, expect, it } from 'vitest'
import type { BodeguicaInformationState } from './bodeguica'
import { createBodeguicaStatement, createBodeguicaSummary, inBodeguicaDateRange, isBodeguicaDateRangeValid } from './bodeguica-report'

const data: BodeguicaInformationState = {
  people: [{ id: 'ana', name: 'Ana', isActive: true }, { id: 'bea', name: 'Bea', isActive: false }],
  contributions: [
    { id: 'opening', groupId: 'demo', personId: 'ana', date: null, amountInCents: 5000 },
    { id: 'payment', groupId: 'demo', personId: 'ana', date: '2026-10-05', amountInCents: 10000 },
  ],
  purchases: [{ id: 'carne', groupId: 'demo', concept: 'Carne', date: '2026-10-04', originalAmountInCents: 10000, consumedAmountInCents: 8001 }],
  consumptions: [{
    id: 'sesion', groupId: 'demo', date: '2026-10-05', lines: [{ purchaseId: 'carne', amountInCents: 8001 }],
    participantIds: ['ana', 'bea'], allocations: [{ personId: 'ana', amountInCents: 4001 }, { personId: 'bea', amountInCents: 4000 }],
  }],
}

describe('información de Bodeguica', () => {
  it('distingue caja, pendiente y cargos individuales, conservando el saldo de quienes están inactivos', () => {
    expect(createBodeguicaSummary(data)).toMatchObject({
      totalContributedInCents: 15000, totalPurchasedInCents: 10000,
      cashInCents: 5000, totalConsumedInCents: 8001, pendingInCents: 1999, reconciled: true,
      balances: [{ id: 'ana', balanceInCents: 10999 }, { id: 'bea', isActive: false, balanceInCents: -4000 }],
    })
    expect(createBodeguicaSummary({ ...data, consumptions: [] }).reconciled).toBe(false)
  })

  it('incluye ambos límites del filtro y calcula el saldo de arrastre y el cierre en el extracto', () => {
    const range = { from: '2026-10-05', to: '2026-10-05' }
    expect(inBodeguicaDateRange(data.purchases[0].date, range)).toBe(false)
    expect(inBodeguicaDateRange(data.consumptions[0].date, range)).toBe(true)
    expect(isBodeguicaDateRangeValid({ from: '2026-10-06', to: '2026-10-05' })).toBe(false)
    expect(createBodeguicaStatement(data, 'ana', range)).toMatchObject({
      openingInCents: 5000, closingInCents: 10999,
      entries: [
        { amountInCents: 10000, balanceInCents: 15000 },
        { amountInCents: -4001, balanceInCents: 10999 },
      ],
    })
  })

  it('conserva el saldo en períodos sin movimientos y muestra los sin fecha cuando no hay límite inicial', () => {
    expect(createBodeguicaStatement(data, 'bea', { from: '2026-10-06', to: '' })).toEqual({
      openingInCents: -4000, closingInCents: -4000, entries: [],
    })
    expect(createBodeguicaStatement(data, 'ana', { from: '', to: '2026-10-04' })).toMatchObject({
      openingInCents: 0, closingInCents: 5000, entries: [{ date: null, amountInCents: 5000 }],
    })
  })
})

import { describe, expect, it } from 'vitest'
import type { BodeguicaInformationState } from './bodeguica'
import { createBodeguicaManagementReport } from './bodeguica-management-report'

const state: BodeguicaInformationState = {
  people: [{ id: 'ana', name: 'Ana García de la Fuente Fernández', isActive: true }, { id: 'bea', name: 'Bea Martín', isActive: false }],
  contributions: [
    { id: 'opening', groupId: 'demo', personId: 'ana', date: null, amountInCents: 10000 },
    { id: 'extra', groupId: 'demo', personId: 'bea', date: '2026-10-10', amountInCents: 3000 },
  ],
  purchases: [{ id: 'carne', groupId: 'demo', date: '2026-10-01', concept: 'Compra para la reunión de octubre', originalAmountInCents: 10000, consumedAmountInCents: 10000 }],
  consumptions: [
    { id: 'sesion', groupId: 'demo', date: '2026-10-10', lines: [{ purchaseId: 'carne', amountInCents: 8000 }],
      participantIds: ['ana', 'bea'], allocations: [{ personId: 'ana', amountInCents: 4000 }, { personId: 'bea', amountInCents: 4000 }] },
    { id: 'posterior', groupId: 'demo', date: '2026-10-20', lines: [{ purchaseId: 'carne', amountInCents: 2000 }],
      participantIds: ['ana'], allocations: [{ personId: 'ana', amountInCents: 2000 }] },
  ],
}

describe('informe histórico de Bodeguica', () => {
  it('traslada la apertura y reconstruye el pendiente sin consumos posteriores al cierre', () => {
    const report = createBodeguicaManagementReport(state, { from: '2026-10-10', to: '2026-10-10' })
    expect(report.opening.cashInCents).toBe(0)
    expect(report.opening.pendingInCents).toBe(10000)
    expect(report.closing.cashInCents).toBe(3000)
    expect(report.closing.pendingInCents).toBe(2000)
    expect(report.periodPurchasedInCents).toBe(0)
    expect(report.periodConsumedInCents).toBe(8000)
    expect(report.pending).toMatchObject([{ id: 'carne', consumedAmountInCents: 8000 }])
    expect(report.contributions.map(({ id }) => id)).toEqual(['extra'])
    expect(report.balances).toMatchObject([
      { id: 'ana', openingInCents: 10000, balanceInCents: 6000 },
      { id: 'bea', isActive: false, openingInCents: 0, balanceInCents: -1000 },
    ])
    expect(report).toMatchObject({ reconciled: true, cashDifferenceInCents: 0, balancesDifferenceInCents: 0 })
  })

  it('incluye aportaciones sin fecha desde el inicio y detecta un reparto incoherente', () => {
    const range = { from: '', to: '' }
    const report = createBodeguicaManagementReport(state, range)
    expect(report.opening.cashInCents).toBe(0)
    expect(report.contributions.map(({ id }) => id)).toEqual(['opening', 'extra'])
    expect(report.pending).toEqual([])
    expect(report.reconciled).toBe(true)
    const [session, ...rest] = state.consumptions
    const broken = createBodeguicaManagementReport({ ...state, consumptions: [{ ...session, allocations: [] }, ...rest] }, range)
    expect(broken.reconciled).toBe(false)
    expect(() => createBodeguicaManagementReport(state, { from: '2026-10-20', to: '2026-10-01' })).toThrow()
  })
})

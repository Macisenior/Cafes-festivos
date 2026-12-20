import { expect, it } from 'vitest'
import type { BodeguicaConsumption } from '../../domain/bodeguica'
import { createBodeguicaManagementReport } from '../../domain/bodeguica-management-report'
import {
  createBodeguicaConsumptionPdf, prepareCompleteAccumulatedConsumptionReport, prepareCompleteConsumptionReport,
  prepareLocalAccumulatedConsumptionReport, prepareLocalConsumptionReport,
} from './bodeguica-consumption-pdf'

const item: BodeguicaConsumption = {
  id: 'almuerzo', groupId: 'demo', date: '2026-12-19',
  lines: [{ purchaseId: 'p1', amountInCents: 5000 }, { purchaseId: 'p2', amountInCents: 3467 }],
  participantIds: ['a', 'b', 'c'],
  allocations: [{ personId: 'a', amountInCents: 2823 }, { personId: 'b', amountInCents: 2822 }, { personId: 'c', amountInCents: 2822 }],
}
const source = {
  item, groupName: 'Bodeguica de prueba',
  purchaseNames: new Map([['p1', 'Queso curado'], ['p2', 'Pan encargado por ANA MARÍA']]),
  personNames: new Map([['a', 'Ana María'], ['b', 'Beatriz Ruiz'], ['c', 'Carlos Moreno']]),
}
const bytes = async (pdf: Blob) => new TextDecoder('windows-1252').decode(await pdf.arrayBuffer())

it('genera PDF de grupo con recuentos, productos según modalidad y sin cargos ni nombres de participantes', async () => {
  const summary = prepareLocalConsumptionReport(source, 'resumido')!
  const detailed = prepareLocalConsumptionReport(source, 'detallado')!
  expect(summary.sections[0].rows.map((entry) => entry.value)).toEqual(['2', '3'])
  const briefPdf = await bytes(createBodeguicaConsumptionPdf(summary))
  const detailedPdf = await bytes(createBodeguicaConsumptionPdf(detailed))
  expect(briefPdf).not.toContain('Queso')
  expect(detailedPdf).toContain('(Queso curado)')
  expect(detailedPdf).toContain('(Pan encargado por [nombre omitido])')
  for (const pdf of [briefPdf, detailedPdf]) {
    expect(pdf).toContain('19/12/2026')
    expect(pdf).toContain('84,67 €')
    expect(pdf).not.toMatch(/Ana Mar[ií]a|ANA MARÍA|Beatriz|Carlos|28,23|28,22|Cuaderno|Saldo/)
  }
})

it('utiliza solo el registro de la persona seleccionada y nunca recalcula su cargo', async () => {
  const pdf = await bytes(createBodeguicaConsumptionPdf(prepareLocalConsumptionReport(source, 'individual', 'a')!))
  expect(pdf).toContain('Ana María')
  expect(pdf).toContain('28,23 €')
  expect(pdf).not.toMatch(/Beatriz|Carlos|28,22|84,67|Queso|Saldo|Cuaderno|Total aportado|Total consumido/)
  expect(prepareLocalConsumptionReport(source, 'individual', 'fuera')).toBeNull()
  expect(prepareLocalConsumptionReport({ ...source, item: { ...item, cancelled: true } }, 'resumido')).toBeNull()
})

it('pagina informes completos extensos, con las dos secciones y el reparto original', async () => {
  const manyProducts = Array.from({ length: 60 }, (_, index) => ({ purchaseId: `producto-${index}`, amountInCents: 100 }))
  const large = {
    ...source, item: { ...item, lines: manyProducts },
    purchaseNames: new Map(manyProducts.map(({ purchaseId }, index) => [purchaseId, `Producto de prueba ${index}`])),
  }
  const pdf = await bytes(createBodeguicaConsumptionPdf(prepareCompleteConsumptionReport(large)))
  expect(pdf).toMatch(/\/Count [2-9]/)
  expect(pdf).toContain('Productos consumidos')
  expect(pdf).toContain('Reparto entre participantes')
  expect(pdf).toContain('Producto de prueba 59')
  expect(pdf).toContain('Carlos Moreno')
  expect(pdf).toContain('28,23 €')
})

it('acumula solo almuerzos vigentes hasta la fecha, con asistentes distintos y cargos históricos', async () => {
  const second: BodeguicaConsumption = {
    ...item, id: 'otro', date: '2026-12-20', lines: [{ purchaseId: 'p3', amountInCents: 750 }],
    participantIds: ['a', 'd'], allocations: [{ personId: 'a', amountInCents: 375 }, { personId: 'd', amountInCents: 375 }],
  }
  const onlyOthers: BodeguicaConsumption = {
    ...second, id: 'sin-ana', date: '2026-12-21', participantIds: ['d'], allocations: [{ personId: 'd', amountInCents: 750 }],
  }
  const accumulated = {
    ...source, through: '2026-12-21', items: [{ ...item, id: 'anulado', cancelled: true }, onlyOthers, second, item,
      { ...second, id: 'futuro', date: '2026-12-22' }] as BodeguicaConsumption[],
    purchaseNames: new Map([...source.purchaseNames, ['p3', 'Aceitunas']]),
    personNames: new Map([...source.personNames, ['d', 'Daniel']]),
  }
  const summary = prepareLocalAccumulatedConsumptionReport(accumulated, 'resumido')!
  expect(summary.sections[0].rows.map(({ value }) => value)).toEqual(['3', '4', '4'])
  expect(summary.total?.value).toBe('99,67 €')
  const detail = prepareLocalAccumulatedConsumptionReport(accumulated, 'detallado')!
  expect(detail.sections.map(({ rows }) => rows.at(-1)?.value)).toEqual(['84,67 €', '7,50 €', '7,50 €'])
  expect(detail.sections[1].rows[0]).toEqual({ label: 'Aceitunas', value: '7,50 €' })
  expect(JSON.stringify(detail)).not.toMatch(/Ana Mar[ií]a|ANA MARÍA|Daniel|Beatriz|Carlos/)
  const accountState = {
    consumptions: accumulated.items, purchases: [],
    people: [...accumulated.personNames].map(([id, name]) => ({ id, name, isActive: true })),
    contributions: [
      { id: 'saldo-inicial', groupId: 'demo', personId: 'a', amountInCents: 4000, date: null, source: 'v3-opening' as const },
      { id: 'aporte', groupId: 'demo', personId: 'a', amountInCents: 500, date: '2026-12-19' },
      { id: 'ajuste', groupId: 'demo', personId: 'a', amountInCents: -200, date: '2026-12-20' },
      { id: 'futuro', groupId: 'demo', personId: 'a', amountInCents: 2000, date: '2026-12-22' },
      { id: 'otra-persona', groupId: 'demo', personId: 'b', amountInCents: 2000, date: '2026-12-20' },
      { id: 'saldo-cero', groupId: 'demo', personId: 'c', amountInCents: 2822, date: '2026-12-20' },
    ],
  }
  const withAccount = { ...accumulated, accountState }
  const individual = prepareLocalAccumulatedConsumptionReport(withAccount, 'individual', 'a')!
  expect(individual.sections[0]).toEqual({ title: 'Ana María', rows: [
    { label: '19/12/2026', value: '28,23 €' }, { label: '20/12/2026', value: '3,75 €' },
  ] })
  expect(individual.sections[1].rows).toEqual([
    { label: 'Total aportado', value: '43,00 €' }, { label: 'Total consumido', value: '31,98 €' },
  ])
  expect(createBodeguicaManagementReport(accountState, { from: '', to: accumulated.through }).closing.balances
    .find(({ id }) => id === 'a')).toMatchObject({ contributedInCents: 4300, chargedInCents: 3198, balanceInCents: 1102 })
  expect(individual.total).toEqual({ label: 'Saldo disponible', value: '11,02 €', tone: 'positive' })
  const pdf = await bytes(createBodeguicaConsumptionPdf(individual))
  expect(pdf).toContain('Saldo disponible')
  expect(pdf).toContain('31,98 €')
  expect(pdf).toMatch(/0\.08 0\.36 0\.30 rg BT \/F2 17 Tf[^\n]*\(11,02 €\)/)
  expect(pdf).not.toMatch(/Daniel|Beatriz|Carlos|99,67|22\/12\/2026/)
  const negative = prepareLocalAccumulatedConsumptionReport(withAccount, 'individual', 'b')!
  expect(negative.total).toEqual({ label: 'Saldo disponible', value: '-8,22 €', tone: 'negative' })
  expect(await bytes(createBodeguicaConsumptionPdf(negative))).toMatch(/0\.65 0\.20 0\.18 rg BT \/F2 17 Tf[^\n]*\(-8,22 €\)/)
  expect(prepareLocalAccumulatedConsumptionReport(withAccount, 'individual', 'c')?.total?.tone).toBe('neutral')
  const complete = prepareCompleteAccumulatedConsumptionReport(accumulated)
  expect(complete.sections).toHaveLength(6)
  expect(complete.sections[3].rows.map(({ value }) => value)).toEqual(['3,75 €', '3,75 €'])
})

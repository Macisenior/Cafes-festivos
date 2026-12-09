import type { BodeguicaManagementReport } from '../../domain/bodeguica-management-report'
import { remainingPurchaseInCents } from '../../domain/bodeguica'
import { createStyledPdfDocument, formatPdfDate, formatPdfMoney, type StyledPdfRow } from '../administracion/historical-pdf'

export function managementReportPeriod({ from, to }: BodeguicaManagementReport['range']): string {
  if (!from && !to) return 'Desde el inicio'
  return `${from ? formatPdfDate(from) : 'Desde el inicio'} hasta ${to ? formatPdfDate(to) : 'hoy'}`
}

export function managementReportSections(report: BodeguicaManagementReport) {
  const people = [...report.balances].sort((a, b) => a.name.localeCompare(b.name, 'es'))
  const names = new Map(people.map(({ id, name }) => [id, name]))
  const concepts = new Map(report.purchasesAtClose.map(({ id, concept }) => [id, concept]))
  const money = formatPdfMoney
  const byDate = <T extends { date: string | null; id: string }>(items: readonly T[]) =>
    [...items].sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.id.localeCompare(b.id))

  const sections: { title: string; rows: StyledPdfRow[] }[] = [
    { title: 'Caja y cuadre', rows: [
      { title: 'Caja inicial', amountInCents: report.opening.cashInCents },
      { title: 'Aportado en el período', amountInCents: report.periodContributedInCents },
      { title: 'Comprado en el período', amountInCents: report.periodPurchasedInCents },
      { title: 'Consumo repartido en el período', amountInCents: report.periodConsumedInCents },
      { title: 'Caja al cierre', amountInCents: report.closing.cashInCents },
      { title: 'Pendiente al cierre', amountInCents: report.closing.pendingInCents },
      { title: 'Diferencia de caja', amountInCents: report.cashDifferenceInCents },
      { title: 'Diferencia entre saldos y caja más pendiente', amountInCents: report.balancesDifferenceInCents },
    ] },
    { title: 'Saldos individuales', rows: people.map((person) => ({
      title: 'Saldo final',
      detail: `${person.name}${person.isActive ? '' : ' (de baja)'} · Inicial ${money(person.openingInCents)} · Aportado ${money(person.periodContributedInCents)} · Consumido ${money(person.periodChargedInCents)}`,
      amountInCents: person.balanceInCents,
    })) },
    { title: 'Aportaciones por persona', rows: people.flatMap((person) => {
      const entries = byDate(report.contributions.filter((item) => item.personId === person.id))
      if (!entries.length) return []
      return [
        { title: 'Total de la persona', detail: person.name, amountInCents: person.periodContributedInCents, keepWithNext: true },
        ...entries.map((item) => ({ title: formatPdfDate(item.date), detail: person.name, amountInCents: item.amountInCents })),
      ]
    }) },
    { title: 'Compras del período', rows: byDate(report.purchases).map((item) => ({
      title: formatPdfDate(item.date), detail: item.concept, amountInCents: item.originalAmountInCents,
    })) },
    { title: 'Consumos y reparto', rows: byDate(report.consumptions).flatMap((item) => [
      { title: 'Consumo del ' + formatPdfDate(item.date), amountInCents: item.lines.reduce((sum, line) => sum + line.amountInCents, 0), keepWithNext: item.lines.length > 0 },
      ...item.lines.map((line) => ({ title: 'Compra consumida · ' + formatPdfDate(item.date), detail: concepts.get(line.purchaseId) ?? line.purchaseId, amountInCents: line.amountInCents })),
      ...item.allocations.map((line) => ({ title: 'Asignación · ' + formatPdfDate(item.date), detail: names.get(line.personId) ?? line.personId, amountInCents: line.amountInCents })),
    ]) },
    { title: 'Compras pendientes al cierre', rows: byDate(report.pending).map((item) => ({
      title: formatPdfDate(item.date), detail: `${item.concept} · Comprado ${money(item.originalAmountInCents)} · Consumido ${money(item.consumedAmountInCents)}`,
      amountInCents: remainingPurchaseInCents(item),
    })) },
  ]
  return sections
}

export function createBodeguicaManagementPdf(report: BodeguicaManagementReport, groupName: string, generatedOn: string): Blob {
  return createStyledPdfDocument({
    title: 'Informe general de gestión', sectionTitle: 'GESTIÓN DE BODEGUICA', groupName, generatedOn,
    filters: [managementReportPeriod(report.range), report.reconciled ? 'Cuadre correcto' : 'Cuadre pendiente de revisión'],
    rows: managementReportSections(report).flatMap<StyledPdfRow>(({ title, rows }) => rows.length
      ? rows.map((row, index) => ({
        ...row,
        title: index === 0 ? title : row.title,
        detail: index === 0 ? [row.title, row.detail].filter(Boolean).join(' · ') : row.detail,
        tone: row.amountInCents < 0 ? 'negative' as const : undefined,
      })) : [{ title, detail: 'Sin movimientos en esta sección.', amountInCents: 0 }]),
    summary: [
      { label: 'Pendiente al cierre', amountInCents: report.closing.pendingInCents },
      { label: 'Caja al cierre', amountInCents: report.closing.cashInCents },
    ],
  })
}

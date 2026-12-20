import type { BodeguicaConsumption, BodeguicaInformationState } from '../../domain/bodeguica'
import { createBodeguicaManagementReport } from '../../domain/bodeguica-management-report'
import { createPdfDocumentFromPages, formatPdfDate, formatPdfMoney } from '../administracion/historical-pdf'

export const consumptionReportTitles = {
  resumido: 'Consumo resumido',
  detallado: 'Consumo detallado',
  individual: 'Reparto individual',
  completo: 'Informe completo',
} as const

export type ConsumptionReportMode = keyof typeof consumptionReportTitles
export type LocalConsumptionReportMode = Exclude<ConsumptionReportMode, 'completo'>
export type ConsumptionReportScope = 'single' | 'accumulated'
type BalanceTone = 'positive' | 'negative' | 'neutral'
type Row = { label: string; value: string; tone?: BalanceTone }
type Section = { title: string; rows: Row[] }
export interface ConsumptionReport {
  mode: ConsumptionReportMode
  groupName: string
  date: string
  scope?: ConsumptionReportScope
  sections: Section[]
  total?: Row
}
export interface CompleteConsumptionPdf {
  report: ConsumptionReport & { mode: 'completo' }
  pdfBase64: string
}

type ReportSource = {
  item: BodeguicaConsumption
  groupName: string
  purchaseNames: ReadonlyMap<string, string>
  personNames: ReadonlyMap<string, string>
}
type AccumulatedSource = Omit<ReportSource, 'item'> & {
  items: readonly BodeguicaConsumption[]
  through: string
  accountState?: BodeguicaInformationState
}

export function consumptionReportToday(): string {
  return new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Madrid' })
}

export function includedConsumptionSessions(items: readonly BodeguicaConsumption[], through: string): BodeguicaConsumption[] {
  return items.filter((item) => !item.cancelled && item.date <= through)
    .sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
}

export function consumptionReportDate(report: ConsumptionReport): string {
  return (report.scope === 'accumulated' ? 'Acumulado hasta: ' : 'Fecha del consumo: ') + formatPdfDate(report.date)
}

function productSection({ item, purchaseNames }: ReportSource, protectNames?: ReadonlyMap<string, string>): Section {
  const names = protectNames ? [...new Set(protectNames.values())].filter((name) => name.trim()).sort((a, b) => b.length - a.length) : []
  return { title: 'Productos consumidos', rows: item.lines.map(({ purchaseId, amountInCents }) => ({
    label: names.reduce((concept, name) => concept.replace(
      new RegExp(`(?<![\\p{L}\\p{N}])${name.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'giu'),
      '[nombre omitido]',
    ), purchaseNames.get(purchaseId) ?? 'Concepto no disponible'),
    value: formatPdfMoney(amountInCents),
  })) }
}

function consumptionTotal(item: BodeguicaConsumption): Row {
  return { label: 'Total del consumo', value: formatPdfMoney(item.lines.reduce((sum, line) => sum + line.amountInCents, 0)) }
}

export function prepareLocalConsumptionReport(source: ReportSource, mode: LocalConsumptionReportMode, personId?: string): ConsumptionReport | null {
  const { item, groupName, personNames } = source
  if (item.cancelled) return null
  const base = { mode, groupName, date: item.date }
  switch (mode) {
    case 'resumido':
      return { ...base, sections: [{ title: 'Resumen del consumo', rows: [
        { label: 'Productos consumidos', value: String(item.lines.length) },
        { label: 'Participantes', value: String(item.participantIds.length) },
      ] }], total: consumptionTotal(item) }
    case 'detallado':
      return { ...base, sections: [productSection(source, personNames), { title: 'Participación', rows: [
        { label: 'Participantes', value: String(item.participantIds.length) },
      ] }], total: consumptionTotal(item) }
    case 'individual': {
      const share = item.allocations.find((entry) => entry.personId === personId)
      const name = share && personNames.get(share.personId)
      return share && name ? { ...base, sections: [{ title: 'Participante', rows: [
        { label: name, value: formatPdfMoney(share.amountInCents) },
      ] }] } : null
    }
    default: return null
  }
}

/** Used by the Administration callable after it has authorized and read the consumption. */
export function prepareCompleteConsumptionReport(source: ReportSource): CompleteConsumptionPdf['report'] {
  const { item, groupName, personNames } = source
  return {
    mode: 'completo', groupName, date: item.date, total: consumptionTotal(item),
    sections: [productSection(source), { title: 'Reparto entre participantes', rows: item.allocations.map(({ personId, amountInCents }) => ({
      label: personNames.get(personId) ?? 'Nombre no disponible', value: formatPdfMoney(amountInCents),
    })) }],
  }
}

function accumulatedBase(source: AccumulatedSource) {
  return { scope: 'accumulated' as const, groupName: source.groupName, date: source.through }
}

function accumulatedTotal(items: readonly BodeguicaConsumption[]): Row {
  return { label: 'Total general de consumos', value: formatPdfMoney(items.reduce(
    (sum, item) => item.lines.reduce((sessionSum, line) => sessionSum + line.amountInCents, sum), 0,
  )) }
}

function sessionHeading(item: BodeguicaConsumption, index: number) {
  return `Consumo ${index + 1} · ${formatPdfDate(item.date)}`
}

export function prepareLocalAccumulatedConsumptionReport(source: AccumulatedSource, mode: LocalConsumptionReportMode, personId?: string): ConsumptionReport | null {
  const items = includedConsumptionSessions(source.items, source.through)
  if (!items.length) return null
  const base = { ...accumulatedBase(source), mode }
  switch (mode) {
    case 'resumido':
      return { ...base, total: accumulatedTotal(items), sections: [{ title: 'Resumen acumulado', rows: [
        { label: 'Consumos registrados', value: String(items.length) },
        { label: 'Líneas de productos consumidos', value: String(items.reduce((sum, item) => sum + item.lines.length, 0)) },
        { label: 'Participantes distintos', value: String(new Set(items.flatMap((item) => item.participantIds)).size) },
      ] }] }
    case 'detallado':
      return { ...base, total: accumulatedTotal(items), sections: items.map((item, index) => {
        const products = productSection({ ...source, item }, source.personNames)
        const subtotal = consumptionTotal(item)
        return { title: sessionHeading(item, index), rows: [
          ...products.rows, { label: 'Participantes', value: String(item.participantIds.length) },
          { ...subtotal, label: 'Subtotal del consumo' },
        ] }
      }) }
    case 'individual': {
      const name = personId && source.personNames.get(personId)
      const charges = items.flatMap((item) => {
        const share = item.allocations.find((entry) => entry.personId === personId)
        return share ? [{ date: item.date, cents: share.amountInCents }] : []
      })
      if (!name || !charges.length || !source.accountState) return null
      const { closing } = createBodeguicaManagementReport(source.accountState, { from: '', to: source.through })
      const balance = closing.balances.find(({ id }) => id === personId)
      if (!balance) return null
      const tone = balance.balanceInCents > 0 ? 'positive' : balance.balanceInCents < 0 ? 'negative' : 'neutral'
      return {
        ...base, sections: [
          { title: name, rows: charges.map(({ date, cents }) => ({ label: formatPdfDate(date), value: formatPdfMoney(cents) })) },
          { title: 'Estado de cuenta personal', rows: [
            { label: 'Total aportado', value: formatPdfMoney(balance.contributedInCents) },
            { label: 'Total consumido', value: formatPdfMoney(balance.chargedInCents) },
          ] },
        ],
        total: { label: 'Saldo disponible', value: formatPdfMoney(balance.balanceInCents), tone },
      }
    }
    default: return null
  }
}

export function prepareCompleteAccumulatedConsumptionReport(source: AccumulatedSource): CompleteConsumptionPdf['report'] {
  const items = includedConsumptionSessions(source.items, source.through)
  return {
    ...accumulatedBase(source), mode: 'completo', total: accumulatedTotal(items),
    sections: items.flatMap((item, index) => {
      const { sections } = prepareCompleteConsumptionReport({ ...source, item })
      const heading = sessionHeading(item, index)
      return sections.map((section, sectionIndex) => ({
        title: heading + ' / ' + (sectionIndex === 0 ? 'Productos' : 'Reparto'),
        rows: sectionIndex === 0 ? [...section.rows, { ...consumptionTotal(item), label: 'Subtotal del consumo' }] : section.rows,
      }))
    }),
  }
}

export function consumptionReportNote(mode: ConsumptionReportMode): string | undefined {
  return mode === 'individual' ? 'Documento para envío privado' : mode === 'completo' ? 'Consulta de Administración' : undefined
}

const ink = '0.10 0.19 0.17'
const muted = '0.30 0.41 0.37'
const green = '0.08 0.36 0.30'
function text(value: string, x: number, y: number, size: number, bold = false, color = ink) {
  return `${color} rg BT /F${bold ? 2 : 1} ${size} Tf 1 0 0 1 ${x} ${y} Tm (${value.replace(/([\\()])/g, '\\$1')}) Tj ET`
}
function line(y: number) { return `0.86 0.92 0.89 RG .5 w 48 ${y} m 547 ${y} l S` }
function right(value: string, y: number, size: number, inset = 0, color = green) {
  const width = [...value].reduce((sum, char) => sum + (' ,.'.includes(char) ? .278 : .556), 0) * size
  return text(value, 547 - width - inset, y, size, true, color)
}
function wrap(value: string, maxLength: number): string[] {
  const result: string[] = []
  for (const paragraph of value.split(/\r?\n/)) {
    let remaining = paragraph
    while (remaining.length > maxLength) {
      const space = remaining.lastIndexOf(' ', maxLength)
      const end = space > 0 ? space : maxLength
      result.push(remaining.slice(0, end))
      remaining = remaining.slice(end).trimStart()
    }
    result.push(remaining)
  }
  return result
}

export function createBodeguicaConsumptionPdf(report: ConsumptionReport): Blob {
  const pages: string[][] = []
  let page: string[] = []
  let y = 0
  function startPage() {
    page = [
      `${green} rg 0 832 595 10 re f`,
      text('GASTOS DEL GRUPO / BODEGUICA', 48, 786, 11, true, green),
      text(consumptionReportTitles[report.mode], 48, 747, 28, true),
      text(consumptionReportDate(report), 48, 720, 11, false, muted),
    ]
    y = 699
    for (const nameLine of wrap(report.groupName, 49)) {
      page.push(text(nameLine, 48, y, 10, true))
      y -= 14
    }
    const note = consumptionReportNote(report.mode)
    if (note) { page.push(text(note, 48, y - 3, 10, true, green)); y -= 16 }
    page.push(line(y - 6))
    y -= 34
    pages.push(page)
  }
  startPage()
  for (const section of report.sections) {
    // Keep the two account rows together with the balance at a page break.
    const isAccountSummary = report.mode === 'individual' && report.scope === 'accumulated' && section === report.sections.at(-1)
    if (y < (isAccountSummary ? 198 : 122)) startPage()
    page.push(text(section.title, 48, y, 13, true, green))
    y -= 28
    for (const row of section.rows) {
      const names = wrap(row.label, 37)
      for (const [index, name] of names.entries()) {
        if (y < 91) {
          startPage()
          page.push(text(section.title + ' (continuación)', 48, y, 13, true, green))
          y -= 28
        }
        page.push(text(name, 48, y, 11))
        if (index === 0) page.push(right(row.value, y, 11))
        y -= 15
      }
      page.push(line(y + 3))
      y -= 14
    }
    y -= 10
  }
  if (report.total) {
    if (y < 101) startPage()
    const tone = report.total.tone
    const amountColor = tone === 'negative' ? '0.65 0.20 0.18' : tone === 'neutral' ? ink : green
    page.push(`0.92 0.96 0.94 rg 48 ${y - 19} 499 43 re f`,
      text(report.total.label, 63, y - 3, 12, true, green), right(report.total.value, y - 3, 17, 15, amountColor))
  }
  return createPdfDocumentFromPages(pages.map((commands, index) => [
    ...commands, line(57), text('Bodeguica', 48, 39, 9, false, muted),
    right(`${index + 1} / ${pages.length}`, 39, 9),
  ].join('\n')))
}

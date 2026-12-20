import type { ReactNode } from 'react'
import type { BodeguicaConsumption } from '../../domain/bodeguica'
import { formatPdfDate, formatPdfMoney } from '../administracion/historical-pdf'
import './bodeguica-consumption-history.css'

interface ConsumptionRow {
  id: string
  name: string
  amountInCents: number
}

function ConsumptionSection({ title, rows, total }: { title: string; rows: readonly ConsumptionRow[]; total: number }) {
  return <details>
    <summary className="bodeguica-consumption-section-heading">
      <span>{title}</span>
      <strong className="bodeguica-consumption-amount">{formatPdfMoney(total)}</strong>
    </summary>
    <ul className="bodeguica-consumption-lines">
      {rows.map(({ id, name, amountInCents }) => <li key={id}>
        <span>{name}</span><span className="bodeguica-consumption-amount">{formatPdfMoney(amountInCents)}</span>
      </li>)}
    </ul>
  </details>
}

export function BodeguicaConsumptionRecord({ item, purchaseNames, personNames, children }: {
  item: BodeguicaConsumption
  purchaseNames: ReadonlyMap<string, string>
  personNames: ReadonlyMap<string, string>
  children?: ReactNode
}) {
  const products = item.lines.map(({ purchaseId, amountInCents }) => ({
    id: purchaseId, name: purchaseNames.get(purchaseId) ?? purchaseId, amountInCents,
  }))
  const shares = item.allocations.map(({ personId, amountInCents }) => ({
    id: personId, name: personNames.get(personId) ?? personId, amountInCents,
  }))
  const consumed = products.reduce((sum, line) => sum + line.amountInCents, 0)
  const distributed = shares.reduce((sum, line) => sum + line.amountInCents, 0)
  return <li className="bodeguica-consumption-record">
    <div className="bodeguica-record-heading">
      <div>
        <strong><time dateTime={item.date}>{formatPdfDate(item.date)}</time></strong>
        <small>{products.length} {products.length === 1 ? 'producto' : 'productos'} · {item.participantIds.length} {item.participantIds.length === 1 ? 'participante' : 'participantes'}</small>
      </div>
      <strong className="bodeguica-consumption-amount">{formatPdfMoney(consumed)}</strong>
    </div>
    <div className="bodeguica-consumption-sections">
      <ConsumptionSection title="Productos consumidos" rows={products} total={consumed} />
      <ConsumptionSection title="Reparto entre participantes" rows={shares} total={distributed} />
    </div>
    {children}
  </li>
}

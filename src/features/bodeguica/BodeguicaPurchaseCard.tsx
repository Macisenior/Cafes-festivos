import type { ReactNode } from 'react'
import { remainingPurchaseInCents, type BodeguicaPurchase } from '../../domain/bodeguica'
import { formatPdfDate, formatPdfMoney } from '../administracion/historical-pdf'

export function BodeguicaPurchaseCard({ purchase, children }: { purchase: BodeguicaPurchase; children?: ReactNode }) {
  const pending = remainingPurchaseInCents(purchase)
  return <article className="bodeguica-purchase-card">
    <div className="bodeguica-purchase-heading">
      <div><h4>{purchase.concept}</h4><small>{formatPdfDate(purchase.date)}</small></div>
      {pending === 0 && <span className="bodeguica-purchase-complete">Consumida</span>}
    </div>
    <dl className="bodeguica-purchase-amounts">
      <div><dt>Comprado</dt><dd>{formatPdfMoney(purchase.originalAmountInCents)}</dd></div>
      <div><dt>Consumido</dt><dd>{formatPdfMoney(purchase.consumedAmountInCents)}</dd></div>
      <div className="bodeguica-pending-amount"><dt>Restante</dt><dd>{formatPdfMoney(pending)}</dd></div>
    </dl>
    <progress max={purchase.originalAmountInCents} value={purchase.consumedAmountInCents} aria-label={`Progreso de consumo de ${purchase.concept}`} />
    {children}
  </article>
}

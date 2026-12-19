import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import { BodeguicaConsumptionRecord } from './BodeguicaConsumptionRecord'

it('presenta cada lista cerrada por separado con sus importes registrados y sus totales independientes', () => {
  const html = renderToStaticMarkup(<BodeguicaConsumptionRecord
    item={{
      id: 'consumo', groupId: 'ficticio', date: '2026-12-19',
      lines: [{ purchaseId: 'p1', amountInCents: 501 }, { purchaseId: 'p2', amountInCents: 500 }],
      participantIds: ['a', 'b', 'c'],
      allocations: [{ personId: 'a', amountInCents: 334 }, { personId: 'b', amountInCents: 333 }, { personId: 'c', amountInCents: 333 }],
    }}
    purchaseNames={new Map([['p1', 'Jamón ibérico']])}
    personNames={new Map([['a', 'Ana María'], ['b', 'Beatriz'], ['c', 'Carlos']])}
  />)
  expect(html).toContain('<time dateTime="2026-12-19">19/12/2026</time>')
  expect(html).toContain('2 productos · 3 participantes')
  expect(html.match(/<details[^>]*>/g)).toEqual(['<details>', '<details>'])
  const [, products, shares] = html.split('<details>')
  expect(products).toContain('Productos consumidos</span><strong class="bodeguica-consumption-amount">10,01 €')
  expect(products).toContain('Jamón ibérico</span><span class="bodeguica-consumption-amount">5,01 €')
  expect(products).toContain('p2</span><span class="bodeguica-consumption-amount">5,00 €')
  expect(shares).toContain('Reparto entre participantes</span><strong class="bodeguica-consumption-amount">10,00 €')
  expect(shares).toContain('Ana María</span><span class="bodeguica-consumption-amount">3,34 €')
  expect(shares).toContain('Beatriz</span><span class="bodeguica-consumption-amount">3,33 €')
  expect(shares).toContain('Carlos</span><span class="bodeguica-consumption-amount">3,33 €')
})

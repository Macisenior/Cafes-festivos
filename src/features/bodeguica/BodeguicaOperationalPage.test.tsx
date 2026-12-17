import { renderToStaticMarkup } from 'react-dom/server'
import { beforeEach, expect, it, vi } from 'vitest'
import { BodeguicaOperationalPage } from './BodeguicaOperationalPage'
import type { BodeguicaOperationalState } from '../../domain/bodeguica'

const fixtures = vi.hoisted(() => ({
  amounts: {} as Record<string, string>,
  nullStates: 0,
  view: {
    cashInCents: 5000,
    people: [],
    purchases: [
      { id: 'a', groupId: 'ficticio', concept: 'Queso', date: '2026-12-17', originalAmountInCents: 2300, consumedAmountInCents: 300 },
      { id: 'b', groupId: 'ficticio', concept: 'Pan', date: '2026-12-17', originalAmountInCents: 1200, consumedAmountInCents: 0 },
    ],
  } satisfies BodeguicaOperationalState,
}))

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return {
    ...react,
    useState: (initial: unknown) => {
      if (initial === null && fixtures.nullStates++ === 0) return [fixtures.view, vi.fn()]
      if (initial === 'contribute') return ['consume', vi.fn()]
      if (initial && typeof initial === 'object' && !Array.isArray(initial)) return [fixtures.amounts, vi.fn()]
      return [initial, vi.fn()]
    },
  }
})

const group = { id: 'ficticio', name: 'Bodeguica ficticia', isMainGroup: false, siteOptions: [] }

beforeEach(() => {
  fixtures.nullStates = 0
  fixtures.amounts = {}
})

it('muestra las compras plegadas con el concepto, el restante y el detalle disponible', () => {
  const html = renderToStaticMarkup(<BodeguicaOperationalPage group={group} pin="ficticio" />)
  expect(html.match(/<details[^>]*>/g)).toEqual([
    '<details class="bodeguica-purchase-disclosure">',
    '<details class="bodeguica-purchase-disclosure">',
  ])
  expect(html).toMatch(/<summary><strong>Queso<\/strong>.*?Restante 20,00.*?<\/summary>/)
  expect(html).not.toContain('Introducido')
  expect(html).toContain('<dt>Comprado</dt>')
  expect(html).toContain('<dt>Consumido</dt>')
  expect(html).toContain('Progreso de consumo de Queso')
  expect(html).toContain('Importe consumido hoy de Queso')
})

it('muestra los importes introducidos en las tarjetas plegadas y los incluye en el total', () => {
  fixtures.amounts = { a: '3,25', b: '1,75' }
  const html = renderToStaticMarkup(<BodeguicaOperationalPage group={group} pin="ficticio" />)
  const summaries = html.match(/<summary>.*?<\/summary>/g)
  expect(summaries?.[0]).toContain('Introducido 3,25 €')
  expect(summaries?.[1]).toContain('Introducido 1,75 €')
  expect(html).toMatch(/name="purchase-a" value="3,25"/)
  expect(html).toMatch(/Total consumido<\/span><strong>5,00\s€<\/strong>/)
})

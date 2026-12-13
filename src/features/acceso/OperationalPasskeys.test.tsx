import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

const fixtures = vi.hoisted(() => ({ rows: [] as Array<{
  id: string; name: string; createdAt: number; lastUsedAt: number | null; revoked: boolean
}> }))

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal<typeof import('react')>()
  return { ...react, useState: (initial: unknown) => [initial === null ? fixtures.rows : initial, vi.fn()] }
})

import { PasskeyAdministration } from './OperationalPasskeys'

const createdAt = new Date(2026, 11, 13, 18, 12, 9).getTime()

describe('Administración de llaves', () => {
  it('solo expone las llaves activas de forma habitual y muestra la hora de alta', () => {
    fixtures.rows = [
      { id: 'keep', name: 'Llave activa', createdAt, lastUsedAt: null, revoked: false },
      { id: 'old', name: 'Llave antigua', createdAt, lastUsedAt: null, revoked: true },
    ]
    const html = renderToStaticMarkup(<PasskeyAdministration pin="ficticio" />)
    const [main, history] = html.split('<details>')
    expect(main).toContain('Llave activa')
    expect(main).toContain('18:12:09')
    expect(main).toContain('Revocar llave')
    expect(main).not.toContain('Llave antigua')
    expect(history).toContain('Historial de llaves revocadas (1)')
    expect(history).toContain('Llave antigua')
    expect(history).not.toContain('Revocar llave')
  })

  it('muestra la lista habitual vacía cuando solo quedan llaves revocadas', () => {
    fixtures.rows = [{ id: 'old', name: 'Llave antigua', createdAt, lastUsedAt: null, revoked: true }]
    const [main, history] = renderToStaticMarkup(<PasskeyAdministration pin="ficticio" />).split('<details>')
    expect(main).toContain('No hay llaves activas.')
    expect(main).not.toContain('Llave antigua')
    expect(history).toContain('Llave antigua')
  })
})

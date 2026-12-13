import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Llaves de acceso en V4.1', () => {
  it('ofrece el alta únicamente en Operativa y conserva la gestión en Administración', () => {
    const source = readFileSync(new URL('./GroupWorkspace.tsx', import.meta.url), 'utf8')
    const operational = source.indexOf(") : screen === 'operational' ? (")
    const administration = source.indexOf('area="administration"', operational)
    expect(operational).toBeGreaterThan(0)
    expect(administration).toBeGreaterThan(operational)
    expect(source.match(/<PasskeyEnrollment\s*\/>/g)).toHaveLength(1)
    expect(source.slice(operational, administration)).toContain('<PasskeyEnrollment />')
    expect(source.slice(administration)).toContain('<PasskeyAdministration pin={administrationPin} />')
    expect(source.slice(administration)).not.toContain('<PasskeyEnrollment />')
  })
})

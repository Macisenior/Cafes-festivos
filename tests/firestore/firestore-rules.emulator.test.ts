import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest'
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestEnvironment,
} from '@firebase/rules-unit-testing'
import { collection, collectionGroup, deleteDoc, doc, getDoc, getDocs, setDoc } from 'firebase/firestore'

const emulatorAvailable = Boolean(process.env.FIRESTORE_EMULATOR_HOST)
const describeWithEmulator = emulatorAvailable ? describe : describe.skip
const rulesPath = fileURLToPath(new URL('../../firestore.rules', import.meta.url))
let environment: RulesTestEnvironment

const v4Group = { id: 'general', name: 'Cafés Semanal', isMainGroup: true, siteOptions: [] }
const v4Person = { id: 'pepe', groupId: 'general', name: 'Pepe', phone: '', isActive: true }
const v4Contribution = { id: 'cash-1', groupId: 'general', personId: 'pepe', amountInCents: 100, date: '2026-08-10', source: 'user' }
const v4Expense = {
  id: 'expense-1', groupId: 'general', date: '2026-08-10', siteName: 'Flap', concept: 'Café', totalInCents: 100,
  participantIds: ['pepe'], distribution: { mode: 'igual' }, allocations: [{ personId: 'pepe', amountInCents: 100 }],
}

describeWithEmulator('reglas Firestore V3/V4', () => {
  beforeAll(async () => {
    environment = await initializeTestEnvironment({
      projectId: 'gastos-del-grupo-v4-rules-test',
      firestore: { rules: readFileSync(rulesPath, 'utf8') },
    })
  })

  afterEach(async () => environment.clearFirestore())
  afterAll(async () => environment.cleanup())

  it('mantiene V3 disponible para un usuario autenticado, como las reglas publicadas actuales', async () => {
    const firestore = environment.authenticatedContext('legacy-user').firestore()
    const reference = doc(firestore, 'grupos', 'general')
    await assertSucceeds(setDoc(reference, { nombreVisible: 'Grupo V3' }))
    await assertSucceeds(getDoc(reference))
  })

  it('mantiene gastos/grupo disponible para un usuario V3 autenticado', async () => {
    const firestore = environment.authenticatedContext('legacy-user').firestore()
    const reference = doc(firestore, 'gastos', 'grupo')
    await assertSucceeds(setDoc(reference, { personas: [], aportaciones: [], gastos: [], pin: 'legacy-pin' }))
    await assertSucceeds(getDoc(reference))
  })

  it('bloquea gastos/grupo para clientes V3 sin autenticar', async () => {
    const firestore = environment.unauthenticatedContext().firestore()
    const reference = doc(firestore, 'gastos', 'grupo')
    await assertFails(getDoc(reference))
    await assertFails(setDoc(reference, { personas: [] }))
  })
  it('bloquea V3 para clientes sin autenticar', async () => {
    const firestore = environment.unauthenticatedContext().firestore()
    await assertFails(getDoc(doc(firestore, 'grupos', 'general')))
    await assertFails(setDoc(doc(firestore, 'grupos', 'general'), { nombreVisible: 'No permitido' }))
  })

  it('permite lecturas V4 autenticadas, incluidas las sesiones anónimas actuales', async () => {
    const firestore = environment.authenticatedContext('anonymous-session', { firebase: { sign_in_provider: 'anonymous' } }).firestore()
    await environment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), 'grupos_v4', 'general'), v4Group)
    })
    await assertSucceeds(getDoc(doc(firestore, 'grupos_v4', 'general')))
    await assertSucceeds(getDoc(doc(firestore, 'grupos_v4', 'general', 'personas', 'pepe')))
    await assertSucceeds(getDoc(doc(firestore, 'grupos_v4', 'general', 'aportaciones', 'cash-1')))
    await assertSucceeds(getDoc(doc(firestore, 'grupos_v4', 'general', 'gastos', 'expense-1')))
  })

  it('mantiene el catálogo y las consultas clásicas con modalidad explícita o heredada', async () => {
    await environment.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      for (const [id, mode] of [['heredado', {}], ['clasico', { mode: 'classic' }], ['bodeguica', { mode: 'bodeguica' }]] as const) {
        const group = doc(db, 'grupos_v4', id)
        await setDoc(group, { ...v4Group, id, ...mode })
        await setDoc(doc(group, 'personas', 'pepe'), { ...v4Person, groupId: id })
      }
    })
    const db = environment.authenticatedContext('catalog-reader').firestore()
    const catalog = await assertSucceeds(getDocs(collection(db, 'grupos_v4')))
    expect(catalog.docs.map((group) => group.id).sort()).toEqual(['bodeguica', 'clasico', 'heredado'])
    for (const id of ['heredado', 'clasico']) {
      const people = collection(db, 'grupos_v4', id, 'personas')
      expect((await assertSucceeds(getDocs(people))).size).toBe(1)
      expect((await assertSucceeds(getDoc(doc(people, 'pepe')))).data()?.groupId).toBe(id)
    }
  })

  it('deniega lecturas y escrituras directas de Bodeguica en ambas raíces', async () => {
    const privatePaths = [
      ['grupos_v4', 'bodeguica', 'personas', 'ana'],
      ['grupos_v4', 'bodeguica', 'aportaciones', 'aporte'],
      ['grupos_v4', 'bodeguica', 'gastos', 'gasto'],
      ['grupos_v4', 'bodeguica', 'personas', 'ana', 'privado', 'registro'],
      ['bodeguica_v4', 'bodeguica', 'compras', 'compra'],
      ['bodeguica_v4', 'bodeguica', 'consumos', 'consumo'],
    ] as const
    await environment.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      await setDoc(doc(db, 'grupos_v4', 'bodeguica'), { ...v4Group, id: 'bodeguica', mode: 'bodeguica' })
      for (const [root, ...segments] of privatePaths) {
        await setDoc(doc(db, root, ...segments), { exists: true })
      }
    })
    for (const context of [
      environment.unauthenticatedContext(),
      environment.authenticatedContext('anonymous-session', { firebase: { sign_in_provider: 'anonymous' } }),
      environment.authenticatedContext('signed-in-session'),
    ]) {
      const db = context.firestore()
      for (const [root, ...segments] of privatePaths) {
        await assertFails(getDoc(doc(db, root, ...segments)))
        await assertFails(getDocs(collection(db, root, ...segments.slice(0, -1))))
        await assertFails(setDoc(doc(db, root, ...segments), { exists: false }))
      }
      await assertFails(getDocs(collectionGroup(db, 'personas')))
      await assertFails(getDocs(collectionGroup(db, 'aportaciones')))
    }
  })

  it('bloquea lecturas V4 sin autenticación', async () => {
    const firestore = environment.unauthenticatedContext().firestore()
    await assertFails(getDoc(doc(firestore, 'grupos_v4', 'general')))
  })

  it('no abre aportaciones ni gastos financieros V4 a clientes anónimos', async () => {
    const firestore = environment.authenticatedContext('anonymous-session', { firebase: { sign_in_provider: 'anonymous' } }).firestore()
    await assertFails(setDoc(doc(firestore, 'grupos_v4', 'general', 'aportaciones', 'cash-1'), v4Contribution))
    await assertFails(setDoc(doc(firestore, 'grupos_v4', 'general', 'gastos', 'expense-1'), v4Expense))
  })

  it('bloquea operaciones administrativas, borrados y restauración V4 desde el cliente', async () => {
    const firestore = environment.authenticatedContext('anonymous-session', { firebase: { sign_in_provider: 'anonymous' } }).firestore()
    await assertFails(setDoc(doc(firestore, 'grupos_v4', 'nuevo'), { ...v4Group, id: 'nuevo' }))
    await assertFails(setDoc(doc(firestore, 'grupos_v4', 'general', 'personas', 'pepe'), v4Person))
    await assertFails(deleteDoc(doc(firestore, 'grupos_v4', 'general', 'gastos', 'expense-1')))
  })

  it('separa la política V4 de V3 sin alterar la compatibilidad histórica de V3', async () => {
    const firestore = environment.authenticatedContext('legacy-user').firestore()
    await assertSucceeds(setDoc(doc(firestore, 'grupos', 'v3-legacy'), { legacy: true }))
    await assertFails(setDoc(doc(firestore, 'grupos_v4', 'general', 'aportaciones', 'cash-1'), v4Contribution))
    expect(v4Contribution.groupId).toBe('general')
  })
})

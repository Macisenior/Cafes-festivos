import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { initializeTestEnvironment, type RulesTestEnvironment } from '@firebase/rules-unit-testing'
import { deleteApp, initializeApp, type FirebaseApp } from 'firebase/app'
import { connectAuthEmulator, getAuth, signInAnonymously } from 'firebase/auth'
import { collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, setDoc, type Firestore } from 'firebase/firestore'
import { connectFunctionsEmulator, getFunctions, httpsCallable, type Functions } from 'firebase/functions'
import { V4_FUNCTIONS_REGION } from '../../src/config/firebase-functions'
import {
  BODEGUICA_COLLECTION, BODEGUICA_CONSUMPTIONS_COLLECTION, BODEGUICA_PURCHASES_COLLECTION,
  type BodeguicaConsumption, type BodeguicaGroup, type BodeguicaPurchase,
} from '../../src/domain/bodeguica'
import { FirestoreV4BackupService } from '../../src/infrastructure/firestore/firestore-v4-backup-service'
import { FirestoreV4GlobalWalletReadService } from '../../src/infrastructure/firestore/firestore-v4-global-wallet-read-service'
import { FirestoreV4GroupReadService } from '../../src/infrastructure/firestore/firestore-v4-group-read-service'

import { BODEGUICA_CHECKPOINT_COLLECTION, type BodeguicaAudit, type BodeguicaBackup, type BodeguicaRestorePreview } from '../../src/domain/bodeguica-administration'
import { createBodeguicaStatement, createBodeguicaSummary } from '../../src/domain/bodeguica-report'

const projectId = 'demo-no-project'
const groupId = 'bodeguica-ficticia'
const classicId = 'clasico-ficticio'
const personId = 'ana'
const date = '2026-08-10'
const operationalPin = 'local-operational-test-pin'
const administrationPin = 'local-administration-test-pin'
const group: BodeguicaGroup = { id: groupId, mode: 'bodeguica', name: 'Bodeguica ficticia', isMainGroup: false, siteOptions: [] }
const purchase: BodeguicaPurchase = { id: 'compra-1', groupId, date, concept: 'Carne', originalAmountInCents: 10000, consumedAmountInCents: 8000 }
const consumption: BodeguicaConsumption = {
  id: 'sesion-1', groupId, date, lines: [{ purchaseId: purchase.id, amountInCents: 8000 }],
  participantIds: [personId], allocations: [{ personId, amountInCents: 8000 }],
}
const person = { id: personId, groupId, name: 'Ana', phone: '', isActive: true }
const advance = { id: 'aportacion-1', groupId, personId, amountInCents: 15000, date, source: 'user' }

function purchaseRef(db: Firestore) {
  return doc(db, BODEGUICA_COLLECTION, groupId, BODEGUICA_PURCHASES_COLLECTION, purchase.id)
}

function consumptionRef(db: Firestore) {
  return doc(db, BODEGUICA_COLLECTION, groupId, BODEGUICA_CONSUMPTIONS_COLLECTION, consumption.id)
}

const describeWithEmulator = process.env.FIREBASE_EMULATOR_HUB ? describe : describe.skip
describeWithEmulator('Fase 1 de Bodeguica en el emulador', () => {
  let app: FirebaseApp
  let firestore: Firestore
  let functions: Functions
  let rules: RulesTestEnvironment

  beforeAll(async () => {
    rules = await initializeTestEnvironment({ projectId })
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      await Promise.all([
        setDoc(doc(db, 'grupos_v4', groupId), group),
        setDoc(doc(db, 'grupos_v4', groupId, 'personas', personId), person),
        setDoc(doc(db, 'grupos_v4', groupId, 'aportaciones', advance.id), advance),
        setDoc(purchaseRef(db), purchase),
        setDoc(consumptionRef(db), consumption),
        setDoc(doc(db, 'grupos_v4', classicId), { id: classicId, name: 'Clásico ficticio', isMainGroup: false, siteOptions: [] }),
        setDoc(doc(db, 'grupos_v4', classicId, 'personas', personId), { ...person, groupId: classicId }),
      ])
    })
    app = initializeApp({ apiKey: 'test', authDomain: 'test.local', projectId }, 'bodeguica-emulator-test')
    const auth = getAuth(app)
    connectAuthEmulator(auth, `http://${process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099'}`, { disableWarnings: true })
    firestore = getFirestore(app)
    const [firestoreHost, firestorePort] = (process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8080').split(':')
    connectFirestoreEmulator(firestore, firestoreHost, Number(firestorePort))
    functions = getFunctions(app, V4_FUNCTIONS_REGION)
    const [host, port] = (process.env.FIREBASE_FUNCTIONS_EMULATOR_HOST ?? '127.0.0.1:5001').split(':')
    connectFunctionsEmulator(functions, host, Number(port))
    await signInAnonymously(auth)
  })

  afterAll(async () => { await rules?.cleanup(); if (app) await deleteApp(app) })

  it('conserva una compra y su consumo enlazados en el espacio reservado, cerrado al cliente habitual', async () => {
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      expect((await getDoc(purchaseRef(db))).data()).toEqual(purchase)
      expect((await getDoc(consumptionRef(db))).data()).toEqual(consumption)
    })
    await expect(getDoc(purchaseRef(firestore))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(setDoc(consumptionRef(firestore), consumption)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('bloquea aportaciones y gastos clásicos en Bodeguica, y los conserva en un grupo sin modalidad', async () => {
    const contribute = httpsCallable(functions, 'createContributionV4')
    const spend = httpsCallable(functions, 'createExpenseV4')
    const contributionInput = { id: 'aportacion-clasica', personId, amountInCents: 1000, date }
    const expenseInput = { id: 'gasto-clasico', date, siteName: 'Bar', concept: 'Café', totalInCents: 100, participantIds: [personId], distribution: { mode: 'igual' } }
    const rejected = { code: 'functions/invalid-argument', message: expect.stringContaining('grupos clásicos') }
    await expect(contribute({ pin: operationalPin, input: { ...contributionInput, groupId } })).rejects.toMatchObject(rejected)
    await expect(spend({ pin: operationalPin, input: { ...expenseInput, groupId } })).rejects.toMatchObject(rejected)
    await expect(contribute({ pin: operationalPin, input: { ...contributionInput, groupId: classicId } })).resolves.toMatchObject({ data: { amountInCents: 1000 } })
    await expect(spend({ pin: operationalPin, input: { ...expenseInput, groupId: classicId } })).resolves.toMatchObject({ data: { allocations: [{ personId, amountInCents: 100 }] } })
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      expect((await getDoc(doc(db, 'grupos_v4', groupId, 'aportaciones', contributionInput.id))).exists()).toBe(false)
      expect((await getDoc(doc(db, 'grupos_v4', groupId, 'gastos', expenseInput.id))).exists()).toBe(false)
    })
  })

  it('rechaza la administración y el mantenimiento clásicos sin cambiar datos de Bodeguica', async () => {
    const admin = httpsCallable(functions, 'administrationV4')
    const preview = httpsCallable(functions, 'previewV3BackupReplacementV4')
    const replace = httpsCallable(functions, 'replaceV3BackupGroupV4')
    const rejected = { code: 'functions/invalid-argument', message: expect.stringContaining('grupos clásicos') }
    for (const [action, payload] of [
      ['editGroupName', { name: 'Otro nombre' }],
      ['deleteEmptyGroup', { activeGroupId: classicId }],
      ['deletePerson', { personId }],
      ['editContribution', { edition: { id: advance.id, amountInCents: 1, date } }],
      ['deleteContribution', { contributionId: advance.id }],
      ['editExpense', { expenseId: 'ausente' }],
      ['deleteExpense', { expenseId: 'ausente' }],
    ] as const) {
      await expect(admin({ pin: administrationPin, action, groupId, payload })).rejects.toMatchObject(rejected)
    }
    const request = { pin: administrationPin, targetGroupId: groupId, sourceGroupId: groupId }
    await expect(preview(request)).rejects.toMatchObject(rejected)
    await expect(replace({ ...request, confirmationFingerprint: 'ficticia' })).rejects.toMatchObject(rejected)
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      expect((await getDoc(doc(db, 'grupos_v4', groupId))).data()).toEqual(group)
      expect((await getDoc(doc(db, 'grupos_v4', groupId, 'personas', personId))).data()).toEqual(person)
      expect((await getDoc(doc(db, 'grupos_v4', groupId, 'aportaciones', advance.id))).data()).toEqual(advance)
      expect((await getDocs(collection(db, 'grupos_v4', groupId, 'gastos'))).empty).toBe(true)
    })
  })

  it('excluye Bodeguica del monedero clásico e impide una exportación global incompleta', async () => {
    const reader = new FirestoreV4GroupReadService(firestore)
    const wallet = await new FirestoreV4GlobalWalletReadService(reader).readCurrentWallet()
    expect(wallet.groups.map(({ id }) => id)).toContain(classicId)
    expect(wallet.groups.map(({ id }) => id)).not.toContain(groupId)
    await expect(reader.readGroup(groupId)).rejects.toThrow('grupos clásicos')
    const backup = new FirestoreV4BackupService(reader, { replaceAll: async () => {} })
    await expect(backup.createBackup('2026-08-10T00:00:00.000Z')).rejects.toThrow('grupos clásicos')
    const classicBackup = new FirestoreV4BackupService({
      listAvailableGroups: () => reader.listClassicGroups(),
      readGroup: (id) => reader.readGroup(id),
    }, { replaceAll: async () => {} })
    const exported = await classicBackup.createBackup('2026-08-10T00:00:00.000Z')
    expect(exported.groups.map((item) => item.group.id)).toContain(classicId)
    expect(exported.groups.map((item) => item.group.id)).not.toContain(groupId)
  })

  async function seedOperationalGroup(id: string) {
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      await setDoc(doc(db, 'grupos_v4', id), { ...group, id })
      await Promise.all(['ana', 'bea', 'carlos', 'dani', 'inactiva'].map((member) =>
        setDoc(doc(db, 'grupos_v4', id, 'personas', member), {
          ...person, id: member, groupId: id, isActive: member !== 'inactiva',
        }),
      ))
    })
    const endpoint = httpsCallable(functions, 'bodeguicaV4')
    return (action: string, input: unknown = null) => endpoint({ pin: operationalPin, groupId: id, action, input })
  }

  it('registra aportaciones, compra y consumo por separado y reparte exactamente los céntimos', async () => {
    const id = 'bodeguica-reparto'
    const send = await seedOperationalGroup(id)
    const advance = { id: 'adelanto', date, personId: 'ana', amountInCents: 15000 }
    const meat = { id: 'carne', date, concept: 'Carne', originalAmountInCents: 10000 }
    const unsupported = httpsCallable(functions, 'bodeguicaV4')
    await expect(unsupported({ pin: 'incorrecto', groupId: id, action: 'read' })).rejects.toMatchObject({ code: 'functions/permission-denied' })
    await expect(unsupported({ pin: operationalPin, groupId: classicId, action: 'read' })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(send('purchase', meat)).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(send('contribute', advance)).resolves.toMatchObject({ data: { amountInCents: 15000, personId: 'ana' } })
    await expect(send('contribute', advance)).resolves.toMatchObject({ data: { amountInCents: 15000 } })
    await expect(send('contribute', { ...advance, amountInCents: 16000 })).rejects.toMatchObject({ code: 'functions/already-exists' })
    await expect(send('purchase', meat)).resolves.toMatchObject({ data: { originalAmountInCents: 10000, consumedAmountInCents: 0 } })
    await send('purchase', meat)

    const session = { id: 'dia-1', date, participantIds: ['dani', 'bea', 'ana', 'carlos'], lines: [{ purchaseId: 'carne', amountInCents: 8001 }] }
    const allocations = [
      { personId: 'ana', amountInCents: 2001 }, { personId: 'bea', amountInCents: 2000 },
      { personId: 'carlos', amountInCents: 2000 }, { personId: 'dani', amountInCents: 2000 },
    ]
    await expect(send('consume', session)).resolves.toMatchObject({ data: { allocations } })
    await expect(send('consume', { ...session, participantIds: [...session.participantIds].reverse() })).resolves.toMatchObject({ data: { allocations } })
    await expect(send('consume', { ...session, lines: [{ purchaseId: 'carne', amountInCents: 8000 }] }))
      .rejects.toMatchObject({ code: 'functions/already-exists' })
    await expect(send('consume', { ...session, id: 'exceso', lines: [{ purchaseId: 'carne', amountInCents: 2000 }] }))
      .rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(send('read')).resolves.toMatchObject({
      data: { cashInCents: 5000, purchases: [{ ...meat, consumedAmountInCents: 8001 }] },
    })
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      expect((await getDocs(collection(db, BODEGUICA_COLLECTION, id, BODEGUICA_CONSUMPTIONS_COLLECTION))).size).toBe(1)
      expect((await getDocs(collection(db, 'grupos_v4', id, 'aportaciones'))).size).toBe(1)
      expect((await getDocs(collection(db, 'grupos_v4', id, 'gastos'))).empty).toBe(true)
    })
  })

  it('rechaza una sesión completa si una línea es inválida y no permite personas repetidas o inactivas', async () => {
    const id = 'bodeguica-validaciones'
    const send = await seedOperationalGroup(id)
    await send('contribute', { id: 'aporte', date, personId: 'ana', amountInCents: 200 })
    for (const purchaseId of ['uno', 'dos']) {
      await send('purchase', { id: purchaseId, date, concept: purchaseId, originalAmountInCents: 100 })
    }
    const line = { purchaseId: 'uno', amountInCents: 50 }
    const session = { id: 'no-registrada', date, participantIds: ['ana'], lines: [line] }
    await expect(send('consume', { ...session, lines: [line, { purchaseId: 'dos', amountInCents: 101 }] }))
      .rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(send('consume', { ...session, lines: [line, line] })).rejects.toMatchObject({ code: 'functions/invalid-argument' })
    await expect(send('consume', { ...session, participantIds: ['ana', 'ana'] })).rejects.toMatchObject({ code: 'functions/invalid-argument' })
    await expect(send('consume', { ...session, participantIds: ['inactiva'] })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(send('consume', { ...session, lines: [{ purchaseId: 'carne', amountInCents: 1 }] }))
      .rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(send('read')).resolves.toMatchObject({
      data: { cashInCents: 0, purchases: [{ consumedAmountInCents: 0 }, { consumedAmountInCents: 0 }] },
    })
    await expect(send('consume', { ...session, lines: [line, { purchaseId: 'dos', amountInCents: 50 }] }))
      .resolves.toMatchObject({ data: { allocations: [{ personId: 'ana', amountInCents: 100 }] } })
  })

  it('serializa compras y consumos simultáneos sin exceder la caja ni el pendiente', async () => {
    const id = 'bodeguica-concurrente'
    const send = await seedOperationalGroup(id)
    await send('contribute', { id: 'aporte', date, personId: 'ana', amountInCents: 10000 })

    const purchases = await Promise.allSettled(['compra-a', 'compra-b'].map((purchaseId) =>
      send('purchase', { id: purchaseId, date, concept: purchaseId, originalAmountInCents: 8000 }),
    ))
    expect(purchases.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    for (const outcome of purchases) {
      if (outcome.status === 'rejected') expect(outcome.reason).toMatchObject({ code: 'functions/failed-precondition' })
    }
    const acceptedId = purchases[0].status === 'fulfilled' ? 'compra-a' : 'compra-b'

    const session = { id: 'misma-sesion', date, participantIds: ['ana'], lines: [{ purchaseId: acceptedId, amountInCents: 1000 }] }
    const repeats = await Promise.all([send('consume', session), send('consume', session)])
    expect(repeats[0].data).toEqual(repeats[1].data)
    const uses = await Promise.allSettled(['consumo-a', 'consumo-b'].map((sessionId) =>
      send('consume', { ...session, id: sessionId, lines: [{ purchaseId: acceptedId, amountInCents: 5000 }] }),
    ))
    expect(uses.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected'])
    for (const outcome of uses) {
      if (outcome.status === 'rejected') expect(outcome.reason).toMatchObject({ code: 'functions/failed-precondition' })
    }
    await expect(send('read')).resolves.toMatchObject({
      data: { cashInCents: 2000, purchases: [{ id: acceptedId, originalAmountInCents: 8000, consumedAmountInCents: 6000 }] },
    })
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      expect((await getDocs(collection(db, BODEGUICA_COLLECTION, id, BODEGUICA_CONSUMPTIONS_COLLECTION))).size).toBe(2)
    })
  })


  it('sirve información protegida de Bodeguica sin sumar su caja al monedero clásico', async () => {
    const endpoint = httpsCallable(functions, 'bodeguicaV4')
    const request = { pin: operationalPin, action: 'information', groupId }
    await expect(endpoint({ action: request.action, groupId })).rejects.toMatchObject({ code: 'functions/permission-denied' })
    const response = await endpoint(request)
    await expect(getDoc(doc(firestore, 'grupos_v4', groupId, 'personas', personId)))
      .rejects.toMatchObject({ code: 'permission-denied' })
    await expect(getDocs(collection(firestore, 'grupos_v4', groupId, 'aportaciones')))
      .rejects.toMatchObject({ code: 'permission-denied' })
    expect(response.data).toMatchObject({
      people: [{ id: personId, name: 'Ana', isActive: true }],
      contributions: [advance],
      purchases: [purchase],
      consumptions: [consumption],
    })
    expect(response.data).not.toHaveProperty('people.0.phone')
    await expect(endpoint({ ...request, pin: 'incorrecto' })).rejects.toMatchObject({ code: 'functions/permission-denied' })
    await expect(endpoint({ ...request, groupId: classicId })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    const reader = new FirestoreV4GroupReadService(firestore)
    const wallet = await new FirestoreV4GlobalWalletReadService(reader).readCurrentWallet()
    expect(wallet.groups.map(({ id }) => id)).not.toContain(groupId)
    expect(wallet.financialView.globalBalance.availableInCents).toBe(
      wallet.entities.reduce((total, item) => total + item.contributions.reduce((sum, contribution) => sum + contribution.amountInCents, 0)
        - item.expenses.reduce((sum, expense) => sum + expense.totalInCents, 0), 0),
    )
  })


  async function seedAdministrationGroup(id: string) {
    const operation = await seedOperationalGroup(id)
    const endpoint = httpsCallable(functions, 'bodeguicaAdministrationV4')
    const admin = <T>(action: string, extra: Record<string, unknown> = {}) =>
      endpoint({ pin: administrationPin, groupId: id, action, ...extra }).then(({ data }) => data as T)
    await operation('contribute', { id: 'aporte', date, personId: 'ana', amountInCents: 15000 })
    await operation('purchase', { id: 'carne', date, concept: 'Carne', originalAmountInCents: 10000 })
    await operation('purchase', { id: 'pan', date, concept: 'Pan', originalAmountInCents: 3000 })
    await operation('consume', {
      id: 'sesion', date, participantIds: ['ana', 'bea'], lines: [{ purchaseId: 'carne', amountInCents: 8000 }],
    })
    return { operation, admin }
  }

  it('limita el catálogo y las altas al PIN administrativo, sin copiar datos financieros ni modificar el origen', async () => {
    const target = 'bodeguica-altas'
    await seedOperationalGroup(target)
    const endpoint = httpsCallable(functions, 'bodeguicaAdministrationV4')
    const reader = new FirestoreV4GroupReadService(firestore)
    const classicBefore = await reader.readGroup(classicId)
    const input = { sourceGroupId: classicId, personId }
    const add = { groupId: target, action: 'addExistingPerson', input }
    await expect(endpoint(add)).rejects.toMatchObject({ code: 'functions/permission-denied' })
    await expect(endpoint({ ...add, pin: operationalPin })).rejects.toMatchObject({ code: 'functions/permission-denied' })
    const list = { groupId: target, action: 'listPersonCandidates' }
    await expect(endpoint(list)).rejects.toMatchObject({ code: 'functions/permission-denied' })
    await expect(endpoint({ ...list, pin: administrationPin, groupId: classicId })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(endpoint({ ...add, pin: administrationPin, input: { ...input, sourceGroupId: groupId, personId: 'no-pertenece-al-destino' } }))
      .rejects.toMatchObject({ code: 'functions/invalid-argument' })

    const sourceId = 'carmen'
    await rules.withSecurityRulesDisabled(async (context) => {
      const db = context.firestore()
      await setDoc(doc(db, 'grupos_v4', classicId, 'personas', sourceId), {
        id: sourceId, groupId: classicId, name: 'Carmen ficticia', phone: '123', isActive: true,
      })
      await setDoc(doc(db, 'grupos_v4', classicId, 'aportaciones', 'aporte-carmen'), {
        ...advance, id: 'aporte-carmen', groupId: classicId, personId: sourceId,
      })
    })
    const originWithCandidate = await reader.readGroup(classicId)
    const candidates = await endpoint({ ...list, pin: administrationPin })
    expect(candidates.data).toContainEqual({ sourceGroupId: classicId, sourceGroupName: classicBefore.group.name, personId: sourceId, name: 'Carmen ficticia' })
    expect(candidates.data).not.toContainEqual(expect.objectContaining({ personId }))
    const candidate = { ...add, pin: administrationPin, input: { ...input, personId: sourceId } }
    await expect(endpoint(candidate)).resolves.toMatchObject({
      data: { id: sourceId, groupId: target, name: 'Carmen ficticia', phone: '123', isActive: true },
    })
    await expect(endpoint(candidate)).rejects.toMatchObject({ code: 'functions/already-exists' })
    const remaining = await endpoint({ ...list, pin: administrationPin })
    expect(remaining.data).not.toContainEqual(expect.objectContaining({ personId: sourceId }))
    const created = { groupId: target, pin: administrationPin, action: 'createPerson', input: { personId: 'nueva', name: '  Nueva  ', phone: '' } }
    await expect(endpoint(created)).resolves.toMatchObject({ data: { id: 'nueva', groupId: target, name: 'Nueva', isActive: true } })
    await expect(endpoint({ ...created, groupId: classicId })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(endpoint({ ...created, input: { ...created.input, personId: 'sin-nombre', name: ' ' } })).rejects.toMatchObject({ code: 'functions/invalid-argument' })
    const snapshot = (await endpoint({ groupId: target, pin: administrationPin, action: 'export' })).data as BodeguicaBackup
    expect(snapshot.contributions).toEqual([])
    expect(createBodeguicaSummary(snapshot).balances).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: sourceId, balanceInCents: 0 }), expect.objectContaining({ id: 'nueva', balanceInCents: 0 }),
    ]))
    expect(await reader.readGroup(classicId)).toEqual(originWithCandidate)
    await expect(getDoc(doc(firestore, 'grupos_v4', target, 'personas', sourceId))).rejects.toMatchObject({ code: 'permission-denied' })
    await expect(setDoc(doc(firestore, 'grupos_v4', target, 'personas', sourceId), person)).rejects.toMatchObject({ code: 'permission-denied' })
  })

  it('edita, desactiva y reactiva conservando el saldo, las asignaciones y el extracto', async () => {
    const id = 'bodeguica-gestion-personas'
    const { admin, operation } = await seedAdministrationGroup(id)
    const before = await admin<BodeguicaBackup>('export')
    const statement = (snapshot: BodeguicaBackup) => createBodeguicaStatement(snapshot, personId, { from: '', to: '' })
    await expect(admin('editPerson', { input: { personId, name: 'Ana renovada', phone: ' 456 ' } }))
      .resolves.toMatchObject({ id: personId, groupId: id, name: 'Ana renovada', phone: '456', isActive: true })
    await expect(admin('deactivatePerson', { input: { personId } })).resolves.toMatchObject({ isActive: false })
    const inactive = await admin<BodeguicaBackup>('export')
    expect(inactive.contributions).toEqual(before.contributions)
    expect(inactive.purchases).toEqual(before.purchases)
    expect(inactive.consumptions).toEqual(before.consumptions)
    expect(statement(inactive)).toEqual(statement(before))
    expect(createBodeguicaSummary(inactive).balances).toContainEqual(expect.objectContaining({
      id: personId, name: 'Ana renovada', isActive: false, balanceInCents: 11000,
    }))
    expect((await operation('read')).data).toMatchObject({ people: expect.not.arrayContaining([expect.objectContaining({ id: personId })]) })
    await expect(operation('contribute', { id: 'intento-inactiva', date, personId, amountInCents: 100 })).rejects.toMatchObject({ code: 'functions/invalid-argument' })
    await expect(operation('consume', {
      id: 'intento-inactiva', date, participantIds: [personId], lines: [{ purchaseId: 'pan', amountInCents: 1 }],
    })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(admin('reactivatePerson', { input: { personId } })).resolves.toMatchObject({ id: personId, isActive: true })
    await expect(admin('editPerson', { input: { personId: 'ausente', name: 'No existe', phone: '' } })).rejects.toMatchObject({ code: 'functions/not-found' })
    expect((await operation('read')).data).toMatchObject({ people: expect.arrayContaining([expect.objectContaining({ id: personId })]) })
    const activeAgain = await admin<BodeguicaBackup>('export')
    expect(statement(activeAgain)).toEqual(statement(before))
    expect(activeAgain).toMatchObject({ contributions: before.contributions, purchases: before.purchases, consumptions: before.consumptions })
  })

  it('solo corrige aportaciones con PIN administrativo y conserva los valores y la revisión en las copias', async () => {
    const id = 'bodeguica-aportacion-corregida'
    const { admin, operation } = await seedAdministrationGroup(id)
    const endpoint = httpsCallable(functions, 'bodeguicaAdministrationV4')
    const before = await admin<BodeguicaBackup>('export')
    const classicReader = new FirestoreV4GroupReadService(firestore)
    const classicBefore = await classicReader.readGroup(classicId)
    const input = {
      id: 'aporte', operationId: 'revision-aporte', expectedRevision: null, reason: 'Ingreso atribuido a otra persona',
      personId: 'bea', date: '2026-08-09', amountInCents: 14000,
    }
    const request = { groupId: id, action: 'correctContribution', input }
    await expect(endpoint(request)).rejects.toMatchObject({ code: 'functions/permission-denied' })
    await expect(endpoint({ ...request, pin: operationalPin })).rejects.toMatchObject({ code: 'functions/permission-denied' })
    await expect(endpoint({ ...request, pin: administrationPin, groupId: classicId })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(admin('correctContribution', { input: { ...input, reason: ' ' } })).rejects.toMatchObject({ code: 'functions/invalid-argument' })
    await expect(admin('correctContribution', { input: { ...input, personId: 'inactiva' } })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    await expect(admin('correctContribution', { input: { ...input, personId: 'ausente' } })).rejects.toMatchObject({ code: 'functions/failed-precondition' })

    const changed = await admin<BodeguicaAudit>('correctContribution', { input })
    expect(changed).toMatchObject({
      kind: 'contribution', reason: input.reason, actorUid: getAuth(app).currentUser?.uid,
      before: { id: 'aporte', personId: 'ana', date, amountInCents: 15000 },
      after: { id: 'aporte', personId: 'bea', date: input.date, amountInCents: 14000, revision: input.operationId },
    })
    await expect(admin('correctContribution', { input })).resolves.toEqual(changed)
    await expect(admin('correctContribution', { input: { ...input, amountInCents: 14500 } })).rejects.toMatchObject({ code: 'functions/already-exists' })
    await expect(admin('correctContribution', { input: { ...input, operationId: 'obsoleta' } })).rejects.toMatchObject({ code: 'functions/failed-precondition' })

    const corrected = await admin<BodeguicaBackup>('export')
    expect(corrected.audit).toEqual([changed])
    expect(corrected.contributions).toEqual([expect.objectContaining({ id: 'aporte', personId: 'bea', revision: input.operationId })])
    expect(corrected.purchases).toEqual(before.purchases)
    expect(corrected.consumptions).toEqual(before.consumptions)
    expect(createBodeguicaSummary(corrected)).toMatchObject({
      cashInCents: 1000, reconciled: true, balances: expect.arrayContaining([
        expect.objectContaining({ id: 'ana', balanceInCents: -4000 }),
        expect.objectContaining({ id: 'bea', balanceInCents: 10000 }),
      ]),
    })
    expect(createBodeguicaStatement(corrected, 'bea', { from: '', to: '' })).toMatchObject({
      closingInCents: 10000, entries: [expect.objectContaining({ date: input.date, amountInCents: 14000 }), expect.objectContaining({ amountInCents: -4000 })],
    })
    await expect(operation('read')).resolves.toMatchObject({ data: { cashInCents: 1000 } })
    const preview = await admin<BodeguicaRestorePreview>('previewRestore', { backup: corrected })
    expect(preview.after.cashInCents).toBe(1000)
    await admin('restore', { backup: corrected, token: preview.token, operationId: 'restaurar-aporte-corregido' })
    expect((await admin<BodeguicaBackup>('export')).contributions).toEqual(corrected.contributions)
    expect(await classicReader.readGroup(classicId)).toEqual(classicBefore)
  })

  it('rechaza una caja negativa en una fecha anterior aunque sobre dinero al final', async () => {
    const id = 'bodeguica-caja-historica'
    const { admin, operation } = await seedAdministrationGroup(id)
    await operation('contribute', { id: 'aporte-posterior', personId: 'bea', date: '2026-08-12', amountInCents: 20000 })
    const before = await admin<BodeguicaBackup>('export')
    const input = {
      id: 'aporte', operationId: 'revision-caja', expectedRevision: null, reason: 'Rectificar justificante',
      personId: 'ana', date, amountInCents: 12500,
    }
    for (const change of [{}, { date: '2026-08-11', amountInCents: 15000 }]) {
      await expect(admin('correctContribution', { input: { ...input, ...change } })).rejects.toMatchObject({
        code: 'functions/failed-precondition', message: expect.stringContaining(date),
      })
    }
    await expect(admin('correctContribution', { input: { ...input, amountInCents: 0 } })).rejects.toMatchObject({ code: 'functions/invalid-argument' })
    const unchanged = await admin<BodeguicaBackup>('export')
    expect(unchanged).toEqual({ ...before, generatedAt: unchanged.generatedAt })
    await expect(operation('read')).resolves.toMatchObject({ data: { cashInCents: 22000 } })

    // Closing a day at exactly zero is valid, including payments and income on the same date.
    await expect(admin('correctContribution', { input: { ...input, amountInCents: 13000 } })).resolves.toMatchObject({ kind: 'contribution' })
    await expect(operation('read')).resolves.toMatchObject({ data: { cashInCents: 20000 } })
  })

  it('corrige compras y consumos con auditoría y conserva las invariantes y las revisiones', async () => {
    const id = 'bodeguica-correcciones'
    const { admin, operation } = await seedAdministrationGroup(id)
    const edit = { id: 'carne', operationId: 'revision-compra', expectedRevision: null, reason: 'Factura rectificada', date, concept: 'Carne corregida', originalAmountInCents: 9000 }
    const failed = { code: 'functions/failed-precondition' }
    await expect(admin('correctPurchase', { input: { ...edit, originalAmountInCents: 7900 } })).rejects.toMatchObject(failed)
    await expect(admin('correctPurchase', { input: { ...edit, originalAmountInCents: 13000 } })).rejects.toMatchObject(failed)
    await expect(admin('correctPurchase', { input: { ...edit, date: '2026-08-11' } })).rejects.toMatchObject(failed)
    const update = await admin<BodeguicaAudit>('correctPurchase', { input: edit })
    expect(update).toMatchObject({
      kind: 'purchase', reason: edit.reason, actorUid: getAuth(app).currentUser?.uid,
      before: { originalAmountInCents: 10000 }, after: { originalAmountInCents: 9000, consumedAmountInCents: 8000 },
    })
    await expect(admin('correctPurchase', { input: edit })).resolves.toEqual(update)
    await expect(admin('correctPurchase', { input: { ...edit, operationId: 'obsoleta', concept: 'Obsoleto' } })).rejects.toMatchObject(failed)
    await expect(admin('correctPurchase', { input: { ...edit, concept: 'Identificador reutilizado' } })).rejects
      .toMatchObject({ code: 'functions/already-exists' })

    const session = {
      id: 'sesion', operationId: 'revision-consumo', expectedRevision: null, reason: 'Revisión del consumo diario',
      date, participantIds: ['ana', 'carlos'], lines: [{ purchaseId: 'pan', amountInCents: 2000 }, { purchaseId: 'carne', amountInCents: 4001 }],
    }
    await expect(admin('correctConsumption', { input: { ...session, lines: [{ purchaseId: 'pan', amountInCents: 3500 }] } })).rejects.toMatchObject(failed)
    const correction = await admin<BodeguicaAudit>('correctConsumption', { input: session })
    expect(correction).toMatchObject({
      kind: 'consumption', before: { participantIds: ['ana', 'bea'] },
      after: { allocations: [{ personId: 'ana', amountInCents: 3001 }, { personId: 'carlos', amountInCents: 3000 }] },
    })
    await expect(admin('correctConsumption', { input: { ...session, lines: [...session.lines].reverse() } })).resolves.toEqual(correction)
    const exported = await admin<BodeguicaBackup>('export')
    expect(exported.audit.map((entry) => entry.id)).toEqual(['revision-compra', 'revision-consumo'])
    expect(createBodeguicaSummary(exported)).toMatchObject({ cashInCents: 3000, pendingInCents: 5999, totalConsumedInCents: 6001, reconciled: true })
    await expect(operation('read')).resolves.toMatchObject({ data: {
      cashInCents: 3000, purchases: [{ id: 'carne', consumedAmountInCents: 4001 }, { id: 'pan', consumedAmountInCents: 2000 }],
    } })
  })

  it('restaura solo el grupo elegido, bloquea copias no válidas y permite recuperar la copia previa', async () => {
    const id = 'bodeguica-restauracion'
    const { admin, operation } = await seedAdministrationGroup(id)
    const endpoint = httpsCallable(functions, 'bodeguicaAdministrationV4')
    await expect(endpoint({ pin: operationalPin, groupId: id, action: 'export' })).rejects.toMatchObject({ code: 'functions/permission-denied' })
    await expect(endpoint({ pin: administrationPin, groupId: classicId, action: 'export' })).rejects.toMatchObject({ code: 'functions/failed-precondition' })
    const original = await admin<BodeguicaBackup>('export')
    expect(original).toMatchObject({ version: 1, group: { id }, people: expect.any(Array), audit: [] })

    await expect(admin('previewRestore', { backup: { ...original, group: { ...original.group, id: groupId } } })).rejects
      .toMatchObject({ code: 'functions/invalid-argument' })
    await expect(admin('previewRestore', { backup: { ...original, purchases: original.purchases.slice(1) } })).rejects
      .toMatchObject({ code: 'functions/invalid-argument' })
    await expect(admin('previewRestore', { backup: {
      ...original, consumptions: original.consumptions.map((item) => ({ ...item, allocations: [{ personId: 'ana', amountInCents: 8000 }] })),
    } })).rejects.toMatchObject({ code: 'functions/invalid-argument' })

    const stale = await admin<BodeguicaRestorePreview>('previewRestore', { backup: original })
    await operation('contribute', { id: 'aporte-posterior', date, personId: 'ana', amountInCents: 1000 })
    await expect(admin('restore', { backup: original, token: stale.token, operationId: 'obsoleta' })).rejects
      .toMatchObject({ code: 'functions/failed-precondition' })
    await admin('correctPurchase', { input: {
      id: 'pan', operationId: 'cambio-posterior', expectedRevision: null, reason: 'Justificante posterior',
      date, concept: 'Pan corregido', originalAmountInCents: 2500,
    } })
    const before = await admin<BodeguicaBackup>('export')
    const otherBefore = await endpoint({ pin: administrationPin, action: 'export', groupId }).then(({ data }) => data as BodeguicaBackup)
    const readClassic = () => new FirestoreV4GroupReadService(firestore).readGroup(classicId)
    const classicBefore = await readClassic()
    const preview = await admin<BodeguicaRestorePreview>('previewRestore', { backup: original })
    expect(preview).toMatchObject({ before: { cashInCents: 3500 }, after: { cashInCents: 2000 } })
    const request = { backup: original, token: preview.token, operationId: 'recuperar-original' }
    const result = await admin<BodeguicaAudit>('restore', request)
    expect(result).toMatchObject({ kind: 'restore', id: request.operationId })
    await expect(admin('restore', request)).resolves.toEqual(result)
    const restored = await admin<BodeguicaBackup>('export')
    expect(restored.people).toEqual(original.people)
    expect(restored.contributions).toEqual(original.contributions)
    expect(restored.purchases).toEqual(original.purchases)
    expect(restored.consumptions).toEqual(original.consumptions)
    expect(restored.audit.map((entry) => entry.id)).toEqual(['cambio-posterior', 'recuperar-original'])
    await expect(operation('read')).resolves.toMatchObject({ data: { cashInCents: 2000 } })

    const checkpoint = await admin<BodeguicaBackup>('checkpoint', { operationId: request.operationId })
    expect(checkpoint.contributions).toEqual(before.contributions)
    expect(checkpoint.purchases).toEqual(before.purchases)
    const undo = await admin<BodeguicaRestorePreview>('previewRestore', { backup: checkpoint })
    await admin('restore', { backup: checkpoint, token: undo.token, operationId: 'recuperar-estado-previo' })
    await expect(operation('read')).resolves.toMatchObject({ data: { cashInCents: 3500 } })
    const otherAfter = await endpoint({ pin: administrationPin, action: 'export', groupId }).then(({ data }) => data as BodeguicaBackup)
    expect(otherAfter).toEqual({ ...otherBefore, generatedAt: otherAfter.generatedAt })
    expect(await readClassic()).toEqual(classicBefore)

    await expect(getDoc(doc(firestore, BODEGUICA_COLLECTION, id, BODEGUICA_CHECKPOINT_COLLECTION, request.operationId)))
      .rejects.toMatchObject({ code: 'permission-denied' })
  })

})

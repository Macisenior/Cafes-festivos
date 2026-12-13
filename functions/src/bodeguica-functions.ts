import { assertOperationalAccess } from './operational-passkeys'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, type DocumentReference, type Transaction } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { V4_FUNCTIONS_REGION } from '../../src/config/firebase-functions'
import {
  BODEGUICA_COLLECTION, BODEGUICA_CONSUMPTIONS_COLLECTION, BODEGUICA_PURCHASES_COLLECTION,
  remainingPurchaseInCents, type BodeguicaCashTotals, type BodeguicaConsumption,
  type BodeguicaInformationState, type BodeguicaOperationalState, type BodeguicaPurchase,
} from '../../src/domain/bodeguica'
import { addCashContribution, ContributionDomainError } from '../../src/domain/contributions'
import type { Contribution, Person } from '../../src/domain/entities'
import { calculateEqualAllocations } from '../../src/domain/financial-engine'
import { OperationalAuthorizationError, OperationalRequestError } from './operational-commands'

import { add, cents, conflict, consumeLines, date, id, invalid, participantIds, record, text } from './bodeguica-validation'

if (getApps().length === 0) initializeApp()
const firestore = getFirestore()
const operationalPin = defineSecret('V4_OPERATIONAL_PIN')

export async function cashTotals(transaction: Transaction, group: DocumentReference, root: DocumentReference): Promise<BodeguicaCashTotals> {
  const snapshot = await transaction.get(root)
  if (snapshot.exists) {
    const totals = snapshot.data() as BodeguicaCashTotals
    if (!Number.isSafeInteger(totals.totalContributedInCents) || !Number.isSafeInteger(totals.totalPurchasedInCents) ||
        totals.totalPurchasedInCents < 0 || totals.totalContributedInCents < totals.totalPurchasedInCents) {
      conflict('La caja de Bodeguica requiere revisión.')
    }
    return totals
  }

  // Inicializa el resumen a partir de los movimientos si todavía no existe.
  const [contributions, purchases] = await Promise.all([
    transaction.get(group.collection('aportaciones')),
    transaction.get(root.collection(BODEGUICA_PURCHASES_COLLECTION)),
  ])
  const totalContributedInCents = contributions.docs.reduce((sum, doc) => add(sum, (doc.data() as Contribution).amountInCents), 0)
  const totalPurchasedInCents = purchases.docs.reduce((sum, doc) => add(sum, (doc.data() as BodeguicaPurchase).originalAmountInCents), 0)
  if (totalContributedInCents < totalPurchasedInCents) conflict('La caja de Bodeguica requiere revisión.')
  return { totalContributedInCents, totalPurchasedInCents }
}

function sameRequest<T>(existing: T, matches: boolean): T {
  if (!matches) throw new HttpsError('already-exists', 'El identificador ya corresponde a una operación distinta.')
  return existing
}

async function readOperationalState(transaction: Transaction, group: DocumentReference, root: DocumentReference): Promise<BodeguicaOperationalState> {
  const [people, purchases, cash] = await Promise.all([
    transaction.get(group.collection('personas')),
    transaction.get(root.collection(BODEGUICA_PURCHASES_COLLECTION)),
    cashTotals(transaction, group, root),
  ])
  return {
    cashInCents: cash.totalContributedInCents - cash.totalPurchasedInCents,
    people: people.docs.map((doc) => doc.data() as Person)
      .filter((person) => person.groupId === group.id && person.isActive)
      .map(({ id, name }) => ({ id, name })),
    purchases: purchases.docs.map((doc) => doc.data() as BodeguicaPurchase),
  }
}

async function readInformation(transaction: Transaction, group: DocumentReference, root: DocumentReference): Promise<BodeguicaInformationState> {
  const [people, contributions, purchases, consumptions] = await Promise.all([
    transaction.get(group.collection('personas')),
    transaction.get(group.collection('aportaciones')),
    transaction.get(root.collection(BODEGUICA_PURCHASES_COLLECTION)),
    transaction.get(root.collection(BODEGUICA_CONSUMPTIONS_COLLECTION)),
  ])
  return {
    people: people.docs.map((doc) => doc.data() as Person)
      .filter((person) => person.groupId === group.id)
      .map(({ id, name, isActive }) => ({ id, name, isActive })),
    contributions: contributions.docs.map((doc) => doc.data() as Contribution),
    purchases: purchases.docs.map((doc) => doc.data() as BodeguicaPurchase),
    consumptions: consumptions.docs.map((doc) => doc.data() as BodeguicaConsumption),
  }
}

async function contribute(transaction: Transaction, group: DocumentReference, root: DocumentReference, input: Record<string, unknown>) {
  const inputId = id(input.id, 'La aportación')
  const personId = id(input.personId, 'La persona')
  const movementDate = date(input.date)
  const amountInCents = cents(input.amountInCents)
  const reference = group.collection('aportaciones').doc(inputId)
  const existing = (await transaction.get(reference)).data() as Contribution | undefined
  if (existing) return sameRequest(existing,
    existing.source === 'user' && existing.groupId === group.id && existing.personId === personId &&
    existing.date === movementDate && existing.amountInCents === amountInCents)

  const [person, cash] = await Promise.all([
    transaction.get(group.collection('personas').doc(personId)),
    cashTotals(transaction, group, root),
  ])
  const people = person.exists ? [person.data() as Person] : []
  const contribution = addCashContribution(people, [], { id: inputId, groupId: group.id, personId, date: movementDate, amountInCents })
  transaction.create(reference, contribution)
  transaction.set(root, { ...cash, totalContributedInCents: add(cash.totalContributedInCents, amountInCents) })
  return contribution
}

async function purchase(transaction: Transaction, group: DocumentReference, root: DocumentReference, input: Record<string, unknown>) {
  const entry: BodeguicaPurchase = {
    id: id(input.id, 'La compra'), groupId: group.id, date: date(input.date), concept: text(input.concept, 'El concepto'),
    originalAmountInCents: cents(input.originalAmountInCents), consumedAmountInCents: 0,
  }
  const reference = root.collection(BODEGUICA_PURCHASES_COLLECTION).doc(entry.id)
  const existing = (await transaction.get(reference)).data() as BodeguicaPurchase | undefined
  if (existing) return sameRequest(existing,
    existing.groupId === entry.groupId && existing.date === entry.date && existing.concept === entry.concept &&
    existing.originalAmountInCents === entry.originalAmountInCents)

  const cash = await cashTotals(transaction, group, root)
  const totalPurchasedInCents = add(cash.totalPurchasedInCents, entry.originalAmountInCents)
  if (totalPurchasedInCents > cash.totalContributedInCents) conflict('La caja no cubre esta compra. Registra primero una aportación.')
  transaction.create(reference, entry)
  transaction.set(root, { ...cash, totalPurchasedInCents })
  return entry
}

async function consume(transaction: Transaction, group: DocumentReference, root: DocumentReference, input: Record<string, unknown>) {
  const sessionId = id(input.id, 'La sesión')
  const movementDate = date(input.date)
  const lines = consumeLines(input.lines)
  const people = participantIds(input.participantIds)
  const reference = root.collection(BODEGUICA_CONSUMPTIONS_COLLECTION).doc(sessionId)
  const existing = (await transaction.get(reference)).data() as BodeguicaConsumption | undefined
  if (existing) return sameRequest(existing, existing.groupId === group.id && existing.date === movementDate &&
    existing.lines.length === lines.length && existing.lines.every((line, index) =>
      line.purchaseId === lines[index].purchaseId && line.amountInCents === lines[index].amountInCents) &&
    existing.participantIds.length === people.length && existing.participantIds.every((person, index) => person === people[index]))

  const purchaseRefs = lines.map((line) => root.collection(BODEGUICA_PURCHASES_COLLECTION).doc(line.purchaseId))
  const personRefs = people.map((personId) => group.collection('personas').doc(personId))
  const [purchaseDocs, personDocs] = await Promise.all([transaction.getAll(...purchaseRefs), transaction.getAll(...personRefs)])
  personDocs.forEach((snapshot) => {
    const person = snapshot.data() as Person | undefined
    if (!person || person.id !== snapshot.id || person.groupId !== group.id || !person.isActive) {
      conflict('Todos los participantes deben estar activos y pertenecer a Bodeguica.')
    }
  })
  const purchases = purchaseDocs.map((snapshot, index) => {
    const entry = snapshot.data() as BodeguicaPurchase | undefined
    if (!entry || entry.groupId !== group.id || entry.id !== snapshot.id) conflict('Una de las compras no pertenece a esta Bodeguica.')
    if (entry.date > movementDate) conflict('El consumo no puede ser anterior a la fecha de la compra.')
    const pending = remainingPurchaseInCents(entry)
    if (!Number.isSafeInteger(pending) || pending < lines[index].amountInCents) {
      conflict(`El consumo de «${entry.concept}» supera su importe pendiente.`)
    }
    return entry
  })

  const total = lines.reduce((sum, line) => add(sum, line.amountInCents), 0)
  const session: BodeguicaConsumption = {
    id: sessionId, groupId: group.id, date: movementDate, lines, participantIds: people,
    allocations: calculateEqualAllocations(total, people),
  }
  purchases.forEach((entry, index) => transaction.update(purchaseRefs[index], {
    consumedAmountInCents: add(entry.consumedAmountInCents, lines[index].amountInCents),
  }))
  transaction.create(reference, session)
  return session
}

/** Las escrituras se validan y completan en transacciones exclusivas de la modalidad Bodeguica. */
export const bodeguicaV4 = onCall({ region: V4_FUNCTIONS_REGION, secrets: [operationalPin] }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Se requiere una sesión Firebase autenticada.')
  try {
    const command = record(request.data)
    await assertOperationalAccess(command, request.auth.uid, operationalPin.value(), request.rawRequest.get('Origin'))
    const groupId = id(command.groupId, 'El grupo')
    const group = firestore.collection('grupos_v4').doc(groupId)
    const root = firestore.collection(BODEGUICA_COLLECTION).doc(groupId)
    return await firestore.runTransaction(async (transaction) => {
      const current = await transaction.get(group)
      if (!current.exists || current.data()?.mode !== 'bodeguica') conflict('La operación requiere un grupo Bodeguica.')
      switch (command.action) {
        case 'read': return readOperationalState(transaction, group, root)
        case 'information': return readInformation(transaction, group, root)
        case 'contribute': return contribute(transaction, group, root, record(command.input))
        case 'purchase': return purchase(transaction, group, root, record(command.input))
        case 'consume': return consume(transaction, group, root, record(command.input))
        default: return invalid('La operación de Bodeguica no es válida.')
      }
    }, command.action === 'information' ? { readOnly: true } : undefined)
  } catch (reason) {
    if (reason instanceof HttpsError) throw reason
    if (reason instanceof OperationalAuthorizationError) throw new HttpsError('permission-denied', reason.message)
    if (reason instanceof ContributionDomainError || reason instanceof OperationalRequestError) invalid(reason.message)
    throw new HttpsError('internal', 'No se ha podido completar la operación de Bodeguica.')
  }
})

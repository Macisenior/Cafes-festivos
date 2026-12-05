import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, type CollectionReference, type DocumentReference, type QuerySnapshot, type Transaction } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import { V4_FUNCTIONS_REGION } from '../../src/config/firebase-functions'
import {
  BODEGUICA_COLLECTION, BODEGUICA_CONSUMPTIONS_COLLECTION, BODEGUICA_PURCHASES_COLLECTION,
  type BodeguicaConsumption, type BodeguicaGroup, type BodeguicaPurchase,
} from '../../src/domain/bodeguica'
import {
  BODEGUICA_AUDIT_COLLECTION, BODEGUICA_CHECKPOINT_COLLECTION,
  type BodeguicaAudit, type BodeguicaBackup, type BodeguicaBackupData, type BodeguicaContribution,
} from '../../src/domain/bodeguica-administration'
import type { Person } from '../../src/domain/entities'
import { calculateEqualAllocations } from '../../src/domain/financial-engine'
import { assertAdministrationPin, AdministrationAuthorizationError, AdministrationRequestError } from './administration-commands'
import { backupCash, backupCounts, exportBodeguicaBackup, fingerprint, parseBodeguicaBackup } from './bodeguica-backup'
import { listPersonCandidates, manageBodeguicaPerson } from './bodeguica-people'
import { cashTotals } from './bodeguica-functions'
import { add, cents, conflict, consumeLines, date, id, invalid, participantIds, record, text } from './bodeguica-validation'

if (getApps().length === 0) initializeApp()
const firestore = getFirestore()
const adminPin = defineSecret('V4_ADMINISTRATION_PIN')

// Reservations leave room for the group, cash, audit and checkpoint in the same commit.
const maxRestoreWrites = 400
const maxCheckpointBytes = 500_000

interface Scope {
  group: DocumentReference
  root: DocumentReference
  metadata: BodeguicaGroup
}

function auditRef(root: DocumentReference, operationId: string) {
  return root.collection(BODEGUICA_AUDIT_COLLECTION).doc(operationId)
}

function sortedRows<T extends { id: string; groupId: string }>(snapshot: QuerySnapshot, groupId: string): T[] {
  return snapshot.docs.map((doc) => {
    const row = doc.data() as T
    if (row.id !== doc.id || row.groupId !== groupId) conflict('Hay un registro cuyo identificador o grupo no coincide con su ubicación.')
    return row
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

async function capture(transaction: Transaction, { group, root, metadata }: Scope): Promise<BodeguicaBackupData> {
  const [people, contributions, purchases, consumptions, audit, classicExpenses] = await Promise.all([
    transaction.get(group.collection('personas')),
    transaction.get(group.collection('aportaciones')),
    transaction.get(root.collection(BODEGUICA_PURCHASES_COLLECTION)),
    transaction.get(root.collection(BODEGUICA_CONSUMPTIONS_COLLECTION)),
    transaction.get(root.collection(BODEGUICA_AUDIT_COLLECTION)),
    transaction.get(group.collection('gastos').limit(1)),
  ])
  if (!classicExpenses.empty) conflict('El grupo contiene gastos clásicos. Revísalos antes de exportar o restaurar.')
  return {
    group: metadata,
    people: sortedRows<Person>(people, group.id),
    contributions: sortedRows<BodeguicaContribution>(contributions, group.id),
    purchases: sortedRows<BodeguicaPurchase>(purchases, group.id),
    consumptions: sortedRows<BodeguicaConsumption>(consumptions, group.id),
    audit: sortedRows<BodeguicaAudit>(audit, group.id),
  }
}

function expectedRevision(input: Record<string, unknown>, current: { revision?: string }): void {
  const expected = input.expectedRevision === null ? null : id(input.expectedRevision, 'La revisión esperada')
  if (expected !== (current.revision ?? null)) conflict('El movimiento cambió. Actualiza la vista antes de corregirlo.')
}

function replay(existing: BodeguicaAudit, requestFingerprint: string): BodeguicaAudit {
  if (existing.requestFingerprint !== requestFingerprint) {
    throw new HttpsError('already-exists', 'El identificador ya corresponde a otra operación.')
  }
  return existing
}

function assertHistoricalCash(
  contributions: readonly BodeguicaContribution[], purchases: readonly BodeguicaPurchase[],
): void {
  // Movements have dates but no times. An undated opening precedes the dated ledger.
  const dailyChanges = new Map<string, number>()
  for (const contribution of contributions) {
    const day = contribution.date ?? ''
    dailyChanges.set(day, add(dailyChanges.get(day) ?? 0, contribution.amountInCents))
  }
  for (const purchase of purchases) {
    dailyChanges.set(purchase.date, add(dailyChanges.get(purchase.date) ?? 0, -purchase.originalAmountInCents))
  }
  let balance = 0
  for (const day of [...dailyChanges.keys()].sort()) {
    balance = add(balance, dailyChanges.get(day) ?? 0)
    if (balance < 0) {
      conflict(day ? `La corrección dejaría la caja en negativo al cierre del ${day}.`
        : 'La corrección dejaría la caja inicial en negativo.')
    }
  }
}

async function correctContribution(transaction: Transaction, scope: Scope, input: Record<string, unknown>, actorUid: string) {
  const operationId = id(input.operationId, 'La corrección')
  const targetId = id(input.id, 'La aportación')
  const change = {
    personId: id(input.personId, 'La persona'), date: date(input.date), amountInCents: cents(input.amountInCents),
  }
  const reason = text(input.reason, 'El motivo')
  const requestFingerprint = fingerprint({ kind: 'contribution', targetId, change, reason, expected: input.expectedRevision })
  const log = auditRef(scope.root, operationId)
  const existing = (await transaction.get(log)).data() as BodeguicaAudit | undefined
  if (existing) return replay(existing, requestFingerprint)

  const [contributionDocs, purchaseDocs, participant] = await Promise.all([
    transaction.get(scope.group.collection('aportaciones')),
    transaction.get(scope.root.collection(BODEGUICA_PURCHASES_COLLECTION)),
    transaction.get(scope.group.collection('personas').doc(change.personId)),
  ])
  const contributions = sortedRows<BodeguicaContribution>(contributionDocs, scope.group.id)
  const before = contributions.find((item) => item.id === targetId)
  if (!before) conflict('La aportación no existe en esta Bodeguica.')
  expectedRevision(input, before)
  const person = participant.data() as Person | undefined
  if (!person || person.id !== change.personId || person.groupId !== scope.group.id || (!person.isActive && before.personId !== person.id)) {
    conflict('La nueva persona debe estar activa y pertenecer a Bodeguica.')
  }

  const after = { ...before, ...change, revision: operationId }
  const corrected = contributions.map((item) => item.id === targetId ? after : item)
  const purchases = sortedRows<BodeguicaPurchase>(purchaseDocs, scope.group.id)
  assertHistoricalCash(corrected, purchases)
  const audit: BodeguicaAudit = {
    kind: 'contribution', id: operationId, groupId: scope.group.id, reason, actorUid,
    recordedAt: new Date().toISOString(), requestFingerprint, before, after,
  }
  transaction.set(scope.group.collection('aportaciones').doc(targetId), after)
  transaction.set(scope.root, backupCash({ contributions: corrected, purchases }))
  transaction.create(log, audit)
  return audit
}

async function correctPurchase(transaction: Transaction, scope: Scope, input: Record<string, unknown>, actorUid: string) {
  const operationId = id(input.operationId, 'La corrección')
  const targetId = id(input.id, 'La compra')
  const change = {
    date: date(input.date), concept: text(input.concept, 'El concepto'),
    originalAmountInCents: cents(input.originalAmountInCents),
  }
  const reason = text(input.reason, 'El motivo')
  const requestFingerprint = fingerprint({ kind: 'purchase', targetId, change, reason, expected: input.expectedRevision })
  const log = auditRef(scope.root, operationId)
  const existing = (await transaction.get(log)).data() as BodeguicaAudit | undefined
  if (existing) return replay(existing, requestFingerprint)
  const reference = scope.root.collection(BODEGUICA_PURCHASES_COLLECTION).doc(targetId)
  const [entry, cash] = await Promise.all([
    transaction.get(reference),
    cashTotals(transaction, scope.group, scope.root),
  ])
  const before = entry.data() as BodeguicaPurchase | undefined
  if (!before || before.id !== targetId || before.groupId !== scope.group.id) conflict('La compra no existe en esta Bodeguica.')
  expectedRevision(input, before)
  if (change.originalAmountInCents < before.consumedAmountInCents) conflict('La compra corregida no puede quedar por debajo de lo consumido.')
  const totalPurchasedInCents = add(cash.totalPurchasedInCents, change.originalAmountInCents - before.originalAmountInCents)
  if (totalPurchasedInCents > cash.totalContributedInCents) conflict('La corrección dejaría la caja en negativo.')
  if (change.date > before.date && before.consumedAmountInCents > 0) {
    const earlySessions = await transaction.get(scope.root.collection(BODEGUICA_CONSUMPTIONS_COLLECTION).where('date', '<', change.date))
    if (earlySessions.docs.some((doc) => (doc.data() as BodeguicaConsumption).lines.some((line) => line.purchaseId === targetId))) {
      conflict('La fecha de compra no puede quedar después de un consumo vinculado.')
    }
  }
  const after = { ...before, ...change, revision: operationId }
  const audit: BodeguicaAudit = {
    kind: 'purchase', id: operationId, groupId: scope.group.id, reason, actorUid,
    recordedAt: new Date().toISOString(), requestFingerprint, before, after,
  }
  transaction.set(reference, after)
  transaction.set(scope.root, { ...cash, totalPurchasedInCents })
  transaction.create(log, audit)
  return audit
}

async function correctConsumption(transaction: Transaction, scope: Scope, input: Record<string, unknown>, actorUid: string) {
  const operationId = id(input.operationId, 'La corrección')
  const targetId = id(input.id, 'El consumo')
  const movementDate = date(input.date)
  const lines = consumeLines(input.lines)
  const people = participantIds(input.participantIds)
  const reason = text(input.reason, 'El motivo')
  const requestFingerprint = fingerprint({ kind: 'consumption', targetId, movementDate, lines, people, reason, expected: input.expectedRevision })
  const log = auditRef(scope.root, operationId)
  const existing = (await transaction.get(log)).data() as BodeguicaAudit | undefined
  if (existing) return replay(existing, requestFingerprint)
  const reference = scope.root.collection(BODEGUICA_CONSUMPTIONS_COLLECTION).doc(targetId)
  const before = (await transaction.get(reference)).data() as BodeguicaConsumption | undefined
  if (!before || before.id !== targetId || before.groupId !== scope.group.id) conflict('El consumo no existe en esta Bodeguica.')
  expectedRevision(input, before)

  const previous = new Map(before.lines.map((line) => [line.purchaseId, line.amountInCents]))
  const next = new Map(lines.map((line) => [line.purchaseId, line.amountInCents]))
  const purchaseRefs = [...new Set([...previous.keys(), ...next.keys()])].sort()
    .map((purchaseId) => scope.root.collection(BODEGUICA_PURCHASES_COLLECTION).doc(purchaseId))
  const personRefs = people.map((personId) => scope.group.collection('personas').doc(personId))
  const [purchases, participants] = await Promise.all([transaction.getAll(...purchaseRefs), transaction.getAll(...personRefs)])
  participants.forEach((doc) => {
    const person = doc.data() as Person | undefined
    if (!person || person.id !== doc.id || person.groupId !== scope.group.id || (!person.isActive && !before.participantIds.includes(person.id))) {
      conflict('Los nuevos participantes deben estar activos y pertenecer a Bodeguica.')
    }
  })
  const changes = purchases.map((doc) => {
    const purchase = doc.data() as BodeguicaPurchase | undefined
    if (!purchase || purchase.id !== doc.id || purchase.groupId !== scope.group.id) conflict('Una compra vinculada no existe en esta Bodeguica.')
    const nextAmount = next.get(doc.id) ?? 0
    if (nextAmount > 0 && purchase.date > movementDate) conflict('Un consumo no puede ser anterior a su compra.')
    const consumedAmountInCents = add(purchase.consumedAmountInCents - (previous.get(doc.id) ?? 0), nextAmount)
    if (consumedAmountInCents < 0 || consumedAmountInCents > purchase.originalAmountInCents) conflict(`El importe corregido supera el pendiente de «${purchase.concept}» o requiere revisar sus consumos.`)
    return { ref: doc.ref, consumedAmountInCents }
  })
  const total = lines.reduce((sum, line) => add(sum, line.amountInCents), 0)
  const after: BodeguicaConsumption = {
    ...before, date: movementDate, lines, participantIds: people,
    allocations: calculateEqualAllocations(total, people), revision: operationId,
  }
  const audit: BodeguicaAudit = {
    kind: 'consumption', id: operationId, groupId: scope.group.id, reason, actorUid,
    recordedAt: new Date().toISOString(), requestFingerprint, before, after,
  }
  changes.forEach(({ ref, consumedAmountInCents }) => transaction.update(ref, { consumedAmountInCents }))
  transaction.set(reference, after)
  transaction.create(log, audit)
  return audit
}

function snapshotFingerprint(data: BodeguicaBackupData): string {
  const { group, people, contributions, purchases, consumptions, audit } = data
  return fingerprint({ group, people, contributions, purchases, consumptions, audit })
}

function restoreToken(before: BodeguicaBackupData, after: BodeguicaBackup): string {
  return fingerprint([snapshotFingerprint(before), fingerprint(after)])
}

function diffRows<T extends { id: string }>(collection: CollectionReference, before: readonly T[], after: readonly T[]) {
  const current = new Map(before.map((item) => [item.id, item]))
  const changes: ((tx: Transaction) => void)[] = []
  after.forEach((item) => {
    const previous = current.get(item.id)
    if (!previous || fingerprint(previous) !== fingerprint(item)) changes.push((tx) => { tx.set(collection.doc(item.id), item) })
    current.delete(item.id)
  })
  current.forEach((item) => changes.push((tx) => { tx.delete(collection.doc(item.id)) }))
  return changes
}

function importedAudit(before: readonly BodeguicaAudit[], after: readonly BodeguicaAudit[]) {
  const live = new Map(before.map((item) => [item.id, item]))
  const missing = after.filter((item) => {
    const existing = live.get(item.id)
    if (existing && fingerprint(existing) !== fingerprint(item)) conflict('La copia contiene un registro de auditoría distinto con un identificador ya utilizado.')
    return !existing
  })
  return missing
}

async function restore(transaction: Transaction, scope: Scope, command: Record<string, unknown>, actorUid: string) {
  const operationId = id(command.operationId, 'La restauración')
  const backup = parseBodeguicaBackup(command.backup, scope.group.id)
  const token = text(command.token, 'La confirmación')
  const requestFingerprint = fingerprint({ kind: 'restore', backup, token })
  const log = auditRef(scope.root, operationId)
  const existing = (await transaction.get(log)).data() as BodeguicaAudit | undefined
  if (existing) return replay(existing, requestFingerprint)
  const before = await capture(transaction, scope)
  if (token !== restoreToken(before, backup)) conflict('Los datos o la copia cambiaron. Vuelve a previsualizar la restauración.')
  if (backup.group.isMainGroup !== before.group.isMainGroup) conflict('La copia no puede cambiar la condición de grupo principal.')
  if (backup.audit.some((item) => item.id === operationId)) invalid('El identificador de restauración ya está en la copia.')
  const newAudit = importedAudit(before.audit, backup.audit)
  const changes = [
    ...diffRows(scope.group.collection('personas'), before.people, backup.people),
    ...diffRows(scope.group.collection('aportaciones'), before.contributions, backup.contributions),
    ...diffRows(scope.root.collection(BODEGUICA_PURCHASES_COLLECTION), before.purchases, backup.purchases),
    ...diffRows(scope.root.collection(BODEGUICA_CONSUMPTIONS_COLLECTION), before.consumptions, backup.consumptions),
  ]
  const checkpoint = JSON.stringify(exportBodeguicaBackup(before))
  if (changes.length + newAudit.length + 4 > maxRestoreWrites || Buffer.byteLength(checkpoint) > maxCheckpointBytes) {
    conflict('El tamaño de la operación supera el admitido para una restauración atómica con copia previa.')
  }
  const audit: BodeguicaAudit = {
    kind: 'restore', id: operationId, groupId: scope.group.id, actorUid, recordedAt: new Date().toISOString(),
    reason: 'Restauración confirmada', requestFingerprint, sourceGeneratedAt: backup.generatedAt,
    beforeFingerprint: snapshotFingerprint(before), afterFingerprint: snapshotFingerprint(backup),
  }
  transaction.create(scope.root.collection(BODEGUICA_CHECKPOINT_COLLECTION).doc(operationId), { checkpoint })
  changes.forEach((apply) => apply(transaction))
  transaction.set(scope.group, backup.group)
  transaction.set(scope.root, backupCash(backup))
  newAudit.forEach((entry) => transaction.create(auditRef(scope.root, entry.id), entry))
  transaction.create(log, audit)
  return audit
}

export const bodeguicaAdministrationV4 = onCall({ region: V4_FUNCTIONS_REGION, secrets: [adminPin] }, async (request) => {
  if (!request.auth) throw new HttpsError('unauthenticated', 'Se requiere una sesión Firebase autenticada.')
  const actorUid = request.auth.uid
  try {
    const command = record(request.data)
    assertAdministrationPin(command.pin, adminPin.value())
    const groupId = id(command.groupId, 'El grupo')
    const group = firestore.collection('grupos_v4').doc(groupId)
    const root = firestore.collection(BODEGUICA_COLLECTION).doc(groupId)
    const readOnly = command.action === 'export' || command.action === 'previewRestore' || command.action === 'checkpoint' || command.action === 'listPersonCandidates'
    return await firestore.runTransaction(async (transaction) => {
      const current = (await transaction.get(group)).data() as BodeguicaGroup | undefined
      if (!current || current.id !== groupId || current.mode !== 'bodeguica') conflict('La operación requiere un grupo Bodeguica.')
      const scope = { group, root, metadata: current }
      switch (command.action) {
        case 'listPersonCandidates': return listPersonCandidates(transaction, group)
        case 'createPerson':
        case 'addExistingPerson':
        case 'editPerson':
        case 'deactivatePerson':
        case 'reactivatePerson': return manageBodeguicaPerson(transaction, group, command.action, command.input)
        case 'correctContribution': return correctContribution(transaction, scope, record(command.input), actorUid)
        case 'correctPurchase': return correctPurchase(transaction, scope, record(command.input), actorUid)
        case 'correctConsumption': return correctConsumption(transaction, scope, record(command.input), actorUid)
        case 'export': return parseBodeguicaBackup(exportBodeguicaBackup(await capture(transaction, scope)), groupId)
        case 'previewRestore': {
          const backup = parseBodeguicaBackup(command.backup, groupId)
          const before = await capture(transaction, scope)
          if (backup.group.isMainGroup !== before.group.isMainGroup) conflict('La copia no puede cambiar la condición de grupo principal.')
          return { token: restoreToken(before, backup), generatedAt: backup.generatedAt, before: backupCounts(before), after: backupCounts(backup) }
        }
        case 'restore': return restore(transaction, scope, command, actorUid)
        case 'checkpoint': {
          const ref = root.collection(BODEGUICA_CHECKPOINT_COLLECTION).doc(id(command.operationId, 'La restauración'))
          const snapshot = await transaction.get(ref)
          const checkpoint = snapshot.data()?.checkpoint
          if (typeof checkpoint !== 'string') throw new HttpsError('not-found', 'La copia previa no está disponible en este grupo.')
          return parseBodeguicaBackup(JSON.parse(checkpoint) as unknown, groupId)
        }
        default: return invalid('La operación administrativa de Bodeguica no es válida.')
      }
    }, readOnly ? { readOnly: true } : undefined)
  } catch (reason) {
    if (reason instanceof HttpsError) throw reason
    if (reason instanceof AdministrationAuthorizationError) throw new HttpsError('permission-denied', reason.message)
    if (reason instanceof AdministrationRequestError) invalid(reason.message)
    throw new HttpsError('internal', 'No se ha podido completar la operación administrativa de Bodeguica.')
  }
})

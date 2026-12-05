import { createHash } from 'node:crypto'
import { calculateEqualAllocations } from '../../src/domain/financial-engine'
import type { BodeguicaConsumption, BodeguicaPurchase } from '../../src/domain/bodeguica'
import {
  BODEGUICA_BACKUP_FORMAT, BODEGUICA_BACKUP_VERSION,
  type BodeguicaAudit, type BodeguicaBackup, type BodeguicaBackupData, type BodeguicaContribution,
} from '../../src/domain/bodeguica-administration'
import type { Person } from '../../src/domain/entities'
import { add, cents, conflict, consumeLines, date, id, invalid, participantIds, record, text } from './bodeguica-validation'

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical)
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      .map(([key, item]) => [key, canonical(item)]))
  }
  return value
}

export function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex')
}

function array(value: unknown): unknown[] {
  if (!Array.isArray(value)) invalid('La copia contiene una lista no válida.')
  return value
}

function unique<T extends { id: string }>(rows: T[]): T[] {
  if (new Set(rows.map((item) => item.id)).size !== rows.length) invalid('La copia contiene identificadores duplicados.')
  return rows.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
}

function scoped(row: Record<string, unknown>, groupId: string): void {
  if (row.groupId !== groupId) invalid('La copia contiene datos de otro grupo.')
}

function integer(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) invalid('La copia contiene un importe no válido.')
  return value
}

function timestamp(value: unknown): string {
  const result = text(value, 'La fecha de la copia')
  const parsed = new Date(result)
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== result) invalid('La copia contiene una marca de tiempo no válida.')
  return result
}

function hash(value: unknown): string {
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) invalid('La copia contiene una huella no válida.')
  return value
}

function contribution(value: unknown, groupId: string): BodeguicaContribution {
  const row = record(value)
  scoped(row, groupId)
  if (row.source !== undefined && row.source !== 'user' && row.source !== 'v3-opening') invalid('Origen de aportación desconocido.')
  return {
    id: id(row.id, 'La aportación'), groupId, personId: id(row.personId, 'La persona'),
    date: row.date === null ? null : date(row.date), amountInCents: integer(row.amountInCents),
    ...(row.source === undefined ? {} : { source: row.source }),
    ...(row.revision === undefined ? {} : { revision: id(row.revision, 'La revisión') }),
  }
}

function purchase(value: unknown, groupId: string): BodeguicaPurchase {
  const row = record(value)
  scoped(row, groupId)
  const originalAmountInCents = cents(row.originalAmountInCents)
  const consumedAmountInCents = integer(row.consumedAmountInCents)
  if (consumedAmountInCents < 0 || consumedAmountInCents > originalAmountInCents) invalid('El consumido de una compra es incoherente.')
  return {
    id: id(row.id, 'La compra'), groupId, date: date(row.date), concept: text(row.concept, 'El concepto'),
    originalAmountInCents, consumedAmountInCents,
    ...(row.revision === undefined ? {} : { revision: id(row.revision, 'La revisión') }),
  }
}

function consumption(value: unknown, groupId: string): BodeguicaConsumption {
  const row = record(value)
  scoped(row, groupId)
  const lines = consumeLines(row.lines)
  const people = participantIds(row.participantIds)
  const allocations = calculateEqualAllocations(lines.reduce((sum, line) => add(sum, line.amountInCents), 0), people)
  const stored = array(row.allocations).map((value) => {
    const item = record(value)
    return { personId: id(item.personId, 'La persona'), amountInCents: integer(item.amountInCents) }
  })
  if (fingerprint(stored) !== fingerprint(allocations)) invalid('Un reparto de la copia no coincide con los importes consumidos.')
  return {
    id: id(row.id, 'El consumo'), groupId, date: date(row.date), lines, participantIds: people, allocations,
    ...(row.revision === undefined ? {} : { revision: id(row.revision, 'La revisión') }),
  }
}

function audit(value: unknown, groupId: string): BodeguicaAudit {
  const row = record(value)
  scoped(row, groupId)
  const base = {
    id: id(row.id, 'El registro de auditoría'), groupId, actorUid: text(row.actorUid, 'El autor'),
    recordedAt: timestamp(row.recordedAt), requestFingerprint: hash(row.requestFingerprint), reason: text(row.reason, 'El motivo'),
  }
  switch (row.kind) {
    case 'contribution': {
      const before = contribution(row.before, groupId)
      const after = contribution(row.after, groupId)
      if (before.id !== after.id || after.revision !== base.id || before.source !== after.source || after.date === null || after.amountInCents <= 0) {
        invalid('Revisión de aportación incoherente.')
      }
      return { ...base, kind: row.kind, before, after }
    }
    case 'purchase': {
      const before = purchase(row.before, groupId)
      const after = purchase(row.after, groupId)
      if (before.id !== after.id || after.revision !== base.id) invalid('Revisión de compra incoherente.')
      return { ...base, kind: row.kind, before, after }
    }
    case 'consumption': {
      const before = consumption(row.before, groupId)
      const after = consumption(row.after, groupId)
      if (before.id !== after.id || after.revision !== base.id) invalid('Revisión de consumo incoherente.')
      return { ...base, kind: row.kind, before, after }
    }
    case 'restore':
      return {
        ...base, kind: row.kind, sourceGeneratedAt: timestamp(row.sourceGeneratedAt),
        beforeFingerprint: hash(row.beforeFingerprint), afterFingerprint: hash(row.afterFingerprint),
      }
    default: return invalid('Tipo de auditoría desconocido.')
  }
}

export function backupCash(data: Pick<BodeguicaBackupData, 'contributions' | 'purchases'>) {
  const totalContributedInCents = data.contributions.reduce((sum, row) => add(sum, row.amountInCents), 0)
  const totalPurchasedInCents = data.purchases.reduce((sum, row) => add(sum, row.originalAmountInCents), 0)
  return { totalContributedInCents, totalPurchasedInCents }
}

export function backupCounts(data: BodeguicaBackupData) {
  const cash = backupCash(data)
  return {
    people: data.people.length, contributions: data.contributions.length,
    purchases: data.purchases.length, consumptions: data.consumptions.length,
    cashInCents: cash.totalContributedInCents - cash.totalPurchasedInCents,
    pendingInCents: data.purchases.reduce((sum, item) => add(sum, item.originalAmountInCents - item.consumedAmountInCents), 0),
  }
}

export function exportBodeguicaBackup(data: BodeguicaBackupData): BodeguicaBackup {
  return { ...data, format: BODEGUICA_BACKUP_FORMAT, version: BODEGUICA_BACKUP_VERSION, generatedAt: new Date().toISOString() }
}

export function parseBodeguicaBackup(value: unknown, groupId: string): BodeguicaBackup {
  const copy = record(value)
  if (copy.format !== BODEGUICA_BACKUP_FORMAT || copy.version !== BODEGUICA_BACKUP_VERSION) invalid('Formato o versión de copia de Bodeguica no compatible.')
  const group = record(copy.group)
  if (group.id !== groupId || group.mode !== 'bodeguica' || typeof group.isMainGroup !== 'boolean') {
    invalid('La copia no corresponde a la Bodeguica seleccionada.')
  }
  const people = unique(array(copy.people).map((value): Person => {
    const row = record(value)
    scoped(row, groupId)
    if (typeof row.phone !== 'string' || typeof row.isActive !== 'boolean') invalid('Hay una persona no válida en la copia.')
    return { id: id(row.id, 'La persona'), groupId, name: text(row.name, 'El nombre'), phone: row.phone, isActive: row.isActive }
  }))
  const knownPeople = new Set(people.map((person) => person.id))
  const contributions = unique(array(copy.contributions).map((value) => {
    const entry = contribution(value, groupId)
    if (!knownPeople.has(entry.personId)) invalid('Una aportación referencia una persona inexistente.')
    return entry
  }))
  const purchases = unique(array(copy.purchases).map((item) => purchase(item, groupId)))
  const consumptions = unique(array(copy.consumptions).map((item) => consumption(item, groupId)))
  const purchasesById = new Map(purchases.map((item) => [item.id, item]))
  const used = new Map<string, number>()
  consumptions.forEach((session) => {
    if (session.participantIds.some((personId) => !knownPeople.has(personId))) invalid('Un consumo referencia una persona inexistente.')
    session.lines.forEach((line) => {
      const entry = purchasesById.get(line.purchaseId)
      if (!entry || entry.date > session.date) invalid('Un consumo referencia una compra inexistente o posterior.')
      used.set(line.purchaseId, add(used.get(line.purchaseId) ?? 0, line.amountInCents))
    })
  })
  if (purchases.some((item) => (used.get(item.id) ?? 0) !== item.consumedAmountInCents)) {
    invalid('Los acumulados de las compras no coinciden con sus consumos.')
  }
  const result: BodeguicaBackup = {
    format: BODEGUICA_BACKUP_FORMAT, version: BODEGUICA_BACKUP_VERSION, generatedAt: timestamp(copy.generatedAt),
    group: {
      id: groupId, mode: 'bodeguica', name: text(group.name, 'El grupo'), isMainGroup: group.isMainGroup,
      siteOptions: unique(array(group.siteOptions).map((value) => {
        const site = record(value)
        return { id: id(site.id, 'El sitio'), name: text(site.name, 'El sitio') }
      })),
    },
    people, contributions, purchases, consumptions, audit: unique(array(copy.audit).map((item) => audit(item, groupId))),
  }
  if (backupCounts(result).cashInCents < 0) conflict('La copia dejaría la caja en negativo.')
  return result
}

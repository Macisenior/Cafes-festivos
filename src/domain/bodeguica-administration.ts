import type { NotebookRequest } from './bodeguica-notebook-documents'
import type { BodeguicaConsumption, BodeguicaGroup, BodeguicaPurchase } from './bodeguica'
import type { Contribution, Person } from './entities'

export const BODEGUICA_AUDIT_COLLECTION = 'auditoria'
export const BODEGUICA_CHECKPOINT_COLLECTION = 'puntos_restauracion'
export const BODEGUICA_BACKUP_FORMAT = 'gastos-del-grupo-v4-bodeguica'
export const BODEGUICA_BACKUP_VERSION = 1

interface AuditBase {
  id: string
  groupId: string
  actorUid: string
  recordedAt: string
  requestFingerprint: string
  reason: string
}

export type BodeguicaContribution = Contribution & { revision?: string }

export type BodeguicaAudit = AuditBase & (
  | { kind: 'contribution'; before: BodeguicaContribution; after: BodeguicaContribution }
  | { kind: 'purchase'; before: BodeguicaPurchase; after: BodeguicaPurchase }
  | { kind: 'purchaseCancellation'; before: BodeguicaPurchase; after: BodeguicaPurchase }
  | { kind: 'consumption'; before: BodeguicaConsumption; after: BodeguicaConsumption }
  | { kind: 'consumptionCancellation'; before: BodeguicaConsumption; after: BodeguicaConsumption }
  | { kind: 'restore'; sourceGeneratedAt: string; beforeFingerprint: string; afterFingerprint: string }
)

export interface BodeguicaBackupData {
  group: BodeguicaGroup
  people: readonly Person[]
  contributions: readonly BodeguicaContribution[]
  purchases: readonly BodeguicaPurchase[]
  consumptions: readonly BodeguicaConsumption[]
  audit: readonly BodeguicaAudit[]
}

export interface BodeguicaBackup extends BodeguicaBackupData {
  format: typeof BODEGUICA_BACKUP_FORMAT
  version: typeof BODEGUICA_BACKUP_VERSION
  generatedAt: string
}

export interface BodeguicaBackupCounts {
  people: number
  contributions: number
  purchases: number
  consumptions: number
  cashInCents: number
  pendingInCents: number
}

export interface BodeguicaRestorePreview {
  token: string
  generatedAt: string
  before: BodeguicaBackupCounts
  after: BodeguicaBackupCounts
}

interface CorrectionInput {
  operationId: string
  expectedRevision: string | null
  reason: string
}

export type BodeguicaCorrectionRequest =
  | { action: 'correctContribution'; input: CorrectionInput & Pick<BodeguicaContribution, 'id' | 'personId' | 'amountInCents'> & { date: string } }
  | { action: 'cancelPurchase'; input: CorrectionInput & Pick<BodeguicaPurchase, 'id'> }
  | { action: 'correctPurchase'; input: CorrectionInput & Pick<BodeguicaPurchase, 'id' | 'date' | 'concept' | 'originalAmountInCents'> }
  | { action: 'correctConsumption'; input: CorrectionInput & Pick<BodeguicaConsumption, 'id' | 'date' | 'lines' | 'participantIds'> }
  | { action: 'cancelConsumption'; input: CorrectionInput & Pick<BodeguicaConsumption, 'id'> }

export interface BodeguicaPersonCandidate {
  sourceGroupId: string
  sourceGroupName: string
  personId: string
  name: string
}

export type BodeguicaPersonRequest =
  | { action: 'createPerson' | 'editPerson'; input: { personId: string; name: string; phone: string } }
  | { action: 'addExistingPerson'; input: { sourceGroupId: string; personId: string } }
  | { action: 'deactivatePerson' | 'reactivatePerson'; input: { personId: string } }

export type ConsumptionPdfSelection = { scope: 'single'; id: string } | { scope: 'accumulated' }

export type BodeguicaAdministrationRequest =
  | NotebookRequest
  | BodeguicaPersonRequest
  | { action: 'listPersonCandidates' }
  | { action: 'completeConsumptionPdf'; input: ConsumptionPdfSelection }
  | BodeguicaCorrectionRequest
  | { action: 'export' }
  | { action: 'previewRestore'; backup: unknown }
  | { action: 'restore'; backup: unknown; token: string; operationId: string }
  | { action: 'checkpoint'; operationId: string }

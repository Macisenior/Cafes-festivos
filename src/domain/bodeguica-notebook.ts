export interface NotebookNoteFields {
  date: string
  concept: string
  notes: string
  amountInCents: number | null
  totalUnits?: number
}

export interface NotebookNote extends NotebookNoteFields {
  id: string
  revision: string
  archived: boolean
  registeredInCents: number
  registeredUnits?: number
  purchaseIds: readonly string[]
  cancelledPurchaseCount?: number
}

export interface NotebookPurchaseInput {
  id: string
  noteId: string
  expectedRevision: string
  date: string
  concept: string
  originalAmountInCents: number
  units?: number
}

export function isNotebookUnits(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0
}

/** Redondea al céntimo más cercano, con los medios céntimos hacia arriba. */
export function notebookAllocatedCents(totalCents: number, totalUnits: number, assignedUnits: number): number {
  const divisor = BigInt(totalUnits)
  return Number((BigInt(totalCents) * BigInt(assignedUnits) + divisor / 2n) / divisor)
}

export type BodeguicaNotebookRequest =
  | { action: 'notebookStatus' }
  | { action: 'listNotes' }
  | { action: 'saveNote'; input: Omit<NotebookNoteFields, 'totalUnits'> & { id: string; expectedRevision: string | null; totalUnits?: number | null } }
  | { action: 'archiveNote'; input: { id: string; expectedRevision: string; archived: boolean } }
  | { action: 'purchaseFromNote'; input: NotebookPurchaseInput }

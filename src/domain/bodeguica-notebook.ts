export interface NotebookNoteFields {
  date: string
  concept: string
  notes: string
  amountInCents: number | null
}

export interface NotebookNote extends NotebookNoteFields {
  id: string
  revision: string
  archived: boolean
  registeredInCents: number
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
}

export type BodeguicaNotebookRequest =
  | { action: 'notebookStatus' }
  | { action: 'listNotes' }
  | { action: 'saveNote'; input: NotebookNoteFields & { id: string; expectedRevision: string | null } }
  | { action: 'archiveNote'; input: { id: string; expectedRevision: string; archived: boolean } }
  | { action: 'purchaseFromNote'; input: NotebookPurchaseInput }

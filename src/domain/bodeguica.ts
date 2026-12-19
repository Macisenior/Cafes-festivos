import type { NewContributionInput } from './contributions'
import type { MovementDate } from './dates'
import type { Contribution, Group, GroupId, Person } from './entities'
import type { AmountInCents } from './money'
import type { ExpenseAllocation, PersonId } from './reparto'

export const BODEGUICA_COLLECTION = 'bodeguica_v4'
export const BODEGUICA_PURCHASES_COLLECTION = 'compras'
export const BODEGUICA_CONSUMPTIONS_COLLECTION = 'consumos'

export type BodeguicaGroup = Group & { mode: 'bodeguica' }

/** Compra pagada por la caja común. El acumulado se mantiene junto con las sesiones vinculadas. */
export interface BodeguicaPurchase {
  id: string
  groupId: GroupId
  date: MovementDate
  concept: string
  originalAmountInCents: AmountInCents
  consumedAmountInCents: AmountInCents
  cancelled?: true
  revision?: string
}

export interface BodeguicaConsumptionLine {
  purchaseId: BodeguicaPurchase['id']
  amountInCents: AmountInCents
}

/** El ID estable permite reenviar la misma operación tras un fallo de comunicación. */
export interface BodeguicaConsumption {
  cancelled?: true
  id: string
  groupId: GroupId
  date: MovementDate
  lines: readonly BodeguicaConsumptionLine[]
  participantIds: readonly PersonId[]
  allocations: readonly ExpenseAllocation[]
  revision?: string
}

export interface BodeguicaCashTotals {
  totalContributedInCents: AmountInCents
  totalPurchasedInCents: AmountInCents
}

export type BodeguicaOperation =
  | { action: 'contribute'; input: Omit<NewContributionInput, 'groupId'> }
  | { action: 'purchase'; input: Omit<BodeguicaPurchase, 'groupId' | 'consumedAmountInCents'> }
  | { action: 'consume'; input: Omit<BodeguicaConsumption, 'groupId' | 'allocations' | 'cancelled'> }

export interface BodeguicaOperationalState {
  people: readonly Pick<Person, 'id' | 'name'>[]
  purchases: readonly BodeguicaPurchase[]
  cashInCents: AmountInCents
}

export interface BodeguicaInformationState {
  people: readonly Pick<Person, 'id' | 'name' | 'isActive'>[]
  contributions: readonly Contribution[]
  purchases: readonly BodeguicaPurchase[]
  consumptions: readonly BodeguicaConsumption[]
}

export type BodeguicaOperationResult = Contribution | BodeguicaPurchase | BodeguicaConsumption

export function effectivePurchaseAmountInCents(purchase: BodeguicaPurchase): AmountInCents {
  return purchase.cancelled ? 0 : purchase.originalAmountInCents
}

export function remainingPurchaseInCents(purchase: BodeguicaPurchase): AmountInCents {
  return effectivePurchaseAmountInCents(purchase) - purchase.consumedAmountInCents
}

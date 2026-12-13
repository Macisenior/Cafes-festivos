import { connectFunctionsEmulator, getFunctions, httpsCallable, type Functions } from 'firebase/functions'
import type { BodeguicaInformationState, BodeguicaOperation, BodeguicaOperationalState, BodeguicaOperationResult } from '../../domain/bodeguica'
import type { NewContributionInput } from '../../domain/contributions'
import type { Contribution, Expense } from '../../domain/entities'
import type { NewExpenseInput } from '../../domain/expenses'
import { V4_FUNCTIONS_REGION } from '../../config/firebase-functions'
import { getFirebaseApp } from '../firebase/firebase-client'

let emulatorConnected = false

function operationalFunctions(): Functions {
  const functions = getFunctions(getFirebaseApp(), V4_FUNCTIONS_REGION)
  if (import.meta.env.VITE_USE_FUNCTIONS_EMULATOR === 'true' && !emulatorConnected) {
    const host = import.meta.env.VITE_FUNCTIONS_EMULATOR_HOST ?? '127.0.0.1'
    const port = Number(import.meta.env.VITE_FUNCTIONS_EMULATOR_PORT ?? '5001')
    connectFunctionsEmulator(functions, host, port)
    emulatorConnected = true
  }
  return functions
}

export type OperationalCredential = string | { operationalSession: string }

function authorization(credential: OperationalCredential) {
  return typeof credential === 'string' ? { pin: credential } : credential
}

export function operationalPasskeyRequest<T>(data: Record<string, unknown>): Promise<T> {
  return httpsCallable<Record<string, unknown>, T>(operationalFunctions(), 'operationalPasskeysV4')(data)
    .then(({ data: result }) => result)
}

export class FirestoreV4OperationalFunctionsClient {
  async verifyOperationalPin(pin: string): Promise<void> {
    await httpsCallable<{ pin: string }, { verified: boolean }>(operationalFunctions(), 'verifyOperationalPin')({ pin })
  }

  async createCashContribution(pin: OperationalCredential, input: NewContributionInput): Promise<Contribution> {
    const result = await httpsCallable<{ pin?: string; operationalSession?: string; input: NewContributionInput }, Contribution>(
      operationalFunctions(),
      'createContributionV4',
    )({ ...authorization(pin), input })
    return result.data
  }

  async readBodeguicaInformation(pin: OperationalCredential, groupId: string): Promise<BodeguicaInformationState> {
    const result = await httpsCallable<{ pin?: string; operationalSession?: string; groupId: string; action: 'information' }, BodeguicaInformationState>(
      operationalFunctions(), 'bodeguicaV4',
    )({ ...authorization(pin), groupId, action: 'information' })
    return result.data
  }

  async readBodeguica(pin: OperationalCredential, groupId: string): Promise<BodeguicaOperationalState> {
    const result = await httpsCallable<{ pin?: string; operationalSession?: string; groupId: string; action: 'read' }, BodeguicaOperationalState>(
      operationalFunctions(), 'bodeguicaV4',
    )({ ...authorization(pin), groupId, action: 'read' })
    return result.data
  }

  async executeBodeguica(pin: OperationalCredential, groupId: string, operation: BodeguicaOperation): Promise<BodeguicaOperationResult> {
    const result = await httpsCallable<{ pin?: string; operationalSession?: string; groupId: string } & BodeguicaOperation, BodeguicaOperationResult>(
      operationalFunctions(), 'bodeguicaV4',
    )({ ...authorization(pin), groupId, ...operation })
    return result.data
  }

  async createExpense(pin: OperationalCredential, input: NewExpenseInput): Promise<Expense> {
    const result = await httpsCallable<{ pin?: string; operationalSession?: string; input: NewExpenseInput }, Expense>(
      operationalFunctions(),
      'createExpenseV4',
    )({ ...authorization(pin), input })
    return result.data
  }
}

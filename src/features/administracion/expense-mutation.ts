export type ExpenseMutationState<T> =
  | { phase: 'idle' | 'writing' }
  | { phase: 'write-error'; error: string }
  | { phase: 'refreshing' | 'complete'; value: T }
  | { phase: 'refresh-error'; value: T; error: string }

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : 'Error desconocido.'
}

/** Conserva el resultado de la escritura para que un reintento solo vuelva a leer. */
export function createExpenseMutation<T>(onState: (state: ExpenseMutationState<T>) => void) {
  let state: ExpenseMutationState<T> = { phase: 'idle' }

  function setState(next: ExpenseMutationState<T>) {
    state = next
    onState(next)
  }

  async function refresh(value: T, reload: () => Promise<void>): Promise<ExpenseMutationState<T>> {
    setState({ phase: 'refreshing', value })
    try {
      await reload()
      setState({ phase: 'complete', value })
    } catch (reason) {
      setState({ phase: 'refresh-error', value, error: errorMessage(reason) })
    }
    return state
  }

  return {
    async run(write: () => Promise<T>, reload: () => Promise<void>) {
      if (state.phase !== 'idle' && state.phase !== 'write-error') return
      setState({ phase: 'writing' })
      let value: T
      try {
        value = await write()
      } catch (reason) {
        setState({ phase: 'write-error', error: errorMessage(reason) })
        return state
      }
      return refresh(value, reload)
    },
    retryRefresh(reload: () => Promise<void>) {
      if (state.phase === 'refresh-error') return refresh(state.value, reload)
    },
    reset() {
      if (state.phase === 'write-error' || state.phase === 'complete') setState({ phase: 'idle' })
    },
  }
}

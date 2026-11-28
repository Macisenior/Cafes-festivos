import { describe, expect, it, vi } from 'vitest'
import { createExpenseMutation, type ExpenseMutationState } from './expense-mutation'

describe('escritura y recarga de gastos', () => {
  it('distingue el rechazo de escritura y permite reintentar sin recargar antes de guardar', async () => {
    const mutation = createExpenseMutation<string>(() => {})
    const write = vi.fn<() => Promise<string>>()
      .mockRejectedValueOnce(new Error('PIN incorrecto'))
      .mockResolvedValueOnce('guardado')
    const reload = vi.fn(async () => {})

    await expect(mutation.run(write, reload)).resolves.toEqual({ phase: 'write-error', error: 'PIN incorrecto' })
    expect(reload).not.toHaveBeenCalled()
    expect(mutation.retryRefresh(reload)).toBeUndefined()
    await expect(mutation.run(write, reload)).resolves.toEqual({ phase: 'complete', value: 'guardado' })
    expect(reload).toHaveBeenCalledOnce()
  })

  it.each(['edición', 'eliminación'])('reintenta solo la recarga después de una %s confirmada', async (result) => {
    const states: ExpenseMutationState<string>[] = []
    const mutation = createExpenseMutation<string>((state) => states.push(state))
    const write = vi.fn(async () => result)
    const reload = vi.fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('Sin conexión'))
      .mockRejectedValueOnce(new Error('Sigue sin conexión'))
      .mockResolvedValueOnce(undefined)

    const pending = mutation.run(write, reload)
    await expect(mutation.run(write, reload)).resolves.toBeUndefined()
    await expect(pending).resolves.toEqual({ phase: 'refresh-error', value: result, error: 'Sin conexión' })
    await expect(mutation.run(write, reload)).resolves.toBeUndefined()
    await expect(mutation.retryRefresh(reload)).resolves.toMatchObject({ phase: 'refresh-error' })
    const retry = mutation.retryRefresh(reload)
    expect(mutation.retryRefresh(reload)).toBeUndefined()
    await expect(retry).resolves.toEqual({ phase: 'complete', value: result })
    expect(write).toHaveBeenCalledOnce()
    expect(reload).toHaveBeenCalledTimes(3)
    expect(states.map(({ phase }) => phase)).toEqual(['writing', 'refreshing', 'refresh-error', 'refreshing', 'refresh-error', 'refreshing', 'complete'])
  })
})

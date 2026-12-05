import { HttpsError } from 'firebase-functions/v2/https'
import type { BodeguicaConsumptionLine } from '../../src/domain/bodeguica'

export function invalid(message: string): never { throw new HttpsError('invalid-argument', message) }
export function conflict(message: string): never { throw new HttpsError('failed-precondition', message) }

export function record(value: unknown): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid('La solicitud no es válida.')
  return value as Record<string, unknown>
}

export function text(value: unknown, label: string): string {
  if (typeof value !== 'string' || value.trim() === '') invalid(`${label} es obligatorio.`)
  return value.trim()
}

export function id(value: unknown, label: string): string {
  const result = text(value, label)
  if (result !== value || result.includes('/') || result === '.' || result === '..' || /^__.*__$/.test(result)) {
    invalid(`${label} no es un identificador válido.`)
  }
  return result
}

export function date(value: unknown): string {
  const result = text(value, 'La fecha')
  const parsed = new Date(`${result}T00:00:00.000Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(result) || !Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== result) {
    invalid('Introduce una fecha válida en formato YYYY-MM-DD.')
  }
  return result
}

export function cents(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value <= 0) {
    invalid('El importe debe ser positivo y estar expresado en céntimos enteros.')
  }
  return value
}

export function add(a: number, b: number): number {
  const result = a + b
  if (!Number.isSafeInteger(result)) conflict('El importe acumulado supera el rango admitido.')
  return result
}

export function compareId(a: string, b: string): number { return a < b ? -1 : a > b ? 1 : 0 }

export function participantIds(value: unknown): readonly string[] {
  if (!Array.isArray(value) || value.length === 0) invalid('Selecciona al menos un participante.')
  const ids = value.map((entry) => id(entry, 'El participante'))
  if (new Set(ids).size !== ids.length) invalid('Una persona solo puede aparecer una vez por sesión.')
  return ids.sort(compareId)
}

export function consumeLines(value: unknown): readonly BodeguicaConsumptionLine[] {
  if (!Array.isArray(value) || value.length === 0) invalid('Selecciona al menos una compra.')
  const lines = value.map((entry) => {
    const line = record(entry)
    return { purchaseId: id(line.purchaseId, 'La compra'), amountInCents: cents(line.amountInCents) }
  })
  if (new Set(lines.map((line) => line.purchaseId)).size !== lines.length) invalid('Una compra solo puede aparecer una vez por sesión.')
  return lines.sort((a, b) => compareId(a.purchaseId, b.purchaseId))
}

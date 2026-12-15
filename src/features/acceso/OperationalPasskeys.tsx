import { useState, type FormEvent } from 'react'
import { operationalPasskeyRequest } from '../../infrastructure/functions/firestore-v4-operational-functions-client'
import type { PublicKeyCredentialCreationOptionsJSON, PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser'

export type PasskeySession = { token: string; expiresAt: number }
type Challenge<T> = { challengeId: string; options: T }
type CredentialSummary = {
  id: string; name: string; createdAt: number; lastUsedAt: number | null; revoked: boolean
}

const passkeyConfirmedKey = 'v4.operational-passkey-confirmed'
let passkeyConfirmedInPage = false

function rememberConfirmedPasskey() {
  passkeyConfirmedInPage = true
  try { window.localStorage.setItem(passkeyConfirmedKey, 'true') } catch { /* Preferencia visual opcional. */ }
}

function hasConfirmedPasskey() {
  if (passkeyConfirmedInPage) return true
  try { return window.localStorage.getItem(passkeyConfirmedKey) === 'true' } catch { return false }
}

export function PasskeyLogin({ onUnlock }: { onUnlock(session: PasskeySession): void }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState(false)
  async function login() {
    setBusy(true)
    setError(false)
    try {
      const { startAuthentication } = await import('@simplewebauthn/browser')
      const { challengeId, options } = await operationalPasskeyRequest<Challenge<PublicKeyCredentialRequestOptionsJSON>>({
        action: 'start-authentication',
      })
      const response = await startAuthentication({ optionsJSON: options })
      const session = await operationalPasskeyRequest<PasskeySession>({ action: 'finish-authentication', challengeId, response })
      rememberConfirmedPasskey()
      onUnlock(session)
    } catch { setError(true) } finally { setBusy(false) }
  }
  return <div className="pin-form">
    <button type="button" disabled={busy} onClick={() => void login()}>Usar llave de acceso</button>
    {error && <p role="status">No se pudo usar la llave. Puedes entrar con tu PIN.</p>}
  </div>
}

export function PasskeyEnrollment() {
  const [open, setOpen] = useState(false)
  const [confirmed, setConfirmed] = useState(hasConfirmedPasskey)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function register(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const form = event.currentTarget
    const values = new FormData(form)
    form.reset()
    setBusy(true)
    setMessage('')
    try {
      const { startRegistration } = await import('@simplewebauthn/browser')
      const { challengeId, options } = await operationalPasskeyRequest<Challenge<PublicKeyCredentialCreationOptionsJSON>>({
        action: 'start-registration', pin: values.get('pin'), name: values.get('name'),
      })
      const response = await startRegistration({ optionsJSON: options })
      await operationalPasskeyRequest({ action: 'finish-registration', challengeId, response })
      rememberConfirmedPasskey()
      setConfirmed(true)
      setOpen(false)
      setMessage('Llave activada para Operativa.')
    } catch {
      setMessage('No se pudo activar la llave. Comprueba el PIN y vuelve a intentarlo.')
    } finally { setBusy(false) }
  }
  return <section>
    {!open && <button type="button" className={confirmed ? 'passkey-recovery-button' : undefined} onClick={() => setOpen(true)}>
      {confirmed ? 'Configurar una nueva llave' : 'Activar llave de acceso'}
    </button>}
    {open && <form className="pin-form" onSubmit={(event) => void register(event)}>
      <label>Nombre de la llave <input name="name" maxLength={60} placeholder="Mi móvil" /></label>
      <label>PIN de Operativa <input name="pin" type="password" inputMode="numeric" required /></label>
      <button type="submit" disabled={busy}>Activar</button>
      <button type="button" disabled={busy} onClick={() => setOpen(false)}>Cancelar</button>
    </form>}
    {message && <p role="status">{message}</p>}
  </section>
}

export function PasskeyAdministration({ pin }: { pin: string }) {
  const [rows, setRows] = useState<CredentialSummary[] | null>(null)
  const [confirm, setConfirm] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function load(revoke?: string) {
    setMessage('')
    setBusy(true)
    try {
      if (revoke) {
        await operationalPasskeyRequest({ action: 'revoke', pin, id: revoke })
        setRows((current) => current?.map(row => row.id === revoke ? { ...row, revoked: true } : row) ?? null)
        setConfirm('')
        setMessage('Llave revocada.')
      } else {
        const { credentials } = await operationalPasskeyRequest<{ credentials: CredentialSummary[] }>({ action: 'list', pin })
        setRows(credentials)
      }
    } catch { setMessage('No se pudo completar la gestión de llaves.') } finally { setBusy(false) }
  }
  const active = rows?.filter((row) => !row.revoked) ?? []
  const revoked = rows?.filter((row) => row.revoked) ?? []
  return <section>
    <h2>Llaves de Operativa</h2>
    <button type="button" disabled={busy} onClick={() => void load()}>Consultar llaves</button>
    {rows && active.length === 0 && <p>No hay llaves activas.</p>}
    {active.map((row) => <div key={row.id}>
      <strong>{row.name}</strong>
      <PasskeyDates row={row} />
      {confirm === row.id ? <>
        <button type="button" disabled={busy} onClick={() => void load(row.id)}>Confirmar revocación</button>
        <button type="button" disabled={busy} onClick={() => setConfirm('')}>Cancelar</button>
      </> : <button type="button" disabled={busy} onClick={() => setConfirm(row.id)}>Revocar llave</button>}
    </div>)}
    {revoked.length > 0 && <details>
      <summary>Historial de llaves revocadas ({revoked.length})</summary>
      {revoked.map((row) => <div key={row.id}>
        <strong>{row.name}</strong>
        <PasskeyDates row={row} />
        <p>Revocada</p>
      </div>)}
    </details>}
    {message && <p role="status">{message}</p>}
  </section>
}

function PasskeyDates({ row }: { row: CredentialSummary }) {
  return <p>Alta: {new Date(row.createdAt).toLocaleString('es', { dateStyle: 'short', timeStyle: 'medium' })} · Último uso: {row.lastUsedAt ? new Date(row.lastUsedAt).toLocaleString('es') : 'Pendiente'}</p>
}

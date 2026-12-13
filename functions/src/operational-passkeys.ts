import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'
import { defineSecret } from 'firebase-functions/params'
import { HttpsError, onCall } from 'firebase-functions/v2/https'
import {
  generateAuthenticationOptions, generateRegistrationOptions,
  verifyAuthenticationResponse, verifyRegistrationResponse,
} from '@simplewebauthn/server'
import { V4_FUNCTIONS_REGION } from '../../src/config/firebase-functions'
import { assertOperationalPin } from './operational-commands'

if (getApps().length === 0) initializeApp()
const db = getFirestore()
const operationalPin = defineSecret('V4_OPERATIONAL_PIN')
const adminPin = defineSecret('V4_ADMINISTRATION_PIN')
const collection = (name: string) => db.collection('v4_webauthn_' + name)
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const random = () => randomBytes(32).toString('base64url')
const deny = () => new HttpsError('permission-denied', 'La llave o la sesión de Operativa no es válida.')

function configuration() {
  const origin = process.env.V4_WEBAUTHN_ORIGIN
  if (process.env.V4_WEBAUTHN_ENABLED !== 'true' || !origin) return null
  let url: URL
  try { url = new URL(origin) } catch { return null }
  if (url.origin !== origin || (url.protocol !== 'https:' && !(url.hostname === 'localhost' && process.env.FUNCTIONS_EMULATOR === 'true'))) return null
  const generation = process.env.V4_WEBAUTHN_GENERATION
  return generation ? { origin, rpID: url.hostname, generation } : null
}

export async function assertOperationalAccess(
  command: { pin?: unknown; operationalSession?: unknown }, uid: string, pin: string, origin: string | undefined,
) {
  if (command.operationalSession === undefined) {
    assertOperationalPin(command.pin, pin)
    return
  }
  const config = configuration()
  if (!config || origin !== config.origin || command.pin !== undefined || typeof command.operationalSession !== 'string' ||
      !/^[\w-]{43}$/.test(command.operationalSession)) throw deny()
  const session = (await collection('sessions').doc(hash(command.operationalSession)).get()).data()
  if (!session || session.uid !== uid || session.expiresAt <= Date.now() || session.revoked || session.scope !== 'operational' || session.generation !== config.generation) throw deny()
  const credential = (await collection('credentials').doc(session.credential).get()).data()
  if (!credential || credential.revoked || credential.rpID !== config.rpID) throw deny()
}

async function rateLimit(key: string, limit: number) {
  const now = Date.now()
  const window = Math.floor(now / 60_000)
  const ref = collection('limits').doc(hash(key))
  await db.runTransaction(async (tx) => {
    const current = (await tx.get(ref)).data()
    const attempts = current?.window === window ? current.attempts : 0
    if (attempts >= limit) throw new HttpsError('resource-exhausted', 'Demasiados intentos. Espera un minuto.')
    tx.set(ref, { window, attempts: attempts + 1 })
  })
}

function checkPin(actual: unknown, expected: string) {
  if (typeof actual !== 'string' || actual.length > 128 || !expected ||
      !timingSafeEqual(Buffer.from(hash(actual), 'hex'), Buffer.from(hash(expected), 'hex'))) throw deny()
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !/^[\w-]{43}$/.test(value)) throw deny()
  return value
}

export const operationalPasskeysV4 = onCall({
  region: V4_FUNCTIONS_REGION, secrets: [operationalPin, adminPin],
}, async (request) => {
  const uid = request.auth?.uid
  if (!uid) throw new HttpsError('unauthenticated', 'Se requiere una sesión Firebase autenticada.')
  const config = configuration()
  const data = request.data
  if (data?.action === 'status') return { enabled: !!config }
  if (!config || request.rawRequest.get('Origin') !== config.origin) throw deny()
  const { origin, rpID, generation } = config
  if (!data || typeof data !== 'object') throw deny()
  const ip = request.rawRequest.ip ?? 'unknown'
  if (data.action === 'lock') {
    const ref = collection('sessions').doc(hash(id(data.token)))
    await db.runTransaction(async tx => {
      const session = (await tx.get(ref)).data()
      if (session?.uid === uid) tx.update(ref, { revoked: true })
    })
    return { ok: true }
  }
  if (data.action === 'list' || data.action === 'revoke') {
    await rateLimit('admin:' + ip, 15)
    checkPin(data.pin, adminPin.value())
    const credentials = collection('credentials')
    if (data.action === 'revoke') {
      const ref = credentials.doc(id(data.id))
      await db.runTransaction(async tx => {
        const current = (await tx.get(ref)).data()
        if (!current || current.rpID !== rpID) throw deny()
        tx.update(ref, { revoked: true })
      })
      return { ok: true }
    }
    const result = await credentials.where('rpID', '==', rpID).get()
    return { credentials: result.docs.map(doc => {
      const { name, createdAt, lastUsedAt, revoked } = doc.data()
      return { id: doc.id, name, createdAt, lastUsedAt, revoked }
    }) }
  }
  if (data.action === 'start-registration' || data.action === 'start-authentication') {
    const registration = data.action === 'start-registration'
    await rateLimit((registration ? 'enroll:' : 'auth:') + ip, registration ? 8 : 35)
    if (registration) checkPin(data.pin, operationalPin.value())
    const userID = random()
    const options = registration ? await generateRegistrationOptions({
      rpName: 'Gastos del Grupo V4.1', rpID,
      userID: Buffer.from(userID, 'base64url'), userName: 'Operativa-' + userID.slice(0, 8),
      attestationType: 'none',
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    }) : await generateAuthenticationOptions({ rpID, allowCredentials: [], userVerification: 'required' })
    const challengeId = random()
    const expiresAt = Date.now() + 120_000
    await collection('challenges').doc(challengeId).create({
      uid, rpID, origin, generation, registration, challenge: options.challenge, userID, expiresAt, deleteAt: new Date(expiresAt),
      name: typeof data.name === 'string' ? data.name.trim().slice(0, 60) || 'Llave de Operativa' : 'Llave de Operativa',
    })
    return { challengeId, options }
  }
  if (data.action !== 'finish-registration' && data.action !== 'finish-authentication') throw deny()
  const registration = data.action === 'finish-registration'
  await rateLimit('finish:' + ip, 45)
  const ref = collection('challenges').doc(id(data.challengeId))
  const challenge = await db.runTransaction(async tx => {
    const value = (await tx.get(ref)).data()
    if (!value || value.uid !== uid || value.expiresAt <= Date.now() || value.registration !== registration ||
        value.origin !== origin || value.rpID !== rpID || value.generation !== generation) throw deny()
    tx.delete(ref)
    return value
  })
  const credentialID = data.response?.id
  if (typeof credentialID !== 'string' || credentialID.length > 1400 || !/^[\w-]+$/.test(credentialID)) throw deny()
  const credentialRef = collection('credentials').doc(
    createHash('sha256').update(credentialID).digest('base64url'),
  )
  const options = {
    response: data.response, expectedChallenge: challenge.challenge,
    expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
  }
  try {
    const encoded = data.response.response?.clientDataJSON
    if (typeof encoded !== 'string' || encoded.length > 8192) throw deny()
    const clientData = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf8'))
    if (clientData.crossOrigin === true || clientData.topOrigin !== undefined) throw deny()
    if (registration) {
      const result = await verifyRegistrationResponse(options)
      if (!result.verified || result.registrationInfo.credential.id !== credentialID) throw deny()
      const key = result.registrationInfo.credential
      await credentialRef.create({
        credentialID, rpID, createdAt: Date.now(), lastUsedAt: null, revoked: false,
        name: challenge.name, userID: challenge.userID,
        publicKey: Buffer.from(key.publicKey).toString('base64url'), counter: key.counter,
      })
      return { ok: true }
    }
    const token = random()
    return await db.runTransaction(async tx => {
      const key = (await tx.get(credentialRef)).data()
      if (!key || key.revoked || key.rpID !== rpID || key.credentialID !== credentialID || data.response.response?.userHandle !== key.userID) throw deny()
      const result = await verifyAuthenticationResponse({
        ...options,
        credential: { id: credentialID, publicKey: Buffer.from(key.publicKey, 'base64url'), counter: key.counter },
      })
      if (!result.verified) throw deny()
      const expiresAt = Date.now() + 30 * 60_000
      tx.update(credentialRef, { counter: result.authenticationInfo.newCounter, lastUsedAt: Date.now() })
      tx.create(collection('sessions').doc(hash(token)), { uid, credential: credentialRef.id, scope: 'operational', generation, expiresAt, deleteAt: new Date(expiresAt), revoked: false })
      return { token, expiresAt }
    })
  } catch {
    throw deny()
  }
})

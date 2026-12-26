import * as crypto from 'crypto'

import { FORM_ENCRYPTION_KEY } from '@environments'

import { mapToObject } from './map-to-object'

/** Integration settings that grant access to an outside account. */
export const SECRET_SETTING_NAMES = [
  'accessToken',
  'apiKey',
  'apiToken',
  'botToken',
  'clientSecret',
  'privateKey',
  'refreshToken',
  'token',
  // Slack, Discord, Lark and Zapier: whoever knows the URL can post to it.
  'webhookUrl'
]

const PREFIX = 'enc:v1:'
const MASK = '••••••••'
const IV_BYTES = 12
const TAG_BYTES = 16
const MIN_KEY_LENGTH = 16

type Config = Record<string, any>

/**
 * Placeholder keys such as "key2" from .env.example protect nothing, and encrypting with one would
 * make every credential unreadable once it is replaced by a real key.
 */
export function canEncryptSecrets(secret = FORM_ENCRYPTION_KEY): boolean {
  return typeof secret === 'string' && secret.trim().length >= MIN_KEY_LENGTH
}

function getKey(secret: string): Buffer {
  return crypto.createHmac('sha256', secret).update('integration-credentials').digest()
}

export function isEncryptedSecret(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(PREFIX)
}

export function encryptSecret(value: string, secret = FORM_ENCRYPTION_KEY): string {
  if (!canEncryptSecrets(secret)) return value

  const iv = crypto.randomBytes(IV_BYTES)
  const cipher = crypto.createCipheriv('aes-256-gcm', getKey(secret), iv)
  const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()])

  return PREFIX + Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}

/** Values saved before encryption was introduced are returned as they are. */
export function decryptSecret(value: string, secret = FORM_ENCRYPTION_KEY): string {
  if (!isEncryptedSecret(value)) return value

  try {
    const data = Buffer.from(value.slice(PREFIX.length), 'base64')
    const decipher = crypto.createDecipheriv(
      'aes-256-gcm',
      getKey(secret),
      data.subarray(0, IV_BYTES),
      { authTagLength: TAG_BYTES }
    )
    decipher.setAuthTag(data.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))

    return Buffer.concat([
      decipher.update(data.subarray(IV_BYTES + TAG_BYTES)),
      decipher.final()
    ]).toString('utf8')
  } catch {
    throw new Error(
      'Saved credentials could not be decrypted, probably because FORM_ENCRYPTION_KEY changed. Enter them again in the integration settings.'
    )
  }
}

function mapSecrets(config: unknown, convert: (value: string) => string): Config {
  const result: Config = { ...mapToObject<Config>(config) }

  for (const name of SECRET_SETTING_NAMES) {
    if (typeof result[name] === 'string' && result[name] !== '') {
      result[name] = convert(result[name])
    }
  }

  return result
}

export function encryptConfig(config: unknown): Config {
  return mapSecrets(config, value => encryptSecret(value))
}

export function decryptConfig(config: unknown): Config {
  return mapSecrets(config, value => decryptSecret(value))
}

/** Hides a credential. URLs keep their host, so that people can tell which service is connected. */
export function maskSecret(value: string): string {
  try {
    const url = new URL(value)
    if (url.protocol === 'https:' || url.protocol === 'http:') {
      return `${url.protocol}//${url.host}/${MASK}`
    }
  } catch {}

  return MASK
}

/** The version of a stored config that may leave the server. */
export function maskConfig(config: unknown): Config {
  return mapSecrets(config, value => {
    try {
      return maskSecret(decryptSecret(value))
    } catch {
      // Shown as empty, because the credential has to be entered again.
      return ''
    }
  })
}

/**
 * Settings forms send masked credentials back unchanged. Replaces those with the stored value and
 * returns the names of masked values that do not match anything stored.
 */
export function restoreMaskedSecrets(
  config: Config,
  storedConfig: unknown
): { config: Config; unresolved: string[] } {
  const masked = maskConfig(storedConfig)
  const stored = mapToObject<Config>(storedConfig)
  const unresolved: string[] = []
  const result = { ...config }

  for (const name of SECRET_SETTING_NAMES) {
    const value = result[name]
    if (typeof value !== 'string' || !value.includes(MASK)) continue

    if (value.trim() === masked[name]) {
      result[name] = decryptSecret(stored[name])
    } else {
      unresolved.push(name)
    }
  }

  return { config: result, unresolved }
}

import { FieldKindEnum } from '@kyndform/shared-types-enums'
import got from 'got'

import { parsePlainAnswer } from '@kyndform/answer-utils'
import { helper } from '@kyndform/utils'
import { FormModel, SubmissionModel } from '@model'
import { skipDelivery } from '@utils'

export interface PodiumConfig {
  apiToken: string
  locationUid: string
  customTag?: string
  customTags?: string
  defaultLeadName?: string
  attributeMappings?: Record<string, string>
  useGlobalConnection?: boolean
  refreshToken?: string
  clientId?: string
  clientSecret?: string
}

interface RunArgs {
  config: PodiumConfig
  submission: SubmissionModel
  form: FormModel
  onConfigUpdate?: (updates: Record<string, any>) => Promise<void>
  /**
   * Runs a token refresh while holding the lock for these credentials. The callback receives the
   * credentials as currently stored, which another job may already have refreshed.
   */
  withLatestConfig?: <T>(callback: (latest: PodiumConfig) => Promise<T>) => Promise<T>
}

export interface PodiumContactPayload {
  name: string
  email?: string
  phoneNumber?: string
  locations: string[]
  tags?: string[]
  contactStatus?: {
    name: string
  }
  attributes?: Array<{
    uid: string
    value: string
  }>
}

export function cleanPropertyKey(title: string): string {
  if (!title) return ''
  return title.replace(/\s*\*+\s*$/, '').trim()
}

// "What's your name?", "Your full name", "First name", "Name *"
const NAME_QUESTION =
  /^(?:(?:what(?:['\u2019]s| is)|please|enter|tell us|may we have|can we have)\s+)*(?:(?:your|the|contact|lead|customer|client)\s+)*(full |first |last |family |given |preferred )?(?:sur)?name\b/i
// The same question inside a longer sentence: "Hi there! What is your name?"
const NAME_IN_SENTENCE = /\b(?:your|full|first)\s+name\b/i
const LAST_NAME_QUESTION = /\b(?:last|family)\s+name\b|\bsurname\b/i
// "Name of your company", "First name of your partner"
const NOT_THE_LEAD = /\bname\s+(?:of|for)\b/i
// Quiz intro screens that ask for the visitor's name without using the word "name".
const INTRO_QUESTION = /find\s+the\s+perfect|dream\s+style/i

function findLeadName(answers: SubmissionModel['answers']): string {
  if (!Array.isArray(answers)) return ''

  for (const a of answers) {
    if (a.kind === FieldKindEnum.FULL_NAME && a.value && typeof a.value === 'object') {
      const name = [a.value.firstName, a.value.lastName]
        .map(part => part?.trim())
        .filter(Boolean)
        .join(' ')
      if (name) return name
    }
  }

  const texts = answers
    .filter(a => typeof a.title === 'string' && typeof a.value === 'string' && a.value.trim())
    .map(a => ({ title: String(a.title).trim(), value: a.value.trim() }))
  const candidates = texts.filter(a => !NOT_THE_LEAD.test(a.title))
  const exact = candidates.filter(a => NAME_QUESTION.test(a.title))
  const named = exact.length ? exact : candidates.filter(a => NAME_IN_SENTENCE.test(a.title))
  const last = named.find(a => LAST_NAME_QUESTION.test(a.title))
  const first = named.find(a => a !== last && !LAST_NAME_QUESTION.test(a.title))

  if (first && last && /\bfirst\s+name\b|\bgiven\s+name\b/i.test(first.title)) {
    return `${first.value} ${last.value}`
  }

  return first?.value || last?.value || texts.find(a => INTRO_QUESTION.test(a.title))?.value || ''
}

export function extractPodiumData(submission: SubmissionModel, config?: PodiumConfig) {
  let email = ''
  let phone = ''
  const attributes: Array<{ uid?: string; name: string; value: string }> = []
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

  if (Array.isArray(submission.answers)) {
    for (const a of submission.answers) {
      if (a.kind === FieldKindEnum.EMAIL && helper.isEmail(a.value)) {
        email = String(a.value).trim().toLowerCase()
      } else if (a.kind === FieldKindEnum.PHONE_NUMBER && a.value) {
        phone = typeof a.value === 'object' ? a.value.phone : String(a.value)
      } else if (!email && a.title && /email/i.test(a.title) && helper.isEmail(a.value)) {
        email = String(a.value).trim().toLowerCase()
      }

      if (a.title) {
        const plainValue = parsePlainAnswer(a)
        const valueToSave =
          plainValue !== undefined && plainValue !== null && plainValue !== ''
            ? plainValue
            : typeof a.value === 'object' && a.value !== null
              ? JSON.stringify(a.value)
              : a.value

        if (valueToSave !== undefined && valueToSave !== null && valueToSave !== '') {
          const cleanTitle = cleanPropertyKey(a.title)
          if (cleanTitle) {
            const attrObj: { uid?: string; name: string; value: string } = {
              name: cleanTitle.slice(0, 100),
              value: String(valueToSave).slice(0, 500)
            }
            const possibleUid =
              (a as any).uid ||
              (a as any).attributeUid ||
              config?.attributeMappings?.[cleanTitle] ||
              config?.attributeMappings?.[a.title]

            if (
              possibleUid &&
              typeof possibleUid === 'string' &&
              uuidRegex.test(possibleUid.trim())
            ) {
              attrObj.uid = possibleUid.trim()
            }
            attributes.push(attrObj)
          }
        }
      }
    }
  }

  return { email, fullName: findLeadName(submission.answers), phone, attributes }
}

export function buildPodiumContactPayload(
  config: PodiumConfig,
  submission: SubmissionModel,
  form?: FormModel
): PodiumContactPayload | null {
  if (!config?.apiToken || !config?.locationUid) {
    return null
  }

  const { email, fullName, phone, attributes } = extractPodiumData(submission, config)

  // Podium requires at least an email or a phone number to create/upsert a contact
  if (!email && !phone) {
    return null
  }

  const cleanLocationUid = config.locationUid.trim()

  // Determine lead name with prioritized fallback:
  // 1. Explicitly answered name in form
  // 2. Custom default lead name from integration settings
  // 3. Submitter email username prefix
  // 4. Form Name + " Lead"
  // 5. "Website Lead"
  let leadName = fullName
  if (!leadName) {
    if (config.defaultLeadName?.trim()) {
      leadName = config.defaultLeadName.trim()
    } else if (email) {
      const username = email.split('@')[0]
      leadName = username.charAt(0).toUpperCase() + username.slice(1)
    } else if (form?.name?.trim()) {
      leadName = `${form.name.trim()} Lead`
    } else {
      leadName = 'Website Lead'
    }
  }

  const payload: PodiumContactPayload = {
    name: leadName,
    locations: [cleanLocationUid],
    contactStatus: {
      name: 'New Lead'
    }
  }

  // In Podium v4, attributes require an existing Podium attribute UUID { uid: string, value: string }.
  // Plain { name, value } objects are rejected by Podium with "/attributes/0/uid has Missing field: uid".
  const validAttributes = attributes
    .filter((a): a is { uid: string; name: string; value: string } => Boolean(a?.uid))
    .map(a => ({ uid: a.uid, value: a.value }))
  if (validAttributes.length > 0) {
    payload.attributes = validAttributes
  }

  // In Podium v4, tags must be UUIDs. Parse single or multiple comma-separated UUID tags.
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const rawTags = [config.customTag, config.customTags].filter(Boolean).join(',')
  if (rawTags.trim()) {
    const parsedTags = Array.from(
      new Set(
        rawTags
          .split(/[\s,]+/)
          .map(t => t.trim())
          .filter(t => uuidRegex.test(t))
      )
    )
    if (parsedTags.length > 0) {
      payload.tags = parsedTags
    }
  }

  if (email) {
    payload.email = email
  }

  if (phone) {
    // E.164 cleaning: retain leading + and digits; only default to +1 for 10-digit US/CA numbers
    const cleanedPhone = phone.replace(/[^\d+]/g, '')
    if (cleanedPhone.startsWith('+')) {
      payload.phoneNumber = cleanedPhone
    } else if (cleanedPhone.length === 10) {
      payload.phoneNumber = `+1${cleanedPhone}`
    } else if (cleanedPhone.length === 11 && cleanedPhone.startsWith('1')) {
      payload.phoneNumber = `+${cleanedPhone}`
    } else if (cleanedPhone.length >= 7) {
      payload.phoneNumber = `+${cleanedPhone}`
    }
  }

  return payload
}

const CONTACTS_URL = 'https://api.podium.com/v4/contacts'
const TOKEN_URL = 'https://api.podium.com/oauth/token'

function cleanToken(token: string): string {
  return token.trim().replace(/^Bearer\s+/i, '')
}

function canRefresh(config: PodiumConfig): boolean {
  return Boolean(
    config.refreshToken?.trim() && config.clientId?.trim() && config.clientSecret?.trim()
  )
}

async function postContact(token: string, payload: PodiumContactPayload) {
  try {
    const res: any = await got.post(CONTACTS_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/json',
        'Content-Type': 'application/json'
      },
      json: payload,
      responseType: 'json',
      timeout: 15000,
      retry: 0
    })

    return {
      endpointUrl: CONTACTS_URL,
      requestMethod: 'POST',
      requestPayload: payload,
      responseStatus: res?.statusCode,
      responseBody: res?.body
    }
  } catch (err: any) {
    err.diagnosticUrl = CONTACTS_URL
    err.diagnosticMethod = 'POST'
    err.diagnosticPayload = payload
    throw err
  }
}

/**
 * Creates the contact. Podium rejects the whole request (400 or 500) when a tag or attribute UID
 * is unknown, so in that case the lead is saved without them rather than lost.
 */
async function createContact(token: string, payload: PodiumContactPayload) {
  try {
    return { response: await postContact(token, payload), tagsApplied: true }
  } catch (err: any) {
    const status = err?.response?.statusCode

    if (![400, 500].includes(status) || !(payload.tags?.length || payload.attributes?.length)) {
      throw err
    }

    const { tags: _tags, attributes: _attributes, ...corePayload } = payload

    try {
      return { response: await postContact(token, corePayload), tagsApplied: false }
    } catch {
      throw err
    }
  }
}

async function requestNewToken(
  config: PodiumConfig
): Promise<{ apiToken: string; refreshToken?: string }> {
  const params = {
    grant_type: 'refresh_token',
    client_id: config.clientId!.trim(),
    client_secret: config.clientSecret!.trim(),
    refresh_token: config.refreshToken!.trim()
  }
  const options = { responseType: 'json' as const, timeout: 10000, retry: 0 }
  let res: any

  try {
    // Standard OAuth 2.0 uses application/x-www-form-urlencoded
    res = await got.post(TOKEN_URL, { ...options, form: params })
  } catch (err: any) {
    // Only fall back when Podium rejected the format. After a timeout the refresh token may already
    // be spent, and the next attempt has to read the stored credentials again.
    if (!err?.response) throw err
    res = await got.post(TOKEN_URL, { ...options, json: params })
  }

  if (!res?.body?.access_token) {
    throw new Error('Podium did not return a new access token')
  }

  return {
    apiToken: cleanToken(String(res.body.access_token)),
    ...(res.body.refresh_token ? { refreshToken: String(res.body.refresh_token).trim() } : {})
  }
}

export default {
  id: 'podium',
  name: 'Podium',
  icon: '/static/podium.svg',
  description:
    'Automatically sync form submitters and leads directly into Podium Contacts & Conversations.',
  settings: [
    {
      type: 'text',
      name: 'apiToken',
      label: 'Podium API Access Token',
      placeholder: 'Bearer eyJhbGciOi...',
      required: true,
      description:
        'Podium API Bearer access token generated from your Podium Developer Application with write_contacts permission.'
    },
    {
      type: 'text',
      name: 'locationUid',
      label: 'Location UID',
      placeholder: '00000000-0000-0000-0000-000000000000',
      required: true,
      description:
        'The Location UID from your Podium account URL (e.g. 00000000-0000-0000-0000-000000000000).'
    },
    {
      type: 'text',
      name: 'defaultLeadName',
      label: 'Default Lead Name (Fallback)',
      placeholder: 'e.g. Diamond Quiz Lead',
      required: false,
      description:
        'Custom contact name used when the form has no name field. If left blank, defaults to "{Form Name} Lead".'
    },
    {
      type: 'text',
      name: 'customTag',
      label: 'Automation Trigger Tag(s) (UUID)',
      placeholder: '00000000-0000-0000-0000-000000000000',
      required: false,
      description:
        'Podium Tag UID(s) to assign to contacts for targeted automations. Supports multiple comma-separated UUIDs.'
    },
    {
      type: 'text',
      name: 'refreshToken',
      label: 'OAuth Refresh Token',
      placeholder: 'Your OAuth refresh token',
      required: false,
      description:
        'Used to automatically generate a fresh access token whenever the current token expires.'
    },
    {
      type: 'text',
      name: 'clientId',
      label: 'OAuth Client ID',
      placeholder: 'Your OAuth client ID',
      required: false,
      description: 'Your Podium Developer App Client ID for automatic token refresh.'
    },
    {
      type: 'text',
      name: 'clientSecret',
      label: 'OAuth Client Secret',
      placeholder: 'Your OAuth client secret',
      required: false,
      description: 'Your Podium Developer App Client Secret for automatic token refresh.'
    }
  ],
  run: async ({ config, submission, form, onConfigUpdate, withLatestConfig }: RunArgs) => {
    if (!config?.apiToken || !config?.locationUid) {
      return skipDelivery('Missing Podium API token or location UID')
    }

    const payload = buildPodiumContactPayload(config, submission, form)
    if (!payload) {
      return skipDelivery('Submission has neither email nor phone number')
    }

    let token = cleanToken(config.apiToken)
    let result: Awaited<ReturnType<typeof createContact>>

    try {
      result = await createContact(token, payload)
    } catch (err: any) {
      if (err?.response?.statusCode !== 401) {
        throw err
      }

      if (!canRefresh(config)) {
        err.message =
          'Podium API access token has expired (401 Unauthorized). Please update the access token in integration settings, or configure OAuth Client ID, Secret, and Refresh Token for automatic token renewal.'
        throw err
      }

      const refresh = async (latest: PodiumConfig) => {
        const latestToken = cleanToken(latest.apiToken || '')

        // Another submission refreshed the shared token while this one was waiting.
        if (latestToken && latestToken !== token) {
          return latestToken
        }

        const updates = await requestNewToken(latest)
        await onConfigUpdate?.(updates)
        return updates.apiToken
      }

      try {
        token = withLatestConfig ? await withLatestConfig(refresh) : await refresh(config)
      } catch (refreshErr: any) {
        const detail =
          refreshErr?.response?.body?.message ||
          refreshErr?.response?.body?.error_description ||
          refreshErr?.message ||
          'unknown error'
        err.message = `Podium access token expired and auto-refresh failed (${detail}). Please verify OAuth Refresh Token credentials in integration settings.`
        throw err
      }

      result = await createContact(token, payload)
    }

    const { response, tagsApplied } = result

    if (!tagsApplied && payload.tags?.length) {
      const body = response.responseBody as any
      const contactUid =
        body?.data?.uid || body?.uid || payload.email || (payload.phoneNumber as string)

      for (const tagUid of payload.tags) {
        try {
          await got.post(
            `${CONTACTS_URL}/${encodeURIComponent(contactUid)}/tags/${encodeURIComponent(tagUid)}`,
            {
              headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' },
              responseType: 'json',
              timeout: 10000
            }
          )
        } catch {
          // Tagging errors (e.g. tag doesn't exist in Podium) are non-fatal
        }
      }
    }

    return response
  }
}

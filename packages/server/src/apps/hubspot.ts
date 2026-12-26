import { FieldKindEnum } from '@kyndform/shared-types-enums'

import { helper } from '@kyndform/utils'
import { FormModel, SubmissionModel } from '@model'
import { sendIntegrationRequest, skipDelivery } from '@utils'

export interface HubspotConfig {
  accessToken: string
}

interface RunArgs {
  config: HubspotConfig
  submission: SubmissionModel
  form: FormModel
}

export default {
  id: 'hubspot',
  name: 'HubSpot',
  description: 'Create or update contacts in HubSpot CRM from form submissions.',
  icon: '/static/hubspot.svg',
  settings: [
    {
      type: 'textarea',
      name: 'accessToken',
      label: 'HubSpot Private App Access Token',
      placeholder: 'pat-na1-XXXXXXXX-XXXX-XXXX-XXXX-XXXXXXXXXXXX',
      required: true,
      description:
        'Create a Private App in HubSpot Settings > Integrations > Private Apps with crm.objects.contacts.write scope'
    }
  ],
  run: async ({ config, submission }: RunArgs) => {
    if (!config?.accessToken) return skipDelivery('Missing HubSpot access token')

    let email = ''
    let firstname = ''
    let lastname = ''
    let phone = ''
    let company = ''

    if (Array.isArray(submission.answers)) {
      for (const a of submission.answers) {
        if (a.kind === FieldKindEnum.EMAIL && helper.isEmail(a.value)) {
          email = String(a.value).trim().toLowerCase()
        } else if (a.kind === FieldKindEnum.FULL_NAME && a.value && typeof a.value === 'object') {
          firstname = a.value.firstName || ''
          lastname = a.value.lastName || ''
        } else if (a.kind === FieldKindEnum.PHONE_NUMBER && a.value) {
          phone = typeof a.value === 'object' ? a.value.phone : String(a.value)
        } else if (a.title && /company|organization/i.test(a.title)) {
          company = String(a.value || '')
        }
      }
    }

    if (!email) return skipDelivery('Submission does not contain a valid email address')

    const properties: Record<string, string> = {
      email,
      ...(firstname ? { firstname } : {}),
      ...(lastname ? { lastname } : {}),
      ...(phone ? { phone } : {}),
      ...(company ? { company } : {})
    }

    const url = 'https://api.hubapi.com/crm/v3/objects/contacts'
    const headers = {
      Authorization: `Bearer ${config.accessToken}`,
      'Content-Type': 'application/json'
    }

    try {
      return await sendIntegrationRequest({ url, headers, json: { properties } })
    } catch (err: any) {
      // 409 means the contact already exists, so update it instead of failing the delivery.
      if (err?.response?.statusCode !== 409) {
        throw err
      }
    }

    return sendIntegrationRequest({
      method: 'patch',
      url: `${url}/${encodeURIComponent(email)}?idProperty=email`,
      headers,
      json: { properties }
    })
  }
}

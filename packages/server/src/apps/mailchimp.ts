import { FieldKindEnum } from '@kyndform/shared-types-enums'

import { helper } from '@kyndform/utils'
import { FormModel, SubmissionModel } from '@model'
import { md5, sendIntegrationRequest, skipDelivery } from '@utils'

export interface MailchimpConfig {
  apiKey: string
  listId: string
}

interface RunArgs {
  config: MailchimpConfig
  submission: SubmissionModel
  form: FormModel
}

export default {
  id: 'mailchimp',
  name: 'Mailchimp',
  description: 'Add new respondents and form leads as subscribers to your Mailchimp Audience.',
  icon: '/static/mailchimp.svg',
  settings: [
    {
      type: 'text',
      name: 'apiKey',
      label: 'Mailchimp API Key',
      placeholder: 'e.g. 1a2b3c4d5e6f7g8h9i0j-us1',
      required: true,
      description: 'API key from your Mailchimp Account Settings > Extras > API keys'
    },
    {
      type: 'text',
      name: 'listId',
      label: 'Audience / List ID',
      placeholder: 'e.g. a1b2c3d4e5',
      required: true,
      description: 'Unique ID of the Audience in Mailchimp Audience Settings'
    }
  ],
  run: async ({ config, submission }: RunArgs) => {
    if (!config?.apiKey || !config?.listId) {
      return skipDelivery('Missing Mailchimp API key or audience ID')
    }

    const datacenter = config.apiKey.split('-')[1] || 'us1'

    // Look for email and name fields in answers
    let email = ''
    let firstName = ''
    let lastName = ''

    if (Array.isArray(submission.answers)) {
      for (const a of submission.answers) {
        if (a.kind === FieldKindEnum.EMAIL && helper.isEmail(a.value)) {
          email = String(a.value).trim().toLowerCase()
        } else if (a.kind === FieldKindEnum.FULL_NAME && a.value && typeof a.value === 'object') {
          firstName = a.value.firstName || ''
          lastName = a.value.lastName || ''
        } else if (a.title && /email/i.test(a.title) && helper.isEmail(a.value)) {
          email = String(a.value).trim().toLowerCase()
        }
      }
    }

    if (!email) return skipDelivery('Submission does not contain a valid email address')

    const url = `https://${datacenter}.api.mailchimp.com/3.0/lists/${config.listId}/members/${md5(email)}`

    // PUT adds new contacts and updates existing ones. `status_if_new` keeps the current status of
    // existing contacts, so nobody who unsubscribed is subscribed again.
    return sendIntegrationRequest({
      method: 'put',
      url,
      headers: {
        Authorization: `Basic ${Buffer.from(`any:${config.apiKey}`).toString('base64')}`,
        'Content-Type': 'application/json'
      },
      json: {
        email_address: email,
        status_if_new: 'subscribed',
        merge_fields: {
          ...(firstName ? { FNAME: firstName } : {}),
          ...(lastName ? { LNAME: lastName } : {})
        }
      }
    })
  }
}

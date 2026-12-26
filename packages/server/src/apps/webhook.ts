import got from 'got'

import { assertSafeOutboundRequest, skipDelivery } from '@utils'

export const WEBHOOK_MAX_RESPONSE_BYTES = 64 * 1024

interface WebhookResponseStream extends AsyncIterable<Buffer | string> {
  destroy(error?: Error): void
}

export async function readLimitedWebhookResponse(
  response: WebhookResponseStream,
  maxBytes = WEBHOOK_MAX_RESPONSE_BYTES
): Promise<string> {
  const chunks: Buffer[] = []
  let totalBytes = 0

  for await (const chunk of response) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    totalBytes += buffer.length

    if (totalBytes > maxBytes) {
      response.destroy()
      throw new Error(`Webhook response exceeds the ${maxBytes} byte limit`)
    }

    chunks.push(buffer)
  }

  return Buffer.concat(chunks, totalBytes).toString('utf8')
}

export default {
  id: 'webhook',
  name: 'Webhook',
  description:
    "With webhooks integration, you can send every submission straight to any URL as soon as it's submitted.",
  icon: '/static/webhook.png',
  settings: [
    {
      type: 'url',
      name: 'endpointUrl',
      label: 'Endpoint URL',
      placeholder: 'https://webhook.example.com',
      required: true
    }
  ],
  run: async ({ config, submission, form }) => {
    if (!config?.endpointUrl) return skipDelivery('Missing webhook endpoint URL')

    const { lookup, url: endpointUrl } = await assertSafeOutboundRequest(config.endpointUrl)
    const payload = {
      id: submission.id,
      formId: form.id,
      formName: form.name,
      fields: form.fields,
      answers: submission.answers,
      hiddenFields: submission.hiddenFields,
      variables: submission.variables
    }
    // The form definition is large and identical for every delivery, so leave it out of the log.
    const { fields: _fields, ...loggedPayload } = payload
    let responseStatus: number | undefined

    try {
      const response = got.stream.post(endpointUrl.toString(), {
        followRedirect: false,
        lookup,
        retry: 0,
        timeout: {
          connect: 5_000,
          secureConnect: 5_000,
          send: 5_000,
          response: 10_000,
          socket: 10_000,
          request: 15_000
        },
        json: payload
      })

      response.once('response', res => {
        responseStatus = res.statusCode
      })

      const responseBody = await readLimitedWebhookResponse(response)

      return {
        endpointUrl: endpointUrl.toString(),
        requestMethod: 'POST',
        requestPayload: loggedPayload,
        responseStatus,
        responseBody
      }
    } catch (err: any) {
      err.diagnosticUrl = endpointUrl.toString()
      err.diagnosticMethod = 'POST'
      err.diagnosticPayload = loggedPayload
      throw err
    }
  }
}

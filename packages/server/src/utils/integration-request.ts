import got from 'got'

export interface IntegrationRunResult {
  skipped?: boolean
  reason?: string
  endpointUrl?: string
  requestMethod?: string
  requestPayload?: unknown
  responseStatus?: number
  responseBody?: unknown
}

interface IntegrationRequestOptions {
  method?: 'post' | 'put' | 'patch'
  url: string
  /** Recorded in delivery logs instead of `url`, for URLs that embed a credential. */
  logUrl?: string
  headers?: Record<string, string>
  json: Record<string, any>
  lookup?: any
  timeout?: number
}

export function skipDelivery(reason: string): IntegrationRunResult {
  return { skipped: true, reason }
}

/**
 * Sends one integration request and reports what really happened, so that delivery logs never
 * have to guess. Failures are rethrown with the request details the queue records.
 */
export async function sendIntegrationRequest({
  method = 'post',
  url,
  logUrl = url,
  headers,
  json,
  lookup,
  timeout = 15_000
}: IntegrationRequestOptions): Promise<IntegrationRunResult> {
  const requestMethod = method.toUpperCase()

  try {
    const res = await got[method](url, { headers, json, lookup, timeout, retry: 0 })

    return {
      endpointUrl: logUrl,
      requestMethod,
      requestPayload: json,
      responseStatus: res.statusCode,
      responseBody: res.body
    }
  } catch (err: any) {
    err.diagnosticUrl = logUrl
    err.diagnosticMethod = requestMethod
    err.diagnosticPayload = json
    throw err
  }
}

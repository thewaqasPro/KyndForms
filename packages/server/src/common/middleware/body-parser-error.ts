import { HttpException } from '@nestjs/common'

/**
 * Body parser reports invalid or oversized bodies as plain errors, which would otherwise reach the
 * client as a 500. Anything unexpected is passed on unchanged.
 */
export function toBodyParserException(err: any): Error {
  const status = err?.status

  if (!(status >= 400 && status < 500)) {
    return err
  }

  const message = err.type === 'entity.parse.failed' ? 'Invalid JSON in request body' : err.message
  return new HttpException({ success: false, statusCode: status, message, error: message }, status)
}

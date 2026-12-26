import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  InternalServerErrorException
} from '@nestjs/common'

import { helper } from '@kyndform/utils'
import { GqlContextType } from '@nestjs/graphql'
import { Logger } from '@utils'

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name)

  catch(exception: Error, host: ArgumentsHost): any {
    const status = exception instanceof HttpException ? exception.getStatus() : 500

    if (status < 500) {
      // Mistakes made by visitors, not faults of the server: one line, without a stack trace.
      this.logger.warn(`${status} ${this.describeRequest(host)}: ${exception.message}`)
    } else {
      this.logger.error(
        `${status} ${this.describeRequest(host)}: ${exception?.message}`,
        exception?.stack
      )
    }

    const httpException =
      exception instanceof HttpException && status >= 400 && status < 500
        ? exception
        : new InternalServerErrorException('Internal server error')

    if (host.getType<GqlContextType>() === 'graphql') {
      return httpException
    }

    const res = host.switchToHttp().getResponse()

    if (res.get('content-type') === 'text/event-stream') {
      const response = httpException.getResponse()
      let message = response as string

      if (helper.isObject(response)) {
        const responseMessage = (response as any).message
        message = helper.isArray(responseMessage) ? responseMessage[0] : responseMessage
      }

      res.sse(`data: [ERROR] ${message}\n\n`)
      return res.end()
    }

    if (!res.headersSent) {
      res.status(httpException.getStatus()).json(httpException.getResponse())
    }
  }

  private describeRequest(host: ArgumentsHost): string {
    if (host.getType<GqlContextType>() === 'graphql') {
      const info = host.getArgByIndex(3)
      return `GraphQL ${info?.fieldName || 'operation'}`
    }

    const req = host.switchToHttp().getRequest()
    // Without the query string, which can hold tokens.
    return `${req?.method || 'GET'} ${String(req?.originalUrl || req?.url || '').split('?')[0]}`
  }
}

import { ConsoleLogger, LogLevel, LoggerService } from '@nestjs/common'

import { getLogContext } from './log-context'

const LEVELS: LogLevel[] = ['fatal', 'error', 'warn', 'log', 'debug', 'verbose']

function enabledLevels(level = 'log'): LogLevel[] {
  const index = LEVELS.indexOf(level as LogLevel)
  return LEVELS.slice(0, (index < 0 ? LEVELS.indexOf('log') : index) + 1)
}

/** Readable output, with the current request or submission ID at the end of each line. */
export class TextLogger extends ConsoleLogger {
  protected printMessages(messages: unknown[], ...rest: any[]): void {
    const context = Object.entries(getLogContext())
      .map(([key, value]) => `${key}=${value}`)
      .join(' ')

    super.printMessages(
      context
        ? messages.map(row => (typeof row === 'string' ? `${row} [${context}]` : row))
        : messages,
      ...rest
    )
  }
}

/** One JSON object per line, for log tools that search and filter by field. */
export class JsonLogger implements LoggerService {
  constructor(
    private readonly levels: LogLevel[],
    private readonly write = (line: string) => void process.stdout.write(`${line}\n`)
  ) {}

  log(message: any, ...params: any[]) {
    this.print('log', message, params)
  }

  fatal(message: any, ...params: any[]) {
    this.print('fatal', message, params)
  }

  error(message: any, ...params: any[]) {
    this.print('error', message, params)
  }

  warn(message: any, ...params: any[]) {
    this.print('warn', message, params)
  }

  debug(message: any, ...params: any[]) {
    this.print('debug', message, params)
  }

  verbose(message: any, ...params: any[]) {
    this.print('verbose', message, params)
  }

  private print(level: LogLevel, message: any, params: any[]) {
    if (!this.levels.includes(level)) return

    // Nest passes the logger name last, and for errors the stack before it.
    const rest = params.filter(param => param !== undefined)
    const logger = typeof rest[rest.length - 1] === 'string' ? rest.pop() : undefined
    const stack =
      message instanceof Error
        ? message.stack
        : rest.find(param => typeof param === 'string' && /\n\s+at /.test(param))
    let text = message instanceof Error ? message.message : message

    if (typeof text !== 'string') {
      try {
        text = JSON.stringify(text)
      } catch {
        text = String(text)
      }
    }

    this.write(
      JSON.stringify({
        ...getLogContext(),
        time: new Date().toISOString(),
        level: level === 'log' ? 'info' : level,
        logger,
        message: text,
        stack
      })
    )
  }
}

export function createAppLogger(
  format = process.env.LOG_FORMAT,
  level = process.env.LOG_LEVEL
): LoggerService {
  const levels = enabledLevels(level === 'info' ? 'log' : level)

  return format === 'json' ? new JsonLogger(levels) : new TextLogger('', { logLevels: levels })
}

import { AsyncLocalStorage } from 'async_hooks'
import { randomUUID } from 'crypto'
import type { NextFunction, Request, Response } from 'express'

export type LogContext = Record<string, string | number | undefined>

const storage = new AsyncLocalStorage<LogContext>()
const REQUEST_ID = /^[\w-]{8,64}$/

/** Adds the given IDs to every log line written while `callback` runs. */
export function runWithLogContext<T>(context: LogContext, callback: () => T): T {
  return storage.run({ ...storage.getStore(), ...context }, callback)
}

export function getLogContext(): LogContext {
  const entries = Object.entries(storage.getStore() || {})
  return Object.fromEntries(entries.filter(([, value]) => value !== undefined))
}

/** The ID is returned to the client, so that a reported error can be found in the logs. */
export function requestIdMiddleware(req: Request, res: Response, next: NextFunction): void {
  const received = req.headers['x-request-id']
  const requestId =
    typeof received === 'string' && REQUEST_ID.test(received) ? received : randomUUID()

  res.setHeader('X-Request-Id', requestId)
  runWithLogContext({ requestId }, () => next())
}

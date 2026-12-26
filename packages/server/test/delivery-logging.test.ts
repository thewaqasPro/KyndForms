import { BadRequestException } from '@nestjs/common'
import * as assert from 'assert'
import * as bodyParser from 'body-parser'
import got from 'got'
import * as http from 'http'

import { IntegrationStatusEnum } from '../src/model'
import { HealthAlertSchedule } from '../src/schedule/health-alert.schedule'
import { IntegrationService } from '../src/service/integration.service'
import {
  JsonLogger,
  getLogContext,
  maskPersonalData,
  requestIdMiddleware,
  runWithLogContext
} from '../src/utils/logger'

import { AllExceptionsFilter } from '../src/common/filter/all-exceptions.filter'
import { IntegrationQueue } from '../src/queue/integration-queue'

const FORM = { id: 'f', settings: {} } as any
const HUBSPOT = { id: 'i1', appId: 'hubspot', status: IntegrationStatusEnum.ACTIVE }

function createService(options: { delivery: any; add?: (data: any) => Promise<any> }) {
  return new IntegrationService(
    {
      find: async () => [HUBSPOT],
      findById: async () => HUBSPOT,
      findOne: async () => HUBSPOT
    } as any,
    {} as any,
    { add: options.add } as any,
    { add: async () => undefined } as any,
    options.delivery
  )
}

function testMasking() {
  const cases: Array<[string, string]> = [
    ['{"email":"gary.lee@example.com"}', '{"email":"g***@example.com"}'],
    ['{"phoneNumber": "+1 604-555-0123"}', '{"phoneNumber": "***23"}'],
    ['{"mobile":"6045550123"}', '{"mobile":"***23"}'],
    ['Call (604) 555-0123 now', 'Call ***23 now'],
    ['Invalid number +16045550123', 'Invalid number ***23']
  ]
  for (const [input, expected] of cases) assert.strictEqual(maskPersonalData(input), expected)

  for (const kept of [
    'b3f27f05-992a-4bc4-9d41-0b5cbe83072f',
    '2026-12-26T10:00:00.000+00:00',
    '{"id":1735207200000,"objectId":"676d1f0a5e2b4c0012345678"}'
  ]) {
    assert.strictEqual(maskPersonalData(kept), kept)
  }
}

function testJsonLines() {
  const lines: any[] = []
  const logger = new JsonLogger(['error', 'log'], line => lines.push(JSON.parse(line)))

  runWithLogContext({ submissionId: 's1' }, () => {
    logger.log('hello', 'Queue')
    logger.error('broken', 'Error: broken\n    at file.ts:1', 'Queue')
    logger.debug('hidden', 'Queue')
  })

  assert.strictEqual(lines.length, 2)
  assert.strictEqual(lines[0].level, 'info')
  assert.strictEqual(lines[0].logger, 'Queue')
  assert.strictEqual(lines[0].submissionId, 's1')
  assert.strictEqual(lines[0].stack, undefined)
  assert.ok(lines[1].stack.includes('file.ts'))
}

async function testRequestIdSurvivesBodyParsing() {
  const parse = bodyParser.json()
  const server = http.createServer((req: any, res: any) =>
    requestIdMiddleware(req, res, () =>
      parse(req, res, () => res.end(String(getLogContext().requestId)))
    )
  )
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const url = `http://127.0.0.1:${(server.address() as any).port}`

  try {
    const own = await got.post(url, { json: { a: 1 }, headers: { 'x-request-id': 'my-request-1' } })
    assert.strictEqual(own.body, 'my-request-1')
    assert.strictEqual(own.headers['x-request-id'], 'my-request-1')

    // Anything that could forge a log line is replaced.
    const forged = await got.post(url, { json: {}, headers: { 'x-request-id': 'a b] level=x' } })
    assert.match(forged.body, /^[\da-f-]{36}$/)
  } finally {
    server.close()
  }
}

function testVisitorErrorsAreLoggedWithoutStack() {
  const calls: any[] = []
  const filter = new AllExceptionsFilter()
  ;(filter as any).logger = {
    warn: (...args: any[]) => calls.push(['warn', ...args]),
    error: (...args: any[]) => calls.push(['error', ...args])
  }
  const response: any = { get: () => undefined, json: () => undefined }
  response.status = () => response
  const host: any = {
    getType: () => 'http',
    switchToHttp: () => ({
      getRequest: () => ({ method: 'GET', originalUrl: '/reset?token=secret' }),
      getResponse: () => response
    })
  }

  filter.catch(new BadRequestException('Invalid email'), host)
  assert.deepStrictEqual(calls[0], ['warn', '400 GET /reset: Invalid email'])

  filter.catch(new Error('boom'), host)
  assert.strictEqual(calls[1][0], 'error')
  assert.ok(calls[1][2].includes('Error: boom'))
}

async function testDeliveryIsLoggedBeforeItIsQueued() {
  const steps: any[] = []
  const delivery = {
    createQueued: async () => {
      steps.push('logged')
      return 'log1'
    },
    close: async (...args: any[]) => steps.push(args.slice(0, 2))
  }

  await createService({ delivery, add: async data => steps.push(data.logId) }).addQueue(FORM, 's1')
  assert.deepStrictEqual(steps, ['logged', 'log1'])

  // Redis is down: the submission must stay visible and replayable.
  steps.length = 0
  await createService({
    delivery,
    add: async () => {
      throw new Error('redis down')
    }
  })
    .addQueue(FORM, 's1')
    .catch(() => undefined)
  assert.deepStrictEqual(steps, ['logged', ['log1', 'failed']])

  // MongoDB refuses the log entry: the submission is still sent.
  const jobs: any[] = []
  await createService({
    delivery: {
      createQueued: async () => {
        throw new Error('mongo down')
      }
    },
    add: async data => jobs.push(data)
  }).addQueue(FORM, 's1')
  assert.strictEqual(jobs.length, 1)
}

async function testReplay() {
  const jobs: any[] = []
  const inProgress = new Set(['busy'])
  const service = createService({
    delivery: {
      requeue: async (id: string) => !inProgress.has(id),
      findReplayable: async () => [
        { id: 'a', appId: 'hubspot', submissionId: 's1' },
        { id: 'busy', appId: 'hubspot', submissionId: 's2' },
        { id: 'c', appId: 'podium', submissionId: 's3' }
      ]
    },
    add: async data => jobs.push([data.logId, data.submissionId])
  })

  // Skips one that is already on its way, and one whose integration is disabled or removed.
  assert.strictEqual(await service.retryAllFailed(FORM), 1)
  assert.deepStrictEqual(jobs, [['a', 's1']])
  await assert.rejects(
    service.retryDelivery(FORM, { id: 'busy', appId: 'hubspot' } as any),
    /already queued/
  )
}

async function testDeletedSubmissionEndsTheDelivery() {
  const closed: any[] = []
  for (const app of [undefined, { run: async () => undefined }]) {
    const queue = new IntegrationQueue(
      { findById: () => app } as any,
      { findById: async () => HUBSPOT } as any,
      { findById: async () => null } as any,
      { findById: async () => FORM } as any,
      { close: async (...args: any[]) => closed.push(args.slice(0, 2)) } as any,
      {} as any
    )
    await queue.process({ data: { appId: 'hubspot', logId: 'l' }, attemptsMade: 0 } as any)
  }
  assert.deepStrictEqual(closed, [
    ['l', 'skipped'],
    ['l', 'skipped']
  ])
}

async function testHealthAlert() {
  const mails: any[] = []
  const store = new Map<string, any>()
  let released = 0
  const create = (isEmpty: boolean) => {
    const schedule = new HealthAlertSchedule(
      {
        findPausedNeedingReminder: async () => [],
        failStuck: async () => (released += 1)
      } as any,
      {} as any,
      {
        findProblems: async () => ['120 background jobs are waiting'],
        isIntegrationQueueEmpty: async () => isEmpty
      } as any,
      { findSystemAdmins: async () => [{ email: 'admin@example.com', lang: 'en' }, {}] } as any,
      { systemHealthAlert: async (...args: any[]) => mails.push(args) } as any,
      {
        get: async (key: string) => store.get(key),
        set: async ({ key, value }: any) => store.set(key, value)
      } as any
    )
    schedule.logger = { error: () => undefined } as any
    return schedule
  }

  await create(false).checkHealth()
  await create(true).checkHealth()
  assert.deepStrictEqual(mails, [['admin@example.com', ['120 background jobs are waiting'], 'en']])
  // Jobs that are still queued must not be offered for replay.
  assert.strictEqual(released, 1)
}

async function run() {
  testMasking()
  testJsonLines()
  await testRequestIdSurvivesBodyParsing()
  testVisitorErrorsAreLoggedWithoutStack()
  await testDeliveryIsLoggedBeforeItIsQueued()
  await testReplay()
  await testDeletedSubmissionEndsTheDelivery()
  await testHealthAlert()
  console.log('delivery-logging tests passed!')
}

run().catch(error => {
  console.error(error)
  process.exitCode = 1
})

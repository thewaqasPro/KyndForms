import * as assert from 'assert'
import * as mongoose from 'mongoose'

import {
  IntegrationDeliveryLogModel,
  IntegrationDeliveryLogSchema,
  IntegrationModel,
  IntegrationSchema,
  IntegrationStatusEnum,
  IntegrationDeliveryStatusEnum as Status
} from '../../src/model'
import { IntegrationDeliveryService } from '../../src/service/integration-delivery.service'

import { defineSuite } from './helpers/runner'

const target = (submissionId: string, formId = 'form') => ({
  formId,
  integrationId: '676d1f0a5e2b4c0012345678',
  appId: 'hubspot',
  submissionId
})

/** Runs the delivery log queries against a real MongoDB, in a database of their own. */
export function build() {
  const { suite, test } = defineSuite('delivery-logs')
  // Not MONGO_URI, which a local .env file may point at a shared database.
  const uri = process.env.E2E_MONGO_URI

  if (!uri) return suite

  async function withService(
    callback: (
      service: IntegrationDeliveryService,
      logs: mongoose.Model<any>,
      integrations: mongoose.Model<any>
    ) => Promise<void>
  ) {
    const connection = await mongoose
      .createConnection(uri!, {
        dbName: `kyndform_delivery_${process.pid}`
      })
      .asPromise()

    try {
      const logs = connection.model(
        IntegrationDeliveryLogModel.name,
        IntegrationDeliveryLogSchema
      ) as any
      const integrations = connection.model(IntegrationModel.name, IntegrationSchema) as any
      const service = new IntegrationDeliveryService(
        logs,
        integrations,
        { find: async () => [] } as any,
        { find: async () => [] } as any,
        {} as any
      )
      await callback(service, logs, integrations)
    } finally {
      await connection.dropDatabase()
      await connection.close()
    }
  }

  test('one log entry follows a delivery through retries and a replay', () =>
    withService(async (service, logs) => {
      const logId = await service.createQueued(target('s1'))
      const attempt = (options: any) =>
        service.recordAttempt({ logId, ...target('s1'), ...options })

      await attempt({
        status: Status.FAILED,
        isFinalAttempt: false,
        responseStatus: 500,
        responseBody: 'bad lead@example.com',
        errorMessage: 'down'
      })
      assert.strictEqual((await logs.findById(logId)).status, Status.RETRYING)
      assert.strictEqual(await service.requeue(logId), false)

      await attempt({ status: Status.FAILED, isFinalAttempt: true, errorMessage: 'down' })
      let log = await logs.findById(logId)
      assert.strictEqual(log.status, Status.FAILED)
      assert.strictEqual(log.responseBody, undefined, 'left over from the first attempt')

      // Two clicks at the same time may only queue it once.
      const results = await Promise.all([service.requeue(logId), service.requeue(logId)])
      assert.deepStrictEqual(results.sort(), [false, true])

      await attempt({ status: Status.SUCCESS, responseStatus: 201 })
      log = await logs.findById(logId)
      assert.strictEqual(await logs.countDocuments(), 1)
      assert.strictEqual(log.status, Status.SUCCESS)
      assert.strictEqual(log.attempts, 3)
      assert.strictEqual(log.errorMessage, undefined)
      assert.deepStrictEqual(
        log.history.map((row: any) => row.status),
        [Status.FAILED, Status.FAILED, Status.SUCCESS]
      )
    }))

  test('replay all leaves out delivered, queued and skipped submissions', () =>
    withService(async (service, logs) => {
      const add = (submissionId: string, status: string, minute: number, formId?: string) =>
        logs.create({
          ...target(submissionId, formId),
          status,
          attempts: 1,
          createdAt: new Date(Date.UTC(2026, 0, 1, 0, minute))
        })

      // Entries of older versions: one per attempt.
      await add('delivered', Status.FAILED, 1)
      await add('delivered', Status.SUCCESS, 2)
      await add('failed-twice', Status.FAILED, 3)
      const latest = await add('failed-twice', Status.FAILED, 4)
      const paused = await add('paused', Status.PAUSED, 5)
      await add('skipped', Status.SKIPPED, 6)
      await add('queued', Status.QUEUED, 7)
      await add('other-form', Status.FAILED, 8, 'other')

      const rows = await service.findReplayable('form')
      assert.deepStrictEqual(
        rows.map(row => row.id),
        [latest.id, paused.id]
      )
      assert.strictEqual((await service.findReplayable('form', 'podium')).length, 0)

      const result = await service.getLogs({ formId: 'form', statuses: [Status.FAILED], limit: 1 })
      assert.strictEqual(result.logs.length, 1)
      assert.strictEqual(result.total, 3)
      assert.deepStrictEqual(result.counts, {
        failed: 3,
        success: 1,
        paused: 1,
        skipped: 1,
        queued: 1
      })
    }))

  test('interrupted deliveries become replayable', () =>
    withService(async (service, logs) => {
      const old = await service.createQueued(target('old'))
      const fresh = await service.createQueued(target('fresh'))
      await logs.collection.updateOne(
        { _id: new mongoose.Types.ObjectId(old) },
        { $set: { updatedAt: new Date(Date.now() - 60 * 60 * 1000) } }
      )

      assert.strictEqual(await service.countStuck(), 1)
      await service.failStuck()
      assert.strictEqual((await logs.findById(old)).status, Status.FAILED)
      assert.strictEqual((await logs.findById(fresh)).status, Status.QUEUED)
      assert.strictEqual(await service.countStuck(), 0)
    }))

  test('a paused integration gets a reminder only for new submissions', () =>
    withService(async (service, logs, integrations) => {
      const integration = await integrations.create({
        formId: 'form',
        appId: 'hubspot',
        status: IntegrationStatusEnum.BROKEN
      })
      assert.strictEqual((await service.findPausedNeedingReminder()).length, 0)

      await logs.create({
        ...target('s1'),
        integrationId: integration.id,
        status: Status.PAUSED,
        attempts: 0
      })
      const [reminder] = await service.findPausedNeedingReminder()
      assert.strictEqual(reminder.waiting, 1)

      await integrations.updateOne({ _id: integration.id }, { lastAlertSentAt: new Date() })
      assert.strictEqual((await service.findPausedNeedingReminder()).length, 0)
    }))

  return suite
}

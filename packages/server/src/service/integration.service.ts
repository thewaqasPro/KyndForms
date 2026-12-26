import { SubmissionCategoryEnum } from '@kyndform/shared-types-enums'
import { InjectQueue } from '@nestjs/bull'
import { BadRequestException, Injectable, OnApplicationBootstrap } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Queue } from 'bull'
import { Model } from 'mongoose'
import * as apps from 'src/apps'

import { IntegrationDeliveryService } from './integration-delivery.service'
import {
  FormModel,
  IntegrationDeliveryLogModel,
  IntegrationDeliveryStatusEnum,
  IntegrationModel,
  IntegrationStatusEnum,
  WorkspaceIntegrationModel
} from '@model'
import {
  Logger,
  SECRET_SETTING_NAMES,
  canEncryptSecrets,
  encryptConfig,
  encryptSecret,
  isEncryptedSecret,
  mapToObject
} from '@utils'

@Injectable()
export class IntegrationService implements OnApplicationBootstrap {
  private readonly logger = new Logger(IntegrationService.name)

  constructor(
    @InjectModel(IntegrationModel.name)
    private readonly integrationModel: Model<IntegrationModel>,
    @InjectModel(WorkspaceIntegrationModel.name)
    private readonly workspaceIntegrationModel: Model<WorkspaceIntegrationModel>,
    @InjectQueue('IntegrationQueue') private readonly integrationQueue: Queue,
    @InjectQueue('SubmissionNotificationQueue') private readonly submissionNotificationQueue: Queue,
    private readonly deliveryService: IntegrationDeliveryService
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    if (!canEncryptSecrets()) {
      this.logger.warn(
        'Integration credentials are stored unencrypted. Set FORM_ENCRYPTION_KEY to a random value of at least 16 characters.'
      )
      return
    }

    try {
      await this.encryptStoredCredentials()
    } catch (err: any) {
      // Unencrypted credentials keep working, so this must not stop the server from starting.
      this.logger.error(`Failed to encrypt stored integration credentials: ${err?.message}`)
    }
  }

  /** Encrypts credentials that were saved before encryption was introduced. */
  public async encryptStoredCredentials(): Promise<number> {
    let count = 0

    for (const model of [this.integrationModel, this.workspaceIntegrationModel] as Model<any>[]) {
      for (const row of await model.find({}, { config: 1 }).lean()) {
        const config = mapToObject(row.config)

        for (const name of SECRET_SETTING_NAMES) {
          const value = config[name]
          if (typeof value !== 'string' || value === '' || isEncryptedSecret(value)) continue

          // Matching the old value keeps a token that is being refreshed right now.
          const result = await model.updateOne(
            { _id: row._id, [`config.${name}`]: value },
            { $set: { [`config.${name}`]: encryptSecret(value) } },
            { timestamps: false }
          )
          count += result.modifiedCount
        }
      }
    }

    if (count > 0) {
      this.logger.info(`Encrypted ${count} stored integration credentials`)
    }

    return count
  }

  async findById(id: string): Promise<IntegrationModel | null> {
    return this.integrationModel.findById(id)
  }

  async findAllInForm(formId: string): Promise<IntegrationModel[]> {
    return this.integrationModel.find({ formId })
  }

  async findAllInFormByApps(formId: string, appIds: string[]): Promise<IntegrationModel[]> {
    return this.integrationModel.find({
      formId,
      appId: {
        $in: appIds
      }
    })
  }

  async findOne(formId: string, appId: string): Promise<IntegrationModel | null> {
    return this.integrationModel.findOne({
      formId,
      appId
    })
  }

  async create(integration: IntegrationModel | any): Promise<string | undefined> {
    const result = await this.integrationModel.create(integration as any)
    return result.id
  }

  async update(id: string, updates: Record<string, any>): Promise<any> {
    const result = await this.integrationModel.updateOne(
      {
        _id: id
      },
      updates
    )
    return result.acknowledged
  }

  /** Changes single settings and keeps the others. */
  async updateConfig(id: string, updates: Record<string, any>): Promise<any> {
    return this.update(id, {
      $set: Object.fromEntries(
        Object.entries(encryptConfig(updates)).map(([key, value]) => [`config.${key}`, value])
      )
    })
  }

  async updateAllBy(conditions: Record<string, any>, updates: Record<string, any>): Promise<any> {
    const result = await this.integrationModel.updateMany(conditions, updates)
    return result.matchedCount > 0
  }

  async createOrUpdate(
    formId: string,
    appId: string,
    changes: Partial<IntegrationModel>
  ): Promise<string> {
    const updates = changes.config
      ? { ...changes, config: encryptConfig(changes.config) }
      : { ...changes }
    const integration = await this.findOne(formId, appId)

    if (integration) {
      await this.update(integration.id, updates)
      return integration.id
    }

    return this.create({
      formId,
      appId,
      ...updates
    })
  }

  public async delete(formId: string, appId: string): Promise<boolean> {
    const result = await this.integrationModel.deleteOne({
      formId,
      appId
    })
    return (result.deletedCount ?? 0) > 0
  }

  public async findWorkspaceIntegration(
    teamId: string,
    appId: string
  ): Promise<WorkspaceIntegrationModel | null> {
    return this.workspaceIntegrationModel.findOne({ teamId, appId })
  }

  public async findAllWorkspaceIntegrations(teamId: string): Promise<WorkspaceIntegrationModel[]> {
    return this.workspaceIntegrationModel.find({ teamId })
  }

  public async updateWorkspaceIntegration(
    teamId: string,
    appId: string,
    configUpdates: Record<string, any>
  ): Promise<WorkspaceIntegrationModel | null> {
    const setPayload: Record<string, any> = {}
    for (const [key, value] of Object.entries(encryptConfig(configUpdates))) {
      setPayload[`config.${key}`] = value
    }

    return this.workspaceIntegrationModel.findOneAndUpdate(
      { teamId, appId },
      { $set: setPayload, $setOnInsert: { teamId, appId, isActive: true } },
      { upsert: true, new: true }
    )
  }

  public async deleteWorkspaceIntegration(teamId: string, appId: string): Promise<boolean> {
    const res = await this.workspaceIntegrationModel.deleteOne({ teamId, appId })
    return (res.deletedCount ?? 0) > 0
  }

  private findAppById(appId: string) {
    return Object.values(apps).find(app => app?.id === appId) || apps[appId]
  }

  /**
   * Hands a new submission to every integration of the form. Submissions that are not sent right
   * now are still recorded in the delivery logs, so that they can be replayed.
   *
   * Never rejects: the submission is already saved, and callers do not wait for this.
   */
  public async addQueue(
    form: FormModel,
    submissionId: string,
    category: SubmissionCategoryEnum = SubmissionCategoryEnum.INBOX
  ): Promise<void> {
    const isSpam = category === SubmissionCategoryEnum.SPAM
    this.logger.info(
      `Submission received [submissionId=${submissionId} formId=${form.id}${isSpam ? ' spam' : ''}]`
    )

    try {
      if ((form.settings as any)?.enableEmailNotification && !isSpam) {
        await this.submissionNotificationQueue.add({
          formId: form.id,
          submissionId
        })
      }
    } catch (err: any) {
      this.logger.error(
        `Failed to queue email notification for submission ${submissionId}: ${err?.message}`
      )
    }

    try {
      const integrations = await this.integrationModel.find({
        formId: form.id,
        status: {
          $in: [
            IntegrationStatusEnum.ACTIVE,
            IntegrationStatusEnum.DEGRADED,
            IntegrationStatusEnum.BROKEN
          ]
        }
      })

      await Promise.all(
        integrations.map(integration => this.dispatch(form, submissionId, integration, isSpam))
      )
    } catch (err: any) {
      this.logger.error(
        `Failed to dispatch integrations for submission ${submissionId}: ${err?.message}`
      )
    }
  }

  private async dispatch(
    form: FormModel,
    submissionId: string,
    integration: IntegrationModel,
    isSpam: boolean
  ): Promise<void> {
    const app = this.findAppById(integration.appId)

    if (!app || typeof (app as any).run !== 'function') {
      return
    }

    const record = (status: IntegrationDeliveryStatusEnum, errorMessage: string) =>
      this.deliveryService.recordAttempt({
        formId: form.id,
        integrationId: integration.id,
        appId: integration.appId,
        submissionId,
        attempts: 0,
        status,
        errorMessage,
        form,
        integration
      })

    try {
      if (isSpam) {
        await record(IntegrationDeliveryStatusEnum.SKIPPED, 'Submission was flagged as spam')
      } else if (integration.status === IntegrationStatusEnum.BROKEN) {
        await record(
          IntegrationDeliveryStatusEnum.PAUSED,
          'Not sent because this integration is paused after repeated failures. Fix the connection, then replay this delivery.'
        )
      } else {
        await this.enqueue(form.id, submissionId, integration)
      }
    } catch (err: any) {
      this.logger.error(
        `Failed to dispatch ${integration.appId} for submission ${submissionId}: ${err?.message}`
      )
    }
  }

  private async enqueue(
    formId: string,
    submissionId: string,
    integration: IntegrationModel,
    existingLogId?: string
  ): Promise<void> {
    const target = {
      appId: integration.appId,
      formId,
      integrationId: integration.id,
      submissionId
    }
    let logId = existingLogId

    if (!logId) {
      try {
        logId = await this.deliveryService.createQueued(target)
      } catch (err: any) {
        // Sending the lead matters more than logging it: the queue creates the entry later.
        this.logger.error(`Failed to log queued ${target.appId} delivery: ${err?.message}`)
      }
    }

    try {
      await this.addJob({ ...target, logId })
    } catch (err: any) {
      if (logId) {
        await this.deliveryService.close(
          logId,
          IntegrationDeliveryStatusEnum.FAILED,
          'Could not be queued because the job queue was unavailable. Replay this delivery.'
        )
      }
      throw err
    }
  }

  private async addJob(data: Record<string, any>): Promise<void> {
    await this.integrationQueue.add(data, {
      attempts: 3,
      backoff: {
        type: 'exponential',
        delay: 60_000
      },
      // Must outlast a slow token refresh. Bull would otherwise retry a job that is still running
      // and deliver the submission twice.
      timeout: 180_000,
      removeOnComplete: true,
      // Failures are kept in the delivery logs. Do not let them pile up in Redis as well.
      removeOnFail: 200 as any
    })
  }

  /** Sends one logged delivery again. False if there is nothing to send it to. */
  public async retryDelivery(form: FormModel, log: IntegrationDeliveryLogModel): Promise<boolean> {
    const integration =
      (await this.integrationModel.findById(log.integrationId)) ||
      (await this.integrationModel.findOne({ formId: form.id, appId: log.appId }))
    const app = integration && this.findAppById(integration.appId)

    if (!integration || typeof (app as any)?.run !== 'function') {
      return false
    }

    if (!(await this.deliveryService.requeue(log.id))) {
      throw new BadRequestException('This delivery is already queued')
    }

    await this.enqueue(form.id, log.submissionId, integration, log.id)
    return true
  }

  /** Sends everything that failed or was held back, without repeating delivered submissions. */
  public async retryAllFailed(form: FormModel, appId?: string): Promise<number> {
    const [logs, integrations] = await Promise.all([
      this.deliveryService.findReplayable(form.id, appId),
      this.integrationModel.find({
        formId: form.id,
        status: { $ne: IntegrationStatusEnum.DISABLED }
      })
    ])
    const enabledAppIds = integrations.map(integration => integration.appId)
    let count = 0

    for (const log of logs.filter(row => enabledAppIds.includes(row.appId))) {
      try {
        if (await this.retryDelivery(form, log)) count += 1
      } catch (err: any) {
        this.logger.warn(`Could not replay delivery ${log.id}: ${err?.message}`)
      }
    }

    return count
  }
}

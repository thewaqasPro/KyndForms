import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Model } from 'mongoose'

import { MailService } from './mail.service'
import { APP_HOMEPAGE_URL } from '@environments'
import {
  FormModel,
  IntegrationDeliveryAttempt,
  IntegrationDeliveryLogModel,
  IntegrationDeliveryStatusEnum,
  IntegrationModel,
  IntegrationStatusEnum,
  TeamMemberModel,
  TeamRoleEnum,
  UserModel
} from '@model'
import { Logger, maskPersonalData } from '@utils'

export interface DeliveryTarget {
  formId: string
  integrationId: string
  appId: string
  submissionId: string
}

export interface RecordAttemptOptions {
  /** The delivery this attempt belongs to. Without it, a new log entry is created. */
  logId?: string
  formId: string
  integrationId: string
  appId: string
  submissionId: string
  endpointUrl?: string
  requestMethod?: string
  requestPayload?: string
  responseStatus?: number
  responseBody?: string
  executionDurationMs?: number
  errorMessage?: string
  attempts: number
  status: IntegrationDeliveryStatusEnum
  /** False while the queue will still retry this submission. Defaults to true. */
  isFinalAttempt?: boolean
  form?: FormModel | null
  integration?: IntegrationModel | null
}

export interface GetLogsOptions {
  formId: string
  integrationId?: string
  appId?: string
  statuses?: string[]
  limit?: number
  skip?: number
}

const ALERT_THROTTLE_HOURS = 6
const BROKEN_AFTER_FAILED_SUBMISSIONS = 3
const REMINDER_HOURS = 24
const MAX_HISTORY = 20
/** Retries are at most two minutes apart, so anything older than this is no longer moving. */
const STUCK_AFTER_MS = 30 * 60 * 1000
const MAX_REPLAY_ALL = 500
const { FAILED, PAUSED, QUEUED, RETRYING, SUCCESS } = IntegrationDeliveryStatusEnum
const IN_PROGRESS = [QUEUED, RETRYING]

function toLogValue(value?: string): string | undefined {
  return value ? maskPersonalData(String(value).slice(0, 10000)) : undefined
}

@Injectable()
export class IntegrationDeliveryService {
  private readonly logger = new Logger(IntegrationDeliveryService.name)

  constructor(
    @InjectModel(IntegrationDeliveryLogModel.name)
    private readonly logModel: Model<IntegrationDeliveryLogModel>,
    @InjectModel(IntegrationModel.name)
    private readonly integrationModel: Model<IntegrationModel>,
    @InjectModel(TeamMemberModel.name)
    private readonly teamMemberModel: Model<TeamMemberModel>,
    @InjectModel(UserModel.name)
    private readonly userModel: Model<UserModel>,
    private readonly mailService: MailService
  ) {}

  /** Creates the log entry before a submission is handed to the queue, so that none can vanish. */
  async createQueued(target: DeliveryTarget): Promise<string> {
    const log = await this.logModel.create({ ...target, attempts: 0, status: QUEUED })
    return log.id
  }

  /** Marks a finished delivery as queued again. False if it is already on its way. */
  async requeue(logId: string): Promise<boolean> {
    const log = await this.logModel.findOneAndUpdate(
      {
        _id: logId,
        $or: [
          { status: { $nin: IN_PROGRESS } },
          { updatedAt: { $lt: new Date(Date.now() - STUCK_AFTER_MS) } }
        ]
      },
      { $set: { status: QUEUED }, $unset: { errorMessage: 1 } }
    )
    return !!log
  }

  /** Ends a delivery that never reached the integration. */
  async close(
    logId: string,
    status: IntegrationDeliveryStatusEnum,
    errorMessage: string
  ): Promise<void> {
    await this.logModel.updateOne({ _id: logId }, { $set: { status, errorMessage } })
  }

  /**
   * The newest log entry of every submission that was never delivered. Older versions stored one
   * entry per attempt, so entries are grouped to keep a lead from being sent twice.
   */
  async findReplayable(formId: string, appId?: string): Promise<IntegrationDeliveryLogModel[]> {
    const rows = await this.logModel.aggregate([
      { $match: { formId, ...(appId ? { appId } : {}) } },
      { $project: { submissionId: 1, appId: 1, status: 1, createdAt: 1 } },
      { $sort: { createdAt: -1 } },
      {
        $group: {
          _id: { submissionId: '$submissionId', appId: '$appId' },
          logId: { $first: '$_id' },
          createdAt: { $first: '$createdAt' },
          status: { $first: '$status' },
          statuses: { $addToSet: '$status' }
        }
      },
      {
        $match: {
          status: { $in: [FAILED, PAUSED] },
          statuses: { $nin: [SUCCESS, ...IN_PROGRESS] }
        }
      },
      // Oldest leads first
      { $sort: { createdAt: 1 } },
      { $limit: MAX_REPLAY_ALL }
    ])

    return this.logModel.find({ _id: { $in: rows.map(row => row.logId) } }).sort({ createdAt: 1 })
  }

  async countStuck(): Promise<number> {
    return this.logModel.countDocuments(this.stuckQuery())
  }

  /** Makes stuck deliveries replayable. Only safe while the queue holds no jobs for them. */
  async failStuck(): Promise<void> {
    await this.logModel.updateMany(this.stuckQuery(), {
      $set: {
        status: FAILED,
        errorMessage:
          'Interrupted, for example by a server restart. It may or may not have arrived: check the integration before replaying.'
      }
    })
  }

  private stuckQuery() {
    return {
      status: { $in: IN_PROGRESS },
      updatedAt: { $lt: new Date(Date.now() - STUCK_AFTER_MS) }
    }
  }

  /** Broken integrations that held back new submissions since the last email about them. */
  async findPausedNeedingReminder(): Promise<
    Array<{ integration: IntegrationModel; waiting: number }>
  > {
    const remindBefore = new Date(Date.now() - REMINDER_HOURS * 60 * 60 * 1000)
    const integrations = await this.integrationModel.find({
      status: IntegrationStatusEnum.BROKEN,
      $or: [{ lastAlertSentAt: { $exists: false } }, { lastAlertSentAt: { $lt: remindBefore } }]
    })
    const result: Array<{ integration: IntegrationModel; waiting: number }> = []

    for (const integration of integrations) {
      const paused = { integrationId: integration.id, status: PAUSED }
      const isNew = await this.logModel.countDocuments({
        ...paused,
        createdAt: { $gt: integration.lastAlertSentAt || new Date(0) }
      })

      if (isNew > 0) {
        result.push({ integration, waiting: await this.logModel.countDocuments(paused) })
      }
    }

    return result
  }

  async sendPausedReminder(
    form: FormModel,
    integration: IntegrationModel,
    waiting: number
  ): Promise<boolean> {
    const lastError = integration.lastErrorMessage
      ? ` Last error: ${integration.lastErrorMessage}`
      : ''
    const isSent = await this.dispatchAlert({
      form,
      integration,
      appId: integration.appId,
      endpointUrl: 'N/A',
      errorMessage: `This integration is still paused and ${waiting} submission(s) are waiting to be sent. Fix the connection, then use "Replay all" in the delivery logs.${lastError}`
    })

    if (isSent) {
      await this.integrationModel.updateOne(
        { _id: integration.id },
        { $set: { lastAlertSentAt: new Date() } }
      )
    }

    return isSent
  }

  async recordAttempt(options: RecordAttemptOptions): Promise<IntegrationDeliveryLogModel> {
    const {
      logId,
      formId,
      integrationId,
      appId,
      submissionId,
      endpointUrl,
      requestMethod,
      requestPayload,
      responseStatus,
      responseBody,
      executionDurationMs = 0,
      errorMessage,
      attempts = 1,
      status,
      isFinalAttempt = true,
      form,
      integration
    } = options

    let isAlertSent = false

    if (status === IntegrationDeliveryStatusEnum.SUCCESS) {
      await this.integrationModel.updateOne(
        // A delivery that was already in progress must not switch a disabled integration back on.
        { _id: integrationId, status: { $ne: IntegrationStatusEnum.DISABLED } },
        {
          $set: {
            consecutiveFailures: 0,
            status: IntegrationStatusEnum.ACTIVE
          }
        }
      )
    } else if (status === IntegrationDeliveryStatusEnum.FAILED) {
      const updated = await this.integrationModel.findByIdAndUpdate(
        integrationId,
        {
          // Count failed submissions, not failed attempts. Otherwise the retries of a single bad
          // submission would be enough to break the integration for everyone.
          $inc: { consecutiveFailures: isFinalAttempt ? 1 : 0 },
          $set: {
            lastFailureAt: new Date(),
            lastErrorMessage: toLogValue(errorMessage)
          }
        },
        { new: true }
      )

      const consecutive = updated?.consecutiveFailures ?? 0
      const isBroken = consecutive >= BROKEN_AFTER_FAILED_SUBMISSIONS
      // Rejected credentials fail for every submission, so there is no point in waiting for more.
      const isRejected = responseStatus === 401 || responseStatus === 403

      if (isFinalAttempt && isBroken) {
        await this.integrationModel.updateOne(
          { _id: integrationId, status: { $ne: IntegrationStatusEnum.DISABLED } },
          { $set: { status: IntegrationStatusEnum.BROKEN } }
        )
      }

      if (isFinalAttempt && (isBroken || isRejected)) {
        const lastAlert = updated?.lastAlertSentAt
        const now = new Date()
        const shouldAlert =
          !lastAlert ||
          now.getTime() - new Date(lastAlert).getTime() > ALERT_THROTTLE_HOURS * 60 * 60 * 1000

        if (shouldAlert && form) {
          isAlertSent = await this.dispatchAlert({
            form,
            integration: updated || integration,
            appId,
            endpointUrl: endpointUrl || 'N/A',
            errorMessage: maskPersonalData(errorMessage || 'Unknown delivery error')
          })

          if (isAlertSent) {
            await this.integrationModel.updateOne(
              { _id: integrationId },
              { $set: { lastAlertSentAt: now } }
            )
          }
        }
      }
    }

    const willRetry = status === FAILED && !isFinalAttempt
    const attempt: IntegrationDeliveryAttempt = {
      at: new Date(),
      status,
      responseStatus,
      executionDurationMs,
      errorMessage: toLogValue(errorMessage)
    }
    const latest: Partial<IntegrationDeliveryLogModel> = {
      endpointUrl,
      requestMethod,
      requestPayload: toLogValue(requestPayload),
      responseStatus,
      responseBody: toLogValue(responseBody),
      executionDurationMs,
      errorMessage: attempt.errorMessage
    }

    if (logId) {
      const updated = await this.logModel.findByIdAndUpdate(
        logId,
        {
          $set: {
            ...Object.fromEntries(
              Object.entries(latest).filter(([, value]) => value !== undefined)
            ),
            status: willRetry ? RETRYING : status,
            ...(isAlertSent ? { isAlertSent } : {})
          },
          // Values of an earlier attempt must not look like the result of this one.
          $unset: Object.fromEntries(
            Object.entries(latest)
              .filter(([, value]) => value === undefined)
              .map(([key]) => [key, 1])
          ),
          $inc: { attempts: 1 },
          $push: { history: { $each: [attempt], $slice: -MAX_HISTORY } }
        },
        { new: true }
      )

      if (updated) return updated
    }

    return this.logModel.create({
      formId,
      integrationId,
      appId,
      submissionId,
      ...latest,
      attempts,
      history: attempts > 0 ? [attempt] : [],
      status,
      isAlertSent
    })
  }

  private async dispatchAlert(params: {
    form: FormModel
    integration?: IntegrationModel | null
    appId: string
    endpointUrl: string
    errorMessage: string
  }): Promise<boolean> {
    try {
      const { form, appId, endpointUrl, errorMessage } = params

      // Find workspace owners/admins to alert
      const members = await this.teamMemberModel.find({
        teamId: form.teamId,
        role: { $in: [TeamRoleEnum.OWNER, TeamRoleEnum.ADMIN] }
      })

      const userIds = members.map(m => m.memberId)
      if (userIds.length === 0) {
        return false
      }

      const users = await this.userModel.find({ _id: { $in: userIds } })
      if (users.length === 0) {
        return false
      }

      const link = `${APP_HOMEPAGE_URL}/workspace/${form.teamId}/project/${form.projectId}/form/${form.id}/integrations`
      const appName = appId.charAt(0).toUpperCase() + appId.slice(1)
      const timestamp = new Date().toUTCString()

      for (const user of users) {
        if (user.email) {
          await this.mailService.integrationBrokenAlert(
            user.email,
            {
              appName,
              formName: form.name || 'Untitled Form',
              endpointUrl,
              errorMessage,
              link,
              timestamp
            },
            user.lang
          )
        }
      }

      return true
    } catch (err: any) {
      this.logger.error(`Failed to dispatch integration broken alert: ${err.message}`)
      return false
    }
  }

  async getLogs({ formId, integrationId, appId, statuses, limit = 50, skip = 0 }: GetLogsOptions) {
    const query: Record<string, any> = { formId }

    if (integrationId?.trim()) {
      query.integrationId = integrationId.trim()
    }
    if (appId?.trim()) {
      query.appId = appId.trim()
    }

    const filtered = statuses?.length ? { ...query, status: { $in: statuses.map(String) } } : query
    const [logs, total, groups] = await Promise.all([
      this.logModel
        .find(filtered)
        .sort({ createdAt: -1 })
        .skip(skip)
        .limit(Math.min(limit, 100))
        .lean(),
      this.logModel.countDocuments(filtered),
      this.logModel.aggregate([
        { $match: query },
        { $group: { _id: '$status', count: { $sum: 1 } } }
      ])
    ])
    const counts: Record<string, number> = Object.fromEntries(
      groups.map(group => [group._id, group.count])
    )

    return { logs, total, counts }
  }

  async getLogById(id: string): Promise<IntegrationDeliveryLogModel | null> {
    return this.logModel.findById(id)
  }

  async get24HourTelemetry(): Promise<{
    totalDelivered: number
    totalFailed: number
    successRate: number
    avgLatencyMs: number
  }> {
    const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000)

    const [totalDelivered, totalFailed, latencyAgg] = await Promise.all([
      this.logModel.countDocuments({
        createdAt: { $gte: dayAgo },
        status: IntegrationDeliveryStatusEnum.SUCCESS
      }),
      this.logModel.countDocuments({
        createdAt: { $gte: dayAgo },
        status: IntegrationDeliveryStatusEnum.FAILED
      }),
      this.logModel.aggregate([
        { $match: { createdAt: { $gte: dayAgo } } },
        { $group: { _id: null, avgMs: { $avg: '$executionDurationMs' } } }
      ])
    ])

    const total = totalDelivered + totalFailed
    const successRate = total > 0 ? Number(((totalDelivered / total) * 100).toFixed(2)) : 100
    const avgLatencyMs = Math.round(latencyAgg[0]?.avgMs || 0)

    return {
      totalDelivered,
      totalFailed,
      successRate,
      avgLatencyMs
    }
  }
}

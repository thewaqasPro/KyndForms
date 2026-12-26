import { Process, Processor } from '@nestjs/bull'
import { Job } from 'bull'

import { IntegrationDeliveryStatusEnum } from '@model'
import {
  AppService,
  FormService,
  IntegrationDeliveryService,
  IntegrationService,
  RecordAttemptOptions,
  RedisService,
  SubmissionService
} from '@service'
import {
  IntegrationRunResult,
  decryptConfig,
  resolveIntegrationConfig,
  runWithLogContext
} from '@utils'

import { BaseQueue } from './base.queue'

export interface IntegrationQueueJob {
  appId: string
  integrationId: string
  formId: string
  submissionId: string
  /** Missing on jobs queued by older versions. */
  logId?: string
}

function toLogText(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined
  return typeof value === 'string' ? value : JSON.stringify(value, null, 2)
}

@Processor('IntegrationQueue')
export class IntegrationQueue extends BaseQueue {
  constructor(
    private readonly appService: AppService,
    private readonly integrationService: IntegrationService,
    private readonly submissionService: SubmissionService,
    private readonly formService: FormService,
    private readonly deliveryService: IntegrationDeliveryService,
    private readonly redisService: RedisService
  ) {
    super()
  }

  @Process()
  async process(job: Job<IntegrationQueueJob>) {
    const { submissionId, formId, appId } = job.data

    return runWithLogContext({ submissionId, formId, appId, jobId: job.id }, () =>
      this.deliver(job)
    )
  }

  private async deliver(job: Job<IntegrationQueueJob>) {
    const { appId, integrationId, formId, submissionId, logId } = job.data
    const app = this.appService.findById(appId)
    let isHandled = false

    if (app) {
      const [integration, submission, form] = await Promise.all([
        this.integrationService.findById(integrationId),
        this.submissionService.findById(submissionId),
        this.formService.findById(formId)
      ])

      if (integration && submission && form) {
        isHandled = true
        const loadConfig = async (formConfig: any) => {
          const workspaceIntegration = form.teamId
            ? await this.integrationService.findWorkspaceIntegration(form.teamId, appId)
            : null

          return resolveIntegrationConfig(
            decryptConfig(formConfig),
            decryptConfig(workspaceIntegration?.config)
          )
        }

        const isFinalAttempt = job.attemptsMade + 1 >= (job.opts?.attempts || 1)
        const startTime = Date.now()

        const record = (attempt: Partial<RecordAttemptOptions>) =>
          this.deliveryService.recordAttempt({
            logId,
            formId,
            integrationId,
            appId,
            submissionId,
            requestMethod: 'POST',
            executionDurationMs: Date.now() - startTime,
            attempts: job.attemptsMade + 1,
            status: IntegrationDeliveryStatusEnum.SUCCESS,
            isFinalAttempt,
            form,
            integration,
            ...attempt
          })

        let result: IntegrationRunResult | undefined

        try {
          // Inside the try block, so that unreadable credentials show up in the delivery logs.
          const { config, credentialSource } = await loadConfig(integration.config)
          const credentialOwner =
            credentialSource === 'workspace'
              ? `workspace:${form.teamId}:${appId}`
              : `form:${integrationId}`

          result = await app.run({
            submission,
            form,
            config,
            // Refreshed tokens go back to where the credentials came from, and nowhere else.
            onConfigUpdate: async (updates: Record<string, any>) => {
              if (credentialSource === 'workspace') {
                await this.integrationService.updateWorkspaceIntegration(
                  form.teamId,
                  appId,
                  updates
                )
                return
              }

              await this.integrationService.updateConfig(integrationId, updates)
            },
            // Wait up to 45 seconds: the current holder may need several slow requests.
            withLatestConfig: (callback: (latest: any) => Promise<any>) =>
              this.redisService.withLock(
                `integration-token:${credentialOwner}`,
                '30s',
                async () => {
                  const current = await this.integrationService.findById(integrationId)
                  return callback((await loadConfig(current?.config)).config)
                },
                180,
                250
              )
          })
        } catch (err: any) {
          await record({
            status: IntegrationDeliveryStatusEnum.FAILED,
            endpointUrl: err?.diagnosticUrl,
            requestMethod: err?.diagnosticMethod || 'POST',
            requestPayload: toLogText(err?.diagnosticPayload),
            responseStatus: err?.response?.statusCode || err?.response?.status || err?.status,
            responseBody: toLogText(err?.response?.body ?? err?.response?.data),
            errorMessage: err?.message || 'Outbound delivery failed'
          })

          this.logger.warn(
            `Delivery attempt ${job.attemptsMade + 1} failed after ${Date.now() - startTime}ms`
          )

          // Rethrow to trigger Bull queue retry mechanism if attempts remain
          throw err
        }

        // The lead has been delivered by now. A logging problem must not fail the job, because the
        // retry would deliver it a second time.
        try {
          if (!result || result.skipped) {
            await record({
              status: IntegrationDeliveryStatusEnum.SKIPPED,
              errorMessage: result?.reason || 'The integration did not confirm a delivery'
            })
          } else {
            await record({
              endpointUrl: result.endpointUrl,
              requestMethod: result.requestMethod || 'POST',
              requestPayload: toLogText(result.requestPayload),
              responseStatus: result.responseStatus,
              responseBody: toLogText(result.responseBody)
            })
          }

          this.logger.info(
            result && !result.skipped
              ? `Delivered in ${Date.now() - startTime}ms, status ${result.responseStatus ?? 'n/a'}`
              : 'Delivery skipped'
          )
        } catch (err: any) {
          this.logger.error(
            `Failed to record ${appId} delivery for submission ${submissionId}: ${err?.message}`
          )
        }
      }
    }

    if (!isHandled && logId) {
      await this.deliveryService.close(
        logId,
        IntegrationDeliveryStatusEnum.SKIPPED,
        'The form, submission or integration no longer exists'
      )
    }
  }
}

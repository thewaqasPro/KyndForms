import { OnQueueActive, OnQueueCompleted, OnQueueFailed } from '@nestjs/bull'
import { Job } from 'bull'

import { Logger, maskPersonalData, runWithLogContext } from '@utils'

export interface IntegrationQueueJob {
  formId: string
  integrationId: string
  submissionId: string
}

export class BaseQueue {
  logger!: Logger

  constructor() {
    this.logger = new Logger('Queue')
  }

  @OnQueueActive()
  onActive(job: Job) {
    this.logger.debug(`${job.queue.name}#${job.id} started`)
  }

  @OnQueueCompleted()
  onCompleted(job: Job) {
    this.logger.debug(`${job.queue.name}#${job.id} completed`)
  }

  @OnQueueFailed()
  async onFailed(job: Job) {
    const reason = job.failedReason ? `, reason: ${maskPersonalData(job.failedReason)}` : ''
    const message = `${job.queue.name}#${job.id} failed, attempts ${job.attemptsMade} of ${job.opts.attempts} times${reason}`

    runWithLogContext({ submissionId: job.data?.submissionId }, () => {
      if (job.attemptsMade >= (job.opts.attempts || 1)) {
        this.logger.error(message)
      } else {
        this.logger.warn(message)
      }
    })

    if (job.attemptsMade >= job.opts.attempts) {
      await job.discard()
    }
  }
}

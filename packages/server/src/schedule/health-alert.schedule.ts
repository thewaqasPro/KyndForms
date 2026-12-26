import { Process, Processor } from '@nestjs/bull'

import {
  FormService,
  IntegrationDeliveryService,
  MailService,
  RedisService,
  StatusService,
  UserService
} from '@service'

import { BaseQueue } from '../queue/base.queue'

const ALERT_KEY = 'alert:system-health'
const ALERT_INTERVAL = '6h'

/** Emails people about problems they would otherwise only notice by missing leads. */
@Processor('HealthAlertSchedule')
export class HealthAlertSchedule extends BaseQueue {
  constructor(
    private readonly deliveryService: IntegrationDeliveryService,
    private readonly formService: FormService,
    private readonly statusService: StatusService,
    private readonly userService: UserService,
    private readonly mailService: MailService,
    private readonly redisService: RedisService
  ) {
    super()
  }

  @Process()
  async checkHealth(): Promise<void> {
    await this.remindPausedIntegrations()
    await this.reportSystemProblems()

    // After reporting, so that the problem is not hidden from the admins.
    if (await this.statusService.isIntegrationQueueEmpty()) {
      await this.deliveryService.failStuck()
    }
  }

  private async remindPausedIntegrations(): Promise<void> {
    for (const { integration, waiting } of await this.deliveryService.findPausedNeedingReminder()) {
      const form = await this.formService.findById(integration.formId)

      if (form) {
        await this.deliveryService.sendPausedReminder(form, integration, waiting)
      }
    }
  }

  private async reportSystemProblems(): Promise<void> {
    const problems = await this.statusService.findProblems()
    if (problems.length === 0) return

    this.logger.error(`System health: ${problems.join('; ')}`)

    if (await this.redisService.get(ALERT_KEY)) return

    const admins = (await this.userService.findSystemAdmins()).filter(admin => admin.email)
    for (const admin of admins) {
      await this.mailService.systemHealthAlert(admin.email!, problems, admin.lang)
    }

    await this.redisService.set({ key: ALERT_KEY, value: 1, duration: ALERT_INTERVAL })
  }
}

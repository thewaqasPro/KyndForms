import { Process, Processor } from '@nestjs/bull'

import { DataCleanupService, FormService } from '@service'

import { BaseQueue } from '../queue/base.queue'

@Processor('DeleteFormInTrashSchedule')
export class DeleteFormInTrashSchedule extends BaseQueue {
  constructor(
    private readonly formService: FormService,
    private readonly dataCleanupService: DataCleanupService
  ) {
    super()
  }

  @Process()
  async deleteFormInTrash(): Promise<any> {
    const forms = await this.formService.findAllInTrash()

    if (forms.length > 0) {
      const formIds = forms.map(form => form.id)

      await this.dataCleanupService.deleteFormData(formIds)
      await this.formService.delete(formIds)
    }
  }
}

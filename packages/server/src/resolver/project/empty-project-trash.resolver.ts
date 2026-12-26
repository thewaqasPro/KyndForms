import { FormStatusEnum } from '@kyndform/shared-types-enums'

import { Auth, ProjectGuard } from '@decorator'
import { ProjectDetailInput } from '@graphql'
import { Args, Mutation, Resolver } from '@nestjs/graphql'
import { DataCleanupService, FormService } from '@service'

@Resolver()
@Auth()
export class EmptyProjectTrashResolver {
  constructor(
    private readonly formService: FormService,
    private readonly dataCleanupService: DataCleanupService
  ) {}

  @Mutation(returns => Boolean)
  @ProjectGuard()
  async emptyProjectTrash(@Args('input') input: ProjectDetailInput): Promise<boolean> {
    const forms = await this.formService.findAll(input.projectId, FormStatusEnum.TRASH)

    if (forms.length > 0) {
      const formIds = forms.map(form => form.id)

      await this.dataCleanupService.deleteFormData(formIds)
      await this.formService.delete(formIds)
    }

    return true
  }
}

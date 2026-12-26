import { FormStatusEnum } from '@kyndform/shared-types-enums'
import { BadRequestException } from '@nestjs/common'

import { Auth, Form, FormGuard } from '@decorator'
import { FormDetailInput } from '@graphql'
import { FormModel } from '@model'
import { Args, Mutation, Resolver } from '@nestjs/graphql'
import { DataCleanupService, FormService } from '@service'

@Resolver()
@Auth()
export class DeleteFormResolver {
  constructor(
    private readonly formService: FormService,
    private readonly dataCleanupService: DataCleanupService
  ) {}

  @Mutation(returns => Boolean)
  @FormGuard()
  async deleteForm(
    @Form() form: FormModel,
    @Args('input') input: FormDetailInput
  ): Promise<boolean> {
    // The form itself is only deleted from the trash, so its submissions must not be either.
    if (form.status !== FormStatusEnum.TRASH) {
      throw new BadRequestException('Move the form to the trash before deleting it')
    }

    await this.dataCleanupService.deleteFormData([input.formId])
    await this.formService.delete(input.formId)
    return true
  }
}

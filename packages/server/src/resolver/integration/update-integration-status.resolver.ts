import { Auth, FormGuard } from '@decorator'
import { UpdateIntegrationStatusInput } from '@graphql'
import { IntegrationStatusEnum } from '@model'
import { Args, Mutation, Resolver } from '@nestjs/graphql'
import { IntegrationService } from '@service'

@Resolver()
@Auth()
export class UpdateIntegrationStatusResolver {
  constructor(private readonly integrationService: IntegrationService) {}

  @Mutation(returns => Boolean)
  @FormGuard()
  async updateIntegrationStatus(
    @Args('input')
    input: UpdateIntegrationStatusInput
  ): Promise<boolean> {
    const integration = await this.integrationService.findOne(input.formId, input.appId)

    if (integration) {
      await this.integrationService.update(integration.id, {
        status: input.status,
        // Otherwise one more failure would break an integration that was just switched back on.
        ...(input.status === IntegrationStatusEnum.ACTIVE ? { consecutiveFailures: 0 } : {})
      })
    }

    return true
  }
}

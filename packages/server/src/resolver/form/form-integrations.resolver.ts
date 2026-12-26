import { Auth, FormGuard } from '@decorator'
import { FormDetailInput, FormIntegrationType } from '@graphql'
import { Args, Query, Resolver } from '@nestjs/graphql'
import { IntegrationService } from '@service'
import { maskConfig } from '@utils'

@Resolver()
@Auth()
export class FormIntegrationsResolver {
  constructor(private readonly integrationService: IntegrationService) {}

  @Query(returns => [FormIntegrationType])
  @FormGuard()
  async formIntegrations(@Args('input') input: FormDetailInput): Promise<FormIntegrationType[]> {
    const integrations = await this.integrationService.findAllInForm(input.formId)

    return integrations.map(row => ({
      id: row.id,
      formId: row.formId,
      appId: row.appId,
      config: maskConfig(row.config),
      status: row.status,
      lastFailureAt: row.lastFailureAt,
      consecutiveFailures: row.consecutiveFailures,
      lastErrorMessage: row.lastErrorMessage
    }))
  }
}

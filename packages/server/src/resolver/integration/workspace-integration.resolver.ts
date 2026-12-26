import { BadRequestException } from '@nestjs/common'

import { Auth, Team, TeamGuard } from '@decorator'
import {
  UpdateWorkspaceIntegrationInput,
  WorkspaceIntegrationInput,
  WorkspaceIntegrationType
} from '@graphql'
import { helper, pickObject } from '@kyndform/utils'
import { TeamModel } from '@model'
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql'
import { AppService, FormService, IntegrationService } from '@service'
import { maskConfig, restoreMaskedSecrets } from '@utils'

@Resolver()
@Auth()
export class WorkspaceIntegrationResolver {
  constructor(
    private readonly appService: AppService,
    private readonly integrationService: IntegrationService,
    private readonly formService: FormService
  ) {}

  @Query(returns => WorkspaceIntegrationType, { nullable: true })
  @TeamGuard()
  async workspaceIntegration(
    @Args('input') input: WorkspaceIntegrationInput
  ): Promise<WorkspaceIntegrationType | null> {
    const item = await this.integrationService.findWorkspaceIntegration(input.teamId, input.appId)
    if (!item) return null

    return {
      id: item.id,
      teamId: item.teamId,
      appId: item.appId,
      config: maskConfig(item.config),
      createdAt: (item as any).createdAt,
      updatedAt: (item as any).updatedAt
    }
  }

  @Query(returns => [WorkspaceIntegrationType])
  @TeamGuard()
  async workspaceIntegrations(@Args('teamId') teamId: string): Promise<WorkspaceIntegrationType[]> {
    const items = await this.integrationService.findAllWorkspaceIntegrations(teamId)
    return items.map(item => ({
      id: item.id,
      teamId: item.teamId,
      appId: item.appId,
      config: maskConfig(item.config),
      createdAt: (item as any).createdAt,
      updatedAt: (item as any).updatedAt
    }))
  }

  @Mutation(returns => Boolean)
  @TeamGuard()
  async updateWorkspaceIntegrationSettings(
    @Team() team: TeamModel,
    @Args('input') input: UpdateWorkspaceIntegrationInput
  ): Promise<boolean> {
    if (!team.isOwner) {
      throw new BadRequestException("You don't have permission to change the workspace settings")
    }

    const app = this.appService.findById(input.appId)
    if (!app) {
      throw new BadRequestException(`Integration app "${input.appId}" not found`)
    }

    // Merge known settings only. Omitted settings keep their stored value; an empty string clears one.
    const settingNames: string[] = ((app as any).settings || []).map((s: any) => s.name)
    const updates = pickObject(
      input.config,
      settingNames.filter(name => input.config?.[name] !== undefined)
    )

    if (helper.isEmpty(updates)) {
      throw new BadRequestException('Invalid attributes arguments')
    }

    const { config, unresolved } = restoreMaskedSecrets(updates, await this.findStoredConfig(input))

    if (unresolved.length > 0) {
      throw new BadRequestException(`Please enter the full value for: ${unresolved.join(', ')}`)
    }

    await this.integrationService.updateWorkspaceIntegration(input.teamId, input.appId, config)
    return true
  }

  @Mutation(returns => Boolean)
  @TeamGuard()
  async deleteWorkspaceIntegrationSettings(
    @Team() team: TeamModel,
    @Args('input') input: WorkspaceIntegrationInput
  ): Promise<boolean> {
    if (!team.isOwner) {
      throw new BadRequestException("You don't have permission to change the workspace settings")
    }

    return this.integrationService.deleteWorkspaceIntegration(input.teamId, input.appId)
  }

  /** The config whose masked credentials the client has on screen. */
  private async findStoredConfig(input: UpdateWorkspaceIntegrationInput): Promise<unknown> {
    if (!input.formId) {
      return (await this.integrationService.findWorkspaceIntegration(input.teamId, input.appId))
        ?.config
    }

    const form = await this.formService.findByIdInTeam(input.formId, input.teamId)
    if (!form) {
      throw new BadRequestException('The form does not exist')
    }

    return (await this.integrationService.findOne(input.formId, input.appId))?.config
  }
}

import { IsEnum, IsIn, IsOptional } from 'class-validator'

import { FormDetailInput } from './form.graphql'
import { IntegrationDeliveryStatusEnum, IntegrationStatusEnum } from '@model'
import { Field, InputType, ObjectType } from '@nestjs/graphql'
import { GraphQLJSONObject } from 'graphql-type-json'

@InputType()
export class IntegrationInput extends FormDetailInput {
  @Field()
  appId: string
}

@InputType()
export class IntegrationOAuthInput extends IntegrationInput {
  @Field()
  code: string
}

@InputType()
export class UpdateIntegrationInput extends IntegrationInput {
  @Field(type => GraphQLJSONObject)
  config: Record<string, any>
}

@InputType()
export class UpdateIntegrationStatusInput extends IntegrationInput {
  @Field(type => Number)
  @IsEnum(IntegrationStatusEnum)
  status: IntegrationStatusEnum
}

@InputType()
export class GetIntegrationLogsInput extends FormDetailInput {
  @Field({ nullable: true })
  integrationId?: string

  @Field({ nullable: true })
  appId?: string

  @Field(type => [String], { nullable: true })
  @IsOptional()
  @IsIn(Object.values(IntegrationDeliveryStatusEnum), { each: true })
  statuses?: string[]

  @Field({ nullable: true, defaultValue: 50 })
  limit?: number

  @Field({ nullable: true, defaultValue: 0 })
  skip?: number
}

@InputType()
export class RetryIntegrationDeliveryInput extends FormDetailInput {
  @Field()
  logId: string
}

@InputType()
export class RetryFailedDeliveriesInput extends FormDetailInput {
  @Field({ nullable: true })
  appId?: string
}

@ObjectType()
export class IntegrationDeliveryAttemptType {
  @Field()
  at: Date

  @Field()
  status: string

  @Field({ nullable: true })
  responseStatus?: number

  @Field({ nullable: true })
  executionDurationMs?: number

  @Field({ nullable: true })
  errorMessage?: string
}

@ObjectType()
export class IntegrationDeliveryLogType {
  @Field()
  id: string

  @Field()
  formId: string

  @Field()
  integrationId: string

  @Field()
  appId: string

  @Field()
  submissionId: string

  @Field({ nullable: true })
  endpointUrl?: string

  @Field({ nullable: true })
  requestMethod?: string

  @Field({ nullable: true })
  requestPayload?: string

  @Field({ nullable: true })
  responseStatus?: number

  @Field({ nullable: true })
  responseBody?: string

  @Field({ nullable: true })
  executionDurationMs?: number

  @Field({ nullable: true })
  errorMessage?: string

  @Field()
  attempts: number

  @Field()
  status: string

  @Field(type => [IntegrationDeliveryAttemptType])
  history: IntegrationDeliveryAttemptType[]

  @Field()
  isAlertSent: boolean

  @Field()
  createdAt: Date

  @Field({ nullable: true })
  updatedAt?: Date
}

@ObjectType()
export class IntegrationLogsResultType {
  @Field(type => [IntegrationDeliveryLogType])
  logs: IntegrationDeliveryLogType[]

  @Field()
  total: number

  /** Number of deliveries per status, ignoring the status filter. */
  @Field(type => GraphQLJSONObject)
  counts: Record<string, number>
}

@InputType()
export class WorkspaceIntegrationInput {
  @Field()
  teamId: string

  @Field()
  appId: string
}

@InputType()
export class UpdateWorkspaceIntegrationInput extends WorkspaceIntegrationInput {
  /** Set when the credentials of this form are being shared with the workspace. */
  @Field({ nullable: true })
  formId?: string

  @Field(type => GraphQLJSONObject)
  config: Record<string, any>
}

@ObjectType()
export class WorkspaceIntegrationType {
  @Field()
  id: string

  @Field()
  teamId: string

  @Field()
  appId: string

  @Field(type => GraphQLJSONObject, { nullable: true })
  config?: Record<string, any>

  @Field({ nullable: true })
  createdAt?: Date

  @Field({ nullable: true })
  updatedAt?: Date
}

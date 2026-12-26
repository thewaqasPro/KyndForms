import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose'
import { Document } from 'mongoose'

export enum IntegrationDeliveryStatusEnum {
  /** Waiting for its first attempt, or for a replay. */
  QUEUED = 'queued',
  /** The last attempt failed and another one is scheduled. */
  RETRYING = 'retrying',
  SUCCESS = 'success',
  FAILED = 'failed',
  SKIPPED = 'skipped',
  /** Held back because the integration is broken. Can be replayed once it is fixed. */
  PAUSED = 'paused'
}

export interface IntegrationDeliveryAttempt {
  at: Date
  status: IntegrationDeliveryStatusEnum
  responseStatus?: number
  executionDurationMs?: number
  errorMessage?: string
}

/** One submission sent to one integration, including all of its attempts and replays. */
@Schema({
  timestamps: true
})
export class IntegrationDeliveryLogModel extends Document {
  @Prop({ required: true, index: true })
  formId: string

  @Prop({ required: true, index: true })
  integrationId: string

  @Prop({ required: true })
  appId: string

  @Prop({ required: true, index: true })
  submissionId: string

  @Prop()
  endpointUrl?: string

  @Prop()
  requestMethod?: string

  @Prop()
  requestPayload?: string

  @Prop({ type: Number })
  responseStatus?: number

  @Prop()
  responseBody?: string

  @Prop({ type: Number, default: 0 })
  executionDurationMs?: number

  @Prop()
  errorMessage?: string

  @Prop({ type: Number, default: 1 })
  attempts: number

  @Prop({ type: [Object], default: [] })
  history?: IntegrationDeliveryAttempt[]

  @Prop({
    type: String,
    enum: Object.values(IntegrationDeliveryStatusEnum),
    default: IntegrationDeliveryStatusEnum.SUCCESS,
    index: true
  })
  status: IntegrationDeliveryStatusEnum

  @Prop({ type: Boolean, default: false })
  isAlertSent: boolean

  @Prop({ default: Date.now, expires: 30 * 24 * 60 * 60 }) // Auto-expire after 30 days
  createdAt: Date

  updatedAt?: Date
}

export const IntegrationDeliveryLogSchema = SchemaFactory.createForClass(
  IntegrationDeliveryLogModel
)

IntegrationDeliveryLogSchema.index({ formId: 1, integrationId: 1, createdAt: -1 })
IntegrationDeliveryLogSchema.index({ formId: 1, status: 1, createdAt: -1 })
// Finds deliveries that got stuck
IntegrationDeliveryLogSchema.index({ status: 1, updatedAt: 1 })

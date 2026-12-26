import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Model } from 'mongoose'

import { SubmissionService } from './submission.service'
import {
  FormAnalyticModel,
  FormReportModel,
  IntegrationDeliveryLogModel,
  IntegrationModel,
  SubmissionIpLimitModel,
  WorkspaceIntegrationModel
} from '@model'

/** Removes everything that belongs to a form or workspace before it is permanently deleted. */
@Injectable()
export class DataCleanupService {
  constructor(
    private readonly submissionService: SubmissionService,
    @InjectModel(IntegrationModel.name)
    private readonly integrationModel: Model<IntegrationModel>,
    @InjectModel(IntegrationDeliveryLogModel.name)
    private readonly deliveryLogModel: Model<IntegrationDeliveryLogModel>,
    @InjectModel(FormAnalyticModel.name)
    private readonly formAnalyticModel: Model<FormAnalyticModel>,
    @InjectModel(FormReportModel.name)
    private readonly formReportModel: Model<FormReportModel>,
    @InjectModel(SubmissionIpLimitModel.name)
    private readonly submissionIpLimitModel: Model<SubmissionIpLimitModel>,
    @InjectModel(WorkspaceIntegrationModel.name)
    private readonly workspaceIntegrationModel: Model<WorkspaceIntegrationModel>
  ) {}

  public async deleteFormData(formIds: string[]): Promise<void> {
    // Mongoose drops undefined conditions, which would match every form.
    const ids = formIds.filter(Boolean)
    if (ids.length === 0) return

    const conditions = { formId: { $in: ids } }

    // Credentials go first: they matter most if a later step fails.
    await this.integrationModel.deleteMany(conditions)
    await Promise.all([
      this.submissionService.deleteAll(ids),
      this.deliveryLogModel.deleteMany(conditions),
      this.formAnalyticModel.deleteMany(conditions),
      this.formReportModel.deleteMany(conditions),
      this.submissionIpLimitModel.deleteMany(conditions)
    ])
  }

  public async deleteWorkspaceData(teamId: string): Promise<void> {
    if (!teamId) return

    await this.workspaceIntegrationModel.deleteMany({ teamId })
  }
}

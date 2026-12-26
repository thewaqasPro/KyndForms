import { Answer, SubmissionCategoryEnum, SubmissionStatusEnum } from '@kyndform/shared-types-enums'
import { BadRequestException, Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Model } from 'mongoose'

import { FormService } from './form.service'
import { RedisService } from './redis.service'
import { SystemSettingService } from './system-setting.service'
import { date, helper } from '@kyndform/utils'
import { SubmissionModel } from '@model'
import { getUpdateQuery } from '@utils'

const { isValid } = helper

interface FindSubmissionOptions {
  formId: string
  category?: SubmissionCategoryEnum
  labelId?: string
  page?: number
  limit?: number
}

interface UpdateCategoryOptions {
  formId: string
  submissionIds: string[]
  category: SubmissionCategoryEnum
}

@Injectable()
export class SubmissionService {
  constructor(
    @InjectModel(SubmissionModel.name)
    private readonly submissionModel: Model<SubmissionModel>,
    private readonly formService: FormService,
    private readonly redisService: RedisService,
    private readonly systemSettingService?: SystemSettingService
  ) {}

  async findById(id: string): Promise<SubmissionModel | null> {
    return this.submissionModel.findById(id)
  }

  async findByFormId(formId: string, submissionId: string): Promise<SubmissionModel | null> {
    return this.submissionModel.findOne({
      _id: submissionId,
      formId
    })
  }

  async findAll({
    formId,
    category,
    labelId,
    page = 1,
    limit = 30
  }: FindSubmissionOptions): Promise<SubmissionModel[]> {
    const conditions: Record<string, any> = {
      formId,
      status: SubmissionStatusEnum.PUBLIC
    }

    if (helper.isValid(category)) {
      conditions.category = category
    }

    if (helper.isValid(labelId)) {
      conditions.labels = labelId
    }

    return this.submissionModel
      .find(conditions)
      .skip((page - 1) * limit)
      .limit(limit)
      .sort({
        _id: -1
      })
  }

  async countAllWithFieldId(formId: string, fieldId: string): Promise<number> {
    return this.submissionModel.countDocuments({
      formId,
      'answers.id': fieldId,
      status: SubmissionStatusEnum.PUBLIC
    })
  }

  async findAllWithFieldId(
    formId: string,
    fieldId: string,
    page = 1,
    limit = 30
  ): Promise<SubmissionModel[]> {
    const answers = {
      $elemMatch: {
        id: fieldId as string
      }
    }
    const projections = {
      id: 1,
      answers,
      endAt: 1
    }
    const conditions: Record<string, any> = {
      formId,
      answers,
      status: SubmissionStatusEnum.PUBLIC
    }

    return this.submissionModel
      .find(conditions)
      .select(projections)
      .skip((page - 1) * limit)
      .limit(limit)
      .sort({
        endAt: -1
      })
  }

  async findAllGroupInFieldIds(
    formId: string,
    fieldIds: string[],
    limit = 10
  ): Promise<SubmissionModel[]> {
    if (helper.isEmpty(fieldIds)) {
      return []
    }

    const hasField = { 'answers.id': { $in: fieldIds } }
    const maxAnswers = limit * fieldIds.length

    return this.submissionModel.aggregate([
      // Every submission has at least one matching answer, so the newest answers are all within the
      // first `maxAnswers` submissions. Without this step MongoDB unwinds every form's submissions.
      { $match: { formId, ...hasField } },
      { $sort: { endAt: -1 } },
      { $limit: maxAnswers },
      { $project: { answers: 1, endAt: 1 } },
      { $unwind: '$answers' },
      { $match: hasField },
      { $limit: maxAnswers },
      {
        $group: {
          _id: '$answers.id',
          answers: {
            $push: {
              submissionId: '$_id',
              kind: '$answers.kind',
              value: '$answers.value',
              endAt: '$endAt'
            }
          }
        }
      },
      {
        $project: {
          answers: { $slice: ['$answers', limit] }
        }
      }
    ])
  }

  public async count({ formId, category, labelId }: FindSubmissionOptions): Promise<number> {
    const conditions: Record<string, any> = {
      formId,
      status: SubmissionStatusEnum.PUBLIC
    }

    if (helper.isValid(category)) {
      conditions.category = category
    }

    if (helper.isValid(labelId)) {
      conditions.labels = labelId
    }
    return this.submissionModel.countDocuments(conditions)
  }

  public async countInForm(formId: string): Promise<number> {
    return this.submissionModel.countDocuments({
      formId
    })
  }

  public async countAllInTeam(teamId: string): Promise<number> {
    const formIds = await this.formService.findIdsInTeam(teamId)

    if (isValid(formIds)) {
      return this.countAll(formIds, {
        createdAt: {
          $gte: date().startOf('month').toDate()
        }
      })
    }

    return 0
  }

  public countAll(formIds: string[], filters: Record<string, any> = {}): Promise<number> {
    return this.submissionModel.countDocuments({
      formId: {
        $in: formIds
      },
      ...filters
    })
  }

  public async countInForms(formIds: string[]): Promise<any> {
    return this.submissionModel
      .aggregate<SubmissionModel>([
        {
          $match: {
            formId: {
              $in: formIds
            }
          }
        },
        {
          $group: {
            _id: `$formId`,
            count: {
              $sum: 1
            }
          }
        }
      ])
      .exec()
  }

  public async countInTeams(teamIds: string[]): Promise<any> {
    return this.submissionModel
      .aggregate<SubmissionModel>([
        {
          $match: {
            teamId: {
              $in: teamIds
            }
          }
        },
        {
          $group: {
            _id: `$formId`,
            count: {
              $sum: 1
            }
          }
        }
      ])
      .exec()
  }

  public async create(submission: SubmissionModel | any): Promise<string> {
    const result = await this.submissionModel.create(submission)
    return result.id
  }

  public async createWithinQuota(
    submission: SubmissionModel | any,
    quotaLimit?: number
  ): Promise<string> {
    if (this.systemSettingService) {
      const settings = await this.systemSettingService.getSettings()
      if (settings.maxSubmissionsPerMonth && settings.maxSubmissionsPerMonth > 0) {
        let teamId = submission.teamId
        if (!teamId && submission.formId) {
          const form = await this.formService.findById(submission.formId)
          teamId = form?.teamId
        }
        if (teamId) {
          const count = await this.countAllInTeam(teamId)
          if (count >= settings.maxSubmissionsPerMonth) {
            throw new BadRequestException('Monthly submission quota reached for this workspace')
          }
        }
      }
    }

    if (!Number.isSafeInteger(quotaLimit) || quotaLimit! < 1) {
      return this.create(submission)
    }

    // Serialize the authoritative Mongo count and insert. Unlike a second counter, this cannot
    // drift when submissions are deleted, imported, or a write fails after reserving a slot.
    return this.redisService.withLock(`submission-quota:${submission.formId}`, '30s', async () => {
      const count = await this.countInForm(submission.formId)

      if (count >= quotaLimit!) {
        throw new BadRequestException(
          'The submission quota exceeds, new submissions are no longer accepted'
        )
      }

      return this.create(submission)
    })
  }

  public async maskAsPrivate(formId: string, submissionIds?: string[]): Promise<boolean> {
    const conditions: any = {
      formId
    }

    if (helper.isValidArray(submissionIds)) {
      if (submissionIds.length === 0) {
        return false
      }
      conditions._id = {
        $in: submissionIds
      }
    }

    const result = await this.submissionModel.updateMany(conditions, {
      status: SubmissionStatusEnum.PRIVATE
    })
    return result.matchedCount > 0
  }

  public async deleteByIds(formId: string, submissionIds?: string[]): Promise<boolean> {
    if (!helper.isValidArray(submissionIds) || submissionIds.length === 0) {
      return false
    }

    const conditions: any = {
      formId,
      _id: {
        $in: submissionIds
      }
    }

    const result = await this.submissionModel.deleteMany(conditions)
    return (result.deletedCount ?? 0) > 0
  }

  public async deleteAll(formId: string | string[]): Promise<boolean> {
    const conditions: Record<string, any> = {
      formId
    }

    if (helper.isValidArray(formId)) {
      conditions.formId = {
        $in: formId as string[]
      }
    }

    const result = await this.submissionModel.deleteMany(conditions)
    return (result.deletedCount ?? 0) > 0
  }

  public async updateCategory({
    formId,
    submissionIds,
    category
  }: UpdateCategoryOptions): Promise<boolean> {
    const result = await this.submissionModel.updateMany(
      {
        formId,
        _id: {
          $in: submissionIds
        }
      },
      {
        category
      }
    )
    return result.matchedCount > 0
  }

  async findByIds(formId: string, submissionIds: string[]): Promise<SubmissionModel[]> {
    const conditions: Record<string, any> = {
      formId,
      _id: {
        $in: submissionIds
      },
      status: SubmissionStatusEnum.PUBLIC
    }
    return this.submissionModel.find(conditions)
  }

  async findAllByForm(formId: string): Promise<SubmissionModel[]> {
    return this.submissionModel
      .find({ formId, status: SubmissionStatusEnum.PUBLIC })
      .sort({ _id: -1 })
  }

  /** Reads the answers of all submissions one by one, without keeping them in memory. */
  streamAnswers(formId: string): AsyncIterable<Pick<SubmissionModel, 'answers'>> {
    return this.submissionModel
      .find({ formId, status: SubmissionStatusEnum.PUBLIC })
      .select({ 'answers.id': 1, 'answers.kind': 1, 'answers.value': 1 })
      .lean()
      .cursor({ batchSize: 500 }) as any
  }

  async createAnswer(submissionId: string, answer: Answer): Promise<boolean> {
    const result = await this.submissionModel.updateOne(
      {
        _id: submissionId
      },
      {
        $push: {
          answers: answer
        }
      }
    )
    return result.acknowledged
  }

  async updateAnswer(submissionId: string, answer: Answer): Promise<boolean> {
    const updates = {
      kind: answer.kind,
      properties: answer.properties,
      value: answer.value
    }

    const result = await this.submissionModel.updateOne(
      {
        _id: submissionId,
        'answers.id': answer.id
      },
      {
        $set: getUpdateQuery(updates, 'answers.$', false)
      }
    )
    return result.acknowledged
  }

  async analytic(formId: string, startAt: number, endAt: number) {
    return this.submissionModel.aggregate([
      {
        $match: {
          formId: formId,
          startAt: { $gte: startAt },
          endAt: { $lte: endAt }
        }
      },
      {
        $group: {
          _id: null,
          avgAverageTime: {
            $avg: { $subtract: ['$endAt', '$startAt'] }
          },
          avgSubmissionCount: { $sum: 1 }
        }
      }
    ])
  }
}

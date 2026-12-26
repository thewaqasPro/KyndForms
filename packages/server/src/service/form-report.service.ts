import { FieldKindEnum, FormField } from '@kyndform/shared-types-enums'
import { InjectQueue } from '@nestjs/bull'
import { Injectable } from '@nestjs/common'
import { InjectModel } from '@nestjs/mongoose'
import { Queue } from 'bull'
import { Model } from 'mongoose'

import { FormService } from './form.service'
import { RedisService } from './redis.service'
import { SubmissionService } from './submission.service'
import { FORM_REPORT_RATE } from '@environments'
import { flattenFields } from '@kyndform/answer-utils'
import { helper } from '@kyndform/utils'
import { FormReportModel, FormReportResponse, SubmissionModel } from '@model'

const CHOICE_KINDS: string[] = [
  FieldKindEnum.YES_NO,
  FieldKindEnum.MULTIPLE_CHOICE,
  FieldKindEnum.PICTURE_CHOICE,
  'custom_single',
  'custom_multiple'
]
const SCORE_KINDS: string[] = [FieldKindEnum.OPINION_SCALE, FieldKindEnum.RATING]

/** Counts the answers per field while reading the submissions, so memory use stays small. */
export async function summarizeAnswers(
  fields: FormField[],
  submissions: AsyncIterable<Pick<SubmissionModel, 'answers'>>
): Promise<{ responses: FormReportResponse[]; total: number }> {
  const rows = new Map(
    fields.map(field => [field.id, { field, count: 0, sum: 0, chooses: [] as any[] }])
  )
  let total = 0

  for await (const submission of submissions) {
    const seen = new Set<string>()
    total += 1

    for (const answer of submission.answers || []) {
      const row = answer && rows.get(answer.id)

      if (!row || seen.has(answer.id)) {
        continue
      }

      seen.add(answer.id)
      row.count += 1

      if (helper.isNil(answer.value)) {
        continue
      }

      if (CHOICE_KINDS.includes(row.field.kind)) {
        const choices = row.field.properties?.choices
        const values =
          answer.kind === FieldKindEnum.YES_NO ? [answer.value] : answer.value.value || []

        if (helper.isValidArray(choices)) {
          choices!.forEach((choice, index) => {
            row.chooses[index] ??= { id: choice.id, count: 0 }
            row.chooses[index].count += values.includes(choice.id) ? 1 : 0
          })
        }
      } else if (SCORE_KINDS.includes(row.field.kind)) {
        const value = Number(answer.value)

        row.sum += value
        row.chooses[value] = (row.chooses[value] || 0) + 1
      }
    }
  }

  const responses = [...rows.values()]
    .filter(row => row.count > 0)
    .map(({ field, count, sum, chooses }) => ({
      id: field.id,
      total,
      count,
      average: parseFloat((sum / count).toFixed(1)) || 0,
      chooses
    }))

  return { responses, total }
}

@Injectable()
export class FormReportService {
  constructor(
    @InjectModel(FormReportModel.name)
    private readonly formReportModel: Model<FormReportModel>,
    private readonly formService: FormService,
    private readonly redisService: RedisService,
    private readonly submissionService: SubmissionService,
    @InjectQueue('FormReportQueue')
    private readonly formReportQueue: Queue
  ) {}

  public async findById(formId: string): Promise<FormReportModel | null> {
    return this.formReportModel.findOne({
      formId
    })
  }

  public async addQueue(formId: string): Promise<void> {
    const redisKey = `rate:FormReportQueue:${formId}`
    const cache = await this.redisService.get(redisKey)

    if (helper.isEmpty(cache)) {
      await this.redisService.set({
        key: redisKey,
        value: 1,
        duration: FORM_REPORT_RATE
      })
      this.formReportQueue.add({
        formId
      })
    }
  }

  public async generate(formId: string): Promise<void> {
    const form = await this.formService.findById(formId)
    if (!form || form.fields.length < 1) {
      return
    }

    const { responses, total } = await summarizeAnswers(
      flattenFields(form.fields),
      this.submissionService.streamAnswers(formId)
    )
    if (total < 1) {
      return
    }

    const formReport = await this.findById(formId)

    if (formReport) {
      await this.update(formReport.id, { responses })
    } else {
      await this.create({
        formId,
        responses
      })
    }
  }

  async create(data: FormReportModel | any): Promise<string | undefined> {
    const result = await this.formReportModel.create(data)
    return result.id
  }

  async update(id: string, updates: Record<string, any>): Promise<any> {
    const result = await this.formReportModel.updateOne(
      {
        _id: id
      },
      updates
    )
    return result.acknowledged
  }
}

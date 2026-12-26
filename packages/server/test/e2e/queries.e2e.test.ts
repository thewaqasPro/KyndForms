import * as assert from 'assert'
import * as mongoose from 'mongoose'

import { FormModel, FormSchema, SubmissionModel, SubmissionSchema } from '../../src/model'
import { FormService } from '../../src/service/form.service'
import { SubmissionService } from '../../src/service/submission.service'

import { defineSuite } from './helpers/runner'

/** Runs the queries for reports and lists against a real MongoDB, in a database of their own. */
export function build() {
  const { suite, test } = defineSuite('queries')
  // Not MONGO_URI, which a local .env file may point at a shared database.
  const uri = process.env.E2E_MONGO_URI

  if (!uri) return suite

  async function withModels(
    callback: (
      service: SubmissionService,
      formService: FormService,
      submissions: mongoose.Model<any>,
      forms: mongoose.Model<any>
    ) => Promise<void>
  ) {
    const connection = await mongoose
      .createConnection(uri!, { dbName: `kyndform_queries_${process.pid}` })
      .asPromise()

    try {
      const submissions = connection.model(SubmissionModel.name, SubmissionSchema) as any
      const forms = connection.model(FormModel.name, FormSchema) as any
      const formService = new FormService(forms, {} as any, {} as any, {} as any)
      const service = new SubmissionService(submissions, formService, {} as any)
      await callback(service, formService, submissions, forms)
    } finally {
      await connection.dropDatabase()
      await connection.close()
    }
  }

  // Inserted without the schema, so that only the values the queries need have to be given.
  const answer = (id: string, value: string) => ({ id, kind: 'short_text', value })

  test('latest answers are grouped per field, newest first, for one form only', () =>
    withModels(async (service, _, submissions) => {
      const rows = Array.from({ length: 30 }, (__, i) => ({
        formId: 'one',
        status: 1,
        endAt: 1000 + i,
        answers: [answer('a', `a${i}`), ...(i < 5 ? [answer('b', `b${i}`)] : []), answer('c', 'c')]
      }))
      await submissions.collection.insertMany([
        ...rows,
        { formId: 'two', status: 1, endAt: 9999, answers: [answer('a', 'other form')] }
      ] as any)

      const result: any[] = await service.findAllGroupInFieldIds('one', ['a', 'b'], 20)
      const values = (id: string) =>
        result.find(row => row._id === id)?.answers.map((row: any) => row.value)

      assert.strictEqual(values('a').length, 20)
      assert.strictEqual(values('a')[0], 'a29')
      assert.deepStrictEqual(values('b'), ['b4', 'b3', 'b2', 'b1', 'b0'])
      assert.strictEqual(values('c'), undefined)
    }))

  test('answers are streamed for one form', () =>
    withModels(async (service, _, submissions) => {
      const { SubmissionStatusEnum } = await import('@kyndform/shared-types-enums')
      await submissions.collection.insertMany(
        ['one', 'one', 'two'].map(formId => ({
          formId,
          status: SubmissionStatusEnum.PUBLIC,
          answers: [answer('a', formId)]
        })) as any
      )

      const seen: any[] = []
      for await (const row of service.streamAnswers('one')) seen.push(row.answers[0].value)

      assert.deepStrictEqual(seen, ['one', 'one'])
    }))

  test('lists of forms leave out translations and keep the draft state', () =>
    withModels(async (_, formService, __, forms) => {
      const { FormStatusEnum } = await import('@kyndform/shared-types-enums')
      await forms.collection.insertOne({
        _id: 'form1',
        teamId: 'team',
        projectId: 'project',
        name: 'Contact',
        status: FormStatusEnum.NORMAL,
        version: 0,
        _drafts: JSON.stringify([{ id: 'x' }]),
        fields: [{ id: 'x' }],
        translations: { de: { x: { title: 'Titel' } } }
      } as any)

      const [form] = await formService.findAll('project', FormStatusEnum.NORMAL)

      assert.strictEqual(form.name, 'Contact')
      assert.strictEqual(form.get('translations'), undefined)
      assert.strictEqual(form.get('isDraft'), false)
      assert.strictEqual(form.get('canPublish'), false)
      assert.deepStrictEqual(await formService.findIdsInTeam('team'), ['form1'])
    }))

  return suite
}

import * as assert from 'assert'

import { summarizeAnswers } from '../src/service/form-report.service'

const choices = [{ id: 'red' }, { id: 'green' }]
const fields = [
  { id: 'name', kind: 'short_text' },
  { id: 'colour', kind: 'multiple_choice', properties: { choices } },
  { id: 'agree', kind: 'yes_no', properties: { choices: [{ id: 'yes' }, { id: 'no' }] } },
  { id: 'rate', kind: 'rating' },
  { id: 'unused', kind: 'short_text' }
] as any[]

async function* stream(rows: any[]) {
  yield* rows.map(answers => ({ answers }))
}

async function main() {
  const { responses, total } = await summarizeAnswers(
    fields,
    stream([
      [
        { id: 'name', kind: 'short_text', value: 'Ann' },
        { id: 'name', kind: 'short_text', value: 'counted once' },
        { id: 'colour', kind: 'multiple_choice', value: { value: ['red', 'green'] } },
        { id: 'agree', kind: 'yes_no', value: 'yes' },
        { id: 'rate', kind: 'rating', value: 5 }
      ],
      [
        { id: 'colour', kind: 'multiple_choice', value: { value: ['red', 'deleted'] } },
        { id: 'rate', kind: 'rating', value: '2' },
        { id: 'removed-field', kind: 'short_text', value: 'x' }
      ],
      [{ id: 'colour', kind: 'multiple_choice', value: null }],
      undefined
    ])
  )
  const byId = Object.fromEntries(responses.map(row => [row.id, row])) as any

  assert.strictEqual(total, 4)
  assert.deepStrictEqual(Object.keys(byId), ['name', 'colour', 'agree', 'rate'])
  assert.strictEqual(byId.name.count, 1)
  assert.strictEqual(byId.colour.count, 3)
  assert.deepStrictEqual(byId.colour.chooses, [
    { id: 'red', count: 2 },
    { id: 'green', count: 1 }
  ])
  assert.deepStrictEqual(byId.agree.chooses, [
    { id: 'yes', count: 1 },
    { id: 'no', count: 0 }
  ])
  assert.strictEqual(byId.rate.average, 3.5)
  assert.strictEqual(byId.rate.chooses[5], 1)
  assert.strictEqual(byId.rate.chooses[2], 1)
  console.log('form report tests passed')
}

main().catch(err => {
  console.error(err)
  process.exit(1)
})

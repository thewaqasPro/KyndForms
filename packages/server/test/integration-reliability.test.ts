import {
  CaptchaKindEnum,
  FieldKindEnum,
  SubmissionCategoryEnum
} from '@kyndform/shared-types-enums'
import { ExecutionContextHost } from '@nestjs/core/helpers/execution-context-host'
import * as assert from 'assert'
import got from 'got'
import * as http from 'http'
import * as mongoose from 'mongoose'

import { PermissionGuard } from '../src/common/guard/permission.guard'
import { HeadlessFormController } from '../src/controller/headless-form.controller'
import {
  IntegrationDeliveryStatusEnum,
  IntegrationStatusEnum,
  WorkspaceIntegrationSchema
} from '../src/model'
import { WorkspaceIntegrationResolver } from '../src/resolver/integration/workspace-integration.resolver'
import { AppService } from '../src/service/app.service'
import { EndpointService } from '../src/service/endpoint.service'
import { IntegrationDeliveryService } from '../src/service/integration-delivery.service'
import { IntegrationService } from '../src/service/integration.service'
import { md5 } from '../src/utils/crypto'
import { sendIntegrationRequest } from '../src/utils/integration-request'

import * as apps from '../src/apps'
import { extractPodiumData } from '../src/apps/podium'
import { IntegrationQueue } from '../src/queue/integration-queue'
import './polyfill-node26'

const EMAIL_ANSWER = {
  id: 'e',
  kind: FieldKindEnum.EMAIL,
  title: 'Email',
  value: 'Lead@Example.com'
}

function httpError(statusCode: number, body: any = {}) {
  return Object.assign(new Error(`Response code ${statusCode}`), { response: { statusCode, body } })
}

async function withGot(
  handler: (method: string, url: string, options: any) => any,
  callback: () => Promise<void>
) {
  const original = { post: got.post, put: got.put, patch: got.patch }
  try {
    for (const method of ['post', 'put', 'patch'] as const) {
      ;(got as any)[method] = async (url: string, options: any) => handler(method, url, options)
    }
    await callback()
  } finally {
    Object.assign(got, original)
  }
}

/** Emulates the Redis lock: callbacks for one key run strictly one after another. */
function createLock() {
  const tails = new Map<string, Promise<any>>()
  return {
    keys: tails,
    withLock: (key: string, _ttl: string, callback: () => Promise<any>) => {
      const next = (tails.get(key) || Promise.resolve()).catch(() => undefined).then(callback)
      tails.set(key, next)
      return next
    }
  }
}

function createQueue(options: {
  forms: Record<string, any>
  workspace?: Record<string, any>
  answers?: any[]
  appService?: any
  record?: (attempt: any) => Promise<any>
}) {
  const attempts: any[] = []
  const integrationService = {
    findById: async (id: string) => ({ id, config: { ...options.forms[id] } }),
    findWorkspaceIntegration: async () =>
      options.workspace ? { config: { ...options.workspace } } : null,
    updateConfig: async (id: string, updates: any) => Object.assign(options.forms[id], updates),
    updateWorkspaceIntegration: async (_team: string, _app: string, updates: any) =>
      Object.assign(options.workspace!, updates)
  }
  const queue = new IntegrationQueue(
    options.appService || (new AppService() as any),
    integrationService as any,
    { findById: async () => ({ id: 'sub', answers: options.answers ?? [EMAIL_ANSWER] }) } as any,
    { findById: async (id: string) => ({ id, name: 'Form', teamId: 'team', fields: [] }) } as any,
    {
      recordAttempt: options.record || (async (attempt: any) => attempts.push(attempt))
    } as any,
    createLock() as any
  )
  const run = (appId: string, formId = 'a', job = {}) =>
    queue.process({
      data: { appId, integrationId: formId, formId, submissionId: 'sub' },
      attemptsMade: 0,
      opts: { attempts: 3 },
      ...job
    } as any)

  return { run, attempts }
}

function createDeliveryService(doc: any) {
  const logs: any[] = []
  const service = new IntegrationDeliveryService(
    { create: async (log: any) => logs.push(log) } as any,
    {
      findByIdAndUpdate: async (_id: string, { $inc, $set }: any) => {
        doc.consecutiveFailures += $inc.consecutiveFailures
        return Object.assign(doc, $set)
      },
      updateOne: async (query: any, { $set }: any) => {
        if (query.status?.$ne !== undefined && query.status.$ne === doc.status) return
        Object.assign(doc, $set)
      }
    } as any,
    { find: async () => [] } as any,
    { find: async () => [] } as any,
    {} as any
  )
  return { service, logs }
}

async function testOneBadSubmissionDoesNotBreakIntegration() {
  const doc = { status: IntegrationStatusEnum.ACTIVE, consecutiveFailures: 0 }
  const { service } = createDeliveryService(doc)
  const { run } = createQueue({
    forms: { a: { accessToken: 'x' } },
    record: a => service.recordAttempt(a)
  })

  await withGot(
    () => {
      throw httpError(500)
    },
    async () => {
      const submit = async () => {
        for (const attemptsMade of [0, 1, 2]) {
          await assert.rejects(run('hubspot', 'a', { attemptsMade }))
        }
      }
      await submit()
      await submit()
      assert.strictEqual(doc.consecutiveFailures, 2)
      assert.strictEqual(doc.status, IntegrationStatusEnum.ACTIVE)
      await submit()
      assert.strictEqual(doc.status, IntegrationStatusEnum.BROKEN)
    }
  )
}

async function testDisabledIntegrationIsNotReenabled() {
  const doc = { status: IntegrationStatusEnum.DISABLED, consecutiveFailures: 0 }
  const { service } = createDeliveryService(doc)
  await service.recordAttempt({ status: IntegrationDeliveryStatusEnum.SUCCESS } as any)
  assert.strictEqual(doc.status, IntegrationStatusEnum.DISABLED)
}

async function testBrokenAndSpamAreRecordedNotSent() {
  const queued: any[] = []
  const mails: any[] = []
  const logs: any[] = []
  const integrations = [
    { id: 'i1', appId: 'hubspot', status: IntegrationStatusEnum.ACTIVE },
    { id: 'i2', appId: 'podium', status: IntegrationStatusEnum.BROKEN },
    { id: 'i3', appId: 'google-analytics', status: IntegrationStatusEnum.ACTIVE }
  ]
  const service = new IntegrationService(
    {
      find: async (query: any) => integrations.filter(i => query.status.$in.includes(i.status))
    } as any,
    {} as any,
    { add: async (data: any) => queued.push(data) } as any,
    { add: async (data: any) => mails.push(data) } as any,
    { recordAttempt: async (log: any) => logs.push(log) } as any
  )
  const form = { id: 'f', settings: { enableEmailNotification: true } } as any

  await service.addQueue(form, 's1', SubmissionCategoryEnum.INBOX)
  assert.deepStrictEqual(
    queued.map(q => q.integrationId),
    ['i1']
  )
  assert.deepStrictEqual(
    logs.map(l => [l.integrationId, l.status]),
    [['i2', 'paused']]
  )
  assert.strictEqual(mails.length, 1)

  logs.length = 0
  await service.addQueue(form, 's2', SubmissionCategoryEnum.SPAM)
  assert.strictEqual(queued.length, 1)
  assert.strictEqual(mails.length, 1)
  assert.deepStrictEqual(
    logs.map(l => [l.integrationId, l.status]),
    [
      ['i1', 'skipped'],
      ['i2', 'skipped']
    ]
  )
}

async function testMissingSettingsAreNeverLoggedAsSuccess() {
  for (const app of Object.values(apps) as any[]) {
    if (typeof app.run !== 'function') continue
    const { run, attempts } = createQueue({ forms: { a: {} } })
    await run(app.id)
    assert.strictEqual(attempts[0].status, 'skipped', app.id)
    assert.ok(attempts[0].errorMessage, app.id)
    assert.strictEqual(attempts[0].responseStatus, undefined, app.id)
  }
}

async function testLoggingFailureDoesNotResend() {
  let sent = 0
  const { run } = createQueue({
    forms: { a: { accessToken: 'x' } },
    record: async () => {
      throw new Error('mongo down')
    }
  })
  await withGot(
    () => {
      sent += 1
      return { statusCode: 201, body: '{}' }
    },
    () => run('hubspot')
  )
  assert.strictEqual(sent, 1)
}

async function testExistingContactsAreUpdated() {
  const calls: any[] = []
  const hubspot = createQueue({ forms: { a: { accessToken: 'x' } } })
  await withGot(
    (method, url, options) => {
      calls.push([method, url, options.json])
      if (method === 'post') throw httpError(409)
      return { statusCode: 200, body: '{}' }
    },
    () => hubspot.run('hubspot')
  )
  assert.strictEqual(calls[1][0], 'patch')
  assert.ok(calls[1][1].endsWith('/contacts/lead%40example.com?idProperty=email'))
  assert.strictEqual(hubspot.attempts[0].status, 'success')
  assert.strictEqual(hubspot.attempts[0].requestMethod, 'PATCH')

  calls.length = 0
  const mailchimp = createQueue({ forms: { a: { apiKey: 'k-us5', listId: 'L' } } })
  await withGot(
    (method, url, options) => {
      calls.push([method, url, options.json])
      return { statusCode: 200, body: '{}' }
    },
    () => mailchimp.run('mailchimp')
  )
  assert.deepStrictEqual(calls[0], [
    'put',
    `https://us5.api.mailchimp.com/3.0/lists/L/members/${md5('lead@example.com')}`,
    { email_address: 'lead@example.com', status_if_new: 'subscribed', merge_fields: {} }
  ])
}

function createPodiumServer(initial: { token: string; refresh: string }) {
  const state = { ...initial, refreshes: 0, contacts: 0 }
  const handler = (_method: string, url: string, options: any) => {
    if (url.endsWith('/oauth/token')) {
      const refresh = (options.form || options.json).refresh_token
      if (refresh !== state.refresh) throw httpError(400, { message: 'refresh token already used' })
      state.refreshes += 1
      state.token = `T${state.refreshes}`
      state.refresh = `R${state.refreshes}`
      return { statusCode: 200, body: { access_token: state.token, refresh_token: state.refresh } }
    }
    if (options.headers.Authorization !== `Bearer ${state.token}`) throw httpError(401)
    state.contacts += 1
    return { statusCode: 202, body: { data: { uid: 'c' } } }
  }
  return { state, handler }
}

async function testWorkspaceTokenStaysSharedAcrossForms() {
  const { state, handler } = createPodiumServer({ token: 'T0', refresh: 'R0' })
  const workspace = {
    apiToken: 'expired',
    refreshToken: 'R0',
    clientId: 'c',
    clientSecret: 's',
    locationUid: 'L'
  }
  const forms: Record<string, any> = {
    a: { useGlobalConnection: true },
    // Left behind by the previous version, which copied refreshed tokens onto forms.
    b: { useGlobalConnection: true, apiToken: 'stale', refreshToken: 'stale' }
  }
  const { run, attempts } = createQueue({ forms, workspace })

  await withGot(handler, async () => {
    // Two submissions hit the expired token at once: only one may spend the refresh token.
    await Promise.all([run('podium', 'a'), run('podium', 'b')])
    assert.strictEqual(state.refreshes, 1)

    state.token = 'expired-again'
    await run('podium', 'b')
    await run('podium', 'a')
  })

  assert.strictEqual(state.refreshes, 2)
  assert.strictEqual(state.contacts, 4)
  assert.ok(attempts.every(a => a.status === 'success'))
  assert.strictEqual(workspace.apiToken, 'T2')
  assert.strictEqual(workspace.refreshToken, 'R2')
  assert.deepStrictEqual(forms.a, { useGlobalConnection: true })
}

async function testStandaloneFormRefreshLeavesWorkspaceAlone() {
  const { handler } = createPodiumServer({ token: 'T0', refresh: 'R0' })
  const workspace = { apiToken: 'WS', refreshToken: 'WSR', locationUid: 'L' }
  const forms: Record<string, any> = {
    a: {
      useGlobalConnection: false,
      apiToken: 'expired',
      refreshToken: 'R0',
      clientId: 'c',
      clientSecret: 's',
      locationUid: 'L2'
    }
  }
  const { run } = createQueue({ forms, workspace })
  await withGot(handler, () => run('podium'))
  assert.strictEqual(forms.a.apiToken, 'T1')
  assert.strictEqual(workspace.apiToken, 'WS')
}

async function testRejectedTagAfterRefreshStillSavesLead() {
  const tag = 'b3f27f05-992a-4bc4-9d41-0b5cbe83072f'
  const { state, handler } = createPodiumServer({ token: 'T0', refresh: 'R0' })
  const { run, attempts } = createQueue({
    forms: {
      a: {
        apiToken: 'old',
        refreshToken: 'R0',
        clientId: 'c',
        clientSecret: 's',
        locationUid: 'L',
        customTag: tag
      }
    }
  })
  await withGot(
    (method, url, options) => {
      if (url.includes('/tags/')) throw httpError(404)
      if (options.json?.tags && options.headers.Authorization === `Bearer ${state.token}`) {
        throw httpError(500)
      }
      return handler(method, url, options)
    },
    () => run('podium')
  )
  assert.strictEqual(state.contacts, 1)
  assert.strictEqual(attempts[0].status, 'success')
  // The log shows what was really sent.
  assert.ok(!attempts[0].requestPayload.includes(tag))
}

async function testPodiumFailureKeepsDiagnostics() {
  const { run, attempts } = createQueue({ forms: { a: { apiToken: 'x', locationUid: 'L' } } })
  await withGot(
    () => {
      throw httpError(401, { message: 'ID token expired' })
    },
    async () => {
      await assert.rejects(run('podium'), /has expired/)
    }
  )
  assert.strictEqual(attempts[0].responseStatus, 401)
  assert.ok(attempts[0].requestPayload.includes('lead@example.com'))
  assert.ok(attempts[0].responseBody.includes('ID token expired'))
}

function testPodiumLeadName() {
  const text = (title: string, value: string) => ({ kind: FieldKindEnum.SHORT_TEXT, title, value })
  const cases: Array<[any[], string]> = [
    [[text('Company name', 'Acme')], ''],
    [[text('What is your username?', 'cool99'), text('Your name', 'Gary')], 'Gary'],
    [[text('Find The Perfect Ring', 'Oval'), text('Name*', 'Gary')], 'Gary'],
    [[text('Find The Perfect Ring For Your Style', 'Gary')], 'Gary'],
    [[text('First name', 'Gary'), text('Last name', 'Lee')], 'Gary Lee'],
    [[text('Last name', 'Lee'), text('First name', 'Gary')], 'Gary Lee'],
    [[text('What’s your name?', 'Gary')], 'Gary'],
    [[text('Hi there! What is your name?', 'Gary')], 'Gary'],
    [[text('Your company name', 'Acme'), text('Name of your partner', 'Sam')], ''],
    [
      [
        text('Name', 'Nick'),
        { kind: FieldKindEnum.FULL_NAME, title: 'You', value: { firstName: 'Gary', lastName: '' } }
      ],
      'Gary'
    ]
  ]
  for (const [answers, expected] of cases) {
    assert.strictEqual(
      extractPodiumData({ answers } as any).fullName,
      expected,
      answers.map(a => a.title).join(', ')
    )
  }
}

async function testGuardAcceptsBareTeamId() {
  const createGuard = (member: any) =>
    new PermissionGuard(
      { get: () => 0 } as any,
      {
        findById: async (id: string) => (id === 'team' ? { ownerId: 'u' } : null),
        findMemberById: async () => member,
        updateMember: () => undefined
      } as any,
      {} as any,
      {} as any
    )
  // The URL names another team: only the GraphQL argument may decide.
  const createContext = (teamId: string) => {
    const req = { user: { id: 'u' }, query: { teamId: 'team' } }
    const context = new ExecutionContextHost(
      [undefined, { teamId }, { req }, {}],
      class {},
      () => {}
    )
    context.setType('graphql')
    return context
  }

  assert.strictEqual(await createGuard({ role: 1 }).canActivate(createContext('team')), true)
  await assert.rejects(createGuard({ role: 1 }).canActivate(createContext('victim')), /permission/)
  await assert.rejects(createGuard(null).canActivate(createContext('team')), /permission/)
}

async function testSavingWorkspaceSettingsKeepsOmittedOnes() {
  const saved: any[] = []
  const resolver = new WorkspaceIntegrationResolver(
    new AppService(),
    {
      findWorkspaceIntegration: async () => null,
      updateWorkspaceIntegration: async (...args: any[]) => saved.push(args)
    } as any,
    {} as any
  )
  await resolver.updateWorkspaceIntegrationSettings({ isOwner: true } as any, {
    teamId: 't',
    appId: 'podium',
    config: { apiToken: 'new', clientId: '', 'x.$bad': 1 }
  })
  assert.deepStrictEqual(saved, [['t', 'podium', { apiToken: 'new', clientId: '' }]])

  // Stored config is a Mongoose map; it has to reach the client as plain JSON.
  const Model = mongoose.model('WorkspaceIntegrationTest', WorkspaceIntegrationSchema)
  const doc = new Model({ teamId: 't', appId: 'podium', config: { locationUid: 'x' } })
  const reader = new WorkspaceIntegrationResolver(
    new AppService(),
    { findAllWorkspaceIntegrations: async () => [doc] } as any,
    {} as any
  )
  const [item] = await reader.workspaceIntegrations('t')
  assert.strictEqual(JSON.parse(JSON.stringify(item)).config.locationUid, 'x')
}

async function testRequestHelperAgainstRealServer() {
  const server = http.createServer((req, res) => {
    res.statusCode = req.url === '/ok' ? 201 : 422
    req.resume()
    req.on('end', () => res.end('{"from":"server"}'))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${(server.address() as any).port}`

  try {
    const ok = await sendIntegrationRequest({ url: `${base}/ok`, json: { a: 1 } })
    assert.strictEqual(ok.responseStatus, 201)
    assert.strictEqual(ok.responseBody, '{"from":"server"}')

    await assert.rejects(
      sendIntegrationRequest({ url: `${base}/secret`, logUrl: 'https://hidden', json: { a: 1 } }),
      (err: any) => {
        assert.strictEqual(err.response.statusCode, 422)
        assert.strictEqual(err.diagnosticUrl, 'https://hidden')
        assert.deepStrictEqual(err.diagnosticPayload, { a: 1 })
        return true
      }
    )
  } finally {
    server.close()
  }
}

async function testHeadlessCaptchaAndSpam() {
  const endpointService = new EndpointService()
  endpointService.verifyRecaptcha = async token => token === 'VALID'
  const dispatched: any[] = []
  const form = {
    id: 'f',
    name: 'F',
    fields: [{ id: 'email', title: 'Email', kind: FieldKindEnum.EMAIL }],
    hiddenFields: [],
    settings: { active: true, captchaKind: CaptchaKindEnum.GOOGLE_RECAPTCHA }
  }
  const controller = new HeadlessFormController(
    { findById: async () => form } as any,
    { createWithinQuota: async () => 'sub' } as any,
    endpointService,
    {} as any,
    { addQueue: async () => undefined } as any,
    { addQueue: async (...args: any[]) => dispatched.push(args) } as any,
    {} as any
  )
  const submit = async (body: any) => {
    const res: any = { setHeader: () => undefined, json: (value: any) => value }
    res.status = () => res
    const req: any = { headers: { accept: 'application/json' }, body }
    return controller.submit('f', { ip: '1.1.1.1' } as any, req, res)
  }

  const accepted: any = await submit({ email: 'a@b.co', 'g-recaptcha-response': 'VALID' })
  assert.strictEqual(accepted.success, true)
  assert.strictEqual(dispatched[0][2], SubmissionCategoryEnum.INBOX)
  await assert.rejects(
    submit({ email: 'a@b.co', 'g-recaptcha-response': 'WRONG' }),
    /bot-detection/
  )

  await submit({ email: 'a@b.co', 'g-recaptcha-response': 'VALID', _gotcha: 'bot' })
  assert.strictEqual(dispatched[1][2], SubmissionCategoryEnum.SPAM)
}

async function run() {
  await testOneBadSubmissionDoesNotBreakIntegration()
  await testDisabledIntegrationIsNotReenabled()
  await testBrokenAndSpamAreRecordedNotSent()
  await testMissingSettingsAreNeverLoggedAsSuccess()
  await testLoggingFailureDoesNotResend()
  await testExistingContactsAreUpdated()
  await testWorkspaceTokenStaysSharedAcrossForms()
  await testStandaloneFormRefreshLeavesWorkspaceAlone()
  await testRejectedTagAfterRefreshStillSavesLead()
  await testPodiumFailureKeepsDiagnostics()
  testPodiumLeadName()
  await testGuardAcceptsBareTeamId()
  await testSavingWorkspaceSettingsKeepsOmittedOnes()
  await testRequestHelperAgainstRealServer()
  await testHeadlessCaptchaAndSpam()
  console.log('integration-reliability tests passed!')
}

if (require.main === module) {
  run().catch(error => {
    console.error(error)
    process.exitCode = 1
  })
}

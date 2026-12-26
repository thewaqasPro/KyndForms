import * as assert from 'assert'

import { resolveIntegrationConfig } from '../src/utils/integration-config'

import './polyfill-node26'

function mergeEffectiveConfig(
  formConfig: Record<string, any>,
  workspaceConfig: Record<string, any>
): Record<string, any> {
  return resolveIntegrationConfig(formConfig, workspaceConfig).config
}

function testWorkspaceConfigInheritance() {
  const workspaceConfig = {
    apiToken: 'ws_token_123',
    locationUid: '11111111-2222-4333-8444-555555555555',
    clientId: 'ws_client_id',
    clientSecret: 'ws_secret',
    refreshToken: 'ws_refresh_token'
  }

  const formConfig = {
    defaultLeadName: 'Diamond Quiz Lead',
    customTag: 'b3f27f05-992a-4bc4-9d41-0b5cbe83072f'
  }

  const effective = mergeEffectiveConfig(formConfig, workspaceConfig)

  assert.strictEqual(effective.apiToken, 'ws_token_123')
  assert.strictEqual(effective.locationUid, '11111111-2222-4333-8444-555555555555')
  assert.strictEqual(effective.clientId, 'ws_client_id')
  assert.strictEqual(effective.clientSecret, 'ws_secret')
  assert.strictEqual(effective.refreshToken, 'ws_refresh_token')
  assert.strictEqual(effective.defaultLeadName, 'Diamond Quiz Lead')
  assert.strictEqual(effective.customTag, 'b3f27f05-992a-4bc4-9d41-0b5cbe83072f')
}

function testFormLocationOverrideTakesPrecedence() {
  const workspaceConfig = {
    apiToken: 'ws_token_123',
    locationUid: '11111111-2222-4333-8444-555555555555'
  }

  const formConfig = {
    locationUid: 'custom-branch-location-uuid',
    defaultLeadName: 'Branch Lead'
  }

  const effective = mergeEffectiveConfig(formConfig, workspaceConfig)

  assert.strictEqual(effective.locationUid, 'custom-branch-location-uuid')
  assert.strictEqual(effective.defaultLeadName, 'Branch Lead')
  assert.strictEqual(effective.apiToken, 'ws_token_123')
}

function testBlankStringDoesNotOverrideWorkspaceValue() {
  const workspaceConfig = {
    apiToken: 'ws_token_123',
    locationUid: '11111111-2222-4333-8444-555555555555'
  }

  const formConfig = {
    locationUid: '   ',
    apiToken: '',
    defaultLeadName: 'Quiz Lead'
  }

  const effective = mergeEffectiveConfig(formConfig, workspaceConfig)

  assert.strictEqual(effective.locationUid, '11111111-2222-4333-8444-555555555555')
  assert.strictEqual(effective.apiToken, 'ws_token_123')
  assert.strictEqual(effective.defaultLeadName, 'Quiz Lead')
}

function testDisabledGlobalConnectionIgnoresWorkspace() {
  const workspaceConfig = {
    apiToken: 'ws_token_123',
    locationUid: '11111111-2222-4333-8444-555555555555'
  }

  const formConfig = {
    useGlobalConnection: false,
    apiToken: 'standalone_token_456',
    locationUid: 'standalone_location_789'
  }

  const effective = mergeEffectiveConfig(formConfig, workspaceConfig)

  assert.strictEqual(effective.apiToken, 'standalone_token_456')
  assert.strictEqual(effective.locationUid, 'standalone_location_789')
}

function testStaleFormTokenDoesNotShadowWorkspace() {
  const { config, credentialSource } = resolveIntegrationConfig(
    { useGlobalConnection: true, apiToken: 'stale', refreshToken: 'stale', customTag: 'tag' },
    { apiToken: 'ws_token', refreshToken: 'ws_refresh', locationUid: 'loc' }
  )

  assert.strictEqual(credentialSource, 'workspace')
  assert.deepStrictEqual(config, {
    useGlobalConnection: true,
    apiToken: 'ws_token',
    refreshToken: 'ws_refresh',
    locationUid: 'loc',
    customTag: 'tag'
  })
}

function testLegacyFormWithOwnTokenStaysStandalone() {
  const { config, credentialSource } = resolveIntegrationConfig(
    { apiToken: 'own', locationUid: 'own_loc' },
    { apiToken: 'ws_token', refreshToken: 'ws_refresh', locationUid: 'loc' }
  )

  assert.strictEqual(credentialSource, 'form')
  assert.deepStrictEqual(config, { apiToken: 'own', locationUid: 'own_loc' })
}

async function run() {
  testWorkspaceConfigInheritance()
  testFormLocationOverrideTakesPrecedence()
  testBlankStringDoesNotOverrideWorkspaceValue()
  testDisabledGlobalConnectionIgnoresWorkspace()
  testStaleFormTokenDoesNotShadowWorkspace()
  testLegacyFormWithOwnTokenStaysStandalone()
  console.log('workspace-integration tests passed!')
}

if (require.main === module) {
  run().catch(err => {
    console.error(err)
    process.exitCode = 1
  })
}

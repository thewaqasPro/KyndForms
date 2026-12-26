import { helper } from '@kyndform/utils'

/** Account-level secrets. They always come, as a set, from a single source. */
const CREDENTIAL_KEYS = ['apiToken', 'refreshToken', 'clientId', 'clientSecret']

export type CredentialSource = 'workspace' | 'form'

export interface EffectiveIntegrationConfig {
  config: Record<string, any>
  credentialSource: CredentialSource
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null && (typeof value !== 'string' || value.trim() !== '')
}

/**
 * Combines the shared workspace connection with a form's own settings.
 *
 * Form settings (lead name, tags, location override...) win over workspace defaults, but
 * credentials are never mixed: a stale token stored on the form must not shadow the shared one.
 * Forms that predate the workspace toggle and hold their own token keep using it.
 */
export function resolveIntegrationConfig(
  formConfig: Record<string, any>,
  workspaceConfig: Record<string, any>
): EffectiveIntegrationConfig {
  const useWorkspace =
    hasValue(workspaceConfig.apiToken) &&
    (formConfig.useGlobalConnection === true ||
      (helper.isNil(formConfig.useGlobalConnection) && !hasValue(formConfig.apiToken)))

  if (!useWorkspace) {
    return { config: { ...formConfig }, credentialSource: 'form' }
  }

  const config: Record<string, any> = { ...workspaceConfig }

  for (const [key, value] of Object.entries(formConfig)) {
    if (!CREDENTIAL_KEYS.includes(key) && hasValue(value)) {
      config[key] = value
    }
  }

  return { config, credentialSource: 'workspace' }
}

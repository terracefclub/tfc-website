import type { SanitizedConfig } from 'payload'

export const localJSONField = '/components/LocalJSONField#LocalJSONField'

export function useLocalJSONFields(config: SanitizedConfig): SanitizedConfig {
  // Payload adds preferences during sanitization. Its hidden collection still has
  // a direct admin view, whereas the internal KV store denies CRUD to every role.
  for (const collection of config.collections) {
    if (collection.slug === 'payload-kv') continue
    for (const field of collection.fields) {
      if (field.type !== 'json') continue
      const admin = field.admin ??= {}
      const components = admin.components ??= {}
      components.Field ??= localJSONField
    }
  }
  return config
}

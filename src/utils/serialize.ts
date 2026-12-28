import { dump as yamlDump } from 'js-yaml'

export { serializeJson } from './misc.ts'

/**
 * Canonical YAML for files the CLI rewrites (GitHub Actions workflows).
 */
export function serializeYaml(value: unknown): string {
  const serialized = yamlDump(value, {
    lineWidth: -1,
    noRefs: true,
    sortKeys: false,
  })
  return serialized.endsWith('\n') ? serialized : `${serialized}\n`
}

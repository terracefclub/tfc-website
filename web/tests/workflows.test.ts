import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

const directory = join(import.meta.dir, '../../.github/workflows')
const files = readdirSync(directory).filter((name) => name.endsWith('.yml'))
const text = (name: string) => readFileSync(join(directory, name), 'utf8')
const parse = (name: string) => Bun.YAML.parse(text(name)) as Record<string, any>

test('only the reviewed default-branch workflow can use the sandbox machine key', () => {
  expect(files.filter((name) => text(name).includes('SANDBOX_SSH_KEY'))).toEqual(['sandbox-host.yml'])
  const host = parse('sandbox-host.yml')
  // workflow_run always takes this file, its token and its environment rules from the default branch.
  expect(Object.keys(host.on)).toEqual(['workflow_run'])
  expect(host.on.workflow_run.workflows).toEqual([parse('ci.yml').name, parse('sandbox-close.yml').name])
  expect(host.jobs.host.environment).toContain('website-sandboxes')
  expect(host.jobs.host.if).toContain("vars.TERRACE_SANDBOX_TARGET != ''")
  expect(host.jobs.decide.if).toContain('head_repository.full_name == github.repository')
  // Nothing outside a decided job waits in, or cancels, a pull request's queue.
  expect(host.concurrency).toBeUndefined()
  expect(host.jobs.host.concurrency.group).toBe('sandbox-host-${{ needs.decide.outputs.number }}')
  // Its checkouts are Womb's reviewed tools; the pull request's build arrives as artifacts only.
  const checkouts = Object.values(host.jobs).flatMap((job: any) => job.steps).filter((step: any) => step.uses?.startsWith('actions/checkout'))
  expect(checkouts.map((step: any) => step.with.repository)).toEqual(['terracefclub/womb'])
  expect(checkouts[0].with.ref).toMatch(/^[0-9a-f]{40}$/)
})

test('trusted workflows never put event text into a script', () => {
  for (const name of ['sandbox-host.yml', 'sandbox-close.yml'])
    for (const job of Object.values(parse(name).jobs) as any[])
      for (const step of job.steps) expect(step.run ?? '').not.toContain('${{')
})

test('a close is seen despite a merge conflict and runs no pull request code', () => {
  const close = parse('sandbox-close.yml')
  expect(close.on).toEqual({ pull_request_target: { types: ['closed'] } })
  expect(close.permissions).toEqual({})
  expect(close.jobs.close.steps.some((step: any) => step.uses)).toBe(false)
})

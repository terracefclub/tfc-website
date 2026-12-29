import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const directory = join(import.meta.dir, '../../.github/workflows')
const files = readdirSync(directory).filter((name) => name.endsWith('.yml'))
const text = (name: string) => readFileSync(join(directory, name), 'utf8')
const parse = (name: string) => Bun.YAML.parse(text(name)) as Record<string, any>

test('only the reviewed default-branch workflow can use the sandbox machine key', () => {
  expect(files.filter((name) => text(name).includes('SANDBOX_SSH_KEY'))).toEqual(['sandbox-host.yml'])
  const host = parse('sandbox-host.yml')
  // Both events always take this file, its token and its environment rules from the default branch.
  expect(Object.keys(host.on)).toEqual(['workflow_run', 'schedule'])
  expect(host.on.workflow_run.workflows).toEqual([parse('ci.yml').name, parse('sandbox-close.yml').name])
  expect(host.jobs.host.environment).toBe("${{ vars.TERRACE_SANDBOX_TARGET != '' && 'website-sandboxes' || '' }}")
  expect(host.jobs.host.if).toBe("vars.TERRACE_SANDBOX_TARGET != '' && (needs.decide.outputs.create != '' || needs.decide.outputs.closed != '')")
  expect(host.jobs.decide.if).toBe("github.event_name == 'schedule' && vars.TERRACE_SANDBOX_TARGET != '' || github.event_name == 'workflow_run' && github.event.workflow_run.event == 'pull_request' && github.event.workflow_run.head_repository.full_name == github.repository")
  // Teardowns of one pull request never queue behind, or cancel, another's creation.
  expect(host.jobs.host.concurrency).toEqual({ group: "sandbox-host-${{ needs.decide.outputs.create || 'teardown' }}" })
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

test('a close needs no secret, checkout or event that GitHub refuses in public repositories', () => {
  const close = parse('sandbox-close.yml')
  expect(close.on).toEqual({ pull_request: { types: ['closed'] } })
  expect(close.permissions).toEqual({})
  expect(close.jobs.close.steps.some((step: any) => step.uses)).toBe(false)
  for (const name of files) expect(Object.keys(parse(name).on)).not.toContain('pull_request_target')
})

// Runs the workflow's own script with stand-ins for GitHub and the sandbox tool.
function runScript(job: string, name: string, environment: Record<string, string>, pulls: object[], artifacts: string[] = []) {
  const work = mkdtempSync(join(tmpdir(), 'sandbox-host-'))
  try {
    const script = parse('sandbox-host.yml').jobs[job].steps.find((step: any) => step.id === name || step.name === name).run
    mkdirSync(join(work, 'womb/tools'), { recursive: true })
    writeFileSync(join(work, 'pulls.json'), JSON.stringify(pulls))
    writeFileSync(join(work, 'artifacts.json'), JSON.stringify({ artifacts: artifacts.map((name) => ({ name })) }))
    writeFileSync(join(work, 'gh'), `#!/usr/bin/env bash
case "$2" in
  repos/o/r/actions/runs/1/artifacts*) jq -r "$4" artifacts.json ;;
  *\\?*) jq -r "$4" pulls.json ;;
  *) jq -r --argjson n "\${2##*/}" '.[] | select(.number == $n)' pulls.json | jq -r "$4" ;;
esac
`, { mode: 0o755 })
    writeFileSync(join(work, 'womb/tools/website-sandbox'), '#!/usr/bin/env bash\necho "$1 $2" >> calls\n[ "$1 $2" != "destroy ${FAIL:-}" ]\n', { mode: 0o755 })
    const result = Bun.spawnSync(['bash', '-e', '-c', script], { cwd: work, env: { PATH: `${work}:${process.env.PATH}`, GITHUB_REPOSITORY: 'o/r', GITHUB_OUTPUT: join(work, 'output'), RUNNER_TEMP: work, SSH_KEY: 'stand-in', KNOWN_HOSTS: 'stand-in', ...environment } })
    const read = (file: string) => existsSync(join(work, file)) ? readFileSync(join(work, file), 'utf8').trim() : ''
    return { status: result.exitCode, output: read('output'), calls: read('calls').split('\n').filter(Boolean) }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
const pull = (number: number, state: string, more: object = {}) => ({ number, state, closed_at: state === 'closed' ? new Date(Date.now() - 3600_000).toISOString().replace(/\.\d+/, '') : null, head: { sha: `sha${number}`, repo: { full_name: 'o/r' } }, ...more })

test('teardown finds every recently closed pull request, whatever its event, and nothing else', () => {
  const pulls = [pull(7, 'closed'), pull(8, 'closed'), pull(9, 'closed', { closed_at: '2020-01-01T00:00:00Z' }), pull(10, 'closed', { head: { sha: 'x', repo: { full_name: 'fork/r' } } }), pull(11, 'closed', { head: { sha: 'x', repo: null } })]
  for (const WORKFLOW of ['.github/workflows/sandbox-close.yml', ''])
    expect(runScript('decide', 'decide', { WORKFLOW }, pulls)).toMatchObject({ status: 0, output: 'closed=7 8' })
  // Reopened meanwhile: kept. One failure does not stop the others and is reported.
  expect(runScript('host', 'Create or destroy sandboxes', { CREATE: '', CLOSED: '7 8 12', FAIL: '7' }, [pull(7, 'closed'), pull(8, 'open'), pull(12, 'closed')]))
    .toMatchObject({ status: 1, calls: ['destroy 7', 'destroy 12'] })
})

test('only the current head of an open pull request of this repository is created', () => {
  const decide = (state: object, more = {}, artifacts = ['web-release', 'pull-request-7']) => runScript('decide', 'decide', { WORKFLOW: '.github/workflows/ci.yml', CONCLUSION: 'success', RUN_HEAD: 'sha7', RUN_ID: '1', ...more }, [state], artifacts).output
  expect(decide(pull(7, 'open'))).toBe('create=7')
  expect(decide(pull(7, 'closed'))).toBe('')
  expect(decide(pull(7, 'open'), { RUN_HEAD: 'old' })).toBe('')
  expect(decide(pull(7, 'open'), { CONCLUSION: 'failure' })).toBe('')
  expect(decide(pull(7, 'open'), {}, ['web-release'])).toBe('')
  expect(decide(pull(7, 'open'), {}, ['pull-request-7', 'pull-request-8'])).toBe('')
  expect(decide(pull(8, 'open'))).toBe('')
  expect(decide(pull(7, 'open', { head: { sha: 'sha7', repo: { full_name: 'fork/r' } } }))).toBe('')
  const host = (state: object) => runScript('host', 'Create or destroy sandboxes', { CREATE: '7', CLOSED: '', HEAD_SHA: 'sha7' }, [state]).calls
  expect(host(pull(7, 'open'))).toEqual(['create 7', 'check 7'])
  expect(host(pull(7, 'closed'))).toEqual([])
})

test('two open pull requests of one branch each get their own sandbox, updated and destroyed alone', () => {
  // One branch, so one head: only the number each CI run records tells them apart.
  const both = (seven: string, eight: string) => [pull(7, seven, { head: { sha: 'same', repo: { full_name: 'o/r' } } }), pull(8, eight, { head: { sha: 'same', repo: { full_name: 'o/r' } } })]
  const create = (number: number) => {
    const decided = runScript('decide', 'decide', { WORKFLOW: '.github/workflows/ci.yml', CONCLUSION: 'success', RUN_HEAD: 'same', RUN_ID: '1' }, both('open', 'open'), [`pull-request-${number}`])
    expect(decided.output).toBe(`create=${number}`)
    return runScript('host', 'Create or destroy sandboxes', { CREATE: String(number), CLOSED: '', HEAD_SHA: 'same' }, both('open', 'open')).calls
  }
  // The first run of each creates it; a later run, after a push, replaces only its own.
  for (const number of [7, 8, 8]) expect(create(number)).toEqual([`create ${number}`, `check ${number}`])
  expect(runScript('host', 'Create or destroy sandboxes', { CREATE: '', CLOSED: '7 8' }, both('open', 'closed')).calls).toEqual(['destroy 8'])
  // The number each run records is its own, and the event's list of pull requests is not read.
  expect(text('sandbox-host.yml')).not.toContain('pull_requests[')
  const upload = parse('ci.yml').jobs['identity-policy'].steps.find((step: any) => step.with?.name?.startsWith('pull-request-'))
  expect(upload).toMatchObject({ if: "github.event_name == 'pull_request'", with: { name: 'pull-request-${{ github.event.pull_request.number }}', overwrite: true, 'if-no-files-found': 'error', path: '${{ runner.temp }}/pull-request' } })
  const record = parse('ci.yml').jobs['identity-policy'].steps.find((step: any) => step.run?.includes('$RUNNER_TEMP/pull-request'))
  expect(record).toMatchObject({ if: "github.event_name == 'pull_request'", env: { NUMBER: '${{ github.event.pull_request.number }}' } })
  // Listing a run's artifacts needs this; without it nothing is ever created.
  expect(parse('sandbox-host.yml').jobs.decide.permissions).toEqual({ actions: 'read', 'pull-requests': 'read' })
})

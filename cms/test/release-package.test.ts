import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { cmsOperatorEntries, stageRelease } from '../../tools/release/package'
import pins from '../../tools/release/runtime.json'

test('CMS release drops traced esbuild packages and keeps native runtime dependencies', () => {
  const root = mkdtempSync(join(tmpdir(), 'terrace-cms-release-test-'))
  try {
    const input = join(root, 'standalone')
    const destination = join(root, 'release')
    const staticAssets = join(root, 'static')
    const excluded = [
      'node_modules/@esbuild/linux-x64/bin/esbuild',
      'node_modules/esbuild/lib/main.js',
      'node_modules/tsx/node_modules/@esbuild/linux-x64/bin/esbuild',
      'node_modules/tsx/node_modules/esbuild/lib/main.js',
    ]
    const retained = 'node_modules/@img/sharp-linux-x64/lib/sharp-linux-x64.node'
    for (const name of ['server.js', ...cmsOperatorEntries.map(entry => `${entry}.mjs`), retained, ...excluded]) {
      const path = join(input, name)
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(path, 'synthetic build output')
    }
    const alias = 'node_modules/compiler-alias'
    symlinkSync('@esbuild/linux-x64', join(input, alias))
    mkdirSync(staticAssets)

    const manifest = stageRelease({
      component: 'cms', input, destination, staticAssets, revision: 'a'.repeat(40), epoch: 123,
      runtime: { ...pins, nodeAbi: '137' },
    })

    expect(manifest.files[retained]).toMatch(/^[a-f0-9]{64}$/)
    expect(existsSync(join(destination, retained))).toBe(true)
    for (const name of excluded) {
      expect(existsSync(join(input, name))).toBe(true)
      expect(existsSync(join(destination, name))).toBe(false)
      expect(manifest.files[name]).toBeUndefined()
    }
    expect(existsSync(join(destination, alias))).toBe(false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { describe, expect, it } from 'vitest'

const root = join(import.meta.dirname, '..')
// Platform modules seeded by DSH's web shell (`PLATFORM_MODULES`).
const PLATFORM_MODULES = new Set([
  'react', 'react/jsx-runtime', 'react-dom', 'react-dom/client', '@deepseek-ai/cordis', 'zod',
  '@deepseek-ai/dsh-client-ui-primitives/client',
])

describe('client bundle contract', () => {
  it('registers under the package name and only requires platform modules at load', () => {
    execFileSync('pnpm', ['run', 'build'], { cwd: root, stdio: 'pipe' })
    const code = readFileSync(join(root, 'lib/client.js'), 'utf8')
    const loaded: { id: string; factory: (require: (id: string) => unknown) => unknown }[] = []
    const prevWindow = (globalThis as Record<string, unknown>).window
    ;(globalThis as Record<string, unknown>).window = {
      __ModuleLoader__: { load: (reg: never) => loaded.push(reg) },
    }
    try {
      new Function(code)()
    } finally {
      if (prevWindow === undefined) delete (globalThis as Record<string, unknown>).window
      else (globalThis as Record<string, unknown>).window = prevWindow
    }
    expect(loaded.map(entry => entry.id)).toEqual(['dsh-mcp-cards'])

    const localRequire = createRequire(join(root, 'package.json'))
    const mod = loaded[0]!.factory((id: string) => {
      if (!PLATFORM_MODULES.has(id)) throw new Error(`Client bundle requires non-platform module: ${id}`)
      if (id === '@deepseek-ai/dsh-client-ui-primitives/client') return {}
      return localRequire(id)
    }) as { apply: unknown; inject: string[] }
    expect(mod.inject).toContain('connection')
    expect(typeof mod.apply).toBe('function')
  })
})

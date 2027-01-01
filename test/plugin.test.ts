import type { Plugin, ResolvedConfig } from 'vite'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { VitePluginUniLayouts } from '../src/index'

const tempDirs: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  while (tempDirs.length)
    await rm(tempDirs.pop()!, { recursive: true, force: true })
})

async function createTempProject(): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'uni-layouts-plugin-'))
  tempDirs.push(dir)
  await mkdir(join(dir, 'src/layouts'), { recursive: true })
  await writeFile(join(dir, 'src/layouts/default.vue'), '<template><slot /></template>')
  await writeFile(join(dir, 'src/pages.json'), JSON.stringify({
    pages: [
      { path: 'pages/index/index' },
    ],
  }))
  return dir
}

function callHook<T extends (...args: any[]) => any>(
  hook: T | { handler: T } | undefined,
  ...args: Parameters<T>
): ReturnType<T> {
  const fn = typeof hook === 'function'
    ? hook
    : hook?.handler
  return fn!(...args)
}

it('resolves main.ts against options.cwd instead of process.cwd()', async () => {
  const cwd = await createTempProject()
  const plugin: Plugin = VitePluginUniLayouts({ cwd, dts: false })

  const result = await callHook(
    plugin.transform,
    'const app = createApp(App)\nreturn { app }',
    join(cwd, 'src/main.ts'),
  )

  expect(result).toBeDefined()
  expect((result as { code: string }).code).toContain('app.component("layout-default-uni", Layout_Default_Uni)')
})

it('does not trigger initial layout reloads in build.watch and closes watcher on closeWatcher', async () => {
  const cwd = await createTempProject()
  const plugin: Plugin = VitePluginUniLayouts({ cwd, dts: false })
  const writeSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const config = {
    root: cwd,
    build: { watch: {} },
  } as ResolvedConfig

  callHook(plugin.configResolved, config)
  // Wait briefly so any non-ignored initial add events from chokidar would fire
  await new Promise(resolve => setTimeout(resolve, 150))
  expect(writeSpy).not.toHaveBeenCalled()

  await callHook(plugin.closeWatcher)
})

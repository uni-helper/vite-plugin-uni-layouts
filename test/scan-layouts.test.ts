import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, it, vi } from 'vitest'
import { Context } from '../src/context'
import { scanLayouts } from '../src/scan'
import { resolveOptions } from '../src/utils'

it('scanLayouts', () => {
  const cwd = resolve(__dirname, 'fixtures')
  const layouts = scanLayouts('src/layouts', cwd)
  expect(
    layouts.map((v) => {
      return {
        ...v,
        path: v.path.slice(cwd.length + 1),
      }
    }),
  ).toMatchSnapshot()
})

it('keeps one layout and valid imports when two files derive the same name', async () => {
  const cwd = mkdtempSync(join(tmpdir(), 'uni-layouts-scan-'))
  try {
    mkdirSync(join(cwd, 'src/layouts/posts'), { recursive: true })
    writeFileSync(join(cwd, 'src/layouts/posts.vue'), '<template><view /></template>')
    writeFileSync(join(cwd, 'src/layouts/posts/index.vue'), '<template><view /></template>')

    const layouts = scanLayouts('src/layouts', cwd)
    const posts = layouts.filter(layout => layout.name === 'posts')
    expect(posts).toHaveLength(1)
    expect(posts[0]?.path).toContain('posts.vue')

    const ctx = new Context(resolveOptions({ cwd, layoutDir: 'src/layouts', dts: false }))
    const virtualModule = await ctx.virtualModule()
    expect(virtualModule.match(/import Layout_Posts_Uni/g)).toHaveLength(1)
    const main = await ctx.importLayoutComponents(
      'const app = createApp(App)\nreturn { app }',
      join(cwd, 'src/main.ts'),
    )
    expect(main?.code.match(/import Layout_Posts_Uni/g)).toHaveLength(1)
  }
  finally {
    rmSync(cwd, { recursive: true, force: true })
  }
})

it('skips a layout whose name cannot be used in generated code', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'uni-layouts-scan-'))
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    mkdirSync(join(cwd, 'layouts'))
    for (const file of [
      'good.vue',
      '1room.vue',
      '中文.vue',
      'foo\'bar.vue',
    ])
      writeFileSync(join(cwd, 'layouts', file), '<template><view /></template>')

    const layouts = scanLayouts('layouts', cwd)

    // a digit and non-ASCII letters still make a valid identifier and tag
    expect(layouts.map(layout => layout.name)).toEqual(['1room', 'good', '中文'])
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('foo\'bar.vue'))
  }
  finally {
    warn.mockRestore()
    rmSync(cwd, { recursive: true, force: true })
  }
})

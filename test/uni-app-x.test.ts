import type { ViteDevServer } from 'vite'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { compileTemplate } from '@vue/compiler-sfc'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Context } from '../src/context'
import { scanLayouts } from '../src/scan'
import { parsePagesJson, resolveOptions } from '../src/utils'

let cwd: string | undefined

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  if (cwd)
    await rm(cwd, { recursive: true, force: true })
  cwd = undefined
})

async function createProject(): Promise<string> {
  cwd = await mkdtemp(join(tmpdir(), 'uni-layouts-x-'))
  await mkdir(join(cwd, 'layouts'), { recursive: true })
  await mkdir(join(cwd, 'pages/index'), { recursive: true })
  await writeFile(join(cwd, 'layouts/default.uvue'), '<template><slot /></template>')
  await writeFile(join(cwd, 'layouts/posts.uvue'), '<template><slot /></template>')
  await writeFile(join(cwd, 'pages.json'), JSON.stringify({
    pages: [
      { path: 'pages/index/index' },
      { path: 'pages/index/dynamic', layout: false },
    ],
  }))
  return cwd
}

function enableVapor(): void {
  vi.stubEnv('UNI_APP_X', 'true')
  vi.stubEnv('UNI_APP_X_DOM2', 'true')
}

function createContext(root: string): Context {
  return new Context(resolveOptions({ cwd: root, dts: false }))
}

describe('uni-app-x options', () => {
  it('uses the project-root layout directory and declaration path', async () => {
    const root = await createProject()
    vi.stubEnv('UNI_APP_X', 'true')

    const options = resolveOptions({ cwd: root })

    expect(options.layoutDir).toBe('layouts')
    expect(options.dts).toBe(resolve(root, 'uni-layouts.d.ts'))
  })

  it('keeps an explicit layout directory', async () => {
    const root = await createProject()
    vi.stubEnv('UNI_APP_X', 'true')

    const options = resolveOptions({ cwd: root, layoutDir: 'src/layouts' })

    expect(options.layoutDir).toBe('src/layouts')
  })
})

describe('uni-app-x layout scanning', () => {
  it('scans uvue layouts and prefers uvue for the same layout name', async () => {
    const root = await createProject()
    vi.stubEnv('UNI_APP_X', 'true')
    await writeFile(join(root, 'layouts/posts.vue'), '<template><slot /></template>')
    await writeFile(join(root, 'layouts/shared.vue'), '<template><slot /></template>')
    await writeFile(join(root, 'layouts/shared.uvue'), '<template><slot /></template>')

    const layouts = scanLayouts('layouts', root)

    const byName = new Map(layouts.map(layout => [layout.name, layout.path]))
    expect(byName.get('default')).toContain('default.uvue')
    expect(byName.get('posts')).toContain('posts.uvue')
    expect(byName.get('shared')).toContain('shared.uvue')
    expect(layouts.filter(layout => layout.name === 'shared')).toHaveLength(1)
  })
})

describe('uni-app-x vapor pages', () => {
  it('wraps a TypeScript uvue page and adds the layout import', async () => {
    const root = await createProject()
    enableVapor()
    vi.stubEnv('UNI_INPUT_DIR', root)
    const ctx = createContext(root)
    const code = [
      '<template>',
      '  <view>hello</view>',
      '</template>',
      '',
      '<script setup>',
      'const layout = useUhUniLayoutRef()',
      'const title: string = \'hello\'',
      '</script>',
      '',
    ].join('\n')

    const result = await ctx.transform(code, join(root, 'pages/index/index.uvue'))

    expect(result?.code).toContain('<LayoutDefaultUni ref="layout">')
    expect(result?.code).toContain('</LayoutDefaultUni>')
    expect(result?.code).toContain('import LayoutDefaultUni from "@/layouts/default.uvue"')
    expect(result?.code).toContain('const title: string')
  })

  it('adds a script setup block when the page has no script', async () => {
    const root = await createProject()
    enableVapor()
    vi.stubEnv('UNI_INPUT_DIR', root)
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><view>hello</view></template>',
      join(root, 'pages/index/index.uvue'),
    )

    expect(result?.code).toContain('<script setup lang="ts">\nimport LayoutDefaultUni from "@/layouts/default.uvue"\n</script>\n')
    expect(result?.code).toContain('<LayoutDefaultUni>')
  })

  it('adds imports to an existing empty script setup block', async () => {
    const root = await createProject()
    enableVapor()
    vi.stubEnv('UNI_INPUT_DIR', root)
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><view>hello</view></template>\n<script setup lang="ts"></script>\n',
      join(root, 'pages/index/index.uvue'),
    )

    expect(result?.code).toContain('<script setup lang="ts">\nimport LayoutDefaultUni from "@/layouts/default.uvue"\n</script>')
    expect(result?.code.match(/<script\b/g)).toHaveLength(1)
  })

  it('uses a relative import when the layout is outside UNI_INPUT_DIR', async () => {
    const root = await createProject()
    enableVapor()
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><view>hello</view></template>',
      join(root, 'pages/index/index.uvue'),
    )

    expect(result?.code).toContain('import LayoutDefaultUni from "../../layouts/default.uvue"')
  })

  it('rewrites a static dynamic layout to a direct component tag', async () => {
    const root = await createProject()
    enableVapor()
    vi.stubEnv('UNI_INPUT_DIR', root)
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><uh-uni-layout name="posts"><view>hello</view></uh-uni-layout></template>',
      join(root, 'pages/index/dynamic.uvue'),
    )

    expect(result?.code).toContain('<LayoutPostsUni>')
    expect(result?.code).toContain('import LayoutPostsUni from "@/layouts/posts.uvue"')
    expect(result?.code).not.toContain('LayoutDefaultUni')
  })

  it('builds a conditional layout chain for a bound dynamic layout', async () => {
    const root = await createProject()
    enableVapor()
    vi.stubEnv('UNI_INPUT_DIR', root)
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><uh-uni-layout :name="layoutName"><view>hello</view></uh-uni-layout></template>',
      join(root, 'pages/index/dynamic.uvue'),
    )

    expect(result?.code).toContain('import LayoutDefaultUni from "@/layouts/default.uvue"')
    expect(result?.code).toContain('import LayoutPostsUni from "@/layouts/posts.uvue"')
    expect(result?.code).toContain('<LayoutDefaultUni v-if="(layoutName) === \'default\'"')
    expect(result?.code).toContain('<LayoutPostsUni v-else-if="(layoutName) === \'posts\'"')
    expect(result?.code).toContain('<template v-else>')
  })

  it('moves structural directives around a vapor layout chain', async () => {
    const root = await createProject()
    enableVapor()
    vi.stubEnv('UNI_INPUT_DIR', root)
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><uh-uni-layout v-if="show" :name="layoutName"><view>hello</view></uh-uni-layout></template>',
      join(root, 'pages/index/dynamic.uvue'),
    )

    expect(result?.code).toContain('<template v-if="show">\n<LayoutDefaultUni v-if="(layoutName) === \'default\'"')
    expect(result?.code).not.toContain('v-if="show" v-if=')
  })

  it('unwraps default slot templates and escapes double quotes in vapor layout chains', async () => {
    const root = await createProject()
    enableVapor()
    vi.stubEnv('UNI_INPUT_DIR', root)
    const ctx = createContext(root)

    const result = await ctx.transform(
      `<template><uh-uni-layout :name='isPosts ? "posts" : "default"'><template #default><view>body</view></template></uh-uni-layout></template>`,
      join(root, 'pages/index/dynamic.uvue'),
    )

    const templateMatch = result!.code.match(/<template>([\s\S]*)<\/template>/)
    expect(templateMatch![1]).toContain('&quot;posts&quot;')
    expect(templateMatch![1]).toContain('<template v-else><view>body</view></template>')
    const compiled = compileTemplate({
      id: 'vapor-chain',
      filename: 'dynamic.uvue',
      source: templateMatch![1],
    })
    expect(compiled.errors).toEqual([])
  })

  it('skips uvue pages in VDOM mode with a warning', async () => {
    const root = await createProject()
    vi.stubEnv('UNI_APP_X', 'true')
    vi.stubEnv('UNI_APP_X_DOM2', undefined)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><view>hello</view></template>',
      join(root, 'pages/index/index.uvue'),
    )

    expect(result).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('VDOM'))
  })

  it('skips UTS pages with a warning', async () => {
    const root = await createProject()
    enableVapor()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><view>hello</view></template>\n<script setup lang="uts">\nconst title = 1\n</script>',
      join(root, 'pages/index/index.uvue'),
    )

    expect(result).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('UTS'))
  })

  it('skips a plain script block in vapor mode with a warning', async () => {
    const root = await createProject()
    enableVapor()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><view>hello</view></template>\n<script lang="ts">\nexport default {}\n</script>',
      join(root, 'pages/index/index.uvue'),
    )

    expect(result).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('script setup'))
  })

  it('skips a page with both script setup and a plain script block', async () => {
    const root = await createProject()
    enableVapor()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const ctx = createContext(root)

    const result = await ctx.transform(
      '<template><view>hello</view></template>\n<script setup lang="ts">\nconst title: string = \'hello\'\n</script>\n<script lang="ts">\nexport default {}\n</script>',
      join(root, 'pages/index/index.uvue'),
    )

    expect(result).toBeUndefined()
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('plain <script>'))
  })

  it('reloads a uvue page module', async () => {
    const root = await createProject()
    enableVapor()
    const ctx = createContext(root)
    const reloaded: string[] = []
    const server = {
      moduleGraph: {
        getModuleByUrl: async (url: string) => (url.endsWith('.uvue')
          ? { url }
          : undefined),
        invalidateModule: (module: { url: string }) => reloaded.push(module.url),
      },
      reloadModule: async () => {},
    } as unknown as ViteDevServer

    await ctx.reloadPage({ path: 'pages/index/index' }, server)

    expect(reloaded).toEqual(['/pages/index/index.uvue'])
  })
})

describe('uni-app-x pages.json defines', () => {
  it('enables UNI-APP-X and VUE3-VAPOR in vapor mode', () => {
    enableVapor()
    const source = `{
      "pages": [
        // #ifdef UNI-APP-X && VUE3-VAPOR
        { "path": "pages/vapor" },
        // #endif
        // #ifdef UNI_APP_X && VUE3_VAPOR
        { "path": "pages/vapor-underscore" },
        // #endif
        // #ifndef VUE3-VAPOR
        { "path": "pages/vdom" }
        // #endif
      ]
    }`

    expect(parsePagesJson(source, 'app')).toEqual({
      pages: [
        { path: 'pages/vapor' },
        { path: 'pages/vapor-underscore' },
      ],
    })
  })

  it('enables the APP sub-platform define', () => {
    vi.stubEnv('UNI_APP_X', 'true')
    vi.stubEnv('UNI_APP_X_DOM2', 'true')
    vi.stubEnv('UNI_APP_PLATFORM', 'android')
    const source = `{
      "pages": [
        // #ifdef APP-ANDROID
        { "path": "pages/android" },
        // #endif
        // #ifdef APP-IOS
        { "path": "pages/ios" },
        // #endif
        // #ifdef APP_ANDROID
        { "path": "pages/android-underscore" }
        // #endif
      ]
    }`

    expect(parsePagesJson(source, 'app')).toEqual({
      pages: [
        { path: 'pages/android' },
        { path: 'pages/android-underscore' },
      ],
    })
  })
})

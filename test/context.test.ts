import { Buffer } from 'node:buffer'
import { resolve } from 'node:path'
import { compileTemplate } from '@vue/compiler-sfc'
import { afterEach, expect, it, vi } from 'vitest'
import { createRenderer, defineComponent, ref } from 'vue'
import { Context } from '../src/context'
import { resolveOptions } from '../src/utils'

const ctx = new Context(
  resolveOptions({
    cwd: resolve(__dirname, 'fixtures'),
  }),
)

afterEach(() => {
  vi.restoreAllMocks()
})
// const defaultLayout = ctx.layouts.find(l => l.name === 'default') as Layout

it('use default layout', async () => {
  const code = await ctx.transform(
    `<template><div>hello</div></template>`,
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})

it('use test layout', async () => {
  const code = await ctx.transform(
    `<template><main></main></template>`,
    `${ctx.options.cwd}/src/pages/index/test.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('use inline layout', async () => {
  const code = await ctx.transform(
    `<template>
    <UhUniLayout name="camelLayout">
        <main></main>
    </UhUniLayout>
  </template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('hoist page-meta out of the layout', async () => {
  const code = await ctx.transform(
    `<template>
  <page-meta :page-style="pageStyle"></page-meta>
  <view>hello</view>
</template>`,
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('leave a PageMeta component inside the layout', async () => {
  const code = await ctx.transform(
    `<template>
  <PageMeta />
  <view>hello</view>
</template>`,
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('keep page-meta in place when layout is disabled', async () => {
  const code = await ctx.transform(
    `<template>
  <page-meta :page-style="pageStyle"></page-meta>
  <UhUniLayout name="camelLayout">
    <main></main>
  </UhUniLayout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('bind a named layout ref', async () => {
  const code = await ctx.transform(
    `<script setup>
const layout = useUhUniLayoutRef()
</script>
<template><div>hello</div></template>`,
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('bind the legacy uniLayout ref', async () => {
  const code = await ctx.transform(
    `<script setup>
import { ref } from 'vue'
const uniLayout = ref()
</script>
<template><div>hello</div></template>`,
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('leave an ordinary template ref alone', async () => {
  const code = await ctx.transform(
    `<script setup>
import { ref } from 'vue'
const title = ref('hello')
</script>
<template><div>hello</div></template>`,
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('bind the layout ref on the dynamic layout', async () => {
  const code = await ctx.transform(
    `<script setup>
const layout = useUhUniLayoutRef()
</script>
<template>
  <UhUniLayout name="camelLayout">
    <main></main>
  </UhUniLayout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})
it('keep the ref written on the dynamic layout', async () => {
  const code = await ctx.transform(
    `<script setup>
const layout = useUhUniLayoutRef()
</script>
<template>
  <UhUniLayout ref="myLayout" name="camelLayout">
    <main></main>
  </UhUniLayout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(code?.code).toMatchSnapshot()
})

it('registers both component names in the virtual module', async () => {
  const code = await ctx.virtualModule()
  expect(code).toContain('app.component("layout-camel-layout-uni"')
  expect(code).toContain('app.component("layout-camelLayout-uni"')
})

it('resolves a static layout name to its component name', async () => {
  const code = await ctx.transform(
    `<template>
  <UhUniLayout name="camelLayout">
    <main></main>
  </UhUniLayout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(code?.code).toContain('is="layout-camel-layout-uni"')
})

it('accepts the kebab form of a static layout name', async () => {
  const code = await ctx.transform(
    `<template>
  <UhUniLayout name="camel-layout">
    <main></main>
  </UhUniLayout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(code?.code).toContain('is="layout-camel-layout-uni"')
})

it('warns about an unknown static layout name', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const code = await ctx.transform(
    `<template>
  <UhUniLayout name="ghost">
    <main></main>
  </UhUniLayout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('"ghost"'))
  // the tag stays where the user wrote it so no content is lost
  expect(code?.code).toContain('is="layout-ghost-uni"')
})

it('falls back to the default layout when the value is not a layout name', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const layoutCtx = new Context(resolveOptions({
    cwd: resolve(__dirname, 'fixtures'),
  }))
  layoutCtx.pages = [
    { path: 'pages/index/index', layout: null as any },
  ]
  const code = await layoutCtx.transform(
    '<template><view>hello</view></template>',
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('not a layout name'))
  expect(code?.code).toContain('<layout-default-uni')
  warn.mockRestore()
})

it('warn about a wrong layout name', async () => {
  const warnCtx = new Context(resolveOptions({
    cwd: resolve(__dirname, 'fixtures'),
  }))
  warnCtx.pages = [
    { path: 'pages/index/wrong-layout', layout: 'nope' },
  ]

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const code = await warnCtx.transform(
    `<template><div>hello</div></template>`,
    `${warnCtx.options.cwd}/src/pages/index/wrong-layout.vue`,
  )

  // the page still renders, only without a wrapper
  expect(code).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
  expect(warn.mock.calls[0][0]).toContain('"nope"')
  expect(warn.mock.calls[0][0]).toContain('pages/index/wrong-layout')
})

it('warn once when the layout directory has no layouts', async () => {
  const emptyCtx = new Context(resolveOptions({
    cwd: resolve(__dirname, 'fixtures'),
    layoutDir: 'src/layouts/missing',
  }))
  emptyCtx.pages = [
    { path: 'pages/index/one' },
    { path: 'pages/index/two' },
  ]

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  for (const name of ['one', 'two']) {
    const code = await emptyCtx.transform(
      `<template><div>${name}</div></template>`,
      `${emptyCtx.options.cwd}/src/pages/index/${name}.vue`,
    )
    expect(code).toBeUndefined()
  }

  expect(warn).toHaveBeenCalledOnce()
  // the message prints the resolved directory, which separates with `\` on Windows
  expect(warn.mock.calls[0][0].replaceAll('\\', '/')).toContain('src/layouts/missing')
})

it('warn when a page falls back to a missing default layout', async () => {
  const noDefaultCtx = new Context(resolveOptions({
    cwd: resolve(__dirname, 'fixtures'),
    layoutDir: 'src/layouts/the',
  }))
  noDefaultCtx.pages = [
    { path: 'pages/index/index' },
  ]

  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const code = await noDefaultCtx.transform(
    `<template><div>hello</div></template>`,
    `${noDefaultCtx.options.cwd}/src/pages/index/index.vue`,
  )

  expect(code).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
  expect(warn.mock.calls[0][0]).toContain('uses the default layout "default"')
})

it('warn about the renamed uni-layout tag', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const legacy = await ctx.transform(
    `<template><uni-layout name="camelLayout"><main></main></uni-layout></template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )

  // the page is left alone, so without the warning a leftover tag that no
  // longer matches looks the same as a page that needs no layout
  expect(legacy).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
  expect(warn.mock.calls[0][0]).toContain('<uh-uni-layout>')

  warn.mockClear()
  const current = await ctx.transform(
    `<template><uh-uni-layout name="camelLayout"><main></main></uh-uni-layout></template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )

  expect(current?.code).toContain('<component')
  expect(warn).not.toHaveBeenCalled()
})

it('warn about the layout tag on a statically laid out page', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const code = await ctx.transform(
    `<template><uh-uni-layout name="camelLayout"><main></main></uh-uni-layout></template>`,
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )

  // the page keeps its wrapper, so the tag stays in the template and renders
  // nothing; only the warning says so
  expect(code?.code).toContain('<layout-default-uni')
  expect(code?.code).toContain('<uh-uni-layout')
  expect(warn).toHaveBeenCalledOnce()
  expect(warn.mock.calls[0][0]).toContain('"layout": false')
})

it('warn about a nested layout tag', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const code = await ctx.transform(
    `<template><view><uh-uni-layout name="camelLayout"><main></main></uh-uni-layout></view></template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )

  expect(code).toBeUndefined()
  expect(warn).toHaveBeenCalledOnce()
  expect(warn.mock.calls[0][0]).toContain('directly under <template>')
})

it('keeps transforming pages while pages.json is temporarily invalid', async () => {
  const broken = new Context(
    resolveOptions({
      cwd: resolve(__dirname, 'fixtures'),
    }),
  )
  broken.pageJsonPath = 'src/pages-invalid.json'
  // 先读一次坏文件：reloadPages 吞掉错误，页面列表为空
  broken.reloadPages()
  expect(broken.pages).toEqual([])

  // 页面列表为空时 transform 再次读取；坏文件不能让编译直接失败
  const code = await broken.transform(
    `<template><div>hello</div></template>`,
    `${broken.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code).toBeUndefined()
})

it('wraps an empty template without throwing', async () => {
  const code = await ctx.transform(
    '<template></template>',
    `${ctx.options.cwd}/src/pages/index/index.vue`,
  )
  expect(code?.code).toBe('<template>\n<layout-default-uni ></layout-default-uni>\n</template>')
})

it('guards H5 dynamic layout with v-if/v-else and hoists structural directives', async () => {
  const code = await ctx.transform(
    `<script setup>
const layout = useUhUniLayoutRef()
</script>
<template>
  <uh-uni-layout v-if="show" :name="layoutName">
    <template #header>H</template>
    <view>body</view>
  </uh-uni-layout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  expect(code?.code).toContain('<template v-if="show">')
  expect(code?.code).toContain('<component v-if="(layoutName)" ref="layout" :is="`layout-$' + '{layoutName}-uni`">')
  expect(code?.code).toContain('<template v-else><view>body</view></template>')
  expect(code?.code).not.toContain('v-if="show" v-if=')
})

it('renders default slot and leaves layout ref null when H5 dynamic name is falsy', async () => {
  const transformed = await ctx.transform(
    `<template>
  <uh-uni-layout ref="layout" :name="layoutName">
    <template #header>H</template>
    <view>fallback</view>
  </uh-uni-layout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  const templateMatch = transformed!.code.match(/<template>([\s\S]*)<\/template>/)
  const compiled = compileTemplate({
    id: 'h5-falsy',
    filename: 'disabled.vue',
    source: templateMatch![1],
  })
  expect(compiled.errors).toEqual([])

  const vue = await import('vue')
  const moduleSource = compiled.code.replace(
    /^import \{([^}]+)\} from "vue"/m,
    (_, specifiers: string) => `const {${specifiers.replaceAll(' as ', ': ')}} = globalThis.__uniLayoutsVueTest`,
  )
  const globals = globalThis as Record<string, unknown>
  globals.__uniLayoutsVueTest = vue
  let renderFn: any
  try {
    const mod = await import(`data:text/javascript;base64,${Buffer.from(moduleSource).toString('base64')}`)
    renderFn = mod.render
  }
  finally {
    delete globals.__uniLayoutsVueTest
  }
  interface MockNode { tag?: string, text?: string, children: MockNode[] }
  const { createApp } = createRenderer<MockNode, MockNode>({
    createElement: tag => ({ tag, children: [] }),
    createText: text => ({ text, children: [] }),
    createComment: text => ({ text: `<!--${text}-->`, children: [] }),
    setText: (node, text) => { node.text = text },
    setElementText: (el, text) => {
      el.children = [
        { text, children: [] },
      ]
    },
    insert: (child, parent) => { parent.children.push(child) },
    remove: () => {},
    patchProp: () => {},
    parentNode: () => null,
    nextSibling: () => null,
  })

  let layoutRef!: ReturnType<typeof ref>
  const Comp = defineComponent({
    setup() {
      layoutRef = ref(null)
      return { layoutName: false, layout: layoutRef }
    },
    render: renderFn,
  })
  const root: MockNode = { tag: 'root', children: [] }
  createApp(Comp).mount(root)

  const flatten = (node: MockNode): string[] => [
    ...(node.tag
      ? [node.tag]
      : []),
    ...(node.text
      ? [node.text]
      : []),
    ...node.children.flatMap(flatten),
  ]
  const output = flatten(root)
  expect(output).toContain('view')
  expect(output).toContain('fallback')
  expect(output).not.toContain('layout-false-uni')
  expect(layoutRef.value).toBeNull()
})

it('unwraps explicit default slot templates inside dynamic layout fallback', async () => {
  for (const [slotTag, expectedBody] of [
    ['<template #default><view>named-default</view></template>', '<view>named-default</view>'],
    ['<template v-slot><view>shorthand-default</view></template>', '<view>shorthand-default</view>'],
  ] as const) {
    const transformed = await ctx.transform(
      `<template>
  <uh-uni-layout :name="layoutName">
    <template #header>H</template>
    ${slotTag}
    <template #[dynamicSlot]><view>skip</view></template>
  </uh-uni-layout>
</template>`,
      `${ctx.options.cwd}/src/pages/index/disabled.vue`,
    )
    const templateMatch = transformed!.code.match(/<template>([\s\S]*)<\/template>/)
    expect(templateMatch![1]).toContain(`<template v-else>${expectedBody}</template>`)
    expect(templateMatch![1]).not.toContain('<template v-else><template')
    const compiled = compileTemplate({
      id: 'h5-default-slot',
      filename: 'disabled.vue',
      source: templateMatch![1],
    })
    expect(compiled.errors).toEqual([])
  }
})

it('escapes double quotes in H5 dynamic layout binding expressions', async () => {
  const transformed = await ctx.transform(
    `<template>
  <uh-uni-layout :name='isAdmin ? "camelLayout" : "default"'>
    <view>body</view>
  </uh-uni-layout>
</template>`,
    `${ctx.options.cwd}/src/pages/index/disabled.vue`,
  )
  const templateMatch = transformed!.code.match(/<template>([\s\S]*)<\/template>/)
  expect(templateMatch![1]).toContain('&quot;camelLayout&quot;')
  const compiled = compileTemplate({
    id: 'h5-double-quote',
    filename: 'disabled.vue',
    source: templateMatch![1],
  })
  expect(compiled.errors).toEqual([])
})

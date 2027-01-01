import type { ViteDevServer } from 'vite'
import type { WatcherLike } from '../src/context'
import { resolve } from 'node:path'
import process from 'node:process'
import { expect, it, vi } from 'vitest'
import { Context } from '../src/context'
import { resolveOptions } from '../src/utils'

const cwd = resolve(__dirname, 'fixtures')
const pagesJson = resolve(cwd, 'src/pages.json')

type Handler = (path: string) => Promise<void>

/**
 * Stand-in for the Vite dev server: records the modules the plugin asks to
 * reload, and knows `.vue` modules only, the way a running server sees the
 * pages that were actually requested.
 */
function createServer() {
  const handlers: Record<string, Handler> = {}
  const reloaded: string[] = []

  const server = {
    watcher: {
      on: (event: string, handler: Handler) => {
        handlers[event] = handler
      },
    },
    moduleGraph: {
      getModuleByUrl: async (url: string) => (url.endsWith('.vue')
        ? { url }
        : undefined),
      getModuleById: () => undefined,
      invalidateModule: (module: { url: string }) => reloaded.push(module.url),
    },
    reloadModule: async () => {},
  }

  return {
    server: server as unknown as ViteDevServer,
    handlers,
    reloaded,
  }
}

function createWatcher() {
  const handlers: Record<string, Handler> = {}
  const watcher: WatcherLike = {
    on: (event, handler) => {
      handlers[event] = handler as Handler
    },
  }
  return { watcher, handlers }
}

function createContext() {
  // a layout event rescans and rewrites the declaration; the file has nowhere
  // to go in the fixtures, and the write path has its own test
  return new Context(resolveOptions({ cwd, dts: false }))
}

it('reloads pages.json without a dev server', async () => {
  const ctx = createContext()
  const { watcher, handlers } = createWatcher()
  await ctx.setupWatcher(watcher)

  await expect(handlers.change(pagesJson)).resolves.toBeUndefined()
  expect(ctx.pages.map(page => page.path)).toEqual([
    'pages/index/index',
    'pages/index/test',
    'pages/index/disabled',
  ])
})

it('keeps the page list when pages.json cannot be read', async () => {
  const ctx = createContext()
  // an in-flight save leaves an empty file behind for a moment
  const pageJsonPath = resolve(cwd, 'src/pages-empty.json')
  ctx.pageJsonPath = 'src/pages-empty.json'
  const { watcher, handlers } = createWatcher()
  await ctx.setupWatcher(watcher)
  ctx.pages = [
    { path: 'pages/index/index' },
  ]
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})

  await expect(handlers.change(pageJsonPath)).resolves.toBeUndefined()

  expect(ctx.pages).toEqual([
    { path: 'pages/index/index' },
  ])
  expect(warn).toHaveBeenCalledWith(
    expect.stringContaining('failed to read src/pages-empty.json'),
  )
  warn.mockRestore()
})

it('reloads only the pages whose layout changed', async () => {
  const ctx = createContext()
  const { server, handlers, reloaded } = createServer()
  ctx.setupViteServer(server)
  // the app was opened while pages/index/index still used another layout
  ctx.pages = [
    { path: 'pages/index/index', layout: 'kebabLayout' },
  ]

  await handlers.change(pagesJson)

  expect(reloaded).toEqual(['/src/pages/index/index.vue'])
})

// chokidar reports native paths, and only windows reports them with `\`
it.runIf(process.platform === 'win32')('matches pages.json when the path uses windows separators', async () => {
  const ctx = createContext()
  const { server, handlers, reloaded } = createServer()
  ctx.setupViteServer(server)
  ctx.pages = [
    { path: 'pages/index/index', layout: 'kebabLayout' },
  ]

  await handlers.change(pagesJson.replaceAll('/', '\\'))

  expect(reloaded).toEqual(['/src/pages/index/index.vue'])
})

it('invalidates the open pages when a layout appears', async () => {
  const ctx = createContext()
  await ctx.transform('<template><view /></template>', resolve(cwd, 'src/pages/index/index.vue'))
  const { server, handlers, reloaded } = createServer()
  ctx.setupViteServer(server)

  await handlers.add(resolve(cwd, 'src/layouts/extra.vue'))

  expect(reloaded).toEqual([
    '/src/pages/index/index.vue',
    '/src/pages/index/test.vue',
    '/src/pages/index/disabled.vue',
  ])
})

it('loads the page list when the first layout appears', async () => {
  const ctx = createContext()
  // the project started without a layouts directory, so pages were transformed
  // without a wrapper and the page list was never read
  ctx.layouts = []
  await ctx.transform('<template><view /></template>', resolve(cwd, 'src/pages/index/index.vue'))
  expect(ctx.pages).toEqual([])
  const { server, handlers, reloaded } = createServer()
  ctx.setupViteServer(server)

  await handlers.add(resolve(cwd, 'src/layouts/extra.vue'))

  expect(reloaded).toEqual([
    '/src/pages/index/index.vue',
    '/src/pages/index/test.vue',
    '/src/pages/index/disabled.vue',
  ])
})

it('ignores files outside the layouts directory', async () => {
  const ctx = createContext()
  await ctx.transform('<template><view /></template>', resolve(cwd, 'src/pages/index/index.vue'))
  const { server, handlers, reloaded } = createServer()
  ctx.setupViteServer(server)

  await handlers.add(resolve(cwd, 'src/pages/index/index.vue'))

  expect(reloaded).toEqual([])
})

it('ignores page files whose name only ends with pages.json', async () => {
  const ctx = createContext()
  ctx.pageJsonPath = 'pages.json'
  const { watcher, handlers } = createWatcher()
  await ctx.setupWatcher(watcher)
  const reload = vi.spyOn(ctx, 'reloadPages')

  await expect(handlers.change(resolve(cwd, 'mypages.json'))).resolves.toBeUndefined()

  expect(reload).not.toHaveBeenCalled()
  reload.mockRestore()
})

it('ignores nested build-output pages.json files', async () => {
  const ctx = createContext()
  ctx.pageJsonPath = 'pages.json'
  const { watcher, handlers } = createWatcher()
  await ctx.setupWatcher(watcher)
  const reload = vi.spyOn(ctx, 'reloadPages')

  await expect(handlers.change(resolve(cwd, 'dist/dev/mp-weixin/pages.json'))).resolves.toBeUndefined()

  expect(reload).not.toHaveBeenCalled()
  reload.mockRestore()
})

it('reloads pages.json on add events and invalidates changed pages', async () => {
  const ctx = createContext()
  const { server, handlers, reloaded } = createServer()
  ctx.setupViteServer(server)
  ctx.pages = [
    { path: 'pages/index/index', layout: 'kebabLayout' },
  ]

  await handlers.add(pagesJson)

  expect(reloaded).toEqual(['/src/pages/index/index.vue'])
})

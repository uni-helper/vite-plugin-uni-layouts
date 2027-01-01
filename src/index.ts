import type { FSWatcher } from 'chokidar'
import type { Plugin } from 'vite'
import type { UserOptions } from './types'
import { resolve } from 'node:path'
import chokidar from 'chokidar'
import { createFilter } from 'vite'
import { virtualModuleId } from './constant'
import { Context } from './context'
import { resolveOptions } from './utils'

export function VitePluginUniLayouts(userOptions: UserOptions = {}): Plugin {
  const options = resolveOptions(userOptions)
  const ctx = new Context(options)
  const mainFilter = createFilter(['src/main.(ts|js)', 'main.(ts|js)'], undefined, {
    resolve: options.cwd,
  })
  let buildWatcher: FSWatcher | undefined

  return {
    name: 'vite-plugin-uni-layouts',
    enforce: 'pre',
    configResolved(config) {
      ctx.config = config
      // build watch has no dev server watcher, and a layout added while it runs
      // still changes the declaration and the virtual module
      if (config.build.watch) {
        buildWatcher = chokidar.watch(
          [
            resolve(options.cwd, ctx.pageJsonPath),
            ctx.layoutDirPath,
          ],
          { ignoreInitial: true },
        )
        ctx.setupWatcher(buildWatcher)
      }
    },
    async closeWatcher() {
      await buildWatcher?.close()
      buildWatcher = undefined
    },
    async buildStart() {
      await ctx.writeDeclarationFile()
    },
    configureServer(server) {
      ctx.setupViteServer(server)
    },
    resolveId(id) {
      if (id === virtualModuleId)
        return id
    },
    load(id) {
      if (id === virtualModuleId)
        return ctx.virtualModule()
    },
    transform(code, id) {
      if (mainFilter(id))
        return ctx.importLayoutComponents(code, id)

      return ctx.transform(code, id)
    },
  }
}

export default VitePluginUniLayouts

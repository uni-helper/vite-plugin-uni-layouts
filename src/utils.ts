import type { SFCDescriptor } from '@vue/compiler-sfc'
import type { ViteDevServer } from 'vite'
import type { Page, ResolvedOptions, UserOptions } from './types'
import { existsSync, readFileSync } from 'node:fs'
import path, { dirname, join, relative, resolve } from 'node:path'
import process from 'node:process'
import { parse as parseJsonu } from '@uni-helper/jsonu'
import { parse as VueParser } from '@vue/compiler-sfc'
import { babelParse } from 'ast-kit'
import { normalizePath } from 'vite'
import { layoutExtensions, pageExtensions, virtualModuleId } from './constant'
import { isUniAppX, isUniAppXVapor } from './uni-app-x'

export function getPageJsonPath(cwd = process.cwd()): 'src/pages.json' | 'pages.json' {
  // uni-app-x uses the project root structure. pages.json lives in the root.
  if (isUniAppX())
    return 'pages.json'
  return existsSync(normalizePath(join(cwd, 'src')))
    ? 'src/pages.json'
    : 'pages.json'
}

export function resolveOptions(userOptions: UserOptions = {}): ResolvedOptions {
  const { dts = true, ...rest } = userOptions
  const options = {
    layout: rest.layout ?? 'default',
    // uni-app-x uses the project root structure. Other projects use `src`.
    layoutDir: rest.layoutDir ?? (isUniAppX()
      ? 'layouts'
      : 'src/layouts'),
    cwd: rest.cwd ?? process.cwd(),
  }

  let dtsPath: string | false = false
  if (dts) {
    // the declaration sits next to pages.json by default, which is already
    // inside the source tree the project's tsconfig includes
    dtsPath = resolve(options.cwd, typeof dts === 'string'
      ? dts
      : join(dirname(getPageJsonPath(options.cwd)), 'uni-layouts.d.ts'))
  }

  return {
    ...options,
    dts: dtsPath,
  }
}

export function loadPagesJson(path = 'src/pages.json', cwd = process.cwd()): Page[] {
  const pagesJsonPath = resolve(cwd, path)
  const pagesJsonRaw = readFileSync(pagesJsonPath, {
    encoding: 'utf-8',
  })

  let parsed: Record<string, any>
  try {
    parsed = parsePagesJson(pagesJsonRaw, process.env.UNI_PLATFORM || '')
  }
  catch (error) {
    // 没有文件路径的语法错误看不出是哪个 pages.json 的问题
    throw new Error(`[vite-plugin-uni-layouts] Failed to parse ${pagesJsonPath}: ${error instanceof Error
      ? error.message
      : error}`, { cause: error })
  }
  const { pages = [], subPackages, subpackages } = parsed
  const resolvedSubPackages = subPackages || subpackages || []

  const loadedPages = [
    ...pages,
    // 分包页面的 path 相对分包目录，拼上 root 才是相对 src 的页面路径
    ...resolvedSubPackages
      .map(({ pages = [], root = '' }: { pages?: Page[], root?: string }) => {
        return pages.map(page => ({
          ...page,
          path: normalizePath(join(root, page.path)),
        }))
      })
      .flat(),
  ]

  warnDuplicatePages(loadedPages)
  return loadedPages
}

/**
 * 同一个页面路径在当前平台的条目里出现多次时 `getTarget` 只取第一条，页面可能
 * 因此拿到别的平台的 layout。分包页面的条目最容易变成多条平台条目，所以这里
 * 必须留下信号，否则页面只是静默地套上了错误的布局。
 */
function warnDuplicatePages(pages: Page[]): void {
  const counts = new Map<string, number>()
  for (const page of pages) {
    const path = normalizePath(page.path)
    counts.set(path, (counts.get(path) ?? 0) + 1)
  }

  const duplicated = [...counts]
    .filter(([, count]) => count > 1)
    .map(([path]) => `"${path}"`)
  if (!duplicated.length)
    return

  console.warn(`[vite-plugin-uni-layouts] pages.json lists ${duplicated.join(', ')} more than once for this platform, the first entry decides the page layout; check the // #ifdef blocks around them`)
}

/**
 * parsePagesJson
 * The `parsePagesJson` exported by `@dcloudio/uni-cli-shared` does not support parsing `subPackage` in the miniProgram environment.
 * 条件编译（#ifdef / #ifndef / #else / #endif，以及 ||、&&、! 和括号）由 @uni-helper/jsonu 处理。
 * @param content The content of the pages.json file.
 * @param platform The platform to target.
 * @returns The parsed pages.json object.
 */
export function parsePagesJson(content: string, platform: string): Record<string, any> {
  const name = platform.toUpperCase()
  const defines = [
    name.replace(/-/g, '_'),
  ]
  // Vue 3 是默认：uni-app 3 的 preprocess context 无条件置 VUE3 = true。
  // 只有显式声明 Vue 2 时才注入 VUE2，避免 Vue 2 项目的 #ifdef VUE3 误判为真。
  // 显式声明指 UNI_USING_VUE3 === 'false'。
  defines.push(process.env.UNI_USING_VUE3 === 'false'
    ? 'VUE2'
    : 'VUE3')
  if (name.startsWith('APP-'))
    defines.push('APP')
  if (name.startsWith('MP-'))
    defines.push('MP')
  if (name === 'H5' || name === 'WEB')
    defines.push('H5', 'WEB')
  // uni-app-x adds sub-platforms and x-specific compile flags.
  // DCloud accepts both hyphen and underscore forms.
  if (name === 'APP' || name.startsWith('APP-')) {
    const appPlatform = process.env.UNI_APP_PLATFORM
      || (process.env.UNI_UTS_PLATFORM?.startsWith('app-')
        ? process.env.UNI_UTS_PLATFORM.slice('app-'.length)
        : '')
    if (appPlatform) {
      const appDefine = `APP-${appPlatform.toUpperCase()}`
      defines.push(appDefine, appDefine.replace(/-/g, '_'))
    }
  }
  if (isUniAppX())
    defines.push('UNI-APP-X', 'UNI_APP_X')
  if (isUniAppXVapor())
    defines.push('VUE3-VAPOR', 'VUE3_VAPOR')
  return parseJsonu(content).evaluate<Record<string, any>>(name, defines)
}

export function getTarget(
  resolvePath: string,
  pages: Page[] = [],
  layout = 'default',
  cwd = process.cwd(),
): false | Required<Page> {
  if (!pageExtensions.some(ext => resolvePath.endsWith(ext)))
    return false

  const relativePath = normalizePath(relative(cwd, resolvePath))
  const pagePath = relativePath.startsWith('src/')
    ? relativePath.slice('src/'.length)
    : relativePath
  const fileWithoutExt = path.basename(
    pagePath,
    path.extname(pagePath),
  )
  const pathWithoutExt = normalizePath(
    path.join(path.dirname(pagePath), fileWithoutExt),
  )

  const page = pages.find(p => normalizePath(p.path) === pathWithoutExt)
  if (page) {
    return {
      layout,
      ...page,
    } as Required<Page>
  }
  return false
}

/**
 * Call expressions that only count as a layout ref under the legacy name.
 * Any other name is an ordinary template ref the page uses for itself.
 */
const LEGACY_LAYOUT_REF_CALLEES = new Set(['ref', 'shallowRef'])

/**
 * Local names that stand for the marker. A page that imports `useUhUniLayoutRef`
 * from another package keeps its own meaning; a bare call with no import still
 * counts, because an auto-import plugin adds that import later.
 */
function collectMarkerNames(statements: ReturnType<typeof babelParse>['body']): Set<string> {
  const names = new Set<string>()
  let importedElsewhere = false
  for (const statement of statements) {
    if (statement.type !== 'ImportDeclaration')
      continue
    const fromRuntime = statement.source.value === virtualModuleId
    for (const specifier of statement.specifiers) {
      if (specifier.type !== 'ImportSpecifier' || specifier.imported.type !== 'Identifier' || specifier.imported.name !== 'useUhUniLayoutRef')
        continue
      if (fromRuntime)
        names.add(specifier.local.name)
      else
        importedElsewhere = true
    }
  }
  if (!names.size && !importedElsewhere)
    names.add('useUhUniLayoutRef')
  return names
}

/**
 * Name of the ref that receives the layout component instance.
 *
 * `useUhUniLayoutRef()` marks the ref explicitly, so its variable can be named
 * anything and it wins when a page still carries the legacy declaration.
 * `ref()` / `shallowRef()` keep working under the legacy `uniLayout` name only.
 * Only top-level declarations are setup bindings, and the mini program compiler
 * resolves a template ref through that binding alone.
 */
export function findLayoutRefName(code: string, lang?: string): string | undefined {
  const ast = babelParse(code, lang)
  const markerNames = collectMarkerNames(ast.body)
  let legacyName: string | undefined
  for (const statement of ast.body) {
    if (statement.type !== 'VariableDeclaration')
      continue
    for (const declarator of statement.declarations) {
      if (declarator.id.type !== 'Identifier')
        continue
      const init = declarator.init
      if (init?.type !== 'CallExpression' || init.callee.type !== 'Identifier')
        continue
      if (markerNames.has(init.callee.name))
        return declarator.id.name
      if (declarator.id.name === 'uniLayout' && LEGACY_LAYOUT_REF_CALLEES.has(init.callee.name))
        legacyName = declarator.id.name
    }
  }
  return legacyName
}

export async function parseSFC(code: string): Promise<SFCDescriptor> {
  try {
    return VueParser(code, {
      pad: 'space',
      ignoreEmpty: false,
    }).descriptor
  }
  catch (error) {
    throw new Error(
      `[vite-plugin-uni-layouts] Failed to parse SFC: ${error instanceof Error
        ? error.message
        : String(error)}`,
      { cause: error },
    )
  }
}

/**
 * Drop a module from the dev server graph and push the reload to the browser.
 * A file that was never requested is not in the graph; nothing to do then.
 */
export async function invalidateAndReload(filePath: string, server: ViteDevServer): Promise<void> {
  const module = await server.moduleGraph.getModuleByUrl(filePath)
  if (!module)
    return

  server.moduleGraph.invalidateModule(module)
  await server.reloadModule(module)
}

/** Whether a watcher path is a layout file inside the layouts directory. */
export function isLayoutFile(filePath: string, layoutDirPath: string): boolean {
  const normalizedPath = normalizePath(filePath)
  if (!layoutExtensions.some(ext => normalizedPath.endsWith(ext)))
    return false

  // the separator keeps a sibling like `src/layouts-old/x.vue` out
  return normalizedPath.startsWith(`${normalizePath(layoutDirPath)}/`)
}

/**
 * Pages whose `layout` differs from the previous pages.json read.
 * Pages are matched by `path`, so reordering pages.json is not a change.
 */
export function getPagesWithChangedLayout(pages: Page[], prePages: Page[]): Page[] {
  const preByPath = new Map(prePages.map(page => [
    normalizePath(page.path),
    page,
  ]))
  return pages.filter((page) => {
    const pre = preByPath.get(normalizePath(page.path))
    return !!pre && pre.layout !== page.layout
  })
}

/**
 * Dev server URL of a source file that sits next to pages.json, e.g.
 * `/src/pages/index/index.vue` or `/pages/index/index.vue` in a project without
 * a `src` directory. Page paths in pages.json are relative to pages.json itself.
 */
export function getSourceUrl(pageJsonPath: string, relativePath: string): string {
  return normalizePath(join('/', dirname(pageJsonPath), relativePath))
}

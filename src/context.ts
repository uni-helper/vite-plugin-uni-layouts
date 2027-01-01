import type { AttributeNode, DirectiveNode, ElementNode, SimpleExpressionNode, TemplateChildNode } from '@vue/compiler-core'
import type { SFCDescriptor } from '@vue/compiler-sfc'
import type { ResolvedConfig, ViteDevServer } from 'vite'
import type { Layout, Page, ResolvedOptions } from './types'
import { dirname, relative, resolve } from 'node:path'
import process from 'node:process'
import { isMp } from '@uni-helper/uni-env'
import MagicString from 'magic-string'
import { kebabCase } from 'scule'
import { normalizePath } from 'vite'
import { pageExtensions, runtimeModuleCode, virtualModuleId } from './constant'
import { writeDeclaration } from './declaration'
import { scanLayouts } from './scan'
import { isUniAppXVapor } from './uni-app-x'
import { findLayoutRefName, getPageJsonPath, getPagesWithChangedLayout, getSourceUrl, getTarget, invalidateAndReload, isLayoutFile, loadPagesJson, parseSFC } from './utils'

export interface WatcherLike {
  on: (event: 'add' | 'change' | 'unlink', listener: (path: string) => void) => unknown
}

/**
 * Finds `<uh-uni-layout>` at any depth. The transform rewrites only a direct
 * child of `<template>`, so a hit anywhere deeper is a tag that renders nothing.
 */
function findLayoutTag(children: TemplateChildNode[]): ElementNode | undefined {
  for (const child of children) {
    if (child.type !== 1)
      continue
    if (kebabCase(child.tag) === 'uh-uni-layout')
      return child
    const nested = findLayoutTag(child.children)
    if (nested)
      return nested
  }
}

/** Escape double quotes for expressions embedded inside double-quoted template attributes. */
function escapeAttrValue(value: string): string {
  return value.replaceAll('"', '&quot;')
}

/** Return the source of default slot content. Named slot templates are excluded. */
function getDefaultSlotSource(node: ElementNode): string {
  const parts: string[] = []
  for (const child of node.children) {
    if (child.type === 1 && child.tagType === 3) {
      const slotDirective = child.props.find(
        (prop): prop is DirectiveNode => prop.type === 7 && prop.name === 'slot',
      )
      if (slotDirective) {
        const isDefaultSlot = !slotDirective.arg
          || (slotDirective.arg.type === 4 && slotDirective.arg.isStatic && slotDirective.arg.content === 'default')
        if (isDefaultSlot)
          parts.push(...child.children.map(v => v.loc.source))
        continue
      }
    }
    parts.push(child.loc.source)
  }
  return parts.join('\n')
}

/** Build the branch condition for a bound layout name. Both name forms match. */
function getLayoutCondition(layout: Layout, bind: string): string {
  const escapedBind = escapeAttrValue(bind)
  // The parentheses keep a ternary or `||` in the binding out of the comparison.
  return [layout.name, layout.kebabName]
    .filter((name, index, names) => names.indexOf(name) === index)
    .map(name => `(${escapedBind}) === '${name}'`)
    .join(' || ')
}

/** Whether a directive controls the element itself, not one of its attributes. */
function isStructuralDirective(prop: AttributeNode | DirectiveNode): boolean {
  return prop.type === 7 && ['if', 'else-if', 'else', 'for'].includes(prop.name)
}

/** Build the conditional layout chain shared by vapor and mini program pages. */
function buildLayoutChain(
  layouts: Layout[],
  bind: string,
  slotsSource: string,
  defaultSlotSource: string,
  propsSource: string,
  getTag: (layout: Layout) => string,
  onLayout?: (layout: Layout) => void,
): string {
  const branches = layouts.map((layout, index) => {
    onLayout?.(layout)
    const directive = index === 0
      ? 'if'
      : 'else-if'
    const condition = getLayoutCondition(layout, bind)
    const tag = getTag(layout)
    return `<${tag} v-${directive}="${condition}"${propsSource}>${slotsSource}</${tag}>`
  })
  branches.push(`<template v-else>${defaultSlotSource}</template>`)
  return branches.join('\n')
}

export class Context {
  config!: ResolvedConfig
  options: ResolvedOptions
  pages: Page[]
  /**
   * layouts 列表
   */
  layouts: Layout[]
  pageJsonPath: string
  /**
   * layouts 目录路径
   */
  layoutDirPath: string
  private _server?: ViteDevServer
  /** the "no layouts" warning is global, so it must not repeat per page */
  private warnedNoLayouts = false
  /**
   * Declaration writes run one after another. A burst of layout events (a git
   * checkout, a rename) starts several writes at once and they share one
   * temporary file, so a parallel write would fail its rename.
   */
  private declarationWrite: Promise<void> = Promise.resolve()
  constructor(options: ResolvedOptions) {
    this.options = options
    this.pages = []
    this.layoutDirPath = resolve(options.cwd, options.layoutDir)
    this.layouts = scanLayouts(this.layoutDirPath)
    this.pageJsonPath = getPageJsonPath(options.cwd)
  }

  setupViteServer(server: ViteDevServer): void {
    if (this._server === server)
      return

    this._server = server
    this.setupWatcher(server.watcher)
  }

  private isPageJsonFile(filePath: string): boolean {
    // chokidar reports native paths, and Windows uses `\`
    const normalizedPath = normalizePath(filePath)
    const normalizedPageJsonPath = normalizePath(this.pageJsonPath)
    const resolvedPageJsonPath = normalizePath(resolve(this.options.cwd, this.pageJsonPath))
    return normalizedPath === resolvedPageJsonPath || normalizedPath === normalizedPageJsonPath
  }

  private async handlePageJsonChange(): Promise<void> {
    const prePages = this.pages
    this.reloadPages()

    const server = this._server
    if (!server)
      return

    // the wrapper a page gets comes from its `layout`, so only pages whose
    // layout changed need to be transformed again
    for (const page of getPagesWithChangedLayout(this.pages, prePages))
      await this.reloadPage(page, server)
  }

  async setupWatcher(watcher: WatcherLike): Promise<void> {
    watcher.on('change', async (path) => {
      if (!this.isPageJsonFile(path))
        return
      await this.handlePageJsonChange()
    })

    watcher.on('add', async (path) => {
      if (this.isPageJsonFile(path)) {
        await this.handlePageJsonChange()
        return
      }
      if (!isLayoutFile(path, this.layoutDirPath))
        return
      await this.reloadLayouts()
    })

    watcher.on('unlink', async (path) => {
      if (!isLayoutFile(path, this.layoutDirPath))
        return
      await this.reloadLayouts()
    })
  }

  /**
   * Read pages.json again. An in-flight save can leave the file empty for a
   * moment, and a throw inside a watcher listener takes the whole dev server
   * down, so a failed read keeps the last good page list.
   */
  reloadPages(): void {
    try {
      this.pages = loadPagesJson(this.pageJsonPath, this.options.cwd)
    }
    catch (error) {
      // the reason goes into the message: a dev-server console wrapper can drop
      // extra arguments and print an object as `{}`
      console.warn(`[vite-plugin-uni-layouts] failed to read ${this.pageJsonPath}, keeping the previous page list: ${String(error)}`)
    }
  }

  /** Invalidate every source extension a page can use. */
  async reloadPage(page: Page, server: ViteDevServer): Promise<void> {
    for (const ext of pageExtensions)
      await invalidateAndReload(getSourceUrl(this.pageJsonPath, `${page.path}${ext}`), server)
  }

  /**
   * A wrong `layoutDir` or an empty directory leaves every page unwrapped.
   * The condition is global, so warn once per scan instead of once per page.
   */
  private warnNoLayouts(): void {
    if (this.layouts.length || this.warnedNoLayouts)
      return
    this.warnedNoLayouts = true
    console.warn(`[vite-plugin-uni-layouts] no layout found in "${this.layoutDirPath}", pages render without layouts`)
  }

  /**
   * Write the declaration file with the current layout names. A layout added or
   * removed changes `LayoutKey`, so the file follows every rescan. A failure
   * only costs editor types, so it must not stop the build or the dev server.
   */
  writeDeclarationFile(): Promise<void> {
    const filePath = this.options.dts
    if (!filePath)
      return this.declarationWrite

    const names = this.layouts.map(layout => layout.name)
    this.declarationWrite = this.declarationWrite.then(async () => {
      try {
        await writeDeclaration(filePath, names)
      }
      catch (error) {
        // the path is in the message to make it actionable
        console.warn(`[vite-plugin-uni-layouts] failed to write ${filePath}: ${String(error)}`)
      }
    })
    return this.declarationWrite
  }

  /** Rescan the layouts directory and reload every module that imports a layout. */
  async reloadLayouts(): Promise<void> {
    this.layouts = scanLayouts(this.layoutDirPath)
    // the directory changed, so the next transform has to report a still empty
    // one again
    this.warnedNoLayouts = false
    this.warnNoLayouts()
    await this.writeDeclarationFile()

    const server = this._server
    if (!server)
      return

    // layouts reach the app through the virtual module or through the main file,
    // and both lists are generated from this.layouts
    const virtualModule = server.moduleGraph.getModuleById(virtualModuleId)
    if (virtualModule) {
      server.moduleGraph.invalidateModule(virtualModule)
      await server.reloadModule(virtualModule)
    }

    for (const ext of ['.ts', '.js'])
      await invalidateAndReload(getSourceUrl(this.pageJsonPath, `main${ext}`), server)

    // an open page keeps the wrapper from the layout list it was transformed
    // with, so it needs the page modules again; `transform` also bails out while
    // no layout exists, which leaves the page list empty even with pages open
    if (!this.pages.length)
      this.reloadPages()
    for (const page of this.pages)
      await this.reloadPage(page, server)
  }

  async transform(code: string, path: string): Promise<{
    code: string
    map: string
  } | undefined> {
    // no layouts
    if (!this.layouts.length) {
      this.warnNoLayouts()
      return
    }
    // no pages: reuse the reload path so a half-saved pages.json keeps the
    // previous list instead of failing every page transform
    if (!this.pages?.length)
      this.reloadPages()

    const page = getTarget(
      path,
      this.pages,
      this.options.layout,
      this.config?.root || this.options.cwd,
    )

    // is not page
    if (!page)
      return

    const vapor = isUniAppXVapor()
    if (path.endsWith('.uvue') && !vapor) {
      console.warn(`[vite-plugin-uni-layouts] page "${page.path}" is a .uvue page outside uni-app-x vapor mode; VDOM mode is not supported, enable vapor mode, rendering the page without a layout`)
      return
    }

    let pageLayoutName: unknown = page.layout
    let pageLayout: Layout | undefined

    if (typeof pageLayoutName === 'boolean' && pageLayoutName) {
      pageLayoutName = 'default'
    }
    else if (pageLayoutName !== undefined && typeof pageLayoutName !== 'string' && typeof pageLayoutName !== 'boolean') {
      // a hand-written pages.json can hold any JSON value, and wrapping the page
      // in `layout-undefined-uni` renders a tag that does not exist
      console.warn(`[vite-plugin-uni-layouts] page "${page.path}" has a "layout" value that is not a layout name, using the default layout "${this.options.layout}"`)
      pageLayoutName = this.options.layout
    }

    if (typeof pageLayoutName === 'string') {
      // layout name is empty
      if (!pageLayoutName)
        return
      pageLayout = this.findLayout(pageLayoutName)
      // a missing layout leaves the page unwrapped, which is silent otherwise
      if (!pageLayout) {
        // the name equals the `layout` option when the page has no layout of
        // its own, and that is worth saying: the fix is adding the layout file
        // or setting the option, not changing this page
        const fallback = pageLayoutName === this.options.layout
        console.warn(
          fallback
            ? `[vite-plugin-uni-layouts] page "${page.path}" uses the default layout "${pageLayoutName}", which does not exist, rendering the page without a layout`
            : `[vite-plugin-uni-layouts] layout "${pageLayoutName}" of page "${page.path}" does not exist, rendering the page without a layout`,
        )
        return
      }
    }
    const disabled = typeof pageLayoutName === 'boolean' && !pageLayoutName

    const sfc = await parseSFC(code)
    const setupLang = sfc.scriptSetup?.lang?.trim().toLowerCase()
    if (vapor) {
      if (setupLang === 'uts' || sfc.script?.lang?.trim().toLowerCase() === 'uts') {
        console.warn(`[vite-plugin-uni-layouts] page "${page.path}" uses UTS, which is not supported; use TypeScript instead, rendering the page without a layout`)
        return
      }
      if (sfc.script) {
        console.warn(`[vite-plugin-uni-layouts] page "${page.path}" uses a plain <script> block, which is not supported in vapor mode; use <script setup>, rendering the page without a layout`)
        return
      }
    }
    const ms = new MagicString(code)
    const usedLayouts = new Set<Layout>()
    const setupCode = sfc.scriptSetup?.loc.source
    // the page reads the layout instance through this ref, so the wrapper needs
    // to carry it; the mini program resolves the name against setup bindings
    const layoutRefName = setupCode
      ? findLayoutRefName(setupCode, setupLang || (vapor ? 'ts' : undefined))
      : undefined
    const layoutRefProp = layoutRefName
      ? `ref="${layoutRefName}"`
      : ''

    // `<uni-layout>` was the tag up to v0.2. uni-app's H5 compiler counts that
    // name as one of its own custom elements, so a page that keeps it loses the
    // layout without a word, or fails to compile when it fills named slots
    const templateChildren = sfc.template?.ast?.children ?? []
    const dynamicLayoutNode = templateChildren.find(
      v => v.type === 1 && kebabCase(v.tag) === 'uh-uni-layout',
    ) as ElementNode | undefined

    if (templateChildren.some(v => v.type === 1 && kebabCase(v.tag) === 'uni-layout')) {
      console.warn(`[vite-plugin-uni-layouts] page "${page.path}" still uses <uni-layout>, which was renamed to <uh-uni-layout>`)
    }
    else if (dynamicLayoutNode && !disabled) {
      // the page keeps its static layout, so the tag renders nothing on top
      console.warn(`[vite-plugin-uni-layouts] page "${page.path}" uses <uh-uni-layout> but has no "layout": false, so it is wrapped in its layout and the tag renders nothing`)
    }
    else if (!dynamicLayoutNode && findLayoutTag(templateChildren)) {
      // only a direct child of `<template>` is rewritten; anywhere deeper the
      // tag stays in the template and renders nothing
      console.warn(`[vite-plugin-uni-layouts] page "${page.path}" has <uh-uni-layout> inside other elements, where it is never rewritten: move it directly under <template>`)
    }

    if (disabled) {
      // not found
      if (!dynamicLayoutNode)
        return

      ms.overwrite(dynamicLayoutNode.loc.start.offset, dynamicLayoutNode.loc.end.offset, this.generateDynamicLayout(dynamicLayoutNode, layoutRefProp, layout => usedLayouts.add(layout)))
    }
    else {
      if (sfc.template?.loc.start.offset !== undefined && sfc.template?.loc.end.offset !== undefined) {
        // `<page-meta>` only takes effect as the first node of a page, so render
        // it before the layout wrapper instead of inside it. Only top-level
        // nodes are hoisted; a nested one cannot work either way
        // exact tag only: `<PageMeta>` would be a user component, not the built-in
        const pageMetaNodes = (sfc.template.ast?.children ?? []).filter(
          v => v.type === 1 && v.tag === 'page-meta',
        ) as ElementNode[]
        const pageMetas = pageMetaNodes.map(v => v.loc.source).join('\n')
        const templateStart = sfc.template.loc.start.offset
        const templateEnd = sfc.template.loc.end.offset
        let pageContent = sfc.template.content
        // drop the page-meta nodes from the page content, walking from the end
        // so the offsets of the earlier nodes stay valid
        for (const node of [...pageMetaNodes].reverse()) {
          pageContent = pageContent.slice(0, node.loc.start.offset - templateStart)
            + pageContent.slice(node.loc.end.offset - templateStart)
        }

        const before = pageMetas
          ? `${pageMetas}\n`
          : ''
        const layoutTag = vapor && pageLayout
          ? this.vaporComponentName(pageLayout)
          : `layout-${pageLayout?.kebabName}-uni`
        if (vapor && pageLayout)
          usedLayouts.add(pageLayout)
        const wrapperAttrs = layoutRefProp
          ? ` ${layoutRefProp}`
          : vapor ? '' : ' '
        const wrapped = `\n${before}<${layoutTag}${wrapperAttrs}>${pageContent}</${layoutTag}>\n`
        if (templateStart === templateEnd)
          ms.appendLeft(templateStart, wrapped)
        else
          ms.overwrite(templateStart, templateEnd, wrapped)
      }
    }

    if (ms.hasChanged()) {
      if (vapor)
        this.injectLayoutImports(ms, code, sfc, [...usedLayouts], path)
      const map = ms.generateMap({
        source: path,
        file: `${path}.map`,
        includeContent: true,
      })
      return {
        code: ms.toString(),
        // magic-string's SourceMap class does not satisfy vite's map type, so
        // pass it as the JSON string vite accepts
        map: map.toString(),
      }
    }
  }

  /** Layouts answer to their camelCase name and the kebab-case form of the tag. */
  private findLayout(name: string): Layout | undefined {
    return this.layouts.find(layout => layout.name === name || layout.kebabName === name)
  }

  /** Component binding and tag name for a layout in vapor mode. */
  private vaporComponentName(layout: Layout): string {
    return `Layout${layout.pascalName}Uni`
  }

  /**
   * Import specifier from a page to a layout file.
   * Use the `@/` alias inside `UNI_INPUT_DIR`. Use a relative path in other cases.
   */
  private getLayoutImportPath(layoutPath: string, pagePath: string): string {
    const file = normalizePath(layoutPath)
    const inputDir = process.env.UNI_INPUT_DIR
    if (inputDir) {
      const root = `${normalizePath(inputDir).replace(/\/$/, '')}/`
      if (file.startsWith(root))
        return `@/${file.slice(root.length)}`
    }
    const relativePath = normalizePath(relative(dirname(pagePath), layoutPath))
    return relativePath.startsWith('.')
      ? relativePath
      : `./${relativePath}`
  }

  /**
   * Add layout component imports to the page script setup.
   * Vapor compiles components from setup bindings. A page without a script block
   * gets a new `<script setup lang="ts">` block.
   */
  private injectLayoutImports(
    ms: MagicString,
    code: string,
    sfc: SFCDescriptor,
    layouts: Layout[],
    pagePath: string,
  ): void {
    if (!layouts.length)
      return
    const declarations = layouts
      .map(layout => `import ${this.vaporComponentName(layout)} from "${this.getLayoutImportPath(layout.path, pagePath)}"`)
      .join('\n')
    const scriptSetup = sfc.scriptSetup
    if (!scriptSetup) {
      ms.prepend(`<script setup lang="ts">\n${declarations}\n</script>\n`)
      return
    }
    const start = scriptSetup.loc.start.offset
    const hasCrlf = code.startsWith('\r\n', start)
    const hasNewline = hasCrlf || code[start] === '\n'
    const insertAt = start + (hasCrlf
      ? 2
      : hasNewline ? 1 : 0)
    ms.appendLeft(insertAt, hasNewline
      ? `${declarations}\n`
      : `\n${declarations}\n`)
  }

  /**
   * Component names a layout is registered under. The kebab name is the tag
   * used in templates and on the mini program; the camelCase name is what a
   * page binds to `:name`, and H5 resolves `<component :is>` against it as-is.
   */
  private componentNames(layout: Layout): string[] {
    const kebab = `layout-${layout.kebabName}-uni`
    const camel = `layout-${layout.name}-uni`
    return camel === kebab
      ? [kebab]
      : [kebab, camel]
  }

  /** Find a static layout and warn when the layout does not exist. */
  private findStaticLayout(node: AttributeNode): Layout | undefined {
    const name = node.value?.content ?? ''
    const layout = this.findLayout(name)
    if (!layout)
      console.warn(`[vite-plugin-uni-layouts] <uh-uni-layout> uses the layout "${name}", which does not exist, so it renders nothing`)
    return layout
  }

  /**
   * Kebab component suffix for a static `name`. An unknown name keeps the raw
   * value so the tag stays where the user wrote it, with a warning instead of a
   * silent no-op.
   */
  private staticLayoutName(node: AttributeNode): string {
    const name = node.value?.content ?? ''
    return this.findStaticLayout(node)?.kebabName ?? name
  }

  async virtualModule(): Promise<string> {
    const imports: string[] = ['import { shallowRef } from \'vue\'']
    const components: string[] = []
    const _exports = this.layouts.map((v) => {
      imports.push(
        `import Layout_${v.pascalName}_Uni from "${normalizePath(v.path)}"`,
      )
      for (const name of this.componentNames(v))
        components.push(`app.component("${name}", Layout_${v.pascalName}_Uni)`)
      return `Layout_${v.pascalName}_Uni,`
    })
    return `${imports.join('\n')}
export const layouts = {
  ${_exports.join('\n')}
}
${runtimeModuleCode}export default {
  install(app) {
    ${components.join('\n')}
  }
}`
  }

  generateDynamicLayout(node: ElementNode, layoutRefProp = '', onLayout?: (layout: Layout) => void): string {
    const staticLayoutNameBind = node.props.find(
      v => v.type === 6 && v.name === 'name' && v.value?.content,
    ) as AttributeNode
    const dynamicLayoutNameBind = node.props.find(
      v => v.type === 7 && v.name === 'bind' && v.arg?.type === 4 && v.arg?.content === 'name' && v.exp?.type === 4 && v.exp.content,
    ) as DirectiveNode
    const slotsSource = node.children.map(v => v.loc.source).join('\n')
    const propsWithoutName = node.props.filter(prop => !(prop === dynamicLayoutNameBind || prop === staticLayoutNameBind))
    const nodeProps = propsWithoutName.map(v => v.loc.source)
    const structuralProps = node.props.filter(isStructuralDirective)
    const chainProps = propsWithoutName.filter(prop => !isStructuralDirective(prop)).map(v => v.loc.source)

    if (!(staticLayoutNameBind || dynamicLayoutNameBind)) {
      console.warn('[vite-plugin-uni-layouts] Dynamic layout not found name bind')
      return node.loc.source
    }

    // the page side ref lands on the tag that actually renders; the other
    // branches of the mini program chain are never mounted. A ref written on
    // `<uh-uni-layout>` itself wins, so the page keeps its own access
    const hasOwnRef = node.props.some(prop => (prop.type === 6 && prop.name === 'ref')
      || (prop.type === 7 && prop.name === 'bind' && prop.arg?.type === 4 && prop.arg.content === 'ref'))
    const refProp = hasOwnRef ? '' : layoutRefProp
    const vapor = isUniAppXVapor()
    const wrapChain = (chain: string): string => structuralProps.length
      ? `<template ${structuralProps.map(prop => prop.loc.source).join(' ')}>\n${chain}\n</template>`
      : chain

    if (vapor) {
      const props: string[] = [...nodeProps]
      if (refProp)
        props.push(refProp)
      const propsSource = props.length
        ? ` ${props.join(' ')}`
        : ''
      if (staticLayoutNameBind) {
        const layout = this.findStaticLayout(staticLayoutNameBind)
        if (!layout) {
          const name = staticLayoutNameBind.value?.content ?? ''
          return `<layout-${name}-uni${propsSource}>${slotsSource}</layout-${name}-uni>`
        }
        onLayout?.(layout)
        const tag = this.vaporComponentName(layout)
        return `<${tag}${propsSource}>${slotsSource}</${tag}>`
      }

      const chainPropsWithRef = [...chainProps]
      if (refProp)
        chainPropsWithRef.push(refProp)
      const chainPropsSource = chainPropsWithRef.length
        ? ` ${chainPropsWithRef.join(' ')}`
        : ''
      const bind = (dynamicLayoutNameBind.exp as SimpleExpressionNode).content
      const defaultSlotSource = getDefaultSlotSource(node)
      const chain = buildLayoutChain(
        this.layouts,
        bind,
        slotsSource,
        defaultSlotSource,
        chainPropsSource,
        layout => this.vaporComponentName(layout),
        onLayout,
      )
      return wrapChain(chain)
    }

    if (isMp) {
      const props: string[] = [...nodeProps]
      if (refProp)
        props.push(refProp)
      if (staticLayoutNameBind) {
        const layout = this.staticLayoutName(staticLayoutNameBind)
        return `<layout-${layout}-uni ${props.join(' ')}>${slotsSource}</layout-${layout}-uni>`
      }

      const chainPropsWithRef = [...chainProps]
      if (refProp)
        chainPropsWithRef.push(refProp)
      const bind = (dynamicLayoutNameBind.exp as SimpleExpressionNode).content
      const defaultSlotSource = getDefaultSlotSource(node)
      const chain = buildLayoutChain(
        this.layouts,
        bind,
        slotsSource,
        defaultSlotSource,
        ` ${chainPropsWithRef.join(' ')}`,
        layout => `layout-${layout.kebabName}-uni`,
      )
      return wrapChain(chain)
    }
    else {
      if (staticLayoutNameBind) {
        const props: string[] = [...nodeProps]
        if (refProp)
          props.push(refProp)
        props.push(`is="layout-${this.staticLayoutName(staticLayoutNameBind)}-uni"`)
        return `<component ${props.join(' ')}>${slotsSource}</component>`
      }

      const chainPropsWithRef = [...chainProps]
      if (refProp)
        chainPropsWithRef.push(refProp)
      const chainPropsSource = chainPropsWithRef.length
        ? ` ${chainPropsWithRef.join(' ')}`
        : ''
      const bind = escapeAttrValue((dynamicLayoutNameBind.exp as SimpleExpressionNode).content)
      const defaultSlotSource = getDefaultSlotSource(node)
      const chain = [
        `<component v-if="(${bind})"${chainPropsSource} :is="\`layout-\${${bind}}-uni\`">${slotsSource}</component>`,
        `<template v-else>${defaultSlotSource}</template>`,
      ].join('\n')
      return wrapChain(chain)
    }
  }

  async importLayoutComponents(code: string, id: string): Promise<{
    code: string
    map: string
  } | undefined> {
    if (!this.layouts.length)
      return
    // the injection point follows the uni-app main shape; without it the
    // imports below would register nothing and every page would lose its layout
    const injection = /(createApp[\s\S]*?)(return\s*\{\s*app)/
    if (!injection.test(code)) {
      console.warn(`[vite-plugin-uni-layouts] cannot find "createApp(...)" followed by "return { app }" in "${id}", so the layout components are not registered and pages render without their layout`)
      return
    }

    const ms = new MagicString(code)
    const imports: string[] = []
    const components: string[] = []
    for (const v of this.layouts) {
      imports.push(
        `import Layout_${v.pascalName}_Uni from "${normalizePath(v.path)}"`,
      )
      for (const name of this.componentNames(v))
        components.push(`app.component("${name}", Layout_${v.pascalName}_Uni);\n`)
    }
    // the leading newline keeps the first import off the last line of the file,
    // and the trailing one keeps them off anything appended later
    ms.append(`\n${imports.join('\n')}\n`)
    // a function replacement keeps `$` in a layout name literal
    ms.replace(injection, (_, before: string, after: string) => `${before}${components.join('')}${after}`)
    const map = ms.generateMap({
      source: id,
      file: `${id}.map`,
      includeContent: true,
    })
    code = ms.toString()
    return {
      code,
      map: map.toString(),
    }
  }
}

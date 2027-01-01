import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { loadPagesJson, parsePagesJson } from '../src/utils'

it('load pages', () => {
  const cwd = resolve(__dirname, 'fixtures')
  const pagesJson = loadPagesJson('src/pages.json', cwd)
  expect(pagesJson).toMatchSnapshot()
})

describe('duplicated page entries', () => {
  it('warns about duplicates and stays quiet without them', () => {
    const cwd = resolve(__dirname, 'fixtures')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubEnv('UNI_PLATFORM', 'mp-weixin')

    loadPagesJson('src/pages-duplicated.json', cwd)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('"pages/index/index"'))

    // 同一个断言在无重复的 pages.json 上必须不成立，否则它永远不会失败
    warn.mockClear()
    loadPagesJson('src/pages.json', cwd)
    expect(warn).not.toHaveBeenCalled()

    warn.mockRestore()
    vi.unstubAllEnvs()
  })
})

it('load pages reports the file path on a syntax error', () => {
  const cwd = resolve(__dirname, 'fixtures')
  expect(() => loadPagesJson('src/pages-invalid.json', cwd)).toThrow(
    /Failed to parse .*pages-invalid\.json: 未闭合的 #ifdef/,
  )
})

describe('parsePagesJson', () => {
  it('ifdef APP-PLUS', () => {
    const jsonString = `{
      "pages": [
        // #ifdef APP-PLUS
        {
          "path": "pages/index/index"
        }
        // #endif
      ]
    }`
    expect(parsePagesJson(jsonString, 'APP-PLUS')).toEqual({
      pages: [
        {
          path: 'pages/index/index',
        },
      ],
    })
    expect(parsePagesJson(jsonString, 'APP')).toEqual({
      pages: [],
    })
  })
  it('ifdef APP', () => {
    const jsonString = `{
      "pages": [
        // #ifdef APP
        {
          "path": "pages/index/index"
        }
        // #endif
      ]
    }`
    expect(parsePagesJson(jsonString, 'APP-PLUS')).toEqual({
      pages: [
        {
          path: 'pages/index/index',
        },
      ],
    })
    expect(parsePagesJson(jsonString, 'APP')).toEqual({
      pages: [
        {
          path: 'pages/index/index',
        },
      ],
    })
  })
  it('ifdef H5', () => {
    const jsonString = `{
      "pages": [
        // #ifdef H5
        {
          "path": "pages/index/index"
        }
        // #endif
      ]
    }`
    expect(parsePagesJson(jsonString, 'WEB')).toEqual({
      pages: [
        {
          path: 'pages/index/index',
        },
      ],
    })
    expect(parsePagesJson(jsonString, 'APP')).toEqual({
      pages: [],
    })
  })
  it('ifndef and ||', () => {
    const jsonString = `{
      "pages": [
        // #ifdef H5 || MP-WEIXIN
        { "path": "pages/index/index" },
        // #endif
        // #ifndef H5 || MP-WEIXIN
        { "path": "pages/index/index1" },
        // #endif
        { "path": "pages/index/shared" }
      ]
    }`
    expect(parsePagesJson(jsonString, 'WEB')).toEqual({
      pages: [
        { path: 'pages/index/index' },
        { path: 'pages/index/shared' },
      ],
    })
    expect(parsePagesJson(jsonString, 'MP-WEIXIN')).toEqual({
      pages: [
        { path: 'pages/index/index' },
        { path: 'pages/index/shared' },
      ],
    })
    expect(parsePagesJson(jsonString, 'MP-ALIPAY')).toEqual({
      pages: [
        { path: 'pages/index/index1' },
        { path: 'pages/index/shared' },
      ],
    })
  })
  it('ifdef with && and !', () => {
    const jsonString = `{
      "pages": [
        // #ifdef APP && VUE3
        { "path": "pages/app/vue3" },
        // #endif
        // #ifdef APP && !VUE3
        { "path": "pages/app/vue2" },
        // #endif
        { "path": "pages/shared" }
      ]
    }`
    expect(parsePagesJson(jsonString, 'APP-PLUS')).toEqual({
      pages: [
        { path: 'pages/app/vue3' },
        { path: 'pages/shared' },
      ],
    })
    expect(parsePagesJson(jsonString, 'H5')).toEqual({
      pages: [
        { path: 'pages/shared' },
      ],
    })
  })
  it('ifdef with else', () => {
    const jsonString = `{
      "pages": [
        // #ifdef MP-WEIXIN
        {
          "path": "pages/mp/index"
        },
        // #else
        {
          "path": "pages/web/index"
        },
        // #endif
        {
          "path": "pages/shared/index"
        }
      ]
    }`
    expect(parsePagesJson(jsonString, 'MP-WEIXIN')).toEqual({
      pages: [
        {
          path: 'pages/mp/index',
        },
        {
          path: 'pages/shared/index',
        },
      ],
    })
    expect(parsePagesJson(jsonString, 'H5')).toEqual({
      pages: [
        {
          path: 'pages/web/index',
        },
        {
          path: 'pages/shared/index',
        },
      ],
    })
  })
  it('platform name with underscores', () => {
    const jsonString = `{
      "pages": [
        // #ifdef MP_WEIXIN
        {
          "path": "pages/index/index"
        }
        // #endif
      ]
    }`
    expect(parsePagesJson(jsonString, 'MP-WEIXIN')).toEqual({
      pages: [
        {
          path: 'pages/index/index',
        },
      ],
    })
  })
  it('unbalanced ifdef throws a readable error', () => {
    const jsonString = `{
      "pages": [
        { "path": "pages/index/index" },
        // #ifdef APP-PLUS
        { "path": "pages/app/index" }
      ]
    }`
    expect(() => parsePagesJson(jsonString, 'H5')).toThrow(/未闭合的 #ifdef/)
  })
})

describe('vue version defines', () => {
  const source = `{
    "pages": [
      // #ifdef VUE3
      { "path": "pages/vue3" },
      // #endif
      // #ifdef VUE2
      { "path": "pages/vue2" },
      // #endif
      { "path": "pages/shared" }
    ]
  }`

  it('defaults to VUE3 when the flag is unset', () => {
    vi.stubEnv('UNI_USING_VUE3', undefined as unknown as string)
    expect(parsePagesJson(source, 'H5')).toEqual({
      pages: [
        { path: 'pages/vue3' },
        { path: 'pages/shared' },
      ],
    })
    vi.unstubAllEnvs()
  })

  it('injects VUE2 only when explicitly declared', () => {
    vi.stubEnv('UNI_USING_VUE3', 'false')
    expect(parsePagesJson(source, 'H5')).toEqual({
      pages: [
        { path: 'pages/vue2' },
        { path: 'pages/shared' },
      ],
    })
    vi.unstubAllEnvs()
  })

  it('keeps VUE3 for an explicit true', () => {
    vi.stubEnv('UNI_USING_VUE3', 'true')
    expect(parsePagesJson(source, 'H5')).toEqual({
      pages: [
        { path: 'pages/vue3' },
        { path: 'pages/shared' },
      ],
    })
    vi.unstubAllEnvs()
  })
})

describe('nested conditions and subpackages', () => {
  it('merges nested ifdef conditions with logical AND', () => {
    const source = `{
      "pages": [
        // #ifdef H5
        // #ifdef VUE3
        { "path": "pages/h5-vue3" },
        // #endif
        // #endif
        { "path": "pages/shared" }
      ]
    }`
    expect(parsePagesJson(source, 'MP-WEIXIN')).toEqual({
      pages: [
        { path: 'pages/shared' },
      ],
    })
    expect(parsePagesJson(source, 'H5')).toEqual({
      pages: [
        { path: 'pages/h5-vue3' },
        { path: 'pages/shared' },
      ],
    })
  })

  it('loads lowercase subpackages entries identically to subPackages', () => {
    const dir = mkdtempSync(join(tmpdir(), 'uni-layouts-subpackages-'))
    try {
      writeFileSync(join(dir, 'pages.json'), JSON.stringify({
        pages: [
          { path: 'pages/index/index' },
        ],
        subpackages: [
          {
            root: 'pages-sub',
            pages: [
              { path: 'detail/index', layout: 'posts' },
            ],
          },
        ],
      }))
      expect(loadPagesJson('pages.json', dir)).toEqual([
        { path: 'pages/index/index' },
        { path: 'pages-sub/detail/index', layout: 'posts' },
      ])
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

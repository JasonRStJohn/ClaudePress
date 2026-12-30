import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const hook = readFileSync(new URL('../backend/pb_hooks/revalidate.pb.js', import.meta.url), 'utf8')

function loadHooks(extraCollections = '') {
  const callbacks: Record<string, (event: unknown) => void> = {}
  const send = vi.fn(() => ({ statusCode: 200 }))
  const error = vi.fn()
  runInNewContext(hook, {
    onRecordAfterCreateSuccess: (fn: typeof callbacks.create) => { callbacks.create = fn },
    onRecordAfterUpdateSuccess: (fn: typeof callbacks.update) => { callbacks.update = fn },
    onRecordAfterDeleteSuccess: (fn: typeof callbacks.delete) => { callbacks.delete = fn },
    $os: { getenv: (key: string) => ({
      NUXT_REVALIDATE_URL: 'http://frontend/api/revalidate',
      NUXT_REVALIDATE_SECRET: 'fixture',
      NUXT_REVALIDATE_COLLECTIONS: extraCollections,
    }[key]) },
    $http: { send },
    console: { error },
  })
  return { callbacks, send, error }
}

describe('PocketBase revalidation', () => {
  it.each(['create', 'update', 'delete'])('reads collection() on %s', action => {
    const { callbacks, send } = loadHooks()
    const next = vi.fn()
    callbacks[action]({ record: { collection: () => ({ name: 'pages' }) }, next })
    expect(next).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      method: 'POST', body: JSON.stringify({ secret: 'fixture', paths: ['/'] }),
    }))
  })

  it.each(['create', 'update', 'delete'])('revalidates site collections on %s', action => {
    const { callbacks, send } = loadHooks('home_content, services,work')
    for (const name of ['home_content', 'services', 'work']) {
      callbacks[action]({ record: { collection: () => ({ name }) }, next: vi.fn() })
    }
    expect(send).toHaveBeenCalledTimes(3)
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      body: JSON.stringify({ secret: 'fixture', paths: ['*'] }),
    }))
  })

  it('requires an exact opt-in and preserves built-in paths', () => {
    const event = (name: string) => ({ record: { collection: () => ({ name }) }, next: vi.fn() })
    const defaults = loadHooks()
    defaults.callbacks.update(event('work'))
    expect(defaults.send).not.toHaveBeenCalled()
    const { callbacks, send } = loadHooks('work, pages')
    callbacks.update(event('worker'))
    callbacks.update(event('pages'))
    expect(send).toHaveBeenCalledOnce()
    expect(send).toHaveBeenCalledWith(expect.objectContaining({
      body: JSON.stringify({ secret: 'fixture', paths: ['/'] }),
    }))
  })

  it('ignores unrelated collections', () => {
    const { callbacks, send } = loadHooks()
    const next = vi.fn()
    callbacks.update({ record: { collection: () => ({ name: 'users' }) }, next })
    expect(send).not.toHaveBeenCalled()
    expect(next).toHaveBeenCalledOnce()
  })

  it('reports rejected webhooks without interrupting the save', () => {
    const { callbacks, send, error } = loadHooks()
    send.mockReturnValue({ statusCode: 401 })
    const next = vi.fn()
    callbacks.update({ record: { collection: () => ({ name: 'settings' }) }, next })
    expect(error).toHaveBeenCalledWith('[revalidate] HTTP', 401)
    expect(next).toHaveBeenCalledOnce()
  })
})

async function setup(body: unknown, configured = '') {
  const removeItem = vi.fn()
  const getKeys = vi.fn(async () => ['nitro:routes:_:index.abc.json', 'nitro:routes:_:sitemapxml.def.json'])
  vi.stubGlobal('defineEventHandler', (fn: unknown) => fn)
  vi.stubGlobal('useRuntimeConfig', () => ({ revalidateSecret: configured }))
  vi.stubGlobal('createError', (error: unknown) => error)
  vi.stubGlobal('readBody', async () => body)
  vi.stubGlobal('useStorage', () => ({ getKeys, removeItem }))
  const { default: handler } = await import('../server/api/revalidate.post')
  return { call: () => handler({} as never), getKeys, removeItem }
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('route response eviction', () => {
  it.each([['/'], ['*']])('clears hashed route keys for %s with the Compose secret', async path => {
    vi.stubEnv('REVALIDATE_SECRET', 'legacy')
    const { call, getKeys, removeItem } = await setup({ secret: 'legacy', paths: [path] })
    expect(await call()).toMatchObject({ ok: true, revalidated: 2 })
    expect(getKeys).toHaveBeenCalledWith('nitro:routes')
    expect(removeItem).toHaveBeenCalledTimes(2)
  })

  it('prefers the Nuxt override and rejects a mismatched secret before storage access', async () => {
    vi.stubEnv('REVALIDATE_SECRET', 'legacy')
    const { call, getKeys } = await setup({ secret: 'legacy', paths: ['*'] }, 'override')
    await expect(call()).rejects.toMatchObject({ statusCode: 401 })
    expect(getKeys).not.toHaveBeenCalled()
  })

  it('fails closed when unconfigured', async () => {
    vi.stubEnv('REVALIDATE_SECRET', '')
    const { call, getKeys } = await setup({ paths: ['*'] })
    await expect(call()).rejects.toMatchObject({ statusCode: 500 })
    expect(getKeys).not.toHaveBeenCalled()
  })

  it('does nothing for an empty path list', async () => {
    const { call, getKeys } = await setup({ secret: 'test', paths: [] }, 'test')
    expect(await call()).toMatchObject({ revalidated: 0 })
    expect(getKeys).not.toHaveBeenCalled()
  })
})

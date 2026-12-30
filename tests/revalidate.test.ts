import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'

const hook = readFileSync(new URL('../backend/pb_hooks/revalidate.pb.js', import.meta.url), 'utf8')

function loadHooks() {
  const callbacks: Record<string, (event: unknown) => void> = {}
  const send = vi.fn(() => ({ statusCode: 200 }))
  const error = vi.fn()
  runInNewContext(hook, {
    onRecordAfterCreateSuccess: (fn: typeof callbacks.create) => { callbacks.create = fn },
    onRecordAfterUpdateSuccess: (fn: typeof callbacks.update) => { callbacks.update = fn },
    onRecordAfterDeleteSuccess: (fn: typeof callbacks.delete) => { callbacks.delete = fn },
    $os: { getenv: (key: string) => key.endsWith('_URL') ? 'http://frontend/api/revalidate' : 'fixture' },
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

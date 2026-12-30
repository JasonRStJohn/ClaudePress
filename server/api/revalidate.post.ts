// PocketBase sends a private webhook after a content mutation. Consumer
// Compose files use REVALIDATE_SECRET, while Nuxt uses NUXT_REVALIDATE_SECRET.
export default defineEventHandler(async (event) => {
  const secret = useRuntimeConfig(event).revalidateSecret || process.env.REVALIDATE_SECRET
  if (!secret) {
    throw createError({ statusCode: 500, statusMessage: 'REVALIDATE_SECRET not configured' })
  }
  const body = await readBody<{ secret?: string; paths?: string[] }>(event)
  if (!body?.secret || body.secret !== secret) {
    throw createError({ statusCode: 401, statusMessage: 'Unauthorized' })
  }

  const paths = body.paths ?? []
  if (!Array.isArray(paths) || paths.some(path => typeof path !== 'string' || !(path === '*' || path.startsWith('/')))) {
    throw createError({ statusCode: 400, statusMessage: 'Invalid revalidation paths' })
  }
  if (!paths.length) return { ok: true, revalidated: 0 }

  // Nitro hashes route URLs. A path substring cannot reliably identify a
  // route, its query variants, or derived content such as the sitemap.
  // Clear this site's route responses only. Preserve unrelated function data.
  const storage = useStorage('cache')
  const keys = await storage.getKeys('nitro:routes')
  await Promise.all(keys.map(key => storage.removeItem(key)))
  return { ok: true, revalidated: keys.length, paths, scope: 'routes' }
})

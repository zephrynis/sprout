/**
 * Keeps the app's own files, so that Sprout opens without a connection. What it shows then is the copy that
 * src/lib/sync saves: nothing from the API passes through here. The build puts VERSION, ENTRY and FILES above this.
 */
const CACHE = `sprout.${VERSION}`
/** With a bad connection, a page from the last visit is better than none. */
const PATIENCE = 3000

self.addEventListener('install', (event) => event.waitUntil(keepFiles()))
self.addEventListener('activate', (event) => event.waitUntil(dropOldFiles()))
self.addEventListener('fetch', (event) => {
  const { request } = event
  const { origin, pathname } = new URL(request.url)
  if (request.method !== 'GET' || origin !== self.location.origin || /^\/(api|\.well-known)\//.test(pathname)) return
  if (request.mode === 'navigate') event.respondWith(openPage(request))
  else if (pathname.startsWith('/assets/') || FILES.includes(pathname)) event.respondWith(findFile(request))
})

async function keepFiles() {
  // After going back to an earlier version, its files are the newest again.
  await caches.delete(CACHE)
  const cache = await caches.open(CACHE)
  try {
    await Promise.all(FILES.map(async (file) => cache.put(file, await download(file))))
  } catch (error) {
    await caches.delete(CACHE)
    throw error
  }
  await self.skipWaiting()
}

/** Fails rather than keep something else: a page to sign in to a proxy, or what a server that is still being updated has. */
async function download(file) {
  const response = await fetch(file, { cache: file.startsWith('/assets/') ? 'default' : 'no-cache' })
  const isPage = response.headers.get('Content-Type')?.startsWith('text/html') ?? false
  const isRight = file === '/' ? (await response.clone().text()).includes(ENTRY) : !isPage
  if (!response.ok || !isRight) throw new Error(`${file} is not from this version`)
  return response
}

/** Tabs that are still open may need files of the version before. */
async function dropOldFiles() {
  const others = (await caches.keys()).filter((name) => name !== CACHE)
  await Promise.all(others.slice(0, -1).map((name) => caches.delete(name)))
}

async function openPage(request) {
  const answer = fetch(request)
  try {
    const response = await Promise.race([answer, new Promise((resolve) => setTimeout(resolve, PATIENCE))])
    // From a proxy. Firefox only asks for the password when it opens the page without a worker.
    if (response?.status === 401) {
      await self.registration.unregister()
      return Response.redirect(request.url)
    }
    // Some proxies answer 404 while Sprout is away. Sprout itself has a page for every address.
    if (response && response.status !== 404 && response.status < 500) return response
  } catch {
    // No connection.
  }
  return (await caches.match('/', { cacheName: CACHE, ignoreVary: true })) ?? answer
}

/** Some servers send `Vary: Origin`, and scripts are asked for with another one than here. */
const findFile = async (request) =>
  (await caches.match(request, { cacheName: CACHE, ignoreVary: true })) ?? (await caches.match(request, { ignoreVary: true })) ?? fetch(request)

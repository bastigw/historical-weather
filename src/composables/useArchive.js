import { ref, shallowRef } from 'vue'
import {
  archiveRange,
  fetchArchive,
  mergeArchive,
  missingRange,
  normalizeArchive,
  hasUsableData,
} from '../lib/openmeteo.js'
import { cacheKey, readArchive, writeArchive, isStale } from '../lib/cache.js'

/** Downloads under way, so asking for the same place twice costs one request. */
const inFlight = new Map()

/**
 * The archive for a location, spending as little API quota as possible: a
 * recent copy costs nothing, a stale one only the days it is missing. Whatever
 * is downloaded is saved, even if nobody is waiting for it any more.
 */
async function download(location, key) {
  const range = archiveRange()
  const cached = await readArchive(key)
  if (cached && !isStale(cached)) return { json: cached.json, fromCache: true }

  try {
    const wanted = cached ? missingRange(cached.json, range) : range
    const fresh = await fetchArchive({ ...location, ...wanted })
    const json = cached ? mergeArchive(cached.json, fresh, range) : fresh
    await writeArchive(key, json)
    return { json, fromCache: false }
  } catch (networkError) {
    // Offline with a stale copy is far better than nothing.
    if (cached) return { json: cached.json, fromCache: true }
    throw networkError
  }
}

function getArchive(location) {
  const key = cacheKey(location)
  if (!inFlight.has(key)) {
    inFlight.set(key, download(location, key).finally(() => inFlight.delete(key)))
  }
  return inFlight.get(key)
}

/** Which of Open-Meteo's limits ran out, or a generic failure. */
function errorCode(error) {
  if (error.status !== 429) return 'generic'
  if (/hourly/i.test(error.message)) return 'limit-hour'
  if (/daily/i.test(error.message)) return 'limit-day'
  return 'limit-minute'
}

/**
 * Loads the 20-year archive for a location, preferring the IndexedDB copy.
 *
 * At most one network request per location: everything the UI does afterwards
 * is computed locally from `data`.
 */
export function useArchive() {
  // shallowRef: the dataset holds typed arrays and a Map, which must not be
  // walked by Vue's deep reactivity.
  const data = shallowRef(null)
  const loading = ref(false)
  const error = ref(null)
  const fromCache = ref(false)

  let requestId = 0

  async function load(location) {
    const id = ++requestId
    loading.value = true
    error.value = null
    fromCache.value = false

    try {
      const result = await getArchive(location)
      if (id !== requestId) return

      const normalized = normalizeArchive(result.json)
      if (!hasUsableData(normalized)) {
        error.value = 'no-land'
        data.value = null
        return
      }

      data.value = normalized
      fromCache.value = result.fromCache
    } catch (caught) {
      if (id !== requestId) return
      console.error('Archive load failed', caught)
      error.value = errorCode(caught)
      data.value = null
    } finally {
      if (id === requestId) loading.value = false
    }
  }

  return { data, loading, error, fromCache, load }
}

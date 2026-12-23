// Exercises the IndexedDB cache with a real (in-memory) implementation, so the
// "one request per location, then offline" promise is actually tested.
import 'fake-indexeddb/auto'
import { describe, it, expect, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { clear, set, keys } from 'idb-keyval'
import { cacheKey, isStale } from '../src/lib/cache.js'
import { useArchive } from '../src/composables/useArchive.js'
import { archiveRange } from '../src/lib/openmeteo.js'

const fixture = JSON.parse(readFileSync('test/fixtures/trieste-20y.json', 'utf8'))
const TRIESTE = { latitude: 45.64953, longitude: 13.77678 }

function mockFetch(calls, { fail = false } = {}) {
  global.fetch = vi.fn(async (url) => {
    calls.push(String(url))
    if (fail) throw new TypeError('Failed to fetch')
    return { ok: true, json: async () => fixture }
  })
}

describe('cacheKey', () => {
  it('rounds to the reanalysis grid so nearby points share a cache entry', () => {
    const range = archiveRange()
    expect(cacheKey({ latitude: 45.649, longitude: 13.776 }, range)).toBe(
      cacheKey({ latitude: 45.652, longitude: 13.778 }, range),
    )
  })

  it('separates locations that are genuinely apart', () => {
    const range = archiveRange()
    expect(cacheKey({ latitude: 45.65, longitude: 13.78 }, range)).not.toBe(
      cacheKey({ latitude: 48.14, longitude: 11.58 }, range),
    )
  })
})

describe('isStale', () => {
  it('treats a missing entry as stale', () => {
    expect(isStale(null)).toBe(true)
  })

  it('keeps a recent entry and expires an old one', () => {
    expect(isStale({ fetchedAt: Date.now() })).toBe(false)
    expect(isStale({ fetchedAt: Date.now() - 40 * 86_400_000 })).toBe(true)
  })
})

describe('useArchive with a real store', () => {
  beforeEach(async () => {
    await clear()
    localStorage.clear()
  })

  it('fetches once, then serves the same location from the cache', async () => {
    const calls = []
    mockFetch(calls)

    const first = useArchive()
    await first.load(TRIESTE)
    expect(calls).toHaveLength(1)
    expect(first.data.value.dates.length).toBe(fixture.daily.time.length)
    expect(first.fromCache.value).toBe(false)

    // A fresh composable stands in for a later visit or a page reload.
    const second = useArchive()
    await second.load(TRIESTE)
    expect(calls).toHaveLength(1)
    expect(second.fromCache.value).toBe(true)
    expect(second.data.value.latitude).toBe(fixture.latitude)
  })

  it('falls back to the cached copy when the network is gone', async () => {
    const calls = []
    mockFetch(calls)
    await useArchive().load(TRIESTE)

    // Age the entry so the loader is obliged to try the network first.
    const key = cacheKey(TRIESTE, archiveRange())
    await set(key, { json: fixture, fetchedAt: Date.now() - 40 * 86_400_000 })

    mockFetch(calls, { fail: true })
    const offline = useArchive()
    await offline.load(TRIESTE)

    expect(offline.error.value).toBeNull()
    expect(offline.data.value).not.toBeNull()
    expect(offline.fromCache.value).toBe(true)
  })

  it('reports an error when there is neither network nor cache', async () => {
    const calls = []
    mockFetch(calls, { fail: true })

    const loader = useArchive()
    await loader.load({ latitude: 60.17, longitude: 24.94 })

    expect(loader.error.value).toBe('generic')
    expect(loader.data.value).toBeNull()
    expect(loader.loading.value).toBe(false)
  })
})

describe('spending as little API quota as possible', () => {
  beforeEach(async () => {
    await clear()
    localStorage.clear()
  })

  const DAY = 86_400_000
  const iso = (ms) => new Date(ms).toISOString().slice(0, 10)

  /** A response covering exactly the dates asked for in the URL. */
  function answer(url, value = 1) {
    const params = new URL(url).searchParams
    const time = []
    const end = Date.parse(params.get('end_date'))
    for (let d = Date.parse(params.get('start_date')); d <= end; d += DAY) time.push(iso(d))
    const daily = { time }
    for (const name of params.get('daily').split(',')) daily[name] = time.map(() => value)
    return { ok: true, json: async () => ({ latitude: 1, longitude: 2, daily }) }
  }

  const serve = (calls, value) =>
    (global.fetch = vi.fn(async (url) => {
      calls.push(new URL(url).searchParams)
      return answer(url, value)
    }))

  /** Stores an old download that stops `behind` days before today's end date. */
  async function seed(behind, key = cacheKey(TRIESTE)) {
    const { startDate, endDate } = archiveRange()
    const oldEnd = iso(Date.parse(endDate) - behind * DAY)
    const url = `https://x.test/?start_date=${startDate}&end_date=${oldEnd}&daily=temperature_2m_max`
    await set(key, { json: await answer(url, 5).json(), fetchedAt: Date.now() - 40 * DAY })
    return oldEnd
  }

  it('asks only for the days missing from a stale copy', async () => {
    const oldEnd = await seed(40)
    const calls = []
    serve(calls, 7)

    const loader = useArchive()
    await loader.load(TRIESTE)

    expect(calls).toHaveLength(1)
    // 14 days of overlap, so late revisions of recent days are picked up.
    expect(calls[0].get('start_date')).toBe(iso(Date.parse(oldEnd) - 13 * DAY))
    const { startDate, endDate } = archiveRange()
    const data = loader.data.value
    expect(data.firstDate).toBe(startDate)
    expect(data.lastDate).toBe(endDate)
    expect(data.dates.length).toBe((Date.parse(endDate) - Date.parse(startDate)) / DAY + 1)
    expect(data.columns.tmax[0]).toBe(5)
    expect(data.columns.tmax.at(-1)).toBe(7)
  })

  it('reuses a copy stored under the old key that included the start date', async () => {
    await seed(40, `${cacheKey(TRIESTE)}:2005-01-01`)
    const calls = []
    serve(calls)
    await useArchive().load(TRIESTE)

    expect(calls).toHaveLength(1)
    expect(calls[0].get('start_date')).not.toBe(archiveRange().startDate)
    expect(await keys()).toEqual([cacheKey(TRIESTE)])
  })

  it('shares one download between identical requests in flight', async () => {
    const calls = []
    serve(calls)
    const loader = useArchive()
    await Promise.all([loader.load(TRIESTE), loader.load(TRIESTE)])
    expect(calls).toHaveLength(1)
    expect(loader.data.value).not.toBeNull()
  })

  it('saves a download even if another place was picked meanwhile', async () => {
    const calls = []
    serve(calls)
    const loader = useArchive()
    await Promise.all([loader.load(TRIESTE), loader.load({ latitude: 48.14, longitude: 11.58 })])
    await loader.load(TRIESTE)
    expect(calls).toHaveLength(2)
  })

  it('remembers that a point has no land data', async () => {
    const calls = []
    serve(calls, null)
    const loader = useArchive()
    await loader.load(TRIESTE)
    await loader.load(TRIESTE)
    expect(loader.error.value).toBe('no-land')
    expect(calls).toHaveLength(1)
  })

  it.each([
    ['Minutely API request limit exceeded.', 'limit-minute'],
    ['Hourly API request limit exceeded.', 'limit-hour'],
    ['Daily API request limit exceeded.', 'limit-day'],
  ])('says which limit ran out: %s', async (reason, expected) => {
    global.fetch = vi.fn(async () => ({ ok: false, status: 429, json: async () => ({ reason }) }))
    const loader = useArchive()
    await loader.load(TRIESTE)
    expect(loader.error.value).toBe(expected)
  })
})

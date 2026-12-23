import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { trackedFetch, archiveWeight } from '../src/lib/telemetry.js'
import { DAILY_VARIABLES, archiveRange } from '../src/lib/openmeteo.js'

describe('trackedFetch', () => {
  let track
  beforeEach(() => {
    track = vi.fn()
    window.umami = { track }
  })
  afterEach(() => delete window.umami)

  it('counts a successful call', async () => {
    global.fetch = vi.fn(async () => new Response('{}', { status: 200 }))
    await trackedFetch('archive', 'https://x.test', {}, { weight: 5 })
    expect(track.mock.calls).toEqual([['open_meteo_call', { api: 'archive', status: 200, weight: 5 }]])
  })

  it('reports status and reason of a failed call and leaves the body readable', async () => {
    global.fetch = vi.fn(async () => new Response('{"reason":"Minutely limit"}', { status: 429 }))
    const res = await trackedFetch('archive', 'https://x.test')
    expect(await res.json()).toEqual({ reason: 'Minutely limit' })
    expect(track).toHaveBeenCalledWith('api_error', { api: 'archive', status: 429, reason: 'Minutely limit' })
  })

  it('reports network errors and rethrows them', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('Failed to fetch') })
    await expect(trackedFetch('geocoding', 'https://x.test')).rejects.toThrow('Failed to fetch')
    expect(track).toHaveBeenCalledWith('api_error', { api: 'geocoding', status: 0, reason: 'Failed to fetch' })
  })

  it('does not report an aborted search as an error', async () => {
    global.fetch = vi.fn(async () => { throw new DOMException('aborted', 'AbortError') })
    await expect(trackedFetch('geocoding', 'https://x.test')).rejects.toThrow()
    expect(track.mock.calls.map((c) => c[0])).toEqual(['open_meteo_call'])
  })
})

describe('request weight', () => {
  it('keeps one archive load well under the 600 per minute limit', () => {
    const range = archiveRange(new Date('2026-12-31T00:00:00Z'))
    expect(archiveWeight({ ...range, variables: DAILY_VARIABLES.length })).toBeLessThan(450)
  })
})

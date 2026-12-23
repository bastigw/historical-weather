import { describe, it, expect, vi, beforeEach } from 'vitest'
import { ownerTag } from '../src/lib/telemetry.js'

const server = (owner) => vi.fn(async () => new Response(JSON.stringify({ owner }), { status: 200 }))

describe('ownerTag', () => {
  beforeEach(() => {
    localStorage.clear()
    window.history.replaceState(null, '', '/')
  })

  it('remembers a device the server sees on the home connection', async () => {
    global.fetch = server(true)
    expect(await ownerTag()).toBe('owner')
    global.fetch = server(false)
    expect(await ownerTag()).toBe('owner')
    expect(global.fetch).not.toHaveBeenCalled()
  })

  it('stores nothing for visitors', async () => {
    global.fetch = server(false)
    expect(await ownerTag()).toBe('visitor')
    expect(localStorage.getItem('owner')).toBeNull()
  })

  it('stays off after ?owner=0, even at home', async () => {
    global.fetch = server(true)
    window.history.replaceState(null, '', '/?owner=0')
    expect(await ownerTag()).toBe('visitor')
    expect(await ownerTag()).toBe('visitor')
    expect(window.location.search).toBe('')
  })

  it('treats a failing check as visitor', async () => {
    global.fetch = vi.fn(async () => { throw new TypeError('offline') })
    expect(await ownerTag()).toBe('visitor')
  })
})

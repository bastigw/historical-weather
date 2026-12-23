/**
 * Cookie-free telemetry to the homeserver's own Umami, served from this site under /_u/.
 * Sends page views and, per Open-Meteo request, status and reason. Never the place or search text.
 *
 * A browser used once on the home connection counts as your own. ?owner=1 sets that by hand,
 * ?owner=0 turns it off. That flag is the only thing stored, and never for other visitors.
 */
const WEBSITE_ID = '070f4951-0a9e-4069-9042-54330f4326d8'
const HOSTS = /(\.sbauer\.eu|\.cam|\.home\.arpa)$/

let queue = []

function send(name, data) {
  if (window.umami) window.umami.track(name, data)
  else if (queue.length < 50) queue.push([name, data])
}

/**
 * 'owner' or 'visitor'. A browser seen once on the home connection (the server answers that at
 * /_u/me) is remembered as the owner's. Visitors get nothing stored.
 */
export async function ownerTag() {
  try {
    const url = new URL(window.location.href)
    const flag = url.searchParams.get('owner')
    if (flag !== null) {
      localStorage.setItem('owner', flag === '0' ? '0' : '1')
      url.searchParams.delete('owner')
      window.history.replaceState(null, '', url)
    }
    let stored = localStorage.getItem('owner')
    if (stored === null) {
      const response = await fetch('/_u/me', { cache: 'no-store', signal: AbortSignal.timeout(2000) })
      if (response.ok && (await response.json()).owner) {
        localStorage.setItem('owner', (stored = '1'))
      }
    }
    return stored === '1' ? 'owner' : 'visitor'
  } catch {
    return 'visitor'
  }
}

export async function initTelemetry() {
  if (!HOSTS.test(window.location.hostname)) return
  const tag = await ownerTag()
  const script = document.createElement('script')
  script.defer = true
  script.src = '/_u/script.js'
  script.dataset.websiteId = WEBSITE_ID
  script.dataset.hostUrl = `${window.location.origin}/_u`
  script.dataset.excludeSearch = 'true'
  script.dataset.tag = tag
  script.onload = () => {
    for (const [name, data] of queue) window.umami?.track(name, data)
    queue = []
  }
  document.head.appendChild(script)
}

/** How many calls Open-Meteo counts one daily-data request as (free limit: 600 a minute). */
export function archiveWeight({ startDate, endDate, variables }) {
  const days = (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1
  const perTen = variables / 10
  return Math.round(Math.max(1, perTen, (days / 14) * perTen))
}

/** `fetch` that counts every Open-Meteo request and reports the failed ones. */
export async function trackedFetch(api, url, options, extra = {}) {
  let response
  try {
    response = await fetch(url, options)
  } catch (error) {
    const aborted = error?.name === 'AbortError'
    send('open_meteo_call', { api, status: aborted ? 'aborted' : 0, ...extra })
    if (!aborted) send('api_error', { api, status: 0, reason: String(error?.message ?? error) })
    throw error
  }
  send('open_meteo_call', { api, status: response.status, ...extra })
  if (!response.ok) {
    const body = await response.clone().json().catch(() => null)
    send('api_error', { api, status: response.status, reason: body?.reason || response.statusText })
  }
  return response
}

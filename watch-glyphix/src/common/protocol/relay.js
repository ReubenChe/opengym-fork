// The server side of the existing openGym watch relay. `http` is @system.fetch.fetch or a test
// stand-in. Glyphix uses `header` and `code`; the browser-style names do not apply.

export function cleanServer (v) {
  let s = typeof v === 'string' ? v.trim() : ''
  if (!s) return ''
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s
  s = s.replace(/\/+$/, '')
  return /^https?:\/\/[^\s/?#]+(\/[^\s?#]*)?$/i.test(s) ? s : ''
}

export const redeemUrl = server => cleanServer(server) + '/api/watch/redeem'
export const boxUrl = server => cleanServer(server) + '/api/watch/box'

export function cleanCode (v) {
  return typeof v === 'string' ? v.trim().toUpperCase() : ''
}

function responseBody (response) {
  const data = response && response.data
  if (data && typeof data === 'object') return data
  if (typeof data !== 'string' || !data) return null
  try {
    const parsed = JSON.parse(data)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch (e) {
    return null
  }
}

export async function redeemWatch ({ http, server, code, name = 'Glyphix watch', timeout = 15000 }) {
  const base = cleanServer(server)
  const pairCode = cleanCode(code)
  if (!base) return { ok: false, kind: 'server' }
  if (!pairCode) return { ok: false, kind: 'code' }
  try {
    const response = await http({
      url: redeemUrl(base),
      method: 'POST',
      header: { 'Content-Type': 'application/json' },
      data: JSON.stringify({ code: pairCode, name }),
      responseType: 'json',
      timeout,
    })
    const body = responseBody(response)
    if (!response || response.code !== 200 || !body || !body.token) {
      return { ok: false, kind: 'refused', status: response && response.code }
    }
    return {
      ok: true,
      pair: {
        server: base,
        token: String(body.token),
        id: body.id == null ? null : String(body.id),
        name: typeof body.name === 'string' ? body.name : '',
      },
    }
  } catch (e) {
    return { ok: false, kind: 'away' }
  }
}

export async function syncWatch ({ http, pair, events, timeout = 15000 }) {
  if (!pair || !pair.server || !pair.token) return { ok: false, kind: 'unpaired' }
  try {
    const response = await http({
      url: boxUrl(pair.server),
      method: 'POST',
      header: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + pair.token,
      },
      data: JSON.stringify({ events: Array.isArray(events) ? events.slice(0, 50) : [] }),
      responseType: 'json',
      timeout,
    })
    if (!response) return { ok: false, kind: 'away' }
    if (response.code === 401) return { ok: false, kind: 'unpaired', status: 401 }
    if (response.code !== 200) return { ok: false, kind: 'away', status: response.code }
    const body = responseBody(response)
    if (!body) return { ok: false, kind: 'bad-response', status: response.code }
    return {
      ok: true,
      accepted: Array.isArray(body.accepted) ? body.accepted.filter(x => typeof x === 'string') : [],
      json: typeof body.json === 'string' ? body.json : null,
      at: Number(body.at) || 0,
    }
  } catch (e) {
    return { ok: false, kind: 'away' }
  }
}

/** Keep five minutes of samples and use the smallest: network delay only increases the estimate. */
export function noteClockSample (samples, watchNow, phoneNow) {
  const list = Array.isArray(samples) ? samples.slice() : []
  if (!Number.isFinite(watchNow) || !Number.isFinite(phoneNow) || phoneNow <= 0) return list
  const off = watchNow - phoneNow
  if (Math.abs(off) > 12 * 3600 * 1000) return list
  list.push({ at: watchNow, off })
  const cutoff = watchNow - 5 * 60 * 1000
  return list.filter(x => x && Number.isFinite(x.at) && Number.isFinite(x.off) && x.at >= cutoff).slice(-8)
}

export function clockOffset (samples) {
  if (!Array.isArray(samples) || !samples.length) return 0
  return samples.reduce((min, x) => Math.min(min, x.off), samples[0].off)
}

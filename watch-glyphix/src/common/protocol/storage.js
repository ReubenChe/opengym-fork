// @system.storage keeps JSON values. The read path tolerates old firmware that returns the literal
// string "undefined" for a missing key, plus malformed data left by an interrupted write.

export const KEYS = {
  pair: 'og_pair',
  state: 'og_state',
  outbox: 'og_outbox',
  meta: 'og_meta',
  prefs: 'og_prefs',
}

function missing (raw) {
  return raw === undefined || raw === null || raw === '' || raw === 'undefined'
}

export function readJson (storage, key, fallback) {
  try {
    const raw = storage.get(key)
    if (missing(raw)) return fallback
    if (typeof raw === 'object') return raw
    return JSON.parse(raw)
  } catch (e) {
    return fallback
  }
}

export function writeJson (storage, key, value) {
  try {
    storage.set(key, JSON.stringify(value))
    return true
  } catch (e) {
    return false
  }
}

export function removeKey (storage, key) {
  try {
    storage.delete(key)
    return true
  } catch (e) {
    try {
      storage.delete({ key })
      return true
    } catch (e2) {
      return false
    }
  }
}

export function createInstallationId (rand = Math.random) {
  return Math.floor(rand() * 2176782336).toString(36)
}

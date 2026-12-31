import * as C from './session.js'
import { KEYS, createInstallationId, readJson, removeKey, writeJson } from './storage.js'
import { cleanServer, clockOffset, noteClockSample, syncWatch } from './relay.js'

function defaults (raw) {
  const id = createInstallationId()
  if (!raw || typeof raw !== 'object') return { eventSeq: 0, installationId: id, clocks: [] }
  return {
    eventSeq: Math.max(0, Math.floor(Number(raw.eventSeq) || 0)),
    installationId: typeof raw.installationId === 'string' && raw.installationId ? raw.installationId : id,
    clocks: Array.isArray(raw.clocks) ? raw.clocks : [],
  }
}

export function createStore (storage) {
  let state = C.stateOf(readJson(storage, KEYS.state, null))
  const loadedOutbox = readJson(storage, KEYS.outbox, [])
  let outbox = Array.isArray(loadedOutbox) ? loadedOutbox.filter(e => e && typeof e.id === 'string') : []
  let meta = defaults(readJson(storage, KEYS.meta, null))
  let pair = readJson(storage, KEYS.pair, null)
  if (pair && (!pair.server || typeof pair.token !== 'string')) pair = null
  let prefs = readJson(storage, KEYS.prefs, { haptics: true })
  if (!prefs || typeof prefs !== 'object') prefs = { haptics: true }

  const saveMeta = () => writeJson(storage, KEYS.meta, meta)
  saveMeta()

  return {
    get state () { return state },
    get outbox () { return outbox },
    get meta () { return meta },
    get pair () { return pair },
    get prefs () { return prefs },
    get off () { return clockOffset(meta.clocks) },
    full () { return outbox.length >= C.OUTBOX_MAX },
    commit (next, ev = null) {
      if (ev && outbox.length >= C.OUTBOX_MAX) return false
      if (ev) {
        const fullEvent = { ...ev, seq: meta.eventSeq + 1, off: this.off }
        const nextOutbox = C.enqueue(outbox, fullEvent)
        if (nextOutbox === outbox) return false
        const savedOutbox = writeJson(storage, KEYS.outbox, nextOutbox)
        // The event is the last copy until the phone accepts it. Save it before the local state:
        // a crash between the two writes must never leave a visibly completed set with no event.
        if (!savedOutbox) return false
        outbox = nextOutbox
        meta = { ...meta, eventSeq: fullEvent.seq }
        saveMeta()
      }
      const savedState = writeJson(storage, KEYS.state, next)
      if (!savedState) return false
      state = next
      return savedState
    },
    settle (accepted) {
      const next = C.settle(outbox, accepted)
      if (next.length === outbox.length) return
      if (writeJson(storage, KEYS.outbox, next)) outbox = next
    },
    setPair (next) {
      if (next) {
        const normalized = {
          server: cleanServer(next.server),
          token: String(next.token || ''),
          id: next.id == null ? null : String(next.id),
          name: String(next.name || ''),
        }
        if (!normalized.server || !normalized.token) return false
        if (!writeJson(storage, KEYS.pair, normalized)) return false
        pair = normalized
      } else {
        removeKey(storage, KEYS.pair)
        pair = null
      }
      return true
    },
    setPrefs (patch) {
      const next = { ...prefs, ...patch }
      if (writeJson(storage, KEYS.prefs, next)) prefs = next
    },
    noteClock (watchNow, phoneNow) {
      meta = { ...meta, clocks: noteClockSample(meta.clocks, watchNow, phoneNow) }
      saveMeta()
    },
    nextEventId (now = Date.now()) {
      return C.makeId('gx-' + meta.installationId, now)
    },
  }
}

/** One mailbox exchange, applied to this store. Used by the page and immediately after pairing. */
export async function exchange (store, http, timeout = 15000) {
  const pair = store.pair
  if (!pair) return { ok: false, kind: 'unpaired' }
  const result = await syncWatch({ http, pair, events: store.outbox, timeout })
  if (!result.ok) return result
  store.settle(result.accepted)
  if (result.json) {
    const snap = C.parseSnapshot(result.json)
    if (snap) {
      const now = Date.now()
      store.noteClock(now, snap.now || now)
      store.commit(C.applySnapshot(store.state, snap, now))
    }
  }
  return result
}

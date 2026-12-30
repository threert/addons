// What the game keeps in the browser. A tape begins with what was kept then. While it is played the game writes into a
// copy, so that a game that comes out somewhere else can't write over what the player has really reached.
import type { Tape } from '../messages.ts'

type Kept = Record<string, string>
const NAMES = ['localStorage', 'sessionStorage'] as const

export class Stores {
  private readonly own: { real: Storage; copy?: Map<string, string>; old: Set<string> }[] = []

  constructor(from?: Tape['store']) {
    for (const [i, name] of NAMES.entries()) {
      let real: Storage
      try {
        real = window[name]
      } catch {
        // The browser keeps nothing for this page.
        continue
      }
      const store: (typeof this.own)[number] = { real, old: new Set(Object.keys(from?.[i] ?? {})) }
      this.own.push(store)
      if (!from) continue
      store.copy = new Map(Object.entries(from[i] ?? {}))
      const stand = standIn(store)
      Object.defineProperty(window, name, { configurable: true, enumerable: true, get: () => stand })
    }
  }

  kept(): Tape['store'] {
    return this.own.map(s => Object.fromEntries(s.copy ?? Object.entries(s.real))) as [Kept, Kept]
  }

  /** From here on it is the browser's own again. Only names that the changed game has brought with it are added: what the
   *  player has cleared since the tape began stays cleared. */
  real() {
    for (const s of this.own) {
      const { copy, real, old } = s
      s.copy = undefined
      for (const [k, v] of copy ?? []) if (!old.has(k) && real.getItem(k) === null) real.setItem(k, v)
    }
  }
}

/** From here on the game only believes that it writes into its databases and cookies. */
export function deafen() {
  // A request of the same kind that succeeds, as it waits for one.
  const none = function (this: IDBObjectStore | IDBCursor) {
    return ('source' in this ? this.source : this).count()
  }
  if (window.IDBObjectStore) {
    const { deleteDatabase } = IDBFactory.prototype
    // One that there is not.
    IDBFactory.prototype.deleteDatabase = function () {
      return deleteDatabase.call(this, 'nothing of threert-editor')
    }
    Object.assign(IDBObjectStore.prototype, { put: none, add: none, delete: none, clear: none })
    Object.assign(IDBCursor.prototype, { update: none, delete: none })
  }
  const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')
  if (cookie) Object.defineProperty(Document.prototype, 'cookie', { ...cookie, set() {} })
}

/** A Storage in every way that games use: by its methods and by plain names. */
function standIn(store: { real: Storage; copy?: Map<string, string> }): Storage {
  const of = (copy: Map<string, string>): Record<string, (...args: never[]) => unknown> => ({
    getItem: (k: unknown) => copy.get(String(k)) ?? null,
    setItem: (k: unknown, v: unknown) => void copy.set(String(k), String(v)),
    removeItem: (k: unknown) => void copy.delete(String(k)),
    clear: () => copy.clear(),
    key: (n: number) => [...copy.keys()][n] ?? null,
  })
  return new Proxy(store.real, {
    get(real, key, stand) {
      const { copy } = store
      const v = Reflect.get(real, key)
      // Some games take a method along at their start and call it later.
      if (typeof v === 'function')
        return (...args: unknown[]) =>
          ((store.copy && of(store.copy)[String(key)]) || v).apply(store.copy ? stand : real, args)
      if (typeof key === 'symbol' || !copy) return v
      return key === 'length' ? copy.size : copy.get(key)
    },
    set(real, key, value) {
      if (store.copy) store.copy.set(String(key), String(value))
      else real.setItem(String(key), String(value))
      return true
    },
    has: (real, key) =>
      store.copy ? store.copy.has(String(key)) || key in Storage.prototype : Reflect.has(real, key),
    deleteProperty(real, key) {
      if (store.copy) store.copy.delete(String(key))
      else real.removeItem(String(key))
      return true
    },
    ownKeys: real => (store.copy ? [...store.copy.keys()] : Reflect.ownKeys(real)),
    getOwnPropertyDescriptor(real, key) {
      if (!store.copy) return Reflect.getOwnPropertyDescriptor(real, key)
      const value = store.copy.get(String(key))
      return value === undefined ? undefined : { value, writable: true, enumerable: true, configurable: true }
    },
  })
}

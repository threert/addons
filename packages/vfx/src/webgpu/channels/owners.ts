import { check } from '../../error.ts'
import type { GpuParticlePool } from '../pool/types.ts'
import type { channelCursor } from './cursor.ts'

export interface ChannelMember {
  readonly authored: boolean
  readonly cursor?: ReturnType<typeof channelCursor>
}

interface Lease {
  resume(): void
  retire(): void
}

/** A native pool participates for its entire lifetime. Prewarmed runtime slots
 * participate only while leased to a play. Reusing the same GPUBuffer for
 * another play must never let an old snapshot overwrite its new owner. */
export class ChannelOwners {
  readonly active = new Map<GpuParticlePool, ChannelMember>()
  readonly #prepared = new WeakMap<GpuParticlePool, ChannelMember>()
  #lease?: Lease
  #version = 0
  get version() {
    return this.#version
  }

  claim(lease: Lease) {
    check(!this.#lease, '/cache/channels', 'a cache already owns this channel registry')
    this.#lease = lease
    return () => {
      if (this.#lease === lease) this.#lease = undefined
    }
  }
  resume() {
    this.#lease?.resume()
  }
  retire() {
    this.#lease?.retire()
    this.#version++
  }
  attach(pool: GpuParticlePool, authored: boolean, cursor?: ChannelMember['cursor']) {
    const member = { authored, cursor }
    if (authored) this.#prepared.set(pool, member)
    else {
      this.retire()
      this.active.set(pool, member)
    }
    return () => {
      if (this.active.has(pool)) {
        this.retire()
        this.active.delete(pool)
      }
      this.#prepared.delete(pool)
    }
  }
  slot(layers: ReadonlyMap<string, { pool: GpuParticlePool }>, active: boolean) {
    for (const { pool } of layers.values()) {
      const member = this.#prepared.get(pool)
      if (!member || this.active.has(pool) === active) continue
      this.retire()
      if (active) this.active.set(pool, member)
      else this.active.delete(pool)
    }
  }
  dispose() {
    this.retire()
    this.active.clear()
  }
}

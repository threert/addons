import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resources } from '../fixtures/samples/resources.mjs'
import { compileEffect, EffectError } from '../../src/index.ts'
import source from './starblade-timing.json' with { type: 'json' }

export const us = s => Math.round(s * 1_000_000)
export const sec = t => t / 1_000_000
export function random(seed) {
  return limit => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 2 ** 32) * limit)
  }
}
export function example(path) {
  return JSON.parse(
    readFileSync(new URL('../fixtures/samples/' + path + '.vfx.json', import.meta.url), 'utf8'),
  )
}
export function library(...documents) {
  return { ...resources, effects: new Map(documents.map(d => [d.id, d])) }
}
export function phases() {
  return source.map((reference, i) => {
    const child = example('starblade/' + (i ? 'ground-arc' : 'slash'))
    const document = example('starblade/' + (i ? 'ground-phase' : 'slash-phase'))
    const program = compileEffect(document, library(child))
    return { program, child, reference }
  })
}
export function charge() {
  const root = example('charge/qigong')
  const children = ['full-core', 'streams', 'muzzle'].map(name => example('charge/' + name))
  return compileEffect(root, library(...children))
}
export function rejects(fn, pointer) {
  assert.throws(
    fn,
    e => {
      assert(e instanceof EffectError, String(e))
      assert(e.expected && e.message.includes(e.pointer))
      if (pointer !== undefined) assert.equal(e.pointer, pointer, e.message)
      return true
    },
    'expected rejection at ' + pointer,
  )
}
export const part = (play, key) => play.frame.parts.find(x => x.key === key)
export function ended(play) {
  assert.equal(play.state, 'stopped')
  assert.equal(play.hasWork, false)
  for (const k of ['parts', 'bursts', 'meshes', 'ribbons', 'arcs', 'lights'])
    assert.deepEqual(play.frame[k], [])
}

import * as T from 'three/webgpu'
import { uniform, wgslFn } from 'three/tsl'
import type { Sweep } from '../../execution/sweep.ts'
import { rotation } from './rotation.ts'
import { sweepKernel } from '../pool/analytic.ts'

/** Position and analytic derivative share the same phase. */
const solve = wgslFn<T.Node[]>(sweepKernel, [rotation])

const column = wgslFn<T.Node[]>('fn sweepColumn(m:mat4x4f,i:u32)->vec4f{return m[i];}')
export function sweepShader(s: Sweep) {
  const parameters = new T.Vector4()
  if (s.kind === 'stream') parameters.set(0, s.turns * 2 * Math.PI, s.expand, s.length)
  if (s.kind === 'converge') parameters.set(1, s.turns * 2 * Math.PI, s.power, 0)
  if (s.kind === 'burst') parameters.set(2, 0, s.drag, 0)
  if (s.kind === 'wake') parameters.set(3, 0, 0, 0)
  const settings = uniform(parameters),
    flags = uniform(new T.Vector2(Number(!!s.cycle?.repeat), s.wobble))
  return (p: T.Node<'vec3'>, v: T.Node<'vec3'>, seed: T.Node<'vec4'>, age: T.Node<'uint'>) => {
    const result = (solve(p, v, seed, age, settings, flags) as T.Node<'mat4'>).toVar()
    return (index: T.Node<'uint'>) => column(result, index) as T.Node<'vec4'>
  }
}

import {
  COMPOSITION_FORMAT,
  compositionOperators,
  type CompositionLayer,
  type CompositionNode,
  type CompositionSurface,
  type CompositionValue,
  type MaterialComposition,
} from '../../src/composition/plan.ts'
import { ok as check } from 'node:assert/strict'

// Every scalar is a separate analytic measurement. Pack neighboring values
// into RGB and choose a triplet by U so one draw covers the entire catalogue.
export function chart() {
  const nodes: Record<string, CompositionNode> = {}
  const entries: { name: string; value: CompositionValue; expected: number }[] = []
  const u = { param: 'u' } as const
  const ref = (node: string) => ({ node })
  function add(name: string, node: CompositionNode, expected: number, channels?: 'x' | 'y' | 'z' | 'w') {
    nodes[name] = node
    entries.push({ name, value: { node: name, ...(channels && { channels }) }, expected })
  }
  add('neg', { op: 'negate', a: -0.35 }, 0.35)
  add('abs', { op: 'abs', a: -0.62 }, 0.62)
  add('sign', { op: 'sign', a: u }, 1)
  add('invert', { op: 'oneMinus', a: u }, 0.5)
  add('sat', { op: 'saturate', a: 3.16 }, 1)
  add('floor', { op: 'floor', a: 1.21 }, 1)
  add('ceil', { op: 'ceil', a: u }, 1)
  add('round', { op: 'round', a: 0.76 }, 1)
  add('fract', { op: 'fract', a: -0.37 }, 0.63)
  add('sin', { op: 'sin', a: u }, Math.sin(0.5))
  add('cos', { op: 'cos', a: u }, Math.cos(0.5))
  add('atan', { op: 'atan', a: u }, Math.atan(0.5))
  add('root', { op: 'sqrt', a: u }, Math.sqrt(0.5))
  add('log', { op: 'log2', a: 1.35 }, Math.log2(1.35))
  add('exp', { op: 'exp2', a: -0.75 }, 2 ** -0.75)
  add('length', { op: 'length', a: [0.3, 0.4] }, 0.5)
  add('unit', { op: 'normalize', a: [0.3, 0.4, 0] }, 0.6, 'x')
  for (const op of ['dFdx', 'dFdy', 'fwidth'] as const) {
    nodes[op] = { op, a: { input: 'uv', channels: op === 'dFdy' ? 'y' : 'x' } }
    nodes[op + 'Abs'] = { op: 'abs', a: ref(op) }
    add(op + 'Scaled', { op: 'multiply', a: ref(op + 'Abs'), b: 128 }, 0.5)
  }
  add('sum', { op: 'add', a: 0.115, b: u }, 0.615)
  add('difference', { op: 'subtract', a: 0.83, b: u }, 0.33)
  add('product', { op: 'multiply', a: [1, 0.76], b: u }, 0.38, 'y')
  add('quotient', { op: 'divide', a: 0.11, b: u }, 0.22)
  add('remainder', { op: 'mod', a: 1.32, b: u }, 0.32)
  add('power', { op: 'pow', a: u, b: 1.7 }, 0.5 ** 1.7)
  add('lower', { op: 'min', a: u, b: 0.28 }, 0.28)
  add('higher', { op: 'max', a: u, b: 0.82 }, 0.82)
  add('threshold', { op: 'step', a: 0.4, b: u }, 1)
  add('dot', { op: 'dot', a: [0.3, 0.6], b: [0.5, 0.75] }, 0.6)
  add('cross', { op: 'cross', a: [1, 0, 0], b: [0, 0.8, 0] }, 0.8, 'z')
  add('distance', { op: 'distance', a: [0, 0.3, 0.4, 0], b: [0, 0, 0, 0] }, 0.5)
  add('bounce', { op: 'reflect', a: [0.8, -0.6, 0], b: [0, 1, 0] }, 0.6, 'y')
  add('mix', { op: 'mix', a: 0.12, b: 0.76, c: u }, 0.44)
  add('clamp', { op: 'clamp', a: u, b: 0.04, c: 0.28 }, 0.28)
  add('smooth', { op: 'smoothstep', a: 0.25, b: 0.9, c: u }, (5 / 13) ** 2 * (3 - 10 / 13))
  add('v2', { op: 'vec2', components: [u, 0.32] }, 0.32, 'y')
  add('v3', { op: 'vec3', components: [ref('v2'), 0.73] }, 0.73, 'z')
  add('v4', { op: 'vec4', components: [ref('v3'), 0.29] }, 0.29, 'w')
  add('rotate', { fn: 'rotateUV', inputs: { uv: [0.75, 0.5] }, parameters: { turns: 0.25 } }, 0.75, 'y')
  add(
    'tile',
    { fn: 'tileUV', inputs: { uv: [0.25, 0.35] }, parameters: { scale: [2, 1], offset: [0.08, 0.2] } },
    0.58,
    'x',
  )
  add('disc', { fn: 'discMask', inputs: { uv: [0.55, 0.5] }, parameters: { radius: 0.1, feather: 0.1 } }, 0.5)
  add(
    'ring',
    { fn: 'ringMask', inputs: { uv: [0.925, 0.5] }, parameters: { radius: 0.4, width: 0.1, feather: 0.05 } },
    0.5,
  )
  add(
    'box',
    {
      fn: 'boxMask',
      inputs: { uv: [0.85, 0.5] },
      parameters: { extent: [0.4, 0.3], corner: 0.04, feather: 0.1 },
    },
    0.5,
  )
  add('mapping', { fn: 'remap', inputs: { value: u }, parameters: { source: [0.2, 0.6] } }, 0.75)
  add(
    'ramp',
    { fn: 'colorRamp', inputs: { value: u }, parameters: { low: [0.2, 0.1, 0], high: [0.6, 0.8, 0.3] } },
    0.4,
    'x',
  )
  add(
    'brightness',
    { fn: 'luminance', inputs: { color: [0.5, 0.25, 0.6] } },
    0.2126 * 0.5 + 0.7152 * 0.25 + 0.0722 * 0.6,
  )
  add('decode', { fn: 'unpackNormal', inputs: { rg: [0.8, 0.5] } }, 0.8, 'z')
  add(
    'fade',
    { fn: 'depthFade', inputs: { surface: 0.1, background: 0.5 }, parameters: { distance: 0.8 } },
    0.5,
  )
  add(
    'collapsed',
    { fn: 'remap', inputs: { value: u }, parameters: { source: [0.35, 0.35], target: [0.7, 1] } },
    0.7,
  )
  add('zero', { op: 'divide', a: 1, b: 0 }, 0)
  add('zeroNormal', { op: 'normalize', a: [0, 0] }, 0, 'x')
  add('signed', { op: 'divide', a: -0.21, b: -0.3 }, 0.7)
  add('guard', { op: 'sqrt', a: -1 }, 0)

  // The same uniform (2.75) must round to 3 columns and clamp to one turn
  // or unit blend width. Include a sample outside the non-square grid cell.
  const drive = { param: 'drive' } as const
  function atlas(
    name: string,
    inputs: Extract<CompositionNode, { fn: 'flipbookUV' }>['inputs'],
    inset: readonly [number, number],
    x: number,
    y: number,
  ) {
    add(name, { fn: 'flipbookUV', inputs, parameters: { columns: drive, rows: 2, inset } }, x, 'x')
    entries.push({ name: name + 'Y', value: { node: name, channels: 'y' }, expected: y })
  }
  atlas('firstCell', { uv: [0.25, 0.75], frame: u }, [0, 0], 0.25 / 3, 0.875)
  atlas('lastCell', { uv: [-0.25, 1.5], frame: -0.25 }, [0.1, 0.2], 0.7, 0.4)
  atlas('nextLoop', { uv: [0.25, 0.75], frame: 10.75 }, [0.1, 0.2], 1.3 / 3, 0.325)
  const right = { uv: [0.9, 0.5] } as const
  add('arcSeam', { fn: 'arcMask', inputs: right, parameters: { start: -0.125 } }, 1)
  add('arcOutside', { fn: 'arcMask', inputs: { uv: [0.1, 0.5] }, parameters: { start: 0.875 } }, 0)
  add(
    'arcCorner',
    {
      fn: 'arcMask',
      inputs: { uv: [0.5, 0.925] },
      parameters: { start: 0.0625, endFeather: 0.125, feather: 0.05 },
    },
    0.25,
  )
  add('arcFull', { fn: 'arcMask', inputs: right, parameters: { sweep: drive } }, 1)
  add('arcEmpty', { fn: 'arcMask', inputs: right, parameters: { sweep: 0, endFeather: 0 } }, 0)
  add(
    'arcThin',
    {
      fn: 'arcMask',
      inputs: { uv: [0.75, 0.5] },
      parameters: { radius: 0.25, width: 0, feather: 0, sweep: 1 },
    },
    0,
  )
  add('arcCenter', { fn: 'arcMask', inputs: { uv: [0.5, 0.5] }, parameters: { radius: 0, endFeather: 0 } }, 1)
  // At width 1/2 the two transition intervals below are [1/8,5/8]
  // and [3/8,7/8]. At maximum contrast even a hard cut preserves endpoints.
  add(
    'topHigher',
    { fn: 'heightBlend', inputs: { base: 0.25, layer: 0.75, weight: u }, parameters: { width: u } },
    0.75,
  )
  add(
    'topLower',
    { fn: 'heightBlend', inputs: { base: 0.75, layer: 0.25, weight: u }, parameters: { width: u } },
    0.25,
  )
  add(
    'baseOnly',
    { fn: 'heightBlend', inputs: { base: 0, layer: 1, weight: 0 }, parameters: { width: 0 } },
    0,
  )
  add('topOnly', { fn: 'heightBlend', inputs: { base: 1, layer: 0, weight: 1 }, parameters: { width: 0 } }, 1)
  add('hardTie', { fn: 'heightBlend', inputs: { base: u, layer: u, weight: u }, parameters: { width: 0 } }, 1)
  add(
    'hardBelow',
    { fn: 'heightBlend', inputs: { base: u, layer: u, weight: 0.49 }, parameters: { width: 0 } },
    0,
  )
  add(
    'linearBlend',
    { fn: 'heightBlend', inputs: { base: 1, layer: 0, weight: 0.35 }, parameters: { width: drive } },
    0.35,
  )
  add('clampedHeights', { fn: 'heightBlend', inputs: { base: -1, layer: drive, weight: 0.1 } }, 0.5)
  const bins = Math.ceil(entries.length / 3)
  const surfaces: Record<string, CompositionSurface> = {}
  const layers: CompositionLayer[] = []
  for (let i = 0; i < bins; i++) {
    const name = 'level' + i
    nodes[name] = { op: 'vec3', components: [0, 1, 2].map(c => entries[i * 3 + c]?.value ?? 0) }
    const gate = name + 'Gate'
    nodes[gate] = { op: 'step', a: i / bins, b: { input: 'uv', channels: 'x' } }
    surfaces[name] = { color: ref(name) }
    layers.push({ surface: name, id: name, mask: ref(gate) })
  }
  const source: MaterialComposition = {
    format: COMPOSITION_FORMAT,
    model: 'unlit',
    nodes,
    surfaces,
    layers,
    parameters: {
      u: { type: 'float', default: 0.5, unit: 'none', min: 0, max: 1 },
      drive: { type: 'float', default: 2.75, unit: 'none', min: 0, max: 4 },
    },
  }
  const operations = new Set(Object.values(nodes).flatMap(v => ('op' in v ? [v.op] : [])))
  for (const op of Object.values(compositionOperators).flat()) check(operations.has(op), 'Missing ' + op)
  return {
    source,
    verify(pixels: Uint8Array) {
      let peak = 0
      entries.forEach(({ name, expected }, index) => {
        const x = Math.floor(((Math.floor(index / 3) + 0.5) * 256) / bins)
        const observed = pixels[(128 * 256 + x) * 4 + (index % 3)]
        const error = Math.abs(observed - Math.round(expected * 255))
        const tolerance = expected === 0 || expected === 1 ? 0 : 2
        check(error <= tolerance, name + ' measured ' + observed + ', expected ' + expected * 255)
        peak = Math.max(peak, error)
      })
      const functions = new Set(Object.values(nodes).flatMap(v => ('fn' in v ? [v.fn] : [])))
      return {
        measurements: entries.length,
        operators: operations.size,
        functions: [...functions].sort(),
        peak,
      }
    },
  }
}

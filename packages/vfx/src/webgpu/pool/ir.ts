import { check, fail } from '../../error.ts'
import type { DataIR, DataType, ParticleInput } from '../../data/types.ts'
import type { PoolPlan } from './plan.ts'
import { channelWriter } from '../channels/writer.ts'
import { hostChannel, tableRead } from '../pool-inputs/shader.ts'

// Numeric literals, structural indices and a fixed set of opcodes are the
// only user-controlled values that become shader text. Names never do.
export function number(x: number) {
  const n = Math.fround(x)
  if (!Number.isFinite(n)) throw RangeError('Nonfinite GPU literal')
  return '(' + n + 'f)'
}
export const vector = (x: readonly number[]) => 'vec3f(' + x.map(number).join(',') + ')'
const inputs: Record<ParticleInput, string> = {
  index: 'p.identity.y',
  time: 'now',
  age: 'p.pa.w',
  lifetime: 'p.vl.w',
  delta: 'dt',
  position: 'p.pa.xyz',
  velocity: 'p.vl.xyz',
  normal: 'p.ns.xyz',
  tint: 'p.tg.xyz',
  gain: 'p.tg.w',
}
const binary = {
  add: '+',
  sub: '-',
  mul: '*',
  lt: '<',
  lte: '<=',
  gt: '>',
  gte: '>=',
  eq: '==',
  ne: '!=',
  and: '&&',
  or: '||',
}
const pack = (type: DataType, x: string) =>
  type === 'vec3'
    ? 'vec4f(' + x + ',0.)'
    : type === 'uint'
      ? 'vec4u(' + x + ',0u,0u,0u)'
      : 'vec4f(' + x + ',0.,0.,0.)'

/** Lower only type-checked expressions. Initialization sees its resolved
 * dependencies. During updates every assignment reads the previous row. */
export function expressions(plan: PoolPlan) {
  const { init, update, outputs } = plan.emitter
  const attribute = (key: string) => 'p.a' + init.findIndex(x => x.name === key)
  let ops = 0
  const channelReads: Extract<DataIR, { op: 'channel' }>[] = []
  const statements: string[] = []
  let frame = plan.frame
  function drain() {
    return statements.splice(0).join('\n')
  }
  function compile(node: DataIR): string {
    check(++ops <= 4096, '/pool/attributes', 'GPU expression budget exceeded')
    const { op, type } = node
    if (node.op === 'literal') {
      const v = node.value
      return typeof v === 'number' ? (type === 'uint' ? v + 'u' : number(v)) : vector(v)
    }
    if (node.op === 'particle') {
      if (node.name === 'index' && plan.provenance) return 'p.origin[0]'
      if (node.name === 'age' && frame) return 'elapsedTime(frameStamp(),p.frameClock.xy)'
      return inputs[node.name]
    }
    if (node.op === 'attribute') return attribute(node.name) + (type === 'vec3' ? '.xyz' : '.x')
    if (node.op === 'table') return tableRead(plan, node, ops, statements)
    if (node.op === 'channel') {
      let offset = hostChannel(plan, node)
      if (offset === undefined) {
        const layout = plan.channels
        check(layout, '/pool/gpuChannels', 'unplanned channel reference')
        offset = plan.sizes.input / 16 - layout.readWords / 4 + Number(layout.control) + channelReads.length
        check(
          offset < plan.sizes.input / 16,
          '/pool/gpuChannels',
          'channel expression exceeded its input reservation',
        )
        channelReads.push(node)
      }
      const row = 'words[' + offset + 'u]'
      const empty =
        typeof node.fallback === 'number'
          ? type === 'uint'
            ? node.fallback + 'u'
            : number(node.fallback)
          : vector(node.fallback)
      const value =
        type === 'uint' ? row + '.x' : 'floats(' + offset + 'u)' + (type === 'float' ? '.x' : '.xyz')
      return 'select(' + empty + ',' + value + ',' + row + '.w!=0u)'
    }
    if (node.op === 'field') {
      const point = node.at ? compile(node.at) : 'p.pa.xyz'
      if (frame)
        return (
          'fieldAtFrame(' +
          plan.fieldNames.indexOf(node.name) +
          'u,' +
          point +
          ',frameStamp())' +
          (type === 'vec3' ? '' : '.x')
        )
      return (
        'fieldAt(' +
        plan.fieldNames.indexOf(node.name) +
        'u,' +
        point +
        ',stamp)' +
        (type === 'vec3' ? '' : '.x')
      )
    }
    // Conditional reads are lazy. Arithmetic in an unselected branch must
    // neither touch fields nor set the per-particle overflow marker.
    const key = 'expr' + ops
    if (op === 'if') {
      const dataType = type === 'uint' ? 'u32' : type === 'vec3' ? 'vec3f' : 'f32'
      const condition = compile(node.args[0])
      statements.push('var ' + key + ':' + dataType + '; if(' + condition + '){')
      statements.push(key + '=' + compile(node.args[1]) + '; }else{')
      statements.push(key + '=' + compile(node.args[2]) + '; }')
      return key
    }
    if (op === 'and' || op === 'or') {
      const left = compile(node.args[0])
      statements.push('var ' + key + '=' + left + '; if(' + (op === 'or' ? '!' : '') + key + '){')
      statements.push(key + '=' + compile(node.args[1]) + '; }')
      return key
    }
    const [a, b, c] = node.args.map(n => {
      const x = compile(n)
      if (type === 'vec3' && op !== 'vec3' && n.type === 'float') return 'vec3f(' + x + ')'
      return x
    })
    if (type === 'uint' && (op === 'add' || op === 'mul')) {
      const left = key + 'a',
        right = key + 'b'
      const limit = op === 'add' ? '0xffffffffu-' + right : '0xffffffffu/max(1u,' + right + ')'
      statements.push(
        'let ' + left + '=' + a + '; let ' + right + '=' + b + ';',
        'if(' + left + '>' + limit + '){p.identity.w|=BAD;}',
      )
      return '(' + left + binary[op] + right + ')'
    }
    if (Object.hasOwn(binary, op)) return '(' + a + ' ' + binary[op as keyof typeof binary] + ' ' + b + ')'
    switch (op) {
      case 'float':
        return 'f32(' + a + ')'
      case 'not':
        return '(!' + a + ')'
      case 'component':
        return '(' + a + ')[' + b + ']'
      case 'vec3':
        return 'vec3f(' + a + ',' + b + ',' + c + ')'
      case 'dot':
      case 'min':
      case 'max':
        return op + '(' + a + ',' + b + ')'
      case 'normalize':
        return 'unitVector(' + a + ')'
      case 'length':
        return 'length(' + a + ')'
      case 'clamp':
        return 'min(max(' + a + ',' + b + '),' + c + ')'
      case 'mix':
        return 'mix(' + a + ',' + b + ',' + c + ')'
      case 'div':
        return (type === 'vec3' ? 'divide3' : 'divide') + '(' + a + ',' + b + ')'
      case 'smoothstep':
        return (type === 'vec3' ? 'smooth3' : 'easeValue') + '(' + a + ',' + b + ',' + c + ')'
      default:
        return fail('/pool/attributes', 'unsupported GPU operation ' + op)
    }
  }
  const columns = [...init, ...plan.materialReads]
  const batch = plan.authoredInputs?.batch
  const members =
    columns.map(({ type }, i) => 'a' + i + ':' + (type === 'uint' ? 'vec4u' : 'vec4f') + ',').join('\n') +
    (batch ? 'tableBatch:vec4u,' : '')
  const valid =
    columns.flatMap(({ type }, i) => (type === 'uint' ? [] : ['finite4(p.a' + i + ')'])).join(' && ') ||
    'true'
  if (batch)
    statements.push(
      'p.tableBatch=words[at+' + (plan.commandWords / 4 - (plan.attachment === 'oriented' ? 2 : 1)) + 'u];',
    )
  if (batch && plan.provenance?.cohort) statements.push('p.tableBatch.x+=occurrence;')
  for (const { name, type, read } of init)
    statements.push(attribute(name) + '=' + pack(type, compile(read.ir)) + ';')
  const initialize = drain()
  update.forEach(({ read }, i) => statements.push('let value' + i + '=' + compile(read.ir) + ';'))
  const commit = update.map(({ type, name }, i) => attribute(name) + '=' + pack(type, 'value' + i) + ';')
  const step = [drain(), ...commit].join('\n')
  const offset = outputs.offset ? compile(outputs.offset.ir) : 'vec3f(0.)'
  const size = outputs.size ? compile(outputs.size.ir) : '1.'
  const tint = outputs.tint ? compile(outputs.tint.ir) : 'vec3f(1.)'
  const gain = outputs.gain ? compile(outputs.gain.ir) : '1.'
  const output =
    'p.offsetSize=vec4f(' +
    offset +
    ',p.ns.w*' +
    size +
    ');\np.outputColor=vec4f(p.tg.xyz*' +
    tint +
    ',p.tg.w*' +
    gain +
    ');'
  const bindings = plan.materialReads.map((input, i) => {
    const value =
      input.type === 'vec4'
        ? 'vec4f(' + input.lanes.map(compile).join(',') + ')'
        : pack(input.type, compile(input.ir))
    return 'p.a' + (init.length + i) + '=' + value + ';'
  })
  const final = [drain(), output, ...bindings].join('\n')
  // Published impact/death attributes belong to the event pose and clock.
  frame = false
  const publish = channelWriter(plan, compile, drain)
  return { members, valid, initialize, step, output: final, publish, channelReads }
}

export const helpers = `
fn divide(a:f32,b:f32)->f32 {
  return select(a/select(b,1.,b==0.),0.,b==0.);
}
fn divide3(a:vec3f,b:vec3f)->vec3f {
  return vec3f(divide(a.x,b.x),divide(a.y,b.y),divide(a.z,b.z));
}
fn unitVector(a:vec3f)->vec3f {
  let n=length(a);
  return a/select(n,1.,n==0.);
}
fn easeValue(a:f32,b:f32,x:f32)->f32 {
  if(a==b){return select(0.,1.,x>=a);}
  let t=clamp((x-a)/(b-a),0.,1.);
  return t*t*(3.-2.*t);
}
fn smooth3(a:vec3f,b:vec3f,x:vec3f)->vec3f {
  return vec3f(easeValue(a.x,b.x,x.x),easeValue(a.y,b.y,x.y),easeValue(a.z,b.z,x.z));
}`

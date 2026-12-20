import { check, child } from '../../error.ts'
import { freeze, record, snapshot } from '../../source.ts'
import { name, scalar } from '../../data/values.ts'
import { authored } from '../lifecycle/launch.ts'
import { birth } from '../pool/commands.ts'
import { uintMax, width, type PoolPlan } from '../pool/plan.ts'
import type { GpuParticleBurst } from '../pool/types.ts'
import type { GpuParticleEventRoute } from './types.ts'
import { routeBytes } from './kernel.ts'
import {
  eventSchedule,
  eventStorage,
  maxScheduledRows,
  routeUniformBytes,
} from '../../execution/event-schedule.ts'

const kinds = ['birth', 'contact', 'death']

/** Validate the launch template before snapshotting it so all errors use a
 * route-relative JSON pointer. Internal poses carry only checked numeric data. */
function template(spec: GpuParticleEventRoute['burst'], path: string) {
  if (typeof spec === 'function') return spec
  birth(spec, 1, path)
  const copy = snapshot(spec) as unknown as GpuParticleBurst
  if (spec[authored])
    return freeze({ ...copy, [authored]: { ...spec[authored], basis: [...spec[authored].basis] } })
  return freeze(copy)
}

function link(
  route: GpuParticleEventRoute,
  i: number,
  plans: ReadonlyMap<string, PoolPlan>,
  capacity?: number,
) {
  const path = child('/events/routes', i)
  record(route as unknown, path, [
    'source',
    'target',
    'kind',
    'burst',
    'inheritPosition',
    'inheritVelocity',
    'normalSpeed',
  ])
  const { source, target, kind, inheritVelocity = 0, normalSpeed = 0, inheritPosition = true } = route
  const parent = plans.get(source),
    childPlan = plans.get(target)
  check(parent, path + '/source', 'unknown source pool')
  check(childPlan, path + '/target', 'unknown target pool')
  check(parent.eventCapacity > 0, path + '/source', 'source has no event storage')
  check(
    kinds.includes(kind) && parent.events.includes(kind),
    path + '/kind',
    'event kind is not enabled on the source',
  )
  check(
    kind !== 'contact' || parent.contact || parent.captured || parent.depth || parent.sdf,
    path + '/kind',
    'source has no contact receiver',
  )
  check(typeof inheritPosition === 'boolean', path + '/inheritPosition', 'expected boolean')
  scalar(inheritVelocity, path + '/inheritVelocity')
  scalar(normalSpeed, path + '/normalSpeed')
  const burst = template(route.burst, path + '/burst')
  const timing = route[eventSchedule]
  if (timing) {
    check(
      parent.provenance?.cohort &&
        childPlan.provenance?.cohort &&
        parent.provenance.depth > childPlan.provenance.depth,
      path + '/target',
      'scheduled listeners require prepared authored pools with event clocks',
    )
    check(parent.eventCapacity <= maxScheduledRows, path + '/source', 'source log exceeds the schedule limit')
  }
  const queue = timing
    ? eventStorage(capacity ?? parent.eventCapacity, parent.eventCapacity, childPlan.provenance!.depth)
    : undefined
  const rows = queue?.ready ?? parent.eventCapacity
  return {
    i,
    path,
    source,
    target,
    kind: kinds.indexOf(kind) + (inheritPosition ? 4 : 0),
    burst,
    inheritVelocity,
    normalSpeed,
    timing,
    queue,
    rows,
    sourceCapacity: parent.eventCapacity,
    eventCapacity: rows * (timing?.occurrences ?? 1),
  }
}
export type Edge = ReturnType<typeof link>

export function planGraph(
  plans: ReadonlyMap<string, PoolPlan>,
  routes: readonly GpuParticleEventRoute[],
  scheduleCapacity?: number,
) {
  check(
    scheduleCapacity === undefined ||
      (Number.isSafeInteger(scheduleCapacity) &&
        scheduleCapacity > 0 &&
        scheduleCapacity <= maxScheduledRows),
    '/events/eventScheduleCapacity',
    'expected 1 to ' + maxScheduledRows + ' pending activations',
  )
  check(plans.size > 0, '/events/pools', 'expected at least one pool')
  check(Array.isArray(routes) && routes.length > 0, '/events/routes', 'expected a nonempty route list')
  const nodes = new Map<string, { inputs: Edge[]; outputs: Edge[]; remaining: number; maximum: number }>()
  for (const key of plans.keys()) {
    name(key, child('/events/pools', key))
    nodes.set(key, { inputs: [], outputs: [], remaining: 0, maximum: 0 })
  }
  let capacity = 0
  const edges = Array.from(routes, (route, i) => {
    const edge = link(route, i, plans, scheduleCapacity)
    const target = nodes.get(edge.target)!
    nodes.get(edge.source)!.outputs.push(edge)
    target.inputs.push(edge)
    target.remaining++
    const receiver = plans.get(edge.target)!
    check(
      target.remaining + Number(!!receiver.channels?.subscription) <= receiver.commandCapacity,
      edge.path + '/target',
      'incoming routes exceed the target command capacity',
    )
    if (typeof edge.burst !== 'function') {
      target.maximum += edge.eventCapacity * edge.burst.count
      check(target.maximum <= uintMax, edge.path + '/burst/count', 'potential event requests exceed uint32')
    }
    capacity = Math.max(capacity, edge.rows, edge.sourceCapacity)
    return edge
  })
  const order = Array.from(nodes.keys()).filter(key => !nodes.get(key)!.remaining)
  for (let i = 0; i < order.length; i++) {
    for (const edge of nodes.get(order[i])!.outputs)
      if (--nodes.get(edge.target)!.remaining === 0) order.push(edge.target)
  }
  if (order.length !== plans.size) {
    const cycle = edges.find(edge => nodes.get(edge.source)!.remaining && nodes.get(edge.target)!.remaining)!
    check(false, cycle.path + '/target', 'cyclic GPU particle event route')
  }
  return { nodes, edges, order: Object.freeze(order), capacity }
}
export type GraphPlan = ReturnType<typeof planGraph>

export function checkGraphLimits(plan: GraphPlan, limits: GPUSupportedLimits) {
  const path = '/events/device'
  check(
    limits.maxBindGroups >= 2 &&
      limits.maxBindingsPerBindGroup >= 6 &&
      limits.maxStorageBuffersPerShaderStage >= 8 &&
      limits.maxUniformBuffersPerShaderStage >= 1 &&
      limits.maxUniformBufferBindingSize >= 16,
    path,
    'GPU routes require two bind groups, eight storage bindings and one uniform binding',
  )
  check(
    Math.ceil(plan.capacity / width) <= limits.maxComputeWorkgroupsPerDimension,
    path + '/dispatch',
    'event scan exceeds device dispatch limits',
  )
  const scratch = routeBytes(plan.capacity)
  check(
    scratch <= Math.min(limits.maxStorageBufferBindingSize, limits.maxBufferSize),
    path + '/scan',
    'event scan exceeds storage buffer limits',
  )
  const uniform = plan.edges.some(edge => edge.queue) ? routeUniformBytes : 16
  check(
    limits.maxUniformBufferBindingSize >= uniform,
    path + '/routes',
    'route controls exceed uniform size limits',
  )
  for (const edge of plan.edges)
    if (edge.queue) {
      check(
        limits.maxComputeWorkgroupStorageSize >= 16 * width,
        path + '/schedule',
        'insufficient schedule scan memory',
      )
      check(
        Math.max(edge.queue.pendingBytes, edge.queue.readyBytes) <=
          Math.min(limits.maxBufferSize, limits.maxStorageBufferBindingSize),
        path + '/schedule',
        'pending event queue or delivery storage exceeds device limits',
      )
    }
  const stride =
    Math.ceil(uniform / limits.minUniformBufferOffsetAlignment) * limits.minUniformBufferOffsetAlignment
  const constants = stride * plan.edges.length
  check(constants <= limits.maxBufferSize, path + '/routes', 'route table exceeds device buffer limits')
  return { scratch, stride, constants }
}

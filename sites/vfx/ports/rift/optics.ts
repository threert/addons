import * as T from 'three/webgpu'
import * as N from 'three/tsl'
import { Layer, shade } from './shared.ts'
import { opticsFragment } from './lenses.ts'
import { Stage, clamp, V, up } from './timeline.ts'
import type { Moment, Trace } from './timeline.ts'

// Unscaled camera time per second of recorded playback. The editor fixed
// gameplay ticks but sampled optics on the host clock, including the extra
// time spent fracturing each target. Calibrate the two slopes from the
// expanding fronts. Only their clocks depend on the take.
type PulseClock = readonly [onset: number, rate: number, tail?: number, split?: number]
const fireClock: PulseClock = [0.014, 1.66, 1.42, 0.0667]
const hitClock: PulseClock = [0.048, 1.54]
const revealClock: PulseClock = [0.03, 1.85, 1.67, 0.117]
// These keys are the meteor identifiers in the host's motion track.
const impactClocks: Record<string, PulseClock> = {
  m766350: [0.059, 2.58],
  m1653168: [0.023, 3.15, 4.16, 0.0333],
  m4939162: [0.042, 2.56],
  m4849236: [0.096, 3.6],
  m4868812: [0.044, 6.48, 5.2, 0.0333],
  m3387340: [0.062, 5.16, 3.66, 0.0333],
  m3685425: [0.043, 2.82, 2.12, 0.05],
}

export function optics(layer: Layer, trace: Trace) {
  const viewport = N.viewportTexture()
  const depthTexture = N.viewportTexture(N.screenUV, null, new T.DepthTexture(1, 1))
  const eyeDepth = N.perspectiveDepthToViewZ(depthTexture, N.cameraNear, N.cameraFar).negate()
  viewport.value.minFilter = viewport.value.magFilter = T.LinearFilter
  layer.cleanups.push(() => {
    viewport.value.dispose()
    depthTexture.value.dispose()
  })
  const vec4 = () => N.uniform(new T.Vector4(0, 0, 0, 0))
  const view = vec4(),
    scope = vec4(),
    origin = N.uniform(new V()),
    phase = N.uniform(new V())
  const ripple = vec4(),
    blur = vec4(),
    air = N.uniform(new T.Vector2()),
    shelter = vec4()
  const fronts = Array.from({ length: 5 }, () => N.uniform(new T.Matrix4()))
  const post = layer.mesh(
    'Astrolabe',
    new T.PlaneGeometry(2, 2),
    10000,
    shade(
      opticsFragment,
      viewport,
      N.sampler(viewport),
      N.screenUV,
      N.screenSize,
      view,
      scope,
      origin,
      phase,
      ripple,
      blur,
      air,
      shelter,
      eyeDepth,
      ...fronts,
    ),
    T.NoBlending,
  )
  post.material.vertexNode = N.vec4(N.positionGeometry.xy, 0, 1)
  post.material.depthTest = false
  post.layers.set(2)
  const screen = new V(),
    toward = new V(),
    tmp = new V()
  const timings = trace.meteors.map(m => (m.sourceId ? impactClocks[m.sourceId] : undefined))
  const calibrated = timings.some(Boolean)
  function opticalTime(now: number, start: number, profile?: PulseClock) {
    const age = now - start
    if (age < 0) return age
    if (!profile || !calibrated) return age + trace.step
    const [onset, rate, tail = rate, split = 0] = profile
    return onset + age * rate + Math.max(0, age - split) * (tail - rate)
  }
  return (m: Moment) => {
    const { f, t, stage, age, real, clock } = m
    const eye = f.camera,
      aspect = eye.aspect,
      focal = 0.5 / Math.tan((eye.fov * Math.PI) / 360)
    toward.set(0, 0, -1).applyQuaternion(eye.quaternion)
    function project(p: T.Vector3) {
      const depth = screen.copy(p).sub(eye.position).dot(toward)
      screen.copy(p).project(eye)
      screen.set(0.5 + 0.5 * screen.x, 0.5 - 0.5 * screen.y, depth)
      return depth
    }
    function pulse(p: T.Vector3, strength: number, duration: number, elapsed: number) {
      if (elapsed < 0 || elapsed >= duration || project(p) < 0.3) return
      blur.value.set(
        clamp(screen.x, -0.5, 1.5),
        clamp(screen.y, -0.5, 1.5),
        strength * (1 - clamp(elapsed / duration)) ** 2,
        blur.value.w,
      )
    }
    function ring(p: T.Vector3, radius: number, strength: number, duration: number, elapsed: number) {
      if (elapsed < 0 || elapsed >= duration || project(p) < 0.3) return
      const fall = (1 - clamp(elapsed / duration)) ** 2
      if (strength * fall < ripple.value.w * 0.8) return
      const r = Math.min(1.6, (radius * focal) / screen.z)
      ripple.value.set(screen.x, screen.y, r * (1 - fall), strength * fall)
      blur.value.w = Math.max(0.012, r * 0.16)
    }
    scope.value.set(0, 0, 0, 0)
    phase.value.setScalar(0)
    ripple.value.set(0, 0, 0, 0)
    blur.value.set(0.5, 0.5, 0, 0.05)
    view.value.set(aspect, 0, m.charge, m.spin)
    shelter.value.setScalar(0)
    const depth = project(m.target)
    if (depth > 0.3) {
      const a =
        stage === Stage.Aim
          ? clamp((t + trace.step) / 0.18)
          : stage === Stage.Launch
            ? clamp(1 - age / 0.18)
            : 0
      if (a > 0)
        scope.value.set(
          screen.x,
          screen.y,
          0.4 * trace.scopeSize * (stage === Stage.Aim ? 1.12 - 0.12 * a : 0.8 + 0.2 * a),
          a,
        )
      // The phase is switched after executing the current stage's update.
      const dt = real - trace.unscaled[Stage.Reveal]!
      if ((stage === Stage.Black && age > 1e-4) || (stage === Stage.Invert && age < 1e-4)) phase.value.x = 1
      else if (stage === Stage.Invert || (stage === Stage.Reveal && dt < 1e-4)) phase.value.y = 1
      else if (stage === Stage.Reveal && age < 0.09) phase.value.z = 0.92 * (1 - clamp(age / 0.09)) ** 3
      origin.value.set(screen.x, screen.y, (trace.riftRadius * (phase.value.y ? 0.95 : 1) * focal) / depth)
    }
    const opened = opticalTime(real, trace.unscaled[Stage.Reveal]!, revealClock)
    ring(trace.launch.from, 6, 0.06, 0.4, opticalTime(real, trace.shotReal, fireClock))
    pulse(m.target, 0.35, 0.3, opticalTime(real, trace.unscaled[Stage.Crack]!, hitClock))
    pulse(m.target, 1.1, 0.75, opened)
    ring(m.target, 2.2 * trace.riftRadius, 0.08, 0.9, opened)

    let count = 0
    if (stage >= Stage.Rain && stage < Stage.Done) {
      for (let i = 0; i < trace.meteors.length; i++) {
        const shot = trace.meteors[i]!,
          landed = clock - (shot.landClock ?? shot.start + shot.fly)
        if (landed < 0 || landed > 0.54) continue
        const k = shot.kind,
          r = trace.impactSize * (k === 2 ? 11.52 : k === 1 ? 6.4 : 3.2)
        const impulse = opticalTime(real, shot.landed, timings[i])
        if (k > 0) ring(shot.to, r * (k === 2 ? 2.5 : 2), k === 2 ? 0.12 : 0.05, 0.45, impulse)
        if (k === 2) pulse(shot.to, 0.7, 0.5, impulse)
        if (shot.to.y - trace.baseY >= 1.2) continue
        const u = clamp((landed / 0.54) * 1.16),
          power = 7.4 * (1 - u * u)
        if (power < 0.08 || project(tmp.copy(shot.to).setY(trace.baseY)) < 0.65) continue
        const width = (0.23 + u * (2 - u)) * r * 1.58
        const radius = Math.min(0.38, (width * focal) / screen.z)
        const x = screen.x * aspect,
          y = screen.y
        if (radius < 0.004 || x < -radius || x > aspect + radius || y < -radius || y > 1 + radius) continue
        const strength =
          Math.min(0.024, (1.96 * power) / 1080, 0.29 * radius) * clamp((screen.z - 0.65) / 1.65)
        let idx = count
        if (count === 10) {
          idx = 0
          const powerOf = (q: number) => fronts[q >> 1]!.value.elements[(q % 2) * 8 + 3]!
          for (let j = 1; j < 10; j++) if (powerOf(j) < powerOf(idx)) idx = j
          if (strength <= powerOf(idx)) continue
        } else count++
        const data = fronts[idx >> 1]!.value.elements,
          j = (idx % 2) * 8
        data[j] = x
        data[j + 1] = y
        data[j + 2] = radius
        data[j + 3] = strength
        data[j + 4] = landed * 22 + (((shot.strikeId ?? i + 1) * 17) % 971)
        data[j + 5] = 0.48 + 0.18 * u
        data[j + 6] = screen.z - width * 0.72
      }
      if (count && project(tmp.copy(f.hero).addScaledVector(up, 0.74)) > 0.25)
        shelter.value.set(screen.x * aspect, screen.y, Math.min(0.226, (0.57 * focal) / screen.z), screen.z)
    }
    air.value.set(count, clock)
    post.visible =
      count > 0 ||
      scope.value.w > 0.001 ||
      blur.value.z > 0.0001 ||
      ripple.value.w > 0.0001 ||
      phase.value.lengthSq() > 1e-6
  }
}

import * as T from 'three/webgpu'
import { attribute, texture, uniform, uv, wgslFn } from 'three/tsl'
import type { Footprints } from './terrain.ts'
import { RAD, TAU, sat, smooth, mesh, surface, type Draw, type Maps, type Timeline } from './core.ts'
import { links, guideBeam } from './links.ts'

// FX_ExplosionRune uses three independently turning masks. Each seal's twin
// pens reveal the masks along different paths and meet at the lock wave.
const runeProgram = wgslFn(`
fn explosionRune(
  coord: vec2f, lineArt: texture_2d<f32>, sam: sampler,
  angles: vec4f, layers:vec4f, tint:vec4f, knobs:vec4f, etch:vec4f, timer:vec2f, cliff:f32
) -> vec4f {
  let c=coord*2.-vec2f(1.);
  let r=length(c);
  let t=timer.x;
  let reveal=knobs.x;
  let charge=knobs.y;
  let glyphs=vec3f(
      textureSampleBias(lineArt,sam,turn(c,angles.x),tint.w).r,
      textureSampleBias(lineArt,sam,turn(c,angles.y),tint.w).g,
      textureSampleBias(lineArt,sam,turn(c,angles.z),tint.w).b
  )*layers.xyz;
  let sky=abs(etch.x)>.5;
  let az=atan2(c.y,c.x+1e-6);
  let phase=az*etch.x+angles.w+2.7*r;
  let sector=acos(clamp(cos(phase),-1.,1.))*.31830989;
  let path=vec3f(.48,.60,.39)*sector+vec3f(.27*r,.20,.46*(1.-r));
  let delta=vec3f(etch.y)-path;
  let mask=select(vec3f(1.),smoothstep(vec3f(-.05),vec3f(.09),delta),sky && etch.y<1.);
  let nib=vec3f(1.)-smoothstep(vec3f(0.),vec3f(.105),abs(delta-vec3f(.04)));
  let pen=select(0.,max(nib.x*glyphs.x,max(nib.y*glyphs.y,nib.z*glyphs.z)),sky && etch.y<1.);
  let stroke=glyphs*mask;
  var lines=max(stroke.x,max(stroke.y,stroke.z));
  if(layers.w>.5) {
    let g=textureSampleBias(lineArt,sam,turn(c/.7,-angles.y*1.3+1.),tint.w).g*step(r,.7)*layers.y;
    let a=textureSampleBias(lineArt,sam,turn(c/.45,-angles.x*1.6+2.),tint.w).r*step(r,.45)*layers.x;
    lines=max(lines,max(g*mask.y,a*mask.x)*.9);
  }
  let aperture=saturate((reveal*1.16-r)/.1);
  let rim=aperture*(1.-saturate((reveal*1.16-r-.1)/.12))*step(reveal,.995);
  let breathe=1.+.25*sin(t*2.4-r*5.);
  let glow=smoothstep(.04,.55,lines);
  let core=smoothstep(.55,.92,lines);
  let hot=vec3f(3.2,2.6,1.5);
  let deep=vec3f(.9,.07,.02);
  var col=mix(deep,vec3f(2.2,.62,.08),smoothstep(.2,.62,lines))*glow;
  col=mix(col,hot,core*saturate(.3+.7*charge));
  let arc=atan2(c.y,c.x);
  let eddy=cos(arc*3.+t*1.45+r*14.);
  let engraving=sin(arc*67.+r*97.+eddy*3.8);
  let gleam=pow(saturate(.5+.5*eddy),12.);
  let detail=1.-smoothstep(.012,.06,fwidth(arc));
  col*=breathe*(1.+.91*charge)*(.82+detail*(.082*engraving+.32*gleam));
  col+=hot*core*gleam*.24;
  if(sky) {
    let inward=1.-smoothstep(.015,.195,abs(r-etch.z));
    col*=1.-.33*etch.w*r;
    col+=hot*glow*(.86*pen+.68*inward);
  }
  let pulse=(1.-smoothstep(0.,.14,abs(r-knobs.z)))*step(knobs.z,1.3);
  col+=hot*pulse*(.12+glow*1.6)+hot*rim*(.1+glow);
  let fill=tint.y*(.18+.82*r*r*r)*(1.+.8*charge);
  col+=deep*fill;
  let lum=dot(col,vec3f(.4,.4,.2));
  let blink=.55+.45*step(.5,fract(t*2.5));
  col=mix(col,vec3f(.85,.05,.04)*lum*blink,timer.y);
  let alpha=aperture*knobs.w*step(r,1.)*cliff;
  let under=tint.x*(1.-smoothstep(.94,1.,r))*(.55+.45*glow)*alpha;
  let paper=select(vec3f(1.,1.04,1.5),vec3f(.88,.96,1.4),sky);
  return vec4f(col*paper*(tint.z*alpha),under);
}
fn turn(p:vec2f,a:f32)->vec2f {
  let c=cos(a); let s=sin(a);
  return vec2f(p.x*c-p.y*s,p.x*s+p.y*c)*.5+vec2f(.5);
}
`)

const styles = {
  // layers (RGB, extra), angular velocity, ink, fill, gain, queue
  ground: [1, 0.95, 0.85, 1, 0.1, -0.16, 0.06, 0.55, 0.3, 1.15, 2960],
  main: [1, 0.95, 0.9, 1, 0, -0.35, 0.2, 0.36, 0.1, 1.6, 3005],
  side: [1, 0.9, 0.9, 0, 0, 0.5, -0.3, 0.3, 0.1, 1.6, 3006],
  small: [1, 0.9, 0, 0, 0, 0.6, 0, 0.26, 0.08, 1.6, 3006],
  halo: [1, 0.85, 0, 0, 0, -0.15, 0, 0, 0, 1.4, 3004],
} as const

function glyph(
  parent: T.Object3D,
  map: T.Texture,
  plane: T.BufferGeometry,
  kind: keyof typeof styles,
  i: number,
) {
  const s = styles[kind]
  const mask = texture(map)
  const layers = uniform(new T.Vector4(s[0], s[1], s[2], s[3]))
  const tint = uniform(new T.Vector4(s[7], s[8], s[9], kind === 'ground' ? -1.5 : -0.15))
  const knobs = uniform(new T.Vector4(1, 0, 2, 1))
  const angles = uniform(new T.Vector4())
  const etch = uniform(new T.Vector4())
  const timer = uniform(new T.Vector2())
  const cliff = kind === 'ground' ? attribute('cliff', 'float') : uniform(1)
  const mat = surface(runeProgram(uv(), mask, mask, angles, layers, tint, knobs, etch, timer, cliff))
  const obj = mesh(parent, kind + ' ' + i, s[10], plane, mat)
  obj.rotation.x = -Math.PI / 2
  const phase = i * 1.7
  function update(t: number, spin: number, warn = 0) {
    const angle = t * spin
    angles.value.set(s[4] * angle + phase, s[5] * angle + phase, s[6] * angle + phase, phase)
    timer.value.set(t, warn)
  }
  return { obj, knobs: knobs.value, etch: etch.value, update }
}

// Integrated forms of the authored spin curves make jumping and reverse
// playback deterministic, without referring to the previous frame.
function springSpin(k: number) {
  const a = 0.23
  const x = sat(k)
  const u = Math.min(x, a)
  const ramp =
    2 * (u ** 3 / (a * a) - ((3 / (a * a) + 2 / a ** 3) * u ** 4) / 4 + (2 * u ** 5) / (5 * a ** 3))
  return ramp + (x > a ? 2 * x - x * x - 2 * a + a * a : 0)
}
function spinTime(t: number, elapsed: number) {
  const k = sat(elapsed / 0.09)
  return t + 1.6 * (0.09 * k * k * k * (1 - 0.5 * k) + Math.max(0, elapsed - 0.09))
}

export const levels = [62, 71, 78, 52, 43, 35, 28]
export const radii = [24, 13.5, 7.5, 16.5, 11.5, 7.5, 4.5]
export const delays = [0.12, 0.7, 0.82, 0.94, 1.04, 1.14, 1.24]
const spins = [20, -40, 64, -32, 48, -68, 96]

export function runes(
  root: T.Object3D,
  ground: T.Object3D,
  tex: Maps,
  timeline: Timeline,
  terrain: Footprints,
): Draw {
  const quad = new T.PlaneGeometry(1, 1)
  const indicator = glyph(ground, tex.ExplosionRune, terrain.aim.geo, 'ground', 0)
  indicator.obj.position.set(timeline.target.x, 0.09, timeline.target.z)
  const tower = new T.Object3D()
  tower.name = 'Explosion / Circles'
  const { sealSpan, sealSpin } = timeline.art
  // The spokes and cages share this parent with their seals.
  tower.scale.set(sealSpan, 1, sealSpan)
  tower.rotation.y = timeline.rotations.tower
  root.add(tower)
  const orbit = new T.Object3D()
  orbit.name = 'Explosion / Orbit'
  orbit.position.y = 62
  tower.add(orbit)
  const seals: {
    art: ReturnType<typeof glyph>
    diameter: number
    delay: number
    pop: number
    spin: number
    order: number
    kind: keyof typeof styles
  }[] = []
  function add(
    kind: keyof typeof styles,
    y: number,
    diameter: number,
    delay: number,
    pop: number,
    spin: number,
    order: number,
    satellite = -1,
  ) {
    const art = glyph(
      kind === 'halo' || kind === 'side' ? orbit : tower,
      tex.ExplosionRune,
      quad,
      kind,
      seals.length,
    )
    art.obj.position.y = y
    if (satellite >= 0) {
      const a = (satellite * TAU) / 5
      art.obj.position.set(41 * Math.sin(a), 0, -41 * Math.cos(a))
    }
    seals.push({ art, diameter, delay, pop, spin, order, kind })
  }
  add('small', 62, 7, 0, 0.16, -200, 0.3)
  for (let i = 0; i < 7; i++)
    add(
      i === 0 ? 'main' : 'small',
      levels[i],
      2 * radii[i],
      delays[i],
      i === 0 ? 0.55 : 0.3,
      spins[i],
      1 - (levels[i] - 28) / 50,
    )
  add('halo', 0, 91.6, 0.42, 0.5, -14, 0.2)
  for (let i = 0; i < 5; i++) add('side', 0, 24, 0.5 + 0.07 * i, 0.34, i % 2 === 0 ? 70 : -70, 0.25, i)
  const lattice = links(tower, orbit, tex, levels, radii, delays)
  const beam = guideBeam(root, tex)
  return (f, clock) => {
    const { cast, fall, land, fire } = clock
    const t = f.t
    const elapsed = Math.max(0, clock.guide)
    const indicatorAge = t - Math.max(0, land) + Math.max(0, fire)
    indicator.obj.visible = t >= 0 && fire < 0.25
    if (indicator.obj.visible) {
      const centre = cast < 0 ? (f.marks.point ?? f.aim) : timeline.target
      terrain.aim.sample(centre)
      const outOfRange = Math.abs(f.marks.phase?.z ?? 0)
      const warn = outOfRange * sat(indicatorAge * 8) * sat(1 - Math.max(0, cast) * 8)
      const charge = cast >= 0 ? 1.5 - 0.7 * sat(cast / 0.4) + 0.15 * Math.sin(cast * 9) : 0
      indicator.knobs.set(
        1 - (1 - sat(indicatorAge / 0.28)) ** 2,
        charge,
        cast >= 0 ? (cast / 0.32) * 1.3 : 2,
        1 - sat(fire / 0.25),
      )
      indicator.update(clock.game, sealSpin, warn)
    }
    beam(clock)
    tower.visible = cast >= 0 && land < 0
    if (!tower.visible) return
    const engage = smooth(0, 0.09, elapsed)
    const charge = engage * (1.6 - 0.85 * sat(elapsed / 0.35))
    const spin = spinTime(cast, elapsed)
    orbit.rotation.y = -9 * RAD * spin * sealSpin
    orbit.scale.setScalar(1 - 0.64 * smooth(0, 0.74 * 0.26, fall))
    for (const row of seals) {
      const { art, diameter, delay, pop, order, kind } = row
      const k = (cast - delay) / pop
      const halo = kind === 'halo',
        main = kind === 'main'
      const birth = smooth(0, 0.23, k)
      const x = (main ? smooth(0, 1, k) : sat(k)) - 1
      let scale = halo ? 1.17 - 0.17 * smooth(0, 1, k) : 1 + 3.4 * x * x * x + 2.4 * x * x
      const wave = smooth(0, 0.22, elapsed - 0.08 * order)
      const pull = 4 * wave * (1 - wave)
      scale *= 1 - (halo ? 0.055 : 0.11) * pull
      const fold = smooth(0, 0.26 * 0.25 + 0.08, fall - order * 0.26 * 0.75)
      scale *= 1 - 0.95 * fold
      const c = charge * (main ? 0.74 : 0.43) + 0.58 * pull + 0.57 * sat(1 - k) + 3.4 * fold * (1 - fold)
      const alpha = birth * (main ? 0.92 : halo ? 0.81 : kind === 'side' ? 0.73 : 0.59) * (1 - fold * fold)
      art.obj.visible = scale > 0.001 && alpha > 0.01
      if (!art.obj.visible) continue
      art.obj.scale.setScalar(scale * diameter)
      art.obj.rotation.z = RAD * row.spin * (spin + pop * springSpin(k)) * sealSpin
      art.etch.set((row.spin < 0 ? -1 : 1) * (halo ? 5 : main ? 3 : 2), sat(k), 1.28 - 1.56 * wave, fold)
      art.knobs.set(1, c * 0.72, 2, alpha / (1 + 0.23 * c))
      art.update(clock.game, sealSpin)
    }
    lattice(cast, clock.game, elapsed, fall, engage)
  }
}

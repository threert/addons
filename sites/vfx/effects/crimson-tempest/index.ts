import { castControls } from '../../stage/cast.ts'
import * as T from 'three/webgpu'
import {
  cameraFar,
  cameraNear,
  cameraPosition,
  perspectiveDepthToViewZ,
  positionView,
  positionWorld,
  screenCoordinate,
  texture3D,
  uniform,
  viewportDepthTexture,
  wgslFn,
} from 'three/tsl'
import type { Host, Skill } from '../../stage/cast.ts'
import { createFlow } from './flow.ts'
import { END, FALL, timeline } from './constants.ts'
import { air } from './air.ts'
import { createMotes } from './motes.ts'
import { createFronts, createScar } from './surface.ts'
import { createOptics } from './optics.ts'

export const parameters = [
  {
    id: 'funnelRadius',
    label: 'Funnel radius',
    min: 0.7,
    max: 1.3,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.2,
  },
  {
    id: 'windSpeed',
    label: 'Wind rotation',
    min: 0.6,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.2,
  },
  {
    id: 'cloudDensity',
    label: 'Storm cloud density',
    min: 0.25,
    max: 1.75,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.2,
  },
  {
    id: 'coreHeat',
    label: 'Flame intensity',
    min: 0.2,
    max: 1.8,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 2.2,
  },
  {
    id: 'cinderSize',
    label: 'Cinder size',
    min: 0,
    max: 2,
    step: 0.1,
    value: 1,
    unit: '×',
    previewAt: 2.2,
  },
  {
    id: 'scarRadius',
    label: 'Scorch radius',
    min: 0.5,
    max: 2,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 4.51,
  },
  {
    id: 'airDistortion',
    label: 'Air refraction',
    min: 0,
    max: 1.5,
    step: 0.05,
    value: 1,
    unit: '×',
    previewAt: 1.71,
  },
  ...castControls,
]

async function loadGrain() {
  const response = await fetch('fx/eye/VesperNoise.bytes')
  if (!response.ok) throw new Error('VesperNoise ' + response.status)
  const bytes = new Uint8Array(await response.arrayBuffer())
  if (bytes.length !== 112 ** 3 * 2) throw new Error('Invalid Vesper noise volume')
  const grain = new T.Data3DTexture(bytes, 112, 112, 112)
  grain.name = 'Vesper | billows'
  grain.format = T.RGFormat
  grain.wrapS = grain.wrapT = grain.wrapR = T.RepeatWrapping
  grain.minFilter = grain.magFilter = T.LinearFilter
  grain.needsUpdate = true
  return grain
}

function premultiplied() {
  const m = new T.MeshBasicNodeMaterial()
  m.transparent = true
  m.depthWrite = false
  m.fog = false
  m.blending = T.CustomBlending
  m.blendSrc = T.OneFactor
  m.blendDst = T.OneMinusSrcAlphaFactor
  return m
}

export async function create(h: Host): Promise<Skill> {
  const renderer = h.renderer
  const [grain, scoreMap] = await Promise.all([
    loadGrain(),
    new T.TextureLoader().loadAsync('fx/eye/T_FX_GroundScar.png'),
  ])
  scoreMap.wrapS = scoreMap.wrapT = T.RepeatWrapping
  scoreMap.minFilter = T.LinearMipmapNearestFilter
  const timing = timeline(h)
  const { funnelRadius, windSpeed, cloudDensity, coreHeat } = timing.art
  const storm = uniform(new T.Vector4(funnelRadius, windSpeed, cloudDensity, coreHeat))
  const field = await createFlow(renderer, grain, timing).catch(error => {
    grain.dispose()
    scoreMap.dispose()
    throw error
  })
  const eye = new T.Group()
  eye.name = 'Vesper | Storm eye'
  const centre = uniform(new T.Vector3())
  const time = uniform(0)
  const noise = texture3D(grain)
  const cloud = texture3D(field.cloud)
  const depth = viewportDepthTexture()
  const copies = new Set<T.Texture>()
  const distanceZ = perspectiveDepthToViewZ(depth.r, cameraNear, cameraFar).negate()
  const airMat = premultiplied()
  airMat.depthTest = false
  airMat.side = T.BackSide
  airMat.fragmentNode = wgslFn(air)({
    roWS: cameraPosition.sub(centre),
    deltaWS: positionWorld.sub(cameraPosition),
    viewZ: positionView.z,
    sceneZ: distanceZ,
    pixel: screenCoordinate,
    t: time,
    storm,
    grain: noise,
    grainS: noise,
    grid: cloud,
    gridS: cloud,
  })
  const shell = new T.Mesh(new T.BoxGeometry(60, 48, 60), airMat)
  shell.name = 'Vesper | storm eye'
  shell.position.y = 19.4
  shell.renderOrder = 39
  // A viewport node owns a distinct texture for the main and reflection passes.
  shell.onAfterRender = () => {
    copies.add(depth.value)
  }
  eye.add(shell)
  const motes = createMotes(premultiplied(), time, centre, timing)
  const scar = createScar(premultiplied(), scoreMap, centre, timing)
  const fronts = createFronts(premultiplied(), timing)
  const optics = createOptics(centre, time, distanceZ, timing)
  // The full-screen pass can still own a depth copy when the volume itself
  // is out of view. Track its render target and the optional direct canvas.
  optics.environment.onAfterRender = () => {
    copies.add(depth.value).add(optics.before.value)
  }
  optics.air.onAfterRender = () => {
    copies.add(optics.after.value)
  }
  eye.add(motes.mesh, scar.mesh, fronts.mesh, optics.environment, optics.air)

  h.root.add(eye)
  const source = h.at(0.5)
  const origin = source.marks.eye ?? source.aim
  eye.position.copy(origin)
  centre.value.copy(origin)
  const lamp = h.state.lamps.value.elements
  const rgb = h.state.colors.value.elements
  return {
    draw(f) {
      // The host interpolates the camera between samples. Carry the residual
      // time into the simulation so high refresh rates interpolate the air too.
      const t = f.marks.eyeTime ? f.marks.eyeTime.x + (f.t - h.at(f.t).t) : f.t
      eye.visible = t > 0 && t < END
      if (!eye.visible) {
        rgb[0] = rgb[1] = rgb[2] = 0
        return
      }
      time.value = t
      field.seek(t)
      motes.draw(t)
      scar.draw(t)
      fronts.draw(t, f.camera, origin)
      optics.draw(f, t)
      const a = t - FALL
      const release = T.MathUtils.smoothstep(t, 1.11, FALL)
      lamp[0] = origin.x
      lamp[1] = origin.y + 2.1 + 22.9 * (1 - release)
      lamp[2] = origin.z
      lamp[3] = 1 / (19 * 19)
      const intensity =
        (8.1 + Math.sin(t * 16) * 1.09 + (a >= 0 ? 38 * Math.exp(-a * 6) : 0)) *
        T.MathUtils.clamp((7.97 - t) / 1.1, 0, 1) *
        Math.min(1, t * 1.52)
      rgb[0] = intensity * coreHeat
      rgb[1] = 0.155 * intensity * coreHeat
      rgb[2] = 0.048 * intensity * coreHeat
    },
    dispose() {
      eye.removeFromParent()
      for (const mesh of [shell, motes.mesh, scar.mesh, fronts.mesh, optics.air, optics.environment]) {
        mesh.geometry.dispose()
        mesh.material.dispose()
      }
      scoreMap.dispose()
      for (const texture of copies) texture.dispose()
      copies.clear()
      field.dispose()
      grain.dispose()
    },
  }
}

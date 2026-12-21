import manifest from './media.json' with { type: 'json' }

export const { revision, files } = manifest
export const prefix = '/media/' + revision + '/'
export function objectKey(name) {
  if (!Object.hasOwn(files, name)) throw new Error('Unknown demo asset: ' + name)
  return 'vfx/' + files[name].sha256 + '/' + name
}
export function mediaType(name) {
  const ext = name.split('.').pop()
  return (
    { jpg: 'image/jpeg', webp: 'image/webp', png: 'image/png', json: 'application/json' }[ext] ??
    'application/octet-stream'
  )
}

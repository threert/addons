import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { files, objectKey, mediaType } from './media.mjs'
import config from './wrangler.json' with { type: 'json' }

const bucket = config.r2_buckets[0].bucket_name
const account = 'accounts/' + config.account_id
const bucketPath = account + '/r2/buckets/' + bucket
const host = config.routes[0].pattern
const repo = 'threert/addons'
const secret = 'VFX_CLOUDFLARE_API_TOKEN'
const names = Object.keys(files)

function verifyBytes(name, data) {
  const entry = files[name]
  if (data.length !== entry.bytes || createHash('sha256').update(data).digest('hex') !== entry.sha256) {
    throw Error('Content mismatch: ' + name)
  }
}
async function each(fn) {
  let index = 0
  const workers = Array.from({ length: 5 }, async () => {
    while (index < names.length) await fn(names[index++])
  })
  await Promise.all(workers)
}
export async function checkLocal(folder) {
  await each(async name => verifyBytes(name, await readFile(join(folder, name))))
  console.log('Verified ' + names.length + ' local files.')
}

function client(token) {
  if (!token) throw Error('Set CLOUDFLARE_API_TOKEN in your environment or the ignored .env.local file.')
  return async (path, options = {}) => {
    for (let n = 0; ; n++) {
      const response = await fetch('https://api.cloudflare.com/client/v4/' + path, {
        redirect: 'error',
        signal: AbortSignal.timeout(90000),
        ...options,
        headers: { ...options.headers, Authorization: 'Bearer ' + token },
      })
      if (response.ok || (response.status === 404 && options.method !== 'PUT')) return response
      await response.body?.cancel()
      if (n >= 3 || !(response.status === 429 || response.status >= 500))
        throw Error('Cloudflare ' + response.status + ' for ' + path)
      await delay(Math.max(Number(response.headers.get('Retry-After')) || 0, 2 ** n) * 1000)
    }
  }
}
async function result(api, path) {
  const res = await api(path)
  if (!res.ok) throw Error('Missing Cloudflare resource: ' + path)
  const body = await res.json()
  if (!body.success) throw Error('Cloudflare rejected ' + path)
  return body.result
}
export async function checkAccount(api, checkDomain = true) {
  const info = await result(api, bucketPath)
  if (info.name !== bucket) throw Error('Unexpected bucket')
  if (!checkDomain) return
  const zones = await result(api, 'zones?name=threert.dev&account.id=' + config.account_id)
  if (
    !zones.some(z => z.name === 'threert.dev' && z.account.id === config.account_id && z.status === 'active')
  )
    throw Error('Missing active threert.dev zone in the configured account')
  const domains = await result(api, account + '/workers/domains?hostname=' + host)
  if (domains.some(d => d.hostname === host && d.service !== config.name))
    throw Error(host + ' already belongs to a different Worker')
}
export async function syncMedia(api, folder) {
  let uploaded = 0
  await each(async name => {
    const path = bucketPath + '/objects/' + objectKey(name)
    let res = await api(path)
    if (res.status === 404 && folder) {
      await res.body?.cancel()
      const data = await readFile(join(folder, name))
      verifyBytes(name, data)
      const put = await api(path, {
        method: 'PUT',
        headers: { 'Content-Type': mediaType(name), 'cf-r2-data-catalog-check': 'true' },
        body: data,
      })
      if (!put.ok) throw Error('Upload failed: ' + name)
      await put.body?.cancel()
      uploaded++
      res = await api(path)
    }
    if (!res.ok) throw Error('Missing R2 object: ' + name)
    verifyBytes(name, Buffer.from(await res.arrayBuffer()))
  })
  console.log(
    'Uploaded ' + uploaded + ' objects. Verified ' + names.length + ' objects in ' + bucket + '/vfx/.',
  )
}
function github(args, input) {
  const env = { ...process.env }
  delete env.CLOUDFLARE_API_TOKEN
  delete env.CLOUDFLARE_DEPLOY_TOKEN
  const { status, stdout } = spawnSync('gh', args, {
    env,
    input,
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
  })
  if (status !== 0) throw Error('GitHub CLI failed. Check gh auth status and repository permissions.')
  return stdout.trim()
}

async function run() {
  const [mode, path, ...rest] = process.argv.slice(2)
  const local = ['--local', '--upload', '--setup'].includes(mode)
  if ((!local && mode !== '--verify') || (!local && path) || path?.startsWith('--') || rest.length)
    throw Error('Use --local [folder], --upload [folder], --setup [folder] or --verify')
  const folder = local ? (path ? resolve(path) : join(import.meta.dirname, '.cache/media')) : undefined
  if (local) await checkLocal(folder)
  if (mode === '--local') return
  const token = process.env.CLOUDFLARE_API_TOKEN
  const api = client(token)
  const deployToken = process.env.CLOUDFLARE_DEPLOY_TOKEN || token
  await checkAccount(api, mode === '--verify' || (mode === '--setup' && deployToken === token))
  if (mode === '--setup') {
    if (github(['api', 'repos/' + repo, '--jq', '.permissions.admin']) !== 'true')
      throw Error('Repository admin required for setup. Use --upload for an R2-only handoff.')
    if (deployToken !== token) await checkAccount(client(deployToken))
  }
  await syncMedia(api, folder)
  if (mode === '--setup') {
    if (deployToken !== token) await syncMedia(client(deployToken))
    github(['secret', 'set', secret, '--repo', repo], deployToken)
    console.log(
      'Configured ' +
        secret +
        ' for ' +
        repo +
        '. Deploy by merging into main or running the workflow from main.',
    )
  }
}
if (import.meta.main) await run()

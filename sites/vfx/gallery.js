'use strict'
const $ = s => document.querySelector(s),
  $$ = s => [...document.querySelectorAll(s)]
const data = JSON.parse($('#catalog').textContent)
$('#catalog').remove()
const icons = {
  all: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  dense:
    '<path stroke-width="3.8" d="M4 4h.2M12 4h.2M20 4h.2M4 12h.2M12 12h.2M20 12h.2M4 20h.2M12 20h.2M20 20h.2"/>',
  saved: 'M6 3.5Q6 3 7 3H17Q18 3 18 4V21L12 17L6 21Z',
  impact: 'M12 2L14 9L21 6L16 12L22 16L14 15L13 22L10 15L3 18L8 12L2 8L10 9Z',
  proj: 'M5 8L20 3L15 18L12 11ZM3 20L9 14M10 21L12 19M2 13L5 10',
  area: '<ellipse cx="12" cy="13" rx="10" ry="6"/><ellipse cx="12" cy="13" rx="4.6" ry="2.6"/><path d="M12 4v3M12 19v2M2 13H1M22 13h1"/>',
  beam: 'M3 17L17 3M7 21L21 7M3 21L21 3M2 7l4 4M13 17l4 4',
  next: 'M9 5L16 12L9 19',
  prev: 'M15 5L8 12L15 19',
  search: '<circle cx="10.5" cy="10.5" r="7.4"/><path d="M16 16l5 5"/>',
  stack: 'M2 7l10-5 10 5-10 5zM2 12l10 5 10-5M2 17l10 5 10-5',
  play: '<path d="M6 3.7L20 12L6 20.3Z" fill="currentColor"/>',
  pause: '<path stroke-width="4" d="M7.5 5v14M16.5 5v14"/>',
  close: 'M6 6l12 12M6 18L18 6',
  copy: '<rect x="8" y="8" width="13" height="13" rx="2"/><path d="M15 5V4a1 1 0 00-1-1H5a2 2 0 00-2 2V14a1 1 0 001 1H5"/>',
  menu: 'M3 5h18M3 12h14M3 19h18',
  eye: '<path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>',
  hide: 'M3 3l18 18M5 7Q3 9 2 12Q9 22 17 17M10 5Q17 4 22 12L20 15',
  rewind: 'M4 3v6h6M4 9a8.5 8.5 0 111 9',
  camera: '<rect x="2" y="6" width="13" height="12" rx="2"/><path d="M15 10L22 6V18L15 14"/>',
  cursor: 'M5 3L20 12L13 13L10 20Z',
  check: 'M4 12l5 5L20 6',
  full: 'M3 9V3h6M15 3h6v6M21 15v6h-6M9 21H3v-6',
}
const icon = k =>
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' +
  (icons[k][0] === '<' ? icons[k] : '<path d="' + icons[k] + '"/>') +
  '</svg>'
const btn = (k, txt, c = 'ico', label = '') =>
  '<button class="' +
  c +
  '" title="' +
  txt +
  '" aria-label="' +
  txt +
  '">' +
  (k ? icon(k) : '') +
  label +
  '</button>'
icons.spiral = 'M20 18c-5 7-18 4-18-6C2 1 18-2 21 9c3 10-11 14-14 5C5 7 15 5 16 11c1 5-5 5-5 1'
icons.trail = 'M2 7Q12 1 21 6L15 9Q9 6 2 11M4 16Q11 11 19 12L13 16Q9 16 5 20'
icons.tune = 'M3 7h4m4 0h10M3 17h10m4 0h4M7 5v4h4V5zM13 15v4h4v-4z'
const types = {
  Slashes: 'trail',
  Impacts: 'impact',
  Projectiles: 'proj',
  Beams: 'beam',
  'Areas & Fields': 'area',
  Vortices: 'spiral',
  Trails: 'trail',
}
const elements = {
  Lightning: '#ad98ff',
  Gravity: '#f8b765',
  Wind: '#86e5d6',
  Cosmic: '#85afff',
  Energy: '#f5d982',
  Fire: '#ff8166',
  Nature: '#99df9b',
  Ice: '#a4ddff',
}
const tint = e => '<i class="tint" style="--tint:' + (elements[e] ?? '#97a7bb') + '"></i>'
function absolute(path) {
  return new URL(path, location.origin).href
}
function currentPath() {
  return location.pathname
}
function go(path, replace = false) {
  const url = absolute(path)
  if (url !== location.href) history[replace ? 'replaceState' : 'pushState'](null, '', url)
  route()
}
let queue = Promise.resolve(),
  cached = null,
  owner = null,
  idle = 0
function serialized(fn) {
  const job = queue.then(fn)
  queue = job.catch(() => {})
  return job
}
async function release() {
  if (cached) {
    const old = cached
    cached = null
    await old.dispose()
  }
}
async function loadEffect(item) {
  const [renderer, effect] = await Promise.all([
    import('/renderer.js'),
    import('/effects/' + item.slug + '.js'),
  ])
  const { create, parameters = [], playback, tint } = effect
  return { ...item, create, parameters, playback, tint, fixed: !playback, mount: renderer.mount }
}
async function attach(ticket, d, container, size, initial) {
  clearTimeout(idle)
  owner = ticket
  return serialized(async () => {
    if (owner !== ticket) return
    const key = d.fixed ? d.id : 'player:' + d.scene
    if (cached?.key !== key) await release()
    if (owner !== ticket) return
    if (!cached) cached = await d.mount(key, d.scene, d.fixed)
    if (owner !== ticket) return
    const s = cached
    await s.select(d, null, !!initial.game, initial.settings)
    if (owner !== ticket) return
    s.resize(
      size,
      initial.game ? Math.round((size * container.clientHeight) / container.clientWidth) : (size * 9) / 16,
    )
    s.draw(initial)
    await s.ready()
    if (owner !== ticket) return
    s.canvas.tabIndex = active ? 0 : -1
    s.canvas.setAttribute('aria-label', d.name + ' · Interactive 3D view')
    s.canvas.dataset.effect = d.id
    if (initial.game) container.prepend(s.canvas)
    else container.querySelector('img').after(s.canvas)
    return s
  })
}
function detach(ticket) {
  if (ticket !== owner) return
  owner = null
  cached?.canvas.remove()
  clearTimeout(idle)
  idle = setTimeout(() => {
    if (!owner) serialized(() => !owner && release())
  }, 10000)
}
window.addEventListener('pagehide', () => {
  if (!owner) serialized(release)
})
function pose(d) {
  if (d.fixed && d.scene === 'blade') return { orbit: 0.095, tilt: 0.19, zoom: 0.64 }
  if (d.fixed && !['thunder', 'hole', 'blade', 'field', 'qi'].includes(d.scene))
    return { orbit: 0, tilt: 0, zoom: 1 }
  return {
    orbit: { thunder: 0.24, hole: 0.35, blade: 0.29, field: 0.36, qi: 0.68 }[d.scene],
    tilt: 0.125,
    zoom: { thunder: 0.94, hole: 0.86, blade: 0.92, field: 0.74, qi: 0.9 }[d.scene],
  }
}
const main = $('#main'),
  nav = $('#nav'),
  tools = $('#tools'),
  crumb = $('#crumb'),
  prefersReduced = matchMedia('(prefers-reduced-motion:reduce)').matches
let saved = []
try {
  saved = JSON.parse(localStorage.getItem('vfx-saved-effects') || '[]')
} catch {}
let onlySaved = false,
  query = '',
  large = matchMedia('(max-width:720px)').matches,
  active = null,
  stop = () => {},
  timeout,
  hovering,
  place = 0
const picks = { type: new Set(), element: new Set(), style: new Set() }
const dimensions = Object.keys(picks)
const selected = () => dimensions.flatMap(k => Array.from(picks[k]))
const notify = msg => {
  const n = $('#notice')
  n.textContent = msg
  n.classList.add('up')
  clearTimeout(timeout)
  timeout = setTimeout(() => n.classList.remove('up'), 2100)
}
function match(d) {
  if (onlySaved && !saved.includes(d.id)) return false
  if (!dimensions.every(k => !picks[k].size || d[k].some(t => picks[k].has(t)))) return false
  const text = [d.name, d.description, d.words, ...d.element, ...d.type, ...d.style].join(' ').toLowerCase()
  return query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .every(q => text.includes(q))
}
function toggleSave(key) {
  saved = saved.includes(key) ? saved.filter(s => s !== key) : [...saved, key]
  try {
    localStorage.setItem('vfx-saved-effects', JSON.stringify(saved))
  } catch {}
  notify(saved.includes(key) ? 'Saved to your collection' : 'Removed from saved')
  navBar()
  if (onlySaved && !active) grid()
  $$('.bookmark').forEach(b => {
    const on = saved.includes(b.dataset.key)
    b.classList.toggle('marked', on)
    b.setAttribute('aria-pressed', String(on))
    b.title = on ? 'Remove from saved' : 'Save effect'
  })
}
const star = (d, c) =>
  '<button class="bookmark ' +
  c +
  (saved.includes(d.id) ? ' marked' : '') +
  '" aria-pressed="' +
  saved.includes(d.id) +
  '" data-key="' +
  d.id +
  '" aria-label="Save ' +
  d.name +
  '" title="' +
  (saved.includes(d.id) ? 'Remove from saved' : 'Save effect') +
  '">' +
  icon('saved') +
  '</button>'
function tags(d, brief = false) {
  const group = k => (brief ? d[k].filter((t, i) => i === 0 || picks[k].has(t)) : d[k])
  return (
    '<div class="tags"><span>' +
    group('type').join(' · ') +
    '</span><i class="dot"></i>' +
    group('element')
      .map(e => '<span class="elname">' + tint(e) + e + '</span>')
      .join('') +
    '<i class="dot"></i><span class="style">' +
    group('style').join(' · ') +
    '</span></div>'
  )
}
const names = { type: 'Effect type', element: 'Element', style: 'Style' }
function tagsFor(key, preferred = {}) {
  const tags = new Set(data.flatMap(d => d[key]))
  return [...Object.keys(preferred).filter(tag => tags.delete(tag)), ...tags]
}
const keys = { type: tagsFor('type', types), element: tagsFor('element', elements), style: tagsFor('style') }
const dimensionFor = t => dimensions.find(k => keys[k].includes(t))
const countLabel = n => n + ' effect' + (n === 1 ? '' : 's')
function navBar() {
  const entry = (k, name, symbol, num, on) =>
    '<button data-go="' +
    k +
    '" aria-pressed="' +
    on +
    '" class="' +
    (on ? 'on' : '') +
    '">' +
    symbol +
    name +
    '<small>' +
    (num ?? (on ? icon('check') : '')) +
    '</small></button>'
  nav.innerHTML =
    entry('all', 'All effects', icon('all'), data.length, !onlySaved && !selected().length) +
    entry('favorites', 'Saved', icon('saved'), saved.length, onlySaved) +
    dimensions
      .map(
        k =>
          '<div class="sub asidehead">' +
          names[k] +
          (picks[k].size ? '<button data-clear="' + k + '">Clear</button>' : '') +
          '</div>' +
          keys[k]
            .map(t =>
              entry(
                t,
                t,
                k === 'type' ? icon(types[t] ?? 'all') : k === 'element' ? tint(t) : '',
                null,
                picks[k].has(t),
              ),
            )
            .join(''),
      )
      .join('') +
    '<button data-go="done">Show ' +
    countLabel(data.filter(match).length) +
    '</button>'
}
function clear() {
  dimensions.forEach(k => picks[k].clear())
  query = ''
  onlySaved = false
}
const closeMenu = () => {
  document.body.classList.remove('open')
  $('#shade').hidden = true
}
$('#menu').innerHTML = icon('menu')
$('#menu').onclick = () => {
  navBar()
  document.body.classList.add('open')
  $('#shade').hidden = false
}
$('#shade').onclick = closeMenu
function library() {
  closeMenu()
  place = 0
  go('/vfx')
}
function filterBy(t, reset) {
  if (reset) picks[reset].clear()
  else {
    const set = picks[dimensionFor(t)]
    if (set.has(t)) set.delete(t)
    else set.add(t)
  }
  if (active) {
    library()
    return
  }
  navBar()
  grid()
  window.scrollTo(0, 0)
}
nav.onclick = e => {
  const b = e.target.closest('button')
  if (!b) return
  const k = b.dataset.go
  if (k === 'done') {
    closeMenu()
    return
  }
  if (k === 'all' || k === 'favorites') {
    clear()
    onlySaved = k === 'favorites'
    library()
    return
  }
  filterBy(k, b.dataset.clear)
}
$('.brand').href = absolute('/vfx')
$('.brand').onclick = e => {
  e.preventDefault()
  clear()
  library()
}
function stopHover() {
  hovering?.()
  hovering = null
}
function showHover(card, item) {
  stopHover()
  if (prefersReduced || !navigator.gpu) return
  const ticket = {},
    surface = card.querySelector('.screen'),
    badge = document.createElement('span')
  let raf = 0
  let cancelled = false
  const wait = setTimeout(async () => {
    badge.className = 'hoverStatus'
    badge.textContent = 'Loading 3D…'
    surface.append(badge)
    try {
      const d = await loadEffect(item)
      if (cancelled) return
      const s = await attach(ticket, d, surface, 576, { t: 0, ...pose(d) })
      if (!s || ticket !== owner) return
      surface.classList.add('rendered')
      badge.textContent = 'Live · WebGPU'
      let prior = performance.now(),
        t = 0
      function tick(now) {
        if (ticket !== owner || document.hidden) return
        if (now - prior >= 31) {
          t = (t + Math.min(0.1, (now - prior) / 1000)) % d.duration
          prior = now
          try {
            s.draw({ t, ...pose(d) })
          } catch (e) {
            console.error(e)
            stopHover()
            return
          }
        }
        raf = requestAnimationFrame(tick)
      }
      raf = requestAnimationFrame(tick)
    } catch (e) {
      if (!cancelled) {
        console.warn(e.message)
        badge.textContent = 'Static preview'
      }
    }
  }, 300)
  hovering = () => {
    cancelled = true
    clearTimeout(wait)
    cancelAnimationFrame(raf)
    surface.classList.remove('rendered')
    badge.remove()
    detach(ticket)
  }
}
function grid() {
  stopHover()
  const filtered = data.filter(match)
  const chosen = selected()
  const title = onlySaved
    ? 'Saved'
    : query.trim()
      ? 'Search results'
      : chosen.length
        ? 'Filtered effects'
        : 'All effects'
  main.innerHTML =
    '<div class="sectiontitle row"><div class="row"><h1>' +
    title +
    '</h1><span>' +
    countLabel(filtered.length) +
    '</span></div>' +
    (filtered.length ? '<span class="hint">' + icon('cursor') + 'Hover for live 3D</span>' : '') +
    '</div>' +
    (chosen.length
      ? '<div class="filter-pills">' +
        chosen
          .map(
            t =>
              '<button data-tag="' + t + '" aria-label="Remove ' + t + '">' + t + icon('close') + '</button>',
          )
          .join('') +
        '<button class="clearTags">Clear filters</button></div>'
      : '') +
    (filtered.length
      ? '<div class="grid ' +
        (large ? 'large' : '') +
        '">' +
        filtered
          .map(
            d =>
              '<article class="card"><a href="' +
              absolute(d.path) +
              '"><div class="screen"><img alt="' +
              d.name +
              ' in the studio" src="' +
              d.cover +
              '"><span class="duration">' +
              d.duration.toFixed(1) +
              's</span></div><div class="row titleLine"><h2>' +
              d.name +
              '</h2></div>' +
              tags(d, true) +
              '<p class="caption">' +
              d.description +
              '</p></a>' +
              star(d, 'save') +
              '</article>',
          )
          .join('') +
        '</div>'
      : '<section class="noresults"><h2>' +
        (onlySaved && !saved.length ? 'No saved effects yet' : 'No matching effects') +
        '</h2><p>' +
        (onlySaved && !saved.length
          ? 'Use the bookmark on an effect to save it.'
          : 'Try another keyword or clear the filters.') +
        '</p><button class="btn" id="reset">Show all effects</button></section>')
  $$('.filter-pills button[data-tag]').forEach(b => (b.onclick = () => filterBy(b.dataset.tag)))
  if ($('.clearTags'))
    $('.clearTags').onclick = () => {
      dimensions.forEach(k => picks[k].clear())
      navBar()
      grid()
    }
  if ($('#reset'))
    $('#reset').onclick = () => {
      clear()
      library()
    }
  $$('.card').forEach((card, i) => {
    const link = card.querySelector('a'),
      show = () => showHover(card, filtered[i])
    link.onpointerenter = e => {
      if (e.pointerType === 'mouse') show()
    }
    link.onpointerleave = stopHover
    link.onfocus = () => {
      if (link.matches(':focus-visible')) show()
    }
    link.onblur = stopHover
    link.onclick = e => {
      if (e.ctrlKey || e.metaKey || e.shiftKey) return
      e.preventDefault()
      place = window.scrollY
      go(filtered[i].path)
    }
  })
}
function browse() {
  crumb.innerHTML =
    '<b>ThreeRT VFX</b><span class="lastArrow">' + icon('next') + '</span><span class="last">Library</span>'
  tools.innerHTML =
    '<label class="search">' +
    icon('search') +
    '<input id="find" aria-label="Search effects" type="search" placeholder="Search effects…" autocomplete="off"><kbd>/</kbd></label><div class="segment">' +
    btn('all', 'Large grid', '') +
    btn('dense', 'Compact grid', '') +
    '</div>'
  const field = $('#find')
  field.value = query
  field.oninput = () => {
    query = field.value
    grid()
  }
  function density(useLarge) {
    large = useLarge
    $$('.segment button').forEach((b, i) => {
      b.classList.toggle('on', large === (i === 0))
      b.setAttribute('aria-pressed', String(large === (i === 0)))
    })
    grid()
  }
  $$('.segment button').forEach((b, i) => (b.onclick = () => density(i === 0)))
  density(large)
}
main.addEventListener('click', e => {
  const b = e.target.closest('.bookmark')
  if (b) toggleSave(b.dataset.key)
})

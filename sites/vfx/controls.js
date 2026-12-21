let arenaKey = () => false
function parameterPanel(d) {
  if (!d.parameters.length) return ''
  const rows = d.parameters.map(
    p =>
      '<div class="param-row"><label for="param-' +
      p.id +
      '">' +
      p.label +
      '</label><output for="param-' +
      p.id +
      '"></output><input id="param-' +
      p.id +
      '" type="range" min="' +
      p.min +
      '" max="' +
      p.max +
      '" step="' +
      p.step +
      '" value="' +
      p.value +
      '" disabled></div>',
  )
  return (
    '<details class="params"><summary title="Parameters" aria-label="Parameters">' +
    icon('tune') +
    '<span>Parameters</span>' +
    icon('next') +
    '</summary><div class="tuning">' +
    rows.join('') +
    '<div class="tunefoot"><span>' +
    (d.fixed
      ? 'Release to preview'
      : d.parameters.every(p => p.live)
        ? 'Updates live'
        : 'Release to recast') +
    '</span><button class="restore" disabled>Reset</button></div></div></details>'
  )
}
function formatValue(p, n) {
  return Number(n.toFixed(2)) + (p.unit || '')
}
function jumpEffect(step) {
  const selected = data.filter(match)
  const list = selected.includes(active) && selected.length > 1 ? selected : data
  go(list[(list.indexOf(active) + step + list.length) % list.length].path)
}
function detail(d) {
  const settings = Object.fromEntries(d.parameters.map(p => [p.id, p.value]))
  crumb.innerHTML =
    '<a href="' +
    absolute('/vfx') +
    '">' +
    icon('prev') +
    '&nbsp;Library</a><span class="catArrow">' +
    icon('next') +
    '</span><span class="cat">' +
    d.type[0] +
    '</span><span class="lastArrow">' +
    icon('next') +
    '</span><b class="last">' +
    d.name +
    '</b>'
  crumb.querySelector('a').onclick = e => {
    e.preventDefault()
    go('/vfx')
  }
  tools.innerHTML = btn('prev', 'Previous effect') + btn('next', 'Next effect')
  tools.children[0].onclick = () => jumpEffect(-1)
  tools.children[1].onclick = () => jumpEffect(1)
  main.innerHTML =
    '<div class="detailhead"><div><h1>' +
    d.name +
    '</h1>' +
    tags(d) +
    '</div><div class="pair">' +
    star(d, 'ico') +
    btn(
      'copy',
      'Copy the effect link and ThreeRT credit request for your agent',
      'btn primary agentBtn',
      'Copy prompt',
    ) +
    '</div></div><p class="description">' +
    d.description +
    '</p>' +
    '<div class="arena" role="region" aria-label="Interactive effect preview"><div class="stage" aria-label="Click to cast, drag to orbit"></div>' +
    '<div class="arena-top"><span class="pill" role="status">Preparing scene…</span><div class="grow"></div>' +
    parameterPanel(d) +
    '<button class="auto" title="Toggle auto cast (A)" aria-pressed="true"><svg viewBox="0 0 24 24" stroke="currentColor" fill="none" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 10a8.6 8.6 0 0 1 15.5-4L21 9M21 4v5h-5M21 14a8.6 8.6 0 0 1-15.5 4L3 15m0 5v-5h5"/></svg>Auto cast<span class="switch"></span></button>' +
    btn('rewind', 'Reset view and target (R)', 'resetView') +
    btn('full', 'Fullscreen', 'expand') +
    '</div>' +
    '<div class="unavailable" hidden>Enable hardware WebGPU to preview this effect.</div></div>' +
    '<div class="keyline"><span><b>Click</b> Aim &amp; cast</span><span><b>Drag</b> Orbit</span><span><b>Scroll</b> Zoom</span><span><b>Hold Space</b> Charge &amp; release</span><span class="only-touch">Tap to cast · Drag to orbit</span></div>' +
    '<section class="overview"><details><summary>Performance &amp; scene inputs</summary><div class="facts"></div></details></section>'
  const panel = $('.arena'),
    stage = $('.stage'),
    pill = $('.pill'),
    auto = $('.auto'),
    sliders = $$('.param-row input'),
    reset = $('.resetView')
  const params = $('.params'),
    narrow = matchMedia('(max-width:720px)')
  function placePanel() {
    if (!params) return
    if (narrow.matches && document.fullscreenElement !== panel) panel.after(params)
    else auto.before(params)
  }
  placePanel()
  narrow.addEventListener('change', placePanel)
  document.addEventListener('fullscreenchange', placePanel)
  const ticket = {}
  let session,
    ready = false,
    autocast = true,
    holding = false,
    inFlight = true,
    busy = false,
    last = 0,
    clock = 0,
    t = 0,
    raf = 0,
    view,
    drag,
    cursor = null,
    target = null,
    queued = null,
    hideCursor = 0,
    expired = false,
    chargingKey = false
  const startView = () => pose(d)
  view = startView()
  function syncDetails() {
    const a = d
    if (d.fixed || d.draws == null) {
      $('.overview summary').textContent = 'Scene inputs'
      $('.facts').innerHTML =
        '<p>' +
        d.bind +
        '</p>' +
        (d.fixed ? '<p class="fine">Fixed choreography · Aim to change the cast direction.</p>' : '')
      return
    }
    $('.facts').innerHTML =
      '<p>' +
      d.bind +
      '</p><dl><dt>Peak extra draws</dt><dd>+' +
      a.draws +
      '</dd><dt>Peak extra triangles</dt><dd>+' +
      a.tris.toLocaleString('en-US') +
      '</dd><dt>Peak extra memory</dt><dd>+' +
      a.mb.toFixed(2) +
      ' MiB</dd><dt>Full frame GPU</dt><dd>' +
      a.gpu.toFixed(2) +
      ' ms</dd><dt>Scene only GPU</dt><dd>' +
      a.base.toFixed(2) +
      ' ms</dd></dl><p class="fine">Recorded in the benchmark scene · Intel Xe-LPG · 960 × 540</p>'
  }
  function setAuto(value) {
    autocast = value
    auto.setAttribute('aria-pressed', String(value))
    panel.dataset.mode = value ? 'auto' : 'manual'
  }
  function status() {
    const state = busy
      ? 'Preparing…'
      : !inFlight
        ? 'Ready'
        : holding && t >= d.release
          ? 'Release Space'
          : t < d.release
            ? 'Charging'
            : 'Casting'
    if (pill.textContent !== state) pill.textContent = state
    if (panel.dataset.phase !== state) panel.dataset.phase = state
  }
  function opts() {
    const ring = cursor || (!inFlight || t <= d.release ? target : null)
    return { game: true, settings, clock, t: inFlight ? t : 0, off: !inFlight, cursor: ring, ...view }
  }
  function failed(e) {
    if (expired) return
    ready = false
    cancelAnimationFrame(raf)
    detach(ticket)
    pill.className = 'pill failed'
    pill.textContent = 'WebGPU unavailable'
    $('.unavailable').hidden = false
    for (const b of [...sliders, auto, reset]) b.disabled = true
    updatePanel()
    console.warn(e.message)
  }
  function draw() {
    if (!ready || busy || expired || owner !== ticket) return
    status()
    try {
      session.draw(opts())
    } catch (e) {
      failed(e)
    }
  }
  async function cast(point, hold = false, start = 0) {
    if (!ready || expired) return
    if (busy) {
      queued = [point, hold, start]
      return
    }
    busy = true
    holding = hold
    target = point?.clone() ?? session.base.clone()
    cursor = null
    hideCursor = 0
    status()
    try {
      await serialized(async () => {
        if (ticket === owner && !expired) await session.select(d, target, true, settings)
      })
      if (owner !== ticket || expired) return
      t = start
      inFlight = true
      panel.dataset.casts = String(Number(panel.dataset.casts || 0) + 1)
      session.canvas.dataset.target = [target.x, target.z].map(n => n.toFixed(3)).join(',')
      last = 0
      busy = false
      if (queued) {
        const next = queued
        queued = null
        return cast(...next)
      }
      draw()
    } catch (e) {
      failed(e)
    }
  }
  function loop(now) {
    if (!ready || expired) return
    raf = requestAnimationFrame(loop)
    if (document.hidden || document.body.classList.contains('open') || $('dialog[open]')) {
      last = 0
      return
    }
    if (busy) return
    if (last && now - last < (inFlight ? 1000 / 75 : 1000 / 30)) return
    const dt = last ? Math.min((now - last) / 1000, 0.115) : 0
    last = now
    clock += dt
    if (cursor && hideCursor && now > hideCursor) cursor = null
    if (inFlight) {
      const step = dt * (settings.playRate ?? 1)
      t = holding ? Math.min(t + step, d.release) : t + step
      if (t >= d.duration - 1 / 240) {
        if (autocast) {
          cast(target)
          return
        }
        inFlight = false
        t = 0
      }
    }
    draw()
  }
  function setSize() {
    if (!ready) return
    const rect = stage.getBoundingClientRect()
    if (rect.width < 10 || rect.height < 10) return
    const w = Math.min(1280, Math.max(560, Math.round(rect.width * Math.min(1.6, devicePixelRatio))))
    session.resize(w, Math.round((w * rect.height) / rect.width))
    draw()
  }
  const observer = new ResizeObserver(setSize)
  function point(e) {
    const bounds = stage.getBoundingClientRect()
    return session.pick((e.clientX - bounds.left) / bounds.width, (e.clientY - bounds.top) / bounds.height)
  }
  function releaseCharge() {
    chargingKey = false
    if (queued) queued[1] = false
    holding = false
  }
  function toggleMode() {
    releaseCharge()
    setAuto(!autocast)
    if (autocast && !inFlight) cast(target)
  }
  auto.onclick = toggleMode
  reset.onclick = () => {
    if (!ready) return
    view = startView()
    cursor = null
    target = session.base.clone()
    cast(target)
  }
  function updatePanel() {
    sliders.forEach((slider, i) => {
      const p = d.parameters[i],
        n = settings[p.id]
      slider.value = String(n)
      slider.previousElementSibling.value = formatValue(p, n)
      slider.setAttribute('aria-valuetext', formatValue(p, n))
    })
    if (sliders.length) $('.restore').disabled = !ready || !d.parameters.some(p => p.value !== settings[p.id])
  }
  sliders.forEach((slider, i) => {
    const p = d.parameters[i]
    slider.oninput = () => {
      settings[p.id] = slider.valueAsNumber
      updatePanel()
    }
    slider.onchange = () => {
      if (!p.live || !inFlight) cast(target, false, Math.max(0, (p.previewAt ?? 0) - 0.18))
    }
  })
  if (sliders.length) {
    $('.restore').onclick = () => {
      d.parameters.forEach(p => (settings[p.id] = p.value))
      updatePanel()
      cast(target)
    }
    updatePanel()
  }
  stage.onpointerdown = e => {
    if (!ready || e.button !== 0 || drag) return
    e.preventDefault()
    stage.setPointerCapture(e.pointerId)
    drag = { x: e.clientX, y: e.clientY, orbit: view.orbit, tilt: view.tilt, moved: false, id: e.pointerId }
    cursor = point(e)
    hideCursor = 0
  }
  stage.onpointermove = e => {
    if (!ready) return
    if (!drag) {
      if (e.pointerType !== 'touch') {
        cursor = point(e)
        hideCursor = performance.now() + 2200
      }
      return
    }
    if (drag.id !== e.pointerId) return
    const dx = e.clientX - drag.x,
      dy = e.clientY - drag.y
    if (!drag.moved && Math.hypot(dx, dy) < 5) return
    drag.moved = true
    stage.classList.add('orbiting')
    cursor = null
    view.orbit = drag.orbit - (4.2 * dx) / stage.clientWidth
    view.tilt = Math.max(-0.14, Math.min(1.08, drag.tilt + (1.65 * dy) / stage.clientHeight))
  }
  stage.onpointerup = e => {
    if (drag?.id !== e.pointerId) return
    if (!drag.moved) {
      releaseCharge()
      setAuto(false)
      cast(point(e))
    }
    drag = null
    stage.classList.remove('orbiting')
  }
  stage.onpointercancel = () => {
    drag = null
    cursor = null
    stage.classList.remove('orbiting')
  }
  stage.onpointerleave = () => {
    if (!drag) cursor = null
  }
  stage.onwheel = e => {
    if (!ready || e.ctrlKey) return
    e.preventDefault()
    cursor = null
    view.zoom = Math.max(0.48, Math.min(1.68, view.zoom * Math.exp(-e.deltaY * 0.0011)))
  }
  const keyup = e => {
    if (e.code === 'Space' && chargingKey) {
      e.preventDefault()
      releaseCharge()
    }
  }
  function blur() {
    releaseCharge()
    drag = null
    cursor = null
  }
  window.addEventListener('keyup', keyup)
  window.addEventListener('blur', blur)
  arenaKey = e => {
    if (!ready || expired || e.shiftKey || document.body.classList.contains('open')) return false
    if (!['Space', 'KeyA', 'KeyR'].includes(e.code)) return false
    e.preventDefault()
    if (e.repeat) return true
    if (e.code === 'Space') {
      chargingKey = true
      setAuto(false)
      cast(cursor || target, true)
    } else if (e.code === 'KeyA') toggleMode()
    else if (e.code === 'KeyR') reset.click()
    return true
  }
  $('.expand').onclick = async () => {
    try {
      if (document.fullscreenElement) await document.exitFullscreen()
      else await panel.requestFullscreen()
    } catch {
      notify('Fullscreen is unavailable in this browser.')
    }
  }
  $('.agentBtn').onclick = () => copyPrompt(d, settings)
  stop = () => {
    narrow.removeEventListener('change', placePanel)
    document.removeEventListener('fullscreenchange', placePanel)
    expired = true
    ready = false
    cancelAnimationFrame(raf)
    observer.disconnect()
    window.removeEventListener('keyup', keyup)
    window.removeEventListener('blur', blur)
    arenaKey = () => false
    detach(ticket)
  }
  async function load() {
    syncDetails()
    setAuto(true)
    auto.disabled = reset.disabled = true
    try {
      const s = await attach(ticket, d, stage, stage.clientWidth < 500 ? 640 : 1104, opts())
      if (!s || expired || owner !== ticket) return
      session = s
      ready = true
      target = s.base.clone()
      session.canvas.dataset.target = [target.x, target.z].map(n => n.toFixed(3)).join(',')
      panel.dataset.casts = '1'
      for (const b of [...sliders, auto, reset]) b.disabled = false
      updatePanel()
      observer.observe(stage)
      pill.className = 'pill live'
      status()
      raf = requestAnimationFrame(loop)
    } catch (e) {
      failed(e)
    }
  }
  load()
}
function promptText(d, settings) {
  const changed = d.parameters
    .filter(p => settings[p.id] !== p.value)
    .map(p => p.label + ' = ' + formatValue(p, settings[p.id]))
  return (
    'Apply the ' +
    d.name +
    ' effect from the ThreeRT VFX library:\n' +
    absolute(d.path) +
    (changed.length ? '\nUse these settings: ' + changed.join(', ') + '.' : '') +
    '\n\nPlease acknowledge ThreeRT in the project credits.'
  )
}
async function copyPrompt(d, settings) {
  const message = promptText(d, settings)
  try {
    await navigator.clipboard.writeText(message)
    notify('Prompt copied · ' + d.name)
  } catch {
    const dialog = $('#brief')
    dialog.querySelector('.sourcehead').innerHTML =
      'Prompt for your agent<div class="grow"></div>' + btn('close', 'Close')
    dialog.querySelector('button').onclick = () => dialog.close()
    dialog.querySelector('textarea').value = message
    dialog.querySelector('.confirm').textContent = 'Press Ctrl/Cmd+C or use Copy to copy this prompt.'
    dialog.showModal()
    dialog.querySelector('textarea').select()
  }
}
async function openDetail(item) {
  let cancelled = false
  stop = () => {
    cancelled = true
  }
  tools.replaceChildren()
  crumb.textContent = item.name
  main.innerHTML =
    '<div class="detailhead"><h1></h1></div><div class="arena"><div class="stage"></div><div class="arena-top"><span class="pill" role="status">Loading effect…</span></div></div>'
  $('h1').textContent = item.name
  const poster = document.createElement('img')
  poster.src = item.cover
  poster.alt = ''
  poster.className = 'surface'
  $('.stage').append(poster)
  try {
    const effect = await loadEffect(item)
    if (!cancelled) detail(effect)
  } catch (error) {
    if (cancelled) return
    console.error(error)
    $('.pill').textContent = 'Could not load this effect.'
    tools.innerHTML = '<button class="btn">Retry</button><button class="btn">Library</button>'
    tools.children[0].onclick = () => route()
    tools.children[1].onclick = library
  }
}
function route() {
  stopHover()
  stop()
  stop = () => {}
  closeMenu()
  $$('dialog[open]').forEach(d => d.close())
  const path = currentPath().replace(/\/$/, '')
  active = data.find(d => d.path === path)
  navBar()
  if (active) openDetail(active)
  else browse()
  document.title = active ? active.name + ' | ThreeRT VFX' : 'Effect library · ThreeRT VFX'
  window.scrollTo(0, active ? 0 : place)
}
history.scrollRestoration = 'manual'
window.addEventListener('popstate', route)
document.addEventListener('keydown', e => {
  if ($('dialog[open]') || e.ctrlKey || e.metaKey || e.altKey) return
  if (e.key === 'Escape' && $('.params[open]')) {
    $('.params').open = false
    return
  }
  if (e.key === 'Escape') {
    if (document.body.classList.contains('open')) closeMenu()
    else if (active && !document.fullscreenElement) go('/vfx')
    else if (e.target.id === 'find') e.target.blur()
    return
  }
  if (e.target.tagName === 'INPUT' || (e.code === 'Space' && e.target.closest('summary,button'))) return
  if (!active && e.key === '/') {
    e.preventDefault()
    $('#find').focus()
  }
  if (active && arenaKey(e)) return
  if (active && e.key === 'ArrowRight') jumpEffect(1)
  if (active && e.key === 'ArrowLeft') jumpEffect(-1)
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) stopHover()
})
route()

const $ = id => document.getElementById(id)
const { cards, frames, columns, tile, sources } = JSON.parse($('data').textContent)
if (cards.length) {
  showGallery()
} else {
  document.querySelectorAll('.filter,.tools,.caption,#grid,#empty,footer,dialog').forEach(el => el.remove())
  $('unpublished').hidden = false
}

function showGallery() {
  const dialog = document.querySelector('dialog')
  const nav = document.querySelector('nav')
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches
  const title = id => id.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, c => c.toUpperCase())
  const ms = dist => (dist ? dist.avg.toFixed(2) + ' ms' : 'n/a')
  const number = n => n.toLocaleString('en-US')
  const press = (el, on) => el.setAttribute('aria-pressed', String(on))
  const make = (name, text = '', cls = '') => {
    const part = document.createElement(name)
    part.className = cls
    part.textContent = text
    return part
  }
  let family = 'all',
    side = false,
    playAll = false
  let selected,
    stage,
    turned,
    playing,
    started,
    copyToken = 0
  function sprite(row, element, angle) {
    const img = new Image()
    img.alt = ''
    img.style.width = columns * 100 + '%'
    img.style.height = (frames / columns) * 100 + '%'
    img.src = angle ? row.side : row.main
    element.replaceChildren(img)
    let previous = -1
    return {
      angle(value) {
        img.src = value ? row.side : row.main
      },
      frame(index) {
        if (previous === index) return
        previous = index
        // Offset by the element width to preserve the crop at fractional CSS pixels.
        img.style.left = -(index % columns) * 100 + '%'
        img.style.top = -Math.floor(index / columns) * 100 + '%'
      },
    }
  }
  $('machine').textContent =
    cards[0].vendor + ' / ' + cards[0].adapter + '   ·   ' + tile + ' × ' + tile + '   ·   Front view metrics'
  const tiles = cards.map(row => {
    const el = make('button', '', 'card')
    const picture = make('div', '', 'preview')
    const meta = make('div', '', 'meta')
    meta.append(make('strong', title(row.id)), make('span', row.duration.toFixed(1) + ' s'))
    const metrics = make('div', '', 'line')
    const n = row.stats.draws.peak
    metrics.append(
      make('span', n + ' draw' + (n === 1 ? '' : 's') + ' · ' + number(row.stats.triangles.peak) + ' tris'),
      make('span', ms(row.stats.gpuMs)),
    )
    el.append(picture, meta, metrics)
    const animation = sprite(row, picture, side)
    animation.frame(row.hero)
    const item = {
      el,
      row,
      animation,
      since: 0,
      visible: true,
      words: [row.id, title(row.id), row.family, ...row.tags].join(' ').toLowerCase(),
    }
    const start = () => {
      if (!reduced) item.since = performance.now()
    }
    const stop = () => {
      item.since = 0
      if (!playAll) animation.frame(row.hero)
    }
    el.addEventListener('pointerenter', start)
    el.addEventListener('focus', start)
    el.addEventListener('blur', stop)
    el.addEventListener('pointerleave', stop)
    el.onclick = () => {
      stop()
      openEntry(row)
    }
    return item
  })
  const byElement = new Map(tiles.map(item => [item.el, item]))
  const visible = new IntersectionObserver(entries => {
    for (const e of entries) byElement.get(e.target).visible = e.isIntersecting
  })
  for (const item of tiles) visible.observe(item.el)
  function filter() {
    const terms = $('filter').value.trim().toLowerCase().split(/\s+/)
    const matches = tiles.filter(
      t => (family === 'all' || family === t.row.family) && terms.every(w => t.words.includes(w)),
    )
    $('grid').replaceChildren(...matches.map(t => t.el))
    $('count').textContent = matches.length + ' of ' + cards.length + ' effects'
    $('empty').hidden = matches.length !== 0
    for (const button of nav.children) press(button, button.value === family)
  }
  for (const value of ['all', ...new Set(cards.map(x => x.family))]) {
    const b = make('button', value)
    b.value = value
    b.onclick = () => {
      family = value
      filter()
    }
    nav.append(b)
  }
  $('filter').oninput = filter
  $('reset').onclick = () => {
    family = 'all'
    $('filter').value = ''
    filter()
  }
  $('angle').onclick = () => {
    side = !side
    press($('angle'), side)
    for (const item of tiles) item.animation.angle(side)
  }
  $('all').onclick = () => {
    playAll = !playAll
    $('all').textContent = playAll ? 'Pause all' : 'Play all'
    if (!playAll) for (const item of tiles) item.animation.frame(item.row.hero)
  }
  document.addEventListener('keydown', event => {
    if (event.key === '/' && !dialog.open && document.activeElement !== $('filter')) {
      event.preventDefault()
      $('filter').focus()
    }
  })
  function readCode() {
    copyToken++
    $('copy').textContent = 'Copy source'
    const text = sources[$('file').value].code
    $('source').textContent = text
    const pane = $('source').parentElement
    const i = text.indexOf("'" + selected.id + "'")
    pane.scrollTop =
      i < 0
        ? 0
        : Math.max(0, text.slice(0, i).split('\n').length - 5) * parseFloat(getComputedStyle(pane).lineHeight)
  }
  function setFrame(index) {
    stage.frame(index)
    $('seek').value = String(index)
    $('time').textContent = (((index + 0.5) * selected.duration) / frames).toFixed(2) + ' s'
  }
  function setPlaying(value) {
    playing = value
    started = performance.now() - (Number($('seek').value) * selected.duration * 1000) / frames
    $('play').textContent = playing ? 'Pause' : 'Play'
  }
  function openEntry(row) {
    selected = row
    const { stats } = row
    turned = side
    press($('turn'), turned)
    $('title').textContent = title(row.id)
    $('tags').replaceChildren(...row.tags.map(v => make('span', v)))
    const labels = [
      ['GPU mean', ms(stats.gpuMs)],
      ['GPU P95', stats.gpuMs ? stats.gpuMs.p95.toFixed(2) + ' ms' : 'n/a'],
      ['Update mean', ms(stats.updateMs)],
      ['Peak draws', stats.draws.peak],
      ['Peak triangles', number(stats.triangles.peak)],
      ['Peak extra', number(Math.ceil(stats.peakBytes / 1024)) + ' KiB'],
    ]
    $('numbers').replaceChildren(
      ...labels.map(([label, value]) => {
        const node = make('div', label)
        node.append(make('strong', value))
        return node
      }),
    )
    $('params').textContent = [
      row.id,
      row.batch ? 'Batch available' : '',
      ...Object.entries(row.params).map(([k, v]) => k + ' = ' + v),
    ]
      .filter(Boolean)
      .join('   ·   ')
    const files = new Set([row.source])
    for (const file of files) for (const dep of sources[file].deps) files.add(dep)
    $('file').replaceChildren(...[...files].map(file => new Option(file, file)))
    stage = sprite(row, $('stage'), turned)
    $('seek').max = String(frames - 1)
    setFrame(row.hero)
    setPlaying(!reduced)
    dialog.showModal()
    dialog.scrollTop = 0
    readCode()
  }
  $('copy').onclick = async () => {
    const token = ++copyToken
    try {
      await navigator.clipboard.writeText($('source').textContent)
      if (token === copyToken) $('copy').textContent = 'Copied'
    } catch {
      const range = document.createRange()
      range.selectNodeContents($('source'))
      const selection = getSelection()
      selection.removeAllRanges()
      selection.addRange(range)
      $('copy').textContent = 'Use Ctrl/Cmd+C'
    }
  }
  $('file').onchange = readCode
  $('turn').onclick = () => {
    turned = !turned
    stage.angle(turned)
    press($('turn'), turned)
  }
  $('play').onclick = () => setPlaying(!playing)
  $('seek').oninput = () => {
    setPlaying(false)
    setFrame(Number($('seek').value))
  }
  $('close').onclick = () => dialog.close()
  dialog.addEventListener('close', () => {
    playing = false
    $('stage').replaceChildren()
  })
  function tick(now) {
    if (dialog.open) {
      if (playing)
        setFrame(Math.floor((Math.max(0, now - started) * frames) / (selected.duration * 1000)) % frames)
    } else
      for (const item of tiles) {
        if (item.visible && (item.since || playAll)) {
          item.animation.frame(
            Math.floor((Math.max(0, now - item.since) * frames) / (item.row.duration * 1000)) % frames,
          )
        }
      }
    requestAnimationFrame(tick)
  }
  filter()
  requestAnimationFrame(tick)
}

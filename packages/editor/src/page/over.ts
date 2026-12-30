// What lies over the game's picture: its texts, buttons and gauges are elements of the page and in no scene.

/** Around an element, so many of those that hold it are named. */
const AROUND = 3
const PICTURES = /^(img|svg|video|canvas|input|button|select|textarea|progress|meter)$/

const SEEN = { opacityProperty: true, visibilityProperty: true }

/** The words that one can read there. `innerText` would have those, too, that have faded or been moved away. */
export function wordsOf(el: Element | null): string {
  if (!el) return ''
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let out = ''
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    if (!n.textContent!.trim() || !n.parentElement?.checkVisibility(SEEN)) continue
    range.selectNodeContents(n)
    const { left, right, top, bottom } = range.getBoundingClientRect()
    // Some are shrunk to nothing until they are needed.
    const seen = right > Math.max(left, 0) && bottom > Math.max(top, 0)
    if (seen && left < innerWidth && top < innerHeight) out += ` ${n.textContent}`
  }
  return out.replace(/\s+/g, ' ').trim()
}
const named = (el: Element) =>
  `${el.localName}${el.id ? `#${el.id}` : ''}${[...el.classList]
    .slice(0, 3)
    .map(c => `.${c}`)
    .join('')}`

/** Whether it shows something of its own. A sheet over the whole window that only holds others does not. */
function shows(el: Element): boolean {
  if (!el.checkVisibility(SEEN)) return false
  if ([...el.childNodes].some(n => n.nodeType === Node.TEXT_NODE && n.textContent!.trim())) return true
  const { width, height } = el.getBoundingClientRect()
  if (width * height > (innerWidth * innerHeight) / 4) return false
  const { backgroundColor, backgroundImage, borderStyle } = getComputedStyle(el)
  const clear = backgroundColor === 'transparent' || /, 0\)$/.test(backgroundColor)
  return PICTURES.test(el.localName) || !clear || backgroundImage !== 'none' || borderStyle !== 'none'
}

/** The element at a point of the window, in words, if it is over the game's picture. */
export function over(x: number, y: number, game: Element | undefined): string | undefined {
  // Most of them let the pointer through to the game.
  const solid = new CSSStyleSheet()
  solid.replaceSync('* { pointer-events: auto !important }')
  const sheets = [...document.adoptedStyleSheets]
  document.adoptedStyleSheets = [...sheets, solid]
  const all = document.elementsFromPoint(x, y)
  document.adoptedStyleSheets = sheets
  const at = all.indexOf(game ?? document.querySelector('canvas')!)
  // Beside the picture, or before there is one, there is only the page.
  const el = (at < 0 ? all : all.slice(0, at)).find(shows)
  if (!el) return
  const path: string[] = []
  for (let e: Element | null = el; e && e !== document.body && path.length <= AROUND; e = e.parentElement)
    path.unshift(named(e))
  const words = wordsOf(el).slice(0, 160)
  return `${path.join(' > ')}${words && ` "${words}"`}`
}

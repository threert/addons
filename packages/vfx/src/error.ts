/** Source-relative JSON Pointer. */
export function child(base: string, key: string | number): string {
  return base + '/' + String(key).replaceAll('~', '~0').replaceAll('/', '~1')
}
export class EffectError extends TypeError {
  readonly pointer: string
  readonly expected: string
  constructor(pointer: string, message: string) {
    super('VFX ' + pointer + ' · ' + message)
    this.name = 'EffectError'
    this.pointer = pointer
    this.expected = message
  }
}
export function fail(path: string, message: string): never {
  throw new EffectError(path, message)
}
export function check(ok: unknown, path: string, message: string): asserts ok {
  if (!ok) fail(path, message)
}

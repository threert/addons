import assert from 'node:assert/strict'

/** Exercise the same setter contract as bounded scalar controls and ensure
 * writes cannot smuggle in a caller-owned, subsequently mutable array. */
export function checkVector(material: object, name: string, { min, max }: { min: number; max: number }) {
  const get = () => Reflect.get(material, name)
  const put = (value: unknown) => Reflect.set(material, name, value)
  for (const value of [
    [min, min, min],
    [max, max, max],
    [max, min, (max + min) / 2],
  ]) {
    const before = [...value]
    assert(put(value))
    value[0] = -999
    assert.deepEqual(get(), before)
    assert(Object.isFrozen(get()))
  }
  const before = get()
  const sparse = [0, 0, 0]
  Reflect.deleteProperty(sparse, '1')
  for (const invalid of [
    NaN,
    Infinity,
    null,
    '1',
    1,
    [0],
    [0, 0, 0, 0],
    [NaN, 0, 0],
    [0, min - 0.1, 0],
    [max + 0.1, 0, 0],
    [0, 0, '1'],
    sparse,
  ]) {
    assert.throws(() => put(invalid), { code: 'PARAM_TYPE', path: '/inputs/' + name })
    assert.deepEqual(get(), before)
  }
}

/** Immutable device programs only. Keys are exact WGSL and entry points for
 * one explicit layout family. A failed job never poisons a later attempt.
 * The source size bound is in UTF-16 bytes, independent of driver residency. */
export function pipelineVariants<T>(capacity: number, bytes: number) {
  if (!Number.isSafeInteger(capacity) || capacity < 1 || !Number.isSafeInteger(bytes) || bytes < 1)
    throw RangeError('Expected positive pipeline cache limits')
  function create() {
    const entries = new Map<string, Promise<T>>()
    let used = 0
    function drop(key: string) {
      if (entries.delete(key)) used -= key.length * 2
    }
    function find(key: string) {
      const found = entries.get(key)
      if (found) {
        entries.delete(key)
        entries.set(key, found)
      }
      return found
    }
    function keep(key: string, job: Promise<T>) {
      if (key.length * 2 > bytes) return job
      drop(key)
      while (entries.size >= capacity || used + key.length * 2 > bytes) drop(entries.keys().next().value!)
      entries.set(key, job)
      used += key.length * 2
      void job.catch(() => {
        if (entries.get(key) === job) drop(key)
      })
      return job
    }
    return { find, keep }
  }
  const devices = new WeakMap<GPUDevice, ReturnType<typeof create>>()
  return (device: GPUDevice) => {
    let value = devices.get(device)
    if (!value) {
      value = create()
      devices.set(device, value)
      void device.lost.then(() => devices.delete(device))
    }
    return value
  }
}

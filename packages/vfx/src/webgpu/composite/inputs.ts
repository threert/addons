/** A required per-play binding. The marker is never passed to a component. */
declare const binding: unique symbol
export class RequiredInput<T> {
  declare readonly [binding]: T
}
export function requiredInput<T>() {
  return new RequiredInput<T>()
}
export function isRequiredInput(value: unknown): boolean {
  return value instanceof RequiredInput
}
export type InputValues<I> = { [K in keyof I]: I[K] extends RequiredInput<infer V> ? V : I[K] }
export type RequiredKeys<I> = { [K in keyof I]-?: I[K] extends RequiredInput<unknown> ? K : never }[keyof I]
export type PlayOnly<I> = string extends keyof I ? I : { [K in keyof I]: RequiredInput<I[K]> }

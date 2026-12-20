// Shared recursive input types. A uint can be read as a float. Fields have no uint variant.
type Vec3 = readonly [number, number, number]
export type FieldType = 'float' | 'vec3'
export type DataType = FieldType | 'uint'
export type DataShape = Readonly<Record<string, DataType>>
export type DataValue<T extends DataType> = T extends 'vec3' ? Vec3 : number
export type ParticleInput =
  'index' | 'age' | 'lifetime' | 'delta' | 'time' | 'position' | 'velocity' | 'normal' | 'tint' | 'gain'
type ParticleInputOf<T extends DataType> = T extends 'vec3'
  ? 'position' | 'velocity' | 'normal' | 'tint'
  : T extends 'uint'
    ? 'index'
    : Exclude<ParticleInput, 'position' | 'velocity' | 'normal' | 'tint'>
export type Comparison = 'lt' | 'lte' | 'gt' | 'gte' | 'eq' | 'ne'
export type DataCondition =
  | { [K in Comparison]: { [P in K]: readonly [DataRead<'float'>, DataRead<'float'>] } }[Comparison]
  | { and: readonly [DataCondition, DataCondition] }
  | { or: readonly [DataCondition, DataCondition] }
  | { not: DataCondition }
type Pair<T extends DataType> = readonly [DataRead<T>, DataRead<T>]
type Scale =
  | Pair<'vec3'>
  | readonly [DataRead<'vec3'>, DataRead<'float'>]
  | readonly [DataRead<'float'>, DataRead<'vec3'>]
/** Attributes, module arguments, publications and outputs use the same expression language. */
export type DataRead<T extends DataType = DataType> = T extends DataType
  ?
      | DataValue<T>
      | { particle: ParticleInputOf<T> }
      | { attribute: string }
      | { param: string }
      | (T extends 'uint' ? never : { field: string; at?: DataRead<'vec3'> })
      | { table: string; column: string; row?: number | 'particle' | 'batch' }
      | { channel: string; column: string; source?: string; fallback: DataValue<T> }
      | { if: readonly [DataCondition, DataRead<T>, DataRead<T>] }
      | { add: Pair<T> }
      | { min: Pair<T> }
      | { max: Pair<T> }
      | { mul: T extends 'vec3' ? Scale : Pair<T> }
      | { clamp: readonly [DataRead<T>, DataRead<T>, DataRead<T>] }
      | (T extends 'uint'
          ? never
          :
              | { sub: Pair<T> }
              | { div: T extends 'vec3' ? Scale : Pair<T> }
              | { mix: readonly [DataRead<T>, DataRead<T>, DataRead<'float'>] }
              | { smoothstep: readonly [DataRead<T>, DataRead<T>, DataRead<T>] }
              | (T extends 'vec3'
                  ?
                      | { normalize: DataRead<'vec3'> }
                      | { vec3: readonly [DataRead<'float'>, DataRead<'float'>, DataRead<'float'>] }
                      | { clamp: readonly [DataRead<'vec3'>, DataRead<'float'>, DataRead<'float'>] }
                      | { smoothstep: readonly [DataRead<'float'>, DataRead<'float'>, DataRead<'vec3'>] }
                      | { mix: readonly [DataRead<'vec3'>, DataRead<'vec3'>, DataRead<'vec3'>] }
                  :
                      | { dot: Pair<'vec3'> }
                      | { length: DataRead<'vec3'> }
                      | { component: readonly [DataRead<'vec3'>, 0 | 1 | 2] }))
  : never

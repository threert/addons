/** Keep the existing identity vec4u and all public flags intact. In an
 * authored pool, bits 8..27 store the original sub-tick birth offset in
 * millionths of a tick. Device events and native bursts use a zero offset. */
export const particleFlagsMask = 0xff
export const birthPhaseShift = 8
export const birthPhaseMask = 0xfffff << birthPhaseShift

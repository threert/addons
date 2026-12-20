// Limit the pre-budget candidate stream to 96 MiB (+36 MiB for optional affine
// transforms). Planning and runtime must agree before selecting the host path.
export const maxCandidates = 1 << 20
export const defaultMaxParticles = 65536

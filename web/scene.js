// Shared perspective for the background layers (scenery and highway road).
export const HORIZON_FRAC = 0.03;  // horizon line, as a fraction of the viewport height from the top
export const VANISH_X_FRAC = 0.5;  // vanishing point, as a fraction of the viewport width
export const DEPTH_SCALE = 1.0;    // d in y = horizon + (near - horizon) * d / (d + z)
export function depthFactor(z, d = DEPTH_SCALE) { return d / (d + Math.max(0, z)); }

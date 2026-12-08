// Display-referred grays: the custom water shader and tone-mapped terrain
// finish in the same color space. Depth is shown by geometry and contours,
// while one base gray covers the entire sea in each theme.
export const SEA_FLAT_LIGHT = 0.45 / Math.hypot(0.8, 0.45, 0.4);
const THEMES = {
  dark: { base: 0.195, relief: 0.045 },
  light: { base: 0.71, relief: 0.07 },
};

export function seaShade(light: boolean, hillshade = SEA_FLAT_LIGHT) {
  const palette = light ? THEMES.light : THEMES.dark;
  return (
    palette.base +
    palette.relief * (Math.max(0, Math.min(1, hillshade)) - SEA_FLAT_LIGHT)
  );
}

const glsl = (value: number) => value.toFixed(8);
export const SEA_PALETTE_GLSL = `
  vec3 seaPalette(float hillshade, float lightMode) {
    float relief = clamp(hillshade, 0., 1.) - ${glsl(SEA_FLAT_LIGHT)};
    float darkShade = ${glsl(THEMES.dark.base)} + ${glsl(THEMES.dark.relief)} * relief;
    float lightShade = ${glsl(THEMES.light.base)} + ${glsl(THEMES.light.relief)} * relief;
    return vec3(mix(darkShade, lightShade, lightMode));
  }
`;

import * as THREE from 'three'

export interface SourceAtlas { grid: number; inner: number; gutter: number; cell: number; size: number; colorUrl: string; normalUrl: string; averageColors: number[] }

/** One shared pair of source atlases works across merged and instanced meshes. */
export function applySourceAtlas(material: THREE.MeshStandardMaterial, atlas: SourceAtlas, color: THREE.Texture, normals: THREE.Texture, average: THREE.Texture): void {
  material.color.set('#ffffff')
  material.onBeforeCompile = shader => {
    shader.uniforms.sourceColor = { value: color }
    shader.uniforms.sourceNormal = { value: normals }
    shader.uniforms.sourceAverage = { value: average }
    shader.vertexShader = `attribute vec2 sourceUv;
attribute float sourceTile;
varying vec2 vSourceUv;
varying float vSourceTile;
varying vec3 vSourceWorld;
` + shader.vertexShader
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', `#include <project_vertex>
vSourceUv = sourceUv; vSourceTile = sourceTile;
vec4 surfacePoint = vec4(transformed, 1.0);
#ifdef USE_INSTANCING
  surfacePoint = instanceMatrix * surfacePoint;
#endif
vSourceWorld = (modelMatrix * surfacePoint).xyz;
`)
    shader.fragmentShader = `uniform sampler2D sourceColor;
uniform sampler2D sourceNormal;
uniform sampler2D sourceAverage;
varying vec2 vSourceUv;
varying float vSourceTile;
varying vec3 vSourceWorld;
vec2 atlasUv(vec2 uv, float tile) {
  vec2 cell = vec2(mod(tile, ${atlas.grid}.0), floor(tile / ${atlas.grid}.0));
  vec2 p = (cell * ${atlas.cell}.0 + ${atlas.gutter}.0 + fract(uv) * ${atlas.inner}.0) / ${atlas.size}.0;
  return vec2(p.x, 1.0 - p.y);
}

` + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
vec2 surfaceUv = vSourceUv;
if (vSourceTile < 7.5) {
  vec3 axes = abs(normalize(cross(dFdx(vSourceWorld), dFdy(vSourceWorld))));
  surfaceUv = (axes.y > axes.x && axes.y > axes.z) ? vSourceWorld.xz : (axes.x > axes.z ? vSourceWorld.zy : vSourceWorld.xy);
  surfaceUv *= 0.25;
}
float tileId = floor(vSourceTile + 0.5);
vec2 sourceCoord = atlasUv(surfaceUv, tileId);
// Explicit gradients avoid a false coarse mip at repeating UV boundaries.
vec2 sourceDx = dFdx(surfaceUv) * vec2(1.0, -1.0) * ${atlas.inner / atlas.size};
vec2 sourceDy = dFdy(surfaceUv) * vec2(1.0, -1.0) * ${atlas.inner / atlas.size};
// Gutters remain independent through mip level 3; clamp deeper filtering to
// each tile's average rather than allowing neighboring materials to bleed.
float footprint = max(length(sourceDx), length(sourceDy)) * ${atlas.size}.0;
float safeScale = min(1.0, 8.0 / max(footprint, 0.0001));
vec3 tileAverage = texture2D(sourceAverage, vec2((mod(tileId, ${atlas.grid}.0) + 0.5) / ${atlas.grid}.0, 1.0 - (floor(tileId / ${atlas.grid}.0) + 0.5) / ${atlas.grid}.0)).rgb;
diffuseColor.rgb *= mix(textureGrad(sourceColor, sourceCoord, sourceDx * safeScale, sourceDy * safeScale).rgb, tileAverage, smoothstep(4.0, 16.0, footprint));
`)
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
// Fade fine normals in the distance to keep tactical overviews calm.
float detailStrength = 0.65 * (1.0 - smoothstep(100.0, 320.0, length(vViewPosition)));
if (detailStrength > 0.001 && vSourceTile > 7.5) {
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
  vec2 st0 = dFdx(vSourceUv), st1 = dFdy(vSourceUv);
  vec3 t = q0 * st1.y - q1 * st0.y;
  vec3 b = -q0 * st1.x + q1 * st0.x;
  float inverseScale = inversesqrt(max(max(dot(t,t), dot(b,b)), 1e-12));
  // Source tangent normal uses DirectX UV convention (V increases downward).
  vec3 n = textureGrad(sourceNormal, sourceCoord, sourceDx * safeScale, sourceDy * safeScale).xyz * 2.0 - 1.0;
  n.xy *= detailStrength;
  normal = normalize(mat3(t * inverseScale, b * inverseScale, normal) * n);
}
`)
  }
  // Near and base atlases have different layouts baked into shader source.
  // Sharing a program key would sample the close-up atlas with the base grid.
  material.customProgramCacheKey = () => `trench-source-atlas-v4:${atlas.grid}:${atlas.inner}:${atlas.gutter}:${atlas.cell}:${atlas.size}`
  material.needsUpdate = true
}

/** Add reusable near-ground grain without changing the registered large-scale bake. */
export function applyGroundDetail(material: THREE.MeshStandardMaterial, atlas: SourceAtlas, color: THREE.Texture, normals: THREE.Texture, enabled: { value: number }): void {
  const mean = atlas.averageColors.slice(15, 18)
  const linear = new THREE.Color().setRGB(mean[0] / 255, mean[1] / 255, mean[2] / 255, THREE.SRGBColorSpace)
  const luminance = linear.r * .2126 + linear.g * .7152 + linear.b * .0722
  material.onBeforeCompile = shader => {
    shader.uniforms.groundColorDetail = { value: color }; shader.uniforms.groundNormalDetail = { value: normals }
    shader.uniforms.groundDetailEnabled = enabled
    shader.vertexShader = 'varying vec3 vGroundPosition;\n' + shader.vertexShader
    shader.vertexShader = shader.vertexShader.replace('#include <project_vertex>', '#include <project_vertex>\nvGroundPosition = (modelMatrix * vec4(transformed, 1.0)).xyz;')
    shader.fragmentShader = `uniform sampler2D groundColorDetail;
uniform sampler2D groundNormalDetail;
uniform float groundDetailEnabled;
varying vec3 vGroundPosition;
` + shader.fragmentShader
    shader.fragmentShader = shader.fragmentShader.replace('#include <color_fragment>', `#include <color_fragment>
float groundFade = groundDetailEnabled * (1.0 - smoothstep(80.0, 350.0, length(vViewPosition)));
vec2 grainUv = vGroundPosition.xz * 0.32;
vec2 grainCoord = (vec2(${atlas.cell * 5 + atlas.gutter}.0, ${atlas.gutter}.0) + fract(grainUv) * ${atlas.inner}.0) / ${atlas.size}.0;
grainCoord.y = 1.0 - grainCoord.y;
vec2 grainDx = dFdx(grainUv) * vec2(1.0, -1.0) * ${atlas.inner / atlas.size};
vec2 grainDy = dFdy(grainUv) * vec2(1.0, -1.0) * ${atlas.inner / atlas.size};
float grainFootprint = max(length(grainDx), length(grainDy)) * ${atlas.size}.0;
groundFade *= 1.0 - smoothstep(3.0, 8.0, grainFootprint);
if (groundFade > 0.001) {
  float grain = dot(textureGrad(groundColorDetail, grainCoord, grainDx, grainDy).rgb, vec3(0.2126, 0.7152, 0.0722));
  diffuseColor.rgb *= mix(1.0, clamp(grain / ${Math.max(.01, luminance)}, 0.55, 1.45), groundFade * 0.28);
}
`)
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if (groundFade > 0.001) {
  vec3 q0 = dFdx(-vViewPosition), q1 = dFdy(-vViewPosition);
  vec2 st0 = dFdx(grainUv), st1 = dFdy(grainUv);
  vec3 t = q0 * st1.y - q1 * st0.y, b = -q0 * st1.x + q1 * st0.x;
  float inverseScale = inversesqrt(max(max(dot(t,t), dot(b,b)), 1e-12));
  vec3 n = textureGrad(groundNormalDetail, grainCoord, grainDx, grainDy).xyz * 2.0 - 1.0;
  n.xy *= groundFade * 0.6;
  normal = normalize(mat3(t * inverseScale, b * inverseScale, normal) * n);
}
`)
  }
  material.customProgramCacheKey = () => 'trench-ground-detail-v1'
  material.needsUpdate = true
}

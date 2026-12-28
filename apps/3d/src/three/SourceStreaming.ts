import type { SourceImage } from './SourceTextureResidency'
export interface SourceRange {byteOffset:number;count:number}
export interface SourceGeometry {
  id:string;url:string;positions:SourceRange;normals:SourceRange;uvs:SourceRange;indices:SourceRange
  groups:{start:number;count:number;slot:number}[]
}
export interface SourceLod extends SourceGeometry {triangles:number;bindings:(number|string)[]}
export interface SourceMaterial {
  id:string;asset:string;baseColor:number[];roughness:number;metalness:number;uvScaleOffset:number[]
  alphaTest:number;twoSided:boolean;map?:string;normalMap?:string;restoration:string
  opacity?:number;transparent?:boolean
}
export interface TerrainTile {id:string;x:number;z:number;sizeX:number;sizeZ:number;uv:number[]}
export interface SourceStreamingManifest {
  version:number;sourceManifestSha256:string;cellSize:number;models:Record<string,SourceLod[]>
  materials:SourceMaterial[];textures:Record<string,SourceImage>;terrain:TerrainTile[]
}
export class SceneBudgetError extends Error {
  constructor(message:string){super(message);this.name='SceneBudgetError'}
}

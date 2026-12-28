export type GraphicsFailureKind='resource'|'creation'|'blocked'|'context-lost'|'budget'|'render'
export interface GraphicsDiagnostic {
  version:1;stage:string;kind?:GraphicsFailureKind;message?:string;profile:string;triangles:number;drawCalls:number
  geometryBytes:number;nativeTextureBytes:number;previewTextureBytes:number;pendingTextures:number;frameMs:number
  requestedProfile?:string;safetyLimited?:boolean;renderWidth?:number;renderHeight?:number
  textureMaxSize?:number;normalMaxSize?:number;uploadBytes?:number;metricsSource?:'last-rendered-frame'
  bootstrapBytes?:number;pendingLods?:number;matricesWritten?:number
  sceneUpdateMs?:number;overlayUpdateMs?:number;renderSubmitMs?:number;frameIntervalMs?:number
  startupMs?:number;startupModelBytes?:number;detailCacheBytes?:number;pendingDetailPacks?:number;overviewCalls?:number
}
export const THREE_FAILURE_KEY='deltaforce-three-last-failure'
export function rememberThreeFailure(kind:GraphicsFailureKind):void {
  if(!['context-lost','blocked','budget','creation'].includes(kind))return
  try{localStorage.setItem(THREE_FAILURE_KEY,JSON.stringify({version:1,kind}))}catch{/* Storage restrictions never prevent 2D. */}
}
export function diagnosticText(diagnostic:GraphicsDiagnostic):string {
  // Intentionally no URL, tactical entities, names, saved plans or map payloads.
  const message=diagnostic.message?.replace(/https?:\/\/[^\s）)]+/g,'[resource-url]').replace(/\b[A-Za-z]:[\\/][^\s）)]+/g,'[local-path]')
  return JSON.stringify({...diagnostic,...(message?{message}:{})},null,2)
}

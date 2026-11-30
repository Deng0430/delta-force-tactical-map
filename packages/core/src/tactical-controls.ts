/** Shared inputs to tactical controls; no renderer, platform or storage dependency. */
export type Side = 'attack' | 'defense'
export type ToolMode = 'pan' | 'measure' | 'pen' | 'line' | 'arrow' | 'rect' | 'circle' | 'text' | 'eraser' | 'lasso' | 'defense'
export type DashType = 'solid' | 'dashed' | 'dotted'
export type CurveStyle = 'straight' | 'smooth' | 'freehand'
export type EraserMode = 'stroke' | 'shape'
/** Legacy shapes are retained for existing plans. */
export type ArrowHeadStyle = 'triangle' | 'classic' | 'chevron' | 'diamond' | 'solid' | 'outline'

export interface DrawSettings {
  color: string
  weight: number
  dash: DashType
  arrowStyle: ArrowHeadStyle
  /** Arrowhead size in screen pixels. */
  arrowSize: number
  curve: CurveStyle
  /** 0–100, used only for smooth curves. */
  curveAmount: number
  fillColor: string
  fillEnabled: boolean
  /** Eraser diameter in screen pixels. */
  eraserSize: number
  eraserMode: EraserMode
}

/** Layers understood by both map surfaces. Apps can supply additional controls for their own layers. */
export interface LayerVisibility {
  props: boolean
  points: boolean
  pointsLabels: boolean
  pointAnnotations: boolean
  pointsCapture: boolean
  pointsFrontline: boolean
  spawns: boolean
  spawnAnnotations: boolean
  zones: boolean
  vehicleRefresh: boolean
}

export type PropVisibility = Record<string, boolean>

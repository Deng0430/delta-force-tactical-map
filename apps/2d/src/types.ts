import type { DrawSettings, LayerVisibility as SharedLayerVisibility, PropVisibility, Side } from '../../../packages/core/src/tactical-controls'
import type { ZiplineEndpointInfo } from '../../../packages/core/src/map-ziplines'
export type { ZiplineEndpointInfo } from '../../../packages/core/src/map-ziplines'

export type { ArrowHeadStyle, CurveStyle, DashType, DrawSettings, EraserMode, PropVisibility, Side, ToolMode } from '../../../packages/core/src/tactical-controls'
import type { MapsData, TacticalPlan, VehicleCategory } from '../../../packages/core/src/tactical-state'
export type {
  VehicleCategory,
  VehicleItem,
  BuildingUnitKind,
  BuildingUnit,
  MapState,
  TacticalBucket,
  OperatorSkillActionGeometry,
  OperatorSkillAction,
  FieldSupportDefinition,
  FieldSupportInstance,
  TacticalBucketStore,
  OperatorClass,
  OperatorStatus,
  OperatorTeam,
  OperatorUnit,
  OperatorConnection,
  TeamRoleType,
  TeamMarker,
  TacticalOrderType,
  TacticalOrderStatus,
  TacticalRouteLineStyle,
  TacticalRouteGeometry,
  TacticalRouteTarget,
  TacticalRoute,
  WargameState,
  TacticalBattleContext,
  TacticalObjectiveOwner,
  TacticalObjectiveState,
  MapStateSnapshot,
  HistoryEntry,
  HistoryKey,
  MapsData,
  TacticalPlan,
  PointStatus,
  CustomVehicleTemplate,
} from '../../../packages/core/src/tactical-state'

/** 攻防据点（坐标来自官网地图工具脚本，已换算为地图经纬度） */
export interface CapturePoint {
  name: string
  lat: number
  lng: number
  /** 备注（如 滩头前线） */
  note: string
  /** 官网图标名（dzc_i 目录下，如 q_jd_a） */
  icon: string
  /** 据点可占领区域边界（官网据点对象 border 换算），实线边框渲染 */
  capturable: [number, number][]
}

/** 区域多边形（官网 区域 border 数据） */
export interface ZonePolygon {
  name: string
  latlngs: [number, number][]
}

/** 官网攻防载具模板（按阶段配置，位置为官方部署点） */
export interface StageVehicle {
  name: string
  badge: string
  category: VehicleCategory
  /** 官网图标名（dzc_i 目录，如 q_cfz） */
  icon: string
  /** 官网激活条件（展示用） */
  trigger: string
  /** 官方初始部署位置 [lat, lng] */
  pos: [number, number]
  /** 该载具全部官方部署点 [lat, lng][] */
  posList: [number, number][]
}

/** 地图道具（官网地图工具数据：固定防空炮/固定机枪/岸防炮/滑索/电梯/固定弹药箱/载具补给站） */
export interface MapProp {
  name: string
  /** 官网图标名（dzc_i 目录，如 q_gdaap） */
  icon: string
  lat: number
  lng: number
  /** 阶段归属（如 攀升S1 / S1），可为空表示全局 */
  stage: string
  /** 仅用于三维标识投影的世界高度（米），不写回模式配置。 */
  markerElevationMeters?: number
  zipline?: ZiplineEndpointInfo
  airSupply?: AirSupplyInfo
}

/** 原生补给站 Actor 的世界 Z，单位米；不是海拔、离地高度或补给触发半径。 */
export interface AirSupplyInfo {
  elevationMeters: number
  reference: 'pc-world-z'
}

/** 攻防阶段配置（阶段顺序即攻防推进顺序） */
export interface StageSpawnPoint {
  /** 复活点稳定唯一 ID；名称与数组顺序改变时保持不变。 */
  uid: string
  stageId: string
  name: string
  side: Side
  lat: number
  lng: number
}

export interface StageConfig {
  id: string
  label: string
  points: CapturePoint[]
  /** 防线区域（官网"区域"对象 border，虚线边框） */
  zone: ZonePolygon | null
  /** 统一复活点数据；正式版与模式编辑器均以 uid 作为身份。 */
  spawns: StageSpawnPoint[]
  /** 进攻方复活点（本阶段全部进攻方基地，同级无优先级，问题2） */
  attackSpawns: [number, number][]
  /** 防守方复活点（本阶段全部防守方基地，同级无优先级） */
  defenseSpawns: [number, number][]
  /** 进攻方复活点基地名（与 attackSpawns 一一对应，如 "北边滩头"/"海上基地"；用于载具部署过滤） */
  attackSpawnNames?: string[]
  /** 防守方复活点基地名（与 defenseSpawns 一一对应） */
  defenseSpawnNames?: string[]
  /** 进攻方基地区域边界（攻方可活动区域） */
  attackBaseZone: [number, number][]
  /** 防守方基地区域边界（守方可活动区域） */
  defenseBaseZone: [number, number][]
  /** 本阶段攻方可部署载具（官网数据） */
  attackVehicles: StageVehicle[]
  /** 本阶段守方可部署载具（官网攻防模式无守方载具） */
  defenseVehicles: StageVehicle[]
}

/** 与底图坐标对齐的室内图；图片不包含任何模式的据点或区域标注。 */
export interface MapInteriorOverlay {
  id: string
  label: string
  url: string
  bounds: [[number, number], [number, number]]
  /** 仅在指定阶段显示，省略则适用于所有阶段。 */
  stageId?: string
  /** 缺少用户设置时的显示状态，省略则默认显示。 */
  defaultVisible?: boolean
}

/** 地图配置（对齐官网 df.qq.com/cp/a20240729directory 数据） */
export interface MapConfig {
  id: string
  name: string
  enName: string
  /** 腾讯 CDN 瓦片目录名，如 map_pc / map_ljd_pc */
  layerName: string
  /** 本地或 CDN 瓦片 URL 模板（含 {z}_{x}_{y} 占位） */
  tileUrl: string
  /** 阶段专用底图；未列出的阶段继续使用 tileUrl。 */
  stageTileUrls?: Record<string, string>
  /** 共用场景图层，各图层可指定显示阶段。 */
  interiorOverlays?: MapInteriorOverlay[]
  /** 经当前底图独立标定的水平米数/CRS.Simple 单位；未标定地图不提供此值。 */
  metersPerMapUnit?: number
  minZoom: number
  initZoom: number
  maxZoom: number
  /** 瓦片原始最高缩放级，超出后由 Leaflet 放大 */
  maxNativeZoom: number
  /** 官网 mapScaleInfo.boundsW（负值） */
  boundsW: number
  /** 官网 mapScaleInfo.boundsH */
  boundsH: number
  /** 地图可视范围（CRS.Simple 坐标），对应官网 southWest / northEast */
  southWest: [number, number]
  northEast: [number, number]
  /** 初始视角中心 */
  initCenter: [number, number]
}

/** 自定义游戏模式配置的核验状态。 */
export type ModeConfigVerification = 'draft' | 'confirmed'

/** 自定义模式区域语义；颜色仍可单独调整。 */
export type ModeZoneKind = 'own' | 'enemy' | 'neutral' | 'restricted'
export type ModeZoneRole = 'attack-base' | 'defense-base' | 'capture' | 'frontline' | 'custom'

export interface ModeZone {
  uid: string
  stageId: string
  name: string
  kind: ModeZoneKind
  role: ModeZoneRole
  /** role=capture 时绑定的据点 uid。 */
  objectiveUid?: string
  color: string
  points: [number, number][]
  verification: ModeConfigVerification
}

export interface ModeSpawnPoint extends StageSpawnPoint {
  vehicleDeploy: boolean
  /** 旧版分类字段，保留用于导入兼容；新配置以 deployVehicles 为准。 */
  vehicleCategories: VehicleCategory[]
  deployVehicles: ModeDeployVehicle[]
  verification: ModeConfigVerification
}

export interface ModeDeployVehicle {
  name: string
  icon: string
  iconUrl: string
  legendKey?: string
  badge: string
  category: VehicleCategory
  cd: number
  /** false 表示当前来源未恢复有效冷却，不把占位数值展示为游戏 CD。 */
  cooldownKnown?: boolean
  /** 同时可部署数量，不包含损失后的再次部署次数。 */
  num: number
  /** 累计部署次数（包含首次部署）；旧配置未填写时默认为 1。 */
  deployCount?: number
  /** false：无明确次数上限；已核对的入口显示「可重复」，其他显示「待确认」。 */
  deployCountKnown?: boolean
  /** 载具生成位的地图坐标，按同时部署的槽位顺序排列。 */
  deployPositions?: [number, number][]
  allowTeammate: boolean
  /** 客户端生成表的已核实原字段；不等同于全局重生次数或地图坐标。 */
  clientSpawner?: VehicleSpawnerInfo
}

/** 保留生成点与公共模板的来源，避免把未启用的 SelfInfo 当成有效刷新配置。 */
export interface VehicleSpawnerInfo {
  platform: 'pc' | 'mobile'
  mapId: number
  tablePath: string
  rowName: string
  section: 'standard' | 'camp'
  template: string
  vehicleId: number
  sourceVehicleName: string
  spawnerIds: string[]
  sectorIndices: number[]
  conditionKeys: number[]
  singleUse: boolean
  /** 只在 singleUse=true 时有意义；不是全局并发或整局重生上限。 */
  singleUseLimit?: number
  dynamicallyBalanced: boolean
  /** 冷却模板与生成位置分别记录核实状态。 */
  cooldownStatus: 'template-unresolved' | 'pc-template-verified' | 'mobile-template-verified'
  /** 已解析的静态模板值；仍不声称等于在线对局最终冷却。 */
  templateVehicleCd?: number
  templateSelfVehicleCd?: number
  positionStatus: 'existing-unverified' | 'pc-level-verified' | 'mobile-level-verified'
  vehicleNameConflict?: boolean
}

/** 自定义模式据点标记，使用攻防模式相同的 q_jd_* 正式图标。 */
export interface ModeObjectivePoint {
  uid: string
  stageId: string
  name: string
  note: string
  icon: string
  /** 与据点标识绑定的占领区 uid。 */
  captureZoneUid: string
  lat: number
  lng: number
  verification: ModeConfigVerification
}

/** 自定义模式地图道具；stageId='*' 表示所有阶段可见。 */
export interface ModeMapProp {
  uid: string
  stageId: string
  name: string
  icon: string
  lat: number
  lng: number
  verification: ModeConfigVerification
  zipline?: ZiplineEndpointInfo
  airSupply?: AirSupplyInfo
}

export type ModeVehicleRefreshTriggerType =
  | 'tickets'
  | 'match-time'
  | 'objective-countdown'
  | 'objective-captured'
  | 'map-event'

/** 胜者为王载具刷新条件；实时比赛状态暂不由应用自动读取。 */
export interface ModeVehicleRefreshTrigger {
  type: ModeVehicleRefreshTriggerType
  /** 兵力为 number；时间使用 HH:mm 或原始事件说明。 */
  value: number | string
}

/** 可被多条刷新规则共用的地图坐标。 */
export interface ModeVehicleRefreshPoint {
  uid: string
  name: string
  lat: number
  lng: number
  verification: ModeConfigVerification
}

/** 胜者为王模式的条件式载具刷新规则。 */
export interface ModeVehicleRefreshRule {
  uid: string
  objective: string
  side: Side
  action: 'refresh' | 'disable'
  trigger: ModeVehicleRefreshTrigger
  vehicle: ModeDeployVehicle
  quantity: number
  /** 空字符串表示尚未在地图上标注；多条规则可引用同一刷新位置。 */
  refreshPointUid: string
  note: string
  verification: ModeConfigVerification
  clientSpawner?: VehicleSpawnerInfo
}

/** 模式地图自身的阶段定义；允许不同于攻防模式增删阶段。 */
export interface ModeStageDefinition {
  id: string
  label: string
}

/** 某个模式在一张底图上的差异覆盖配置。 */
export interface ModeMapOverride {
  mapId: string
  notes: string
  stages: ModeStageDefinition[]
  zones: ModeZone[]
  spawns: ModeSpawnPoint[]
  objectives: ModeObjectivePoint[]
  props: ModeMapProp[]
  vehicleRefreshPoints: ModeVehicleRefreshPoint[]
  vehicleRefreshRules: ModeVehicleRefreshRule[]
  updatedAt: number
}

/** 通用模式档案；每张地图只保存相对攻防模式不同的覆盖数据。 */
export interface GameModeProfile {
  id: string
  name: string
  description: string
  maps: Record<string, ModeMapOverride>
  /** 支持双数据端的模式按 PC / PE（移动端游戏数据）分别保存；maps 保持为 PC 兼容别名。 */
  platformMaps?: Partial<Record<'pc' | 'mobile', Record<string, ModeMapOverride>>>
  createdAt: number
  updatedAt: number
}

export interface ModeConfigStore {
  version: 84
  activeModeId: string
  profiles: GameModeProfile[]
}

export type ModeEditorTool = 'select' | 'zone' | 'spawn' | 'objective' | 'prop' | 'vehicle-refresh' | 'zipline'

export type ModeEditorSelection =
  | { kind: 'zone'; uid: string }
  | { kind: 'spawn'; uid: string }
  | { kind: 'objective'; uid: string }
  | { kind: 'prop'; uid: string }
  | { kind: 'vehicle-refresh-point'; uid: string }
  | null

export type ModeEditorSelectionItem = Exclude<ModeEditorSelection, null>

export interface ModeEditorSession {
  open: boolean
  profileId: string | null
  stageId: string
  tool: ModeEditorTool
  zoneRole: ModeZoneRole
  selected: ModeEditorSelection
  /** 多选集合；selected 始终指向最后操作的主选项，供属性面板和顶点编辑使用。 */
  selectedItems: ModeEditorSelectionItem[]
  zoneDraft: [number, number][]
}

/** 文字标注（由画笔 GeoJSON 中的 Point 特征推导） */
export interface TextAnnotation {
  uid: string
  text: string
  lat: number
  lng: number
}

/** 进行中的文字标注编辑会话（由地图图层发起，原位编辑器消费） */
export interface ActiveTextEdit {
  /** 唯一编辑会话编号；所有异步回调必须校验该编号，避免旧会话清理新会话。 */
  sessionId: number
  uid: string
  lat: number
  lng: number
  initialText: string
  commit: (text: string) => void
  cancel: () => void
  /** 幂等释放原位编辑器拥有的 DOM、事件监听及地图状态。 */
  dispose: () => void
  /** 重复请求编辑同一文本时只恢复焦点，不创建第二套编辑器。 */
  focus?: () => void
  /** 原位编辑器读取当前文本，避免使用独立浮层输入框。 */
  getText?: () => string
  /** 地图容器内的像素坐标（第十三轮：文字编辑器跟随标注位置显示） */
  containerPoint?: { x: number; y: number }
}

/** 文字标注样式（第十五轮：编辑工具下可调字号/底色/边框/字体/字重/颜色/对齐） */
export interface TextStyleProps {
  /** 字号 px（8-72） */
  fontSize?: number
  /** 文字颜色 */
  color?: string
  /** 背景颜色；空/transparent = 透明背景 */
  backgroundColor?: string
  /** 边框颜色 */
  borderColor?: string
  /** 边框宽度 px（0 = 无边框） */
  borderWidth?: number
  /** 边框样式 */
  borderStyle?: 'solid' | 'dashed' | 'dotted' | 'none'
  /** 字体族（默认 / 微软雅黑 / Arial / 楷体 / 黑体 / 宋体） */
  fontFamily?: string
  /** 字重 */
  fontWeight?: 'normal' | 'bold'
  /** 斜体 */
  fontStyle?: 'normal' | 'italic'
  /** 对齐方式 */
  textAlign?: 'left' | 'center' | 'right'
  /** 文本框宽度 px */
  width?: number
  /** 顺时针旋转角度 */
  rotation?: number
}

/** 2D-only overlays retain their existing persisted flags. */
export interface LayerVisibility extends SharedLayerVisibility {
  ospreyFlight: boolean
  /** 地图的室内剖切图，独立于据点、区域与道具开关。 */
  interiors: boolean
}

/** localStorage 持久化结构 */
export interface PersistedAppState {
  version: number
  lastMapId: string
  lastView: Side
  maps: MapsData
  /** 各战术上下文当前激活阶段下标，键同 maps。 */
  progress: Record<string, number>
  /** 战术方案库（第二十一轮：按 地图×阶段×视角 保存的默认部署） */
  plans: TacticalPlan[]
  /** 界面折叠状态（左右工具栏收起/展开）+ 图层/道具开关 + 画笔设置 */
  ui: {
    paletteOpen: boolean
    panelOpen: boolean
    /** 左下角区域图例是否展开。 */
    legendOpen: boolean
    /** 左侧栏宽度：250px 最小，默认 300px，最大 440px。 */
    leftPanelWidth: number
    /** Android 官方地图图标视觉比例；触控热区不随之缩放。 */
    mapMarkerScale: number
    layers: LayerVisibility
    propVis: PropVisibility
    /** 各室内图层的独立选择，旧存档默认全选。 */
    interiorVis?: Record<string, boolean>
    /** 画笔工具设置（问题4：颜色/线宽/线型） */
    draw: DrawSettings
    /** 左侧面板折叠区块展开状态（地图分层/道具子列表/自定义载具/兵棋推演），持久化避免收缩后重置 */
    sections: {
      layers: boolean
      props: boolean
      points: boolean
      interiors: boolean
      vehicles: boolean
      wargame: boolean
      /** 自定义载具内部分组（地面/空中/水上）展开状态，按组名存储 */
      vehGroups: Record<string, boolean>
    }
  }
}

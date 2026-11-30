import type { Side } from './tactical-controls'

/** Existing stage status and tactical snapshot fields; no storage migration. */
export type PointStatus = 'active' | 'captured' | 'locked'

/** 载具分类 */
export type VehicleCategory = 'tank' | 'ifv' | 'apc' | 'recon' | 'helo' | 'water' | 'supply'

/** Deployable vehicle template used by both catalogue adapters. */
export interface CustomVehicleTemplate {
  name: string
  badge: string
  category: VehicleCategory
  iconKey: string
  iconUrl: string
  maps: string[]
  group: '地面载具' | '空中载具' | '水上载具'
}

/** 已放置的载具实例 */
export interface VehicleItem {
  uid: string
  name: string
  category: VehicleCategory
  side: Side
  /** 所属小队；旧存档载具在读取时自动归入 A 队 */
  team?: OperatorTeam
  /** 卡片徽标（图标加载失败时兜底） */
  badge: string
  /** 官网图标 URL（dzc_i/q_*.png） */
  iconUrl: string
  lat: number
  lng: number
  /** 所属阶段（如 S1） */
  stageId: string
  /** 旋转角度（度，0-360，问题3：滚轮旋转，持久化） */
  rotation: number
  /** 是否显示随兵棋朝向旋转的枪线。 */
  fireLineEnabled?: boolean
  /** 枪线地图距离。 */
  fireLineLength?: number
  /** 是否为玩家自定义部署（非官方固定部署点，问题3） */
  custom?: boolean
  /** 本方/敌方部署（本方=绿底、敌方=红底；旧数据无此字段时按 side 兼容） */
  own?: boolean
  /** 由胜者为王载具刷新规则创建；官方刷新点本身不会被转换或移动。 */
  sourceType?: 'vehicle-refresh'
  sourceRuleUid?: string
  sourcePointUid?: string
}

/** 兵棋推演中的固定建筑单位；仅区分阵营，不隶属于任何小队。 */
export type BuildingUnitKind = 'fixed-machine-gun' | 'fixed-anti-air' | 'coastal-gun' | 'phalanx'

export interface BuildingUnit {
  uid: string
  kind: BuildingUnitKind
  name: string
  side: Side
  team?: OperatorTeam
  lat: number
  lng: number
  stageId: string
  rotation: number
  fireLineEnabled?: boolean
  fireLineLength?: number
}

/** 单张地图的完整战术数据 */
export interface MapState {
  /** 载具按攻/守方分桶存储（与画笔绘制对称：切换视角只显示当前视角桶） */
  vehicles: Record<Side, VehicleItem[]>
  /** 兵棋推演建筑单位，按当前攻/守视角分档保存；单位本身只有阵营属性。 */
  buildings: Record<Side, BuildingUnit[]>
  /** 每方独立画笔图层（GeoJSON FeatureCollection 字符串） */
  drawings: Record<Side, string>
  /** 兵棋推演干员（按攻/守分桶；每方默认 5 队×4 人 = 20 人） */
  operators: Record<Side, OperatorUnit[]>
  /** 兵棋推演协同关系（按攻/守视角分桶） */
  connections: Record<Side, OperatorConnection[]>
  /** 兵棋推演队标（按攻/守分桶，仅表达队伍归属） */
  teams: Record<Side, TeamMarker[]>
  /** 兵棋推演进攻路线（按视角分桶） */
  routes: Record<Side, TacticalRoute[]>
  /** 阵地支援效果，按攻/守分桶保存。 */
  fieldSupports: Record<Side, FieldSupportInstance[]>
  /** 当前阶段/回合内的干员技能行动。 */
  skillActions: OperatorSkillAction[]
  /** 兵棋推演控制状态（回合数等） */
  wargame: WargameState
  /** 按阶段×回合保存的兵棋/绘制快照。 */
  tacticalBuckets?: TacticalBucketStore
}

export interface TacticalBucket {
  key: string
  stageId: string
  round: number
  updatedAt: number
  vehicles: Record<Side, VehicleItem[]>
  buildings: Record<Side, BuildingUnit[]>
  drawings: Record<Side, string>
  operators: Record<Side, OperatorUnit[]>
  connections: Record<Side, OperatorConnection[]>
  teams: Record<Side, TeamMarker[]>
  routes: Record<Side, TacticalRoute[]>
  fieldSupports: Record<Side, FieldSupportInstance[]>
  /** 干员技能的独立使用记录；同一技能可在同一回合重复使用。 */
  skillActions: OperatorSkillAction[]
  notesMarkdown: string
}

export type OperatorSkillActionGeometry =
  | { type: 'point'; position: [number, number] }
  | { type: 'area'; center: [number, number]; radius: number; radiusRatio?: number }
  | { type: 'line'; points: [number, number][]; width?: number; widthRatio?: number }
  | { type: 'trajectory'; points: [number, number][] }
  | { type: 'curve'; start: [number, number]; controls?: [number, number][]; control?: [number, number]; end: [number, number] }

export interface OperatorSkillAction {
  uid: string
  sourceOperatorUid: string
  operatorId: string
  /** 技能槽位；战术道具行动没有槽位。 */
  skillSlot?: 1 | 2 | 3 | 4
  skillName: string
  kind: 'ultimate' | 'gadget' | 'passive'
  sourceKind?: 'skill' | 'tactical-item'
  tacticalItemId?: string
  tacticalItemUseType?: 'carry' | 'self' | 'placement' | 'launcher' | 'target'
  iconUrl?: string
  placementMode?: 'self' | 'target-point' | 'area' | 'trajectory' | 'guided-path' | 'target-unit' | 'ally-unit'
  side: Side
  geometry?: OperatorSkillActionGeometry
  targetUid?: string
  effectArea?: boolean
  canBindTarget?: boolean
  tracking?: boolean
  sector?: boolean
  visible: boolean
  createdAt: number
}

/** 阵地支援图标定义。 */
export interface FieldSupportDefinition {
  id: string
  name: string
  iconUrl: string
  description: string
  details?: readonly string[]
  detailNote?: string
  defaultRadius: number
}

/** 已放置的阵地支援范围。 */
export interface FieldSupportInstance {
  uid: string
  definitionId: string
  name: string
  iconUrl: string
  side: Side
  lat: number
  lng: number
  radius: number
  stageId: string
}

export interface TacticalBucketStore {
  activeKey: string
  buckets: Record<string, TacticalBucket>
}

/** 干员职业（三角洲行动四类定位） */
export type OperatorClass = 'assault' | 'engineer' | 'medical' | 'recon'

/** 干员生命状态（兵棋推演） */
export type OperatorStatus = 'alive' | 'injured' | 'killed'

/** 干员所属队伍（每方 A-E 五个队） */
export type OperatorTeam = 'A' | 'B' | 'C' | 'D' | 'E'

/** 兵棋推演：单个干员单位 */
export interface OperatorUnit {
  uid: string
  /** 干员代号（如 A1/B3），同一方内唯一 */
  name: string
  side: Side
  team: OperatorTeam
  /** 具体干员档案 id（config/operatorProfiles.ts，如 红狼=10000/蜂医=10001） */
  operatorId: string
  /** 职业（随所选干员档案派生，存一份便于查询/兼容旧数据） */
  cls: OperatorClass
  status: OperatorStatus
  /** 地图坐标；null = 未部署 */
  lat: number | null
  lng: number | null
  /** 步兵朝向（0=正北）。 */
  rotation?: number
  fireLineEnabled?: boolean
  fireLineLength?: number
  /** 当前选择使用的干员技能槽位；技能与 operatorId 绑定。 */
  activeSkillSlot?: 1 | 2 | 3 | 4
}

/** 兵棋推演：干员间协同关系；仅表示双方协同，不表示移动。 */
export interface OperatorConnection {
  id: string
  /** 所属视角（跟随干员所在方） */
  side: Side
  operatorAId: string
  operatorBId: string
  /** 创建关系的队伍；允许同阵营跨队协同。 */
  team: OperatorTeam
  /** 旧存档兼容字段；当前协同关系统一使用无方向点线。 */
  style: 'solid' | 'dashed'
  label?: string
  createdAt: number
}

/** 旧存档兼容类型；队标界面不再区分步兵/载具职责。 */
export type TeamRoleType = 'infantry' | 'vehicle'

/**
 * 兵棋推演：队标棋子（第二十三轮新增）。
 * 一种简化部署单位——不需要逐个部署干员时，用队标表示一个小队：
 * 样式与干员棋子相近（队伍色圆底 + 队伍字母 + 小队名），
 * 大小与载具卡片相当（30px）。每个阵营的每支队伍部署一个。
 */
export interface TeamMarker {
  uid: string
  /** 所属阵营（攻/守） */
  side: Side
  /** 所属队伍（决定圆底颜色/字母） */
  team: OperatorTeam
  /** 旧存档兼容字段；不再影响队标外观或职责。 */
  role: TeamRoleType
  /** 小队名称（棋子上方，如 "A队1排"） */
  name: string
  /** 地图坐标；null = 未部署 */
  lat: number | null
  lng: number | null
  rotation?: number
  fireLineEnabled?: boolean
  fireLineLength?: number
}

/** 行动指令类型（路线 V2） */
export type TacticalOrderType = 'move' | 'attack' | 'recon' | 'flank' | 'retreat' | 'escort' | 'resupply' | 'hold'

/** 行动指令执行状态 */
export type TacticalOrderStatus = 'planned' | 'pending' | 'executing' | 'completed' | 'cancelled'

/** 路线线型 */
export type TacticalRouteLineStyle = 'solid' | 'dashed' | 'dotted'
export type TacticalRouteGeometry = 'straight' | 'curve'

/** 路线终点吸附目标 */
export interface TacticalRouteTarget {
  kind: 'point' | 'team' | 'operator' | 'vehicle' | 'building'
  uid: string
  label: string
}

/** 兵棋推演：由队标发起的路线行动指令 */
export interface TacticalRoute {
  uid: string
  /** 路线所属阵营与小队 */
  side: Side
  team: OperatorTeam
  /** 发起路线的队标；用于队标移动时同步路线起点 */
  teamMarkerUid: string
  /** 起点锚定方式：队标 / 干员 / 载具 / 父路线节点 / 自由起点 */
  anchorMode: 'team' | 'operator' | 'vehicle' | 'building' | 'branch' | 'free'
  /** 干员独立任务路线的起点锚定干员 */
  anchorOperatorUid?: string
  /** 载具任务路线或自由路线吸附后锚定的载具 */
  anchorVehicleUid?: string
  /** 建筑单位任务路线的起点锚定建筑。 */
  anchorBuildingUid?: string
  name: string
  /** 单条路线标签开关；未设置兼容为显示。 */
  showLabel?: boolean
  orderType: TacticalOrderType
  status: TacticalOrderStatus
  /** 自定义路线色；行动类型切换时会应用该类型默认色 */
  color: string
  lineStyle: TacticalRouteLineStyle
  geometryType?: TacticalRouteGeometry
  opacity: number
  /** 线条粗细（像素）；旧存档缺失时使用默认值。 */
  strokeWidth?: number
  /** 地图坐标 [lat, lng]；首点始终锚定队标 */
  waypoints: [number, number][]
  /** 指令标签的自定义地图位置；未设置时自动放在路线首段中点。 */
  labelPosition?: [number, number]
  /** 创建路线时自动绑定的同队兵棋资源 */
  operatorIds: string[]
  vehicleIds: string[]
  /** 终点吸附的兵棋/地图对象 */
  target?: TacticalRouteTarget
  /** 分支来源；分支首点锚定父路线节点，而不是队标 */
  branchFromRouteUid?: string
  branchFromWaypointIndex?: number
  createdAt: number
}

/** 兵棋推演状态（回合制推进） */
export interface WargameState {
  /** 是否启用兵棋推演模式（控制干员/联线图层显示） */
  enabled: boolean
  /** 当前回合数 */
  round: number
  /** 联线是否显示（数据保留，可隐藏） */
  showConnections: boolean
  /** 枪线总显示开关；关闭时保留各兵棋的独立设置。 */
  showFireLines: boolean
  /** 是否显示兵棋路线的指令标签。 */
  showRouteLabels: boolean
  /** 旧版阶段/回合备注字段，仅用于兼容迁移。 */
  notesMarkdown: string
  /** 按阶段保存的 Markdown 推演备注；切换回合时保持不变。 */
  stageNotes: Record<string, string>
  /** 备注内粘贴图片的数据，以短 ID 引用，避免正文存入超长 data URL。 */
  noteImages: Record<string, string>
  /** 是否处于协同关系编辑模式（依次点击两名干员建立关系） */
  connectMode: boolean
  /** 各小队作用描述（可编辑，键为队伍 id：A/B/C/D/E；缺省回退 TEAMS.desc） */
  teamRoles: Record<string, string>
  /** 手动设置的对局状态，用于判断胜者为王载具刷新规则是否满足。 */
  battleContext: TacticalBattleContext
  /** 每个战术视角中本轮已经使用过的刷新规则；载具损失后仍保留。 */
  usedVehicleRefreshRuleIds: Record<Side, string[]>
}

export interface TacticalBattleContext {
  /** 进攻方当前兵力；防守方固定为 null，表示无限兵力。 */
  tickets: Record<Side, number | null>
  /** 已进行的比赛时间（秒）；null 表示尚未设置。 */
  matchTimeSeconds: number | null
  /** 据点实时占领状态，以 objectiveStateKey(阶段ID, 据点名) 为键；兼容旧名称键。 */
  objectiveStates: Record<string, TacticalObjectiveState>
  /** 旧版简单占领列表，仅用于读取迁移。 */
  capturedObjectives?: string[]
  /** 据点倒计时剩余秒数，以阶段＋据点身份为键；null/缺失表示尚未设置。 */
  objectiveCountdowns: Record<string, number | null>
  /** 已触发的地图事件名称。 */
  mapEvents: string[]
}

export type TacticalObjectiveOwner = Side | 'neutral'

export interface TacticalObjectiveState {
  /** 据点当前归属；neutral 表示中立/正在占领。 */
  owner: TacticalObjectiveOwner
  /** 正在读条的一方；已有归属时只能是另一方。 */
  capturingSide: Side | null
  /** 连续占领进度，范围 0-100。 */
  progress: number
}

/** 撤回/恢复历史快照：仅记录战术内容，不包含对局设置和存档元数据。 */
export interface MapStateSnapshot {
  vehicles: Record<Side, VehicleItem[]>
  buildings?: Record<Side, BuildingUnit[]>
  drawings: Record<Side, string>
  /** 兵棋推演干员与联线（v9 新增，随快照入栈） */
  operators: Record<Side, OperatorUnit[]>
  connections: Record<Side, OperatorConnection[]>
  /** 兵棋推演队标（v11 新增，随快照入栈） */
  teams: Record<Side, TeamMarker[]>
  routes: Record<Side, TacticalRoute[]>
  fieldSupports?: Record<Side, FieldSupportInstance[]>
  skillActions?: OperatorSkillAction[]
}

/** 撤回/恢复历史条目 */
export interface HistoryEntry {
  before: MapStateSnapshot
  after: MapStateSnapshot
}

/** 存于内存，按战术上下文、阶段、回合和视角分栈。 */
export type HistoryKey = string

/** 所有战术上下文的数据（以“游戏数据端:模式ID:地图ID”为键） */
export type MapsData = Record<string, MapState>

/**
 * 战术方案（第二十一轮：保存各阶段默认战术部署）：
 * 记录某个 地图×阶段×视角 下的完整战术布置快照，可自定义名称后保存/应用。
 */
export interface TacticalPlan {
  id: string
  /** 自定义战术名称（如 "开局强攻 A 点"） */
  name: string
  mapId: string
  /** 《三角洲行动》游戏数据端，不表示应用运行平台。 */
  gameDataPlatform: 'pc' | 'mobile'
  /** 方案所属游戏模式，避免攻防/胜者/自定义模式互相覆盖。 */
  modeId: string
  stageId: string
  view: Side
  createdAt: number
  /** 该视角载具桶（含本方/敌方载具） */
  vehicles: VehicleItem[]
  /** 该视角绘制 GeoJSON */
  drawings: string
  /** 该视角兵棋干员桶（含双方 40 人） */
  operators: OperatorUnit[]
  /** 该视角兵棋协同关系 */
  connections: OperatorConnection[]
  /** 该视角兵棋队标（第二十三轮） */
  teams: TeamMarker[]
  /** 该视角的队伍进攻路线 */
  routes: TacticalRoute[]
  fieldSupports?: FieldSupportInstance[]
  skillActions?: OperatorSkillAction[]
  /** 保存方案时本轮已经使用的载具刷新规则（包括兵棋已损失的规则）。 */
  usedVehicleRefreshRuleIds?: string[]
  /** 保存方案时的兵力、时间、据点占领与地图事件状态。 */
  battleContext?: TacticalBattleContext
}

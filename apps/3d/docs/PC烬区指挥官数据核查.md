# PC 烬区指挥官数据核查

核查日期为 2026-11-10，安装目录为 `D:\Delta Force\Delta Force`，`GameResVersionStr` 为 `1.101.37119.18.19`。

**当前 PC 安装包已明确关联到指挥官烬区 `MapID=602`。** 本次核实范围为本地配置、关卡序列化数据及其引用关系，在线对局运行状态尚待验证。解析器复用了现有工具，新增证据全部读取自该 PC 安装目录。[完整数据](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander.json)

此前将三个 `SectorID` 直接等同于完整三阶段，遗漏了 C1 仓库爆破后的状态。本次按用户给出的阶段定义，将爆破后 C1 成为进攻方复活点的状态记为**第四阶段**，补入 `gameplay_phases`。PC 指挥官专用爆破配置、C1 绑定和复活区域已核实，爆破后的据点归属赋值及具体复活区域选择仍待原生实现验证。[第四阶段证据](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

## 模式与地图引用

| 核对项 | 当前 PC 文件中的值 |
| --- | --- |
| `MatchModeDataConfig` | `MatchModeID=213602704`，`MapID=602`，`MatchSubMode=70` |
| `MapConfig` 第 602 行 | `/Game/Maps/Cracked_Breakthrough/Cracked_Breakthrough` |
| PC `BreakthroughRebornConfigTable` | `MapID=602` → `InGameMapID=110102` |
| 关卡 `DFMWorldSettings` | `GameMapID_HD=110102` |
| Windows `WindowsEngine.ini` | `bIsHD=True` |
| PC `BreakthroughTableExtra` | `Commander_Cracked`，`MapID=602`，`GamePlaySubMode_Commander` |
| PC `BreakthroughVehicleSpawnerTable` | 行名 `指挥官烬区攻防`，`MapID=602`，`DynamicLayoutId=-1` |
| PC `BattleSectorTableExtra` | 第 602 图引用 `10020`、`10021`、`10022` 三个 Sector 记录 |
| PC `BreakthroughIngameBalanceTable` | 第 602 图引用同一组三个 Sector，含 Commander 占领曲线 |
| PC `DamageEventTable` | `Cracked_BigEvent_Commander`，`MapId=602`，保存 C1 爆破及事件后处理参数 |

`DefaultEngine.ini` 的 `AssetRedirects` 配置将 `/Game/DataTables/` 纳入 R13N 重定向。本次表资源实际位于 `R13N/Common/PC/DataTables/` 等路径。相关组合表全部为零行。遍历全部 232 个游戏包的已校验目录后，所选 46 张表均只有一份同名表资产，目标主关卡也只有一份。具名关卡的头和导出数据哈希与此前恢复的 PC 几何完全相同。[引用及校验记录](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/commander-binding-validation.json)

## C1 仓库爆破与第四阶段

当前 PC 表资产路径为 `/Game/R13N/Common/PC/DataTables/Breakthrough/DamageEventTable`，专用行名为 `Cracked_BigEvent_Commander`。`DataTableAssetInfo` 将 `DamageEventTable` 登记为同步加载表，保存默认路径 `/Game/DataTables/Breakthrough/DamageEventTable.DamageEventTable`，其组合表和按匹配模式替换路径的字段均为关闭状态。[表配置与注册信息](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

主关卡 `Cracked_Breakthrough` 的导出对象 550 为 `/Script/Breakthrough.DamageEventTriggerVolume`，对象名为 `DamageEventTriggerVolume_1`。它保存以下直接引用。

| 字段 | PC 资源中的值 |
| --- | --- |
| `CoorAnchor` | `Cracked_Breakthrough.PersistentLevel.Objective_PointC1` |
| C1 对象 | 导出对象 353，名称 `军需仓库`，位于 `SectorID=10022` 的据点数组 |
| `NeedUnloadSubWorlds` | `Cracked_Warehouse` |
| `NeedLoadLevel` | `/Game/Maps/Cracked/DynamicRequest/Cracked_AfterLevelution/Cracked_AfterLevelution_HD` |
| `NeedLoadPRT` | `Cracked_AfterLevelution_HD` |
| `CoorSequencePath` | `/Game/Maps/Cracked/Cutscenes/Levelution/Cracked_Levelution_HD.Cracked_Levelution_HD` |
| `DamageVolume` | `Cracked_Breakthrough.PersistentLevel.DamageEventVolume_1` |

以上 HD 路径与 PC 配置 `bIsHD=True` 对应。爆破后子关卡和动画序列均已从当前 PC Pak 提取并校验哈希。`Cracked_AfterLevelution_HD` 的 38 个导出对象已完整读取标签属性，四个 `OnLevelReset` 委托分别绑定爆炸、火花和火焰效果对象。[对象、字段字节位置及来源哈希](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

### 指挥官专用事件参数

| 字段 | `Cracked_BigEvent_Commander` | 关卡触发器实例 |
| --- | --- | --- |
| `MapId` | `602` | — |
| `EventTriggerTimes` | `1200` | `2` |
| `LegalAttackerValueIds` | `2000001 → 600` | `2000001 → 1` |
| `EventDelayTime` | `4.0` | `4.0` |
| `EventDuration` | `20.0` | `20.0` |
| `IsAfterBigEventForceRebornOuter` | `1` | `1` |
| `IsAfterBigEventCoorAnchorOccupy` | `0` | 该实例未显式保存 |
| `IsAfterBigEventRemoveCoorAnchor` | `0` | 该实例未显式保存 |
| `CoorAnchorPerformMode` | `EBigeventCoorAnchorPerformMode::None` | 该实例未显式保存 |
| `bIsUpdateSectorAnchorActiveStateAfterBigevent` | `false` | 该实例未显式保存 |
| `AfterBigEventFightBackTime` | `0` | 该实例未显式保存 |

指挥官表行与关卡实例的触发数值均已保留。`1200`、`600` 的累积算法，以及表加载后的实际赋值过程仍需核实。`IsAfterBigEvent…` 字段采用整数值保存，其数值含义和阵营映射需要原生代码进一步确认。[原始字段](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

### 已还原的蓝图调用

`Cracked_Levelution_HD` 中五个蓝图函数的字节码已通过完整指令读取、存储长度、VM 长度和跳转目标检查。其中 `ApplyDamage` 和 `DiscardDamage` 对应以下调用，参数顺序完整保留。

```text
SequenceDirector_C.ApplyDamage
    DamageEventTriggerVolume.EnableKillInnerCharacters(true, -1, true)
    DamageEventTriggerVolume.EnableLocalPlayerScreenEffects(true, -1, -1)

SequenceDirector_C.DiscardDamage
    DamageEventTriggerVolume.EnableKillInnerCharacters(false, -1, true)
    DamageEventTriggerVolume.EnableLocalPlayerScreenEffects(false, -1, -1)
```

调用记录含原始负载字节偏移、对象导入引用、VM 偏移和字节码 SHA-256。动画资产的 `BindingReferences` 和 `PrecompiledEvaluationTemplate` 仍有解析失败，完整时间线与函数调用时机待核实。[蓝图指令记录](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

PC 可执行文件内还定位到 `ADamageEventTriggerVolume::LoadTables`、`OnServerPostRadialDamage`、`DelayStartBigEvent`、`OnBattleFieldBigEventStageChanged`、`ServerChangeCurSectorAnchorsActiveState`，以及 `ABattleSectorAnchor::CanReborn`、`HandleOnSetOwnerCamp` 等方法名标记。对应字节已按可执行文件 SHA-256 和偏移复核。原生函数体的静态指令解码尚未通过验证，C1 归属切换和复活资格判定的调用流程仍待还原。[原生标记与核实范围](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

### C1 关联的复活区域

| C1 字段 | 区域数 | 演员名范围 |
| --- | ---: | --- |
| `Camp0InnerSpawnAreas` | 7 | `Spawn_S3C1_Attack_In`、`In2` 至 `In7` |
| `Camp0OuterSpawnAreas` | 7 | `Spawn_S3C1_Attack_Out2` 至 `Out8` |
| `Camp1InnerSpawnAreas` | 7 | `Spawn_S3C1_Defend_In`、`In2` 至 `In7` |
| `Camp1OuterSpawnAreas` | 7 | `Spawn_S3C1_Defend_Out2` 至 `Out8` |
| `GuaranteedRebornAreas` | 2 | `Spawn_S3C1_Defend_Edge`、`Edge2` |

C1 还保存 `bUseRebornSplineArea=true` 和独立的 `SectorRebornSplineAreaComponent`。本次共导出 30 个关联复活区域和 1 个据点复活范围，共 31 个四顶点多边形、124 个源控制点，全部为线性样条。坐标经过 PC 关卡组件变换转换为 UE 世界 XY 米坐标。[复活区域候选 GeoJSON](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-respawn-candidates.geojson)

例如 `Spawn_S3C1_Attack_In` 的演员原点为 `(1045.131, -1049.685, -10.332)` 米，`Spawn_S3C1_Attack_Out2` 为 `(981.381, -1056.270, -10.191)` 米。多边形顶点和演员原点分别保存在事件 JSON 中。爆破后实际启用的区域组合、C1 归属与复活资格的切换时机，以及攻守活动边界变化仍待核实。用户提供的“C1 炸毁后成为进攻方复活点”已记录为第四阶段的实战行为来源。[复活区域与第四阶段状态](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

### S4 活动边界与部署界面复核

C 阶段的 `Sector_S3_2` 引用 C1、C2 及 `Base_S3_Attack_4`、`Base_S3_Defend_5`。对应主边界分别为 9、32、4 点。`ExtraSectorSplineAreaComponent` 的三个局部控制点与 `BP_BattleSector` 默认控制点一致，局部范围约 1 × 1.5 米，实例使用线性插值。C 阶段显示边界和攻守高度、显示边界实例的已存属性为附件与 Tick 设置。[组件记录及哈希](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

已检查爆破后 `Cracked_AfterLevelution_HD` 的全部 38 个导出对象，以及 `Cracked_Levelution_Forbrokenprocess` 的全部 7 个导出对象。战区、阵营活动区、据点、复活区和样条组件导出数量均为 0。检查覆盖了这两个子关卡的序列化内容，S4 运行时活动边界赋值仍待还原。[S4_source_checks](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-c1-event.json)

当前提取的 50 个 PC Lua 文件均成功解码。`BreakthroughRedeploySectorAnchorPointView` 第 52 行注册据点归属回调，第 273 行起响应归属变化，并通过 `CanBeClicked()` 更新部署可选状态。`BreakthroughSplineAreaView` 第 27 行将样条控件交给 `SetSplineAreaWidget`。界面使用的底层资格判定及边界更新函数仍待还原。[PC 部署界面回调](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/named-commander-resources/decompiled-lua/BreakthroughRedeploySectorAnchorPointView.lua:273)

map-tools 已为 PC 胜者烬区应用 S1 的 35 点 PC 边界，并增加 v46 一次性迁移。S1–S3 共 14 条边界、349 点经应用运行入口提取后全部与 PC 基础几何逐点吻合，使用既有坐标标定后的最大 XY 距离约为 0.000010625 米。S4 当前的 9 点防线、32 点攻方区、4 点守方区和 36 点 C2 占领区均来自 S3。C1大仓标点位于 C1 占领区与据点复活范围内，爆破后四条边界的实际启用状态仍待核实。[应用对标与迁移记录](D:/Programming/map-tools/docs/烬区胜者为王区域_PC资源对标.md)

进一步的区域包含检查显示，C1大仓标点位于现用 S4 攻方活动区外，UE XY 距离约 32.046 米。其余一个攻方复活标点和两个守方复活标点位于对应的 PC S3 阵营活动区内。S4 的 C2 标点与 S3 一致。爆破后攻方活动区是否扩展至仓库，以及 C1 复活范围的启用方式，仍需原生状态切换证据。[S4 区域核查图](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/app-region-comparison/s4-region-check.png)

## 攻守活动区、阶段活动区和占领区

| 阶段 | SectorID | 据点 | 阶段活动区顶点 | 攻方活动区顶点 | 守方活动区顶点 | 占领区顶点 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| A | 10020 | A 村庄 | 35 | 21 | 34 | A 55 |
| B | 10021 | B1 临时指挥部、B2 贫民区 | 38 | 36 | 9 | B1 12、B2 24 |
| C | 10022 | C1 军需仓库、C2 办公区 | 9 | 32 | 4 | C1 4、C2 36 |

共 14 个区域、349 个源控制点，插值类型均为 `CIM_Linear`。这些区域记录主关卡保存的基础边界，已标注 `event_state_scope=serialized_baseline_level_geometry`，第四阶段的运行时激活状态仍待核实。序列化世界坐标与局部样条经组件变换所得坐标的最大差异约为 `0.004786 cm`。原始点序完整保留，GeoJSON 环在需要时补回首点。GeoJSON 坐标采用 **UE 本地 XY 米坐标**，底图像素映射仍需单独标定。[区域 GeoJSON](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-regions-local-meters.geojson)

据点中心坐标按米展示，JSON 保留源厘米精度。`DetectHeight` 按资源原字段和原单位列出，其垂直范围的上下分配仍需结合运行逻辑解释。

| 据点 | 名称 | X / Y / Z，米 | DetectHeight，厘米 |
| --- | --- | --- | ---: |
| A | 村庄 | 803.972 / -847.220 / -13.765 | 1500 |
| B1 | 临时指挥部 | 865.872 / -936.140 / -7.842 | 700 |
| B2 | 贫民区 | 960.571 / -935.114 / -11.667 | 800 |
| C1 | 军需仓库 | 1053.920 / -1030.200 / -9.970 | 675 |
| C2 | 办公区 | 1126.995 / -953.488 / -11.150 | 800 |

第 602 图的初始与最大兵力字段均为 `180`。三个 Sector 记录的 `AddVoteNum` 依次为 `60 / 50 / 50`，指挥官覆盖表中的 `SectorTransTime` 均为 `30`，`CommanderSectorTransTime` 均为 `15`。最终数据使用 `serialized_sector_count=3` 记录序列化战区数，使用 `gameplay_phase_count=4` 和 `gameplay_phases` 记录包含 C1 爆破后的阶段划分，阶段划分依据一并保留。[模式、阶段及据点属性](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander.json)

## 标准部署载具

第 602 图使用 `Template5`，表内行名为 `指挥官部署通用`。所有已引用点的 `bIsUseSelfGovernedInfo=false`，冷却数值由所选模板取得。

| 阶段与阵营 | 车型 / VehicleID | SpawnerID | 配置点数 | VehicleCD / SelfVehicleCD，秒 | 单次额度字段 |
| --- | --- | --- | ---: | --- | --- |
| A 攻方 | ATV / 1103007 | `S1_GTI_ATV`、`S1_GTI_ATV2` | 2 | 15 / 15 | `bIsSingleUse=false` |
| B 攻方 | 主战坦克 / 1101001 | `S2_GTI_Tank` | 1 | 150 / 150 | `bIsSingleUse=true`，`MaxNumberForSingleUse=1` |
| B 守方 | GTQ-35 轻型坦克 / 1101005 | `S2_Hvk_Lav` | 1 | 150 / 150 | `bIsSingleUse=true`，`MaxNumberForSingleUse=1` |
| C | 标准分支生成点数为 0 | — | 0 | — | — |

四个标准点均能通过阶段、阵营、Hub、生成器引用交叉核对。A 攻方对应 `S1_Attack_Hub3`，B 攻方对应 `S2_Attack_Left_Hub`，B 守方对应 `S2_Defend_Hub_Down2`。生成器源属性 `OwnerCamp` 也保存在 JSON 中，阵营关联采用第 602 图配置和 Hub 引用共同确认的结果。[载具规则 CSV](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander-vehicle-rules.csv)

这里的点数统计配置引用的生成器。界面即时可用量读取运行时 `AvailableCount`，坦克字段中的额度 1 对应单次型配置。整局累计部署次数，以及换阶段、换边或下一回合时如何重置，仍需核实原生运行逻辑。

载具表采用三个 Sector 数组保存引用。第四阶段的载具可用性与爆破后的状态继承关系仍待验证，各条载具规则已增加 `post_destruction_vehicle_activation_verified=false`。

## 条件刷新分支

第 602 图使用 `Template4`，行名为 `指挥官阵营专属`。下列三项出现在三个阶段的 Camp 分支数组中，阵营键均为 `0`，`bIsDynamicallyBalancedVehicle=true`，`bIsSingleUse=false`。条件枚举保存为 `ELeftVoteLessthanX`，对应剩余兵力低于指定阈值。

| 生成器演员 | 实际 VehicleID / 车型 | 条件原始键 | 阈值 | VehicleCD / SelfVehicleCD，秒 |
| --- | --- | ---: | ---: | --- |
| `S1_GTI_Camp_ORV` | 1102001 / ORV 突击车 | 0 | 130 | 80 / 80 |
| `S2_GTI_Camp_ORV` | 1102001 / ORV 突击车 | 1 | 120 | 80 / 80 |
| `S2_GTI_Tank_3` | 1101006 / AAV 两栖装甲运输车 | 0 | 100 | 90 / 90 |

**第三项的车型已按 ID 复核为 AAV。** 第 602 图该项的文字标签保存为 `M1A4主战坦克`，数字 ID 保存为 `1101006`。当前 PC `VehicleDataTable` 将该 ID 关联到 `AAV两栖装甲运输车`、`EAnimVehicleType::AAV` 和 `BP_AAV7_HD`，模板也使用两栖装甲运输车名称。

条件键 `0/1` 的原生求值语义、动态平衡分支的启用判定和首次刷新时机仍待核实。三个阶段数组中的重复条目已逐条导出，CSV 共包含 13 条阶段与生成器引用。[原始条件及车型引用](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander.json)

## 载具地点

下表列出生成器原点的 UE 世界坐标，单位为米。运行时贴地、避障或随机生成调整需要进一步核实。

| 分支 | 生成器演员 | X / Y / Z，米 |
| --- | --- | --- |
| 标准 | `S1_GTI_ATV` | 674.085 / -719.546 / -1.839 |
| 标准 | `S1_GTI_ATV2` | 681.491 / -717.646 / -1.845 |
| 标准 | `S2_GTI_Tank` | 600.910 / -972.383 / -3.002 |
| 标准 | `S2_Hvk_Lav` | 1127.600 / -990.960 / -10.295 |
| Camp | `S1_GTI_Camp_ORV` | 623.539 / -963.893 / -1.901 |
| Camp | `S2_GTI_Camp_ORV` | 612.386 / -968.502 / -2.462 |
| Camp | `S2_GTI_Tank_3` | 599.994 / -980.463 / -2.809 |

主关卡共保存 9 个载具生成器演员，第 602 图配置引用其中 7 个。`S1_GTI_ATV3`、`S1_GTI_ATV4` 的指挥官启用状态尚无配置引用支持。两个 Tank 演员共享 `SpawnerID=S2_GTI_Tank`，本次关联同时使用 ID 和生成器类型，分别匹配标准部署与 Camp 分支。[生成器及部署点完整记录](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/pc-ember-commander.json)

## 冷却、审批和数量限制的核实范围

| 配置来源 | 已读取值 | 仍需验证的运行语义 |
| --- | --- | --- |
| 指挥官车型模板 | 上表各车型 `VehicleCD`、`SelfVehicleCD` | 赋值对象、倒计时起点及重置时机 |
| PC 基础攻防表 110102 | 攻守双方 `PlayerVehicleRefreshCD` 字段均为 120 秒 | 与车型模板字段的最终叠加关系 |
| 指挥官数据组件默认值 | `VehicleDeployApprovalDuration=15`，`VehicleDeployApprovalRejectCoolDown=75` | 申请、批准与拒绝状态转换 |
| `CommanderVehicleDeployLockTable` | 包含主战和轻坦等车型，保存 `MapID=0`、`SectorID=-1`、`Camp=-1` | 原生通配匹配规则 |
| 第 602 图空投限制表 | 两阵营额度均为 2，策略为 `AirDropVehicle` | 具体空投对象的运行时计数 |
| 单次型配置 | B 阶段两种坦克各保存额度 1 | 跨阶段、换边及回合重置 |

当前 PC 包内的部署 Lua 读取 `AvailableCount`、`AllSpawnAndAlive`、生成器冷却和玩家冷却。两套冷却同时有效时，详情界面显示较长的剩余值。该脚本证据可追溯到当前 PC 原始负载，客户端实际调用路径和原生字段赋值仍需进一步核实。[PC 部署脚本](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/named-commander-resources/decompiled-lua/BreakthroughRedeployPointHubItemDetail.lua)

## 校验与复现

本轮通过 232 个 Pak 的主索引与目录 SHA-1 校验，目录含 1,225,892 条文件记录。目标提取共 205 个文件，全部通过资源记录 SHA-1 和输出 SHA-256 复核。46 张表均精确读到序列化末尾，未解析字段数量为 0。基础区域、标准部署引用、C1 事件关联和 30 个复活区域演员引用均通过交叉校验。[校验报告](D:/Programming/map-tool-3D/resources/pc-1.101.37119.18/ember-commander-audit/commander-binding-validation.json)

核心资源来源如下。

- 配置表来自 `DeltaForce/Content/Paks/pak-0-0-pakchunk2-WindowsClient.pak`。
- 主关卡来自 `DeltaForce/PackContent/Paks/pak-0-0-pakchunk214-WindowsClient.pak`。
- 相关蓝图来自 `pakchunk139`，HD 载具子关卡来自 `pakchunk82`。后者的导出对象中载具生成器数量为 0。
- 配置文件和部署 Lua 来自 `DeltaForce/Content/Paks/pak-0-0-pakchunk1-WindowsClient.pak`。

恢复索引和基础表使用 `scripts/recover_pc_commander_config.py`。所有已提取表保存在 `named-commander-resources/decoded-tables.json`，关卡与蓝图解析保存在 `decoded-packages/`。本次新增的 PC 字段处理包含文字引用尾字段、64 位值和集合属性，按各字段边界校验。

基于现有具名提取结果复核最终数据可运行以下命令。

```powershell
.\.venv\Scripts\python.exe -B -X utf8 scripts\decode_pc_named_assets.py
.\.venv\Scripts\python.exe -B -X utf8 scripts\audit_pc_ember_commander_binding.py
```

`audit_pc_ember_commander_binding.py` 同时调用 `audit_pc_ember_levelution.py` 生成第四阶段事件证据和复活区域候选数据。后者复核 C1 引用、组件坐标变换、五个蓝图函数字节码和原生方法名标记。

本轮的主要未完成项包括 C1 爆破后的原生归属赋值、复活区域选择、活动边界变化，以及载具条件求值、冷却赋值与累计次数重置。JSON 使用 `live_server_or_match_verified=false` 记录运行状态核实范围。

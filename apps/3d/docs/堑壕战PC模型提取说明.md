# 堑壕战 PC 轻量材质贴图预览

## 打开与文件

双击 `launchers/打开堑壕战PC贴图版.cmd`，或从根目录 `打开模型.cmd` 选择 **5**。

交付目录：`resources/pc-1.101.37119.18/maps/trench/exports/`。

- `trench-pc-textured.blend`：贴图已打包的 Blender 工程，约 159.45 MiB。
- `trench-pc-textured.glb`：贴图内嵌的独立模型，约 141.16 MiB。
- `textured-overview.png`、`textured-top.png`、`textured-detail.png`：实际场景检查图。
- `textured-build-report.json`、`textured-validation-report.json`：统计、SHA-256 与重开检查结果。

按本次要求不再保留独立白模；替代版本验证后，原白模 `.blend`、`.glb` 和三张白模预览图移入 Windows 回收站，可恢复。源几何、原始负载、材质与地形恢复数据仍保留，重建贴图版不依赖白模文件。

当前已按要求改用 **128／256 轻量标准**，高体积版本验证替换后也移入回收站，原文件名和打开入口不变。GLB 从 1,093.65 MiB 降至 141.16 MiB，缩小约 87%；模型几何、实例、材质绑定与坐标不变。原始贴图和恢复中间数据不删除。

中键旋转、Shift＋中键平移、滚轮缩放、Home 全景。项目内 `02_PC_*` 集合按源场景分类，隐藏的 `REFERENCE_*` 保存贴花和远景参考。

## 来源与恢复范围

来源是本机 `D:\Delta Force\Delta Force` 的 **PC 1.101.37119.18.19** 安装资源。地图内部名为 `Retrowar`；地图分包选择表将其关联到 `pakchunk100` 与 `pakchunk214`。读取原始命名索引和所需资源，未展开整个游戏，未启动游戏或访问进程内存。

本次没有使用手游几何，也没有通过路径排序猜测模型对应关系：模型名称来自验证过的 PC Pak 目录；每个提取负载核对 Pak SHA-1，另存 SHA-256；摆放来自 PC 关卡组件的父子变换和原生实例矩阵。

| 项目 | 数量／说明 |
|---|---|
| 解析的基础视觉场景包 | 623 |
| 命名静态模型 | 3,691，全部成功解析 |
| 恢复的摆放实例 | 13,564 |
| 默认可见实体 | 11,300 |
| 隐藏参考 | 2,263 个贴花实例、1 个重复远景 LOD |
| 地形 | 2,016×2,016 米；64 块查看网格 |
| 源高度采样 | 2,017×2,017 个 1 米采样；查看工程取 2 米间隔 |
| 原生实例数组 | 52 个；其中 21 个源数组明确为空，未在原点虚构对象 |

保留模型最高可验证的源渲染网格、UV0 与源法线；不以方块替代建筑。反复出现的沙袋、岩石等共享网格数据；不同组件覆盖材质仅按其真实差异输出。实体实例合计约 3,975 万三角面，地形约 203 万；本次只减小贴图和文件体积，几何仍较重，不是完整的网页性能优化版。

## 轻量贴图规格

- 基础色最高 256 像素；不透明基础色使用 JPEG 质量 85，透明裁切材质保留 PNG 和 Alpha。
- 切线法线最高 128 像素，使用 PNG，缩小后重新归一化；网格自身的源顶点法线不变。
- 每块地面有效区为 256×256，另留四边各 2 像素接缝边，总尺寸 260×260。直接从源分层权重重新烘焙，112 条接缝仍为零像素差。
- 轻量图像合计约 23 MiB，GLB 中为 387 张 JPEG、417 张 PNG。细节清晰度低于旧高体积版，但所有模型、材质槽和摆放保持一致。

源网格中仅删除查看器不接受的重复索引三角面和完全重复面，逐模型数量记录在构建报告；完整原始缓冲和源坐标不变。UE 的顺时针索引在 Y 轴反射后直接成为 Blender 正面，已与全部模型的独立 TangentZ 法线核对，避免重复反转造成表面发黑。

## 材质恢复方法与边界

- 全部 3,691 个模型已核对原生分段表：材质编号、三角面范围及顶点索引范围一致；场景材质使用真实 `OverrideMaterials` 覆盖，而非总取第一个材质或按相似名称配图。
- 追溯 918 个材质及父材质包。所需 1,388 张贴图全部成功解码，其中 851 张由原始虚拟纹理页拼接、537 张使用普通源 mip；边界、压缩数据和像素尺寸均检查。恢复中间图保留较高分辨率，交付工程使用上述轻量派生图。
- 默认可见实体使用 462 种材质：322 种恢复基础色路径；124 种复杂多层材质使用原贴图、掩码与缩放参数生成静态混合近似；16 种灯具等材质仅有常量或尚未解析，使用有标注的中性预览。高级岩石、道路等亦未重建全部层次效果。
- 法线图按源 RG 数据还原切线法线并转换到 OpenGL 约定；粗糙度、金属度、湿润、动态灯光和距离相关效果未完整复现。**原始材质绑定恢复，不等于完整原版着色器恢复。**
- 地面直接使用命名 `SubTexture` 分区表、256 块原始权重和九层 DTA 源纹理，未按文件排序猜测层次。64 块静态地表贴图检查了 112 条接缝，最大像素差为零。UNORM3 混合与序列化平铺参数用于预览，游戏的高度／距离／湿润混合不在完整恢复范围内。
- 共打包 804 张实际使用的独立图片（缩小后再次去重）；工程和 GLB 可脱离游戏、源图片目录及白模查看。网格 UV 的 V 轴按图像坐标约定转换，原始 UV 数值仍保留在 `source-data`。

## 尚未恢复的内容

- 原生地形孔洞数据已保留，但尚未应用；部分隧道或洞口可能被地表遮挡。
- 不包含模式／破坏状态叠层、动态事件、运行时蓝图、完整植被、碰撞和通行逻辑，不是完整可玩关卡。
- 所有地形共享边高度完全一致，细层高度与源边界值相符；一个 LOD3 粗层的存储边界仍有约 0.244 米差异。没有修平、钳制或改写样本来掩盖它；细层和粗层验证结果分别记录。
- 尚未完整恢复的贴花仍隐藏保留，不将其作为不透明平面覆盖地面。风机的远景合并 LOD 与近景同时存在，远景参考默认隐藏。

## 复核与复现

代码在 `scripts/`，几何中间数据在本地图 `source-data/`，材质、源贴图、烘焙与证据记录在 `material-data/`。原始提取清单、命名引用、场景组件和各级模型缓冲均保留。

普通 Python 使用项目虚拟环境：

```powershell
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_trench.py --stage scenes
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_trench.py --stage meshes
.\.venv\Scripts\python.exe -B -X utf8 scripts\prepare_pc_trench.py
.\.venv\Scripts\python.exe -B -X utf8 scripts\recover_pc_trench_materials.py --stage collect
.\.venv\Scripts\python.exe -B -X utf8 scripts\recover_pc_trench_materials.py --stage sections
.\.venv\Scripts\python.exe -B -X utf8 scripts\recover_pc_trench_materials.py --stage recipes
.\.venv\Scripts\python.exe -B -X utf8 scripts\recover_pc_trench_materials.py --stage textures
.\.venv\Scripts\python.exe -B -X utf8 scripts\recover_pc_trench_ground.py --stage collect
.\.venv\Scripts\python.exe -B -X utf8 scripts\recover_pc_trench_ground.py --stage bake
.\.venv\Scripts\python.exe -B -X utf8 scripts\bake_pc_trench_materials.py
.\.venv\Scripts\python.exe -B -X utf8 scripts\prepare_pc_trench_light_preview.py
```

提取依赖当前 PC 安装、已经配置的资源索引读取器和 Oodle 库；仅查看已交付模型不需要这些依赖。密钥不会写入报告或日志。

使用本机 Blender：

```powershell
$trenchBlender = 'D:\blender-5.3.0-candidate+v53.f78a5e153839-windows.amd64-release\blender.exe'
& $trenchBlender --background --python-exit-code 1 --python scripts\build_pc_trench_textures.py
& $trenchBlender --background resources\pc-1.101.37119.18\maps\trench\exports\trench-pc-textured.blend --python-exit-code 1 --python scripts\validate_pc_trench.py -- --textured
```

构建默认使用轻量标准，拒绝覆盖已经存在的交付模型；确认无手工修改后，才可显式使用 `-- --rebuild`。验证不保存或改写模型，检查源几何、UV 转换、材质分段和组件覆盖、坐标、地形、内嵌图片哈希、分辨率上限及 GLB 重导入。没有白模时，构建脚本在内存中从源几何组装，不另外生成白模文件。

本次替换先在 `exports-light-staging/` 完成构建与验证，再由 `scripts/promote_pc_trench_light_preview.ps1` 检查新旧文件哈希并替换；回收和移动记录保存在本地图 `light-preview-replacement.json`。正常查看只需 `exports/` 的当前工程，无需暂存目录。

虚拟纹理布局参考公开的 [CUE4Parse FVirtualTextureBuiltData](https://github.com/FabianFG/CUE4Parse/blob/master/CUE4Parse/UE4/Assets/Exports/Texture/FVirtualTextureBuiltData.cs) 和 `FVirtualTextureDataChunk`，使用本地独立实现做边界、分块与图像校验。

其他四张地图工程的尺寸及 SHA-256 均与原保留清单一致，五个启动入口均经过实际 `--check` 检查。旧手机整包备份当前已不在目录内；此前已有清理授权，检查脚本仅对此精确路径记录为“已不在目录”，不跳过其他源文件和模型的保护检查。本次没有删除该备份。

未修改 `map-tools` 应用，未提交、推送或上传第三方资源；公开分发和赛事使用仍需确认许可。

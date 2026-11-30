# 天际港 PC 轻量贴图版

打开 `launchers/打开天际港PC贴图版.cmd`，或在根目录 `打开模型.cmd` 中选择 **6**。需要本机 Blender；当前入口配置为 Blender 5.3。

交付文件在 `resources/pc-1.101.37119.18/maps/skyline/exports/`：

- `skyline-pc-textured.blend`：图片内嵌的查看工程，重复物件使用 Geometry Nodes 矩阵实例。
- `skyline-pc-textured.glb`：图片内嵌的 glTF 2.0 模型，使用 GPU 实例扩展；查看器需支持 `EXT_mesh_gpu_instancing` 和 `KHR_mesh_quantization`。
- `textured-overview.png`、`textured-top.png`、`textured-detail.png`：实际模型预览。
- `textured-build-report.json`、`glb-build-report.json` 和两份 `*-validation-report.json`：统计、哈希及验证结果。

本次交付 `.blend` 约 **297 MiB**，`.glb` 约 **319 MiB**。恢复 128,810 处源摆放，其中 109,859 处实体默认显示，贴花等参考不混入实体渲染。Blender 将可见摆放合并为 6,256 个矩阵批次，共享 4,985 个实际可见源网格；GLB 同样复用网格，不把实例展开成重复顶点。

已重新打开工程，逐批核对全部可见实例与 Geometry Nodes 的实际求值数量，并核对源网格及 UV、所有内嵌图片哈希。GLB 独立校验了几何、UV、全部可见变换、图片及缓冲边界；112 条地面贴图接缝的像素差为零。GLB 的源矩阵到 float32/TRS 表达最大分量差约 0.00012，含剪切的变换使用完整矩阵节点，没有强行转换为 TRS。

中键旋转、Shift＋中键平移、滚轮缩放、Home 全景。集合按原始场景组分类，可单独隐藏。源网格原型默认隐藏；不要隐藏它们所在集合的依赖关系，否则共享实例可能无法求值。

## 来源与轻量化

来源为本机 `D:\Delta Force\Delta Force`，资源版本 `1.101.37119.18.19`。天际港内部名为 `Skyline`，主要场景来自 `pakchunk187`。目录与目标负载均按既有 PC 校验流程读取，没有启动游戏、修改安装文件或混用手游模型。

- 读取 917 个基础视觉／地形场景包，找到 6,621 个具名网格引用。
- 基础色最高 256 像素，法线最高 128 像素；不透明基础色为 JPEG 质量 85，透明裁切保留 PNG。
- 地面每块有效区 256×256，四边另留 2 像素边距，使用原始分层纹理与权重进行静态烘焙。
- 网格选用真实源 LOD：建筑结构优先选择不超过最高顶点数 50% 的可用层级，小道具优先 25%；没有适当层级时使用最小的已验证源层级。未进行合成简化，也未以方块代替建筑。
- 独立源网格从约 2,608 万三角面降至约 678 万；这是共享网格数量，不是展开所有实例后的总三角面数量。
- 所有摆放保留源 4×4 矩阵。Blender 用共享矩阵实例控制对象和文件体积；GLB 对可分解变换使用 GPU 实例，对含剪切等变换保留普通矩阵节点。
- GLB 顶点坐标保留 float32，法线使用 8 位归一化分量；网格和图片均共享、内嵌，不依赖游戏目录。

1 Blender 单位为 1 米。原始高度场为 2017×2017 个 1 米采样，对应 2016×2016 米；查看网格按 2 米采样。该地形范围不是小地图图片的标定范围，不能拿它直接计算二维底图比例尺。

## 恢复边界

当前是基础静态场景，不是可玩关卡。材质槽、组件覆盖及父材质参数保留来源依据，但多层材质和地面混合是低分辨率静态预览，不等于完整 UE 着色器。动态光照、湿润、完整植被、贴花、碰撞和大事件前后状态没有完整重建。

源高度场共享边差异为零；有一处细层地形保存的包围高度与实际样本相差约 0.196 米。本次保留原始样本并记录差异，没有钳制、修平或宣称所有源边界都一致。原生地形孔洞数据保留，但尚未应用。

一个源组件的缩放为零，没有可渲染表面，按非渲染源数据记录；没有为其虚构非零变换。部分实例保存的 GUID 数量为矩阵数量两倍，使用独立的真实矩阵数组、边界和仿射检查恢复，没有把 GUID 条目直接当成摆放数量。

## 复现与缓存

普通脚本使用项目虚拟环境，按顺序运行：

```powershell
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_skyline.py --stage scenes
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_skyline.py --stage meshes
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_skyline.py --stage geometry
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_skyline.py --stage light-geometry
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_skyline.py --stage placements
.\.venv\Scripts\python.exe -B -X utf8 scripts\extract_pc_skyline.py --stage terrain
.\.venv\Scripts\python.exe -B -X utf8 scripts\prepare_pc_skyline_textures.py --stage collect
.\.venv\Scripts\python.exe -B -X utf8 scripts\prepare_pc_skyline_textures.py --stage sections
.\.venv\Scripts\python.exe -B -X utf8 scripts\prepare_pc_skyline_textures.py --stage recipes
.\.venv\Scripts\python.exe -B -X utf8 scripts\prepare_pc_skyline_textures.py --stage textures
.\.venv\Scripts\python.exe -B -X utf8 scripts\prepare_pc_skyline_textures.py --stage ground
.\.venv\Scripts\python.exe -B -X utf8 scripts\export_pc_skyline_glb.py
```

Blender 构建及只读重开验证：

```powershell
$skylineBlender = 'D:\blender-5.3.0-candidate+v53.f78a5e153839-windows.amd64-release\blender.exe'
& $skylineBlender --background --python-exit-code 1 --python scripts\build_pc_skyline.py
& $skylineBlender --background resources\pc-1.101.37119.18\maps\skyline\exports\skyline-pc-textured.blend --python-exit-code 1 --python scripts\validate_pc_skyline.py
.\.venv\Scripts\python.exe -B -X utf8 scripts\validate_pc_skyline.py --glb
```

构建默认拒绝覆盖已有交付文件。明确需要重建时才使用 `--rebuild`。完整提取依赖本机原始游戏及已配置的读取工具；打开交付文件不需要这些依赖。

新提取的外部纹理负载在低 mip 解码后立即清理；验证完成后清理本次 `raw/` 及未使用的最高 LOD 派生缓存，保留轻量几何、材质映射、地形及来源哈希。没有生成额外白模或高清工程。资源公开分发及赛事使用仍需确认相应许可。

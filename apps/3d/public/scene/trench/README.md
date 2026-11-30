# 堑壕战浏览器场景 v3

单位为米：x=(lng-128)*4.6875、z=(-lat-128)*4.6875，y 保留源高程。

首屏文件：manifest.json、geometry.json、terrain.json、terrain-color.webp、material-color.webp、material-normal.webp。原近景另加载 geometry-detail.json、terrain-detail.webp；增强版按需加载 closeup/ 下的清单、几何和两张图集。全部运行资源合计 9,803,115 字节（9.35 MiB），首屏约 6.65 MiB。载具库和应用代码另计。

- JSON 载荷包含 encoding=gzip-base64、rawBytes、sha256、data；SHA-256 针对解压后数据，偏移四字节对齐。
- positions 为每网格包围盒内 Uint16 量化坐标（或 Float32 回退），解码 packed[i]*scale[i%3]+min[i%3]；基础网格最大实际世界误差约 1.22 毫米。
- normals 为 normalized Int8 xyz；indices 按 componentType 读取；instances 是列主序 Float32 Matrix4。
- uvs 为 Uint16 容器内的 12 位量化 UV0，按其 min/scale 解码；tiles 为 Uint8 图集格号，同一三角形格号相同。0–7 为通用材质，8–63 为源材质。图集包含环绕包边，averageColors 按从上到下排列。
- terrain 为 601×601 Uint16 高度，h=packed*heightScale+heightOffset，2 米间隔，误差低于 5 毫米。显示默认 4 米；清晰近景构建视点附近 256 米方形的 2 米网格，与粗地形衔接。
- 地表底色不含建筑投影；精细版从原始烘焙重新采样，北边 uv.y=1，西边 uv.x=0。

基础几何仍为 919 份网格、10,515 处摆放、2,202,186 个实例三角形，179 个场景批次。24 个精细结构按距离替换基础几何，全部启用最多增加 40,580 个实例三角形；局部精细地形增加 1 批次和 32,768 个细分三角形。

56 种源材质使用恢复的 UV 与材质槽，部分旧 LOD 通过唯一的槽位导入名称对应恢复材质，其他表面使用通用材质。并未恢复完整游戏着色器或组件覆盖。详见 docs/3D画质细化说明.md。

重建：.venv/Scripts/python.exe -B -X utf8 scripts/build_trench_web_assets.py。仅修改生成目录，不修改原始资源。

然后运行 .venv/Scripts/python.exe -B -X utf8 scripts/build_trench_closeup_assets.py，恢复增强包引用与体积报告。只更新增强包时单独运行此命令。

增强包包含 32 类原生高精度 LOD、17 种优先源材质和 8 类回退材质。UV 使用 16 位量化，图集有效格为 304 像素。均衡档最多选择 48 个可见近景实例、120,000 个精细三角形；精细与基础实例互相替换。标准／增强切换不改变部署、摆放或地图数据。

表面微细节由独立 Worker 首次按需生成、全场景共用，不包含额外图片文件。第一人称复用原基础网格做逐实例裁剪。自动画质和具体资源边界见 docs/3D近景增强样板.md；实际设备帧率与画面由用户验收。

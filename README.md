# 三角洲地图工具 · 2D / 3D 开发工作区

两个独立开发入口、共用资源库，逐步提取公共能力。本次是目录与共享基础迁移，不代表三维已完成独立渲染或已统一发布。

## 下载

[0.2.1-beta.1 预发行版](https://github.com/Deng0430/delta-force-tactical-map/releases/tag/v0.2.1-beta.1) 提供 2D 工具的 Windows x64 WebView2 安装包和 Android 测试 APK，不再另发 Electron 版。本次修复了旋转地图后拖动兵棋可能跳出视野的问题，并更新地图编辑器和断轨室内分层。需要稳定版本可下载 [0.2.0](https://github.com/Deng0430/delta-force-tactical-map/releases/tag/v0.2.0)。

## 开发

需要 Node.js 24。现有本地依赖已保留；新检出代码时分别运行 `npm --prefix apps/2d ci` 和 `npm --prefix apps/3d ci`，根目录暂不合并两端依赖锁文件。

```text
npm run dev:2d        # 2D，默认 http://127.0.0.1:5173
npm run dev:3d        # 3D 集成开发，优先 http://127.0.0.1:5174
npm run build:2d
npm run build:3d
npm run test:shared
npm run test:2d
npm run test:3d
npm run resources:check
```

两个入口使用原有不同端口，不会改变浏览器存档来源。3D 集成入口仍包含自己的 2D / 3D 切换，不依赖另一个开发服务同时运行。

## GitHub Pages 网页版

先发布独立的 2D 网页版，3D、Windows 和 Android 的构建命令保持不变。用 Node.js 24 在工作区根目录运行：

```sh
npm --prefix apps/2d ci
npm run build:pages
npm run preview:pages
```

预览时打开终端显示的地址（默认 `http://127.0.0.1:4173/delta-force-tactical-map/`）。Pages 构建输出在 `apps/2d/dist-pages`，与安装版的 `dist` 隔离。网页根据部署子目录加载瓦片、图标、高度和室内图，不改动模式 JSON 或原生战术包中的路径。

首次发布：提交代码和正在使用的运行素材，在 GitHub 仓库的「Settings → Pages → Source」选 **GitHub Actions**，然后在 Actions 中运行 **Deploy 2D web to GitHub Pages**（`main`），或推送 `main` 的网页改动触发构建。流程只上传构建产物，从 GitHub 读取实际部署前缀，不提交构建目录。不要上传 `source`、原始提取资源、旧地图包或安装包。

新的室内图需要和对应配置一起提交；当前包括攀升的 C 区和 D2、临界点、风暴眼。构建会核对当前地图配置引用的底图瓦片、室内图和高度文件，缺少时停止并列出路径。腾讯 CDN 底图仍需联网。浏览器存档不会自动同步到安装版，可通过原生战术包互传。

## 目录

- `apps/2d`：2D 战术地图、WebView2 与 Android 工程，当前版本为 `0.2.1-beta.1`。
- `apps/3d`：原 map-tool-3D 的独立实验代码，保留原版本与渲染行为，没有被新版 2D 覆盖。
- `packages/core`：共享上下文、坐标与战术数据契约，以及回合、据点阶段、绘制提交、兵棋移动、撤销、战术存档和原生包导入导出规则。
- [`packages/ui`](packages/ui/README.md)：两个入口共用的正式版样式、顶部工具栏、绘制控件、图层、兵棋推演和点位面板。3D 视图切换由 3D 入口接入，地图交互和平台仍分别适配。
- 其他 `packages/*`：数据、平台与渲染模块的后续迁移边界。
- `native`：当前 2D 原生工程的本地路径别名及说明，实际代码仍在应用内以保留相对路径。
- `release/2d`、`release/3d`：两个分发出口。各应用的 release 为目录联接，不产生第二份安装包。
- `docs/workspace-migration.md`：本次迁移结果、验证、回滚线索与下一阶段清单。

## 地图编辑器

点正式版顶栏的“地图编辑器”可在当前页面进入，沿用当前地图、模式、游戏数据端、阶段和攻守视角。返回后保留原战术部署、回合和撤销记录；地图配置仍自动保存到本机。“应用并返回”额外通知同一入口中已打开的其他窗口。旧的 `mode-config.html` 独立地址仍可使用。

编辑器与战术板共用底图的缩放、拖拽和瓦片加载设置，并提供指南针、临时测距和点位文字注释开关。点击左栏底部的「载具刷新规则」会直接打开右栏，可逐条编辑或从表格导入。

添加滑索时，倾斜滑索依次点击 A、B 两端，高度可后补；垂直滑索只在地图点一次，再填写底部和顶部高度，地图上显示一个带角标的图标。两类滑索都随地图配置保存，支持撤回和导入导出；旧有未分类的滑索仍可在属性中补做标定。

2D 入口还可编辑载具生成坐标，并对能匹配的 PC 据点／基地展示只读步兵部署候选区。3D 入口未跟进 2D 的完整数据结构；除本次接入的滑索字段外，不保证其他新版地图字段在 3D 配置导入导出中保留。

## 战术包互导

两端可以通过“导出 → 原生战术包”手动传递同一地图、模式和数据端的战术，不自动共享本地存档。当前回合与当前阶段包只导入所含回合，不清除未包含的回合；“全部数据”可以带上对局状态，覆盖时只替换文件指定的地图上下文。

## 资源

资源库：`D:/Programming/delta-force-resources`，不在本 Git 仓库内。

两端 `source` 指向资源库同一份 `curated`，3D 的 `resources` 通过兼容目录访问按 PC/手游版本整理的数据。原件不自动同步更新，实验修改应另存版本；浏览器运行与安装包只使用各自 public 的冻结运行数据，不读取外部资料目录。

原 `sync:2d` 整份复制命令已停用，避免覆盖独立开发与重新产生资源副本。旧实现仅以文本留档。公共功能今后逐项接入，不通过整份工程复制更新。

## 旧入口退役（新入口重建已完成）

运行脚本已使用新工作区/共享资源定位，Python 工具当前使用专用 Conda `map-tool` 环境，不再继承 base 的包。项目内旧 `apps/3d/.venv` 已按用户要求移入回收站，不再被任何启动入口使用。旧路径的 59 个兼容链接已移入资源库的迁移回滚记录，未删除它们指向的实体。

请在 **D:/Programming/map-tool** 打开 Codex/编辑器项目。旧的两个根目录只剩迁移说明和 `.git` 会话指针，关闭占用它们的会话后可移除，不再需要目录里的旧开发入口。

```text
npm run tools:check
npm run test:paths
npm run tools:python -- 2d some-script.py [参数]
npm run tools:python -- 3d some-script.py [参数]
```

Conda 定义、Windows 精确锁和补充 pip 依赖在 `tools/python/`；当前解释器通过被 Git 忽略的 `runtime.local.json` 选择。npm 工具命令会自动通过 Conda 运行，不要求先激活终端。详情见 `tools/python/README.md`。Blender 的 bpy/mathutils 仍由 Blender 自带 Python 提供。

注意：四个历史解析辅助模块原本已缺失，`tools:check` 会明确列出，不应把环境检查通过理解为全部旧提取流程已恢复。已有应用开发、模型查看和共享资源读取不依赖这些缺失模块。

Git 历史留在工作区根目录。旧版本仍可从原有 Git 标签和 Release 下载。

# 统一版构建和验收

开发入口仍然分开：根目录下 `npm run dev:2d` 是单独的平面工作台，
`npm run dev:3d` 是使用同一工作台的 2D/3D 版，`npm run desktop:3d` 通过 Tauri 启动。
Windows 和 Android 都使用 `apps/2d` 的原生工程，3D 目录中的旧原生工程不用于发行。
自行部署完整版时，安装以下依赖后执行 `npm run check:assets`、`npm run build:3d`，
将 `apps/3d/dist/` 中的全部文件发布到网站根路径，确保 `/scene/` 可访问。现有 GitHub Pages 工作流仍只构建 2D。

## 资源边界

- 使用 Node.js 24，在根目录依次执行 `npm ci --prefix apps/2d` 和 `npm ci --prefix apps/3d`。
- 仓库中的 `apps/3d/public/scene` 已包含 9 张地图、16 种载具的精简运行文件，普通构建不需要外部模型库。
  整个目录不存在时才回退到工作区旁的
  `delta-force-resources/runtime/3d`。设置 `DELTAFORCE_SCENE_DIR` 可以显式指定含有各地图子目录和 vehicles 的根目录。
- `npm run check:assets` 读取运行清单，检查注册、米制比例、分块长度、解压数据哈希、贴图头及载具。它不检查资源授权。
- `npm run prepare:assets` 将发行子集整理到共享资源库，优先使用同盘硬链接。
  原地写入会影响两个入口；如生成器以换文件的方式更新，旧硬链接会保留旧内容，重新准备时会提示冲突，不会擅自覆盖。
- 场景目录默认忽略新文件。仅跟踪 [运行清单](../apps/3d/scene-assets.lock.json) 内的 JSON 和 WebP。
  更新时逐项审核运行引用和 SHA-256，按具体文件路径暂存；仅新增的已审核文件需要 `git add -f -- <文件路径>`，不要强制添加整个目录。
  `npm run test:release` 对照实际运行引用与清单，`npm run check:publish` 核对 Git 索引中的路径和文件哈希。
  禁止提交提取原件、归档场景、制作报告、环境、私钥和安装包。游戏素材不适用代码的 MIT 许可，公开发布前应确认再分发许可。
- `apps/3d` 的 `assets:*` 是本地资源制作入口，依赖未随仓库公开的制作脚本和源文件。
  构建安装包只读取准备好的运行资源，不需要执行这些入口。只想使用工具时请下载 Release 中的安装包。
- 克隆后可先运行 `npm run test:shared`、`npm run test:2d`、`npm run test:release` 和
  `npm --prefix apps/3d run test:touch`。完整的 `npm run test:3d` 另含历史资源回归，要求原始场景和 Python 环境；
  验证仓库内置资源时，在根目录执行 `npm run build:unified` 后运行 `npm run test:catalog:cpu` 即可。

## 生成安装包

1. 使用同一版本号更新根目录包、两个应用包及其锁文件、Cargo 版本和 Android 版本名；Android 版本码必须递增。
2. 先运行 `npm run test:release`、`npm run check:assets`、`npm run check:publish`。
3. Windows 使用 `npm run build:win`（Rust、MSVC、WebView2）。
4. Android 使用 `npm run build:android`（Java 21、Android SDK 36）。已有 Gradle 依赖缓存时可追加 `-- --offline`。
5. 两个构建共享同一份 `apps/2d/dist-unified`，请串行执行。产物在 `release/<版本号>/`。
   当前 Android 采用和此前相同的 debug APK 分发方式；不要把它称为应用商店签名版。
6. 执行 `npm run verify:release`，对照 Tauri 编译缓存和实际 PE 嵌入字节，并逐个校验 APK 中的资源。
   单平台可追加 `-- --win` 或 `-- --android`。保留编译目录和原始前端输出至验收完成。
   若设置环境变量 `SEVEN_ZIP_EXE` 指向可信的 7-Zip 命令行程序，Windows 还会在不启动安装包的情况下将内嵌程序与本次编译结果逐字节比对（仅允许 Tauri 写入 NSIS 标识）。
7. 执行 `npm run test:catalog:cpu`，从上述前端输出串行加载所有地图及载具；校验滑索、碰撞、拾取、纹理尺寸、显示模式和释放。
   此项不启动界面，用图片头模拟位图尺寸，不替代 WebGL 渲染和手机实测。

发布前用最终两个文件重新计算 SHA-256 和字节数。版本目录里随附的 `updates.json` 只用于本地核对；
确认对应 GitHub Release 的文件已公开且哈希完全一致后，才更新 `apps/2d/public/updates.json`。

## 首次安装及升级复测

- 在测试环境保留旧方案，先导出原生备份。确认 Windows 应用标识一致、APK 包名及签名一致、版本码递增。
- 安装后检查旧战术、更新提醒、配置器、文件导入导出。初次打开没有存档时从 2D 开始。
- 测试九张场景的加载、镜头同步、缓存与连续换图，确认未接入场景的地图仍可使用 2D。
- 斜视拖动步兵、分队、建筑和载具，再双指缩放旋转；检查绘图状态、路线起点与工具优先级。
- 探索时同时移动和转向，测试飞行升降、切后台、恢复、低内存回退。低内存设备在 2D 停留 30 秒后允许释放场景。
- 本地模型不需要另行下载；部分平面底图瓦片仍使用网络。

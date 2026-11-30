# Windows WebView2 测试版

Windows 源码已直接从 Electron 替换为 Tauri 2 / WebView2；React 地图逻辑与 Capacitor Android 工程继续共用。未修改已发布的 GitHub Release。

## 运行

- 直接运行：`release/deltaforce-tactical-map-0.2.0-webview2.exe`。
- 安装测试：`release/deltaforce-tactical-map-0.2.0-webview2-setup.exe`。
- 直接运行需要已有 WebView2 Runtime；安装器会检测，缺少或版本过低时联网安装。用户不需要 Node.js、Rust 或 Visual Studio。
- 两种 EXE 使用同一份新壳存档；不要同时运行旧 Electron 版和新壳来测试迁移。

## 存档与升级

- 新版浏览器数据：`%LOCALAPPDATA%\com.maptools.tactical\WebView2`。
- 迁移备份：`%APPDATA%\com.maptools.tactical\migration-backups`。
- 旧 Electron 数据：`%APPDATA%\map-tools`，不直接修改。
- 首次启动检测旧版官方应用来源的 localStorage，从 LevelDB 副本读取，用户确认后导入。现有新壳数据不覆盖；失败时停留在迁移提示页，避免默认自动保存掩盖旧数据。
- 安装器对已登记的旧 Electron 程序调用其卸载器，不自行递归删除推测出来的安装目录。旧版须先退出。卸载新壳时不要勾选删除数据，除非明确希望清空存档。
- 当前实现只迁移旧官方桌面来源 `http://127.0.0.1:37421` 下的 `deltaforce-` 存储键；其他浏览器、开发服务及衍生版的数据不自动导入。

## 建议手动检查

1. 启动、关闭、重启：欢迎弹窗每次启动出现，战术部署与配置继续保留。
2. 各地图的底图、图标、PC/手游数据切换、阶段切换及兵棋操作。
3. 测距和模型表面选择，以及地图旋转、全屏和 Esc 退出全屏。
4. 模式配置器打开/关闭、同步到正式版、导入与导出 JSON。
5. PNG、HTML 战术板、原生战术包及推演备注的导出；原生保存框取消应正常返回。
6. 富文本复制、快捷键、中文输入、多显示器与高 DPI。
7. 独立新机安装、缺少 WebView2 时的安装、旧版覆盖升级、卸载保留数据。尚未完成这些环境的完整验收。

## 开发

需要 Node.js、Rust MSVC stable、Visual Studio C++ Build Tools 及 Windows SDK。常用命令：

```text
npm install
npm run desktop:dev
npm run test:desktop
npm run build:win
cargo test --release --manifest-path src-tauri/Cargo.toml
```

`scripts/desktop.cjs` 支持优先使用被忽略的 `.tools/cargo` 和 `.tools/rustup` 项目本地工具链；正常安装到 PATH 的 Rust 也可使用。

打包前仅清理生成的 `dist` 内历史资源，不删除 `public` / `source` 原件。`.tools`、Rust `target`、生成的 schema 和安装包都已加入忽略规则。Windows 安装包暂未代码签名，勿将本测试包视为完成全环境验证的正式版。

### 动态地图标记的 CSP

Leaflet divIcon 的动态颜色、图标遮罩、读条和几何样式通过 `markerDom.ts` 中的 CSSOM 属性逐项设置，不再将 CSS 拼接进 HTML。兵棋按钮通过 `addEventListener` 绑定，回调保存在模块内部，不再公开到 `window`。独立导出的战术板复用相同的样式工厂。

桌面 CSP 明确使用 `script-src-attr 'none'` 和 `style-src-attr 'none'`，未使用 `unsafe-inline` / `unsafe-eval`，同时保留 Tauri 的 nonce/hash 保护及原有本地窗口权限限制。React 的 `style` 对象和 Leaflet 的合法 DOM 样式更新由已授权脚本通过 CSSOM 设置，不属于 HTML 属性解析放行。

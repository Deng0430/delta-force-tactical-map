# 新入口重建与旧入口退役

日期：2026-11-16。

后续已创建并切换到专用 [Conda map-tool 环境](conda-map-tool.md)，项目内旧 venv 也已按用户要求清理。本文的 venv 重建描述保留为迁移过程记录，当前工具解释器以本机 runtime 配置为准。

## 已完成

- 直接在 `apps/3d/.venv` 创建 CPython 3.13 隔离环境，不再依赖原环境的系统/用户 site-packages。
- 固定并安装 19 个分发包，保留数值、图像、反汇编与原有模型重建依赖；pip check 通过，pip.exe/激活脚本记录的是新路径。
- 44 个 Python 脚本中的 45 个旧绝对路径字面量改为共享路径定位，另修复 3 个 CJS 工具入口。历史报告文件与原资源内容不改写。
- 旧的一次性 organize-workspace.ps1 已停用，原实现以文本留档，防止在新结构上重复执行旧搬迁。
- 提供 root `tools:python`、`tools:check`、`test:paths` 与带备份的环境重建脚本。
- 通过读取时转换历史报告标签，读取旧证据不再要求旧项目目录存在。

## 旧目录的当前状态

`D:/Programming/map-tools` 和 `D:/Programming/map-tool-3D` 原有的 59 个目录联接/文件硬链接已移入回滚记录，真实目标没有删除或搬回旧位置。

两个旧根目录现在各只有：

- README.md：迁移提示。
- .git：37 字节普通文本指针，仅让仍打开旧目录的当前 Codex/Git 会话识别新仓库，不是 Git 元数据目录。

应用开发与工具不再靠这些旧入口工作。关闭仍占用旧目录的 Codex/终端后，可以移除这两个说明外壳；不要误删新工作区 `D:/Programming/map-tool/.git` 实体目录。

## 验证结果（旧入口已停用的状态下）

- 148 项路径、隔离环境、依赖导入、基础解析器和模型路径健康检查通过。
- 路径单元测试 4 项、共享基础与布局测试 8 项通过。
- 2D 回归 364 项：363 通过、1 跳过、0 失败。
- 3D 既有 48 项检查通过。
- 两端独立开发入口、配置器页面、入口模块、本地地图/场景资源 HTTP 检查通过。
- 两端 TypeScript 与生产构建通过；9 个模型入口路径检查通过。
- 不启动游戏、ADB 或原始资源提取，不修改浏览器战术存档，不重新生成/发布安装包。

## 没有掩盖的历史缺口

以下模块与对应旧 tmp 源目录在本轮重建前就不存在：recover_common_tables、analyze_pc_commander、adapt_lua_bytecode、read_lua_constants。

它们影响部分旧 PC 表/Lua 解析流程。保留旧项目入口也无法找回这些文件；新环境不伪造它们的实现或解析结果。`tools:check` 会返回 `ready-with-historical-parser-gaps` 并明确列出缺失项，使用 `--require-historical-parsers` 时会非零退出。

普通前端开发、已有地图/模型、资源文件读取与以上回归不依赖这四个模块。若需要恢复这些特定的历史解析功能，应另找原脚本备份或做单独验证过的重建。

## 本地回滚材料

位于 `D:/Programming/delta-force-resources/manifests/new-entry-rebuild-2026-11-16`：

- `venv-before-new-entry`：旧环境只读回滚副本，不能直接当作新位置的有效虚拟环境。
- `scripts-before`、`other-scripts-before`、`path-rewrite.json`：修改前脚本与改写清单。
- `retired-compatibility-links`、`retired-entries.json`：被退役的链接及原路径映射；这些是联接本身，不是源码/资源的第二份实体副本。不要进入它们后清空内容。
- `new-entry-before-retirement.json`、`new-entry-after-retirement.json`：前后健康检查结果。

资源库中的 wheel 缓存用于离线重建，不进入 Git 或安装包。整个重建没有提交、推送或改动 Release。

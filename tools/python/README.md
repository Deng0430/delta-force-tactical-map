# Python 工具环境：专用 Conda map-tool

当前环境名 `map-tool`，本机位置 `D:/condadata/envs/map-tool`，Python 3.13。2D/3D 提取工具共用这一个专用环境，不继承 base/用户 site-packages，也不需要旧项目目录。

`tools/python/runtime.local.json` 记录本机解释器选择，已加入 Git 忽略。npm 入口自动使用 `conda run --prefix` 激活所需 DLL 路径，无需每次手动激活终端；直接使用 Python 时可先 `conda activate map-tool`。

```powershell
conda activate map-tool
npm run tools:check
npm run test:paths
npm run test:python-runtime
npm run test:numeric
npm run tools:python -- 2d some-script.py [参数]
npm run tools:python -- 3d some-script.py [参数]
```

## 定义与重建

- `conda-environment.yml`：可移植依赖定义，固定核心版本，采用 conda-forge、OpenBLAS 和无 GUI 的 matplotlib-base。
- `conda-win-64.explicit.txt`：本次 68 个 Conda 包的 Windows 精确构建/MD5 锁，不含 pip 补充包。
- `requirements-conda-pip.txt`：4 个补充包；不能用旧 venv 的完整 pip 锁覆盖 Conda 核心包。

以下仅用于环境尚不存在的新安装场景，不要对正在使用的同名环境重复执行 create：

```powershell
conda create -n map-tool --file tools/python/conda-win-64.explicit.txt
conda env config vars set -n map-tool PYTHONNOUSERSITE=1
conda run -n map-tool python -m pip install --no-deps -r tools/python/requirements-conda-pip.txt
./scripts/select-conda.ps1 -CondaExe 'D:/conda/Scripts/conda.exe' -Name map-tool
```

也可使用 `conda env create -f tools/python/conda-environment.yml` 重新求解创建。需要离线安装 pip 补充包时，给 pip 加 `--no-index --find-links D:/Programming/delta-force-resources/tools/python-wheels/cp313-workspace`。

选择脚本先做隔离与数值/图像测试，通过后才写本机 runtime 配置；拒绝选择 base 或覆盖另一个已经选择的环境。全局 Conda 通道、base 与其他既有环境没有修改。

## 缓存与回退

本次 Conda 包下载约 111 MiB，pip 补充包均复用本地 wheel。Conda 核心包使用同盘缓存，已对 NumPy、SciPy、Numba、Pillow、Matplotlib 和 Shapely 的文件核对共享硬链接；pip 补充包仍是环境内的独立安装。

项目内原 `apps/3d/.venv` 已按用户要求移入 Windows 回收站（约 573 MiB），不再是当前工具依赖。2026-11-16 后续清理也已将资源库中的 `manifests/new-entry-rebuild-2026-11-16/venv-before-new-entry` 旧环境备份移入回收站。确认不需要恢复后可清空回收站释放相应空间。不能直接拖动虚拟环境当作迁移。

`requirements-extraction.txt`、`requirements-extraction.lock.txt` 和 `scripts/rebuild-python.ps1` 仅供 venv 重建。若需要回退，须先恢复或重建 venv 并验证，再备份 runtime.local.json、修改 kind/prefix；重建 venv 不会自动改变当前 Conda 选择。

根目录启动2D.cmd、启动3D.cmd 使用 Node.js/Vite；模型 CMD 使用 Blender，均不依赖 `.venv`，不需要添加 conda activate。Python 加工工具由 npm 的工具入口自动选择 Conda。

所有 Python 加工工具依赖均安装在同一个 `map-tool` Conda 环境中：数值库由 Conda 安装，4 个补充包由该环境的 `python -m pip` 安装，并非装在项目或 wheel 缓存目录中。使用 pip 作为安装器不改变包属于这个环境的事实；不要再用 pip 覆盖 Conda 管理的核心数值库。

资源库 `tools/python-wheels/cp313-workspace` 中的 `.whl` 只是离线安装程序，不是运行时依赖。2026-11-16 已清理旧全量 venv 所用的 15 个 wheel，仅保留上述 4 个 pip 补充包（约 61 MiB）供离线重装；不进入应用安装包或 Git。删除 wheel 不会卸载环境中的已安装包。Blender 的 bpy/mathutils 是例外，仍使用 Blender 自带 Python，不能搬进普通 Conda 环境代替 Blender 执行场景脚本。

新路径由 `scripts/python/deltaforce_paths.py` 提供，应用脚本通过本地 workspace_paths shim 导入；历史报告标签只在读取时映射，不改写原始证据。`DELTAFORCE_RESOURCES_DIR` 可指定资源根，但移动资源库本身仍需重建项目内相应联接。

## 历史缺失项

以下辅助模块在新入口重建前就已不在项目或资源库中，对应旧 tmp 目录也不存在：

- recover_common_tables
- analyze_pc_commander
- adapt_lua_bytecode
- read_lua_constants

它们影响部分 PC 表解析、指挥官和 Lua 历史分析脚本。需要找回原脚本或另做有验证的实现，不能以空函数或推测结果替代。普通前端开发、现有模型查看、已有数据文件不会因此消失。

`tools:check` 对这些明确告警；加 `--require-historical-parsers` 会以非零状态退出。该命令只读取、检查，不启动游戏、ADB 或重新执行资源提取。

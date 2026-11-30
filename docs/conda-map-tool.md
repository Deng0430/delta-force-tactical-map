# 专用 Conda map-tool 环境

建立日期：2026-11-16。

- 名称：map-tool。
- 本机位置：D:/condadata/envs/map-tool。
- Python：3.13.18；NumPy 2.2.6、SciPy 1.16.3、Numba 0.62.1、Pillow 12.0.0、Matplotlib 3.10.6、Shapely 2.1.2 保留项目已验证版本。
- 68 个 Conda 包使用本次显式指定的 conda-forge 镜像，BLAS 选择 OpenBLAS，不安装 Matplotlib GUI/Qt 套件。
- 4 个 pip 补充包从已保留的本地 wheel 安装，没有重复下载；未用 pip 重装 Conda 拥有的核心库。
- 本机选择配置被 Git 忽略，不改变终端或其他工程的默认环境；npm 工具入口自动使用 Conda 激活路径。

## 验证

- pip check 无损坏依赖。
- 149 项路径/环境/导入健康检查通过，所有目标库均从专用环境加载，不混入 base 或用户包。
- 10 项合成数据数值、JIT、图像、绘图、几何、反汇编、纹理解码与模型库检查通过，不读取或修改游戏资源和用户存档。
- 4 项 Python 路径测试、8 项共享/布局测试、2 项运行时选择与拒绝 base 测试通过。
- 2D/3D Python 入口 --help 检查通过；未运行实际资源提取、游戏或 ADB。
- 实际核对 NumPy、SciPy、Numba、Pillow、Matplotlib、Shapely 的代表文件与缓存为相同文件标识，确认存在硬链接复用，不只是理论支持。

## 保留与边界

- base、其他 Conda 环境、全局通道配置不修改。
- 原 apps/3d/.venv 后续已按用户要求移入回收站（601143681 字节），当前项目不再保留该实体；Conda 与资源库里的更早备份未删除。清空回收站后才会真正释放被回收的磁盘空间。
- 既有四个历史辅助解析模块缺失仍明确告警，与 Conda 安装是否成功无关，不能因此声称所有旧提取流程已恢复。
- 未修改地图数据、前端视图、安装身份、签名或 Release，未提交/推送。

重建与使用见 [Python 工具环境说明](../tools/python/README.md)。完整健康记录保存在共享资源库 manifests/conda-map-tool-2026-11-16/health.json。

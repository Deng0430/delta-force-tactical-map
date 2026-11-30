# 已发布模型与候选缓存

攀升、临界点、风暴眼的正式交付均保存在共享资源库 `pc/1.101.37119.18/maps/<地图>/exports`。模型启动菜单继续直接读取正式文件。

2026-11-16 已确认三个 `candidate-blueprint-20261112/exports` 目录共 27 个文件与正式交付的 SHA-256 相同，因此按用户要求移入回收站，同时保留候选源数据、材质清单及校验凭据 `published-exports-cache.json`。旧 `previous-valid-delivery` 回滚文件也按用户要求清理，未来再次发布时仍可生成新回滚版本。

候选导出不是指向正式目录的联接或硬链接。运行 `pc_blueprint_model_candidate.py` 的 build、export、validate 或 publish 阶段时，如果候选导出已清理，工具会先核对候选源清单及正式文件，再按需恢复独立副本。查看模型和普通前端开发不会恢复副本；重新加工候选时，缓存占用会相应增加。

源清单或正式文件发生变化时，不会静默复用旧候选。必须显式运行 `--stage build --rebuild`，之后按原流程重新导出和校验。已经存在的候选加工结果不被恢复流程覆盖。

恢复先写新建的临时目录，校验完整后才显露为候选 `exports`；失败时不会留下半份可用候选，也不会修改正式模型。

回归测试：

```powershell
node scripts/run-workspace-python.cjs tests/published-export-cache.test.py
```

# 原始资源去重策略

共享资源库中的同名路径可能被脚本、模型清单或历史证据直接引用，不能仅凭内容相同就删除这些路径。

2026-11-16 的去重仅针对重新逐项 SHA-256 验证相同的不可变提取原件：`.uasset`、`.uexp`、`.umap`、`.ubulk`、`.uptnl`，以及 raw、plain-main、plain-optional、plain-chunk 和 commander-discovery/matches 中的原始 `.bin`。它们保留全部路径，通过 NTFS 硬链接共享同一份内容；共享原件设为只读，防止从任一路径原地改写全部副本。

这不是将 PC/手游配置或不同模式的数据混用。应用的可写数据、JSON 清单、纹理加工结果、NPZ 几何和模型输出均不在本次合并范围内，继续独立存储。之前已存在的硬链接和只读文件也不强行重组。

读取、核查和查看原件不受影响。需要实验修改时，应复制到新的版本或实验目录，确认是独立文件后，仅取消该实验副本的只读属性；不要在共享原件上直接取消只读并覆盖。重新提取相同源数据应核验后复用原件，新版本数据应进入新的版本目录。

脚本在替换前再次核验原文件身份、修改时间、大小和 SHA-256；先建立同内容的新硬链接，再原子替换额外副本。失败时不会留下缺失的引用路径，不删除目录，也不使用回收站保留另一份大文件。所有内容仍可从保留的路径读取和另行复制。

文件数量和资源管理器“大小”合计可能不下降：路径保留，但实际存储已共享。应按文件身份统计唯一数据，或查看磁盘实际可用空间。

入口与回归测试：

```powershell
node scripts/run-workspace-python.cjs scripts/python/deduplicate_immutable_resources.py --help
node scripts/run-workspace-python.cjs tests/immutable-resource-dedup.test.py
```

具体路径、内容哈希、原时间戳及逐项操作记录保存在本机被 Git 忽略的 `apps/2d/tmp/immutable-resource-dedup-2026-11-16.*`。默认只生成校验方案，显式 `--apply` 才执行，不覆盖已有操作日志。

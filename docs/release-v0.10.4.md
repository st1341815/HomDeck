自 **v0.9.0** 起累计 6 个版本，主线是「把备份送出去」——新增对象存储（S3 兼容）备份与定时自动备份，外加几处体验修复。

## 新增：对象存储（S3 兼容）备份 · v0.10.0

- 支持 MinIO / 阿里云 OSS / 腾讯云 COS / Cloudflare R2 / AWS S3 / 七牛等**任何 S3 协议服务**
- 配置项：Endpoint、Region、Bucket、AccessKey、SecretKey、对象前缀、路径风格寻址、TLS 证书校验
- **Secret 永不回显**：接口只返回 `has_secret: true`，页面留空即保持原值
- 五个动作：测试连接 / 立即备份 / 列出远端备份 / 从远端恢复 / 删除远端备份
- **只认自己生成的包**：恢复与删除都校验文件名匹配 `homedeck-*.zip`
- 恢复先 `app.db.bak.时间戳` 另存，再原子替换，失败不动旧数据

## 新增：定时自动备份 · v0.10.0

- 开关 + 频率（6/12/24 小时、3 天、每周）+ 保留份数（默认 7，自动轮转）
- 60 行 asyncio 后台任务，**没有引入 APScheduler**（不需要多 3 个依赖 + jobstore）
- 判定「距上次成功备份 ≥ 间隔」，**重启不会漏跑也不会重复跑**；失败 30 分钟后再试
- 新增 `backup_log` 表：下载/上传/恢复/轮转全程留痕

## 工程取舍：手写 SigV4，不引 boto3

boto3 会拖进 botocore + urllib3 + s3transfer 一整套，而本项目硬约束是 **7 个依赖、零 CDN、零构建**。S3 只用 PUT/GET/DELETE/LIST 四个动词，SigV4 用标准库 `hmac`/`hashlib`/`urllib` 写 200 行足够，且每步可审计。**依赖数量没有增加。**

验证方式：`curl --aws-sigv4` 交叉验证签名逐字节一致 + `scripts/test_s3_e2e.py` 进程内 mock S3 跑全链路 + 真机定时验证 60 秒内捕获到自动备份。

## 修复与改进

| 版本 | 内容 |
| --- | --- |
| v0.10.4 | 备份页卡片统一满宽（「导出备份」「从备份恢复」改用 `wide`，与下方 S3 卡片对齐） |
| v0.10.3 | 界面上显示版本号：面板页脚小胶囊 + 管理台顶栏徽标 + 备份卡内注明当前版本 |
| v0.10.2 | 关掉「路径风格寻址」时自动降级，并把真实请求主机名说出来（原来只报 IP 解析失败，误导排查方向） |
| v0.10.1 | 对象存储连不上时把 socket/ssl 错误翻成人话 |
| v0.9.1 | 修复图标库「未使用」格子被撑高（`.empty` 类名撞车全局空状态样式，改名 `unused`） |

## 升级方式

```bash
cd /opt/homedeck
rsync -a --delete --no-owner --no-group \
  --exclude=.git --exclude=data --exclude=.env --exclude=__pycache__ \
  ./ root@<目标机>:/opt/homedeck/
ssh root@<目标机> 'cd /opt/homedeck && docker compose build && docker compose up -d'
```

数据目录 `./data` 是 bind mount，重建容器不丢数据；升级前建议 `docker tag homedeck:local homedeck:pre-0.10.4` 留回滚点。

## 已知限制

- 恢复后需重启容器（SQLite 连接池持有旧句柄）
- S3 恢复只接受本程序生成的 `homedeck-*.zip`，外部备份包会被拒绝
- 依赖仍为 7 个，无前端构建步骤，镜像 152 MB

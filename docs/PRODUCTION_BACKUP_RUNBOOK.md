# HomeFlow 正式环境数据库与相册灾难恢复手册（2026-12-02）

> 重要：这是**操作说明与本地核验**，不是自动备份，不能把 ZIP 应用内导出当作完整的生产数据库备份。本仓库不上传真实数据、不创建 Preview/D1/R2、不会在部署时自动对正式数据库执行写入。

## 当前加密留存与实际恢复证据

2026-12-02 14:02:40 JST 已对现有生产 `homeflow` D1 和私有 `homeflow-family-media` 做一次完整只读捕获，并保存加密备份及单独的恢复密钥。捕获不创建 Cloudflare 资源、不修改业务记录，不把真实数据放进 Git 或 Actions artifacts。

实际离线解密、SQLite 恢复和照片校验结果：70 条迁移记录完整，74 张实际数据库表，`integrity_check=ok`，外键异常 0；3 个 R2 对象、772,872 字节全部通过 SHA-256 校验，数据库中的 3 条有效媒体引用均有对应对象。实际数据库表数包含迁移跟踪及内部表，与迁移测试创建的 72 张业务表不是同一计数口径。核验后临时 SQL、SQLite 和照片副本已删除，只保留密文和独立密钥。

- 备份文件：`homeflow-20261202.hfbak`，2,304,880 字节。
- 备份 SHA-256：`39981a7774ad4021bf4dfdcba29efb8f77a67d6d4bad4d5218db0b7fca739a81`。
- 恢复公钥指纹：`26eded2cbfde548b49a2ddae7734c474f65059955ee2983207a1d75dbba5e268`。
- 捕获时生产源码：`006d05bae81df919410383675a99e1c851a0701d`。

这是已留存的一次快照，**不是定期自动备份承诺**。后续快照应使用新文件名；工具不会覆盖或自动删除旧版本。恢复密钥丢失无法解密备份，请将密钥另存到密码管理器或离线介质，与备份文件分开保管。不要把恢复密钥、明文 SQL 或照片提交到仓库。

## 可重复的加密备份与离线验证

仓库自带工具只依赖 Node.js 22+、Python 3 和 curl。所有输出放在仓库之外的受保护目录。下列 `/secure-backups` 是你自己管理的现有加密磁盘/受保护目录，执行前替换成实际路径。

```bash
# 只在初次设置恢复密钥时执行；目录必须不存在。
node scripts/homeflow-backup-recovery.mjs keygen /secure-backups/homeflow-keys

# 仅需公钥。Cloudflare 凭据通过已有安全环境配置提供，勿放进命令或聊天。
# 需要 CLOUDFLARE_ACCOUNT_ID 与 CLOUDFLARE_API_TOKEN 对现有 D1/R2 的读取权限。
node scripts/create-homeflow-backup.mjs /secure-backups/homeflow-keys/homeflow-recipient.pub /secure-backups/homeflow-NEW-DATE.hfbak

# 每次保存后执行：真实恢复到新建的临时本地目录，检查后自动删除明文。
node scripts/homeflow-backup-recovery.mjs verify /secure-backups/homeflow-NEW-DATE.hfbak /secure-backups/homeflow-keys/homeflow-recovery.key
```

本次交付的密钥文件名为 `homeflow-recovery-20261202.key`。验证本次文件时将上例密钥路径替换成这个文件的实际路径。

加密格式使用 RSA-OAEP-SHA256 包装每次新生成的 AES-256 密钥；SQL、每个照片和完整对象清单分别使用 AES-GCM。每帧的 nonce 唯一，AAD 绑定备份 ID、接收公钥与帧序号，清单记录每项大小和 SHA-256。对象键、数据库书签、照片元数据也在加密清单内部。错误密钥、篡改、重复 nonce、缺项和哈希不符均拒绝恢复。

捕获前后核对完整 R2 清单，变化时整次失败；离线核验进一步要求 SQL 内每条有效媒体引用都有对应对象。工具有明确资源上限：SQL 8 MiB、单个媒体 1 MiB、总原始数据 24 MiB、对象 4,096 个、清单 2 MiB；超限会报错，不会产生看似成功的截断备份。现有生产数据已通过这些边界。

Cloudflare 连接器仅允许 Cloudflare API 基础地址；D1 导出文件实际位于 R2 数据域名。这种环境使用加密的中转文件：导出下载票据与 R2 内容先用恢复公钥加密，签名地址不进入日志；本地工具将地址只传入 curl 的 stdin，完成下载后用全新 AES 密钥重新加密并执行离线验证。`awaiting-sql-download` 中转文件不能被当成已完成备份，只有 `complete-transfer` 成功验证后才写最终 `.hfbak`。

```bash
node scripts/homeflow-backup-recovery.mjs complete-transfer /secure-backups/capture.hftransfer /secure-backups/homeflow-recovery.key /secure-backups/homeflow-NEW-DATE.hfbak
```

如需检查恢复后的本地文件，可明确选择以下命令。目标必须是不存在的新目录，并且不在 Git 工作树内；此命令仍无任何生产连接或上传能力。

```bash
node scripts/homeflow-backup-recovery.mjs restore-local /secure-backups/homeflow-NEW-DATE.hfbak /secure-backups/homeflow-recovery.key /secure-backups/new-isolated-restore
```

## 需要分开保存的备份

1. **完整 D1（必需）**：包含家庭账号关系、任务、积分、抽奖、优惠券、通知记录、照片元数据等。普通 ZIP 的积分档案只读，恢复不会重新铸造积分或券。
2. **私有 R2 照片对象（必需）**：D1 SQL 导出只包含 `media_assets` 元数据，不包含照片实际字节。各账号的 HomeFlow ZIP 可以保存有权读取的照片，但共享照片的恢复仍由原创建者执行。若计划灾难恢复，另将已授权 R2 对象备份到受保护的位置并维护对象键清单。
3. **两位成员各自的 HomeFlow ZIP（辅助）**：每人单独导出并安全保存，验证完整性，但不替代完整 D1 + R2 快照。

## 只读导出正式 D1

先在**自己的可信计算机**上安装依赖、登录 Cloudflare。确认 `wrangler.toml` 仅指向生产 `homeflow`。

```bash
npm ci
umask 077
mkdir -p private-backups
npx wrangler d1 export homeflow --remote --output=./private-backups/homeflow-$(date +%Y%m%d).sql
```

Cloudflare 官方命令说明：
https://developers.cloudflare.com/d1/best-practices/import-export-data/

**不要**把 SQL、R2 对象、ZIP 上传到公开 GitHub、PR、Actions artifacts、聊天或无加密云盘。建议将备份放到已加密的本地磁盘；离线复制一份。备份结束后清理非加密临时文件。不要把它放进 Git 工作树；`private-backups/` 已在 `.gitignore`。

## 安全恢复演练（不得操作生产）

- 在离线本地临时 SQLite 数据库导入导出的 SQL，执行 `PRAGMA integrity_check;` 和 `PRAGMA foreign_key_check;`。
- 检查 `d1_migrations`、`household_members`、`completion_points`、`household_lottery_draws`、`lottery_coupons`、`media_assets` 的计数和引用一致性。
- 验证两位成员私人资料不互通，照片对象存在且可由授权账号读取。
- 演练数据使用本地隔离环境；**禁止**创建已弃用的 Preview，也禁止 `wrangler d1 execute --remote` 重放历史迁移。
- 如需要正式恢复，先由负责人审核恢复范围与时点、确认最新备份、计划停写与回滚，并单独授权。当前自动部署只进行检查，不自动恢复生产记录或积分。

## 验收

真实 iPhone/iPad 的两账号登录、推送到达、点击跳转、离线同步、图片编辑，以及双方 ZIP 导出/恢复，继续记录在 Issue #4。代码 CI 通过不能代替真机签收。

## 2026-11-20 发布前只读恢复演练

生产发布使用 GitHub Actions 单次运行 `scripts/release-current-production-rehearsal.mjs`，只对当前四个正式 D1 执行只读快照导出，在隔离临时 SQLite 文件中执行完整性和回滚演练，运行结束删除临时副本。**这不是留存备份**，也不会读取、下载或恢复私有 R2 对象，绝不能代替可用的加密 D1 + R2 长期备份。

低成本生产健康检查使用 GitHub Actions 定时访问公开 `/api/health`，不读取账号、照片、交易或 OAuth 内容。失败由 GitHub Actions 作业显示，通知取决于仓库订阅设置。Cloudflare Observability 明确保持禁用，不启用收费日志采集、Logpush、Preview 或新的 D1/R2。

### 当前生产版快照核验（补充说明）

四库当前均已迁移，不能把旧 Stage F SQL **再次应用** 到当前正式库的副本来判定数据库是否安全。`node scripts/release-current-production-rehearsal.mjs --verify-current` 受控导出四库，逐一恢复到临时 SQLite，检查 `PRAGMA integrity_check`、`PRAGMA foreign_key_check`、必要的身份表和迁移追踪；HomeFlow 要逐项匹配当前 70 项源码迁移清单，完成后销毁临时文件。历史新增迁移/回滚模拟仅保留给特定迁移发布场景，不应用于已升级完成的生产库。该旧演练不创建长期备份，不能替代本页上方明确记录的完整加密 D1 + R2 快照。

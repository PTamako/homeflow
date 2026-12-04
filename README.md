# HomeFlow — 家庭生活管理 PWA

<p align="center">
  <strong>家族の予定・タスク・思い出を、ひとつの場所に。</strong><br>
  <em>Personal and family life management, designed for everyday use.</em>
</p>

<p align="center">
  <a href="#日本語">日本語</a> · <a href="#english">English</a> · <a href="#简体中文">简体中文</a>
</p>

---

## 日本語

HomeFlow は、個人と家族の日常をまとめて管理するモバイルファーストの PWA です。タスク、家族情報、記念日、ペット、旅行、願いごと、貯蓄目標などを一か所で扱えます。

### 主な機能
- 個人用・家族共有タスクとオフライン時の変更キュー
- 家族メンバー、ペット、誕生日・記念日、ケア記録
- 願いごとから旅行計画への整理、旅行 JSON のインポート、荷物リスト
- 写真タイムラインとローカル ZIP バックアップ
- 貯蓄目標と家計簿の読み取り専用連携（連携設定時）
- アカウント単位のプライバシー、共有範囲の制御、確認フロー

### 技術スタック
Vue 3 / TypeScript / Vite PWA / Cloudflare Workers / D1 / R2（任意・プライベートバケット）

### ローカル開発
必要環境: Node.js 22

```bash
npm install
npm run check
npm run dev
```

### セルフホストについて
このリポジトリの設定ファイルには、作者の既存環境向けのリソース名・ID・Service Binding が含まれる場合があります。**そのままデプロイしないでください。** 自分の Cloudflare アカウントに新しい D1 / R2 / Worker を作成し、設定を自分のリソースに置き換えてください。家計簿・文書助手・知学との内部連携は作者環境専用です。独立運用する場合は該当 Service Binding と連携機能を無効化・分離してからデプロイしてください。既存の本番データベースに初期化 SQL や過去の migration を再実行しないでください。

### セキュリティとプライバシー
- API トークン、OAuth Secret、パスワード、実データを Git にコミットしないでください。
- R2 はプライベート設定にし、公開バケットや公開オブジェクト URL を使わないでください。
- 本番データと開発・テストデータを必ず分離してください。
- デプロイ前に認証、アクセス制御、バックアップ、復元手順を確認してください。
- 脆弱性を発見した場合は公開 Issue に秘密情報や個人データを投稿しないでください。

### ライセンス
現時点で再利用条件は確定していません。明示的な LICENSE ファイルが追加されるまでは、MIT などのオープンソースライセンスが付与されたものと解釈しないでください。

---

## English

HomeFlow is a mobile-first PWA for organizing personal and family life. It brings tasks, family profiles, anniversaries, pet care, travel plans, wishes, and savings goals together.

### Features
- Personal and shared household tasks, including an offline change queue
- Family and pet profiles, birthdays, anniversaries, and care notes
- Travel planning, JSON import, and packing lists
- Photo timeline and local ZIP backups
- Savings goals and optional read-only bookkeeping integration
- Account-level privacy, sharing controls, and confirmation workflows

### Tech stack
Vue 3, TypeScript, Vite PWA, Cloudflare Workers, D1, and optional private R2 storage.

### Local development
Requirements: Node.js 22.

```bash
npm install
npm run check
npm run dev
```

### Self-hosting
The repository configuration may contain resource identifiers and service bindings for the author's existing environment. **Do not deploy it as-is.** Create your own Cloudflare Worker, D1 database, and private R2 bucket, then replace all resource references with your own. Integrations with the author's bookkeeping, document assistant, and study platform are environment-specific. Disable or independently reconfigure those bindings before standalone deployment. Never initialize an existing production database or replay historical migrations.

### Security and privacy
- Never commit API tokens, OAuth secrets, passwords, or real user data.
- Keep R2 buckets private.
- Separate production data from development and test data.
- Review authentication, authorization, backups, and restore procedures before deployment.
- Do not post credentials or personal data in public issues.

### License
Reuse terms have not yet been selected. Unless and until a LICENSE file is added, do not assume that an open-source license such as MIT applies.

---

## 简体中文

HomeFlow 是一个面向个人和家庭的移动优先 PWA，把日常任务、家庭成员、纪念日、宠物护理、旅行计划、心愿和储蓄目标集中管理。

### 主要功能
- 个人任务与家庭共享任务，支持离线变更队列
- 家庭成员、宠物档案、生日纪念日和护理记录
- 旅行计划、JSON 导入和行李清单
- 照片时间轴与本地 ZIP 备份
- 储蓄目标，以及可选的只读家计簿关联
- 账号级隐私、共享范围控制和确认流程

### 技术栈
Vue 3、TypeScript、Vite PWA、Cloudflare Workers、D1，以及可选的私有 R2 存储。

### 本地开发
需要 Node.js 22。

```bash
npm install
npm run check
npm run dev
```

### 独立部署
仓库配置中可能包含作者现有环境的资源标识和 Service Binding。**不要直接使用当前配置部署。** 请在自己的 Cloudflare 账号中创建 Worker、D1 和私有 R2，并将所有资源引用替换为自己的配置。与作者家计簿、文书助手、知学平台的内部联动仅适用于作者环境；独立部署前必须关闭或重新配置这些绑定。不要对现有生产数据库执行初始化 SQL，也不要重放历史迁移。

### 安全与隐私
- 不要将 API Token、OAuth Secret、密码或真实用户数据提交到 Git。
- R2 必须保持私有。
- 生产数据与开发、测试数据必须隔离。
- 部署前检查认证、权限、备份和恢复流程。
- 不要在公开 Issue 中发布凭证或个人数据。

### 许可证
本ソフトウェアは MIT License の下で公開されています。詳細はリポジトリの LICENSE を参照してください。第三者の素材・データには別途ライセンスが適用される場合があります。

This software is released under the MIT License. See LICENSE for details. Third-party assets and datasets may be subject to separate terms.

本项目采用 MIT License，详情请查看仓库中的 LICENSE 文件。第三方素材和数据可能适用独立的授权条件。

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
- **フロントエンド：** Vue 3、TypeScript、Vite。Vite が生成した `dist/` を配信します。
- **静的ファイル配信：Cloudflare Workers Static Assets。** HTML / CSS / JavaScript / 画像などのフロントエンド成果物を配信します。Static Assets 自体はバックエンド API を実行しません。
- **バックエンド：Cloudflare Workers。** `worker/index.js` が API とサーバー側の業務ロジックを実行し、必要な API リクエストを処理します。同じ Worker に Static Assets binding（`ASSETS`）を接続しています。
- **データ：** Cloudflare D1（アプリケーションデータ）とプライベート R2（家族メディア）。
- **アプリ間通信：** Cloudflare Service Bindings による既存 Worker へのサーバー間接続。定期処理には Workers Cron Triggers を使用します。
- **ビルド・運用：** Node.js、Vite、Wrangler。

### AI モデル・外部サービス
- 現在の HomeFlow 本体では、外部 LLM / 画像 AI モデルを直接呼び出していません。
- 主な外部連携は、家計簿への読み取り専用データ連携と、下記の HomeFlow OAuth 認証基盤です。
- Cloudflare D1 / R2 / Workers はデータ・実行基盤であり、AI モデルやプラグインではありません。

### 認証・シングルサインオン（SSO）
- HomeFlow は家族アプリ群の中央 ID プロバイダーとして動作し、家計簿・日本生活文書アシスタント・知学向けの認証連携を提供します。
- OAuth 2.0 Authorization Code + PKCE（S256）、登録済み client ID、完全一致の HTTPS callback を使用します。トークン交換とユーザー情報確認はサーバー側 Service Binding 経由です。
- 短命の access token と、元の HomeFlow セッションに結び付いたサーバー側 assertion を使用します。各アプリは user ID・household・role を検証し、自分のセッションとデータ権限を管理します。
- **汎用 OpenID Connect（OIDC）プロバイダーではありません**（ID Token / JWKS は提供しません）。Google ログインとも別の仕組みです。SSO で本人確認できても、各アプリのデータ権限が自動的に付与されるわけではありません。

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
本ソフトウェアは MIT License の下で公開されています。詳細はリポジトリの LICENSE を参照してください。第三者の素材・データには別途ライセンスが適用される場合があります。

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
- **Frontend:** Vue 3, TypeScript, and Vite. Vite builds the frontend into `dist/`.
- **Static file delivery — Cloudflare Workers Static Assets:** serves frontend output such as HTML, CSS, JavaScript, and images. Static Assets does **not** execute backend API logic.
- **Backend — Cloudflare Workers:** `worker/index.js` runs the API routes and server-side business logic. The same Worker is configured with the Static Assets binding (`ASSETS`).
- **Data:** Cloudflare D1 for application data and a private R2 bucket for family media.
- **App-to-app communication:** server-side connections to existing Workers through Cloudflare Service Bindings. Scheduled jobs use Workers Cron Triggers.
- **Build and operations:** Node.js, Vite, and Wrangler.

### AI models and external services
- The HomeFlow application does not currently call an external LLM or image-AI model directly.
- Its main integrations are read-only bookkeeping data access and the HomeFlow identity service described below.
- Cloudflare D1, R2, and Workers are infrastructure services, not AI models or plug-ins.

### Authentication and single sign-on (SSO)
- HomeFlow acts as the central identity provider for the companion Kakeibo, JP Document Assistant, and Zhixue applications.
- The integration uses OAuth 2.0 Authorization Code + PKCE (S256), registered client IDs, and exact HTTPS callback allowlists. Token exchange and user-info verification happen server-side through Cloudflare Service Bindings.
- Short-lived access tokens and server-side assertions tied to the original HomeFlow session are used. Each application verifies the user, household, and role, then manages its own session and data permissions.
- **This is not a general-purpose OpenID Connect (OIDC) provider**: it does not issue ID Tokens or publish JWKS. It is also separate from Google Sign-In. SSO identity does not automatically grant access to every application's data.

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
本ソフトウェアは MIT License の下で公開されています。詳細はリポジトリの LICENSE を参照してください。第三者の素材・データには別途ライセンスが適用される場合があります。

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
- **前端：** Vue 3、TypeScript、Vite，构建产物输出到 `dist/`。
- **静态文件托管：Cloudflare Workers Static Assets。** 负责提供 HTML、CSS、JavaScript、图片等前端文件；Static Assets 本身不执行后端 API 逻辑。
- **后端：Cloudflare Workers。** `worker/index.js` 运行 API 和服务端业务逻辑；同一个 Worker 通过 `ASSETS` binding 连接静态资源。
- **数据存储：** Cloudflare D1（应用数据）和私有 R2（家庭媒体文件）。
- **平台间通信：** 通过 Cloudflare Service Bindings 调用现有 Worker；定时任务使用 Workers Cron Triggers。
- **构建与部署工具：** Node.js、Vite、Wrangler。

### AI 模型与外部服务
- HomeFlow 本体目前不直接调用外部大语言模型或图像 AI 模型。
- 主要外部联动是家计簿只读数据接口，以及下方介绍的 HomeFlow 统一身份认证服务。
- Cloudflare D1、R2、Workers 属于基础设施服务，不是 AI 模型或插件。

### 身份认证与单点登录（SSO）
- HomeFlow 作为家庭应用组的中央身份提供方，为家计簿、日本生活文书助手和知学提供认证联动。
- 使用 OAuth 2.0 Authorization Code + PKCE（S256）、预先登记的 client ID 和严格匹配的 HTTPS 回调地址。授权码交换与用户信息验证在服务器端通过 Cloudflare Service Binding 完成。
- 使用短时 access token，以及绑定原始 HomeFlow 登录会话的服务端 assertion。各应用仍需自行验证用户 ID、家庭 ID 和角色，并管理自己的会话及数据权限。
- **这不是通用 OpenID Connect（OIDC）身份平台**，不签发 ID Token，也不提供 JWKS；它与 Google 登录也不是一回事。通过 SSO 验证身份，不代表自动获得其他应用的全部数据权限。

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
本项目采用 MIT License，详情请查看仓库中的 LICENSE 文件。第三方素材和数据可能适用独立的授权条件。


## 四つのアプリの構成と連携

HomeFlow は中央 ID・家庭情報・共有タスクのハブです。家計簿の許可された読み取り専用データを表示し、文書助手・知学には本人確認用 SSO を提供します。

```mermaid
flowchart TD
  HF["HomeFlow<br/>中央 ID・家庭・タスク"]
  KB["家計簿<br/>取引・カード・資産"]
  DA["日本生活文書アシスタント<br/>文書・OCR・翻訳・Google"]
  ZX["知学<br/>学習・問題集・語彙"]
  HF -->|OAuth 2.0 + PKCE / SSO| KB
  HF -->|OAuth 2.0 + PKCE / SSO| DA
  HF -->|OAuth 2.0 + PKCE / SSO| ZX
  KB -->|許可された読み取り専用データ| HF
  DA -->|署名付き API / 対応機能のみ| HF
  DA -->|単語・例文同期 / 対応機能のみ| ZX
```

### データとセキュリティの境界
- 各アプリは独立した Worker / D1 / R2 と業務データを持ち、データベースを直接共有しません。連携は認証済み API、Cloudflare Service Binding、署名付きリクエストなど、個別に設定された経路を使用します。
- SSO は OAuth 2.0 Authorization Code + PKCE（S256）による独自の本人確認連携です。汎用 OIDC（ID Token / JWKS）ではありません。Google OAuth は別の認可フローです。
- SSO でログインできても、帳簿・文書・学習データへのアクセス権が自動付与されるわけではありません。各アプリが自分のセッション、ロール、データ権限を検証します。
- 家計簿の SSO 応答は `ledger_access: false` を明示します。HomeFlow での表示連携は読み取り専用で、家計簿の書き込み権限とは別です。
- 連携機能には対応する Service Binding、client 登録、環境変数 / Secret、機能フラグが必要です。コードが存在するだけで、任意のセルフホスト環境ですぐに連携するわけではありません。
- 各アプリを単独でセルフホストする場合、不要な連携を無効化し、自分の Cloudflare リソースと Secret を設定してください。

## Architecture and integration across the four apps

HomeFlow is the central identity, household, and shared-task hub. It can display permitted read-only Kakeibo data and provides SSO identity verification to the document assistant and Zhixue.

```mermaid
flowchart TD
  HF["HomeFlow<br/>Identity / household / tasks"]
  KB["Kakeibo<br/>Transactions / cards / assets"]
  DA["JP Document Assistant<br/>Documents / OCR / translation / Google"]
  ZX["Zhixue<br/>Study / questions / vocabulary"]
  HF -->|OAuth 2.0 + PKCE / SSO| KB
  HF -->|OAuth 2.0 + PKCE / SSO| DA
  HF -->|OAuth 2.0 + PKCE / SSO| ZX
  KB -->|Permitted read-only data| HF
  DA -->|Signed API / when enabled| HF
  DA -->|Vocabulary and examples / when enabled| ZX
```

### Data and security boundaries
- Each app owns its Worker, D1/R2 storage, and business data. They do not share databases directly. Integrations use separately configured authenticated APIs, Cloudflare Service Bindings, or signed requests.
- SSO is a custom identity flow based on OAuth 2.0 Authorization Code + PKCE (S256), not a general-purpose OIDC provider (no ID Token or JWKS). Google OAuth is a separate authorization flow.
- Signing in does not automatically grant access to ledger, document, or study data. Each app validates its own session, role, and data permissions.
- Kakeibo's SSO response explicitly sets `ledger_access: false`. HomeFlow's bookkeeping view is read-only and does not grant write access to Kakeibo.
- Integrations require the relevant Service Bindings, registered clients, environment variables/secrets, and feature flags. The presence of code alone does not make integrations active in an arbitrary self-hosted deployment.
- Disable unused integrations and configure your own Cloudflare resources and secrets when self-hosting an app independently.

## 四个平台的架构与联动

HomeFlow 是中央身份、家庭信息和共享任务枢纽。它可读取家计簿获准开放的只读数据，并为文书助手和知学提供 SSO 身份验证。

```mermaid
flowchart TD
  HF["HomeFlow<br/>统一身份 / 家庭 / 任务"]
  KB["家计簿<br/>交易 / 卡片 / 资产"]
  DA["日本生活文书助手<br/>文书 / OCR / 翻译 / Google"]
  ZX["知学<br/>学习 / 题库 / 词汇"]
  HF -->|OAuth 2.0 + PKCE / SSO| KB
  HF -->|OAuth 2.0 + PKCE / SSO| DA
  HF -->|OAuth 2.0 + PKCE / SSO| ZX
  KB -->|获准的只读数据| HF
  DA -->|签名 API / 启用后| HF
  DA -->|单词和例句同步 / 启用后| ZX
```

### 数据与安全边界
- 每个平台拥有独立的 Worker、D1/R2 和业务数据，不直接共用数据库。平台间通过单独配置的认证 API、Cloudflare Service Binding 或签名请求通信。
- SSO 使用 OAuth 2.0 Authorization Code + PKCE（S256）实现定制身份验证，并非通用 OIDC（不提供 ID Token / JWKS）。Google OAuth 是另一套独立授权流程。
- SSO 登录成功不代表自动获得账本、文书或学习数据权限；每个平台仍需验证自己的会话、角色和数据访问权限。
- 家计簿的 SSO 响应明确返回 `ledger_access: false`。HomeFlow 中的家计簿数据联动是只读的，不会授予家计簿写入权限。
- 联动需要正确配置 Service Binding、客户端登记、环境变量 / Secret 和功能开关。代码中存在接口，不代表任意自部署环境已自动启用。
- 单独自部署某个平台时，应关闭不需要的联动，并替换为自己的 Cloudflare 资源和 Secret。

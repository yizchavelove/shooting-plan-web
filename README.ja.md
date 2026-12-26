<div align="center">

# 🎬 撮影プランライブラリ（Shooting Plan Web）

[简体中文](./README.md) | [English](./README.en.md) | **日本語**

コスプレ・ポートレートカメラマン向けの**軽量・マルチユーザー撮影企画・ライティング図・絵コンテ＆現地撮影ワークベンチ**。

</div>

**外部ライブラリ依存ゼロ**（Python 3 標準ライブラリ + SQLite + バニラ HTML/CSS/SVG/JS）。メモリ消費量は約 **20 MB** と非常に軽量で、個人 VPS、Docker、Raspberry Pi などでの常時稼働に最適です。

---

## ✨ 主な機能

- **🗺 インタラクティブ 2D セット配置図 & ライティング図エディタ**
  - プランに登録したキャラクター名と自動連動し、ソフトボックス・ストロボ・RGB チューブライト・レフ板・モデル・カメラ・小道具をマウスやタッチ操作でドラッグ＆ドロップ配置可能。
  - 光源の照射角度やカメラ画角の回転、カラーフィルター（色温度）変更、暗室/明室キャンバスの切替、SVG エクスポートに対応。
  - **6 種類の定番ライティングプリセット**を内蔵（3 点ソフト光、ハイキー透明感、サイバー/ナイト 2 色光、レンブラント陰影、バタフライライティング、屋外自然光＋レフ板）。
- **🎞 動的絵コンテ & リファレンス画像ボード**
  - ショットサイズ（全景〜クローズアップ）やアスペクト比（`3:4`、`4:3`、`16:9`、`9:16`、`1:1`）に応じたファインダー枠・三分割グリッド付き構図ガイドを自動描画。
  - 参考画像のアップロード（ブラウザ側 Canvas で自動圧縮）および画像 URL 指定に対応し、カード上で「参考画像 / 構図図」をワンクリック切替・ライトボックス拡大表示が可能。
  - セット・カットの並び替え、カット複製、プラン丸ごと複製に対応。
- **📱 現地撮影モード Pro（スマホ向けカンペ＆進捗管理）**
  - **1 カット集中カード表示**（スワイプおよび `←`/`→`/`Esc` キーで切替）と **一覧表示** を切替可能。
  - 暗いスタジオでも見やすい高コントラスト配色で、モデルへの**声かけ・演技ガイド**、焦点距離・露出目安を大きく表示。**画面スリープ防止（Wake Lock）**、経過タイマー、残り所要時間の自動集計、「未撮影のみ表示」、ライティング図・配置図・小道具チェックリストのクイックドロワーを搭載。
- **🔗 チーム向け閲覧専用シェア & A4 ベクター PDF 出力**
  - ログイン不要の閲覧専用共有リンク（`/share/<token>`）を発行し、レイヤー・メイク・アシスタントへ即座に共有可能（スマホ現地モード・PDF 出力も利用可、いつでも再発行・停止可能）。
  - きれいな **A4 ベクター PDF 撮影指示書（香盤表）** をワンクリック出力（単一プラン/複数プラン一括選択、項目ごとの表示切替、ダークモード中でも印刷時は白背景でくっきり出力）。
- **✨ BYOK AI 撮影プラン企画 & カット自動追加**
  - ユーザー自身の API キー（BYOK）を暗号化保存して利用可能。**DeepSeek、SiliconFlow、Alibaba DashScope (Qwen)、Moonshot Kimi、Zhipu GLM、Volcengine Ark (Doubao)、Google Gemini、OpenAI、Anthropic Claude（ネイティブ `/v1/messages`）、OpenRouter、カスタム OpenAI 互換 API** の最新エンドポイントと、ワンクリックの**利用可能モデル一覧リアルタイム取得**に対応。
  - 複数衣装・テイストの撮影プラン一括生成に加え、既存セット内で重複しないカットを追記する **「AI カット追加生成」** を搭載。
- **🌓 ダーク / ライトテーマ & アカウント完全分離**
  - 招待コード不要ですぐにアカウント登録可能（IP ごとの登録レート制限付き）。全プランはアカウント単位で完全に分離してクラウド（SQLite）に保存されます。

---

## 🚀 クイックスタート

### 方法 1：Docker Compose（推奨）

```bash
git clone https://github.com/yizchavelove/shooting-plan-web.git
cd shooting-plan-web
docker compose up -d --build
```

ブラウザで `http://localhost:8080` を開き、そのままアカウント登録して利用できます。

### 方法 2：Python 3 直接起動

Python 3.9 以上があれば `pip install` なしで即起動できます：

```bash
PORT=8080 DB_PATH=./data/app.db python3 server.py
```

---

## 🔒 HTTPS リバースプロキシとセキュリティ設計

本番運用では Nginx / Caddy で HTTPS 終端し、アプリを `HOST=127.0.0.1` で待受、環境変数 `COOKIE_SECURE=1` を有効にすることを推奨します（HTTPS 化によりブラウザの **Wake Lock（スリープ防止）** や **クリップボード API** も利用可能になります）：

```nginx
server {
    listen 443 ssl http2;
    server_name plan.example.com;

    client_max_body_size 10m;
    location / {
        proxy_pass http://127.0.0.1:8080;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto https;
        proxy_read_timeout 180s;
    }
}
```

標準搭載のセキュリティ対策：
- パスワードはソルト付き `scrypt` でハッシュ保存。セッションは SHA-256 ハッシュ管理、`HttpOnly` + `SameSite=Lax`（HTTPS 時は `Secure` 付与）。
- スレッドセーフなレート制限（ログイン失敗はユーザー名＋IP の 2 軸制限、新規登録は IP ごとの時間上限）。
- BYOK API キーはマスター鍵（`APP_SECRET` または自動生成の `data/.secret` `0600`）で **Encrypt-then-MAC** 暗号化保存。平文返却・ログ出力は一切行いません。
- カスタム AI Base URL は `https://` 必須・プライベート IP 遮断・HTTP リダイレクト禁止により SSRF を防止。
- 厳格な `Content-Security-Policy`（インラインイベント排除）、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`、API の `Cache-Control: no-store`、画像アップロードのマジックバイト検証（JPG/PNG/WebP ≤ 2.5 MB）。

---

## ⚙️ 環境変数

| 変数名 | デフォルト値 | 説明 |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | バインドアドレス（リバースプロキシ配下では `127.0.0.1` 推奨） |
| `PORT` | `8080` | 待受ポート |
| `DB_PATH` | `./data/app.db` | SQLite DB パス（参考画像は同階層 `uploads/` に保存） |
| `COOKIE_SECURE` | `0` | HTTPS 運用時は `1` に設定 |
| `SESSION_DAYS` | `30` | ログイン維持日数 |
| `REGISTER_HOURLY_LIMIT` | `10` | 同一 IP あたり 1 時間の新規登録上限（`0` で無制限） |
| `APP_SECRET` | 自動生成 | BYOK API キー暗号化用マスター鍵（未指定時は `data/.secret` に永続化） |
| `AI_DAILY_LIMIT` | `30` | 1 ユーザーあたり 1 日の AI 生成上限回数 |
| `ALLOW_PRIVATE_API` | `0` | ローカル LLM 検証時のみ `1`、公開運用時は `0` 厳守 |
| `HTTPS_PROXY` | （空） | 外部 LLM API 呼び出し用の任意プロキシ |

---

## 💾 バックアップ

稼働中の SQLite をオンラインホットバックアップできます（BYOK や参考画像を利用している場合は `data/.secret` と `data/uploads/` も併せて保管してください）：

```bash
sqlite3 data/app.db ".backup backup.db"
```

## 📄 ライセンス

[MIT](./LICENSE)

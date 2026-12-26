<div align="center">

# 🎬 拍摄方案库（Shooting Plan Web）

**简体中文** | [English](./README.en.md) | [日本語](./README.ja.md)

面向 Cosplay 与人像摄影师的**轻量级多用户拍摄方案策划与现场执行工作台**。

</div>

**零第三方依赖**（纯 Python 3 标准库 + SQLite + 原生 HTML/CSS/SVG/JS），单进程内存占用约 **20 MB**，适合个人云服务器、Docker 或树莓派长期部署。

---

## ✨ 核心特性

- **🗺 交互式 2D 布景俯视图 & 打光灯位图编辑器**
  - 动态读取当前方案角色名，支持鼠标/触屏直接拖拽柔光箱、闪光灯、RGB 管灯、反光板、人物、相机与家具道具。
  - 支持旋转照射角度、切换滤色片色温、暗棚/亮棚画布切换、导出 SVG；内置 **6 套人像布光预设**（经典三点柔光、日系高调通透、暗调彩光/赛博、伦勃朗戏剧暗调、蝴蝶光人像、外景自然光+反光板）。
- **🎞 动态分镜脚本与参考图情绪板**
  - 按景别（全景/全身/中景/半身/近景/特写）与画幅（`3:4`、`4:3`、`16:9`、`9:16`、`1:1`）渲染带取景框 HUD 的构图脚本图。
  - 支持上传本地参考图（前端 Canvas 自动压缩后存服务端）或外链，卡片一键切换「看参考图 / 看示意图」并支持灯箱放大。
  - 支持分镜/套系上下排序、一键复制分镜与复制方案。
- **📱 现场模式 Pro（手机端实拍提词）**
  - 支持「🎯 逐镜专注卡 / 📋 列表」切换、左右滑屏与键盘 `←`/`→`/`Esc` 切镜。
  - 高亮大字展示**现场引导词**、焦段、机位与曝光参数；支持 **Wake Lock 防熄屏常亮**、实时计时器、剩余预计耗时、只看未拍筛选，以及不退出即可展开的 `💡 灯位图 / 🗺 布景 / 🎒 道具` 快捷抽屉。
- **🔗 团队免登录只读分享 & A4 矢量 PDF 导出**
  - 一键生成只读分享链接（`/share/<token>`）发给 Coser、妆娘或摄助，免注册即可在手机端查看方案、使用现场模式或导出 PDF，随时可重置/关闭。
  - 一键导出 **A4 矢量 PDF 拍摄方案/通告单**（支持单方案或多方案合集、按板块自由勾选、深色模式下自动切换白底高清纸面排版，不导出配置文件）。
- **✨ BYOK AI 拍摄方案策划与单套续写**
  - 用户自带 API Key，内置 **11 家官方最新端点与推荐模型**：**DeepSeek、硅基流动 SiliconFlow、阿里云百炼 DashScope、Moonshot Kimi、智谱 BigModel GLM、火山引擎方舟 Ark / 豆包、Google Gemini、OpenAI、Anthropic Claude（原生 `/v1/messages`）、OpenRouter 与自定义 OpenAI 兼容中转**，并支持一键**实时拉取账号可用模型列表**。
  - 支持一键生成完整多套造型方案，以及在任意已有套系中 **「✨ AI 续写分镜」** 自动补充不重复的新创意镜头。
- **🌓 深色 / 浅色双主题 & 云端账户隔离**
  - 开箱即用直接注册（无需邀请码，内置 IP 注册频控防刷），所有方案与数据按账号完全隔离保存在云端 SQLite。

---

## 🚀 快速部署

### 方式一：Docker Compose（推荐）

```bash
git clone https://github.com/yizchavelove/shooting-plan-web.git
cd shooting-plan-web
docker compose up -d --build
```

浏览器访问 `http://localhost:8080` 即可直接注册账号并开始使用。

### 方式二：Python 3 + systemd 直接运行

要求 Python 3.9+（无需安装任何 pip 包）：

```bash
PORT=8080 DB_PATH=./data/app.db python3 server.py
```

---

## 🔒 HTTPS 反向代理与安全设计

生产环境建议通过 Nginx / Caddy 终止 TLS（HTTPS），后端仅监听 `HOST=127.0.0.1` 并开启 `COOKIE_SECURE=1`（同时可解锁浏览器的 `Wake Lock` 防熄屏与剪贴板 API）：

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

内置安全措施：
- 密码采用 `scrypt` 随机加盐哈希；会话 Cookie 为 `HttpOnly` + `SameSite=Lax`（HTTPS 下附加 `Secure`）。
- 线程安全 **IP + 用户名双维登录限速**。
- BYOK API Key 采用主密钥（`APP_SECRET` 或 `data/.secret` `0600`）做 **Encrypt-then-MAC** 加密存库，绝不回传明文、绝不写日志。
- 自定义模型 Base URL 强制 `https://`、拦截内网/保留 IP 并**禁用 HTTP 重定向**防 SSRF 绕过。
- 严格 `Content-Security-Policy`（前端零内联脚本事件）、`X-Frame-Options: DENY`、`X-Content-Type-Options: nosniff`，接口响应 `Cache-Control: no-store`。
- 上传参考图校验文件魔数（仅允许 JPG/PNG/WebP ≤ 2.5 MB）并使用不可预测随机文件名。

---

## ⚙️ 环境变量

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | 监听地址（经反代时建议设为 `127.0.0.1`） |
| `PORT` | `8080` | 监听端口 |
| `DB_PATH` | `./data/app.db` | SQLite 数据库路径（上传参考图存于同级 `uploads/`） |
| `COOKIE_SECURE` | `0` | 启用 HTTPS 反代后设为 `1` |
| `SESSION_DAYS` | `30` | 登录态有效期（天） |
| `REGISTER_HOURLY_LIMIT` | `10` | 单 IP 每小时允许注册账号上限（防刷，设 `0` 关闭） |
| `APP_SECRET` | 自动生成 | 加密用户 BYOK API Key 的主密钥（未设时持久化至 `data/.secret`） |
| `AI_DAILY_LIMIT` | `30` | 每用户每日 AI 生成/续写上限 |
| `ALLOW_PRIVATE_API` | `0` | 仅本地测试内网模型时设 `1`，公开部署保持 `0` |
| `HTTPS_PROXY` | （空） | 可选，服务器调用海外模型 API 时的出站代理 |

---

## 💾 备份

在线热备数据库（若使用了 BYOK，请一并备份 `data/.secret` 及参考图目录 `data/uploads/`）：

```bash
sqlite3 data/app.db ".backup backup.db"
```

## 📄 License

[MIT](./LICENSE)

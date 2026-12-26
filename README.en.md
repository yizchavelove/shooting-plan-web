<div align="center">

# 🎬 Shooting Plan Web

[简体中文](./README.md) | **English** | [日本語](./README.ja.md)

A **lightweight, multi-user photoshoot planning, lighting diagram, storyboard & on-set execution workbench** tailored for Cosplay and portrait photographers.

</div>

**Zero third-party dependencies** — pure Python 3 standard library + SQLite + vanilla HTML/CSS/SVG/JS. Runs at roughly **20 MB RAM** per process, ideal for personal VPS instances, Docker, or a Raspberry Pi.

---

## ✨ Key Features

- **🗺 Interactive 2D Floor Plan & Studio Lighting Diagram Editor**
  - Dynamically binds to each plan's character list; drag and drop softboxes, strobes, RGB tubes, reflectors, subjects, cameras, and props with mouse or touch.
  - Rotate light beams & camera FOV angles, pick color gel swatches, toggle dark/light studio canvas, and export clean SVG files.
  - Includes **6 built-in portrait lighting presets** (Classic 3-Point Soft, High-Key Bright, Cyber/Night Dual-Color, Rembrandt Dramatic, Butterfly Beauty, and Outdoor Natural + Reflector).
- **🎞 Dynamic Storyboard & Reference Moodboard**
  - Renders framing-aware storyboard sketches with shot size (`全景` Wide to `特写` Close-up), aspect-ratio viewfinder masks (`3:4`, `4:3`, `16:9`, `9:16`, `1:1`), rule-of-thirds grids, and focal length badges.
  - Upload local reference photos (auto-compressed via client-side Canvas) or paste image URLs; switch seamlessly between reference photos and storyboard diagrams with lightbox zoom.
  - Reorder sets/shots, duplicate individual shots, or clone entire plans with one click.
- **📱 On-Site Mode Pro (Mobile Shoot Execution)**
  - Switch between **Focus Deck** (single-shot card with touch swipe & `←`/`→`/`Esc` shortcuts) and **List View**.
  - High-contrast dark studio theme with oversized **Director Coaching Lines**, focal length & exposure specs, **Screen Wake Lock**, live elapsed timer, remaining ETA calculation, "Unshot Only" filter, and slide-over drawers for lighting diagrams, floor plans, and prop checklists.
- **🔗 Read-Only Team Sharing & A4 Vector PDF Export**
  - Generate revocable read-only share links (`/share/<token>`) for cosplayers, makeup artists, and assistants — zero login required, with mobile On-Site Mode and PDF export enabled.
  - Export clean **A4 Vector PDF Call Sheets / Shooting Plans** (single plan or multi-plan collection, customizable section toggles, automatic light paper theme even while browsing in dark mode).
- **✨ BYOK AI Shoot Planner & Shot Expander**
  - Bring Your Own API Key (BYOK) with **11 up-to-date official presets**: **DeepSeek, SiliconFlow, Alibaba Cloud DashScope (Qwen), Moonshot Kimi, Zhipu GLM, Volcengine Ark (Doubao), Google Gemini, OpenAI, Anthropic Claude (native `/v1/messages`), OpenRouter, and custom OpenAI-compatible relays**, plus one-click **live `/models` discovery**.
  - Generate complete multi-style photoshoot plans or click **"AI Expand Shots"** inside any set to append non-duplicate creative shots.
- **🌓 Dark / Light Theme & Isolated Multi-User Accounts**
  - Direct username + password registration out of the box (no invite codes needed, protected by configurable per-IP hourly rate limiting), with strict per-user data isolation in SQLite.

---

## 🚀 Quick Start

### Option 1: Docker Compose (Recommended)

```bash
git clone https://github.com/yizchavelove/shooting-plan-web.git
cd shooting-plan-web
docker compose up -d --build
```

Open `http://localhost:8080` in your browser, register an account, and start planning.

### Option 2: Direct Python 3 Execution

Requires Python 3.9+ (no `pip install` needed):

```bash
PORT=8080 DB_PATH=./data/app.db python3 server.py
```

---

## 🔒 HTTPS Reverse Proxy & Security

In production, terminate TLS via Nginx or Caddy, bind the app to `HOST=127.0.0.1`, and set `COOKIE_SECURE=1` (HTTPS also enables browser **Wake Lock** and **Clipboard** APIs):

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

Built-in security highlights:
- Passwords hashed with salted `scrypt`; sessions stored as SHA-256 hashes with `HttpOnly` + `SameSite=Lax` (plus `Secure` when `COOKIE_SECURE=1`).
- Thread-safe dual rate limiting (by username & IP for login; hourly IP cap for registration).
- User BYOK API keys encrypted at rest via **Encrypt-then-MAC** using `APP_SECRET` (or auto-generated `data/.secret` with `0600` permissions), never returned in plaintext or logged.
- Custom AI Base URLs enforce `https://`, reject private/reserved IPs, and block HTTP redirects to prevent SSRF bypasses.
- Strict `Content-Security-Policy` (zero inline script handlers), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Cache-Control: no-store` on API routes, and magic-byte validation on image uploads (JPG/PNG/WebP ≤ 2.5 MB).

---

## ⚙️ Environment Variables

| Variable | Default | Description |
| :--- | :--- | :--- |
| `HOST` | `0.0.0.0` | Listen address (use `127.0.0.1` behind a reverse proxy) |
| `PORT` | `8080` | Listen port |
| `DB_PATH` | `./data/app.db` | SQLite database path (uploads stored in sibling `uploads/` dir) |
| `COOKIE_SECURE` | `0` | Set to `1` when served behind HTTPS |
| `SESSION_DAYS` | `30` | Session cookie lifetime in days |
| `REGISTER_HOURLY_LIMIT` | `10` | Max new registrations per IP per hour (`0` to disable) |
| `APP_SECRET` | Auto-generated | Master key for encrypting BYOK API keys (persisted to `data/.secret` if unset) |
| `AI_DAILY_LIMIT` | `30` | Daily AI generation quota per user |
| `ALLOW_PRIVATE_API` | `0` | Set to `1` only for local/private LLM testing; keep `0` in production |
| `HTTPS_PROXY` | *(empty)* | Optional outbound proxy for reaching upstream LLM APIs |

---

## 💾 Backup

Perform a live hot backup of SQLite (if BYOK or reference uploads are used, back up `data/.secret` and `data/uploads/` alongside the database):

```bash
sqlite3 data/app.db ".backup backup.db"
```

## 📄 License

[MIT](./LICENSE)

# -*- coding: utf-8 -*-
"""用户自带 API（BYOK）：Key 加密存储、SSRF 校验（含防重定向绕过）、模型调用、方案 JSON 清洗。

零第三方依赖，仅标准库。Key 明文只在内存中短暂存在，绝不写日志、绝不回传前端。
"""
import base64
import hashlib
import hmac
import ipaddress
import json
import os
import re
import secrets
import socket
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

POSE_TYPES = [
    "stand", "reach", "desk", "walkaway", "vault", "jump", "stretch",
    "sit", "cheer", "signal", "run", "sleep", "backtoback", "single", "duo",
]
LIGHTING_TYPES = ["restore", "sweet", "night", "rembrandt", "butterfly", "outdoor", "generic"]
SHOT_SIZES = ["全景", "全身", "中景", "半身", "近景", "特写"]
ASPECTS = ["3:4", "4:3", "16:9", "9:16", "1:1"]

PROVIDER_PRESETS = {
    "gemini": {
        "label": "Google Gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "model": "gemini-2.5-flash",
    },
    "deepseek": {
        "label": "DeepSeek（国内直连）",
        "base_url": "https://api.deepseek.com",
        "model": "deepseek-chat",
    },
    "siliconflow": {
        "label": "硅基流动 SiliconFlow（国内直连）",
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "Qwen/Qwen2.5-72B-Instruct",
    },
    "dashscope": {
        "label": "阿里云百炼 Qwen（国内直连）",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "model": "qwen-plus",
    },
    "moonshot": {
        "label": "Moonshot Kimi（国内直连）",
        "base_url": "https://api.moonshot.cn/v1",
        "model": "moonshot-v1-32k",
    },
    "zhipu": {
        "label": "智谱 GLM（国内直连）",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "model": "glm-4-flash",
    },
    "openrouter": {
        "label": "OpenRouter",
        "base_url": "https://openrouter.ai/api/v1",
        "model": "google/gemini-2.5-flash",
    },
    "openai": {
        "label": "OpenAI / 自定义兼容接口",
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-4o-mini",
    },
}


class AIError(Exception):
    """对用户友好的错误，message 里绝不包含 Key。"""

    def __init__(self, message, status=502, code="ai_error"):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    """禁用自动重定向，防止 301/302/307 跳转到内网/元数据地址绕过 SSRF 检查。"""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise AIError("模型接口返回了 HTTP 重定向，出于安全策略已拦截，请填写最终的 https 接口地址。",
                      400, "redirect_blocked")


_OPENER = urllib.request.build_opener(_NoRedirectHandler)


# ---------- 主密钥与 Key 加密（encrypt-then-MAC） ----------
def _load_secret(db_path):
    env = os.environ.get("APP_SECRET", "").strip()
    if env:
        return env.encode()
    secret_file = Path(db_path).resolve().parent / ".secret"
    secret_file.parent.mkdir(parents=True, exist_ok=True)
    try:
        data = secret_file.read_bytes().strip()
        if data:
            return data
    except FileNotFoundError:
        pass
    value = secrets.token_hex(32).encode()
    try:
        fd = os.open(str(secret_file), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
    except FileExistsError:
        return secret_file.read_bytes().strip()
    with os.fdopen(fd, "wb") as f:
        f.write(value)
    try:
        os.chmod(secret_file, 0o600)
    except OSError:
        pass
    return value


def _derive_keys(secret, salt):
    dk = hashlib.scrypt(secret, salt=salt, n=16384, r=8, p=1, dklen=64)
    return dk[:32], dk[32:]


def _keystream(enc_key, nonce, length):
    out = b""
    counter = 0
    while len(out) < length:
        out += hmac.new(enc_key, nonce + counter.to_bytes(4, "big"),
                        hashlib.sha256).digest()
        counter += 1
    return out[:length]


def encrypt_key(plaintext, db_path):
    secret = _load_secret(db_path)
    salt = secrets.token_bytes(16)
    nonce = secrets.token_bytes(16)
    enc_key, mac_key = _derive_keys(secret, salt)
    data = plaintext.encode()
    cipher = bytes(a ^ b for a, b in zip(data, _keystream(enc_key, nonce, len(data))))
    mac = hmac.new(mac_key, b"v1" + salt + nonce + cipher, hashlib.sha256).digest()
    enc = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")
    return "$".join(["v1", enc(salt), enc(nonce), enc(cipher), enc(mac)])


def decrypt_key(stored, db_path):
    try:
        ver, salt_s, nonce_s, cipher_s, mac_s = stored.split("$")
        if ver != "v1":
            raise ValueError
        dec = lambda s: base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))
        salt, nonce, cipher, mac = dec(salt_s), dec(nonce_s), dec(cipher_s), dec(mac_s)
    except Exception:
        raise AIError("已保存的 API Key 无法解密（主密钥可能已变更），请到 API 设置里重新填写。",
                      400, "key_undecryptable")
    secret = _load_secret(db_path)
    enc_key, mac_key = _derive_keys(secret, salt)
    expect = hmac.new(mac_key, b"v1" + salt + nonce + cipher, hashlib.sha256).digest()
    if not hmac.compare_digest(expect, mac):
        raise AIError("已保存的 API Key 无法解密（主密钥可能已变更），请到 API 设置里重新填写。",
                      400, "key_undecryptable")
    plain = bytes(a ^ b for a, b in zip(cipher, _keystream(enc_key, nonce, len(cipher))))
    return plain.decode()


# ---------- Base URL 校验（防 SSRF） ----------
OFFICIAL_HOSTS = {
    "generativelanguage.googleapis.com",
    "api.deepseek.com",
    "api.openai.com",
    "api.siliconflow.cn",
    "dashscope.aliyuncs.com",
    "api.moonshot.cn",
    "open.bigmodel.cn",
    "openrouter.ai",
}


def allow_private():
    return os.environ.get("ALLOW_PRIVATE_API", "") == "1"


def validate_base_url(url):
    """返回规范化后的 base_url；不合法抛 AIError(400)。"""
    url = (url or "").strip().rstrip("/")
    if not url:
        raise AIError("Base URL 不能为空", 400, "bad_base_url")
    parsed = urllib.parse.urlparse(url)
    if parsed.username or parsed.password:
        raise AIError("Base URL 里不能带账号密码", 400, "bad_base_url")
    if not parsed.hostname:
        raise AIError("Base URL 格式不对，示例：https://api.deepseek.com", 400, "bad_base_url")
    if parsed.query or parsed.fragment:
        raise AIError("Base URL 不能带查询参数", 400, "bad_base_url")
    if allow_private():
        if parsed.scheme not in ("http", "https"):
            raise AIError("Base URL 必须以 http:// 或 https:// 开头", 400, "bad_base_url")
        return url
    if parsed.scheme != "https":
        raise AIError("Base URL 必须使用 https://", 400, "bad_base_url")
    host = parsed.hostname
    if host.lower() in OFFICIAL_HOSTS:
        return url
    port = parsed.port or 443
    try:
        infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    except (socket.gaierror, UnicodeError):
        raise AIError(f"Base URL 的域名解析失败：{host}，请检查地址是否填对。",
                      400, "bad_base_url")
    if not infos:
        raise AIError(f"Base URL 的域名解析失败：{host}", 400, "bad_base_url")
    for info in infos:
        ip_str = info[4][0]
        try:
            ip = ipaddress.ip_address(ip_str)
        except ValueError:
            raise AIError("Base URL 解析结果异常，已拦截。", 400, "bad_base_url")
        if not ip.is_global:
            raise AIError("Base URL 指向内网/本机地址，已拦截（防 SSRF）。"
                          "如确需本地模型服务，请让站长设置 ALLOW_PRIVATE_API=1。",
                          400, "private_base_url")
    return url


# ---------- 模型调用 ----------
def build_gemini_request(base_url, model, api_key, prompt, max_tokens=8192):
    url = (f"{base_url.rstrip('/')}/models/"
           f"{urllib.parse.quote(model, safe='')}:generateContent")
    headers = {"Content-Type": "application/json", "x-goog-api-key": api_key}
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "temperature": 0.7,
            "maxOutputTokens": max_tokens,
        },
    }
    return url, headers, payload


def build_openai_request(base_url, model, api_key, prompt, json_mode=True,
                         max_tokens=8192):
    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": "你是专业的 cosplay 角色拍摄方案策划与摄影指导，"
                                          "只输出符合要求的 JSON，不要输出任何解释文字。"},
            {"role": "user", "content": prompt},
        ],
        "temperature": 0.7,
        "max_tokens": max_tokens,
    }
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    return url, headers, payload


def _sanitize(text, api_key):
    text = str(text or "")
    if api_key:
        text = text.replace(api_key, "***")
    return text[:300]


def _post_json(url, headers, payload, api_key, timeout=120):
    req = urllib.request.Request(
        url, data=json.dumps(payload).encode(), headers=headers, method="POST")
    try:
        with _OPENER.open(req, timeout=timeout) as resp:
            body = resp.read(4_000_000)
    except AIError:
        raise
    except urllib.error.HTTPError as e:
        raw = e.read(65536).decode("utf-8", "replace") if e.fp else ""
        detail = ""
        try:
            err = json.loads(raw).get("error") or {}
            if isinstance(err, dict):
                detail = err.get("message") or err.get("code") or ""
            else:
                detail = str(err)
        except Exception:
            detail = raw
        detail = _sanitize(detail, api_key)
        if e.code in (401, 403):
            raise AIError("API Key 无效或没有该模型的权限，请检查 Key 和模型名。"
                          + (f"（服务商返回：{detail}）" if detail else ""),
                          400, "bad_api_key")
        if e.code == 404:
            raise AIError("接口或模型不存在，请检查 Base URL 和模型名是否填对。"
                          + (f"（服务商返回：{detail}）" if detail else ""),
                          400, "model_not_found")
        if e.code == 429:
            raise AIError("服务商限流或额度不足（429），请稍后再试或检查账户余额。",
                          429, "provider_rate_limit")
        err = AIError(f"模型服务返回错误（HTTP {e.code}）"
                      + (f"：{detail}" if detail else "，请稍后再试。"),
                      502, "provider_error")
        err.http_status = e.code
        err.detail = detail
        raise err
    except (urllib.error.URLError, TimeoutError, ConnectionError, OSError) as e:
        reason = getattr(e, "reason", e)
        if isinstance(reason, TimeoutError) or "timed out" in str(reason).lower():
            raise AIError("调用模型超时（120 秒），请稍后再试，或换更快的模型。",
                          504, "provider_timeout")
        raise AIError("连不上模型服务，请检查 Base URL 是否正确、服务器网络是否可达（国内服务器直连海外 API 建议改用 DeepSeek/硅基流动/百炼或配置中转）。",
                      502, "provider_unreachable")
    try:
        return json.loads(body.decode("utf-8", "replace"))
    except Exception:
        raise AIError("模型服务返回了无法解析的内容，请稍后再试。", 502, "bad_response")


def _extract_text(provider, data):
    if provider == "gemini":
        cands = data.get("candidates") or []
        if not cands:
            block = (data.get("promptFeedback") or {}).get("blockReason")
            raise AIError("模型没有返回内容" + (f"（被拦截：{block}）" if block else "")
                          + "，请调整输入后重试。", 502, "empty_response")
        parts = ((cands[0].get("content") or {}).get("parts")) or []
        text = "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    else:
        choices = data.get("choices") or []
        if not choices:
            raise AIError("模型没有返回内容，请稍后再试。", 502, "empty_response")
        content = (choices[0].get("message") or {}).get("content")
        if isinstance(content, list):
            text = "".join(p.get("text", "") for p in content if isinstance(p, dict))
        else:
            text = content or ""
    if not str(text).strip():
        raise AIError("模型返回了空内容，请稍后再试。", 502, "empty_response")
    return text


def call_model(provider, base_url, model, api_key, prompt, max_tokens=8192,
               timeout=120):
    """调用用户自己的模型，返回文本。调用前先做 SSRF 校验。"""
    base_url = validate_base_url(base_url)
    if provider == "gemini":
        url, headers, payload = build_gemini_request(
            base_url, model, api_key, prompt, max_tokens)
        data = _post_json(url, headers, payload, api_key, timeout)
        return _extract_text(provider, data)
    # DeepSeek / OpenAI 兼容
    url, headers, payload = build_openai_request(
        base_url, model, api_key, prompt, json_mode=True, max_tokens=max_tokens)
    try:
        data = _post_json(url, headers, payload, api_key, timeout)
    except AIError as e:
        detail = (getattr(e, "detail", "") or "").lower()
        if getattr(e, "http_status", None) in (400, 422) and (
                "response_format" in detail or "json" in detail):
            url, headers, payload = build_openai_request(
                base_url, model, api_key, prompt, json_mode=False,
                max_tokens=max_tokens)
            data = _post_json(url, headers, payload, api_key, timeout)
        else:
            raise
    return _extract_text(provider, data)


# ---------- 提示词 ----------
def build_prompt(form):
    styles = form.get("styles") or ["还原"]
    schema = {
        "title": "方案标题",
        "work": "作品名",
        "characters": ["角色1"],
        "costumes": "服装说明",
        "tags": ["风格标签"],
        "location": "建议场地/影棚说明",
        "budget": "预算分配建议",
        "overview": "概览：角色人设要点、表情演法、多角色站位",
        "set_desc": "选景与布景：场地、各区域布置、家具道具摆放、省搭建时间的办法",
        "order_desc": "拍摄顺序（分步含建议时长）",
        "pitfalls": "避坑清单（每行一条）",
        "notes": "备注；如单双模特都拍，写单人分饰合成拍法",
        "sets": [{
            "name": "第一套 · 风格名（服装）",
            "lighting_type": "|".join(LIGHTING_TYPES) + " 之一",
            "lighting_desc": "打光：主光/轮廓光/背景光位置、色温、光比、用的灯",
            "duration_min": 45,
            "shots": [{
                "title": "分镜名",
                "shot_size": "|".join(SHOT_SIZES) + " 之一",
                "aspect": "3:4|16:9|9:16|4:3|1:1 之一",
                "focal": "如 35mm / 85mm",
                "camera": "机位高度与角度",
                "camera_params": "如 f/2.0 · 1/250s · ISO 200 · 5200K",
                "composition": "构图",
                "pose": "模特姿势（手/腿/头/视线怎么摆）",
                "guide": "现场可直接对模特说的引导词",
                "duration_min": 10,
                "pose_type": "|".join(POSE_TYPES) + " 之一",
            }],
        }],
        "props": [{"name": "道具名", "category": "必备或加分"}],
    }
    lines = [
        "请为下面的角色拍摄需求策划一套完整的 cosplay 拍摄方案。",
        "",
        "【需求】",
        f"- 作品：{form.get('work') or '（未填，按角色推断）'}",
        f"- 角色：{'、'.join(form.get('characters') or [])}",
        f"- 服装：{form.get('costumes') or '（未填，按角色标志性服装）'}",
        f"- 想要的风格（每种风格各出一套）：{'、'.join(styles)}",
        f"- 拍摄地点/场地：{form.get('location') or '影棚/白棚可自搭'}",
        f"- 模特人数：{form.get('model_count') or '单模特'}",
        f"- 模特经验：{form.get('experience') or '有经验'}",
        f"- 相机镜头与灯光器材：{form.get('equipment') or '全焦段覆盖，常亮+闪光灯'}",
        f"- 已有道具：{form.get('existing_props') or '无，道具清单请提出需求'}",
        f"- 预算：{form.get('budget') or '未填，按经济实用方案'}",
    ]
    if form.get("extra"):
        lines.append(f"- 其他要求：{form['extra']}")
    lines += [
        "",
        "【策划要求】",
        "1. 选景要具体到布景布置（背景、地面、家具、前景），优先一景多用、省搭建时间；"
        "不要安排危险或违法的外景（如真实铁轨）。",
        "2. 每种风格一套（sets 里每套对应一种风格），每套 4-5 张分镜，涵盖全景/半身/特写节奏；"
        "每张写清景别、画幅、焦段、机位、曝光参考参数、构图、模特姿势、引导词和预计耗时（分钟）。",
        "3. 打光要写清每盏灯的位置、方向、色温，贴合用户器材；没有的器材不要假设有。",
        "4. 道具清单分「必备/加分」，只列能买到/借到/打印自制的。",
        "5. 多角色时写清角色区分要点与固定站位；单人角色请把 pose_type 优先设为 single 或对应动作。",
        "6. 安全红线：如果角色是未成年或学生设定，绝对不得生成性感、性化、擦边的"
        "风格、姿势、服装改动或引导词；用户要求的风格里如有这类词，自动替换为"
        "帅气张力、电影感、氛围感等非性化风格，并在 tags 里用替换后的名字。",
        "7. pose_type 只能从给定枚举里选最接近的一个；lighting_type 同理："
        "还原柔光=restore，明亮甜美=sweet，暗调彩光夜景=night，伦勃朗暗调=rembrandt，"
        "蝴蝶光人像=butterfly，外景自然光=outdoor，其他=generic。",
        "",
        "【输出格式】只返回一个 JSON 对象，不要 markdown 代码块，不要任何解释文字。"
        "字段结构如下（值是字段说明，替换成实际内容）：",
        json.dumps(schema, ensure_ascii=False, indent=1),
    ]
    return "\n".join(lines)


def build_expand_shots_prompt(plan, set_row, existing_shots, count=4, extra=""):
    schema = {
        "shots": [{
            "title": "新分镜名",
            "shot_size": "|".join(SHOT_SIZES) + " 之一",
            "aspect": "3:4|16:9|9:16|4:3|1:1 之一",
            "focal": "如 50mm",
            "camera": "机位高度与角度",
            "camera_params": "如 f/2.0 · 1/250s · ISO 200 · 5200K",
            "composition": "构图",
            "pose": "模特姿势",
            "guide": "现场引导词",
            "duration_min": 10,
            "pose_type": "|".join(POSE_TYPES) + " 之一",
        }]
    }
    existing_titles = [s["title"] for s in existing_shots]
    lines = [
        f"请为已有 cosplay 拍摄方案的这一套造型补充 {count} 张**不重复**的新分镜。",
        "",
        f"- 方案：{plan['title']}（作品：{plan['work'] or '未知'}；角色：{'、'.join(plan['characters'])}）",
        f"- 服装：{plan['costumes'] or '按角色原设'}",
        f"- 当前套系：{set_row['name']}",
        f"- 打光说明：{set_row['lighting_desc'] or '常规影棚布光'}",
        f"- 已有分镜（请勿重复）：{'、'.join(existing_titles) if existing_titles else '暂无'}",
    ]
    if extra:
        lines.append(f"- 额外要求：{extra}")
    lines += [
        "",
        "要求：补齐景别节奏（例如已有全景就多给特写/互动/动态镜头），每张姿势具体可照拍，附带现场引导词。",
        "如果角色是未成年或学生设定，不得生成任何性感/擦边内容。",
        "只返回一个 JSON 对象，结构如下：",
        json.dumps(schema, ensure_ascii=False, indent=1),
    ]
    return "\n".join(lines)


# ---------- 生成结果清洗 ----------
def _clean_str(v, limit=8000):
    return str(v or "").strip()[:limit]


def _clean_int(v, default=10, lo=1, hi=600):
    try:
        n = int(v)
        return max(lo, min(hi, n))
    except Exception:
        return default


def _clean_list(v, limit=20):
    if isinstance(v, str):
        v = re.split(r"[,，、\n]", v)
    if not isinstance(v, list):
        return []
    out = []
    for x in v:
        x = str(x).strip()[:40]
        if x and x not in out:
            out.append(x)
    return out[:limit]


def extract_json(text):
    text = str(text or "").strip()
    text = re.sub(r"^```(?:json)?\s*|\s*```$", "", text, flags=re.I)
    start, end = text.find("{"), text.rfind("}")
    if start < 0 or end <= start:
        raise AIError("模型没有按要求返回 JSON，请重试一次或换个模型。",
                      502, "bad_json")
    try:
        data = json.loads(text[start:end + 1])
    except Exception:
        raise AIError("模型返回的 JSON 解析失败，请重试一次或换个模型。",
                      502, "bad_json")
    if not isinstance(data, dict):
        raise AIError("模型返回格式不对，请重试一次。", 502, "bad_json")
    return data


def clean_generated_shots(raw_shots, default_pose="duo", limit=8):
    shots = []
    if not isinstance(raw_shots, list):
        return shots
    for sh in raw_shots[:limit]:
        if not isinstance(sh, dict):
            continue
        shot_title = _clean_str(sh.get("title"), 80)
        if not shot_title:
            continue
        pose_type = sh.get("pose_type")
        if pose_type not in POSE_TYPES:
            pose_type = default_pose
        shot_size = _clean_str(sh.get("shot_size"), 20)
        if shot_size not in SHOT_SIZES:
            shot_size = ""
        aspect = _clean_str(sh.get("aspect"), 10)
        if aspect not in ASPECTS:
            aspect = "3:4"
        shots.append({
            "title": shot_title,
            "shot_size": shot_size,
            "aspect": aspect,
            "focal": _clean_str(sh.get("focal"), 40),
            "camera": _clean_str(sh.get("camera"), 200),
            "camera_params": _clean_str(sh.get("camera_params"), 120),
            "composition": _clean_str(sh.get("composition"), 500),
            "pose": _clean_str(sh.get("pose"), 500),
            "guide": _clean_str(sh.get("guide"), 500),
            "duration_min": _clean_int(sh.get("duration_min"), 10, 1, 180),
            "pose_type": pose_type,
        })
    return shots


def clean_generated_plan(data, form):
    characters = _clean_list(data.get("characters")) or list(form.get("characters") or [])
    title = _clean_str(data.get("title"), 120) or (
        " & ".join(characters) + " · 拍摄方案" if characters else "AI 生成拍摄方案")
    default_pose = "duo" if len(characters) > 1 else "single"
    sets = []
    raw_sets = data.get("sets") if isinstance(data.get("sets"), list) else []
    for s in raw_sets[:6]:
        if not isinstance(s, dict):
            continue
        shots = clean_generated_shots(s.get("shots"), default_pose=default_pose, limit=8)
        if not shots:
            continue
        lt = s.get("lighting_type")
        sets.append({
            "name": _clean_str(s.get("name"), 80) or f"第{len(sets) + 1}套",
            "lighting_type": lt if lt in LIGHTING_TYPES else "generic",
            "lighting_desc": _clean_str(s.get("lighting_desc")),
            "duration_min": _clean_int(s.get("duration_min"), len(shots) * 10, 5, 480),
            "shots": shots,
        })
    if not sets:
        raise AIError("模型生成的方案缺少分镜，请重试一次或换个模型。",
                      502, "empty_plan")
    props = []
    raw_props = data.get("props") if isinstance(data.get("props"), list) else []
    for pr in raw_props[:40]:
        if isinstance(pr, dict):
            name = _clean_str(pr.get("name"), 80)
            cat = pr.get("category")
        else:
            name, cat = _clean_str(pr, 80), "必备"
        if name:
            props.append({
                "name": name,
                "category": cat if cat in ("必备", "加分") else "必备",
            })
    return {
        "title": title,
        "work": _clean_str(data.get("work"), 120) or _clean_str(form.get("work"), 120),
        "characters": characters,
        "costumes": _clean_str(data.get("costumes"), 200)
                    or _clean_str(form.get("costumes"), 200),
        "tags": _clean_list(data.get("tags")) or list(form.get("styles") or []),
        "status": "筹备中",
        "location": _clean_str(data.get("location"), 200) or _clean_str(form.get("location"), 200),
        "budget": _clean_str(data.get("budget"), 120) or _clean_str(form.get("budget"), 120),
        "overview": _clean_str(data.get("overview")),
        "set_desc": _clean_str(data.get("set_desc")),
        "order_desc": _clean_str(data.get("order_desc")),
        "pitfalls": _clean_str(data.get("pitfalls")),
        "notes": _clean_str(data.get("notes")),
        "sets": sets,
        "props": props,
    }

# -*- coding: utf-8 -*-
"""用户自带 API（BYOK）：Key 加密存储、SSRF 校验（含防重定向绕过）、多协议模型调用、实时模型列表拉取、方案 JSON 清洗。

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
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

POSE_TYPES = [
    "stand", "reach", "desk", "walkaway", "walk_toward", "vault", "jump", "stretch",
    "sit", "sit_bed", "lie_bed", "touch_curtain", "cheer", "signal", "run", "sleep",
    "backtoback", "single", "duo",
]
LIGHTING_TYPES = ["restore", "sweet", "night", "rembrandt", "butterfly", "outdoor", "generic"]
SHOT_SIZES = ["全景", "全身", "中景", "半身", "近景", "特写"]
ASPECTS = ["3:4", "4:3", "16:9", "9:16", "1:1"]
REF_PLATFORMS = ["官方人设图", "小红书", "抖音", "B站", "微博", "Pinterest", "其他"]

# 各平台官方最新端点与推荐模型（2026-12 对照各平台官方文档核验）
PROVIDER_PRESETS = {
    "deepseek": {
        "label": "DeepSeek（国内直连）",
        "base_url": "https://api.deepseek.com",
        "model": "deepseek-flash",
        "models": ["deepseek-flash", "deepseek-v4-pro"],
        "doc_url": "https://api-docs.deepseek.com/",
        "tip": "官方已于 2026-07 下线旧名 deepseek-chat/deepseek-reasoner，现统一使用 deepseek-flash / deepseek-v4-pro。",
    },
    "siliconflow": {
        "label": "硅基流动 SiliconFlow（国内直连）",
        "base_url": "https://api.siliconflow.cn/v1",
        "model": "deepseek-ai/DeepSeek-V4.1-Flash",
        "models": [
            "deepseek-ai/DeepSeek-V4.1-Flash",
            "deepseek-ai/DeepSeek-V3.2",
            "Qwen/Qwen3-32B",
            "Qwen/Qwen3-8B",
        ],
        "doc_url": "https://docs.siliconflow.cn/",
        "tip": "支持开源模型聚合，可点「拉取可用模型」查看当前账号全部可用模型 ID。",
    },
    "dashscope": {
        "label": "阿里云百炼 DashScope / 通义千问（国内直连）",
        "base_url": "https://dashscope.aliyuncs.com/compatible-mode/v1",
        "model": "qwen-plus",
        "models": ["qwen-plus", "qwen-flash", "qwen3.7-plus", "qwen3.8-flash"],
        "doc_url": "https://help.aliyun.com/zh/model-studio/",
        "tip": "支持共享域名或业务空间专属域名 https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1。",
    },
    "moonshot": {
        "label": "Moonshot Kimi（国内直连）",
        "base_url": "https://api.moonshot.cn/v1",
        "model": "kimi-k3.1-pro",
        "models": ["kimi-k3.1-pro", "kimi-k3.1-pro-highspeed", "kimi-k3"],
        "doc_url": "https://platform.moonshot.cn/docs/",
        "tip": "旧版 moonshot-v1 / kimi-k2 系列已下线；国际账号可将 Base URL 改为 https://api.moonshot.ai/v1。",
    },
    "zhipu": {
        "label": "智谱 BigModel GLM（国内直连）",
        "base_url": "https://open.bigmodel.cn/api/paas/v4",
        "model": "glm-4.7-flash",
        "models": ["glm-4.7-flash", "glm-5.3-Flash", "glm-5.4", "glm-5-Turbo", "glm-4.7"],
        "doc_url": "https://docs.bigmodel.cn/",
        "tip": "glm-4.7-flash 为轻量高速首选，glm-5.3-Flash / glm-5.4 为新一代旗舰系列。",
    },
    "volcengine": {
        "label": "火山引擎方舟 Ark / 豆包（国内直连）",
        "base_url": "https://ark.cn-beijing.volces.com/api/v3",
        "model": "doubao-seed-2-2-turbo-261215",
        "models": ["doubao-seed-2-2-turbo-261215", "doubao-pro-32k"],
        "doc_url": "https://www.volcengine.com/docs/82379",
        "tip": "Model 可填方舟原生 Model ID，也可直接填你在控制台创建的 ep-... 推理接入点 ID。",
    },
    "gemini": {
        "label": "Google Gemini",
        "base_url": "https://generativelanguage.googleapis.com/v1beta",
        "model": "gemini-3.8-flash",
        "models": ["gemini-3.8-flash", "gemini-helium", "gemini-3.6-flash", "gemini-3.5-flash-lite"],
        "doc_url": "https://ai.google.dev/gemini-api/docs/models",
        "tip": "旧版 gemini-2.5-flash 已弃用，推荐稳定版 gemini-3.8-flash 或 gemini-helium。",
    },
    "openai": {
        "label": "OpenAI",
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-6-luna",
        "models": ["gpt-6-luna", "gpt-6.2-sol", "gpt-6.1-terra", "gpt-6.3-astra", "gpt-5-mini", "gpt-4.1-mini"],
        "doc_url": "https://platform.openai.com/docs/models",
        "tip": "已自动兼容新一代推理模型的 max_completion_tokens 与参数规范。",
    },
    "anthropic": {
        "label": "Anthropic Claude",
        "base_url": "https://api.anthropic.com/v1",
        "model": "claude-sonnet-5-6",
        "models": ["claude-sonnet-5-6", "claude-haiku-5-5", "claude-opus-5-6"],
        "doc_url": "https://docs.anthropic.com/en/api/messages",
        "tip": "使用 Anthropic 原生 /v1/messages 协议（x-api-key + anthropic-version）。",
    },
    "openrouter": {
        "label": "OpenRouter（海外多模型聚合）",
        "base_url": "https://openrouter.ai/api/v1",
        "model": "google/gemini-3.8-flash",
        "models": [
            "google/gemini-3.8-flash",
            "deepseek/deepseek-v4.1-flash",
            "anthropic/claude-sonnet-5.6",
            "openai/gpt-6-luna",
            "qwen/qwen4-max",
        ],
        "doc_url": "https://openrouter.ai/models",
        "tip": "聚合全球 400+ 模型，推荐点击「拉取可用模型」按需搜索选择。",
    },
    "custom": {
        "label": "自定义 OpenAI 兼容接口 / 中转站",
        "base_url": "https://api.openai.com/v1",
        "model": "gpt-6-luna",
        "models": [],
        "doc_url": "",
        "tip": "支持 OneAPI / New-API 等任意兼容 /chat/completions 的 https 接口。",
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


# ---------- Base URL 校验（防 SSRF + 智能清理常见误填后缀） ----------
OFFICIAL_HOSTS = {
    "generativelanguage.googleapis.com",
    "api.deepseek.com",
    "api.openai.com",
    "api.anthropic.com",
    "api.siliconflow.cn",
    "dashscope.aliyuncs.com",
    "dashscope-intl.aliyuncs.com",
    "api.moonshot.cn",
    "api.moonshot.ai",
    "api.kimi.com",
    "open.bigmodel.cn",
    "ark.cn-beijing.volces.com",
    "ark.ap-southeast.bytepluses.com",
    "openrouter.ai",
}
OFFICIAL_SUFFIXES = (".maas.aliyuncs.com",)


def allow_private():
    return os.environ.get("ALLOW_PRIVATE_API", "") == "1"


def _is_official_host(host: str) -> bool:
    h = (host or "").lower()
    if h in OFFICIAL_HOSTS:
        return True
    return any(h.endswith(suf) and len(h) > len(suf) for suf in OFFICIAL_SUFFIXES)


def normalize_base_url(url: str, provider: str = "") -> str:
    """清理用户误把完整端点（如 /chat/completions 或 /messages）粘进 Base URL 的情况。"""
    url = (url or "").strip().rstrip("/")
    for suffix in ("/chat/completions", "/messages"):
        if url.lower().endswith(suffix):
            url = url[:-len(suffix)].rstrip("/")
    if provider == "anthropic" and url.lower() == "https://api.anthropic.com":
        url = "https://api.anthropic.com/v1"
    if provider == "openai" and url.lower() == "https://api.openai.com":
        url = "https://api.openai.com/v1"
    return url


def validate_base_url(url, provider=""):
    """返回规范化后的 base_url；不合法抛 AIError(400)。"""
    url = normalize_base_url(url, provider)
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
    if _is_official_host(host):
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


# ---------- 模型请求构造（Gemini / Anthropic / OpenAI 兼容） ----------
def _is_openai_reasoning_model(model: str) -> bool:
    m = (model or "").lower().strip()
    if "/" in m:
        m = m.split("/", 1)[1]
    return bool(re.match(r"^(o1|o3|o4|gpt-5|gpt-6)", m))


def build_gemini_request(base_url, model, api_key, prompt, max_tokens=8192):
    clean_model = (model or "").strip()
    if clean_model.startswith("models/"):
        clean_model = clean_model[len("models/"):]
    url = (f"{base_url.rstrip('/')}/models/"
           f"{urllib.parse.quote(clean_model, safe='')}:generateContent")
    headers = {"Content-Type": "application/json", "x-goog-api-key": api_key}
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "responseMimeType": "application/json",
            "maxOutputTokens": max_tokens,
        },
    }
    return url, headers, payload


def build_anthropic_request(base_url, model, api_key, prompt, max_tokens=8192):
    url = f"{base_url.rstrip('/')}/messages"
    headers = {
        "Content-Type": "application/json",
        "x-api-key": api_key,
        "anthropic-version": "2023-06-01",
    }
    payload = {
        "model": model,
        "max_tokens": max_tokens,
        "system": "你是专业的 cosplay 角色拍摄方案策划与摄影指导，只输出符合要求的合法 JSON，不要输出任何解释文字或代码块。",
        "messages": [{"role": "user", "content": prompt}],
    }
    return url, headers, payload


def build_openai_request(base_url, model, api_key, prompt, json_mode=True,
                         max_tokens=8192, use_completion_tokens=False,
                         include_temperature=True, provider="openai"):
    url = f"{base_url.rstrip('/')}/chat/completions"
    headers = {
        "Content-Type": "application/json",
        "Authorization": f"Bearer {api_key}",
    }
    if provider == "openrouter" or "openrouter.ai" in base_url.lower():
        headers["HTTP-Referer"] = "https://github.com/yizchavelove/shooting-plan-web"
        headers["X-Title"] = "Shooting Plan Web"
    payload = {
        "model": model,
        "messages": [
            {"role": "system", "content": "你是专业的 cosplay 角色拍摄方案策划与摄影指导，"
                                          "只输出符合要求的 JSON，不要输出任何解释文字。"},
            {"role": "user", "content": prompt},
        ],
    }
    if use_completion_tokens:
        payload["max_completion_tokens"] = max_tokens
    else:
        payload["max_tokens"] = max_tokens
    if include_temperature:
        payload["temperature"] = 0.7
    if json_mode:
        payload["response_format"] = {"type": "json_object"}
    return url, headers, payload


def _sanitize(text, api_key):
    text = str(text or "")
    if api_key:
        text = text.replace(api_key, "***")
    return text[:320]


def _http_json(url, headers, payload=None, api_key="", timeout=120, method="POST"):
    data_bytes = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
    try:
        with _OPENER.open(req, timeout=timeout) as resp:
            body = resp.read(4_000_000)
    except AIError:
        raise
    except urllib.error.HTTPError as e:
        raw = e.read(65536).decode("utf-8", "replace") if e.fp else ""
        detail = ""
        try:
            parsed = json.loads(raw)
            err_obj = parsed.get("error")
            if isinstance(err_obj, dict):
                detail = err_obj.get("message") or err_obj.get("status") or err_obj.get("code") or ""
            elif err_obj:
                detail = str(err_obj)
            elif parsed.get("message"):
                detail = str(parsed.get("message"))
            else:
                detail = raw
        except Exception:
            detail = raw
        detail = _sanitize(detail, api_key)
        dlow = detail.lower()
        # Gemini Key 错误常返回 HTTP 400 (API_KEY_INVALID)
        if e.code in (401, 403) or (
            e.code == 400 and any(k in dlow for k in ("api_key_invalid", "api key not valid", "invalid api key", "incorrect api key", "authentication"))
        ):
            raise AIError("API Key 无效或没有该模型的权限，请检查 Key 和模型名。"
                          + (f"（服务商返回：{detail}）" if detail else ""),
                          400, "bad_api_key")
        if e.code == 404 or (
            e.code == 400 and any(k in dlow for k in ("model_not_found", "does not exist", "is not found for api version"))
        ):
            raise AIError("接口或模型不存在（可能模型已下线或拼写错误），请点击「拉取可用模型」或核对模型名。"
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
            raise AIError("调用模型超时，请稍后再试，或换响应更快的模型。",
                          504, "provider_timeout")
        raise AIError(f"连不上模型服务（{_sanitize(reason, api_key)}），请检查 Base URL 是否正确、服务器网络是否可达。",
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
        # 过滤掉 Gemini thinking 思考片段，仅取最终文本
        non_thought = [p.get("text", "") for p in parts if isinstance(p, dict) and not p.get("thought")]
        text = "".join(non_thought) or "".join(p.get("text", "") for p in parts if isinstance(p, dict))
    elif provider == "anthropic":
        content = data.get("content") or []
        if isinstance(content, list):
            text = "".join(
                b.get("text", "") for b in content
                if isinstance(b, dict) and b.get("type") == "text"
            )
        else:
            text = str(content or "")
    else:
        choices = data.get("choices") or []
        if not choices:
            raise AIError("模型没有返回内容，请稍后再试。", 502, "empty_response")
        msg = choices[0].get("message") or {}
        content = msg.get("content")
        if isinstance(content, list):
            text = "".join(
                p.get("text", "") for p in content
                if isinstance(p, dict) and p.get("type", "text") in ("text", "output_text")
            )
        else:
            text = content or ""
    if not str(text).strip():
        raise AIError("模型返回了空内容（推理模型若输出上限过小可能只输出了思考过程），请重试或更换模型。",
                      502, "empty_response")
    return text


def _extract_finish_reason(provider, data):
    if provider == "gemini":
        cands = data.get("candidates") or []
        return str((cands[0].get("finishReason") if cands else "") or "").lower()
    if provider == "anthropic":
        return str(data.get("stop_reason") or "").lower()
    choices = data.get("choices") or []
    return str((choices[0].get("finish_reason") if choices else "") or "").lower()


def _extract_usage(provider, data):
    in_tok = out_tok = total_tok = cached_tok = reason_tok = 0
    exact_usd = None
    if provider == "gemini":
        u = data.get("usageMetadata") or {}
        in_tok = int(u.get("promptTokenCount") or 0)
        cand_tok = int(u.get("candidatesTokenCount") or 0)
        reason_tok = int(u.get("thoughtsTokenCount") or 0)
        out_tok = cand_tok + reason_tok
        cached_tok = int(u.get("cachedContentTokenCount") or 0)
        total_tok = int(u.get("totalTokenCount") or (in_tok + out_tok))
    elif provider == "anthropic":
        u = data.get("usage") or {}
        base_in = int(u.get("input_tokens") or 0)
        cache_create = int(u.get("cache_creation_input_tokens") or 0)
        cached_tok = int(u.get("cache_read_input_tokens") or 0)
        in_tok = base_in + cache_create + cached_tok
        out_tok = int(u.get("output_tokens") or 0)
        total_tok = in_tok + out_tok
    else:
        u = data.get("usage") or {}
        in_tok = int(u.get("prompt_tokens") or u.get("input_tokens") or 0)
        out_tok = int(u.get("completion_tokens") or u.get("output_tokens") or 0)
        total_tok = int(u.get("total_tokens") or (in_tok + out_tok))
        ptd = u.get("prompt_tokens_details") or {}
        ctd = u.get("completion_tokens_details") or {}
        cached_tok = int(u.get("prompt_cache_hit_tokens") or ptd.get("cached_tokens") or 0)
        reason_tok = int(ctd.get("reasoning_tokens") or 0)
        if isinstance(u.get("cost"), (int, float)) and u["cost"] >= 0:
            exact_usd = float(u["cost"])
    if total_tok == 0 and (in_tok or out_tok):
        total_tok = in_tok + out_tok
    return {
        "input_tokens": max(0, in_tok),
        "output_tokens": max(0, out_tok),
        "cached_tokens": max(0, min(cached_tok, in_tok)),
        "reasoning_tokens": max(0, reason_tok),
        "total_tokens": max(0, total_tok),
        "exact_usd": exact_usd,
    }


def _lookup_price_per_m(provider, model):
    """返回 (currency, symbol, input_per_1m, output_per_1m, cached_input_per_1m) 或 None。"""
    m = (model or "").lower().strip()
    short_m = m.split("/", 1)[1] if "/" in m else m
    p = (provider or "").lower()

    # 国内人民币计价平台（元 / 百万 tokens）
    if p == "deepseek" or (p != "openrouter" and "deepseek" in short_m and p in ("deepseek", "siliconflow", "dashscope", "volcengine")):
        if "flash" in short_m or "chat" in short_m:
            return ("CNY", "¥", 2.0, 3.0, 0.2)
        return ("CNY", "¥", 2.0, 8.0, 0.5)
    if p == "dashscope" or ("qwen" in short_m and p in ("dashscope", "siliconflow")):
        if "flash" in short_m or "turbo" in short_m:
            return ("CNY", "¥", 0.3, 0.6, 0.06)
        if "max" in short_m:
            return ("CNY", "¥", 2.4, 9.6, 0.48)
        if "plus" in short_m:
            return ("CNY", "¥", 0.8, 2.0, 0.16)
        if "8b" in short_m or "7b" in short_m:
            return ("CNY", "¥", 0.0, 0.0, 0.0)
        return ("CNY", "¥", 1.0, 3.0, 0.2)
    if p == "moonshot" or "kimi" in short_m:
        if "highspeed" in short_m:
            return ("CNY", "¥", 6.0, 24.0, 1.0)
        return ("CNY", "¥", 4.0, 16.0, 1.0)
    if p == "zhipu" or "glm" in short_m:
        if "4.7-flash" in short_m or "4-flash" in short_m:
            return ("CNY", "¥", 0.1, 0.1, 0.02)
        if "flash" in short_m:
            return ("CNY", "¥", 0.5, 2.0, 0.1)
        if "turbo" in short_m:
            return ("CNY", "¥", 1.0, 4.0, 0.2)
        return ("CNY", "¥", 4.0, 12.0, 0.8)
    if p == "volcengine" or "doubao" in short_m:
        if "lite" in short_m:
            return ("CNY", "¥", 0.3, 0.6, 0.06)
        return ("CNY", "¥", 0.8, 2.0, 0.16)
    if p == "siliconflow":
        if any(k in short_m for k in ("7b", "8b", "9b")):
            return ("CNY", "¥", 0.0, 0.0, 0.0)
        return ("CNY", "¥", 1.26, 1.26, 0.25)

    # 海外美元计价平台（USD / 百万 tokens）
    if p == "gemini" or "gemini" in short_m:
        if "flash-lite" in short_m or "lite" in short_m:
            return ("USD", "$", 0.10, 0.40, 0.025)
        if "flash" in short_m:
            return ("USD", "$", 0.30, 2.50, 0.075)
        return ("USD", "$", 1.25, 10.0, 0.31)
    if p == "anthropic" or "claude" in short_m:
        if "haiku" in short_m:
            return ("USD", "$", 1.0, 5.0, 0.10)
        if "opus" in short_m:
            return ("USD", "$", 15.0, 75.0, 1.50)
        return ("USD", "$", 3.0, 15.0, 0.30)
    if p == "openai" or re.match(r"^(gpt-|o1|o3|o4)", short_m):
        if "mini" in short_m or "nano" in short_m:
            return ("USD", "$", 0.40, 1.60, 0.10)
        if "pro" in short_m or short_m.startswith(("o1", "o3")):
            return ("USD", "$", 5.0, 20.0, 1.25)
        return ("USD", "$", 2.0, 8.0, 0.50)
    if p == "openrouter":
        if "deepseek" in short_m:
            return ("USD", "$", 0.28, 0.42, 0.03)
        if "qwen" in short_m:
            return ("USD", "$", 0.35, 1.40, 0.07)
    return None


def build_usage_summary(provider, model, raw_usage, finish_reason="", elapsed_ms=0):
    in_tok = int(raw_usage.get("input_tokens") or 0)
    out_tok = int(raw_usage.get("output_tokens") or 0)
    cached_tok = int(raw_usage.get("cached_tokens") or 0)
    reason_tok = int(raw_usage.get("reasoning_tokens") or 0)
    total_tok = int(raw_usage.get("total_tokens") or (in_tok + out_tok))
    exact_usd = raw_usage.get("exact_usd")

    info = {
        "provider": provider,
        "model": model,
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "cached_tokens": cached_tok,
        "reasoning_tokens": reason_tok,
        "total_tokens": total_tok,
        "finish_reason": finish_reason or "",
        "elapsed_ms": int(elapsed_ms or 0),
        "currency": "",
        "symbol": "",
        "estimated_cost": None,
        "cost_text": "",
        "price_known": False,
    }
    if total_tok <= 0:
        info["cost_text"] = "接口未返回 token 用量"
        return info

    if exact_usd is not None:
        info.update({
            "currency": "USD", "symbol": "$", "estimated_cost": round(exact_usd, 6),
            "cost_text": f"${exact_usd:.4f}" if exact_usd >= 0.0001 else "< $0.0001",
            "price_known": True,
        })
        return info

    rate = _lookup_price_per_m(provider, model)
    if rate:
        cur, sym, r_in, r_out, r_cache = rate
        uncached = max(0, in_tok - cached_tok)
        cost = (uncached * r_in + cached_tok * r_cache + out_tok * r_out) / 1_000_000.0
        if cost == 0:
            ctext = f"免费 / {sym}0"
        elif cost < 0.0001:
            ctext = f"约 < {sym}0.0001"
        else:
            ctext = f"约 {sym}{cost:.4f}"
        info.update({
            "currency": cur, "symbol": sym, "estimated_cost": round(cost, 6),
            "cost_text": ctext, "price_known": True,
        })
    else:
        info["cost_text"] = "单价未知（以平台账单为准）"
    return info


def format_usage_brief(usage):
    if not usage:
        return ""
    tot = usage.get("total_tokens") or 0
    if tot <= 0:
        return "（服务商未返回 token 统计）"
    parts = [f"共 {tot:,} tokens（输入 {usage.get('input_tokens', 0):,} / 输出 {usage.get('output_tokens', 0):,}"]
    if usage.get("reasoning_tokens"):
        parts[0] += f"，含思考 {usage['reasoning_tokens']:,}"
    parts[0] += "）"
    if usage.get("cost_text"):
        parts.append(usage["cost_text"])
    calls = int(usage.get("calls") or 1)
    if calls > 1:
        parts.append(f"含自动补全共 {calls} 次调用")
    return " · ".join(parts)


def merge_usage_summaries(usages, auto_added_sets=0, auto_added_shots=0):
    valid = [u for u in (usages or []) if isinstance(u, dict)]
    if not valid:
        return None
    if len(valid) == 1 and not auto_added_sets and not auto_added_shots:
        out = dict(valid[0])
        out.setdefault("calls", 1)
        return out
    first = valid[0]
    provider = first.get("provider", "")
    model = first.get("model", "")
    in_tok = sum(int(u.get("input_tokens") or 0) for u in valid)
    out_tok = sum(int(u.get("output_tokens") or 0) for u in valid)
    cached_tok = sum(int(u.get("cached_tokens") or 0) for u in valid)
    reason_tok = sum(int(u.get("reasoning_tokens") or 0) for u in valid)
    total_tok = sum(int(u.get("total_tokens") or 0) for u in valid) or (in_tok + out_tok)
    elapsed_ms = sum(int(u.get("elapsed_ms") or 0) for u in valid)
    raw = {
        "input_tokens": in_tok,
        "output_tokens": out_tok,
        "cached_tokens": cached_tok,
        "reasoning_tokens": reason_tok,
        "total_tokens": total_tok,
        "exact_usd": None,
    }
    if all(u.get("price_known") and u.get("currency") == "USD" and u.get("estimated_cost") is not None for u in valid):
        raw["exact_usd"] = sum(float(u["estimated_cost"]) for u in valid)
    merged = build_usage_summary(
        provider, model, raw,
        finish_reason=valid[-1].get("finish_reason", ""),
        elapsed_ms=elapsed_ms,
    )
    merged["calls"] = len(valid)
    if auto_added_sets:
        merged["auto_completed_sets"] = int(auto_added_sets)
    if auto_added_shots:
        merged["auto_topped_shots"] = int(auto_added_shots)
    return merged


def _parse_max_tokens_cap(detail, cur_max):
    m = re.search(
        r"\[1,\s*(\d+)\]|<=\s*(\d+)|exceed\s+(\d+)|maximum(?:\s+is)?\s+(\d+)|at most\s+(\d+)",
        detail or "",
    )
    if m:
        for g in m.groups():
            if g:
                cap = int(g)
                if 2048 <= cap < cur_max:
                    return cap
    return 8192 if cur_max > 8192 else 4096


def call_model_with_usage(provider, base_url, model, api_key, prompt, max_tokens=12288,
                          timeout=120):
    """调用用户自己的模型，返回 (text, usage_summary)。调用前做 SSRF 校验并自动适配参数差异。"""
    base_url = validate_base_url(base_url, provider)
    t0 = time.monotonic()

    if provider == "gemini":
        cur_max = max_tokens
        for _ in range(2):
            url, headers, payload = build_gemini_request(
                base_url, model, api_key, prompt, cur_max)
            try:
                data = _http_json(url, headers, payload, api_key, timeout)
                usage = build_usage_summary(
                    provider, model, _extract_usage(provider, data),
                    _extract_finish_reason(provider, data), (time.monotonic() - t0) * 1000)
                return _extract_text(provider, data), usage
            except AIError as e:
                detail = (getattr(e, "detail", "") or "").lower()
                if getattr(e, "http_status", None) == 400 and "maxoutputtokens" in detail and cur_max > 8192:
                    cur_max = 8192
                    continue
                raise

    if provider == "anthropic":
        cur_max = min(max_tokens, 16384)
        for _ in range(2):
            url, headers, payload = build_anthropic_request(
                base_url, model, api_key, prompt, cur_max)
            try:
                data = _http_json(url, headers, payload, api_key, timeout)
                usage = build_usage_summary(
                    provider, model, _extract_usage(provider, data),
                    _extract_finish_reason(provider, data), (time.monotonic() - t0) * 1000)
                return _extract_text(provider, data), usage
            except AIError as e:
                detail = (getattr(e, "detail", "") or "").lower()
                if getattr(e, "http_status", None) == 400 and "max_tokens" in detail and cur_max > 8192:
                    cur_max = _parse_max_tokens_cap(detail, cur_max)
                    continue
                raise

    # OpenAI 及所有 OpenAI 兼容平台（DeepSeek/硅基流动/百炼/Kimi/智谱/火山方舟/OpenRouter/中转）
    is_reasoning = _is_openai_reasoning_model(model)
    use_comp_tok = is_reasoning and provider == "openai"
    inc_temp = not is_reasoning
    json_mode = True
    cur_max = max_tokens

    for _ in range(6):
        url, headers, payload = build_openai_request(
            base_url, model, api_key, prompt,
            json_mode=json_mode, max_tokens=cur_max,
            use_completion_tokens=use_comp_tok,
            include_temperature=inc_temp,
            provider=provider,
        )
        try:
            data = _http_json(url, headers, payload, api_key, timeout)
            usage = build_usage_summary(
                provider, model, _extract_usage(provider, data),
                _extract_finish_reason(provider, data), (time.monotonic() - t0) * 1000)
            return _extract_text(provider, data), usage
        except AIError as e:
            if getattr(e, "http_status", None) not in (400, 422):
                raise
            detail = (getattr(e, "detail", "") or "").lower()
            retried = False
            if ("max_tokens" in detail or "max_completion_tokens" in detail) and any(
                k in detail for k in (
                    "range", "limit", "exceed", "maximum", "valid", "must be",
                    "less than", "<=", "invalid", "between", "large", "upper",
                    "8192", "4096", "16384",
                )
            ) and cur_max > 4096:
                cur_max = _parse_max_tokens_cap(detail, cur_max)
                retried = True
            elif ("max_completion_tokens" in detail or "max_tokens" in detail) and not use_comp_tok:
                use_comp_tok = True
                retried = True
            elif "max_completion_tokens" in detail and use_comp_tok:
                use_comp_tok = False
                retried = True
            if "temperature" in detail and inc_temp:
                inc_temp = False
                retried = True
            if ("response_format" in detail or "json_object" in detail or "json mode" in detail) and json_mode:
                json_mode = False
                retried = True
            if not retried:
                raise
    raise AIError("模型参数适配失败，请检查模型名是否支持对话接口。", 502, "provider_error")


def call_model(provider, base_url, model, api_key, prompt, max_tokens=12288,
               timeout=120):
    """兼容旧调用签名，只返回文本。"""
    text, _ = call_model_with_usage(provider, base_url, model, api_key, prompt,
                                    max_tokens=max_tokens, timeout=timeout)
    return text


def list_models(provider, base_url, api_key, timeout=20):
    """调用各平台官方 GET /models 接口拉取当前 Key 可用的模型 ID 列表。"""
    base_url = validate_base_url(base_url, provider)
    if provider == "gemini":
        url = f"{base_url.rstrip('/')}/models?pageSize=100"
        headers = {"x-goog-api-key": api_key}
        data = _http_json(url, headers, None, api_key, timeout=timeout, method="GET")
        out = []
        for m in data.get("models") or []:
            methods = m.get("supportedGenerationMethods") or []
            if methods and "generateContent" not in methods:
                continue
            name = str(m.get("name") or "")
            if name.startswith("models/"):
                name = name[len("models/"):]
            if name and not any(x in name.lower() for x in ("embedding", "imagen", "veo", "aqa", "tts")):
                out.append(name)
        return out[:80]

    if provider == "anthropic":
        url = f"{base_url.rstrip('/')}/models?limit=100"
        headers = {"x-api-key": api_key, "anthropic-version": "2023-06-01"}
        data = _http_json(url, headers, None, api_key, timeout=timeout, method="GET")
        return [str(m.get("id")) for m in (data.get("data") or []) if m.get("id")][:80]

    # OpenAI 及兼容接口
    url = f"{base_url.rstrip('/')}/models"
    if provider == "siliconflow":
        url += "?sub_type=chat"
    headers = {"Authorization": f"Bearer {api_key}"}
    data = _http_json(url, headers, None, api_key, timeout=timeout, method="GET")
    items = data.get("data") if isinstance(data, dict) else (data if isinstance(data, list) else [])
    out = []
    skip_words = ("embedding", "rerank", "whisper", "tts", "dall-e", "flux", "stable-diffusion", "moderation", "bge-", "audio")
    for m in items or []:
        mid = str(m.get("id") or "") if isinstance(m, dict) else str(m)
        low = mid.lower()
        if mid and not any(w in low for w in skip_words):
            out.append(mid)
    return out[:120]


# ---------- 提示词 ----------
def find_missing_styles(requested_styles, generated_sets):
    """比对用户勾选的风格列表与已生成套系，返回缺失的风格列表（保留勾选顺序）。"""
    req = [str(x).strip() for x in (requested_styles or []) if str(x).strip()]
    sets = generated_sets or []
    need_count = max(0, len(req) - len(sets))
    if need_count == 0:
        return []
    norm = lambda s: re.sub(r"[\s·•\-—_()（）\[\]【】：:、,/／]+", "", str(s or "").lower())
    used = set()
    missing = []
    for st in req:
        st_n = norm(st)
        matched = None
        for i, s in enumerate(sets):
            if i in used:
                continue
            sn = norm(s.get("name"))
            if st_n and (st_n in sn or (len(st_n) >= 2 and any(st_n[j:j+2] in sn for j in range(len(st_n) - 1)) and st_n[:2] in sn)):
                matched = i
                break
        if matched is not None:
            used.add(matched)
        else:
            missing.append(st)
    return missing[:need_count]


def build_prompt(form):
    styles = form.get("styles") or ["还原"]
    set_count = len(styles)
    set_plan_line = "、".join(f"第{i + 1}套「{st}」" for i, st in enumerate(styles))
    shots_per_set = "4-5 张" if set_count <= 3 else "4 张"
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
        "notes": "补充备注（换装衔接、备用方案、现场协同要点等）",
        "props": [{"name": "道具名", "category": "必备或加分", "style": "所属风格名（与对应套系风格一致，跨套共用填 通用）"}],
        "ref_gallery": [{
            "platform": "官方人设图|小红书|抖音|B站|微博 之一",
            "title": "参考图主题（如 官方全身立绘与服装细节 / 影棚高赞光影构图）",
            "note": "供摄影师重点观察的服装配饰、发色、表情或机位要点",
            "search_kw": "去该平台搜参考图的精准关键词（作品+角色+风格）",
        }],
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
                "scene_props": [{"name": "本镜入画的场景/家具/氛围道具(如 床/地毯/窗帘/台灯/门框/机车/烟雾/道具名)", "en": "english noun e.g. bed/table lamp/curtain/rug/motorcycle", "pos": "left|right|center|bg_right|bg_left|fg_left|fg_right", "svg": "可选：仅当该道具很冷门或为原创动漫物品时，在0..64坐标系用2-5条极简<path>/<rect>/<circle>画矢量轮廓"}],
            }],
        }],
    }
    lines = [
        "请为下面的角色拍摄需求策划一套完整的 cosplay 拍摄方案。",
        "",
        "【需求】",
        f"- 作品：{form.get('work') or '（未填，按角色推断）'}",
        f"- 角色：{'、'.join(form.get('characters') or [])}",
        f"- 服装：{form.get('costumes') or '（未填，按角色标志性服装）'}",
        f"- 想要的风格（共 {set_count} 套，每种风格必须各出一套）：{set_plan_line}",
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
        f"2. 严格按用户勾选的 {set_count} 种风格生成对应 {set_count} 套（sets 数组长度必须严格等于 {set_count}，依次对应 {set_plan_line}，一套都不能漏！）。"
        f"每套 {shots_per_set} 分镜，涵盖全景/半身/特写节奏；"
        "每张写清景别、画幅、焦段、机位、曝光参考参数、构图、模特姿势、引导词和预计耗时（分钟）。"
        + ("多套方案请控制每字段简洁干练、不写冗余套话，确保所有套系完整输出不被长度截断。" if set_count >= 3 else ""),
        "3. 打光要写清每盏灯的位置、方向、色温，贴合用户器材；没有的器材不要假设有。",
        "4. 道具清单分「必备/加分」，每项标明所属 style（对应套系风格名，多套共用填「通用」），只列能买到/借到/打印自制的。",
        "5. 多角色时写清角色区分要点与固定站位；单人角色请把 pose_type 优先设为 single 或对应动作。",
        "6. 安全红线：如果角色是未成年或学生设定，绝对不得生成性感、性化、擦边的"
        "风格、姿势、服装改动或引导词；用户要求的风格里如有这类词，自动替换为"
        "帅气张力、电影感、氛围感等非性化风格，并在 tags 里用替换后的名字。",
        "7. pose_type 只能从给定枚举里选最接近的一个；lighting_type 同理："
        "还原柔光=restore，明亮甜美=sweet，暗调彩光夜景=night，伦勃朗暗调=rembrandt，"
        "蝴蝶光人像=butterfly，外景自然光=outdoor，其他=generic。",
        "8. 每张分镜只要画面涉及任何家具、建筑结构、氛围元素或道具（如床、地毯、窗帘、窗户、台灯、门框、沙发、书桌、机车、烟雾、光束、霓虹、乐器或特色道具），"
        "请务必在该分镜的 scene_props 数组里写明中文 name、精准英文名词 en 与位置 pos（left/right/bg_right/fg_left 等），"
        "系统内置 30+ 透视场景矢量与 450+ 开源矢量素材库会自动精准绘制；若为极冷门/原创动漫专属道具，可额外附带 2-5 条 0..64 坐标的极简安全 svg 矢量图元（仅用 path/rect/circle/ellipse/polygon/line）。",
        "9. ref_gallery 请给 3–4 张建议摄影师收集的角色例图参考位（覆盖 官方人设图、小红书、B站、抖音 等平台），"
        "每条写清 title、摄影师观察要点 note 与精准搜索词 search_kw（不要编造图片 URL）。",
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
            "scene_props": [{"name": "本镜入画道具名", "en": "english noun", "pos": "left|right|center|bg_right|bg_left|fg_left|fg_right"}],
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


def build_add_set_prompt(plan, req):
    set_idx = len(plan.get("sets") or []) + 1
    count = req.get("shot_count", 5)
    schema = {
        "name": f"第{set_idx}套 · 风格名（服装）",
        "lighting_type": "|".join(LIGHTING_TYPES) + " 之一",
        "lighting_desc": "打光：主光/轮廓光/背景光位置、色温、光比、灯具搭配",
        "duration_min": max(30, count * 10),
        "shots": [{
            "title": "分镜名",
            "shot_size": "|".join(SHOT_SIZES) + " 之一",
            "aspect": "3:4|16:9|9:16|4:3|1:1 之一",
            "focal": "如 35mm / 50mm / 85mm",
            "camera": "机位高度与角度",
            "camera_params": "如 f/2.0 · 1/250s · ISO 200 · 5200K",
            "composition": "构图",
            "pose": "模特姿势（手/腿/头/视线怎么摆）",
            "guide": "现场可直接对模特说的引导词",
            "duration_min": 10,
            "pose_type": "|".join(POSE_TYPES) + " 之一",
            "scene_props": [{"name": "本镜入画道具名", "en": "english noun", "pos": "left|right|center|bg_right|bg_left|fg_left|fg_right"}],
        }],
        "props": [{"name": "仅本套新增的道具名", "category": "必备或加分"}],
    }
    existing_sets = [s.get("name", "") for s in (plan.get("sets") or []) if s.get("name")]
    existing_shots = []
    for s in (plan.get("sets") or []):
        for sh in (s.get("shots") or []):
            if sh.get("title"):
                existing_shots.append(sh["title"])
    existing_props = [p.get("name", "") for p in (plan.get("props") or []) if p.get("name")]
    lines = [
        f"请为已有 cosplay 拍摄方案新增**第 {set_idx} 套**独立造型/风格方案（含打光说明与 {count} 张完整分镜）。",
        "",
        "【已有方案上下文】",
        f"- 方案标题：{plan.get('title') or '未命名'}（作品：{plan.get('work') or '未填'}）",
        f"- 角色：{'、'.join(plan.get('characters') or []) or '未填'}",
        f"- 已有服装：{plan.get('costumes') or '按角色原设'}",
        f"- 场地与布景：{plan.get('location') or '未填'}；{(plan.get('set_desc') or '')[:300]}",
        f"- 已有套系（请与之风格区分）：{'、'.join(existing_sets) if existing_sets else '暂无'}",
        f"- 已有分镜（请勿重复）：{'、'.join(existing_shots[:24]) if existing_shots else '暂无'}",
        f"- 已有道具：{'、'.join(existing_props[:24]) if existing_props else '暂无'}",
        "",
        "【新套系需求】",
        f"- 风格 / 主题：{req.get('style') or '新风格'}",
        f"- 服装 / 造型变化：{req.get('costume') or '沿用或微调当前服装配饰以契合新风格'}",
        f"- 布光与氛围倾向：{req.get('lighting_hint') or '根据风格自动设计'}",
        f"- 生成分镜张数：{count} 张",
    ]
    if req.get("extra"):
        lines.append(f"- 其他要求：{req['extra']}")
    lines += [
        "",
        "【策划要求】",
        "1. 尽量复用已有场地/背景，主要通过换装/配饰、调整灯光色温与光位、变化机位景别来拉开风格反差。",
        f"2. 生成 {count} 张与已有分镜不重复的高质量分镜，涵盖全景/半身/中景/特写等节奏；每张姿势具体可照拍，附现场引导词。",
        "3. lighting_type 从给定枚举中选最贴合的一个：还原柔光=restore，明亮甜美=sweet，暗调彩光夜景=night，"
        "伦勃朗暗调=rembrandt，蝴蝶光人像=butterfly，外景自然光=outdoor，其他=generic。",
        "4. props 仅列本套**额外新增**的实用道具（不要重复已有道具，不需要可返回空数组 []）。",
        "5. 安全红线：如果角色是未成年或学生设定，绝对不得生成任何性感、性化、擦边风格或姿势。",
        "",
        "【输出格式】只返回一个 JSON 对象，不要 markdown 代码块，不要任何解释文字：",
        json.dumps(schema, ensure_ascii=False, indent=1),
    ]
    return "\n".join(lines)


def clean_generated_set(data, plan, req):
    if not isinstance(data, dict):
        raise AIError("模型返回格式不对，请重试一次。", 502, "bad_json")
    chars = plan.get("characters") or []
    default_pose = "duo" if len(chars) > 1 else "single"
    count = req.get("shot_count", 5)
    shots = clean_generated_shots(data.get("shots"), default_pose=default_pose, limit=max(count, 8))
    if not shots:
        raise AIError("模型没有返回有效分镜，请重试一次或换个模型。", 502, "empty_shots")
    lt = data.get("lighting_type")
    set_idx = len(plan.get("sets") or []) + 1
    fallback_name = f"第{set_idx}套 · {req.get('style') or '新风格'}"
    props = []
    raw_props = data.get("props") if isinstance(data.get("props"), list) else []
    for pr in raw_props[:15]:
        if isinstance(pr, dict):
            name = _clean_str(pr.get("name"), 80)
            cat = pr.get("category")
        else:
            name, cat = _clean_str(pr, 80), "必备"
        if name:
            props.append({
                "name": name,
                "category": cat if cat in ("必备", "加分", "妆造", "器材") else "必备",
            })
    return {
        "name": _clean_str(data.get("name"), 80) or fallback_name,
        "lighting_type": lt if lt in LIGHTING_TYPES else "generic",
        "lighting_desc": _clean_str(data.get("lighting_desc")),
        "duration_min": _clean_int(data.get("duration_min"), len(shots) * 10, 5, 480),
        "shots": shots,
        "props": props,
    }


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


def _escape_control_in_strings(s):
    """转义 JSON 字符串字面量内未转义的真实换行/制表符，避免 strict 解析失败。"""
    out = []
    in_str = False
    esc = False
    for ch in s:
        if in_str:
            if esc:
                out.append(ch)
                esc = False
            elif ch == "\\":
                out.append(ch)
                esc = True
            elif ch == '"':
                out.append(ch)
                in_str = False
            elif ch == "\n":
                out.append("\\n")
            elif ch == "\r":
                out.append("\\r")
            elif ch == "\t":
                out.append("\\t")
            else:
                out.append(ch)
        else:
            out.append(ch)
            if ch == '"':
                in_str = True
    return "".join(out)


def _repair_truncated_json(s):
    """当模型因达到输出上限被截断时，回退到最后一个完整字段并自动闭合所有括号。"""
    s = _escape_control_in_strings(s).strip()
    if not s.startswith("{"):
        return None
    # 扫描字符并记录每个完整结束的 JSON 值位置与括号栈
    stack = []
    in_str = False
    esc = False
    for ch in s:
        if in_str:
            if esc:
                esc = False
            elif ch == "\\":
                esc = True
            elif ch == '"':
                in_str = False
        else:
            if ch == '"':
                in_str = True
            elif ch == "{":
                stack.append("}")
            elif ch == "[":
                stack.append("]")
            elif ch in ("}", "]"):
                if stack and stack[-1] == ch:
                    stack.pop()
    # 若在字符串中途被截断，先尝试补引号并移除尾部不完整键值对
    cand = s
    if in_str:
        cand = cand.rstrip("\\") + '"'
    # 最多尝试从后往前剪掉截断的残片，再补全缺失的闭合括号
    for _ in range(12):
        cleaned = re.sub(r",\s*([}\]])", r"\1", cand).rstrip()
        cleaned = re.sub(r'[,:]\s*$', "", cleaned)
        # 重新计算当前未闭合的括号栈
        st = []
        ins = False
        es = False
        for ch in cleaned:
            if ins:
                if es:
                    es = False
                elif ch == "\\":
                    es = True
                elif ch == '"':
                    ins = False
            else:
                if ch == '"':
                    ins = True
                elif ch == "{":
                    st.append("}")
                elif ch == "[":
                    st.append("]")
                elif ch in ("}", "]"):
                    if st and st[-1] == ch:
                        st.pop()
        if ins:
            cleaned = cleaned.rstrip("\\") + '"'
        attempt = cleaned + "".join(reversed(st))
        attempt = re.sub(r",\s*([}\]])", r"\1", attempt)
        try:
            obj = json.loads(attempt, strict=False)
            if isinstance(obj, dict):
                return obj
        except Exception:
            pass
        # 裁掉最后一个逗号/未完成属性后重试
        cut = max(cand.rfind(","), cand.rfind("{"), cand.rfind("["))
        if cut <= 0:
            break
        cand = cand[:cut]
    return None


def _fix_unescaped_inner_quotes(s):
    """修复模型在中文字符串值内偶发输出未转义 ASCII 双引号的情况（如 "在说"交给我"，保持"）。"""
    out = []
    in_str = False
    esc = False
    n = len(s)
    for i, ch in enumerate(s):
        if in_str:
            if esc:
                out.append(ch)
                esc = False
            elif ch == "\\":
                out.append(ch)
                esc = True
            elif ch == '"':
                # 判断是否为真正的 JSON 字符串结束引号：其后（跳过空白）应紧跟 : , } ] 或 EOF
                j = i + 1
                while j < n and s[j] in " \t\r\n":
                    j += 1
                if j >= n or s[j] in (",", "}", "]", ":"):
                    out.append(ch)
                    in_str = False
                else:
                    out.append('\\"')
            else:
                out.append(ch)
        else:
            out.append(ch)
            if ch == '"':
                in_str = True
    return "".join(out)


def _try_parse_dict(sub, dec):
    try:
        obj, _ = dec.raw_decode(sub)
        if isinstance(obj, dict):
            return obj
    except Exception:
        pass
    end = sub.rfind("}")
    if end > 0:
        piece = _escape_control_in_strings(sub[:end + 1])
        piece = re.sub(r",\s*([}\]])", r"\1", piece)
        for cand_str in (piece, _fix_unescaped_inner_quotes(piece)):
            try:
                obj = json.loads(cand_str, strict=False)
                if isinstance(obj, dict):
                    return obj
            except Exception:
                pass
    return None


def extract_json(text, finish_reason="", usage=None):
    raw = str(text or "").lstrip("\ufeff").strip()
    # 移除推理模型偶尔混入正文的 <think>...</think> 思考段
    raw = re.sub(r"<think>[\s\S]*?</think>", "", raw, flags=re.I).strip()

    # 优先提取 markdown ```json ... ``` 代码块（避免正文里误出现的 { } 干扰）
    candidates = []
    for m in re.finditer(r"```(?:json)?\s*([\s\S]*?)```", raw, flags=re.I):
        blk = m.group(1).strip()
        if "{" in blk:
            candidates.append(blk)
    stripped = re.sub(r"^```(?:json)?\s*|\s*```$", "", raw, flags=re.I).strip()
    candidates.append(stripped)

    dec = json.JSONDecoder(strict=False)
    for cand in candidates:
        # 优先定位最外层真正的 JSON 对象起始（通常是 {"key"...）
        m_root = re.search(r'\{\s*"', cand)
        first_pos = m_root.start() if m_root else cand.find("{")
        if first_pos < 0:
            continue
        sub = cand[first_pos:]
        obj = _try_parse_dict(sub, dec)
        if obj is not None:
            return obj
        # 若最外层对象解析失败（例如被 max_tokens 截断），先对外层做截断修复，绝不误取内层子对象
        repaired = _repair_truncated_json(_fix_unescaped_inner_quotes(sub))
        if repaired is not None:
            return repaired
        repaired2 = _repair_truncated_json(sub)
        if repaired2 is not None:
            return repaired2

    usage_tail = ("（本轮已消耗 " + format_usage_brief(usage) + "）") if usage and usage.get("total_tokens") else ""
    if finish_reason in ("length", "max_tokens"):
        raise AIError(
            "模型输出达到最大长度被截断（JSON 未完整闭合），建议减少单次生成的风格/分镜数量，或换输出上限更高的模型。"
            + usage_tail,
            502, "json_truncated")
    if stripped.find("{") < 0:
        raise AIError("模型没有按要求返回 JSON，请重试一次或换个模型。" + usage_tail,
                      502, "bad_json")
    raise AIError("模型返回的 JSON 格式异常（解析失败），请重试一次或换个模型。" + usage_tail,
                  502, "bad_json")


def _clean_http_url(v):
    s = _clean_str(v, 500)
    if not s:
        return ""
    if s.startswith(("https://", "http://")):
        return s
    return ""


def _clean_ref_img(v):
    s = _clean_str(v, 500)
    if not s:
        return ""
    if s.startswith("/uploads/") and ".." not in s and "/" not in s[len("/uploads/"):]:
        return s
    if s.startswith(("https://", "http://")):
        return s
    return ""


def clean_ref_gallery(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = []
    if not isinstance(raw, list):
        return []
    out = []
    for i, it in enumerate(raw[:8]):
        if not isinstance(it, dict):
            continue
        plat = _clean_str(it.get("platform"), 20)
        if plat not in REF_PLATFORMS:
            plat = "其他"
        title = _clean_str(it.get("title"), 80)
        note = _clean_str(it.get("note"), 260)
        img = _clean_ref_img(it.get("image"))
        src = _clean_http_url(it.get("source_url"))
        kw = _clean_str(it.get("search_kw"), 80)
        if not (title or img or src or note):
            continue
        out.append({
            "id": _clean_str(it.get("id"), 24) or f"rg_{i + 1}",
            "platform": plat,
            "title": title or f"{plat}参考图 {i + 1}",
            "note": note,
            "image": img,
            "source_url": src,
            "search_kw": kw,
        })
    return out


def default_ref_gallery(work, characters):
    kw_base = " ".join(x for x in [work, " ".join((characters or [])[:2])] if x).strip() or "角色"
    return [
        {
            "id": "rg_1", "platform": "官方人设图",
            "title": "官方立绘 / 三视图与服装细节",
            "note": "核对服装结构、配饰左右位置、发色与鞋袜细节",
            "image": "", "source_url": "", "search_kw": f"{kw_base} 官方立绘 人设图",
        },
        {
            "id": "rg_2", "platform": "小红书",
            "title": "小红书高赞正片构图与布光参考",
            "note": "参考同角色热门成片的色调、景别节奏与影棚打光氛围",
            "image": "", "source_url": "", "search_kw": f"{kw_base} cos 正片",
        },
        {
            "id": "rg_3", "platform": "B站",
            "title": "B站角色实机 / PV 标志动作与眼神",
            "note": "观察角色经典起手动作、微表情与镜头仰俯角度",
            "image": "", "source_url": "", "search_kw": f"{kw_base} cos 摄影",
        },
        {
            "id": "rg_4", "platform": "抖音",
            "title": "抖音角色变装 / 氛围神态参考",
            "note": "观察动态甩发、转身回眸与特写互动情绪",
            "image": "", "source_url": "", "search_kw": f"{kw_base} cos",
        },
    ]


_SVG_ALLOWED_TAGS = {"path", "rect", "circle", "ellipse", "polygon", "polyline", "line", "g"}
_SVG_ALLOWED_ATTRS = {
    "d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r",
    "x1", "y1", "x2", "y2", "points", "fill", "stroke", "stroke-width",
    "stroke-linecap", "stroke-linejoin", "stroke-dasharray",
    "opacity", "fill-opacity", "stroke-opacity", "transform",
}


def sanitize_prop_svg(raw):
    """严格白名单清洗 AI 提供的 0..64 极简内联矢量图元，拦截任意脚本/外链/事件处理器。"""
    s = str(raw or "").strip()
    if not s or "<" not in s or len(s) > 1200:
        return ""
    low = s.lower()
    if any(bad in low for bad in ("<script", "<foreignobject", "<iframe", "<image", "<use", "<style", "javascript:", "data:", "url(", "expression(", "href")):
        return ""
    s = re.sub(r"^\s*<svg\b[^>]*>|</svg>\s*$", "", s, flags=re.I).strip()
    out_parts = []
    for m in re.finditer(r"<(/?)([a-zA-Z][a-zA-Z0-9:-]*)([^<>]*?)(/?)>", s):
        closing, tag, attrs_raw, self_close = m.group(1), m.group(2).lower(), m.group(3), m.group(4)
        if tag not in _SVG_ALLOWED_TAGS:
            return ""
        if closing:
            out_parts.append(f"</{tag}>")
            continue
        clean_attrs = []
        for am in re.finditer(r'([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|\'([^\']*)\')', attrs_raw):
            k = am.group(1).lower()
            v = (am.group(2) if am.group(2) is not None else am.group(3)).strip()
            if k not in _SVG_ALLOWED_ATTRS or k.startswith("on"):
                continue
            vlow = v.lower()
            if any(bad in vlow for bad in ("javascript:", "url(", "expression(", "<", ">", '"')):
                continue
            if k == "transform" and not re.match(r"^[a-zA-Z0-9\s.,()+-]+$", v):
                continue
            clean_attrs.append(f'{k}="{v}"')
        attr_str = (" " + " ".join(clean_attrs)) if clean_attrs else ""
        out_parts.append(f"<{tag}{attr_str}{self_close}>")
    result = "".join(out_parts).strip()
    return result[:600] if len(out_parts) >= 1 and len(result) <= 600 else ""


def clean_scene_props(raw):
    if isinstance(raw, str):
        try:
            raw = json.loads(raw)
        except Exception:
            raw = [x.strip() for x in re.split(r"[,，、\n]", raw) if x.strip()]
    if not isinstance(raw, list):
        return []
    valid_pos = {"left", "right", "center", "bg_right", "bg_left", "bg_top", "fg_left", "fg_right"}
    out = []
    seen = set()
    for it in raw[:6]:
        en = ""
        svg = ""
        if isinstance(it, str):
            name, pos = _clean_str(it, 30), ""
        elif isinstance(it, dict):
            name = _clean_str(it.get("name"), 30)
            pos = _clean_str(it.get("pos"), 16)
            en_raw = _clean_str(it.get("en"), 40)
            en = re.sub(r"[^a-zA-Z0-9\s-]", "", en_raw).strip()
            svg = sanitize_prop_svg(it.get("svg"))
        else:
            continue
        if not name or name in seen:
            continue
        seen.add(name)
        item = {"name": name}
        if pos in valid_pos:
            item["pos"] = pos
        if en:
            item["en"] = en
        if svg:
            item["svg"] = svg
        out.append(item)
    return out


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
            "scene_props": clean_scene_props(sh.get("scene_props")),
        })
    return shots


def clean_generated_plan(data, form):
    characters = _clean_list(data.get("characters")) or list(form.get("characters") or [])
    title = _clean_str(data.get("title"), 120) or (
        " & ".join(characters) + " · 拍摄方案" if characters else "AI 生成拍摄方案")
    default_pose = "duo" if len(characters) > 1 else "single"
    sets = []
    raw_sets = data.get("sets") if isinstance(data.get("sets"), list) else []
    for s in raw_sets[:8]:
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
            st = _clean_str(pr.get("style_tag") or pr.get("style"), 60)
        else:
            name, cat, st = _clean_str(pr, 80), "必备", ""
        if name:
            props.append({
                "name": name,
                "category": cat if cat in ("必备", "加分", "妆造", "器材") else "必备",
                "style_tag": "" if st in ("", "通用", "全部") else st,
            })
    work_val = _clean_str(data.get("work"), 120) or _clean_str(form.get("work"), 120)
    ref_gallery = clean_ref_gallery(data.get("ref_gallery"))
    if not ref_gallery:
        ref_gallery = default_ref_gallery(work_val, characters)
    return {
        "title": title,
        "work": work_val,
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
        "ref_gallery": ref_gallery,
        "sets": sets,
        "props": props,
    }

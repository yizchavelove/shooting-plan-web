"use strict";

const $ = s => document.querySelector(s);
const $$ = s => [...document.querySelectorAll(s)];
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => (
  { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
));

let me = null;
let plans = [];
let characters = [];
let statuses = ["筹备中", "已拍", "已出图", "搁置"];
let stats = { plan_count: 0, prep_count: 0, shot_total: 0, shot_done: 0 };
let curPlan = null;
let readonlyMode = false;
let filter = { q: "", character: "", status: "" };
let shotViewPref = {}; // shotId -> "svg" | "img"

const POSE_OPTS = [
  ["duo", "双人站立"], ["single", "单人"], ["stand", "对称站立/敬礼"],
  ["reach", "伸手递物"], ["desk", "桌边互动"], ["walkaway", "背影走远"],
  ["walk_toward", "迎面走向镜头"], ["vault", "跳箱/高台"], ["jump", "跳跃动态"],
  ["stretch", "拉伸互动"], ["sit", "坐姿/座椅"], ["sit_bed", "坐床沿"],
  ["lie_bed", "俯拍/仰躺床面"], ["touch_curtain", "窗边撩帘"], ["cheer", "举手庆祝"],
  ["signal", "信号灯/地标"], ["run", "奔跑跟拍"], ["sleep", "趴桌/夜班"], ["backtoback", "背靠背"],
];
const LIGHTING_OPTS = [
  ["restore", "经典影棚柔光"], ["sweet", "日系高调通透"],
  ["night", "暗调彩光/赛博"], ["rembrandt", "伦勃朗戏剧暗调"],
  ["butterfly", "蝴蝶光人像"], ["outdoor", "外景自然光+反光板"],
  ["generic", "通用三点布光"],
];
const SHOT_SIZE_OPTS = ["", "全景", "全身", "中景", "半身", "近景", "特写"];
const ASPECT_OPTS = ["3:4", "4:3", "16:9", "9:16", "1:1"];
const REF_PLATFORMS = ["官方人设图", "小红书", "抖音", "B站", "微博", "Pinterest", "其他"];

function refPlatformClass(plat) {
  return {
    "小红书": "p-xhs", "抖音": "p-dy", "B站": "p-bili",
    "官方人设图": "p-off", "微博": "p-wb", "Pinterest": "p-pin",
  }[plat] || "";
}

function refPlatformSearchUrl(plat, kw) {
  const q = encodeURIComponent(String(kw || "").trim() || "cosplay");
  switch (plat) {
    case "小红书": return `https://www.xiaohongshu.com/search_result?keyword=${q}&source=web_search_result_notes`;
    case "抖音": return `https://www.douyin.com/search/${q}`;
    case "B站": return `https://search.bilibili.com/all?keyword=${q}`;
    case "微博": return `https://s.weibo.com/weibo?q=${q}`;
    case "Pinterest": return `https://www.pinterest.com/search/pins/?q=${q}`;
    case "官方人设图": return `https://www.bing.com/images/search?q=${q}`;
    default: return `https://www.bing.com/images/search?q=${q}`;
  }
}

function defaultRefSlotsForPlan(p) {
  const base = [p.work, ...(p.characters || []).slice(0, 2)].filter(Boolean).join(" ").trim() || p.title || "角色";
  return [
    { id: "rg_1", platform: "官方人设图", title: "官方立绘 / 三视图与服装细节", note: "核对服装结构、配饰左右位置、发色与鞋袜细节", image: "", source_url: "", search_kw: `${base} 官方立绘 人设图` },
    { id: "rg_2", platform: "小红书", title: "小红书高赞正片构图与布光参考", note: "参考同角色热门成片的色调、景别节奏与影棚打光", image: "", source_url: "", search_kw: `${base} cos 正片` },
    { id: "rg_3", platform: "B站", title: "B站角色实机 / PV 标志动作与眼神", note: "观察角色经典起手动作、微表情与镜头仰俯角度", image: "", source_url: "", search_kw: `${base} cos 摄影` },
    { id: "rg_4", platform: "抖音", title: "抖音角色变装 / 动态神态参考", note: "观察动态甩发、转身回眸与特写互动情绪", image: "", source_url: "", search_kw: `${base} cos` },
  ];
}

/* ---------- 通用工具：Toast、API、主题、图片压缩 ---------- */
function toast(msg, isErr = false, durationMs = 0) {
  const box = $("#toasts");
  const el = document.createElement("div");
  el.className = "toast" + (isErr ? " err" : "");
  el.textContent = msg;
  box.appendChild(el);
  const wait = durationMs || (String(msg).length > 36 ? 5500 : 2800);
  setTimeout(() => {
    el.style.opacity = "0";
    el.style.transition = "opacity .25s ease";
    setTimeout(() => el.remove(), 260);
  }, wait);
}

let lastAiUsage = null; // { planId, action, usage }
function formatAiUsageShort(u) {
  if (!u || !u.total_tokens) return "";
  const tot = Number(u.total_tokens).toLocaleString();
  const inp = Number(u.input_tokens || 0).toLocaleString();
  const out = Number(u.output_tokens || 0).toLocaleString();
  const reason = u.reasoning_tokens ? `，含思考 ${Number(u.reasoning_tokens).toLocaleString()}` : "";
  const cost = u.cost_text ? ` · 费用 ${u.cost_text}` : "";
  const sec = u.elapsed_ms ? ` · ${(u.elapsed_ms / 1000).toFixed(1)}s` : "";
  const calls = (u.calls && u.calls > 1) ? ` · 自动补全共 ${u.calls} 次调用` : "";
  return `共 ${tot} tokens（输入 ${inp} / 输出 ${out}${reason}）${cost}${sec}${calls}`;
}

async function api(method, path, body) {
  const opts = { method, headers: {} };
  if (body !== undefined) {
    opts.headers["Content-Type"] = "application/json";
    opts.body = JSON.stringify(body);
  }
  const r = await fetch(path, opts);
  const d = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(d.error || ("请求失败 " + r.status));
    e.code = d.code;
    e.status = r.status;
    throw e;
  }
  return d;
}

function initTheme() {
  const saved = localStorage.getItem("spw_theme");
  const preferDark = window.matchMedia && window.matchMedia("(prefers-color-scheme: dark)").matches;
  const theme = saved || (preferDark ? "dark" : "light");
  applyTheme(theme);
}
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  localStorage.setItem("spw_theme", t);
  const btn = $("#themeBtn");
  if (btn) btn.textContent = t === "dark" ? "☀️" : "🌙";
}

function openLightbox(src) {
  const lb = $("#lightbox");
  lb.innerHTML = `<img src="${esc(src)}" alt="参考图预览">`;
  lb.style.display = "flex";
}
$("#lightbox").addEventListener("click", () => {
  $("#lightbox").style.display = "none";
  $("#lightbox").innerHTML = "";
});

function compressImageFile(file, maxSide = 1280, quality = 0.82) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("不支持的图片格式"));
      img.onload = () => {
        let w = img.width, h = img.height;
        if (Math.max(w, h) > maxSide) {
          const ratio = maxSide / Math.max(w, h);
          w = Math.round(w * ratio);
          h = Math.round(h * ratio);
        }
        const cv = document.createElement("canvas");
        cv.width = w;
        cv.height = h;
        const ctx = cv.getContext("2d");
        ctx.drawImage(img, 0, 0, w, h);
        resolve(cv.toDataURL("image/jpeg", quality));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(file);
  });
}

function statusClass(st) {
  if (st === "已拍" || st === "已出图") return "tag status-done";
  if (st === "搁置") return "tag status-hold";
  return "tag status";
}

function showNavButtons(loggedIn) {
  const disp = loggedIn && !readonlyMode ? "" : "none";
  $("#who").style.display = disp;
  $("#logoutBtn").style.display = disp;
  $("#exportBtn").style.display = disp;
  $("#aiBtn").style.display = disp;
  $("#apiBtn").style.display = disp;
  if (loggedIn && me) $("#who").textContent = "👤 " + me.username;
}

/* ---------- 模态框（支持子弹窗关闭后自动返回上一弹窗） ---------- */
let modalOnClose = null;
function showModal(html, wide = false, onClose = null) {
  modalOnClose = typeof onClose === "function" ? onClose : null;
  $("#modal").innerHTML = `<div class="modal-bg"><div class="modal ${wide ? "wide" : ""}">${html}</div></div>`;
  const bg = $(".modal-bg");
  let bgDownTarget = null;
  bg.addEventListener("pointerdown", e => { bgDownTarget = e.target; });
  bg.addEventListener("click", e => {
    if (e.target === bg && bgDownTarget === bg) closeModal();
    bgDownTarget = null;
  });
  $$("#modal [data-close-modal]").forEach(b => b.addEventListener("click", () => closeModal()));
}
function closeModal(skipCallback = false) {
  const cb = modalOnClose;
  modalOnClose = null;
  $("#modal").innerHTML = "";
  if (!skipCallback && typeof cb === "function") cb();
}

const field = (label, id, val, ta, placeholder = "") => `<label for="${id}">${label}</label>` + (
  ta
    ? `<textarea id="${id}" placeholder="${esc(placeholder)}">${esc(val || "")}</textarea>`
    : `<input id="${id}" value="${esc(val || "")}" placeholder="${esc(placeholder)}">`
);

/* ---------- 登录与注册 ---------- */
function renderAuth(mode = "login") {
  showNavButtons(false);
  $("#app").innerHTML = `
  <div class="auth-wrap">
    <div class="auth-hero">
      <h2>🎬 专为角色拍摄打造的策划工作台</h2>
      <p style="opacity:.88;font-size:14px">融合分镜脚本、可拖拽 2D 布景/灯位图、参考图情绪板、团队只读分享与手机现场防熄屏提词。</p>
      <ul class="auth-features">
        <li><b>🗺 交互式 2D 布景 &amp; 灯位图</b>：直接拖拽柔光箱、闪光灯、RGB 管灯与机位，内置 6 套经典人像布光预设。</li>
        <li><b>📱 现场模式 Pro</b>：逐镜大字提词、引导词高亮、防熄屏常亮、实时计时与一键查看灯位图。</li>
        <li><b>✨ BYOK AI 方案策划</b>：支持 Gemini / DeepSeek / 硅基流动 / 百炼 / Kimi / OpenAI 兼容接口，Key 加密存库。</li>
        <li><b>🔗 一键通告单 &amp; 分享</b>：生成只读链接发给 Coser/妆娘，或一键导出 A4 矢量拍摄方案 PDF。</li>
      </ul>
    </div>
    <div class="card auth-card">
      <h2>${mode === "login" ? "登录账号" : "注册新账号"}</h2>
      <p class="muted">每个账号的数据完全隔离存储。${mode === "register" ? "注册后可一键加载示例模板快速体验。" : ""}</p>
      <label for="au">用户名</label>
      <input id="au" autocomplete="username" placeholder="输入用户名（2–40 位）">
      <label for="ap">密码${mode === "register" ? "（至少 8 位）" : ""}</label>
      <input id="ap" type="password" autocomplete="${mode === "login" ? "current-password" : "new-password"}" placeholder="输入密码">
      <div class="err" id="ae"></div>
      <button class="primary" style="width:100%;padding:11px;margin-top:6px" id="ago" type="button">
        ${mode === "login" ? "登录进入" : "注册并进入"}
      </button>
      <p class="muted" style="text-align:center;margin-top:12px">
        ${mode === "login" ? '还没有账号？<a href="#" id="aswitch">立即注册</a>' : '已有账号？<a href="#" id="aswitch">返回登录</a>'}
      </p>
    </div>
  </div>`;

  $("#aswitch").addEventListener("click", e => {
    e.preventDefault();
    renderAuth(mode === "login" ? "register" : "login");
  });
  const submit = async () => {
    const btn = $("#ago");
    btn.disabled = true;
    $("#ae").textContent = "";
    try {
      const d = await api("POST", mode === "login" ? "/api/login" : "/api/register", {
        username: $("#au").value.trim(),
        password: $("#ap").value,
      });
      me = d.user;
      toast(mode === "login" ? `欢迎回来，${me.username}` : "注册成功！");
      await loadPlans();
    } catch (e) {
      $("#ae").textContent = e.message;
      btn.disabled = false;
    }
  };
  $("#ago").addEventListener("click", submit);
  $("#ap").addEventListener("keydown", e => { if (e.key === "Enter") submit(); });
}

/* ---------- 方案列表仪表盘 ---------- */
async function loadPlans() {
  readonlyMode = false;
  curPlan = null;
  const qs = new URLSearchParams(filter).toString();
  const d = await api("GET", "/api/plans?" + qs);
  plans = d.plans;
  characters = d.characters;
  statuses = d.statuses;
  stats = d.stats || stats;
  renderList();
}

function renderList() {
  showNavButtons(true);
  const pctAll = stats.shot_total ? Math.round(stats.shot_done / stats.shot_total * 100) : 0;
  const chips = ["", ...characters].map(c =>
    `<button class="chip ${filter.character === c ? "on" : ""}" type="button" data-char="${esc(c)}">${c ? esc(c) : "全部角色"}</button>`
  ).join("");

  $("#app").innerHTML = `
  <div class="kpi-bar">
    <div class="kpi"><div class="kl">方案总数</div><div class="kv-num">${stats.plan_count}</div></div>
    <div class="kpi"><div class="kl">筹备中</div><div class="kv-num">${stats.prep_count}</div></div>
    <div class="kpi"><div class="kl">已拍分镜</div><div class="kv-num">${stats.shot_done} / ${stats.shot_total}</div></div>
    <div class="kpi"><div class="kl">整体完成度</div><div class="kv-num">${pctAll}%</div></div>
  </div>

  <div class="filters">
    <input id="fq" placeholder="搜索标题 / 作品 / 角色 / 场地 / 标签…" value="${esc(filter.q)}" style="flex:1;min-width:190px">
    <select id="fstatus">
      <option value="">全部状态</option>
      ${statuses.map(s => `<option value="${esc(s)}" ${filter.status === s ? "selected" : ""}>${esc(s)}</option>`).join("")}
    </select>
    <button class="mint" id="aiGen2" type="button">✨ AI 生成方案</button>
    <button class="primary" id="newPlan" type="button">＋ 新建方案</button>
    <button id="seedBtn" type="button" title="加载一份完整的碧蓝档案示例方案模板用于参考">📘 加载示例模板</button>
  </div>
  ${characters.length ? `<div class="filters"><span class="muted">按角色筛选：</span>${chips}</div>` : ""}

  ${plans.length ? `<div class="grid">${plans.map(p => {
    const pct = p.shot_total ? Math.round(p.shot_done / p.shot_total * 100) : 0;
    return `<div class="card plan-card" data-plan-id="${p.id}">
      <div class="row">
        <b style="font-size:16.5px;flex:1">${esc(p.title)}</b>
        <span class="${statusClass(p.status)}">${esc(p.status)}</span>
      </div>
      <div class="muted">
        ${esc(p.work || "未填作品")}${p.costumes ? " · " + esc(p.costumes) : ""}
      </div>
      ${(p.shoot_date || p.location) ? `<div class="muted">📅 ${esc(p.shoot_date || "待定日期")}${p.location ? " · 📍 " + esc(p.location) : ""}</div>` : ""}
      <div>
        ${p.characters.map(c => `<span class="tag char">${esc(c)}</span>`).join("")}
        ${p.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}
        ${p.share_token ? '<span class="tag meta">🔗 已分享</span>' : ""}
      </div>
      <div class="row muted" style="font-size:12.5px;margin-top:auto">
        <span>🎬 ${p.set_count || 0} 套 · 分镜 ${p.shot_done}/${p.shot_total}</span>
        <span class="sp"></span>
        <span>🎒 道具 ${p.prop_done || 0}/${p.prop_total || 0}</span>
        ${p.total_min ? `<span>⏱ ~${p.total_min}m</span>` : ""}
      </div>
      <div class="progress"><i style="width:${pct}%"></i></div>
    </div>`;
  }).join("")}</div>` : `
  <div class="card empty-state">
    <div class="big-ico">🎞️</div>
    <h3 style="justify-content:center;margin:4px 0">还没有符合条件的拍摄方案</h3>
    <p class="muted">你可以直接新建空白方案、用 AI 一键策划，或先加载内置示例模板体验全部功能。</p>
    <div class="row" style="justify-content:center;margin-top:14px">
      <button class="mint" id="emptyAi" type="button">✨ AI 生成方案</button>
      <button class="primary" id="emptyNew" type="button">＋ 新建方案</button>
      <button id="emptySeed" type="button">📘 加载示例模板</button>
    </div>
  </div>`}`;

  $("#fq").addEventListener("input", e => {
    filter.q = e.target.value;
    clearTimeout(window._searchT);
    window._searchT = setTimeout(loadPlans, 280);
  });
  $("#fstatus").addEventListener("change", e => { filter.status = e.target.value; loadPlans(); });
  $$("[data-char]").forEach(b => b.addEventListener("click", () => {
    filter.character = b.dataset.char;
    loadPlans();
  }));
  $$(".plan-card").forEach(c => c.addEventListener("click", () => openPlan(+c.dataset.planId)));
  $("#newPlan").addEventListener("click", () => planForm(null));
  $("#aiGen2").addEventListener("click", () => aiGenerateForm());
  syncAiJobUI();
  const doSeed = async () => {
    try {
      const d = await api("POST", "/api/plans/seed");
      toast("已加载示例方案模板！");
      curPlan = d.plan;
      renderDetail();
    } catch (e) { toast(e.message, true); }
  };
  $("#seedBtn").addEventListener("click", doSeed);
  if ($("#emptyAi")) $("#emptyAi").addEventListener("click", () => aiGenerateForm());
  if ($("#emptyNew")) $("#emptyNew").addEventListener("click", () => planForm(null));
  if ($("#emptySeed")) $("#emptySeed").addEventListener("click", doSeed);
}

/* ---------- 方案详情 ---------- */
const propFilterState = {};
const activeSetByPlan = {}; // planId -> setId | "__all__"

function getActiveSetSelection(plan) {
  const sets = (plan && plan.sets) || [];
  if (!sets.length) return "__all__";
  const k = String(plan.id);
  const saved = activeSetByPlan[k];
  if (saved === "__all__") return "__all__";
  if (saved && sets.some(s => s.id === saved)) return saved;
  activeSetByPlan[k] = sets[0].id;
  return sets[0].id;
}

function getPropFilter(planId) {
  const k = String(planId);
  if (!propFilterState[k]) propFilterState[k] = { style: "__all__", includeCommon: false };
  return propFilterState[k];
}

function shortStyleTitle(name) {
  const s = String(name || "").trim();
  return s.length > 18 ? s.slice(0, 17) + "…" : s;
}

function setTabLabel(s, idx) {
  const raw = String((s && s.name) || "").trim();
  if (!raw) return `第${idx + 1}套`;
  if (/^第[一二三四五六七八九十百\d]+套/.test(raw)) return shortStyleTitle(raw);
  return shortStyleTitle(`第${idx + 1}套 · ${raw}`);
}

function scrollToSetTop() {
  const bar = $("#setTabsBar");
  const card = $("[data-set-card]");
  const topbarH = ($(".topbar") && $(".topbar").offsetHeight) || 68;
  const barH = (bar && getComputedStyle(bar).position === "sticky") ? (bar.offsetHeight + 12) : 12;
  const anchor = card || bar;
  if (!anchor) return;
  const rect = anchor.getBoundingClientRect();
  const safeTop = topbarH + barH + 4;
  if (rect.top < safeTop - 16 || rect.top > window.innerHeight * 0.75) {
    window.scrollTo({ top: Math.max(0, window.scrollY + rect.top - safeTop), behavior: "smooth" });
  }
}

function propStyleBuckets(plan) {
  const setNames = (plan.sets || []).map(s => s.name).filter(Boolean);
  const resolve = pr => {
    const raw = String(pr.style_tag || "").trim();
    if (!raw || raw === "通用" || raw === "全部") return "通用";
    if (setNames.includes(raw)) return raw;
    const hit = setNames.find(sn => {
      if (sn.includes(raw)) return true;
      const core = sn.replace(/^第[一二三四五六七八九十\d]+套\s*[·・:：\-]\s*/, "").split(/[（(]/)[0].trim();
      return core.length >= 2 && raw.includes(core);
    });
    return hit || raw;
  };
  const extras = [];
  (plan.props || []).forEach(pr => {
    const b = resolve(pr);
    if (b !== "通用" && !setNames.includes(b) && !extras.includes(b)) extras.push(b);
  });
  const styles = [...setNames, ...extras];
  const counts = { __all__: (plan.props || []).length, 通用: 0 };
  styles.forEach(st => { counts[st] = 0; });
  (plan.props || []).forEach(pr => {
    const b = resolve(pr);
    counts[b] = (counts[b] || 0) + 1;
  });
  return { styles, counts, resolve };
}
async function openPlan(id) {
  const d = await api("GET", "/api/plans/" + id);
  curPlan = d.plan;
  renderDetail();
}

function findShot(id) {
  for (const s of curPlan.sets) {
    const f = s.shots.find(x => x.id === id);
    if (f) return f;
  }
  return (curPlan.loose_shots || []).find(x => x.id === id);
}

function shotCard(sh, idx, totalInSet, setId) {
  const hasImg = !!sh.ref_image;
  const mode = hasImg ? (shotViewPref[sh.id] || "img") : "svg";
  const mediaHtml = mode === "img" && hasImg
    ? `<img class="shot-ref-img" src="${esc(sh.ref_image)}" alt="${esc(sh.title)}" data-zoom="${esc(sh.ref_image)}">`
    : Diagrams.storyboardSVG(sh, curPlan);

  return `<div class="shot ${sh.done ? "done" : ""}" data-shot-card="${sh.id}">
    <div class="shot-head">
      <span class="shot-num">#${String(idx + 1).padStart(2, "0")}</span>
      <h4>${sh.done ? "✅ " : ""}${esc(sh.title)}</h4>
      ${sh.duration_min ? `<span class="tag meta">⏱ ${sh.duration_min}m</span>` : ""}
    </div>
    <div class="shot-media">
      ${mediaHtml}
      ${hasImg ? `<button class="media-toggle no-print" type="button" data-toggle-media="${sh.id}">${mode === "img" ? "📐 看示意图" : "🖼 看参考图"}</button>` : ""}
    </div>
    <div class="shot-badges">
      ${sh.shot_size ? `<span class="tag char">${esc(sh.shot_size)}</span>` : ""}
      ${sh.focal ? `<span class="tag meta">🔭 ${esc(sh.focal)}</span>` : ""}
      ${sh.aspect ? `<span class="tag meta">📐 ${esc(sh.aspect)}</span>` : ""}
      ${sh.camera_params ? `<span class="tag meta">⚙️ ${esc(sh.camera_params)}</span>` : ""}
    </div>
    <div class="kv">
      ${sh.camera ? `<b>机位</b> ${esc(sh.camera)}<br>` : ""}
      ${sh.composition ? `<b>构图</b> ${esc(sh.composition)}<br>` : ""}
      ${sh.pose ? `<b>姿势</b> ${esc(sh.pose)}` : ""}
    </div>
    ${sh.guide ? `<div class="guide">🎤 引导词：「${esc(sh.guide)}」</div>` : ""}
    ${readonlyMode ? "" : `<div class="shot-actions no-print">
      <button class="sm ${sh.done ? "" : "mint"}" type="button" data-shot-done="${sh.id}">${sh.done ? "取消已拍" : "✓ 拍完"}</button>
      <button class="sm" type="button" data-shot-edit="${sh.id}">编辑</button>
      <button class="sm" type="button" data-shot-dup="${sh.id}" title="复制分镜">复制</button>
      ${setId !== null ? `
        <button class="sm" type="button" data-shot-move="up" data-shot-id="${sh.id}" data-set-id="${setId}" ${idx === 0 ? "disabled" : ""} title="上移">↑</button>
        <button class="sm" type="button" data-shot-move="down" data-shot-id="${sh.id}" data-set-id="${setId}" ${idx === totalInSet - 1 ? "disabled" : ""} title="下移">↓</button>
      ` : ""}
      <span class="sp"></span>
      <button class="sm danger" type="button" data-shot-del="${sh.id}">删</button>
    </div>`}
  </div>`;
}

function renderDetail() {
  showNavButtons(!!me);
  const p = curPlan;
  const setDiag = Diagrams.parseDiagram(p.diagram_json, () => Diagrams.defaultSetDiagram(p));
  const pct = p.shot_total ? Math.round(p.shot_done / p.shot_total * 100) : 0;
  const sec = (t, body) => body ? `<h3>${t}</h3><pre class="wrap">${esc(body)}</pre>` : "";

  const hasMeta = p.shoot_date || p.location || p.call_time || p.crew || p.budget;

  $("#app").innerHTML = `
  ${(!readonlyMode && lastAiUsage && lastAiUsage.planId === p.id && lastAiUsage.usage) ? `<div class="share-banner no-print" id="aiUsageBar" style="background:linear-gradient(90deg,rgba(47,125,87,.12),rgba(46,109,164,.10));border-color:rgba(47,125,87,.35)">
    <span>📊 <b>本轮 AI 消耗</b>（${esc(lastAiUsage.action)} · ${esc(lastAiUsage.usage.model || "")}）：${esc(formatAiUsageShort(lastAiUsage.usage) || "接口未返回 token 用量")}</span>
    <span class="sp"></span>
    <button class="sm" id="closeAiUsageBar" type="button">知道了</button>
  </div>` : ""}
  ${readonlyMode ? `<div class="share-banner no-print">
    <span>🔗 <b>只读分享视图</b>（模特 / 妆娘 / 团队协作用）— 可直接进入手机现场模式或导出方案 PDF</span>
    <span class="sp"></span>
    <button class="mint sm" id="osBtnTop" type="button">📱 现场模式</button>
    <button class="sm" id="printTop" type="button">📄 导出 PDF</button>
  </div>` : `
  <div class="row no-print" style="margin-bottom:12px">
    <button id="back" type="button">← 返回列表</button>
    <span class="sp"></span>
    <button class="mint" id="onsiteBtn" type="button">📱 现场模式 Pro</button>
    <button id="printBtn" type="button">📄 导出 PDF</button>
    <button id="shareBtn" type="button">${p.share_token ? "🔗 管理分享" : "🔗 分享给团队"}</button>
    <button id="dupPlan" type="button">📋 复制方案</button>
    <button id="editPlan" type="button">✏️ 编辑方案</button>
    <button class="danger" id="delPlan" type="button">删除</button>
  </div>`}

  <div class="card">
    <div class="row">
      <h2 style="flex:1">${esc(p.title)}</h2>
      <span class="${statusClass(p.status)}">${esc(p.status)}</span>
    </div>
    <p class="muted" style="margin:4px 0 8px">${esc(p.work || "未填作品")}${p.costumes ? " · " + esc(p.costumes) : ""}</p>
    <div>
      ${p.characters.map(c => `<span class="tag char">👤 ${esc(c)}</span>`).join("")}
      ${p.tags.map(t => `<span class="tag">${esc(t)}</span>`).join("")}
      <span class="tag meta">🎬 分镜 ${p.shot_done}/${p.shot_total} (${pct}%)</span>
      ${p.total_min ? `<span class="tag meta">⏱ 预计总耗时 ${p.total_min} 分钟</span>` : ""}
    </div>
    <div class="progress" style="margin-top:10px"><i style="width:${pct}%"></i></div>

    ${hasMeta ? `<div class="callsheet-meta">
      ${p.shoot_date ? `<div class="cs-item"><div class="cs-k">📅 拍摄日期</div><div class="cs-v">${esc(p.shoot_date)}</div></div>` : ""}
      ${p.call_time ? `<div class="cs-item"><div class="cs-k">⏰ 集合/开拍时间</div><div class="cs-v">${esc(p.call_time)}</div></div>` : ""}
      ${p.location ? `<div class="cs-item"><div class="cs-k">📍 场地 / 影棚</div><div class="cs-v">${esc(p.location)}</div></div>` : ""}
      ${p.crew ? `<div class="cs-item"><div class="cs-k">👥 参与人员</div><div class="cs-v">${esc(p.crew)}</div></div>` : ""}
      ${p.budget ? `<div class="cs-item"><div class="cs-k">💰 预算</div><div class="cs-v">${esc(p.budget)}</div></div>` : ""}
    </div>` : ""}

    ${sec("📋 方案概览", p.overview)}

    ${(() => {
      const refs = Array.isArray(p.ref_gallery) ? p.ref_gallery : [];
      const uploadedCnt = refs.filter(r => r.image).length;
      const baseKw = [p.work, ...(p.characters || []).slice(0, 2)].filter(Boolean).join(" ").trim() || p.title || "角色";
      return `<div style="margin-top:16px">
        <div class="row" style="gap:6px;align-items:center">
          <h3 style="margin:0;flex:1">🖼 角色例图参考 <span class="tag meta">${refs.length ? `已传图 ${uploadedCnt}/${refs.length} 张` : "建议 2–5 张"}</span></h3>
          <a class="sm chip no-print" href="${esc(refPlatformSearchUrl("小红书", baseKw + " cos"))}" target="_blank" rel="noopener" style="text-decoration:none">📕 搜小红书 ↗</a>
          <a class="sm chip no-print" href="${esc(refPlatformSearchUrl("抖音", baseKw + " cos"))}" target="_blank" rel="noopener" style="text-decoration:none">🎵 搜抖音 ↗</a>
          <a class="sm chip no-print" href="${esc(refPlatformSearchUrl("B站", baseKw + " cos"))}" target="_blank" rel="noopener" style="text-decoration:none">📺 搜B站 ↗</a>
          <a class="sm chip no-print" href="${esc(refPlatformSearchUrl("官方人设图", baseKw + " 官方立绘 人设"))}" target="_blank" rel="noopener" style="text-decoration:none">🎨 官方人设 ↗</a>
          ${readonlyMode ? "" : `<button class="sm primary no-print" id="addRefItem" type="button">＋ 添加例图</button>`}
        </div>
        ${refs.length ? `<div class="ref-grid">
          ${refs.map((rg, idx) => {
            const searchHref = rg.source_url || refPlatformSearchUrl(rg.platform, rg.search_kw || `${baseKw} ${rg.platform === "官方人设图" ? "官方立绘" : "cos"}`);
            const pCls = refPlatformClass(rg.platform);
            return `<div class="ref-card">
              <div class="ref-thumb-wrap">
                <span class="ref-plat ${pCls}">${esc(rg.platform)}</span>
                ${rg.image
                  ? `<img src="${esc(rg.image)}" alt="${esc(rg.title)}" data-zoom="${esc(rg.image)}">`
                  : `<div class="ref-empty">
                      <div style="font-size:24px;opacity:.75">${rg.platform === "官方人设图" ? "🎨" : rg.platform === "小红书" ? "📕" : rg.platform === "抖音" ? "🎵" : rg.platform === "B站" ? "📺" : "🖼"}</div>
                      <div class="muted" style="font-size:11.5px">${esc(rg.search_kw || baseKw)}</div>
                      <div class="row" style="justify-content:center;gap:5px">
                        <a class="sm chip" href="${esc(searchHref)}" target="_blank" rel="noopener" style="text-decoration:none">🔍 去${esc(rg.platform)} ↗</a>
                        ${readonlyMode ? "" : `<button class="sm primary" type="button" data-ref-edit="${idx}">📤 传图/粘贴</button>`}
                      </div>
                    </div>`}
              </div>
              <div class="ref-body">
                <div class="ref-title">${esc(rg.title)}</div>
                ${rg.note ? `<div class="ref-note">${esc(rg.note)}</div>` : ""}
                <div class="ref-actions no-print">
                  ${rg.source_url ? `<a class="sm" href="${esc(rg.source_url)}" target="_blank" rel="noopener" style="text-decoration:none">原帖 ↗</a>` : `<a class="sm" href="${esc(searchHref)}" target="_blank" rel="noopener" style="text-decoration:none">找图 ↗</a>`}
                  <span class="sp"></span>
                  ${readonlyMode ? "" : `
                    <button class="sm" type="button" data-ref-move="left" data-ref-idx="${idx}" ${idx === 0 ? "disabled" : ""} title="左移">←</button>
                    <button class="sm" type="button" data-ref-move="right" data-ref-idx="${idx}" ${idx === refs.length - 1 ? "disabled" : ""} title="右移">→</button>
                    <button class="sm" type="button" data-ref-edit="${idx}">${rg.image ? "编辑" : "传图"}</button>
                    <button class="sm danger" type="button" data-ref-del="${idx}">删</button>
                  `}
                </div>
              </div>
            </div>`;
          }).join("")}
        </div>` : `<div class="row" style="margin-top:8px;padding:12px 14px;border-radius:10px;border:1px dashed var(--line);background:var(--card-alt);align-items:center">
          <span class="muted" style="font-size:13px;flex:1">还没有添加角色例图（可收录 2–5 张小红书/抖音/B站/官方人设图，方便摄影师对照观察服装、配饰与神态）。</span>
          ${readonlyMode ? "" : `<button class="sm mint no-print" id="seedRefSlots" type="button">✨ 生成 4 个平台参考槽位</button>`}
        </div>`}
      </div>`;
    })()}

    <h3>🗺 场地与布景俯视图</h3>
    <div class="diagram-box">
      <div class="diagram-bar">
        <span class="muted">动态绑定当前角色 · 支持自由拖拽家具、人物与机位</span>
        <span class="sp"></span>
        <button class="sm" id="dlSetSvg" type="button">⬇ 导出 SVG</button>
        ${readonlyMode ? "" : '<button class="sm primary" id="editSetDiag" type="button">✏️ 交互编辑布景图</button>'}
      </div>
      <div class="diagram">${Diagrams.renderDiagramSVG(setDiag)}</div>
    </div>
    ${p.set_desc ? `<pre class="wrap">${esc(p.set_desc)}</pre>` : ""}
  </div>

  ${(() => {
    const sets = p.sets || [];
    const activeSel = getActiveSetSelection(p);
    const showAll = activeSel === "__all__" || sets.length <= 1;
    const shownSets = showAll ? sets : sets.filter(x => x.id === activeSel);
    const activeIdx = showAll ? -1 : sets.findIndex(x => x.id === activeSel);

    const tabsBar = (sets.length > 0 || !readonlyMode) ? `<div class="set-tabs-bar no-print" id="setTabsBar">
      <div class="set-tabs-list">
        ${sets.map((s, idx) => {
          const sDone = s.shots.filter(x => x.done).length;
          const isAct = !showAll ? (s.id === activeSel) : (sets.length === 1);
          const tabLbl = setTabLabel(s, idx);
          return `<button type="button" class="set-tab ${isAct ? "active" : ""}" data-set-tab="${s.id}" title="${esc(s.name)}">
            <span>${esc(tabLbl)}</span>
            <span class="st-cnt">${sDone}/${s.shots.length}</span>
          </button>`;
        }).join("")}
        ${sets.length >= 2 ? `<button type="button" class="set-tab ${activeSel === "__all__" ? "active" : ""}" data-set-tab="__all__" title="纵向同时展开全部套系">📋 全部展开 (${sets.length})</button>` : ""}
      </div>
      ${readonlyMode ? "" : `<div class="row" style="gap:6px">
        <button class="sm primary" data-add-set type="button">＋ 新增一套</button>
        <button class="sm mint" data-ai-add-set type="button">✨ AI 生成新一套</button>
      </div>`}
    </div>` : "";

    const cardsHtml = shownSets.map(s => {
      const sIdx = sets.findIndex(x => x.id === s.id);
      const lDiag = Diagrams.parseDiagram(s.lighting_json, () => Diagrams.lightingPreset(s.lighting_type, p.characters));
      const sDone = s.shots.filter(x => x.done).length;
      const sMin = s.shots.reduce((a, b) => a + (Number(b.duration_min) || 10), 0);
      const stepNav = (!showAll && sets.length >= 2) ? `
        <button class="sm no-print" type="button" data-set-step="-1" ${activeIdx <= 0 ? "disabled" : ""} title="切换到上一套">← 上一套</button>
        <button class="sm no-print" type="button" data-set-step="1" ${activeIdx >= sets.length - 1 ? "disabled" : ""} title="切换到下一套">下一套 →</button>
      ` : "";
      return `<div class="card" data-set-card="${s.id}">
        <div class="row">
          <h3 style="margin:0;flex:1">${esc(s.name)} <span class="tag meta">${sDone}/${s.shots.length} 镜 · ~${sMin}m</span></h3>
          ${stepNav}
          ${readonlyMode ? "" : `
            <button class="sm" type="button" data-set-move="up" data-set-id="${s.id}" ${sIdx === 0 ? "disabled" : ""} title="套系顺序前移">↑</button>
            <button class="sm" type="button" data-set-move="down" data-set-id="${s.id}" ${sIdx === sets.length - 1 ? "disabled" : ""} title="套系顺序后移">↓</button>
            <button class="sm mint" type="button" data-set-aishots="${s.id}">✨ AI 续写分镜</button>
            <button class="sm primary" type="button" data-shot-add="${s.id}">＋ 加分镜</button>
            <button class="sm" type="button" data-set-edit="${s.id}">编辑这套</button>
            <button class="sm danger" type="button" data-set-del="${s.id}">删这套</button>
          `}
        </div>
        <h3>💡 打光灯位图</h3>
        <div class="diagram-box">
          <div class="diagram-bar">
            <span class="muted">预设：${esc((LIGHTING_OPTS.find(x => x[0] === s.lighting_type) || ["", "通用"])[1])}</span>
            <span class="sp"></span>
            <button class="sm" type="button" data-dl-lsvg="${s.id}">⬇ 导出 SVG</button>
            ${readonlyMode ? "" : `<button class="sm primary" type="button" data-edit-ldiag="${s.id}">✏️ 交互编辑灯位图</button>`}
          </div>
          <div class="diagram">${Diagrams.renderDiagramSVG(lDiag)}</div>
        </div>
        ${s.lighting_desc ? `<pre class="wrap">${esc(s.lighting_desc)}</pre>` : ""}
        <h3>🎞 分镜列表</h3>
        <div class="grid">
          ${s.shots.length ? s.shots.map((sh, i) => shotCard(sh, i, s.shots.length, s.id)).join("") : '<p class="muted">还没有分镜，点「＋ 加分镜」或「✨ AI 续写分镜」。</p>'}
        </div>
        ${(!showAll && sets.length >= 2) ? `<div class="row no-print" style="margin-top:14px;padding-top:10px;border-top:1px dashed var(--line)">
          <button class="sm" type="button" data-set-step="-1" ${activeIdx <= 0 ? "disabled" : ""}>← 上一套${activeIdx > 0 ? "：" + esc(shortStyleTitle(sets[activeIdx - 1].name)) : ""}</button>
          <span class="sp"></span>
          <button class="sm" type="button" data-set-step="1" ${activeIdx >= sets.length - 1 ? "disabled" : ""}>${activeIdx < sets.length - 1 ? "下一套：" + esc(shortStyleTitle(sets[activeIdx + 1].name)) + " →" : "已是最后一套"}</button>
        </div>` : ""}
      </div>`;
    }).join("");

    return tabsBar + cardsHtml;
  })()}

  ${(p.loose_shots && p.loose_shots.length) ? `<div class="card">
    <h3 style="margin-top:0">📌 未分组分镜（${p.loose_shots.length}）</h3>
    <p class="muted">这些分镜暂未归入具体套系，可在「编辑」中指定所属套系。</p>
    <div class="grid">${p.loose_shots.map((sh, i) => shotCard(sh, i, p.loose_shots.length, null)).join("")}</div>
  </div>` : ""}

  ${readonlyMode ? "" : `<div class="row no-print" style="margin-bottom:16px">
    <button class="primary" id="addSet" data-add-set type="button">＋ 新增一套（风格 / 服装）</button>
    <button class="mint" id="aiAddSet" data-ai-add-set type="button">✨ AI 生成新一套</button>
  </div>`}

  <div class="card">
    ${(() => {
      const pf = getPropFilter(p.id);
      const { styles, counts, resolve } = propStyleBuckets(p);
      if (pf.style !== "__all__" && pf.style !== "通用" && !styles.includes(pf.style)) pf.style = "__all__";
      const allProps = p.props || [];
      const visibleProps = allProps.filter(pr => {
        if (pf.style === "__all__") return true;
        const b = resolve(pr);
        if (pf.style === "通用") return b === "通用";
        return b === pf.style || (pf.includeCommon && b === "通用");
      });
      const visDone = visibleProps.filter(x => x.done).length;
      const styleSelectOpts = (curVal) => {
        const opts = ["通用", ...styles];
        return opts.map(st => {
          const val = st === "通用" ? "" : st;
          const sel = (curVal === "通用" ? "" : curVal) === val ? "selected" : "";
          return `<option value="${esc(val)}" ${sel}>${esc(st === "通用" ? "📦 通用" : shortStyleTitle(st))}</option>`;
        }).join("");
      };
      const renderPropRow = (pr) => {
        const b = resolve(pr);
        return `<div class="prop ${pr.done ? "done" : ""}">
          <input type="checkbox" data-prop="${pr.id}" ${pr.done ? "checked" : ""} ${readonlyMode ? "disabled" : ""}>
          <span class="prop-name" style="flex:1">${esc(pr.name)}</span>
          ${readonlyMode
            ? `<span class="tag meta">${esc(b === "通用" ? "通用" : shortStyleTitle(b))}</span>`
            : `<select class="prop-style-sel no-print" data-prop-style="${pr.id}" title="选择所属风格/套系">${styleSelectOpts(b)}</select>`}
          <span class="tag ${pr.category === "必备" ? "status" : ""}">${esc(pr.category)}</span>
          ${readonlyMode ? "" : `<button class="sm danger no-print" type="button" data-prop-del="${pr.id}">删</button>`}
        </div>`;
      };
      let listHtml = "";
      if (!visibleProps.length) {
        listHtml = `<p class="muted">${allProps.length ? "当前风格分类下暂无道具，可在下方直接添加或切换到「全部」。" : "暂无道具记录。"}</p>`;
      } else if (pf.style === "__all__" && styles.length > 0 && visibleProps.some(pr => resolve(pr) !== "通用")) {
        const groupOrder = [...styles, "通用"];
        listHtml = groupOrder.map(g => {
          const items = visibleProps.filter(pr => resolve(pr) === g);
          if (!items.length) return "";
          const gDone = items.filter(x => x.done).length;
          return `<div class="prop-group-hd">
            <span>${g === "通用" ? "📦 通用筹备" : "🎨 " + esc(g)}</span>
            <span class="sp"></span>
            <span>${gDone}/${items.length}</span>
          </div>${items.map(renderPropRow).join("")}`;
        }).join("");
      } else {
        listHtml = visibleProps.map(renderPropRow).join("");
      }
      const defaultAddStyle = (pf.style !== "__all__" && pf.style !== "通用") ? pf.style : "";
      return `
        <div class="row">
          <h3 style="margin:0;flex:1">🎒 道具与筹备清单（${pf.style === "__all__" ? `${p.prop_done || 0}/${p.prop_total || 0}` : `${visDone}/${visibleProps.length} · 总 ${p.prop_total || 0}`}）</h3>
        </div>
        ${(styles.length > 0 || allProps.length > 0) ? `<div class="prop-style-bar no-print">
          <button type="button" class="sm chip ${pf.style === "__all__" ? "on" : ""}" data-prop-filter="__all__">全部 (${counts.__all__})</button>
          <button type="button" class="sm chip ${pf.style === "通用" ? "on" : ""}" data-prop-filter="通用">通用 (${counts["通用"] || 0})</button>
          ${styles.map(st => `<button type="button" class="sm chip ${pf.style === st ? "on" : ""}" data-prop-filter="${esc(st)}" title="${esc(st)}">${esc(shortStyleTitle(st))} (${counts[st] || 0})</button>`).join("")}
          ${(pf.style !== "__all__" && pf.style !== "通用" && (counts["通用"] || 0) > 0)
            ? `<label style="display:inline-flex;gap:4px;align-items:center;font-size:12px;color:var(--muted);margin-left:4px;cursor:pointer"><input type="checkbox" id="propIncCommon" ${pf.includeCommon ? "checked" : ""}>含通用 (${counts["通用"]})</label>`
            : ""}
        </div>` : ""}
        <div style="margin-top:4px">${listHtml}</div>
        ${readonlyMode ? "" : `<div class="row no-print" style="margin-top:12px">
          <input id="newProp" placeholder="输入道具名，回车即可快速添加…" style="flex:1;min-width:160px;padding:8px 11px;border:1px solid var(--line);border-radius:9px;background:var(--card-alt);color:var(--ink)">
          <select id="newPropStyle" title="归属风格/套系" style="max-width:190px;padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--card-alt);color:var(--ink)">
            ${styleSelectOpts(defaultAddStyle || "通用")}
          </select>
          <select id="newPropCat" style="padding:8px 10px;border:1px solid var(--line);border-radius:9px;background:var(--card-alt);color:var(--ink)">
            <option value="必备">必备</option><option value="加分">加分</option><option value="妆造">妆造</option><option value="器材">器材</option>
          </select>
          <button class="primary" id="addProp" type="button">＋ 添加</button>
        </div>`}`;
    })()}
  </div>

  ${(p.order_desc || p.pitfalls || p.notes) ? `<div class="card">
    ${sec("⏱ 拍摄顺序", p.order_desc)}
    ${sec("⚠️ 避坑清单", p.pitfalls)}
    ${p.notes ? `<h3>📝 备注</h3>
      <pre class="wrap">${esc(p.notes)}</pre>` : ""}
  </div>` : ""}`;

  // 绑定事件
  const reload = () => openPlan(p.id);
  if ($("#closeAiUsageBar")) $("#closeAiUsageBar").addEventListener("click", () => {
    lastAiUsage = null;
    const bar = $("#aiUsageBar");
    if (bar) bar.remove();
  });
  if ($("#back")) $("#back").addEventListener("click", loadPlans);
  if ($("#onsiteBtn")) $("#onsiteBtn").addEventListener("click", () => openOnsite(0));
  if ($("#osBtnTop")) $("#osBtnTop").addEventListener("click", () => openOnsite(0));
  if ($("#printBtn")) $("#printBtn").addEventListener("click", () => exportPlansAsPdf([p], `${p.title}-拍摄方案`));
  if ($("#printTop")) $("#printTop").addEventListener("click", () => exportPlansAsPdf([p], `${p.title}-拍摄方案`));
  if ($("#shareBtn")) $("#shareBtn").addEventListener("click", () => shareModal(p));
  if ($("#editPlan")) $("#editPlan").addEventListener("click", () => planForm(p));
  if ($("#dupPlan")) $("#dupPlan").addEventListener("click", async () => {
    try {
      const d = await api("POST", `/api/plans/${p.id}/duplicate`);
      toast("已复制为新方案（所有勾选已重置）");
      curPlan = d.plan;
      renderDetail();
    } catch (e) { toast(e.message, true); }
  });
  if ($("#delPlan")) $("#delPlan").addEventListener("click", async () => {
    if (!confirm("确定删除这个方案吗？不可恢复。")) return;
    await api("DELETE", "/api/plans/" + p.id);
    toast("方案已删除");
    loadPlans();
  });
  if ($("#dlSetSvg")) $("#dlSetSvg").addEventListener("click", () => {
    Diagrams.downloadSVG(Diagrams.renderDiagramSVG(setDiag), `${p.title}-布景俯视图.svg`);
  });
  if ($("#editSetDiag")) $("#editSetDiag").addEventListener("click", () => {
    openDiagramEditor("set", setDiag, p, async updated => {
      await api("PUT", "/api/plans/" + p.id, { diagram_json: JSON.stringify(updated) });
      toast("布景俯视图已保存");
      reload();
    });
  });

  $$("[data-dl-lsvg]").forEach(b => b.addEventListener("click", () => {
    const s = p.sets.find(x => x.id === +b.dataset.dlLsvg);
    if (!s) return;
    const ld = Diagrams.parseDiagram(s.lighting_json, () => Diagrams.lightingPreset(s.lighting_type, p.characters));
    Diagrams.downloadSVG(Diagrams.renderDiagramSVG(ld), `${p.title}-${s.name}-灯位图.svg`);
  }));
  $$("[data-edit-ldiag]").forEach(b => b.addEventListener("click", () => {
    const s = p.sets.find(x => x.id === +b.dataset.editLdiag);
    if (!s) return;
    const ld = Diagrams.parseDiagram(s.lighting_json, () => Diagrams.lightingPreset(s.lighting_type, p.characters));
    openDiagramEditor("lighting", ld, p, async updated => {
      await api("PUT", "/api/sets/" + s.id, { lighting_json: JSON.stringify(updated) });
      toast("打光灯位图已保存");
      reload();
    });
  }));

  $$("[data-zoom]").forEach(img => img.addEventListener("click", () => openLightbox(img.dataset.zoom)));
  $$("[data-toggle-media]").forEach(b => b.addEventListener("click", () => {
    const sid = +b.dataset.toggleMedia;
    shotViewPref[sid] = (shotViewPref[sid] || "img") === "img" ? "svg" : "img";
    renderDetail();
  }));

  $$("[data-set-tab]").forEach(b => b.addEventListener("click", () => {
    const val = b.dataset.setTab;
    activeSetByPlan[String(p.id)] = val === "__all__" ? "__all__" : +val;
    renderDetail();
    scrollToSetTop();
  }));
  $$("[data-set-step]").forEach(b => b.addEventListener("click", () => {
    const sets = p.sets || [];
    const curSel = getActiveSetSelection(p);
    const curIdx = sets.findIndex(x => x.id === curSel);
    const nextIdx = curIdx + Number(b.dataset.setStep || 0);
    if (nextIdx >= 0 && nextIdx < sets.length) {
      activeSetByPlan[String(p.id)] = sets[nextIdx].id;
      renderDetail();
      scrollToSetTop();
    }
  }));

  $$("[data-prop-filter]").forEach(b => b.addEventListener("click", () => {
    getPropFilter(p.id).style = b.dataset.propFilter;
    renderDetail();
  }));
  if ($("#propIncCommon")) $("#propIncCommon").addEventListener("change", e => {
    getPropFilter(p.id).includeCommon = e.target.checked;
    renderDetail();
  });

  if (readonlyMode) return;

  const saveRefGallery = async (nextList, msg) => {
    await api("PUT", "/api/plans/" + p.id, { ref_gallery: nextList });
    if (msg) toast(msg);
    reload();
  };
  if ($("#addRefItem")) $("#addRefItem").addEventListener("click", () => refGalleryForm(p, -1));
  if ($("#seedRefSlots")) $("#seedRefSlots").addEventListener("click", async () => {
    await saveRefGallery(defaultRefSlotsForPlan(p), "已生成 4 个平台参考槽位，点「传图/粘贴」即可补图");
  });
  $$("[data-ref-edit]").forEach(b => b.addEventListener("click", () => refGalleryForm(p, +b.dataset.refEdit)));
  $$("[data-ref-del]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("删除这张角色例图？")) return;
    const next = (p.ref_gallery || []).filter((_, i) => i !== +b.dataset.refDel);
    await saveRefGallery(next, "例图已删除");
  }));
  $$("[data-ref-move]").forEach(b => b.addEventListener("click", async () => {
    const idx = +b.dataset.refIdx;
    const to = b.dataset.refMove === "left" ? idx - 1 : idx + 1;
    const next = [...(p.ref_gallery || [])];
    if (to < 0 || to >= next.length) return;
    [next[idx], next[to]] = [next[to], next[idx]];
    await saveRefGallery(next);
  }));

  $$("[data-add-set]").forEach(b => b.addEventListener("click", () => setForm(null)));
  $$("[data-ai-add-set]").forEach(b => b.addEventListener("click", () => aiAddSetForm(p)));
  syncAiSetJobUI();
  const addPropFn = async () => {
    const name = $("#newProp").value.trim();
    if (!name) return;
    await api("POST", `/api/plans/${p.id}/props`, {
      name,
      category: $("#newPropCat").value,
      style_tag: $("#newPropStyle") ? $("#newPropStyle").value : "",
    });
    toast("道具已添加");
    reload();
  };
  if ($("#addProp")) $("#addProp").addEventListener("click", addPropFn);
  if ($("#newProp")) $("#newProp").addEventListener("keydown", e => { if (e.key === "Enter") addPropFn(); });

  $$("[data-prop]").forEach(c => c.addEventListener("change", async () => {
    await api("PUT", "/api/props/" + c.dataset.prop, { done: c.checked });
    reload();
  }));
  $$("[data-prop-style]").forEach(sel => sel.addEventListener("change", async () => {
    await api("PUT", "/api/props/" + sel.dataset.propStyle, { style_tag: sel.value });
    toast("已更新道具所属风格");
    reload();
  }));
  $$("[data-prop-del]").forEach(b => b.addEventListener("click", async () => {
    await api("DELETE", "/api/props/" + b.dataset.propDel);
    reload();
  }));
  $$("[data-shot-done]").forEach(b => b.addEventListener("click", async () => {
    const sh = findShot(+b.dataset.shotDone);
    await api("PUT", "/api/shots/" + sh.id, { done: !sh.done });
    reload();
  }));
  $$("[data-shot-edit]").forEach(b => b.addEventListener("click", () => shotForm(findShot(+b.dataset.shotEdit))));
  $$("[data-shot-dup]").forEach(b => b.addEventListener("click", async () => {
    const sh = findShot(+b.dataset.shotDup);
    if (!sh) return;
    await api("POST", `/api/plans/${p.id}/shots`, {
      set_id: sh.set_id, title: sh.title + "（副本）", focal: sh.focal, camera: sh.camera,
      composition: sh.composition, pose: sh.pose, guide: sh.guide, pose_type: sh.pose_type,
      shot_size: sh.shot_size, aspect: sh.aspect, camera_params: sh.camera_params,
      duration_min: sh.duration_min, ref_image: sh.ref_image, scene_props: sh.scene_props || [],
    });
    toast("分镜已复制");
    reload();
  }));
  $$("[data-shot-del]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("删除这张分镜？")) return;
    await api("DELETE", "/api/shots/" + b.dataset.shotDel);
    toast("分镜已删除");
    reload();
  }));
  $$("[data-shot-add]").forEach(b => b.addEventListener("click", () => shotForm(null, +b.dataset.shotAdd)));
  $$("[data-set-edit]").forEach(b => b.addEventListener("click", () => setForm(p.sets.find(s => s.id === +b.dataset.setEdit))));
  $$("[data-set-del]").forEach(b => b.addEventListener("click", async () => {
    if (!confirm("删除这一套及其所有分镜？")) return;
    await api("DELETE", "/api/sets/" + b.dataset.setDel);
    toast("套系已删除");
    reload();
  }));
  $$("[data-set-aishots]").forEach(b => b.addEventListener("click", () => {
    const s = p.sets.find(x => x.id === +b.dataset.setAishots);
    if (s) aiExpandShotsForm(p, s);
  }));
  $$("[data-set-move]").forEach(b => b.addEventListener("click", async () => {
    const ids = p.sets.map(x => x.id);
    const idx = ids.indexOf(+b.dataset.setId);
    const swap = b.dataset.setMove === "up" ? idx - 1 : idx + 1;
    if (swap < 0 || swap >= ids.length) return;
    [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
    const d = await api("POST", `/api/plans/${p.id}/reorder`, { set_ids: ids });
    curPlan = d.plan;
    renderDetail();
  }));
  $$("[data-shot-move]").forEach(b => b.addEventListener("click", async () => {
    const setId = +b.dataset.setId;
    const s = p.sets.find(x => x.id === setId);
    if (!s) return;
    const ids = s.shots.map(x => x.id);
    const idx = ids.indexOf(+b.dataset.shotId);
    const swap = b.dataset.shotMove === "up" ? idx - 1 : idx + 1;
    if (swap < 0 || swap >= ids.length) return;
    [ids[idx], ids[swap]] = [ids[swap], ids[idx]];
    const d = await api("POST", `/api/plans/${p.id}/reorder`, { set_id: setId, shot_ids: ids });
    curPlan = d.plan;
    renderDetail();
  }));
}

/* ---------- 交互式 2D 布景 / 打光图编辑器 ---------- */
function openDiagramEditor(mode, initialData, plan, onSave) {
  let state = JSON.parse(JSON.stringify(initialData));
  if (!Array.isArray(state.items)) state.items = [];
  let selectedId = state.items[0] ? state.items[0].id : null;

  const SWATCHES = ["#f5c542", "#ffd970", "#ffffff", "#39c2d7", "#f39c38", "#e85d9e", "#8fd6a0", "#2f7d57", "#2e6da4", "#9c7248", "#2a4a6e"];

  showModal(`
    <div class="row" style="margin-bottom:8px">
      <h2 style="margin:0;flex:1">${mode === "lighting" ? "💡 交互编辑打光灯位图" : "🗺 交互编辑布景俯视图"}</h2>
      <button class="sm" id="deExport" type="button">⬇ 导出 SVG</button>
      <button class="sm" data-close-modal type="button">关闭</button>
    </div>
    <p class="muted" style="margin:0 0 10px">在画布中直接<b>按住拖拽</b>任意灯光/人物/相机/道具，点击选中后在右侧调整朝向、色温滤片与名称。</p>
    ${mode === "lighting" ? `<div class="row" style="margin-bottom:8px">
      <span class="muted">套用布光预设：</span>
      ${LIGHTING_OPTS.map(([k, lbl]) => `<button class="sm" type="button" data-preset="${k}">${esc(lbl)}</button>`).join("")}
    </div>` : ""}
    <div class="row" style="margin-bottom:10px">
      <span class="muted">添加元素：</span>
      ${Object.entries(Diagrams.ELEMENT_CATALOG).map(([k, info]) =>
        `<button class="sm" type="button" data-add-kind="${k}">＋ ${esc(info.name)}</button>`
      ).join("")}
      <label style="display:inline-flex;align-items:center;gap:5px;margin:0 0 0 auto;cursor:pointer">
        <input type="checkbox" id="deDark" ${state.dark ? "checked" : ""}> 暗棚背景
      </label>
    </div>
    <div class="diag-editor">
      <div class="diag-canvas-wrap" id="deCanvas"></div>
      <div class="diag-inspector" id="deInspector"></div>
    </div>
    <label for="deNote">底部图注说明</label>
    <input id="deNote" value="${esc(state.note || "")}" placeholder="如：主光 5200K，背景压暗一档">
    <div class="row" style="margin-top:14px">
      <button class="primary" id="deSave" type="button">💾 保存布局</button>
      <button data-close-modal type="button">取消</button>
    </div>
  `, true);

  // 监听外层容器做指针拖拽，避免重绘 SVG 时丢失 pointermove，并阻止浏览器拖拽手势/误关弹窗
  let dragCtx = null;
  const wrapEl = $("#deCanvas");
  function paintCanvasOnly() {
    wrapEl.innerHTML = Diagrams.renderDiagramSVG(state, { interactive: true, selectedId });
  }
  wrapEl.addEventListener("dragstart", e => e.preventDefault());
  wrapEl.addEventListener("selectstart", e => e.preventDefault());
  wrapEl.addEventListener("pointerdown", e => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const g = e.target.closest("[data-item-id]");
    if (!g) { selectedId = null; paintCanvasOnly(); renderInspector(); return; }
    const id = g.dataset.itemId;
    selectedId = id;
    const item = state.items.find(x => x.id === id);
    if (!item) return;
    try { wrapEl.setPointerCapture(e.pointerId); } catch (_) {}
    const svg = wrapEl.querySelector("svg");
    const rect = svg.getBoundingClientRect();
    dragCtx = {
      item, rect, pointerId: e.pointerId,
      startX: e.clientX, startY: e.clientY,
      origX: Number(item.x) || 280, origY: Number(item.y) || 160,
    };
    paintCanvasOnly();
    renderInspector();
  });
  wrapEl.addEventListener("pointermove", e => {
    if (!dragCtx) return;
    e.preventDefault();
    e.stopPropagation();
    const dx = (e.clientX - dragCtx.startX) * (560 / dragCtx.rect.width);
    const dy = (e.clientY - dragCtx.startY) * (330 / dragCtx.rect.height);
    dragCtx.item.x = Math.max(24, Math.min(536, Math.round(dragCtx.origX + dx)));
    dragCtx.item.y = Math.max(24, Math.min(298, Math.round(dragCtx.origY + dy)));
    paintCanvasOnly();
  });
  const stopDrag = e => {
    if (!dragCtx) return;
    if (e && e.pointerId !== undefined) {
      try { if (wrapEl.hasPointerCapture(e.pointerId)) wrapEl.releasePointerCapture(e.pointerId); } catch (_) {}
    }
    dragCtx = null;
  };
  wrapEl.addEventListener("pointerup", stopDrag);
  wrapEl.addEventListener("pointercancel", stopDrag);

  function renderInspector() {
    const box = $("#deInspector");
    const item = state.items.find(x => x.id === selectedId);
    if (!item) {
      box.innerHTML = `<div class="muted">点击画布中的任意元素即可编辑它的名称、照射角度、颜色或删除它。</div>`;
      return;
    }
    const hasAngle = ["softbox", "flash", "rgb", "reflector", "camera"].includes(item.kind);
    const hasWidth = ["backdrop", "prop"].includes(item.kind);
    box.innerHTML = `
      <b>当前选中：${esc((Diagrams.ELEMENT_CATALOG[item.kind] || {}).name || item.kind)}</b>
      <label for="diLabel">标签名</label>
      <input id="diLabel" value="${esc(item.label || "")}">
      ${hasAngle ? `<label for="diAngle">照射/朝向角度：<span id="diAngleVal">${item.angle || 0}°</span></label>
      <input id="diAngle" type="range" min="0" max="355" step="5" value="${item.angle || 0}">` : ""}
      ${hasWidth ? `<label for="diW">宽度：<span id="diWVal">${item.w || 100}</span></label>
      <input id="diW" type="range" min="50" max="380" step="10" value="${item.w || 100}">` : ""}
      <label>颜色 / 滤色片</label>
      <div class="swatch-row">
        ${SWATCHES.map(c => `<button type="button" class="swatch ${item.color === c ? "active" : ""}" style="background:${c}" data-sw="${c}"></button>`).join("")}
      </div>
      <div class="row" style="margin-top:12px">
        <button class="sm danger" id="diDel" type="button" style="width:100%">🗑 删除此元素</button>
      </div>
    `;
    $("#diLabel").addEventListener("input", e => { item.label = e.target.value; paintCanvasOnly(); });
    if ($("#diAngle")) {
      $("#diAngle").addEventListener("input", e => {
        item.angle = +e.target.value;
        $("#diAngleVal").textContent = item.angle + "°";
        paintCanvasOnly();
      });
    }
    if ($("#diW")) {
      $("#diW").addEventListener("input", e => {
        item.w = +e.target.value;
        $("#diWVal").textContent = item.w;
        paintCanvasOnly();
      });
    }
    $$("#deInspector [data-sw]").forEach(sw => sw.addEventListener("click", () => {
      item.color = sw.dataset.sw;
      paintCanvasOnly();
      renderInspector();
    }));
    $("#diDel").addEventListener("click", () => {
      state.items = state.items.filter(x => x.id !== item.id);
      selectedId = state.items[0] ? state.items[0].id : null;
      paintCanvasOnly();
      renderInspector();
    });
  }

  $$("#modal [data-add-kind]").forEach(b => b.addEventListener("click", () => {
    const kind = b.dataset.addKind;
    const cat = Diagrams.ELEMENT_CATALOG[kind];
    const nid = "el_" + Date.now().toString(36) + "_" + Math.floor(Math.random() * 999);
    state.items.push({
      id: nid, kind, label: cat.name,
      x: 220 + Math.floor(Math.random() * 120),
      y: 120 + Math.floor(Math.random() * 90),
      angle: cat.defaultAngle, color: cat.color,
      w: kind === "backdrop" ? 200 : kind === "prop" ? 90 : undefined,
    });
    selectedId = nid;
    paintCanvasOnly();
    renderInspector();
  }));

  $$("#modal [data-preset]").forEach(b => b.addEventListener("click", () => {
    state = Diagrams.lightingPreset(b.dataset.preset, plan.characters);
    selectedId = state.items[0] ? state.items[0].id : null;
    $("#deDark").checked = !!state.dark;
    $("#deNote").value = state.note || "";
    paintCanvasOnly();
    renderInspector();
  }));

  $("#deDark").addEventListener("change", e => { state.dark = e.target.checked; paintCanvasOnly(); });
  $("#deNote").addEventListener("input", e => { state.note = e.target.value; paintCanvasOnly(); });
  $("#deExport").addEventListener("click", () => {
    Diagrams.downloadSVG(Diagrams.renderDiagramSVG(state), `${plan.title}-diagram.svg`);
  });
  $("#deSave").addEventListener("click", async () => {
    const btn = $("#deSave");
    btn.disabled = true;
    try {
      await onSave(state);
      closeModal();
    } catch (e) {
      toast(e.message, true);
      btn.disabled = false;
    }
  });

  paintCanvasOnly();
  renderInspector();
}

/* ---------- 现场模式 Pro（逐镜专注卡 / 防熄屏 / 计时 / 快捷抽屉 / 手势键盘） ---------- */
let osState = {
  active: false, setIdx: 0, shotIdx: 0, view: "deck", onlyUndone: false,
  drawer: null, propStyle: "__all__", startTs: 0, timerId: null, wakeLock: null, keyHandler: null,
};

async function toggleWakeLock(enable) {
  if (!("wakeLock" in navigator)) {
    toast("当前浏览器不支持防熄屏接口", true);
    return;
  }
  try {
    if (enable && !osState.wakeLock) {
      osState.wakeLock = await navigator.wakeLock.request("screen");
      osState.wakeLock.addEventListener("release", () => { osState.wakeLock = null; updateWakeBtn(); });
      toast("已开启防熄屏常亮");
    } else if (!enable && osState.wakeLock) {
      await osState.wakeLock.release();
      osState.wakeLock = null;
      toast("已关闭防熄屏");
    }
  } catch (e) {
    toast("无法开启防熄屏：" + e.message, true);
  }
  updateWakeBtn();
}
function updateWakeBtn() {
  const b = $("#osWake");
  if (b) {
    b.className = "sm " + (osState.wakeLock ? "mint" : "ghost");
    b.textContent = osState.wakeLock ? "🔋 常亮中" : "🔋 防熄屏";
  }
}

function exitOnsite() {
  osState.active = false;
  if (osState.timerId) { clearInterval(osState.timerId); osState.timerId = null; }
  if (osState.wakeLock) { osState.wakeLock.release().catch(() => {}); osState.wakeLock = null; }
  if (osState.keyHandler) { document.removeEventListener("keydown", osState.keyHandler); osState.keyHandler = null; }
  $("#onsite").style.display = "none";
  $("#onsite").innerHTML = "";
  renderDetail();
}

function openOnsite(setIdx = 0) {
  osState = {
    active: true, setIdx, shotIdx: 0, view: "deck", onlyUndone: false,
    drawer: null, propStyle: "__all__", startTs: Date.now(), timerId: null, wakeLock: null, keyHandler: null,
  };
  osState.keyHandler = e => {
    if (!osState.active) return;
    if (e.key === "Escape") exitOnsite();
    else if (e.key === "ArrowRight") stepOnsiteShot(1);
    else if (e.key === "ArrowLeft") stepOnsiteShot(-1);
  };
  document.addEventListener("keydown", osState.keyHandler);
  osState.timerId = setInterval(() => {
    const el = $("#osClock");
    if (!el) return;
    const sec = Math.floor((Date.now() - osState.startTs) / 1000);
    const mm = String(Math.floor(sec / 60)).padStart(2, "0");
    const ss = String(sec % 60).padStart(2, "0");
    el.textContent = `⏱ ${mm}:${ss}`;
  }, 1000);
  renderOnsite();
}

function getFilteredOnsiteShots(s) {
  if (!s) return [];
  return osState.onlyUndone ? s.shots.filter(x => !x.done) : s.shots;
}

function stepOnsiteShot(delta) {
  const s = curPlan.sets[osState.setIdx];
  const list = getFilteredOnsiteShots(s);
  if (!list.length) return;
  osState.shotIdx = Math.max(0, Math.min(list.length - 1, osState.shotIdx + delta));
  renderOnsite();
}

function renderOnsite() {
  const p = curPlan;
  const s = p.sets[osState.setIdx] || p.sets[0];
  const el = $("#onsite");
  el.style.display = "";
  if (!s) {
    el.innerHTML = `<div class="os-wrap"><button id="osExit" class="ghost">← 退出</button><p>当前方案还没有套系。</p></div>`;
    $("#osExit").addEventListener("click", exitOnsite);
    return;
  }

  const list = getFilteredOnsiteShots(s);
  if (osState.shotIdx >= list.length) osState.shotIdx = Math.max(0, list.length - 1);
  const doneCnt = s.shots.filter(x => x.done).length;
  const remMin = s.shots.filter(x => !x.done).reduce((a, b) => a + (Number(b.duration_min) || 10), 0);
  const sec = Math.floor((Date.now() - osState.startTs) / 1000);
  const clockText = `⏱ ${String(Math.floor(sec / 60)).padStart(2, "0")}:${String(sec % 60).padStart(2, "0")}`;

  let drawerHtml = "";
  if (osState.drawer === "lighting") {
    const ld = Diagrams.parseDiagram(s.lighting_json, () => Diagrams.lightingPreset(s.lighting_type, p.characters));
    drawerHtml = `<div class="os-drawer">
      <div class="row" style="margin-bottom:8px"><b>💡 当前套系打光图</b><span class="sp"></span><button class="ghost sm" id="osCloseDrawer">收起</button></div>
      <div style="background:#fff;border-radius:10px;overflow:hidden">${Diagrams.renderDiagramSVG(ld)}</div>
      ${s.lighting_desc ? `<p style="margin:8px 0 0;font-size:14px;opacity:.9">${esc(s.lighting_desc)}</p>` : ""}
    </div>`;
  } else if (osState.drawer === "set") {
    const sd = Diagrams.parseDiagram(p.diagram_json, () => Diagrams.defaultSetDiagram(p));
    drawerHtml = `<div class="os-drawer">
      <div class="row" style="margin-bottom:8px"><b>🗺 场地布景俯视图</b><span class="sp"></span><button class="ghost sm" id="osCloseDrawer">收起</button></div>
      <div style="background:#fff;border-radius:10px;overflow:hidden">${Diagrams.renderDiagramSVG(sd)}</div>
      ${p.set_desc ? `<p style="margin:8px 0 0;font-size:14px;opacity:.9">${esc(p.set_desc)}</p>` : ""}
    </div>`;
  } else if (osState.drawer === "refs") {
    const refs = Array.isArray(p.ref_gallery) ? p.ref_gallery : [];
    const baseKw = [p.work, ...(p.characters || []).slice(0, 2)].filter(Boolean).join(" ").trim() || p.title || "角色";
    drawerHtml = `<div class="os-drawer">
      <div class="row" style="margin-bottom:8px"><b>🖼 角色例图参考（${refs.length} 张）</b><span class="sp"></span><button class="ghost sm" id="osCloseDrawer">收起</button></div>
      ${refs.length ? `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(160px,1fr));gap:10px">
        ${refs.map(rg => {
          const href = rg.source_url || refPlatformSearchUrl(rg.platform, rg.search_kw || baseKw);
          return `<div style="background:rgba(255,255,255,0.08);border-radius:10px;overflow:hidden;padding:8px">
            <div style="font-size:11px;opacity:.8;margin-bottom:4px"><b>${esc(rg.platform)}</b> · ${esc(rg.title)}</div>
            ${rg.image
              ? `<img src="${esc(rg.image)}" alt="${esc(rg.title)}" data-os-zoom="${esc(rg.image)}" style="width:100%;max-height:160px;object-fit:cover;border-radius:7px;cursor:zoom-in;display:block">`
              : `<a href="${esc(href)}" target="_blank" rel="noopener" style="display:block;padding:18px 8px;text-align:center;border:1px dashed rgba(255,255,255,0.28);border-radius:7px;color:#9fd8a8;text-decoration:none;font-size:12px">🔍 去${esc(rg.platform)}看图 ↗</a>`}
            ${rg.note ? `<div style="font-size:12px;opacity:.78;margin-top:5px;line-height:1.4">${esc(rg.note)}</div>` : ""}
          </div>`;
        }).join("")}
      </div>` : '<p style="opacity:.7">暂未添加角色例图，可在详情页「角色例图参考」中上传或粘贴截图。</p>'}
    </div>`;
  } else if (osState.drawer === "props") {
    const { styles, resolve } = propStyleBuckets(p);
    const curSetName = s ? s.name : "";
    const osStyle = osState.propStyle || "__all__";
    const osProps = (p.props || []).filter(pr => {
      if (osStyle === "__all__") return true;
      const b = resolve(pr);
      if (osStyle === "__cur__") return b === curSetName || b === "通用";
      return b === osStyle;
    });
    drawerHtml = `<div class="os-drawer">
      <div class="row" style="margin-bottom:8px"><b>🎒 道具清单（${osProps.filter(x => x.done).length}/${osProps.length}）</b><span class="sp"></span><button class="ghost sm" id="osCloseDrawer">收起</button></div>
      ${styles.length ? `<div class="row" style="margin-bottom:8px;gap:6px">
        <button class="sm ${osStyle === "__all__" ? "mint" : "ghost"}" data-os-pstyle="__all__">全部</button>
        ${curSetName ? `<button class="sm ${osStyle === "__cur__" ? "mint" : "ghost"}" data-os-pstyle="__cur__">当前套+通用</button>` : ""}
        <button class="sm ${osStyle === "通用" ? "mint" : "ghost"}" data-os-pstyle="通用">通用</button>
        ${styles.map(st => `<button class="sm ${osStyle === st ? "mint" : "ghost"}" data-os-pstyle="${esc(st)}">${esc(shortStyleTitle(st))}</button>`).join("")}
      </div>` : ""}
      ${osProps.map(pr => {
        const b = resolve(pr);
        return `<div style="padding:5px 0;border-bottom:1px dashed rgba(255,255,255,0.12);font-size:15px">
          ${pr.done ? "✅ " : "⬜ "}${esc(pr.name)} <span style="opacity:.65;font-size:12px">(${esc(pr.category)}${b !== "通用" ? " · " + esc(shortStyleTitle(b)) : ""})</span>
        </div>`;
      }).join("") || '<p style="opacity:.7">该风格下暂无道具</p>'}
    </div>`;
  }

  const renderShotBody = (sh, numLabel) => `
    <div class="os-card" id="osSwipeCard">
      <div class="row" style="margin-bottom:10px">
        <span class="os-pill">${numLabel}</span>
        ${sh.shot_size ? `<span class="os-pill">${esc(sh.shot_size)}</span>` : ""}
        ${sh.focal ? `<span class="os-pill">🔭 ${esc(sh.focal)}</span>` : ""}
        ${sh.aspect ? `<span class="os-pill">📐 ${esc(sh.aspect)}</span>` : ""}
        ${sh.camera_params ? `<span class="os-pill">⚙️ ${esc(sh.camera_params)}</span>` : ""}
      </div>
      ${sh.ref_image ? `<img class="os-ref" src="${esc(sh.ref_image)}" alt="${esc(sh.title)}">` : Diagrams.storyboardSVG(sh, p)}
      <div class="os-title">${sh.done ? "✅ " : ""}${esc(sh.title)}</div>
      <div class="os-specs">
        ${sh.camera ? `<b>机位：</b>${esc(sh.camera)}<br>` : ""}
        ${sh.composition ? `<b>构图：</b>${esc(sh.composition)}<br>` : ""}
        ${sh.pose ? `<b>姿势：</b>${esc(sh.pose)}` : ""}
      </div>
      ${sh.guide ? `<div class="os-guide">🎤 「${esc(sh.guide)}」</div>` : ""}
      ${osState.view === "list" ? `
        <button class="${sh.done ? "ghost" : "mint"}" style="margin-top:12px;width:100%;padding:12px;font-size:15px" data-os-done="${sh.id}">
          ${sh.done ? "↩ 取消已拍" : "✅ 标记已拍"}
        </button>` : ""}
    </div>`;

  let bodyHtml = "";
  if (!list.length) {
    bodyHtml = `<div class="os-card" style="text-align:center;padding:34px">
      <div style="font-size:36px">🎉</div>
      <div class="os-title">${osState.onlyUndone ? "这一套全拍完啦！" : "这一套还没有分镜"}</div>
      ${osState.onlyUndone ? '<button class="ghost" id="osShowAll">显示全部已拍分镜</button>' : ""}
    </div>`;
  } else if (osState.view === "deck") {
    const sh = list[osState.shotIdx];
    bodyHtml = renderShotBody(sh, `第 ${osState.shotIdx + 1} / ${list.length} 镜`) + `
      <div class="os-nav">
        <button class="ghost" id="osPrev" ${osState.shotIdx === 0 ? "disabled" : ""}>← 上一镜</button>
        <button class="${sh.done ? "ghost" : "mint"} os-primary" data-os-done="${sh.id}" data-auto-next="1">
          ${sh.done ? "↩ 取消已拍" : "✅ 拍完并下一镜"}
        </button>
        <button class="ghost" id="osNext" ${osState.shotIdx >= list.length - 1 ? "disabled" : ""}>下一镜 →</button>
      </div>
      <p style="text-align:center;opacity:.55;font-size:12px;margin-top:10px">支持左右滑动切镜 · 键盘 ← / → / Esc</p>`;
  } else {
    bodyHtml = list.map((sh, i) => renderShotBody(sh, `#${i + 1}`)).join("");
  }

  el.innerHTML = `<div class="os-wrap">
    <div class="os-bar">
      <b style="font-size:17px">📱 现场模式 · ${esc(p.title)}</b>
      <span class="sp"></span>
      <span class="os-pill" id="osClock">${clockText}</span>
      <span class="os-pill">进度 ${doneCnt}/${s.shots.length} · 剩约 ${remMin}m</span>
      <button class="sm ${osState.wakeLock ? "mint" : "ghost"}" id="osWake" type="button">${osState.wakeLock ? "🔋 常亮中" : "🔋 防熄屏"}</button>
      <button class="sm ghost" id="osExit" type="button">✕ 退出</button>
    </div>

    <div class="row" style="margin-top:10px">
      ${p.sets.map((x, i) => `<button class="sm ${i === osState.setIdx ? "mint" : "ghost"}" data-os-set="${i}">${esc(x.name)}</button>`).join("")}
    </div>

    <div class="row" style="margin-top:8px">
      <button class="sm ${osState.view === "deck" ? "mint" : "ghost"}" id="osViewDeck">🎯 逐镜卡</button>
      <button class="sm ${osState.view === "list" ? "mint" : "ghost"}" id="osViewList">📋 列表</button>
      <button class="sm ${osState.onlyUndone ? "mint" : "ghost"}" id="osOnlyUndone">${osState.onlyUndone ? "✓ 仅看未拍" : "只看未拍"}</button>
      <span class="sp"></span>
      <button class="sm ${osState.drawer === "lighting" ? "mint" : "ghost"}" data-os-drawer="lighting">💡 灯位图</button>
      <button class="sm ${osState.drawer === "set" ? "mint" : "ghost"}" data-os-drawer="set">🗺 布景</button>
      <button class="sm ${osState.drawer === "refs" ? "mint" : "ghost"}" data-os-drawer="refs">🖼 例图</button>
      <button class="sm ${osState.drawer === "props" ? "mint" : "ghost"}" data-os-drawer="props">🎒 道具</button>
    </div>

    ${drawerHtml}
    ${bodyHtml}
  </div>`;

  $("#osExit").addEventListener("click", exitOnsite);
  $("#osWake").addEventListener("click", () => toggleWakeLock(!osState.wakeLock));
  $("#osViewDeck").addEventListener("click", () => { osState.view = "deck"; renderOnsite(); });
  $("#osViewList").addEventListener("click", () => { osState.view = "list"; renderOnsite(); });
  $("#osOnlyUndone").addEventListener("click", () => { osState.onlyUndone = !osState.onlyUndone; osState.shotIdx = 0; renderOnsite(); });
  if ($("#osShowAll")) $("#osShowAll").addEventListener("click", () => { osState.onlyUndone = false; renderOnsite(); });
  if ($("#osCloseDrawer")) $("#osCloseDrawer").addEventListener("click", () => { osState.drawer = null; renderOnsite(); });
  if ($("#osPrev")) $("#osPrev").addEventListener("click", () => stepOnsiteShot(-1));
  if ($("#osNext")) $("#osNext").addEventListener("click", () => stepOnsiteShot(1));

  el.querySelectorAll("[data-os-set]").forEach(b => b.addEventListener("click", () => {
    osState.setIdx = +b.dataset.osSet;
    osState.shotIdx = 0;
    renderOnsite();
  }));
  el.querySelectorAll("[data-os-drawer]").forEach(b => b.addEventListener("click", () => {
    osState.drawer = osState.drawer === b.dataset.osDrawer ? null : b.dataset.osDrawer;
    renderOnsite();
  }));
  el.querySelectorAll("[data-os-pstyle]").forEach(b => b.addEventListener("click", () => {
    osState.propStyle = b.dataset.osPstyle;
    renderOnsite();
  }));
  el.querySelectorAll("[data-os-zoom]").forEach(img => img.addEventListener("click", () => openLightbox(img.dataset.osZoom)));
  el.querySelectorAll("[data-os-done]").forEach(b => b.addEventListener("click", async () => {
    const sh = findShot(+b.dataset.osDone);
    if (!sh) return;
    const wasDone = !!sh.done;
    if (readonlyMode) {
      sh.done = wasDone ? 0 : 1;
      toast("只读模式：仅本机临时标记");
    } else {
      await api("PUT", "/api/shots/" + sh.id, { done: !wasDone });
      const d = await api("GET", "/api/plans/" + p.id);
      curPlan = d.plan;
    }
    if (b.dataset.autoNext && !osState.onlyUndone && !wasDone) {
      const nl = getFilteredOnsiteShots(curPlan.sets[osState.setIdx]);
      if (osState.shotIdx < nl.length - 1) osState.shotIdx++;
    }
    renderOnsite();
  }));

  // 触控左右滑动切镜
  const card = $("#osSwipeCard");
  if (card && osState.view === "deck") {
    let sx = 0, sy = 0;
    card.addEventListener("touchstart", e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
    card.addEventListener("touchend", e => {
      const dx = e.changedTouches[0].clientX - sx;
      const dy = e.changedTouches[0].clientY - sy;
      if (Math.abs(dx) > 55 && Math.abs(dx) > Math.abs(dy) * 1.4) {
        stepOnsiteShot(dx < 0 ? 1 : -1);
      }
    }, { passive: true });
  }
}

/* ---------- 分享链接弹窗 ---------- */
async function shareModal(plan) {
  let token = plan.share_token || "";
  const render = () => {
    const fullUrl = token ? `${location.origin}/share/${token}` : "";
    showModal(`
      <h2>🔗 分享方案给模特 / 妆娘 / 团队</h2>
      <p class="muted">开启后，任何拿到链接的人都可以<b>免登录只读查看</b>本方案的布景图、打光图、分镜脚本、参考图和现场模式，无法修改你的数据。</p>
      ${token ? `
        <label>只读分享链接</label>
        <div class="row">
          <input id="shUrl" value="${esc(fullUrl)}" readonly style="flex:1">
          <button class="primary" id="shCopy" type="button">📋 复制链接</button>
        </div>
        <div class="row" style="margin-top:14px">
          <button id="shRegen" type="button">🔄 重置新链接</button>
          <button class="danger" id="shOff" type="button">关闭分享</button>
          <span class="sp"></span>
          <button data-close-modal type="button">完成</button>
        </div>
      ` : `
        <div class="row" style="margin-top:14px">
          <button class="primary" id="shOn" type="button">✨ 生成只读分享链接</button>
          <button data-close-modal type="button">取消</button>
        </div>
      `}
    `);
    if ($("#shOn")) $("#shOn").addEventListener("click", async () => {
      const r = await api("POST", `/api/plans/${plan.id}/share`, {});
      token = r.share_token;
      curPlan.share_token = token;
      toast("已开启只读分享");
      render();
    });
    if ($("#shCopy")) $("#shCopy").addEventListener("click", async () => {
      try { await navigator.clipboard.writeText(fullUrl); toast("分享链接已复制到剪贴板"); }
      catch { $("#shUrl").select(); document.execCommand("copy"); toast("链接已复制"); }
    });
    if ($("#shRegen")) $("#shRegen").addEventListener("click", async () => {
      if (!confirm("重置后旧链接将立即失效，确认继续？")) return;
      const r = await api("POST", `/api/plans/${plan.id}/share`, { regenerate: true });
      token = r.share_token;
      curPlan.share_token = token;
      toast("已生成新的分享链接");
      render();
    });
    if ($("#shOff")) $("#shOff").addEventListener("click", async () => {
      await api("DELETE", `/api/plans/${plan.id}/share`);
      token = "";
      curPlan.share_token = "";
      toast("已关闭公开分享");
      closeModal();
      renderDetail();
    });
  };
  render();
}

/* ---------- 方案 / 套系 / 分镜表单 ---------- */
function planForm(p) {
  showModal(`
    <h2>${p ? "编辑拍摄方案" : "新建拍摄方案"}</h2>
    <div class="form-2col">
      <div>${field("标题 *", "f_title", p?.title, 0, "如：莉莉 · 鸣潮正片")}</div>
      <div>${field("作品名", "f_work", p?.work, 0, "如：鸣潮 / 碧蓝档案")}</div>
    </div>
    <div class="form-2col">
      <div>${field("角色（逗号分隔，自动联动布景/分镜图）", "f_characters", p?.characters?.join("，"), 0, "如：莉莉")}</div>
      <div>${field("服装", "f_costumes", p?.costumes, 0, "如：常服 / 战斗服")}</div>
    </div>
    <div class="form-2col">
      <div>${field("风格标签（逗号分隔）", "f_tags", p?.tags?.join("，"), 0, "如：电影感，暗调")}</div>
      <div><label for="f_status">状态</label><select id="f_status">${statuses.map(s => `<option ${p?.status === s ? "selected" : ""}>${esc(s)}</option>`).join("")}</select></div>
    </div>
    <div class="form-3col">
      <div>${field("📅 拍摄日期", "f_date", p?.shoot_date, 0, "2026-05-01")}</div>
      <div>${field("⏰ 集合时间", "f_time", p?.call_time, 0, "13:30 化妆 / 15:00 开拍")}</div>
      <div>${field("💰 预算", "f_budget", p?.budget, 0, "棚费 300 + 道具 150")}</div>
    </div>
    <div class="form-2col">
      <div>${field("📍 拍摄场地 / 影棚", "f_loc", p?.location, 0, "影棚地址或外景地")}</div>
      <div>${field("👥 人员名单", "f_crew", p?.crew, 0, "摄影 / Coser / 妆娘 / 后勤")}</div>
    </div>
    ${field("方案概览", "f_overview", p?.overview, 1, "角色区分、表情基调、固定站位…")}
    ${field("布景说明", "f_set_desc", p?.set_desc, 1, "背景墙、地面、家具道具布置…")}
    ${field("拍摄顺序", "f_order_desc", p?.order_desc, 1, "按换装和灯光变动最少的顺序排期…")}
    ${field("避坑清单", "f_pitfalls", p?.pitfalls, 1, "每行一条注意事项")}
    ${field("备注 / 合成说明", "f_notes", p?.notes, 1, "补充信息、单人分饰合成流程等")}
    <div class="err" id="fe"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="fsave" type="button">保存方案</button>
      <button data-close-modal type="button">取消</button>
    </div>
  `, true);

  $("#fsave").addEventListener("click", async () => {
    const body = {
      title: $("#f_title").value, work: $("#f_work").value,
      characters: $("#f_characters").value, costumes: $("#f_costumes").value,
      tags: $("#f_tags").value, status: $("#f_status").value,
      shoot_date: $("#f_date").value, call_time: $("#f_time").value,
      budget: $("#f_budget").value, location: $("#f_loc").value, crew: $("#f_crew").value,
      overview: $("#f_overview").value, set_desc: $("#f_set_desc").value,
      order_desc: $("#f_order_desc").value, pitfalls: $("#f_pitfalls").value,
      notes: $("#f_notes").value,
    };
    try {
      const d = p ? await api("PUT", "/api/plans/" + p.id, body) : await api("POST", "/api/plans", body);
      closeModal();
      toast(p ? "方案已更新" : "新方案已创建");
      curPlan = d.plan;
      renderDetail();
    } catch (e) { $("#fe").textContent = e.message; }
  });
}

function shotForm(sh, setId) {
  const defaultPose = sh?.pose_type || (curPlan.characters.length === 1 ? "single" : "duo");
  showModal(`
    <h2>${sh ? "编辑分镜" : "新增分镜"}</h2>
    <div class="form-2col">
      <div>${field("分镜标题 *", "s_title", sh?.title, 0, "如：回头特写 / 战损定妆")}</div>
      <div>
        <label for="s_set">所属套系</label>
        <select id="s_set">
          ${curPlan.sets.map(st => `<option value="${st.id}" ${(setId ?? sh?.set_id) === st.id ? "selected" : ""}>${esc(st.name)}</option>`).join("")}
        </select>
      </div>
    </div>
    <div class="form-3col">
      <div><label for="s_size">景别</label><select id="s_size">${SHOT_SIZE_OPTS.map(v => `<option value="${v}" ${(sh?.shot_size || "") === v ? "selected" : ""}>${v || "未指定"}</option>`).join("")}</select></div>
      <div><label for="s_aspect">画幅比例</label><select id="s_aspect">${ASPECT_OPTS.map(v => `<option value="${v}" ${(sh?.aspect || "3:4") === v ? "selected" : ""}>${v}</option>`).join("")}</select></div>
      <div>${field("预计耗时（分钟）", "s_min", sh?.duration_min ?? 10, 0, "10")}</div>
    </div>
    <div class="form-2col">
      <div>${field("焦段", "s_focal", sh?.focal, 0, "如 35mm / 85mm")}</div>
      <div>${field("曝光参数参考", "s_params", sh?.camera_params, 0, "如 f/2.0 · 1/250s · ISO 200")}</div>
    </div>
    ${field("机位与角度", "s_camera", sh?.camera, 0, "如：低机位微仰拍")}
    ${field("构图要点", "s_composition", sh?.composition, 1)}
    ${field("模特姿势", "s_pose", sh?.pose, 1)}
    ${field("🎤 现场引导词（对 Coser 说的话）", "s_guide", sh?.guide, 1)}
    <label for="s_pose_type">脚本图姿势模板</label>
    <select id="s_pose_type">${POSE_OPTS.map(([v, t]) => `<option value="${v}" ${defaultPose === v ? "selected" : ""}>${t}</option>`).join("")}</select>
    ${(() => {
      const spList = Array.isArray(sh?.scene_props) ? sh.scene_props : [];
      const posZh = { left: "左", right: "右", center: "中", bg_right: "后右", bg_left: "后左", bg_top: "背景", fg_left: "前景左", fg_right: "前景右" };
      const spText = spList.map(it => {
        const n = typeof it === "string" ? it : (it && it.name);
        const p = it && it.pos && posZh[it.pos] ? `@${posZh[it.pos]}` : "";
        return n ? (n + p) : "";
      }).filter(Boolean).join("，");
      const planPropChips = ((curPlan && curPlan.props) || []).slice(0, 12).map(pr => pr.name.split(/[（(【\[/×x+＋]/)[0].trim()).filter((v, i, a) => v && a.indexOf(v) === i);
      return `<label for="s_sprops">📦 分镜图例道具（留空也会自动按文案与道具清单绘制，支持「道具名@位置」）</label>
        <input id="s_sprops" value="${esc(spText)}" placeholder="如：机车@右，烟雾@背景，古筝@前景右">
        ${planPropChips.length ? `<div class="row" style="margin-top:6px;gap:5px"><span class="muted" style="font-size:12px">点选加入本镜：</span>${planPropChips.map(n => `<button type="button" class="sm chip" data-pick-sprop="${esc(n)}">＋ ${esc(n)}</button>`).join("")}</div>` : ""}`;
    })()}
    <label>🖼 参考图 / 情绪板（可选：上传本地图片自动压缩，或粘贴图片链接）</label>
    <div class="row">
      <input id="s_ref" value="${esc(sh?.ref_image || "")}" placeholder="/uploads/... 或 https://..." style="flex:1">
      <button type="button" id="s_uploadBtn">📤 上传图片</button>
      <input type="file" id="s_file" accept="image/*" style="display:none">
    </div>
    <div id="s_refPreview" style="margin-top:8px">${sh?.ref_image ? `<img src="${esc(sh.ref_image)}" style="max-height:130px;border-radius:8px;border:1px solid var(--line)">` : ""}</div>
    <div class="err" id="fe"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="fsave" type="button">保存分镜</button>
      <button data-close-modal type="button">取消</button>
    </div>
  `);

  $$("[data-pick-sprop]").forEach(b => b.addEventListener("click", () => {
    const inp = $("#s_sprops");
    const name = b.dataset.pickSprop;
    const cur = inp.value.trim();
    if (!cur) inp.value = name;
    else if (!cur.includes(name)) inp.value = cur + "，" + name;
  }));

  $("#s_uploadBtn").addEventListener("click", () => $("#s_file").click());
  $("#s_file").addEventListener("change", async e => {
    const file = e.target.files[0];
    if (!file) return;
    const btn = $("#s_uploadBtn");
    btn.disabled = true;
    btn.textContent = "压缩上传中…";
    try {
      const dataUrl = await compressImageFile(file);
      const r = await api("POST", "/api/uploads", { data_url: dataUrl });
      $("#s_ref").value = r.url;
      $("#s_refPreview").innerHTML = `<img src="${esc(r.url)}" style="max-height:130px;border-radius:8px;border:1px solid var(--line)">`;
      toast(`参考图已上传 (${Math.round(r.size / 1024)} KB)`);
    } catch (err) {
      $("#fe").textContent = err.message;
    } finally {
      btn.disabled = false;
      btn.textContent = "📤 上传图片";
    }
  });

  $("#fsave").addEventListener("click", async () => {
    const sidVal = $("#s_set").value;
    const posMap = { "左": "left", "右": "right", "中": "center", "后右": "bg_right", "后左": "bg_left", "背景": "bg_top", "前景左": "fg_left", "前景右": "fg_right" };
    const prevPropMeta = {};
    (Array.isArray(sh?.scene_props) ? sh.scene_props : []).forEach(it => {
      if (it && typeof it === "object" && it.name) prevPropMeta[String(it.name).trim()] = it;
    });
    const sceneProps = ($("#s_sprops") ? $("#s_sprops").value : "").split(/[,，、\n]/).map(tok => {
      const s = tok.trim();
      if (!s) return null;
      const [n, pRaw] = s.split("@");
      const name = (n || "").trim();
      if (!name) return null;
      const pKey = (pRaw || "").trim();
      const pos = posMap[pKey] || (/^(left|right|center|bg_right|bg_left|bg_top|fg_left|fg_right)$/.test(pKey) ? pKey : "");
      const obj = pos ? { name, pos } : { name };
      const old = prevPropMeta[name];
      if (old && old.en) obj.en = old.en;
      if (old && old.svg) obj.svg = old.svg;
      return obj;
    }).filter(Boolean).slice(0, 6);
    const body = {
      title: $("#s_title").value, focal: $("#s_focal").value, camera: $("#s_camera").value,
      camera_params: $("#s_params").value, shot_size: $("#s_size").value,
      aspect: $("#s_aspect").value, duration_min: Number($("#s_min").value) || 10,
      composition: $("#s_composition").value, pose: $("#s_pose").value,
      guide: $("#s_guide").value, pose_type: $("#s_pose_type").value,
      ref_image: $("#s_ref").value.trim(), scene_props: sceneProps, set_id: sidVal ? +sidVal : null,
    };
    try {
      if (sh) await api("PUT", "/api/shots/" + sh.id, body);
      else await api("POST", `/api/plans/${curPlan.id}/shots`, body);
      closeModal();
      toast(sh ? "分镜已更新" : "分镜已添加");
      openPlan(curPlan.id);
    } catch (e) { $("#fe").textContent = e.message; }
  });
}

function refGalleryForm(plan, idx = -1) {
  const list = Array.isArray(plan.ref_gallery) ? [...plan.ref_gallery] : [];
  if (idx < 0 && list.length >= 8) {
    toast("单个方案最多收录 8 张角色例图（建议精选 2–5 张）", true);
    return;
  }
  const cur = idx >= 0 ? (list[idx] || {}) : {};
  const baseKw = [plan.work, ...(plan.characters || []).slice(0, 2)].filter(Boolean).join(" ").trim() || plan.title || "";
  const defaultPlat = cur.platform || "官方人设图";

  let onPaste = null;
  const detachPaste = () => {
    if (onPaste) {
      document.removeEventListener("paste", onPaste);
      onPaste = null;
    }
  };

  showModal(`
    <h2>${idx >= 0 ? "✏️ 编辑角色例图" : "🖼 添加角色例图参考"}</h2>
    <p class="muted">支持从本地上传或 <b>直接按 Ctrl+V 粘贴截图</b>（自动压缩加密存库，防小红书/抖音/B站外链失效），方便摄影师对照观察服装、配饰与神态。</p>
    <div class="form-2col">
      <div>
        <label for="rg_plat">来源平台</label>
        <select id="rg_plat">
          ${REF_PLATFORMS.map(v => `<option value="${esc(v)}" ${defaultPlat === v ? "selected" : ""}>${esc(v)}</option>`).join("")}
        </select>
      </div>
      <div>${field("参考标题 *", "rg_title", cur.title || "", 0, "如：官方全身立绘 / 小红书影棚光影参考")}</div>
    </div>
    <label>🖼 例图（点击上传、粘贴直链，或直接 Ctrl+V 粘贴剪贴板截图）</label>
    <div class="row">
      <input id="rg_img" value="${esc(cur.image || "")}" placeholder="/uploads/... 或 https://...（也可直接 Ctrl+V 粘贴图片）" style="flex:1">
      <button type="button" id="rg_upBtn">📤 上传图片</button>
      <input type="file" id="rg_file" accept="image/*" style="display:none">
    </div>
    <div id="rg_preview" style="margin-top:8px">${cur.image ? `<img src="${esc(cur.image)}" style="max-height:170px;border-radius:8px;border:1px solid var(--line)">` : '<div class="muted" style="font-size:12px;padding:10px;border:1px dashed var(--line);border-radius:8px;text-align:center">📋 提示：去小红书/抖音/B站截图后，回到这里直接按 <b>Ctrl+V</b> 即可自动上传预览</div>'}</div>
    ${field("供摄影师观察的要点（服装 / 配饰 / 表情 / 光影）", "rg_note", cur.note || "", 1, "如：注意发饰在右侧、外套拉链半开、冷蓝逆光压暗背景…")}
    ${field("原帖 / 来源链接（可选，如小红书/抖音/B站帖子地址）", "rg_src", cur.source_url || "", 0, "https://...")}
    ${field("快捷找图关键词（可选）", "rg_kw", cur.search_kw || (baseKw ? `${baseKw} cos` : ""), 0, "作品名 + 角色名")}
    <div class="err" id="rg_err"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="rg_save" type="button">💾 保存例图</button>
      <a class="sm chip" id="rg_jump" href="#" target="_blank" rel="noopener" style="text-decoration:none">🔍 去该平台找图 ↗</a>
      <span class="sp"></span>
      <button data-close-modal type="button">取消</button>
    </div>
  `, false, detachPaste);

  const syncJump = () => {
    const plat = $("#rg_plat").value;
    const kw = $("#rg_kw").value.trim() || baseKw;
    $("#rg_jump").href = refPlatformSearchUrl(plat, kw);
    $("#rg_jump").textContent = `🔍 去${plat}找图 ↗`;
  };
  syncJump();
  $("#rg_plat").addEventListener("change", syncJump);
  $("#rg_kw").addEventListener("input", syncJump);

  const uploadImgFile = async (file) => {
    if (!file) return;
    const btn = $("#rg_upBtn");
    btn.disabled = true; btn.textContent = "压缩上传中…";
    $("#rg_err").textContent = "";
    try {
      const dataUrl = await compressImageFile(file);
      const r = await api("POST", "/api/uploads", { data_url: dataUrl });
      if ($("#rg_img")) {
        $("#rg_img").value = r.url;
        $("#rg_preview").innerHTML = `<img src="${esc(r.url)}" style="max-height:170px;border-radius:8px;border:1px solid var(--line)">`;
        toast(`例图已上传 (${Math.round(r.size / 1024)} KB)`);
      }
    } catch (err) {
      if ($("#rg_err")) $("#rg_err").textContent = err.message;
    } finally {
      if (btn && btn.isConnected) { btn.disabled = false; btn.textContent = "📤 上传图片"; }
    }
  };

  $("#rg_upBtn").addEventListener("click", () => $("#rg_file").click());
  $("#rg_file").addEventListener("change", e => uploadImgFile(e.target.files[0]));
  $("#rg_img").addEventListener("change", () => {
    const u = $("#rg_img").value.trim();
    $("#rg_preview").innerHTML = u
      ? `<img src="${esc(u)}" style="max-height:170px;border-radius:8px;border:1px solid var(--line)">`
      : "";
  });

  onPaste = (ev) => {
    if (!$("#rg_img")) { detachPaste(); return; }
    const items = (ev.clipboardData && ev.clipboardData.items) || [];
    for (const it of items) {
      if (it.type && it.type.startsWith("image/")) {
        ev.preventDefault();
        uploadImgFile(it.getAsFile());
        return;
      }
    }
  };
  document.addEventListener("paste", onPaste);

  $("#rg_save").addEventListener("click", async () => {
    const title = $("#rg_title").value.trim();
    const image = $("#rg_img").value.trim();
    const source_url = $("#rg_src").value.trim();
    const note = $("#rg_note").value.trim();
    if (!title && !image && !source_url) {
      $("#rg_err").textContent = "请至少填写标题、上传例图或填写来源链接";
      return;
    }
    const item = {
      id: cur.id || ("rg_" + Date.now().toString(36)),
      platform: $("#rg_plat").value,
      title: title || `${$("#rg_plat").value}参考图`,
      note,
      image,
      source_url,
      search_kw: $("#rg_kw").value.trim(),
    };
    const next = [...list];
    if (idx >= 0) next[idx] = item;
    else next.push(item);
    try {
      await api("PUT", "/api/plans/" + plan.id, { ref_gallery: next });
      detachPaste();
      closeModal(true);
      toast(idx >= 0 ? "角色例图已更新" : "角色例图已添加");
      openPlan(plan.id);
    } catch (e) { $("#rg_err").textContent = e.message; }
  });
}

function setForm(s) {
  showModal(`
    <h2>${s ? "编辑这一套" : "新增一套（风格 / 服装）"}</h2>
    ${field("套系名称 *", "t_name", s?.name, 0, "如：第一套 · 还原（常服）")}
    <div class="form-2col">
      <div><label for="t_lt">默认打光预设</label><select id="t_lt">${LIGHTING_OPTS.map(([v, t]) => `<option value="${v}" ${(s?.lighting_type || "generic") === v ? "selected" : ""}>${t}</option>`).join("")}</select></div>
      <div>${field("预计拍摄耗时（分钟）", "t_min", s?.duration_min ?? 45, 0, "45")}</div>
    </div>
    ${field("打光与氛围说明", "t_desc", s?.lighting_desc, 1, "主光、轮廓光、色温、光比、道具氛围…")}
    <div class="err" id="fe"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="fsave" type="button">保存</button>
      ${s ? "" : '<button class="mint" id="f_to_ai" type="button">✨ 改用 AI 生成</button>'}
      <span class="sp"></span>
      <button data-close-modal type="button">取消</button>
    </div>
  `);
  if ($("#f_to_ai")) $("#f_to_ai").addEventListener("click", () => aiAddSetForm(curPlan));
  $("#fsave").addEventListener("click", async () => {
    const body = {
      name: $("#t_name").value, lighting_type: $("#t_lt").value,
      lighting_desc: $("#t_desc").value, duration_min: Number($("#t_min").value) || 45,
    };
    try {
      if (s) await api("PUT", "/api/sets/" + s.id, body);
      else {
        const r = await api("POST", `/api/plans/${curPlan.id}/sets`, body);
        if (r && r.id) activeSetByPlan[String(curPlan.id)] = r.id;
      }
      closeModal();
      toast(s ? "套系已更新" : "新套系已添加");
      openPlan(curPlan.id);
    } catch (e) { $("#fe").textContent = e.message; }
  });
}

/* ---------- API 设置（BYOK：每个平台独立加密保存 Key 与配置） ---------- */
let apiPresets = {};
async function apiSettingsForm(onBack = null, initialProvider = null) {
  const backCb = typeof onBack === "function" ? onBack : null;
  let d;
  try { d = await api("GET", "/api/settings/api"); } catch (e) { toast(e.message, true); return; }
  apiPresets = d.presets;
  const savedProviders = d.providers || {};
  const defaultProv = apiPresets.deepseek ? "deepseek" : Object.keys(apiPresets)[0];
  const activeProv = (d.settings && apiPresets[d.settings.provider]) ? d.settings.provider : defaultProv;
  const selectedProv = (initialProvider && apiPresets[initialProvider]) ? initialProvider : activeProv;
  const savedKeysList = Object.entries(savedProviders).filter(([k, v]) => apiPresets[k] && v && v.has_key);

  const todayTok = (d.today_input_tokens || 0) + (d.today_output_tokens || 0);
  showModal(`
    <h2>⚙️ API 设置（自带 Key / BYOK）</h2>
    <p class="muted">每个平台独立加密保存各自的 API Key、Base URL 与模型，切换平台互不覆盖、绝不混用。今日已用 <b>${d.used_today}/${d.daily_limit}</b> 次${todayTok > 0 ? ` · 今日累计消耗 <b>${todayTok.toLocaleString()}</b> tokens` : ""}。</p>
    ${savedKeysList.length ? `<div class="row" style="margin:6px 0 10px;gap:6px;align-items:center">
      <span class="muted" style="font-size:12px">已存 Key 平台：</span>
      ${savedKeysList.map(([k, v]) => {
        const shortLbl = (apiPresets[k].label || k).split(/[（(]/)[0].trim();
        const isAct = d.settings && d.settings.provider === k && d.settings.has_key;
        return `<button type="button" class="sm chip ${selectedProv === k ? "on" : ""}" data-quick-prov="${esc(k)}" title="切换到 ${esc(apiPresets[k].label)}">${esc(shortLbl)} ${esc(v.key_masked)}${isAct ? " · 当前" : ""}</button>`;
      }).join("")}
    </div>` : ""}
    <label for="a_provider">服务商（共 ${Object.keys(apiPresets).length} 家官方最新端点，支持国内直连与海外平台）</label>
    <select id="a_provider">
      ${Object.entries(apiPresets).map(([v, pr]) => {
        const sp = savedProviders[v];
        const mark = (sp && sp.has_key) ? ` · ✓ 已存Key (${sp.key_masked})` : "";
        return `<option value="${v}" ${selectedProv === v ? "selected" : ""}>${esc(pr.label + mark)}</option>`;
      }).join("")}
    </select>
    <div id="a_tip" class="muted" style="margin:6px 0 4px;color:var(--accent);font-size:12.5px"></div>
    ${field("Base URL（须 https://，粘贴完整端点会自动规范化）", "a_base", "")}
    <label for="a_model">模型名（可手动输入、点下方推荐模型，或拉取当前账号真实可用模型）</label>
    <div class="row">
      <input id="a_model" value="" style="flex:1">
      <button id="a_fetchModels" type="button" title="调用当前平台官方 /models 接口实时查询可用模型">🔍 拉取可用模型</button>
    </div>
    <div id="a_modelChips" class="row" style="margin-top:7px;max-height:120px;overflow:auto"></div>
    <label for="a_key" id="a_key_label">API Key</label>
    <input id="a_key" type="password" autocomplete="off" placeholder="粘贴该平台的 API Key">
    <div class="err" id="ae2"></div>
    <div id="a_msg" style="color:var(--accent);font-size:13.5px;min-height:18px"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="a_save" type="button">💾 保存并启用</button>
      <button id="a_test" type="button">🔌 测试连接</button>
      <button class="danger" id="a_del" type="button" style="display:none">删除此平台 Key</button>
      <span class="sp"></span>
      <button data-close-modal type="button">${backCb ? "← 返回 AI 生成" : "关闭"}</button>
    </div>
  `, false, backCb);

  const vals = () => ({
    provider: $("#a_provider").value, base_url: $("#a_base").value.trim(),
    model: $("#a_model").value.trim(), api_key: $("#a_key").value.trim(),
  });
  function renderModelChips(list, labelPrefix = "推荐：") {
    const box = $("#a_modelChips");
    if (!box) return;
    if (!list || !list.length) { box.innerHTML = ""; return; }
    box.innerHTML = `<span class="muted" style="font-size:12px">${esc(labelPrefix)}</span>` +
      list.map(m => `<button type="button" class="sm chip" data-pick-model="${esc(m)}">${esc(m)}</button>`).join("");
    box.querySelectorAll("[data-pick-model]").forEach(b => b.addEventListener("click", () => {
      $("#a_model").value = b.dataset.pickModel;
      toast("已选择模型：" + b.dataset.pickModel);
    }));
  }
  function syncProviderUI(provKey) {
    const pr = apiPresets[provKey] || {};
    const sp = savedProviders[provKey] || null;
    const isAct = d.settings && d.settings.provider === provKey;
    const baseVal = (sp && sp.base_url) || (isAct && d.settings.base_url) || pr.base_url || "";
    const modelVal = (sp && sp.model) || (isAct && d.settings.model) || pr.model || "";
    const hasKey = !!(sp && sp.has_key);
    const keyMasked = hasKey ? sp.key_masked : "";

    $("#a_provider").value = provKey;
    $("#a_base").value = baseVal;
    $("#a_model").value = modelVal;
    $("#a_key").value = "";
    $("#a_key_label").textContent = hasKey
      ? `API Key（当前平台已保存 ${keyMasked}，留空保持不变）`
      : "API Key（当前平台未保存 Key，请填写）";
    $("#a_key").placeholder = hasKey
      ? "留空继续使用当前平台已保存的 Key，填新 Key 则替换"
      : `粘贴「${(pr.label || provKey).split(/[（(]/)[0].trim()}」的 API Key`;
    const delBtn = $("#a_del");
    if (delBtn) delBtn.style.display = hasKey ? "" : "none";
    const docLink = pr.doc_url ? ` · <a href="${esc(pr.doc_url)}" target="_blank" rel="noopener">官方文档 ↗</a>` : "";
    $("#a_tip").innerHTML = (pr.tip ? "💡 " + esc(pr.tip) : "") + docLink;
    renderModelChips(pr.models || [], "官方推荐：");
    $$("[data-quick-prov]").forEach(b => b.classList.toggle("on", b.dataset.quickProv === provKey));
    $("#ae2").textContent = "";
    $("#a_msg").textContent = "";
  }
  syncProviderUI(selectedProv);

  $("#a_provider").addEventListener("change", e => syncProviderUI(e.target.value));
  $$("[data-quick-prov]").forEach(b => b.addEventListener("click", () => syncProviderUI(b.dataset.quickProv)));
  $("#a_fetchModels").addEventListener("click", async () => {
    const b = $("#a_fetchModels");
    b.disabled = true; b.textContent = "拉取中…";
    $("#ae2").textContent = ""; $("#a_msg").textContent = "";
    try {
      const r = await api("POST", "/api/settings/api/models", vals());
      if (r.models && r.models.length) {
        renderModelChips(r.models, `实测可用 (${r.count})：`);
        if ($("#a_msg")) $("#a_msg").textContent = `✅ 已拉取 ${r.count} 个可用模型，点击上方标签即可填入。`;
      } else {
        if ($("#a_msg")) $("#a_msg").textContent = "该平台未返回模型列表，请手动填写模型名。";
      }
    } catch (e) { if ($("#ae2")) $("#ae2").textContent = e.message; }
    if (b.isConnected) { b.disabled = false; b.textContent = "🔍 拉取可用模型"; }
  });
  $("#a_save").addEventListener("click", async () => {
    $("#ae2").textContent = ""; $("#a_msg").textContent = "";
    const curProv = $("#a_provider").value;
    try {
      await api("PUT", "/api/settings/api", vals());
      if (aiJob.errorCode === "no_api_key") { aiJob.error = ""; aiJob.errorCode = ""; }
      if (aiSetJob.errorCode === "no_api_key") { aiSetJob.error = ""; aiSetJob.errorCode = ""; }
      if (aiExpandJob.errorCode === "no_api_key") { aiExpandJob.error = ""; aiExpandJob.errorCode = ""; }
      const shortLbl = ((apiPresets[curProv] && apiPresets[curProv].label) || curProv).split(/[（(]/)[0].trim();
      $("#a_msg").textContent = `✅ 已为「${shortLbl}」独立加密保存并设为当前使用平台。`;
      setTimeout(() => { if ($("#a_save")) apiSettingsForm(backCb, curProv); }, 600);
    } catch (e) { if ($("#ae2")) $("#ae2").textContent = e.message; }
  });
  $("#a_test").addEventListener("click", async () => {
    const b = $("#a_test"); b.disabled = true; b.textContent = "测试中…";
    $("#ae2").textContent = ""; $("#a_msg").textContent = "";
    try {
      const r = await api("POST", "/api/settings/api/test", vals());
      if ($("#a_msg")) $("#a_msg").textContent = "✅ " + r.message;
    } catch (e) { if ($("#ae2")) $("#ae2").textContent = e.message; }
    if (b.isConnected) { b.disabled = false; b.textContent = "🔌 测试连接"; }
  });
  $("#a_del").addEventListener("click", async () => {
    const curProv = $("#a_provider").value;
    const lbl = (apiPresets[curProv] && apiPresets[curProv].label) || curProv;
    if (!confirm(`删除「${lbl}」已保存的 API Key？（不影响其他平台已保存的 Key）`)) return;
    try {
      await api("DELETE", `/api/settings/api/key?provider=${encodeURIComponent(curProv)}`);
      apiSettingsForm(backCb, curProv);
    } catch (e) { if ($("#ae2")) $("#ae2").textContent = e.message; }
  });
}

/* ---------- AI 生成完整方案 & AI 单套续写分镜（草稿持久化 + 后台运行态保持） ---------- */
let aiJob = { running: false, startedAt: 0, error: "", errorCode: "", tickId: null, lastPlan: null };
let aiSetJob = { running: false, planId: null, startedAt: 0, error: "", errorCode: "", tickId: null };
let aiExpandDrafts = {};
let aiExpandJob = { running: false, setId: null, startedAt: 0, error: "", errorCode: "", tickId: null };

function loadAiDraft() {
  let pref = {}, saved = null;
  try { pref = JSON.parse(localStorage.getItem("spw_ai_pref") || "{}") || {}; } catch (_) {}
  try { saved = JSON.parse(localStorage.getItem("spw_ai_draft") || "null"); } catch (_) {}
  if (saved && typeof saved === "object") {
    return {
      work: saved.work || "", characters: saved.characters || "", costumes: saved.costumes || "",
      styles: Array.isArray(saved.styles) ? saved.styles : ["还原"],
      style_free: saved.style_free || "",
      location: saved.location ?? pref.location ?? "",
      model_count: saved.model_count || pref.model_count || "单模特",
      equipment: saved.equipment ?? pref.equipment ?? "",
      budget: saved.budget ?? pref.budget ?? "",
      existing_props: saved.existing_props || "",
      extra: saved.extra || "",
    };
  }
  return {
    work: "", characters: "", costumes: "", styles: ["还原"], style_free: "",
    location: pref.location || "", model_count: pref.model_count || "单模特",
    equipment: pref.equipment || "", budget: pref.budget || "",
    existing_props: "", extra: "",
  };
}

function saveAiDraft(draft) {
  localStorage.setItem("spw_ai_draft", JSON.stringify(draft));
}

function clearAiCharacterDraft() {
  const cur = loadAiDraft();
  saveAiDraft({
    ...cur,
    work: "", characters: "", costumes: "", styles: ["还原"],
    style_free: "", existing_props: "", extra: "",
  });
}

function renderAiErrorInModal() {
  const errEl = $("#ge");
  if (!errEl) return;
  if (!aiJob.error) { errEl.textContent = ""; return; }
  errEl.innerHTML = esc(aiJob.error) + (aiJob.errorCode === "no_api_key"
    ? ' <a href="#" id="g_toset">前往 API 设置</a>' : "");
  if ($("#g_toset")) {
    $("#g_toset").addEventListener("click", ev => {
      ev.preventDefault();
      apiSettingsForm(() => aiGenerateForm());
    });
  }
}

function syncAiJobUI() {
  const sec = aiJob.running ? Math.floor((Date.now() - aiJob.startedAt) / 1000) : 0;
  const topBtn = $("#aiBtn");
  if (topBtn) topBtn.textContent = aiJob.running ? `⏳ 生成中 ${sec}s` : "✨ AI 生成";
  const listBtn = $("#aiGen2");
  if (listBtn) listBtn.textContent = aiJob.running ? `⏳ AI 生成中 ${sec}s…` : "✨ AI 生成方案";
  const goBtn = $("#g_go");
  if (goBtn) {
    goBtn.disabled = aiJob.running;
    goBtn.textContent = aiJob.running ? `⏳ AI 策划中… 已耗时 ${sec}s（可关闭后台继续）` : "✨ 开始策划";
  }
  const clrBtn = $("#g_clear");
  if (clrBtn) clrBtn.disabled = aiJob.running;
  const doneBox = $("#g_last_done");
  if (doneBox) {
    if (!aiJob.running && aiJob.lastPlan) {
      const uTxt = aiJob.lastPlan.usage ? formatAiUsageShort(aiJob.lastPlan.usage) : "";
      doneBox.innerHTML = `<div class="row" style="margin:6px 0 10px;padding:8px 10px;border-radius:10px;background:var(--bg2,rgba(127,127,127,.08));align-items:center">
        <span style="font-size:13px">✅ 最近已生成：<b>${esc(aiJob.lastPlan.title || "新方案")}</b>${uTxt ? `<br><span class="muted" style="font-size:12px">📊 ${esc(uTxt)}</span>` : ""}</span>
        <span class="sp"></span>
        <button class="sm" id="g_open_last" type="button">查看该方案</button>
      </div>`;
      $("#g_open_last").addEventListener("click", () => {
        const pid = aiJob.lastPlan && aiJob.lastPlan.id;
        closeModal(true);
        if (pid) openPlan(pid);
      });
    } else {
      doneBox.innerHTML = "";
    }
  }
  renderAiErrorInModal();
}

function aiGenerateForm() {
  const styleOpts = ["还原", "甜妹", "帅气张力", "电影感", "日系清新", "暗黑战损", "日常氛围"];
  const draft = loadAiDraft();
  showModal(`
    <h2>✨ AI 策划完整拍摄方案</h2>
    <p class="muted">自动生成选景布景、多套造型打光、含景别/曝光参数/引导词的分镜脚本与道具清单。草稿与生成进度自动保留，关闭窗口或去改 API 设置也不会丢失。</p>
    <div id="g_last_done"></div>
    <div class="form-2col">
      <div>${field("作品名", "g_work", draft.work, 0, "如：鸣潮 / 原神 / 碧蓝档案")}</div>
      <div>${field("角色 *（多个用逗号分隔）", "g_characters", draft.characters, 0, "如：莉莉")}</div>
    </div>
    ${field("服装", "g_costumes", draft.costumes, 0, "如：初始常服 + 轻甲")}
    <label>想要的风格（每种各出一套）</label>
    <div class="row" style="margin-bottom:6px">
      ${styleOpts.map(st => `<label style="display:inline-flex;gap:5px;align-items:center;margin:2px 8px 2px 0;cursor:pointer">
        <input type="checkbox" class="g_style" value="${st}" ${draft.styles.includes(st) ? "checked" : ""}>${st}</label>`).join("")}
    </div>
    ${field("自定义风格（可留空）", "g_style_free", draft.style_free, 0, "如：雨夜赛博 / 复古胶片")}
    <div class="form-2col">
      <div>${field("拍摄地点 / 场地", "g_location", draft.location, 0, "如：本地影棚 / 废墟外景 / 白棚自搭")}</div>
      <div>
        <label for="g_models">模特人数</label>
        <select id="g_models">
          ${["单模特", "双模特", "单模特、双模特都拍", "多人团片"].map(v => `<option ${draft.model_count === v ? "selected" : ""}>${v}</option>`).join("")}
        </select>
      </div>
    </div>
    <div class="form-2col">
      <div>${field("相机镜头与灯光器材", "g_equip", draft.equipment, 0, "如：35/85 定焦，2 盏常亮灯 + 1 闪光灯")}</div>
      <div>${field("模特经验与预算", "g_budget", draft.budget, 0, "如：有经验，预算 500 元内")}</div>
    </div>
    ${field("已有道具（可留空）", "g_props", draft.existing_props, 0, "如：已有假发和武器，其余请 AI 补充")}
    ${field("其他要求（可留空）", "g_extra", draft.extra, 1, "如：偏竖构图适配小红书、突出角色反差感…")}
    <div class="err" id="ge"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="g_go" type="button">✨ 开始策划</button>
      <button id="g_set" type="button">⚙️ API 设置</button>
      <button id="g_clear" type="button" title="清空当前角色与需求草稿">🗑 清空草稿</button>
      <span class="sp"></span>
      <button data-close-modal type="button">关闭</button>
    </div>
  `, true);

  const readForm = () => ({
    work: $("#g_work").value, characters: $("#g_characters").value,
    costumes: $("#g_costumes").value,
    styles: $$(".g_style:checked").map(x => x.value),
    style_free: $("#g_style_free").value, location: $("#g_location").value,
    model_count: $("#g_models").value, equipment: $("#g_equip").value,
    budget: $("#g_budget").value, existing_props: $("#g_props").value,
    extra: $("#g_extra").value,
  });
  const persistNow = () => saveAiDraft(readForm());

  ["g_work", "g_characters", "g_costumes", "g_style_free", "g_location", "g_models", "g_equip", "g_budget", "g_props", "g_extra"].forEach(id => {
    const el = $("#" + id);
    if (el) {
      el.addEventListener("input", persistNow);
      el.addEventListener("change", persistNow);
    }
  });
  $$(".g_style").forEach(cb => cb.addEventListener("change", persistNow));

  $("#g_set").addEventListener("click", () => {
    persistNow();
    apiSettingsForm(() => aiGenerateForm());
  });
  $("#g_clear").addEventListener("click", () => {
    if (aiJob.running) return;
    aiJob.error = ""; aiJob.errorCode = ""; aiJob.lastPlan = null;
    clearAiCharacterDraft();
    aiGenerateForm();
    toast("已清空草稿（保留常用场地与器材）");
  });
  $("#g_go").addEventListener("click", async () => {
    if (aiJob.running) return;
    const body = readForm();
    saveAiDraft(body);
    if (!body.characters.trim()) {
      aiJob.error = "请至少填写一个角色";
      aiJob.errorCode = "";
      renderAiErrorInModal();
      return;
    }
    localStorage.setItem("spw_ai_pref", JSON.stringify({
      location: body.location, model_count: body.model_count,
      equipment: body.equipment, budget: body.budget,
    }));
    aiJob.running = true;
    aiJob.startedAt = Date.now();
    aiJob.error = "";
    aiJob.errorCode = "";
    if (aiJob.tickId) clearInterval(aiJob.tickId);
    aiJob.tickId = setInterval(syncAiJobUI, 1000);
    syncAiJobUI();
    try {
      const d = await api("POST", "/api/ai/generate", body);
      clearInterval(aiJob.tickId);
      aiJob.tickId = null;
      aiJob.running = false;
      aiJob.lastPlan = d.plan ? { id: d.plan.id, title: d.plan.title, usage: d.usage || null } : null;
      if (d.plan && d.usage) lastAiUsage = { planId: d.plan.id, action: "AI 策划完整方案", usage: d.usage };
      syncAiJobUI();
      if (!me) return;
      if ($("#g_go")) closeModal(true);
      const uShort = formatAiUsageShort(d.usage);
      const setCount = (d.plan && d.plan.sets) ? d.plan.sets.length : 0;
      const autoTip = d.auto_completed_sets ? `（自动续写补全 ${d.auto_completed_sets} 套）` : "";
      toast(`✨ AI 拍摄方案已生成（共 ${setCount} 套${autoTip}）！` + (uShort ? ` 本轮消耗：${uShort}` : ""), false, 7000);
      if (d.warnings && d.warnings.length) toast(d.warnings.join("；"), true, 7000);
      curPlan = d.plan;
      renderDetail();
    } catch (e) {
      clearInterval(aiJob.tickId);
      aiJob.tickId = null;
      aiJob.running = false;
      aiJob.error = e.message;
      aiJob.errorCode = e.code || "";
      syncAiJobUI();
      if (!$("#g_go")) toast("AI 生成失败：" + e.message, true);
    }
  });

  syncAiJobUI();
}

function aiExpandShotsForm(plan, setObj) {
  const key = String(setObj.id);
  const draft = aiExpandDrafts[key] || { count: "4", extra: "" };
  showModal(`
    <h2>✨ AI 续写分镜 · ${esc(setObj.name)}</h2>
    <p class="muted">将基于当前方案人设、打光与已有 ${setObj.shots.length} 张分镜，自动补充不重复的新创意镜头。</p>
    <label for="ex_cnt">补充张数</label>
    <select id="ex_cnt">
      ${["3", "4", "5"].map(v => `<option value="${v}" ${String(draft.count) === v ? "selected" : ""}>${v} 张</option>`).join("")}
    </select>
    ${field("补充方向（可选）", "ex_extra", draft.extra, 1, "如：多给几张 85mm 情绪特写和逆光轮廓镜头")}
    <div class="err" id="exe"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="ex_go" type="button">✨ 生成并追加</button>
      <button id="ex_set" type="button">⚙️ API 设置</button>
      <span class="sp"></span>
      <button data-close-modal type="button">取消</button>
    </div>
  `);
  const persistEx = () => {
    aiExpandDrafts[key] = { count: $("#ex_cnt").value, extra: $("#ex_extra").value };
  };
  $("#ex_cnt").addEventListener("change", persistEx);
  $("#ex_extra").addEventListener("input", persistEx);

  const syncExUI = () => {
    const btn = $("#ex_go");
    const isThis = aiExpandJob.running && aiExpandJob.setId === setObj.id;
    if (btn) {
      btn.disabled = aiExpandJob.running;
      const sec = isThis ? Math.floor((Date.now() - aiExpandJob.startedAt) / 1000) : 0;
      btn.textContent = isThis ? `⏳ 正在续写分镜… ${sec}s` : (aiExpandJob.running ? "⏳ 另一套正在续写中…" : "✨ 生成并追加");
    }
    const errEl = $("#exe");
    if (errEl) {
      errEl.textContent = (aiExpandJob.setId === setObj.id && aiExpandJob.error) ? aiExpandJob.error : "";
    }
  };
  syncExUI();

  $("#ex_set").addEventListener("click", () => {
    persistEx();
    apiSettingsForm(() => aiExpandShotsForm(plan, setObj));
  });
  $("#ex_go").addEventListener("click", async () => {
    if (aiExpandJob.running) return;
    persistEx();
    aiExpandJob.running = true;
    aiExpandJob.setId = setObj.id;
    aiExpandJob.startedAt = Date.now();
    aiExpandJob.error = "";
    if (aiExpandJob.tickId) clearInterval(aiExpandJob.tickId);
    aiExpandJob.tickId = setInterval(syncExUI, 1000);
    syncExUI();
    try {
      const d = await api("POST", `/api/plans/${plan.id}/sets/${setObj.id}/ai-shots`, {
        count: +aiExpandDrafts[key].count, extra: aiExpandDrafts[key].extra,
      });
      clearInterval(aiExpandJob.tickId);
      aiExpandJob.tickId = null;
      aiExpandJob.running = false;
      delete aiExpandDrafts[key];
      if (!me) return;
      if (d.plan && d.usage) lastAiUsage = { planId: d.plan.id, action: "AI 续写分镜", usage: d.usage };
      if ($("#ex_go")) closeModal(true);
      const uShort = formatAiUsageShort(d.usage);
      toast(`已成功追加 ${d.added} 张新分镜！` + (uShort ? ` 本轮消耗：${uShort}` : ""), false, 6500);
      curPlan = d.plan;
      renderDetail();
    } catch (e) {
      clearInterval(aiExpandJob.tickId);
      aiExpandJob.tickId = null;
      aiExpandJob.running = false;
      aiExpandJob.error = e.message;
      syncExUI();
      if (!$("#ex_go")) toast("AI 续写分镜失败：" + e.message, true);
    }
  });
}

function loadAiSetDraft(planId) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem("spw_ai_set_drafts") || "{}") || {}; } catch (_) {}
  const d = all[String(planId)];
  return (d && typeof d === "object")
    ? {
      style: d.style || "", costume: d.costume || "", lighting_hint: d.lighting_hint || "",
      shot_count: String(d.shot_count || "5"), extra: d.extra || "",
      add_props: d.add_props !== false,
    }
    : { style: "", costume: "", lighting_hint: "", shot_count: "5", extra: "", add_props: true };
}

function saveAiSetDraft(planId, draft) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem("spw_ai_set_drafts") || "{}") || {}; } catch (_) {}
  all[String(planId)] = draft;
  localStorage.setItem("spw_ai_set_drafts", JSON.stringify(all));
}

function clearAiSetDraft(planId) {
  let all = {};
  try { all = JSON.parse(localStorage.getItem("spw_ai_set_drafts") || "{}") || {}; } catch (_) {}
  delete all[String(planId)];
  localStorage.setItem("spw_ai_set_drafts", JSON.stringify(all));
}

function syncAiSetJobUI() {
  const sec = aiSetJob.running ? Math.floor((Date.now() - aiSetJob.startedAt) / 1000) : 0;
  const isCur = aiSetJob.running && curPlan && aiSetJob.planId === curPlan.id;
  $$("[data-ai-add-set]").forEach(btn => {
    btn.textContent = isCur ? `⏳ AI 生成新套系中 ${sec}s…` : "✨ AI 生成新一套";
  });
  const goBtn = $("#as_go");
  if (goBtn) {
    const modalPlanId = Number(goBtn.dataset.planId || 0);
    const isThis = aiSetJob.running && aiSetJob.planId === modalPlanId;
    goBtn.disabled = aiSetJob.running;
    goBtn.textContent = isThis
      ? `⏳ AI 策划新套系中… 已耗时 ${sec}s（可关闭后台继续）`
      : (aiSetJob.running ? "⏳ 另一套系正在生成中…" : "✨ AI 生成并加入方案");
  }
  const clrBtn = $("#as_clear");
  if (clrBtn) clrBtn.disabled = aiSetJob.running;
  const errEl = $("#ase");
  if (errEl) {
    const modalPlanId = Number(($("#as_go") && $("#as_go").dataset.planId) || 0);
    if (aiSetJob.planId === modalPlanId && aiSetJob.error) {
      errEl.innerHTML = esc(aiSetJob.error) + (aiSetJob.errorCode === "no_api_key"
        ? ' <a href="#" id="as_toset">前往 API 设置</a>' : "");
      if ($("#as_toset")) {
        $("#as_toset").addEventListener("click", ev => {
          ev.preventDefault();
          if (curPlan) apiSettingsForm(() => aiAddSetForm(curPlan));
        });
      }
    } else {
      errEl.textContent = "";
    }
  }
}

function aiAddSetForm(plan) {
  if (!plan) return;
  const styleChips = ["还原", "甜妹", "帅气张力", "电影感", "日系清新", "暗黑战损", "赛博夜景", "日常氛围"];
  const draft = loadAiSetDraft(plan.id);
  showModal(`
    <h2>✨ AI 生成新一套（风格 / 服装）</h2>
    <p class="muted">基于当前方案「${esc(plan.title)}」（已有 ${plan.sets.length} 套）复用场地、自动设计差异化造型打光、灯位预设与完整分镜；草稿与生成进度自动保留。</p>
    <label>快捷选择风格（点击填入，也可自定义）</label>
    <div class="row" style="margin-bottom:8px;gap:6px">
      ${styleChips.map(st => `<button type="button" class="sm chip" data-as-chip="${esc(st)}">${esc(st)}</button>`).join("")}
    </div>
    ${field("新套系风格 / 主题 *", "as_style", draft.style, 0, "如：暗黑战损 / 甜妹私服 / 赛博夜景 / 海边日落")}
    ${field("服装 / 造型变化（可选）", "as_costume", draft.costume, 0, "如：脱掉外套换无袖常服、加贝雷帽与眼镜…")}
    <div class="form-2col">
      <div>${field("布光与氛围倾向（可选）", "as_light", draft.lighting_hint, 0, "如：青橙暗调逆光 / 日系高调白棚")}</div>
      <div>
        <label for="as_cnt">生成分镜张数</label>
        <select id="as_cnt">
          ${["4", "5", "6", "8"].map(v => `<option value="${v}" ${String(draft.shot_count) === v ? "selected" : ""}>${v} 张</option>`).join("")}
        </select>
      </div>
    </div>
    ${field("补充要求（可选）", "as_extra", draft.extra, 1, "如：偏 85mm 情绪特写和互动镜头、加入雨伞道具…")}
    <label style="display:inline-flex;gap:6px;align-items:center;margin-top:4px;cursor:pointer">
      <input type="checkbox" id="as_props" ${draft.add_props ? "checked" : ""}>同步补充本套所需新道具到道具清单（自动去重）
    </label>
    <div class="err" id="ase"></div>
    <div class="row" style="margin-top:12px">
      <button class="primary" id="as_go" data-plan-id="${plan.id}" type="button">✨ AI 生成并加入方案</button>
      <button id="as_set" type="button">⚙️ API 设置</button>
      <button id="as_clear" type="button">🗑 清空草稿</button>
      <span class="sp"></span>
      <button data-close-modal type="button">关闭</button>
    </div>
  `, true);

  const readAsForm = () => ({
    style: $("#as_style").value,
    costume: $("#as_costume").value,
    lighting_hint: $("#as_light").value,
    shot_count: $("#as_cnt").value,
    extra: $("#as_extra").value,
    add_props: $("#as_props").checked,
  });
  const persistAs = () => saveAiSetDraft(plan.id, readAsForm());

  ["as_style", "as_costume", "as_light", "as_cnt", "as_extra", "as_props"].forEach(id => {
    const el = $("#" + id);
    if (el) {
      el.addEventListener("input", persistAs);
      el.addEventListener("change", persistAs);
    }
  });
  $$("[data-as-chip]").forEach(b => b.addEventListener("click", () => {
    $("#as_style").value = b.dataset.asChip;
    persistAs();
  }));
  $("#as_set").addEventListener("click", () => {
    persistAs();
    apiSettingsForm(() => aiAddSetForm(plan));
  });
  $("#as_clear").addEventListener("click", () => {
    if (aiSetJob.running) return;
    aiSetJob.error = ""; aiSetJob.errorCode = "";
    clearAiSetDraft(plan.id);
    aiAddSetForm(plan);
    toast("已清空新套系草稿");
  });
  $("#as_go").addEventListener("click", async () => {
    if (aiSetJob.running) return;
    const body = readAsForm();
    saveAiSetDraft(plan.id, body);
    if (!body.style.trim()) {
      aiSetJob.planId = plan.id;
      aiSetJob.error = "请填写或选择一个新套系风格";
      aiSetJob.errorCode = "";
      syncAiSetJobUI();
      return;
    }
    aiSetJob.running = true;
    aiSetJob.planId = plan.id;
    aiSetJob.startedAt = Date.now();
    aiSetJob.error = "";
    aiSetJob.errorCode = "";
    if (aiSetJob.tickId) clearInterval(aiSetJob.tickId);
    aiSetJob.tickId = setInterval(syncAiSetJobUI, 1000);
    syncAiSetJobUI();
    try {
      const d = await api("POST", `/api/plans/${plan.id}/ai-sets`, {
        style: body.style,
        costume: body.costume,
        lighting_hint: body.lighting_hint,
        shot_count: +body.shot_count,
        extra: body.extra,
        add_props: body.add_props,
      });
      clearInterval(aiSetJob.tickId);
      aiSetJob.tickId = null;
      aiSetJob.running = false;
      clearAiSetDraft(plan.id);
      syncAiSetJobUI();
      if (!me) return;
      if (d.plan && d.usage) lastAiUsage = { planId: d.plan.id, action: `AI 生成新套系 · ${d.set_name || ""}`, usage: d.usage };
      if ($("#as_go")) closeModal(true);
      const propMsg = d.added_props ? `、${d.added_props} 项新道具` : "";
      const uShort = formatAiUsageShort(d.usage);
      toast(`✨ 已生成「${d.set_name}」（${d.added_shots} 张分镜${propMsg}）！` + (uShort ? ` 本轮消耗：${uShort}` : ""), false, 6500);
      if (d.set_id) activeSetByPlan[String(plan.id)] = d.set_id;
      curPlan = d.plan;
      renderDetail();
      const targetEl = $("#setTabsBar") || (d.set_id ? $(`[data-set-card="${d.set_id}"]`) : null);
      if (targetEl) targetEl.scrollIntoView({ behavior: "smooth", block: "start" });
    } catch (e) {
      clearInterval(aiSetJob.tickId);
      aiSetJob.tickId = null;
      aiSetJob.running = false;
      aiSetJob.error = e.message;
      aiSetJob.errorCode = e.code || "";
      syncAiSetJobUI();
      if (!$("#as_go")) toast("AI 生成新套系失败：" + e.message, true);
    }
  });

  syncAiSetJobUI();
}

/* ---------- 方案 PDF 导出（A4 矢量排版，纯方案内容，无配置文件） ---------- */
function buildPdfPlanHtml(p, opts) {
  const setDiag = Diagrams.parseDiagram(p.diagram_json, () => Diagrams.defaultSetDiagram(p));
  const hasMeta = p.shoot_date || p.location || p.call_time || p.crew || p.budget;
  const nowStr = new Date().toLocaleDateString("zh-CN");

  const renderPdfShot = (sh, i) => {
    const media = (opts.refImg && sh.ref_image)
      ? `<img class="shot-ref-img" src="${esc(sh.ref_image)}" alt="${esc(sh.title)}">`
      : Diagrams.storyboardSVG(sh, p);
    return `<div class="shot">
      <div class="shot-head">
        <span class="shot-num">#${String(i + 1).padStart(2, "0")}</span>
        <h4>${sh.done ? "☑ " : "☐ "}${esc(sh.title)}</h4>
        ${sh.duration_min ? `<span class="tag meta">${sh.duration_min}m</span>` : ""}
      </div>
      <div class="shot-media">${media}</div>
      <div class="shot-badges">
        ${sh.shot_size ? `<span class="tag char">${esc(sh.shot_size)}</span>` : ""}
        ${sh.focal ? `<span class="tag meta">${esc(sh.focal)}</span>` : ""}
        ${sh.aspect ? `<span class="tag meta">${esc(sh.aspect)}</span>` : ""}
        ${sh.camera_params ? `<span class="tag meta">${esc(sh.camera_params)}</span>` : ""}
      </div>
      <div class="kv">
        ${sh.camera ? `<b>机位</b> ${esc(sh.camera)}<br>` : ""}
        ${sh.composition ? `<b>构图</b> ${esc(sh.composition)}<br>` : ""}
        ${sh.pose ? `<b>姿势</b> ${esc(sh.pose)}` : ""}
      </div>
      ${sh.guide ? `<div class="guide">🎤 引导词：「${esc(sh.guide)}」</div>` : ""}
    </div>`;
  };

  return `<article class="pdf-plan">
    <div class="pdf-header">
      <h1>🎬 ${esc(p.title)}</h1>
      <div class="pdf-sub">
        ${esc(p.work || "拍摄方案")}${p.costumes ? " · " + esc(p.costumes) : ""}
        ${p.characters.length ? " ｜ 角色：" + esc(p.characters.join(" / ")) : ""}
        ｜ 状态：${esc(p.status)}
        ${p.total_min ? ` ｜ 预计总耗时 ${p.total_min} 分钟` : ""}
      </div>
    </div>

    ${hasMeta ? `<div class="callsheet-meta">
      ${p.shoot_date ? `<div class="cs-item"><div class="cs-k">📅 拍摄日期</div><div class="cs-v">${esc(p.shoot_date)}</div></div>` : ""}
      ${p.call_time ? `<div class="cs-item"><div class="cs-k">⏰ 集合时间</div><div class="cs-v">${esc(p.call_time)}</div></div>` : ""}
      ${p.location ? `<div class="cs-item"><div class="cs-k">📍 场地 / 影棚</div><div class="cs-v">${esc(p.location)}</div></div>` : ""}
      ${p.crew ? `<div class="cs-item"><div class="cs-k">👥 人员</div><div class="cs-v">${esc(p.crew)}</div></div>` : ""}
      ${p.budget ? `<div class="cs-item"><div class="cs-k">💰 预算</div><div class="cs-v">${esc(p.budget)}</div></div>` : ""}
    </div>` : ""}

    ${(opts.overview && p.overview) ? `<div class="pdf-block">
      <div class="pdf-section-title">方案概览</div>
      <pre class="wrap">${esc(p.overview)}</pre>
    </div>` : ""}

    ${(opts.refGallery && p.ref_gallery && p.ref_gallery.length) ? `<div class="pdf-block">
      <div class="pdf-section-title">角色例图参考（${p.ref_gallery.length} 张）</div>
      <div class="pdf-refs">
        ${p.ref_gallery.map(rg => `<div class="pdf-ref-item">
          ${rg.image ? `<img src="${esc(rg.image)}" alt="${esc(rg.title)}">` : ""}
          <div style="font-size:11.5px;font-weight:700">[${esc(rg.platform)}] ${esc(rg.title)}</div>
          ${rg.note ? `<div class="muted" style="font-size:10.5px;margin-top:2px">${esc(rg.note)}</div>` : ""}
        </div>`).join("")}
      </div>
    </div>` : ""}

    ${opts.setDiag ? `<div class="pdf-block">
      <div class="pdf-section-title">场地与布景俯视图</div>
      <div class="diagram-box"><div class="diagram">${Diagrams.renderDiagramSVG(setDiag)}</div></div>
      ${p.set_desc ? `<pre class="wrap">${esc(p.set_desc)}</pre>` : ""}
    </div>` : ""}

    ${(p.sets || []).map(s => {
      const lDiag = Diagrams.parseDiagram(s.lighting_json, () => Diagrams.lightingPreset(s.lighting_type, p.characters));
      return `<div class="card" data-set-card="${s.id}">
        <div class="pdf-section-title" style="margin-top:0">${esc(s.name)}（${s.shots.length} 镜）</div>
        ${opts.lighting ? `<div class="pdf-block">
          <div class="diagram-box"><div class="diagram">${Diagrams.renderDiagramSVG(lDiag)}</div></div>
          ${s.lighting_desc ? `<pre class="wrap">${esc(s.lighting_desc)}</pre>` : ""}
        </div>` : ""}
        ${opts.shots && s.shots.length ? `<div class="grid" style="margin-top:8px">${s.shots.map(renderPdfShot).join("")}</div>` : ""}
      </div>`;
    }).join("")}

    ${(opts.shots && p.loose_shots && p.loose_shots.length) ? `<div class="card">
      <div class="pdf-section-title" style="margin-top:0">其他分镜（${p.loose_shots.length} 镜）</div>
      <div class="grid">${p.loose_shots.map(renderPdfShot).join("")}</div>
    </div>` : ""}

    ${(opts.props && p.props && p.props.length) ? (() => {
      const { styles, resolve } = propStyleBuckets(p);
      const hasGroups = styles.length > 0 && p.props.some(pr => resolve(pr) !== "通用");
      if (!hasGroups) {
        return `<div class="pdf-block card">
          <div class="pdf-section-title" style="margin-top:0">道具与筹备清单（${p.props.length} 项）</div>
          <div class="pdf-props">
            ${p.props.map(pr => `<div class="pdf-prop-item">${pr.done ? "☑" : "☐"} ${esc(pr.name)} <span class="muted">(${esc(pr.category)})</span></div>`).join("")}
          </div>
        </div>`;
      }
      const groups = [...styles, "通用"].map(g => {
        const items = p.props.filter(pr => resolve(pr) === g);
        if (!items.length) return "";
        return `<div style="margin-top:8px">
          <div style="font-size:12px;font-weight:700;color:#4a6075;margin-bottom:4px">${g === "通用" ? "通用筹备" : esc(g)}（${items.length}）</div>
          <div class="pdf-props">${items.map(pr => `<div class="pdf-prop-item">${pr.done ? "☑" : "☐"} ${esc(pr.name)} <span class="muted">(${esc(pr.category)})</span></div>`).join("")}</div>
        </div>`;
      }).join("");
      return `<div class="pdf-block card">
        <div class="pdf-section-title" style="margin-top:0">道具与筹备清单（按风格分类 · ${p.props.length} 项）</div>
        ${groups}
      </div>`;
    })() : ""}

    ${(opts.notes && (p.order_desc || p.pitfalls || p.notes)) ? `<div class="card">
      ${p.order_desc ? `<div class="pdf-block"><div class="pdf-section-title" style="margin-top:0">拍摄顺序</div><pre class="wrap">${esc(p.order_desc)}</pre></div>` : ""}
      ${p.pitfalls ? `<div class="pdf-block"><div class="pdf-section-title">避坑清单</div><pre class="wrap">${esc(p.pitfalls)}</pre></div>` : ""}
      ${p.notes ? `<div class="pdf-block"><div class="pdf-section-title">备注</div><pre class="wrap">${esc(p.notes)}</pre></div>` : ""}
    </div>` : ""}

    <div class="pdf-footer">拍摄方案库 · 导出日期 ${nowStr}</div>
  </article>`;
}

async function exportPlansAsPdf(planDetails, fileTitle, opts = {}) {
  const cfg = {
    overview: true, refGallery: true, setDiag: true, lighting: true,
    shots: true, refImg: true, props: true, notes: true, ...opts,
  };
  const area = $("#printArea");
  area.innerHTML = planDetails.map(p => buildPdfPlanHtml(p, cfg)).join("");
  // 等待参考图加载完毕再拉起 PDF 打印窗口
  const imgs = [...area.querySelectorAll("img")];
  if (imgs.length) {
    await Promise.all(imgs.map(img => img.complete ? Promise.resolve() : new Promise(res => {
      img.onload = res; img.onerror = res; setTimeout(res, 4000);
    })));
  }
  const prevTitle = document.title;
  document.title = fileTitle || "拍摄方案";
  document.body.classList.add("printing-custom");
  const cleanup = () => {
    document.body.classList.remove("printing-custom");
    document.title = prevTitle;
    area.innerHTML = "";
    window.removeEventListener("afterprint", cleanup);
  };
  window.addEventListener("afterprint", cleanup);
  setTimeout(() => { window.print(); }, 60);
}

async function openPdfExportModal() {
  let list = plans;
  if (!list.length && !curPlan) {
    try {
      const d = await api("GET", "/api/plans");
      list = d.plans || [];
      plans = list;
    } catch (e) { toast(e.message, true); return; }
  }
  if (!list.length && !curPlan) {
    toast("当前还没有可导出的方案", true);
    return;
  }
  const items = curPlan
    ? [curPlan, ...list.filter(x => x.id !== curPlan.id)]
    : list;
  const preChecked = id => curPlan ? (id === curPlan.id) : true;

  showModal(`
    <h2>📄 导出方案 PDF</h2>
    <p class="muted">将所选拍摄方案排版为 A4 矢量 PDF（含高清矢量布景图、打光图与分镜表；在系统打印弹窗选择「另存为 PDF」即可保存，不导出任何账号或配置文件）。</p>
    <label>选择要导出的方案</label>
    <div style="max-height:180px;overflow:auto;border:1px solid var(--line);border-radius:9px;padding:8px 10px;background:var(--card-alt)">
      ${items.map(it => `<label style="display:flex;align-items:center;gap:8px;margin:4px 0;color:var(--ink);cursor:pointer">
        <input type="checkbox" class="pdf_pick" value="${it.id}" ${preChecked(it.id) ? "checked" : ""}>
        <span style="flex:1"><b>${esc(it.title)}</b> <span class="muted">${esc(it.work || "")}</span></span>
      </label>`).join("")}
    </div>
    <label>导出内容板块</label>
    <div class="row" style="margin-top:4px">
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_ov" checked> 概览与通告</label>
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_rg" checked> 角色例图参考</label>
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_set" checked> 布景俯视图</label>
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_light" checked> 打光灯位图</label>
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_shots" checked> 分镜脚本</label>
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_ref" checked> 优先显示参考图</label>
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_props" checked> 道具清单</label>
      <label style="display:inline-flex;gap:5px;align-items:center;margin:2px 10px 2px 0;cursor:pointer"><input type="checkbox" id="po_notes" checked> 顺序与避坑</label>
    </div>
    <div class="err" id="pdf_err"></div>
    <div class="row" style="margin-top:14px">
      <button class="primary" id="pdf_go" type="button">📄 生成并保存 PDF</button>
      <button data-close-modal type="button">取消</button>
    </div>
  `);

  $("#pdf_go").addEventListener("click", async () => {
    const ids = $$(".pdf_pick:checked").map(x => +x.value);
    if (!ids.length) { $("#pdf_err").textContent = "请至少选择一个方案"; return; }
    const btn = $("#pdf_go");
    btn.disabled = true; btn.textContent = "正在准备 PDF 排版…";
    try {
      const details = [];
      for (const id of ids) {
        if (curPlan && curPlan.id === id) details.push(curPlan);
        else details.push((await api("GET", "/api/plans/" + id)).plan);
      }
      const opts = {
        overview: $("#po_ov").checked, refGallery: $("#po_rg").checked,
        setDiag: $("#po_set").checked,
        lighting: $("#po_light").checked, shots: $("#po_shots").checked,
        refImg: $("#po_ref").checked, props: $("#po_props").checked,
        notes: $("#po_notes").checked,
      };
      const fname = details.length === 1
        ? `${details[0].title}-拍摄方案`
        : `${me ? me.username + "-" : ""}拍摄方案合集(${details.length}份)`;
      closeModal();
      await exportPlansAsPdf(details, fname, opts);
    } catch (e) {
      $("#pdf_err").textContent = e.message;
      btn.disabled = false; btn.textContent = "📄 生成并保存 PDF";
    }
  });
}

/* ---------- 顶部全局事件与启动 ---------- */
$("#themeBtn").addEventListener("click", () => {
  applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
});
async function goHome() {
  closeModal(true);
  const lb = $("#lightbox");
  if (lb) { lb.style.display = "none"; lb.innerHTML = ""; }
  const os = $("#onsite");
  if (os && os.style.display !== "none") { os.style.display = "none"; os.innerHTML = ""; }
  if (readonlyMode || /^\/share\//.test(location.pathname)) {
    readonlyMode = false;
    curPlan = null;
    if (history.pushState) history.pushState(null, "", "/");
    document.title = "拍摄方案库 · 分镜 · 布光 · 现场提词";
    try {
      const d = await api("GET", "/api/me");
      if (d.user) {
        me = d.user;
        filter = { q: "", character: "", status: "" };
        await loadPlans();
        window.scrollTo({ top: 0, behavior: "smooth" });
        return;
      }
    } catch (_) {}
    me = null;
    renderAuth();
    window.scrollTo({ top: 0, behavior: "smooth" });
    return;
  }
  if (me) {
    filter = { q: "", character: "", status: "" };
    try {
      await loadPlans();
    } catch (e) {
      if (e && e.status === 401) { me = null; renderAuth(); return; }
      toast("返回主界面失败：" + (e.message || e), true);
    }
    window.scrollTo({ top: 0, behavior: "smooth" });
  } else {
    renderAuth();
    window.scrollTo({ top: 0, behavior: "smooth" });
  }
}

$("#brandHome").addEventListener("click", () => { goHome(); });
$("#brandHome").addEventListener("keydown", e => {
  if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goHome(); }
});
$("#logoutBtn").addEventListener("click", async () => {
  await api("POST", "/api/logout");
  me = null;
  aiJob.lastPlan = null; aiJob.error = ""; aiJob.errorCode = "";
  aiSetJob.error = ""; aiSetJob.errorCode = "";
  aiExpandDrafts = {}; aiExpandJob.error = ""; aiExpandJob.errorCode = "";
  toast("已退出登录");
  renderAuth();
});
$("#exportBtn").addEventListener("click", () => openPdfExportModal());
$("#aiBtn").addEventListener("click", () => aiGenerateForm());
$("#apiBtn").addEventListener("click", () => apiSettingsForm(null));

(async () => {
  initTheme();
  const m = location.pathname.match(/^\/share\/([A-Za-z0-9_-]{12,64})$/);
  if (m) {
    readonlyMode = true;
    try {
      const d = await api("GET", "/api/share/" + m[1]);
      curPlan = d.plan;
      document.title = `${curPlan.title} · 拍摄方案分享`;
      renderDetail();
    } catch (e) {
      $("#app").innerHTML = `<div class="card empty-state">
        <div class="big-ico">🔒</div>
        <h3>${esc(e.message)}</h3>
        <p class="muted">该分享链接可能已被方案作者关闭或重置。</p>
      </div>`;
    }
    return;
  }
  try {
    const d = await api("GET", "/api/me");
    if (d.user) { me = d.user; await loadPlans(); }
    else renderAuth();
  } catch (e) {
    renderAuth();
  }
})();

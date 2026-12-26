"use strict";
/* 动态角色分镜脚本图（关节人体姿态 + 自动道具图例引擎） + 可交互拖拽 2D 布景俯视图 & 打光灯位图引擎 */
(function (global) {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));

  const CHAR_COLORS = ["#2f7d57", "#2e6da4", "#8e5ea2", "#c06c38", "#168a7a"];
  const CHAR_LIGHT = ["#dff2e8", "#dceaf7", "#efe3f6", "#f8e8dc", "#daf1ee"];
  const CHAR_DARK = ["#1d543a", "#1c4870", "#5f3970", "#874720", "#0e5c52"];

  /* ---------- 可视宽度截断与排版辅助（杜绝长角色名重叠） ---------- */
  function charCols(ch) {
    const cp = ch.codePointAt(0) || 0;
    return (cp > 0x2e80 || (cp >= 0xfe00 && cp <= 0xffef)) ? 2 : 1;
  }
  function textCols(s) {
    let n = 0;
    for (const ch of String(s || "")) n += charCols(ch);
    return n;
  }
  function truncateCols(s, maxCols) {
    const str = String(s || "").trim();
    if (textCols(str) <= maxCols) return str;
    let out = "", cols = 0;
    for (const ch of str) {
      const w = charCols(ch);
      if (cols + w > maxCols - 2) break;
      out += ch;
      cols += w;
    }
    return out + "…";
  }
  function compactName(name, maxCols = 16) {
    const str = String(name || "").trim();
    if (textCols(str) <= maxCols) return str;
    const m = str.match(/^([^（(【\[]+)[（(【\[]/);
    if (m && m[1].trim() && textCols(m[1].trim()) >= 2 && textCols(m[1].trim()) <= maxCols) {
      return m[1].trim();
    }
    return truncateCols(str, maxCols);
  }

  function shouldShowHalo(plan) {
    if (!plan) return false;
    const text = `${plan.work || ""} ${plan.title || ""} ${plan.overview || ""}`;
    return /碧蓝档案|blue\s*archive|光环/i.test(text);
  }

  /* ---------- 否定子句清洗（杜绝「不要跑」「别笑太甜」「眼睛别闭」误触发姿态/表情） ---------- */
  function stripNegations(text) {
    return String(text || "")
      .replace(/(?:不要太|别太|不要|别|勿|不可|切忌|禁止|并非|不是|无需|不用|避免)[^，。；、！？!?\n」"”]{1,10}/g, " ");
  }

  /* ---------- 手持道具 / 帽子 / 情绪识别 ---------- */
  function detectProp(text) {
    if (/水枪|狙击|步枪|手枪|举枪|瞄准|射击|端枪|拔枪|枪/.test(text)) return "watergun";
    if (/剑|太刀|武士刀|长刀|佩剑|匕首|镰刀|大剑|持刀|握剑|持剑/.test(text)) return "sword";
    if (/武器/.test(text)) return "weapon";
    if (/法杖|魔杖|长枪|长矛|权杖/.test(text)) return "staff";
    if (/伞|阳伞|雨伞|油纸伞/.test(text)) return "umbrella";
    if (/花束|捧花|鲜花|手持花|玫瑰/.test(text)) return "flower";
    if (/拿书|捧书|看书|手账|笔记本|信封/.test(text)) return "book";
    if (/拿相机|举相机|复古相机/.test(text)) return "camera";
    return null;
  }

  function detectHat(shotText, planText) {
    const all = `${shotText} ${planText}`;
    if (/遮阳帽|草帽|太阳帽|宽檐帽|帽檐/.test(all)) return "sunhat";
    if (/贝雷帽|军帽|船帽|鸭舌帽|棒球帽|礼帽|帽子/.test(shotText)) return "cap";
    return null;
  }

  function detectMood(text) {
    const clean = stripNegations(text);
    if (/闭眼|闭目|沉睡|打盹|睡着/.test(clean)) return "closed";
    if (/坚定|锐利|冷酷|酷|冷笑|危险感|严肃|张力|战斗|战损|瞄准|不松懈|压迫|半眯|格挡|气场|压向镜头|挑衅|狠|锁定镜头/.test(clean)) return "determined";
    if (/爽朗|大笑|开心|甜美|微笑|笑|活泼|欢呼|比耶|俏皮/.test(clean)) return "smile";
    return "gentle";
  }

  /* ---------- AI 安全内联矢量图元清洗（第 3 层无限素材兜底） ---------- */
  const SAFE_SVG_TAGS = new Set(["path", "rect", "circle", "ellipse", "polygon", "polyline", "line", "g"]);
  const SAFE_SVG_ATTRS = new Set([
    "d", "x", "y", "width", "height", "rx", "ry", "cx", "cy", "r",
    "x1", "y1", "x2", "y2", "points", "fill", "stroke", "stroke-width",
    "stroke-linecap", "stroke-linejoin", "stroke-dasharray",
    "opacity", "fill-opacity", "stroke-opacity", "transform",
  ]);
  function sanitizePropSvg(raw) {
    const s = String(raw || "").trim();
    if (!s || s.indexOf("<") < 0 || s.length > 1200) return "";
    const low = s.toLowerCase();
    if (/<script|<foreignobject|<iframe|<image|<use|<style|javascript:|data:|url\(|expression\(|href/.test(low)) return "";
    const inner = s.replace(/^\s*<svg\b[^>]*>|<\/svg>\s*$/gi, "").trim();
    const out = [];
    const tagRe = /<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)([^<>]*?)(\/?)>/g;
    let m;
    while ((m = tagRe.exec(inner)) !== null) {
      const closing = m[1], tag = m[2].toLowerCase(), attrsRaw = m[3], selfClose = m[4];
      if (!SAFE_SVG_TAGS.has(tag)) return "";
      if (closing) { out.push(`</${tag}>`); continue; }
      const cleanAttrs = [];
      const attrRe = /([a-zA-Z][a-zA-Z0-9-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
      let am;
      while ((am = attrRe.exec(attrsRaw)) !== null) {
        const k = am[1].toLowerCase();
        const v = String(am[2] !== undefined ? am[2] : am[3]).trim();
        if (!SAFE_SVG_ATTRS.has(k) || k.startsWith("on")) continue;
        if (/javascript:|url\(|expression\(|[<>"]/i.test(v)) continue;
        if (k === "transform" && !/^[a-zA-Z0-9\s.,()+-]+$/.test(v)) continue;
        cleanAttrs.push(`${k}="${v}"`);
      }
      out.push(`<${tag}${cleanAttrs.length ? " " + cleanAttrs.join(" ") : ""}${selfClose}>`);
    }
    const res = out.join("").trim();
    return (out.length >= 1 && res.length <= 650) ? res : "";
  }

  /* ---------- 场景图例道具库（第 1 层：30+ 透视建筑/家具/氛围矢量 + 第 2 层：450+ GitHub 开源矢量 + 第 3 层：AI 安全矢量） ---------- */
  const SCENE_PROP_RULES = [
    { kind: "bed", label: "床", re: /双人床|单人床|卧室床|卧床|床沿|床边|床尾|床面|床头|躺床|坐床|床铺|大床|小床|床/, defaultPos: "left" },
    { kind: "sofa", label: "沙发", re: /沙发|贵妃椅|懒人沙发/, defaultPos: "center" },
    { kind: "rug", label: "地毯", re: /地毯|毛毯|绒毯|地垫/, defaultPos: "left" },
    { kind: "curtain", label: "窗帘", re: /窗帘|纱帘|白纱帘|帘子|窗幔/, defaultPos: "fg_left" },
    { kind: "doorframe", label: "门框", re: /门框|房门|推拉门|走廊门/, defaultPos: "fg_left" },
    { kind: "window", label: "窗户", re: /窗户|百叶窗|落地窗|窗框|窗边|窗光|窗侧|靠窗|窗口/, defaultPos: "bg_right" },
    { kind: "table_lamp", label: "台灯", re: /台灯|床头灯|小夜灯|书桌灯|暖光台灯/, defaultPos: "fg_right" },
    { kind: "floor_lamp", label: "落地灯", re: /落地灯|立灯/, defaultPos: "left" },
    { kind: "streetlamp", label: "路灯", re: /路灯|街灯|复古路灯/, defaultPos: "left" },
    { kind: "nightstand", label: "床头柜", re: /床头柜|边柜/, defaultPos: "left" },
    { kind: "bookshelf", label: "书架", re: /书架|书柜/, defaultPos: "bg_left" },
    { kind: "bathtub", label: "浴缸", re: /浴缸|澡盆/, defaultPos: "center" },
    { kind: "staircase", label: "楼梯", re: /楼梯|台阶|阶梯/, defaultPos: "bg_right" },
    { kind: "desk_table", label: "书桌", re: /书桌|餐桌|咖啡桌|茶几|课桌|写字台/, defaultPos: "right" },
    { kind: "motorcycle", label: "机车", re: /机车|摩托|重机|哈雷|仿赛|街车|油箱|车侧|脚踏/, defaultPos: "right" },
    { kind: "car", label: "汽车", re: /汽车|跑车|轿车|引擎盖|车门/, defaultPos: "right" },
    { kind: "lightbeam", label: "光束", re: /光束|逆光|丁达尔|光柱|射灯|蓝光|轮廓光|窗光/, defaultPos: "bg_right" },
    { kind: "smoke", label: "烟雾", re: /烟雾|雾气|干冰|水雾|烟机/, defaultPos: "bg_right" },
    { kind: "neon", label: "霓虹灯牌", re: /霓虹|灯牌|赛博灯|招牌/, defaultPos: "bg_left" },
    { kind: "backdrop", label: "背景布", re: /灰布|背景布|纱幔|白纱|幕布/, defaultPos: "bg_top" },
    { kind: "beachball", label: "沙滩球", re: /沙滩球|排球|篮球/, defaultPos: "fg_right" },
    { kind: "suitcase", label: "行李箱", re: /行李箱|皮箱|手提箱/, defaultPos: "fg_right" },
    { kind: "fence", label: "铁网/栏杆", re: /铁丝网|铁网|栏杆|围栏|护栏/, defaultPos: "bg_left" },
    { kind: "mirror", label: "全身镜", re: /镜子|全身镜|镜面|梳妆镜/, defaultPos: "right" },
    { kind: "arch", label: "拱门", re: /拱门|鸟居|走廊/, defaultPos: "bg_top" },
    { kind: "guitar", label: "吉他", re: /吉他|贝斯|电吉他/, defaultPos: "right" },
    { kind: "skateboard", label: "滑板", re: /滑板|长板/, defaultPos: "fg_left" },
    { kind: "helmet", label: "头盔", re: /头盔/, defaultPos: "fg_left" },
    { kind: "clock", label: "挂钟", re: /挂钟|时钟|表盘/, defaultPos: "bg_top" },
    { kind: "petals", label: "花瓣", re: /花瓣|樱花|落叶|飘雪|花海|花墙/, defaultPos: "bg_top" },
    { kind: "rain", label: "雨丝", re: /雨夜|下雨|细雨|雨滴/, defaultPos: "bg_top" },
    { kind: "chair", label: "座椅", re: /折叠椅|椅子|座椅|长椅|王座/, defaultPos: "center" },
  ];

  const CLOSEUP_ALLOWED_KINDS = new Set([
    "table_lamp", "curtain", "window", "doorframe", "smoke", "lightbeam",
    "neon", "petals", "rain", "backdrop", "mirror", "bookshelf", "custom",
  ]);

  function classifyPropKind(name) {
    const s = String(name || "");
    for (const r of SCENE_PROP_RULES) {
      if (r.re.test(s)) return r.kind;
    }
    return "custom";
  }

  function inferPosFromText(keywordRe, compTxt, fallbackPos) {
    const txt = String(compTxt || "");
    // 优先在包含关键词的单个分句内匹配方位词，避免跨逗号误读其他道具的左右方位
    const clauses = txt.split(/[，,。；;\n]+/).filter(Boolean);
    let win = clauses.find(c => keywordRe.test(c)) || "";
    if (!win) {
      const m = txt.match(keywordRe);
      if (m && typeof m.index === "number") {
        win = txt.slice(Math.max(0, m.index - 6), Math.min(txt.length, m.index + m[0].length + 12));
      } else {
        win = txt;
      }
    }
    const isDeep = /深处|远景|后景|背景|后左|后右|上方/.test(win);
    const isFg = /前景|左下|右下|脚边|近景|框架/.test(win);
    const lIdx = win.indexOf("左");
    const rIdx = win.indexOf("右");
    if (lIdx >= 0 && (rIdx < 0 || lIdx < rIdx)) return isDeep ? "bg_left" : (isFg ? "fg_left" : "left");
    if (rIdx >= 0) return isDeep ? "bg_right" : (isFg ? "fg_right" : "right");
    if (isFg) return fallbackPos && fallbackPos.startsWith("fg_") ? fallbackPos : "fg_right";
    if (isDeep) return fallbackPos && fallbackPos.startsWith("bg_") ? fallbackPos : "bg_top";
    return fallbackPos || "right";
  }

  function resolveSceneProps(shot, plan, isPortraitClose, spec) {
    const out = [];
    const seen = new Set();
    // 场景道具扫描仅针对客观画面描写，避免引导词中的比喻/否定句误加道具
    const sceneText = `${shot.title || ""} ${shot.composition || ""} ${shot.pose || ""} ${shot.camera || ""}`;
    const compTxt = `${shot.composition || ""} ${shot.camera || ""} ${shot.pose || ""}`;

    const pushProp = (kind, label, pos, scale, extra = {}) => {
      const key = kind === "custom" ? `custom:${label}` : kind;
      if (seen.has(key)) return;
      seen.add(key);
      out.push({
        kind,
        label: compactName(label, 10),
        rawLabel: String(label || "").trim(),
        pos: pos || "right",
        scale: scale || 1,
        en: extra.en || "",
        svg: extra.svg || "",
        blur: /前景虚化|虚化|虚焦/.test(compTxt) && (String(pos || "").startsWith("fg_") || kind === "table_lamp" || kind === "curtain"),
      });
    };

    // 1) 优先读取分镜显式配置 / AI 生成的 scene_props（支持 en 英文关键词与 svg 内联矢量）
    let explicit = shot.scene_props;
    if (typeof explicit === "string") {
      try { explicit = JSON.parse(explicit); } catch (_) { explicit = []; }
    }
    if (Array.isArray(explicit)) {
      explicit.slice(0, 6).forEach(it => {
        const name = typeof it === "string" ? it.trim() : String((it && it.name) || "").trim();
        if (!name) return;
        const kind = (it && it.icon && SCENE_PROP_RULES.some(r => r.kind === it.icon)) ? it.icon : classifyPropKind(name);
        if (kind === "bed" && spec && (spec.pose === "sit_bed" || spec.pose === "lie_bed")) {
          // 床由坐床/躺床姿态引擎精准对齐人体几何绘制
          seen.add("bed");
          return;
        }
        if (kind === "sofa" && spec && spec.pose === "sit_sofa") {
          seen.add("sofa");
          return;
        }
        if (kind === "chair" && spec && spec.pose === "sit_chair") {
          seen.add("chair");
          return;
        }
        const rule = SCENE_PROP_RULES.find(r => r.kind === kind);
        const safeRe = rule ? rule.re : new RegExp(name.slice(0, 3).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        const pos = (it && it.pos) || inferPosFromText(safeRe, compTxt, rule ? rule.defaultPos : "right");
        pushProp(kind, name, pos, (it && Number(it.scale)) || 1, {
          en: it && it.en ? String(it.en).trim() : "",
          svg: it && it.svg ? sanitizePropSvg(it.svg) : "",
        });
      });
    }

    // 2) 自动扫描分镜文案匹配第 1 层 30+ 透视建筑/家具/氛围矢量
    for (const r of SCENE_PROP_RULES) {
      if (r.kind === "chair") continue;
      if (r.kind === "bed" && spec && (spec.pose === "sit_bed" || spec.pose === "lie_bed")) continue;
      if (r.kind === "sofa" && spec && spec.pose === "sit_sofa") continue;
      if (r.kind === "desk_table" && spec && spec.hasDesk) continue;
      if (isPortraitClose && !CLOSEUP_ALLOWED_KINDS.has(r.kind)) continue;
      if (r.re.test(sceneText)) {
        const pos = inferPosFromText(r.re, compTxt, r.defaultPos);
        pushProp(r.kind, r.label, pos, 1);
      }
    }

    // 3) 自动关联方案道具清单（plan.props）：只要某道具名在当前分镜中被提及，自动补入图例
    const planProps = (plan && Array.isArray(plan.props)) ? plan.props : [];
    for (const pr of planProps) {
      const rawName = String(pr.name || "").trim();
      if (!rawName) continue;
      const core = rawName.split(/[（(【\[/×x+＋]/)[0].trim();
      if (core.length < 2) continue;
      if (/假发|美瞳|鞋|袜|胶带|别针|化妆|衣服|外套|睡衣|发夹|滤片|柔光箱|常亮|闪光灯/.test(core)) continue;
      if (sceneText.includes(core)) {
        const kind = classifyPropKind(core);
        if (kind === "chair" || (kind === "bed" && spec && (spec.pose === "sit_bed" || spec.pose === "lie_bed"))) continue;
        if (isPortraitClose && !CLOSEUP_ALLOWED_KINDS.has(kind)) continue;
        const safeRe = new RegExp(core.slice(0, 4).replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        const pos = inferPosFromText(safeRe, compTxt, "fg_right");
        pushProp(kind, core, pos, 1);
      }
    }

    // 4) 第 2 层开放词汇扫描：利用自托管 450+ GitHub 开源矢量素材库自动捕捉文中提及的任意物件（钢琴/黑猫/望远镜/红酒杯/折扇等）
    if (global.PropIcons && typeof global.PropIcons.scanText === "function" && out.length < 6) {
      const hits = global.PropIcons.scanText(sceneText, 10);
      for (const h of hits) {
        if (out.length >= 6) break;
        const kind = classifyPropKind(h.word);
        if (kind !== "custom") continue; // 已由第 1 层处理
        if (isPortraitClose && !/前景|手持|桌面|近景|特写/.test(compTxt)) continue;
        const safeRe = new RegExp(h.word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        const pos = inferPosFromText(safeRe, compTxt, "right");
        pushProp("custom", h.word, pos, 1, { en: h.slug.replace(/^mdi-/, "") });
      }
    }

    return out.slice(0, 6);
  }

  function resolvePoseSpec(shot, plan) {
    const title = shot.title || "";
    const poseTxt = shot.pose || "";
    const compTxt = shot.composition || "";
    const angleTxt = shot.camera || shot.camera_angle || "";
    const cueTxt = shot.guide || shot.cue || "";
    const size = shot.shot_size || "";
    const aspect = shot.aspect || "3:4";
    const sceneText = `${title} ${poseTxt} ${compTxt} ${angleTxt}`;
    const cleanCue = stripNegations(cueTxt);
    const text = stripNegations(`${title} ${poseTxt} ${compTxt}`) + " " + cleanCue;
    const planText = plan ? `${plan.title || ""} ${plan.overview || ""} ${plan.notes || ""}` : "";
    const rawPose = shot.pose_type || "";

    const prop = detectProp(sceneText);
    const hat = detectHat(sceneText, planText);
    const mood = detectMood(`${title} ${poseTxt} ${cueTxt}`);
    const hasBed = /双人床|单人床|卧室床|卧床|床沿|床边|床尾|床面|床头|躺床|坐床|床铺|大床|小床|床/.test(sceneText) || rawPose === "sit_bed" || rawPose === "lie_bed";
    const hasSofa = /沙发|贵妃椅|懒人沙发/.test(sceneText);
    const hasCurtain = /窗帘|纱帘|白纱帘|帘子/.test(sceneText) || rawPose === "touch_curtain";
    const hasChair = !hasBed && !hasSofa && /折叠椅|椅子|座椅|长椅|凳|王座/.test(sceneText);
    const hasBokeh = size === "特写" || size === "近景"
      || /虚化|虚焦|85mm|135mm|大光圈|f\/1\.|f\/2\./i.test(`${compTxt} ${shot.focal || ""} ${shot.camera_params || ""} ${shot.exposure || ""}`);
    const lowAngle = /低角度|仰拍|低机位|贴地|略微仰角/.test(`${angleTxt} ${compTxt}`);
    const highAngle = /俯拍|高机位|高角度/.test(`${angleTxt} ${compTxt}`);
    const hasBike = /机车|摩托|重机|油箱|车侧/.test(sceneText);

    // 构图水平偏移（按人物方位词解析，避免被道具方位词带偏）
    let xOffset = 0;
    const wideBoost = aspect === "16:9" ? 1.65 : 1.0;
    const charLeft = /人物[^，。；]*左|靠在车侧偏左|头部[^，。；]*偏左|面部[^，。；]*左|略偏左|稍偏左|左三分/.test(compTxt);
    const charRight = /人物[^，。；]*右|头部[^，。；]*偏右|面部[^，。；]*右|略偏右|稍偏右|右三分/.test(compTxt);
    if (/略偏左|稍偏左/.test(compTxt)) xOffset = Math.round(-16 * wideBoost);
    else if (charLeft) xOffset = Math.round(-38 * wideBoost);
    else if (/略偏右|稍偏右/.test(compTxt)) xOffset = Math.round(16 * wideBoost);
    else if (charRight) xOffset = Math.round(38 * wideBoost);

    let pose = "stand_natural";
    let tag = "自然站姿";

    if (rawPose === "lie_bed" || /俯拍躺床|仰躺|躺床|躺在床|卧床|躺卧|平躺/.test(text) || (hasBed && /躺/.test(text))) {
      pose = "lie_bed"; tag = "仰躺·床面";
    } else if (rawPose === "sit_bed" || (hasBed && /坐|床沿|床边|撑床/.test(text))) {
      pose = "sit_bed"; tag = "坐姿·床沿";
    } else if (hasSofa && /坐|靠|窝/.test(text)) {
      pose = "sit_sofa"; tag = "坐姿·沙发";
    } else if (/跳|跃|腾空|离地|浮空/.test(text) || rawPose === "jump") {
      pose = "jump"; tag = "动态跳跃";
    } else if (/举枪|瞄准|端枪|射击|举水枪|双手举/.test(text)) {
      pose = "aim"; tag = "举枪瞄准";
    } else if ((size === "特写" || size === "近景") && /握拳|拳头|指节/.test(text)) {
      pose = "fist_closeup"; tag = "握拳特写";
    } else if (/格挡|挡一拳|手背朝外|防卫架势/.test(text)) {
      pose = "guard"; tag = "抬手格挡";
    } else if (hasBike && /靠|搭在油箱|脚踏|压/.test(text) && !/背影|背身|走向/.test(text)) {
      pose = "lean_bike"; tag = "侧身靠机车";
    } else if (rawPose === "touch_curtain" || (hasCurtain && /撩|轻触|碰窗帘|拉窗帘|拨/.test(text))) {
      pose = "touch_curtain"; tag = /回头|回眸/.test(text) ? "回眸撩帘" : "窗边撩帘";
    } else if (rawPose === "walk_toward" || /走向镜头|走过来|慢步走|迎面走|走向前景|步伐慢/.test(text)) {
      pose = "walk_toward"; tag = "迎面缓步";
    } else if (/坐|折叠椅|椅背|长椅/.test(text) || rawPose === "sit") {
      pose = "sit_chair"; tag = hasChair ? "坐姿·座椅" : "坐姿";
    } else if (!hasBed && (/趴桌|伏案|打盹|趴着睡/.test(text) || rawPose === "sleep")) {
      pose = "sleep"; tag = "伏案小憩";
    } else if (!hasBed && (/桌前|书桌|课桌|餐桌/.test(sceneText) || rawPose === "desk")) {
      pose = "desk"; tag = "桌前互动";
    } else if (/扶帽|压帽|碰帽|帽檐/.test(text)) {
      pose = "hat_tip"; tag = "手扶帽檐";
    } else if ((size === "特写" || size === "近景") && /触发梢|摸头发|轻触发|拨发|撩发/.test(text)) {
      pose = "touch_hair"; tag = "轻触发梢";
    } else if (/托腮|捧脸|捂嘴|摸脸/.test(text)) {
      pose = "chin_rest"; tag = "托腮特写";
    } else if (/比耶|剪刀手|比心|敬礼/.test(text)) {
      pose = "v_sign"; tag = /敬礼/.test(text) ? "敬礼" : "手势互动";
    } else if (/蹲|半蹲|单膝|跪/.test(text)) {
      pose = "crouch"; tag = "低姿蹲跪";
    } else if (/奔跑|冲刺|疾走|飞奔|快跑|跑起来/.test(text) || rawPose === "run") {
      pose = "run"; tag = "奔跑动态";
    } else if (/背靠背/.test(text) || rawPose === "backtoback") {
      pose = "backtoback"; tag = "背靠背";
    } else if (/背影|背身|走远|离开|远去/.test(text) || (/走向/.test(text) && !/走向镜头|走向前景/.test(text)) || rawPose === "walkaway") {
      pose = "walkaway"; tag = "背影前行";
    } else if (/回眸|回头|侧背/.test(text)) {
      pose = "glance_back"; tag = "回眸侧身";
    } else if (/抱胸|交叉|双臂抱/.test(text)) {
      pose = "arms_crossed"; tag = "抱胸气场";
    } else if (/双拳|握拳|微微外张|胸肩展开/.test(text)) {
      pose = "power_stand"; tag = "握拳气场";
    } else if (/靠墙|倚靠|斜靠|靠车|靠窗/.test(text)) {
      pose = "lean"; tag = "倚靠放松";
    } else if (/伸手|指向|递|拉手/.test(text) || rawPose === "reach") {
      pose = "reach"; tag = "伸手互动";
    } else if (/欢呼|挥手|招手|张开双臂/.test(text) || rawPose === "cheer") {
      pose = "cheer"; tag = "挥手欢呼";
    } else if (/叉腰/.test(text) && prop) {
      pose = "hold_hip"; tag = "叉腰持械";
    } else if (prop) {
      pose = "hold_weapon"; tag = "站姿持道具";
    } else if (/叉腰/.test(text)) {
      pose = "akimbo"; tag = "叉腰站姿";
    } else if (rawPose === "vault") {
      pose = "vault"; tag = "坐箱造型";
    } else if (rawPose === "stretch") {
      pose = "stretch"; tag = "舒展拉伸";
    } else if (rawPose === "signal") {
      pose = "signal"; tag = "信号灯旁";
    } else if (size === "特写" || size === "近景") {
      pose = "closeup"; tag = "眼神特写";
    }

    const hasDesk = !hasBed && (pose === "desk" || pose === "sleep");

    return {
      pose, tag, prop, hat, mood,
      hasBed,
      hasSofa,
      hasChair: !hasBed && !hasSofa && (hasChair || pose === "sit_chair"),
      hasDesk,
      hasBokeh,
      lowAngle,
      highAngle,
      xOffset,
      reachCam: /伸向镜头|手臂伸向|伸手向镜头|纵深/.test(sceneText),
      legBent: /单腿曲起|盘腿|曲腿/.test(sceneText),
      hairFlow: pose === "jump" || pose === "run" || /动感|飘/.test(text),
      weaponRaised: pose === "jump" && /举武器|举起|向上/.test(text),
      weaponShoulder: pose === "sit_chair" && /靠肩|扛/.test(text),
      armChairBack: pose === "sit_chair" && /搭椅背|扶椅/.test(text),
      beamBlue: /蓝|青|赛博|冷光|冷色/.test(`${compTxt} ${angleTxt} ${shot.title || ""}`),
      beamWarm: /暖|橙|夕阳|黄昏|金|3200K|台灯/.test(`${compTxt} ${angleTxt} ${shot.title || ""}`),
      lookSide: /看向画外|看侧方|望向远处/.test(text) ? "right" : "cam",
      lookDown: /低头|垂落|垂眸|俯视/.test(text),
      headTilt: /头微侧|歪头/.test(text) ? -7 : (/低头|垂落/.test(text) ? 6 : (pose === "glance_back" || pose === "touch_curtain" ? 6 : (pose === "aim" || pose === "lean_bike" ? -4 : 0))),
    };
  }

  /* ---------- 手持道具矢量绘制（绑定手部坐标与朝向） ---------- */
  function drawHeldProp(type, hx, hy, angleDeg, u, accent) {
    if (!type) return "";
    const sc = u * 0.95;
    let body = "";
    if (type === "watergun" || type === "weapon") {
      body = `
        <path d="M-2 -1 L-4 9.5 L3 9.5 L4 1 Z" fill="#32485f" stroke="#182638" stroke-width="1.3" stroke-linejoin="round"/>
        <rect x="-5" y="-7.5" width="26" height="8.5" rx="3" fill="#4696d8" stroke="#1b3c5c" stroke-width="1.4"/>
        <rect x="2" y="-12" width="13" height="5" rx="2.4" fill="#82d4f7" stroke="#1b3c5c" stroke-width="1.2"/>
        <rect x="20" y="-5.8" width="8.5" height="4.8" rx="1.6" fill="#f39c38" stroke="#1b3c5c" stroke-width="1.2"/>
        <line x1="0" y1="-3.2" x2="17" y2="-3.2" stroke="#e8f6ff" stroke-width="1.4" stroke-linecap="round"/>
      `;
    } else if (type === "sword") {
      body = `
        <rect x="-5" y="-1.6" width="8" height="3.2" rx="1.2" fill="#2c3e50" stroke="#162230" stroke-width="1"/>
        <rect x="2" y="-5.5" width="2.8" height="11" rx="1.2" fill="#e5b84b" stroke="#6b4f10" stroke-width="1"/>
        <polygon points="4.8,-2.4 33,-1.2 37,0 33,1.2 4.8,2.4" fill="#e6f0fa" stroke="#3c556e" stroke-width="1.1" stroke-linejoin="round"/>
        <line x1="6" y1="0" x2="32" y2="0" stroke="#ffffff" stroke-width="1" opacity="0.9"/>
      `;
    } else if (type === "staff") {
      body = `
        <line x1="-12" y1="0" x2="30" y2="0" stroke="#7a5436" stroke-width="2.6" stroke-linecap="round"/>
        <circle cx="32" cy="0" r="4.8" fill="#ffd86b" stroke="#7a5436" stroke-width="1.3"/>
        <circle cx="32" cy="0" r="2" fill="#fff7d6"/>
      `;
    } else if (type === "umbrella") {
      body = `
        <line x1="-2" y1="0" x2="26" y2="0" stroke="#445566" stroke-width="1.8" stroke-linecap="round"/>
        <path d="M22 -16 Q34 0 22 16 Q25 0 22 -16 Z" fill="${accent}" opacity="0.88" stroke="#243447" stroke-width="1.2"/>
      `;
    } else if (type === "flower") {
      body = `
        <polygon points="-2,-2 10,-6 10,6 -2,2" fill="#f3dfc1" stroke="#9e7b4f" stroke-width="1.1"/>
        <circle cx="11" cy="-3.5" r="3.4" fill="#f0758c"/>
        <circle cx="13" cy="1" r="3.5" fill="#ffd166"/>
        <circle cx="10" cy="4.2" r="3.2" fill="#f29cb0"/>
      `;
    } else if (type === "book") {
      body = `
        <rect x="-2" y="-7" width="12" height="14" rx="1.5" fill="#4f6d8f" stroke="#1e3148" stroke-width="1.2"/>
        <rect x="0" y="-5" width="8" height="10" fill="#f6f1e6"/>
      `;
    } else if (type === "camera") {
      body = `
        <rect x="-5" y="-5" width="12" height="9" rx="2" fill="#2b3a4a" stroke="#111" stroke-width="1.1"/>
        <circle cx="1" cy="-0.5" r="2.8" fill="#6ab0de" stroke="#e2eff8" stroke-width="1"/>
      `;
    }
    return `<g transform="translate(${hx.toFixed(1)} ${hy.toFixed(1)}) rotate(${angleDeg.toFixed(1)}) scale(${(sc / 1.85).toFixed(3)})">${body}</g>`;
  }

  /* ---------- 场景与氛围道具图例矢量库（20+ 内置道具 + 任意自定义道具占位图例） ---------- */
  function drawMotorcycle(cx, baseY, scale = 1.0, flip = false, label = "机车") {
    const dir = flip ? -1 : 1; // 默认车头朝左（适合人站车左侧、手搭油箱）
    return `<g transform="translate(${cx.toFixed(1)} ${baseY.toFixed(1)}) scale(${(scale * dir).toFixed(3)} ${scale.toFixed(3)})">
      <ellipse cx="0" cy="1" rx="68" ry="6.5" fill="rgba(18,32,48,0.18)"/>
      <!-- 后轮与前轮（双层轮毂+辐条） -->
      <g transform="translate(42 -22)">
        <circle r="21" fill="#263240" stroke="#101822" stroke-width="2"/>
        <circle r="13" fill="#cfd9e3" stroke="#3c4f63" stroke-width="1.5"/>
        <circle r="5" fill="#4e6278"/>
        <path d="M-12 0 H12 M0 -12 V12 M-8.5 -8.5 L8.5 8.5 M8.5 -8.5 L-8.5 8.5" stroke="#53687e" stroke-width="1.3"/>
      </g>
      <g transform="translate(-44 -22)">
        <circle r="21" fill="#263240" stroke="#101822" stroke-width="2"/>
        <circle r="13" fill="#cfd9e3" stroke="#3c4f63" stroke-width="1.5"/>
        <circle r="5" fill="#4e6278"/>
        <path d="M-12 0 H12 M0 -12 V12 M-8.5 -8.5 L8.5 8.5 M8.5 -8.5 L-8.5 8.5" stroke="#53687e" stroke-width="1.3"/>
      </g>
      <!-- 排气管与脚踏 -->
      <path d="M6 -18 L50 -25 L54 -20 L10 -12 Z" fill="#9fb0c2" stroke="#2c3e50" stroke-width="1.3"/>
      <line x1="2" y1="-16" x2="10" y2="0" stroke="#2c3e50" stroke-width="2.4" stroke-linecap="round"/>
      <rect x="-4" y="-18" width="12" height="4" rx="1.5" fill="#3a4c60"/>
      <!-- 发动机与车架 -->
      <path d="M-24 -26 L18 -26 L26 -42 L-16 -46 Z" fill="#33465c" stroke="#172434" stroke-width="1.5" stroke-linejoin="round"/>
      <!-- 前叉与减震 -->
      <line x1="-44" y1="-22" x2="-24" y2="-66" stroke="#8ea2b8" stroke-width="4" stroke-linecap="round"/>
      <line x1="-44" y1="-22" x2="-24" y2="-66" stroke="#233245" stroke-width="1.4"/>
      <!-- 运动导流罩、油箱与座垫 -->
      <path d="M-46 -46 Q-34 -68 -14 -64 L10 -52 L48 -56 L58 -48 L22 -36 L-12 -38 L-34 -42 Z"
            fill="#563c78" stroke="#1e1730" stroke-width="1.8" stroke-linejoin="round"/>
      <path d="M-14 -56 Q2 -64 18 -54 L10 -46 L-10 -47 Z" fill="#8e5ea2" stroke="#261b3a" stroke-width="1.2"/>
      <path d="M12 -49 Q28 -44 46 -53 L40 -45 L14 -43 Z" fill="#1e2a38"/>
      <!-- 风挡与手把 -->
      <path d="M-36 -60 Q-26 -76 -16 -72 L-22 -58 Z" fill="#82d4f7" opacity="0.72" stroke="#1b3c5c" stroke-width="1.2"/>
      <line x1="-24" y1="-65" x2="-14" y2="-69" stroke="#1c2a3a" stroke-width="3.2" stroke-linecap="round"/>
      <!-- 前大灯与微弱车灯束 -->
      <polygon points="-45,-49 -64,-57 -64,-39" fill="#ffeaa7" opacity="0.34"/>
      <ellipse cx="-44" cy="-49" rx="4.5" ry="3.2" fill="#fff5cc" stroke="#d49b27" stroke-width="1.1"/>
      <circle cx="52" cy="-50" r="2.6" fill="#ff5e57"/>
    </g>
    <rect x="${(cx - 18).toFixed(1)}" y="${(baseY - 12).toFixed(1)}" width="36" height="14" rx="4" fill="rgba(255,255,255,0.82)"/>
    <text x="${cx.toFixed(1)}" y="${(baseY - 2).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="600" fill="#3a4c60">${esc(label)}</text>`;
  }

  function drawCar(cx, baseY, scale = 1.0, label = "汽车") {
    return `<g transform="translate(${cx.toFixed(1)} ${baseY.toFixed(1)}) scale(${scale.toFixed(3)})">
      <ellipse cx="0" cy="1" rx="74" ry="6" fill="rgba(18,32,48,0.16)"/>
      <path d="M-66 -14 L-60 -34 L-32 -54 L26 -54 L52 -34 L68 -24 L68 -14 Z" fill="#3a526e" stroke="#182638" stroke-width="1.8" stroke-linejoin="round"/>
      <path d="M-28 -50 L22 -50 L42 -34 L-44 -34 Z" fill="#b8d4ec" opacity="0.82" stroke="#1f3448" stroke-width="1.2"/>
      <circle cx="-40" cy="-14" r="14" fill="#222e3c" stroke="#101822" stroke-width="1.8"/><circle cx="-40" cy="-14" r="7" fill="#cfd9e3"/>
      <circle cx="40" cy="-14" r="14" fill="#222e3c" stroke="#101822" stroke-width="1.8"/><circle cx="40" cy="-14" r="7" fill="#cfd9e3"/>
      <rect x="-66" y="-26" width="8" height="5" rx="2" fill="#ffeaa7"/>
    </g>
    <text x="${cx.toFixed(1)}" y="${(baseY + 13).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="#465c72" opacity="0.88">${esc(label)}</text>`;
  }

  function drawSmoke(cx, cy, scale = 1.0, night = false) {
    const col = night ? "#9ec5ea" : "#b8cadc";
    return `<g transform="translate(${cx.toFixed(1)} ${cy.toFixed(1)}) scale(${scale.toFixed(3)})" opacity="${night ? "0.28" : "0.42"}">
      <ellipse cx="-26" cy="6" rx="34" ry="15" fill="${col}"/>
      <ellipse cx="4" cy="-4" rx="40" ry="19" fill="${col}"/>
      <ellipse cx="34" cy="8" rx="30" ry="14" fill="${col}"/>
      <ellipse cx="14" cy="14" rx="46" ry="13" fill="#ffffff" opacity="0.45"/>
    </g>`;
  }

  function drawLightBeam(pos, spec, night) {
    const col = spec.beamBlue ? "#54a0ff" : (spec.beamWarm ? "#feca57" : (night ? "#82d4f7" : "#a8d2f0"));
    const fromLeft = pos === "left" || pos === "bg_left" || pos === "fg_left";
    const pts = fromLeft
      ? "0,0 135,0 245,250 65,250"
      : "265,0 400,0 335,250 155,250";
    const pts2 = fromLeft
      ? "35,0 105,0 195,250 110,250"
      : "295,0 365,0 290,250 205,250";
    return `<g opacity="${night ? "0.24" : "0.20"}">
      <polygon points="${pts}" fill="${col}"/>
      <polygon points="${pts2}" fill="#ffffff" opacity="0.5"/>
    </g>`;
  }

  function drawBackdropFabric(night) {
    const c = night ? "#2b425f" : "#cfdbe8";
    return `<g opacity="0.45">
      <path d="M0 0 H400 V58 Q330 74 260 54 T120 60 T0 48 Z" fill="${c}"/>
      <path d="M80 0 Q96 34 86 64 M200 0 Q212 36 198 62 M318 0 Q306 34 322 66" fill="none" stroke="${night ? "#4e6d94" : "#9db3c9"}" stroke-width="1.6"/>
    </g>`;
  }

  function drawForegroundFist(x, y, scale = 1.0, darkCol = "#1d543a") {
    return `<g transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) scale(${scale.toFixed(3)})">
      <ellipse cx="2" cy="34" rx="28" ry="12" fill="rgba(22,40,63,0.16)"/>
      <!-- 前臂透视延伸 -->
      <path d="M-24 60 L-10 12 L22 18 L12 62 Z" fill="#ffe6cb" stroke="${darkCol}" stroke-width="2" stroke-linejoin="round"/>
      <!-- 握拳主体 + 四指关节轮廓 -->
      <rect x="-24" y="-22" width="52" height="38" rx="14" fill="#ffe6cb" stroke="${darkCol}" stroke-width="2.2"/>
      <path d="M-14 -21 V-2 M-1 -22 V-1 M12 -21 V-2" stroke="${darkCol}" stroke-width="1.6" stroke-linecap="round"/>
      <!-- 指节高光与拇指扣压 -->
      <path d="M-19 -2 Q-12 4 -5 -2 M-5 -2 Q2 4 9 -2 M9 -2 Q16 4 23 -2" fill="none" stroke="#d49b76" stroke-width="1.5" stroke-linecap="round"/>
      <path d="M-20 4 Q-2 -6 18 4 Q16 14 -6 14 Q-22 14 -20 4 Z" fill="#f7d5b2" stroke="${darkCol}" stroke-width="1.8"/>
    </g>`;
  }

  /* ---------- 室内卧室/家具/建筑透视矢量库（床/地毯/窗帘/窗户/台灯/门框/沙发/浴缸等） ---------- */
  function drawBed(cx, baseY, hgt, isWide, night, label = "床") {
    const u = (hgt || 140) / 100;
    const bw = isWide ? 236 : 196;
    const xL = Math.max(16, Math.min(384 - bw, cx - bw * 0.56));
    const xR = xL + bw;
    const topY = baseY - 32 * u;
    const matH = Math.max(18, 16 * u);
    const frameY = topY + matH;
    const hbH = Math.max(46, 38 * u);
    const wood = night ? "#4a3b52" : "#9c7450";
    const woodDark = night ? "#2b2033" : "#5e432b";
    const sheet = night ? "#304868" : "#f7f3eb";
    const sheetStroke = night ? "#5d7fa8" : "#b8ab96";
    const quilt = night ? "#3c5e8a" : "#7fa9c9";
    const quiltDark = night ? "#263f61" : "#4d7799";
    const pillow = night ? "#5b79a1" : "#ffffff";
    return `<g>
      <ellipse cx="${(xL + bw * 0.5).toFixed(1)}" cy="${(baseY + 2).toFixed(1)}" rx="${(bw * 0.48).toFixed(1)}" ry="7" fill="rgba(12,24,40,0.22)"/>
      <!-- 床头板与床腿 -->
      <rect x="${xL.toFixed(1)}" y="${(topY - hbH).toFixed(1)}" width="16" height="${(baseY - (topY - hbH)).toFixed(1)}" rx="5" fill="${wood}" stroke="${woodDark}" stroke-width="1.6"/>
      <rect x="${(xL + 14).toFixed(1)}" y="${(topY - hbH + 6).toFixed(1)}" width="${(bw * 0.36).toFixed(1)}" height="${(hbH - 4).toFixed(1)}" rx="5" fill="${wood}" opacity="0.88" stroke="${woodDark}" stroke-width="1.4"/>
      <rect x="${(xR - 12).toFixed(1)}" y="${(frameY - 4).toFixed(1)}" width="11" height="${(baseY - frameY + 5).toFixed(1)}" rx="3" fill="${wood}" stroke="${woodDark}" stroke-width="1.4"/>
      <!-- 枕头 -->
      <ellipse cx="${(xL + 42).toFixed(1)}" cy="${(topY - 7).toFixed(1)}" rx="24" ry="11" transform="rotate(-12 ${(xL + 42).toFixed(1)} ${(topY - 7).toFixed(1)})" fill="${pillow}" stroke="${sheetStroke}" stroke-width="1.3"/>
      <ellipse cx="${(xL + 66).toFixed(1)}" cy="${(topY - 4).toFixed(1)}" rx="22" ry="9.5" transform="rotate(-6 ${(xL + 66).toFixed(1)} ${(topY - 4).toFixed(1)})" fill="${pillow}" stroke="${sheetStroke}" stroke-width="1.2"/>
      <!-- 床垫与垂坠被子 -->
      <rect x="${(xL + 12).toFixed(1)}" y="${topY.toFixed(1)}" width="${(bw - 14).toFixed(1)}" height="${matH.toFixed(1)}" rx="6" fill="${sheet}" stroke="${sheetStroke}" stroke-width="1.5"/>
      <path d="M${(xL + 72).toFixed(1)} ${(topY - 2).toFixed(1)} Q${(xL + bw * 0.68).toFixed(1)} ${(topY - 9).toFixed(1)} ${(xR - 2).toFixed(1)} ${(topY + 2).toFixed(1)} L${(xR - 2).toFixed(1)} ${(frameY + 6).toFixed(1)} Q${(xL + bw * 0.64).toFixed(1)} ${(frameY + 12).toFixed(1)} ${(xL + 78).toFixed(1)} ${(frameY + 4).toFixed(1)} Z"
            fill="${quilt}" stroke="${quiltDark}" stroke-width="1.4" stroke-linejoin="round"/>
      <!-- 床架侧梁 -->
      <rect x="${(xL + 10).toFixed(1)}" y="${frameY.toFixed(1)}" width="${(bw - 10).toFixed(1)}" height="10" rx="3" fill="${wood}" stroke="${woodDark}" stroke-width="1.4"/>
      <rect x="${(xL + 18).toFixed(1)}" y="${(frameY - 2).toFixed(1)}" width="30" height="13" rx="4" fill="${night ? "rgba(18,32,52,0.82)" : "rgba(255,255,255,0.85)"}"/>
      <text x="${(xL + 33).toFixed(1)}" y="${(frameY + 7.5).toFixed(1)}" text-anchor="middle" font-size="8.5" font-weight="600" fill="${night ? "#cfe5ff" : "#4a3825"}">${esc(label)}</text>
    </g>`;
  }

  function drawOverheadBed(night) {
    const wood = night ? "#3b2f45" : "#8f6845";
    const woodDark = night ? "#201829" : "#5a3d24";
    const sheet = night ? "#243b59" : "#f5f1e8";
    const sheetLine = night ? "#496991" : "#cfc4b2";
    const pillow = night ? "#3d5a80" : "#ffffff";
    const duvet = night ? "#345175" : "#9dbcd4";
    const duvetDark = night ? "#1f344d" : "#5e829e";
    return `<g>
      <!-- 俯拍 90° 卧室床面框架 -->
      <rect x="28" y="12" width="344" height="226" rx="10" fill="${sheet}" stroke="${woodDark}" stroke-width="2.4"/>
      <!-- 床头板 -->
      <rect x="24" y="10" width="352" height="18" rx="5" fill="${wood}" stroke="${woodDark}" stroke-width="1.6"/>
      <!-- 两只枕头 -->
      <rect x="52" y="34" width="132" height="52" rx="14" fill="${pillow}" stroke="${sheetLine}" stroke-width="1.6"/>
      <path d="M68 58 Q118 65 168 56" fill="none" stroke="${sheetLine}" stroke-width="1.2" opacity="0.7"/>
      <rect x="216" y="34" width="132" height="52" rx="14" fill="${pillow}" stroke="${sheetLine}" stroke-width="1.6"/>
      <path d="M232 58 Q282 65 332 56" fill="none" stroke="${sheetLine}" stroke-width="1.2" opacity="0.7"/>
      <!-- 床单柔和褶皱 -->
      <path d="M46 112 Q120 124 192 108 M210 120 Q285 130 352 115" fill="none" stroke="${sheetLine}" stroke-width="1.2" opacity="0.55"/>
      <!-- 对角线揉皱被褥 -->
      <path d="M28 168 Q135 144 245 164 T372 146 V238 H28 Z" fill="${duvet}" opacity="0.88" stroke="${duvetDark}" stroke-width="1.6"/>
      <path d="M56 196 Q155 178 265 198 M112 222 Q220 206 336 220" fill="none" stroke="${duvetDark}" stroke-width="1.3" opacity="0.45"/>
    </g>`;
  }

  function drawLyingMannequin(cx, cy, opts = {}) {
    const idx = opts.colorIdx || 0;
    const col = opts.color || CHAR_COLORS[idx % CHAR_COLORS.length];
    const light = CHAR_LIGHT[idx % CHAR_LIGHT.length];
    const dark = CHAR_DARK[idx % CHAR_DARK.length];
    const spec = opts.spec || {};
    const reachCam = !!spec.reachCam;
    const headX = cx - 44, headY = cy - 42;
    const shL = [headX - 8, headY + 26], shR = [headX + 20, headY + 14];
    const hipL = [cx - 8, cy + 28], hipR = [cx + 22, cy + 16];
    const legL = [hipL, [cx + 24, cy + 56], [cx + 46, cy + 84]];
    const legR = [hipR, [cx + 58, cy + 42], [cx + 88, cy + 62]];
    const armSide = [shL, [headX - 28, headY + 52], [headX - 20, headY + 80]];
    const armReach = reachCam
      ? [shR, [cx + 28, cy - 12], [cx + 62, cy - 4]]
      : [shR, [headX + 46, headY + 24], [headX + 62, headY + 46]];
    const mood = spec.mood || "determined";
    const browAng = mood === "determined" ? 1.4 : 0;

    return `<g>
      <!-- 枕上散开长发（俯拍辐射轮廓） -->
      <path d="M${headX - 30} ${headY - 10} C${headX - 38} ${headY - 34}, ${headX + 12} ${headY - 38}, ${headX + 28} ${headY - 18}
               C${headX + 38} ${headY - 2}, ${headX + 22} ${headY + 24}, ${headX - 18} ${headY + 26}
               C${headX - 36} ${headY + 20}, ${headX - 36} ${headY + 2}, ${headX - 30} ${headY - 10} Z"
            fill="${col}" opacity="0.9" stroke="${dark}" stroke-width="1.3"/>
      <!-- 腿部（平躺于被褥上） -->
      ${drawLimb(legL[0], legL[1], legL[2], 9.5, 7.5, light, dark, "footL")}
      ${drawLimb(legR[0], legR[1], legR[2], 9.5, 7.5, light, dark, "footR")}
      <!-- 躯干（对角线仰躺） -->
      <polygon points="${shL[0]},${shL[1]} ${shR[0]},${shR[1]} ${hipR[0]},${hipR[1]} ${hipL[0]},${hipL[1]}"
               fill="${light}" stroke="${dark}" stroke-width="1.8" stroke-linejoin="round"/>
      <polygon points="${(shL[0] + hipL[0]) / 2},${(shL[1] + hipL[1]) / 2} ${(shR[0] + hipR[0]) / 2},${(shR[1] + hipR[1]) / 2} ${hipR[0] + 6},${hipR[1] + 10} ${hipL[0] - 4},${hipL[1] + 12}"
               fill="${col}" opacity="0.82" stroke="${dark}" stroke-width="1.5" stroke-linejoin="round"/>
      <!-- 头部与面朝镜头表情 -->
      <g transform="rotate(-18 ${headX} ${headY})">
        <ellipse cx="${headX}" cy="${headY}" rx="15" ry="16.5" fill="#ffe6cb" stroke="${dark}" stroke-width="1.5"/>
        <line x1="${headX - 9}" y1="${headY - 3 - browAng}" x2="${headX - 3}" y2="${headY - 3 + browAng}" stroke="${dark}" stroke-width="1.4" stroke-linecap="round"/>
        <line x1="${headX + 3}" y1="${headY - 3 + browAng}" x2="${headX + 9}" y2="${headY - 3 - browAng}" stroke="${dark}" stroke-width="1.4" stroke-linecap="round"/>
        <circle cx="${headX - 5.8}" cy="${headY + 1.5}" r="2.3" fill="#1f2d3d"/><circle cx="${headX + 5.8}" cy="${headY + 1.5}" r="2.3" fill="#1f2d3d"/>
        <circle cx="${headX - 6.4}" cy="${headY + 0.8}" r="0.8" fill="#fff"/><circle cx="${headX + 5.2}" cy="${headY + 0.8}" r="0.8" fill="#fff"/>
        <path d="M${headX - 3.5} ${headY + 8} q3.5 ${mood === "smile" ? 3 : 0.8} 7 0" fill="none" stroke="#a65a5a" stroke-width="1.4" stroke-linecap="round"/>
        <path d="M${headX - 15.5} ${headY - 2} A15.5 16 0 0 1 ${headX + 15.5} ${headY - 2} L${headX + 10} ${headY - 7} L${headX + 2} ${headY - 3} L${headX - 5} ${headY - 8} L${headX - 11} ${headY - 3} Z" fill="${col}" stroke="${dark}" stroke-width="1"/>
      </g>
      <!-- 放身侧的手臂 -->
      ${drawLimb(armSide[0], armSide[1], armSide[2], 7.2, 5.8, "#ffe6cb", dark, "hand")}
      <!-- 伸向镜头的透视手臂（近大远小纵深感） -->
      ${drawLimb(armReach[0], armReach[1], armReach[2], 7.5, reachCam ? 9.2 : 5.8, "#ffe6cb", dark, "hand")}
      ${reachCam ? `<g transform="translate(${armReach[2][0]} ${armReach[2][1]})">
        <ellipse cx="4" cy="0" rx="13" ry="11" fill="#ffe6cb" stroke="${dark}" stroke-width="1.8"/>
        <path d="M2 -10 L10 -16 M7 -8 L16 -12 M10 -3 L19 -5 M10 3 L18 4 M2 9 L8 15" stroke="${dark}" stroke-width="2.6" stroke-linecap="round"/>
        <path d="M2 -10 L10 -16 M7 -8 L16 -12 M10 -3 L19 -5 M10 3 L18 4 M2 9 L8 15" stroke="#ffe6cb" stroke-width="1.4" stroke-linecap="round"/>
      </g>` : ""}
    </g>`;
  }

  function drawRug(cx, floorY, isWide, night) {
    const rw = isWide ? 186 : 146;
    const x = Math.max(24, Math.min(376 - rw, cx - rw / 2));
    const y0 = floorY + 1, y1 = Math.min(242, floorY + 24);
    const fill = night ? "#3a4c6e" : "#e3d3be";
    const inner = night ? "#506991" : "#caa984";
    const stroke = night ? "#6d88b5" : "#9c7a56";
    return `<g opacity="0.92">
      <polygon points="${(x + 16).toFixed(1)},${y0} ${(x + rw - 16).toFixed(1)},${y0} ${x + rw},${y1} ${x},${y1}" fill="${fill}" stroke="${stroke}" stroke-width="1.4"/>
      <polygon points="${(x + 26).toFixed(1)},${y0 + 4} ${(x + rw - 26).toFixed(1)},${y0 + 4} ${x + rw - 12},${y1 - 4} ${x + 12},${y1 - 4}" fill="none" stroke="${inner}" stroke-width="1.5" stroke-dasharray="6 3"/>
    </g>`;
  }

  function drawCurtain(pos, isFg, blur, night) {
    const onRight = String(pos || "").includes("right");
    const w = isFg ? 86 : 64;
    const fill = night ? "#6084b0" : "#d9e6f3";
    const fold = night ? "#99bce3" : "#7e9bb8";
    const rod = night ? "#8fb3db" : "#4f6780";
    const op = blur ? 0.72 : (isFg ? 0.86 : 0.78);
    const xStart = onRight ? (400 - w) : 0;
    const curveX = onRight ? (400 - w + 18) : (w - 18);
    const edgeX = onRight ? (400 - w - 8) : (w + 8);
    const rodX1 = onRight ? 268 : 0, rodX2 = onRight ? 400 : 132;
    return `<g opacity="${op}">
      <line x1="${rodX1}" y1="15" x2="${rodX2}" y2="15" stroke="${rod}" stroke-width="3.2"/>
      ${[0, 1, 2, 3].map(i => `<circle cx="${onRight ? (400 - 14 - i * 20) : (14 + i * 20)}" cy="15" r="2.6" fill="none" stroke="${rod}" stroke-width="1.4"/>`).join("")}
      <path d="M${xStart} 16 H${onRight ? 400 : w} V248 Q${curveX} 184 ${edgeX} 122 Q${curveX} 64 ${xStart} 16 Z"
            fill="${fill}" stroke="${fold}" stroke-width="1.6"/>
      <path d="M${onRight ? 368 : 22} 18 Q${onRight ? 352 : 36} 118 ${onRight ? 372 : 26} 244 M${onRight ? 386 : 44} 18 Q${onRight ? 370 : 56} 120 ${onRight ? 388 : 48} 244 M${onRight ? 348 : 62} 18 Q${onRight ? 334 : 74} 114 ${onRight ? 350 : 66} 244"
            fill="none" stroke="${fold}" stroke-width="1.7" opacity="0.82"/>
      <rect x="${onRight ? 344 : 12}" y="198" width="38" height="14" rx="4" fill="${night ? "rgba(18,32,52,0.8)" : "rgba(255,255,255,0.88)"}"/>
      <text x="${onRight ? 363 : 31}" y="208" text-anchor="middle" font-size="8.8" font-weight="600" fill="${night ? "#dcecff" : "#3a546e"}">窗帘</text>
    </g>`;
  }

  function drawWindow(px, night, spec) {
    const wx = Math.max(52, Math.min(348, px));
    const glass = night ? "#2d4e78" : "#dff1ff";
    const frame = night ? "#7597bd" : "#56708a";
    return `<g opacity="0.86">
      <g transform="translate(${wx.toFixed(1)} 104)">
        <rect x="-36" y="-56" width="72" height="112" rx="3" fill="${glass}" stroke="${frame}" stroke-width="2.4"/>
        <line x1="0" y1="-56" x2="0" y2="56" stroke="${frame}" stroke-width="2"/>
        <line x1="-36" y1="0" x2="36" y2="0" stroke="${frame}" stroke-width="2"/>
        <rect x="-42" y="56" width="84" height="6" rx="2" fill="${frame}"/>
        <!-- 玻璃反光斜纹 -->
        <path d="M-26 -42 L-8 -22 M8 14 L26 34" stroke="#ffffff" stroke-width="2" opacity="0.45" stroke-linecap="round"/>
      </g>
    </g>`;
  }

  function drawDoorframe(isFg, night) {
    const col = night ? "#0e1a2b" : "#3a4d61";
    const edge = night ? "#3c5b82" : "#6c8299";
    if (isFg) {
      return `<g opacity="0.82">
        <path d="M0 0 H400 V24 H44 V250 H0 Z M356 24 H400 V250 H356 Z" fill="${col}"/>
        <path d="M44 250 V24 H356 V250" fill="none" stroke="${edge}" stroke-width="2.4"/>
      </g>`;
    }
    return `<g opacity="0.65">
      <rect x="136" y="42" width="128" height="172" fill="none" stroke="${edge}" stroke-width="5"/>
      <rect x="144" y="50" width="112" height="164" fill="none" stroke="${edge}" stroke-width="1.6" opacity="0.7"/>
    </g>`;
  }

  function drawTableLamp(px, baseY, isClose, isFg, blur, night) {
    const lx = isClose ? (px >= 200 ? 316 : 84) : Math.max(46, Math.min(354, px));
    const ly = isClose ? 248 : baseY;
    const sc = isClose ? 1.55 : (isFg ? 1.15 : 0.92);
    const op = blur ? 0.82 : 0.96;
    const gid = "tl_glow_" + Math.random().toString(36).slice(2, 7);
    return `<g transform="translate(${lx.toFixed(1)} ${ly.toFixed(1)}) scale(${sc.toFixed(2)})" opacity="${op}">
      <defs>
        <radialGradient id="${gid}" cx="50%" cy="45%" r="55%">
          <stop offset="0%" stop-color="#ffe599" stop-opacity="0.72"/>
          <stop offset="60%" stop-color="#ffd166" stop-opacity="0.22"/>
          <stop offset="100%" stop-color="#ffd166" stop-opacity="0"/>
        </radialGradient>
      </defs>
      <!-- 暖色光晕 -->
      <circle cx="0" cy="-46" r="46" fill="url(#${gid})"/>
      <polygon points="-17,-34 17,-34 34,2 -34,2" fill="#ffe599" opacity="0.22"/>
      <!-- 底座与灯杆 -->
      <ellipse cx="0" cy="0" rx="16" ry="4.5" fill="#4e5d6c" stroke="#22303e" stroke-width="1.3"/>
      <path d="M-8 0 Q-9 -14 -4 -22 H4 Q9 -14 8 0 Z" fill="#c79563" stroke="#5e3e1e" stroke-width="1.3"/>
      <line x1="0" y1="-22" x2="0" y2="-36" stroke="#4e5d6c" stroke-width="2.8"/>
      <!-- 暖光百褶灯罩 -->
      <polygon points="-14,-62 14,-62 24,-34 -24,-34" fill="#fff3d1" stroke="#b5833c" stroke-width="1.6" stroke-linejoin="round"/>
      <line x1="-8" y1="-62" x2="-12" y2="-34" stroke="#e5c17b" stroke-width="1"/>
      <line x1="0" y1="-62" x2="0" y2="-34" stroke="#e5c17b" stroke-width="1"/>
      <line x1="8" y1="-62" x2="12" y2="-34" stroke="#e5c17b" stroke-width="1"/>
      <ellipse cx="0" cy="-34" rx="10" ry="3.2" fill="#ffe082"/>
    </g>`;
  }

  function drawFloorLamp(px, floorY, night) {
    const lx = Math.max(42, Math.min(358, px));
    return `<g transform="translate(${lx.toFixed(1)} ${floorY.toFixed(1)})">
      <ellipse cx="0" cy="0" rx="16" ry="4" fill="#3c4f63"/>
      <line x1="0" y1="0" x2="0" y2="-118" stroke="#4a5f75" stroke-width="3"/>
      <polygon points="-13,-142 13,-142 22,-116 -22,-116" fill="#fff2cc" stroke="#b5833c" stroke-width="1.5"/>
      <polygon points="-18,-116 18,-116 38,-14 -38,-14" fill="#ffe599" opacity="${night ? "0.22" : "0.16"}"/>
    </g>`;
  }

  function drawSofa(cx, baseY, hgt, night) {
    const u = (hgt || 150) / 100;
    const sw = 136 * Math.min(1.15, u * 0.72);
    const xL = Math.max(24, Math.min(376 - sw, cx - sw / 2));
    const seatY = baseY - 30 * u;
    const backY = seatY - 34 * u;
    const col = night ? "#3f5878" : "#c29b7a";
    const dark = night ? "#22344d" : "#6e4f35";
    return `<g>
      <ellipse cx="${(xL + sw / 2).toFixed(1)}" cy="${(baseY + 2).toFixed(1)}" rx="${(sw * 0.5).toFixed(1)}" ry="5.5" fill="rgba(16,28,44,0.18)"/>
      <rect x="${(xL + 8).toFixed(1)}" y="${backY.toFixed(1)}" width="${(sw - 16).toFixed(1)}" height="${(seatY - backY + 12).toFixed(1)}" rx="10" fill="${col}" stroke="${dark}" stroke-width="1.6"/>
      <rect x="${xL.toFixed(1)}" y="${(seatY - 10).toFixed(1)}" width="16" height="${(baseY - seatY + 8).toFixed(1)}" rx="6" fill="${col}" stroke="${dark}" stroke-width="1.5"/>
      <rect x="${(xL + sw - 16).toFixed(1)}" y="${(seatY - 10).toFixed(1)}" width="16" height="${(baseY - seatY + 8).toFixed(1)}" rx="6" fill="${col}" stroke="${dark}" stroke-width="1.5"/>
      <rect x="${(xL + 12).toFixed(1)}" y="${seatY.toFixed(1)}" width="${(sw - 24).toFixed(1)}" height="${(baseY - seatY - 2).toFixed(1)}" rx="5" fill="${night ? "#4e6d94" : "#d8b89a"}" stroke="${dark}" stroke-width="1.5"/>
    </g>`;
  }

  function drawNightstand(px, floorY, night) {
    const x = Math.max(36, Math.min(364, px));
    return `<g transform="translate(${x.toFixed(1)} ${floorY.toFixed(1)})">
      <rect x="-22" y="-38" width="44" height="34" rx="3" fill="${night ? "#3d3348" : "#b0845a"}" stroke="${night ? "#231b2b" : "#5e432b"}" stroke-width="1.4"/>
      <line x1="-18" y1="-21" x2="18" y2="-21" stroke="${night ? "#5c4e6b" : "#7d5b3b"}" stroke-width="1.2"/>
      <circle cx="0" cy="-29" r="2" fill="#e5c17b"/><circle cx="0" cy="-12" r="2" fill="#e5c17b"/>
      <rect x="-18" y="-4" width="4" height="5" fill="#5e432b"/><rect x="14" y="-4" width="4" height="5" fill="#5e432b"/>
    </g>`;
  }

  function drawBookshelf(px, floorY, night) {
    const x = Math.max(44, Math.min(356, px));
    return `<g transform="translate(${x.toFixed(1)} ${floorY.toFixed(1)})" opacity="0.88">
      <rect x="-32" y="-118" width="64" height="118" rx="3" fill="${night ? "#2d3b52" : "#9c734b"}" stroke="${night ? "#1a2536" : "#5c3f22"}" stroke-width="1.6"/>
      ${[-86, -54, -22].map(y => `
        <line x1="-28" y1="${y}" x2="28" y2="${y}" stroke="${night ? "#4a6185" : "#6b4a2b"}" stroke-width="2.2"/>
        <rect x="-24" y="${y - 22}" width="8" height="21" fill="#d96b6b"/>
        <rect x="-14" y="${y - 19}" width="7" height="18" fill="#5ea8ff"/>
        <rect x="-5" y="${y - 24}" width="9" height="23" fill="#63b883"/>
        <rect x="7" y="${y - 18}" width="8" height="17" fill="#f0c15a"/>
      `).join("")}
    </g>`;
  }

  function drawBathtub(px, floorY, night) {
    const x = Math.max(84, Math.min(316, px));
    return `<g transform="translate(${x.toFixed(1)} ${floorY.toFixed(1)})">
      <path d="M-64 -40 H64 V-12 Q64 0 46 0 H-46 Q-64 0 -64 -12 Z" fill="${night ? "#425c7a" : "#ffffff"}" stroke="#5b7591" stroke-width="2"/>
      <rect x="-68" y="-45" width="136" height="8" rx="4" fill="${night ? "#5c7ca3" : "#e8f2fa"}" stroke="#5b7591" stroke-width="1.5"/>
      <path d="M52 -45 V-60 Q52 -66 44 -64" fill="none" stroke="#8fa6bd" stroke-width="2.5" stroke-linecap="round"/>
    </g>`;
  }

  function drawStaircase(px, floorY, night) {
    const onLeft = px < 200;
    const col = night ? "#334b6b" : "#c6d3df";
    const stroke = night ? "#5c7ca3" : "#6a8096";
    const steps = [0, 1, 2, 3, 4].map(i => {
      const w = 110 - i * 18;
      const sx = onLeft ? 16 : (384 - w);
      const sy = floorY - (i + 1) * 20;
      return `<rect x="${sx}" y="${sy}" width="${w}" height="20" fill="${col}" stroke="${stroke}" stroke-width="1.3"/>`;
    }).join("");
    return `<g opacity="0.82">${steps}</g>`;
  }

  function drawDeskTable(px, floorY, night) {
    const x = Math.max(56, Math.min(344, px));
    return `<g transform="translate(${x.toFixed(1)} ${floorY.toFixed(1)})">
      <rect x="-44" y="-48" width="88" height="8" rx="2.5" fill="${night ? "#4a3b52" : "#a87e54"}" stroke="${night ? "#261c2e" : "#5e4328"}" stroke-width="1.4"/>
      <rect x="-36" y="-40" width="6" height="40" fill="${night ? "#382c40" : "#805e3c"}"/>
      <rect x="30" y="-40" width="6" height="40" fill="${night ? "#382c40" : "#805e3c"}"/>
    </g>`;
  }

  /* ---------- 第 2 层（自托管 450+ GitHub 开源矢量素材） & 第 3 层（AI 内联安全 SVG）渲染 ---------- */
  function drawLibraryPropIcon(cx, baseY, icon, label, opts = {}) {
    const size = opts.isFg ? 56 : (opts.isBg ? 40 : 48);
    const x = cx - size / 2;
    const y = baseY - size - 4;
    const night = !!opts.night;
    const scoped = (global.PropIcons && global.PropIcons.scopeSvg) ? global.PropIcons.scopeSvg(icon.b) : icon.b;
    const body = icon.m
      ? `<g fill="${night ? "#d2e6ff" : "#324c66"}">${scoped}</g>`
      : scoped;
    const lblW = Math.max(36, Math.min(82, textCols(label) * 5.6 + 14));
    return `<g opacity="${opts.blur ? "0.78" : "0.96"}">
      <ellipse cx="${cx.toFixed(1)}" cy="${(baseY - 1).toFixed(1)}" rx="${(size * 0.42).toFixed(1)}" ry="4.2" fill="rgba(16,30,48,0.18)"/>
      <svg x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${size}" height="${size}" viewBox="0 0 ${icon.w || 32} ${icon.h || 32}">${body}</svg>
      <rect x="${(cx - lblW / 2).toFixed(1)}" y="${(baseY - 4).toFixed(1)}" width="${lblW.toFixed(0)}" height="14" rx="4" fill="${night ? "rgba(18,32,52,0.82)" : "rgba(255,255,255,0.88)"}"/>
      <text x="${cx.toFixed(1)}" y="${(baseY + 6).toFixed(1)}" text-anchor="middle" font-size="8.8" font-weight="600" fill="${night ? "#dcecff" : "#2b4157"}">${esc(label)}</text>
    </g>`;
  }

  function drawAiInlineSvgProp(cx, baseY, safeSvg, label, opts = {}) {
    const size = opts.isFg ? 56 : (opts.isBg ? 42 : 50);
    const x = cx - size / 2;
    const y = baseY - size - 4;
    const night = !!opts.night;
    const lblW = Math.max(36, Math.min(82, textCols(label) * 5.6 + 14));
    return `<g opacity="0.96">
      <ellipse cx="${cx.toFixed(1)}" cy="${(baseY - 1).toFixed(1)}" rx="${(size * 0.42).toFixed(1)}" ry="4.2" fill="rgba(16,30,48,0.18)"/>
      <svg x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${size}" height="${size}" viewBox="0 0 64 64">${safeSvg}</svg>
      <rect x="${(cx - lblW / 2).toFixed(1)}" y="${(baseY - 4).toFixed(1)}" width="${lblW.toFixed(0)}" height="14" rx="4" fill="${night ? "rgba(18,32,52,0.82)" : "rgba(255,255,255,0.88)"}"/>
      <text x="${cx.toFixed(1)}" y="${(baseY + 6).toFixed(1)}" text-anchor="middle" font-size="8.8" font-weight="600" fill="${night ? "#dcecff" : "#2b4157"}">${esc(label)}</text>
    </g>`;
  }

  function drawCustomPropMarker(cx, baseY, label, night) {
    const w = Math.max(54, Math.min(92, textCols(label) * 6 + 20));
    const h = 34;
    const x = cx - w / 2, y = baseY - h;
    return `<g opacity="0.9">
      <ellipse cx="${cx.toFixed(1)}" cy="${(baseY + 1).toFixed(1)}" rx="${(w * 0.42).toFixed(1)}" ry="3.6" fill="rgba(22,40,63,0.14)"/>
      <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${w.toFixed(0)}" height="${h}" rx="7"
            fill="${night ? "rgba(44,74,110,0.72)" : "rgba(255,255,255,0.88)"}"
            stroke="${night ? "#82d4f7" : "#4b6b8a"}" stroke-width="1.4"/>
      <circle cx="${cx.toFixed(1)}" cy="${(y + 11).toFixed(1)}" r="4.5" fill="none" stroke="${night ? "#9fd8a8" : "#2f7d57"}" stroke-width="1.5"/>
      <text x="${cx.toFixed(1)}" y="${(y + 27).toFixed(1)}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${night ? "#e5f0ff" : "#25384b"}">${esc(label)}</text>
    </g>`;
  }

  function renderScenePropItem(item, ctx) {
    const { floorY, aspect, night, spec, centerX, hgt, isPortraitClose } = ctx;
    const isWide = aspect === "16:9";
    const leftEdge = isWide ? 82 : 142;
    const rightEdge = isWide ? 314 : 258;
    const bgRightX = isWide ? 306 : 254;
    const bgLeftX = isWide ? 94 : 146;
    const posX = (pos) => {
      if (pos === "left" || pos === "fg_left") return leftEdge;
      if (pos === "bg_left") return bgLeftX;
      if (pos === "bg_right") return bgRightX;
      if (pos === "center") return 200;
      return rightEdge;
    };
    const isBg = item.pos === "bg_right" || item.pos === "bg_left" || item.pos === "bg_top";
    const isFg = item.pos === "fg_left" || item.pos === "fg_right";
    const base = isBg ? (floorY - 22) : (isFg ? (floorY + 6) : (floorY + 3));
    const px = posX(item.pos);

    switch (item.kind) {
      case "bed":
        return { layer: "back", svg: drawBed(px, floorY + 2, hgt, isWide, night, item.label || "床") };
      case "sofa":
        return { layer: "back", svg: drawSofa(px, floorY + 2, hgt, night) };
      case "rug":
        return { layer: "back", svg: drawRug(item.pos === "right" ? rightEdge - 20 : (isWide ? 148 : 184), floorY, isWide, night) };
      case "curtain":
        return { layer: isFg ? "front" : "back", svg: drawCurtain(item.pos, isFg, item.blur, night) };
      case "doorframe":
        return { layer: isFg ? "front" : "back", svg: drawDoorframe(isFg || item.blur, night) };
      case "window":
        return { layer: "back", svg: drawWindow(px, night, spec) };
      case "table_lamp":
        return { layer: (isFg || isPortraitClose) ? "front" : "mid", svg: drawTableLamp(px, base, isPortraitClose, isFg, item.blur, night) };
      case "floor_lamp":
        return { layer: "back", svg: drawFloorLamp(px, floorY, night) };
      case "nightstand":
        return { layer: "back", svg: drawNightstand(px, floorY + 2, night) };
      case "bookshelf":
        return { layer: "back", svg: drawBookshelf(px, floorY + 2, night) };
      case "bathtub":
        return { layer: "back", svg: drawBathtub(px, floorY + 2, night) };
      case "staircase":
        return { layer: "back", svg: drawStaircase(px, floorY + 2, night) };
      case "desk_table":
        return { layer: "back", svg: drawDeskTable(px, floorY + 2, night) };
      case "motorcycle": {
        const bikeScale = isBg ? 0.68 : (isWide ? 1.02 : 0.88);
        const bx = (!isBg && spec.pose === "lean_bike") ? Math.min(315, centerX + 104) : px;
        const flip = item.pos === "left" || item.pos === "bg_left" || item.pos === "fg_left";
        return { layer: isBg ? "back" : "mid", svg: drawMotorcycle(bx, base, bikeScale, flip, item.label) };
      }
      case "car":
        return { layer: "back", svg: drawCar(px, base, isBg ? 0.72 : 0.95, item.label) };
      case "lightbeam":
        return { layer: "back", svg: drawLightBeam(item.pos, spec, night) };
      case "smoke": {
        const sy = item.pos === "bg_top" ? 72 : (isFg ? floorY - 12 : 132);
        const sx = item.pos === "bg_top" ? 200 : px;
        return { layer: isFg ? "front" : "back", svg: drawSmoke(sx, sy, isWide ? 1.2 : 1.0, night) };
      }
      case "backdrop":
        return { layer: "back", svg: drawBackdropFabric(night) };
      case "beachball":
        return { layer: "front", svg: drawBeachBall(item.pos.includes("left") ? 132 : 268, Math.min(208, floorY - 2), 14) };
      case "suitcase":
        return {
          layer: isFg ? "front" : "back",
          svg: `<g transform="translate(${px} ${base})">
            <rect x="-20" y="-28" width="40" height="28" rx="4" fill="#8b5a3c" stroke="#4a2e1d" stroke-width="1.5"/>
            <path d="M-8 -28 V-34 H8 V-28" fill="none" stroke="#4a2e1d" stroke-width="2"/>
            <line x1="-10" y1="-28" x2="-10" y2="0" stroke="#d4a359" stroke-width="2.2"/>
            <line x1="10" y1="-28" x2="10" y2="0" stroke="#d4a359" stroke-width="2.2"/>
          </g>`,
        };
      case "neon":
        return {
          layer: "back",
          svg: `<g transform="translate(${px} 70)">
            <rect x="-32" y="-16" width="64" height="30" rx="5" fill="rgba(22,36,56,0.8)" stroke="#ff6b9d" stroke-width="2"/>
            <line x1="-22" y1="-4" x2="22" y2="-4" stroke="#54e8ff" stroke-width="2.2" stroke-linecap="round"/>
            <line x1="-16" y1="5" x2="16" y2="5" stroke="#ff9ff3" stroke-width="2" stroke-linecap="round"/>
          </g>`,
        };
      case "fence":
        return {
          layer: "back",
          svg: `<g opacity="0.45" stroke="#5d7083" stroke-width="1.3">
            <rect x="24" y="42" width="352" height="168" fill="none" stroke-width="2"/>
            ${[60, 110, 160, 210, 260, 310, 340].map(x => `<line x1="${x}" y1="42" x2="${x}" y2="210"/>`).join("")}
            <line x1="24" y1="98" x2="376" y2="98"/><line x1="24" y1="154" x2="376" y2="154"/>
          </g>`,
        };
      case "mirror":
        return {
          layer: "back",
          svg: `<g transform="translate(${px} ${base})">
            <rect x="-20" y="-118" width="40" height="114" rx="18" fill="#dfeef9" stroke="#5b6f82" stroke-width="2.5"/>
            <line x1="-10" y1="-98" x2="8" y2="-76" stroke="#ffffff" stroke-width="3" opacity="0.8" stroke-linecap="round"/>
          </g>`,
        };
      case "arch":
        return {
          layer: "back",
          svg: `<path d="M110 ${floorY} V76 A90 54 0 0 1 290 76 V${floorY}" fill="none" stroke="${night ? "#4a6d94" : "#8da3b8"}" stroke-width="6" opacity="0.55"/>`,
        };
      case "guitar":
        return {
          layer: "mid",
          svg: `<g transform="translate(${px} ${base}) rotate(-12)">
            <ellipse cx="0" cy="-16" rx="14" ry="16" fill="#d3834b" stroke="#5e3315" stroke-width="1.5"/>
            <circle cx="0" cy="-18" r="4" fill="#3a200d"/>
            <rect x="-2.5" y="-66" width="5" height="38" fill="#5e3315"/>
            <rect x="-4.5" y="-74" width="9" height="10" rx="2" fill="#3a200d"/>
          </g>`,
        };
      case "skateboard":
        return {
          layer: "front",
          svg: `<g transform="translate(${px} ${base})">
            <rect x="-24" y="-8" width="48" height="6" rx="3" fill="#e67e22" stroke="#5e3315" stroke-width="1.3"/>
            <circle cx="-14" cy="-1" r="3.2" fill="#2c3e50"/><circle cx="14" cy="-1" r="3.2" fill="#2c3e50"/>
          </g>`,
        };
      case "helmet":
        return {
          layer: "front",
          svg: `<g transform="translate(${px} ${base})">
            <path d="M-12 0 A12 12 0 1 1 12 0 Z" fill="#32485f" stroke="#141f2c" stroke-width="1.5"/>
            <path d="M-10 -6 H6 Q10 -6 10 -1 H-10 Z" fill="#74b9ff" stroke="#141f2c" stroke-width="1.1"/>
          </g>`,
        };
      case "clock":
        return {
          layer: "back",
          svg: `<g transform="translate(200 52)" opacity="0.78">
            <circle r="16" fill="#ffffff" stroke="#3c556e" stroke-width="2"/>
            <line x1="0" y1="0" x2="0" y2="-9" stroke="#1f3448" stroke-width="1.8" stroke-linecap="round"/>
            <line x1="0" y1="0" x2="7" y2="3" stroke="#1f3448" stroke-width="1.5" stroke-linecap="round"/>
          </g>`,
        };
      case "petals":
        return {
          layer: "front",
          svg: `<g fill="#f7a8b8" opacity="0.78">
            <ellipse cx="92" cy="58" rx="5" ry="2.6" transform="rotate(28 92 58)"/>
            <ellipse cx="146" cy="92" rx="4.5" ry="2.4" transform="rotate(-22 146 92)"/>
            <ellipse cx="272" cy="64" rx="5.5" ry="2.8" transform="rotate(35 272 64)"/>
            <ellipse cx="310" cy="128" rx="4.5" ry="2.3" transform="rotate(-18 310 128)"/>
            <ellipse cx="116" cy="158" rx="4.5" ry="2.3" transform="rotate(15 116 158)"/>
          </g>`,
        };
      case "rain":
        return {
          layer: "front",
          svg: `<g stroke="#82b8e8" stroke-width="1.2" opacity="0.48" stroke-linecap="round">
            ${[[60, 40], [110, 80], [160, 30], [230, 60], [285, 42], [330, 95], [90, 150], [305, 160]].map(([x, y]) =>
              `<line x1="${x}" y1="${y}" x2="${x - 10}" y2="${y + 24}"/>`).join("")}
          </g>`,
        };
      case "streetlamp":
        return {
          layer: "back",
          svg: `<g transform="translate(${px} ${floorY})">
            <line x1="0" y1="0" x2="0" y2="-136" stroke="#3c4f63" stroke-width="3.2"/>
            <path d="M0 -136 Q16 -144 26 -132" fill="none" stroke="#3c4f63" stroke-width="2.6"/>
            <circle cx="26" cy="-129" r="6" fill="#ffeaa7"/>
            <polygon points="26,-123 6,-20 46,-20" fill="#ffeaa7" opacity="0.16"/>
          </g>`,
        };
      default: {
        const side = px >= 200 ? "R" : "L";
        const idx = ctx.customSlot[side] || 0;
        ctx.customSlot[side] = idx + 1;
        const shiftX = idx * (side === "R" ? -64 : 64);
        const shiftY = (idx % 2) * -18;
        const cx = Math.max(46, Math.min(354, px + shiftX));
        const by = base + shiftY;
        // 第 3 层优先：AI 针对冷门/虚构道具输出的安全内联矢量
        if (item.svg) {
          return { layer: isFg ? "front" : "mid", svg: drawAiInlineSvgProp(cx, by, item.svg, item.label, { isFg, isBg, night }) };
        }
        // 第 2 层：自托管 450+ GitHub 开源矢量素材库（Fluent Emoji Flat MIT + MDI Apache-2.0）
        const libIcon = (global.PropIcons && global.PropIcons.lookup) ? global.PropIcons.lookup(item.rawLabel || item.label, item.en) : null;
        if (libIcon) {
          return { layer: isFg ? "front" : "mid", svg: drawLibraryPropIcon(cx, by, libIcon, item.label, { isFg, isBg, night, blur: item.blur }) };
        }
        return { layer: isFg ? "front" : "back", svg: drawCustomPropMarker(cx, by, item.label, night) };
      }
    }
  }

  /* ---------- 关节人体姿态绘制（含靠机车/格挡/握拳气场/握拳特写等 22 种姿态） ---------- */
  function drawLimb(p0, p1, p2, w1, w2, fillCol, darkCol, endType) {
    const seg = (a, b, w) => `
      <line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}"
            stroke="${darkCol}" stroke-width="${(w + 2.2).toFixed(1)}" stroke-linecap="round"/>
      <line x1="${a[0].toFixed(1)}" y1="${a[1].toFixed(1)}" x2="${b[0].toFixed(1)}" y2="${b[1].toFixed(1)}"
            stroke="${fillCol}" stroke-width="${w.toFixed(1)}" stroke-linecap="round"/>`;
    const joint = `<circle cx="${p1[0].toFixed(1)}" cy="${p1[1].toFixed(1)}" r="${(w2 * 0.48).toFixed(1)}" fill="#ffffff" stroke="${darkCol}" stroke-width="1.2" opacity="0.9"/>`;
    let tip = "";
    if (endType === "hand") {
      tip = `<circle cx="${p2[0].toFixed(1)}" cy="${p2[1].toFixed(1)}" r="${(w2 * 0.62).toFixed(1)}" fill="#ffe3c4" stroke="${darkCol}" stroke-width="1.1"/>`;
    } else if (endType === "fist") {
      tip = `<rect x="${(p2[0] - w2 * 0.72).toFixed(1)}" y="${(p2[1] - w2 * 0.68).toFixed(1)}" width="${(w2 * 1.44).toFixed(1)}" height="${(w2 * 1.36).toFixed(1)}" rx="2.5" fill="#ffe3c4" stroke="${darkCol}" stroke-width="1.3"/>`;
    } else if (endType === "footL" || endType === "footR") {
      const dir = endType === "footR" ? 1 : -1;
      const fw = Math.max(5.5, w2 * 1.45);
      const fh = Math.max(3.4, w2 * 0.68);
      tip = `<ellipse cx="${(p2[0] + dir * fw * 0.28).toFixed(1)}" cy="${(p2[1] + fh * 0.25).toFixed(1)}" rx="${(fw * 0.62).toFixed(1)}" ry="${(fh * 0.65).toFixed(1)}" fill="${darkCol}"/>`;
    }
    return seg(p0, p1, w1) + seg(p1, p2, w2) + joint + tip;
  }

  function drawMannequin(cx, baseY, h, opts = {}) {
    const idx = opts.colorIdx || 0;
    const col = opts.color || CHAR_COLORS[idx % CHAR_COLORS.length];
    const light = CHAR_LIGHT[idx % CHAR_LIGHT.length];
    const dark = CHAR_DARK[idx % CHAR_DARK.length];
    const hair = opts.hair || "long";
    const spec = opts.spec || { pose: opts.pose || "stand_natural", mood: "gentle", headTilt: 0, lookSide: "cam" };
    const pose = spec.pose || "stand_natural";
    const showHalo = !!opts.showHalo;
    const mirror = opts.mirror ? -1 : 1;

    const u = h / 100;
    const P = (x, y) => [cx + x * u * mirror, baseY + y * u];

    let dy = 0;
    let bodyShiftX = 0;
    let torsoTilt = 0;
    let hipW = 9.0;
    let headY = -88;
    let neckY = -77;
    let shY = -72;
    let waistY = -54;
    let hipY = -45;
    let backView = false;
    let handEndL = "hand", handEndR = "hand";

    let shL = [-11.2, -72], elL = [-16.5, -55], haL = [-14.0, -39];
    let shR = [11.2, -72], elR = [16.0, -56], haR = [14.5, -40];
    let hpL = [-5.8, -45], knL = [-8.2, -23], ftL = [-9.5, -2];
    let hpR = [5.8, -45], knR = [7.6, -23], ftR = [10.5, -2];

    let heldProp = null;
    let shadowScale = 1.0;
    let extraFx = "";

    switch (pose) {
      case "lean_bike":
        // 侧身靠机车：上身微倾靠向右侧机车，右手伸出搭在油箱上，右脚抬起踩在脚踏上，左手垂落握拳
        torsoTilt = 7;
        shL = [-9, -71]; elL = [-17, -54]; haL = [-16, -37]; handEndL = "fist";
        shR = [11, -71]; elR = [28, -56]; haR = [44, -42]; // 右手搭在右侧机车油箱上
        hpL = [-6, -45]; knL = [-11, -23]; ftL = [-15, -2]; // 重心后脚踩地
        hpR = [6, -45]; knR = [21, -28]; ftR = [31, -13];   // 右脚踩上机车脚踏
        break;

      case "guard":
        // 格挡半身架势：身体侧转，一手抬到肩前格挡（手背朝外），另一手护肋，气场拉满
        torsoTilt = -4;
        shL = [-10, -72]; elL = [-18, -55]; haL = [-7, -46]; handEndL = "fist";
        shR = [10, -72]; elR = [20, -61]; haR = [6, -77]; handEndR = "fist"; // 抬手至肩前格挡
        hpL = [-6, -45]; knL = [-9, -23]; ftL = [-12, -2];
        hpR = [6, -45]; knR = [9, -23]; ftR = [13, -2];
        break;

      case "power_stand":
        // 超低机位气场站姿：双脚分开一脚宽，双拳垂在身侧微微外张，胸肩展开
        shL = [-12, -72]; elL = [-21, -56]; haL = [-23, -39]; handEndL = "fist";
        shR = [12, -72]; elR = [21, -56]; haR = [23, -39]; handEndR = "fist";
        hpL = [-6.5, -45]; knL = [-11, -23]; ftL = [-15, -2];
        hpR = [6.5, -45]; knR = [11, -23]; ftR = [15, -2];
        break;

      case "fist_closeup":
        // 特写握拳：主体脸在上方，手臂配合前景大拳头
        shL = [-11.5, -72]; elL = [-18, -58]; haL = [-14, -72]; handEndL = "fist";
        shR = [11.5, -72]; elR = [16, -56]; haR = [13, -41];
        break;

      case "jump":
        dy = -16 * u;
        shadowScale = 0.62;
        torsoTilt = 3;
        shL = [-11, -72]; elL = [-22, -62]; haL = [-31, -50];
        shR = [11, -72]; elR = [20, -86]; haR = [24, -101];
        hpL = [-6, -45]; knL = [-16, -28]; ftL = [-8, -11];
        hpR = [6, -45]; knR = [18, -32]; ftR = [25, -15];
        if (spec.prop) heldProp = { type: spec.prop, hand: "R", angle: -42 };
        extraFx = `
          <path d="M${(cx - 28 * u).toFixed(1)} ${(baseY - 10 * u).toFixed(1)} Q${cx.toFixed(1)} ${(baseY + 2 * u).toFixed(1)} ${(cx + 28 * u).toFixed(1)} ${(baseY - 10 * u).toFixed(1)}" fill="none" stroke="${col}" stroke-width="1.8" stroke-dasharray="4 4" opacity="0.55"/>
          <path d="M${(cx - 34 * u).toFixed(1)} ${(baseY - 66 * u).toFixed(1)} q-6 10 -2 20 M${(cx + 34 * u).toFixed(1)} ${(baseY - 76 * u).toFixed(1)} q6 10 2 20" fill="none" stroke="${col}" stroke-width="1.6" stroke-linecap="round" opacity="0.5"/>
        `;
        break;

      case "aim":
        torsoTilt = -3;
        shL = [-9, -72]; elL = [3, -64]; haL = [19, -71];
        shR = [9, -72]; elR = [17, -60]; haR = [26, -73];
        hpL = [-6, -45]; knL = [-10, -23]; ftL = [-13, -2];
        hpR = [6, -45]; knR = [9, -23]; ftR = [12, -2];
        heldProp = { type: spec.prop || "watergun", hand: "R", angle: -18 };
        extraFx = `<line x1="${(cx + 34 * u * mirror).toFixed(1)}" y1="${(baseY - 78 * u).toFixed(1)}" x2="${(cx + 60 * u * mirror).toFixed(1)}" y2="${(baseY - 87 * u).toFixed(1)}" stroke="${col}" stroke-width="1.4" stroke-dasharray="4 4" opacity="0.55"/>`;
        break;

      case "hold_hip":
        torsoTilt = -2;
        shL = [-11.2, -72]; elL = [-21.5, -59]; haL = [-10.5, -50];
        shR = [11.2, -72]; elR = [17.5, -55]; haR = [16.5, -39];
        hpL = [-6, -45]; knL = [-9, -23]; ftL = [-11, -2];
        hpR = [6, -45]; knR = [8, -23]; ftR = [11, -2];
        if (spec.prop) heldProp = { type: spec.prop, hand: "R", angle: 74 };
        break;

      case "hold_weapon":
        torsoTilt = -1.5;
        shL = [-11.2, -72]; elL = [-18.5, -58]; haL = [-12, -48];
        shR = [11.2, -72]; elR = [18, -56]; haR = [19, -42];
        hpL = [-6, -45]; knL = [-8, -23]; ftL = [-10, -2];
        hpR = [6, -45]; knR = [9, -23]; ftR = [12, -2];
        if (spec.prop) heldProp = { type: spec.prop, hand: "R", angle: spec.prop === "umbrella" ? -68 : 65 };
        break;

      case "hat_tip":
        shL = [-11.5, -72]; elL = [-21, -66]; haL = [-13, -92];
        shR = [11.5, -72]; elR = [16, -56]; haR = [14, -40];
        break;

      case "chin_rest":
        shL = [-11.5, -72]; elL = [-19, -62]; haL = [-7, -81];
        shR = [11.5, -72]; elR = [16, -56]; haR = [13, -40];
        break;

      case "v_sign":
        shL = [-11.5, -72]; elL = [-20, -61]; haL = [-14, -82];
        shR = [11.5, -72]; elR = [19, -58]; haR = [10, -49];
        break;

      case "sit_bed":
        // 侧坐床沿：身体微后仰，一手撑床面，单腿曲起轻搭床沿，另一腿垂地
        headY = -77; neckY = -66; shY = -61; waistY = -43; hipY = -33;
        torsoTilt = -6;
        shL = [-10.5, -61]; elL = [-19, -46]; haL = [-24, -33]; // 左手微后撑床面
        shR = [10.5, -61]; elR = [17, -47]; haR = [11, -33];
        hpL = [-5, -33]; knL = spec.legBent ? [-18, -36] : [-14, -22]; ftL = spec.legBent ? [-9, -18] : [-20, -2];
        hpR = [5, -33]; knR = [14, -21]; ftR = [17, -2];
        break;

      case "sit_sofa":
        headY = -77; neckY = -66; shY = -61; waistY = -43; hipY = -33;
        torsoTilt = -4;
        shL = [-10.5, -61]; elL = [-21, -50]; haL = [-26, -42];
        shR = [10.5, -61]; elR = [18, -47]; haR = [10, -34];
        hpL = [-5, -33]; knL = [-15, -22]; ftL = [-21, -2];
        hpR = [5, -33]; knR = [11, -22]; ftR = [14, -2];
        break;

      case "touch_curtain":
        // 窗边撩帘：身体微侧回眸，一手抬起轻触前景窗帘
        torsoTilt = 3;
        shL = [-10.5, -72]; elL = [-24, -64]; haL = [-34, -74];
        shR = [10.5, -72]; elR = [15, -56]; haR = [12, -41];
        hpL = [-5.8, -45]; knL = [-8, -23]; ftL = [-10, -2];
        hpR = [5.8, -45]; knR = [8, -23]; ftR = [11, -2];
        break;

      case "walk_toward":
        // 迎面缓步走向镜头：自然摆臂、前后迈步、眼神锁定镜头
        torsoTilt = 1.5;
        shL = [-11, -72]; elL = [-19, -56]; haL = [-16, -40];
        shR = [11, -72]; elR = [18, -57]; haR = [22, -44];
        hpL = [-5.5, -45]; knL = [-10, -23]; ftL = [-14, -4];
        hpR = [5.5, -45]; knR = [10, -22]; ftR = [13, -1];
        break;

      case "touch_hair":
        // 特写轻触发梢：单手优雅抬起靠近发尾与侧脸
        shL = [-11.5, -72]; elL = [-16, -56]; haL = [-13, -41];
        shR = [11.5, -72]; elR = [22, -60]; haR = [12, -79];
        break;

      case "sit_chair":
      case "vault":
        headY = -78; neckY = -67; shY = -62; waistY = -44; hipY = -34;
        torsoTilt = -2;
        shL = [-10.5, -62];
        if (spec.weaponShoulder || spec.prop) {
          elL = [-18, -50]; haL = [-12, -62];
          if (spec.prop) heldProp = { type: spec.prop, hand: "L", angle: -125 };
        } else {
          elL = [-16, -46]; haL = [-6, -34];
        }
        shR = [10.5, -62];
        if (spec.armChairBack) {
          elR = [20, -56]; haR = [23, -47];
        } else {
          elR = [16, -46]; haR = [8, -34];
        }
        hpL = [-5, -34]; knL = [-15, -24]; ftL = [-22, -2];
        hpR = [4, -34]; knR = [-7, -23]; ftR = [-12, -2];
        break;

      case "crouch":
        headY = -66; neckY = -55; shY = -50; waistY = -34; hipY = -24;
        shL = [-10.5, -50]; elL = [-18, -34]; haL = [-10, -22];
        shR = [10.5, -50]; elR = [17, -34]; haR = [11, -18];
        hpL = [-5, -24]; knL = [-17, -26]; ftL = [-12, -2];
        hpR = [5, -24]; knR = [15, -16]; ftR = [10, -2];
        if (spec.prop) heldProp = { type: spec.prop, hand: "R", angle: 35 };
        break;

      case "run":
        dy = -4 * u;
        torsoTilt = 9;
        shL = [-7, -71]; elL = [-20, -61]; haL = [-26, -50];
        shR = [12, -71]; elR = [23, -64]; haR = [28, -75];
        hpL = [-5, -45]; knL = [-19, -29]; ftL = [-31, -14];
        hpR = [6, -45]; knR = [20, -27]; ftR = [15, -6];
        shadowScale = 0.8;
        extraFx = `<path d="M${(cx - 46 * u).toFixed(1)} ${(baseY - 72 * u).toFixed(1)} h18 M${(cx - 50 * u).toFixed(1)} ${(baseY - 54 * u).toFixed(1)} h22" stroke="${col}" stroke-width="1.8" stroke-linecap="round" opacity="0.45"/>`;
        break;

      case "walkaway":
        backView = true;
        shL = [-11, -72]; elL = [-16, -56]; haL = [-13, -40];
        shR = [11, -72]; elR = [17, -56]; haR = [19, -43];
        hpL = [-5, -45]; knL = [-8, -23]; ftL = [-10, -2];
        hpR = [5, -45]; knR = [10, -24]; ftR = [14, -7];
        break;

      case "glance_back":
        torsoTilt = 4;
        shL = [-9.5, -72]; elL = [-14, -56]; haL = [-11, -41];
        shR = [9.5, -72]; elR = [14, -57]; haR = [10, -45];
        hpL = [-5, -45]; knL = [-7, -23]; ftL = [-9, -2];
        hpR = [5, -45]; knR = [7, -23]; ftR = [10, -2];
        break;

      case "arms_crossed":
        shL = [-11.5, -72]; elL = [-16, -56]; haL = [7, -57];
        shR = [11.5, -72]; elR = [16, -56]; haR = [-7, -59];
        hpL = [-6, -45]; knL = [-8, -23]; ftL = [-10, -2];
        hpR = [6, -45]; knR = [8, -23]; ftR = [10, -2];
        break;

      case "akimbo":
        torsoTilt = -2;
        shL = [-11.2, -72]; elL = [-21.5, -59]; haL = [-10.5, -50];
        shR = [11.2, -72]; elR = [20.5, -59]; haR = [10.5, -50];
        hpL = [-6, -45]; knL = [-8, -23]; ftL = [-10, -2];
        hpR = [6, -45]; knR = [9, -23]; ftR = [12, -2];
        break;

      case "lean":
        torsoTilt = -7;
        shL = [-13, -71]; elL = [-20, -56]; haL = [-17, -42];
        shR = [8, -72]; elR = [15, -58]; haR = [9, -49];
        hpL = [-6, -45]; knL = [-9, -23]; ftL = [-11, -2];
        hpR = [5, -45]; knR = [3, -22]; ftR = [-4, -3];
        break;

      case "cheer":
        shL = [-11, -72]; elL = [-22, -83]; haL = [-26, -98];
        shR = [11, -72]; elR = [22, -83]; haR = [26, -98];
        hpL = [-6, -45]; knL = [-9, -23]; ftL = [-12, -2];
        hpR = [6, -45]; knR = [9, -23]; ftR = [12, -2];
        break;

      case "reach":
        shL = [-11, -72]; elL = [-17, -57]; haL = [-13, -43];
        shR = [11, -72]; elR = [23, -69]; haR = [36, -74];
        if (spec.prop) heldProp = { type: spec.prop, hand: "R", angle: -10 };
        break;

      case "desk":
        headY = -78; neckY = -67; shY = -62; waistY = -44; hipY = -34;
        shL = [-11, -62]; elL = [-21, -48]; haL = [-9, -44];
        shR = [11, -62]; elR = [21, -48]; haR = [9, -44];
        hpL = [-6, -34]; knL = [-9, -18]; ftL = [-9, -2];
        hpR = [6, -34]; knR = [9, -18]; ftR = [9, -2];
        break;

      case "sleep":
        headY = -58; neckY = -52; shY = -52; waistY = -40; hipY = -32;
        shL = [-12, -52]; elL = [-22, -46]; haL = [-6, -48];
        shR = [12, -52]; elR = [22, -46]; haR = [6, -48];
        hpL = [-6, -32]; knL = [-8, -17]; ftL = [-8, -2];
        hpR = [6, -32]; knR = [8, -17]; ftR = [8, -2];
        break;

      case "backtoback":
        torsoTilt = -6;
        shL = [-9, -72]; elL = [-14, -56]; haL = [3, -57];
        shR = [8, -72]; elR = [12, -56]; haR = [-5, -59];
        hpL = [-5, -45]; knL = [-8, -23]; ftL = [-10, -2];
        hpR = [5, -45]; knR = [7, -23]; ftR = [9, -2];
        break;

      case "stretch":
        shL = [-11, -72]; elL = [-24, -64]; haL = [-31, -52];
        shR = [11, -72]; elR = [20, -84]; haR = [16, -98];
        hpL = [-6, -45]; knL = [-14, -23]; ftL = [-18, -2];
        hpR = [6, -45]; knR = [14, -23]; ftR = [18, -2];
        break;

      case "signal":
        shL = [-11, -72]; elL = [-17, -57]; haL = [-12, -44];
        shR = [11, -72]; elR = [21, -76]; haR = [24, -92];
        break;

      case "closeup":
        shL = [-11.5, -72]; elL = [-16.5, -56]; haL = [-13, -41];
        shR = [11.5, -72]; elR = [16.5, -56]; haR = [13, -41];
        break;

      default:
        torsoTilt = -1.5;
        shL = [-11.2, -72]; elL = [-17.5, -56]; haL = [-14, -41];
        shR = [11.2, -72]; elR = [18, -58]; haR = [12, -47];
        hpL = [-5.8, -45]; knL = [-7.8, -23]; ftL = [-9, -2];
        hpR = [5.8, -45]; knR = [8.5, -23]; ftR = [11.5, -2];
    }

    const headCenter = P(bodyShiftX + torsoTilt * 0.65, headY);
    const headRx = 8.4 * u;
    const headRy = 9.4 * u;
    const wUpperArm = Math.max(3.6, 4.4 * u);
    const wLowerArm = Math.max(3.0, 3.6 * u);
    const wUpperLeg = Math.max(4.4, 5.4 * u);
    const wLowerLeg = Math.max(3.5, 4.3 * u);

    const groundShadow = opts.hideShadow ? "" :
      `<ellipse cx="${cx.toFixed(1)}" cy="${(baseY + 1).toFixed(1)}" rx="${(17 * u * shadowScale).toFixed(1)}" ry="${(3.8 * u * shadowScale).toFixed(1)}" fill="rgba(20,38,58,${(0.16 * shadowScale).toFixed(2)})"/>`;

    const hx = headCenter[0], hy = headCenter[1];
    const flow = spec.hairFlow ? 11 * u * mirror : 0;
    let backHair = "";
    if (hair === "twin") {
      backHair = `
        <path d="M${(hx - headRx * 0.95).toFixed(1)} ${(hy - headRy * 0.2).toFixed(1)} Q${(hx - headRx * 2.2 - flow * 0.4).toFixed(1)} ${(hy + 14 * u).toFixed(1)} ${(hx - headRx * 1.45 - flow).toFixed(1)} ${(hy + 32 * u).toFixed(1)} Q${(hx - headRx * 0.85 - flow * 0.4).toFixed(1)} ${(hy + 16 * u).toFixed(1)} ${(hx - headRx * 0.55).toFixed(1)} ${(hy + 2 * u).toFixed(1)} Z" fill="${col}" stroke="${dark}" stroke-width="1"/>
        <path d="M${(hx + headRx * 0.95).toFixed(1)} ${(hy - headRy * 0.2).toFixed(1)} Q${(hx + headRx * 2.2 - flow * 0.4).toFixed(1)} ${(hy + 14 * u).toFixed(1)} ${(hx + headRx * 1.45 - flow).toFixed(1)} ${(hy + 32 * u).toFixed(1)} Q${(hx + headRx * 0.85 - flow * 0.4).toFixed(1)} ${(hy + 16 * u).toFixed(1)} ${(hx + headRx * 0.55).toFixed(1)} ${(hy + 2 * u).toFixed(1)} Z" fill="${col}" stroke="${dark}" stroke-width="1"/>`;
    } else if (hair === "short") {
      backHair = `<ellipse cx="${hx.toFixed(1)}" cy="${(hy - headRy * 0.1).toFixed(1)}" rx="${(headRx * 1.16).toFixed(1)}" ry="${(headRy * 1.12).toFixed(1)}" fill="${col}"/>`;
    } else {
      backHair = `
        <path d="M${(hx - headRx * 1.12).toFixed(1)} ${(hy - headRy * 0.35).toFixed(1)}
                 C${(hx - headRx * 1.35 - flow * 0.3).toFixed(1)} ${(hy + 14 * u).toFixed(1)},
                  ${(hx - headRx * 1.25 - flow).toFixed(1)} ${(hy + 28 * u).toFixed(1)},
                  ${(hx - headRx * 0.65 - flow).toFixed(1)} ${(hy + 36 * u).toFixed(1)}
                 L${(hx + headRx * 0.85 - flow * 0.7).toFixed(1)} ${(hy + 35 * u).toFixed(1)}
                 C${(hx + headRx * 1.35 - flow * 0.2).toFixed(1)} ${(hy + 24 * u).toFixed(1)},
                  ${(hx + headRx * 1.3).toFixed(1)} ${(hy + 10 * u).toFixed(1)},
                  ${(hx + headRx * 1.12).toFixed(1)} ${(hy - headRy * 0.35).toFixed(1)} Z"
              fill="${col}" opacity="0.88" stroke="${dark}" stroke-width="1"/>`;
    }

    const pShL = P(shL[0] + torsoTilt * 0.5, shL[1]);
    const pShR = P(shR[0] + torsoTilt * 0.5, shR[1]);
    const pWaL = P(-6.6 + torsoTilt * 0.2, waistY);
    const pWaR = P(6.6 + torsoTilt * 0.2, waistY);
    const pHpL = P(-hipW, hipY);
    const pHpR = P(hipW, hipY);
    const hemFlow = spec.hairFlow ? -6 * u * mirror : 0;
    const pHemL = P(-hipW - 3.2, hipY + 11);
    const pHemR = P(hipW + 3.2, hipY + 11);
    const torsoCenterTop = P(torsoTilt * 0.5, shY + 1);
    const torsoCenterBot = P(0, hipY + 1);

    const neckSvg = `<line x1="${P(torsoTilt * 0.55, neckY).map(v => v.toFixed(1)).join('" y1="')}" x2="${P(torsoTilt * 0.5, shY + 1).map(v => v.toFixed(1)).join('" y2="')}" stroke="#f4cfa8" stroke-width="${(4.6 * u).toFixed(1)}" stroke-linecap="round"/>`;

    const torsoSvg = `
      <path d="M${pShL[0].toFixed(1)} ${pShL[1].toFixed(1)}
               L${pShR[0].toFixed(1)} ${pShR[1].toFixed(1)}
               L${pWaR[0].toFixed(1)} ${pWaR[1].toFixed(1)}
               L${pHpR[0].toFixed(1)} ${pHpR[1].toFixed(1)}
               L${pHpL[0].toFixed(1)} ${pHpL[1].toFixed(1)}
               L${pWaL[0].toFixed(1)} ${pWaL[1].toFixed(1)} Z"
            fill="${light}" stroke="${dark}" stroke-width="1.6" stroke-linejoin="round"/>
      <path d="M${pWaL[0].toFixed(1)} ${pWaL[1].toFixed(1)}
               L${pWaR[0].toFixed(1)} ${pWaR[1].toFixed(1)}
               L${(pHemR[0] + hemFlow).toFixed(1)} ${pHemR[1].toFixed(1)}
               Q${cx.toFixed(1)} ${(pHemL[1] + 2.5 * u).toFixed(1)} ${(pHemL[0] + hemFlow).toFixed(1)} ${pHemL[1].toFixed(1)} Z"
            fill="${col}" opacity="0.82" stroke="${dark}" stroke-width="1.4" stroke-linejoin="round"/>
      <line x1="${torsoCenterTop[0].toFixed(1)}" y1="${torsoCenterTop[1].toFixed(1)}" x2="${torsoCenterBot[0].toFixed(1)}" y2="${torsoCenterBot[1].toFixed(1)}"
            stroke="${dark}" stroke-width="1.1" stroke-dasharray="3 3" opacity="0.45"/>
    `;

    const tiltDeg = (spec.headTilt || 0) * mirror;
    const lookDx = spec.lookSide === "right" ? headRx * 0.16 * mirror : 0;
    const lookDy = spec.lookDown ? headRy * 0.14 : 0;
    let faceSvg = "";
    if (!backView) {
      const eyeY = hy + headRy * 0.08 + lookDy;
      const eyeGap = headRx * 0.38;
      const eyeR = Math.max(1.3, headRx * 0.16);
      const browY = eyeY - headRy * 0.24;
      const mouthY = hy + headRy * 0.46;
      const mood = spec.mood || "gentle";

      let eyes = "";
      if (mood === "closed") {
        eyes = `
          <path d="M${(hx - eyeGap - eyeR).toFixed(1)} ${eyeY.toFixed(1)} q${eyeR.toFixed(1)} ${(eyeR * 0.8).toFixed(1)} ${(eyeR * 2).toFixed(1)} 0" fill="none" stroke="#2c3e50" stroke-width="1.4" stroke-linecap="round"/>
          <path d="M${(hx + eyeGap - eyeR).toFixed(1)} ${eyeY.toFixed(1)} q${eyeR.toFixed(1)} ${(eyeR * 0.8).toFixed(1)} ${(eyeR * 2).toFixed(1)} 0" fill="none" stroke="#2c3e50" stroke-width="1.4" stroke-linecap="round"/>`;
      } else {
        const browAng = mood === "determined" ? 1.5 : (mood === "smile" ? -0.9 : 0);
        eyes = `
          <line x1="${(hx - eyeGap - eyeR * 1.1).toFixed(1)}" y1="${(browY - browAng).toFixed(1)}" x2="${(hx - eyeGap + eyeR * 1.1).toFixed(1)}" y2="${(browY + browAng).toFixed(1)}" stroke="${dark}" stroke-width="1.35" stroke-linecap="round"/>
          <line x1="${(hx + eyeGap - eyeR * 1.1).toFixed(1)}" y1="${(browY + browAng).toFixed(1)}" x2="${(hx + eyeGap + eyeR * 1.1).toFixed(1)}" y2="${(browY - browAng).toFixed(1)}" stroke="${dark}" stroke-width="1.35" stroke-linecap="round"/>
          <ellipse cx="${(hx - eyeGap + lookDx).toFixed(1)}" cy="${eyeY.toFixed(1)}" rx="${(eyeR * 0.95).toFixed(1)}" ry="${(eyeR * (mood === "determined" ? 0.92 : 1.15)).toFixed(1)}" fill="#1f2d3d"/>
          <ellipse cx="${(hx + eyeGap + lookDx).toFixed(1)}" cy="${eyeY.toFixed(1)}" rx="${(eyeR * 0.95).toFixed(1)}" ry="${(eyeR * (mood === "determined" ? 0.92 : 1.15)).toFixed(1)}" fill="#1f2d3d"/>
          <circle cx="${(hx - eyeGap + lookDx - eyeR * 0.25).toFixed(1)}" cy="${(eyeY - eyeR * 0.28).toFixed(1)}" r="${Math.max(0.7, eyeR * 0.34).toFixed(1)}" fill="#ffffff"/>
          <circle cx="${(hx + eyeGap + lookDx - eyeR * 0.25).toFixed(1)}" cy="${(eyeY - eyeR * 0.28).toFixed(1)}" r="${Math.max(0.7, eyeR * 0.34).toFixed(1)}" fill="#ffffff"/>`;
      }
      const mouth = mood === "smile"
        ? `<path d="M${(hx - headRx * 0.24).toFixed(1)} ${mouthY.toFixed(1)} q${(headRx * 0.24).toFixed(1)} ${(headRy * 0.22).toFixed(1)} ${(headRx * 0.48).toFixed(1)} 0" fill="none" stroke="#c86b6b" stroke-width="1.4" stroke-linecap="round"/>`
        : mood === "determined"
        ? `<line x1="${(hx - headRx * 0.2).toFixed(1)}" y1="${mouthY.toFixed(1)}" x2="${(hx + headRx * 0.22).toFixed(1)}" y2="${(mouthY - 0.6).toFixed(1)}" stroke="#9e5a5a" stroke-width="1.35" stroke-linecap="round"/>`
        : `<path d="M${(hx - headRx * 0.16).toFixed(1)} ${mouthY.toFixed(1)} q${(headRx * 0.16).toFixed(1)} ${(headRy * 0.12).toFixed(1)} ${(headRx * 0.32).toFixed(1)} 0" fill="none" stroke="#b56c6c" stroke-width="1.25" stroke-linecap="round"/>`;
      const blush = mood === "smile"
        ? `<ellipse cx="${(hx - headRx * 0.56).toFixed(1)}" cy="${(eyeY + headRy * 0.22).toFixed(1)}" rx="${(headRx * 0.18).toFixed(1)}" ry="${(headRy * 0.09).toFixed(1)}" fill="#f39c9c" opacity="0.45"/>
           <ellipse cx="${(hx + headRx * 0.56).toFixed(1)}" cy="${(eyeY + headRy * 0.22).toFixed(1)}" rx="${(headRx * 0.18).toFixed(1)}" ry="${(headRy * 0.09).toFixed(1)}" fill="#f39c9c" opacity="0.45"/>`
        : "";
      faceSvg = blush + eyes + mouth;
    }

    const bangsSvg = backView
      ? `<ellipse cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" rx="${(headRx * 1.06).toFixed(1)}" ry="${(headRy * 1.04).toFixed(1)}" fill="${col}" stroke="${dark}" stroke-width="1.1"/>`
      : `<path d="M${(hx - headRx * 1.04).toFixed(1)} ${(hy - headRy * 0.12).toFixed(1)}
                 A${(headRx * 1.04).toFixed(1)} ${(headRy * 1.02).toFixed(1)} 0 0 1 ${(hx + headRx * 1.04).toFixed(1)} ${(hy - headRy * 0.12).toFixed(1)}
                 L${(hx + headRx * 0.92).toFixed(1)} ${(hy - headRy * 0.34).toFixed(1)}
                 L${(hx + headRx * 0.45).toFixed(1)} ${(hy - headRy * 0.14).toFixed(1)}
                 L${(hx + headRx * 0.12).toFixed(1)} ${(hy - headRy * 0.42).toFixed(1)}
                 L${(hx - headRx * 0.22).toFixed(1)} ${(hy - headRy * 0.12).toFixed(1)}
                 L${(hx - headRx * 0.62).toFixed(1)} ${(hy - headRy * 0.38).toFixed(1)}
                 L${(hx - headRx * 0.94).toFixed(1)} ${(hy - headRy * 0.14).toFixed(1)} Z"
               fill="${col}" stroke="${dark}" stroke-width="1"/>`;

    let hatSvg = "";
    if (spec.hat === "sunhat") {
      hatSvg = `
        <ellipse cx="${hx.toFixed(1)}" cy="${(hy - headRy * 0.72).toFixed(1)}" rx="${(headRx * 2.15).toFixed(1)}" ry="${(headRy * 0.44).toFixed(1)}" fill="#f2deb2" stroke="#9e7b44" stroke-width="1.3"/>
        <path d="M${(hx - headRx * 1.08).toFixed(1)} ${(hy - headRy * 0.75).toFixed(1)} A${(headRx * 1.08).toFixed(1)} ${(headRy * 0.85).toFixed(1)} 0 0 1 ${(hx + headRx * 1.08).toFixed(1)} ${(hy - headRy * 0.75).toFixed(1)} Z" fill="#ebd098" stroke="#9e7b44" stroke-width="1.2"/>
        <path d="M${(hx - headRx * 1.04).toFixed(1)} ${(hy - headRy * 0.78).toFixed(1)} Q${hx.toFixed(1)} ${(hy - headRy * 0.62).toFixed(1)} ${(hx + headRx * 1.04).toFixed(1)} ${(hy - headRy * 0.78).toFixed(1)}" fill="none" stroke="#2e6da4" stroke-width="2.2"/>`;
    } else if (spec.hat === "cap") {
      hatSvg = `
        <path d="M${(hx - headRx * 1.1).toFixed(1)} ${(hy - headRy * 0.6).toFixed(1)} A${(headRx * 1.1).toFixed(1)} ${(headRy * 0.75).toFixed(1)} 0 0 1 ${(hx + headRx * 1.1).toFixed(1)} ${(hy - headRy * 0.6).toFixed(1)} Z" fill="#2c4460" stroke="#16283f" stroke-width="1.2"/>
        <path d="M${(hx - headRx * 1.25).toFixed(1)} ${(hy - headRy * 0.58).toFixed(1)} Q${hx.toFixed(1)} ${(hy - headRy * 0.36).toFixed(1)} ${(hx + headRx * 1.35).toFixed(1)} ${(hy - headRy * 0.58).toFixed(1)}" fill="none" stroke="#16283f" stroke-width="2.4" stroke-linecap="round"/>`;
    }

    const haloSvg = showHalo
      ? `<ellipse cx="${hx.toFixed(1)}" cy="${(hy - headRy * 1.78).toFixed(1)}" rx="${(headRx * 1.05).toFixed(1)}" ry="${(headRy * 0.28).toFixed(1)}" fill="none" stroke="#7fc98a" stroke-width="2.2"/>`
      : "";

    const backHairGroup = `
      <g transform="rotate(${tiltDeg.toFixed(1)} ${hx.toFixed(1)} ${hy.toFixed(1)})">
        ${backHair}
      </g>`;

    const headGroup = `
      <g transform="rotate(${tiltDeg.toFixed(1)} ${hx.toFixed(1)} ${hy.toFixed(1)})">
        <ellipse cx="${hx.toFixed(1)}" cy="${hy.toFixed(1)}" rx="${headRx.toFixed(1)}" ry="${headRy.toFixed(1)}" fill="#ffe6cb" stroke="${dark}" stroke-width="1.25"/>
        ${faceSvg}
        ${bangsSvg}
        ${hatSvg}
        ${haloSvg}
      </g>`;

    const pLegL = [P(hpL[0], hpL[1]), P(knL[0], knL[1]), P(ftL[0], ftL[1])];
    const pLegR = [P(hpR[0], hpR[1]), P(knR[0], knR[1]), P(ftR[0], ftR[1])];
    const pArmL = [P(shL[0] + torsoTilt * 0.5, shL[1]), P(elL[0], elL[1]), P(haL[0], haL[1])];
    const pArmR = [P(shR[0] + torsoTilt * 0.5, shR[1]), P(elR[0], elR[1]), P(haR[0], haR[1])];

    let propSvg = "";
    if (heldProp) {
      const hp = heldProp.hand === "L" ? pArmL[2] : pArmR[2];
      const ang = mirror === -1 ? (180 - heldProp.angle) : heldProp.angle;
      propSvg = drawHeldProp(heldProp.type, hp[0], hp[1], ang, u, col);
    }

    const handOverHead = pose === "hat_tip" || pose === "chin_rest" || pose === "v_sign" || pose === "guard" || pose === "touch_hair" || pose === "touch_curtain";
    const legsSvg = drawLimb(pLegL[0], pLegL[1], pLegL[2], wUpperLeg, wLowerLeg, light, dark, "footL")
      + drawLimb(pLegR[0], pLegR[1], pLegR[2], wUpperLeg, wLowerLeg, light, dark, "footR");
    const armLSvg = drawLimb(pArmL[0], pArmL[1], pArmL[2], wUpperArm, wLowerArm, "#ffe6cb", dark, handEndL);
    const armRSvg = drawLimb(pArmR[0], pArmR[1], pArmR[2], wUpperArm, wLowerArm, "#ffe6cb", dark, handEndR);

    return `${groundShadow}
      <g transform="translate(0 ${dy.toFixed(1)})">
        ${extraFx}
        ${backHairGroup}
        ${legsSvg}
        ${neckSvg}
        ${torsoSvg}
        ${handOverHead ? headGroup + armLSvg + armRSvg : armLSvg + headGroup + armRSvg}
        ${propSvg}
      </g>`;
  }

  function figureSVG(cx, base, h, hair, pose, color, showHalo) {
    const idx = Math.max(0, CHAR_COLORS.indexOf(color));
    return drawMannequin(cx, base, h, {
      color, colorIdx: idx, hair,
      spec: { pose: pose === "stand" ? "stand_natural" : pose, mood: "gentle", headTilt: 0, lookSide: "cam" },
      showHalo,
    });
  }

  function drawFoldingChair(cx, baseY, h) {
    const u = h / 100;
    const ox = cx + 4 * u;
    const seatY = baseY - 29 * u;
    const backTopY = baseY - 60 * u;
    const xL = ox - 22 * u, xR = ox + 22 * u;
    return `<g opacity="0.94">
      <line x1="${(xR - 2 * u).toFixed(1)}" y1="${backTopY.toFixed(1)}" x2="${(xL + 2 * u).toFixed(1)}" y2="${baseY.toFixed(1)}" stroke="#4e6278" stroke-width="2.6" stroke-linecap="round"/>
      <line x1="${(xL + 4 * u).toFixed(1)}" y1="${seatY.toFixed(1)}" x2="${(xR - 1 * u).toFixed(1)}" y2="${baseY.toFixed(1)}" stroke="#4e6278" stroke-width="2.6" stroke-linecap="round"/>
      <rect x="${(xR - 4 * u).toFixed(1)}" y="${(backTopY + 2 * u).toFixed(1)}" width="${(7.5 * u).toFixed(1)}" height="${(26 * u).toFixed(1)}" rx="3" fill="#e6eef7" stroke="#3c556e" stroke-width="1.5"/>
      <rect x="${(xL - 1 * u).toFixed(1)}" y="${(seatY - 2 * u).toFixed(1)}" width="${(44 * u).toFixed(1)}" height="${(6.5 * u).toFixed(1)}" rx="3" fill="#dce7f4" stroke="#3c556e" stroke-width="1.5"/>
    </g>`;
  }

  function drawBeachBall(x, y, r) {
    return `<g>
      <ellipse cx="${x}" cy="${y + r * 0.92}" rx="${r * 0.85}" ry="${r * 0.25}" fill="rgba(22,40,63,0.16)"/>
      <circle cx="${x}" cy="${y}" r="${r}" fill="#ffffff" stroke="#2c4460" stroke-width="1.4"/>
      <path d="M${x} ${y - r} A${r} ${r} 0 0 1 ${x + r * 0.86} ${y + r * 0.5} L${x} ${y} Z" fill="#ff7675" opacity="0.9"/>
      <path d="M${x} ${y - r} A${r} ${r} 0 0 0 ${x - r * 0.86} ${y + r * 0.5} L${x} ${y} Z" fill="#54a0ff" opacity="0.88"/>
      <path d="M${x - r * 0.55} ${y + r * 0.82} A${r} ${r} 0 0 0 ${x + r * 0.55} ${y + r * 0.82} L${x} ${y} Z" fill="#ffd166" opacity="0.92"/>
      <circle cx="${x}" cy="${y}" r="${(r * 0.16).toFixed(1)}" fill="#ffffff" stroke="#2c4460" stroke-width="1"/>
    </g>`;
  }

  function storyboardSVG(shot, plan) {
    const W = 400, H = 250;
    const rawPose = shot.pose_type || "duo";
    const chars = (plan && Array.isArray(plan.characters) && plan.characters.length)
      ? plan.characters : [];
    const showHalo = shouldShowHalo(plan);
    const spec = resolvePoseSpec(shot, plan);
    const aspect = shot.aspect || "3:4";
    const night = ["signal", "run", "sleep", "backtoback"].includes(rawPose)
      || /夜景|暗调|赛博|夜班|霓虹|半明半暗/.test(`${shot.title || ""} ${shot.composition || ""} ${shot.lighting || ""}`);
    const bgTop = night ? "#14243a" : "#edf5fc";
    const bgBot = night ? "#1f3554" : "#f7fafd";
    const ground = night ? "#223755" : "#dce9dc";
    const labelColor = night ? "#e4f0ff" : "#1f3448";
    const gradId = "sb_bg_" + Math.random().toString(36).slice(2, 7);

    const size = shot.shot_size || "";
    const isPortraitClose = size === "特写" || size === "近景";
    const isOverheadBed = spec.pose === "lie_bed";
    let hgt = 160, baseY = 218, floorY = 214;
    if (isOverheadBed) { hgt = 150; baseY = 218; floorY = 999; }
    else if (size === "特写") { hgt = 310; baseY = 385; floorY = 999; }
    else if (size === "近景") { hgt = 250; baseY = 320; floorY = 999; }
    else if (size === "半身") { hgt = 205; baseY = 282; floorY = 218; }
    else if (size === "中景") {
      if (spec.pose === "sit_chair" || spec.pose === "sit_bed" || spec.pose === "sit_sofa") { hgt = 172; baseY = 218; floorY = 214; }
      else { hgt = 182; baseY = 248; floorY = 216; }
    }
    else if (size === "全景") { hgt = 136; baseY = 214; floorY = 210; }
    else if (size === "全身") { hgt = spec.pose === "jump" ? 148 : 160; baseY = 218; floorY = 214; }
    else if (spec.pose === "jump") { hgt = 148; baseY = 218; floorY = 214; }
    if (spec.lowAngle && !isPortraitClose && !isOverheadBed) { floorY += 6; baseY += 2; }
    if (spec.pose === "fist_closeup") { baseY = 350; hgt = 278; } // 为前景拳头留出下三分之一空间

    const sceneItems = resolveSceneProps(shot, plan, isPortraitClose, spec);

    // 柔焦虚化光斑
    let bgDeco = "";
    if (spec.hasBokeh) {
      const bc = night ? "#5ea8ff" : "#9dc7e8";
      bgDeco += `
        <circle cx="72" cy="64" r="28" fill="${bc}" opacity="0.16"/>
        <circle cx="328" cy="78" r="34" fill="#9fd8a8" opacity="0.18"/>
        <circle cx="310" cy="182" r="22" fill="${bc}" opacity="0.14"/>
        <circle cx="88" cy="186" r="18" fill="#ffd97d" opacity="0.16"/>`;
    }

    const hasFgFrame = sceneItems.some(it => it.kind === "doorframe" && (it.pos.startsWith("fg_") || it.blur));
    const ahX = hasFgFrame ? 58 : 22;
    let angleHint = "";
    if (spec.lowAngle) {
      angleHint = `<g opacity="0.76"><path d="M${ahX} 204 L${ahX} 184 M${ahX - 5} 190 L${ahX} 184 L${ahX + 5} 190" fill="none" stroke="${night ? "#9fd8a8" : "#2f7d57"}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><text x="${ahX + 10}" y="198" font-size="9.5" fill="${night ? "#b9d7f5" : "#4a6278"}">仰拍</text></g>`;
    } else if (spec.highAngle) {
      angleHint = `<g opacity="0.76"><path d="M${ahX} 184 L${ahX} 204 M${ahX - 5} 198 L${ahX} 204 L${ahX + 5} 198" fill="none" stroke="${night ? "#9fd8a8" : "#2f7d57"}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><text x="${ahX + 10}" y="198" font-size="9.5" fill="${night ? "#b9d7f5" : "#4a6278"}">俯拍</text></g>`;
    }

    const isSingle = rawPose === "single" || chars.length <= 1
      || (!["backtoback", "duo", "stretch"].includes(rawPose) && !/双人|两人|并肩|对视|背靠背/.test(`${shot.title || ""} ${shot.pose || ""}`));

    let propsBack = "";
    let propsMid = "";
    let propsFront = "";
    let figs = "";
    let bottomLabel = "";

    const minX = aspect === "16:9" ? 96 : 136;
    const maxX = aspect === "16:9" ? 304 : 264;
    let centerX = Math.max(minX, Math.min(maxX, 200 + spec.xOffset));
    if (spec.pose === "lean_bike" && spec.xOffset === 0) centerX = aspect === "16:9" ? 156 : 162;

    // 渲染所有自动识别 / AI 生成 / 开源矢量库 / 方案道具关联的场景图例
    const propCtx = { floorY: Math.min(218, floorY), aspect, night, spec, centerX, hgt, isPortraitClose, customSlot: { L: 0, R: 0 } };
    sceneItems.forEach(item => {
      if (isOverheadBed && ["rug", "bed", "desk_table", "chair", "neon", "window", "doorframe", "bookshelf", "clock"].includes(item.kind)) return;
      const rendered = renderScenePropItem(item, propCtx);
      if (rendered.layer === "front") propsFront += rendered.svg;
      else if (rendered.layer === "mid") propsMid += rendered.svg;
      else propsBack += rendered.svg;
    });

    if (isOverheadBed) {
      propsBack = drawOverheadBed(night) + propsBack;
    }
    if (spec.pose === "vault") {
      propsBack += `<rect x="132" y="166" width="136" height="48" rx="5" fill="#c96f4a" stroke="#7d3e24" stroke-width="1.4"/><rect x="132" y="166" width="136" height="11" rx="3" fill="#e5956a"/>`;
    }
    if (spec.hasDesk && !isPortraitClose && !isOverheadBed) {
      propsFront += `<rect x="92" y="176" width="216" height="11" rx="3" fill="#9a744e" stroke="#5e4328" stroke-width="1.2"/><rect x="108" y="187" width="9" height="32" fill="#7d5c3b"/><rect x="283" y="187" width="9" height="32" fill="#7d5c3b"/>`;
    }
    if (spec.pose === "signal") {
      propsBack += `<rect x="196" y="58" width="8" height="158" fill="#445"/><rect x="182" y="32" width="36" height="58" rx="8" fill="#1e2a38"/><circle cx="200" cy="48" r="8.5" fill="#e74c3c"/><circle cx="200" cy="72" r="8.5" fill="#2ecc71"/>`;
    }
    if (spec.pose === "walkaway" && !isPortraitClose) {
      const vpX = sceneItems.some(x => x.kind === "motorcycle" && x.pos.includes("right")) ? 275 : 200;
      propsBack += `<path d="M40 246 L${vpX - 18} 154 M360 246 L${vpX + 18} 154" stroke="#9db4c8" stroke-width="2.8" opacity=".62"/>`;
    }
    if (spec.pose === "run") {
      propsBack += `<path d="M18 68 H382 M18 96 H382" stroke="#e8a13a" stroke-width="2" stroke-dasharray="22 14" opacity=".45"/>`;
    }

    if (isSingle) {
      const name = chars[0] || "角色";
      if (isOverheadBed) {
        figs += drawLyingMannequin(200, 126, { colorIdx: 0, spec });
      } else {
        if (spec.pose === "sit_bed" && !isPortraitClose) {
          const bedCx = /左/.test(shot.composition || "") ? Math.max(132, centerX - 24) : centerX;
          propsBack += drawBed(bedCx, baseY, hgt, aspect === "16:9", night, "床");
        } else if (spec.pose === "sit_sofa" && !isPortraitClose) {
          propsBack += drawSofa(centerX, baseY, hgt, night);
        } else if (spec.pose === "sit_chair" && !isPortraitClose) {
          propsBack += drawFoldingChair(centerX, baseY, hgt);
        }
        figs += drawMannequin(centerX, baseY, hgt, {
          colorIdx: 0, hair: "long", spec, showHalo, hideShadow: isPortraitClose || spec.pose === "sit_bed",
        });
        if (spec.pose === "fist_closeup") {
          const fx = /右下/.test(shot.composition || "") ? 248 : 158;
          propsFront += drawForegroundFist(fx, 188, 1.05, CHAR_DARK[0]);
        }
      }
      bottomLabel = compactName(name, 22);
    } else if (chars.length >= 3 && spec.pose !== "backtoback") {
      const xs = [126, 200, 274];
      const hairs = ["long", "short", "twin"];
      xs.forEach((x, i) => {
        if (spec.pose === "sit_chair" && !isPortraitClose) propsBack += drawFoldingChair(x, baseY, hgt * 0.88);
        figs += drawMannequin(x, baseY, hgt * 0.88, {
          colorIdx: i, hair: hairs[i % 3], spec, showHalo, hideShadow: isPortraitClose,
        });
      });
      bottomLabel = chars.slice(0, 3).map(c => compactName(c, 8)).join(" · ");
    } else {
      const x1 = spec.pose === "backtoback" ? 170 : 150;
      const x2 = spec.pose === "backtoback" ? 230 : 250;
      const n1 = compactName(chars[0] || "角色 A", 10);
      const n2 = compactName(chars[1] || "角色 B", 10);
      if (spec.pose === "sit_chair" && !isPortraitClose) {
        propsBack += drawFoldingChair(x1, baseY, hgt * 0.94);
        propsBack += drawFoldingChair(x2, baseY, hgt * 0.94);
      }
      figs += drawMannequin(x1, baseY, hgt * 0.96, {
        colorIdx: 0, hair: "long", spec, showHalo, hideShadow: isPortraitClose,
      });
      figs += drawMannequin(x2, baseY, hgt * 0.96, {
        colorIdx: 1, hair: "twin", spec, showHalo, mirror: true, hideShadow: isPortraitClose,
      });
      bottomLabel = `${n1}（左） · ${n2}（右）`;
    }

    let cropRect = "";
    const cropCol = night ? "#9fd8a8" : "#1f3b5c";
    if (aspect === "3:4") cropRect = `<rect x="106" y="8" width="188" height="234" fill="none" stroke="${cropCol}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".62"/>`;
    else if (aspect === "9:16") cropRect = `<rect x="130" y="6" width="140" height="238" fill="none" stroke="${cropCol}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".68"/>`;
    else if (aspect === "1:1") cropRect = `<rect x="82" y="8" width="236" height="234" fill="none" stroke="${cropCol}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".62"/>`;
    else if (aspect === "16:9") cropRect = `<rect x="10" y="16" width="380" height="214" fill="none" stroke="${cropCol}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".62"/>`;

    const hudLeft = [size, shot.focal].filter(Boolean).join(" · ") || "构图示意";
    const hudLeftW = Math.min(185, Math.max(72, textCols(hudLeft) * 6.5 + 20));
    const tagW = Math.max(54, textCols(spec.tag) * 6 + 16);
    const lblW = Math.min(210, Math.max(66, textCols(bottomLabel) * 6 + 18));

    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="构图脚本图">
      <defs>
        <linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stop-color="${bgTop}"/>
          <stop offset="100%" stop-color="${bgBot}"/>
        </linearGradient>
      </defs>
      <rect width="${W}" height="${H}" fill="url(#${gradId})"/>
      ${bgDeco}
      ${floorY < H ? `<rect y="${floorY}" width="${W}" height="${H - floorY}" fill="${ground}"/>
        <line x1="0" y1="${floorY}" x2="${W}" y2="${floorY}" stroke="${night ? "#36557d" : "#b8ccb8"}" stroke-width="1.2"/>` : ""}
      ${[1, 2].map(i => `
        <line x1="${(W * i / 3).toFixed(1)}" y1="0" x2="${(W * i / 3).toFixed(1)}" y2="${H}" stroke="#ffffff" stroke-width="1" opacity="${night ? ".22" : ".62"}" stroke-dasharray="5 5"/>
        <line x1="0" y1="${(H * i / 3).toFixed(1)}" x2="${W}" y2="${(H * i / 3).toFixed(1)}" stroke="#ffffff" stroke-width="1" opacity="${night ? ".22" : ".62"}" stroke-dasharray="5 5"/>`).join("")}
      ${angleHint}
      ${propsBack}
      ${propsMid}
      ${figs}
      ${propsFront}
      ${cropRect}
      <rect x="8" y="8" width="${hudLeftW.toFixed(0)}" height="22" rx="6" fill="rgba(16,28,46,0.74)"/>
      <text x="16" y="23" font-size="11" fill="#e6f2ff" font-weight="600">${esc(hudLeft)}</text>
      <rect x="${W - 56}" y="8" width="48" height="22" rx="6" fill="rgba(16,28,46,0.74)"/>
      <text x="${W - 32}" y="23" text-anchor="middle" font-size="11" fill="#9fd8a8" font-weight="700">${esc(aspect)}</text>
      <rect x="8" y="${H - 26}" width="${lblW.toFixed(0)}" height="19" rx="5" fill="${night ? "rgba(16,28,46,0.76)" : "rgba(255,255,255,0.86)"}"/>
      <text x="${(8 + lblW / 2).toFixed(1)}" y="${H - 13}" text-anchor="middle" font-size="10.5" font-weight="600" fill="${labelColor}">${esc(bottomLabel)}<title>${esc((chars || []).join(" / "))}</title></text>
      <rect x="${(W - tagW - 8).toFixed(0)}" y="${H - 26}" width="${tagW.toFixed(0)}" height="19" rx="5" fill="rgba(47,125,87,0.88)"/>
      <text x="${(W - tagW / 2 - 8).toFixed(1)}" y="${H - 13}" text-anchor="middle" font-size="10.5" font-weight="600" fill="#ffffff">${esc(spec.tag)}</text>
      <rect x="2" y="2" width="${W - 4}" height="${H - 4}" fill="none" stroke="${night ? "#36557d" : "#1f3b5c"}" stroke-width="2.5" rx="6"/>
    </svg>`;
  }

  /* ---------- 2D 交互式布景图 & 打光灯位图引擎 ---------- */
  const ELEMENT_CATALOG = {
    softbox: { name: "柔光箱", color: "#f5c542", defaultAngle: 45 },
    flash: { name: "闪光灯", color: "#ffd970", defaultAngle: 135 },
    rgb: { name: "RGB 管灯", color: "#39c2d7", defaultAngle: 180 },
    reflector: { name: "反光板", color: "#e8eef5", defaultAngle: 0 },
    subject: { name: "人物/Coser", color: "#2f7d57", defaultAngle: 0 },
    camera: { name: "相机机位", color: "#16283f", defaultAngle: 270 },
    prop: { name: "道具/家具", color: "#9c7248", defaultAngle: 0 },
    backdrop: { name: "背景墙", color: "#2a4a6e", defaultAngle: 0 },
  };

  function makeSubjects(chars, cy = 148) {
    const list = (chars && chars.length) ? chars.slice(0, 4) : ["模特"];
    if (list.length === 1) {
      return [{ id: "sub1", kind: "subject", label: list[0], x: 280, y: cy, angle: 0, color: CHAR_COLORS[0] }];
    }
    const span = Math.min(200, (list.length - 1) * 90);
    const startX = 280 - span / 2;
    return list.map((name, i) => ({
      id: "sub" + (i + 1),
      kind: "subject",
      label: name,
      x: Math.round(startX + (list.length > 1 ? (span * i) / (list.length - 1) : 0)),
      y: cy,
      angle: 0,
      color: CHAR_COLORS[i % CHAR_COLORS.length],
    }));
  }

  function defaultSetDiagram(plan) {
    const chars = (plan && plan.characters) || [];
    if (chars.includes("橘光") && chars.includes("橘望")) {
      return {
        dark: false,
        note: "铁道双子一景两用 · 可点右上角「编辑布景图」自由拖拽调整",
        items: [
          { id: "bg1", kind: "backdrop", label: "时刻表 / 站牌墙", x: 130, y: 38, angle: 0, color: "#1e3a5c", w: 180 },
          { id: "bg2", kind: "backdrop", label: "白墙（甜妹套）", x: 425, y: 38, angle: 0, color: "#cbd8cf", w: 170 },
          { id: "p1", kind: "prop", label: "长椅（中后）", x: 280, y: 112, angle: 0, color: "#a9825c", w: 150 },
          { id: "p2", kind: "prop", label: "调度桌", x: 468, y: 136, angle: 0, color: "#8a6a48", w: 86 },
          { id: "p3", kind: "prop", label: "信号灯·左前景", x: 96, y: 208, angle: 0, color: "#2c3e50", w: 74 },
          { id: "p4", kind: "prop", label: "行李箱·右前景", x: 468, y: 222, angle: 0, color: "#7a4b32", w: 72 },
          { id: "sub1", kind: "subject", label: "橘光", x: 220, y: 168, angle: 0, color: CHAR_COLORS[0] },
          { id: "sub2", kind: "subject", label: "橘望", x: 340, y: 168, angle: 0, color: CHAR_COLORS[1] },
          { id: "cam1", kind: "camera", label: "主机位", x: 280, y: 294, angle: 270, color: "#16283f" },
        ],
      };
    }
    return {
      dark: false,
      note: "通用影棚布景俯视图 · 点击「编辑布景图」可拖拽家具/人物/机位",
      items: [
        { id: "bg1", kind: "backdrop", label: "主背景区", x: 280, y: 36, angle: 0, color: "#2a4a6e", w: 300 },
        { id: "p1", kind: "prop", label: "前景道具区", x: 112, y: 215, angle: 0, color: "#9c7248", w: 86 },
        { id: "p2", kind: "prop", label: "辅助置景/座椅", x: 448, y: 145, angle: 0, color: "#8a6a48", w: 88 },
        ...makeSubjects(chars, 152),
        { id: "cam1", kind: "camera", label: "主机位", x: 280, y: 292, angle: 270, color: "#16283f" },
      ],
    };
  }

  function lightingPreset(type, chars) {
    const subs = makeSubjects(chars, 148);
    const presets = {
      restore: {
        dark: false,
        note: "经典影棚三点柔光 · 色温统一 5200K · 白平衡锁定",
        items: [
          { id: "bg1", kind: "backdrop", label: "背景墙", x: 280, y: 32, angle: 0, color: "#8da7c2", w: 280 },
          ...subs,
          { id: "l1", kind: "softbox", label: "主光·大柔光箱", x: 105, y: 215, angle: 335, color: "#f5c542" },
          { id: "l2", kind: "flash", label: "轮廓光", x: 455, y: 84, angle: 160, color: "#8fd6a0" },
          { id: "l3", kind: "softbox", label: "背景光·压暗一档", x: 280, y: 68, angle: 90, color: "#8ec5fc" },
          { id: "cam1", kind: "camera", label: "相机", x: 280, y: 284, angle: 270, color: "#16283f" },
        ],
      },
      sweet: {
        dark: false,
        note: "日系高调通透 · 双灯打白墙漫反射 + 正面柔光补亮",
        items: [
          { id: "bg1", kind: "backdrop", label: "高调白墙", x: 280, y: 32, angle: 0, color: "#d5e0ea", w: 300 },
          ...subs,
          { id: "l1", kind: "softbox", label: "左白墙反射光", x: 112, y: 74, angle: 40, color: "#f5c542" },
          { id: "l2", kind: "softbox", label: "右白墙反射光", x: 448, y: 74, angle: 140, color: "#f5c542" },
          { id: "l3", kind: "reflector", label: "正面补光/反光板", x: 205, y: 240, angle: 315, color: "#e8eef5" },
          { id: "l4", kind: "flash", label: "眼神光", x: 356, y: 242, angle: 235, color: "#ffe9a8" },
          { id: "cam1", kind: "camera", label: "相机", x: 280, y: 288, angle: 270, color: "#16283f" },
        ],
      },
      night: {
        dark: true,
        note: "暗调彩光/赛博夜班 · 青橙对比色 + 侧后硬轮廓光",
        items: [
          { id: "bg1", kind: "backdrop", label: "暗调背景墙", x: 280, y: 32, angle: 0, color: "#2c4a6e", w: 280 },
          ...subs,
          { id: "l1", kind: "rgb", label: "青蓝背景染色", x: 280, y: 68, angle: 90, color: "#39c2d7" },
          { id: "l2", kind: "rgb", label: "暖橙氛围/实景光", x: 452, y: 158, angle: 180, color: "#f39c38" },
          { id: "l3", kind: "flash", label: "闪光+格栅硬轮廓", x: 96, y: 92, angle: 25, color: "#ffffff" },
          { id: "cam1", kind: "camera", label: "低机位广角", x: 280, y: 284, angle: 270, color: "#ffffff" },
        ],
      },
      rembrandt: {
        dark: true,
        note: "伦勃朗戏剧暗调 · 单主光侧前 45° 高位 + 负反光旗板控暗部",
        items: [
          { id: "bg1", kind: "backdrop", label: "深色背景布", x: 280, y: 32, angle: 0, color: "#26364a", w: 260 },
          ...subs,
          { id: "l1", kind: "softbox", label: "45° 高位主光+格栅", x: 112, y: 196, angle: 342, color: "#f5c542" },
          { id: "l2", kind: "reflector", label: "黑旗板/负反光", x: 425, y: 162, angle: 180, color: "#4d5e72" },
          { id: "l3", kind: "flash", label: "微弱发丝轮廓光", x: 430, y: 78, angle: 155, color: "#a8d8ff" },
          { id: "cam1", kind: "camera", label: "相机", x: 280, y: 284, angle: 270, color: "#ffffff" },
        ],
      },
      butterfly: {
        dark: false,
        note: "蝴蝶光人像美颜 · 相机正上方主光 + 底部反光板消法令纹",
        items: [
          { id: "bg1", kind: "backdrop", label: "纯色背景墙", x: 280, y: 32, angle: 0, color: "#9eb4c9", w: 260 },
          ...subs,
          { id: "l1", kind: "softbox", label: "正上方八角柔光箱", x: 280, y: 224, angle: 270, color: "#f5c542" },
          { id: "l2", kind: "reflector", label: "胸下白色反光板", x: 280, y: 190, angle: 270, color: "#ffffff" },
          { id: "l3", kind: "flash", label: "背景分离灯", x: 280, y: 74, angle: 90, color: "#cde4ff" },
          { id: "cam1", kind: "camera", label: "85mm 人像位", x: 280, y: 288, angle: 270, color: "#16283f" },
        ],
      },
      outdoor: {
        dark: false,
        note: "外景自然光 · 太阳作逆光轮廓 + 前侧反光板/外拍灯补面光",
        items: [
          { id: "l1", kind: "softbox", label: "自然太阳光（逆光）", x: 435, y: 60, angle: 145, color: "#ffb830" },
          ...subs,
          { id: "l2", kind: "reflector", label: "银白反光板补面", x: 138, y: 210, angle: 335, color: "#e8eef5" },
          { id: "l3", kind: "flash", label: "便携外拍灯（可选）", x: 416, y: 228, angle: 215, color: "#ffd970" },
          { id: "cam1", kind: "camera", label: "相机", x: 280, y: 286, angle: 270, color: "#16283f" },
        ],
      },
      generic: {
        dark: false,
        note: "标准三点布光 · 点击「编辑灯位图」按实际影棚微调",
        items: [
          { id: "bg1", kind: "backdrop", label: "背景墙", x: 280, y: 32, angle: 0, color: "#9eb4c9", w: 260 },
          ...subs,
          { id: "l1", kind: "softbox", label: "主光", x: 108, y: 215, angle: 335, color: "#f5c542" },
          { id: "l2", kind: "flash", label: "轮廓光", x: 450, y: 86, angle: 155, color: "#8fd6a0" },
          { id: "l3", kind: "rgb", label: "背景/氛围光", x: 280, y: 72, angle: 90, color: "#8ec5fc" },
          { id: "cam1", kind: "camera", label: "相机", x: 280, y: 284, angle: 270, color: "#16283f" },
        ],
      },
    };
    return JSON.parse(JSON.stringify(presets[type] || presets.generic));
  }

  function parseDiagram(jsonStr, fallbackFn) {
    if (jsonStr) {
      try {
        const obj = typeof jsonStr === "string" ? JSON.parse(jsonStr) : jsonStr;
        if (obj && Array.isArray(obj.items)) return obj;
      } catch (e) { /* fallback */ }
    }
    return fallbackFn();
  }

  function renderDiagramSVG(data, opts = {}) {
    const W = 560, H = 330;
    const dark = !!data.dark;
    const bg = dark ? "#122136" : "#f4f8f5";
    const gridColor = dark ? "rgba(255,255,255,0.06)" : "rgba(22,40,63,0.06)";
    const textCol = dark ? "#e5f0ff" : "#25384b";
    const selectedId = opts.selectedId || null;

    const itemsSvg = (data.items || []).map(it => {
      const sel = it.id === selectedId;
      const x = Number(it.x) || 280;
      const y = Number(it.y) || 160;
      const ang = Number(it.angle) || 0;
      const col = it.color || "#f5c542";
      const w = Number(it.w) || 120;
      const ring = sel ? `<circle cx="${x}" cy="${y}" r="26" fill="none" stroke="#ff6b5e" stroke-width="2.2" stroke-dasharray="4 3"/>` : "";
      const attrs = `data-item-id="${esc(it.id)}" style="cursor:${opts.interactive ? "move" : "default"}"`;

      if (it.kind === "backdrop") {
        return `<g ${attrs}>
          <rect x="${x - w / 2}" y="${y - 14}" width="${w}" height="28" rx="6" fill="${esc(col)}" stroke="${sel ? "#ff6b5e" : "rgba(0,0,0,0.18)"}" stroke-width="${sel ? 2.5 : 1}"/>
          <text x="${x}" y="${y + 4}" text-anchor="middle" font-size="12" font-weight="600" fill="${col === "#cbd8cf" || col === "#d5e0ea" ? "#2c3e50" : "#fff"}">${esc(it.label)}</text>
        </g>`;
      }
      if (it.kind === "prop") {
        const pw = Number(it.w) || 88;
        return `<g ${attrs}>
          <rect x="${x - pw / 2}" y="${y - 18}" width="${pw}" height="36" rx="7" fill="${esc(col)}" stroke="${sel ? "#ff6b5e" : "rgba(0,0,0,0.2)"}" stroke-width="${sel ? 2.5 : 1}"/>
          <text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11.5" font-weight="600" fill="#fff">${esc(it.label)}</text>
        </g>`;
      }
      if (it.kind === "subject") {
        const shortLbl = compactName(it.label || "模特", 14);
        const badge = truncateCols(compactName(it.label || "模", 6), 6);
        return `<g ${attrs}>${ring}
          <ellipse cx="${x}" cy="${y}" rx="20" ry="12" fill="${esc(col)}" opacity="0.25"/>
          <circle cx="${x}" cy="${y}" r="14" fill="${esc(col)}" stroke="#fff" stroke-width="2"/>
          <text x="${x}" y="${y + 4}" text-anchor="middle" font-size="10.5" font-weight="700" fill="#fff">${esc(badge)}</text>
          <text x="${x}" y="${y + 28}" text-anchor="middle" font-size="11.5" font-weight="600" fill="${textCol}">${esc(shortLbl)}<title>${esc(it.label)}</title></text>
        </g>`;
      }
      if (it.kind === "camera") {
        return `<g ${attrs}>${ring}
          <circle cx="${x}" cy="${y}" r="24" fill="transparent"/>
          <g transform="translate(${x} ${y}) rotate(${ang})">
            <path d="M0 0 L86 -36 L86 36 Z" fill="${dark ? "rgba(143,214,160,0.14)" : "rgba(31,59,92,0.10)"}" stroke="${dark ? "#8fd6a0" : "#1f3b5c"}" stroke-width="1" stroke-dasharray="4 3"/>
            <rect x="-14" y="-10" width="24" height="20" rx="4" fill="${dark ? "#e8f2ff" : "#16283f"}"/>
            <polygon points="10,-6 18,-10 18,10 10,6" fill="${dark ? "#8fd6a0" : "#2f7d57"}"/>
          </g>
          <text x="${x}" y="${y + 26}" text-anchor="middle" font-size="12" font-weight="700" fill="${textCol}">📷 ${esc(it.label)}</text>
        </g>`;
      }
      if (it.kind === "reflector") {
        return `<g ${attrs}>${ring}
          <circle cx="${x}" cy="${y}" r="24" fill="transparent"/>
          <g transform="translate(${x} ${y}) rotate(${ang})">
            <rect x="-4" y="-22" width="8" height="44" rx="4" fill="${esc(col)}" stroke="#7a8c9e" stroke-width="1.5"/>
            <line x1="6" y1="0" x2="26" y2="0" stroke="${esc(col)}" stroke-width="2" stroke-dasharray="3 3"/>
          </g>
          <text x="${x}" y="${y + 32}" text-anchor="middle" font-size="11.5" fill="${textCol}">${esc(it.label)}</text>
        </g>`;
      }
      const coneLen = it.kind === "rgb" ? 115 : 105;
      const spread = it.kind === "softbox" ? 42 : it.kind === "rgb" ? 36 : 26;
      const bodyShape = it.kind === "softbox"
        ? `<polygon points="-12,-14 10,-20 10,20 -12,14" fill="${esc(col)}" stroke="#556" stroke-width="1.3"/>`
        : it.kind === "rgb"
        ? `<rect x="-5" y="-20" width="10" height="40" rx="5" fill="${esc(col)}" stroke="#fff" stroke-width="1.3"/>`
        : `<circle cx="0" cy="0" r="12" fill="${esc(col)}" stroke="#556" stroke-width="1.3"/>`;
      return `<g ${attrs}>${ring}
        <circle cx="${x}" cy="${y}" r="24" fill="transparent"/>
        <g transform="translate(${x} ${y}) rotate(${ang})">
          <path d="M6 0 L${coneLen} ${-spread} L${coneLen} ${spread} Z" fill="${esc(col)}" opacity="${dark ? "0.24" : "0.22"}"/>
          <line x1="8" y1="0" x2="${coneLen * 0.85}" y2="0" stroke="${esc(col)}" stroke-width="1.8" stroke-dasharray="5 4" opacity="0.85"/>
          ${bodyShape}
        </g>
        <text x="${x}" y="${y + 32}" text-anchor="middle" font-size="11.5" font-weight="600" fill="${textCol}">${esc(it.label)}</text>
      </g>`;
    }).join("");

    const patId = "g20_" + Math.random().toString(36).slice(2, 8);
    return `<svg viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="影棚2D布局图">
      <defs>
        <pattern id="${patId}" width="28" height="28" patternUnits="userSpaceOnUse">
          <path d="M 28 0 L 0 0 0 28" fill="none" stroke="${gridColor}" stroke-width="1"/>
        </pattern>
      </defs>
      <rect width="${W}" height="${H}" fill="${bg}"/>
      <rect width="${W}" height="${H}" fill="url(#${patId})"/>
      ${itemsSvg}
      ${data.note ? `<rect x="12" y="${H - 28}" width="${W - 24}" height="22" rx="6" fill="${dark ? "rgba(0,0,0,0.42)" : "rgba(255,255,255,0.82)"}"/>
      <text x="${W / 2}" y="${H - 13}" text-anchor="middle" font-size="11.5" fill="${dark ? "#9fd8a8" : "#4b6075"}">${esc(data.note)}</text>` : ""}
    </svg>`;
  }

  function compositeSVG(plan) {
    const chars = (plan && plan.characters) || [];
    const n1Full = chars[0] || "角色 A";
    const n2Full = chars[1] || (chars.length === 1 ? "同角色换装 / 角色 B" : "角色 B");
    const n1Short = compactName(n1Full, 18);
    const n2Short = chars.length === 1 ? "换装补拍 / 造型 B" : compactName(n2Full, 18);
    const halo = shouldShowHalo(plan);
    const frame = (x, line1, line2, fullTip, fig) => `<g>
      <rect x="${x}" y="16" width="172" height="146" rx="9" fill="#eef4fb" stroke="#1f3b5c" stroke-width="2"/>
      <rect x="${x + 2}" y="142" width="168" height="18" rx="4" fill="#dce8de" opacity="0.65"/>
      ${fig}
      <text x="${x + 86}" y="185" text-anchor="middle" font-size="12.5" font-weight="700" fill="#1f3448">${esc(line1)}</text>
      <text x="${x + 86}" y="204" text-anchor="middle" font-size="11" font-weight="500" fill="#52677c">${esc(line2)}<title>${esc(fullTip)}</title></text>
    </g>`;
    const fig1 = drawMannequin(274, 154, 108, {
      colorIdx: 0, hair: "long",
      spec: { pose: "akimbo", mood: "smile", headTilt: -3, lookSide: "cam" },
      showHalo: halo,
    });
    const fig2 = drawMannequin(526, 154, 108, {
      colorIdx: 1, hair: "twin",
      spec: { pose: "stand_natural", mood: "gentle", headTilt: 3, lookSide: "cam" },
      showHalo: halo, mirror: true,
    });
    return `<svg viewBox="0 0 600 218" role="img" aria-label="单人分饰合成示意图">
      ${frame(14, "① 三脚架锁死空景", "固定机位与曝光参数", "三脚架锁死空景", "")}
      <text x="200" y="96" text-anchor="middle" font-size="22" font-weight="600" fill="#5d7083">+</text>
      ${frame(214, "② 左站位", n1Short, n1Full, fig1)}
      <text x="400" y="96" text-anchor="middle" font-size="22" font-weight="600" fill="#5d7083">+</text>
      ${frame(414, "③ 右站位", n2Short, n2Full, fig2)}
    </svg>`;
  }

  function downloadSVG(svgStr, filename) {
    const blob = new Blob([svgStr], { type: "image/svg+xml;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  global.Diagrams = {
    ELEMENT_CATALOG,
    storyboardSVG,
    defaultSetDiagram,
    lightingPreset,
    parseDiagram,
    renderDiagramSVG,
    compositeSVG,
    downloadSVG,
  };
})(window);

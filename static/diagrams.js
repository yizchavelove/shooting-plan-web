"use strict";
/* 动态角色分镜脚本图（关节人体姿态 + 语义道具） + 可交互拖拽 2D 布景俯视图 & 打光灯位图引擎 */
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

  /* ---------- 语义识别：从分镜文案提取姿态、道具、帽子、构图偏移与机位 ---------- */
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
    if (/闭眼|沉睡|打盹|睡/.test(text)) return "closed";
    if (/坚定|锐利|冷酷|酷|别笑太甜|严肃|张力|战斗|战损|瞄准|不松懈/.test(text)) return "determined";
    if (/爽朗|大笑|开心|甜|笑|活泼|欢呼|比耶|俏皮/.test(text)) return "smile";
    return "gentle";
  }

  function resolvePoseSpec(shot, plan) {
    const title = shot.title || "";
    const poseTxt = shot.pose || "";
    const compTxt = shot.composition || "";
    const angleTxt = shot.camera_angle || "";
    const cueTxt = shot.cue || "";
    const size = shot.shot_size || "";
    const text = `${title} ${poseTxt} ${compTxt} ${cueTxt}`;
    const planText = plan ? `${plan.title || ""} ${plan.overview || ""} ${plan.notes || ""}` : "";
    const rawPose = shot.pose_type || "";

    const prop = detectProp(text);
    const hat = detectHat(text, planText);
    const mood = detectMood(text);
    const hasChair = /折叠椅|椅子|座椅|长椅|凳|沙发|坐/.test(text);
    const hasBeachBall = /沙滩球|排球/.test(text);
    const hasDesk = rawPose === "desk" || rawPose === "sleep" || /趴桌|桌前|书桌|调度桌/.test(text);
    const hasBokeh = size === "特写" || size === "近景" || /虚化|85mm|大光圈|f\/1\.|f\/2\./i.test(`${compTxt} ${shot.focal || ""} ${shot.exposure || ""}`);
    const lowAngle = /低角度|仰拍|低机位/.test(`${angleTxt} ${compTxt}`);
    const highAngle = /俯拍|高机位|高角度/.test(`${angleTxt} ${compTxt}`);

    // 构图水平偏移（匹配三分法文案）
    let xOffset = 0;
    if (/略偏左|稍偏左/.test(compTxt)) xOffset = -14;
    else if (/偏左|左三分|左侧/.test(compTxt)) xOffset = -28;
    else if (/略偏右|稍偏右/.test(compTxt)) xOffset = 14;
    else if (/偏右|右三分|右侧/.test(compTxt)) xOffset = 28;

    let pose = "stand_natural";
    let tag = "自然站姿";

    if (/跳|跃|腾空|离地|浮空/.test(text) || rawPose === "jump") {
      pose = "jump"; tag = "动态跳跃";
    } else if (/举枪|瞄准|端枪|射击|举水枪|双手举/.test(text)) {
      pose = "aim"; tag = "举枪瞄准";
    } else if (/坐|折叠椅|椅背|长椅|沙发/.test(text) || rawPose === "sit") {
      pose = "sit_chair"; tag = hasChair ? "坐姿·座椅" : "坐姿";
    } else if (/趴桌|打盹|睡/.test(text) || rawPose === "sleep") {
      pose = "sleep"; tag = "伏案小憩";
    } else if (/桌/.test(text) || rawPose === "desk") {
      pose = "desk"; tag = "桌前互动";
    } else if (/扶帽|压帽|碰帽|帽檐/.test(text)) {
      pose = "hat_tip"; tag = "手扶帽檐";
    } else if (/托腮|捧脸|捂嘴|摸脸/.test(text)) {
      pose = "chin_rest"; tag = "托腮特写";
    } else if (/比耶|剪刀手|比心|敬礼/.test(text)) {
      pose = "v_sign"; tag = /敬礼/.test(text) ? "敬礼" : "手势互动";
    } else if (/蹲|半蹲|单膝|跪/.test(text)) {
      pose = "crouch"; tag = "低姿蹲跪";
    } else if (/奔跑|冲刺|疾走|跑/.test(text) || rawPose === "run") {
      pose = "run"; tag = "奔跑动态";
    } else if (/背靠背/.test(text) || rawPose === "backtoback") {
      pose = "backtoback"; tag = "背靠背";
    } else if (/背影|走远|离开|远去/.test(text) || rawPose === "walkaway") {
      pose = "walkaway"; tag = "背影前行";
    } else if (/回眸|回头|侧背/.test(text)) {
      pose = "glance_back"; tag = "回眸侧身";
    } else if (/抱胸|交叉|双臂抱/.test(text)) {
      pose = "arms_crossed"; tag = "抱胸气场";
    } else if (/靠墙|倚靠|斜靠/.test(text)) {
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

    return {
      pose, tag, prop, hat, mood,
      hasChair: hasChair || pose === "sit_chair",
      hasBeachBall,
      hasDesk,
      hasBokeh,
      lowAngle,
      highAngle,
      xOffset,
      hairFlow: pose === "jump" || pose === "run" || /动感|飘/.test(text),
      weaponRaised: pose === "jump" && /举武器|举起|向上/.test(text),
      weaponShoulder: pose === "sit_chair" && /靠肩|扛/.test(text),
      armChairBack: pose === "sit_chair" && /搭椅背|扶椅/.test(text),
      akimboLeft: /左手叉腰/.test(text),
      akimboRight: /右手叉腰/.test(text),
      lookSide: /看向画外|看侧方|望向远处/.test(text) ? "right" : "cam",
      headTilt: /头微侧|歪头/.test(text) ? -7 : (pose === "glance_back" ? 6 : (pose === "aim" ? -4 : 0)),
    };
  }

  /* ---------- 道具矢量绘制（绑定手部坐标与朝向） ---------- */
  function drawHeldProp(type, hx, hy, angleDeg, u, accent) {
    if (!type) return "";
    const sc = u * 0.95;
    let body = "";
    if (type === "watergun" || type === "weapon") {
      // 精致水枪/便携武器剪影（握把 + 储水仓 + 枪身 + 枪口高光）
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

  /* ---------- 关节人体姿态绘制（可清晰分辨弯肘/曲膝/坐姿/跳姿/手势/表情） ---------- */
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

    // 默认身体关键点（以 baseY=0 为地面，向上为负）
    let dy = 0;
    let bodyShiftX = 0;
    let torsoTilt = 0; // 上半身微倾（+向右）
    let shoulderW = 11.2;
    let hipW = 9.0;
    let headY = -88;
    let neckY = -77;
    let shY = -72;
    let waistY = -54;
    let hipY = -45;
    let backView = false;

    // 关节默认值（自然微曲站姿 contrapposto）
    let shL = [-11.2, -72], elL = [-16.5, -55], haL = [-14.0, -39];
    let shR = [11.2, -72], elR = [16.0, -56], haR = [14.5, -40];
    let hpL = [-5.8, -45], knL = [-8.2, -23], ftL = [-9.5, -2];
    let hpR = [5.8, -45], knR = [7.6, -23], ftR = [10.5, -2];

    let heldProp = null; // { type, hand: 'L'|'R', angle }
    let shadowScale = 1.0;
    let extraFx = "";

    switch (pose) {
      case "jump":
        dy = -16 * u;
        shadowScale = 0.62;
        torsoTilt = 3;
        shL = [-11, -72]; elL = [-22, -62]; haL = [-31, -50]; // 左手向后摆
        shR = [11, -72]; elR = [20, -86]; haR = [24, -101];   // 右手举起向上
        hpL = [-6, -45]; knL = [-16, -28]; ftL = [-8, -11];   // 左膝屈
        hpR = [6, -45]; knR = [18, -32]; ftR = [25, -15];     // 右膝前屈离地
        if (spec.prop) heldProp = { type: spec.prop, hand: "R", angle: -42 };
        extraFx = `
          <path d="M${(cx - 28 * u).toFixed(1)} ${(baseY - 10 * u).toFixed(1)} Q${cx.toFixed(1)} ${(baseY + 2 * u).toFixed(1)} ${(cx + 28 * u).toFixed(1)} ${(baseY - 10 * u).toFixed(1)}" fill="none" stroke="${col}" stroke-width="1.8" stroke-dasharray="4 4" opacity="0.55"/>
          <path d="M${(cx - 34 * u).toFixed(1)} ${(baseY - 66 * u).toFixed(1)} q-6 10 -2 20 M${(cx + 34 * u).toFixed(1)} ${(baseY - 76 * u).toFixed(1)} q6 10 2 20" fill="none" stroke="${col}" stroke-width="1.6" stroke-linecap="round" opacity="0.5"/>
        `;
        break;

      case "aim":
        // 3/4 侧身双手举枪/武器瞄准右上方，头转向镜头
        torsoTilt = -3;
        shoulderW = 9.5;
        shL = [-9, -72]; elL = [3, -64]; haL = [19, -71];
        shR = [9, -72]; elR = [17, -60]; haR = [26, -73];
        hpL = [-6, -45]; knL = [-10, -23]; ftL = [-13, -2];
        hpR = [6, -45]; knR = [9, -23]; ftR = [12, -2];
        heldProp = { type: spec.prop || "watergun", hand: "R", angle: -18 };
        extraFx = `<line x1="${(cx + 34 * u * mirror).toFixed(1)}" y1="${(baseY - 78 * u).toFixed(1)}" x2="${(cx + 60 * u * mirror).toFixed(1)}" y2="${(baseY - 87 * u).toFixed(1)}" stroke="${col}" stroke-width="1.4" stroke-dasharray="4 4" opacity="0.55"/>`;
        break;

      case "hold_hip":
        // 自信站姿：左手叉腰，右手持武器自然下垂
        torsoTilt = -2;
        shL = [-11.2, -72]; elL = [-21.5, -59]; haL = [-10.5, -50]; // 明显叉腰三角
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
        // 手轻扶帽檐（特写/半身极清晰！）
        shL = [-11.5, -72]; elL = [-21, -66]; haL = [-13, -92]; // 左手抬起轻扶帽檐
        shR = [11.5, -72]; elR = [16, -56]; haR = [14, -40];
        break;

      case "chin_rest":
        shL = [-11.5, -72]; elL = [-19, -62]; haL = [-7, -81]; // 托腮
        shR = [11.5, -72]; elR = [16, -56]; haR = [13, -40];
        break;

      case "v_sign":
        shL = [-11.5, -72]; elL = [-20, -61]; haL = [-14, -82]; // 脸旁比耶/敬礼
        shR = [11.5, -72]; elR = [19, -58]; haR = [10, -49];
        break;

      case "sit_chair":
      case "vault":
        // 真实坐姿：重心下沉到椅面 (-32u)，双腿并拢斜放，一手搭椅背，一手持道具靠肩或轻放膝上
        headY = -78; neckY = -67; shY = -62; waistY = -44; hipY = -34;
        torsoTilt = -2;
        shL = [-10.5, -62];
        if (spec.weaponShoulder || spec.prop) {
          elL = [-18, -50]; haL = [-12, -62]; // 持道具靠肩
          if (spec.prop) heldProp = { type: spec.prop, hand: "L", angle: -125 };
        } else {
          elL = [-16, -46]; haL = [-6, -34];
        }
        shR = [10.5, -62];
        if (spec.armChairBack) {
          elR = [20, -56]; haR = [23, -47]; // 右手搭在椅背
        } else {
          elR = [16, -46]; haR = [8, -34];
        }
        // 双腿并拢斜放（大腿前伸 + 膝盖明显弯折 + 小腿斜下）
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
        shL = [-11, -72]; elL = [-15, -56]; haL = [-12, -41];
        shR = [11, -72]; elR = [17, -58]; haR = [22, -70]; // 背影轻轻挥手
        hpL = [-5, -45]; knL = [-7, -23]; ftL = [-8, -2];
        hpR = [5, -45]; knR = [9, -24]; ftR = [13, -7];
        break;

      case "glance_back":
        torsoTilt = 4;
        shoulderW = 9.8;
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
        hpR = [5, -45]; knR = [3, -22]; ftR = [-4, -3]; // 轻交叉脚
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
        shoulderW = 9.0;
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
        // 自然 S 形微微重心偏移站姿（绝非僵硬火柴人）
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

    // 地面投影阴影（跳跃时缩小变淡，特写不画地面影）
    const groundShadow = opts.hideShadow ? "" :
      `<ellipse cx="${cx.toFixed(1)}" cy="${(baseY + 1).toFixed(1)}" rx="${(17 * u * shadowScale).toFixed(1)}" ry="${(3.8 * u * shadowScale).toFixed(1)}" fill="rgba(20,38,58,${(0.16 * shadowScale).toFixed(2)})"/>`;

    // 头发后层（随跳跃/奔跑飘动）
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
      // 自然长发 / 束发（柔和层次，不再是实心绿色柱子）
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

    // 躯干与服装轮廓（肩→收腰→下摆，含身体朝向中轴虚线）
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

    // 头部、表情、刘海与帽子
    const tiltDeg = (spec.headTilt || 0) * mirror;
    const lookDx = spec.lookSide === "right" ? headRx * 0.16 * mirror : 0;
    let faceSvg = "";
    if (!backView) {
      const eyeY = hy + headRy * 0.08;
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
        const browAng = mood === "determined" ? 1.4 : (mood === "smile" ? -0.9 : 0);
        eyes = `
          <line x1="${(hx - eyeGap - eyeR * 1.1).toFixed(1)}" y1="${(browY - browAng).toFixed(1)}" x2="${(hx - eyeGap + eyeR * 1.1).toFixed(1)}" y2="${(browY + browAng).toFixed(1)}" stroke="${dark}" stroke-width="1.3" stroke-linecap="round"/>
          <line x1="${(hx + eyeGap - eyeR * 1.1).toFixed(1)}" y1="${(browY + browAng).toFixed(1)}" x2="${(hx + eyeGap + eyeR * 1.1).toFixed(1)}" y2="${(browY - browAng).toFixed(1)}" stroke="${dark}" stroke-width="1.3" stroke-linecap="round"/>
          <ellipse cx="${(hx - eyeGap + lookDx).toFixed(1)}" cy="${eyeY.toFixed(1)}" rx="${(eyeR * 0.95).toFixed(1)}" ry="${(eyeR * 1.15).toFixed(1)}" fill="#1f2d3d"/>
          <ellipse cx="${(hx + eyeGap + lookDx).toFixed(1)}" cy="${eyeY.toFixed(1)}" rx="${(eyeR * 0.95).toFixed(1)}" ry="${(eyeR * 1.15).toFixed(1)}" fill="#1f2d3d"/>
          <circle cx="${(hx - eyeGap + lookDx - eyeR * 0.25).toFixed(1)}" cy="${(eyeY - eyeR * 0.35).toFixed(1)}" r="${Math.max(0.7, eyeR * 0.36).toFixed(1)}" fill="#ffffff"/>
          <circle cx="${(hx + eyeGap + lookDx - eyeR * 0.25).toFixed(1)}" cy="${(eyeY - eyeR * 0.35).toFixed(1)}" r="${Math.max(0.7, eyeR * 0.36).toFixed(1)}" fill="#ffffff"/>`;
      }
      const mouth = mood === "smile"
        ? `<path d="M${(hx - headRx * 0.24).toFixed(1)} ${mouthY.toFixed(1)} q${(headRx * 0.24).toFixed(1)} ${(headRy * 0.22).toFixed(1)} ${(headRx * 0.48).toFixed(1)} 0" fill="none" stroke="#c86b6b" stroke-width="1.4" stroke-linecap="round"/>`
        : mood === "determined"
        ? `<line x1="${(hx - headRx * 0.2).toFixed(1)}" y1="${mouthY.toFixed(1)}" x2="${(hx + headRx * 0.22).toFixed(1)}" y2="${(mouthY - 0.5).toFixed(1)}" stroke="#9e5a5a" stroke-width="1.35" stroke-linecap="round"/>`
        : `<path d="M${(hx - headRx * 0.16).toFixed(1)} ${mouthY.toFixed(1)} q${(headRx * 0.16).toFixed(1)} ${(headRy * 0.12).toFixed(1)} ${(headRx * 0.32).toFixed(1)} 0" fill="none" stroke="#b56c6c" stroke-width="1.25" stroke-linecap="round"/>`;
      const blush = mood === "smile"
        ? `<ellipse cx="${(hx - headRx * 0.56).toFixed(1)}" cy="${(eyeY + headRy * 0.22).toFixed(1)}" rx="${(headRx * 0.18).toFixed(1)}" ry="${(headRy * 0.09).toFixed(1)}" fill="#f39c9c" opacity="0.45"/>
           <ellipse cx="${(hx + headRx * 0.56).toFixed(1)}" cy="${(eyeY + headRy * 0.22).toFixed(1)}" rx="${(headRx * 0.18).toFixed(1)}" ry="${(headRy * 0.09).toFixed(1)}" fill="#f39c9c" opacity="0.45"/>`
        : "";
      faceSvg = blush + eyes + mouth;
    }

    // 精致刘海（不再遮半张脸）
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

    // 帽子（遮阳帽 / 贝雷帽等）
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

    // 分层绘制：阴影 → 后发（位于躯干之后！） → 双腿 → 颈/躯干 → 头部与前发/帽子 → 手臂 → 手持道具
    const handOverHead = pose === "hat_tip" || pose === "chin_rest" || pose === "v_sign";
    const legsSvg = drawLimb(pLegL[0], pLegL[1], pLegL[2], wUpperLeg, wLowerLeg, light, dark, "footL")
      + drawLimb(pLegR[0], pLegR[1], pLegR[2], wUpperLeg, wLowerLeg, light, dark, "footR");
    const armLSvg = drawLimb(pArmL[0], pArmL[1], pArmL[2], wUpperArm, wLowerArm, "#ffe6cb", dark, "hand");
    const armRSvg = drawLimb(pArmR[0], pArmR[1], pArmR[2], wUpperArm, wLowerArm, "#ffe6cb", dark, "hand");

    return `${groundShadow}
      <g transform="translate(0 ${dy.toFixed(1)})">
        ${extraFx}
        ${backHairGroup}
        ${legsSvg}
        ${neckSvg}
        ${torsoSvg}
        ${handOverHead ? headGroup + armRSvg + armLSvg : armLSvg + headGroup + armRSvg}
        ${propSvg}
      </g>`;
  }

  /* ---------- 兼容旧接口（复合示意图等直接调用） ---------- */
  function figureSVG(cx, base, h, hair, pose, color, showHalo) {
    const idx = Math.max(0, CHAR_COLORS.indexOf(color));
    return drawMannequin(cx, base, h, {
      color, colorIdx: idx, hair,
      spec: { pose: pose === "stand" ? "stand_natural" : pose, mood: "gentle", headTilt: 0, lookSide: "cam" },
      showHalo,
    });
  }

  /* ---------- 场景道具（折叠椅、沙滩球、书桌、跳箱、信号灯、虚化光斑） ---------- */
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
    const night = ["signal", "run", "sleep", "backtoback"].includes(rawPose)
      || /夜景|暗调|赛博|夜班|霓虹/.test(`${shot.title || ""} ${shot.composition || ""} ${shot.lighting || ""}`);
    const bgTop = night ? "#14243a" : "#edf5fc";
    const bgBot = night ? "#1f3554" : "#f7fafd";
    const ground = night ? "#223755" : "#dce9dc";
    const labelColor = night ? "#e4f0ff" : "#1f3448";
    const gradId = "sb_bg_" + Math.random().toString(36).slice(2, 7);

    // 根据景别自动调整人物缩放、基线与背景氛围
    const size = shot.shot_size || "";
    const isPortraitClose = size === "特写" || size === "近景";
    let hgt = 160, baseY = 218, floorY = 214;
    if (size === "特写") { hgt = 315; baseY = 390; floorY = 999; }
    else if (size === "近景") { hgt = 250; baseY = 320; floorY = 999; }
    else if (size === "半身") { hgt = 205; baseY = 282; floorY = 218; }
    else if (size === "中景") {
      if (spec.pose === "sit_chair") { hgt = 172; baseY = 218; floorY = 214; }
      else { hgt = 182; baseY = 248; floorY = 216; }
    }
    else if (size === "全景") { hgt = 136; baseY = 214; floorY = 210; }
    else if (size === "全身") { hgt = spec.pose === "jump" ? 148 : 160; baseY = 218; floorY = 214; }
    else if (spec.pose === "jump") { hgt = 148; baseY = 218; floorY = 214; }
    if (spec.lowAngle && !isPortraitClose) { floorY += 8; baseY += 2; }

    // 柔焦虚化光斑（特写/近景/大光圈）
    let bgDeco = "";
    if (spec.hasBokeh) {
      const bc = night ? "#5ea8ff" : "#9dc7e8";
      bgDeco += `
        <circle cx="72" cy="64" r="28" fill="${bc}" opacity="0.16"/>
        <circle cx="328" cy="78" r="34" fill="#9fd8a8" opacity="0.18"/>
        <circle cx="310" cy="182" r="22" fill="${bc}" opacity="0.14"/>
        <circle cx="88" cy="186" r="18" fill="#ffd97d" opacity="0.16"/>`;
    }

    // 仰拍/俯拍机位提示线
    let angleHint = "";
    if (spec.lowAngle) {
      angleHint = `<g opacity="0.65"><path d="M22 204 L22 184 M17 190 L22 184 L27 190" fill="none" stroke="${night ? "#9fd8a8" : "#2f7d57"}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><text x="32" y="198" font-size="9.5" fill="${night ? "#b9d7f5" : "#4a6278"}">仰拍</text></g>`;
    } else if (spec.highAngle) {
      angleHint = `<g opacity="0.65"><path d="M22 184 L22 204 M17 198 L22 204 L27 198" fill="none" stroke="${night ? "#9fd8a8" : "#2f7d57"}" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/><text x="32" y="198" font-size="9.5" fill="${night ? "#b9d7f5" : "#4a6278"}">俯拍</text></g>`;
    }

    // 决定渲染 1 人 / 2 人 / 3 人，完全按当前方案角色动态命名
    const isSingle = rawPose === "single" || chars.length <= 1
      || (!["backtoback", "duo", "stretch"].includes(rawPose) && !/双人|两人|并肩|对视|背靠背/.test(`${shot.title || ""} ${shot.pose || ""}`));

    let propsBack = "";
    let propsFront = "";
    let figs = "";
    let bottomLabel = "";

    const centerX = Math.max(132, Math.min(268, 200 + spec.xOffset));

    if (spec.pose === "vault") {
      propsBack += `<rect x="132" y="166" width="136" height="48" rx="5" fill="#c96f4a" stroke="#7d3e24" stroke-width="1.4"/><rect x="132" y="166" width="136" height="11" rx="3" fill="#e5956a"/>`;
    }
    if (spec.hasDesk && !isPortraitClose) {
      propsFront += `<rect x="92" y="176" width="216" height="11" rx="3" fill="#9a744e" stroke="#5e4328" stroke-width="1.2"/><rect x="108" y="187" width="9" height="32" fill="#7d5c3b"/><rect x="283" y="187" width="9" height="32" fill="#7d5c3b"/>`;
    }
    if (spec.pose === "signal") {
      propsBack += `<rect x="196" y="58" width="8" height="158" fill="#445"/><rect x="182" y="32" width="36" height="58" rx="8" fill="#1e2a38"/><circle cx="200" cy="48" r="8.5" fill="#e74c3c"/><circle cx="200" cy="72" r="8.5" fill="#2ecc71"/>`;
    }
    if (spec.pose === "walkaway" && !isPortraitClose) {
      propsBack += `<path d="M56 246 L184 152 M344 246 L216 152" stroke="#9db4c8" stroke-width="3.2" opacity=".75"/>`;
    }
    if (spec.pose === "run") {
      propsBack += `<path d="M18 68 H382 M18 96 H382" stroke="#e8a13a" stroke-width="2" stroke-dasharray="22 14" opacity=".45"/>`;
    }

    if (isSingle) {
      if (spec.pose === "sit_chair" && !isPortraitClose) {
        propsBack += drawFoldingChair(centerX, baseY, hgt);
      }
      const name = chars[0] || "角色";
      figs += drawMannequin(centerX, baseY, hgt, {
        colorIdx: 0, hair: "long", spec, showHalo, hideShadow: isPortraitClose,
      });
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

    if (spec.hasBeachBall && !isPortraitClose) {
      const bx = /左下/.test(shot.composition || "") ? 132 : 268;
      propsFront += drawBeachBall(bx, Math.min(208, floorY - 2), 14);
    }

    // 画幅裁剪参考框（取景器 HUD）
    const aspect = shot.aspect || "3:4";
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
      // Lights: softbox / flash / rgb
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

  /* ---------- 单人分饰 / 双造型合成示意图（双行安全截断，杜绝文字重叠） ---------- */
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

"use strict";
/* 动态角色分镜脚本图 + 可交互拖拽 2D 布景俯视图 & 打光灯位图引擎 */
(function (global) {
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => (
    { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]
  ));

  const CHAR_COLORS = ["#2f7d57", "#2e6da4", "#9b59b6", "#c06c38", "#16a085"];

  function shouldShowHalo(plan) {
    if (!plan) return false;
    const text = `${plan.work || ""} ${plan.title || ""} ${plan.overview || ""}`;
    return /碧蓝档案|blue\s*archive|光环/i.test(text);
  }

  function figureSVG(cx, base, h, hair, pose, color, showHalo) {
    const headR = h * 0.11;
    const headY = base - h + headR;
    const neckY = headY + headR;
    const hipY = base - h * 0.42;
    let armL, armR, legL, legR, dy = 0;
    const A = (x1, y1) => [cx + x1 * h, y1];
    switch (pose) {
      case "jump":
        dy = -h * 0.15;
        armL = A(-0.30, neckY - h * 0.26); armR = A(0.30, neckY - h * 0.26);
        legL = A(-0.16, base - h * 0.05); legR = A(0.20, base - h * 0.12);
        break;
      case "cheer":
        armL = A(-0.26, neckY - h * 0.28); armR = A(0.26, neckY - h * 0.28);
        legL = A(-0.13, base); legR = A(0.13, base);
        break;
      case "reach":
        armL = A(-0.20, hipY); armR = A(0.40, neckY + h * 0.04);
        legL = A(-0.12, base); legR = A(0.14, base);
        break;
      case "sit":
      case "vault":
      case "sleep":
        legL = A(-0.16, base); legR = A(0.16, base);
        armL = A(-0.22, hipY + h * 0.05); armR = A(0.22, hipY + h * 0.05);
        break;
      case "stretch":
        armL = A(-0.34, base - h * 0.10); armR = A(0.24, neckY - h * 0.22);
        legL = A(-0.30, base); legR = A(0.30, base);
        break;
      case "run":
        armL = A(-0.28, hipY - h * 0.05); armR = A(0.28, neckY + h * 0.08);
        legL = A(-0.30, base - h * 0.08); legR = A(0.32, base - h * 0.16);
        break;
      case "signal":
        armL = A(-0.24, hipY); armR = A(0.30, neckY - h * 0.18);
        legL = A(-0.12, base); legR = A(0.12, base);
        break;
      case "backtoback":
        armL = A(-0.18, hipY - h * 0.06); armR = A(0.18, hipY - h * 0.06);
        legL = A(-0.14, base); legR = A(0.14, base);
        break;
      case "walkaway":
        armL = A(-0.22, hipY); armR = A(0.26, neckY - h * 0.10);
        legL = A(-0.12, base); legR = A(0.16, base - h * 0.06);
        break;
      case "desk":
        armL = A(-0.30, hipY + h * 0.02); armR = A(0.34, hipY - h * 0.04);
        legL = A(-0.14, base); legR = A(0.14, base);
        break;
      default:
        armL = A(-0.22, hipY); armR = A(0.22, hipY);
        legL = A(-0.12, base); legR = A(0.12, base);
    }
    const sitting = ["sit", "vault"].includes(pose);
    const hip = sitting ? base - h * 0.30 : hipY;
    const hairSvg = hair === "twin"
      ? `<path d="M${cx - headR} ${headY} q${-h * 0.16} ${h * 0.30} ${-h * 0.10} ${h * 0.52} l${h * 0.07} 0 q${-h * 0.03} ${-h * 0.34} ${h * 0.05} ${-h * 0.50}Z" fill="${color}" stroke="none"/>
         <path d="M${cx + headR} ${headY} q${h * 0.16} ${h * 0.30} ${h * 0.10} ${h * 0.52} l${-h * 0.07} 0 q${h * 0.03} ${-h * 0.34} ${-h * 0.05} ${-h * 0.50}Z" fill="${color}" stroke="none"/>`
      : hair === "short"
      ? `<path d="M${cx - headR * 1.08} ${headY} a${headR * 1.08} ${headR * 1.08} 0 0 1 ${headR * 2.16} 0 l0 ${headR * 0.42} l${-headR * 2.16} 0Z" fill="${color}" stroke="none"/>`
      : `<path d="M${cx - headR * 1.05} ${headY - headR * 0.4} q${-h * 0.05} ${h * 0.50} ${h * 0.02} ${h * 0.72} l${h * 0.20} 0 q${h * 0.07} ${-h * 0.42} ${h * 0.02} ${-h * 0.72}Z" fill="${color}" opacity="0.9" stroke="none"/>`;
    const haloSvg = showHalo
      ? `<ellipse cx="${cx}" cy="${headY - headR * 1.85}" rx="${headR * 0.95}" ry="${headR * 0.28}" stroke="#7fc98a" stroke-width="2.4"/>`
      : "";
    return `<g transform="translate(0 ${dy})" stroke="${color}" stroke-width="${Math.max(3, h * 0.045)}" stroke-linecap="round" fill="none">
      ${hairSvg}
      <circle cx="${cx}" cy="${headY}" r="${headR}" fill="#ffe3c2" stroke="none"/>
      <path d="M${cx - headR} ${headY - headR * 0.22} a${headR} ${headR} 0 0 1 ${headR * 2} 0 l0 ${headR * 0.45} l${-headR * 2} 0Z" fill="${color}" stroke="none"/>
      <line x1="${cx}" y1="${neckY}" x2="${cx}" y2="${hip}"/>
      <line x1="${cx}" y1="${neckY + h * 0.06}" x2="${armL[0]}" y2="${armL[1]}"/>
      <line x1="${cx}" y1="${neckY + h * 0.06}" x2="${armR[0]}" y2="${armR[1]}"/>
      <line x1="${cx}" y1="${hip}" x2="${legL[0]}" y2="${legL[1]}"/>
      <line x1="${cx}" y1="${hip}" x2="${legR[0]}" y2="${legR[1]}"/>
      ${haloSvg}
    </g>`;
  }

  function storyboardSVG(shot, plan) {
    const W = 400, H = 250;
    const pose = shot.pose_type || "duo";
    const chars = (plan && Array.isArray(plan.characters) && plan.characters.length)
      ? plan.characters : [];
    const showHalo = shouldShowHalo(plan);
    const night = ["signal", "run", "sleep", "backtoback"].includes(pose);
    const bg = night ? "#18283e" : "#edf4fb";
    const ground = night ? "#223755" : "#d8e6d3";
    const labelColor = night ? "#cfe3ff" : "#3a4c60";

    // 根据景别自动调整人物缩放和基线（特写/半身/全景）
    const size = shot.shot_size || "";
    let scale = 1.0, baseY = 224;
    if (size === "特写") { scale = 1.85; baseY = 345; }
    else if (size === "近景") { scale = 1.50; baseY = 296; }
    else if (size === "半身") { scale = 1.28; baseY = 264; }
    else if (size === "全景") { scale = 0.78; baseY = 222; }
    const hgt = (pose === "jump" ? 148 : 162) * scale;

    let propsSvg = "";
    if (pose === "vault") {
      propsSvg += `<rect x="120" y="168" width="160" height="42" rx="4" fill="#c96f4a"/><rect x="120" y="168" width="160" height="10" fill="#e08a5f"/>`;
    }
    if (pose === "desk" || pose === "sleep") {
      propsSvg += `<rect x="88" y="172" width="224" height="12" rx="3" fill="#8a6a48"/><rect x="104" y="184" width="10" height="40" fill="#8a6a48"/><rect x="286" y="184" width="10" height="40" fill="#8a6a48"/>`;
    }
    if (pose === "signal") {
      propsSvg += `<rect x="196" y="58" width="8" height="166" fill="#445"/><rect x="182" y="32" width="36" height="58" rx="8" fill="#1e2a38"/><circle cx="200" cy="48" r="9" fill="#e74c3c"/><circle cx="200" cy="72" r="9" fill="#2ecc71"/>`;
    }
    if (pose === "walkaway") {
      propsSvg += `<path d="M60 250 L185 150 M340 250 L215 150" stroke="#9db4c8" stroke-width="4" opacity=".8"/>`;
    }
    if (pose === "run") {
      propsSvg += `<path d="M18 68 H382 M18 96 H382" stroke="#e8a13a" stroke-width="2.5" stroke-dasharray="24 14" opacity=".65"/>`;
    }

    // 决定渲染 1 人 / 2 人 / 3 人，完全按当前方案角色动态命名
    const isSingle = pose === "single" || (chars.length === 1 && !["backtoback", "duo", "stretch"].includes(pose));
    let figs = "";
    if (isSingle) {
      const name = chars[0] || "角色";
      figs += figureSVG(200, baseY, hgt, "long", pose === "single" ? "stand" : pose, CHAR_COLORS[0], showHalo);
      figs += `<text x="200" y="244" text-anchor="middle" font-size="12" font-weight="600" fill="${labelColor}">${esc(name)}</text>`;
    } else if (chars.length >= 3 && pose !== "backtoback") {
      const xs = [110, 200, 290];
      const hairs = ["long", "short", "twin"];
      xs.forEach((x, i) => {
        figs += figureSVG(x, baseY, hgt * 0.92, hairs[i % 3], pose, CHAR_COLORS[i % CHAR_COLORS.length], showHalo);
        figs += `<text x="${x}" y="244" text-anchor="middle" font-size="11.5" font-weight="600" fill="${labelColor}">${esc(chars[i])}</text>`;
      });
    } else {
      const x1 = pose === "backtoback" ? 172 : 142;
      const x2 = pose === "backtoback" ? 228 : 258;
      const n1 = chars[0] || "角色 A";
      const n2 = chars[1] || (chars.length === 1 ? "互动位" : "角色 B");
      figs += figureSVG(x1, baseY, hgt, "long", pose, CHAR_COLORS[0], showHalo);
      figs += figureSVG(x2, baseY, hgt, "twin", pose, CHAR_COLORS[1], showHalo);
      figs += `<text x="${x1}" y="244" text-anchor="middle" font-size="11.5" font-weight="600" fill="${labelColor}">${esc(n1)}·左</text>`;
      figs += `<text x="${x2}" y="244" text-anchor="middle" font-size="11.5" font-weight="600" fill="${labelColor}">${esc(n2)}·右</text>`;
    }

    // 画幅裁剪参考框（取景器 HUD）
    const aspect = shot.aspect || "3:4";
    let cropRect = "";
    if (aspect === "3:4") cropRect = `<rect x="106" y="8" width="188" height="234" fill="none" stroke="${night ? "#9fd8a8" : "#1f3b5c"}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".65"/>`;
    else if (aspect === "9:16") cropRect = `<rect x="130" y="6" width="140" height="238" fill="none" stroke="${night ? "#9fd8a8" : "#1f3b5c"}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".7"/>`;
    else if (aspect === "1:1") cropRect = `<rect x="82" y="8" width="236" height="234" fill="none" stroke="${night ? "#9fd8a8" : "#1f3b5c"}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".65"/>`;
    else if (aspect === "16:9") cropRect = `<rect x="10" y="16" width="380" height="214" fill="none" stroke="${night ? "#9fd8a8" : "#1f3b5c"}" stroke-width="1.5" stroke-dasharray="6 4" opacity=".65"/>`;

    const hudLeft = [size, shot.focal].filter(Boolean).join(" · ") || "构图示意";
    return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="构图脚本图">
      <rect width="${W}" height="${H}" fill="${bg}"/>
      <rect y="220" width="${W}" height="30" fill="${ground}"/>
      ${[1, 2].map(i => `
        <line x1="${W * i / 3}" y1="0" x2="${W * i / 3}" y2="${H}" stroke="#ffffff" stroke-width="1" opacity="${night ? ".24" : ".65"}" stroke-dasharray="5 5"/>
        <line x1="0" y1="${H * i / 3}" x2="${W}" y2="${H * i / 3}" stroke="#ffffff" stroke-width="1" opacity="${night ? ".24" : ".65"}" stroke-dasharray="5 5"/>`).join("")}
      ${propsSvg}
      ${figs}
      ${cropRect}
      <rect x="8" y="8" width="${Math.min(180, hudLeft.length * 10 + 22)}" height="22" rx="6" fill="rgba(16,28,46,0.72)"/>
      <text x="16" y="23" font-size="11" fill="#e6f2ff" font-weight="600">${esc(hudLeft)}</text>
      <rect x="${W - 56}" y="8" width="48" height="22" rx="6" fill="rgba(16,28,46,0.72)"/>
      <text x="${W - 32}" y="23" text-anchor="middle" font-size="11" fill="#9fd8a8" font-weight="700">${esc(aspect)}</text>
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
    // 若是碧蓝档案铁道双子示例方案，给出完整车站俯视图（且仍可交互拖拽编辑）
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
        return `<g ${attrs}>${ring}
          <ellipse cx="${x}" cy="${y}" rx="20" ry="12" fill="${esc(col)}" opacity="0.25"/>
          <circle cx="${x}" cy="${y}" r="14" fill="${esc(col)}" stroke="#fff" stroke-width="2"/>
          <text x="${x}" y="${y + 4}" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">${esc(String(it.label || "模").slice(0, 3))}</text>
          <text x="${x}" y="${y + 28}" text-anchor="middle" font-size="11.5" font-weight="600" fill="${textCol}">${esc(it.label)}</text>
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

  function compositeSVG(plan) {
    const chars = (plan && plan.characters) || [];
    const n1 = chars[0] || "角色 A";
    const n2 = chars[1] || "角色 B";
    const halo = shouldShowHalo(plan);
    const frame = (x, label, fig) => `<g>
      <rect x="${x}" y="22" width="150" height="150" rx="8" fill="#eef4fb" stroke="#1f3b5c" stroke-width="2"/>
      ${fig}
      <text x="${x + 75}" y="194" text-anchor="middle" font-size="12.5" font-weight="600" fill="#2c3e50">${esc(label)}</text>
    </g>`;
    return `<svg viewBox="0 0 560 208" role="img" aria-label="单人分饰合成示意图">
      ${frame(15, "① 三脚架锁死空景", "")}
      <text x="180" y="106" font-size="22" fill="#5d7083">+</text>
      ${frame(202, `② ${n1}（左站位）`, figureSVG(262, 162, 102, "long", "stand", CHAR_COLORS[0], halo))}
      <text x="366" y="106" font-size="22" fill="#5d7083">+</text>
      ${frame(388, `③ ${n2}（右站位）`, figureSVG(488, 162, 102, "twin", "stand", CHAR_COLORS[1], halo))}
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

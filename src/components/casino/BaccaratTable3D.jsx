import React, { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import {
  ARC_CX,
  ARC_CY,
  ZONE_DEFS,
  ZONE_SPOTS,
  TIGER_RECT,
  chipStackFor,
  fmtShort,
  zoneLabels,
} from "@/components/casino/baccaratLayout";

/**
 * Bàn cược Baccarat 3D (WebGL / three.js).
 *
 * - Mặt nỉ có độ dày, thân bàn gỗ, viền mạ vàng và thanh tựa tay bọc da bo
 *   tròn theo mép bàn; ánh đèn trần + bóng đổ thật.
 * - Các ô cược được in lên nỉ (CanvasTexture) theo đúng hình học của
 *   baccaratLayout.js; chạm lên bàn -> raycast -> tra ô cược.
 * - Tiền đặt hiển thị bằng chồng chip trụ 3D theo mệnh giá, chip mới rơi
 *   xuống bàn có nảy nhẹ.
 * - Chỉ vẽ lại khi có thay đổi/animation (không đốt pin khi đứng yên).
 *
 * Nếu trình duyệt không hỗ trợ WebGL, gọi onUnsupported() để trang dùng
 * lại bản SVG.
 */

// ---- Ánh xạ toạ độ layout <-> thế giới 3D ----
const W = 0.01; // 1 đơn vị layout = 0.01 đơn vị 3D
const wx = (lx) => (lx - ARC_CX) * W;
const wz = (ly) => (ly - 100) * W;
// Vùng texture mặt nỉ (toạ độ layout)
const TEX_X0 = -40;
const TEX_X1 = 440;
const TEX_Y0 = -70;
const TEX_Y1 = 215;
const TEX_W = 2048;
const TEX_H = Math.round((TEX_W * (TEX_Y1 - TEX_Y0)) / (TEX_X1 - TEX_X0));
const EDGE_R = 402; // bán kính mép bàn phía người chơi
const RAIL_R = 419; // bán kính tâm thanh tựa da

const CHIP_R = 0.125;
const CHIP_H = 0.024;

function seededRandom(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

// ---------- Vẽ mặt nỉ + các ô cược in ----------
function drawArcText(ctx, text, r, font, color, spacing = 0) {
  ctx.save();
  ctx.font = font;
  ctx.fillStyle = color;
  ctx.textAlign = "center";
  ctx.textBaseline = "alphabetic";
  const chars = [...text];
  const widths = chars.map((c) => ctx.measureText(c).width + spacing);
  const total = widths.reduce((a, b) => a + b, 0) - spacing;
  let theta = Math.PI / 2 + total / 2 / r; // bắt đầu bên trái điểm thấp nhất
  chars.forEach((c, i) => {
    const w = widths[i];
    const mid = theta - (w - spacing) / 2 / r;
    const x = ARC_CX + r * Math.cos(mid);
    const y = ARC_CY + r * Math.sin(mid);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(mid - Math.PI / 2);
    ctx.shadowColor = "rgba(0,0,0,0.35)";
    ctx.shadowBlur = 1.2;
    ctx.fillText(c, 0, 0);
    ctx.restore();
    theta -= w / r;
  });
  ctx.restore();
}

function drawPrint(canvas, odds205) {
  const ctx = canvas.getContext("2d");
  const sx = TEX_W / (TEX_X1 - TEX_X0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);

  // Lớp in trong suốt: chỉ có ô cược + chữ, nằm trên mặt nỉ nền.
  ctx.clearRect(0, 0, TEX_W, TEX_H);
  ctx.setTransform(sx, 0, 0, sx, -TEX_X0 * sx, -TEX_Y0 * sx);

  // Đường viền in trang trí sát mép bàn
  ctx.strokeStyle = "rgba(233,220,180,0.45)";
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.arc(ARC_CX, ARC_CY, 393, Math.PI * 0.2, Math.PI * 0.8);
  ctx.stroke();

  // Các ô cược
  for (const z of ZONE_DEFS) {
    const p = new Path2D(z.d);
    ctx.globalAlpha = 0.16;
    ctx.fillStyle = z.fill;
    ctx.fill(p);
    ctx.globalAlpha = 1;
    ctx.strokeStyle = "rgba(240,228,190,0.85)";
    ctx.lineWidth = 1.5;
    ctx.stroke(p);
  }

  // Chữ in theo vòng cung
  const L = zoneLabels(odds205);
  const F = "'Be Vietnam Pro', 'Segoe UI', Arial, sans-serif";
  drawArcText(ctx, L.tie.title, 272, `900 15px ${F}`, L.tie.color, 2);
  drawArcText(ctx, L.tie.sub, 284, `700 8px ${F}`, "#e9dcb4", 0.6);
  drawArcText(ctx, L.banker.title, 316, `900 20px ${F}`, L.banker.color, 3);
  drawArcText(ctx, L.banker.sub, 330, `700 8px ${F}`, "#e9dcb4", 0.8);
  drawArcText(ctx, L.player.title, 364, `900 22px ${F}`, L.player.color, 3);
  drawArcText(ctx, L.player.sub, 379, `700 8px ${F}`, "#e9dcb4", 0.8);

  ctx.textAlign = "center";
  const t = TIGER_RECT;
  ctx.fillStyle = "#f2ca50";
  ctx.font = `900 11px ${F}`;
  ctx.fillText("TIGER", t.x + t.w / 2, t.y + 15);
  ctx.fillStyle = "#e9dcb4";
  ctx.font = `700 7px ${F}`;
  ctx.fillText("SUPER 6 · 40 : 1", t.x + t.w / 2, t.y + 27);

  for (const [x, title, sub, color] of [
    [41, "P PAIR", "ĐÔI CON", "#8ec5ff"],
    [359, "B PAIR", "ĐÔI CÁI", "#ff8a8a"],
  ]) {
    ctx.fillStyle = color;
    ctx.font = `900 11px ${F}`;
    ctx.fillText(title, x, 72);
    ctx.fillStyle = "#e9dcb4";
    ctx.font = `700 7px ${F}`;
    ctx.fillText(sub, x, 83);
    ctx.font = `800 8px ${F}`;
    ctx.fillText("11 : 1", x, 96);
  }

  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// Vân nỉ lặp lại cho mặt bàn nền
function feltTileTexture() {
  const c = document.createElement("canvas");
  c.width = c.height = 256;
  const ctx = c.getContext("2d");
  ctx.fillStyle = "#1c5244";
  ctx.fillRect(0, 0, 256, 256);
  const rnd = seededRandom(11);
  for (let i = 0; i < 9000; i++) {
    ctx.fillStyle = rnd() > 0.5 ? `rgba(255,255,255,${0.03 + rnd() * 0.04})` : `rgba(0,0,0,${0.05 + rnd() * 0.07})`;
    ctx.fillRect(rnd() * 256, rnd() * 256, 1.2, 1.2);
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// Lớp phủ sáng cho ô thắng / ô vừa chạm
function drawHighlight(canvas, keys, color) {
  const ctx = canvas.getContext("2d");
  const sx = TEX_W / (TEX_X1 - TEX_X0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, TEX_W, TEX_H);
  ctx.setTransform(sx, 0, 0, sx, -TEX_X0 * sx, -TEX_Y0 * sx);
  for (const z of ZONE_DEFS) {
    if (!keys.includes(z.key)) continue;
    const p = new Path2D(z.d);
    ctx.fillStyle = color;
    ctx.fill(p);
    ctx.strokeStyle = "#fff6c8";
    ctx.lineWidth = 2.5;
    ctx.stroke(p);
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// Ô đang được chọn: viền vàng phát sáng như đèn LED dưới mặt nỉ
function drawSelection(canvas, keys) {
  const ctx = canvas.getContext("2d");
  const sx = TEX_W / (TEX_X1 - TEX_X0);
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, TEX_W, TEX_H);
  ctx.setTransform(sx, 0, 0, sx, -TEX_X0 * sx, -TEX_Y0 * sx);
  for (const z of ZONE_DEFS) {
    if (!keys.includes(z.key)) continue;
    const p = new Path2D(z.d);
    ctx.save();
    // quầng sáng tràn ra ngoài ô
    ctx.shadowColor = "rgba(255,200,60,1)";
    ctx.shadowBlur = 16 * sx;
    ctx.strokeStyle = "rgba(255,196,60,0.9)";
    ctx.lineWidth = 6;
    ctx.stroke(p);
    ctx.stroke(p);
    // lòng ô sáng vàng, đậm dần ra mép
    ctx.save();
    ctx.clip(p);
    ctx.shadowBlur = 14 * sx;
    ctx.shadowColor = "rgba(255,220,110,1)";
    ctx.fillStyle = "rgba(255,206,70,0.4)";
    ctx.fill(p);
    ctx.lineWidth = 10;
    ctx.strokeStyle = "rgba(255,226,130,0.75)";
    ctx.stroke(p);
    ctx.restore();
    // viền LED
    ctx.shadowBlur = 4 * sx;
    ctx.shadowColor = "#fff3c4";
    ctx.strokeStyle = "#fff6d6";
    ctx.lineWidth = 2;
    ctx.stroke(p);
    ctx.restore();
  }
  ctx.setTransform(1, 0, 0, 1, 0, 0);
}

// ---------- Texture chip ----------
const chipTexCache = new Map();
function chipTextures(chip) {
  if (chipTexCache.has(chip.label)) return chipTexCache.get(chip.label);
  const top = document.createElement("canvas");
  top.width = top.height = 256;
  const c = top.getContext("2d");
  const R = 128;
  c.translate(R, R);
  c.fillStyle = chip.color;
  c.beginPath();
  c.arc(0, 0, R, 0, Math.PI * 2);
  c.fill();
  // 8 sọc trắng viền ngoài
  c.fillStyle = "#ffffff";
  for (let i = 0; i < 8; i++) {
    const a = (i / 8) * Math.PI * 2;
    c.beginPath();
    c.arc(0, 0, R, a - 0.17, a + 0.17);
    c.arc(0, 0, R * 0.78, a + 0.17, a - 0.17, true);
    c.closePath();
    c.fill();
  }
  // vòng trong
  c.strokeStyle = "rgba(255,255,255,0.85)";
  c.lineWidth = 5;
  c.setLineDash([9, 7]);
  c.beginPath();
  c.arc(0, 0, R * 0.62, 0, Math.PI * 2);
  c.stroke();
  c.setLineDash([]);
  const hl = c.createRadialGradient(-30, -40, 5, 0, 0, R);
  hl.addColorStop(0, "rgba(255,255,255,0.28)");
  hl.addColorStop(1, "rgba(255,255,255,0)");
  c.fillStyle = hl;
  c.beginPath();
  c.arc(0, 0, R * 0.58, 0, Math.PI * 2);
  c.fill();
  c.fillStyle = chip.text;
  c.font = `900 ${chip.label.length > 3 ? 54 : 66}px 'Be Vietnam Pro', Arial, sans-serif`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.shadowColor = "rgba(0,0,0,0.5)";
  c.shadowBlur = 4;
  c.fillText(chip.label, 0, 4);

  const side = document.createElement("canvas");
  side.width = 256;
  side.height = 16;
  const s = side.getContext("2d");
  s.fillStyle = chip.color;
  s.fillRect(0, 0, 256, 16);
  s.fillStyle = "#ffffff";
  for (let i = 0; i < 8; i++) s.fillRect(i * 32 + 10, 0, 12, 16);
  s.fillStyle = "rgba(0,0,0,0.25)";
  s.fillRect(0, 0, 256, 2);
  s.fillRect(0, 14, 256, 2);

  const topTex = new THREE.CanvasTexture(top);
  topTex.colorSpace = THREE.SRGBColorSpace;
  const sideTex = new THREE.CanvasTexture(side);
  sideTex.colorSpace = THREE.SRGBColorSpace;
  sideTex.wrapS = THREE.RepeatWrapping;
  const mats = [
    new THREE.MeshStandardMaterial({ map: sideTex, roughness: 0.45, metalness: 0.05 }),
    new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.4, metalness: 0.05 }),
    new THREE.MeshStandardMaterial({ map: topTex, roughness: 0.4, metalness: 0.05 }),
  ];
  chipTexCache.set(chip.label, mats);
  return mats;
}

function webglAvailable() {
  try {
    const c = document.createElement("canvas");
    return !!(window.WebGLRenderingContext && (c.getContext("webgl2") || c.getContext("webgl")));
  } catch (e) {
    return false;
  }
}

// Tỉ lệ khung "lõi" (khu ô cược) mà camera được căn theo. Nếu khung vẽ cao
// hơn (phủ cả vùng ô bài phía trên), phần dư được mở rộng lên trên bằng
// view offset - góc nhìn khu cược giữ nguyên.
const CORE_ASPECT = 390 / 262;
const CORE_FOV = 35;

export default function BaccaratTable3D({ bets, winningZones, selectedZones = [], phase, odds205, onZone, onClear, onUnsupported }) {
  const wrapRef = useRef(null);
  const sceneRef = useRef(null); // { renderer, scene, camera, felt, highlight, ... }
  const [tags, setTags] = useState([]);
  const onZoneRef = useRef(onZone);
  onZoneRef.current = onZone;

  // ---------- Khởi tạo scene (1 lần) ----------
  useEffect(() => {
    const wrap = wrapRef.current;
    if (!wrap) return undefined;
    if (!webglAvailable()) {
      onUnsupported?.();
      return undefined;
    }

    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    } catch (e) {
      onUnsupported?.();
      return undefined;
    }
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.05;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.domElement.style.display = "block";
    renderer.domElement.style.width = "100%";
    renderer.domElement.style.height = "100%";
    renderer.domElement.style.touchAction = "manipulation";
    wrap.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 50);
    camera.position.set(0, 2.4, 3.15);
    camera.lookAt(0, -0.1, -0.62);

    // Ánh sáng: đèn trần ấm + đèn phụ
    scene.add(new THREE.HemisphereLight(0xfff4e0, 0x1a120a, 0.6));
    const key = new THREE.DirectionalLight(0xfff0d6, 2.1);
    key.position.set(0.8, 4.5, 1.2);
    key.castShadow = true;
    key.shadow.mapSize.set(1024, 1024);
    key.shadow.camera.left = -2.6;
    key.shadow.camera.right = 2.6;
    key.shadow.camera.top = 2;
    key.shadow.camera.bottom = -2;
    key.shadow.camera.near = 1;
    key.shadow.camera.far = 9;
    key.shadow.bias = -0.0008;
    key.shadow.radius = 4;
    scene.add(key);
    const spot = new THREE.SpotLight(0xffe2a8, 18, 8, Math.PI / 4.2, 0.9, 1.6);
    spot.position.set(0, 3.2, 0.4);
    spot.target.position.set(0, 0, 0.3);
    scene.add(spot, spot.target);
    const spot2 = new THREE.SpotLight(0xffe2a8, 10, 9, Math.PI / 3.2, 1, 1.6);
    spot2.position.set(0, 3.2, -1.6);
    spot2.target.position.set(0, 0, -1.4);
    scene.add(spot2, spot2.target);

    // ---- Mặt bàn hình chữ D: mép phía người chơi cong theo vòng cung ----
    // Phía dealer mở rộng ra xa + loe 2 bên để không bao giờ lộ mép bàn
    // trong khung nhìn (mặt nỉ nối liền với bàn trong ảnh dealer).
    const FAR_Y = -3000;
    const shape = new THREE.Shape();
    const xL = ARC_CX - EDGE_R;
    const xR = ARC_CX + EDGE_R;
    shape.moveTo(wx(-3200), -wz(FAR_Y));
    shape.lineTo(wx(3600), -wz(FAR_Y));
    shape.lineTo(wx(xR), -wz(ARC_CY));
    const segs = 128;
    for (let i = 1; i < segs; i++) {
      const th = (Math.PI * i) / segs; // 0 -> PI: phải -> trái qua điểm gần nhất
      shape.lineTo(wx(ARC_CX + EDGE_R * Math.cos(th)), -wz(ARC_CY + EDGE_R * Math.sin(th)));
    }
    shape.lineTo(wx(xL), -wz(ARC_CY));
    shape.closePath();

    // Nỉ nền (vân lặp) - nhận ánh đèn + bóng chip
    const tileTex = feltTileTexture();
    tileTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const feltGeo = new THREE.ShapeGeometry(shape, 1);
    feltGeo.rotateX(-Math.PI / 2);
    {
      const pos = feltGeo.attributes.position;
      const uvb = new Float32Array(pos.count * 2);
      for (let i = 0; i < pos.count; i++) {
        uvb[i * 2] = pos.getX(i) * 1.6;
        uvb[i * 2 + 1] = pos.getZ(i) * 1.6;
      }
      feltGeo.setAttribute("uv", new THREE.BufferAttribute(uvb, 2));
    }
    const felt = new THREE.Mesh(feltGeo, new THREE.MeshStandardMaterial({ map: tileTex, roughness: 0.97, metalness: 0 }));
    felt.receiveShadow = true;
    scene.add(felt);

    // Lớp in ô cược (trong suốt) phủ lên nỉ
    const feltCanvas = document.createElement("canvas");
    feltCanvas.width = TEX_W;
    feltCanvas.height = TEX_H;
    drawPrint(feltCanvas, odds205);
    const feltTex = new THREE.CanvasTexture(feltCanvas);
    feltTex.colorSpace = THREE.SRGBColorSpace;
    feltTex.anisotropy = renderer.capabilities.getMaxAnisotropy();
    const printW = (TEX_X1 - TEX_X0) * W;
    const printH = (TEX_Y1 - TEX_Y0) * W;
    const printGeo = new THREE.PlaneGeometry(printW, printH);
    printGeo.rotateX(-Math.PI / 2);
    printGeo.translate(wx((TEX_X0 + TEX_X1) / 2), 0, wz((TEX_Y0 + TEX_Y1) / 2));
    const print = new THREE.Mesh(
      printGeo,
      new THREE.MeshStandardMaterial({ map: feltTex, transparent: true, roughness: 0.9, depthWrite: false })
    );
    print.position.y = 0.001;
    print.receiveShadow = true;
    print.renderOrder = 1;
    scene.add(print);

    // Lớp sáng ô thắng
    const hlFull = document.createElement("canvas");
    hlFull.width = TEX_W;
    hlFull.height = TEX_H;
    const hlTex = new THREE.CanvasTexture(hlFull);
    hlTex.colorSpace = THREE.SRGBColorSpace;
    const highlight = new THREE.Mesh(
      printGeo.clone(),
      new THREE.MeshBasicMaterial({ map: hlTex, transparent: true, opacity: 0, depthWrite: false })
    );
    highlight.position.y = 0.003;
    highlight.renderOrder = 2;
    scene.add(highlight);

    // Lớp đèn ô đang chọn (tách khỏi lớp ô thắng)
    const selFull = document.createElement("canvas");
    selFull.width = TEX_W;
    selFull.height = TEX_H;
    const selTex = new THREE.CanvasTexture(selFull);
    selTex.colorSpace = THREE.SRGBColorSpace;
    const selection = new THREE.Mesh(
      printGeo.clone(),
      new THREE.MeshBasicMaterial({ map: selTex, transparent: true, opacity: 0, depthWrite: false, blending: THREE.AdditiveBlending })
    );
    selection.position.y = 0.004;
    selection.renderOrder = 3;
    scene.add(selection);

    // Thân bàn gỗ (dày) dưới mặt nỉ
    const bodyGeo = new THREE.ExtrudeGeometry(shape, { depth: 0.16, bevelEnabled: false, curveSegments: 64 });
    bodyGeo.rotateX(-Math.PI / 2);
    const body = new THREE.Mesh(bodyGeo, new THREE.MeshStandardMaterial({ color: 0x3b2214, roughness: 0.5, metalness: 0.1 }));
    body.position.y = -0.162;
    scene.add(body);

    // Đường cong mép bàn
    const arcCurve = (r, y) => {
      const a0 = Math.PI * 0.98;
      const a1 = Math.PI * 0.02;
      const pts = [];
      for (let i = 0; i <= 80; i++) {
        const th = a0 + ((a1 - a0) * i) / 80;
        pts.push(new THREE.Vector3(wx(ARC_CX + r * Math.cos(th)), y, wz(ARC_CY + r * Math.sin(th))));
      }
      return new THREE.CatmullRomCurve3(pts);
    };

    // Viền mạ vàng giữa nỉ và thanh da
    const trim = new THREE.Mesh(
      new THREE.TubeGeometry(arcCurve(EDGE_R + 2, 0.004), 160, 0.022, 12),
      new THREE.MeshStandardMaterial({ color: 0xc9a13b, roughness: 0.28, metalness: 0.85 })
    );
    scene.add(trim);

    // Thanh tựa tay bọc da (gối đệm)
    const railGeo = new THREE.TubeGeometry(arcCurve(RAIL_R, 0.06), 240, 0.15, 32);
    railGeo.scale(1, 0.72, 1);
    const leatherCanvas = document.createElement("canvas");
    leatherCanvas.width = 512;
    leatherCanvas.height = 64;
    {
      const c = leatherCanvas.getContext("2d");
      c.fillStyle = "#4a2a17";
      c.fillRect(0, 0, 512, 64);
      const rnd = seededRandom(3);
      for (let i = 0; i < 6000; i++) {
        c.fillStyle = `rgba(0,0,0,${rnd() * 0.18})`;
        c.fillRect(rnd() * 512, rnd() * 64, 2, 2);
      }
      // đường chỉ may
      c.strokeStyle = "rgba(230,200,140,0.55)";
      c.lineWidth = 1.5;
      c.setLineDash([6, 5]);
      for (const y of [20, 44]) {
        c.beginPath();
        c.moveTo(0, y);
        c.lineTo(512, y);
        c.stroke();
      }
    }
    const leatherTex = new THREE.CanvasTexture(leatherCanvas);
    leatherTex.colorSpace = THREE.SRGBColorSpace;
    leatherTex.wrapS = THREE.RepeatWrapping;
    leatherTex.wrapT = THREE.RepeatWrapping;
    leatherTex.repeat.set(24, 1);
    const rail = new THREE.Mesh(
      railGeo,
      new THREE.MeshPhysicalMaterial({ map: leatherTex, roughness: 0.55, clearcoat: 0.35, clearcoatRoughness: 0.5 })
    );
    rail.castShadow = true;
    scene.add(rail);

    // Nhóm chip
    const chipGroup = new THREE.Group();
    scene.add(chipGroup);
    const chipGeo = new THREE.CylinderGeometry(CHIP_R, CHIP_R, CHIP_H, 48, 1, false);

    const state = {
      renderer,
      scene,
      camera,
      felt,
      feltCanvas,
      feltTex,
      highlight,
      hlFull,
      hlTex,
      selection,
      selFull,
      selTex,
      selActive: false,
      chipGroup,
      chipGeo,
      stacks: {}, // zoneKey -> [{ mesh, label }]
      anims: [],
      dirty: true,
      winPulse: false,
      flashUntil: 0,
      raf: 0,
    };
    sceneRef.current = state;

    // ---- Kích thước ----
    const resize = () => {
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      if (!w || !h) return;
      renderer.setSize(w, h, false);
      // Khung lõi luôn vừa trọn trong vùng vẽ: vùng thấp-rộng -> co theo
      // chiều cao (bàn rộng nên 2 bên vẫn đầy nỉ); vùng cao -> mở rộng lên trên.
      const coreH = Math.min(h, w / CORE_ASPECT);
      const extra = Math.max(0, h - coreH);
      const fh = coreH + 2 * extra;
      camera.fov = (2 * Math.atan(Math.tan((CORE_FOV * Math.PI) / 360) * (fh / coreH)) * 180) / Math.PI;
      camera.aspect = w / fh;
      camera.setViewOffset(w, fh, 0, 0, w, h);
      camera.updateProjectionMatrix();
      state.dirty = true;
      state.onLayout?.();
    };
    const ro = new ResizeObserver(resize);
    ro.observe(wrap);
    resize();

    // ---- Vòng lặp vẽ (chỉ vẽ khi cần) ----
    const loop = (now) => {
      state.raf = requestAnimationFrame(loop);
      let active = state.dirty;
      if (state.anims.length) {
        active = true;
        state.anims = state.anims.filter((a) => {
          const t = Math.min(1, (now - a.start) / a.dur);
          // rơi + nảy nhẹ
          const e = t < 0.75 ? (t / 0.75) ** 2 : 1 - Math.sin(((t - 0.75) / 0.25) * Math.PI) * 0.08;
          a.mesh.position.y = a.from + (a.to - a.from) * e;
          if (t >= 1) {
            a.mesh.position.y = a.to;
            return false;
          }
          return true;
        });
      }
      if (state.selActive) {
        active = true;
        // "thở" nhẹ như đèn
        selection.material.opacity = 0.8 + 0.2 * Math.sin(now / 220);
      }
      if (state.winPulse) {
        active = true;
        highlight.material.opacity = 0.35 + 0.3 * Math.sin(now / 140);
      } else if (state.flashUntil) {
        active = true;
        const left = state.flashUntil - now;
        highlight.material.opacity = Math.max(0, Math.min(0.45, left / 300));
        if (left <= 0) {
          state.flashUntil = 0;
          highlight.material.opacity = 0;
        }
      }
      if (active) {
        renderer.render(scene, camera);
        state.dirty = false;
      }
    };
    state.raf = requestAnimationFrame(loop);

    // ---- Chạm lên bàn ----
    const raycaster = new THREE.Raycaster();
    const hitCtx = document.createElement("canvas").getContext("2d");
    const zonePaths = ZONE_DEFS.map((z) => ({ key: z.key, p: new Path2D(z.d) }));
    let down = null;
    const onDown = (e) => {
      down = { x: e.clientX, y: e.clientY };
    };
    const onUp = (e) => {
      if (!down) return;
      const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
      down = null;
      if (moved > 10) return;
      const rect = renderer.domElement.getBoundingClientRect();
      const ndc = new THREE.Vector2(
        ((e.clientX - rect.left) / rect.width) * 2 - 1,
        -((e.clientY - rect.top) / rect.height) * 2 + 1
      );
      raycaster.setFromCamera(ndc, camera);
      const hit = raycaster.intersectObject(felt, false)[0];
      if (!hit) return;
      const lx = hit.point.x / W + ARC_CX;
      const ly = hit.point.z / W + 100;
      // tiger nằm trên cùng -> kiểm tra trước
      const ordered = [...zonePaths].sort((a, b) => (a.key === "tiger" ? -1 : b.key === "tiger" ? 1 : 0));
      const zone = ordered.find((z) => hitCtx.isPointInPath(z.p, lx, ly));
      if (!zone) return;
      onZoneRef.current?.(zone.key);
    };
    renderer.domElement.addEventListener("pointerdown", onDown);
    renderer.domElement.addEventListener("pointerup", onUp);

    // Font tải xong -> vẽ lại chữ trên bàn cho đúng font
    document.fonts?.ready?.then(() => {
      if (sceneRef.current !== state) return;
      drawPrint(feltCanvas, state.odds205 ?? odds205);
      feltTex.needsUpdate = true;
      state.dirty = true;
    });

    return () => {
      cancelAnimationFrame(state.raf);
      ro.disconnect();
      renderer.domElement.removeEventListener("pointerdown", onDown);
      renderer.domElement.removeEventListener("pointerup", onUp);
      scene.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material && !Array.isArray(o.material)) {
          o.material.map?.dispose();
          o.material.dispose();
        }
      });
      feltTex.dispose();
      hlTex.dispose();
      selTex.dispose();
      selection.geometry.dispose();
      selection.material.dispose();
      renderer.dispose();
      renderer.domElement.remove();
      sceneRef.current = null;
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  // ---------- Tỷ lệ trả thưởng đổi -> in lại mặt nỉ ----------
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    s.odds205 = odds205;
    drawPrint(s.feltCanvas, odds205);
    s.feltTex.needsUpdate = true;
    s.dirty = true;
  }, [odds205]);

  // ---------- Ô đang chọn phát sáng ----------
  const selKey = selectedZones.join(",");
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    const keys = selKey ? selKey.split(",") : [];
    drawSelection(s.selFull, keys);
    s.selTex.needsUpdate = true;
    s.selActive = keys.length > 0;
    if (!s.selActive) s.selection.material.opacity = 0;
    s.dirty = true;
  }, [selKey]);

  // ---------- Ô thắng nhấp nháy ----------
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    if (winningZones.length > 0) {
      drawHighlight(s.hlFull, winningZones, "rgba(242,202,80,0.75)");
      s.hlTex.needsUpdate = true;
      s.winPulse = true;
    } else {
      s.winPulse = false;
      s.highlight.material.opacity = 0;
    }
    s.dirty = true;
  }, [winningZones]);

  // ---------- Chồng chip theo tiền cược ----------
  useEffect(() => {
    const s = sceneRef.current;
    if (!s) return;
    const now = performance.now();
    for (const key of Object.keys(ZONE_SPOTS)) {
      const spot = ZONE_SPOTS[key];
      const want = bets[key] > 0 ? chipStackFor(bets[key]) : [];
      const have = s.stacks[key] || [];
      // giữ phần đáy trùng khớp, bỏ phần khác
      let keep = 0;
      while (keep < have.length && keep < want.length && have[keep].label === want[keep].label) keep++;
      for (let i = keep; i < have.length; i++) {
        s.chipGroup.remove(have[i].mesh);
        s.anims = s.anims.filter((a) => a.mesh !== have[i].mesh);
      }
      const next = have.slice(0, keep);
      const rnd = seededRandom(key.length * 97 + 13);
      for (let i = 0; i < keep; i++) rnd(), rnd(), rnd();
      for (let i = keep; i < want.length; i++) {
        const mesh = new THREE.Mesh(s.chipGeo, chipTextures(want[i]));
        mesh.castShadow = true;
        mesh.receiveShadow = true;
        const jx = (rnd() - 0.5) * 0.012;
        const jz = (rnd() - 0.5) * 0.012;
        mesh.rotation.y = rnd() * Math.PI * 2;
        mesh.position.set(wx(spot.x) + jx, 0, wz(spot.y) + jz);
        const to = CHIP_H / 2 + i * (CHIP_H + 0.0015);
        mesh.position.y = to + 0.55;
        s.chipGroup.add(mesh);
        s.anims.push({ mesh, from: to + 0.55, to, start: now + (i - keep) * 60, dur: 320 });
        next.push({ mesh, label: want[i].label });
      }
      s.stacks[key] = next;
    }
    s.dirty = true;

    // Vị trí nhãn số tiền (HTML) = chiếu đỉnh chồng chip lên màn hình
    const layoutTags = () => {
      const wrap = wrapRef.current;
      if (!wrap || !sceneRef.current) return;
      const w = wrap.clientWidth;
      const h = wrap.clientHeight;
      const out = [];
      for (const key of Object.keys(ZONE_SPOTS)) {
        const amount = bets[key] || 0;
        if (amount <= 0) continue;
        const spot = ZONE_SPOTS[key];
        const n = (s.stacks[key] || []).length;
        const v = new THREE.Vector3(wx(spot.x), n * (CHIP_H + 0.0015), wz(spot.y));
        v.project(s.camera);
        out.push({
          key,
          amount,
          below: spot.tag === "below",
          x: (v.x * 0.5 + 0.5) * w,
          y: (-v.y * 0.5 + 0.5) * h,
        });
      }
      setTags(out);
    };
    s.onLayout = layoutTags;
    layoutTags();
  }, [bets]);

  const canClear = phase === "betting";

  return (
    <div className="relative w-full h-full">
      <div ref={wrapRef} className="absolute inset-0" />
      {/* Nhãn số tiền trên mỗi chồng chip - chạm × để rút cược ô đó */}
      {tags.map((t) => (
        <button
          key={t.key}
          type="button"
          disabled={!canClear}
          onClick={(e) => onClear?.(t.key, e)}
          className="absolute z-10 flex items-center gap-1 rounded-full bg-black/75 border border-[#f2ca50]/70 pl-1.5 pr-1 py-px text-[10px] font-black text-[#f2ca50] shadow-lg tabular-nums whitespace-nowrap"
          style={{
            left: t.x,
            top: t.y,
            transform: t.below ? "translate(-50%, 12px)" : "translate(16px, -60%)",
          }}
          aria-label={`Hủy cược ${fmtShort(t.amount)}`}
        >
          {fmtShort(t.amount)}
          {canClear && <span className="text-white/75 text-xs leading-none">×</span>}
        </button>
      ))}
    </div>
  );
}

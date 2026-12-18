// Hình học bàn cược baccarat dùng chung cho bàn 3D (WebGL) và bản SVG dự
// phòng. Toạ độ "layout" theo viewBox 400 x 200: tâm các vòng cung nằm phía
// dealer (200, -200), người chơi ngồi ở phía y lớn.

// Bộ chip: 9 mệnh giá, chip "50%" ở giữa. Không có chip mặc định.
export const CHIP_VALUES = [
  { label: "10K", value: 10000, color: "#9ca3af", text: "#111827" },
  { label: "50K", value: 50000, color: "#dc2626", text: "#ffffff" },
  { label: "100K", value: 100000, color: "#1d4ed8", text: "#ffffff" },
  { label: "200K", value: 200000, color: "#15803d", text: "#ffffff" },
  { label: "50%", value: 0.5, isPercent: true, color: "#f59e0b", text: "#ffffff" },
  { label: "500K", value: 500000, color: "#b91c1c", text: "#ffffff" },
  { label: "1M", value: 1000000, color: "#18181b", text: "#ffffff" },
  { label: "2M", value: 2000000, color: "#7e22ce", text: "#ffffff" },
  { label: "5M", value: 5000000, color: "#ca8a04", text: "#ffffff" },
];

export const ARC_CX = 200;
export const ARC_CY = -200;
export const arcY = (r, x) => ARC_CY + Math.sqrt(r * r - (x - ARC_CX) * (x - ARC_CX));
const f = (n) => n.toFixed(1);

// Dải vành khăn giữa 2 bán kính r1 < r2, giới hạn bởi x trong [xa, xb].
export function bandPath(r1, r2, xa, xb) {
  return `M${xa},${f(arcY(r2, xa))} A${r2},${r2} 0 0 0 ${xb},${f(arcY(r2, xb))} L${xb},${f(arcY(r1, xb))} A${r1},${r1} 0 0 1 ${xa},${f(arcY(r1, xa))} Z`;
}
export function arcPath(r, xa, xb) {
  return `M${xa},${f(arcY(r, xa))} A${r},${r} 0 0 0 ${xb},${f(arcY(r, xb))}`;
}
// Ô TIGER: viên thuốc tròn ở chính giữa phía dealer.
export const TIGER_RECT = { x: 146, y: 7, w: 108, h: 34 };
export const TIGER_PATH = `M163,7 H237 A17,17 0 0 1 237,41 H163 A17,17 0 0 1 163,7 Z`;

export const ZONE_DEFS = [
  { key: "player_pair", d: bandPath(300, 386, 8, 74), fill: "#3b82f6" },
  { key: "banker_pair", d: bandPath(300, 386, 326, 392), fill: "#ef4444" },
  { key: "tie", d: bandPath(250, 288, 78, 322), fill: "#22c55e" },
  { key: "banker", d: bandPath(288, 336, 78, 322), fill: "#ef4444" },
  { key: "player", d: bandPath(336, 386, 78, 322), fill: "#3b82f6" },
  { key: "tiger", d: TIGER_PATH, fill: "#f2ca50" },
];

// Vị trí đặt chồng chip + nhãn số tiền của từng ô.
export const ZONE_SPOTS = {
  player: { x: 272, y: arcY(361, 272), tag: "right" },
  banker: { x: 272, y: arcY(312, 272), tag: "right" },
  tie: { x: 272, y: arcY(269, 272), tag: "right" },
  tiger: { x: 270, y: 24, tag: "right" },
  player_pair: { x: 41, y: 122, tag: "below" },
  banker_pair: { x: 359, y: 122, tag: "below" },
};

// Tách số tiền thành chồng chip thật (mệnh giá lớn nằm dưới), tối đa 8 chip.
const STACK_CHIPS = CHIP_VALUES.filter((c) => !c.isPercent).sort((a, b) => b.value - a.value);
export function chipStackFor(amount) {
  const out = [];
  let rest = amount;
  for (const c of STACK_CHIPS) {
    while (rest >= c.value && out.length < 8) {
      out.push(c);
      rest -= c.value;
    }
  }
  if (out.length === 0) out.push(STACK_CHIPS[STACK_CHIPS.length - 1]);
  return out;
}

export const fmtShort = (n) => {
  if (!n) return "0";
  if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + "K";
  return n.toString();
};

export const zoneLabels = (odds205) => ({
  player: { title: "PLAYER", sub: `NHÀ CON · ${odds205 ? "1.1 : 1" : "1 : 1"}`, color: "#8ec5ff" },
  banker: { title: "BANKER", sub: `NHÀ CÁI · ${odds205 ? "1.1 : 1" : "0.95 : 1"}`, color: "#ff8a8a" },
  tie: { title: "TIE · HÒA", sub: "TRẢ 8 : 1", color: "#7ee2a4" },
});

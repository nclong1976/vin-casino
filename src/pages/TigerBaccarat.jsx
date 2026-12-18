import React, { useState, useEffect, useRef, useCallback } from "react";
import { useNavigate, useLocation } from "react-router-dom";
import { AnimatePresence, motion, animate } from "framer-motion";
import { useAuth } from "@/lib/AuthContext";
import { base44 } from "@/api/base44Client";
import { getFreshUserBalance } from "@/lib/balanceSync";
import { toast } from "sonner";
import { GAME_CYCLE_SECONDS, getSyncedTimerSeconds, scheduleSecondAlignedTicker } from "@/components/GameCountdownTimer";
import WinAnimationOverlay from "@/components/casino/WinAnimationOverlay";
import { incrementGameStats } from "@/lib/casinoConfig";
import { placeTigerBaccaratBet, resolveTigerBaccaratRound, reconcileMyStaleCasinoRound } from "@/lib/supabaseDb";
import { useCasinoMaintenance, BankingDowntimeScreen } from "@/hooks/useCasinoMaintenance";
import MyBetsDrawer, { recordCasinoBet, resolveLatestCasinoBet, reconcileStalePendingBets } from "@/components/casino/MyBetsDrawer";
import BetConfirmationModal from "@/components/casino/BetConfirmationModal";
import { X, ArrowLeft, Volume2, VolumeX, MessageCircle, History, HelpCircle, BarChart3, Timer } from "lucide-react";


// Chia bài/tính điểm THẬT giờ chạy trên server (RPC resolve_tiger_baccarat_
// round trong src/lib/supabaseDb.js) - getHandScore() ở đây CHỈ còn dùng để
// hiển thị lại điểm từ dữ liệu bài server đã trả về, không quyết định tiền
// thắng nữa.
function getHandScore(cards) {
  if (!cards || cards.length === 0) return 0;
  const total = cards.reduce((sum, c) => sum + c.value, 0);
  return total % 10;
}

// Chuyển 1 lá bài server trả về ({rank,value,suit:"♥",is_red:true}) sang
// đúng hình dạng client đang render ({rank,value,suit:{symbol,isRed}}).
function transformServerCard(c) {
  return { rank: c.rank, value: c.value, suit: { symbol: c.suit, isRed: c.is_red } };
}

const fmt = (n) => (n || 0).toLocaleString("vi-VN");
const fmtShort = (n) => {
  if (!n) return "0";
  if (n >= 1000000) return (n / 1000000).toFixed(n % 1000000 === 0 ? 0 : 1) + "M";
  if (n >= 1000) return (n / 1000).toFixed(n % 1000 === 0 ? 0 : 1) + "K";
  return n.toString();
};

// Bộ chip theo mẫu giao diện live-casino: 9 mệnh giá, chip "50%" ở giữa.
// Không có chip mặc định - người chơi tự chọn (giữ nguyên nguyên tắc
// "không gợi ý mệnh giá").
const CHIP_VALUES = [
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

const EMPTY_BETS = { player: 0, banker: 0, tie: 0, tiger: 0, player_pair: 0, banker_pair: 0 };

// Chip tròn kiểu sòng bài thật: viền sọc trắng + lõi màu + viền đứt nét.
function CasinoChip({ chip, size = 44, className = "" }) {
  return (
    <span
      className={`bc-chip ${className}`}
      style={{ "--c": chip.color, width: size, height: size, color: chip.text }}
    >
      <span style={{ fontSize: Math.max(8, Math.round(size * (chip.label.length > 3 ? 0.2 : 0.24))) }}>{chip.label}</span>
    </span>
  );
}

// Lá bài tách thành component riêng + React.memo: khi 1 lá lật (đổi
// isFlipped), chỉ đúng lá đó re-render, các lá còn lại bail-out qua so
// sánh shallow props - tránh re-render toàn bàn chơi mỗi 300ms trong lúc
// chia bài tuần tự.
const PlayingCard = React.memo(function PlayingCard({ card, isFlipped, isWinner, side }) {
  const color = card?.suit?.isRed ? "text-red-600" : "text-gray-900";
  return (
    <div className={`card-container w-12 h-[4.3rem] sm:w-14 sm:h-20 ${isFlipped ? "flip" : ""} ${isWinner ? "winner" : ""}`}>
      <div className="card-flipper">
        {/* Mặt lưng lá bài */}
        <div className="card-front rounded-md bg-white p-[3px] shadow-[0_4px_10px_rgba(0,0,0,0.45)]">
          <div className={`w-full h-full rounded-[4px] ${side === "player" ? "card-back-blue" : "card-back-red"}`} />
        </div>
        {/* Mặt ngửa lá bài */}
        <div className="card-back rounded-md bg-white shadow-[0_4px_10px_rgba(0,0,0,0.45)] border border-gray-200 flex flex-col justify-between p-1">
          {card ? (
            <>
              <div className={`text-[11px] sm:text-sm font-black leading-none ${color}`}>
                {card.rank}
                <div className="text-[10px] sm:text-xs">{card.suit.symbol}</div>
              </div>
              <div className={`text-2xl sm:text-3xl self-center leading-none ${color}`}>{card.suit.symbol}</div>
              <div className={`text-[11px] sm:text-sm font-black leading-none self-end rotate-180 ${color}`}>
                {card.rank}
                <div className="text-[10px] sm:text-xs">{card.suit.symbol}</div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
});

// ===================== BÀN CƯỢC NỈ (SVG) =====================
// Mặt bàn in các ô cược theo vòng cung đồng tâm như bàn baccarat thật,
// nhìn từ ghế người chơi (tâm vòng cung nằm phía dealer). Toạ độ trong
// viewBox 400 x 200; cả mặt bàn được nghiêng phối cảnh bằng CSS.
const ARC_CX = 200;
const ARC_CY = -200;
const arcY = (r, x) => ARC_CY + Math.sqrt(r * r - (x - ARC_CX) * (x - ARC_CX));
const f = (n) => n.toFixed(1);
// Dải vành khăn giữa 2 bán kính r1 < r2, giới hạn bởi x trong [xa, xb].
function bandPath(r1, r2, xa, xb) {
  return `M${xa},${f(arcY(r2, xa))} A${r2},${r2} 0 0 0 ${xb},${f(arcY(r2, xb))} L${xb},${f(arcY(r1, xb))} A${r1},${r1} 0 0 1 ${xa},${f(arcY(r1, xa))} Z`;
}
function arcPath(r, xa, xb) {
  return `M${xa},${f(arcY(r, xa))} A${r},${r} 0 0 0 ${xb},${f(arcY(r, xb))}`;
}

// Tách số tiền thành chồng chip thật (mệnh giá lớn nằm dưới), tối đa 8 chip.
const STACK_CHIPS = CHIP_VALUES.filter((c) => !c.isPercent).sort((a, b) => b.value - a.value);
function chipStackFor(amount) {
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

function SvgChip({ chip, top }) {
  return (
    <g>
      <circle r="11" fill={chip.color} stroke="rgba(0,0,0,0.45)" strokeWidth="0.8" />
      <circle r="9.4" fill="none" stroke="#fff" strokeWidth="2.6" strokeDasharray="3.69 3.69" opacity="0.95" />
      <circle r="6.6" fill={chip.color} stroke="rgba(255,255,255,0.8)" strokeWidth="0.6" strokeDasharray="1.2 1" />
      {top && (
        <text y="1.9" textAnchor="middle" fontSize={chip.label.length > 3 ? 4.3 : 5.2} fontWeight="900" fill={chip.text}>
          {chip.label}
        </text>
      )}
    </g>
  );
}

// Vị trí đặt chồng chip + nhãn số tiền của từng ô.
const ZONE_SPOTS = {
  player: { x: 272, y: arcY(361, 272), tag: "right" },
  banker: { x: 272, y: arcY(312, 272), tag: "right" },
  tie: { x: 272, y: arcY(269, 272), tag: "right" },
  tiger: { x: 270, y: 24, tag: "right" },
  player_pair: { x: 41, y: 122, tag: "below" },
  banker_pair: { x: 359, y: 122, tag: "below" },
};

function ChipStack({ zoneKey, amount, canClear, onClear }) {
  const spot = ZONE_SPOTS[zoneKey];
  const stack = chipStackFor(amount);
  const label = fmtShort(amount);
  const tagW = 12 + label.length * 4.6 + (canClear ? 8 : 0);
  const tagX = spot.tag === "right" ? spot.x + 14 : spot.x - tagW / 2;
  const tagY = spot.tag === "right" ? spot.y - 6 : spot.y + 13;
  return (
    <g style={{ pointerEvents: "none" }}>
      <ellipse cx={spot.x + 1.5} cy={spot.y + 3} rx="13" ry="9" fill="rgba(0,0,0,0.45)" filter="url(#bc-soft)" />
      {stack.map((chip, i) => (
        <g key={`${zoneKey}-${i}-${chip.label}`} className="chip-drop">
          <g transform={`translate(${spot.x},${f(spot.y - i * 2.6)})`}>
            <SvgChip chip={chip} top={i === stack.length - 1} />
          </g>
        </g>
      ))}
      <g
        style={{ pointerEvents: canClear ? "auto" : "none", cursor: canClear ? "pointer" : "default" }}
        onClick={(e) => {
          e.stopPropagation();
          if (canClear) onClear(zoneKey, e);
        }}
      >
        <rect x={tagX} y={tagY} width={tagW} height="12" rx="6" fill="rgba(0,0,0,0.72)" stroke="rgba(242,202,80,0.7)" strokeWidth="0.6" />
        <text x={tagX + 6} y={tagY + 8.6} fontSize="8" fontWeight="900" fill="#f2ca50">{label}</text>
        {canClear && (
          <text x={tagX + tagW - 7.5} y={tagY + 8.8} fontSize="8.5" fontWeight="700" fill="rgba(255,255,255,0.75)">×</text>
        )}
      </g>
    </g>
  );
}

const FeltBetLayout = React.memo(function FeltBetLayout({ bets, winningZones, phase, odds205, onZone, onClear }) {
  const canClear = phase === "betting";
  const zones = [
    { key: "player_pair", d: bandPath(300, 386, 8, 74), fill: "#3b82f6" },
    { key: "banker_pair", d: bandPath(300, 386, 326, 392), fill: "#ef4444" },
    { key: "tie", d: bandPath(250, 288, 78, 322), fill: "#22c55e" },
    { key: "banker", d: bandPath(288, 336, 78, 322), fill: "#ef4444" },
    { key: "player", d: bandPath(336, 386, 78, 322), fill: "#3b82f6" },
  ];
  const zoneClass = (key) => `bc-zone ${winningZones.includes(key) ? "bc-zone-win" : ""} ${bets[key] > 0 ? "bc-zone-bet" : ""}`;

  return (
    <svg viewBox="0 -2 400 196" className="w-full h-auto block overflow-visible" style={{ fontFamily: "'Be Vietnam Pro', sans-serif" }}>
      <defs>
        <filter id="bc-soft" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="1.6" />
        </filter>
        <path id="bc-tie-t" d={arcPath(272, 60, 340)} />
        <path id="bc-tie-s" d={arcPath(284, 60, 340)} />
        <path id="bc-bk-t" d={arcPath(315, 60, 340)} />
        <path id="bc-bk-s" d={arcPath(330, 60, 340)} />
        <path id="bc-pl-t" d={arcPath(363, 60, 340)} />
        <path id="bc-pl-s" d={arcPath(379, 60, 340)} />
      </defs>

      {/* Các ô cược in trên nỉ */}
      {zones.map((z) => (
        <path
          key={z.key}
          d={z.d}
          className={zoneClass(z.key)}
          style={{ "--zc": z.fill }}
          onClick={() => onZone(z.key)}
        />
      ))}
      <rect
        x="146" y="7" width="108" height="34" rx="17"
        className={zoneClass("tiger")}
        style={{ "--zc": "#f2ca50" }}
        onClick={() => onZone("tiger")}
      />

      {/* Chữ in trên bàn (không bắt sự kiện để chạm xuyên xuống ô) */}
      <g style={{ pointerEvents: "none" }} className="bc-print">
        <text fontSize="15" fontWeight="900" fill="#7ee2a4" letterSpacing="2">
          <textPath href="#bc-tie-t" startOffset="50%" textAnchor="middle">TIE · HÒA</textPath>
        </text>
        <text fontSize="8" fontWeight="700" fill="#e9dcb4">
          <textPath href="#bc-tie-s" startOffset="50%" textAnchor="middle">TRẢ 8 : 1</textPath>
        </text>
        <text fontSize="19" fontWeight="900" fill="#ff8a8a" letterSpacing="3">
          <textPath href="#bc-bk-t" startOffset="50%" textAnchor="middle">BANKER</textPath>
        </text>
        <text fontSize="8" fontWeight="700" fill="#e9dcb4" letterSpacing="1">
          <textPath href="#bc-bk-s" startOffset="50%" textAnchor="middle">{`NHÀ CÁI · ${odds205 ? "1.1 : 1" : "0.95 : 1"}`}</textPath>
        </text>
        <text fontSize="21" fontWeight="900" fill="#8ec5ff" letterSpacing="3">
          <textPath href="#bc-pl-t" startOffset="50%" textAnchor="middle">PLAYER</textPath>
        </text>
        <text fontSize="8" fontWeight="700" fill="#e9dcb4" letterSpacing="1">
          <textPath href="#bc-pl-s" startOffset="50%" textAnchor="middle">{`NHÀ CON · ${odds205 ? "1.1 : 1" : "1 : 1"}`}</textPath>
        </text>

        <text x="200" y="22" textAnchor="middle" fontSize="11" fontWeight="900" fill="#f2ca50" letterSpacing="1.5">TIGER</text>
        <text x="200" y="34" textAnchor="middle" fontSize="7" fontWeight="700" fill="#e9dcb4">SUPER 6 · 40 : 1</text>

        <text x="41" y="72" textAnchor="middle" fontSize="11" fontWeight="900" fill="#8ec5ff">P PAIR</text>
        <text x="41" y="83" textAnchor="middle" fontSize="7" fontWeight="700" fill="#e9dcb4">ĐÔI CON</text>
        <text x="41" y="96" textAnchor="middle" fontSize="8" fontWeight="800" fill="#e9dcb4">11 : 1</text>
        <text x="359" y="72" textAnchor="middle" fontSize="11" fontWeight="900" fill="#ff8a8a">B PAIR</text>
        <text x="359" y="83" textAnchor="middle" fontSize="7" fontWeight="700" fill="#e9dcb4">ĐÔI CÁI</text>
        <text x="359" y="96" textAnchor="middle" fontSize="8" fontWeight="800" fill="#e9dcb4">11 : 1</text>
      </g>

      {/* Chồng chip đã đặt */}
      {Object.keys(ZONE_SPOTS).map((k) =>
        bets[k] > 0 ? <ChipStack key={k} zoneKey={k} amount={bets[k]} canClear={canClear} onClear={onClear} /> : null
      )}
    </svg>
  );
});

export default function TigerBaccarat() {
  const navigate = useNavigate();
  const location = useLocation();
  const { user } = useAuth();

  // Determine game variation & Maintenance status
  const isLongHo = location.pathname.includes("baccarat-long-ho");
  const gameSlug = isLongHo ? "baccarat-long-ho" : "tiger-baccarat";
  const gameTitle = isLongHo ? "BACCARAT LONG HỔ" : "TIGER BACCARAT";

  const { isMaintenance, maintenanceMessage, gameSettings } = useCasinoMaintenance(gameSlug);
  const odds205 = !!gameSettings?.odds205;
  const [showMyBets, setShowMyBets] = useState(false);
  const [showRules, setShowRules] = useState(false);
  const [soundOn, setSoundOn] = useState(true);
  const soundOnRef = useRef(true);
  useEffect(() => { soundOnRef.current = soundOn; }, [soundOn]);
  // Bàn cược của vòng gần nhất đã khóa thành công - dùng cho nút LẶP LẠI.
  const lastBetsRef = useRef(null);
  const minBet = Number(gameSettings?.minBet) || 10000;
  const maxBet = Number(gameSettings?.maxBet) || 500000000;

  // Ảnh nền dealer + bàn chơi (public/casino/baccarat-dealer.jpg)
  const bgImage = `${import.meta.env.BASE_URL}casino/baccarat-dealer.jpg`;

  // Balance Management
  const [balance, setBalance] = useState(() => {
    if (user?.id) {
      const fresh = getFreshUserBalance(user.id);
      if (fresh !== undefined && fresh !== 0) return fresh;
    }
    if (user?.balance !== undefined) return Number(user.balance);
    const localUserStr = localStorage.getItem("base44_local_user");
    if (localUserStr) {
      try {
        const u = JSON.parse(localUserStr);
        if (u && u.balance !== undefined) return Number(u.balance);
      } catch (e) {}
    }
    const local = localStorage.getItem("vinclub_xito_balance");
    if (local) {
      const parsed = parseInt(local);
      if (!isNaN(parsed)) return parsed;
    }
    return 0;
  });

  // Selected Chip (Trung tính, người dùng tự do chọn bất kỳ mệnh giá nào)
  // Không gợi ý mệnh giá mặc định - người chơi phải tự chọn mỗi lần
  const [selectedChipIndex, setSelectedChipIndex] = useState(null);
  // Chặn bấm ĐẶT CƯỢC liên tiếp trong lúc đang đợi xác nhận trừ tiền từ Postgres
  const [isPlacingBet, setIsPlacingBet] = useState(false);

  // Odometer Effect: "displayBalance" là giá trị đang tween trên UI, tách
  // khỏi "balance" (nguồn sự thật dùng để validate/trừ tiền) - đổi số dư
  // không còn nhảy đột ngột (jump-cut) mà chạy mượt về số mới.
  const [displayBalance, setDisplayBalance] = useState(balance);
  const displayBalanceRef = useRef(balance);
  useEffect(() => {
    const controls = animate(displayBalanceRef.current, balance, {
      duration: 0.6,
      ease: [0.16, 1, 0.3, 1], // easeOutExpo - chạy nhanh rồi hãm mượt về đích
      onUpdate: (v) => {
        displayBalanceRef.current = v;
        setDisplayBalance(Math.round(v));
      },
    });
    return () => controls.stop();
  }, [balance]);

  // Floating Indicator: danh sách "-500K" đang bay lên cạnh số dư, mỗi item
  // tự dọn dẹp sau 550ms (dài hơn animation 500ms 1 chút để chắc chắn đã
  // fade hết trước khi bị gỡ khỏi DOM).
  const [floatingDeltas, setFloatingDeltas] = useState([]);
  const floatingIdRef = useRef(0);
  const pushFloatingDelta = useCallback((amount) => {
    const id = ++floatingIdRef.current;
    setFloatingDeltas((prev) => [...prev, { id, amount }]);
    setTimeout(() => {
      setFloatingDeltas((prev) => prev.filter((d) => d.id !== id));
    }, 550);
  }, []);

  // Placed Bets per zone - Cho phép cược nhiều ô đồng thời không giới hạn
  const [bets, setBets] = useState({
    player: 0,
    banker: 0,
    tie: 0,
    tiger: 0,
    player_pair: 0,
    banker_pair: 0,
  });

  // Game Phases: 'betting' -> 'waiting_timer' -> 'dealing' -> 'result'
  const [phase, setPhase] = useState("betting");
  const [timerSeconds, setTimerSeconds] = useState(() => getSyncedTimerSeconds());
  const [showConfirmModal, setShowConfirmModal] = useState(false);

  // Card Deal State
  const [playerCards, setPlayerCards] = useState([]);
  const [bankerCards, setBankerCards] = useState([]);
  const [flippedCards, setFlippedCards] = useState({ player: [], banker: [] });

  // Outcome
  const [winningZones, setWinningZones] = useState([]);
  const [winPayout, setWinPayout] = useState(0);
  const [winSummary, setWinSummary] = useState([]);
  const [showWinModal, setShowWinModal] = useState(false);
  const [prevBalance, setPrevBalance] = useState(0);

  // Audio Context
  const audioCtxRef = useRef(null);
  // Id vé (từ recordCasinoBet) của vòng cược đang "pending" - cầu nối giữa
  // executeGameRound() (ghi sổ) và triggerDealAndReveal() (quyết toán),
  // dùng để resolveLatestCasinoBet() khớp ĐÚNG vé thay vì đoán "vé mới nhất".
  const pendingBetIdRef = useRef(null);
  // Id vòng cược server (từ placeTigerBaccaratBet) - cầu nối giữa
  // executeGameRound() (đăng ký + trừ tiền cược trên server) và
  // triggerDealAndReveal() (chia bài + quyết toán qua resolve_tiger_
  // baccarat_round, đọc lại ĐÚNG số tiền đã đăng ký cho round này).
  const pendingRoundIdRef = useRef(null);

  // Tự động hoàn tiền 1 vòng cược THẬT của CHÍNH mình bị kẹt lại quá lâu từ
  // phiên trước (đóng tab/tải lại trang trước khi vòng cược kịp mở bài) -
  // đọc số tiền đã cược từ server (casino_rounds), không tin dữ liệu
  // localStorage. Chạy đúng 1 lần khi có user.
  useEffect(() => {
    if (user?.id) {
      reconcileMyStaleCasinoRound(gameSlug).then((res) => {
        if (res?.refunded) {
          toast.info(`Đã hoàn ${fmt(res.amount)} VNĐ từ vòng cược trước bị bỏ dở.`);
          window.dispatchEvent(new CustomEvent("vinclub:balance_updated"));
        }
      });
      reconcileStalePendingBets(gameSlug);
    }
  }, [user?.id, gameSlug]);

  // Sync user balance with app-wide events & localStorage
  useEffect(() => {
    const handleSync = () => {
      if (user?.id) {
        const fresh = getFreshUserBalance(user.id);
        if (fresh !== undefined) {
          setBalance(fresh);
          return;
        }
      }
      const localUserStr = localStorage.getItem("base44_local_user");
      if (localUserStr) {
        try {
          const u = JSON.parse(localUserStr);
          if (u && u.balance !== undefined) {
            setBalance(Number(u.balance));
            return;
          }
        } catch (e) {}
      }
      if (user?.balance !== undefined) {
        setBalance(Number(user.balance));
      }
    };

    handleSync();
    window.addEventListener("vinclub:balance_updated", handleSync);
    window.addEventListener("storage", handleSync);

    return () => {
      window.removeEventListener("vinclub:balance_updated", handleSync);
      window.removeEventListener("storage", handleSync);
    };
  }, [user]);

  // Nhận DELTA (số tiền cộng/trừ) thay vì số dư tuyệt đối - cập nhật hiển
  // thị ngay lập tức (optimistic) rồi ghi delta xuống qua adjustUserBalance
  // (RPC nguyên tử trên Postgres) thay vì tính sẵn "số dư mới" ở client rồi
  // ghi đè tuyệt đối, để tránh 2 thao tác gần như đồng thời (vd. 2 tab cùng
  // tài khoản) ghi đè mất tiền của nhau.
  // Đồng bộ lại state/cache cục bộ từ số dư THẬT server vừa trả về (sau khi
  // resolve_tiger_baccarat_round đã cộng tiền thắng nguyên tử) - KHÔNG được
  // gọi updateGlobalBalance()/adjustUserBalance() ở đây vì sẽ gọi thêm 1
  // lần increment_user_balance nữa, cộng trùng đúng số tiền vừa thắng.
  const syncBalanceFromServer = useCallback((newBalance) => {
    const numBalance = Math.max(0, Number(newBalance) || 0);
    setBalance(numBalance);
    localStorage.setItem("vinclub_xito_balance", String(numBalance));
    try {
      const localUserStr = localStorage.getItem('base44_local_user');
      if (localUserStr) {
        const localUser = JSON.parse(localUserStr);
        localUser.balance = numBalance;
        localStorage.setItem('base44_local_user', JSON.stringify(localUser));
      }
    } catch (e) {}
    window.dispatchEvent(new CustomEvent("vinclub:balance_updated"));
  }, []);

  // Sync timer with real-time epoch every second
  useEffect(() => {
    const stop = scheduleSecondAlignedTicker(() => {
      const synced = getSyncedTimerSeconds();
      setTimerSeconds(synced);

      // When real-time cycle hits 00:00 and user has locked bet → deal cards
      if (synced === 0 && phase === "waiting_timer") {
        triggerDealAndReveal();
      }
    });
    return stop;
  }, [phase]); // eslint-disable-line react-hooks/exhaustive-deps

  const initAudio = () => {
    if (!audioCtxRef.current) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (AudioCtx) audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current && audioCtxRef.current.state === "suspended") {
      audioCtxRef.current.resume();
    }
  };

  const playChipSound = () => {
    if (!audioCtxRef.current || !soundOnRef.current) return;
    try {
      const ctx = audioCtxRef.current;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.setValueAtTime(1200, ctx.currentTime);
      osc.frequency.exponentialRampToValueAtTime(400, ctx.currentTime + 0.08);
      gain.gain.setValueAtTime(0.1, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.08);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.08);
    } catch (e) {}
  };

  // Dùng chung cho cả nút chip (kiểm tra đủ tiền để disable) lẫn lúc đặt
  // cược thật (getCurrentChipAmount) - tránh lệch công thức % giữa 2 nơi.
  const computeChipAmount = useCallback((chipConfig) => {
    if (!chipConfig) return 0;
    if (chipConfig.isPercent) {
      return Math.max(10000, Math.floor(balance * chipConfig.value));
    }
    return chipConfig.value;
  }, [balance]);

  const getCurrentChipAmount = () => {
    if (selectedChipIndex === null) return 0;
    return computeChipAmount(CHIP_VALUES[selectedChipIndex]);
  };

  // Đặt cược: chọn chip -> chạm vào ô cược để đặt chip đó lên ô
  //
  // CHỈ cập nhật bàn cược cục bộ (chưa chạm tới tiền thật) - tiền thật chỉ
  // bị trừ MỘT LẦN DUY NHẤT, nguyên tử, khi bấm "XÁC NHẬN" cuối cùng (xem
  // executeGameRound() dưới, gọi RPC place_tiger_baccarat_bet). Trước đây
  // MỖI lần bấm đặt cược đều gọi thẳng 1 RPC trừ tiền thật ngay, và
  // resolve_tiger_baccarat_round() sau đó lại nhận số tiền cược trực tiếp từ
  // client mà không hề đối chiếu với số tiền THẬT đã trừ - ai đó gọi thẳng
  // RPC resolve qua devtools với số cược khống có thể tự thắng mà không mất
  // 1 đồng cược thật nào.
  const placeChipOnZone = (zoneKey) => {
    if (phase !== "betting" || isPlacingBet) return;

    if (user?.is_locked) {
      toast.error("Tài khoản của bạn đang bị tạm khóa. Vui lòng liên hệ CSKH để được hỗ trợ.");
      return;
    }
    if (selectedChipIndex === null) {
      toast.warning("Vui lòng chọn mệnh giá chip trước khi đặt cược!");
      return;
    }

    initAudio();

    const amount = getCurrentChipAmount();
    if (amount <= 0) return;
    if (amount > balance) {
      toast.error("Số dư ví không đủ để đặt chip này!");
      return;
    }

    playChipSound();
    setBalance((prev) => Math.max(0, prev - amount));
    pushFloatingDelta(amount);
    setBets((prev) => ({ ...prev, [zoneKey]: (prev[zoneKey] || 0) + amount }));
  };

  // LẶP LẠI: đặt lại đúng bàn cược của vòng gần nhất (CỤC BỘ, giống đặt
  // chip thường - tiền thật chỉ trừ khi XÁC NHẬN).
  const handleRebet = () => {
    if (phase !== "betting" || isPlacingBet) return;
    const last = lastBetsRef.current;
    const lastTotal = last ? Object.values(last).reduce((a, b) => a + b, 0) : 0;
    if (!last || lastTotal <= 0) {
      toast.warning("Chưa có ván cược trước để lặp lại!");
      return;
    }
    if (lastTotal > balance) {
      toast.error("Số dư ví không đủ để lặp lại cược ván trước!");
      return;
    }
    initAudio();
    playChipSound();
    setBalance((prev) => Math.max(0, prev - lastTotal));
    pushFloatingDelta(lastTotal);
    setBets((prev) => {
      const updated = { ...prev };
      for (const [k, v] of Object.entries(last)) updated[k] = (updated[k] || 0) + v;
      return updated;
    });
  };

  // Hủy cược ô cụ thể - chỉ chỉnh bàn cược + số dư hiển thị CỤC BỘ, chưa có
  // gì thật sự bị trừ trên Postgres ở bước này (xem executeGameRound).
  const handleClearSingleZone = (zoneKey, e) => {
    if (e) e.stopPropagation();
    if (phase !== "betting") return;
    const currentZoneBet = bets[zoneKey] || 0;
    if (currentZoneBet <= 0) return;

    initAudio();
    setBalance((prev) => prev + currentZoneBet);

    setBets((prev) => ({
      ...prev,
      [zoneKey]: 0,
    }));
    toast.info(`Đã hủy cược ô (${fmt(currentZoneBet)} VNĐ)`);
  };

  // Nhân đôi tất cả các ô đã cược (x2) - CỤC BỘ, xem ghi chú ở trên
  const handleDoubleAllBets = () => {
    if (phase !== "betting") return;
    const totalCurrentBets = Object.values(bets).reduce((a, b) => a + b, 0);
    if (totalCurrentBets <= 0) {
      toast.warning("Vui lòng đặt cược trước khi nhân đôi!");
      return;
    }
    if (totalCurrentBets > balance) {
      toast.error("Số dư ví không đủ để nhân đôi toàn bộ cược!");
      return;
    }

    initAudio();
    playChipSound();

    setBalance((prev) => Math.max(0, prev - totalCurrentBets));

    setBets((prev) => {
      const doubled = {};
      for (const [k, v] of Object.entries(prev)) {
        doubled[k] = v * 2;
      }
      return doubled;
    });
    toast.success("Đã nhân đôi tất cả các ô cược!");
  };

  const handleCancelBets = () => {
    initAudio();
    if (phase !== "betting") return;
    const totalCurrentBets = Object.values(bets).reduce((a, b) => a + b, 0);
    if (totalCurrentBets <= 0) return;

    // Hoàn trả toàn bộ số tiền cược đang đặt trên bàn về ví (CỤC BỘ)
    setBalance((prev) => prev + totalCurrentBets);

    setBets({ ...EMPTY_BETS });
    toast.info(`Đã hủy toàn bộ cược và hoàn lại ${fmt(totalCurrentBets)} VNĐ về ví!`);
  };

  // Open Bet Confirmation Modal when user taps XÁC NHẬN
  const handleConfirmBets = () => {
    initAudio();

    if (user?.is_locked) {
      toast.error("Tài khoản của bạn đang bị tạm khóa. Vui lòng liên hệ CSKH để được hỗ trợ.");
      return;
    }

    const totalBet = Object.values(bets).reduce((a, b) => a + b, 0);

    if (totalBet === 0) {
      toast.warning("Vui lòng chọn chip và đặt vào ít nhất 1 ô cược!");
      return;
    }

    setShowConfirmModal(true);
  };

  // Executed when user agrees on the confirmation modal - đây là điểm DUY
  // NHẤT tiền cược thật sự bị trừ: gọi RPC place_tiger_baccarat_bet đăng ký
  // + trừ tiền nguyên tử cho ĐÚNG các ô/số tiền đang hiển thị, nhận về
  // round_id để resolve sau này đọc lại đúng số tiền đã đăng ký (không còn
  // nhận bets trực tiếp từ client nữa).
  const executeGameRound = async () => {
    setShowConfirmModal(false);
    const totalBet = Object.values(bets).reduce((a, b) => a + b, 0);

    setIsPlacingBet(true);
    const roundId = await placeTigerBaccaratBet(gameSlug, bets);
    setIsPlacingBet(false);

    if (!roundId) {
      // Hoàn tác số dư đã trừ cục bộ lúc đặt từng ô - chưa có gì thật sự bị
      // trừ trên Postgres nên chỉ cần khôi phục hiển thị, giữ nguyên bàn
      // cược để người chơi có thể bấm "XÁC NHẬN" thử lại.
      setBalance((prev) => prev + totalBet);
      toast.error("Không thể đặt cược lúc này (số dư không đủ hoặc tài khoản bị khoá), vui lòng thử lại!");
      return;
    }
    pendingRoundIdRef.current = roundId;
    lastBetsRef.current = { ...bets };

    if (user?.id) {
      base44.entities.WalletTransaction.create({
        user_id: user.id,
        type: "withdrawal",
        amount: totalBet,
        note: `Đặt cược ${gameTitle}`,
        category: "Cược Casino",
        status: "approved",
      }).catch(() => null);
    }

    // Record bet in local ledger - giữ lại id để resolveLatestCasinoBet()
    // sau này khớp ĐÚNG vé này, không phải "vé pending mới nhất" (xem
    // ghi chú trong resolveLatestCasinoBet ở MyBetsDrawer.jsx).
    pendingBetIdRef.current = recordCasinoBet(gameSlug, gameTitle, bets, totalBet);

    // Set phase to waiting_timer. Game will deal and calculate results when timer reaches 00:00!
    setPhase("waiting_timer");
    toast.success("Đã khóa cược thành công! Đang chờ đồng hồ về 00:00 để lật bài & mở kết quả.");
  };

  // Called when timer reaches 00:00 (or user clicks skip to 00:00)
  //
  // Chia bài + tính điểm + tính tiền thắng giờ chạy HOÀN TOÀN trên server
  // qua RPC resolve_tiger_baccarat_round (xem migration create_tiger_
  // baccarat_resolve_rpc + casino_secure_config). Trước đây toàn bộ logic
  // này chạy ở đây (client), đọc cấu hình ép kết quả/tỷ lệ 1.1x từ
  // localStorage của CHÍNH trình duyệt người chơi - người chơi có thể tự
  // sửa localStorage qua devtools để ép thắng 40:1 mọi ván rồi tự cộng tiền
  // vào ví qua RPC increment_user_balance với số tiền tự tính, vì server
  // không có gì xác thực ván bài có thật hay không. Giờ client chỉ gửi số
  // tiền cược theo từng ô, nhận về kết quả ĐÃ CHỐT (bài + điểm + tiền
  // thắng đã cộng nguyên tử) để hiển thị hiệu ứng - không tự tính gì ảnh
  // hưởng tới tiền thật nữa.
  const triggerDealAndReveal = async () => {
    setPhase("dealing");
    setShowWinModal(false);
    setFlippedCards({ player: [], banker: [] });

    const gameSlug = location.pathname.includes("long-ho") ? "baccarat-long-ho" : "tiger-baccarat";
    const roundBets = { ...bets };

    const result = await resolveTigerBaccaratRound(pendingRoundIdRef.current);
    pendingRoundIdRef.current = null;

    if (!result) {
      toast.error("Không thể chốt ván bài (lỗi kết nối máy chủ). Vui lòng liên hệ CSKH nếu số dư không đúng.");
      setPhase("betting");
      return;
    }

    const pHand = (result.player_hand || []).map(transformServerCard);
    const bHand = (result.banker_hand || []).map(transformServerCard);

    setPlayerCards(pHand);
    setBankerCards(bHand);

    // Staggered card flip animation - thuần hiệu ứng hiển thị, không ảnh
    // hưởng gì tới kết quả (đã chốt xong từ server ở trên).
    const flipDelay = 300;
    pHand.forEach((_, idx) => {
      setTimeout(() => {
        setFlippedCards((prev) => ({ ...prev, player: [...prev.player, idx] }));
      }, (idx + 1) * flipDelay);
    });

    bHand.forEach((_, idx) => {
      setTimeout(() => {
        setFlippedCards((prev) => ({ ...prev, banker: [...prev.banker, idx] }));
      }, (pHand.length + idx + 1) * flipDelay);
    });

    // Reveal result after all flips
    const totalFlipTime = (pHand.length + bHand.length + 1) * flipDelay + 300;
    setTimeout(() => {
      setPhase("revealed");

      const winners = result.winning_zones || [];
      const winsList = result.win_summary || [];
      const totalPayout = Number(result.total_payout) || 0;
      const pScore = result.player_score;
      const bScore = result.banker_score;

      setWinningZones(winners);
      setWinPayout(totalPayout);
      setWinSummary(winsList);

      // Resolve pending bet in ledger - khớp đúng vé vừa đặt qua id, không
      // đoán theo "vé pending mới nhất" như trước đây.
      resolveLatestCasinoBet(
        gameSlug,
        totalPayout,
        winsList.join(" | ") || `Player (${pScore}) vs Banker (${bScore})`,
        pendingBetIdRef.current
      );
      pendingBetIdRef.current = null;

      // Increment game revenue stats in admin
      const roundTotalBet = Object.values(roundBets).reduce((a, b) => a + b, 0);
      incrementGameStats(gameSlug, roundTotalBet, totalPayout);

      const currentBal = (() => {
        const local = localStorage.getItem("vinclub_xito_balance");
        return local ? parseInt(local) : balance;
      })();

      if (totalPayout > 0) {
        setPrevBalance(currentBal);
        // Server ĐÃ cộng tiền thắng nguyên tử trong RPC ở trên - chỉ đồng bộ
        // lại hiển thị từ số dư thật server trả về, không cộng thêm lần nữa.
        syncBalanceFromServer(result.balance);
        setShowWinModal(true);

        if (user?.id) {
          base44.entities.WalletTransaction.create({
            user_id: user.id,
            type: "deposit",
            amount: totalPayout,
            note: `Thắng ${gameTitle}`,
            category: "Thắng Casino",
            status: "approved",
          }).catch(() => null);
        }
      } else {
        toast.error(`Kết quả: Player (${pScore}) - Banker (${bScore}). Chúc bạn may mắn ván sau!`);
      }

      // Auto-reset to next betting round after 1 second
      setTimeout(() => {
        setShowWinModal(false);
        setPhase("betting");
        setPlayerCards([]);
        setBankerCards([]);
        setFlippedCards({ player: [], banker: [] });
        setBets({ player: 0, banker: 0, tie: 0, tiger: 0, player_pair: 0, banker_pair: 0 });
        setWinningZones([]);
      }, 1000);
    }, totalFlipTime);
  };

  const handleNextRound = () => {
    initAudio();
    setShowWinModal(false);
    setPhase("betting");
    setPlayerCards([]);
    setBankerCards([]);
    setFlippedCards({ player: [], banker: [] });
    setBets({
      player: 0,
      banker: 0,
      tie: 0,
      tiger: 0,
      player_pair: 0,
      banker_pair: 0,
    });
    setWinningZones([]);
  };

  const totalPlacedBet = Object.values(bets).reduce((a, b) => a + b, 0);
  const pScore = getHandScore(playerCards);
  const bScore = getHandScore(bankerCards);

  const flippedPlayer = playerCards.filter((_, i) => flippedCards.player.includes(i));
  const flippedBanker = bankerCards.filter((_, i) => flippedCards.banker.includes(i));
  const showPScore = flippedPlayer.length > 0;
  const showBScore = flippedBanker.length > 0;
  const roundId = Math.floor(Date.now() / 1000 / GAME_CYCLE_SECONDS) % 1000000;
  const timerLabel = timerSeconds >= 60
    ? `${Math.floor(timerSeconds / 60)}:${String(timerSeconds % 60).padStart(2, "0")}`
    : `${timerSeconds}s`;
  const phaseLabel = phase === "betting"
    ? { vi: "Thời gian cược", en: "Betting Time" }
    : phase === "waiting_timer"
    ? { vi: "Đã khóa cược", en: "Dealing in" }
    : { vi: "Đang chia bài", en: "Dealing" };

  const iconBtn =
    "w-9 h-9 sm:w-10 sm:h-10 rounded-xl bg-[#1b2333]/85 border border-white/10 flex items-center justify-center text-white/90 backdrop-blur-md active:scale-95 transition-transform cursor-pointer";

  return (
    <div className="bg-[#0b1120] text-white min-h-screen w-full overflow-x-hidden flex flex-col font-['Be_Vietnam_Pro',sans-serif]">
      <style>{`
        .card-container { perspective: 1000px; }
        .card-flipper {
          position: relative; width: 100%; height: 100%;
          transition: transform 0.6s cubic-bezier(0.22, 1, 0.36, 1);
          transform-style: preserve-3d;
        }
        .card-container.flip .card-flipper { transform: rotateY(180deg); }
        .card-front, .card-back {
          position: absolute; width: 100%; height: 100%;
          backface-visibility: hidden; -webkit-backface-visibility: hidden;
        }
        .card-back { transform: rotateY(180deg); }
        /* Highlight kết quả: đặt scale/glow lên .card-container (không phải
           .card-flipper) để không xung đột với rotateY(180deg) khi lật bài. */
        .card-container.winner {
          transform: scale(1.08);
          filter: drop-shadow(0 0 10px rgba(242,202,80,0.9));
          transition: transform 0.35s ease-out, filter 0.35s ease-out;
        }
        .card-back-red {
          background-color: #e8828f;
          background-image: repeating-linear-gradient(45deg, rgba(255,255,255,0.35) 0 2px, transparent 2px 6px),
            repeating-linear-gradient(-45deg, rgba(255,255,255,0.35) 0 2px, transparent 2px 6px);
          border: 1px solid #c2414f;
        }
        .card-back-blue {
          background-color: #6b93d6;
          background-image: repeating-linear-gradient(45deg, rgba(255,255,255,0.35) 0 2px, transparent 2px 6px),
            repeating-linear-gradient(-45deg, rgba(255,255,255,0.35) 0 2px, transparent 2px 6px);
          border: 1px solid #2f5fb3;
        }
        .bc-chip {
          position: relative; border-radius: 9999px; flex-shrink: 0;
          display: inline-flex; align-items: center; justify-content: center;
          background: repeating-conic-gradient(from 0deg, #ffffff 0deg 12deg, var(--c) 12deg 45deg);
          box-shadow: inset 0 0 0 2px rgba(0,0,0,0.25), 0 3px 6px rgba(0,0,0,0.55);
        }
        .bc-chip > span {
          width: 70%; height: 70%; border-radius: 9999px;
          background: radial-gradient(circle at 35% 30%, rgba(255,255,255,0.25), transparent 60%), var(--c);
          border: 2px dashed rgba(255,255,255,0.75);
          display: flex; align-items: center; justify-content: center;
          font-weight: 900; letter-spacing: -0.02em; line-height: 1;
          text-shadow: 0 1px 2px rgba(0,0,0,0.5);
        }
        .felt {
          position: relative;
          background:
            radial-gradient(130% 70% at 50% 0%, rgba(255,255,255,0.10), transparent 60%),
            radial-gradient(120% 100% at 50% 30%, #1b7a49 0%, #11603a 45%, #0a4127 100%);
        }
        .felt::after {
          content: ""; position: absolute; inset: 0; pointer-events: none; opacity: 0.35; mix-blend-mode: overlay;
          background-image: url("data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg' width='160' height='160'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(%23n)'/></svg>");
        }
        .felt-print-line { border-color: rgba(233,220,180,0.55); }
        .felt-label { background: #15683f; border-radius: 4px; }
        .bet-plane {
          transform: perspective(620px) rotateX(26deg) scale(1.06);
          transform-origin: 50% 100%;
        }
        .bc-zone {
          fill: var(--zc); fill-opacity: 0.13;
          stroke: #e9dcb4; stroke-opacity: 0.75; stroke-width: 1.4;
          cursor: pointer; transition: fill-opacity 0.2s;
        }
        .bc-zone:hover { fill-opacity: 0.22; }
        .bc-zone:active { fill-opacity: 0.32; }
        .bc-zone-bet { fill-opacity: 0.2; }
        .bc-zone-win { animation: bc-win 0.7s ease-in-out infinite alternate; stroke: #f2ca50; stroke-opacity: 1; stroke-width: 2.4; }
        @keyframes bc-win { from { fill-opacity: 0.15; } to { fill-opacity: 0.55; } }
        .bc-print text { paint-order: stroke; stroke: rgba(0,0,0,0.25); stroke-width: 0.6px; }
        .chip-drop { animation: chip-drop 0.32s cubic-bezier(0.2, 1.4, 0.4, 1) both; }
        @keyframes chip-drop {
          from { transform: translateY(-34px) scale(1.25); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        .chip-drop { transform-box: fill-box; transform-origin: center; }
        .leather-rail {
          background:
            radial-gradient(120% 140% at 50% -20%, rgba(255,255,255,0.18), transparent 45%),
            linear-gradient(180deg, #5a3520 0%, #3a2112 45%, #24140a 100%);
          box-shadow: inset 0 2px 0 rgba(255,255,255,0.15), inset 0 -6px 12px rgba(0,0,0,0.6), 0 -6px 14px rgba(0,0,0,0.5);
        }
        .chip-tray {
          background: linear-gradient(180deg, #140b05, #2a170b);
          box-shadow: inset 0 4px 8px rgba(0,0,0,0.85), inset 0 -1px 0 rgba(255,255,255,0.08);
        }
      `}</style>

      <main className="relative w-full max-w-lg mx-auto min-h-screen flex flex-col select-none bg-[#0b1120] shadow-2xl">
        {/* ===== Khu vực Dealer + Bàn bài ===== */}
        <section className="relative w-full">
          {/* Cảnh dealer: khung giữ đúng tỉ lệ ảnh, header + đồng hồ đè lên trên */}
          <div
            className="relative w-full aspect-[756/570] bg-cover bg-top"
            style={{ backgroundImage: `url("${bgImage}")` }}
          >
            <div className="absolute inset-0 bg-gradient-to-b from-black/60 via-transparent to-transparent pointer-events-none" />
            <div className="absolute inset-0">
            {/* Header */}
            <header className="relative z-10 flex items-start justify-between gap-2 px-3 pt-[calc(0.75rem+env(safe-area-inset-top))]">
              <div className="flex items-start gap-2 min-w-0">
                <button onClick={() => navigate(-1)} title="Quay lại" className="mt-0.5 p-1 text-white active:scale-95 cursor-pointer shrink-0">
                  <ArrowLeft className="w-6 h-6" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <h1 className="text-lg sm:text-2xl font-black tracking-wide truncate drop-shadow">
                      {isLongHo ? "BACCARAT LONG HỔ" : "BACCARAT"}
                    </h1>
                    <span className="rounded-md bg-gradient-to-b from-[#f7d774] to-[#d4a017] px-1.5 py-0.5 text-[10px] sm:text-xs font-black text-[#3c2f00] shadow">
                      LIVE
                    </span>
                  </div>
                  <div className="text-[11px] sm:text-sm text-white/85 leading-snug drop-shadow">
                    <div>Min {fmtShort(minBet)} - Max {fmtShort(maxBet)}</div>
                    <div>Dealer: Linh</div>
                    <div>Round ID: #{roundId}</div>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1.5 shrink-0">
                <button className={iconBtn} title={soundOn ? "Tắt âm thanh" : "Bật âm thanh"} onClick={() => setSoundOn((v) => !v)}>
                  {soundOn ? <Volume2 className="w-[18px] h-[18px]" /> : <VolumeX className="w-[18px] h-[18px]" />}
                </button>
                <button className={iconBtn} title="Hỗ trợ trực tuyến" onClick={() => navigate("/support")}>
                  <MessageCircle className="w-[18px] h-[18px]" />
                </button>
                <button className={iconBtn} title="Lịch sử cược" onClick={() => setShowMyBets(true)}>
                  <History className="w-[18px] h-[18px]" />
                </button>
                <button className={iconBtn} title="Luật chơi" onClick={() => setShowRules(true)}>
                  <HelpCircle className="w-[18px] h-[18px]" />
                </button>
              </div>
            </header>

            {/* Thời gian cược */}
            <div className="relative z-10 px-3 mt-3">
              <div className="inline-flex items-center gap-2.5 rounded-full border border-[#d4af37]/80 bg-black/70 backdrop-blur-md pl-2.5 pr-5 py-1.5 shadow-[0_0_14px_rgba(212,175,55,0.3)]">
                <Timer className={`w-7 h-7 ${timerSeconds <= 10 ? "text-red-400 animate-pulse" : "text-[#f2ca50]"}`} />
                <div className="leading-tight">
                  <div className="text-sm font-bold text-white">{phaseLabel.vi}</div>
                  <div className="text-xs text-[#f2ca50]">
                    {phaseLabel.en}: <span className={`font-black tabular-nums ${timerSeconds <= 10 ? "text-red-400" : ""}`}>{timerLabel}</span>
                  </div>
                </div>
              </div>
            </div>
            </div>
          </div>

          {/* ===== Mặt bàn nỉ liền khối: ô bài + ô cược + thanh tựa da ===== */}
          <div className="relative z-10 -mt-6">
            {/* Viền gỗ/vàng mép bàn phía dealer */}
            <div className="h-2 rounded-t-[50%_14px] bg-gradient-to-b from-[#e3c06a] via-[#b8892c] to-[#7a5a1c] shadow-[0_-6px_16px_rgba(0,0,0,0.55)]" />
            <div className="felt pt-3">
              {/* Ô đặt bài in trên nỉ */}
              <div className="relative z-10 px-4 grid grid-cols-2 gap-3">
                {[
                  { side: "player", label: "PLAYER", color: "text-[#8ec5ff]", cards: playerCards, flipped: flippedCards.player, show: showPScore, score: getHandScore(flippedPlayer), badge: "bg-[#1d4ed8] border-[#93c5fd]" },
                  { side: "banker", label: "BANKER", color: "text-[#ff8a8a]", cards: bankerCards, flipped: flippedCards.banker, show: showBScore, score: getHandScore(flippedBanker), badge: "bg-[#b91c1c] border-[#fca5a5]" },
                ].map((h) => (
                  <div key={h.side} className="relative rounded-xl border-2 border-dashed felt-print-line px-2 pt-5 pb-2 flex flex-col items-center">
                    <span className={`absolute -top-2.5 left-1/2 -translate-x-1/2 px-2 felt-label font-black tracking-[0.25em] text-xs sm:text-sm ${h.color}`}>
                      {h.label}
                    </span>
                    <div className="flex gap-1 min-h-[4.3rem] sm:min-h-20">
                      {(h.cards.length > 0 ? h.cards : [null, null]).map((card, idx) => (
                        <PlayingCard
                          key={idx}
                          card={card}
                          side={h.side}
                          isFlipped={h.flipped.includes(idx)}
                          isWinner={phase === "revealed" && winningZones.includes(h.side)}
                        />
                      ))}
                    </div>
                    <span
                      className={`absolute -bottom-3 right-2 min-w-[30px] h-7 px-1.5 rounded-md flex items-center justify-center text-base font-black border shadow-lg transition-opacity ${h.badge} ${h.show ? "opacity-100" : "opacity-0"}`}
                    >
                      {h.score}
                    </span>
                  </div>
                ))}
              </div>

              <div className="relative z-10 h-6 flex items-center justify-center">
                {phase === "revealed" && (
                  <span className="text-xs font-black text-[#f2ca50] drop-shadow">
                    {pScore > bScore ? "PLAYER THẮNG" : bScore > pScore ? "BANKER THẮNG" : "HÒA"} • {pScore} - {bScore}
                  </span>
                )}
                {phase === "waiting_timer" && (
                  <span className="text-[11px] font-bold text-amber-200">Đã khóa cược! Bài sẽ lật khi đồng hồ về 00:00</span>
                )}
                {phase === "betting" && selectedChipIndex === null && (
                  <span className="text-[11px] font-semibold text-[#e9dcb4]/80">Chọn chip trong khay rồi chạm lên ô cược</span>
                )}
              </div>

              {/* Mặt cược nghiêng phối cảnh theo góc nhìn người ngồi */}
              <div className="relative z-10 px-1 pb-1 -mt-[11%]">
                <div className="bet-plane">
                  <FeltBetLayout
                    bets={bets}
                    winningZones={winningZones}
                    phase={phase}
                    odds205={odds205}
                    onZone={placeChipOnZone}
                    onClear={handleClearSingleZone}
                  />
                </div>
              </div>
            </div>

            {/* Thanh tựa tay bọc da + khay chip */}
            <div className="leather-rail relative rounded-t-[28px] -mt-3 pt-3 pb-3 px-2">
              <div className="absolute inset-x-6 top-1 h-px bg-[#e3c06a]/50" />
              <div className="chip-tray rounded-full px-2 py-1.5 flex items-center gap-1.5 overflow-x-auto no-scrollbar">
                {CHIP_VALUES.map((chip, idx) => {
                  const isSelected = selectedChipIndex === idx;
                  const insufficient = computeChipAmount(chip) > balance;
                  return (
                    <button
                      key={chip.label}
                      disabled={insufficient || isPlacingBet}
                      onClick={() => {
                        initAudio();
                        setSelectedChipIndex(isSelected ? null : idx);
                      }}
                      className={`shrink-0 rounded-full transition-all duration-200 ${
                        insufficient
                          ? "opacity-30 grayscale cursor-not-allowed"
                          : isSelected
                          ? "-translate-y-2 scale-110 shadow-[0_0_16px_4px_rgba(242,202,80,0.75)] cursor-pointer"
                          : "hover:-translate-y-1 cursor-pointer"
                      }`}
                    >
                      <CasinoChip chip={chip} size={40} />
                    </button>
                  );
                })}
              </div>
            </div>
          </div>
        </section>

        {/* ===== Nút thao tác ===== */}
        <section className="relative flex-1 bg-gradient-to-b from-[#1a0f07] to-[#0b1120] px-3 pt-3 pb-3">
          <div className="grid grid-cols-4 gap-2">
            <button
              onClick={handleCancelBets}
              disabled={phase !== "betting" || totalPlacedBet === 0}
              className="rounded-xl bg-[#1b2333] border border-white/10 py-2.5 leading-tight active:scale-95 transition-transform disabled:opacity-40 cursor-pointer"
            >
              <div className="text-sm sm:text-base font-black whitespace-nowrap">HỦY</div>
              <div className="text-[10px] text-white/60 tracking-wider">CLEAR</div>
            </button>
            <button
              onClick={handleRebet}
              disabled={phase !== "betting" || isPlacingBet}
              className="rounded-xl bg-[#1b2333] border border-white/10 py-2.5 leading-tight active:scale-95 transition-transform disabled:opacity-40 cursor-pointer"
            >
              <div className="text-sm sm:text-base font-black whitespace-nowrap">LẶP LẠI</div>
              <div className="text-[10px] text-white/60 tracking-wider">REBET</div>
            </button>
            <button
              onClick={handleDoubleAllBets}
              disabled={phase !== "betting" || totalPlacedBet === 0}
              className="rounded-xl bg-[#1b2333] border border-white/10 py-2.5 leading-tight active:scale-95 transition-transform disabled:opacity-40 cursor-pointer"
            >
              <div className="text-sm sm:text-base font-black whitespace-nowrap">X2</div>
              <div className="text-[10px] text-white/60 tracking-wider">DOUBLE</div>
            </button>
            <button
              onClick={handleConfirmBets}
              disabled={phase !== "betting" || isPlacingBet}
              className="rounded-xl bg-gradient-to-b from-[#f7d774] via-[#f2ca50] to-[#c99a1e] text-[#2b2100] py-2.5 leading-tight shadow-[0_0_16px_rgba(242,202,80,0.45)] active:scale-95 transition-transform disabled:opacity-50 cursor-pointer"
            >
              <div className="text-sm sm:text-base font-black whitespace-nowrap">
                {isPlacingBet ? "ĐANG GỬI" : phase === "waiting_timer" ? "ĐÃ KHÓA" : phase === "betting" ? "XÁC NHẬN" : "CHIA BÀI"}
              </div>
              <div className="text-[10px] font-bold tracking-wider opacity-80">CONFIRM</div>
            </button>
          </div>
        </section>

        {/* ===== Thanh số dư ===== */}
        <footer className="sticky bottom-0 z-20 bg-[#121a2b] border-t border-white/10 px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] flex items-center gap-3">
          <div className="relative min-w-0">
            <div className="text-[11px] text-white/60">Số dư:</div>
            <div className="text-lg sm:text-xl font-black tabular-nums truncate">{fmt(displayBalance)} ₫</div>
            {/* Floating Indicator: "-500K" bay lên và mờ dần khi đặt cược */}
            <AnimatePresence>
              {floatingDeltas.map((d) => (
                <motion.span
                  key={d.id}
                  initial={{ opacity: 1, y: 0 }}
                  animate={{ opacity: 0, y: -28 }}
                  transition={{ duration: 0.5, ease: "easeOut" }}
                  className="absolute left-0 -top-3 text-red-400 font-bold text-xs pointer-events-none will-change-transform"
                >
                  - {fmt(d.amount)}
                </motion.span>
              ))}
            </AnimatePresence>
          </div>
          <div className="w-px self-stretch bg-white/15" />
          <div className="min-w-0 flex-1">
            <div className="text-[11px] text-white/60">Tổng cược / Total Bet:</div>
            <div className="text-lg sm:text-xl font-black tabular-nums truncate">{fmt(totalPlacedBet)} ₫</div>
          </div>
          <button className={iconBtn} title="Hỗ trợ trực tuyến" onClick={() => navigate("/support")}>
            <MessageCircle className="w-5 h-5" />
          </button>
          <button className={iconBtn} title="Sổ lệnh cược" onClick={() => setShowMyBets(true)}>
            <BarChart3 className="w-5 h-5" />
          </button>
        </footer>
      </main>

      {/* Luật chơi */}
      {showRules && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-end sm:items-center justify-center p-3" onClick={() => setShowRules(false)}>
          <div className="w-full max-w-md rounded-2xl bg-[#121a2b] border border-[#d4af37]/40 p-4 text-sm" onClick={(e) => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-2">
              <h2 className="font-black text-[#f2ca50] text-base">Luật chơi {gameTitle}</h2>
              <button onClick={() => setShowRules(false)} className="text-white/70 hover:text-white cursor-pointer"><X className="w-5 h-5" /></button>
            </div>
            <ul className="space-y-1.5 text-white/85 list-disc pl-5">
              <li>Chọn chip, chạm vào ô cược để đặt. Có thể cược nhiều ô cùng lúc.</li>
              <li>Bấm <b>XÁC NHẬN</b> để khóa cược; bài lật khi đồng hồ về 00:00.</li>
              <li>Player {odds205 ? "1.1:1" : "1:1"} • Banker {odds205 ? "1.1:1" : "0.95:1"} • Hòa 8:1</li>
              <li>Đôi Con / Đôi Cái 11:1 • Tiger (Banker thắng với 6 điểm) 40:1</li>
              <li>Điểm = tổng giá trị lá bài lấy hàng đơn vị; gần 9 nhất thắng.</li>
            </ul>
          </div>
        </div>
      )}

      {/* BET CONFIRMATION MODAL (BẢNG XÁC NHẬN CƯỢC CHUẨN NGÂN HÀNG) */}
      <BetConfirmationModal
        open={showConfirmModal}
        onClose={() => setShowConfirmModal(false)}
        onConfirm={executeGameRound}
        gameTitle={gameTitle}
        bets={bets}
        totalPlacedBet={totalPlacedBet}
        balance={balance}
        timerSeconds={timerSeconds}
        phase={phase}
      />

      <AnimatePresence>
        {showWinModal && (
          <WinAnimationOverlay
            winAmount={winPayout}
            oldBalance={prevBalance}
            newBalance={balance}
            winSummary={winSummary}
            onClose={handleNextRound}
            title={`CHIẾN THẮNG ${gameTitle.toUpperCase()}!`}
          />
        )}

        {/* My Bets Drawer Ledger */}
        <MyBetsDrawer
          open={showMyBets}
          onClose={() => setShowMyBets(false)}
          currentTimerSeconds={timerSeconds}
          gameFilter={gameSlug}
        />

        {/* Banking Compliant Maintenance Overlay Screen */}
        {isMaintenance && (
          <BankingDowntimeScreen
            message={maintenanceMessage}
            gameTitle={gameTitle}
            onRetry={() => window.location.reload()}
          />
        )}
      </AnimatePresence>
    </div>
  );
}

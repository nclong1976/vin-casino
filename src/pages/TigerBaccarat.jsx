import React, { useState, useEffect, useRef, useCallback, lazy, Suspense } from "react";
const BaccaratTable3D = lazy(() => import("@/components/casino/BaccaratTable3D"));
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
import { CHIP_VALUES, bandPath, arcPath, chipStackFor, ZONE_SPOTS } from "@/components/casino/baccaratLayout";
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
const PlayingCard = React.memo(function PlayingCard({ card, isFlipped, isWinner, side, dealDelay = 0 }) {
  const color = card?.suit?.isRed ? "text-red-600" : "text-gray-900";
  return (
    // Lá bài trượt từ shoe (góc phải) vào vị trí rồi mới lật. Animation đặt
    // ở lớp ngoài để không đè transform rotateY của .card-flipper.
    <div className="deal-in" style={{ animationDelay: `${dealDelay}ms` }}>
    <div className={`card-container w-10 h-14 sm:w-12 sm:h-[4.3rem] ${isFlipped ? "flip" : ""} ${isWinner ? "winner" : ""}`}>
      <div className="card-flipper">
        {/* Mặt lưng lá bài */}
        <div className="card-front rounded-md bg-white p-[3px] shadow-[0_4px_10px_rgba(0,0,0,0.45)]">
          <div className={`w-full h-full rounded-[4px] ${side === "player" ? "card-back-blue" : "card-back-red"}`} />
        </div>
        {/* Mặt ngửa lá bài */}
        <div className="card-back rounded-md bg-white shadow-[0_4px_10px_rgba(0,0,0,0.45)] border border-gray-200 flex flex-col justify-between p-[3px] overflow-hidden">
          {card ? (
            <>
              <div className={`text-[11px] sm:text-sm font-black leading-none ${color}`}>
                {card.rank}
                <div className="text-[10px] sm:text-xs">{card.suit.symbol}</div>
              </div>
              <div className={`text-xl sm:text-3xl self-center leading-none ${color}`}>{card.suit.symbol}</div>
              <div className={`text-[11px] sm:text-sm font-black leading-none self-end rotate-180 ${color}`}>
                {card.rank}
                <div className="text-[10px] sm:text-xs">{card.suit.symbol}</div>
              </div>
            </>
          ) : null}
        </div>
      </div>
    </div>
    </div>
  );
});

// ===================== BÀN CƯỢC NỈ (SVG) =====================
// Mặt bàn in các ô cược theo vòng cung đồng tâm như bàn baccarat thật,
// nhìn từ ghế người chơi (tâm vòng cung nằm phía dealer). Toạ độ trong
// viewBox 400 x 200; cả mặt bàn được nghiêng phối cảnh bằng CSS.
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
          <g transform={`translate(${spot.x},${(spot.y - i * 2.6).toFixed(1)})`}>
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

const FeltBetLayout = React.memo(function FeltBetLayout({ bets, winningZones, selectedZones = [], phase, odds205, onZone, onClear }) {
  const canClear = phase === "betting";
  const zones = [
    { key: "player_pair", d: bandPath(300, 386, 8, 74), fill: "#3b82f6" },
    { key: "banker_pair", d: bandPath(300, 386, 326, 392), fill: "#ef4444" },
    { key: "tie", d: bandPath(250, 288, 78, 322), fill: "#22c55e" },
    { key: "banker", d: bandPath(288, 336, 78, 322), fill: "#ef4444" },
    { key: "player", d: bandPath(336, 386, 78, 322), fill: "#3b82f6" },
  ];
  const zoneClass = (key) => `bc-zone ${winningZones.includes(key) ? "bc-zone-win" : ""} ${bets[key] > 0 ? "bc-zone-bet" : ""} ${selectedZones.includes(key) ? "bc-zone-selected" : ""}`;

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
          <textPath href="#bc-pl-s" startOffset="50%" textAnchor="middle">{`NHÀ CON · ${odds205 ? "1.1 : 1" : "0.95 : 1"}`}</textPath>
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
  const [use3D, setUse3D] = useState(true);
  // Chip trong khay co theo bề ngang màn hình để 9 chip luôn vừa 1 hàng
  const calcChipSize = () => Math.max(34, Math.min(50, Math.floor((Math.min(window.innerWidth, 512) - 60) / 5) - 10));
  const [chipSize, setChipSize] = useState(calcChipSize);
  useEffect(() => {
    const onResize = () => setChipSize(calcChipSize());
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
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
  // Bước 1: các ô cược đang được chọn (phát sáng). Bước 2: chạm chip để đặt
  // mệnh giá đó lên TẤT CẢ ô đang chọn. Bước 3: XÁC NHẬN.
  const [selectedZones, setSelectedZones] = useState([]);
  // Chip vừa bấm (chỉ để chạy hiệu ứng nảy, không phải lựa chọn lưu lại)
  const [pulseChip, setPulseChip] = useState(null);
  // Thứ tự chia từng lá (ms) để chạy hiệu ứng bài trượt từ shoe ra bàn
  const [dealDelays, setDealDelays] = useState({ player: [], banker: [] });
  const [showResult, setShowResult] = useState(false);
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
  // cược thật (placeChip) - tránh lệch công thức % giữa 2 nơi.
  const computeChipAmount = useCallback((chipConfig) => {
    if (!chipConfig) return 0;
    if (chipConfig.isPercent) {
      return Math.max(10000, Math.floor(balance * chipConfig.value));
    }
    return chipConfig.value;
  }, [balance]);

  // Bước 1: chạm ô cược -> bật/tắt chọn ô (ô đang chọn phát sáng)
  const toggleZone = (zoneKey) => {
    if (phase !== "betting" || isPlacingBet) return;
    initAudio();
    setSelectedZones((prev) => (prev.includes(zoneKey) ? prev.filter((z) => z !== zoneKey) : [...prev, zoneKey]));
  };

  // Bước 2: chạm chip -> đặt mệnh giá đó lên tất cả ô đang chọn.
  //
  // CHỈ cập nhật bàn cược cục bộ (chưa chạm tới tiền thật) - tiền thật chỉ
  // bị trừ MỘT LẦN DUY NHẤT, nguyên tử, khi bấm "XÁC NHẬN" cuối cùng (xem
  // executeGameRound() dưới, gọi RPC place_tiger_baccarat_bet).
  const placeChip = (chipIdx) => {
    if (phase !== "betting" || isPlacingBet) return;

    if (user?.is_locked) {
      toast.error("Tài khoản của bạn đang bị tạm khóa. Vui lòng liên hệ CSKH để được hỗ trợ.");
      return;
    }
    if (selectedZones.length === 0) {
      toast.warning("Hãy chọn ô cược trước, sau đó chọn chip!");
      return;
    }

    initAudio();

    const amount = computeChipAmount(CHIP_VALUES[chipIdx]);
    if (amount <= 0) return;
    const total = amount * selectedZones.length;
    if (total > balance) {
      toast.error("Số dư ví không đủ để đặt chip này cho các ô đã chọn!");
      return;
    }

    playChipSound();
    setPulseChip({ idx: chipIdx, t: Date.now() });
    setBalance((prev) => Math.max(0, prev - total));
    pushFloatingDelta(total);
    setBets((prev) => {
      const next = { ...prev };
      selectedZones.forEach((z) => {
        next[z] = (next[z] || 0) + amount;
      });
      return next;
    });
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
    setSelectedZones([]);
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
    setSelectedZones([]);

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

    // Hiệu ứng chia bài: lá bài lần lượt trượt từ shoe ra bàn theo đúng
    // thứ tự baccarat (P1, B1, P2, B2, lá thứ 3), sau đó lật từng lá -
    // Player trước, Banker sau. Thuần hiển thị: kết quả đã chốt trên server.
    const DEAL_STEP = 320;
    const FLIP_STEP = 650;
    const pDelay = [];
    const bDelay = [];
    let order = 0;
    for (let i = 0; i < Math.max(pHand.length, bHand.length); i++) {
      if (i < pHand.length) pDelay[i] = order++ * DEAL_STEP;
      if (i < bHand.length) bDelay[i] = order++ * DEAL_STEP;
    }
    setDealDelays({ player: pDelay, banker: bDelay });
    setShowResult(false);
    setPlayerCards(pHand);
    setBankerCards(bHand);

    const dealEnd = order * DEAL_STEP + 450;
    pHand.forEach((_, idx) => {
      setTimeout(() => {
        setFlippedCards((prev) => ({ ...prev, player: [...prev.player, idx] }));
        playChipSound();
      }, dealEnd + idx * FLIP_STEP);
    });
    bHand.forEach((_, idx) => {
      setTimeout(() => {
        setFlippedCards((prev) => ({ ...prev, banker: [...prev.banker, idx] }));
        playChipSound();
      }, dealEnd + (pHand.length + idx) * FLIP_STEP);
    });

    // Reveal result after all flips
    const totalFlipTime = dealEnd + (pHand.length + bHand.length) * FLIP_STEP + 350;
    setTimeout(() => {
      setPhase("revealed");

      const winners = result.winning_zones || [];
      const winsList = result.win_summary || [];
      const totalPayout = Number(result.total_payout) || 0;
      const pScore = result.player_score;
      const bScore = result.banker_score;

      setWinningZones(winners);
      setShowResult(true);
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
        // Cho người chơi xem bảng kết quả trên bàn trước, rồi mới mở màn thắng
        setTimeout(() => setShowWinModal(true), 2200);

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
      }

      // Giữ kết quả trên bàn vài giây rồi sang ván mới
      setTimeout(() => {
        setShowWinModal(false);
        setShowResult(false);
        setPhase("betting");
        setPlayerCards([]);
        setBankerCards([]);
        setFlippedCards({ player: [], banker: [] });
        setDealDelays({ player: [], banker: [] });
        setBets({ ...EMPTY_BETS });
        setWinningZones([]);
      }, totalPayout > 0 ? 6500 : 4500);
    }, totalFlipTime);
  };

  const handleNextRound = () => {
    initAudio();
    setShowWinModal(false);
    setShowResult(false);
    setDealDelays({ player: [], banker: [] });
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
    "w-8 h-8 sm:w-9 sm:h-9 rounded-lg bg-[#1b2333]/85 border border-white/10 flex items-center justify-center text-white/90 backdrop-blur-md active:scale-95 transition-transform cursor-pointer";

  return (
    <div className="bg-[#0b1120] text-white h-[100dvh] w-full overflow-hidden flex flex-col font-['Be_Vietnam_Pro',sans-serif]">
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
        .bc-zone-selected { fill: #f2ca50 !important; fill-opacity: 0.3; stroke: #ffe08a; stroke-opacity: 1; stroke-width: 2.6; filter: drop-shadow(0 0 6px rgba(242,202,80,0.9)); animation: bc-sel 1.1s ease-in-out infinite alternate; }
        @keyframes bc-sel { from { fill-opacity: 0.18; } to { fill-opacity: 0.42; } }
        .bc-zone-win { animation: bc-win 0.7s ease-in-out infinite alternate; stroke: #f2ca50; stroke-opacity: 1; stroke-width: 2.4; }
        @keyframes bc-win { from { fill-opacity: 0.15; } to { fill-opacity: 0.55; } }
        .bc-print text { paint-order: stroke; stroke: rgba(0,0,0,0.25); stroke-width: 0.6px; }
        .chip-drop { animation: chip-drop 0.32s cubic-bezier(0.2, 1.4, 0.4, 1) both; }
        @keyframes chip-drop {
          from { transform: translateY(-34px) scale(1.25); opacity: 0; }
          to { transform: translateY(0) scale(1); opacity: 1; }
        }
        .chip-drop { transform-box: fill-box; transform-origin: center; }
        .chip-pop { animation: chip-pop 0.32s cubic-bezier(0.2, 1.6, 0.4, 1); }
        @keyframes chip-pop { 0% { transform: translateY(0) scale(1); } 40% { transform: translateY(-10px) scale(1.15); } 100% { transform: translateY(0) scale(1); } }
        .deal-in { animation: deal-in 0.42s cubic-bezier(0.2, 0.9, 0.3, 1) both; }
        @keyframes deal-in {
          from { transform: translate(140px, -70px) rotate(-25deg) scale(0.7); opacity: 0; }
          to { transform: translate(0, 0) rotate(0) scale(1); opacity: 1; }
        }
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

      {/* Toàn bộ bàn chơi gói gọn trong đúng 1 màn hình (100dvh), không cuộn */}
      <main className="relative w-full max-w-lg mx-auto h-[100dvh] flex flex-col overflow-hidden select-none bg-[#0b1120] shadow-2xl">
        {/* ===== Bàn chơi liền khối: dealer (ảnh) + mặt bàn nỉ 3D ===== */}
        <section className="relative flex-1 min-h-0 flex flex-col">
          {/* Cảnh dealer - phần đáy ảnh hoà vào mặt nỉ bên dưới */}
          <div
            className="relative w-full shrink-0 bg-cover"
            style={{
              height: "min(calc(min(100vw, 32rem) * 0.754), 40dvh)",
              backgroundImage: `url("${bgImage}")`,
              backgroundPosition: "center 72%",
            }}
          >
            <div className="absolute inset-0 bg-gradient-to-b from-black/65 via-transparent to-transparent pointer-events-none" />
            <div className="absolute inset-x-0 bottom-0 h-[38%] bg-gradient-to-b from-transparent via-[#1f5446]/55 to-[#1f5446] pointer-events-none" />

            {/* Header */}
            <header className="relative z-10 flex items-start justify-between gap-2 px-2.5 pt-[calc(0.5rem+env(safe-area-inset-top))]">
              <div className="flex items-start gap-1.5 min-w-0">
                <button onClick={() => navigate(-1)} title="Quay lại" className="p-1 text-white active:scale-95 cursor-pointer shrink-0">
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <h1 className="text-base sm:text-xl font-black tracking-wide truncate drop-shadow">
                      {isLongHo ? "BACCARAT LONG HỔ" : "BACCARAT"}
                    </h1>
                    <span className="rounded bg-gradient-to-b from-[#f7d774] to-[#d4a017] px-1 py-px text-[9px] sm:text-[10px] font-black text-[#3c2f00] shadow">
                      LIVE
                    </span>
                  </div>
                  <div className="text-[10px] sm:text-xs text-white/85 leading-tight drop-shadow">
                    <div>Min {fmtShort(minBet)} - Max {fmtShort(maxBet)}</div>
                    <div>Dealer: Linh · #{roundId}</div>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-1 shrink-0">
                <button className={iconBtn} title={soundOn ? "Tắt âm thanh" : "Bật âm thanh"} onClick={() => setSoundOn((v) => !v)}>
                  {soundOn ? <Volume2 className="w-4 h-4" /> : <VolumeX className="w-4 h-4" />}
                </button>
                <button className={iconBtn} title="Lịch sử cược" onClick={() => setShowMyBets(true)}>
                  <History className="w-4 h-4" />
                </button>
                <button className={iconBtn} title="Luật chơi" onClick={() => setShowRules(true)}>
                  <HelpCircle className="w-4 h-4" />
                </button>
              </div>
            </header>

            {/* Thời gian cược */}
            <div className="relative z-10 px-2.5 mt-1.5">
              <div className="inline-flex items-center gap-2 rounded-full border border-[#d4af37]/80 bg-black/70 backdrop-blur-md pl-2 pr-3.5 py-1 shadow-[0_0_14px_rgba(212,175,55,0.3)]">
                <Timer className={`w-5 h-5 ${timerSeconds <= 10 ? "text-red-400 animate-pulse" : "text-[#f2ca50]"}`} />
                <div className="leading-tight">
                  <div className="text-[11px] font-bold text-white">{phaseLabel.vi}</div>
                  <div className="text-[10px] text-[#f2ca50]">
                    {phaseLabel.en}: <span className={`font-black tabular-nums ${timerSeconds <= 10 ? "text-red-400" : ""}`}>{timerLabel}</span>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Mặt bàn nỉ: tiếp nối mặt bàn của dealer trong ảnh */}
          <div className={`relative flex-1 min-h-0 ${use3D ? "bg-[#1f5446]" : "felt"}`}>
            {use3D ? (
              <div className="absolute inset-0 z-0 bg-[linear-gradient(180deg,#1f5446_0%,#1f5446_60%,#24140a_80%,#1a0f07_100%)]">
                <Suspense fallback={null}>
                  <BaccaratTable3D
                    bets={bets}
                    winningZones={winningZones}
                    phase={phase}
                    odds205={odds205}
                    onZone={toggleZone}
                    selectedZones={selectedZones}
                    onClear={handleClearSingleZone}
                    onUnsupported={() => setUse3D(false)}
                  />
                </Suspense>
              </div>
            ) : (
              <div className="absolute inset-x-0 bottom-0 z-0 px-1 pb-1">
                <div className="bet-plane">
                  <FeltBetLayout
                    bets={bets}
                    winningZones={winningZones}
                    phase={phase}
                    odds205={odds205}
                    onZone={toggleZone}
                    selectedZones={selectedZones}
                    onClear={handleClearSingleZone}
                  />
                </div>
              </div>
            )}

            {/* Hoà mép ảnh dealer vào mặt nỉ 3D */}
            <div className="absolute inset-x-0 top-0 h-24 z-10 bg-gradient-to-b from-[#1f5446] via-[#1f5446]/60 to-transparent pointer-events-none" />

            {/* Bài chia ngay trên mép bàn trước mặt dealer (vắt qua ảnh) */}
            <div className="absolute inset-x-0 top-0 z-20 -translate-y-[58%] px-5 grid grid-cols-2 gap-6 pointer-events-none">
              {[
                { side: "player", label: "PLAYER", color: "text-[#9fd0ff] border-[#60a5fa]/60", cards: playerCards, flipped: flippedCards.player, show: showPScore, score: getHandScore(flippedPlayer), badge: "bg-[#1d4ed8] border-[#93c5fd]" },
                { side: "banker", label: "BANKER", color: "text-[#ffa3a3] border-[#f87171]/60", cards: bankerCards, flipped: flippedCards.banker, show: showBScore, score: getHandScore(flippedBanker), badge: "bg-[#b91c1c] border-[#fca5a5]" },
              ].map((h) => (
                <div
                  key={h.side}
                  className={`flex flex-col items-center gap-1 transition-opacity duration-500 ${
                    showResult && winningZones.length > 0 && !winningZones.includes(h.side) && !winningZones.includes("tie") ? "opacity-55" : ""
                  }`}
                >
                  <div className="flex items-end gap-1 min-h-14 sm:min-h-[4.3rem]">
                    {h.cards.length > 0
                      ? h.cards.map((card, idx) => (
                          <PlayingCard
                            key={`${h.side}-${idx}`}
                            card={card}
                            side={h.side}
                            dealDelay={dealDelays[h.side][idx] ?? 0}
                            isFlipped={h.flipped.includes(idx)}
                            isWinner={showResult && winningZones.includes(h.side)}
                          />
                        ))
                      : [0, 1].map((i) => (
                          // Vị trí đặt bài in trên nỉ, chờ dealer chia
                          <div key={i} className="w-10 h-14 sm:w-12 sm:h-[4.3rem] rounded-md border border-dashed border-[#e9dcb4]/35 bg-black/10" />
                        ))}
                  </div>
                  <div className="flex items-center gap-1.5">
                    <span className={`rounded-full bg-black/45 border px-2 py-px text-[10px] font-black tracking-[0.2em] ${h.color}`}>{h.label}</span>
                    <span
                      className={`min-w-[22px] h-[22px] px-1 rounded-md flex items-center justify-center text-sm font-black border shadow-lg transition-opacity ${h.badge} ${h.show ? "opacity-100" : "opacity-0"}`}
                    >
                      {h.score}
                    </span>
                  </div>
                </div>
              ))}
            </div>

            {/* Trạng thái ván */}
            <div className="absolute inset-x-0 top-[42px] z-20 flex justify-center pointer-events-none">
              {phase === "dealing" && (
                <span className="rounded-full bg-black/55 px-3 py-0.5 text-[11px] font-bold text-[#f2ca50] animate-pulse">Dealer đang chia bài...</span>
              )}
              {phase === "waiting_timer" && (
                <span className="rounded-full bg-black/55 px-3 py-0.5 text-[11px] font-bold text-amber-200">Đã khóa cược! Bài lật khi đồng hồ về 00:00</span>
              )}
              {phase === "betting" && (
                <span className="rounded-full bg-black/40 px-3 py-0.5 text-[11px] font-semibold text-[#f5e6b8] drop-shadow">
                  {selectedZones.length === 0
                    ? totalPlacedBet > 0
                      ? "Bấm XÁC NHẬN để khóa cược, hoặc chọn thêm ô"
                      : "① Chạm chọn ô cược"
                    : `② Chọn chip để đặt vào ${selectedZones.length} ô đang sáng`}
                </span>
              )}
            </div>

            {/* Bảng kết quả ván - hiện sau khi lật xong bài */}
            <AnimatePresence>
              {showResult && (
                <motion.div
                  key="result"
                  initial={{ opacity: 0, scale: 0.6, y: 10 }}
                  animate={{ opacity: 1, scale: 1, y: 0 }}
                  exit={{ opacity: 0, scale: 0.9 }}
                  transition={{ type: "spring", stiffness: 260, damping: 18 }}
                  className="absolute inset-x-0 top-[34px] z-30 flex justify-center pointer-events-none"
                >
                  <div
                    className={`rounded-2xl border-2 px-5 py-1.5 text-center shadow-[0_0_40px_rgba(0,0,0,0.6)] backdrop-blur-md ${
                      pScore > bScore
                        ? "bg-[#0f2c5c]/85 border-[#60a5fa] shadow-[0_0_30px_rgba(59,130,246,0.6)]"
                        : bScore > pScore
                        ? "bg-[#5c0f16]/85 border-[#f87171] shadow-[0_0_30px_rgba(239,68,68,0.6)]"
                        : "bg-[#0f4a2a]/85 border-[#4ade80] shadow-[0_0_30px_rgba(34,197,94,0.6)]"
                    }`}
                  >
                    <div className="text-xl sm:text-2xl font-black tracking-wider text-white drop-shadow leading-tight">
                      {pScore > bScore ? "PLAYER THẮNG" : bScore > pScore ? "BANKER THẮNG" : "HÒA"}
                    </div>
                    <div className="flex items-center justify-center gap-3 text-xs sm:text-sm font-black">
                      <span className="text-[#9fd0ff]">PLAYER {pScore}</span>
                      <span className="text-white/60">-</span>
                      <span className="text-[#ffa3a3]">{bScore} BANKER</span>
                    </div>
                    {winPayout > 0 ? (
                      <div className="mt-0.5 text-sm font-black text-[#f2ca50]">Bạn thắng +{fmt(winPayout)} ₫</div>
                    ) : totalPlacedBet > 0 ? (
                      <div className="mt-0.5 text-[11px] font-semibold text-white/70">Chúc bạn may mắn ván sau!</div>
                    ) : null}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </section>

        {/* ===== Khay chip bọc da ===== */}
        <div className="leather-rail relative shrink-0 pt-2 pb-1.5 px-2">
          <div className="absolute inset-x-6 top-0.5 h-px bg-[#e3c06a]/50" />
          <div className="chip-tray rounded-full px-2 py-1 flex items-center justify-around gap-1 overflow-x-auto no-scrollbar">
            {CHIP_VALUES.map((chip, idx) => {
              const insufficient = computeChipAmount(chip) * Math.max(1, selectedZones.length) > balance;
              const ready = phase === "betting" && selectedZones.length > 0 && !insufficient;
              const pulsing = pulseChip?.idx === idx;
              return (
                <button
                  key={chip.label}
                  disabled={insufficient || isPlacingBet || phase !== "betting"}
                  onClick={() => placeChip(idx)}
                  className={`shrink-0 rounded-full transition-all duration-200 ${
                    insufficient
                      ? "opacity-30 grayscale cursor-not-allowed"
                      : ready
                      ? "shadow-[0_0_12px_2px_rgba(242,202,80,0.55)] hover:-translate-y-1 cursor-pointer"
                      : "opacity-80 cursor-pointer"
                  }`}
                >
                  <span key={pulsing ? pulseChip.t : "idle"} className={`block rounded-full ${pulsing ? "chip-pop" : ""}`}>
                    <CasinoChip chip={chip} size={chipSize} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* ===== Nút thao tác ===== */}
        <div className="shrink-0 bg-[#1a0f07] px-2.5 pt-1.5 pb-1.5">
          <div className="grid grid-cols-4 gap-1.5">
            <button
              onClick={handleCancelBets}
              disabled={phase !== "betting" || totalPlacedBet === 0}
              className="rounded-lg bg-[#1b2333] border border-white/10 py-1.5 leading-tight active:scale-95 transition-transform disabled:opacity-40 cursor-pointer"
            >
              <div className="text-[13px] font-black whitespace-nowrap">HỦY</div>
              <div className="text-[9px] text-white/60 tracking-wider">CLEAR</div>
            </button>
            <button
              onClick={handleRebet}
              disabled={phase !== "betting" || isPlacingBet}
              className="rounded-lg bg-[#1b2333] border border-white/10 py-1.5 leading-tight active:scale-95 transition-transform disabled:opacity-40 cursor-pointer"
            >
              <div className="text-[13px] font-black whitespace-nowrap">LẶP LẠI</div>
              <div className="text-[9px] text-white/60 tracking-wider">REBET</div>
            </button>
            <button
              onClick={handleDoubleAllBets}
              disabled={phase !== "betting" || totalPlacedBet === 0}
              className="rounded-lg bg-[#1b2333] border border-white/10 py-1.5 leading-tight active:scale-95 transition-transform disabled:opacity-40 cursor-pointer"
            >
              <div className="text-[13px] font-black whitespace-nowrap">X2</div>
              <div className="text-[9px] text-white/60 tracking-wider">DOUBLE</div>
            </button>
            <button
              onClick={handleConfirmBets}
              disabled={phase !== "betting" || isPlacingBet}
              className="rounded-lg bg-gradient-to-b from-[#f7d774] via-[#f2ca50] to-[#c99a1e] text-[#2b2100] py-1.5 leading-tight shadow-[0_0_14px_rgba(242,202,80,0.45)] active:scale-95 transition-transform disabled:opacity-50 cursor-pointer"
            >
              <div className="text-[13px] font-black whitespace-nowrap">
                {isPlacingBet ? "ĐANG GỬI" : phase === "waiting_timer" ? "ĐÃ KHÓA" : phase === "betting" ? "XÁC NHẬN" : "CHIA BÀI"}
              </div>
              <div className="text-[9px] font-bold tracking-wider opacity-80">CONFIRM</div>
            </button>
          </div>
        </div>

        {/* ===== Thanh số dư ===== */}
        <footer className="shrink-0 z-20 bg-[#121a2b] border-t border-white/10 px-3 pt-1.5 pb-[calc(0.375rem+env(safe-area-inset-bottom))] flex items-center gap-2.5">
          <div className="relative min-w-0">
            <div className="text-[10px] text-white/60 leading-tight">Số dư:</div>
            <div className="text-base font-black tabular-nums truncate leading-tight">{fmt(displayBalance)} ₫</div>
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
            <div className="text-[10px] text-white/60 leading-tight whitespace-nowrap truncate">Tổng cược / Total Bet:</div>
            <div className="text-base font-black tabular-nums truncate leading-tight">{fmt(totalPlacedBet)} ₫</div>
          </div>
          <button className={iconBtn} title="Hỗ trợ trực tuyến" onClick={() => navigate("/support")}>
            <MessageCircle className="w-4 h-4" />
          </button>
          <button className={iconBtn} title="Sổ lệnh cược" onClick={() => setShowMyBets(true)}>
            <BarChart3 className="w-4 h-4" />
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
              <li>Player {odds205 ? "1.1:1" : "0.95:1"} • Banker {odds205 ? "1.1:1" : "0.95:1"} • Hòa 8:1</li>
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

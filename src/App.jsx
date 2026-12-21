import { useEffect, useMemo, useRef, useState } from "react";
import { detectBusyCells } from "./everytimeOcr";

const API_BASE = "https://n64kgto9e6.execute-api.ap-southeast-2.amazonaws.com";
const DAYS = ["월", "화", "수", "목", "금"];

// 활동(밥/공부/카페)에 맞는 국민대 교내 모임 장소 추천 목록.
// 지도/검색 API 같은 외부 의존 없이 프론트엔드 상수로 관리한다.
const CAMPUS_PLACES = {
  밥: [
    { name: "학생식당", desc: "종합복지관 1층" },
    { name: "교직원식당", desc: "종합복지관 1층" },
    { name: "K-Bob+", desc: "종합복지관 지하 1층" },
    { name: "버거운버거", desc: "종합복지관 지하 1층" },
    { name: "써브웨이", desc: "북악관 1층" },
    { name: "한울식당", desc: "법학관 지하 1층" },
    { name: "청향 한식당", desc: "법학관 5층" },
    { name: "청향 양식당", desc: "법학관 5층" },
    { name: "생활관식당", desc: "생활관 A동 지하 1층" },
  ],
  카페: [
    { name: "플레이스 엔(PLACE N)", desc: "종합복지관 2층" },
    { name: "카페 미르", desc: "공학관 1층" },
    { name: "카페 아트리움", desc: "예술관 별동 1층" },
    { name: "공차", desc: "북악관 1층" },
    { name: "교내 카페(본부관)", desc: "본부관" },
    { name: "교내 카페(법학관)", desc: "법학관" },
    { name: "교내 카페(예술관)", desc: "예술관" },
  ],
  공부: [
    { name: "성곡도서관", desc: "W2 · 중앙도서관" },
    { name: "제1열람실", desc: "성곡도서관" },
    { name: "제2열람실", desc: "성곡도서관" },
    { name: "해동열람실", desc: "성곡도서관" },
    { name: "금하열람실", desc: "성곡도서관" },
    { name: "스터디룸", desc: "성곡도서관 · 팀플 (예약 필요)" },
    { name: "Information Center", desc: "성곡도서관" },
    { name: "법학도서관", desc: "법학관" },
    { name: "CPA 열람실", desc: "국제관 B동" },
    { name: "형설재", desc: "법학관 지하 1층" },
    { name: "세미나실", desc: "법학관 지하 1층" },
  ],
};

// 09:00 ~ 21:00, 30분 단위 (24칸). 각 값은 칸 시작 시각의 "0시 기준 분".
const SLOTS = Array.from({ length: 24 }, (_, i) => 9 * 60 + i * 30); // 540..1230

function formatTime(min) {
  const h = String(Math.floor(min / 60)).padStart(2, "0");
  const m = String(min % 60).padStart(2, "0");
  return `${h}:${m}`;
}

function slotKey(day, startMin) {
  return `${day} ${formatTime(startMin)}-${formatTime(startMin + 30)}`;
}

function hourLabel(startMin) {
  return `${formatTime(startMin)}-${formatTime(startMin + 30)}`;
}

// 겹침 인원수에 따른 배경색 (히트맵) — 더스티 레드 계열
function heatColor(count, max) {
  if (count <= 0) return "#fff";
  const ratio = max > 0 ? count / max : 0;
  const light = 94 - Math.round(ratio * 42); // 94% -> 52%
  return `hsl(3, 62%, ${light}%)`;
}

const STEPS = [
  { id: "room", label: "방 만들기" },
  { id: "time", label: "시간 입력" },
  { id: "overlap", label: "겹치는 시간" },
];

export default function App() {
  const [step, setStep] = useState("room"); // "room" | "time" | "overlap"
  const [roomName, setRoomName] = useState("");
  const [roomId, setRoomId] = useState("");
  const [nickname, setNickname] = useState("");
  const [selected, setSelected] = useState([]); // 내가 선택한 slotKey 목록
  const [summary, setSummary] = useState({}); // { slotKey: { count, members } }
  const [status, setStatus] = useState("");
  const [hovered, setHovered] = useState(null); // 현재 마우스를 올린 slotKey
  const [pickedSlot, setPickedSlot] = useState(null); // 신청하려고 클릭한 slotKey
  const [activity, setActivity] = useState("밥"); // "밥" | "공부"
  const [place, setPlace] = useState(""); // 선택한 교내 모임 장소 이름 (빈 값이면 미지정)
  const [copied, setCopied] = useState(false);
  const [minPeople, setMinPeople] = useState(1); // 겹침 필터 기준 인원
  const [myLoadedNick, setMyLoadedNick] = useState(""); // '내 시간표 불러오기'로 확인한 내 닉네임
  const [ocrBusy, setOcrBusy] = useState(false); // 시간표 이미지 분석 중 여부
  const fileInputRef = useRef(null);

  const maxCount = useMemo(() => {
    const counts = Object.values(summary).map((v) => v?.count ?? 0);
    return counts.length ? Math.max(...counts) : 0;
  }, [summary]);

  const participants = useMemo(() => {
    const s = new Set();
    for (const v of Object.values(summary)) for (const m of v?.members ?? []) s.add(m);
    return Array.from(s);
  }, [summary]);

  const totalMembers = participants.length || maxCount;

  function sortByDayTime(aKey, bKey) {
    const [dayA, timeA = ""] = aKey.split(" ");
    const [dayB, timeB = ""] = bKey.split(" ");
    const di = DAYS.indexOf(dayA) - DAYS.indexOf(dayB);
    return di !== 0 ? di : timeA.localeCompare(timeB);
  }

  const bestSlots = useMemo(() => {
    if (maxCount <= 0) return [];
    const threshold = Math.min(minPeople, maxCount);
    return Object.entries(summary)
      .filter(([, v]) => (v?.count ?? 0) >= threshold)
      .map(([key, v]) => ({ key, count: v?.count ?? 0, members: v?.members ?? [] }))
      .sort((a, b) => b.count - a.count || sortByDayTime(a.key, b.key));
  }, [summary, maxCount, minPeople]);

  async function createRoom(e) {
    e.preventDefault();
    if (!roomName.trim()) return;
    setStatus("방 만드는 중...");
    try {
      const res = await fetch(`${API_BASE}/rooms`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name: roomName.trim() }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(data.message || "방 생성에 실패했어요. 잠시 후 다시 시도해주세요.");
        return;
      }
      const id = data.roomId || data.id || "";
      setRoomId(id);
      setStatus(id ? `방을 만들었어요. 이 방 ID를 팀원에게 공유하세요: ${id}` : "방이 생성되었어요.");
      if (id) {
        await loadRoom(id);
        setStep("time");
      }
    } catch {
      setStatus("방 생성 중 오류가 났어요.");
    }
  }

  async function loadRoom(targetId = roomId) {
    const id = String(targetId).trim();
    if (!id) return;
    setStatus("방 정보 불러오는 중...");
    try {
      const res = await fetch(`${API_BASE}/rooms/${encodeURIComponent(id)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(
          res.status === 404
            ? "그런 방 ID를 찾을 수 없어요. ID를 다시 확인해주세요."
            : data.message || "방 정보를 불러오지 못했어요."
        );
        return;
      }
      setRoomId(id);
      setSummary(data.summary && typeof data.summary === "object" ? data.summary : {});
      const me = nickname.trim();
      if (me && data.schedules && Array.isArray(data.schedules[me])) {
        setSelected(data.schedules[me]);
      }
      setStatus("불러오기 완료!");
    } catch {
      setStatus("방 정보를 불러오지 못했어요. 네트워크 상태를 확인해주세요.");
    }
  }

  // --- 드래그(꾹 눌러 끌기)로 여러 칸 선택/해제 ---
  const dragging = useRef(false);
  const dragMode = useRef("add");

  function applySlot(key) {
    setSelected((prev) => {
      const has = prev.includes(key);
      if (dragMode.current === "add") {
        return has ? prev : [...prev, key];
      }
      return has ? prev.filter((item) => item !== key) : prev;
    });
  }

  function startPaint(day, startMin) {
    const key = slotKey(day, startMin);
    dragging.current = true;
    dragMode.current = selected.includes(key) ? "remove" : "add";
    applySlot(key);
  }

  function paintEnter(day, startMin) {
    if (!dragging.current) return;
    applySlot(slotKey(day, startMin));
  }

  function handleTouchMove(e) {
    if (!dragging.current) return;
    const t = e.touches[0];
    if (!t) return;
    const el = document.elementFromPoint(t.clientX, t.clientY);
    const key = el?.closest?.("[data-slot]")?.getAttribute("data-slot");
    if (key) applySlot(key);
  }

  useEffect(() => {
    const end = () => {
      dragging.current = false;
    };
    window.addEventListener("mouseup", end);
    window.addEventListener("touchend", end);
    return () => {
      window.removeEventListener("mouseup", end);
      window.removeEventListener("touchend", end);
    };
  }, []);

  async function copyRoomLink() {
    if (!roomId) return;
    const url = window.location.origin + window.location.pathname + "?room=" + encodeURIComponent(roomId);
    const text = "[공강 메이트 찾기] 방에 참여해 주세요!\n방 ID: " + roomId + "\n접속 링크: " + url;
    try {
      await navigator.clipboard.writeText(text);
      setStatus("방 ID와 접속 링크를 복사했어요. 친구에게 붙여넣어 공유하세요!");
    } catch {
      setStatus("복사에 실패했어요. 이 링크를 직접 공유하세요: " + url);
    }
  }

  function selectAll() {
    const all = [];
    for (const day of DAYS) for (const m of SLOTS) all.push(slotKey(day, m));
    setSelected(all);
  }

  function clearSelection() {
    setSelected([]);
  }

  // 에브리타임 시간표 이미지 → 수업 칸 추정 → 그 반대(공강)를 가능 시간으로 자동 채움.
  async function handleTimetableImage(file) {
    if (!file) return;
    if (!file.type.startsWith("image/")) {
      setStatus("이미지 파일(PNG/JPG)만 업로드할 수 있어요.");
      return;
    }
    setOcrBusy(true);
    setStatus("시간표 이미지 분석 중...");
    try {
      const url = URL.createObjectURL(file);
      const img = new Image();
      const loaded = await new Promise((resolve) => {
        img.onload = () => resolve(true);
        img.onerror = () => resolve(false);
        img.src = url;
      });
      if (!loaded) {
        URL.revokeObjectURL(url);
        setStatus("이미지를 불러오지 못했어요. 다른 파일로 다시 시도해주세요.");
        return;
      }
      // days만 월~금으로 고정. 행(시간 범위)은 이미지에서 자동 검출한다.
      const { busy, ok, reason } = detectBusyCells(img, { days: DAYS.length });
      URL.revokeObjectURL(url);
      if (!ok) {
        const msg =
          reason === "no-grid" || reason === "empty" || reason === "too-small"
            ? "시간표 격자를 찾지 못했어요. 에브리타임에서 '이미지 저장'한 시간표만 나오게 잘라서 올려주세요."
            : "이 이미지는 분석할 수 없었어요. 칸은 직접 선택해 주세요.";
        setStatus(msg);
        return;
      }
      // busy = 수업 칸. 앱 그리드(SLOTS) 범위를 벗어나는 행은 무시.
      const busySet = new Set(
        busy
          .filter((c) => c.day < DAYS.length && c.row < SLOTS.length)
          .map((c) => slotKey(DAYS[c.day], SLOTS[c.row]))
      );
      const free = [];
      for (const day of DAYS) {
        for (const m of SLOTS) {
          const key = slotKey(day, m);
          if (!busySet.has(key)) free.push(key);
        }
      }
      setSelected(free);
      setStatus(
        `시간표를 분석해 수업 ${busySet.size}칸을 뺀 공강 ${free.length}칸을 자동 선택했어요. 틀린 칸은 표에서 직접 고친 뒤 저장하세요.`
      );
    } catch {
      setStatus("시간표 분석 중 오류가 났어요. 칸은 직접 선택해 주세요.");
    } finally {
      setOcrBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  async function loadMySchedule() {
    const id = roomId.trim();
    const me = nickname.trim();
    if (!id || !me) {
      setStatus("방 ID와 닉네임을 입력한 뒤 불러오기를 눌러주세요.");
      return;
    }
    setStatus("내 시간표 불러오는 중...");
    try {
      const res = await fetch(`${API_BASE}/rooms/${encodeURIComponent(id)}`);
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(
          res.status === 404
            ? "그런 방 ID를 찾을 수 없어요. ID를 다시 확인해주세요."
            : data.message || "방 정보를 불러오지 못했어요."
        );
        return;
      }
      setSummary(data.summary && typeof data.summary === "object" ? data.summary : {});
      const mine = data.schedules && Array.isArray(data.schedules[me]) ? data.schedules[me] : null;
      if (mine && mine.length) {
        setSelected(mine);
        setMyLoadedNick(me);
        setStatus(`${me}님의 저장된 시간표(${mine.length}칸)를 불러왔어요. 수정 후 다시 저장하세요.`);
      } else {
        setSelected([]);
        setStatus(`${me}님으로 저장된 시간표가 없어요. 새로 선택해 저장해주세요.`);
      }
    } catch {
      setStatus("내 시간표를 불러오지 못했어요. 네트워크 상태를 확인해주세요.");
    }
  }

  async function saveSchedule(e) {
    e.preventDefault();
    if (!roomId.trim()) {
      setStatus("먼저 방을 만들거나 방 ID로 불러온 뒤 저장해 주세요.");
      return;
    }
    const me = nickname.trim();
    if (!me) {
      setStatus("닉네임을 입력해 주세요.");
      return;
    }
    if (participants.includes(me) && me !== myLoadedNick) {
      setStatus(`'${me}' 닉네임은 이미 사용 중이에요. 다른 닉네임을 쓰거나, 본인이라면 '내 시간표 불러오기'로 불러온 뒤 수정해주세요.`);
      return;
    }
    if (selected.length === 0) {
      setStatus("가능한 시간을 한 칸 이상 선택한 뒤 저장해주세요.");
      return;
    }
    setStatus("시간표 저장 중...");
    try {
      const res = await fetch(
        `${API_BASE}/rooms/${encodeURIComponent(roomId.trim())}/schedules`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ nickname: nickname.trim(), slots: selected }),
        }
      );
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setStatus(data.message || "시간표 저장에 실패했어요. 잠시 후 다시 시도해주세요.");
        return;
      }
      if (data.summary && typeof data.summary === "object") {
        setSummary(data.summary);
      } else {
        await loadRoom(roomId.trim());
      }
      setMyLoadedNick(me);
      setStatus(`${me}님의 시간표(${selected.length}칸)를 저장했어요!`);
    } catch {
      setStatus("시간표 저장 중 오류가 났어요. 네트워크 상태를 확인해주세요.");
    }
  }

  function pickSlot(key) {
    const members = summary[key]?.members ?? [];
    if (!members.length) {
      setPickedSlot(null);
      setStatus("이 시간엔 아직 가능한 사람이 없어요. 색이 칠해진 칸을 선택해주세요.");
      return;
    }
    setPickedSlot((prev) => (prev === key ? null : key));
    setCopied(false);
  }

  const pickedMembers =
    pickedSlot && summary[pickedSlot]?.members?.length
      ? summary[pickedSlot].members
      : [];

  // 활동별 표기: 버튼/제목용 라벨과 메시지 마지막 줄 문구
  const ACTIVITY_LABELS = { 밥: "같이 밥 먹기", 공부: "같이 공부하기", 카페: "카페에서 수다" };
  const ACTIVITY_CLOSERS = {
    밥: "같이 식사해요.",
    공부: "같이 공부해요.",
    카페: "카페에서 얘기해요.",
  };
  const PLACE_PROMPTS = {
    밥: "식사하기 좋은 교내 장소",
    공부: "공부하기 좋은 교내 장소",
    카페: "수다 떨기 좋은 교내 카페",
  };
  const activityLabel = ACTIVITY_LABELS[activity];

  const roomLink = roomId
    ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomId)}`
    : "";

  // 신청 메시지 (백엔드 없이 공유용 텍스트 생성). 방 ID·접속 링크도 함께 담는다.
  const placeInfo = place ? CAMPUS_PLACES[activity].find((p) => p.name === place) : null;
  const inviteMessage = pickedSlot
    ? `[공강 메이트 찾기] ${activityLabel} 신청!\n` +
      `시간: ${pickedSlot}\n` +
      `가능한 사람: ${pickedMembers.join(", ")}\n` +
      (nickname.trim() ? `신청자: ${nickname.trim()}\n` : "") +
      (place ? `장소: ${place}${placeInfo?.desc ? ` (${placeInfo.desc})` : ""}\n` : "") +
      `이 시간에 ${ACTIVITY_CLOSERS[activity]}\n` +
      (roomId ? `\n방 ID: ${roomId}\n접속 링크: ${roomLink}` : "")
    : "";

  async function copyInvite() {
    if (!inviteMessage) return;
    try {
      await navigator.clipboard.writeText(inviteMessage);
      setCopied(true);
      setStatus("신청 메시지를 복사했어요! 단톡방에 붙여넣어 보내보세요.");
    } catch {
      setStatus("복사에 실패했어요. 메시지를 직접 선택해 복사해주세요.");
    }
  }

  useEffect(() => {
    const rid = new URLSearchParams(window.location.search).get("room");
    if (rid) {
      loadRoom(rid);
      setStep("time");
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hoveredMembers =
    hovered && summary[hovered]?.members?.length ? summary[hovered].members : null;

  return (
    <div style={pageStyle}>
      <div style={shellStyle}>
        <header style={{ marginBottom: 28 }}>
          <div style={logoBadge}>공강 메이트</div>
          <h1 style={titleStyle}>언제 다 같이 만날까?</h1>
          <p style={subtitleStyle}>
            방을 만들어 링크를 공유하고, 각자 가능한 시간을 체크하면 겹치는 시간이 한눈에 보여요.
          </p>
        </header>

        {/* 단계 탭 */}
        <nav style={tabBarStyle}>
          {STEPS.map((s, i) => {
            const active = step === s.id;
            const disabled = s.id !== "room" && !roomId;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => !disabled && setStep(s.id)}
                disabled={disabled}
                style={{
                  ...tabBtn,
                  ...(active ? tabBtnActive : null),
                  ...(disabled ? tabBtnDisabled : null),
                }}
              >
                <span style={{ ...tabNum, ...(active ? tabNumActive : null) }}>{i + 1}</span>
                {s.label}
              </button>
            );
          })}
        </nav>

        {/* 1단계: 방 만들기 */}
        {step === "room" && (
          <section style={cardStyle} className="fade-up">
            <h2 style={h2Style}>방 만들기 / 불러오기</h2>
            <form onSubmit={createRoom} style={{ marginBottom: 20 }}>
              <label style={labelStyle}>새 방 만들기</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  placeholder="방 이름 (예: OO조 회의)"
                  value={roomName}
                  onChange={(e) => setRoomName(e.target.value)}
                  style={inputStyle}
                />
                <button type="submit" style={primaryBtn}>만들기</button>
              </div>
            </form>
            <div style={dividerStyle}>
              <span style={dividerText}>또는</span>
            </div>
            <div>
              <label style={labelStyle}>기존 방 불러오기</label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  placeholder="방 ID 입력"
                  value={roomId}
                  onChange={(e) => setRoomId(e.target.value)}
                  style={inputStyle}
                />
                <button type="button" onClick={() => loadRoom()} style={secondaryBtn}>
                  불러오기
                </button>
              </div>
            </div>
            {roomId && (
              <div style={roomInfoBox}>
                <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
                  <span style={{ color: "var(--ink-sub)", fontSize: 14 }}>현재 방 ID</span>
                  <code style={roomIdCode}>{roomId}</code>
                  <button type="button" onClick={copyRoomLink} style={ghostBtn}>
                    링크 복사
                  </button>
                </div>
                <button type="button" onClick={() => setStep("time")} style={{ ...primaryBtn, width: "100%", marginTop: 14 }}>
                  다음: 가능 시간 입력 →
                </button>
              </div>
            )}
          </section>
        )}

        {/* 2단계: 가능 시간 입력 */}
        {step === "time" && (
          <section style={cardStyle} className="fade-up">
            <h2 style={h2Style}>내 가능 시간 선택</h2>
            {participants.length > 0 ? (
              <div style={participantPill}>
                참여자 {participants.length}명 · {participants.join(", ")}
              </div>
            ) : null}
            <form onSubmit={saveSchedule}>
              <input
                placeholder="닉네임"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                style={{ ...inputStyle, width: "100%", marginBottom: 10 }}
              />
              <div style={{ display: "flex", gap: 8, marginBottom: 14, flexWrap: "wrap" }}>
                <button type="button" onClick={loadMySchedule} style={chipBtn}>내 시간표 불러오기</button>
                <button type="button" onClick={selectAll} style={chipBtn}>전체 선택</button>
                <button type="button" onClick={clearSelection} style={chipBtn}>초기화</button>
              </div>

              <div style={ocrBox}>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={(e) => handleTimetableImage(e.target.files?.[0])}
                  style={{ display: "none" }}
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontSize: 14, fontWeight: 700, color: "var(--ink)" }}>
                    📷 에브리타임 시간표로 자동 입력
                  </div>
                  <div style={{ fontSize: 13, color: "var(--ink-sub)", marginTop: 3, lineHeight: 1.5 }}>
                    에브리타임에서 '이미지 저장'한 시간표를 올리면 수업 시간을 빼고 공강을 자동 선택해요.
                    인식이 완벽하지 않을 수 있으니 저장 전 표에서 확인·수정하세요.
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  disabled={ocrBusy}
                  style={{ ...primaryBtn, opacity: ocrBusy ? 0.6 : 1, cursor: ocrBusy ? "default" : "pointer" }}
                >
                  {ocrBusy ? "분석 중..." : "이미지 올리기"}
                </button>
              </div>
              <p style={helpText}>
                칸을 클릭하거나 꾹 눌러 드래그하면 여러 칸을 한 번에 선택할 수 있어요. 다시 지나가면 해제됩니다.
              </p>
              <ScheduleTable
                mode="select"
                selected={selected}
                onPaintStart={startPaint}
                onPaintEnter={paintEnter}
                onTouchMove={handleTouchMove}
              />
              <button type="submit" style={{ ...primaryBtn, width: "100%", marginTop: 16 }}>
                내 시간표 저장 ({selected.length}칸)
              </button>
            </form>
            <button type="button" onClick={() => setStep("overlap")} style={{ ...secondaryBtn, width: "100%", marginTop: 10 }}>
              다음: 겹치는 시간 확인 →
            </button>
          </section>
        )}

        {/* 3단계: 겹치는 시간 확인 + 신청 */}
        {step === "overlap" && (
          <>
            <section style={cardStyle} className="fade-up">
              <h2 style={h2Style}>전체 가능 시간</h2>
              {maxCount <= 0 ? (
                <div style={emptyBox}>
                  <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>아직 저장된 시간표가 없어요</div>
                  <div style={{ fontSize: 14, color: "var(--ink-sub)", marginTop: 4 }}>
                    시간 입력 단계에서 가능한 시간을 저장하면 여기에 겹치는 시간이 표시돼요.
                  </div>
                </div>
              ) : (
                <>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, marginBottom: 14, flexWrap: "wrap" }}>
                    <span style={{ fontSize: 14, color: "var(--ink-sub)", marginRight: 2 }}>표시 기준</span>
                    {Array.from({ length: totalMembers }, (_, i) => i + 1).map((n) => {
                      const active = minPeople === n;
                      const isAll = n === totalMembers && totalMembers > 1;
                      return (
                        <button
                          key={n}
                          type="button"
                          onClick={() => setMinPeople(n)}
                          style={active ? filterBtnActive : filterBtn}
                        >
                          {isAll ? `전원(${n})` : `${n}명+`}
                        </button>
                      );
                    })}
                  </div>
                  <p style={{ marginTop: 0, fontSize: 14, color: "var(--ink-sub)" }}>
                    {minPeople >= totalMembers && totalMembers > 1 ? "전원 가능한 시간" : `${minPeople}명 이상 가능한 시간`}{" "}
                    <strong style={{ color: "var(--rose)" }}>{bestSlots.length}개</strong> · 최다 {maxCount}명
                  </p>
                  {bestSlots.length === 0 && (
                    <p style={{ color: "var(--ink-sub)", marginTop: 0 }}>
                      이 기준을 만족하는 시간대가 없어요. 기준 인원을 낮춰보세요.
                    </p>
                  )}
                  <ul style={{ margin: "0 0 16px", padding: 0, listStyle: "none" }}>
                    {bestSlots.slice(0, 8).map(({ key, count, members }) => (
                      <li key={key} style={bestItem}>
                        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                          <strong style={{ color: "var(--ink)" }}>{key}</strong>
                          <span style={countBadge}>{count}명</span>
                        </div>
                        <div style={{ color: "var(--ink-sub)", fontSize: 13, marginTop: 3 }}>
                          {members.length ? members.join(", ") : "참여자 정보 없음"}
                        </div>
                      </li>
                    ))}
                  </ul>
                  <ScheduleTable
                    mode="summary"
                    summary={summary}
                    maxCount={maxCount}
                    onHover={setHovered}
                    onPick={pickSlot}
                    pickedSlot={pickedSlot}
                  />
                  <div style={hoverInfo}>
                    {hoveredMembers ? (
                      <span>
                        <strong>{hovered}</strong> · {hoveredMembers.join(", ")}
                      </span>
                    ) : (
                      <span style={{ color: "var(--ink-faint)" }}>
                        칸에 마우스를 올리면 가능한 사람, 클릭하면 아래에서 신청할 수 있어요.
                      </span>
                    )}
                  </div>
                </>
              )}
            </section>

            <section style={cardStyle} className="fade-up">
              <h2 style={h2Style}>같이 밥 먹기 / 공부 / 카페 신청</h2>
              {!pickedSlot ? (
                <div style={emptyBox}>
                  <div style={{ fontSize: 15, fontWeight: 600, color: "var(--ink)" }}>시간 칸을 먼저 선택하세요</div>
                  <div style={{ fontSize: 14, color: "var(--ink-sub)", marginTop: 4 }}>
                    위 표에서 색칠된 칸을 누르면 그 시간에 가능한 사람에게 신청 메시지를 만들 수 있어요.
                  </div>
                </div>
              ) : (
                <>
                  <div style={pickedBox}>
                    <div style={{ fontSize: 13, color: "var(--ink-sub)" }}>선택한 시간</div>
                    <div style={{ fontSize: 17, fontWeight: 700, color: "var(--rose)", margin: "2px 0 6px" }}>{pickedSlot}</div>
                    <div style={{ fontSize: 14, color: "var(--ink-sub)" }}>
                      가능한 사람 · <strong style={{ color: "var(--ink)" }}>{pickedMembers.join(", ")}</strong>
                    </div>
                  </div>
                  <div style={{ display: "flex", gap: 8, margin: "14px 0" }}>
                    <button
                      type="button"
                      onClick={() => { setActivity("밥"); setPlace(""); setCopied(false); }}
                      style={{ ...segBtn, ...(activity === "밥" ? segBtnActive : null) }}
                    >
                      🍚 같이 밥 먹기
                    </button>
                    <button
                      type="button"
                      onClick={() => { setActivity("공부"); setPlace(""); setCopied(false); }}
                      style={{ ...segBtn, ...(activity === "공부" ? segBtnActive : null) }}
                    >
                      📖 같이 공부하기
                    </button>
                    <button
                      type="button"
                      onClick={() => { setActivity("카페"); setPlace(""); setCopied(false); }}
                      style={{ ...segBtn, ...(activity === "카페" ? segBtnActive : null) }}
                    >
                      ☕ 카페에서 수다
                    </button>
                  </div>
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 13, color: "var(--ink-sub)", marginBottom: 8 }}>
                      {PLACE_PROMPTS[activity]} (선택):
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      {CAMPUS_PLACES[activity].map((p) => {
                        const active = place === p.name;
                        return (
                          <button
                            key={`${p.name}|${p.desc}`}
                            type="button"
                            title={p.desc}
                            onClick={() => { setPlace(active ? "" : p.name); setCopied(false); }}
                            style={{ ...chipBtn, ...(active ? chipBtnActive : null) }}
                          >
                            {p.name}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                  <pre style={preStyle}>{inviteMessage}</pre>
                  <button type="button" onClick={copyInvite} style={{ ...primaryBtn, width: "100%" }}>
                    {copied ? "복사됨!" : "신청 메시지 복사하기"}
                  </button>
                  <p style={{ fontSize: 13, color: "var(--ink-sub)", textAlign: "center", marginBottom: 0 }}>
                    복사한 메시지를 단톡방·메신저에 붙여넣어 보내세요.
                  </p>
                </>
              )}
            </section>
          </>
        )}
      </div>

      {status && (
        <p role="status" aria-live="polite" style={toastStyle} className="toast-in">
          <span aria-hidden="true" style={toastDot}>✓</span>
          {status}
        </p>
      )}
    </div>
  );
}

function ScheduleTable({
  mode,
  selected = [],
  onPaintStart,
  onPaintEnter,
  onTouchMove,
  summary = {},
  maxCount = 0,
  onHover,
  onPick,
  pickedSlot,
}) {
  return (
    <div style={{ overflowX: "auto", borderRadius: 12, border: "1px solid var(--line)" }}>
      <table style={{ width: "100%", borderCollapse: "collapse", minWidth: 520 }}>
        <thead>
          <tr>
            <th style={thStyle}>시간</th>
            {DAYS.map((d) => (
              <th key={d} style={thStyle}>{d}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {SLOTS.map((startMin) => (
            <tr key={startMin}>
              <td style={timeCol}>{hourLabel(startMin)}</td>
              {DAYS.map((day) => {
                const key = slotKey(day, startMin);
                if (mode === "select") {
                  const active = selected.includes(key);
                  return (
                    <td
                      key={key}
                      className="slot-cell"
                      data-slot={key}
                      onMouseDown={(e) => { e.preventDefault(); onPaintStart?.(day, startMin); }}
                      onMouseEnter={() => onPaintEnter?.(day, startMin)}
                      onTouchStart={(e) => { e.preventDefault(); onPaintStart?.(day, startMin); }}
                      onTouchMove={onTouchMove}
                      onDragStart={(e) => e.preventDefault()}
                      style={{
                        ...tdStyle,
                        cursor: "pointer",
                        textAlign: "center",
                        background: active ? "var(--rose)" : "#fff",
                        fontWeight: active ? 600 : 400,
                        userSelect: "none",
                        touchAction: "none",
                      }}
                    >
                      {""}
                    </td>
                  );
                }
                const count = summary[key]?.count ?? 0;
                const isPicked = pickedSlot === key;
                return (
                  <td
                    key={key}
                    className="slot-cell"
                    onMouseEnter={() => onHover?.(key)}
                    onMouseLeave={() => onHover?.(null)}
                    onClick={() => onPick?.(key)}
                    style={{
                      ...tdStyle,
                      textAlign: "center",
                      background: heatColor(count, maxCount),
                      color: count > maxCount / 2 ? "#fff" : "var(--ink-sub)",
                      fontWeight: count > 0 ? 700 : 400,
                      cursor: "pointer",
                      outline: isPicked ? "2px solid var(--rose-strong)" : "none",
                      outlineOffset: isPicked ? "-2px" : "0",
                    }}
                  >
                    {count > 0 ? count : ""}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/* ===== styles ===== */
const pageStyle = {
  minHeight: "100vh",
  background: "var(--bg)",
  padding: "48px 16px 96px",
};

const shellStyle = {
  maxWidth: 560,
  margin: "0 auto",
};

const logoBadge = {
  display: "inline-block",
  padding: "5px 12px",
  borderRadius: 999,
  background: "var(--rose-soft)",
  color: "var(--rose-strong)",
  fontSize: 13,
  fontWeight: 700,
  marginBottom: 14,
};

const titleStyle = {
  margin: "0 0 8px",
  fontSize: 28,
  fontWeight: 800,
  letterSpacing: "-0.03em",
  color: "var(--ink)",
  lineHeight: 1.25,
};

const subtitleStyle = {
  margin: 0,
  fontSize: 15,
  lineHeight: 1.6,
  color: "var(--ink-sub)",
};

const tabBarStyle = {
  display: "flex",
  gap: 6,
  padding: 6,
  background: "#fff",
  border: "1px solid var(--line)",
  borderRadius: 14,
  marginBottom: 20,
  boxShadow: "var(--shadow-card)",
};

const tabBtn = {
  flex: 1,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  gap: 7,
  padding: "11px 8px",
  borderRadius: 10,
  border: "none",
  background: "transparent",
  color: "var(--ink-sub)",
  fontSize: 14,
  fontWeight: 600,
  cursor: "pointer",
};

const tabBtnActive = {
  background: "var(--rose)",
  color: "#fff",
  boxShadow: "0 4px 12px rgba(224, 86, 79, 0.3)",
};

const tabBtnDisabled = {
  color: "var(--ink-faint)",
  cursor: "not-allowed",
};

const tabNum = {
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  width: 20,
  height: 20,
  borderRadius: 999,
  background: "var(--line)",
  color: "var(--ink-sub)",
  fontSize: 12,
  fontWeight: 700,
};

const tabNumActive = {
  background: "rgba(255,255,255,0.25)",
  color: "#fff",
};

const cardStyle = {
  background: "var(--card)",
  border: "1px solid var(--line)",
  borderRadius: 20,
  padding: 24,
  marginBottom: 16,
  boxShadow: "var(--shadow-card)",
};

const h2Style = {
  fontSize: 18,
  marginTop: 0,
  marginBottom: 18,
  fontWeight: 700,
  letterSpacing: "-0.02em",
  color: "var(--ink)",
};

const labelStyle = {
  display: "block",
  fontSize: 13,
  fontWeight: 600,
  color: "var(--ink-sub)",
  marginBottom: 7,
};

const inputStyle = {
  flex: 1,
  padding: "13px 15px",
  border: "1px solid #e1e4e8",
  borderRadius: 12,
  fontSize: 15,
  fontFamily: "inherit",
  color: "var(--ink)",
  background: "#fff",
  outline: "none",
};

const primaryBtn = {
  padding: "13px 20px",
  background: "var(--rose)",
  color: "#fff",
  border: "none",
  borderRadius: 12,
  cursor: "pointer",
  fontSize: 15,
  fontWeight: 700,
  whiteSpace: "nowrap",
  boxShadow: "0 4px 14px rgba(224, 86, 79, 0.28)",
};

const secondaryBtn = {
  padding: "13px 18px",
  background: "#fff",
  color: "var(--ink)",
  border: "1px solid #e1e4e8",
  borderRadius: 12,
  cursor: "pointer",
  fontSize: 15,
  fontWeight: 600,
  whiteSpace: "nowrap",
};

const ghostBtn = {
  padding: "6px 12px",
  background: "var(--rose-soft)",
  color: "var(--rose-strong)",
  border: "none",
  borderRadius: 999,
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 700,
};

const chipBtn = {
  padding: "9px 14px",
  background: "#f6f7f9",
  color: "var(--ink-sub)",
  border: "1px solid #eceef1",
  borderRadius: 999,
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 600,
};

const chipBtnActive = {
  background: "var(--rose)",
  color: "#fff",
  border: "1px solid var(--rose)",
};

const dividerStyle = {
  position: "relative",
  textAlign: "center",
  margin: "18px 0",
  borderTop: "1px solid var(--line)",
};

const dividerText = {
  position: "relative",
  top: -11,
  background: "var(--card)",
  padding: "0 12px",
  fontSize: 13,
  color: "var(--ink-faint)",
};

const roomInfoBox = {
  marginTop: 18,
  padding: 16,
  background: "var(--rose-soft)",
  borderRadius: 14,
};

const roomIdCode = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
  fontSize: 15,
  fontWeight: 700,
  color: "var(--ink)",
  background: "#fff",
  padding: "3px 10px",
  borderRadius: 8,
};

const participantPill = {
  display: "inline-block",
  padding: "8px 14px",
  background: "#f6f7f9",
  borderRadius: 999,
  fontSize: 13,
  color: "var(--ink-sub)",
  marginBottom: 14,
};

const helpText = {
  fontSize: 13,
  color: "var(--ink-sub)",
  margin: "0 0 12px",
  lineHeight: 1.6,
};

const ocrBox = {
  display: "flex",
  alignItems: "center",
  gap: 12,
  padding: 14,
  marginBottom: 14,
  background: "var(--rose-soft)",
  border: "1px solid var(--line)",
  borderRadius: 14,
  flexWrap: "wrap",
};

const emptyBox = {
  padding: "32px 20px",
  textAlign: "center",
  background: "#f9fafb",
  borderRadius: 14,
  border: "1px dashed #e1e4e8",
};

const bestItem = {
  padding: "12px 14px",
  marginBottom: 8,
  background: "#fff",
  border: "1px solid var(--line)",
  borderRadius: 12,
};

const countBadge = {
  flexShrink: 0,
  padding: "3px 10px",
  background: "var(--rose-soft)",
  color: "var(--rose-strong)",
  borderRadius: 999,
  fontSize: 12,
  fontWeight: 700,
};

const hoverInfo = {
  height: 44,
  marginTop: 10,
  fontSize: 14,
  display: "flex",
  alignItems: "center",
  color: "var(--ink)",
};

const pickedBox = {
  padding: 16,
  background: "var(--rose-soft)",
  borderRadius: 14,
};

const segBtn = {
  flex: 1,
  padding: "13px 12px",
  background: "#f6f7f9",
  color: "var(--ink-sub)",
  border: "1px solid #eceef1",
  borderRadius: 12,
  cursor: "pointer",
  fontSize: 14,
  fontWeight: 600,
};

const segBtnActive = {
  background: "var(--rose)",
  color: "#fff",
  border: "1px solid var(--rose)",
  boxShadow: "0 4px 12px rgba(224, 86, 79, 0.28)",
};

const preStyle = {
  background: "#f9fafb",
  border: "1px solid var(--line)",
  borderRadius: 12,
  padding: 16,
  fontSize: 13,
  lineHeight: 1.7,
  whiteSpace: "pre-wrap",
  wordBreak: "break-word",
  overflowWrap: "anywhere",
  maxWidth: "100%",
  boxSizing: "border-box",
  fontFamily: "inherit",
  color: "var(--ink)",
  margin: "14px 0 12px",
};

const toastStyle = {
  position: "fixed",
  left: "50%",
  bottom: 24,
  transform: "translateX(-50%)",
  zIndex: 1000,
  width: "calc(100% - 32px)",
  maxWidth: 480,
  boxSizing: "border-box",
  margin: 0,
  display: "flex",
  alignItems: "center",
  gap: 10,
  background: "var(--ink)",
  color: "#fff",
  padding: "14px 18px",
  borderRadius: 14,
  fontSize: 14,
  fontWeight: 600,
  boxShadow: "0 12px 32px rgba(23, 31, 40, 0.3)",
};

const toastDot = {
  flexShrink: 0,
  width: 20,
  height: 20,
  borderRadius: "50%",
  background: "var(--rose)",
  color: "#fff",
  fontSize: 12,
  lineHeight: "20px",
  textAlign: "center",
};

const filterBtn = {
  padding: "6px 12px",
  background: "#fff",
  color: "var(--ink-sub)",
  border: "1px solid #e1e4e8",
  borderRadius: 999,
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 600,
};

const filterBtnActive = {
  ...filterBtn,
  background: "var(--rose)",
  color: "#fff",
  border: "1px solid var(--rose)",
  fontWeight: 700,
};

const thStyle = {
  padding: 10,
  background: "#f9fafb",
  color: "var(--ink-sub)",
  fontSize: 13,
  fontWeight: 700,
  borderBottom: "1px solid var(--line)",
};

const timeCol = {
  padding: "8px 10px",
  fontSize: 12,
  fontWeight: 600,
  whiteSpace: "nowrap",
  background: "#f9fafb",
  color: "var(--ink-sub)",
  borderBottom: "1px solid var(--line)",
  borderRight: "1px solid var(--line)",
};

const tdStyle = {
  padding: "9px 6px",
  fontSize: 13,
  borderBottom: "1px solid #f1f3f5",
  borderRight: "1px solid #f1f3f5",
};

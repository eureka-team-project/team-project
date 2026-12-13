import { useEffect, useMemo, useRef, useState } from "react";

const API_BASE = "https://n64kgto9e6.execute-api.ap-southeast-2.amazonaws.com";
const DAYS = ["월", "화", "수", "목", "금"];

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

// 겹침 인원수에 따른 배경색 (히트맵)
function heatColor(count, max) {
  if (count <= 0) return "#fff";
  const ratio = max > 0 ? count / max : 0;
  // 연한 로즈 -> 진한 더스티 레드
  const light = 93 - Math.round(ratio * 41); // 93% -> 52%
  return `hsl(2, 38%, ${light}%)`;
}

const STEPS = [
  { id: "room", label: "1. 방 만들기" },
  { id: "time", label: "2. 가능 시간 입력" },
  { id: "overlap", label: "3. 겹치는 시간 확인" },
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
  const [copied, setCopied] = useState(false);
  const [minPeople, setMinPeople] = useState(1); // 겹침 필터 기준 인원
  const [myLoadedNick, setMyLoadedNick] = useState(""); // '내 시간표 불러오기'로 확인한 내 닉네임(이 이름은 덮어쓰기 허용)

  const maxCount = useMemo(() => {
    const counts = Object.values(summary).map((v) => v?.count ?? 0);
    return counts.length ? Math.max(...counts) : 0;
  }, [summary]);

  const participants = useMemo(() => {
    const s = new Set();
    for (const v of Object.values(summary)) for (const m of v?.members ?? []) s.add(m);
    return Array.from(s);
  }, [summary]);

  // 방에 저장된 전체 참여자 수 (= 어떤 칸이든 가질 수 있는 최대 인원)
  const totalMembers = participants.length || maxCount;

  // 요일순 정렬 비교 ("요일 HH:MM-HH:MM" → 월~금, 같은 요일은 이른 시각 순)
  function sortByDayTime(aKey, bKey) {
    const [dayA, timeA = ""] = aKey.split(" ");
    const [dayB, timeB = ""] = bKey.split(" ");
    const di = DAYS.indexOf(dayA) - DAYS.indexOf(dayB);
    return di !== 0 ? di : timeA.localeCompare(timeB);
  }

  // 필터 기준(minPeople) 이상 겹치는 시간대. 각 항목에 인원수·참여자 이름을 담는다.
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
        setStep("time"); // 방 생성 후 자동으로 시간 입력 단계로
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

      // 이미 저장해 둔 내 시간표가 있으면 선택 상태로 복원 (다른 브라우저에서도 동일하게 보이도록)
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
  const dragging = useRef(false); // 드래그 중인지
  const dragMode = useRef("add"); // "add" = 칠하기, "remove" = 지우기

  // 한 칸을 현재 드래그 모드에 맞게 적용
  function applySlot(key) {
    setSelected((prev) => {
      const has = prev.includes(key);
      if (dragMode.current === "add") {
        return has ? prev : [...prev, key];
      }
      return has ? prev.filter((item) => item !== key) : prev;
    });
  }

  // 칸에서 mousedown: 드래그 시작 + 모드 결정(이미 선택된 칸이면 지우기, 아니면 칠하기)
  function startPaint(day, startMin) {
    const key = slotKey(day, startMin);
    dragging.current = true;
    dragMode.current = selected.includes(key) ? "remove" : "add";
    applySlot(key);
  }

  // 드래그 중 다른 칸으로 진입하면 같은 모드로 적용
  function paintEnter(day, startMin) {
    if (!dragging.current) return;
    applySlot(slotKey(day, startMin));
  }

  // 터치 드래그: 손가락 아래의 칸(data-slot)을 찾아 적용
  function handleTouchMove(e) {
    if (!dragging.current) return;
    const t = e.touches[0];
    if (!t) return;
    const el = document.elementFromPoint(t.clientX, t.clientY);
    const key = el?.closest?.("[data-slot]")?.getAttribute("data-slot");
    if (key) applySlot(key);
  }

  // 드래그 종료는 문서 전체에서 감지 (칸 밖에서 손을 떼도 종료되도록)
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

  // 저장해 둔 내 시간표를 닉네임 기준으로 불러와 선택 상태로 복원 (수정 후 재저장용)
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
        setMyLoadedNick(me); // 이 닉네임은 '내 것'이므로 저장 시 중복으로 막지 않음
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
    // 중복 닉네임 방지: 이미 저장된 참여자와 같은 이름인데 '내 시간표 불러오기'로 확인한 본인이 아니면 막는다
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
      setMyLoadedNick(me); // 저장한 이 닉네임은 이제 '내 것'이므로 재저장 시 중복으로 막지 않음
      setStatus(`${me}님의 시간표(${selected.length}칸)를 저장했어요!`);
    } catch {
      setStatus("시간표 저장 중 오류가 났어요. 네트워크 상태를 확인해주세요.");
    }
  }

  function pickSlot(key) {
    const members = summary[key]?.members ?? [];
    if (!members.length) {
      // 아무도 없는 칸: 선택하지 않고 안내만 표시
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

  const activityLabel = activity === "밥" ? "같이 밥 먹기" : "같이 공부하기";

  // 방 접속 링크 (쿼리 파라미터 ?room= 포함)
  const roomLink = roomId
    ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(roomId)}`
    : "";

  // 신청 메시지 (백엔드 없이 공유용 텍스트 생성). 방 ID·접속 링크도 함께 담는다.
  const inviteMessage = pickedSlot
    ? `[공강 메이트 찾기] ${activityLabel} 신청!\n` +
      `시간: ${pickedSlot}\n` +
      `가능한 사람: ${pickedMembers.join(", ")}\n` +
      (nickname.trim() ? `신청자: ${nickname.trim()}\n` : "") +
      `이 시간에 ${activity === "밥" ? "같이 식사해요." : "같이 공부해요."}\n` +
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
      setStep("time"); // 공유 링크로 들어오면 바로 시간 입력 단계부터
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const hoveredMembers =
    hovered && summary[hovered]?.members?.length ? summary[hovered].members : null;

  return (
    <div
      style={{
        maxWidth: 820,
        width: "100%",
        boxSizing: "border-box",
        overflowY: "scroll",
        margin: "0 auto",
        padding: "64px 24px 80px",
        fontFamily:
          "-apple-system, BlinkMacSystemFont, 'Segoe UI', 'Pretendard', 'Apple SD Gothic Neo', 'Malgun Gothic', sans-serif",
        fontSize: 15,
        lineHeight: 1.6,
        color: "#33292a",
        background: "#faf8f7",
        minHeight: "100vh",
      }}
    >
      <header
        style={{
          marginBottom: 24,
          paddingBottom: 24,
          borderBottom: "1px solid #ece2e0",
        }}
      >
        <h1
          style={{
            margin: "0 0 6px",
            lineHeight: 1.2,
            fontSize: 30,
            fontWeight: 600,
            letterSpacing: "-0.02em",
            color: "#bc5c5c",
          }}
        >
          공강 메이트 찾기
        </h1>
        <p style={{ color: "#8a7876", margin: 0, fontSize: 15 }}>
          모두가 가능한 시간을 한눈에. 방을 만들고 ID를 공유한 뒤, 각자 가능한 시간을 체크하세요
        </p>
      </header>

      {/* 단계 탭 */}
      <nav style={{ display: "flex", gap: 8, marginBottom: 24, flexWrap: "wrap" }}>
        {STEPS.map((s) => {
          const active = step === s.id;
          const disabled = s.id !== "room" && !roomId;
          return (
            <button
              key={s.id}
              type="button"
              onClick={() => !disabled && setStep(s.id)}
              disabled={disabled}
              style={{
                flex: "1 1 auto",
                padding: "12px 14px",
                borderRadius: 10,
                border: active ? "1px solid #bc5c5c" : "1px solid #ddd2cf",
                background: active ? "#bc5c5c" : "#fff",
                color: active ? "#fff" : disabled ? "#c9bebb" : "#5c4e4c",
                fontSize: 14,
                fontWeight: 600,
                fontFamily: "inherit",
                cursor: disabled ? "not-allowed" : "pointer",
              }}
            >
              {s.label}
            </button>
          );
        })}
      </nav>

      {status && (
        <p
          role="status"
          aria-live="polite"
          style={{
            position: "fixed",
            left: "50%",
            bottom: 24,
            transform: "translateX(-50%)",
            zIndex: 1000,
            width: "calc(100% - 48px)",
            maxWidth: 520,
            boxSizing: "border-box",
            margin: 0,
            display: "flex",
            alignItems: "center",
            gap: 10,
            background: "#fdeeee",
            color: "#8a3a3a",
            padding: "14px 18px",
            borderRadius: 10,
            border: "1px solid #f0cccc",
            borderLeft: "5px solid #bc5c5c",
            boxShadow: "0 8px 24px rgba(188, 92, 92, 0.28)",
            fontSize: 15,
            fontWeight: 600,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              flexShrink: 0,
              width: 20,
              height: 20,
              borderRadius: "50%",
              background: "#bc5c5c",
              color: "#fff",
              fontSize: 13,
              lineHeight: "20px",
              textAlign: "center",
            }}
          >
            ✓
          </span>
          {status}
        </p>
      )}

      {/* 1단계: 방 만들기 / 불러오기 */}
      {step === "room" && (
        <section style={cardStyle}>
          <h2 style={h2Style}>방 만들기 / 불러오기</h2>
          <form onSubmit={createRoom} style={{ display: "flex", gap: 8, marginBottom: 10 }}>
            <input
              placeholder="방 이름 (예: OO조 회의)"
              value={roomName}
              onChange={(e) => setRoomName(e.target.value)}
              style={inputStyle}
            />
            <button type="submit" style={primaryBtn}>방 생성</button>
          </form>
          <div style={{ display: "flex", gap: 8 }}>
            <input
              placeholder="불러올 방 ID 입력"
              value={roomId}
              onChange={(e) => setRoomId(e.target.value)}
              style={inputStyle}
            />
            <button type="button" onClick={() => loadRoom()} style={secondaryBtn}>
              방 불러오기
            </button>
          </div>
          {roomId && (
            <>
              <p style={{ marginTop: 10 }}>
                현재 방{" "}
                <span style={{ color: "#8a7876" }}>
                  (ID: <code>{roomId}</code>)
                </span>
                <button type="button" onClick={copyRoomLink} style={{ ...secondaryBtn, marginLeft: 8, padding: "4px 12px", fontSize: 13 }}>
                  방 ID 링크 복사
                </button>
              </p>
              <button type="button" onClick={() => setStep("time")} style={{ ...primaryBtn, marginTop: 6 }}>
                다음: 가능 시간 입력 →
              </button>
            </>
          )}
        </section>
      )}

      {/* 2단계: 내 가능 시간 선택 */}
      {step === "time" && (
        <section style={cardStyle}>
          <h2 style={h2Style}>내 가능 시간 선택</h2>
          {participants.length > 0 ? (
            <p style={{ marginTop: 0, color: "#8a7876", fontSize: 14 }}>
              현재 참여자 {participants.length}명: {participants.join(", ")}
            </p>
          ) : null}
          <form onSubmit={saveSchedule}>
            <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
              <input
                placeholder="닉네임"
                value={nickname}
                onChange={(e) => setNickname(e.target.value)}
                style={{ ...inputStyle, flex: "1 1 200px" }}
              />
              <button type="button" onClick={loadMySchedule} style={secondaryBtn}>
                내 시간표 불러오기
              </button>
              <button type="button" onClick={selectAll} style={secondaryBtn}>
                전체 선택
              </button>
              <button type="button" onClick={clearSelection} style={secondaryBtn}>
                선택 초기화
              </button>
              <button type="submit" style={primaryBtn}>
                내 시간표 저장 ({selected.length}칸)
              </button>
            </div>
            <p style={{ fontSize: 15, color: "#8a7876", marginTop: 0 }}>
              칸을 클릭하거나, 꾹 누른 채 드래그하면 여러 칸을 한 번에 선택할 수 있어요. 다시 지나가면 해제됩니다.
              <br />
              <span style={{ color: "#c7a3a3" }}>
                이미 저장한 적이 있다면, 닉네임을 입력하고 <strong>내 시간표 불러오기</strong>를 누른 뒤 수정해 다시 저장하세요.
              </span>
            </p>
            <ScheduleTable
              mode="select"
              selected={selected}
              onPaintStart={startPaint}
              onPaintEnter={paintEnter}
              onTouchMove={handleTouchMove}
            />
          </form>
          <button type="button" onClick={() => setStep("overlap")} style={{ ...primaryBtn, marginTop: 14 }}>
            다음: 겹치는 시간 확인 →
          </button>
        </section>
      )}

      {/* 3단계: 겹치는 시간 확인 + 신청 */}
      {step === "overlap" && (
        <>
          <section style={cardStyle}>
            <h2 style={h2Style}>전체 가능 시간</h2>
            {maxCount <= 0 ? (
              <p style={{ color: "#8a7876" }}>
                아직 저장된 시간표가 없어요. 방을 만들거나 불러온 뒤 시간표를 저장해보세요.
              </p>
            ) : (
              <>
                <div
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    marginBottom: 14,
                    flexWrap: "wrap",
                  }}
                >
                  <span style={{ fontSize: 14, color: "#8a7876" }}>표시 기준:</span>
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
                        {isAll ? `전원(${n}명)` : `${n}명 이상`}
                      </button>
                    );
                  })}
                </div>
                <p style={{ marginTop: 0 }}>
                  {minPeople >= totalMembers && totalMembers > 1
                    ? "전원 가능한 시간"
                    : `${minPeople}명 이상 가능한 시간`}{" "}
                  — <strong>{bestSlots.length}개</strong> 시간대 (최다 {maxCount}명):
                </p>
                {bestSlots.length === 0 && (
                  <p style={{ color: "#8a7876", marginTop: 0 }}>
                    이 기준을 만족하는 시간대가 없어요. 기준 인원을 낮춰보세요.
                  </p>
                )}
                <ul style={{ margin: "0 0 14px", paddingLeft: 0, listStyle: "none" }}>
                  {bestSlots.map(({ key, count, members }) => (
                    <li
                      key={key}
                      style={{
                        padding: "10px 14px",
                        marginBottom: 6,
                        background: "#f7f2f1",
                        border: "1px solid #eee6e4",
                        borderRadius: 8,
                        fontSize: 14,
                      }}
                    >
                      <strong style={{ color: "#bc5c5c" }}>{key}</strong>
                      <span style={{ color: "#8a7876" }}>
                        {" "}({count}명) — {members.length ? members.join(", ") : "참여자 정보 없음"}
                      </span>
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
                <div
                  style={{
                    height: 44,
                    marginTop: 10,
                    fontSize: 14,
                    overflow: "hidden",
                    display: "flex",
                    alignItems: "center",
                  }}
                >
                  {hoveredMembers ? (
                    <span>
                      <strong>{hovered}</strong> 가능: {hoveredMembers.join(", ")}
                    </span>
                  ) : (
                    <span style={{ color: "#c7a3a3" }}>
                      칸에 마우스를 올리면 가능한 사람이, 클릭하면 아래에서 신청을 보낼 수 있어요.
                    </span>
                  )}
                </div>
              </>
            )}
          </section>

          <section style={cardStyle}>
            <h2 style={h2Style}>같이 밥 먹기 / 같이 공부하기 신청</h2>
            {!pickedSlot ? (
              <p style={{ color: "#8a7876" }}>
                위 <strong>겹침 현황표에서 시간 칸을 클릭</strong>하면, 그 시간에 가능한 사람에게
                밥 먹기나 같이 공부를 신청할 수 있어요.
              </p>
            ) : (
              <>
                <p style={{ marginTop: 0 }}>
                  선택한 시간: <strong style={{ color: "#bc5c5c" }}>{pickedSlot}</strong>
                </p>
                <p style={{ marginTop: 0 }}>
                  이 시간에 가능한 사람: <strong>{pickedMembers.join(", ")}</strong>
                </p>

                <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    onClick={() => { setActivity("밥"); setCopied(false); }}
                    style={activity === "밥" ? primaryBtn : secondaryBtn}
                  >
                    같이 밥 먹기
                  </button>
                  <button
                    type="button"
                    onClick={() => { setActivity("공부"); setCopied(false); }}
                    style={activity === "공부" ? primaryBtn : secondaryBtn}
                  >
                    같이 공부하기
                  </button>
                </div>

                <pre
                  style={{
                    background: "#f7f2f1",
                    border: "1px solid #eee6e4",
                    borderRadius: 8,
                    padding: 14,
                    fontSize: 14,
                    lineHeight: 1.6,
                    whiteSpace: "pre-wrap",
                    fontFamily: "inherit",
                    color: "#33292a",
                    margin: "0 0 12px",
                  }}
                >
                  {inviteMessage}
                </pre>

                <button type="button" onClick={copyInvite} style={primaryBtn}>
                  {copied ? "복사됨!" : "신청 메시지 복사하기"}
                </button>
                <p style={{ fontSize: 14, color: "#8a7876", marginBottom: 0 }}>
                  복사한 메시지를 단톡방·메신저에 붙여넣어 보내면 됩니다.
                </p>
              </>
            )}
          </section>
        </>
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
    <div style={{ overflowX: "auto" }}>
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
              <td style={{ ...tdStyle, fontWeight: 500, whiteSpace: "nowrap", background: "#f7f2f1", color: "#8a7876" }}>
                {hourLabel(startMin)}
              </td>
              {DAYS.map((day) => {
                const key = slotKey(day, startMin);
                if (mode === "select") {
                  const active = selected.includes(key);
                  return (
                    <td
                      key={key}
                      data-slot={key}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        onPaintStart?.(day, startMin);
                      }}
                      onMouseEnter={() => onPaintEnter?.(day, startMin)}
                      onTouchStart={(e) => {
                        e.preventDefault();
                        onPaintStart?.(day, startMin);
                      }}
                      onTouchMove={onTouchMove}
                      onDragStart={(e) => e.preventDefault()}
                      style={{
                        ...tdStyle,
                        cursor: "pointer",
                        textAlign: "center",
                        background: active ? "#bc5c5c" : "#fff",
                        color: active ? "#fff" : "#c9bebb",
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
                    onMouseEnter={() => onHover?.(key)}
                    onMouseLeave={() => onHover?.(null)}
                    onClick={() => onPick?.(key)}
                    style={{
                      ...tdStyle,
                      textAlign: "center",
                      background: heatColor(count, maxCount),
                      color: count > maxCount / 2 ? "#fff" : "#8a7876",
                      fontWeight: count > 0 ? 700 : 400,
                      cursor: "pointer",
                      outline: isPicked ? "2px solid #8a3a3a" : "none",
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

const cardStyle = {
  border: "1px solid #ece4e2",
  borderRadius: 14,
  padding: 28,
  marginBottom: 16,
  background: "#ffffff",
};

const h2Style = {
  fontSize: 16,
  marginTop: 0,
  marginBottom: 18,
  fontWeight: 600,
  letterSpacing: "-0.01em",
  color: "#33292a",
};

const inputStyle = {
  flex: 1,
  padding: "10px 13px",
  border: "1px solid #ddd2cf",
  borderRadius: 8,
  fontSize: 15,
  fontFamily: "inherit",
  color: "#33292a",
  background: "#fff",
  boxSizing: "border-box",
  outline: "none",
};

const primaryBtn = {
  padding: "10px 18px",
  background: "#bc5c5c",
  color: "#fff",
  border: "1px solid #bc5c5c",
  borderRadius: 8,
  cursor: "pointer",
  fontSize: 14,
  fontWeight: 600,
  fontFamily: "inherit",
};

const secondaryBtn = {
  padding: "10px 16px",
  background: "#fff",
  color: "#5c4e4c",
  border: "1px solid #ddd2cf",
  borderRadius: 8,
  cursor: "pointer",
  fontSize: 14,
  fontWeight: 500,
  fontFamily: "inherit",
};

const filterBtn = {
  padding: "6px 12px",
  background: "#fff",
  color: "#8a7876",
  border: "1px solid #ddd2cf",
  borderRadius: 999,
  cursor: "pointer",
  fontSize: 13,
  fontWeight: 500,
  fontFamily: "inherit",
};

const filterBtnActive = {
  ...filterBtn,
  background: "#bc5c5c",
  color: "#fff",
  border: "1px solid #bc5c5c",
  fontWeight: 600,
};

const thStyle = {
  border: "1px solid #eee6e4",
  padding: 10,
  background: "#f7f2f1",
  color: "#8a7876",
  fontSize: 13,
  fontWeight: 600,
};

const tdStyle = {
  border: "1px solid #eee6e4",
  padding: "8px 6px",
  fontSize: 13,
};

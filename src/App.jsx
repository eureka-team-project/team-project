import { useMemo, useState } from "react";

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
  if (count <= 0) return "#fdf4f4";
  const ratio = max > 0 ? count / max : 0;
  // 연한 로즈 -> 진한 더스티 레드
  const light = 92 - Math.round(ratio * 40); // 92% -> 52%
  return `hsl(0, 42%, ${light}%)`;
}

export default function App() {
  const [roomName, setRoomName] = useState("");
  const [roomId, setRoomId] = useState("");
  const [roomTitle, setRoomTitle] = useState("");
  const [nickname, setNickname] = useState("");
  const [selected, setSelected] = useState([]); // 내가 선택한 slotKey 목록
  const [summary, setSummary] = useState({}); // { slotKey: { count, members } }
  const [status, setStatus] = useState("");
  const [hovered, setHovered] = useState(null); // 현재 마우스를 올린 slotKey
  const [pickedSlot, setPickedSlot] = useState(null); // 신청하려고 클릭한 slotKey
  const [activity, setActivity] = useState("밥"); // "밥" | "공부"
  const [copied, setCopied] = useState(false);

  const maxCount = useMemo(() => {
    const counts = Object.values(summary).map((v) => v?.count ?? 0);
    return counts.length ? Math.max(...counts) : 0;
  }, [summary]);

  // 가장 많이 겹치는 시간대 (최소 1명 이상). 각 항목에 참여자 이름도 함께 담는다.
  const bestSlots = useMemo(() => {
    if (maxCount <= 0) return [];
    return Object.entries(summary)
      .filter(([, v]) => (v?.count ?? 0) === maxCount)
      .map(([key, v]) => ({ key, members: v?.members ?? [] }));
  }, [summary, maxCount]);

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
      setRoomTitle(data.roomName || data.name || roomName.trim());
      setStatus(id ? `방을 만들었어요. 이 방 ID를 팀원에게 공유하세요: ${id}` : "방이 생성되었어요.");
      if (id) await loadRoom(id);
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
      setRoomTitle(data.roomName || data.name || id);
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

  function toggleSlot(day, startMin) {
    const key = slotKey(day, startMin);
    setSelected((prev) =>
      prev.includes(key) ? prev.filter((item) => item !== key) : [...prev, key]
    );
  }

  function clearSelection() {
    setSelected([]);
  }

  async function saveSchedule(e) {
    e.preventDefault();
    if (!roomId.trim() || !nickname.trim()) {
      setStatus("방 ID와 닉네임을 입력해주세요.");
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
      setStatus(`${nickname.trim()}님의 시간표(${selected.length}칸)를 저장했어요!`);
    } catch {
      setStatus("시간표 저장 중 오류가 났어요. 네트워크 상태를 확인해주세요.");
    }
  }

  function pickSlot(key) {
    const members = summary[key]?.members ?? [];
    if (!members.length) return; // 아무도 없는 칸은 선택 안 함
    setPickedSlot((prev) => (prev === key ? null : key));
    setCopied(false);
  }

  const pickedMembers =
    pickedSlot && summary[pickedSlot]?.members?.length
      ? summary[pickedSlot].members
      : [];

  const activityLabel = activity === "밥" ? "같이 밥 먹기" : "같이 공부하기";

  // 신청 메시지 (백엔드 없이 공유용 텍스트 생성)
  const inviteMessage = pickedSlot
    ? `[공강 메이트 찾기] ${activityLabel} 신청!\n` +
      `시간: ${pickedSlot}\n` +
      `가능한 사람: ${pickedMembers.join(", ")}\n` +
      (nickname.trim() ? `신청자: ${nickname.trim()}\n` : "") +
      `이 시간에 ${activity === "밥" ? "같이 식사해요." : "같이 공부해요."}`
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

  const hoveredMembers =
    hovered && summary[hovered]?.members?.length ? summary[hovered].members : null;

  return (
    <div
      style={{
        maxWidth: 860,
        margin: "0 auto",
        padding: "48px 20px",
        fontFamily: "'Baloo 2', system-ui, -apple-system, sans-serif",
        fontSize: 15,
        color: "#4a3434",
        background: "linear-gradient(180deg, #fdf4f4 0%, #f6e4e4 100%)",
        minHeight: "100vh",
      }}
    >
      <header
        style={{
          marginBottom: 28,
          padding: "30px 28px",
          borderRadius: 24,
          background:
            "linear-gradient(135deg, #f0cccc 0%, #e3a5a5 55%, #d98f8f 100%)",
          border: "1px solid #e8bdbd",
          boxShadow: "0 10px 28px rgba(188, 92, 92, 0.22)",
          textAlign: "center",
        }}
      >
        <h1
          style={{
            margin: "0 0 8px",
            lineHeight: 1.2,
            fontSize: 34,
            fontWeight: 700,
            color: "#bc5c5c",
          }}
        >
          공강 메이트 찾기
        </h1>
        <p style={{ color: "#8a4a4a", margin: 0, lineHeight: 1.6, fontSize: 15 }}>
          모두가 가능한 시간을 한눈에. 방을 만들고 ID를 공유한 뒤, 각자 가능한 시간을 체크하세요.
        </p>
      </header>

      {status && (
        <p
          style={{
            position: "sticky",
            top: 12,
            zIndex: 10,
            background: "#faeaea",
            color: "#bc5c5c",
            padding: "12px 16px",
            borderRadius: 8,
            border: "1px solid #f0cccc",
            boxShadow: "0 4px 14px rgba(188, 92, 92, 0.2)",
            fontSize: 14,
          }}
        >
          {status}
        </p>
      )}

      <section style={cardStyle}>
        <h2 style={h2Style}>1. 방 만들기 / 불러오기</h2>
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
        {roomTitle && (
          <p style={{ marginTop: 10 }}>
            현재 방: <strong>{roomTitle}</strong>{" "}
            {roomId && (
              <span style={{ color: "#9a6a6a" }}>
                (ID: <code>{roomId}</code>)
              </span>
            )}
          </p>
        )}
      </section>

      <section style={cardStyle}>
        <h2 style={h2Style}>2. 내 가능 시간 선택</h2>
        <form onSubmit={saveSchedule}>
          <div style={{ display: "flex", gap: 8, marginBottom: 12, flexWrap: "wrap" }}>
            <input
              placeholder="닉네임"
              value={nickname}
              onChange={(e) => setNickname(e.target.value)}
              style={{ ...inputStyle, flex: "1 1 200px" }}
            />
            <button type="button" onClick={clearSelection} style={secondaryBtn}>
              선택 초기화
            </button>
            <button type="submit" style={primaryBtn}>
              내 시간표 저장 ({selected.length}칸)
            </button>
          </div>
          <p style={{ fontSize: 15, color: "#9a6a6a", marginTop: 0 }}>
            칸을 클릭해 가능한 시간을 선택하세요. 다시 클릭하면 해제됩니다.
          </p>
          <ScheduleTable
            mode="select"
            selected={selected}
            onToggle={toggleSlot}
          />
        </form>
      </section>

      <section style={cardStyle}>
        <h2 style={h2Style}>3. 전체 가능 시간 (겹침 현황)</h2>
        {maxCount <= 0 ? (
          <p style={{ color: "#9a6a6a" }}>
            아직 저장된 시간표가 없어요. 방을 만들거나 불러온 뒤 시간표를 저장해보세요.
          </p>
        ) : (
          <>
            <p style={{ marginTop: 0 }}>
              가장 많이 겹치는 시간 — <strong>{maxCount}명</strong>이 가능해요:
            </p>
            <ul style={{ margin: "0 0 14px", paddingLeft: 0, listStyle: "none" }}>
              {bestSlots.map(({ key, members }) => (
                <li
                  key={key}
                  style={{
                    padding: "10px 14px",
                    marginBottom: 6,
                    background: "#faeaea",
                    borderRadius: 8,
                    fontSize: 14,
                  }}
                >
                  <strong style={{ color: "#bc5c5c" }}>{key}</strong>
                  <span style={{ color: "#9a6a6a" }}>
                    {" "}— {members.length ? members.join(", ") : "참여자 정보 없음"}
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
            <div style={{ minHeight: 24, marginTop: 10, fontSize: 14 }}>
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
        <h2 style={h2Style}>4. 같이 밥 먹기 / 같이 공부하기 신청</h2>
        {!pickedSlot ? (
          <p style={{ color: "#9a6a6a" }}>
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
                background: "#fdf4f4",
                border: "1px solid #ecd3d3",
                borderRadius: 8,
                padding: 12,
                fontSize: 14,
                whiteSpace: "pre-wrap",
                fontFamily: "inherit",
                color: "#4a3434",
                margin: "0 0 12px",
              }}
            >
              {inviteMessage}
            </pre>

            <button type="button" onClick={copyInvite} style={primaryBtn}>
              {copied ? "복사됨!" : "신청 메시지 복사하기"}
            </button>
            <p style={{ fontSize: 14, color: "#9a6a6a", marginBottom: 0 }}>
              복사한 메시지를 단톡방·메신저에 붙여넣어 보내면 됩니다.
            </p>
          </>
        )}
      </section>
    </div>
  );
}

function ScheduleTable({ mode, selected = [], onToggle, summary = {}, maxCount = 0, onHover, onPick, pickedSlot }) {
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
              <td style={{ ...tdStyle, fontWeight: 600, whiteSpace: "nowrap", background: "#fdf4f4", color: "#8a5656" }}>
                {hourLabel(startMin)}
              </td>
              {DAYS.map((day) => {
                const key = slotKey(day, startMin);
                if (mode === "select") {
                  const active = selected.includes(key);
                  return (
                    <td
                      key={key}
                      onClick={() => onToggle(day, startMin)}
                      style={{
                        ...tdStyle,
                        cursor: "pointer",
                        textAlign: "center",
                        background: active ? "#a34a4a" : "#fdf4f4",
                        color: active ? "#fff" : "#dcb3b3",
                        fontWeight: active ? 700 : 400,
                        userSelect: "none",
                      }}
                    >
                      {active ? "가능" : ""}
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
                    onClick={() => count > 0 && onPick?.(key)}
                    style={{
                      ...tdStyle,
                      textAlign: "center",
                      background: heatColor(count, maxCount),
                      color: count > maxCount / 2 ? "#fff" : "#9a6a6a",
                      fontWeight: count > 0 ? 700 : 400,
                      cursor: count > 0 ? "pointer" : "default",
                      outline: isPicked ? "3px solid #c79a5a" : "none",
                      outlineOffset: isPicked ? "-3px" : "0",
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
  border: "1px solid #efd7d7",
  borderRadius: 18,
  padding: 24,
  marginBottom: 20,
  background: "#ffffff",
  boxShadow: "0 6px 20px rgba(188, 92, 92, 0.14)",
};

const h2Style = {
  fontSize: 18,
  marginTop: 0,
  marginBottom: 16,
  fontWeight: 700,
  color: "#bc5c5c",
};

const inputStyle = {
  flex: 1,
  padding: "10px 14px",
  border: "1px solid #e4c2c2",
  borderRadius: 8,
  fontSize: 15,
  fontFamily: "inherit",
  color: "#4a3434",
  background: "#fff",
  boxSizing: "border-box",
  outline: "none",
};

const primaryBtn = {
  padding: "10px 20px",
  background: "#bc5c5c",
  color: "#fff",
  border: "none",
  borderRadius: 8,
  cursor: "pointer",
  fontSize: 15,
  fontWeight: 600,
  fontFamily: "inherit",
};

const secondaryBtn = {
  padding: "10px 18px",
  background: "#fff",
  color: "#8a5656",
  border: "1px solid #e4c2c2",
  borderRadius: 8,
  cursor: "pointer",
  fontSize: 15,
  fontWeight: 500,
  fontFamily: "inherit",
};

const thStyle = {
  border: "1px solid #ecd3d3",
  padding: 10,
  background: "#fdf4f4",
  color: "#8a5656",
  fontSize: 14,
  fontWeight: 600,
};

const tdStyle = {
  border: "1px solid #ecd3d3",
  padding: "8px 6px",
  fontSize: 13,
};

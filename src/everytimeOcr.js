// 에브리타임 시간표 이미지에서 "수업이 있는 칸"을 색 기반으로 추정하는 유틸.
// - 서버/업로드 없이 브라우저 canvas 안에서만 동작한다.
// - 과목명 텍스트는 읽지 않는다. "칸이 배경과 다른 색으로 칠해졌는지"만 본다.
// - 에브리타임 시간표는 "빈칸 = 공강, 색칸 = 수업"이므로,
//   여기서 찾은 수업 칸의 '반대'가 모일 수 있는 가능 시간이 된다.
//
// 테마마다 과목 블록 색이 다르다(진한 색 ~ 아주 연한 파스텔). 고정 임계값으로는
// 파스텔 테마를 놓치므로, "이미지의 배경색"을 먼저 추정하고 그와의 '색 거리'로
// 칠해짐을 판정한다. 흰 배경이든 연한 톤이든 배경 대비 차이로 보면 테마에 둔감해진다.
//
// 반환값: 수업으로 판정된 칸의 { day(0=월..), row(0..rows-1) } 목록.
// 이 추정은 휴리스틱이라 완벽하지 않다. 호출부에서 사용자 보정을 전제로 쓴다.

// --- 색 유틸 ---------------------------------------------------------------

function brightness(r, g, b) {
  return Math.max(r, g, b) / 255; // 0~1
}

// 두 색의 거리(0~약441). RGB 유클리드 거리.
function colorDist(r1, g1, b1, r2, g2, b2) {
  const dr = r1 - r2;
  const dg = g1 - g2;
  const db = b1 - b2;
  return Math.sqrt(dr * dr + dg * dg + db * db);
}

// --- 배경색 추정 -----------------------------------------------------------
// 밝은 픽셀 중 가장 흔한 색을 배경으로 본다(에브리타임 빈칸은 흰색~아주 연한 톤).
// 거친 양자화(16단계)로 히스토그램을 만들어 최빈값을 찾는다.
function estimateBackground(data, width, height) {
  const buckets = new Map();
  for (let y = 0; y < height; y += 3) {
    for (let x = 0; x < width; x += 3) {
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      // 어두운 글자/선은 배경 후보에서 제외.
      if (brightness(r, g, b) < 0.75) continue;
      const key =
        ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4); // 각 채널 16단계
      const cur = buckets.get(key);
      if (cur) {
        cur.n++;
        cur.r += r;
        cur.g += g;
        cur.b += b;
      } else {
        buckets.set(key, { n: 1, r, g, b });
      }
    }
  }
  let best = null;
  for (const v of buckets.values()) {
    if (!best || v.n > best.n) best = v;
  }
  if (!best) return { r: 255, g: 255, b: 255 };
  return { r: best.r / best.n, g: best.g / best.n, b: best.b / best.n };
}

// --- 격자선 검출 -----------------------------------------------------------
// 에브리타임은 옅은 회색 격자선이 규칙적으로 있다. 이 선을 세로/가로 투영으로
// 찾으면 요일 헤더·시간축을 뺀 '데이터 영역'과 칸 경계를 정확히 잡을 수 있다.
// 색 블록의 경계 박스로 영역을 추정하던 이전 방식은 헤더/축 글자까지 포함돼
// 격자가 밀리는 문제가 있었다.

function isGridLine(r, g, b) {
  const max = Math.max(r, g, b) / 255;
  const min = Math.min(r, g, b) / 255;
  const sat = max === 0 ? 0 : (max - min) / max;
  // 옅은 회색(연한 격자선). 흰 배경(≈1)과 진한 색/글자는 제외.
  return max > 0.82 && max < 0.97 && sat < 0.12;
}

// 한 축(세로선이면 각 x열, 가로선이면 각 y행)의 격자선 점수를 구한다.
function lineScores(data, width, height, axis) {
  const n = axis === "col" ? width : height;
  const m = axis === "col" ? height : width;
  const score = new Array(n).fill(0);
  for (let p = 0; p < n; p++) {
    let c = 0;
    for (let q = 0; q < m; q += 2) {
      const x = axis === "col" ? p : q;
      const y = axis === "col" ? q : p;
      const i = (y * width + x) * 4;
      if (isGridLine(data[i], data[i + 1], data[i + 2])) c++;
    }
    score[p] = c;
  }
  return score;
}

// 점수 배열에서 피크(국소 최대 & 임계 이상) 위치를 뽑는다. 인접 피크는 병합.
function findPeaks(score, minFrac = 0.6, minGap = 10) {
  const maxv = Math.max(...score);
  if (maxv <= 0) return [];
  const thr = maxv * minFrac;
  const res = [];
  for (let i = 1; i < score.length - 1; i++) {
    if (score[i] >= thr && score[i] >= score[i - 1] && score[i] >= score[i + 1]) {
      if (res.length && i - res[res.length - 1] < minGap) continue;
      res.push(i);
    }
  }
  return res;
}

// 격자선으로 데이터 영역과 칸 크기를 추정한다.
// 반환: { x0, y0, cellW, cellH, days, rows } (실패 시 null)
function detectGrid(data, width, height) {
  const cols = findPeaks(lineScores(data, width, height, "col"), 0.6, width * 0.02);
  const rowsLines = findPeaks(lineScores(data, width, height, "row"), 0.6, height * 0.02);
  if (cols.length < 3 || rowsLines.length < 3) return null;

  // 바깥 테두리(맨 처음/끝 선)를 뺀 내부 선 간격으로 셀 크기를 구한다.
  // 세로선: 요일 열 경계. 간격이 하루 폭.
  const colGaps = [];
  for (let i = 1; i < cols.length; i++) colGaps.push(cols[i] - cols[i - 1]);
  // 가로선: 보통 1시간 간격. 30분 칸은 그 절반.
  const rowGaps = [];
  for (let i = 1; i < rowsLines.length; i++) rowGaps.push(rowsLines[i] - rowsLines[i - 1]);

  const dayW = median(colGaps);
  const hourH = median(rowGaps);
  if (!dayW || !hourH) return null;

  // 데이터 영역의 왼쪽/위쪽 시작 = 요일/시간축을 뺀 첫 내부 경계선.
  // 세로선 중 간격이 dayW에 가까운 '규칙적 구간'의 시작을 데이터 시작으로 본다.
  const x0 = firstRegularStart(cols, dayW);
  const y0 = firstRegularStart(rowsLines, hourH);

  const days = Math.max(1, Math.round((lastRegularEnd(cols, dayW) - x0) / dayW));
  const hours = Math.max(1, Math.round((lastRegularEnd(rowsLines, hourH) - y0) / hourH));
  const rows = hours * 2; // 30분 칸

  return { x0, y0, cellW: dayW, cellH: hourH / 2, days, rows };
}

function median(arr) {
  if (!arr.length) return 0;
  const s = [...arr].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

// 간격이 step에 가까운(±25%) 규칙적 구간이 시작되는 첫 선 위치.
function firstRegularStart(lines, step) {
  for (let i = 0; i < lines.length - 1; i++) {
    const gap = lines[i + 1] - lines[i];
    if (Math.abs(gap - step) <= step * 0.25) return lines[i];
  }
  return lines[0];
}

// 규칙적 구간이 끝나는 마지막 선 위치.
function lastRegularEnd(lines, step) {
  for (let i = lines.length - 1; i > 0; i--) {
    const gap = lines[i] - lines[i - 1];
    if (Math.abs(gap - step) <= step * 0.25) return lines[i];
  }
  return lines[lines.length - 1];
}

// 한 칸이 배경과 다른 색으로 "칠해진" 면적 비율.
function paintedRatio(data, width, bg, cx0, cy0, cx1, cy1) {
  const steps = 5;
  let painted = 0;
  let total = 0;
  const padX = (cx1 - cx0) * 0.22;
  const padY = (cy1 - cy0) * 0.22;
  for (let sy = 0; sy <= steps; sy++) {
    for (let sx = 0; sx <= steps; sx++) {
      const x = Math.round(cx0 + padX + ((cx1 - cx0 - 2 * padX) * sx) / steps);
      const y = Math.round(cy0 + padY + ((cy1 - cy0 - 2 * padY) * sy) / steps);
      const i = (y * width + x) * 4;
      const r = data[i];
      const g = data[i + 1];
      const b = data[i + 2];
      total++;
      // 과목명 글자는 어둡다 → 블록 안의 글자 픽셀은 "칠해짐"으로 쳐도 무방.
      if (brightness(r, g, b) < 0.4) {
        painted++;
        continue;
      }
      // 배경과 색 거리가 충분하면 칠해진 것.
      if (colorDist(r, g, b, bg.r, bg.g, bg.b) >= 22) painted++;
    }
  }
  return total ? painted / total : 0;
}

/**
 * 이미지에서 수업 칸을 추정한다.
 * @param {HTMLImageElement} img 로드 완료된 이미지
 * @param {object} opts
 * @param {number} opts.days 요일 수 (기본 5: 월~금)
 * @param {number} opts.rows 30분 칸 행 수 (기본 24: 09:00~21:00)
 * @returns {{busy: Array<{day:number,row:number}>, ok:boolean, reason?:string, bg?:object}}
 */
export function detectBusyCells(img, { days = 5, rows = 24 } = {}) {
  const maxW = 1000; // 과도하게 큰 이미지는 축소해 처리.
  const scale = img.naturalWidth > maxW ? maxW / img.naturalWidth : 1;
  const width = Math.round(img.naturalWidth * scale);
  const height = Math.round(img.naturalHeight * scale);

  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });
  if (!ctx) return { busy: [], ok: false, reason: "canvas-unsupported" };
  ctx.drawImage(img, 0, 0, width, height);

  let data;
  try {
    data = ctx.getImageData(0, 0, width, height).data;
  } catch {
    // 외부 출처 이미지면 CORS로 막힐 수 있다. 로컬 업로드 파일은 문제없음.
    return { busy: [], ok: false, reason: "cors" };
  }

  return detectBusyFromPixels(data, width, height, { days, rows });
}

/**
 * 디코딩된 RGBA 픽셀 배열에서 수업 칸을 추정한다.
 * 브라우저 canvas와 Node 테스트가 같은 로직을 쓰도록 분리했다.
 * @param {Uint8ClampedArray|Uint8Array} data RGBA 순서의 픽셀
 * @param {number} width
 * @param {number} height
 */
export function detectBusyFromPixels(data, width, height, opts = {}) {
  const bg = estimateBackground(data, width, height);

  const grid = detectGrid(data, width, height);
  if (!grid) return { busy: [], ok: false, reason: "no-grid", bg };

  // 호출부가 요일/행 수를 강제하면 그 값을 쓰고, 아니면 검출값을 쓴다.
  const days = opts.days ?? grid.days;
  const rows = opts.rows ?? grid.rows;

  const busy = [];
  for (let day = 0; day < days; day++) {
    for (let row = 0; row < rows; row++) {
      const cx0 = grid.x0 + grid.cellW * day;
      const cy0 = grid.y0 + grid.cellH * row;
      const cx1 = cx0 + grid.cellW;
      const cy1 = cy0 + grid.cellH;
      const ratio = paintedRatio(data, width, bg, cx0, cy0, cx1, cy1);
      if (ratio >= 0.5) busy.push({ day, row });
    }
  }
  return { busy, ok: true, bg, grid };
}

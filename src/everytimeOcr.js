// 에브리타임 시간표 이미지에서 "수업이 있는 칸"을 색 기반으로 추정하는 유틸.
// - 서버/업로드 없이 브라우저 canvas 안에서만 동작한다.
// - 과목명 텍스트는 읽지 않는다. "칸이 색으로 칠해졌는지"만 판별한다.
// - 에브리타임 시간표는 "빈칸 = 공강, 색칸 = 수업"이므로,
//   여기서 찾은 수업 칸의 '반대'가 모일 수 있는 가능 시간이 된다.
//
// 반환값: 수업으로 판정된 칸의 { dayIndex(0=월..4=금), rowIndex(0..rows-1) } 목록.
// 격자 좌표는 이미지마다 다르므로, 색이 칠해진 영역의 경계 박스로 격자를 추정한다.
// 이 추정은 휴리스틱이라 완벽하지 않다. 호출부에서 사용자 보정을 전제로 쓴다.

// 픽셀이 "칠해졌는지"(= 흰색/연회색 배경이나 격자선이 아닌지) 판정.
// 에브리타임 과목 블록은 채도가 어느 정도 있는 색이다.
function isFilled(r, g, b) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max === 0 ? 0 : (max - min) / max; // 0~1
  const bright = max / 255; // 0~1
  // 거의 흰색(배경)과 아주 연한 회색(격자선)은 제외.
  if (bright > 0.93 && sat < 0.12) return false;
  // 검은 글자/진한 선도 제외(블록은 보통 중간 밝기의 채도 있는 색).
  if (bright < 0.18) return false;
  // 채도가 충분하거나, 중간 밝기의 뚜렷한 색이면 수업 블록으로 본다.
  return sat > 0.18;
}

// 색이 칠해진 픽셀들의 경계 박스를 찾아 시간표 격자 영역을 추정한다.
function findGridBox(data, width, height) {
  let minX = width;
  let minY = height;
  let maxX = 0;
  let maxY = 0;
  let found = false;
  // 성능을 위해 2px 간격으로 스캔.
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      const i = (y * width + x) * 4;
      if (isFilled(data[i], data[i + 1], data[i + 2])) {
        found = true;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (!found) return null;
  return { minX, minY, maxX, maxY };
}

// 한 칸 안에서 여러 점을 샘플링해 "칠해진 비율"을 구한다.
function filledRatio(data, width, cx0, cy0, cx1, cy1) {
  const steps = 4;
  let filled = 0;
  let total = 0;
  const padX = (cx1 - cx0) * 0.2;
  const padY = (cy1 - cy0) * 0.2;
  for (let sy = 0; sy <= steps; sy++) {
    for (let sx = 0; sx <= steps; sx++) {
      const x = Math.round(cx0 + padX + ((cx1 - cx0 - 2 * padX) * sx) / steps);
      const y = Math.round(cy0 + padY + ((cy1 - cy0 - 2 * padY) * sy) / steps);
      const i = (y * width + x) * 4;
      total++;
      if (isFilled(data[i], data[i + 1], data[i + 2])) filled++;
    }
  }
  return total ? filled / total : 0;
}

/**
 * 이미지에서 수업 칸을 추정한다.
 * @param {HTMLImageElement} img 로드 완료된 이미지
 * @param {object} opts
 * @param {number} opts.days 요일 수 (기본 5: 월~금)
 * @param {number} opts.rows 30분 칸 행 수 (기본 24: 09:00~21:00)
 * @returns {{busy: Array<{day:number,row:number}>, ok:boolean, reason?:string}}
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

  const box = findGridBox(data, width, height);
  if (!box) return { busy: [], ok: false, reason: "empty" };

  const gridW = box.maxX - box.minX;
  const gridH = box.maxY - box.minY;
  // 너무 작으면 시간표가 아닐 가능성이 큼.
  if (gridW < width * 0.2 || gridH < height * 0.2) {
    return { busy: [], ok: false, reason: "too-small" };
  }

  const cellW = gridW / days;
  const cellH = gridH / rows;
  const busy = [];
  for (let day = 0; day < days; day++) {
    for (let row = 0; row < rows; row++) {
      const cx0 = box.minX + cellW * day;
      const cy0 = box.minY + cellH * row;
      const cx1 = cx0 + cellW;
      const cy1 = cy0 + cellH;
      const ratio = filledRatio(data, width, cx0, cy0, cx1, cy1);
      if (ratio >= 0.55) busy.push({ day, row });
    }
  }
  return { busy, ok: true };
}

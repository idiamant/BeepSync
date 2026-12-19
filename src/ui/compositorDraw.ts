import type {
  CornerPreset,
  GunshotAnalysisResult,
  LogoPlacement,
  OverlayPlacement,
  ShotTimerPosition,
  SplitsTablePosition,
} from '../types';

export interface OverlayBoxPixels {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Computes exact pixel coordinates of a proportional box inside a container of `stageW x stageH`,
 * preserving `aspect` (`width / height`).
 */
export function computeProportionalBoxPixels(
  stageW: number,
  stageH: number,
  aspect: number,
  normX: number,
  normY: number,
  widthRatio: number,
  minWidthRatio = 0.08,
): OverlayBoxPixels {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.05 ? aspect : 16 / 9;
  const width = Math.min(stageW, Math.max(stageW * minWidthRatio, stageW * widthRatio));
  const height = width / safeAspect;

  let finalW = width;
  let finalH = height;
  if (finalH > stageH * 0.94) {
    finalH = stageH * 0.94;
    finalW = finalH * safeAspect;
  }

  const maxX = Math.max(0, stageW - finalW);
  const maxY = Math.max(0, stageH - finalH);
  const x = Math.max(0, Math.min(maxX, normX * stageW));
  const y = Math.max(0, Math.min(maxY, normY * stageH));

  return { x, y, width: finalW, height: finalH };
}

export function computeOverlayBoxPixels(
  stageW: number,
  stageH: number,
  overlayAspect: number,
  placement: OverlayPlacement,
): OverlayBoxPixels {
  return computeProportionalBoxPixels(
    stageW,
    stageH,
    overlayAspect,
    placement.x,
    placement.y,
    placement.widthRatio,
    0.08,
  );
}

/**
 * Computes exact pixel coordinates of the transparent logo image on the composite stage,
 * anchored either to the full Main Video frame or on top of the Overlay PiP box.
 */
export function computeLogoBoxOnStage(
  stageW: number,
  stageH: number,
  overlayAspect: number,
  overlayPlacement: OverlayPlacement,
  logoAspect: number,
  logoPlacement: LogoPlacement,
): { box: OverlayBoxPixels; anchorRect: OverlayBoxPixels } {
  const anchorRect: OverlayBoxPixels =
    logoPlacement.anchor === 'overlay'
      ? computeOverlayBoxPixels(stageW, stageH, overlayAspect, overlayPlacement)
      : { x: 0, y: 0, width: stageW, height: stageH };

  const local = computeProportionalBoxPixels(
    anchorRect.width,
    anchorRect.height,
    logoAspect,
    logoPlacement.x,
    logoPlacement.y,
    logoPlacement.widthRatio,
    0.04,
  );

  return {
    anchorRect,
    box: {
      x: anchorRect.x + local.x,
      y: anchorRect.y + local.y,
      width: local.width,
      height: local.height,
    },
  };
}

function computePresetNormalizedCoords(
  preset: CornerPreset,
  containerW: number,
  containerH: number,
  boxW: number,
  boxH: number,
  marginRatio = 0.03,
): { x: number; y: number } {
  const marginX = containerW * marginRatio;
  const marginY = containerH * marginRatio;

  let px = 0;
  let py = 0;

  switch (preset) {
    case 'top-left':
      px = marginX;
      py = marginY;
      break;
    case 'top-center':
      px = (containerW - boxW) * 0.5;
      py = marginY;
      break;
    case 'top-right':
      px = containerW - boxW - marginX;
      py = marginY;
      break;
    case 'center':
      px = (containerW - boxW) * 0.5;
      py = (containerH - boxH) * 0.5;
      break;
    case 'bottom-left':
      px = marginX;
      py = containerH - boxH - marginY;
      break;
    case 'bottom-center':
      px = (containerW - boxW) * 0.5;
      py = containerH - boxH - marginY;
      break;
    case 'bottom-right':
      px = containerW - boxW - marginX;
      py = containerH - boxH - marginY;
      break;
  }

  const maxX = Math.max(0, containerW - boxW);
  const maxY = Math.max(0, containerH - boxH);

  return {
    x: containerW > 0 ? Math.max(0, Math.min(maxX, px)) / containerW : 0,
    y: containerH > 0 ? Math.max(0, Math.min(maxY, py)) / containerH : 0,
  };
}

/**
 * Computes normalized (x, y) placement for a named corner/edge/center preset on the Overlay video.
 */
export function applyCornerPreset(
  preset: CornerPreset,
  stageW: number,
  stageH: number,
  overlayAspect: number,
  current: OverlayPlacement,
): OverlayPlacement {
  const box = computeOverlayBoxPixels(stageW, stageH, overlayAspect, current);
  const coords = computePresetNormalizedCoords(
    preset,
    stageW,
    stageH,
    box.width,
    box.height,
    0.03,
  );
  return {
    ...current,
    x: coords.x,
    y: coords.y,
  };
}

/**
 * Computes normalized (x, y) placement for a named preset on the transparent Logo overlay
 * within its selected anchor container (Main frame or Overlay PiP box).
 */
export function applyLogoPreset(
  preset: CornerPreset,
  stageW: number,
  stageH: number,
  overlayAspect: number,
  overlayPlacement: OverlayPlacement,
  logoAspect: number,
  current: LogoPlacement,
): LogoPlacement {
  const { box, anchorRect } = computeLogoBoxOnStage(
    stageW,
    stageH,
    overlayAspect,
    overlayPlacement,
    logoAspect,
    current,
  );
  const coords = computePresetNormalizedCoords(
    preset,
    anchorRect.width,
    anchorRect.height,
    box.width,
    box.height,
    0.03,
  );
  return {
    ...current,
    x: coords.x,
    y: coords.y,
  };
}

export interface LogoRenderSpec {
  source: CanvasImageSource;
  aspect: number;
  placement: LogoPlacement;
}

export interface ShotTimerRenderSpec {
  analysis: GunshotAnalysisResult;
  position: ShotTimerPosition;
  showSplits?: boolean;
  splitsPosition?: SplitsTablePosition;
  /** Current timestamp in seconds on the Main Video timeline */
  tMain: number;
}

export type SplitRowTone = 'first' | 'fast' | 'slow' | 'normal';

export interface SplitTableRow {
  /** 1-based shot number (1, 2, 3, ..., N) */
  shotNumber: number;
  /** '1ST' for Shot #1, '#2', '#3', ... for subsequent shots */
  shotLabel: string;
  /** Split time in seconds formatted to hundredths (e.g. '2.27', '0.56') */
  splitText: string;
  /** Cumulative elapsed time from beep formatted to hundredths (e.g. '2.27', '2.83') */
  totalText: string;
  /** Visual highlight tone ('first' gold bar, 'fast' green, 'slow' coral-red, 'normal' white) */
  tone: SplitRowTone;
  /** True for the newest shot row at the bottom of the rolling table */
  isLatest: boolean;
}

export const MAX_VISIBLE_SPLITS = 4;

export interface ShotTimerFrameState {
  status: 'standby' | 'running' | 'stopped';
  displaySeconds: number;
  formattedTime: string;
  shotCount: number;
  totalShots: number;
  latestSplitLabel: string | null;
  shotFlashAlpha: number;
  /** Rolling FIFO queue of up to the last 4 fired shots (oldest at top, newest added at bottom) */
  visibleSplits: SplitTableRow[];
}

/**
 * Computes the running timer value, shot count, rolling 4-shot splits table, and stop-at-last-shot
 * state for a frame at `tMain`.
 */
export function computeShotTimerFrameState(
  tMain: number,
  analysis: GunshotAnalysisResult,
): ShotTimerFrameState {
  const { beepTimeMain, shots, lastShotTime } = analysis;
  const totalShots = shots.length;

  let shotCount = 0;
  for (let i = 0; i < totalShots; i++) {
    if (shots[i].time <= tMain + 0.0005) {
      shotCount = i + 1;
    } else {
      break;
    }
  }

  let status: 'standby' | 'running' | 'stopped' = 'running';
  let displaySeconds = 0;

  if (tMain < beepTimeMain - 0.0005) {
    status = 'standby';
    displaySeconds = 0;
  } else if (lastShotTime !== null && tMain >= lastShotTime - 0.0005) {
    status = 'stopped';
    displaySeconds = Math.max(0, lastShotTime - beepTimeMain);
  } else {
    status = 'running';
    displaySeconds = Math.max(0, tMain - beepTimeMain);
  }

  let latestSplitLabel: string | null = null;
  let shotFlashAlpha = 0;

  if (shotCount > 0) {
    const latest = shots[shotCount - 1];
    latestSplitLabel =
      shotCount === 1
        ? `1ST ${latest.split.toFixed(2)}s`
        : `SPLIT ${latest.split.toFixed(2)}s`;

    const sinceShot = tMain - latest.time;
    if (sinceShot >= 0 && sinceShot <= 0.14) {
      shotFlashAlpha = 1 - sinceShot / 0.14;
    }
  }

  // Build rolling last-4 splits FIFO table (newest added at bottom, oldest evicted from top)
  const visibleSplits: SplitTableRow[] = [];
  if (shotCount > 0) {
    let minPostDrawSplit = Infinity;
    let maxPostDrawSplit = -Infinity;
    const postDrawCount = Math.max(0, shotCount - 1);

    for (let i = 1; i < shotCount; i++) {
      const sp = shots[i].split;
      if (sp < minPostDrawSplit) minPostDrawSplit = sp;
      if (sp > maxPostDrawSplit) maxPostDrawSplit = sp;
    }

    const windowStart = Math.max(0, shotCount - MAX_VISIBLE_SPLITS);
    for (let idx = windowStart; idx < shotCount; idx++) {
      const shotNumber = idx + 1;
      const s = shots[idx];
      let tone: SplitRowTone = 'normal';

      if (shotNumber === 1) {
        tone = 'first';
      } else if (
        s.split >= 1.0 ||
        (postDrawCount >= 3 &&
          maxPostDrawSplit - minPostDrawSplit >= 0.25 &&
          s.split >= maxPostDrawSplit - 0.005 &&
          s.split >= 0.75)
      ) {
        tone = 'slow';
      } else if (
        s.split <= 0.26 ||
        (postDrawCount >= 1 && s.split <= minPostDrawSplit + 0.005)
      ) {
        tone = 'fast';
      }

      visibleSplits.push({
        shotNumber,
        shotLabel: shotNumber === 1 ? '1ST' : `#${shotNumber}`,
        splitText: s.split.toFixed(2),
        totalText: s.elapsedFromBeep.toFixed(2),
        tone,
        isLatest: idx === shotCount - 1,
      });
    }
  }

  return {
    status,
    displaySeconds,
    formattedTime: `${displaySeconds.toFixed(2)}s`,
    shotCount,
    totalShots,
    latestSplitLabel,
    shotFlashAlpha,
    visibleSplits,
  };
}

function computeHudBoxCoords(
  position: ShotTimerPosition,
  outW: number,
  outH: number,
  boxW: number,
  boxH: number,
  marginX: number,
  marginY: number,
): { x: number; y: number } {
  switch (position) {
    case 'top-left':
      return { x: marginX, y: marginY };
    case 'top-center':
      return { x: Math.round((outW - boxW) * 0.5), y: marginY };
    case 'top-right':
      return { x: outW - boxW - marginX, y: marginY };
    case 'bottom-left':
      return { x: marginX, y: outH - boxH - marginY };
    case 'bottom-center':
      return { x: Math.round((outW - boxW) * 0.5), y: outH - boxH - marginY };
    case 'bottom-right':
      return { x: outW - boxW - marginX, y: outH - boxH - marginY };
  }
}

function drawSplitsTableHud(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  outW: number,
  outH: number,
  unit: number,
  state: ShotTimerFrameState,
  timerRect: { x: number; y: number; width: number; height: number },
  timerPos: ShotTimerPosition,
  splitsPos: SplitsTablePosition,
): void {
  const rows = state.visibleSplits;
  if (rows.length === 0) return;

  const monoStack = `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace`;
  const sansStack = `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;

  const padX = Math.round(12 * unit);
  const padY = Math.round(9 * unit);
  const radius = Math.round(12 * unit);
  const headerFontSize = Math.max(9, Math.round(9.8 * unit));
  const headerH = Math.round(17 * unit);
  const rowH = Math.round(25 * unit);
  const rowGap = Math.round(3 * unit);
  const splitFontSize = Math.max(12, Math.round(17 * unit));
  const subFontSize = Math.max(10, Math.round(13 * unit));

  const tableW = Math.max(timerRect.width, Math.round(192 * unit));
  const tableH = Math.round(
    padY * 2 + headerH + rows.length * rowH + Math.max(0, rows.length - 1) * rowGap,
  );

  const marginX = Math.round(outW * 0.03);
  const marginY = Math.round(outH * 0.03);
  const stackGap = Math.round(10 * unit);

  let tableX = marginX;
  let tableY = marginY;

  if (splitsPos === 'with-timer') {
    if (timerPos.endsWith('right')) {
      tableX = timerRect.x + timerRect.width - tableW;
    } else if (timerPos.endsWith('left')) {
      tableX = timerRect.x;
    } else {
      tableX = Math.round((outW - tableW) * 0.5);
    }

    if (timerPos.startsWith('bottom')) {
      tableY = Math.max(marginY, timerRect.y - stackGap - tableH);
    } else {
      tableY = Math.min(outH - tableH - marginY, timerRect.y + timerRect.height + stackGap);
    }
  } else {
    const coords = computeHudBoxCoords(splitsPos, outW, outH, tableW, tableH, marginX, marginY);
    tableX = coords.x;
    tableY = coords.y;
  }

  ctx.save();

  // Glass backing + drop shadow
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.52)';
  ctx.shadowBlur = Math.round(15 * unit);
  ctx.shadowOffsetY = Math.round(4 * unit);
  ctx.beginPath();
  ctx.roundRect(tableX, tableY, tableW, tableH, radius);
  ctx.fillStyle = 'rgba(9, 13, 24, 0.84)';
  ctx.fill();
  ctx.restore();

  // Subtle card border
  ctx.beginPath();
  ctx.roundRect(tableX, tableY, tableW, tableH, radius);
  ctx.lineWidth = Math.max(1.2, 1.6 * unit);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.stroke();

  const colLeftX = tableX + padX;
  const colSplitCenterX = Math.round(tableX + tableW * 0.5);
  const colTotalRightX = tableX + tableW - padX;

  // Column headers: # | SPLIT | TOTAL
  const headerTopY = tableY + padY;
  ctx.font = `700 ${headerFontSize}px ${sansStack}`;
  ctx.fillStyle = '#94a3b8';
  ctx.textBaseline = 'top';

  ctx.textAlign = 'left';
  ctx.fillText('#', colLeftX, headerTopY);

  ctx.textAlign = 'center';
  ctx.fillText('SPLIT', colSplitCenterX, headerTopY);

  ctx.textAlign = 'right';
  ctx.fillText('TOTAL', colTotalRightX, headerTopY);

  // Thin divider under header
  const dividerY = Math.round(headerTopY + headerFontSize + 4 * unit);
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.2)';
  ctx.lineWidth = Math.max(1, Math.round(1 * unit));
  ctx.beginPath();
  ctx.moveTo(tableX + padX * 0.75, dividerY);
  ctx.lineTo(tableX + tableW - padX * 0.75, dividerY);
  ctx.stroke();

  // Render up to 4 rolling rows (oldest at top -> newest at bottom)
  const rowsStartY = tableY + padY + headerH;
  const rowPillInset = Math.round(5 * unit);
  const rowPillRadius = Math.round(5.5 * unit);

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const rowY = rowsStartY + i * (rowH + rowGap);
    const rowMidY = Math.round(rowY + rowH * 0.5);

    if (row.tone === 'first') {
      // Gold highlight pill bar for 1ST shot (matches reference practical-shooting broadcast HUD)
      ctx.beginPath();
      ctx.roundRect(
        tableX + rowPillInset,
        rowY,
        tableW - rowPillInset * 2,
        rowH,
        rowPillRadius,
      );
      ctx.fillStyle = 'rgba(234, 179, 8, 0.92)';
      ctx.fill();
    } else if (row.isLatest && state.shotFlashAlpha > 0.03) {
      // Brief arrival highlight on newly added bottom row
      ctx.beginPath();
      ctx.roundRect(
        tableX + rowPillInset,
        rowY,
        tableW - rowPillInset * 2,
        rowH,
        rowPillRadius,
      );
      ctx.fillStyle = `rgba(52, 211, 153, ${(0.22 * state.shotFlashAlpha).toFixed(2)})`;
      ctx.fill();
    } else if (i % 2 === 1) {
      ctx.beginPath();
      ctx.roundRect(
        tableX + rowPillInset,
        rowY,
        tableW - rowPillInset * 2,
        rowH,
        rowPillRadius,
      );
      ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
      ctx.fill();
    }

    ctx.textBaseline = 'middle';

    // Col 1: Shot label ('1ST', '#2', '#3', ...)
    ctx.textAlign = 'left';
    ctx.font = `700 ${subFontSize}px ${monoStack}`;
    ctx.fillStyle = row.tone === 'first' ? '#0f172a' : '#94a3b8';
    ctx.fillText(row.shotLabel, colLeftX, rowMidY);

    // Col 2: Split duration ('2.27', '0.56', '1.16', ...)
    ctx.textAlign = 'center';
    ctx.font = `800 ${splitFontSize}px ${monoStack}`;
    if (row.tone === 'first') {
      ctx.fillStyle = '#0f172a';
    } else if (row.tone === 'fast') {
      ctx.fillStyle = '#22c55e';
    } else if (row.tone === 'slow') {
      ctx.fillStyle = '#f87171';
    } else {
      ctx.fillStyle = '#f8fafc';
    }
    ctx.fillText(row.splitText, colSplitCenterX, rowMidY);

    // Col 3: Cumulative total time ('2.27', '2.83', '3.99', ...)
    ctx.textAlign = 'right';
    ctx.font = `${row.tone === 'first' ? 700 : 600} ${subFontSize}px ${monoStack}`;
    ctx.fillStyle = row.tone === 'first' ? '#0f172a' : '#cbd5e1';
    ctx.fillText(row.totalText, colTotalRightX, rowMidY);
  }

  ctx.restore();
}

function drawShotTimerHud(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  outW: number,
  outH: number,
  spec: ShotTimerRenderSpec,
): void {
  const state = computeShotTimerFrameState(spec.tMain, spec.analysis);
  const unit = Math.max(0.55, Math.min(outW, outH) / 720);

  const padX = Math.round(16 * unit);
  const padY = Math.round(11 * unit);
  const colGap = Math.round(16 * unit);
  const radius = Math.round(13 * unit);

  const labelFontSize = Math.max(9, Math.round(10.5 * unit));
  const digitFontSize = Math.max(18, Math.round(30 * unit));
  const subFontSize = Math.max(9, Math.round(10.5 * unit));

  const monoStack = `ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", monospace`;
  const sansStack = `system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;

  ctx.save();

  // Measure column widths using widest expected template so card width never jitters between frames
  ctx.font = `800 ${digitFontSize}px ${monoStack}`;
  const timeTemplate = state.displaySeconds >= 100 ? '000.00s' : '00.00s';
  const actualTimeStr =
    state.displaySeconds < 10 && state.status !== 'standby'
      ? `0${state.formattedTime}`
      : state.status === 'standby'
        ? '00.00s'
        : state.formattedTime;
  const timeColW = Math.max(
    ctx.measureText(timeTemplate).width,
    ctx.measureText(actualTimeStr).width,
    Math.round(78 * unit),
  );

  const shotsTemplate = state.totalShots >= 10 ? '00' : '0';
  const shotsStr = String(state.shotCount);
  const shotsColW = Math.max(
    ctx.measureText(shotsTemplate).width,
    ctx.measureText(shotsStr).width,
    Math.round(48 * unit),
  );

  const cardW = Math.round(padX * 2 + timeColW + colGap * 2 + 2 + shotsColW);
  const hasSubRow = true;
  const cardH = Math.round(
    padY * 2 + labelFontSize + 4 * unit + digitFontSize + (hasSubRow ? subFontSize + 7 * unit : 0),
  );

  const marginX = Math.round(outW * 0.03);
  const marginY = Math.round(outH * 0.03);
  let x = marginX;
  let y = marginY;

  switch (spec.position) {
    case 'top-left':
      x = marginX;
      y = marginY;
      break;
    case 'top-center':
      x = Math.round((outW - cardW) * 0.5);
      y = marginY;
      break;
    case 'top-right':
      x = outW - cardW - marginX;
      y = marginY;
      break;
    case 'bottom-left':
      x = marginX;
      y = outH - cardH - marginY;
      break;
    case 'bottom-center':
      x = Math.round((outW - cardW) * 0.5);
      y = outH - cardH - marginY;
      break;
    case 'bottom-right':
      x = outW - cardW - marginX;
      y = outH - cardH - marginY;
      break;
  }

  // Drop shadow + glass backing
  ctx.save();
  ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = Math.round(16 * unit);
  ctx.shadowOffsetY = Math.round(4 * unit);
  ctx.beginPath();
  ctx.roundRect(x, y, cardW, cardH, radius);
  ctx.fillStyle = 'rgba(9, 13, 24, 0.86)';
  ctx.fill();
  ctx.restore();

  // Subtle flash border on shot or gold lock border when stopped at final shot
  ctx.beginPath();
  ctx.roundRect(x, y, cardW, cardH, radius);
  ctx.lineWidth = Math.max(1.5, 2 * unit);
  if (state.status === 'stopped') {
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.88)';
  } else if (state.shotFlashAlpha > 0.02) {
    ctx.strokeStyle = `rgba(52, 211, 153, ${(0.3 + 0.65 * state.shotFlashAlpha).toFixed(2)})`;
  } else {
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.2)';
  }
  ctx.stroke();

  const contentTop = y + padY;
  const dividerX = Math.round(x + padX + timeColW + colGap);
  const rightColX = dividerX + colGap;

  // Vertical divider
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.24)';
  ctx.lineWidth = Math.max(1, Math.round(1.2 * unit));
  ctx.beginPath();
  ctx.moveTo(dividerX, contentTop + 2 * unit);
  ctx.lineTo(dividerX, y + cardH - padY - 2 * unit);
  ctx.stroke();

  // Labels
  ctx.textBaseline = 'top';
  ctx.font = `700 ${labelFontSize}px ${sansStack}`;
  if (state.status === 'standby') {
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('STANDBY', x + padX, contentTop);
  } else if (state.status === 'stopped') {
    ctx.fillStyle = '#facc15';
    ctx.fillText('FINAL TIME', x + padX, contentTop);
  } else {
    ctx.fillStyle = '#38bdf8';
    ctx.fillText('TIME', x + padX, contentTop);
  }

  ctx.fillStyle = state.shotFlashAlpha > 0.05 ? '#fde047' : '#34d399';
  ctx.fillText('SHOTS', rightColX, contentTop);

  // Main Digits
  const digitsY = Math.round(contentTop + labelFontSize + 4 * unit);
  ctx.font = `800 ${digitFontSize}px ${monoStack}`;
  ctx.fillStyle =
    state.status === 'stopped'
      ? '#facc15'
      : state.status === 'standby'
        ? '#cbd5e1'
        : '#f8fafc';
  ctx.fillText(actualTimeStr, x + padX, digitsY);

  ctx.fillStyle = state.shotFlashAlpha > 0.05 ? '#fde047' : '#f8fafc';
  ctx.fillText(shotsStr, rightColX, digitsY);

  // Bottom sub-status line (split / standby / stopped)
  const subY = Math.round(digitsY + digitFontSize + 5 * unit);
  ctx.font = `600 ${subFontSize}px ${monoStack}`;
  if (state.status === 'standby') {
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('WAIT FOR BEEP', x + padX, subY);
  } else if (state.latestSplitLabel) {
    ctx.fillStyle = state.status === 'stopped' ? '#fde047' : '#94a3b8';
    const suffix = state.status === 'stopped' ? `${state.latestSplitLabel} · STOP` : state.latestSplitLabel;
    ctx.fillText(suffix, x + padX, subY);
  } else {
    ctx.fillStyle = '#94a3b8';
    ctx.fillText('BEEP ▶ RUNNING', x + padX, subY);
  }

  ctx.restore();

  if (spec.showSplits !== false) {
    drawSplitsTableHud(
      ctx,
      outW,
      outH,
      unit,
      state,
      { x, y, width: cardW, height: cardH },
      spec.position,
      spec.splitsPosition ?? 'with-timer',
    );
  }
}

/**
 * Renders a single composite frame (Main background + styled PiP Overlay + optional transparent Logo)
 * identically on both HTMLCanvasElement and OffscreenCanvas.
 */
export function drawCompositeFrame(
  ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  outW: number,
  outH: number,
  mainSource: CanvasImageSource | null,
  overlaySource: CanvasImageSource | null,
  overlayAspect: number,
  placement: OverlayPlacement,
  logo?: LogoRenderSpec | null,
  shotTimer?: ShotTimerRenderSpec | null,
): void {
  ctx.save();
  ctx.fillStyle = '#090b10';
  ctx.fillRect(0, 0, outW, outH);

  if (mainSource) {
    ctx.drawImage(mainSource, 0, 0, outW, outH);
  }

  if (overlaySource && placement.opacity > 0.005) {
    const box = computeOverlayBoxPixels(outW, outH, overlayAspect, placement);
    const scaleFactor = outH / 1080;
    const radius = Math.min(
      Math.min(box.width, box.height) * 0.48,
      Math.max(0, placement.borderRadius * scaleFactor),
    );
    const borderPx = Math.max(0, placement.borderWidth * scaleFactor);

    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, placement.opacity));

    if (placement.shadow) {
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.52)';
      ctx.shadowBlur = Math.max(6, 22 * scaleFactor);
      ctx.shadowOffsetY = Math.max(2, 6 * scaleFactor);
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.width, box.height, radius);
      ctx.fillStyle = '#000';
      ctx.fill();
      ctx.restore();
    }

    ctx.beginPath();
    ctx.roundRect(box.x, box.y, box.width, box.height, radius);
    ctx.clip();

    const brightness = placement.brightness ?? 1;
    const hasFilterSupport = 'filter' in ctx && typeof ctx.filter === 'string';
    if (Math.abs(brightness - 1) > 0.005 && hasFilterSupport) {
      ctx.filter = `brightness(${brightness})`;
    }
    ctx.drawImage(overlaySource, box.x, box.y, box.width, box.height);
    if (hasFilterSupport) {
      ctx.filter = 'none';
    } else if (brightness < 0.995) {
      // Fallback darkening pass for older engines without CanvasRenderingContext2D.filter
      ctx.fillStyle = `rgba(0, 0, 0, ${Math.min(0.6, 1 - brightness)})`;
      ctx.fillRect(box.x, box.y, box.width, box.height);
    }
    ctx.restore();

    if (borderPx > 0.25) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, placement.opacity));
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.width, box.height, radius);
      ctx.lineWidth = borderPx;
      ctx.strokeStyle = placement.borderColor || '#ffffff';
      ctx.stroke();
      ctx.restore();
    }
  }

  // Draw transparent Logo overlay on top (preserving full alpha channel transparency)
  if (logo && logo.placement.opacity > 0.005) {
    const shouldRenderLogo =
      logo.placement.anchor === 'main' || overlaySource !== null;

    if (shouldRenderLogo) {
      const { box: logoBox } = computeLogoBoxOnStage(
        outW,
        outH,
        overlayAspect,
        placement,
        logo.aspect,
        logo.placement,
      );

      ctx.save();
      ctx.globalAlpha = Math.max(0, Math.min(1, logo.placement.opacity));
      ctx.drawImage(logo.source, logoBox.x, logoBox.y, logoBox.width, logoBox.height);
      ctx.restore();
    }
  }

  // Export-only Shot Timer & Gunshot Counter HUD layer
  if (shotTimer) {
    drawShotTimerHud(ctx, outW, outH, shotTimer);
  }

  ctx.restore();
}

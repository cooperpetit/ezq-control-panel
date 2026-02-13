import { useEffect, useMemo, useRef, useState } from 'react';
import ezqLogoTransparent from '../assets/EZQ-logo-transparent (2).png';

const DEFAULT_PROFILE_SEGMENTS = {
  gp: [
    { type: 'RAMP', duration_s: 5 },
    { type: 'HOLD', duration_s: 150, throttle_pct: 100 },
    { type: 'RAMP', duration_s: 2.5 },
  ],
  fan: [
    { type: 'HOLD', duration_s: 60, throttle_pct: 0 },
    { type: 'HOLD', duration_s: 90, throttle_pct: 10 },
    { type: 'RAMP', duration_s: 15 },
    { type: 'HOLD', duration_s: 210, throttle_pct: 100 },
  ],
};

const TRACKS = [
  { key: 'gp', title: 'Glow Plug', className: 'gp' },
  { key: 'fan', title: 'Blower Fan', className: 'fan' },
];

const CHART_COLOR_VARS = {
  gridMajor: '--chart-grid-major',
  gridMinor: '--chart-grid-minor',
  axisText: '--chart-axis-text',
  axisBorder: '--chart-axis-border',
  gpFill: '--chart-gp-fill',
  gpStroke: '--chart-gp-stroke',
  fanFill: '--chart-fan-fill',
  fanStroke: '--chart-fan-stroke',
  axisLabel: '--chart-axis-label',
};
const PROFILE_SCHEMA = 'ezq-profile/v1';

function readCssColor(styles, name) {
  return styles.getPropertyValue(name).trim();
}

function cloneModel(model) {
  if (typeof structuredClone === 'function') {
    return structuredClone(model);
  }

  return JSON.parse(JSON.stringify(model));
}

function clamp(n, lo, hi) {
  return Math.max(lo, Math.min(hi, n));
}

let segmentSeed = 0;
function nextSegmentId() {
  segmentSeed += 1;
  return `seg_${segmentSeed.toString(36)}`;
}

function makeHoldSegment(durationS, throttlePct) {
  return {
    id: nextSegmentId(),
    type: 'HOLD',
    duration_s: Math.max(0, Number(durationS) || 0),
    throttle_pct: clamp(Number(throttlePct) || 0, 0, 100),
  };
}

function makeRampSegment(durationS) {
  return {
    id: nextSegmentId(),
    type: 'RAMP',
    duration_s: Math.max(0, Number(durationS) || 0),
  };
}

function findPrevHoldThrottle(segments, index) {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (segments[i].type === 'HOLD') {
      return clamp(Number(segments[i].throttle_pct) || 0, 0, 100);
    }
  }
  return 0;
}

function findNextHoldThrottle(segments, index) {
  for (let i = index + 1; i < segments.length; i += 1) {
    if (segments[i].type === 'HOLD') {
      return clamp(Number(segments[i].throttle_pct) || 0, 0, 100);
    }
  }
  return 0;
}

function inferHoldThrottle(segments, index) {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (segments[i].type === 'HOLD') {
      return clamp(Number(segments[i].throttle_pct) || 0, 0, 100);
    }
  }

  for (let i = index + 1; i < segments.length; i += 1) {
    if (segments[i].type === 'HOLD') {
      return clamp(Number(segments[i].throttle_pct) || 0, 0, 100);
    }
  }

  return 0;
}

function hasAdjacentRamps(segments) {
  for (let i = 1; i < segments.length; i += 1) {
    if (segments[i - 1].type === 'RAMP' && segments[i].type === 'RAMP') {
      return true;
    }
  }

  return false;
}

function normalizeSegments(segments) {
  const normalized = segments.map((segment) => {
    if (segment.type === 'RAMP') {
      return {
        id: segment.id || nextSegmentId(),
        type: 'RAMP',
        duration_s: Math.max(0, Number(segment.duration_s) || 0),
      };
    }

    return {
      id: segment.id || nextSegmentId(),
      type: 'HOLD',
      duration_s: Math.max(0, Number(segment.duration_s) || 0),
      throttle_pct: clamp(Number(segment.throttle_pct) || 0, 0, 100),
    };
  });

  for (let i = 1; i < normalized.length; i += 1) {
    if (normalized[i - 1].type === 'RAMP' && normalized[i].type === 'RAMP') {
      normalized[i] = {
        ...normalized[i],
        type: 'HOLD',
        throttle_pct: inferHoldThrottle(normalized, i),
      };
    }
  }

  return normalized;
}

function deriveSegments(segments) {
  const normalized = normalizeSegments(segments);

  return normalized.map((segment, index) => {
    if (segment.type === 'RAMP') {
      const start = findPrevHoldThrottle(normalized, index);
      const end = findNextHoldThrottle(normalized, index);
      return {
        ...segment,
        start_pct: start,
        end_pct: end,
      };
    }

    const hold = clamp(Number(segment.throttle_pct) || 0, 0, 100);
    return {
      ...segment,
      start_pct: hold,
      end_pct: hold,
    };
  });
}

function createDefaultModel() {
  return {
    gpSegments: normalizeSegments(DEFAULT_PROFILE_SEGMENTS.gp),
    fanSegments: normalizeSegments(DEFAULT_PROFILE_SEGMENTS.fan),
  };
}

function segmentsToPoints(segments) {
  const flow = deriveSegments(segments);
  const points = [{ t: 0, v: 0 }];

  let t = 0;
  let current = 0;

  for (const segment of flow) {
    const duration = Math.max(0, Number(segment.duration_s) || 0);
    const start = segment.type === 'RAMP' ? segment.start_pct : segment.end_pct;
    const end = segment.end_pct;

    if (current !== start) {
      points.push({ t, v: start });
    }

    points.push({ t: t + duration, v: end });
    t += duration;
    current = end;
  }

  return points;
}

function channelTotalTimeFromSegments(segments) {
  return segments.reduce((acc, segment) => acc + (Number(segment.duration_s) || 0), 0);
}

function areaUnder(points) {
  let area = 0;

  for (let i = 1; i < points.length; i += 1) {
    const a = points[i - 1];
    const b = points[i];
    const dt = b.t - a.t;
    const avg = (a.v + b.v) / 2;
    area += avg * dt;
  }

  return area;
}

function segmentsToPieces(segments) {
  const flow = deriveSegments(segments);
  const pieces = [];
  let t = 0;

  for (const segment of flow) {
    const duration = Math.max(0, Number(segment.duration_s) || 0);
    const start = segment.type === 'RAMP' ? segment.start_pct : segment.end_pct;
    const end = segment.end_pct;
    pieces.push({
      t0: t,
      t1: t + duration,
      start_pct: start,
      end_pct: end,
    });
    t += duration;
  }

  return pieces;
}

function throttleAtTime(pieces, t) {
  if (!pieces.length) {
    return 0;
  }

  let current = 0;
  for (const piece of pieces) {
    if (piece.t1 === piece.t0) {
      if (t < piece.t0) {
        return current;
      }
      current = piece.end_pct;
      continue;
    }

    if (t < piece.t0) {
      return current;
    }

    // Right-continuous piece evaluation: the value at an end-boundary
    // is governed by what comes next (or 0 if profile ended).
    if (t < piece.t1) {
      const u = (t - piece.t0) / (piece.t1 - piece.t0);
      return piece.start_pct + u * (piece.end_pct - piece.start_pct);
    }

    current = piece.end_pct;
  }

  return 0;
}

function maxCurrentFromPieces(gpPieces, fanPieces, totalTime) {
  const EPS = 1e-6;
  const candidates = new Set([0, Math.max(0, totalTime)]);

  const addCandidates = (pieces) => {
    for (const piece of pieces) {
      const points = [piece.t0, piece.t1];
      for (const value of points) {
        const t = clamp(Number(value) || 0, 0, Math.max(0, totalTime));
        candidates.add(t);
        if (t > 0) {
          candidates.add(Math.max(0, t - EPS));
        }
        if (t < totalTime) {
          candidates.add(t + EPS);
        }
      }
    }
  };

  addCandidates(gpPieces);
  addCandidates(fanPieces);

  let maxA = 0;
  for (const t of candidates) {
    const gpPct = throttleAtTime(gpPieces, t);
    const fanPct = throttleAtTime(fanPieces, t);
    const currentA = (10 * gpPct) / 100 + (5 * fanPct) / 100;
    if (currentA > maxA) {
      maxA = currentA;
    }
  }

  return maxA;
}

function niceStep(x) {
  if (!Number.isFinite(x) || x <= 0) {
    return 1;
  }

  const p = 10 ** Math.floor(Math.log10(x));
  const n = x / p;

  if (n <= 1) {
    return p;
  }
  if (n <= 2) {
    return 2 * p;
  }
  if (n <= 5) {
    return 5 * p;
  }

  return 10 * p;
}

function fmtDuration(totalSeconds) {
  const rounded = Math.max(0, Math.round(totalSeconds));
  const mins = Math.floor(rounded / 60);
  const secs = rounded % 60;
  return `${mins}m ${String(secs).padStart(2, '0')}s`;
}

function fmtPct(value) {
  return `${Math.round(clamp(Number(value) || 0, 0, 100))}%`;
}

function fmtMah(mAh) {
  const rounded = Math.max(0, Math.round(mAh));
  return String(rounded).padStart(3, '0');
}

function fmtCurrentA(currentA) {
  return `${currentA.toFixed(1)} A`;
}

function fmtBlockDuration(seconds) {
  const n = Number(seconds) || 0;
  return Number.isInteger(n) ? `${n}` : n.toFixed(1);
}

function fmtEditorNumber(value) {
  const n = Number(value) || 0;
  return Number.isInteger(n) ? `${n}` : n.toFixed(1);
}

function cleanDuration(value) {
  return Math.max(0, Number(value) || 0);
}

function cleanThrottle(value) {
  return clamp(Number(value) || 0, 0, 100);
}

function serializeSegment(segment) {
  if (segment.type === 'RAMP') {
    return {
      type: 'RAMP',
      duration_s: cleanDuration(segment.duration_s),
    };
  }

  return {
    type: 'HOLD',
    duration_s: cleanDuration(segment.duration_s),
    throttle_pct: cleanThrottle(segment.throttle_pct),
  };
}

function parseSegment(raw, index, trackName) {
  if (!raw || typeof raw !== 'object') {
    throw new Error(`${trackName} segment ${index + 1} is not an object.`);
  }

  const type = String(raw.type || '').toUpperCase();
  if (type !== 'HOLD' && type !== 'RAMP') {
    throw new Error(`${trackName} segment ${index + 1} has invalid type.`);
  }

  const duration_s = cleanDuration(raw.duration_s);
  if (type === 'RAMP') {
    return makeRampSegment(duration_s);
  }

  const throttleRaw = raw.throttle_pct ?? raw.throttle;
  const throttle_pct = cleanThrottle(throttleRaw);
  return makeHoldSegment(duration_s, throttle_pct);
}

function parseImportedProfile(rawProfile) {
  if (!rawProfile || typeof rawProfile !== 'object') {
    throw new Error('File content is not a profile object.');
  }

  const source = rawProfile;
  const gpRaw = Array.isArray(source.gpSegments) ? source.gpSegments : source.channels?.gp;
  const fanRaw = Array.isArray(source.fanSegments) ? source.fanSegments : source.channels?.fan;

  if (!Array.isArray(gpRaw) || !Array.isArray(fanRaw)) {
    throw new Error('Profile must include gpSegments and fanSegments arrays.');
  }

  const gpSegments = normalizeSegments(gpRaw.map((segment, index) => parseSegment(segment, index, 'Glow Plug')));
  const fanSegments = normalizeSegments(fanRaw.map((segment, index) => parseSegment(segment, index, 'Blower Fan')));

  return { gpSegments, fanSegments };
}

function parseUnitInput(rawValue, fallback) {
  const cleaned = String(rawValue ?? '')
    .trim()
    .replace(/[^0-9.+-]/g, '');
  const parsed = Number.parseFloat(cleaned);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function TrashIcon() {
  return (
    <svg className="trash-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M9 3h6l1 2h4v2H4V5h4l1-2z" />
      <path d="M7 9h10l-1 11H8L7 9z" />
      <path d="M10 11v7M14 11v7" />
    </svg>
  );
}

function EyeIcon({ visible }) {
  return (
    <svg className="eye-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M2 12s3.5-6 10-6 10 6 10 6-3.5 6-10 6-10-6-10-6z" />
      <circle cx="12" cy="12" r="3.2" />
      {!visible ? <path d="M4 20 20 4" /> : null}
    </svg>
  );
}

function PlusIcon() {
  return (
    <svg className="plus-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path d="M12 5v14M5 12h14" />
    </svg>
  );
}

function SeriesToggle({ visible, onToggle, className, label }) {
  return (
    <button
      className={`series-toggle ${visible ? 'on' : 'off'}`}
      type="button"
      onClick={onToggle}
      aria-label={`${visible ? 'Hide' : 'Show'} ${label}`}
      title={`${visible ? 'Hide' : 'Show'} ${label}`}
    >
      <EyeIcon visible={visible} />
      <span className={`dot ${className}`} />
      <span>{label}</span>
    </button>
  );
}

function SegmentChip({
  segment,
  trackClass,
  selected,
  onSelect,
  onDragStart,
  onDragOver,
  onDrop,
  onDragEnd,
}) {
  const label = segment.type === 'HOLD' ? `${Math.round(segment.end_pct)}% - ${fmtBlockDuration(segment.duration_s)}s` : `${fmtBlockDuration(segment.duration_s)}s`;
  const rampDirection =
    segment.type === 'RAMP'
      ? segment.end_pct > segment.start_pct
        ? 'ramp-up'
        : segment.end_pct < segment.start_pct
          ? 'ramp-down'
          : 'ramp-flat'
      : '';
  const isZeroHold = segment.type === 'HOLD' && Math.abs((Number(segment.end_pct) || 0) - 0) < 1e-6;

  return (
    <button
      type="button"
      className={`segment-chip ${trackClass} ${segment.type.toLowerCase()} ${rampDirection} ${isZeroHold ? 'zero-hold' : ''} ${selected ? 'selected' : ''}`}
      onClick={() => onSelect(segment.id)}
      draggable
      onDragStart={(event) => onDragStart(event, segment.id)}
      onDragOver={(event) => onDragOver(event, segment.id)}
      onDrop={(event) => onDrop(event, segment.id)}
      onDragEnd={onDragEnd}
    >
      <span className="segment-chip-label">{label}</span>
    </button>
  );
}

function ChartContainer({
  canvasRef,
  showGp,
  showFan,
  setShowGp,
  setShowFan,
  totalTime,
  powerConsumptionMah,
  maxCurrentA,
  probe,
  onChartMove,
  onChartLeave,
  onChartClick,
}) {
  return (
    <section className="card">
      <div className="card-hd">
        <div className="label">IGNITION CYCLE</div>
        <div className="chart-hd-actions">
          <div className="legend">
            <SeriesToggle visible={showGp} onToggle={() => setShowGp((value) => !value)} className="gp" label="Glow Plug" />
            <SeriesToggle visible={showFan} onToggle={() => setShowFan((value) => !value)} className="fan" label="Blower Fan" />
          </div>
        </div>
      </div>
      <div className="timeline-wrap">
        <canvas
          ref={canvasRef}
          width="1200"
          height="260"
          onMouseMove={onChartMove}
          onMouseLeave={onChartLeave}
          onClick={onChartClick}
        />
        {probe ? (
          <div className={`chart-probe-readout ${probe.locked ? 'locked' : ''}`} aria-label="Chart probe">
            <div className="chart-probe-body">
              <div className="chart-probe-rows">
                {showGp ? (
                  <div className="chart-probe-row gp">
                    <span>{fmtPct(probe.gpPct)}</span>
                    <span>{probe.gpCurrentA.toFixed(1)} A</span>
                  </div>
                ) : null}
                {showFan ? (
                  <div className="chart-probe-row fan">
                    <span>{fmtPct(probe.fanPct)}</span>
                    <span>{probe.fanCurrentA.toFixed(1)} A</span>
                  </div>
                ) : null}
              </div>
              <div className="chart-probe-time">{fmtDuration(probe.t)}</div>
            </div>
          </div>
        ) : null}
      </div>
      <div className="chart-readout" aria-label="Profile metrics">
        <div className="chart-stat">
          <div className="chart-stat-label">Total Time</div>
          <div className="chart-stat-value mono">{fmtDuration(totalTime)}</div>
        </div>
        <div className="chart-stat">
          <div className="chart-stat-label">Power Consumption</div>
          <div className="chart-stat-value mono">{fmtMah(powerConsumptionMah)} mAh</div>
        </div>
        <div className="chart-stat">
          <div className="chart-stat-label">Maximum Current Draw</div>
          <div className="chart-stat-value mono">{fmtCurrentA(maxCurrentA)}</div>
        </div>
      </div>
    </section>
  );
}

function CycleEditor({
  gpSegments,
  fanSegments,
  selectedTrack,
  selectedId,
  onSelectSegment,
  onAddSegment,
  onUpdateSelected,
  onDeleteSelected,
  onReorder,
  onClearSelection,
  onApplyDefaultProfile,
  onApplyClearProfile,
}) {
  const laneData = useMemo(
    () => TRACKS.map((track) => ({ ...track, segments: track.key === 'gp' ? gpSegments : fanSegments })),
    [fanSegments, gpSegments],
  );
  const selectedLane = laneData.find((lane) => lane.key === selectedTrack);
  const selectedSegment = selectedLane?.segments.find((segment) => segment.id === selectedId) || null;
  const [draggingState, setDraggingState] = useState(null);
  const isRampSelected = selectedSegment?.type === 'RAMP';
  const durationMin = 0;
  const durationMax = isRampSelected ? 15 : 300;
  const durationSliderStep = isRampSelected ? 0.5 : 10;
  const durationValue = selectedSegment ? Number(selectedSegment.duration_s) || 0 : durationMin;
  const durationSliderValue = clamp(durationValue, durationMin, durationMax);
  const throttleValue =
    selectedSegment && selectedSegment.type === 'HOLD' ? clamp(Number(selectedSegment.end_pct) || 0, 0, 100) : 0;
  const [durationInputValue, setDurationInputValue] = useState(`${fmtEditorNumber(durationSliderValue)}s`);
  const [throttleInputValue, setThrottleInputValue] = useState(`${fmtEditorNumber(throttleValue)}%`);
  const [durationFocused, setDurationFocused] = useState(false);
  const [throttleFocused, setThrottleFocused] = useState(false);
  const [addMenu, setAddMenu] = useState(null);

  useEffect(() => {
    if (!durationFocused) {
      const nextValue = selectedSegment ? `${fmtEditorNumber(durationSliderValue)}s` : '';
      setDurationInputValue(nextValue);
    }
  }, [durationFocused, durationSliderValue, selectedSegment]);

  useEffect(() => {
    if (!throttleFocused) {
      const nextValue =
        selectedSegment && selectedSegment.type === 'HOLD' ? `${fmtEditorNumber(throttleValue)}%` : '';
      setThrottleInputValue(nextValue);
    }
  }, [selectedSegment, throttleFocused, throttleValue]);

  function updateDurationFromInput(rawValue) {
    if (!selectedSegment) {
      return;
    }
    const parsed = Number.parseFloat(rawValue);
    const safe = Number.isFinite(parsed) ? parsed : durationMin;
    onUpdateSelected({ duration_s: clamp(safe, durationMin, durationMax) });
  }

  function updateThrottleFromInput(rawValue) {
    if (!selectedSegment || selectedSegment.type !== 'HOLD') {
      return;
    }
    const parsed = Number.parseFloat(rawValue);
    const safe = Number.isFinite(parsed) ? parsed : 0;
    onUpdateSelected({ throttle_pct: clamp(safe, 0, 100) });
  }

  function handleDragStart(event, track, segmentId) {
    setDraggingState({ track, id: segmentId });
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', `${track}:${segmentId}`);
  }

  function handleDragOver(event) {
    event.preventDefault();
  }

  function handleDrop(event, track, segmentId) {
    event.preventDefault();
    if (draggingState && draggingState.track === track && draggingState.id !== segmentId) {
      onReorder(track, draggingState.id, segmentId);
    }
    setDraggingState(null);
  }

  function handleLaneDrop(event, track, segments) {
    event.preventDefault();
    if (!draggingState || draggingState.track !== track) {
      return;
    }

    const last = segments[segments.length - 1];
    if (last && last.id !== draggingState.id) {
      onReorder(track, draggingState.id, last.id);
    }
    setDraggingState(null);
  }

  function handleDragEnd() {
    setDraggingState(null);
  }

  function commitDuration(rawValue) {
    if (!selectedSegment) {
      return;
    }
    const parsed = parseUnitInput(rawValue, durationSliderValue);
    const clamped = clamp(parsed, durationMin, durationMax);
    onUpdateSelected({ duration_s: clamped });
    setDurationInputValue(`${fmtEditorNumber(clamped)}s`);
  }

  function commitThrottle(rawValue) {
    if (!selectedSegment || selectedSegment.type !== 'HOLD') {
      return;
    }
    const parsed = parseUnitInput(rawValue, throttleValue);
    const clamped = clamp(parsed, 0, 100);
    onUpdateSelected({ throttle_pct: clamped });
    setThrottleInputValue(`${fmtEditorNumber(clamped)}%`);
  }

  useEffect(() => {
    if (!selectedId) {
      return undefined;
    }

    const handlePointerDown = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      const shouldKeepSelection = target.closest('.segment-chip, .segment-add-wrap, .floating-add-menu, .edit-bar');
      if (!shouldKeepSelection) {
        onClearSelection();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
    };
  }, [onClearSelection, selectedId]);

  useEffect(() => {
    if (!addMenu) {
      return undefined;
    }

    const closeMenuOnOutsideClick = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      if (!target.closest('.segment-add-wrap, .floating-add-menu')) {
        setAddMenu(null);
      }
    };

    document.addEventListener('mousedown', closeMenuOnOutsideClick);
    return () => {
      document.removeEventListener('mousedown', closeMenuOnOutsideClick);
    };
  }, [addMenu]);

  return (
    <section className="card editor-card">
      <div className="card-hd">
        <div className="label">PROFILE EDITOR</div>
        <div className="editor-hd-actions">
          <button className="btn ghost" type="button" onClick={onApplyDefaultProfile}>
            Restore Default
          </button>
          <button className="btn ghost" type="button" onClick={onApplyClearProfile}>
            Clear
          </button>
        </div>
      </div>

      <div className="timeline-editor">
        {laneData.map((lane) => (
          <div className={`timeline-lane ${lane.className}`} key={lane.key}>
            <div className="timeline-lane-label">{lane.title} Timeline</div>
            <div className={`segment-strip ${lane.className}`} onDragOver={handleDragOver} onDrop={(event) => handleLaneDrop(event, lane.key, lane.segments)}>
              {lane.segments.map((segment) => (
                <SegmentChip
                  key={segment.id}
                  segment={segment}
                  trackClass={lane.className}
                  selected={lane.key === selectedTrack && segment.id === selectedId}
                  onSelect={(segmentKey) => onSelectSegment(lane.key, segmentKey)}
                  onDragStart={(event, segmentKey) => handleDragStart(event, lane.key, segmentKey)}
                  onDragOver={handleDragOver}
                  onDrop={(event, segmentKey) => handleDrop(event, lane.key, segmentKey)}
                  onDragEnd={handleDragEnd}
                />
              ))}
              <div className="segment-add-wrap">
                <button
                  type="button"
                  className={`segment-add ${lane.className}`}
                  onClick={(event) => {
                    const rect = event.currentTarget.getBoundingClientRect();
                    const lastSegment = lane.segments[lane.segments.length - 1];
                    const canAddRamp = !lastSegment || lastSegment.type !== 'RAMP';
                    setAddMenu((current) =>
                      current?.track === lane.key
                        ? null
                        : {
                            track: lane.key,
                            x: rect.right,
                            y: rect.top - 6,
                            canAddRamp,
                          },
                    );
                  }}
                  aria-label={`Add ${lane.title} segment`}
                  title={`Add ${lane.title} segment`}
                >
                  <PlusIcon />
                </button>
              </div>
            </div>
          </div>
        ))}
      </div>
      {addMenu ? (
        <div className="floating-add-menu" style={{ left: `${addMenu.x}px`, top: `${addMenu.y}px` }} role="menu" aria-label="Add segment type">
          <button
            type="button"
            className="segment-add-option"
            role="menuitem"
            onClick={() => {
              onAddSegment(addMenu.track, 'HOLD');
              setAddMenu(null);
            }}
          >
            Hold
          </button>
          {addMenu.canAddRamp ? (
            <button
              type="button"
              className="segment-add-option"
              role="menuitem"
              onClick={() => {
                onAddSegment(addMenu.track, 'RAMP');
                setAddMenu(null);
              }}
            >
              Ramp
            </button>
          ) : null}
        </div>
      ) : null}

      <div className="edit-bar">
        <div className="edit-control duration-control">
          <span className="edit-control-label">Duration</span>
          <input
            className="edit-slider"
            type="range"
            min={durationMin}
            max={durationMax}
            step={durationSliderStep}
            value={durationSliderValue}
            disabled={!selectedSegment}
            onChange={(event) => {
              updateDurationFromInput(event.target.value);
              if (!durationFocused) {
                setDurationInputValue(`${fmtEditorNumber(event.target.value)}s`);
              }
            }}
          />
          <input
            id={`${selectedTrack}-duration-edit`}
            className="edit-number"
            type="text"
            inputMode="decimal"
            value={durationInputValue}
            disabled={!selectedSegment}
            onFocus={(event) => {
              setDurationFocused(true);
              event.currentTarget.select();
            }}
            onChange={(event) => setDurationInputValue(event.target.value)}
            onBlur={(event) => {
              setDurationFocused(false);
              commitDuration(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commitDuration(event.currentTarget.value);
                event.currentTarget.blur();
              }
            }}
          />
        </div>

        <div className={`edit-control throttle-control ${selectedSegment?.type === 'HOLD' ? '' : 'hidden'}`}>
          <span className="edit-control-label">Throttle</span>
          <input
            className="edit-slider"
            type="range"
            min="0"
            max="100"
            step="5"
            value={throttleValue}
            disabled={!selectedSegment || selectedSegment.type !== 'HOLD'}
            onChange={(event) => {
              updateThrottleFromInput(event.target.value);
              if (!throttleFocused) {
                setThrottleInputValue(`${fmtEditorNumber(event.target.value)}%`);
              }
            }}
          />
          <input
            id={`${selectedTrack}-throttle-edit`}
            className="edit-number"
            type="text"
            inputMode="decimal"
            value={throttleInputValue}
            disabled={!selectedSegment || selectedSegment.type !== 'HOLD'}
            onFocus={(event) => {
              setThrottleFocused(true);
              event.currentTarget.select();
            }}
            onChange={(event) => setThrottleInputValue(event.target.value)}
            onBlur={(event) => {
              setThrottleFocused(false);
              commitThrottle(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                commitThrottle(event.currentTarget.value);
                event.currentTarget.blur();
              }
            }}
          />
        </div>

        <button
          type="button"
          className="btn small danger icon-btn edit-delete"
          disabled={!selectedSegment}
          onClick={onDeleteSelected}
          aria-label="Delete selected segment"
          title="Delete selected segment"
        >
          <TrashIcon />
        </button>
      </div>
    </section>
  );
}

function ConfirmDialog({ open, title, message, confirmLabel, destructive, onCancel, onConfirm }) {
  useEffect(() => {
    if (!open) {
      return undefined;
    }

    const onKeyDown = (event) => {
      if (event.key === 'Escape') {
        onCancel();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [onCancel, open]);

  if (!open) {
    return null;
  }

  return (
    <div
      className="confirm-overlay"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) {
          onCancel();
        }
      }}
    >
      <div className="confirm-dialog" role="alertdialog" aria-modal="true" aria-labelledby="confirm-title">
        <div className="confirm-title" id="confirm-title">
          {title}
        </div>
        <p className="confirm-message">{message}</p>
        <div className="confirm-actions">
          <button type="button" className="btn ghost" onClick={onCancel}>
            Cancel
          </button>
          <button type="button" className={`btn ${destructive ? 'danger' : ''}`} onClick={onConfirm}>
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

function App() {
  const [model, setModel] = useState(() => createDefaultModel());
  const [showGp, setShowGp] = useState(true);
  const [showFan, setShowFan] = useState(true);
  const [selectedTrack, setSelectedTrack] = useState('gp');
  const [selectedIds, setSelectedIds] = useState({ gp: null, fan: null });
  const [confirmAction, setConfirmAction] = useState(null);
  const [ioStatus, setIoStatus] = useState('');
  const [chartProbe, setChartProbe] = useState({ active: false, locked: false, t: 0 });

  const canvasRef = useRef(null);
  const importInputRef = useRef(null);

  const gpSegments = model.gpSegments;
  const fanSegments = model.fanSegments;

  useEffect(() => {
    if (!ioStatus) {
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      setIoStatus('');
    }, 4000);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [ioStatus]);

  const gpDerived = useMemo(() => deriveSegments(gpSegments), [gpSegments]);
  const fanDerived = useMemo(() => deriveSegments(fanSegments), [fanSegments]);

  const totalTime = useMemo(() => {
    const gpTotal = channelTotalTimeFromSegments(gpSegments);
    const fanTotal = channelTotalTimeFromSegments(fanSegments);
    return Math.max(gpTotal, fanTotal);
  }, [fanSegments, gpSegments]);

  const gpPoints = useMemo(() => segmentsToPoints(gpSegments), [gpSegments]);
  const fanPoints = useMemo(() => segmentsToPoints(fanSegments), [fanSegments]);

  const gpArea = useMemo(() => areaUnder(gpPoints), [gpPoints]);
  const fanArea = useMemo(() => areaUnder(fanPoints), [fanPoints]);
  const gpPieces = useMemo(() => segmentsToPieces(gpSegments), [gpSegments]);
  const fanPieces = useMemo(() => segmentsToPieces(fanSegments), [fanSegments]);
  const chartTimeMax = useMemo(() => Math.max(1, totalTime + 5), [totalTime]);

  const powerConsumptionMah = useMemo(() => {
    const gpMah = (10 * gpArea) / 360;
    const fanMah = (5 * fanArea) / 360;
    return gpMah + fanMah;
  }, [fanArea, gpArea]);

  const maxCurrentA = useMemo(() => {
    return maxCurrentFromPieces(gpPieces, fanPieces, totalTime);
  }, [fanPieces, gpPieces, totalTime]);

  const probeData = useMemo(() => {
    if (!chartProbe.active && !chartProbe.locked) {
      return null;
    }
    const t = clamp(chartProbe.t, 0, chartTimeMax);
    const gpPct = throttleAtTime(gpPieces, t);
    const fanPct = throttleAtTime(fanPieces, t);
    return {
      t,
      gpPct,
      fanPct,
      gpCurrentA: (10 * gpPct) / 100,
      fanCurrentA: (5 * fanPct) / 100,
      locked: chartProbe.locked,
    };
  }, [chartProbe, chartTimeMax, fanPieces, gpPieces]);

  const selectedId = selectedIds[selectedTrack];

  useEffect(() => {
    setSelectedIds((current) => {
      const next = { ...current };
      let changed = false;

      const ensure = (track, segments) => {
        const existingId = current[track];
        const hasExisting = existingId && segments.some((segment) => segment.id === existingId);
        const resolved = hasExisting ? existingId : null;
        if (resolved !== current[track]) {
          next[track] = resolved;
          changed = true;
        }
      };

      ensure('gp', gpSegments);
      ensure('fan', fanSegments);

      return changed ? next : current;
    });
  }, [fanSegments, gpSegments]);

  function updateModel(updateFn) {
    setModel((current) => {
      const next = cloneModel(current);
      updateFn(next);
      return next;
    });
  }

  function updateTrackSegments(track, transform) {
    const key = track === 'gp' ? 'gpSegments' : 'fanSegments';

    updateModel((next) => {
      const current = next[key].map((segment) => ({ ...segment }));
      next[key] = normalizeSegments(transform(current));
    });
  }

  function addSegment(track, type) {
    const key = track === 'gp' ? 'gpSegments' : 'fanSegments';
    const newSegment =
      type === 'RAMP'
        ? makeRampSegment(0)
        : makeHoldSegment(0, 0);

    updateTrackSegments(track, (segments) => [...segments, newSegment]);
    setSelectedIds((currentSelected) => ({ ...currentSelected, [track]: newSegment.id }));
  }

  function updateSelectedSegment(track, patch) {
    const id = selectedIds[track];
    if (!id) {
      return;
    }

    updateTrackSegments(track, (segments) =>
      segments.map((segment) => (segment.id === id ? { ...segment, ...patch } : segment)),
    );
  }

  function toggleSelectedType(track, type) {
    const id = selectedIds[track];
    if (!id) {
      return;
    }

    updateTrackSegments(track, (segments) => {
      const idx = segments.findIndex((segment) => segment.id === id);
      if (idx < 0) {
        return segments;
      }

      const current = segments[idx];
      if (current.type === type) {
        return segments;
      }

      if (type === 'RAMP') {
        const prevIsRamp = idx > 0 && segments[idx - 1].type === 'RAMP';
        const nextIsRamp = idx < segments.length - 1 && segments[idx + 1].type === 'RAMP';
        if (prevIsRamp || nextIsRamp) {
          return segments;
        }

        return segments.map((segment) =>
          segment.id === id
            ? {
                id: segment.id,
                type: 'RAMP',
                duration_s: Math.max(0, Number(segment.duration_s) || 0),
              }
            : segment,
        );
      }

      const throttle = inferHoldThrottle(segments, idx);
      return segments.map((segment) =>
        segment.id === id
          ? {
              id: segment.id,
              type: 'HOLD',
              duration_s: Math.max(0, Number(segment.duration_s) || 0),
              throttle_pct: throttle,
            }
          : segment,
      );
    });
  }

  function deleteSelected(track) {
    const id = selectedIds[track];
    if (!id) {
      return;
    }

    updateTrackSegments(track, (segments) => segments.filter((segment) => segment.id !== id));
  }

  function reorderSegments(track, draggedId, targetId) {
    updateTrackSegments(track, (segments) => {
      const from = segments.findIndex((segment) => segment.id === draggedId);
      const to = segments.findIndex((segment) => segment.id === targetId);

      if (from < 0 || to < 0 || from === to) {
        return segments;
      }

      const next = [...segments];
      const [moved] = next.splice(from, 1);
      const insertAt = from < to ? to - 1 : to;
      next.splice(insertAt, 0, moved);

      if (hasAdjacentRamps(next)) {
        return segments;
      }

      return next;
    });
  }

  function restoreDefaultProfileNow() {
    setModel(createDefaultModel());
    setSelectedTrack('gp');
    setShowGp(true);
    setShowFan(true);
    setSelectedIds({ gp: null, fan: null });
  }

  function clearProfileNow() {
    setModel({
      gpSegments: [],
      fanSegments: [],
    });
    setSelectedTrack('gp');
    setShowGp(true);
    setShowFan(true);
    setSelectedIds({ gp: null, fan: null });
  }

  function timeFromMouseEvent(event) {
    const canvas = canvasRef.current;
    if (!canvas) {
      return null;
    }

    const rect = canvas.getBoundingClientRect();
    const W = canvas.clientWidth;
    const padL = 64;
    const padR = 52;
    const plotW = W - padL - padR;
    if (plotW <= 0) {
      return null;
    }

    const x = event.clientX - rect.left;
    const clampedX = clamp(x, padL, padL + plotW);
    const normalized = (clampedX - padL) / plotW;
    return clamp(normalized * chartTimeMax, 0, chartTimeMax);
  }

  function handleChartMove(event) {
    if (chartProbe.locked) {
      return;
    }
    const t = timeFromMouseEvent(event);
    if (t === null) {
      return;
    }
    setChartProbe({ active: true, locked: false, t });
  }

  function handleChartLeave() {
    if (chartProbe.locked) {
      return;
    }
    setChartProbe((current) => ({ ...current, active: false }));
  }

  function handleChartClick(event) {
    const t = timeFromMouseEvent(event);
    if (t === null) {
      return;
    }
    setChartProbe({ active: true, locked: true, t });
  }

  async function exportProfile() {
    const payload = {
      schema: PROFILE_SCHEMA,
      exported_at: new Date().toISOString(),
      gpSegments: model.gpSegments.map(serializeSegment),
      fanSegments: model.fanSegments.map(serializeSegment),
    };

    const json = JSON.stringify(payload, null, 2);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `ezq-profile-${stamp}.json`;

    try {
      if (typeof window.showSaveFilePicker === 'function') {
        const handle = await window.showSaveFilePicker({
          suggestedName: filename,
          startIn: 'downloads',
          types: [
            {
              description: 'EZQ Profile JSON',
              accept: {
                'application/json': ['.json'],
              },
            },
          ],
        });
        const writable = await handle.createWritable();
        await writable.write(json);
        await writable.close();
        setIoStatus(`Exported ${handle.name || filename}`);
        return;
      }

      const blob = new Blob([json], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
      setIoStatus(`Exported ${filename}`);
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') {
        return;
      }
      setIoStatus('Export failed.');
    }
  }

  function openImportPicker() {
    importInputRef.current?.click();
  }

  async function handleImportProfile(event) {
    const input = event.target;
    const file = input.files?.[0];
    if (!file) {
      return;
    }

    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText);
      const nextModel = parseImportedProfile(parsed);
      setModel(nextModel);
      setSelectedTrack('gp');
      setSelectedIds({ gp: null, fan: null });
      setIoStatus(`Imported ${file.name}`);
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Invalid profile JSON.';
      setIoStatus(`Import failed: ${message}`);
    } finally {
      input.value = '';
    }
  }

  function requestRestoreDefaultProfile() {
    setConfirmAction('restore');
  }

  function requestClearProfile() {
    setConfirmAction('clear');
  }

  function cancelConfirmAction() {
    setConfirmAction(null);
  }

  function confirmPendingAction() {
    if (confirmAction === 'restore') {
      restoreDefaultProfileNow();
    } else if (confirmAction === 'clear') {
      clearProfileNow();
    }
    setConfirmAction(null);
  }

  const confirmConfig =
    confirmAction === 'restore'
      ? {
          title: 'Restore Default Profile?',
          message: 'This will replace the current profile with the default ignition cycle.',
          confirmLabel: 'Restore Default',
          destructive: false,
        }
      : confirmAction === 'clear'
        ? {
            title: 'Clear Profile?',
            message: 'This will remove all Glow Plug and Blower Fan blocks and start from a blank slate.',
            confirmLabel: 'Clear Profile',
            destructive: true,
          }
        : null;

  useEffect(() => {
    if (!chartProbe.locked) {
      return undefined;
    }

    const onPointerDown = (event) => {
      const target = event.target;
      if (!(target instanceof Element)) {
        return;
      }

      const keep = target.closest('.timeline-wrap canvas, .chart-probe-readout');
      if (!keep) {
        setChartProbe({ active: false, locked: false, t: 0 });
      }
    };

    document.addEventListener('mousedown', onPointerDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
    };
  }, [chartProbe.locked]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return undefined;
    }

    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return undefined;
    }

      const draw = () => {
      const rootStyles = window.getComputedStyle(document.documentElement);
      const chartColors = {
        gridMajor: readCssColor(rootStyles, CHART_COLOR_VARS.gridMajor),
        gridMinor: readCssColor(rootStyles, CHART_COLOR_VARS.gridMinor),
        axisText: readCssColor(rootStyles, CHART_COLOR_VARS.axisText),
        axisBorder: readCssColor(rootStyles, CHART_COLOR_VARS.axisBorder),
        gpFill: readCssColor(rootStyles, CHART_COLOR_VARS.gpFill),
        gpStroke: readCssColor(rootStyles, CHART_COLOR_VARS.gpStroke),
        fanFill: readCssColor(rootStyles, CHART_COLOR_VARS.fanFill),
        fanStroke: readCssColor(rootStyles, CHART_COLOR_VARS.fanStroke),
        axisLabel: readCssColor(rootStyles, CHART_COLOR_VARS.axisLabel),
      };

      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const cssWidth = canvas.clientWidth;
      const cssHeight = canvas.clientHeight;

      canvas.width = Math.round(cssWidth * dpr);
      canvas.height = Math.round(cssHeight * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      const W = cssWidth;
      const H = cssHeight;
      const padL = 64;
      const padR = 52;
      const padT = 14;
      const padB = 44;

      const plotW = W - padL - padR;
      const plotH = H - padT - padB;
      const tMax = chartTimeMax;

      const yFor = (v) => padT + (1 - v / 100) * plotH;
      const xFor = (t) => padL + (t / tMax) * plotW;

      ctx.clearRect(0, 0, W, H);

      ctx.lineWidth = 1;
      [0, 25, 50, 75, 100].forEach((value) => {
        const y = yFor(value);

        ctx.beginPath();
        ctx.moveTo(padL, y);
        ctx.lineTo(padL + plotW, y);
        ctx.strokeStyle = chartColors.gridMajor;
        ctx.stroke();

        ctx.fillStyle = chartColors.axisText;
        ctx.font = '12px ui-sans-serif, system-ui';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${value}%`, padL - 8, y);
      });

      const step = 30;
      for (let t = 0; t <= tMax + 1e-6; t += step) {
        const x = xFor(t);

        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.strokeStyle = chartColors.gridMinor;
        ctx.stroke();

        ctx.fillStyle = chartColors.axisText;
        ctx.font = '12px ui-sans-serif, system-ui';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        ctx.fillText(`${Math.round(t)}s`, x, padT + plotH + 6);
      }

      ctx.strokeStyle = chartColors.axisBorder;
      ctx.strokeRect(padL, padT, plotW, plotH);

      const drawArea = (points, fill, stroke) => {
        if (!points.length) {
          return;
        }

        const lastPoint = points[points.length - 1];
        const yZero = yFor(0);

        ctx.beginPath();
        ctx.moveTo(xFor(points[0].t), yFor(0));
        for (const point of points) {
          ctx.lineTo(xFor(point.t), yFor(point.v));
        }
        ctx.lineTo(xFor(lastPoint.t), yZero);
        ctx.closePath();
        ctx.fillStyle = fill;
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(xFor(points[0].t), yFor(points[0].v));
        for (const point of points) {
          ctx.lineTo(xFor(point.t), yFor(point.v));
        }
        if (lastPoint.v !== 0) {
          ctx.lineTo(xFor(lastPoint.t), yZero);
        }
        if (lastPoint.t < tMax) {
          ctx.lineTo(xFor(tMax), yZero);
        }
        ctx.lineWidth = 2;
        ctx.strokeStyle = stroke;
        ctx.stroke();
      };

      if (showGp) {
        drawArea(gpPoints, chartColors.gpFill, chartColors.gpStroke);
      }
      if (showFan) {
        drawArea(fanPoints, chartColors.fanFill, chartColors.fanStroke);
      }

      if (probeData) {
        const x = xFor(probeData.t);
        ctx.beginPath();
        ctx.moveTo(x, padT);
        ctx.lineTo(x, padT + plotH);
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.9)';
        ctx.lineWidth = 1.5;
        ctx.stroke();

        const drawProbeDot = (value, color) => {
          const y = yFor(value);
          ctx.beginPath();
          ctx.arc(x, y, 5.2, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        };

        if (showGp) {
          drawProbeDot(probeData.gpPct, chartColors.gpStroke);
        }
        if (showFan) {
          drawProbeDot(probeData.fanPct, chartColors.fanStroke);
        }
      }

      ctx.font = '12px ui-sans-serif, system-ui';
      ctx.textBaseline = 'top';

      ctx.fillStyle = chartColors.axisLabel;
      ctx.textAlign = 'center';
      ctx.fillText('Time (s)', padL + plotW / 2, H - 18);

      ctx.save();
      ctx.translate(8, padT + plotH / 2);
      ctx.rotate(-Math.PI / 2);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText('Throttle (%)', 0, 0);
      ctx.restore();
    };

    draw();
    window.addEventListener('resize', draw);

    return () => {
      window.removeEventListener('resize', draw);
    };
  }, [chartTimeMax, fanPoints, gpPoints, probeData, showFan, showGp, totalTime]);

  return (
    <>
      <header className="page-header">
        <img className="page-logo" src={ezqLogoTransparent} alt="EZQ" />
        <div className="page-header-actions">
          {ioStatus ? <span className="io-status">{ioStatus}</span> : null}
          <button type="button" className="btn ghost" onClick={openImportPicker}>
            Import Profile
          </button>
          <button type="button" className="btn ghost" onClick={exportProfile}>
            Export Profile
          </button>
          <input
            ref={importInputRef}
            className="file-input-hidden"
            type="file"
            accept=".json,application/json"
            onChange={handleImportProfile}
          />
        </div>
      </header>
      <main>
        <ChartContainer
          canvasRef={canvasRef}
          showGp={showGp}
          showFan={showFan}
          setShowGp={setShowGp}
          setShowFan={setShowFan}
          totalTime={totalTime}
          powerConsumptionMah={powerConsumptionMah}
          maxCurrentA={maxCurrentA}
          probe={probeData}
          onChartMove={handleChartMove}
          onChartLeave={handleChartLeave}
          onChartClick={handleChartClick}
        />

        <CycleEditor
          gpSegments={gpDerived}
          fanSegments={fanDerived}
          selectedTrack={selectedTrack}
          selectedId={selectedId}
          onSelectSegment={(track, id) => {
            setSelectedTrack(track);
            setSelectedIds((current) => ({ ...current, [track]: id }));
          }}
          onAddSegment={addSegment}
          onUpdateSelected={(patch) => updateSelectedSegment(selectedTrack, patch)}
          onDeleteSelected={() => deleteSelected(selectedTrack)}
          onReorder={reorderSegments}
          onClearSelection={() => setSelectedIds({ gp: null, fan: null })}
          onApplyDefaultProfile={requestRestoreDefaultProfile}
          onApplyClearProfile={requestClearProfile}
        />
      </main>
      <ConfirmDialog
        open={Boolean(confirmConfig)}
        title={confirmConfig?.title || ''}
        message={confirmConfig?.message || ''}
        confirmLabel={confirmConfig?.confirmLabel || 'Confirm'}
        destructive={Boolean(confirmConfig?.destructive)}
        onCancel={cancelConfirmAction}
        onConfirm={confirmPendingAction}
      />
    </>
  );
}

export default App;

import React, { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { useGlobalDialog } from '../../context/GlobalDialogContext';
import { TIME_SLOTS, DAYS, FOUR_DAY_TIME_SLOTS, getScheduleConfig, isLunchSlot, overlapsLunchBreak } from '../../config/constants';
import {
  slotsNeededFromIndex,
  schedulesOverlap,
  parseTimeToMinutes,
  getScheduleTimeRange,
  isStandardOneAndHalfHourClass,
  formatTimeRange,
  getSubjectTotalUnits,
  computeProfessorWorkloadUnits,
  getLecLabComponentMeta
} from '../../utils/scheduleUtils';
import { triggerSoundFeedback } from '../../utils/soundEffects';
import { exportGridToWord, exportGridToExcel } from '../../utils/scheduleExportUtils';
import { FW_ISO_TIME_BLOCKS, FREE_TIME_PRESETS, getSegmentTimeLabel } from '../../utils/freeTimeUtils';
import '../../styles/ScheduleTable.css';

// Department color palette
const DEPT_COLORS = {
  BSCS: { bg: '#109EEF', text: '#030813' },
  BSFT: { bg: '#16A34A', text: '#030813' },
  BSOA: { bg: '#8B5CF6', text: '#FFFFFF' },
  BAEL: { bg: '#EAB308', text: '#030813' },
};
const DEFAULT_DEPT_COLOR = { bg: '#109EEF', text: '#030813' };

const DAY_COLORS = {
  Monday: '#5645EE',
  Tuesday: '#02B974',
  Wednesday: '#F5A623',
  Thursday: '#EF2A66',
  Friday: '#0288d1',
};

const LOGO_SRC = '/download.jpg';
const SECONDARY_LOGO = '/capsu-logo.jpg';
const FALLBACK_LOGO = 'https://upload.wikimedia.org/wikipedia/en/8/8e/Capiz_State_University_logo.png';

// Helper: Format professor name compactly
function formatProfessorName(name) {
  if (!name) return '—';
  const clean = name.trim();
  if (clean.includes(',')) {
    const [surname, firstNames] = clean.split(',').map(s => s.trim());
    const initial = firstNames ? firstNames[0].toUpperCase() : '';
    return initial ? `${initial}. ${surname}` : surname;
  }
  const parts = clean.split(/\s+/);
  if (parts.length === 1) return parts[0];
  const initial = parts[0][0].toUpperCase();
  const surname = parts.slice(1).join(' ');
  return `${initial}. ${surname}`;
}

// Helper: Compute department color
function computeDeptColor(schedule, departments = []) {
  const sectionName = (schedule?.section?.name || '').toUpperCase();

  if (departments && departments.length > 0) {
    for (const d of departments) {
      if (sectionName.includes((d.id || '').toUpperCase())) {
        return { bg: d.color, text: '#FFFFFF' };
      }
    }
  }

  for (const dept of Object.keys(DEPT_COLORS)) {
    if (sectionName.includes(dept)) {
      return DEPT_COLORS[dept];
    }
  }

  const subj = schedule?.subject;
  if (subj) {
    const depts = Array.isArray(subj.departments) ? subj.departments : (subj.department ? [subj.department] : []);
    for (const d of depts) {
      const upperD = String(d).toUpperCase();

      if (departments && departments.length > 0) {
        for (const dynDept of departments) {
          if (upperD.includes((dynDept.id || '').toUpperCase())) {
            return { bg: dynDept.color, text: '#FFFFFF' };
          }
        }
      }

      for (const dept of Object.keys(DEPT_COLORS)) {
        if (upperD.includes(dept)) {
          return DEPT_COLORS[dept];
        }
      }
    }
  }
  return DEFAULT_DEPT_COLOR;
}

function FreeTimeCellEditor({ day, freeSeg, activePresetBrush, onUpdateFreeTimeSegment }) {
  const [draft, setDraft] = useState(null);
  const displayValue = draft !== null ? draft : (freeSeg?.text || '');

  const handleApplyPreset = (e) => {
    if (activePresetBrush && onUpdateFreeTimeSegment) {
      e.stopPropagation();
      setDraft(null);
      onUpdateFreeTimeSegment(day, freeSeg.slotIds, activePresetBrush);
    }
  };

  return (
    <div
      className="free-time-edit-controls"
      style={{
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: '3px',
        width: '100%',
        height: '100%',
        minHeight: '32px'
      }}
      onClick={handleApplyPreset}
    >
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '4px' }}>
        <span style={{ fontSize: '0.62rem', fontWeight: 700, color: '#2563eb', background: '#dbeafe', padding: '1px 5px', borderRadius: '4px', lineHeight: 1.2 }}>
          {freeSeg.timeLabel}
        </span>
        {displayValue && onUpdateFreeTimeSegment && (
          <button
            type="button"
            onMouseDown={(e) => {
              e.preventDefault();
              e.stopPropagation();
              setDraft(null);
              onUpdateFreeTimeSegment(day, freeSeg.slotIds, '');
            }}
            title="Clear activity text"
            style={{
              background: '#fee2e2',
              border: '1px solid #fca5a5',
              borderRadius: '4px',
              color: '#dc2626',
              cursor: 'pointer',
              fontSize: '0.7rem',
              fontWeight: 700,
              padding: '0 4px',
              lineHeight: 1.2
            }}
          >
            ×
          </button>
        )}
      </div>
      <input
        type="text"
        list="faculty-free-time-presets"
        value={displayValue}
        onBlur={() => {
          setDraft(null);
        }}
        onChange={(e) => {
          const val = e.target.value;
          setDraft(val);
          if (onUpdateFreeTimeSegment) {
            onUpdateFreeTimeSegment(day, freeSeg.slotIds, val);
          }
        }}
        onClick={handleApplyPreset}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') {
            e.currentTarget.blur();
          }
        }}
        placeholder={activePresetBrush ? `Click to fill "${activePresetBrush}"...` : 'Type activity...'}
        style={{
          width: '100%',
          padding: '4px 6px',
          fontSize: '0.75rem',
          fontWeight: displayValue ? 600 : 400,
          color: '#0f172a',
          backgroundColor: displayValue ? '#eff6ff' : '#ffffff',
          border: `1.5px solid ${displayValue ? '#3b82f6' : '#94a3b8'}`,
          borderRadius: '6px',
          outline: 'none',
          textAlign: 'center',
          boxSizing: 'border-box',
          pointerEvents: 'auto',
          userSelect: 'text'
        }}
      />
    </div>
  );
}

function getFullscreenElement() {
  return (
    document.fullscreenElement ||
    document.webkitFullscreenElement ||
    document.mozFullScreenElement ||
    document.msFullscreenElement ||
    null
  );
}

const CANONICAL_FULLSCREEN_TABLE_WIDTH = 980;

const ScheduleTable = React.memo(function ScheduleTable({
  schedules = [],
  activeSchedules = [],
  onRemove,
  onUpdateSchedule,
  title = "ROOM SCHEDULE GRID",
  departments = [],
  scheduleMode,
  isDeleteMode,
  programName,
  targetDepartment,
  semesterInfo,
  user,
  isAdmin = false,
  onDeleteAll,
  onToggleDeleteMode,
  viewType = 'department',
  freeTimeActivities = {},
  isFreeTimeMode = false,
  onToggleFreeTimeMode,
  onUpdateFreeTimeSegment,
  onClearAllFreeTime,
  hideOfficialDetails = false
}) {
  const { confirm } = useGlobalDialog();
  const [activePresetBrush, setActivePresetBrush] = useState('');

  // Full department title resolution
  const fullDepartmentName = useMemo(() => {
    // 1. Check explicit targetDepartment, programName, or title first
    const candidateTexts = [
      targetDepartment,
      programName,
      title
    ].filter(Boolean).map(t => String(t).toUpperCase());

    for (const text of candidateTexts) {
      if (text.includes('BSCS') || text.includes('COMPUTER SCIENCE')) return 'BACHELOR OF SCIENCE IN COMPUTER SCIENCE DEPARTMENT';
      if (text.includes('BAEL') || text.includes('ENGLISH LANGUAGE')) return 'BACHELOR OF ARTS IN ENGLISH LANGUAGE DEPARTMENT';
      if (text.includes('BSOA') || text.includes('OFFICE ADMINISTRATION')) return 'BACHELOR OF SCIENCE IN OFFICE ADMINISTRATION DEPARTMENT';
      if (text.includes('BSFT') || text.includes('FOOD TECHNOLOGY')) return 'BACHELOR OF SCIENCE IN FOOD TECHNOLOGY DEPARTMENT';

      // Check against dynamic departments list
      for (const d of (departments || [])) {
        const dCode = (d.id || d.code || '').toUpperCase();
        const dName = (d.name || d.fullName || '').toUpperCase();
        if (dCode && (text === dCode || text.includes(` ${dCode}`) || text.includes(`:${dCode}`) || text.includes(`: ${dCode}`))) {
          return dName.endsWith('DEPARTMENT') ? dName : `${dName} DEPARTMENT`;
        }
      }
    }

    // 2. Fallback: Determine majority department among scheduled sections
    const deptCounts = {};
    for (const s of schedules) {
      let code = null;
      if (s.section?.name) {
        const name = s.section.name.toUpperCase();
        if (name.includes('BSCS')) code = 'BSCS';
        else if (name.includes('BAEL')) code = 'BAEL';
        else if (name.includes('BSOA')) code = 'BSOA';
        else if (name.includes('BSFT')) code = 'BSFT';
      }
      if (!code && s.subject) {
        const subDepts = Array.isArray(s.subject.departments) ? s.subject.departments : (s.subject.department ? [s.subject.department] : []);
        if (subDepts.includes('BSCS')) code = 'BSCS';
        else if (subDepts.includes('BAEL')) code = 'BAEL';
        else if (subDepts.includes('BSOA')) code = 'BSOA';
        else if (subDepts.includes('BSFT')) code = 'BSFT';
      }
      if (code) {
        deptCounts[code] = (deptCounts[code] || 0) + 1;
      }
    }

    let majorityDept = null;
    let maxCount = 0;
    for (const [d, count] of Object.entries(deptCounts)) {
      if (count > maxCount) {
        maxCount = count;
        majorityDept = d;
      }
    }

    if (majorityDept === 'BSCS') return 'BACHELOR OF SCIENCE IN COMPUTER SCIENCE DEPARTMENT';
    if (majorityDept === 'BAEL') return 'BACHELOR OF ARTS IN ENGLISH LANGUAGE DEPARTMENT';
    if (majorityDept === 'BSOA') return 'BACHELOR OF SCIENCE IN OFFICE ADMINISTRATION DEPARTMENT';
    if (majorityDept === 'BSFT') return 'BACHELOR OF SCIENCE IN FOOD TECHNOLOGY DEPARTMENT';

    if (programName) {
      let formatted = programName.toUpperCase();
      if (formatted.startsWith('BA ')) formatted = formatted.replace('BA ', 'BACHELOR OF ARTS IN ');
      if (formatted.startsWith('BS ')) formatted = formatted.replace('BS ', 'BACHELOR OF SCIENCE IN ');
      return formatted.endsWith('DEPARTMENT') ? formatted : `${formatted} DEPARTMENT`;
    }

    return 'BACHELOR OF SCIENCE IN COMPUTER SCIENCE DEPARTMENT';
  }, [schedules, programName, targetDepartment, title, departments]);

  // Resolve time slots and days based on schedule mode
  const config = useMemo(() => getScheduleConfig(scheduleMode), [scheduleMode]);
  const activeTimeSlots = config.timeSlots;
  const displayDays = DAYS;

  const [dragOverCell, setDragOverCell] = useState(null);
  const [draggingId, setDraggingId] = useState(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fsMetrics, setFsMetrics] = useState({ vw: 1280, vh: 720, tableW: CANONICAL_FULLSCREEN_TABLE_WIDTH, tableH: 925 });
  const containerRef = useRef(null);
  const fsViewportRef = useRef(null);
  const fsStageRef = useRef(null);
  const nativeFsActiveRef = useRef(false);
  const [errorToast, setErrorToast] = useState(null);
  const [successToast, setSuccessToast] = useState(null);
  const [previewImage, setPreviewImage] = useState(null);

  // Scheduler preferences: time format ('12h' | '24h') & conflict highlighting
  const [timeFormat, setTimeFormat] = useState(() => {
    try {
      return localStorage.getItem('smartsched_time_format') || '12h';
    } catch {
      return '12h';
    }
  });

  const [conflictAlertsEnabled, setConflictAlertsEnabled] = useState(() => {
    try {
      return localStorage.getItem('smartsched_pref_conflict_alerts') !== 'false';
    } catch {
      return true;
    }
  });

  useEffect(() => {
    const handlePrefChange = () => {
      try {
        const fmt = localStorage.getItem('smartsched_time_format') || '12h';
        const alerts = localStorage.getItem('smartsched_pref_conflict_alerts') !== 'false';
        setTimeFormat(fmt);
        setConflictAlertsEnabled(alerts);
      } catch (e) {
        console.warn(e);
      }
    };
    window.addEventListener('smartsched_preference_change', handlePrefChange);
    window.addEventListener('storage', handlePrefChange);
    return () => {
      window.removeEventListener('smartsched_preference_change', handlePrefChange);
      window.removeEventListener('storage', handlePrefChange);
    };
  }, []);

  // Detect overlapping/conflicting schedules within the displayed timetable
  const conflictingScheduleIds = useMemo(() => {
    if (!conflictAlertsEnabled || !schedules || schedules.length < 2) return new Set();
    const set = new Set();
    for (let i = 0; i < schedules.length; i++) {
      for (let j = i + 1; j < schedules.length; j++) {
        if (schedulesOverlap(schedules[i], schedules[j], scheduleMode)) {
          if (schedules[i].id) set.add(schedules[i].id);
          if (schedules[j].id) set.add(schedules[j].id);
        }
      }
    }
    return set;
  }, [schedules, conflictAlertsEnabled, scheduleMode]);

  const showToast = useCallback((msg, isError = true) => {
    if (isError) {
      setErrorToast(msg);
      setTimeout(() => setErrorToast(null), 5000);
    } else {
      setSuccessToast(msg);
      setTimeout(() => setSuccessToast(null), 3000);
    }
  }, []);

  const handleDownloadImage = useCallback(() => {
    if (!previewImage) return;
    const link = document.createElement('a');
    link.download = `${title.replace(/[^a-z0-9]/gi, '_').toLowerCase()}_schedule.png`;
    link.href = previewImage;
    link.click();
    setPreviewImage(null);
    showToast('Image saved successfully!', false);
  }, [previewImage, title, showToast]);

  // Optimized O(1) cell lookup map
  const scheduleGridMap = useMemo(() => {
    const map = new Map();
    for (const s of schedules) {
      if (!s.day || !s.timeSlot?.id) {
        console.warn('[ScheduleTable] Found schedule missing day or timeSlot.id', s);
        continue;
      }
      if (s.timeSlot?.customLabel) {
        const r = getScheduleTimeRange(s, scheduleMode);
        if (r && (r.start >= 1080 || r.end > 1080 || (r.start > 0 && r.start < 420))) {
          console.warn('[ScheduleTable] Schedule is outside timetable bounds (7:00 AM - 6:00 PM), skipping grid placement:', s);
          continue;
        }
      }
      const key = `${s.day}-${s.timeSlot.id}`;
      if (!map.has(key)) map.set(key, []);
      map.get(key).push(s);
    }
    console.log('[ScheduleTable] scheduleGridMap built. Size:', map.size, 'Total passed schedules:', schedules.length);
    return map;
  }, [schedules, scheduleMode]);

  // Pre-calculate cell span mapping & skipped multi-slot cells
  const { cellSpanMap, skippedCellsSet } = useMemo(() => {
    const spanMap = new Map();
    const skipped = new Set();

    activeTimeSlots.forEach((timeSlot, tIdx) => {
      displayDays.forEach(day => {
        const cellKey = `${day}-${timeSlot.id}`;
        if (skipped.has(cellKey)) return;

        const cellSchedules = scheduleGridMap.get(cellKey) || [];
        let rowSpan = 1;
        for (const s of cellSchedules) {
          const isOneAndHalf = isStandardOneAndHalfHourClass(s);
          const range = getScheduleTimeRange(s, scheduleMode);
          if (range.start > 0 && range.end > 0) {
            let durationMins = range.end - range.start;
            if (isOneAndHalf && durationMins > 90) durationMins = 90;
            let needed = Math.ceil(durationMins / 30);
            if (isOneAndHalf && needed > 3) needed = 3;
            if (needed < 1) needed = 1;
            if (needed > rowSpan) rowSpan = needed;
          } else {
            const sHours = isOneAndHalf ? 1.5 : (Number(s.hours) || (s.subject?.hasLecLab ? getLecLabComponentMeta(s.subject, s.component).hoursPerMeeting : (Number(s.subject?.hoursPerMeeting) || 1.5)));
            let needed = slotsNeededFromIndex(tIdx, sHours, scheduleMode);
            if (isOneAndHalf && needed > 3) needed = 3;
            if (needed > rowSpan) rowSpan = needed;
          }
        }
        spanMap.set(cellKey, rowSpan);
        if (rowSpan > 1) {
          for (let skip = 1; skip < rowSpan; skip++) {
            const skipSlot = activeTimeSlots[tIdx + skip];
            if (skipSlot) skipped.add(`${day}-${skipSlot.id}`);
          }
        }
      });
    });

    return { cellSpanMap: spanMap, skippedCellsSet: skipped };
  }, [activeTimeSlots, displayDays, scheduleGridMap, scheduleMode]);

  // Pre-calculate contiguous free-time segments per ISO block when viewing a Faculty schedule
  const { freeTimeSegmentMap, freeTimeSkippedSet } = useMemo(() => {
    const segMap = new Map();
    const freeSkipped = new Set();

    if (viewType !== 'faculty') {
      return { freeTimeSegmentMap: segMap, freeTimeSkippedSet: freeSkipped };
    }

    displayDays.forEach(day => {
      FW_ISO_TIME_BLOCKS.forEach(block => {
        if (block.isLunch) return;

        const runs = [];
        let curRun = [];
        block.slotIds.forEach(sid => {
          const ck = `${day}-${sid}`;
          const isOccupied = (scheduleGridMap.get(ck)?.length > 0) || skippedCellsSet.has(ck);
          if (!isOccupied) {
            curRun.push(sid);
          } else {
            if (curRun.length > 0) {
              runs.push(curRun);
              curRun = [];
            }
          }
        });
        if (curRun.length > 0) {
          runs.push(curRun);
        }

        runs.forEach(runSlotIds => {
          if (isFreeTimeMode) {
            const headId = runSlotIds[0];
            const existingText = runSlotIds
              .map(sid => freeTimeActivities[`${day}-${sid}`] || '')
              .find(t => t.trim() !== '') || '';
            segMap.set(`${day}-${headId}`, {
              day,
              slotIds: runSlotIds,
              rowSpan: runSlotIds.length,
              timeLabel: getSegmentTimeLabel(runSlotIds),
              text: existingText
            });
            for (let i = 1; i < runSlotIds.length; i++) {
              freeSkipped.add(`${day}-${runSlotIds[i]}`);
            }
          } else {
            let groupText = null;
            let groupSlots = [];
            const flushGroup = () => {
              if (groupText && groupSlots.length > 0) {
                const headId = groupSlots[0];
                segMap.set(`${day}-${headId}`, {
                  day,
                  slotIds: [...groupSlots],
                  rowSpan: groupSlots.length,
                  timeLabel: getSegmentTimeLabel(groupSlots),
                  text: groupText
                });
                for (let i = 1; i < groupSlots.length; i++) {
                  freeSkipped.add(`${day}-${groupSlots[i]}`);
                }
              }
              groupText = null;
              groupSlots = [];
            };

            runSlotIds.forEach(sid => {
              const raw = freeTimeActivities[`${day}-${sid}`] || '';
              const trimmed = raw.trim();
              if (trimmed) {
                if (groupText && groupText.toLowerCase() === trimmed.toLowerCase()) {
                  groupSlots.push(sid);
                } else {
                  flushGroup();
                  groupText = trimmed;
                  groupSlots = [sid];
                }
              } else {
                flushGroup();
              }
            });
            flushGroup();
          }
        });
      });
    });

    return { freeTimeSegmentMap: segMap, freeTimeSkippedSet: freeSkipped };
  }, [viewType, displayDays, scheduleGridMap, skippedCellsSet, isFreeTimeMode, freeTimeActivities]);

  // Department colors per schedule ID
  const deptColorMap = useMemo(() => {
    const map = new Map();
    for (const s of schedules) {
      if (!s.id) continue;
      map.set(s.id, computeDeptColor(s, departments));
    }
    return map;
  }, [schedules, departments]);

  const getDeptColor = useCallback((schedule) => {
    return deptColorMap.get(schedule?.id) || computeDeptColor(schedule, departments);
  }, [deptColorMap, departments]);

  // Summary unique subjects map (deduplicated per subject + section so split Lec/Lab courses show full course units)
  const { uniqueSubjectsList, totalUnits } = useMemo(() => {
    const uniqueSubjectsMap = {};

    schedules.forEach(current => {
      const secPart = current.section?.id || current.section?.name || 'none';
      const subjKey = `${current.subject?.id || current.subject?.code || current.id}_${secPart}`;
      const courseUnits = getSubjectTotalUnits(current.subject);

      if (!uniqueSubjectsMap[subjKey]) {
        uniqueSubjectsMap[subjKey] = {
          ...current,
          displayUnits: courseUnits,
          rooms: new Set([current.room?.name].filter(Boolean)),
        };
      } else {
        if (current.room?.name) uniqueSubjectsMap[subjKey].rooms.add(current.room.name);
      }
    });

    const list = Object.values(uniqueSubjectsMap).map(s => ({
      ...s,
      roomNameList: Array.from(s.rooms).join(' / ') || 'TBA'
    })).sort((a, b) => {
      const codeA = (a.subject?.code || '').toString();
      const codeB = (b.subject?.code || '').toString();
      return codeA.localeCompare(codeB);
    });

    const units = computeProfessorWorkloadUnits(schedules);

    return { uniqueSubjectsList: list, totalUnits: units };
  }, [schedules]);

  // Helper: prepare a clean, desktop-like clone of the schedule for export / print
  const prepareExportClone = useCallback((clone) => {
    // 1. Remove non-printable and interactive elements as well as conflict badges
    clone.querySelectorAll('.schedule-toolbar, .free-time-mode-banner, .free-time-edit-controls, .floating-exit-btn, .rotate-device-hint, .schedule-card-view, .remove-btn, .dept-legend, .schedule-conflict-tag').forEach(el => el.remove());
    clone.querySelectorAll('.schedule-item.has-conflict').forEach(item => {
      item.style.outline = 'none';
      item.style.backgroundColor = 'transparent';
    });

    // 2. Base container styling
    clone.style.width = '100%';
    clone.style.maxWidth = '100%';
    clone.style.margin = '0';
    clone.style.padding = '0';
    clone.style.background = '#ffffff';
    clone.style.boxShadow = 'none';
    clone.style.borderRadius = '0';
    clone.style.overflow = 'visible';

    // 3. Document header
    const docHeader = clone.querySelector('.schedule-doc-header');
    if (docHeader) {
      docHeader.style.display = 'flex';
      docHeader.style.width = '100%';
      docHeader.style.border = '1px solid #cbd5e1';
      docHeader.style.borderRadius = '8px';
      docHeader.style.marginBottom = '8px';
      docHeader.style.backgroundColor = '#ffffff';
      docHeader.style.overflow = 'hidden';
      docHeader.style.height = 'auto';
    }

    const docLogo = clone.querySelector('.schedule-doc-logo');
    if (docLogo) {
      docLogo.style.display = 'flex';
      docLogo.style.flex = '0 0 75px';
      docLogo.style.padding = '6px';
      docLogo.style.alignItems = 'center';
      docLogo.style.justifyContent = 'center';
      docLogo.style.borderRight = '1px solid #cbd5e1';
      docLogo.style.backgroundColor = '#ffffff';

      const logoImg = docLogo.querySelector('img');
      if (logoImg) {
        logoImg.style.width = 'auto';
        logoImg.style.height = '50px';
        logoImg.style.maxWidth = '58px';
        logoImg.style.borderRadius = '0';
        logoImg.style.objectFit = 'contain';
        logoImg.style.display = 'block';
        if (logoImg.complete && logoImg.naturalWidth > 0) {
          try {
            const c = document.createElement('canvas');
            c.width = logoImg.naturalWidth;
            c.height = logoImg.naturalHeight;
            const ctx = c.getContext('2d');
            ctx.drawImage(logoImg, 0, 0);
            logoImg.src = c.toDataURL('image/png');
          } catch {
            // keep src as is
          }
        }
      }
    }

    const docTitle = clone.querySelector('.schedule-doc-title');
    if (docTitle) {
      docTitle.style.display = 'flex';
      docTitle.style.flex = '1';
      docTitle.style.flexDirection = 'column';
      docTitle.style.justifyContent = 'center';
      docTitle.style.textAlign = 'center';
      docTitle.style.padding = '6px 12px';
      docTitle.style.borderRight = '1px solid #cbd5e1';

      const h2 = docTitle.querySelector('h2');
      if (h2) {
        h2.style.margin = '0 0 2px 0';
        h2.style.fontSize = '1.0rem';
        h2.style.fontWeight = '700';
        h2.style.color = '#033279';
        h2.style.letterSpacing = '0.5px';
      }
      const h3 = docTitle.querySelector('h3');
      if (h3) {
        h3.style.margin = '0';
        h3.style.fontSize = '0.78rem';
        h3.style.fontWeight = '600';
        h3.style.color = '#475569';
        h3.style.letterSpacing = '1px';
        h3.style.textTransform = 'uppercase';
      }
    }

    const docMeta = clone.querySelector('.schedule-doc-meta');
    if (docTitle) {
      docTitle.style.borderRight = docMeta ? '1px solid #cbd5e1' : 'none';
    }
    if (docMeta) {
      docMeta.style.display = 'flex';
      docMeta.style.flex = '0 0 150px';
      docMeta.style.flexDirection = 'column';
      docMeta.style.justifyContent = 'center';
      docMeta.style.padding = '6px 10px';
      docMeta.style.fontSize = '0.68rem';
      docMeta.style.color = '#475569';
      docMeta.style.gap = '2px';
      docMeta.style.backgroundColor = '#f8fafc';
      docMeta.querySelectorAll('div').forEach((d, idx, arr) => {
        d.style.borderBottom = idx < arr.length - 1 ? '1px solid #cbd5e1' : 'none';
        d.style.paddingBottom = '2px';
      });
    }

    // 4. Subject summary container
    const summaryContainer = clone.querySelector('.schedule-summary-container');
    if (summaryContainer) {
      summaryContainer.style.display = 'block';
      summaryContainer.style.margin = '8px 0';
      summaryContainer.style.padding = '0';
      summaryContainer.style.overflow = 'visible';

      const h3 = summaryContainer.querySelector('h3');
      if (h3) {
        h3.style.margin = '0';
        h3.style.fontSize = '0.90rem';
        h3.style.fontWeight = '700';
        h3.style.color = '#033279';
        h3.style.textTransform = 'uppercase';
        h3.style.textAlign = 'center';
      }
      const h4 = summaryContainer.querySelector('h4');
      if (h4) {
        h4.style.margin = '2px 0';
        h4.style.fontSize = '0.78rem';
        h4.style.fontWeight = '700';
        h4.style.color = '#000000';
        h4.style.textAlign = 'center';
      }
      const p = summaryContainer.querySelector('p');
      if (p) {
        p.style.margin = '0 0 6px 0';
        p.style.fontSize = '0.72rem';
        p.style.color = '#000000';
        p.style.textAlign = 'center';
      }

      const summaryTable = clone.querySelector('.schedule-summary-table');
      if (summaryTable) {
        summaryTable.style.width = '100%';
        summaryTable.style.borderCollapse = 'collapse';
        summaryTable.style.fontSize = '0.68rem';
        summaryTable.style.color = '#000000';
        summaryTable.style.marginBottom = '8px';
        summaryTable.querySelectorAll('th, td').forEach(cell => {
          cell.style.border = '1px solid #000000';
          cell.style.padding = '3px 6px';
          cell.style.boxSizing = 'border-box';
          cell.style.lineHeight = '1.2';
        });
        summaryTable.querySelectorAll('th').forEach(th => {
          th.style.backgroundColor = '#f1f5f9';
          th.style.fontWeight = 'bold';
        });
      }
    }

    // 5. Main table wrapper & schedule table
    const tableWrapper = clone.querySelector('.table-wrapper');
    if (tableWrapper) {
      tableWrapper.style.display = 'block';
      tableWrapper.style.overflow = 'visible';
      tableWrapper.style.zoom = '1';
      tableWrapper.style.transform = 'none';
      tableWrapper.style.width = '100%';
      tableWrapper.style.borderRadius = '0';
      tableWrapper.style.boxShadow = 'none';
      tableWrapper.style.border = 'none';
      tableWrapper.scrollLeft = 0;
    }

    const scheduleTable = clone.querySelector('.schedule-table');
    if (scheduleTable) {
      scheduleTable.style.width = '100%';
      scheduleTable.style.minWidth = '100%';
      scheduleTable.style.maxWidth = '100%';
      scheduleTable.style.tableLayout = 'fixed';
      scheduleTable.style.borderCollapse = 'separate';
      scheduleTable.style.borderSpacing = '0';
      scheduleTable.style.fontSize = '0.70rem';
      scheduleTable.style.zoom = '1';
      scheduleTable.style.transform = 'none';
      scheduleTable.style.borderTop = '1px solid #cbd5e1';
      scheduleTable.style.borderLeft = '1px solid #cbd5e1';

      scheduleTable.querySelectorAll('thead th').forEach(th => {
        th.style.backgroundColor = '#f8fafc';
        th.style.color = '#475569';
        th.style.fontWeight = '700';
        th.style.fontSize = '0.72rem';
        th.style.textAlign = 'center';
        th.style.padding = '4px 3px';
        th.style.borderBottom = '1px solid #cbd5e1';
        th.style.borderRight = '1px solid #cbd5e1';
        th.style.position = 'static';
        th.style.left = 'auto';
        th.style.zIndex = 'auto';
      });

      const firstTh = scheduleTable.querySelector('thead th.sticky-col, thead th:first-child');
      if (firstTh) {
        firstTh.style.width = '80px';
        firstTh.style.minWidth = '80px';
        firstTh.style.maxWidth = '80px';
      }

      scheduleTable.querySelectorAll('tbody tr').forEach(tr => {
        tr.style.height = '30px';
        tr.style.maxHeight = '30px';
      });

      scheduleTable.querySelectorAll('.time-label').forEach(cell => {
        const span = Number(cell.getAttribute('rowspan') || cell.dataset.rowspan || 1) || 1;
        cell.style.position = 'static';
        cell.style.left = 'auto';
        cell.style.zIndex = 'auto';
        cell.style.width = '80px';
        cell.style.minWidth = '80px';
        cell.style.maxWidth = '80px';
        cell.style.height = `${30 * span}px`;
        cell.style.maxHeight = `${30 * span}px`;
        cell.style.padding = '2px 4px';
        cell.style.fontSize = '0.70rem';
        cell.style.fontWeight = '700';
        cell.style.textAlign = 'center';
        cell.style.verticalAlign = 'middle';
        cell.style.backgroundColor = '#f8fafc';
        cell.style.color = '#1e293b';
        cell.style.borderRight = '1px solid #cbd5e1';
        cell.style.borderBottom = '1px solid #cbd5e1';
      });

      scheduleTable.querySelectorAll('.schedule-cell').forEach(cell => {
        const span = Number(cell.getAttribute('rowspan') || cell.dataset.rowspan || 1) || 1;
        const cellHeightPx = 30 * span;
        cell.style.height = `${cellHeightPx}px`;
        cell.style.maxHeight = `${cellHeightPx}px`;
        cell.style.padding = '0';
        cell.style.verticalAlign = 'top';
        cell.style.boxSizing = 'border-box';
        cell.style.borderRight = '1px solid #e2e8f0';
        cell.style.borderBottom = '1px solid #e2e8f0';
        cell.style.position = 'relative';
        cell.style.overflow = 'hidden';

        if (cell.classList.contains('has-schedule')) {
          cell.style.border = '2px solid #ffffff';
          cell.style.borderRadius = '4px';
        }

        const inner = cell.querySelector('.schedule-cell-inner');
        if (inner) {
          const innerH = Math.max(20, cellHeightPx - (cell.classList.contains('has-schedule') ? 4 : 0));
          inner.style.height = `${innerH}px`;
          inner.style.maxHeight = `${innerH}px`;
          inner.style.overflow = 'hidden';
        }
      });

      scheduleTable.querySelectorAll('.schedule-item').forEach(item => {
        const parentCell = item.closest('.schedule-cell');
        const span = Number(parentCell?.getAttribute('rowspan') || parentCell?.dataset?.rowspan || 1) || 1;
        const isShort1h = span === 2;
        const isTiny30m = span === 1;

        item.style.padding = isTiny30m ? '1px 4px' : (isShort1h ? '3px 5px' : '4px 6px');
        item.style.height = '100%';
        item.style.flex = '1 1 0%';
        item.style.minHeight = '0';
        item.style.overflow = 'hidden';
        item.style.boxSizing = 'border-box';
        item.style.display = 'flex';
        item.style.flexDirection = 'column';
        item.style.justifyContent = isTiny30m ? 'center' : 'flex-start';
        item.style.border = 'none';
        item.style.backgroundColor = 'transparent';

        const content = item.querySelector('.schedule-content');
        if (content) {
          content.style.display = 'flex';
          content.style.flexDirection = 'column';
          content.style.width = '100%';
          content.style.minHeight = '0';
          content.style.overflow = 'hidden';
          content.style.padding = '0';
        }

        const subj = item.querySelector('.subject');
        if (subj) {
          subj.style.fontSize = isTiny30m ? '0.66rem' : (isShort1h ? '0.70rem' : '0.74rem');
          subj.style.fontWeight = 'bold';
          subj.style.lineHeight = isShort1h || isTiny30m ? '1.1' : '1.2';
          subj.style.margin = '0';
          subj.style.wordBreak = 'break-word';
          if (isShort1h || isTiny30m) {
            subj.style.whiteSpace = 'nowrap';
            subj.style.overflow = 'hidden';
            subj.style.textOverflow = 'ellipsis';
          }

          const compSpan = subj.querySelector('.schedule-component, span:not(.subject-code)');
          if (compSpan) {
            compSpan.style.display = (isShort1h || isTiny30m) ? 'inline' : 'block';
            compSpan.style.fontSize = '0.64rem';
            compSpan.style.fontWeight = 'normal';
            compSpan.style.opacity = '0.9';
            compSpan.style.margin = (isShort1h || isTiny30m) ? '0 0 0 3px' : '0';
          }
        }

        const details = item.querySelector('.details');
        if (details) {
          details.style.marginTop = isTiny30m ? '1px' : (isShort1h ? '2px' : '4px');
          details.style.display = 'flex';
          details.style.flexDirection = isTiny30m ? 'row' : 'column';
          details.style.gap = isTiny30m ? '4px' : (isShort1h ? '0px' : '2px');
          details.style.overflow = 'hidden';
        }

        item.querySelectorAll('.professor, .room, .section').forEach(p => {
          p.style.margin = '0';
          p.style.fontSize = isTiny30m ? '0.58rem' : (isShort1h ? '0.63rem' : '0.67rem');
          p.style.lineHeight = isShort1h || isTiny30m ? '1.1' : '1.2';
          p.style.fontWeight = '600';
          p.style.whiteSpace = 'nowrap';
          p.style.overflow = 'hidden';
          p.style.textOverflow = 'ellipsis';
        });
      });
    }
  }, []);

  // Shared helper: renders the ordinary schedule table to a high-DPI canvas
  // Ensures identical, pristine rendering without deformation across both Save Image and Print
  const generateOrdinaryGridCanvas = useCallback(async () => {
    if (!containerRef.current) return null;
    const html2canvas = (await import('html2canvas')).default;

    const toolbar = containerRef.current.querySelector('.schedule-toolbar');
    if (toolbar) toolbar.style.display = 'none';

    const clone = containerRef.current.cloneNode(true);
    if (toolbar) toolbar.style.display = 'flex';

    const wrapper = document.createElement('div');
    wrapper.className = 'schedule-export-wrapper';
    wrapper.style.position = 'absolute';
    wrapper.style.top = '-10000px';
    wrapper.style.left = '-10000px';
    wrapper.style.width = '880px';
    wrapper.style.minWidth = '880px';
    wrapper.style.maxWidth = '880px';
    wrapper.style.height = 'auto';
    wrapper.style.backgroundColor = '#ffffff';
    wrapper.style.padding = '12px 14px';
    wrapper.style.boxSizing = 'border-box';
    wrapper.style.display = 'flex';
    wrapper.style.flexDirection = 'column';

    wrapper.appendChild(clone);
    document.body.appendChild(wrapper);

    prepareExportClone(clone);

    await new Promise(r => setTimeout(r, 150));

    const finalRect = wrapper.getBoundingClientRect();
    const finalWidth = Math.round(finalRect.width) || 880;
    const finalHeight = Math.round(finalRect.height) || 900;

    const canvas = await html2canvas(wrapper, {
      scale: 3,
      useCORS: true,
      backgroundColor: '#ffffff',
      width: finalWidth,
      height: finalHeight,
      windowWidth: finalWidth,
      windowHeight: finalHeight
    });

    document.body.removeChild(wrapper);

    return canvas;
  }, [prepareExportClone]);

  const handleExportImage = useCallback(async () => {
    if (!containerRef.current) return;
    try {
      showToast('Generating image, please wait...', false);
      const canvas = await generateOrdinaryGridCanvas();
      if (!canvas) return;

      const imgData = canvas.toDataURL('image/png');
      setPreviewImage(imgData);
    } catch (err) {
      console.error(err);
      showToast('Failed to export image.');
    }
  }, [generateOrdinaryGridCanvas, showToast]);

  const handleExportPrint = useCallback(async () => {
    if (!containerRef.current) return;
    try {
      showToast('Preparing print, please wait...', false);
      const canvas = await generateOrdinaryGridCanvas();
      if (!canvas) return;

      const imgData = canvas.toDataURL('image/png');

      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.top = '0';
      iframe.style.left = '0';
      iframe.style.width = '100vw';
      iframe.style.height = '100vh';
      iframe.style.visibility = 'hidden';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      iframe.style.zIndex = '-99999';
      iframe.style.border = 'none';
      document.body.appendChild(iframe);

      const doc = iframe.contentDocument || iframe.contentWindow.document;
      doc.open();
      doc.write(`
          <!DOCTYPE html>
          <html>
          <head>
              <title>Print Schedule</title>
              <style>
                  @page {
                      size: letter portrait;
                      margin: 0.2in 0.25in;
                  }
                  *, *::before, *::after {
                      box-sizing: border-box !important;
                      -webkit-print-color-adjust: exact !important;
                      print-color-adjust: exact !important;
                  }
                  html, body {
                      margin: 0 !important;
                      padding: 0 !important;
                      width: 100% !important;
                      height: 100% !important;
                      background: #ffffff !important;
                      overflow: hidden !important;
                      -webkit-font-smoothing: antialiased !important;
                      -moz-osx-font-smoothing: grayscale !important;
                      text-rendering: optimizeLegibility !important;
                  }
                  .print-image-container {
                      width: 100% !important;
                      height: 100% !important;
                      max-width: 100% !important;
                      max-height: 100% !important;
                      display: flex !important;
                      justify-content: center !important;
                      align-items: center !important;
                      page-break-inside: avoid !important;
                      break-inside: avoid !important;
                      page-break-after: avoid !important;
                      break-after: avoid !important;
                      box-sizing: border-box !important;
                  }
                  .print-schedule-image {
                      max-width: 100% !important;
                      max-height: 99% !important;
                      width: auto !important;
                      height: auto !important;
                      object-fit: contain !important;
                      display: block !important;
                      margin: auto !important;
                      image-rendering: -webkit-optimize-contrast !important;
                      image-rendering: high-quality !important;
                  }
              </style>
          </head>
          <body>
              <div class="print-image-container">
                  <img class="print-schedule-image" src="${imgData}" alt="Schedule" />
              </div>
          </body>
          </html>
      `);
      doc.close();

      const triggerPrint = () => {
        try {
          iframe.contentWindow.focus();
          iframe.contentWindow.print();
        } catch (printErr) {
          console.error('Print trigger error', printErr);
        }
        setTimeout(() => {
          if (document.body.contains(iframe)) {
            document.body.removeChild(iframe);
          }
        }, 2000);
      };

      const printImg = doc.querySelector('img');
      if (printImg) {
        if (printImg.complete) {
          setTimeout(triggerPrint, 150);
        } else {
          printImg.onload = () => setTimeout(triggerPrint, 150);
          printImg.onerror = () => setTimeout(triggerPrint, 150);
        }
      } else {
        setTimeout(triggerPrint, 150);
      }

    } catch (err) {
      console.error(err);
      showToast('Failed to print schedule.');
    }
  }, [generateOrdinaryGridCanvas, showToast]);

  useEffect(() => {
    const onExportImage = () => handleExportImage();
    const onExportPrint = () => handleExportPrint();
    const onExportWord = () => exportGridToWord(containerRef.current, user, { hideOfficialDetails });
    const onExportExcel = () => exportGridToExcel(containerRef.current, user, { hideOfficialDetails });

    window.addEventListener('export-ordinary-image', onExportImage);
    window.addEventListener('export-ordinary-print', onExportPrint);
    window.addEventListener('export-ordinary-word', onExportWord);
    window.addEventListener('export-ordinary-excel', onExportExcel);

    return () => {
      window.removeEventListener('export-ordinary-image', onExportImage);
      window.removeEventListener('export-ordinary-print', onExportPrint);
      window.removeEventListener('export-ordinary-word', onExportWord);
      window.removeEventListener('export-ordinary-excel', onExportExcel);
    };
  }, [handleExportImage, handleExportPrint, user, hideOfficialDetails]);

  // Fullscreen: lock body scroll, add body class & exit native fullscreen if unmounted while active
  useEffect(() => {
    if (isFullscreen) {
      document.body.style.overflow = 'hidden';
      document.body.classList.add('schedule-fullscreen-active');
    } else {
      document.body.style.overflow = '';
      document.body.classList.remove('schedule-fullscreen-active');
    }
    return () => {
      document.body.style.overflow = '';
      document.body.classList.remove('schedule-fullscreen-active');
    };
  }, [isFullscreen]);

  const exitNativeFullscreen = useCallback(() => {
    const fsEl = getFullscreenElement();
    if (!fsEl) return;
    try {
      if (document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      } else if (document.webkitExitFullscreen) {
        document.webkitExitFullscreen();
      } else if (document.mozCancelFullScreen) {
        document.mozCancelFullScreen();
      } else if (document.msExitFullscreen) {
        document.msExitFullscreen();
      }
    } catch {
      // ignore exit fullscreen errors
    }
  }, []);

  const enterFullscreen = useCallback(() => {
    setIsFullscreen(true);

    const rootEl = document.documentElement;
    try {
      if (rootEl?.requestFullscreen) {
        rootEl.requestFullscreen().catch(() => {
          // CSS full-viewport portal remains active as seamless fallback
        });
      } else if (rootEl?.webkitRequestFullscreen) {
        rootEl.webkitRequestFullscreen();
      } else if (rootEl?.mozRequestFullScreen) {
        rootEl.mozRequestFullScreen();
      } else if (rootEl?.msRequestFullscreen) {
        rootEl.msRequestFullscreen();
      }
    } catch {
      // CSS full-viewport portal handles unsupported environments (e.g. iOS Safari)
    }
  }, []);

  const exitFullscreen = useCallback(() => {
    nativeFsActiveRef.current = false;
    setIsFullscreen(false);
    exitNativeFullscreen();
  }, [exitNativeFullscreen]);

  const toggleFullscreen = useCallback(() => {
    if (isFullscreen) {
      exitFullscreen();
    } else {
      enterFullscreen();
    }
  }, [isFullscreen, enterFullscreen, exitFullscreen]);

  // Listen to native fullscreen changes (e.g. user pressing ESC in native fullscreen)
  useEffect(() => {
    const handleFullscreenChange = () => {
      const fsEl = getFullscreenElement();
      if (fsEl) {
        nativeFsActiveRef.current = true;
      } else if (nativeFsActiveRef.current) {
        nativeFsActiveRef.current = false;
        setIsFullscreen(false);
      }
    };
    document.addEventListener('fullscreenchange', handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', handleFullscreenChange);
    document.addEventListener('mozfullscreenchange', handleFullscreenChange);
    return () => {
      document.removeEventListener('fullscreenchange', handleFullscreenChange);
      document.removeEventListener('webkitfullscreenchange', handleFullscreenChange);
      document.removeEventListener('mozfullscreenchange', handleFullscreenChange);
    };
  }, []);

  // Cleanup native fullscreen if component unmounts while active
  useEffect(() => {
    return () => {
      if (nativeFsActiveRef.current && getFullscreenElement()) {
        exitNativeFullscreen();
      }
    };
  }, [exitNativeFullscreen]);

  // Measure fullscreen viewport & unscaled main-style table stage via ResizeObserver (zero loop)
  useEffect(() => {
    if (!isFullscreen) return;
    const viewportEl = fsViewportRef.current;
    if (!viewportEl) return;

    const measure = () => {
      const vw = viewportEl.clientWidth || window.innerWidth;
      const vh = viewportEl.clientHeight || window.innerHeight;
      const stageEl = fsStageRef.current;
      // offsetWidth/offsetHeight are unaffected by CSS transform: scale()
      const tableW = stageEl ? stageEl.offsetWidth : CANONICAL_FULLSCREEN_TABLE_WIDTH;
      const tableH = stageEl ? stageEl.offsetHeight : 925;
      setFsMetrics(prev => {
        if (
          Math.abs(prev.vw - vw) <= 1 &&
          Math.abs(prev.vh - vh) <= 1 &&
          Math.abs(prev.tableW - tableW) <= 1 &&
          Math.abs(prev.tableH - tableH) <= 1
        ) {
          return prev;
        }
        return { vw, vh, tableW, tableH };
      });
    };

    const rafId = requestAnimationFrame(measure);
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (ro) ro.observe(viewportEl);
    if (ro && fsStageRef.current) ro.observe(fsStageRef.current);
    window.addEventListener('resize', measure);

    return () => {
      cancelAnimationFrame(rafId);
      if (ro) ro.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [isFullscreen, activeTimeSlots.length, isFreeTimeMode, schedules]);

  // Exit CSS fallback fullscreen with Escape
  useEffect(() => {
    if (!isFullscreen) return;
    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('.dialog-overlay, .modal-overlay') || previewImage) return;
        e.preventDefault();
        exitFullscreen();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isFullscreen, previewImage, exitFullscreen]);

  const handleDragStart = useCallback((e, schedule) => {
    e.dataTransfer.setData('scheduleId', schedule.id);
    e.dataTransfer.effectAllowed = 'move';
    setTimeout(() => {
      setDraggingId(schedule.id);
    }, 0);
  }, []);

  const handleDragEnd = useCallback(() => {
    setDraggingId(null);
    setDragOverCell(null);
  }, []);

  const handleDragOver = useCallback((e, day, timeSlotId) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    const cellKey = `${day}-${timeSlotId}`;
    setDragOverCell(prev => (prev === cellKey ? prev : cellKey));
  }, []);

  const handleDrop = useCallback(async (e, day, timeSlotId) => {
    e.preventDefault();
    setDragOverCell(null);
    setDraggingId(null);
    const scheduleId = e.dataTransfer.getData('scheduleId');
    if (!scheduleId || !onUpdateSchedule) return;
    const movingSchedule = schedules.find(s => String(s.id) === String(scheduleId));
    if (!movingSchedule) return;
    if (movingSchedule.day === day && String(movingSchedule.timeSlot?.id) === String(timeSlotId)) return;

    // Prevent dropping into lunch break (11:30 AM - 12:30 PM)
    if (isLunchSlot(timeSlotId)) {
      showToast('Cannot schedule class during lunch break (11:30 AM - 12:30 PM).');
      return;
    }

    const baseTimeSlot = TIME_SLOTS.find(ts => String(ts.id) === String(timeSlotId));
    let finalTimeSlot = { ...baseTimeSlot };

    const isOneAndHalf = isStandardOneAndHalfHourClass(movingSchedule);
    const lecLabIntendedHours = movingSchedule.subject?.hasLecLab
      ? getLecLabComponentMeta(movingSchedule.subject, movingSchedule.component).hoursPerMeeting
      : null;
    const originalRange = getScheduleTimeRange(movingSchedule, scheduleMode);

    let durationMins = (originalRange.start > 0 && originalRange.end > originalRange.start)
      ? (originalRange.end - originalRange.start)
      : Math.round((Number(movingSchedule.hours) || lecLabIntendedHours || Number(movingSchedule.subject?.hoursPerMeeting) || 1.5) * 60);

    if (isOneAndHalf && durationMins > 90) {
      durationMins = 90;
    } else if (!isOneAndHalf && lecLabIntendedHours && lecLabIntendedHours >= 1 && durationMins < Math.round(lecLabIntendedHours * 60)) {
      durationMins = Math.round(lecLabIntendedHours * 60);
    }

    const resolvedHours = durationMins / 60;
    const newStartStr = baseTimeSlot.time.split('-')[0].trim();
    const newStartMins = parseTimeToMinutes(newStartStr);
    if (newStartMins !== null && (durationMins > 30 || movingSchedule.timeSlot?.customLabel)) {
      const newEndMins = newStartMins + durationMins;
      const formatMin = (mins) => {
        const h = Math.floor(mins / 60);
        const m = mins % 60;
        const period = h >= 12 ? 'PM' : 'AM';
        const displayH = h % 12 === 0 ? 12 : h % 12;
        const displayM = m.toString().padStart(2, '0');
        return `${displayH}:${displayM} ${period}`;
      };
      finalTimeSlot.customLabel = `${newStartStr} - ${formatMin(newEndMins)}`;
    }

    const candidate = { ...movingSchedule, day, timeSlot: finalTimeSlot, hours: resolvedHours };

    const candidateRange = getScheduleTimeRange(candidate, scheduleMode);
    if (candidateRange && candidateRange.start > 0 && candidateRange.end > 0) {
      if (candidateRange.start < 420 || candidateRange.start >= 1080 || candidateRange.end > 1080) {
        showToast('Cannot schedule class beyond timetable operating hours (7:00 AM – 6:00 PM).');
        return;
      }
      if (overlapsLunchBreak(candidateRange.start, candidateRange.end)) {
        showToast('Cannot schedule class during lunch break (11:30 AM - 12:30 PM).');
        return;
      }
    }

    const schedulesToCheck = activeSchedules && activeSchedules.length > 0 ? activeSchedules : schedules;
    const overlap = schedulesToCheck.find(s => String(s.id) !== String(scheduleId) && schedulesOverlap(candidate, s, scheduleMode));

    if (overlap) {
      const roomConflict = candidate.room?.id && overlap.room?.id && String(candidate.room.id) === String(overlap.room.id);
      const profConflict = candidate.professor?.id && overlap.professor?.id && String(candidate.professor.id) === String(overlap.professor.id);
      const sectionConflict = candidate.section?.id && overlap.section?.id && String(candidate.section.id) === String(overlap.section.id);

      let reasons = [];
      if (roomConflict) reasons.push(`Room`);
      if (profConflict) reasons.push(`Faculty`);
      if (sectionConflict) reasons.push(`Section`);

      const reasonStr = reasons.join(' and ');
      const isHidden = !schedules.some(vs => String(vs.id) === String(overlap.id));

      // Build specific details string
      const subjStr = overlap.subject?.code || overlap.subject?.name || 'Unknown Subject';
      const secStr = overlap.section?.name || 'Unknown Section';
      const profStr = overlap.professor?.name || 'Unknown Faculty';
      const roomStr = overlap.room?.name || 'Unknown Room';
      const timeStr = overlap.timeSlot?.customLabel || overlap.timeSlot?.label || overlap.timeSlot?.time || 'Unknown Time';
      const dayStr = overlap.day || 'Unknown Day';

      const detailsMsg = `Conflict in ${reasonStr}:\nOverlaps with ${subjStr} (${secStr})\nProf. ${profStr} • ${roomStr}\n${dayStr} @ ${timeStr}`;

      if (isHidden) {
        showToast(`Cannot move schedule (Hidden Class):\n${detailsMsg}`);
      } else {
        showToast(`Cannot move schedule:\n${detailsMsg}`);
      }
      return;
    }
    const result = await onUpdateSchedule(scheduleId, day, finalTimeSlot, resolvedHours);
    if (result && result.ok === false) {
      showToast(`Cannot move schedule:\n${result.errors?.join('\n') || result.error || 'Unknown error'}`);
    } else if (result && result.ok) {
      showToast('Schedule successfully updated.', false);
      triggerSoundFeedback();
    }
  }, [schedules, activeSchedules, onUpdateSchedule, scheduleMode, showToast]);

  // Compute uniform scale so the exact main timetable fits cleanly in one screen without deformation or scrolling
  const fsUniformScale = useMemo(() => {
    const pad = fsMetrics.vw <= 640 ? 12 : 24;
    const availW = Math.max(200, fsMetrics.vw - pad);
    const availH = Math.max(200, fsMetrics.vh - pad);
    const naturalW = Math.max(1, fsMetrics.tableW || CANONICAL_FULLSCREEN_TABLE_WIDTH);
    const naturalH = Math.max(1, fsMetrics.tableH || 925);
    return Math.min(availW / naturalW, availH / naturalH);
  }, [fsMetrics]);

  const renderFreeTimeBanner = () => {
    if (viewType !== 'faculty' || !isFreeTimeMode) return null;
    return (
      <div
        className="free-time-mode-banner no-print"
        style={{
          marginBottom: '14px',
          padding: '12px 16px',
          backgroundColor: '#eff6ff',
          border: '1px solid #bfdbfe',
          borderRadius: '10px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px'
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: '#1e3a8a', fontSize: '0.84rem', fontWeight: 600 }}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <circle cx="12" cy="12" r="10"></circle>
              <polyline points="12 6 12 12 16 14"></polyline>
            </svg>
            <span>
              Free Time Activity Mode Active — Type directly into any available time slot below, or pick a quick-fill preset and click a free slot:
            </span>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            {Object.keys(freeTimeActivities || {}).length > 0 && onClearAllFreeTime && (
              <button
                type="button"
                onClick={onClearAllFreeTime}
                style={{
                  background: '#fee2e2',
                  color: '#dc2626',
                  border: '1px solid #fca5a5',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Clear All Free Time
              </button>
            )}
            {activePresetBrush && (
              <button
                type="button"
                onClick={() => setActivePresetBrush('')}
                style={{
                  background: '#ffffff',
                  color: '#475569',
                  border: '1px solid #cbd5e1',
                  borderRadius: '6px',
                  padding: '4px 10px',
                  fontSize: '0.75rem',
                  fontWeight: 600,
                  cursor: 'pointer'
                }}
              >
                Unselect Preset
              </button>
            )}
          </div>
        </div>
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px', alignItems: 'center' }}>
          <span style={{ fontSize: '0.72rem', fontWeight: 700, color: '#475569', textTransform: 'uppercase', marginRight: '4px' }}>
            Quick Fill:
          </span>
          {FREE_TIME_PRESETS.map(preset => {
            const isSelected = activePresetBrush === preset;
            return (
              <button
                key={preset}
                type="button"
                onClick={() => setActivePresetBrush(isSelected ? '' : preset)}
                style={{
                  padding: '4px 10px',
                  borderRadius: '16px',
                  fontSize: '0.73rem',
                  fontWeight: 600,
                  cursor: 'pointer',
                  border: isSelected ? '1.5px solid #2563eb' : '1px solid #cbd5e1',
                  backgroundColor: isSelected ? '#2563eb' : '#ffffff',
                  color: isSelected ? '#ffffff' : '#1e293b',
                  transition: 'all 0.15s ease'
                }}
                title={isSelected ? 'Click any free slot below to fill with this activity' : `Select "${preset}" to quick-fill free slots`}
              >
                {isSelected ? `✓ ${preset}` : preset}
              </button>
            );
          })}
        </div>
        <datalist id="faculty-free-time-presets">
          {FREE_TIME_PRESETS.map(preset => (
            <option key={preset} value={preset} />
          ))}
        </datalist>
      </div>
    );
  };

  const renderScheduleGrid = () => (
    <table className="schedule-table">
      <thead>
        <tr>
          <th className="sticky-col" style={{ width: '130px', minWidth: '130px', backgroundClip: 'padding-box', backgroundColor: 'var(--table-header, #F8FAFC)', borderRight: '1px solid var(--border-color)' }}>Time Slot</th>
          {displayDays.map(day => <th key={day} style={{ backgroundClip: 'padding-box', backgroundColor: 'var(--table-header, #F8FAFC)' }}>{day}</th>)}
        </tr>
      </thead>
      <tbody>
        {activeTimeSlots.map((timeSlot, tIdx) => {
          const isHourGroupHead = tIdx % 2 === 0;
          const nextSlot = activeTimeSlots[tIdx + 1];
          const timeRowSpan = isHourGroupHead ? (nextSlot ? 2 : 1) : 0;
          const hourLabel = isHourGroupHead
            ? (nextSlot ? `${timeSlot.label.split(' - ')[0]} - ${nextSlot.label.split(' - ')[1]}` : timeSlot.label)
            : '';
          const displayHourLabel = isHourGroupHead && timeFormat === '24h'
            ? formatTimeRange(hourLabel, '24h')
            : hourLabel;

          return (
            <tr key={timeSlot.id} className={isHourGroupHead ? 'hour-row' : 'half-hour-row'}>
              {isHourGroupHead && (
                <td
                  className="time-label sticky-col"
                  rowSpan={timeRowSpan}
                  data-rowspan={timeRowSpan}
                  style={{
                    '--cell-span': timeRowSpan,
                    borderRight: '1px solid var(--border-color)'
                  }}
                >
                  <strong>{displayHourLabel}</strong>
                </td>
              )}
              {displayDays.map(day => {
                const cellKey = `${day}-${timeSlot.id}`;

                if (skippedCellsSet.has(cellKey) || freeTimeSkippedSet.has(cellKey)) {
                  return null;
                }

                const isDropTarget = dragOverCell === cellKey;
                const cellSchedules = scheduleGridMap.get(cellKey) || [];
                const freeSeg = cellSchedules.length === 0 ? freeTimeSegmentMap.get(cellKey) : null;
                const rowSpan = cellSchedules.length > 0 ? (cellSpanMap.get(cellKey) || 1) : (freeSeg ? freeSeg.rowSpan : 1);
                const primaryColor = cellSchedules.length > 0 ? getDeptColor(cellSchedules[0]) : null;

                return (
                  <td
                    key={cellKey}
                    rowSpan={rowSpan}
                    data-rowspan={rowSpan}
                    className={`schedule-cell ${isDropTarget ? 'drag-over' : ''} ${cellSchedules.length > 0 ? 'has-schedule' : ''} ${freeSeg ? 'has-free-time-seg' : ''}`}
                    onDragOver={(e) => handleDragOver(e, day, timeSlot.id)}
                    onDrop={(e) => handleDrop(e, day, timeSlot.id)}
                    style={
                      primaryColor
                        ? { '--cell-span': rowSpan, backgroundColor: primaryColor.bg, padding: 0 }
                        : freeSeg
                          ? {
                              '--cell-span': rowSpan,
                              backgroundColor: isFreeTimeMode ? '#f8fafc' : (freeSeg.text ? '#f8fafc' : undefined),
                              padding: rowSpan === 1 ? '2px 4px' : '4px 6px',
                              verticalAlign: 'middle',
                              border: isFreeTimeMode ? '1.5px dashed #93c5fd' : (freeSeg.text ? '1px solid #cbd5e1' : undefined)
                            }
                          : { '--cell-span': rowSpan }
                    }
                  >
                    {cellSchedules.length === 0 && freeSeg && isFreeTimeMode && (
                      <div className="free-time-cell-inner">
                        <FreeTimeCellEditor
                          key={`${title || ''}-${semesterInfo || ''}-${day}-${(freeSeg.slotIds || []).join('_')}`}
                          day={day}
                          freeSeg={freeSeg}
                          activePresetBrush={activePresetBrush}
                          onUpdateFreeTimeSegment={onUpdateFreeTimeSegment}
                        />
                      </div>
                    )}

                    {cellSchedules.length === 0 && freeSeg && !isFreeTimeMode && freeSeg.text && (
                      <div
                        className="free-time-activity-display free-time-cell-inner"
                        onClick={() => {
                          if (onToggleFreeTimeMode) onToggleFreeTimeMode();
                        }}
                        title="Click to edit free time activity"
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          alignItems: 'center',
                          justifyContent: 'center',
                          width: '100%',
                          height: '100%',
                          padding: rowSpan === 1 ? '2px 4px' : '4px',
                          textAlign: 'center',
                          boxSizing: 'border-box',
                          cursor: onToggleFreeTimeMode ? 'pointer' : 'default'
                        }}
                      >
                        <span
                          className="free-time-activity-text"
                          style={{
                            fontSize: rowSpan === 1 ? '0.70rem' : '0.78rem',
                            fontWeight: 600,
                            color: '#1e293b',
                            lineHeight: rowSpan === 1 ? 1.1 : 1.25,
                            wordBreak: 'break-word'
                          }}
                        >
                          {freeSeg.text}
                        </span>
                      </div>
                    )}

                    {cellSchedules.length > 0 && (
                      <div className="schedule-cell-inner">
                        {cellSchedules.map((schedule) => {
                          const deptColor = getDeptColor(schedule);
                          const profFormatted = formatProfessorName(schedule.professor?.name);
                          const isConflicting = conflictAlertsEnabled && (cellSchedules.length > 1 || conflictingScheduleIds.has(schedule.id));

                          return (
                            <div
                              key={schedule.id}
                              className={`schedule-item ${draggingId === schedule.id ? 'dragging' : ''} ${isConflicting ? 'has-conflict' : ''}`}
                              draggable={!!onUpdateSchedule && isDeleteMode}
                              onDragStart={(e) => handleDragStart(e, schedule)}
                              onDragEnd={handleDragEnd}
                              style={{ cursor: (onUpdateSchedule && isDeleteMode) ? 'grab' : 'default' }}
                            >
                              <div className="schedule-content" style={{ display: 'flex', flexDirection: 'column', paddingRight: (onRemove && isDeleteMode) ? '24px' : '0' }}>
                                <p className="subject" style={{ color: deptColor.text, fontWeight: 'bold', margin: 0 }}>
                                  <span className="subject-code">{schedule.subject?.code ?? '—'}</span>
                                  {schedule.component && <span className="schedule-component"> {schedule.component}</span>}
                                </p>
                                <div className="details">
                                  <p className="professor" style={{ color: deptColor.text, fontWeight: 'bold', margin: 0 }}>
                                    {profFormatted}
                                  </p>
                                  <p className="room" style={{ color: deptColor.text, fontWeight: 'bold', margin: 0 }}>
                                    {schedule.room?.name ?? '—'}
                                  </p>
                                  {schedule.section && (
                                    <p className="section" style={{ color: deptColor.text, fontWeight: 'bold', margin: 0 }}>
                                      {schedule.section.name}
                                    </p>
                                  )}
                                  {isConflicting && (
                                    <span className="schedule-conflict-tag" title="Overlapping schedule detected">
                                      ⚠️ Conflict
                                    </span>
                                  )}
                                </div>
                              </div>
                              {onRemove && isDeleteMode && (
                                <button
                                  className="remove-btn"
                                  onClick={async (e) => {
                                    e.stopPropagation();
                                    const isConfirmed = await confirm({
                                      title: 'Delete Schedule',
                                      text: 'Are you sure you want to delete this schedule?',
                                      icon: 'warning',
                                      confirmButtonText: 'Delete',
                                      isDestructive: true
                                    });
                                    if (isConfirmed) {
                                      onRemove(schedule.id);
                                    }
                                  }}
                                  title="Delete schedule"
                                  aria-label="Delete schedule"
                                >
                                  <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                                    <polyline points="3 6 5 6 21 6" />
                                    <path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2" />
                                    <line x1="10" y1="11" x2="10" y2="17" />
                                    <line x1="14" y1="11" x2="14" y2="17" />
                                  </svg>
                                </button>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </td>
                );
              })}
            </tr>
          );
        })}
      </tbody>
    </table>
  );

  return (
    <div ref={containerRef} className="schedule-table-container">

      {/* Toolbar Row */}
      <div className="schedule-toolbar no-print">
        {((isAdmin && (onDeleteAll || onToggleDeleteMode)) || (viewType === 'faculty' && onToggleFreeTimeMode)) ? (
          <div className="schedule-toolbar-actions">
            {isAdmin && onDeleteAll && (
              <button
                className="btn btn-sm schedule-viewer-btn schedule-viewer-delete-btn"
                onClick={onDeleteAll}
                style={{
                  backgroundColor: 'var(--danger-bg, #fee2e2)',
                  color: 'var(--danger-text, #ef4444)',
                  border: '1px solid currentColor',
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px'
                }}
                title="Delete all schedules in current view"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><polyline points="3 6 5 6 21 6"></polyline><path d="M19 6v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6m3 0V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"></path></svg>
                Delete All
              </button>
            )}
            {isAdmin && onToggleDeleteMode && (
              <button
                className={`btn btn-sm schedule-viewer-btn schedule-viewer-edit-btn ${isDeleteMode ? 'btn-danger' : 'btn-outline'}`}
                onClick={onToggleDeleteMode}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  backgroundColor: isDeleteMode ? '#fee2e2' : 'white',
                  color: isDeleteMode ? '#dc2626' : 'var(--text-main)',
                  border: `1px solid ${isDeleteMode ? '#fca5a5' : 'var(--border-color)'}`
                }}
                title="Toggle edit mode to delete individual schedules"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M12 20h9"></path><path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4L16.5 3.5z"></path></svg>
                {isDeleteMode ? 'Done Editing' : 'Edit Schedules'}
              </button>
            )}
            {viewType === 'faculty' && onToggleFreeTimeMode && (
              <button
                type="button"
                className={`btn btn-sm schedule-viewer-btn schedule-viewer-freetime-btn ${isFreeTimeMode ? 'active' : ''}`}
                onClick={onToggleFreeTimeMode}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: '6px',
                  backgroundColor: isFreeTimeMode ? '#eff6ff' : 'white',
                  color: isFreeTimeMode ? '#2563eb' : 'var(--text-main)',
                  border: `1.5px solid ${isFreeTimeMode ? '#3b82f6' : 'var(--border-color)'}`,
                  fontWeight: 600
                }}
                title="Type or assign activity text in the faculty's available/free time slots"
              >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
                  <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
                </svg>
                {isFreeTimeMode ? 'Done Free Time Text' : 'Free Time Activity Text'}
              </button>
            )}
          </div>
        ) : (
          <div style={{ marginLeft: 'auto' }}></div>
        )}

        {/* Fullscreen Toggle Button */}
        <button
          className="fullscreen-btn"
          onClick={toggleFullscreen}
          title={isFullscreen ? 'Exit fullscreen' : 'Fullscreen'}
          style={{ marginLeft: 'auto' }}
        >
          {isFullscreen ? (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" /></svg>
          ) : (
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M8 3H5a2 2 0 0 0-2 2v3m18 0V5a2 2 0 0 0-2-2h-3m0 18h3a2 2 0 0 0 2-2v-3M3 16v3a2 2 0 0 0 2 2h3" /></svg>
          )}
          <span>{isFullscreen ? 'Exit Fullscreen' : 'Fullscreen'}</span>
        </button>
      </div>

      {/* Free Time Activity Mode Interactive Banner */}
      {renderFreeTimeBanner()}

      {/* Header */}
      <div className="schedule-doc-header">
        <div className="schedule-doc-logo">
          <img
            src={LOGO_SRC}
            alt="Capiz State University Logo"
            onError={(e) => {
              const img = e.currentTarget;
              if (!img.dataset.fallbackStep) {
                img.dataset.fallbackStep = '1';
                img.src = SECONDARY_LOGO;
              } else if (img.dataset.fallbackStep === '1') {
                img.dataset.fallbackStep = '2';
                img.src = FALLBACK_LOGO;
              }
            }}
          />
        </div>
        <div className="schedule-doc-title" style={hideOfficialDetails ? { borderRight: 'none' } : undefined}>
          <h2>CAPIZ STATE UNIVERSITY</h2>
          <h3>{title}</h3>
        </div>
        {!hideOfficialDetails && (
          <div className="schedule-doc-meta">
            <div><strong>Doc. Code:</strong> CAPSU-F-045</div>
            <div><strong>Revision No.:</strong> 01</div>
            <div><strong>Effectivity:</strong> August 2026</div>
          </div>
        )}
      </div>

      {/* Subject Summary Table */}
      <div className="schedule-summary-container" style={{ margin: '20px 0', padding: '0 10px', width: '100%', overflowX: 'auto', overscrollBehaviorY: 'auto' }}>
        <div style={{ textAlign: 'center', marginBottom: '15px' }}>
          <h3 style={{ margin: 0, fontSize: '1.1rem', color: '#033279', textTransform: 'uppercase' }}>{fullDepartmentName}</h3>
          <h4 style={{ margin: '5px 0', fontSize: '0.9rem', color: '#000' }}>SCHEDULE OF CLASSES</h4>
          <p style={{ margin: 0, fontSize: '0.85rem', color: '#000' }}>{semesterInfo || 'First Semester, School Year 2026 - 2027'}</p>
        </div>
        <table className="schedule-summary-table" style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem', color: '#000', marginBottom: '20px' }}>
          <thead>
            <tr>
              <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left', backgroundColor: '#fff', fontWeight: 'bold' }}>Subject</th>
              <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left', backgroundColor: '#fff', fontWeight: 'bold' }}>Description</th>
              <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'center', backgroundColor: '#fff', fontWeight: 'bold' }}>Unit</th>
              <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left', backgroundColor: '#fff', fontWeight: 'bold' }}>Faculty</th>
              <th style={{ border: '1px solid #000', padding: '6px', textAlign: 'left', backgroundColor: '#fff', fontWeight: 'bold' }}>Room</th>
            </tr>
          </thead>
          <tbody>
            {uniqueSubjectsList.map(s => {
              const rowKey = `${s.subject?.id || s.subject?.code || s.id}_${s.section?.id || s.section?.name || 'none'}`;
              return (
                <tr key={rowKey}>
                  <td style={{ border: '1px solid #000', padding: '6px' }}>{s.subject?.code || ''}</td>
                  <td style={{ border: '1px solid #000', padding: '6px' }}>{s.subject?.name || s.subject?.title || s.subject?.description || ''}</td>
                  <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'center' }}>{s.displayUnits ?? s.subject?.credits ?? ''}</td>
                  <td style={{ border: '1px solid #000', padding: '6px' }}>{s.professor?.name || ''}</td>
                  <td style={{ border: '1px solid #000', padding: '6px' }}>{s.roomNameList}</td>
                </tr>
              );
            })}
            <tr>
              <td colSpan="2" style={{ border: '1px solid #000', padding: '6px', textAlign: 'center', fontWeight: 'bold' }}>Total</td>
              <td style={{ border: '1px solid #000', padding: '6px', textAlign: 'center', fontWeight: 'bold' }}>{totalUnits}</td>
              <td colSpan="2" style={{ border: '1px solid #000', padding: '6px' }}></td>
            </tr>
          </tbody>
        </table>
      </div>

      {/* Main Grid View */}
      <div className="table-wrapper" style={{ overscrollBehaviorY: 'auto' }}>
        {renderScheduleGrid()}
      </div>

      {/* Fullscreen Timetable View — Identical Look, Uniform Square Scaling, Zero Scroll */}
      {isFullscreen && createPortal(
        <div
          ref={fsViewportRef}
          className="fs-overlay-root no-print"
          role="dialog"
          aria-modal="true"
          aria-label={title}
        >
          <div
            className="fs-scale-box"
            style={{
              width: `${Math.round(fsMetrics.tableW * fsUniformScale)}px`,
              height: `${Math.round(fsMetrics.tableH * fsUniformScale)}px`,
            }}
          >
            <div
              ref={fsStageRef}
              className="fs-table-stage"
              style={{
                width: `${CANONICAL_FULLSCREEN_TABLE_WIDTH}px`,
                transform: `scale(${fsUniformScale})`,
                transformOrigin: 'top left',
              }}
            >
              {renderScheduleGrid()}
            </div>
          </div>

          <button
            type="button"
            className="fs-exit-floating-btn"
            onClick={exitFullscreen}
            title="Exit Fullscreen (Esc)"
            aria-label="Exit Fullscreen"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
              <path d="M8 3v3a2 2 0 0 1-2 2H3m18 0h-3a2 2 0 0 1-2-2V3m0 18v-3a2 2 0 0 1 2-2h3M3 16h3a2 2 0 0 1 2 2v3" />
            </svg>
          </button>
        </div>,
        document.body
      )}

      {/* Preview Modal */}
      {previewImage && createPortal(
        <div style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(0,0,0,0.7)', zIndex: 100000, display: 'flex', flexDirection: 'column', padding: '20px' }}>
          <div style={{ backgroundColor: 'white', margin: 'auto', padding: '16px', borderRadius: '12px', maxWidth: '95vw', width: '900px', maxHeight: '90vh', display: 'flex', flexDirection: 'column' }}>
            <h3 style={{ marginTop: 0, marginBottom: '12px', fontSize: '1.1rem' }}>Schedule Preview</h3>
            <div style={{ maxHeight: '65vh', overflow: 'auto', border: '1px solid var(--border-color)', borderRadius: '8px', marginBottom: '16px', backgroundColor: '#f9fafb', display: 'flex', justifyContent: 'center', alignItems: 'flex-start', padding: '8px' }}>
              <img src={previewImage} alt="Schedule Preview" style={{ maxWidth: '100%', width: 'auto', height: 'auto', display: 'block', margin: '0 auto', imageRendering: 'high-quality' }} />
            </div>
            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '10px' }}>
              <button className="btn btn-outline" onClick={() => setPreviewImage(null)}>Cancel</button>
              <button className="btn btn-primary" onClick={handleDownloadImage}>
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path><polyline points="7 10 12 15 17 10"></polyline><line x1="12" y1="15" x2="12" y2="3"></line></svg>
                Download Image
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}

      {/* Toast Notification */}
      {(errorToast || successToast) && createPortal(
        <div style={{
          position: 'fixed',
          bottom: '30px',
          right: '30px',
          background: errorToast ? 'var(--danger)' : 'var(--success)',
          color: 'white',
          padding: '16px 24px',
          borderRadius: '12px',
          boxShadow: '0 8px 30px rgba(0,0,0,0.15)',
          zIndex: 999999,
          display: 'flex',
          alignItems: 'flex-start',
          gap: '12px',
          maxWidth: '400px'
        }}>
          {errorToast ? (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0, marginTop: '2px' }}><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>
          ) : (
            <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ flexShrink: 0, marginTop: '2px' }}><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"></path><polyline points="22 4 12 14.01 9 11.01"></polyline></svg>
          )}
          <div style={{ display: 'flex', flexDirection: 'column' }}>
            <span style={{ fontWeight: 'bold', fontSize: '1rem', marginBottom: '4px' }}>
              {errorToast ? 'Error' : 'Success'}
            </span>
            <span style={{ fontSize: '0.85rem', opacity: 0.9, whiteSpace: 'pre-line', lineHeight: '1.4' }}>
              {errorToast || successToast}
            </span>
          </div>
          <button
            onClick={() => { setErrorToast(null); setSuccessToast(null); }}
            style={{ background: 'transparent', border: 'none', color: 'white', opacity: 0.7, cursor: 'pointer', marginLeft: 'auto', padding: '4px' }}
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
          </button>
        </div>,
        document.body
      )}
    </div>
  );
});

export default ScheduleTable;
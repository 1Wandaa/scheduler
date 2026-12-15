/**
 * schedulingService.js - Targeted scheduling algorithms.
 *
 * Extracted from Dashboard.jsx. Contains the 3-pass heuristic scheduler
 * (by section, by room, by faculty) and the legacy brute-force auto-scheduler.
 *
 * These are the "targeted" scheduling modes that complement the GA engine.
 * They run on the main thread and write directly to Firestore via the
 * addSchedule callback.
 */

import { TIME_SLOTS, DAYS, getScheduleConfig, isLunchSlot, overlapsLunchBreak } from '../config/constants';
import {
  getEligibleProfessors,
  applyAIRanking,
  slotsNeededFromIndex,
  getTimeSlotIndex,
  entitiesMatch,
  normalizeDay,
  getEligibleRoomsTiered,
  isRoomAllowedFor,
  isProfessorAllowedInRoom,
  isProfessorStageLocked,
  professorPrefersRoom,
  getMeetingTimeLabel,
  getScheduleTimeRange,
  resolveToDayPair,
  getProfessorMaxUnits,
  getSubjectWeeklyHours,
  computeProfessorWorkloadUnits,
  getLecLabComponentMeta,
} from '../utils/scheduleUtils';
import { resolveUnscheduledClasses } from '../utils/scheduleAI';

/**
 * Yield to the main thread without using setTimeout.
 * MessageChannel.postMessage is NOT throttled when the tab is hidden,
 * unlike setTimeout which browsers clamp to >=1000ms in background tabs.
 * This prevents the scheduler from stalling when the user alt-tabs.
 */
function yieldToMain() {
  return new Promise((resolve) => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => {
      ch.port1.close();
      ch.port2.close();
      resolve();
    };
    ch.port2.postMessage(null);
  });
}

const FRAME_BUDGET_MS = 16;
function createFrameYielder() {
  let lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return async (force = false) => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (force || now - lastYield >= FRAME_BUDGET_MS) {
      await yieldToMain();
      lastYield = typeof performance !== 'undefined' ? performance.now() : Date.now();
    }
  };
}

//
//  Helper: Eligible resource pools
//

/**
 * Get tiered eligible rooms for a subject+section, optionally filtered
 * by a fixed professor's room restrictions.
 */
function getEligibleRooms(rooms, subject, section, constraints, component) {
  let activeSubject = subject;
  if (constraints && constraints.respectLabs === false) {
    activeSubject = { ...subject, requiredLab: false, isFoodLab: false };
  } else if (component === 'Lecture') {
    // Lecture component of a Lec/Lab course does not require specialized lab rooms
    activeSubject = { ...subject, requiredLab: false, isFoodLab: false };
  }
  const tiers = getEligibleRoomsTiered(rooms, activeSubject, section);
  const fixedProf = constraints?.fixedProfessor;
  if (fixedProf) {
    const filterProf = (arr) => arr.filter((r) => isProfessorAllowedInRoom(r, fixedProf, activeSubject, section, rooms));
    const flatFiltered = filterProf(tiers.flat);
    const prefRooms = flatFiltered.filter((r) => professorPrefersRoom(fixedProf, r));
    const tier1Base = filterProf(tiers.tier1);
    const tier1Merged = prefRooms.length > 0
      ? [...prefRooms, ...tier1Base.filter((r) => !prefRooms.some((pr) => String(pr.id) === String(r.id)))]
      : tier1Base;
    return {
      tier1: tier1Merged,
      tier2: filterProf(tiers.tier2),
      tier3: filterProf(tiers.tier3),
      flat: flatFiltered,
    };
  }
  return tiers;
}

/**
 * Get eligible professors for a subject+section, optionally re-ranked
 * by AI professor map.
 */
function getEligibleProfs(professors, subject, section, constraints) {
  if (!subject) return [];
  const basePool = getEligibleProfessors(professors, subject, section);
  if (constraints?.aiProfessorMap?.[subject.id]) {
    return applyAIRanking(basePool, constraints.aiProfessorMap[subject.id]);
  }
  return basePool;
}

//
//  Core: Build assignment list from subject enrollments
//

function buildAssignments(subjects, sections, activeSemester, filter) {
  const assignments = [];
  for (const section of sections) {
    const uniqueSubjects = [...new Set(section.subjects || [])];
    const seenSubjectIds = new Set();
    for (const subId of uniqueSubjects) {
      const subject = subjects.find((su) => su.id === subId || su.code === subId);
      if (!subject) continue;
      if (seenSubjectIds.has(String(subject.id))) continue;
      seenSubjectIds.add(String(subject.id));
      if (subject.semester && subject.semester !== 'Both' && subject.semester !== activeSemester) continue;
      if (filter && !filter(subject, section)) continue;

      if (subject.hasLecLab) {
        const lecHours = Number(subject.lectureHours) || 0;
        const labHours = Number(subject.labHours) || 0;
        if (lecHours > 0) {
          const lecMeta = getLecLabComponentMeta(subject, 'Lecture');
          for (let i = 0; i < lecMeta.meetingsCount; i++) {
            assignments.push({ subject, section, meetingIndex: i + 1, targetDuration: lecMeta.hoursPerMeeting, component: 'Lecture' });
          }
        }
        if (labHours > 0) {
          const labMeta = getLecLabComponentMeta(subject, 'Laboratory');
          for (let i = 0; i < labMeta.meetingsCount; i++) {
            assignments.push({ subject, section, meetingIndex: i + 1, targetDuration: labMeta.hoursPerMeeting, component: 'Laboratory' });
          }
        }
        // Fallback: if both are 0, treat as a normal subject
        if (lecHours === 0 && labHours === 0) {
          const weeklyHours = getSubjectWeeklyHours(subject);
          const targetDuration = Number(subject.hoursPerMeeting) || 1.5;
          const meetings = Math.max(1, Math.ceil(weeklyHours / targetDuration));
          for (let i = 0; i < meetings; i++) {
            assignments.push({ subject, section, meetingIndex: i + 1, targetDuration });
          }
        }
      } else {
        const weeklyHours = getSubjectWeeklyHours(subject);
        const targetDuration = Number(subject.hoursPerMeeting) || 1.5;
        const meetings = Math.max(1, Math.ceil(weeklyHours / targetDuration));
        for (let i = 0; i < meetings; i++) {
          assignments.push({ subject, section, meetingIndex: i + 1, targetDuration });
        }
      }
    }
  }
  return assignments;
}

//
//  3-Pass Targeted Scheduler
//

/**
 * Schedule a set of assignments using a 3-pass heuristic approach:
 *   Pass 1 - STRICT: Department rooms only, paired days enforced
 *   Pass 2 - SHARED: Department + Shared rooms, any days
 *   Pass 3 - FALLBACK: ALL rooms (including cross-department overflow)
 *
 * @param {Object[]} assignments - list of { subject, section, meetingIndex, targetDuration }
 * @param {Object} context - { professors, rooms, subjects, sections, activeSchedules }
 * @param {Object} constraints - { fixedRoom?, fixedProfessor?, respectLabs, preventDoubleBooking, aiProfessorMap? }
 * @param {Function} addScheduleFn - async (schedule) => { ok: boolean, errors?: string[] }
 * @returns {{ results: Object[], unscheduled: Object[], error: string|null }}
 */
export async function runTargetedScheduler(assignments, context, constraints, addScheduleFn, options = {}) {
  const { professors, rooms, activeSchedules } = context;
  const { onProgress, onStatus, signal } = options;
  const maybeYield = createFrameYielder();

  // Resolve schedule mode configuration (standard 5-day or 4-day)
  const scheduleMode = constraints?.scheduleMode || 'standard';
  const config = getScheduleConfig(scheduleMode);
  const ACTIVE_TIME_SLOTS = config.timeSlots;
  const ACTIVE_DAYS = config.days;
  const PREFERRED_PAIRS = constraints?.preferredPairs || config.preferredPairs;

  // Early abort check - yield so pending Cancel clicks can fire
  await yieldToMain();
  if (signal?.aborted) return { results: [], unscheduled: [], error: 'Cancelled by user.' };

  const results = [];
  const unscheduled = [];
  const fixedRoom = constraints?.fixedRoom || null;
  const fixedProfessor = constraints?.fixedProfessor || null;
  const temp = [];
  const tempByDay = new Map();
  const rangeCache = new WeakMap();
  const slotInfoCache = new WeakMap();
  const candidateSlotMetaCache = new Map();

  const getCachedRange = (s) => {
    let r = rangeCache.get(s);
    if (!r) {
      r = getScheduleTimeRange(s, scheduleMode);
      rangeCache.set(s, r);
    }
    return r;
  };

  const getCachedSlotInfo = (s) => {
    let info = slotInfoCache.get(s);
    if (!info) {
      const sStart = getTimeSlotIndex(s.timeSlot, scheduleMode);
      const sNeeded = sStart >= 0 ? slotsNeededFromIndex(sStart, s.hours || s.subject?.hoursPerMeeting, scheduleMode) : 0;
      info = { startIdx: sStart, endIdx: sStart + sNeeded - 1 };
      slotInfoCache.set(s, info);
    }
    return info;
  };

  const addTemp = (item) => {
    temp.push(item);
    const d = normalizeDay(item.day) || item.day;
    let arr = tempByDay.get(d);
    if (!arr) {
      arr = [];
      tempByDay.set(d, arr);
    }
    arr.push(item);
  };

  const addTempMany = (items) => {
    for (let i = 0; i < items.length; i++) addTemp(items[i]);
  };

  const removeTemp = (item) => {
    const idx = temp.indexOf(item);
    if (idx !== -1) temp.splice(idx, 1);
    const d = normalizeDay(item.day) || item.day;
    const arr = tempByDay.get(d);
    if (arr) {
      const di = arr.indexOf(item);
      if (di !== -1) arr.splice(di, 1);
    }
  };

  addTempMany(activeSchedules);

  let lastValidationError = null;

  const wrappedAddSchedule = async (s) => {
    const res = await addScheduleFn(s);
    if (res?.ok === false) {
      lastValidationError = res.error || 'Unknown scheduling error';
    }
    return res;
  };

  // 1. Group assignments by Section + Subject
  const groupsMap = new Map();
  for (const a of assignments) {
    const componentStr = a.component ? `_${a.component}` : '';
    const key = `${a.section?.id || 'none'}_${a.subject?.id}${componentStr}`;
    if (!groupsMap.has(key)) {
      groupsMap.set(key, {
        subject: a.subject,
        section: a.section,
        component: a.component,
        targetDuration: a.targetDuration,
        count: 0
      });
    }
    groupsMap.get(key).count++;
  }

  // Reduce counts by already-scheduled to prevent duplicates (accounting for consolidated full-block Friday sessions)
  for (const s of temp) {
    const componentStr = s.component ? `_${s.component}` : '';
    const key = `${s.section?.id || 'none'}_${s.subject?.id}${componentStr}`;
    if (groupsMap.has(key)) {
      const g = groupsMap.get(key);
      const sHours = Number(s.hours) || g.targetDuration || 1.5;
      const meetingsCovered = g.targetDuration > 0 ? Math.max(1, Math.round(sHours / g.targetDuration)) : 1;
      g.count -= meetingsCovered;
    }
  }

  // Helper: canonical group key including Lec/Lab component
  const getGroupKey = (g) => `${g.section?.id || 'none'}_${g.subject?.id}${g.component ? `_${g.component}` : ''}`;

  // Helper: compute a professor's current/projected workload state from temp
  const getProfLoadState = (professor, candSubject = null, candSection = null, candComponent = undefined) => {
    const profId = String(professor.id);
    const profSchedules = temp.filter((s) => String(s.professor?.id) === profId);
    const currentLoad = computeProfessorWorkloadUnits(profSchedules);
    const maxUnits = getProfessorMaxUnits(professor);
    if (!candSubject) {
      return {
        profSchedules,
        currentLoad,
        projectedLoad: currentLoad,
        neededUnits: 0,
        maxUnits,
        exceedsMax: currentLoad > maxUnits,
        teachesPartnerComponent: false,
      };
    }
    const projectedLoad = computeProfessorWorkloadUnits([
      ...profSchedules,
      { subject: candSubject, section: candSection, component: candComponent },
    ]);
    const neededUnits = Math.max(0, Math.round(projectedLoad - currentLoad));
    const exceedsMax = projectedLoad > maxUnits;
    const teachesPartnerComponent = Boolean(
      candSubject?.hasLecLab &&
        candComponent &&
        profSchedules.some(
          (s) =>
            entitiesMatch(s.subject, candSubject) &&
            entitiesMatch(s.section, candSection) &&
            s.component &&
            s.component !== candComponent
        )
    );
    return {
      profSchedules,
      currentLoad,
      projectedLoad,
      neededUnits,
      maxUnits,
      exceedsMax,
      teachesPartnerComponent,
    };
  };

  // Helper: compute a professor's remaining unit capacity from temp
  const getProfRemainingCapacity = (professor) => {
    const { maxUnits, currentLoad } = getProfLoadState(professor);
    return Math.round(maxUnits - currentLoad);
  };

  // Sort by constraint tightness: PE → Lab/FoodLab → fewest eligible rooms → fewest eligible profs → tightest capacity
  const allGroups = Array.from(groupsMap.values())
    .filter((g) => g.count > 0)
    .map((g) => {
      const eligibleRoomCount = fixedRoom ? 1 : getEligibleRooms(rooms, g.subject, g.section, constraints, g.component).flat.length;
      const profPoolForSort = fixedProfessor ? [fixedProfessor] : getEligibleProfs(professors, g.subject, g.section, constraints);
      const eligibleProfCount = profPoolForSort.length;
      const totalCapacity = profPoolForSort.reduce((sum, p) => sum + Math.max(0, getProfRemainingCapacity(p)), 0);
      return { ...g, _eligibleRooms: eligibleRoomCount, _eligibleProfs: eligibleProfCount, _totalCapacity: totalCapacity };
    })
    .sort((a, b) => {
      const aPE = (a.subject?.code || '').toUpperCase().startsWith('PE') ? 1 : 0;
      const bPE = (b.subject?.code || '').toUpperCase().startsWith('PE') ? 1 : 0;
      if (aPE !== bPE) return bPE - aPE;
      const aLab = a.component !== 'Lecture' && (a.subject?.requiredLab || a.subject?.isFoodLab) ? 1 : 0;
      const bLab = b.component !== 'Lecture' && (b.subject?.requiredLab || b.subject?.isFoodLab) ? 1 : 0;
      if (aLab !== bLab) return bLab - aLab;
      // Place multi-meeting paired classes ahead of short 1-meeting non-PE/non-Lab classes
      // so 1-hour single sessions fit cleanly around finished Mon–Wed / Tue–Thu pairs without breaking them
      const aShortSingle = a.count === 1 && (a.targetDuration || a.subject?.hoursPerMeeting || 1.5) <= 1.5 ? 1 : 0;
      const bShortSingle = b.count === 1 && (b.targetDuration || b.subject?.hoursPerMeeting || 1.5) <= 1.5 ? 1 : 0;
      if (aShortSingle !== bShortSingle) return aShortSingle - bShortSingle;
      if (a._eligibleRooms !== b._eligibleRooms) return a._eligibleRooms - b._eligibleRooms;
      if (a._eligibleProfs !== b._eligibleProfs) return a._eligibleProfs - b._eligibleProfs;
      if (a._totalCapacity !== b._totalCapacity) return a._totalCapacity - b._totalCapacity;
      return 0;
    });

  // Precompute each professor's workload profile across the term (existing schedules,
  // current run groups, and campus-wide enrollments) so single-subject / light-load
  // professors are recognized reliably in all modes (full, section, faculty, room).
  const profProfileMap = new Map();
  {
    const profClassKeys = new Map();
    const profSubjectKeys = new Map();
    const recordProfAssignment = (profId, sub, sec) => {
      if (!profId || !sub) return;
      const pid = String(profId);
      const subKey = String(sub.id || sub.code || sub.name || 'x').trim().toLowerCase();
      const secKey = String(sec?.id || sec?.name || 'none').trim().toLowerCase();
      let classSet = profClassKeys.get(pid);
      if (!classSet) {
        classSet = new Set();
        profClassKeys.set(pid, classSet);
      }
      classSet.add(`${subKey}__${secKey}`);

      let subSet = profSubjectKeys.get(pid);
      if (!subSet) {
        subSet = new Set();
        profSubjectKeys.set(pid, subSet);
      }
      subSet.add(subKey);
    };

    for (const s of activeSchedules || []) {
      if (s?.professor?.id && s?.subject) {
        recordProfAssignment(s.professor.id, s.subject, s.section);
      }
    }

    const runSemesters = new Set(
      allGroups.map((g) => g.subject?.semester).filter((sem) => sem && sem !== 'Both')
    );

    for (const g of allGroups) {
      const elig = fixedProfessor ? [fixedProfessor] : getEligibleProfs(professors, g.subject, g.section, constraints);
      for (const p of elig) {
        recordProfAssignment(p.id, g.subject, g.section);
      }
    }

    if (Array.isArray(context.sections) && Array.isArray(context.subjects)) {
      for (const sec of context.sections) {
        const seen = new Set();
        for (const subRef of sec.subjects || []) {
          const sub = context.subjects.find((su) => su.id === subRef || su.code === subRef);
          if (!sub || seen.has(String(sub.id))) continue;
          seen.add(String(sub.id));
          if (runSemesters.size > 0 && sub.semester && sub.semester !== 'Both' && !runSemesters.has(sub.semester)) {
            continue;
          }
          const elig = getEligibleProfessors(professors, sub, sec);
          for (const p of elig) {
            recordProfAssignment(p.id, sub, sec);
          }
        }
      }
    }

    for (const p of professors || []) {
      const pid = String(p.id);
      const expectedClassCount = profClassKeys.get(pid)?.size || 0;
      const expectedSubjectCount = profSubjectKeys.get(pid)?.size || 0;
      const maxUnits = getProfessorMaxUnits(p);
      const specCount = Array.isArray(p.specialization) ? p.specialization.length : 0;
      profProfileMap.set(pid, {
        expectedClassCount,
        expectedSubjectCount,
        isSingleSubjectProf: expectedClassCount <= 1 || (expectedSubjectCount <= 1 && maxUnits <= 3) || (maxUnits <= 3 && specCount <= 1),
        isLightLoadProf: expectedClassCount <= 2 || maxUnits <= 3,
      });
    }
  }

  const placedKeys = new Set();
  const totalGroups = allGroups.length;

  // Helper: report progress and yield on frame budget
  const reportProgress = async (pass, groupIndex, passTotal, customRange = null, detail = null) => {
    if (onProgress) {
      // Pass 1 = 0-35%, Pass 2 = 35-60%, Pass 3 = 60-80%, Pass 3.5 = 80-92%, Pass 4 = 92-100%
      const passWeights = [0, 0.35, 0.60, 0.80, 1.0];
      const passStart = customRange ? customRange[0] : (passWeights[pass - 1] || 0);
      const passEnd = customRange ? customRange[1] : (passWeights[pass] || 1);
      const passProgress = passTotal > 0 ? (groupIndex + 1) / passTotal : 1;
      const pct = Math.round((passStart + (passEnd - passStart) * passProgress) * 100);
      onProgress({ percent: Math.min(pct, 100), placed: placedKeys.size, total: totalGroups, pass, detail });
    }
    await maybeYield();
  };

  const timetableStart = config.allowSevenAm ? 420 : 450;
  const timetableEnd = 1080; // 6:00 PM

  const getSlotMeta = (timeSlot, subject, customHours, customComponent) => {
    if (isLunchSlot(timeSlot)) return null;
    const effHours = Number(customHours) || Number(subject?.hoursPerMeeting) || 1.5;
    const cacheKey = `${timeSlot.id}_${effHours}`;
    let meta = candidateSlotMetaCache.get(cacheKey);
    if (meta === undefined) {
      const startIdx = getTimeSlotIndex(timeSlot, scheduleMode);
      const neededSlots = startIdx >= 0 ? slotsNeededFromIndex(startIdx, effHours, scheduleMode) : 0;
      if (startIdx < 0 || neededSlots === 0) {
        meta = null;
      } else {
        const range = getScheduleTimeRange(
          { timeSlot, hours: effHours, subject: { hoursPerMeeting: effHours }, component: customComponent },
          scheduleMode
        );
        if (
          !range ||
          (range.start === 0 && range.end === 0) ||
          range.start < timetableStart ||
          range.start >= timetableEnd ||
          range.end > timetableEnd ||
          overlapsLunchBreak(range.start, range.end)
        ) {
          meta = null;
        } else {
          meta = { startIdx, endIdx: startIdx + neededSlots - 1, neededSlots, start: range.start, end: range.end };
        }
      }
      candidateSlotMetaCache.set(cacheKey, meta);
    }
    if (!meta) return null;
    if (subject?.code?.toUpperCase().startsWith('PE') && (String(timeSlot.id) === '1' || String(timeSlot.id) === '2')) {
      return null;
    }
    return meta;
  };

  // Fast O(day-items) conflict check using cached minute ranges before entity matching
  const isSlotFree = (room, professor, subject, section, day, timeSlot, customHours, customComponent, precomputedMeta = null) => {
    const meta = precomputedMeta || getSlotMeta(timeSlot, subject, customHours, customComponent);
    if (!meta) return false;

    const dayScheds = tempByDay.get(day);
    if (!dayScheds || dayScheds.length === 0) return true;

    const candStart = meta.start;
    const candEnd = meta.end;
    for (let i = 0; i < dayScheds.length; i++) {
      const s = dayScheds[i];
      const sRange = getCachedRange(s);
      if (sRange.start === 0 && sRange.end === 0) continue;
      if (candStart >= sRange.end || candEnd <= sRange.start) continue;

      if (
        entitiesMatch(room, s.room) ||
        entitiesMatch(professor, s.professor) ||
        entitiesMatch(section, s.section)
      ) {
        return false;
      }
    }
    return true;
  };

  const hasStage = rooms.some((r) => (r.name || '').toLowerCase().includes('stage'));

  // Helper: attempt to place a single group
  const tryPlaceGroup = async (group, roomPool, usePairsOnly, placeOpts = {}) => {
    const { includeDiagnostics = false, allowFlexFallback = true } = placeOpts;
    const { subject, section, count } = group;
    let rawProfPool;
    if (fixedProfessor) {
      const eligible = getEligibleProfs(professors, subject, section, constraints);
      rawProfPool = eligible.filter(p => String(p.id) === String(fixedProfessor.id));
    } else {
      rawProfPool = getEligibleProfs(professors, subject, section, constraints);
      if (subject?.hasLecLab && group.component && rawProfPool.length > 1) {
        const existingPartner = temp.find(
          s =>
            entitiesMatch(s.subject, subject) &&
            entitiesMatch(s.section, section) &&
            s.professor?.id &&
            rawProfPool.some(p => String(p.id) === String(s.professor.id))
        );
        if (existingPartner) {
          rawProfPool = rawProfPool.filter(p => String(p.id) === String(existingPartner.professor.id));
        }
      }
    }

    if (rawProfPool.length === 0) {
      if (!includeDiagnostics) return { success: false };
      return {
        success: false,
        reason: fixedProfessor
          ? `Faculty "${fixedProfessor.name}" is not assigned or eligible to teach ${subject?.code || 'this subject'} for section ${section?.name || ''}.`
          : `No faculty assigned to teach ${subject?.code || 'this subject'}.`,
        details: {
          professors: [],
          rooms: roomPool.map((r) => ({ id: r.id, name: r.name, type: r.type || 'Lecture' })),
          suggestion: `Go to Faculty Management or Teaching Load Management and assign an eligible instructor to ${subject?.code || 'this subject'} (${section?.name || ''}).`
        }
      };
    }

    if (roomPool.length === 0) {
      if (!includeDiagnostics) return { success: false };
      const labType = subject?.requiredLab ? 'Computer Lab' : subject?.isFoodLab ? 'Food Lab' : 'Standard Room';
      return {
        success: false,
        reason: `No ${labType.toLowerCase()} available for ${subject?.code || 'this subject'}.`,
        details: {
          professors: rawProfPool.map((p) => ({ id: p.id, name: p.name })),
          rooms: [],
          suggestion: `Add a ${labType.toLowerCase()} in Room Management or check if existing ones are set up correctly.`
        }
      };
    }

    // Sort professors: keep split Lec/Lab components with the same professor first, then by remaining capacity
    const profPool = [...rawProfPool].sort((a, b) => {
      const stateA = getProfLoadState(a, subject, section, group.component);
      const stateB = getProfLoadState(b, subject, section, group.component);
      if (stateA.teachesPartnerComponent !== stateB.teachesPartnerComponent) {
        return stateA.teachesPartnerComponent ? -1 : 1;
      }
      return (stateB.maxUnits - stateB.currentLoad) - (stateA.maxUnits - stateA.currentLoad);
    });

    let profMaxUnitsReached = false;
    let anyProfEligibleForRooms = false;
    let profMaxUnitsCount = 0;
    const totalProfsChecked = profPool.length;

    const validPlacements = [];
    const secIdStr = section?.id != null ? String(section.id) : '';
    const targetHours = group.targetDuration || subject?.hoursPerMeeting || 1.5;
    const isShortSingleMeeting = count === 1 && targetHours <= 1.5;

    // Helper: detect if the gap between two slot ranges is purely the mandatory lunch break
    const isLunchOnlyGap = (earlierEndIdx, laterStartIdx) => {
      if (laterStartIdx <= earlierEndIdx + 1) return false;
      for (let idx = earlierEndIdx + 1; idx < laterStartIdx; idx++) {
        if (!isLunchSlot(ACTIVE_TIME_SLOTS[idx])) return false;
      }
      return true;
    };

    // Fast single-day score computed once per free day
    const computeSingleDayScore = (day, slotMeta, candidateTimeSlot, candidateRoom, candidateProf) => {
      let score = 0;
      const startIdx = slotMeta.startIdx;
      const endIdx = slotMeta.endIdx;
      const effectiveDuration = (slotMeta.end - slotMeta.start) / 60;
      const profIdStr = String(candidateProf.id);
      const roomIdStr = String(candidateRoom.id);
      const profProfile = profProfileMap.get(profIdStr);
      const isSingleSubjectProf = Boolean(profProfile?.isSingleSubjectProf);
      const isFriday = day === 'Friday';
      const isMorning = slotMeta.end <= 690; // Ends at or before 11:30 AM
      const isLateAfternoon = slotMeta.start >= 930 && slotMeta.end <= 1020; // 3:30 PM – 5:00 PM
      const extendsPastFivePm = slotMeta.end > 1020; // Extends into 5:00 PM – 6:00 PM overflow band
      const startsAtFivePmOrLater = slotMeta.start >= 1020;

      const dayScheds = tempByDay.get(day);
      let secCount = 0;
      let secAdjacent = false;
      let secGaps = 0;
      let profDayCount = 0;
      let profAdjacent = false;
      let profSameHalfDay = false;
      let profGaps = 0;
      let roomAdjacent = false;
      let roomGaps = 0;

      if (dayScheds && dayScheds.length > 0) {
        for (let i = 0; i < dayScheds.length; i++) {
          const s = dayScheds[i];
          const { startIdx: sStart, endIdx: sEnd } = getCachedSlotInfo(s);
          if (sStart < 0) continue;

          if (secIdStr && String(s.section?.id) === secIdStr) {
            secCount++;
            if (sEnd === startIdx - 1 || sStart === endIdx + 1) secAdjacent = true;
            else {
              const earlierEnd = sStart > endIdx ? endIdx : sEnd;
              const laterStart = sStart > endIdx ? sStart : startIdx;
              if (!isLunchOnlyGap(earlierEnd, laterStart)) {
                const gap = laterStart - earlierEnd - 1;
                if (gap === 1) secGaps -= 50;
                else if (gap === 2) secGaps -= 10;
              }
            }
          }
          if (String(s.professor?.id) === profIdStr) {
            profDayCount++;
            const sRange = getCachedRange(s);
            const sIsMorning = sRange.end > 0 && sRange.end <= 690;
            if (sIsMorning === isMorning) profSameHalfDay = true;
            if (sEnd === startIdx - 1 || sStart === endIdx + 1) profAdjacent = true;
            else {
              const earlierEnd = sStart > endIdx ? endIdx : sEnd;
              const laterStart = sStart > endIdx ? sStart : startIdx;
              if (!isLunchOnlyGap(earlierEnd, laterStart)) {
                const gap = laterStart - earlierEnd - 1;
                if (gap === 1) profGaps -= 30;
                else if (gap >= 6) profGaps -= 15;
              }
            }
          }
          if (String(s.room?.id) === roomIdStr) {
            if (sEnd === startIdx - 1 || sStart === endIdx + 1) roomAdjacent = true;
            else {
              const earlierEnd = sStart > endIdx ? endIdx : sEnd;
              const laterStart = sStart > endIdx ? sStart : startIdx;
              if (!isLunchOnlyGap(earlierEnd, laterStart)) {
                const gap = laterStart - earlierEnd - 1;
                if (gap === 1) roomGaps -= 20;
              }
            }
          }
        }
      }

      // 1. Section compactness (do not reward opening a brand-new empty Friday)
      if (secAdjacent) score += 30;
      if (secCount === 0 && !isFriday) score += 10;
      score += secGaps;

      // 2. Professor compactness & same-day consolidation
      if (profAdjacent) score += 20;
      if (profDayCount > 0 && profSameHalfDay && profDayCount < 4) score += 10;
      score += profGaps;

      // 3. Room utilization compactness
      if (roomAdjacent) score += 15;
      score += roomGaps;

      // 4. Time-of-day ergonomics
      // Smooth preference for earlier start times
      score -= (startIdx * 0.75);

      const isSoloOrShortProf = profDayCount === 0 && (isSingleSubjectProf || isShortSingleMeeting);

      // Morning preference (7:00 AM – 11:30 AM)
      if (isMorning) {
        score += 12;
        if (isSoloOrShortProf) {
          score += 18;
        }
      }

      // Avoid stranding a solo / one-subject / 1-hour professor in late afternoon (3:30–5:00 PM)
      // when earlier daytime or morning slots are conflict-free
      if (isLateAfternoon) {
        if (isFriday) score -= 15;
        if (isSoloOrShortProf) score -= 25;
      }

      // Treat 5:00 PM – 6:00 PM strictly as an overflow slot (soft penalty, never a preference)
      if (extendsPastFivePm) {
        score -= 60;
        if (startsAtFivePmOrLater) score -= 15;
        if (isFriday) score -= 45;
        if (isSoloOrShortProf) score -= 30;
      }

      // Avoid stranding a short single-meeting or single-subject class alone on an otherwise empty Friday
      if (isFriday && count === 1 && (isShortSingleMeeting || isSingleSubjectProf) && secCount === 0 && profDayCount === 0) {
        score -= 20;
      }

      // 5. Standard institutional ISO period alignment (daytime 7:00 AM – 5:00 PM only)
      const candidateSlotId = Number(candidateTimeSlot.id);
      if (Math.abs(effectiveDuration - 1.5) < 0.05) {
        // Standard 1.5-hour blocks: 7:00, 8:30, 10:00, 12:30, 2:00, 3:30
        if (candidateSlotId === 1 || candidateSlotId === 4 || candidateSlotId === 7 || candidateSlotId === 11 || candidateSlotId === 14 || candidateSlotId === 17) {
          score += 25;
        }
      } else if (effectiveDuration >= 2.5 - 0.05) {
        // Standard long lab/block starts: 7:00, 8:30, 12:30, 2:00 (and 7:30 secondary)
        if (candidateSlotId === 1 || candidateSlotId === 4 || candidateSlotId === 11 || candidateSlotId === 14) {
          score += 25;
        } else if (candidateSlotId === 2) {
          score += 15;
        }
      } else if (Math.abs(effectiveDuration - 2.0) < 0.05) {
        // Clean 2-hour daytime blocks: 7:00, 8:00, 8:30, 9:30, 12:30, 1:30, 2:00, 3:00
        if (candidateSlotId === 1 || candidateSlotId === 3 || candidateSlotId === 4 || candidateSlotId === 6 || candidateSlotId === 11 || candidateSlotId === 13 || candidateSlotId === 14 || candidateSlotId === 16) {
          score += 20;
        }
      } else if (Math.abs(effectiveDuration - 1.0) < 0.05) {
        // Clean 1-hour daytime blocks contained within a single ISO 1.5-hour period (never 5:00–6:00 PM)
        if (candidateSlotId === 1 || candidateSlotId === 4 || candidateSlotId === 7 || candidateSlotId === 11 || candidateSlotId === 14 || candidateSlotId === 17) {
          score += 25;
        } else if (candidateSlotId === 2 || candidateSlotId === 5 || candidateSlotId === 8 || candidateSlotId === 12 || candidateSlotId === 15 || candidateSlotId === 18) {
          score += 20;
        }
      } else if (Math.abs(effectiveDuration - 0.5) < 0.05) {
        // Clean 30-min daytime slots aligned to ISO block boundaries (never 5:00–6:00 PM)
        if (candidateSlotId === 1 || candidateSlotId === 4 || candidateSlotId === 7 || candidateSlotId === 11 || candidateSlotId === 14 || candidateSlotId === 17) {
          score += 15;
        } else if (candidateSlotId === 3 || candidateSlotId === 6 || candidateSlotId === 9 || candidateSlotId === 13 || candidateSlotId === 16 || candidateSlotId === 20) {
          score += 12;
        }
      }

      return score;
    };

    const fridayFallbackPairs = [
      { pair: ['Wednesday', 'Friday'], bonus: 45 },
      { pair: ['Tuesday', 'Friday'], bonus: 42 },
      { pair: ['Monday', 'Friday'], bonus: 40 },
      { pair: ['Thursday', 'Friday'], bonus: 25 },
      { pair: ['Monday', 'Thursday'], bonus: 15 },
    ];
    const hasFridayInMode = scheduleMode !== 'fourDay' && ACTIVE_DAYS.includes('Friday');
    const totalFridayHours = count * targetHours;

    for (const professor of profPool) {
      if (signal?.aborted) return { success: false };
      await maybeYield();
      if (signal?.aborted) return { success: false };

      const isStageLocked = isProfessorStageLocked(professor, rooms);
      const loadState = getProfLoadState(professor, subject, section, group.component);

      if (loadState.exceedsMax) {
        profMaxUnitsReached = true;
        profMaxUnitsCount++;
        continue;
      }

      anyProfEligibleForRooms = true;

      const prefRoomIds = professor.preferredRooms || [];
      let sortedRoomPool = roomPool;
      if (prefRoomIds.length > 0) {
        const validPrefRooms = roomPool.filter((r) => professorPrefersRoom(professor, r));
        const nonPrefRooms = roomPool.filter((r) => !professorPrefersRoom(professor, r));
        sortedRoomPool = [...validPrefRooms, ...nonPrefRooms];
      }

      for (let ri = 0; ri < sortedRoomPool.length; ri++) {
        const room = sortedRoomPool[ri];
        if (ri % 4 === 0) {
          await maybeYield();
          if (signal?.aborted) return { success: false };
        }

        if (hasStage) {
          const isStage = Boolean(room.isStage || (room.name || '').toLowerCase().includes('stage'));
          if (isStageLocked && !isStage) continue;
          if (!isStageLocked && isStage) continue;
        }

        if (!isProfessorAllowedInRoom(room, professor, subject, section, rooms)) continue;

        const profRoomBonus = (professorPrefersRoom(professor, room) ? 100 : 0) + (ri === 0 ? 5 : 0);

        for (const timeSlot of ACTIVE_TIME_SLOTS) {
          if (signal?.aborted) return { success: false };

          // Consolidated Friday full-session overflow (e.g. 3h or 2h block on Friday when Mon–Wed / Tue–Thu pairs are unavailable)
          if (!usePairsOnly && hasFridayInMode && count >= 2 && totalFridayHours <= 5.0) {
            const friFullMeta = getSlotMeta(timeSlot, subject, totalFridayHours, group.component);
            if (friFullMeta && isSlotFree(room, professor, subject, section, 'Friday', timeSlot, totalFridayHours, group.component, friFullMeta)) {
              const friSingleScore = computeSingleDayScore('Friday', friFullMeta, timeSlot, room, professor);
              const friSlotId = Number(timeSlot.id);
              const cleanBlockBonus = (friSlotId === 1 || friSlotId === 2 || friSlotId === 4 || friSlotId === 11 || friSlotId === 14) ? 20 : 0;
              const fullFridayScore = profRoomBonus + (friSingleScore * 2) + 20 + cleanBlockBonus;
              validPlacements.push({
                type: 'friday-block',
                days: ['Friday'],
                timeSlot,
                room,
                professor,
                hours: totalFridayHours,
                score: fullFridayScore
              });
            }
          }

          const slotMeta = getSlotMeta(timeSlot, subject, group.targetDuration, group.component);
          if (!slotMeta) continue;

          // Evaluate free status once per active day (5 checks instead of 17+)
          const dayFree = {};
          let freeCount = 0;
          for (let di = 0; di < ACTIVE_DAYS.length; di++) {
            const d = ACTIVE_DAYS[di];
            const free = isSlotFree(room, professor, subject, section, d, timeSlot, group.targetDuration, group.component, slotMeta);
            dayFree[d] = free;
            if (free) freeCount++;
          }
          if (freeCount < count) continue;

          const dayScoreCache = {};
          const getDayScore = (d) => {
            if (dayScoreCache[d] === undefined) {
              dayScoreCache[d] = computeSingleDayScore(d, slotMeta, timeSlot, room, professor);
            }
            return dayScoreCache[d];
          };
          const scoreDays = (daysArr) => {
            let s = profRoomBonus;
            for (let i = 0; i < daysArr.length; i++) s += getDayScore(daysArr[i]);
            return s;
          };

          // Try preferred partner day pairs for 2-meeting classes (Mon–Wed, Tue–Thu)
          if (count === 2) {
            for (const pair of PREFERRED_PAIRS) {
              if (dayFree[pair[0]] && dayFree[pair[1]]) {
                const score = scoreDays(pair) + 110;
                validPlacements.push({ type: 'pair', days: pair, timeSlot, room, professor, score });
              }
            }
          }

          // Try preferred pattern for 3-meeting classes (MWF for 5-day, MWT for 4-day)
          if (count === 3) {
            const triple = scheduleMode === 'fourDay'
              ? ['Monday', 'Wednesday', 'Thursday']
              : ['Monday', 'Wednesday', 'Friday'];
            if (triple.every(d => dayFree[d])) {
              const score = scoreDays(triple) + 80;
              validPlacements.push({ type: 'triple', days: triple, timeSlot, room, professor, score });
            }
          }

          // Single-meeting placement & Friday overflow / fallback pairs when !usePairsOnly
          if (!usePairsOnly) {
            if (count === 1) {
              const isLongBlock = targetHours >= 2.0;
              const profProfile = profProfileMap.get(String(professor.id));
              const preferFridayForLongBlock = hasFridayInMode && isLongBlock && !profProfile?.isSingleSubjectProf;
              for (const day of ACTIVE_DAYS) {
                if (dayFree[day]) {
                  const fridayBonus = (preferFridayForLongBlock && day === 'Friday') ? 20 : 0;
                  const score = scoreDays([day]) + fridayBonus;
                  validPlacements.push({ type: 'single', days: [day], timeSlot, room, professor, score });
                }
              }
            } else {
              let addedFallbackPair = false;
              if (count === 2) {
                for (const { pair: fbPair, bonus } of fridayFallbackPairs) {
                  if (dayFree[fbPair[0]] && dayFree[fbPair[1]]) {
                    const score = scoreDays(fbPair) + bonus;
                    validPlacements.push({ type: 'fallback-pair', days: fbPair, timeSlot, room, professor, score });
                    addedFallbackPair = true;
                  }
                }
              }
              if (!addedFallbackPair) {
                // Prioritize Friday first when assembling non-standard day combinations
                const orderedAnyDays = hasFridayInMode
                  ? ['Friday', ...ACTIVE_DAYS.filter(d => d !== 'Friday')]
                  : ACTIVE_DAYS;
                const validDays = [];
                for (const day of orderedAnyDays) {
                  if (dayFree[day]) validDays.push(day);
                  if (validDays.length === count) break;
                }
                if (validDays.length === count) {
                  const score = scoreDays(validDays) - 20;
                  validPlacements.push({ type: 'any', days: validDays, timeSlot, room, professor, score });
                }
              }
            }
          }
        }
      }
    }

    // Execute best placement if any found
    if (validPlacements.length > 0) {
      validPlacements.sort((a, b) => b.score - a.score);

      for (const placement of validPlacements) {
        let allOk = true;
        const writes = [];
        const placementHours = placement.hours || group.targetDuration;
        for (const d of placement.days) {
          const sc = { room: placement.room, professor: placement.professor, subject, section, day: d, timeSlot: placement.timeSlot, hours: placementHours, component: group.component };
          const w = await wrappedAddSchedule(sc);
          if (w?.ok === false) { allOk = false; break; }
          writes.push(sc);
        }
        if (allOk) {
          addTempMany(writes);
          results.push(...writes);
          return { success: true };
        }
      }
    }

    // FLEXIBLE TIME SLOT FALLBACK
    // Each meeting can use a DIFFERENT time slot on different days.
    if (allowFlexFallback && validPlacements.length === 0 && !usePairsOnly && count >= 2) {
      for (const professor of profPool) {
        const flexLoadState = getProfLoadState(professor, subject, section, group.component);
        if (flexLoadState.exceedsMax) {
          continue;
        }

        const isStageLocked = isProfessorStageLocked(professor, rooms);
        const prefRoomIds = professor.preferredRooms || [];
        let sortedRoomPool = roomPool;
        if (prefRoomIds.length > 0) {
          const validPrefRooms = roomPool.filter((r) => professorPrefersRoom(professor, r));
          const nonPrefRooms = roomPool.filter((r) => !professorPrefersRoom(professor, r));
          sortedRoomPool = [...validPrefRooms, ...nonPrefRooms];
        }

        const placedMeetings = [];
        const usedDays = new Set();

        for (let mi = 0; mi < count; mi++) {
          let bestMeeting = null;
          let bestScore = -Infinity;
          const firstUsedDay = usedDays.size === 1 ? Array.from(usedDays)[0] : null;
          const partnerTargets = firstUsedDay
            ? resolveToDayPair(firstUsedDay, scheduleMode).filter(d => d !== firstUsedDay && ACTIVE_DAYS.includes(d))
            : [];
          const nonFridayDays = ACTIVE_DAYS.filter(d => d !== 'Friday');
          const fridayTargets = hasFridayInMode ? ['Friday'] : [];
          const orderedFlexDays = [...new Set([...partnerTargets, ...nonFridayDays, ...fridayTargets])];

          for (let ri = 0; ri < sortedRoomPool.length; ri++) {
            const room = sortedRoomPool[ri];
            if (hasStage) {
              const isStage = Boolean(room.isStage || (room.name || '').toLowerCase().includes('stage'));
              if (isStageLocked && !isStage) continue;
              if (!isStageLocked && isStage) continue;
            }
            if (!isProfessorAllowedInRoom(room, professor, subject, section, rooms)) continue;
            const flexRoomBonus = (professorPrefersRoom(professor, room) ? 100 : 0) + (ri === 0 ? 5 : 0);

            for (const ts of ACTIVE_TIME_SLOTS) {
              if (signal?.aborted) return { success: false };
              const slotMeta = getSlotMeta(ts, subject, group.targetDuration, group.component);
              if (!slotMeta) continue;
              for (const day of orderedFlexDays) {
                if (usedDays.has(day)) continue;
                if (isSlotFree(room, professor, subject, section, day, ts, group.targetDuration, group.component, slotMeta)) {
                  const partnerBonus = partnerTargets.includes(day) ? 40 : 0;
                  const candScore = flexRoomBonus + partnerBonus + computeSingleDayScore(day, slotMeta, ts, room, professor);
                  if (candScore > bestScore) {
                    bestScore = candScore;
                    bestMeeting = { room, professor, subject, section, day, timeSlot: ts, hours: group.targetDuration, component: group.component };
                  }
                }
              }
            }
          }
          if (!bestMeeting) break;
          placedMeetings.push(bestMeeting);
          addTemp(bestMeeting);
          usedDays.add(bestMeeting.day);
        }

        if (placedMeetings.length === count) {
          for (const pm of placedMeetings) {
            removeTemp(pm);
          }

          let allOk = true;
          for (const sc of placedMeetings) {
            const w = await wrappedAddSchedule(sc);
            if (w?.ok === false) { allOk = false; break; }
            addTemp(sc);
          }
          if (allOk) {
            results.push(...placedMeetings);
            return { success: true };
          }
        }
        for (const pm of placedMeetings) {
          removeTemp(pm);
        }
      }
    }

    if (!includeDiagnostics) {
      return { success: false };
    }

    // =========================================================================
    // POST-FAILURE DIAGNOSTICS (Only runs when final Pass 3 placement fails)
    // =========================================================================
    const evaluatedProfessors = profPool.map((p) => {
      const diagState = getProfLoadState(p, subject, section, group.component);
      const pScheds = diagState.profSchedules;
      const curLoad = diagState.currentLoad;
      const maxU = diagState.maxUnits;
      const subCreds = diagState.neededUnits;
      const isMaxReached = diagState.exceedsMax;

      // Structured sample of classes this professor is currently teaching
      const sampleConflicts = pScheds.slice(0, 4).map((s) => {
      const timeRange = getMeetingTimeLabel(s.timeSlot, s.hours || s.subject?.hoursPerMeeting, scheduleMode) || s.timeSlot?.label || 'slot';
        return {
          day: s.day,
          time: timeRange,
          subjectCode: s.subject?.code || 'Class',
          subjectName: s.subject?.name || '',
          sectionName: s.section?.name || 'Section',
          roomName: s.room?.name || 'Room',
          formatted: `${s.day} (${timeRange}): ${s.subject?.code || 'Class'} (${s.section?.name || 'Section'}) in ${s.room?.name || 'Room'}`
        };
      });

      return {
        id: p.id,
        name: p.name,
        currentUnits: curLoad,
        maxUnits: maxU,
        neededUnits: subCreds,
        status: isMaxReached ? 'MAX_UNITS' : 'AVAILABLE',
        message: isMaxReached ? `Teaching load limit reached (${curLoad}/${maxU} units, needs +${subCreds} units)` : null,
        conflicts: sampleConflicts
      };
    });

    const allowedForProfRoomPool = roomPool.filter((r) =>
      profPool.some((p) => isProfessorAllowedInRoom(r, p, subject, section, rooms))
    );
    const diagRoomPool = allowedForProfRoomPool.length > 0 ? allowedForProfRoomPool : roomPool;

    const evaluatedRooms = diagRoomPool.map((r) => {
      const rScheds = temp.filter((s) => String(s.room?.id) === String(r.id));
      const busySamples = rScheds.slice(0, 4).map((s) => {
      const timeRange = getMeetingTimeLabel(s.timeSlot, s.hours || s.subject?.hoursPerMeeting, scheduleMode) || s.timeSlot?.label || 'slot';
        return {
          day: s.day,
          time: timeRange,
          subjectCode: s.subject?.code || 'Class',
          subjectName: s.subject?.name || '',
          sectionName: s.section?.name || 'Section',
          profName: s.professor?.name || 'Faculty',
          formatted: `${s.day} (${timeRange}): ${s.subject?.code || 'Class'} (${s.section?.name || 'Section'})`
        };
      });
      const restrictedFor = profPool.filter((p) => !isProfessorAllowedInRoom(r, p, subject, section, rooms)).map((p) => p.name);

      return {
        id: r.id,
        name: r.name,
        type: r.type || (r.hasComputers ? 'Computer Lab' : r.isFoodLab ? 'Food Lab' : 'Lecture Room'),
        restrictedProfs: restrictedFor,
        busySummary: busySamples
      };
    });

    // Sample existing schedules of this section
    const secScheds = section ? temp.filter((s) => String(s.section?.id) === String(section.id)) : [];
    const sectionBusySlots = secScheds.slice(0, 4).map((s) => {
      const timeRange = getMeetingTimeLabel(s.timeSlot, s.hours || s.subject?.hoursPerMeeting, scheduleMode) || s.timeSlot?.label || 'slot';
      return {
        day: s.day,
        time: timeRange,
        subjectCode: s.subject?.code || 'Class',
        subjectName: s.subject?.name || '',
        roomName: s.room?.name || 'Room',
        profName: s.professor?.name || 'Faculty',
        formatted: `${s.day} (${timeRange}): ${s.subject?.code || 'Class'} in ${s.room?.name || 'Room'}`
      };
    });

    const profNames = profPool.map((p) => p.name).join(', ');
    const roomNames = diagRoomPool.map((r) => r.name).join(', ');

    if (!anyProfEligibleForRooms && profMaxUnitsReached) {
      const profLimitSummaries = evaluatedProfessors
        .filter((p) => p.status === 'MAX_UNITS')
        .map((p) => `${p.name} (${p.currentUnits}/${p.maxUnits} units)`)
        .join(', ');
      // Build a short summary of what each maxed professor is currently teaching
      const teachingSummary = evaluatedProfessors
        .filter((p) => p.status === 'MAX_UNITS' && p.conflicts?.length > 0)
        .map((p) => {
          const classes = p.conflicts.slice(0, 2).map(c => `${c.subjectCode} in ${c.roomName} (${c.day} ${c.time})`).join('; ');
          return `${p.name} is teaching ${classes}`;
        })
        .join('. ');
      return {
        success: false,
        reason: `All available faculty are at full load (${profLimitSummaries}).${teachingSummary ? ' Currently: ' + teachingSummary + '.' : ''}`,
        details: {
          professors: evaluatedProfessors,
          rooms: evaluatedRooms,
          sectionConflicts: sectionBusySlots,
          suggestion: `Raise the max load for ${profNames} in Faculty Management, or assign a different faculty member.`
        }
      };
    }

    if (profMaxUnitsCount > 0 && profMaxUnitsCount < totalProfsChecked) {
      const maxedProfs = evaluatedProfessors
        .filter((p) => p.status === 'MAX_UNITS')
        .map((p) => `${p.name} (${p.currentUnits}/${p.maxUnits} units)`)
        .join(', ');
      const availableProfs = evaluatedProfessors
        .filter((p) => p.status !== 'MAX_UNITS')
        .map((p) => p.name)
        .join(', ');
      // Build details of busy professors
      const busyProfDetails = evaluatedProfessors
        .filter((p) => p.status !== 'MAX_UNITS' && p.conflicts?.length > 0)
        .map((p) => {
          const classes = p.conflicts.slice(0, 2).map(c => `${c.subjectCode} in ${c.roomName} (${c.day} ${c.time})`).join('; ');
          return `${p.name} is teaching ${classes}`;
        })
        .join('. ');

      return {
        success: false,
        reason: `${maxedProfs} hit their max load, and ${availableProfs} has no open time slots in ${roomNames}.${busyProfDetails ? ' Currently: ' + busyProfDetails + '.' : ''}`,
        details: {
          professors: evaluatedProfessors,
          rooms: evaluatedRooms,
          sectionConflicts: sectionBusySlots,
          suggestion: `Clear up some time slots for ${availableProfs}, or raise load limits for ${maxedProfs}.`
        }
      };
    }

    if (!anyProfEligibleForRooms) {
      return {
        success: false,
        reason: `${profNames} can't use ${roomNames} — room is restricted to other departments.`,
        details: {
          professors: evaluatedProfessors,
          rooms: evaluatedRooms,
          suggestion: `Update room permissions in Room Management, or add a shared room.`
        }
      };
    }

    if (lastValidationError) {
      return {
        success: false,
        reason: `Blocked by a scheduling rule: ${lastValidationError}`,
        details: {
          professors: evaluatedProfessors,
          rooms: evaluatedRooms,
          suggestion: 'Check your constraint settings and try adjusting the rules.'
        }
      };
    }

    // Check if room occupancy is the main bottleneck
    const totalRoomSlotsOccupied = evaluatedRooms.reduce((acc, r) => acc + (r.busySummary?.length || 0), 0);
    if (roomPool.length === 1 && totalRoomSlotsOccupied >= 2) {
      // Show who's using the room
      const roomOccupants = evaluatedRooms
        .filter((r) => r.busySummary?.length > 0)
        .map((r) => {
          const slots = r.busySummary.slice(0, 3).map(b => `${b.profName || 'someone'} teaches ${b.subjectCode} on ${b.day} ${b.time}`).join('; ');
          return `${r.name}: ${slots}`;
        })
        .join('. ');
      return {
        success: false,
        reason: `"${roomNames}" is fully booked — no open slots left for ${section?.name || 'this section'} and ${profNames}.${roomOccupants ? ' Currently used by: ' + roomOccupants + '.' : ''}`,
        details: {
          professors: evaluatedProfessors,
          rooms: evaluatedRooms,
          sectionConflicts: sectionBusySlots,
          suggestion: `Add another ${subject?.isFoodLab ? 'food lab' : subject?.requiredLab ? 'computer lab' : 'room'}, or move some classes out of "${roomNames}".`
        }
      };
    }

    // Build summary of who's busy where
    const collisionSummary = evaluatedProfessors
      .filter((p) => p.conflicts?.length > 0)
      .map((p) => {
        const classes = p.conflicts.slice(0, 2).map(c => `${c.subjectCode} in ${c.roomName} (${c.day} ${c.time})`).join('; ');
        return `${p.name} is teaching ${classes}`;
      })
      .join('. ');
    return {
      success: false,
      reason: `${profNames} and ${roomNames} are both busy during ${section?.name || 'this section'}'s free periods.${collisionSummary ? ' Currently: ' + collisionSummary + '.' : ''}`,
      details: {
        professors: evaluatedProfessors,
        rooms: evaluatedRooms,
        sectionConflicts: sectionBusySlots,
        suggestion: `Try changing the meeting days or times for the conflicting classes listed below.`
      }
    };
  };

  // PASS 1 - STRICT: department rooms, preferred pairs
  console.log(`[AutoScheduler] Pass 1 (Strict): ${allGroups.length} groups to schedule [mode=${scheduleMode}]`);
  for (let i = 0; i < allGroups.length; i++) {
    if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
    const group = allGroups[i];
    const groupKey = getGroupKey(group);
    const tiers = fixedRoom ? { tier1: [fixedRoom], tier2: [], tier3: [] } : getEligibleRooms(rooms, group.subject, group.section, constraints, group.component);
    if (tiers.tier1.length > 0) {
      const placed = await tryPlaceGroup(group, tiers.tier1, group.count === 2, { includeDiagnostics: false });
      if (placed?.success) placedKeys.add(groupKey);
    }
    await reportProgress(1, i, allGroups.length);
  }

  // PASS 2 - SHARED: department + shared rooms, any days
  const remainingAfterPass1 = allGroups.filter((g) => !placedKeys.has(getGroupKey(g)));
  console.log(`[AutoScheduler] Pass 2 (Shared): ${remainingAfterPass1.length} groups remaining`);
  for (let i = 0; i < remainingAfterPass1.length; i++) {
    if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
    const group = remainingAfterPass1[i];
    const groupKey = getGroupKey(group);
    const tiers = fixedRoom ? { tier1: [fixedRoom], tier2: [], tier3: [] } : getEligibleRooms(rooms, group.subject, group.section, constraints, group.component);
    const pool = [...tiers.tier1, ...tiers.tier2];
    if (pool.length > 0) {
      const placed = await tryPlaceGroup(group, pool, false, { includeDiagnostics: false });
      if (placed?.success) placedKeys.add(groupKey);
    }
    await reportProgress(2, i, remainingAfterPass1.length);
  }

  // PASS 3 - FALLBACK: all rooms, any days
  const remainingAfterPass2 = allGroups.filter((g) => !placedKeys.has(getGroupKey(g)));
  console.log(`[AutoScheduler] Pass 3 (Fallback): ${remainingAfterPass2.length} groups remaining`);
  for (let i = 0; i < remainingAfterPass2.length; i++) {
    if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
    const group = remainingAfterPass2[i];
    const groupKey = getGroupKey(group);
    const tiers = fixedRoom ? { tier1: [fixedRoom], tier2: [], tier3: [] } : getEligibleRooms(rooms, group.subject, group.section, constraints, group.component);
    const pool = [...tiers.tier1, ...tiers.tier2, ...tiers.tier3];
    const placed = await tryPlaceGroup(group, pool, false, { includeDiagnostics: true });
    if (placed?.success) {
      placedKeys.add(groupKey);
    } else {
      if (!constraints?.fixedRoom) {
        const reason = placed?.reason || 'No open time slot found for any available faculty and room.';
        unscheduled.push({
          subject: group.subject,
          section: group.section,
          component: group.component,
          reason,
          details: placed?.details || null
        });
      }
    }
    await reportProgress(3, i, remainingAfterPass2.length);
  }

  // PASS 3.25 - UNIT-BLOCKED RETRY
  const unitBlockedRetry = allGroups.filter((g) => {
    const gk = getGroupKey(g);
    if (placedKeys.has(gk)) return false;
    const failed = unscheduled.find(
      (u) => u.subject?.id === g.subject?.id && u.section?.id === g.section?.id && (!g.component || u.component === g.component)
    );
    const r = (failed?.reason || '').toLowerCase();
    return Boolean(failed && (r.includes('max units') || r.includes('full load') || r.includes('max load')));
  });
  if (unitBlockedRetry.length > 0) {
    console.log(`[AutoScheduler] Pass 3.25 (Unit-Blocked Retry): ${unitBlockedRetry.length} groups to retry`);
    for (let i = 0; i < unitBlockedRetry.length; i++) {
      if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
      const group = unitBlockedRetry[i];
      const groupKey = getGroupKey(group);
      if (placedKeys.has(groupKey)) continue;
      const tiers = fixedRoom ? { tier1: [fixedRoom], tier2: [], tier3: [] } : getEligibleRooms(rooms, group.subject, group.section, constraints, group.component);
      const pool = [...tiers.tier1, ...tiers.tier2, ...tiers.tier3];
      const placed = await tryPlaceGroup(group, pool, false, { includeDiagnostics: false, allowFlexFallback: false });
      if (placed?.success) {
        placedKeys.add(groupKey);
        const uIdx = unscheduled.findIndex(
          (u) => u.subject?.id === group.subject?.id && u.section?.id === group.section?.id && (!group.component || u.component === group.component)
        );
        if (uIdx !== -1) unscheduled.splice(uIdx, 1);
      }
      await reportProgress(3, i, unitBlockedRetry.length, [0.80, 0.83], 'Step 3: Rechecking faculty load availability...');
    }
  }

  // PASS 3.5 - BUMP-AND-RETRY (Bounded & capacity-aware so it completes in milliseconds)
  const stillUnscheduled = allGroups.filter((g) => !placedKeys.has(getGroupKey(g)));
  if (stillUnscheduled.length > 0 && stillUnscheduled.length < allGroups.length) {
    if (onStatus) onStatus('Optimizing remaining class placements...');
    let anyBumpSucceeded = false;
    console.log(`[AutoScheduler] Pass 3.5 (Bump-Retry): ${stillUnscheduled.length} groups to retry`);

    for (let ui = 0; ui < stillUnscheduled.length; ui++) {
      if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
      const unschedGroup = stillUnscheduled[ui];
      const unschedKey = getGroupKey(unschedGroup);
      if (placedKeys.has(unschedKey)) continue;

      const unschedRoomPool = fixedRoom ? [fixedRoom] : getEligibleRooms(rooms, unschedGroup.subject, unschedGroup.section, constraints, unschedGroup.component).flat;
      if (unschedRoomPool.length === 0) {
        await reportProgress(3, ui, stillUnscheduled.length, [0.83, 0.90], 'Step 3: Relocating & optimizing remaining classes...');
        continue;
      }

      const rawProfPool = fixedProfessor ? [fixedProfessor] : getEligibleProfs(professors, unschedGroup.subject, unschedGroup.section, constraints);
      if (rawProfPool.length === 0) {
        await reportProgress(3, ui, stillUnscheduled.length, [0.83, 0.90], 'Step 3: Relocating & optimizing remaining classes...');
        continue;
      }

      const hasProfWithUnitHeadroom = rawProfPool.some(
        (p) => !getProfLoadState(p, unschedGroup.subject, unschedGroup.section, unschedGroup.component).exceedsMax
      );

      const seenBumpKeys = new Set();
      const candidateBumps = [];
      for (const placed of results) {
        if (String(placed.subject?.id) === String(unschedGroup.subject?.id) &&
            String(placed.section?.id) === String(unschedGroup.section?.id) &&
            (!unschedGroup.component || placed.component === unschedGroup.component)) {
          continue;
        }

        const placedCode = (placed.subject?.code || '').toUpperCase();
        if (placedCode.startsWith('PE') || placed.subject?.isFoodLab) continue;

        const isSecMatch = unschedGroup.section?.id && String(placed.section?.id) === String(unschedGroup.section?.id);
        const isProfMatch = placed.professor?.id && rawProfPool.some((p) => String(p.id) === String(placed.professor?.id));
        const isRoomMatch = placed.room?.id && unschedRoomPool.some((r) => String(r.id) === String(placed.room?.id));

        // If ALL eligible professors for unschedGroup are at MAX_UNITS, moving a different professor's class
        // can never free unit capacity — only consider bumping a class taught by an eligible professor
        // where another professor has capacity to take over that bumped class.
        if (!hasProfWithUnitHeadroom) {
          if (!isProfMatch) continue;
          const bumpAltProfs = fixedProfessor
            ? []
            : getEligibleProfs(professors, placed.subject, placed.section, constraints).filter(
                (p) => String(p.id) !== String(placed.professor?.id) &&
                  !getProfLoadState(p, placed.subject, placed.section, placed.component).exceedsMax
              );
          if (bumpAltProfs.length === 0) continue;
        } else if (!isSecMatch && !isProfMatch && !isRoomMatch) {
          continue;
        }

        const bumpGroupKey = getGroupKey(placed);
        if (seenBumpKeys.has(bumpGroupKey)) continue;
        seenBumpKeys.add(bumpGroupKey);

        let priority = 1;
        if (isSecMatch && isProfMatch) priority = 3;
        else if (isSecMatch || isProfMatch) priority = 2;

        const bumpTiers = fixedRoom ? { flat: [fixedRoom] } : getEligibleRooms(rooms, placed.subject, placed.section, constraints, placed.component);
        const eligibleRoomCount = bumpTiers.flat?.length || 0;

        candidateBumps.push({ placed, priority, eligibleRoomCount });
      }

      candidateBumps.sort((a, b) => {
        if (b.priority !== a.priority) return b.priority - a.priority;
        return b.eligibleRoomCount - a.eligibleRoomCount;
      });

      // Test top 8 highest-priority candidates without multi-timeslot O(N^3) flex fallback
      const maxBumpCandidates = Math.min(candidateBumps.length, 8);
      for (let bi = 0; bi < maxBumpCandidates; bi++) {
        if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
        const bumpTarget = candidateBumps[bi].placed;
        const bumpSubjectId = String(bumpTarget.subject?.id);
        const bumpSectionId = String(bumpTarget.section?.id);

        const bumpedMeetings = results.filter((s) =>
          String(s.subject?.id) === bumpSubjectId &&
          String(s.section?.id) === bumpSectionId &&
          (!bumpTarget.component || s.component === bumpTarget.component)
        );
        if (bumpedMeetings.length === 0) continue;

        for (const bm of bumpedMeetings) {
          removeTemp(bm);
          const rIdx = results.indexOf(bm);
          if (rIdx !== -1) results.splice(rIdx, 1);
        }

        const resultsLenBefore = results.length;

        const retryPlaced = await tryPlaceGroup(unschedGroup, unschedRoomPool, false, {
          includeDiagnostics: false,
          allowFlexFallback: false
        });
        if (retryPlaced?.success) {
          const bumpedOrigGroup = allGroups.find((g) =>
            String(g.subject?.id) === bumpSubjectId &&
            String(g.section?.id) === bumpSectionId &&
            (!bumpTarget.component || g.component === bumpTarget.component)
          );
          const bumpedCount = bumpedOrigGroup?.count || bumpedMeetings.length;
          const bumpedGroup = {
            subject: bumpTarget.subject,
            section: bumpTarget.section,
            count: bumpedCount,
            targetDuration: bumpedOrigGroup?.targetDuration || bumpTarget.hours,
            component: bumpTarget.component || bumpedOrigGroup?.component
          };
          const bumpedTiers = fixedRoom
            ? { tier1: [fixedRoom], tier2: [], tier3: [] }
            : getEligibleRooms(rooms, bumpTarget.subject, bumpTarget.section, constraints, bumpTarget.component);
          const bumpedPool = [...bumpedTiers.tier1, ...bumpedTiers.tier2, ...bumpedTiers.tier3];
          const rePlaced = await tryPlaceGroup(bumpedGroup, bumpedPool, false, {
            includeDiagnostics: false,
            allowFlexFallback: false
          });

          if (rePlaced?.success) {
            placedKeys.add(unschedKey);
            const uIdx = unscheduled.findIndex(
              (u) =>
                u.subject?.id === unschedGroup.subject?.id &&
                u.section?.id === unschedGroup.section?.id &&
                (!unschedGroup.component || u.component === unschedGroup.component)
            );
            if (uIdx !== -1) unscheduled.splice(uIdx, 1);
            anyBumpSucceeded = true;
            console.log(`[AutoScheduler] Bump success: displaced ${bumpTarget.subject?.code} to make room for ${unschedGroup.subject?.code}`);
            break;
          } else {
            const addedForUnsched = results.splice(resultsLenBefore);
            for (const added of addedForUnsched) {
              removeTemp(added);
            }
            addTempMany(bumpedMeetings);
            results.push(...bumpedMeetings);
          }
        } else {
          addTempMany(bumpedMeetings);
          results.push(...bumpedMeetings);
        }
      }

      await reportProgress(3, ui, stillUnscheduled.length, [0.83, 0.90], 'Step 3: Relocating & optimizing remaining classes...');
    }

    // PASS 3.75 - POST-BUMP RETRY (Only runs if at least one bump rearranged slots)
    if (anyBumpSucceeded) {
      const postBumpRemaining = allGroups.filter((g) => !placedKeys.has(getGroupKey(g)));
      if (postBumpRemaining.length > 0) {
        console.log(`[AutoScheduler] Pass 3.75 (Post-Bump Retry): ${postBumpRemaining.length} groups to retry`);
        for (let i = 0; i < postBumpRemaining.length; i++) {
          if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
          const group = postBumpRemaining[i];
          const groupKey = getGroupKey(group);
          if (placedKeys.has(groupKey)) continue;
          const tiers = fixedRoom ? { tier1: [fixedRoom], tier2: [], tier3: [] } : getEligibleRooms(rooms, group.subject, group.section, constraints, group.component);
          const pool = [...tiers.tier1, ...tiers.tier2, ...tiers.tier3];
          const placed = await tryPlaceGroup(group, pool, false, { includeDiagnostics: false, allowFlexFallback: false });
          if (placed?.success) {
            placedKeys.add(groupKey);
            const uIdx = unscheduled.findIndex(
              (u) => u.subject?.id === group.subject?.id && u.section?.id === group.section?.id && (!group.component || u.component === group.component)
            );
            if (uIdx !== -1) unscheduled.splice(uIdx, 1);
          }
          await reportProgress(3, i, postBumpRemaining.length, [0.90, 0.92], 'Step 3: Finalizing open slot placements...');
        }
      }
    }
  }

  // PASS 4 - AI CONFLICT RESOLUTION
  const remainingAfterPass3 = allGroups.filter((g) => !placedKeys.has(getGroupKey(g)));
  if (constraints?.aiAssisted && remainingAfterPass3.length > 0) {
    console.log(`[AutoScheduler] Pass 4 (AI Resolution): Attempting to resolve ${remainingAfterPass3.length} unscheduled groups`);
    if (onStatus) onStatus('Resolving remaining conflicts...');
    await reportProgress(4, 0, Math.max(remainingAfterPass3.length, 2), [0.92, 0.95], 'Step 4: Resolving remaining conflicts...');
    const aiResolutions = await resolveUnscheduledClasses(
      remainingAfterPass3,
      { ...context, activeSchedules: temp },
      constraints,
      { signal }
    );

    if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };

    if (aiResolutions && aiResolutions.length > 0) {
      for (let i = 0; i < aiResolutions.length; i++) {
        const res = aiResolutions[i];
        if (signal?.aborted) return { results, unscheduled, error: 'Cancelled by user.' };
        const group = remainingAfterPass3[res.groupIndex];
        if (!group || placedKeys.has(getGroupKey(group))) continue;

        const room = rooms.find(r => String(r.id) === String(res.roomId));
        const professor = professors.find(p => String(p.id) === String(res.professorId));
        const timeSlot = ACTIVE_TIME_SLOTS.find(ts => String(ts.id) === String(res.timeSlotId)) || TIME_SLOTS.find(ts => String(ts.id) === String(res.timeSlotId));
        const day = res.day;

        if (!room || !professor || !timeSlot || !day) continue;
        if (!ACTIVE_DAYS.includes(day)) continue;
        if (fixedRoom && String(room.id) !== String(fixedRoom.id)) continue;
        if (fixedProfessor && String(professor.id) !== String(fixedProfessor.id)) continue;

        // Enforce section-aware professor eligibility, Lec/Lab instructor consistency, room rules, lab requirements, and hard maxUnits limit
        const eligibleForAiGroup = getEligibleProfs(professors, group.subject, group.section, constraints);
        if (!eligibleForAiGroup.some((p) => String(p.id) === String(professor.id))) continue;
        if (group.subject?.hasLecLab && group.component) {
          const existingAiPartner = temp.find(
            (s) =>
              entitiesMatch(s.subject, group.subject) &&
              entitiesMatch(s.section, group.section) &&
              s.professor?.id &&
              eligibleForAiGroup.some((p) => String(p.id) === String(s.professor.id))
          );
          if (existingAiPartner && String(existingAiPartner.professor.id) !== String(professor.id)) continue;
        }
        if (!isRoomAllowedFor(room, group.subject, group.section)) continue;
        if (!isProfessorAllowedInRoom(room, professor, group.subject, group.section, rooms)) continue;
        if (constraints?.respectLabs !== false) {
          if (group.subject?.requiredLab && group.component !== 'Lecture' && !room.hasComputers) continue;
          if (group.subject?.isFoodLab && group.component !== 'Lecture' && !room.isFoodLab) continue;
        }
        if (getProfLoadState(professor, group.subject, group.section, group.component).exceedsMax) {
          continue;
        }

        // Try to place all required meetings for this group starting from the AI suggestion (preferring partner days Mon–Wed / Tue–Thu, then Friday overflow)
        const neededCount = group.count || 1;
        const baseHours = Number(group.targetDuration) || Number(group.subject?.hoursPerMeeting) || 1.5;
        let sessionHours = baseHours;
        let candidateDays = [day];

        if (!isSlotFree(room, professor, group.subject, group.section, day, timeSlot, baseHours, group.component)) continue;

        if (neededCount > 1) {
          const partnerDays = resolveToDayPair(day, scheduleMode).filter(d => d !== day && ACTIVE_DAYS.includes(d));
          const fridayOpt = (scheduleMode !== 'fourDay' && ACTIVE_DAYS.includes('Friday') && day !== 'Friday') ? ['Friday'] : [];
          const orderedAiDays = [...new Set([...partnerDays, ...fridayOpt, ...ACTIVE_DAYS.filter(d => d !== day)])];
          for (const d of orderedAiDays) {
            if (isSlotFree(room, professor, group.subject, group.section, d, timeSlot, baseHours, group.component)) {
              candidateDays.push(d);
              if (candidateDays.length === neededCount) break;
            }
          }

          // If no second day is free to pair, fall back to a consolidated full block on Friday when available
          if (candidateDays.length < neededCount && scheduleMode !== 'fourDay' && ACTIVE_DAYS.includes('Friday')) {
            const consolidatedHours = neededCount * baseHours;
            if (consolidatedHours <= 5.0 && isSlotFree(room, professor, group.subject, group.section, 'Friday', timeSlot, consolidatedHours, group.component)) {
              candidateDays = ['Friday'];
              sessionHours = consolidatedHours;
            }
          }
        }

        if (candidateDays.length < neededCount && sessionHours === baseHours) continue;

        const placedBatch = [];
        let allAiOk = true;
        for (const d of candidateDays) {
          const sc = {
            room,
            professor,
            subject: group.subject,
            section: group.section,
            day: d,
            timeSlot,
            prescriptionNote: res.prescriptionNote,
            hours: sessionHours,
            component: group.component
          };
          const w = await addScheduleFn(sc);
          if (w?.ok === false) {
            allAiOk = false;
            break;
          }
          placedBatch.push(sc);
        }

        if (allAiOk && placedBatch.length === candidateDays.length && placedBatch.length > 0) {
          addTempMany(placedBatch);
          results.push(...placedBatch);
          placedKeys.add(getGroupKey(group));

          const uIdx = unscheduled.findIndex(
            (u) =>
              u.subject?.id === group.subject?.id &&
              (u.section?.id === group.section?.id || (!u.section && !group.section)) &&
              (!group.component || u.component === group.component)
          );
          if (uIdx !== -1) {
            unscheduled.splice(uIdx, 1);
          }
        }
        await reportProgress(4, i, aiResolutions.length, [0.95, 1.0], 'Step 4: Applying resolved schedules...');
      }
    }
  }

  console.log(`[AutoScheduler] Done: ${results.length} placed, ${unscheduled.length} unscheduled`);
  return { results, unscheduled, error: null };
}

//
//  Convenience wrappers for by-section, by-room, by-faculty modes
//

export async function autoScheduleForSection(sectionId, context, constraints, addScheduleFn, activeSemester, options) {
  const { sections, subjects } = context;
  const section = sections.find((s) => s.id === sectionId);
  if (!section) return { results: [], unscheduled: [], error: `Section "${sectionId}" not found.` };

  const assignments = buildAssignments(subjects, [section], activeSemester, null);
  return runTargetedScheduler(assignments, context, constraints, addScheduleFn, options);
}

export async function autoScheduleForRoom(roomId, context, constraints, addScheduleFn, activeSemester, options) {
  const { rooms, sections, subjects, professors } = context;
  const room = rooms.find((r) => String(r.id) === String(roomId));
  if (!room) return { results: [], unscheduled: [], error: `Room "${roomId}" not found.` };

  const filter = (subject, section) => isRoomAllowedFor(room, subject, section);
  const rawAssignments = buildAssignments(subjects, sections, activeSemester, filter);

  const assignments = rawAssignments.filter((a) => {
    if (constraints?.respectLabs !== false) {
      const isLecComponent = a.component === 'Lecture';
      if (isLecComponent) {
        // Lecture components go to standard lecture rooms, OR lab rooms explicitly preferred by the eligible faculty (e.g. Room 203)
        if (!room.hasComputers && !room.isFoodLab) return true;
        const eligProfs = getEligibleProfessors(professors || [], a.subject, a.section);
        return eligProfs.some((p) => professorPrefersRoom(p, room));
      }
      if (a.subject?.requiredLab && !room.hasComputers) return false;
      if (a.subject?.isFoodLab && !room.isFoodLab) return false;
    }
    return true;
  });

  return runTargetedScheduler(assignments, context, { ...constraints, fixedRoom: room }, addScheduleFn, options);
}

export async function autoScheduleForFaculty(professorId, context, constraints, addScheduleFn, activeSemester, options) {
  const { professors, sections, subjects } = context;
  const professor = professors.find((p) => String(p.id) === String(professorId));
  if (!professor) return { results: [], unscheduled: [], error: `Faculty "${professorId}" not found.` };

  const filter = (subject, section) => {
    const eligible = getEligibleProfessors(professors, subject, section);
    return eligible.some(p => String(p.id) === String(professor.id));
  };
  const assignments = buildAssignments(subjects, sections, activeSemester, filter);
  return runTargetedScheduler(assignments, context, { ...constraints, fixedProfessor: professor }, addScheduleFn, options);
}

export async function autoScheduleFull(context, constraints, addScheduleFn, activeSemester, options) {
  const { sections, subjects } = context;
  const assignments = buildAssignments(subjects, sections, activeSemester, null);
  return runTargetedScheduler(assignments, context, constraints, addScheduleFn, options);
}



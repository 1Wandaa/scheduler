/**
 * Shared scheduling utilities used by GA, Dashboard validation, AI, and AutoScheduler.
 */

import {
  TIME_SLOTS,
  FOUR_DAY_TIME_SLOTS,
  getSlotDurationHours,
  getScheduleConfig,
  DAYS,
  FOUR_DAY_DAYS,
  PREFERRED_PAIRS_STANDARD,
  PREFERRED_PAIRS_FOUR_DAY,
  isLunchSlot,
  overlapsLunchBreak,
  LUNCH_SLOT_IDS,
  LUNCH_START_MINUTES,
  LUNCH_END_MINUTES
} from '../config/constants.js';

export { isLunchSlot, overlapsLunchBreak, LUNCH_SLOT_IDS, LUNCH_START_MINUTES, LUNCH_END_MINUTES };

const DEPARTMENTS = ['BSCS', 'BAEL', 'BSOA', 'BSFT'];

/**
 * Resolve which TIME_SLOTS array to use based on schedule mode.
 * @param {'standard'|'fourDay'} [scheduleMode]
 */
function resolveSlots(scheduleMode) {
  return scheduleMode === 'fourDay' ? FOUR_DAY_TIME_SLOTS : TIME_SLOTS;
}

/**
 * How many consecutive TIME_SLOTS rows a meeting occupies from a start index.
 * Returns 0 if the meeting does not fit from that start index.
 *
 * @param {number} startIdx - index in the active slots array
 * @param {number} hoursPerMeeting
 * @param {'standard'|'fourDay'} [scheduleMode] - defaults to standard
 */
export function slotsNeededFromIndex(startIdx, hoursPerMeeting, scheduleMode) {
  const slots = resolveSlots(scheduleMode);
  if (startIdx < 0 || startIdx >= slots.length) return 0;

  const config = getScheduleConfig(scheduleMode);

  // In standard mode, block the 7:00 AM slot (id 1) from being a start slot.
  // In 4-day mode, 7:00 AM is allowed.
  if (!config.allowSevenAm && slots[startIdx].id === 1) return 0;

  // Never allow starting a meeting within lunch break (11:30 AM - 12:30 PM, slots 10 & 19)
  if (isLunchSlot(slots[startIdx])) return 0;

  const target = Number(hoursPerMeeting) || 1.5;
  let accumulated = 0;
  let count = 0;
  while (startIdx + count < slots.length && accumulated < target - 0.001) {
    const currentSlot = slots[startIdx + count];
    // If any slot traversed is in lunch break, the meeting cannot cross or occupy lunch break
    if (isLunchSlot(currentSlot)) {
      return 0;
    }
    accumulated += getSlotDurationHours(startIdx + count, scheduleMode);
    count++;
  }

  if (accumulated < target - 0.001) {
    return 0;
  }
  return Math.max(1, count);
}

/** @deprecated Use slotsNeededFromIndex() instead - this function assumes 1hr slots but the timetable uses 30-min slots. */
export function slotsNeeded(hoursPerMeeting) {
  console.warn('[DEPRECATED] slotsNeeded() assumes 1hr slots. Use slotsNeededFromIndex() for accurate 30-min slot counting.');
  const target = Number(hoursPerMeeting) || 1.5;
  return Math.max(1, Math.ceil(target));
}

/** True if a meeting fits starting at the given TIME_SLOTS index. */
export function fitsFromTimeSlotIndex(startIdx, hoursPerMeeting, scheduleMode) {
  return slotsNeededFromIndex(startIdx, hoursPerMeeting, scheduleMode) > 0;
}

/**
 * Human-readable time range for a scheduled class (e.g. "7:30 - 9:00").
 * @param {Object} startTimeSlot
 * @param {number} hoursPerMeeting
 * @param {'standard'|'fourDay'} [scheduleMode]
 */
export function getMeetingTimeLabel(startTimeSlot, hoursPerMeeting, scheduleMode) {
  if (!startTimeSlot) return '';
  if (startTimeSlot.customLabel) return startTimeSlot.customLabel;
  const slots = resolveSlots(scheduleMode);
  const startIdx = getTimeSlotIndex(startTimeSlot, scheduleMode);
  if (startIdx < 0) return startTimeSlot.label || '';

  const rowCount = slotsNeededFromIndex(startIdx, hoursPerMeeting, scheduleMode);
  if (rowCount <= 0) return startTimeSlot.label || '';
  const endIdx = startIdx + rowCount - 1;
  const startLabel = (startTimeSlot.label || '').split(' - ')[0]?.trim();
  const endSlot = slots[endIdx];
  const endLabel = endSlot ? (endSlot.label || '').split(' - ').pop()?.trim() : '';
  if (startLabel && endLabel) return `${startLabel} - ${endLabel}`;
  return startTimeSlot.label || '';
}

/** Extract department code from a section's program or name. */
export function getSectionDepartment(section) {
  if (!section) return null;
  const program = (section.program || '').toUpperCase();
  for (const dept of DEPARTMENTS) {
    if (program.includes(dept)) return dept;
  }
  const name = (section.name || '').toUpperCase();
  for (const dept of DEPARTMENTS) {
    if (name.startsWith(dept)) return dept;
  }
  return null;
}

export function professorMatchesSubject(professor, subject) {
  if (!professor || !subject) return false;
  const specs = professor.specialization || [];
  const subId = String(subject.id || '').toLowerCase().trim();
  const subCode = String(subject.code || '').toLowerCase().trim();
  const subName = String(subject.name || '').toLowerCase().trim();

  return specs.some(s => {
    const spec = String(s || '').toLowerCase().trim();
    if (!spec) return false;
    return (subId && spec === subId) || (subCode && spec === subCode) || (subName && spec === subName);
  });
}

/**
 * Check whether a professor is explicitly assigned to teach a subject in a section
 * via `section.subjectInstructors` or `professor.sectionSubjectMap`.
 */
export function professorIsAssignedToSubjectSection(professor, subject, section) {
  if (!professor?.id || !subject || !section) return false;
  const profId = String(professor.id).trim();
  const subId = String(subject.id || '').trim().toLowerCase();
  const subCode = String(subject.code || '').trim().toLowerCase();
  const subName = String(subject.name || '').trim().toLowerCase();

  const matchesSubKey = (rawKey) => {
    const k = String(rawKey || '').trim().toLowerCase();
    if (!k) return false;
    if ((subId && k === subId) || (subCode && k === subCode)) return true;
    return Boolean(!subId && !subCode && subName && k === subName) || Boolean(subName && k === subName);
  };

  if (section.subjectInstructors && typeof section.subjectInstructors === 'object') {
    const matchedKey = Object.keys(section.subjectInstructors).find(matchesSubKey);
    if (matchedKey && String(section.subjectInstructors[matchedKey] || '').trim() === profId) {
      return true;
    }
  }

  if (professor.sectionSubjectMap && typeof professor.sectionSubjectMap === 'object') {
    const secKey = Object.keys(professor.sectionSubjectMap).find(k => entitiesMatch(k, section));
    if (secKey) {
      const mappedSubs = professor.sectionSubjectMap[secKey];
      if (Array.isArray(mappedSubs) && mappedSubs.some(matchesSubKey)) {
        return true;
      }
    }
  }

  return false;
}

/**
 * Get the index of a time slot in the active slots array.
 * @param {Object} timeSlot
 * @param {'standard'|'fourDay'} [scheduleMode]
 */
export function getTimeSlotIndex(timeSlot, scheduleMode) {
  if (!timeSlot) return -1;
  const slots = resolveSlots(scheduleMode);
  return slots.findIndex(ts => String(ts.id) === String(timeSlot.id));
}

/**
 * Resolve weekly hours, per-meeting duration (in hours), and meeting count
 * for a split Lecture/Laboratory (`hasLecLab`) subject component.
 * Never splits a < 2-hour weekly component (e.g., 1h Lecture) into 30-minute sessions.
 */
export function getLecLabComponentMeta(subject, component = 'Lecture') {
  const isLab = component === 'Laboratory';
  const rawWeekly = isLab
    ? (Number(subject?.labHours) || 3)
    : (Number(subject?.lectureHours) || 2);
  if (rawWeekly < 2) {
    const perMeeting = Math.max(1, rawWeekly);
    return { weeklyHours: rawWeekly, hoursPerMeeting: perMeeting, meetingsCount: 1 };
  }
  return { weeklyHours: rawWeekly, hoursPerMeeting: rawWeekly / 2, meetingsCount: 2 };
}

/**
 * Returns all (day, timeSlotId) pairs occupied by a schedule entry,
 * accounting for multi-slot duration.
 * @param {Object} schedule
 * @param {'standard'|'fourDay'} [scheduleMode]
 */
export function getOccupiedSlots(schedule, scheduleMode) {
  if (!schedule?.day || !schedule?.timeSlot?.id) return [];
  const slots = resolveSlots(scheduleMode);
  const startIdx = getTimeSlotIndex(schedule.timeSlot, scheduleMode);
  if (startIdx < 0) return [{ day: schedule.day, timeSlotId: schedule.timeSlot.id }];

  const effectiveHours = Number(schedule.hours) || (schedule.subject?.hasLecLab
    ? getLecLabComponentMeta(schedule.subject, schedule.component).hoursPerMeeting
    : (Number(schedule.subject?.hoursPerMeeting) || 1.5));
  const needed = slotsNeededFromIndex(startIdx, effectiveHours, scheduleMode);
  if (needed === 0) return [{ day: schedule.day, timeSlotId: schedule.timeSlot.id }];
  const slotList = [];
  for (let i = 0; i < needed; i++) {
    const idx = startIdx + i;
    if (idx >= slots.length) break;
    slotList.push({ day: schedule.day, timeSlotId: slots[idx].id });
  }
  return slotList;
}

export function parseTimeToMinutes(timeStr) {
  if (!timeStr) return null;
  const match = String(timeStr).trim().match(/(\d+)(?::(\d+))?\s*(AM|PM)?/i);
  if (!match) return null;
  let [_, hours, mins, period] = match;
  hours = parseInt(hours, 10);
  mins = mins !== undefined && mins !== '' ? parseInt(mins, 10) : 0;
  if (period) {
    if (period.toUpperCase() === 'PM' && hours < 12) hours += 12;
    if (period.toUpperCase() === 'AM' && hours === 12) hours = 0;
  } else {
    if (hours >= 1 && hours <= 6) hours += 12; // Assume 1-6 is PM
  }
  return hours * 60 + mins;
}

export function formatMinutesToTime(mins, format = '12h') {
  if (mins === null || mins === undefined || isNaN(mins)) return '';
  const totalMins = mins % (24 * 60);
  const hours = Math.floor(totalMins / 60);
  const m = totalMins % 60;
  const mm = m < 10 ? `0${m}` : `${m}`;

  if (format === '24h') {
    const hh = hours < 10 ? `0${hours}` : `${hours}`;
    return `${hh}:${mm}`;
  }

  // 12-hour clean format
  const h12 = hours % 12 === 0 ? 12 : hours % 12;
  return `${h12}:${mm}`;
}

export function formatTimeRange(timeStr, format = '12h') {
  if (!timeStr) return '';
  if (format !== '24h') return timeStr; // Keep original 12h text (e.g. '7:00 - 8:00')
  const parts = String(timeStr).split('-');
  if (parts.length === 2) {
    const startMins = parseTimeToMinutes(parts[0].trim());
    const endMins = parseTimeToMinutes(parts[1].trim());
    if (startMins !== null && endMins !== null) {
      return `${formatMinutesToTime(startMins, '24h')} - ${formatMinutesToTime(endMins, '24h')}`;
    }
  }
  return timeStr;
}

/**
 * Parse any custom time string (e.g. "6:00-6:30", "6:00 PM - 6:30 PM", "8:15 - 9:45", "6:00")
 * into normalized start & end minutes and duration.
 */
export function parseCustomTimeRange(timeStr, defaultDurationHours = 1.5) {
  if (!timeStr) return null;
  const clean = String(timeStr).trim();
  if (!clean) return null;

  const parts = clean.split('-');
  if (parts.length === 2) {
    let startPart = parts[0].trim();
    let endPart = parts[1].trim();

    // If endPart specifies AM/PM and startPart does not, infer period
    const endHasPeriod = /(AM|PM)/i.test(endPart);
    const startHasPeriod = /(AM|PM)/i.test(startPart);
    if (endHasPeriod && !startHasPeriod) {
      const endPeriod = endPart.match(/(AM|PM)/i)[0].toUpperCase();
      const startMatch = startPart.match(/^(\d+)/);
      const endMatch = endPart.match(/^(\d+)/);
      if (startMatch && endMatch) {
        const sH = parseInt(startMatch[1], 10);
        const eH = parseInt(endMatch[1], 10);
        if (endPeriod === 'PM') {
          if (sH >= 12 || sH <= eH || (sH >= 1 && sH <= 6)) {
            startPart = `${startPart} PM`;
          } else if (sH >= 7 && sH <= 11) {
            startPart = `${startPart} AM`;
          }
        } else if (endPeriod === 'AM') {
          startPart = `${startPart} AM`;
        }
      }
    }

    const startMins = parseTimeToMinutes(startPart);
    const endMins = parseTimeToMinutes(endPart);

    if (startMins === null || endMins === null) {
      return { valid: false, error: `Invalid time format "${clean}".` };
    }
    if (startMins >= endMins) {
      return { valid: false, error: `Invalid time range "${clean}". End time must be after start time.` };
    }
    return { valid: true, start: startMins, end: endMins, durationHours: (endMins - startMins) / 60 };
  } else {
    const startMins = parseTimeToMinutes(clean);
    if (startMins === null) {
      return { valid: false, error: `Invalid time format "${clean}".` };
    }
    const duration = (Number(defaultDurationHours) || 1.5) * 60;
    const endMins = startMins + duration;
    return { valid: true, start: startMins, end: endMins, durationHours: Number(defaultDurationHours) || 1.5 };
  }
}

/**
 * Validate a custom or selected time string against the timetable operating hours (7:00 AM – 6:00 PM)
 * and lunch break constraints.
 */
export function validateTimeSlotAgainstTimetable(timeStr, hours = 1.5, scheduleMode = 'standard') {
  if (!timeStr) {
    return { valid: false, error: 'Time slot is required.' };
  }

  const config = getScheduleConfig(scheduleMode);
  const timetableStart = config.allowSevenAm ? 420 : 450; // 7:00 AM (420) or 7:30 AM (450)
  const timetableEnd = 1080; // 6:00 PM (1080)
  const timetableStartLabel = config.allowSevenAm ? '7:00 AM' : '7:30 AM';
  const timetableEndLabel = '6:00 PM';

  // Check if timeStr matches an exact standard slot ID
  const knownSlot = TIME_SLOTS.find(t => String(t.id) === String(timeStr));
  if (knownSlot) {
    const slotIdx = TIME_SLOTS.findIndex(t => String(t.id) === String(timeStr));
    const needed = slotsNeededFromIndex(slotIdx, hours, scheduleMode);
    if (needed === 0) {
      return {
        valid: false,
        error: `Time slot "${knownSlot.label || knownSlot.time}" does not fit the ${hours || 1.5}hr meeting duration within timetable hours.`
      };
    }
    return { valid: true, slot: knownSlot };
  }

  const range = parseCustomTimeRange(timeStr, hours);
  if (!range) {
    return { valid: false, error: `Invalid time slot "${timeStr}".` };
  }
  if (!range.valid) {
    return { valid: false, error: range.error || `Invalid time slot "${timeStr}".` };
  }

  // Check if start time is before timetable start (e.g. before 7:00 AM)
  if (range.start < timetableStart) {
    return {
      valid: false,
      error: `Time slot "${timeStr}" starts before the timetable operating hours (${timetableStartLabel} – ${timetableEndLabel}).`
    };
  }

  // Check if start time is at or beyond the timetable end (e.g. 6:00 PM or later)
  if (range.start >= timetableEnd) {
    return {
      valid: false,
      error: `Time slot "${timeStr}" is beyond the timetable operating hours (${timetableStartLabel} – ${timetableEndLabel}).`
    };
  }

  // Check if end time exceeds the timetable end (e.g. ends after 6:00 PM)
  if (range.end > timetableEnd) {
    return {
      valid: false,
      error: `Time slot "${timeStr}" extends beyond the timetable operating hours (${timetableStartLabel} – ${timetableEndLabel}).`
    };
  }

  // Check lunch break (11:30 AM – 12:30 PM)
  if (overlapsLunchBreak(range.start, range.end)) {
    return {
      valid: false,
      error: `Classes cannot be scheduled during lunch break (11:30 AM – 12:30 PM).`
    };
  }

  return { valid: true, range };
}

export function entitiesMatch(a, b) {
  if (!a || !b) return false;
  if (a === b) return true;

  // Fast path: when both are objects with non-empty IDs, compare IDs without Set allocations
  if (typeof a === 'object' && typeof b === 'object') {
    const idA = a.id != null ? String(a.id).trim() : '';
    const idB = b.id != null ? String(b.id).trim() : '';
    if (idA && idB && idA.toLowerCase() === idB.toLowerCase()) return true;
  }

  const getKeys = (item) => {
    const keys = [];
    if (typeof item === 'string' || typeof item === 'number') {
      const s = String(item).trim();
      if (s) keys.push(s.toLowerCase());
    } else if (typeof item === 'object' && item) {
      if (item.id && String(item.id).trim()) keys.push(String(item.id).trim().toLowerCase());
      if (item.name && String(item.name).trim()) keys.push(String(item.name).trim().toLowerCase());
      if (item.code && String(item.code).trim()) keys.push(String(item.code).trim().toLowerCase());
    }
    return keys;
  };

  const keysA = getKeys(a);
  if (keysA.length === 0) return false;
  const keysB = getKeys(b);
  if (keysB.length === 0) return false;

  for (let i = 0; i < keysA.length; i++) {
    if (keysB.includes(keysA[i])) return true;
  }
  return false;
}

export function isStandardOneAndHalfHourClass(schedule) {
  if (!schedule) return false;
  const sub = schedule.subject || {};
  const code = (sub.code || '').trim().toUpperCase();
  const name = (sub.name || '').trim().toUpperCase();
  const comp = schedule.component || '';

  // Explicitly NOT 1.5h classes
  if (/^(PE|PATHFIT)\b/i.test(code) || /PATHFIT|PHYSICAL EDUCATION/i.test(name)) return false;
  if (/^(OJT|INTERNSHIP|PRACTICUM)\b/i.test(code) || /ON-THE-JOB|INTERNSHIP|PRACTICUM/i.test(name)) return false;
  if (/^SEMINAR\b/i.test(code) || /SEMINAR/i.test(name)) return false;
  if (/^NSTP\b/i.test(code) || /ROTC|CWTS|LTS/i.test(name)) return false;
  if (code === 'FT 115' || code === 'FT 115L') return false;

  // Explicit non-1.5h schedule duration (e.g. 0.5h, 1.0h, 2.0h, 3.0h) or non-1.5h customLabel range overrides subject defaults
  if (Number(schedule.hours) > 0 && Number(schedule.hours) !== 1.5) {
    return false;
  }

  let parsedCustom = null;
  if (typeof schedule.timeSlot?.customLabel === 'string' && schedule.timeSlot.customLabel.includes('-')) {
    parsedCustom = parseCustomTimeRange(schedule.timeSlot.customLabel, Number(schedule.hours) || 1.5);
    if (parsedCustom?.valid && parsedCustom.durationHours > 0 && Math.abs(parsedCustom.durationHours - 1.5) > 0.01) {
      return false;
    }
  }

  // Split Lec/Lab courses derive per-meeting duration from getLecLabComponentMeta unless explicitly overridden above
  if (sub.hasLecLab) {
    if (comp === 'Lecture' || comp === 'Laboratory') {
      const perMeeting = getLecLabComponentMeta(sub, comp).hoursPerMeeting;
      return perMeeting === 1.5;
    }
  }

  if (parsedCustom?.valid && Math.abs(parsedCustom.durationHours - 1.5) <= 0.01) {
    return true;
  }

  // Respect explicit non-1.5h subject hoursPerMeeting when schedule.hours is unset
  if (!sub.hasLecLab && !Number(schedule.hours) && Number(sub.hoursPerMeeting) > 0 && Number(sub.hoursPerMeeting) !== 1.5) {
    return false;
  }

  // 1. Explicit 1.5 hour indicators
  if (Number(schedule.hours) === 1.5 || (!sub.hasLecLab && Number(sub.hoursPerMeeting) === 1.5)) return true;

  // 2. Specific known elective / major codes (CS ELECT, FREE ELECTIVE, ELECTIVE, CS 123)
  if (/^(CS\s*ELECT|FREE\s*ELECT|ELECTIVE|ELECT|CS\s*123)\b/i.test(code)) return true;
  if (/ELECTIVE/i.test(name) || /ELECT\b/i.test(name)) return true;

  // 3. BSCS Major subjects (standard 1.5 hrs per session in collegiate schedule)
  if (/^CS\s*(103|107|108|109|110|111|116|117|118|119|120|123|124)\b/i.test(code)) return true;

  // 4. Laboratory sessions of standard 3-unit subjects (excluding food lab)
  if (comp === 'Laboratory' && !sub.isFoodLab) {
    const creds = Number(sub.credits) || 3;
    if (creds <= 3) return true;
  }

  // 5. Academic 3-credit subjects that are not single-meeting classes
  const credits = Number(sub.credits);
  if (credits === 3 && !sub.hasLecLab) return true;

  return false;
}

export function getScheduleTimeRange(schedule, scheduleMode) {
  if (!schedule) return { start: 0, end: 0 };

  const isOneAndHalf = isStandardOneAndHalfHourClass(schedule);

  const effectiveHours = isOneAndHalf
    ? 1.5
    : (Number(schedule.hours) || (schedule.subject?.hasLecLab
      ? getLecLabComponentMeta(schedule.subject, schedule.component).hoursPerMeeting
      : (Number(schedule.subject?.hoursPerMeeting) || 1.5)));

  const clampRange = (start, end) => {
    if (start === null || end === null || start >= end) return { start: 0, end: 0 };
    if (isOneAndHalf && (end - start) > 90) {
      return { start, end: start + 90 };
    }
    return { start, end };
  };

  // 0. Direct string timeSlot support
  if (typeof schedule.timeSlot === 'string') {
    const parts = schedule.timeSlot.split('-');
    if (parts.length === 2) {
      const start = parseTimeToMinutes(parts[0].trim());
      const end = parseTimeToMinutes(parts[1].trim());
      if (start !== null && end !== null && start < end) return clampRange(start, end);
    }
    const start = parseTimeToMinutes(schedule.timeSlot);
    if (start !== null) {
      const duration = effectiveHours * 60;
      return clampRange(start, start + duration);
    }
  }

  // 1. Custom label takes highest precedence
  if (schedule.timeSlot?.customLabel) {
    const customParts = schedule.timeSlot.customLabel.split('-');
    if (customParts.length === 2) {
      const start = parseTimeToMinutes(customParts[0].trim());
      const end = parseTimeToMinutes(customParts[1].trim());
      if (start !== null && end !== null && start < end) return clampRange(start, end);
    }
    const start = parseTimeToMinutes(schedule.timeSlot.customLabel);
    if (start !== null) {
      const duration = effectiveHours * 60;
      return clampRange(start, start + duration);
    }
  }

  // 2. Try standard label resolution
  const label = getMeetingTimeLabel(schedule.timeSlot, effectiveHours, scheduleMode);
  const parts = (label || '').split('-');
  if (parts.length === 2) {
    const start = parseTimeToMinutes(parts[0].trim());
    let end = parseTimeToMinutes(parts[1].trim());
    if (start !== null && end !== null && start < end) {
      if (!schedule.timeSlot?.customLabel && effectiveHours > 0) {
        end = Math.max(end, start + effectiveHours * 60);
      }
      return clampRange(start, end);
    }
  }

  // 3. Fallback to raw timeSlot.time
  const timeParts = (schedule.timeSlot?.time || '').split('-');
  if (timeParts.length === 2) {
    const start = parseTimeToMinutes(timeParts[0].trim());
    let end = parseTimeToMinutes(timeParts[1].trim());
    if (start !== null && end !== null && start < end) {
      if (effectiveHours) {
        end = Math.max(end, start + effectiveHours * 60);
      }
      return clampRange(start, end);
    }
  }

  // 4. Fallback to raw timeSlot.label
  const labelParts = (schedule.timeSlot?.label || '').split('-');
  if (labelParts.length === 2) {
    const start = parseTimeToMinutes(labelParts[0].trim());
    let end = parseTimeToMinutes(labelParts[1].trim());
    if (start !== null && end !== null && start < end) {
      if (effectiveHours) {
        end = Math.max(end, start + effectiveHours * 60);
      }
      return clampRange(start, end);
    }
  }

  return { start: 0, end: 0 };
}

/**
 * Normalize any day representation (e.g. 'Mon', 'mon', 'Monday') to canonical full day name.
 */
export function normalizeDay(day) {
  if (!day) return '';
  const d = String(day).trim();
  const lower = d.toLowerCase();
  if (lower.startsWith('mon')) return 'Monday';
  if (lower.startsWith('tue')) return 'Tuesday';
  if (lower.startsWith('wed')) return 'Wednesday';
  if (lower.startsWith('thu')) return 'Thursday';
  if (lower.startsWith('fri')) return 'Friday';
  if (lower.startsWith('sat')) return 'Saturday';
  if (lower.startsWith('sun')) return 'Sunday';
  return d;
}

/** True if two schedules share any occupied time range on room, professor, or section. */
export function schedulesOverlap(a, b, scheduleMode) {
  if (!a || !b) return false;

  if (typeof a.day === 'string' && typeof b.day === 'string') {
    if (normalizeDay(a.day) !== normalizeDay(b.day)) return false;
  } else {
    const daysA = Array.isArray(a.day) ? a.day.map(normalizeDay).filter(Boolean) : (a.day ? [normalizeDay(a.day)] : []);
    const daysB = Array.isArray(b.day) ? b.day.map(normalizeDay).filter(Boolean) : (b.day ? [normalizeDay(b.day)] : []);
    const sharesDay = daysA.some(dA => daysB.includes(dA));
    if (!sharesDay) return false;
  }

  const entityOverlap = entitiesMatch(a.room, b.room) ||
    entitiesMatch(a.professor, b.professor) ||
    entitiesMatch(a.section, b.section);

  if (!entityOverlap) return false;

  const rangeA = getScheduleTimeRange(a, scheduleMode);
  const rangeB = getScheduleTimeRange(b, scheduleMode);

  if (rangeA.start === 0 && rangeA.end === 0) return false;
  if (rangeB.start === 0 && rangeB.end === 0) return false;

  if (rangeA.start < rangeB.end && rangeA.end > rangeB.start) {
    return true;
  }

  return false;
}

/**
 * Check if a candidate placement conflicts with any existing schedules.
 * Returns { room, professor, section } conflict objects (first match each).
 */
export function findScheduleConflicts(candidate, existingSchedules, { excludeScheduleId = null, scheduleMode = 'standard' } = {}) {
  const conflicts = { room: null, professor: null, section: null };
  const candidateEntry = {
    room: candidate.room,
    professor: candidate.professor,
    section: candidate.section || null,
    subject: candidate.subject,
    day: candidate.day,
    timeSlot: candidate.timeSlot,
    hours: candidate.hours,
    component: candidate.component,
  };

  for (const s of existingSchedules) {
    if (excludeScheduleId && String(s.id) === String(excludeScheduleId)) continue;
    if (!schedulesOverlap(candidateEntry, s, scheduleMode)) continue;

    if (!conflicts.room && entitiesMatch(candidate.room, s.room)) {
      conflicts.room = s;
    }
    if (!conflicts.professor && entitiesMatch(candidate.professor, s.professor)) {
      conflicts.professor = s;
    }
    if (!conflicts.section && entitiesMatch(candidate.section, s.section)) {
      conflicts.section = s;
    }
    if (conflicts.room && conflicts.professor && (!candidate.section || conflicts.section)) break;
  }
  return conflicts;
}

/**
 * Filter professors eligible to teach a subject for a given section.
 * Does NOT apply workload filter (caller adds that separately).
 */
export function getEligibleProfessors(professors, subject, section) {
  if (!subject || !Array.isArray(professors) || professors.length === 0) return [];
  const normTok = (v) => String(v ?? '').trim().toLowerCase();
  const subTokens = new Set([subject.id, subject.code, subject.name].map(normTok).filter(Boolean));
  const secTokens = new Set([section?.id, section?.name].map(normTok).filter(Boolean));

  // 1. Highest Priority: Specific instructor assigned for this subject in this section
  if (section?.subjectInstructors && typeof section.subjectInstructors === 'object') {
    let assignedProfId =
      (subject.id && section.subjectInstructors[subject.id]) ||
      (subject.code && section.subjectInstructors[subject.code]) ||
      (subject.name && section.subjectInstructors[subject.name]) ||
      null;
    if (!assignedProfId) {
      for (const [k, v] of Object.entries(section.subjectInstructors)) {
        if (v && subTokens.has(normTok(k))) {
          assignedProfId = v;
          break;
        }
      }
    }
    if (assignedProfId) {
      const explicitProf = professors.find(p => String(p.id) === String(assignedProfId));
      if (explicitProf) return [explicitProf];
    }
  }

  const profHasAnyNonEmptyMap = (prof) => {
    if (!prof?.sectionSubjectMap || typeof prof.sectionSubjectMap !== 'object') return false;
    return Object.values(prof.sectionSubjectMap).some(arr => Array.isArray(arr) && arr.length > 0);
  };

  const getSectionMapInfo = (prof) => {
    if (!prof?.sectionSubjectMap || typeof prof.sectionSubjectMap !== 'object' || secTokens.size === 0) {
      return { hasKey: false, subs: [] };
    }
    for (const [k, v] of Object.entries(prof.sectionSubjectMap)) {
      if (secTokens.has(normTok(k))) {
        const subs = Array.isArray(v) ? v : [];
        const hasKey = subs.length > 0 || profHasAnyNonEmptyMap(prof);
        return { hasKey, subs };
      }
    }
    return { hasKey: false, subs: [] };
  };

  const profHasSection = (prof) => {
    if (secTokens.size === 0) return false;
    const assigned = Array.isArray(prof?.assignedSections) ? prof.assignedSections : [];
    if (assigned.some(id => secTokens.has(normTok(id)))) return true;
    return getSectionMapInfo(prof).hasKey;
  };

  // 2. Second Priority: Professor(s) whose sectionSubjectMap explicitly includes this subject for this section
  if (secTokens.size > 0) {
    const mappedProfs = professors.filter(p => {
      const mapInfo = getSectionMapInfo(p);
      if (!mapInfo.hasKey) return false;
      return mapInfo.subs.some(s => subTokens.has(normTok(s)));
    });
    if (mappedProfs.length > 0) return mappedProfs;
  }

  let pool = professors.filter(p => professorMatchesSubject(p, subject));

  if (secTokens.size > 0 && pool.length > 0) {
    // 3. Third Priority: Professors assigned to this section without an explicit per-subject map excluding this subject
    const explicitProfs = pool.filter(p => {
      if (!profHasSection(p)) return false;
      const mapInfo = getSectionMapInfo(p);
      if (mapInfo.hasKey) return false;
      return true;
    });
    if (explicitProfs.length > 0) return explicitProfs;

    // 4. General Pool: Exclude professors who are locked to specific sections (assignedSections / sectionSubjectMap)
    //    so their configured teaching load does not spill over into unassigned sections.
    pool = pool.filter(p => {
      const hasAssignedSecs = Array.isArray(p.assignedSections) && p.assignedSections.length > 0;
      const hasMappedSecs = profHasAnyNonEmptyMap(p);
      return !hasAssignedSecs && !hasMappedSecs;
    });
  }

  return pool;
}

/**
 * Sort an eligible professor pool by AI-ranked IDs.
 * Keeps all eligible professors; AI-ranked ones come first in rank order.
 */
export function applyAIRanking(eligiblePool, aiRankedIds) {
  if (!aiRankedIds?.length || !eligiblePool?.length) return eligiblePool;

  const eligibleIds = new Set(eligiblePool.map(p => p.id));
  const ranked = aiRankedIds
    .filter(id => eligibleIds.has(id))
    .map(id => eligiblePool.find(p => p.id === id))
    .filter(Boolean);

  const rankedSet = new Set(ranked.map(p => p.id));
  const remainder = eligiblePool.filter(p => !rankedSet.has(p.id));

  return [...ranked, ...remainder];
}

/** Compute per-meeting credit load for a subject. */
export function creditPerMeeting(subject) {
  const credits = getSubjectTotalUnits(subject) || 3;
  const weeklyHours = getSubjectWeeklyHours(subject);
  const targetDuration = Number(subject?.hoursPerMeeting) || 1.5;
  const meetings = Math.max(1, Math.ceil(weeklyHours / targetDuration));
  return credits / meetings;
}

// --------------------------------------------------------------------------
//  Room eligibility rules (used by validator and scheduling engine)
// --------------------------------------------------------------------------

/**
 * Check whether a specific professor is allowed to use a specific room,
 * given the subject and section context.
 *
 * This handles professor-specific room restrictions:
 *  - Stage rooms are reserved for the designated Stage professor(s)
 *  - BSCS-exclusive rooms reject non-BSCS faculty
 *  - Speech Lab rejects non-BAEL faculty
 *  - Room 204 rejects non-BSCS faculty (except BSOA lab override)
 *
 * @param {Object} room
 * @param {Object|null} professor
 * @param {Object|null} subject
 * @param {Object|null} section
 * @param {Object[]} allRooms - Full rooms list (used to check if Stage exists)
 * @returns {boolean}
 */
export function professorPrefersRoom(professor, room) {
  if (!professor || !room) return false;
  const prefs = professor.preferredRooms;
  if (!Array.isArray(prefs) || prefs.length === 0) return false;
  const rId = String(room.id || '').trim().toLowerCase();
  const rName = String(room.name || '').trim().toLowerCase();
  return prefs.some((p) => {
    const token = String(p || '').trim().toLowerCase();
    if (!token) return false;
    return token === rId || token === rName || (rName && (rName.includes(token) || token.includes(rName)));
  });
}

export function isProfessorAllowedInRoom(room, professor, subject, section, allRooms) {
  if (!room || !professor) return true;

  const roomName = (room.name || '').toUpperCase().replace(/\s+/g, '');
  const profDept = (professor.department || '').toUpperCase();
  const sectionDept = getSectionDepartment(section);

  // Stage constraint: only designated Stage professor(s) may use Stage, and they must use Stage
  const hasStage = (allRooms || []).some(r => r.isStage || (r.name || '').toLowerCase().includes('stage'));
  if (hasStage) {
    const isStageProf = isProfessorStageLocked(professor, allRooms);
    const isStageRoom = Boolean(room.isStage || (room.name || '').toLowerCase().includes('stage'));
    if (isStageProf && !isStageRoom) return false;
    if (!isStageProf && isStageRoom) return false;
  }

  // BSCS-exclusive rooms: reject non-BSCS faculty, UNLESS subject requires lab
  const isBscsExclusive = room.bscsExclusive || roomName === 'NB04' || roomName === 'NB05' || roomName === 'NB06' || roomName === 'ROOM203' || roomName === '203';
  if (isBscsExclusive && profDept && profDept !== 'BSCS') {
    if (!subject?.requiredLab) return false;
  }

  // Speech Lab: BAEL faculty only, no GE/PE/NSTP subjects
  const isSpeechLab = room.baelOnly || roomName.includes('SPEECH');
  if (isSpeechLab) {
    if (profDept !== 'BAEL') return false;
    if (subject) {
      const code = (subject.code || '').toUpperCase();
      if (code.startsWith('GE') || code.startsWith('PE') || code.startsWith('NSTP')) return false;
    }
  }

  // Room 204: BSCS faculty, or BSOA faculty for lab subjects
  const isRoom204 = room.restrictedAccess || roomName === 'ROOM204' || roomName === '204';
  if (isRoom204) {
    const isBSCS = (!sectionDept || sectionDept === 'BSCS') && (!profDept || profDept === 'BSCS');
    const isBSOALab = sectionDept === 'BSOA' && subject?.requiredLab && (!profDept || profDept === 'BSOA');
    if (!isBSCS && !isBSOALab) return false;
  }

  return true;
}

/**
 * Determine if a professor is "Stage-locked" (must always use the Stage room).
 * Checks the professor's `preferredRooms` first (whether Stage or Gym is selected),
 * then falls back to `stageLocked: true` or the designated Stage professor (Ballera).
 */
export function isProfessorStageLocked(professor, allRooms = []) {
  if (!professor) return false;
  const prefs = Array.isArray(professor.preferredRooms) ? professor.preferredRooms : [];
  if (prefs.length > 0) {
    const prefersStage = prefs.some((pref) => {
      const token = String(pref || '').trim().toLowerCase();
      if (!token) return false;
      if (token.includes('stage')) return true;
      const matchedRoom = (allRooms || []).find(
        (r) => String(r.id || '').trim().toLowerCase() === token || String(r.name || '').trim().toLowerCase() === token
      );
      return Boolean(matchedRoom && (matchedRoom.isStage || (matchedRoom.name || '').toLowerCase().includes('stage')));
    });
    return prefersStage;
  }
  if (professor.stageLocked === true) return true;
  if ((professor.name || '').toLowerCase().includes('ballera')) return true;
  return false;
}

/**
 * Check whether a room is allowed for a given subject + section combination,
 * independent of which professor is assigned.
 *
 * This handles section-level room restrictions:
 *  - PE subjects must go to Gym/Stage rooms
 *  - Lab subjects prefer rooms with computers
 *  - BSCS-exclusive rooms reject non-BSCS sections
 *  - Speech Lab rejects non-BAEL sections and GE/PE/NSTP subjects
 *  - Room 204 rejects non-BSCS sections (except BSOA labs)
 *
 * @param {Object} room
 * @param {Object|null} subject
 * @param {Object|null} section
 * @returns {boolean}
 */
export function isRoomAllowedFor(room, subject, section) {
  if (!room) return false;

  const roomName = (room.name || '').toUpperCase().replace(/\s+/g, '');
  const sectionDept = getSectionDepartment(section);

  // BSCS-exclusive rooms: reject non-BSCS sections, UNLESS subject requires lab
  const isBscsExclusive = room.bscsExclusive || roomName === 'NB04' || roomName === 'NB05' || roomName === 'NB06' || roomName === 'ROOM203' || roomName === '203';
  if (isBscsExclusive && sectionDept !== 'BSCS') {
    if (!subject?.requiredLab) return false;
  }

  // Speech Lab: BAEL sections only, no GE/PE/NSTP subjects
  const isSpeechLab = room.baelOnly || roomName.includes('SPEECH');
  if (isSpeechLab) {
    if (sectionDept !== 'BAEL') return false;
    if (subject) {
      const code = (subject.code || '').toUpperCase();
      if (code.startsWith('GE') || code.startsWith('PE') || code.startsWith('NSTP')) return false;
    }
  }

  // Room 204: BSCS sections, or BSOA sections for lab subjects
  const isRoom204 = room.restrictedAccess || roomName === 'ROOM204' || roomName === '204';
  if (isRoom204) {
    const isBSCS = !sectionDept || sectionDept === 'BSCS';
    const isBSOALab = sectionDept === 'BSOA' && subject?.requiredLab;
    if (!isBSCS && !isBSOALab) return false;
  }

  return true;
}

/**
 * Build tiered eligible room pools for an assignment.
 *
 * - PE subjects → Gym/Stage rooms only
 * - Lab subjects → filter to rooms with computers first
 * - Tier 1: Rooms owned by the section's department
 * - Tier 2: SHARED / unassigned-building rooms
 * - Tier 3: Other department rooms (overflow)
 *
 * @param {Object[]} rooms - All available rooms
 * @param {Object} subject
 * @param {Object|null} section
 * @returns {{ tier1: Object[], tier2: Object[], tier3: Object[], flat: Object[] }}
 */
export function getEligibleRoomsTiered(rooms, subject, section) {
  const sectionDept = getSectionDepartment(section);
  const isPE = subject && (subject.code || '').toUpperCase().startsWith('PE');
  const isGymOrStage = (r) => {
    const name = (r.name || '').toLowerCase();
    return name.includes('gym') || name.includes('stage');
  };

  // PE subjects must go to gym or stage
  if (isPE) {
    const gyms = rooms.filter(isGymOrStage);
    if (gyms.length > 0) return { tier1: gyms, tier2: [], tier3: [], flat: gyms };
  }

  let pool = rooms;
  // Lab filter first — strictly require matching lab facilities when specified
  if (subject?.isFoodLab) {
    pool = rooms.filter(r => r.isFoodLab);
  } else if (subject?.requiredLab) {
    pool = rooms.filter(r => r.hasComputers);
  }

  const tier1 = []; // Department-owned rooms matching this section
  const tier2 = []; // SHARED rooms
  const tier3 = []; // Other department rooms (overflow)

  const isGEOrMinor = subject && ((subject.code || '').toUpperCase().startsWith('GE') || subject.category === 'Minor');

  for (const r of pool) {
    // Apply section-level room restrictions
    if (!isRoomAllowedFor(r, subject, section)) continue;

    const roomDept = (r.department || 'SHARED').toUpperCase();
    const roomBldg = (r.building || 'Unassigned').toUpperCase();
    const roomName = (r.name || '').toUpperCase();
    const isShared = roomDept === 'SHARED' || roomBldg === 'UNASSIGNED' || roomBldg === 'GENERAL BUILDING' || roomBldg === 'GYMNASIUM' || roomBldg === 'GS' || roomName.startsWith('GS');

    if (isGEOrMinor) {
      if (isShared) {
        tier1.push(r);
      } else if (sectionDept && roomDept === sectionDept) {
        tier2.push(r);
      } else {
        tier3.push(r);
      }
    } else {
      if (isShared) {
        tier2.push(r);
      } else if (sectionDept && roomDept === sectionDept) {
        tier1.push(r);
      } else {
        tier3.push(r);
      }
    }
  }

  const sortLabRoomsLast = (roomArray) => {
    if (subject?.requiredLab || subject?.isFoodLab) return roomArray;
    return [...roomArray].sort((a, b) => {
      const aIsLab = (a.hasComputers || a.isFoodLab) ? 1 : 0;
      const bIsLab = (b.hasComputers || b.isFoodLab) ? 1 : 0;
      return aIsLab - bIsLab;
    });
  };

  return {
    tier1: sortLabRoomsLast(tier1),
    tier2: sortLabRoomsLast(tier2),
    tier3: sortLabRoomsLast(tier3),
    flat: sortLabRoomsLast([...tier1, ...tier2, ...tier3])
  };
}

/**
 * Find conflict-free alternative slots when a candidate placement has conflicts.
 */
/**
 * Standard 2-day partner pairs for academic schedules (Mon/Wed, Tue/Thu).
 */
export function getStandardDayPairs() {
  return [
    ['Monday', 'Wednesday'],
    ['Tuesday', 'Thursday']
  ];
}

/**
 * Resolve any day or array of days to its canonical 2-day academic pair.
 * Unpaired days (e.g., Friday) resolve to themselves without forcing an arbitrary second day.
 */
export function resolveToDayPair(daysInput, scheduleMode = 'standard') {
  const pairs = getStandardDayPairs(scheduleMode);
  const rawList = Array.isArray(daysInput)
    ? daysInput.map(normalizeDay).filter(Boolean)
    : (daysInput ? [normalizeDay(daysInput)] : []);

  if (rawList.length === 0) {
    return [...pairs[0]];
  }
  for (const pair of pairs) {
    if (rawList.some(d => pair.includes(d))) {
      return [...pair];
    }
  }
  return [...new Set(rawList)];
}

/**
 * Find conflict-free alternative slots when a candidate placement has conflicts.
 * Always suggests and validates 2-day paired schedules.
 */
export function findAlternativeSlots(candidate, activeSchedules, rooms, eligibleTimeSlots, scheduleMode = 'standard') {
  if (!candidate?.subject) return null;
  const dayPairs = getStandardDayPairs(scheduleMode);
  const alternatives = [];

  const rawCandidateDays = candidate.days || (candidate.day ? (Array.isArray(candidate.day) ? candidate.day : [candidate.day]) : []);
  const candidateDays = rawCandidateDays.length > 0
    ? rawCandidateDays.map(normalizeDay).filter(Boolean)
    : resolveToDayPair(candidate.day, scheduleMode);
  const dayLabel = candidateDays.map(d => d.slice(0, 3)).join(' / ');
  const effectiveHours = Number(candidate.hours) || Number(candidate.subject?.hoursPerMeeting) || 1.5;

  // 1. Try alternative rooms across the candidate days & timeSlot
  if (candidate.timeSlot) {
    const isCompLabNeeded = candidate.subject?.requiredLab && (!candidate.subject?.hasLecLab || candidate.component !== 'Lecture');
    const isFoodLabNeeded = candidate.subject?.isFoodLab && (!candidate.subject?.hasLecLab || candidate.component !== 'Lecture');

    for (const r of (rooms || [])) {
      if (r.id === candidate.room?.id) continue;
      if (!isRoomAllowedFor(r, candidate.subject, candidate.section)) continue;
      if (candidate.professor && !isProfessorAllowedInRoom(r, candidate.professor, candidate.subject, candidate.section, rooms)) continue;
      if (isCompLabNeeded && !r.hasComputers) continue;
      if (isFoodLabNeeded && !r.isFoodLab) continue;

      let allDaysClean = true;
      for (const d of candidateDays) {
        const testCand = { ...candidate, day: d, room: r, hours: effectiveHours };
        const conf = findScheduleConflicts(testCand, activeSchedules, { scheduleMode });
        if (conf.room || conf.professor || conf.section) {
          allDaysClean = false;
          break;
        }
      }

      if (allDaysClean) {
        const timeLabel = getMeetingTimeLabel(candidate.timeSlot, effectiveHours, scheduleMode) || candidate.timeSlot.label;
        alternatives.push({
          type: 'room',
          title: `Switch Room to ${r.name}`,
          room: r,
          days: candidateDays,
          day: candidateDays,
          timeSlot: { ...candidate.timeSlot, label: timeLabel },
          description: `Room ${r.name} is available on ${dayLabel} at ${timeLabel || candidate.timeSlot.time || ''}.`
        });
        if (alternatives.length >= 2) break;
      }
    }
  }

  // 2. Try alternative time slots on the SAME candidate days with the same room
  if (candidate.room) {
    for (const ts of (eligibleTimeSlots || [])) {
      if (String(ts.id) === String(candidate.timeSlot?.id)) continue;
      if (isLunchSlot(ts)) continue;
      const tsIdx = getTimeSlotIndex(ts, scheduleMode);
      if (tsIdx >= 0 && slotsNeededFromIndex(tsIdx, effectiveHours, scheduleMode) === 0) continue;
      if (candidate.subject?.code?.toUpperCase().startsWith('PE') && String(ts.id) === '2') continue;

      const tsRange = getScheduleTimeRange({ timeSlot: ts, hours: effectiveHours, subject: candidate.subject, component: candidate.component }, scheduleMode);
      if (tsRange && tsRange.start > 0 && tsRange.end > 0 && overlapsLunchBreak(tsRange.start, tsRange.end)) {
        continue;
      }

      let allDaysClean = true;
      for (const d of candidateDays) {
        const testCand = { ...candidate, day: d, timeSlot: ts, hours: effectiveHours };
        const conf = findScheduleConflicts(testCand, activeSchedules, { scheduleMode });
        if (conf.room || conf.professor || conf.section) {
          allDaysClean = false;
          break;
        }
      }

      if (allDaysClean) {
        const label = getMeetingTimeLabel(ts, effectiveHours, scheduleMode) || ts.label;
        alternatives.push({
          type: 'timeSlot',
          title: `Switch Time to ${label}`,
          room: candidate.room,
          days: candidateDays,
          day: candidateDays,
          timeSlot: { ...ts, label },
          description: `${candidate.room.name} and Prof. ${candidate.professor?.name || ''} are free on ${dayLabel} at ${label}.`
        });
        if (alternatives.length >= 3) break;
      }
    }
  }

  // 3. Try alternative Day Options (single days for 1-day classes, day pairs for multi-day classes)
  const isSingleDay = candidateDays.length === 1;
  const dayOptionsToTry = isSingleDay
    ? (scheduleMode === 'fourDay' ? FOUR_DAY_DAYS : DAYS).map(d => [d])
    : dayPairs;

  for (const optionDays of dayOptionsToTry) {
    const optionNorm = optionDays.map(normalizeDay);
    const isCurrent = candidateDays.length === optionNorm.length && candidateDays.every(d => optionNorm.includes(d));
    if (isCurrent) continue;
    if (!candidate.room || !candidate.timeSlot) continue;

    let allDaysClean = true;
    for (const d of optionNorm) {
      const testCand = { ...candidate, day: d, hours: effectiveHours };
      const conf = findScheduleConflicts(testCand, activeSchedules, { scheduleMode });
      if (conf.room || conf.professor || conf.section) {
        allDaysClean = false;
        break;
      }
    }

    if (allDaysClean) {
      const label = getMeetingTimeLabel(candidate.timeSlot, effectiveHours, scheduleMode) || candidate.timeSlot.label;
      const optLabel = optionNorm.map(d => d.slice(0, 3)).join(' / ');
      alternatives.push({
        type: 'day',
        title: `Switch Day${optionNorm.length > 1 ? 's' : ''} to ${optLabel}`,
        room: candidate.room,
        days: optionNorm,
        day: optionNorm,
        timeSlot: { ...candidate.timeSlot, label },
        description: `Everything is free on ${optLabel} at ${label}.`
      });
      if (alternatives.length >= 3) break;
    }
  }

  return alternatives.slice(0, 2);
}

export const DEFAULT_MAX_UNITS = 15;

/**
 * Resolve a professor's configured maximum teaching load units as a whole integer.
 * Preserves explicit 0 values instead of coercing 0 to DEFAULT_MAX_UNITS.
 */
export function getProfessorMaxUnits(professor, fallback = DEFAULT_MAX_UNITS) {
  if (!professor) return Math.round(fallback);
  if (professor.maxUnits !== undefined && professor.maxUnits !== null && professor.maxUnits !== '') {
    const u = Number(professor.maxUnits);
    if (Number.isFinite(u) && u >= 0) return Math.round(u);
  }
  if (professor.maxHours !== undefined && professor.maxHours !== null && professor.maxHours !== '') {
    const h = Number(professor.maxHours);
    if (Number.isFinite(h) && h >= 0) return Math.round(h);
  }
  return Math.round(fallback);
}

/**
 * Canonical whole-number total units (credits) for a subject.
 * Normalizes 2h/3h Lec & Lab legacy 4.25 values to 3 whole units,
 * 3h/6h Lec & Lab legacy 7.5 values to 5 whole units, and rounds any
 * other fractional value to the nearest whole integer.
 */
export function getSubjectTotalUnits(subject) {
  if (!subject) return 3;
  const raw = subject.totalUnits ?? subject.baseCredits ?? subject.credits ?? subject.units;
  if (raw === '' || raw === null || raw === undefined) return 3;
  const creds = Number(raw);
  if (!Number.isFinite(creds) || creds < 0) return 3;
  if (Math.abs(creds - 4.25) < 0.01) return 3;
  if (Number(subject.lectureHours) === 3 && Number(subject.labHours) === 6 && Math.abs(creds - 7.5) < 0.01) {
    return 5;
  }
  return Math.round(creds);
}

/**
 * Canonical whole-number unit value for a subject or Lec/Lab session.
 * Always returns whole-number course units without decimals.
 */
export function getSubjectComponentUnits(subject) {
  return getSubjectTotalUnits(subject);
}

/**
 * Canonical weekly contact hours derived from a subject's live UI configuration.
 * - For split Lec & Lab subjects (`hasLecLab: true`), returns `lectureHours + labHours` (falling back to total units if both are 0).
 * - For single-component subjects (`hasLecLab: false`), derives weekly hours from `getSubjectTotalUnits(subject)`
 *   (or `hoursPerMeeting` when a single meeting exceeds the unit count), ignoring stale seeded `hoursPerWeek` fields.
 */
export function getSubjectWeeklyHours(subject) {
  if (!subject) return 3;
  if (subject.hasLecLab) {
    const lec = Number(subject.lectureHours) || 0;
    const lab = Number(subject.labHours) || 0;
    const sum = lec + lab;
    if (sum > 0) return sum;
  }
  const units = getSubjectTotalUnits(subject);
  const perMeeting = Number(subject.hoursPerMeeting) || 0;
  if (units > 0) {
    return perMeeting > units ? perMeeting : units;
  }
  return perMeeting > 0 ? perMeeting : 3;
}

/**
 * Compute total whole-number teaching load units for a professor's schedules.
 * Each unique (subject, section) class taught by the professor counts once at the
 * subject's whole-number total units (whether scheduled as Lecture, Laboratory, or both).
 */
export function computeProfessorWorkloadUnits(profSchedules = []) {
  const assignmentMap = new Map();
  for (const s of (profSchedules || [])) {
    if (!s?.subject) continue;
    const subKey = String(s.subject.id || s.subject.code || s.subject.name || 'x').trim().toLowerCase();
    const secKey = String(s.section?.id || s.section?.name || 'none').trim().toLowerCase();
    const key = `${subKey}__${secKey}`;
    if (!assignmentMap.has(key)) {
      assignmentMap.set(key, getSubjectTotalUnits(s.subject));
    }
  }

  let total = 0;
  for (const units of assignmentMap.values()) {
    total += units;
  }
  return Math.round(total);
}

/**
 * Compute real-time professor workloads.
 */
export function getProfessorWorkloadMap(professors, activeSchedules = []) {
  const loadMap = {};
  const byProf = {};
  for (const p of (professors || [])) {
    const max = getProfessorMaxUnits(p);
    loadMap[p.id] = { usedUnits: 0, maxUnits: max, loadRatio: 0, count: 0 };
    byProf[p.id] = [];
  }

  for (const s of (activeSchedules || [])) {
    const pid = s.professor?.id;
    if (pid && loadMap[pid]) {
      byProf[pid].push(s);
      loadMap[pid].count += 1;
    }
  }

  for (const profId in loadMap) {
    const item = loadMap[profId];
    item.usedUnits = computeProfessorWorkloadUnits(byProf[profId]);
    item.loadRatio = item.maxUnits > 0 ? item.usedUnits / item.maxUnits : 1;
    item.isNearCapacity = item.usedUnits >= item.maxUnits;
  }

  return loadMap;
}

/**
 * Generate smart recommendations for conflict-free manual schedule placement.
 * Always suggests conflict-free 2-day pairs (e.g. Mon/Wed, Tue/Thu).
 */
export function getSmartScheduleRecommendations({
  formData = {},
  subjects = [],
  sections = [],
  professors = [],
  rooms = [],
  activeSchedules = [],
  activeSemester = '',
  scheduleMode = 'standard',
  limit = 1
}) {
  const activeSemesterSubjects = subjects.filter(s => !s.semester || s.semester === 'Both' || s.semester === activeSemester);
  const workloadMap = getProfessorWorkloadMap(professors, activeSchedules);
  const slots = resolveSlots(scheduleMode);

  // Target subject candidate list
  let candidateSubjects = [];
  if (formData.subject) {
    const found = subjects.find(s => s.id === formData.subject);
    if (found) candidateSubjects = [found];
  } else if (formData.professor) {
    const prof = professors.find(p => p.id === formData.professor);
    candidateSubjects = activeSemesterSubjects.filter(s => prof && professorMatchesSubject(prof, s));
    if (candidateSubjects.length === 0 && prof) {
      candidateSubjects = activeSemesterSubjects;
    }
  } else if (formData.section) {
    const sec = sections.find(s => s.id === formData.section);
    if (sec) {
      const secSubs = sec.subjects || [];
      candidateSubjects = activeSemesterSubjects.filter(s =>
        secSubs.some(id => String(id) === String(s.id)) || (s.code && secSubs.some(id => String(id) === String(s.code))) || (s.name && secSubs.some(id => String(id) === String(s.name)))
      );
    }
  }

  if (candidateSubjects.length === 0) {
    return [];
  }

  const recommendations = [];

  for (const subject of candidateSubjects) {
    const isLecLab = Boolean(subject?.hasLecLab);
    const comp = formData.component || 'Lecture';
    const lecLabMeta = isLecLab ? getLecLabComponentMeta(subject, comp) : null;
    const targetDuration = isLecLab
      ? lecLabMeta.hoursPerMeeting
      : (Number(subject?.hoursPerMeeting) || 1.5);
    const weeklyHours = isLecLab
      ? lecLabMeta.weeklyHours
      : getSubjectWeeklyHours(subject);
    const meetingsNeeded = isLecLab ? lecLabMeta.meetingsCount : Math.max(1, Math.round(weeklyHours / targetDuration));

    let subjectDayOptions = [];
    if (formData.day && (Array.isArray(formData.day) ? formData.day.length > 0 : !!formData.day)) {
      const userDays = (Array.isArray(formData.day) ? formData.day : [formData.day]).map(normalizeDay).filter(Boolean);
      if (userDays.length > 0) {
        subjectDayOptions = [userDays];
      }
    }

    if (subjectDayOptions.length === 0) {
      if (meetingsNeeded === 1) {
        subjectDayOptions = (scheduleMode === 'fourDay' ? FOUR_DAY_DAYS : DAYS).map(d => [d]);
      } else {
        const primaryPairs = getStandardDayPairs(scheduleMode);
        const fallbackPairs = scheduleMode === 'fourDay' ? PREFERRED_PAIRS_FOUR_DAY : PREFERRED_PAIRS_STANDARD;
        const seenPairs = new Set(primaryPairs.map(p => p.join('|')));
        subjectDayOptions = [
          ...primaryPairs,
          ...fallbackPairs.filter(p => !seenPairs.has(p.join('|')))
        ];
      }
    }

    // 1. Candidate sections (prioritize sections that have not yet been scheduled for this subject)
    let candSections = [];
    if (formData.section) {
      const foundSec = sections.find(s => s.id === formData.section);
      if (foundSec) candSections = [foundSec];
    } else {
      const unscheduledSections = (sections || []).filter(sec => {
        const secSubs = sec.subjects || [];
        const needsSubject = secSubs.some(id => String(id) === String(subject.id)) || (subject.code && secSubs.some(id => String(id) === String(subject.code))) || (subject.name && secSubs.some(id => String(id) === String(subject.name)));
        if (!needsSubject) return false;
        const alreadyScheduled = (activeSchedules || []).some(s =>
          entitiesMatch(s.section, sec) && entitiesMatch(s.subject, subject)
        );
        return !alreadyScheduled;
      });

      candSections = unscheduledSections.length > 0
        ? unscheduledSections
        : (sections || []).filter(sec => {
          const secSubs = sec.subjects || [];
          return secSubs.some(id => String(id) === String(subject.id)) || (subject.code && secSubs.some(id => String(id) === String(subject.code))) || (subject.name && secSubs.some(id => String(id) === String(subject.name)));
        });
    }
    if (candSections.length === 0) continue;

    for (const section of candSections) {
      // 2. Candidate professors
      let candProfs = [];
      if (formData.professor) {
        const foundProf = professors.find(p => p.id === formData.professor);
        if (foundProf) candProfs = [foundProf];
      } else {
        candProfs = getEligibleProfessors(professors, subject, section);
      }
      if (candProfs.length === 0) continue;

      // Sort professors by lowest workload
      candProfs.sort((a, b) => {
        const loadA = workloadMap[a.id]?.loadRatio ?? 0;
        const loadB = workloadMap[b.id]?.loadRatio ?? 0;
        return loadA - loadB;
      });

      // 3. Candidate rooms
      let candRooms = [];
      if (formData.room) {
        const foundRoom = rooms.find(r => r.id === formData.room);
        if (foundRoom && isRoomAllowedFor(foundRoom, subject, section)) candRooms = [foundRoom];
      } else {
        const tiered = getEligibleRoomsTiered(rooms, subject, section);
        candRooms = [...tiered.tier1, ...tiered.tier2, ...tiered.tier3];
      }
      if (candRooms.length === 0) continue;

      // 4. Candidate Time Slots
      const eligibleSlots = slots.filter((slot, idx) => slotsNeededFromIndex(idx, targetDuration, scheduleMode) > 0);

      // Explore combinations
      const courseUnits = getSubjectTotalUnits(subject);
      for (const professor of candProfs.slice(0, 3)) {
        const profLoad = workloadMap[professor.id] || { usedUnits: 0, maxUnits: getProfessorMaxUnits(professor) };
        const alreadyTeachesCourse = (activeSchedules || []).some(
          s => entitiesMatch(s.professor, professor) && entitiesMatch(s.subject, subject) && entitiesMatch(s.section, section)
        );
        const addedUnits = alreadyTeachesCourse ? 0 : courseUnits;
        if ((addedUnits > 0 && (profLoad.isNearCapacity || profLoad.usedUnits + addedUnits > profLoad.maxUnits + 0.01)) && candProfs.length > 1) continue;

        for (const room of candRooms.slice(0, 5)) {
          if (!isProfessorAllowedInRoom(room, professor, subject, section, rooms)) continue;
          if (subject.requiredLab && (!isLecLab || comp !== 'Lecture') && !room.hasComputers) continue;
          if (subject.isFoodLab && (!isLecLab || comp !== 'Lecture') && !room.isFoodLab) continue;

          for (const pair of subjectDayOptions) {
            const pairNorm = pair.map(normalizeDay);

            for (const timeSlot of eligibleSlots) {
              // Physical Education (PE) subjects cannot be scheduled in the first period (7:30 AM)
              if (subject?.code?.toUpperCase().startsWith('PE') && String(timeSlot?.id) === '2') {
                continue;
              }
              // Verify ALL days in the pair are 100% free of conflicts
              let isPairConflictFree = true;
              for (const day of pairNorm) {
                const candidate = {
                  subject: { ...subject, hoursPerMeeting: targetDuration },
                  section,
                  professor,
                  room,
                  day,
                  timeSlot,
                  hours: targetDuration,
                  component: isLecLab ? comp : undefined
                };
                const conflicts = findScheduleConflicts(candidate, activeSchedules, { scheduleMode });
                if (conflicts.room || conflicts.professor || conflicts.section) {
                  isPairConflictFree = false;
                  break;
                }
              }

              if (!isPairConflictFree) continue;

              // Calculate recommendation score
              let score = 100;
              score += (1 - (profLoad.loadRatio || 0)) * 40;
              const sectionDept = getSectionDepartment(section);
              const roomDept = (room.department || '').toUpperCase();
              if (sectionDept && roomDept === sectionDept) score += 25;
              if (subject.requiredLab && (!isLecLab || comp !== 'Lecture') && room.hasComputers) score += 20;
              if (subject.isFoodLab && (!isLecLab || comp !== 'Lecture') && room.isFoodLab) score += 20;
              const slotIdx = getTimeSlotIndex(timeSlot, scheduleMode);
              const tsRange = getScheduleTimeRange({ timeSlot, hours: targetDuration, subject, component: isLecLab ? comp : undefined }, scheduleMode);
              if (tsRange.end > 0 && tsRange.end <= 690) score += 15;
              else if (slotIdx >= 1 && slotIdx <= 6) score += 10;
              if (tsRange.end > 1020) {
                score -= 50;
                if (pairNorm.includes('Friday')) score -= 35;
              }
              if (meetingsNeeded === 1 && targetDuration <= 1.5 && pairNorm.length === 1 && pairNorm[0] === 'Friday') {
                score -= 15;
              }

              const timeLabel = getMeetingTimeLabel(timeSlot, targetDuration, scheduleMode) || timeSlot.label;
              const dayLabel = pairNorm.map(d => d.slice(0, 3)).join(' / ');

              let badge = '✨ Best Match';
              if (profLoad.usedUnits === 0) badge = '🌟 Lowest Load';
              else if (subject.requiredLab && (!isLecLab || comp !== 'Lecture')) badge = '💻 Dedicated Lab';
              else if (sectionDept && roomDept === sectionDept) badge = '🏛️ Dept Room';

              recommendations.push({
                subject: { ...subject, hoursPerMeeting: targetDuration },
                section,
                professor,
                room,
                days: pairNorm,
                day: pairNorm,
                dayLabel,
                timeSlot: { ...timeSlot, label: timeLabel },
                hours: targetDuration,
                component: isLecLab ? comp : undefined,
                score,
                badge,
                reason: `Conflict-free on ${dayLabel} in ${room.name} with Prof. ${professor.name}.`
              });

              if (recommendations.length >= limit * 3) break;
            }
            if (recommendations.length >= limit * 3) break;
          }
          if (recommendations.length >= limit * 3) break;
        }
        if (recommendations.length >= limit * 3) break;
      }
      if (recommendations.length >= limit * 3) break;
    }
    if (recommendations.length >= limit * 3) break;
  }

  recommendations.sort((a, b) => b.score - a.score);
  return recommendations.slice(0, limit);
}




/**
 * useFirestoreData.js - Centralized Firestore data layer.
 *
 * Owns ALL real-time listeners for the application's core collections.
 * Handles initial data seeding and one-time migrations.
 * Returns reactive state for: rooms, professors, subjects, sections,
 * schedules, scheduleHistory, and term settings.
 */

import { useState, useEffect, useMemo, useRef } from 'react';
import { db } from '../config/firebase';
import {
  collection,
  onSnapshot,
  getDocs,
  getDoc,
  setDoc,
  writeBatch,
  doc,
  query,
  where,
} from 'firebase/firestore';
import {
  initialRooms,
  initialProfessors,
  initialSubjects,
  initialSections,
  initialDepartments,
  initialCourses,
  SEED_VERSION,
} from '../config/initialData';
import { SEMESTERS, SCHOOL_YEARS, PROGRAM_DEPARTMENTS, overlapsLunchBreak } from '../config/constants';
import {
  isStandardOneAndHalfHourClass,
  parseTimeToMinutes,
  getSubjectTotalUnits,
  getSubjectWeeklyHours,
  getProfessorMaxUnits,
  getLecLabComponentMeta,
  getScheduleTimeRange,
  normalizeDay,
  entitiesMatch,
} from '../utils/scheduleUtils';

/**
 * Normalize a section's program name into a short department code
 * using the canonical PROGRAM_DEPARTMENTS map from constants.js.
 */
function normalizeProgram(prog) {
  if (!prog) return prog;
  // Check exact match first
  if (PROGRAM_DEPARTMENTS[prog]) return PROGRAM_DEPARTMENTS[prog];
  // Check if the program is already a short code (e.g. 'BSCS')
  const upper = prog.toUpperCase();
  if (Object.values(PROGRAM_DEPARTMENTS).includes(upper)) return upper;
  // Fallback: substring matching for flexibility
  const pUp = upper;
  if (pUp.includes('COMPUTER SCIENCE')) return 'BSCS';
  if (pUp.includes('INFORMATION TECHNOLOGY')) return 'BSIT';
  if (pUp.includes('ENGLISH LANGUAGE')) return 'BAEL';
  if (pUp.includes('OFFICE ADMINISTRATION')) return 'BSOA';
  if (pUp.includes('FOOD TECHNOLOGY')) return 'BSFT';
  return prog;
}

/**
 * Custom hook that manages ALL Firestore real-time listeners and
 * provides memoized lookup maps for efficient access.
 *
 * @param {string} activeSemester   - currently selected semester
 * @param {string} activeSchoolYear - currently selected school year
 * @param {boolean} [isAdmin]       - whether the current user is an admin
 */
export function useFirestoreData(activeSemester, activeSchoolYear, isAdmin = true) {
 // Core collection state
  const [rooms, setRooms] = useState([]);
  const [professors, setProfessors] = useState([]);
  const [subjects, setSubjects] = useState([]);
  const [sections, setSections] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [scheduleHistory, setScheduleHistory] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [courses, setCourses] = useState([]);

 // Term / settings state
  const [availableSemesters, setAvailableSemesters] = useState(SEMESTERS);
  const [availableSchoolYears, setAvailableSchoolYears] = useState(SCHOOL_YEARS);
  const [publishedTerms, setPublishedTerms] = useState({});
  const [hideUserOfficialDetails, setHideUserOfficialDetails] = useState(true);
  const [loading, setLoading] = useState(true);

  const seedDone = useRef(false);
  const loadedSnapshots = useRef(new Set());

 // One-time data seeding & migration (Admin only)
  useEffect(() => {
    if (!isAdmin) return;
    if (seedDone.current) return;
    seedDone.current = true;

    const initializeData = async () => {
      try {
        const versionDoc = await getDoc(doc(db, 'meta', 'seedVersion'));

        // Seed initial defaults ONLY once on a brand-new uninitialized database,
        // and ONLY into collections that are currently empty — never wipe or overwrite user data.
        if (!versionDoc.exists()) {
          const BATCH_LIMIT = 499;
          const seedPlan = [
            { col: 'rooms', items: initialRooms },
            { col: 'professors', items: initialProfessors },
            { col: 'subjects', items: initialSubjects },
            { col: 'sections', items: initialSections },
          ];
          const allSeeds = [];
          for (const { col, items } of seedPlan) {
            if (!items || items.length === 0) continue;
            const snap = await getDocs(collection(db, col));
            if (snap.empty) {
              for (const item of items) {
                allSeeds.push({ col, id: item.id.toString(), data: item });
              }
            }
          }
          for (let i = 0; i < allSeeds.length; i += BATCH_LIMIT) {
            const chunk = allSeeds.slice(i, i + BATCH_LIMIT);
            const seedBatch = writeBatch(db);
            chunk.forEach(({ col, id, data }) => seedBatch.set(doc(db, col, id), data));
            await seedBatch.commit();
          }
          await setDoc(doc(db, 'meta', 'seedVersion'), { version: SEED_VERSION });
        }

        // One-time migration for old schedules missing semester/year tags
        const schedSnap = await getDocs(collection(db, 'schedules'));
        const docsToMigrate = schedSnap.docs.filter((d) => {
          const data = d.data();
          return !data.semester || !data.schoolYear;
        });
        if (docsToMigrate.length > 0) {
          const BATCH_LIMIT = 499;
          for (let i = 0; i < docsToMigrate.length; i += BATCH_LIMIT) {
            const chunk = docsToMigrate.slice(i, i + BATCH_LIMIT);
            const migrateBatch = writeBatch(db);
            chunk.forEach((d) => migrateBatch.update(d.ref, { semester: '2nd Semester', schoolYear: '2025-2026' }));
            await migrateBatch.commit();
          }
          console.log(`Migrated ${docsToMigrate.length} legacy schedules to 2nd Semester 2025-2026.`);
        }

        // Seed departments and courses if they are empty (without wiping existing data)
        const deptSnap = await getDocs(collection(db, 'departments'));
        if (deptSnap.empty) {
          const deptBatch = writeBatch(db);
          initialDepartments.forEach((d) => deptBatch.set(doc(db, 'departments', d.id.toString()), d));
          await deptBatch.commit();
        }
        
        const courseSnap = await getDocs(collection(db, 'courses'));
        if (courseSnap.empty) {
          const courseBatch = writeBatch(db);
          initialCourses.forEach((c) => courseBatch.set(doc(db, 'courses', c.id.toString()), c));
          await courseBatch.commit();
        }

        // Ensure meta/settings exists with default terms and User Mode privacy default
        const settingsDoc = await getDoc(doc(db, 'meta', 'settings'));
        if (!settingsDoc.exists()) {
          await setDoc(doc(db, 'meta', 'settings'), {
            semesters: SEMESTERS,
            schoolYears: SCHOOL_YEARS,
            hideUserOfficialDetails: true,
          });
        }

        // One-time non-destructive normalization of fractional subject credits (e.g. 4.25 -> 3, 7.5 -> 5)
        // and fractional professor maxUnits to clean whole numbers.
        const wholeUnitsDoc = await getDoc(doc(db, 'meta', 'wholeUnitsNormalize_v1'));
        if (!wholeUnitsDoc.exists()) {
          const [subjSnapNorm, profSnapNorm] = await Promise.all([
            getDocs(collection(db, 'subjects')),
            getDocs(collection(db, 'professors')),
          ]);
          const normOps = [];

          subjSnapNorm.docs.forEach((d) => {
            const data = d.data();
            const normalizedCredits = getSubjectTotalUnits(data);
            const rawCredits = Number(data.credits);
            const rawUnits = data.units !== undefined ? Number(data.units) : normalizedCredits;
            if (!Number.isInteger(rawCredits) || rawCredits !== normalizedCredits || !Number.isInteger(rawUnits)) {
              const patch = { credits: normalizedCredits };
              if (data.units !== undefined) patch.units = normalizedCredits;
              normOps.push({ ref: d.ref, patch });
            }
          });

          profSnapNorm.docs.forEach((d) => {
            const data = d.data();
            if (data.maxUnits !== undefined && data.maxUnits !== null && data.maxUnits !== '') {
              const rawMax = Number(data.maxUnits);
              const normalizedMax = getProfessorMaxUnits(data);
              if (!Number.isInteger(rawMax) || rawMax !== normalizedMax) {
                normOps.push({ ref: d.ref, patch: { maxUnits: normalizedMax } });
              }
            }
          });

          const BATCH_LIMIT = 450;
          for (let i = 0; i < normOps.length; i += BATCH_LIMIT) {
            const chunk = normOps.slice(i, i + BATCH_LIMIT);
            const b = writeBatch(db);
            chunk.forEach(({ ref, patch }) => b.update(ref, patch));
            await b.commit();
          }

          await setDoc(doc(db, 'meta', 'wholeUnitsNormalize_v1'), {
            normalizedAt: new Date().toISOString(),
            updatedCount: normOps.length,
          });
        }

        // One-time non-destructive sync of stale `hoursPerWeek` fields on existing subjects
        // (e.g. subjects whose credits or Lec/Lab settings were edited in the UI while keeping an old seeded hoursPerWeek).
        const hoursSyncDoc = await getDoc(doc(db, 'meta', 'hoursPerWeekSync_v1'));
        if (!hoursSyncDoc.exists()) {
          const subjSnapSync = await getDocs(collection(db, 'subjects'));
          const syncOps = [];
          subjSnapSync.docs.forEach((d) => {
            const data = d.data();
            const expectedWeeklyHours = getSubjectWeeklyHours(data);
            if (Number(data.hoursPerWeek) !== expectedWeeklyHours) {
              syncOps.push({ ref: d.ref, patch: { hoursPerWeek: expectedWeeklyHours } });
            }
          });

          const BATCH_LIMIT = 450;
          for (let i = 0; i < syncOps.length; i += BATCH_LIMIT) {
            const chunk = syncOps.slice(i, i + BATCH_LIMIT);
            const b = writeBatch(db);
            chunk.forEach(({ ref, patch }) => b.update(ref, patch));
            await b.commit();
          }

          await setDoc(doc(db, 'meta', 'hoursPerWeekSync_v1'), {
            syncedAt: new Date().toISOString(),
            updatedCount: syncOps.length,
          });
        }
      } catch (err) {
        console.error('Data initialization failed:', err);
      }
    };

    initializeData();
  }, [isAdmin]);

 // Real-time listeners
  useEffect(() => {
    const checkAllLoaded = (key) => {
      loadedSnapshots.current.add(key);
      if (['rooms', 'professors', 'subjects', 'sections', 'meta'].every(k => loadedSnapshots.current.has(k))) {
        setLoading(false);
      }
    };

    const unsubRooms = onSnapshot(collection(db, 'rooms'), (snap) => {
      setRooms(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
      checkAllLoaded('rooms');
    });

    const unsubProfs = onSnapshot(collection(db, 'professors'), (snap) => {
      setProfessors(
        snap.docs.map((d) => {
          const data = d.data();
          return {
            ...data,
            ...(data.maxUnits !== undefined && data.maxUnits !== null && data.maxUnits !== ''
              ? { maxUnits: getProfessorMaxUnits(data) }
              : {}),
            id: d.id,
          };
        })
      );
      checkAllLoaded('professors');
    });

    const unsubSubj = onSnapshot(collection(db, 'subjects'), (snap) => {
      setSubjects(
        snap.docs.map((d) => {
          const data = d.data();
          const wholeCredits = getSubjectTotalUnits(data);
          const normalized = {
            ...data,
            credits: wholeCredits,
            ...(data.units !== undefined ? { units: wholeCredits } : {}),
            id: d.id,
          };
          return {
            ...normalized,
            hoursPerWeek: getSubjectWeeklyHours(normalized),
          };
        })
      );
      checkAllLoaded('subjects');
    });

    const unsubSec = onSnapshot(collection(db, 'sections'), (snap) => {
      setSections(
        snap.docs.map((d) => {
          const data = d.data();
          return { ...data, program: normalizeProgram(data.program), id: d.id };
        })
      );
      checkAllLoaded('sections');
    });

    // We removed unsubSched from here so it can be in its own useEffect
    const unsubHist = onSnapshot(collection(db, 'scheduleHistory'), (snap) =>
      setScheduleHistory(
        snap.docs
          .map((d) => ({ ...d.data(), id: d.id }))
          .sort((a, b) => {
            const timeA = a.timestamp?.toMillis ? a.timestamp.toMillis() : (a.timestamp?.seconds ? a.timestamp.seconds * 1000 : new Date(a.timestamp || 0).getTime());
            const timeB = b.timestamp?.toMillis ? b.timestamp.toMillis() : (b.timestamp?.seconds ? b.timestamp.seconds * 1000 : new Date(b.timestamp || 0).getTime());
            return timeB - timeA;
          })
      )
    );

    const unsubDept = onSnapshot(collection(db, 'departments'), (snap) =>
      setDepartments(snap.docs.map((d) => ({ ...d.data(), id: d.id })))
    );

    const unsubCourse = onSnapshot(collection(db, 'courses'), (snap) =>
      setCourses(snap.docs.map((d) => ({ ...d.data(), id: d.id })))
    );

    const unsubMeta = onSnapshot(
      doc(db, 'meta', 'settings'),
      (snap) => {
        if (snap.exists()) {
          const data = snap.data();
          if (data.semesters) setAvailableSemesters(data.semesters);
          if (data.schoolYears) setAvailableSchoolYears(data.schoolYears);
          if (data.publishedTerms) setPublishedTerms(data.publishedTerms);
          if (typeof data.hideUserOfficialDetails === 'boolean') {
            setHideUserOfficialDetails(data.hideUserOfficialDetails);
          }
        }
        checkAllLoaded('meta');
      },
      () => {
        checkAllLoaded('meta');
      }
    );

    return () => {
      unsubRooms();
      unsubProfs();
      unsubSubj();
      unsubSec();
      unsubHist();
      unsubDept();
      unsubCourse();
      unsubMeta();
    };
  }, []);

  // Real-time listener for schedules (filtered by active semester and school year)
  useEffect(() => {
    if (!activeSemester || !activeSchoolYear) return;

    // Filter unpublished schedules for non-admins
    if (isAdmin === false) {
      const termKey = `${activeSemester}_${activeSchoolYear}`;
      if (publishedTerms[termKey] !== true) {
        const timer = setTimeout(() => setSchedules([]), 0);
        return () => clearTimeout(timer);
      }
    }

    const schedulesQuery = query(
      collection(db, 'schedules'),
      where('semester', '==', activeSemester),
      where('schoolYear', '==', activeSchoolYear)
    );

    const unsubSched = onSnapshot(schedulesQuery, (snap) => {
      setSchedules(snap.docs.map((d) => ({ ...d.data(), id: d.id })));
    });

    return () => {
      unsubSched();
    };
  }, [activeSemester, activeSchoolYear, isAdmin, publishedTerms]);

 // Derived data

  /** Schedules filtered to the active semester + school year. */
  const activeSchedules = useMemo(
    () => schedules.filter((s) => s.semester === activeSemester && s.schoolYear === activeSchoolYear),
    [schedules, activeSemester, activeSchoolYear]
  );

 // Lookup maps (O(1) access instead of .find())

  const roomById = useMemo(() => {
    const map = {};
    for (const r of rooms) map[r.id] = r;
    return map;
  }, [rooms]);

  const professorById = useMemo(() => {
    const map = {};
    for (const p of professors) map[p.id] = p;
    return map;
  }, [professors]);

  const subjectById = useMemo(() => {
    const map = {};
    for (const s of subjects) map[s.id] = s;
    return map;
  }, [subjects]);

  const subjectByCode = useMemo(() => {
    const map = {};
    for (const s of subjects) {
      if (s.code) map[String(s.code).trim().toLowerCase()] = s;
    }
    return map;
  }, [subjects]);

  const sectionById = useMemo(() => {
    const map = {};
    for (const s of sections) map[s.id] = s;
    return map;
  }, [sections]);

  const departmentById = useMemo(() => {
    const map = {};
    for (const d of departments) map[d.id] = d;
    return map;
  }, [departments]);

  const courseById = useMemo(() => {
    const map = {};
    for (const c of courses) map[c.id] = c;
    return map;
  }, [courses]);

  /** Schedules enriched with full object references via lookup maps. */
  const enrichedSchedules = useMemo(() => {
    const formatMinutes12h = (mins, withPeriod = true) => {
      const h = Math.floor(mins / 60);
      const m = mins % 60;
      const period = h >= 12 ? 'PM' : 'AM';
      const displayH = h % 12 === 0 ? 12 : h % 12;
      const displayM = m.toString().padStart(2, '0');
      return withPeriod ? `${displayH}:${displayM} ${period}` : `${displayH}:${displayM}`;
    };

    const inferredMode =
      activeSchedules.length > 0 &&
      !activeSchedules.some((s) => (normalizeDay(s.day) || s.day) === 'Friday')
        ? 'fourDay'
        : 'standard';

    const preEnriched = activeSchedules.map((s) => {
      const fullSubject =
        (s.subject?.id && subjectById[s.subject.id]) ||
        (s.subject?.code && subjectByCode[String(s.subject.code).trim().toLowerCase()]) ||
        s.subject;
      const isOneAndHalf = isStandardOneAndHalfHourClass({ ...s, subject: fullSubject });
      const lecLabIntendedHours = fullSubject?.hasLecLab
        ? getLecLabComponentMeta(fullSubject, s.component).hoursPerMeeting
        : null;

      let effectiveHours = isOneAndHalf ? 1.5 : Number(s.hours);
      if (!effectiveHours && fullSubject?.hasLecLab) {
        effectiveHours = lecLabIntendedHours;
      } else if (!effectiveHours) {
        effectiveHours = Number(fullSubject?.hoursPerMeeting) || 1.5;
      }

      // Also normalize customLabel if it is a 1.5h class but elongated beyond 90 mins (e.g. 10:00 - 12:00)
      let enrichedTimeSlot = s.timeSlot;
      if (isOneAndHalf && s.timeSlot?.customLabel) {
        const parts = s.timeSlot.customLabel.split('-');
        if (parts.length === 2) {
          const startM = parseTimeToMinutes(parts[0].trim());
          const endM = parseTimeToMinutes(parts[1].trim());
          if (startM !== null && endM !== null && (endM - startM) > 90) {
            const hasPeriod = /(AM|PM)/i.test(parts[1]);
            enrichedTimeSlot = {
              ...s.timeSlot,
              customLabel: `${parts[0].trim()} - ${formatMinutes12h(startM + 90, hasPeriod)}`
            };
          }
        }
      }

      const profKey = s.professor?.id ?? s.professorId ?? (typeof s.professor === 'string' ? s.professor : null);
      const roomKey = s.room?.id ?? s.roomId ?? (typeof s.room === 'string' ? s.room : null);
      const secKey = s.section?.id ?? s.sectionId ?? (typeof s.section === 'string' ? s.section : null);

      const resolvedProf = (profKey && professorById[profKey]) || s.professor;
      const resolvedRoom = (roomKey && roomById[roomKey]) || s.room;
      const resolvedSection = (secKey && sectionById[secKey]) || s.section;

      const baseItem = {
        ...s,
        hours: effectiveHours,
        timeSlot: enrichedTimeSlot,
        professor: resolvedProf,
        room: resolvedRoom,
        section: resolvedSection,
        subject: fullSubject ? {
          ...fullSubject,
          hoursPerMeeting: isOneAndHalf ? 1.5 : effectiveHours,
        } : fullSubject,
      };

      const itemMode = s.scheduleMode || inferredMode;

      return {
        item: baseItem,
        fullSubject,
        isOneAndHalf,
        lecLabIntendedHours,
        range: getScheduleTimeRange(baseItem, itemMode),
        normDay: normalizeDay(s.day) || s.day,
      };
    });

    // Pure, deterministic upgrade of legacy sub-1-hour split Lec/Lab sessions (e.g. 0.5h created from 1h / 2)
    // grouped by day to avoid O(N^2) full-term scans and sorted by start time + stable ID so order is deterministic.
    const effectiveRanges = preEnriched.map((entry) => entry.range);
    const indicesByDay = new Map();
    const upgradeCandidates = [];

    preEnriched.forEach((entry, idx) => {
      const dayList = indicesByDay.get(entry.normDay);
      if (dayList) {
        dayList.push(idx);
      } else {
        indicesByDay.set(entry.normDay, [idx]);
      }

      const { item, fullSubject, isOneAndHalf, lecLabIntendedHours, range } = entry;
      if (isOneAndHalf || !fullSubject?.hasLecLab || !lecLabIntendedHours || lecLabIntendedHours < 1) {
        return;
      }
      const targetMins = Math.round(lecLabIntendedHours * 60);
      const currentMins = range && range.end > range.start
        ? (range.end - range.start)
        : Math.round((Number(item.hours) || 0) * 60);
      if (currentMins < targetMins && range && range.start > 0) {
        upgradeCandidates.push(idx);
      }
    });

    if (upgradeCandidates.length === 0) {
      return preEnriched.map((entry) => entry.item);
    }

    upgradeCandidates.sort((aIdx, bIdx) => {
      const aStart = effectiveRanges[aIdx]?.start ?? 0;
      const bStart = effectiveRanges[bIdx]?.start ?? 0;
      if (aStart !== bStart) return aStart - bStart;
      return String(preEnriched[aIdx].item.id || '').localeCompare(String(preEnriched[bIdx].item.id || ''));
    });

    const upgradedItemsByIdx = new Map();

    for (const idx of upgradeCandidates) {
      const { item, fullSubject, lecLabIntendedHours, range, normDay } = preEnriched[idx];
      const targetMins = Math.round(lecLabIntendedHours * 60);
      const upgradedStart = range.start;
      const upgradedEnd = upgradedStart + targetMins;

      if (upgradedStart < 420 || upgradedEnd > 1080 || overlapsLunchBreak(upgradedStart, upgradedEnd)) {
        continue;
      }

      const sameDayIndices = indicesByDay.get(normDay) || [];
      const hasCollision = sameDayIndices.some((oIdx) => {
        if (oIdx === idx) return false;
        const otherRange = effectiveRanges[oIdx];
        if (!otherRange || otherRange.end <= otherRange.start) return false;
        const otherItem = preEnriched[oIdx].item;
        const sharesEntity =
          entitiesMatch(item.room, otherItem.room) ||
          entitiesMatch(item.professor, otherItem.professor) ||
          entitiesMatch(item.section, otherItem.section);
        if (!sharesEntity) return false;
        return upgradedStart < otherRange.end && upgradedEnd > otherRange.start;
      });

      if (hasCollision) {
        continue;
      }

      let upgradedTimeSlot = item.timeSlot;
      if (item.timeSlot?.customLabel) {
        const parts = item.timeSlot.customLabel.split('-');
        const startPart = parts[0]?.trim();
        const hasPeriod = parts.length === 2 ? /(AM|PM)/i.test(parts[1]) : true;
        if (startPart) {
          upgradedTimeSlot = {
            ...item.timeSlot,
            customLabel: `${startPart} - ${formatMinutes12h(upgradedEnd, hasPeriod)}`,
          };
        }
      }

      effectiveRanges[idx] = { start: upgradedStart, end: upgradedEnd };
      upgradedItemsByIdx.set(idx, {
        ...item,
        hours: lecLabIntendedHours,
        timeSlot: upgradedTimeSlot,
        subject: fullSubject ? {
          ...fullSubject,
          hoursPerMeeting: lecLabIntendedHours,
        } : fullSubject,
      });
    }

    return preEnriched.map((entry, idx) => upgradedItemsByIdx.get(idx) || entry.item);
  }, [activeSchedules, professorById, roomById, sectionById, subjectById, subjectByCode]);

  return {
    loading,
    // Core collections
    rooms,
    professors,
    subjects,
    sections,
    schedules,
    activeSchedules,
    enrichedSchedules,
    scheduleHistory,
    departments,
    courses,

    // Term settings
    availableSemesters,
    availableSchoolYears,
    publishedTerms,
    setPublishedTerms,
    hideUserOfficialDetails,

    // Lookup maps
    roomById,
    professorById,
    subjectById,
    sectionById,
    departmentById,
    courseById,
  };
}

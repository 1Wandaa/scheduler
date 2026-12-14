/**
 * scheduleAI.js - Gemini AI helpers for scheduling optimization
 *
 * Uses Firebase AI Logic (Gemini 2.5 Flash) already configured in the project
 * to improve scheduling accuracy through:
 *   1. Smart professor-subject matching (pre-processing) - ranks within GA-feasible pool
 *   2. Intelligent failure analysis with concrete prescriptions (post-processing)
 */

import { generativeModel } from '../config/firebase';
import { SchemaType } from 'firebase/ai';
import { DAYS, TIME_SLOTS } from '../config/constants';
import {
  getEligibleProfessors,
  applyAIRanking,
  getOccupiedSlots,
  getProfessorMaxUnits,
  getSubjectTotalUnits,
  computeProfessorWorkloadUnits,
} from './scheduleUtils';

/**
 * Build eligible professor pools per subject (union across all sections needing that subject).
 * Returns { subjectId: [professor, ...] }
 */
export function buildEligibleProfessorPools(professors, subjects, sections) {
  const pools = {};
  const subjectById = Object.fromEntries(subjects.map(s => [s.id, s]));
  const subjectByCode = Object.fromEntries(subjects.map(s => [s.code, s]));

  for (const sec of (sections || [])) {
    for (const subRef of (sec.subjects || [])) {
      const subject = subjectById[subRef] || subjectByCode[subRef];
      if (!subject) continue;

      const eligible = getEligibleProfessors(professors, subject, sec);
      if (!pools[subject.id]) pools[subject.id] = new Map();
      for (const p of eligible) pools[subject.id].set(p.id, p);
    }
  }

  const result = {};
  for (const [subId, profMap] of Object.entries(pools)) {
    result[subId] = [...profMap.values()];
  }
  return result;
}

const AI_TIMEOUT_MS = 10000;

function withTimeoutAndAbort(promise, timeoutMs = AI_TIMEOUT_MS, signal = null) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Aborted'));
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error(`AI request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    const onAbort = () => {
      cleanup();
      reject(new Error('Aborted'));
    };

    const cleanup = () => {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    };

    if (signal) signal.addEventListener('abort', onAbort, { once: true });

    promise.then(
      (val) => {
        cleanup();
        resolve(val);
      },
      (err) => {
        cleanup();
        reject(err);
      }
    );
  });
}

/**
 * Ask Gemini to semantically rank which professors are the best fit for each
 * subject. AI output is post-filtered to only include GA-feasible professors.
 *
 * @returns {Object|null} Map of subjectId → ranked array of professorIds, or null on failure
 */
export async function suggestProfessorMatches(professors, subjects, sections, scheduled = [], options = {}) {
  if (!professors?.length || !subjects?.length) return null;

  try {
    const eligiblePools = buildEligibleProfessorPools(professors, subjects, sections);

    // Professor workload from existing schedules
    const profLoad = {};
    for (const p of (professors || [])) {
      const pScheds = (scheduled || []).filter(s => String(s.professor?.id) === String(p.id));
      profLoad[p.id] = computeProfessorWorkloadUnits(pScheds);
    }

    const sectionNameById = Object.fromEntries((sections || []).map(s => [s.id, s.name]));

    const profSummary = professors.map(p => {
      const specs = (p.specialization || []).map(specRef => {
        const sub = subjects.find(s => s.id === specRef || s.code === specRef);
        return sub ? `${sub.code} [${sub.id}]` : specRef;
      });
      const assignedSecNames = (p.assignedSections || [])
        .map(id => sectionNameById[id] || id)
        .join(', ') || 'any section';
      const max = getProfessorMaxUnits(p);
      const used = Math.round(profLoad[p.id] || 0);
      return `- Prof "${p.name}" [ID:${p.id}] dept:${p.department || '?'}, workload:${used}/${max} units, assigned sections: [${assignedSecNames}], specializations: [${specs.join(', ')}]`;
    }).join('\n');

    const subSummary = subjects.map(s =>
      `- "${s.code}: ${s.name}" [ID:${s.id}] dept:${(s.departments || []).join(',') || s.department || '?'}, ${getSubjectTotalUnits(s)} units, ${s.hoursPerMeeting || 1.5}hr/meeting, lab:${s.requiredLab ? 'yes' : 'no'}`
    ).join('\n');

    const sectionContext = (sections || []).map(sec => {
      const subRefs = (sec.subjects || []).map(ref => {
        const sub = subjects.find(s => s.id === ref || s.code === ref);
        return sub ? `${sub.code} [${sub.id}]` : ref;
      });
      return `- Section "${sec.name}" [ID:${sec.id}]: subjects [${subRefs.join(', ')}]`;
    }).join('\n');

    const eligibleSummary = Object.entries(eligiblePools).map(([subId, pool]) => {
      const sub = subjects.find(s => s.id === subId);
      const ids = pool.map(p => p.id).join(', ');
      return `- ${sub?.code || subId} [${subId}]: eligible professor IDs only: [${ids}]`;
    }).join('\n');

    const neededSubjectIds = Object.keys(eligiblePools);

    const prompt = `You are a university scheduling assistant. Rank professors for each subject to guide a heuristic auto-scheduler.

SCHEDULER CONSTRAINTS (you must respect these):
1. Only professors listed in the ELIGIBLE POOLS below may be ranked for each subject — never suggest IDs outside that pool.
2. A professor with assigned sections can ONLY teach those sections for that subject.
3. One professor must teach ALL meetings of a subject for a given section (no mixed assignments).
4. Meeting days should pair Mon↔Wed or Tue↔Thu when a subject meets twice per week.
5. All meetings of the same subject+section share the same room and time slot on different days.
6. Lab subjects (lab:yes) require rooms with computers.
7. Prefer professors with more remaining workload capacity.

RANKING RULES:
1. STRONG match: subject appears in professor's specialization list.
2. GOOD match: semantically related specialization in the same department.
3. WEAK match: same department, limited relevance — rank last within the eligible pool.
4. Only rank professors from the eligible pool for each subject.
5. Return subjectId using the exact ID from the subject list (e.g. "S01"), not the code.

ELIGIBLE POOLS (hard constraint — only these IDs are valid per subject):
${eligibleSummary || '(none)'}

SECTIONS NEEDING SCHEDULING:
${sectionContext || '(none)'}

PROFESSORS:
${profSummary}

SUBJECTS:
${subSummary}

Only include these subject IDs: [${neededSubjectIds.join(', ')}]
Rank professor IDs from best fit to worst fit within each subject's eligible pool.`;

    const result = await withTimeoutAndAbort(
      generativeModel.generateContent({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 2048,
          responseMimeType: 'application/json',
          responseSchema: {
            type: SchemaType.ARRAY,
            items: {
              type: SchemaType.OBJECT,
              properties: {
                subjectId: { type: SchemaType.STRING },
                professorIds: { type: SchemaType.ARRAY, items: { type: SchemaType.STRING } }
              },
              required: ["subjectId", "professorIds"]
            }
          }
        },
      }),
      AI_TIMEOUT_MS,
      options?.signal
    );

    const parsedArray = JSON.parse(result.response.text());
    const validProfIds = new Set(professors.map(p => p.id));
    const cleaned = {};

    for (const item of parsedArray) {
      if (!item?.subjectId || !Array.isArray(item.professorIds)) continue;
      if (!eligiblePools[item.subjectId]) continue;

      const aiRanked = item.professorIds.filter(pid => validProfIds.has(pid));
      const ranked = applyAIRanking(eligiblePools[item.subjectId], aiRanked);
      if (ranked.length > 0) {
        cleaned[item.subjectId] = ranked.map(p => p.id);
      }
    }

    // Ensure every eligible subject has at least its base pool (AI may have omitted some)
    for (const [subId, pool] of Object.entries(eligiblePools)) {
      if (!cleaned[subId] && pool.length > 0) {
        cleaned[subId] = pool.map(p => p.id);
      }
    }

    console.log('[AI] Professor matching complete:', Object.keys(cleaned).length, 'subjects mapped');
    return Object.keys(cleaned).length > 0 ? cleaned : null;
  } catch (error) {
    console.warn('[AI] Professor matching failed, falling back to default:', error.message);
    return null;
  }
}

/**
 * AI Pass 4: Resolve Unscheduled Classes by relaxing constraints.
 * Allows small workload overrides (+3 max units) and restricts to Dept/Shared rooms.
 */
export async function resolveUnscheduledClasses(unscheduledGroups, context, _constraints, options = {}) {
  if (!unscheduledGroups?.length) return [];
  // Cap AI batch size so prompt and response complete quickly within token & timeout limits
  const cappedGroups = unscheduledGroups.slice(0, 15);
  // eslint-disable-next-line no-unused-vars
  const { professors, rooms, activeSchedules, subjects, sections } = context;

  const profLoad = {};
  for (const p of (professors || [])) {
    const pScheds = (activeSchedules || []).filter(s => String(s.professor?.id) === String(p.id));
    profLoad[p.id] = computeProfessorWorkloadUnits(pScheds);
  }

  const roomOccupancy = {};
  for (const s of (activeSchedules || [])) {
    if (s.room?.id) {
      if (!roomOccupancy[s.room.id]) roomOccupancy[s.room.id] = {};
      const slots = getOccupiedSlots(s);
      for (const slot of slots) {
        if (!roomOccupancy[s.room.id][slot.day]) roomOccupancy[s.room.id][slot.day] = [];
        roomOccupancy[s.room.id][slot.day].push(slot.timeSlotId);
      }
    }
  }

  const profOccupancy = {};
  for (const s of (activeSchedules || [])) {
    if (s.professor?.id) {
      if (!profOccupancy[s.professor.id]) profOccupancy[s.professor.id] = {};
      const slots = getOccupiedSlots(s);
      for (const slot of slots) {
        if (!profOccupancy[s.professor.id][slot.day]) profOccupancy[s.professor.id][slot.day] = [];
        profOccupancy[s.professor.id][slot.day].push(slot.timeSlotId);
      }
    }
  }

  const groupContexts = cappedGroups.map((g, idx) => {
    const { subject, section, count } = g;
    const eligibleProfs = _constraints?.fixedProfessor
      ? [_constraints.fixedProfessor]
      : getEligibleProfessors(professors, subject, section);
    const courseUnits = getSubjectTotalUnits(subject);
    const availableProfs = eligibleProfs.filter(p => {
      const pScheds = (activeSchedules || []).filter(s => String(s.professor?.id) === String(p.id));
      const projected = computeProfessorWorkloadUnits([
        ...pScheds,
        { subject, section, component: g.component }
      ]);
      const max = getProfessorMaxUnits(p);
      return projected <= max;
    });

    return `- Group ${idx}: Subject "${subject.code}" (${subject.id})${g.component ? ` [${g.component}]` : ''}, Section "${section?.name || 'Any'}" (${section?.id || 'none'}), Meetings Needed: ${count} (${courseUnits} course units), Duration: ${g.targetDuration || subject.hoursPerMeeting || 1.5}hr. Eligible Profs within max units: [${availableProfs.map(p => p.id).join(', ')}]`;
  }).join('\n');

  const profSummary = professors.map(p => {
    const max = getProfessorMaxUnits(p);
    const used = Math.round(profLoad[p.id] || 0);
    return `- Prof "${p.name}" [${p.id}]: Load: ${used}/${max} units. Occupied: ${JSON.stringify(profOccupancy[p.id] || {})}`;
  }).join('\n');

  const roomSummary = rooms.map(r => {
    const dept = r.department || 'SHARED';
    return `- Room "${r.name}" [${r.id}]: Dept: ${dept}, Lab: ${r.hasComputers ? 'yes' : 'no'}, Occupied: ${JSON.stringify(roomOccupancy[r.id] || {})}`;
  }).join('\n');

  const timeSlotsSummary = TIME_SLOTS.map((t, idx) => `- ${t.id}: ${t.label} (Index ${idx})`).join('\n');

  const prompt = `You are an AI Scheduling Assistant. Your task is to resolve unscheduled classes while strictly respecting faculty teaching load limits.

RULES FOR RESOLVING CONFLICTS:
1. No Double Booking: A room or professor CANNOT be booked for two classes at the same time. Check their Occupied slots carefully!
2. Respect Professor Max Units: You MUST NOT assign a professor if adding the class would exceed their max unit limit. Only choose from each group's "Eligible Profs within max units".
3. Allowed Rooms: You MUST use rooms that are either "SHARED" or belong to the section's department. Do NOT use rooms from completely unrelated departments unless it's a "SHARED" room.
4. Meeting Count & Friday Overflow: If a group needs "Meetings Needed: 2", prefer Monday↔Wednesday or Tuesday↔Thursday partner days when available; if Monday–Thursday partner days are full, schedule overflow sessions on Friday (e.g. Wednesday↔Friday, Tuesday↔Friday, Monday↔Friday, or Friday slots).
5. Provide a 'prescriptionNote' for each entry explaining how the placement was resolved (e.g. "Placed in SHARED room to avoid conflict" or "Used Friday overflow slot").
6. LUNCH BREAK (11:30 AM - 12:30 PM): No class may be scheduled during 11:30 AM to 12:30 PM. A class MUST NOT start at a time slot where its duration would extend past 11:30 AM. Time slot id 10 (11:30-12:00) and id 19 (12:00-12:30) are lunch break slots and MUST NEVER be used. Classes in the morning must end by 11:30 AM (e.g. 10:00-11:30) or start at 12:30 PM (time slot id 11) or later in the afternoon. Do NOT use any time slot that would cause the class to span across or occupy the lunch break.
7. OPERATING HOURS (7:00 AM - 6:00 PM) & MORNING PRIORITY: Prefer morning (7:00 AM - 11:30 AM) and regular afternoon (12:30 PM - 5:00 PM) slots. Treat 5:00 PM - 6:00 PM (time slot id 21/22) strictly as a last resort when no earlier slot is free. NEVER place a 1-hour class or a single-subject professor on Friday 5:00 PM - 6:00 PM when any morning or regular daytime slot is available without conflict.
8. PE SUBJECTS: Physical Education (PE) subjects (subject code starting with "PE") MUST NOT be scheduled in the first period (7:00 AM / 7:30 AM, time slot id 1 or 2).

AVAILABLE TIME SLOTS:
${timeSlotsSummary}

PROFESSORS (Current State):
${profSummary}

ROOMS (Current State):
${roomSummary}

UNSCHEDULED GROUPS TO RESOLVE:
${groupContexts}

Provide your response in JSON matching this schema:
[
  {
    "groupIndex": <number>,
    "day": <"Monday"|"Tuesday"|"Wednesday"|"Thursday"|"Friday">,
    "timeSlotId": <number>,
    "roomId": <string>,
    "professorId": <string>,
    "prescriptionNote": <string>
  }
]
Only provide valid, non-overlapping placements. If a group cannot be placed even with relaxed rules, omit it.`;

  try {
    const result = await withTimeoutAndAbort(
      generativeModel.generateContent({
        contents: [{ role: 'user', parts: [{ text: prompt }] }],
        generationConfig: {
          temperature: 0.1,
          maxOutputTokens: 2048,
          responseMimeType: 'application/json',
          responseSchema: {
            type: SchemaType.ARRAY,
            items: {
              type: SchemaType.OBJECT,
              properties: {
                groupIndex: { type: SchemaType.NUMBER },
                day: { type: SchemaType.STRING },
                timeSlotId: { type: SchemaType.NUMBER },
                roomId: { type: SchemaType.STRING },
                professorId: { type: SchemaType.STRING },
                prescriptionNote: { type: SchemaType.STRING },
              },
              required: ["groupIndex", "day", "timeSlotId", "roomId", "professorId", "prescriptionNote"]
            }
          }
        },
      }),
      AI_TIMEOUT_MS,
      options?.signal
    );

    return JSON.parse(result.response.text());
  } catch (error) {
    console.error('[AI Conflict Resolution] Failed:', error);
    return [];
  }
}


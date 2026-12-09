import React, { useState, useMemo } from 'react';
import { DEPARTMENTS, getDeptColor, PROGRAM_DEPARTMENTS } from '../../config/constants';
import { getSubjectDepts } from '../SubjectTable/SubjectTable';
import AutocompleteMultiSelect from '../AutocompleteMultiSelect/AutocompleteMultiSelect';
import { getSubjectTotalUnits } from '../../utils/scheduleUtils';

/**
 * Normalizes program name or department code to standard department code.
 */
function resolveDeptCode(val) {
  if (!val) return null;
  const trimmed = String(val).trim();
  if (PROGRAM_DEPARTMENTS[trimmed]) return PROGRAM_DEPARTMENTS[trimmed];
  const upper = trimmed.toUpperCase();
  if (Object.values(PROGRAM_DEPARTMENTS).includes(upper)) return upper;
  if (DEPARTMENTS.includes(upper)) return upper;
  if (upper.includes('COMPUTER') || upper.includes('BSCS')) return 'BSCS';
  if (upper.includes('FOOD') || upper.includes('BSFT')) return 'BSFT';
  if (upper.includes('OFFICE') || upper.includes('BSOA')) return 'BSOA';
  if (upper.includes('ENGLISH') || upper.includes('BAEL')) return 'BAEL';
  return upper;
}

const SubjectSelector = ({ 
  subjects, 
  activeSemester, 
  selectedSubjects = [], 
  onToggleSubject, 
  label = "Enrolled Subjects",
  recommendedDepartment = null,
  onQuickAdd = null
}) => {
  const [subjectSearchQuery, setSubjectSearchQuery] = useState('');
  const [subjectModalFilter, setSubjectModalFilter] = useState('All');
  const [showSelectedList, setShowSelectedList] = useState(true);

  const targetDept = useMemo(() => resolveDeptCode(recommendedDepartment), [recommendedDepartment]);

  // Compute subjects annotated with recommendation status
  const annotatedSubjects = useMemo(() => {
    return subjects.map(sub => {
      const depts = getSubjectDepts(sub);
      const isDeptMatch = targetDept ? depts.includes(targetDept) : false;
      const isMinorMatch = sub.category === 'Minor';
      
      const isRecommended = Boolean(targetDept && (isDeptMatch || isMinorMatch));
      let recommendationReason = '';
      if (isDeptMatch) recommendationReason = `${targetDept} Curriculum`;
      else if (isMinorMatch) recommendationReason = 'General Education';

      return {
        ...sub,
        isRecommended,
        recommendationReason
      };
    });
  }, [subjects, targetDept]);

  // Filter subjects based on active semester and department/year filters
  const filteredOptions = useMemo(() => {
    let filtered = annotatedSubjects;
    
    // 1. Filter by semester
    if (activeSemester) {
      filtered = filtered.filter(sub => !sub.semester || sub.semester === 'Both' || sub.semester === activeSemester);
    }

    // 2. Filter by category or department
    if (subjectModalFilter === 'Recommended') {
      filtered = filtered.filter(s => s.isRecommended);
    } else if (subjectModalFilter === 'Minor') {
      filtered = filtered.filter(s => s.category === 'Minor');
    } else if (subjectModalFilter !== 'All') {
      filtered = filtered.filter(s => {
        const depts = getSubjectDepts(s);
        return depts.includes(subjectModalFilter);
      });
    }

    // 3. Filter by search text
    if (subjectSearchQuery.trim() !== '') {
      const q = subjectSearchQuery.toLowerCase();
      filtered = filtered.filter(s => 
        (s.code || '').toLowerCase().includes(q) || 
        (s.name || '').toLowerCase().includes(q)
      );
    }

    // 4. Sort: Recommended subjects first, then by code
    return filtered.sort((a, b) => {
      if (a.isRecommended !== b.isRecommended) {
        return a.isRecommended ? -1 : 1;
      }
      const codeA = (a.code || '').replace(/\s+/g, '').toUpperCase();
      const codeB = (b.code || '').replace(/\s+/g, '').toUpperCase();
      return codeA.localeCompare(codeB, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [annotatedSubjects, subjectSearchQuery, subjectModalFilter, activeSemester]);

  // Recommended subjects for this context
  const recommendedList = useMemo(() => {
    return annotatedSubjects.filter(s => s.isRecommended && (!activeSemester || !s.semester || s.semester === 'Both' || s.semester === activeSemester));
  }, [annotatedSubjects, activeSemester]);

  // Map selected subjects to full subject objects (including unmatched/legacy IDs)
  const selectedSubjectObjects = useMemo(() => {
    return selectedSubjects.map(subRef => {
      const found = subjects.find(s => 
        String(s.id).toLowerCase() === String(subRef).toLowerCase() || 
        String(s.code).toLowerCase() === String(subRef).toLowerCase() || 
        String(s.name).toLowerCase() === String(subRef).toLowerCase()
      );
      if (found) return found;
      return {
        id: subRef,
        code: subRef,
        name: 'Legacy / Unmatched ID',
        isOrphan: true,
        credits: 3
      };
    });
  }, [subjects, selectedSubjects]);

  // Calculate total units of selected subjects
  const selectedDetails = useMemo(() => {
    const totalCredits = selectedSubjectObjects.reduce((sum, s) => sum + getSubjectTotalUnits(s), 0);
    return { count: selectedSubjectObjects.length, totalCredits: Math.round(totalCredits) };
  }, [selectedSubjectObjects]);

  // Check if all recommended are selected
  const allRecommendedSelected = useMemo(() => {
    if (recommendedList.length === 0) return false;
    return recommendedList.every(s => selectedSubjects.includes(s.id) || selectedSubjects.includes(s.code));
  }, [recommendedList, selectedSubjects]);

  // Batch Select All Recommended
  const handleSelectAllRecommended = () => {
    const recIds = recommendedList.map(s => s.id);
    onToggleSubject(recIds);
  };

  // Batch Select Visible Filtered
  const handleBatchSelect = (items) => {
    const ids = items.map(s => s.id);
    onToggleSubject(ids);
  };

  // Batch Deselect Visible
  const handleBatchDeselect = (items) => {
    const idsToRemove = items.map(s => s.id || s.code);
    onToggleSubject(idsToRemove);
  };

  // Clear All
  const handleClearAll = () => {
    onToggleSubject('CLEAR_ALL');
  };

  const renderChip = (sub, onRemove) => {
    const isMinor = sub.category === 'Minor';
    const depts = getSubjectDepts(sub);
    const color = isMinor ? 'var(--warning, #f59e0b)' : (depts.length > 0 ? getDeptColor(depts[0]) : 'var(--text-muted)');
    
    return (
      <div style={{ 
        display: 'flex', alignItems: 'center', gap: '6px', 
        padding: '4px 10px', borderRadius: '16px', 
        background: `${color}15`, border: `1px solid ${color}40`,
        fontSize: '0.8rem', fontWeight: '600', color: color 
      }}>
        <span>{sub.code}</span>
        {sub.yearLevel && (
          <span style={{ fontSize: '0.7rem', opacity: 0.8 }}>Y{sub.yearLevel}</span>
        )}
        <button 
          type="button" 
          onClick={(e) => { e.stopPropagation(); onRemove(); }}
          style={{ background: 'none', border: 'none', color: 'inherit', cursor: 'pointer', padding: 0, display: 'flex', alignItems: 'center', opacity: 0.7, marginLeft: '2px' }}
        >
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
        </button>
      </div>
    );
  };

  const renderOption = (sub) => {
    const codeVal = sub.code || sub.courseCode || sub.subjectCode;
    const nameVal = sub.name || sub.title;
    const hasDistinctCode = codeVal && nameVal && String(codeVal).trim().toLowerCase() !== String(nameVal).trim().toLowerCase();

    return (
      <div style={{ display: 'flex', alignItems: 'center', gap: '10px', width: '100%', minWidth: 0 }}>
        {hasDistinctCode ? (
          <>
            <span style={{ fontWeight: '700', color: 'var(--accent-dark)', minWidth: '75px', fontSize: '0.82rem', flexShrink: 0 }}>{codeVal}</span>
            <span style={{ flex: 1, minWidth: 0, color: 'var(--text-main)', fontSize: '0.82rem', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={nameVal}>{nameVal}</span>
          </>
        ) : (
          <span style={{ flex: 1, minWidth: 0, color: 'var(--text-main)', fontSize: '0.82rem', fontWeight: '600', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={nameVal || codeVal || sub.id}>
            {nameVal || codeVal || sub.id}
          </span>
        )}
        
        {sub.yearLevel && (
          <span style={{ fontSize: '0.68rem', padding: '1px 6px', borderRadius: '4px', background: 'var(--bg-main)', color: 'var(--text-muted)', border: '1px solid var(--border-color)', fontWeight: '600', flexShrink: 0 }}>
            Year {sub.yearLevel}
          </span>
        )}

        {sub.isRecommended && (
          <span style={{ 
            fontSize: '0.68rem', 
            padding: '2px 8px', 
            borderRadius: '10px', 
            background: 'rgba(16, 185, 129, 0.15)', 
            color: '#059669', 
            fontWeight: '700', 
            border: '1px solid rgba(16, 185, 129, 0.35)',
            display: 'inline-flex',
            alignItems: 'center',
            gap: '3px',
            flexShrink: 0
          }}>
            ✨ Recommended
          </span>
        )}

        <span style={{ fontSize: '0.70rem', padding: '1px 6px', borderRadius: '4px', background: 'rgba(86, 69, 238, 0.08)', color: 'var(--accent-primary)', fontWeight: '700', flexShrink: 0 }}>
          {getSubjectTotalUnits(sub)}u
        </span>
      </div>
    );
  };

  return (
    <div className="form-group" style={{ marginBottom: '22px' }}>
      {/* Header Bar with Interactive Selected Count & Quick Actions */}
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '10px', flexWrap: 'wrap', gap: '8px' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <label className="form-label" style={{ marginBottom: 0 }}>{label}</label>
          <button
            type="button"
            onClick={() => setShowSelectedList(!showSelectedList)}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '6px',
              fontSize: '0.76rem',
              color: 'var(--accent-primary, #5645ee)',
              fontWeight: '700',
              background: 'rgba(86, 69, 238, 0.1)',
              border: '1px solid rgba(86, 69, 238, 0.25)',
              padding: '3px 10px',
              borderRadius: '14px',
              cursor: 'pointer',
              transition: 'all 0.15s ease'
            }}
            title="Click to view/collapse the list of selected subjects"
          >
            <span>📋 {selectedDetails.count} selected ({selectedDetails.totalCredits} units)</span>
            <span style={{ fontSize: '0.7rem', opacity: 0.85 }}>{showSelectedList ? '▲ Hide' : '▼ View'}</span>
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '6px', flexWrap: 'wrap' }}>
          {/* ⚡ One-Click Select All Recommended Button */}
          {recommendedList.length > 0 && (
            <button
              type="button"
              onClick={handleSelectAllRecommended}
              disabled={allRecommendedSelected}
              style={{
                background: allRecommendedSelected ? 'rgba(16, 185, 129, 0.15)' : 'linear-gradient(135deg, #10b981, #059669)',
                color: allRecommendedSelected ? '#059669' : '#ffffff',
                border: allRecommendedSelected ? '1px solid rgba(16, 185, 129, 0.4)' : 'none',
                borderRadius: '6px',
                padding: '4px 10px',
                fontSize: '0.76rem',
                fontWeight: '700',
                cursor: allRecommendedSelected ? 'default' : 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '4px',
                boxShadow: allRecommendedSelected ? 'none' : '0 2px 6px rgba(16, 185, 129, 0.3)'
              }}
              title={allRecommendedSelected ? "All recommended subjects are enrolled" : "Enroll all recommended subjects with 1-click"}
            >
              {allRecommendedSelected ? '✓ All Recommended Enrolled' : `⚡ Select All Recommended (${recommendedList.length})`}
            </button>
          )}

          {/* Clear All Button */}
          {selectedSubjects.length > 0 && (
            <button
              type="button"
              onClick={handleClearAll}
              style={{
                background: 'rgba(239, 68, 68, 0.08)',
                color: '#dc2626',
                border: '1px solid rgba(239, 68, 68, 0.25)',
                borderRadius: '6px',
                padding: '4px 8px',
                fontSize: '0.74rem',
                fontWeight: '600',
                cursor: 'pointer'
              }}
            >
              Clear All
            </button>
          )}

          {/* Quick Add Subject */}
          {onQuickAdd && (
            <button
              type="button"
              onClick={onQuickAdd}
              style={{
                background: 'rgba(86, 69, 238, 0.1)',
                border: '1px solid rgba(86, 69, 238, 0.3)',
                color: 'var(--accent-primary, #5645ee)',
                borderRadius: '6px',
                padding: '4px 8px',
                fontSize: '0.74rem',
                fontWeight: '600',
                cursor: 'pointer',
                display: 'inline-flex',
                alignItems: 'center',
                gap: '3px'
              }}
            >
              + Quick Add
            </button>
          )}
        </div>
      </div>

      {/* UPPER ENROLLED SUBJECTS LIST / TRAY */}
      {showSelectedList && selectedSubjectObjects.length > 0 && (
        <div style={{
          background: 'var(--bg-main, #f8fafc)',
          border: '1px solid var(--border-color, #e2e8f0)',
          borderRadius: '10px',
          padding: '12px 14px',
          marginBottom: '14px',
          display: 'flex',
          flexDirection: 'column',
          gap: '10px',
          boxShadow: 'inset 0 1px 3px rgba(0, 0, 0, 0.02)'
        }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '8px' }}>
            <span style={{ fontSize: '0.76rem', fontWeight: '700', color: 'var(--text-muted, #64748b)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>
              Currently Enrolled Subjects ({selectedSubjectObjects.length}):
            </span>
            <span style={{ fontSize: '0.72rem', color: 'var(--text-muted, #64748b)' }}>
              Click <strong>×</strong> to remove any subject
            </span>
          </div>

          <div style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(210px, 1fr))',
            gap: '8px',
            maxHeight: '230px',
            overflowY: 'auto',
            paddingRight: '4px'
          }}>
            {selectedSubjectObjects.map((sub, idx) => {
              const isOrphan = Boolean(sub.isOrphan);
              return (
                <div
                  key={sub.id || idx}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'space-between',
                    padding: '8px 10px',
                    borderRadius: '8px',
                    background: isOrphan ? 'rgba(239, 68, 68, 0.08)' : 'var(--bg-surface, #ffffff)',
                    border: isOrphan ? '1px solid rgba(239, 68, 68, 0.35)' : '1px solid var(--border-color, #e2e8f0)',
                    gap: '8px',
                    boxShadow: '0 1px 2px rgba(0, 0, 0, 0.02)'
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', overflow: 'hidden' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '5px' }}>
                      <strong style={{ fontSize: '0.82rem', color: isOrphan ? '#dc2626' : 'var(--accent-dark, #0f172a)' }}>
                        {isOrphan ? `⚠️ ${sub.code}` : sub.code}
                      </strong>
                      {sub.credits !== undefined && (
                        <span style={{ fontSize: '0.68rem', padding: '1px 5px', borderRadius: '4px', background: 'rgba(86, 69, 238, 0.08)', color: 'var(--accent-primary, #5645ee)', fontWeight: '600' }}>
                          {getSubjectTotalUnits(sub)}u
                        </span>
                      )}
                      {sub.requiredLab && (
                        <span style={{ fontSize: '0.65rem', padding: '1px 4px', borderRadius: '4px', background: 'rgba(16, 185, 129, 0.1)', color: '#059669', fontWeight: '700' }}>
                          LAB
                        </span>
                      )}
                    </div>
                    <span style={{ fontSize: '0.72rem', color: 'var(--text-muted, #64748b)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }} title={sub.name}>
                      {sub.name}
                    </span>
                  </div>

                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onToggleSubject(sub);
                    }}
                    style={{
                      background: 'none',
                      border: 'none',
                      color: isOrphan ? '#dc2626' : 'var(--text-muted, #94a3b8)',
                      cursor: 'pointer',
                      padding: '4px',
                      borderRadius: '4px',
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0
                    }}
                    title={`Remove ${sub.code}`}
                    onMouseEnter={(e) => e.currentTarget.style.color = '#dc2626'}
                    onMouseLeave={(e) => e.currentTarget.style.color = isOrphan ? '#dc2626' : 'var(--text-muted, #94a3b8)'}
                  >
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Quick Filter Pills (Recommended, Department) */}
      <div style={{ display: 'flex', gap: '6px', flexWrap: 'wrap', marginBottom: '10px' }}>
        {targetDept && (
          <button
            onClick={() => setSubjectModalFilter('Recommended')}
            type="button"
            style={{
              padding: '3px 10px',
              borderRadius: '16px',
              border: subjectModalFilter === 'Recommended' ? '1.5px solid #10b981' : '1px solid rgba(16, 185, 129, 0.3)',
              background: subjectModalFilter === 'Recommended' ? '#10b981' : 'rgba(16, 185, 129, 0.08)',
              color: subjectModalFilter === 'Recommended' ? '#fff' : '#059669',
              cursor: 'pointer',
              fontSize: '0.74rem',
              fontWeight: '700',
              display: 'flex',
              alignItems: 'center',
              gap: '4px'
            }}
          >
            ✨ Recommended ({recommendedList.length})
          </button>
        )}

        <button
          onClick={() => setSubjectModalFilter('All')}
          type="button"
          style={{
            padding: '3px 10px',
            borderRadius: '16px',
            border: subjectModalFilter === 'All' ? '1.5px solid var(--accent-primary)' : '1px solid var(--border-color)',
            background: subjectModalFilter === 'All' ? 'var(--accent-primary)' : 'transparent',
            color: subjectModalFilter === 'All' ? '#fff' : 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: '0.74rem',
            fontWeight: '600',
          }}
        >
          All
        </button>

        <button
          onClick={() => setSubjectModalFilter('Minor')}
          type="button"
          style={{
            padding: '3px 10px',
            borderRadius: '16px',
            border: subjectModalFilter === 'Minor' ? '1.5px solid #f59e0b' : '1px solid var(--border-color)',
            background: subjectModalFilter === 'Minor' ? '#f59e0b' : 'transparent',
            color: subjectModalFilter === 'Minor' ? '#fff' : 'var(--text-muted)',
            cursor: 'pointer',
            fontSize: '0.74rem',
            fontWeight: '600',
          }}
        >
          Gen Ed / Minor
        </button>
      </div>

      <AutocompleteMultiSelect
        inputId="subject-autocomplete"
        allOptions={annotatedSubjects}
        options={filteredOptions}
        selectedIds={selectedSubjects}
        onToggle={(sub) => onToggleSubject(sub)}
        onBatchSelect={handleBatchSelect}
        onBatchDeselect={handleBatchDeselect}
        placeholder="Search subject code or title... (Use ↑↓ arrows and Enter)"
        searchQuery={subjectSearchQuery}
        setSearchQuery={setSubjectSearchQuery}
        renderChip={renderChip}
        renderOption={renderOption}
        noOptionsMessage={
          subjects.length === 0 
            ? "No subjects available. Add subjects first." 
            : "No subjects match your search."
        }
      />
    </div>
  );
};

export default SubjectSelector;

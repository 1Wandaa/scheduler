/**
 * ExportOptions.jsx
 * Export toolbar for academic schedules supporting ISO 9001:2015 and Ordinary Grid formats.
 *
 * LAYOUT REFERENCES & STANDARDS:
 * - Official reference templates and quality specifications are located in: /references/
 *   ├── /references/class-schedule-iso/     (INS-CLS-08, Portrait/Landscape Letter)
 *   ├── /references/faculty-workload-iso/   (INS F22, Portrait Letter)
 *   └── /references/room-utilization-iso/   (Institutional Room Util, Portrait Letter)
 *
 * Supported ISO export modes:
 * 1. Word Document (.doc) -> Standard MSO Envelope HTML/VML (via scheduleExportUtils)
 * 2. Save Image (.png)   -> High-DPI canvas capture (via html2canvas)
 * 3. Print Document      -> Direct 1-page fit print iframe
 */

import React, { useState, useEffect } from 'react';
import { toast } from 'sonner';
import { logActivity, LOG_ACTIONS } from '../../../utils/activityLogger';
import { exportIsoToWord, exportRoomUtilizationToWord, exportFacultyWorkloadToWord } from '../../../utils/scheduleExportUtils';

/**
 * Shared CSS builder for the ISO 9001:2015 header table (used by Save Image and Print Document)
 * so header typography (8pt small / 12pt large) and logo sizing have a single source of truth.
 */
function buildIsoHeaderCss({ important = false } = {}) {
    const imp = important ? ' !important' : '';
    return `
        .iso-header-table {
            width: 100%${imp};
            border-collapse: collapse${imp};
            margin-bottom: 6px${imp};
            font-size: 8pt${imp};
            font-family: "Times New Roman", Times, serif${imp};
            color: #000${imp};
            ${important ? 'page-break-inside: avoid !important; break-inside: avoid !important;' : ''}
        }
        .iso-header-table td, .iso-header-table th {
            border: 1px solid #000${imp};
            padding: 3px 6px${imp};
            text-align: left${imp};
        }
        .iso-header-table td.logo-cell {
            width: 12%${imp};
            vertical-align: middle${imp};
            padding: 2px${imp};
            text-align: center${imp};
        }
        .iso-header-table img {
            width: auto${imp};
            max-width: 96%${imp};
            height: 74px${imp};
            max-height: 76px${imp};
            object-fit: contain${imp};
            display: block${imp};
            margin: 0 auto${imp};
        }
        .iso-header-table td.doc-label-cell {
            width: 15%${imp};
            vertical-align: top${imp};
            border-right: none${imp};
            padding-left: 8px${imp};
        }
        .iso-header-table td.doc-label-cell.middle { vertical-align: middle${imp}; }
        .iso-header-table td.doc-label-spacer { border-top: none${imp}; border-right: none${imp}; }
        .iso-header-table td.doc-center-col {
            width: 43%${imp};
            vertical-align: middle${imp};
            text-align: center${imp};
        }
        .iso-header-table td.doc-center-col.wide { width: 73%${imp}; }
        .iso-header-table .doc-heading-lg { font-size: 12pt${imp}; font-weight: bold${imp}; margin-bottom: 2px${imp}; }
        .iso-header-table .doc-heading-title, .iso-header-table td.doc-heading-title {
            font-size: 12pt${imp};
            font-weight: bold${imp};
            letter-spacing: 1px${imp};
            vertical-align: middle${imp};
            text-align: center${imp};
        }
        .iso-header-table .doc-heading-sm { font-size: 8pt${imp}; font-weight: bold${imp}; }
        .iso-header-table td.doc-meta-label {
            width: 15%${imp};
            text-align: right${imp};
            padding-right: 8px${imp};
            border-right: none${imp};
        }
        .iso-header-table td.doc-meta-val {
            width: 15%${imp};
            font-weight: bold${imp};
            text-align: center${imp};
        }
        .iso-header-table .bold { font-weight: bold${imp}; }
        .iso-header-table .center { text-align: center${imp}; }
    `;
}

/**
 * Shared CSS builder for ISO schedule tables (used by Save Image and Print Document)
 * so 30m, 1h, 1.5h, and multi-block cells render with exact proportional heights.
 */
function buildIsoScheduleTableCss({
    unit30Px,
    lunchPx,
    headerPx,
    tableFontPt,
    timePt,
    thPt,
    subjPt,
    detailPt,
    dur60SubjPt,
    dur60DetailPt,
    compactSubjPt,
    compactDetailPt,
    important = false
}) {
    const imp = important ? ' !important' : '';
    const h60 = unit30Px * 2;
    const h90 = unit30Px * 3;
    return `
        .iso-schedule-table {
            width: 100%${imp};
            border-collapse: collapse${imp};
            font-size: ${tableFontPt}pt${imp};
            font-family: "Times New Roman", Times, serif${imp};
            color: #000${imp};
            table-layout: fixed${imp};
            border: 1px solid #000${imp};
            margin: 0 0 6px 0${imp};
            ${important ? 'page-break-inside: avoid !important; break-inside: avoid !important;' : ''}
        }
        .iso-schedule-table tr.iso-slot-row { height: ${unit30Px}px${imp}; }
        .iso-schedule-table tr.iso-row-30 { height: ${unit30Px}px${imp}; }
        .iso-schedule-table tr.iso-row-60 { height: ${h60}px${imp}; }
        .iso-schedule-table tr.iso-row-90 { height: ${h90}px${imp}; }
        .iso-schedule-table tr.lunch-row { height: ${lunchPx}px${imp}; max-height: ${lunchPx}px${imp}; }
        .iso-schedule-table th, .iso-schedule-table td {
            border: 1px solid #000${imp};
            padding: 0${imp};
            text-align: center${imp};
            vertical-align: middle${imp};
            height: auto${imp};
            overflow: hidden${imp};
            box-sizing: border-box${imp};
        }
        .iso-schedule-table td.iso-dur-30 { height: ${unit30Px}px${imp}; }
        .iso-schedule-table td.iso-dur-60 { height: ${h60}px${imp}; }
        .iso-schedule-table td.iso-dur-90 { height: ${h90}px${imp}; }
        .iso-schedule-table td.iso-dur-long { height: auto${imp}; }
        .iso-schedule-table td.lunch-break-cell {
            height: ${lunchPx}px${imp};
            max-height: ${lunchPx}px${imp};
            font-weight: bold${imp};
            font-size: ${thPt}pt${imp};
            letter-spacing: 2px${imp};
            text-align: center${imp};
            vertical-align: middle${imp};
            background-color: transparent${imp};
        }
        .iso-schedule-table th {
            background-color: transparent !important;
            padding: 4px 2px${imp};
            height: ${headerPx}px${imp};
            font-size: ${thPt}pt${imp};
            font-weight: bold${imp};
        }
        .iso-schedule-table .time-cell {
            white-space: nowrap${imp};
            font-weight: bold${imp};
            font-size: ${timePt}pt${imp};
            padding: 2px 4px${imp};
        }
        .iso-schedule-table td.scheduled-cell { border: 1px solid #000 !important; }
        .iso-schedule-table .schedule-cell { padding: 0${imp}; overflow: hidden${imp}; }
        .iso-schedule-table .iso-empty-spacer { font-size: 1px${imp}; line-height: 1px${imp}; height: 1px${imp}; overflow: hidden${imp}; }
        .cell-wrapper { display: flex${imp}; flex-direction: column${imp}; align-items: center${imp}; justify-content: center${imp}; width: 100%${imp}; height: 100%${imp}; box-sizing: border-box${imp}; }
        .cell-wrapper.cell-multi { flex-direction: row${imp}; align-items: stretch${imp}; justify-content: stretch${imp}; }
        .cell-content { display: flex${imp}; flex-direction: column${imp}; justify-content: center${imp}; padding: 2px 4px${imp}; height: 100%${imp}; overflow: hidden${imp}; box-sizing: border-box${imp}; line-height: 1.2${imp}; flex: 1${imp}; min-width: 0${imp}; width: 100%${imp}; }
        .cell-content.compact { padding: 1px 3px${imp}; line-height: 1.08${imp}; }
        .cell-subject { font-weight: bold${imp}; font-size: ${subjPt}pt${imp}; line-height: 1.2${imp}; white-space: nowrap${imp}; overflow: hidden${imp}; text-overflow: ellipsis${imp}; width: 100%${imp}; text-align: center${imp}; }
        .cell-content.compact .cell-subject { font-size: ${compactSubjPt}pt${imp}; line-height: 1.05${imp}; }
        td.iso-dur-60 .cell-content.compact .cell-subject { font-size: ${dur60SubjPt}pt${imp}; line-height: 1.08${imp}; }
        .cell-section, .cell-professor { font-size: ${detailPt}pt${imp}; line-height: 1.2${imp}; white-space: nowrap${imp}; overflow: hidden${imp}; text-overflow: ellipsis${imp}; width: 100%${imp}; text-align: left${imp}; padding-left: 6px${imp}; box-sizing: border-box${imp}; margin-top: 1px${imp}; }
        .cell-section { font-weight: bold${imp}; }
        .cell-room { font-size: ${detailPt}pt${imp}; line-height: 1.2${imp}; white-space: nowrap${imp}; overflow: hidden${imp}; text-overflow: ellipsis${imp}; width: 100%${imp}; text-align: left${imp}; padding-left: 6px${imp}; box-sizing: border-box${imp}; margin-top: 1px${imp}; }
        .cell-content.compact .cell-section, .cell-content.compact .cell-professor, .cell-content.compact .cell-room { font-size: ${compactDetailPt}pt${imp}; line-height: 1.05${imp}; padding-left: 3px${imp}; margin-top: 0${imp}; }
        td.iso-dur-60 .cell-content.compact .cell-section, td.iso-dur-60 .cell-content.compact .cell-professor, td.iso-dur-60 .cell-content.compact .cell-room { font-size: ${dur60DetailPt}pt${imp}; line-height: 1.08${imp}; padding-left: 5px${imp}; margin-top: 0${imp}; }
        td.iso-dur-30 .cell-content { padding: 0 2px${imp}; line-height: 1.0${imp}; flex-direction: row${imp}; flex-wrap: wrap${imp}; align-items: center${imp}; justify-content: center${imp}; gap: 0 4px${imp}; }
        td.iso-dur-30 .cell-content .cell-subject { font-size: 7pt${imp}; line-height: 1.0${imp}; width: 100%${imp}; }
        td.iso-dur-30 .cell-content .cell-section, td.iso-dur-30 .cell-content .cell-professor, td.iso-dur-30 .cell-content .cell-room { font-size: 6pt${imp}; line-height: 1.0${imp}; width: auto${imp}; max-width: 48%${imp}; padding-left: 0${imp}; margin-top: 0${imp}; text-align: center${imp}; }
        .cell-wrapper.cell-multi .cell-content { padding: 1px 2px${imp}; }
        .cell-wrapper.cell-multi .cell-subject { font-size: ${compactSubjPt}pt${imp}; line-height: 1.05${imp}; }
        .cell-wrapper.cell-multi .cell-section, .cell-wrapper.cell-multi .cell-professor, .cell-wrapper.cell-multi .cell-room { font-size: ${compactDetailPt}pt${imp}; line-height: 1.05${imp}; padding-left: 3px${imp}; }
    `;
}

const ExportOptions = ({ isGenerating, setIsGenerating, setPreviewImage, user, hideOfficialDetails = false }) => {
    const [isExportOpen, setIsExportOpen] = useState(false);

    // Close export dropdown when clicking outside
    useEffect(() => {
        const handleClickOutside = (e) => {
            if (isExportOpen && e.target.closest && !e.target.closest('.export-dropdown-container')) {
                setIsExportOpen(false);
            }
        };
        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('touchstart', handleClickOutside);
        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('touchstart', handleClickOutside);
        };
    }, [isExportOpen]);

    const itemStyle = {
        width: '100%',
        padding: '9px 14px',
        textAlign: 'left',
        background: 'none',
        border: 'none',
        borderBottom: '1px solid #f1f5f9',
        cursor: 'pointer',
        display: 'flex',
        alignItems: 'center',
        gap: '9px',
        fontSize: '0.82rem',
        color: 'var(--text-main)',
        transition: 'background 0.15s ease'
    };

    return (
        <div className="no-print export-dropdown-container">
            <button
                className="btn btn-sm"
                onClick={() => setIsExportOpen(!isExportOpen)}
                style={{ background: 'var(--accent-primary)', color: 'white', display: 'flex', alignItems: 'center', gap: '6px' }}
            >
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4"></path>
                    <polyline points="7 10 12 15 17 10"></polyline>
                    <line x1="12" y1="15" x2="12" y2="3"></line>
                </svg>
                {isGenerating ? 'Generating...' : 'Export Options'}
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <polyline points="6 9 12 15 18 9"></polyline>
                </svg>
            </button>

            {isExportOpen && (
                <div className="export-dropdown-menu">
                    {/* --- ISO FORMAT SECTION --- */}
                    <div style={{ padding: '8px 12px', fontSize: '0.72rem', fontWeight: 'bold', color: 'var(--accent-primary)', backgroundColor: '#f8fafc', borderBottom: '1px solid var(--border-color)', letterSpacing: '0.5px' }}>
                        ISO 9001:2015 FORMAT
                    </div>

                    {/* Word Document (.doc) */}
                    <button
                        onClick={() => {
                            setIsExportOpen(false);
                            const roomContent = document.querySelector('.printable-room-utilization');
                            const isoContent = document.querySelector('.printable-iso-document');
                            const workloadContent = document.querySelector('.faculty-workload-iso-document');

                            if (roomContent) {
                                exportRoomUtilizationToWord(user, { hideOfficialDetails });
                            } else if (workloadContent) {
                                exportFacultyWorkloadToWord({ user });
                            } else if (isoContent) {
                                exportIsoToWord(user, { hideOfficialDetails });
                            } else {
                                toast.error('No printable schedule found. Please select a schedule or room first.');
                            }
                        }}
                        style={itemStyle}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title="Export editable Word document with ISO header and class schedule"
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                            <polyline points="14 2 14 8 20 8"></polyline>
                            <line x1="16" y1="13" x2="8" y2="13"></line>
                            <line x1="16" y1="17" x2="8" y2="17"></line>
                            <polyline points="10 9 9 9 8 9"></polyline>
                        </svg>
                        <strong>Word Document (.doc)</strong>
                    </button>


                    {/* ISO Image (.png) */}
                    <button
                        onClick={async () => {
                            setIsExportOpen(false);
                            setIsGenerating(true);
                            const roomContent = document.querySelector('.printable-room-utilization');
                            const isoContent = document.querySelector('.printable-iso-document');
                            const workloadContent = document.querySelector('.faculty-workload-iso-document');
                            const printContent = roomContent || workloadContent || isoContent;
                            if (!printContent) {
                                setIsGenerating(false);
                                toast.error('No printable schedule found. Please select a schedule or room first.');
                                return;
                            }
                            const isRoom = !!roomContent;
                            const isWorkload = !!workloadContent && !roomContent;
                            const tempContainer = document.createElement('div');
                            tempContainer.style.position = 'absolute';
                            tempContainer.style.top = '-10000px';
                            tempContainer.style.left = '-10000px';
                            tempContainer.style.width = (isRoom || isWorkload) ? '850px' : '1100px';
                            tempContainer.style.backgroundColor = 'white';

                            const isoStyles = `
                                    .printable-iso-document, .printable-iso-document * { font-family: "Times New Roman", Times, serif !important; }
                                    .printable-iso-document { width: 100%; font-family: "Times New Roman", Times, serif !important; color: #000; background: #fff; }
                                    ${buildIsoHeaderCss({ important: false })}
                                    .meta-info { display: flex; justify-content: space-between; align-items: center; font-size: 9.5pt; font-weight: bold; margin-bottom: 6px; text-transform: uppercase; font-family: "Times New Roman", Times, serif; color: #000; }
                                    .meta-value { font-weight: bold; text-decoration: underline; }
                                    ${buildIsoScheduleTableCss({
                                        unit30Px: 22,
                                        lunchPx: 26,
                                        headerPx: 26,
                                        tableFontPt: 8.5,
                                        timePt: 8.5,
                                        thPt: 9,
                                        subjPt: 9,
                                        detailPt: 8,
                                        dur60SubjPt: 9,
                                        dur60DetailPt: 8,
                                        compactSubjPt: 7.5,
                                        compactDetailPt: 6.5,
                                        important: false
                                    })}
                                    .signatures-section { display: flex; justify-content: space-between; margin-top: 10px; padding: 0 20px; font-size: 9pt; font-family: "Times New Roman", Times, serif; color: #000; }
                                    .signature-block { text-align: left; min-width: 250px; }
                                    .signature-block.right-aligned { text-align: left; min-width: 280px; padding-right: 40px; }
                                    .sig-label { margin-bottom: 22px; font-size: 9pt; }
                                    .sig-name { text-decoration: underline; font-weight: bold; font-size: 9.5pt; }
                                    .sig-title { font-size: 8.5pt; margin-top: 2px; }
                            `;

                            const roomStyles = `
                                .room-export-wrapper {
                                    font-family: "Times New Roman", Times, serif;
                                    color: #000;
                                    background: #fff;
                                    width: 850px;
                                    min-height: 1100px;
                                    padding: 0;
                                    margin: 0;
                                    box-sizing: border-box;
                                    display: flex;
                                    flex-direction: column;
                                    overflow: hidden;
                                }
                                .printable-room-utilization,
                                .printable-room-utilization-wrapper {
                                    display: flex !important;
                                    flex-direction: column !important;
                                    visibility: visible !important;
                                    width: 100% !important;
                                    max-width: 100% !important;
                                    padding: 0 !important;
                                    margin: 0 !important;
                                }
                                .room-util-header,
                                .room-util-footer {
                                    width: 100%;
                                    margin: 0;
                                    padding: 0;
                                    line-height: 0;
                                    flex-shrink: 0;
                                    background: #fff;
                                    overflow: hidden;
                                }
                                .room-util-footer {
                                    margin-top: auto;
                                }
                                .room-util-header-img,
                                .room-util-footer-img {
                                    width: 100%;
                                    height: auto;
                                    display: block;
                                    margin: 0;
                                    padding: 0;
                                }
                                .room-util-body {
                                    flex: 1 0 auto;
                                    display: flex;
                                    flex-direction: column;
                                    width: 100%;
                                    padding: 10px 36px 10px 36px;
                                    box-sizing: border-box;
                                }
                                .room-util-titles {
                                    text-align: center;
                                    margin: 2px 0 8px 0;
                                    width: 100%;
                                }
                                .room-util-titles h2 {
                                    font-family: Arial, Helvetica, sans-serif;
                                    color: #002060;
                                    font-size: 12pt;
                                    font-weight: bold;
                                    text-transform: uppercase;
                                    letter-spacing: 0.3px;
                                    margin: 0 0 2px 0;
                                    line-height: 1.18;
                                }
                                .room-util-titles h3 {
                                    font-size: 12pt;
                                    font-weight: bold;
                                    margin: 0 0 2px 0;
                                    font-family: "Times New Roman", Times, serif;
                                    line-height: 1.15;
                                }
                                .room-util-titles p {
                                    font-size: 9.5pt;
                                    margin: 0;
                                    font-family: "Times New Roman", Times, serif;
                                    line-height: 1.15;
                                }
                                .room-util-room-name-wrapper {
                                    margin-bottom: 8px;
                                    width: 100%;
                                    text-align: left;
                                }
                                .room-util-room-name {
                                    font-family: "Times New Roman", Times, serif;
                                    font-size: 10.5pt;
                                    font-weight: bold;
                                    background-color: #ffff00 !important;
                                    display: inline-block;
                                    padding: 2px 8px;
                                    border: 1px solid #000;
                                    -webkit-print-color-adjust: exact;
                                    print-color-adjust: exact;
                                }
                                .room-util-subjects-wrapper {
                                    width: 100%;
                                    margin-bottom: 10px;
                                }
                                .room-util-subjects {
                                    width: 100%;
                                    border-collapse: collapse;
                                    font-family: "Times New Roman", Times, serif;
                                    font-size: var(--room-subj-font, 8.5pt);
                                    border: 1px solid #000;
                                    table-layout: fixed;
                                }
                                .room-util-subjects th, .room-util-subjects td {
                                    border: 1px solid #000;
                                    padding: var(--room-subj-pad, 3.5px 5px);
                                    vertical-align: middle;
                                    line-height: 1.15;
                                    box-sizing: border-box;
                                }
                                .room-util-subjects th {
                                    font-weight: bold;
                                    text-align: center;
                                    background-color: #f2f2f2 !important;
                                }
                                .room-util-subjects td.subj-code-cell {
                                    text-align: center;
                                    font-weight: bold;
                                }
                                .room-util-subjects td.subj-desc-cell,
                                .room-util-subjects td.subj-faculty-cell {
                                    text-align: left;
                                    padding-left: 6px;
                                }
                                .room-util-subjects td.subj-unit-cell,
                                .room-util-subjects td.subj-sec-cell {
                                    text-align: center;
                                }
                                .room-util-timetable-wrapper {
                                    width: 100%;
                                    margin-bottom: 12px;
                                    overflow: visible;
                                }
                                .room-util-timetable {
                                    width: 100%;
                                    border-collapse: collapse;
                                    font-family: Arial, Helvetica, sans-serif;
                                    font-size: 8pt;
                                    table-layout: fixed;
                                    border: 1px solid #000;
                                }
                                .room-util-timetable th, .room-util-timetable td {
                                    border: 1px solid #000;
                                    text-align: center;
                                    vertical-align: middle;
                                    padding: 0;
                                    box-sizing: border-box;
                                }
                                .room-util-timetable th {
                                    font-size: 8pt;
                                    font-weight: bold;
                                    background-color: #f2f2f2 !important;
                                    padding: 4px 2px;
                                    height: 22px;
                                }
                                .room-util-timetable .time-col,
                                .room-util-timetable .time-cell {
                                    width: 13%;
                                    min-width: 85px;
                                    font-size: 7.5pt;
                                    font-weight: bold;
                                    background-color: #f8fafc !important;
                                    padding: 2px 3px;
                                    border: 1px solid #000;
                                    position: static !important;
                                }
                                .room-util-timetable th.time-header {
                                    position: static !important;
                                }
                                .room-util-timetable tr.hour-row td:not(.time-cell):not(.scheduled-cell) {
                                    border-bottom: none;
                                }
                                .room-util-timetable tr.half-hour-row td:not(.time-cell):not(.scheduled-cell) {
                                    border-top: none;
                                }
                                .room-util-timetable td {
                                    height: var(--room-slot-height, 22px);
                                }
                                .room-util-timetable td.scheduled-cell,
                                .room-util-timetable td.cell-scheduled {
                                    background-color: var(--cell-bg, #109EEF) !important;
                                    border: 1px solid #000 !important;
                                    color: #000;
                                    font-weight: bold;
                                    -webkit-print-color-adjust: exact;
                                    print-color-adjust: exact;
                                }
                                .room-util-timetable .cell-content {
                                    display: flex;
                                    flex-direction: column;
                                    justify-content: center;
                                    align-items: center;
                                    width: 100%;
                                    height: 100%;
                                    padding: 1px 2px;
                                    box-sizing: border-box;
                                    overflow: hidden;
                                    line-height: 1.1;
                                }
                                .room-util-timetable .cell-line {
                                    white-space: nowrap;
                                    overflow: hidden;
                                    text-overflow: ellipsis;
                                    max-width: 100%;
                                    text-align: center;
                                }
                                .room-util-timetable .cell-line-subj {
                                    font-size: 7.8pt;
                                    font-weight: bold;
                                    line-height: 1.12;
                                }
                                .room-util-timetable .cell-line-comp {
                                    font-size: 6.8pt;
                                    font-weight: normal;
                                    color: #111;
                                    line-height: 1.05;
                                }
                                .room-util-timetable .cell-line-prof {
                                    font-size: 7.2pt;
                                    font-weight: 600;
                                    line-height: 1.1;
                                }
                                .room-util-timetable .cell-line-room,
                                .room-util-timetable .cell-line-sec,
                                .room-util-timetable .cell-line-room-sec {
                                    font-size: 6.8pt;
                                    line-height: 1.08;
                                }
                                .room-util-signatures {
                                    display: flex;
                                    justify-content: space-between;
                                    align-items: flex-start;
                                    gap: 12px;
                                    padding: 0 4px;
                                    margin-top: 12px;
                                    font-family: "Times New Roman", Times, serif;
                                    font-size: 9pt;
                                    width: 100%;
                                    box-sizing: border-box;
                                }
                                .sig-block {
                                    text-align: left;
                                    flex: 1;
                                    max-width: 32%;
                                }
                                .sig-label {
                                    margin-bottom: 18px;
                                    font-size: 9pt;
                                }
                                .sig-name {
                                    font-weight: bold;
                                    text-decoration: underline;
                                    display: inline-block;
                                    font-size: 9.5pt;
                                    white-space: nowrap;
                                }
                                .sig-title {
                                    font-size: 8.5pt;
                                    margin-top: 1px;
                                }
                            `;

                            const workloadStyles = `
                                .workload-export-wrapper {
                                    font-family: "Times New Roman", Times, serif;
                                    color: #000;
                                    background: #fff;
                                    width: 850px;
                                    padding: 25px 35px;
                                    box-sizing: border-box;
                                    display: block;
                                }
                                .faculty-workload-iso-document {
                                    display: block !important;
                                    visibility: visible !important;
                                    width: 100% !important;
                                    max-width: 100% !important;
                                    padding: 0 !important;
                                    margin: 0 !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                }
                                .fw-header-table, .fw-profile-table, .fw-teaching-table, .fw-schedule-table {
                                    width: 100% !important;
                                    border-collapse: collapse !important;
                                    margin-bottom: 6px !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                }
                                .fw-header-table td, .fw-profile-table td, .fw-profile-table th,
                                .fw-teaching-table td, .fw-teaching-table th, .fw-schedule-table td, .fw-schedule-table th {
                                    border: 1px solid #000 !important;
                                    padding: 2.5px 4px !important;
                                }
                                .fw-header-logo img {
                                    max-width: 50px !important;
                                    max-height: 50px !important;
                                    object-fit: contain !important;
                                    display: block !important;
                                    margin: 0 auto !important;
                                }
                                .fw-signatures-container {
                                    display: flex !important;
                                    justify-content: space-between !important;
                                    margin-top: 10px !important;
                                    font-size: 8.5pt !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                }
                            `;

                            let contentHtml = printContent.innerHTML;
                            if (isRoom) {
                                contentHtml = contentHtml.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
                            }

                            tempContainer.innerHTML = `
                                <style>
                                    ${isRoom ? roomStyles : (isWorkload ? workloadStyles : isoStyles)}
                                </style>
                                <div class="${isRoom ? 'room-export-wrapper' : (isWorkload ? 'workload-export-wrapper' : '')}" style="${isRoom ? '' : (isWorkload ? 'padding: 20px;' : 'padding: 40px;')}">
                                    ${contentHtml}
                                </div>
                            `;
                            document.body.appendChild(tempContainer);

                            const origImgs = Array.from(printContent.querySelectorAll('img'));
                            const cloneImgs = Array.from(tempContainer.querySelectorAll('img'));
                            await Promise.all(cloneImgs.map((cloneImg, idx) => new Promise((resolve) => {
                                const origImg = origImgs[idx];
                                if (origImg && origImg.complete && origImg.naturalWidth > 0) {
                                    try {
                                        const c = document.createElement('canvas');
                                        c.width = origImg.naturalWidth;
                                        c.height = origImg.naturalHeight;
                                        const ctx = c.getContext('2d');
                                        ctx.drawImage(origImg, 0, 0);
                                        cloneImg.src = c.toDataURL('image/png');
                                    } catch {
                                        cloneImg.src = origImg.src;
                                    }
                                } else if (origImg) {
                                    cloneImg.src = origImg.src;
                                }
                                if (cloneImg.complete) return resolve();
                                cloneImg.onload = resolve;
                                cloneImg.onerror = resolve;
                            })));

                            try {
                                const html2canvas = (await import('html2canvas')).default;
                                const renderWidth = (isRoom || isWorkload) ? 850 : 1100;
                                const canvas = await html2canvas(tempContainer, {
                                    scale: 3,
                                    useCORS: true,
                                    width: renderWidth,
                                    windowWidth: renderWidth
                                });
                                setPreviewImage(canvas.toDataURL('image/png'));
                                logActivity({
                                    user,
                                    action: LOG_ACTIONS.EXPORT,
                                    details: isRoom
                                        ? 'Generated room utilization preview image'
                                        : (isWorkload ? 'Generated faculty workload preview image' : 'Generated ISO format schedule preview image')
                                });
                            } catch (error) {
                                console.error('Failed to save image:', error);
                                alert('Failed to generate preview. Please try again.');
                            } finally {
                                document.body.removeChild(tempContainer);
                                setIsGenerating(false);
                            }
                        }}
                        style={itemStyle}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path>
                            <polyline points="17 21 17 13 7 13 7 21"></polyline>
                            <polyline points="7 3 7 8 15 8"></polyline>
                        </svg>
                        Save Image (.png)
                    </button>

                    {/* ISO Print */}
                    <button
                        onClick={() => {
                            setIsExportOpen(false);
                            const roomContent = document.querySelector('.printable-room-utilization');
                            const isoContent = document.querySelector('.printable-iso-document');
                            const workloadContent = document.querySelector('.faculty-workload-iso-document');
                            const printContent = roomContent || workloadContent || isoContent;
                            if (!printContent) {
                                toast.error('No printable schedule found. Please select a schedule or room first.');
                                return;
                            }
                            const isRoom = !!roomContent;
                            const isWorkload = !!workloadContent && !roomContent;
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

                            const isoPrintStyles = `
                                        @page { 
                                            size: letter landscape; 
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
                                            background: #fff !important; 
                                            color: #000 !important;
                                            font-family: "Times New Roman", Times, serif !important;
                                            height: auto !important;
                                            min-height: 0 !important;
                                            overflow: hidden !important;
                                            -webkit-font-smoothing: antialiased !important;
                                            -moz-osx-font-smoothing: grayscale !important;
                                            text-rendering: optimizeLegibility !important;
                                            image-rendering: -webkit-optimize-contrast !important;
                                        }
                                        .print-wrapper { 
                                            width: 100% !important; 
                                            max-width: 100% !important;
                                            margin: 0 !important; 
                                            padding: 0 !important; 
                                            page-break-after: avoid !important;
                                            break-after: avoid !important;
                                            page-break-inside: avoid !important;
                                            break-inside: avoid !important;
                                        }
                                        .printable-iso-document,
                                        .printable-iso-document * {
                                            font-family: "Times New Roman", Times, serif !important;
                                        }
                                        .printable-iso-document { 
                                            display: block !important; 
                                            width: 100% !important; 
                                            max-width: 100% !important; 
                                            margin: 0 !important; 
                                            padding: 0 !important; 
                                            font-family: "Times New Roman", Times, serif !important;
                                            page-break-after: avoid !important;
                                            break-after: avoid !important;
                                            page-break-inside: avoid !important;
                                            break-inside: avoid !important;
                                        }
                                        ${buildIsoHeaderCss({ important: true })}
                                        .meta-info { 
                                            display: flex !important; 
                                            justify-content: space-between !important; 
                                            align-items: center !important;
                                            font-size: 10pt !important; 
                                            font-weight: bold !important; 
                                            margin-top: 2px !important;
                                            margin-bottom: 6px !important; 
                                            text-transform: uppercase !important; 
                                            font-family: "Times New Roman", Times, serif !important;
                                            page-break-inside: avoid !important;
                                            break-inside: avoid !important;
                                        }
                                        .meta-value { 
                                            font-weight: bold !important; 
                                            text-decoration: underline !important; 
                                        }
                                        ${buildIsoScheduleTableCss({
                                            unit30Px: 22,
                                            lunchPx: 26,
                                            headerPx: 28,
                                            tableFontPt: 9,
                                            timePt: 9.5,
                                            thPt: 9.5,
                                            subjPt: 9.5,
                                            detailPt: 8.5,
                                            dur60SubjPt: 9,
                                            dur60DetailPt: 8,
                                            compactSubjPt: 7.5,
                                            compactDetailPt: 6.5,
                                            important: true
                                        })}
                                        .signatures-section { 
                                            display: flex !important; 
                                            justify-content: space-between !important; 
                                            margin-top: 8px !important; 
                                            padding: 0 20px !important; 
                                            font-size: 9.5pt !important; 
                                            font-family: "Times New Roman", Times, serif !important; 
                                            color: #000 !important; 
                                            page-break-inside: avoid !important;
                                            break-inside: avoid !important;
                                            page-break-after: avoid !important;
                                            break-after: avoid !important; 
                                        }
                                        .signature-block { text-align: left !important; min-width: 250px !important; }
                                        .signature-block.right-aligned { text-align: left !important; min-width: 280px !important; padding-right: 40px !important; }
                                        .sig-label { margin-bottom: 20px !important; font-size: 9.5pt !important; }
                                        .sig-name { text-decoration: underline !important; font-weight: bold !important; font-size: 10pt !important; }
                                        .sig-title { font-size: 9pt !important; margin-top: 2px !important; }
                            `;

                            const roomPrintStyles = `
                                @page {
                                    size: letter portrait;
                                    margin: 0;
                                }
                                * {
                                    -webkit-print-color-adjust: exact !important;
                                    print-color-adjust: exact !important;
                                    box-sizing: border-box !important;
                                }
                                html, body {
                                    margin: 0 !important;
                                    padding: 0 !important;
                                    background: #fff !important;
                                    color: #000 !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                    width: 8.5in !important;
                                    height: 10.98in !important;
                                    max-height: 10.98in !important;
                                    overflow: hidden !important;
                                    -webkit-font-smoothing: antialiased !important;
                                    -moz-osx-font-smoothing: grayscale !important;
                                    text-rendering: optimizeLegibility !important;
                                    image-rendering: -webkit-optimize-contrast !important;
                                }
                                .print-wrapper {
                                    width: 8.5in !important;
                                    max-width: 8.5in !important;
                                    height: 10.98in !important;
                                    max-height: 10.98in !important;
                                    margin: 0 !important;
                                    padding: 0 !important;
                                    display: flex !important;
                                    flex-direction: column !important;
                                    overflow: hidden !important;
                                    background: #fff !important;
                                    page-break-after: avoid !important;
                                    break-after: avoid !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .printable-room-utilization,
                                .printable-room-utilization-wrapper {
                                    display: flex !important;
                                    flex-direction: column !important;
                                    visibility: visible !important;
                                    width: 100% !important;
                                    max-width: 100% !important;
                                    padding: 0 !important;
                                    margin: 0 !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .room-util-header,
                                .room-util-footer {
                                    width: 100% !important;
                                    margin: 0 !important;
                                    padding: 0 !important;
                                    line-height: 0 !important;
                                    flex-shrink: 0 !important;
                                    background: #fff !important;
                                    overflow: hidden !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .room-util-footer {
                                    margin-top: auto !important;
                                }
                                .room-util-header-img,
                                .room-util-footer-img {
                                    width: 100% !important;
                                    height: auto !important;
                                    display: block !important;
                                    margin: 0 !important;
                                    padding: 0 !important;
                                }
                                .room-util-body {
                                    flex: 1 1 auto !important;
                                    display: flex !important;
                                    flex-direction: column !important;
                                    width: 100% !important;
                                    padding: 6px 34px 4px 34px !important;
                                    box-sizing: border-box !important;
                                }
                                .room-util-titles {
                                    text-align: center !important;
                                    margin: 0 0 5px 0 !important;
                                    width: 100% !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .room-util-titles h2 {
                                    font-family: Arial, Helvetica, sans-serif !important;
                                    color: #002060 !important;
                                    font-size: 11pt !important;
                                    font-weight: bold !important;
                                    text-transform: uppercase !important;
                                    letter-spacing: 0.3px !important;
                                    margin: 0 0 1px 0 !important;
                                    line-height: 1.15 !important;
                                }
                                .room-util-titles h3 {
                                    font-size: 11pt !important;
                                    font-weight: bold !important;
                                    margin: 0 0 1px 0 !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                    line-height: 1.15 !important;
                                }
                                .room-util-titles p {
                                    font-size: 9pt !important;
                                    margin: 0 !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                    line-height: 1.15 !important;
                                }
                                .room-util-room-name-wrapper {
                                    margin: 0 0 5px 0 !important;
                                    width: 100% !important;
                                    text-align: left !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .room-util-room-name {
                                    font-family: "Times New Roman", Times, serif !important;
                                    font-size: 9.5pt !important;
                                    font-weight: bold !important;
                                    background-color: #ffff00 !important;
                                    display: inline-block !important;
                                    padding: 1.5px 8px !important;
                                    border: 1px solid #000 !important;
                                    -webkit-print-color-adjust: exact !important;
                                    print-color-adjust: exact !important;
                                }
                                .room-util-subjects-wrapper {
                                    width: 100% !important;
                                    margin-bottom: 6px !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .room-util-subjects {
                                    width: 100% !important;
                                    border-collapse: collapse !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                    font-size: var(--room-subj-font, 8pt) !important;
                                    border: 1px solid #000 !important;
                                    table-layout: fixed !important;
                                }
                                .room-util-subjects th, .room-util-subjects td {
                                    border: 1px solid #000 !important;
                                    padding: var(--room-subj-pad, 2px 4px) !important;
                                    line-height: 1.15 !important;
                                    vertical-align: middle !important;
                                    box-sizing: border-box !important;
                                }
                                .room-util-subjects th {
                                    font-weight: bold !important;
                                    text-align: center !important;
                                    background-color: #f2f2f2 !important;
                                    -webkit-print-color-adjust: exact !important;
                                    print-color-adjust: exact !important;
                                }
                                .room-util-subjects td.subj-code-cell {
                                    text-align: center !important;
                                    font-weight: bold !important;
                                }
                                .room-util-subjects td.subj-desc-cell,
                                .room-util-subjects td.subj-faculty-cell {
                                    text-align: left !important;
                                    padding-left: 6px !important;
                                }
                                .room-util-subjects td.subj-unit-cell,
                                .room-util-subjects td.subj-sec-cell {
                                    text-align: center !important;
                                }
                                .room-util-timetable-wrapper {
                                    width: 100% !important;
                                    margin-bottom: 6px !important;
                                    overflow: visible !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .room-util-timetable {
                                    width: 100% !important;
                                    min-width: unset !important;
                                    border-collapse: collapse !important;
                                    font-family: Arial, Helvetica, sans-serif !important;
                                    font-size: 7.5pt !important;
                                    table-layout: fixed !important;
                                    border: 1px solid #000 !important;
                                    flex: none !important;
                                }
                                .room-util-timetable th, .room-util-timetable td {
                                    border: 1px solid #000 !important;
                                    text-align: center !important;
                                    vertical-align: middle !important;
                                    padding: 0 !important;
                                    box-sizing: border-box !important;
                                }
                                .room-util-timetable th {
                                    font-size: 8pt !important;
                                    font-weight: bold !important;
                                    background-color: #f2f2f2 !important;
                                    padding: 2px 2px !important;
                                    height: var(--room-th-height, 20px) !important;
                                    -webkit-print-color-adjust: exact !important;
                                    print-color-adjust: exact !important;
                                }
                                .room-util-timetable .time-col,
                                .room-util-timetable .time-cell {
                                    width: 13% !important;
                                    min-width: 78px !important;
                                    font-size: 7.5pt !important;
                                    font-weight: bold !important;
                                    background-color: #f8fafc !important;
                                    padding: 1px 2px !important;
                                    border: 1px solid #000 !important;
                                    position: static !important;
                                    -webkit-print-color-adjust: exact !important;
                                    print-color-adjust: exact !important;
                                }
                                .room-util-timetable th.time-header {
                                    position: static !important;
                                }
                                .room-util-timetable tr.hour-row td:not(.time-cell):not(.scheduled-cell) {
                                    border-bottom: none !important;
                                }
                                .room-util-timetable tr.half-hour-row td:not(.time-cell):not(.scheduled-cell) {
                                    border-top: none !important;
                                }
                                .room-util-timetable td {
                                    height: var(--room-slot-height, 21px) !important;
                                    max-height: var(--room-slot-height, 21px) !important;
                                    line-height: 1.1 !important;
                                }
                                .room-util-timetable td.scheduled-cell,
                                .room-util-timetable td.cell-scheduled {
                                    background-color: var(--cell-bg, #109EEF) !important;
                                    border: 1px solid #000 !important;
                                    color: #000 !important;
                                    font-weight: bold !important;
                                    -webkit-print-color-adjust: exact !important;
                                    print-color-adjust: exact !important;
                                }
                                .room-util-timetable .cell-content {
                                    display: flex !important;
                                    flex-direction: column !important;
                                    justify-content: center !important;
                                    align-items: center !important;
                                    width: 100% !important;
                                    height: 100% !important;
                                    padding: 1px 2px !important;
                                    box-sizing: border-box !important;
                                    overflow: hidden !important;
                                }
                                .room-util-timetable .cell-line {
                                    white-space: nowrap !important;
                                    overflow: hidden !important;
                                    text-overflow: ellipsis !important;
                                    max-width: 100% !important;
                                    text-align: center !important;
                                }
                                .room-util-timetable .cell-line-subj {
                                    font-size: 7.8pt !important;
                                    font-weight: bold !important;
                                    line-height: 1.12 !important;
                                }
                                .room-util-timetable .cell-line-comp {
                                    font-size: 6.8pt !important;
                                    line-height: 1.05 !important;
                                    font-weight: normal !important;
                                    color: #111 !important;
                                }
                                .room-util-timetable .cell-line-prof {
                                    font-size: 7.2pt !important;
                                    font-weight: 600 !important;
                                    line-height: 1.1 !important;
                                }
                                .room-util-timetable .cell-line-room,
                                .room-util-timetable .cell-line-sec,
                                .room-util-timetable .cell-line-room-sec {
                                    font-size: 6.8pt !important;
                                    line-height: 1.08 !important;
                                }
                                .room-util-signatures {
                                    display: flex !important;
                                    justify-content: space-between !important;
                                    align-items: flex-start !important;
                                    gap: 12px !important;
                                    padding: 0 4px !important;
                                    margin-top: 8px !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                    font-size: 8.5pt !important;
                                    width: 100% !important;
                                    box-sizing: border-box !important;
                                    page-break-inside: avoid !important;
                                    page-break-after: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .sig-block {
                                    text-align: left !important;
                                    flex: 1 !important;
                                    max-width: 32% !important;
                                }
                                .sig-label {
                                    margin-bottom: 14px !important;
                                    font-size: 8.5pt !important;
                                }
                                .sig-name {
                                    font-weight: bold !important;
                                    text-decoration: underline !important;
                                    display: inline-block !important;
                                    font-size: 9pt !important;
                                    white-space: nowrap !important;
                                }
                                .sig-title {
                                    font-size: 8pt !important;
                                    margin-top: 1px !important;
                                }
                            `;

                            const workloadPrintStyles = `
                                @page { 
                                    size: letter portrait; 
                                    margin: 0.25in 0.35in; 
                                }
                                *, *::before, *::after {
                                    box-sizing: border-box !important;
                                    -webkit-print-color-adjust: exact !important;
                                    print-color-adjust: exact !important;
                                }
                                html, body { 
                                    margin: 0 !important; 
                                    padding: 0 !important; 
                                    background: #fff !important; 
                                    color: #000 !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                    height: auto !important;
                                    min-height: 0 !important;
                                    overflow: hidden !important;
                                    -webkit-font-smoothing: antialiased !important;
                                    -moz-osx-font-smoothing: grayscale !important;
                                }
                                .print-wrapper { 
                                    width: 100% !important; 
                                    max-width: 100% !important; 
                                    margin: 0 !important; 
                                    padding: 0 !important; 
                                    page-break-after: avoid !important;
                                    break-after: avoid !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .faculty-workload-iso-document { 
                                    display: block !important; 
                                    width: 100% !important; 
                                    max-width: 100% !important; 
                                    margin: 0 !important; 
                                    padding: 0 !important; 
                                    page-break-after: avoid !important;
                                    break-after: avoid !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                    font-family: "Times New Roman", Times, serif !important;
                                }
                                .fw-header-table, .fw-profile-table, .fw-teaching-table, .fw-schedule-table { 
                                    width: 100% !important; 
                                    border-collapse: collapse !important; 
                                    margin-bottom: 6px !important; 
                                    font-family: "Times New Roman", Times, serif !important;
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                                .fw-header-table td, .fw-profile-table td, .fw-profile-table th,
                                .fw-teaching-table td, .fw-teaching-table th, .fw-schedule-table td, .fw-schedule-table th { 
                                    border: 1px solid #000 !important; 
                                    padding: 2.5px 4px !important; 
                                }
                                .fw-header-logo img {
                                    max-width: 50px !important;
                                    max-height: 50px !important;
                                    height: auto !important;
                                    display: block !important;
                                    margin: 0 auto !important;
                                    object-fit: contain !important;
                                }
                                .fw-signatures-container { 
                                    display: flex !important; 
                                    justify-content: space-between !important; 
                                    margin-top: 10px !important; 
                                    font-size: 8.5pt !important; 
                                    font-family: "Times New Roman", Times, serif !important; 
                                    color: #000 !important; 
                                    page-break-inside: avoid !important;
                                    break-inside: avoid !important;
                                }
                            `;

                            // MOBILE ONLY: mobile browsers often ignore the `letter landscape` keyword
                            // and fall back to a portrait sheet (ISO doc ends up on the top half).
                            // Force an explicit landscape page box (11in x 8.5in, width > height) and
                            // lock the document to that exact landscape size, upright (no rotation).
                            const isMobileDevice = (typeof window !== 'undefined') && (
                                window.matchMedia('(max-width: 768px)').matches ||
                                /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent || '')
                            );
                            const useMobileIsoLandscape = isMobileDevice && !isRoom && !isWorkload;

                            const mobileIsoLandscapeStyles = `
                                @page {
                                    size: 11in 8.5in;
                                    margin: 0;
                                }
                                html, body {
                                    width: 11in !important;
                                    min-width: 11in !important;
                                    height: 8.5in !important;
                                    max-height: 8.5in !important;
                                    overflow: hidden !important;
                                }
                                .print-wrapper {
                                    width: 11in !important;
                                    max-width: 11in !important;
                                    height: 8.5in !important;
                                    padding: 0.25in 0.35in !important;
                                    overflow: hidden !important;
                                }
                                .print-fit-inner {
                                    width: 100% !important;
                                    transform-origin: top left !important;
                                }
                            `;

                            let printHtml = printContent.innerHTML;
                            if (isRoom) {
                                printHtml = printHtml.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '');
                            }
                            const origImgs = Array.from(printContent.querySelectorAll('img'));
                            const dataUrls = origImgs.map((origImg) => {
                                if (origImg && origImg.complete && origImg.naturalWidth > 0) {
                                    try {
                                        const factor = origImg.naturalWidth >= 600 ? 1 : Math.max(2, Math.ceil(300 / origImg.naturalWidth));
                                        const c = document.createElement('canvas');
                                        c.width = origImg.naturalWidth * factor;
                                        c.height = origImg.naturalHeight * factor;
                                        const ctx = c.getContext('2d');
                                        ctx.imageSmoothingEnabled = true;
                                        ctx.imageSmoothingQuality = 'high';
                                        ctx.drawImage(origImg, 0, 0, c.width, c.height);
                                        return c.toDataURL('image/png');
                                    } catch {
                                        return origImg.src;
                                    }
                                }
                                return origImg?.src || null;
                            });
                            let imgReplaceIdx = 0;
                            printHtml = printHtml.replace(/<img[^>]+src="[^"]+"[^>]*>/gi, (m) => {
                                const dataUrl = dataUrls[imgReplaceIdx++];
                                return dataUrl ? m.replace(/src="[^"]+"/, `src="${dataUrl}"`) : m;
                            });

                            doc.write(`
                                <html>
                                <head>
                                    <style>
                                        ${isRoom ? roomPrintStyles : (isWorkload ? workloadPrintStyles : isoPrintStyles)}
                                        ${useMobileIsoLandscape ? mobileIsoLandscapeStyles : ''}
                                    </style>
                                </head>
                                <body><div class="print-wrapper">${useMobileIsoLandscape ? `<div class="print-fit-inner">${printHtml}</div>` : printHtml}</div></body>
                                </html>
                            `);
                            doc.close();
                            iframe.contentWindow.focus();
                            logActivity({
                                user,
                                action: LOG_ACTIONS.EXPORT,
                                details: isRoom
                                    ? 'Printed room utilization schedule document'
                                    : (isWorkload ? 'Printed faculty workload document' : 'Printed ISO format schedule document')
                            });
                            const iframeImgs = Array.from(doc.querySelectorAll('img'));
                            const fitMobileIsoToPage = () => {
                                if (!useMobileIsoLandscape) return;
                                try {
                                    const wrapper = doc.querySelector('.print-wrapper');
                                    const inner = doc.querySelector('.print-fit-inner');
                                    if (!wrapper || !inner) return;
                                    inner.style.transform = 'none';
                                    const cs = iframe.contentWindow.getComputedStyle(wrapper);
                                    const availH = wrapper.clientHeight - parseFloat(cs.paddingTop || 0) - parseFloat(cs.paddingBottom || 0);
                                    const contentH = inner.scrollHeight;
                                    if (contentH > availH && availH > 0) {
                                        const scale = availH / contentH;
                                        inner.style.transform = `scale(${scale})`;
                                        inner.style.width = `${100 / scale}%`;
                                    }
                                } catch {
                                    // keep unscaled layout
                                }
                            };
                            const triggerPrint = () => {
                                fitMobileIsoToPage();
                                iframe.contentWindow.print();
                                setTimeout(() => {
                                    if (iframe.parentNode) {
                                        document.body.removeChild(iframe);
                                    }
                                }, 2000);
                            };
                            Promise.all(iframeImgs.map((img) => {
                                if (img.complete) return Promise.resolve();
                                return new Promise((resolve) => {
                                    img.onload = resolve;
                                    img.onerror = resolve;
                                });
                            })).then(() => {
                                setTimeout(triggerPrint, 180);
                            });
                        }}
                        style={itemStyle}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 6 2 18 2 18 9"></polyline>
                            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
                            <rect x="6" y="14" width="12" height="8"></rect>
                        </svg>
                        Print Document
                    </button>

                    {/* --- ORDINARY GRID SECTION --- */}
                    <div style={{ padding: '8px 12px', fontSize: '0.72rem', fontWeight: 'bold', color: 'var(--accent-primary)', backgroundColor: '#f8fafc', borderBottom: '1px solid var(--border-color)', borderTop: '1px solid var(--border-color)', letterSpacing: '0.5px' }}>
                        ORDINARY GRID
                    </div>

                    {/* Grid Word (.doc) */}
                    <button
                        onClick={() => {
                            setIsExportOpen(false);
                            window.dispatchEvent(new Event('export-ordinary-word'));
                            logActivity({
                                user,
                                action: LOG_ACTIONS.EXPORT,
                                details: 'Exported ordinary grid schedule to Word (.doc)'
                            });
                        }}
                        style={itemStyle}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title="Export editable Word document with schedule grid table"
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#2563eb" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"></path>
                            <polyline points="14 2 14 8 20 8"></polyline>
                            <line x1="16" y1="13" x2="8" y2="13"></line>
                            <line x1="16" y1="17" x2="8" y2="17"></line>
                        </svg>
                        <strong>Word Document (.doc)</strong>
                    </button>


                    {/* Grid Save Image */}
                    <button
                        onClick={() => {
                            setIsExportOpen(false);
                            window.dispatchEvent(new Event('export-ordinary-image'));
                            logActivity({
                                user,
                                action: LOG_ACTIONS.EXPORT,
                                details: 'Exported ordinary grid schedule image'
                            });
                        }}
                        style={itemStyle}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title="Save high-resolution image of ordinary grid schedule (.png)"
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <path d="M19 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11l5 5v11a2 2 0 0 1-2 2z"></path>
                            <polyline points="17 21 17 13 7 13 7 21"></polyline>
                            <polyline points="7 3 7 8 15 8"></polyline>
                        </svg>
                        Save Image (.png)
                    </button>

                    {/* Grid Print */}
                    <button
                        onClick={() => {
                            setIsExportOpen(false);
                            window.dispatchEvent(new Event('export-ordinary-print'));
                            logActivity({
                                user,
                                action: LOG_ACTIONS.EXPORT,
                                details: 'Printed ordinary grid schedule'
                            });
                        }}
                        style={{ ...itemStyle, borderBottom: 'none' }}
                        onMouseEnter={(e) => e.currentTarget.style.backgroundColor = '#f1f5f9'}
                        onMouseLeave={(e) => e.currentTarget.style.backgroundColor = 'transparent'}
                        title="Print ordinary grid schedule with exact formatting matching saved image"
                    >
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="#64748b" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                            <polyline points="6 9 6 2 18 2 18 9"></polyline>
                            <path d="M6 18H4a2 2 0 0 1-2-2v-5a2 2 0 0 1 2-2h16a2 2 0 0 1 2 2v5a2 2 0 0 1-2 2h-2"></path>
                            <rect x="6" y="14" width="12" height="8"></rect>
                        </svg>
                        Print Document
                    </button>
                </div>
            )}
        </div>
    );
};

export default ExportOptions;


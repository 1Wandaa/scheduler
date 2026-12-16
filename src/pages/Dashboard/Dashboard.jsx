// src/Dashboard.jsx
import React, { useState, useEffect, useMemo, useRef, useCallback, Suspense } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { toast } from 'sonner';
import { db } from '../../config/firebase';
import { doc, getDoc, setDoc, updateDoc } from 'firebase/firestore';
import { SEMESTERS, SCHOOL_YEARS } from '../../config/constants';
import { useFirestoreData } from '../../hooks/useFirestoreData';
import {
  validateScheduleEntry,
  addSchedule,
  updateSchedule,
  removeSchedule,
  removeSchedulesBatch,
  addSchedulesBatch,
  clearAllSchedules,
  logScheduleHistory,
} from '../../services/validationService';
import {
  autoScheduleForSection,
  autoScheduleForRoom,
  autoScheduleForFaculty,
  autoScheduleFull,
} from '../../services/schedulingService';
import { logActivity, LOG_ACTIONS } from '../../utils/activityLogger';
import { triggerSoundFeedback } from '../../utils/soundEffects';
import { getProfessorMaxUnits } from '../../utils/scheduleUtils';

import { Icon, NAV_ICONS } from './components/Icon';
import DraggableSpeedDial from './components/DraggableSpeedDial';
import KpiTile from './components/KpiTile';
import NavItem from './components/NavItem';
import CustomDropdown from './components/CustomDropdown';
import BottomNav from './components/BottomNav';
import SystemReminders from './components/SystemReminders';
import RecentActivity from './components/RecentActivity';
import { showAutoScheduleModal } from './utils/autoScheduleModals';
import { useGlobalDialog } from '../../context/GlobalDialogContext';

// Lazy-loaded pages (code-splitting)
const UserManagement = React.lazy(() => import('../management/UserManagement'));
const ProfessorWorkload = React.lazy(() => import('../../components/ProfessorWorkload/ProfessorWorkload'));
const ScheduleForm = React.lazy(() => import('../../components/ScheduleForm/ScheduleForm'));
const AutoScheduler = React.lazy(() => import('../../components/AutoScheduler/AutoScheduler'));
const RoomManagement = React.lazy(() => import('../management/RoomManagement'));
const FacultyManagement = React.lazy(() => import('../management/FacultyManagement'));
const SubjectManagement = React.lazy(() => import('../management/SubjectManagement'));
const TermManagement = React.lazy(() => import('../management/TermManagement'));
const ScheduleViewer = React.lazy(() => import('../management/ScheduleViewer'));
const SectionManagement = React.lazy(() => import('../management/SectionManagement'));
const ScheduleHistory = React.lazy(() => import('../management/ScheduleHistory'));
const Profile = React.lazy(() => import('../../components/Profile/Profile'));
const Settings = React.lazy(() => import('../Settings/Settings'));
const Chatbot = React.lazy(() => import('../../components/Chatbot/Chatbot'));
const ActivityLog = React.lazy(() => import('../management/ActivityLog'));
const DepartmentManagement = React.lazy(() => import('../management/DepartmentManagement'));
const CourseManagement = React.lazy(() => import('../management/CourseManagement'));
const RoomAvailability = React.lazy(() => import('../management/RoomAvailability'));
const FacultyAvailability = React.lazy(() => import('../management/FacultyAvailability'));
const RecycleBin = React.lazy(() => import('../management/RecycleBin'));
const TeachingLoadManagement = React.lazy(() => import('../management/TeachingLoadManagement'));

// Suspense fallback for lazy-loaded tabs
const TabLoader = () => (
  <div style={{ display: 'flex', flexDirection: 'column', justifyContent: 'center', alignItems: 'center', padding: '100px 0', gap: '16px' }}>
    <div className="loading-logo-wrapper">
      <img
        src="/logo.png?v=1"
        alt="Loading"
        className="loading-logo-img"
        onError={e => e.currentTarget.src = 'https://upload.wikimedia.org/wikipedia/en/8/8e/Capiz_State_University_logo.png'}
      />
    </div>
    <div className="loading-text">
      Loading Module
      <span className="loading-dots" style={{ marginLeft: '4px' }}>
        <span></span><span></span><span></span>
      </span>
    </div>
  </div>
);

// Dashboard
const Dashboard = ({ user, onLogout, onUpdateUser }) => {
  const LOGO_SRC = '/logo.png?v=1';
  const FALLBACK_LOGO = 'https://upload.wikimedia.org/wikipedia/en/8/8e/Capiz_State_University_logo.png';

  // --- ROLE IDENTIFICATION ---
  const userRole = (user?.role || '').toLowerCase().trim();
  const isAdmin = userRole === 'admin' || userRole === 'department head';
  const isFaculty = userRole === 'faculty';
  const isStudent = !isAdmin && !isFaculty;

  const navigate = useNavigate();
  const location = useLocation();
  const pathParts = location.pathname.split('/');
  const activeTab = pathParts[2] || (isStudent ? 'view-schedules' : 'dashboard');
  const { confirm, prompt } = useGlobalDialog();

  // Handle user's preferred default landing tab on direct session visit to /dashboard
  const hasResolvedLandingTab = useRef(false);
  useEffect(() => {
    if (!hasResolvedLandingTab.current) {
      hasResolvedLandingTab.current = true;
      if (!pathParts[2]) {
        try {
          const prefTab = localStorage.getItem('smartsched_pref_default_tab') || user?.settings?.defaultTab;
          if (prefTab && prefTab !== 'dashboard') {
            if (prefTab === 'workload' && !isFaculty && !isAdmin) return;
            if (prefTab === 'schedule' && !isAdmin) return;
            navigate(`/dashboard/${prefTab}`, { replace: true });
          }
        } catch (e) {
          console.warn('[Dashboard] Error resolving default landing tab:', e);
        }
      }
    }
  }, [pathParts, user, isFaculty, isAdmin, navigate]);

  const setActiveTab = (tab, state) => {
    if (tab === activeTab && !state) return;
    if (tab === 'dashboard') {
      navigate('/dashboard', state ? { state } : undefined);
    } else {
      navigate(`/dashboard/${tab}`, state ? { state } : undefined);
    }
  };

  // UI state
  const [isManageDataOpen, setIsManageDataOpen] = useState(true);
  const [isSidebarCollapsed, setIsSidebarCollapsed] = useState(false);
  const [isScheduleFormOpen, setIsScheduleFormOpen] = useState(false);
  const [targetProfileUsername, setTargetProfileUsername] = useState(null);
  const [assignmentOriginTab, setAssignmentOriginTab] = useState(null);
  const [isFabHidden, setIsFabHidden] = useState(false);
  const [isMobile, setIsMobile] = useState(window.innerWidth <= 768);

  const sidebarRef = useRef(null);
  const overlayRef = useRef(null);
  const isMobileMenuOpenRef = useRef(false);
  const isScheduleFormOpenRef = useRef(false);

  useEffect(() => {
    isScheduleFormOpenRef.current = isScheduleFormOpen;
  }, [isScheduleFormOpen]);

  // Toggle mobile sidebar via refs/DOM classes to avoid re-rendering Dashboard on open/close
  const setMobileMenuOpen = useCallback((nextOpen) => {
    const resolved = typeof nextOpen === 'function'
      ? nextOpen(isMobileMenuOpenRef.current)
      : Boolean(nextOpen);

    isMobileMenuOpenRef.current = resolved;

    const sidebarEl = sidebarRef.current;
    const overlayEl = overlayRef.current;

    if (sidebarEl) {
      sidebarEl.classList.remove('dragging');
      sidebarEl.style.transform = '';
      sidebarEl.classList.toggle('open', resolved);
      sidebarEl.dataset.mobileOpen = resolved ? 'true' : 'false';
    }
    if (overlayEl) {
      overlayEl.classList.remove('dragging');
      overlayEl.style.opacity = '';
      overlayEl.style.pointerEvents = '';
      overlayEl.classList.toggle('active', resolved);
      overlayEl.dataset.mobileOpen = resolved ? 'true' : 'false';
    }
  }, []);

  // Auto-expand Academic Data menu if an academic entity tab is active
  useEffect(() => {
    const academicTabs = ['departments', 'courses', 'sections', 'subjects', 'faculty', 'rooms', 'terms'];
    if (academicTabs.includes(activeTab)) {
      setIsManageDataOpen(true);
    }
  }, [activeTab]);

  // Term selection
  const [activeSemester, setActiveSemester] = useState(SEMESTERS[0]);
  const [activeSchoolYear, setActiveSchoolYear] = useState(SCHOOL_YEARS[1]);

  // Centralized data from Firestore
  const data = useFirestoreData(activeSemester, activeSchoolYear, isAdmin);
  const {
    rooms, professors, subjects, sections,
    schedules, enrichedSchedules, scheduleHistory,
    departments, courses,
    availableSemesters, availableSchoolYears, publishedTerms, setPublishedTerms,
    hideUserOfficialDetails,
  } = data;

  const setActiveTabRef = useRef(setActiveTab);
  setActiveTabRef.current = setActiveTab;

  // Responsive handler
  useEffect(() => {
    const handleResize = () => {
      const mobile = window.innerWidth <= 768;
      setIsMobile(mobile);
      if (!mobile && isMobileMenuOpenRef.current) {
        setMobileMenuOpen(false);
      }
    };
    const handleTabChangeEvent = (e) => {
      if (e.detail) setActiveTabRef.current(e.detail);
    };
    window.addEventListener('resize', handleResize);
    window.addEventListener('change-tab', handleTabChangeEvent);
    return () => {
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('change-tab', handleTabChangeEvent);
    };
}, [setMobileMenuOpen]);

  const handleTabClick = (tab) => {
    setMobileMenuOpen(false);
    setActiveTab(tab);
  };

  const handleLogoutClick = async () => {
    const isConfirmed = await confirm({
      title: 'Log Out?',
      text: 'Are you sure you want to log out of your account?',
      icon: 'logout',
      confirmButtonText: 'Log Out',
      cancelButtonText: 'Cancel',
      isDestructive: true,
    });
    if (isConfirmed) {
      setMobileMenuOpen(false);
      await onLogout();
    }
  };

  const handleAutoScheduleAction = async (mode) => {
    setIsFabHidden(true);
    const result = await showAutoScheduleModal(mode, { professors, rooms, sections }, { confirm, prompt });
    setIsFabHidden(false);
    if (result) {
      setActiveTab('schedule');
      setTimeout(() => {
        window.dispatchEvent(new CustomEvent('execute-autoscheduler', { detail: result }));
      }, 100);
    }
  };

  // --- Mobile Swipe Gesture for Sidebar (GPU-composited interactive drag) ---
  useEffect(() => {
    const EDGE_ZONE = 68;
    const SLOP = 8;
    const VELOCITY_THRESHOLD = 0.32;
    const MIN_FLICK_DISTANCE = 24;
    const DEFAULT_SIDEBAR_WIDTH = 220;

    let tracking = false;
    let isDragging = false;
    let gestureMode = null; // 'open-left' | 'open-right' | 'close'
    let startX = 0;
    let startY = 0;
    let lastX = 0;
    let lastTime = 0;
    let velocityX = 0;
    let sidebarWidth = DEFAULT_SIDEBAR_WIDTH;
    let latestProgress = 0;
    let rafId = 0;

    const hasScrollableHorizontalAncestor = (target, diffX) => {
      let el = target instanceof Element ? target : null;
      while (el && el !== document.body) {
        if (el.scrollWidth > el.clientWidth + 2) {
          const overflowX = window.getComputedStyle(el).overflowX;
          if (overflowX === 'auto' || overflowX === 'scroll') {
            if (diffX > 0 && el.scrollLeft > 1) return true;
            if (diffX < 0 && el.scrollLeft + el.clientWidth < el.scrollWidth - 1) return true;
          }
        }
        el = el.parentElement;
      }
      return false;
    };

    const resetDragState = () => {
      if (rafId) {
        cancelAnimationFrame(rafId);
        rafId = 0;
      }
      tracking = false;
      isDragging = false;
      gestureMode = null;
      sidebarRef.current?.classList.remove('dragging');
      overlayRef.current?.classList.remove('dragging');
    };

    const applyDragFrame = () => {
      rafId = 0;
      if (!isDragging) return;
      const sidebarEl = sidebarRef.current;
      const overlayEl = overlayRef.current;
      const translateX = (latestProgress - 1) * sidebarWidth;
      if (sidebarEl) {
        sidebarEl.style.transform = `translate3d(${translateX.toFixed(1)}px, 0, 0)`;
      }
      if (overlayEl) {
        overlayEl.style.opacity = latestProgress.toFixed(3);
      }
    };

    const handleTouchStart = (e) => {
      if (window.innerWidth > 768) return;
      if (e.touches.length !== 1) {
        if (isDragging) setMobileMenuOpen(isMobileMenuOpenRef.current);
        resetDragState();
        return;
      }

      const target = e.target instanceof Element ? e.target : null;
      if (
        isScheduleFormOpenRef.current ||
        target?.closest('.chatbot-container, .speed-dial-wrapper, input, textarea, select, [role="slider"]') ||
        document.querySelector('.modal-overlay, .hub-modal-overlay, .dialog-overlay, .swal2-container')
      ) {
        tracking = false;
        return;
      }

      const touch = e.touches[0];
      startX = touch.clientX;
      startY = touch.clientY;
      lastX = startX;
      lastTime = performance.now();
      velocityX = 0;

      if (isMobileMenuOpenRef.current) {
        gestureMode = 'close';
        tracking = true;
      } else if (startX <= EDGE_ZONE) {
        gestureMode = 'open-left';
        tracking = true;
      } else if (startX >= window.innerWidth - EDGE_ZONE) {
        gestureMode = 'open-right';
        tracking = true;
      } else {
        gestureMode = null;
        tracking = false;
      }
    };

      const handleTouchMove = (e) => {
        if (!tracking || e.touches.length !== 1) return;
        const touch = e.touches[0];
        const curX = touch.clientX;
        const curY = touch.clientY;
        const dx = curX - startX;
        const dy = curY - startY;

        const now = performance.now();
        const dt = now - lastTime;
        if (dt > 0) {
          const instV = (curX - lastX) / dt;
          velocityX = velocityX * 0.4 + instV * 0.6;
        }
        lastX = curX;
        lastTime = now;

            if (!isDragging) {
              if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) {
                tracking = false;
                return;
              }
                if (Math.abs(dx) < SLOP) return;

                if (gestureMode === 'open-left' && dx <= 0) { tracking = false; return; }
                if (gestureMode === 'open-right' && dx >= 0) { tracking = false; return; }
                if (gestureMode === 'close' && dx >= 0) { tracking = false; return; }

                if (gestureMode !== 'close' && hasScrollableHorizontalAncestor(e.target, dx)) {
                  tracking = false;
                  return;
                }

                  isDragging = true;
                  sidebarWidth = sidebarRef.current?.offsetWidth || DEFAULT_SIDEBAR_WIDTH;
                  sidebarRef.current?.classList.add('dragging');
                  overlayRef.current?.classList.add('dragging');
                  if (overlayRef.current) {
                    overlayRef.current.style.pointerEvents = 'auto';
                  }
                }

                if (gestureMode === 'open-left') {
                  latestProgress = Math.max(0, Math.min(1, dx / sidebarWidth));
                } else if (gestureMode === 'open-right') {
                  latestProgress = Math.max(0, Math.min(1, (-dx) / sidebarWidth));
                } else {
                  latestProgress = Math.max(0, Math.min(1, 1 + dx / sidebarWidth));
                }

                if (!rafId) {
                  rafId = requestAnimationFrame(applyDragFrame);
                }
              };

              const finishGesture = (e, cancelled = false) => {
                if (!tracking) return;
                tracking = false;

                if (!isDragging) {
                  if (rafId) {
                    cancelAnimationFrame(rafId);
                    rafId = 0;
                  }
                  if (!cancelled && e?.changedTouches?.length) {
                    const endX = e.changedTouches[0].clientX;
                    const endY = e.changedTouches[0].clientY;
                    const diffX = endX - startX;
                    const diffY = endY - startY;
                    if (Math.abs(diffX) > Math.abs(diffY) * 1.15 && Math.abs(diffX) > 36) {
                      if (gestureMode === 'open-left' && diffX > 36 && !hasScrollableHorizontalAncestor(e.target, diffX)) {
                        setMobileMenuOpen(true);
                      } else if (gestureMode === 'open-right' && diffX < -36 && !hasScrollableHorizontalAncestor(e.target, diffX)) {
                        setMobileMenuOpen(true);
                      } else if (gestureMode === 'close' && diffX < -36) {
                        setMobileMenuOpen(false);
                      }
                    }
                  }
                  gestureMode = null;
                  return;
                }

                if (rafId) {
                  cancelAnimationFrame(rafId);
                  rafId = 0;
                  applyDragFrame();
                }
                // Lock current dragged transform as transition start point before removing .dragging
                void sidebarRef.current?.offsetWidth;

                isDragging = false;
                const endX = e?.changedTouches?.[0]?.clientX ?? lastX;
                const totalDx = endX - startX;

                let shouldOpen = isMobileMenuOpenRef.current;
                if (!cancelled) {
                  if (gestureMode === 'open-left') {
                    shouldOpen = (velocityX > VELOCITY_THRESHOLD && totalDx > MIN_FLICK_DISTANCE) || latestProgress >= 0.28;
                  } else if (gestureMode === 'open-right') {
                    shouldOpen = (velocityX < -VELOCITY_THRESHOLD && -totalDx > MIN_FLICK_DISTANCE) || latestProgress >= 0.28;
                  } else if (gestureMode === 'close') {
                    shouldOpen = !((velocityX < -VELOCITY_THRESHOLD && -totalDx > MIN_FLICK_DISTANCE) || latestProgress <= 0.72);
                  }
                }

                gestureMode = null;
                setMobileMenuOpen(shouldOpen);
              };

              const handleTouchEnd = (e) => finishGesture(e, false);
              const handleTouchCancel = (e) => finishGesture(e, true);

              window.addEventListener('touchstart', handleTouchStart, { passive: true });
              window.addEventListener('touchmove', handleTouchMove, { passive: true });
              window.addEventListener('touchend', handleTouchEnd, { passive: true });
              window.addEventListener('touchcancel', handleTouchCancel, { passive: true });

              return () => {
                resetDragState();
                window.removeEventListener('touchstart', handleTouchStart);
                window.removeEventListener('touchmove', handleTouchMove);
                window.removeEventListener('touchend', handleTouchEnd);
                window.removeEventListener('touchcancel', handleTouchCancel);
              };
}, [setMobileMenuOpen]);

// CRUD wrappers (delegate to services)

// Log login once per browser session
useEffect(() => {
  const SESSION_KEY = `smartsched_login_logged_${user?.username}`;
  if (user && !sessionStorage.getItem(SESSION_KEY)) {
    // Mark immediately to prevent the Strict Mode double-invocation
    sessionStorage.setItem(SESSION_KEY, '1');
    logActivity({ user, action: LOG_ACTIONS.LOGIN, details: `${user.name || user.username} signed in as ${user.role}` });
  }
  // eslint-disable-next-line react-hooks/exhaustive-deps
}, []);

const handleAddSchedule = async (newSchedule, scheduleMode = 'standard') => {
  const res = await addSchedule(newSchedule, enrichedSchedules, rooms, activeSemester, activeSchoolYear, isAdmin, scheduleMode);
  if (res?.ok !== false) {
    triggerSoundFeedback();
    logActivity({
      user,
      action: LOG_ACTIONS.ADD_SCHEDULE,
      details: `Added schedule: ${newSchedule.subject?.code || 'Subject'} (${newSchedule.section?.name || 'Section'}) on ${newSchedule.day} in ${newSchedule.room?.name || 'Room'}`
    });
  }
  return res;
};

const handleUpdateSchedule = async (scheduleId, newDay, newTimeSlot, newHours) => {
  const sched = schedules.find(s => String(s.id) === String(scheduleId)) || enrichedSchedules.find(s => String(s.id) === String(scheduleId));
  const res = await updateSchedule(scheduleId, newDay, newTimeSlot, schedules, enrichedSchedules, rooms, isAdmin, newHours);
  if (res?.ok !== false) {
    triggerSoundFeedback();
    logActivity({
      user,
      action: LOG_ACTIONS.UPDATE_SCHEDULE,
      details: `Moved schedule: ${sched?.subject?.code || 'Subject'} (${sched?.section?.name || 'Section'}) to ${newDay} (${newTimeSlot?.customLabel || newTimeSlot?.label || 'slot'})`
    });
  }
  return res;
};

const handleRemoveSchedule = async (scheduleId) => {
  const sched = schedules.find(s => String(s.id) === String(scheduleId)) || enrichedSchedules.find(s => String(s.id) === String(scheduleId));
  const res = await removeSchedule(scheduleId, isAdmin);
  if (res?.ok !== false) {
    logActivity({
      user,
      action: LOG_ACTIONS.DELETE_SCHEDULE,
      details: `Deleted schedule: ${sched?.subject?.code || 'Subject'} (${sched?.section?.name || 'Section'}) on ${sched?.day || 'Day'}`
    });
  }
  return res;
};

const handleRemoveSchedulesBatch = async (scheduleIds) => {
  const res = await removeSchedulesBatch(scheduleIds, isAdmin);
  if (res?.ok !== false) {
    logActivity({
      user,
      action: LOG_ACTIONS.BATCH_DELETE_SCHEDULES,
      details: `Batch deleted ${scheduleIds.length} schedule entries`
    });
  }
  return res;
};

const handleAddSchedulesBatch = async (newSchedules, scheduleMode, options = {}) => {
  const res = await addSchedulesBatch(newSchedules, enrichedSchedules, rooms, activeSemester, activeSchoolYear, isAdmin, scheduleMode, options);
  if (res?.ok !== false) {
    triggerSoundFeedback();
    logActivity({
      user,
      action: LOG_ACTIONS.AUTO_SCHEDULE,
      details: `Batch scheduled ${newSchedules.length} classes for ${activeSemester} (${activeSchoolYear})`
    });
  }
  return res;
};

const handleClearAllSchedules = async () => {
  const res = await clearAllSchedules(activeSemester, activeSchoolYear);
  logActivity({
    user,
    action: LOG_ACTIONS.CLEAR_SCHEDULES,
    details: `Cleared all schedules for ${activeSemester} (${activeSchoolYear})`
  });
  return res;
};

const handleLogHistory = async (historyData) => {
  return logScheduleHistory(historyData, isAdmin);
};

const handleToggleHideUserOfficialDetails = useCallback(async (nextValue) => {
  if (!isAdmin) {
    toast.error('Not authorized.');
    return { ok: false, error: 'Not authorized.' };
  }
  const targetVal = Boolean(nextValue);
  try {
    const docRef = doc(db, 'meta', 'settings');
    const snap = await getDoc(docRef);
    if (!snap.exists()) {
      await setDoc(docRef, {
        semesters: availableSemesters,
        schoolYears: availableSchoolYears,
        publishedTerms,
        hideUserOfficialDetails: targetVal,
      });
    } else {
      await updateDoc(docRef, { hideUserOfficialDetails: targetVal });
    }
    logActivity({
      user,
      action: LOG_ACTIONS.UPDATE_TERM,
      details: `${targetVal ? 'Enabled' : 'Disabled'} hiding ISO document code and signatory names in User Mode`,
    });
    toast.success(
      targetVal
        ? 'User Mode: ISO Doc. Code & Signatories hidden.'
        : 'User Mode: ISO Doc. Code & Signatories visible.'
    );
    return { ok: true };
  } catch (err) {
    console.error('Failed to update User Mode visibility setting:', err);
    const message = err?.message || 'Failed to update User Mode setting.';
    toast.error(message);
    return { ok: false, error: message };
  }
}, [isAdmin, availableSemesters, availableSchoolYears, publishedTerms, user]);

// Validator object (passed to child components)
const schedulerContext = { professors, rooms, subjects, sections, activeSchedules: enrichedSchedules };

const validator = {
  validateAssignment: (room, professor, subject, section, day, timeSlot, scheduleMode = 'standard', hours, component) =>
    validateScheduleEntry({ room, professor, subject, section, day, timeSlot, scheduleMode, hours, component, allowNonSpecialized: true }, enrichedSchedules, rooms),
  addSchedule: (room, professor, subject, section, day, timeSlot, hours, component) => ({
    schedule: { room, professor, subject, section, day, timeSlot, semester: activeSemester, schoolYear: activeSchoolYear, hours, component }
  }),
  clearAllSchedules: handleClearAllSchedules,
  removeSchedulesBatch: handleRemoveSchedulesBatch,
  addSchedulesBatch: (schedules, scheduleMode, options) => handleAddSchedulesBatch(schedules, scheduleMode, options),
  autoScheduleForSection: (sectionId, constraints, options) =>
    autoScheduleForSection(sectionId, schedulerContext, constraints, async () => ({ ok: true }), activeSemester, options),
  autoScheduleForRoom: (roomId, constraints, options) =>
    autoScheduleForRoom(roomId, schedulerContext, constraints, async () => ({ ok: true }), activeSemester, options),
  autoScheduleForFaculty: (professorId, constraints, options) =>
    autoScheduleForFaculty(professorId, schedulerContext, constraints, async () => ({ ok: true }), activeSemester, options),
  autoScheduleFull: (constraints, options) =>
    autoScheduleFull(schedulerContext, constraints, async () => ({ ok: true }), activeSemester, options),
};

const firstName = user?.name?.split?.(/\s+/)?.[0] ?? 'there';

const displaySchedules = useMemo(() => {
  return (!isAdmin && publishedTerms[`${activeSemester}_${activeSchoolYear}`] !== true) ? [] : enrichedSchedules;
}, [isAdmin, publishedTerms, activeSemester, activeSchoolYear, enrichedSchedules]);

// Render
return (
  <div className={`smartsched-container ${isSidebarCollapsed ? 'sidebar-collapsed' : ''}`}>

    {/* Animated background */}
    <div className="mesh-bg"></div>

    {/* Mobile Drawer Backdrop Overlay */}
      <div
      ref={overlayRef}
      className="sidebar-overlay"
      onClick={() => setMobileMenuOpen(false)}
      aria-hidden="true"
    />

    {/* Sidebar */}
      <aside ref={sidebarRef} className={`sidebar ${isSidebarCollapsed ? 'collapsed' : ''}`}>

        {/* Mobile Close Button */}
        <button
          type="button"
          className="sidebar-mobile-close-btn"
          onClick={() => setMobileMenuOpen(false)}
          title="Close Menu"
          aria-label="Close Menu"
        >
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
            <line x1="18" y1="6" x2="6" y2="18"></line>
            <line x1="6" y1="6" x2="18" y2="18"></line>
          </svg>
        </button>

        {/* Logo block */}
        <div className="sidebar-logo-block" style={{ padding: '28px 20px 24px', borderBottom: '1px solid rgba(255, 255, 255, 0.06)', textAlign: 'center' }}>
          <img
            src={LOGO_SRC}
            alt="CAPSU Logo"
            className="dashboard-logo"
            onError={e => {
              if (e.currentTarget.src !== FALLBACK_LOGO) {
                e.currentTarget.src = FALLBACK_LOGO;
              }
            }}
          />
          {!isSidebarCollapsed && (
            <>
              <div className="sidebar-title" style={{
                fontWeight: 900,
                fontSize: '1.25rem',
                letterSpacing: '0.12em',
                color: '#ffffff',
                textShadow: '0 2px 12px rgba(255,255,255,0.3)'
              }}>
                SMARTSCHED
              </div>
              <span className="sidebar-role-badge" style={{
                display: 'inline-block', marginTop: 10,
                fontSize: '0.75rem', padding: '6px 18px', borderRadius: '20px',
                background: isAdmin ? '#2f2c68' : 'rgba(2,185,116,0.2)',
                color: '#fff', fontWeight: 600, letterSpacing: '0.04em',
                border: isAdmin ? 'none' : '1px solid rgba(2,185,116,0.2)',
              }}>
                {user?.role}
              </span>
            </>
          )}
        </div>

        {/* Nav */}
        <nav className="sidebar-nav">
          <ul style={{ margin: 0, padding: 0 }}>
            {/* OVERVIEW SECTION (Most Important) */}
            <div className="nav-section-title">Overview</div>
            {!isStudent && (
              <NavItem
                label="Dashboard"
                iconPath={NAV_ICONS.dashboard}
                active={activeTab === 'dashboard'}
                onClick={() => handleTabClick('dashboard')}
              />
            )}
            <NavItem
              label="View Schedules"
              iconPath={NAV_ICONS.viewSchedules}
              active={activeTab === 'view-schedules'}
              onClick={() => handleTabClick('view-schedules')}
            />

            {(isAdmin || isFaculty) && (
              <>
                {/* SCHEDULING OPERATIONS */}
                <div className="nav-section-title">Scheduling</div>
                {isAdmin && (
                  <>
                    <NavItem
                      label="Create Schedule"
                      iconPath={NAV_ICONS.schedule}
                      active={activeTab === 'schedule'}
                      onClick={() => handleTabClick('schedule')}
                    />
                    <NavItem
                      label="Teaching Load Management"
                      iconPath={NAV_ICONS.assignments}
                      active={activeTab === 'assignments'}
                      onClick={() => {
                        setAssignmentOriginTab(null);
                        handleTabClick('assignments');
                      }}
                    />
                  </>
                )}
                <NavItem
                  label="Faculty Workload"
                  iconPath={NAV_ICONS.workload}
                  active={activeTab === 'workload'}
                  onClick={() => handleTabClick('workload')}
                />
                <NavItem
                  label="Room Availability"
                  iconPath={NAV_ICONS.roomAvailability}
                  active={activeTab === 'availability'}
                  onClick={() => handleTabClick('availability')}
                />
                <NavItem
                  label="Faculty Availability"
                  iconPath={NAV_ICONS.facultyAvailability}
                  active={activeTab === 'faculty-availability'}
                  onClick={() => handleTabClick('faculty-availability')}
                />
                {isAdmin && (
                  <NavItem
                    label="Schedule History"
                    iconPath={NAV_ICONS.history}
                    active={activeTab === 'history'}
                    onClick={() => handleTabClick('history')}
                  />
                )}
              </>
            )}

            {isAdmin && (
              <>
                {/* ACADEMIC DATA */}
                <div className="nav-section-title">Academic Data</div>
                <NavItem
                  label={`Academic Records ${isManageDataOpen ? '▾' : '▸'}`}
                  iconPath={NAV_ICONS.manage}
                  onClick={() => setIsManageDataOpen((o) => !o)}
                />
                {isManageDataOpen && (
                  <div className="nav-sub-group">
                    <NavItem
                      label="Departments"
                      iconPath={NAV_ICONS.rooms}
                      active={activeTab === 'departments'}
                      onClick={() => handleTabClick('departments')}
                      indent
                    />
                    <NavItem
                      label="Courses / Programs"
                      iconPath={NAV_ICONS.subjects}
                      active={activeTab === 'courses'}
                      onClick={() => handleTabClick('courses')}
                      indent
                    />
                    <NavItem
                      label="Sections"
                      iconPath={NAV_ICONS.sections}
                      active={activeTab === 'sections'}
                      onClick={() => handleTabClick('sections')}
                      indent
                    />
                    <NavItem
                      label="Subject Management"
                      iconPath={NAV_ICONS.subjects}
                      active={activeTab === 'subjects'}
                      onClick={() => handleTabClick('subjects')}
                      indent
                    />
                    <NavItem
                      label="Faculty Profiles"
                      iconPath={NAV_ICONS.faculty}
                      active={activeTab === 'faculty'}
                      onClick={() => handleTabClick('faculty')}
                      indent
                    />
                    <NavItem
                      label="Room List"
                      iconPath={NAV_ICONS.rooms}
                      active={activeTab === 'rooms'}
                      onClick={() => handleTabClick('rooms')}
                      indent
                    />
                    <NavItem
                      label="Semesters & Years"
                      iconPath={NAV_ICONS.calendar}
                      active={activeTab === 'terms'}
                      onClick={() => handleTabClick('terms')}
                      indent
                    />
                  </div>
                )}

                {/* SYSTEM & ADMINISTRATION */}
                <div className="nav-section-title">Administration</div>
                <NavItem
                  label="User Management"
                  iconPath={NAV_ICONS.users}
                  active={activeTab === 'users'}
                  onClick={() => handleTabClick('users')}
                />
                <NavItem
                  label="Activity Log"
                  iconPath={NAV_ICONS.activityLog}
                  active={activeTab === 'activity-log'}
                  onClick={() => handleTabClick('activity-log')}
                />
                <NavItem
                  label="Recycle Bin"
                  iconPath={NAV_ICONS.recycleBin}
                  active={activeTab === 'recycle-bin'}
                  onClick={() => handleTabClick('recycle-bin')}
                />
              </>
            )}
          </ul>

          {/* Divider + Account */}
          <div className="nav-section-divider" />
          <ul style={{ margin: 0, padding: 0 }}>
            <div className="nav-section-title">Account</div>
            <NavItem
              label="Profile"
              iconPath={NAV_ICONS.users}
              active={activeTab === 'profile'}
              onClick={() => {
                setTargetProfileUsername(null);
                handleTabClick('profile');
              }}
            />
            <NavItem
              label="Settings"
              iconPath={NAV_ICONS.settings}
              active={activeTab === 'settings'}
              onClick={() => handleTabClick('settings')}
            />
            <NavItem label="Log Out" iconPath={NAV_ICONS.logout} danger onClick={handleLogoutClick} />
          </ul>
        </nav>


      </aside>

      {/* Main content */}
      <div className="main-content">

        {/* Top Bar */}
        <header style={{
          position: 'relative',
          zIndex: 100,
          display: 'flex', justifyContent: 'space-between', alignItems: 'center',
          flexWrap: 'wrap', gap: '16px',
          padding: '4px 0 20px',
          borderBottom: '1px solid rgba(255, 255, 255, 0.08)',
          marginBottom: '28px',
        }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 14, minWidth: 0, flex: '1 1 auto' }}>
            <button
              className="sidebar-toggle-btn"
              onClick={() => setIsSidebarCollapsed(c => !c)}
              title={isSidebarCollapsed ? 'Show Sidebar' : 'Hide Sidebar'}
              style={{ flexShrink: 0 }}
            >
              <Icon d={NAV_ICONS.menu} size={20} />
            </button>
            {isMobile && (
              <img
                src={LOGO_SRC}
                alt="CAPSU Logo"
                className="dashboard-mobile-header-logo"
                onError={e => {
                  if (e.currentTarget.src !== FALLBACK_LOGO) {
                    e.currentTarget.src = FALLBACK_LOGO;
                  }
                }}
              />
            )}
            <div style={{ minWidth: 0 }}>
              <p style={{ margin: 0, fontSize: '0.76rem', color: 'rgba(255, 255, 255, 0.5)', fontWeight: 500, letterSpacing: '0.04em', textTransform: 'uppercase' }}>
                Capiz State University · Mambusao Satellite College
              </p>
              <h1 style={{ margin: '4px 0 0', fontSize: '1.5rem', fontWeight: 800, color: '#ffffff', letterSpacing: '-0.01em', wordBreak: 'break-word' }}>
                Welcome, {firstName} <span style={{ fontSize: '1.3rem' }}>👋</span>
              </h1>
            </div>
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: 12, flexWrap: 'wrap', maxWidth: '100%' }}>
            <div style={{
              display: 'flex', gap: '8px', alignItems: 'center',
              background: 'rgba(255, 255, 255, 0.08)',
              backdropFilter: 'blur(12px)',
              padding: '8px 16px',
              borderRadius: '10px',
              border: '1px solid rgba(255, 255, 255, 0.12)',
              transition: 'background 0.2s ease',
              maxWidth: '100%',
              boxSizing: 'border-box',
            }}>
              <CustomDropdown
                options={availableSemesters}
                value={activeSemester}
                onChange={setActiveSemester}
                title="Select Semester"
                alignRight={false}
              />

              <span style={{ color: 'rgba(255,255,255,0.2)', fontSize: '0.9rem', margin: '0 2px' }}>|</span>

              <CustomDropdown
                options={availableSchoolYears}
                value={activeSchoolYear}
                onChange={setActiveSchoolYear}
                title="Select School Year"
                alignRight={true}
              />
            </div>

            {/* Quick Settings Shortcut */}
            <button
              type="button"
              className="settings-toggle-header-btn"
              onClick={() => handleTabClick('settings')}
              title="User Account & System Settings"
              aria-label="Settings"
              style={{
                background: activeTab === 'settings' ? 'var(--accent-primary)' : 'rgba(255, 255, 255, 0.08)',
                border: '1px solid rgba(255, 255, 255, 0.12)',
                color: '#ffffff',
                width: '38px',
                height: '38px',
                borderRadius: '10px',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                transition: 'all 0.2s ease',
                flexShrink: 0,
              }}
            >
              <Icon d={NAV_ICONS.settings} size={18} />
            </button>

              <button className="mobile-menu-btn" onClick={() => setMobileMenuOpen(o => !o)}>
                <Icon d={NAV_ICONS.menu} size={22} />
              </button>
          </div>
        </header>

        {/* Dashboard Tab */}
        {!isStudent && activeTab === 'dashboard' && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>

            {/* KPI row */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: '16px' }}>
              <KpiTile
                label="Faculty Members"
                value={professors.length}
                iconPath={NAV_ICONS.faculty}
                color="#0288d1"
                onClick={isAdmin ? () => handleTabClick('faculty') : undefined}
              />
              <KpiTile
                label="Rooms"
                value={rooms.length}
                iconPath={NAV_ICONS.rooms}
                color="#7c3aed"
                onClick={isAdmin ? () => handleTabClick('rooms') : undefined}
              />
              <KpiTile
                label="Sections"
                value={sections.length}
                iconPath={NAV_ICONS.sections}
                color="#059669"
                onClick={isAdmin ? () => handleTabClick('sections') : undefined}
              />
              <KpiTile
                label="Scheduled Classes"
                value={displaySchedules.length}
                iconPath={NAV_ICONS.schedule}
                color="#d97706"
                onClick={() => handleTabClick('view-schedules')}
              />
            </div>

            {/* Admin preview cards */}
            {isAdmin && (
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: '18px' }}>
                {/* Faculty preview */}
                <div className="card" style={{ padding: '22px' }}>
                  <div className="card-header" style={{ marginBottom: '14px' }}>
                    <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        width: 28, height: 28, borderRadius: '8px',
                        background: 'linear-gradient(135deg, #0288d1, #4fc3f7)',
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        color: '#fff', boxShadow: '0 2px 8px rgba(2,136,209,0.25)'
                      }}>
                        <Icon d={NAV_ICONS.faculty} size={14} />
                      </span>
                      Faculty Profiles
                    </h3>
                    <button className="widget-view-all-btn" onClick={() => setActiveTab('faculty')}>
                      View All
                    </button>
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Department</th>
                        <th style={{ textAlign: 'center' }}>Max Units</th>
                      </tr>
                    </thead>
                    <tbody>
                      {professors.slice(0, 3).map(p => (
                        <tr key={p.id}>
                          <td data-label="Name" style={{ fontWeight: 600 }}>{p.name}</td>
                          <td data-label="Department">
                            <span style={{
                              fontSize: '0.78rem',
                              padding: '2px 8px',
                              borderRadius: 6,
                              background: '#EEF2FF',
                              color: '#5645EE',
                              fontWeight: 600
                            }}>
                              {p.department}
                            </span>
                          </td>
                          <td data-label="Max Units" style={{ textAlign: 'center', fontWeight: 600 }}>
                            {getProfessorMaxUnits(p)}
                          </td>
                        </tr>
                      ))}
                      {professors.length === 0 && (
                        <tr>
                          <td colSpan={3} style={{ textAlign: 'center', padding: '18px 0', color: 'var(--text-muted)' }}>
                            No faculty members found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  {professors.length > 3 && (
                    <p style={{ margin: '14px 0 0', fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'right', fontWeight: 500 }}>
                      +{professors.length - 3} more faculty
                    </p>
                  )}
                </div>

                {/* Rooms preview */}
                <div className="card" style={{ padding: '22px' }}>
                  <div className="card-header" style={{ marginBottom: '14px' }}>
                    <h3 className="card-title" style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span style={{
                        width: 28, height: 28, borderRadius: '8px',
                        background: 'linear-gradient(135deg, #7c3aed, #a78bfa)',
                        display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                        color: '#fff', boxShadow: '0 2px 8px rgba(124,58,237,0.25)'
                      }}>
                        <Icon d={NAV_ICONS.rooms} size={14} />
                      </span>
                      Room List
                    </h3>
                    <button className="widget-view-all-btn" onClick={() => setActiveTab('rooms')}>
                      View All
                    </button>
                  </div>
                  <table className="data-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Type</th>
                        <th style={{ textAlign: 'center' }}>Lab?</th>
                      </tr>
                    </thead>
                    <tbody>
                      {rooms.slice(0, 3).map(r => (
                        <tr key={r.id}>
                          <td data-label="Name" style={{ fontWeight: 600 }}>{r.name}</td>
                          <td data-label="Type">
                            <span style={{ textTransform: 'uppercase', fontSize: '0.75rem', color: 'var(--text-muted)', fontWeight: 600, letterSpacing: '0.03em' }}>
                              {r.type}
                            </span>
                          </td>
                          <td data-label="Lab?" style={{ textAlign: 'center' }}>
                            <span style={{
                              fontSize: '0.73rem',
                              padding: '3px 10px',
                              borderRadius: 20,
                              fontWeight: 700,
                              background: r.hasComputers ? 'linear-gradient(135deg, #E6F8F0, #D1FAE5)' : '#F1F5F9',
                              color: r.hasComputers ? '#059669' : '#94a3b8',
                            }}>
                              {r.hasComputers ? '✓ Yes' : 'No'}
                            </span>
                          </td>
                        </tr>
                      ))}
                      {rooms.length === 0 && (
                        <tr>
                          <td colSpan={3} style={{ textAlign: 'center', padding: '18px 0', color: 'var(--text-muted)' }}>
                            No rooms found.
                          </td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                  {rooms.length > 3 && (
                    <p style={{ margin: '14px 0 0', fontSize: '0.78rem', color: 'var(--text-muted)', textAlign: 'right', fontWeight: 500 }}>
                      +{rooms.length - 3} more rooms
                    </p>
                  )}
                </div>
              </div>
            )}

            {/* Dashboard Widgets */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: '16px' }}>
              {isAdmin && (
                <SystemReminders
                  subjects={subjects}
                  professors={professors}
                  schedules={displaySchedules}
                  sections={sections}
                  publishedTerms={publishedTerms}
                  activeSemester={activeSemester}
                  activeSchoolYear={activeSchoolYear}
                  onNavigate={setActiveTab}
                />
              )}
              <RecentActivity schedules={displaySchedules} onViewAll={() => setActiveTab('view-schedules')} />
            </div>

          </div>
        )}

        {/* Other Tabs — wrapped in Suspense for code-split chunks */}
        <Suspense fallback={<TabLoader />}>
          {isAdmin && activeTab === 'users' && <UserManagement user={user} onBack={() => setActiveTab('dashboard')} />}
          {isAdmin && activeTab === 'schedule' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
              <div>
                <button className="back-btn" onClick={() => setActiveTab('dashboard')}>
                  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="m15 18-6-6 6-6" /></svg>
                  Back
                </button>
              </div>
              <div className="schedule-grid">
                {!isMobile && (
                  <ScheduleForm rooms={rooms} professors={professors} subjects={subjects} sections={sections} onSchedule={handleAddSchedule} onLogHistory={handleLogHistory} validator={validator} activeSemester={activeSemester} activeSchedules={enrichedSchedules} />
                )}
                <AutoScheduler validator={validator} subjects={subjects} sections={sections} professors={professors} rooms={rooms} schedules={displaySchedules} activeSemester={activeSemester} activeSchoolYear={activeSchoolYear} onNavigateTab={setActiveTab} onLogHistory={handleLogHistory} onBack={() => setActiveTab('dashboard')} />
              </div>
            </div>
          )}
          {isAdmin && activeTab === 'history' && (
            <ScheduleHistory
              history={scheduleHistory}
              subjects={subjects}
              schedules={enrichedSchedules}
              onBack={() => setActiveTab('dashboard')}
            />
          )}
          {isAdmin && activeTab === 'rooms' && <RoomManagement rooms={rooms} professors={professors} schedules={displaySchedules} departments={departments} user={user} onBack={() => setActiveTab('dashboard')} />}
          {(isAdmin || isFaculty) && activeTab === 'availability' && <RoomAvailability rooms={rooms} schedules={displaySchedules} activeSemester={activeSemester} activeSchoolYear={activeSchoolYear} onBack={() => setActiveTab(isAdmin ? 'dashboard' : 'view-schedules')} />}
          {(isAdmin || isFaculty) && activeTab === 'faculty-availability' && <FacultyAvailability professors={professors} schedules={displaySchedules} activeSemester={activeSemester} activeSchoolYear={activeSchoolYear} onBack={() => setActiveTab(isAdmin ? 'dashboard' : 'view-schedules')} />}
          {isAdmin && activeTab === 'departments' && <DepartmentManagement departments={departments} user={user} onBack={() => setActiveTab('dashboard')} />}
          {isAdmin && activeTab === 'courses' && <CourseManagement courses={courses} departments={departments} user={user} onBack={() => setActiveTab('dashboard')} />}
          {isAdmin && activeTab === 'assignments' && (
            <TeachingLoadManagement
              sections={sections}
              professors={professors}
              subjects={subjects}
              departments={departments}
              courses={courses}
              rooms={rooms}
              activeSemester={activeSemester}
              user={user}
              onBack={() => {
                const target = assignmentOriginTab || 'dashboard';
                setAssignmentOriginTab(null);
                setActiveTab(target);
              }}
            />
          )}
          {isAdmin && activeTab === 'faculty' && (
            <FacultyManagement
              professors={professors}
              subjects={subjects}
              rooms={rooms}
              sections={sections}
              schedules={displaySchedules}
              activeSemester={activeSemester}
              departments={departments}
              courses={courses}
              user={user}
              onBack={() => setActiveTab('dashboard')}
              onNavigateToHub={() => {
                setAssignmentOriginTab('faculty');
                setActiveTab('assignments');
              }}
            />
          )}
          {isAdmin && activeTab === 'subjects' && (
            <SubjectManagement
              subjects={subjects}
              professors={professors}
              sections={sections}
              schedules={displaySchedules}
              availableSemesters={availableSemesters}
              activeSemester={activeSemester}
              departments={departments}
              courses={courses}
              user={user}
              onBack={() => setActiveTab('dashboard')}
              onNavigateToHub={() => {
                setAssignmentOriginTab('subjects');
                setActiveTab('assignments');
              }}
            />
          )}
          {isAdmin && activeTab === 'terms' && (
            <TermManagement
              availableSemesters={availableSemesters}
              availableSchoolYears={availableSchoolYears}
              onBack={() => setActiveTab('dashboard')}
              publishedTerms={publishedTerms}
              setPublishedTerms={setPublishedTerms}
              hideUserOfficialDetails={hideUserOfficialDetails}
              onToggleHideUserOfficialDetails={handleToggleHideUserOfficialDetails}
              user={user}
            />
          )}
          {isAdmin && activeTab === 'sections' && (
            <SectionManagement
              sections={sections}
              professors={professors}
              schedules={displaySchedules}
              subjects={subjects}
              activeSemester={activeSemester}
              departments={departments}
              courses={courses}
              user={user}
              onBack={() => setActiveTab('dashboard')}
              onNavigateToHub={() => {
                setAssignmentOriginTab('sections');
                setActiveTab('assignments');
              }}
            />
          )}
          {(isAdmin || isFaculty) && activeTab === 'workload' && (
            <ProfessorWorkload
              professors={professors}
              schedules={displaySchedules}
              departments={departments}
              subjects={subjects}
              activeSemester={activeSemester}
              activeSchoolYear={activeSchoolYear}
              user={user}
              onBack={() => setActiveTab(isAdmin ? 'dashboard' : 'view-schedules')}
            />
          )}
          {isAdmin && activeTab === 'recycle-bin' && <RecycleBin user={user} onBack={() => setActiveTab('dashboard')} />}
          {isAdmin && activeTab === 'activity-log' && (
            <ActivityLog
              onBack={() => setActiveTab('dashboard')}
              onViewProfile={(username) => {
                setTargetProfileUsername(username);
                setActiveTab('profile');
              }}
            />
          )}

          {/* Schedule Viewer accessible to all */}
          {activeTab === 'view-schedules' && (
            <ScheduleViewer
              user={user}
              rooms={rooms}
              professors={professors}
              sections={sections}
              schedules={displaySchedules}
              isAdmin={isAdmin}
              isFaculty={isFaculty}
              onUpdateSchedule={handleUpdateSchedule}
              onRemoveSchedule={handleRemoveSchedule}
              onRemoveSchedulesBatch={handleRemoveSchedulesBatch}
              activeSemester={activeSemester}
              activeSchoolYear={activeSchoolYear}
              departments={departments}
              isPublished={publishedTerms[`${activeSemester}_${activeSchoolYear}`] === true}
              hideUserOfficialDetails={hideUserOfficialDetails}
              onToggleHideUserOfficialDetails={handleToggleHideUserOfficialDetails}
              onBack={!isStudent ? () => setActiveTab('dashboard') : undefined}
            />
          )}

          {activeTab === 'profile' && (
            <Profile
              user={{
                username: targetProfileUsername || user.username,
                role: (targetProfileUsername && targetProfileUsername !== user.username) ? '' : user.role
              }}
              readOnly={!!targetProfileUsername && targetProfileUsername !== user.username}
              onNavigateSettings={() => handleTabClick('settings')}
              onBack={() => {
                const target = targetProfileUsername ? 'activity-log' : (isAdmin ? 'dashboard' : 'view-schedules');
                setTargetProfileUsername(null);
                setActiveTab(target);
              }}
            />
          )}

          {activeTab === 'settings' && (
            <Settings
              user={user}
              onUpdateUser={onUpdateUser}
              hideUserOfficialDetails={hideUserOfficialDetails}
              onToggleHideUserOfficialDetails={handleToggleHideUserOfficialDetails}
              onBack={() => {
                setActiveTab(isAdmin ? 'dashboard' : 'view-schedules');
              }}
            />
          )}
        </Suspense>

      </div>
      <Suspense fallback={null}>
        <Chatbot schedules={displaySchedules} professors={professors} subjects={subjects} sections={sections} rooms={rooms} />
      </Suspense>
      <BottomNav activeTab={activeTab} handleTabClick={handleTabClick} isAdmin={isAdmin} isFaculty={isFaculty} setIsMobileMenuOpen={setMobileMenuOpen} />

      {/* --- Mobile Floating Action Button (FAB) --- */}
      {isAdmin && isMobile && (activeTab === 'view-schedules' || activeTab === 'schedule') && (
        <DraggableSpeedDial
          onAddSchedule={() => setIsScheduleFormOpen(true)}
          onAutoScheduleAction={handleAutoScheduleAction}
          isHidden={isFabHidden}
        />
      )}

      {/* --- Bottom Sheet Modal for Schedule Form --- */}
      {isAdmin && isMobile && isScheduleFormOpen && (
        <div style={{
          position: 'fixed', inset: 0, zIndex: 100000,
          background: 'rgba(0,0,0,0.5)', backdropFilter: 'blur(4px)',
          display: 'flex', alignItems: 'flex-end',

        }} onClick={() => setIsScheduleFormOpen(false)}>
          <div style={{
            background: 'var(--bg-main)',
            width: '100%',
            maxHeight: '85vh',
            overflowY: 'auto',
            borderTopLeftRadius: '24px',
            borderTopRightRadius: '24px',
            padding: '20px',

            position: 'relative'
          }} onClick={e => e.stopPropagation()}>
            <div style={{ width: '40px', height: '5px', background: 'var(--border-color)', borderRadius: '3px', margin: '0 auto 16px' }} />
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px' }}>
              <h2 style={{ margin: 0, fontSize: '1.25rem', color: 'var(--text-main)' }}>Add Schedule</h2>
              <button onClick={() => setIsScheduleFormOpen(false)} style={{ background: 'none', border: 'none', color: 'var(--text-muted)' }}>
                <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><line x1="18" y1="6" x2="6" y2="18"></line><line x1="6" y1="6" x2="18" y2="18"></line></svg>
              </button>
            </div>
            <ScheduleForm
              rooms={rooms}
              professors={professors}
              subjects={subjects}
              sections={sections}
              onSchedule={handleAddSchedule}
              onSuccess={() => setIsScheduleFormOpen(false)}
              onLogHistory={handleLogHistory}
              validator={validator}
              activeSemester={activeSemester}
              activeSchedules={enrichedSchedules}
            />
          </div>
        </div>
      )}
  </div>
);
};

export default Dashboard;
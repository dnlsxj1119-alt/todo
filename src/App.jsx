import { useState, useCallback, useMemo, useEffect, useRef, Component } from 'react';
import { useAuth } from './hooks/useAuth';
import { useItems } from './hooks/useItems';
import { useGoogleCalendar } from './hooks/useGoogleCalendar';
import { usePush } from './hooks/usePush';
import LoginPage from './components/LoginPage';

class ErrorBoundary extends Component {
  constructor(props) { super(props); this.state = { error: null }; }
  static getDerivedStateFromError(e) { return { error: e }; }
  render() {
    if (this.state.error) {
      return (
        <div style={{ padding: 32, color: '#B91C1C' }}>
          <b>오류 발생:</b> {this.state.error.message}
        </div>
      );
    }
    return this.props.children;
  }
}
import { useProjects } from './hooks/useProjects';
import { useHabits } from './hooks/useHabits';
import { useMonthlyGoals } from './hooks/useMonthlyGoals';
import { useGoals } from './hooks/useGoals';
import { useBirthdays } from './hooks/useBirthdays';
import { useMemos } from './hooks/useMemos';
import { useDailyReflections } from './hooks/useDailyReflections';
import { getWeekStart, toDateString, getMonthKey, addDays, getTimeSlotFromTime, SLOT_START_H, shiftTimes } from './utils/dateUtils';
import { readStored, writeStored } from './utils/safeStorage';
import MemoView from './components/MemoView';
import CalendarView from './components/CalendarView';
import WeeklyView from './components/WeeklyView';
import ListView from './components/ListView';
import CategoryModal from './components/CategoryModal';
// ProjectsView(구 프로젝트 탭)는 목록 뷰 카테고리로 대체됨 — 필요 시 복구
import HabitTracker from './components/HabitTracker';
import MonthlyGoalsView from './components/MonthlyGoalsView';
import GoalsView from './components/GoalsView';
import DailyReflectionView from './components/DailyReflectionView';
// InterviewView(💼 면접 준비 탭)는 면접(11/20)이 끝나 껐다 — 화면·훅 파일과 interview_checklist 테이블(체크 기록)은
// 그대로 둬서, 다시 필요하면 nav 버튼·useInterviewChecklist·렌더 분기만 되살리면 된다
import ReflectionEditorModal from './components/ReflectionEditorModal';
import ItemModal from './components/ItemModal';
import BirthdayModal from './components/BirthdayModal';
import './App.css';

// '매우중요'는 중요도로 대체돼 필터에서 뺐다.
// 이미 만들어 둔 매우중요 항목은 '전체'와 목록 뷰에 그대로 보인다.
const FILTER_OPTIONS = [
  { key: null,        label: '전체',   emoji: '📋' },
  { key: 'todo',      label: '할일',   emoji: '🟣' },
  { key: 'schedule',  label: '일정',   emoji: '🟢' },
];

function SidebarToggleIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <rect x="3" y="3" width="18" height="18" rx="2" />
      <line x1="9" y1="3" x2="9" y2="21" />
    </svg>
  );
}

const ACTIVE_TAB_KEY = 'activeTab';
const TAB_KEYS = ['memo', 'calendar', 'week', 'list', 'habits', 'goals', 'reflection'];

const OPENED_KEY = 'flowOpened';
function isFreshOpen() {
  try { return !sessionStorage.getItem(OPENED_KEY); } catch { return false; }
}
function markOpened() {
  try { sessionStorage.setItem(OPENED_KEY, '1'); } catch { /* 저장이 막힌 브라우저 — 보던 탭을 연다 */ }
}

export default function App() {
  const { user, loading: authLoading, signInWithGoogle, signInWithEmail, signUpWithEmail, signOut } = useAuth();
  // 마지막에 보던 탭을 기억한다 — 새로고침할 때마다 월간 달력으로 돌아가서,
  // 습관·목록을 보다가 새로고침하면 매번 다시 찾아 들어가야 했다 (사용자 요청).
  // 꺼 둔 탭(면접 준비 등)의 옛 값이 남아 있으면 빈 화면이 되므로 지금 있는 탭만 받는다.
  const [activeTab, setActiveTab] = useState(() => {
    // 앱을 새로 열 때는 메모부터 — 생각났을 때 바로 적으려고 (사용자 요청).
    // 새로고침은 보던 탭 그대로. sessionStorage 는 새로고침엔 남고 새로 열면 비어서 둘을 가른다.
    if (isFreshOpen()) return 'memo';
    const saved = readStored(ACTIVE_TAB_KEY);
    return TAB_KEYS.includes(saved) ? saved : 'memo';
  });
  useEffect(markOpened, []);
  useEffect(() => { writeStored(ACTIVE_TAB_KEY, activeTab); }, [activeTab]);
  const [currentMonth, setCurrentMonth] = useState(() => new Date());
  const [currentWeek, setCurrentWeek] = useState(() => getWeekStart(new Date()));
  const [goalsMonth, setGoalsMonth] = useState(() => new Date());
  // 예전 '이번달 목표'(주차x열 격자) 화면. 데이터를 지우지 않았으므로 언제든 볼 수 있게 남겨 둔다.
  const [showLegacyGoals, setShowLegacyGoals] = useState(false);
  const [reflectionMonth, setReflectionMonth] = useState(() => new Date());
  const [reflectionModalDate, setReflectionModalDate] = useState(null);
  const [filterType, setFilterType] = useState(null);
  const [modal, setModal] = useState(null);
  const [projectModal, setProjectModal] = useState(null);
  const [birthdayModalOpen, setBirthdayModalOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => readStored('sidebarCollapsed') === '1'
  );

  const toggleSidebar = () => {
    setSidebarCollapsed(prev => {
      const next = !prev;
      writeStored('sidebarCollapsed', next ? '1' : '0');
      return next;
    });
  };

  const userId = user?.id;
  const { items, loading, addItem, addRecurringItems, updateItem, deleteItem, toggleComplete, setStatus, setPriority, setProject, getItemsForDate, getItemsForCell, syncMissingGoogleEvents } = useItems(userId);

  // 구글 캘린더에서 가져온 일정은 앱 화면에 표시하지 않음(범위를 비워 조회 자체를 막음).
  // 앱 → 구글 캘린더 쓰기 동기화는 useItems 쪽에서 별도로 동작하므로 영향 없음.
  const googleRange = useMemo(() => ({ start: null, end: null }), []);
  const {
    connected: googleConnected, loading: googleLoading, error: googleError, syncIssue: googleSyncIssue,
    getGoogleEventsForDate, toggleGoogleEventDone, disconnect: disconnectGoogle,
  } = useGoogleCalendar(userId, googleRange.start, googleRange.end);
  const push = usePush(userId);
  // 휴대폰에선 연동 표시 점이 곧 '해제' 버튼이라 실수로 눌리기 쉽다 → 한 번 물어본다
  const confirmDisconnectGoogle = useCallback(() => {
    if (window.confirm('구글 캘린더 연동을 해제할까요?\n(모든 기기에서 해제되고, 이후 만든 일정은 구글에 안 올라가요)')) disconnectGoogle();
  }, [disconnectGoogle]);
  // 구글에 못 올라간 🟢일정은 사용자가 버튼을 누르지 않아도 자동으로 올린다.
  // - 앱을 열 때, 그리고 다른 앱에 갔다가 돌아올 때마다: 구글 이벤트 ID 가 없는 일정을 올린다 (없으면 네트워크 호출 0)
  // - 오늘 이후 일정이 구글에 실제로 있는지 대조(없으면 다시 생성)는 조회가 많아 하루에 한 번만
  // (사용자: "올리는 버튼 없애고 그냥 100% 올라가게")
  const todayStr = toDateString(new Date());
  const autoSyncBusy = useRef(false);
  const runGoogleAutoSync = useCallback(async () => {
    if (autoSyncBusy.current || loading || !userId || !googleConnected || googleError) return;
    autoSyncBusy.current = true;
    const verifyKey = `googleVerifyAt:${userId}`;
    const lastVerify = Number(readStored(verifyKey) ?? 0);
    const verify = Date.now() - lastVerify > 20 * 60 * 60 * 1000;
    try {
      const r = await syncMissingGoogleEvents(verify ? todayStr : undefined);
      if (!r.expired && verify) writeStored(verifyKey, String(Date.now()));
    } catch (e) {
      console.error('[google auto sync]', e);
    } finally {
      autoSyncBusy.current = false;
    }
  }, [loading, userId, googleConnected, googleError, syncMissingGoogleEvents, todayStr]);
  const autoSyncRan = useRef(false);
  useEffect(() => {
    if (autoSyncRan.current || loading || !userId || !googleConnected || googleError) return;
    autoSyncRan.current = true;
    runGoogleAutoSync();
  }, [loading, userId, googleConnected, googleError, runGoogleAutoSync]);
  useEffect(() => {
    const onVisible = () => { if (document.visibilityState === 'visible') runGoogleAutoSync(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [runGoogleAutoSync]);
  const { projects, addProject, updateProject, deleteProject, completeProject, uncompleteProject, reorderProjects } = useProjects(userId);
  const { habits, archivedHabits, addHabit, updateHabit, deleteHabit, toggleHabitDate, reorderHabits, archiveHabit, restoreHabit, pauseHabit, resumeHabit } = useHabits(userId);
  const { getForMonth: getMonthlyGoal, updateNotes: updateGoalNotes, addItem: addGoalItem, toggleItem: toggleGoalItem, deleteItem: deleteGoalItem, editItem: editGoalItem, reorderItems: reorderGoalItems } = useMonthlyGoals(userId);
  const { goals, ready: goalsReady, addGoal, updateGoal, deleteGoal, setGoalDone } = useGoals(userId);
  const { birthdays, ready: birthdaysReady, addBirthdays, updateBirthday, deleteBirthday } = useBirthdays(userId);
  const memoStore = useMemos(userId);
  const openBirthdays = useCallback(() => setBirthdayModalOpen(true), []);
  const closeBirthdays = useCallback(() => setBirthdayModalOpen(false), []);

  // 목표에서 바로 할일을 만들어 오늘 계획으로 꽂는다 ('적어두고 끝'을 막는 동작).
  // 연결한 프로젝트가 있으면 그 카테고리로 넣어, 완료하면 목표의 '쌓인 것'에 그대로 잡힌다.
  const sendGoalToTodo = useCallback((goal) => {
    addItem({
      type: 'todo',
      title: goal.title,
      date: toDateString(new Date()),
      timeSlot: 'all',
      projectId: goal.projectId ?? null,
    });
    setActiveTab('list');
  }, [addItem]);
  const {
    getForDate: getReflection,
    addLearning, editLearning, deleteLearning,
    updateBestChoice, updateTomorrowPlan,
    getWeekStats,
    reflectionDates,
  } = useDailyReflections(userId);

  const openReflection = useCallback((ds) => setReflectionModalDate(ds), []);
  const closeReflection = useCallback(() => setReflectionModalDate(null), []);

  const openAdd = useCallback((defaultDate, defaultSlot, defaultType) => {
    setModal({ mode: 'add', defaultDate, defaultSlot, defaultType });
  }, []);

  const openEdit = useCallback((item) => {
    setModal({ mode: 'edit', item });
  }, []);

  const closeModal = useCallback(() => setModal(null), []);

  const handleSave = useCallback((data) => {
    if (modal?.mode === 'edit') {
      updateItem(modal.item.id, data);
    } else {
      const merged = { ...data, timeSlot: data.timeSlot || modal?.defaultSlot || 'morning' };
      if (merged.occurrenceDates) {
        addRecurringItems(merged, merged.occurrenceDates);
      } else {
        addItem(merged);
      }
    }
    closeModal();
  }, [modal, addItem, addRecurringItems, updateItem, closeModal]);

  const handleDelete = useCallback((id) => {
    deleteItem(id);
    closeModal();
  }, [deleteItem, closeModal]);

  const addBacklogItem = useCallback((title) => {
    addItem({ type: 'todo', title, date: '', timeSlot: 'all' });
  }, [addItem]);

  // 항목을 다른 날짜로 옮기기 (달력 드래그 / 주간뷰 드래그·백로그 이동 공용).
  // - 시간·중요도·카테고리·마감일 등 나머지 값은 그대로 둔다.
  // - 여러 날에 걸친 일정은 종료일도 같은 간격으로 옮긴다.
  //   안 옮기면 종료일이 시작일보다 앞서는 잘못된 상태가 된다(주간뷰 드래그에서 실제로 그랬다).
  // - updateItem 을 거치므로 구글 캘린더에 쓴 일정도 함께 갱신된다.
  const moveItemTo = useCallback((rawId, newDate, newTimeSlot) => {
    const item = items.find(i => String(i.id) === String(rawId));
    if (!item) return;
    const nextDate = newDate || '';
    const nextSlot = newTimeSlot ?? item.timeSlot;
    if (item.date === nextDate && item.timeSlot === nextSlot) return;
    const patch = { date: nextDate, timeSlot: nextSlot };
    if (nextDate && item.date && item.endDate && item.endDate > item.date) {
      const spanDays = Math.round((new Date(item.endDate) - new Date(item.date)) / 86400000);
      patch.endDate = addDays(nextDate, spanDays);
    }
    // 시간이 있는 일정을 다른 시간대 줄로 끌면 시간도 그 줄로 옮긴다. 줄은 시간에서 다시 구하므로
    // (useItems toLocal) 시간을 그대로 두면 새로고침 때 원래 줄로 돌아간다. 네 줄 모두 6시간이라
    // 줄 안에서의 위치·길이는 그대로 두고 시작 시각 차이만큼 시작·종료를 같이 민다.
    const fromSlot = item.time ? getTimeSlotFromTime(item.time) : null;
    if (item.type !== 'todo' && fromSlot && SLOT_START_H[nextSlot] !== undefined && nextSlot !== fromSlot) {
      const shifted = shiftTimes(item, SLOT_START_H[nextSlot] - SLOT_START_H[fromSlot], nextDate);
      Object.assign(patch, shifted);
    }
    updateItem(item.id, patch);
  }, [items, updateItem]);

  // 월간 달력·주간 일정 왼쪽에 똑같이 붙는 할일 패널(지난·미정)에 넘기는 공통 값.
  // 드래그 연결만 화면마다 달라서 각 뷰가 덧붙인다.
  const todoPanel = {
    items, projects, filterType,
    onItemClick: openEdit,
    onToggle: toggleComplete,
    onAddItem: addBacklogItem,
    onUpdateItem: updateItem,
    onSaveProject: updateProject,
    onOpenList: () => setActiveTab('list'),
  };

  if (authLoading) {
    return (
      <div className="app-loading">
        <div className="loading-spinner" />
        <span>불러오는 중...</span>
      </div>
    );
  }

  if (!user) {
    return <LoginPage onGoogleLogin={signInWithGoogle} onEmailLogin={signInWithEmail} onEmailSignup={signUpWithEmail} />;
  }

  if (loading) {
    return (
      <div className="app-loading">
        <div className="loading-spinner" />
        <span>데이터 불러오는 중...</span>
      </div>
    );
  }

  return (
    <div className="app">
      {/* Sidebar */}
      <aside className={`sidebar ${sidebarCollapsed ? 'sidebar--collapsed' : ''}`}>
        <div className="sidebar-brand">
          <div className="brand-icon"
            onClick={sidebarCollapsed ? toggleSidebar : undefined}
            role={sidebarCollapsed ? 'button' : undefined}
            title={sidebarCollapsed ? '사이드바 펼치기' : undefined}>
            📅
          </div>
          <div>
            <div className="brand-title">플로우</div>
            <div className="brand-sub">일정 &amp; 할일 관리</div>
          </div>
          <button className="sidebar-toggle-btn" onClick={toggleSidebar}
            title={sidebarCollapsed ? '사이드바 펼치기' : '사이드바 접기'}
            aria-label={sidebarCollapsed ? '사이드바 펼치기' : '사이드바 접기'}>
            <SidebarToggleIcon />
          </button>
        </div>

        {/* Nav */}
        <nav className="sidebar-nav">
          <button
            className={`nav-item ${activeTab === 'memo' ? 'nav-item--active' : ''}`}
            onClick={() => setActiveTab('memo')}
            title="메모"
          >
            <span className="nav-icon">✏️</span>
            <span className="nav-label">메모</span>
          </button>
          <button
            className={`nav-item ${activeTab === 'calendar' ? 'nav-item--active' : ''}`}
            onClick={() => setActiveTab('calendar')}
            title="월간 달력"
          >
            <span className="nav-icon">🗓️</span>
            <span className="nav-label">월간 달력</span>
          </button>
          <button
            className={`nav-item ${activeTab === 'week' ? 'nav-item--active' : ''}`}
            onClick={() => setActiveTab('week')}
            title="주간 일정"
          >
            <span className="nav-icon">📆</span>
            <span className="nav-label">주간 일정</span>
          </button>
          <button
            className={`nav-item ${activeTab === 'list' ? 'nav-item--active' : ''}`}
            onClick={() => setActiveTab('list')}
            title="목록"
          >
            <span className="nav-icon">🗂️</span>
            <span className="nav-label">목록</span>
          </button>
          <button
            className={`nav-item ${activeTab === 'habits' ? 'nav-item--active' : ''}`}
            onClick={() => setActiveTab('habits')}
            title="습관 트래커"
          >
            <span className="nav-icon">🎯</span>
            <span className="nav-label">습관 트래커</span>
          </button>
          <button
            className={`nav-item ${activeTab === 'goals' ? 'nav-item--active' : ''}`}
            onClick={() => setActiveTab('goals')}
            title="이번달 목표"
          >
            <span className="nav-icon">📝</span>
            <span className="nav-label">이번달 목표</span>
          </button>
          <button
            className={`nav-item ${activeTab === 'reflection' ? 'nav-item--active' : ''}`}
            onClick={() => setActiveTab('reflection')}
            title="오늘의 회고"
          >
            <span className="nav-icon">💭</span>
            <span className="nav-label">오늘의 회고</span>
          </button>
        </nav>

        {/* Filter */}
        <div className="sidebar-section">
          <div className="sidebar-section-title">필터</div>
          {FILTER_OPTIONS.map(f => (
            <button
              key={String(f.key)}
              className={`filter-btn ${filterType === f.key ? 'filter-btn--active' : ''}`}
              onClick={() => setFilterType(f.key)}
              title={f.label}
            >
              <span>{f.emoji}</span>
              <span className="filter-label">{f.label}</span>
            </button>
          ))}
        </div>

        {/* Google Calendar */}
        <div className="sidebar-section sidebar-section--gcal">
          <div className="sidebar-section-title">구글 캘린더</div>
          {/* 점 색: 초록 연동됨 · 빨강 연동 끊김(누르면 다시 연결) · 주황 일정 하나가 거부됨(누르면 이유 표시).
              휴대폰에선 글자가 없어서 점이 곧 설명이다 */}
          {googleConnected ? (
            <div className="gcal-status">
              <span
                className={`gcal-status-dot ${googleError ? 'gcal-status-dot--error' : googleSyncIssue ? 'gcal-status-dot--warn' : ''}`}
                onClick={googleError ? signInWithGoogle : googleSyncIssue ? () => window.alert(googleSyncIssue) : confirmDisconnectGoogle}
                role="button"
                tabIndex={0}
                title={googleError ? '다시 연결' : googleSyncIssue ? googleSyncIssue : '탭하여 연동 해제'}
              />
              <span className="gcal-status-label" title={googleError ?? googleSyncIssue ?? undefined}>
                {googleLoading ? '불러오는 중…' : googleError ? googleError : googleSyncIssue ? googleSyncIssue : '연동됨'}
              </span>
              {googleError ? (
                <button className="gcal-action-btn" onClick={signInWithGoogle}>다시 연결</button>
              ) : (
                <button className="gcal-action-btn" onClick={confirmDisconnectGoogle}>해제</button>
              )}
            </div>
          ) : (
            <button className="gcal-connect-btn" onClick={signInWithGoogle} title="구글 캘린더 불러오기">
              <span>📆</span>
              <span className="filter-label">구글 캘린더 연동</span>
            </button>
          )}
        </div>

        {/* Push notifications */}
        <div className="sidebar-section sidebar-section--gcal sidebar-section--push">
          <div className="sidebar-section-title">알림</div>
          <button
            className={`gcal-connect-btn ${push.status === 'on' ? 'push-btn--on' : ''}`}
            disabled={push.busy || push.status === 'loading'}
            onClick={() => {
              if (push.status === 'on') {
                if (confirm('이 기기에서 할 일 알림을 끌까요?')) push.disable();
              } else if (push.status === 'ios-install') {
                alert('아이폰은 Safari에서 공유 → "홈 화면에 추가"로 설치한 앱에서만 알림을 받을 수 있어요.\n설치한 앱을 열고 다시 눌러 주세요.');
              } else if (push.status === 'denied') {
                alert('이 브라우저에서 알림이 차단돼 있어요. 브라우저(또는 기기) 설정에서 이 사이트의 알림을 허용한 뒤 다시 눌러 주세요.');
              } else if (push.status === 'unsupported') {
                alert('이 브라우저에서는 푸시 알림을 쓸 수 없어요.');
              } else {
                push.enable();
              }
            }}
            title={push.status === 'on'
              ? '할 일 알림 켜짐 — 8시 브리핑, 9~22시 매시 남은 할 일, 시작 30분 전 알림 (누르면 끄기)'
              : '할 일 알림 켜기'}
          >
            <span>{push.status === 'on' ? '🔔' : '🔕'}</span>
            <span className="filter-label">{push.status === 'on' ? '할 일 알림 켜짐' : '할 일 알림 켜기'}</span>
          </button>
        </div>

        {/* Add button */}
        <button
          className="sidebar-add-btn"
          onClick={() => openAdd(toDateString(new Date()))}
          title="새 항목 추가"
        >
          <span className="sidebar-add-icon">+</span>
          <span className="sidebar-add-label"> 새 항목 추가</span>
        </button>

        {/* User profile */}
        <div className="sidebar-user">
          {user.user_metadata?.avatar_url && (
            <img className="user-avatar" src={user.user_metadata.avatar_url} alt="프로필" />
          )}
          <div className="user-info">
            <div className="user-name">{user.user_metadata?.name ?? user.email?.replace('@todo-app.local', '')}</div>
          </div>
          <button className="user-signout" onClick={signOut} title="로그아웃">↩</button>
        </div>
      </aside>

      {/* Main */}
      <main className="main-content">
        <ErrorBoundary key={activeTab}>
        {activeTab === 'memo' ? (
          <MemoView
            key={userId}
            userId={userId}
            store={memoStore}
            items={items}
            onAddItem={addItem}
            onUpdateItem={updateItem}
            onToggleItem={toggleComplete}
            onDeleteItem={deleteItem}
            onMoveItem={moveItemTo}
          />
        ) : activeTab === 'calendar' ? (
          <CalendarView
            currentMonth={currentMonth}
            setCurrentMonth={setCurrentMonth}
            items={items}
            getItemsForDate={getItemsForDate}
            onItemClick={openEdit}
            onDayClick={(ds) => openAdd(ds)}
            onDateNumClick={openReflection}
            reflectionDates={reflectionDates}
            onToggle={toggleComplete}
            filterType={filterType}
            projects={projects}
            onProjectClick={() => setActiveTab('list')}
            getGoogleEventsForDate={getGoogleEventsForDate}
            onToggleGoogleEvent={toggleGoogleEventDone}
            onMoveItem={moveItemTo}
            habits={habits}
            todoPanel={todoPanel}
            birthdays={birthdays}
            onOpenBirthdays={openBirthdays}
          />
        ) : activeTab === 'week' ? (
          <WeeklyView
            currentWeek={currentWeek}
            setCurrentWeek={setCurrentWeek}
            items={items}
            getItemsForCell={getItemsForCell}
            onItemClick={openEdit}
            onDayClick={(ds, slot) => openAdd(ds, slot)}
            onToggle={toggleComplete}
            moveItem={moveItemTo}
            filterType={filterType}
            habits={habits}
            onToggleHabit={toggleHabitDate}
            projects={projects}
            onProjectClick={() => setActiveTab('list')}
            todoPanel={todoPanel}
            getGoogleEventsForDate={getGoogleEventsForDate}
            onToggleGoogleEvent={toggleGoogleEventDone}
            birthdays={birthdays}
            onOpenBirthdays={openBirthdays}
          />
        ) : activeTab === 'list' ? (
          <ListView
            items={items}
            projects={projects}
            onItemClick={(it) => (it ? openEdit(it) : openAdd(toDateString(new Date()), undefined, 'todo'))}
            onSetItemStatus={setStatus}
            onSetItemPriority={setPriority}
            onAddItem={addItem}
            onUpdateItem={updateItem}
            onDeleteItem={deleteItem}
            onSetItemProject={setProject}
            onEditProject={(p) => setProjectModal({ project: p })}
            onSaveProject={updateProject}
            onAddCategory={async (name, color) => {
              const p = await addProject({ type: 'sponsorship', color, title: name, startDate: '', deadline: '', tasks: [], goals: [], notes: '' });
              return p?.id ?? null;
            }}
            onCompleteCategory={completeProject}
            onUncompleteCategory={uncompleteProject}
            onDeleteCategory={deleteProject}
            onReorderCategories={reorderProjects}
            habits={habits}
            onToggleHabit={toggleHabitDate}
          />
        ) : activeTab === 'habits' ? (
          <HabitTracker
            habits={habits}
            archivedHabits={archivedHabits}
            onAdd={addHabit}
            onUpdate={updateHabit}
            onDelete={deleteHabit}
            onToggle={toggleHabitDate}
            onReorder={reorderHabits}
            onArchive={archiveHabit}
            onRestore={restoreHabit}
            onPause={pauseHabit}
            onResume={resumeHabit}
          />
        ) : activeTab === 'goals' ? (
          showLegacyGoals ? (
            <>
              <div className="gv-back">
                예전 &lsquo;이번달 목표&rsquo; — 적어둔 내용은 그대로 있습니다.
                <button onClick={() => setShowLegacyGoals(false)}>새 목표 화면으로</button>
              </div>
              <MonthlyGoalsView
                currentMonth={goalsMonth}
                setCurrentMonth={setGoalsMonth}
                goal={getMonthlyGoal(getMonthKey(goalsMonth))}
                onUpdateNotes={updateGoalNotes}
                onAddItem={addGoalItem}
                onToggleItem={toggleGoalItem}
                onDeleteItem={deleteGoalItem}
                onEditItem={editGoalItem}
                onReorderItems={reorderGoalItems}
              />
            </>
          ) : (
            <GoalsView
              goals={goals}
              ready={goalsReady}
              projects={projects}
              habits={habits}
              items={items}
              onAddGoal={addGoal}
              onUpdateGoal={updateGoal}
              onDeleteGoal={deleteGoal}
              onSetGoalDone={setGoalDone}
              onSendToTodo={sendGoalToTodo}
              onOpenLegacy={() => setShowLegacyGoals(true)}
            />
          )
        ) : activeTab === 'reflection' ? (
          <DailyReflectionView
            currentMonth={reflectionMonth}
            setCurrentMonth={setReflectionMonth}
            getReflection={getReflection}
            weekStats={getWeekStats(toDateString(new Date()))}
            onOpenDate={openReflection}
          />
        ) : null}
        </ErrorBoundary>
      </main>

      {/* Modal */}
      {modal && (
        <ItemModal
          item={modal.item}
          defaultDate={modal.defaultDate}
          defaultSlot={modal.defaultSlot}
          defaultType={modal.defaultType}
          projects={projects}
          onSave={handleSave}
          onDelete={handleDelete}
          onClose={closeModal}
        />
      )}

      {projectModal && (
        <CategoryModal
          category={projectModal.project}
          onSave={(data) => {
            const base = projectModal.project ?? { type: 'sponsorship', tasks: [], goals: [] };
            if (projectModal.project) updateProject(projectModal.project.id, { ...base, ...data });
            else addProject({ ...base, ...data });
            setProjectModal(null);
          }}
          onDelete={(id) => { deleteProject(id); setProjectModal(null); }}
          onClose={() => setProjectModal(null)}
        />
      )}

      {birthdayModalOpen && (
        <BirthdayModal
          birthdays={birthdays}
          ready={birthdaysReady}
          onAdd={addBirthdays}
          onUpdate={updateBirthday}
          onDelete={deleteBirthday}
          onClose={closeBirthdays}
        />
      )}

      {reflectionModalDate && (
        <ReflectionEditorModal
          date={reflectionModalDate}
          setDate={setReflectionModalDate}
          reflection={getReflection(reflectionModalDate)}
          onAddLearning={addLearning}
          onEditLearning={editLearning}
          onDeleteLearning={deleteLearning}
          onUpdateBestChoice={updateBestChoice}
          onUpdateTomorrowPlan={updateTomorrowPlan}
          onClose={closeReflection}
        />
      )}
    </div>
  );
}

import { useEffect, useMemo, useState } from "react";
import {
  applyCartSlot,
  cancelCartSlot,
  fetchCartApplications,
  fetchCartExtraTeamPlans,
  fetchCartLocations,
  fetchCartPublishers,
  fetchCartSchedules,
  fetchCartSlotConductors,
  fetchCartTeamPlans,
  fetchConductors,
  setCartSlotClosed,
} from "../api";
import type {
  CartApplication,
  CartExtraTeamPlan,
  CartLocation,
  CartPublisher,
  CartSchedule,
  CartSlotConductor,
  CartTeamPlan,
  Conductor,
} from "../types";
import { friendlyError } from "../errors";
import { isAuthTokenError, tryRecoverSession } from "../supabase";
import { matchName } from "../chosung";
import CartAdmin, { DAY_NAMES, formatScheduleFullTitle } from "./CartAdmin";
import CartTeamPlanner, { buildTeamSummaryText, EXTRA_PLAN_SECTIONS } from "./CartTeamPlanner";
import cartStandImg from "../assets/cart-stand.jpg";

/** Date -> 'YYYY-MM-DD' */
function fmtYmd(d: Date): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** '2026-11-24' -> '11월 24일' */
function fmtMonthDay(ymd: string): string {
  const [, m, d] = ymd.split("-");
  return `${Number(m)}월 ${Number(d)}일`;
}

/**
 * 이번 주가 이미 완료된 전시대는 숨기고 다음 주 전시대를 보여주기 위해,
 * 각 전시대 일정(schedule)마다 다가오는 날짜('YYYY-MM-DD')를 계산한다.
 * - specific_date가 지정된 일회성 특별 일정은 해당 날짜 종료 시각까지만 표시하고, 종료 후에는 null을 반환해 자동 숨김.
 */
function getUpcomingServiceDate(s: CartSchedule, now: Date): string | null {
  const [endH, endM] = (s.end_time || s.start_time || "23:59")
    .split(":")
    .map((v) => Number(v) || 0);

  if (s.specific_date) {
    const [y, m, d] = s.specific_date.split("-").map(Number);
    const endDateTime = new Date(y, m - 1, d, endH, endM, 0, 0);
    if (now.getTime() >= endDateTime.getTime()) {
      return null;
    }
    return s.specific_date;
  }

  const jsDay = now.getDay(); // 0=일, 1=월 ... 6=토
  const isoDay = jsDay === 0 ? 7 : jsDay; // 1=월 ... 7=일
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (isoDay - 1));
  const thisWeekDate = new Date(
    monday.getFullYear(),
    monday.getMonth(),
    monday.getDate() + (s.day_of_week - 1)
  );

  const endDateTime = new Date(
    thisWeekDate.getFullYear(),
    thisWeekDate.getMonth(),
    thisWeekDate.getDate(),
    endH,
    endM,
    0,
    0
  );

  if (now.getTime() >= endDateTime.getTime()) {
    const nextWeekDate = new Date(
      thisWeekDate.getFullYear(),
      thisWeekDate.getMonth(),
      thisWeekDate.getDate() + 7
    );
    return fmtYmd(nextWeekDate);
  }
  return fmtYmd(thisWeekDate);
}

/** 조회할 신청 내역의 날짜 범위 (이번 주 월요일 ~ 다음 주 일요일) 및 최근 3개월 조 배정 기록 조회 범위 */
function getTwoWeekQueryRange(now: Date): {
  startYmd: string;
  endYmd: string;
  todayYmd: string;
  weekEndYmd: string;
  threeMonthsAgoYmd: string;
} {
  const jsDay = now.getDay();
  const isoDay = jsDay === 0 ? 7 : jsDay;
  const monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - (isoDay - 1));
  const nextSunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 13);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const weekEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 6);
  const threeMonthsAgo = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate());
  return {
    startYmd: fmtYmd(monday),
    endYmd: fmtYmd(nextSunday),
    todayYmd: fmtYmd(today),
    weekEndYmd: fmtYmd(weekEnd),
    threeMonthsAgoYmd: fmtYmd(threeMonthsAgo),
  };
}

export type WindowCheck = {
  allowed: boolean;
  status: "before" | "open" | "closed";
  openAtStr: string;
  closeAtStr: string;
};

/**
 * 신청 가능 시간 판별 (전시대 계정 기준):
 * 그 전날(00:00)부터 전시대가 시작되기 1시간 전까지 신청 및 취소 가능
 */
function checkApplicationWindow(
  serviceDateYmd: string,
  startTime: string,
  now: Date
): WindowCheck {
  const [y, m, d] = serviceDateYmd.split("-").map(Number);
  const [hh, mm] = startTime.split(":").map((v) => Number(v) || 0);

  // 전날 00:00:00
  const openAt = new Date(y, m - 1, d - 1, 0, 0, 0, 0);
  // 전시대 시작 시각 - 1시간
  const startAt = new Date(y, m - 1, d, hh, mm, 0, 0);
  const closeAt = new Date(startAt.getTime() - 1 * 60 * 60 * 1000);

  const openMonth = openAt.getMonth() + 1;
  const openDate = openAt.getDate();
  const closeMonth = closeAt.getMonth() + 1;
  const closeDate = closeAt.getDate();
  const closeHour = closeAt.getHours();
  const closeMin = closeAt.getMinutes();
  const closePeriod = closeHour < 12 ? "오전" : "오후";
  const closeH12 = closeHour % 12 === 0 ? 12 : closeHour % 12;

  const openAtStr = `${openMonth}월 ${openDate}일 오전 0시(자정)`;
  const closeAtStr = `${closeMonth}월 ${closeDate}일 ${closePeriod} ${closeH12}시${closeMin > 0 ? ` ${closeMin}분` : ""}`;

  const nowMs = now.getTime();
  if (nowMs < openAt.getTime()) {
    return { allowed: false, status: "before", openAtStr, closeAtStr };
  }
  if (nowMs > closeAt.getTime()) {
    return { allowed: false, status: "closed", openAtStr, closeAtStr };
  }
  return { allowed: true, status: "open", openAtStr, closeAtStr };
}

/**
 * 봉사인도자/관리자 권한: 해당 전시대 봉사가 마칠 때(end_time)까지 추가 신청 및 취소 가능
 */
function isBeforeServiceEnd(
  serviceDateYmd: string,
  schedule: CartSchedule,
  now: Date
): boolean {
  const [y, m, d] = serviceDateYmd.split("-").map(Number);
  const [endH, endM] = (schedule.end_time || schedule.start_time || "23:59")
    .split(":")
    .map((v) => Number(v) || 0);
  const endAt = new Date(y, m - 1, d, endH, endM, 0, 0);
  return now.getTime() <= endAt.getTime();
}

/**
 * 전시대 계정(일반 전도인)에서 조 배정 결과를 볼 수 있는 공개 시각 계산:
 * - 봉사모임 시간이 적혀 있으면 해당 봉사모임 시각
 * - 봉사모임이 없는 경우(또는 시간 미기재 시)에도 전시대 시작 15분 전에 공개
 */
function getTeamPlanRevealTime(
  serviceDateYmd: string,
  schedule: CartSchedule
): { revealAt: Date; revealLabel: string } {
  const [y, m, d] = serviceDateYmd.split("-").map(Number);
  const [startH, startM] = (schedule.start_time || "00:00")
    .split(":")
    .map((v) => Number(v) || 0);

  const startAt = new Date(y, m - 1, d, startH, startM, 0, 0);
  // 기본값: 전시대 시작 15분 전
  let revealAt = new Date(startAt.getTime() - 15 * 60 * 1000);

  const note = (schedule.meeting_note || "").trim();
  // '봉사모임 없음'이 아니고 시간 표현(예: '5시45분', '오후 3시 30분', '17:45')이 있으면 파싱
  if (note && !note.includes("없음")) {
    const korMatch = note.match(/(오전|오후)?\s*(\d{1,2})\s*시(?:\s*(\d{1,2})\s*분)?/);
    const colonMatch = note.match(/(오전|오후)?\s*(\d{1,2})\s*:\s*(\d{2})/);
    const match = korMatch ?? colonMatch;
    if (match) {
      const period = match[1];
      let h = Number(match[2]);
      const min = match[3] ? Number(match[3]) : 0;
      if (period === "오후" && h < 12) {
        h += 12;
      } else if (period === "오전" && h === 12) {
        h = 0;
      } else if (!period && h >= 1 && h <= 11 && startH >= 12) {
        // 시작 시각이 오후(12시 이후)인데 모임 시각에 오전/오후가 생략된 경우 (예: start 18:00, 모임 5시45분 -> 17:45)
        if (h + 12 <= startH) {
          h += 12;
        }
      }
      revealAt = new Date(y, m - 1, d, h, min, 0, 0);
    }
  }

  const revealH = revealAt.getHours();
  const revealM = revealAt.getMinutes();
  const periodLabel = revealH < 12 ? "오전" : "오후";
  const h12 = revealH % 12 === 0 ? 12 : revealH % 12;
  const revealLabel = `${periodLabel} ${h12}시${revealM > 0 ? ` ${revealM}분` : ""}`;
  return { revealAt, revealLabel };
}

const CANCEL_REASON_PRESETS = [
  "건강 / 컨디션 문제",
  "직장 / 학업 / 가족 일정",
  "날짜·시간 착오 (잘못 신청함)",
  "개인 사정 (급한 용무)",
] as const;

export default function CartScreen({
  isAdmin = false,
  isConductor = false,
}: {
  isAdmin?: boolean;
  isConductor?: boolean;
}) {
  const canPlanTeams = isConductor || isAdmin;

  const [schedules, setSchedules] = useState<CartSchedule[]>([]);
  const [locations, setLocations] = useState<CartLocation[]>([]);
  const [publishers, setPublishers] = useState<CartPublisher[]>([]);
  const [applications, setApplications] = useState<CartApplication[]>([]);
  const [teamPlans, setTeamPlans] = useState<CartTeamPlan[]>([]);
  const [extraTeamPlans, setExtraTeamPlans] = useState<CartExtraTeamPlan[]>([]);
  const [slotConductors, setSlotConductors] = useState<CartSlotConductor[]>([]);
  const [conductors, setConductors] = useState<Conductor[]>([]);
  const [callConfirm, setCallConfirm] = useState<{ name: string; phone: string } | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");

  // 선택한 전시대 일정 및 고정 날짜, 화면 모드 ('plan' = 인도자 조 편성, 'apply' = 전도인 신청)
  const [selectedSchedule, setSelectedSchedule] = useState<CartSchedule | null>(null);
  const [selectedServiceDate, setSelectedServiceDate] = useState<string>("");
  const [detailMode, setDetailMode] = useState<"plan" | "apply">("apply");
  // 구역관리자일 때 전시대 설정 화면으로 전환
  const [showAdminConfig, setShowAdminConfig] = useState(false);

  // 신청 불가 시간 안내 팝업 모달
  const [popupMessage, setPopupMessage] = useState<string | null>(null);
  // 신청 취소 확인 팝업 모달 대상, 단계(1단계: 본인 확인 / 2단계: 사유 선택) 및 취소 사유 상태
  const [confirmCancelApp, setConfirmCancelApp] = useState<CartApplication | null>(null);
  const [cancelStep, setCancelStep] = useState<1 | 2>(1);
  const [cancelReasonChoice, setCancelReasonChoice] = useState<string>(CANCEL_REASON_PRESETS[0]);
  const [cancelReasonCustom, setCancelReasonCustom] = useState<string>("");
  // 취소 후 재신청 확인 팝업 모달 대상
  const [confirmRestoreApp, setConfirmRestoreApp] = useState<CartApplication | null>(null);
  // 봉사인도자 전용: 전시대 봉사 자체 취소(우천·기상 악화·강추위 등) 모달 상태
  const [cancelSlotTarget, setCancelSlotTarget] = useState<{
    schedule: CartSchedule;
    serviceDate: string;
  } | null>(null);
  const [slotCancelPreset, setSlotCancelPreset] = useState<string>("🌧️ 우천으로 인한 취소");
  const [slotCancelCustom, setSlotCancelCustom] = useState<string>("");

  // 신청 화면에서 전도인 검색 및 선택 상태
  const [searchPub, setSearchPub] = useState("");
  const [selectedPubId, setSelectedPubId] = useState<string>(
    () => localStorage.getItem("lastCartPublisherId") ?? ""
  );

  const [now, setNow] = useState<Date>(() => new Date());

  // 30초마다 현재 시각 갱신
  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 30000);
    return () => clearInterval(timer);
  }, []);

  const queryRange = useMemo(() => getTwoWeekQueryRange(now), [now]);

  // 각 일정별 다가오는 날짜를 계산하고(종료된 일회성 특별 일정 제외), 다가오는 날짜 + 시작 시각 순으로 정렬
  const upcomingItems = useMemo(() => {
    return schedules
      .map((schedule) => ({
        schedule,
        serviceDate: getUpcomingServiceDate(schedule, now),
      }))
      .filter(
        (item): item is { schedule: CartSchedule; serviceDate: string } =>
          item.serviceDate !== null
      )
      .sort((a, b) => {
        if (a.serviceDate !== b.serviceDate) {
          return a.serviceDate.localeCompare(b.serviceDate);
        }
        if (a.schedule.start_time !== b.schedule.start_time) {
          return a.schedule.start_time.localeCompare(b.schedule.start_time);
        }
        return a.schedule.sort_order - b.schedule.sort_order;
      });
  }, [schedules, now]);

  // 특별 일정(specific_date)이 2주 범위를 넘더라도 신청/인도자/조 편성 조회 범위에 자동 포함
  const effectiveEndYmd = useMemo(() => {
    let end = queryRange.endYmd;
    for (const s of schedules) {
      if (s.specific_date && s.specific_date > end) {
        end = s.specific_date;
      }
    }
    return end;
  }, [schedules, queryRange.endYmd]);

  async function loadAll(retried = false) {
    try {
      const [sc, locs, ps, congConds] = await Promise.all([
        fetchCartSchedules(),
        fetchCartLocations(),
        fetchCartPublishers(),
        fetchConductors().catch(() => []),
      ]);
      let endYmd = queryRange.endYmd;
      for (const s of sc) {
        if (s.specific_date && s.specific_date > endYmd) {
          endYmd = s.specific_date;
        }
      }
      const [apps, plans, extraPlans, conds] = await Promise.all([
        fetchCartApplications(queryRange.startYmd, endYmd),
        fetchCartTeamPlans(queryRange.threeMonthsAgoYmd, endYmd),
        fetchCartExtraTeamPlans(queryRange.startYmd, endYmd),
        fetchCartSlotConductors(queryRange.startYmd, endYmd),
      ]);
      setSchedules(sc);
      setLocations(locs);
      setPublishers(ps);
      setApplications(apps);
      setTeamPlans(plans);
      setExtraTeamPlans(extraPlans);
      setSlotConductors(conds);
      setConductors(congConds);
      setError("");
    } catch (e) {
      if (!retried && isAuthTokenError(e)) {
        const recovered = await tryRecoverSession();
        if (recovered) {
          return loadAll(true);
        }
      }
      setError(friendlyError(e));
    }
    setLoading(false);
  }

  /** 특정 일정·날짜의 인도자 및 휴무 정보 조회 */
  const slotInfoByKey = useMemo(() => {
    const map = new Map<string, CartSlotConductor>();
    for (const c of slotConductors) {
      map.set(`${c.schedule_id}:${c.service_date}`, c);
    }
    return map;
  }, [slotConductors]);

  /** 특정 일정·날짜에 배정된 전시대 인도자 형제 이름 조회 (휴무 제외) */
  const conductorBySlot = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of slotConductors) {
      if (!c.is_closed && c.conductor_name) {
        map.set(`${c.schedule_id}:${c.service_date}`, c.conductor_name);
      }
    }
    return map;
  }, [slotConductors]);

  /** 인도자 형제 이름 -> 등록된 전화번호 매핑 */
  const phoneByConductorName = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of conductors) {
      const name = c.name.trim();
      const phone = (c.phone ?? "").trim();
      if (name && phone) {
        map.set(name, phone);
      }
    }
    return map;
  }, [conductors]);

  useEffect(() => {
    loadAll();
  }, [queryRange.threeMonthsAgoYmd, queryRange.startYmd, queryRange.endYmd]);

  /** 최근 3개월 이내에 전시대 조에 배정되어 참여한 전도인별 횟수 집계 */
  const threeMonthParticipationCounts = useMemo(() => {
    const counts = new Map<string, number>();
    for (const plan of teamPlans) {
      if (plan.service_date < queryRange.threeMonthsAgoYmd) continue;
      const activeTeams = (plan.teams ?? []).slice(0, plan.team_count);
      for (const members of activeTeams) {
        if (!Array.isArray(members)) continue;
        for (const name of members) {
          const trimmed = (name ?? "").trim();
          if (!trimmed) continue;
          counts.set(trimmed, (counts.get(trimmed) ?? 0) + 1);
        }
      }
    }
    return counts;
  }, [teamPlans, queryRange.threeMonthsAgoYmd]);

  // 뒤로가기(쓸어넘기기) 시 상세 화면에서 리스트 화면으로 복귀
  useEffect(() => {
    function onPop() {
      setSelectedSchedule(null);
      setSelectedServiceDate("");
      setError("");
      setMsg("");
    }
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  function showWindowNoticePopup(s: CartSchedule, serviceDate: string, win: WindowCheck) {
    const title = formatScheduleFullTitle(s);
    setPopupMessage(
      `전시대 신청 및 취소는 그 전날부터 전시대가 시작되기 1시간 전까지만 가능합니다.\n\n` +
        `📌 선택한 일정:\n${fmtMonthDay(serviceDate)} ${title}\n\n` +
        `⏰ 신청·취소 가능 시간:\n${win.openAtStr} ~ ${win.closeAtStr}까지`
    );
  }

  function handleSelectSchedule(s: CartSchedule, serviceDate: string) {
    // 휴무(예: 상가봉사 주간)로 지정된 시간대는 모든 계정에서 신청·조 편성 차단
    const slotInfo = slotInfoByKey.get(`${s.id}:${serviceDate}`);
    if (slotInfo?.is_closed) {
      const reason = slotInfo.closure_reason || "전시대 휴무";
      setPopupMessage(
        `🚫 ${reason} (전시대 없음)\n\n` +
          `📌 선택한 일정:\n${fmtMonthDay(serviceDate)} ${formatScheduleFullTitle(s)}\n\n` +
          `이 시간대는 '${reason}'으로 인해 전시대 봉사가 진행되지 않습니다.` +
          (isAdmin ? `\n\n(관리자: '전시대 관리' 화면에서 휴무를 해제할 수 있습니다.)` : "")
      );
      return;
    }

    // 봉사인도자 또는 구역관리자는 신청 시간 여부와 관계없이 곧바로 전시대 조 계획 화면으로 진입
    if (canPlanTeams) {
      setError("");
      setMsg("");
      setSearchPub("");
      setDetailMode("plan");
      setSelectedServiceDate(serviceDate);
      setSelectedSchedule(s);
      window.history.pushState({ cartDetail: true }, "");
      return;
    }

    const win = checkApplicationWindow(serviceDate, s.start_time, new Date());
    if (!win.allowed) {
      showWindowNoticePopup(s, serviceDate, win);
      return;
    }
    setError("");
    setMsg("");
    setSearchPub("");
    setDetailMode("apply");
    setSelectedServiceDate(serviceDate);
    setSelectedSchedule(s);
    window.history.pushState({ cartDetail: true }, "");
  }

  function closeDetail() {
    if (window.history.state && window.history.state.cartDetail) {
      window.history.back();
    } else {
      setSelectedSchedule(null);
      setSelectedServiceDate("");
      setError("");
      setMsg("");
    }
  }

  async function handleApply() {
    if (!selectedSchedule || !selectedPubId) return;
    const serviceDate =
      selectedServiceDate ||
      getUpcomingServiceDate(selectedSchedule, new Date()) ||
      selectedSchedule.specific_date ||
      "";
    if (!serviceDate) return;
    const curNow = new Date();
    if (!canPlanTeams) {
      const win = checkApplicationWindow(serviceDate, selectedSchedule.start_time, curNow);
      if (!win.allowed) {
        showWindowNoticePopup(selectedSchedule, serviceDate, win);
        return;
      }
    } else if (!isBeforeServiceEnd(serviceDate, selectedSchedule, curNow)) {
      setError("이미 종료된 전시대 봉사 시간입니다.");
      return;
    }

    // 이미 취소된 전도인이 하단 버튼으로 재신청하려는 경우 확인 팝업을 먼저 띄움
    const existingCancelled = applications.find(
      (a) =>
        a.schedule_id === selectedSchedule.id &&
        a.service_date === serviceDate &&
        a.publisher_id === selectedPubId &&
        a.is_cancelled
    );
    if (existingCancelled) {
      setConfirmRestoreApp(existingCancelled);
      return;
    }

    setBusy(true);
    setError("");
    setMsg("");
    try {
      await applyCartSlot(selectedSchedule.id, serviceDate, selectedPubId);
      localStorage.setItem("lastCartPublisherId", selectedPubId);
      const pubName = publishers.find((p) => p.id === selectedPubId)?.name ?? "";
      setMsg(`'${pubName}' 전도인 전시대 신청이 완료되었습니다.`);
      const apps = await fetchCartApplications(queryRange.startYmd, effectiveEndYmd);
      setApplications(apps);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  function requestCancel(app: CartApplication) {
    if (!selectedSchedule) return;
    const serviceDate =
      selectedServiceDate ||
      getUpcomingServiceDate(selectedSchedule, new Date()) ||
      selectedSchedule.specific_date ||
      "";
    if (!serviceDate) return;
    const curNow = new Date();
    if (!canPlanTeams) {
      const win = checkApplicationWindow(serviceDate, selectedSchedule.start_time, curNow);
      if (!win.allowed) {
        showWindowNoticePopup(selectedSchedule, serviceDate, win);
        return;
      }
    } else if (!isBeforeServiceEnd(serviceDate, selectedSchedule, curNow)) {
      setError("이미 종료된 전시대 봉사 시간입니다.");
      return;
    }
    setCancelStep(1);
    setCancelReasonChoice(CANCEL_REASON_PRESETS[0]);
    setCancelReasonCustom("");
    setConfirmCancelApp(app);
  }

  async function executeCancel() {
    if (!confirmCancelApp) return;
    const finalReason =
      cancelReasonChoice === "custom" ? cancelReasonCustom.trim() : cancelReasonChoice;
    if (!finalReason) {
      setError("취소 사유를 입력해 주세요.");
      return;
    }
    const app = confirmCancelApp;
    setConfirmCancelApp(null);
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await cancelCartSlot(app.id, finalReason);
      setMsg(
        `'${app.publisher_name}' 전도인의 신청이 취소되어 '신청 취소자' 명단으로 이동되었습니다. (사유: ${finalReason})`
      );
      const apps = await fetchCartApplications(queryRange.startYmd, effectiveEndYmd);
      setApplications(apps);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  function handleRestoreCancelled(app: CartApplication) {
    if (!selectedSchedule) return;
    const serviceDate =
      selectedServiceDate ||
      getUpcomingServiceDate(selectedSchedule, new Date()) ||
      selectedSchedule.specific_date ||
      "";
    if (!serviceDate) return;
    const curNow = new Date();
    if (!canPlanTeams) {
      const win = checkApplicationWindow(serviceDate, selectedSchedule.start_time, curNow);
      if (!win.allowed) {
        showWindowNoticePopup(selectedSchedule, serviceDate, win);
        return;
      }
    } else if (!isBeforeServiceEnd(serviceDate, selectedSchedule, curNow)) {
      setError("이미 종료된 전시대 봉사 시간입니다.");
      return;
    }
    setConfirmRestoreApp(app);
  }

  async function executeRestoreCancelled() {
    if (!selectedSchedule || !confirmRestoreApp) return;
    const app = confirmRestoreApp;
    const serviceDate =
      selectedServiceDate ||
      getUpcomingServiceDate(selectedSchedule, new Date()) ||
      selectedSchedule.specific_date ||
      "";
    if (!serviceDate) return;
    setConfirmRestoreApp(null);
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await applyCartSlot(selectedSchedule.id, serviceDate, app.publisher_id);
      localStorage.setItem("lastCartPublisherId", app.publisher_id);
      setMsg(`'${app.publisher_name}' 전도인의 전시대 신청이 다시 복구되었습니다.`);
      const apps = await fetchCartApplications(queryRange.startYmd, effectiveEndYmd);
      setApplications(apps);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  const filteredPublishers = useMemo(() => {
    const q = searchPub.trim();
    if (!q) return publishers;
    return publishers.filter((p) => matchName(p.name, q));
  }, [publishers, searchPub]);

  /** 특정 일정에 편성된 장소별 + 호별·비공식 조 요약 배열 생성 */
  function getFormattedPlansForSlot(scheduleId: string, serviceDate: string) {
    const list: { locName: string; teamCount: number; teamLines: string[]; accent: string }[] = [];
    for (const loc of locations) {
      const plan = teamPlans.find(
        (p) =>
          p.schedule_id === scheduleId &&
          p.service_date === serviceDate &&
          p.location_id === loc.id
      );
      if (!plan) continue;
      const lines: string[] = [];
      (plan.teams ?? []).slice(0, plan.team_count).forEach((members, idx) => {
        const valid = members.map((m) => m.trim()).filter(Boolean);
        if (valid.length > 0) {
          lines.push(`${idx + 1}조: ${valid.join(", ")}`);
        }
      });
      if (lines.length > 0) {
        list.push({
          locName: loc.name,
          teamCount: plan.team_count,
          teamLines: lines,
          accent: "#15803d",
        });
      }
    }
    for (const sec of EXTRA_PLAN_SECTIONS) {
      const extra = extraTeamPlans.find(
        (p) =>
          p.schedule_id === scheduleId &&
          p.service_date === serviceDate &&
          p.plan_type === sec.type
      );
      if (!extra) continue;
      const lines: string[] = [];
      (extra.teams ?? []).slice(0, extra.team_count).forEach((members, idx) => {
        const valid = members.map((m) => m.trim()).filter(Boolean);
        if (valid.length > 0) {
          lines.push(`${idx + 1}조: ${valid.join(", ")}`);
        }
      });
      if (lines.length > 0) {
        list.push({
          locName: `${sec.icon} ${sec.title}`,
          teamCount: extra.team_count,
          teamLines: lines,
          accent: sec.accent,
        });
      }
    }
    return list;
  }

  async function copySlotTeamSummary(s: CartSchedule, serviceDate: string) {
    const slotPlans = teamPlans.filter(
      (p) => p.schedule_id === s.id && p.service_date === serviceDate
    );
    const slotExtraPlans = extraTeamPlans.filter(
      (p) => p.schedule_id === s.id && p.service_date === serviceDate
    );
    const text = buildTeamSummaryText(s, serviceDate, locations, slotPlans, slotExtraPlans);
    try {
      await navigator.clipboard.writeText(text);
      setMsg("📋 조 편성 내역이 복사되었습니다. 카카오톡 등에 붙여넣기 하세요.");
    } catch {
      window.prompt("아래 조 편성 내용을 복사하세요:", text);
    }
  }

  if (showAdminConfig) {
    return (
      <CartAdmin
        onBack={() => {
          setShowAdminConfig(false);
          loadAll();
        }}
      />
    );
  }

  if (loading) return <div className="loading">전시대 일정을 불러오는 중...</div>;

  // 신청 불가 시간 안내 팝업
  const popupModal = popupMessage && (
    <div className="modal-back" onClick={() => setPopupMessage(null)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>⏰ 전시대 신청 가능 시간 안내</h3>
        <div
          className="notice"
          style={{ whiteSpace: "pre-line", lineHeight: 1.6, fontSize: "var(--fs-base)" }}
        >
          {popupMessage}
        </div>
        <button className="btn-primary" onClick={() => setPopupMessage(null)}>
          확인
        </button>
      </div>
    </div>
  );

  // 신청 취소 2단계 팝업 모달 (1단계: 취소 대상 이름 확인 -> 2단계: 취소 사유 선택 및 직접 입력)
  const cancelConfirmModal = confirmCancelApp && (
    <div className="modal-back" onClick={() => setConfirmCancelApp(null)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        {cancelStep === 1 ? (
          <>
            <h3>⚠ 전시대 신청 취소 확인 (1/2)</h3>
            <div
              className="notice"
              style={{ lineHeight: 1.6, fontSize: "var(--fs-base)", marginBottom: 14 }}
            >
              정말 <b style={{ color: "var(--c-danger)" }}>'{confirmCancelApp.publisher_name}'</b> 전도인의 전시대 신청을 취소하는 것이 맞습니까?
              <div className="muted" style={{ marginTop: 6, fontSize: "var(--fs-small)" }}>
                본인이 맞으시면 [예, 맞습니다]를 눌러 다음 단계에서 취소 사유를 선택해 주세요.
              </div>
            </div>
            <div className="row">
              <button
                type="button"
                className="btn-danger"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => setCancelStep(2)}
              >
                예, 맞습니다 →
              </button>
              <button
                type="button"
                className="btn-line"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => setConfirmCancelApp(null)}
              >
                아니오 (닫기)
              </button>
            </div>
          </>
        ) : (
          <>
            <h3>📝 취소 사유 선택 (2/2)</h3>
            <div className="muted" style={{ marginBottom: 10, fontSize: "var(--fs-small)" }}>
              <b>'{confirmCancelApp.publisher_name}'</b> 전도인의 신청 취소 사유를 선택해 주세요.
            </div>

            <div className="field" style={{ marginBottom: 12 }}>
              <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                {CANCEL_REASON_PRESETS.map((reason) => (
                  <button
                    key={reason}
                    type="button"
                    className={`choice-btn ${cancelReasonChoice === reason ? "selected" : ""}`}
                    onClick={() => setCancelReasonChoice(reason)}
                    style={{ textAlign: "left" }}
                  >
                    {cancelReasonChoice === reason ? "✓ " : ""}
                    {reason}
                  </button>
                ))}
                <button
                  type="button"
                  className={`choice-btn ${cancelReasonChoice === "custom" ? "selected" : ""}`}
                  onClick={() => setCancelReasonChoice("custom")}
                  style={{ textAlign: "left" }}
                >
                  {cancelReasonChoice === "custom" ? "✓ " : ""}
                  직접 입력
                </button>
              </div>
              {cancelReasonChoice === "custom" && (
                <input
                  type="text"
                  value={cancelReasonCustom}
                  onChange={(e) => setCancelReasonCustom(e.target.value)}
                  placeholder="취소 사유를 직접 입력해 주세요"
                  autoFocus
                  style={{ marginTop: 8 }}
                />
              )}
            </div>

            <div className="muted" style={{ marginBottom: 12, fontSize: "var(--fs-small)" }}>
              취소하면 삭제되지 않고 아래 '신청 취소자' 명단으로 이동되며, 언제든 다시 신청(복구)할 수 있습니다.
            </div>

            <div className="row">
              <button
                type="button"
                className="btn-danger"
                style={{ flex: 1 }}
                disabled={busy || (cancelReasonChoice === "custom" && !cancelReasonCustom.trim())}
                onClick={executeCancel}
              >
                취소 완료
              </button>
              <button
                type="button"
                className="btn-line"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => setConfirmCancelApp(null)}
              >
                닫기 (유지)
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );

  // 취소 후 재신청 확인 팝업 모달 (실수로 재신청하는 것 방지)
  const restoreConfirmModal = confirmRestoreApp && selectedSchedule && (
    <div className="modal-back" onClick={() => setConfirmRestoreApp(null)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>🔄 전시대 재신청 확인</h3>
        <div style={{ marginBottom: 12, lineHeight: 1.6 }}>
          <strong style={{ color: "var(--c-primary)", fontSize: "var(--fs-lg)" }}>
            {confirmRestoreApp.publisher_name}
          </strong>{" "}
          전도인의 취소된 전시대 신청을 정말 다시 복구(재신청)하시겠습니까?
        </div>
        <div
          className="muted"
          style={{
            fontSize: "var(--fs-small)",
            marginBottom: 14,
            padding: "8px 10px",
            background: "var(--c-surface)",
            borderRadius: 8,
            lineHeight: 1.5,
          }}
        >
          <div>
            📌 일정:{" "}
            {fmtMonthDay(
              selectedServiceDate ||
                getUpcomingServiceDate(selectedSchedule, now) ||
                selectedSchedule.specific_date ||
                ""
            )}{" "}
            {formatScheduleFullTitle(selectedSchedule)}
          </div>
          {confirmRestoreApp.cancel_reason && (
            <div style={{ marginTop: 2 }}>
              이전 취소 사유: <b>{confirmRestoreApp.cancel_reason}</b>
            </div>
          )}
        </div>
        <div className="row">
          <button
            type="button"
            className="btn-primary"
            style={{ flex: 1 }}
            disabled={busy}
            onClick={executeRestoreCancelled}
          >
            네, 재신청합니다
          </button>
          <button
            type="button"
            className="btn-line"
            style={{ flex: 1 }}
            disabled={busy}
            onClick={() => setConfirmRestoreApp(null)}
          >
            아니요 (취소 유지)
          </button>
        </div>
      </div>
    </div>
  );

const SLOT_CANCEL_REASON_PRESETS = [
  "🌧️ 우천으로 인한 취소",
  "⛈️ 기상 악화로 인한 취소",
  "🥶 강추위(한파)로 인한 취소",
  "☀️ 폭염으로 인한 취소",
  "😷 미세먼지·황사로 인한 취소",
];

  function openCancelSlotModal(schedule: CartSchedule, serviceDate: string) {
    setSlotCancelPreset(SLOT_CANCEL_REASON_PRESETS[0]);
    setSlotCancelCustom("");
    setCancelSlotTarget({ schedule, serviceDate });
  }

  async function executeCancelCartSlot() {
    if (!cancelSlotTarget) return;
    const finalReason =
      slotCancelPreset === "custom" ? slotCancelCustom.trim() : slotCancelPreset;
    if (!finalReason) {
      setError("전시대 취소 사유를 입력해 주세요.");
      return;
    }
    const { schedule, serviceDate } = cancelSlotTarget;
    const existingName = slotInfoByKey.get(`${schedule.id}:${serviceDate}`)?.conductor_name ?? "";
    setCancelSlotTarget(null);
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await setCartSlotClosed(schedule.id, serviceDate, true, finalReason, existingName);
      await loadAll();
      // 상세/조 편성 화면에 있었다면 목록으로 복귀해 큰 취소 안내가 즉시 보이도록 함
      if (selectedSchedule) {
        setSelectedSchedule(null);
        setSelectedServiceDate("");
      }
      setMsg(
        `🚨 ${fmtMonthDay(serviceDate)} ${formatScheduleFullTitle(schedule)} 전시대가 취소되었습니다. (사유: ${finalReason})`
      );
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleReopenCartSlot(schedule: CartSchedule, serviceDate: string) {
    const title = `${fmtMonthDay(serviceDate)} ${formatScheduleFullTitle(schedule)}`;
    if (!window.confirm(`'${title}' 전시대 취소를 해제하고 정상 진행으로 복구할까요?`)) {
      return;
    }
    const existingName = slotInfoByKey.get(`${schedule.id}:${serviceDate}`)?.conductor_name ?? "";
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await setCartSlotClosed(schedule.id, serviceDate, false, "", existingName);
      await loadAll();
      setMsg(`✅ '${title}' 전시대 취소가 해제되어 정상 진행으로 복구되었습니다.`);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  // 인도자 전화 걸기 2단계 확인 팝업 (잘못 눌러 바로 전화되는 것 방지)
  const callConfirmModal = callConfirm && (
    <div className="modal-back" onClick={() => setCallConfirm(null)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ marginBottom: 6 }}>📞 {callConfirm.name} 형제</h3>
        <div
          style={{
            fontSize: 20,
            fontWeight: 700,
            color: "var(--c-primary)",
            marginBottom: 14,
            letterSpacing: "0.02em",
          }}
        >
          {callConfirm.phone}
        </div>
        <div className="muted" style={{ fontSize: "var(--fs-small)", marginBottom: 14 }}>
          아래 <b>전화 걸기</b> 버튼을 눌러야 통화가 연결됩니다.
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <a
            href={`tel:${callConfirm.phone.replace(/[^0-9+]/g, "")}`}
            className="btn-primary"
            style={{
              display: "block",
              textAlign: "center",
              textDecoration: "none",
              boxSizing: "border-box",
            }}
            onClick={() => setCallConfirm(null)}
          >
            📞 {callConfirm.name} 형제에게 전화 걸기
          </a>
          <button
            type="button"
            className="btn-line"
            onClick={async () => {
              const target = callConfirm;
              setCallConfirm(null);
              try {
                await navigator.clipboard.writeText(target.phone);
                setMsg(`📋 ${target.name} 형제 전화번호(${target.phone})가 복사되었습니다.`);
              } catch {
                window.prompt("전화번호를 복사하세요:", target.phone);
              }
            }}
          >
            📋 번호 복사
          </button>
          <button
            type="button"
            className="choice-btn"
            onClick={() => setCallConfirm(null)}
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );

  // 봉사인도자 전용: 전시대 봉사 자체 취소(우천·기상 악화·강추위 등) 사유 선택 팝업
  const cancelCartSlotModal = cancelSlotTarget && (
    <div className="modal-back" onClick={() => setCancelSlotTarget(null)}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3 style={{ color: "#b91c1c" }}>🚫 전시대 봉사 취소 안내 등록</h3>
        <div style={{ marginBottom: 10, fontSize: "var(--fs-small)", lineHeight: 1.5 }}>
          <b>
            {fmtMonthDay(cancelSlotTarget.serviceDate)}{" "}
            {formatScheduleFullTitle(cancelSlotTarget.schedule)}
          </b>
          <br />
          전시대 봉사를 취소하고 봉사자들에게 사유를 크게 안내합니다.
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
          {SLOT_CANCEL_REASON_PRESETS.map((preset) => (
            <button
              key={preset}
              type="button"
              className={`choice-btn ${slotCancelPreset === preset ? "selected" : ""}`}
              style={{ textAlign: "left", padding: "9px 12px" }}
              onClick={() => setSlotCancelPreset(preset)}
            >
              {preset}
            </button>
          ))}
          <button
            type="button"
            className={`choice-btn ${slotCancelPreset === "custom" ? "selected" : ""}`}
            style={{ textAlign: "left", padding: "9px 12px" }}
            onClick={() => setSlotCancelPreset("custom")}
          >
            ✏️ 직접 입력
          </button>
          {slotCancelPreset === "custom" && (
            <input
              type="text"
              value={slotCancelCustom}
              onChange={(e) => setSlotCancelCustom(e.target.value)}
              placeholder="예: 태풍 경보로 인한 취소, 회중 특별 행사"
              autoFocus
            />
          )}
        </div>
        <div className="row">
          <button
            type="button"
            className="btn-danger"
            style={{ flex: 1 }}
            disabled={busy || (slotCancelPreset === "custom" && !slotCancelCustom.trim())}
            onClick={executeCancelCartSlot}
          >
            🚫 전시대 취소 확정
          </button>
          <button
            type="button"
            className="btn-line"
            style={{ flex: 1 }}
            disabled={busy}
            onClick={() => setCancelSlotTarget(null)}
          >
            닫기
          </button>
        </div>
      </div>
    </div>
  );

  // 2) 일정을 선택했을 때: 인도자 조 편성 화면('plan') 또는 전시대 신청 화면('apply')
  if (selectedSchedule) {
    const serviceDate =
      selectedServiceDate ||
      getUpcomingServiceDate(selectedSchedule, now) ||
      selectedSchedule.specific_date ||
      "";
    const allSlotApps = applications.filter(
      (a) => a.schedule_id === selectedSchedule.id && a.service_date === serviceDate
    );
    const activeSlotApps = allSlotApps.filter((a) => !a.is_cancelled);
    const cancelledSlotApps = allSlotApps.filter((a) => a.is_cancelled);
    const slotPlans = teamPlans.filter(
      (p) => p.schedule_id === selectedSchedule.id && p.service_date === serviceDate
    );
    const slotExtraPlans = extraTeamPlans.filter(
      (p) => p.schedule_id === selectedSchedule.id && p.service_date === serviceDate
    );

    if (canPlanTeams && detailMode === "plan") {
      const condName = conductorBySlot.get(`${selectedSchedule.id}:${serviceDate}`);
      const condPhone = condName ? phoneByConductorName.get(condName.trim()) : undefined;
      return (
        <>
          <CartTeamPlanner
            key={`${selectedSchedule.id}-${serviceDate}`}
            schedule={selectedSchedule}
            serviceDate={serviceDate}
            conductorName={condName}
            conductorPhone={condPhone}
            locations={locations}
            slotApplications={activeSlotApps}
            cancelledApplications={cancelledSlotApps}
            existingPlans={slotPlans}
            existingExtraPlans={slotExtraPlans}
            allRecentPlans={teamPlans}
            threeMonthsAgoYmd={queryRange.threeMonthsAgoYmd}
            onBack={closeDetail}
            onReload={loadAll}
            onSwitchToApplyView={() => setDetailMode("apply")}
            onRequestCancelSlot={() => openCancelSlotModal(selectedSchedule, serviceDate)}
          />
          {cancelCartSlotModal}
        </>
      );
    }

    const appliedPubIds = new Set(activeSlotApps.map((a) => a.publisher_id));
    const cancelledPubIds = new Set(cancelledSlotApps.map((a) => a.publisher_id));
    const selectedPub = publishers.find((p) => p.id === selectedPubId);
    const alreadyAppliedApp = activeSlotApps.find((a) => a.publisher_id === selectedPubId);
    const win = checkApplicationWindow(serviceDate, selectedSchedule.start_time, now);
    const formattedPlans = getFormattedPlansForSlot(selectedSchedule.id, serviceDate);
    const revealInfo = getTeamPlanRevealTime(serviceDate, selectedSchedule);
    const isPlanVisible = canPlanTeams || now.getTime() >= revealInfo.revealAt.getTime();

    return (
      <div>
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
            marginBottom: 12,
          }}
        >
          <button className="btn-line" onClick={closeDetail}>
            ← 전시대 목록으로
          </button>
          {canPlanTeams && (
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", justifyContent: "flex-end" }}>
              <button
                className="btn-line"
                style={{
                  fontSize: "var(--fs-small)",
                  padding: "6px 10px",
                  color: "#b91c1c",
                  borderColor: "#fca5a5",
                  background: "#fef2f2",
                  fontWeight: 700,
                }}
                onClick={() => openCancelSlotModal(selectedSchedule, serviceDate)}
              >
                🚫 전시대 취소
              </button>
              <button
                className="btn-line"
                style={{ fontSize: "var(--fs-small)", padding: "6px 12px" }}
                onClick={() => setDetailMode("plan")}
              >
                📋 조 편성 화면으로
              </button>
            </div>
          )}
        </div>

        <div className="card-box" style={{ padding: 14, borderColor: "var(--c-primary)" }}>
          <div
            className="muted"
            style={{
              display: "flex",
              alignItems: "center",
              flexWrap: "wrap",
              gap: 6,
              fontSize: "var(--fs-small)",
              marginBottom: 4,
            }}
          >
            <span>
              {fmtMonthDay(serviceDate)} ({DAY_NAMES[selectedSchedule.day_of_week]})
            </span>
            {selectedSchedule.specific_date && (
              <span
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  padding: "2px 8px",
                  borderRadius: 999,
                  background: "#fef3c7",
                  border: "1px solid #fcd34d",
                  color: "#92400e",
                  fontSize: 12,
                  fontWeight: 700,
                }}
              >
                📌 특별 일정
              </span>
            )}
          </div>
          <div style={{ fontWeight: 700, fontSize: "var(--fs-lg)", marginBottom: 6 }}>
            {formatScheduleFullTitle(selectedSchedule)}
          </div>
          {(() => {
            const condName = conductorBySlot.get(`${selectedSchedule.id}:${serviceDate}`);
            if (!condName) return null;
            const condPhone = phoneByConductorName.get(condName.trim());
            return (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: 6,
                  fontSize: "var(--fs-small)",
                  fontWeight: 700,
                  color: "#0f766e",
                  marginBottom: 6,
                }}
              >
                <span>👤 전시대 인도자: {condName} 형제</span>
                {condPhone && (
                  <button
                    type="button"
                    onClick={() => setCallConfirm({ name: condName, phone: condPhone })}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 3,
                      padding: "2px 8px",
                      minHeight: 0,
                      borderRadius: 999,
                      border: "1px solid #99f6e4",
                      background: "#f0fdfa",
                      color: "#0f766e",
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: "pointer",
                    }}
                  >
                    📞 {condPhone}
                  </button>
                )}
              </div>
            );
          })()}
          <div className="muted" style={{ fontSize: "var(--fs-small)" }}>
            {canPlanTeams
              ? `인도자 권한: 봉사 종료(${selectedSchedule.end_time})까지 전도인 추가 신청 및 취소 가능`
              : `신청·취소 마감: ${win.closeAtStr}까지 (시작 1시간 전)`}
          </div>
        </div>

        {/* 편성된 조 현황: 인도자/관리자는 항상 표시, 전시대 계정은 봉사모임 시간부터 공개 */}
        {formattedPlans.length > 0 && isPlanVisible && (
          <div
            className="card-box"
            style={{
              padding: 14,
              background: "#f0fdf4",
              borderColor: "#86efac",
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 8,
              }}
            >
              <span style={{ fontWeight: 700, fontSize: "calc(var(--fs-base) * 1.1)", color: "#166534" }}>
                📍 편성된 전시대 조 현황
                {canPlanTeams && now.getTime() < revealInfo.revealAt.getTime() && (
                  <span style={{ fontWeight: 400, marginLeft: 6, color: "#15803d", fontSize: "var(--fs-small)" }}>
                    (전시대 계정에는 {revealInfo.revealLabel}부터 공개됨)
                  </span>
                )}
              </span>
              <button
                type="button"
                className="btn-line"
                style={{ minHeight: 0, padding: "2px 8px", fontSize: 12 }}
                onClick={() => copySlotTeamSummary(selectedSchedule, serviceDate)}
              >
                📋 복사
              </button>
            </div>
            {formattedPlans.map((fp, i) => (
              <div
                key={i}
                style={{
                  fontSize: "calc(var(--fs-base) * 1.12)",
                  lineHeight: 1.55,
                  marginTop: i > 0 ? 8 : 0,
                }}
              >
                <div style={{ fontWeight: 700, color: fp.accent }}>
                  • {fp.locName} ({fp.teamCount}조)
                </div>
                <div style={{ paddingLeft: 10, color: "#1e293b", fontWeight: 600 }}>
                  {fp.teamLines.join(" / ")}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* 이미 신청한 사람들 이름 (전시대 계정에서는 조 편성이 공개되면 헷갈리지 않도록 숨김) */}
        {(canPlanTeams || !(formattedPlans.length > 0 && isPlanVisible)) && (
        <div className="card-box" style={{ padding: 12 }}>
          <div
            style={{
              fontWeight: 700,
              fontSize: "var(--fs-small)",
              color: "var(--c-muted)",
              marginBottom: 8,
            }}
          >
            신청한 전도인 ({activeSlotApps.length}명)
          </div>
          {activeSlotApps.length === 0 ? (
            <div className="muted" style={{ fontSize: "var(--fs-small)" }}>
              아직 신청한 사람이 없습니다. 아래에서 이름을 선택해 신청해 주세요.
            </div>
          ) : (
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {activeSlotApps.map((a) => {
                const cnt = threeMonthParticipationCounts.get(a.publisher_name.trim()) ?? 0;
                return (
                  <span
                    key={a.id}
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      gap: 6,
                      padding: "4px 10px",
                      borderRadius: 999,
                      background: "#eff6ff",
                      border: "1px solid #bfdbfe",
                      fontSize: "var(--fs-small)",
                      fontWeight: 600,
                      color: "#1e40af",
                    }}
                  >
                    <span>
                      {a.publisher_name}
                      {canPlanTeams && (
                        <span style={{ fontSize: 11, fontWeight: 400, marginLeft: 3, opacity: 0.85 }}>
                          ({cnt}회)
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => requestCancel(a)}
                      style={{
                        minHeight: 0,
                        padding: "1px 6px",
                        fontSize: 12,
                        borderRadius: 999,
                        border: "1px solid #fca5a5",
                        background: "#fef2f2",
                        color: "#b91c1c",
                        fontWeight: 700,
                      }}
                    >
                      취소
                    </button>
                  </span>
                );
              })}
            </div>
          )}

          {/* 신청 취소자 명단 (삭제하지 않고 따로 표시 + 다시 신청하면 복구) */}
          {cancelledSlotApps.length > 0 && (
            <div
              style={{
                marginTop: 12,
                paddingTop: 10,
                borderTop: "1px dashed var(--c-border)",
              }}
            >
              <div
                style={{
                  fontWeight: 700,
                  fontSize: "var(--fs-small)",
                  color: "var(--c-muted)",
                  marginBottom: 6,
                }}
              >
                신청 취소자 ({cancelledSlotApps.length}명) — 실수로 취소한 경우 [재신청]을 누르세요
              </div>
              <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                {cancelledSlotApps.map((a) => {
                  const cnt = threeMonthParticipationCounts.get(a.publisher_name.trim()) ?? 0;
                  return (
                    <span
                      key={a.id}
                      style={{
                        display: "inline-flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "4px 10px",
                        borderRadius: 999,
                        background: "#f8fafc",
                        border: "1px solid #cbd5e1",
                        fontSize: "var(--fs-small)",
                        fontWeight: 600,
                        color: "#64748b",
                      }}
                    >
                      <span>
                        <span style={{ textDecoration: "line-through" }}>
                          {a.publisher_name}
                          {canPlanTeams && (
                            <span style={{ fontSize: 11, fontWeight: 400, marginLeft: 3 }}>
                              ({cnt}회)
                            </span>
                          )}
                        </span>
                        {a.cancel_reason && (
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 400,
                              marginLeft: 4,
                              color: "#94a3b8",
                            }}
                          >
                            · {a.cancel_reason}
                          </span>
                        )}
                      </span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => handleRestoreCancelled(a)}
                        style={{
                          minHeight: 0,
                          padding: "1px 6px",
                          fontSize: 12,
                          borderRadius: 999,
                          border: "1px solid #86efac",
                          background: "#f0fdf4",
                          color: "#15803d",
                          fontWeight: 700,
                        }}
                      >
                        재신청
                      </button>
                    </span>
                  );
                })}
              </div>
            </div>
          )}
        </div>
        )}

        {error && <div className="error-msg">{error}</div>}
        {msg && <div className="notice">{msg}</div>}

        {/* 신청자 본인 이름 선택 */}
        <div className="field" style={{ marginTop: 14 }}>
          <label>
            신청할 본인 이름 선택
            {selectedPub && (
              <span style={{ color: "var(--c-primary)", marginLeft: 8, fontWeight: 700 }}>
                · 선택됨: {selectedPub.name}
              </span>
            )}
          </label>
          <input
            type="text"
            value={searchPub}
            onChange={(e) => setSearchPub(e.target.value)}
            placeholder="이름 또는 초성 검색 (예: 박보람, ㅂㅂㄹ)"
            style={{ marginBottom: 8 }}
          />
          <div className="choice-grid" style={{ maxHeight: 240, overflowY: "auto" }}>
            {filteredPublishers.length === 0 ? (
              <div className="muted" style={{ padding: "8px 0" }}>
                검색 결과가 없습니다.
              </div>
            ) : (
              filteredPublishers.map((p) => {
                const isApplied = appliedPubIds.has(p.id);
                const isCancelled = cancelledPubIds.has(p.id);
                const isSelected = selectedPubId === p.id;
                const cnt = threeMonthParticipationCounts.get(p.name.trim()) ?? 0;
                return (
                  <button
                    key={p.id}
                    type="button"
                    className={`choice-btn ${isSelected ? "selected" : ""}`}
                    onClick={() => setSelectedPubId(p.id)}
                  >
                    {p.name}
                    {canPlanTeams && (
                      <span
                        style={{
                          fontSize: 11,
                          fontWeight: 400,
                          marginLeft: 3,
                          color: isSelected ? "#fff" : "var(--c-muted)",
                        }}
                      >
                        ({cnt}회)
                      </span>
                    )}
                    {isApplied ? " (신청됨)" : isCancelled ? " (취소됨)" : ""}
                  </button>
                );
              })
            )}
          </div>
        </div>

        {alreadyAppliedApp ? (
          <button
            className="btn-danger"
            style={{ width: "100%", marginTop: 8 }}
            disabled={busy}
            onClick={() => requestCancel(alreadyAppliedApp)}
          >
            {busy ? "처리 중..." : `'${selectedPub?.name}' 신청 취소하기`}
          </button>
        ) : (
          <button
            className="btn-primary"
            style={{ marginTop: 8 }}
            disabled={busy || !selectedPubId}
            onClick={handleApply}
          >
            {busy
              ? "신청 중..."
              : selectedPub
                ? `'${selectedPub.name}' 이름으로 전시대 신청하기`
                : "이름을 선택해 주세요"}
          </button>
        )}

        {popupModal}
        {callConfirmModal}
        {restoreConfirmModal}
        {cancelCartSlotModal}
        {cancelConfirmModal}
      </div>
    );
  }

  // 1) 첫 화면: 다가오는 전시대 리스트 (이미 완료된 일정은 다음 주로 전환하여 표시)
  return (
    <div>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginBottom: 8,
        }}
      >
        <h2
          className="section-title"
          style={{ margin: 0, display: "flex", alignItems: "center", gap: 8 }}
        >
          <img
            src={cartStandImg}
            alt="전시대"
            style={{
              height: 36,
              width: "auto",
              objectFit: "contain",
              mixBlendMode: "multiply",
              flexShrink: 0,
            }}
          />
          <span>
            전시대 신청 ({fmtMonthDay(queryRange.todayYmd)} ~ {fmtMonthDay(queryRange.weekEndYmd)})
          </span>
        </h2>
        {isAdmin && (
          <button
            className="btn-line"
            style={{ padding: "6px 12px", minHeight: 0, fontSize: "var(--fs-small)" }}
            onClick={() => setShowAdminConfig(true)}
          >
            ⚙ 전시대 설정
          </button>
        )}
      </div>

      <div className="notice">
        {canPlanTeams ? (
          <>
            인도자 화면입니다. 일정을 선택하면 <b>장소별(최대 3곳) 전시대 조를 계획·편성</b>할 수 있으며, <b>봉사 종료 시각까지</b> 전도인 추가 신청 및 취소가 가능합니다.
          </>
        ) : (
          <>
            전시대 신청 및 취소는 <b>그 전날(오전 0시)부터 전시대 시작 1시간 전까지</b> 가능합니다.
            신청할 시간대를 눌러 주세요.
          </>
        )}
      </div>

      {/* 취소된 전시대 일정이 있을 경우 신청 페이지 최상단에 대형 취소 안내 배너 표시 */}
      {(() => {
        const urgentCancelled = upcomingItems.filter(({ schedule: s, serviceDate }) => {
          const info = slotInfoByKey.get(`${s.id}:${serviceDate}`);
          if (!info?.is_closed) return false;
          const reason = info.closure_reason || "";
          return !reason.includes("상가봉사");
        });
        if (urgentCancelled.length === 0) return null;
        return (
          <div
            style={{
              background: "#fef2f2",
              border: "2px solid #dc2626",
              borderRadius: 12,
              padding: "14px 16px",
              marginBottom: 14,
            }}
          >
            <div
              style={{
                fontSize: "var(--fs-lg)",
                fontWeight: 800,
                color: "#b91c1c",
                marginBottom: 8,
              }}
            >
              🚨 전시대 봉사 취소 안내
            </div>
            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              {urgentCancelled.map(({ schedule: s, serviceDate }) => {
                const info = slotInfoByKey.get(`${s.id}:${serviceDate}`);
                const reason = info?.closure_reason || "전시대 취소";
                const condName = info?.conductor_name?.trim() || "";
                const condPhone = condName ? phoneByConductorName.get(condName) : undefined;
                return (
                  <div
                    key={`banner-${s.id}-${serviceDate}`}
                    style={{
                      background: "#ffffff",
                      border: "1px solid #fecaca",
                      borderRadius: 10,
                      padding: "10px 12px",
                    }}
                  >
                    <div style={{ fontWeight: 700, fontSize: "var(--fs-base)", color: "#111827" }}>
                      📅 {fmtMonthDay(serviceDate)} ({DAY_NAMES[s.day_of_week]}){" "}
                      {formatScheduleFullTitle(s)}
                    </div>
                    <div
                      style={{
                        marginTop: 4,
                        fontSize: "var(--fs-base)",
                        fontWeight: 800,
                        color: "#dc2626",
                      }}
                    >
                      사유: {reason}
                    </div>
                    {condName && (
                      <div
                        style={{
                          marginTop: 6,
                          display: "flex",
                          alignItems: "center",
                          flexWrap: "wrap",
                          gap: 6,
                          fontSize: "var(--fs-small)",
                          color: "#374151",
                          fontWeight: 600,
                        }}
                      >
                        <span>👤 담당 인도자: {condName} 형제</span>
                        {condPhone && (
                          <button
                            type="button"
                            onClick={() => setCallConfirm({ name: condName, phone: condPhone })}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: 3,
                              padding: "2px 8px",
                              minHeight: 0,
                              borderRadius: 999,
                              border: "1px solid #fca5a5",
                              background: "#fef2f2",
                              color: "#b91c1c",
                              fontSize: 12,
                              fontWeight: 700,
                              cursor: "pointer",
                            }}
                          >
                            📞 {condPhone}
                          </button>
                        )}
                      </div>
                    )}
                    {canPlanTeams && (
                      <button
                        type="button"
                        className="btn-line"
                        disabled={busy}
                        onClick={() => handleReopenCartSlot(s, serviceDate)}
                        style={{
                          marginTop: 8,
                          padding: "5px 10px",
                          minHeight: 0,
                          fontSize: 12,
                          color: "#15803d",
                          borderColor: "#86efac",
                          background: "#f0fdf4",
                          fontWeight: 700,
                        }}
                      >
                        🔄 취소 해제 (정상 진행으로 복구)
                      </button>
                    )}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })()}

      {error && <div className="error-msg">{error}</div>}
      {msg && <div className="notice">{msg}</div>}

      {upcomingItems.length === 0 ? (
        <div className="muted" style={{ padding: "16px 0" }}>
          등록된 전시대 일정이 없습니다.
        </div>
      ) : (
        upcomingItems.map(({ schedule: s, serviceDate }) => {
          const slotInfo = slotInfoByKey.get(`${s.id}:${serviceDate}`);
          const isClosed = Boolean(slotInfo?.is_closed);
          const closureReason = slotInfo?.closure_reason || "전시대 휴무";
          const isBizClosure = isClosed && closureReason.includes("상가봉사");
          const isUrgentCancelled = isClosed && !isBizClosure;
          const win = checkApplicationWindow(serviceDate, s.start_time, now);
          const allSlotApps = applications.filter(
            (a) => a.schedule_id === s.id && a.service_date === serviceDate
          );
          const slotApps = allSlotApps.filter((a) => !a.is_cancelled);
          const cancelledApps = allSlotApps.filter((a) => a.is_cancelled);
          const formattedPlans = getFormattedPlansForSlot(s.id, serviceDate);
          const revealInfo = getTeamPlanRevealTime(serviceDate, s);
          const isPlanVisible = canPlanTeams || now.getTime() >= revealInfo.revealAt.getTime();
          const isSpecialSchedule = Boolean(s.specific_date);
          // 전시대 계정에서 신청 비활성화(전날 이전 / 마감)이고, 조 편성 공개·긴급 취소가 아닌 카드는 약간 흐리게 표시
          const isDimmedForCart =
            !canPlanTeams &&
            !isUrgentCancelled &&
            !win.allowed &&
            !(formattedPlans.length > 0 && isPlanVisible);

          return (
            <div
              key={`${s.id}-${serviceDate}`}
              className="card-box"
              style={{
                padding: 14,
                overflow: "hidden",
                opacity: isDimmedForCart
                  ? isSpecialSchedule && win.status === "before"
                    ? 0.88
                    : 0.52
                  : isBizClosure
                  ? 0.68
                  : 1,
                background: isUrgentCancelled
                  ? "#fef2f2"
                  : isSpecialSchedule && !isBizClosure && (win.status === "before" || win.allowed)
                  ? "#fffbeb"
                  : isBizClosure || isDimmedForCart
                  ? "#edf1f5"
                  : undefined,
                borderColor: isUrgentCancelled
                  ? "#dc2626"
                  : isBizClosure
                  ? "#cbd5e1"
                  : isSpecialSchedule && win.status === "before"
                  ? "#fcd34d"
                  : isDimmedForCart
                  ? "#cbd5e1"
                  : win.allowed || canPlanTeams
                  ? "var(--c-primary)"
                  : "var(--c-border)",
                borderWidth: isUrgentCancelled ? 2 : undefined,
              }}
            >
              <div
                onClick={() => handleSelectSchedule(s, serviceDate)}
                style={{ cursor: isClosed ? "not-allowed" : "pointer" }}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 6,
                    marginBottom: 4,
                  }}
                >
                  <span
                    className="muted"
                    style={{
                      display: "inline-flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 6,
                      fontSize: "var(--fs-small)",
                      fontWeight: 600,
                      whiteSpace: "nowrap",
                    }}
                  >
                    <span>
                      {fmtMonthDay(serviceDate)} ({DAY_NAMES[s.day_of_week]})
                    </span>
                    {isSpecialSchedule && (
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          padding: "2px 7px",
                          borderRadius: 999,
                          background: "#fef3c7",
                          border: "1px solid #f59e0b",
                          color: "#92400e",
                          fontSize: 11,
                          fontWeight: 700,
                        }}
                      >
                        📌 특별 일정
                      </span>
                    )}
                  </span>
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: 6,
                      maxWidth: "100%",
                    }}
                  >
                    {isClosed ? (
                      <span
                        className="caution-badge soft"
                        style={{
                          background: isUrgentCancelled ? "#dc2626" : "#b45309",
                          color: "#fff",
                          padding: "3px 8px",
                          fontWeight: 700,
                          maxWidth: "100%",
                          whiteSpace: "normal",
                          textAlign: "center",
                        }}
                      >
                        {isUrgentCancelled ? "🚨 전시대 취소" : `🚫 ${closureReason} (전시대 없음)`}
                      </span>
                    ) : (
                      <>
                        {canPlanTeams && (
                          <span
                            className="round-badge-2"
                            style={{ padding: "3px 8px", fontSize: 12 }}
                          >
                            조 계획하기 →
                          </span>
                        )}
                        {win.status === "open" ? (
                          <span
                            className="done-badge"
                            style={{ background: "#16a34a", color: "#fff", padding: "3px 8px" }}
                          >
                            신청 가능
                          </span>
                        ) : win.status === "before" ? (
                          <span
                            className="caution-badge soft"
                            style={{
                              background: "#64748b",
                              color: "#fff",
                              padding: "4px 8px",
                              maxWidth: "100%",
                              flexShrink: 1,
                              whiteSpace: "normal",
                              wordBreak: "keep-all",
                              lineHeight: 1.25,
                              textAlign: "center",
                            }}
                          >
                            전날부터 신청 가능
                          </span>
                        ) : (
                          <span
                            className="caution-badge soft"
                            style={{ background: "#94a3b8", color: "#fff", padding: "3px 8px" }}
                          >
                            마감
                          </span>
                        )}
                      </>
                    )}
                  </div>
                </div>

                <div
                  style={{
                    fontWeight: 700,
                    fontSize: "var(--fs-base)",
                    color: isClosed ? "var(--c-muted)" : "var(--c-text)",
                    textDecoration: isClosed ? "line-through" : "none",
                    marginBottom: 4,
                  }}
                >
                  {formatScheduleFullTitle(s)}
                </div>

                {isClosed ? (
                  <div>
                    <div
                      style={{
                        fontSize: isUrgentCancelled ? "var(--fs-base)" : "var(--fs-small)",
                        color: isUrgentCancelled ? "#dc2626" : "#b45309",
                        fontWeight: 800,
                      }}
                    >
                      {isUrgentCancelled
                        ? `🚨 취소 사유: ${closureReason}`
                        : `${closureReason}으로 인해 이 시간대는 전시대 봉사가 없습니다.`}
                    </div>

                    {/* 전시대 취소 시에도 신청자 명단은 그대로 표시 */}
                    {isUrgentCancelled && (
                      <div
                        style={{
                          marginTop: 6,
                          fontSize: "var(--fs-small)",
                          color: slotApps.length > 0 ? "#374151" : "var(--c-muted)",
                          fontWeight: slotApps.length > 0 ? 600 : 400,
                        }}
                      >
                        {slotApps.length > 0 ? (
                          <>
                            신청자 ({slotApps.length}명):{" "}
                            {slotApps.map((a, idx) => {
                              const cnt = threeMonthParticipationCounts.get(a.publisher_name.trim()) ?? 0;
                              return (
                                <span key={a.id}>
                                  {idx > 0 ? ", " : ""}
                                  {a.publisher_name}
                                  {canPlanTeams && (
                                    <span
                                      style={{
                                        fontSize: 11,
                                        fontWeight: 400,
                                        color: "var(--c-muted)",
                                        marginLeft: 2,
                                      }}
                                    >
                                      ({cnt}회)
                                    </span>
                                  )}
                                </span>
                              );
                            })}
                          </>
                        ) : (
                          "신청자 없음"
                        )}
                      </div>
                    )}

                    {canPlanTeams && isUrgentCancelled && (
                      <button
                        type="button"
                        className="btn-line"
                        disabled={busy}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleReopenCartSlot(s, serviceDate);
                        }}
                        style={{
                          marginTop: 8,
                          padding: "5px 10px",
                          minHeight: 0,
                          fontSize: 12,
                          color: "#15803d",
                          borderColor: "#86efac",
                          background: "#f0fdf4",
                          fontWeight: 700,
                        }}
                      >
                        🔄 취소 해제 (정상 진행으로 복구)
                      </button>
                    )}
                  </div>
                ) : (
                  <>
                    {/* 해당 날짜·시간대의 전시대 인도자 형제 및 전화번호 가로 표시 */}
                    {(() => {
                      const condName = conductorBySlot.get(`${s.id}:${serviceDate}`);
                      if (!condName) return null;
                      const condPhone = phoneByConductorName.get(condName.trim());
                      return (
                        <div
                          style={{
                            display: "flex",
                            alignItems: "center",
                            flexWrap: "wrap",
                            gap: 6,
                            fontSize: "var(--fs-small)",
                            fontWeight: 700,
                            color: "#0f766e",
                            marginBottom: 6,
                          }}
                        >
                          <span>👤 인도자: {condName} 형제</span>
                          {condPhone && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setCallConfirm({ name: condName, phone: condPhone });
                              }}
                              style={{
                                display: "inline-flex",
                                alignItems: "center",
                                gap: 3,
                                padding: "2px 8px",
                                minHeight: 0,
                                borderRadius: 999,
                                border: "1px solid #99f6e4",
                                background: "#f0fdfa",
                                color: "#0f766e",
                                fontSize: 12,
                                fontWeight: 600,
                                cursor: "pointer",
                              }}
                            >
                              📞 {condPhone}
                            </button>
                          )}
                        </div>
                      );
                    })()}

                    {/* 이미 신청한 사람들 이름 (전시대 계정에서는 조 편성이 공개되면 헷갈리지 않도록 숨김) */}
                    {(canPlanTeams || !(formattedPlans.length > 0 && isPlanVisible)) && (
                      <>
                        <div
                          style={{
                            fontSize: "var(--fs-small)",
                            color: slotApps.length > 0 ? "var(--c-primary)" : "var(--c-muted)",
                            fontWeight: slotApps.length > 0 ? 600 : 400,
                          }}
                        >
                          {slotApps.length > 0 ? (
                            <>
                              신청자 ({slotApps.length}명):{" "}
                              {slotApps.map((a, idx) => {
                                const cnt = threeMonthParticipationCounts.get(a.publisher_name.trim()) ?? 0;
                                return (
                                  <span key={a.id}>
                                    {idx > 0 ? ", " : ""}
                                    {a.publisher_name}
                                    {canPlanTeams && (
                                      <span
                                        style={{
                                          fontSize: 11,
                                          fontWeight: 400,
                                          color: "var(--c-muted)",
                                          marginLeft: 2,
                                        }}
                                      >
                                        ({cnt}회)
                                      </span>
                                    )}
                                  </span>
                                );
                              })}
                            </>
                          ) : (
                            "신청자 없음"
                          )}
                        </div>

                        {/* 신청 취소자가 있는 경우 아래에 작게 표시 */}
                        {cancelledApps.length > 0 && (
                          <div
                            style={{
                              fontSize: 12,
                              color: "var(--c-muted)",
                              marginTop: 4,
                            }}
                          >
                            신청 취소자 ({cancelledApps.length}명):{" "}
                            {cancelledApps.map((a, idx) => (
                              <span key={a.id}>
                                {idx > 0 ? ", " : ""}
                                <span style={{ textDecoration: "line-through" }}>{a.publisher_name}</span>
                                {a.cancel_reason ? `(${a.cancel_reason})` : ""}
                              </span>
                            ))}
                          </div>
                        )}
                      </>
                    )}
                  </>
                )}
              </div>

              {/* 편성된 전시대 조 현황 표시 (인도자/관리자는 항상 표시, 전시대 계정은 봉사모임 시간부터 공개) */}
              {formattedPlans.length > 0 && isPlanVisible && (
                <div
                  style={{
                    marginTop: 10,
                    paddingTop: 10,
                    borderTop: "1px dashed var(--c-border)",
                    fontSize: "calc(var(--fs-base) * 1.12)",
                    lineHeight: 1.55,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 6,
                    }}
                  >
                    <span style={{ fontWeight: 700, color: "#166534" }}>
                      📍 편성된 전시대 조
                      {canPlanTeams && now.getTime() < revealInfo.revealAt.getTime() && (
                        <span style={{ fontWeight: 400, marginLeft: 6, color: "#15803d", fontSize: 12 }}>
                          (전시대 계정에는 {revealInfo.revealLabel}에 공개)
                        </span>
                      )}
                    </span>
                    <button
                      type="button"
                      className="btn-line"
                      style={{ minHeight: 0, padding: "2px 8px", fontSize: 12 }}
                      onClick={(e) => {
                        e.stopPropagation();
                        copySlotTeamSummary(s, serviceDate);
                      }}
                    >
                      📋 조 편성 복사
                    </button>
                  </div>
                  {formattedPlans.map((fp, idx) => (
                    <div key={idx} style={{ marginTop: 6 }}>
                      <span style={{ fontWeight: 700, color: fp.accent }}>
                        [{fp.locName}]
                      </span>{" "}
                      <span style={{ color: "#1e293b", fontWeight: 600 }}>
                        {fp.teamLines.join(" / ")}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          );
        })
      )}

      {popupModal}
      {callConfirmModal}
      {cancelCartSlotModal}
    </div>
  );
}

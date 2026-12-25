import { useEffect, useMemo, useRef, useState } from "react";
import {
  addCartLocation,
  addCartPublisher,
  addCartSchedule,
  bulkUpsertCartSlotConductors,
  bulkUpsertFieldServiceConductors,
  deleteCartLocation,
  deleteCartSchedule,
  deleteCartSlotConductor,
  deleteFieldServiceConductor,
  deletePastCartSlotConductors,
  deletePastFieldServiceConductors,
  fetchCartLocations,
  fetchCartPublishers,
  fetchCartSchedules,
  fetchCartSlotConductors,
  fetchConductors,
  fetchFieldServiceConductors,
  removeCartPublisher,
  setCartSlotClosed,
  updateCartLocation,
  updateCartSchedule,
  upsertCartSlotConductor,
  upsertFieldServiceConductor,
} from "../api";
import type {
  CartLocation,
  CartPublisher,
  CartSchedule,
  CartSlotConductor,
  FieldServiceConductor,
  FieldServiceSpecialType,
} from "../types";
import { friendlyError } from "../errors";
import { matchName } from "../chosung";
import {
  extractCartConductorsFromPhoto,
  FIELD_MEETING_LABELS,
  type ExtractedConductorRow,
  type ExtractedFieldServiceRow,
} from "../extractCartConductors";

export const DAY_NAMES: Record<number, string> = {
  1: "월요일",
  2: "화요일",
  3: "수요일",
  4: "목요일",
  5: "금요일",
  6: "토요일",
  7: "일요일",
};

/** '18:00', '20:00' -> '오후 6시~8시' */
export function buildTimeLabel(startTime: string, endTime: string): string {
  function fmt(t: string): { period: string; hour: number; min: number } {
    const [hStr, mStr] = t.split(":");
    const h = Number(hStr) || 0;
    const m = Number(mStr) || 0;
    const period = h < 12 ? "오전" : "오후";
    const hour12 = h % 12 === 0 ? 12 : h % 12;
    return { period, hour: hour12, min: m };
  }
  const s = fmt(startTime);
  const e = fmt(endTime);
  const sText = `${s.period} ${s.hour}시${s.min > 0 ? ` ${s.min}분` : ""}`;
  const ePrefix = s.period === e.period ? "" : `${e.period} `;
  const eText = `${ePrefix}${e.hour}시${e.min > 0 ? ` ${e.min}분` : ""}`;
  return `${sText}~${eText}`;
}

export function formatScheduleFullTitle(s: CartSchedule): string {
  const day = DAY_NAMES[s.day_of_week] ?? "";
  const note = s.meeting_note ? `(${s.meeting_note})` : "";
  return `${day} ${s.time_label}${note}`;
}

const DAY_SHORT: Record<number, string> = {
  1: "월",
  2: "화",
  3: "수",
  4: "목",
  5: "금",
  6: "토",
  7: "일",
};

function getCurrentYearMonth(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function getTodayYmd(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function shiftYearMonth(ym: string, delta: number): string {
  const [yStr, mStr] = ym.split("-");
  const d = new Date(Number(yStr), Number(mStr) - 1 + delta, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

function getMonthRange(ym: string): {
  year: number;
  month: number;
  daysInMonth: number;
  from: string;
  to: string;
} {
  const [yStr, mStr] = ym.split("-");
  const year = Number(yStr);
  const month = Number(mStr);
  const daysInMonth = new Date(year, month, 0).getDate();
  const mm = String(month).padStart(2, "0");
  return {
    year,
    month,
    daysInMonth,
    from: `${year}-${mm}-01`,
    to: `${year}-${mm}-${String(daysInMonth).padStart(2, "0")}`,
  };
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, h) => {
  const hh = String(h).padStart(2, "0");
  const period = h < 12 ? "오전" : "오후";
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return { value: `${hh}:00`, label: `${period} ${h12}시 (${hh}:00)` };
});

export default function CartAdmin({ onBack }: { onBack?: () => void }) {
  const [schedules, setSchedules] = useState<CartSchedule[]>([]);
  const [locations, setLocations] = useState<CartLocation[]>([]);
  const [publishers, setPublishers] = useState<CartPublisher[]>([]);
  const [congConductors, setCongConductors] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [msg, setMsg] = useState("");

  // 일정 추가/수정 모달 상태
  const [editingSchedule, setEditingSchedule] = useState<CartSchedule | null>(null);
  const [isAddingSchedule, setIsAddingSchedule] = useState(false);
  const [scheduleMode, setScheduleMode] = useState<"weekly" | "specific">("weekly");
  const [specificDate, setSpecificDate] = useState<string>("");
  const [dayOfWeek, setDayOfWeek] = useState<number>(2);
  const [startTime, setStartTime] = useState<string>("18:00");
  const [endTime, setEndTime] = useState<string>("20:00");
  const [timeLabel, setTimeLabel] = useState<string>("오후 6시~8시");
  const [meetingNote, setMeetingNote] = useState<string>("봉사모임 5시45분");

  // 전시대 장소(최대 3곳) 수정/추가 상태
  const [editingLocationId, setEditingLocationId] = useState<string | null>(null);
  const [editingLocationName, setEditingLocationName] = useState<string>("");
  const [newLocationName, setNewLocationName] = useState<string>("");

  // 승인 전도인 추가 및 검색 상태
  const [newPubName, setNewPubName] = useState("");
  const [searchPub, setSearchPub] = useState("");

  // 월별 전시대 + 호별봉사 인도자 배정 상태
  const todayYmd = getTodayYmd();
  const currentMonthYm = getCurrentYearMonth();
  const [conductorTab, setConductorTab] = useState<"cart" | "field">("cart");
  const [conductorMonth, setConductorMonth] = useState<string>(currentMonthYm);
  const [slotConductors, setSlotConductors] = useState<CartSlotConductor[]>([]);
  const [fieldConductors, setFieldConductors] = useState<FieldServiceConductor[]>([]);
  const [loadingConductors, setLoadingConductors] = useState(false);
  const [editingConductorKey, setEditingConductorKey] = useState<string | null>(null);
  const [editingConductorName, setEditingConductorName] = useState<string>("");
  const [editingFieldDate, setEditingFieldDate] = useState<string | null>(null);
  const [editingFieldName, setEditingFieldName] = useState<string>("");
  const [showBulkBox, setShowBulkBox] = useState(false);
  const [bulkText, setBulkText] = useState("");

  // 사진 무료 OCR 자동 추출 상태 (전시대 + 호별봉사 동시)
  const [showPhotoBox, setShowPhotoBox] = useState(false);
  const [photoTargetMonth, setPhotoTargetMonth] = useState<string>(currentMonthYm);
  const [extractingPhoto, setExtractingPhoto] = useState(false);
  const [ocrProgress, setOcrProgress] = useState<string>("");
  const [photoPreviewRows, setPhotoPreviewRows] = useState<ExtractedConductorRow[] | null>(
    null
  );
  const [photoPreviewFieldRows, setPhotoPreviewFieldRows] = useState<
    ExtractedFieldServiceRow[] | null
  >(null);
  const photoInputRef = useRef<HTMLInputElement>(null);

  async function reloadConductors(ym: string) {
    setLoadingConductors(true);
    try {
      const { from, to } = getMonthRange(ym);
      const [cartList, fieldList] = await Promise.all([
        fetchCartSlotConductors(from, to),
        fetchFieldServiceConductors(from, to),
      ]);
      setSlotConductors(cartList);
      setFieldConductors(fieldList);
    } catch {
      setSlotConductors([]);
      setFieldConductors([]);
    }
    setLoadingConductors(false);
  }

  async function reload() {
    try {
      const [sc, locs, ps, conds] = await Promise.all([
        fetchCartSchedules(),
        fetchCartLocations(),
        fetchCartPublishers(),
        fetchConductors().catch(() => []),
      ]);
      setSchedules(sc);
      setLocations(locs);
      setPublishers(ps);
      setCongConductors(conds.map((c) => c.name.trim()).filter(Boolean));
    } catch (e) {
      setError(friendlyError(e));
    }
    setLoading(false);
  }

  useEffect(() => {
    reload();
    // 이미 지난 날짜의 전시대·호별봉사 인도자 배정은 자동으로 DB에서 정리
    const today = getTodayYmd();
    Promise.all([
      deletePastCartSlotConductors(today),
      deletePastFieldServiceConductors(today),
    ]).then(() => {
      reloadConductors(conductorMonth);
    });
  }, []);

  useEffect(() => {
    reloadConductors(conductorMonth);
  }, [conductorMonth]);

  function ymdToIsoDow(ymd: string): number {
    const [y, m, d] = ymd.split("-").map(Number);
    if (!y || !m || !d) return 1;
    const jsDay = new Date(y, m - 1, d).getDay();
    return jsDay === 0 ? 7 : jsDay;
  }

  function openAddSchedule() {
    setEditingSchedule(null);
    setScheduleMode("weekly");
    setSpecificDate("");
    setDayOfWeek(2);
    setStartTime("18:00");
    setEndTime("20:00");
    setTimeLabel("오후 6시~8시");
    setMeetingNote("봉사모임 5시45분");
    setIsAddingSchedule(true);
    setError("");
    setMsg("");
  }

  function openEditSchedule(s: CartSchedule) {
    setEditingSchedule(s);
    if (s.specific_date) {
      setScheduleMode("specific");
      setSpecificDate(s.specific_date);
      setDayOfWeek(ymdToIsoDow(s.specific_date));
    } else {
      setScheduleMode("weekly");
      setSpecificDate("");
      setDayOfWeek(s.day_of_week);
    }
    setStartTime(s.start_time);
    setEndTime(s.end_time);
    setTimeLabel(s.time_label);
    setMeetingNote(s.meeting_note);
    setIsAddingSchedule(true);
    setError("");
    setMsg("");
  }

  function onChangeStartOrEnd(nextStart: string, nextEnd: string) {
    setStartTime(nextStart);
    setEndTime(nextEnd);
    setTimeLabel(buildTimeLabel(nextStart, nextEnd));
  }

  async function saveSchedule() {
    if (scheduleMode === "specific" && !specificDate) {
      setError("특정 날짜를 선택해 주세요.");
      return;
    }
    if (!timeLabel.trim()) {
      setError("시간 표시 문구를 입력해 주세요.");
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const resolvedDow = scheduleMode === "specific" ? ymdToIsoDow(specificDate) : dayOfWeek;
      const payload = {
        day_of_week: resolvedDow,
        specific_date: scheduleMode === "specific" ? specificDate : null,
        start_time: startTime,
        end_time: endTime,
        time_label: timeLabel.trim(),
        meeting_note: meetingNote.trim(),
      };
      if (editingSchedule) {
        await updateCartSchedule(editingSchedule.id, payload);
        setMsg("전시대 시간표가 수정되었습니다.");
      } else {
        await addCartSchedule(payload);
        setMsg("새 전시대 시간표가 추가되었습니다.");
      }
      setIsAddingSchedule(false);
      setEditingSchedule(null);
      await reload();
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function removeSchedule(s: CartSchedule) {
    const title = formatScheduleFullTitle(s);
    if (
      !window.confirm(
        `'${title}' 일정을 목록에서 삭제할까요?\n(과거 3개월 전시대 참여 횟수 기록은 안전하게 보존됩니다.)`
      )
    ) {
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await deleteCartSchedule(s.id);
      setMsg(`'${title}' 일정이 삭제되었습니다.`);
      await reload();
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleSaveLocationName(loc: CartLocation) {
    const trimmed = editingLocationName.trim();
    if (!trimmed) {
      setError("장소 이름을 입력해 주세요.");
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await updateCartLocation(loc.id, trimmed);
      setEditingLocationId(null);
      setEditingLocationName("");
      setMsg(`전시대 장소 이름이 '${trimmed}'(으)로 변경되었습니다.`);
      await reload();
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleAddLocation() {
    const trimmed = newLocationName.trim();
    if (!trimmed) return;
    if (locations.length >= 3) {
      setError("전시대 장소는 최대 3곳까지만 등록할 수 있습니다.");
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const maxSort = locations.reduce((m, l) => Math.max(m, l.sort_order), 0);
      await addCartLocation(trimmed, maxSort + 1);
      setNewLocationName("");
      setMsg(`전시대 장소 '${trimmed}' 추가됨`);
      await reload();
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleDeleteLocation(loc: CartLocation) {
    if (!window.confirm(`전시대 장소 '${loc.name}'을(를) 삭제할까요?`)) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await deleteCartLocation(loc.id);
      setMsg(`전시대 장소 '${loc.name}'이(가) 삭제되었습니다.`);
      await reload();
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleAddPublisher() {
    const name = newPubName.trim();
    if (!name) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await addCartPublisher(name);
      setNewPubName("");
      setMsg(`전시대 승인 전도인 '${name}' 추가됨`);
      await reload();
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleRemovePublisher(p: CartPublisher) {
    if (!window.confirm(`전시대 승인 명단에서 '${p.name}' 전도인을 삭제할까요?`)) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const res = await removeCartPublisher(p.id);
      setMsg(
        res === "hidden"
          ? `'${p.name}' 전도인은 신청 기록이 있어 명단에서 숨김 처리했습니다.`
          : `'${p.name}' 전도인이 명단에서 삭제되었습니다.`
      );
      await reload();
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

  const slotInfoByKey = useMemo(() => {
    const map = new Map<string, CartSlotConductor>();
    for (const c of slotConductors) {
      map.set(`${c.schedule_id}:${c.service_date}`, c);
    }
    return map;
  }, [slotConductors]);

  const fieldByDate = useMemo(() => {
    const map = new Map<string, FieldServiceConductor>();
    for (const f of fieldConductors) {
      map.set(f.service_date, f);
    }
    return map;
  }, [fieldConductors]);

  /** 선택된 월의 오늘 이후 호별봉사 일정 슬롯 (화~일) */
  const monthlyFieldSlots = useMemo(() => {
    const { year, month, daysInMonth } = getMonthRange(conductorMonth);
    const mm = String(month).padStart(2, "0");
    const result: {
      serviceDate: string;
      day: number;
      dayOfWeek: number;
      meetingLabel: string;
    }[] = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const serviceDate = `${year}-${mm}-${String(d).padStart(2, "0")}`;
      if (serviceDate < todayYmd) continue;
      const jsDay = new Date(year, month - 1, d).getDay();
      const dow = jsDay === 0 ? 7 : jsDay;
      if (dow === 1) continue; // 월요일은 회중 봉사 마련 없음
      result.push({
        serviceDate,
        day: d,
        dayOfWeek: dow,
        meetingLabel: FIELD_MEETING_LABELS[dow] ?? "",
      });
    }
    return result;
  }, [conductorMonth, todayYmd]);

  /** 선택된 월의 오늘 이후 전시대 일정 슬롯만 표시 (이미 지난 날짜는 자동 제외) */
  const monthlySlots = useMemo(() => {
    const { year, month, daysInMonth } = getMonthRange(conductorMonth);
    const mm = String(month).padStart(2, "0");
    const result: {
      key: string;
      serviceDate: string;
      day: number;
      dayOfWeek: number;
      schedule: CartSchedule;
    }[] = [];

    for (let d = 1; d <= daysInMonth; d++) {
      const serviceDate = `${year}-${mm}-${String(d).padStart(2, "0")}`;
      if (serviceDate < todayYmd) continue;
      const jsDay = new Date(year, month - 1, d).getDay();
      const dow = jsDay === 0 ? 7 : jsDay;
      const matching = schedules
        .filter((s) =>
          s.specific_date ? s.specific_date === serviceDate : s.day_of_week === dow
        )
        .sort((a, b) => a.start_time.localeCompare(b.start_time));
      for (const s of matching) {
        result.push({
          key: `${s.id}:${serviceDate}`,
          serviceDate,
          day: d,
          dayOfWeek: dow,
          schedule: s,
        });
      }
    }
    return result;
  }, [conductorMonth, schedules, todayYmd]);

  async function handlePickSchedulePhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    if (photoInputRef.current) photoInputRef.current.value = "";
    if (!file) return;

    const { year, month } = getMonthRange(photoTargetMonth);
    setExtractingPhoto(true);
    setOcrProgress("이미지 준비 중…");
    setError("");
    setMsg("");
    setPhotoPreviewRows(null);
    setPhotoPreviewFieldRows(null);
    try {
      // 오타 자동 보정용 이름 사전: 실제 회중 인도자 명단(conductors)만 사용해 불필요한 동명이인/오보정 방지
      const knownNames = Array.from(
        new Set(
          [
            ...congConductors,
            "김용훈",
            "김윤건",
            "김진기",
            "김상철",
            "최호운",
            "박용진",
            "최광득",
            "강영출",
            "김동근",
            "이경복",
            "김광식",
            "박현서",
            "이재준",
            "김경민",
            "이호석",
            "양승",
          ].filter(Boolean)
        )
      );

      const { cartRows, fieldRows } = await extractCartConductorsFromPhoto(
        file,
        year,
        month,
        schedules,
        knownNames,
        (status) => setOcrProgress(status)
      );
      const upcomingCart = cartRows.filter((r) => r.service_date >= todayYmd);
      const upcomingField = fieldRows.filter((r) => r.service_date >= todayYmd);

      if (upcomingCart.length === 0 && upcomingField.length === 0) {
        setError(
          `${year}년 ${month}월 예정 일정을 찾지 못했습니다. 대상 월(${year}년 ${month}월)이 사진과 일치하는지 확인해 주세요.`
        );
      } else {
        setPhotoPreviewRows(upcomingCart);
        setPhotoPreviewFieldRows(upcomingField);
        setMsg(
          `사진에서 전시대 ${upcomingCart.length}건 · 호별봉사 ${upcomingField.length}건을 읽어왔습니다. 오타나 빈 칸을 확인 후 '일괄 저장'을 눌러 주세요.`
        );
      }
    } catch (err) {
      setError(friendlyError(err));
    }
    setOcrProgress("");
    setExtractingPhoto(false);
  }

  async function handleConfirmPhotoPreview() {
    const validCart = (photoPreviewRows ?? [])
      .map((r) => ({
        schedule_id: r.schedule_id,
        service_date: r.service_date,
        conductor_name: r.is_closed ? "" : r.conductor_name.trim().replace(/\s*형제$/, ""),
        is_closed: Boolean(r.is_closed),
        closure_reason: r.is_closed ? (r.closure_reason || "상가봉사 주간") : "",
      }))
      .filter((r) => r.service_date >= todayYmd && (r.is_closed || Boolean(r.conductor_name)));

    const validField = (photoPreviewFieldRows ?? [])
      .map((r) => ({
        service_date: r.service_date,
        meeting_label: r.meeting_label,
        conductor_name: r.special_type ? "" : r.conductor_name.trim().replace(/\s*형제$/, ""),
        special_type: r.special_type,
        special_label: r.special_label.trim(),
      }))
      .filter(
        (r) =>
          r.service_date >= todayYmd &&
          (Boolean(r.special_type) || Boolean(r.conductor_name))
      );

    if (validCart.length === 0 && validField.length === 0) {
      setError("저장할 항목이 없습니다.");
      return;
    }

    setBusy(true);
    setError("");
    setMsg("");
    try {
      await Promise.all([
        validCart.length > 0 ? bulkUpsertCartSlotConductors(validCart) : Promise.resolve(0),
        validField.length > 0 ? bulkUpsertFieldServiceConductors(validField) : Promise.resolve(0),
      ]);
      setPhotoPreviewRows(null);
      setPhotoPreviewFieldRows(null);
      setShowPhotoBox(false);
      if (photoTargetMonth !== conductorMonth) {
        setConductorMonth(photoTargetMonth);
      } else {
        await reloadConductors(conductorMonth);
      }
      setMsg(
        `사진에서 추출한 전시대 ${validCart.length}건 · 호별봉사 ${validField.length}건이 한 번에 저장되었습니다.`
      );
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleSaveFieldConductor(serviceDate: string, meetingLabel: string) {
    const cleaned = editingFieldName.trim().replace(/\s*형제$/, "");
    if (!cleaned) {
      setError("호별봉사 인도자 이름을 입력해 주세요.");
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await upsertFieldServiceConductor({
        service_date: serviceDate,
        meeting_label: meetingLabel,
        conductor_name: cleaned,
        special_type: "",
        special_label: "",
      });
      setEditingFieldDate(null);
      setEditingFieldName("");
      setMsg(`${serviceDate} 호별봉사 인도자가 '${cleaned} 형제'로 저장되었습니다.`);
      await reloadConductors(conductorMonth);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleSetFieldSpecial(
    serviceDate: string,
    meetingLabel: string,
    type: FieldServiceSpecialType
  ) {
    let label = "";
    if (type === "group_service") {
      label = "집단봉사";
    } else if (type === "special_event") {
      const input = window.prompt(
        `${serviceDate} 특별 행사 이름을 입력하세요 (예: 특별모임, 순회대회, 지역대회):`,
        "특별모임"
      );
      if (input === null) return;
      label = input.trim() || "특별모임";
    } else if (type === "none") {
      label = "봉사 없음";
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await upsertFieldServiceConductor({
        service_date: serviceDate,
        meeting_label: meetingLabel,
        conductor_name: "",
        special_type: type,
        special_label: label,
      });
      setMsg(`${serviceDate} 일정이 '${label}'(으)로 설정되었습니다.`);
      await reloadConductors(conductorMonth);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleDeleteFieldConductor(serviceDate: string) {
    if (!window.confirm(`${serviceDate} 호별봉사 인도자 배정을 삭제할까요?`)) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await deleteFieldServiceConductor(serviceDate);
      setMsg(`${serviceDate} 호별봉사 배정이 삭제되었습니다.`);
      await reloadConductors(conductorMonth);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleToggleClosed(
    scheduleId: string,
    serviceDate: string,
    currentlyClosed: boolean
  ) {
    let reason = "상가봉사 주간";
    if (!currentlyClosed) {
      const input = window.prompt(
        `${serviceDate} 전시대를 휴무(신청 불가)로 지정합니다.\n휴무 사유를 입력하세요:`,
        "상가봉사 주간"
      );
      if (input === null) return;
      reason = input.trim() || "전시대 휴무";
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await setCartSlotClosed(scheduleId, serviceDate, !currentlyClosed, reason);
      setMsg(
        !currentlyClosed
          ? `${serviceDate} 일정이 '${reason}' 휴무(신청 불가)로 지정되었습니다.`
          : `${serviceDate} 휴무가 해제되었습니다.`
      );
      await reloadConductors(conductorMonth);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleSaveConductor(scheduleId: string, serviceDate: string) {
    const cleaned = editingConductorName.trim().replace(/\s*형제$/, "");
    if (!cleaned) {
      setError("인도자 형제 이름을 입력해 주세요.");
      return;
    }
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await upsertCartSlotConductor(scheduleId, serviceDate, cleaned);
      setEditingConductorKey(null);
      setEditingConductorName("");
      setMsg(`${serviceDate} 인도자가 '${cleaned} 형제'로 저장되었습니다.`);
      await reloadConductors(conductorMonth);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleDeleteConductor(scheduleId: string, serviceDate: string) {
    if (!window.confirm(`${serviceDate} 배정된 인도자를 삭제할까요?`)) return;
    setBusy(true);
    setError("");
    setMsg("");
    try {
      await deleteCartSlotConductor(scheduleId, serviceDate);
      setMsg(`${serviceDate} 인도자 배정이 삭제되었습니다.`);
      await reloadConductors(conductorMonth);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  async function handleBulkSaveConductors() {
    const lines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith("#") && !l.startsWith("//"));

    if (lines.length === 0) {
      setError("붙여넣을 내용이 없습니다. 예: 2026-11-03 18:00 김용훈");
      return;
    }

    const items: { schedule_id: string; service_date: string; conductor_name: string }[] = [];
    const unmatched: string[] = [];
    const seenMonths = new Set<string>();

    for (const line of lines) {
      // 허용 형식: "2026-11-03 18:00 김용훈" 또는 "2026-11-03 화 18:00 김용훈" 등
      const m = line.match(
        /^(\d{4}-\d{2}-\d{2})[\s,|\t]+(?:[월화수목금토일]\(?[월화수목금토일]?\)?[\s,|\t]+)?(\d{1,2}:\d{2})[\s,|\t]+(.+)$/
      );
      if (!m) {
        unmatched.push(line);
        continue;
      }
      const serviceDate = m[1];
      if (serviceDate < todayYmd) {
        continue;
      }
      const [hStr, minStr] = m[2].split(":");
      const startTimeNorm = `${String(Number(hStr)).padStart(2, "0")}:${minStr}`;
      const conductorName = m[3].trim().replace(/\s*형제$/, "");
      if (!conductorName) {
        unmatched.push(line);
        continue;
      }

      const [yy, mm, dd] = serviceDate.split("-").map(Number);
      const jsDay = new Date(yy, mm - 1, dd).getDay();
      const dow = jsDay === 0 ? 7 : jsDay;

      const matchedSchedule =
        schedules.find(
          (s) => s.specific_date === serviceDate && s.start_time.slice(0, 5) === startTimeNorm
        ) ??
        schedules.find(
          (s) =>
            !s.specific_date && s.day_of_week === dow && s.start_time.slice(0, 5) === startTimeNorm
        );
      if (!matchedSchedule) {
        unmatched.push(`${line} (일치하는 전시대 시간표 없음)`);
        continue;
      }

      items.push({
        schedule_id: matchedSchedule.id,
        service_date: serviceDate,
        conductor_name: conductorName,
      });
      seenMonths.add(serviceDate.slice(0, 7));
    }

    if (items.length === 0) {
      setError(
        `저장할 수 있는 항목이 없습니다.\n형식 확인: YYYY-MM-DD HH:MM 이름\n실패 항목: ${unmatched
          .slice(0, 3)
          .join(" / ")}`
      );
      return;
    }

    setBusy(true);
    setError("");
    setMsg("");
    try {
      await bulkUpsertCartSlotConductors(items);
      const targetMonth =
        seenMonths.size === 1 ? Array.from(seenMonths)[0] : conductorMonth;
      setBulkText("");
      setShowBulkBox(false);
      if (targetMonth !== conductorMonth) {
        setConductorMonth(targetMonth);
      } else {
        await reloadConductors(conductorMonth);
      }
      const warnText =
        unmatched.length > 0 ? ` (미일치 ${unmatched.length}건 제외)` : "";
      setMsg(`전시대 인도자 ${items.length}건이 일괄 저장되었습니다.${warnText}`);
    } catch (e) {
      setError(friendlyError(e));
    }
    setBusy(false);
  }

  if (loading) return <div className="loading">전시대 설정을 불러오는 중...</div>;

  return (
    <div>
      {onBack && (
        <button className="btn-line" onClick={onBack} style={{ marginBottom: 10 }}>
          ← 이전 화면으로
        </button>
      )}
      <h2 className="section-title" style={{ marginTop: 4 }}>
        🛒 전시대 관리 (요일·시간표, 장소 및 승인 명단)
      </h2>
      <div className="notice">
        <b>전시대 요일·시간표</b>, <b>전시대 장소(최대 3곳)</b>, <b>전시대 승인 전도인 명단</b>을 추가, 변경, 삭제할 수 있습니다.
      </div>

      {error && <div className="error-msg">{error}</div>}
      {msg && <div className="notice">{msg}</div>}

      {/* 1. 전시대 요일 및 봉사 시간 관리 */}
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          marginTop: 18,
          marginBottom: 8,
        }}
      >
        <div className="section-title" style={{ margin: 0 }}>
          📅 전시대 요일 및 봉사 시간 ({schedules.length}개)
        </div>
        <button
          className="btn-primary"
          style={{ width: "auto", padding: "8px 14px", minHeight: 0 }}
          disabled={busy}
          onClick={openAddSchedule}
        >
          + 시간 추가
        </button>
      </div>

      {schedules.length === 0 ? (
        <div className="muted" style={{ padding: "12px 0" }}>
          등록된 전시대 시간이 없습니다. [+ 시간 추가]를 눌러 등록해 주세요.
        </div>
      ) : (
        schedules.map((s) => (
          <div key={s.id} className="card-box" style={{ padding: 12 }}>
            {s.specific_date && (
              <div style={{ marginBottom: 4 }}>
                <span
                  style={{
                    display: "inline-flex",
                    alignItems: "center",
                    padding: "2px 8px",
                    borderRadius: 999,
                    background: "#fef3c7",
                    border: "1px solid #f59e0b",
                    color: "#92400e",
                    fontSize: 11,
                    fontWeight: 700,
                  }}
                >
                  📌 특별 일정 ({s.specific_date} 하루만)
                </span>
              </div>
            )}
            <div style={{ fontWeight: 700, fontSize: "var(--fs-base)", marginBottom: 4 }}>
              {formatScheduleFullTitle(s)}
            </div>
            <div className="muted" style={{ fontSize: "var(--fs-small)", marginBottom: 10 }}>
              시작: {s.start_time} ~ 종료: {s.end_time} (신청 마감: 당일{" "}
              {(() => {
                const h = Number(s.start_time.split(":")[0]) || 0;
                const m = s.start_time.split(":")[1] ?? "00";
                const closeH = Math.max(0, h - 1);
                return `${String(closeH).padStart(2, "0")}:${m}`;
              })()}
              )
            </div>
            <div className="row">
              <button
                className="btn-line"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => openEditSchedule(s)}
              >
                변경
              </button>
              <button
                className="btn-danger"
                style={{ flex: 1 }}
                disabled={busy}
                onClick={() => removeSchedule(s)}
              >
                삭제
              </button>
            </div>
          </div>
        ))
      )}

      {/* 시간 추가 / 변경 모달 */}
      {isAddingSchedule && (
        <div className="modal-back" onClick={() => setIsAddingSchedule(false)}>
          <div className="modal" onClick={(e) => e.stopPropagation()}>
            <h3>{editingSchedule ? "전시대 시간 변경" : "새 전시대 시간 추가"}</h3>

            <div className="field">
              <label>일정 유형</label>
              <div className="row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className={`choice-btn ${scheduleMode === "weekly" ? "selected" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => {
                    setScheduleMode("weekly");
                    setSpecificDate("");
                  }}
                >
                  매주 반복
                </button>
                <button
                  type="button"
                  className={`choice-btn ${scheduleMode === "specific" ? "selected" : ""}`}
                  style={{ flex: 1 }}
                  onClick={() => {
                    setScheduleMode("specific");
                    if (!specificDate) {
                      setSpecificDate(todayYmd);
                      setDayOfWeek(ymdToIsoDow(todayYmd));
                    }
                  }}
                >
                  📌 특정 날짜 (하루만)
                </button>
              </div>
            </div>

            {scheduleMode === "specific" ? (
              <div className="field">
                <label>진행 날짜 선택 (해당 날짜 하루만 표시 후 자동 종료)</label>
                <input
                  type="date"
                  value={specificDate}
                  onChange={(e) => {
                    const val = e.target.value;
                    setSpecificDate(val);
                    if (val) setDayOfWeek(ymdToIsoDow(val));
                  }}
                />
              </div>
            ) : (
              <div className="field">
                <label>요일 선택</label>
                <div className="choice-grid">
                  {[1, 2, 3, 4, 5, 6, 7].map((d) => (
                    <button
                      key={d}
                      type="button"
                      className={`choice-btn ${dayOfWeek === d ? "selected" : ""}`}
                      onClick={() => setDayOfWeek(d)}
                    >
                      {DAY_NAMES[d]}
                    </button>
                  ))}
                </div>
              </div>
            )}

            <div className="row" style={{ marginBottom: 12 }}>
              <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                <label>시작 시각</label>
                <select
                  value={startTime}
                  onChange={(e) => onChangeStartOrEnd(e.target.value, endTime)}
                >
                  {HOUR_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="field" style={{ flex: 1, marginBottom: 0 }}>
                <label>종료 시각</label>
                <select
                  value={endTime}
                  onChange={(e) => onChangeStartOrEnd(startTime, e.target.value)}
                >
                  {HOUR_OPTIONS.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="field">
              <label>화면 표시용 시간 문구 (예: 오후 6시~8시)</label>
              <input
                type="text"
                value={timeLabel}
                onChange={(e) => setTimeLabel(e.target.value)}
                placeholder="예: 오후 6시~8시"
              />
            </div>

            <div className="field">
              <label>봉사모임 안내 (괄호 안에 표시될 내용)</label>
              <input
                type="text"
                value={meetingNote}
                onChange={(e) => setMeetingNote(e.target.value)}
                placeholder="예: 봉사모임 5시45분 또는 봉사모임 없음"
              />
            </div>

            <div className="notice" style={{ fontSize: "var(--fs-small)" }}>
              미리보기:{" "}
              <b>
                {scheduleMode === "specific" && specificDate ? `[📌 특별 일정 ${specificDate}] ` : ""}
                {DAY_NAMES[dayOfWeek]} {timeLabel}
                {meetingNote.trim() ? `(${meetingNote.trim()})` : ""}
              </b>
            </div>

            <button className="btn-primary" disabled={busy} onClick={saveSchedule}>
              {busy ? "저장 중..." : editingSchedule ? "변경 내용 저장" : "추가하기"}
            </button>
            <button
              type="button"
              className="choice-btn"
              style={{ marginTop: 8 }}
              onClick={() => setIsAddingSchedule(false)}
            >
              취소
            </button>
          </div>
        </div>
      )}

      {/* 2. 전시대 장소 관리 (최대 3곳) */}
      <div className="section-title" style={{ marginTop: 28 }}>
        📍 전시대 장소 관리 ({locations.length} / 최대 3곳)
      </div>
      <div className="muted" style={{ marginBottom: 8, fontSize: "var(--fs-small)" }}>
        인도자가 전시대 조를 편성할 때 사용하는 장소입니다. 장소 이름을 변경하거나 삭제·추가(최대 3곳)할 수 있습니다.
      </div>

      {locations.map((loc, idx) => {
        const isEditing = editingLocationId === loc.id;
        return (
          <div key={loc.id} className="card-box" style={{ padding: 12 }}>
            {isEditing ? (
              <div>
                <div className="field" style={{ marginBottom: 8 }}>
                  <label>장소 {idx + 1} 이름 수정</label>
                  <input
                    type="text"
                    value={editingLocationName}
                    onChange={(e) => setEditingLocationName(e.target.value)}
                    onKeyDown={(e) => e.key === "Enter" && handleSaveLocationName(loc)}
                    autoFocus
                  />
                </div>
                <div className="row">
                  <button
                    className="btn-primary"
                    style={{ flex: 1 }}
                    disabled={busy || !editingLocationName.trim()}
                    onClick={() => handleSaveLocationName(loc)}
                  >
                    저장
                  </button>
                  <button
                    className="btn-line"
                    style={{ flex: 1 }}
                    disabled={busy}
                    onClick={() => {
                      setEditingLocationId(null);
                      setEditingLocationName("");
                    }}
                  >
                    취소
                  </button>
                </div>
              </div>
            ) : (
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 8,
                }}
              >
                <span style={{ fontWeight: 700, fontSize: "var(--fs-base)" }}>
                  📍 {idx + 1}. {loc.name}
                </span>
                <div style={{ display: "flex", gap: 6 }}>
                  <button
                    className="btn-line"
                    style={{ padding: "6px 12px", minHeight: 0 }}
                    disabled={busy}
                    onClick={() => {
                      setEditingLocationId(loc.id);
                      setEditingLocationName(loc.name);
                    }}
                  >
                    이름 변경
                  </button>
                  <button
                    className="btn-line"
                    style={{
                      padding: "6px 12px",
                      minHeight: 0,
                      color: "var(--c-danger)",
                      borderColor: "var(--c-danger)",
                    }}
                    disabled={busy}
                    onClick={() => handleDeleteLocation(loc)}
                  >
                    삭제
                  </button>
                </div>
              </div>
            )}
          </div>
        );
      })}

      {locations.length < 3 && (
        <div className="row" style={{ marginTop: 8 }}>
          <input
            type="text"
            value={newLocationName}
            onChange={(e) => setNewLocationName(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && handleAddLocation()}
            placeholder="새 전시대 장소 이름 입력 (최대 3곳)"
          />
          <button
            className="btn-primary"
            style={{ width: "auto", flexShrink: 0 }}
            disabled={busy || !newLocationName.trim()}
            onClick={handleAddLocation}
          >
            장소 추가
          </button>
        </div>
      )}

      {/* 3. 월별 전시대 인도자 배정 */}
      <div
        className="row-between"
        style={{ marginTop: 28, marginBottom: 8, alignItems: "center", flexWrap: "wrap", gap: 6 }}
      >
        <div className="section-title" style={{ margin: 0 }}>
          👤 월별 봉사 인도자 배정 (전시대·호별)
        </div>
        <div className="row" style={{ gap: 6, flexShrink: 0 }}>
          <button
            className="btn-primary"
            style={{ width: "auto", padding: "6px 12px", minHeight: 0, fontSize: 13 }}
            onClick={() => {
              setShowPhotoBox((v) => {
                const next = !v;
                if (next) {
                  setPhotoTargetMonth(conductorMonth);
                  setShowBulkBox(false);
                }
                return next;
              });
              setError("");
              setMsg("");
            }}
          >
            {showPhotoBox ? "사진 입력 닫기" : "📷 사진으로 자동 입력"}
          </button>
          <button
            className="btn-line"
            style={{ padding: "6px 10px", minHeight: 0, fontSize: 13 }}
            onClick={() => {
              setShowBulkBox((v) => {
                const next = !v;
                if (next) setShowPhotoBox(false);
                return next;
              });
              setError("");
              setMsg("");
            }}
          >
            {showBulkBox ? "닫기" : "📋 텍스트"}
          </button>
        </div>
      </div>

      {showPhotoBox && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 15, marginBottom: 6 }}>
            📷 봉사 일정표 사진으로 자동 입력 (무료 · 설정 불필요)
          </div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 10, lineHeight: 1.5 }}>
            월간 봉사 일정표 사진을 선택하면 별도 설정 없이 앱에서 바로 전시대 인도자와
            상가봉사 주간(목 저녁·토 오후 휴무)을 읽어옵니다.
          </div>

          <div
            className="row-between"
            style={{ marginBottom: 10, alignItems: "center", gap: 8 }}
          >
            <span style={{ fontSize: 13, fontWeight: 600 }}>사진의 대상 월:</span>
            <div className="row" style={{ gap: 6, alignItems: "center" }}>
              <button
                className="btn-line"
                style={{ padding: "4px 8px", minHeight: 0, fontSize: 12 }}
                disabled={extractingPhoto || photoTargetMonth <= currentMonthYm}
                onClick={() => setPhotoTargetMonth((m) => shiftYearMonth(m, -1))}
              >
                ◀
              </button>
              <strong style={{ fontSize: 14, minWidth: 88, textAlign: "center" }}>
                {(() => {
                  const { year, month } = getMonthRange(photoTargetMonth);
                  return `${year}년 ${month}월`;
                })()}
              </strong>
              <button
                className="btn-line"
                style={{ padding: "4px 8px", minHeight: 0, fontSize: 12 }}
                disabled={extractingPhoto}
                onClick={() => setPhotoTargetMonth((m) => shiftYearMonth(m, 1))}
              >
                ▶
              </button>
            </div>
          </div>

          <input
            ref={photoInputRef}
            type="file"
            accept="image/*"
            style={{ display: "none" }}
            onChange={handlePickSchedulePhoto}
          />
          <button
            className="btn-primary"
            disabled={extractingPhoto || busy}
            onClick={() => photoInputRef.current?.click()}
          >
            {extractingPhoto
              ? `⏳ ${ocrProgress || "사진 읽는 중…"}`
              : "📷 일정표 사진 선택하기"}
          </button>

          {/* Step 3: 추출 결과 미리보기 & 수정 후 저장 (전시대 + 호별봉사 동시) */}
          {((photoPreviewRows && photoPreviewRows.length > 0) ||
            (photoPreviewFieldRows && photoPreviewFieldRows.length > 0)) && (
            <div style={{ marginTop: 12 }}>
              {photoPreviewRows && photoPreviewRows.length > 0 && (
                <>
                  <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
                    🛒 전시대 인도자 ({photoPreviewRows.length}건) — 오타가 있으면 바로 수정하세요
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
                    {photoPreviewRows.map((row, idx) => {
                      const mm = Number(row.service_date.slice(5, 7));
                      const dd = Number(row.service_date.slice(8, 10));
                      return (
                        <div
                          key={`${row.schedule_id}:${row.service_date}`}
                          className="row"
                          style={{ gap: 6, alignItems: "center" }}
                        >
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              minWidth: 105,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {mm}/{dd} ({DAY_SHORT[row.day_of_week]}) {row.start_time}
                          </span>
                          {row.is_closed ? (
                            <span
                              style={{
                                flex: 1,
                                fontSize: 13,
                                fontWeight: 700,
                                color: "#b45309",
                                padding: "6px 8px",
                                borderRadius: 6,
                                background: "#fef3c7",
                              }}
                            >
                              🚫 {row.closure_reason || "상가봉사 주간"} (전시대 없음)
                            </span>
                          ) : (
                            <input
                              type="text"
                              value={row.conductor_name}
                              onChange={(e) => {
                                const val = e.target.value;
                                setPhotoPreviewRows((prev) =>
                                  prev
                                    ? prev.map((r, i) =>
                                        i === idx ? { ...r, conductor_name: val } : r
                                      )
                                    : prev
                                );
                              }}
                              style={{ flex: 1, minWidth: 70 }}
                            />
                          )}
                          <button
                            className="btn-line"
                            style={{ padding: "4px 7px", minHeight: 0, fontSize: 11 }}
                            onClick={() =>
                              setPhotoPreviewRows((prev) =>
                                prev
                                  ? prev.map((r, i) =>
                                      i === idx
                                        ? {
                                            ...r,
                                            is_closed: !r.is_closed,
                                            closure_reason: !r.is_closed ? "상가봉사 주간" : "",
                                          }
                                        : r
                                    )
                                  : prev
                              )
                            }
                            title={row.is_closed ? "휴무 해제하고 인도자 입력" : "이 시간대 휴무로 전환"}
                          >
                            {row.is_closed ? "해제" : "휴무"}
                          </button>
                          <button
                            className="btn-line"
                            style={{
                              padding: "4px 8px",
                              minHeight: 0,
                              fontSize: 12,
                              color: "var(--c-danger)",
                              borderColor: "var(--c-danger)",
                            }}
                            onClick={() =>
                              setPhotoPreviewRows((prev) =>
                                prev ? prev.filter((_, i) => i !== idx) : prev
                              )
                            }
                            title="이 항목 제외"
                          >
                            ✕
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {photoPreviewFieldRows && photoPreviewFieldRows.length > 0 && (
                <>
                  <div style={{ fontWeight: 700, fontSize: 13, marginBottom: 6 }}>
                    🏠 호별봉사 인도자 ({photoPreviewFieldRows.length}건) — 봉사자 계정에 표시
                  </div>
                  <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
                    {photoPreviewFieldRows.map((row, idx) => {
                      const mm = Number(row.service_date.slice(5, 7));
                      const dd = Number(row.service_date.slice(8, 10));
                      return (
                        <div
                          key={row.service_date}
                          className="row"
                          style={{ gap: 6, alignItems: "center" }}
                        >
                          <span
                            style={{
                              fontSize: 13,
                              fontWeight: 600,
                              minWidth: 74,
                              whiteSpace: "nowrap",
                            }}
                          >
                            {mm}/{dd} ({DAY_SHORT[row.day_of_week]})
                          </span>
                          {row.special_type === "group_service" ? (
                            <span
                              style={{
                                flex: 1,
                                fontSize: 13,
                                fontWeight: 700,
                                color: "#92400e",
                                padding: "6px 8px",
                                borderRadius: 6,
                                background: "#fef3c7",
                              }}
                            >
                              👥 집단봉사
                            </span>
                          ) : row.special_type === "special_event" ? (
                            <input
                              type="text"
                              value={row.special_label}
                              placeholder="특별 행사명"
                              onChange={(e) => {
                                const val = e.target.value;
                                setPhotoPreviewFieldRows((prev) =>
                                  prev
                                    ? prev.map((r, i) =>
                                        i === idx ? { ...r, special_label: val } : r
                                      )
                                    : prev
                                );
                              }}
                              style={{
                                flex: 1,
                                minWidth: 70,
                                background: "#eff6ff",
                                borderColor: "#93c5fd",
                              }}
                            />
                          ) : (
                            <input
                              type="text"
                              value={row.conductor_name}
                              placeholder="인도자 이름"
                              onChange={(e) => {
                                const val = e.target.value;
                                setPhotoPreviewFieldRows((prev) =>
                                  prev
                                    ? prev.map((r, i) =>
                                        i === idx ? { ...r, conductor_name: val } : r
                                      )
                                    : prev
                                );
                              }}
                              style={{ flex: 1, minWidth: 70 }}
                            />
                          )}
                          <button
                            className="btn-line"
                            style={{ padding: "4px 6px", minHeight: 0, fontSize: 11 }}
                            onClick={() =>
                              setPhotoPreviewFieldRows((prev) =>
                                prev
                                  ? prev.map((r, i) => {
                                      if (i !== idx) return r;
                                      if (r.special_type === "") {
                                        return {
                                          ...r,
                                          special_type:
                                            r.day_of_week === 7 ? "group_service" : "special_event",
                                          special_label:
                                            r.day_of_week === 7 ? "집단봉사" : "특별모임",
                                        };
                                      }
                                      return { ...r, special_type: "", special_label: "" };
                                    })
                                  : prev
                              )
                            }
                            title="일반 인도자 ↔ 집단봉사/특별행사 전환"
                          >
                            {row.special_type ? "일반" : row.day_of_week === 7 ? "집단" : "행사"}
                          </button>
                          <button
                            className="btn-line"
                            style={{
                              padding: "4px 8px",
                              minHeight: 0,
                              fontSize: 12,
                              color: "var(--c-danger)",
                              borderColor: "var(--c-danger)",
                            }}
                            onClick={() =>
                              setPhotoPreviewFieldRows((prev) =>
                                prev ? prev.filter((_, i) => i !== idx) : prev
                              )
                            }
                            title="이 항목 제외"
                          >
                            ✕
                          </button>
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              <div className="row">
                <button
                  className="btn-primary"
                  disabled={busy}
                  onClick={handleConfirmPhotoPreview}
                >
                  ✅ 확인 완료 · 일괄 저장
                </button>
                <button
                  className="btn-line"
                  disabled={busy}
                  onClick={() => {
                    setPhotoPreviewRows(null);
                    setPhotoPreviewFieldRows(null);
                  }}
                >
                  취소
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {showBulkBox && (
        <div className="card" style={{ marginBottom: 14 }}>
          <div style={{ fontWeight: 700, fontSize: 14, marginBottom: 6 }}>
            한 달 치 전시대 인도자 텍스트 일괄 붙여넣기
          </div>
          <div className="muted" style={{ fontSize: 12, marginBottom: 8, lineHeight: 1.5 }}>
            한 줄에 하나씩 <code>YYYY-MM-DD HH:MM 이름</code> 형식으로 붙여넣고 저장하세요.
            <br />
            예: <code>2026-12-01 18:00 김용훈</code> / <code>2026-12-03 16:00 김윤건</code>
          </div>
          <textarea
            rows={7}
            value={bulkText}
            onChange={(e) => setBulkText(e.target.value)}
            placeholder={"2026-12-01 18:00 김용훈\n2026-12-03 16:00 김윤건\n2026-12-03 18:00 김상철\n2026-12-05 14:00 최호운"}
            style={{
              width: "100%",
              padding: 10,
              borderRadius: 8,
              border: "1px solid var(--c-border)",
              fontSize: 13,
              fontFamily: "monospace",
              boxSizing: "border-box",
              marginBottom: 8,
            }}
          />
          <div className="row">
            <button
              className="btn-primary"
              disabled={busy || !bulkText.trim()}
              onClick={handleBulkSaveConductors}
            >
              일괄 저장
            </button>
            <button
              className="btn-line"
              disabled={busy}
              onClick={() => {
                setShowBulkBox(false);
                setBulkText("");
              }}
            >
              취소
            </button>
          </div>
        </div>
      )}

      <div
        className="row-between"
        style={{
          marginBottom: 10,
          padding: "8px 12px",
          background: "var(--c-surface)",
          border: "1px solid var(--c-border)",
          borderRadius: 10,
          alignItems: "center",
        }}
      >
        <button
          className="btn-line"
          style={{ padding: "6px 10px", minHeight: 0, fontSize: 13 }}
          disabled={busy || conductorMonth <= currentMonthYm}
          onClick={() => setConductorMonth((m) => shiftYearMonth(m, -1))}
        >
          ◀ 이전 달
        </button>
        <div style={{ fontWeight: 700, fontSize: 15 }}>
          {(() => {
            const { year, month } = getMonthRange(conductorMonth);
            return `${year}년 ${month}월`;
          })()}
        </div>
        <button
          className="btn-line"
          style={{ padding: "6px 10px", minHeight: 0, fontSize: 13 }}
          disabled={busy}
          onClick={() => setConductorMonth((m) => shiftYearMonth(m, 1))}
        >
          다음 달 ▶
        </button>
      </div>

      <div className="row" style={{ gap: 6, marginBottom: 10 }}>
        <button
          className={conductorTab === "cart" ? "btn-primary" : "btn-line"}
          style={{ flex: 1, minHeight: 0, padding: "8px 10px", fontSize: 13 }}
          onClick={() => setConductorTab("cart")}
        >
          🛒 전시대 인도자 ({monthlySlots.length})
        </button>
        <button
          className={conductorTab === "field" ? "btn-primary" : "btn-line"}
          style={{ flex: 1, minHeight: 0, padding: "8px 10px", fontSize: 13 }}
          onClick={() => setConductorTab("field")}
        >
          🏠 호별봉사 인도자 ({monthlyFieldSlots.length})
        </button>
      </div>

      {loadingConductors ? (
        <div className="muted" style={{ padding: "10px 0" }}>
          인도자 배정 불러오는 중…
        </div>
      ) : conductorTab === "field" ? (
        monthlyFieldSlots.length === 0 ? (
          <div className="muted" style={{ padding: "10px 0", fontSize: 13 }}>
            이 달에 남아 있는 예정 호별봉사 일정이 없습니다. (이미 지난 날짜는 자동 삭제됩니다)
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
            {monthlyFieldSlots.map((slot) => {
              const info = fieldByDate.get(slot.serviceDate);
              const isEditing = editingFieldDate === slot.serviceDate;
              const monthNum = Number(slot.serviceDate.slice(5, 7));
              return (
                <div
                  key={slot.serviceDate}
                  className="card"
                  style={{
                    padding: "10px 12px",
                    marginBottom: 0,
                    background:
                      info?.special_type === "group_service"
                        ? "#fffbeb"
                        : info?.special_type === "special_event"
                        ? "#eff6ff"
                        : undefined,
                  }}
                >
                  {isEditing ? (
                    <div className="row" style={{ gap: 6 }}>
                      <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>
                        {monthNum}/{slot.day} ({DAY_SHORT[slot.dayOfWeek]})
                      </div>
                      <input
                        type="text"
                        value={editingFieldName}
                        onChange={(e) => setEditingFieldName(e.target.value)}
                        onKeyDown={(e) =>
                          e.key === "Enter" &&
                          handleSaveFieldConductor(slot.serviceDate, slot.meetingLabel)
                        }
                        placeholder="인도자 이름"
                        style={{ flex: 1, minWidth: 80 }}
                        autoFocus
                      />
                      <button
                        className="btn-primary"
                        style={{ width: "auto", padding: "6px 12px", minHeight: 0, fontSize: 13 }}
                        disabled={busy}
                        onClick={() =>
                          handleSaveFieldConductor(slot.serviceDate, slot.meetingLabel)
                        }
                      >
                        저장
                      </button>
                      <button
                        className="btn-line"
                        style={{ padding: "6px 10px", minHeight: 0, fontSize: 13 }}
                        disabled={busy}
                        onClick={() => {
                          setEditingFieldDate(null);
                          setEditingFieldName("");
                        }}
                      >
                        취소
                      </button>
                    </div>
                  ) : (
                    <div className="row-between" style={{ alignItems: "center", gap: 8 }}>
                      <div style={{ fontSize: 14 }}>
                        <strong>
                          {monthNum}월 {slot.day}일 ({DAY_SHORT[slot.dayOfWeek]})
                        </strong>{" "}
                        <span className="muted" style={{ fontSize: 12 }}>
                          {slot.meetingLabel.replace(/^.+요일\s*/, "")}
                        </span>
                        <div style={{ marginTop: 2, fontSize: 13 }}>
                          {info?.special_type === "group_service" ? (
                            <span style={{ color: "#b45309", fontWeight: 700 }}>
                              👥 집단봉사
                            </span>
                          ) : info?.special_type === "special_event" ? (
                            <span style={{ color: "#1d4ed8", fontWeight: 700 }}>
                              📢 {info.special_label || "특별 행사"}
                            </span>
                          ) : info?.special_type === "none" ? (
                            <span className="muted">봉사 마련 없음</span>
                          ) : info?.conductor_name ? (
                            <span style={{ color: "var(--c-primary)", fontWeight: 700 }}>
                              👤 {info.conductor_name} 형제
                            </span>
                          ) : (
                            <span className="muted">미배정</span>
                          )}
                        </div>
                      </div>
                      <div className="row" style={{ gap: 5, flexShrink: 0, flexWrap: "wrap" }}>
                        <button
                          className="btn-line"
                          style={{ padding: "4px 8px", minHeight: 0, fontSize: 12 }}
                          disabled={busy}
                          onClick={() => {
                            setEditingFieldDate(slot.serviceDate);
                            setEditingFieldName(info?.conductor_name ?? "");
                            setError("");
                            setMsg("");
                          }}
                        >
                          {info?.conductor_name ? "변경" : "지정"}
                        </button>
                        {slot.dayOfWeek === 7 && (
                          <button
                            className="btn-line"
                            style={{
                              padding: "4px 7px",
                              minHeight: 0,
                              fontSize: 11,
                              color: "#b45309",
                              borderColor: "#f59e0b",
                            }}
                            disabled={busy}
                            onClick={() =>
                              handleSetFieldSpecial(
                                slot.serviceDate,
                                slot.meetingLabel,
                                "group_service"
                              )
                            }
                          >
                            집단봉사
                          </button>
                        )}
                        <button
                          className="btn-line"
                          style={{
                            padding: "4px 7px",
                            minHeight: 0,
                            fontSize: 11,
                            color: "#1d4ed8",
                            borderColor: "#93c5fd",
                          }}
                          disabled={busy}
                          onClick={() =>
                            handleSetFieldSpecial(
                              slot.serviceDate,
                              slot.meetingLabel,
                              "special_event"
                            )
                          }
                        >
                          행사
                        </button>
                        {info && (
                          <button
                            className="btn-line"
                            style={{
                              padding: "4px 7px",
                              minHeight: 0,
                              fontSize: 11,
                              color: "var(--c-danger)",
                              borderColor: "var(--c-danger)",
                            }}
                            disabled={busy}
                            onClick={() => handleDeleteFieldConductor(slot.serviceDate)}
                          >
                            삭제
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : monthlySlots.length === 0 ? (
        <div className="muted" style={{ padding: "10px 0", fontSize: 13 }}>
          이 달에 남아 있는 예정 전시대 일정이 없습니다. (이미 지난 날짜는 자동 삭제됩니다)
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {monthlySlots.map((slot) => {
            const slotInfo = slotInfoByKey.get(slot.key);
            const isClosed = Boolean(slotInfo?.is_closed);
            const closureReason = slotInfo?.closure_reason || "전시대 휴무";
            const assigned = !isClosed ? slotInfo?.conductor_name : undefined;
            const isEditing = editingConductorKey === slot.key;
            const monthNum = Number(slot.serviceDate.slice(5, 7));
            return (
              <div
                key={slot.key}
                className="card"
                style={{
                  padding: "10px 12px",
                  marginBottom: 0,
                  background: isClosed ? "#fffbeb" : undefined,
                  borderColor: isClosed ? "#f59e0b" : undefined,
                }}
              >
                {isEditing ? (
                  <div className="row" style={{ gap: 6 }}>
                    <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: "nowrap" }}>
                      {monthNum}/{slot.day} ({DAY_SHORT[slot.dayOfWeek]}){" "}
                      {slot.schedule.start_time.slice(0, 5)}
                    </div>
                    <input
                      type="text"
                      value={editingConductorName}
                      onChange={(e) => setEditingConductorName(e.target.value)}
                      onKeyDown={(e) =>
                        e.key === "Enter" &&
                        handleSaveConductor(slot.schedule.id, slot.serviceDate)
                      }
                      placeholder="인도자 이름 (예: 김용훈)"
                      style={{ flex: 1, minWidth: 80 }}
                      autoFocus
                    />
                    <button
                      className="btn-primary"
                      style={{ width: "auto", padding: "6px 12px", minHeight: 0, fontSize: 13 }}
                      disabled={busy}
                      onClick={() =>
                        handleSaveConductor(slot.schedule.id, slot.serviceDate)
                      }
                    >
                      저장
                    </button>
                    <button
                      className="btn-line"
                      style={{ padding: "6px 10px", minHeight: 0, fontSize: 13 }}
                      disabled={busy}
                      onClick={() => {
                        setEditingConductorKey(null);
                        setEditingConductorName("");
                      }}
                    >
                      취소
                    </button>
                  </div>
                ) : (
                  <div className="row-between" style={{ alignItems: "center", gap: 8 }}>
                    <div style={{ fontSize: 14 }}>
                      <strong>
                        {monthNum}월 {slot.day}일 ({DAY_SHORT[slot.dayOfWeek]})
                      </strong>{" "}
                      <span className="muted" style={{ fontSize: 13 }}>
                        {slot.schedule.start_time.slice(0, 5)}
                      </span>
                      <div style={{ marginTop: 2, fontSize: 13 }}>
                        {isClosed ? (
                          <span style={{ color: "#b45309", fontWeight: 700 }}>
                            🚫 휴무 ({closureReason} · 신청 불가)
                          </span>
                        ) : assigned ? (
                          <span style={{ color: "var(--c-primary)", fontWeight: 700 }}>
                            👤 {assigned} 형제
                          </span>
                        ) : (
                          <span className="muted">미배정</span>
                        )}
                      </div>
                    </div>
                    <div className="row" style={{ gap: 6, flexShrink: 0 }}>
                      {isClosed ? (
                        <button
                          className="btn-line"
                          style={{
                            padding: "5px 10px",
                            minHeight: 0,
                            fontSize: 13,
                            color: "#b45309",
                            borderColor: "#f59e0b",
                          }}
                          disabled={busy}
                          onClick={() =>
                            handleToggleClosed(slot.schedule.id, slot.serviceDate, true)
                          }
                        >
                          휴무 해제
                        </button>
                      ) : (
                        <>
                          <button
                            className="btn-line"
                            style={{ padding: "5px 10px", minHeight: 0, fontSize: 13 }}
                            disabled={busy}
                            onClick={() => {
                              setEditingConductorKey(slot.key);
                              setEditingConductorName(assigned ?? "");
                              setError("");
                              setMsg("");
                            }}
                          >
                            {assigned ? "변경" : "지정"}
                          </button>
                          <button
                            className="btn-line"
                            style={{
                              padding: "5px 8px",
                              minHeight: 0,
                              fontSize: 12,
                              color: "#b45309",
                              borderColor: "#f59e0b",
                            }}
                            disabled={busy}
                            onClick={() =>
                              handleToggleClosed(slot.schedule.id, slot.serviceDate, false)
                            }
                          >
                            휴무
                          </button>
                          {assigned && (
                            <button
                              className="btn-line"
                              style={{
                                padding: "5px 8px",
                                minHeight: 0,
                                fontSize: 12,
                                color: "var(--c-danger)",
                                borderColor: "var(--c-danger)",
                              }}
                              disabled={busy}
                              onClick={() =>
                                handleDeleteConductor(slot.schedule.id, slot.serviceDate)
                              }
                            >
                              삭제
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {/* 4. 전시대 승인 전도인 명단 관리 */}
      <div className="section-title" style={{ marginTop: 28 }}>
        👥 전시대 봉사 승인 전도인 ({publishers.length}명)
      </div>
      {error && <div className="error-msg">{error}</div>}
      {msg && <div className="notice">{msg}</div>}
      <div className="row" style={{ marginBottom: 10 }}>
        <input
          type="text"
          value={newPubName}
          onChange={(e) => setNewPubName(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && handleAddPublisher()}
          placeholder="새 승인 전도인 이름 입력"
        />
        <button
          className="btn-primary"
          style={{ width: "auto", flexShrink: 0 }}
          disabled={busy || !newPubName.trim()}
          onClick={handleAddPublisher}
        >
          추가
        </button>
      </div>

      <div className="field">
        <input
          type="text"
          value={searchPub}
          onChange={(e) => setSearchPub(e.target.value)}
          placeholder="명단 검색 (이름 또는 초성 예: 박보람, ㅂㅂㄹ)"
        />
      </div>

      {filteredPublishers.length === 0 ? (
        <div className="muted" style={{ padding: "10px 0" }}>
          검색 결과가 없습니다.
        </div>
      ) : (
        filteredPublishers.map((p) => (
          <div key={p.id} className="card-item">
            <span className="name">{p.name}</span>
            <button
              className="btn-line"
              style={{ color: "var(--c-danger)", borderColor: "var(--c-danger)", flexShrink: 0 }}
              disabled={busy}
              onClick={() => handleRemovePublisher(p)}
            >
              삭제
            </button>
          </div>
        ))
      )}
    </div>
  );
}

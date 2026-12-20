import { useEffect, useMemo, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import toast from "react-hot-toast";
import { useSession } from "../session/SessionContext";
import type { RequestEntry, RequestType, TeamMember } from "../types";
import { subscribeToRequests, createRequest, cancelRequest, setConfirmed, updateRequest } from "../api/requests";
import { subscribeToMembers } from "../api/members";
import { isPastDate, todayString } from "../dateUtils";
import MonthCalendar from "../components/MonthCalendar";
import TimeRangeSlider from "../components/TimeRangeSlider";
import {
  VACATION_CATEGORIES,
  type VacationCategory,
  SUBTYPES_BY_CATEGORY,
  categoryOfVacationType,
  type VacationType,
  OVERTIME_SUBTYPES,
  type OvertimeSubType,
  HALF_DAY_PRESETS,
} from "../constants";

interface Props {
  type: RequestType;
  title: string; // "휴가" | "야근"
  themeColor: string;
}

type Tab = "apply" | "calendar";
type OvertimeChoice = OvertimeSubType | "둘다";

interface OvertimeGroups {
  early: string[];
  late: string[];
}

function groupOvertimeByPerson(dayEntries: RequestEntry[]): OvertimeGroups {
  const earlyNames = new Set<string>();
  const lateNames = new Set<string>();
  for (const e of dayEntries) {
    if (e.subType === "조출") earlyNames.add(e.name);
    else if (e.subType === "야근") lateNames.add(e.name);
  }
  return { early: [...earlyNames], late: [...lateNames] };
}

const OVERTIME_GROUP_ORDER: { key: keyof OvertimeGroups; emoji: string; label: string }[] = [
  { key: "early", emoji: "🌅", label: "조출" },
  { key: "late", emoji: "🌙", label: "야근" },
];

function entryLabel(entry: RequestEntry): string {
  if (entry.subType) return `${entry.name} (${entry.subType})`;
  if (entry.leaveType) {
    const timeRange = entry.startTime && entry.endTime ? `, ${entry.startTime}~${entry.endTime}` : "";
    const dest = entry.destination ? `, ${entry.destination}` : "";
    const reasonText = entry.reason ? `, 사유: ${entry.reason}` : "";
    return `${entry.name} (${entry.leaveType}${timeRange}${dest}${reasonText})`;
  }
  return entry.name;
}

// "청원휴가/병가/공가/특별휴가"도 연가처럼 종일/오전/오후 시간 프리셋 + 직접입력을 고를 수 있게 한다.
const TIME_CHOICE_CATEGORIES: VacationCategory[] = ["청원휴가", "병가", "공가", "특별휴가"];
type TimeChoice = "종일" | "오전" | "오후" | "직접입력";
const TIME_CHOICES: TimeChoice[] = ["종일", "오전", "오후", "직접입력"];
const TIME_CHOICE_PRESETS: Record<Exclude<TimeChoice, "직접입력">, { start: string; end: string }> = {
  종일: { start: "08:00", end: "17:00" },
  오전: { start: "08:00", end: "12:00" },
  오후: { start: "12:00", end: "17:00" },
};

// 같은 날짜에 다른 유형으로 또 신청할 때, 이미 신청된 시간과 겹치는지 확인한다.
// 시작/종료시간이 비어있으면(선택 안 함) 종일로 간주해 항상 겹치는 것으로 본다.
function timesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  if (!aStart || !aEnd || !bStart || !bEnd) return true;
  return aStart < bEnd && bStart < aEnd;
}

export default function RequestScreen({ type, title, themeColor }: Props) {
  const { userName, teamName, isAdmin } = useSession();
  const navigate = useNavigate();
  // 메인의 "캘린더" 메뉴로 들어오면(?tab=calendar) 캘린더 탭부터 보여준다.
  const [searchParams] = useSearchParams();
  const [tab, setTab] = useState<Tab>(searchParams.get("tab") === "calendar" ? "calendar" : "apply");
  const [entries, setEntries] = useState<RequestEntry[]>([]);
  const [viewingDate, setViewingDate] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [cancelTarget, setCancelTarget] = useState<RequestEntry | null>(null);
  const [blockedCancelNotice, setBlockedCancelNotice] = useState(false);
  const [editTarget, setEditTarget] = useState<RequestEntry | null>(null);
  const [editDate, setEditDate] = useState("");
  const [editVacationType, setEditVacationType] = useState<VacationType | "">("");
  const [editStart, setEditStart] = useState("");
  const [editEnd, setEditEnd] = useState("");
  const [editDestination, setEditDestination] = useState("");
  const [editReason, setEditReason] = useState("");
  const [editSubType, setEditSubType] = useState<OvertimeSubType | "">("");
  const [editSaving, setEditSaving] = useState(false);
  const [overlapConflict, setOverlapConflict] = useState<{ date: string; existing: RequestEntry } | null>(null);
  const [applyMonth, setApplyMonth] = useState<string>(todayString().slice(0, 7));
  const [viewMonth, setViewMonth] = useState<string>(todayString().slice(0, 7));
  const [adminListTab, setAdminListTab] = useState<"upcoming" | "past">("upcoming");

  // 관리자가 팀원을 대신해 신청할 때 쓰는 대상자 선택
  const [applicantName, setApplicantName] = useState(userName ?? "");
  const [teamRoster, setTeamRoster] = useState<TeamMember[]>([]);
  const applicant = isAdmin ? applicantName : (userName ?? "");

  useEffect(() => {
    if (!teamName) return;
    const unsubscribe = subscribeToMembers(teamName, setTeamRoster);
    return unsubscribe;
  }, [teamName]);

  // 순번 오름차순 정렬에 쓰는 이름→순번 조회표
  const orderByName = useMemo(() => {
    const map = new Map<string, number>();
    for (const m of teamRoster) map.set(m.name, m.orderNo);
    return map;
  }, [teamRoster]);
  const byOrderAsc = (nameA: string, nameB: string) =>
    (orderByName.get(nameA) ?? Infinity) - (orderByName.get(nameB) ?? Infinity);

  // 휴가 전용 상태
  const [selectedDates, setSelectedDates] = useState<Set<string>>(new Set());
  const [vacationType, setVacationType] = useState<VacationType | null>(null);
  const [startTime, setStartTime] = useState("");
  const [endTime, setEndTime] = useState("");
  const [destination, setDestination] = useState("");
  const [reason, setReason] = useState("");
  const [categoryPicker, setCategoryPicker] = useState<VacationCategory | null>(null);
  const [timeChoice, setTimeChoice] = useState<TimeChoice | null>(null);

  const halfDayPreset = vacationType ? HALF_DAY_PRESETS[vacationType] : undefined;

  const selectedCategory: VacationCategory | null = vacationType ? categoryOfVacationType(vacationType) : null;
  const showTimeChoice = selectedCategory ? TIME_CHOICE_CATEGORIES.includes(selectedCategory) : false;

  const selectVacationType = (vt: VacationType) => {
    setVacationType(vt);
    setTimeChoice(null);
    const preset = HALF_DAY_PRESETS[vt];
    if (preset) {
      setStartTime(preset.start);
      setEndTime(preset.end);
    } else {
      setStartTime("");
      setEndTime("");
    }
  };

  const chooseTimeOption = (choice: TimeChoice) => {
    setTimeChoice(choice);
    if (choice === "직접입력") return;
    const preset = TIME_CHOICE_PRESETS[choice];
    setStartTime(preset.start);
    setEndTime(preset.end);
  };

  // "외출"은 세부유형이 없어 팝업 없이 바로 선택되고, 나머지 6개는 팝업으로 세부유형을 고른다.
  const openCategoryPicker = (category: VacationCategory) => {
    if (category === "외출") {
      selectVacationType("외출");
      return;
    }
    setCategoryPicker(category);
  };

  const chooseSubType = (subType: VacationType) => {
    selectVacationType(subType);
    setCategoryPicker(null);
  };

  // 야근 전용 상태
  const [overtimeSelections, setOvertimeSelections] = useState<Record<string, OvertimeChoice>>({});
  const [pickerDate, setPickerDate] = useState<string | null>(null);

  useEffect(() => {
    if (!teamName) return;
    const unsubscribe = subscribeToRequests(teamName, type, setEntries, () =>
      toast.error("데이터를 불러오지 못했습니다.")
    );
    return unsubscribe;
  }, [teamName, type]);

  // 관리자의 "전체 신청 내역 관리"는 예정/지난 신청 탭으로 나누고, 그 안에서는
  // 아직 확인 안 한 신청이 위로 오도록 정렬한다. 본인 목록(비관리자)은 기존과 동일.
  const visibleEntries = useMemo(() => {
    if (!isAdmin) {
      return entries.filter((e) => e.name === userName).sort((a, b) => (a.date < b.date ? -1 : 1));
    }
    return entries
      .filter((e) => (adminListTab === "upcoming" ? !isPastDate(e.date) : isPastDate(e.date)))
      .sort((a, b) => {
        const pendingDiff = (a.confirmedAt ? 1 : 0) - (b.confirmedAt ? 1 : 0);
        if (pendingDiff !== 0) return pendingDiff;
        return a.date < b.date ? -1 : a.date > b.date ? 1 : 0;
      });
  }, [entries, userName, isAdmin, adminListTab]);

  // 캘린더 집계는 휴가/야근 모두 관리자가 확인한 신청만 반영한다.
  const calendarEntries = useMemo(() => entries.filter((e) => e.confirmedAt), [entries]);

  const entriesByDate = useMemo(() => {
    const map: Record<string, RequestEntry[]> = {};
    for (const e of calendarEntries) {
      if (!map[e.date]) map[e.date] = [];
      map[e.date].push(e);
    }
    return map;
  }, [calendarEntries]);

  const countByDate = useMemo(() => {
    const map: Record<string, number> = {};
    for (const d of Object.keys(entriesByDate)) {
      map[d] = new Set(entriesByDate[d].map((e) => e.name)).size;
    }
    return map;
  }, [entriesByDate]);

  const overtimeSplitCountByDate = useMemo(() => {
    if (type !== "overtime") return undefined;
    const map: Record<string, { early: number; late: number }> = {};
    for (const d of Object.keys(entriesByDate)) {
      const dayEntries = entriesByDate[d];
      const early = new Set(dayEntries.filter((e) => e.subType === "조출").map((e) => e.name)).size;
      const late = new Set(dayEntries.filter((e) => e.subType === "야근").map((e) => e.name)).size;
      map[d] = { early, late };
    }
    return map;
  }, [entriesByDate, type]);

  const overtimeGroupsForViewingDate = useMemo(() => {
    if (type !== "overtime" || !viewingDate) return null;
    const groups = groupOvertimeByPerson(entriesByDate[viewingDate] ?? []);
    groups.early.sort(byOrderAsc);
    groups.late.sort(byOrderAsc);
    return groups;
  }, [type, viewingDate, entriesByDate, orderByName]);

  const applySelectedSet = useMemo(
    () => (type === "vacation" ? selectedDates : new Set(Object.keys(overtimeSelections))),
    [type, selectedDates, overtimeSelections]
  );

  const monthlyEntries = useMemo(
    () => calendarEntries.filter((e) => e.date.startsWith(viewMonth)),
    [calendarEntries, viewMonth]
  );
  const monthlyHeadcount = useMemo(
    () => new Set(monthlyEntries.map((e) => e.name)).size,
    [monthlyEntries]
  );
  // 월별 휴가 명단은 지난 날짜를 제외하고, 날짜 오름차순으로 보여준다.
  const upcomingMonthlyEntries = useMemo(
    () =>
      monthlyEntries
        .filter((e) => !isPastDate(e.date))
        .sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : byOrderAsc(a.name, b.name))),
    [monthlyEntries, orderByName]
  );
  const monthLabel = useMemo(() => {
    const [y, m] = viewMonth.split("-");
    return `${y}년 ${Number(m)}월`;
  }, [viewMonth]);

  // "날짜__유형" 단위로 중복을 판단해서, 같은 날짜라도 유형이 다르면(예: 오전 외출 + 오후 공가) 신청할 수 있게 한다.
  const myTakenKeys = useMemo(() => {
    const set = new Set<string>();
    for (const e of entries) {
      if (e.name !== applicant) continue;
      const t = type === "vacation" ? e.leaveType : e.subType;
      if (t) set.add(`${e.date}__${t}`);
    }
    return set;
  }, [entries, applicant, type]);

  const handleDayClick = (dateString: string) => {
    // 휴가·야근 모두 지난 날짜도 신청할 수 있다 (사후 신청). 관리자 승인은 그대로 필요하다.
    if (type === "vacation") {
      setSelectedDates((prev) => {
        const next = new Set(prev);
        if (next.has(dateString)) next.delete(dateString);
        else next.add(dateString);
        return next;
      });
    } else {
      setPickerDate(dateString);
    }
  };

  const chooseOvertime = (choice: OvertimeChoice) => {
    if (!pickerDate) return;
    setOvertimeSelections((prev) => ({ ...prev, [pickerDate]: choice }));
    setPickerDate(null);
  };

  const removeOvertimeDate = () => {
    if (!pickerDate) return;
    setOvertimeSelections((prev) => {
      const next = { ...prev };
      delete next[pickerDate];
      return next;
    });
    setPickerDate(null);
  };

  const validateTime = (): boolean => {
    if (startTime && endTime && startTime >= endTime) {
      toast.error("종료시간은 시작시간보다 늦어야 합니다.");
      return false;
    }
    return true;
  };

  const handleSubmit = async () => {
    if (!applicant || !teamName) return;

    if (type === "vacation") {
      if (selectedDates.size === 0) {
        toast.error("날짜를 하나 이상 선택해주세요.");
        return;
      }
      if (!vacationType) {
        toast.error("휴가 유형을 선택해주세요.");
        return;
      }
      if (!validateTime()) return;
      const duplicates = [...selectedDates].filter((d) => myTakenKeys.has(`${d}__${vacationType}`));
      if (duplicates.length > 0) {
        toast.error(`이미 같은 유형(${vacationType})으로 신청한 날짜가 포함되어 있습니다. (${duplicates.join(", ")})`);
        return;
      }
      // 같은 날짜에 이미 신청된(다른 유형) 시간과 겹치면 막는다.
      for (const date of selectedDates) {
        const sameDayEntries = entries.filter((e) => e.name === applicant && e.date === date);
        const conflict = sameDayEntries.find((e) =>
          timesOverlap(startTime, endTime, e.startTime ?? "", e.endTime ?? "")
        );
        if (conflict) {
          setOverlapConflict({ date, existing: conflict });
          return;
        }
      }

      setSubmitting(true);
      try {
        for (const date of selectedDates) {
          await createRequest(teamName, "vacation", applicant, date, {
            leaveType: vacationType,
            startTime: startTime || undefined,
            endTime: endTime || undefined,
            destination: destination.trim() || undefined,
            reason: reason.trim() || undefined,
          });
        }
        toast.success(
          isAdmin && applicant !== userName ? `${applicant}님 휴가 신청이 완료되었습니다.` : "휴가 신청이 완료되었습니다."
        );
        setSelectedDates(new Set());
        setVacationType(null);
        setTimeChoice(null);
        setStartTime("");
        setEndTime("");
        setDestination("");
        setReason("");
      } catch {
        toast.error("신청 중 오류가 발생했습니다.");
      } finally {
        setSubmitting(false);
      }
    } else {
      const dates = Object.keys(overtimeSelections);
      if (dates.length === 0) {
        toast.error("날짜를 하나 이상 선택해주세요.");
        return;
      }
      const subTypesByDate = new Map<string, OvertimeSubType[]>();
      for (const d of dates) {
        const choice = overtimeSelections[d];
        subTypesByDate.set(d, choice === "둘다" ? ["조출", "야근"] : [choice]);
      }
      const duplicates: string[] = [];
      for (const [d, subTypes] of subTypesByDate) {
        for (const st of subTypes) {
          if (myTakenKeys.has(`${d}__${st}`)) duplicates.push(`${d}(${st})`);
        }
      }
      if (duplicates.length > 0) {
        toast.error(`이미 같은 유형으로 신청한 날짜가 포함되어 있습니다. (${duplicates.join(", ")})`);
        return;
      }

      setSubmitting(true);
      try {
        for (const [date, subTypes] of subTypesByDate) {
          for (const subType of subTypes) {
            await createRequest(teamName, "overtime", applicant, date, { subType });
          }
        }
        toast.success(
          isAdmin && applicant !== userName ? `${applicant}님 야근 신청이 완료되었습니다.` : "야근 신청이 완료되었습니다."
        );
        setOvertimeSelections({});
      } catch {
        toast.error("신청 중 오류가 발생했습니다.");
      } finally {
        setSubmitting(false);
      }
    }
  };

  const handleToggleConfirm = async (entry: RequestEntry) => {
    if (!isAdmin || !userName) return;
    try {
      await setConfirmed(type, entry.id, !entry.confirmedAt, userName);
    } catch {
      toast.error("확인 처리 중 오류가 발생했습니다.");
    }
  };

  const handleCancel = (entry: RequestEntry) => {
    const isOwner = entry.name === userName;
    if (!isOwner && !isAdmin) return;
    // 본인은 관리자가 이미 확인한 신청을 임의로 취소할 수 없다 (관리자는 예외).
    if (isOwner && !isAdmin && entry.confirmedAt) {
      setBlockedCancelNotice(true);
      return;
    }
    setCancelTarget(entry);
  };

  const confirmCancel = async () => {
    if (!cancelTarget) return;
    const target = cancelTarget;
    setCancelTarget(null);
    try {
      await cancelRequest(type, target.id);
      toast.success("취소되었습니다.");
    } catch {
      toast.error("취소 중 오류가 발생했습니다.");
    }
  };

  // 관리자가 지난 신청을 포함해 이미 등록된 내역의 내용을 사후에 고칠 때 쓴다.
  const openEdit = (entry: RequestEntry) => {
    setEditTarget(entry);
    setEditDate(entry.date);
    if (type === "vacation") {
      setEditVacationType(entry.leaveType ?? "");
      setEditStart(entry.startTime ?? "");
      setEditEnd(entry.endTime ?? "");
      setEditDestination(entry.destination ?? "");
      setEditReason(entry.reason ?? "");
    } else {
      setEditSubType(entry.subType ?? "");
    }
  };

  const handleSaveEdit = async () => {
    if (!editTarget) return;
    if (editStart && editEnd && editStart >= editEnd) {
      toast.error("종료시간은 시작시간보다 늦어야 합니다.");
      return;
    }
    setEditSaving(true);
    try {
      if (type === "vacation") {
        await updateRequest("vacation", editTarget.id, {
          date: editDate,
          leaveType: editVacationType || undefined,
          startTime: editStart || undefined,
          endTime: editEnd || undefined,
          destination: editDestination.trim() || undefined,
          reason: editReason.trim() || undefined,
        });
      } else {
        await updateRequest("overtime", editTarget.id, {
          date: editDate,
          subType: editSubType || undefined,
        });
      }
      toast.success("수정되었습니다.");
      setEditTarget(null);
    } catch {
      toast.error("수정 중 오류가 발생했습니다.");
    } finally {
      setEditSaving(false);
    }
  };

  return (
    <div className="request-screen">
      <div className="request-header" style={{ backgroundColor: themeColor }}>
        <div className="request-header-row">
          <div>
            <h1 className="request-title">{title} 신청</h1>
            <div className="request-user">
              {teamName} · {userName}님으로 접속 중{isAdmin ? " · 관리자" : ""}
            </div>
          </div>
          <button type="button" className="request-back" onClick={() => navigate("/main")}>
            메인으로 돌아가기 ›
          </button>
        </div>
      </div>

      <div className="tab-bar">
        <button
          type="button"
          className="tab-button"
          style={tab === "apply" ? { borderBottomColor: themeColor, color: themeColor } : undefined}
          onClick={() => setTab("apply")}
        >
          신청하기
        </button>
        <button
          type="button"
          className="tab-button"
          style={tab === "calendar" ? { borderBottomColor: themeColor, color: themeColor } : undefined}
          onClick={() => setTab("calendar")}
        >
          캘린더 보기
        </button>
      </div>

      <div className="content">
        {tab === "apply" ? (
          <>
            {isAdmin && (
              <>
                <div className="field-label">신청 대상</div>
                <select
                  className="text-field"
                  value={applicantName}
                  onChange={(e) => setApplicantName(e.target.value)}
                >
                  {teamRoster.length === 0 && userName && <option value={userName}>{userName}</option>}
                  {teamRoster.map((m) => (
                    <option key={m.name} value={m.name}>
                      {m.name}
                      {m.name === userName ? " (본인)" : ""}
                    </option>
                  ))}
                </select>
              </>
            )}

            <MonthCalendar
              month={applyMonth}
              onMonthChange={setApplyMonth}
              selectedDates={applySelectedSet}
              onDayClick={handleDayClick}
              themeColor={themeColor}
            />

            {type === "vacation" ? (
              <>
                {selectedDates.size > 0 && (
                  <div className="chip-row">
                    {[...selectedDates].sort().map((d) => (
                      <button
                        key={d}
                        type="button"
                        className="chip"
                        style={{ backgroundColor: themeColor }}
                        onClick={() =>
                          setSelectedDates((prev) => {
                            const next = new Set(prev);
                            next.delete(d);
                            return next;
                          })
                        }
                      >
                        {d} ✕
                      </button>
                    ))}
                  </div>
                )}
                {[...selectedDates].some((d) => isPastDate(d)) && (
                  <p className="late-apply-note">
                    지난 날짜가 포함되어 있습니다 (사후 신청). 관리자 승인 후 반영됩니다.
                  </p>
                )}

                <div className="field-label">휴가 유형</div>
                <div className="chip-row">
                  {VACATION_CATEGORIES.map((cat) => (
                    <button
                      key={cat}
                      type="button"
                      className="option-chip"
                      style={
                        selectedCategory === cat
                          ? { backgroundColor: themeColor, borderColor: themeColor, color: "#fff" }
                          : undefined
                      }
                      onClick={() => openCategoryPicker(cat)}
                    >
                      {cat}
                    </button>
                  ))}
                </div>

                {vacationType && (
                  <div className="auto-time-box">
                    <span>
                      {vacationType} 선택됨
                      {halfDayPreset ? ` · ${halfDayPreset.start} ~ ${halfDayPreset.end}` : ""}
                      {reason ? ` · 사유: ${reason}` : ""}
                    </span>
                    <button
                      type="button"
                      className="inline-edit-link"
                      onClick={() => selectedCategory && openCategoryPicker(selectedCategory)}
                    >
                      수정
                    </button>
                  </div>
                )}

                {vacationType && showTimeChoice && (
                  <>
                    <div className="field-label">시간 선택</div>
                    <div className="chip-row">
                      {TIME_CHOICES.map((choice) => (
                        <button
                          key={choice}
                          type="button"
                          className="option-chip"
                          style={
                            timeChoice === choice
                              ? { backgroundColor: themeColor, borderColor: themeColor, color: "#fff" }
                              : undefined
                          }
                          onClick={() => chooseTimeOption(choice)}
                        >
                          {choice}
                        </button>
                      ))}
                    </div>
                    {timeChoice && timeChoice !== "직접입력" && (
                      <div className="auto-time-box">
                        <span>
                          {timeChoice} · {startTime} ~ {endTime}
                        </span>
                      </div>
                    )}
                  </>
                )}

                {vacationType && (showTimeChoice ? timeChoice === "직접입력" : !halfDayPreset) && (
                  <>
                    <div className="field-label">시작~종료시간 (선택)</div>
                    <TimeRangeSlider
                      startTime={startTime}
                      endTime={endTime}
                      onChange={(s, e) => {
                        setStartTime(s);
                        setEndTime(e);
                      }}
                      themeColor={themeColor}
                    />
                  </>
                )}

                {vacationType && (
                  <>
                    <div className="field-label">사유 (선택)</div>
                    <input
                      className="text-field"
                      placeholder="추가로 남기고 싶은 내용이 있으면 적어주세요 (선택)"
                      value={reason}
                      onChange={(e) => setReason(e.target.value)}
                    />
                  </>
                )}

                <div className="field-label">행선지</div>
                <input
                  className="text-field"
                  placeholder="예: 부산 출장, 자택 등"
                  value={destination}
                  onChange={(e) => setDestination(e.target.value)}
                />
              </>
            ) : (
              Object.keys(overtimeSelections).length > 0 && (
                <div className="chip-row">
                  {Object.keys(overtimeSelections)
                    .sort()
                    .map((d) => (
                      <button
                        key={d}
                        type="button"
                        className="chip"
                        style={{ backgroundColor: themeColor }}
                        onClick={() => setPickerDate(d)}
                      >
                        {d} ({overtimeSelections[d]})
                      </button>
                    ))}
                  {Object.keys(overtimeSelections).some((d) => isPastDate(d)) && (
                    <p className="late-apply-note">
                      지난 날짜가 포함되어 있습니다 (사후 신청). 관리자 승인 후 반영됩니다.
                    </p>
                  )}
                </div>
              )
            )}

            <button
              type="button"
              className="submit-button"
              style={{ backgroundColor: themeColor, opacity: submitting ? 0.6 : 1 }}
              onClick={handleSubmit}
              disabled={submitting}
            >
              신청 확인
            </button>

            <div className="section-title-row">
              <div className="section-title" style={{ margin: 0 }}>
                {isAdmin
                  ? adminListTab === "past"
                    ? `지난 ${title} 신청 내역`
                    : `전체 ${title} 신청 내역 관리`
                  : `나의 ${title} 신청 내역`}
              </div>
              {isAdmin && (
                <button
                  type="button"
                  className="list-toggle-btn"
                  onClick={() => setAdminListTab((t) => (t === "upcoming" ? "past" : "upcoming"))}
                >
                  {adminListTab === "upcoming" ? "지난 신청내역 보기" : "‹ 예정 신청 보기"}
                </button>
              )}
            </div>
            {visibleEntries.length === 0 ? (
              <p className="empty-text">신청 내역이 없습니다.</p>
            ) : (
              visibleEntries.map((e) => (
                <div key={e.id} className="entry-row">
                  <span className="entry-row-text">
                    {entryLabel(e)} · {e.date}
                  </span>
                  <div className="entry-row-actions">
                    {isAdmin ? (
                      <button
                        type="button"
                        className={`confirm-button ${e.confirmedAt ? "confirm-button-done" : "confirm-button-pending"}`}
                        onClick={() => handleToggleConfirm(e)}
                      >
                        {e.confirmedAt ? "✓ 확인됨" : "확인"}
                      </button>
                    ) : (
                      <span
                        className={`confirm-badge ${e.confirmedAt ? "confirm-badge-done" : "confirm-badge-pending"}`}
                      >
                        {e.confirmedAt ? "✓ 관리자 확인 완료" : "확인 대기중"}
                      </span>
                    )}
                    {isAdmin && (
                      <button type="button" className="edit-link" onClick={() => openEdit(e)}>
                        수정
                      </button>
                    )}
                    <button type="button" className="cancel-link" onClick={() => handleCancel(e)}>
                      취소
                    </button>
                  </div>
                </div>
              ))
            )}
          </>
        ) : (
          <>
            <div className="summary-bar" style={{ borderColor: themeColor }}>
              <span className="summary-label">{monthLabel} 신청 현황</span>
              <span className="summary-value" style={{ color: themeColor }}>
                총 {monthlyEntries.length}건 · {monthlyHeadcount}명
              </span>
            </div>
            <p className="empty-text" style={{ marginTop: -8, marginBottom: 12 }}>
              * 관리자가 확인한 신청만 캘린더에 집계됩니다.
            </p>
            {type === "overtime" && (
              <div className="calendar-legend">
                <span className="calendar-legend-item">
                  <span className="calendar-legend-dot calendar-split-early" /> 조출 인원
                </span>
                <span className="calendar-legend-item">
                  <span className="calendar-legend-dot calendar-split-late" /> 야근 인원
                </span>
              </div>
            )}
            <MonthCalendar
              month={viewMonth}
              onMonthChange={setViewMonth}
              singleSelectedDate={viewingDate}
              countByDate={countByDate}
              splitCountByDate={overtimeSplitCountByDate}
              onDayClick={setViewingDate}
              themeColor={themeColor}
            />
            <div className="section-title">
              {viewingDate ? `${viewingDate} 신청자` : "날짜를 선택해주세요"}
            </div>
            {viewingDate && overtimeGroupsForViewingDate ? (
              overtimeGroupsForViewingDate.early.length + overtimeGroupsForViewingDate.late.length === 0 ? (
                <p className="empty-text">신청자가 없습니다.</p>
              ) : (
                <div className="overtime-groups">
                  {OVERTIME_GROUP_ORDER.map(({ key, emoji, label }) => {
                    const names = overtimeGroupsForViewingDate[key];
                    return (
                      <div key={key} className="overtime-group">
                        <div className="overtime-group-head">
                          <span className="overtime-group-title">
                            {emoji} {label}
                          </span>
                          <span className="overtime-group-count">{names.length}명</span>
                        </div>
                        {names.length === 0 ? (
                          <p className="overtime-group-empty">없음</p>
                        ) : (
                          <div className="chip-row">
                            {names.map((n) => (
                              <span key={n} className="name-chip">
                                {n}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )
            ) : (
              viewingDate &&
              (entriesByDate[viewingDate]?.length ? (
                entriesByDate[viewingDate]
                  .slice()
                  .sort((a, b) => byOrderAsc(a.name, b.name))
                  .map((e) => (
                    <p key={e.id} className="viewer-name">
                      • {entryLabel(e)}
                    </p>
                  ))
              ) : (
                <p className="empty-text">신청자가 없습니다.</p>
              ))
            )}

            {type === "vacation" && (
              <>
                <div className="section-title">{monthLabel} 휴가 명단</div>
                {upcomingMonthlyEntries.length === 0 ? (
                  <p className="empty-text">신청 내역이 없습니다.</p>
                ) : (
                  upcomingMonthlyEntries.map((e) => (
                    <div key={e.id} className="agg-row">
                      <div className="agg-row-top">
                        <span className="agg-name">{e.name}</span>
                        <span className="agg-date">{e.date}</span>
                      </div>
                      <div className="agg-detail">
                        {e.leaveType}
                        {e.startTime && e.endTime ? ` · ${e.startTime}~${e.endTime}` : ""}
                        {e.destination ? ` · ${e.destination}` : ""}
                        {e.reason ? ` · 사유: ${e.reason}` : ""}
                        {" · "}
                        <span
                          className={`confirm-badge ${e.confirmedAt ? "confirm-badge-done" : "confirm-badge-pending"}`}
                        >
                          {e.confirmedAt ? "✓ 확인" : "대기"}
                        </span>
                      </div>
                    </div>
                  ))
                )}
              </>
            )}
          </>
        )}
      </div>

      {pickerDate && (
        <div className="modal-backdrop" onClick={() => setPickerDate(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{pickerDate} 야근 유형 선택</div>
            {OVERTIME_SUBTYPES.map((st) => (
              <button
                key={st}
                type="button"
                className="modal-option"
                style={{ borderColor: themeColor, color: themeColor }}
                onClick={() => chooseOvertime(st)}
              >
                {st}
              </button>
            ))}
            <button
              type="button"
              className="modal-option"
              style={{ backgroundColor: themeColor, borderColor: themeColor, color: "#fff" }}
              onClick={() => chooseOvertime("둘다")}
            >
              조출 + 야근 둘 다
            </button>
            {overtimeSelections[pickerDate] && (
              <button type="button" className="modal-remove" onClick={removeOvertimeDate}>
                이 날짜 선택 해제
              </button>
            )}
            <button type="button" className="modal-cancel" onClick={() => setPickerDate(null)}>
              닫기
            </button>
          </div>
        </div>
      )}

      {categoryPicker && (
        <div className="modal-backdrop" onClick={() => setCategoryPicker(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">{categoryPicker} 세부 유형 선택</div>
            {(SUBTYPES_BY_CATEGORY[categoryPicker] ?? []).map((st) => (
              <button
                key={st}
                type="button"
                className="modal-option"
                style={{ borderColor: themeColor, color: themeColor }}
                onClick={() => chooseSubType(st)}
              >
                {st}
              </button>
            ))}
            <button type="button" className="modal-cancel" onClick={() => setCategoryPicker(null)}>
              닫기
            </button>
          </div>
        </div>
      )}

      {cancelTarget && (
        <div className="modal-backdrop" onClick={() => setCancelTarget(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">
              {cancelTarget.name}님의 {cancelTarget.date} {title} 신청을 삭제합니다
            </div>
            <button
              type="button"
              className="modal-option"
              style={{ backgroundColor: "#ef4444", borderColor: "#ef4444", color: "#fff" }}
              onClick={confirmCancel}
            >
              삭제
            </button>
            <button type="button" className="modal-cancel" onClick={() => setCancelTarget(null)}>
              닫기
            </button>
          </div>
        </div>
      )}

      {editTarget && (
        <div className="modal-backdrop" onClick={() => setEditTarget(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">
              {editTarget.name}님 {title} 신청 수정
            </div>

            <div className="field-label" style={{ marginTop: 0 }}>
              날짜
            </div>
            <input className="text-field" type="date" value={editDate} onChange={(e) => setEditDate(e.target.value)} />

            {type === "vacation" ? (
              <>
                <div className="field-label">휴가 유형</div>
                <select
                  className="text-field"
                  value={editVacationType}
                  onChange={(e) => setEditVacationType(e.target.value as VacationType)}
                >
                  {VACATION_CATEGORIES.map((cat) => {
                    const subs = SUBTYPES_BY_CATEGORY[cat];
                    if (!subs) {
                      return (
                        <option key={cat} value={cat}>
                          {cat}
                        </option>
                      );
                    }
                    return (
                      <optgroup key={cat} label={cat}>
                        {subs.map((st) => (
                          <option key={st} value={st}>
                            {st}
                          </option>
                        ))}
                      </optgroup>
                    );
                  })}
                </select>

                <div className="field-label">시작~종료시간 (선택)</div>
                <div className="date-row">
                  <input
                    className="text-field"
                    type="time"
                    value={editStart}
                    onChange={(e) => setEditStart(e.target.value)}
                  />
                  <span>~</span>
                  <input
                    className="text-field"
                    type="time"
                    value={editEnd}
                    onChange={(e) => setEditEnd(e.target.value)}
                  />
                </div>

                <div className="field-label">행선지</div>
                <input
                  className="text-field"
                  value={editDestination}
                  onChange={(e) => setEditDestination(e.target.value)}
                />

                <div className="field-label">사유 (선택)</div>
                <input className="text-field" value={editReason} onChange={(e) => setEditReason(e.target.value)} />
              </>
            ) : (
              <>
                <div className="field-label">유형</div>
                <div className="chip-row">
                  {OVERTIME_SUBTYPES.map((st) => (
                    <button
                      key={st}
                      type="button"
                      className="option-chip"
                      style={
                        editSubType === st
                          ? { backgroundColor: themeColor, borderColor: themeColor, color: "#fff" }
                          : undefined
                      }
                      onClick={() => setEditSubType(st)}
                    >
                      {st}
                    </button>
                  ))}
                </div>
              </>
            )}

            <button
              type="button"
              className="submit-button"
              style={{ backgroundColor: themeColor, opacity: editSaving ? 0.6 : 1 }}
              disabled={editSaving}
              onClick={handleSaveEdit}
            >
              저장
            </button>
            <button type="button" className="modal-cancel" onClick={() => setEditTarget(null)}>
              닫기
            </button>
          </div>
        </div>
      )}

      {blockedCancelNotice && (
        <div className="modal-backdrop" onClick={() => setBlockedCancelNotice(false)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">이미 관리자가 확인한 신청이에요</div>
            <p className="modal-desc">
              관리자 확인이 끝난 신청은 본인이 임의로 취소할 수 없습니다. 취소가 필요하면 관리자에게 문의해주세요.
            </p>
            <button
              type="button"
              className="modal-option"
              style={{ backgroundColor: themeColor, borderColor: themeColor, color: "#fff" }}
              onClick={() => setBlockedCancelNotice(false)}
            >
              확인
            </button>
          </div>
        </div>
      )}

      {overlapConflict && (
        <div className="modal-backdrop" onClick={() => setOverlapConflict(null)}>
          <div className="modal-card" onClick={(e) => e.stopPropagation()}>
            <div className="modal-title">신청 시간이 겹쳐요</div>
            <p className="modal-desc">
              같은 날짜에 이미 신청하신 시간과 겹쳐서 이번 신청을 접수할 수 없습니다.
            </p>
            <div className="conflict-box">
              {overlapConflict.date} · {overlapConflict.existing.leaveType}
              {overlapConflict.existing.startTime && overlapConflict.existing.endTime
                ? ` ${overlapConflict.existing.startTime}~${overlapConflict.existing.endTime}`
                : " (종일)"}
              과 겹침
            </div>
            <button
              type="button"
              className="modal-option"
              style={{ backgroundColor: themeColor, borderColor: themeColor, color: "#fff" }}
              onClick={() => setOverlapConflict(null)}
            >
              확인
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

#!/usr/bin/env python3
"""
Deterministic Smart Meeting Scheduler engine (Python 3).

Uses only Python's standard library (zoneinfo + datetime) with full IANA DST
transition awareness, spring-forward gap normalization, fall-back fold handling,
exact UTC interval math, transparent scoring, early/late hour flagging, and
best-option clash fallback.
"""

from __future__ import annotations

import json
import sys
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta, timezone
from typing import Any, Dict, List, Optional, Tuple
from zoneinfo import ZoneInfo

EPOCH_UTC = datetime(1970, 1, 1, tzinfo=timezone.utc)
EARLY_MORNING_MIN = 8 * 60 + 30   # 08:30 local
LATE_EVENING_MIN = 18 * 60 + 30   # 18:30 local


def parse_date(s: str) -> date:
    y, m, d = s.strip().split("-")
    return date(int(y), int(m), int(d))


def parse_hm(s: str) -> int:
    h, m = s.strip().split(":")
    return int(h) * 60 + int(m)


def fmt_hm(minutes: int) -> str:
    h = (minutes // 60) % 24
    m = minutes % 60
    return f"{h:02d}:{m:02d}"


def fmt_offset(offset_minutes: int) -> str:
    sign = "+" if offset_minutes >= 0 else "-"
    abs_m = abs(offset_minutes)
    return f"UTC{sign}{abs_m // 60:02d}:{abs_m % 60:02d}"


def dt_to_epoch_min(dt_utc: datetime) -> int:
    delta = dt_utc - EPOCH_UTC
    return int(delta.total_seconds() // 60)


def epoch_min_to_utc(epoch_min: int) -> datetime:
    return EPOCH_UTC + timedelta(minutes=epoch_min)


def local_to_utc_safe(d: date, minutes_of_day: int, tz: ZoneInfo) -> Tuple[int, Optional[str]]:
    """
    Convert a local wall date + minutes-of-day in an IANA timezone to UTC epoch
    minutes. Handles:
      - Spring-forward nonexistent wall times (advances to first valid minute)
      - Fall-back ambiguous wall times (chooses fold=0, the earlier occurrence)
    Returns (utc_epoch_min, dst_note_or_none).
    """
    extra_days, mod_min = divmod(minutes_of_day, 1440)
    target_date = d + timedelta(days=extra_days)
    naive = datetime.combine(target_date, time(mod_min // 60, mod_min % 60))

    # Candidate with fold=0 and fold=1
    dt0 = naive.replace(tzinfo=tz, fold=0)
    dt1 = naive.replace(tzinfo=tz, fold=1)
    u0 = dt0.astimezone(timezone.utc)
    u1 = dt1.astimezone(timezone.utc)

    # Check if wall time does not exist (spring-forward gap)
    rt0 = u0.astimezone(tz)
    if rt0.replace(tzinfo=None) != naive:
        # Advance minute by minute to find the exact start of the valid post-gap time
        probe = u0
        # Back up slightly if needed to be safe
        cand = probe
        # Find offset just before the gap
        before_offset = (naive.replace(tzinfo=tz, fold=0) - timedelta(hours=2)).astimezone(tz).utcoffset() or timedelta(0)
        approx_utc = naive.replace(tzinfo=timezone.utc) - before_offset
        for step in range(-120, 180):
            test_u = approx_utc + timedelta(minutes=step)
            test_l = test_u.astimezone(tz)
            if test_l.replace(tzinfo=None) >= naive:
                cand = test_u
                break
        note = (
            f"Adjusted nonexistent local time {target_date.isoformat()} {fmt_hm(mod_min)} "
            f"across spring-forward DST gap to {cand.astimezone(tz).strftime('%H:%M %Z')}"
        )
        return dt_to_epoch_min(cand), note

    # Check if wall time is ambiguous (fall-back fold)
    if u0 != u1:
        note = (
            f"Ambiguous fall-back time {target_date.isoformat()} {fmt_hm(mod_min)} "
            f"resolved to earlier occurrence ({dt0.strftime('%H:%M %Z')})"
        )
        return dt_to_epoch_min(u0), note

    return dt_to_epoch_min(u0), None


@dataclass
class BusyInterval:
    utc_start: int
    utc_end: int
    title: str
    local_date: str
    local_start: str
    local_end: str


@dataclass
class PreparedParticipant:
    id: str
    name: str
    tz_name: str
    tz: ZoneInfo
    work_start_min: int
    work_end_min: int
    busy: List[BusyInterval]


def detect_dst_transitions(
    participants: List[PreparedParticipant],
    range_utc_start: int,
    range_utc_end: int,
) -> List[Dict[str, Any]]:
    """Scan UTC hours across the range to detect real IANA offset changes."""
    transitions: List[Dict[str, Any]] = []
    seen_tz: set[str] = set()

    for p in participants:
        if p.tz_name in seen_tz:
            continue
        seen_tz.add(p.tz_name)

        prev_dt = epoch_min_to_utc(range_utc_start).astimezone(p.tz)
        prev_off = int((prev_dt.utcoffset() or timedelta(0)).total_seconds() // 60)
        prev_abbr = prev_dt.tzname() or ""

        t = range_utc_start + 30
        while t <= range_utc_end:
            cur_dt = epoch_min_to_utc(t).astimezone(p.tz)
            cur_off = int((cur_dt.utcoffset() or timedelta(0)).total_seconds() // 60)
            cur_abbr = cur_dt.tzname() or ""
            if cur_off != prev_off:
                # Binary search exact transition minute between t - 30 and t
                lo, hi = t - 30, t
                while hi - lo > 1:
                    mid = (lo + hi) // 2
                    mid_dt = epoch_min_to_utc(mid).astimezone(p.tz)
                    mid_off = int((mid_dt.utcoffset() or timedelta(0)).total_seconds() // 60)
                    if mid_off == prev_off:
                        lo = mid
                    else:
                        hi = mid
                exact_dt = epoch_min_to_utc(hi).astimezone(p.tz)
                delta_min = cur_off - prev_off
                direction = "forward" if delta_min > 0 else "back"
                transitions.append({
                    "timezone": p.tz_name,
                    "utcTimestamp": epoch_min_to_utc(hi).isoformat().replace("+00:00", "Z"),
                    "localDate": exact_dt.strftime("%Y-%m-%d"),
                    "localTime": exact_dt.strftime("%H:%M"),
                    "fromOffsetMinutes": prev_off,
                    "toOffsetMinutes": cur_off,
                    "fromOffset": fmt_offset(prev_off),
                    "toOffset": fmt_offset(cur_off),
                    "fromAbbr": prev_abbr,
                    "toAbbr": cur_abbr,
                    "shiftMinutes": delta_min,
                    "direction": direction,
                    "summary": (
                        f"{p.tz_name} shifts {'+' if delta_min > 0 else ''}{delta_min} min "
                        f"({direction}) on {exact_dt.strftime('%Y-%m-%d')}: "
                        f"{prev_abbr or fmt_offset(prev_off)} to {cur_abbr or fmt_offset(cur_off)}"
                    ),
                })
                prev_off = cur_off
                prev_abbr = cur_abbr
            t += 30
    return transitions


def evaluate_participant(
    p: PreparedParticipant,
    utc_start: int,
    utc_end: int,
    flex_minutes: int,
) -> Dict[str, Any]:
    l_start = epoch_min_to_utc(utc_start).astimezone(p.tz)
    l_end = epoch_min_to_utc(utc_end).astimezone(p.tz)

    start_off = int((l_start.utcoffset() or timedelta(0)).total_seconds() // 60)
    end_off = int((l_end.utcoffset() or timedelta(0)).total_seconds() // 60)
    crosses_dst = start_off != end_off

    start_min = l_start.hour * 60 + l_start.minute
    end_date = l_end.date()
    start_date = l_start.date()
    # Continuous end minute relative to start_date
    day_diff = (end_date - start_date).days
    end_min = day_diff * 1440 + l_end.hour * 60 + l_end.minute

    weekday = l_start.weekday()  # Mon=0 .. Sun=6
    is_weekend = weekday >= 5

    ws = p.work_start_min
    we = p.work_end_min
    if we <= ws:
        we += 1440

    # Busy overlap check
    clashing_busy: List[str] = []
    min_gap_before: Optional[int] = None
    min_gap_after: Optional[int] = None
    for b in p.busy:
        if utc_start < b.utc_end and utc_end > b.utc_start:
            clashing_busy.append(b.title or f"Busy ({b.local_start}-{b.local_end})")
        else:
            if b.utc_end <= utc_start:
                gap = utc_start - b.utc_end
                if min_gap_before is None or gap < min_gap_before:
                    min_gap_before = gap
            if b.utc_start >= utc_end:
                gap = b.utc_start - utc_end
                if min_gap_after is None or gap < min_gap_after:
                    min_gap_after = gap

    has_busy_clash = len(clashing_busy) > 0

    within_core = (start_min >= ws) and (end_min <= we)
    within_flex = (start_min >= ws - flex_minutes) and (end_min <= we + flex_minutes)
    outside_flex = not within_flex

    # Determine minutes before/after core working hours
    mins_before_work = max(0, ws - start_min)
    mins_after_work = max(0, end_min - we)

    # Early / late flags
    is_early = (start_min < ws) or (start_min < EARLY_MORNING_MIN)
    is_late = (end_min > we) or (end_min > LATE_EVENING_MIN)

    # Classify status explicitly (no hue-only signaling)
    is_available = (not has_busy_clash) and (not outside_flex)
    if has_busy_clash:
        status = "busy"
        status_label = "Busy clash"
        clash_reason = f"Overlaps {', '.join(clashing_busy)}"
    elif outside_flex:
        status = "outside"
        status_label = "Outside hours"
        if start_min < ws:
            clash_reason = (
                f"Starts at {l_start.strftime('%H:%M')}, before working hours "
                f"({fmt_hm(ws)}–{fmt_hm(we % 1440)})"
            )
        else:
            clash_reason = (
                f"Ends at {l_end.strftime('%H:%M')}, after working hours "
                f"({fmt_hm(ws)}–{fmt_hm(we % 1440)})"
            )
    elif is_weekend:
        status = "weekend"
        status_label = "Weekend"
        clash_reason = ""
    elif not within_core:
        if mins_before_work >= mins_after_work:
            status = "early"
            status_label = "Early hour"
        else:
            status = "late"
            status_label = "Late hour"
        clash_reason = ""
    elif is_early:
        status = "early"
        status_label = "Early hour"
        clash_reason = ""
    elif is_late:
        status = "late"
        status_label = "Late hour"
        clash_reason = ""
    else:
        status = "core"
        status_label = "Core hours"
        clash_reason = ""

    # Comfort score (0..100 scale, deterministic)
    comfort = 100.0
    work_span = max(60, we - ws)
    work_mid = ws + work_span / 2.0
    slot_mid = start_min + (end_min - start_min) / 2.0
    rel_dist = abs(slot_mid - work_mid) / (work_span / 2.0)
    comfort -= 18.0 * min(rel_dist, 2.0)

    if not within_core:
        outside_total = mins_before_work + mins_after_work
        comfort -= 35.0 + 0.6 * outside_total

    if start_min < EARLY_MORNING_MIN:
        comfort -= 10.0 + 0.25 * (EARLY_MORNING_MIN - start_min)
    if end_min > LATE_EVENING_MIN:
        comfort -= 10.0 + 0.25 * (end_min - LATE_EVENING_MIN)

    if is_weekend:
        comfort -= 45.0

    # Small buffer bonus when clear of adjacent busy blocks by >= 15 min
    buffer_before_ok = (min_gap_before is None) or (min_gap_before >= 15)
    buffer_after_ok = (min_gap_after is None) or (min_gap_after >= 15)
    if (not has_busy_clash) and buffer_before_ok and buffer_after_ok and (min_gap_before is not None or min_gap_after is not None):
        comfort += 6.0

    comfort = max(-100.0, min(106.0, comfort))

    flags: List[str] = []
    if is_early and not has_busy_clash and not outside_flex:
        if mins_before_work > 0:
            flags.append(f"Before work start ({mins_before_work}m early)")
        else:
            flags.append("Early morning (<08:30)")
    if is_late and not has_busy_clash and not outside_flex:
        if mins_after_work > 0:
            flags.append(f"After work end ({mins_after_work}m late)")
        else:
            flags.append("Late evening (>18:30)")
    if is_weekend:
        flags.append(f"Weekend ({l_start.strftime('%a')})")
    if crosses_dst:
        flags.append(f"Crosses DST shift ({fmt_offset(start_off)} to {fmt_offset(end_off)})")

    return {
        "participantId": p.id,
        "name": p.name,
        "timezone": p.tz_name,
        "localDate": l_start.strftime("%Y-%m-%d"),
        "localEndDate": l_end.strftime("%Y-%m-%d"),
        "localDayName": l_start.strftime("%a"),
        "localStart": l_start.strftime("%H:%M"),
        "localEnd": l_end.strftime("%H:%M"),
        "tzAbbr": l_start.tzname() or fmt_offset(start_off),
        "utcOffsetMinutes": start_off,
        "utcOffset": fmt_offset(start_off),
        "dayOffsetFromUtc": (l_start.date() - epoch_min_to_utc(utc_start).date()).days,
        "status": status,
        "statusLabel": status_label,
        "isAvailable": is_available,
        "isCore": within_core and (not has_busy_clash) and (not is_weekend),
        "isEarly": is_early and (not has_busy_clash) and (not outside_flex),
        "isLate": is_late and (not has_busy_clash) and (not outside_flex),
        "isWeekend": is_weekend,
        "crossesDst": crosses_dst,
        "clashReason": clash_reason,
        "clashingBusy": clashing_busy,
        "minsBeforeWork": mins_before_work,
        "minsAfterWork": mins_after_work,
        "comfortScore": round(comfort, 2),
        "flags": flags,
        "workHours": f"{fmt_hm(ws)}–{fmt_hm(we % 1440)}",
    }


def build_reasons(
    entries: List[Dict[str, Any]],
    total_participants: int,
    available_count: int,
    is_fallback: bool,
    fairness_spread: float,
) -> Tuple[List[str], List[str]]:
    reasons: List[str] = []
    warnings: List[str] = []

    core_count = sum(1 for e in entries if e["isCore"])
    weekend_count = sum(1 for e in entries if e["isWeekend"])
    early_people = [e for e in entries if e["isEarly"]]
    late_people = [e for e in entries if e["isLate"]]
    clashes = [e for e in entries if not e["isAvailable"]]
    dst_crossers = [e for e in entries if e["crossesDst"]]

    if not is_fallback:
        if core_count == total_participants:
            reasons.append(f"All {total_participants} participants are free inside their core weekday working hours.")
        else:
            reasons.append(
                f"All {total_participants} participants are free ({core_count} in core hours, "
                f"{total_participants - core_count} using flex or weekend hours)."
            )
    else:
        reasons.append(
            f"Best available overlap: {available_count} of {total_participants} participants can attend without a clash."
        )
        for c in clashes:
            warnings.append(f"Clash for {c['name']} ({c['localStart']}–{c['localEnd']} {c['tzAbbr']}): {c['clashReason']}")

    # Midday / fairness balance
    avail_entries = [e for e in entries if e["isAvailable"]]
    if avail_entries:
        avg_comfort = sum(e["comfortScore"] for e in avail_entries) / len(avail_entries)
        if avg_comfort >= 86:
            reasons.append("Balanced near the middle of participants' working windows.")
        if fairness_spread <= 18 and len(avail_entries) >= 2:
            reasons.append("Evenly fair across time zones with minimal strain difference between attendees.")

    if not early_people and not late_people and weekend_count == 0 and not is_fallback:
        reasons.append("No early-morning or late-evening hours required for anyone.")

    if early_people:
        names = ", ".join(f"{e['name']} ({e['localStart']} {e['tzAbbr']})" for e in early_people)
        warnings.append(f"Early hour: {names}")
    if late_people:
        names = ", ".join(f"{e['name']} ({e['localEnd']} {e['tzAbbr']})" for e in late_people)
        warnings.append(f"Late hour: {names}")
    if weekend_count > 0:
        w_names = ", ".join(f"{e['name']} ({e['localDayName']})" for e in entries if e["isWeekend"])
        warnings.append(f"Weekend local date for {w_names}")
    for d in dst_crossers:
        warnings.append(f"DST transition occurs during this slot for {d['name']} ({d['timezone']}).")

    return reasons, warnings


def score_candidate(
    entries: List[Dict[str, Any]],
    total_participants: int,
    day_index: int,
) -> Dict[str, Any]:
    available_count = sum(1 for e in entries if e["isAvailable"])
    core_count = sum(1 for e in entries if e["isCore"])
    weekend_count = sum(1 for e in entries if e["isWeekend"])
    early_late_count = sum(1 for e in entries if e["isEarly"] or e["isLate"])

    avail_comforts = [e["comfortScore"] for e in entries if e["isAvailable"]]
    if avail_comforts:
        avg_comfort = sum(avail_comforts) / len(avail_comforts)
        fairness_spread = max(avail_comforts) - min(avail_comforts)
    else:
        avg_comfort = -100.0
        fairness_spread = 0.0

    # Primary tier ensures: full availability > partial availability;
    # within same availability, core weekday hours dominate stretched hours.
    score = (
        available_count * 1000.0
        + core_count * 80.0
        - weekend_count * 250.0
        + avg_comfort
        - 0.25 * fairness_spread
        - 0.4 * day_index
    )

    return {
        "score": round(score, 2),
        "availableCount": available_count,
        "coreCount": core_count,
        "earlyLateCount": early_late_count,
        "fairnessSpread": round(fairness_spread, 2),
        "avgComfort": round(avg_comfort, 2),
        "isFallback": available_count < total_participants,
    }


def select_diverse_top(
    candidates: List[Dict[str, Any]],
    limit: int,
    min_gap_minutes: int,
) -> List[Dict[str, Any]]:
    selected: List[Dict[str, Any]] = []
    used_indices: set[int] = set()

    # Pass 1: respect minimum gap between suggestions (prefer distinct days when scores close)
    for idx, cand in enumerate(candidates):
        if len(selected) >= limit:
            break
        u = cand["utcStartEpochMin"]
        if all(abs(u - s["utcStartEpochMin"]) >= min_gap_minutes for s in selected):
            selected.append(cand)
            used_indices.add(idx)

    # Pass 2: if fewer than `limit` found, fill with highest remaining non-identical slots
    if len(selected) < limit:
        for idx, cand in enumerate(candidates):
            if len(selected) >= limit:
                break
            if idx not in used_indices:
                selected.append(cand)
                used_indices.add(idx)

    return selected


def schedule(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_participants = payload.get("participants", [])
    duration = int(payload.get("meetingDurationMinutes", 60))
    step = int(payload.get("stepMinutes", 30))
    flex = int(payload.get("flexMinutes", 60))
    start_date_s = str(payload.get("startDate", "2026-05-11"))
    end_date_s = str(payload.get("endDate", start_date_s))
    include_timeline = bool(payload.get("includeTimeline", True))
    max_suggestions = int(payload.get("maxSuggestions", 3))

    if duration < 15:
        duration = 15
    if step < 15:
        step = 15
    if flex < 0:
        flex = 0

    start_d = parse_date(start_date_s)
    end_d = parse_date(end_date_s)
    if end_d < start_d:
        raise ValueError("End date must be on or after start date.")
    if (end_d - start_d).days > 14:
        raise ValueError("Date range cannot exceed 14 days.")

    if not raw_participants:
        return {
            "engine": "python",
            "hasFullOverlap": False,
            "totalParticipants": 0,
            "suggestions": [],
            "fallbackSuggestions": [],
            "dstTransitions": [],
            "dstAdjustments": [],
            "timeline": [],
            "evaluatedSlots": 0,
            "fullOverlapSlots": 0,
        }

    prepared: List[PreparedParticipant] = []
    dst_adjustments: List[str] = []

    for rp in raw_participants:
        tz_name = str(rp["timezone"])
        try:
            tz = ZoneInfo(tz_name)
        except Exception as exc:
            raise ValueError(f"Unknown IANA time zone: {tz_name}") from exc

        ws = parse_hm(str(rp.get("workStart", "09:00")))
        we = parse_hm(str(rp.get("workEnd", "17:00")))
        busy_list: List[BusyInterval] = []
        for bs in rp.get("busySlots", []):
            bd = parse_date(str(bs["date"]))
            b_start_m = parse_hm(str(bs["start"]))
            b_end_m = parse_hm(str(bs["end"]))
            if b_end_m <= b_start_m:
                b_end_m += 1440
            u_s, note_s = local_to_utc_safe(bd, b_start_m, tz)
            u_e, note_e = local_to_utc_safe(bd, b_end_m, tz)
            if note_s:
                dst_adjustments.append(f"{rp['name']}: {note_s}")
            if note_e:
                dst_adjustments.append(f"{rp['name']}: {note_e}")
            busy_list.append(BusyInterval(
                utc_start=u_s,
                utc_end=u_e,
                title=str(bs.get("title", "Busy")),
                local_date=str(bs["date"]),
                local_start=str(bs["start"]),
                local_end=str(bs["end"]),
            ))

        prepared.append(PreparedParticipant(
            id=str(rp["id"]),
            name=str(rp["name"]),
            tz_name=tz_name,
            tz=tz,
            work_start_min=ws,
            work_end_min=we,
            busy=busy_list,
        ))

    # Build monotonic UTC window covering the date range across all participants
    # (UTC-14 to UTC+14 margin so no local morning/evening is clipped)
    range_start_utc_dt = datetime.combine(start_d, time(0, 0), tzinfo=timezone.utc) - timedelta(hours=14)
    range_end_utc_dt = datetime.combine(end_d + timedelta(days=1), time(0, 0), tzinfo=timezone.utc) + timedelta(hours=14)
    range_utc_start = dt_to_epoch_min(range_start_utc_dt)
    range_utc_end = dt_to_epoch_min(range_end_utc_dt)

    # Align start to `step`
    rem = range_utc_start % step
    if rem != 0:
        range_utc_start += (step - rem)

    dst_transitions = detect_dst_transitions(prepared, range_utc_start, range_utc_end)

    full_candidates: List[Dict[str, Any]] = []
    partial_candidates: List[Dict[str, Any]] = []
    timeline: List[Dict[str, Any]] = []
    evaluated_slots = 0

    total_p = len(prepared)
    t = range_utc_start
    while t + duration <= range_utc_end:
        t_end = t + duration
        entries: List[Dict[str, Any]] = []
        any_in_date_range = False
        first_day_idx: Optional[int] = None

        for p in prepared:
            e = evaluate_participant(p, t, t_end, flex)
            entries.append(e)
            ed = parse_date(e["localDate"])
            if start_d <= ed <= end_d:
                any_in_date_range = True
                idx = (ed - start_d).days
                if first_day_idx is None or idx < first_day_idx:
                    first_day_idx = idx

        if any_in_date_range:
            evaluated_slots += 1
            day_idx = first_day_idx if first_day_idx is not None else 0
            metrics = score_candidate(entries, total_p, day_idx)
            reasons, warnings = build_reasons(
                entries,
                total_p,
                metrics["availableCount"],
                metrics["isFallback"],
                metrics["fairnessSpread"],
            )

            utc_s_dt = epoch_min_to_utc(t)
            utc_e_dt = epoch_min_to_utc(t_end)
            cand_obj = {
                "utcStart": utc_s_dt.isoformat().replace("+00:00", "Z"),
                "utcEnd": utc_e_dt.isoformat().replace("+00:00", "Z"),
                "utcStartEpochMin": t,
                "utcEndEpochMin": t_end,
                "durationMinutes": duration,
                "score": metrics["score"],
                "availableCount": metrics["availableCount"],
                "totalParticipants": total_p,
                "coreCount": metrics["coreCount"],
                "earlyLateCount": metrics["earlyLateCount"],
                "fairnessSpread": metrics["fairnessSpread"],
                "avgComfort": metrics["avgComfort"],
                "isFallback": metrics["isFallback"],
                "reasons": reasons,
                "warnings": warnings,
                "participants": entries,
            }

            if metrics["availableCount"] == total_p:
                full_candidates.append(cand_obj)
            else:
                partial_candidates.append(cand_obj)

            if include_timeline:
                timeline.append({
                    "utcStart": cand_obj["utcStart"],
                    "utcEnd": cand_obj["utcEnd"],
                    "availableCount": metrics["availableCount"],
                    "coreCount": metrics["coreCount"],
                    "totalParticipants": total_p,
                    "score": metrics["score"],
                    "statuses": [
                        {
                            "participantId": e["participantId"],
                            "status": e["status"],
                            "localDate": e["localDate"],
                            "localStart": e["localStart"],
                            "localEnd": e["localEnd"],
                            "tzAbbr": e["tzAbbr"],
                            "clashReason": e["clashReason"],
                            "crossesDst": e["crossesDst"],
                        }
                        for e in entries
                    ],
                })

        t += step

    # Sort deterministically: score DESC, then earlier UTC time ASC
    sort_key = lambda c: (-c["score"], c["utcStartEpochMin"])
    full_candidates.sort(key=sort_key)
    partial_candidates.sort(key=sort_key)

    min_gap = max(duration, 60)
    has_full_overlap = len(full_candidates) > 0
    if has_full_overlap:
        chosen = select_diverse_top(full_candidates, max_suggestions, min_gap)
        fallback = []
    else:
        chosen = []
        fallback = select_diverse_top(partial_candidates, max_suggestions, min_gap)

    # Remove internal epoch fields? Keep them minimal or clean
    for lst in (chosen, fallback):
        for i, item in enumerate(lst):
            item["rank"] = i + 1
            item.pop("utcStartEpochMin", None)
            item.pop("utcEndEpochMin", None)

    return {
        "engine": "python",
        "engineVersion": f"Python {sys.version.split()[0]}",
        "hasFullOverlap": has_full_overlap,
        "totalParticipants": total_p,
        "durationMinutes": duration,
        "stepMinutes": step,
        "flexMinutes": flex,
        "startDate": start_date_s,
        "endDate": end_date_s,
        "evaluatedSlots": evaluated_slots,
        "fullOverlapSlots": len(full_candidates),
        "suggestions": chosen,
        "fallbackSuggestions": fallback,
        "dstTransitions": dst_transitions,
        "dstAdjustments": dst_adjustments,
        "timeline": timeline,
    }


def main() -> int:
    try:
        raw = sys.stdin.read()
        payload = json.loads(raw) if raw.strip() else {}
        result = schedule(payload)
        sys.stdout.write(json.dumps(result))
        return 0
    except Exception as exc:
        sys.stderr.write(json.dumps({"error": str(exc)}))
        return 1


if __name__ == "__main__":
    raise SystemExit(main())

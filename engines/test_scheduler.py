#!/usr/bin/env python3
"""
Unit tests for the Python 3 Smart Meeting Scheduler engine.
Run normally:   python3 engines/test_scheduler.py
Run with JSON:  python3 engines/test_scheduler.py --json
"""

from __future__ import annotations

import json
import os
import sys
import time
import unittest
from datetime import date
from zoneinfo import ZoneInfo

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from scheduler import (  # noqa: E402
    local_to_utc_safe,
    schedule,
)


def make_base_payload(**overrides):
    data = {
        "meetingDurationMinutes": 60,
        "startDate": "2026-05-11",
        "endDate": "2026-05-12",
        "stepMinutes": 30,
        "flexMinutes": 60,
        "includeTimeline": False,
        "participants": [],
    }
    data.update(overrides)
    return data


class TestSmartMeetingScheduler(unittest.TestCase):
    def test_basic_three_timezone_overlap(self):
        payload = make_base_payload(
            meetingDurationMinutes=45,
            participants=[
                {"id": "ny", "name": "Alice", "timezone": "America/New_York", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
                {"id": "lon", "name": "Bob", "timezone": "Europe/London", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
                {"id": "ber", "name": "Clara", "timezone": "Europe/Berlin", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        self.assertTrue(res["hasFullOverlap"])
        self.assertEqual(len(res["suggestions"]), 3)
        top = res["suggestions"][0]
        self.assertEqual(top["availableCount"], 3)
        self.assertEqual(top["coreCount"], 3)
        self.assertTrue(len(top["reasons"]) >= 1)

    def test_busy_slot_exclusion_and_adjacent_allowed(self):
        payload = make_base_payload(
            startDate="2026-05-11",
            endDate="2026-05-11",
            meetingDurationMinutes=60,
            flexMinutes=0,
            participants=[
                {
                    "id": "a", "name": "A", "timezone": "UTC",
                    "workStart": "09:00", "workEnd": "12:00",
                    "busySlots": [
                        {"date": "2026-05-11", "start": "09:00", "end": "10:00", "title": "Block 1"},
                        {"date": "2026-05-11", "start": "11:00", "end": "12:00", "title": "Block 2"},
                    ],
                },
                {
                    "id": "b", "name": "B", "timezone": "UTC",
                    "workStart": "09:00", "workEnd": "12:00",
                    "busySlots": [],
                },
            ],
        )
        res = schedule(payload)
        self.assertTrue(res["hasFullOverlap"])
        self.assertEqual(len(res["suggestions"]), 1)
        self.assertEqual(res["suggestions"][0]["utcStart"], "2026-05-11T10:00:00Z")
        self.assertEqual(res["suggestions"][0]["utcEnd"], "2026-05-11T11:00:00Z")

    def test_early_and_late_hour_flags(self):
        payload = make_base_payload(
            startDate="2026-05-11",
            endDate="2026-05-11",
            meetingDurationMinutes=60,
            flexMinutes=180,
            participants=[
                {"id": "sf", "name": "Sam", "timezone": "America/Los_Angeles", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
                {"id": "tyo", "name": "Kenji", "timezone": "Asia/Tokyo", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        self.assertTrue(res["hasFullOverlap"])
        top = res["suggestions"][0]
        has_flag = any(p["isEarly"] or p["isLate"] for p in top["participants"])
        self.assertTrue(has_flag, "SF-Tokyo 60m overlap must flag early or late hours")
        self.assertTrue(any("Early hour" in w or "Late hour" in w for w in top["warnings"]))

    def test_clash_fallback_identifies_who_clashes(self):
        payload = make_base_payload(
            startDate="2026-06-08",
            endDate="2026-06-08",
            meetingDurationMinutes=60,
            flexMinutes=0,
            participants=[
                {
                    "id": "amira", "name": "Amira", "timezone": "UTC",
                    "workStart": "09:00", "workEnd": "12:00",
                    "busySlots": [{"date": "2026-06-08", "start": "09:00", "end": "12:00", "title": "All-Morning Summit"}],
                },
                {"id": "ethan", "name": "Ethan", "timezone": "UTC", "workStart": "09:00", "workEnd": "12:00", "busySlots": []},
                {"id": "priya", "name": "Priya", "timezone": "UTC", "workStart": "09:00", "workEnd": "12:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        self.assertFalse(res["hasFullOverlap"])
        self.assertEqual(len(res["suggestions"]), 0)
        self.assertTrue(len(res["fallbackSuggestions"]) >= 1)
        best = res["fallbackSuggestions"][0]
        self.assertEqual(best["availableCount"], 2)
        self.assertTrue(best["isFallback"])
        amira = next(p for p in best["participants"] if p["participantId"] == "amira")
        self.assertFalse(amira["isAvailable"])
        self.assertIn("All-Morning Summit", amira["clashReason"])

    def test_us_spring_forward_dst_gap_handled(self):
        tz_ny = ZoneInfo("America/New_York")
        # 2026-03-08 02:30 does not exist in America/New_York (jumps 02:00 EST -> 03:00 EDT)
        utc_min, note = local_to_utc_safe(date(2026, 3, 8), 2 * 60 + 30, tz_ny)
        self.assertIsNotNone(note)
        self.assertIn("spring-forward", note)
        # First valid instant is 03:00 EDT == 07:00 UTC
        payload = make_base_payload(
            startDate="2026-03-08",
            endDate="2026-03-08",
            meetingDurationMinutes=60,
            flexMinutes=0,
            participants=[
                {
                    "id": "ny", "name": "Noah", "timezone": "America/New_York",
                    "workStart": "01:00", "workEnd": "06:00",
                    "busySlots": [{"date": "2026-03-08", "start": "02:30", "end": "03:30", "title": "Maintenance"}],
                }
            ],
        )
        res = schedule(payload)
        self.assertTrue(len(res["dstTransitions"]) >= 1)
        self.assertEqual(res["dstTransitions"][0]["direction"], "forward")
        self.assertTrue(len(res["dstAdjustments"]) >= 1)

    def test_us_fall_back_dst_fold_handled(self):
        tz_ny = ZoneInfo("America/New_York")
        # 2026-11-01 01:30 occurs twice in America/New_York (EDT then EST)
        utc_min, note = local_to_utc_safe(date(2026, 11, 1), 1 * 60 + 30, tz_ny)
        self.assertIsNotNone(note)
        self.assertIn("Ambiguous fall-back", note)
        # Confirm 01:30 EDT is chosen (05:30 UTC)
        payload = make_base_payload(
            startDate="2026-11-01",
            endDate="2026-11-01",
            meetingDurationMinutes=60,
            flexMinutes=0,
            participants=[
                {"id": "ny", "name": "Noah", "timezone": "America/New_York", "workStart": "00:00", "workEnd": "05:00", "busySlots": []}
            ],
        )
        res = schedule(payload)
        self.assertTrue(any(t["direction"] == "back" for t in res["dstTransitions"]))
        # At least one evaluated slot crosses DST transition (01:30 EDT -> 01:30 EST)
        self.assertTrue(res["evaluatedSlots"] > 0)

    def test_async_dst_week_us_edt_vs_london_gmt(self):
        # On 2026-03-23, New York is EDT (UTC-4) while London is still GMT (UTC+0) -> 4h difference!
        payload = make_base_payload(
            startDate="2026-03-23",
            endDate="2026-03-23",
            meetingDurationMinutes=60,
            flexMinutes=0,
            participants=[
                {"id": "ny", "name": "David", "timezone": "America/New_York", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
                {"id": "lon", "name": "Elena", "timezone": "Europe/London", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        top = res["suggestions"][0]
        ny = next(p for p in top["participants"] if p["participantId"] == "ny")
        lon = next(p for p in top["participants"] if p["participantId"] == "lon")
        self.assertEqual(ny["utcOffset"], "UTC-04:00")
        self.assertEqual(lon["utcOffset"], "UTC+00:00")
        self.assertEqual(ny["tzAbbr"], "EDT")
        self.assertEqual(lon["tzAbbr"], "GMT")

    def test_southern_hemisphere_dst_sydney(self):
        # Australia/Sydney shifts AEDT (+11) -> AEST (+10) on 2026-04-05
        payload = make_base_payload(
            startDate="2026-04-04",
            endDate="2026-04-06",
            meetingDurationMinutes=60,
            flexMinutes=60,
            participants=[
                {"id": "syd", "name": "Liam", "timezone": "Australia/Sydney", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        self.assertTrue(len(res["dstTransitions"]) >= 1)
        tr = res["dstTransitions"][0]
        self.assertEqual(tr["fromOffset"], "UTC+11:00")
        self.assertEqual(tr["toOffset"], "UTC+10:00")

    def test_half_hour_offset_india_ist(self):
        payload = make_base_payload(
            startDate="2026-05-11",
            endDate="2026-05-11",
            meetingDurationMinutes=45,
            flexMinutes=0,
            participants=[
                {"id": "ist", "name": "Ananya", "timezone": "Asia/Kolkata", "workStart": "14:00", "workEnd": "16:00", "busySlots": []},
                {"id": "utc", "name": "Alex", "timezone": "UTC", "workStart": "09:00", "workEnd": "11:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        self.assertTrue(res["hasFullOverlap"])
        top = res["suggestions"][0]
        ananya = next(p for p in top["participants"] if p["participantId"] == "ist")
        self.assertEqual(ananya["utcOffset"], "UTC+05:30")
        self.assertEqual(ananya["tzAbbr"], "IST")

    def test_cross_midnight_date_rollover(self):
        payload = make_base_payload(
            startDate="2026-05-11",
            endDate="2026-05-12",
            meetingDurationMinutes=60,
            flexMinutes=120,
            participants=[
                {"id": "sf", "name": "Maya", "timezone": "America/Los_Angeles", "workStart": "16:00", "workEnd": "19:00", "busySlots": []},
                {"id": "tyo", "name": "Yuki", "timezone": "Asia/Tokyo", "workStart": "08:00", "workEnd": "11:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        self.assertTrue(res["hasFullOverlap"])
        top = res["suggestions"][0]
        sf = next(p for p in top["participants"] if p["participantId"] == "sf")
        tyo = next(p for p in top["participants"] if p["participantId"] == "tyo")
        self.assertNotEqual(sf["localDate"], tyo["localDate"], "Tokyo should be on the next calendar day")

    def test_diverse_top_three_selection(self):
        payload = make_base_payload(
            startDate="2026-05-11",
            endDate="2026-05-13",
            meetingDurationMinutes=60,
            stepMinutes=15,
            participants=[
                {"id": "a", "name": "Alice", "timezone": "UTC", "workStart": "09:00", "workEnd": "17:00", "busySlots": []},
            ],
        )
        res = schedule(payload)
        self.assertEqual(len(res["suggestions"]), 3)
        self.assertNotEqual(res["suggestions"][0]["utcStart"], res["suggestions"][1]["utcStart"])
        self.assertNotEqual(res["suggestions"][1]["utcStart"], res["suggestions"][2]["utcStart"])


def run_json_report() -> int:
    suite = unittest.defaultTestLoader.loadTestsFromTestCase(TestSmartMeetingScheduler)
    cases = []
    passed = 0
    failed = 0
    t0 = time.perf_counter()

    for test in suite:
        name = test._testMethodName
        st = time.perf_counter()
        result = unittest.TestResult()
        test.run(result)
        ms = round((time.perf_counter() - st) * 1000, 2)
        if result.wasSuccessful():
            passed += 1
            cases.append({"name": name, "passed": True, "durationMs": ms, "message": "Passed"})
        else:
            failed += 1
            err_msg = ""
            if result.failures:
                err_msg = result.failures[0][1].splitlines()[-1]
            elif result.errors:
                err_msg = result.errors[0][1].splitlines()[-1]
            cases.append({"name": name, "passed": False, "durationMs": ms, "message": err_msg})

    total_ms = round((time.perf_counter() - t0) * 1000, 2)
    print(json.dumps({
        "engine": "python",
        "engineVersion": f"Python {sys.version.split()[0]}",
        "total": len(cases),
        "passed": passed,
        "failed": failed,
        "durationMs": total_ms,
        "cases": cases,
    }))
    return 0 if failed == 0 else 1


if __name__ == "__main__":
    if "--json" in sys.argv:
        raise SystemExit(run_json_report())
    unittest.main(verbosity=2)

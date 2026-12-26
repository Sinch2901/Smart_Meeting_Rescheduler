// Unit test suite for the C++20 Smart Meeting Scheduler engine.
// Compile: g++ -std=c++20 -O2 -DSMS_AS_LIBRARY engines/test_scheduler.cpp -o engines/test_scheduler_bin
// Run:     ./engines/test_scheduler_bin --json

#define SMS_AS_LIBRARY
#include "scheduler.cpp"

#include <chrono>
#include <functional>
#include <iostream>
#include <sstream>
#include <string>
#include <vector>

using sms::Json;
using sms::JsonParser;
using sms::TimeZone;
using sms::local_to_utc_safe;
using sms::run_scheduler;

static void check(bool cond, const std::string& msg) {
    if (!cond) throw std::runtime_error("Assertion failed: " + msg);
}

static Json run_json(const std::string& payload_str) {
    Json req = JsonParser(payload_str).parse();
    std::string out = run_scheduler(req);
    return JsonParser(out).parse();
}

static const Json& find_participant(const Json& cand, const std::string& id) {
    for (const auto& p : cand.get("participants").arr) {
        if (p.get("participantId").str() == id) return p;
    }
    throw std::runtime_error("Participant not found: " + id);
}

int main(int argc, char** argv) {
    bool json_mode = (argc > 1 && std::string(argv[1]) == "--json");

    struct TestCase {
        std::string name;
        std::function<void()> fn;
    };

    std::vector<TestCase> tests = {
        {"test_basic_three_timezone_overlap", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 45,
                "startDate": "2026-05-11",
                "endDate": "2026-05-12",
                "stepMinutes": 30,
                "flexMinutes": 60,
                "includeTimeline": false,
                "participants": [
                    {"id":"ny","name":"Alice","timezone":"America/New_York","workStart":"09:00","workEnd":"17:00","busySlots":[]},
                    {"id":"lon","name":"Bob","timezone":"Europe/London","workStart":"09:00","workEnd":"17:00","busySlots":[]},
                    {"id":"ber","name":"Clara","timezone":"Europe/Berlin","workStart":"09:00","workEnd":"17:00","busySlots":[]}
                ]
            })");
            check(res.get("hasFullOverlap").as_bool(), "expected full overlap");
            check(res.get("suggestions").arr.size() == 3, "expected 3 suggestions");
            check(res.get("suggestions").arr[0].get("coreCount").as_int() == 3, "expected 3 in core hours");
        }},
        {"test_busy_slot_exclusion_and_adjacent_allowed", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-05-11",
                "endDate": "2026-05-11",
                "stepMinutes": 30,
                "flexMinutes": 0,
                "includeTimeline": false,
                "participants": [
                    {"id":"a","name":"A","timezone":"UTC","workStart":"09:00","workEnd":"12:00","busySlots":[
                        {"date":"2026-05-11","start":"09:00","end":"10:00","title":"Block 1"},
                        {"date":"2026-05-11","start":"11:00","end":"12:00","title":"Block 2"}
                    ]},
                    {"id":"b","name":"B","timezone":"UTC","workStart":"09:00","workEnd":"12:00","busySlots":[]}
                ]
            })");
            check(res.get("hasFullOverlap").as_bool(), "expected overlap");
            check(res.get("suggestions").arr.size() == 1, "expected exactly 1 slot");
            check(res.get("suggestions").arr[0].get("utcStart").str() == "2026-05-11T10:00:00Z", "expected 10:00Z");
        }},
        {"test_early_and_late_hour_flags", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-05-11",
                "endDate": "2026-05-11",
                "stepMinutes": 30,
                "flexMinutes": 180,
                "includeTimeline": false,
                "participants": [
                    {"id":"sf","name":"Sam","timezone":"America/Los_Angeles","workStart":"09:00","workEnd":"17:00","busySlots":[]},
                    {"id":"tyo","name":"Kenji","timezone":"Asia/Tokyo","workStart":"09:00","workEnd":"17:00","busySlots":[]}
                ]
            })");
            check(res.get("hasFullOverlap").as_bool(), "expected overlap with flex");
            const auto& top = res.get("suggestions").arr[0];
            bool flagged = false;
            for (const auto& p : top.get("participants").arr) {
                if (p.get("isEarly").as_bool() || p.get("isLate").as_bool()) flagged = true;
            }
            check(flagged, "expected early or late flag");
        }},
        {"test_clash_fallback_identifies_who_clashes", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-06-08",
                "endDate": "2026-06-08",
                "stepMinutes": 30,
                "flexMinutes": 0,
                "includeTimeline": false,
                "participants": [
                    {"id":"amira","name":"Amira","timezone":"UTC","workStart":"09:00","workEnd":"12:00","busySlots":[
                        {"date":"2026-06-08","start":"09:00","end":"12:00","title":"All-Morning Summit"}
                    ]},
                    {"id":"ethan","name":"Ethan","timezone":"UTC","workStart":"09:00","workEnd":"12:00","busySlots":[]},
                    {"id":"priya","name":"Priya","timezone":"UTC","workStart":"09:00","workEnd":"12:00","busySlots":[]}
                ]
            })");
            check(!res.get("hasFullOverlap").as_bool(), "expected no full overlap");
            check(!res.get("fallbackSuggestions").arr.empty(), "expected fallback suggestions");
            const auto& best = res.get("fallbackSuggestions").arr[0];
            check(best.get("availableCount").as_int() == 2, "expected 2 available");
            const auto& amira = find_participant(best, "amira");
            check(!amira.get("isAvailable").as_bool(), "Amira should clash");
            check(amira.get("clashReason").str().find("All-Morning Summit") != std::string::npos, "missing clash title");
        }},
        {"test_us_spring_forward_dst_gap_handled", []() {
            TimeZone ny = TimeZone::load("America/New_York");
            auto [utc_m, note] = local_to_utc_safe({2026, 3, 8}, 2 * 60 + 30, ny);
            (void)utc_m;
            check(note.has_value(), "expected spring-forward note");
            check(note->find("spring-forward") != std::string::npos, "note should mention spring-forward");

            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-03-08",
                "endDate": "2026-03-08",
                "stepMinutes": 30,
                "flexMinutes": 0,
                "includeTimeline": false,
                "participants": [
                    {"id":"ny","name":"Noah","timezone":"America/New_York","workStart":"01:00","workEnd":"06:00","busySlots":[
                        {"date":"2026-03-08","start":"02:30","end":"03:30","title":"Maintenance"}
                    ]}
                ]
            })");
            check(!res.get("dstTransitions").arr.empty(), "expected DST transition detected");
            check(res.get("dstTransitions").arr[0].get("direction").str() == "forward", "expected forward shift");
            check(!res.get("dstAdjustments").arr.empty(), "expected DST adjustment note");
        }},
        {"test_us_fall_back_dst_fold_handled", []() {
            TimeZone ny = TimeZone::load("America/New_York");
            auto [utc_m, note] = local_to_utc_safe({2026, 11, 1}, 1 * 60 + 30, ny);
            (void)utc_m;
            check(note.has_value(), "expected fall-back note");
            check(note->find("Ambiguous fall-back") != std::string::npos, "note should mention fall-back");

            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-11-01",
                "endDate": "2026-11-01",
                "stepMinutes": 30,
                "flexMinutes": 0,
                "includeTimeline": false,
                "participants": [
                    {"id":"ny","name":"Noah","timezone":"America/New_York","workStart":"00:00","workEnd":"05:00","busySlots":[]}
                ]
            })");
            bool has_back = false;
            for (const auto& t : res.get("dstTransitions").arr) {
                if (t.get("direction").str() == "back") has_back = true;
            }
            check(has_back, "expected backward DST transition");
        }},
        {"test_async_dst_week_us_edt_vs_london_gmt", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-03-23",
                "endDate": "2026-03-23",
                "stepMinutes": 30,
                "flexMinutes": 0,
                "includeTimeline": false,
                "participants": [
                    {"id":"ny","name":"David","timezone":"America/New_York","workStart":"09:00","workEnd":"17:00","busySlots":[]},
                    {"id":"lon","name":"Elena","timezone":"Europe/London","workStart":"09:00","workEnd":"17:00","busySlots":[]}
                ]
            })");
            const auto& top = res.get("suggestions").arr[0];
            const auto& ny = find_participant(top, "ny");
            const auto& lon = find_participant(top, "lon");
            check(ny.get("utcOffset").str() == "UTC-04:00", "expected NY UTC-04:00");
            check(lon.get("utcOffset").str() == "UTC+00:00", "expected London UTC+00:00");
            check(ny.get("tzAbbr").str() == "EDT", "expected EDT");
            check(lon.get("tzAbbr").str() == "GMT", "expected GMT");
        }},
        {"test_southern_hemisphere_dst_sydney", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-04-04",
                "endDate": "2026-04-06",
                "stepMinutes": 30,
                "flexMinutes": 60,
                "includeTimeline": false,
                "participants": [
                    {"id":"syd","name":"Liam","timezone":"Australia/Sydney","workStart":"09:00","workEnd":"17:00","busySlots":[]}
                ]
            })");
            check(!res.get("dstTransitions").arr.empty(), "expected Sydney DST transition");
            const auto& tr = res.get("dstTransitions").arr[0];
            check(tr.get("fromOffset").str() == "UTC+11:00", "expected AEDT UTC+11:00");
            check(tr.get("toOffset").str() == "UTC+10:00", "expected AEST UTC+10:00");
        }},
        {"test_half_hour_offset_india_ist", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 45,
                "startDate": "2026-05-11",
                "endDate": "2026-05-11",
                "stepMinutes": 30,
                "flexMinutes": 0,
                "includeTimeline": false,
                "participants": [
                    {"id":"ist","name":"Ananya","timezone":"Asia/Kolkata","workStart":"14:00","workEnd":"16:00","busySlots":[]},
                    {"id":"utc","name":"Alex","timezone":"UTC","workStart":"09:00","workEnd":"11:00","busySlots":[]}
                ]
            })");
            check(res.get("hasFullOverlap").as_bool(), "expected overlap");
            const auto& ananya = find_participant(res.get("suggestions").arr[0], "ist");
            check(ananya.get("utcOffset").str() == "UTC+05:30", "expected UTC+05:30");
            check(ananya.get("tzAbbr").str() == "IST", "expected IST");
        }},
        {"test_cross_midnight_date_rollover", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-05-11",
                "endDate": "2026-05-12",
                "stepMinutes": 30,
                "flexMinutes": 120,
                "includeTimeline": false,
                "participants": [
                    {"id":"sf","name":"Maya","timezone":"America/Los_Angeles","workStart":"16:00","workEnd":"19:00","busySlots":[]},
                    {"id":"tyo","name":"Yuki","timezone":"Asia/Tokyo","workStart":"08:00","workEnd":"11:00","busySlots":[]}
                ]
            })");
            check(res.get("hasFullOverlap").as_bool(), "expected overlap");
            const auto& top = res.get("suggestions").arr[0];
            check(find_participant(top, "sf").get("localDate").str() !=
                  find_participant(top, "tyo").get("localDate").str(), "expected next-day rollover");
        }},
        {"test_diverse_top_three_selection", []() {
            Json res = run_json(R"({
                "meetingDurationMinutes": 60,
                "startDate": "2026-05-11",
                "endDate": "2026-05-13",
                "stepMinutes": 15,
                "flexMinutes": 60,
                "includeTimeline": false,
                "participants": [
                    {"id":"a","name":"Alice","timezone":"UTC","workStart":"09:00","workEnd":"17:00","busySlots":[]}
                ]
            })");
            const auto& s = res.get("suggestions").arr;
            check(s.size() == 3, "expected 3 slots");
            check(s[0].get("utcStart").str() != s[1].get("utcStart").str(), "slots 1 and 2 must differ");
            check(s[1].get("utcStart").str() != s[2].get("utcStart").str(), "slots 2 and 3 must differ");
        }}
    };

    int passed = 0, failed = 0;
    auto t0 = std::chrono::steady_clock::now();
    std::ostringstream cases_ss;
    cases_ss << "[";

    for (size_t i = 0; i < tests.size(); ++i) {
        auto st = std::chrono::steady_clock::now();
        bool ok = true;
        std::string msg = "Passed";
        try {
            tests[i].fn();
            ++passed;
        } catch (const std::exception& ex) {
            ok = false;
            msg = ex.what();
            ++failed;
        }
        double ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - st).count();
        if (json_mode) {
            if (i) cases_ss << ",";
            cases_ss << "{\"name\":" << sms::json_esc(tests[i].name)
                     << ",\"passed\":" << (ok ? "true" : "false")
                     << ",\"durationMs\":" << sms::fmt_num(ms)
                     << ",\"message\":" << sms::json_esc(msg) << "}";
        } else {
            std::cout << (ok ? "[PASS] " : "[FAIL] ") << tests[i].name
                      << " (" << sms::fmt_num(ms) << " ms)"
                      << (ok ? "" : " - " + msg) << "\n";
        }
    }
    cases_ss << "]";
    double total_ms = std::chrono::duration<double, std::milli>(std::chrono::steady_clock::now() - t0).count();

    if (json_mode) {
        std::cout << "{\"engine\":\"cpp\",\"engineVersion\":\"C++20 (g++ TZif)\""
                  << ",\"total\":" << tests.size()
                  << ",\"passed\":" << passed
                  << ",\"failed\":" << failed
                  << ",\"durationMs\":" << sms::fmt_num(total_ms)
                  << ",\"cases\":" << cases_ss.str() << "}";
    } else {
        std::cout << "\nTotal: " << passed << "/" << tests.size() << " passed in "
                  << sms::fmt_num(total_ms) << " ms\n";
    }
    return failed == 0 ? 0 : 1;
}

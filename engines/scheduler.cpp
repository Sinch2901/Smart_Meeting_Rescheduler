// Deterministic Smart Meeting Scheduler engine (C++20).
// Zero external dependencies: includes a direct IANA TZif v2/v3 parser
// reading /usr/share/zoneinfo/<Zone> (with POSIX TZ rule footer support),
// a minimal JSON parser/serializer, DST gap/fold safety, exact UTC interval
// math, transparent scoring, early/late hour flags, and clash fallback.

#include <algorithm>
#include <array>
#include <cctype>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iomanip>
#include <iostream>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <stdexcept>
#include <string>
#include <unordered_map>
#include <utility>
#include <vector>

namespace sms {

constexpr int EARLY_MORNING_MIN = 8 * 60 + 30;  // 08:30
constexpr int LATE_EVENING_MIN = 18 * 60 + 30;  // 18:30

// ---------- Howard Hinnant Civil Calendar Math ----------
struct YMD {
    int y;
    int m;
    int d;
    bool operator==(const YMD& o) const { return y == o.y && m == o.m && d == o.d; }
    bool operator<(const YMD& o) const {
        if (y != o.y) return y < o.y;
        if (m != o.m) return m < o.m;
        return d < o.d;
    }
    bool operator<=(const YMD& o) const { return *this < o || *this == o; }
};

int64_t days_from_civil(int y, int m, int d) {
    y -= (m <= 2 ? 1 : 0);
    int era = (y >= 0 ? y : y - 399) / 400;
    unsigned yoe = static_cast<unsigned>(y - era * 400);
    unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return static_cast<int64_t>(era) * 146097 + static_cast<int64_t>(doe) - 719468;
}

YMD civil_from_days(int64_t z) {
    z += 719468;
    int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    unsigned doe = static_cast<unsigned>(z - era * 146097);
    unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    int y = static_cast<int>(yoe) + static_cast<int>(era) * 400;
    unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    unsigned mp = (5 * doy + 2) / 153;
    unsigned d = doy - (153 * mp + 2) / 5 + 1;
    unsigned m = mp + (mp < 10 ? 3 : -9);
    y += (m <= 2 ? 1 : 0);
    return {y, static_cast<int>(m), static_cast<int>(d)};
}

// Mon=0 .. Sun=6 (matches Python datetime.weekday())
int weekday_mon0(int64_t days_since_epoch) {
    // 1970-01-01 was Thursday (index 3 in Mon=0..Sun=6)
    int w = static_cast<int>((days_since_epoch + 3) % 7);
    if (w < 0) w += 7;
    return w;
}

const char* weekday_abbr(int mon0) {
    static const char* names[7] = {"Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"};
    return names[std::clamp(mon0, 0, 6)];
}

bool is_leap(int y) {
    return (y % 4 == 0 && y % 100 != 0) || (y % 400 == 0);
}

int days_in_month(int y, int m) {
    static const int dim[12] = {31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (m == 2 && is_leap(y)) return 29;
    return dim[m - 1];
}

std::string fmt_2(int v) {
    char buf[16];
    std::snprintf(buf, sizeof(buf), "%02d", v);
    return buf;
}

std::string fmt_ymd(const YMD& d) {
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02d", d.y, d.m, d.d);
    return buf;
}

std::string fmt_hm(int minutes) {
    int m = minutes % 1440;
    if (m < 0) m += 1440;
    return fmt_2(m / 60) + ":" + fmt_2(m % 60);
}

std::string fmt_offset(int offset_min) {
    char sign = offset_min >= 0 ? '+' : '-';
    int a = std::abs(offset_min);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "UTC%c%02d:%02d", sign, a / 60, a % 60);
    return buf;
}

std::string fmt_iso_utc(int64_t epoch_min) {
    int64_t day = epoch_min >= 0 ? epoch_min / 1440 : (epoch_min - 1439) / 1440;
    int tod = static_cast<int>(epoch_min - day * 1440);
    YMD ymd = civil_from_days(day);
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:00Z", ymd.y, ymd.m, ymd.d, tod / 60, tod % 60);
    return buf;
}

YMD parse_ymd(const std::string& s) {
    int y = 0, m = 0, d = 0;
    if (std::sscanf(s.c_str(), "%d-%d-%d", &y, &m, &d) != 3) {
        throw std::runtime_error("Invalid date: " + s);
    }
    return {y, m, d};
}

int parse_hm(const std::string& s) {
    int h = 0, m = 0;
    if (std::sscanf(s.c_str(), "%d:%d", &h, &m) != 2) {
        throw std::runtime_error("Invalid time: " + s);
    }
    return h * 60 + m;
}

// ---------- Direct IANA TZif v2/v3 Parser ----------
struct TzOffsetInfo {
    int offset_sec = 0;
    bool is_dst = false;
    std::string abbr = "UTC";
};

struct PosixRule {
    enum Type { NONE, M_RULE, J_RULE, N_RULE } type = NONE;
    int m = 1, w = 1, d = 0;  // M m.w.d (d: 0=Sun..6=Sat)
    int day = 0;
    int time_sec = 2 * 3600;
};

struct PosixTZ {
    bool valid = false;
    std::string std_abbr;
    int std_offset_sec = 0;  // UTC = local + POSIX_offset => true offset = -POSIX_offset
    bool has_dst = false;
    std::string dst_abbr;
    int dst_offset_sec = 0;
    PosixRule start_rule;
    PosixRule end_rule;
};

class TimeZone {
public:
    std::string name;

    static TimeZone load(const std::string& iana_name) {
        if (iana_name.empty() || iana_name.find("..") != std::string::npos || iana_name[0] == '/') {
            throw std::runtime_error("Invalid IANA time zone: " + iana_name);
        }
        std::string path = "/usr/share/zoneinfo/" + iana_name;
        std::ifstream f(path, std::ios::binary);
        if (!f) {
            throw std::runtime_error("Unknown IANA time zone: " + iana_name);
        }
        std::vector<uint8_t> data((std::istreambuf_iterator<char>(f)), std::istreambuf_iterator<char>());
        return parse_tzif(iana_name, data);
    }

    TzOffsetInfo info_at_utc_sec(int64_t utc_sec) const {
        if (!transitions_.empty() && utc_sec < transitions_.back()) {
            auto it = std::upper_bound(transitions_.begin(), transitions_.end(), utc_sec);
            if (it == transitions_.begin()) {
                return types_[first_type_idx_];
            }
            size_t idx = static_cast<size_t>((it - transitions_.begin()) - 1);
            return types_[trans_types_[idx]];
        }
        if (posix_.valid) {
            return eval_posix(utc_sec);
        }
        if (!trans_types_.empty()) {
            return types_[trans_types_.back()];
        }
        return types_.empty() ? TzOffsetInfo{} : types_[0];
    }

    TzOffsetInfo info_at_utc_min(int64_t utc_min) const {
        return info_at_utc_sec(utc_min * 60);
    }

private:
    std::vector<int64_t> transitions_;
    std::vector<uint8_t> trans_types_;
    std::vector<TzOffsetInfo> types_;
    size_t first_type_idx_ = 0;
    PosixTZ posix_;

    static uint32_t read_u32(const uint8_t* p) {
        return (static_cast<uint32_t>(p[0]) << 24) |
               (static_cast<uint32_t>(p[1]) << 16) |
               (static_cast<uint32_t>(p[2]) << 8) |
               static_cast<uint32_t>(p[3]);
    }
    static int32_t read_i32(const uint8_t* p) { return static_cast<int32_t>(read_u32(p)); }
    static int64_t read_i64(const uint8_t* p) {
        uint64_t v = 0;
        for (int i = 0; i < 8; ++i) v = (v << 8) | p[i];
        return static_cast<int64_t>(v);
    }

    static std::string parse_abbr_str(const std::string& s, size_t& pos) {
        if (pos < s.size() && s[pos] == '<') {
            ++pos;
            size_t start = pos;
            while (pos < s.size() && s[pos] != '>') ++pos;
            std::string out = s.substr(start, pos - start);
            if (pos < s.size()) ++pos;
            return out;
        }
        size_t start = pos;
        while (pos < s.size() && std::isalpha(static_cast<unsigned char>(s[pos]))) ++pos;
        return s.substr(start, pos - start);
    }

    static int parse_posix_offset(const std::string& s, size_t& pos) {
        int sign = 1;
        if (pos < s.size() && (s[pos] == '+' || s[pos] == '-')) {
            sign = (s[pos] == '-') ? -1 : 1;
            ++pos;
        }
        auto read_num = [&]() -> int {
            int val = 0;
            while (pos < s.size() && std::isdigit(static_cast<unsigned char>(s[pos]))) {
                val = val * 10 + (s[pos] - '0');
                ++pos;
            }
            return val;
        };
        int h = read_num();
        int m = 0, sec = 0;
        if (pos < s.size() && s[pos] == ':') { ++pos; m = read_num(); }
        if (pos < s.size() && s[pos] == ':') { ++pos; sec = read_num(); }
        // In POSIX TZ strings, positive offset is WEST of UTC (inverted vs ISO).
        return -sign * (h * 3600 + m * 60 + sec);
    }

    static PosixRule parse_rule(const std::string& s, size_t& pos) {
        PosixRule r;
        auto read_num = [&]() -> int {
            int val = 0;
            while (pos < s.size() && std::isdigit(static_cast<unsigned char>(s[pos]))) {
                val = val * 10 + (s[pos] - '0');
                ++pos;
            }
            return val;
        };
        if (pos < s.size() && s[pos] == 'M') {
            r.type = PosixRule::M_RULE;
            ++pos;
            r.m = read_num();
            if (pos < s.size() && s[pos] == '.') ++pos;
            r.w = read_num();
            if (pos < s.size() && s[pos] == '.') ++pos;
            r.d = read_num();
        } else if (pos < s.size() && s[pos] == 'J') {
            r.type = PosixRule::J_RULE;
            ++pos;
            r.day = read_num();
        } else {
            r.type = PosixRule::N_RULE;
            r.day = read_num();
        }
        if (pos < s.size() && s[pos] == '/') {
            ++pos;
            int sign = 1;
            if (pos < s.size() && (s[pos] == '+' || s[pos] == '-')) {
                sign = (s[pos] == '-') ? -1 : 1;
                ++pos;
            }
            int h = read_num(), m = 0, sec = 0;
            if (pos < s.size() && s[pos] == ':') { ++pos; m = read_num(); }
            if (pos < s.size() && s[pos] == ':') { ++pos; sec = read_num(); }
            r.time_sec = sign * (h * 3600 + m * 60 + sec);
        }
        return r;
    }

    static PosixTZ parse_posix(const std::string& s) {
        PosixTZ pz;
        if (s.empty()) return pz;
        size_t pos = 0;
        pz.std_abbr = parse_abbr_str(s, pos);
        if (pz.std_abbr.empty()) return pz;
        pz.std_offset_sec = parse_posix_offset(s, pos);
        pz.valid = true;
        if (pos >= s.size() || s[pos] == ',') {
            return pz;
        }
        pz.dst_abbr = parse_abbr_str(s, pos);
        pz.has_dst = !pz.dst_abbr.empty();
        if (pos < s.size() && s[pos] != ',') {
            pz.dst_offset_sec = parse_posix_offset(s, pos);
        } else {
            pz.dst_offset_sec = pz.std_offset_sec + 3600;
        }
        if (pos < s.size() && s[pos] == ',') {
            ++pos;
            pz.start_rule = parse_rule(s, pos);
        }
        if (pos < s.size() && s[pos] == ',') {
            ++pos;
            pz.end_rule = parse_rule(s, pos);
        }
        return pz;
    }

    static int64_t rule_to_utc_sec(int year, const PosixRule& r, int local_offset_sec) {
        int64_t day_epoch = 0;
        if (r.type == PosixRule::M_RULE) {
            int64_t first = days_from_civil(year, r.m, 1);
            // Convert weekday: POSIX d is 0=Sun..6=Sat; days_from_civil + 4 mod 7 gives 0=Sun
            int first_w = static_cast<int>((first + 4) % 7);
            if (first_w < 0) first_w += 7;
            int delta = (r.d - first_w + 7) % 7;
            int dom = 1 + delta + (r.w - 1) * 7;
            int dim = days_in_month(year, r.m);
            while (dom > dim) dom -= 7;
            day_epoch = days_from_civil(year, r.m, dom);
        } else if (r.type == PosixRule::J_RULE) {
            int jan1 = static_cast<int>(days_from_civil(year, 1, 1));
            int d = r.day;
            if (is_leap(year) && d >= 60) d += 1;
            day_epoch = jan1 + (d - 1);
        } else {
            day_epoch = days_from_civil(year, 1, 1) + r.day;
        }
        return day_epoch * 86400 + r.time_sec - local_offset_sec;
    }

    TzOffsetInfo eval_posix(int64_t utc_sec) const {
        if (!posix_.has_dst) {
            return {posix_.std_offset_sec, false, posix_.std_abbr};
        }
        int64_t day = utc_sec >= 0 ? utc_sec / 86400 : (utc_sec - 86399) / 86400;
        int year = civil_from_days(day).y;
        int64_t start_u = rule_to_utc_sec(year, posix_.start_rule, posix_.std_offset_sec);
        int64_t end_u = rule_to_utc_sec(year, posix_.end_rule, posix_.dst_offset_sec);
        bool in_dst = false;
        if (start_u < end_u) {
            in_dst = (utc_sec >= start_u && utc_sec < end_u);
        } else {
            // Southern hemisphere (e.g. Australia/Sydney)
            in_dst = (utc_sec >= start_u || utc_sec < end_u);
        }
        if (in_dst) return {posix_.dst_offset_sec, true, posix_.dst_abbr};
        return {posix_.std_offset_sec, false, posix_.std_abbr};
    }

    static TimeZone parse_tzif(const std::string& name, const std::vector<uint8_t>& buf) {
        if (buf.size() < 44 || buf[0] != 'T' || buf[1] != 'Z' || buf[2] != 'i' || buf[3] != 'f') {
            throw std::runtime_error("Invalid TZif file for " + name);
        }
        char ver = static_cast<char>(buf[4]);
        bool is_v2 = (ver == '2' || ver == '3');

        size_t off = 0;
        auto parse_block = [&](size_t start, int time_size, TimeZone& tz) -> size_t {
            if (start + 44 > buf.size()) throw std::runtime_error("Truncated TZif header");
            uint32_t tzh_ttisutcnt = read_u32(&buf[start + 20]);
            uint32_t tzh_ttisstdcnt = read_u32(&buf[start + 24]);
            uint32_t tzh_leapcnt = read_u32(&buf[start + 28]);
            uint32_t tzh_timecnt = read_u32(&buf[start + 32]);
            uint32_t tzh_typecnt = read_u32(&buf[start + 36]);
            uint32_t tzh_charcnt = read_u32(&buf[start + 40]);

            size_t p = start + 44;
            size_t trans_bytes = static_cast<size_t>(tzh_timecnt) * time_size;
            tz.transitions_.clear();
            tz.transitions_.reserve(tzh_timecnt);
            for (uint32_t i = 0; i < tzh_timecnt; ++i) {
                if (time_size == 8) tz.transitions_.push_back(read_i64(&buf[p + i * 8]));
                else tz.transitions_.push_back(read_i32(&buf[p + i * 4]));
            }
            p += trans_bytes;

            tz.trans_types_.assign(buf.begin() + p, buf.begin() + p + tzh_timecnt);
            p += tzh_timecnt;

            struct RawTT { int32_t off; uint8_t isdst; uint8_t abbr_idx; };
            std::vector<RawTT> raw_tt(tzh_typecnt);
            for (uint32_t i = 0; i < tzh_typecnt; ++i) {
                raw_tt[i].off = read_i32(&buf[p + i * 6]);
                raw_tt[i].isdst = buf[p + i * 6 + 4];
                raw_tt[i].abbr_idx = buf[p + i * 6 + 5];
            }
            p += tzh_typecnt * 6;

            std::string abbrs(reinterpret_cast<const char*>(&buf[p]), tzh_charcnt);
            p += tzh_charcnt;

            tz.types_.clear();
            tz.types_.reserve(tzh_typecnt);
            for (uint32_t i = 0; i < tzh_typecnt; ++i) {
                std::string ab;
                if (raw_tt[i].abbr_idx < abbrs.size()) {
                    ab = abbrs.c_str() + raw_tt[i].abbr_idx;
                }
                tz.types_.push_back({raw_tt[i].off, raw_tt[i].isdst != 0, ab});
            }
            tz.first_type_idx_ = 0;

            p += static_cast<size_t>(tzh_leapcnt) * (time_size + 4);
            p += tzh_ttisstdcnt;
            p += tzh_ttisutcnt;
            return p;
        };

        TimeZone tz;
        tz.name = name;
        off = parse_block(0, 4, tz);
        if (is_v2 && off + 44 <= buf.size() && buf[off] == 'T' && buf[off + 1] == 'Z' && buf[off + 2] == 'i' && buf[off + 3] == 'f') {
            off = parse_block(off, 8, tz);
            if (off < buf.size() && buf[off] == '\n') {
                size_t start = off + 1;
                size_t end = start;
                while (end < buf.size() && buf[end] != '\n') ++end;
                std::string posix_str(reinterpret_cast<const char*>(&buf[start]), end - start);
                tz.posix_ = parse_posix(posix_str);
            }
        }
        return tz;
    }
};

struct LocalDateTime {
    YMD date;
    int minute_of_day;
    int weekday;  // Mon=0..Sun=6
    int offset_min;
    std::string abbr;
};

LocalDateTime utc_min_to_local(int64_t utc_min, const TimeZone& tz) {
    auto info = tz.info_at_utc_min(utc_min);
    int off_min = info.offset_sec / 60;
    int64_t local_total = utc_min + off_min;
    int64_t day = local_total >= 0 ? local_total / 1440 : (local_total - 1439) / 1440;
    int tod = static_cast<int>(local_total - day * 1440);
    return {civil_from_days(day), tod, weekday_mon0(day), off_min, info.abbr};
}

// Converts local wall date + minutes of day into UTC epoch minutes safely,
// matching Python's DST gap/fold semantics.
std::pair<int64_t, std::optional<std::string>> local_to_utc_safe(
    const YMD& d,
    int minutes_of_day,
    const TimeZone& tz
) {
    int extra_days = minutes_of_day / 1440;
    int mod_min = minutes_of_day % 1440;
    if (mod_min < 0) { extra_days -= 1; mod_min += 1440; }
    int64_t target_day = days_from_civil(d.y, d.m, d.d) + extra_days;
    YMD target_date = civil_from_days(target_day);
    int64_t naive_min = target_day * 1440 + mod_min;

    // Collect distinct UTC candidates matching naive_min by scanning nearby offsets
    std::vector<int64_t> matches;
    std::set<int> offsets;
    for (int h = -24; h <= 24; h += 6) {
        offsets.insert(tz.info_at_utc_min(naive_min + h * 60).offset_sec / 60);
    }
    for (int off : offsets) {
        int64_t cand_u = naive_min - off;
        if (tz.info_at_utc_min(cand_u).offset_sec / 60 == off) {
            matches.push_back(cand_u);
        }
    }
    std::sort(matches.begin(), matches.end());

    if (matches.empty()) {
        // Spring-forward nonexistent local time: find first UTC minute whose local >= naive_min
        int before_off = tz.info_at_utc_min(naive_min - 120).offset_sec / 60;
        int64_t approx_u = naive_min - before_off;
        int64_t cand = approx_u;
        for (int step = -120; step <= 180; ++step) {
            int64_t tu = approx_u + step;
            int t_off = tz.info_at_utc_min(tu).offset_sec / 60;
            if (tu + t_off >= naive_min) {
                cand = tu;
                break;
            }
        }
        auto l = utc_min_to_local(cand, tz);
        std::string note = "Adjusted nonexistent local time " + fmt_ymd(target_date) + " " +
                           fmt_hm(mod_min) + " across spring-forward DST gap to " +
                           fmt_hm(l.minute_of_day) + " " + l.abbr;
        return {cand, note};
    }

    if (matches.size() > 1) {
        // Fall-back ambiguous wall time: pick earlier occurrence (fold=0)
        int64_t u0 = matches.front();
        auto l0 = utc_min_to_local(u0, tz);
        std::string note = "Ambiguous fall-back time " + fmt_ymd(target_date) + " " +
                           fmt_hm(mod_min) + " resolved to earlier occurrence (" +
                           fmt_hm(l0.minute_of_day) + " " + l0.abbr + ")";
        return {u0, note};
    }

    return {matches.front(), std::nullopt};
}

// ---------- Minimal JSON DOM Parser & Escaper ----------
struct Json {
    enum Type { NUL, BOOL, NUM, STR, ARR, OBJ } type = NUL;
    bool b = false;
    double n = 0;
    std::string s;
    std::vector<Json> arr;
    std::map<std::string, Json> obj;

    const Json& get(const std::string& k) const {
        static const Json null_val;
        auto it = obj.find(k);
        return it == obj.end() ? null_val : it->second;
    }
    bool has(const std::string& k) const { return obj.find(k) != obj.end(); }
    std::string str(const std::string& def = "") const { return type == STR ? s : def; }
    int as_int(int def = 0) const { return type == NUM ? static_cast<int>(std::llround(n)) : def; }
    bool as_bool(bool def = false) const { return type == BOOL ? b : def; }
};

class JsonParser {
public:
    explicit JsonParser(std::string in) : s_(std::move(in)) {}
    Json parse() {
        ws();
        Json v = parse_val();
        ws();
        return v;
    }
private:
    std::string s_;
    size_t p_ = 0;

    void ws() { while (p_ < s_.size() && std::isspace(static_cast<unsigned char>(s_[p_]))) ++p_; }
    char peek() const { return p_ < s_.size() ? s_[p_] : '\0'; }
    char next() { return p_ < s_.size() ? s_[p_++] : '\0'; }

    Json parse_val() {
        ws();
        char c = peek();
        if (c == '{') return parse_obj();
        if (c == '[') return parse_arr();
        if (c == '"') { Json j; j.type = Json::STR; j.s = parse_str(); return j; }
        if (c == 't' && s_.compare(p_, 4, "true") == 0) { p_ += 4; Json j; j.type = Json::BOOL; j.b = true; return j; }
        if (c == 'f' && s_.compare(p_, 5, "false") == 0) { p_ += 5; Json j; j.type = Json::BOOL; j.b = false; return j; }
        if (c == 'n' && s_.compare(p_, 4, "null") == 0) { p_ += 4; return Json{}; }
        if (c == '-' || std::isdigit(static_cast<unsigned char>(c))) return parse_num();
        throw std::runtime_error("JSON parse error at offset " + std::to_string(p_));
    }

    Json parse_obj() {
        Json j; j.type = Json::OBJ;
        next(); ws();
        if (peek() == '}') { next(); return j; }
        while (true) {
            ws();
            std::string key = parse_str();
            ws();
            if (next() != ':') throw std::runtime_error("Expected ':' in JSON object");
            j.obj[key] = parse_val();
            ws();
            char c = next();
            if (c == '}') break;
            if (c != ',') throw std::runtime_error("Expected ',' or '}' in JSON object");
        }
        return j;
    }

    Json parse_arr() {
        Json j; j.type = Json::ARR;
        next(); ws();
        if (peek() == ']') { next(); return j; }
        while (true) {
            j.arr.push_back(parse_val());
            ws();
            char c = next();
            if (c == ']') break;
            if (c != ',') throw std::runtime_error("Expected ',' or ']' in JSON array");
        }
        return j;
    }

    static void append_utf8(std::string& out, uint32_t cp) {
        if (cp <= 0x7F) out.push_back(static_cast<char>(cp));
        else if (cp <= 0x7FF) {
            out.push_back(static_cast<char>(0xC0 | (cp >> 6)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else if (cp <= 0xFFFF) {
            out.push_back(static_cast<char>(0xE0 | (cp >> 12)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        } else {
            out.push_back(static_cast<char>(0xF0 | (cp >> 18)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 12) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | ((cp >> 6) & 0x3F)));
            out.push_back(static_cast<char>(0x80 | (cp & 0x3F)));
        }
    }

    std::string parse_str() {
        if (next() != '"') throw std::runtime_error("Expected '\"' in JSON string");
        std::string out;
        while (p_ < s_.size()) {
            char c = next();
            if (c == '"') return out;
            if (c == '\\') {
                char e = next();
                if (e == '"' || e == '\\' || e == '/') out.push_back(e);
                else if (e == 'b') out.push_back('\b');
                else if (e == 'f') out.push_back('\f');
                else if (e == 'n') out.push_back('\n');
                else if (e == 'r') out.push_back('\r');
                else if (e == 't') out.push_back('\t');
                else if (e == 'u' && p_ + 4 <= s_.size()) {
                    unsigned int cp = 0;
                    std::sscanf(s_.c_str() + p_, "%4x", &cp);
                    p_ += 4;
                    append_utf8(out, cp);
                }
            } else {
                out.push_back(c);
            }
        }
        throw std::runtime_error("Unterminated JSON string");
    }

    Json parse_num() {
        size_t start = p_;
        if (peek() == '-') ++p_;
        while (std::isdigit(static_cast<unsigned char>(peek()))) ++p_;
        if (peek() == '.') { ++p_; while (std::isdigit(static_cast<unsigned char>(peek()))) ++p_; }
        if (peek() == 'e' || peek() == 'E') {
            ++p_;
            if (peek() == '+' || peek() == '-') ++p_;
            while (std::isdigit(static_cast<unsigned char>(peek()))) ++p_;
        }
        Json j; j.type = Json::NUM;
        j.n = std::stod(s_.substr(start, p_ - start));
        return j;
    }
};

std::string json_esc(const std::string& s) {
    std::string out;
    out.reserve(s.size() + 2);
    out.push_back('"');
    for (unsigned char c : s) {
        if (c == '"') out += "\\\"";
        else if (c == '\\') out += "\\\\";
        else if (c == '\b') out += "\\b";
        else if (c == '\f') out += "\\f";
        else if (c == '\n') out += "\\n";
        else if (c == '\r') out += "\\r";
        else if (c == '\t') out += "\\t";
        else if (c < 0x20) {
            char buf[8];
            std::snprintf(buf, sizeof(buf), "\\u%04x", c);
            out += buf;
        } else {
            out.push_back(static_cast<char>(c));
        }
    }
    out.push_back('"');
    return out;
}

std::string fmt_num(double v) {
    double r = std::round(v * 100.0) / 100.0;
    if (std::fabs(r - std::round(r)) < 1e-9) {
        return std::to_string(static_cast<long long>(std::llround(r)));
    }
    char buf[64];
    std::snprintf(buf, sizeof(buf), "%.2f", r);
    std::string s(buf);
    while (s.size() > 1 && s.back() == '0' && s[s.size() - 2] != '.') s.pop_back();
    return s;
}

std::string join_str(const std::vector<std::string>& v, const std::string& sep) {
    std::string out;
    for (size_t i = 0; i < v.size(); ++i) {
        if (i) out += sep;
        out += v[i];
    }
    return out;
}

// ---------- Domain Types ----------
struct BusyInterval {
    int64_t utc_start = 0;
    int64_t utc_end = 0;
    std::string title;
    std::string local_date;
    std::string local_start;
    std::string local_end;
};

struct Participant {
    std::string id;
    std::string name;
    std::string tz_name;
    TimeZone tz;
    int work_start_min = 9 * 60;
    int work_end_min = 17 * 60;
    std::vector<BusyInterval> busy;
};

struct EvalEntry {
    std::string participant_id;
    std::string name;
    std::string timezone;
    std::string local_date;
    std::string local_end_date;
    std::string local_day_name;
    std::string local_start;
    std::string local_end;
    std::string tz_abbr;
    int utc_offset_min = 0;
    std::string utc_offset;
    int day_offset_from_utc = 0;
    std::string status;
    std::string status_label;
    bool is_available = false;
    bool is_core = false;
    bool is_early = false;
    bool is_late = false;
    bool is_weekend = false;
    bool crosses_dst = false;
    std::string clash_reason;
    std::vector<std::string> clashing_busy;
    int mins_before_work = 0;
    int mins_after_work = 0;
    double comfort_score = 0.0;
    std::vector<std::string> flags;
    std::string work_hours;
};

struct Candidate {
    int64_t utc_start_min = 0;
    int64_t utc_end_min = 0;
    int duration_min = 0;
    double score = 0.0;
    int available_count = 0;
    int total_participants = 0;
    int core_count = 0;
    int early_late_count = 0;
    double fairness_spread = 0.0;
    double avg_comfort = 0.0;
    bool is_fallback = false;
    std::vector<std::string> reasons;
    std::vector<std::string> warnings;
    std::vector<EvalEntry> entries;
    int rank = 0;
};

struct DstTransition {
    std::string timezone;
    std::string utc_timestamp;
    std::string local_date;
    std::string local_time;
    int from_offset_min = 0;
    int to_offset_min = 0;
    std::string from_offset;
    std::string to_offset;
    std::string from_abbr;
    std::string to_abbr;
    int shift_min = 0;
    std::string direction;
    std::string summary;
};

std::vector<DstTransition> detect_dst_transitions(
    const std::vector<Participant>& participants,
    int64_t range_utc_start,
    int64_t range_utc_end
) {
    std::vector<DstTransition> out;
    std::set<std::string> seen;
    for (const auto& p : participants) {
        if (!seen.insert(p.tz_name).second) continue;
        auto prev = utc_min_to_local(range_utc_start, p.tz);
        int prev_off = prev.offset_min;
        std::string prev_abbr = prev.abbr;

        for (int64_t t = range_utc_start + 30; t <= range_utc_end; t += 30) {
            auto cur = utc_min_to_local(t, p.tz);
            if (cur.offset_min != prev_off) {
                int64_t lo = t - 30, hi = t;
                while (hi - lo > 1) {
                    int64_t mid = (lo + hi) / 2;
                    if (utc_min_to_local(mid, p.tz).offset_min == prev_off) lo = mid;
                    else hi = mid;
                }
                auto exact = utc_min_to_local(hi, p.tz);
                int delta = cur.offset_min - prev_off;
                std::string dir = delta > 0 ? "forward" : "back";
                std::string sign = delta > 0 ? "+" : "";
                DstTransition tr;
                tr.timezone = p.tz_name;
                tr.utc_timestamp = fmt_iso_utc(hi);
                tr.local_date = fmt_ymd(exact.date);
                tr.local_time = fmt_hm(exact.minute_of_day);
                tr.from_offset_min = prev_off;
                tr.to_offset_min = cur.offset_min;
                tr.from_offset = fmt_offset(prev_off);
                tr.to_offset = fmt_offset(cur.offset_min);
                tr.from_abbr = prev_abbr;
                tr.to_abbr = cur.abbr;
                tr.shift_min = delta;
                tr.direction = dir;
                tr.summary = p.tz_name + " shifts " + sign + std::to_string(delta) + " min (" + dir +
                             ") on " + tr.local_date + ": " +
                             (prev_abbr.empty() ? tr.from_offset : prev_abbr) + " to " +
                             (cur.abbr.empty() ? tr.to_offset : cur.abbr);
                out.push_back(tr);
                prev_off = cur.offset_min;
                prev_abbr = cur.abbr;
            }
        }
    }
    return out;
}

EvalEntry evaluate_participant(
    const Participant& p,
    int64_t utc_start,
    int64_t utc_end,
    int flex_min
) {
    auto ls = utc_min_to_local(utc_start, p.tz);
    auto le = utc_min_to_local(utc_end, p.tz);
    bool crosses_dst = (ls.offset_min != le.offset_min);

    int start_min = ls.minute_of_day;
    int64_t s_days = days_from_civil(ls.date.y, ls.date.m, ls.date.d);
    int64_t e_days = days_from_civil(le.date.y, le.date.m, le.date.d);
    int end_min = static_cast<int>((e_days - s_days) * 1440 + le.minute_of_day);

    int64_t utc_day = utc_start >= 0 ? utc_start / 1440 : (utc_start - 1439) / 1440;
    int day_off_utc = static_cast<int>(s_days - utc_day);

    bool is_weekend = ls.weekday >= 5;
    int ws = p.work_start_min;
    int we = p.work_end_min;
    if (we <= ws) we += 1440;

    std::vector<std::string> clashing_busy;
    std::optional<int64_t> min_gap_before, min_gap_after;
    for (const auto& b : p.busy) {
        if (utc_start < b.utc_end && utc_end > b.utc_start) {
            clashing_busy.push_back(b.title.empty() ? ("Busy (" + b.local_start + "-" + b.local_end + ")") : b.title);
        } else {
            if (b.utc_end <= utc_start) {
                int64_t g = utc_start - b.utc_end;
                if (!min_gap_before || g < *min_gap_before) min_gap_before = g;
            }
            if (b.utc_start >= utc_end) {
                int64_t g = b.utc_start - utc_end;
                if (!min_gap_after || g < *min_gap_after) min_gap_after = g;
            }
        }
    }

    bool has_busy = !clashing_busy.empty();
    bool within_core = (start_min >= ws) && (end_min <= we);
    bool within_flex = (start_min >= ws - flex_min) && (end_min <= we + flex_min);
    bool outside_flex = !within_flex;

    int mins_before = std::max(0, ws - start_min);
    int mins_after = std::max(0, end_min - we);

    bool is_early_raw = (start_min < ws) || (start_min < EARLY_MORNING_MIN);
    bool is_late_raw = (end_min > we) || (end_min > LATE_EVENING_MIN);

    bool is_avail = (!has_busy) && (!outside_flex);

    EvalEntry e;
    e.participant_id = p.id;
    e.name = p.name;
    e.timezone = p.tz_name;
    e.local_date = fmt_ymd(ls.date);
    e.local_end_date = fmt_ymd(le.date);
    e.local_day_name = weekday_abbr(ls.weekday);
    e.local_start = fmt_hm(ls.minute_of_day);
    e.local_end = fmt_hm(le.minute_of_day);
    e.utc_offset_min = ls.offset_min;
    e.utc_offset = fmt_offset(ls.offset_min);
    e.tz_abbr = ls.abbr.empty() ? e.utc_offset : ls.abbr;
    e.day_offset_from_utc = day_off_utc;
    e.is_available = is_avail;
    e.is_core = within_core && !has_busy && !is_weekend;
    e.is_early = is_early_raw && !has_busy && !outside_flex;
    e.is_late = is_late_raw && !has_busy && !outside_flex;
    e.is_weekend = is_weekend;
    e.crosses_dst = crosses_dst;
    e.clashing_busy = clashing_busy;
    e.mins_before_work = mins_before;
    e.mins_after_work = mins_after;
    e.work_hours = fmt_hm(ws) + "\xE2\x80\x93" + fmt_hm(we % 1440);

    if (has_busy) {
        e.status = "busy";
        e.status_label = "Busy clash";
        e.clash_reason = "Overlaps " + join_str(clashing_busy, ", ");
    } else if (outside_flex) {
        e.status = "outside";
        e.status_label = "Outside hours";
        if (start_min < ws) {
            e.clash_reason = "Starts at " + e.local_start + ", before working hours (" + e.work_hours + ")";
        } else {
            e.clash_reason = "Ends at " + e.local_end + ", after working hours (" + e.work_hours + ")";
        }
    } else if (is_weekend) {
        e.status = "weekend";
        e.status_label = "Weekend";
    } else if (!within_core) {
        if (mins_before >= mins_after) { e.status = "early"; e.status_label = "Early hour"; }
        else { e.status = "late"; e.status_label = "Late hour"; }
    } else if (is_early_raw) {
        e.status = "early"; e.status_label = "Early hour";
    } else if (is_late_raw) {
        e.status = "late"; e.status_label = "Late hour";
    } else {
        e.status = "core"; e.status_label = "Core hours";
    }

    double comfort = 100.0;
    double work_span = std::max(60, we - ws);
    double work_mid = ws + work_span / 2.0;
    double slot_mid = start_min + (end_min - start_min) / 2.0;
    double rel_dist = std::fabs(slot_mid - work_mid) / (work_span / 2.0);
    comfort -= 18.0 * std::min(rel_dist, 2.0);

    if (!within_core) comfort -= 35.0 + 0.6 * (mins_before + mins_after);
    if (start_min < EARLY_MORNING_MIN) comfort -= 10.0 + 0.25 * (EARLY_MORNING_MIN - start_min);
    if (end_min > LATE_EVENING_MIN) comfort -= 10.0 + 0.25 * (end_min - LATE_EVENING_MIN);
    if (is_weekend) comfort -= 45.0;

    bool buf_b = !min_gap_before || *min_gap_before >= 15;
    bool buf_a = !min_gap_after || *min_gap_after >= 15;
    if (!has_busy && buf_b && buf_a && (min_gap_before || min_gap_after)) comfort += 6.0;

    e.comfort_score = std::round(std::clamp(comfort, -100.0, 106.0) * 100.0) / 100.0;

    if (e.is_early) {
        if (mins_before > 0) e.flags.push_back("Before work start (" + std::to_string(mins_before) + "m early)");
        else e.flags.push_back("Early morning (<08:30)");
    }
    if (e.is_late) {
        if (mins_after > 0) e.flags.push_back("After work end (" + std::to_string(mins_after) + "m late)");
        else e.flags.push_back("Late evening (>18:30)");
    }
    if (is_weekend) e.flags.push_back("Weekend (" + e.local_day_name + ")");
    if (crosses_dst) {
        e.flags.push_back("Crosses DST shift (" + fmt_offset(ls.offset_min) + " to " + fmt_offset(le.offset_min) + ")");
    }
    return e;
}

void build_reasons(Candidate& c) {
    int core_c = 0, weekend_c = 0;
    std::vector<const EvalEntry*> early_p, late_p, clashes, dst_c, wk_p;
    double sum_comfort = 0.0;
    int avail_c = 0;

    for (const auto& e : c.entries) {
        if (e.is_core) ++core_c;
        if (e.is_weekend) { ++weekend_c; wk_p.push_back(&e); }
        if (e.is_early) early_p.push_back(&e);
        if (e.is_late) late_p.push_back(&e);
        if (!e.is_available) clashes.push_back(&e);
        else { sum_comfort += e.comfort_score; ++avail_c; }
        if (e.crosses_dst) dst_c.push_back(&e);
    }

    if (!c.is_fallback) {
        if (core_c == c.total_participants) {
            c.reasons.push_back("All " + std::to_string(c.total_participants) +
                                " participants are free inside their core weekday working hours.");
        } else {
            c.reasons.push_back("All " + std::to_string(c.total_participants) + " participants are free (" +
                                std::to_string(core_c) + " in core hours, " +
                                std::to_string(c.total_participants - core_c) + " using flex or weekend hours).");
        }
    } else {
        c.reasons.push_back("Best available overlap: " + std::to_string(c.available_count) + " of " +
                            std::to_string(c.total_participants) + " participants can attend without a clash.");
        for (const auto* cl : clashes) {
            c.warnings.push_back("Clash for " + cl->name + " (" + cl->local_start + "\xE2\x80\x93" +
                                 cl->local_end + " " + cl->tz_abbr + "): " + cl->clash_reason);
        }
    }

    if (avail_c > 0) {
        double avg_c = sum_comfort / avail_c;
        if (avg_c >= 86.0) c.reasons.push_back("Balanced near the middle of participants' working windows.");
        if (c.fairness_spread <= 18.0 && avail_c >= 2) {
            c.reasons.push_back("Evenly fair across time zones with minimal strain difference between attendees.");
        }
    }

    if (early_p.empty() && late_p.empty() && weekend_c == 0 && !c.is_fallback) {
        c.reasons.push_back("No early-morning or late-evening hours required for anyone.");
    }

    if (!early_p.empty()) {
        std::vector<std::string> names;
        for (const auto* e : early_p) names.push_back(e->name + " (" + e->local_start + " " + e->tz_abbr + ")");
        c.warnings.push_back("Early hour: " + join_str(names, ", "));
    }
    if (!late_p.empty()) {
        std::vector<std::string> names;
        for (const auto* e : late_p) names.push_back(e->name + " (" + e->local_end + " " + e->tz_abbr + ")");
        c.warnings.push_back("Late hour: " + join_str(names, ", "));
    }
    if (!wk_p.empty()) {
        std::vector<std::string> names;
        for (const auto* e : wk_p) names.push_back(e->name + " (" + e->local_day_name + ")");
        c.warnings.push_back("Weekend local date for " + join_str(names, ", "));
    }
    for (const auto* d : dst_c) {
        c.warnings.push_back("DST transition occurs during this slot for " + d->name + " (" + d->timezone + ").");
    }
}

std::vector<Candidate> select_diverse(const std::vector<Candidate>& sorted, int limit, int min_gap) {
    std::vector<Candidate> out;
    std::set<size_t> used;
    for (size_t i = 0; i < sorted.size() && static_cast<int>(out.size()) < limit; ++i) {
        bool ok = true;
        for (const auto& s : out) {
            if (std::llabs(sorted[i].utc_start_min - s.utc_start_min) < min_gap) { ok = false; break; }
        }
        if (ok) { out.push_back(sorted[i]); used.insert(i); }
    }
    for (size_t i = 0; i < sorted.size() && static_cast<int>(out.size()) < limit; ++i) {
        if (!used.count(i)) { out.push_back(sorted[i]); used.insert(i); }
    }
    for (size_t i = 0; i < out.size(); ++i) out[i].rank = static_cast<int>(i) + 1;
    return out;
}

std::string serialize_str_array(const std::vector<std::string>& v) {
    std::string out = "[";
    for (size_t i = 0; i < v.size(); ++i) {
        if (i) out += ",";
        out += json_esc(v[i]);
    }
    out += "]";
    return out;
}

std::string serialize_candidate(const Candidate& c) {
    std::ostringstream o;
    o << "{"
      << "\"rank\":" << c.rank << ","
      << "\"utcStart\":" << json_esc(fmt_iso_utc(c.utc_start_min)) << ","
      << "\"utcEnd\":" << json_esc(fmt_iso_utc(c.utc_end_min)) << ","
      << "\"durationMinutes\":" << c.duration_min << ","
      << "\"score\":" << fmt_num(c.score) << ","
      << "\"availableCount\":" << c.available_count << ","
      << "\"totalParticipants\":" << c.total_participants << ","
      << "\"coreCount\":" << c.core_count << ","
      << "\"earlyLateCount\":" << c.early_late_count << ","
      << "\"fairnessSpread\":" << fmt_num(c.fairness_spread) << ","
      << "\"avgComfort\":" << fmt_num(c.avg_comfort) << ","
      << "\"isFallback\":" << (c.is_fallback ? "true" : "false") << ","
      << "\"reasons\":" << serialize_str_array(c.reasons) << ","
      << "\"warnings\":" << serialize_str_array(c.warnings) << ","
      << "\"participants\":[";
    for (size_t i = 0; i < c.entries.size(); ++i) {
        const auto& e = c.entries[i];
        if (i) o << ",";
        o << "{"
          << "\"participantId\":" << json_esc(e.participant_id) << ","
          << "\"name\":" << json_esc(e.name) << ","
          << "\"timezone\":" << json_esc(e.timezone) << ","
          << "\"localDate\":" << json_esc(e.local_date) << ","
          << "\"localEndDate\":" << json_esc(e.local_end_date) << ","
          << "\"localDayName\":" << json_esc(e.local_day_name) << ","
          << "\"localStart\":" << json_esc(e.local_start) << ","
          << "\"localEnd\":" << json_esc(e.local_end) << ","
          << "\"tzAbbr\":" << json_esc(e.tz_abbr) << ","
          << "\"utcOffsetMinutes\":" << e.utc_offset_min << ","
          << "\"utcOffset\":" << json_esc(e.utc_offset) << ","
          << "\"dayOffsetFromUtc\":" << e.day_offset_from_utc << ","
          << "\"status\":" << json_esc(e.status) << ","
          << "\"statusLabel\":" << json_esc(e.status_label) << ","
          << "\"isAvailable\":" << (e.is_available ? "true" : "false") << ","
          << "\"isCore\":" << (e.is_core ? "true" : "false") << ","
          << "\"isEarly\":" << (e.is_early ? "true" : "false") << ","
          << "\"isLate\":" << (e.is_late ? "true" : "false") << ","
          << "\"isWeekend\":" << (e.is_weekend ? "true" : "false") << ","
          << "\"crossesDst\":" << (e.crosses_dst ? "true" : "false") << ","
          << "\"clashReason\":" << json_esc(e.clash_reason) << ","
          << "\"clashingBusy\":" << serialize_str_array(e.clashing_busy) << ","
          << "\"minsBeforeWork\":" << e.mins_before_work << ","
          << "\"minsAfterWork\":" << e.mins_after_work << ","
          << "\"comfortScore\":" << fmt_num(e.comfort_score) << ","
          << "\"flags\":" << serialize_str_array(e.flags) << ","
          << "\"workHours\":" << json_esc(e.work_hours)
          << "}";
    }
    o << "]}";
    return o.str();
}

std::string run_scheduler(const Json& req) {
    int duration = std::max(15, req.has("meetingDurationMinutes") ? req.get("meetingDurationMinutes").as_int(60) : 60);
    int step = std::max(15, req.has("stepMinutes") ? req.get("stepMinutes").as_int(30) : 30);
    int flex = std::max(0, req.has("flexMinutes") ? req.get("flexMinutes").as_int(60) : 60);
    std::string start_s = req.has("startDate") ? req.get("startDate").str("2026-05-11") : "2026-05-11";
    std::string end_s = req.has("endDate") ? req.get("endDate").str(start_s) : start_s;
    bool include_timeline = req.has("includeTimeline") ? req.get("includeTimeline").as_bool(true) : true;
    int max_sug = req.has("maxSuggestions") ? req.get("maxSuggestions").as_int(3) : 3;

    YMD start_d = parse_ymd(start_s);
    YMD end_d = parse_ymd(end_s);
    int64_t start_day = days_from_civil(start_d.y, start_d.m, start_d.d);
    int64_t end_day = days_from_civil(end_d.y, end_d.m, end_d.d);
    if (end_day < start_day) throw std::runtime_error("End date must be on or after start date.");
    if (end_day - start_day > 14) throw std::runtime_error("Date range cannot exceed 14 days.");

    const auto& raw_p = req.get("participants");
    if (raw_p.type != Json::ARR || raw_p.arr.empty()) {
        return "{\"engine\":\"cpp\",\"engineVersion\":\"C++20 (g++)\",\"hasFullOverlap\":false,"
               "\"totalParticipants\":0,\"durationMinutes\":" + std::to_string(duration) +
               ",\"stepMinutes\":" + std::to_string(step) + ",\"flexMinutes\":" + std::to_string(flex) +
               ",\"startDate\":" + json_esc(start_s) + ",\"endDate\":" + json_esc(end_s) +
               ",\"evaluatedSlots\":0,\"fullOverlapSlots\":0,\"suggestions\":[],\"fallbackSuggestions\":[],"
               "\"dstTransitions\":[],\"dstAdjustments\":[],\"timeline\":[]}";
    }

    std::vector<Participant> participants;
    std::vector<std::string> dst_adjustments;
    for (const auto& rp : raw_p.arr) {
        Participant p;
        p.id = rp.get("id").str();
        p.name = rp.get("name").str();
        p.tz_name = rp.get("timezone").str("UTC");
        p.tz = TimeZone::load(p.tz_name);
        p.work_start_min = parse_hm(rp.has("workStart") ? rp.get("workStart").str("09:00") : "09:00");
        p.work_end_min = parse_hm(rp.has("workEnd") ? rp.get("workEnd").str("17:00") : "17:00");
        const auto& bs_arr = rp.get("busySlots");
        if (bs_arr.type == Json::ARR) {
            for (const auto& bs : bs_arr.arr) {
                YMD bd = parse_ymd(bs.get("date").str());
                int sm = parse_hm(bs.get("start").str());
                int em = parse_hm(bs.get("end").str());
                if (em <= sm) em += 1440;
                auto [us, ns] = local_to_utc_safe(bd, sm, p.tz);
                auto [ue, ne] = local_to_utc_safe(bd, em, p.tz);
                if (ns) dst_adjustments.push_back(p.name + ": " + *ns);
                if (ne) dst_adjustments.push_back(p.name + ": " + *ne);
                p.busy.push_back({us, ue, bs.has("title") ? bs.get("title").str("Busy") : "Busy",
                                  bs.get("date").str(), bs.get("start").str(), bs.get("end").str()});
            }
        }
        participants.push_back(std::move(p));
    }

    int64_t range_utc_start = start_day * 1440 - 14 * 60;
    int64_t range_utc_end = (end_day + 1) * 1440 + 14 * 60;
    int64_t rem = range_utc_start % step;
    if (rem != 0) range_utc_start += (rem > 0 ? step - rem : -rem);

    auto transitions = detect_dst_transitions(participants, range_utc_start, range_utc_end);

    std::vector<Candidate> full_c, partial_c;
    std::ostringstream timeline_ss;
    timeline_ss << "[";
    bool first_tl = true;
    int evaluated = 0;
    int total_p = static_cast<int>(participants.size());

    for (int64_t t = range_utc_start; t + duration <= range_utc_end; t += step) {
        int64_t t_end = t + duration;
        std::vector<EvalEntry> entries;
        entries.reserve(total_p);
        bool any_in = false;
        int first_day_idx = 100000;

        for (const auto& p : participants) {
            auto e = evaluate_participant(p, t, t_end, flex);
            YMD ed = parse_ymd(e.local_date);
            if (start_d <= ed && ed <= end_d) {
                any_in = true;
                int idx = static_cast<int>(days_from_civil(ed.y, ed.m, ed.d) - start_day);
                if (idx < first_day_idx) first_day_idx = idx;
            }
            entries.push_back(std::move(e));
        }

        if (!any_in) continue;
        ++evaluated;
        int day_idx = (first_day_idx == 100000) ? 0 : first_day_idx;

        int avail_c = 0, core_c = 0, wk_c = 0, el_c = 0;
        double min_cf = 1e9, max_cf = -1e9, sum_cf = 0.0;
        for (const auto& e : entries) {
            if (e.is_available) {
                ++avail_c;
                sum_cf += e.comfort_score;
                min_cf = std::min(min_cf, e.comfort_score);
                max_cf = std::max(max_cf, e.comfort_score);
            }
            if (e.is_core) ++core_c;
            if (e.is_weekend) ++wk_c;
            if (e.is_early || e.is_late) ++el_c;
        }
        double avg_cf = avail_c > 0 ? sum_cf / avail_c : -100.0;
        double spread = avail_c > 0 ? (max_cf - min_cf) : 0.0;
        double score = avail_c * 1000.0 + core_c * 80.0 - wk_c * 250.0 + avg_cf - 0.25 * spread - 0.4 * day_idx;
        score = std::round(score * 100.0) / 100.0;

        Candidate cand;
        cand.utc_start_min = t;
        cand.utc_end_min = t_end;
        cand.duration_min = duration;
        cand.score = score;
        cand.available_count = avail_c;
        cand.total_participants = total_p;
        cand.core_count = core_c;
        cand.early_late_count = el_c;
        cand.fairness_spread = std::round(spread * 100.0) / 100.0;
        cand.avg_comfort = std::round(avg_cf * 100.0) / 100.0;
        cand.is_fallback = avail_c < total_p;
        cand.entries = std::move(entries);
        build_reasons(cand);

        if (include_timeline) {
            if (!first_tl) timeline_ss << ",";
            first_tl = false;
            timeline_ss << "{"
                        << "\"utcStart\":" << json_esc(fmt_iso_utc(t)) << ","
                        << "\"utcEnd\":" << json_esc(fmt_iso_utc(t_end)) << ","
                        << "\"availableCount\":" << avail_c << ","
                        << "\"coreCount\":" << core_c << ","
                        << "\"totalParticipants\":" << total_p << ","
                        << "\"score\":" << fmt_num(score) << ","
                        << "\"statuses\":[";
            for (size_t i = 0; i < cand.entries.size(); ++i) {
                const auto& e = cand.entries[i];
                if (i) timeline_ss << ",";
                timeline_ss << "{"
                            << "\"participantId\":" << json_esc(e.participant_id) << ","
                            << "\"status\":" << json_esc(e.status) << ","
                            << "\"localDate\":" << json_esc(e.local_date) << ","
                            << "\"localStart\":" << json_esc(e.local_start) << ","
                            << "\"localEnd\":" << json_esc(e.local_end) << ","
                            << "\"tzAbbr\":" << json_esc(e.tz_abbr) << ","
                            << "\"clashReason\":" << json_esc(e.clash_reason) << ","
                            << "\"crossesDst\":" << (e.crosses_dst ? "true" : "false")
                            << "}";
            }
            timeline_ss << "]}";
        }

        if (avail_c == total_p) full_c.push_back(std::move(cand));
        else partial_c.push_back(std::move(cand));
    }
    timeline_ss << "]";

    auto cmp = [](const Candidate& a, const Candidate& b) {
        if (std::fabs(a.score - b.score) > 1e-9) return a.score > b.score;
        return a.utc_start_min < b.utc_start_min;
    };
    std::sort(full_c.begin(), full_c.end(), cmp);
    std::sort(partial_c.begin(), partial_c.end(), cmp);

    int min_gap = std::max(duration, 60);
    bool has_full = !full_c.empty();
    std::vector<Candidate> chosen = has_full ? select_diverse(full_c, max_sug, min_gap) : std::vector<Candidate>{};
    std::vector<Candidate> fallback = has_full ? std::vector<Candidate>{} : select_diverse(partial_c, max_sug, min_gap);

    std::ostringstream out;
    out << "{"
        << "\"engine\":\"cpp\","
        << "\"engineVersion\":\"C++20 (g++ TZif)\","
        << "\"hasFullOverlap\":" << (has_full ? "true" : "false") << ","
        << "\"totalParticipants\":" << total_p << ","
        << "\"durationMinutes\":" << duration << ","
        << "\"stepMinutes\":" << step << ","
        << "\"flexMinutes\":" << flex << ","
        << "\"startDate\":" << json_esc(start_s) << ","
        << "\"endDate\":" << json_esc(end_s) << ","
        << "\"evaluatedSlots\":" << evaluated << ","
        << "\"fullOverlapSlots\":" << full_c.size() << ","
        << "\"suggestions\":[";
    for (size_t i = 0; i < chosen.size(); ++i) { if (i) out << ","; out << serialize_candidate(chosen[i]); }
    out << "],\"fallbackSuggestions\":[";
    for (size_t i = 0; i < fallback.size(); ++i) { if (i) out << ","; out << serialize_candidate(fallback[i]); }
    out << "],\"dstTransitions\":[";
    for (size_t i = 0; i < transitions.size(); ++i) {
        const auto& tr = transitions[i];
        if (i) out << ",";
        out << "{"
            << "\"timezone\":" << json_esc(tr.timezone) << ","
            << "\"utcTimestamp\":" << json_esc(tr.utc_timestamp) << ","
            << "\"localDate\":" << json_esc(tr.local_date) << ","
            << "\"localTime\":" << json_esc(tr.local_time) << ","
            << "\"fromOffsetMinutes\":" << tr.from_offset_min << ","
            << "\"toOffsetMinutes\":" << tr.to_offset_min << ","
            << "\"fromOffset\":" << json_esc(tr.from_offset) << ","
            << "\"toOffset\":" << json_esc(tr.to_offset) << ","
            << "\"fromAbbr\":" << json_esc(tr.from_abbr) << ","
            << "\"toAbbr\":" << json_esc(tr.to_abbr) << ","
            << "\"shiftMinutes\":" << tr.shift_min << ","
            << "\"direction\":" << json_esc(tr.direction) << ","
            << "\"summary\":" << json_esc(tr.summary)
            << "}";
    }
    out << "],\"dstAdjustments\":" << serialize_str_array(dst_adjustments)
        << ",\"timeline\":" << (include_timeline ? timeline_ss.str() : "[]")
        << "}";
    return out.str();
}

}  // namespace sms

#ifndef SMS_AS_LIBRARY
int main() {
    try {
        std::ostringstream buf;
        buf << std::cin.rdbuf();
        std::string raw = buf.str();
        sms::JsonParser parser(raw.empty() ? "{}" : raw);
        sms::Json req = parser.parse();
        std::cout << sms::run_scheduler(req);
        return 0;
    } catch (const std::exception& ex) {
        std::cerr << "{\"error\":" << sms::json_esc(ex.what()) << "}";
        return 1;
    }
}
#endif

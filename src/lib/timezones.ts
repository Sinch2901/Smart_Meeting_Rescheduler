import type { Suggestion } from '../types';

export interface TimezoneOption {
  value: string;
  label: string;
  region: string;
}

export const TIMEZONE_OPTIONS: TimezoneOption[] = [
  { value: 'UTC', label: 'UTC (Coordinated Universal Time)', region: 'Global' },
  { value: 'America/Los_Angeles', label: 'San Francisco / Los Angeles', region: 'Americas' },
  { value: 'America/Denver', label: 'Denver / Mountain Time', region: 'Americas' },
  { value: 'America/Chicago', label: 'Chicago / Central Time', region: 'Americas' },
  { value: 'America/New_York', label: 'New York / Eastern Time', region: 'Americas' },
  { value: 'America/Toronto', label: 'Toronto', region: 'Americas' },
  { value: 'America/Sao_Paulo', label: 'São Paulo', region: 'Americas' },
  { value: 'Europe/London', label: 'London', region: 'Europe' },
  { value: 'Europe/Dublin', label: 'Dublin', region: 'Europe' },
  { value: 'Europe/Paris', label: 'Paris', region: 'Europe' },
  { value: 'Europe/Berlin', label: 'Berlin', region: 'Europe' },
  { value: 'Europe/Amsterdam', label: 'Amsterdam', region: 'Europe' },
  { value: 'Europe/Zurich', label: 'Zurich', region: 'Europe' },
  { value: 'Europe/Stockholm', label: 'Stockholm', region: 'Europe' },
  { value: 'Europe/Madrid', label: 'Madrid', region: 'Europe' },
  { value: 'Asia/Dubai', label: 'Dubai', region: 'Asia & Pacific' },
  { value: 'Asia/Kolkata', label: 'Bengaluru / Mumbai (IST)', region: 'Asia & Pacific' },
  { value: 'Asia/Singapore', label: 'Singapore', region: 'Asia & Pacific' },
  { value: 'Asia/Hong_Kong', label: 'Hong Kong', region: 'Asia & Pacific' },
  { value: 'Asia/Shanghai', label: 'Shanghai / Beijing', region: 'Asia & Pacific' },
  { value: 'Asia/Seoul', label: 'Seoul', region: 'Asia & Pacific' },
  { value: 'Asia/Tokyo', label: 'Tokyo', region: 'Asia & Pacific' },
  { value: 'Australia/Sydney', label: 'Sydney', region: 'Asia & Pacific' },
  { value: 'Australia/Melbourne', label: 'Melbourne', region: 'Asia & Pacific' },
  { value: 'Pacific/Auckland', label: 'Auckland', region: 'Asia & Pacific' },
];

export function formatReadableDate(isoDate: string): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  if (!y || !m || !d) return isoDate;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
}

export function formatUtcSlot(utcIso: string): string {
  const dt = new Date(utcIso);
  if (Number.isNaN(dt.getTime())) return utcIso;
  const datePart = dt.toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone: 'UTC',
  });
  const timePart = dt.toISOString().slice(11, 16);
  return `${datePart}, ${timePart} UTC`;
}

export function buildInviteSummary(suggestion: Suggestion, meetingTitle = 'Scheduled Meeting'): string {
  const lines: string[] = [
    `${meetingTitle} (${suggestion.durationMinutes} min)`,
    `UTC: ${suggestion.utcStart.replace('T', ' ').slice(0, 16)} – ${suggestion.utcEnd.slice(11, 16)} UTC`,
    '',
    'Local times:',
  ];
  for (const p of suggestion.participants) {
    const flag = !p.isAvailable
      ? ` [CLASH: ${p.clashReason}]`
      : p.flags.length
        ? ` [${p.flags.join('; ')}]`
        : '';
    lines.push(`- ${p.name}: ${p.localDayName}, ${p.localDate} ${p.localStart}–${p.localEnd} ${p.tzAbbr} (${p.utcOffset})${flag}`);
  }
  if (suggestion.reasons.length > 0) {
    lines.push('', 'Why chosen:');
    for (const r of suggestion.reasons) lines.push(`- ${r}`);
  }
  return lines.join('\n');
}

function toIcsUtc(iso: string): string {
  return iso.replace(/[-:]/g, '').replace('.000', '');
}

export function downloadIcsInvite(suggestion: Suggestion, meetingTitle = 'Smart Meeting Scheduler Sync'): void {
  const uid = `sms-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@smartmeeting.local`;
  const desc = buildInviteSummary(suggestion, meetingTitle).replace(/\n/g, '\\n');
  const ics = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Smart Meeting Scheduler//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtc(new Date().toISOString().slice(0, 19) + 'Z')}`,
    `DTSTART:${toIcsUtc(suggestion.utcStart)}`,
    `DTEND:${toIcsUtc(suggestion.utcEnd)}`,
    `SUMMARY:${meetingTitle}`,
    `DESCRIPTION:${desc}`,
    'END:VEVENT',
    'END:VCALENDAR',
  ].join('\r\n');

  const blob = new Blob([ics], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = `meeting-${suggestion.utcStart.slice(0, 10)}.ics`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function listDatesInRange(startDate: string, endDate: string): string[] {
  const out: string[] = [];
  const [sy, sm, sd] = startDate.split('-').map(Number);
  const [ey, em, ed] = endDate.split('-').map(Number);
  if (!sy || !sm || !sd || !ey || !em || !ed) return out;
  const cur = new Date(Date.UTC(sy, sm - 1, sd));
  const end = new Date(Date.UTC(ey, em - 1, ed));
  let guard = 0;
  while (cur <= end && guard < 21) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
    guard += 1;
  }
  return out;
}

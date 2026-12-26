import { useMemo, useState } from 'react';
import { AlertTriangle, Check, XCircle } from 'lucide-react';
import type { Participant, ScheduleResponse, SlotStatus, TimelineSlot } from '../types';
import { formatReadableDate, listDatesInRange } from '../lib/timezones';

interface TimelineViewProps {
  participants: Participant[];
  result: ScheduleResponse | null;
  focusedUtcStart: string | null;
  onSelectUtcStart: (utcStart: string) => void;
}

function cellClass(status: SlotStatus): string {
  switch (status) {
    case 'core':
      return 'bg-emerald-600/85 hover:bg-emerald-700 text-white';
    case 'early':
    case 'late':
      return 'bg-amber-400/85 hover:bg-amber-500 text-amber-950';
    case 'weekend':
      return 'bg-amber-200/90 hover:bg-amber-300 text-amber-950';
    case 'busy':
      return 'bg-red-500/80 hover:bg-red-600 text-white';
    case 'outside':
    default:
      return 'bg-slate-200/80 hover:bg-slate-300 text-slate-600';
  }
}

function shortSymbol(status: SlotStatus): string {
  switch (status) {
    case 'core':
      return '✓';
    case 'early':
      return 'E';
    case 'late':
      return 'L';
    case 'weekend':
      return 'W';
    case 'busy':
      return '×';
    case 'outside':
    default:
      return '·';
  }
}

export function TimelineView({
  participants,
  result,
  focusedUtcStart,
  onSelectUtcStart,
}: TimelineViewProps) {
  const dates = useMemo(() => {
    if (!result) return [];
    return listDatesInRange(result.startDate, result.endDate);
  }, [result]);

  const initialDay = useMemo(() => {
    if (focusedUtcStart) return focusedUtcStart.slice(0, 10);
    return dates[0] ?? '';
  }, [focusedUtcStart, dates]);

  const [selectedDay, setSelectedDay] = useState<string>(initialDay);
  const [viewMode, setViewMode] = useState<'utc' | string>('utc');

  const activeDay = dates.includes(selectedDay) ? selectedDay : (initialDay || dates[0] || '');

  const daySlots = useMemo<TimelineSlot[]>(() => {
    if (!result || !activeDay) return [];
    const filtered = result.timeline.filter((slot) => {
      if (viewMode === 'utc') {
        return slot.utcStart.slice(0, 10) === activeDay;
      }
      const pStatus = slot.statuses.find((s) => s.participantId === viewMode);
      return pStatus?.localDate === activeDay;
    });
    return filtered;
  }, [result, activeDay, viewMode]);

  const activeSlot = useMemo(() => {
    if (focusedUtcStart) {
      const exact = result?.timeline.find((s) => s.utcStart === focusedUtcStart);
      if (exact) return exact;
    }
    const best = result?.hasFullOverlap ? result.suggestions[0] : result?.fallbackSuggestions[0];
    if (best) {
      const match = result?.timeline.find((s) => s.utcStart === best.utcStart);
      if (match) return match;
    }
    return daySlots[0] ?? null;
  }, [focusedUtcStart, result, daySlots]);

  if (!result || participants.length === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl px-6 py-12 text-center">
        <h2 className="text-base font-semibold text-slate-900">Availability timeline</h2>
        <p className="text-sm text-slate-500 mt-1">
          Add participants on the Schedule tab to inspect hour-by-hour overlap across time zones.
        </p>
      </section>
    );
  }

  const labelForSlot = (slot: TimelineSlot): string => {
    if (viewMode === 'utc') return slot.utcStart.slice(11, 16);
    const pStatus = slot.statuses.find((s) => s.participantId === viewMode);
    return pStatus ? pStatus.localStart : slot.utcStart.slice(11, 16);
  };

  return (
    <div className="space-y-5">
      <div className="bg-white border border-slate-200 rounded-xl p-5">
        <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4 pb-4 border-b border-slate-200">
          <div>
            <h2 className="text-base font-semibold text-slate-900">Day overlap timeline</h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Click any time column to inspect each attendee&apos;s exact local time and clash details.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg overflow-x-auto max-w-full">
              {dates.map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setSelectedDay(d)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                    activeDay === d
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {formatReadableDate(d)}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-600">
              <span className="whitespace-nowrap">Axis</span>
              <select
                value={viewMode}
                onChange={(e) => setViewMode(e.target.value)}
                className="px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              >
                <option value="utc">UTC</option>
                {participants.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({p.timezone})
                  </option>
                ))}
              </select>
            </label>
          </div>
        </div>

        {/* Legend with text + symbol (never hue alone) */}
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 py-3 text-xs text-slate-600">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-sm bg-emerald-600/85 text-white text-[10px] font-bold">✓</span>
            Core hours
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-sm bg-amber-400/85 text-amber-950 text-[10px] font-bold">E</span>
            Early hour
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-sm bg-amber-400/85 text-amber-950 text-[10px] font-bold">L</span>
            Late hour
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-sm bg-red-500/80 text-white text-[10px] font-bold">×</span>
            Busy clash
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-flex items-center justify-center w-4 h-4 rounded-sm bg-slate-200/80 text-slate-600 text-[10px] font-bold">·</span>
            Outside hours
          </span>
        </div>

        {daySlots.length === 0 ? (
          <p className="text-xs text-slate-500 py-8 text-center">No evaluated slots for this date and axis.</p>
        ) : (
          <div className="overflow-x-auto thin-scroll pb-2">
            <table className="border-separate border-spacing-y-1.5 border-spacing-x-0.5 text-xs">
              <thead>
                <tr>
                  <th className="sticky left-0 z-10 bg-white pr-4 text-left font-medium text-slate-500 min-w-[160px]">
                    Participant
                  </th>
                  {daySlots.map((slot, idx) => {
                    const isFocused = activeSlot?.utcStart === slot.utcStart;
                    const showLabel = idx % (result.stepMinutes === 15 ? 4 : 2) === 0;
                    return (
                      <th
                        key={slot.utcStart}
                        className={`p-0 text-center font-mono tabular-nums font-normal text-[10px] ${
                          isFocused ? 'text-[#0E6251] font-semibold' : 'text-slate-400'
                        }`}
                      >
                        <button
                          type="button"
                          onClick={() => onSelectUtcStart(slot.utcStart)}
                          className="w-7 py-1 cursor-pointer hover:text-slate-900"
                          title={`Select ${slot.utcStart.slice(0, 16).replace('T', ' ')} UTC`}
                        >
                          {showLabel ? labelForSlot(slot) : ''}
                        </button>
                      </th>
                    );
                  })}
                </tr>
              </thead>
              <tbody>
                {participants.map((p) => (
                  <tr key={p.id}>
                    <td className="sticky left-0 z-10 bg-white pr-4 py-1 text-left">
                      <div className="font-medium text-slate-900 whitespace-nowrap">{p.name}</div>
                      <div className="text-[11px] text-slate-500 font-mono tabular-nums whitespace-nowrap">
                        {p.timezone.split('/').pop()?.replace(/_/g, ' ')} · {p.workStart}–{p.workEnd}
                      </div>
                    </td>
                    {daySlots.map((slot) => {
                      const st = slot.statuses.find((s) => s.participantId === p.id);
                      const status: SlotStatus = st?.status ?? 'outside';
                      const isFocused = activeSlot?.utcStart === slot.utcStart;
                      return (
                        <td key={slot.utcStart} className="p-0">
                          <button
                            type="button"
                            onClick={() => onSelectUtcStart(slot.utcStart)}
                            title={`${p.name}: ${st?.localStart ?? ''}–${st?.localEnd ?? ''} ${st?.tzAbbr ?? ''} (${status})${st?.clashReason ? ' — ' + st.clashReason : ''}${st?.crossesDst ? ' [DST shift]' : ''}`}
                            className={`w-7 h-7 rounded-sm text-[11px] font-semibold flex items-center justify-center transition-colors cursor-pointer ${cellClass(status)} ${
                              isFocused ? 'ring-2 ring-slate-900 ring-offset-1' : ''
                            }`}
                          >
                            {shortSymbol(status)}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}

                {/* Summary row */}
                <tr>
                  <td className="sticky left-0 z-10 bg-white pr-4 pt-2 pb-1 text-left border-t border-slate-200">
                    <div className="font-semibold text-slate-900 whitespace-nowrap">All free</div>
                    <div className="text-[11px] text-slate-500 tabular-nums whitespace-nowrap">
                      {result.durationMinutes}m window
                    </div>
                  </td>
                  {daySlots.map((slot) => {
                    const allFree = slot.availableCount === slot.totalParticipants;
                    const isFocused = activeSlot?.utcStart === slot.utcStart;
                    return (
                      <td key={slot.utcStart} className="pt-2 pb-1 px-0 border-t border-slate-200">
                        <button
                          type="button"
                          onClick={() => onSelectUtcStart(slot.utcStart)}
                          title={`${slot.availableCount}/${slot.totalParticipants} free`}
                          className={`w-7 h-7 rounded-sm text-[11px] font-mono font-semibold flex items-center justify-center cursor-pointer transition-colors ${
                            allFree
                              ? 'bg-[#0E6251] text-white'
                              : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                          } ${isFocused ? 'ring-2 ring-slate-900 ring-offset-1' : ''}`}
                        >
                          {slot.availableCount}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Selected slot breakdown */}
      {activeSlot && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2 px-5 py-3.5 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900 font-mono tabular-nums">
              Selected slot: {activeSlot.utcStart.replace('T', ' ').slice(0, 16)} – {activeSlot.utcEnd.slice(11, 16)} UTC
            </h3>
            <span className="text-xs text-slate-600 tabular-nums">
              {activeSlot.availableCount} of {activeSlot.totalParticipants} free · {activeSlot.coreCount} in core hours
            </span>
          </div>
          <div className="divide-y divide-slate-100">
            {activeSlot.statuses.map((st) => {
              const p = participants.find((item) => item.id === st.participantId);
              const isAvail = st.status !== 'busy' && st.status !== 'outside';
              const isWarn = st.status === 'early' || st.status === 'late' || st.status === 'weekend';
              return (
                <div key={st.participantId} className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-2.5 text-xs">
                  <div className="min-w-0">
                    <span className="font-medium text-slate-900">{p?.name ?? st.participantId}</span>
                    <span aria-hidden="true" className="mx-2 text-slate-300">·</span>
                    <span className="font-mono tabular-nums text-slate-700">
                      {formatReadableDate(st.localDate)} {st.localStart}–{st.localEnd} {st.tzAbbr}
                    </span>
                    {st.crossesDst && (
                      <span className="ml-2 text-amber-800 font-medium">Crosses DST transition</span>
                    )}
                  </div>
                  <div className="shrink-0">
                    {!isAvail ? (
                      <span className="inline-flex items-center gap-1 text-red-700 font-medium">
                        <XCircle className="w-3.5 h-3.5" aria-hidden="true" />
                        {st.clashReason || st.status}
                      </span>
                    ) : isWarn ? (
                      <span className="inline-flex items-center gap-1 text-amber-800 font-medium capitalize">
                        <AlertTriangle className="w-3.5 h-3.5" aria-hidden="true" />
                        {st.status} hour
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-emerald-800 font-medium">
                        <Check className="w-3.5 h-3.5" aria-hidden="true" />
                        Core hours
                      </span>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}

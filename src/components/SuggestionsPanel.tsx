import { useState } from 'react';
import { AlertTriangle, CalendarPlus, Check, Clock, Copy, XCircle } from 'lucide-react';
import type { EvaluatedParticipant, ScheduleResponse, Suggestion } from '../types';
import { buildInviteSummary, downloadIcsInvite, formatReadableDate, formatUtcSlot } from '../lib/timezones';

interface SuggestionsPanelProps {
  result: ScheduleResponse | null;
  loading: boolean;
  error: string | null;
  onInspectTimeline: (utcStart: string) => void;
}

const RANK_TITLES = ['01. Best match', '02. Strong alternative', '03. Third option', '04. Fourth option', '05. Fifth option'];

function StatusText({ entry }: { entry: EvaluatedParticipant }) {
  if (!entry.isAvailable) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-red-700 whitespace-nowrap">
        <XCircle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {entry.statusLabel}
      </span>
    );
  }
  if (entry.isEarly || entry.isLate || entry.isWeekend) {
    return (
      <span className="inline-flex items-center gap-1 text-xs font-medium text-amber-800 whitespace-nowrap">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
        {entry.statusLabel}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-800 whitespace-nowrap">
      <Check className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
      {entry.statusLabel}
    </span>
  );
}

function SuggestionCard({
  suggestion,
  index,
  onInspectTimeline,
}: {
  suggestion: Suggestion;
  index: number;
  onInspectTimeline: (utcStart: string) => void;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(buildInviteSummary(suggestion));
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const title = RANK_TITLES[index] ?? `0${index + 1}. Option`;
  const clashPeople = suggestion.participants.filter((p) => !p.isAvailable);

  return (
    <article className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3 px-5 py-4 border-b border-slate-200">
        <div className="min-w-0">
          <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
            <h3 className="text-base font-semibold text-slate-900">{title}</h3>
            <span className="text-xs text-slate-500 font-mono tabular-nums">
              {formatUtcSlot(suggestion.utcStart)} – {suggestion.utcEnd.slice(11, 16)} UTC
            </span>
          </div>
          <p className="text-xs text-slate-500 mt-1 tabular-nums">
            {suggestion.availableCount} of {suggestion.totalParticipants} free
            <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
            {suggestion.durationMinutes} min
            <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
            {suggestion.coreCount} in core hours
            {suggestion.earlyLateCount > 0 && (
              <>
                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                <span className="text-amber-800 font-medium">
                  {suggestion.earlyLateCount} early/late flag{suggestion.earlyLateCount === 1 ? '' : 's'}
                </span>
              </>
            )}
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => onInspectTimeline(suggestion.utcStart)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5" aria-hidden="true" />
            Timeline
          </button>
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-slate-50 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={() => downloadIcsInvite(suggestion)}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-[#0E6251] bg-white hover:bg-[#0E6251]/5 border border-[#0E6251]/30 rounded-lg transition-colors whitespace-nowrap cursor-pointer"
          >
            <CalendarPlus className="w-3.5 h-3.5" aria-hidden="true" />
            .ics
          </button>
        </div>
      </div>

      {/* Per-participant local times table */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="border-b border-slate-100 text-[12px] font-medium text-slate-500">
              <th className="py-2.5 pl-5 pr-3">Participant</th>
              <th className="py-2.5 px-3">Local date</th>
              <th className="py-2.5 px-3">Local time</th>
              <th className="py-2.5 px-3">Zone</th>
              <th className="py-2.5 pl-3 pr-5 text-right">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100 text-sm">
            {suggestion.participants.map((p) => (
              <tr key={p.participantId} className="hover:bg-slate-50/60 transition-colors">
                <td className="py-2.5 pl-5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                  <div>{p.name}</div>
                  {!p.isAvailable && p.clashReason && (
                    <div className="text-xs font-normal text-red-700 mt-0.5 max-w-xs whitespace-normal">
                      {p.clashReason}
                    </div>
                  )}
                  {p.isAvailable && p.flags.length > 0 && (
                    <div className="text-xs font-normal text-amber-800 mt-0.5 whitespace-normal">
                      {p.flags.join(' · ')}
                    </div>
                  )}
                </td>
                <td className="py-2.5 px-3 text-slate-600 text-xs whitespace-nowrap">
                  {formatReadableDate(p.localDate)}
                  {p.dayOffsetFromUtc !== 0 && (
                    <span className="ml-1.5 text-slate-500 font-mono">
                      ({p.dayOffsetFromUtc > 0 ? `+${p.dayOffsetFromUtc}d` : `${p.dayOffsetFromUtc}d`})
                    </span>
                  )}
                </td>
                <td className="py-2.5 px-3 font-mono tabular-nums text-slate-900 text-xs font-medium whitespace-nowrap">
                  {p.localStart}–{p.localEnd}
                </td>
                <td className="py-2.5 px-3 text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap">
                  {p.tzAbbr} ({p.utcOffset})
                </td>
                <td className="py-2.5 pl-3 pr-5 text-right">
                  <StatusText entry={p} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Reasoning & Warnings */}
      <div className="px-5 py-3.5 bg-slate-50/60 border-t border-slate-100 space-y-2 text-xs leading-relaxed">
        <div className="text-slate-700">
          <span className="font-semibold text-slate-900">Why chosen: </span>
          {suggestion.reasons.join(' ')}
        </div>
        {suggestion.warnings.length > 0 && (
          <div className={clashPeople.length > 0 ? 'text-red-800' : 'text-amber-900'}>
            <span className="font-semibold">
              {clashPeople.length > 0 ? 'Clashes & notices: ' : 'Hour notices: '}
            </span>
            {suggestion.warnings.join(' · ')}
          </div>
        )}
      </div>
    </article>
  );
}

export function SuggestionsPanel({ result, loading, error, onInspectTimeline }: SuggestionsPanelProps) {
  if (error) {
    return (
      <section className="bg-white border border-red-200 rounded-xl p-6">
        <h2 className="text-base font-semibold text-red-900">Could not calculate meeting times</h2>
        <p className="text-sm text-red-700 mt-1">{error}</p>
      </section>
    );
  }

  if (loading && !result) {
    return (
      <section className="space-y-4">
        {[1, 2, 3].map((n) => (
          <div key={n} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 animate-pulse">
            <div className="h-5 w-44 bg-slate-200 rounded" />
            <div className="h-4 w-72 bg-slate-100 rounded" />
            <div className="h-24 w-full bg-slate-100 rounded" />
          </div>
        ))}
      </section>
    );
  }

  if (!result || result.totalParticipants === 0) {
    return (
      <section className="bg-white border border-slate-200 rounded-xl px-6 py-12 text-center">
        <h2 className="text-base font-semibold text-slate-900">Suggested times will appear here</h2>
        <p className="text-sm text-slate-500 mt-1 max-w-md mx-auto">
          Add at least one participant with a time zone and working hours, then select your meeting length and date range.
        </p>
      </section>
    );
  }

  const list = result.hasFullOverlap ? result.suggestions : result.fallbackSuggestions;

  return (
    <div className="space-y-4">
      {/* Header summary strip */}
      <div className="flex flex-col sm:flex-row sm:items-baseline sm:justify-between gap-2 pb-1">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">
            {result.hasFullOverlap
              ? `Top ${list.length} suggested ${list.length === 1 ? 'time' : 'times'}`
              : 'No time works for everyone'}
          </h2>
          <p className="text-xs text-slate-600 mt-0.5 tabular-nums">
            {result.hasFullOverlap
              ? `${result.fullOverlapSlots} free slots found across ${result.evaluatedSlots} evaluated windows`
              : `Showing best partial option${list.length > 1 ? 's' : ''} out of ${result.evaluatedSlots} evaluated windows, with clashes listed`}
          </p>
        </div>
        <p className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
          {result.engineVersion} · {result.executionMs} ms
        </p>
      </div>

      {/* DST notices when relevant */}
      {(result.dstTransitions.length > 0 || result.dstAdjustments.length > 0) && (
        <div className="bg-amber-50/70 border border-amber-200/80 rounded-xl px-4 py-3 text-xs text-amber-950 space-y-1">
          <div className="font-semibold flex items-center gap-1.5">
            <AlertTriangle className="w-3.5 h-3.5 text-amber-700 shrink-0" aria-hidden="true" />
            Daylight saving time change detected in this range
          </div>
          {result.dstTransitions.map((t) => (
            <p key={`${t.timezone}-${t.utcTimestamp}`} className="text-amber-900 tabular-nums">
              {t.summary}
            </p>
          ))}
          {result.dstAdjustments.map((note, idx) => (
            <p key={idx} className="text-amber-900">{note}</p>
          ))}
        </div>
      )}

      {/* Clash warning summary if no full overlap */}
      {!result.hasFullOverlap && list.length > 0 && (
        <div className="bg-red-50/70 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-900">
          <span className="font-semibold">Best available compromise: </span>
          {list[0].availableCount} of {list[0].totalParticipants} attendees can join. Try expanding early/late flexibility or extending the date range to find a slot for everyone.
        </div>
      )}

      {list.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl px-6 py-10 text-center">
          <p className="text-sm font-medium text-slate-900">No candidate windows fit this range</p>
          <p className="text-xs text-slate-500 mt-1">
            Try extending the end date, shortening the meeting length, or increasing early/late flexibility.
          </p>
        </div>
      ) : (
        <div className={`space-y-4 transition-opacity duration-150 ${loading ? 'opacity-60' : 'opacity-100'}`}>
          {list.map((sug, idx) => (
            <SuggestionCard
              key={sug.utcStart}
              suggestion={sug}
              index={idx}
              onInspectTimeline={onInspectTimeline}
            />
          ))}
        </div>
      )}
    </div>
  );
}

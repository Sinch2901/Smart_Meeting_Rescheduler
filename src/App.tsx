/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { RefreshCw } from 'lucide-react';
import type {
  BusySlot,
  EngineKind,
  Participant,
  SampleScenario,
  ScheduleResponse,
} from './types';
import { ParticipantsPanel } from './components/ParticipantsPanel';
import { SuggestionsPanel } from './components/SuggestionsPanel';
import { TimelineView } from './components/TimelineView';
import { TestsView } from './components/TestsView';
import { SourceView } from './components/SourceView';

type TabKey = 'schedule' | 'timeline' | 'tests' | 'source';

const STORAGE_KEY = 'smart_meeting_scheduler_state_v1';

interface SavedState {
  engine: EngineKind;
  meetingDurationMinutes: number;
  startDate: string;
  endDate: string;
  stepMinutes: number;
  flexMinutes: number;
  participants: Participant[];
  activeSampleId: string;
}

const DEFAULT_PARTICIPANTS: Participant[] = [
  {
    id: 'maya',
    name: 'Maya Patel',
    timezone: 'America/New_York',
    workStart: '09:00',
    workEnd: '17:30',
    busySlots: [
      { date: '2026-05-11', start: '09:00', end: '10:00', title: 'Weekly Design Critique' },
      { date: '2026-05-11', start: '11:00', end: '12:00', title: '1:1 with VP Product' },
    ],
  },
  {
    id: 'oliver',
    name: 'Oliver Grant',
    timezone: 'Europe/London',
    workStart: '09:00',
    workEnd: '17:30',
    busySlots: [
      { date: '2026-05-11', start: '14:00', end: '15:00', title: 'Architecture Review' },
    ],
  },
  {
    id: 'ananya',
    name: 'Ananya Rao',
    timezone: 'Asia/Kolkata',
    workStart: '09:30',
    workEnd: '19:00',
    busySlots: [
      { date: '2026-05-11', start: '19:00', end: '20:00', title: 'Release Handover' },
    ],
  },
];

function loadInitialState(): SavedState {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<SavedState>;
      if (Array.isArray(parsed.participants) && parsed.startDate && parsed.endDate) {
        return {
          engine: parsed.engine === 'cpp' ? 'cpp' : 'python',
          meetingDurationMinutes: Number(parsed.meetingDurationMinutes) || 45,
          startDate: parsed.startDate,
          endDate: parsed.endDate,
          stepMinutes: Number(parsed.stepMinutes) === 15 ? 15 : 30,
          flexMinutes: Number.isFinite(parsed.flexMinutes) ? Number(parsed.flexMinutes) : 60,
          participants: parsed.participants,
          activeSampleId: parsed.activeSampleId ?? '',
        };
      }
    }
  } catch {
    // ignore storage errors
  }
  return {
    engine: 'python',
    meetingDurationMinutes: 45,
    startDate: '2026-05-11',
    endDate: '2026-05-13',
    stepMinutes: 30,
    flexMinutes: 60,
    participants: DEFAULT_PARTICIPANTS,
    activeSampleId: 'global-product',
  };
}

export default function App() {
  const initial = useRef<SavedState>(loadInitialState()).current;

  const [tab, setTab] = useState<TabKey>('schedule');
  const [samples, setSamples] = useState<SampleScenario[]>([]);
  const [activeSampleId, setActiveSampleId] = useState<string>(initial.activeSampleId);

  const [engine, setEngine] = useState<EngineKind>(initial.engine);
  const [meetingDurationMinutes, setMeetingDurationMinutes] = useState<number>(initial.meetingDurationMinutes);
  const [startDate, setStartDate] = useState<string>(initial.startDate);
  const [endDate, setEndDate] = useState<string>(initial.endDate);
  const [stepMinutes, setStepMinutes] = useState<number>(initial.stepMinutes);
  const [flexMinutes, setFlexMinutes] = useState<number>(initial.flexMinutes);
  const [participants, setParticipants] = useState<Participant[]>(initial.participants);

  const [result, setResult] = useState<ScheduleResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [focusedUtcStart, setFocusedUtcStart] = useState<string | null>(null);

  const reqSeq = useRef(0);

  // Load sample scenarios once
  useEffect(() => {
    fetch('/api/samples')
      .then((r) => r.json())
      .then((data) => {
        if (Array.isArray(data.samples)) {
          setSamples(data.samples);
        }
      })
      .catch(() => {});
  }, []);

  // Persist user workspace edits locally
  useEffect(() => {
    try {
      const payload: SavedState = {
        engine,
        meetingDurationMinutes,
        startDate,
        endDate,
        stepMinutes,
        flexMinutes,
        participants,
        activeSampleId,
      };
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(payload));
    } catch {
      // ignore storage quota errors
    }
  }, [engine, meetingDurationMinutes, startDate, endDate, stepMinutes, flexMinutes, participants, activeSampleId]);

  const computeSchedule = useCallback(async () => {
    const seq = ++reqSeq.current;
    setLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/schedule', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          engine,
          meetingDurationMinutes,
          startDate,
          endDate,
          stepMinutes,
          flexMinutes,
          includeTimeline: true,
          participants,
        }),
      });
      const data = await resp.json();
      if (seq !== reqSeq.current) return;
      if (!resp.ok) {
        throw new Error(data.error || 'Could not compute schedule.');
      }
      setResult(data as ScheduleResponse);
    } catch (err) {
      if (seq !== reqSeq.current) return;
      setError(err instanceof Error ? err.message : 'Failed to connect to scheduling engine.');
    } finally {
      if (seq === reqSeq.current) setLoading(false);
    }
  }, [engine, meetingDurationMinutes, startDate, endDate, stepMinutes, flexMinutes, participants]);

  // Debounced auto-recompute when parameters change
  useEffect(() => {
    const timer = window.setTimeout(() => {
      computeSchedule();
    }, 160);
    return () => window.clearTimeout(timer);
  }, [computeSchedule]);

  const applySample = (scenario: SampleScenario) => {
    setActiveSampleId(scenario.id);
    setMeetingDurationMinutes(scenario.meetingDurationMinutes);
    setStartDate(scenario.startDate);
    setEndDate(scenario.endDate);
    setStepMinutes(scenario.stepMinutes);
    setFlexMinutes(scenario.flexMinutes);
    setParticipants(
      scenario.participants.map((p) => ({
        ...p,
        busySlots: p.busySlots.map((b) => ({ ...b })),
      }))
    );
    setFocusedUtcStart(null);
    setTab('schedule');
  };

  const handleAddParticipant = (p: Participant) => {
    setActiveSampleId('');
    setParticipants((prev) => [...prev, p]);
  };

  const handleUpdateParticipant = (id: string, patch: Partial<Participant>) => {
    setActiveSampleId('');
    setParticipants((prev) => prev.map((p) => (p.id === id ? { ...p, ...patch } : p)));
  };

  const handleRemoveParticipant = (id: string) => {
    setActiveSampleId('');
    setParticipants((prev) => prev.filter((p) => p.id !== id));
  };

  const handleAddBusySlot = (participantId: string, slot: BusySlot) => {
    setActiveSampleId('');
    setParticipants((prev) =>
      prev.map((p) =>
        p.id === participantId ? { ...p, busySlots: [...p.busySlots, slot] } : p
      )
    );
  };

  const handleRemoveBusySlot = (participantId: string, index: number) => {
    setActiveSampleId('');
    setParticipants((prev) =>
      prev.map((p) =>
        p.id === participantId
          ? { ...p, busySlots: p.busySlots.filter((_, idx) => idx !== index) }
          : p
      )
    );
  };

  const handleInspectTimeline = (utcStart: string) => {
    setFocusedUtcStart(utcStart);
    setTab('timeline');
  };

  const navItems: { key: TabKey; label: string }[] = [
    { key: 'schedule', label: 'Schedule' },
    { key: 'timeline', label: 'Timeline' },
    { key: 'tests', label: 'Tests' },
    { key: 'source', label: 'Source' },
  ];

  const activeSample = samples.find((s) => s.id === activeSampleId);

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F8F9] text-slate-900">
      {/* Strict 3-zone Top Bar Contract */}
      <header className="sticky top-0 z-30 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <button
            type="button"
            onClick={() => setTab('schedule')}
            className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0 cursor-pointer"
          >
            Smart Meeting Scheduler
          </button>

          <nav className="hidden md:flex items-center gap-6" aria-label="Primary navigation">
            {navItems.map((item) => (
              <button
                key={item.key}
                type="button"
                onClick={() => setTab(item.key)}
                className={`py-1 text-sm font-medium border-b-2 transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  tab === item.key
                    ? 'border-[#0E6251] text-slate-900'
                    : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                {item.label}
              </button>
            ))}
          </nav>

          <div className="shrink-0">
            <button
              type="button"
              onClick={() => {
                setTab('schedule');
                computeSchedule();
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-[#0E6251] hover:bg-[#0B4F41] rounded-lg transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
              Find Times
            </button>
          </div>
        </div>

        {/* Mobile navigation row */}
        <nav className="flex md:hidden items-center gap-1 px-4 pb-2.5 overflow-x-auto" aria-label="Mobile navigation">
          {navItems.map((item) => (
            <button
              key={item.key}
              type="button"
              onClick={() => setTab(item.key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 cursor-pointer ${
                tab === item.key
                  ? 'bg-[#0E6251]/10 text-[#0E6251]'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {item.label}
            </button>
          ))}
        </nav>
      </header>

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 py-6 sm:py-8 space-y-6">
        {/* Compact Configuration & Sample Toolbar */}
        <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-4 items-end">
            <label className="lg:col-span-2 block">
              <span className="block text-xs font-medium text-slate-600 mb-1">Meeting length</span>
              <select
                value={meetingDurationMinutes}
                onChange={(e) => setMeetingDurationMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              >
                <option value={15}>15 min</option>
                <option value={30}>30 min</option>
                <option value={45}>45 min</option>
                <option value={60}>60 min</option>
                <option value={90}>90 min</option>
                <option value={120}>120 min</option>
              </select>
            </label>

            <label className="lg:col-span-2 block">
              <span className="block text-xs font-medium text-slate-600 mb-1">Start date</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => {
                  const val = e.target.value;
                  setStartDate(val);
                  if (val > endDate) setEndDate(val);
                }}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              />
            </label>

            <label className="lg:col-span-2 block">
              <span className="block text-xs font-medium text-slate-600 mb-1">End date</span>
              <input
                type="date"
                value={endDate}
                min={startDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              />
            </label>

            <label className="lg:col-span-2 block">
              <span className="block text-xs font-medium text-slate-600 mb-1">Early/late flexibility</span>
              <select
                value={flexMinutes}
                onChange={(e) => setFlexMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              >
                <option value={0}>Strict hours (0m)</option>
                <option value={60}>±1 hour</option>
                <option value={120}>±2 hours</option>
                <option value={180}>±3 hours</option>
              </select>
            </label>

            <label className="lg:col-span-2 block">
              <span className="block text-xs font-medium text-slate-600 mb-1">Search step</span>
              <select
                value={stepMinutes}
                onChange={(e) => setStepMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-slate-50 border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              >
                <option value={30}>30 min</option>
                <option value={15}>15 min</option>
              </select>
            </label>

            <div className="lg:col-span-2">
              <span className="block text-xs font-medium text-slate-600 mb-1">Engine</span>
              <div className="grid grid-cols-2 p-1 bg-slate-100 rounded-lg" role="group" aria-label="Scheduling engine">
                <button
                  type="button"
                  onClick={() => setEngine('python')}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    engine === 'python'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  Python 3
                </button>
                <button
                  type="button"
                  onClick={() => setEngine('cpp')}
                  className={`py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                    engine === 'cpp'
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  C++20
                </button>
              </div>
            </div>
          </div>

          {samples.length > 0 && (
            <div className="flex flex-col sm:flex-row sm:items-center gap-2 pt-3 border-t border-slate-100">
              <span className="text-xs font-medium text-slate-500 whitespace-nowrap shrink-0">
                Sample data:
              </span>
              <div className="flex flex-wrap items-center gap-1.5">
                {samples.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    onClick={() => applySample(s)}
                    className={`px-2.5 py-1 text-xs font-medium rounded-md border transition-colors whitespace-nowrap cursor-pointer ${
                      activeSampleId === s.id
                        ? 'border-[#0E6251] bg-[#0E6251]/8 text-[#0E6251]'
                        : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                    }`}
                  >
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          )}
          {activeSample && (
            <p className="text-xs text-slate-500 leading-relaxed">{activeSample.description}</p>
          )}
        </section>

        {/* Main View Area */}
        {tab === 'schedule' && (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-5">
              <ParticipantsPanel
                participants={participants}
                defaultDate={startDate}
                endDate={endDate}
                onAddParticipant={handleAddParticipant}
                onUpdateParticipant={handleUpdateParticipant}
                onRemoveParticipant={handleRemoveParticipant}
                onAddBusySlot={handleAddBusySlot}
                onRemoveBusySlot={handleRemoveBusySlot}
              />
            </div>
            <div className="lg:col-span-7">
              <SuggestionsPanel
                result={result}
                loading={loading}
                error={error}
                onInspectTimeline={handleInspectTimeline}
              />
            </div>
          </div>
        )}

        {tab === 'timeline' && (
          <TimelineView
            participants={participants}
            result={result}
            focusedUtcStart={focusedUtcStart}
            onSelectUtcStart={setFocusedUtcStart}
          />
        )}

        {tab === 'tests' && (
          <TestsView
            participants={participants}
            meetingDurationMinutes={meetingDurationMinutes}
            startDate={startDate}
            endDate={endDate}
            stepMinutes={stepMinutes}
            flexMinutes={flexMinutes}
          />
        )}

        {tab === 'source' && <SourceView />}
      </main>

      <footer className="border-t border-slate-200 bg-white/70 mt-10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 py-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs text-slate-500">
          <span>Smart Meeting Scheduler · Deterministic IANA DST-aware time calculation</span>
          <div className="flex items-center gap-4">
            <button
              type="button"
              onClick={() => setTab('tests')}
              className="hover:text-slate-900 underline-offset-2 hover:underline cursor-pointer"
            >
              Run test suite
            </button>
            <button
              type="button"
              onClick={() => setTab('source')}
              className="hover:text-slate-900 underline-offset-2 hover:underline cursor-pointer"
            >
              Python &amp; C++ source
            </button>
          </div>
        </div>
      </footer>
    </div>
  );
}

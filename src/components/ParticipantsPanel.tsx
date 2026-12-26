import { useState } from 'react';
import { ChevronDown, ChevronUp, Plus, Trash2, X } from 'lucide-react';
import type { BusySlot, Participant } from '../types';
import { TIMEZONE_OPTIONS, formatReadableDate } from '../lib/timezones';

interface ParticipantsPanelProps {
  participants: Participant[];
  defaultDate: string;
  endDate: string;
  onAddParticipant: (participant: Participant) => void;
  onUpdateParticipant: (id: string, patch: Partial<Participant>) => void;
  onRemoveParticipant: (id: string) => void;
  onAddBusySlot: (participantId: string, slot: BusySlot) => void;
  onRemoveBusySlot: (participantId: string, index: number) => void;
}

const GROUPED_ZONES = ['Global', 'Americas', 'Europe', 'Asia & Pacific'].map((region) => ({
  region,
  items: TIMEZONE_OPTIONS.filter((tz) => tz.region === region),
}));

export function ParticipantsPanel({
  participants,
  defaultDate,
  endDate,
  onAddParticipant,
  onUpdateParticipant,
  onRemoveParticipant,
  onAddBusySlot,
  onRemoveBusySlot,
}: ParticipantsPanelProps) {
  const [showAddForm, setShowAddForm] = useState(false);
  const [expandedId, setExpandedId] = useState<string | null>(participants[0]?.id ?? null);

  // New participant draft
  const [newName, setNewName] = useState('');
  const [newTz, setNewTz] = useState('America/Los_Angeles');
  const [newWorkStart, setNewWorkStart] = useState('09:00');
  const [newWorkEnd, setNewWorkEnd] = useState('17:30');
  const [formError, setFormError] = useState('');

  // Busy slot draft per participant
  const [busyDrafts, setBusyDrafts] = useState<
    Record<string, { date: string; start: string; end: string; title: string }>
  >({});

  const getDraft = (id: string) =>
    busyDrafts[id] ?? { date: defaultDate, start: '10:00', end: '11:00', title: '' };

  const setDraft = (id: string, patch: Partial<{ date: string; start: string; end: string; title: string }>) => {
    setBusyDrafts((prev) => ({
      ...prev,
      [id]: { ...getDraft(id), ...patch },
    }));
  };

  const handleCreateParticipant = (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = newName.trim();
    if (!trimmed) {
      setFormError('Enter a participant name.');
      return;
    }
    if (newWorkStart >= newWorkEnd) {
      setFormError('Working end time must be after start time.');
      return;
    }
    const id = `${trimmed.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${Date.now().toString(36).slice(-4)}`;
    onAddParticipant({
      id,
      name: trimmed,
      timezone: newTz,
      workStart: newWorkStart,
      workEnd: newWorkEnd,
      busySlots: [],
    });
    setExpandedId(id);
    setNewName('');
    setFormError('');
    setShowAddForm(false);
  };

  const handleAddBusy = (e: React.FormEvent, pId: string) => {
    e.preventDefault();
    const draft = getDraft(pId);
    if (!draft.date || !draft.start || !draft.end) return;
    if (draft.start >= draft.end) return;
    onAddBusySlot(pId, {
      date: draft.date,
      start: draft.start,
      end: draft.end,
      title: draft.title.trim() || 'Busy',
    });
    setDraft(pId, { title: '' });
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl">
      <div className="flex items-center justify-between gap-4 px-5 py-4 border-b border-slate-200">
        <div>
          <h2 className="text-base font-semibold text-slate-900">Participants</h2>
          <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
            {participants.length} {participants.length === 1 ? 'person' : 'people'} ·{' '}
            {participants.reduce((acc, p) => acc + p.busySlots.length, 0)} busy slots
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowAddForm((v) => !v)}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-lg border border-slate-200 bg-slate-50 text-slate-800 hover:bg-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
        >
          {showAddForm ? <X className="w-3.5 h-3.5" /> : <Plus className="w-3.5 h-3.5" />}
          {showAddForm ? 'Close' : 'Add person'}
        </button>
      </div>

      {showAddForm && (
        <form onSubmit={handleCreateParticipant} className="px-5 py-4 bg-slate-50/70 border-b border-slate-200 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">Full name</span>
              <input
                type="text"
                value={newName}
                onChange={(e) => {
                  setNewName(e.target.value);
                  setFormError('');
                }}
                placeholder="e.g. Liam O'Connor"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">Time zone</span>
              <select
                value={newTz}
                onChange={(e) => setNewTz(e.target.value)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              >
                {GROUPED_ZONES.map((g) => (
                  <optgroup key={g.region} label={g.region}>
                    {g.items.map((tz) => (
                      <option key={tz.value} value={tz.value}>
                        {tz.label} ({tz.value})
                      </option>
                    ))}
                  </optgroup>
                ))}
              </select>
            </label>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">Work start</span>
              <input
                type="time"
                value={newWorkStart}
                onChange={(e) => setNewWorkStart(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              />
            </label>
            <label className="block">
              <span className="block text-xs font-medium text-slate-700 mb-1">Work end</span>
              <input
                type="time"
                value={newWorkEnd}
                onChange={(e) => setNewWorkEnd(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono tabular-nums bg-white border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
              />
            </label>
          </div>
          {formError && <p className="text-xs text-red-700 font-medium">{formError}</p>}
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => {
                setShowAddForm(false);
                setFormError('');
              }}
              className="px-3 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="submit"
              className="px-4 py-1.5 text-xs font-medium text-white bg-[#0E6251] hover:bg-[#0B4F41] rounded-lg transition-colors cursor-pointer"
            >
              Add participant
            </button>
          </div>
        </form>
      )}

      {participants.length === 0 ? (
        <div className="px-5 py-10 text-center">
          <p className="text-sm font-medium text-slate-800">No participants yet</p>
          <p className="text-xs text-slate-500 mt-1">
            Add people with their time zone and working hours, or load a sample scenario above.
          </p>
        </div>
      ) : (
        <ul className="divide-y divide-slate-200">
          {participants.map((p) => {
            const isOpen = expandedId === p.id;
            const draft = getDraft(p.id);
            const sortedBusy = [...p.busySlots]
              .map((slot, originalIndex) => ({ slot, originalIndex }))
              .sort((a, b) =>
                `${a.slot.date}T${a.slot.start}`.localeCompare(`${b.slot.date}T${b.slot.start}`)
              );

            return (
              <li key={p.id} className="transition-colors">
                <div className="flex items-center justify-between gap-3 px-5 py-3.5 hover:bg-slate-50/70">
                  <button
                    type="button"
                    onClick={() => setExpandedId(isOpen ? null : p.id)}
                    className="flex-1 text-left min-w-0 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0E6251]/30 rounded"
                  >
                    <div className="flex items-baseline gap-2 min-w-0">
                      <span className="text-sm font-semibold text-slate-900 truncate">{p.name}</span>
                      <span className="text-xs text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
                        {p.workStart}–{p.workEnd}
                      </span>
                    </div>
                    <div className="text-xs text-slate-500 mt-0.5 truncate">
                      <span>{p.timezone}</span>
                      <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                      <span className="tabular-nums">
                        {p.busySlots.length} busy {p.busySlots.length === 1 ? 'slot' : 'slots'}
                      </span>
                    </div>
                  </button>
                  <div className="flex items-center gap-1 shrink-0">
                    <button
                      type="button"
                      onClick={() => setExpandedId(isOpen ? null : p.id)}
                      aria-label={isOpen ? `Collapse ${p.name}` : `Edit ${p.name}`}
                      className="p-1.5 text-slate-500 hover:text-slate-800 rounded-md hover:bg-slate-100 cursor-pointer"
                    >
                      {isOpen ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
                    </button>
                    <button
                      type="button"
                      onClick={() => onRemoveParticipant(p.id)}
                      aria-label={`Remove ${p.name}`}
                      className="p-1.5 text-slate-400 hover:text-red-700 rounded-md hover:bg-red-50 cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                {isOpen && (
                  <div className="px-5 pb-5 pt-2 bg-slate-50/40 space-y-4 border-t border-slate-100">
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-3">
                      <label className="sm:col-span-6 block">
                        <span className="block text-xs font-medium text-slate-600 mb-1">Time zone</span>
                        <select
                          value={p.timezone}
                          onChange={(e) => onUpdateParticipant(p.id, { timezone: e.target.value })}
                          className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
                        >
                          {GROUPED_ZONES.map((g) => (
                            <optgroup key={g.region} label={g.region}>
                              {g.items.map((tz) => (
                                <option key={tz.value} value={tz.value}>
                                  {tz.label}
                                </option>
                              ))}
                            </optgroup>
                          ))}
                        </select>
                      </label>
                      <label className="sm:col-span-3 block">
                        <span className="block text-xs font-medium text-slate-600 mb-1">Start</span>
                        <input
                          type="time"
                          value={p.workStart}
                          onChange={(e) => onUpdateParticipant(p.id, { workStart: e.target.value })}
                          className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
                        />
                      </label>
                      <label className="sm:col-span-3 block">
                        <span className="block text-xs font-medium text-slate-600 mb-1">End</span>
                        <input
                          type="time"
                          value={p.workEnd}
                          onChange={(e) => onUpdateParticipant(p.id, { workEnd: e.target.value })}
                          className="w-full px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
                        />
                      </label>
                    </div>

                    <div>
                      <div className="flex items-baseline justify-between mb-2">
                        <span className="text-xs font-medium text-slate-700">Busy slots (local time)</span>
                      </div>

                      {sortedBusy.length > 0 ? (
                        <ul className="divide-y divide-slate-200/80 border-y border-slate-200/80 bg-white">
                          {sortedBusy.map(({ slot, originalIndex }) => (
                            <li
                              key={`${slot.date}-${slot.start}-${slot.end}-${originalIndex}`}
                              className="flex items-center justify-between gap-2 px-3 py-2 text-xs"
                            >
                              <div className="min-w-0 truncate">
                                <span className="font-medium text-slate-800">{slot.title || 'Busy'}</span>
                                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                                <span className="text-slate-500">{formatReadableDate(slot.date)}</span>
                                <span aria-hidden="true" className="mx-1.5 text-slate-300">·</span>
                                <span className="font-mono tabular-nums text-slate-700">
                                  {slot.start}–{slot.end}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => onRemoveBusySlot(p.id, originalIndex)}
                                aria-label={`Remove ${slot.title || 'busy slot'}`}
                                className="p-1 text-slate-400 hover:text-red-700 rounded cursor-pointer shrink-0"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <p className="text-xs text-slate-500 py-2">No busy slots added yet.</p>
                      )}

                      <form onSubmit={(e) => handleAddBusy(e, p.id)} className="mt-3 space-y-2">
                        <div className="grid grid-cols-12 gap-2">
                          <input
                            type="text"
                            value={draft.title}
                            onChange={(e) => setDraft(p.id, { title: e.target.value })}
                            placeholder="Label (e.g. Standup)"
                            className="col-span-12 sm:col-span-5 px-2.5 py-1.5 text-xs bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
                          />
                          <input
                            type="date"
                            value={draft.date}
                            min={defaultDate}
                            max={endDate}
                            onChange={(e) => setDraft(p.id, { date: e.target.value })}
                            className="col-span-12 sm:col-span-4 px-2 py-1.5 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
                          />
                          <button
                            type="submit"
                            className="col-span-12 sm:col-span-3 px-2.5 py-1.5 text-xs font-medium text-[#0E6251] bg-white border border-[#0E6251]/30 hover:bg-[#0E6251]/5 rounded-md transition-colors whitespace-nowrap cursor-pointer"
                          >
                            Add busy
                          </button>
                        </div>
                        <div className="flex items-center gap-2">
                          <input
                            type="time"
                            value={draft.start}
                            onChange={(e) => setDraft(p.id, { start: e.target.value })}
                            aria-label="Busy slot start time"
                            className="px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
                          />
                          <span className="text-xs text-slate-400">to</span>
                          <input
                            type="time"
                            value={draft.end}
                            onChange={(e) => setDraft(p.id, { end: e.target.value })}
                            aria-label="Busy slot end time"
                            className="px-2 py-1 text-xs font-mono tabular-nums bg-white border border-slate-200 rounded-md focus:outline-none focus:ring-2 focus:ring-[#0E6251]/25 focus:border-[#0E6251]"
                          />
                        </div>
                      </form>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

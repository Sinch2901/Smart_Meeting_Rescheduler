export type EngineKind = 'python' | 'cpp';

export interface BusySlot {
  id?: string;
  date: string;
  start: string;
  end: string;
  title: string;
}

export interface Participant {
  id: string;
  name: string;
  timezone: string;
  workStart: string;
  workEnd: string;
  busySlots: BusySlot[];
}

export interface SampleScenario {
  id: string;
  name: string;
  description: string;
  meetingDurationMinutes: number;
  startDate: string;
  endDate: string;
  stepMinutes: number;
  flexMinutes: number;
  participants: Participant[];
}

export type SlotStatus = 'core' | 'early' | 'late' | 'weekend' | 'busy' | 'outside';

export interface EvaluatedParticipant {
  participantId: string;
  name: string;
  timezone: string;
  localDate: string;
  localEndDate: string;
  localDayName: string;
  localStart: string;
  localEnd: string;
  tzAbbr: string;
  utcOffsetMinutes: number;
  utcOffset: string;
  dayOffsetFromUtc: number;
  status: SlotStatus;
  statusLabel: string;
  isAvailable: boolean;
  isCore: boolean;
  isEarly: boolean;
  isLate: boolean;
  isWeekend: boolean;
  crossesDst: boolean;
  clashReason: string;
  clashingBusy: string[];
  minsBeforeWork: number;
  minsAfterWork: number;
  comfortScore: number;
  flags: string[];
  workHours: string;
}

export interface Suggestion {
  rank: number;
  utcStart: string;
  utcEnd: string;
  durationMinutes: number;
  score: number;
  availableCount: number;
  totalParticipants: number;
  coreCount: number;
  earlyLateCount: number;
  fairnessSpread: number;
  avgComfort: number;
  isFallback: boolean;
  reasons: string[];
  warnings: string[];
  participants: EvaluatedParticipant[];
}

export interface DstTransition {
  timezone: string;
  utcTimestamp: string;
  localDate: string;
  localTime: string;
  fromOffsetMinutes: number;
  toOffsetMinutes: number;
  fromOffset: string;
  toOffset: string;
  fromAbbr: string;
  toAbbr: string;
  shiftMinutes: number;
  direction: 'forward' | 'back';
  summary: string;
}

export interface TimelineStatusItem {
  participantId: string;
  status: SlotStatus;
  localDate: string;
  localStart: string;
  localEnd: string;
  tzAbbr: string;
  clashReason: string;
  crossesDst: boolean;
}

export interface TimelineSlot {
  utcStart: string;
  utcEnd: string;
  availableCount: number;
  coreCount: number;
  totalParticipants: number;
  score: number;
  statuses: TimelineStatusItem[];
}

export interface ScheduleResponse {
  engine: EngineKind;
  engineVersion: string;
  executionMs: number;
  hasFullOverlap: boolean;
  totalParticipants: number;
  durationMinutes: number;
  stepMinutes: number;
  flexMinutes: number;
  startDate: string;
  endDate: string;
  evaluatedSlots: number;
  fullOverlapSlots: number;
  suggestions: Suggestion[];
  fallbackSuggestions: Suggestion[];
  dstTransitions: DstTransition[];
  dstAdjustments: string[];
  timeline: TimelineSlot[];
}

export interface TestCaseResult {
  name: string;
  passed: boolean;
  durationMs: number;
  message: string;
}

export interface TestSuiteResponse {
  engine: EngineKind;
  engineVersion: string;
  total: number;
  passed: number;
  failed: number;
  durationMs: number;
  wallMs: number;
  cases: TestCaseResult[];
}

export interface ParityCheckItem {
  label: string;
  python: string;
  cpp: string;
  match: boolean;
}

export interface ParityResponse {
  allMatch: boolean;
  pythonMs: number;
  cppMs: number;
  checks: ParityCheckItem[];
}

export interface SourceFileMeta {
  key: string;
  label: string;
  language: string;
}

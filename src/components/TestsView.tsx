import { useEffect, useState } from 'react';
import { Check, Play, XCircle } from 'lucide-react';
import type { ParityResponse, Participant, TestSuiteResponse } from '../types';

interface TestsViewProps {
  participants: Participant[];
  meetingDurationMinutes: number;
  startDate: string;
  endDate: string;
  stepMinutes: number;
  flexMinutes: number;
}

function prettifyTestName(name: string): string {
  return name
    .replace(/^test_/, '')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function TestsView({
  participants,
  meetingDurationMinutes,
  startDate,
  endDate,
  stepMinutes,
  flexMinutes,
}: TestsViewProps) {
  const [pyTests, setPyTests] = useState<TestSuiteResponse | null>(null);
  const [cppTests, setCppTests] = useState<TestSuiteResponse | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [parity, setParity] = useState<ParityResponse | null>(null);
  const [parityLoading, setParityLoading] = useState(false);

  const runBothSuites = async () => {
    setRunning(true);
    setError(null);
    try {
      const [pyRes, cppRes] = await Promise.all([
        fetch('/api/tests?engine=python').then((r) => r.json()),
        fetch('/api/tests?engine=cpp').then((r) => r.json()),
      ]);
      if (pyRes.error) throw new Error(pyRes.error);
      if (cppRes.error) throw new Error(cppRes.error);
      setPyTests(pyRes);
      setCppTests(cppRes);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to run tests.');
    } finally {
      setRunning(false);
    }
  };

  const runParityCheck = async () => {
    setParityLoading(true);
    setError(null);
    try {
      const resp = await fetch('/api/parity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          participants,
          meetingDurationMinutes,
          startDate,
          endDate,
          stepMinutes,
          flexMinutes,
        }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error || 'Parity check failed.');
      setParity(data);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Parity check failed.');
    } finally {
      setParityLoading(false);
    }
  };

  useEffect(() => {
    runBothSuites();
  }, []);

  const suites = [pyTests, cppTests].filter((s): s is TestSuiteResponse => s !== null);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Automated scheduling tests</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Executes the real Python 3 unittest suite and compiled C++20 test binary covering DST transitions, clashes, offsets, and ranking.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={runParityCheck}
            disabled={parityLoading}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            {parityLoading ? 'Checking…' : 'Check Python/C++ parity'}
          </button>
          <button
            type="button"
            onClick={runBothSuites}
            disabled={running}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-white bg-[#0E6251] hover:bg-[#0B4F41] rounded-lg transition-colors whitespace-nowrap cursor-pointer disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5" aria-hidden="true" />
            {running ? 'Running…' : 'Run all tests'}
          </button>
        </div>
      </div>

      {error && (
        <div className="bg-red-50 border border-red-200 rounded-xl px-4 py-3 text-xs text-red-800">
          {error}
        </div>
      )}

      {/* Parity Check Output */}
      {parity && (
        <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 px-5 py-3.5 border-b border-slate-200">
            <div className="flex items-center gap-2">
              {parity.allMatch ? (
                <Check className="w-4 h-4 text-emerald-700" aria-hidden="true" />
              ) : (
                <XCircle className="w-4 h-4 text-red-700" aria-hidden="true" />
              )}
              <h3 className="text-sm font-semibold text-slate-900">
                {parity.allMatch ? 'Python 3 and C++20 match on your current schedule' : 'Engine mismatch detected'}
              </h3>
            </div>
            <span className="text-xs font-mono tabular-nums text-slate-500">
              Python {parity.pythonMs} ms · C++20 {parity.cppMs} ms
            </span>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-100 text-slate-500 font-medium">
                  <th className="py-2.5 pl-5 pr-3">Check</th>
                  <th className="py-2.5 px-3">Python 3</th>
                  <th className="py-2.5 px-3">C++20</th>
                  <th className="py-2.5 pl-3 pr-5 text-right">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {parity.checks.map((c) => (
                  <tr key={c.label}>
                    <td className="py-2.5 pl-5 pr-3 font-medium text-slate-900 whitespace-nowrap">{c.label}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">{c.python}</td>
                    <td className="py-2.5 px-3 font-mono tabular-nums text-slate-600">{c.cpp}</td>
                    <td className="py-2.5 pl-3 pr-5 text-right font-medium">
                      {c.match ? (
                        <span className="text-emerald-800">Match</span>
                      ) : (
                        <span className="text-red-700">Differs</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {/* Side-by-side Python and C++ suite results */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {running && suites.length === 0 && (
          <>
            {[1, 2].map((n) => (
              <div key={n} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3 animate-pulse">
                <div className="h-5 w-40 bg-slate-200 rounded" />
                <div className="h-64 w-full bg-slate-100 rounded" />
              </div>
            ))}
          </>
        )}
        {suites.map((suite) => (
          <section key={suite.engine} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="flex items-baseline justify-between gap-2 px-5 py-4 border-b border-slate-200">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  {suite.engine === 'python' ? 'Python 3 suite' : 'C++20 suite'}
                </h3>
                <p className="text-xs text-slate-500 mt-0.5 tabular-nums">
                  {suite.engineVersion} · {suite.durationMs} ms internal
                </p>
              </div>
              <span
                className={`text-xs font-semibold tabular-nums ${
                  suite.failed === 0 ? 'text-emerald-800' : 'text-red-700'
                }`}
              >
                {suite.passed}/{suite.total} passed
              </span>
            </div>
            <ul className="divide-y divide-slate-100">
              {suite.cases.map((tc) => (
                <li key={tc.name} className="flex items-start justify-between gap-3 px-5 py-2.5 text-xs">
                  <div className="flex items-start gap-2 min-w-0">
                    {tc.passed ? (
                      <Check className="w-3.5 h-3.5 text-emerald-700 shrink-0 mt-0.5" aria-hidden="true" />
                    ) : (
                      <XCircle className="w-3.5 h-3.5 text-red-700 shrink-0 mt-0.5" aria-hidden="true" />
                    )}
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800">{prettifyTestName(tc.name)}</div>
                      {!tc.passed && <div className="text-red-700 mt-0.5">{tc.message}</div>}
                    </div>
                  </div>
                  <span className="font-mono tabular-nums text-slate-500 shrink-0">{tc.durationMs} ms</span>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  );
}

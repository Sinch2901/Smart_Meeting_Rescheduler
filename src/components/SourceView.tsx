import { useEffect, useState } from 'react';
import { Check, Copy, Download } from 'lucide-react';
import type { SourceFileMeta } from '../types';

export function SourceView() {
  const [files, setFiles] = useState<SourceFileMeta[]>([]);
  const [selectedKey, setSelectedKey] = useState<string>('scheduler.py');
  const [content, setContent] = useState<string>('');
  const [language, setLanguage] = useState<string>('Python 3');
  const [loading, setLoading] = useState<boolean>(false);
  const [copied, setCopied] = useState<boolean>(false);

  useEffect(() => {
    fetch('/api/source')
      .then((r) => r.json())
      .then((d) => {
        if (Array.isArray(d.files)) setFiles(d.files);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!selectedKey) return;
    setLoading(true);
    fetch(`/api/source?file=${encodeURIComponent(selectedKey)}`)
      .then((r) => r.json())
      .then((d) => {
        setContent(d.content ?? '');
        setLanguage(d.language ?? '');
      })
      .catch(() => setContent(''))
      .finally(() => setLoading(false));
  }, [selectedKey]);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(content);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      setCopied(false);
    }
  };

  const handleDownload = () => {
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = selectedKey;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h2 className="text-lg font-semibold text-slate-900">Scheduling engine source</h2>
          <p className="text-xs text-slate-500 mt-0.5">
            Pure deterministic code — zero AI calls. Inspect, copy, or download the standalone Python 3 and C++20 implementations and tests.
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={handleCopy}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white hover:bg-slate-50 border border-slate-200 rounded-lg cursor-pointer"
          >
            {copied ? <Check className="w-3.5 h-3.5 text-emerald-700" aria-hidden="true" /> : <Copy className="w-3.5 h-3.5" aria-hidden="true" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
          <button
            type="button"
            onClick={handleDownload}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-[#0E6251] bg-white hover:bg-[#0E6251]/5 border border-[#0E6251]/30 rounded-lg cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" aria-hidden="true" />
            Download
          </button>
        </div>
      </div>

      <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="flex items-center justify-between gap-3 px-4 py-2.5 border-b border-slate-200 bg-slate-50/70 overflow-x-auto">
          <div className="flex items-center gap-1">
            {files.map((f) => (
              <button
                key={f.key}
                type="button"
                onClick={() => setSelectedKey(f.key)}
                className={`px-3 py-1.5 text-xs font-mono rounded-md transition-colors whitespace-nowrap shrink-0 cursor-pointer ${
                  selectedKey === f.key
                    ? 'bg-white text-slate-900 shadow-sm font-medium'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <span className="text-xs text-slate-500 whitespace-nowrap shrink-0 hidden sm:inline">
            {language}
          </span>
        </div>

        <div className="overflow-auto thin-scroll max-h-[640px] bg-slate-950 text-slate-100 p-5">
          {loading ? (
            <p className="text-xs text-slate-400 font-mono">Loading {selectedKey}…</p>
          ) : (
            <pre className="text-xs font-mono leading-relaxed whitespace-pre tabular-nums">
              <code>{content}</code>
            </pre>
          )}
        </div>
      </section>
    </div>
  );
}

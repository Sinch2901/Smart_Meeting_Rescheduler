import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer as createViteServer } from 'vite';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const ENGINES_DIR = path.resolve(__dirname, 'engines');
const PY_SCHEDULER = path.join(ENGINES_DIR, 'scheduler.py');
const PY_TESTS = path.join(ENGINES_DIR, 'test_scheduler.py');
const CPP_SCHEDULER_SRC = path.join(ENGINES_DIR, 'scheduler.cpp');
const CPP_TESTS_SRC = path.join(ENGINES_DIR, 'test_scheduler.cpp');
const CPP_SCHEDULER_BIN = path.join(ENGINES_DIR, 'scheduler_bin');
const CPP_TESTS_BIN = path.join(ENGINES_DIR, 'test_scheduler_bin');
const SAMPLES_PATH = path.join(ENGINES_DIR, 'samples.json');

const ALLOWED_SOURCE_FILES: Record<string, { label: string; language: string; path: string }> = {
  'scheduler.py': { label: 'scheduler.py', language: 'Python 3', path: PY_SCHEDULER },
  'test_scheduler.py': { label: 'test_scheduler.py', language: 'Python 3', path: PY_TESTS },
  'scheduler.cpp': { label: 'scheduler.cpp', language: 'C++20', path: CPP_SCHEDULER_SRC },
  'test_scheduler.cpp': { label: 'test_scheduler.cpp', language: 'C++20', path: CPP_TESTS_SRC },
  'samples.json': { label: 'samples.json', language: 'JSON', path: SAMPLES_PATH },
};

function runProcess(
  command: string,
  args: string[],
  stdinData?: string,
  timeoutMs = 10000
): Promise<{ stdout: string; stderr: string; elapsedMs: number }> {
  return new Promise((resolve, reject) => {
    const start = process.hrtime.bigint();
    const child = execFile(
      command,
      args,
      { timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout, stderr) => {
        const elapsedMs = Number(process.hrtime.bigint() - start) / 1e6;
        if (err) {
          const message = stderr?.trim() || err.message || 'Engine execution failed';
          reject(new Error(message));
          return;
        }
        resolve({ stdout, stderr, elapsedMs: Math.round(elapsedMs * 100) / 100 });
      }
    );
    if (stdinData !== undefined && child.stdin) {
      child.stdin.write(stdinData);
      child.stdin.end();
    }
  });
}

async function ensureCppBinaries(): Promise<void> {
  if (!fs.existsSync(CPP_SCHEDULER_BIN) && fs.existsSync(CPP_SCHEDULER_SRC)) {
    await runProcess('g++', ['-std=c++20', '-O2', CPP_SCHEDULER_SRC, '-o', CPP_SCHEDULER_BIN], undefined, 30000);
  }
  if (!fs.existsSync(CPP_TESTS_BIN) && fs.existsSync(CPP_TESTS_SRC)) {
    await runProcess('g++', ['-std=c++20', '-O2', CPP_TESTS_SRC, '-o', CPP_TESTS_BIN], undefined, 30000);
  }
}

function validateSchedulePayload(body: unknown): Record<string, unknown> {
  if (!body || typeof body !== 'object') {
    throw new Error('Request body must be a JSON object.');
  }
  const data = body as Record<string, unknown>;
  const participants = Array.isArray(data.participants) ? data.participants : [];
  if (participants.length > 20) {
    throw new Error('At most 20 participants are supported.');
  }
  const sanitizedParticipants = participants.map((raw, idx) => {
    if (!raw || typeof raw !== 'object') {
      throw new Error(`Invalid participant at index ${idx}.`);
    }
    const p = raw as Record<string, unknown>;
    const busyRaw = Array.isArray(p.busySlots) ? p.busySlots : [];
    return {
      id: String(p.id ?? `p-${idx + 1}`).slice(0, 64),
      name: String(p.name ?? `Participant ${idx + 1}`).slice(0, 80),
      timezone: String(p.timezone ?? 'UTC').slice(0, 64),
      workStart: String(p.workStart ?? '09:00').slice(0, 5),
      workEnd: String(p.workEnd ?? '17:00').slice(0, 5),
      busySlots: busyRaw.slice(0, 60).map((b) => {
        const bs = (b ?? {}) as Record<string, unknown>;
        return {
          date: String(bs.date ?? '').slice(0, 10),
          start: String(bs.start ?? '09:00').slice(0, 5),
          end: String(bs.end ?? '10:00').slice(0, 5),
          title: String(bs.title ?? 'Busy').slice(0, 80),
        };
      }),
    };
  });

  return {
    meetingDurationMinutes: Number(data.meetingDurationMinutes ?? 60),
    startDate: String(data.startDate ?? '2026-05-11').slice(0, 10),
    endDate: String(data.endDate ?? data.startDate ?? '2026-05-13').slice(0, 10),
    stepMinutes: Number(data.stepMinutes ?? 30),
    flexMinutes: Number(data.flexMinutes ?? 60),
    includeTimeline: data.includeTimeline !== false,
    maxSuggestions: Math.min(5, Math.max(1, Number(data.maxSuggestions ?? 3))),
    participants: sanitizedParticipants,
  };
}

async function executeEngine(engine: 'python' | 'cpp', payload: Record<string, unknown>) {
  const input = JSON.stringify(payload);
  if (engine === 'cpp') {
    await ensureCppBinaries();
    const { stdout, elapsedMs } = await runProcess(CPP_SCHEDULER_BIN, [], input);
    const parsed = JSON.parse(stdout);
    return { ...parsed, executionMs: elapsedMs };
  }
  const { stdout, elapsedMs } = await runProcess('python3', [PY_SCHEDULER], input);
  const parsed = JSON.parse(stdout);
  return { ...parsed, executionMs: elapsedMs };
}

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.get('/api/samples', (_req, res) => {
    try {
      const content = fs.readFileSync(SAMPLES_PATH, 'utf8');
      res.type('application/json').send(content);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load samples.' });
    }
  });

  app.post('/api/schedule', async (req, res) => {
    try {
      const engine = req.body?.engine === 'cpp' ? 'cpp' : 'python';
      const payload = validateSchedulePayload(req.body);
      const result = await executeEngine(engine, payload);
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Scheduling error.' });
    }
  });

  app.post('/api/parity', async (req, res) => {
    try {
      const payload = validateSchedulePayload({ ...req.body, includeTimeline: false });
      const [pyRes, cppRes] = await Promise.all([
        executeEngine('python', payload),
        executeEngine('cpp', payload),
      ]);
      const pyList = pyRes.hasFullOverlap ? pyRes.suggestions : pyRes.fallbackSuggestions;
      const cppList = cppRes.hasFullOverlap ? cppRes.suggestions : cppRes.fallbackSuggestions;

      const checks = [
        {
          label: 'Full overlap availability',
          python: String(pyRes.hasFullOverlap),
          cpp: String(cppRes.hasFullOverlap),
          match: pyRes.hasFullOverlap === cppRes.hasFullOverlap,
        },
        {
          label: 'Total free slots found',
          python: String(pyRes.fullOverlapSlots),
          cpp: String(cppRes.fullOverlapSlots),
          match: pyRes.fullOverlapSlots === cppRes.fullOverlapSlots,
        },
        {
          label: 'DST transitions detected',
          python: String(pyRes.dstTransitions.length),
          cpp: String(cppRes.dstTransitions.length),
          match: JSON.stringify(pyRes.dstTransitions) === JSON.stringify(cppRes.dstTransitions),
        },
        {
          label: 'Top 3 UTC timestamps & scores',
          python: pyList.map((x: { utcStart: string; score: number }) => `${x.utcStart} (${x.score})`).join(', ') || 'None',
          cpp: cppList.map((x: { utcStart: string; score: number }) => `${x.utcStart} (${x.score})`).join(', ') || 'None',
          match:
            pyList.length === cppList.length &&
            pyList.every(
              (a: { utcStart: string; score: number }, i: number) =>
                a.utcStart === cppList[i].utcStart && Math.abs(a.score - cppList[i].score) < 0.02
            ),
        },
      ];

      res.json({
        allMatch: checks.every((c) => c.match),
        pythonMs: pyRes.executionMs,
        cppMs: cppRes.executionMs,
        checks,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Parity check failed.' });
    }
  });

  app.get('/api/tests', async (req, res) => {
    try {
      const engine = req.query.engine === 'cpp' ? 'cpp' : 'python';
      if (engine === 'cpp') {
        await ensureCppBinaries();
        const { stdout, elapsedMs } = await runProcess(CPP_TESTS_BIN, ['--json']);
        const parsed = JSON.parse(stdout);
        res.json({ ...parsed, wallMs: elapsedMs });
        return;
      }
      const { stdout, elapsedMs } = await runProcess('python3', [PY_TESTS, '--json']);
      const parsed = JSON.parse(stdout);
      res.json({ ...parsed, wallMs: elapsedMs });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Test run failed.' });
    }
  });

  app.get('/api/source', (req, res) => {
    const fileKey = String(req.query.file ?? '');
    if (!fileKey) {
      res.json({
        files: Object.entries(ALLOWED_SOURCE_FILES).map(([key, meta]) => ({
          key,
          label: meta.label,
          language: meta.language,
        })),
      });
      return;
    }
    const meta = ALLOWED_SOURCE_FILES[fileKey];
    if (!meta) {
      res.status(404).json({ error: 'Unknown source file.' });
      return;
    }
    try {
      const content = fs.readFileSync(meta.path, 'utf8');
      res.json({ key: fileKey, label: meta.label, language: meta.language, content });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read source file.' });
    }
  });

  const isProd = process.env.NODE_ENV === 'production';
  if (!isProd) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, '0.0.0.0', () => {
    console.log(`Smart Meeting Scheduler listening on http://localhost:${port}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});

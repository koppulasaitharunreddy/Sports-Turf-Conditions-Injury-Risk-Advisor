import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { join, resolve } from 'path';
import { fileURLToPath } from 'url';
import { ensureStore, appendReading, queryReadings, registerField, logMaintenance, rollingAverages, saveLabel } from './store.js';
import { scoreRisk } from './ml.js';

const app = express();
const DEFAULT_PORT = Number(process.env.PORT) || 3000;
const __filename = fileURLToPath(import.meta.url);
const __dirname = __filename.substring(0, __filename.lastIndexOf('/'));
const PROJECT_ROOT = resolve(__dirname, '..', '..');

app.use(cors());
app.use(express.json());
app.use('/ui', express.static(PROJECT_ROOT));

app.get('/health', (_req, res) => res.json({ status: 'ok' }));

app.get('/', (_req, res) => {
  res.type('text/plain').send(
    'Sports Turf Advisor API\n' +
    'Endpoints:\n' +
    '  GET  /health\n' +
    '  POST /api/readings  { ts, fieldId, hardness, moisture, temp }\n' +
    '  GET  /api/readings?fieldId=Field-A&from=ISO&to=ISO\n' +
    '\nOpen the UI at:  http://localhost:PORT/ui/  (replace PORT with actual)'
  );
});

app.post('/api/readings', async (req, res) => {
  try {
    const reading = req.body || {};
  
    if (!reading.ts) reading.ts = new Date().toISOString();
    if (!reading.fieldId) reading.fieldId = 'Field-A';
    ['hardness','moisture','temp'].forEach(k => { if (typeof reading[k] !== 'number') reading[k] = Number(reading[k]); });
    if ([reading.hardness, reading.moisture, reading.temp].some(v => Number.isNaN(v))) {
      return res.status(400).json({ error: 'Invalid numbers' });
    }
    const saved = await appendReading(reading);
    res.json({ status: 'saved', id: saved.id });
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

app.get('/api/readings', async (req, res) => {
  try {
    const { fieldId, from, to } = req.query;
    const rows = await queryReadings({ fieldId, from, to });
    res.json(rows);
  } catch (e) {
    console.error(e);
    res.status(500).json({ error: 'Server error' });
  }
});

app.post('/api/fields', async (req, res) => {
  try {
    const field = req.body || {};
    if (!field.name && !field.fieldId) return res.status(400).json({ error: 'name or fieldId required' });
    const saved = await registerField(field);
    res.json({ status: 'saved', id: saved.id });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.post('/api/maintenance', async (req, res) => {
  try {
    const action = req.body || {};
    if (!action.fieldId || !action.action) return res.status(400).json({ error: 'fieldId and action required' });
    const saved = await logMaintenance(action);
    res.json({ status: 'saved', id: saved.id });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.get('/api/averages', async (req, res) => {
  try {
    const { fieldId, zone, windowMinutes } = req.query;
    const rows = await rollingAverages({ fieldId, zone, windowMinutes: Number(windowMinutes) || 2 });
    res.json(rows);
  } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

app.get('/api/score/latest', async (req, res) => {
  try {
    const { fieldId } = req.query;
    const rows = await queryReadings({ fieldId, from: new Date(Date.now()-60*60*1000).toISOString() });
    const latest = rows[rows.length - 1];
    if (!latest) return res.status(404).json({ error: 'No readings' });
    const s = scoreRisk(latest);
    try { await saveLabel({ readingId: latest.id, fieldId: latest.fieldId, label: s.label, hint: s.hint, prob: Number(s.prob.toFixed(3)) }); } catch {}
    res.json({ id: latest.id, ts: latest.ts, fieldId: latest.fieldId, zone: latest.zone, risk: s.label, hint: s.hint, prob: Number(s.prob.toFixed(3)) });
  } catch (e) { console.error(e); res.status(500).json({ error: 'Server error' }); }
});

async function listenWithRetry(startPort, maxTries = 5) {
  let port = startPort;
  for (let i = 0; i < maxTries; i++) {
    try {
      await new Promise((resolve, reject) => {
        const server = app
          .listen(port, () => {
            console.log(`API listening on http://localhost:${port}`);
            resolve();
          })
          .on('error', (err) => {
            if (err && err.code === 'EADDRINUSE') {
              console.warn(`Port ${port} in use, trying ${port + 1}...`);
              server.close?.();
              reject(err);
            } else {
              reject(err);
            }
          });
      });
      return; 
    } catch (e) {
      if (e.code === 'EADDRINUSE') {
        port = port + 1;
        continue;
      }
      throw e;
    }
  }
  console.error('Failed to bind to a free port. Please set PORT env var.');
}

ensureStore().then(() => listenWithRetry(DEFAULT_PORT));



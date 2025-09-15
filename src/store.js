import { promises as fs } from 'fs';
import { join } from 'path';
import { fileURLToPath } from 'url';
import { nanoid } from 'nanoid';
import { MongoClient } from 'mongodb';

const __filename = fileURLToPath(import.meta.url);
const __dirname = __filename.substring(0, __filename.lastIndexOf('/'));
const DATA_DIR = join(__dirname, '..', 'data');
const DATA_FILE = join(DATA_DIR, 'readings.json');

export async function ensureStore() {
  try { await fs.mkdir(DATA_DIR, { recursive: true }); } catch {}
  try { await fs.access(DATA_FILE); }
  catch { await fs.writeFile(DATA_FILE, '[]', 'utf-8'); }
}

let mongoClient = null;
let mongoDb = null;
let mongoDisabled = false;
async function getDb() {
  if (mongoDb) return mongoDb;
  if (mongoDisabled) return null;
  const uri = process.env.MONGODB_URI;
  if (!uri) return null;
  try {
    const insecure = String(process.env.MONGODB_TLS_INSECURE || '').toLowerCase() === 'true';
    mongoClient = new MongoClient(uri, {
      serverSelectionTimeoutMS: 5000,
      serverApi: { version: '1', strict: true, deprecationErrors: true },
      tlsAllowInvalidCertificates: insecure
    });
    await mongoClient.connect();
    const dbName = process.env.MONGODB_DB || 'sports_turf';
    mongoDb = mongoClient.db(dbName);
    await mongoDb.command({ ping: 1 });
    return mongoDb;
  } catch (e) {
    console.warn('MongoDB unavailable, falling back to file storage. Reason:', e?.message || e);
    mongoDisabled = true;
    return null;
  }
}

export async function appendReading(reading) {
  const db = await getDb();
  const row = { id: nanoid(10), ...reading };
  if (db) {
    // Ensure timestamp stored as Date for time-based queries/aggregations
    try { row.ts = new Date(row.ts); } catch {}
    await db.collection('readings').insertOne(row);
  } else {
    const all = JSON.parse(await fs.readFile(DATA_FILE, 'utf-8'));
    all.push(row);
    await fs.writeFile(DATA_FILE, JSON.stringify(all, null, 2), 'utf-8');
  }
  return row;
}

export async function queryReadings({ fieldId, from, to } = {}) {
  const db = await getDb();
  if (db) {
    const query = {};
    if (fieldId) query.fieldId = fieldId;
    if (from || to) query.ts = {};
    if (from) query.ts.$gte = new Date(from);
    if (to) query.ts.$lte = new Date(to);
    // Optional zone filter supported if provided
    if (arguments[0] && arguments[0].zone) query.zone = arguments[0].zone;
    const rows = await db.collection('readings').find(query).sort({ ts: 1 }).toArray();
    return rows;
  } else {
    const all = JSON.parse(await fs.readFile(DATA_FILE, 'utf-8'));
    let rows = all;
    if (fieldId) rows = rows.filter(r => r.fieldId === fieldId);
    if (arguments[0] && arguments[0].zone) rows = rows.filter(r => r.zone === arguments[0].zone);
    if (from) rows = rows.filter(r => new Date(r.ts) >= new Date(from));
    if (to) rows = rows.filter(r => new Date(r.ts) <= new Date(to));
    rows.sort((a,b) => new Date(a.ts) - new Date(b.ts));
    return rows;
  }
}

export async function registerField(field) {
  const db = await getDb();
  const doc = { id: nanoid(8), createdAt: new Date(), ...field };
  if (db) {
    await db.collection('fields').insertOne(doc);
  } else {
    const p = join(DATA_DIR, 'fields.json');
    let all = [];
    try { all = JSON.parse(await fs.readFile(p, 'utf-8')); } catch {}
    all.push(doc);
    await fs.writeFile(p, JSON.stringify(all, null, 2), 'utf-8');
  }
  return doc;
}

export async function logMaintenance(action) {
  const db = await getDb();
  const doc = { id: nanoid(8), ts: new Date(), ...action };
  if (db) {
    await db.collection('maintenance').insertOne(doc);
  } else {
    const p = join(DATA_DIR, 'maintenance.json');
    let all = [];
    try { all = JSON.parse(await fs.readFile(p, 'utf-8')); } catch {}
    all.push(doc);
    await fs.writeFile(p, JSON.stringify(all, null, 2), 'utf-8');
  }
  return doc;
}

export async function rollingAverages({ fieldId, zone, windowMinutes = 2 }) {
  const db = await getDb();
  const since = new Date(Date.now() - windowMinutes * 60 * 1000);
  const match = { ts: { $gte: since } };
  if (fieldId) match.fieldId = fieldId;
  if (zone) match.zone = zone;
  if (db) {
    const pipeline = [
      { $match: match },
      { $group: {
          _id: { fieldId: '$fieldId', zone: { $ifNull: ['$zone', 'All'] } },
          hardnessAvg: { $avg: '$hardness' },
          moistureAvg: { $avg: '$moisture' },
          tempAvg: { $avg: '$temp' },
          count: { $sum: 1 }
      }},
      { $project: { _id: 0, fieldId: '$_id.fieldId', zone: '$_id.zone', hardnessAvg: 1, moistureAvg: 1, tempAvg: 1, count:1 } }
    ];
    return await db.collection('readings').aggregate(pipeline).toArray();
  } else {
    const all = JSON.parse(await fs.readFile(DATA_FILE, 'utf-8'));
    const rows = all.filter(r => new Date(r.ts) >= since && (!fieldId || r.fieldId === fieldId) && (!zone || r.zone === zone));
    const key = r => `${r.fieldId}|${r.zone || 'All'}`;
    const map = new Map();
    for (const r of rows) {
      const k = key(r);
      const acc = map.get(k) || { fieldId: r.fieldId, zone: r.zone || 'All', hardnessSum:0, moistureSum:0, tempSum:0, count:0 };
      acc.hardnessSum += r.hardness; acc.moistureSum += r.moisture; acc.tempSum += r.temp; acc.count++;
      map.set(k, acc);
    }
    return Array.from(map.values()).map(a => ({ fieldId: a.fieldId, zone: a.zone, hardnessAvg: a.hardnessSum/a.count, moistureAvg: a.moistureSum/a.count, tempAvg: a.tempSum/a.count, count: a.count }));
  }
}

export async function saveLabel({ readingId, fieldId, label, hint, prob }) {
  const db = await getDb();
  const doc = { id: nanoid(8), readingId, fieldId, label, hint, prob, ts: new Date() };
  if (db) {
    await db.collection('labels').insertOne(doc);
  } else {
    const p = join(DATA_DIR, 'labels.json');
    let all = [];
    try { all = JSON.parse(await fs.readFile(p, 'utf-8')); } catch {}
    all.push(doc);
    await fs.writeFile(p, JSON.stringify(all, null, 2), 'utf-8');
  }
  return doc;
}






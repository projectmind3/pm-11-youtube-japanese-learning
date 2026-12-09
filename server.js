'use strict';
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const PORT = Number(process.env.PORT) || 3000;
const DB_FILE = process.env.DATABASE_FILE || path.join(__dirname, 'data', 'app.db');
const PUBLIC_DIR = path.join(__dirname, 'public');
const MAX_MD_BYTES = 2 * 1024 * 1024;
const MAX_BODY_BYTES = 3 * 1024 * 1024;
const SCHEMA_VERSION = 2;

if (DB_FILE !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(DB_FILE)), { recursive: true });
const db = new DatabaseSync(DB_FILE);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec(`CREATE TABLE IF NOT EXISTS records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  md_name TEXT NOT NULL DEFAULT '',
  md_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);
db.exec(`CREATE TABLE IF NOT EXISTS highlights (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  record_id INTEGER NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  start_offset INTEGER NOT NULL,
  end_offset INTEGER NOT NULL,
  text TEXT NOT NULL,
  created_at TEXT NOT NULL
)`);
// 以后改表：只用 ALTER TABLE，并按 user_version 只执行一次（绝不删除已有数据）
const currentVersion = db.prepare('PRAGMA user_version').get().user_version;
if (currentVersion < SCHEMA_VERSION) db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);

const stmts = {
  list: db.prepare("SELECT id, name, url, md_name, (md_text <> '') AS has_md, updated_at FROM records ORDER BY updated_at DESC, id DESC"),
  get: db.prepare('SELECT * FROM records WHERE id = ?'),
  insert: db.prepare('INSERT INTO records (name, url, md_name, md_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)'),
  update: db.prepare('UPDATE records SET name = ?, url = ?, md_name = ?, md_text = ?, updated_at = ? WHERE id = ?'),
  del: db.prepare('DELETE FROM records WHERE id = ?'),
  highlights: db.prepare('SELECT id, start_offset, end_offset, text, created_at FROM highlights WHERE record_id = ? ORDER BY start_offset, id'),
  addHighlight: db.prepare('INSERT INTO highlights (record_id, start_offset, end_offset, text, created_at) VALUES (?, ?, ?, ?, ?)'),
  deleteHighlight: db.prepare('DELETE FROM highlights WHERE record_id = ? AND id = ?'),
  clearHighlights: db.prepare('DELETE FROM highlights WHERE record_id = ?'),
};

const digest = (text) => crypto.createHash('sha256').update(text).digest('hex');
const highlight = (h) => ({ id: Number(h.id), start: h.start_offset, end: h.end_offset, text: h.text, createdAt: h.created_at });
const full = (r) => ({
  id: Number(r.id), name: r.name, url: r.url, mdName: r.md_name, mdText: r.md_text,
  createdAt: r.created_at, updatedAt: r.updated_at, mdHash: digest(r.md_text),
  highlights: stmts.highlights.all(r.id).map(highlight),
});

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

function sendJson(res, status, body) {
  const data = Buffer.from(JSON.stringify(body), 'utf8');
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': data.length });
  res.end(data);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let failed = false;
    req.on('data', (c) => {
      if (failed) return;
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        failed = true;
        chunks.length = 0;
        reject(new HttpError(413, '请求内容过大'));
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => { if (!failed) resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', (e) => { if (!failed) reject(e); });
  });
}

function validUrl(value) {
  if (value === '') return true;
  let u;
  try { u = new URL(value); } catch { return false; }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') return false;
  const h = u.hostname.toLowerCase();
  return ['youtube.com', 'youtu.be'].some((d) => h === d || h.endsWith('.' + d));
}

function parseRecord(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new HttpError(400, '请求内容不是有效的 JSON'); }
  if (data === null || typeof data !== 'object' || Array.isArray(data)) throw new HttpError(400, '请求内容必须是 JSON 对象');
  const out = {};
  for (const k of ['name', 'url', 'mdName', 'mdText']) {
    const v = data[k] === undefined ? '' : data[k];
    if (typeof v !== 'string') throw new HttpError(400, `字段 ${k} 必须是字符串`);
    out[k] = v;
  }
  out.url = out.url.trim();
  if (!validUrl(out.url)) throw new HttpError(400, '视频链接必须是 YouTube 的 http/https 链接');
  if (Buffer.byteLength(out.mdText, 'utf8') > MAX_MD_BYTES) throw new HttpError(413, 'md 内容超过 2MB 上限');
  return out;
}

function findRecord(idStr) {
  if (!/^[1-9]\d{0,15}$/.test(idStr)) throw new HttpError(404, '记录不存在');
  const row = stmts.get.get(Number(idStr));
  if (!row) throw new HttpError(404, '记录不存在');
  return row;
}

async function handleApi(req, res, pathname) {
  const parts = pathname.split('/').filter(Boolean); // ['api', 'records', id?]
  if (parts[1] !== 'records' || parts.length > 5) throw new HttpError(404, '接口不存在');
  const method = req.method;
  if (parts.length === 2) {
    if (method === 'GET') {
      return sendJson(res, 200, stmts.list.all().map((r) => ({
        id: Number(r.id), name: r.name, url: r.url, mdName: r.md_name,
        hasMd: !!r.has_md, updatedAt: r.updated_at,
      })));
    }
    if (method === 'POST') {
      const rec = parseRecord(await readBody(req));
      const now = new Date().toISOString();
      const info = stmts.insert.run(rec.name, rec.url, rec.mdName, rec.mdText, now, now);
      return sendJson(res, 201, full(stmts.get.get(Number(info.lastInsertRowid))));
    }
    throw new HttpError(405, '不支持的请求方法');
  }
  const idStr = parts[2];
  if (parts.length > 3) {
    if (parts[3] !== 'highlights') throw new HttpError(404, '接口不存在');
    if (parts.length === 4 && method === 'POST') {
      let data;
      try { data = JSON.parse(await readBody(req)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, '请求内容不是有效的 JSON'); }
      const row = findRecord(idStr);
      if (!data || typeof data !== 'object' || Array.isArray(data) || !Number.isSafeInteger(data.start) || !Number.isSafeInteger(data.end) || data.start < 0 || data.end <= data.start || typeof data.text !== 'string' || data.text.length !== data.end - data.start || data.text.length > MAX_MD_BYTES || typeof data.mdHash !== 'string') throw new HttpError(400, '重点位置或文字无效');
      if (!row.md_text || data.mdHash !== digest(row.md_text)) throw new HttpError(409, '翻译已更改，请刷新后重试');
      if (stmts.highlights.all(row.id).some((h) => data.start < h.end_offset && data.end > h.start_offset)) throw new HttpError(409, '所选文字与已有重点重叠，请重新选择');
      const info = stmts.addHighlight.run(row.id, data.start, data.end, data.text, new Date().toISOString());
      return sendJson(res, 201, highlight(stmts.highlights.all(row.id).find((h) => h.id === Number(info.lastInsertRowid))));
    }
    if (parts.length === 5 && method === 'DELETE') {
      const row = findRecord(idStr);
      if (!/^[1-9]\d{0,15}$/.test(parts[4]) || !stmts.deleteHighlight.run(row.id, Number(parts[4])).changes) throw new HttpError(404, '重点不存在');
      return sendJson(res, 200, { ok: true });
    }
    throw new HttpError(405, '不支持的请求方法');
  }
  if (method === 'GET') return sendJson(res, 200, full(findRecord(idStr)));
  if (method === 'PUT') {
    const row = findRecord(idStr);
    const rec = parseRecord(await readBody(req));
    db.exec('BEGIN');
    try {
      if (row.md_text !== rec.mdText) stmts.clearHighlights.run(row.id);
      stmts.update.run(rec.name, rec.url, rec.mdName, rec.mdText, new Date().toISOString(), row.id);
      db.exec('COMMIT');
    } catch (e) { db.exec('ROLLBACK'); throw e; }
    return sendJson(res, 200, full(stmts.get.get(row.id)));
  }
  if (method === 'DELETE') {
    const row = findRecord(idStr);
    stmts.del.run(row.id);
    return sendJson(res, 200, { ok: true });
  }
  throw new HttpError(405, '不支持的请求方法');
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.gif': 'image/gif', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') throw new HttpError(405, '不支持的请求方法');
  let rel;
  try { rel = decodeURIComponent(pathname); } catch { throw new HttpError(404, '页面不存在'); }
  if (rel.includes('\0') || rel.includes('\\')) throw new HttpError(404, '页面不存在');
  if (rel.endsWith('/')) rel += 'index.html';
  const file = path.resolve(PUBLIC_DIR, '.' + rel);
  if (!file.startsWith(PUBLIC_DIR + path.sep)) throw new HttpError(404, '页面不存在');
  let st;
  try { st = fs.statSync(file); } catch { throw new HttpError(404, '页面不存在'); }
  if (!st.isFile()) throw new HttpError(404, '页面不存在');
  const type = MIME[path.extname(file).toLowerCase()] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': st.size });
  if (req.method === 'HEAD') return res.end();
  fs.createReadStream(file).pipe(res);
}

const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    if (pathname === '/api' || pathname.startsWith('/api/')) await handleApi(req, res, pathname);
    else serveStatic(req, res, pathname);
  } catch (e) {
    const known = e instanceof HttpError;
    if (!known) console.error(e);
    if (res.headersSent) return res.destroy();
    const status = known ? e.status : 500;
    if (status === 405) res.setHeader('Allow', 'GET, POST, PUT, DELETE');
    sendJson(res, status, { error: known ? e.message : '服务器内部错误' });
  }
});

server.listen(PORT, () => console.log(`服务器已启动：http://localhost:${PORT}`));

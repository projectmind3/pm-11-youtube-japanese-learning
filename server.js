"use strict";

const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, "public");
const DATABASE_FILE = process.env.DATABASE_FILE || path.join(__dirname, "data", "app.db");

const MAX_BODY_BYTES = 3 * 1024 * 1024;
const MAX_NAME_LENGTH = 200;
const MAX_MD_LENGTH = 2000000;
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "m.youtube.com", "youtu.be"]);
const SCHEMA_VERSION = 1;

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml; charset=utf-8",
  ".png": "image/png",
  ".ico": "image/x-icon",
};

// ---------- 数据库 ----------

if (DATABASE_FILE !== ":memory:") {
  fs.mkdirSync(path.dirname(path.resolve(DATABASE_FILE)), { recursive: true });
}
const db = new DatabaseSync(DATABASE_FILE);
db.exec("PRAGMA journal_mode = WAL");
db.exec("PRAGMA foreign_keys = ON");
db.exec(`CREATE TABLE IF NOT EXISTS records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  md_name TEXT NOT NULL DEFAULT '',
  md_text TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
)`);

// 以后改表只能用 ALTER TABLE，在这里按 user_version 依次执行一次
const currentVersion = db.prepare("PRAGMA user_version").get().user_version;
if (currentVersion < SCHEMA_VERSION) {
  db.exec(`PRAGMA user_version = ${SCHEMA_VERSION}`);
}

const stmts = {
  list: db.prepare(
    "SELECT id, name, url, md_name, md_text <> '' AS has_md, updated_at FROM records ORDER BY updated_at DESC, id DESC"
  ),
  get: db.prepare("SELECT * FROM records WHERE id = ?"),
  insert: db.prepare(
    "INSERT INTO records (name, url, md_name, md_text, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)"
  ),
  update: db.prepare(
    "UPDATE records SET name = ?, url = ?, md_name = ?, md_text = ?, updated_at = ? WHERE id = ?"
  ),
  remove: db.prepare("DELETE FROM records WHERE id = ?"),
};

function toRecord(row) {
  return {
    id: Number(row.id),
    name: row.name,
    url: row.url,
    mdName: row.md_name,
    mdText: row.md_text,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// ---------- 工具 ----------

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"]);
    if (declared > MAX_BODY_BYTES) {
      req.resume();
      reject(new HttpError(413, "请求体过大，上限为 3MB"));
      return;
    }
    const chunks = [];
    let size = 0;
    let done = false;
    req.on("data", (chunk) => {
      if (done) return;
      size += chunk.length;
      if (size > MAX_BODY_BYTES) {
        done = true;
        chunks.length = 0;
        reject(new HttpError(413, "请求体过大，上限为 3MB"));
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!done) {
        done = true;
        resolve(Buffer.concat(chunks).toString("utf8"));
      }
    });
    req.on("error", (err) => {
      if (!done) {
        done = true;
        reject(err);
      }
    });
  });
}

async function readJson(req) {
  const text = await readBody(req);
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(400, "请求体不是合法的 JSON");
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new HttpError(400, "请求体必须是 JSON 对象");
  }
  return data;
}

function optionalString(data, key, label) {
  const value = data[key];
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new HttpError(400, `${label}必须是字符串`);
  return value;
}

function validateRecord(data) {
  const name = optionalString(data, "name", "名称").trim();
  if (name.length > MAX_NAME_LENGTH) {
    throw new HttpError(400, `名称最长 ${MAX_NAME_LENGTH} 个字`);
  }
  const url = optionalString(data, "url", "视频链接").trim();
  if (url) {
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      throw new HttpError(400, "视频链接格式不正确");
    }
    if (
      (parsed.protocol !== "http:" && parsed.protocol !== "https:") ||
      !YOUTUBE_HOSTS.has(parsed.hostname.toLowerCase())
    ) {
      throw new HttpError(400, "视频链接必须是 YouTube 的 http/https 链接");
    }
  }
  const mdName = optionalString(data, "mdName", "md 文件名");
  const mdText = optionalString(data, "mdText", "md 内容");
  if (mdText.length > MAX_MD_LENGTH) {
    throw new HttpError(400, `md 内容最长 ${MAX_MD_LENGTH} 个字符`);
  }
  return { name, url, mdName, mdText };
}

function parseId(raw) {
  if (!/^\d{1,15}$/.test(raw)) throw new HttpError(404, "记录不存在");
  return Number(raw);
}

function getRecordOr404(id) {
  const row = stmts.get.get(id);
  if (!row) throw new HttpError(404, "记录不存在");
  return row;
}

// ---------- API ----------

async function handleApi(req, res, pathname) {
  const parts = pathname.split("/").filter(Boolean); // ["api", "records", id?]
  if (parts[1] !== "records" || parts.length > 3) {
    throw new HttpError(404, "接口不存在");
  }
  const method = req.method;

  if (parts.length === 2) {
    if (method === "GET") {
      const rows = stmts.list.all();
      sendJson(
        res,
        200,
        rows.map((r) => ({
          id: Number(r.id),
          name: r.name,
          url: r.url,
          mdName: r.md_name,
          hasMd: Boolean(r.has_md),
          updatedAt: r.updated_at,
        }))
      );
      return;
    }
    if (method === "POST") {
      const rec = validateRecord(await readJson(req));
      const now = new Date().toISOString();
      const info = stmts.insert.run(rec.name, rec.url, rec.mdName, rec.mdText, now, now);
      sendJson(res, 201, toRecord(getRecordOr404(Number(info.lastInsertRowid))));
      return;
    }
    res.setHeader("Allow", "GET, POST");
    throw new HttpError(405, "不支持的请求方法");
  }

  const id = parseId(parts[2]);
  if (method === "GET") {
    sendJson(res, 200, toRecord(getRecordOr404(id)));
    return;
  }
  if (method === "PUT") {
    getRecordOr404(id);
    const rec = validateRecord(await readJson(req));
    stmts.update.run(rec.name, rec.url, rec.mdName, rec.mdText, new Date().toISOString(), id);
    sendJson(res, 200, toRecord(getRecordOr404(id)));
    return;
  }
  if (method === "DELETE") {
    const info = stmts.remove.run(id);
    if (Number(info.changes) === 0) throw new HttpError(404, "记录不存在");
    res.writeHead(204);
    res.end();
    return;
  }
  res.setHeader("Allow", "GET, PUT, DELETE");
  throw new HttpError(405, "不支持的请求方法");
}

// ---------- 静态文件 ----------

function handleStatic(req, res, pathname) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    throw new HttpError(405, "不支持的请求方法");
  }
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    throw new HttpError(404, "文件不存在");
  }
  if (decoded.includes("\0") || decoded.includes("\\")) throw new HttpError(404, "文件不存在");
  if (decoded.endsWith("/")) decoded += "index.html";

  const filePath = path.resolve(PUBLIC_DIR, "." + decoded);
  if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
    throw new HttpError(404, "文件不存在");
  }
  const type = MIME_TYPES[path.extname(filePath).toLowerCase()];
  if (!type) throw new HttpError(404, "文件不存在");

  let stat;
  try {
    stat = fs.statSync(filePath);
  } catch {
    throw new HttpError(404, "文件不存在");
  }
  if (!stat.isFile()) throw new HttpError(404, "文件不存在");

  res.writeHead(200, { "Content-Type": type, "Content-Length": stat.size });
  if (req.method === "HEAD") {
    res.end();
    return;
  }
  const stream = fs.createReadStream(filePath);
  stream.on("error", () => res.destroy());
  stream.pipe(res);
}

// ---------- 服务器 ----------

const server = http.createServer(async (req, res) => {
  try {
    const pathname = new URL(req.url, "http://localhost").pathname;
    if (pathname === "/api" || pathname.startsWith("/api/")) {
      await handleApi(req, res, pathname);
    } else {
      handleStatic(req, res, pathname);
    }
  } catch (err) {
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (err instanceof HttpError) {
      if (err.status === 413) res.setHeader("Connection", "close");
      sendJson(res, err.status, { error: err.message });
    } else {
      console.error(err);
      sendJson(res, 500, { error: "服务器内部错误" });
    }
  }
});

server.listen(PORT, () => {
  console.log(`服务器已启动：http://localhost:${PORT}`);
});

function shutdown() {
  server.close(() => {
    try {
      db.close();
    } finally {
      process.exit(0);
    }
  });
}
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);

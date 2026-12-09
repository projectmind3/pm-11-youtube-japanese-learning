# pm-11-youtube-japanese-learning
ProjectMind: YouTube日语学习

Node 服务器 + SQLite：记录保存在服务器上，电脑上传后手机也能看到。仅使用 Node 内置模块（`node:sqlite`），无需安装任何 npm 包，需要 Node 22.13+。

## 启动

```
npm start
```

浏览器访问 `http://localhost:3000`。

## 环境变量

- `PORT`：监听端口，默认 `3000`
- `DATABASE_FILE`：SQLite 数据库文件路径，默认 `data/app.db`（位于 server.js 同目录，首次启动自动创建；`data/` 已在 `.gitignore` 中）

## 说明

- 无登录：知道网址的人都能查看和修改记录。
- 接口：`GET/POST /api/records`，`GET/PUT/DELETE /api/records/:id`。
- `public/` 作为网站根目录静态托管。

## 接口

所有请求和响应均为 UTF-8 JSON；错误响应为 `{ "error": "中文说明" }`。无需登录，知道网址的人均可读取和修改数据。部署时应保留 `data/` 目录（或 `DATABASE_FILE` 指定的数据库及其 WAL 文件）。

- `GET /api/records`：返回记录数组，每项含 `id`、`name`、`url`、`mdName`、`hasMd`、`updatedAt`。
- `POST /api/records`：请求 `{ "name": "名称", "url": "YouTube 链接", "mdName": "翻译.md", "mdText": "Markdown 内容" }`，成功返回 201 和完整记录。字段可省略，默认为空字符串；非空 URL 必须为 YouTube HTTP(S) 链接，Markdown 不超过 2 MiB。
- `GET /api/records/:id`：返回完整记录，包含上述名称、链接和文件字段，以及 `createdAt`、`updatedAt`、`mdHash`（Markdown 的 UTF-8 SHA-256 十六进制摘要）、`highlights` 数组。
- `PUT /api/records/:id`：请求格式与创建相同，成功返回完整记录。内容不同的翻译替换或移除会同时清除旧重点；仅修改名称、链接或文件名不会清除。
- `DELETE /api/records/:id`：删除记录和其重点，返回 `{ "ok": true }`。
- `POST /api/records/:id/highlights`：请求 `{ "start": 0, "end": 2, "text": "文字", "mdHash": "当前记录的摘要" }`；位置是安全渲染后正文 DOM 文本节点按文档顺序拼接的 UTF-16 偏移，`end` 不包含在内，`text` 必须与偏移长度一致。成功返回 201 和 `{ "id": 1, "start": 0, "end": 2, "text": "文字", "createdAt": "时间" }`。客户端再次渲染时校验文字，不匹配的重点会显示为失效，可取消。
- `DELETE /api/records/:id/highlights/:highlightId`：取消该记录的重点，返回 `{ "ok": true }`。

无效 JSON、字段或位置返回 400；记录、重点或接口不存在返回 404；方法不支持返回 405；翻译已更改或重点与已有重点重复、重叠返回 409；请求或文件过大返回 413；服务器内部错误返回 500。客户端应在 409 后重新获取记录。网络或操作失败时可重试。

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

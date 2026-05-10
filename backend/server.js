const http = require("http");
const fs = require("fs/promises");
const fsSync = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT_DIR = path.resolve(__dirname, "..");
const FRONTEND_DIR = path.join(ROOT_DIR, "frontend");
const STORAGE_DIR = process.env.VCL_STORAGE_DIR
  ? path.resolve(process.env.VCL_STORAGE_DIR)
  : path.join(ROOT_DIR, "storage");
const DATA_DIR = path.join(STORAGE_DIR, "data");
const UPLOAD_DIR = path.join(STORAGE_DIR, "uploads");
const DB_FILE = path.join(DATA_DIR, "db.json");

const PORT = Number(process.env.PORT || 5173);
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_FILE_BYTES = 100 * 1024 * 1024;
const MAX_MULTIPART_BYTES = MAX_FILE_BYTES + 5 * 1024 * 1024;
const MAX_USER_BYTES = 1024 * 1024 * 1024;
const ONLINE_WINDOW_MS = 60 * 1000;
const SESSION_MAX_AGE_SECONDS = 14 * 24 * 60 * 60;

const defaultDb = {
  users: [],
  sessions: [],
  messages: [],
  posts: []
};

let db = structuredClone(defaultDb);
let writeQueue = Promise.resolve();

async function ensureStorage() {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.mkdir(UPLOAD_DIR, { recursive: true });

  try {
    const raw = await fs.readFile(DB_FILE, "utf8");
    db = { ...structuredClone(defaultDb), ...JSON.parse(raw) };
    db.users ||= [];
    db.sessions ||= [];
    db.messages ||= [];
    db.posts ||= [];
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    await persist();
  }
}

async function persist() {
  const tmpFile = `${DB_FILE}.tmp`;
  await fs.writeFile(tmpFile, JSON.stringify(db, null, 2), "utf8");
  await fs.rename(tmpFile, DB_FILE);
}

function queueWrite(mutator) {
  const next = writeQueue.then(async () => {
    const result = await mutator();
    await persist();
    return result;
  });

  writeQueue = next.catch(() => {});
  return next;
}

function nowIso() {
  return new Date().toISOString();
}

function sendJson(res, status, payload, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    ...extraHeaders
  });
  res.end(JSON.stringify(payload));
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function parseCookies(req) {
  return Object.fromEntries(
    (req.headers.cookie || "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean)
      .map((part) => {
        const index = part.indexOf("=");
        return index === -1
          ? [part, ""]
          : [decodeURIComponent(part.slice(0, index)), decodeURIComponent(part.slice(index + 1))];
      })
  );
}

function makeSessionCookie(token) {
  return [
    `vcl_session=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/",
    `Max-Age=${SESSION_MAX_AGE_SECONDS}`
  ].join("; ");
}

function clearSessionCookie() {
  return "vcl_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0";
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    createdAt: user.createdAt
  };
}

function sanitizeDisplayName(name) {
  return String(name || "").trim().replace(/\s+/g, " ").slice(0, 28);
}

function validatePassword(password) {
  return typeof password === "string" && password.length >= 4 && password.length <= 72;
}

function hashPassword(password, salt) {
  return crypto.pbkdf2Sync(password, salt, 120000, 32, "sha256").toString("hex");
}

function createUserSession(userId) {
  const token = crypto.randomBytes(32).toString("hex");
  const session = {
    token,
    userId,
    createdAt: nowIso(),
    lastSeen: Date.now()
  };
  db.sessions.push(session);
  return session;
}

function cleanExpiredSessions() {
  const minCreatedAt = Date.now() - SESSION_MAX_AGE_SECONDS * 1000;
  db.sessions = db.sessions.filter((session) => new Date(session.createdAt).getTime() >= minCreatedAt);
}

function findAuth(req, shouldTouch = true) {
  const token = parseCookies(req).vcl_session;
  if (!token) return null;

  const session = db.sessions.find((item) => item.token === token);
  if (!session) return null;

  const user = db.users.find((item) => item.id === session.userId);
  if (!user) return null;

  if (shouldTouch) session.lastSeen = Date.now();
  return { user, session };
}

function requireAuth(req, res) {
  const auth = findAuth(req);
  if (!auth) {
    sendError(res, 401, "로그인이 필요합니다.");
    return null;
  }
  return auth;
}

function onlineUserIds() {
  const threshold = Date.now() - ONLINE_WINDOW_MS;
  return new Set(db.sessions.filter((session) => session.lastSeen >= threshold).map((session) => session.userId));
}

function getUserStorageBytes(userId) {
  return db.posts
    .filter((post) => post.userId === userId)
    .flatMap((post) => post.files || [])
    .reduce((sum, file) => sum + Number(file.size || 0), 0);
}

function getStats(currentUserId) {
  const online = onlineUserIds();
  const usedBytes = currentUserId ? getUserStorageBytes(currentUserId) : 0;

  return {
    totalUsers: db.users.length,
    onlineUsers: online.size,
    totalMessages: db.messages.length,
    totalPosts: db.posts.length,
    storage: {
      usedBytes,
      limitBytes: MAX_USER_BYTES,
      maxFileBytes: MAX_FILE_BYTES
    }
  };
}

function listUsers() {
  const online = onlineUserIds();
  return db.users
    .map((user) => ({
      ...publicUser(user),
      online: online.has(user.id)
    }))
    .sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name, "ko"));
}

function readBody(req, maxBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let settled = false;

    req.on("data", (chunk) => {
      if (settled) return;
      size += chunk.length;

      if (size > maxBytes) {
        settled = true;
        reject(Object.assign(new Error("payload-too-large"), { status: 413 }));
        req.destroy();
        return;
      }

      chunks.push(chunk);
    });

    req.on("end", () => {
      if (!settled) resolve(Buffer.concat(chunks));
    });

    req.on("error", (error) => {
      if (!settled) reject(error);
    });
  });
}

async function readJson(req) {
  const body = await readBody(req, MAX_JSON_BYTES);
  if (!body.length) return {};

  try {
    return JSON.parse(body.toString("utf8"));
  } catch {
    throw Object.assign(new Error("invalid-json"), { status: 400, publicMessage: "JSON 형식이 올바르지 않습니다." });
  }
}

function parseMultipart(body, contentType) {
  const boundaryMatch = /boundary=(?:"([^"]+)"|([^;]+))/i.exec(contentType || "");
  const boundaryText = boundaryMatch && (boundaryMatch[1] || boundaryMatch[2]);
  if (!boundaryText) {
    throw Object.assign(new Error("missing-boundary"), { status: 400, publicMessage: "업로드 요청 형식이 올바르지 않습니다." });
  }

  const boundary = Buffer.from(`--${boundaryText}`);
  const headerDivider = Buffer.from("\r\n\r\n");
  const fields = {};
  const files = [];
  let cursor = body.indexOf(boundary);

  while (cursor !== -1) {
    cursor += boundary.length;

    if (body[cursor] === 45 && body[cursor + 1] === 45) break;
    if (body[cursor] === 13 && body[cursor + 1] === 10) cursor += 2;

    const headerEnd = body.indexOf(headerDivider, cursor);
    if (headerEnd === -1) break;

    const headerText = body.slice(cursor, headerEnd).toString("utf8");
    const headers = Object.fromEntries(
      headerText.split("\r\n").map((line) => {
        const index = line.indexOf(":");
        return index === -1 ? [line.toLowerCase(), ""] : [line.slice(0, index).toLowerCase(), line.slice(index + 1).trim()];
      })
    );

    const contentStart = headerEnd + headerDivider.length;
    const nextBoundary = body.indexOf(boundary, contentStart);
    if (nextBoundary === -1) break;

    let contentEnd = nextBoundary;
    if (body[contentEnd - 2] === 13 && body[contentEnd - 1] === 10) {
      contentEnd -= 2;
    }

    const disposition = headers["content-disposition"] || "";
    const name = /name="([^"]+)"/i.exec(disposition)?.[1];
    const filename = /filename="([^"]*)"/i.exec(disposition)?.[1];
    const content = body.slice(contentStart, contentEnd);

    if (name && typeof filename === "string" && filename.length > 0) {
      files.push({
        field: name,
        originalName: filename,
        type: headers["content-type"] || "application/octet-stream",
        data: content
      });
    } else if (name) {
      fields[name] = content.toString("utf8");
    }

    cursor = nextBoundary;
  }

  return { fields, files };
}

function safeFileStem(filename) {
  const basename = path.basename(filename).replace(/[^\w.-]+/g, "_").slice(0, 80);
  return basename || "upload.bin";
}

function postWithDownloadUrls(post) {
  return {
    ...post,
    files: (post.files || []).map((file) => ({
      id: file.id,
      originalName: file.originalName,
      size: file.size,
      type: file.type,
      createdAt: file.createdAt,
      downloadUrl: `/api/files/${file.id}`
    }))
  };
}

function requireMethod(req, res, method) {
  if (req.method !== method) {
    sendError(res, 405, "허용되지 않은 메서드입니다.");
    return false;
  }
  return true;
}

async function handleSignup(req, res) {
  if (!requireMethod(req, res, "POST")) return;
  const payload = await readJson(req);
  const name = sanitizeDisplayName(payload.name);
  const password = String(payload.password || "");

  if (name.length < 2) {
    sendError(res, 400, "이름은 2자 이상으로 입력해 주세요.");
    return;
  }

  if (!validatePassword(password)) {
    sendError(res, 400, "비밀번호는 4자 이상 72자 이하로 입력해 주세요.");
    return;
  }

  const result = await queueWrite(async () => {
    cleanExpiredSessions();

    if (db.users.some((user) => user.name.toLowerCase() === name.toLowerCase())) {
      return { status: 409, error: "이미 사용 중인 이름입니다." };
    }

    const salt = crypto.randomBytes(16).toString("hex");
    const user = {
      id: crypto.randomUUID(),
      name,
      salt,
      passwordHash: hashPassword(password, salt),
      createdAt: nowIso()
    };

    db.users.push(user);
    const session = createUserSession(user.id);
    return { user, session };
  });

  if (result.error) {
    sendError(res, result.status, result.error);
    return;
  }

  sendJson(res, 201, {
    authenticated: true,
    user: publicUser(result.user),
    stats: getStats(result.user.id)
  }, { "Set-Cookie": makeSessionCookie(result.session.token) });
}

async function handleLogin(req, res) {
  if (!requireMethod(req, res, "POST")) return;
  const payload = await readJson(req);
  const name = sanitizeDisplayName(payload.name);
  const password = String(payload.password || "");

  const result = await queueWrite(async () => {
    cleanExpiredSessions();
    const user = db.users.find((item) => item.name.toLowerCase() === name.toLowerCase());

    if (!user || hashPassword(password, user.salt) !== user.passwordHash) {
      return { status: 401, error: "이름 또는 비밀번호가 올바르지 않습니다." };
    }

    const session = createUserSession(user.id);
    return { user, session };
  });

  if (result.error) {
    sendError(res, result.status, result.error);
    return;
  }

  sendJson(res, 200, {
    authenticated: true,
    user: publicUser(result.user),
    stats: getStats(result.user.id)
  }, { "Set-Cookie": makeSessionCookie(result.session.token) });
}

async function handleLogout(req, res) {
  if (!requireMethod(req, res, "POST")) return;
  const token = parseCookies(req).vcl_session;

  if (token) {
    await queueWrite(async () => {
      db.sessions = db.sessions.filter((session) => session.token !== token);
    });
  }

  sendJson(res, 200, { ok: true }, { "Set-Cookie": clearSessionCookie() });
}

async function handleSession(req, res) {
  if (!requireMethod(req, res, "GET")) return;
  const auth = findAuth(req);

  if (!auth) {
    sendJson(res, 200, { authenticated: false });
    return;
  }

  await queueWrite(async () => {
    auth.session.lastSeen = Date.now();
    cleanExpiredSessions();
  });

  sendJson(res, 200, {
    authenticated: true,
    user: publicUser(auth.user),
    stats: getStats(auth.user.id)
  });
}

async function handleUsers(req, res) {
  if (!requireMethod(req, res, "GET")) return;
  const auth = requireAuth(req, res);
  if (!auth) return;

  sendJson(res, 200, {
    users: listUsers(),
    stats: getStats(auth.user.id)
  });
}

async function handleMessages(req, res, url) {
  const auth = requireAuth(req, res);
  if (!auth) return;

  if (req.method === "GET") {
    const since = Number(url.searchParams.get("since") || 0);
    const messages = db.messages
      .filter((message) => !since || new Date(message.createdAt).getTime() > since)
      .slice(-120);

    sendJson(res, 200, { messages });
    return;
  }

  if (req.method !== "POST") {
    sendError(res, 405, "허용되지 않은 메서드입니다.");
    return;
  }

  const payload = await readJson(req);
  const text = String(payload.text || "").trim();

  if (!text || text.length > 1000) {
    sendError(res, 400, "메시지는 1자 이상 1000자 이하로 입력해 주세요.");
    return;
  }

  const message = await queueWrite(async () => {
    const item = {
      id: crypto.randomUUID(),
      userId: auth.user.id,
      name: auth.user.name,
      text,
      createdAt: nowIso()
    };

    db.messages.push(item);
    db.messages = db.messages.slice(-1000);
    return item;
  });

  sendJson(res, 201, { message });
}

async function handlePosts(req, res) {
  const auth = requireAuth(req, res);
  if (!auth) return;

  if (req.method === "GET") {
    sendJson(res, 200, {
      posts: db.posts.map(postWithDownloadUrls).sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)),
      stats: getStats(auth.user.id)
    });
    return;
  }

  if (req.method !== "POST") {
    sendError(res, 405, "허용되지 않은 메서드입니다.");
    return;
  }

  const contentType = req.headers["content-type"] || "";
  if (!contentType.includes("multipart/form-data")) {
    sendError(res, 400, "게시물 작성은 multipart/form-data 요청만 지원합니다.");
    return;
  }

  const rawBody = await readBody(req, MAX_MULTIPART_BYTES);
  const { fields, files } = parseMultipart(rawBody, contentType);
  const title = String(fields.title || "").trim().slice(0, 120);
  const body = String(fields.body || "").trim().slice(0, 5000);
  const uploadFiles = files.filter((file) => file.field === "file" && file.data.length > 0);

  if (!title || !body) {
    sendError(res, 400, "제목과 내용을 모두 입력해 주세요.");
    return;
  }

  if (uploadFiles.length > 1) {
    sendError(res, 400, "게시물 하나에는 파일을 1개만 첨부할 수 있습니다.");
    return;
  }

  const oversized = uploadFiles.find((file) => file.data.length > MAX_FILE_BYTES);
  if (oversized) {
    sendError(res, 413, "파일 하나의 용량은 100MB 이하여야 합니다.");
    return;
  }

  const incomingBytes = uploadFiles.reduce((sum, file) => sum + file.data.length, 0);
  const currentBytes = getUserStorageBytes(auth.user.id);
  if (currentBytes + incomingBytes > MAX_USER_BYTES) {
    sendError(res, 413, "개인 업로드 총량은 1GB를 초과할 수 없습니다.");
    return;
  }

  const userUploadDir = path.join(UPLOAD_DIR, auth.user.id);
  await fs.mkdir(userUploadDir, { recursive: true });

  const savedFiles = [];
  for (const upload of uploadFiles) {
    const id = crypto.randomUUID();
    const originalName = safeFileStem(upload.originalName);
    const ext = path.extname(originalName).slice(0, 16);
    const fileName = `${id}${ext}`;
    const filePath = path.join(userUploadDir, fileName);
    await fs.writeFile(filePath, upload.data);

    savedFiles.push({
      id,
      originalName,
      fileName,
      size: upload.data.length,
      type: upload.type,
      createdAt: nowIso()
    });
  }

  const post = await queueWrite(async () => {
    const item = {
      id: crypto.randomUUID(),
      userId: auth.user.id,
      name: auth.user.name,
      title,
      body,
      files: savedFiles,
      createdAt: nowIso()
    };

    db.posts.push(item);
    return item;
  });

  sendJson(res, 201, {
    post: postWithDownloadUrls(post),
    stats: getStats(auth.user.id)
  });
}

async function handleFileDownload(req, res, url) {
  if (!requireMethod(req, res, "GET")) return;
  const auth = requireAuth(req, res);
  if (!auth) return;

  const fileId = decodeURIComponent(url.pathname.split("/").pop() || "");
  let ownerId = "";
  let targetFile = null;

  for (const post of db.posts) {
    const file = (post.files || []).find((item) => item.id === fileId);
    if (file) {
      ownerId = post.userId;
      targetFile = file;
      break;
    }
  }

  if (!targetFile) {
    sendError(res, 404, "파일을 찾을 수 없습니다.");
    return;
  }

  const filePath = path.join(UPLOAD_DIR, ownerId, targetFile.fileName);
  const stat = await fs.stat(filePath).catch(() => null);
  if (!stat) {
    sendError(res, 404, "저장된 파일을 찾을 수 없습니다.");
    return;
  }

  res.writeHead(200, {
    "Content-Type": targetFile.type || "application/octet-stream",
    "Content-Length": stat.size,
    "Content-Disposition": `attachment; filename="${encodeURIComponent(targetFile.originalName)}"`,
    "Cache-Control": "private, max-age=300"
  });
  fsSync.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res, url) {
  if (req.method === "OPTIONS") {
    res.writeHead(204);
    res.end();
    return;
  }

  const route = url.pathname;

  if (route === "/api/signup") return handleSignup(req, res);
  if (route === "/api/login") return handleLogin(req, res);
  if (route === "/api/logout") return handleLogout(req, res);
  if (route === "/api/session") return handleSession(req, res);
  if (route === "/api/users") return handleUsers(req, res);
  if (route === "/api/messages") return handleMessages(req, res, url);
  if (route === "/api/posts") return handlePosts(req, res);
  if (route.startsWith("/api/files/")) return handleFileDownload(req, res, url);

  sendError(res, 404, "API 경로를 찾을 수 없습니다.");
}

function mimeType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".ico": "image/x-icon"
  }[ext] || "application/octet-stream";
}

async function serveStatic(req, res, url) {
  if (!["GET", "HEAD"].includes(req.method)) {
    sendError(res, 405, "허용되지 않은 메서드입니다.");
    return;
  }

  let requestPath;
  try {
    requestPath = decodeURIComponent(url.pathname);
  } catch {
    sendError(res, 400, "요청 경로가 올바르지 않습니다.");
    return;
  }

  const hasExtension = Boolean(path.extname(requestPath));
  const candidate = path.resolve(FRONTEND_DIR, requestPath === "/" ? "index.html" : `.${requestPath}`);
  const safeCandidate = candidate.startsWith(FRONTEND_DIR) ? candidate : path.join(FRONTEND_DIR, "index.html");
  const filePath = hasExtension ? safeCandidate : path.join(FRONTEND_DIR, "index.html");

  try {
    const content = await fs.readFile(filePath);
    res.writeHead(200, {
      "Content-Type": mimeType(filePath),
      "Cache-Control": filePath.endsWith("index.html") ? "no-store" : "public, max-age=300"
    });
    if (req.method === "HEAD") res.end();
    else res.end(content);
  } catch {
    sendError(res, 404, "정적 파일을 찾을 수 없습니다.");
  }
}

async function main() {
  await ensureStorage();

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);

      if (url.pathname.startsWith("/api/")) {
        await handleApi(req, res, url);
      } else {
        await serveStatic(req, res, url);
      }
    } catch (error) {
      const status = error.status || 500;
      const message = error.publicMessage || (status === 413 ? "요청 용량이 너무 큽니다." : "서버 오류가 발생했습니다.");
      if (!res.headersSent) sendError(res, status, message);
      console.error(error);
    }
  });

  server.listen(PORT, () => {
    console.log(`VCL community app running at http://localhost:${PORT}`);
    console.log(`Storage: ${STORAGE_DIR}`);
  });
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});

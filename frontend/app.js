const state = {
  authMode: "login",
  user: null,
  stats: null,
  users: [],
  messages: [],
  posts: [],
  page: "home",
  timers: []
};

const MAX_FILE_BYTES = 100 * 1024 * 1024;

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => Array.from(document.querySelectorAll(selector));

const elements = {
  authScreen: $("#authScreen"),
  appShell: $("#appShell"),
  authForm: $("#authForm"),
  authName: $("#authName"),
  authPassword: $("#authPassword"),
  authMessage: $("#authMessage"),
  authTitle: $("#authTitle"),
  authHelp: $("#authHelp"),
  authSubmit: $("#authSubmit"),
  loginTab: $("#loginTab"),
  signupTab: $("#signupTab"),
  logoutBtn: $("#logoutBtn"),
  refreshBtn: $("#refreshBtn"),
  pageTitle: $("#pageTitle"),
  pageKicker: $("#pageKicker"),
  myName: $("#myName"),
  myAvatar: $("#myAvatar"),
  workspaceStatus: $("#workspaceStatus"),
  quotaText: $("#quotaText"),
  quotaBar: $("#quotaBar"),
  totalUsers: $("#totalUsers"),
  onlineUsers: $("#onlineUsers"),
  totalMessages: $("#totalMessages"),
  totalPosts: $("#totalPosts"),
  memberOnlineCount: $("#memberOnlineCount"),
  onlineList: $("#onlineList"),
  offlineList: $("#offlineList"),
  recentMessages: $("#recentMessages"),
  recentPosts: $("#recentPosts"),
  chatFeed: $("#chatFeed"),
  chatForm: $("#chatForm"),
  chatInput: $("#chatInput"),
  postForm: $("#postForm"),
  postTitle: $("#postTitle"),
  postBody: $("#postBody"),
  postFile: $("#postFile"),
  fileHint: $("#fileHint"),
  postMessage: $("#postMessage"),
  postList: $("#postList"),
  toast: $("#toast")
};

function initials(name) {
  return String(name || "U").trim().slice(0, 2).toUpperCase();
}

function escapeHtml(value) {
  return String(value || "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function formatDate(value) {
  return new Intl.DateTimeFormat("ko-KR", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit"
  }).format(new Date(value));
}

function formatBytes(bytes) {
  if (!bytes) return "0 MB";
  const units = ["B", "KB", "MB", "GB"];
  let size = bytes;
  let index = 0;

  while (size >= 1024 && index < units.length - 1) {
    size /= 1024;
    index += 1;
  }

  return `${size.toFixed(index < 2 ? 0 : 1)} ${units[index]}`;
}

function showToast(message) {
  elements.toast.textContent = message;
  elements.toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => elements.toast.classList.remove("show"), 1800);
}

async function api(path, options = {}) {
  const response = await fetch(path, {
    credentials: "same-origin",
    headers: options.body instanceof FormData ? {} : { "Content-Type": "application/json" },
    ...options
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(payload.error || "요청에 실패했습니다.");
  }
  return payload;
}

function setAuthMode(mode) {
  state.authMode = mode;
  const isLogin = mode === "login";
  elements.loginTab.classList.toggle("active", isLogin);
  elements.signupTab.classList.toggle("active", !isLogin);
  elements.authTitle.textContent = isLogin ? "로그인" : "회원가입";
  elements.authHelp.textContent = isLogin ? "이름과 비밀번호만으로 접속합니다." : "2자 이상의 이름과 4자 이상의 비밀번호를 입력하세요.";
  elements.authSubmit.textContent = isLogin ? "로그인" : "회원가입";
  elements.authPassword.autocomplete = isLogin ? "current-password" : "new-password";
  elements.authMessage.textContent = "";
}

function setLoggedIn(payload) {
  state.user = payload.user;
  state.stats = payload.stats || state.stats;
  elements.authScreen.classList.add("hidden");
  elements.appShell.classList.remove("hidden");
  elements.myName.textContent = state.user.name;
  elements.myAvatar.textContent = initials(state.user.name);
  elements.workspaceStatus.textContent = `${state.user.name} 접속 중`;
  renderStats();
  startPolling();
}

function setLoggedOut() {
  state.user = null;
  state.stats = null;
  state.users = [];
  state.messages = [];
  state.posts = [];
  state.timers.forEach(clearInterval);
  state.timers = [];
  elements.appShell.classList.add("hidden");
  elements.authScreen.classList.remove("hidden");
  elements.authPassword.value = "";
}

function renderStats() {
  const stats = state.stats || {};
  const storage = stats.storage || {};
  const used = storage.usedBytes || 0;
  const limit = storage.limitBytes || 1024 * 1024 * 1024;
  const percent = Math.min(100, (used / limit) * 100);

  elements.totalUsers.textContent = stats.totalUsers || 0;
  elements.onlineUsers.textContent = stats.onlineUsers || 0;
  elements.totalMessages.textContent = stats.totalMessages || 0;
  elements.totalPosts.textContent = stats.totalPosts || 0;
  elements.memberOnlineCount.textContent = stats.onlineUsers || 0;
  elements.quotaText.textContent = `${formatBytes(used)} / ${formatBytes(limit)}`;
  elements.quotaBar.style.width = `${percent}%`;
}

function memberItem(user) {
  return `
    <div class="member-item">
      <div class="avatar">${escapeHtml(initials(user.name))}</div>
      <div class="member-name"><span class="status-dot ${user.online ? "online" : ""}"></span> ${escapeHtml(user.name)}</div>
    </div>
  `;
}

function renderUsers() {
  const online = state.users.filter((user) => user.online);
  const offline = state.users.filter((user) => !user.online);
  elements.onlineList.innerHTML = online.length ? online.map(memberItem).join("") : `<div class="empty-state">현재 온라인 유저가 없습니다.</div>`;
  elements.offlineList.innerHTML = offline.length ? offline.map(memberItem).join("") : `<div class="empty-state">오프라인 유저가 없습니다.</div>`;
}

function renderMessages() {
  const messages = state.messages;

  if (!messages.length) {
    elements.chatFeed.innerHTML = `<div class="empty-state">아직 메시지가 없습니다.<br>첫 메시지를 남겨보세요.</div>`;
    elements.recentMessages.innerHTML = `<div class="empty-state">최근 채팅이 없습니다.</div>`;
    return;
  }

  elements.chatFeed.innerHTML = messages.map((message) => `
    <article class="message">
      <div class="avatar">${escapeHtml(initials(message.name))}</div>
      <div>
        <div class="message-head">
          <strong>${escapeHtml(message.name)}</strong>
          <span>${formatDate(message.createdAt)}</span>
        </div>
        <p>${escapeHtml(message.text)}</p>
      </div>
    </article>
  `).join("");

  elements.recentMessages.innerHTML = messages.slice(-5).reverse().map((message) => `
    <div class="mini-item">
      <strong>${escapeHtml(message.name)}</strong>
      <span>${escapeHtml(message.text).slice(0, 120)}</span>
    </div>
  `).join("");

  elements.chatFeed.scrollTop = elements.chatFeed.scrollHeight;
}

function renderPosts() {
  if (!state.posts.length) {
    elements.postList.innerHTML = `<div class="empty-state">아직 게시물이 없습니다.<br>첫 게시물을 작성해 보세요.</div>`;
    elements.recentPosts.innerHTML = `<div class="empty-state">최근 게시물이 없습니다.</div>`;
    return;
  }

  elements.postList.innerHTML = state.posts.map((post) => {
    const file = post.files && post.files[0];
    return `
      <article class="post-card">
        <div class="post-head">
          <h2>${escapeHtml(post.title)}</h2>
          <span>${formatDate(post.createdAt)}</span>
        </div>
        <p>${escapeHtml(post.body)}</p>
        ${file ? `<a class="file-chip" href="${file.downloadUrl}">${escapeHtml(file.originalName)} · ${formatBytes(file.size)}</a>` : ""}
        <div class="post-meta">
          <div class="avatar">${escapeHtml(initials(post.name))}</div>
          <span>${escapeHtml(post.name)}</span>
        </div>
      </article>
    `;
  }).join("");

  elements.recentPosts.innerHTML = state.posts.slice(0, 5).map((post) => `
    <div class="mini-item">
      <strong>${escapeHtml(post.title)}</strong>
      <span>${escapeHtml(post.body).slice(0, 120)}</span>
    </div>
  `).join("");
}

function setPage(page) {
  state.page = page;
  $$(".page").forEach((item) => item.classList.toggle("active", item.id === `${page}Page`));
  $$("[data-page]").forEach((item) => {
    if (item.matches("button")) item.classList.toggle("active", item.dataset.page === page);
  });

  const activePage = $(`#${page}Page`);
  elements.pageTitle.textContent = activePage.dataset.title;
  elements.pageKicker.textContent = activePage.dataset.kicker;
}

async function loadSession() {
  const payload = await api("/api/session");
  if (payload.authenticated) {
    setLoggedIn(payload);
    await refreshAll();
  } else {
    setLoggedOut();
  }
}

async function refreshUsers() {
  const payload = await api("/api/users");
  state.users = payload.users;
  state.stats = payload.stats;
  renderUsers();
  renderStats();
}

async function refreshMessages() {
  const payload = await api("/api/messages");
  state.messages = payload.messages;
  renderMessages();
}

async function refreshPosts() {
  const payload = await api("/api/posts");
  state.posts = payload.posts;
  state.stats = payload.stats;
  renderPosts();
  renderStats();
}

async function refreshAll() {
  await Promise.all([refreshUsers(), refreshMessages(), refreshPosts()]);
}

function startPolling() {
  state.timers.forEach(clearInterval);
  state.timers = [
    setInterval(() => refreshUsers().catch(() => {}), 10000),
    setInterval(() => refreshMessages().catch(() => {}), 2500),
    setInterval(() => refreshPosts().catch(() => {}), 12000)
  ];
}

elements.loginTab.addEventListener("click", () => setAuthMode("login"));
elements.signupTab.addEventListener("click", () => setAuthMode("signup"));

elements.authForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.authMessage.textContent = "";

  try {
    const payload = await api(state.authMode === "login" ? "/api/login" : "/api/signup", {
      method: "POST",
      body: JSON.stringify({
        name: elements.authName.value,
        password: elements.authPassword.value
      })
    });

    setLoggedIn(payload);
    await refreshAll();
  } catch (error) {
    elements.authMessage.textContent = error.message;
  }
});

elements.logoutBtn.addEventListener("click", async () => {
  await api("/api/logout", { method: "POST", body: JSON.stringify({}) }).catch(() => {});
  setLoggedOut();
});

elements.refreshBtn.addEventListener("click", async () => {
  try {
    await refreshAll();
    showToast("새로고침 완료");
  } catch (error) {
    showToast(error.message);
  }
});

$$("[data-page]").forEach((button) => {
  button.addEventListener("click", () => setPage(button.dataset.page));
});

elements.chatForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  const text = elements.chatInput.value.trim();
  if (!text) return;

  try {
    await api("/api/messages", {
      method: "POST",
      body: JSON.stringify({ text })
    });
    elements.chatInput.value = "";
    await refreshMessages();
    await refreshUsers();
  } catch (error) {
    showToast(error.message);
  }
});

elements.postFile.addEventListener("change", () => {
  const file = elements.postFile.files[0];
  if (!file) {
    elements.fileHint.textContent = "선택된 파일 없음";
    return;
  }

  if (file.size > MAX_FILE_BYTES) {
    elements.fileHint.textContent = "100MB 이하 파일만 업로드할 수 있습니다.";
    elements.postFile.value = "";
    return;
  }

  elements.fileHint.textContent = `${file.name} · ${formatBytes(file.size)}`;
});

elements.postForm.addEventListener("submit", async (event) => {
  event.preventDefault();
  elements.postMessage.textContent = "";

  const file = elements.postFile.files[0];
  if (file && file.size > MAX_FILE_BYTES) {
    elements.postMessage.textContent = "파일 하나의 용량은 100MB 이하여야 합니다.";
    return;
  }

  const formData = new FormData();
  formData.append("title", elements.postTitle.value);
  formData.append("body", elements.postBody.value);
  if (file) formData.append("file", file);

  try {
    const payload = await api("/api/posts", {
      method: "POST",
      body: formData
    });

    state.stats = payload.stats;
    elements.postForm.reset();
    elements.fileHint.textContent = "선택된 파일 없음";
    elements.postMessage.textContent = "";
    await refreshPosts();
    showToast("게시물이 등록되었습니다.");
  } catch (error) {
    elements.postMessage.textContent = error.message;
  }
});

window.addEventListener("focus", () => {
  if (state.user) refreshAll().catch(() => {});
});

setAuthMode("login");
loadSession().catch((error) => {
  elements.authMessage.textContent = error.message;
  setLoggedOut();
});

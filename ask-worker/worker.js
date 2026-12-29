/**
 * 电梯问答社区 · 阶段三 Worker（账号体系 + 提交审核 + 自动发布）
 *
 * 依赖（Cloudflare 控制台配置）：
 *   - D1 数据库绑定：env.DB（表结构见部署文档）
 *   - 机密 GITHUB_TOKEN：GitHub 令牌，需 Issues: write + Contents: write
 *   - 文本变量 SESSION_SECRET：随机串，用于签名登录 Cookie
 *
 * 规则：注册需手机号+邮箱+密码（无需验证）；登录用手机号+密码；
 *       忘记密码 = 手机号+邮箱同时匹配即可设置新密码；
 *       提问/回答一律管理员人工审核后发布（内容安全红线）。
 */

const REPO = 'AIdianti/elevator-qa'; // 你的GitHub用户名/elevator-qa

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
};

const COOKIE_MAX_AGE = 7 * 24 * 3600; // 登录态 7 天

export default {
  async fetch(request, env) {
    if (request.method === 'OPTIONS') return new Response(null, { headers: CORS });
    if (!env.DB) return json({ error: '服务器未配置数据库' }, 500, CORS);

    const url = new URL(request.url);
    const p = url.pathname;
    try {
      if (p === '/api/register' && request.method === 'POST') return await register(request, env);
      if (p === '/api/login' && request.method === 'POST') return await login(request, env);
      if (p === '/api/logout' && request.method === 'POST') return logout();
      if (p === '/api/me') return await me(request, env);
      if (p === '/api/reset-password' && request.method === 'POST') return await resetPassword(request, env);
      if (p === '/api/upload' && request.method === 'POST') return await upload(request, env);
      if (p === '/api/submit' && request.method === 'POST') return await submit(request, env);
      if (p === '/api/my') return await my(request, env);
      if (p === '/api/admin/list') return await adminList(request, env);
      if (p === '/api/admin/review' && request.method === 'POST') return await adminReview(request, env);
      if (p === '/api/admin/published') return await adminPublished(request, env);
      if (p === '/api/admin/delete' && request.method === 'POST') return await adminDelete(request, env);
      if (p === '/api/admin/post-qa' && request.method === 'POST') return await adminPostQa(request, env);
      if (p === '/api/admin/articles') return await adminArticles(request, env);
      if (p === '/api/admin/article') return await adminArticleGet(request, env);
      if (p === '/api/admin/article-save' && request.method === 'POST') return await adminArticleSave(request, env);
      if (p === '/api/admin/ledger') return await adminLedger(request, env);
      if (p === '/api/ranking') return await ranking(env);
      if (p === '/api/update-profile' && request.method === 'POST') return await updateProfile(request, env);
      return json({ error: 'Not Found' }, 404, CORS);
    } catch (e) {
      return json({ error: '服务器错误' }, 500, CORS);
    }
  },
};

/* ---------- 工具 ---------- */

function json(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...extraHeaders },
  });
}

function withCors(headers = {}) {
  return { ...CORS, ...headers };
}

async function readBody(request) {
  try { return await request.json(); } catch (e) { return {}; }
}

function now() {
  return new Date().toISOString();
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return [...buf].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function hashPassword(password, saltHex) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const salt = new Uint8Array(saltHex.match(/../g).map((h) => parseInt(h, 16)));
  const bits = await crypto.subtle.deriveBits(
    { name: 'PBKDF2', salt, iterations: 100000, hash: 'SHA-256' },
    key,
    256
  );
  return [...new Uint8Array(bits)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  return new Uint8Array(hex.match(/../g).map((h) => parseInt(h, 16)));
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

async function hmacHex(data, secret) {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(data));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

async function signSession(uid, env) {
  const payload = btoa(JSON.stringify({ uid, exp: Date.now() + COOKIE_MAX_AGE * 1000 }))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const sig = await hmacHex(payload, env.SESSION_SECRET);
  return payload + '.' + sig;
}

async function verifySession(cookie, env) {
  if (!cookie) return null;
  const parts = cookie.split('.');
  if (parts.length !== 2) return null;
  const [payload, sig] = parts;
  let expect;
  try { expect = await hmacHex(payload, env.SESSION_SECRET); } catch (e) { return null; }
  if (!safeEqual(sig, expect)) return null;
  try {
    const data = JSON.parse(atob(payload.replace(/-/g, '+').replace(/_/g, '/')));
    if (!data.uid || !data.exp || data.exp < Date.now()) return null;
    return data.uid;
  } catch (e) { return null; }
}

function setCookieHeader(sid) {
  return { 'Set-Cookie': 'sid=' + sid + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + COOKIE_MAX_AGE };
}

function clearCookieHeader() {
  return { 'Set-Cookie': 'sid=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0' };
}

function maskPhone(phone) {
  return phone ? phone.slice(0, 3) + '****' + phone.slice(7) : '';
}

function maskEmail(email) {
  if (!email) return '';
  const at = email.indexOf('@');
  if (at <= 1) return email;
  return email[0] + '***' + email.slice(at);
}

function displayName(user) {
  return user.nickname || maskPhone(user.phone);
}

async function getSessionUser(request, env) {
  // 优先 Authorization 头（localStorage token），Cookie 仅作兼容
  const auth = request.headers.get('Authorization') || '';
  const m = auth.match(/^Bearer\s+(.+)$/);
  let uid = null;
  if (m) uid = await verifySession(m[1].trim(), env);
  if (!uid) {
    const cookie = (request.headers.get('Cookie') || '').match(/(?:^|;\s*)sid=([^;]+)/);
    if (cookie) uid = await verifySession(cookie[1], env);
  }
  if (!uid) return null;
  return env.DB.prepare('SELECT * FROM users WHERE id=?').bind(uid).first();
}

function publicUser(u) {
  return { id: u.id, phone: maskPhone(u.phone), email: maskEmail(u.email), nickname: u.nickname, role: u.role, coins: u.coins || 0, created_at: u.created_at };
}

function base64FromUtf8(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function utf8FromBase64(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function slugifyTitle(title) {
  const s = title.toLowerCase().replace(/[^\w一-鿿]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 50);
  return s || 'q' + Date.now();
}

function yamlQuote(v) {
  return '"' + String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, ' ').trim() + '"';
}

async function gh(requestPath, options, env) {
  const res = await fetch('https://api.github.com/repos/' + REPO + requestPath, {
    method: (options && options.method) || 'GET',
    headers: {
      'User-Agent': 'elevator-qa-ask-worker',
      Authorization: 'Bearer ' + env.GITHUB_TOKEN,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'Content-Type': 'application/json',
    },
    body: options && options.body ? JSON.stringify(options.body) : undefined,
  });
  return res;
}

/* ---------- 注册 / 登录 ---------- */

async function register(request, env) {
  const b = await readBody(request);
  const phone = String(b.phone || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const nickname = String(b.nickname || '').trim().slice(0, 30);
  const pwd = String(b.password || '');
  const pwd2 = String(b.password2 || '');

  if (!/^1[3-9]\d{9}$/.test(phone)) return json({ error: '手机号格式不正确' }, 400, CORS);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: '邮箱格式不正确' }, 400, CORS);
  if (pwd.length < 6 || pwd.length > 72) return json({ error: '密码长度需 6-72 位' }, 400, CORS);
  if (pwd !== pwd2) return json({ error: '两次输入的密码不一致' }, 400, CORS);

  const dup = await env.DB.prepare('SELECT id FROM users WHERE phone=? OR email=?').bind(phone, email).first();
  if (dup) return json({ error: '该手机号或邮箱已被注册' }, 400, CORS);
  if (nickname) {
    const ndup = await env.DB.prepare('SELECT id FROM users WHERE nickname=?').bind(nickname).first();
    if (ndup) return json({ error: '该昵称已被使用，请换一个' }, 400, CORS);
  }

  const salt = randomHex(16);
  const hash = await hashPassword(pwd, salt);
  const count = await env.DB.prepare('SELECT COUNT(*) AS c FROM users').first();
  const role = count.c === 0 ? 'admin' : 'user'; // 首个注册用户为管理员

  await env.DB.prepare(
    'INSERT INTO users(phone, email, nickname, password_hash, password_salt, role, status, created_at) VALUES(?,?,?,?,?,?,?,?)'
  ).bind(phone, email, nickname, hash, salt, role, 'normal', now()).run();

  const user = await env.DB.prepare('SELECT * FROM users WHERE phone=?').bind(phone).first();
  let sid = null;
  try { sid = await signSession(user.id, env); } catch (e) { /* 会话密钥未配置时也允许注册成功 */ }
  const headers = sid ? withCors(setCookieHeader(sid)) : CORS;
  return json({ ok: true, message: '注册成功', user: publicUser(user), token: sid }, 200, headers);
}

async function login(request, env) {
  const b = await readBody(request);
  const phone = String(b.phone || '').trim();
  const pwd = String(b.password || '');
  if (!/^1[3-9]\d{9}$/.test(phone) || !pwd) return json({ error: '手机号或密码不正确' }, 400, CORS);

  const user = await env.DB.prepare('SELECT * FROM users WHERE phone=?').bind(phone).first();
  if (!user) return json({ error: '手机号或密码不正确' }, 400, CORS);
  if (user.status !== 'normal') return json({ error: '账号已被禁用' }, 403, CORS);

  if (user.locked_until && user.locked_until > now()) {
    return json({ error: '尝试次数过多，请 15 分钟后再试' }, 403, CORS);
  }

  const hash = await hashPassword(pwd, user.password_salt);
  if (!safeEqual(hash, user.password_hash)) {
    const fails = (user.login_fails || 0) + 1;
    const locked = fails >= 5 ? new Date(Date.now() + 15 * 60 * 1000).toISOString() : null;
    await env.DB.prepare('UPDATE users SET login_fails=?, locked_until=? WHERE id=?')
      .bind(fails, locked, user.id).run();
    return json({ error: fails >= 5 ? '尝试次数过多，账号已锁定 15 分钟' : '手机号或密码不正确' }, 400, CORS);
  }

  await env.DB.prepare('UPDATE users SET login_fails=0, locked_until=NULL WHERE id=?').bind(user.id).run();
  let sid;
  try { sid = await signSession(user.id, env); } catch (e) {
    return json({ error: '服务器未配置会话密钥（SESSION_SECRET），请联系管理员' }, 500, CORS);
  }
  return json({ ok: true, message: '登录成功', user: publicUser(user), token: sid }, 200, withCors(setCookieHeader(sid)));
}

function logout() {
  return json({ ok: true }, 200, withCors(clearCookieHeader()));
}

async function me(request, env) {
  const user = await getSessionUser(request, env);
  return json({ user: user ? publicUser(user) : null }, 200, CORS);
}

async function resetPassword(request, env) {
  const b = await readBody(request);
  const phone = String(b.phone || '').trim();
  const email = String(b.email || '').trim().toLowerCase();
  const pwd = String(b.password || '');
  const pwd2 = String(b.password2 || '');
  if (!/^1[3-9]\d{9}$/.test(phone)) return json({ error: '手机号格式不正确' }, 400, CORS);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return json({ error: '邮箱格式不正确' }, 400, CORS);
  if (pwd.length < 6 || pwd.length > 72) return json({ error: '密码长度需 6-72 位' }, 400, CORS);
  if (pwd !== pwd2) return json({ error: '两次输入的密码不一致' }, 400, CORS);

  const user = await env.DB.prepare('SELECT * FROM users WHERE phone=? AND email=?').bind(phone, email).first();
  if (!user) return json({ error: '手机号与邮箱不匹配，无法重置' }, 400, CORS);

  const salt = randomHex(16);
  const hash = await hashPassword(pwd, salt);
  await env.DB.prepare('UPDATE users SET password_hash=?, password_salt=?, login_fails=0, locked_until=NULL WHERE id=?')
    .bind(hash, salt, user.id).run();
  return json({ ok: true, message: '密码已重置，请用新密码登录' }, 200, CORS);
}

/* ---------- 媒体上传（需登录，存 GitHub 仓库 public/media/） ---------- */

async function upload(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: '请先登录' }, 401, CORS);

  let form;
  try { form = await request.formData(); } catch (e) { return json({ error: '请求格式错误' }, 400, CORS); }
  const file = form.get('file');
  if (!file || typeof file === 'string') return json({ error: '未收到文件' }, 400, CORS);

  const name = String(file.name || '').toLowerCase();
  const isImg = /\.(jpg|jpeg|png)$/.test(name);
  const isVid = /\.mp4$/.test(name);
  if (!isImg && !isVid) return json({ error: '仅支持 jpg/jpeg/png 图片与 mp4 视频' }, 400, CORS);
  if (file.size > 20 * 1024 * 1024) return json({ error: '单个文件不能超过 20MB' }, 400, CORS);

  const ext = isVid ? 'mp4' : (name.endsWith('.png') ? 'png' : 'jpg');
  const filename = user.id + '-' + crypto.randomUUID() + '.' + ext;
  const path = 'public/media/' + filename;

  const buf = await file.arrayBuffer();
  const res = await gh('/contents/' + path, {
    method: 'PUT',
    body: { message: '上传媒体：' + filename, content: base64FromBytes(new Uint8Array(buf)) },
  }, env);
  if (!res.ok) return json({ error: '媒体上传失败（' + res.status + '），请稍后重试' }, 502, CORS);

  return json({ ok: true, url: '/media/' + filename }, 200, CORS);
}

function base64FromBytes(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(bin);
}

function mediaToMd(media) {
  if (!Array.isArray(media) || !media.length) return '';
  return media
    .map(function (m) {
      if (!m || !m.url) return '';
      return m.type === 'video'
        ? '<video controls preload="metadata" style="max-width:100%;border-radius:8px" src="' + m.url + '"></video>'
        : '![图片](' + m.url + ')';
    })
    .join('\n\n');
}

/* ---------- 提交（需登录） ---------- */

async function submit(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: '请先登录' }, 401, CORS);

  const b = await readBody(request);
  if (String(b.company || '').trim()) return json({ error: '提交失败，请重试' }, 400, CORS);

  const contact = String(b.contact || '').trim().slice(0, 100);
  const type = b.type === 'answer' ? 'answer' : 'question';

  // 媒体校验：图片 ≤5、视频 ≤3、仅本 Worker 域内的媒体地址
  const mediaRaw = Array.isArray(b.media) ? b.media : [];
  const media = mediaRaw.filter(
    (m) => m && (m.type === 'image' || m.type === 'video') && typeof m.url === 'string' && m.url.includes('/media/')
  );
  const imgCount = media.filter((m) => m.type === 'image').length;
  const vidCount = media.filter((m) => m.type === 'video').length;
  if (imgCount > 5) return json({ error: '图片最多 5 张' }, 400, CORS);
  if (vidCount > 3) return json({ error: '视频最多 3 段' }, 400, CORS);
  const mediaJson = JSON.stringify(media);

  if (type === 'question') {
    const title = String(b.title || '').trim();
    const content = String(b.content || '').trim();
    if (title.length < 4 || title.length > 100) return json({ error: '标题长度需 4-100 字' }, 400, CORS);
    if (content.length < 10 || content.length > 5000) return json({ error: '问题描述长度需 10-5000 字' }, 400, CORS);
    await env.DB.prepare(
      'INSERT INTO submissions(user_id, type, content, contact, media_json, status, created_at) VALUES(?,?,?,?,?,?,?)'
    ).bind(user.id, 'question', '## 问题\n\n' + title + '\n\n' + content, contact, mediaJson, 'PENDING', now()).run();
  } else {
    const questionTitle = String(b.questionTitle || '').trim();
    const questionUrl = String(b.questionUrl || '').trim();
    const cred = String(b.cred || '').trim().slice(0, 200);
    const content = String(b.content || '').trim();
    if (!questionTitle) return json({ error: '请选择要回答的问题' }, 400, CORS);
    if (content.length < 10 || content.length > 5000) return json({ error: '回答长度需 10-5000 字' }, 400, CORS);
    // 已确认回答的问题不可再回答（后端硬校验）
    const qm = questionUrl && questionUrl.match(/\/questions\/([^/]+)/);
    if (qm) {
      try {
        const qget = await gh('/contents/src/content/questions/' + qm[1] + '.md', null, env);
        if (qget.ok) {
          const qf = await qget.json();
          const qc = utf8FromBase64(qf.content);
          const answered =
            qc.includes('## 补充回答（') ||
            (qc.includes('## 答案') && !qc.includes('认证答主整理中'));
          if (answered) return json({ error: '该问题已有确认回答，不能再回答' }, 400, CORS);
        }
      } catch (e) { /* 校验失败不阻塞提交，审核兜底 */ }
    }
    await env.DB.prepare(
      'INSERT INTO submissions(user_id, type, question_title, question_url, content, contact, media_json, status, created_at) VALUES(?,?,?,?,?,?,?,?,?)'
    ).bind(user.id, 'answer', questionTitle, questionUrl, content, contact, mediaJson, 'PENDING', now()).run();
  }
  return json({ ok: true, message: '提交成功！管理员审核后会发布' }, 200, CORS);
}

async function my(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: '请先登录' }, 401, CORS);
  const rows = await env.DB.prepare(
    'SELECT id, type, question_title, content, status, reject_reason, published_slug, created_at FROM submissions WHERE user_id=? ORDER BY id DESC LIMIT 50'
  ).bind(user.id).all();
  let ledger = { results: [] };
  try {
    ledger = await env.DB.prepare(
      'SELECT amount, reason, created_at FROM coin_ledger WHERE user_id=? ORDER BY id DESC LIMIT 20'
    ).bind(user.id).all();
  } catch (e) { /* coin_ledger 未建时忽略 */ }
  return json({ list: rows.results, ledger: ledger.results, coins: user.coins || 0 }, 200, CORS);
}

async function updateProfile(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: '请先登录' }, 401, CORS);
  const b = await readBody(request);
  const nickname = String(b.nickname || '').trim().slice(0, 30);
  if (!nickname) return json({ error: '昵称不能为空' }, 400, CORS);
  const ndup = await env.DB.prepare('SELECT id FROM users WHERE nickname=? AND id != ?').bind(nickname, user.id).first();
  if (ndup) return json({ error: '该昵称已被使用，请换一个' }, 400, CORS);
  await env.DB.prepare('UPDATE users SET nickname=? WHERE id=?').bind(nickname, user.id).run();
  const fresh = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(user.id).first();
  return json({ ok: true, message: '昵称已更新', user: publicUser(fresh) }, 200, CORS);
}

async function adminPublished(request, env) {
  await requireAdmin(request, env);
  const rows = await env.DB.prepare(
    "SELECT id, type, question_title, content, published_slug, status, created_at FROM submissions WHERE status IN ('APPROVED','DELETED') ORDER BY id DESC LIMIT 100"
  ).all();
  return json({ list: rows.results }, 200, CORS);
}

async function adminDelete(request, env) {
  await requireAdmin(request, env);
  const b = await readBody(request);
  const id = Number(b.id);
  if (!id) return json({ error: '参数错误' }, 400, CORS);
  const sub = await env.DB.prepare("SELECT * FROM submissions WHERE id=? AND status='APPROVED'").bind(id).first();
  if (!sub) return json({ error: '该内容不存在或未发布' }, 400, CORS);
  if (!sub.published_slug) return json({ error: '缺少发布信息' }, 400, CORS);

  const markDeleted = async function () {
    await env.DB.prepare("UPDATE submissions SET status='DELETED', reviewed_at=? WHERE id=?").bind(now(), id).run();
  };

  if (sub.type === 'question') {
    const path = 'src/content/questions/' + sub.published_slug + '.md';
    const get = await gh('/contents/' + path, null, env);
    if (get.status === 404) { await markDeleted(); return json({ ok: true, message: '文件已不存在，记录已标记删除' }, 200, CORS); }
    if (!get.ok) return json({ error: '读取文件失败（' + get.status + '）' }, 502, CORS);
    const file = await get.json();
    const qContent = utf8FromBase64(file.content);
    const answered =
      qContent.includes('## 补充回答（') ||
      (qContent.includes('## 答案') && !qContent.includes('认证答主整理中'));
    const del = await gh('/contents/' + path, { method: 'DELETE', body: { message: '删除问答：' + sub.published_slug, sha: file.sha } }, env);
    if (!del.ok) return json({ error: '删除失败（' + del.status + '）' }, 502, CORS);
    if (!answered) {
      // 未回答的问题删除后，电梯币退回管理员
      const adm = await env.DB.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id ASC LIMIT 1").first();
      if (adm && adm.id !== sub.user_id) await awardCoins(env, adm.id, 5, '删除未回答问题退回', id);
    }
  } else {
    const path = 'src/content/questions/' + sub.published_slug + '.md';
    const get = await gh('/contents/' + path, null, env);
    if (get.status === 404) { await markDeleted(); return json({ ok: true, message: '问题文件已不存在，记录已标记删除' }, 200, CORS); }
    if (!get.ok) return json({ error: '读取文件失败（' + get.status + '）' }, 502, CORS);
    const file = await get.json();
    const content = utf8FromBase64(file.content);
    const anchor = '<!-- answer-' + id + ' -->';
    const ai = content.indexOf(anchor);
    if (ai === -1) return json({ error: '该回答无法精确定位（旧版本发布），可删除整篇问题或手动编辑文件' }, 400, CORS);
    const afterAnchor = content.indexOf('\n', ai);
    let end = content.length;
    const nextAnchor = content.indexOf('<!-- answer-', afterAnchor + 1);
    if (nextAnchor !== -1) end = nextAnchor;
    else {
      const nextHeading = content.indexOf('\n## ', afterAnchor + 1);
      if (nextHeading !== -1) end = nextHeading + 1;
    }
    const newContent = content.slice(0, ai) + content.slice(end);
    const put = await gh('/contents/' + path, { method: 'PUT', body: { message: '删除回答（#' + id + '）', content: base64FromUtf8(newContent), sha: file.sha } }, env);
    if (!put.ok) return json({ error: '删除失败（' + put.status + '）' }, 502, CORS);
  }

  await markDeleted();
  return json({ ok: true, message: '已删除' }, 200, CORS);
}

/* 管理员直接发布问答（不涉及电梯币） */
async function adminPostQa(request, env) {
  const adm = await requireAdmin(request, env);
  const b = await readBody(request);
  const title = String(b.title || '').trim();
  const content = String(b.content || '').trim();
  const answer = String(b.answer || '').trim();
  if (title.length < 4 || title.length > 100) return json({ error: '标题长度需 4-100 字' }, 400, CORS);
  if (content.length < 10 || content.length > 5000) return json({ error: '问题内容长度需 10-5000 字' }, 400, CORS);
  if (answer.length < 1 || answer.length > 10000) return json({ error: '请填写答案内容' }, 400, CORS);
  const description = String(b.description || '').trim().slice(0, 100) || content.replace(/\s+/g, ' ').slice(0, 60);
  const tags = Array.isArray(b.tags) ? b.tags.map(String).filter(Boolean).slice(0, 5) : [];
  const difficulty = b.difficulty === '进阶' ? '进阶' : '基础';
  const answeredBy = String(b.answeredBy || '').trim().slice(0, 50) || '管理员';
  const date = now().slice(0, 10);
  const md = [
    '---',
    'title: ' + yamlQuote(title),
    'description: ' + yamlQuote(description),
    'tags: [' + tags.map(yamlQuote).join(', ') + ']',
    'difficulty: ' + difficulty,
    'status: normal',
    'askedBy: ' + yamlQuote(displayName(adm)),
    'answeredBy: ' + yamlQuote(answeredBy),
    'date: ' + date,
    'related: []',
    '---',
    '',
    '## 问题',
    '',
    content,
    '',
    '## 答案',
    '',
    answer,
    '',
  ].join('\n');
  const slug = slugifyTitle(title);
  let path = 'src/content/questions/' + slug + '.md';
  let res = await gh('/contents/' + path, { method: 'PUT', body: { message: '管理员发布问答：' + title, content: base64FromUtf8(md) } }, env);
  if (res.status === 422) {
    path = 'src/content/questions/' + slug + '-' + Date.now() + '.md';
    res = await gh('/contents/' + path, { method: 'PUT', body: { message: '管理员发布问答：' + title, content: base64FromUtf8(md) } }, env);
  }
  if (!res.ok) return json({ error: '发布失败（' + res.status + '）' }, 502, CORS);
  return json({ ok: true, message: '已发布', slug: path.replace('src/content/questions/', '').replace('.md', '') }, 200, CORS);
}

/* 知识库管理（不涉及电梯币） */
async function adminArticles(request, env) {
  await requireAdmin(request, env);
  const res = await gh('/contents/src/content/articles', null, env);
  if (!res.ok) return json({ error: '读取知识库失败（' + res.status + '）' }, 502, CORS);
  const list = await res.json();
  const items = (Array.isArray(list) ? list : [])
    .filter(function (f) { return f.type === 'file' && f.name.endsWith('.md'); })
    .map(function (f) { return f.name.replace(/\.md$/, ''); });
  return json({ list: items }, 200, CORS);
}

async function adminArticleGet(request, env) {
  await requireAdmin(request, env);
  const url = new URL(request.url);
  const slug = (url.searchParams.get('slug') || '').trim();
  if (!slug) return json({ error: '缺少参数' }, 400, CORS);
  const res = await gh('/contents/src/content/articles/' + slug + '.md', null, env);
  if (!res.ok) return json({ error: '读取失败（' + res.status + '）' }, 502, CORS);
  const file = await res.json();
  return json({ ok: true, md: utf8FromBase64(file.content), sha: file.sha }, 200, CORS);
}

async function adminArticleSave(request, env) {
  await requireAdmin(request, env);
  const b = await readBody(request);
  const slug = String(b.slug || '').trim();
  const md = String(b.md || '');
  if (!slug || md.length < 10) return json({ error: '参数错误' }, 400, CORS);
  if (!md.startsWith('---')) return json({ error: '请保留文件开头的 --- 格式头' }, 400, CORS);
  const res = await gh('/contents/src/content/articles/' + slug + '.md', null, env);
  if (!res.ok) return json({ error: '读取原文件失败（' + res.status + '）' }, 502, CORS);
  const file = await res.json();
  const put = await gh('/contents/src/content/articles/' + slug + '.md', {
    method: 'PUT',
    body: { message: '更新知识库：' + slug, content: base64FromUtf8(md), sha: file.sha },
  }, env);
  if (!put.ok) return json({ error: '保存失败（' + put.status + '）' }, 502, CORS);
  return json({ ok: true, message: '已保存，1-2 分钟后网站更新' }, 200, CORS);
}

async function adminLedger(request, env) {
  await requireAdmin(request, env);
  let rows;
  try {
    rows = await env.DB.prepare(
      "SELECT l.amount, l.reason, l.created_at, u.nickname, u.phone FROM coin_ledger l JOIN users u ON u.id = l.user_id ORDER BY l.id DESC LIMIT 100"
    ).all();
  } catch (e) { rows = { results: [] }; }
  return json({ list: rows.results.map((r) => ({ ...r, phone: maskPhone(r.phone) })) }, 200, CORS);
}

async function ranking(env) {
  let rows;
  try {
    rows = await env.DB.prepare(
      "SELECT id, nickname, phone, coins FROM users WHERE coins > 0 AND role != 'admin' ORDER BY coins DESC LIMIT 50"
    ).all();
  } catch (e) { rows = { results: [] }; }
  return json({ list: rows.results.map((r) => ({ ...r, phone: maskPhone(r.phone) })) }, 200, CORS);
}

/* 电梯币发放（纯虚拟积分，无现金价值；每日全平台上限 5000） */
async function awardCoins(env, userId, amount, reason, refId) {
  if (!amount) return;
  try {
    const today = await env.DB.prepare(
      "SELECT COALESCE(SUM(amount),0) AS s FROM coin_ledger WHERE amount > 0 AND date(created_at) = date('now')"
    ).first();
    if ((today && today.s || 0) + amount > 5000) return; // 超每日上限不发放
    await env.DB.prepare(
      'INSERT INTO coin_ledger(user_id, amount, reason, ref_id, created_at) VALUES(?,?,?,?,?)'
    ).bind(userId, amount, reason, refId, now()).run();
    await env.DB.prepare('UPDATE users SET coins = coins + ? WHERE id=?').bind(amount, userId).run();
  } catch (e) { /* 流水表未建时忽略，不影响发布 */ }
}

/* ---------- 管理审核（仅 admin） ---------- */

async function requireAdmin(request, env) {
  const user = await getSessionUser(request, env);
  if (!user) return json({ error: '请先登录' }, 401, CORS);
  if (user.role !== 'admin') return json({ error: '无权限' }, 403, CORS);
  return user;
}

async function adminList(request, env) {
  await requireAdmin(request, env);
  const rows = await env.DB.prepare(
    `SELECT s.id, s.type, s.question_title, s.content, s.media_json, s.status, s.created_at,
            u.nickname, u.phone
     FROM submissions s JOIN users u ON u.id = s.user_id
     WHERE s.status='PENDING' ORDER BY s.id ASC LIMIT 100`
  ).all();
  return json({ list: rows.results.map((r) => ({ ...r, phone: maskPhone(r.phone) })) }, 200, CORS);
}

async function adminReview(request, env) {
  await requireAdmin(request, env);
  const b = await readBody(request);
  const id = Number(b.id);
  const action = b.action === 'approve' ? 'approve' : b.action === 'reject' ? 'reject' : null;
  if (!id || !action) return json({ error: '参数错误' }, 400, CORS);

  const sub = await env.DB.prepare('SELECT * FROM submissions WHERE id=?').bind(id).first();
  if (!sub || sub.status !== 'PENDING') return json({ error: '该提交不存在或已处理' }, 400, CORS);
  const user = await env.DB.prepare('SELECT * FROM users WHERE id=?').bind(sub.user_id).first();

  if (action === 'reject') {
    const reason = String(b.rejectReason || '').trim().slice(0, 200) || '内容不符合社区规范';
    await env.DB.prepare('UPDATE submissions SET status=?, reject_reason=?, reviewed_at=? WHERE id=?')
      .bind('REJECTED', reason, now(), id).run();
    return json({ ok: true, message: '已驳回' }, 200, CORS);
  }

  // approve：自动发布
  let media = [];
  try { media = JSON.parse(sub.media_json || '[]'); } catch (e) {}
  let published;
  if (sub.type === 'question') {
    published = await publishQuestion(sub, user, media, env);
  } else {
    published = await publishAnswer(sub, user, media, env);
  }
  if (!published.ok) return json({ error: published.error }, 502, CORS);

  await env.DB.prepare('UPDATE submissions SET status=?, published_slug=?, reviewed_at=? WHERE id=?')
    .bind('APPROVED', published.slug, now(), id).run();
  const amount = sub.type === 'question' ? -5 : 5;
  const reason = sub.type === 'question' ? '提问发布' : '回答发布';
  await awardCoins(env, sub.user_id, amount, reason, id);
  if (sub.type === 'question') {
    // 提问费归管理员（提问者与管理员同一人时净额为零，跳过）
    const adm = await env.DB.prepare("SELECT id FROM users WHERE role='admin' ORDER BY id ASC LIMIT 1").first();
    if (adm && adm.id !== sub.user_id) await awardCoins(env, adm.id, 5, '提问费收入', id);
  }
  return json({ ok: true, message: sub.type === 'question' ? '已发布（提问者 -5 币）' : '已发布（回答者 +5 币）' }, 200, CORS);
}

async function publishQuestion(sub, user, media, env) {
  const title = sub.content.split('\n').find((l) => l.startsWith('## 问题')) ? extractTitle(sub.content) : '未命名问题';
  // content 格式：## 问题\n\n{title}\n\n{body}
  const lines = sub.content.split('\n\n');
  const bodyText = lines.slice(2).join('\n\n').trim();
  const desc = bodyText.replace(/\s+/g, ' ').slice(0, 60);
  const date = now().slice(0, 10);
  const asker = displayName(user);
  const mediaBlock = mediaToMd(media);
  const mdParts = [
    '---',
    'title: ' + yamlQuote(title),
    'description: ' + yamlQuote(desc),
    'tags: [用户提问]',
    'difficulty: 基础',
    'status: normal',
    'askedBy: ' + yamlQuote(asker),
    'answeredBy: ""',
    'date: ' + date,
    'related: []',
    '---',
    '',
    '## 问题',
    '',
    bodyText,
  ];
  if (mediaBlock) mdParts.push('', mediaBlock);
  mdParts.push('', '## 答案', '', '> 认证答主整理中，欢迎提交回答。', '');
  const md = mdParts.join('\n');

  const slug = slugifyTitle(title);
  const path = 'src/content/questions/' + slug + '.md';
  const res = await gh('/contents/' + path, {
    method: 'PUT',
    body: { message: '新增问答：' + title, content: base64FromUtf8(md) },
  }, env);
  if (res.status === 422) {
    const res2 = await gh('/contents/' + path.replace('.md', '-' + sub.id + '.md'), {
      method: 'PUT',
      body: { message: '新增问答：' + title, content: base64FromUtf8(md) },
    }, env);
    if (!res2.ok) return { ok: false, error: '发布失败（' + res2.status + '）' };
    return { ok: true, slug: slug + '-' + sub.id };
  }
  if (!res.ok) return { ok: false, error: '发布失败（' + res.status + '）' };
  return { ok: true, slug };
}

function extractTitle(content) {
  const m = content.match(/## 问题\s*\n\s*([^\n]+)/);
  return m ? m[1].trim() : '未命名问题';
}

async function publishAnswer(sub, user, media, env) {
  // 从 question_url 提取 slug：/questions/{slug}/
  const m = sub.question_url && sub.question_url.match(/\/questions\/([^/]+)/);
  const slug = m ? m[1] : null;
  if (!slug) return { ok: false, error: '对应问题地址无效' };

  const path = 'src/content/questions/' + slug + '.md';
  const get = await gh('/contents/' + path, null, env);
  if (get.status === 404) return { ok: false, error: '对应问题文件不存在，请联系管理员' };
  if (!get.ok) return { ok: false, error: '读取问题文件失败（' + get.status + '）' };

  const file = await get.json();
  const oldContent = utf8FromBase64(file.content);
  const mediaBlock = mediaToMd(media);
  const append = '\n<!-- answer-' + sub.id + ' -->\n\n## 补充回答（' + displayName(user) + '）\n\n' + sub.content + (mediaBlock ? '\n\n' + mediaBlock : '') + '\n';
  const newContent = oldContent + append;

  const put = await gh('/contents/' + path, {
    method: 'PUT',
    body: { message: '补充回答：' + sub.question_title, content: base64FromUtf8(newContent), sha: file.sha },
  }, env);
  if (!put.ok) return { ok: false, error: '发布失败（' + put.status + '）' };
  return { ok: true, slug };
}

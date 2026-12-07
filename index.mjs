// Gemini AGY 反代：纯净独立的 Gemini 网页版反代服务，专供 Antigravity（及其他勾选的 agent）调用
import { spawn as spawnChild } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_DIR = path.join(HERE, 'server');
const REQUIREMENTS = path.join(SERVER_DIR, 'requirements.txt');
const APP_TITLE = 'Gemini Proxy';
const RESTART_KEYS = ['mode', 'python', 'port', 'externalUrl', 'apiKey'];
const FALLBACK_MODELS = [
  { id: 'gemini-argon', name: 'Gemini 4 Argon' },
  { id: 'gemini-pro', name: 'Gemini 3.1 Pro' },
  { id: 'gemini-flash-lite', name: 'Gemini Flash Lite' },
];
const BROKEN_MODELS = new Set(['gemini-flash']);
const PREFERRED_MODEL = 'gemini-argon';
const isWin = process.platform === 'win32';

export function apply(ctx) {
  let cfg = ctx.config;
  const home = path.join(ctx.dataDir, 'home');
  const venv = path.join(ctx.dataDir, 'venv');
  const ownVenvPy = path.join(venv, isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python');
  const dataRoot = path.dirname(ctx.dataDir);
  const siblingVenvPy = [
    path.join(dataRoot, 'gemini-studio', 'venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python'),
    path.join(dataRoot, 'gemini-web', 'venv', isWin ? 'Scripts' : 'bin', isWin ? 'python.exe' : 'python'),
  ];
  const importSources = [
    path.join(dataRoot, 'gemini-studio', 'home', 'state.json'),
    path.join(dataRoot, 'gemini-web', 'home', 'state.json'),
  ];

  let phase = 'starting';
  let lastErr = '';
  let proc = null;
  let setupChild = null;
  let overview = null;
  let overviewAt = 0;
  let svc = null;
  let disposed = false;
  ctx.onDispose(() => { disposed = true; try { setupChild?.kill(); } catch {} });

  const activePy = () => {
    if (existsSync(ownVenvPy)) return ownVenvPy;
    for (const p of siblingVenvPy) if (existsSync(p)) return p;
    return ownVenvPy;
  };

  const localKey = () => {
    let k = ctx.store.get('apiKey', '');
    if (!k) { k = 'gap-' + randomBytes(18).toString('hex'); ctx.store.set('apiKey', k); }
    return k;
  };
  const base = () => (cfg.mode === 'external' ? String(cfg.externalUrl || '').replace(/\/+$/, '') : `http://127.0.0.1:${cfg.port}`);
  const key = () => (cfg.mode === 'external' ? String(cfg.apiKey || '') : localKey());

  async function call(method, p, body, timeoutMs = 15_000) {
    let r;
    try {
      r = await fetch(base() + p, {
        method,
        headers: { 'content-type': 'application/json', ...(key() ? { authorization: 'Bearer ' + key() } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (e) {
      const why = e?.name === 'TimeoutError' ? '超时' : '连不上';
      throw Object.assign(new Error(`反代${why}（${base()}）`), { status: 502 });
    }
    const text = await r.text();
    let j = null;
    try { j = text ? JSON.parse(text) : {}; } catch {}
    if (!r.ok) {
      const d = j?.detail ?? j?.error?.message ?? j?.error ?? text.slice(0, 200);
      throw Object.assign(new Error(typeof d === 'string' ? d : JSON.stringify(d)), { status: r.status });
    }
    return j ?? {};
  }
  const ping = async () => {
    try { return (await call('GET', '/api/ping', undefined, 3000)).app === APP_TITLE; } catch { return false; }
  };

  const knownModels = () => {
    const m = ctx.store.get('models', null);
    return Array.isArray(m) && m.length ? m : FALLBACK_MODELS;
  };
  async function refreshModels() {
    const j = await call('GET', '/v1/models');
    const list = (Array.isArray(j.data) ? j.data : []).filter((m) => m && typeof m.id === 'string').map((m) => ({ id: m.id, name: m.display_name || m.id }));
    if (!list.length) return knownModels();
    if (!(overview?.accounts || []).some((a) => a.status === 'ok')) return knownModels();
    if (JSON.stringify(list) !== JSON.stringify(ctx.store.get('models', null))) { ctx.store.set('models', list); provide(); }
    return list;
  }

  const tiers = [
    { id: 'medium', name: '标准', value: { gemini_thinking: false } },
    { id: 'high', name: '深度思考', value: { gemini_thinking: true } },
  ];
  function serviceSpec() {
    const all = knownModels();
    const pick = Array.isArray(cfg.models) && cfg.models.length ? all.filter((m) => cfg.models.includes(m.id)) : all.filter((m) => !BROKEN_MODELS.has(m.id));
    const models = (pick.length ? pick : all).map((m) => ({
      id: m.id, label: m.name || m.id, contextWindow: 200_000, maxOutput: 32_000, vision: false,
      thinking: 'effort', efforts: tiers, effortDefault: cfg.deepThinking ? 'high' : 'medium',
    }));
    const k = key();
    return {
      id: 'default',
      name: cfg.name || 'Gemini 网页版 (AGY)',
      protocol: 'anthropic',
      baseUrl: base(),
      apiKey: k,
      authStyle: k ? 'bearer' : 'none',
      agents: Array.isArray(cfg.agents) ? cfg.agents : [],
      members: cfg.members === true,
      models,
      defaultModel: models.some((m) => m.id === cfg.defaultModel) ? cfg.defaultModel : (models.find((m) => m.id === PREFERRED_MODEL) || models[0]).id,
      timeoutSec: Math.max(300, (cfg.requestTimeout || 180) + 60),
      compat: { promptCaching: false, stripBetas: true, slimBody: true, stripThinkingHistory: true },
    };
  }
  function provide() {
    if (disposed) return;
    const spec = serviceSpec();
    try {
      if (!spec.agents.length) { svc?.dispose(); svc = null; return; }
      if (svc) svc.update(spec);
      else svc = ctx.models.provide(spec);
    } catch (e) { ctx.error('登记模型服务失败：', e?.message || e); }
  }

  async function refreshOverview() {
    try {
      overview = await call('GET', '/api/overview', undefined, 8000);
      overviewAt = Date.now();
      if (phase !== 'setup') { phase = 'running'; lastErr = ''; }
    } catch (e) {
      overview = null;
      if (cfg.mode === 'external') { phase = 'error'; lastErr = e.message; }
    }
    ctx.status.refresh();
    return overview;
  }

  const effectiveProxy = () => String(cfg.proxy || '').trim() || (ctx.has?.('net') ? ctx.net.proxy() : '');
  if (ctx.has?.('net')) ctx.net.onProxyChange(() => {
    if (String(cfg.proxy || '').trim()) return;
    call('POST', '/api/settings', proxySettings()).then(() => ctx.log('已跟随 bridge 出站代理：' + (effectiveProxy() || '直连'))).catch(() => {});
  });

  const proxySettings = () => ({
    proxy: effectiveProxy(),
    cooldown_seconds: cfg.cooldownSec,
    request_timeout: cfg.requestTimeout,
    default_model: cfg.defaultModel || (knownModels().find((m) => m.id === PREFERRED_MODEL) || knownModels()[0]).id,
    thinking: false,
  });

  function writeState() {
    mkdirSync(home, { recursive: true });
    const file = path.join(home, 'state.json');
    let cur = {};
    try { cur = JSON.parse(readFileSync(file, 'utf8')); } catch {}
    let accounts = Array.isArray(cur.accounts) ? cur.accounts : [];
    if (!accounts.length) {
      for (const src of importSources) {
        if (!existsSync(src)) continue;
        try {
          const parsed = JSON.parse(readFileSync(src, 'utf8'));
          if (Array.isArray(parsed?.accounts) && parsed.accounts.length) {
            accounts = parsed.accounts;
            ctx.log(`已自动导入 ${accounts.length} 个已有 Google 账号`);
            break;
          }
        } catch {}
      }
    }
    const next = {
      settings: { ...(cur.settings || {}), ...proxySettings(), host: '127.0.0.1', port: cfg.port, api_key: localKey(), auto_start: false },
      accounts,
    };
    writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  }

  function run(command, args, { timeoutMs = 15 * 60_000 } = {}) {
    return new Promise((resolve, reject) => {
      const tail = [];
      let child;
      try {
        child = spawnChild(command, args, { cwd: SERVER_DIR, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8', PIP_DISABLE_PIP_VERSION_CHECK: '1' } });
      } catch (e) { reject(e); return; }
      setupChild = child;
      const keep = (d) => { for (const line of d.toString().split(/\r?\n/)) if (line.trim()) { tail.push(line); if (tail.length > 30) tail.shift(); } };
      child.stdout.on('data', keep);
      child.stderr.on('data', keep);
      const timer = setTimeout(() => { try { child.kill(); } catch {} }, timeoutMs);
      child.on('error', (e) => { clearTimeout(timer); setupChild = null; reject(new Error(`起不来「${command}」：${e.message}`)); });
      child.on('close', (code) => {
        clearTimeout(timer); setupChild = null;
        if (code === 0) resolve(tail);
        else reject(new Error(`退出码 ${code}：${tail.slice(-6).join(' | ')}`));
      });
    });
  }

  const pythonCmd = () => {
    const p = String(cfg.python || 'python').trim();
    if (existsSync(p) || !/\s/.test(p)) return [p, []];
    const [c, ...rest] = p.split(/\s+/);
    return [c, rest];
  };
  const reqHash = () => createHash('sha1').update(readFileSync(REQUIREMENTS)).digest('hex').slice(0, 12);

  async function ensureVenv(force = false) {
    if (!force && !existsSync(ownVenvPy) && siblingVenvPy.some((p) => existsSync(p))) {
      ctx.log('复用已有 Python 虚拟环境');
      return;
    }
    if (!force && existsSync(ownVenvPy) && ctx.store.get('reqHash', '') === reqHash()) return;
    phase = 'setup'; lastErr = ''; ctx.status.refresh();
    if (force || !existsSync(ownVenvPy)) {
      const [c, pre] = pythonCmd();
      await run(c, [...pre, '-m', 'venv', ...(force ? ['--clear'] : []), venv], { timeoutMs: 5 * 60_000 });
    }
    const proxy = effectiveProxy();
    await run(ownVenvPy, ['-m', 'pip', 'install', '--upgrade', '-r', REQUIREMENTS, ...(proxy ? ['--proxy', proxy] : [])]);
    ctx.store.set('reqHash', reqHash());
    ctx.log('Python 环境就绪');
  }

  const portBusy = (port) => new Promise((resolve) => {
    const s = net.connect({ host: '127.0.0.1', port }, () => { s.destroy(); resolve(true); });
    s.on('error', () => resolve(false));
    s.setTimeout(1500, () => { s.destroy(); resolve(false); });
  });

  async function startManaged() {
    await ensureVenv();
    if (disposed) return;
    if (await portBusy(cfg.port)) throw new Error(`端口 ${cfg.port} 已被占用，请在设置中更换端口`);
    writeState();
    const env = { GEMINI_PROXY_HOME: home, PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' };
    const common = {
      cwd: SERVER_DIR,
      env, restart: 'on-failure', maxRestarts: 5,
      health: { check: ping, every: 20_000, failAfter: 3, grace: 60_000, timeout: 5_000 },
    };
    proc = ctx.process.spawn('proxy', { ...common, command: activePy(), args: [path.join(SERVER_DIR, 'main.py'), '--headless', '--port', String(cfg.port)] });
    proc.on('state', (s) => {
      if (s === 'running') { phase = 'running'; waitUp().then(boot); }
      else if (s === 'failed') { phase = 'error'; lastErr = '反代反复崩溃，请查看子进程日志'; }
      else if (s === 'unhealthy') { phase = 'error'; lastErr = '反代不应答'; }
      ctx.status.refresh();
    });
  }

  async function waitUp() {
    for (let i = 0; i < 90 && !disposed; i++) {
      if (await ping()) return true;
      await new Promise((r) => setTimeout(r, 500));
    }
    return false;
  }

  async function boot() {
    await refreshOverview();
    if (!overview) return;
    if (!ctx.store.get('models', null)) {
      const first = (overview.accounts || []).find((a) => a.enabled);
      if (first) await call('POST', '/api/accounts/' + encodeURIComponent(first.id) + '/test', {}, 90_000).then(refreshOverview).catch((e) => ctx.warn('首次测试账号失败：', e?.message || e));
    }
    await refreshModels().catch((e) => ctx.warn('读模型清单失败：', e?.message || e));
    provide();
  }

  provide();
  ctx.when('ready', () => {
    (async () => {
      try {
        if (cfg.mode === 'managed') await startManaged();
        else await boot();
      } catch (e) {
        phase = 'error'; lastErr = String(e?.message || e);
        ctx.error(lastErr);
        ctx.status.refresh();
      }
    })();
  });
  ctx.setInterval(() => { if (phase !== 'setup') refreshOverview().catch(() => {}); }, 60_000);

  ctx.onConfig((next, prev) => {
    if (RESTART_KEYS.some((k) => JSON.stringify(next[k]) !== JSON.stringify(prev[k]))) return false;
    cfg = next;
    if (['proxy', 'cooldownSec', 'requestTimeout', 'defaultModel'].some((k) => next[k] !== prev[k])) {
      call('POST', '/api/settings', proxySettings()).catch(() => {});
    }
    provide();
    ctx.status.refresh();
  });

  ctx.configOptions('agents', () => ctx.models.agents().map((a) => ({ value: a.id, label: a.label, ...(a.available ? {} : { desc: '扩展没开' }) })));
  const modelOptions = () => knownModels().map((m) => ({ value: m.id, label: m.name || m.id, ...(m.name && m.name !== m.id ? { desc: m.id } : {}) }));
  ctx.configOptions('models', modelOptions);
  ctx.configOptions('defaultModel', modelOptions);

  const providedTo = () => {
    const names = { claude: 'Claude', dimensio: 'dimensio', agy: 'Antigravity', codex: 'Codex' };
    const on = (Array.isArray(cfg.agents) ? cfg.agents : []).map((a) => names[a] || a);
    return on.length ? on.join('、') + (cfg.members ? '（含成员）' : '') : '没勾任何 agent';
  };
  ctx.status(() => {
    const acc = overview?.accounts || [];
    const ok = acc.filter((a) => a.enabled && a.status === 'ok').length;
    const c = overview?.counters;
    const items = [
      { label: '反代地址', value: base() },
      { label: '账号', value: overview ? `${acc.length} 个（${ok} 个连通过）` : '—' },
      { label: '模型', value: String(serviceSpec().models.length) + ' 个' },
      { label: '提供给', value: providedTo() },
      ...(c ? [{ label: '请求', value: `${c.total} 次，失败 ${c.failed}` }] : []),
    ];
    if (phase === 'setup') return { tone: 'idle', text: '正在准备 Python 环境…', items };
    if (phase === 'error') return { tone: 'error', text: lastErr || '出错了', items };
    if (!overview) return { tone: 'warn', text: '反代启动中…', items };
    if (!acc.length) return { tone: 'warn', text: '还没有账号：打开控制面板添加 Google Cookie', items };
    return { tone: 'ok', text: '运行中', items };
  });

  async function restartProxy() {
    if (cfg.mode !== 'managed') { await boot(); return '已重新连接'; }
    if (!proc) { await startManaged(); return '已启动'; }
    await proc.restart();
    return '已重启';
  }
  ctx.action({ id: 'restart', label: '重启反代', desc: '重新拉起反代进程', handler: async () => restartProxy() });
  ctx.action({
    id: 'refresh-models', label: '刷新模型清单', desc: '从账号重新读一遍可用模型',
    handler: async () => { await refreshOverview(); const l = await refreshModels(); provide(); return `${l.length} 个模型`; },
  });
  ctx.action({
    id: 'setup', label: '重建独立 Python 环境', desc: '在本插件数据目录新建独立虚拟环境',
    confirm: '重装期间反代停着（约 1 分钟）。',
    handler: async () => {
      await proc?.stop();
      await ensureVenv(true);
      if (proc) await proc.restart(); else await startManaged();
      return '已重装并重启';
    },
  });

  const api = (m, p, fn) => ctx.route(m, `/api/plugin/${ctx.id}/${p}`, async (req, res, url) => {
    if (!ctx.http.host(req, res)) return;
    try { await fn(req, res, url); } catch (e) { ctx.http.json(res, e?.status && e.status < 600 ? e.status : 500, { error: String(e?.message || e) }); }
  });
  const accountsView = () => (overview?.accounts || []).map((a) => ({
    id: a.id, name: a.name, enabled: a.enabled, psid: a.psid_masked, hasTs: a.has_psidts, status: a.status, error: a.last_error,
    lastOk: a.last_ok, lastChecked: a.last_checked, requests: a.requests, failures: a.failures, avgMs: a.avg_ms,
    models: (a.models || []).map((m) => m.id), quota: a.quota || [], cooldownUntil: a.cooldown_until,
  }));
  api('GET', 'overview', async (req, res, url) => {
    if (url.searchParams.get('fresh') === '1' || Date.now() - overviewAt > 5000) await refreshOverview();
    ctx.http.json(res, 200, {
      phase, error: lastErr, mode: cfg.mode, base: base(), online: !!overview,
      accounts: accountsView(),
      counters: overview?.counters || null,
      requests: (overview?.requests || []).slice(0, 30).map((r) => ({ ts: r.ts, model: r.model, account: r.account, status: r.status, ms: r.ms, error: r.error, preview: r.preview, stream: r.stream })),
      models: serviceSpec().models.map((m) => ({ id: m.id, label: m.label })),
      agents: ctx.models.agents(), providedTo: providedTo(),
    });
  });
  api('POST', 'accounts/add', async (req, res) => {
    const b = await ctx.http.body(req);
    const cookie = String(b.cookie || '').trim();
    if (!cookie) return ctx.http.json(res, 400, { error: '要填 Cookie（整段 Cookie 或 __Secure-1PSID 的值）' });
    const r = await call('POST', '/api/accounts', { name: String(b.name || '').slice(0, 40), psid: cookie, psidts: String(b.psidts || '').trim() });
    await refreshOverview();
    ctx.http.json(res, 200, { ok: true, id: r?.account?.id });
  });
  api('POST', 'accounts/update', async (req, res) => {
    const b = await ctx.http.body(req);
    const patch = {};
    if (typeof b.enabled === 'boolean') patch.enabled = b.enabled;
    if (typeof b.name === 'string' && b.name.trim()) patch.name = b.name.trim().slice(0, 40);
    if (typeof b.cookie === 'string' && b.cookie.trim()) patch.psid = b.cookie.trim();
    if (typeof b.psidts === 'string' && b.psidts.trim()) patch.psidts = b.psidts.trim();
    await call('PATCH', '/api/accounts/' + encodeURIComponent(String(b.id || '')), patch);
    await refreshOverview();
    ctx.http.json(res, 200, { ok: true });
  });
  api('POST', 'accounts/delete', async (req, res) => {
    const b = await ctx.http.body(req);
    await call('DELETE', '/api/accounts/' + encodeURIComponent(String(b.id || '')));
    await refreshOverview();
    ctx.http.json(res, 200, { ok: true });
  });
  api('POST', 'accounts/test', async (req, res) => {
    const b = await ctx.http.body(req);
    const r = await call('POST', '/api/accounts/' + encodeURIComponent(String(b.id || '')) + '/test', {}, 90_000);
    await refreshOverview();
    const models = await refreshModels().catch(() => knownModels());
    provide();
    ctx.http.json(res, 200, { ok: true, elapsed: r.elapsed, models: (r.models || []).map((m) => m.id || m), total: models.length });
  });
}

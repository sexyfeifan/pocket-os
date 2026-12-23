'use strict';

// 到期 / 逾期提醒：把当天要发片、当天到期和已经逾期的排期汇总成一条 Bark 消息。
// 只读排期，不发任何日期变更；由 server.js 每天定时调用。
const Workflow = require('./workflow');

function clip(list, max = 6) {
  return list.length > max ? list.slice(0, max).join('、') + ` 等 ${list.length} 个` : list.join('、');
}

function buildDigest(topics, at = Date.now()) {
  const publish = [], dueToday = [], startsToday = [], overdue = [];
  for (const topic of topics || []) {
    if (!topic || topic.completed) continue;
    const today = Workflow.day(topic, at);
    if (topic.publishDate === today) publish.push(topic.title);
    for (const event of Workflow.events([topic], today, today, false, today)) {
      if (event.note || event.done) continue;
      if (event.end === today) dueToday.push(`${topic.title} · ${event.name}`);
      else if (event.start === today) startsToday.push(`${topic.title} · ${event.name}`);
    }
    for (const event of Workflow.outlook(topic, today).overdue || []) {
      overdue.push(`${topic.title} · ${event.name}（${event.end}）`);
    }
  }
  if (!publish.length && !dueToday.length && !startsToday.length && !overdue.length) return null;
  const lines = [];
  if (publish.length) lines.push(`今天发片（${publish.length}）：${clip(publish)}`);
  if (dueToday.length) lines.push(`今天到期（${dueToday.length}）：${clip(dueToday)}`);
  if (startsToday.length) lines.push(`今天开始（${startsToday.length}）：${clip(startsToday)}`);
  if (overdue.length) lines.push(`已逾期（${overdue.length}）：${clip(overdue)}`);
  return { title: 'Pocket OS · 今日排期提醒', body: lines.join('\n') };
}

async function sendBark(url, digest, fetchImpl = globalThis.fetch, timeoutMs = 8000) {
  const raw = String(url || '').trim();
  if (!raw) throw new Error('未配置 Bark 地址');
  if (typeof fetchImpl !== 'function') throw new Error('当前 Node 版本不支持 fetch');
  const init = { signal: AbortSignal.timeout(timeoutMs) };
  let endpoint = raw.replace(/\/+$/, '');
  if (/\/title\/body(?=$|[?#])/.test(endpoint)) {
    // Bark 的路径形式：https://…/<key>/title/body?group=…，把占位符换成实际内容。
    endpoint = endpoint.replace('/title/body',
      '/' + encodeURIComponent(digest.title) + '/' + encodeURIComponent(digest.body));
    init.method = 'GET';
  } else {
    init.method = 'POST';
    init.headers = { 'content-type': 'application/json' };
    init.body = JSON.stringify({ ...digest, group: 'pocket-os' });
  }
  const res = await fetchImpl(endpoint, init);
  const text = await res.text().catch(() => '');
  return { ok: res.ok, status: res.status, text: text.slice(0, 200) };
}

function validBarkConfig(config) {
  if (!config || Array.isArray(config) || typeof config !== 'object') return false;
  if (Object.keys(config).some(key => !['url', 'time'].includes(key))) return false;
  if (typeof config.url !== 'string' || config.url.length > 2048) return false;
  if (config.time !== undefined && !/^([01]\d|2[0-3]):[0-5]\d$/.test(config.time)) return false;
  if (!config.url.trim()) return true;
  try {
    const url = new URL(config.url);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}
module.exports = { buildDigest, sendBark, validBarkConfig };

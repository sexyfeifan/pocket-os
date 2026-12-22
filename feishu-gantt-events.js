'use strict';

const { createDecipheriv, createHash, timingSafeEqual } = require('node:crypto');

const recordEvent = 'drive.file.bitable_record_changed_v1';
const recordActions = new Set(['record_added', 'record_edited', 'record_deleted']);
const eventRetentionMs = 24 * 60 * 60_000;
const maxRememberedEvents = 5_000;

function equalSecret(actual, expected) {
  if (typeof actual !== 'string') return false;
  const input = Buffer.from(actual);
  const secret = Buffer.from(expected);
  return input.length === secret.length && timingSafeEqual(input, secret);
}

function verifySignature(request, encryptKey, now) {
  const timestamp = request.get('X-Lark-Request-Timestamp');
  const nonce = request.get('X-Lark-Request-Nonce');
  const signature = request.get('X-Lark-Signature');
  if (!/^\d{10}(?:\d{3}(?:\d{3})?)?$/.test(timestamp) || !nonce || !/^[a-f0-9]{64}$/.test(signature)) return false;
  const requestTime = Number(timestamp.slice(0, 10)) * 1_000;
  if (Math.abs(now - requestTime) > eventRetentionMs) return false;
  const expected = createHash('sha256').update(timestamp + nonce + encryptKey).update(request.body).digest('hex');
  return equalSecret(signature, expected);
}

function decodeEvent(encrypted, key) {
  if (typeof encrypted !== 'string') throw new Error('Missing encrypted event');
  const frame = Buffer.from(encrypted, 'base64');
  if (frame.length < 32 || frame.length % 16 !== 0) throw new Error('Invalid encrypted event');
  // Feishu prefixes the CBC ciphertext with the IV.
  const decipher = createDecipheriv('aes-256-cbc', key, frame.subarray(0, 16));
  const body = Buffer.concat([decipher.update(frame.subarray(16)), decipher.final()]);
  return JSON.parse(body.toString('utf8'));
}

function parseBody(request) {
  if (!Buffer.isBuffer(request.body)) return null;
  try { return JSON.parse(request.body.toString('utf8')); } catch { return null; }
}

function createEventHandler({ verificationToken, encryptKey, appId, source, onEvent }) {
  const decryptionKey = encryptKey ? createHash('sha256').update(encryptKey).digest() : null;
  const recent = new Map();
  return function receiveFeishuEvent(request, response) {
    if (!verificationToken) return response.status(503).json({ error: '未配置飞书事件验证' });
    let body = parseBody(request);
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      return response.status(400).json({ error: '飞书事件格式无效' });
    }

    const unauthorized = () => response.status(401).json({ error: '飞书事件验证失败' });
    const now = Date.now();
    if (decryptionKey) {
      // Feishu can send the URL challenge without signature headers.
      const hasSignature = request.get('X-Lark-Signature') !== undefined;
      if (hasSignature && !verifySignature(request, encryptKey, now)) return unauthorized();
      try { body = decodeEvent(body.encrypt, decryptionKey); } catch { return unauthorized(); }
      if (!hasSignature && body?.type !== 'url_verification') return unauthorized();
    }

    if (body?.type === 'url_verification') {
      if (!equalSecret(body.token, verificationToken)) return unauthorized();
      if (typeof body.challenge !== 'string' || !body.challenge.length || body.challenge.length > 1_024) {
        return response.status(400).json({ error: '飞书回调挑战无效' });
      }
      return response.json({ challenge: body.challenge });
    }

    const { header, event } = body || {};
    if (!equalSecret(header?.token, verificationToken) || (appId && header.app_id !== appId)) {
      return unauthorized();
    }
    const target = typeof source === 'function' ? source() : source;
    if (!target || header.event_type !== recordEvent || event?.file_type !== 'bitable' || event.file_token !== target.baseId ||
        ![target.projectTableId, target.sceneTableId].includes(event.table_id)) return response.json({ ok: true });

    const eventId = header.event_id;
    if (body.schema !== '2.0' || typeof eventId !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(eventId) ||
        !Array.isArray(event.action_list)) return response.status(400).json({ error: '飞书记录变更格式无效' });
    const actions = event.action_list.filter(action => recordActions.has(action?.action) &&
      typeof action.record_id === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(action.record_id));
    if (!actions.length) return response.json({ ok: true });

    for (const [id, receivedAt] of recent) {
      if (receivedAt >= now - eventRetentionMs) break;
      recent.delete(id);
    }
    if (recent.has(eventId)) return response.json({ ok: true });
    if (recent.size >= maxRememberedEvents) recent.delete(recent.keys().next().value);
    recent.set(eventId, now);

    const deletedRecordIds = [...new Set(actions.filter(action => action.action === 'record_deleted')
      .map(action => action.record_id))];
    try {
      // Only enqueue work here. The periodic sync recovers deliveries lost after acknowledgement.
      Promise.resolve(onEvent({ eventId, tableId: event.table_id, deletedRecordIds }))
        .catch(() => recent.delete(eventId));
    } catch {
      recent.delete(eventId);
      return response.status(503).json({ error: '飞书同步暂时无法排队' });
    }
    return response.json({ ok: true });
  };
}

module.exports = { createEventHandler };

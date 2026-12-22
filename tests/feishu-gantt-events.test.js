'use strict';

const assert = require('node:assert/strict');
const { createCipheriv, createHash, randomBytes } = require('node:crypto');
const { once } = require('node:events');
const test = require('node:test');
const express = require('express');
const { createEventHandler } = require('../feishu-gantt-events');

const verificationToken = 'fixture-verification-token';
const encryptKey = 'fixture-encrypt-key';
const appId = 'cli_fixture';
const source = { baseId: 'Base_fixture', projectTableId: 'tbl_projects', sceneTableId: 'tbl_scenes' };
const challenge = { type: 'url_verification', token: verificationToken, challenge: 'fixture-challenge' };

function eventPayload(header = {}, event = {}) {
  return {
    schema: '2.0',
    header: {
      event_id: 'evt_fixture', token: verificationToken, app_id: appId,
      event_type: 'drive.file.bitable_record_changed_v1', ...header
    },
    event: {
      file_type: 'bitable', file_token: source.baseId, table_id: source.sceneTableId,
      action_list: [{ action: 'record_edited', record_id: 'rec1' }], ...event
    }
  };
}

async function createReceiver(t, options = {}) {
  const queued = [];
  const app = express();
  app.post('/events', express.raw({ type: 'application/json' }), createEventHandler({
    verificationToken, appId, source, onEvent: signal => queued.push(signal), ...options
  }));
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  const send = async (body, headers = {}) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/events`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', ...headers },
      body: typeof body === 'string' ? body : JSON.stringify(body)
    });
    return { status: response.status, body: await response.json() };
  };
  return { send, queued };
}

function encryptedBody(payload) {
  const iv = randomBytes(16);
  const key = createHash('sha256').update(encryptKey).digest();
  const cipher = createCipheriv('aes-256-cbc', key, iv);
  const ciphertext = Buffer.concat([iv, cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  return JSON.stringify({ encrypt: ciphertext.toString('base64') }, null, 2);
}

function signatureHeaders(rawBody, timestamp = String(Math.floor(Date.now() / 1000))) {
  const nonce = 'fixture-nonce';
  const signature = createHash('sha256').update(timestamp + nonce + encryptKey).update(rawBody).digest('hex');
  return { 'X-Lark-Request-Timestamp': timestamp, 'X-Lark-Request-Nonce': nonce, 'X-Lark-Signature': signature };
}

test('only an authenticated Feishu URL challenge is echoed', async t => {
  const { send, queued } = await createReceiver(t);
  assert.equal((await send({ ...challenge, token: 'other' })).status, 401);
  assert.equal((await send({ ...challenge, challenge: '' })).status, 400);
  assert.deepEqual(await send(challenge), { status: 200, body: { challenge: challenge.challenge } });
  assert.equal(queued.length, 0);
});

test('record events only queue minimal details for the configured app and tables', async t => {
  const { send, queued } = await createReceiver(t);
  assert.equal((await send(eventPayload({ token: 'other' }))).status, 401);
  assert.equal((await send(eventPayload({ app_id: 'cli_other' }))).status, 401);
  assert.equal((await send(eventPayload({ event_id: '' }))).status, 400);
  assert.equal((await send(eventPayload({}, { action_list: null }))).status, 400);
  assert.equal((await send(eventPayload({ event_type: 'drive.file.edit_v1' }))).status, 200);
  assert.equal((await send(eventPayload({}, { file_token: 'Base_other' }))).status, 200);
  assert.equal((await send(eventPayload({}, { table_id: 'tbl_other' }))).status, 200);
  assert.equal(queued.length, 0);

  const scenes = eventPayload({}, { action_list: [
    { action: 'record_added', record_id: 'rec1', after_value: [{ field_id: 'fld1', field_value: '剧组' }] },
    { action: 'record_deleted', record_id: 'rec2' },
    { action: 'record_deleted', record_id: 'rec2' }
  ] });
  assert.equal((await send(scenes)).status, 200);
  assert.equal((await send(scenes)).status, 200);
  assert.equal((await send(eventPayload({ event_id: 'evt_project' }, { table_id: source.projectTableId }))).status, 200);
  assert.deepEqual(queued, [
    { eventId: 'evt_fixture', tableId: source.sceneTableId, deletedRecordIds: ['rec2'] },
    { eventId: 'evt_project', tableId: source.projectTableId, deletedRecordIds: [] }
  ]);
});

test('the callback acknowledges deliveries while queued work is pending', async t => {
  let deliveries = 0;
  const { send } = await createReceiver(t, { onEvent() {
    deliveries++;
    return new Promise(() => {});
  } });
  assert.equal((await send(eventPayload())).status, 200);
  assert.equal((await send(eventPayload())).status, 200);
  assert.equal(deliveries, 1);
});

test('configured encryption authenticates the original request bytes', async t => {
  const { send, queued } = await createReceiver(t, { encryptKey });
  const rawChallenge = encryptedBody(challenge);
  const rawEvent = encryptedBody(eventPayload());
  assert.deepEqual(await send(rawChallenge), { status: 200, body: { challenge: challenge.challenge } });
  assert.equal((await send(challenge)).status, 401);
  assert.equal((await send(rawEvent)).status, 401);
  assert.equal((await send(rawEvent, signatureHeaders(rawEvent, '1700000000'))).status, 401);
  assert.equal((await send(rawEvent + '\n', signatureHeaders(rawEvent))).status, 401);
  assert.equal(queued.length, 0);
  assert.equal((await send(rawEvent, signatureHeaders(rawEvent))).status, 200);
  assert.equal((await send(rawEvent, signatureHeaders(rawEvent, String(Date.now())))).status, 200);
  assert.equal(queued.length, 1);
});

test('without a verification token the callback is unavailable', async t => {
  const { send } = await createReceiver(t, { verificationToken: '' });
  assert.equal((await send(challenge)).status, 503);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildDigest, sendBark } = require('../bark-notify');

const step = (key, name, start, end = start) => ({ key, name, startDate: start, endDate: end });

test('每日摘要列出今天发片、今天到期与逾期节点', () => {
  const topics = [{
    id: 'p1', title: '上海-林内', publishDate: '2026-12-23',
    productionSteps: [
      step('shoot', '拍摄', '2026-12-20', '2026-12-23'),
      step('script', '脚本', '2026-12-23', '2026-12-23'),
      step('old', '大纲', '2026-12-10', '2026-12-10')
    ]
  }, {
    id: 'p2', title: '已完成的项目', publishDate: '2026-12-23', completed: true,
    productionSteps: [step('shoot', '拍摄', '2026-12-23')]
  }];
  const digest = buildDigest(topics, Date.parse('2026-12-23T10:00:00+08:00'));
  assert.ok(digest);
  assert.match(digest.title, /今日排期/);
  assert.match(digest.body, /今天发片（1）：上海-林内/);
  assert.match(digest.body, /拍摄/);
  assert.match(digest.body, /已逾期/);
  assert(!digest.body.includes('已完成的项目'));
});

test('没有要提醒的事项时返回 null', () => {
  const topics = [{ id: 'a', title: '空项目', productionSteps: [] }];
  assert.equal(buildDigest(topics, Date.parse('2026-12-23T10:00:00+08:00')), null);
  assert.equal(buildDigest([], Date.now()), null);
});

test('sendBark 以 JSON POST 发送摘要并返回结果', async () => {
  const calls = [];
  const fakeFetch = async (url, options) => {
    calls.push({ url, options });
    return { ok: true, status: 200, text: async () => '{"code":200}' };
  };
  const result = await sendBark('https://api.day.app/KEY/', { title: 't', body: 'b' }, fakeFetch);
  assert.equal(result.ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.day.app/KEY');
  assert.equal(calls[0].options.method, 'POST');
  const payload = JSON.parse(calls[0].options.body);
  assert.equal(payload.title, 't');
  assert.equal(payload.group, 'pocket-os');
  await assert.rejects(() => sendBark('', { title: 't', body: 'b' }, fakeFetch), /未配置 Bark 地址/);
});

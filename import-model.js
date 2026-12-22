'use strict';

// Saved business fields and historical Feishu bindings also occur in older backups.
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const protectedKeys = ['feishuBinding', 'feishuGantt', 'integrationHistory', 'integrationReceipts'];
const listFields = { formats: '横竖屏', cooperationPlatforms: '合作渠道', platforms: '发布平台' };

function fail(message) {
  throw Object.assign(new Error(message), { status: 400 });
}

function validateDocument(value, label) {
  if (value == null || value === '') return;
  if (typeof value !== 'string' || value.length > 2000 || !value.trim()) fail(label + ' 格式无效');
  let url;
  try { url = new URL(value); } catch { fail(label + ' 不是有效链接'); }
  if (url.protocol !== 'https:' || url.username || url.password) fail(label + ' 只接受不含凭证的 HTTPS 链接');
}

function sourceKey(source) {
  return [source.host, source.projectKey, source.workItemType, source.workItemId].join('/');
}

function protectedMetadata(existing, next) {
  for (const key of protectedKeys) {
    if (existing && own(existing, key)) next[key] = structuredClone(existing[key]);
    else delete next[key];
  }
}

function businessFieldsValid(topic) {
  if (topic.projectCode != null && (typeof topic.projectCode !== 'string' || topic.projectCode.length > 100)) {
    fail('项目号 格式无效');
  }
  if (topic.advertising != null && !['', '有广告', '无广告'].includes(topic.advertising)) {
    fail('广告项目仅接受有广告、无广告、null 或空字符串');
  }
  for (const [key, label] of Object.entries(listFields)) {
    const value = topic[key];
    if (value == null) continue;
    if (!Array.isArray(value) || value.length > 20) fail(label + ' 需要数组或 null');
    if (value.some(item => typeof item !== 'string' || item.length > 60 || !item.trim())) fail(label + ' 格式无效');
    if (key === 'formats' && value.some(item => !['横屏', '竖屏'].includes(item.trim()))) fail('横竖屏仅接受横屏、竖屏');
  }
  validateDocument(topic.outlineDocument, '大纲文档');
  validateDocument(topic.scriptDocument, '脚本文档');
}

module.exports = { sourceKey, protectedMetadata, businessFieldsValid };

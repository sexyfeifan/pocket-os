'use strict';

const { validDate } = require('./schedule');

const DEFAULT_SOURCE = Object.freeze({
  baseId: 'VOvnbsM67aapy0sCScYchuswnyd', baseName: '拍摄排期总表',
  projectTableId: 'tblzjPoZDSrXZ4Vt', projectTableName: '数据表',
  sceneTableId: 'tblIKXERfXRJ0dhn', sceneTableName: '拍摄场次',
  timeZone: 'Asia/Shanghai'
});
const FEISHU_API = 'https://open.feishu.cn/open-apis';
const TOKEN_PATH = '/auth/v3/tenant_access_token/internal';
const TYPE_NAMES = { 1: 'text', 5: 'datetime', 11: 'person', 18: 'link', 20: 'formula', 21: 'link' };
const RECORD_ID = /^rec[A-Za-z0-9_-]{1,100}$/;
const DATE_FORMAT = new Intl.DateTimeFormat('en-CA', {
  timeZone: DEFAULT_SOURCE.timeZone, year: 'numeric', month: '2-digit', day: '2-digit'
});
const STAGES = [
  { key: 'outline', name: '大纲', fields: ['大纲'] },
  { key: 'script', name: '脚本', fields: ['脚本'] },
  { key: 'visit_list', name: '探店清单', fields: ['探店清单'] },
  { key: 'recipe', name: '菜谱', fields: ['菜谱'] },
  { key: 'trial', name: '试做', fields: ['试做'] },
  { key: 'rough_cut', name: '粗剪', fields: ['粗剪'] },
  { key: 'copywriting', name: '文案', fields: ['文案'] },
  { key: 'acopy', name: 'ACO', fields: ['ACO'] },
  { key: 'bcopy', name: 'BCO', fields: ['BCO'] }
];
const CREW = ['导演', '制片', '摄影', '录音', '后期', '研发', '运营', '商务'];
const PROJECT_FIELDS = {
  项目名: ['fldyCFeoeG', 'text'], 发布: ['fldSRNP4wL', 'datetime'], 拍摄地: ['fld99btWUW', 'text'],
  大纲: ['fldXEMrP0a', 'datetime'], 脚本: ['fldGS28lxL', 'datetime'],
  探店清单: ['fld9FhmRve', 'datetime'],
  菜谱: ['fldWCLvSQv', 'datetime'], 试做: ['fld80HMDBC', 'datetime'],
  粗剪: ['fldg4AUYu7', 'datetime'], 文案: ['fldrty6guw', 'datetime'],
  ACO: ['fld4uqKBER', 'datetime'], BCO: ['fldDSPA5BE', 'datetime'],
  老刀出发到达时间: ['flddrS1E0U', 'datetime'], 老刀离开时间: ['fldCts7Kl1', 'datetime'],
  导演: ['fld0JWniMf', 'text'], 制片: ['fldmdtZ3N2', 'text'], 摄影: ['fldx7upMdh', 'text'],
  录音: ['fldiASypM7', 'text'], 后期: ['fldiL14NP2', 'text'], 研发: ['fldiE1Jkcm', 'text'],
  运营: ['fldWpGWZyN', 'text'], 商务: ['fldfSZPK5R', 'text']
};
// Fallback only: when a project has no scene rows, the master table's
// 拍摄开始/拍摄结束 pair is still the shooting range. These two fields are
// allowed to be absent (Muse may convert or delete them), and Feishu may
// return either a datetime or a formula field for them.
const OPTIONAL_PROJECT_FIELDS = {
  拍摄开始: ['datetime', 'formula'], 拍摄结束: ['datetime', 'formula']
};
const SCENE_FIELDS = {
  场次名称: ['fldNBI1sq9', 'text'], 开始日期: ['fldrUBooqx', 'datetime'], 结束日期: ['fldUfNhii6', 'datetime'],
  所属项目: ['fldEf45ZBn', 'link', 18]
};

function problem(message, status = 502, upstreamCode) {
  return Object.assign(new Error(message), { status, upstreamCode });
}

function withRecord(error, table, recordId) {
  if (!Number.isInteger(error?.status)) return error;
  return problem(`飞书「${table}」记录 ${recordId}：${error.message}`, error.status, error.upstreamCode);
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

function textCell(value, field) {
  if (value == null) return '';
  if (typeof value === 'string') return value.trim();
  // Some OpenAPI responses wrap multiline text into runs (type/text).
  if (Array.isArray(value) && value.every(part => typeof part?.text === 'string')) {
    return value.map(part => part.text).join('').trim();
  }
  throw problem(`飞书「${field}」的文字格式异常`);
}

function dateCell(value, field) {
  if (value == null || value === '') return '';
  if (value && typeof value === 'object' && !Array.isArray(value) && Object.hasOwn(value, 'value')) value = value.value;
  if (validDate(value)) return value;
  if (typeof value === 'string' && /^-?\d{13}$/.test(value)) value = Number(value);
  // Base date values are epoch milliseconds. A date-only string is already local.
  if (Number.isSafeInteger(value) && Number.isFinite(new Date(value).getTime())) {
    const { year, month, day } = Object.fromEntries(DATE_FORMAT.formatToParts(value).map(part => [part.type, part.value]));
    const result = `${year}-${month}-${day}`;
    if (validDate(result)) return result;
  }
  throw problem(`飞书「${field}」的日期格式异常`);
}

function dateRange(fields, startField, endField = startField) {
  const first = dateCell(fields[startField], startField);
  const last = dateCell(fields[endField], endField);
  if (!first && !last) return null;
  if (first && last && first > last) throw problem(`飞书「${startField}」晚于「${endField}」`);
  return { start: first || last, end: last || first };
}

function linkedRecordIds(value) {
  if (value == null || value === '') return [];
  const entries = (Array.isArray(value) ? value : [value]).flatMap(link => {
    if (typeof link === 'string') return [link];
    if (link?.table_id && link.table_id !== DEFAULT_SOURCE.projectTableId) {
      throw problem('拍摄场次关联到了其他数据表');
    }
    return link?.record_ids ?? link?.link_record_ids ?? [link?.record_id ?? link?.id];
  });
  if (entries.some(id => typeof id !== 'string' || !RECORD_ID.test(id))) {
    throw problem('拍摄场次的所属项目缺少有效的飞书项目记录 ID');
  }
  return [...new Set(entries)];
}

function checkedRecords(rows, table) {
  const records = new Map();
  for (const row of rows) {
    if (typeof row?.record_id !== 'string' || !RECORD_ID.test(row.record_id) ||
        !isObject(row.fields) || records.has(row.record_id)) {
      const id = typeof row?.record_id === 'string' ? row.record_id : '（缺少记录 ID）';
      throw problem(`飞书「${table}」记录 ${id} 重复或结构不完整，请重试`);
    }
    records.set(row.record_id, row.fields);
  }
  return records;
}

function normalizeSnapshot(projectRows, sceneRows) {
  const rawProjects = checkedRecords(projectRows, DEFAULT_SOURCE.projectTableName);
  const rawScenes = checkedRecords(sceneRows, DEFAULT_SOURCE.sceneTableName);
  const scenesByProject = new Map();
  const linkedScenesByProject = new Map();
  let blankProjects = 0, unlinkedScenes = 0, undatedScenes = 0;
  // A broken record must not be applied half-way, but the reader deserves every
  // broken record at once instead of one per round trip.
  const broken = [];
  for (const [recordId, fields] of rawScenes) {
    try {
      const linked = linkedRecordIds(fields.所属项目);
      if (!linked.length) {
        unlinkedScenes += 1;
        continue;
      }
      const range = dateRange(fields, '开始日期', '结束日期');
      if (!range) undatedScenes += 1;
      for (const id of linked) {
        if (!rawProjects.has(id)) throw problem('关联的项目本次不可读取，请核对两张表的权限并重试');
        if (!linkedScenesByProject.has(id)) linkedScenesByProject.set(id, []);
        linkedScenesByProject.get(id).push(recordId);
        if (!range) continue;
        if (!scenesByProject.has(id)) scenesByProject.set(id, []);
        scenesByProject.get(id).push({ recordId, name: (textCell(fields.场次名称, '场次名称') || '拍摄场次').slice(0, 200), ...range });
      }
    } catch (error) { broken.push(withRecord(error, DEFAULT_SOURCE.sceneTableName, recordId)); }
  }

  const projects = [];
  for (const [recordId, fields] of rawProjects) {
    try {
      const title = textCell(fields.项目名, '项目名').slice(0, 200);
      if (!title) {
        // Blank draft rows aren't projects. Their omission never requests project deletion.
        blankProjects += 1;
        continue;
      }
      const stages = STAGES.flatMap(({ key, name, fields: [first, last] }) => {
        const range = dateRange(fields, first, last);
        return range ? [{ key, name, ...range }] : [];
      });
      const scenes = (scenesByProject.get(recordId) || []).sort((a, b) =>
        a.start.localeCompare(b.start) || a.end.localeCompare(b.end) || a.recordId.localeCompare(b.recordId));
      const linkedSceneIds = (linkedScenesByProject.get(recordId) || []).sort();
      const shootFallback = !linkedSceneIds.length ? dateRange(fields, '拍摄开始', '拍摄结束') : null;
      const people = Object.fromEntries(CREW.flatMap(role => {
        const names = [...new Set(textCell(fields[role], role).split(/[，,、；;｜|／/\r\n]+/u).map(name => name.trim()).filter(Boolean))];
        return names.length ? [[role, names]] : [];
      }));
      projects.push({ recordId, title, publishDate: dateCell(fields.发布, '发布'), location: textCell(fields.拍摄地, '拍摄地'),
        stages, scenes, linkedSceneIds, appearance: dateRange(fields, '老刀出发到达时间', '老刀离开时间'), people,
        ...(shootFallback ? { shootFallback } : {}) });
    } catch (error) { broken.push(withRecord(error, DEFAULT_SOURCE.projectTableName, recordId)); }
  }
  if (broken.length) {
    const detail = broken.map(error => '· ' + error.message).join('\n');
    throw problem(`飞书有 ${broken.length} 条记录无法读取，本次未做任何修改：\n${detail}`, broken[0].status);
  }
  const warnings = [];
  if (blankProjects) warnings.push(`${blankProjects} 条项目记录没有项目名，已跳过`);
  if (unlinkedScenes) warnings.push(`${unlinkedScenes} 条场次没有所属项目，已跳过`);
  if (undatedScenes) warnings.push(`${undatedScenes} 条已关联场次没有排期，未创建拍摄节点`);
  return { source: DEFAULT_SOURCE, projects, sceneRecordIds: [...rawScenes.keys()].sort(), warnings };
}

function checkFields(items, expected, table) {
  const fields = items.map(item => ({ id: item?.field_id, name: item?.field_name,
    type: TYPE_NAMES[item?.type] ?? String(item?.type), typeCode: item?.type,
    ...(item?.property?.table_id ? { linkTableId: item.property.table_id } : {}) }));
  if (fields.some(field => typeof field.id !== 'string' || typeof field.name !== 'string' || !Number.isInteger(field.typeCode)) ||
      new Set(fields.map(field => field.id)).size !== fields.length) {
    throw problem(`飞书「${table}」的字段元数据不完整`);
  }
  const byName = new Map(fields.map(field => [field.name, field]));
  for (const [name, [id, type, typeCode]] of Object.entries(expected)) {
    const field = byName.get(name);
    if (!field || field.id !== id || field.type !== type || (typeCode !== undefined && field.typeCode !== typeCode)) {
      const expectedType = typeCode === 18 ? '单向关联' : type;
      throw problem(`飞书「${table}」字段「${name}」与预期不符（${id}，${expectedType}），请核对名称、ID 和类型`);
    }
  }
  return fields;
}

function createSource(env = process.env, { fetchImpl = globalThis.fetch } = {}) {
  const appId = env.POCKET_OS_FEISHU_APP_ID?.trim();
  const appSecret = env.POCKET_OS_FEISHU_APP_SECRET?.trim();
  const configured = Boolean(appId && appSecret);
  let cachedToken, tokenExpiry = 0, tokenRequest;
  const tablePath = id => `/bitable/v1/apps/${DEFAULT_SOURCE.baseId}/tables/${id}`;

  async function request(path, { method = 'GET', body, token, label } = {}) {
    let response, payload;
    try {
      response = await fetchImpl(FEISHU_API + path, {
        method, ...(body ? { body: JSON.stringify(body) } : {}), redirect: 'error', signal: AbortSignal.timeout(12000),
        headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
          ...(token ? { Authorization: `Bearer ${token}` } : {}) }
      });
      payload = await response.json();
    } catch {
      throw problem(`${label}失败，请检查飞书接口连接后重试`);
    }
    if (!response.ok || payload?.code !== 0) {
      const code = Number.isSafeInteger(payload?.code) && payload.code !== 0 ? payload.code : response.status;
      throw problem(`${label}失败（飞书 ${code}），请检查应用权限或服务状态`, 502, code);
    }
    return payload;
  }

  async function getToken() {
    if (!configured) throw problem('飞书凭证未配置，请在 Docker 环境填写 App ID 和 App Secret', 503);
    if (cachedToken && Date.now() < tokenExpiry) return cachedToken;
    if (!tokenRequest) tokenRequest = (async () => {
      const response = await request(TOKEN_PATH, { method: 'POST', body: { app_id: appId, app_secret: appSecret }, label: '飞书应用授权' });
      if (typeof response.tenant_access_token !== 'string' || !response.tenant_access_token ||
          !Number.isFinite(response.expire) || response.expire <= 0) throw problem('飞书未返回有效的应用凭证');
      cachedToken = response.tenant_access_token;
      tokenExpiry = Date.now() + Math.max(0, response.expire - 60) * 1000;
      return cachedToken;
    })().finally(() => { tokenRequest = undefined; });
    return tokenRequest;
  }

  async function read(path, label, body) {
    // OpenAPI search and batch_get use POST for their read parameters.
    const options = { label, ...(body ? { method: 'POST', body } : {}) };
    const token = await getToken();
    try { return (await request(path, { ...options, token })).data; }
    catch (error) {
      if (![401, 99991663, 99991664, 99991668].includes(error.upstreamCode)) throw error;
      if (cachedToken === token) tokenExpiry = 0;
      return (await request(path, { ...options, token: await getToken() })).data;
    }
  }

  async function pages(path, label, names) {
    let cursor, total;
    const seenCursors = new Set();
    const items = [];
    for (;;) {
      const query = new URLSearchParams({ page_size: '100' });
      if (cursor) query.set('page_token', cursor);
      const data = await read(`${path}?${query}`, label, names && { field_names: names });
      const pageItems = data?.items ?? (data?.total === 0 && data?.has_more === false ? [] : null);
      if (!Array.isArray(pageItems) || typeof data.has_more !== 'boolean' || !Number.isSafeInteger(data.total) || data.total < 0 ||
          (total !== undefined && total !== data.total)) throw problem(`${label}的分页结果不完整，请重新同步`);
      total = data.total;
      items.push(...pageItems);
      if (items.length > total) throw problem(`${label}的分页行数与总数不符，请重新同步`);
      if (!data.has_more) break;
      if (!pageItems.length || typeof data.page_token !== 'string' || !data.page_token || seenCursors.has(data.page_token)) {
        throw problem(`${label}未返回下一页，请重新同步`);
      }
      seenCursors.add(data.page_token);
      if (seenCursors.size > 1000) throw problem(`${label}的分页超过可读取上限，请重新同步`);
      cursor = data.page_token;
    }
    if (items.length !== total) throw problem(`${label}的分页行数与总数不符，请重新同步`);
    return items;
  }

  async function inspect() {
    const [projectFields, sceneFields] = await Promise.all([
      pages(`${tablePath(DEFAULT_SOURCE.projectTableId)}/fields`, '读取飞书项目总表字段'),
      pages(`${tablePath(DEFAULT_SOURCE.sceneTableId)}/fields`, '读取飞书拍摄场次字段')
    ]);
    const projects = checkFields(projectFields, PROJECT_FIELDS, DEFAULT_SOURCE.projectTableName);
    const scenes = checkFields(sceneFields, SCENE_FIELDS, DEFAULT_SOURCE.sceneTableName);
    if (scenes.find(field => field.name === '所属项目').linkTableId !== DEFAULT_SOURCE.projectTableId) {
      throw problem('飞书「拍摄场次」的「所属项目」未关联到预设的项目总表');
    }
    const fallbackFields = Object.entries(OPTIONAL_PROJECT_FIELDS)
      .filter(([name, types]) => projects.some(field => field.name === name && types.includes(field.type)))
      .map(([name]) => name);
    return { source: DEFAULT_SOURCE, fields: { projects, scenes }, fallbackFields };
  }

  async function readSnapshot() {
    const inspection = await inspect();
    const projectFieldNames = [...Object.keys(PROJECT_FIELDS), ...inspection.fallbackFields];
    const [projects, scenes] = await Promise.all([
      pages(`${tablePath(DEFAULT_SOURCE.projectTableId)}/records/search`, '读取飞书项目总表', projectFieldNames),
      pages(`${tablePath(DEFAULT_SOURCE.sceneTableId)}/records/search`, '读取飞书拍摄场次', Object.keys(SCENE_FIELDS))
    ]);
    return normalizeSnapshot(projects, scenes);
  }

  async function confirmMissingScenes(ids) {
    const uniqueIds = [...new Set(ids)];
    if (uniqueIds.some(id => typeof id !== 'string' || !RECORD_ID.test(id))) throw problem('待确认删除的场次缺少有效记录 ID');
    const missing = [];
    const path = `${tablePath(DEFAULT_SOURCE.sceneTableId)}/records/batch_get`;
    for (let offset = 0; offset < uniqueIds.length; offset += 100) {
      const requested = uniqueIds.slice(offset, offset + 100);
      const data = await read(path, '核对飞书拍摄场次', { record_ids: requested });
      const { records = [], absent_record_ids: absent = [], forbidden_record_ids: forbidden = [] } = data || {};
      if (!Array.isArray(records) || !Array.isArray(absent) || !Array.isArray(forbidden) || forbidden.length) {
        throw problem('部分拍摄场次不可读取，请核对飞书权限后再试');
      }
      const accountedFor = [...records.map(record => record?.record_id), ...absent];
      const accountedSet = new Set(accountedFor);
      if (accountedFor.length !== requested.length || requested.some(id => !accountedSet.has(id))) {
        throw problem('飞书未返回完整的场次核对结果，请重试');
      }
      missing.push(...absent);
    }
    return missing;
  }

  return { configured, inspect, readSnapshot, confirmMissingScenes };
}

module.exports = { DEFAULT_SOURCE, createSource, normalizeSnapshot };

'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const { DEFAULT_SOURCE, createSource, normalizeSnapshot } = require('../feishu-gantt-source');

const env = { POCKET_OS_FEISHU_APP_ID: 'fixture-id', POCKET_OS_FEISHU_APP_SECRET: 'fixture-secret' };
const response = (payload, status = 200) => new Response(JSON.stringify(payload), { status });
const ok = data => response({ code: 0, data });
const tenantToken = () => response({ code: 0, tenant_access_token: 'fixture-token', expire: 7200 });
const page = (items, extra = {}) => ok({ items, total: items.length, has_more: false, ...extra });
const row = (record_id, fields = {}) => ({ record_id, fields });

const projectFields = {
  项目名: ['fldyCFeoeG', 1], 发布: ['fldSRNP4wL', 5], 拍摄地: ['fld99btWUW', 1],
  大纲: ['fldXEMrP0a', 5], 脚本: ['fldGS28lxL', 5], 探店清单: ['fld9FhmRve', 5],
  菜谱: ['fldWCLvSQv', 5], 试做: ['fld80HMDBC', 5],
  粗剪: ['fldg4AUYu7', 5], 文案: ['fldrty6guw', 5], ACO: ['fld4uqKBER', 5], BCO: ['fldDSPA5BE', 5],
  老刀出发到达时间: ['flddrS1E0U', 5], 老刀离开时间: ['fldCts7Kl1', 5],
  导演: ['fld0JWniMf', 1], 制片: ['fldmdtZ3N2', 1], 摄影: ['fldx7upMdh', 1], 录音: ['fldiASypM7', 1],
  后期: ['fldiL14NP2', 1], 研发: ['fldiE1Jkcm', 1], 运营: ['fldWpGWZyN', 1], 商务: ['fldfSZPK5R', 1],
  拍摄开始: ['fldrQ63O8R', 5], 拍摄结束: ['fldYK6thmM', 5]
};
const sceneFields = {
  场次名称: ['fldNBI1sq9', 1], 开始日期: ['fldrUBooqx', 5], 结束日期: ['fldUfNhii6', 5],
  所属项目: ['fldEf45ZBn', 18, { table_id: DEFAULT_SOURCE.projectTableId }]
};
const metadata = fields => Object.entries(fields).map(([field_name, [field_id, type, property]]) =>
  ({ field_name, field_id, type, property }));

test('maps Shanghai dates, standalone stages and roles, and independently linked shooting sessions', () => {
  const snapshot = normalizeSnapshot([
    row('recMain', {
      项目名: [{ type: 'text', text: '测试项目' }], 发布: Date.parse('2026-12-31T16:01:00Z'), 拍摄地: '上海',
      拍摄开始: '2026-11-30', 拍摄结束: '2026-12-31', 粗剪: '2026-12-29', 文案: '2026-12-29',
      ACO: '2026-12-30', BCO: '2026-12-31', 老刀出发到达时间: '2026-12-31', 老刀离开时间: '2027-01-01',
      导演: '测试甲、测试甲', 后期: '测试乙\n测试丙'
    }),
    row('recLegacy', { 项目名: '旧项目', 拍摄开始: '2026-12-31', 老刀离开时间: '2027-01-02' }),
    row('recUndatedProject', { 项目名: '未排场次', 拍摄开始: '2026-12-30' }),
    row('recBlank')
  ], [
    row('recOutdoor', { 场次名称: '外景', 开始日期: Date.parse('2026-12-30T16:00:00Z'), 结束日期: Date.parse('2026-12-31T16:00:00Z'),
      所属项目: { link_record_ids: ['recMain'] } }),
    row('recIndoor', { 场次名称: '内景', 开始日期: '2027-01-03', 所属项目: [{ id: 'recMain' }] }),
    row('recSecondUnit', { 场次名称: '二组', 开始日期: '2027-01-03', 所属项目: [{ record_ids: ['recMain'] }] }),
    row('recUndated', { 所属项目: { link_record_ids: ['recMain', 'recUndatedProject'] } }),
    row('recUnlinked')
  ]);
  const [project, legacy, undated] = snapshot.projects;
  assert.equal(project.publishDate, '2027-01-01');
  assert.equal(project.location, '上海');
  assert.deepEqual(project.stages.map(stage => stage.name), ['粗剪', '文案', 'ACO', 'BCO']);
  assert.deepEqual(project.people, { 导演: ['测试甲'], 后期: ['测试乙', '测试丙'] });
  assert.deepEqual(project.appearance, { start: '2026-12-31', end: '2027-01-01' });
  assert.deepEqual(project.scenes, [
    { recordId: 'recOutdoor', name: '外景', start: '2026-12-31', end: '2027-01-01' },
    { recordId: 'recIndoor', name: '内景', start: '2027-01-03', end: '2027-01-03' },
    { recordId: 'recSecondUnit', name: '二组', start: '2027-01-03', end: '2027-01-03' }
  ]);
  assert.deepEqual(project.linkedSceneIds, ['recIndoor', 'recOutdoor', 'recSecondUnit', 'recUndated']);
  assert.deepEqual(legacy.stages, []);
  assert.deepEqual(legacy.shootFallback, { start: '2026-12-31', end: '2026-12-31' });
  assert.deepEqual(legacy.appearance, { start: '2027-01-02', end: '2027-01-02' });
  assert.deepEqual(undated.stages, []);
  // A linked scene with dates cleared is authoritative over the fallback fields.
  assert.equal(undated.shootFallback, undefined);
  assert.equal(project.shootFallback, undefined);
  assert.deepEqual(snapshot.sceneRecordIds, ['recIndoor', 'recOutdoor', 'recSecondUnit', 'recUndated', 'recUnlinked']);
  assert.equal(snapshot.warnings.length, 3);
});

test('rejects unreadable linked projects, duplicate records and reversed ranges', () => {
  const projects = [row('recProject', { 项目名: '测试项目' })];
  assert.throws(() => normalizeSnapshot(projects, [row('recScene', { 所属项目: { link_record_ids: ['recUnknown'] } })]), /不可读取/);
  assert.throws(() => normalizeSnapshot([...projects, ...projects], []), /记录 recProject 重复/);
  assert.throws(() => normalizeSnapshot(projects, [row('recScene', {
    所属项目: { link_record_ids: ['recProject'] }, 开始日期: '2027-01-04', 结束日期: '2027-01-02'
  })]), /晚于/);
});

test('caps long names and names the offending record', () => {
  const snapshot = normalizeSnapshot([row('recLong', { 项目名: '长'.repeat(500) })], [
    row('recScene', { 场次名称: '场'.repeat(500), 开始日期: '2026-12-30', 所属项目: { link_record_ids: ['recLong'] } })]);
  assert.equal(snapshot.projects[0].title.length, 200);
  assert.equal(snapshot.projects[0].scenes[0].name.length, 200);
  assert.throws(() => normalizeSnapshot([row('recBad', { 项目名: '坏日期', 粗剪: '2027-02-30' })], []), /记录 recBad.*粗剪/);
  assert.throws(() => normalizeSnapshot([row('recBad', { 项目名: '秒级时间戳', 粗剪: '1700000000' })], []), /记录 recBad/);
  assert.throws(() => normalizeSnapshot([row('recProject', { 项目名: '测试项目' })], [row('recScene', {
    所属项目: { link_record_ids: ['recUnknown'] }
  })]), /记录 recScene.*不可读取/);
});

test('一次列出所有无法读取的记录，并且不改动任何排期', () => {
  let failure;
  try {
    normalizeSnapshot([
      row('recBadOne', { 项目名: '坏日期一', 粗剪: '2027-02-30' }),
      row('recBadTwo', { 项目名: '坏日期二', 粗剪: '2027-13-01' })
    ], []);
  } catch (error) { failure = error; }
  assert(failure, '应当报告无法读取的记录');
  assert.match(failure.message, /2 条记录无法读取/);
  assert.match(failure.message, /记录 recBadOne/);
  assert.match(failure.message, /记录 recBadTwo/);
});

test('validates real schema metadata and uses Feishu read endpoints with complete paginated data', async () => {
  const calls = [];
  const source = createSource(env, { fetchImpl: async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const body = options.body && JSON.parse(options.body);
    calls.push({ pathname, method: options.method });
    if (pathname.endsWith('/tenant_access_token/internal')) return tenantToken();
    assert.equal(options.headers.Authorization, 'Bearer fixture-token');
    const isProjectTable = pathname.includes(`/${DEFAULT_SOURCE.projectTableId}/`);
    if (pathname.endsWith('/fields')) {
      assert.ok(Number(searchParams.get('page_size')) <= 100);
      return page(metadata(isProjectTable ? projectFields : sceneFields));
    }
    const expectedFields = isProjectTable ? Object.keys(projectFields) : Object.keys(sceneFields);
    assert.deepEqual(body.field_names, expectedFields);
    if (!isProjectTable) return ok({ total: 0, has_more: false });
    return searchParams.has('page_token')
      ? page([row('recProjectB', { 项目名: '测试二' })], { total: 2 })
      : page([row('recProjectA', { 项目名: '测试一' })], { total: 2, has_more: true, page_token: 'next' });
  } });
  assert.equal(source.configured, true);
  const connection = await source.inspect();
  assert.deepEqual(connection.fields.scenes.find(field => field.name === '所属项目'), {
    id: 'fldEf45ZBn', name: '所属项目', type: 'link', typeCode: 18, linkTableId: DEFAULT_SOURCE.projectTableId
  });
  const snapshot = await source.readSnapshot();
  assert.deepEqual(snapshot.projects.map(project => project.recordId), ['recProjectA', 'recProjectB']);
  assert.deepEqual(snapshot.sceneRecordIds, []);
  assert.equal(calls.filter(call => call.pathname.endsWith('/tenant_access_token/internal')).length, 1);
  assert.equal(calls.filter(call => call.method === 'GET' && call.pathname.endsWith('/fields')).length, 4);
  assert.equal(calls.filter(call => call.method === 'POST' && call.pathname.endsWith('/records/search')).length, 3);
  assert.equal(calls.length, 8);
});

test('accepts the retired Feishu fields being gone and ignores any leftover values', async () => {
  const retired = {
    探点清单: ['fldcHYFSQa', 5], 去程日期: ['fldV2dk6nW', 5], 结束日期: ['fld7Ddk95f', 5],
    做菜起始时间: ['fld0JzePEL', 5], 做菜结束时间: ['fldfMvGmz6', 5],
    拍摄开始: ['fldrQ63O8R', 5], 拍摄结束: ['fldYK6thmM', 5]
  };
  const requested = [];
  const source = createSource(env, { fetchImpl: async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/tenant_access_token/internal')) return tenantToken();
    const isProjectTable = pathname.includes(`/${DEFAULT_SOURCE.projectTableId}/`);
    if (pathname.endsWith('/fields')) {
      return page(metadata(isProjectTable ? { ...projectFields, ...retired } : sceneFields));
    }
    requested.push(JSON.parse(options.body).field_names);
    return page([]);
  } });
  await source.inspect();
  const snapshot = await source.readSnapshot();
  assert.deepEqual(requested[0], Object.keys(projectFields));
  assert.deepEqual(snapshot.projects, []);

  // Old values may still sit in the table; they must not create stages or dates.
  const [project] = normalizeSnapshot([row('recOld', {
    项目名: '只读新字段', 探点清单: '2026-12-01', 去程日期: '2026-11-01', 结束日期: '2026-11-05',
    做菜起始时间: '2026-12-01', 做菜结束时间: '2026-12-02', 拍摄开始: '2026-11-01', 拍摄结束: '2026-11-05',
    老刀出发到达时间: '2026-12-03'
  })], []).projects;
  assert.deepEqual(project.stages, []);
  assert.deepEqual(project.shootFallback, { start: '2026-11-01', end: '2026-11-05' });
  assert.deepEqual(project.appearance, { start: '2026-12-03', end: '2026-12-03' });
});

test('tolerates missing or formula-typed shooting fallback fields', async () => {
  const names = [];
  const sourceWithout = createSource(env, { fetchImpl: async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/tenant_access_token/internal')) return tenantToken();
    const isProjectTable = pathname.includes(`/${DEFAULT_SOURCE.projectTableId}/`);
    if (pathname.endsWith('/fields')) {
      const fields = { ...projectFields };
      delete fields.拍摄开始; delete fields.拍摄结束;
      return page(metadata(isProjectTable ? fields : sceneFields));
    }
    if (!isProjectTable) return page([]);
    names.push(JSON.parse(options.body).field_names);
    return page([]);
  } });
  const without = await sourceWithout.inspect();
  assert.deepEqual(without.fallbackFields, []);
  await sourceWithout.readSnapshot();
  assert.equal(names[0].includes('拍摄开始'), false);
  assert.equal(names[0].includes('拍摄结束'), false);

  const formulaFields = {
    ...projectFields, 拍摄开始: ['fldrQ63O8R', 20], 拍摄结束: ['fldYK6thmM', 20]
  };
  const sourceFormula = createSource(env, { fetchImpl: async url => {
    if (url.endsWith('/tenant_access_token/internal')) return tenantToken();
    return page(metadata(url.includes(DEFAULT_SOURCE.projectTableId) ? formulaFields : sceneFields));
  } });
  const formula = await sourceFormula.inspect();
  assert.deepEqual(formula.fallbackFields, ['拍摄开始', '拍摄结束']);
});

test('fails protected reads without credentials, when the schema drifts, or on an incomplete page', async () => {
  const unconfigured = createSource({}, { fetchImpl: async () => assert.fail('unexpected upstream request') });
  assert.equal(unconfigured.configured, false);
  await assert.rejects(unconfigured.inspect(), { status: 503 });
  const schemaDrift = createSource(env, { fetchImpl: async url => url.endsWith('/tenant_access_token/internal') ? tenantToken()
    : page(metadata(url.includes(DEFAULT_SOURCE.projectTableId)
      ? { ...projectFields, 后期: ['fldUnexpected', 11] } : sceneFields)) });
  await assert.rejects(schemaDrift.inspect(), /后期.*与预期不符/);
  const incomplete = createSource(env, { fetchImpl: async url => {
    if (url.endsWith('/tenant_access_token/internal')) return tenantToken();
    const path = new URL(url).pathname;
    const isProjectTable = path.includes(DEFAULT_SOURCE.projectTableId);
    if (path.endsWith('/fields')) return page(metadata(isProjectTable ? projectFields : sceneFields));
    return isProjectTable ? page([row('recFirst', { 项目名: '测试项目' })], { total: 2 }) : page([]);
  } });
  await assert.rejects(incomplete.readSnapshot(), /分页行数与总数不符/);
});

test('accepts only explicitly absent scenes and rejects forbidden and unclassified IDs', async () => {
  const confirm = body => createSource(env, { fetchImpl: async (url, options) => {
    if (url.endsWith('/tenant_access_token/internal')) return tenantToken();
    assert.match(url, /\/records\/batch_get$/);
    assert.equal(options.method, 'POST');
    assert.deepEqual(JSON.parse(options.body), { record_ids: ['recGone', 'recFound'] });
    return ok(body);
  } }).confirmMissingScenes(['recGone', 'recFound', 'recGone']);
  assert.deepEqual(await confirm({ records: [row('recFound')], absent_record_ids: ['recGone'] }), ['recGone']);
  await assert.rejects(confirm({ forbidden_record_ids: ['recFound'], absent_record_ids: ['recGone'] }), /不可读取/);
  await assert.rejects(confirm({ records: [row('recFound')] }), /未返回完整/);
});

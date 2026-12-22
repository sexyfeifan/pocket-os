'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { DEFAULT_SOURCE: source } = require('../feishu-gantt-source');

const projects = {
  项目名: ['fldyCFeoeG', 1], 发布: ['fldSRNP4wL', 5], 拍摄地: ['fld99btWUW', 1],
  大纲: ['fldXEMrP0a', 5], 脚本: ['fldGS28lxL', 5], 探点清单: ['fldzzHMDNz', 5], 探店清单: ['fld9FhmRve', 5],
  菜谱: ['fldWCLvSQv', 5], 试做: ['fld80HMDBC', 5], 做菜起始时间: ['fldYgD1Bsf', 5], 做菜结束时间: ['fldmOnls4b', 5],
  去程日期: ['fldNNE9lFg', 5], 结束日期: ['fld3yl63co', 5], 拍摄开始: ['fldrQ63O8R', 5], 拍摄结束: ['fldYK6thmM', 5],
  粗剪: ['fldg4AUYu7', 5], 文案: ['fldrty6guw', 5], ACO: ['fld4uqKBER', 5], BCO: ['fldDSPA5BE', 5],
  老刀出发到达时间: ['flddrS1E0U', 5], 老刀离开时间: ['fldCts7Kl1', 5],
  导演: ['fld0JWniMf', 1], 制片: ['fldmdtZ3N2', 1], 摄影: ['fldx7upMdh', 1], 录音: ['fldiASypM7', 1],
  后期: ['fldiL14NP2', 1], 研发: ['fldiE1Jkcm', 1], 运营: ['fldWpGWZyN', 1], 商务: ['fldfSZPK5R', 1]
};
const scenes = {
  场次名称: ['fldNBI1sq9', 1], 开始日期: ['fldrUBooqx', 5], 结束日期: ['fldUfNhii6', 5],
  所属项目: ['fldEf45ZBn', 18, { table_id: source.projectTableId }]
};
const response = (data, status = 200) => new Response(JSON.stringify(data), { status });
const ok = data => response({ code: 0, data });
const page = items => ok({ items, total: items.length, has_more: false });
const fields = definition => Object.entries(definition).map(([field_name, [field_id, type, property]]) =>
  ({ field_name, field_id, type, property }));

globalThis.fetch = async (href, options) => {
  const url = new URL(href);
  assert.equal(url.origin, 'https://open.feishu.cn');
  const method = options.method;
  const pathname = url.pathname;
  fs.appendFileSync(process.env.POCKET_TEST_FEISHU_CALLS, JSON.stringify({ method, pathname }) + '\n');
  if (pathname === '/open-apis/auth/v3/tenant_access_token/internal' && method === 'POST') {
    return response({ code: 0, tenant_access_token: 'mock-feishu-token', expire: 7_200 });
  }
  assert.equal(options.headers.Authorization, 'Bearer mock-feishu-token');
  const prefix = `/open-apis/bitable/v1/apps/${source.baseId}/tables/`;
  const data = JSON.parse(fs.readFileSync(process.env.POCKET_TEST_FEISHU_DATA, 'utf8'));
  if (pathname === `${prefix}${source.projectTableId}/fields` && method === 'GET') return page(fields(projects));
  if (pathname === `${prefix}${source.sceneTableId}/fields` && method === 'GET') return page(fields(scenes));
  if (pathname === `${prefix}${source.projectTableId}/records/search` && method === 'POST') return page(data.projects);
  if (pathname === `${prefix}${source.sceneTableId}/records/search` && method === 'POST') {
    if (data.offline) throw new Error('simulated Feishu network failure');
    return page(data.scenes);
  }
  if (pathname === `${prefix}${source.sceneTableId}/records/batch_get` && method === 'POST') {
    const ids = JSON.parse(options.body).record_ids;
    const records = data.scenes.filter(scene => ids.includes(scene.record_id));
    const missingIds = ids.filter(id => !records.some(scene => scene.record_id === id));
    return ok({ records, ...(data.scenesForbidden ? { forbidden_record_ids: missingIds } : { absent_record_ids: missingIds }) });
  }
  assert.fail(`Unexpected Feishu request ${method} ${pathname}`);
};

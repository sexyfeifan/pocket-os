'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { recommendNotices } = require('../st-notice-recommendations');

const source = 'https://st.example.test';
const first = '2026-12-10';
const next = '2026-12-11';
const gap = '2026-12-12';
const last = '2026-12-15';
const distant = '2027-01-10';

const notice = (id, label, date, fields = {}) => ({
  id, label, date, projectCode: '', location: '', status: '已确认', match: 'other', selectable: true, ...fields
});

function recommend(topic, notices, bindings = []) {
  return recommendNotices({ topic, source, notices: [...notices].sort((a, b) => a.date.localeCompare(b.date)), bindings });
}

test('已有通告优先，精确项目号匹配可明示选组，保留取消和已占用通告', () => {
  const result = recommend({ title: '北京烤鸭探店', projectCode: 'RSJ.26-031' }, [
    notice('code_1', '京城冬日拍摄', first, { projectCode: ' rsj.26-031 ' }),
    notice('code_2', '京城冬日拍摄', next, { projectCode: 'ＲＳＪ．２６－０３１', status: 'cancelled', selectable: false }),
    notice('code_3', '京城冬日拍摄', last, { projectCode: 'RSJ.26-031', unavailableReason: '已关联其他项目', selectable: false }),
    notice('bound', '原项目拍摄', distant),
    notice('different', '北京烤鸭探店', first, { projectCode: 'RSJ.26-013' })
  ], [{ id: 'bound', date: first }]);

  assert.deepEqual(result.recommendations.map(group => [group.noticeIds, group.reviewRequired]), [
    [['bound'], true], [['code_1', 'code_2', 'code_3'], false], [['different'], true]
  ]);
  const byId = new Map(result.notices.map(item => [item.id, item]));
  assert.deepEqual(byId.get('bound').matchReasons, ['本项目已绑定']);
  assert.deepEqual(byId.get('bound').matchWarnings, [`通告已从 ${first} 改期至 ${distant}`]);
  assert.deepEqual(byId.get('code_2').matchReasons, ['项目号一致']);
  assert.deepEqual(byId.get('code_2').matchWarnings, ['通告已取消']);
  assert.equal(byId.get('code_2').selectable, false);
  assert.deepEqual(byId.get('code_3').matchWarnings, ['已关联其他项目']);
  assert.deepEqual(byId.get('different').matchWarnings, ['项目号不同']);
});

test('同一项目号的不同通告名称、与已知地点冲突的匹配都需逐条核对', () => {
  const result = recommend({ title: '麦德龙探店宁夏', projectCode: 'M-01', location: '银川',
    productionSteps: [{ key: 'shoot', startDate: first, endDate: next }] }, [
    notice('ningxia', '麦德龙探店宁夏', first, { projectCode: 'M-01', location: '银川' }),
    notice('xian', '麦德龙探店西安', first, { projectCode: 'M-01', location: '西安' }),
    notice('xian_name', '麦德龙探店西安', next, { location: '西安' })
  ]);

  assert.deepEqual(result.recommendations.map(item => [item.noticeIds, item.reviewRequired]), [
    [['ningxia'], true], [['xian'], true], [['xian_name'], true]
  ]);
  assert.deepEqual(result.notices[1].matchWarnings, ['地点与原安排不同', '同一项目号出现多个通告名称']);
  assert.deepEqual(result.notices[2].matchReasons, ['项目名称相近', '与已排拍摄日期重合']);
  assert.deepEqual(result.notices[2].matchWarnings, ['地点与原安排不同']);
});

test('没有项目号的同名近日期与同地点通告可成组核对，地点相异或多日后复用名称时分开', () => {
  const result = recommend({ title: '同名探店项目' }, [
    notice('first', '同名探店项目', first, { location: '一号棚' }),
    notice('next', '同名探店项目', next, { location: '一号棚' }),
    notice('other_site', '同名探店项目', gap, { location: '二号棚' }),
    notice('other_code', '同名探店项目', last, { location: '一号棚', projectCode: 'A-1' }),
    notice('later', '同名探店项目', distant, { location: '一号棚' })
  ]);

  assert.deepEqual(result.recommendations.map(item => item.noticeIds), [
    ['first', 'next'], ['other_site'], ['other_code'], ['later']
  ]);
  assert.ok(result.recommendations.every(item => item.reviewRequired));
});

test('名称高度接近可在暂无拍摄日期时推荐，一般相似需实际拍摄段或地点佐证', () => {
  const topic = { title: '麦德龙探店宁夏', canboxImport: { sourceUrl: 'https://old.example.test',
    advertiserNo: 'OLD-1', location: '西安' }, productionSteps: [{ key: 'shoot', segments: [
    { start: first, end: next }, { start: last, end: last }
  ] }] };
  const result = recommend(topic, [
    notice('unrelated', '另一项目', first),
    notice('gap', '麦德龙探店西安', gap, { location: '西安' }),
    notice('shoot', '麦德龙探店西安', last),
    notice('code_old_source', '其他项目', last, { projectCode: 'OLD-1' }),
    notice('strong', '麦德龙探店宁夏组', distant)
  ]);

  assert.deepEqual(result.recommendations.map(item => item.noticeIds), [['shoot'], ['strong']]);
  assert.ok(result.recommendations.every(item => item.reviewRequired));
  assert.deepEqual(result.notices.find(item => item.id === 'gap').matchReasons, []);
  assert.deepEqual(result.notices.find(item => item.id === 'unrelated').matchReasons, ['与已排拍摄日期重合']);
  const unscheduled = recommend({ title: topic.title }, [notice('strong', '麦德龙探店宁夏组', distant)]);
  assert.deepEqual(unscheduled.recommendations.map(item => item.noticeIds), [['strong']]);
});

'use strict';

const Schedule = require('./schedule');
const Canbox = require('./canbox-model');
const { confirmedNotice, appearanceDates } = Schedule;

const roles = [
  { key: 'director', label: '导演' }, { key: 'production', label: '制片' },
  { key: 'photographer', label: '摄影' }, { key: 'audio', label: '声音' }, { key: 'rd', label: '研发' },
  { key: 'operational', label: '运营' }, { key: 'business', label: '商务' },
  { key: 'editing', label: '剪辑' }, { key: 'color', label: '调色' }
];
const legacyRoles = [{ key: 'design', label: '设计' }];
const storedRoles = [...roles, ...legacyRoles];
const roleKeys = new Set(storedRoles.map(role => role.key));
const planBStandardRoles = new Set(['director', 'production', 'photographer', 'audio', 'rd', 'operational', 'business']);
const MAX_PEOPLE = 5000;
const MAX_DAYS = 3660;
const MAX_ASSIGNMENTS = 200;
const MAX_NOTICES = 500;
const MAX_ROLE_TEXT = 4000;
const isRecord = value => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const own = (record, key) => record && Object.hasOwn(record, key) ? record[key] : undefined;
const unique = values => [...new Set(values)];
const validId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,220}$/.test(value);
const fail = (message, status = 400) => { throw Object.assign(new Error(message), { status }); };
const emptyProject = () => ({ team: {}, days: {}, bindings: [] });
const emptyDay = () => ({ manual: {}, imports: [] });
const personName = value => {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100 || /[\x00-\x1f\x7f]/.test(value)) {
    fail('工作人员姓名应为 1 至 100 个字符');
  }
  return value.trim();
};
const nameKey = name => name.normalize('NFKC').trim().toLocaleLowerCase('zh-CN');
const sourceString = value => {
  if (typeof value !== 'string' || !value || value.length > 2048) fail('拍摄通告来源无效');
  try { return Canbox.sourceAddress(value); }
  catch { fail('拍摄通告来源无效'); }
};
const short = (value, max = 200) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const noticeKey = ({ source, noticeId, date }) => JSON.stringify([source, noticeId, date]);
const appearanceFlag = value => typeof value?.laodao === 'boolean' ? { laodao: value.laodao } : {};

function noticeDetails(value) {
  const startTime = short(value.startTime, 30), endTime = short(value.endTime, 30), location = short(value.location, 300);
  return { ...(startTime ? { startTime } : {}), ...(endTime ? { endTime } : {}), ...(location ? { location } : {}) };
}

function roleList(values = []) {
  if (!Array.isArray(values) || values.some(value => !roleKeys.has(value))) fail('工作人员岗位无效');
  return storedRoles.map(role => role.key).filter(key => values.includes(key));
}

function assignments(value, ids) {
  if (!isRecord(value) || Object.keys(value).some(key => !roleKeys.has(key))) fail('工作人员名单格式无效');
  const result = {};
  for (const { key } of storedRoles) {
    if (!Object.hasOwn(value, key)) continue;
    const list = value[key];
    if (!Array.isArray(list) || list.length > MAX_ASSIGNMENTS || list.some(id => !ids.has(id))) fail('名单包含无效人员');
    if (list.length) result[key] = unique(list);
  }
  return result;
}

function binding(item, date = item?.date) {
  if (!isRecord(item) || !validId(item.noticeId) || !Schedule.validDate(date)) fail('通告绑定格式无效');
  return { source: sourceString(item.source), noticeId: item.noticeId, date, label: short(item.label),
    projectCode: short(item.projectCode, 100), ...noticeDetails(item), ...appearanceFlag(item) };
}

function normalize(value) {
  if (value === undefined || value === null) return { revision: 0, people: [], projects: {} };
  if (!isRecord(value) || !Number.isSafeInteger(value.revision) || value.revision < 0 ||
      !Array.isArray(value.people) || value.people.length > MAX_PEOPLE || !isRecord(value.projects)) {
    fail('工作人员数据格式无效');
  }
  const ids = new Set();
  const people = value.people.map(person => {
    if (!isRecord(person) || !validId(person.id) || ids.has(person.id) || typeof person.active !== 'boolean') {
      fail('工作人员标识或状态重复或无效');
    }
    ids.add(person.id);
    return { id: person.id, name: personName(person.name), roles: roleList(person.roles), active: person.active };
  });
  const projects = Object.fromEntries(Object.entries(value.projects).map(([id, project]) => {
    if (!validId(id) || !isRecord(project) || !isRecord(project.days) || Object.keys(project.days).length > MAX_DAYS ||
        !Array.isArray(project.bindings) || project.bindings.length > MAX_DAYS * 2) fail('项目工作人员设置无效');
    const days = Object.fromEntries(Object.entries(project.days).map(([date, day]) => {
      if (!Schedule.validDate(date) || !isRecord(day) || !Array.isArray(day.imports) || day.imports.length > MAX_NOTICES) {
        fail('按日工作人员设置无效');
      }
      const imports = day.imports.map(item => {
        const entry = binding(item, date);
        const roster = assignments(item.assignments, ids);
        const sourceNames = {};
        if (item.sourceNames !== undefined && !isRecord(item.sourceNames)) fail('通告来源姓名格式无效');
        for (const { key } of storedRoles) {
          const names = own(item.sourceNames, key);
          if (names === undefined) continue;
          if (!Array.isArray(names) || names.length !== (roster[key]?.length || 0)) fail('通告来源与工作人员名单不匹配');
          if (names.length) sourceNames[key] = names.map(personName);
        }
        return { ...entry, assignments: roster, sourceNames };
      });
      if (new Set(imports.map(noticeKey)).size !== imports.length) fail('存在重复的按日通告');
      return [date, { manual: assignments(day.manual, ids), imports }];
    }));
    const bindings = project.bindings.map(item => binding(item));
    if (new Set(bindings.map(noticeKey)).size !== bindings.length) fail('存在重复的项目通告绑定');
    return [id, { team: assignments(project.team, ids), days, bindings }];
  }));
  return { revision: value.revision, people, projects };
}

function rememberRoles(people, roster) {
  for (const { key } of storedRoles) {
    for (const id of roster[key] || []) {
      const person = people.find(item => item.id === id);
      if (person && !person.roles.includes(key)) person.roles = roleList([...person.roles, key]);
    }
  }
}

function upsertPerson(staff, input, freshId) {
  if (!isRecord(input)) fail('工作人员设置无效');
  const existing = input.id === undefined ? undefined : staff.people.find(item => item.id === input.id);
  if (input.id !== undefined && !existing) fail('工作人员不存在', 404);
  if (!existing && staff.people.length >= MAX_PEOPLE) fail('工作人员已达到数量上限');
  if (input.active !== undefined && typeof input.active !== 'boolean') fail('工作人员启用状态无效');
  const requestedRoles = roleList(input.roles);
  if (legacyRoles.some(({ key }) => requestedRoles.includes(key) && !existing?.roles.includes(key))) {
    fail('历史岗位仅供查看');
  }
  const person = {
    id: existing?.id || freshId(),
    name: personName(input.name),
    roles: roleList([...(existing?.roles || []), ...requestedRoles]),
    active: input.active ?? existing?.active ?? true
  };
  if (existing) Object.assign(existing, person);
  else staff.people.push(person);
  return person.id;
}

function setAssignments(staff, id, date, input, newPeople = [], freshId) {
  const team = date === undefined || date === null || date === '';
  if (!team && !Schedule.validDate(date)) fail('请选择有效日期');
  if (!Array.isArray(newPeople) || newPeople.length > MAX_ASSIGNMENTS) fail('新增工作人员名单格式无效');
  const known = new Set(staff.people.map(item => item.id));
  const pending = new Map();
  for (const person of newPeople) {
    if (!isRecord(person) || typeof person.id !== 'string' || !/^new_[A-Za-z0-9_-]{1,100}$/.test(person.id) ||
        known.has(person.id) || pending.has(person.id)) fail('新增工作人员标识无效或重复');
    pending.set(person.id, personName(person.name));
  }
  const selected = assignments(input, new Set([...known, ...pending.keys()]));
  const project = own(staff.projects, id) || emptyProject();
  const day = team ? null : own(project.days, date) || emptyDay();
  const previous = team ? project.team : day.manual;
  for (const { key } of legacyRoles) {
    const prior = previous[key] || [];
    const incoming = selected[key] || [];
    if (Object.hasOwn(input, key) && (prior.length !== incoming.length || prior.some((id, index) => incoming[index] !== id))) {
      fail('历史岗位仅供查看');
    }
    if (prior.length) selected[key] = prior;
  }
  const selectedIds = new Set(Object.values(selected).flat());
  const resolved = new Map();
  for (const [temporaryId, name] of pending) {
    if (!selectedIds.has(temporaryId)) fail('新增工作人员尚未分配岗位');
    resolved.set(temporaryId, upsertPerson(staff, { name }, freshId));
  }
  const roster = Object.fromEntries(Object.entries(selected).map(([role, ids]) => [role, ids.map(id => resolved.get(id) || id)]));
  if (team) project.team = roster;
  else {
    day.manual = roster;
    if (Object.keys(roster).length || day.imports.length) project.days[date] = day;
    else delete project.days[date];
  }
  staff.projects = { ...staff.projects, [id]: project };
  rememberRoles(staff.people, roster);
}

function noticePeople(value) {
  const items = Array.isArray(value) ? value : [value];
  // Reject an oversized upstream list before splitting or indexing any names.
  const textLength = items.reduce((total, item) => total + (typeof item === 'string' ? item.length : 0), 0);
  if (items.length > MAX_ASSIGNMENTS || textLength > MAX_ROLE_TEXT) fail('通告中的岗位名单超出数量上限', 502);
  const candidates = items.flatMap(item =>
    typeof item === 'string' ? item.split(/[,，、;；｜|／/]+/u) : []);
  if (candidates.length > MAX_ASSIGNMENTS * 2) fail('通告中的岗位名单超出数量上限', 502);
  const names = candidates.map(name => short(name, 100)).filter(name => name && !/[\x00-\x1f\x7f]/.test(name));
  const normalized = new Map(names.map(name => [nameKey(name), name]));
  if (normalized.size > MAX_ASSIGNMENTS) fail('通告中的岗位名单超出数量上限', 502);
  return [...normalized.values()];
}

function noticeRoleValue(row, key) {
  const current = own(row, key);
  if (current || (!planBStandardRoles.has(key) && current !== undefined)) return current;
  const custom = own(row.customFields, key);
  if (custom !== undefined) return custom;
  return own(row.legacyFields, key) ?? current;
}

function normalizeNotice(row, source, date, extraRoles) {
  const noticeId = short(row?.id, 220);
  if (!validId(noticeId)) return null;
  const rawStatus = short(row.status);
  const cancelled = /取消|^cancelled?$|^canceled$/i.test(rawStatus);
  const people = {};
  const unavailableRoles = [];
  if (!cancelled) for (const { key } of roles) {
    const alternateKey = extraRoles?.keys.get(key);
    const direct = noticeRoleValue(row, key);
    const value = direct === undefined && alternateKey ? noticeRoleValue(row, alternateKey) : direct;
    if (typeof value !== 'string' && !(Array.isArray(value) && value.every(name => typeof name === 'string'))) {
      unavailableRoles.push(key);
      continue;
    }
    const names = noticePeople(value);
    if (names.length) people[key] = names;
  }
  const notice = {
    id: noticeId, source, date, label: short(row.name ?? row.title) || '未命名通告',
    projectCode: short(row.advertiserNo ?? row.projectCode, 100), startTime: '', ...noticeDetails(row),
    status: cancelled ? 'cancelled' : rawStatus, roles: people,
    ...(unavailableRoles.length ? { unavailableRoles } : {})
  };
  if (confirmedNotice(notice)) Object.assign(notice, appearanceFlag(row));
  return notice;
}

function previousImport(project, notice) {
  return own(project.days, notice.date)?.imports.find(item => item.source === notice.source && item.noticeId === notice.id);
}

function appearanceChange(previous, next) {
  const before = previous?.laodao === true ? previous.date : '';
  if (before && confirmedNotice(next) && next.laodao === undefined) {
    return { before, after: next.date, unverified: true };
  }
  const after = next?.laodao === true ? next.date : '';
  return before !== after ? { before, after } : undefined;
}

function activeImportAppearance(project, notice) {
  return project?.bindings.find(item => item.source === notice.source && item.noticeId === notice.id &&
    typeof item.laodao === 'boolean' && previousImport(project, { ...notice, date: item.date })?.laodao === item.laodao);
}

function candidateIds(people, previous, role, name) {
  const key = nameKey(name);
  const priorNames = own(previous?.sourceNames, role) || [];
  const priorId = previous?.assignments[role]?.[priorNames.findIndex(saved => nameKey(saved) === key)];
  if (priorId) return people.filter(person => person.id === priorId);
  return people.filter(item => nameKey(item.name) === key);
}

function buildPreview(staff, project, notice) {
  const previous = previousImport(project, notice);
  const added = [], removed = [], requiresMapping = [], retainedRoles = [];
  for (const { key } of roles) {
    if (notice.unavailableRoles?.includes(key)) {
      if (previous?.assignments[key]?.length) retainedRoles.push(key);
      continue;
    }
    const before = own(previous?.sourceNames, key) || (previous?.assignments[key] || [])
      .map(id => staff.people.find(person => person.id === id)?.name).filter(Boolean);
    const after = notice.roles[key] || [];
    for (const name of after) {
      if (!before.some(old => nameKey(old) === nameKey(name))) added.push({ role: key, name });
      const candidates = candidateIds(staff.people, previous, key, name);
      if (candidates.length > 1) requiresMapping.push({ role: key, name, people: candidates.map(({ id, name }) => ({ id, name })) });
    }
    for (const name of before) if (!after.some(current => nameKey(current) === nameKey(name))) removed.push({ role: key, name });
  }
  const active = activeImportAppearance(project, notice);
  const before = active?.date === notice.date || confirmedNotice(notice) ? active : undefined;
  return { diff: { added, removed }, requiresMapping, retainedRoles, appearanceChange: appearanceChange(before,
    confirmedNotice(notice) ? notice : undefined) };
}

function applyNotice(staff, id, notice, action, mapping, freshId) {
  const project = own(staff.projects, id) || emptyProject();
  const { laodao, ...details } = notice;
  const previous = previousImport(project, notice);
  const lastAppearance = activeImportAppearance(project, notice);
  const record = binding({ ...details, noticeId: notice.id, ...(confirmedNotice(notice)
    ? { laodao: laodao ?? lastAppearance?.laodao ?? previous?.laodao } : {}) });
  const key = noticeKey(record);
  if (action === 'bind' && ['missing', 'cancelled'].includes(notice.status)) fail('已取消或移除的通告不能重新绑定');
  if (action === 'import' && confirmedNotice(notice)) {
    // Keep the old date's roster as history, but move the effective flag to the newly confirmed notice date.
    for (const item of project.bindings) {
      if (item.source === record.source && item.noticeId === record.noticeId && item.date !== record.date) delete item.laodao;
    }
  }
  const bindingIndex = project.bindings.findIndex(item => noticeKey(item) === key);
  if (bindingIndex < 0) project.bindings.push(record);
  else project.bindings[bindingIndex] = record;
  if (action === 'import') {
    const roster = {}, sourceNames = {};
    const preservedRoles = [...legacyRoles.map(role => role.key), ...(notice.unavailableRoles || [])];
    for (const key of preservedRoles) {
      if (previous?.assignments[key]) roster[key] = previous.assignments[key];
      if (previous?.sourceNames[key]) sourceNames[key] = previous.sourceNames[key];
    }
    for (const { key: role } of roles) {
      if (notice.unavailableRoles?.includes(role)) continue;
      const names = notice.roles[role] || [];
      if (!names.length) continue;
      roster[role] = names.map(name => {
        const candidates = candidateIds(staff.people, previous, role, name);
        const selected = own(own(mapping, role), name);
        if (selected !== undefined && selected !== null) {
          if (!candidates.some(item => item.id === selected)) fail('选择的工作人员与通告姓名不匹配');
          return selected;
        }
        if (selected === undefined && candidates.length > 1) fail('存在同名工作人员，请先对应具体人员');
        if (selected === undefined && candidates.length === 1) return candidates[0].id;
        return upsertPerson(staff, { name, roles: [role] }, freshId);
      });
      sourceNames[role] = names;
    }
    const day = own(project.days, notice.date) || emptyDay();
    const next = { ...record, assignments: roster, sourceNames };
    const index = day.imports.findIndex(item => noticeKey(item) === key);
    if (index >= 0) day.imports[index] = next;
    else day.imports.push(next);
    project.days[notice.date] = day;
    rememberRoles(staff.people, roster);
  }
  staff.projects = { ...staff.projects, [id]: project };
}

function boardRoster(staff, visibleIds) {
  const names = new Map(staff.people.map(person => [person.id, person.name]));
  const rows = assignments => roles.flatMap(({ key, label }) => {
    const people = unique(assignments.flatMap(roster => roster[key] || [])).map(id => names.get(id)).filter(Boolean);
    return people.length ? [{ role: key, label, people }] : [];
  });
  const projects = [];
  for (const id of visibleIds) {
    const project = own(staff.projects, id);
    if (!project) continue;
    const team = rows([project.team]);
    const days = Object.keys(project.days).sort().flatMap(date => {
      const day = project.days[date];
      const roles = rows([day.manual, ...day.imports.map(entry => entry.assignments)]);
      return roles.length ? [{ date, roles }] : [];
    });
    if (team.length || days.length) projects.push([id, { team, days }]);
  }
  return Object.fromEntries(projects);
}

module.exports = {
  roles, legacyRoles, storedRoles, own, fail, emptyProject, sourceString, noticeKey, normalize,
  normalizeNotice, confirmedNotice, appearanceFlag, appearanceChange, appearanceDates, activeImportAppearance,
  buildPreview, applyNotice, setAssignments, upsertPerson, boardRoster
};

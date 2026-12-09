'use strict';

const { isDeepStrictEqual } = require('node:util');
const Schedule = require('./schedule');
const Workflow = require('./workflow');
const NodeOrder = require('./node-order');
const Staff = require('./staff-model');

function listBindings(topic, source) {
  const binding = topic.canboxImport;
  if (binding?.sourceUrl !== source) return [];
  if (Array.isArray(binding.syncNotices)) return binding.syncNotices;
  const refs = Array.isArray(binding.sourceRefs) ? binding.sourceRefs : [];
  const ids = [...new Set(refs.filter(ref => typeof ref === 'string' && ref.startsWith('notice:'))
    .map(ref => ref.slice(7)))];
  const date = ids.length === 1 && binding.dates?.length === 1 ? binding.dates[0] : '';
  return ids.map(id => ({ id, date, label: topic.title }));
}

function mergeDates(ranges) {
  const merged = [];
  for (const { start, end } of ranges) {
    const previous = merged.at(-1);
    if (previous && (previous.end >= start || Schedule.addDays(previous.end, 1) === start)) {
      if (end > previous.end) previous.end = end;
    } else {
      merged.push({ start, end });
    }
  }
  return merged;
}

function subtractRanges(ranges, keep) {
  const removed = [];
  for (const range of ranges) {
    let start = range.start;
    for (const retained of keep) {
      if (retained.end < start) continue;
      if (retained.start > range.end) break;
      if (retained.start > start) removed.push({ start, end: Schedule.addDays(retained.start, -1) });
      if (retained.end >= range.end) {
        start = '';
        break;
      }
      start = Schedule.addDays(retained.end, 1);
    }
    if (start) removed.push({ start, end: range.end });
  }
  return removed;
}

function noticeSummary(notice) {
  const { id, date, label, projectCode, startTime, endTime, location, status } = notice;
  return { id, date, label, projectCode, startTime: startTime || '', endTime: endTime || '', location: location || '', status,
    ...(Staff.confirmedNotice(notice) ? Staff.appearanceFlag(notice) : {}) };
}

function projectAppearanceChanges(existing, next, removed, project, source) {
  const previous = new Map(existing.map(notice => [notice.id, notice]));
  const updated = next.flatMap(notice => {
    const before = previous.get(notice.id) || Staff.activeImportAppearance(project, { ...notice, source });
    const change = Staff.appearanceChange(before, notice);
    return change ? [{ noticeId: notice.id, label: notice.label, ...change }] : [];
  });
  return [...updated, ...removed.flatMap(notice => {
    const change = Staff.appearanceChange(notice);
    return change ? [{ noticeId: notice.id, label: notice.label, ...change }] : [];
  })];
}

function removedNames(item, staff) {
  return Staff.storedRoles.flatMap(({ key: role }) => {
    const names = item.sourceNames[role] || (item.assignments[role] || [])
      .map(id => staff.people.find(person => person.id === id)?.name).filter(Boolean);
    return names.map(name => ({ role, name }));
  });
}

function previewMapping(requirements) {
  const entries = new Map();
  for (const { role, name, people } of requirements) {
    if (!entries.has(role)) entries.set(role, []);
    entries.get(role).push([name, people[0].id]);
  }
  return Object.fromEntries([...entries].map(([role, names]) => [role, Object.fromEntries(names)]));
}

function planStaff(topic, staff, source, notices, removedNotices, options) {
  const next = structuredClone(staff);
  const group = Staff.own(next.projects, topic.id) || Staff.emptyProject();
  const active = new Map(notices.map(notice => [notice.id, notice.date]));
  const removed = new Set(removedNotices.map(notice => notice.id));
  const moved = new Map();
  const personnel = [];
  const mustRemove = (id, date) => removed.has(id) || (active.has(id) && active.get(id) !== date);
  group.bindings = group.bindings.filter(item => item.source !== source || !mustRemove(item.noticeId, item.date));
  for (const [date, day] of Object.entries(group.days)) {
    day.imports = day.imports.filter(item => {
      if (item.source !== source || !mustRemove(item.noticeId, date)) return true;
      if (removed.has(item.noticeId)) {
        const names = removedNames(item, staff);
        if (names.length) personnel.push({ date, noticeId: item.noticeId, label: item.label, removed: true,
          diff: { added: [], removed: names }, requiresMapping: [] });
      } else {
        const rows = moved.get(item.noticeId) || [];
        rows.push(item);
        moved.set(item.noticeId, rows);
      }
      return false;
    });
    if (!day.imports.length && !Object.keys(day.manual).length) delete group.days[date];
  }
  next.projects = { ...next.projects, [topic.id]: group };

  const usedIds = new Set(next.people.map(person => person.id));
  let previewId = 0;
  const freshId = options.freshId || (() => {
    let id;
    do { id = 'st_preview_' + ++previewId; } while (usedIds.has(id));
    usedIds.add(id);
    return id;
  });
  for (const notice of notices) {
    const previous = moved.get(notice.id) || [];
    if (previous.length) {
      const day = Staff.own(group.days, notice.date) || { manual: {}, imports: [] };
      if (!day.imports.some(item => item.source === source && item.noticeId === notice.id)) {
        const latest = previous.reduce((a, b) => a.date > b.date ? a : b);
        day.imports.push({ ...latest, date: notice.date });
      }
      group.days[notice.date] = day;
    }
    const preview = Staff.buildPreview(next, group, notice);
    personnel.push({ date: notice.date, noticeId: notice.id, label: notice.label,
      previousDates: previous.map(item => item.date).sort(), ...preview });
    const mapping = options.freshId ? Staff.own(options.mappings, notice.id) : previewMapping(preview.requiresMapping);
    Staff.applyNotice(next, topic.id, notice, 'import', mapping, freshId);
  }
  return { staff: Staff.normalize(next), personnel };
}

function buildPlan(topic, staff, source, notices, options = {}) {
  if (Workflow.isProjectDeferred(topic)) Staff.fail('项目已延期，恢复后可以同步通告', 409);
  if (!notices.length) Staff.fail('至少选择一条已确认或已完成的通告');
  const oldSource = topic.canboxImport?.sourceUrl;
  if (oldSource && oldSource !== source && listBindings(topic, oldSource).length) {
    Staff.fail('项目已有其他通告来源，请先解除原绑定', 409);
  }
  const selected = [...notices].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const selectedIds = new Set(selected.map(n => n.id));
  const bindings = listBindings(topic, source);
  const removedNotices = bindings.filter(n => !selectedIds.has(n.id));
  const dates = [...new Set(selected.map(n => n.date))];
  const after = mergeDates(dates.map(day => ({ start: day, end: day })));
  const shoot = topic.productionSteps?.find(node => node.key === 'shoot');
  const before = Schedule.ranges(shoot?.skipped ? { ...shoot, skipped: false } : shoot);
  const datesChanged = !isDeepStrictEqual(mergeDates(before), after);
  const next = { ...topic };
  if (datesChanged) {
    next.productionSteps = [...(topic.productionSteps || [])];
    const step = shoot ? { ...shoot } : { key: 'shoot', name: '拍摄', color: '#A5C7DC', done: false, orderRole: 'original' };
    Schedule.setPlannedRanges(step, after.map(range => before.find(old => old.start === range.start && old.end === range.end) || range));
    if (shoot) next.productionSteps[next.productionSteps.indexOf(shoot)] = step;
    else NodeOrder.insertStep(next.productionSteps, step, NodeOrder.referenceOrder(topic, 'shoot'));
  }
  const syncNotices = selected.map(noticeSummary);
  const historicAppearance = (!oldSource || oldSource === source) && topic.canboxImport?.laodao === true &&
    syncNotices.some(notice => notice.laodao === undefined);
  next.canboxImport = {
    source: 'canbox', sourceUrl: source, sourceRefs: syncNotices.map(n => 'notice:' + n.id),
    dates, shootSegments: after, shootStart: dates[0], shootEnd: dates.at(-1),
    location: [...new Set(syncNotices.map(n => n.location).filter(Boolean))].join(' / '),
    advertiserNo: [...new Set(syncNotices.map(n => n.projectCode))].length === 1 ? syncNotices[0].projectCode : '',
    ...(historicAppearance ? { laodao: true } : {}),
    syncNotices
  };
  const staffPlan = planStaff(topic, staff, source, selected, removedNotices, options);
  const appearanceChanges = projectAppearanceChanges(bindings, syncNotices, removedNotices,
    Staff.own(staff.projects, topic.id), source);
  return { topic: next, ...staffPlan, before, after, datesChanged,
    appearanceChanged: appearanceChanges.length > 0 || historicAppearance !== (topic.canboxImport?.laodao === true),
    staffChanged: !isDeepStrictEqual(staff, staffPlan.staff),
    bindingChanged: !isDeepStrictEqual(topic.canboxImport, next.canboxImport),
    createShoot: !shoot, shootName: shoot?.name || '拍摄',
    shootStatus: shoot ? Workflow.stateLabels[Workflow.stepState(topic, shoot)] : '',
    addedDays: dates.filter(day => !before.some(range => day >= range.start && day <= range.end)),
    removedRanges: subtractRanges(mergeDates(before), after), removedNotices, appearanceChanges };
}

module.exports = { buildPlan, listBindings };

'use strict';

const { isDeepStrictEqual } = require('node:util');
const Schedule = require('./schedule');
const Workflow = require('./workflow');
const NodeOrder = require('./node-order');
const Staff = require('./staff-model');

function hasLegacyNotices(binding) {
  return !Array.isArray(binding?.syncNotices) && Array.isArray(binding?.sourceRefs) &&
    binding.sourceRefs.some(ref => typeof ref === 'string' && ref.startsWith('legacy:'));
}

function listBindings(topic, source) {
  const binding = topic.canboxImport;
  if (binding?.sourceUrl !== source) return [];
  if (Array.isArray(binding.syncNotices)) return binding.syncNotices;
  const refs = Array.isArray(binding.sourceRefs) ? binding.sourceRefs : [];
  const ids = [...new Set(refs.filter(ref => typeof ref === 'string' && ref.startsWith('notice:'))
    .map(ref => ref.slice(7)))];
  const date = !hasLegacyNotices(binding) && ids.length === 1 && binding.dates?.length === 1 ? binding.dates[0] : '';
  return ids.map(id => ({ id, date, label: topic.title }));
}

function canClearBindings(topic, source) {
  return !hasLegacyNotices(topic.canboxImport) && listBindings(topic, source).length > 0;
}

function shootTargets(topic, bindings) {
  const saved = new Set(bindings.map(notice => notice.stepKey));
  const available = (topic.productionSteps || []).filter(step => step.key === 'shoot' ||
    (!step.key.startsWith('fg_') && !['outline', 'script', 'acopy', 'bcopy', 'publish'].includes(step.key) &&
      (saved.has(step.key) || /拍摄|摄制|摄像|棚拍|内景|外景|shoot|filming/i.test(step.name || ''))));
  if (!available.some(step => step.key === 'shoot')) available.push({ key: 'shoot', name: '拍摄' });
  return available.map(({ key, name }) => ({ key, name: name || key }));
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

function dateRanges(dates) {
  return mergeDates([...new Set(dates.filter(Schedule.validDate))].sort().map(day => ({ start: day, end: day })));
}

function retainRangeLabels(before, after) {
  const labelled = before.filter(range => range.label).flatMap(range =>
    subtractRanges([range], subtractRanges([range], after)).map(part => ({ ...part, label: range.label })));
  return [...labelled, ...subtractRanges(after, labelled)].sort((a, b) => a.start.localeCompare(b.start));
}

function noticeSummary(notice, stepKey, before) {
  const { id, date, label, projectCode, startTime, endTime, location, status } = notice;
  return { id, date, label, projectCode, startTime: startTime || '', endTime: endTime || '', location: location || '', status,
    stepKey, ...(Staff.confirmedNotice(notice) ? Staff.appearanceFlag({ laodao: notice.laodao ?? before?.laodao }) : {}) };
}

function projectAppearanceChanges(next, removed, previous) {
  const updated = next.flatMap(notice => {
    const change = Staff.appearanceChange(previous(notice), notice);
    return change ? [{ noticeId: notice.id, label: notice.label, ...change }] : [];
  });
  return [...updated, ...removed.flatMap(notice => {
    const change = Staff.appearanceChange(previous(notice));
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

function planStaff(topic, staff, source, notices, summaries, removedNotices, options) {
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
  for (const [index, notice] of notices.entries()) {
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
    Staff.applyNotice(next, topic.id, { ...notice, ...Staff.appearanceFlag(summaries[index]) }, 'import', mapping, freshId);
  }
  return { staff: Staff.normalize(next), personnel };
}

function plannedChanges(topic, previous, selected, targets) {
  const keys = new Set([...previous, ...selected].map(notice => notice.stepKey || 'shoot'));
  const steps = [...(topic.productionSteps || [])];
  const changes = [];
  for (const key of keys) {
    const existing = steps.find(step => step.key === key);
    const prior = previous.filter(notice => (notice.stepKey || 'shoot') === key);
    const dates = selected.filter(notice => notice.stepKey === key).map(notice => notice.date);
    if (!existing && !dates.length) continue;

    const before = Schedule.ranges(existing?.skipped ? { ...existing, skipped: false } : existing);
    const beforeDays = mergeDates(before);
    const owned = dateRanges(prior.map(notice => notice.date));
    const manual = prior.length ? subtractRanges(beforeDays, owned) : [];
    const after = mergeDates([...manual, ...dateRanges(dates)].sort((a, b) => a.start.localeCompare(b.start)));
    const datesChanged = !isDeepStrictEqual(beforeDays, after);
    const createShoot = !existing;
    const shootName = existing?.name || targets.get(key) || '拍摄';
    if (datesChanged) {
      const step = existing ? { ...existing } : { key, name: shootName, color: '#A5C7DC', done: false, orderRole: 'original' };
      Schedule.setPlannedRanges(step, retainRangeLabels(before, after));
      if (existing) steps[steps.indexOf(existing)] = step;
      else NodeOrder.insertStep(steps, step, NodeOrder.referenceOrder(topic, key));
    }
    changes.push({ key, shootName, before, after, datesChanged, createShoot,
      shootStatus: existing ? Workflow.stateLabels[Workflow.stepState(topic, existing)] : '',
      addedDays: [...new Set(dates)].filter(day => !beforeDays.some(range => day >= range.start && day <= range.end)),
      removedRanges: subtractRanges(beforeDays, after) });
  }
  return { steps, changes };
}

function buildPlan(topic, staff, source, notices, options = {}) {
  if (Workflow.isProjectDeferred(topic)) Staff.fail('项目已延期，恢复后可以同步通告', 409);
  const oldSource = topic.canboxImport?.sourceUrl;
  if (oldSource && oldSource !== source && listBindings(topic, oldSource).length) {
    Staff.fail('项目已有其他通告来源，请先解除原绑定', 409);
  }
  const selected = [...notices].sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
  const selectedIds = new Set(selected.map(n => n.id));
  const bindings = listBindings(topic, source);
  if (!selected.length && (!canClearBindings(topic, source) || bindings.some(notice => !options.cancelledIds?.has(notice.id)))) {
    Staff.fail('清除最后一条绑定前，需要 ST 明确确认所有原通告已取消', 409);
  }
  const removedNotices = bindings.filter(n => !selectedIds.has(n.id));
  const dates = [...new Set(selected.map(n => n.date))];
  const targets = new Map(shootTargets(topic, bindings).map(({ key, name }) => [key, name]));
  const previous = new Map(bindings.map(notice => [notice.id, notice]));
  const project = Staff.own(staff.projects, topic.id);
  const previousAppearance = notice => {
    const saved = previous.get(notice.id);
    return typeof saved?.laodao === 'boolean' ? saved : Staff.activeImportAppearance(project, { ...notice, source });
  };
  const syncNotices = selected.map(notice => {
    const stepKey = Staff.own(options.stepTargets, notice.id) ?? previous.get(notice.id)?.stepKey ??
      (targets.size === 1 ? targets.keys().next().value : '');
    if (!targets.has(stepKey)) Staff.fail('请为每条通告选择对应的拍摄节点');
    return noticeSummary(notice, stepKey, previousAppearance(notice));
  });
  // Legacy links could be saved without applying their dates; only synced notices establish ownership.
  const previousSchedule = Array.isArray(topic.canboxImport?.syncNotices) ? bindings : [];
  const { steps, changes: shootChanges } = plannedChanges(topic, previousSchedule, syncNotices, targets);
  const datesChanged = shootChanges.some(change => change.datesChanged);
  const next = { ...topic };
  if (datesChanged) next.productionSteps = steps;
  const historicAppearance = (!oldSource || oldSource === source) && topic.canboxImport?.laodao === true &&
    syncNotices.some(notice => notice.laodao === undefined);
  if (!selected.length) delete next.canboxImport;
  else next.canboxImport = {
    source: 'canbox', sourceUrl: source, sourceRefs: syncNotices.map(n => 'notice:' + n.id),
    dates, shootSegments: dateRanges(dates), shootStart: dates[0], shootEnd: dates.at(-1),
    location: [...new Set(syncNotices.map(n => n.location).filter(Boolean))].join(' / '),
    advertiserNo: [...new Set(syncNotices.map(n => n.projectCode))].length === 1 ? syncNotices[0].projectCode : '',
    ...(historicAppearance ? { laodao: true } : {}),
    syncNotices
  };
  const staffPlan = planStaff(topic, staff, source, selected, syncNotices, removedNotices, options);
  const appearanceChanges = projectAppearanceChanges(selected, removedNotices, previousAppearance);
  const primary = shootChanges.find(change => change.key === 'shoot') || shootChanges[0];
  return { topic: next, ...staffPlan, ...primary, shootChanges, datesChanged,
    appearanceChanged: appearanceChanges.some(change => change.before !== change.after) ||
      historicAppearance !== (topic.canboxImport?.laodao === true),
    staffChanged: !isDeepStrictEqual(staff, staffPlan.staff),
    bindingChanged: !isDeepStrictEqual(topic.canboxImport, next.canboxImport), removedNotices, appearanceChanges };
}

module.exports = { buildPlan, listBindings, canClearBindings, shootTargets };

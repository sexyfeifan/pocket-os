// Topic merge rules shared by the workbench and its regression tests.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'), require('./node-order'));
  else root.PocketSyncMerge = factory(root.PocketSchedule, root.PocketNodeOrder);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (schedule, order) {
  const metadataKeys = [
    'id', '_version', '_syncEpoch', 'createdAt', 'updatedAt', 'scheduleHistory', 'orderHistory',
    'feishuBinding', 'feishuGantt', 'privateProject', 'integrationHistory', 'integrationReceipts'
  ];
  const fieldLabels = {
    title: '项目名称',
    category: '分类',
    projectCode: '项目号',
    platforms: '发布平台',
    cooperationPlatforms: '合作渠道',
    formats: '画幅',
    advertising: '广告项目',
    outlineDocument: '大纲链接',
    scriptDocument: '脚本链接',
    preparationTasks: '准备事项',
    projectDeferred: '项目延期状态',
    tmlNote: 'TML 原文'
  };
  const fieldGroups = [
    { id: 'lifecycle', label: '项目完成状态', keys: ['lifecycle', 'completed', 'completedAt'] },
    { id: 'progression', label: '推进方式和时区', keys: ['progressionMode', 'timeZone'] },
    { id: 'confirmation', label: '排期确认和调整状态', keys: ['scheduleConfirmed', 'projectStatus', 'pendingAt', 'pendingReason'] },
    { id: 'canbox', label: '拍摄通告绑定', keys: ['canboxImport', 'canboxLink'] }
  ];
  const knownKeys = new Set([
    ...metadataKeys, ...Object.keys(fieldLabels), ...fieldGroups.flatMap(group => group.keys),
    'notes', 'productionSteps', 'publishDate'
  ]);
  const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
  const record = value => value && typeof value === 'object' && !Array.isArray(value);
  const clone = value => value === undefined ? undefined : JSON.parse(JSON.stringify(value));
  const version = topic => topic?._version ?? 0;

  function same(a, b) {
    if (a === b) return true;
    if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
    const keys = Object.keys(a);
    return keys.length === Object.keys(b).length && keys.every(key => own(b, key) && same(a[key], b[key]));
  }

  function subset(topic, keys) {
    return Object.fromEntries(keys.filter(key => own(topic, key)).map(key => [key, topic[key]]));
  }

  function set(object, key, value) {
    if (value === undefined) delete object[key];
    else object[key] = clone(value);
  }

  function sameTopicContent(a, b) {
    return !!a && !!b && a.id === b.id &&
      same(subset(a, Object.keys(a).filter(key => !metadataKeys.includes(key))),
        subset(b, Object.keys(b).filter(key => !metadataKeys.includes(key))));
  }

  function baseSnapshot(topic) {
    const essential = ['id', '_version', '_syncEpoch'];
    return clone(subset(topic, Object.keys(topic).filter(key => essential.includes(key) || !metadataKeys.includes(key))));
  }

  function stepKeys(topic) {
    const steps = topic.productionSteps;
    if (!Array.isArray(steps) || steps.some(step => !record(step) || typeof step.key !== 'string' || !step.key)) return null;
    const keys = steps.map(step => step.key);
    return new Set(keys).size === keys.length ? keys : null;
  }

  function noteMap(topic) {
    const notes = topic.notes ?? {};
    return record(notes) && Object.entries(notes).every(([date, value]) => schedule.validDate(date) && typeof value === 'string')
      ? notes : null;
  }

  function scheduleDates(topic) {
    return {
      publishDate: topic.publishDate || '',
      steps: Object.fromEntries(topic.productionSteps.map(step => [step.key, schedule.ranges(step)]).filter(([, ranges]) => ranges.length))
    };
  }

  function mergeTopic(base, local, server, choices = {}) {
    if (!server) return { reason: 'deleted', conflicts: [] };
    if (!base || !local || base.id !== local.id || local.id !== server.id ||
        version(base) !== version(local) || version(server) <= version(base) || base._syncEpoch !== server._syncEpoch) {
      return { reason: 'no-base', conflicts: [] };
    }
    const unknown = Object.keys(local).concat(Object.keys(base)).filter(key => !knownKeys.has(key));
    if (unknown.some(key => !same(subset(local, [key]), subset(base, [key])))) {
      return { reason: 'unknown-fields', conflicts: [] };
    }

    const result = clone(server);
    const conflicts = [];
    function reconcile(id, label, kind, [before, current, remote], apply) {
      if (same(current, before) || same(current, remote)) return;
      if (same(remote, before)) apply(current);
      else if (own(choices, id) && choices[id] === 'local') apply(current);
      else if (!own(choices, id) || choices[id] !== 'server') conflicts.push({ id, label, kind, local: clone(current), server: clone(remote) });
    }
    const sources = [base, local, server];

    for (const [key, label] of Object.entries(fieldLabels)) {
      reconcile(key, label, 'field', sources.map(topic => topic[key]), value => set(result, key, value));
    }
    for (const group of fieldGroups) {
      reconcile(group.id, group.label, 'group', sources.map(topic => subset(topic, group.keys)), value => {
        for (const key of group.keys) set(result, key, value[key]);
      });
    }

    const notes = sources.map(noteMap);
    if (notes.every(Boolean)) {
      const dates = [...new Set(notes.flatMap(item => Object.keys(item)))].sort();
      for (const date of dates) {
        reconcile('note:' + date, date + ' 的备注', 'note', notes.map(item => item[date]), value => {
          set(result.notes ??= {}, date, value);
        });
      }
    } else {
      reconcile('notes', '日期备注', 'field', sources.map(topic => topic.notes), value => set(result, 'notes', value));
    }

    const orders = sources.map(stepKeys);
    const nodes = orders.every(Boolean) ? sources.map(topic => new Map(topic.productionSteps.map(step => [step.key, step]))) : null;
    const scheduleKeys = ['productionSteps', 'publishDate'];
    const removedWhileEdited = nodes && orders[0].some(key => {
      const [before, current, remote] = nodes.map(map => map.get(key));
      return (!current && remote && !same(before, remote)) || (!remote && current && !same(before, current));
    });
    if (!nodes || removedWhileEdited) {
      reconcile('schedule', '制作节点、顺序和发布日期', 'schedule', sources.map(topic => subset(topic, scheduleKeys)), value => {
        for (const key of scheduleKeys) set(result, key, value[key]);
      });
    } else {
      let nextOrder = orders[2];
      reconcile('step-order', '制作节点顺序', 'order', orders, value => { nextOrder = value; });
      const merged = new Map(nodes[2]);
      const allKeys = [...new Set(orders.flat())];
      if (!allKeys.includes('publish')) {
        reconcile('publishDate', '发布日期', 'field', sources.map(topic => topic.publishDate), value => set(result, 'publishDate', value));
      }
      for (const key of allKeys) {
        const steps = nodes.map(map => map.get(key));
        const contents = steps.map(step => step && Object.fromEntries(Object.entries(step).filter(([field]) => field !== 'orderRole')));
        const label = steps[1]?.name || steps[2]?.name || steps[0]?.name || key;
        let content = contents[2], identity = steps[2]?.orderRole;
        if (key === 'publish') {
          const values = sources.map((topic, i) => ({ step: contents[i], publishDate: topic.publishDate }));
          reconcile('step:publish', label + '节点和发布日期', 'publish', values, value => {
            content = value.step;
            set(result, 'publishDate', value.publishDate);
          });
        } else {
          reconcile('step:' + key, label + '节点', 'step', contents, value => { content = value; });
        }
        reconcile('step-role:' + key, label + '的节点来源', 'field', steps.map(step => step?.orderRole), value => { identity = value; });
        if (content) merged.set(key, identity === undefined ? content : { ...content, orderRole: identity });
        else merged.delete(key);
      }
      result.productionSteps = nextOrder.filter(key => merged.has(key)).map(key => merged.get(key));
      for (const [key, step] of merged) {
        order.insertStep(result.productionSteps, step, orders[1].includes(key) ? orders[1] : orders[2]);
      }
    }
    if (conflicts.length) return { conflicts };

    // Confirmation can only apply to the exact dates held on the device that confirmed them.
    if (result.scheduleConfirmed && sources.every(topic => stepKeys(topic)) && stepKeys(result)) {
      const confirmation = fieldGroups.find(group => group.id === 'confirmation');
      const schedules = [local, server].filter(topic =>
        same(subset(result, confirmation.keys), subset(topic, confirmation.keys)) && topic.scheduleConfirmed);
      try {
        const dates = scheduleDates(result);
        const changedConfirmedDates = server.scheduleConfirmed && !same(dates, scheduleDates(server));
        if (changedConfirmedDates || !schedules.some(topic => same(dates, scheduleDates(topic)))) result.scheduleConfirmed = false;
      } catch {
        // Old malformed schedules cannot be treated as a confirmed match.
        result.scheduleConfirmed = false;
      }
    }
    return { topic: result, conflicts };
  }

  return { baseSnapshot, mergeTopic, same, sameTopicContent };
});

// Keep the display order independent of node dates and progress.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PocketNodeOrder = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const builtins = ['outline', 'script', 'shoot', 'acopy', 'bcopy', 'publish'];
  const milestoneRanks = new Map([
    ['fg_stage_scout_list', 'fg_stage_visit_list', '探点清单', '探店清单'], ['outline', '大纲'],
    ['fg_stage_recipe', '菜谱'], ['script', '脚本'], ['fg_stage_trial', 'fg_stage_cooking', '试做', '做菜'],
    ['老刀出镜'], ['shoot', 'fg_legacy_shoot', '拍摄'], ['fg_stage_rough_cut', '粗剪'],
    ['fg_stage_copywriting', '文案'], ['fg_stage_graphic', '图文'], ['acopy', 'ACO'], ['bcopy', 'BCO'], ['publish', '发布']
  ].flatMap((group, rank) => group.map(key => [key, rank])));
  const appearanceMilestoneRank = milestoneRanks.get('老刀出镜');
  const fixedMilestones = new Set(['script', 'shoot', 'acopy', 'bcopy', 'publish']);
  function milestoneRank(step) {
    const key = step?.key;
    const name = String(step?.name || '').trim();
    if (typeof key === 'string' && key.startsWith('fg_scene_')) return milestoneRanks.get('shoot');
    return milestoneRanks.get(key) ?? milestoneRanks.get('fg_stage_' + key) ?? milestoneRanks.get(name) ??
      (/^(?:(?:内景|外景|补充|补|分段)?拍摄|内景|外景|棚拍)$/u.test(name) ? milestoneRanks.get('shoot') : undefined);
  }
  function appearanceInsertionIndex(steps) {
    const next = steps.findIndex(step => milestoneRank(step) > appearanceMilestoneRank);
    return next < 0 ? steps.length : next;
  }
  const roles = ['original', 'custom', 'legacy'];
  const keys = steps => steps.map(step => typeof step === 'string' ? step : step?.key);
  const sameKeys = (a, b) => a.length === b.length && a.every((key, index) => key === b[index]);
  const role = step => builtins.includes(step?.key) ? 'original' : roles.includes(step?.orderRole) ? step.orderRole : 'legacy';
  const canMove = step => !!step && role(step) === 'custom';
  const canRemove = step => !!step && step.orderRole !== 'original';

  function markOriginal(steps) {
    for (const step of steps) step.orderRole = 'original';
    return steps;
  }

  function referenceOrder(topic, key) {
    const histories = [...(topic.orderHistory || []), ...(topic.scheduleHistory || [])]
      .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
    for (const history of histories) {
      for (const snapshot of [history.after, history.before]) {
        if (Array.isArray(snapshot) && keys(snapshot).includes(key)) return keys(snapshot);
      }
    }
    return builtins;
  }

  function placement(steps, key, reference = builtins) {
    const current = keys(steps), preferred = keys(reference);
    const position = preferred.indexOf(key);
    if (position < 0) return { beforeKey: null, ambiguous: current.length > 0 };
    const predecessor = preferred.slice(0, position).reverse().find(item => current.includes(item));
    const successor = preferred.slice(position + 1).find(item => current.includes(item));
    const earliest = predecessor ? current.indexOf(predecessor) + 1 : 0;
    const latest = successor ? current.indexOf(successor) : current.length;
    return { beforeKey: current[successor || !predecessor ? latest : earliest] ?? null, ambiguous: earliest !== latest };
  }

  function insertStep(steps, step, reference = builtins, beforeKey = placement(steps, step.key, reference).beforeKey) {
    if (steps.some(item => item.key === step.key)) return false;
    const index = beforeKey === null ? steps.length : steps.findIndex(item => item.key === beforeKey);
    if (index < 0) return false;
    steps.splice(index, 0, step);
    return true;
  }

  function moveStep(steps, key, beforeKey) {
    const from = steps.findIndex(step => step.key === key);
    if (!canMove(steps[from]) || beforeKey === key) return false;
    const target = beforeKey === null ? steps.length : steps.findIndex(step => step.key === beforeKey);
    if (target < 0 || target === from + 1) return false;
    const [step] = steps.splice(from, 1);
    steps.splice(target - (target > from ? 1 : 0), 0, step);
    return true;
  }

  function placeManagedMilestones(steps, managedKeys) {
    const managed = [], kept = [];
    for (const step of steps) {
      const rank = milestoneRank(step);
      if (managedKeys.has(step.key) && !fixedMilestones.has(step.key) && rank !== undefined) managed.push({ step, rank });
      else kept.push(step);
    }
    managed.sort((a, b) => a.rank - b.rank);
    for (const { step, rank } of managed) {
      const index = kept.findIndex(candidate => builtins.includes(candidate.key) && milestoneRank(candidate) > rank);
      kept.splice(index === -1 ? kept.length : index, 0, step);
    }
    return kept;
  }

  // Old clients still save ordinary fields and dates, but must refresh to change structure.
  // New clients may classify only an ambiguous (non-built-in) historical node.
  function checkedSteps(before, after, { modern = true, allowRemoval = false, repositioned = new Set() } = {}) {
    if (!Array.isArray(after) || after.some(step => typeof step?.key !== 'string' || !/^[a-z0-9_-]{1,220}$/i.test(step.key)) ||
        new Set(keys(after)).size !== after.length) return { error: 'invalid', message: '节点标识无效或重复' };
    if (before && !modern && !sameKeys(keys(before), keys(after))) return { error: 'refresh', message: '项目节点已启用新版排序。请保留本机草稿，刷新页面后再修改节点结构。' };
    const prior = new Map((before || []).map(step => [step.key, step]));
    const next = [];
    for (const step of after) {
      const previous = prior.get(step.key);
      const proposed = step.orderRole;
      if (proposed !== undefined && (!roles.includes(proposed) || (builtins.includes(step.key) && proposed !== 'original')))
        return { error: 'invalid', message: '节点来源无效' };
      const classify = !!previous && modern && role(previous) === 'legacy' && proposed === 'custom';
      if (previous && modern && proposed !== undefined && !classify && proposed !== role(previous))
        return { error: 'invalid', message: '已确定的节点来源不能变更' };
      const preserved = previous ? (classify ? 'custom' : previous.orderRole) : proposed;
      const result = { ...step };
      if (preserved === undefined) delete result.orderRole;
      else result.orderRole = preserved;
      next.push(result);
    }
    const nextByKey = new Map(next.map(step => [step.key, step]));
    if (!allowRemoval && [...prior.values()].some(step => !canRemove(step) && !nextByKey.has(step.key)))
      return { error: 'invalid', message: '原始节点不能删除，可以标记为不适用' };
    const stillLocked = key => prior.has(key) && nextByKey.has(key) && !canMove(prior.get(key)) && !canMove(nextByKey.get(key)) &&
      (fixedMilestones.has(key) || !repositioned.has(key));
    if (before && !sameKeys(keys(before).filter(stillLocked), keys(next).filter(stillLocked)))
      return { error: 'invalid', message: '原始节点的相对顺序不能变更' };
    return { steps: next };
  }

  function orderChanged(before, after) {
    const a = keys(before), b = keys(after);
    const left = new Set(a), right = new Set(b);
    return !sameKeys(a.filter(key => right.has(key)), b.filter(key => left.has(key)));
  }

  return { keys, sameKeys, role, canMove, canRemove, markOriginal, referenceOrder, placement, insertStep, moveStep,
    checkedSteps, orderChanged, milestoneRank, appearanceMilestoneRank, appearanceInsertionIndex, placeManagedMilestones };
});

'use strict';

const { isDeepStrictEqual } = require('node:util');
const Schedule = require('./schedule');
const NodeOrder = require('./node-order');
const Workflow = require('./workflow');

const recordId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value);
const sourceParts = ['baseId', 'projectTableId', 'sceneTableId'];
const identity = source => Object.fromEntries(sourceParts.map(key => [key, source[key]]));
const sameSource = (first, second) => !!first && !!second && sourceParts.every(key => first[key] === second[key]);
const isPrivate = topic => Workflow.privateProject(topic);
const sceneKey = id => 'fg_scene_' + id;
const managedMilestoneKeys = topic => new Set([
  ...(topic.feishuGantt?.stageKeys || []), ...(topic.feishuGantt?.sceneIds || []).map(sceneKey)
]);
const dateRange = ({ start, end }) => Schedule.validDate(start) && Schedule.validDate(end) && start <= end;
const safeText = (value, max = 300) => typeof value === 'string' && value.length <= max;
const travelKeys = new Set(['fg_stage_outbound', 'fg_stage_return', 'fg_stage_end']);
// Feishu removed these node types; imports that still carry them must be dropped.
const retiredStageKeys = new Set(['fg_stage_cooking', 'fg_stage_scout_list']);
const isImportedShoot = key => key === 'fg_legacy_shoot' || key.startsWith('fg_scene_');
const genericSceneTitle = /^(?:补充)?拍摄(?:\s+\d{4}-\d{2}-\d{2}(?:\s*(?:至|~|～|—)\s*\d{4}-\d{2}-\d{2})?)?$/u;
const sceneTitle = name => genericSceneTitle.test(name.trim()) ? '拍摄' : name;
const dateOnly = ({ start, end }) => ({ start, end });

function metadataValid(value) {
  return !!value && typeof value === 'object' && recordId(value.recordId) &&
    sourceParts.every(key => recordId(value.source?.[key])) && safeText(value.location, 2000) &&
    typeof value.hasUsedScenes === 'boolean' && Array.isArray(value.sceneIds) &&
    value.sceneIds.every(recordId) && new Set(value.sceneIds).size === value.sceneIds.length &&
    Array.isArray(value.stageKeys) && value.stageKeys.every(key => recordId(key) && /^(?:fg_stage_|fg_legacy_shoot|outline$|script$|acopy$|bcopy$)/.test(key)) &&
    (value.primaryShoot === undefined || (recordId(value.primaryShoot?.key) && isImportedShoot(value.primaryShoot.key) &&
      (value.primaryShoot.applied === null || (value.primaryShoot.applied && dateRange(value.primaryShoot.applied))) &&
      (value.primaryShoot.previous === null || (value.primaryShoot.previous && dateRange(value.primaryShoot.previous))))) &&
    value.people && typeof value.people === 'object' && !Array.isArray(value.people) &&
    Object.entries(value.people).every(([role, names]) => safeText(role, 80) && Array.isArray(names) &&
      names.every(name => safeText(name) && name.trim())) &&
    (value.appearance === null || (value.appearance && dateRange(value.appearance) &&
      Date.parse(value.appearance.end) - Date.parse(value.appearance.start) <= 3_660 * 86_400_000));
  if (value.publishManaged !== undefined && typeof value.publishManaged !== 'boolean') return false;
  return true;
}

const standardStageKeys = { outline: 'outline', script: 'script', aco: 'acopy', acopy: 'acopy', bco: 'bcopy', bcopy: 'bcopy' };

function stageKey(key) {
  if (key === 'shoot') return 'fg_legacy_shoot';
  return Object.hasOwn(standardStageKeys, key) ? standardStageKeys[key] : 'fg_stage_' + key;
}

function updateStep(steps, key, name, range, color, rename = false, location = '') {
  let step = steps.find(item => item.key === key);
  if (!step) {
    step = { key, name, color, done: false };
    if (NodeOrder.role(step) === 'original') NodeOrder.insertStep(steps, step);
    else {
      const publish = steps.findIndex(item => item.key === 'publish');
      steps.splice(publish < 0 ? steps.length : publish, 0, step);
    }
  }
  if (rename) step.name = name;
  if (location) step.feishuLocation = location;
  else delete step.feishuLocation;
  const planned = Schedule.ranges(step.skipped ? { ...step, skipped: false } : step);
  if (!isDeepStrictEqual(planned, range ? [range] : [])) Schedule.setPlannedRanges(step, range ? [range] : []);
  return step;
}

function consolidatePrimaryShoot(topic, steps, existing, retainedScenes) {
  const local = steps.find(step => step.key === 'shoot');
  if (!local) return;
  const binding = existing?.feishuGantt;
  const prior = binding?.primaryShoot;
  // A missing scene whose deletion could not be verified must keep its last known dates.
  if (prior && retainedScenes.some(id => sceneKey(id) === prior.key)) return prior;
  const imported = steps.filter(step => isImportedShoot(step.key) && Schedule.ranges(step).length);
  const localRanges = Schedule.ranges(local);
  const previousDates = localRanges[0] ? dateOnly(localRanges[0]) : null;
  const priorUnchanged = prior && isDeepStrictEqual(previousDates, prior.applied) && localRanges.length === 1;
  const hasST = (Array.isArray(topic.canboxImport?.syncNotices) ? topic.canboxImport.syncNotices : [])
    .some(notice => (notice?.stepKey || 'shoot') === 'shoot' &&
      Schedule.validDate(notice?.date) && Schedule.confirmedNotice(notice));
  // The scene table is the single source for shooting dates. Use the generic scene
  // as the main shoot; with several generic scenes prefer the one that already
  // matches Pocket's shoot range so the remaining segments stay separate.
  const generic = imported.filter(step => step.key.startsWith('fg_scene_') && step.name === '拍摄');
  const source = generic.length === 1 ? generic[0]
    : generic.length > 1 && localRanges.length === 1
      ? generic.find(step => isDeepStrictEqual(dateOnly(Schedule.ranges(step)[0]), previousDates))
      : null;
  if (!source || local.skipped || local.exception || localRanges.length > 1 || localRanges.some(range => range.label)) {
    if (!source && priorUnchanged && !hasST && !local.done && !local.skipped && !local.exception) {
      Schedule.setRanges(local, prior.previous ? [prior.previous] : []);
    }
    return;
  }
  const applied = dateOnly(Schedule.ranges(source)[0]);
  steps.splice(steps.indexOf(source), 1);
  if (local.name !== source.name) local.name = source.name;
  if (!isDeepStrictEqual(previousDates, applied)) Schedule.setRanges(local, [applied]);
  return { key: source.key, applied, previous: prior ? prior.previous : previousDates };
}

function mergeProject(existing, project, source, id, removableScenes) {
  const prior = existing?.feishuGantt;
  const next = existing ? structuredClone(existing) : {
    id, category: '内容', platforms: [], formats: [], notes: {}, preparationTasks: [],
    productionSteps: [], progressionMode: 'manual', timeZone: 'Asia/Shanghai',
    projectStatus: 'normal', createdAt: new Date().toISOString()
  };
  const incomingScenes = new Set(project.scenes.map(scene => scene.recordId));
  const retainedScenes = (prior?.sceneIds || []).filter(id => !incomingScenes.has(id) && !removableScenes.has(id));
  const removedKeys = new Set((prior?.sceneIds || []).filter(id => !incomingScenes.has(id) && removableScenes.has(id)).map(sceneKey));
  const managedStages = new Set((prior?.stageKeys || []).filter(key => !travelKeys.has(key) && !retiredStageKeys.has(key)));
  const hasUsedScenes = !!(prior?.hasUsedScenes || project.scenes.length || project.linkedSceneIds?.length);
  const steps = next.productionSteps = (next.productionSteps || []).filter(step =>
    !removedKeys.has(step.key) && !travelKeys.has(step.key) && !retiredStageKeys.has(step.key));
  const activeStages = new Set();
  next.title = project.title;
  for (const stage of project.stages) {
    if (stage.key === 'shoot' && hasUsedScenes) continue;
    const key = stageKey(stage.key);
    if (travelKeys.has(key)) continue;
    activeStages.add(key);
    managedStages.add(key);
    updateStep(steps, key, stage.name, { start: stage.start, end: stage.end }, '#E7CB76');
  }
  for (const key of managedStages) {
    if (activeStages.has(key)) continue;
    const step = steps.find(item => item.key === key);
    if (step && key === 'fg_legacy_shoot' && hasUsedScenes) {
      steps.splice(steps.indexOf(step), 1);
      managedStages.delete(key);
    } else if (step) updateStep(steps, key, step.name, null, step.color);
  }
  for (const scene of project.scenes) {
    updateStep(steps, sceneKey(scene.recordId), sceneTitle(scene.name || '拍摄场次'),
      { start: scene.start, end: scene.end }, '#A5C7DC', true, scene.location);
  }
  // A project without any scene rows can still have a shooting range in the
  // master table's 拍摄开始/拍摄结束 fields. Use that only as a fallback; when
  // scenes exist they stay authoritative and the old fields are ignored.
  let primaryShoot;
  if (project.shootFallback && !project.scenes.length && !project.linkedSceneIds?.length) {
    updateStep(steps, 'shoot', '拍摄', project.shootFallback, '#A5C8E1');
  } else {
    primaryShoot = consolidatePrimaryShoot(next, steps, existing, retainedScenes);
  }
  // The publish node follows Feishu only once Feishu has provided a date. A first
  // binding keeps a manual publish date the record does not provide.
  const publishManaged = project.publishDate ? true : prior ? prior.publishManaged !== false : false;
  if (project.publishDate || (publishManaged && steps.some(step => step.key === 'publish'))) {
    updateStep(steps, 'publish', '发布', project.publishDate
      ? { start: project.publishDate, end: project.publishDate } : null, '#B37D56');
    Schedule.syncPublish(next);
  }
  // A new project publishes its schedule; an existing one keeps the scope the workbench chose.
  next.privateProject = existing ? isPrivate(existing) : false;
  next.feishuGantt = {
    source: identity(source), recordId: project.recordId, location: project.location,
    people: project.people, appearance: project.appearance, hasUsedScenes,
    sceneIds: [...incomingScenes, ...retainedScenes].sort(), stageKeys: [...managedStages].sort(),
    publishManaged,
    ...(primaryShoot ? { primaryShoot } : {})
  };
  if (!metadataValid(next.feishuGantt)) throw Object.assign(new Error('飞书项目映射后包含无效字段'), { status: 422 });
  next.productionSteps = NodeOrder.placeManagedMilestones(steps, managedMilestoneKeys(next));
  return next;
}

// Manual shoot-like steps the scene table did not create. The sync leaves them
// alone (they may hold user data) but reports them so two schedules are never
// kept around silently.
const shootNamePattern = /拍摄|外景|内景/u;
function unmanagedShootSteps(topic) {
  const gantt = topic?.feishuGantt;
  if (!gantt?.hasUsedScenes) return [];
  const sceneKeys = new Set((gantt.sceneIds || []).map(sceneKey));
  return (topic.productionSteps || []).filter(step => step.key !== 'shoot' && !sceneKeys.has(step.key) &&
    Schedule.ranges(step).length && shootNamePattern.test(String(step.name || '')));
}

module.exports = { recordId, identity, sameSource, isPrivate, metadataValid, mergeProject, managedMilestoneKeys, unmanagedShootSteps };

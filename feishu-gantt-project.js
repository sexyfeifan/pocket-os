'use strict';

const { isDeepStrictEqual } = require('node:util');
const Schedule = require('./schedule');

const recordId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,180}$/.test(value);
const sourceParts = ['baseId', 'projectTableId', 'sceneTableId'];
const identity = source => Object.fromEntries(sourceParts.map(key => [key, source[key]]));
const sameSource = (first, second) => !!first && !!second && sourceParts.every(key => first[key] === second[key]);
const isPrivate = topic => topic.privateProject === true || Object.hasOwn(topic, 'feishuGantt');
const sceneKey = id => 'fg_scene_' + id;
const dateRange = ({ start, end }) => Schedule.validDate(start) && Schedule.validDate(end) && start <= end;
const safeText = (value, max = 300) => typeof value === 'string' && value.length <= max;

function metadataValid(value) {
  return !!value && typeof value === 'object' && recordId(value.recordId) &&
    sourceParts.every(key => recordId(value.source?.[key])) && safeText(value.location, 2000) &&
    typeof value.hasUsedScenes === 'boolean' && Array.isArray(value.sceneIds) &&
    value.sceneIds.every(recordId) && new Set(value.sceneIds).size === value.sceneIds.length &&
    Array.isArray(value.stageKeys) && value.stageKeys.every(key => recordId(key) && /^(?:fg_stage_|fg_legacy_shoot|outline$|script$|acopy$|bcopy$)/.test(key)) &&
    value.people && typeof value.people === 'object' && !Array.isArray(value.people) &&
    Object.entries(value.people).every(([role, names]) => safeText(role, 80) && Array.isArray(names) &&
      names.every(name => safeText(name) && name.trim())) &&
    (value.appearance === null || (value.appearance && dateRange(value.appearance) &&
      Date.parse(value.appearance.end) - Date.parse(value.appearance.start) <= 3_660 * 86_400_000));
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
    const publish = steps.findIndex(item => item.key === 'publish');
    steps.splice(publish < 0 ? steps.length : publish, 0, step);
  }
  if (rename) step.name = name;
  if (location) step.feishuLocation = location;
  else delete step.feishuLocation;
  const planned = Schedule.ranges(step.skipped ? { ...step, skipped: false } : step);
  if (!isDeepStrictEqual(planned, range ? [range] : [])) Schedule.setPlannedRanges(step, range ? [range] : []);
  return step;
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
  const managedStages = new Set(prior?.stageKeys || []);
  const hasUsedScenes = !!(prior?.hasUsedScenes || project.scenes.length || project.linkedSceneIds?.length);
  const steps = next.productionSteps = (next.productionSteps || []).filter(step => !removedKeys.has(step.key));
  const activeStages = new Set();
  next.title = project.title;
  for (const stage of project.stages) {
    if (stage.key === 'shoot' && hasUsedScenes) continue;
    const key = stageKey(stage.key);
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
    updateStep(steps, sceneKey(scene.recordId), scene.name || '拍摄场次',
      { start: scene.start, end: scene.end }, '#A5C7DC', true, scene.location);
  }
  if (project.publishDate || steps.some(step => step.key === 'publish')) {
    updateStep(steps, 'publish', '发布', project.publishDate
      ? { start: project.publishDate, end: project.publishDate } : null, '#B37D56');
    Schedule.syncPublish(next);
  }
  next.privateProject = true;
  next.feishuGantt = {
    source: identity(source), recordId: project.recordId, location: project.location,
    people: project.people, appearance: project.appearance, hasUsedScenes,
    sceneIds: [...incomingScenes, ...retainedScenes].sort(), stageKeys: [...managedStages].sort()
  };
  if (!metadataValid(next.feishuGantt)) throw Object.assign(new Error('飞书项目映射后包含无效字段'), { status: 422 });
  return next;
}

module.exports = { recordId, identity, sameSource, isPrivate, metadataValid, mergeProject };

'use strict';

const Schedule = require('./schedule');

const REVIEW_GROUP_GAP = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

function codeKey(value) {
  return String(value || '').normalize('NFKC').trim().toUpperCase();
}

function textKey(value) {
  return String(value || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}]+/gu, '');
}

function locationKey(value) {
  const key = textKey(value);
  return ['待定', '未定', '暂定', '待确认', '暂无', '未填写', '未知'].includes(key) ? '' : key;
}

function adjacentPairs(characters) {
  return new Set(characters.slice(1).map((character, index) => characters[index] + character));
}

function titleSimilarity(first, second) {
  const firstCharacters = [...first];
  const secondCharacters = [...second];
  const shorter = Math.min(firstCharacters.length, secondCharacters.length);
  if (shorter < 4) return 0;

  const firstPairs = adjacentPairs(firstCharacters);
  const secondPairs = adjacentPairs(secondCharacters);
  const common = [...firstPairs].filter(pair => secondPairs.has(pair)).length;
  const sharedPairs = common >= 2 ? (2 * common) / (firstPairs.size + secondPairs.size) : 0;
  const containment = first.includes(second) || second.includes(first)
    ? shorter / Math.max(firstCharacters.length, secondCharacters.length) : 0;
  return Math.max(sharedPairs, containment);
}

function unavailableWarning(notice) {
  if (notice.status === 'missing') return '未找到原通告';
  if (notice.status === 'cancelled') return '通告已取消';
  return notice.unavailableReason || (notice.selectable ? '' : '通告尚未确认');
}

function recommendNotices({ topic, source, notices, bindings }) {
  const oldImport = topic.canboxImport;
  const imported = !oldImport?.sourceUrl || oldImport.sourceUrl === source ? oldImport : undefined;
  const projectCode = codeKey(topic.projectCode) || codeKey(imported?.advertiserNo);
  const projectTitle = textKey(topic.title);
  const shoot = topic.productionSteps?.find(step => step.key === 'shoot');
  const ranges = Schedule.ranges(shoot);
  const knownById = new Map(bindings.map(binding => [binding.id, binding]));
  const locations = new Set([topic.location,
    ...String(imported?.location || '').split(/\s+\/\s+/),
    ...bindings.map(binding => binding.location)].map(locationKey).filter(Boolean));
  const candidates = notices.map(notice => {
    const code = codeKey(notice.projectCode);
    const title = notice.label === '未命名通告' ? '' : textKey(notice.label);
    const location = locationKey(notice.location);
    const bound = notice.match === 'bound' || knownById.has(notice.id);
    const previousDate = knownById.get(notice.id)?.date;
    const sameCode = Boolean(projectCode && code === projectCode);
    const conflictingCode = Boolean(projectCode && code && code !== projectCode);
    const sameTitle = Boolean(projectTitle && title === projectTitle);
    const overlaps = ranges.some(range => notice.date >= range.start && notice.date <= range.end);
    const sameLocation = locations.has(location);
    const conflictingLocation = Boolean(location && locations.size && !sameLocation);
    const similarity = sameTitle ? 0 : titleSimilarity(projectTitle, title);
    const similar = similarity >= 0.8 || (similarity >= 0.6 && (overlaps || sameLocation));
    let rank = 0;
    if (bound) rank = 5;
    else if (sameCode) rank = 4;
    else if (sameTitle) rank = conflictingCode ? 1 : 3;
    else if (similar && !conflictingCode) rank = 2;
    return { notice, code, title, location, bound, previousDate, sameCode, conflictingCode, sameTitle,
      overlaps, sameLocation, conflictingLocation, similar, rank };
  });

  // A project number in ST is shared by daily notices, and can also be reused under different names.
  const titlesWithSameCode = new Set(candidates.filter(candidate => candidate.sameCode).map(candidate => candidate.title));
  const groups = [];
  const codeGroups = new Map();
  const latestReviewGroups = new Map();
  const annotated = candidates.map(candidate => {
    const { notice, code, title, location, bound, previousDate, sameCode, conflictingCode, sameTitle,
      overlaps, sameLocation, conflictingLocation, similar, rank } = candidate;
    const multipleTitles = sameCode && titlesWithSameCode.size > 1;
    const moved = bound && previousDate && notice.date !== previousDate && notice.status !== 'missing';
    const reasons = [bound && '本项目已绑定', sameCode && '项目号一致', sameTitle && '项目名称一致',
      similar && '项目名称相近', overlaps && '与已排拍摄日期重合', sameLocation && '地点一致'].filter(Boolean);
    const warnings = [moved && `通告已从 ${previousDate} 改期至 ${notice.date}`,
      conflictingCode && (bound || sameTitle || similar) && '项目号不同',
      conflictingLocation && (rank || sameTitle || similar) && '地点与原安排不同',
      multipleTitles && '同一项目号出现多个通告名称', rank && unavailableWarning(notice)].filter(Boolean);

    if (rank) {
      const hasGroupCode = sameCode && Boolean(title);
      const canGroupForReview = !bound && Boolean(title && location);
      const key = JSON.stringify(hasGroupCode ? [code, title] : [code, title, location]);
      let group = hasGroupCode ? codeGroups.get(key) : canGroupForReview ? latestReviewGroups.get(key) : undefined;
      if (!group || (!hasGroupCode && Date.parse(notice.date) - Date.parse(group.lastDate) > REVIEW_GROUP_GAP * DAY_MS)) {
        group = { label: notice.label, projectCode: notice.projectCode, noticeIds: [],
          reviewRequired: !hasGroupCode || multipleTitles, score: 0, lastDate: '' };
        groups.push(group);
        if (hasGroupCode) codeGroups.set(key, group);
        else if (canGroupForReview) latestReviewGroups.set(key, group);
      }
      group.noticeIds.push(notice.id);
      if (conflictingLocation) group.reviewRequired = true;
      group.score = Math.max(group.score, rank * 10 + Number(overlaps) * 2 + Number(sameLocation));
      group.lastDate = notice.date;
    }
    return { ...notice, matchReasons: reasons, matchWarnings: warnings };
  });

  groups.sort((first, second) => second.score - first.score);
  return { notices: annotated, recommendations: groups.map(({ score, lastDate, ...summary }) => summary) };
}

module.exports = { recommendNotices };

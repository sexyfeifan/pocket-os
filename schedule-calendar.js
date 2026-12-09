// Build week and month PNGs from calendar dates and events, independently of the screen layout.
(function (root, factory) {
  if (typeof module === 'object' && module.exports)
    module.exports = factory(require('./schedule'), require('./timeline'), require('./schedule-image'));
  else root.PocketScheduleCalendar = factory(root.PocketSchedule, root.PocketTimeline, root.PocketScheduleImage);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Schedule, Timeline, ScheduleImage) {
  'use strict';

  const daysPerWeek = 7;
  const minimumDay = Timeline.number('0001-01-01');
  const maximumDay = Timeline.number('9999-12-31');
  const dayWidth = 196;
  const gridWidth = daysPerWeek * dayWidth;
  const margin = 24;
  const titleSpace = 99;
  const sectionGap = 17;
  const sectionTitleHeight = 31;
  const weekdaysHeight = 32;
  const dayHeaderHeight = 28;
  const minWeekHeight = 74;
  const lineHeight = 16;
  const eventGap = 4;
  const pageHeightLimit = 2420;
  const maxWeekHeight = pageHeightLimit - sectionTitleHeight - weekdaysHeight;
  const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const appearanceColor = '#BB3535';
  const todayColor = '#C89169';

  function monday(day) {
    return day - ((day + 3) % daysPerWeek + daysPerWeek) % daysPerWeek;
  }

  function periodBounds(value, mode = 'month') {
    if (!Schedule.validDate(value)) return null;
    if (mode === 'week') {
      const first = monday(Timeline.number(value));
      return { start: Timeline.date(first), end: Timeline.date(first + 6) };
    }
    const start = value.slice(0, 8) + '01';
    const date = new Date(start + 'T00:00:00Z');
    date.setUTCMonth(date.getUTCMonth() + 1);
    date.setUTCDate(0);
    return { start, end: date.toISOString().slice(0, 10) };
  }

  function cardParts(ctx, title, detail, width, color, helpers, titleFont = helpers.fonts.label) {
    const { wrap, fonts } = helpers;
    const lines = wrap(ctx, title, width - 18, titleFont);
    const detailLines = detail ? wrap(ctx, detail, width - 18, fonts.small) : [];
    const titleLineHeight = titleFont === fonts.title ? 31 : lineHeight;
    const parts = [];
    let titleIndex = 0, detailIndex = 0;
    do {
      const titles = lines.slice(titleIndex, titleIndex + 30);
      titleIndex += titles.length;
      const details = titleIndex >= lines.length ? detailLines.slice(detailIndex, detailIndex + 30) : [];
      detailIndex += details.length;
      const height = titles.length * titleLineHeight + details.length * lineHeight + 12;
      parts.push({ titles, details, color, height, titleFont, titleLineHeight });
    } while (titleIndex < lines.length || detailIndex < detailLines.length);
    return parts;
  }

  function summarySections(ctx, topic, summary, helpers) {
    const { colors, fonts } = helpers;
    const badgeWidth = helpers.projectWidth;
    const section = (title, items) => ({ title, rows: items.map(item => ({ item, height: item.height + eventGap })) });
    const name = topic.title || '未命名项目';
    const metadata = [
      ['发布平台', topic.platforms?.join('、') || '未设置'],
      ['横竖屏', topic.formats?.join('、') || '未设置']
    ].map(([label, value]) => `${label}  ${value}`).join('\n');
    const identity = cardParts(ctx, name, metadata, gridWidth - 14 - badgeWidth, colors.project, helpers, fonts.title);
    const publishDate = Schedule.formatPublishDate(topic.publishDate);
    identity[0].publishDate = publishDate;
    identity[0].height = Math.max(identity[0].height, (publishDate ? helpers.publishBadgeHeight : helpers.pendingBadgeHeight) + 12);
    const sections = [section('项目信息', identity)];
    const formatRole = ({ role, label, people }) => `${label || role}  ${people.join('、')}`;
    const compactCard = (title, detail) => cardParts(ctx, title, detail, gridWidth - 14, colors.alternate, helpers);
    const team = (summary.personnel?.team || []).filter(row => row.people?.length);
    if (team.length) sections.push(section('项目班底', compactCard('岗位与人员', team.map(formatRole).join('\n'))));
    const days = (summary.personnel?.days || []).flatMap(({ date, roles }) => {
      const details = roles.filter(row => row.people?.length).map(formatRole);
      return details.length ? compactCard(date, details.join('\n')) : [];
    });
    if (days.length) sections.push(section('按日期安排的人员', days));
    const nodes = (summary.keyNodes || []).flatMap(node => compactCard(node.name, [node.dates, node.status].filter(Boolean).join(' · ')));
    if (nodes.length) sections.push(section('关键节点', nodes));
    return sections;
  }

  function drawLegend(ctx, helpers) {
    const { fill, rounded, text, fonts, colors } = helpers;
    rounded(ctx, appearanceColor, margin, 77, 8, 8, 4);
    text(ctx, '老刀出镜', margin + 14, 74, fonts.small, colors.muted);
    fill(ctx, todayColor, margin + 82, 80, 11, 2);
    text(ctx, '今天', margin + 99, 74, fonts.small, colors.muted);
  }

  function eventColor(value, note, colors) {
    const color = /^#[0-9a-f]{6}$/i.test(value) ? value : note ? colors.note : colors.fallback;
    const tint = [1, 3, 5].map(index => Math.round(0.23 * parseInt(color.slice(index, index + 2), 16) + 0.77 * 255));
    return 'rgb(' + tint.join(',') + ')';
  }

  function splitWeek(cells) {
    const rows = [];
    const positions = Array(cells.length).fill(0);
    do {
      let height = minWeekHeight;
      const visibleCells = cells.map((cell, index) => {
        const items = [];
        let occupied = dayHeaderHeight + 8;
        while (positions[index] < cell.items.length) {
          const item = cell.items[positions[index]];
          if (items.length && occupied + item.height + eventGap > maxWeekHeight) break;
          items.push(item);
          occupied += item.height + eventGap;
          positions[index]++;
        }
        height = Math.max(height, occupied);
        return { ...cell, items };
      });
      rows.push({ cells: visibleCells, height, continued: rows.length > 0 });
    } while (cells.some((cell, index) => positions[index] < cell.items.length));
    return rows;
  }

  function calendarSections(ctx, start, end, mode, topics, events, helpers, summary) {
    const firstDay = Timeline.number(start), lastDay = Timeline.number(end);
    const byId = new Map(topics.map(topic => [topic.id, topic]));
    const scheduled = [];
    const undated = [];
    for (const event of events) {
      const topic = byId.get(event.topicId);
      if (!topic) continue;
      const name = (summary ? '' : topic.title + ' · ') + (event.note ? '备注 · ' : '') + (event.name || '制作节点');
      const { colors } = helpers;
      if (event.undated) {
        undated.push(...cardParts(ctx, name, helpers.eventDetails(event), gridWidth - 14, colors.alternate, helpers));
        continue;
      }
      if (!Schedule.validDate(event.start) || !Schedule.validDate(event.end) || event.start > event.end || event.start > end || event.end < start) continue;
      const status = [event.original ? '原计划' : '', event.statusLabel].filter(Boolean).join(' · ');
      const items = cardParts(ctx, name, status, dayWidth - 14, eventColor(event.color, event.note, colors), helpers);
      scheduled.push({ from: Timeline.number(event.start), to: Timeline.number(event.end), items });
    }
    scheduled.sort((a, b) => a.from - b.from);
    let active = [], position = 0;
    const sections = [];
    for (let day = firstDay; day <= lastDay;) {
      const period = periodBounds(Timeline.date(day), mode);
      const first = Math.max(firstDay, Timeline.number(period.start));
      const last = Math.min(lastDay, Timeline.number(period.end));
      const rows = [];
      for (let week = monday(first); week <= last; week += daysPerWeek) {
        const cells = weekdays.map((_, column) => {
          const date = week + column;
          if (date < minimumDay || date > maximumDay || date < first || date > last) return { date: '', items: [] };
          active = active.filter(event => event.to >= date);
          while (scheduled[position]?.from <= date) {
            if (scheduled[position].to >= date) active.push(scheduled[position]);
            position++;
          }
          return { date: Timeline.date(date), items: active.flatMap(event => event.items) };
        });
        rows.push(...splitWeek(cells));
      }
      const title = mode === 'week'
        ? period.start + ' 至 ' + period.end
        : period.start.slice(0, 4) + ' 年 ' + Number(period.start.slice(5, 7)) + ' 月';
      sections.push({ title, rows, weekdays: true });
      day = last + 1;
    }
    if (undated.length) sections.push({ title: '未排期节点', rows: undated.map(item => ({ item, height: item.height + eventGap })), weekdays: false });
    return sections;
  }

  function paginate(sections) {
    const pages = [];
    let blocks = [], height = 0;
    function flush() {
      if (blocks.length) pages.push({ blocks, height });
      blocks = [];
      height = 0;
    }
    for (const section of sections) {
      const heading = sectionTitleHeight + (section.weekdays ? weekdaysHeight : 0);
      const sectionHeight = heading + section.rows.reduce((sum, row) => sum + row.height, 0);
      if (blocks.length && height + sectionGap + sectionHeight > pageHeightLimit) flush();
      let block;
      for (const row of section.rows) {
        if (block && height + row.height > pageHeightLimit) {
          flush();
          block = null;
        }
        if (!block) {
          const top = height + (blocks.length ? sectionGap : 0);
          block = { title: section.title, weekdays: section.weekdays, rows: [], top };
          blocks.push(block);
          height = top + heading;
        }
        block.rows.push(row);
        height += row.height;
      }
    }
    flush();
    return pages;
  }

  function drawCard(ctx, card, left, top, width, helpers) {
    const { rounded, drawLines, fonts, colors } = helpers;
    rounded(ctx, card.color, left, top, width, card.height, 5);
    drawLines(ctx, card.titles, left + 8, top + 6, card.titleFont, colors.ink, card.titleLineHeight);
    drawLines(ctx, card.details, left + 8, top + 6 + card.titles.length * card.titleLineHeight, fonts.small, colors.muted, lineHeight);
    if (card.publishDate !== undefined) helpers.drawPublishBadge(ctx, card.publishDate, left + width - helpers.projectWidth, top + 6);
  }

  function drawPage(ctx, page, input, index, count, helpers) {
    const { fill, rounded, text, fonts, colors } = helpers;
    const { topics, start, end, mode, today, appearanceDates } = input;
    const title = input.title || `Pocket OS · ${appearanceDates ? '项目' : ''}${mode === 'week' ? '周历' : '月历'}`;
    text(ctx, title, margin, 16, fonts.title, colors.ink);
    const context = topics.length === 1 ? topics[0].title : topics.length + ' 个项目';
    const scope = start + (start === end ? '' : ' 至 ' + end) + ' · ' + context;
    const scopeLines = appearanceDates ? helpers.wrap(ctx, scope, gridWidth - (count > 1 ? 158 : 18), fonts.body) : [scope];
    text(ctx, scopeLines[0] + (scopeLines.length > 1 ? '…' : ''), margin, 53, fonts.body, colors.muted);
    if (count > 1) text(ctx, '第 ' + (index + 1) + ' / ' + count + ' 张', margin + gridWidth, 54, fonts.body, colors.muted, 'right');
    if (appearanceDates) drawLegend(ctx, helpers);

    for (const block of page.blocks) {
      let top = block.top + titleSpace;
      text(ctx, block.title, margin, top + 5, fonts.project, colors.ink);
      top += sectionTitleHeight;
      if (block.weekdays) {
        fill(ctx, colors.header, margin, top, gridWidth, weekdaysHeight);
        weekdays.forEach((label, column) => text(ctx, label, margin + (column + 0.5) * dayWidth, top + 8, fonts.label, colors.ink, 'center'));
        top += weekdaysHeight;
      }
      for (const row of block.rows) {
        if (row.item) drawCard(ctx, row.item, margin + 7, top, gridWidth - 14, helpers);
        else row.cells.forEach((cell, column) => {
          const x = margin + column * dayWidth;
          fill(ctx, cell.date ? (column >= 5 ? colors.alternate : colors.paper) : colors.weekend, x, top, dayWidth, row.height);
          fill(ctx, colors.line, x, top, 1, row.height);
          fill(ctx, colors.line, x, top + row.height - 1, dayWidth, 1);
          if (!cell.date) return;
          if (cell.date === today) fill(ctx, todayColor, x + 1, top, dayWidth - 1, 2);
          if (appearanceDates?.has(cell.date)) rounded(ctx, appearanceColor, x + dayWidth - 19, top + 8, 8, 8, 4);
          const dateText = cell.date.slice(5).replace('-', '/') + (row.continued ? ' · 续' : '');
          text(ctx, dateText, x + 9, top + 6, fonts.day, colors.ink);
          let cardTop = top + dayHeaderHeight;
          for (const item of cell.items) {
            drawCard(ctx, item, x + 7, cardTop, dayWidth - 14, helpers);
            cardTop += item.height + eventGap;
          }
        });
        top += row.height;
      }
    }
  }

  async function render(input) {
    const { start, end, topics = [], events = [], mode = 'month' } = input;
    if (!Schedule.validDate(start) || !Schedule.validDate(end) || start > end) throw new Error('请选择有效的日历日期范围。');
    if (!topics.length) throw new Error('当前筛选没有项目可以导出。');
    if (mode !== 'week' && mode !== 'month') throw new Error('请选择周历或月历。');
    const helpers = ScheduleImage.canvas;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('浏览器无法生成 PNG 图片。');
    try {
      const summary = topics.length === 1 ? input.summary : undefined;
      const calendar = calendarSections(ctx, start, end, mode, topics, events, helpers, summary);
      const sections = summary ? [...summarySections(ctx, topics[0], summary, helpers), ...calendar] : calendar;
      const pages = paginate(sections);
      const appearanceDates = summary ? new Set(summary.appearanceDates) : undefined;
      const blobs = [];
      for (const [index, page] of pages.entries()) {
        const width = gridWidth + margin * 2;
        const height = titleSpace + page.height + margin;
        const scale = Math.min(2, 8192 / Math.max(width, height), Math.sqrt(14_000_000 / (width * height)));
        canvas.width = Math.floor(width * scale);
        canvas.height = Math.floor(height * scale);
        ctx.scale(canvas.width / width, canvas.height / height);
        ctx.textBaseline = 'top';
        helpers.fill(ctx, helpers.colors.background, 0, 0, width, height);
        drawPage(ctx, page, { ...input, mode, appearanceDates }, index, pages.length, helpers);
        const blob = await new Promise((resolve, reject) => {
          canvas.toBlob(value => value?.size ? resolve(value) : reject(new Error('日历 PNG 生成失败，请重试。')), 'image/png');
        });
        blobs.push(blob);
      }
      return blobs;
    } finally {
      canvas.width = 1;
      canvas.height = 1;
    }
  }

  return { render, periodBounds };
});

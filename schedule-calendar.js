// Build week and month PNGs from calendar dates and events, independently of the screen layout.
(function (root, factory) {
  if (typeof module === 'object' && module.exports)
    module.exports = factory(require('./schedule'), require('./timeline'), require('./schedule-image'), require('./staff-display'));
  else root.PocketScheduleCalendar = factory(root.PocketSchedule, root.PocketTimeline, root.PocketScheduleImage, root.PocketStaffDisplay);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Schedule, Timeline, ScheduleImage, StaffDisplay) {
  'use strict';

  const daysPerWeek = 7;
  const minimumDay = Timeline.number('0001-01-01');
  const maximumDay = Timeline.number('9999-12-31');
  const margin = 24;
  const sectionGap = 17;
  const sectionTitleHeight = 31;
  const weekdaysHeight = 32;
  const eventGap = 4;
  const pageHeightLimit = 2420;
  const canvasSideLimit = 8192;
  const canvasPixelLimit = 14_000_000;
  const minProjectScale = 0.65;
  const projectCapacityError = '当前内容超出清晰的单张 PNG 容量，请缩短导出日期范围。';
  const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日'];
  const appearanceColor = '#BB3535';
  const todayColor = '#C89169';
  const boardLayout = { dayWidth: 196, titleSpace: 99, dayHeaderHeight: 28, minWeekHeight: 74, lineHeight: 16 };
  const projectLayout = { dayWidth: 126, titleSpace: 53, dayHeaderHeight: 28, minWeekHeight: 47, lineHeight: 19 };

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

  function cardParts(ctx, title, detail, width, color, helpers, lineHeight, titleFont = helpers.fonts.label) {
    const { wrap, fonts } = helpers;
    const lines = wrap(ctx, title, width - 18, titleFont);
    const detailLines = detail ? wrap(ctx, detail, width - 18, fonts.small) : [];
    const titleLineHeight = titleFont === fonts.title ? 36 : lineHeight;
    const parts = [];
    let titleIndex = 0, detailIndex = 0;
    do {
      const titles = lines.slice(titleIndex, titleIndex + 30);
      titleIndex += titles.length;
      const details = titleIndex >= lines.length ? detailLines.slice(detailIndex, detailIndex + 30) : [];
      detailIndex += details.length;
      const height = titles.length * titleLineHeight + details.length * lineHeight + 12;
      parts.push({ titles, details, color, height, titleFont, titleLineHeight, lineHeight });
    } while (titleIndex < lines.length || detailIndex < detailLines.length);
    return parts;
  }

  function projectIdentity(ctx, topic, helpers, gridWidth) {
    const { colors, fonts } = helpers;
    const metadata = `发布平台  ${topic.platforms?.join('、') || '未设置'}    ·    横竖屏  ${topic.formats?.join('、') || '未设置'}`;
    const items = cardParts(ctx, topic.title || '未命名项目', metadata, gridWidth - helpers.projectWidth - 20,
      colors.project, helpers, projectLayout.lineHeight, fonts.title);
    items[0].publishDate = Schedule.formatPublishDate(topic.publishDate);
    items[0].height = Math.max(items[0].height, helpers.publishBadgeHeight + 24);
    return { rows: items.map(item => ({ item, height: item.height, identity: true })) };
  }

  function tableRows(ctx, columns, values, helpers) {
    const { wrap, fonts } = helpers;
    const wrapped = values.map((value, index) => wrap(ctx, value || '—', columns[index] - 28, index === 0 ? fonts.label : fonts.body));
    const rows = [];
    const lines = Math.max(...wrapped.map(cell => cell.length));
    for (let offset = 0; offset < lines; offset += 24) {
      const cells = wrapped.map(cell => cell.slice(offset, offset + 24));
      rows.push({ cells, columns, height: 14 + Math.max(...cells.map(cell => cell.length)) * 21, table: true });
    }
    return rows;
  }

  function staffSections(ctx, roster, start, end, helpers, gridWidth) {
    const { wrap, fonts, colors } = helpers;
    const normalizedStaff = roles => StaffDisplay.rows({ team: (roles || []).map(row => ({ ...row, label: row.label || row.role })) });
    function individualStaff(roles) {
      const namesByRole = new Map();
      for (const { role, label, people } of roles || []) {
        const key = role || label;
        const names = namesByRole.get(key) || [];
        for (const name of people || []) if (typeof name === 'string' && name.trim()) names.push(name.trim());
        namesByRole.set(key, names);
      }
      return normalizedStaff(roles).flatMap(role => namesByRole.get(role.role).map(person => ({ ...role, people: [person] })));
    }
    function staffRows(staff) {
      const columns = 4;
      const width = gridWidth / columns;
      const cells = staff.map(({ label, people, color }) => ({
        label: wrap(ctx, label, width - 28, fonts.label),
        people: wrap(ctx, people.join('、'), width - 42, fonts.body), color
      }));
      const rows = [];
      for (let index = 0; index < cells.length; index += columns) {
        const group = cells.slice(index, index + columns);
        const lines = Math.max(...group.map(cell => cell.label.length + cell.people.length));
        for (let offset = 0; offset < lines; offset += 24) {
          const parts = group.map(cell => {
            const label = cell.label.slice(offset, offset + 24);
            const people = cell.people.slice(Math.max(0, offset - cell.label.length), Math.max(0, offset + 24 - cell.label.length));
            return { color: cell.color, label: people.length && !label.length ? cell.label : label, people };
          });
          rows.push({ staff: parts, width, color: colors.alternate,
            height: 16 + Math.max(...parts.map(cell => cell.label.length + cell.people.length)) * 19 });
        }
      }
      return rows;
    }
    function groupHeading(label) {
      const lines = wrap(ctx, label, gridWidth - 28, fonts.label);
      return { lines, height: 14 + lines.length * 19 };
    }
    const team = normalizedStaff(roster?.team);
    const sections = team.length ? [{ title: '项目班底', rows: staffRows(team) }] : [];
    const feishuTeam = normalizedStaff(roster?.feishuTeam);
    if (feishuTeam.length) sections.push({ title: '飞书项目人员', rows: staffRows(feishuTeam) });
    const firstShootDay = sections.length;
    const dates = new Map();
    for (const day of (roster?.days || []).filter(item => Schedule.validDate(item.date) && item.date >= start && item.date <= end)) {
      const groups = (day.groups || []).flatMap(group => {
        const staff = individualStaff(group.roles);
        return staff.length ? [{ label: group.label?.trim() || '拍摄组', staff }] : [];
      });
      if (!groups.length) {
        const staff = individualStaff(day.roles);
        if (staff.length) groups.push({ label: '当日名单', staff });
      }
      if (!groups.length) continue;
      const rows = dates.get(day.date) || [];
      for (const { label, staff } of groups) {
        const heading = groupHeading(label);
        const [first, ...remaining] = staffRows(staff);
        rows.push({ ...first, staffGroup: heading, height: first.height + heading.height }, ...remaining);
      }
      dates.set(day.date, rows);
    }
    for (const [date, rows] of [...dates].sort(([a], [b]) => a.localeCompare(b))) {
      sections.push({ title: date, secondary: true, rows });
    }
    if (dates.size) sections[firstShootDay].lead = '拍摄人员';
    return sections;
  }

  function drawLegend(ctx, helpers, x, y) {
    const { fill, rounded, text, fonts, colors } = helpers;
    rounded(ctx, appearanceColor, x, y + 4, 8, 8, 4);
    text(ctx, '老刀出镜', x + 14, y, fonts.small, colors.muted);
    fill(ctx, todayColor, x + 92, y + 8, 11, 2);
    text(ctx, '今天', x + 110, y, fonts.small, colors.muted);
  }

  function eventColor(value, note, colors) {
    const color = /^#[0-9a-f]{6}$/i.test(value) ? value : note ? colors.note : colors.fallback;
    const tint = [1, 3, 5].map(index => Math.round(0.23 * parseInt(color.slice(index, index + 2), 16) + 0.77 * 255));
    return 'rgb(' + tint.join(',') + ')';
  }

  function splitWeek(cells, { dayHeaderHeight, minWeekHeight }, maxWeekHeight) {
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

  function calendarSections(ctx, start, end, mode, topics, events, helpers, summary, layout) {
    const { dayWidth, gridWidth, lineHeight, pageLimit, maxContentHeight } = layout;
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
        undated.push(...cardParts(ctx, name, helpers.eventDetails(event), gridWidth - 14, colors.alternate, helpers, lineHeight));
        continue;
      }
      if (!Schedule.validDate(event.start) || !Schedule.validDate(event.end) || event.start > event.end || event.start > end || event.end < start) continue;
      const status = [event.original ? '原计划' : '', event.statusLabel].filter(Boolean).join(' · ');
      const items = cardParts(ctx, name, status, dayWidth - 14, eventColor(event.color, event.note, colors), helpers, lineHeight);
      scheduled.push({ from: Timeline.number(event.start), to: Timeline.number(event.end), items });
    }
    scheduled.sort((a, b) => a.from - b.from);
    let active = [], position = 0;
    let contentHeight = -sectionGap;
    const sections = [];
    for (let day = firstDay; day <= lastDay;) {
      const period = periodBounds(Timeline.date(day), mode);
      const first = Math.max(firstDay, Timeline.number(period.start));
      const last = Math.min(lastDay, Timeline.number(period.end));
      const rows = [];
      contentHeight += sectionGap + sectionTitleHeight + weekdaysHeight;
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
        const weekRows = splitWeek(cells, layout, pageLimit - sectionTitleHeight - weekdaysHeight);
        contentHeight += weekRows.reduce((height, row) => height + row.height, 0);
        if (contentHeight > maxContentHeight) throw new Error(projectCapacityError);
        rows.push(...weekRows);
      }
      const title = mode === 'week'
        ? period.start + ' 至 ' + period.end
        : period.start.slice(0, 4) + ' 年 ' + Number(period.start.slice(5, 7)) + ' 月';
      sections.push({ title, rows, header: weekdays });
      day = last + 1;
    }
    if (undated.length) sections.push({ title: '未排期节点', rows: undated.map(item => ({ item, height: item.height + eventGap })) });
    return sections;
  }

  function paginate(sections, pageLimit) {
    const pages = [];
    let blocks = [], height = 0;
    function flush() {
      if (blocks.length) pages.push({ blocks, height });
      blocks = [];
      height = 0;
    }
    for (const section of sections) {
      const heading = (section.title ? sectionTitleHeight : 0) + (section.header ? weekdaysHeight : 0) + (section.lead ? sectionTitleHeight : 0);
      const sectionHeight = heading + section.rows.reduce((sum, row) => sum + row.height, 0);
      if (blocks.length && height + sectionGap + sectionHeight > pageLimit) flush();
      let block;
      for (const row of section.rows) {
        if (block && height + row.height > pageLimit) {
          flush();
          block = null;
        }
        if (!block) {
          const top = height + (blocks.length ? sectionGap : 0);
          block = { ...section, rows: [], top };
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
    drawLines(ctx, card.details, left + 8, top + 6 + card.titles.length * card.titleLineHeight, fonts.small, colors.muted, card.lineHeight);
  }

  function drawPage(ctx, page, input, index, count, helpers, layout) {
    const { fill, rounded, text, drawLines, fonts, colors } = helpers;
    const { gridWidth, dayWidth, titleSpace, dayHeaderHeight } = layout;
    const { topics, start, end, mode, today, appearanceDates } = input;
    const title = input.title || `Pocket OS · ${appearanceDates ? '项目' : ''}${mode === 'week' ? '周历' : '月历'}`;
    text(ctx, title, margin, 16, appearanceDates ? fonts.label : fonts.title, colors.ink);
    const context = topics.length === 1 ? topics[0].title : topics.length + ' 个项目';
    const dates = start + (start === end ? '' : ' 至 ' + end);
    const headerY = appearanceDates ? 18 : 53;
    text(ctx, appearanceDates ? dates : dates + ' · ' + context, margin + (appearanceDates ? 185 : 0), headerY, fonts.body, colors.muted);
    if (count > 1) text(ctx, '第 ' + (index + 1) + ' / ' + count + ' 张', margin + gridWidth, headerY, fonts.body, colors.muted, 'right');
    if (appearanceDates) drawLegend(ctx, helpers, margin + gridWidth - (count > 1 ? 260 : 150), headerY);

    for (const block of page.blocks) {
      let top = block.top + titleSpace;
      if (block.lead) {
        text(ctx, block.lead, margin, top + 5, fonts.project, colors.ink);
        top += sectionTitleHeight;
      }
      if (block.title) {
        text(ctx, block.title, margin, top + 5, block.secondary ? fonts.label : fonts.project, block.secondary ? colors.muted : colors.ink);
        top += sectionTitleHeight;
      }
      if (block.header) {
        fill(ctx, colors.header, margin, top, gridWidth, weekdaysHeight);
        let x = margin;
        block.header.forEach((label, column) => {
          const width = block.columns?.[column] ?? dayWidth;
          text(ctx, label, x + (block.columns ? 14 : width / 2), top + 6, fonts.label, colors.ink, block.columns ? 'left' : 'center');
          x += width;
        });
        top += weekdaysHeight;
      }
      for (const [index, row] of block.rows.entries()) {
        if (row.identity) {
          rounded(ctx, colors.project, margin, top, gridWidth, row.height, 8);
          drawLines(ctx, row.item.titles, margin + 16, top + 10, fonts.title, colors.ink, row.item.titleLineHeight);
          drawLines(ctx, row.item.details, margin + 16, top + 12 + row.item.titles.length * row.item.titleLineHeight, fonts.small, colors.muted, row.item.lineHeight);
          if (row.item.publishDate !== undefined) helpers.drawPublishBadge(ctx, row.item.publishDate, margin + gridWidth - helpers.projectWidth + 8, top + 12);
        } else if (row.table) {
          fill(ctx, index % 2 ? colors.alternate : colors.paper, margin, top, gridWidth, row.height);
          fill(ctx, colors.line, margin, top + row.height - 1, gridWidth, 1);
          let x = margin;
          row.cells.forEach((lines, column) => {
            drawLines(ctx, lines, x + 14, top + 7, column === 0 ? fonts.label : fonts.body, column === 0 ? colors.ink : colors.muted, 21);
            x += row.columns[column];
          });
        } else if (row.staff) {
          const groupHeight = row.staffGroup?.height || 0;
          if (row.staffGroup) {
            fill(ctx, colors.header, margin, top, gridWidth, groupHeight);
            drawLines(ctx, row.staffGroup.lines, margin + 14, top + 7, fonts.label, colors.ink, 19);
          }
          const staffTop = top + groupHeight;
          fill(ctx, row.color, margin, staffTop, gridWidth, row.height - groupHeight);
          row.staff.forEach((cell, index) => {
            const x = margin + index * row.width + 14;
            drawLines(ctx, cell.label, x, staffTop + 7, fonts.label, colors.ink, 19);
            const nameY = staffTop + 7 + cell.label.length * 19;
            if (cell.people.length && cell.label.length) rounded(ctx, cell.color, x, nameY + 5, 6, 6, 3);
            drawLines(ctx, cell.people, x + 12, nameY, fonts.body, colors.ink, 19);
          });
        } else if (row.item) drawCard(ctx, row.item, margin + 7, top, gridWidth - 14, helpers);
        else row.cells.forEach((cell, column) => {
          const x = margin + column * dayWidth;
          fill(ctx, cell.date ? (column >= 5 ? colors.alternate : colors.paper) : colors.weekend, x, top, dayWidth, row.height);
          fill(ctx, colors.line, x, top, 1, row.height);
          fill(ctx, colors.line, x, top + row.height - 1, dayWidth, 1);
          if (column === daysPerWeek - 1) fill(ctx, colors.line, x + dayWidth - 1, top, 1, row.height);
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
    if (!Schedule.validDate(start) || !Schedule.validDate(end) || start > end ||
        Timeline.number(start) < minimumDay) throw new Error('请选择有效的日历日期范围。');
    if (!topics.length) throw new Error('当前筛选没有项目可以导出。');
    if (mode !== 'week' && mode !== 'month') throw new Error('请选择周历或月历。');
    const singleProject = topics.length === 1;
    const summary = singleProject ? input.summary : undefined;
    const layout = { ...(summary ? projectLayout : boardLayout) };
    layout.gridWidth = layout.dayWidth * daysPerWeek;
    const width = layout.gridWidth + margin * 2;
    const heightAtMinScale = Math.min(canvasSideLimit / minProjectScale, canvasPixelLimit / (width * minProjectScale ** 2));
    layout.pageLimit = singleProject ? Infinity : pageHeightLimit;
    layout.maxContentHeight = singleProject ? heightAtMinScale - layout.titleSpace - margin : Infinity;
    const days = Timeline.number(end) - Timeline.number(start) + 1;
    if (Math.ceil(days / daysPerWeek) * layout.minWeekHeight > layout.maxContentHeight)
      throw new Error(projectCapacityError);
    const canvasHelpers = ScheduleImage.canvas;
    const sizes = { title: 32, project: 22, label: 16, body: 16, small: 15, day: 15 };
    const helpers = summary ? { ...canvasHelpers, fonts: Object.fromEntries(Object.entries(canvasHelpers.fonts)
      .map(([key, font]) => [key, sizes[key] ? font.replace(/\d+px/, `${sizes[key]}px`) : font])) } : canvasHelpers;
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('浏览器无法生成 PNG 图片。');
    try {
      const calendar = calendarSections(ctx, start, end, mode, topics, events, helpers, summary, layout);
      let sections = calendar;
      if (summary) {
        const { gridWidth } = layout;
        const columns = [gridWidth * 0.28, gridWidth * 0.45, gridWidth * 0.27];
        const keyNodes = (summary.keyNodes || []).flatMap(node => tableRows(ctx, columns, [node.name, node.dates, node.status], helpers));
        const milestones = keyNodes.length ? [{ title: '关键节点', header: ['节点', '排期', '状态'], columns, rows: keyNodes }] : [];
        sections = [projectIdentity(ctx, topics[0], helpers, gridWidth), ...calendar, ...milestones,
          ...staffSections(ctx, summary.personnel, start, end, helpers, gridWidth)];
      }
      const pages = paginate(sections, layout.pageLimit);
      const appearanceDates = summary ? new Set(summary.appearanceDates) : undefined;
      const blobs = [];
      for (const [index, page] of pages.entries()) {
        const height = layout.titleSpace + page.height + margin;
        const scale = Math.min(2, canvasSideLimit / Math.max(width, height), Math.sqrt(canvasPixelLimit / (width * height)));
        if (singleProject && scale < minProjectScale) throw new Error(projectCapacityError);
        canvas.width = Math.floor(width * scale);
        canvas.height = Math.floor(height * scale);
        ctx.scale(canvas.width / width, canvas.height / height);
        ctx.textBaseline = 'top';
        helpers.fill(ctx, helpers.colors.background, 0, 0, width, height);
        drawPage(ctx, page, { ...input, mode, appearanceDates }, index, pages.length, helpers, layout);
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

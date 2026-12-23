// Draw the exported schedule from its data, independently of the viewer layout.
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./schedule'));
  else root.PocketScheduleImage = factory(root.PocketSchedule);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Schedule) {
  'use strict';

  const millisecondsPerDay = 86_400_000;
  const margin = 20;
  const projectWidth = 210;
  const projectPadding = 12;
  const projectLineHeight = 18;
  const publishBadgeGap = 6;
  const publishBadgeHeight = 58;
  const pendingBadgeHeight = 26;
  const nodeWidth = 234;
  const headerHeight = 49;
  const font = 'Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "HarmonyOS Sans SC", "MiSans", "Noto Sans SC", "Noto Sans CJK SC", "Source Han Sans SC", "Microsoft YaHei", sans-serif';
  const numericFont = 'ui-monospace, "SFMono-Regular", Consolas, "Liberation Mono", monospace';
  const graphemes = typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh-CN') : null;
  const colors = {
    background: '#FAF7F2', paper: '#FFFFFF', alternate: '#FDFBF8', project: '#F8F3EA',
    header: '#F0E8DB', weekend: '#F3EEE8', line: '#E6DED4', monthLine: '#BBA896',
    ink: '#382F27', muted: '#65584C', publishBackground: '#392B21',
    publishLabel: '#E6D6C0', publishValue: '#FFE197', fallback: '#A3BCC5'
  };

  const dateNumber = date => Date.parse(date + 'T00:00:00Z') / millisecondsPerDay;

  // Every exported layout draws production nodes only. A note is not a node, so it
  // never becomes its own row and never gets a bar of its own; otherwise a note
  // duplicates the node of the same day and the extra bar reads as a wrong bar.
  function productionNodes(events) {
    return (events || []).filter(event => event && !event.note);
  }

  function dateAxis(start, end) {
    if (!Schedule.validDate(start) || !Schedule.validDate(end)) throw new Error('请选择有效的开始和结束日期。');
    const count = dateNumber(end) - dateNumber(start) + 1;
    if (count < 1) throw new Error('结束日期不能早于开始日期。');

    // Up to four months (120 days) keep one column per day. The default
    // current-project export is 92 days; it must not silently switch to
    // seven-day columns and make a one-day bar look like a week-column unit.
    if (count <= 120) return { count, dayWidth: 38, columns: Array.from({ length: count }, (_, index) => {
      const date = Schedule.addDays(start, index);
      const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
      return { offset: index, length: 1, label: date.slice(5).replace('-', '/'), sublabel: Schedule.weekdayLabel(date),
        higherBoundary: index !== 0 && date.endsWith('-01'), tint: weekday === 0 || weekday === 6 };
    }) };

    const yearSpan = Math.max(1, Math.ceil(count / (365.2425 * 40)));
    const granularity = count <= 378 ? 'week' : count <= 1096 ? 'month' : count <= 3290 ? 'quarter' : 'year';
    const pitch = { week: 8.6, month: 2.3, quarter: 0.88, year: 82 / (365.2425 * yearSpan) };
    const unitLabel = { week: '按周', month: '按月', quarter: '按季度', year: yearSpan === 1 ? '按年' : `每列 ${yearSpan} 年` };
    const columns = [];
    for (let offset = 0; offset < count;) {
      const date = Schedule.addDays(start, offset);
      const next = new Date(date + 'T00:00:00Z');
      const year = next.getUTCFullYear();
      const month = next.getUTCMonth();
      let label;
      let sublabel = '';
      if (granularity === 'week') {
        label = date.slice(5).replace('-', '/');
        const weekdayFromMonday = (next.getUTCDay() + 6) % 7;
        next.setUTCDate(next.getUTCDate() + 7 - weekdayFromMonday);
      } else if (granularity === 'month' || granularity === 'quarter') {
        const monthsPerColumn = granularity === 'month' ? 1 : 3;
        label = granularity === 'month' ? `${month + 1} 月` : `${Math.floor(month / 3) + 1} 季度`;
        sublabel = date.slice(0, 4);
        next.setUTCMonth((Math.floor(month / monthsPerColumn) + 1) * monthsPerColumn, 1);
      } else {
        const boundary = (Math.floor(year / yearSpan) + 1) * yearSpan;
        label = yearSpan === 1 ? `${year} 年` : `${year}–${Math.min(boundary - 1, Number(end.slice(0, 4)))}`;
        next.setUTCFullYear(boundary, 0, 1);
      }
      const length = Math.min(count - offset, next.getTime() / millisecondsPerDay - dateNumber(date));
      columns.push({ offset, length, label, sublabel, higherBoundary: false, tint: columns.length % 2 === 1 });
      offset += length;
    }
    return { count, columns, dayWidth: pitch[granularity], unitLabel: unitLabel[granularity] };
  }

  function wrap(ctx, value, width, fontStyle) {
    ctx.font = fontStyle;
    return String(value).split(/\r?\n/).flatMap(paragraph => {
      const characters = graphemes ? Array.from(graphemes.segment(paragraph), item => item.segment) : Array.from(paragraph);
      const lines = [];
      let line = '';
      for (const character of characters) {
        if (line && ctx.measureText(line + character).width > width) {
          lines.push(line.trimEnd());
          line = character.trimStart();
        } else {
          line += character;
        }
      }
      lines.push(line.trimEnd());
      return lines;
    });
  }

  function fill(ctx, color, x, y, width, height) {
    ctx.fillStyle = color;
    ctx.fillRect(x, y, width, height);
  }

  function text(ctx, value, x, y, fontStyle, color, align = 'left') {
    ctx.font = fontStyle;
    ctx.fillStyle = color;
    ctx.textAlign = align;
    ctx.fillText(value, x, y);
  }

  const fonts = {
    title: `700 25px ${font}`, project: `650 15px ${font}`, label: `600 13px ${font}`,
    body: `13px ${font}`, small: `12px ${font}`, day: `600 11px ${font}`, weekday: `11px ${font}`,
    publishLabel: `600 11px ${font}`, publishValue: `700 23px ${numericFont}`
  };

  function drawLines(ctx, lines, x, y, style, color, lineHeight) {
    lines.forEach((value, index) => text(ctx, value, x, y + index * lineHeight, style, color));
  }

  function eventDetails(event) {
    if (event.undated) {
      if (event.status === 'skipped') return '不适用';
      if (event.status === 'delayed' && event.statusLabel) return event.statusLabel;
      return event.status !== 'undated' && event.statusLabel ? `未排期 · ${event.statusLabel}` : '未排期';
    }
    const dates = event.start === event.end ? event.start : `${event.start} 至 ${event.end}`;
    return `${event.original ? '原计划 ' : ''}${dates}${event.statusLabel ? ` · ${event.statusLabel}` : ''}`;
  }

  function eventRows(ctx, events, start, end) {
    const nodes = productionNodes(events);
    const scheduled = nodes.filter(event => !event.undated && Schedule.validDate(event.start) && Schedule.validDate(event.end)
        && event.start <= event.end && event.start <= end && event.end >= start)
      .sort((a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end));
    const unscheduled = nodes.filter(event => event.undated);
    return [...scheduled, ...unscheduled].map(event => {
      const name = event.name;
      const labelLines = wrap(ctx, name || '制作节点', nodeWidth - 24, fonts.label);
      const metaLines = wrap(ctx, eventDetails(event), nodeWidth - 24, fonts.small);
      const row = { event, labelLines, metaLines, height: 14 + labelLines.length * 17 + metaLines.length * 14 };
      if (event.undated) return row;
      return {
        ...row,
        startIndex: dateNumber(event.start < start ? start : event.start) - dateNumber(start),
        endIndex: dateNumber(event.end > end ? end : event.end) - dateNumber(start),
        continuesBefore: event.start < start, continuesAfter: event.end > end
      };
    });
  }

  function projectRows(ctx, topics, events, start, end) {
    const byProject = new Map(topics.map(topic => [topic.id, []]));
    for (const event of events) byProject.get(event.topicId)?.push(event);
    return topics.map(topic => {
      const titleLines = wrap(ctx, topic.title, projectWidth - projectPadding * 2, fonts.project);
      const publishDate = Schedule.formatPublishDate(topic.publishDate);
      const rows = eventRows(ctx, byProject.get(topic.id), start, end);
      if (!rows.length) rows.push({ height: 48 });
      const rowHeight = rows.reduce((sum, row) => sum + row.height, 0);
      const badgeHeight = publishDate ? publishBadgeHeight : pendingBadgeHeight;
      const projectHeight = projectPadding * 2 + titleLines.length * projectLineHeight + publishBadgeGap + badgeHeight;
      const height = Math.max(rowHeight, projectHeight);
      rows.at(-1).height += height - rowHeight;
      return { titleLines, publishDate, rows, height };
    });
  }

  function rounded(ctx, color, x, y, width, height, radius) {
    if (typeof ctx.roundRect !== 'function') return fill(ctx, color, x, y, width, height);
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, radius);
    ctx.fill();
  }

  function drawPublishBadge(ctx, date, x, y) {
    if (!date) {
      const label = '发片日期待定';
      ctx.font = fonts.publishLabel;
      rounded(ctx, colors.header, x, y, ctx.measureText(label).width + 20, pendingBadgeHeight, 5);
      text(ctx, label, x + 10, y + 7, fonts.publishLabel, colors.muted);
      return;
    }

    rounded(ctx, colors.publishBackground, x, y, projectWidth - projectPadding * 2, publishBadgeHeight, 6);
    text(ctx, '发片日期', x + 10, y + 8, fonts.publishLabel, colors.publishLabel);
    text(ctx, date, x + 10, y + 23, fonts.publishValue, colors.publishValue);
  }

  // The exported sheet is read on its own, without the board next to it, so it
  // has to say what its colours mean. One swatch per colour, naming every node
  // that uses it: the same colour can belong to differently named steps, and
  // listing each of them separately would repeat the swatch for nothing.
  function legendEntries(events) {
    const groups = new Map();
    (events || []).forEach(event => {
      if (!event || event.undated) return;
      const name = event.name || '制作节点';
      const color = /^#[0-9a-f]{3}$|^#[0-9a-f]{6}$/i.test(event.color || '') ? event.color : colors.fallback;
      const key = color.toUpperCase();
      if (!groups.has(key)) groups.set(key, { color, names: [] });
      const group = groups.get(key);
      if (!group.names.includes(name)) group.names.push(name);
    });
    return [...groups.values()].map(group => ({
      color: group.color,
      names: group.names,
      name: group.names.length > 5 ? `${group.names.slice(0, 5).join('、')} 等` : group.names.join('、')
    }));
  }

  function drawLegend(ctx, entries, x, y) {
    if (!entries.length) return 0;
    let cursor = x;
    text(ctx, '图例', cursor, y + 1, fonts.small, colors.muted);
    cursor += ctx.measureText('图例').width + 12;
    entries.forEach(entry => {
      rounded(ctx, entry.color, cursor, y + 2, 14, 8, 3);
      cursor += 14 + 6;
      text(ctx, entry.name, cursor, y + 1, fonts.small, colors.muted);
      cursor += ctx.measureText(entry.name).width + 16;
    });
    return cursor - x;
  }

  function continuation(ctx, x, y, direction) {
    ctx.strokeStyle = colors.ink;
    ctx.lineWidth = 1.25;
    ctx.beginPath();
    ctx.moveTo(x + direction * 4, y - 3.5);
    ctx.lineTo(x, y);
    ctx.lineTo(x + direction * 4, y + 3.5);
    ctx.stroke();
  }

  function drawBar(ctx, row, timelineX, top, dayWidth, right) {
    const { event } = row;
    const start = timelineX + row.startIndex * dayWidth;
    const end = timelineX + (row.endIndex + 1) * dayWidth;
    // A bar must cover exactly its calendar days: one day is one dayWidth,
    // two days are two dayWidths, even with the compact weekly/monthly axis.
    const width = end - start;
    const x = Math.max(timelineX, Math.min(right - width, start));
    const y = top + Math.floor(row.height / 2);
    const color = /^(#[\da-f]{3}|#[\da-f]{6})$/i.test(event.color) ? event.color : colors.fallback;
    rounded(ctx, color, x, y - 5, width, 10, Math.min(4, width / 2));
    if (row.continuesBefore) continuation(ctx, x + 3, y, 1);
    if (row.continuesAfter) continuation(ctx, x + width - 3, y, -1);
  }

  function drawGrid(ctx, sheet) {
    const { axis, projects, tableTop, tableWidth, bodyHeight } = sheet;
    const bodyTop = tableTop + headerHeight;
    const nodeX = margin + projectWidth;
    const timelineX = nodeX + nodeWidth;
    const right = margin + tableWidth;
    fill(ctx, colors.paper, margin, tableTop, tableWidth, headerHeight + bodyHeight);
    fill(ctx, colors.header, margin, tableTop, tableWidth, headerHeight);
    text(ctx, '项目 / 发片日期', margin + 12, tableTop + 16, fonts.label, colors.ink);
    text(ctx, '制作节点', nodeX + 12, tableTop + 16, fonts.label, colors.ink);

    let groupTop = bodyTop;
    for (const [projectIndex, project] of projects.entries()) {
      fill(ctx, projectIndex % 2 ? colors.project : colors.alternate, margin, groupTop, projectWidth, project.height);
      if (projectIndex % 2) fill(ctx, colors.alternate, nodeX, groupTop, tableWidth - projectWidth, project.height);
      groupTop += project.height;
    }

    axis.columns.forEach(({ offset, length, label, sublabel, higherBoundary, tint }) => {
      const x = timelineX + offset * axis.dayWidth;
      const width = length * axis.dayWidth;
      if (tint) fill(ctx, colors.weekend, x, tableTop, width, headerHeight + bodyHeight);
      fill(ctx, higherBoundary ? colors.monthLine : colors.line, x, tableTop, higherBoundary ? 1.5 : 1, headerHeight + bodyHeight);
      ctx.font = fonts.day;
      if (ctx.measureText(label).width + 6 <= width) {
        text(ctx, label, x + width / 2, tableTop + (sublabel ? 9 : 17), fonts.day, colors.ink, 'center');
        if (sublabel) text(ctx, sublabel, x + width / 2, tableTop + 26, fonts.weekday, colors.muted, 'center');
      }
    });
    fill(ctx, colors.line, nodeX, tableTop, 1, headerHeight + bodyHeight);
    fill(ctx, colors.line, margin, bodyTop, tableWidth, 1);

    groupTop = bodyTop;
    for (const project of projects) {
      const projectX = margin + projectPadding;
      const titleTop = groupTop + projectPadding;
      drawLines(ctx, project.titleLines, projectX, titleTop, fonts.project, colors.ink, projectLineHeight);
      const badgeTop = titleTop + project.titleLines.length * projectLineHeight + publishBadgeGap;
      drawPublishBadge(ctx, project.publishDate, projectX, badgeTop);
      let rowTop = groupTop;
      for (const [index, row] of project.rows.entries()) {
        if (index) fill(ctx, colors.line, nodeX, rowTop, right - nodeX, 1);
        if (row.event) {
          drawLines(ctx, row.labelLines, nodeX + 12, rowTop + 7, fonts.label, colors.ink, 17);
          drawLines(ctx, row.metaLines, nodeX + 12, rowTop + 7 + row.labelLines.length * 17, fonts.small, colors.muted, 14);
          if (!row.event.undated) drawBar(ctx, row, timelineX, rowTop, axis.dayWidth, right);
        } else {
          text(ctx, '所选日期内暂无安排', nodeX + 12, rowTop + 15, fonts.body, colors.muted);
        }
        rowTop += row.height;
      }
      groupTop += project.height;
      fill(ctx, colors.monthLine, margin, groupTop, tableWidth, 1);
    }
    ctx.strokeStyle = colors.line;
    ctx.lineWidth = 1;
    ctx.strokeRect(margin + 0.5, tableTop + 0.5, tableWidth - 1, headerHeight + bodyHeight - 0.5);
  }

  async function render({ start, end, topics, events, title = 'Pocket OS · 排期表' }) {
    const axis = dateAxis(start, end);
    if (!topics.length) throw new Error('当前筛选没有项目可以导出。');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('浏览器无法生成 PNG 图片。');

    try {
      const width = margin * 2 + projectWidth + nodeWidth + axis.dayWidth * axis.count;
      const titleLines = wrap(ctx, title, width - margin * 2, fonts.title);
      const projects = projectRows(ctx, topics, events, start, end);
      const bodyHeight = projects.reduce((sum, project) => sum + project.height, 0);
      const legend = legendEntries(projects.flatMap(project => project.rows.map(row => row.event).filter(Boolean)));
      const legendHeight = legend.length ? 22 : 0;
      const tableTop = margin + titleLines.length * 31 + 31 + legendHeight;
      const tableWidth = width - margin * 2;
      const hasContinuation = projects.some(project => project.rows.some(row => row.continuesBefore || row.continuesAfter));
      const height = tableTop + headerHeight + bodyHeight + margin + (hasContinuation ? 22 : 0);

      // Leave room below the stricter mobile canvas area limits.
      const scale = Math.min(2, 8192 / Math.max(width, height), Math.sqrt(14_000_000 / (width * height)));
      if (scale < 0.65) throw new Error('所选内容超过浏览器单张 PNG 容量，请缩短日期范围或调整项目筛选。');
      canvas.width = Math.ceil(width * scale);
      canvas.height = Math.ceil(height * scale);
      ctx.scale(canvas.width / width, canvas.height / height);
      ctx.textBaseline = 'top';

      fill(ctx, colors.background, 0, 0, width, height);
      drawLines(ctx, titleLines, margin, margin - 2, fonts.title, colors.ink, 31);
      const range = start === end ? start : `${start} 至 ${end}`;
      const caption = [range, `${axis.count} 天`, `${topics.length} 个项目`, axis.unitLabel].filter(Boolean).join(' · ');
      const captionTop = tableTop - 25 - legendHeight;
      text(ctx, caption, margin, captionTop, fonts.body, colors.muted);
      drawLegend(ctx, legend, margin, captionTop + 20);
      drawGrid(ctx, { axis, projects, tableTop, tableWidth, bodyHeight });
      if (hasContinuation) {
        text(ctx, '色条箭头表示安排延续到所选日期以外。', margin, tableTop + headerHeight + bodyHeight + 12, fonts.small, colors.muted);
      }

      return await new Promise((resolve, reject) => {
        canvas.toBlob(blob => {
          if (blob?.size) resolve(blob);
          else reject(new Error('PNG 生成失败，请重试或缩短日期范围。'));
        }, 'image/png');
      });
    } finally {
      canvas.width = 1;
      canvas.height = 1;
    }
  }

  return {
    render,
    canvas: {
      dateAxis, wrap, fill, text, drawLines, rounded, drawPublishBadge, continuation, eventDetails, fonts, colors,
      legendEntries, drawLegend,
      productionNodes,
      projectWidth, projectPadding, projectLineHeight, margin, publishBadgeGap, publishBadgeHeight, pendingBadgeHeight
    }
  };
});

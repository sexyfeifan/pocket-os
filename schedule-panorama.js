// Draw a continuous date grid with one group per project for PNG export.
(function (root, factory) {
  if (typeof module === 'object' && module.exports)
    module.exports = factory(require('./schedule'), require('./timeline'), require('./schedule-image'), require('./staff-display'));
  else root.PocketSchedulePanorama = factory(root.PocketSchedule, root.PocketTimeline, root.PocketScheduleImage, root.PocketStaffDisplay);
})(typeof globalThis !== 'undefined' ? globalThis : this, function (Schedule, Timeline, ScheduleImage, StaffDisplay) {
  'use strict';

  const headerHeight = 49;
  const rowPadding = 12;
  const labelLineHeight = 17;
  const detailsLineHeight = 15;
  const barHeight = 10;
  const staffDotSize = 6;
  const staffMarkerWidth = staffDotSize + 4;
  const staffNameGap = 10;

  function eventLanes(ctx, events, start, end, axis, helpers) {
    const { wrap, fonts } = helpers;
    const timelineWidth = axis.count * axis.dayWidth;
    const labelWidth = Math.min(218, timelineWidth - 12);
    const blocks = [];

    for (const event of events) {
      if (event.note) continue;
      if (event.undated || !Schedule.validDate(event.start) || !Schedule.validDate(event.end)
        || event.start > event.end || event.start > end || event.end < start) continue;

      const startOffset = Math.max(0, Timeline.number(event.start) - Timeline.number(start));
      const endOffset = Math.min(axis.count, Timeline.number(event.end) - Timeline.number(start) + 1);
      // Keep the bar length exactly proportional to its days on the same axis.
      const barWidth = (endOffset - startOffset) * axis.dayWidth;
      const barX = Math.max(0, Math.min(timelineWidth - barWidth, startOffset * axis.dayWidth));
      const name = event.name || '制作节点';
      const labels = wrap(ctx, name, labelWidth, fonts.label);
      const dates = event.start === event.end ? event.start : `${event.start} 至 ${event.end}`;
      const details = wrap(ctx, (event.original ? '原计划 ' : '') + dates, labelWidth, fonts.small);
      const statuses = event.statusLabel ? wrap(ctx, event.statusLabel, labelWidth, fonts.small) : [];
      ctx.font = fonts.label;
      const titleWidth = Math.max(...labels.map(line => ctx.measureText(line).width));
      ctx.font = fonts.small;
      const detailsWidth = Math.max(...[...details, ...statuses].map(line => ctx.measureText(line).width));
      const measured = Math.max(titleWidth, detailsWidth);
      // Give the final node room for its label without extending the date grid.
      const labelX = Math.max(6, Math.min(barX, timelineWidth - measured - 6));
      const height = labels.length * labelLineHeight + (details.length + statuses.length) * detailsLineHeight + 5 + barHeight;
      blocks.push({ event, labels, statuses, details, labelX, barX, barWidth, height,
        left: Math.min(labelX, barX), right: Math.max(labelX + measured, barX + barWidth) });
    }

    const lanes = [];
    blocks.sort((a, b) => a.left - b.left || a.barX - b.barX);
    for (const block of blocks) {
      let lane = lanes.find(item => item.right + 12 <= block.left);
      if (!lane) {
        lane = { blocks: [], right: 0, height: 0 };
        lanes.push(lane);
      }
      lane.blocks.push(block);
      lane.right = block.right;
      lane.height = Math.max(lane.height, block.height);
    }
    return lanes;
  }

  function staffLines(ctx, roster, start, end, width, { wrap, fonts }) {
    const roles = StaffDisplay.rows(roster, { from: start, to: end });
    if (!roles.length) return [];
    ctx.font = fonts.label;
    const namesX = Math.max(...roles.map(role => ctx.measureText(role.label).width)) + 9;
    const nameWidth = width - namesX - staffMarkerWidth;

    return roles.flatMap(({ label, color, people }) => {
      let line = { label, color, names: [] };
      let cursor = namesX;
      const lines = [line];
      const nextLine = () => {
        line = { color, names: [] };
        lines.push(line);
        cursor = namesX;
      };
      ctx.font = fonts.small;
      for (const name of people) {
        const measured = ctx.measureText(name).width;
        if (cursor > namesX && cursor + staffMarkerWidth + measured > width) nextLine();
        const fragments = measured > nameWidth ? wrap(ctx, name, nameWidth, fonts.small) : [name];
        for (const [index, value] of fragments.entries()) {
          if (index) nextLine();
          line.names.push({ value, x: cursor + staffMarkerWidth, dot: index === 0 });
          cursor += staffMarkerWidth + ctx.measureText(value).width + staffNameGap;
        }
      }
      return lines;
    });
  }

  function scheduleGroups(ctx, input, axis, helpers) {
    const { topics, events, start, end, personnel } = input;
    const { wrap, eventDetails, fonts, projectWidth, projectPadding, projectLineHeight, publishBadgeGap, publishBadgeHeight, pendingBadgeHeight } = helpers;
    const grouped = new Map(topics.map(topic => [topic.id, []]));
    for (const event of helpers.productionNodes(events)) grouped.get(event.topicId)?.push(event);

    return topics.map(topic => {
      const topicEvents = grouped.get(topic.id);
      const lanes = eventLanes(ctx, topicEvents, start, end, axis, helpers);
      const availableWidth = projectWidth - 2 * projectPadding;
      const titleLines = wrap(ctx, topic.title, availableWidth, fonts.project);
      const publishDate = Schedule.formatPublishDate(topic.publishDate);
      const crew = staffLines(ctx, personnel?.[topic.id], start, end, availableWidth, helpers);
      const unscheduled = topicEvents.filter(event => event.undated).flatMap(event =>
        wrap(ctx, `${event.name || '制作节点'} · ${eventDetails(event)}`, availableWidth, fonts.small));
      const leftHeight = 2 * projectPadding + titleLines.length * projectLineHeight + publishBadgeGap
        + (publishDate ? publishBadgeHeight : pendingBadgeHeight) + (crew.length ? 8 + crew.length * detailsLineHeight : 0)
        + (unscheduled.length ? 8 + unscheduled.length * detailsLineHeight : 0);
      const rightHeight = rowPadding + lanes.reduce((height, lane) => height + lane.height + rowPadding, 0);
      return { titleLines, publishDate, crew, unscheduled, lanes, height: Math.max(leftHeight, rightHeight) };
    });
  }

  function drawAxis(ctx, axis, start, gridX, tableTop, gridHeight, today, helpers) {
    const { colors, fill, text, fonts } = helpers;
    const todayOffset = Schedule.validDate(today) ? Timeline.number(today) - Timeline.number(start) : -1;
    const todayVisible = todayOffset >= 0 && todayOffset < axis.count;
    for (const column of axis.columns) {
      const { offset, length, label, sublabel, tint, higherBoundary } = column;
      const x = gridX + offset * axis.dayWidth;
      const width = length * axis.dayWidth;
      if (tint) fill(ctx, colors.weekend, x, tableTop, width, gridHeight);
      if (length === 1 && offset === todayOffset) fill(ctx, '#E7D6C4', x, tableTop, width, headerHeight);
      fill(ctx, higherBoundary ? colors.monthLine : colors.line, x, tableTop, higherBoundary ? 1.5 : 1, gridHeight);
      ctx.font = fonts.day;
      if (ctx.measureText(label).width + 6 <= width) {
        text(ctx, label, x + width / 2, tableTop + (sublabel ? 9 : 17), fonts.day, colors.ink, 'center');
        if (sublabel) text(ctx, sublabel, x + width / 2, tableTop + 26, fonts.weekday, colors.muted, 'center');
      }
    }
    if (todayVisible) fill(ctx, '#BE966E', gridX + todayOffset * axis.dayWidth, tableTop + headerHeight, 1.5, gridHeight - headerHeight);
  }

  function drawProject(ctx, group, gridX, top, start, end, helpers) {
    const { colors, text, fonts, drawLines, drawPublishBadge, rounded, continuation, margin,
      projectPadding, projectLineHeight, publishBadgeGap, publishBadgeHeight, pendingBadgeHeight } = helpers;
    const labelX = margin + projectPadding;
    const titleY = top + projectPadding;
    drawLines(ctx, group.titleLines, labelX, titleY, fonts.project, colors.ink, projectLineHeight);
    const badgeY = titleY + group.titleLines.length * projectLineHeight + publishBadgeGap;
    drawPublishBadge(ctx, group.publishDate, labelX, badgeY);
    const crewY = badgeY + (group.publishDate ? publishBadgeHeight : pendingBadgeHeight) + 8;
    for (const [index, row] of group.crew.entries()) {
      const y = crewY + index * detailsLineHeight;
      if (row.label) text(ctx, row.label, labelX, y, fonts.label, colors.ink);
      for (const name of row.names) {
        const x = labelX + name.x;
        if (name.dot) {
          const radius = staffDotSize / 2;
          ctx.fillStyle = row.color;
          ctx.beginPath();
          ctx.arc(x - staffMarkerWidth + radius, y + 4 + radius, radius, 0, 2 * Math.PI);
          ctx.fill();
        }
        text(ctx, name.value, x, y, fonts.small, colors.ink);
      }
    }
    const undatedY = crewY + (group.crew.length ? 8 + group.crew.length * detailsLineHeight : 0);
    drawLines(ctx, group.unscheduled, labelX, undatedY, fonts.small, colors.muted, detailsLineHeight);

    let laneTop = top + rowPadding;
    for (const lane of group.lanes) {
      for (const block of lane.blocks) {
        const { event, labels, statuses, details, barWidth } = block;
        const x = gridX + block.labelX;
        drawLines(ctx, labels, x, laneTop, fonts.label, colors.ink, labelLineHeight);
        const detailTop = laneTop + labels.length * labelLineHeight;
        drawLines(ctx, statuses, x, detailTop, fonts.small, '#935632', detailsLineHeight);
        drawLines(ctx, details, x, detailTop + statuses.length * detailsLineHeight, fonts.small, colors.muted, detailsLineHeight);
        const barX = gridX + block.barX;
        const barY = laneTop + block.height - barHeight;
        const barColor = /^(#[\da-f]{3}|#[\da-f]{6})$/i.test(event.color) ? event.color : colors.fallback;
        rounded(ctx, barColor, barX, barY, barWidth, barHeight, Math.min(4, barWidth / 2));
        if (event.start < start) continuation(ctx, barX + 3, barY + barHeight / 2, 1);
        if (event.end > end) continuation(ctx, barX + barWidth - 3, barY + barHeight / 2, -1);
      }
      laneTop += lane.height + rowPadding;
    }
    if (!group.lanes.length && !group.unscheduled.length)
      text(ctx, '所选日期内暂无安排', gridX + 12, top + rowPadding, fonts.body, colors.muted);
  }

  function fitCanvas(ctx, axis, input, helpers) {
    const { wrap, fonts, margin, projectWidth } = helpers;
    const baseWidth = Math.max(240, Math.min(5200, axis.count * 76));
    // A denser date grid can keep a large image readable within browser PNG limits.
    for (const fraction of [1, 0.82, 0.66, 0.52]) {
      const timelineWidth = Math.max(240, Math.floor(baseWidth * fraction));
      const fittedAxis = { ...axis, dayWidth: timelineWidth / axis.count };
      const tableWidth = projectWidth + timelineWidth;
      const width = tableWidth + 2 * margin;
      const titleLines = wrap(ctx, input.title, tableWidth, fonts.title);
      const groups = scheduleGroups(ctx, input, fittedAxis, helpers);
      // The sheet is read on its own, so it has to explain its own colours.
      // Only the bars that are actually drawn get a legend entry.
      const legend = helpers.legendEntries(groups.flatMap(group =>
        group.lanes.flatMap(lane => lane.blocks.map(block => block.event))));
      const legendHeight = legend.length ? 22 : 0;
      const tableTop = margin + titleLines.length * 31 + 31 + legendHeight;
      const tableHeight = headerHeight + groups.reduce((sum, group) => sum + group.height, 0);
      const height = tableTop + tableHeight + margin;
      const scale = Math.min(2, 8192 / Math.max(width, height), Math.sqrt(14_000_000 / (width * height)));
      if (scale >= 0.65) return { axis: fittedAxis, timelineWidth, tableWidth, width, height, scale, titleLines, tableTop, tableHeight, groups, legend, legendHeight };
      if (timelineWidth === 240) break;
    }
    throw new Error('所选内容超过浏览器单张 PNG 容量，请缩短日期范围或调整项目筛选。');
  }

  async function render({ start, end, topics, events, title = 'Pocket OS · 连续时间轴', today, personnel }) {
    const helpers = ScheduleImage.canvas;
    const { dateAxis, fill, text, drawLines, fonts, colors, margin, projectWidth } = helpers;
    const dates = dateAxis(start, end);
    if (!topics.length) throw new Error('当前筛选没有项目可以导出。');
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { alpha: false });
    if (!ctx) throw new Error('浏览器无法生成 PNG 图片。');

    try {
      const gridX = margin + projectWidth;
      // The output always uses the whole date range, including on small screens.
      const { axis, timelineWidth, tableWidth, width, height, scale, titleLines, tableTop, tableHeight, groups, legend, legendHeight } =
        fitCanvas(ctx, dates, { start, end, topics, events, title, personnel }, helpers);
      canvas.width = Math.floor(width * scale);
      canvas.height = Math.floor(height * scale);
      ctx.scale(canvas.width / width, canvas.height / height);
      ctx.textBaseline = 'top';

      fill(ctx, colors.background, 0, 0, width, height);
      drawLines(ctx, titleLines, margin, margin - 2, fonts.title, colors.ink, 31);
      const range = start === end ? start : `${start} 至 ${end}`;
      const caption = [range, `${axis.count} 天`, `${topics.length} 个项目`, axis.unitLabel].filter(Boolean).join(' · ');
      const captionTop = tableTop - 25 - legendHeight;
      text(ctx, caption, margin, captionTop, fonts.body, colors.muted);
      helpers.drawLegend(ctx, legend, margin, captionTop + 20);
      fill(ctx, colors.paper, margin, tableTop, tableWidth, tableHeight);
      fill(ctx, colors.header, margin, tableTop, tableWidth, headerHeight);

      let top = tableTop + headerHeight;
      for (const [index, group] of groups.entries()) {
        fill(ctx, index % 2 ? colors.project : colors.alternate, margin, top, projectWidth, group.height);
        if (index % 2) fill(ctx, colors.alternate, gridX, top, timelineWidth, group.height);
        top += group.height;
      }
      drawAxis(ctx, axis, start, gridX, tableTop, tableHeight, today, helpers);
      text(ctx, '项目 / 发片日期', margin + 12, tableTop + 16, fonts.label, colors.ink);
      fill(ctx, colors.line, margin, tableTop + headerHeight, tableWidth, 1);
      top = tableTop + headerHeight;
      for (const group of groups) {
        drawProject(ctx, group, gridX, top, start, end, helpers);
        top += group.height;
        fill(ctx, colors.monthLine, margin, top, tableWidth, 1);
      }
      ctx.strokeStyle = colors.line;
      ctx.lineWidth = 1;
      ctx.strokeRect(margin + 0.5, tableTop + 0.5, tableWidth - 1, tableHeight);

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

  return { render };
});

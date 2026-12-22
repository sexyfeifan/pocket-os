const Schedule = require('./schedule');
const Workflow = require('./workflow');

function dateRange(query, today = Workflow.day()) {
  const from = query.from ?? today;
  if (!Schedule.validDate(from)) return null;
  const defaultEnd = Schedule.addDays(from, 90);
  const to = query.to ?? (Schedule.validDate(defaultEnd) ? defaultEnd : '9999-12-31');
  return Schedule.validDate(to) && from <= to ? { from, to } : null;
}

function eventsForExport(topics, { from, to }, { includeNotes = false } = {}) {
  const events = [];
  for (const rawTopic of topics) {
    if (rawTopic.completed || Workflow.isProjectDeferred(rawTopic)) continue;
    const topic = includeNotes ? rawTopic : Workflow.publicTopic(rawTopic);
    for (const step of topic.productionSteps || []) {
      const status = Workflow.stepState(topic, step);
      if (Workflow.exceptionKinds.includes(status)) continue;
      const state = Workflow.stateLabels[status];
      for (const { start, end } of Schedule.ranges(step)) {
        if (start > to || end < from) continue;
        events.push({
          uid: topic.id + '-' + step.key + '-' + start + '@pocket-os',
          title: topic.title + ' - ' + step.name,
          description: '项目：' + topic.title + '\n节点：' + step.name + '\n状态：' + state,
          startDate: start,
          endDate: end,
          location: '',
          categories: [step.name, topic.category || '内容'],
          status: step.done ? 'COMPLETED' : 'CONFIRMED',
          projectName: topic.title,
          stepName: step.name,
          stepKey: step.key,
          color: step.color || '#B37D56'
        });
      }
    }

    if (!includeNotes) continue;
    for (const [date, note] of Object.entries(topic.notes || {})) {
      if (!Schedule.validDate(date) || date < from || date > to) continue;
      events.push({
        uid: topic.id + '-note-' + date + '@pocket-os',
        title: topic.title + ' - 备注',
        description: note,
        startDate: date,
        endDate: date,
        location: '',
        categories: ['备注'],
        status: 'CONFIRMED',
        projectName: topic.title,
        stepName: '备注',
        stepKey: 'note'
      });
    }
  }
  return events.sort((a, b) => a.startDate.localeCompare(b.startDate));
}

function escapeText(value) {
  return String(value ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '')
    .replace(/\\/g, '\\\\')
    .replace(/\r\n|\r|\n/g, '\\n')
    .replace(/[,;]/g, '\\$&');
}

// RFC 5545 content lines use CRLF and are folded by UTF-8 bytes.
function foldLine(line) {
  let output = '';
  let bytes = 0;
  for (const character of line) {
    const width = Buffer.byteLength(character);
    if (bytes + width > 75) {
      output += '\r\n ';
      bytes = 1;
    }
    output += character;
    bytes += width;
  }
  return output;
}

function toIcs(events, createdAt = new Date()) {
  const timestamp = createdAt.toISOString().replace(/[-:]|\.\d{3}/g, '');
  const compactDate = date => date.replaceAll('-', '');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Pocket OS//Calendar Export//ZH',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Pocket OS 排期'
  ];
  for (const event of events) {
    const exclusiveEnd = Schedule.addDays(event.endDate, 1);
    lines.push(
      'BEGIN:VEVENT',
      'UID:' + escapeText(event.uid),
      'DTSTAMP:' + timestamp,
      'DTSTART;VALUE=DATE:' + compactDate(event.startDate)
    );
    if (Schedule.validDate(exclusiveEnd)) {
      lines.push('DTEND;VALUE=DATE:' + compactDate(exclusiveEnd));
    } else {
      const inclusiveDays = (Date.parse(event.endDate) - Date.parse(event.startDate)) / 86400000 + 1;
      lines.push('DURATION:P' + inclusiveDays + 'D');
    }
    lines.push(
      'SUMMARY:' + escapeText(event.title),
      'DESCRIPTION:' + escapeText(event.description),
      'CATEGORIES:' + event.categories.map(escapeText).join(','),
      // RFC 5545 allows only TENTATIVE, CONFIRMED and CANCELLED for VEVENT.
      'STATUS:CONFIRMED',
      'END:VEVENT'
    );
  }
  lines.push('END:VCALENDAR');
  return lines.map(foldLine).join('\r\n') + '\r\n';
}

module.exports = { dateRange, eventsForExport, toIcs };

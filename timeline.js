// Read-only timeline geometry. Labels get their own space; bars always keep real dates.
(function(root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.PocketTimeline = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function() {
  const DAY = 86400000, MIN = Date.parse('0001-01-01') / DAY, MAX = Date.parse('9999-12-31') / DAY;
  const number = date => Math.round(Date.parse(date) / DAY);
  const date = n => new Date(Math.max(MIN, Math.min(MAX, n)) * DAY).toISOString().slice(0,10);
  const add = (d,n) => date(number(d) + n);
  function windowStart(left, count = 180) { return date(Math.min(MAX-count+1, Math.max(MIN,number(left)-45))); }
  function cellWidth(width, titleWidth, zoom) { return Math.max(zoom === 42 ? 28 : 72, (width-titleWidth) / zoom); }
  function pageDays(width, titleWidth, cell) { return Math.max(1, Math.floor((width - titleWidth) / cell + 1e-8)); }
  function bounds(events) {
    return events.length ? { first:events.reduce((d,e)=>e.start<d?e.start:d,events[0].start), last:events.reduce((d,e)=>e.end>d?e.end:d,events[0].end) } : null;
  }
  function layout(events, start, count, cell, labelWidth = 220) {
    const lanes = [], end = add(start,count-1);
    const blocks = events.filter(e=>e.start<=end&&e.end>=start).sort((a,b)=>a.start.localeCompare(b.start)||a.end.localeCompare(b.end)).map(e=>{
      // The bar is the date range itself: one day is exactly one date cell
      // wide, with no fixed inset that would make short nodes look shorter.
      const left = Math.max(0, number(e.start)-number(start))*cell;
      const width = (Math.min(count-1,number(e.end)-number(start))-Math.max(0,number(e.start)-number(start))+1)*cell;
      let lane=lanes.findIndex(right=>right+10<=left);if(lane<0)lane=lanes.length;
      lanes[lane]=left+Math.max(width,labelWidth);
      return {...e,left,width,labelWidth,lane,clippedStart:e.start<start,clippedEnd:e.end>end};
    });
    return {blocks,lanes:lanes.length};
  }
  // Ignore clicks following mouse panning, including a pan that returns to its origin.
  function gesture() {
    let lastX=0,lastY=0,active=false,moved=false;
    return { start(x,y){lastX=x;lastY=y;active=true;moved=false;},
      move(x,y){if(!active)return null;const dx=lastX-x,dy=lastY-y;if(moved||Math.abs(dx)>4||Math.abs(dy)>4){moved=true;lastX=x;lastY=y;return {dx,dy};}return null;},
      end(){active=false;return moved;} };
  }
  // 拖拽松手瞬间的速度（px/ms）：取最近一小段时间里的位移样本。
  function releaseVelocity(samples, now, windowMs = 140) {
    const recent = (samples || []).filter(s => s && now - s.t <= windowMs);
    if (recent.length < 2) return { x: 0, y: 0 };
    const span = recent[recent.length - 1].t - recent[0].t;
    if (span <= 0) return { x: 0, y: 0 };
    let x = 0, y = 0;
    for (const sample of recent) { x += sample.dx; y += sample.dy; }
    return { x: x / span, y: y / span };
  }
  return {number,date,add,windowStart,cellWidth,pageDays,bounds,layout,gesture,releaseVelocity};
});

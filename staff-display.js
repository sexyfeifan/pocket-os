(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PocketStaffDisplay = factory();
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  const colors = new Map([
    ['director', '#963D68'],
    ['production', '#83583D'],
    ['photographer', '#2D6AA4'],
    ['audio', '#197777'],
    ['rd', '#4D54A1'],
    ['operational', '#4C763C'],
    ['business', '#AB4943'],
    ['editing', '#8051A3'],
    ['color', '#B27A12'],
    ['design', '#706A61']
  ]);
  const order = new Map([...colors.keys()].map((key, index) => [key, index]));

  function rows(roster, { from, to } = {}) {
    const merged = new Map();
    function add(entries) {
      for (const { role, label, people } of entries || []) {
        if (!label || !people?.length) continue;
        const key = role || label;
        let row = merged.get(key);
        if (!row) {
          row = { role: key, label, color: colors.get(key) || '#706A61', people: new Set() };
          merged.set(key, row);
        }
        for (const name of people) if (typeof name === 'string' && name.trim()) row.people.add(name.trim());
      }
    }
    add(roster?.team);
    add(roster?.feishuTeam);
    for (const day of roster?.days || []) {
      if ((!from || day.date >= from) && (!to || day.date <= to)) add(day.roles);
    }
    return [...merged.values()]
      .filter(row => row.people.size)
      .sort((left, right) => (order.get(left.role) ?? order.size) - (order.get(right.role) ?? order.size))
      .map(row => ({ ...row, people: [...row.people] }));
  }

  return { rows };
});

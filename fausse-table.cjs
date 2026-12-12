// Fausse table Saltcorn pour les essais. Elle comprend les filtres et les
// options dont la relève se sert : égalité, { in }, { gt, lt, equal },
// fields, orderBy, orderDesc, limit. Elle note chaque appel à getRows pour
// qu'un essai puisse vérifier ce qui a été demandé à la base.
const correspond = (ligne, where) =>
  Object.entries(where || {}).every(([champ, v]) => {
    const x = ligne[champ];
    if (v && typeof v === "object" && !(v instanceof Date)) {
      if (Array.isArray(v.in)) return v.in.includes(x);
      let ok = true;
      if (v.gt !== undefined) ok = ok && x != null && (v.equal ? x >= v.gt : x > v.gt);
      if (v.lt !== undefined) ok = ok && x != null && (v.equal ? x <= v.lt : x < v.lt);
      return ok;
    }
    return x === v;
  });

const fausseTable = (lignes) => {
  const appels = [];
  return {
    lignes,
    appels,
    getRows: async (where = {}, opts = {}) => {
      appels.push({ where, opts });
      let r = lignes.filter((l) => correspond(l, where));
      if (opts.orderBy) {
        const sens = opts.orderDesc ? -1 : 1;
        r = [...r].sort((a, b) => (a[opts.orderBy] > b[opts.orderBy] ? 1 : a[opts.orderBy] < b[opts.orderBy] ? -1 : 0) * sens);
      }
      if (opts.limit) r = r.slice(0, opts.limit);
      return r.map((l) => (opts.fields ? Object.fromEntries(opts.fields.map((f) => [f, l[f]])) : { ...l }));
    },
    getRow: async (where) => {
      const l = lignes.find((x) => correspond(x, where));
      return l ? { ...l } : null;
    },
    insertRow: async (row) => {
      const id = Math.max(0, ...lignes.map((l) => Number(l.id) || 0)) + 1;
      lignes.push({ id, ...row });
      return id;
    },
    updateRow: async (patch, id) => Object.assign(lignes.find((l) => l.id === id), patch),
  };
};

module.exports = { fausseTable, correspond };

// Finds how two people are connected. Read-only: it never changes the index it is given.
// Logic only: no page code, so it can be tested in Node before any screen exists.
//
//   Relate.find(idx, personIdA, personIdB, options)
//
// idx is the object from buildIndex(people, unions).
//
// How it works
//   The family is treated as a graph with three kinds of step between two people:
//     up        child -> parent        (from the child's parent_union_id)
//     down      parent -> child
//     marriage  partner <-> partner    (a union with two partners)
//   A connection is a simple path (no person twice) from A to B.
//   Two searches run and are merged:
//     1. the shortest paths using any step (so a spouse or an in-law is reachable)
//     2. the shortest blood-only paths (up and down steps only)
//   so a person who is related both by blood and by marriage gets both connections.
//   Paths that differ only by which parent they pass through (for example the
//   mother or the father of two full siblings) are the same picture and are merged.
//
// Result
//   { a, b, same, connected, reason, connections: [ connection, ... ] }
//
//   connection = {
//     kind: "blood" | "marriage",   // "marriage" if any marriage step is used
//     length,                       // number of steps
//     marriages,                    // number of marriage steps
//     nodes: [person_id, ...],      // A first, B last
//     edges: [{ type, from, to, unionId }, ...],   // edges[i] joins nodes[i] and nodes[i+1]
//     peaks: [{ index, personId, unionId, partnerId, up, down }, ...]
//   }
//
//   A "peak" is where the path turns from going up to going down: the common
//   ancestor(s). If both sides come down through the same union, unionId is that
//   union and partnerId is the other partner (null when the union has one partner),
//   so the picture can show the couple. If A is an ancestor of B (or the reverse),
//   the peak is A (or B) alone. up is how many steps come up to the peak, down how
//   many go down from it.
(function (root) {
  "use strict";

  const graphCache = new WeakMap();

  function buildGraph(idx) {
    if (graphCache.has(idx)) return graphCache.get(idx);
    const adj = new Map();
    const add = (from, e) => {
      if (!adj.has(from)) adj.set(from, []);
      adj.get(from).push(e);
    };
    for (const p of idx.peopleById.values()) {
      const u = idx.unionsById.get(p.parent_union_id);
      if (!u) continue;
      const seen = new Set();
      for (const par of [u.person1_id, u.person2_id]) {
        if (!par || seen.has(par) || par === p.person_id || !idx.peopleById.has(par)) continue;
        seen.add(par);
        add(p.person_id, { to: par, type: "up", unionId: u.union_id });
        add(par, { to: p.person_id, type: "down", unionId: u.union_id });
      }
    }
    for (const u of idx.unionsById.values()) {
      const a = u.person1_id, b = u.person2_id;
      if (a && b && a !== b && idx.peopleById.has(a) && idx.peopleById.has(b)) {
        add(a, { to: b, type: "marriage", unionId: u.union_id });
        add(b, { to: a, type: "marriage", unionId: u.union_id });
      }
    }
    graphCache.set(idx, adj);
    return adj;
  }

  // A path may not go down to a child and then back up to the child's other parent:
  // that is really a marriage, and the marriage step already covers it.
  const INVERSE = { up: "down", down: "up", marriage: "marriage" };

  // Steps still needed to reach target, from each (person, last step was a "down") state.
  function distancesToTarget(adj, target, allowMarriage) {
    const d = new Map([[target + "|0", 0], [target + "|1", 0]]);
    const queue = [[target, 0], [target, 1]];
    for (let i = 0; i < queue.length; i++) {
      const [m, flag] = queue[i];
      const base = d.get(m + "|" + flag);
      for (const e of adj.get(m) || []) {
        if (!allowMarriage && e.type === "marriage") continue;
        const t = INVERSE[e.type];                 // the step from e.to into m
        if ((t === "down") !== (flag === 1)) continue;
        for (const prev of t === "up" ? [0] : [0, 1]) {   // an "up" step cannot follow a "down" step
          const k = e.to + "|" + prev;
          if (!d.has(k)) { d.set(k, base + 1); queue.push([e.to, prev]); }
        }
      }
    }
    return d;
  }

  // Every simple path from a to b no longer than (shortest + slack), up to cap paths.
  function enumerate(adj, a, b, allowMarriage, slack, cap) {
    const dist = distancesToTarget(adj, b, allowMarriage);
    if (!dist.has(a + "|0")) return [];
    const limit = dist.get(a + "|0") + slack;
    const out = [], nodes = [a], edges = [], onPath = new Set([a]);
    (function dfs(n, lastDown) {
      if (out.length >= cap) return;
      if (n === b) { out.push({ nodes: nodes.slice(), edges: edges.slice() }); return; }
      for (const e of adj.get(n) || []) {
        if (!allowMarriage && e.type === "marriage") continue;
        if (lastDown && e.type === "up") continue;
        if (onPath.has(e.to)) continue;
        const goesDown = e.type === "down";
        const rest = dist.get(e.to + "|" + (goesDown ? 1 : 0));
        if (rest === undefined || edges.length + 1 + rest > limit) continue;
        nodes.push(e.to);
        edges.push({ type: e.type, from: n, to: e.to, unionId: e.unionId });
        onPath.add(e.to);
        dfs(e.to, goesDown);
        onPath.delete(e.to);
        edges.pop();
        nodes.pop();
        if (out.length >= cap) return;
      }
    })(a, false);
    return out;
  }

  function describe(idx, path) {
    const { nodes, edges } = path;
    const last = nodes.length - 1;
    const peaks = [];
    for (let i = 0; i <= last; i++) {
      const inE = i > 0 ? edges[i - 1] : null;
      const outE = i < last ? edges[i] : null;
      if (inE && inE.type !== "up") continue;
      if (outE && outE.type !== "down") continue;
      if (!inE && !outE) continue;
      let up = 0, down = 0;
      for (let j = i - 1; j >= 0 && edges[j].type === "up"; j--) up++;
      for (let j = i; j < edges.length && edges[j].type === "down"; j++) down++;
      const uIn = inE ? inE.unionId : null, uOut = outE ? outE.unionId : null;
      const unionId = uIn && uIn === uOut ? uIn : null;
      let partnerId = null;
      if (unionId) {
        const u = idx.unionsById.get(unionId);
        const other = u && (u.person1_id === nodes[i] ? u.person2_id : u.person1_id);
        if (other && other !== nodes[i] && idx.peopleById.has(other)) partnerId = other;
      }
      peaks.push({ index: i, personId: nodes[i], unionId, partnerId, up, down });
    }
    const marriages = edges.filter((e) => e.type === "marriage").length;
    return { kind: marriages ? "marriage" : "blood", length: edges.length, marriages, nodes, edges, peaks };
  }

  // Same picture = same steps, with a couple at a peak counted once.
  function signature(c) {
    const atPeak = new Map(c.peaks.filter((p) => p.unionId).map((p) => [p.index, "U:" + p.unionId]));
    const parts = c.nodes.map((id, i) => atPeak.get(i) || id);
    return parts.map((p, i) => p + (i < c.edges.length ? ">" + c.edges[i].type + ">" : "")).join("");
  }

  function find(idx, aId, bId, options) {
    const opt = Object.assign({ slack: 0, max: 6, cap: 60 }, options);
    const A = idx.peopleById.get(aId), B = idx.peopleById.get(bId);
    if (!A || !B) return { a: aId, b: bId, same: false, connected: false, reason: "unknown-person", connections: [] };
    if (aId === bId) return { a: aId, b: bId, same: true, connected: true, reason: "", connections: [] };

    const adj = buildGraph(idx);
    const raw = enumerate(adj, aId, bId, true, opt.slack, opt.cap)
      .concat(enumerate(adj, aId, bId, false, opt.slack, opt.cap));
    const seen = new Set(), connections = [];
    for (const path of raw) {
      const c = describe(idx, path);
      const sig = signature(c);
      if (seen.has(sig)) continue;
      seen.add(sig);
      connections.push(c);
    }
    connections.sort((x, y) => x.length - y.length || x.marriages - y.marriages);
    if (connections.length > opt.max) connections.length = opt.max;

    let reason = "";
    if (!connections.length) {
      const none = (id) => !(adj.get(id) || []).length;
      reason = none(aId) && none(bId) ? "neither-linked" : none(aId) ? "a-not-linked" : none(bId) ? "b-not-linked" : "different-families";
    }
    return { a: aId, b: bId, same: false, connected: connections.length > 0, reason, connections };
  }

  root.Relate = { find, buildGraph };
  if (typeof module !== "undefined" && module.exports) module.exports = root.Relate;
})(typeof window !== "undefined" ? window : globalThis);

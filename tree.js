/*
 * Tree view.
 *
 * Reads window.familyIndex (only peopleById and unionsById) and draws a
 * classic hierarchy centered on one person. It never writes to the file or
 * sheet. The app holds no family data of its own: everything shown comes from
 * the file the person chose, read in their browser and kept only in memory.
 *
 * Cards show names only. Selecting the already-selected person opens a side
 * panel with person_id, DOB, DOD, marriage date(s) and notes. sex and
 * source_text are never shown.
 * dob is also used to put siblings in birth order.
 *
 * Layout:
 *   row 1  parents (one couple, or a note when they are not on the tree)
 *   row 2  siblings in birth order, with the selected person (and partners)
 *          in their place
 *   row 3  children, grouped by union
 *
 * Clicking a card sets the URL hash to that person_id, which re-centers the
 * tree and closes the side panel; clicking the selected card again toggles it. Back/forward work within a visit. Nothing is stored between visits.
 *
 * Compare mode: "Compare with..." in the side bar makes the selected person
 * Person A. A banner asks for a second person, chosen by selecting a card or
 * with Find a person. The hash then holds both ids (A~B) and the stage shows
 * how they are connected, using relate.js. The result is drawn on the family tree:
 * common ancestor(s) on top, one column per side, the path bold and everyone else
 * folded into dashed chips that expand in place. A connection that goes through a
 * marriage cannot be drawn that way, so it shows as one chain with a double red
 * marriage line.
 */
(function () {
  'use strict';

  var NS = 'http://www.w3.org/2000/svg';
  var MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

  var M = null;          // lookup model built from the index
  var pending = [];      // connector jobs for the current render
  var focusId = null;
  var compareFrom = null; // Person A while waiting for Person B
  var cmp = null;         // { a, b, res, i } while a comparison is shown
  var SHOW_GENERATION_FACTS = true;  // set to false to hide "N generations below" lines

  function $(s) { return document.querySelector(s); }
  function str(v) { return v == null ? '' : String(v).trim(); }
  function vals(m) { return m instanceof Map ? Array.from(m.values()) : Object.values(m || {}); }
  function el(tag, cls, text) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }

  /* ---------- model ---------- */

  function buildModel(idx) {
    var people = vals(idx.peopleById);
    var unions = vals(idx.unionsById);
    var m = {
      people: people,
      byId: new Map(),
      uById: new Map(),
      unionsOf: new Map(),   // person_id -> [union] in sheet order
      kids: new Map(),       // union_id -> [person]
      order: new Map()       // person_id -> sheet row order
    };
    people.forEach(function (p, i) {
      var id = str(p.person_id);
      m.byId.set(id, p);
      m.order.set(id, i);
    });
    unions.forEach(function (u) {
      m.uById.set(str(u.union_id), u);
      [u.person1_id, u.person2_id].map(str).filter(Boolean).forEach(function (id) {
        if (!m.unionsOf.has(id)) m.unionsOf.set(id, []);
        m.unionsOf.get(id).push(u);
      });
    });
    people.forEach(function (p) {
      var uid = str(p.parent_union_id);
      if (!uid) return;
      if (!m.kids.has(uid)) m.kids.set(uid, []);
      m.kids.get(uid).push(p);
    });
    return m;
  }

  function otherIn(union, pid) {
    var a = str(union.person1_id), b = str(union.person2_id);
    return a === pid ? b : a;
  }

  // Sheet order by default; birth-year order only when every sibling has a year.
  function orderPeople(list) {
    var rows = list.slice().sort(function (a, b) {
      return M.order.get(str(a.person_id)) - M.order.get(str(b.person_id));
    });
    var years = rows.map(function (p) {
      var m = str(p.dob).match(/^(\d{4})/);
      return m ? +m[1] : null;
    });
    if (rows.length > 1 && years.every(function (y) { return y !== null; })) {
      return rows.map(function (p, i) { return { p: p, y: years[i], i: i }; })
        .sort(function (a, b) { return a.y - b.y || a.i - b.i; })
        .map(function (o) { return o.p; });
    }
    return rows;
  }

  /* ---------- display helpers ---------- */

  function fmtDate(s) {
    s = str(s);
    if (!s) return '';
    var m;
    if ((m = s.match(/^(\d{4})-(\d{2})-(\d{2})$/)) && MON[+m[2] - 1]) return MON[+m[2] - 1] + ' ' + (+m[3]) + ', ' + m[1];
    if ((m = s.match(/^(\d{4})-(\d{2})$/)) && MON[+m[2] - 1]) return MON[+m[2] - 1] + ' ' + m[1];
    if ((m = s.match(/^(\d{4})$/))) return m[1];
    if ((m = s.match(/^--(\d{2})-(\d{2})$/)) && MON[+m[1] - 1]) return MON[+m[1] - 1] + ' ' + (+m[2]);
    return s;
  }

  function plainName(p) {
    var n = [str(p.first_name), str(p.last_name)].filter(Boolean).join(' ');
    return n || 'Unnamed';
  }

  function makeCard(p, kind, hintUnion) {
    var pid = str(p.person_id);
    var role = str(p.tree_role).toLowerCase() === 'spouse' ? 'spouse' : 'lineage';
    var b = el('button', 'card ' + role + ' ' + kind);
    b.type = 'button';
    b.dataset.pid = pid;
    if (kind === 'focus') b.setAttribute('aria-current', 'true');

    var first = str(p.first_name), last = str(p.last_name), maiden = str(p.maiden_name);
    var name = el('span', 'name');
    if (first) name.appendChild(document.createTextNode(first));
    else name.appendChild(el('span', 'gap', 'Unnamed'));
    if (last) name.appendChild(document.createTextNode(' ' + last));
    b.appendChild(name);

    if (maiden && maiden.toLowerCase() !== last.toLowerCase()) b.appendChild(el('span', 'sub', 'née ' + maiden));

    b.setAttribute('aria-label', plainName(p) + (kind === 'focus' ? ' (selected)' : ': show this person\u2019s tree'));
    return b;
  }

  function placeholder(text) { return el('div', 'placeholder', text); }

  function upNote(p) {
    if (str(p.tree_role).toLowerCase() === 'spouse') return 'Family of origin not recorded';
    if (str(p.parent_union_id)) return 'Parents not found in the file';
    return 'Earlier generations not added yet';
  }

  /* ---------- detail panel (side bar) ---------- */

  var panelOpen = false;

  function detailRow(label, value) {
    var row = el('div', 'detail-row');
    row.appendChild(el('dt', null, label));
    row.appendChild(el('dd', value ? null : 'none', value || 'Not recorded'));
    return row;
  }

  function fillDetail(p) {
    var box = $('#detail');
    box.replaceChildren();
    var pid = str(p.person_id);

    var close = el('button', 'detail-close', 'Close');
    close.type = 'button';
    close.id = 'detail-close';
    close.setAttribute('aria-label', 'Close details');
    close.addEventListener('click', function () { closePanel(true); });
    box.appendChild(close);

    box.appendChild(el('h2', 'detail-name', plainName(p)));
    var maiden = str(p.maiden_name), last = str(p.last_name);
    if (maiden && maiden.toLowerCase() !== last.toLowerCase()) box.appendChild(el('p', 'detail-sub', 'n\u00E9e ' + maiden));

    var cb = el('button', 'detail-compare', 'Compare with\u2026');
    cb.type = 'button';
    cb.addEventListener('click', function () { startCompare(pid); });
    box.appendChild(cb);

    var dl = el('dl', 'detail-list');
    dl.appendChild(detailRow('Person ID', pid));
    dl.appendChild(detailRow('Born', fmtDate(p.dob)));
    dl.appendChild(detailRow('Died', fmtDate(p.dod)));
    (M.unionsOf.get(pid) || []).forEach(function (u) {
      var partner = M.byId.get(otherIn(u, pid));
      var who = partner ? plainName(partner) : 'Partner not recorded';
      dl.appendChild(detailRow('Married', who + ' (' + (fmtDate(u.marriage_date) || 'date not recorded') + ')'));
    });
    box.appendChild(dl);

    var notes = str(p.notes);
    var nb = el('div', 'detail-notes');
    nb.appendChild(el('h3', null, 'Notes'));
    nb.appendChild(el('p', notes ? null : 'none', notes || 'Not recorded'));
    box.appendChild(nb);
  }

  function openPanel() {
    var p = M && M.byId.get(focusId);
    var box = $('#detail');
    if (!p || !box) return;
    fillDetail(p);
    box.classList.add('open');
    box.setAttribute('aria-hidden', 'false');
    panelOpen = true;
    var c = $('#detail-close');
    if (c) c.focus();
  }

  function closePanel(returnFocus) {
    var box = $('#detail');
    if (!box) return;
    box.classList.remove('open');
    box.setAttribute('aria-hidden', 'true');
    if (panelOpen && returnFocus) {
      var card = $('#stage .card.focus');
      if (card) card.focus();
    }
    panelOpen = false;
  }

  /* ---------- render ---------- */

  function buildFocus(p, down) {
    var pid = str(p.person_id);
    var unions = M.unionsOf.get(pid) || [];
    var right = [], left = [];
    unions.forEach(function (u, i) { (i % 2 === 0 ? right : left).push(u); });
    var seq = left.reverse().concat([null], right);   // null marks the selected person

    var group = el('div', 'focus-group');
    var focusCard = makeCard(p, 'focus');
    var items = [];
    seq.forEach(function (u) {
      if (u === null) { group.appendChild(focusCard); return; }
      var partnerId = otherIn(u, pid);
      var partner = partnerId ? M.byId.get(partnerId) : null;
      var card = null;
      if (partner) { card = makeCard(partner, 'partner', u); group.appendChild(card); }
      items.push({ union: u, partnerCard: card });
    });

    items.forEach(function (it) {
      var ks = orderPeople(M.kids.get(str(it.union.union_id)) || []);
      var cards = ks.map(function (k) { return makeCard(k, 'kid'); });
      pending.push({ anchor: [focusCard, it.partnerCard].filter(Boolean), kids: cards });
      if (cards.length) {
        var g = el('div', 'kidgroup');
        cards.forEach(function (c) { g.appendChild(c); });
        down.appendChild(g);
      }
    });
    if (!down.children.length) {
      down.appendChild(placeholder(unions.length ? 'No children recorded' : 'No partner or children recorded'));
    }
    return { group: group, focusCard: focusCard };
  }

  function render(pid) {
    var stage = $('#stage');
    stage.replaceChildren();
    pending = [];
    cmp = null;
    var p = M.byId.get(pid);
    if (!p) { stage.appendChild(el('p', 'empty', 'That person is not in the file.')); closePanel(); return; }
    focusId = pid;
    closePanel();
    document.title = plainName(p) + ' \u2013 Family tree';

    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'links');
    svg.setAttribute('aria-hidden', 'true');
    var up = el('div', 'row row-up'), mid = el('div', 'row row-mid'), down = el('div', 'row row-down');
    stage.append(svg, up, mid, down);

    // parents
    var pu = M.uById.get(str(p.parent_union_id));
    var parentCards = [];
    if (pu) {
      var couple = el('div', 'couple');
      [pu.person1_id, pu.person2_id].map(str).filter(Boolean).forEach(function (id) {
        var pp = M.byId.get(id);
        if (pp) { var c = makeCard(pp, 'parent', pu); couple.appendChild(c); parentCards.push(c); }
      });
      if (parentCards.length) up.appendChild(couple);
    }
    if (!parentCards.length) up.appendChild(placeholder(upNote(p)));

    // focus row: siblings in order, selected person (with partners) in their place
    var f = buildFocus(p, down);
    var sibCards = [];
    var sibs = pu ? orderPeople(M.kids.get(str(pu.union_id)) || []) : [];
    var placed = false;
    sibs.forEach(function (s) {
      if (str(s.person_id) === pid) { mid.appendChild(f.group); placed = true; }
      else { var c = makeCard(s, 'sib'); mid.appendChild(c); sibCards.push(c); }
    });
    if (!placed) mid.appendChild(f.group);

    if (parentCards.length) {
      pending.push({ anchor: parentCards, kids: sibCards.concat([f.focusCard]) });
    }

    requestAnimationFrame(function () { draw(); centerOn(f.focusCard); });
    if (document.fonts && document.fonts.ready) document.fonts.ready.then(draw);
  }

  /* ---------- connectors ---------- */

  function draw() {
    var stage = $('#stage');
    var svg = stage && stage.querySelector('svg.links');
    if (!svg) return;
    var sr = stage.getBoundingClientRect();
    svg.setAttribute('viewBox', '0 0 ' + sr.width + ' ' + sr.height);

    function box(c) {
      var r = c.getBoundingClientRect();
      var o = { l: r.left - sr.left, r: r.right - sr.left, t: r.top - sr.top, b: r.bottom - sr.top };
      o.cx = (o.l + o.r) / 2; o.cy = (o.t + o.b) / 2;
      return o;
    }

    var d = '';
    pending.forEach(function (job) {
      var A = job.anchor.map(box).sort(function (a, b) { return a.l - b.l; });
      var ax, ay;
      if (A.length > 1) {
        ay = (A[0].cy + A[1].cy) / 2;
        ax = (A[0].r + A[1].l) / 2;
        d += 'M' + A[0].r + ' ' + ay + 'H' + A[1].l;
      } else {
        ax = A[0].cx; ay = A[0].b;
      }
      var K = job.kids.map(box);
      if (!K.length) return;
      var bottom = Math.max.apply(null, A.map(function (a) { return a.b; }));
      var top = Math.min.apply(null, K.map(function (k) { return k.t; }));
      var busY = bottom + (top - bottom) / 2;
      var xs = K.map(function (k) { return k.cx; }).concat([ax]);
      d += 'M' + ax + ' ' + ay + 'V' + busY;
      d += 'M' + Math.min.apply(null, xs) + ' ' + busY + 'H' + Math.max.apply(null, xs);
      K.forEach(function (k) { d += 'M' + k.cx + ' ' + busY + 'V' + k.t; });
    });

    svg.replaceChildren();
    var path = document.createElementNS(NS, 'path');
    path.setAttribute('d', d);
    svg.appendChild(path);
  }

  function centerOn(card) {
    var vp = $('#viewport');
    if (!vp || !card) return;
    var vr = vp.getBoundingClientRect(), cr = card.getBoundingClientRect();
    vp.scrollLeft += (cr.left + cr.width / 2) - (vr.left + vr.width / 2);
  }

  /* ---------- compare mode ---------- */

  function showBanner(text, buttons, extra) {
    var b = $('#compare-bar');
    if (!b) return;
    b.replaceChildren();
    b.appendChild(el('span', 'compare-text', text));
    if (extra) b.appendChild(el('span', 'compare-extra', extra));   // hidden on phones
    buttons.forEach(function (x) {
      var btn = el('button', 'link-button', x.label);
      btn.type = 'button';
      btn.addEventListener('click', x.fn);
      b.appendChild(btn);
    });
    b.hidden = false;
  }

  function hideBanner() {
    var b = $('#compare-bar');
    if (b) { b.hidden = true; b.replaceChildren(); }
    var s = $('#search');
    if (s) s.placeholder = 'Find a person';
  }

  function waitingBanner(a, note) {
    showBanner(note || ('Comparing ' + plainName(a) + ' with\u2026'),
      [{ label: 'Cancel', fn: cancelCompare }],
      note ? '' : 'Select a card or use Find a person to choose the second person.');
  }

  function startCompare(pid) {
    var a = M && M.byId.get(pid);
    if (!a) return;
    if (cmp) {                       // coming from a result: show the tree again, same person
      history.replaceState(null, '', location.pathname + location.search + '#' + pid);
      render(pid);
    }
    closePanel();
    compareFrom = pid;
    $('#search').placeholder = 'Find the second person';
    waitingBanner(a);
  }

  function cancelCompare() {
    compareFrom = null;
    hideBanner();
  }

  function pickSecond(bid) {
    var aid = compareFrom || (cmp && cmp.a);
    if (!aid || !bid) return;
    if (bid === aid) {
      waitingBanner(M.byId.get(aid), 'Choose someone other than ' + plainName(M.byId.get(aid)) + ' as the second person.');
      return;
    }
    go(aid + '~' + bid);
  }

  function showCompare(aid, bid) {
    var A = M.byId.get(aid), B = M.byId.get(bid);
    closePanel();
    compareFrom = null;
    focusId = null;
    cmp = { a: aid, b: bid, res: Relate.find(window.familyIndex, aid, bid), i: 0 };
    document.title = plainName(A) + ' and ' + plainName(B) + ' \u2013 Family tree';
    $('#search').placeholder = 'Compare ' + plainName(A) + ' with someone else';
    showBanner(plainName(A) + ' and ' + plainName(B),
      [{ label: 'Change second person', fn: function () { startCompare(aid); } },
       { label: 'Back to tree', fn: function () { go(aid); } }]);
    renderResult();
  }

  function gens(n) { return n + (n === 1 ? ' generation' : ' generations'); }

  /* ---------- path picture ---------- */

  // One card on the path. kind: 'a' or 'b' for the two chosen people, else null.
  // tagText is the small badge above the name (A, B or Common ancestor).
  function pathCard(id, kind, tagText) {
    var p = M.byId.get(id);
    var card = makeCard(p, 'path');
    if (kind) card.classList.add('path-' + kind);
    var gen = str(p.generation);
    if (gen) card.appendChild(el('span', 'sub gen', gen));
    if (tagText) card.insertBefore(el('span', 'tag tag-' + (kind || 'anc'), tagText), card.firstChild);
    return card;
  }

  // The step between two cards. In the horizontal layout it is a labelled line;
  // in the vertical (phone) layout the same element turns on its side with CSS.
  function connector(type) {
    var c = el('div', 'conn' + (type === 'marriage' ? ' conn-marriage' : ''));
    c.appendChild(el('span', 'conn-label', type === 'up' ? '\u2191 parent' : type === 'down' ? '\u2193 child' : 'married'));
    c.appendChild(el('i'));
    return c;
  }

  function firstName(p) { return str(p.first_name) || 'Unnamed'; }

  // The common ancestor (or couple) at the top of a blood connection.
  function ancestorBlock(c) {
    var n = c.nodes, last = n.length - 1, pk = c.peaks[0], i = pk.index;
    var kind = i === 0 ? 'a' : i === last ? 'b' : null;
    var top = el('div', 'path-anc');
    if (!kind) top.appendChild(el('span', 'tag tag-anc', pk.partnerId ? 'Common ancestors' : 'Common ancestor'));
    var cards = el('div', 'path-anc-cards');
    cards.appendChild(pathCard(n[i], kind, kind ? kind.toUpperCase() : null));
    if (pk.partnerId && M.byId.has(pk.partnerId)) cards.appendChild(pathCard(pk.partnerId, null, null));
    top.appendChild(cards);
    return top;
  }

  // A dashed chip such as "+2 siblings". Selecting it shows those people, faded, in place.
  function chipFor(list, one, many, row) {
    if (!list.length) return null;
    var sorted = orderPeople(list), n = sorted.length;
    var word = n === 1 ? one : many;
    var box = el('div', 'chip-box');
    var chip = el('button', 'chip', '+' + n + ' ' + word);
    chip.type = 'button';
    chip.setAttribute('aria-expanded', 'false');
    var panel = el('div', 'fade-list' + (row ? ' fade-row' : ''));
    panel.hidden = true;
    sorted.forEach(function (p) {
      var card = pathCard(str(p.person_id), null, null);
      card.classList.add('fade');
      panel.appendChild(card);
    });
    chip.addEventListener('click', function () {
      var open = panel.hidden;
      panel.hidden = !open;
      chip.setAttribute('aria-expanded', String(open));
      chip.textContent = (open ? 'Hide ' : '+') + n + ' ' + word;
    });
    box.append(chip, panel);
    return box;
  }

  // The common ancestor's other children (everyone below them who is not on the path).
  function otherChildren(peakId, onPath) {
    var seen = new Set(), out = [];
    (M.unionsOf.get(peakId) || []).forEach(function (u) {
      (M.kids.get(str(u.union_id)) || []).forEach(function (k) {
        var id = str(k.person_id);
        if (!onPath.has(id) && !seen.has(id)) { seen.add(id); out.push(k); }
      });
    });
    return out;
  }

  function siblingsOffPath(id, onPath) {
    var uid = str(M.byId.get(id).parent_union_id);
    return (M.kids.get(uid) || []).filter(function (s) { return !onPath.has(str(s.person_id)); });
  }

  // "On the tree" view: the same path in the family layout, path bold, everyone else
  // folded into chips. Only for connections through parents and children.
  function renderTree(wrap, c) {
    var n = c.nodes, last = n.length - 1, pk = c.peaks[0], i = pk.index;
    var aId = n[0], bId = n[last], onPath = new Set(n);
    var pic = el('div', 'path-pic tree-pic');
    var top = ancestorBlock(c);
    var others = chipFor(otherChildren(n[i], onPath), 'other child', 'other children', true);
    if (others) top.appendChild(others);
    pic.appendChild(top);

    var sides = [n.slice(0, i).reverse(), n.slice(i + 1)].filter(function (ids) { return ids.length; });
    if (sides.length) {
      pic.appendChild(el('div', 'path-drop'));
      var cols = el('div', 'tcols');
      sides.forEach(function (ids) {
        var endId = ids[ids.length - 1];
        var col = el('div', 'tcol side-' + (endId === aId ? 'a' : 'b'));
        col.appendChild(el('div', 'branch-label', firstName(M.byId.get(endId)) + '\u2019s side'));
        ids.forEach(function (id, j) {
          col.appendChild(el('div', 'tline'));
          var k = id === aId ? 'a' : id === bId ? 'b' : null;
          var card = pathCard(id, k, k ? k.toUpperCase() : null);
          card.classList.add('on-path');
          var level = el('div', 'tlevel');
          level.appendChild(card);
          if (j > 0) {
            var cb = chipFor(siblingsOffPath(id, onPath), 'sibling', 'siblings', false);
            if (cb) level.appendChild(cb);
          }
          col.appendChild(level);
        });
        cols.appendChild(col);
      });
      pic.appendChild(cols);
    }
    wrap.appendChild(pic);
  }

  // Connection that includes a marriage: one chain in path order, with the
  // marriage step drawn differently from parent and child steps.
  function renderLinear(wrap, c) {
    var n = c.nodes, last = n.length - 1;
    var peakAt = {};
    c.peaks.forEach(function (pk) { peakAt[pk.index] = pk; });
    var pic = el('div', 'path-pic path-linear');
    var side = el('div', 'branch-wrap');
    var row = el('div', 'branch');
    n.forEach(function (id, i) {
      var kind = i === 0 ? 'a' : i === last ? 'b' : null;
      var tag = kind ? kind.toUpperCase() : (peakAt[i] ? 'Common ancestor' : null);
      var card = pathCard(id, kind, tag);
      var pk = peakAt[i];
      if (pk && !kind && pk.partnerId && M.byId.get(pk.partnerId)) card.appendChild(el('span', 'sub', 'with ' + plainName(M.byId.get(pk.partnerId))));
      row.appendChild(card);
      if (i < c.edges.length) row.appendChild(connector(c.edges[i].type));
    });
    side.appendChild(row);
    pic.appendChild(side);
    wrap.appendChild(pic);
  }

  function noConnectionText(res, A, B) {
    var a = plainName(A), b = plainName(B);
    if (res.reason === 'a-not-linked') return a + ' has no parents, partner or children recorded in this file, so no route can be found.';
    if (res.reason === 'b-not-linked') return b + ' has no parents, partner or children recorded in this file, so no route can be found.';
    if (res.reason === 'neither-linked') return 'Neither person has parents, partner or children recorded in this file.';
    return 'These two people are not linked to the same family in this file.';
  }

  function generationFacts(c, A, B) {
    if (!SHOW_GENERATION_FACTS || c.marriages || c.peaks.length !== 1) return '';
    var pk = c.peaks[0];
    var part = function (p, n) { return plainName(p) + (n ? ': ' + gens(n) + ' below the common ancestor' + (pk.partnerId ? 's' : '') : ' is the common ancestor'); };
    return part(A, pk.up) + '. ' + part(B, pk.down) + '.';
  }

  function renderResult() {
    var stage = $('#stage');
    stage.replaceChildren();
    pending = [];
    var res = cmp.res, A = M.byId.get(cmp.a), B = M.byId.get(cmp.b);
    var wrap = el('section', 'compare-result');
    stage.appendChild(wrap);

    if (!res.connected) {
      wrap.appendChild(el('h2', null, 'No connection found in this file'));
      wrap.appendChild(el('p', 'compare-note', noConnectionText(res, A, B)));
      return;
    }

    var n = res.connections.length, c = res.connections[cmp.i];
    wrap.appendChild(el('h2', null, 'How ' + plainName(A) + ' and ' + plainName(B) + ' are connected'));

    if (n > 1) {
      var nav = el('div', 'compare-nav');
      var prev = el('button', 'btn-small', 'Previous');
      var next = el('button', 'btn-small', 'Next');
      prev.type = next.type = 'button';
      prev.addEventListener('click', function () { cmp.i = (cmp.i + n - 1) % n; renderResult(); });
      next.addEventListener('click', function () { cmp.i = (cmp.i + 1) % n; renderResult(); });
      nav.append(prev, el('span', null, 'Connection ' + (cmp.i + 1) + ' of ' + n), next);
      wrap.appendChild(nav);
    }

    var steps = c.length + (c.length === 1 ? ' step' : ' steps');
    wrap.appendChild(el('p', 'compare-note', steps + (c.marriages ? ', including a marriage.' : ', through parents and children only.')));
    var facts = generationFacts(c, A, B);
    if (facts) wrap.appendChild(el('p', 'compare-note', facts));

    var blood = !c.marriages && c.peaks.length === 1;
    if (blood) renderTree(wrap, c);
    else renderLinear(wrap, c);

    var legend = blood
      ? 'A and B mark the two people. The path is bold and everyone else is faded. Select a dashed chip to show the people it holds.'
      : 'A and B mark the two people. A plain line is a parent or child step. A double red line is a marriage.';
    wrap.appendChild(el('p', 'path-legend', legend));
  }

  /* ---------- search ---------- */

  function searchLabel(p, counts) {
    var base = plainName(p);
    if (counts[base] < 2) return base;
    var pid = str(p.person_id);
    var pu = M.uById.get(str(p.parent_union_id));
    if (pu) {
      var names = [pu.person1_id, pu.person2_id].map(str).map(function (id) {
        var pp = M.byId.get(id); return pp ? str(pp.first_name) : '';
      }).filter(Boolean);
      if (names.length) return base + ' (child of ' + names.join(' & ') + ')';
    }
    var us = M.unionsOf.get(pid) || [];
    if (us.length) {
      var o = M.byId.get(otherIn(us[0], pid));
      if (o) return base + ' (partner of ' + plainName(o) + ')';
    }
    return base;
  }

  var searchLookup = new Map();
  var searchBound = false;

  function fillSearch() {
    var counts = {};
    M.people.forEach(function (p) { var n = plainName(p); counts[n] = (counts[n] || 0) + 1; });
    var list = $('#people-list');
    searchLookup = new Map();
    list.replaceChildren();
    M.people.forEach(function (p) {
      var label = searchLabel(p, counts);
      if (searchLookup.has(label)) label += ' #' + (searchLookup.size + 1);
      searchLookup.set(label, str(p.person_id));
      var o = document.createElement('option');
      o.value = label;
      list.appendChild(o);
    });
    var input = $('#search');
    input.value = '';
    if (!searchBound) {
      searchBound = true;
      input.addEventListener('change', function () {
        var id = searchLookup.get(input.value);
        if (id) {
          if (compareFrom || cmp) pickSecond(id); else go(id);
          input.value = ''; input.blur();
        }
      });
    }
  }

  /* ---------- routing and start ---------- */

  function go(pid) {
    if (location.hash.slice(1) === pid) route();
    else location.hash = pid;
  }

  function defaultStart() {
    for (var i = 0; i < M.people.length; i++) {
      var p = M.people[i];
      if (str(p.tree_role).toLowerCase() === 'lineage' && !str(p.parent_union_id) &&
          (M.unionsOf.get(str(p.person_id)) || []).length) return str(p.person_id);
    }
    return M.people.length ? str(M.people[0].person_id) : '';
  }

  function route() {
    if (!M) return;
    var h = decodeURIComponent(location.hash.slice(1));
    var ids = h.split('~');
    if (ids.length === 2 && ids[0] !== ids[1] && M.byId.has(ids[0]) && M.byId.has(ids[1])) { showCompare(ids[0], ids[1]); return; }
    compareFrom = null;
    hideBanner();
    render(M.byId.has(h) ? h : defaultStart());
  }

  // Forget everything loaded: used by "Choose a different file".
  function reset() {
    M = null;
    pending = [];
    focusId = null;
    compareFrom = null;
    cmp = null;
    hideBanner();
    searchLookup = new Map();
    $('#stage').replaceChildren();
    $('#people-list').replaceChildren();
    $('#search').value = '';
    $('#count').textContent = '';
    closePanel();
    $('#detail').replaceChildren();
    window.familyIndex = null;
    document.title = 'Family tree';
    if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  }

  function start(idx) {
    window.familyIndex = idx;
    M = buildModel(idx);
    $('#count').textContent = M.people.length + ' people';
    fillSearch();
    route();
  }

  var resizeTimer;
  window.addEventListener('resize', function () { clearTimeout(resizeTimer); resizeTimer = setTimeout(draw, 120); });
  window.addEventListener('hashchange', route);
  document.addEventListener('click', function (e) {
    var t = e.target;
    var card = t.closest && t.closest('#stage .card');
    if (card) {
      if (compareFrom) { pickSecond(card.dataset.pid); return; }
      if (card.dataset.pid === focusId) { if (panelOpen) closePanel(); else openPanel(); }
      else go(card.dataset.pid);
      return;
    }
    if (t.closest && t.closest('#detail')) return;
    closePanel();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (panelOpen) closePanel(true);
    else if (compareFrom) cancelCompare();
  });

  window.FamilyTree = { start: start, reset: reset, render: render, redraw: draw, closePanel: closePanel, get focusId() { return focusId; } };
})();

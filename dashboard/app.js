// Token Launch Radar's dashboard. It reads window.RADAR, which main.ts writes to data.js beside
// dashboard/, and renders the ranked board, live filters, sortable columns and a per-protocol detail
// panel with the value model's own factors and the protocol's full farm plan. No network, no
// framework: every byte it shows is already in the data file.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA || !Array.isArray(DATA.rows)) return;

  var ALL = DATA.rows;
  var state = {
    q: '',
    category: 'all',
    chain: 'all',
    watchOnly: false,
    sort: 'implied_value_usd',
    dir: -1,
    selected: null
  };

  var rowsBody = document.getElementById('rows');
  var countEl = document.getElementById('count');
  var emptyEl = document.getElementById('empty');
  var qEl = document.getElementById('q');
  var catEl = document.getElementById('category');
  var chainEl = document.getElementById('chain');
  var watchEl = document.getElementById('watch');
  var sortEl = document.getElementById('sort');
  var detailEl = document.getElementById('detail');
  var backdropEl = document.getElementById('backdrop');

  var NUMERIC = { rank: 1, tvl_usd: 1, change_7d: 1, age_days: 1, implied_value_usd: 1 };

  function esc(value) {
    return String(value).replace(/[&<>"']/g, function (ch) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch];
    });
  }

  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    var a = Math.abs(n);
    if (a >= 1e12) return '$' + (n / 1e12).toFixed(2) + 'T';
    if (a >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (a >= 1e6) return '$' + (n / 1e6).toFixed(2) + 'M';
    if (a >= 1e3) return '$' + (n / 1e3).toFixed(1) + 'K';
    return '$' + Math.round(n);
  }

  function fmtFullUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return '$' + Math.round(n).toLocaleString('en-US');
  }

  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }

  function fmtAge(days) {
    if (days === null || days === undefined || !isFinite(days)) return 'n/a';
    return (days / 365).toFixed(1) + 'y';
  }

  function pctClass(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'num-muted';
    return n > 0 ? 'pos' : n < 0 ? 'neg' : 'num-muted';
  }

  // ---------------------------------------------------------------- options
  function fillSelect(select, values, allLabel) {
    var html = ['<option value="all">' + esc(allLabel) + '</option>'];
    values.forEach(function (v) {
      html.push('<option value="' + esc(v) + '">' + esc(v) + '</option>');
    });
    select.innerHTML = html.join('');
  }

  function uniqueSorted(values) {
    var seen = {};
    values.forEach(function (v) {
      if (v) seen[v] = 1;
    });
    return Object.keys(seen).sort(function (a, b) {
      return a.localeCompare(b);
    });
  }

  fillSelect(catEl, uniqueSorted(ALL.map(function (r) { return r.category; })), 'All categories');
  fillSelect(
    chainEl,
    uniqueSorted(
      ALL.reduce(function (acc, r) {
        (r.chains || []).forEach(function (c) { acc.push(c); });
        return acc;
      }, [])
    ),
    'All chains'
  );

  var watchCount = ALL.filter(function (r) { return r.on_watchlist; }).length;
  document.getElementById('asof').textContent =
    'Sealed DefiLlama snapshot as of ' + DATA.as_of + ' · ' + ALL.length +
    ' ranked rows · watchlist floor ' + fmtUsd(DATA.floor_usd) + ' (' + watchCount + ' slugs)';

  if (DATA.model_validation) {
    var mv = DATA.model_validation;
    var folds = (mv.folds || []).map(function (f) {
      return f.name + ': MAE ' + fmtUsd(f.mae_usd) + ' (' + (f.mae_pct * 100).toFixed(1) + '%, n=' + f.n + ')';
    }).join(' · ');
    var vtext = 'Model validation (held-out, ' + mv.split + '): mean MAE ' + fmtUsd(mv.mean_mae_usd) +
      ' (' + (mv.mean_mae_pct * 100).toFixed(1) + '%) over ' + mv.n + ' token-bearing protocols — ' + folds + '.';
    var vel = document.getElementById('validation');
    if (vel) vel.textContent = vtext;
    var vf = document.getElementById('validation-foot');
    if (vf) vf.textContent = vtext;
  }
  if (DATA.integrity) {
    var ig = DATA.integrity;
    var itext = ig.accounted + ' of ' + ig.total + ' protocols accounted for: ' + ig.on_board +
      ' on board, ' + ig.stripped + ' stripped, ' + ig.not_pre_token + ' not pre-token.';
    var iel = document.getElementById('accounting');
    if (iel) iel.textContent = itext;
  }

  // ---------------------------------------------------------------- sorting
  function defaultDir(key) {
    return NUMERIC[key] ? -1 : 1;
  }

  function sortValue(row, key) {
    if (key === 'name' || key === 'category') return (row[key] || '').toLowerCase();
    if (key === 'change_7d') return row.change_7d === null || row.change_7d === undefined ? -Infinity : row.change_7d;
    var v = row[key];
    return typeof v === 'number' ? v : 0;
  }

  function compare(a, b, key, dir) {
    var av = sortValue(a, key);
    var bv = sortValue(b, key);
    if (av < bv) return -1 * dir;
    if (av > bv) return 1 * dir;
    if (b.implied_value_usd !== a.implied_value_usd) return b.implied_value_usd - a.implied_value_usd;
    return a.slug < b.slug ? -1 : a.slug > b.slug ? 1 : 0;
  }

  function updateHeaders() {
    var buttons = document.querySelectorAll('th button[data-sort]');
    for (var i = 0; i < buttons.length; i++) {
      var b = buttons[i];
      var active = b.getAttribute('data-sort') === state.sort;
      b.textContent = b.getAttribute('data-label') + (active ? (state.dir === -1 ? ' ▼' : ' ▲') : '');
      b.className = active ? 'active' : '';
    }
    sortEl.value = state.sort;
  }

  function setSort(key, dir) {
    if (dir === undefined) dir = state.sort === key ? -state.dir : defaultDir(key);
    state.sort = key;
    state.dir = dir;
    updateHeaders();
    render();
  }

  // ---------------------------------------------------------------- filtering
  function visibleRows() {
    var q = state.q.trim().toLowerCase();
    var out = ALL.filter(function (r) {
      if (state.watchOnly && !r.on_watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && (r.chains || []).indexOf(state.chain) === -1) return false;
      if (q) {
        var hay = (r.name + ' ' + r.slug + ' ' + (r.category || '') + ' ' + (r.chains || []).join(' ')).toLowerCase();
        if (hay.indexOf(q) === -1) return false;
      }
      return true;
    });
    out.sort(function (a, b) { return compare(a, b, state.sort, state.dir); });
    return out;
  }

  // ---------------------------------------------------------------- table
  function chainsHtml(chains) {
    var list = chains || [];
    if (list.length === 0) return '<span class="num-muted">—</span>';
    var shown = list.slice(0, 2).map(function (c) {
      return '<span class="chip">' + esc(c) + '</span>';
    });
    if (list.length > 2) shown.push('<span class="chip more">+' + (list.length - 2) + '</span>');
    return '<div class="chips">' + shown.join('') + '</div>';
  }

  function rowHtml(r) {
    var changeClass = pctClass(r.change_7d);
    return (
      '<tr class="row" data-slug="' + esc(r.slug) + '" tabindex="0">' +
      '<td class="rank">#' + r.rank + '</td>' +
      '<td><span class="proto-name">' + esc(r.name) + '</span><span class="slug">' + esc(r.slug) + '</span></td>' +
      '<td class="cat col-cat">' + esc(r.category || '—') + '</td>' +
      '<td class="col-chains">' + chainsHtml(r.chains) + '</td>' +
      '<td class="num">' + fmtUsd(r.tvl_usd) + '</td>' +
      '<td class="num ' + changeClass + '">' + fmtPct(r.change_7d) + '</td>' +
      '<td class="num ' + (r.age_days > 0 ? '' : 'num-muted') + '">' + fmtAge(r.age_days) + '</td>' +
      '<td class="num"><span class="implied">' + fmtUsd(r.implied_value_usd) + '<small>model claim</small></span></td>' +
      '<td><button type="button" class="farm-btn" data-slug="' + esc(r.slug) + '" aria-label="Open the farm plan for ' +
      esc(r.name) + '">Farm</button></td>' +
      '</tr>'
    );
  }

  function render() {
    var rows = visibleRows();
    rowsBody.innerHTML = rows.map(rowHtml).join('');
    emptyEl.hidden = rows.length !== 0;
    countEl.innerHTML =
      'Showing <strong>' + rows.length + '</strong> of ' + ALL.length + ' protocols' +
      (rows.length === ALL.length ? '' : ' (filtered)');
  }

  // ---------------------------------------------------------------- detail
  function splitStep(step) {
    var m = String(step).match(/^(.*?)\s*Cost:\s*(.*?)\s*Time:\s*(.*)$/);
    if (!m) return { text: step, meta: '' };
    return { text: m[1], meta: 'Cost: ' + m[2] + ' · Time: ' + m[3] };
  }

  function openDetail(slug, focusFarm) {
    var row = null;
    for (var i = 0; i < ALL.length; i++) {
      if (ALL[i].slug === slug) { row = ALL[i]; break; }
    }
    if (!row) return;
    state.selected = slug;

    var badge = row.on_watchlist
      ? '<span class="badge watch">On the watchlist</span>'
      : '<span class="badge below">Below watchlist floor</span>';

    var steps = (row.farm_steps || []).map(function (step) {
      var parts = splitStep(step);
      return '<li>' + esc(parts.text) + (parts.meta ? '<span class="cost">' + esc(parts.meta) + '</span>' : '') + '</li>';
    }).join('');

    detailEl.innerHTML =
      '<div class="detail-head"><div><h2>' + esc(row.name) + '</h2>' +
      '<span class="slug">' + esc(row.slug) + (row.category ? ' · ' + esc(row.category) : '') + '</span></div>' +
      '<button type="button" class="close" aria-label="Close the detail view">×</button></div>' +
      '<div class="badges">' + badge + '<span class="badge">Rank #' + row.rank + '</span>' +
      '<span class="badge">' + esc((row.chains || []).join(' · ') || 'chain not recorded') + '</span></div>' +
      '<div class="stat-grid">' +
      '<div class="stat"><div class="k">TVL</div><div class="v">' + fmtFullUsd(row.tvl_usd) + '</div></div>' +
      '<div class="stat"><div class="k">7d change</div><div class="v ' + pctClass(row.change_7d) + '">' +
      fmtPct(row.change_7d) + '</div></div>' +
      '<div class="stat"><div class="k">Age since listing</div><div class="v">' + fmtAge(row.age_days) +
      ' <span class="num-muted">(' + row.age_days + ' days)</span></div></div>' +
      '<div class="stat"><div class="k">Implied value</div><div class="v cyan">' +
      fmtFullUsd(row.implied_value_usd) + '</div></div>' +
      '<div class="stat"><div class="k">Net value / hour</div><div class="v cyan">' +
      fmtFullUsd(row.farm_net_value_per_hour_usd) + '</div></div>' +
      '</div>' +
      '<div class="breakdown"><h3>How the value is built</h3>' +
      '<div class="eq"><span class="factor">TVL <b>' + fmtFullUsd(row.tvl_usd) + '</b></span>' +
      '<span class="op">×</span><span class="factor">peer ratio <b>' + row.peer_ratio.toFixed(2) + '</b></span>' +
      '<span class="op">×</span><span class="factor">age factor <b>' + row.age_factor.toFixed(3) + '</b></span>' +
      '<span class="op">×</span><span class="factor">growth factor <b>' + row.growth_factor.toFixed(3) + '</b></span>' +
      '<span class="op">=</span><span class="result">' + fmtUsd(row.implied_value_usd) + '</span></div>' +
      '<p class="model-foot">The peer ratio is the median market-cap-to-TVL ratio of protocols in the same category that already trade (' +
      (row.category ? esc(row.category) : 'no category recorded') +
      '). The age factor rises with the ' + row.age_days + ' days since DefiLlama began tracking it; the growth factor prices its 7-day TVL change, clamped to -50% to +150%. Every figure comes from the sealed snapshot.</p></div>' +
      (row.integrity_flags && row.integrity_flags.length ? '<p class="note"><strong>Integrity flags:</strong> ' + esc(row.integrity_flags.join(', ')) + '.</p>' : '') +
      '<p class="note"><strong>Records no token (per DefiLlama).</strong> That is DefiLlama\'s record at ' + esc(DATA.as_of) +
      ', not proof that no token exists. The implied value is this board\'s own claim, never a price or a promise.</p>' +
      '<section class="farm" id="farm-plan"><h3>Farm plan</h3><ol>' + steps + '</ol></section>';

    detailEl.hidden = false;
    backdropEl.hidden = false;
    var close = detailEl.querySelector('.close');
    if (close) close.addEventListener('click', closeDetail);
    if (focusFarm) {
      var farm = document.getElementById('farm-plan');
      if (farm) farm.scrollIntoView({ block: 'start' });
      else detailEl.scrollTop = detailEl.scrollHeight;
    } else {
      detailEl.scrollTop = 0;
    }
  }

  function closeDetail() {
    state.selected = null;
    detailEl.hidden = true;
    backdropEl.hidden = true;
  }

  // ---------------------------------------------------------------- events
  qEl.addEventListener('input', function () {
    state.q = qEl.value;
    render();
  });
  catEl.addEventListener('change', function () {
    state.category = catEl.value;
    render();
  });
  chainEl.addEventListener('change', function () {
    state.chain = chainEl.value;
    render();
  });
  watchEl.addEventListener('change', function () {
    state.watchOnly = watchEl.checked;
    render();
  });
  sortEl.addEventListener('change', function () {
    setSort(sortEl.value, defaultDir(sortEl.value));
  });

  var headers = document.querySelectorAll('th button[data-sort]');
  for (var h = 0; h < headers.length; h++) {
    headers[h].addEventListener('click', function () {
      setSort(this.getAttribute('data-sort'));
    });
  }

  rowsBody.addEventListener('click', function (event) {
    var farm = event.target.closest ? event.target.closest('.farm-btn') : null;
    if (farm) {
      event.stopPropagation();
      openDetail(farm.getAttribute('data-slug'), true);
      return;
    }
    var tr = event.target.closest ? event.target.closest('tr.row') : null;
    if (tr) openDetail(tr.getAttribute('data-slug'), false);
  });

  rowsBody.addEventListener('keydown', function (event) {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    var tr = event.target.closest ? event.target.closest('tr.row') : null;
    if (!tr) return;
    event.preventDefault();
    openDetail(tr.getAttribute('data-slug'), false);
  });

  backdropEl.addEventListener('click', closeDetail);
  document.addEventListener('keydown', function (event) {
    if (event.key === 'Escape' && !detailEl.hidden) closeDetail();
  });

  updateHeaders();
  render();
})();

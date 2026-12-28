// UI: screen rendering and event wiring. Mobile-first, no framework.
import * as store from './store.js';
import { getDivision, DIVISION_LIST } from './rules.js';
import { generateRotation, reallocateFromPeriod, validateRotation, availabilityFromWindow } from './rotation.js';
import { seasonStats, finalizedGameCount } from './stats.js';
import { assignPositions, POSITIONS, POSITION_LABELS, posLabel } from './positions.js';

// Labels used for the optional "preferred positions" tags on the roster.
const DEFAULT_POSITIONS = ['PG', 'SG', 'SF', 'PF', 'C'];

// ---- tiny DOM helpers ----
function el(tag, attrs = {}, children = []) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'html') n.innerHTML = v;
    else if (k === 'text') n.textContent = v;
    else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
    else if (v === true) n.setAttribute(k, '');
    else if (v !== false && v != null) n.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c == null || c === false) continue;
    n.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return n;
}
const $ = (sel) => document.querySelector(sel);

// Errors stay until tapped; confirmations fade. Screen readers announce both.
function toast(msg, { sticky = false } = {}) {
  const t = el('div', { class: 'toast' + (sticky ? ' error' : ''), role: sticky ? 'alert' : 'status', text: sticky ? msg + ' (tap to dismiss)' : msg });
  if (sticky) t.addEventListener('click', () => t.remove());
  else setTimeout(() => t.remove(), 1800);
  document.body.appendChild(t);
}

// Make a non-button element keyboard-operable (Enter/Space = click).
function activatable(node, label) {
  node.setAttribute('role', 'button');
  node.tabIndex = 0;
  if (label) node.setAttribute('aria-label', label);
  node.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); node.click(); }
  });
  return node;
}

// ---- bottom sheet ----
let sheetReturnFocus = null;
function openSheet(title, builder) {
  const root = $('#sheet-root');
  if (!root.firstChild) sheetReturnFocus = document.activeElement;
  const closeBtn = el('button', { class: 'btn sm ghost', text: 'Close', onclick: () => closeSheet() });
  const sheet = el('div', { class: 'sheet', role: 'dialog', 'aria-modal': 'true', 'aria-label': title, tabindex: '-1' }, [
    el('div', { class: 'row between sheet-head' }, [el('h3', { class: 'grow', text: title }), closeBtn]),
  ]);
  builder(sheet, closeSheet);
  const backdrop = el('div', { class: 'sheet-backdrop', onclick: (e) => { if (e.target === backdrop) closeSheet(); } }, [sheet]);
  root.innerHTML = '';
  root.appendChild(backdrop);
  sheet.focus();
}
function closeSheet() {
  $('#sheet-root').innerHTML = '';
  const f = sheetReturnFocus; sheetReturnFocus = null;
  if (f && f.isConnected) f.focus();
}
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && $('#sheet-root').firstChild) closeSheet();
});

// Reusable confirm dialog for destructive actions (matches the app's sheet UI).
function confirmAction({ title, message, confirmLabel = 'Delete', danger = true, onConfirm }) {
  openSheet(title, (sheet, close) => {
    if (message) sheet.appendChild(el('p', { class: 'muted', text: message }));
    sheet.appendChild(el('div', { class: 'stack', style: 'margin-top:14px' }, [
      el('button', { class: 'btn block ' + (danger ? 'danger-solid' : 'primary'), text: confirmLabel,
        onclick: () => { close(); onConfirm(); } }),
      el('button', { class: 'btn block ghost', text: 'Cancel', onclick: close }),
    ]));
  });
}

// ---- view state ----
let view = { tab: 'games', screen: 'list', gameId: null };
let livePeriod = 0;          // for live mode
let liveGameId = null;       // game the live state belongs to
let lastScreenKey = '';      // detects navigation vs. in-place re-render
let gameForm = null;         // transient new-game form state

export function mount() {
  store.setSaveErrorHandler(() => toast('Couldn’t save — storage full or unavailable. Your last change may be lost.', { sticky: true }));
  document.querySelectorAll('#tabbar .tab').forEach((btn) => {
    btn.addEventListener('click', () => go({ tab: btn.dataset.tab, screen: 'list', gameId: null }));
  });
  $('#teamChip').addEventListener('click', () => go({ tab: 'teams', screen: 'list', gameId: null }));
  render();
}

function go(next) {
  // Only opening a *different* game resets grid/live state, so a coach can
  // check the roster mid-game and come back to the same live period.
  if (next.gameId && next.gameId !== liveGameId) {
    gridSort = { key: 'name', dir: 'asc' };
    liveOn = false;
    livePeriod = 0;
    liveGameId = next.gameId;
  }
  view = { ...view, ...next };
  closeSheet();
  render();
}

function render() {
  renderHeader();
  document.querySelectorAll('#tabbar .tab').forEach((b) => b.classList.toggle('active', b.dataset.tab === view.tab));
  const team = store.getActiveTeam();
  const screen = $('#screen');
  const prevScroll = screen.scrollTop;
  screen.innerHTML = '';
  // Navigating resets scroll; re-rendering the same screen (sort, chip, sub) keeps it.
  // Restored after the content is appended (below) — an empty box clamps scrollTop to 0.
  const key = [view.tab, view.screen, view.gameId, liveOn, liveOn ? livePeriod : ''].join('|');
  const keep = key === lastScreenKey ? prevScroll : 0;
  lastScreenKey = key;
  renderInto(screen, team);
  screen.scrollTop = keep;
}

function renderInto(screen, team) {
  if (view.tab === 'teams') return screen.appendChild(screenTeams());
  // Backup doesn't need a team, and a fresh device has to be able to restore one.
  if (view.tab === 'backup') return screen.appendChild(screenBackup());
  if (!team) return screen.appendChild(emptyTeamPrompt());

  if (view.tab === 'roster') return screen.appendChild(screenRoster(team));
  if (view.tab === 'season') return screen.appendChild(screenSeason(team));

  // games tab
  if (view.screen === 'newgame') return screen.appendChild(screenNewGame(team));
  if (view.screen === 'rotation') {
    const g = team.games.find((x) => x.id === view.gameId);
    if (g) return screen.appendChild(screenRotation(team, g));
    view.screen = 'list';
  }
  return screen.appendChild(screenGames(team));
}

function renderHeader() {
  const team = store.getActiveTeam();
  const div = team ? getDivision(team.division) : null;
  $('#teamName').textContent = team ? team.name : 'Add a team';
  const divEl = $('#teamDivision');
  divEl.textContent = div ? div.name : '';
  divEl.className = 'badge' + (div ? ` div-${div.id}` : '');
}

function emptyTeamPrompt() {
  return el('div', { class: 'empty' }, [
    el('p', { text: store.getTeams().length ? 'All your teams are retired.' : 'No team yet.' }),
    el('button', { class: 'btn primary', text: store.getTeams().length ? 'Add or restore a team' : '+ Add your first team', onclick: () => go({ tab: 'teams' }) }),
  ]);
}

// ================= TEAMS =================
function screenTeams() {
  const wrap = el('div', {}, [el('h2', { text: 'Teams' })]);
  const teams = store.getTeams();
  const active = store.getActiveTeam();

  for (const t of teams.filter((x) => !x.retired)) {
    const div = getDivision(t.division);
    wrap.appendChild(el('div', { class: 'card team-card' }, [
      el('div', { class: 'name ellipsis', text: t.name }),
      el('div', { class: 'tag', text: `${div.name} · ${t.roster.length} players` }),
      el('div', { class: 'actions' }, [
        t.id === active?.id
          ? el('span', { class: 'btn sm primary static', text: 'Active' })
          : el('button', { class: 'btn sm', text: 'Use', onclick: () => { store.setActiveTeam(t.id); go({ tab: 'games', screen: 'list' }); } }),
        el('button', { class: 'btn sm', text: 'Edit', onclick: () => editTeamSheet(t) }),
      ]),
    ]));
  }

  // add-team form
  let name = '', division = DIVISION_LIST[0].id;
  const nameInput = el('input', { type: 'text', placeholder: 'Team name', oninput: (e) => (name = e.target.value) });
  const divSelect = el('select', { onchange: (e) => (division = e.target.value) },
    DIVISION_LIST.map((d) => el('option', { value: d.id }, [d.name])));
  wrap.appendChild(el('div', { class: 'card' }, [
    el('h3', { text: 'Add team' }),
    el('label', { class: 'field' }, [el('span', { text: 'Name' }), nameInput]),
    el('label', { class: 'field' }, [el('span', { text: 'Division' }), divSelect]),
    el('button', { class: 'btn primary block', text: '+ Add team', onclick: () => {
      if (!name.trim()) return toast('Enter a team name');
      store.addTeam(name, division);
      go({ tab: 'roster', screen: 'list' });
    } }),
  ]));

  const retired = teams.filter((x) => x.retired);
  if (retired.length) wrap.appendChild(el('h3', { text: 'Retired teams' }));
  for (const t of retired) {
    wrap.appendChild(el('div', { class: 'card team-card' }, [
      el('div', { class: 'name ellipsis', text: t.name }),
      el('div', { class: 'tag', text: `${getDivision(t.division).name} · ${plural(finalizedGameCount(t), 'finalized game')}` }),
      el('div', { class: 'actions' }, [
        el('button', { class: 'btn sm', text: 'Season totals', onclick: () => openSheet(t.name, (sheet) => sheet.appendChild(screenSeason(t))) }),
        el('button', { class: 'btn sm', text: 'Restore', onclick: () => { store.restoreTeam(t.id); render(); toast('Team restored'); } }),
      ]),
    ]));
  }
  return wrap;
}

function editTeamSheet(t) {
  let name = t.name;
  openSheet('Edit team', (sheet, close) => {
    const nameInput = el('input', { type: 'text', value: name, placeholder: 'Team name', oninput: (e) => (name = e.target.value) });
    sheet.append(
      el('label', { class: 'field' }, [el('span', { text: 'Name' }), nameInput]),
      el('button', { class: 'btn primary block', text: 'Save', onclick: () => {
        if (!name.trim()) return toast('Enter a team name');
        store.updateTeam(t.id, { name: name.trim() });
        close(); render();
      } }),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn block', text: 'Retire team', onclick: () => confirmAction({
        title: `Retire team “${t.name}”?`,
        message: 'For a season that has ended. The team moves to Retired teams with its roster, games and season totals, and you can restore it any time.',
        confirmLabel: 'Retire team',
        danger: false,
        onConfirm: () => { store.retireTeam(t.id); render(); toast('Team retired'); },
      }) }),
      el('div', { class: 'spacer' }),
      el('button', { class: 'btn block danger', text: 'Delete team', onclick: () => confirmAction({
        title: `Delete team “${t.name}”?`,
        message: 'This deletes the team, its roster, and all of its games. This can’t be undone.',
        onConfirm: () => { store.deleteTeam(t.id); render(); },
      }) }),
    );
  });
}

// ================= ROSTER =================
function screenRoster(team) {
  const wrap = el('div', {}, [el('h2', { text: 'Roster' })]);
  if (team.roster.length === 0) wrap.appendChild(el('p', { class: 'muted', text: 'No players yet. Add your first player to start building rotations.' }));

  for (const p of byName(team.roster)) {
    wrap.appendChild(el('div', { class: 'card' }, [
      el('div', { class: 'row between' }, [
        el('div', { class: 'grow' }, [
          el('div', { html: `<strong>${esc(p.name)}</strong>${p.number ? ` <span class="num">#${esc(p.number)}</span>` : ''}` }),
          p.positions?.length ? el('div', { class: 'tag', text: p.positions.join(', ') }) : null,
        ]),
        el('div', { class: 'row', style: 'gap:6px' }, [
          el('button', { class: 'btn sm ghost', text: 'Edit', onclick: () => editPlayer(team, p) }),
          el('button', { class: 'btn sm danger', text: '✕', 'aria-label': `Delete ${p.name}`, onclick: () => confirmAction({
            title: `Delete ${p.name}?`,
            message: 'This also removes them from every game, including their season playing-time totals. This can’t be undone.',
            onConfirm: () => { store.deletePlayer(team.id, p.id); render(); },
          }) }),
        ]),
      ]),
    ]));
  }

  wrap.appendChild(el('button', { class: 'btn primary block', text: '+ Add player', onclick: () => editPlayer(team, null) }));
  return wrap;
}

function editPlayer(team, player) {
  const data = { name: player?.name || '', number: player?.number || '', positions: new Set(player?.positions || []) };
  openSheet(player ? 'Edit player' : 'Add player', (sheet, close) => {
    const nameInput = el('input', { type: 'text', value: data.name, placeholder: 'Name', oninput: (e) => (data.name = e.target.value) });
    const numInput = el('input', { type: 'text', value: data.number, inputmode: 'numeric', placeholder: 'e.g. 12', oninput: (e) => (data.number = e.target.value) });
    const chips = el('div', { class: 'chips' }, DEFAULT_POSITIONS.map((pos) => {
      const c = el('button', { class: 'chip' + (data.positions.has(pos) ? ' sel' : ''), text: pos, onclick: () => {
        data.positions.has(pos) ? data.positions.delete(pos) : data.positions.add(pos);
        c.classList.toggle('sel');
      } });
      return c;
    }));
    sheet.append(
      el('label', { class: 'field' }, [el('span', { text: 'Name' }), nameInput]),
      el('label', { class: 'field' }, [el('span', { text: 'Jersey # (optional)' }), numInput]),
      el('label', { class: 'field' }, [el('span', { text: 'Preferred positions (optional)' }), chips]),
      el('button', { class: 'btn primary block', text: 'Save', onclick: () => {
        if (!data.name.trim()) return toast('Enter a name');
        const patch = { name: data.name, number: data.number, positions: [...data.positions] };
        if (player) store.updatePlayer(team.id, player.id, patch);
        else store.addPlayer(team.id, patch);
        close(); render();
      } }),
    );
  });
}

// ================= GAMES LIST =================
function screenGames(team) {
  const wrap = el('div', {}, [el('h2', { text: 'Games' })]);
  wrap.appendChild(el('button', { class: 'btn primary block', text: '+ New game', onclick: () => {
    if (team.roster.length === 0) return toast('Add players to the roster first');
    startNewGame(team);
  } }));
  wrap.appendChild(el('div', { class: 'spacer' }));

  if (team.games.length === 0) {
    wrap.appendChild(el('p', { class: 'muted', text: 'No games yet. Tap “New game” to build your first rotation.' }));
    return wrap;
  }
  for (const g of team.games) {
    wrap.appendChild(activatable(el('div', { class: 'card row between', onclick: () => go({ screen: 'rotation', gameId: g.id }) }, [
      el('div', { class: 'grow' }, [
        el('div', { html: `<strong>${esc(g.date)}</strong>${g.opponent ? ` vs ${esc(g.opponent)}` : ''}` }),
        el('div', { class: 'tag', text: `${g.presentIds.length} present${g.finalized ? ' · final' : ''}` }),
      ]),
      el('span', { html: '›', 'aria-hidden': 'true', style: 'font-size:22px;color:var(--muted)' }),
    ])));
  }
  return wrap;
}

// ================= NEW GAME =================
function startNewGame(team) {
  const div = getDivision(team.division);
  gameForm = {
    date: store.localToday(),
    opponent: '',
    present: new Set(team.roster.map((p) => p.id)), // default everyone present
    windows: {},   // id -> {from,to}
    frontLoad: new Set(),
    expanded: new Set(),
    periods: div.periods,
  };
  go({ tab: 'games', screen: 'newgame' });
}

function screenNewGame(team) {
  const div = getDivision(team.division);
  const f = gameForm;
  const wrap = el('div', {}, [el('h2', { text: 'New game' })]);

  wrap.appendChild(el('div', { class: 'card' }, [
    el('label', { class: 'field' }, [el('span', { text: 'Date' }),
      el('input', { type: 'date', value: f.date, onchange: (e) => (f.date = e.target.value) })]),
    el('label', { class: 'field' }, [el('span', { text: 'Opponent (optional)' }),
      el('input', { type: 'text', value: f.opponent, oninput: (e) => (f.opponent = e.target.value) })]),
  ]));

  const presentCount = el('span', { text: String(f.present.size) });
  wrap.appendChild(el('h3', {}, [el('span', { text: 'Who’s here? (' }), presentCount, el('span', { text: ' present)' })]));

  // Generate button is referenced by each row so its count stays live without
  // a full re-render (which would reset the scroll position mid-checklist).
  const genBtn = el('button', { class: 'btn primary block', onclick: () => {
    if (f.present.size === 0) return toast('Check at least one player');
    generateAndOpen(team);
  } });
  const refreshGen = () => { genBtn.textContent = `Generate rotation (${f.present.size})`; };
  refreshGen();

  const list = el('div', { class: 'card', style: 'padding:0' });
  for (const p of byName(team.roster)) {
    const row = el('div', {});
    const buildRow = () => {
      row.innerHTML = '';
      const present = f.present.has(p.id);
      const cb = el('input', { type: 'checkbox', checked: present, onchange: (e) => {
        if (e.target.checked) f.present.add(p.id);
        else { f.present.delete(p.id); f.expanded.delete(p.id); }
        presentCount.textContent = String(f.present.size);
        refreshGen();
        buildRow(); // rebuild just this row — no scroll jump
      } });
      const flags = [];
      if (f.frontLoad.has(p.id)) flags.push('front-load');
      const w = f.windows[p.id];
      if (w && (w.from > 1 || w.to < f.periods)) flags.push(`periods ${w.from}–${w.to}`);

      const checkRow = el('div', { class: 'check-row' }, [
        cb,
        el('div', { class: 'grow' }, [
          el('span', { class: 'name', text: p.name }),
          p.number ? el('span', { class: 'num', text: ` #${p.number}` }) : null,
          flags.length ? el('div', { class: 'pill-flag', text: flags.join(' · ') }) : null,
        ]),
        present ? el('button', { class: 'btn sm ghost', text: '⚙', 'aria-label': `Availability for ${p.name}`, 'aria-expanded': String(f.expanded.has(p.id)), onclick: () => {
          f.expanded.has(p.id) ? f.expanded.delete(p.id) : f.expanded.add(p.id);
          buildRow();
        } }) : null,
      ]);
      row.appendChild(checkRow);
      if (present && f.expanded.has(p.id)) row.appendChild(playerAdjust(f, p, div, buildRow));
    };
    buildRow();
    list.appendChild(row);
  }
  wrap.appendChild(list);

  wrap.appendChild(el('div', { class: 'sticky-cta' }, [genBtn]));
  return wrap;
}

function playerAdjust(f, p, div, onChange = () => {}) {
  const w = f.windows[p.id] || { from: 1, to: div.periods };
  const periodOpts = (sel) => Array.from({ length: div.periods }, (_, i) =>
    el('option', { value: i + 1, ...(sel === i + 1 ? { selected: true } : {}) }, [`P${i + 1} (${div.periodLabels[i]})`]));
  const fromSel = el('select', { onchange: (e) => { setWin(f, p.id, div, { from: +e.target.value }); onChange(); } }, periodOpts(w.from));
  const toSel = el('select', { onchange: (e) => { setWin(f, p.id, div, { to: +e.target.value }); onChange(); } }, periodOpts(w.to));
  const fl = el('input', { type: 'checkbox', checked: f.frontLoad.has(p.id), onchange: (e) => {
    e.target.checked ? f.frontLoad.add(p.id) : f.frontLoad.delete(p.id);
    onChange();
  } });
  return el('div', { class: 'adjust' }, [
    el('div', { class: 'tag', text: 'Use these for injuries, late arrivals, or early leaves.' }),
    el('div', { class: 'row' }, [el('span', { text: 'Plays from', style: 'min-width:78px' }), fromSel]),
    el('div', { class: 'row' }, [el('span', { text: 'through', style: 'min-width:78px' }), toSel]),
    el('label', { class: 'row', style: 'gap:10px' }, [fl, el('span', { text: 'Front-load (weight minutes earlier)' })]),
  ]);
}
function setWin(f, id, div, patch) {
  const cur = f.windows[id] || { from: 1, to: div.periods };
  const next = { ...cur, ...patch };
  if (next.from > next.to) next.to = next.from;
  f.windows[id] = next;
}

function buildGenPlayers(team, present, windows, frontLoad, periods) {
  return [...present].map((id) => {
    const p = team.roster.find((x) => x.id === id);
    const w = windows[id];
    return {
      id, name: p?.name || '?',
      available: w ? availabilityFromWindow(periods, w.from, w.to) : availabilityFromWindow(periods),
      frontLoad: frontLoad.has(id),
    };
  });
}

function generateAndOpen(team) {
  const div = getDivision(team.division);
  const f = gameForm;
  const players = buildGenPlayers(team, f.present, f.windows, f.frontLoad, div.periods);
  const seed = (Date.now() & 0xffff) || 1;
  const { grid } = generateRotation({ ...div, players, seed });
  const g = store.addGame(team.id, {
    date: f.date, opponent: f.opponent,
    presentIds: [...f.present], windows: f.windows, frontLoad: [...f.frontLoad],
    grid, seed,
  });
  gameForm = null;
  go({ screen: 'rotation', gameId: g.id });
}

// ================= ROTATION VIEW =================
let liveOn = false;
let gridSort = { key: 'name', dir: 'asc' };  // Game grid column sort: 'name' | 'total' | period index

function screenRotation(team, g) {
  const div = getDivision(team.division);
  const wrap = el('div', {});

  wrap.appendChild(el('div', { class: 'row between' }, [
    el('button', { class: 'btn sm ghost', text: '‹ Games', style: 'padding-inline:8px', onclick: () => go({ screen: 'list' }) }),
    el('div', { html: `<strong>${esc(g.date)}</strong>${g.opponent ? ` vs ${esc(g.opponent)}` : ''}`, style: 'text-align:center' }),
    el('span', { style: 'width:88px' }), // balances the back button so the date stays centred
  ]));

  // keep the position layer in sync with the current grid/mode/groups/locks
  const posWarnings = recomputePositions(team, g);

  // warnings (minutes rules + positions)
  const players = buildGenPlayers(team, new Set(g.presentIds), g.windows || {}, new Set(g.frontLoad || []), div.periods);
  const warnings = [...validateRotation(div, players, g.grid), ...posWarnings];
  if (warnings.length) {
    wrap.appendChild(el('div', { class: 'warns' }, warnings.map((w) => el('div', { class: 'warn', text: '⚠ ' + w }))));
  }

  // controls — a finalized game is locked (read-only) until unfinalized
  const frozen = !!g.finalized;
  const controls = [
    el('button', { class: 'btn grow' + (liveOn ? '' : ' primary'), text: liveOn ? 'Grid view' : 'Live view', onclick: () => { liveOn = !liveOn; render(); } }),
  ];
  if (!frozen) controls.push(el('button', { class: 'btn grow', text: 'Players', onclick: () => managePlayersSheet(team, g, div) }));
  wrap.appendChild(el('div', { class: 'row', style: 'gap:8px;margin:10px 0' }, controls));

  if (frozen) wrap.appendChild(el('div', { class: 'locked-note', text: '🔒 Final — unfinalize to edit subs or positions.' }));

  if (!liveOn && !frozen) wrap.appendChild(positionControls(team, g, div));
  wrap.appendChild(liveOn ? liveView(team, g, div) : gridView(team, g, div, frozen));
  wrap.appendChild(el('div', { class: 'sep' }));
  wrap.appendChild(frozen
    ? el('button', { class: 'btn block', text: 'Unfinalize game', onclick: () => confirmAction({
        title: 'Unfinalize this game?',
        message: 'This removes it from season totals until you mark it final again.',
        confirmLabel: 'Unfinalize', danger: false,
        onConfirm: () => { store.updateGame(team.id, g.id, { finalized: false }); render(); toast('Unlocked — removed from season totals'); },
      }) })
    : el('button', { class: 'btn block success', text: 'Mark game final', onclick: () => confirmAction({
        title: 'Mark this game final?',
        message: 'This locks the rotation and adds it to season totals.',
        confirmLabel: 'Mark final', danger: false,
        onConfirm: () => { store.updateGame(team.id, g.id, { finalized: true }); render(); toast('Locked — added to season totals'); },
      }) }));
  if (!frozen) wrap.appendChild(el('button', { class: 'btn block ghost', style: 'margin-top:8px', text: 'Regenerate rotation', onclick: () => confirmAction({
    title: 'Regenerate rotation?',
    message: 'This replaces the current grid and any manual subs or pinned positions.',
    confirmLabel: 'Regenerate', danger: false,
    onConfirm: () => regenerate(team, g),
  }) }));
  wrap.appendChild(el('button', { class: 'btn block danger', style: 'margin-top:8px', text: 'Delete game', onclick: () => confirmAction({
    title: 'Delete this game?',
    message: 'This removes the rotation and its season totals. This can’t be undone.',
    onConfirm: () => { store.deleteGame(team.id, g.id); liveGameId = null; go({ screen: 'list' }); },
  }) }));
  return wrap;
}

// ---- manage players mid-game (late arrivals, early leaves, corrections) ----
function managePlayersSheet(team, g, div) {
  const frontLoadSet = new Set(g.frontLoad || []);
  const expanded = new Set();

  openSheet('Manage players', (sheet) => {
    const listWrap = el('div');
    const build = () => {
      listWrap.innerHTML = '';
      const present = byName(team.roster.filter((p) => g.presentIds.includes(p.id)));
      const absent = byName(team.roster.filter((p) => !g.presentIds.includes(p.id)));

      listWrap.appendChild(el('h4', { text: 'In this game', style: 'margin:6px 0' }));
      if (!present.length) listWrap.appendChild(el('p', { class: 'muted', text: 'No players yet.' }));
      for (const p of present) {
        const row = el('div', {});
        const w = g.windows[p.id];
        const flags = [];
        if (frontLoadSet.has(p.id)) flags.push('front-load');
        if (w && (w.from > 1 || w.to < div.periods)) flags.push(`periods ${w.from}–${w.to}`);
        row.appendChild(el('div', { class: 'row between', style: 'padding:6px 0' }, [
          el('div', { class: 'grow' }, [
            el('span', { text: p.number ? `${p.name} #${p.number}` : p.name }),
            flags.length ? el('div', { class: 'pill-flag', text: flags.join(' · ') }) : null,
          ]),
          el('div', { class: 'row', style: 'gap:6px' }, [
            el('button', { class: 'btn sm ghost', text: '⚙', 'aria-label': `Availability for ${p.name}`, 'aria-expanded': String(expanded.has(p.id)), onclick: () => {
              expanded.has(p.id) ? expanded.delete(p.id) : expanded.add(p.id);
              build();
            } }),
            el('button', { class: 'btn sm danger', text: 'Remove', onclick: () => confirmAction({
              title: `Remove ${p.name} from this game?`,
              message: 'This clears their court assignments for this game (use this if they left early or were added by mistake).',
              onConfirm: () => { store.removePlayerFromGame(team.id, g.id, p.id); render(); },
            }) }),
          ]),
        ]));
        if (expanded.has(p.id)) {
          row.appendChild(playerAdjust({ windows: g.windows, frontLoad: frontLoadSet }, p, div, () => {
            store.updateGame(team.id, g.id, { windows: g.windows, frontLoad: [...frontLoadSet] });
            build();
          }));
        }
        listWrap.appendChild(row);
      }

      listWrap.appendChild(el('h4', { text: 'Add a player (e.g. late arrival)', style: 'margin:16px 0 6px' }));
      if (!absent.length) listWrap.appendChild(el('p', { class: 'muted', text: 'Everyone on the roster is already in this game.' }));
      for (const p of absent) {
        listWrap.appendChild(el('div', { class: 'row between', style: 'padding:6px 0' }, [
          el('span', { text: p.number ? `${p.name} #${p.number}` : p.name }),
          el('button', { class: 'btn sm success', text: '+ Add', onclick: () => addPlayerMidGame(team, g, div, p) }),
        ]));
      }
    };
    build();
    sheet.appendChild(listWrap);
  });
}

// Adding a late arrival: ask which period they're joining at, then rebalance
// every period from there on (periods already played are left untouched).
function addPlayerMidGame(team, g, div, p) {
  const periodOpts = (sel) => Array.from({ length: div.periods }, (_, i) =>
    el('option', { value: i + 1, ...(sel === i + 1 ? { selected: true } : {}) }, [`P${i + 1} (${div.periodLabels[i]})`]));
  let from = liveOn ? Math.min(livePeriod + 1, div.periods) : 1;

  openSheet(`Add ${p.name}`, (sheet, close) => {
    sheet.appendChild(el('p', { class: 'muted', text:
      'Pick the period they’re joining at. Periods already played stay exactly as they were — the remaining subs rebalance to fold them in fairly.' }));
    sheet.appendChild(el('div', { class: 'row' }, [
      el('span', { text: 'Plays from', style: 'min-width:78px' }),
      el('select', { onchange: (e) => { from = +e.target.value; } }, periodOpts(from)),
    ]));
    sheet.appendChild(el('div', { class: 'stack', style: 'margin-top:14px' }, [
      el('button', { class: 'btn block primary', text: 'Add & rebalance', onclick: () => {
        close();
        reallocateForNewPlayer(team, g, div, p.id, from - 1);
        render();
        toast(`${p.name} added — remaining subs rebalanced.`);
      } }),
      el('button', { class: 'btn block ghost', text: 'Cancel', onclick: close }),
    ]));
  });
}

function reallocateForNewPlayer(team, g, div, playerId, startPeriod) {
  store.addPlayerToGame(team.id, g.id, playerId);

  const windows = { ...(g.windows || {}) };
  if (startPeriod > 0) windows[playerId] = { from: startPeriod + 1, to: div.periods };
  else delete windows[playerId];

  const frontLoadSet = new Set(g.frontLoad || []);
  const players = buildGenPlayers(team, new Set(g.presentIds), windows, frontLoadSet, div.periods);
  const seed = ((g.seed || 1) * 1103515245 + 12345) & 0x7fffffff;
  const { grid } = reallocateFromPeriod({ ...div, players, seed, startPeriod, existingGrid: g.grid });

  // Position pins for periods that got regenerated no longer apply; keep the rest.
  const positionLocks = {};
  for (const [key, val] of Object.entries(g.positionLocks || {})) {
    if (Number(key.split(':')[0]) < startPeriod) positionLocks[key] = val;
  }

  store.updateGame(team.id, g.id, { grid, windows, seed, positionLocks });
}

// ---- positions ----
const POS_MODES = [
  { id: 'off', label: 'Off' },
  { id: 'spread', label: 'Spread' },
  { id: 'fixed', label: 'Fixed' },
];

function recomputePositions(team, g) {
  const mode = g.positionMode || 'off';
  if (mode === 'off') {
    g.positions = { ...(g.positionLocks || {}) };
    store.updateGame(team.id, g.id, { positions: g.positions });
    return [];
  }
  const { byCell, warnings } = assignPositions({
    grid: g.grid, mode, groups: g.positionGroups || {}, locks: g.positionLocks || {},
  });
  g.positions = byCell;
  store.updateGame(team.id, g.id, { positions: byCell });
  const div = getDivision(team.division);
  const nameOf = (id) => team.roster.find((p) => p.id === id)?.name || '?';
  return warnings.map((w) =>
    `${div.periodLabels[w.period]}: no open spot for ${w.pids.map(nameOf).join(', ')} — position groups too tight.`);
}

function setPosMode(team, g, mode) {
  // entering fixed mode with no groups yet? seed from the team's previous game.
  if (mode === 'fixed' && Object.keys(g.positionGroups || {}).length === 0) {
    const prev = team.games.find((x) => x.id !== g.id && Object.keys(x.positionGroups || {}).length);
    g.positionGroups = prev ? { ...prev.positionGroups } : {};
  }
  store.updateGame(team.id, g.id, { positionMode: mode, positionGroups: g.positionGroups || {} });
  render();
}

function positionControls(team, g, div) {
  const mode = g.positionMode || 'off';
  const seg = el('div', { class: 'row', style: 'gap:6px' }, POS_MODES.map((m) =>
    el('button', { class: 'btn sm' + (m.id === mode ? ' primary' : ''), text: m.label, onclick: () => setPosMode(team, g, m.id) })));

  const wrap = el('div', { class: 'card', style: 'margin-bottom:10px' }, [
    el('div', { class: 'row between' }, [el('strong', { text: 'Positions' }), seg]),
  ]);

  if (mode === 'fixed') {
    wrap.appendChild(positionGroupEditor(team, g));
  }
  return wrap;
}

function positionGroupEditor(team, g) {
  const present = byName(team.roster.filter((p) => g.presentIds.includes(p.id)));
  const box = el('div', { class: 'stack' });
  for (const p of present) {
    const group = new Set(g.positionGroups[p.id] || []);
    const chips = el('div', { class: 'chips' }, POSITIONS.map((n) =>
      el('button', { class: 'chip' + (group.has(n) ? ' sel' : ''), text: POSITION_LABELS[n], 'aria-label': posLabel(n), 'aria-pressed': String(group.has(n)), onclick: () => {
        if (group.has(n)) group.delete(n);
        else { if (group.size >= 2) return toast('Up to 2 positions each'); group.add(n); }
        g.positionGroups[p.id] = [...group].sort();
        store.updateGame(team.id, g.id, { positionGroups: g.positionGroups });
        render();
      } })));
    box.appendChild(el('div', { class: 'row between', style: 'gap:8px;flex-wrap:wrap' }, [
      el('div', { class: 'ellipsis', style: 'min-width:80px;font-weight:600', text: p.number ? `${p.name} #${p.number}` : p.name }),
      chips,
    ]));
  }
  return box;
}

function regenerate(team, g) {
  const div = getDivision(team.division);
  const players = buildGenPlayers(team, new Set(g.presentIds), g.windows || {}, new Set(g.frontLoad || []), div.periods);
  const seed = ((g.seed || 1) * 1103515245 + 12345) & 0x7fffffff;
  const { grid } = generateRotation({ ...div, players, seed });
  // new on-court sets invalidate manual position locks
  store.updateGame(team.id, g.id, { grid, seed, positionLocks: {} });
  render();
}

function gridView(team, g, div, frozen = false) {
  const present = byName(team.roster.filter((p) => g.presentIds.includes(p.id)));
  const periods = div.periods;
  // In a positions mode (spread/fixed) each on-court cell carries a 1-5 number,
  // so column sorts go by that number instead of just on/off.
  const positionsActive = (g.positionMode || 'off') !== 'off';

  const rows = present.map((p) => {
    const on = [];
    const pos = [];
    let total = 0;
    for (let period = 0; period < periods; period++) {
      const isOn = !!g.grid[period]?.includes(p.id);
      on.push(isOn);
      pos.push(g.positions?.[`${period}:${p.id}`] ?? null);
      if (isOn) total++;
    }
    return { p, on, pos, total };
  });

  const setSort = (key) => {
    if (gridSort.key === key) gridSort.dir = gridSort.dir === 'asc' ? 'desc' : 'asc';
    // Sorting a period column by position number reads best low→high (1→5),
    // so default those (and the name column) to ascending; on/off stays desc.
    else gridSort = { key, dir: (key === 'name' || (positionsActive && typeof key === 'number')) ? 'asc' : 'desc' };
    render();
  };
  const arrow = (key) => gridSort.key === key
    ? el('span', { class: 'sort-arrow', text: gridSort.dir === 'asc' ? ' ▲' : ' ▼' })
    : null;

  const ariaSort = (key) => gridSort.key === key ? (gridSort.dir === 'asc' ? 'ascending' : 'descending') : 'none';
  const mul = gridSort.dir === 'asc' ? 1 : -1;
  rows.sort((a, b) => {
    let cmp;
    if (gridSort.key === 'name') cmp = a.p.name.localeCompare(b.p.name);
    else if (gridSort.key === 'total') cmp = a.total - b.total;
    else if (positionsActive) {
      // Sort by the 1-5 position number for this period; unassigned/bench last (asc).
      // 99 is a finite sentinel so two bench players compare equal (0) and fall
      // through to the name tie-break rather than producing NaN.
      cmp = (a.pos[gridSort.key] ?? 99) - (b.pos[gridSort.key] ?? 99);
    } else cmp = Number(a.on[gridSort.key]) - Number(b.on[gridSort.key]);
    if (cmp === 0) cmp = a.p.name.localeCompare(b.p.name);
    return cmp * mul;
  });

  const thead = el('thead', {}, [el('tr', {}, [
    activatable(el('th', { class: 'player sortable', 'aria-sort': ariaSort('name'), onclick: () => setSort('name') }, ['Player', arrow('name')]), 'Sort by player'),
    ...Array.from({ length: periods }, (_, i) =>
      activatable(el('th', { class: 'sortable', 'aria-sort': ariaSort(i), onclick: () => setSort(i) }, [
        document.createTextNode(div.periodLabels[i]), arrow(i),
      ]), `Sort by ${div.periodLabels[i]}`)),
    activatable(el('th', { class: 'sortable', 'aria-sort': ariaSort('total'), onclick: () => setSort('total') }, ['Tot', arrow('total')]), 'Sort by total'),
  ])]);

  const tbody = el('tbody');
  for (const { p, on, total } of rows) {
    const cells = [];
    for (let period = 0; period < periods; period++) {
      const isOn = on[period];
      const pos = g.positions?.[`${period}:${p.id}`];
      const pinned = g.positionLocks?.[`${period}:${p.id}`] != null;
      const td = el('td', {
        class: 'cell' + (isOn ? ' on' : '') + (isOn && pos ? ' haspos' : '') + (isOn && pinned ? ' locked' : '') + (frozen ? ' ro' : ''),
        text: isOn ? (pos != null ? String(pos) : '●') : '',
        ...(frozen ? {} : { onclick: () => cellSheet(team, g, div, period, p) }),
      });
      if (!frozen) activatable(td, `${p.name}, ${div.periodLabels[period]}, ${isOn ? (pos != null ? `playing position ${pos}` : 'on court') : 'bench'}`);
      cells.push(td);
    }
    tbody.appendChild(el('tr', {}, [
      el('th', { class: 'player ellipsis', text: p.number ? `${p.name} #${p.number}` : p.name },),
      ...cells,
      el('td', {}, [el('strong', { text: String(total) })]),
    ]));
  }

  const tfoot = el('tfoot', {}, [el('tr', {}, [
    el('th', { class: 'player', text: 'On court' }),
    ...Array.from({ length: periods }, (_, i) => el('td', {}, [
      el('span', { class: 'count-pill', text: String(g.grid[i]?.length || 0) }),
    ])),
    el('td', { text: '' }),
  ])]);

  return el('div', {}, [
    el('div', { class: 'grid-wrap' }, [el('table', { class: 'grid' }, [thead, tbody, tfoot])]),
  ]);
}

function cellSheet(team, g, div, period, player) {
  const key = `${period}:${player.id}`;
  const onCourt = g.grid[period]?.includes(player.id);
  openSheet(`${player.name} · ${div.periodLabels[period]} (${div.subLabels[period]})`, (sheet, close) => {
    if (onCourt) {
      sheet.appendChild(el('button', { class: 'btn block danger', text: '⬇ Sub to bench', onclick: () => {
        g.grid[period] = g.grid[period].filter((id) => id !== player.id);
        delete g.positionLocks[key];
        store.updateGame(team.id, g.id, { grid: g.grid, positionLocks: g.positionLocks });
        close(); render();
        toast(`${player.name} to bench`);
      } }));
      sheet.appendChild(el('h3', { text: 'Pin a position this period' }));
      const cur = g.positionLocks?.[key];
      sheet.appendChild(el('div', { class: 'chips' }, POSITIONS.map((n) =>
        el('button', { class: 'chip' + (cur === n ? ' sel' : ''), text: posLabel(n), onclick: () => {
          if (g.positionLocks[key] === n) delete g.positionLocks[key]; else g.positionLocks[key] = n;
          store.updateGame(team.id, g.id, { positionLocks: g.positionLocks });
          close(); render();
        } })
      )));
      if (cur != null) sheet.appendChild(el('p', { class: 'muted', style: 'font-size:13px', text: 'Pinned spots override auto-assignment.' }));
    } else {
      const onCourtCount = g.grid[period]?.length || 0;
      const atCapacity = onCourtCount >= div.court;
      const w = g.windows?.[player.id];
      const avail = w ? availabilityFromWindow(div.periods, w.from, w.to) : null;
      const unavailable = avail ? !avail[period] : false;

      const warnParts = [];
      if (atCapacity) warnParts.push(`${div.court} already on court — adding makes ${onCourtCount + 1}.`);
      if (unavailable) warnParts.push(`${player.name} is marked unavailable for this period.`);
      if (warnParts.length) sheet.appendChild(el('p', { class: 'muted', text: warnParts.join(' ') }));

      const putOn = () => {
        g.grid[period] = [...(g.grid[period] || []), player.id];
        store.updateGame(team.id, g.id, { grid: g.grid });
        close(); render();
        toast(`${player.name} on court`);
      };

      sheet.appendChild(el('button', { class: 'btn block success', text: '⬆ Put on court', onclick: () => {
        if (atCapacity || unavailable) {
          confirmAction({
            title: 'Put on court anyway?',
            message: warnParts.join(' '),
            confirmLabel: 'Put on court', danger: false,
            onConfirm: putOn,
          });
        } else putOn();
      } }));
    }
  });
}

// ================= LIVE MODE =================
function liveView(team, g, div) {
  if (livePeriod >= div.periods) livePeriod = div.periods - 1;
  if (livePeriod < 0) livePeriod = 0;
  const nameOf = (id) => { const p = team.roster.find((x) => x.id === id); return p ? (p.number ? `${p.name} #${p.number}` : p.name) : '?'; };

  const onNow = g.grid[livePeriod] || [];
  const benchNow = byName(team.roster.filter((p) => g.presentIds.includes(p.id) && !onNow.includes(p.id)));

  // Hero: the NEXT change, which is what the coach needs to call at the buzzer.
  const last = livePeriod >= div.periods - 1;
  const nxt = last ? [] : (g.grid[livePeriod + 1] || []);
  const nextIn = nxt.filter((id) => !onNow.includes(id));
  const nextOut = onNow.filter((id) => !nxt.includes(id));
  const names = (ids, cls) => ids.length
    ? ids.map((id) => el('div', { class: 'pl big ' + cls, text: nameOf(id) }))
    : [el('p', { class: 'muted', text: 'No one' })];
  const nextBlock = el('section', { class: 'card next-sub', 'aria-label': 'Next substitution' }, [
    el('h4', { text: last ? 'Last period — no more subs' : 'Next sub · ' + div.subLabels[livePeriod + 1] }),
    last ? null : el('div', { class: 'lists' }, [
      el('div', {}, [el('h4', { text: 'In' }), ...names(nextIn, 'in')]),
      el('div', {}, [el('h4', { text: 'Out' }), ...names(nextOut, 'out')]),
    ]),
  ]);

  const live = el('div', { class: 'live' }, [
    el('div', { class: 'row between' }, [
      el('button', { class: 'btn nav', text: '‹', 'aria-label': 'Previous period', onclick: () => { livePeriod--; render(); }, ...(livePeriod === 0 ? { disabled: true } : {}) }),
      el('div', { class: 'period-head', 'aria-live': 'polite' }, [el('div', { text: div.periodLabels[livePeriod] }), el('div', { class: 'tag', text: `${div.subLabels[livePeriod]} · ${div.minutesPerPeriod} min` })]),
      el('button', { class: 'btn nav', text: '›', 'aria-label': 'Next period', onclick: () => { livePeriod++; render(); }, ...(livePeriod >= div.periods - 1 ? { disabled: true } : {}) }),
    ]),
    nextBlock,
    el('div', { class: 'card' }, [
      el('h4', { text: `On court (${onNow.length})`, style: 'margin:0 0 8px;color:var(--accent-2)' }),
      ...onNow.map((id) => el('div', { class: 'pl' + (nextOut.includes(id) ? ' out-next' : ''), text: nameOf(id) + posSuffix(g, livePeriod, id) + (nextOut.includes(id) ? ' · out next' : '') })),
    ]),
    el('div', { class: 'card' }, [
      el('h4', { text: `Bench (${benchNow.length})`, style: 'margin:0 0 8px;color:var(--muted)' }),
      ...benchNow.map((p) => el('div', { class: 'pl', style: 'opacity:.7', text: (p.number ? `${p.name} #${p.number}` : p.name) + (nextIn.includes(p.id) ? ' · in next' : '') })),
    ]),
  ]);
  // Swipe left/right = next/previous period (buttons above remain for non-touch).
  let sx = 0, sy = 0;
  live.addEventListener('touchstart', (e) => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  live.addEventListener('touchend', (e) => {
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) < 70 || Math.abs(dy) > Math.abs(dx) / 2) return;
    const next = livePeriod + (dx < 0 ? 1 : -1);
    if (next < 0 || next >= div.periods) return;
    livePeriod = next; render();
  });
  return live;
}
function posSuffix(g, period, id) { const pos = g.positions?.[`${period}:${id}`]; return pos != null ? ` · ${posLabel(pos)}` : ''; }

// ================= SEASON =================
function screenSeason(team) {
  const div = getDivision(team.division);
  const wrap = el('div', {}, [el('h2', { text: 'Season' })]);
  const finals = finalizedGameCount(team);
  wrap.appendChild(el('p', { class: 'muted', text: finals === 0 ? team.retired ? 'No games were marked final.' : 'No totals yet. Open a game and tap “Mark game final” to add it to the season.' : `${finals} finalized game${finals === 1 ? '' : 's'}.` }));

  const rows = seasonStats(team);
  const maxMin = Math.max(1, ...rows.map((r) => r.minutes));
  for (const r of rows) {
    const posLine = Object.keys(r.byPosition).length
      ? Object.entries(r.byPosition).sort((a, b) => a[0] - b[0]).map(([k, v]) => `${posLabel(+k)} ${v}m`).join(' · ') : '';
    wrap.appendChild(el('div', { class: 'card' }, [
      el('div', { class: 'row between' }, [
        el('div', { class: 'grow' }, [
          el('div', { html: `<strong>${esc(r.name)}</strong>${r.number ? ` <span class="num">#${esc(r.number)}</span>` : ''}` }),
          el('div', { class: 'tag', text: `${r.minutes} min · ${plural(r.periods, 'period')} · ${plural(r.games, 'game')}` }),
          posLine ? el('div', { class: 'tag', text: posLine }) : null,
        ]),
      ]),
      el('div', { style: `height:6px;border-radius:3px;margin-top:8px;background:var(--surface-2)` }, [
        el('div', { style: `height:100%;width:${Math.round((r.minutes / maxMin) * 100)}%;background:var(--accent);border-radius:3px` }),
      ]),
    ]));
  }
  if (rows.length === 0) wrap.appendChild(el('div', { class: 'empty' }, [el('p', { text: 'No players on this team yet.' }), team.retired ? null : el('button', { class: 'btn primary', text: 'Add players', onclick: () => go({ tab: 'roster', screen: 'list' }) })]));
  return wrap;
}

// ================= BACKUP =================
function screenBackup() {
  const wrap = el('div', {}, [el('h2', { text: 'Backup & restore' })]);
  wrap.appendChild(el('div', { class: 'card' }, [
    el('h3', { text: 'Export' }),
    el('p', { class: 'muted', text: 'Save all teams, rosters, games and season data to a file.' }),
    el('button', { class: 'btn primary block', text: '⬇ Download backup', onclick: downloadBackup }),
  ]));

  const fileInput = el('input', { type: 'file', accept: 'application/json,.json', style: 'display:none', onchange: (e) => importFile(e.target.files[0]) });
  wrap.appendChild(el('div', { class: 'card' }, [
    el('h3', { text: 'Import' }),
    el('p', { class: 'muted', text: 'Restore from a backup file. This replaces all current data.' }),
    fileInput,
    el('button', { class: 'btn block', text: '⬆ Choose backup file', onclick: () => fileInput.click() }),
  ]));
  return wrap;
}

function downloadBackup() {
  const blob = new Blob([store.exportJSON()], { type: 'application/json' });
  const a = el('a', { href: URL.createObjectURL(blob), download: `rotation-backup-${store.localToday()}.json` });
  document.body.appendChild(a); a.click(); a.remove();
  toast('Backup downloaded');
}
function importFile(file) {
  if (!file) return;
  const reader = new FileReader();
  reader.onload = () => {
    // Check the file before asking to replace everything, so a bad file never shows that prompt.
    try {
      const data = JSON.parse(reader.result);
      if (!data || !Array.isArray(data.teams)) throw new Error('Not a valid backup file.');
    } catch (e) {
      return toast('Import failed: ' + (e.message || 'Not a valid backup file.'), { sticky: true });
    }
    confirmAction({
    title: 'Replace all data?',
    message: 'This replaces ALL teams, rosters, and games with the backup. This can’t be undone.',
    confirmLabel: 'Replace data',
    onConfirm: () => {
      try { store.importJSON(reader.result); view = { tab: 'games', screen: 'list', gameId: null }; render(); toast('Restored'); }
      catch (e) { toast('Import failed: ' + e.message); }
    },
    });
  };
  reader.onerror = () => toast('Couldn’t read that file.');
  reader.readAsText(file);
}

// ---- util ----
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c])); }
function byName(list) { return [...list].sort((a, b) => a.name.localeCompare(b.name)); }
function plural(n, word) { return `${n} ${word}${n === 1 ? '' : 's'}`; }

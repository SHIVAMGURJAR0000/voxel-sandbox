// The screens in front of the game: sign up / log in -> onboarding -> rooms
// lobby -> room (pre-game) -> in game. Talks to the Go hub through api.js and
// hands the game (main.js) a ready-to-use join ticket through DOM events:
//
//   -> hub:play         { wsUrl, ticket, mode, username, skin, roomName, roomCode }
//   <- game:ready       the world has finished generating behind this screen
//   <- hub:started      connected and playing; this screen can go away
//   <- hub:play-failed  { message }  could not connect (ticket refused, server down)
//   <- hub:kicked       { reason }   removed from the room while playing
//   <- hub:disconnected              lost the connection while playing
//
// Guests ("Play solo") skip all of this and get the original start screen.
// Every piece of text that comes from the network (names, rooms) is inserted
// with textContent, never as HTML.
import './hub.css';
import * as hub from './api.js';
import { requestsButton, checkUnread } from './requests.js';

const landing = document.getElementById('landingScreen');
const root = document.getElementById('hubRoot');

const SKINS = ['#c68642', '#e0ac69', '#8d5524', '#f1c27d', '#5b8def', '#e05252', '#4caf50', '#b266ff', '#ff9f43', '#2ec4b6'];
const NOTICE_KEY = 'voxel_hub_notice';
const MODE_KEY = 'voxel_hub_mode';
const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N} _.'-]*$/u;
const CODE_RE = /^[A-Za-z0-9_-]{3,16}$/;

let pollTimer = null;
let pendingInvite = null;

// ---------- tiny DOM helpers ----------
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k === 'style') for (const [p, val] of Object.entries(v)) el.style.setProperty(p, val);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}

function stopPolling() { if (pollTimer) clearInterval(pollTimer); pollTimer = null; }
function poll(fn, ms) { stopPolling(); pollTimer = setInterval(fn, ms); }
function mount(...nodes) { stopPolling(); root.replaceChildren(...nodes); }
const hideLanding = () => { stopPolling(); landing.classList.add('hidden'); };

// Solo, survival, one click. The start screen behind is for arcade and custom servers.
async function playSolo(e) {
  const button = e.currentTarget;
  if (!window.__gameReady) {
    button.disabled = true;
    button.textContent = 'Preparing the world…';
    await gameReady();
  }
  hideLanding();
  document.dispatchEvent(new Event('solo:play'));
}

function setNotice(msg) { try { sessionStorage.setItem(NOTICE_KEY, msg); } catch { /* ignore */ } }
function takeNotice() {
  try { const m = sessionStorage.getItem(NOTICE_KEY); sessionStorage.removeItem(NOTICE_KEY); return m || ''; } catch { return ''; }
}
function savedMode() { try { return localStorage.getItem(MODE_KEY) === 'arcade' ? 'arcade' : 'survival'; } catch { return 'survival'; } }
function saveMode(m) { try { localStorage.setItem(MODE_KEY, m); } catch { /* ignore */ } }

/** Runs an async action with the button disabled; shows hub errors in errEl. */
async function run(btn, errEl, fn) {
  errEl.textContent = '';
  btn.disabled = true;
  try {
    return await fn();
  } catch (e) {
    if (e.code === 'unauthorized') { showAuth({ error: 'Your session ended. Please log in again.' }); return undefined; }
    errEl.textContent = e.message || 'Something went wrong.';
    return undefined;
  } finally {
    btn.disabled = false;
  }
}

function avatar(skin, name) {
  const fig = h('div', { class: 'fig' },
    h('div', { class: 'head' }),
    h('div', { class: 'arm', style: { 'grid-column': '1', 'grid-row': '2' } }),
    h('div', { class: 'torso', style: { 'grid-row': '2' } }),
    h('div', { class: 'arm', style: { 'grid-column': '3', 'grid-row': '2' } }),
    h('div', { class: 'legs' }, h('div', { class: 'leg' }), h('div', { class: 'leg' })),
  );
  return h('div', { class: 'hub-avatar', style: { '--skin': skin }, 'aria-hidden': 'true' },
    h('div', {}, fig, name ? h('div', { class: 'name', text: name }) : null));
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch { /* fall through */ }
  const ta = h('textarea', { style: { position: 'fixed', opacity: '0' } });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch { /* ignore */ }
  ta.remove();
  return ok;
}

// ---------- routing ----------
function route(user) {
  if (!user.profile.onboarded) return showOnboarding(user);
  if (pendingInvite) { const code = pendingInvite; pendingInvite = null; return showRoom(code); }
  return showLobby();
}

// ---------- 1. sign up / log in ----------
function showAuth({ error = '', notice = '', tab = 'login', retry = null } = {}) {
  let mode = tab;
  const errEl = h('p', { class: 'hub-error', role: 'alert', text: error });
  const noticeEl = h('p', { class: 'hub-notice', text: notice || takeNotice() });
  const user = h('input', { class: 'hub-input', id: 'hubUser', type: 'text', maxlength: '20', autocomplete: 'username', required: true, placeholder: 'e.g. builder_99' });
  const pass = h('input', { class: 'hub-input', id: 'hubPass', type: 'password', maxlength: '128', required: true });
  const hint = h('span', { class: 'hint' });
  const submit = h('button', { class: 'hub-btn primary block', type: 'submit' });
  const tabLogin = h('button', { class: 'hub-tab', type: 'button', role: 'tab', id: 'hubTabLogin', text: 'Log in' });
  const tabReg = h('button', { class: 'hub-tab', type: 'button', role: 'tab', id: 'hubTabRegister', text: 'Sign up' });

  function sync() {
    const reg = mode === 'register';
    tabLogin.setAttribute('aria-selected', String(!reg));
    tabReg.setAttribute('aria-selected', String(reg));
    submit.textContent = reg ? 'Create account' : 'Log in';
    pass.autocomplete = reg ? 'new-password' : 'current-password';
    hint.textContent = reg ? '3-20 letters, numbers or underscores. Password: at least 6 characters.' : '';
    errEl.textContent = '';
  }
  tabLogin.addEventListener('click', () => { mode = 'login'; sync(); });
  tabReg.addEventListener('click', () => { mode = 'register'; sync(); });

  const form = h('form', {
    novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const u = user.value.trim();
      if (!u || !pass.value) { errEl.textContent = 'Enter a username and password.'; return; }
      const next = await run(submit, errEl, () => (mode === 'register' ? hub.register(u, pass.value) : hub.login(u, pass.value)));
      if (next) route(next);
    },
  },
  h('div', { class: 'hub-field' }, h('label', { for: 'hubUser', text: 'Username' }), user),
  h('div', { class: 'hub-field' }, h('label', { for: 'hubPass', text: 'Password' }), pass, hint),
  submit);

  mount(h('div', { class: 'hub-card' },
    h('div', { class: 'hub-brand' }, h('h1', { text: '⚙️ Gridstead' }), h('p', { text: 'Build things that work, and build up the villages.' })),
    h('div', { class: 'hub-tabs', role: 'tablist' }, tabLogin, tabReg),
    noticeEl, errEl,
    retry ? h('p', {}, h('button', { class: 'hub-link', type: 'button', text: 'Try again', onclick: retry })) : null,
    form,
    h('div', { class: 'hub-divider', text: 'or' }),
    h('button', { class: 'hub-btn secondary block', type: 'button', id: 'hubSolo', text: '▶ Play now - no account', onclick: playSolo }),
    h('p', { class: 'hub-sub', style: { 'margin-top': '10px', 'margin-bottom': '0', 'font-size': '12px' }, text: 'Solo play works without an account. Multiplayer rooms need one.' }),
    h('p', { class: 'hub-sub', style: { 'margin-bottom': '0', 'font-size': '12px' } },
      h('button', { class: 'hub-link', type: 'button', id: 'hubMore', text: 'Arcade or custom server', onclick: hideLanding })),
  ));
  sync();
  user.focus();
}

// ---------- 2. onboarding ----------
function showOnboarding(user) {
  const st = { step: 0, name: user.profile.displayName || user.username, skin: user.profile.skinColor || SKINS[0] };
  const STEPS = 3;

  function render() {
    const errEl = h('p', { class: 'hub-error', role: 'alert' });
    const steps = h('div', { class: 'hub-steps', 'aria-hidden': 'true' }, [...Array(STEPS)].map((_, i) => h('span', { class: i <= st.step ? 'done' : '' })));
    let body;

    if (st.step === 0) {
      const input = h('input', { class: 'hub-input', id: 'obName', type: 'text', maxlength: '20', value: st.name, autocomplete: 'off' });
      input.addEventListener('input', () => { st.name = input.value; });
      body = [
        h('h2', { class: 'hub-title', text: 'What should we call you?' }),
        h('p', { class: 'hub-sub', text: 'This is the name other players see above your head.' }),
        h('div', { class: 'hub-field' }, h('label', { for: 'obName', text: 'Display name' }), input, h('span', { class: 'hint', text: '2-20 characters. You can change it later.' })),
      ];
      queueMicrotask(() => { input.focus(); input.select(); });
    } else if (st.step === 1) {
      const preview = avatar(st.skin, st.name.trim());
      const swatches = h('div', { class: 'hub-swatches', role: 'radiogroup', 'aria-label': 'Skin colour' }, SKINS.map((c) => h('button', {
        class: 'hub-swatch', type: 'button', role: 'radio', 'aria-checked': String(c === st.skin), 'aria-label': `Colour ${c}`, style: { background: c },
        onclick: () => { st.skin = c; render(); },
      })));
      body = [
        h('h2', { class: 'hub-title', text: 'Pick your colour' }),
        h('p', { class: 'hub-sub', text: 'Your character wears this colour in every room.' }),
        preview, swatches,
      ];
    } else {
      const row = (keys, what) => h('tr', {}, h('td', {}, keys.map((k) => h('kbd', { text: k }))), h('td', { text: what }));
      body = [
        h('h2', { class: 'hub-title', text: 'Quick controls' }),
        h('p', { class: 'hub-sub', text: 'You can see these again any time in the game.' }),
        h('table', { class: 'hub-controls' }, h('tbody', {},
          row(['W', 'A', 'S', 'D'], 'Move'),
          row(['Space'], 'Jump / swim up'),
          row(['Shift'], 'Sprint'),
          row(['Mouse'], 'Look around'),
          row(['Left click'], 'Mine / attack'),
          row(['Right click'], 'Place a block'),
          row(['1', '-', '9'], 'Choose hotbar slot'),
          row(['E'], 'Inventory and crafting'),
          row(['Enter'], 'Chat with the room'),
          row(['Esc'], 'Pause menu'),
        )),
      ];
    }

    const next = h('button', { class: 'hub-btn primary', type: 'button', id: 'obNext', text: st.step === STEPS - 1 ? "Let's go" : 'Next' });
    const back = h('button', { class: 'hub-btn secondary', type: 'button', text: 'Back', disabled: st.step === 0, onclick: () => { st.step--; render(); } });
    next.addEventListener('click', async () => {
      const name = st.name.trim();
      if (st.step === 0 && (name.length < 2 || name.length > 20 || !NAME_RE.test(name))) {
        errEl.textContent = 'Use 2-20 characters: letters, numbers, spaces and _ - . \'';
        return;
      }
      st.name = name;
      if (st.step < STEPS - 1) { st.step++; render(); return; }
      const saved = await run(next, errEl, () => hub.saveProfile(st.name, st.skin));
      if (saved) route(saved);
    });

    mount(h('div', { class: 'hub-card' }, steps, errEl, ...body, h('div', { class: 'hub-actions' }, back, next)));
  }
  render();
}

// ---------- 3. lobby ----------
function showLobby() {
  const user = hub.getUser();
  const errEl = h('p', { class: 'hub-error', role: 'alert' });
  const noticeEl = h('p', { class: 'hub-notice', role: 'status', text: takeNotice() });
  const listEl = h('div', { id: 'hubRoomList' }, h('p', { class: 'hub-empty', text: 'Loading rooms…' }));

  // create-room panel
  const createErr = h('p', { class: 'hub-error', role: 'alert' });
  const nameIn = h('input', { class: 'hub-input', id: 'newRoomName', type: 'text', maxlength: '32', placeholder: `${user.profile.displayName}'s room`, autocomplete: 'off' });
  const visSel = h('select', { class: 'hub-select', id: 'newRoomVis' }, h('option', { value: 'public', text: 'Public - listed for everyone' }), h('option', { value: 'private', text: 'Private - invite code only' }));
  const capSel = h('select', { class: 'hub-select', id: 'newRoomCap' }, [2, 4, 8, 12, 16].map((n) => h('option', { value: n, text: `${n} players`, selected: n === 8 })));
  const createBtn = h('button', { class: 'hub-btn primary', type: 'submit', id: 'newRoomSubmit', text: 'Create room' });
  const panel = h('form', {
    class: 'hub-panel', hidden: true, id: 'createPanel', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const name = nameIn.value.trim() || nameIn.placeholder;
      const room = await run(createBtn, createErr, () => hub.createRoom(name, visSel.value, Number(capSel.value)));
      if (room) showRoom(room.code, { room });
    },
  },
  createErr,
  h('div', { class: 'row' },
    h('div', { class: 'hub-field' }, h('label', { for: 'newRoomName', text: 'Room name' }), nameIn),
    h('div', { class: 'hub-field' }, h('label', { for: 'newRoomVis', text: 'Who can join' }), visSel),
    h('div', { class: 'hub-field' }, h('label', { for: 'newRoomCap', text: 'Size' }), capSel)),
  createBtn);
  const createToggle = h('button', {
    class: 'hub-btn primary', type: 'button', id: 'createToggle', text: '+ Create room',
    onclick: () => { panel.hidden = !panel.hidden; if (!panel.hidden) nameIn.focus(); },
  });

  // join by code
  const joinErr = h('p', { class: 'hub-error', role: 'alert' });
  const codeIn = h('input', { class: 'hub-input code', id: 'joinCode', type: 'text', maxlength: '16', placeholder: 'CODE', autocomplete: 'off', 'aria-label': 'Room code' });
  const joinBtn = h('button', { class: 'hub-btn secondary', type: 'submit', text: 'Join' });
  const joinForm = h('form', {
    class: 'join-code', novalidate: true,
    onsubmit: async (e) => {
      e.preventDefault();
      const code = codeIn.value.trim();
      if (!CODE_RE.test(code)) { joinErr.textContent = 'Enter the room code you were given.'; return; }
      const room = await run(joinBtn, joinErr, () => hub.getRoom(code));
      if (room) showRoom(room.code, { room });
    },
  }, codeIn, joinBtn);

  function renderRooms(rooms) {
    const officials = rooms.filter((r) => r.kind === 'official');
    const players = rooms.filter((r) => r.kind !== 'official');
    const section = (title, items, empty) => [
      h('div', { class: 'hub-section', text: title }),
      items.length ? h('div', { class: 'hub-list' }, items.map(roomRow)) : h('p', { class: 'hub-empty', text: empty }),
    ];
    listEl.replaceChildren(
      ...section('Official worlds', officials, 'No official worlds are configured.'),
      ...section('Player rooms', players, 'No rooms yet. Create one and invite a friend!'));
  }

  function roomRow(r) {
    const full = r.players >= r.capacity;
    return h('div', { class: 'hub-row', 'data-code': r.code },
      h('div', { class: 'info' },
        h('div', { class: 'name' }, r.name,
          r.visibility === 'private' ? h('span', { class: 'hub-badge', text: '🔒 Private' }) : null,
          r.mine ? h('span', { class: 'hub-badge mine', text: 'Yours' }) : null),
        h('div', { class: 'meta', text: `${r.players}/${r.capacity} players${r.ownerName ? ` · by ${r.ownerName}` : ''}` }),
        h('div', { class: 'hub-bar' }, h('i', { class: full ? 'full' : '', style: { width: `${Math.min(100, (r.players / r.capacity) * 100)}%` } }))),
      h('button', { class: 'hub-row-btn', type: 'button', text: full ? 'Full' : 'Join', disabled: full, onclick: () => showRoom(r.code, { room: r }) }));
  }

  async function refresh() {
    try {
      renderRooms(await hub.listRooms());
      errEl.textContent = '';
    } catch (e) {
      if (e.code === 'unauthorized') { showAuth({ error: 'Your session ended. Please log in again.' }); return; }
      errEl.textContent = e.code === 'unreachable' ? `${e.message} Retrying…` : e.message;
    }
  }

  mount(h('div', { class: 'hub-card wide' },
    h('div', { class: 'hub-topbar' },
      h('h2', { class: 'hub-title', style: { margin: '0' }, text: 'Rooms' }),
      h('div', { class: 'hub-user' }, h('span', { class: 'hub-dot', style: { '--skin': user.profile.skinColor } }), h('b', { text: user.profile.displayName }),
        h('button', { class: 'hub-link', type: 'button', id: 'hubLogout', text: 'Log out', onclick: async () => { await hub.logout(); showAuth({ notice: 'You are logged out.' }); } }),
        h('button', { class: 'hub-link', type: 'button', text: 'Play solo', onclick: playSolo }))),
    requestsButton('hub-btn secondary block req-open'),
    noticeEl, errEl,
    h('div', { class: 'hub-toolbar' }, createToggle, joinForm),
    joinErr, panel, listEl));
  refresh();
  checkUnread();
  poll(refresh, 5000);
}

// ---------- 4. room (pre-game) ----------
function gameReady() {
  if (window.__gameReady) return Promise.resolve();
  return new Promise((resolve) => document.addEventListener('game:ready', resolve, { once: true }));
}

function enterGame(detail) {
  return new Promise((resolve, reject) => {
    const cleanup = () => { document.removeEventListener('hub:started', ok); document.removeEventListener('hub:play-failed', fail); };
    const ok = () => { cleanup(); resolve(); };
    const fail = (e) => { cleanup(); reject(new Error(e.detail?.message || 'Could not connect to the room.')); };
    document.addEventListener('hub:started', ok);
    document.addEventListener('hub:play-failed', fail);
    document.dispatchEvent(new CustomEvent('hub:play', { detail }));
  });
}

async function showRoom(code, { room = null } = {}) {
  mount(h('div', { class: 'hub-card' }, h('p', { class: 'hub-empty', text: 'Opening room…' })));
  let view = room;
  try {
    view = await hub.getRoom(code);
  } catch (e) {
    if (e.code === 'unauthorized') { showAuth({ error: 'Your session ended. Please log in again.' }); return; }
    setNotice(e.code === 'room_not_found' ? 'That room does not exist (it may have been deleted).' : e.message);
    showLobby();
    return;
  }

  const user = hub.getUser();
  let mode = savedMode();
  const errEl = h('p', { class: 'hub-error', role: 'alert' });
  const statusEl = h('p', { class: 'hub-notice', role: 'status' });
  const countEl = h('span', {});
  const barFill = h('i', {});
  const enterBtn = h('button', { class: 'hub-btn primary', type: 'button', id: 'enterRoom', text: 'Enter room' });

  function paint(v) {
    view = v;
    countEl.textContent = `${v.players}/${v.capacity} players in the room`;
    barFill.style.width = `${Math.min(100, (v.players / v.capacity) * 100)}%`;
    barFill.className = v.players >= v.capacity ? 'full' : '';
  }

  const tile = (m, icon, title, desc, cls) => {
    const el = h('button', { class: `hub-tile ${cls}`, type: 'button', role: 'radio', 'data-mode': m, onclick: () => { mode = m; saveMode(m); syncTiles(); } },
      h('span', { style: { 'font-size': '24px' }, text: icon }), h('span', { class: 't', text: title }), h('span', { class: 'd', text: desc }));
    return el;
  };
  const tSurv = tile('survival', '🧱', 'Survival', 'Build, mine, craft, explore', 'survival');
  const tArc = tile('arcade', '🔫', 'Arcade', 'PvP arena: pistols & rifles', 'arcade');
  function syncTiles() {
    tSurv.setAttribute('aria-checked', String(mode === 'survival'));
    tArc.setAttribute('aria-checked', String(mode === 'arcade'));
  }

  // invite code box (player rooms only)
  let codeBox = null;
  if (view.kind === 'player') {
    const copied = h('span', { class: 'hint', role: 'status', style: { 'min-width': '60px' } });
    const flash = (ok) => { copied.textContent = ok ? 'Copied!' : 'Copy failed'; setTimeout(() => { copied.textContent = ''; }, 1800); };
    const link = `${location.origin}${location.pathname}?room=${view.code}`;
    codeBox = h('div', { class: 'hub-code-box' },
      h('div', {}, h('div', { class: 'hint', style: { 'font-size': '12px', opacity: '0.7' }, text: view.visibility === 'private' ? 'Invite code (share it to let friends in)' : 'Room code' }),
        h('div', { class: 'code', id: 'roomCode', text: view.code })),
      h('div', { class: 'btns' }, copied,
        h('button', { class: 'hub-btn secondary', type: 'button', text: 'Copy code', onclick: async () => flash(await copyText(view.code)) }),
        h('button', { class: 'hub-btn secondary', type: 'button', text: 'Copy link', onclick: async () => flash(await copyText(link)) })));
  }

  // owner actions
  let delBtn = null;
  if (view.mine) {
    let armed = null;
    delBtn = h('button', { class: 'hub-btn danger', type: 'button', id: 'deleteRoom', text: 'Delete room' });
    delBtn.addEventListener('click', async () => {
      if (!armed) {
        delBtn.textContent = 'Click again to confirm';
        armed = setTimeout(() => { armed = null; delBtn.textContent = 'Delete room'; }, 4000);
        return;
      }
      clearTimeout(armed);
      const done = await run(delBtn, errEl, async () => { await hub.deleteRoom(view.code); return true; });
      if (done) { setNotice(`"${view.name}" was deleted.`); showLobby(); }
      else { armed = null; delBtn.textContent = 'Delete room'; }
    });
  }

  enterBtn.addEventListener('click', async () => {
    errEl.textContent = '';
    statusEl.textContent = 'Getting your ticket…';
    enterBtn.disabled = true;
    try {
      const j = await hub.joinRoom(view.code);
      statusEl.textContent = window.__gameReady ? 'Connecting…' : 'Preparing the world…';
      await gameReady();
      statusEl.textContent = 'Connecting…';
      stopPolling();
      await enterGame({
        wsUrl: j.wsUrl, ticket: j.ticket, mode, username: user.profile.displayName,
        skin: user.profile.skinColor, roomName: view.name, roomCode: view.code,
      });
      hideLanding();
    } catch (e) {
      if (e.code === 'unauthorized') { showAuth({ error: 'Your session ended. Please log in again.' }); return; }
      statusEl.textContent = '';
      // main.js reports raw network failures ("Could not reach server"); say what it means for the player.
      const network = /reach server|timed out|closed before/i.test(e.message || '');
      errEl.textContent = network ? 'Could not connect to the room\'s game server. Please try again in a moment.' : (e.message || 'Could not join the room.');
      enterBtn.disabled = false;
      poll(tick, 3000);
    }
  });

  async function tick() {
    try { paint(await hub.getRoom(view.code)); } catch (e) {
      if (e.code === 'room_not_found') { setNotice(`"${view.name}" no longer exists.`); showLobby(); }
    }
  }

  mount(h('div', { class: 'hub-card' },
    h('div', { class: 'hub-topbar' },
      h('div', {}, h('h2', { class: 'hub-title', id: 'roomTitle', style: { margin: '0' } }, view.name,
        view.kind === 'official' ? h('span', { class: 'hub-badge', text: 'Official' }) : null,
        view.visibility === 'private' ? h('span', { class: 'hub-badge', text: '🔒 Private' }) : null),
      view.ownerName ? h('div', { class: 'hint', style: { 'font-size': '13px', opacity: '0.7', 'margin-top': '4px' }, text: `Hosted by ${view.ownerName}` }) : null)),
    codeBox,
    h('div', { class: 'hub-stat' }, countEl, h('div', { class: 'hub-bar' }, barFill)),
    h('div', { class: 'hub-label', style: { 'margin-bottom': '8px' }, text: 'How do you want to play?' }),
    h('div', { class: 'hub-tiles', role: 'radiogroup', 'aria-label': 'Game mode' }, tSurv, tArc),
    errEl, statusEl,
    h('div', { class: 'hub-actions' },
      h('button', { class: 'hub-btn secondary', type: 'button', id: 'backToRooms', text: '← Rooms', onclick: showLobby }),
      delBtn, enterBtn)));
  paint(view);
  syncTiles();
  poll(tick, 3000);
  enterBtn.focus();
}

// ---------- events from the running game ----------
// Why the game server closed the connection, in words for a player. The reasons
// are the ones server/index.js and gameRoom.js send; anything else is shown as is.
const KICK_REASONS = {
  'room closed': 'This room was closed by its owner.',
  'removed by the room owner': 'The room owner removed you from the room.',
  'signed in from another tab': 'You joined from another tab, so this one was disconnected.',
};
// location.reload() does not stop the page at once: the socket's close event follows
// the kicked message, and must not replace its notice with the generic one.
let leaving = false;
document.addEventListener('hub:kicked', (e) => {
  if (leaving) return;
  leaving = true;
  const reason = e.detail?.reason;
  setNotice(KICK_REASONS[reason] || (reason ? `You were removed from the room: ${reason}.` : 'You were removed from the room.'));
  location.reload();
});
document.addEventListener('hub:disconnected', () => {
  if (leaving) return;
  leaving = true;
  setNotice('The connection to the room was lost.');
  location.reload();
});

// ---------- boot ----------
function captureInvite() {
  const params = new URLSearchParams(location.search);
  const code = params.get('room');
  if (code && CODE_RE.test(code)) pendingInvite = code;
  if (params.has('room')) {
    params.delete('room');
    const qs = params.toString();
    history.replaceState(null, '', location.pathname + (qs ? `?${qs}` : '') + location.hash);
  }
}

async function boot() {
  mount(h('div', { class: 'hub-card' }, h('p', { class: 'hub-empty', text: 'Checking your session…' })));
  try {
    const user = await hub.restore();
    if (user) route(user);
    else showAuth(pendingInvite ? { notice: 'Log in or sign up to join your friend’s room.' } : {});
  } catch (e) {
    showAuth({ error: e.message, retry: boot });
  }
}

captureInvite();
boot();

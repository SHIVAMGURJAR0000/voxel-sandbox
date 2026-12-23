// "Request a feature": a player asks for something to be built, we answer with a
// price, they chat and say yes or no. Admins (named in the hub's settings) get an
// extra list with everybody's requests. All text from the network is inserted
// with textContent, never as HTML.
import * as hub from './api.js';

const STATUS = {
  new: ['Waiting for our reply', 'New'],
  quoted: ['We sent a price: your answer is needed', 'Price sent'],
  accepted: ['Accepted: payment pending', 'Accepted: collect payment'],
  declined: ['You said no', 'Player said no'],
  paid: ['Paid: we are building it', 'Paid: build it'],
  delivered: ['Delivered', 'Delivered'],
  closed: ['Closed', 'Closed'],
};
const NOT_A_COPY = 'We can\'t use the names, characters or designs from that movie or game. '
  + 'We can build you your own world, with new names, new heroes and new powers. '
  + 'It will have a similar kind of action, but it will not be a copy.';

function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === null || v === undefined || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'text') el.textContent = v;
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else el.setAttribute(k, v === true ? '' : v);
  }
  el.append(...kids.flat().filter(Boolean));
  return el;
}

let overlay = null;
let body = null;
let timer = null;
let view = 0;          // goes up on every screen change, so late replies are dropped
let adminTab = false;
let unread = 0;

const statusText = (r, asAdmin) => (STATUS[r.status] || [r.status, r.status])[asAdmin ? 1 : 0];

function show(...nodes) {
  clearInterval(timer);
  timer = null;
  view += 1;
  body.replaceChildren(...nodes.flat().filter(Boolean)); // screens pass lists and "false" for "not this one"
  return view;
}

export function closeRequests() {
  clearInterval(timer);
  view += 1;
  overlay?.remove();
  overlay = null;
  checkUnread();
}

export function openRequests() {
  if (overlay) return;
  body = h('div', { class: 'req-body' });
  overlay = h('div', { id: 'requestsPanel' },
    h('div', { class: 'hub-card wide req-card' },
      h('div', { class: 'hub-topbar' },
        h('h2', { class: 'hub-title', text: '✨ Request a feature' }),
        h('button', { class: 'hub-link', type: 'button', id: 'reqClose', text: 'Close ✕', onclick: closeRequests })),
      body));
  // Typing here must not move the player or open the inventory behind.
  overlay.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') closeRequests();
  });
  document.body.append(overlay);
  if (hub.hasStoredSession()) showList();
  else {
    show(h('p', { class: 'hub-sub', text: 'Log in to send us a request. That is how our reply reaches you.' }),
      h('button', { class: 'hub-btn primary', type: 'button', text: 'Log in or sign up', onclick: () => location.reload() }));
  }
}

async function showList() {
  const mine = show(h('p', { class: 'hub-empty', text: 'Loading…' }));
  let data;
  let list;
  try {
    data = await hub.myRequests();
    list = data.admin && adminTab ? (await hub.adminRequests()).requests : data.requests;
  } catch (e) {
    if (mine === view) show(h('p', { class: 'hub-error', text: e.message }), h('button', { class: 'hub-btn secondary', type: 'button', text: 'Try again', onclick: showList }));
    return;
  }
  if (mine !== view) return;
  const asAdmin = data.admin && adminTab;
  const tab = (label, value) => h('button', {
    class: 'hub-tab', type: 'button', 'aria-selected': String(adminTab === value), text: label,
    onclick: () => { adminTab = value; showList(); },
  });
  show(
    data.admin && h('div', { class: 'hub-tabs' }, tab('My requests', false), tab('All requests (admin)', true)),
    !asAdmin && h('button', { class: 'hub-btn primary block', type: 'button', id: 'reqNew', text: '+ New request', onclick: showForm }),
    !list.length && h('p', { class: 'hub-empty', text: asAdmin ? 'No requests yet.' : 'Tell us about the world or tools you want.' }),
    list.map((r) => h('button', { class: 'req-row', type: 'button', onclick: () => showThread(r.id) },
      h('span', { class: 'req-title' }, r.unread && h('span', { class: 'req-dot', text: '●' }), h('span', { text: r.title })),
      h('span', { class: 'req-meta', text: `${asAdmin ? `${r.username} · ` : ''}${statusText(r, asAdmin)}${r.price ? ` · ₹${r.price}` : ''}` }))),
  );
}

function showForm() {
  const title = h('input', { class: 'hub-input', maxlength: '80', placeholder: 'e.g. A battle world with superpowers', id: 'reqTitle' });
  const details = h('textarea', { class: 'hub-input req-text', maxlength: '1500', rows: '6', id: 'reqDetails',
    placeholder: 'What do you want to do there? Which powers or tools? How many friends will play?' });
  const error = h('p', { class: 'hub-error' });
  const send = h('button', { class: 'hub-btn primary', type: 'submit', text: 'Send request' });
  const form = h('form', {
    onsubmit: async (e) => {
      e.preventDefault();
      send.disabled = true;
      error.textContent = '';
      try {
        const made = await hub.createRequest(title.value, details.value);
        showThread(made.id);
      } catch (err) {
        error.textContent = err.message;
        send.disabled = false;
      }
    },
  },
  h('p', { class: 'hub-sub', text: 'Sending is free. We reply with what we can build and what it costs. We cannot use names, characters or designs from films or other games.' }),
  h('div', { class: 'hub-field' }, h('label', { for: 'reqTitle', text: 'Title' }), title),
  h('div', { class: 'hub-field' }, h('label', { for: 'reqDetails', text: 'What you want' }), details),
  error, send);
  show(h('button', { class: 'hub-link', type: 'button', text: '← Back', onclick: showList }), form);
  title.focus();
}

async function showThread(id) {
  const mine = show(h('p', { class: 'hub-empty', text: 'Loading…' }));
  const head = h('div');
  const messages = h('div', { class: 'req-messages' });
  const actions = h('div', { class: 'req-actions' });
  const error = h('p', { class: 'hub-error' });
  const reply = h('textarea', { class: 'hub-input req-text', maxlength: '1500', rows: '3', placeholder: 'Write a message…', id: 'reqReply' });
  const price = h('input', { class: 'hub-input req-price', type: 'number', min: '1', max: '1000000', placeholder: '₹ price', id: 'reqPrice' });
  let shown = '';
  let admin = false;

  // Runs a change, then redraws from what the server says now.
  const act = async (button, change) => {
    button.disabled = true;
    error.textContent = '';
    try {
      await change();
    } catch (e) {
      error.textContent = e.message;
    }
    button.disabled = false;
    shown = '';
    await load();
  };
  const button = (label, kind, change, buttonId) => h('button', {
    class: `hub-btn ${kind}`, type: 'button', text: label, id: buttonId,
    onclick: (e) => act(e.currentTarget, change),
  });

  function draw(data) {
    const r = data.request;
    admin = data.admin && adminTab;
    head.replaceChildren(
      h('div', { class: 'req-title', text: r.title }),
      h('div', { class: 'req-meta', text: `${admin ? `${r.username} · ` : ''}${statusText(r, admin)}${r.price ? ` · ₹${r.price}` : ''}` }));
    messages.replaceChildren(...data.messages.map((m) => h('div', { class: `req-message ${m.fromAdmin === admin ? 'me' : ''}` },
      h('b', { text: m.fromAdmin ? 'Team' : admin ? 'Player' : 'You' }),
      h('div', { text: m.body }),
      h('small', { text: new Date(m.createdAt).toLocaleString() }))));
    const status = (label, value, kind = 'secondary') => button(label, kind, () => hub.setRequestStatus(id, value), `req-${value}`);
    const todo = [];
    if (admin) {
      if (r.status === 'accepted') todo.push(status('Mark paid', 'paid', 'primary'));
      if (r.status === 'paid') todo.push(status('Mark delivered', 'delivered', 'primary'));
      if (['new', 'quoted', 'accepted', 'declined'].includes(r.status)) todo.push(status('Close request', 'closed', 'danger'));
    } else if (r.status === 'quoted') {
      todo.push(h('p', { class: 'hub-sub', text: 'Accepting does not charge you. You pay by UPI, outside the game; we share the details in this chat.' }),
        button(`Accept ₹${r.price}`, 'primary', () => hub.acceptRequest(id, r.price), 'reqAccept'),
        button('No thanks', 'secondary', () => hub.declineRequest(id), 'reqDecline'));
    }
    actions.replaceChildren(...todo);
    // The price is settled once paid for.
    price.hidden = quote.hidden = !['new', 'quoted', 'accepted', 'declined'].includes(r.status);
  }

  async function load() {
    let data;
    try {
      data = await hub.getRequest(id);
    } catch (e) {
      if (mine === view || body.contains(error)) error.textContent = e.message;
      return;
    }
    if (!body.contains(head)) return;
    const signature = JSON.stringify(data);
    if (signature === shown) return;
    shown = signature;
    draw(data);
    messages.scrollTop = messages.scrollHeight;
  }

  const send = button('Send', 'secondary', async () => {
    await hub.sayRequest(id, reply.value);
    reply.value = '';
  }, 'reqSend');
  const quote = button('Send with price', 'primary', async () => {
    await hub.quoteRequest(id, reply.value, Number(price.value));
    reply.value = '';
    price.value = '';
  }, 'reqQuote');
  const template = h('button', { class: 'hub-link', type: 'button', id: 'reqTemplate', text: 'Ready reply: we cannot copy a movie', onclick: () => { reply.value = NOT_A_COPY; reply.focus(); } });
  const adminTools = h('div', { class: 'req-admin' }, template, price, quote);

  const screen = show(h('button', { class: 'hub-link', type: 'button', text: '← Back', onclick: showList }),
    head, messages, actions, error, reply, h('div', { class: 'req-send' }, send, adminTools));
  adminTools.hidden = true;
  await load();
  if (screen !== view) return;
  adminTools.hidden = !admin;
  timer = setInterval(load, 10000);
}

// ---- the "you have a reply" badge ----

function paintBadges() {
  for (const badge of document.querySelectorAll('.req-badge')) badge.textContent = unread ? String(unread) : '';
}

export function requestsButton(className) {
  const button = h('button', { class: className, type: 'button', onclick: openRequests },
    h('span', { text: '✨ Request a feature ' }), h('span', { class: 'req-badge', text: unread ? String(unread) : '' }));
  return button;
}

export async function checkUnread() {
  if (!hub.hasStoredSession()) return;
  let data;
  try {
    data = await hub.unreadRequests();
  } catch {
    return; // signed out or the service is away: nothing to show
  }
  if (data.count > unread) {
    const text = data.admin ? 'New activity on feature requests.' : '💬 We replied to your request.';
    document.dispatchEvent(new CustomEvent('game:notice', { detail: { text: `${text} Press Esc, then "Request a feature".` } }));
  }
  unread = data.count;
  paintBadges();
}

document.getElementById('requestsBtn')?.addEventListener('click', openRequests);
setTimeout(checkUnread, 4000);
setInterval(checkUnread, 45000);

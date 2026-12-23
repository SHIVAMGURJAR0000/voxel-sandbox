// A short list of things to try, one at a time, so that a new player knows what
// to do next. It only watches: nothing in the game depends on it.
import { BLOCK as B } from './blocks.js';

const SAVED = 'voxel_goals';
const HIDDEN = 'voxel_goals_hidden';

const has = (...names) => (s) => names.some((n) => s.inventory.countItem(B[n].id) > 0);
const did = (...events) => (s) => events.some((e) => s.events.has(e));

export const GOALS = [
  { id: 'wood', text: 'Get some wood', how: 'Hold left-click on a tree trunk.', done: has('WOOD', 'PLANKS') },
  { id: 'table', text: 'Put down a Crafting Table', how: 'Press E, craft it from planks, then right-click the ground.', done: did('placed:CRAFTING_TABLE') },
  { id: 'cobble', text: 'Get cobblestone', how: 'Mine stone with a pickaxe.', done: has('COBBLE') },
  { id: 'pick', text: 'Make a stone pickaxe', how: '3 cobble and 2 sticks at the table.', done: has('STONE_PICKAXE', 'IRON_PICKAXE', 'DIAMOND_PICKAXE') },
  { id: 'furnace', text: 'Build a Furnace', how: '8 cobble at the table, then place it.', done: did('placed:FURNACE') },
  { id: 'iron', text: 'Smelt an iron ingot', how: 'Mine iron ore with the stone pickaxe, then use the furnace.', done: has('IRON_INGOT') },
  { id: 'crusher', text: 'Build your first machine', how: 'Craft a Crusher and place it.', done: did('placed:CRUSHER') },
  { id: 'power', text: 'Give it power', how: 'Place a Coal Engine or Hand Crank next to it.', done: did('placed:COAL_ENGINE', 'placed:HAND_CRANK', 'placed:WATER_WHEEL') },
  { id: 'part', text: 'Take something out of a machine', how: 'Right-click the crusher, put in wood, wait, take the pulp.', done: has('WOOD_PULP', 'PAPER', 'FLOUR', 'IRON_POWDER', 'COPPER_POWDER', 'LIME_POWDER') },
  { id: 'ride', text: 'Ride something you built', how: 'In the recipe book, press ? on a bicycle to see how.', done: did('ride') },
  { id: 'fly', text: 'Fly', how: 'Build a helicopter or an aeroplane.', done: did('fly') },
];

export class Guide {
  constructor(game) {
    this.game = game;
    this.events = new Set();
    let saved = [];
    try { saved = JSON.parse(localStorage.getItem(SAVED)) || []; } catch { /* start again */ }
    this.done = new Set(saved);
    this.hidden = localStorage.getItem(HIDDEN) === '1';
    this._clock = 0;
    this._first = true; // what you already have at the start is not news
    this._shown = '';
  }

  note(event) { this.events.add(event); }

  toggle() {
    this.hidden = !this.hidden;
    localStorage.setItem(HIDDEN, this.hidden ? '1' : '0');
    this._render();
  }

  update(dt) {
    this._clock -= dt;
    if (this._clock > 0) return;
    this._clock = 0.5;
    const state = { inventory: this.game.inventory, events: this.events };
    for (const goal of GOALS) {
      if (this.done.has(goal.id) || !goal.done(state)) continue;
      this.done.add(goal.id);
      localStorage.setItem(SAVED, JSON.stringify([...this.done]));
      if (!this._first) this.game.creation.say(`✓ Done: ${goal.text}`);
    }
    this._first = false;
    this._render();
  }

  _render() {
    const card = document.getElementById('goalCard');
    if (!card) return;
    const next = GOALS.find((g) => !this.done.has(g.id));
    const show = !!next && !this.hidden && !this.game.arcadeMode;
    card.classList.toggle('hidden', !show);
    if (!show || next.id === this._shown) return;
    this._shown = next.id;
    card.querySelector('.goal-count').textContent = `Goal ${GOALS.indexOf(next) + 1} of ${GOALS.length}`;
    card.querySelector('.goal-text').textContent = next.text;
    card.querySelector('.goal-how').textContent = next.how;
  }
}

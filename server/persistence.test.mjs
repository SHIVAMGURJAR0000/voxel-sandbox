import test from 'node:test';
import assert from 'node:assert/strict';
import { Persistence } from './persistence.js';

test('the edit log refuses new blocks once full, but still allows changing existing ones', () => {
  const p = new Persistence('t', { ephemeral: true, maxEdits: 2 });
  assert.equal(p.recordEdit(1, 10, 1, 3, 16), true);
  assert.equal(p.recordEdit(2, 10, 1, 3, 16), true);
  assert.equal(p.recordEdit(3, 10, 1, 3, 16), false, 'third distinct block is over the cap');
  assert.equal(p.editCount, 2);
  assert.equal(p.recordEdit(1, 10, 1, 5, 16), true, 'changing a block already in the log is fine');
  assert.equal(p.serialize()['0,0']['1,10,1'], 5);
  assert.equal(p.serialize()['0,0']['3,10,1'], undefined);
});

test('negative coordinates land in the right chunk and count once', () => {
  const p = new Persistence('t', { ephemeral: true });
  p.recordEdit(-1, 5, -1, 3, 16);
  p.recordEdit(-1, 5, -1, 2, 16);
  assert.equal(p.editCount, 1);
  assert.equal(p.serialize()['-1,-1']['15,5,15'], 2);
});

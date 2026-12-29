import assert from 'node:assert/strict';
import { test } from 'node:test';

import { describeBuild } from '../../src/version.js';

test('describeBuild shortens the commit and marks local checkouts', () => {
  assert.equal(describeBuild({ version: '1.2.3', commit: '0123456789abcdef' }), 'v1.2.3 · 0123456');
  assert.equal(describeBuild({ version: '1.2.3', commit: 'dev' }), 'v1.2.3 · dev');
  assert.equal(describeBuild({ version: '1.2.3', commit: null }), 'v1.2.3 · dev');
});

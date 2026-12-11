const assert = require('node:assert/strict');
const test = require('node:test');
const { BetaSharing } = require('./sharing.cjs');

const approved = { userId: 'approved-account', authenticated: true, earningApproved: true };

function fixture() {
  const calls = [];
  const summaries = [];
  let count = 20;
  let finishInitialization;
  const sdk = {
    async optIn() { calls.push('opt-in'); },
    init() {
      calls.push('init');
      return new Promise((resolve) => { finishInitialization = resolve; });
    },
    async optOut() {
      calls.push('opt-out');
      finishInitialization();
    },
    getNodeId: () => 'mllwtl_consumer_testnode',
    getTotalRequestCount: () => count,
  };
  return {
    calls,
    summaries,
    advance: (requests) => { count += requests; },
    sharing: new BetaSharing(sdk, () => {}, 250, (summary) => summaries.push(summary)),
  };
}

test('unapproved accounts cannot opt in or start the SDK', async () => {
  const { sharing, calls } = fixture();
  await assert.rejects(sharing.start({ ...approved, earningApproved: false }), /needs approval/);
  assert.deepEqual(calls, []);
});

test('pause stops initialization and freezes the account estimate', async () => {
  const { sharing, calls, advance } = fixture();
  await sharing.start(approved);
  advance(40);
  await sharing.stop();
  advance(4);
  assert.deepEqual(calls, ['opt-in', 'init', 'opt-out']);
  assert.equal(sharing.active, null);
  assert.equal(sharing.requestCount(approved.userId), 40);
  assert.equal(sharing.estimate(sharing.requestCount(approved.userId)), 0.01);
});

test('a different account starts from the current SDK count', async () => {
  const { sharing, advance, summaries } = fixture();
  await sharing.start(approved);
  advance(12);
  sharing.sampleActivity();
  sharing.sampleActivity();
  await sharing.stop();

  const next = { ...approved, userId: 'next-account' };
  await sharing.start(next);
  advance(6);
  assert.equal(sharing.requestCount(approved.userId), 12);
  assert.equal(sharing.requestCount(next.userId), 6);
  await sharing.stop();
  assert.deepEqual(summaries.map(({ userId, count }) => ({ userId, count })), [
    { userId: approved.userId, count: 12 }, { userId: next.userId, count: 6 },
  ]);
  assert.notEqual(summaries[0].deviceId, summaries[1].deviceId);
});

const assert = require('node:assert/strict');
const { mkdtempSync, rmSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const test = require('node:test');
const { ActivityOutbox, activityDeviceId } = require('./activity.cjs');

const userId = 'account-a';
const deviceId = activityDeviceId('mllwtl_consumer_testnode', userId);
const observedAt = '2026-12-11T12:00:00.000Z';

function outboxFile(t) {
  const directory = mkdtempSync(join(tmpdir(), 'earnbear-outbox-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return join(directory, 'activity.json');
}

function sample(count) {
  return { userId, deviceId, count, firstObservedAt: observedAt, lastObservedAt: observedAt };
}

test('batches merge and respect the activity API count limit', async (t) => {
  const sent = [];
  const outbox = new ActivityOutbox(outboxFile(t), async (batch) => {
    sent.push(batch);
    return { accepted: true, batchId: batch.batchId };
  });
  outbox.enqueue(sample(600));
  outbox.enqueue(sample(500));
  await outbox.sendNext(userId);
  await outbox.sendNext(userId);
  assert.deepEqual(sent.map((batch) => batch.activityCount), [1_000, 100]);
  assert.equal(sent[0].activityBytes, 0);
  assert.match(sent[0].activityDigest, /^[a-f0-9]{64}$/);
  assert.equal(outbox.hasPending(userId), false);
});

test('an unacknowledged batch survives restart and stays with its account', async (t) => {
  const file = outboxFile(t);
  let first;
  const outbox = new ActivityOutbox(file, async (batch) => {
    first = batch;
    throw new Error('Connection interrupted');
  });
  outbox.enqueue(sample(5));
  await assert.rejects(outbox.sendNext(userId), /Connection interrupted/);

  const sent = [];
  const restarted = new ActivityOutbox(file, async (batch) => {
    sent.push(batch);
    return { accepted: true, batchId: batch.batchId };
  });
  restarted.enqueue(sample(7));
  await restarted.sendNext('account-b');
  assert.deepEqual(sent, []);
  await restarted.sendNext(userId);
  assert.deepEqual(sent, [first]);
  await restarted.sendNext(userId);
  assert.equal(sent[1].activityCount, 7);
  assert.notEqual(sent[0].batchId, sent[1].batchId);
  assert.equal(restarted.hasPending(userId), false);
});

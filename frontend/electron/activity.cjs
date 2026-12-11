const { createHash, randomUUID } = require('node:crypto');
const { readFileSync, renameSync, writeFileSync } = require('node:fs');

const batchLimit = 1_000;

function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function activityDeviceId(nodeId, userId) {
  // The backend binds each device ID to one account. A beta SDK installation
  // can be used by multiple accounts, so its reporting ID includes the owner.
  return `mllwtl_consumer_beta_${digest([nodeId, userId]).slice(0, 32)}`;
}

class ActivityOutbox {
  constructor(file, upload) {
    this.file = file;
    this.upload = upload;
    try {
      this.queue = JSON.parse(readFileSync(file, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      this.queue = [];
    }
  }

  save(queue) {
    const temporary = `${this.file}.tmp`;
    writeFileSync(temporary, JSON.stringify(queue), { mode: 0o600 });
    renameSync(temporary, this.file);
    this.queue = queue;
  }

  enqueue({ userId, deviceId, count, firstObservedAt, lastObservedAt }) {
    if (!Number.isSafeInteger(count) || count <= 0) return;
    const queue = [...this.queue];
    const open = queue.findIndex((entry) => entry.userId === userId && entry.deviceId === deviceId && !entry.sealed && entry.activityCount < batchLimit);
    if (open !== -1) {
      const previous = queue[open];
      const added = Math.min(count, batchLimit - previous.activityCount);
      queue[open] = {
        ...previous, activityCount: previous.activityCount + added,
        lastOccurredAt: lastObservedAt > previous.lastOccurredAt ? lastObservedAt : previous.lastOccurredAt,
      };
      count -= added;
    }
    while (count > 0) {
      const size = Math.min(count, batchLimit);
      queue.push({
        userId, deviceId, batchId: `electron:${randomUUID()}`, activityCount: size,
        firstOccurredAt: firstObservedAt, lastOccurredAt: lastObservedAt, sealed: false,
      });
      count -= size;
    }
    this.save(queue);
  }

  hasPending(userId) {
    return this.queue.some((entry) => entry.userId === userId);
  }

  // The main process serializes sends with sign-in, sign-out, and sampling.
  async sendNext(userId) {
    const index = this.queue.findIndex((entry) => entry.userId === userId);
    if (index < 0) return;
    const entry = this.queue[index];
    if (!entry.sealed) {
      const queue = [...this.queue];
      queue[index] = { ...entry, sealed: true };
      this.save(queue);
    }
    const { deviceId, batchId, activityCount, firstOccurredAt, lastOccurredAt } = entry;
    const batch = { deviceId, batchId, activityCount, activityBytes: 0, firstOccurredAt, lastOccurredAt };
    const receipt = await this.upload({ ...batch, activityDigest: digest(batch) });
    if (receipt?.accepted !== true || receipt.batchId !== batchId) {
      throw new Error('Earnbear did not acknowledge the provisional activity batch.');
    }
    this.save(this.queue.filter((queued) => queued.batchId !== batchId));
  }
}

module.exports = { ActivityOutbox, activityDeviceId };

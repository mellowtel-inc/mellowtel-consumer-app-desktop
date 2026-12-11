const SDK_VERSION = '700.0.37';
const DEFAULT_MICRO_USD_PER_REQUEST = 273.8229102517104;

class BetaSharing {
  constructor(sdk, onFailure, rate = DEFAULT_MICRO_USD_PER_REQUEST) {
    this.sdk = sdk;
    this.onFailure = onFailure;
    this.rate = Number.isFinite(rate) && rate > 0 ? rate : DEFAULT_MICRO_USD_PER_REQUEST;
    this.active = null;
    this.completed = new Map();
  }

  async start(account) {
    const { userId, authenticated, earningApproved } = account;
    if (!authenticated || !earningApproved || !userId) {
      throw new Error('Your account needs approval before sharing can start.');
    }
    if (!this.sdk) throw new Error('The Mellowtel beta configuration key is missing.');
    if (this.active) return;

    const baseline = this.sdk.getTotalRequestCount();
    try {
      await this.sdk.optIn();
      const run = { userId, baseline, initialization: this.sdk.init() };
      this.active = run;
      // SDK approval can wait and retry. Keep Pause responsive during that wait.
      void run.initialization.catch(() => this.onFailure(run));
    } catch (error) {
      await this.sdk.optOut();
      throw error;
    }
  }

  async stop() {
    const run = this.active;
    if (!run) return;
    await this.sdk.optOut();
    await run.initialization.catch(() => {});
    this.completed.set(run.userId, this.requestCount(run.userId));
    this.active = null;
  }

  requestCount(userId) {
    const completed = this.completed.get(userId) ?? 0;
    if (this.active?.userId !== userId) return completed;
    return completed + Math.max(0, this.sdk.getTotalRequestCount() - this.active.baseline);
  }

  estimate(requestCount) {
    return Math.round(requestCount * this.rate) / 1_000_000;
  }
}

module.exports = { BetaSharing, SDK_VERSION };

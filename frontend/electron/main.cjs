const { app, BrowserWindow, clipboard, ipcMain, session, shell } = require('electron');
const { mkdirSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { BetaSharing, SDK_VERSION } = require('./sharing.cjs');
const { ActivityOutbox } = require('./activity.cjs');
const { watchMellowtelConnection } = require('./mellowtel-connection.cjs');

const website = 'https://earnbear.app';
const defaultMellowtelIntegration = 'consumer'; // Matches the Go client's integration namespace.
const index = path.join(__dirname, '../dist-electron/index.html');
const indexURL = pathToFileURL(index).href;
const allowedLinkOrigins = new Set([website, 'https://x.com', 'https://discord.gg', 'https://www.tiktok.com']);
const signedOut = { userId: '', email: '', name: '', authenticated: false, earningApproved: false, emailVerified: false };
const sharingConnections = {
  paused: { connection: 'disconnected', detail: 'Paused — tap to start again.' },
  waiting: { connection: 'connecting', detail: 'Waiting for Mellowtel approval…' },
  connecting: { connection: 'connecting', detail: 'Connecting to Mellowtel…' },
  connected: { connection: 'connected', detail: 'Connected. Waiting for Mellowtel requests.' },
  retrying: { connection: 'connecting', detail: 'Connection interrupted. Waiting to reconnect…' },
};
const activitySyncInterval = 15 * 60 * 1_000;
const nextActivitySync = new Map();

app.setName('Earnbear Beta');
const dataDirectory = path.join(app.getPath('appData'), 'Earnbear Beta');
mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
app.setPath('userData', dataDirectory);
app.enableSandbox();

let window;
let accountSession;
let sharing;
let activity;
let connection;
let account = signedOut;
let unavailable = '';
let pending = Promise.resolve();
let authTimer;
let closing = false;
let readyToQuit = false;

function serialize(operation) {
  const result = pending.then(operation);
  pending = result.catch(() => {});
  return result;
}

async function request(endpoint, body) {
  const response = await accountSession.fetch(`${website}${endpoint}`, {
    method: body === undefined ? 'GET' : 'POST',
    credentials: 'include',
    redirect: 'error',
    signal: AbortSignal.timeout(12_000),
    ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const payload = await response.json();
  if (!response.ok || payload.success === false) {
    throw new Error(payload.message || 'Earnbear could not complete that request.');
  }
  return payload;
}

function emit(event, payload) {
  if (window && !window.isDestroyed()) window.webContents.send(`earnbear:${event}`, payload);
}

function status() {
  const active = Boolean(sharing.active && sharing.active.userId === account.userId);
  const error = unavailable;
  const approved = account.earningApproved && !error;
  const count = sharing.requestCount(account.userId);
  const currentConnection = sharingConnections[active ? connection.state : 'paused'];
  return {
    connection: currentConnection.connection, detail: error || currentConnection.detail,
    paused: !active, approved, sharingAccess: error ? 'unavailable' : approved ? 'approved' : 'not_approved',
    chromeFound: true, deviceId: account.authenticated ? sharing.reportingDeviceId(account.userId) : '', version: SDK_VERSION,
    jobsCompleted: count, jobsFailed: 0, bytesUsedToday: 0,
    totalJobsCompleted: count, totalJobsFailed: 0, successRate: 0,
    totalEarnedUsd: 0, sessionEarnedUsd: 0, earningsReady: false,
    betaEstimateUsd: sharing.estimate(count),
  };
}

function publish() {
  emit('auth:update', account);
  emit('status:update', status());
}

async function syncActivity(force = false) {
  const { userId, authenticated, earningApproved } = account;
  if (!authenticated || !earningApproved || !activity.hasPending(userId)) return;
  if (!force && Date.now() < (nextActivitySync.get(userId) ?? 0)) return;

  nextActivitySync.set(userId, Date.now() + activitySyncInterval);
  try {
    await activity.sendNext(userId);
  } catch (error) {
    console.warn('Provisional activity is queued for retry:', error.message);
  }
}

async function stopAndSync() {
  await sharing.stop();
  await syncActivity(true);
}

async function refreshAccount() {
  try {
    const { user, earningApproved } = await request('/api/auth/session');
    const next = user?.sub ? {
      userId: user.sub, email: user.email ?? '', name: user.name ?? user.preferredUsername ?? '',
      authenticated: true, emailVerified: user.emailVerified === true,
      earningApproved: user.emailVerified === true && earningApproved === true,
    } : signedOut;
    if (!next.earningApproved || next.userId !== account.userId) await sharing.stop();
    account = next;
    unavailable = '';
  } catch {
    await sharing.stop();
    account = { ...account, earningApproved: false };
    unavailable = 'Could not verify account approval. Sharing is paused.';
  }
  publish();
  return account;
}

async function signOut() {
  await stopAndSync();
  await accountSession.clearStorageData({ storages: ['cookies'] });
  account = signedOut;
  unavailable = '';
  publish();
}

function setupBridge() {
  const operations = {
    GetStatus: status,
    GetAuthState: () => serialize(refreshAccount),
    CheckSharingApproval: () => serialize(async () => { await refreshAccount(); return status(); }),
    Connect: () => serialize(async () => {
      const current = await refreshAccount();
      if (closing) return;
      if (!sharing.active) connection.reset();
      await sharing.start(current);
      publish();
    }),
    Disconnect: () => serialize(async () => { await stopAndSync(); publish(); }),
    SignIn: (email, password) => serialize(async () => {
      await signOut();
      await request('/api/auth/login', { email, password });
      return refreshAccount();
    }),
    SignOut: () => serialize(signOut),
    SignUp: (email, password, affiliateCode) => request('/api/auth/signup', { email, password, affiliateCode }),
    ConfirmSignUp: (email, code) => request('/api/auth/confirm', { email, code }),
    ResendSignUpCode: (email) => request('/api/auth/resend', { email }),
    JoinWaitlist: (email, waitlistReferralCode, affiliateCode) => request('/api/waitlist', { email, waitlistReferralCode, affiliateCode }),
    SaveWaitlistProfile: (email, onboardingToken, country, devices, x, tiktok, discord, onboardingCompleted) =>
      request('/api/waitlist-profile', { email, onboardingToken, country, devices, socialClaims: { x, tiktok, discord }, onboardingCompleted }),
    CopyText: (value) => clipboard.writeText(value),
    OpenURL: (value) => {
      const url = new URL(value);
      if (!allowedLinkOrigins.has(url.origin) || url.username || url.password) throw new Error('Unsupported external link.');
      return shell.openExternal(url.href);
    },
    Quit: () => app.quit(),
  };

  for (const [name, run] of Object.entries(operations)) {
    ipcMain.handle(`earnbear:${name}`, (event, ...args) => {
      const frame = event.senderFrame;
      if (event.sender !== window?.webContents || !frame || frame.parent || frame.url !== indexURL) {
        throw new Error('Unrecognized Earnbear window.');
      }
      return run(...args);
    });
  }
}

async function start() {
  accountSession = session.fromPartition('persist:earnbear-beta-account', { cache: false });
  const key = process.env.EARNBEAR_MELLOWTEL_KEY?.trim() || defaultMellowtelIntegration;
  const Mellowtel = require('mellowtel-electron').default;
  const sdk = new Mellowtel(key, { disableLogs: true });
  activity = new ActivityOutbox(path.join(dataDirectory, 'provisional-activity.json'), (batch) =>
    request('/api/rewards/activity', {
      ...batch, appVersion: 'electron-beta', protocolVersion: SDK_VERSION, platform: process.platform, integration: 'consumer',
    }),
  );
  sharing = new BetaSharing(sdk, (run) => {
    void serialize(async () => {
      if (sharing.active !== run) return;
      await sharing.stop();
      unavailable = 'Mellowtel could not start sharing.';
      publish();
    }).catch(() => app.quit());
  }, Number(process.env.EARNBEAR_TEST_MICRO_USD_PER_REQUEST), (summary) => activity.enqueue(summary));
  connection = watchMellowtelConnection(() => emit('status:update', status()));

  window = new BrowserWindow({
    width: 410, height: 750, minWidth: 360, minHeight: 610, autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      partition: 'persist:earnbear-beta-ui', contextIsolation: true, nodeIntegration: false, sandbox: true,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.webContents.on('will-navigate', (event) => event.preventDefault());
  window.webContents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  setupBridge();
  await window.loadFile(index);
  authTimer = setInterval(() => {
    if (!account.authenticated || closing) return;
    void serialize(async () => {
      await refreshAccount();
      sharing.sampleActivity();
      await syncActivity();
    }).catch(() => app.quit());
  }, 30_000);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => window?.focus());
  app.on('window-all-closed', () => app.quit());
  app.on('before-quit', (event) => {
    if (!sharing || readyToQuit) return;
    event.preventDefault();
    if (closing) return;
    closing = true;
    clearInterval(authTimer);
    void serialize(stopAndSync).finally(() => {
      connection.dispose();
      readyToQuit = true;
      app.quit();
    }).catch(() => {});
  });
  app.whenReady().then(start).catch((error) => {
    console.error('Earnbear Beta failed to start:', error.message);
    app.exit(1);
  });
}

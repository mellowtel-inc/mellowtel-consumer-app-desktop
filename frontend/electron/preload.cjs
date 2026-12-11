const { contextBridge, ipcRenderer } = require('electron');

const methods = [
  'Connect', 'Disconnect', 'GetStatus', 'GetAuthState', 'CheckSharingApproval',
  'SignIn', 'SignOut', 'SignUp', 'ConfirmSignUp', 'ResendSignUpCode', 'JoinWaitlist',
  'SaveWaitlistProfile', 'OpenURL', 'Quit',
];

// Match the existing renderer's desktop bridge so both hosts use the same UI.
const App = Object.fromEntries(methods.map((method) => [
  method, (...args) => ipcRenderer.invoke(`earnbear:${method}`, ...args),
]));
contextBridge.exposeInMainWorld('go', { main: { App } });
contextBridge.exposeInMainWorld('runtime', {
  EventsOn(event, listener) {
    if (event !== 'status:update' && event !== 'auth:update') return () => {};
    const handler = (_event, data) => listener(data);
    const channel = `earnbear:${event}`;
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },
  ClipboardSetText: (value) => ipcRenderer.invoke('earnbear:CopyText', value),
});

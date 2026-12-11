const { channel } = require('node:diagnostics_channel');

const requests = channel('http.client.request.start');

function watchMellowtelConnection(onChange) {
  let state = 'waiting';
  let latestRequest;

  function setState(next) {
    if (next === state) return;
    state = next;
    onChange();
  }

  function observe({ request }) {
    if (request.host !== 'ws.mellow.tel' || request.getHeader('upgrade') !== 'websocket') return;
    latestRequest = request;
    setState('connecting');

    function connectionLost() {
      if (latestRequest === request) setState('retrying');
    }

    request.once('response', connectionLost);
    request.once('error', connectionLost);
    request.once('upgrade', (_response, socket) => {
      if (latestRequest !== request) return;
      socket.once('close', connectionLost);
      setState('connected');
    });
  }

  requests.subscribe(observe);
  return {
    get state() { return state; },
    reset() {
      latestRequest = undefined;
      setState('waiting');
    },
    dispose() {
      requests.unsubscribe(observe);
      latestRequest = undefined;
    },
  };
}

module.exports = { watchMellowtelConnection };

const assert = require('node:assert/strict');
const { channel } = require('node:diagnostics_channel');
const { EventEmitter } = require('node:events');
const test = require('node:test');
const { watchMellowtelConnection } = require('./mellowtel-connection.cjs');

const requests = channel('http.client.request.start');

function begin(host = 'ws.mellow.tel') {
  const request = Object.assign(new EventEmitter(), { host, getHeader: () => 'websocket' });
  requests.publish({ request });
  return request;
}

test('only a Mellowtel WebSocket upgrade marks sharing connected', (t) => {
  const states = [];
  const connection = watchMellowtelConnection(() => states.push(connection.state));
  t.after(() => connection.dispose());

  begin('earnbear.app');
  const first = begin();
  first.emit('response');
  const second = begin();
  const socket = new EventEmitter();
  second.emit('upgrade', {}, socket);
  socket.emit('close');

  assert.deepEqual(states, ['connecting', 'retrying', 'connecting', 'connected', 'retrying']);
});

test('an old socket closing after pause cannot change the next session', (t) => {
  const connection = watchMellowtelConnection(() => {});
  t.after(() => connection.dispose());

  const old = begin();
  const socket = new EventEmitter();
  old.emit('upgrade', {}, socket);
  connection.reset();
  socket.emit('close');
  assert.equal(connection.state, 'waiting');
});

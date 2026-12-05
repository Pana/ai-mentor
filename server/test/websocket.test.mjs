import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import { once } from 'node:events';
import { randomBytes } from 'node:crypto';
import { acceptWebSocket } from '../src/websocket.mjs';

/** A server that records each message and close it gets, and a raw client socket that has finished the handshake. */
async function connect() {
  const messages = [];
  let closed = false;
  const server = http.createServer();
  server.on('upgrade', (req, socket, head) => {
    acceptWebSocket(req, socket, head, (data, binary) => messages.push({ data, binary }), () => { closed = true; });
  });
  server.listen(0);
  await once(server, 'listening');
  const socket = net.connect(server.address().port, '127.0.0.1');
  await once(socket, 'connect');
  socket.write(['GET / HTTP/1.1', 'Host: test', 'Upgrade: websocket', 'Connection: Upgrade',
    `Sec-WebSocket-Key: ${randomBytes(16).toString('base64')}`, 'Sec-WebSocket-Version: 13', '\r\n'].join('\r\n'));
  const received = [];
  socket.on('data', data => received.push(data));
  await once(socket, 'data'); // the 101 answer
  received.length = 0;
  const settle = () => new Promise(resolve => setTimeout(resolve, 50));
  const done = () => { socket.destroy(); server.close(); };
  return { socket, messages, received, isClosed: () => closed, settle, done };
}

/** One masked client frame, as a browser sends it; `rsv` sets the reserved bits (0x70) of the first byte. */
function frame(opcode, payload, fin = true, rsv = 0) {
  const body = Buffer.from(payload);
  const mask = randomBytes(4);
  let header;
  if (body.length < 126) header = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | body.length]);
  else if (body.length <= 0xffff) { header = Buffer.alloc(4); header[1] = 0x80 | 126; header.writeUInt16BE(body.length, 2); }
  else { header = Buffer.alloc(10); header[1] = 0x80 | 127; header.writeUInt32BE(0, 2); header.writeUInt32BE(body.length, 6); }
  header[0] = (fin ? 0x80 : 0) | rsv | opcode;
  const masked = Buffer.from(body.map((byte, i) => byte ^ mask[i % 4]));
  return Buffer.concat([header, mask, masked]);
}

test('a text message in one frame arrives as it was sent', async () => {
  const c = await connect();
  c.socket.write(frame(0x1, '{"type":"ping"}'));
  await c.settle();
  assert.deepEqual(c.messages, [{ data: '{"type":"ping"}', binary: false }]);
  c.done();
});

test('a large message split over frames, as Chromium sends it, arrives whole', async () => {
  const c = await connect();
  const text = JSON.stringify({ type: 'input.image', image: `/9j/${'A'.repeat(400_000)}`, turn: 3 });
  const pieces = [];
  for (let i = 0; i < text.length; i += 131_000) pieces.push(text.slice(i, i + 131_000));
  pieces.forEach((piece, i) => c.socket.write(frame(i === 0 ? 0x1 : 0x0, piece, i === pieces.length - 1)));
  await c.settle();
  assert.equal(c.isClosed(), false);
  assert.equal(c.messages.length, 1);
  assert.equal(c.messages[0].data, text);
  c.done();
});

test('a ping between the frames of one message is answered and the message still arrives', async () => {
  const c = await connect();
  c.socket.write(frame(0x2, Buffer.from([1, 2]), false));
  c.socket.write(frame(0x9, 'hi'));
  c.socket.write(frame(0x0, Buffer.from([3]), true));
  await c.settle();
  assert.deepEqual(c.messages.map(m => [m.binary, [...m.data]]), [[true, [1, 2, 3]]]);
  assert.equal(Buffer.concat(c.received)[0], 0x8A); // pong
  c.done();
});

test('a continuation with no message open closes the connection', async () => {
  const c = await connect();
  c.socket.write(frame(0x0, 'stray'));
  await c.settle();
  assert.equal(c.isClosed(), true);
  assert.deepEqual(c.messages, []);
  c.done();
});

test('a new message before the open one is finished closes the connection', async () => {
  const c = await connect();
  c.socket.write(frame(0x1, 'first', false));
  c.socket.write(frame(0x1, 'second'));
  await c.settle();
  assert.equal(c.isClosed(), true);
  assert.deepEqual(c.messages, []);
  c.done();
});

test('a message over the limit, all frames together, closes the connection', async () => {
  const c = await connect();
  const piece = 'A'.repeat(1_000_000);
  for (let i = 0; i < 4; i++) c.socket.write(frame(i === 0 ? 0x1 : 0x0, piece, false));
  c.socket.write(frame(0x0, 'A', true));
  await new Promise(resolve => setTimeout(resolve, 300));
  assert.equal(c.isClosed(), true);
  assert.deepEqual(c.messages, []);
  c.done();
});

test('a frame with a reserved bit set closes the connection: no extension was agreed', async () => {
  const c = await connect();
  c.socket.write(frame(0x1, 'compressed?', true, 0x40));
  await c.settle();
  assert.equal(c.isClosed(), true);
  assert.deepEqual(c.messages, []);
  c.done();
});

test('a message in too many frames, even empty ones, closes the connection', async () => {
  const c = await connect();
  const empty = frame(0x0, '', false);
  c.socket.write(Buffer.concat([frame(0x1, '', false), ...Array(5000).fill(empty)]));
  await c.settle();
  assert.equal(c.isClosed(), true);
  assert.deepEqual(c.messages, []);
  c.done();
});

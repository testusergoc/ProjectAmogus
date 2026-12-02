'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const { EventEmitter } = require('events');
const { WsConnection, MAX_MESSAGE } = require(path.join(__dirname, '..', 'server', 'ws.js'));

class FakeSocket extends EventEmitter {
  constructor() {
    super();
    this.destroyed = false;
    this.ended = false;
    this.writes = [];
  }
  setNoDelay() {}
  write(buf) { this.writes.push(Buffer.from(buf)); return true; }
  end() { this.ended = true; }
}

function frame(opcode, payload, opts) {
  const p = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload));
  const fin = !opts || opts.fin !== false;
  const masked = !opts || opts.masked !== false;
  const len = p.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  header[0] = (fin ? 0x80 : 0) | opcode;
  if (!masked) return Buffer.concat([header, p]);
  header[1] |= 0x80;
  const mask = Buffer.from([0x12, 0x34, 0x56, 0x78]);
  const data = Buffer.from(p);
  for (let i = 0; i < data.length; i++) data[i] ^= mask[i & 3];
  return Buffer.concat([header, mask, data]);
}

function connect() {
  const socket = new FakeSocket();
  const conn = new WsConnection(socket, {});
  return { socket, conn };
}

test('WsConnection собирает маскированные фрагменты', () => {
  const { socket, conn } = connect();
  const got = [];
  conn.on('message', (m) => got.push(m));
  socket.emit('data', frame(0x1, 'hel', { fin: false }));
  socket.emit('data', frame(0x0, 'lo', { fin: true }));
  assert.deepStrictEqual(got, ['hello']);
  assert.strictEqual(conn.closed, false);
});

test('WsConnection отклоняет немаркированный клиентский фрейм', () => {
  const { socket, conn } = connect();
  socket.emit('data', frame(0x1, 'hi', { masked: false }));
  assert.strictEqual(conn.closed, true);
  assert.strictEqual(socket.ended, true);
});

test('WsConnection отклоняет control-фрейм больше 125 байт', () => {
  const { socket, conn } = connect();
  socket.emit('data', frame(0x9, Buffer.alloc(126)));
  assert.strictEqual(conn.closed, true);
});

test('WsConnection отклоняет continuation без начала', () => {
  const { socket, conn } = connect();
  socket.emit('data', frame(0x0, 'orphan', { fin: true }));
  assert.strictEqual(conn.closed, true);
});

test('WsConnection ограничивает суммарный размер фрагментов', () => {
  const { socket, conn } = connect();
  socket.emit('data', frame(0x1, Buffer.alloc(1024), { fin: false }));
  for (let i = 0; i <= Math.ceil(MAX_MESSAGE / 1024); i++) {
    if (conn.closed) break;
    socket.emit('data', frame(0x0, Buffer.alloc(1024), { fin: false }));
  }
  assert.strictEqual(conn.closed, true);
});

test('WsConnection не смешивает новый data-фрейм с незавершённым', () => {
  const { socket, conn } = connect();
  socket.emit('data', frame(0x1, 'first', { fin: false }));
  socket.emit('data', frame(0x1, 'second', { fin: true }));
  assert.strictEqual(conn.closed, true);
});
test('WsConnection не копит бесконечное число фрагментов', () => {
  const { socket, conn } = connect();
  // Пустые continuation-фреймы: байтовый лимит их не ловит, число — ловит.
  socket.emit('data', frame(0x1, Buffer.alloc(0), { fin: false }));
  for (let i = 0; i < 2000 && !conn.closed; i++) {
    socket.emit('data', frame(0x0, Buffer.alloc(0), { fin: false }));
  }
  assert.strictEqual(conn.closed, true, 'соединение закрыто по лимиту фрагментов');
});

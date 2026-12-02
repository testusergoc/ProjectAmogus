/* ============================================================
 *  VOID PROTOCOL — ws.js
 *  Минимальный WebSocket-сервер (RFC 6455) без зависимостей:
 *  рукопожатие, фреймы (текст/пинг/закрытие), маскирование.
 * ============================================================ */
'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_MESSAGE = 256 * 1024;
// Сколько кусков может быть в одном сообщении: 1024 куска по 256 байт
// покрывают любой легальный пакет, но не дают копить бесконечный массив.
const MAX_FRAGMENTS = 1024;

class WsConnection extends EventEmitter {
  constructor(socket, req) {
    super();
    this.socket = socket;
    this.req = req;
    this.buffer = Buffer.alloc(0);
    this.closed = false;
    this.fragments = [];
    this.fragmentOpcode = 0;
    this.fragmentBytes = 0;
    socket.setNoDelay(true);
    socket.on('data', (chunk) => this._onData(chunk));
    socket.on('close', () => this._cleanup());
    socket.on('error', () => this._cleanup());
    socket.on('end', () => this._cleanup());
  }

  _cleanup() {
    if (this.closed) return;
    this.closed = true;
    this.fragments = [];
    this.fragmentBytes = 0;
    this.emit('close');
  }

  _onData(chunk) {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (this.buffer.length > MAX_MESSAGE * 2) { this.close(1009); return; }
    // Разбираем все полные фреймы в буфере.
    for (;;) {
      const frame = this._nextFrame();
      if (!frame) break;
      this._handleFrame(frame);
      if (this.closed) break;
    }
  }

  _nextFrame() {
    const buf = this.buffer;
    if (buf.length < 2) return null;
    const fin = (buf[0] & 0x80) !== 0;
    const opcode = buf[0] & 0x0f;
    const masked = (buf[1] & 0x80) !== 0;
    let len = buf[1] & 0x7f;
    let offset = 2;
    if (len === 126) {
      if (buf.length < 4) return null;
      len = buf.readUInt16BE(2);
      offset = 4;
    } else if (len === 127) {
      if (buf.length < 10) return null;
      const big = buf.readBigUInt64BE(2);
      if (big > BigInt(MAX_MESSAGE)) { this.close(1009); return null; }
      len = Number(big);
      offset = 10;
    }
    // Клиент обязан маскировать фреймы (RFC 6455, 5.1).
    if (!masked) { this.close(1002); return null; }
    // Control-фреймы не фрагментируются и не превышают 125 байт.
    if (opcode >= 0x8 && (!fin || len > 125)) { this.close(1002); return null; }
    let mask = null;
    if (masked) {
      if (buf.length < offset + 4) return null;
      mask = buf.slice(offset, offset + 4);
      offset += 4;
    }
    if (buf.length < offset + len) return null;
    const payload = Buffer.from(buf.slice(offset, offset + len));
    if (mask) for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
    this.buffer = buf.slice(offset + len);
    return { fin, opcode, payload };
  }

  _handleFrame(f) {
    switch (f.opcode) {
      case 0x0: // continuation
        if (!this.fragments.length) { this.close(1002); return; }
        // Лимит по байтам не спасает от тысяч пустых фрагментов: массив
        // фрагментов рос без ограничения и съедал память сервера.
        if (this.fragments.length >= MAX_FRAGMENTS) { this.close(1009); return; }
        this.fragmentBytes += f.payload.length;
        if (this.fragmentBytes > MAX_MESSAGE) { this.close(1009); return; }
        this.fragments.push(f.payload);
        if (f.fin) this._dispatchMessage(Buffer.concat(this.fragments), this.fragmentOpcode);
        break;
      case 0x1: case 0x2:
        if (this.fragments.length) { this.close(1002); return; }
        if (!f.fin) {
          this.fragmentOpcode = f.opcode;
          this.fragments = [f.payload];
          this.fragmentBytes = f.payload.length;
          if (this.fragmentBytes > MAX_MESSAGE) this.close(1009);
        } else this._dispatchMessage(f.payload, f.opcode);
        break;
      case 0x8:
        this._sendFrame(0x8, Buffer.alloc(0));
        this.socket.end();
        this._cleanup();
        break;
      case 0x9: // ping
        this._sendFrame(0xa, f.payload);
        break;
      case 0xa: // pong
        break;
      default:
        break;
    }
  }

  _dispatchMessage(payload, opcode) {
    this.fragments = [];
    this.fragmentBytes = 0;
    this.fragmentOpcode = 0;
    if (opcode !== 0x1 && opcode !== 0x2) return;
    const text = payload.toString('utf8');
    this.emit('message', text);
  }

  _sendFrame(opcode, payload) {
    if (this.closed || this.socket.destroyed) return;
    const len = payload.length;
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
    header[0] = 0x80 | opcode;
    try {
      this.socket.write(Buffer.concat([header, payload]));
    } catch (e) {
      this._cleanup();
    }
  }

  send(text) {
    if (this.closed) return;
    this._sendFrame(0x1, Buffer.from(String(text), 'utf8'));
  }

  close(code) {
    if (this.closed) return;
    try {
      if (code) {
        const b = Buffer.alloc(2);
        b.writeUInt16BE(code || 1000, 0);
        this._sendFrame(0x8, b);
      }
    } catch (e) { /* ignore */ }
    this.closed = true;
    this.buffer = Buffer.alloc(0);
    this.fragments = [];
    this.fragmentBytes = 0;
    try { this.socket.end(); } catch (e) { /* ignore */ }
    this.emit('close');
  }
}

/** Навешивает обработчик upgrade на http.Server. */
function attach(httpServer, onConnection) {
  httpServer.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    const upgrade = (req.headers['upgrade'] || '').toLowerCase();
    if (!key || upgrade !== 'websocket') {
      socket.destroy();
      return;
    }
    const accept = crypto.createHash('sha1').update(key + GUID).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\n' +
      'Upgrade: websocket\r\n' +
      'Connection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n'
    );
    const conn = new WsConnection(socket, req);
    onConnection(conn, req);
  });
}

module.exports = { attach, WsConnection, MAX_MESSAGE };

'use strict';

const CrewWire = (() => {
  const version = 'crew-remote-v1';
  const encode = new TextEncoder();
  const decode = new TextDecoder();
  const jsonBytes = value => encode.encode(JSON.stringify(value));
  const json = bytes => JSON.parse(decode.decode(bytes));
  const b64 = data => btoa(String.fromCharCode(...new Uint8Array(data)))
    .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
  const unb64 = (text, length) => {
    if (typeof text !== 'string' || !/^[\w-]+$/.test(text)) throw Error('base64');
    const result = Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), x => x.charCodeAt(0));
    if (result.length !== length || b64(result) !== text) throw Error('base64');
    return result;
  };
  const isID = id => typeof id === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id);
  const join = (...parts) => {
    const data = new Uint8Array(parts.reduce((n, part) => n + part.length, 0));
    let at = 0;
    for (const part of parts) { data.set(part, at); at += part.length; }
    return data;
  };
  const secretKey = bytes => crypto.subtle.importKey('raw', bytes, 'HKDF', false, ['deriveKey', 'deriveBits']);

  function validEndpoint(text) {
    if (typeof text !== 'string') return false;
    if (/^wss:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(text)) return true;
    return ['127.0.0.1', 'localhost'].includes(location.hostname) && /^ws:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(text);
  }

  async function createCipher(key, challenge, client, mode, id, server = false) {
    function derive(direction) {
      return crypto.subtle.deriveKey({
        name: 'HKDF', hash: 'SHA-256', salt: join(challenge, client),
        info: encode.encode(`${version}/${mode}/${id}/${direction}`)
      }, key, {name: 'AES-GCM', length: 256}, false, [server === (direction === 'mac') ? 'encrypt' : 'decrypt']);
    }
    const [outgoing, incoming] = await Promise.all([derive(server ? 'mac' : 'client'), derive(server ? 'client' : 'mac')]);
    let sent = 0n, received = 0n;
    function algorithm(count) {
      const iv = new Uint8Array(12);
      new DataView(iv.buffer).setBigUint64(4, count);
      return {name: 'AES-GCM', iv, tagLength: 128};
    }
    return {
      async open(input) { return json(await crypto.subtle.decrypt(algorithm(received++), incoming, input)); },
      async seal(value) { return new Uint8Array(await crypto.subtle.encrypt(algorithm(sent++), outgoing, jsonBytes(value))); }
    };
  }

  class Connection {
    constructor(endpoint, mode, credentials, deviceName = '', client) {
      if (!validEndpoint(endpoint) || !isID(credentials.id)) throw Error('address');
      const path = mode === 'resume' ? '/v1/socket/resume/' + credentials.id : '/v1/socket';
      this.socket = new WebSocket(endpoint + path);
      this.socket.binaryType = 'arraybuffer';
      this.step = 0;
      this.ready = this.wait();
      this.socket.addEventListener('message', event => {
        this.receive(event.data, mode, credentials, deviceName, client).catch(error => this.close(error));
      });
      this.socket.addEventListener('close', () => this.close());
      this.socket.addEventListener('error', () => this.close());
    }

    wait() {
      return new Promise((resolve, reject) => {
        if (this.awaiting) { reject(Error('busy')); return; }
        const timeout = setTimeout(() => this.close(Error('timeout')), 12000);
        this.awaiting = {
          resolve: value => { clearTimeout(timeout); this.awaiting = null; resolve(value); },
          reject: error => { clearTimeout(timeout); this.awaiting = null; reject(error); }
        };
      });
    }

    async receive(data, mode, credentials, deviceName, client) {
      if (!(data instanceof ArrayBuffer) || data.byteLength > 1000000 || !this.awaiting) throw Error('packet');
      const step = this.step++;
      if (step === 0) {
        const challenge = unb64(json(data).challenge, 32);
        const nonce = crypto.getRandomValues(new Uint8Array(32));
        const key = mode === 'pair' ? await secretKey(unb64(credentials.key, 32)) : credentials.key;
        if (mode === 'pair') this.pairSeed = {key, salt: join(challenge, nonce)};
        this.cipher = await createCipher(key, challenge, nonce, mode, credentials.id);
        const payload = await this.cipher.seal({proof: version, name: deviceName, client});
        this.socket.send(join(jsonBytes({mode, id: credentials.id, nonce: b64(nonce)}), Uint8Array.of(10), payload));
        return;
      }
      if (!this.cipher) throw Error('cipher');
      const value = await this.cipher.open(data);
      if (mode === 'pair' && value.ok === true) {
        if (!isID(value.device) || !this.pairSeed) throw Error('pair');
        const {key, salt} = this.pairSeed;
        this.pairSeed = null;
        const root = await crypto.subtle.deriveBits({
          name: 'HKDF', hash: 'SHA-256', salt, info: encode.encode(version + '/device/' + value.device)
        }, key, 256);
        value.deviceKey = await secretKey(root);
      }
      this.awaiting?.resolve(value);
    }

    async request(action, values = {}) {
      if (this.socket.readyState !== WebSocket.OPEN || this.awaiting || !this.cipher) throw Error('offline');
      const request = crypto.randomUUID();
      const bytes = await this.cipher.seal({...values, action, request});
      if (this.socket.readyState !== WebSocket.OPEN) throw Error('offline');
      const reply = this.wait();
      try { this.socket.send(bytes); } catch (error) { this.close(error); }
      const result = await reply;
      if (result.request !== request) { this.close(); throw Error('response'); }
      return result;
    }

    close(error = Error('offline')) {
      this.awaiting?.reject(error);
      if (this.socket.readyState < WebSocket.CLOSING) this.socket.close();
    }
  }

  function vault() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open('crew-remote-v1');
      request.onupgradeneeded = () => request.result.createObjectStore('device');
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
  }

  async function credentials(value) {
    const db = await vault();
    try {
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('device', value === undefined ? 'readonly' : 'readwrite');
        const store = tx.objectStore('device');
        const query = value === undefined ? store.get('paired') : value === null ? store.delete('paired') : store.put(value, 'paired');
        tx.oncomplete = () => resolve(query.result);
        tx.onabort = () => reject(tx.error);
        tx.onerror = () => reject(tx.error);
      });
    } finally { db.close(); }
  }

  return {Connection, validEndpoint, credentials, base64: unb64, isID};
})();

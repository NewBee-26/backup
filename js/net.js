/* 热搜找不同 · 实时联机传输层
 * 不需要自建服务器：用公共 MQTT over WebSocket 代理做房间消息总线（wss 直连，跨设备跨网络）。
 * 同一房间号 = 同一主题；房主用 retain 快照保存房间状态，新玩家进房立刻拿到最新房间。
 * 关键：同时连多个公共 broker 并双写双收——避免两个人落在不同 broker 上互相看不见。
 * 网络完全不可用时退回 BroadcastChannel（同浏览器多标签页）兜底，保证本地也能演示。
 */
'use strict';

const Net = {
  BROKERS: ['wss://broker.emqx.io:8084/mqtt', 'wss://broker.hivemq.com:8884/mqtt'],
  NS: 'hfd/v2/',
  clients: [],           // [{ c, url }]
  code: null,
  status: 'idle',        // idle | connecting | online | offline
  broker: '',
  onStatus: null,
  onMsg: null,
  onLobby: null,
  onBoard: null,
  onReady: null,
  lobby: new Map(),
  _gen: 0,
  _timer: null,
  _bc: null,
  _seen: new Set(),
  _lib: null,
  _lobbyOnly: false,
  _subs: null,

  gameTopic(code) { return this.NS + 'g/' + code; },
  lobbyTopic(code) { return this.NS + 'l/' + code; },
  get online() { return this.status === 'online' && this.clients.length > 0; },
  get client() { return this.clients[0] ? this.clients[0].c : null; },

  setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.onStatus && this.onStatus(s);
  },

  /* 只订阅大厅房间名片，不进房 */
  watchLobby() {
    if (this.status === 'online' && this.code) return;
    if (this.status === 'connecting') return;
    this.open('lobby', true);
  },

  /* 打开某个房间的实时通道 */
  open(code, lobbyOnly) {
    this.close();
    this._lobbyOnly = !!lobbyOnly;
    this.code = String(code);
    this.lobby.clear();
    this._seen.clear();
    const gen = ++this._gen;
    this.setStatus('connecting');
    this._openBC();
    this._loadLib(() => { if (gen === this._gen) this._connectAll(gen); });
  },

  /* 已在线时只切换订阅主题，不重建连接（秒进房） */
  retopic(code) {
    code = String(code);
    if (this.status !== 'online' || !this.clients.length) { this.open(code); return false; }
    const prev = this.code;
    this.code = code;
    this._lobbyOnly = false;
    this._seen.clear();
    this.lobby.clear();
    if (this._bc) { try { this._bc.close(); } catch (e) {} this._bc = null; }
    this._openBC();
    this._subs = this._buildSubs();
    this.clients.forEach(({ c }) => {
      try {
        if (prev && prev !== code) c.unsubscribe(this.gameTopic(prev), () => {});
        c.subscribe(this._subs, () => {});
      } catch (e) {}
    });
    this.onReady && this.onReady();
    return true;
  },

  _buildSubs() {
    const subs = {};
    subs[this.NS + 'l/+'] = { qos: 0 };
    subs[this.NS + 'board/+'] = { qos: 0 };
    if (!this._lobbyOnly && this.code && this.code !== 'lobby') subs[this.gameTopic(this.code)] = { qos: 0 };
    return subs;
  },

  /* mqtt 库按需注入：首屏不为它付出 300KB 的下载与解析 */
  _loadLib(cb) {
    if (typeof mqtt !== 'undefined') return cb();
    if (!this._lib) {
      this._lib = new Promise(res => {
        const sc = document.createElement('script');
        sc.src = 'js/mqtt.min.js';
        sc.onload = () => res(true);
        sc.onerror = () => res(false);
        document.head.appendChild(sc);
      });
    }
    this._lib.then(() => cb());
  },

  /* 同时连所有 broker，任一可用即在线 */
  _connectAll(gen) {
    if (gen !== this._gen) return;
    if (typeof mqtt === 'undefined') { this.setStatus('offline'); return; }
    this._subs = this._buildSubs();
    this.BROKERS.forEach(url => this._connectOne(url, gen));
    setTimeout(() => {
      if (gen !== this._gen) return;
      if (!this.clients.length && this.status !== 'offline') {
        this.setStatus('offline');
        this._later(() => this._connectAll(gen), 3000);
      }
    }, 9000);
  },

  _connectOne(url, gen) {
    let settled = false;
    let c;
    const drop = () => {
      const before = this.clients.length;
      this.clients = this.clients.filter(x => x.c !== c);
      if (before && !this.clients.length && gen === this._gen) {
        this.setStatus('offline');
        this._later(() => this._connectAll(gen), 2500);
      }
    };
    try {
      c = mqtt.connect(url, {
        clientId: 'hfd_' + Math.random().toString(36).slice(2, 11),
        clean: true, keepalive: 30, connectTimeout: 6000,
        reconnectPeriod: 0, protocolVersion: 4
      });
    } catch (e) { return; }

    c.on('connect', () => {
      if (settled) return;
      settled = true;
      if (gen !== this._gen) { try { c.end(true); } catch (e) {} return; }
      if (!this.clients.some(x => x.c === c)) this.clients.push({ c, url });
      this.broker = this.clients[0].url;
      this.setStatus('online');
      try { c.subscribe(this._subs || this._buildSubs(), () => {}); } catch (e) {}
      c.on('message', (topic, payload) => this._in(topic, payload, gen));
      c.on('close', drop);
      c.on('error', () => {});
      this.onReady && this.onReady();
    });
    c.on('error', () => {
      if (!settled) { settled = true; try { c.end(true); } catch (e) {} }
    });
    c.on('close', () => { if (settled) drop(); });
  },

  _in(topic, payload, gen) {
    const text = payload ? payload.toString() : '';
    let msg = null;
    if (text) { try { msg = JSON.parse(text); } catch (e) { return; } }
    if (topic.indexOf(this.NS + 'board/') === 0) {
      const bkey = decodeURIComponent(topic.slice((this.NS + 'board/').length));
      this.onBoard && this.onBoard(bkey, msg);
      return;
    }
    if (topic.indexOf(this.NS + 'l/') === 0) {
      const code = topic.slice((this.NS + 'l/').length);
      if (msg) this.lobby.set(code, { meta: msg, at: Date.now() });
      else this.lobby.delete(code);
      this.onLobby && this.onLobby(this.lobbyList());
      return;
    }
    if (!this.code || topic !== this.gameTopic(this.code)) return;
    if (msg) this._dispatch(msg);
  },

  _dispatch(msg) {
    if (msg.mid) {
      if (this._seen.has(msg.mid)) return;
      this._seen.add(msg.mid);
      if (this._seen.size > 800) this._seen.clear();
    }
    this.onMsg && this.onMsg(msg);
  },

  newMid() { return Date.now().toString(36) + Math.random().toString(36).slice(2, 7); },

  /* 房间内广播（qos0；retain 只有房主发快照时用） */
  send(msg, retain) {
    if (!msg) return;
    msg.mid = msg.mid || this.newMid();
    const topic = this.gameTopic(this.code);
    if (this.online) {
      const body = JSON.stringify(msg);
      this.clients.forEach(({ c }) => {
        try { c.publish(topic, body, { qos: 0, retain: !!retain }); } catch (e) {}
      });
    } else if (this._bc) {
      this._bc.postMessage(msg);
    }
  },

  /* 大厅里公开房间的名片（retain，房主定时刷新） */
  sendLobby(meta) {
    if (!this.online || !meta) return;
    const body = JSON.stringify(meta);
    this.clients.forEach(({ c }) => {
      try { c.publish(this.lobbyTopic(meta.code), body, { qos: 0, retain: true }); } catch (e) {}
    });
  },
  clearLobby(code) {
    if (!this.online || !code) return;
    this.clients.forEach(({ c }) => {
      try { c.publish(this.lobbyTopic(code), '', { qos: 0, retain: true }); } catch (e) {}
    });
  },
  /* 全局排行榜：按名字 retained 一条，重玩即覆盖 */
  sendBoard(name, payload) {
    if (!this.online || !name) return false;
    try {
      this.client.publish(this.NS + 'board/' + encodeURIComponent(name), JSON.stringify(payload), { qos: 0, retain: true });
      return true;
    } catch (e) { return false; }
  },
  lobbyList() {
    const now = Date.now(), out = [];
    this.lobby.forEach((v, code) => {
      if (now - v.at < 16000 && v.meta && v.meta.code) out.push(Object.assign({}, v.meta, { age: now - v.at }));
    });
    return out.sort((a, b) => (b.count || 0) - (a.count || 0));
  },

  _openBC() {
    if (typeof BroadcastChannel === 'undefined') return;
    try {
      this._bc = new BroadcastChannel('hotfind_rt_' + this.code);
      this._bc.onmessage = e => { if (e.data) this._dispatch(e.data); };
    } catch (e) { this._bc = null; }
  },

  close() {
    this._gen++;
    clearTimeout(this._timer);
    this.clients.forEach(({ c }) => { try { c.end(true); } catch (e) {} });
    this.clients = [];
    if (this._bc) { try { this._bc.close(); } catch (e) {} this._bc = null; }
    this._seen.clear();
    this.code = null;
    this.broker = '';
    this._subs = null;
    this.setStatus('idle');
  }
};

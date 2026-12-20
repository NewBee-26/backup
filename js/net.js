/* 热搜找不同 · 实时联机传输层
 * 不需要自建服务器：用公共 MQTT over WebSocket 代理做房间消息总线（wss 直连，跨设备跨网络）。
 * 同一房间号 = 同一主题；房主用 retain 快照保存房间状态，新玩家进房立刻拿到最新房间。
 * 关键：同时连多个公共 broker 并双写双收——避免两个人落在不同 broker 上互相看不见。
 * 网络完全不可用时退回 BroadcastChannel（同浏览器多标签页）兜底，保证本地也能演示。
 */
"use strict";

const Net = {
  BROKERS: [
    "wss://broker.emqx.io:8084/mqtt",
    "wss://broker.hivemq.com:8884/mqtt",
  ],
  NS: "hfd/v2/",
  clients: [], // [{ c, url }]
  code: null,
  status: "idle", // idle | connecting | online | offline
  broker: "",
  onStatus: null,
  onMsg: null,
  onLobby: null,
  onBoard: null,
  onReady: null,
  lobby: new Map(),
  _gen: 0,
  _timers: new Set(), // 所有延迟任务（重连/watchdog），close 时统一取消
  _gapTimer: null, // 10s 间隙自检
  _want: false, // 是否处于联机场景（大厅/榜单/房间）；false 时绝不做任何重连
  _fails: 0, // 连续失败次数，用于指数退避
  _bc: null,
  _seen: new Set(),
  _lib: null,
  _lobbyOnly: false,
  _subs: null,

  gameTopic(code) {
    return this.NS + "g/" + code;
  },
  lobbyTopic(code) {
    return this.NS + "l/" + code;
  },
  get online() {
    return this.status === "online" && this.clients.length > 0;
  },
  get client() {
    return this.clients[0] ? this.clients[0].c : null;
  },

  setStatus(s) {
    if (this.status === s) return;
    this.status = s;
    this.onStatus && this.onStatus(s);
  },

  /* 只订阅大厅房间名片，不进房 */
  watchLobby() {
    this._want = true;
    if (this.status === "online" && this.code) return;
    if (this.status === "connecting") return;
    this.open("lobby", true);
  },

  /* 打开某个房间的实时通道 */
  open(code, lobbyOnly) {
    this.close();
    this._want = true;
    this._fails = 0;
    this._lobbyOnly = !!lobbyOnly;
    this.code = String(code);
    this.lobby.clear();
    this._seen.clear();
    const gen = ++this._gen;
    this.setStatus("connecting");
    this._openBC();
    this._startGapCheck();
    this._loadLib(() => {
      if (gen === this._gen) this._connectAll(gen);
    });
  },

  /* 退回纯单机：不再需要 broker，停止一切后台网络活动 */
  idle() {
    if (this.code && this.code !== "lobby") return; // 在房间里，防御性忽略
    this.close();
  },

  /* 已在线时只切换订阅主题，不重建连接（秒进房） */
  retopic(code) {
    code = String(code);
    if (this.status !== "online" || !this.clients.length) {
      this.open(code);
      return false;
    }
    const prev = this.code;
    this.code = code;
    this._lobbyOnly = false;
    this._seen.clear();
    this.lobby.clear();
    if (this._bc) {
      try {
        this._bc.close();
      } catch (e) {}
      this._bc = null;
    }
    this._openBC();
    this._subs = this._buildSubs();
    this.clients.forEach(({ c }) => {
      try {
        if (prev && prev !== code)
          c.unsubscribe(this.gameTopic(prev), () => {});
        c.subscribe(this._subs, () => {});
      } catch (e) {}
    });
    this.onReady && this.onReady();
    return true;
  },

  _buildSubs() {
    const subs = {};
    subs[this.NS + "l/+"] = { qos: 0 };
    subs[this.NS + "board/+"] = { qos: 0 };
    if (!this._lobbyOnly && this.code && this.code !== "lobby")
      subs[this.gameTopic(this.code)] = { qos: 0 };
    return subs;
  },

  /* mqtt 库按需注入：首屏不为它付出 300KB 的下载与解析 */
  _loadLib(cb) {
    if (typeof mqtt !== "undefined") return cb();
    if (!this._lib) {
      this._lib = new Promise((res) => {
        const sc = document.createElement("script");
        sc.src = "js/mqtt.min.js";
        sc.onload = () => res(true);
        sc.onerror = () => res(false);
        document.head.appendChild(sc);
      });
    }
    this._lib.then(() => cb());
  },

  /* 延迟任务：登记句柄，close/idle 时可统一取消 */
  _later(fn, ms) {
    const t = setTimeout(() => {
      this._timers.delete(t);
      fn();
    }, ms);
    this._timers.add(t);
    return t;
  },

  /* 指数退避：5s → 10s → 20s → …，封顶 60s，避免 broker 宕机时被重连捶爆 */
  _backoff() {
    return Math.min(60000, 5000 * Math.pow(2, this._fails));
  },

  /* 间隙自检：想要连接、但没有活连接、也没有任何计划中的重试 → 立即补（兜底僵尸状态） */
  _startGapCheck() {
    this._stopGapCheck();
    this._gapTimer = setInterval(() => {
      if (!this._want || this.clients.length) return;
      if (this.status === "connecting" || this._timers.size) return;
      this._connectAll(this._gen);
    }, 10000);
  },
  _stopGapCheck() {
    if (this._gapTimer) {
      clearInterval(this._gapTimer);
      this._gapTimer = null;
    }
  },

  /* 补齐缺失的 broker 连接（已连上的不重复连），任一可用即在线 */
  _connectAll(gen) {
    if (gen !== this._gen || !this._want) return;
    if (typeof mqtt === "undefined") {
      this.setStatus("offline");
      return;
    }
    this._subs = this._buildSubs();
    this.BROKERS.forEach((url) => {
      if (!this.clients.some((x) => x.url === url)) this._connectOne(url, gen);
    });
    this._later(() => {
      if (gen !== this._gen || !this._want) return;
      if (!this.clients.length) {
        this.setStatus("offline"); // setStatus 内部去重，不会重复触发事件
        const d = this._backoff();
        this._fails++;
        this._later(() => this._connectAll(gen), d);
      }
    }, 9000);
  },

  _connectOne(url, gen) {
    let settled = false;
    let c;
    const drop = () => {
      const before = this.clients.length;
      this.clients = this.clients.filter((x) => x.c !== c);
      if (before && !this.clients.length && gen === this._gen && this._want) {
        this.setStatus("offline");
        const d = this._backoff();
        this._fails++;
        this._later(() => {
          if (gen === this._gen && this._want) this._connectAll(gen);
        }, d);
      }
    };
    try {
      c = mqtt.connect(url, {
        clientId: "hfd_" + Math.random().toString(36).slice(2, 11),
        clean: true,
        keepalive: 30,
        connectTimeout: 6000,
        reconnectPeriod: 0,
        protocolVersion: 4,
      });
    } catch (e) {
      return;
    }

    c.on("connect", () => {
      if (settled) return;
      settled = true;
      if (gen !== this._gen) {
        try {
          c.end(true);
        } catch (e) {}
        return;
      }
      if (!this.clients.some((x) => x.c === c)) this.clients.push({ c, url });
      this.broker = this.clients[0].url;
      this._fails = 0; // 连上即清零退避
      this.setStatus("online");
      try {
        c.subscribe(this._subs || this._buildSubs(), () => {});
      } catch (e) {}
      c.on("message", (topic, payload) => this._in(topic, payload, gen));
      c.on("close", drop);
      c.on("error", () => {});
      this.onReady && this.onReady();
    });
    c.on("error", () => {
      if (!settled) {
        settled = true;
        try {
          c.end(true);
        } catch (e) {}
      }
    });
    c.on("close", () => {
      if (settled) drop();
    });
  },

  _in(topic, payload, gen) {
    const text = payload ? payload.toString() : "";
    let msg = null;
    if (text) {
      try {
        msg = JSON.parse(text);
      } catch (e) {
        return;
      }
    }
    if (topic.indexOf(this.NS + "board/") === 0) {
      // 解码兜底：broker 是公开的，任何人都能发畸形编码的主题，不能让 decodeURIComponent 炸掉消息处理（A5）
      let bkey = topic.slice((this.NS + "board/").length);
      try {
        bkey = decodeURIComponent(bkey);
      } catch (e) {
        /* 畸形编码，用原文 */
      }
      this.onBoard && this.onBoard(bkey, msg);
      return;
    }
    if (topic.indexOf(this.NS + "l/") === 0) {
      const code = topic.slice((this.NS + "l/").length);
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

  newMid() {
    return Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  },

  /* 房间内广播（qos0；retain 只有房主发快照时用） */
  send(msg, retain) {
    if (!msg) return;
    msg.mid = msg.mid || this.newMid();
    const topic = this.gameTopic(this.code);
    if (this.online) {
      const body = JSON.stringify(msg);
      this.clients.forEach(({ c }) => {
        try {
          c.publish(topic, body, { qos: 0, retain: !!retain });
        } catch (e) {}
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
      try {
        c.publish(this.lobbyTopic(meta.code), body, { qos: 0, retain: true });
      } catch (e) {}
    });
  },
  clearLobby(code) {
    if (!this.online || !code) return;
    this.clients.forEach(({ c }) => {
      try {
        c.publish(this.lobbyTopic(code), "", { qos: 0, retain: true });
      } catch (e) {}
    });
  },
  /* B1：清掉房间快照（发空的保留消息，中转站就会删掉它）。
     房主离开时调，否则过期快照一直挂着，后来者一进房就拿到一个死房间 */
  clearRoom(code) {
    if (!this.online || !code) return;
    this.clients.forEach(({ c }) => {
      try {
        c.publish(this.gameTopic(code), "", { qos: 0, retain: true });
      } catch (e) {}
    });
  },
  /* 全局排行榜：按名字 retained 一条，重玩即覆盖 */
  sendBoard(name, payload) {
    if (!this.online || !name) return false;
    try {
      this.client.publish(
        this.NS + "board/" + encodeURIComponent(name),
        JSON.stringify(payload),
        { qos: 0, retain: true },
      );
      return true;
    } catch (e) {
      return false;
    }
  },
  lobbyList() {
    const now = Date.now(),
      out = [];
    this.lobby.forEach((v, code) => {
      if (!v.meta || !v.meta.code) return;
      // B7：优先按名片自带的发送时间算年龄（房主设备盖的戳）——
      // 中转站会把死房间的旧名片反复重新投递，按接收时间算每次都会
      // "复活"16 秒；按发送时间算，旧名片一眼认出。旧版本房主的名片
      // 没盖戳，退回按接收时间算（老行为）。房主设备时间慢 16 秒以上时
      // 他的房间不在大厅显示（计划里已接受的代价），房号/链接不受影响
      const age = v.meta.at != null ? now - v.meta.at : now - v.at;
      if (age < 16000) out.push(Object.assign({}, v.meta, { age }));
    });
    return out.sort((a, b) => (b.count || 0) - (a.count || 0));
  },

  _openBC() {
    if (typeof BroadcastChannel === "undefined") return;
    try {
      this._bc = new BroadcastChannel("hotfind_rt_" + this.code);
      this._bc.onmessage = (e) => {
        if (e.data) this._dispatch(e.data);
      };
    } catch (e) {
      this._bc = null;
    }
  },

  close() {
    this._gen++;
    this._want = false;
    this._timers.forEach((t) => clearTimeout(t));
    this._timers.clear();
    this._stopGapCheck();
    this.clients.forEach(({ c }) => {
      try {
        c.end(true);
      } catch (e) {}
    });
    this.clients = [];
    if (this._bc) {
      try {
        this._bc.close();
      } catch (e) {}
      this._bc = null;
    }
    this._seen.clear();
    this.code = null;
    this.broker = "";
    this._subs = null;
    this._fails = 0;
    this.setStatus("idle");
  },
};

/* 热搜找不同 · 主逻辑 */
"use strict";

const $ = (s) => document.querySelector(s);
const $$ = (s) => Array.from(document.querySelectorAll(s));
const SAVE_KEY = "hotfind_save_v1";

const State = {
  mode: "single",
  chapterIndex: 0,
  found: new Set(),
  hits: {},
  selected: new Set(),
  elapsed: 0,
  hintsLeft: 2,
  hintsUsed: 0,
  paused: false,
  early: false,
  article: null,
  result: null,
  timerId: null,
  startedAt: 0,
  mp: {
    room: null,
    code: null,
    myId: null,
    myName: "",
    avatar: "",
    isHost: false,
    eggsLeft: 3,
    splats: {},
    splatTimers: {},
    botTimers: [],
    loop: null,
    roundId: 0,
    lastPush: 0,
    lastStateAt: 0,
    joinDeadline: 0,
    firstDoneAt: 0,
    wasOffline: false,
    lastProgFound: -1, // 上次发送进度时的证据数（C1①：变了才发）
    lastProgAt: -99, // 上次发送进度时的秒数（用于 5 秒保活）
    expandLive: false, // 战况面板是否展开（默认只显示前 3 名）
    stateDirty: false, // C1②：房间有变动、需要发快照（攒着，到最小间隔统一发）
    stateSeq: 0, // B5：发快照用的递增版本号（房主专用）
    lastStateV: 0, // B5：收快照时记下的最新版本号（防旧快照回盖）
  },
};

const IMG_CACHE = {};
const Save = loadSave();
function loadSave() {
  try {
    const s = JSON.parse(localStorage.getItem(SAVE_KEY));
    return Object.assign(
      {
        unlocked: 1,
        cleared: [],
        chapterScores: {},
        chapterOutcomes: {},
        earlyCount: 0,
        fullCount: 0,
        mpWins: 0,
        achievements: [],
        nickname: "",
        realName: "",
      },
      s || {},
    );
  } catch (e) {
    return {
      unlocked: 1,
      cleared: [],
      chapterScores: {},
      chapterOutcomes: {},
      earlyCount: 0,
      fullCount: 0,
      mpWins: 0,
      achievements: [],
      nickname: "",
      realName: "",
    };
  }
}
function persist() {
  localStorage.setItem(SAVE_KEY, JSON.stringify(Save));
}
function gradeOfScore(s) {
  return s >= 95
    ? "S+"
    : s >= 87
      ? "S"
      : s >= 75
        ? "A"
        : s >= 62
          ? "B"
          : s >= 48
            ? "C"
            : "D";
}
const HOT_HEATS = [1120, 980, 860, 740, 620, 500, 390, 280, 180];
// 榜单共 10 条：玩家稿 + 9 条底榜。底榜优先按最近通关章节倒序排列，词条取决于该关成功/失败，其余用不重复通用词条补齐
function getHotBase(mode) {
  const used = new Set(),
    out = [];
  function add(text, tag) {
    if (!text || used.has(text) || out.length >= 9) return;
    used.add(text);
    out.push({ text, tag, heat: HOT_HEATS[out.length] });
  }
  if (mode === "cleared") add("#当事人清白#", "爆");
  for (let i = State.chapterIndex - 1; i >= 0 && out.length < 9; i--) {
    const ch = CHAPTERS[i],
      score = Save.chapterScores[ch.id];
    if (!score) continue;
    const outcome =
      Save.chapterOutcomes[ch.id] || (score >= 75 ? "confirmed" : "cleared");
    add(
      CHAPTER_HOT[i] ? CHAPTER_HOT[i][outcome] : ch.title,
      outcome === "confirmed" ? "沸" : "热",
    );
  }
  HOTSEARCH_FILLERS.forEach((t) => {
    if (out.length < 9) add(t, "热");
  });
  return out;
}

/* ---------- 全局排行榜（实时，同名覆盖） ---------- */
const Board = {
  map: new Map(),
  pending: null,
  KEY: "hotfind_board_cache",
  load() {
    try {
      const raw = localStorage.getItem(this.KEY);
      if (raw)
        JSON.parse(raw).forEach((e) => {
          // 跳过历史遗留的 0 分条目（A6 清理）
          if (e && e.name && e.score > 0) this.map.set(e.name, e);
        });
    } catch (e) {}
  },
  save() {
    try {
      // C6：本地缓存只留分数最高的 30 条 + 自己的条目（榜外也能显示自己名次）
      const top = Array.from(this.map.values())
        .sort((a, b) => b.score - a.score || a.at - b.at)
        .slice(0, 30);
      const me = (Save.realName || "").trim();
      if (me && this.map.has(me) && !top.some((e) => e.name === me))
        top.push(this.map.get(me));
      localStorage.setItem(this.KEY, JSON.stringify(top));
    } catch (e) {}
  },
  total() {
    return CHAPTERS.reduce(
      (sum, ch) => sum + (Save.chapterScores[ch.id] || 0),
      0,
    );
  },
  done() {
    return CHAPTERS.filter((ch) => (Save.chapterScores[ch.id] || 0) > 0).length;
  },
  grade(total) {
    return gradeOfScore(Math.round((total || 0) / Math.max(1, this.done())));
  },
  ingest(name, data) {
    if (!name || !data || typeof data.score !== "number") return;
    if (data.score <= 0) return; // 0 分条目直接丢弃（A6 清理，含 broker 上的历史垃圾）
    const cur = this.map.get(name);
    if (cur && cur.at && data.at && data.at < cur.at) return;
    this.map.set(name, {
      name,
      score: data.score,
      cleared: data.cleared || 0,
      chapter: data.chapter || "",
      grade: data.grade || this.grade(data.score),
      at: data.at || Date.now(),
    });
    this.save();
    if (
      ($("#board") && $("#board").classList.contains("active")) ||
      ($("#finalsummary") && $("#finalsummary").classList.contains("active"))
    )
      this.render();
  },
  submit() {
    const name = (Save.realName || "").trim();
    if (!name) return;
    const total = this.total();
    if (total <= 0) return; // 0 分 = 没玩过/没得分，不上榜（A6）
    const payload = {
      score: total,
      cleared: Save.cleared.length,
      chapter: (CHAPTERS[State.chapterIndex] || CHAPTERS[0]).id,
      grade: this.grade(total),
      at: Date.now(),
    };
    this.ingest(name, payload);
    if (!Net.sendBoard(name, payload)) this.pending = payload;
  },
  flush() {
    if (!this.pending) return;
    const name = (Save.realName || "").trim();
    if (name && Net.sendBoard(name, this.pending)) this.pending = null;
  },
  rows() {
    return Array.from(this.map.values()).sort(
      (a, b) => b.score - a.score || a.at - b.at,
    );
  },
  render() {
    const boxes = $$(".board-mount");
    if (!boxes.length) return;
    const rows = this.rows();
    const me = (Save.realName || "").trim();
    let html;
    if (!rows.length) {
      html = `<div class="board-empty">还没有人上榜，你就是第一个 🏆<br><span style="font-size:12px;opacity:.7">打完一局会自动上榜</span></div>`;
    } else {
      const TOP = 30; // C6：页面只展示 Top 30，自己在榜外则底部单独显示
      const head = `<div class="board-row board-head"><span>名次</span><span>玩家</span><span>总分</span><span>进度</span></div>`;
      const rowHtml = (e, i) => {
        const medal = ["🥇", "🥈", "🥉"][i] || i + 1;
        const mine = me && e.name === me;
        return `<div class="board-row${mine ? " me" : ""}">
          <span class="brank">${medal}</span>
          <span class="bname">${escapeHtml(e.name)}${mine ? " <b>（我）</b>" : ""}</span>
          <span class="bscore">${e.score}</span>
          <span class="binfo">${e.cleared || 0}/5 关 · ${e.grade || ""}</span>
        </div>`;
      };
      const myIdx = me ? rows.findIndex((e) => e.name === me) : -1;
      html = head + rows.slice(0, TOP).map(rowHtml).join("");
      if (myIdx >= TOP) {
        // 我在 30 名外：分隔线 + 我的真实排名行
        html +=
          `<div class="board-gap">—— 未进入 Top 30 ——</div>` +
          rowHtml(rows[myIdx], myIdx);
      } else if (myIdx === -1 && me) {
        // 有名字但没成绩（0 分不上榜）
        html += `<div class="board-gap">你还未上榜 · 打完一局会自动上榜</div>`;
      }
    }
    boxes.forEach((box) => {
      box.innerHTML = html;
    });
  },
};

/* ---------- 屏幕切换 ---------- */
// 成就图鉴：未解锁只给暗示，解锁后公开条件
function renderAchievements() {
  const list = $("#achList");
  if (!list) return;
  const gotCount = ACHIEVEMENTS.filter((a) =>
    Save.achievements.includes(a.id),
  ).length;
  $("#achCount").textContent = `${gotCount}/${ACHIEVEMENTS.length}`;
  list.innerHTML = ACHIEVEMENTS.map((a) => {
    const unlocked = Save.achievements.includes(a.id);
    return `<div class="ach-card${unlocked ? " got" : ""}">
      <div class="ach-icon">${unlocked ? a.icon : "🔒"}</div>
      <div class="ach-body">
        <div class="ach-name">${unlocked ? a.name : "？？？"}</div>
        <div class="ach-desc">${unlocked ? a.desc : a.hint}</div>
      </div>
      <div class="ach-state">${unlocked ? "已解锁" : "未解锁"}</div>
    </div>`;
  }).join("");
}
function updateHomeBadges() {
  const b = $("#homeAchBtn");
  if (b)
    b.innerHTML = `🎖️ 成就图鉴 <span class="ach-mini">${Save.achievements.length}/${ACHIEVEMENTS.length}</span>`;
}
function showScreen(id) {
  $$(".screen").forEach((s) => s.classList.toggle("active", s.id === id));
  $$(".overlay").forEach((o) => o.classList.remove("active"));
  if (id !== "game") {
    $$(".scene-actor").forEach((n) => n.remove());
    clearTimeout(State.actorTimer);
  }
  const rule = $(".rule-btn");
  if (rule)
    rule.style.display = id === "game" || id === "selectevidence" ? "none" : "";
  if (id === "lobby") {
    Net.watchLobby();
    renderLobby();
  }
  if (id === "levels") hydrateLevelThumbs();
  if (id === "home") updateHomeBadges();
  if (id === "achievements") renderAchievements();
  if (id === "board") {
    Board.render();
    Net.watchLobby();
  }
  if (id === "finalsummary") {
    Board.render();
    Net.watchLobby();
  }
  // 只有联机场景（大厅/榜单/结算/房间）才保持 broker 连接，退回单机立即断开
  if (
    !State.mp.code &&
    id !== "lobby" &&
    id !== "board" &&
    id !== "finalsummary"
  )
    Net.idle();
  AudioMgr.play(musicKeyForScreen(id));
}

/* ---------- 背景音乐 ---------- */
const AUDIO_BASE = "assets/audio/";
const TRACKS = {
  home: { file: "home.mp3", name: "首页配乐 · Cruel Summer" },
  mp_room: { file: "mp_room.mp3", name: "联机大厅 · 周旋" },
  publish: { file: "publish.mp3", name: "发文博弈 · You Belong With Me" },
  ch1_search: { file: "ch1_search.mp3", name: "第1关搜证 · 地上BGM" },
  ch2_search: { file: "ch2_search.mp3", name: "第2关搜证 · Kitsch" },
  ch3_search: { file: "ch3_search.mp3", name: "第3关搜证 · Whiplash" },
  ch4_search: { file: "ch4_search.mp3", name: "第4关搜证 · 像晴天像雨天" },
  ch5_search: {
    file: "ch5_search.mp3",
    name: "第5关搜证 · Despacito",
    start: 50.5,
  },
  ch1_win: { file: "ch1_win.mp3", name: "第1关实锤 · 其实雨也没多大（高潮）" },
  ch2_win: { file: "ch2_win.mp3", name: "第2关实锤 · No broke boys（高潮）" },
  ch3_win: { file: "ch3_win.mp3", name: "第3关实锤 · 冷战（高潮）" },
  ch4_win: { file: "ch4_win.mp3", name: "第4关实锤 · 暴雨（高潮）" },
  ch5_win: { file: "ch5_win.mp3", name: "第5关实锤 · 十面埋伏（高潮）" },
  ch1_fail: {
    file: "ch1_fail.mp3",
    name: "第1关洗清 · 你不是真正的快乐（高潮）",
  },
  ch2_fail: { file: "ch2_fail.mp3", name: "第2关洗清 · 爱情讯息（高潮）" },
  ch3_fail: { file: "ch3_fail.mp3", name: "第3关洗清 · 海屿你（高潮）" },
  ch4_fail: { file: "ch4_fail.mp3", name: "第4关洗清 · 一半一半（高潮）" },
  ch5_fail: { file: "ch5_fail.mp3", name: "第5关洗清 · 可惜没如果（高潮）" },
  final: { file: "final.mp3", name: "通关总结算 · 海屿你" },
};
function musicKeyForScreen(id) {
  if (id === "finalsummary") return "final";
  if (id === "result" || id === "mpleaderboard") {
    if (!State.result) return "home";
    const n = CHAPTERS[State.chapterIndex].id;
    return State.result.outcome === "cleared" ? `ch${n}_fail` : `ch${n}_win`;
  }
  if (id === "lobby" || id === "room") return "mp_room";
  if (
    id === "home" ||
    id === "levels" ||
    id === "namegate" ||
    id === "board" ||
    id === "achievements"
  )
    return "home";
  if (["selectevidence", "publish", "hotsearch", "post", "review"].includes(id))
    return "publish";
  const n = CHAPTERS[State.chapterIndex] ? CHAPTERS[State.chapterIndex].id : 1;
  return `ch${n}_search`;
}
const AudioMgr = {
  el: null,
  key: null,
  playing: false,
  muted: false,
  needGesture: false,
  warmed: {},
  blobs: {},
  waiters: {},
  init() {
    this.el = new Audio();
    this.el.loop = true;
    this.el.volume = 0.45;
    this.muted = localStorage.getItem("hotfind_music_muted") === "1";
    this.updateUI();
  },
  tryPlay() {
    if (!this.key || this.muted) {
      this.updateUI();
      return;
    }
    this.el
      .play()
      .then(() => {
        this.playing = true;
        this.needGesture = false;
        this.updateUI();
      })
      .catch(() => {
        this.playing = false;
        this.needGesture = true;
        this.updateUI();
        const start = () => {
          document.removeEventListener("pointerdown", start);
          this.tryPlay();
        };
        document.addEventListener("pointerdown", start);
      });
  },
  urlOf(key) {
    return AUDIO_BASE + TRACKS[key].file;
  },
  /* 后台把整首曲子缓存成本地 blob，切歌时零缓冲 */
  warm(key) {
    if (!key || !TRACKS[key] || this.warmed[key]) return;
    this.warmed[key] = 1;
    try {
      fetch(this.urlOf(key))
        .then((r) => r.blob())
        .then((b) => {
          this.blobs[key] = URL.createObjectURL(b);
          (this.waiters[key] || []).forEach((fn) => {
            try {
              fn();
            } catch (e) {}
          });
          this.waiters[key] = [];
        })
        .catch(() => {
          this.warmed[key] = 0;
        });
    } catch (e) {
      this.warmed[key] = 0;
    }
  },
  /* C3：不做全量预取（18 首约 19MB）。按需预热已覆盖所有界面：
   * 启动时 warm home/mp_room/publish，openStory 时 warm 当前关三首（+ 第5关带 final），
   * play() 也会 warm 当前曲，blob 未就绪时 applySrc 回退 URL 流式播放。 */
  ensureLoaded(key, cb) {
    if (this.blobs[key]) {
      cb && cb();
      return;
    }
    (this.waiters[key] = this.waiters[key] || []).push(cb);
    this.warm(key);
  },
  applySrc(key) {
    const src = this.blobs[key] || this.urlOf(key);
    if (this._src === src) return;
    this._src = src;
    this._srcKey = key;
    this.el.src = src;
    const st = TRACKS[key].start || 0;
    const seek = () => {
      if (this._srcKey !== key) return;
      try {
        if (st && this.el.duration > st + 2) this.el.currentTime = st;
        else if (!st) this.el.currentTime = 0;
      } catch (e) {}
    };
    if (st) {
      this.el.addEventListener("loadedmetadata", seek, { once: true });
      if (this.el.readyState >= 1) seek();
    } else {
      try {
        this.el.currentTime = 0;
      } catch (e) {}
    }
  },
  play(key) {
    if (!TRACKS[key]) return;
    if (this.key === key && this.playing) return;
    const wasPlaying = this.playing && !!this.key;
    this.key = key;
    this.warm(key);
    this.updateUI();
    this.applySrc(key);
    this.tryPlay();
  },
  pause() {
    this.el.pause();
    this.playing = false;
    this.updateUI();
  },
  toggle() {
    this.playing ? this.pause() : this.tryPlay();
  },
  mute() {
    this.muted = !this.muted;
    localStorage.setItem("hotfind_music_muted", this.muted ? "1" : "0");
    if (this.muted) this.pause();
    else {
      this.applySrc(this.key);
      this.tryPlay();
    }
    this.updateUI();
  },
  updateUI() {
    if (!$("#musicTitle")) return;
    $("#musicTitle").textContent = this.key
      ? TRACKS[this.key].name
      : "热搜找不同 · 配乐";
    $("#musicSub").textContent = this.muted
      ? "已静音"
      : this.playing
        ? "正在播放"
        : this.needGesture
          ? "点击任意处开启音乐"
          : "已暂停";
    $("#musicToggle").textContent = this.playing ? "⏸" : "▶";
    $("#musicMute").textContent = this.muted ? "🔇" : "🔊";
    $("#musicWidget").classList.toggle("playing", this.playing);
  },
};
/* ---------- 操作音效（WebAudio 实时合成，不占资源） ---------- */
const Sfx = {
  ctx: null,
  ac() {
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return null;
    if (!this.ctx) this.ctx = new AC();
    if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
    return this.ctx;
  },
  beep(freq, dur, opt) {
    opt = opt || {};
    const ac = this.ac();
    if (!ac) return;
    const t0 = ac.currentTime + (opt.at || 0);
    const o = ac.createOscillator(),
      g = ac.createGain();
    o.type = opt.type || "sine";
    o.frequency.setValueAtTime(freq, t0);
    if (opt.sweep)
      o.frequency.exponentialRampToValueAtTime(opt.sweep, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(opt.gain || 0.1, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g);
    g.connect(ac.destination);
    o.start(t0);
    o.stop(t0 + dur + 0.03);
  },
  play(name) {
    if (AudioMgr.muted) return;
    try {
      if (name === "pick")
        this.beep(780, 0.07, { type: "triangle", gain: 0.07 });
      else if (name === "unpick")
        this.beep(420, 0.06, { type: "triangle", gain: 0.05 });
      else if (name === "hint") {
        this.beep(560, 0.1, { gain: 0.07 });
        this.beep(860, 0.12, { gain: 0.06, at: 0.09 });
      } else if (name === "post") {
        /* 发稿：上行「咻——叮」，模拟推送出去的那一下 */
        this.beep(280, 0.3, { type: "sawtooth", gain: 0.045, sweep: 980 });
        this.beep(1180, 0.16, { gain: 0.08, at: 0.2 });
        this.beep(1580, 0.26, { gain: 0.06, at: 0.31 });
      } else if (name === "ok")
        [523, 659, 784].forEach((f, i) =>
          this.beep(f, 0.18, { gain: 0.075, at: i * 0.09 }),
        );
      else if (name === "no")
        this.beep(300, 0.2, { type: "square", gain: 0.05, sweep: 170 });
    } catch (e) {}
  },
};
function openOverlay(id) {
  $("#" + id).classList.add("active");
}
function closeOverlay(id) {
  $("#" + id).classList.remove("active");
}

/* ---------- 粒子背景 ---------- */
function initParticles() {
  const cv = $("#particles"),
    ctx = cv.getContext("2d");
  let ps = [];
  function resize() {
    cv.width = innerWidth;
    cv.height = innerHeight;
  }
  resize();
  addEventListener("resize", resize);
  const colors = ["#ff5fb8", "#ffd45e", "#7ef0ff", "#c084fc", "#ff8a3d"];
  const sprites = {};
  colors.forEach((c) => {
    const sc = document.createElement("canvas");
    sc.width = sc.height = 24;
    const sx = sc.getContext("2d");
    const g = sx.createRadialGradient(12, 12, 0, 12, 12, 12);
    g.addColorStop(0, c);
    g.addColorStop(0.45, c + "99");
    g.addColorStop(1, "transparent");
    sx.fillStyle = g;
    sx.fillRect(0, 0, 24, 24);
    sprites[c] = sc;
  });
  const PCOUNT = innerWidth <= 760 ? 14 : 36;
  for (let i = 0; i < PCOUNT; i++)
    ps.push({
      x: Math.random() * innerWidth,
      y: Math.random() * innerHeight,
      r: 8 + Math.random() * 10,
      vy: -0.18 - Math.random() * 0.5,
      vx: (Math.random() - 0.5) * 0.3,
      c: colors[i % colors.length],
      a: 0.25 + Math.random() * 0.55,
      tw: Math.random() * 6.28,
    });
  function loop() {
    ctx.clearRect(0, 0, cv.width, cv.height);
    for (const p of ps) {
      p.y += p.vy;
      p.x += p.vx;
      p.tw += 0.025;
      if (p.y < -20) {
        p.y = cv.height + 20;
        p.x = Math.random() * cv.width;
      }
      ctx.globalAlpha = p.a * (0.55 + 0.45 * Math.sin(p.tw));
      ctx.drawImage(sprites[p.c], p.x - p.r, p.y - p.r, p.r * 2, p.r * 2);
    }
    ctx.globalAlpha = 1;
    requestAnimationFrame(loop);
  }
  loop();
}

/* ---------- 提示 / 特效 ---------- */
function toast(msg, ms = 2200) {
  const t = $("#toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(t._t);
  t._t = setTimeout(() => t.classList.remove("show"), ms);
}
function flash() {
  const d = document.createElement("div");
  d.className = "screen-flash";
  document.body.appendChild(d);
  setTimeout(() => d.remove(), 650);
}
function confetti(n = 60) {
  const chars = ["🎉", "✨", "🍉", "🔥", "💜", "🌟", "🎊"];
  for (let i = 0; i < n; i++) {
    const c = document.createElement("div");
    c.className = "confetti";
    c.textContent = chars[Math.floor(Math.random() * chars.length)];
    c.style.left = Math.random() * 100 + "vw";
    c.style.top = "-30px";
    c.style.animationDuration = 2.2 + Math.random() * 2.5 + "s";
    c.style.animationDelay = Math.random() * 0.7 + "s";
    document.body.appendChild(c);
    setTimeout(() => c.remove(), 5600);
  }
}
function checkAchievements() {
  ACHIEVEMENTS.forEach((a) => {
    if (!Save.achievements.includes(a.id) && a.check(Save)) {
      Save.achievements.push(a.id);
      persist();
      const box = document.createElement("div");
      box.className = "achievement-toast";
      box.innerHTML = `<div class="t">🏆 解锁隐藏成就</div><div class="n">${a.name}</div><div class="t">${a.desc}</div>`;
      document.body.appendChild(box);
      setTimeout(() => box.remove(), 4200);
    }
  });
}

/* ---------- 首页 / 关卡 ---------- */
function renderLevels() {
  const g = $("#levelsGrid");
  g.innerHTML = "";
  CHAPTERS.forEach((ch, i) => {
    const locked = ch.id > Save.unlocked;
    const card = document.createElement("div");
    card.className =
      "level-card" +
      (locked ? " locked" : "") +
      (Save.cleared.includes(ch.id) ? " cleared" : "");
    card.innerHTML = `
      <span class="lv-badge tag ${i > 2 ? "cyan" : ""}">${ch.badge}</span>
      <div class="lv-name">${String(ch.id).padStart(2, "0")} ${ch.title}</div>
      <div class="lv-thumb"><img data-src="${ch.real}" alt=""><div class="lock-mark">🔒</div></div>
      <div class="lv-diff">难度：${"★".repeat(ch.difficulty)}${"☆".repeat(5 - ch.difficulty)}</div>`;
    card.onclick = () => {
      if (locked) {
        toast("先通关前面的章节才能解锁哦~");
        return;
      }
      openStory(i);
    };
    g.appendChild(card);
  });
}
function hydrateLevelThumbs() {
  $$("#levelsGrid img[data-src]").forEach((img) => {
    if (img.dataset.src) {
      img.src = img.dataset.src;
      delete img.dataset.src;
    }
  });
}
function openStory(i) {
  State.chapterIndex = i;
  if (window.__preloadChapter) window.__preloadChapter(i);
  const n = CHAPTERS[i].id;
  AudioMgr.warm("ch" + n + "_search");
  AudioMgr.warm("ch" + n + "_win");
  AudioMgr.warm("ch" + n + "_fail");
  if (n === 5) AudioMgr.warm("final"); // 通关结算曲只给打到最后一关的人预取（C3）
  const ch = CHAPTERS[i];
  $("#storyTitle").textContent = `第${ch.id}关 · ${ch.title}`;
  $("#storyBody").innerHTML =
    ch.story
      .map(
        (p, idx) =>
          `<p>${idx === ch.story.length - 1 ? `<span class="hl">${p}</span>` : p}</p>`,
      )
      .join("") + `<p class="hl">调查任务：${ch.task}</p>`;
  openOverlay("storyOverlay");
}

/* ---------- 开局满分线说明弹窗 ---------- */
function openQuota() {
  const ch = CHAPTERS[State.chapterIndex];
  const need = ch.need || ch.evidences.length;
  const total = ch.evidences.length;
  const left = total - need;
  $("#quotaText").innerHTML =
    `本关共 <b>${total}</b> 处破绽。<br>` +
    `找到 <b style="color:#ffd45e">${need}</b> 处，搜证分直接拿满（${need}/${total}）；` +
    (left
      ? `再多找 <b>1</b> 处 <b style="color:#4ade80">+2 分</b>，最多 +10 分。`
      : "本关 9 处必须全找齐才算满。") +
    `<br><br>发稿时版面只放得下 <b>3</b> 张证据，系统<span style="color:#ff9ad5">不会标注哪条更重要</span>——` +
    `押中最致命的 3 条，稿件成色才高；三份稿子语气一样，就看你把哪条拎上标题。`;
  $("#quotaSub").textContent = `第${ch.id}关 · ${ch.title}`;
  closeOverlay("storyOverlay");
  openOverlay("quotaOverlay");
}

/* ---------- 搜证玩法 ---------- */
function beginSearch(opts) {
  opts = opts || {};
  closeOverlay("storyOverlay");
  State.mode =
    State.mp.room && State.mp.room.status === "playing" ? "mp" : "single";
  State.found = new Set();
  State.hits = {};
  State.elapsed = 0;
  State.hintsLeft = 2;
  State.hintsUsed = 0;
  State.paused = false;
  State.early = false;
  State.article = null;
  State.result = null;
  clearInterval(State.timerId);
  State.timerId = null;
  const ch = CHAPTERS[State.chapterIndex];
  $("#gameChapter").textContent =
    `${String(ch.id).padStart(2, "0")} ${ch.title}`;
  $("#bottomTip").textContent =
    "左右两图是同一场景 · 仔细比对每一处细节，找出被改动的破绽";
  $("#rushBtn").classList.add("hidden");
  $("#mpLive").classList.toggle("hidden", State.mode !== "mp");
  // 联机模式不显示证据清单（顶栏已有证据计数，清单在联机里意义不大）
  document.body.classList.toggle("mp-mode", State.mode === "mp");
  State.mp.eggsLeft = 3;
  State.mp.splats = {};
  $$(".egg-splat").forEach((s) => s.remove());
  $$(".egg-fullscreen").forEach((e) => e.remove());
  showScreen("game");
  renderGameImages();
  renderEvidenceList();
  updateEvCount();
  updateTimer();
  requestAnimationFrame(() =>
    $$(".img-inner img").forEach((img) => img.dispatchEvent(new Event("load"))),
  );
  if (State.mode === "mp") renderMpProgress();
  const go = () => {
    State.paused = false;
    State.elapsed = 0;
    State.startedAt = Date.now();
    updateTimer();
    clearInterval(State.timerId);
    State.timerId = setInterval(tick, 1000);
  };
  if (opts.countdown) {
    State.paused = true;
    updateTimer();
    runCountdown(go);
  } else go();
  scheduleActor();
}

/* ---------- 现场感：记者/围观群众跑进画面（纯装饰，不影响点击） ---------- */
function scheduleActor() {
  clearTimeout(State.actorTimer);
  State.actorTimer = setTimeout(spawnActor, 4600);
}
function spawnActor() {
  if (!$("#game").classList.contains("active")) return;
  $$(".scene-actor").forEach((n) => n.remove());
  const casts = [
    { face: "🕵️‍♂️", line: "记者赶到现场" },
    { face: "📸", line: "先拍先拍！" },
    { face: "🍉", line: "吃瓜群众路过" },
    { face: "🏃", line: "前方有瓜！" },
  ];
  const pick = casts[Math.floor(Math.random() * casts.length)];
  const el = document.createElement("div");
  el.className = "scene-actor";
  el.innerHTML = `<span class="actor-face">${pick.face}</span><span class="actor-bubble">${pick.line}</span>`;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 12500);
  State.actorTimer = setTimeout(spawnActor, 26000 + Math.random() * 12000);
}
function tick() {
  if (State.paused) return;
  State.elapsed++;
  updateTimer();
  // C4：停在选证页时每秒刷新"发文时效 %"，显示与实际衰减保持一致
  if ($("#selectevidence").classList.contains("active")) updatePickPreview();
  // C1①：进度消息只在证据数变化时发，另外每 5 秒发一条保活（原来每秒必发）
  if (State.mode === "mp" && State.mp.room) {
    const found = State.found.size;
    if (
      found !== State.mp.lastProgFound ||
      State.elapsed - State.mp.lastProgAt >= 5
    ) {
      State.mp.lastProgFound = found;
      State.mp.lastProgAt = State.elapsed;
      Net.send({
        t: "progress",
        id: getMyId(),
        found,
        total: CHAPTERS[State.chapterIndex].evidences.length,
        elapsed: State.elapsed,
      });
    }
  }
}
function updateTimer() {
  const m = String(Math.floor(State.elapsed / 60)).padStart(2, "0");
  const s = String(State.elapsed % 60).padStart(2, "0");
  $("#timer").textContent = `${m}:${s}`;
  $("#hintCount").textContent = State.hintsLeft;
}
function updateEvCount() {
  const ch = CHAPTERS[State.chapterIndex];
  const total = ch.evidences.length;
  const need = ch.need || total;
  const extra = Math.max(0, State.found.size - need);
  const extraPts = Math.min(10, extra * 2);
  $("#evCount").innerHTML =
    `🕵️ 证据 ${State.found.size}/${total} · 满分线 ${need}` +
    (extra ? ` <b style="color:#4ade80">超额+${extraPts}</b>` : "");
  if (
    State.found.size >= Math.min(need, Math.max(1, Math.ceil(need / 2))) &&
    State.found.size < total
  )
    $("#rushBtn").classList.remove("hidden");
  else $("#rushBtn").classList.add("hidden");
}
let stageResizeHandlers = []; // 当局图片的 resize 监听器，重建画面前先移除上一局的（A7）
function renderGameImages() {
  stageResizeHandlers.forEach((h) => removeEventListener("resize", h));
  stageResizeHandlers = [];
  const ch = CHAPTERS[State.chapterIndex];
  const panels = [
    { cls: "", label: "官方洗白图", src: ch.official },
    { cls: "real", label: "偷拍原图", src: ch.real },
  ];
  $("#imageStage").innerHTML = panels
    .map(
      (p) => `
    <div class="img-panel ${p.cls}" style="background-image:url('${p.src}')">
      <div class="img-label">${p.label}</div>
      <div class="img-inner">
        <img src="${p.src}" alt="${ch.title}">
        <div class="hit-layer"></div>
      </div>
    </div>`,
    )
    .join("");
  $$(".img-inner").forEach((inner) => {
    const img = inner.querySelector("img");
    const fit = () => {
      // clientWidth/Height 不受 screenIn 的 transform:scale 影响，避免动画期间量到缩小后的尺寸
      const p = inner.parentElement,
        pw = p.clientWidth,
        ph = p.clientHeight;
      const scale = Math.min(pw / img.naturalWidth, ph / img.naturalHeight);
      const w = img.naturalWidth * scale,
        h = img.naturalHeight * scale;
      inner.style.width = w + "px";
      inner.style.height = h + "px";
      inner.style.left = (pw - w) / 2 + "px";
      inner.style.top = (ph - h) / 2 + "px";
    };
    if (img.complete) fit();
    else img.onload = fit;
    addEventListener("resize", fit);
    stageResizeHandlers.push(fit);
    const layer = inner.querySelector(".hit-layer");
    layer.addEventListener("click", (e) => handleSearchClick(e, inner));
  });
  drawHotspots();
}
function drawHotspots() {
  const ch = CHAPTERS[State.chapterIndex];
  $$(".hit-layer").forEach((layer) => {
    layer.innerHTML = "";
    ch.evidences.forEach((ev) => {
      ev.regions.forEach((r, ri) => {
        if (State.found.has(ev.id)) {
          if (ri === 0) {
            const m = document.createElement("div");
            m.className = "found-mark";
            const hp = State.hits && State.hits[ev.id];
            m.style.left = (hp ? hp.x : r[0] + (r[2] - r[0]) / 2) + "%";
            m.style.top = (hp ? hp.y : r[1] + (r[3] - r[1]) / 2) + "%";
            m.innerHTML = '<span class="idx">✓</span>';
            layer.appendChild(m);
          }
        }
        /* C5：未找到时不再创建透明 .hotspot 节点——点击判定靠 handleSearchClick
         * 的坐标计算，这些 div 无样式无事件，纯 DOM 残留。调试坐标时可临时恢复：
        else {
          const d = document.createElement("div");
          d.className = "hotspot";
          d.style.left = r[0] + "%";
          d.style.top = r[1] + "%";
          d.style.width = r[2] - r[0] + "%";
          d.style.height = r[3] - r[1] + "%";
          layer.appendChild(d);
        }
        */
      });
    });
  });
}
function handleSearchClick(e, inner) {
  if (State.paused || !State.timerId) return;
  const rect = inner.getBoundingClientRect();
  const x = ((e.clientX - rect.left) / rect.width) * 100;
  const y = ((e.clientY - rect.top) / rect.height) * 100;
  const ch = CHAPTERS[State.chapterIndex];
  let hit = null,
    bestArea = Infinity;
  ch.evidences.forEach((ev) => {
    if (State.found.has(ev.id)) return;
    ev.regions.forEach((r) => {
      if (x >= r[0] && x <= r[2] && y >= r[1] && y <= r[3]) {
        const a = (r[2] - r[0]) * (r[3] - r[1]);
        if (a < bestArea) {
          bestArea = a;
          hit = ev;
        }
      }
    });
  });
  if (hit) {
    State.found.add(hit.id);
    State.hits[hit.id] = {
      x: Math.max(2, Math.min(98, x)),
      y: Math.max(3, Math.min(97, y)),
    };
    const spark = document.createElement("div");
    spark.className = "spark";
    spark.textContent = "✨💥";
    spark.style.left =
      e.clientX - inner.parentElement.getBoundingClientRect().left + "px";
    spark.style.top =
      e.clientY - inner.parentElement.getBoundingClientRect().top + "px";
    inner.parentElement.appendChild(spark);
    setTimeout(() => spark.remove(), 750);
    drawHotspots();
    renderEvidenceList();
    updateEvCount();
    toast(`找到证据：${hit.name}！`, 1300);
    if (State.found.size === ch.evidences.length) {
      setTimeout(() => finishSearch(false), 1100);
    }
  } else {
    const tip = document.createElement("div");
    tip.className = "miss-tip";
    tip.textContent = "这里没问题~";
    tip.style.left =
      e.clientX - inner.parentElement.getBoundingClientRect().left + "px";
    tip.style.top =
      e.clientY - inner.parentElement.getBoundingClientRect().top + "px";
    inner.parentElement.appendChild(tip);
    setTimeout(() => tip.remove(), 850);
  }
}
function renderEvidenceList() {
  const ch = CHAPTERS[State.chapterIndex];
  $("#evList").innerHTML = ch.evidences
    .map(
      (ev, i) => `
    <div class="ev-item ${State.found.has(ev.id) ? "found" : ""}">
      <span class="bullet">${State.found.has(ev.id) ? "✅" : "⬜"}</span>
      <span>${State.found.has(ev.id) ? ev.name : "??? 未发现线索"}</span>
    </div>`,
    )
    .join("");
}
function hintPosText(r) {
  const cx = (r[0] + r[2]) / 2,
    cy = (r[1] + r[3]) / 2;
  const h = cx < 36 ? "左侧" : cx > 64 ? "右侧" : "正中";
  const v = cy < 36 ? "偏上" : cy > 64 ? "偏下" : "中部";
  return h + v;
}
function useHint() {
  if (State.hintsLeft <= 0) {
    toast("本关提示已用完啦，靠实力冲！");
    return;
  }
  if (State.paused || !State.timerId) return;
  const ch = CHAPTERS[State.chapterIndex];
  const unfound = ch.evidences.filter((e) => !State.found.has(e.id));
  if (!unfound.length) return;
  const idx = ch.evidences.indexOf(unfound[0]);
  const ev = unfound[0];
  State.hintsLeft--;
  updateTimer();
  Sfx.play("hint");
  const r = ev.regions[0];
  const cx = (r[0] + r[2]) / 2,
    cy = (r[1] + r[3]) / 2;
  const rw = Math.max(r[2] - r[0], 4),
    rh = Math.max(r[3] - r[1], 4);
  $$(".hint-ring").forEach((n) => n.remove());
  $$(".hit-layer").forEach((layer) => {
    const ring = document.createElement("div");
    ring.className = "hint-ring";
    ring.style.left = cx + "%";
    ring.style.top = cy + "%";
    ring.style.width = Math.max(rw, 7) + "%";
    ring.style.height = Math.max(rh, 10) + "%";
    layer.appendChild(ring);
    const tag = document.createElement("div");
    tag.className = "hint-tag";
    tag.textContent = "👆 点这里";
    tag.style.left = cx + "%";
    tag.style.top = cy + "%";
    layer.appendChild(tag);
  });
  clearTimeout(window.__hintRingT);
  window.__hintRingT = setTimeout(() => {
    $$(".hint-ring").forEach((n) => n.remove());
    $$(".hint-tag").forEach((n) => n.remove());
  }, 12000);
  State.paused = true;
  $("#hintText").innerHTML =
    `第 ${idx + 1} 处破绽在画面的 <b style="color:#ffd45e">【${hintPosText(r)}】</b>，已用黄色虚线圈出。`;
  State.hintsUsed = (State.hintsUsed || 0) + 1;
  $("#hintSub").innerHTML =
    `目标：${ev.name} · 圈内任意一处点下去就算找到<br><span style="color:#ff9ad5">⚠️ 用一次提示，本关最终得分 -6 分（本关累计最多 -12），本关还剩 ${State.hintsLeft} 次提示</span>`;
  openOverlay("hintOverlay");
}
function quitGame() {
  clearInterval(State.timerId);
  State.timerId = null;
  State.paused = false;
  closeOverlay("pauseOverlay");
  if (State.mode === "mp" && State.mp.room) {
    mpForfeit();
    backToRoom();
  } else showScreen("home");
}
function togglePause() {
  if (!State.timerId && !State.paused) return;
  // 提示弹窗打开时禁止切暂停：防止弹窗展示答案期间计时被恢复（A4）
  if ($("#hintOverlay").classList.contains("active")) return;
  State.paused = !State.paused;
  $("#pauseOverlay").classList.toggle("active", State.paused);
}

/* ---------- 发文与结算 ---------- */
/* 搜证结束后先进入「证据图选择」阶段 */
function evidenceThumbStyle(ev, chapter) {
  const r = ev.regions[0],
    rw = r[2] - r[0],
    rh = r[3] - r[1];
  return `background-image:url('${chapter.real}');background-size:${(10000 / rw).toFixed(2)}% ${(10000 / rh).toFixed(2)}%;background-position:${((r[0] / (100 - rw)) * 100).toFixed(2)}% ${((r[1] / (100 - rh)) * 100).toFixed(2)}%;`;
}
function finishSearch(early) {
  State.early = early;
  showEvidenceSelect();
}
const PICK_LIMIT = 3;
function foundEvidences(ch) {
  return ch.evidences.filter((e) => State.found.has(e.id));
}
function pickLimitOf(ch) {
  return Math.min(PICK_LIMIT, foundEvidences(ch).length);
}
function showEvidenceSelect() {
  const ch = CHAPTERS[State.chapterIndex];
  State.selected = new Set();
  const foundEvs = foundEvidences(ch);
  const lim = pickLimitOf(ch);
  $("#selectHint").innerHTML = foundEvs.length
    ? `你已找到 <b>${foundEvs.length}</b> 处破绽，但版面只够放 <b>${lim}</b> 张证据 —— 系统不会告诉你哪条最致命，押哪几条，直接决定稿件成色`
    : "你一处证据都没找到，只能硬着头皮发一份空稿了…";
  $("#evidencePickGrid").innerHTML =
    foundEvs
      .map(
        (ev, i) => `
    <div class="pick-card" data-id="${ev.id}">
      <div class="pick-thumb" style="${evidenceThumbStyle(ev, ch)}"></div>
      <div class="pick-body">
        <div class="pick-name">${i + 1}. ${ev.name}</div>
        <div class="pick-desc">${ev.desc}</div>
      </div>
      <div class="pick-check">☐</div>
    </div>`,
      )
      .join("") ||
    '<div class="section-sub">没有找到证据，只能硬着头皮发稿了…</div>';
  $$("#evidencePickGrid .pick-card").forEach(
    (card) =>
      (card.onclick = () => {
        const id = card.dataset.id;
        if (State.selected.has(id)) {
          State.selected.delete(id);
          Sfx.play("unpick");
        } else {
          if (State.selected.size >= lim) {
            Sfx.play("no");
            toast(`最多只能带 ${lim} 张证据，先取消一张再选`);
            return;
          }
          State.selected.add(id);
          Sfx.play("pick");
        }
        syncPickCards();
        updatePickPreview();
      }),
  );
  updatePickPreview();
  if (!State.timerId) State.timerId = setInterval(tick, 1000);
  showScreen("selectevidence");
}
function syncPickCards() {
  $$("#evidencePickGrid .pick-card").forEach((c) => {
    const on = State.selected.has(c.dataset.id);
    c.classList.toggle("picked", on);
    const box = c.querySelector(".pick-check");
    if (box) box.textContent = on ? "☑" : "☐";
  });
}
function updatePickPreview() {
  const ch = CHAPTERS[State.chapterIndex];
  const lim = pickLimitOf(ch);
  const tl = Math.max(
    0.25,
    Math.min(1, 1 - Math.max(0, State.elapsed - 25) / 150),
  );
  $("#pickPreview").innerHTML = `
    <span>已选 <b>${State.selected.size}/${lim}</b> 张</span>
    <span>发文时效 <b>${Math.round(tl * 100)}%</b></span>
    <span style="opacity:.8">证据强弱全程不公开 · 选完由主编评定</span>`;
  const btn = $("#confirmPickBtn");
  btn.disabled = State.selected.size !== lim;
  btn.textContent =
    State.selected.size === lim
      ? `确认这 ${lim} 张 · 去写稿`
      : `还要再选 ${Math.max(0, lim - State.selected.size)} 张`;
}
function confirmPick() {
  const lim = pickLimitOf(CHAPTERS[State.chapterIndex]);
  if (State.selected.size !== lim) {
    Sfx.play("no");
    toast(`必须选满 ${lim} 张证据才能发稿`);
    return;
  }
  clearInterval(State.timerId);
  State.timerId = null;
  Sfx.play("ok");
  flash();
  showPublish();
}
/* 三份候选稿：语气一致，只换「把哪条证据拎上标题」，押中最致命那条热度最高 */
function buildDrafts(ch, picked) {
  const list = picked.slice(0, PICK_LIMIT);
  const wMax = Math.max.apply(
    null,
    ch.evidences.map((e) => e.weight || 1),
  );
  return list.map((ev, i) => {
    const tpl = DRAFT_TEMPLATES[i % DRAFT_TEMPLATES.length];
    const w = ev.weight || 1;
    const hot = wMax > 1 ? 0.45 + 0.55 * ((w - 1) / (wMax - 1)) : 0.6;
    return {
      key: "d" + (i + 1),
      evId: ev.id,
      evName: ev.name,
      weight: w,
      hot,
      title: tpl.head.replace("{T}", ch.title).replace("{EV}", ev.name),
      body: tpl.body.replace("{EV}", ev.name).replace("{DESC}", ev.desc),
    };
  });
}
function currentDraft() {
  const d = (State.drafts || []).find((x) => x.key === State.article);
  return d || null;
}
function showPublish() {
  const ch = CHAPTERS[State.chapterIndex];
  const picked = ch.evidences.filter((e) => State.selected.has(e.id));
  State.drafts = buildDrafts(ch, picked);
  State.article = null;
  $("#publishEvidence").innerHTML =
    picked.map((e) => `<span class="chip">📎 ${e.name}</span>`).join("") ||
    '<span class="chip">暂无配图</span>';
  $("#publishHint").innerHTML =
    `配图 ${picked.length} 张 · ${State.early ? "抢先发稿" : "集齐后发稿"} · 用时 ${State.elapsed} 秒 · 三份稿子语气一致，差别只在把哪条证据拎上标题`;
  // 联机等待面板复位：新一局恢复发文区（上一局提交成绩后它换成了等待面板）
  const mpWait = $("#mpWaiting");
  if (mpWait) mpWait.classList.add("hidden");
  ["#articleGrid", "#confirmPubBtn", "#pubDraftTip"].forEach((sel) => {
    const n = $(sel);
    if (n) n.classList.remove("hidden");
  });
  $("#articleGrid").innerHTML =
    State.drafts
      .map(
        (d, i) => `
    <div class="article-card" data-key="${d.key}">
      ${State.article === d.key ? '<div class="selected-flag">已选 ✓</div>' : ""}
      <div class="a-type">📝 候选稿 ${"ABC"[i]}</div>
      <div class="a-title">${d.title}</div>
      <div class="a-body">${d.body}</div>
      <div class="a-img">📎 随稿配图：${picked.length} 张证据截图</div>
    </div>`,
      )
      .join("") ||
    '<div class="section-sub">没有配图，先发一封道歉声明吧…</div>';
  $$("#articleGrid .article-card").forEach(
    (card) =>
      (card.onclick = () => {
        State.article = card.dataset.key;
        Sfx.play("pick");
        $$("#articleGrid .article-card").forEach((c) => {
          c.classList.toggle("selected", c === card);
          const flag = c.querySelector(".selected-flag");
          if (flag) flag.remove();
        });
        card.insertAdjacentHTML(
          "beforeend",
          '<div class="selected-flag">已选 ✓</div>',
        );
      }),
  );
  $("#confirmPubBtn").textContent =
    State.mode === "mp" ? "确认发布 · 提交战绩" : "确认发布";
  showScreen("publish");
}
// AI 主编点评：按评级、证据、时效、文案与公信力五个维度分别取材，逐次轮换措辞，保证每次评语不同
let editorSeq = 0;
function editorPick(arr) {
  return arr[editorSeq++ % arr.length];
}
function editorComment(ch, r) {
  const clearOpen = {
    S: [
      "主编摇头：稿子发出去了，但舆论已经反转，当事人粉丝开始反向追骂。",
      "主编叹气：这条爆料没站住，现在全网都在帮当事人洗清。",
    ],
    D: [
      "主编摇头：证据太薄，反被粉丝抓成「造谣实锤」，当事人口碑回升。",
      "主编皱眉：稿子翻车了，评论区已经变成当事人的应援现场。",
    ],
  };
  const open =
    r.outcome === "cleared"
      ? clearOpen
      : {
          "S+": [
            "主编拍板：这条是能预定头条的独家，证据、节奏、措辞全线在线。",
            "主编圈阅：教科书级爆料，热搜榜已经为你留好了位置。",
          ],
          S: [
            "主编点评：完成度很高，细节上再打磨一点就能封神。",
            "主编圈阅：这条稿子够硬，编辑部已经准备好跟进了。",
          ],
          A: [
            "主编点评：一条能打的爆料，证据和节奏都站得住。",
            "主编意见：方向对、下手稳，这波可以进推荐位。",
          ],
          B: [
            "主编点评：方向对了，火候还差一档。",
            "主编意见：稿子能发，但还没到让人停下来看完的程度。",
          ],
          C: [
            "主编提醒：这条稿子能发，但别指望它引爆全网。",
            "主编皱眉：话题有了，说服力还欠一截。",
          ],
          D: [
            "主编皱眉：这条稿子风险不小，先别急着抢热度。",
            "主编提醒：现在发出去，大概率会被对家抓住把柄。",
          ],
        };
  const ev =
    r.support >= 0.9
      ? [
          "证据链闭合，铁证摆上桌，评论区想反驳都找不到角度。",
          "配图质量拉满，每一张都能单独开一个词条。",
          "证据给得足，公信力自然跟着水涨船高。",
        ]
      : r.support >= 0.6
        ? [
            "证据链基本成立，再补一两张关键截图会更硬。",
            "证据够用，可惜没把最刺眼的那张放在首图。",
            "支撑度不错，少放的那两张本来能堵住质疑。",
          ]
        : r.support >= 0.3
          ? [
              "证据偏薄，现在下结论容易被扣「断章取义」的帽子。",
              "只放了几张局部图，说服力打了折扣。",
              "证据勉强够开话题，想坐实还差火候。",
            ]
          : [
              "几乎空手上桌，这条更像情绪输出而不是实锤。",
              "证据太少，编辑部只能先压一压稿子。",
            ];
  const time = r.early
    ? r.timeliness >= 0.7
      ? [
          "抢发卡位成功，第一波流量池被你吃到了。",
          "抢先发稿博了眼球，好在证据也跟上了。",
        ]
      : [
          "抢是抢到了，但挑图太久，热度已经从指尖漏走一半。",
          "抢发姿态漂亮，可惜时效分被犹豫拖了下来。",
        ]
    : r.timeliness >= 0.85
      ? [
          "出手快准狠，读者还在吃瓜你就把结论摆出来了。",
          "这速度值得一个热搜预订，时效分几乎吃满。",
        ]
      : r.timeliness >= 0.55
        ? [
            "节奏稳健，虽然不是最快，但热度还在爬升区间。",
            "发布时间踩得刚好，赶上了第二波转发高峰。",
          ]
        : [
            "慢了半拍，同题材的帖子已经先占领评论区。",
            "出手太晚，第一波热度已经被别的瓜分走了。",
          ];
  const art =
    (r.hotRatio || 0) >= 0.9
      ? [
          "标题正好压在最致命的那条证据上，读者一眼就被钉住。",
          "把最硬的证据拎上标题，这条稿子天然带流量。",
        ]
      : (r.hotRatio || 0) >= 0.6
        ? [
            "标题指向的证据还算关键，可惜没压中全场最狠的那条。",
            "题目抓住了次重点，冲击力差了一口气。",
          ]
        : [
            "标题押的证据偏边缘，最致命的那条被埋在正文里了。",
            "抓的是小破绽，最狠的那条没端出来，热度上不去。",
          ];
  const dims = [
    ["证据", r.support],
    ["时效", r.timeliness],
    ["选证", r.pickRatio || 0],
    ["文案", r.artScore / 15],
  ];
  const weak = dims.sort((a, b) => a[1] - b[1])[0][0];
  const tip = {
    证据: [
      "下次先把关键证据凑齐再发，宁可慢半分钟。",
      "多留一张铁证，评论区就少一半质疑。",
    ],
    时效: [
      "下次别在选图上犹豫太久，时效只减不增。",
      "手快才有热搜，证据够用就该立刻发。",
    ],
    公信: [
      "少用绝对化措辞、多给原始截图，公信力会明显回升。",
      "措辞再收一点，别让对方抓到断章取义的口实。",
    ],
    文案: [
      "文案可以再加个钩子，标题决定第一波点击。",
      "把最有冲击力的细节提到第一句，传播会好很多。",
    ],
  };
  const held =
    r.foundCount > r.selectedCount
      ? `你找到 ${r.foundCount} 处，版面只放得下 ${r.selectedCount} 张——没押上的那几条未必不重要，这就是本轮的分水岭。`
      : "";
  const rankLine =
    r.outcome === "cleared"
      ? r.penalty
        ? `当事人洗清，本轮倒扣 ${r.penalty} 分，最终得分 ${r.score}。`
        : "当事人已洗清，这条爆料反而成了反向实锤。"
      : r.rank === 1
        ? "最终登顶热搜第一，实锤落地。"
        : `最终冲到热搜第 ${r.rank} 位，实锤发酵中。`;
  const opening =
    r.outcome === "cleared"
      ? editorPick(clearOpen[r.grade] || clearOpen["D"])
      : editorPick(open[r.grade] || open["B"]);
  return [
    opening,
    editorPick(ev),
    editorPick(time),
    editorPick(art),
    held,
    editorPick(tip[weak]),
    rankLine,
  ]
    .filter(Boolean)
    .join("");
}
function computeResult(
  ch,
  foundCount,
  seconds,
  early,
  draft,
  selectedIds,
  mpMode = false,
  hintCount = 0,
) {
  const total = ch.evidences.length;
  const need = ch.need || total;
  /* 选证质量：只比「最致命的前 3 条」的总权重，玩家不知道权重，只能靠判断 */
  const topW = ch.evidences
    .map((e) => e.weight || 1)
    .sort((a, b) => b - a)
    .slice(0, PICK_LIMIT)
    .reduce((a, b) => a + b, 0);
  const selEvs = ch.evidences
    .filter((e) => selectedIds && selectedIds.has(e.id))
    .slice(0, PICK_LIMIT);
  const selW = selEvs.reduce((s, e) => s + (e.weight || 1), 0);
  const pickRatio = topW ? Math.min(1, selW / topW) : 0;
  /* 搜证：达到满分线即拿满 30 分，超出每处 +2（最多 +10） */
  const quota = Math.min(1, foundCount / need);
  const extraCount = Math.max(0, foundCount - need);
  const extraBonus = Math.min(10, extraCount * 2);
  const support = pickRatio;
  const ratio = foundCount / total;
  const timeliness = Math.max(
    0.2,
    Math.min(1, 1 - Math.max(0, seconds - 25) / 150),
  );
  const hotRatio = draft ? draft.hot : 0.35;
  const evScore = 30 * quota + extraBonus;
  const pickScore = 25 * pickRatio;
  const timeScore = 20 * timeliness;
  const artScore = 15 * hotRatio;
  const timingBonus = (early && pickRatio >= 0.5 ? 5 : 0) * timeliness;
  const hintPenalty = Math.min(12, Math.max(0, hintCount) * 6);
  const raw = evScore + pickScore + timeScore + artScore + timingBonus;
  const baseScore = Math.round(Math.max(10, Math.min(100, raw)) - hintPenalty);
  // 结局分支：高分实锤登顶，低分舆论反转、粉丝为当事人洗清
  const outcome = baseScore >= 75 ? "confirmed" : "cleared";
  const penalty = mpMode && outcome === "cleared" ? 30 : 0;
  const score = baseScore - penalty;
  const credibility = Math.round(40 + 45 * pickRatio + 15 * quota);
  const heat = Math.round(
    (0.34 * pickRatio + 0.26 * quota + 0.4 * hotRatio) *
      1250 *
      (0.3 + 0.7 * timeliness),
  );
  const grade = penalty ? "F" : gradeOfScore(baseScore);
  const timeTag =
    timeliness >= 0.85
      ? "快准狠"
      : timeliness >= 0.55
        ? "节奏稳健"
        : "错过时效";
  const evTag =
    quota >= 1
      ? extraCount
        ? `超额 ${extraCount} 处`
        : "达满分线"
      : quota >= 0.6
        ? "证据基本够用"
        : "证据偏少";
  const artTag =
    hotRatio >= 0.9
      ? "标题押中最致命证据"
      : hotRatio >= 0.6
        ? "标题指向次重点"
        : "标题押偏了";
  // D-a（裁决：统一口径）：排名与显示都用 heat，所见即所得；原 boardHeat 加权已废弃
  const rank = 1 + getHotBase().filter((h) => h.heat > heat).length;
  const comment = editorComment(ch, {
    score,
    heat,
    grade,
    support,
    credibility,
    timeliness,
    ratio,
    evScore: Math.round(evScore),
    timeScore: Math.round(timeScore),
    artScore: Math.round(artScore),
    timingBonus: Math.round(timingBonus),
    pickRatio,
    hotRatio,
    seconds,
    early,
    selectedCount: selEvs.length,
    foundCount,
    rank,
    outcome,
    penalty,
  });
  return {
    score,
    baseScore,
    outcome,
    penalty,
    hintPenalty,
    heat,
    grade,
    support,
    credibility,
    timeliness,
    ratio,
    evScore: Math.round(evScore),
    pickScore: Math.round(pickScore),
    timeScore: Math.round(timeScore),
    artScore: Math.round(artScore),
    timingBonus: Math.round(timingBonus),
    pickRatio,
    hotRatio,
    quota,
    extraCount,
    extraBonus,
    comment,
    articleKey: draft ? draft.key : "",
    focusEv: draft ? draft.evName : "",
    seconds,
    early,
    selectedCount: selEvs.length,
    rank,
    evTag,
    timeTag,
    artTag,
  };
}
function confirmPublish() {
  if (!State.article || !currentDraft()) {
    Sfx.play("no");
    toast("先选一篇稿件吧");
    return;
  }
  Sfx.play("post");
  flash();
  State.result = computeResult(
    CHAPTERS[State.chapterIndex],
    State.found.size,
    State.elapsed,
    State.early,
    currentDraft(),
    State.selected,
    State.mode === "mp",
    State.hintsUsed || 0,
  );
  if (State.mode === "single") {
    Save.earlyCount += State.early ? 1 : 0;
    // D-b：判定按字面写清——必须找齐全部证据（非 early 时其实必为全齐，此处消除 need 的误导写法）
    Save.fullCount +=
      !State.early &&
      State.found.size >= CHAPTERS[State.chapterIndex].evidences.length
        ? 1
        : 0;
    const cid = CHAPTERS[State.chapterIndex].id;
    if (!Save.cleared.includes(cid)) Save.cleared.push(cid);
    Save.chapterScores[cid] = Math.max(
      Save.chapterScores[cid] || 0,
      State.result.score,
    );
    Save.chapterOutcomes[cid] = State.result.outcome;
    Save.unlocked = Math.max(Save.unlocked, Math.min(5, cid + 1));
    persist();
    checkAchievements();
  } else {
    if (mpSubmitResult()) showMpWaiting();
    return;
  }
  toast("📤 稿件已发布，正在冲热搜…", 1400);
  showHotSearch();
}
let hotTimers = [];
function clearHotTimers() {
  hotTimers.forEach(clearTimeout);
  hotTimers = [];
}
function renderHotRows(order, climbing, heatVal, finalLabel) {
  const list = $("#hotList");
  const old = new Map(
    Array.from(list.children).map((el) => [
      el.dataset.key,
      el.getBoundingClientRect().top,
    ]),
  );
  order.forEach((row, i) => {
    let el = list.querySelector(`[data-key="${row.key}"]`);
    if (!el) {
      el = document.createElement("div");
      el.className = "hot-row";
      el.dataset.key = row.key;
      list.appendChild(el);
    }
    const isMe = row.key === "me";
    const rankCls =
      i === 0 ? "gold" : i === 1 ? "silver" : i === 2 ? "bronze" : "";
    el.className = `hot-row${isMe ? " mine" : ""}${isMe && climbing ? " climbing" : ""}${isMe && !climbing && i === 0 ? " champion" : ""}`;
    el.innerHTML = `<div class="rank ${rankCls}">${isMe && climbing ? "↑" : i + 1}</div>
      <div class="htext">${row.text} ${isMe ? '<span class="tag-mini">爆</span>' : `<span class="tag-mini ${i % 2 ? "blue" : "orange"}">${row.tag}</span>`}${isMe && climbing ? '<span class="climb-badge">上升中</span>' : ""}${isMe && !climbing && finalLabel ? `<span class="rank-badge">${finalLabel}</span>` : ""}</div>
      <div class="hval">${isMe ? heatVal : row.heat}万</div>`;
  });
  order.forEach((row) =>
    list.appendChild(list.querySelector(`[data-key="${row.key}"]`)),
  );
  Array.from(list.children).forEach((el) => {
    const before = old.get(el.dataset.key);
    if (before == null) return;
    const dy = before - el.getBoundingClientRect().top;
    if (Math.abs(dy) < 2) return;
    el.style.transition = "none";
    el.style.transform = `translateY(${dy}px)`;
    requestAnimationFrame(() => {
      el.style.transition = "transform .4s cubic-bezier(.22,.9,.3,1)";
      el.style.transform = "";
    });
  });
}
function showClearedHotSearch(r) {
  clearHotTimers();
  const ch = CHAPTERS[State.chapterIndex],
    art = currentDraft() || { title: "（未选稿）", body: "" };
  const clean = art.title.replace(/[《》]/g, "");
  $(".hot-wrap").classList.add("cleared");
  $("#hotList").innerHTML =
    getHotBase("cleared")
      .map(
        (h, i) =>
          `<div class="hot-row"><div class="rank ${i === 0 ? "gold" : i === 1 ? "silver" : ""}">${i + 1}</div><div class="htext">${h.text} <span class="tag-mini ${i % 2 ? "blue" : "orange"}">${h.tag}</span></div><div class="hval">${h.heat}万</div></div>`,
      )
      .join("") +
    `<div class="hot-row mine fail"><div class="rank">↓</div><div class="htext">${clean} <span class="tag-mini gray">舆论反转</span></div><div class="hval">${Math.round(r.heat * 0.32)}万</div></div>`;
  $("#mineRank").textContent = "已掉榜";
  $("#mineRank").classList.remove("top1");
  $("#mineRank").classList.add("failed");
  $("#mineHeat").textContent = Math.round(r.heat * 0.32) + "万 ↓";
  $("#mineArt").textContent = "翻车稿 · 当事人洗清";
  $("#mineTrend").textContent =
    "-" + Math.round(40 + (1 - r.support) * 45) + "%";
  const bars = $("#heatChart");
  bars.innerHTML = "";
  [100, 88, 76, 70, 58, 52, 40, 34, 22, 12].forEach((v, i) => {
    const b = document.createElement("i");
    b.style.height = v + "%";
    b.style.animationDelay = i * 0.06 + "s";
    bars.appendChild(b);
  });
  const comments = [
    "证据是P的吧笑死",
    "路人实拍根本对不上",
    "造谣成本太低了",
    "姐姐我们一直信你",
    "楼主出来道歉",
    "这波反向实锤",
  ];
  const dm = $("#danmuBox");
  dm.innerHTML = "";
  comments.forEach((c, i) => {
    const d = document.createElement("div");
    d.className = "danmu";
    d.textContent = c;
    d.style.top = i * 15 + 4 + "px";
    d.style.animationDelay = i * 1.3 + "s";
    dm.appendChild(d);
  });
  $("#toPostBtn").textContent = "📰 查看反转报道";
  showScreen("hotsearch");
}
function showHotSearch() {
  clearHotTimers();
  const ch = CHAPTERS[State.chapterIndex],
    r = State.result;
  if (r.outcome === "cleared") {
    showClearedHotSearch(r);
    return;
  }
  $(".hot-wrap").classList.remove("cleared");
  $("#mineRank").classList.remove("failed");
  $("#toPostBtn").textContent = "📰 查看登报大图";
  const art = currentDraft() || { title: "（未选稿）" };
  const clean = art.title.replace(/[《》]/g, "");
  const order = getHotBase()
    .map((h, i) => ({ key: "b" + i, text: h.text, tag: h.tag, heat: h.heat }))
    .concat([{ key: "me", text: clean, tag: "爆", heat: r.heat }]);
  const startRank = order.length,
    finalRank = r.rank || 1;
  const startHeat = Math.round(r.heat * 0.38);
  const steps = startRank - finalRank;
  let idx = startRank - 1,
    step = 0;
  function updateSide(rank, heat) {
    $("#mineRank").textContent = "TOP " + rank;
    $("#mineHeat").textContent = heat + "万";
    $("#mineRank").classList.toggle("top1", rank === 1);
  }
  // 清白结局写入的是无 key 的静态行，必须先清空，否则再次进入实锤榜会残留旧行导致重复
  $("#hotList").innerHTML = "";
  renderHotRows(order, true, startHeat, "");
  updateSide(startRank, startHeat);
  $("#mineArt").textContent = r.focusEv ? `主打「${r.focusEv}」` : "爆料稿";
  $("#mineTrend").textContent = "+" + Math.round(180 + r.support * 260) + "%";
  const bars = $("#heatChart");
  bars.innerHTML = "";
  [30, 44, 38, 60, 52, 74, 66, 88, 78, 100].forEach((v, i) => {
    const b = document.createElement("i");
    b.style.height = v + "%";
    b.style.animationDelay = i * 0.06 + "s";
    bars.appendChild(b);
  });
  const comments = [
    "这也能吹？画面天花板笑死",
    "AI提示词铁证如山！",
    "背景秒变破巷子笑死",
    "火眼金睛啊楼主",
    "坐等官方回应",
    "吃瓜第一线打卡",
  ];
  const dm = $("#danmuBox");
  dm.innerHTML = "";
  comments.forEach((c, i) => {
    const d = document.createElement("div");
    d.className = "danmu";
    d.textContent = c;
    d.style.top = i * 15 + 4 + "px";
    d.style.animationDelay = i * 1.3 + "s";
    dm.appendChild(d);
  });
  showScreen("hotsearch");
  function tick() {
    if (idx > finalRank - 1) {
      [order[idx - 1], order[idx]] = [order[idx], order[idx - 1]];
      idx--;
      step++;
      const shownHeat = Math.round(
        startHeat + (r.heat - startHeat) * (step / steps),
      );
      renderHotRows(order, true, shownHeat, "");
      updateSide(idx + 1, shownHeat);
      hotTimers.push(setTimeout(tick, 420));
    } else {
      const label =
        finalRank === 1
          ? "👑 热搜登顶"
          : steps > 0
            ? `↑ 上升 ${steps} 位`
            : "新上榜";
      renderHotRows(order, false, r.heat, label);
      updateSide(finalRank, r.heat);
    }
  }
  if (steps > 0) hotTimers.push(setTimeout(tick, 560));
  else hotTimers.push(setTimeout(tick, 260));
}
function showPost() {
  const ch = CHAPTERS[State.chapterIndex],
    r = State.result,
    a = currentDraft() || { title: "（未选稿）", body: "" };
  const bloggers = [
    "电竞吃瓜君",
    "豪宅鉴定师",
    "娱乐风向标",
    "情侣剧本扒",
    "街拍打假办",
  ];
  const picked = ch.evidences.filter((e) => State.selected.has(e.id));
  $("#postBlogger").textContent = bloggers[State.chapterIndex] || "吃瓜第一线";
  $("#postTitle").textContent = a.title.replace(/[《》]/g, "");
  const cleared = r.outcome === "cleared";
  $("#postCopy").innerHTML =
    (cleared
      ? `<span style="color:#7ef0ff;font-weight:800">【编辑紧急备注】稿件发出后舆论反转，粉丝逐条反驳，当事人已洗清。以下为原稿存档。</span><br><br>`
      : "") +
    `${a.body}<br><br>` +
    `<span style="color:#ffd45e;font-weight:800">【随稿证据 · ${picked.length}张】</span><br>` +
    picked.map((e, i) => `${i + 1}. ${e.name}：${e.desc}`).join("<br>") +
    `<br><br><span style="color:#7ef0ff">#${ch.title}# #热搜找不同# ${cleared ? "#反向实锤#" : "#独家爆料#"}</span>` +
    (cleared
      ? `<br><br><span style="color:#ff8a3d;font-weight:800">评论区：证据疑似拼接！当事人粉丝已集体应援，热搜第一换成 #当事人清白#。</span>`
      : "");
  const rank = r.rank || 1;
  $("#postHead").textContent = cleared
    ? "💥 #舆论反转# 💥"
    : rank === 1
      ? "💥 #热搜第一# 💥"
      : `💥 #热搜第${rank}# 💥`;
  $("#postHeat").textContent = cleared
    ? `娱乐热搜榜 · 当事人已洗清 · 热度回落至 ${Math.round(r.heat * 0.32)}万 · 📉 -${Math.round(40 + (1 - r.support) * 45)}%`
    : `娱乐热搜榜 TOP ${rank} · 热度 ${r.heat}万 · 🔥 +${Math.round(180 + r.support * 260)}%`;
  $("#postLikes").textContent = `${(r.heat / 77).toFixed(1)}万`;
  $("#postComments").textContent = `${(r.heat / 214).toFixed(1)}万`;
  $("#postShares").textContent = `${(r.heat / 110).toFixed(1)}万`;
  $("#postEvidenceStrip").innerHTML = picked
    .map(
      (e, i) => `
    <div class="post-ev">
      <div class="post-ev-img" style="${evidenceThumbStyle(e, ch)}"></div>
      <div class="post-ev-name">${i + 1}. ${e.name}</div>
    </div>`,
    )
    .join("");
  $("#postScoreBanner").innerHTML =
    `<span>综合评分 <b>${r.score}</b></span><span>等级 <b>${r.grade}</b></span><span>公信力 <b>${r.credibility}</b></span><span>证据支撑 <b>${Math.round(r.support * 100)}%</b></span>` +
    (cleared
      ? `<span>结局 <b style="color:#7ef0ff">当事人洗清</b></span>${r.penalty ? `<span>联机倒扣 <b style="color:#ff6b6b">-${r.penalty}</b></span>` : ""}`
      : `<span>结局 <b style="color:#ff8a3d">实锤登报</b></span>`);
  $("#postAiComment").innerHTML = `<b>AI 主编：</b>${r.comment}`;
  $$(".clear-stamp").forEach((s) => s.remove());
  if (cleared) {
    const stamp = document.createElement("div");
    stamp.className = "clear-stamp";
    stamp.innerHTML = "<b>舆论反转</b><small>当事人已洗清</small>";
    $(".post-card").appendChild(stamp);
  }
  $("#postImgA").src = ch.official;
  $("#postImgB").src = ch.real;
  $(".post-card").classList.toggle("is-cleared", cleared);
  showScreen("post");
}
function showReview() {
  const r = State.result,
    d = currentDraft();
  $("#reviewArticle").textContent = d ? d.title : "（未选稿）";
  $("#reviewTag").textContent =
    r.outcome === "cleared"
      ? "舆论反转 · 当事人洗清"
      : `标题主打：${r.focusEv || "—"}`;
  const metrics = [
    ["选证命中度", Math.round(r.pickRatio * 100)],
    ["搜证达标度", Math.round(r.quota * 100)],
    ["标题话题力", Math.round((r.hotRatio || 0) * 100)],
    ["公信力评分", r.credibility],
    ["发稿时效性", Math.round(r.timeliness * 100)],
  ];
  $("#reviewMetrics").innerHTML = metrics
    .map(
      (m) => `
    <div class="metric"><div class="m-label"><span>${m[0]}</span><span>${m[1]}%</span></div>
    <div class="m-bar"><i style="width:0%" data-w="${m[1]}%"></i></div></div>`,
    )
    .join("");
  $("#aiComment").innerHTML = `<b>AI 主编说：</b>${r.comment}`;
  showScreen("review");
  requestAnimationFrame(() =>
    setTimeout(
      () =>
        $$("#reviewMetrics .m-bar i").forEach(
          (i) => (i.style.width = i.dataset.w),
        ),
      80,
    ),
  );
}
function showResult() {
  const r = State.result,
    ch = CHAPTERS[State.chapterIndex];
  const cleared = r.outcome === "cleared";
  const starCount = cleared
    ? 0
    : r.score >= 87
      ? 5
      : r.score >= 75
        ? 4
        : r.score >= 62
          ? 3
          : r.score >= 48
            ? 2
            : 1;
  $("#stars").textContent = "★".repeat(starCount) + "☆".repeat(5 - starCount);
  $("#grade").textContent = r.grade;
  $("#resultHeat").textContent = cleared
    ? `📉 热度回落 ${Math.round(r.heat * 0.32)}万 · 舆论反转 · 当事人洗清${r.penalty ? ` · 倒扣 ${r.penalty} 分` : ""}`
    : `🔥 热度值 ${r.heat}万 · 热搜 TOP ${r.rank || 1}${(r.rank || 1) === 1 ? " · 全网登顶" : ""} · 实锤落地`;
  $("#resultComment").innerHTML = `<b>主编点评：</b>${r.comment}`;
  $("#scoreGrid").innerHTML = `
    ${r.hintPenalty ? `<div class="score-box" style="border-color:rgba(255,90,150,.55)"><div class="num" style="color:#ff8fb4">-${r.hintPenalty}</div><div class="lbl">提示扣分</div></div>` : ""}
    <div class="score-box"><div class="num">${r.evScore}</div><div class="lbl">搜证得分${r.extraCount ? `（含超额${r.extraBonus}）` : ""}</div></div>
    <div class="score-box"><div class="num">${r.pickScore}</div><div class="lbl">选证命中分</div></div>
    <div class="score-box"><div class="num">${r.timeScore}</div><div class="lbl">搜证时效分</div></div>
    <div class="score-box"><div class="num">${r.artScore}</div><div class="lbl">标题话题力</div></div>
    <div class="score-box"><div class="num">${r.timingBonus}</div><div class="lbl">抢先发文加成</div></div>
    <div class="score-box"><div class="num">${r.score}</div><div class="lbl">综合总分</div></div>`;
  $("#nextBtn").textContent = ch.id < 5 ? "➡️ 进入下一关" : "🏆 查看通关总结算";
  if (State.mode === "single") Board.submit();
  showScreen("result");
  if (r.score >= 87) confetti(80);
}
function showFinalSummary() {
  const scores = CHAPTERS.map((ch) => Save.chapterScores[ch.id] || 0);
  const total = scores.reduce((a, b) => a + b, 0);
  const avg = Math.round(total / 5);
  const grades = scores.map((s) => (s ? gradeOfScore(s) : "未通关"));
  const POINTS = { "S+": 6, S: 5, A: 4, B: 3, C: 2, D: 1 };
  // 总评级 = 五章单关评级的算术平均（未通关章节按 D=1 计），四舍五入回最接近的档位
  const ptsArr = grades.map((g) => POINTS[g] || 1);
  const avgPts = ptsArr.reduce((a, b) => a + b, 0) / 5;
  const LV = { 6: "S+", 5: "S", 4: "A", 3: "B", 2: "C", 1: "D" };
  const grade = LV[Math.max(1, Math.min(6, Math.floor(avgPts + 1e-9)))];
  $("#sumGrade").textContent = grade;
  $("#sumTotal").textContent = total;
  $("#sumAvg").innerHTML =
    `总评级 = 各章评级平均：${grades.map((g) => (g === "未通关" ? "D" : g)).join(" · ")} → 均值 ${avgPts.toFixed(2)} → <b style="color:#ffd45e">${grade}</b>（向下取整，不四舍五入虚高）<br><span style="font-size:12px;opacity:.8">场均 ${avg} 分 · 已通关 ${Save.cleared.length}/5 章</span>`;
  $("#sumChapters").innerHTML = CHAPTERS.map(
    (ch, i) => `
    <div class="sum-ch ${scores[i] ? "" : "missing"}">
      <div class="n">第${ch.id}关 ${ch.title}</div>
      <div class="s">${scores[i] || "--"}</div>
      <div class="g">${scores[i] ? grades[i] : "未通关"}</div>
    </div>`,
  ).join("");
  const achieved = ACHIEVEMENTS.filter((a) => Save.achievements.includes(a.id));
  $("#sumAchievements").innerHTML =
    `<b>🏆 已解锁成就 ${achieved.length}/${ACHIEVEMENTS.length}</b><br>` +
    (achieved.length
      ? achieved.map((a) => `${a.name}（${a.desc}）`).join(" · ")
      : "还没有隐藏成就，试试抢先发文或集齐证据吧～");
  if (State.mode === "single") Board.submit();
  showScreen("finalsummary");
  confetti(90);
}

/* ---------- 联机（真实多用户实时对战） ---------- */
const MP_MAX = 8; // 房间人数上限（C1⑨：按体验定为 8，想调改这里一处即可）
const MP_AVATARS = ["😎", "🕵️", "📸", "🍉", "🔥", "🌙", "👀", "🎧"];
const MP_STATE_MS = 2600; // 房主房间快照心跳（无人变动时的保鲜频率）
// C1③：快照最小间隔——攒着的更新至少隔这么久才发一次，避免消息一多就刷屏
const MP_STATE_MIN_WAIT = 1500; // 等待中
const MP_STATE_MIN_PLAY = 3000; // 对战中
const MP_PING_MS = 5000; // 玩家在线心跳
const MP_TIMEOUT = 11000; // 多久收不到房主快照判定房主掉线

function escapeHtml(s) {
  return String(s == null ? "" : s).replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
}

/* ---------- B2：外来消息安全闸门 ---------- */
// 中转站是公开的，任何人都能往里发消息。这里统一清洗外来数据：
// 防恶意代码注入（头像白名单）、异常数值撑爆界面（数字设上限）。
// 注意：公开中转站无法验证发送者身份，伪造别人 id 造假成绩这类事挡不住。
const MP_GRADES = ["S+", "S", "A", "B", "C", "D", "F", "—"];

// 数字清洗：不是数字就用兜底值，再限制在 [min, max] 之间
function clampNum(v, min, max, fallback) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}
// 关卡值校验：只认真实存在的关卡编号
function validLevel(lv) {
  return Number.isInteger(lv) && lv >= 0 && lv < CHAPTERS.length;
}
// 玩家数据清洗：头像只认内置 emoji（防注入恶意代码；BOT_AVATARS 都在
// 白名单里，机器人不受影响），名字超长截断，进度数字限制在合理范围（就地修改）
function sanitizePlayer(p, total) {
  p.name = String(p.name || "吃瓜群众").slice(0, 12);
  if (!MP_AVATARS.includes(p.avatar)) p.avatar = "🍉";
  p.found = clampNum(p.found, 0, Math.max(1, total || 99), 0);
  p.elapsed = clampNum(p.elapsed, 0, 86400, 0);
}
// 成绩清洗：评级只认已有档位，分数限制范围；整条不合格返回 null（调用方丢弃）
function sanitizeResult(r) {
  if (!r || typeof r !== "object") return null;
  if (!MP_GRADES.includes(r.grade)) return null;
  r.score = clampNum(r.score, -999, 9999, 0);
  r.heat = clampNum(r.heat, 0, 99999, 0);
  r.rank = clampNum(r.rank, 1, 99, 1);
  r.credibility = clampNum(r.credibility, 0, 1, 0);
  r.support = clampNum(r.support, 0, 1, 0);
  return r;
}
function fmtTime(sec) {
  const s = Math.max(0, Math.round(sec || 0));
  return (
    String(Math.floor(s / 60)).padStart(2, "0") +
    ":" +
    String(s % 60).padStart(2, "0")
  );
}
function uid() {
  return "p" + Math.random().toString(36).slice(2, 9);
}
function getMyId() {
  if (!State.mp.myId) {
    State.mp.myId = sessionStorage.getItem("hotfind_pid") || uid();
    sessionStorage.setItem("hotfind_pid", State.mp.myId);
  }
  return State.mp.myId;
}
function myNickname(force) {
  if (!State.mp.myName || force) {
    State.mp.myName =
      Save.nickname ||
      localStorage.getItem("hotfind_nick") ||
      "吃瓜群众" + Math.floor(100 + Math.random() * 900);
  }
  return State.mp.myName;
}
function myAvatar() {
  if (!State.mp.avatar) {
    const seed = getMyId()
      .split("")
      .reduce((a, c) => a + c.charCodeAt(0), 0);
    State.mp.avatar = MP_AVATARS[seed % MP_AVATARS.length];
  }
  return State.mp.avatar;
}
function inviteURL(code) {
  return (
    location.origin +
    location.pathname +
    "?room=" +
    (code || State.mp.code || "")
  );
}

/* ---------- 网络事件 ---------- */
function mpInit() {
  Board.load();
  Net.onStatus = onNetStatus;
  Net.onMsg = onMpMessage;
  Net.onReady = onNetReady;
  Net.onBoard = (name, msg) => Board.ingest(name, msg);
  Net.onLobby = () => {
    updateNetBadge();
    if ($("#lobby").classList.contains("active")) renderLobby();
  };
  // B7：大厅每 5 秒自己重画一次——过期的死房间名片到点就消失，
  // 不用等下一条消息碰巧触发重画（只在大厅界面时画，开销忽略）
  setInterval(() => {
    if ($("#lobby").classList.contains("active")) renderLobby();
  }, 5000);
  updateNetBadge();
  addEventListener("beforeunload", () => {
    if (!State.mp.room) return;
    try {
      Net.send({ t: "bye", id: getMyId(), host: State.mp.isHost });
      if (State.mp.isHost) {
        Net.clearLobby(State.mp.code);
        Net.clearRoom(State.mp.code); // B1：关页时尽力清快照（浏览器可能来不及发出，由接管和自救逻辑兜底）
      }
    } catch (e) {}
  });
}
function onNetReady() {
  Board.flush();
  setTimeout(() => {
    if ($("#board") && $("#board").classList.contains("active")) Board.render();
  }, 300);
  updateNetBadge();
  const mp = State.mp;
  if (!mp.code || (!mp.room && !mp.joinDeadline)) return;
  if (mp.isHost) mpPublishState();
  else {
    mpSendHello();
    // C1⑦：断线重连后等房主快照的宽限期 3.5s→5s。
    // 房主快照现在攒着发（C1③，对战中至少隔 3 秒），加上网络延迟，
    // 3.5 秒可能刚好赶在快照到达前误判"房间没了"；5 秒留出富余
    mp.joinDeadline = Date.now() + 5000;
  }
}
function onNetStatus(s) {
  updateNetBadge();
  if ($("#lobby").classList.contains("active")) renderLobby();
  if (!State.mp.code) return;
  if (s === "offline") {
    toast("实时连接抖动，正在自动重连…");
    State.mp.wasOffline = true;
  }
  if (s === "online" && State.mp.wasOffline) {
    State.mp.wasOffline = false;
    toast("实时连接已恢复 🟢");
  }
}
function updateNetBadge() {
  const map = {
    online: ["🟢", "实时在线"],
    connecting: ["🟡", "连接中…"],
    offline: ["🔴", "重连中…"],
    idle: ["⚪️", "未连接"],
  };
  const v = map[Net.status] || map.idle;
  ["#lobbyNet", "#roomNet", "#boardNet", "#sumBoardNet"].forEach((sel) => {
    const el = $(sel);
    if (!el) return;
    el.textContent = v[0] + " " + v[1];
    el.dataset.state = Net.status;
  });
}

/* ---------- 建房 / 进房 ---------- */
function makePlayer(ready) {
  return {
    id: getMyId(),
    name: myNickname(),
    avatar: myAvatar(),
    host: true,
    ready: !!ready,
    found: 0,
    elapsed: 0,
    total: 9,
    eggs: 3,
    result: null,
    bot: false,
    round: 0,
    online: true,
    lastSeen: Date.now(),
  };
}
function genRoomCode() {
  const used = new Set(Net.lobbyList().map((r) => String(r.code)));
  for (let i = 0; i < 80; i++) {
    const c = String(Math.floor(1000 + Math.random() * 9000));
    if (!used.has(c)) return c;
  }
  return String(Math.floor(1000 + Math.random() * 9000));
}
function createRoom(level) {
  myNickname(true);
  const code = genRoomCode();
  const ch = CHAPTERS[Math.max(0, Math.min(4, level || 0))];
  const me = makePlayer(true);
  me.total = ch.evidences.length;
  State.mp.code = code;
  State.mp.isHost = true;
  State.mp.joinDeadline = 0;
  State.mp.lastStateAt = Date.now();
  State.mp.lastPush = 0;
  State.mp.stateSeq = 0; // B5：新房间版本号从零开始
  State.mp.firstDoneAt = 0;
  State.mp.room = {
    code,
    hostId: getMyId(),
    level: ch.id - 1,
    status: "waiting",
    roundId: 0,
    name: `${State.mp.myName}的吃瓜局`,
    players: [me],
    updatedAt: Date.now(),
  };
  State.mp.eggsLeft = 3;
  State.mp.splats = {};
  startMpLoop();
  Net.retopic(code);
  renderRoom();
  showScreen("room");
  toast("房间已创建，把邀请链接发到群里开团");
}
function joinRoom(code) {
  code = String(code || "").replace(/\D/g, "");
  if (code.length !== 4) {
    toast("请输入 4 位房间号");
    return;
  }
  myNickname(true);
  State.mp.code = code;
  State.mp.isHost = false;
  State.mp.room = null;
  State.mp.lastStateAt = Date.now();
  State.mp.joinDeadline = Date.now() + 9000;
  State.mp.lastPush = 0;
  State.mp.lastStateV = 0; // B5：进新房间，版本号记录清零
  State.mp.firstDoneAt = 0;
  State.mp.eggsLeft = 3;
  State.mp.splats = {};
  startMpLoop();
  Net.retopic(code);
  renderRoom();
  showScreen("room");
}
function quickMatch() {
  const list = Net.lobbyList()
    .filter((r) => (r.count || 0) < (r.max || MP_MAX) && r.status !== "playing")
    .sort((a, b) => (b.count || 0) - (a.count || 0));
  if (!list.length) {
    toast("暂时没有空房，帮你开一间新房");
    createRoom(0);
    return;
  }
  toast("正在匹配公开房间 " + list[0].code);
  joinRoom(list[0].code);
}
function leaveRoom() {
  const room = State.mp.room;
  if (room) {
    Net.send({ t: "bye", id: getMyId(), host: State.mp.isHost });
    if (State.mp.isHost) {
      Net.clearLobby(room.code);
      Net.clearRoom(room.code); // B1：把房间快照也清掉，防后来者拿到死房间
    }
  }
  stopMpLoop();
  clearBots();
  clearInterval(State.timerId);
  State.timerId = null;
  State.paused = false;
  closeOverlay("pauseOverlay");
  State.mp.room = null;
  State.mp.code = null;
  State.mp.isHost = false;
  State.mp.joinDeadline = 0;
  State.mp.lastStateAt = 0;
  State.mp.stateSeq = 0; // B5
  State.mp.lastStateV = 0; // B5
  State.mp.firstDoneAt = 0;
  State.mode = "single";
  // A3：别断开连接——大厅还要用它刷房间列表。把连接从房间频道
  // 切到大厅频道（不断线、不重握手）。原来这里延迟 160ms 关闭连接，
  // 会抢在"大厅要保持连接"之后执行，把大厅晾在"未连接"
  Net.retopic("lobby");
  showScreen("lobby");
  renderLobby();
  updateNetBadge();
}

/* ---------- 心跳循环 ---------- */
function startMpLoop() {
  stopMpLoop();
  State.mp.loop = setInterval(mpLoop, 1000);
}
function stopMpLoop() {
  if (State.mp.loop) clearInterval(State.mp.loop);
  State.mp.loop = null;
}
function mpLoop() {
  const mp = State.mp;
  if (!mp.code) return;
  const now = Date.now();
  if (
    !mp.room &&
    mp.joinDeadline &&
    now > mp.joinDeadline &&
    Net.status === "online"
  ) {
    toast("没找到这个房间，可能房号不对或房主已解散", 3200);
    leaveRoom();
    return;
  }
  if (mp.isHost && mp.room) {
    const sincePush = now - (mp.lastPush || 0);
    // C1②③：有攒着的更新时，到最小间隔就发；否则按心跳间隔发一次保鲜
    const minMs =
      mp.room.status === "playing" ? MP_STATE_MIN_PLAY : MP_STATE_MIN_WAIT;
    if ((mp.stateDirty && sincePush >= minMs) || sincePush >= MP_STATE_MS) {
      prunePlayers();
      mpPublishState();
    }
  } else {
    const pingMs = Math.min(
      12000,
      Math.max(
        MP_PING_MS,
        (State.mp.room ? State.mp.room.players.length : 1) * 110,
      ),
    );
    if (Net.online && now - (mp.lastPush || 0) >= pingMs) mpSendHello();
    if (mp.room && now - mp.lastStateAt > MP_TIMEOUT) {
      // B1：超时没收到房主快照时分两种——我在成员名单里，说明是老成员，
      // 可以接管；不在名单里，说明我进的是残留的死房间（房主已走、
      // 快照没清掉），自救退出，否则会永远卡在这里
      if (mp.room.players.some((p) => p.id === getMyId())) takeOverRoom();
      else {
        toast("房间已解散", 2600);
        leaveRoom();
      }
    }
  }
}
function mpSendHello() {
  const mp = State.mp;
  if (!mp.code || mp.isHost || !Net.online) return;
  mp.lastPush = Date.now();
  Net.send({
    t: "hello",
    p: { id: getMyId(), name: myNickname(), avatar: myAvatar() },
  });
}
// C1②：房间有变动时只记一笔"待更新"，由 mpLoop 到点统一发快照，
// 避免"每收到一条消息就发一次全量快照"
function mpMarkDirty() {
  State.mp.stateDirty = true;
}
function mpPublishState() {
  const room = State.mp.room;
  if (!room || !State.mp.isHost) return;
  State.mp.stateDirty = false;
  State.mp.lastPush = Date.now();
  room.updatedAt = State.mp.lastPush;
  room.players.forEach((p) => {
    p.host = p.id === room.hostId;
  });
  // C1⑧：发出去的快照瘦身——host/total/eggs/lastSeen 不随快照发：
  // host 接收方按 hostId 自己推导；total 查本地关卡表；eggs 没有任何代码读它；
  // lastSeen 按房主设备时钟记的，跨设备有时差，接力房主据此踢人会误判。
  // 本地 room 保留完整字段（踢僵尸、鸡蛋计数还要用），只精简"线上副本"
  const wire = {
    ...room,
    // B5：递增版本号。不同中转站快慢不一，后到的旧快照会把房间状态
    // 往回盖；接收方只接受版本号更大的（版本号只随线上副本发，本地不存）
    v: ++State.mp.stateSeq,
    players: room.players.map((p) => {
      const { host, total, eggs, lastSeen, ...rest } = p;
      return rest;
    }),
  };
  Net.send({ t: "state", room: wire }, true);
  Net.sendLobby({
    code: room.code,
    name: room.name,
    host: State.mp.myName,
    level: room.level,
    count: room.players.length,
    max: MP_MAX,
    status: room.status,
    at: Date.now(), // B7：发送时间戳，接收方据此认出死房间的旧名片
  });
}
function prunePlayers() {
  const room = State.mp.room;
  if (!room || room.status !== "waiting") return;
  const now = Date.now();
  const before = room.players.length;
  room.players = room.players.filter(
    (p) => p.bot || p.id === getMyId() || now - (p.lastSeen || now) < 16000,
  );
  if (room.players.length !== before) renderRoom();
}
function takeOverRoom() {
  const room = State.mp.room;
  if (!room || !room.players.some((p) => p.id === getMyId())) return;
  // B1：算接管顺序时先把旧房主排除——能走到这里说明旧房主已超时离线，
  // 而成员端不会清理名单，他还挂在里面。不排除的话，能不能接管
  // 取决于谁的编号碰巧排在前面（约一半概率永远没人接管）
  const ids = room.players
    .filter((p) => !p.bot && p.id !== room.hostId)
    .map((p) => p.id)
    .sort();
  if (ids[0] !== getMyId()) return;
  room.players = room.players.filter((p) => p.id !== room.hostId);
  State.mp.isHost = true;
  room.hostId = getMyId();
  // C1⑧：快照不带 lastSeen，旧快照里的值又是按原房主时钟记的（有时差）。
  // 接管后统一重置为"现在"，给所有人一个宽限期，等各自的 hello 来刷新
  const now = Date.now();
  room.players.forEach((p) => {
    p.lastSeen = now;
  });
  State.mp.lastStateAt = Date.now();
  State.mp.lastPush = 0;
  // B5：版本号从旧房主最后一条快照接着数，这样我发的第一条快照
  // 对其他人来说也是"更新的"，不会被他们自己的防回盖检查丢掉
  State.mp.stateSeq = State.mp.lastStateV || 0;
  mpPublishState();
  renderRoom();
  toast("房主已离线，你已接管这个房间 👑", 3000);
}

/* ---------- 收消息 ---------- */
function onMpMessage(msg) {
  if (!msg || !State.mp.code) return;
  const room = State.mp.room;
  switch (msg.t) {
    case "state":
      applyRoomState(msg.room);
      break;
    case "hello":
      if (State.mp.isHost && room) onHello(msg.p);
      break;
    case "full":
      if (msg.to === getMyId()) {
        toast("房间已满员，换一间试试", 3000);
        leaveRoom();
      }
      break;
    case "ready":
      if (room) {
        const p = room.players.find((x) => x.id === msg.id);
        if (p) {
          p.ready = !!msg.ready;
          renderRoom();
        }
      }
      break;
    case "level":
      // B2：只认房主发的（原有检查），且关卡号必须合法（防查不到关卡崩溃）
      if (room && msg.id === room.hostId && validLevel(msg.level)) {
        room.level = msg.level;
        renderRoom();
      }
      break;
    case "start":
      // B2：开局只认房主发的，防止路人强迫全房间开始、清空大家进度
      if (room && msg.from === room.hostId) onBattleStart(msg);
      break;
    case "progress":
      if (room) {
        const p = room.players.find((x) => x.id === msg.id);
        if (p) {
          // B2：进度数字设上限，防异常值撑爆进度条
          p.found = clampNum(msg.found, 0, Math.max(1, p.total || 99), 0);
          p.elapsed = clampNum(msg.elapsed, 0, 86400, 0);
          if (msg.total != null) p.total = clampNum(msg.total, 1, 99, p.total);
          p.online = true;
        }
        if (
          $("#game").classList.contains("active") ||
          $("#room").classList.contains("active")
        )
          scheduleMpProgress();
      }
      break;
    case "egg":
      applyEgg(msg);
      break;
    case "result":
      if (room) {
        const p = room.players.find((x) => x.id === msg.id);
        // B2：成绩过安全闸门，不合格（评级乱填、数据不是对象等）整条丢弃
        const r = sanitizeResult(msg.result);
        if (p && r) p.result = r;
        scheduleMpProgress();
        checkMpDone();
      }
      break;
    case "bye":
      onPeerBye(msg);
      break;
    case "kick":
      // B2：踢人只认房主发的，防止路人随便踢人。
      // 注意：旧版本房主发踢人消息时没带发送者编号，会被这里忽略，
      // 刷新页面换成新版本后恢复正常
      if (room && msg.to === getMyId() && msg.from === room.hostId) {
        toast("你已被房主移出房间", 3200);
        leaveRoom();
      }
      break;
  }
}
function applyRoomState(r) {
  if (!r || String(r.code) !== String(State.mp.code)) return;
  if (r.hostId === getMyId()) return;
  // B5：只接受更新的快照——旧快照可能经慢的中转站晚到，把刚点的准备、
  // 刚变的状态往回盖。旧版本房主的快照没有版本号，照常接受（和原来一样）
  if (r.v != null) {
    if (r.v <= State.mp.lastStateV) return;
    State.mp.lastStateV = r.v;
  }
  // B2：关卡号必须合法、玩家列表必须是数组，否则整条快照丢弃（防崩溃）
  if (!validLevel(r.level) || !Array.isArray(r.players)) return;
  if (r.players.length > MP_MAX) r.players = r.players.slice(0, MP_MAX);
  State.mp.lastStateAt = Date.now();
  // C1⑧：快照是瘦身过的，把能推导的字段补回来——
  // host 由 hostId 推导（👑 显示要用）；total 查本地关卡表
  const totalEvs = CHAPTERS[r.level].evidences.length;
  r.players.forEach((p) => {
    sanitizePlayer(p, totalEvs); // B2：清洗外来玩家数据
    if (p.result != null) p.result = sanitizeResult(p.result);
    p.host = p.id === r.hostId;
    if (p.total == null) p.total = totalEvs;
  });
  const hadRoom = !!State.mp.room;
  const mine = r.players.find((p) => p.id === getMyId());
  const local = hadRoom
    ? State.mp.room.players.find((p) => p.id === getMyId())
    : null;
  if (mine && local) {
    if (local.result && !mine.result) mine.result = local.result;
    if ((local.found || 0) > (mine.found || 0)) {
      mine.found = local.found;
      mine.elapsed = local.elapsed;
    }
    if (local.ready) mine.ready = true;
  }
  State.mp.room = r;
  State.mp.isHost = false;
  if (!hadRoom) {
    State.mp.joinDeadline = 0;
    toast(`已加入「${r.name}」`, 2200);
  }
  if ($("#room").classList.contains("active")) renderRoom();
  scheduleMpProgress();
}
function onHello(p) {
  const room = State.mp.room;
  if (!room || !p || !p.id || p.id === getMyId()) return;
  // B2：头像过白名单（防注入恶意代码），名字超长截断
  if (p.name) p.name = String(p.name).slice(0, 12);
  if (p.avatar && !MP_AVATARS.includes(p.avatar)) p.avatar = "🍉";
  const exist = room.players.find((x) => x.id === p.id);
  if (exist) {
    exist.name = p.name || exist.name;
    exist.avatar = p.avatar || exist.avatar;
    exist.online = true;
    exist.lastSeen = Date.now();
  } else {
    if (room.players.length >= MP_MAX) {
      Net.send({ t: "full", to: p.id });
      return;
    }
    room.players.push({
      id: p.id,
      name: p.name || "吃瓜群众",
      avatar: p.avatar || "🍉",
      host: false,
      ready: false,
      found: 0,
      elapsed: 0,
      total: (CHAPTERS[room.level] || CHAPTERS[0]).evidences.length,
      eggs: 3,
      result: null,
      bot: false,
      round: 0,
      online: true,
      lastSeen: Date.now(),
    });
    toast(`${p.name || "有玩家"} 加入了房间`);
  }
  mpMarkDirty(); // C1②：hello 很频繁（每人 5 秒一条），攒着发
  renderRoom();
}
function onPeerBye(msg) {
  const room = State.mp.room;
  if (!room) return;
  const p = room.players.find((x) => x.id === msg.id);
  if (!p) return;
  room.players = room.players.filter((x) => x.id !== msg.id);
  if (msg.host || p.id === room.hostId) {
    if (!room.players.length) {
      leaveRoom();
      return;
    }
    const ids = room.players
      .filter((x) => !x.bot)
      .map((x) => x.id)
      .sort();
    if (ids[0] === getMyId()) {
      takeOverRoom();
      return;
    }
  } else if (State.mp.isHost) {
    mpMarkDirty();
  }
  renderRoom();
  scheduleMpProgress();
}

/* ---------- 房间界面 ---------- */
function renderRoom() {
  updateNetBadge();
  const room = State.mp.room;
  const code = State.mp.code || "----";
  $("#roomCode").textContent = code;
  const link = $("#inviteLink");
  if (link)
    link.textContent = State.mp.code
      ? inviteURL(State.mp.code)
      : "创建房间后生成邀请链接";

  if (!room) {
    $("#playersGrid").innerHTML =
      `<div class="player-card loading"><div class="avatar">📡</div>
      <div class="pname">正在进入房间 ${escapeHtml(code)}…</div>
      <div class="ready-badge waiting">${Net.status === "online" ? "等待房主响应" : "连接实时服务器"}</div></div>`;
    $("#startBattleBtn").disabled = true;
    $("#readyBtn").disabled = true;
    const tip = $("#roomHint");
    if (tip) tip.textContent = "";
    return;
  }
  const ch = CHAPTERS[room.level] || CHAPTERS[0];
  $("#roomLevelName").textContent =
    `${String(ch.id).padStart(2, "0")} ${ch.title}`;
  $("#roomLevelImg").src = ch.real;
  $("#roomLevelTip").textContent =
    `难度：${"★".repeat(ch.difficulty)}${"☆".repeat(5 - ch.difficulty)} · ${ch.evidences.length} 处破绽 · 同房同时开抢`;
  const sel = $("#roomLevelSel");
  if (sel) {
    sel.innerHTML = CHAPTERS.map(
      (c, i) =>
        `<option value="${i}"${i === room.level ? " selected" : ""}>第${c.id}关 · ${c.title}</option>`,
    ).join("");
    sel.disabled = !State.mp.isHost;
    sel.style.display = State.mp.isHost ? "" : "none";
  }
  $("#playersGrid").innerHTML =
    room.players
      .map((p) => {
        const me = p.id === getMyId();
        // 等待中、我是房主时，可以给其他成员（AI 或真人）显示移出按钮
        const canKick = State.mp.isHost && !me && room.status !== "playing";
        return `<div class="player-card${p.host ? " host" : ""}${me ? " me" : ""}${p.online === false ? " offline" : ""}">
      ${p.host ? '<div class="crown">👑</div>' : ""}
      ${canKick ? `<button class="kick-btn" onclick="kickPlayer('${p.id}')" title="移出房间">✕</button>` : ""}
      <div class="avatar">${p.avatar || "🍉"}</div>
      <div class="pname">${escapeHtml(p.name)}${me ? "（我）" : ""}</div>
      <div class="ready-badge ${p.ready ? "" : "waiting"}">${p.ready ? "已准备" : "准备中…"}</div>
      ${p.bot ? '<div class="pbot">AI</div>' : ""}
    </div>`;
      })
      .join("") +
    Array.from({
      length: Math.max(0, Math.min(3, MP_MAX - room.players.length)),
    })
      .map(
        () =>
          `<div class="player-card empty"><div class="avatar">➕</div><div class="pname">等待好友加入</div>
      <button class="btn small ghost" onclick="copyInvite()">邀请链接</button></div>`,
      )
      .join("");

  const meP = room.players.find((p) => p.id === getMyId());
  const others = room.players.filter((p) => p.id !== getMyId() && !p.bot);
  const notReady = others.filter((p) => !p.ready).length;
  const readyBtn = $("#readyBtn");
  readyBtn.textContent = meP && meP.ready ? "取消准备" : "准备";
  readyBtn.disabled = room.status === "playing";
  const startBtn = $("#startBattleBtn");
  const botBtn = $("#addBotBtn");
  if (State.mp.isHost) {
    startBtn.disabled = room.status === "playing" || !Net.online;
    startBtn.textContent =
      room.status === "playing" ? "⚔️ 对战进行中" : "⚔️ 开始对战";
    if (botBtn) {
      botBtn.disabled =
        room.status === "playing" || room.players.length >= MP_MAX;
      botBtn.style.display = "";
    }
  } else {
    startBtn.disabled = true;
    startBtn.textContent = "等房主开局";
    if (botBtn) botBtn.style.display = "none";
  }
  const tip = $("#roomHint");
  if (tip) {
    if (!Net.online)
      tip.textContent = "正在连接实时服务器，连接成功后才能开局…";
    else if (room.status === "playing")
      tip.textContent = "本局正在进行，你可以留下等下一局一起玩";
    else if (notReady)
      tip.textContent = `还有 ${notReady} 位玩家没准备，人齐了开局更热闹`;
    else if (State.mp.isHost)
      tip.textContent = `实时在线 · 房间号 ${room.code} · ${room.players.length}/${MP_MAX} 人，随时可以开打`;
    else tip.textContent = "已就绪，等房主点开始对战";
  }
}

/* ---------- 大厅 ---------- */
function renderLobby() {
  const box = $("#roomList");
  if (!box) return;
  updateNetBadge();
  const list = Net.lobbyList();
  if (!list.length) {
    box.innerHTML = `<div class="room-empty">📡 ${
      Net.status === "online"
        ? "此刻没有公开房间，创建一个房间发链接给好友吧"
        : "正在连接实时服务器…"
    }</div>`;
    return;
  }
  box.innerHTML = list
    .map((r) => {
      const ch = CHAPTERS[r.level] || CHAPTERS[0];
      const full = (r.count || 0) >= (r.max || MP_MAX);
      const playing = r.status === "playing";
      return `<div class="room-row">
      <div class="rleft">
        <div class="rname">${escapeHtml(r.name || "吃瓜局")}</div>
        <div class="rmeta"><span class="tag ${r.level > 2 ? "cyan" : ""}">${String(ch.id).padStart(2, "0")} ${escapeHtml(ch.title)}</span>
          👥 ${r.count || 1}/${r.max || MP_MAX}人 · 房主 ${escapeHtml(r.host || "匿名")}</div>
      </div>
      <div class="rright">
        <span class="wait-badge${playing || full ? " full" : ""}">${playing ? "对战中" : full ? "已满员" : "等待中"}</span>
        <button class="btn small" data-code="${r.code}"${full ? " disabled" : ""}>${playing ? "观战" : "加入"}</button>
      </div>
    </div>`;
    })
    .join("");
  $$("#roomList .btn[data-code]").forEach((b) => {
    b.onclick = () => joinRoom(b.dataset.code);
  });
}

/* ---------- 准备 / 开局 ---------- */
function toggleReady() {
  const room = State.mp.room;
  if (!room) return;
  const me = room.players.find((p) => p.id === getMyId());
  if (!me) return;
  me.ready = !me.ready;
  Net.send({ t: "ready", id: getMyId(), ready: me.ready });
  if (State.mp.isHost) mpMarkDirty();
  renderRoom();
}
function setRoomLevel(i) {
  const room = State.mp.room;
  if (!room || !State.mp.isHost) return;
  room.level = Math.max(0, Math.min(4, +i || 0));
  room.players.forEach((p) => {
    p.total = CHAPTERS[room.level].evidences.length;
  });
  Net.send({ t: "level", id: getMyId(), level: room.level });
  mpPublishState();
  renderRoom();
}
function startBattle() {
  const room = State.mp.room;
  if (!room) return;
  if (!State.mp.isHost) {
    toast("只有房主可以开始对战");
    return;
  }
  if (room.status === "playing") {
    toast("本局还在进行中");
    return;
  }
  const roundId = (room.roundId || 0) + 1;
  room.roundId = roundId;
  room.status = "playing";
  room.players.forEach((p) => {
    p.result = null;
    p.found = 0;
    p.elapsed = 0;
    p.eggs = 3;
    p.round = roundId;
  });
  const msg = { t: "start", level: room.level, roundId, from: getMyId() };
  Net.send(msg);
  onBattleStart(msg);
  mpPublishState();
}
function onBattleStart(msg) {
  const room = State.mp.room;
  if (!room) {
    toast("房间已失效，请重新进入");
    return;
  }
  // B2：关卡号非法，整条开局消息忽略（放在改任何状态之前）
  if (msg.level != null && !validLevel(msg.level)) return;
  const roundId = msg.roundId || (room.roundId || 0) + 1;
  if (
    room.status === "playing" &&
    State.mp.roundId === roundId &&
    State.timerId
  )
    return;
  State.mp.roundId = roundId;
  room.roundId = roundId;
  if (msg.level != null) room.level = msg.level;
  room.status = "playing";
  room.players.forEach((p) => {
    p.found = 0;
    p.elapsed = 0;
    p.result = null;
    p.eggs = 3;
    p.round = roundId;
  });
  State.mp.firstDoneAt = 0;
  State.mp.eggsLeft = 3;
  State.mp.splats = {};
  State.mp.lastProgFound = -1; // C1①：新一局重置进度节流，开局立即报一次
  State.mp.lastProgAt = -99;
  $$(".egg-splat").forEach((e) => e.remove());
  $$(".mini-screen").forEach((e) => {
    e.classList.remove("egg-covered");
    e.querySelectorAll(".egg-splat").forEach((s) => s.remove());
  });
  State.chapterIndex = room.level;
  beginSearch({ countdown: true });
  const mpCh = CHAPTERS[State.chapterIndex];
  toast(
    `本关满分线 ${mpCh.need || mpCh.evidences.length} 处 · 发稿只能带 3 张证据`,
    3200,
  );
  renderMpProgress();
  if (State.mp.isHost) setupBots();
}
function runCountdown(done) {
  const el = $("#countdown");
  if (!el) {
    done();
    return;
  }
  el.classList.add("active");
  let n = 3;
  const step = () => {
    el.innerHTML = `<div class="cd-num">${n > 0 ? n : "GO!"}</div><div class="cd-tip">${n > 0 ? "火眼金睛 · 准备抢发" : "开抢！"}</div>`;
    el.classList.remove("pop");
    void el.offsetWidth;
    el.classList.add("pop");
    if (n === 0) {
      setTimeout(() => el.classList.remove("active"), 620);
      done();
      return;
    }
    n--;
    setTimeout(step, 800);
  };
  step();
}

/* ---------- AI 对手 ---------- */
function clearBots() {
  State.mp.botTimers.forEach((t) => {
    clearInterval(t);
    clearTimeout(t);
  });
  State.mp.botTimers = [];
}
function addBots() {
  const room = State.mp.room;
  if (!room || !State.mp.isHost) {
    toast("只有房主可以补齐 AI 对手");
    return;
  }
  if (room.status === "playing") {
    toast("对战进行中，下一局再用 AI 补齐");
    return;
  }
  // 补满为止；名字不够就循环用并加序号兜底（如"吃瓜课代表 2"），
  // tries 上限防止极端情况下（名字全撞）死循环
  let i = 0,
    tries = 0;
  while (room.players.length < MP_MAX && tries < 64) {
    const n =
      BOT_NAMES[i % BOT_NAMES.length] +
      (i >= BOT_NAMES.length ? ` ${Math.floor(i / BOT_NAMES.length) + 1}` : "");
    const av = BOT_AVATARS[i % BOT_AVATARS.length];
    if (!room.players.some((p) => p.name === n)) {
      room.players.push({
        id: "bot_" + Math.random().toString(36).slice(2, 8),
        name: n,
        avatar: av,
        host: false,
        ready: true,
        found: 0,
        elapsed: 0,
        total: CHAPTERS[room.level].evidences.length,
        eggs: 3,
        result: null,
        bot: true,
        round: 0,
        online: true,
      });
    }
    i++;
    tries++;
  }
  mpPublishState();
  renderRoom();
  toast("已补入 AI 对手，人少也能试玩");
}
// 房主把成员（AI 或真人）移出房间；被踢的真人会收到 kick 消息自动退回大厅
function kickPlayer(id) {
  const room = State.mp.room;
  if (!room || !State.mp.isHost || room.status === "playing") return;
  const p = room.players.find((x) => x.id === id);
  if (!p || p.id === getMyId()) return;
  room.players = room.players.filter((x) => x.id !== id);
  if (!p.bot) Net.send({ t: "kick", to: id, from: getMyId() }); // B2：带发送者编号，接收方才认房主
  mpPublishState();
  renderRoom();
  toast(`已将 ${p.name || "对方"} 移出房间`);
}
function setupBots() {
  if (!State.mp.isHost) return;
  clearBots();
  const room = State.mp.room;
  if (!room) return;
  const ch = CHAPTERS[State.chapterIndex];
  const total = ch.evidences.length;
  room.players
    .filter((p) => p.bot)
    .forEach((p, i) => {
      const targetEv = Math.max(2, total - 1 - Math.floor(Math.random() * 2));
      const targetTime = 58 + Math.floor(Math.random() * 55);
      const pool = ch.evidences.slice(0, targetEv);
      const pickIds = pool
        .slice()
        .sort(() => Math.random() - 0.5)
        .slice(0, Math.min(PICK_LIMIT, pool.length))
        .map((e) => e.id);
      p.found = 0;
      p.elapsed = 0;
      p.result = null;
      let t = 0;
      const timer = setInterval(() => {
        if (!State.mp.room || State.mp.room.status !== "playing") {
          clearInterval(timer);
          return;
        }
        t += 2;
        p.found = Math.min(targetEv, Math.round((t / targetTime) * targetEv));
        p.elapsed = t;
        Net.send({
          t: "progress",
          id: p.id,
          found: p.found,
          total,
          elapsed: t,
        });
        scheduleMpProgress();
        if (t >= targetTime) {
          clearInterval(timer);
          const pickedEvs = ch.evidences.filter(
            (e) => pickIds.indexOf(e.id) >= 0,
          );
          const botDrafts = buildDrafts(ch, pickedEvs);
          const bestDraft = botDrafts
            .slice()
            .sort((a, b) => b.weight - a.weight)[0];
          const botDraft =
            bestDraft && Math.random() < 0.55
              ? bestDraft
              : botDrafts[Math.floor(Math.random() * botDrafts.length)];
          const r = computeResult(
            ch,
            p.found,
            t,
            false,
            botDraft,
            new Set(pickIds),
            true,
          );
          p.result = r;
          Net.send({ t: "result", id: p.id, result: r });
          mpMarkDirty();
          checkMpDone();
        }
      }, 2000);
      State.mp.botTimers.push(timer);
      [17 + i * 5, 39 + i * 4].forEach((at) => {
        State.mp.botTimers.push(
          setTimeout(() => {
            const rm = State.mp.room;
            if (!rm || rm.status !== "playing") return;
            const others = rm.players.filter((x) => x.id !== p.id);
            if (!others.length) return;
            const target = others[Math.floor(Math.random() * others.length)];
            const msg = {
              t: "egg",
              from: p.id,
              target: target.id,
              name: p.name,
            };
            Net.send(msg);
            applyEgg(msg);
          }, at * 1000),
        );
      });
    });
}

/* ---------- 实时战况面板 ---------- */
// C1⑤：消息驱动的重绘攒 0.2 秒画一次——同一波消息合并成一次整块重画，
// 省电，也降低"按钮刚好在点击瞬间被重建"的概率；玩家自己的操作仍立即画
let mpRenderTimer = null;
function scheduleMpProgress() {
  if (mpRenderTimer) return;
  mpRenderTimer = setTimeout(() => {
    mpRenderTimer = null;
    renderMpProgress();
  }, 200);
}
function renderMpProgress() {
  const el = $("#mpTop3");
  if (!el) return;
  const room = State.mp.room;
  if (!room) {
    el.innerHTML = "";
    return;
  }
  const ch =
    CHAPTERS[State.chapterIndex] || CHAPTERS[room.level] || CHAPTERS[0];
  const total = ch.evidences.length;
  const all = room.players
    .slice()
    .sort((a, b) => scoreOfPlayer(b) - scoreOfPlayer(a));
  // 默认只显示前 3 名；点"展开"看全部玩家（面板限高，内部滚动）
  const players = State.mp.expandLive ? all : all.slice(0, 3);
  el.innerHTML = mpRowsHtml(players, all, total, ch);
  // 发文页的等待面板（已提交成绩、等其他玩家时显示）：直接展示全部玩家
  const waitWrap = $("#mpWaiting");
  const waitList = $("#mpWaitingList");
  if (waitWrap && waitList && !waitWrap.classList.contains("hidden")) {
    waitList.innerHTML = mpRowsHtml(all, all, total, ch);
    const we = $("#mpWaitEgg");
    if (we) we.textContent = State.mp.eggsLeft;
  }
  // 展开/收起按钮放在面板标题栏右侧，保证任何时候都点得到
  const tg = $("#mpLiveToggle");
  if (tg) {
    const needToggle = State.mp.expandLive || all.length > players.length;
    tg.classList.toggle("hidden", !needToggle);
    tg.textContent = State.mp.expandLive
      ? all.length > players.length
        ? `收起 ▴（还有 ${all.length - players.length} 人）`
        : "收起 ▴"
      : `展开 ▾（共 ${all.length} 人）`;
  }
  Object.keys(State.mp.splats).forEach((id) => {
    if (State.mp.splats[id]) drawEggSplats(id);
  });
  const left = $("#eggLeft");
  if (left) left.textContent = State.mp.eggsLeft;
}
// 生成战况行的 HTML：players=要显示的人，all=用于计算真实名次的全员
function mpRowsHtml(players, all, total, ch) {
  return players
    .map((p) => {
      const me = p.id === getMyId();
      const rank = all.indexOf(p) + 1; // 真实名次，不是我可能被追加的第 4 行
      const done = !!p.result;
      const found = p.found || 0;
      const pct = done ? 100 : Math.min(100, Math.round((found / total) * 100));
      return `<div class="mp-row${me ? " me" : ""}${p.online === false ? " offline" : ""}">
      <span class="mmedal">${["🥇", "🥈", "🥉"][rank - 1] || rank}</span>
      <span class="mavatar">${p.avatar || "🍉"}</span>
      <span class="mname">${escapeHtml(p.name)}${me ? "（我）" : ""}${p.host ? " 👑" : ""}</span>
      <span class="mbar"><i style="width:${pct}%"></i></span>
      <span class="mstat">${done ? `<b class="mdone">已发稿 ${p.result.score}分</b>` : `${found}/${total}`}</span>
      <span class="mini-screen" data-target="${p.id}" style="background-image:url('${ch.real}')"></span>
      ${me ? '<span class="egg-ph"></span>' : `<button class="egg-btn" data-target="${p.id}"${State.mp.eggsLeft <= 0 ? " disabled" : ""} title="扔鸡蛋糊住对方画面">🥚</button>`}
    </div>`;
    })
    .join("");
}
function scoreOfPlayer(p) {
  if (p.result) return p.result.score;
  const total = (CHAPTERS[State.chapterIndex] || CHAPTERS[0]).evidences.length;
  return Math.round(((p.found || 0) / total) * 90);
}
function drawEggSplats(targetId) {
  const n = State.mp.splats[targetId] || 0;
  if (!n) return;
  const spots = [
    [26, 30],
    [72, 38],
    [48, 72],
  ];
  $$('.mini-screen[data-target="' + targetId + '"]').forEach((screen) => {
    screen.classList.toggle("egg-covered", n > 0);
    for (let i = 0; i < Math.min(n, 3); i++) {
      if (screen.querySelector('.egg-splat[data-i="' + i + '"]')) continue;
      const e = document.createElement("div");
      e.className = "egg-splat";
      e.dataset.i = i;
      e.style.left = spots[i][0] + "%";
      e.style.top = spots[i][1] + "%";
      screen.appendChild(e);
    }
  });
  if (targetId === getMyId()) {
    $$(".img-panel").forEach((panel) => {
      for (let i = 0; i < Math.min(n, 3); i++) {
        if (panel.querySelector('.egg-splat[data-i="' + i + '"]')) continue;
        const e = document.createElement("div");
        e.className = "egg-splat";
        e.dataset.i = i;
        e.style.left = spots[i][0] + "%";
        e.style.top = spots[i][1] + "%";
        panel.appendChild(e);
      }
    });
  }
}
function clearSplats(targetId) {
  State.mp.splats[targetId] = 0;
  delete State.mp.splatTimers[targetId];
  $$('.mini-screen[data-target="' + targetId + '"]').forEach((sc) => {
    sc.classList.remove("egg-covered");
    sc.querySelectorAll(".egg-splat").forEach((x) => x.remove());
  });
  if (targetId === getMyId()) {
    $$(".img-panel").forEach((panel) => {
      panel.classList.remove("egg-covered");
      panel.querySelectorAll(".egg-splat").forEach((x) => x.remove());
    });
  }
}
function throwEgg(targetId) {
  const room = State.mp.room;
  if (!room || room.status !== "playing") return;
  if (State.mp.eggsLeft <= 0) {
    toast("鸡蛋用完啦，这轮只能靠实力了");
    return;
  }
  const target = room.players.find((p) => p.id === targetId);
  if (!target || targetId === getMyId()) return;
  State.mp.eggsLeft--;
  const me = room.players.find((p) => p.id === getMyId());
  if (me) me.eggs = State.mp.eggsLeft;
  const msg = {
    t: "egg",
    from: getMyId(),
    target: targetId,
    name: myNickname(),
  };
  Net.send(msg);
  applyEgg(msg);
  if (State.mp.isHost) mpMarkDirty();
  toast(`🥚 砸中 ${target.name} 的画面！`);
}
function applyEgg(msg) {
  const room = State.mp.room;
  if (!room) return;
  // B2：扔蛋的双方必须都是房间里真实存在的玩家，
  // 防伪造目标 id 制造垃圾数据、拼坏界面选择器
  const from = room.players.find((p) => p.id === msg.from);
  const target = room.players.find((p) => p.id === msg.target);
  if (!from || !target) return;
  if (from.id !== getMyId())
    from.eggs = Math.max(0, (from.eggs == null ? 3 : from.eggs) - 1);
  State.mp.splats[msg.target] = (State.mp.splats[msg.target] || 0) + 1;
  drawEggSplats(msg.target);
  const tid = msg.target;
  clearTimeout(State.mp.splatTimers[tid]);
  State.mp.splatTimers[tid] = setTimeout(() => {
    clearSplats(tid);
    clearAllEggVisuals();
  }, 2500);
  if (msg.target === getMyId()) {
    showEggFullscreen(msg.name);
    toast(`😱 被 ${msg.name || "对手"} 扔了鸡蛋，满屏蛋液！`);
  }
  scheduleMpProgress();
}
/* 兜底：把所有蛋液痕迹清干净，绝不留存 */
function clearAllEggVisuals() {
  Object.keys(State.mp.splats).forEach((k) => {
    State.mp.splats[k] = 0;
  });
  $$(".egg-splat").forEach((e) => e.remove());
  $$(".egg-fullscreen").forEach((e) => e.remove());
  $$(".egg-covered").forEach((e) => e.classList.remove("egg-covered"));
}
function showEggFullscreen(name) {
  $$(".egg-fullscreen").forEach((e) => e.remove());
  const e = document.createElement("div");
  e.className = "egg-fullscreen";
  e.innerHTML = `<b>🥚 满屏蛋液！${escapeHtml(name || "对手")} 砸中了你</b>`;
  document.body.appendChild(e);
  setTimeout(() => {
    e.remove();
    clearAllEggVisuals();
  }, 2500);
}

/* ---------- 交稿 / 结算 ---------- */
function mpSubmitResult() {
  const room = State.mp.room;
  if (!room) return false;
  const me = room.players.find((p) => p.id === getMyId());
  if (me && me.result) return false; // 已提交过：防止重复点击把成绩发两遍
  const r =
    State.result ||
    computeResult(
      CHAPTERS[State.chapterIndex],
      State.found.size,
      State.elapsed,
      State.early,
      currentDraft(),
      State.selected,
      true,
    );
  State.result = r;
  if (me) {
    me.result = r;
    me.found = State.found.size;
    me.elapsed = State.elapsed;
  }
  Net.send({ t: "result", id: getMyId(), result: r });
  clearInterval(State.timerId);
  State.timerId = null;
  if (State.mp.isHost) mpMarkDirty();
  checkMpDone();
  return true;
}
// 联机提交成绩后：收起发文区，换成实时战况等待面板（等其他人交卷，期间还能扔鸡蛋）
function showMpWaiting() {
  ["#articleGrid", "#confirmPubBtn", "#pubDraftTip"].forEach((sel) => {
    const n = $(sel);
    if (n) n.classList.add("hidden");
  });
  const w = $("#mpWaiting");
  if (w) w.classList.remove("hidden");
  renderMpProgress();
  toast("📤 战绩已提交，等待其他玩家完成…", 2600);
}
function checkMpDone() {
  const room = State.mp.room;
  if (!room || room.status !== "playing") return;
  const round = room.roundId;
  let active = room.players.filter((p) => p.round === round);
  if (!active.length) active = room.players.slice();
  const done = active.filter((p) => p.result);
  if (done.length && !State.mp.firstDoneAt) State.mp.firstDoneAt = Date.now();
  const timeout =
    State.mp.firstDoneAt && Date.now() - State.mp.firstDoneAt > 75000;
  if (done.length && (active.every((p) => p.result) || timeout))
    showMpLeaderboard();
}
function showMpLeaderboard() {
  const room = State.mp.room;
  if (!room) return;
  if ($("#mpleaderboard").classList.contains("active")) return;
  clearInterval(State.timerId);
  State.timerId = null;
  clearBots();
  // 一局到结算页就算结束：房间状态改回"等待中"，否则房主点"再来一局"
  // 会被"本局还在进行中"永远挡住（初版就有的老 bug：状态只在"返回房间"
  // 按钮里重置，而"再来一局"不经过那里）。房主顺手广播，其他人随快照同步
  room.status = "waiting";
  if (State.mp.isHost) mpMarkDirty();
  const rows = room.players
    .filter((p) => p.result || p.round === room.roundId)
    .sort(
      (a, b) =>
        (b.result ? b.result.score : -999) - (a.result ? a.result.score : -999),
    );
  if (!rows.length) return;
  const myRank = rows.findIndex((p) => p.id === getMyId()) + 1;
  const meRow = rows.find((p) => p.id === getMyId());
  const myCleared = meRow && meRow.result && meRow.result.outcome === "cleared";
  const won = myRank === 1 && !myCleared;
  if (won) {
    Save.mpWins++;
    persist();
    checkAchievements();
  }
  $("#mpLbTitle").textContent = myCleared
    ? "📉 舆论反转 · 当事人洗清！"
    : won
      ? "本局胜利 · 独家首爆！"
      : myRank
        ? `手慢一步 · 惜败！TOP ${myRank}`
        : "本局结束 · 观战中";
  $("#mpLbSub").textContent =
    `${CHAPTERS[State.chapterIndex] ? CHAPTERS[State.chapterIndex].title : ""} · ` +
    (myCleared
      ? `洗清倒扣 ${meRow.result.penalty} 分，最终 ${meRow.result.score} 分`
      : won
        ? "TOP 1 登顶 · 实锤落地"
        : myRank
          ? `距榜首差 ${Math.max(1, (rows[0].result ? rows[0].result.score : 0) - (meRow && meRow.result ? meRow.result.score : 0))} 分`
          : "等待下一局开始");
  const total = (CHAPTERS[State.chapterIndex] || CHAPTERS[0]).evidences.length;
  $("#mpLbBody").innerHTML = rows
    .map((p, i) => {
      const r = p.result || {
        score: 0,
        heat: 0,
        ratio: 0,
        seconds: 0,
        articleKey: "",
        grade: "—",
        outcome: "quit",
        penalty: 0,
      };
      const cleared = r.outcome === "cleared";
      const quit = r.outcome === "quit";
      return `<div class="lb-row${p.id === getMyId() ? " me" : ""}${cleared ? " cleared" : ""}" title="证据分 ${r.evScore || 0} · 时效分 ${r.timeScore || 0} · 网感分 ${r.artScore || 0} · ${r.grade}">
      <div class="medal">${["🥇", "🥈", "🥉", "4️⃣"][i] || i + 1}</div>
      <div class="avatar" style="width:38px;height:38px;font-size:20px">${p.avatar || "🍉"}</div>
      <div>${escapeHtml(p.name)}${p.id === getMyId() ? "（我）" : ""}</div>
      <div>${quit ? "退赛" : r.articleKey ? "已发稿" : "未发稿"}</div>
      <div style="color:${quit ? "#b8a9d9" : cleared ? "#7ef0ff" : "#ff8a3d"};font-weight:800">${quit ? "退出" : cleared ? `洗清${r.penalty ? ` -${r.penalty}` : ""}` : "实锤"}</div>
      <div>${Math.round((r.ratio || 0) * total)}/${total} · ${fmtTime(r.seconds)}</div>
      <div>🔥 ${r.heat || 0}万</div>
      <div style="color:${cleared ? "#7ef0ff" : "#ffd45e"};font-weight:900">${r.grade} ${r.score >= 0 ? "+" + r.score : r.score}</div>
    </div>`;
    })
    .join("");
  showScreen("mpleaderboard");
  if (won) confetti(70);
}
function backToRoom() {
  const room = State.mp.room;
  if (!room) {
    leaveRoom();
    return;
  }
  clearInterval(State.timerId);
  State.timerId = null;
  clearBots();
  State.mode = "single";
  if (State.mp.isHost) {
    room.status = "waiting";
    room.players.forEach((p) => {
      p.result = null;
      p.found = 0;
      p.elapsed = 0;
      p.eggs = 3;
      p.round = 0;
      if (!p.bot) p.ready = p.id === getMyId();
    });
    mpPublishState();
  }
  State.mp.firstDoneAt = 0;
  renderRoom();
  showScreen("room");
}
function mpForfeit() {
  const room = State.mp.room;
  if (!room || room.status !== "playing") return;
  const me = room.players.find((p) => p.id === getMyId());
  if (!me || me.result) return;
  const r = {
    score: 0,
    baseScore: 0,
    outcome: "quit",
    penalty: 0,
    heat: 0,
    grade: "—",
    support: 0,
    credibility: 0,
    timeliness: 0,
    ratio:
      (State.found.size || 0) / CHAPTERS[State.chapterIndex].evidences.length,
    evScore: 0,
    timeScore: 0,
    artScore: 0,
    timingBonus: 0,
    comment: "中途退出本局。",
    articleKey: "",
    seconds: State.elapsed || 0,
    early: false,
    selectedCount: 0,
    rank: 99,
  };
  me.result = r;
  Net.send({ t: "result", id: getMyId(), result: r });
  if (State.mp.isHost) mpMarkDirty();
  checkMpDone();
}

function copyInvite() {
  const code = State.mp.code;
  if (!code) {
    toast("还没有房间号哦");
    return;
  }
  const url = inviteURL(code);
  const txt = `快来加入我的《热搜找不同》实时对战！房间号 ${code}\n${url}`;
  const done = () => toast("邀请文案已复制，发给好友就能同房开抢");
  if (navigator.clipboard && navigator.clipboard.writeText)
    navigator.clipboard
      .writeText(txt)
      .then(done)
      .catch(() => {
        copyFallback(txt);
        done();
      });
  else {
    copyFallback(txt);
    done();
  }
}
function copyFallback(txt) {
  try {
    const ta = document.createElement("textarea");
    ta.value = txt;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
  } catch (e) {}
}

/* ---------- 登报截图下载 ---------- */
function downloadPoster() {
  const ch = CHAPTERS[State.chapterIndex],
    r = State.result;
  const cv = document.createElement("canvas");
  cv.width = 1000;
  cv.height = 620;
  const c = cv.getContext("2d");
  const g = c.createLinearGradient(0, 0, 1000, 620);
  g.addColorStop(0, "#3b0d5e");
  g.addColorStop(0.5, "#1c0e38");
  g.addColorStop(1, "#5b1246");
  c.fillStyle = g;
  c.fillRect(0, 0, 1000, 620);
  c.fillStyle = "#ffd45e";
  c.font = "bold 20px sans-serif";
  c.fillText(
    r.outcome === "cleared"
      ? "📉 舆论反转 · 当事人洗清"
      : `🔥 娱乐热搜榜 · TOP ${r.rank || 1} · 实锤`,
    60,
    70,
  );
  c.fillStyle = "#fff";
  c.font = "bold 36px sans-serif";
  const title = (currentDraft() || { title: "（未选稿）" }).title.replace(
    /[《》]/g,
    "",
  );
  c.fillText(title.slice(0, 26), 60, 130);
  c.fillStyle = "#ff8a3d";
  c.font = "bold 26px sans-serif";
  c.fillText(
    `热度 ${r.heat}万 · ${r.focusEv ? "主打 " + r.focusEv : "独家爆料"}`,
    60,
    178,
  );
  c.strokeStyle = "#ff5fb8";
  c.lineWidth = 3;
  c.strokeRect(56, 210, 888, 330);
  c.fillStyle = "#b8a9d9";
  c.font = "18px sans-serif";
  c.fillText("图A：官方洗白图  VS  图B：偷拍原图", 60, 570);
  c.fillStyle = "#4ade80";
  c.font = "bold 18px sans-serif";
  c.fillText(
    `配图 ${State.selected.size} 张 · 证据支撑 ${Math.round(r.support * 100)}% · 综合评分 ${r.score} · ${r.grade}`,
    60,
    600,
  );
  const a = document.createElement("a");
  a.download = `热搜登报_${ch.title}.png`;
  a.href = cv.toDataURL("image/png");
  a.click();
  toast("登报截图已保存！");
}

/* ---------- 事件绑定 ---------- */
function bindEvents() {
  $("#startSingleBtn").onclick = () => {
    if (!(Save.realName || "").trim()) {
      const inp = $("#realNameInput");
      if (inp) inp.value = "";
      showScreen("namegate");
      return;
    }
    renderLevels();
    showScreen("levels");
  };
  const nameBtn = $("#nameStartBtn");
  if (nameBtn)
    nameBtn.onclick = () => {
      const v = ($("#realNameInput").value || "").trim();
      if (v.length < 2 || v.length > 16) {
        toast("请输入 2-16 个字的真实姓名");
        return;
      }
      Save.realName = v;
      persist();
      Board.submit();
      renderLevels();
      showScreen("levels");
    };
  const renameBtn = $("#renameBtn");
  if (renameBtn)
    renameBtn.onclick = () => {
      const inp = $("#realNameInput");
      if (inp) inp.value = Save.realName || "";
      showScreen("namegate");
    };
  const boardBtn = $("#homeBoardBtn");
  if (boardBtn) boardBtn.onclick = () => showScreen("board");
  const achBtn = $("#homeAchBtn");
  if (achBtn) achBtn.onclick = () => showScreen("achievements");
  const achBackBtn = $("#achBackBtn");
  if (achBackBtn) achBackBtn.onclick = () => showScreen("home");
  const boardBackBtn = $("#boardBackBtn");
  if (boardBackBtn) boardBackBtn.onclick = () => showScreen("home");
  const resultBoardBtn = $("#resultBoardBtn");
  if (resultBoardBtn) resultBoardBtn.onclick = () => showScreen("board");
  $("#homeCreateBtn").onclick = () => createRoom(0);
  $("#homeJoinBtn").onclick = () => {
    showScreen("lobby");
    renderLobby();
  };
  $(".rule-btn").onclick = () => openOverlay("rulesOverlay");
  $$(".modal-close").forEach(
    (x) => (x.onclick = () => closeOverlay(x.closest(".overlay").id)),
  );
  $("#storyStartBtn").onclick = openQuota;
  const quotaBtn = $("#quotaStartBtn");
  if (quotaBtn)
    quotaBtn.onclick = () => {
      closeOverlay("quotaOverlay");
      beginSearch();
    };
  $("#rushBtn").onclick = () => finishSearch(true);
  // C1⑥：鸡蛋按钮"按下即触发"（pointerdown 在按下瞬间就生效）。
  // 原来用 click（按下+抬起才算），如果手指抬起那刻面板刚好被消息重画，
  // 指尖下面的按钮已是新生成的，这次点击会被浏览器无声丢弃，感觉像"点了没反应"
  $("#mpTop3").addEventListener("pointerdown", (e) => {
    const b = e.target.closest(".egg-btn");
    if (b) {
      e.preventDefault();
      throwEgg(b.dataset.target);
    }
  });
  // 等待面板（发文页）里的鸡蛋按钮同样按下即触发
  $("#mpWaitingList").addEventListener("pointerdown", (e) => {
    const b = e.target.closest(".egg-btn");
    if (b) {
      e.preventDefault();
      throwEgg(b.dataset.target);
    }
  });
  $("#musicToggle").onclick = () => AudioMgr.toggle();
  $("#musicMute").onclick = () => AudioMgr.mute();
  $("#hintBtn").onclick = useHint;
  $("#hintOkBtn").onclick = () => {
    closeOverlay("hintOverlay");
    if (!$("#pauseOverlay").classList.contains("active")) State.paused = false;
  };
  $("#pauseBtn").onclick = togglePause;
  $("#resumeBtn").onclick = togglePause;
  $("#restartBtn").onclick = () => {
    if (State.mode === "mp") {
      toast("联机局不能单独重开，等这一局结束再战");
      return;
    }
    closeOverlay("pauseOverlay");
    clearInterval(State.timerId);
    beginSearch();
  };
  $("#quitBtn").onclick = () => {
    closeOverlay("pauseOverlay");
    clearInterval(State.timerId);
    State.timerId = null;
    if (State.mode === "mp") quitGame();
    else {
      renderLevels();
      showScreen("levels");
    }
  };
  $("#confirmPickBtn").onclick = confirmPick;
  const qp = $("#quickPickBtn");
  if (qp) qp.onclick = () => toast("证据要自己押注，系统不帮你挑哦");
  $("#confirmPubBtn").onclick = confirmPublish;
  $("#toPostBtn").onclick = showPost;
  $("#toReviewBtn").onclick = showReview;
  $("#toResultBtn").onclick = showResult;
  $("#savePostBtn").onclick = downloadPoster;
  $("#replayBtn").onclick = () => {
    State.chapterIndex = State.chapterIndex;
    beginSearch();
  };
  $("#backLevelsBtn").onclick = () => {
    renderLevels();
    showScreen("levels");
  };
  $("#nextBtn").onclick = () => {
    if (CHAPTERS[State.chapterIndex].id >= 5) showFinalSummary();
    else {
      State.chapterIndex = Math.min(4, State.chapterIndex + 1);
      openStory(State.chapterIndex);
    }
  };
  $("#sumReplayBtn").onclick = () => {
    State.chapterIndex = 0;
    openStory(0);
  };
  $("#sumHomeBtn").onclick = () => showScreen("home");
  $("#shareBtn").onclick = () => {
    const t = `我在《热搜找不同》打出 ${State.result.score} 分 / ${State.result.grade} 级！热度 ${State.result.heat}万，来挑战我？`;
    navigator.clipboard
      ?.writeText(t)
      .then(() => toast("战绩文案已复制"))
      .catch(() => toast(t));
  };
  $("#createRoomBtn").onclick = () => createRoom(0);
  $("#joinRoomBtn").onclick = () => {
    const code = $$(".code-inputs input")
      .map((i) => i.value)
      .join("");
    if (code.length !== 4) {
      toast("请输入 4 位房间号");
      return;
    }
    joinRoom(code);
  };
  $("#randomBtn").onclick = quickMatch;
  $$(".code-inputs input").forEach((inp, i, arr) => {
    inp.maxLength = 1;
    inp.oninput = () => {
      inp.value = inp.value.replace(/\D/g, "");
      if (inp.value && i < 3) arr[i + 1].focus();
    };
  });
  $("#readyBtn").onclick = toggleReady;
  $("#startBattleBtn").onclick = startBattle;
  $("#addBotBtn").onclick = addBots;
  $("#roomLevelSel").onchange = (e) => setRoomLevel(e.target.value);
  $("#leaveRoomBtn").onclick = () => leaveRoom();
  $("#mpBackBtn").onclick = () => leaveRoom();
  $("#mpRetryBtn").onclick = () => {
    if (State.mp.isHost) startBattle();
    else {
      backToRoom();
      toast("等房主再开一局");
    }
  };
  $("#mpBackRoomBtn").onclick = backToRoom;
  const nickInput = $("#nicknameInput");
  if (nickInput) {
    nickInput.value = AddNickValue();
    nickInput.oninput = () => {
      Save.nickname = nickInput.value.trim();
      localStorage.setItem("hotfind_nick", Save.nickname);
      persist();
      State.mp.myName = "";
    };
  }
  addEventListener("keydown", (e) => {
    if (e.code === "Space" && $("#game").classList.contains("active")) {
      e.preventDefault();
      togglePause();
    }
  });
}
function AddNickValue() {
  return Save.nickname || localStorage.getItem("hotfind_nick") || "";
}

/* ---------- 全局点击特效：光标处闪小西瓜 + 小星星 ---------- */
function initClickFx() {
  document.addEventListener(
    "pointerdown",
    (e) => {
      if (e.button !== undefined && e.button !== 0) return;
      [
        ["🍉", "melon"],
        ["✨", "star"],
      ].forEach(([txt, cls], i) => {
        const el = document.createElement("div");
        el.className = "click-fx " + cls;
        el.textContent = txt;
        el.style.left = e.clientX + (i ? 12 : -8) + "px";
        el.style.top = e.clientY + (i ? -6 : 4) + "px";
        document.body.appendChild(el);
        setTimeout(() => el.remove(), 700);
      });
    },
    { passive: true },
  );
}

/* ---------- 启动 ---------- */
function init() {
  initParticles();
  initClickFx();
  AudioMgr.init();
  mpInit();
  bindEvents();
  renderLevels();
  checkAchievements();
  const preload = (ch) =>
    [ch.official, ch.real].forEach((src) => {
      if (IMG_CACHE[src]) return;
      const img = new Image();
      img.src = src;
      if (img.decode) img.decode().catch(() => {});
      IMG_CACHE[src] = img;
    });
  preload(CHAPTERS[0]);
  window.__preloadChapter = (i) => {
    if (CHAPTERS[i]) preload(CHAPTERS[i]);
  };
  const nickname = localStorage.getItem("hotfind_nick");
  if (nickname) Save.nickname = nickname;
  AudioMgr.play("home");
  setTimeout(() => {
    ["mp_room", "publish"].forEach((k) => AudioMgr.warm(k));
  }, 2500);
  // 首次交互就起播配乐（浏览器禁止无声前提下的自动播放）
  const kickAudio = () => {
    document.removeEventListener("pointerdown", kickAudio, true);
    document.removeEventListener("touchstart", kickAudio, true);
    document.removeEventListener("keydown", kickAudio, true);
    AudioMgr.tryPlay();
  };
  document.addEventListener("pointerdown", kickAudio, true);
  document.addEventListener("touchstart", kickAudio, true);
  document.addEventListener("keydown", kickAudio, true);
  if (!AudioMgr.muted)
    setTimeout(() => {
      if (AudioMgr.needGesture) toast("🔊 点一下屏幕，配乐就开");
    }, 2600);
  // 邀请链接 ?room=1234 直接进房（网络按需连接：进大厅/榜单/房间时才连 broker）
  const deep = new URLSearchParams(location.search).get("room");
  if (deep && /^\d{4}$/.test(deep)) {
    showScreen("lobby");
    setTimeout(() => joinRoom(deep), 120);
  }
}
init();

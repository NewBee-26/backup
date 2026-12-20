# 热搜找不同 · 完整源码说明（v32 · 2026-12-19）

纯静态单页游戏：5 章「找破绽」，每章左=官方洗白图、右=偷拍原图，各 9 处不同；
含单人闯关、满分线机制、3 张证据押注、同语气候选稿、跨用户实时排行榜、100 人联机对战、背景音乐与音效、全尺寸自适应。

---

## 一、目录结构

```
index.html              入口（全部页面 DOM + 资源清单 + 脚本引用，?v=32）
css/style.css           全部样式（基础 + 末尾按版本追加的 v13~v32 段，靠后覆盖）
js/data.js              5 章剧情、每章 9 处证据（坐标/权重/说明）、每章满分线 need、候选稿模板
js/app.js               玩法主逻辑（约 2050 行）：路由、计时、判定、提示、押注、发稿、计分、评级、音效、音乐、排行榜、联机
js/net.js               实时传输层（MQTT over WebSocket，双 broker 自动切换 + BroadcastChannel 兜底）
js/mqtt.min.js          mqtt.js 5.10.1（本地内置，勿删）
assets/scenes/          10 张对比图（official 洗白图 / real 原图），ch4_real 为 jpg，其余 webp
assets/audio/           19 首配乐（64kbps 单声道，约 19MB）
```

体积：不含音频约 2.5MB，整包约 21.6MB / 36 个文件。

## 二、本地运行

```bash
cd 解压后的目录
python3 -m http.server 8811
# 打开 http://127.0.0.1:8811/index.html
```

必须走 http(s)，不能直接双击 index.html（file:// 下 MQTT、音频 blob 会被拦）。

## 三、页面流转

`home` → `levels` → `namegate`（输入真实姓名）→ `storyOverlay`（剧情）→ `quotaOverlay`（满分线说明）→ `game`（搜证）
→ `selectevidence`（押 3 张证据）→ `publish`（三选一稿子）→ `hotsearch` → `post` → `review` → `result` → `finalsummary`
另有 `board`（总排行榜）、`lobby` / `room` / `mpleaderboard`（联机）。路由 `showScreen(name)`，音乐由 `musicKeyForScreen()` 决定。

## 四、核心机制（改之前务必看懂）

### 1. 热区与判定

- `js/data.js` 证据字段：`{ id, name, desc, regions: [[x1,y1,x2,y2], ...], weight }`，坐标为**百分比（0~100）**，不在数据里存像素。
- 点击换算成百分比后与各 region 求包含关系，多区域重叠时取面积最小的那个；命中写入 `State.hits`，对勾画在**玩家实际点击处**。
- 明确要求：第三章「窗外昼夜」只能点玻璃；第五章「街景」=整个显示器街道背景，「AI 参数弹窗」=仅左下角弹窗。

### 2. 满分线（v32 新增，需求重点）

- 每章 `need` 字段：第 1~5 关 = **3 / 5 / 6 / 7 / 9**（`js/data.js`）。
- 玩家点「开始搜证」→ 先弹 `#quotaOverlay` 说明本关满分线与超额奖励（`openQuota()`）。
- 计分：`quota = min(1, found/need)`，搜证分 = `30*quota`；超出每处 `+2`，最多 `+10`（`computeResult` 里的 `extraBonus`）。
- 顶栏 `#evCount` 实时显示「证据 x/9 · 满分线 N · 超额+M」。

### 3. 押注 3 张证据（v32 新增）

- 证据卡**不再显示任何重要度/星级**，玩家只能凭判断挑 **3 张**（`PICK_LIMIT = 3`，找到不足 3 张时按实际数量）。
- 选证分 = `25 * (所选权重和 / 全场最重的前 3 条权重和)`，即 `pickRatio`；这是"谁押得准谁分高"的核心。
- 选证页只显示「已选 x/3」与时效百分比，不泄露强弱。

### 4. 候选稿（v32 改造）

- 三份候选稿语气**完全一致**（`DRAFT_TEMPLATES` 里的三段中性爆料口吻），区别只在把哪条证据拎上标题；稿子由玩家已押的 3 条证据自动生成（`buildDrafts()`）。
- 标题分 `artScore = 15 * hotRatio`，`hotRatio = .45 + .55*((w-1)/(本章最大权重-1))`，押中最致命那条才接近满分。
- 旧的 `ARTICLE_TYPES`（热度爆料/客观理性/谨慎中立）仍留在 data.js 里但**已不参与玩法**，界面也不再显示风格与数值。

### 5. 总分构成

```
搜证分 30×quota + 超额(≤10)  +  选证分 25×pickRatio  +  时效分 20×timeliness
+ 标题话题力 15×hotRatio  +  抢先加成 5×timeliness（early 且 pickRatio≥.5，越早发加成越高）
− 提示扣分（每次 -6，单关上限 -12）  →  上限 100
```

评级：`gradeOfScore` S+ ≥95 / S ≥87 / A ≥75 / B ≥62 / C ≥48 / D。总分 ≥75 判「实锤登顶」，否则「舆论反转、当事人洗清」（联机再倒扣 30）。
五章总评级 = 各章评级折算（S+=6…D=1）**算术平均后向下取整**，不允许用总分换算。

### 6. 提示系统

每关 2 次；弹框写明方位 + 左右两图各画粗黄圈和「👆 点这里」（气泡用 `translate(-50%,-50%)` 居中）；提示期间暂停计时，12 秒自动清除。

### 7. 音效与音乐

- `Sfx`：WebAudio 实时合成，`pick / unpick / hint / post / ok / no` 六种；发稿是上行「咻——叮」。静音跟随音乐静音状态。
- `AudioMgr`：硬切 + 全量预取（首次出声后把 19 首缓存成 blob）。`TRACKS[key].start` 支持起始偏移，Despacito（`ch5_search`）设为 `50.5`，直接从 "Despacito" 那句开始。
- 切屏必须同步换曲；姓名页、排行榜页沿用 `home` 曲（`musicKeyForScreen` 里 `namegate`/`board` → `home`）。

### 8. 现场角色（v32 新增，纯装饰）

`spawnActor()`：搜证开始 4.6 秒后，记者/摄影师/吃瓜群众从左侧小跑横穿画面并带一句话气泡，之后每 26~38 秒随机再来；`pointer-events:none`，不影响点击；离开 `game` 屏时自动清理。

### 9. 排行榜 / 联机

- 排行榜：MQTT retain 主题 `hfd/v2/board/<真实姓名>`，**同名覆盖**，`Board.render()` 遍历所有 `.board-mount`（`#boardList`、`#sumBoardList`）。
- 联机：`MP_MAX=100`，主题 `hfd/v2/g/<房间号>`、大厅 `hfd/v2/l/<房间号>`(retain)；房主权威快照 + 心跳 + 超时接管 + AI 补位（AI 也遵守满分线与押 3 张规则）。

### 10. 全尺寸自适应

`css/style.css` 末尾三段：`max-width:900px`（两图上下叠放、证据条两列、选证卡单列）、横屏矮屏（两图并排）、`max-width:380px`（按钮单列）。实测 360×780 / 390×844 / 430×932 / 844×390 / 768×1024 均无横向溢出。

## 五、部署

- 线上：`https://4kw4ap7xymncb.doubao.link/app/app_17m76a53q2p`（app_id `app_17m76a53q2p`），对外短链 `https://is.gd/rechao_zhaobutong`
- 换自己的域名：整目录上传 Cloudflare Pages / Vercel / Netlify 即可；联机与排行榜要走私有 MQTT broker（EMQX Cloud / HiveMQ Cloud / 自建），改 `js/net.js` 的 `BROKERS`。公共 broker 可能限流或清数据，换 broker 等于榜单清零。
- 用豆包 app 重新发布：

```bash
cd 项目目录
lark-cli apps +deploy --file-path ./index.html --app-id app_17m76a53q2p
lark-cli apps +release-get --app-id app_17m76a53q2p --release-id <release_id>
```

部署包约 21.6MB，上传要几分钟；**不要并发重复 deploy**；`temporary token expired` 属内部错误，重试一次即可。stderr 那两条 `computed at run time` 警告（js/app.js、js/mqtt.min.js）是既有噪音。

## 六、已知问题

- 排行榜上有联调遗留的脏数据（`测试`、`校验`、`TEST-01`、`张三`、`lxmz` 等），是公共 broker 的 retain 消息；要清得向 `hfd/v2/board/<名字>` 发空 payload 的 retain 消息。
- `ch4_real.jpg` 是后期替换图，`c4e5`（假货标签）热区需真机点一遍最终确认。
- 音频是 64kbps 压缩版，高码率原件在 `.audio-originals/`（33MB，未打进本包，游戏不需要）。

## 七、修改时容易踩的坑

1. 换图片文件名要同时改 `index.html` 资源清单和 `js/data.js` 的路径。
2. CSS 继续在末尾追加，旧规则靠"后写覆盖"生效，删旧规则容易连锁出错。
3. `js/data.js` 用 `const` 声明，node 直接 eval 校验需先改 `var` 并补 `SCENES` 定义。
4. 对勾位置依赖 `State.hits`，别改回"画在热区中心"。
5. 计分入参已从「文章类型字符串」变为「草稿对象 `{weight, hot, ...}`」，`computeResult(ch, found, seconds, early, draft, selectedIds, mp, hints)`，联机 AI 与单人共用。
6. 手机端黄圈坐标是百分比叠加在图片上的，图片比例一变必须重算。

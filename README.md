# fuck-topik

**TOPIK 抢考位 | TOPIK bot | TOPIK 자동접수 | TOPIK 매크로 | TOPIK脚本 | TOPIK自动 | TOPIK抢考试**

> 每次 TOPIK 报名，几万人同时涌入，NetFUNNEL 排队系统挤爆，手动根本抢不到考位。这个工具帮你自动完成从登录到锁定座位的全部流程。

**TOPIK（韩国语能力考试 / 한국어능력시험）全自动抢考位机器人。**

**English:** Automated TOPIK exam seat reservation bot. Bypasses Cloudflare Turnstile, syncs with NetFUNNEL queue server, and auto-selects the nearest exam center.

**한국어:** TOPIK 시험 자동 접수 봇. Cloudflare 인증 자동 통과, NetFUNNEL 대기열 서버 동기화, 가장 가까운 시험장 자동 선택.

![Dashboard](docs/dashboard.png)

---

## 为什么需要这个？

TOPIK 韩国境内报名的痛点：

- 报名瞬间几万人同时抢，服务器瞬间满载
- NetFUNNEL 虚拟排队系统，手动进入已经慢了几秒
- Cloudflare Turnstile 人机验证拖慢操作
- 手动选考场时热门考点秒没
- 登录 Session 在等待过程中过期，排队白费

这个工具解决了以上所有问题。

---

## 功能特性

### 核心能力

| 功能 | 说明 |
|------|------|
| **真实浏览器自动化** | 基于 puppeteer-real-browser，模拟真人操作，自动通过 Cloudflare Turnstile |
| **毫秒级服务器对时** | 10 次采样 + IQR 异常值过滤，精确同步 NetFUNNEL 服务器时间 |
| **双触发定时器** | 浏览器端注入高精度定时器，预点击 + 精准点击两次机会 |
| **NetFUNNEL 嗅探** | 自动嗅探排队服务器地址，预热 TCP+TLS 连接 |
| **Session 保活** | T-10min 自动检测并刷新登录状态，防止排队后 Session 过期 |
| **智能选考场** | 根据你的 GPS 坐标自动按距离排序，优先选最近的有座考场 |
| **多账号并发** | 同时跑多个账号，每个独立 Chrome 实例 |

### 控制面板

| 功能 | 说明 |
|------|------|
| **Web UI** | 浏览器打开 `localhost:3000`，可视化操作一切 |
| **实时日志** | WebSocket 推送，实时看每一步执行状态 |
| **请求监控** | 底层网络请求全部可见 |
| **录屏回放** | 自动录制浏览器操作，事后复盘 |
| **地图选点** | Google Maps 可视化设置你的位置 |
| **CSV 批量导入** | Excel/CSV 一键导入多个账号 |

---

## 自动化流程

完整的 7 步自动流程：

```
步骤 1 ─ 🌐 启动真实 Chrome（带指纹伪装，绕过反爬）
  │
步骤 2 ─ 🔐 预登录 TOPIK 账号（提前建立 Session，节省排队后时间）
  │
步骤 3 ─ 🛡️ 打开 CDN 页面，自动通过 Cloudflare Turnstile 验证
  │        └─ 嗅探 NetFUNNEL 配置 + 预热 TCP/TLS 连接
  │
步骤 4 ─ ⏱️ 倒计时等待目标时间
  │        ├─ T-10min: 检查登录 Session，过期则自动重新登录
  │        ├─ T-60s:  安全刷新页面 + 重新通过 Turnstile
  │        ├─ T-15s:  轻量检查 startWebGate 函数就绪
  │        ├─ T-5s:   再次预热连接保持活跃
  │        └─ T-3s:   注入浏览器端双触发高精度定时器
  │
步骤 5 ─ 🚀 目标时间到达！自动触发 WebGate 排队
  │        ├─ ⚡ 预点击（提前 N ms，抢占先机）
  │        └─ 🎯 精准点击（准时触发，双保险）
  │
步骤 6 ─ 📝 排队通过后自动选择考试类型 + 填写基本信息
  │
步骤 7 ─ 🏫 按距离排序考场，自动选择最近的有座考场
  │
  └─ ✅ 座位已锁定！浏览器保持打开，手动完成支付即可
```

### 流程截图

<table>
<tr>
<td width="33%"><img src="docs/flow-01-cdn.png" alt="CDN 排队页面"/><br/><em>CDN 排队页 + Cloudflare 验证</em></td>
<td width="33%"><img src="docs/flow-02-exam.png" alt="考试选择页"/><br/><em>排队通过后 → 选择考试</em></td>
<td width="33%"><img src="docs/flow-03-login.png" alt="登录页"/><br/><em>Session 过期时自动重新登录</em></td>
</tr>
</table>

---

## 快速开始

### 环境要求

- Node.js >= 18
- Google Chrome（会自动启动真实 Chrome 实例）
- macOS / Linux / Windows

### 1. 克隆 & 安装

```bash
git clone https://github.com/coobabm/fuck-topik.git
cd fuck-topik
npm install
```

### 2. 配置

```bash
cp config.example.json config.json
```

编辑 `config.json`：

```jsonc
{
  "targetTime": "2026-04-20T01:00:00.000Z",  // UTC 时间（韩国时间 10:00 → UTC 01:00）
  "userId": "your_topik_id",                  // TOPIK 网站账号
  "userPwd": "your_password",                 // TOPIK 网站密码
  "engName": "YOUR NAME",                     // 英文姓名（与护照一致）
  "examType": "II",                           // "I" 或 "II"
  "earlyMs": 100,                             // 提前触发毫秒数（建议 50-200）
  "preferredCenters": [],                     // 优先考场名称（可选）
  "userLocation": {
    "lat": 37.5665,                           // 你的纬度（用于就近选考场）
    "lng": 126.9780                           // 你的经度
  }
}
```

> **不填账号密码也能用** — 留空则只自动排队到登录页，排队通过后手动登录。

### 3. 启动

```bash
node server.js
```

打开浏览器访问 **http://localhost:3000**，在控制面板上操作。

---

## 多账号

### 方式一：Web 界面添加

在控制面板直接添加账号，或上传 CSV 文件。

### 方式二：JSON 配置

```bash
cp accounts.example.json accounts.json
```

```json
[
  {
    "userId": "account1",
    "userPwd": "password1",
    "engName": "ZHANG SAN",
    "examType": "II",
    "preferredCenters": [],
    "lat": 37.5665,
    "lng": 126.9780
  },
  {
    "userId": "account2",
    "userPwd": "password2",
    "engName": "LI SI",
    "examType": "I",
    "lat": 35.1796,
    "lng": 129.0756
  }
]
```

### 方式三：CSV 批量导入

```csv
userId,userPwd,engName,examType,preferredCenters,lat,lng
account1,password1,ZHANG SAN,II,"서울대학교;연세대학교",37.5665,126.9780
account2,password2,LI SI,I,,35.1796,129.0756
```

---

## 技术细节

### 服务器对时算法

与 NetFUNNEL 服务器（`dist.devy.kr`）对时，而不是普通 NTP：

```
1. 发送 10 次 HTTP HEAD 请求
2. 记录每次 RTT（往返时间）和 offset（时间偏差）
3. IQR（四分位距）过滤异常值：移除 RTT > Q3 + 1.5×IQR 的采样
4. 取最低 RTT 对应的 offset 作为最终校准值
```

### 双触发定时器

浏览器端注入的高精度触发机制：

```
T-3s: 注入 JavaScript 定时器到页面
      ├─ 粗等待：setTimeout 等到目标时间前 50ms
      └─ 精等待：busy-wait (while循环) 精确到亚毫秒

触发策略:
  ⚡ 预点击 — 提前 earlyMs 触发 startWebGate(823)
  🎯 精准点击 — 准时触发 startWebGate(823)
  两次触发，双保险
```

### Session 保活策略

```
T-10min: 导航到 register.topik.go.kr/main.do 检查 Session
         ├─ 有效 → 调用 sessionExtension() 延长
         └─ 过期 → 自动重新登录
         然后返回 CDN 排队页面，重新通过 Turnstile

T-60s:   安全刷新 CDN 页面（留足 Turnstile 重新验证时间）
```

---

## 项目结构

```
├── server.js              # Express + WebSocket 服务端（端口 3000）
├── bot.js                 # 核心：浏览器自动化、排队、对时、选座
├── bot_manager.js         # 多账号 Bot 生命周期管理
├── auto_clicker.js        # 独立按钮狙击脚本（连接已有浏览器）
├── csv_parser.js          # CSV 账号批量导入解析
├── monitor_network.js     # 网络请求监控工具
├── real_browser_topik.js  # 早期独立版脚本
├── public/
│   └── index.html         # Web 控制面板（暗色主题 UI）
├── config.example.json    # 配置模板
├── accounts.example.json  # 账号模板
├── accounts_template.csv  # CSV 导入模板
└── run_bot.sh             # 后台运行脚本
```

---

## 常见问题

**Q: earlyMs 设多少合适？**

建议 50-200ms。太大可能在排队系统开门前请求被拒，太小则没有提前量优势。默认 100ms 是个好的平衡点。

**Q: 多账号会不会被封？**

每个账号启动独立的 Chrome 实例，有独立的指纹和 Cookie。但同一 IP 跑太多可能触发风控，建议不超过 3-5 个。

**Q: Cloudflare Turnstile 通不过怎么办？**

puppeteer-real-browser 会自动处理。如果反复失败，可能是 Chrome 版本过旧，更新到最新版即可。

**Q: 不填账号密码能用吗？**

能。留空则只自动排队，排队通过后会停在登录页面，浏览器保持打开，你手动登录即可。适合不想把密码写在配置文件里的人。

**Q: 支持海外报名吗？**

目前只支持韩国境内报名系统（`register.topik.go.kr`）。海外报名流程不同。

---

## 免责声明

本工具仅供学习和个人使用。使用本工具产生的一切后果由使用者自行承担。TOPIK 报名系统可能随时更新，届时需要调整代码。

## Star History

如果这个项目帮到了你，请点个 ⭐ Star 让更多人看到！

[![Star History Chart](https://api.star-history.com/svg?repos=coobabm/fuck-topik&type=Date)](https://star-history.com/#coobabm/fuck-topik&Date)

## License

MIT

---

<details>
<summary><strong>Keywords / 关键词 / 키워드</strong></summary>

**中文:** TOPIK抢考位 TOPIK脚本 TOPIK自动 TOPIK抢考试 TOPIK机器人 TOPIK自动报名 TOPIK自动抢座 TOPIK考位 TOPIK报名 TOPIK刷考位 TOPIK秒杀 韩国语能力考试抢考位 韩国语考试自动报名 TOPIK bot TOPIK macro

**한국어:** TOPIK 자동접수 TOPIK 매크로 TOPIK 봇 TOPIK 자동 TOPIK 스크립트 토픽 자동접수 토픽 매크로 토픽 봇 토픽접수 한국어능력시험 자동접수 한국어능력시험 매크로 토픽 시험 접수 자동화 NetFUNNEL 우회 토픽 대기열

**English:** TOPIK bot TOPIK macro TOPIK script TOPIK auto registration TOPIK seat reservation TOPIK exam bot TOPIK queue bypass TOPIK automation Korean proficiency test bot TOPIK NetFUNNEL bypass Cloudflare Turnstile bypass puppeteer automation queue bot seat sniper

</details>

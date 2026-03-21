# fuck-topik

TOPIK（韩国语能力考试）自动抢考位机器人。

每次 TOPIK 开放报名，几万人同时挤 NetFUNNEL 排队系统，手动根本抢不到。这个工具帮你自动完成从登录到锁定座位的全流程。

## 功能

- **真实浏览器自动化** — 基于 puppeteer-real-browser，绕过 Cloudflare Turnstile 验证
- **毫秒级服务器对时** — 10 次采样 + IQR 异常值过滤，精确同步 NetFUNNEL 服务器时间
- **NetFUNNEL 嗅探** — 预热连接，排队系统开门瞬间抢先进入
- **全自动流程** — 登录 → Turnstile → 倒计时 → 排队 → 选考试 → 选考场 → 锁定座位
- **智能选考场** — 根据你的坐标自动选择最近且有座的考场
- **多账号并发** — 同时跑多个账号，提高成功率
- **Web 控制面板** — 实时日志、截图、座位信息、录屏回放
- **CSV 批量导入** — 批量管理多个账号

## 截图

启动后访问 `http://localhost:3000`：

```
┌─────────────────────────────────────────────┐
│  TOPIK Bot — 抢考位控制面板                    │
├─────────────────────────────────────────────┤
│  目标时间: 2026-04-20 10:00 KST             │
│  提前量: 100ms                               │
│                                             │
│  账号列表:                                   │
│  ┌─────────┬──────────┬────────┬─────────┐  │
│  │ 账号     │ 姓名      │ 类型   │ 状态    │  │
│  ├─────────┼──────────┼────────┼─────────┤  │
│  │ user1   │ CAI XX   │ II    │ 🟢 就绪  │  │
│  │ user2   │ WANG XX  │ II    │ ⏳ 排队中 │  │
│  └─────────┴──────────┴────────┴─────────┘  │
│                                             │
│  [▶ 全部启动]  [■ 全部停止]                   │
└─────────────────────────────────────────────┘
```

## 快速开始

### 1. 安装

```bash
git clone https://github.com/YOUR_USERNAME/fuck-topik.git
cd fuck-topik
npm install
```

### 2. 配置

```bash
cp config.example.json config.json
cp accounts.example.json accounts.json
```

编辑 `config.json`：

```json
{
  "targetTime": "2026-04-20T01:00:00.000Z",  // UTC 时间，韩国时间 -9 小时
  "userId": "your_topik_id",
  "userPwd": "your_password",
  "engName": "YOUR NAME",
  "examType": "II",                           // "I" 或 "II"
  "earlyMs": 100,                             // 提前触发毫秒数
  "preferredCenters": [],                     // 优先考场（可选）
  "userLocation": {
    "lat": 37.5665,                           // 你的纬度（用于就近选考场）
    "lng": 126.9780                           // 你的经度
  }
}
```

### 3. 启动

```bash
node server.js
```

打开 `http://localhost:3000`，在控制面板操作。

### 多账号

编辑 `accounts.json` 添加多个账号，或在控制面板上传 CSV 文件：

```csv
userId,userPwd,engName,examType,preferredCenters,lat,lng
user1,pass123,CAI KERUI,II,"전남대학교;동신대학교",37.589,126.9955
user2,pass456,WANG XIAOMING,II,"서울대학교",37.5665,126.9780
```

## 工作原理

```
1. 启动真实 Chrome 浏览器（带指纹伪装）
2. 预登录 TOPIK 账号，保持 session
3. 访问 CDN 页面，自动通过 Cloudflare Turnstile
4. 嗅探 NetFUNNEL 排队服务器地址，预热 TCP 连接
5. 与 NetFUNNEL 服务器对时（10 次采样，IQR 过滤异常值）
6. 倒计时等待目标时间（提前 ~100ms 触发）
7. 点击报名按钮，进入 WebGate 排队
8. 排队通过后自动选择考试类型、填写信息
9. 按距离排序考场，选择最近的有座考场
10. 锁定座位，浏览器保持打开供手动支付
```

## 项目结构

```
├── server.js           # Express + WebSocket 服务端
├── bot.js              # 核心：浏览器自动化 + 排队逻辑
├── bot_manager.js      # 多账号 Bot 管理器
├── auto_clicker.js     # 独立的按钮狙击脚本
├── csv_parser.js       # CSV 账号导入解析
├── monitor_network.js  # 网络请求监控
├── real_browser_topik.js # 早期版本脚本
├── public/
│   └── index.html      # Web 控制面板
├── config.example.json # 配置模板
└── accounts.example.json # 账号模板
```

## 注意事项

- 本工具仅供学习和个人使用
- TOPIK 报名系统可能随时更新，届时需要调整选择器
- 建议提前一天测试登录流程是否正常
- `earlyMs` 设置过大可能导致排队系统未开放就请求，设 50-200ms 比较合适
- 多账号并发时，每个 Bot 会启动独立的 Chrome 实例，注意内存占用

## License

MIT

const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const fs = require('fs');
const path = require('path');
const multer = require('multer');
const { BotManager } = require('./bot_manager');
const { parseCSV, generateCSV } = require('./csv_parser');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

const CONFIG_PATH = path.join(__dirname, 'config.json');
const ACCOUNTS_PATH = path.join(__dirname, 'accounts.json');
const PORT = process.env.PORT || 3000;
const HOST = process.env.HOST || '127.0.0.1';

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

app.use(express.json({ limit: '1mb' }));
app.use(express.static(path.join(__dirname, 'public')));
app.use('/recordings', express.static(path.join(__dirname, 'recordings')));
app.use('/audits', express.static(path.join(__dirname, 'audits')));

const manager = new BotManager();

function broadcast(type, data) {
    const msg = JSON.stringify({ type, data, ts: Date.now() });
    wss.clients.forEach(client => {
        if (client.readyState === WebSocket.OPEN) client.send(msg);
    });
}

const botEvents = ['log', 'req_log', 'status', 'report', 'seats', 'screenshot', 'recording', 'audit'];
for (const evt of botEvents) {
    manager.on(evt, (payload) => {
        // BotManager wraps as { accountId, data: <original> }
        // Unwrap to send the original event data to the frontend
        const innerData = payload && payload.data !== undefined ? payload.data : payload;
        broadcast(evt, innerData);
    });
}
manager.on('accounts_updated', (list) => broadcast('accounts_updated', list));

function loadAccounts() {
    try {
        if (fs.existsSync(ACCOUNTS_PATH)) {
            const data = JSON.parse(fs.readFileSync(ACCOUNTS_PATH, 'utf-8'));
            if (Array.isArray(data)) {
                manager.setAccounts(data);
                return data;
            }
        }
    } catch (e) {
        console.error('加载账户失败:', e.message);
    }
    return [];
}

function saveAccounts(accounts) {
    fs.writeFileSync(ACCOUNTS_PATH, JSON.stringify(accounts, null, 2));
    manager.setAccounts(accounts);
}

function normalizeLocation(location) {
    if (!location) return null;
    const lat = Number(location.lat);
    const lng = Number(location.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
    return { lat, lng };
}

function normalizeConfig(config) {
    const earlyMs = Math.max(0, Math.min(5000, Number.parseInt(config.earlyMs, 10) || 0));
    return {
        targetTime: config.targetTime || '',
        userId: (config.userId || '').trim(),
        userPwd: config.userPwd || '',
        engName: (config.engName || '').trim(),
        examType: config.examType === 'I' ? 'I' : 'II',
        earlyMs,
        preferredCenters: Array.isArray(config.preferredCenters)
            ? config.preferredCenters.map(s => String(s).trim()).filter(Boolean)
            : [],
        userLocation: normalizeLocation(config.userLocation),
    };
}

function accountFromConfig(config) {
    const normalized = normalizeConfig(config);
    const hasLogin = !!(normalized.userId && normalized.userPwd);
    const acc = {
        userId: normalized.userId || 'manual',
        userPwd: hasLogin ? normalized.userPwd : '',
        engName: normalized.engName,
        examType: normalized.examType,
        preferredCenters: normalized.preferredCenters,
    };
    if (normalized.userLocation) {
        acc.lat = normalized.userLocation.lat;
        acc.lng = normalized.userLocation.lng;
    }
    return acc;
}

function loadGlobalConfig() {
    try {
        if (fs.existsSync(CONFIG_PATH)) {
            const config = normalizeConfig(JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8')));
            manager.setGlobalConfig(config);
            return config;
        }
    } catch (e) {}
    return { targetTime: '', earlyMs: 0 };
}

loadAccounts();
const initialConfig = loadGlobalConfig();
if (fs.existsSync(CONFIG_PATH)) {
    saveAccounts([accountFromConfig(initialConfig)]);
}

app.get('/api/config', (req, res) => {
    try {
        const config = fs.existsSync(CONFIG_PATH)
            ? JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf-8'))
            : { targetTime: '', earlyMs: 0 };
        res.json(config);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/config', (req, res) => {
    try {
        const config = normalizeConfig(req.body || {});
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(config, null, 2));
        manager.setGlobalConfig(config);
        saveAccounts([accountFromConfig(config)]);
        res.json({ success: true });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/accounts', (req, res) => {
    res.json(manager.getAccountList());
});

app.post('/api/accounts', (req, res) => {
    try {
        const accounts = req.body;
        if (!Array.isArray(accounts)) return res.status(400).json({ error: '需要数组格式' });
        saveAccounts(accounts);
        res.json({ success: true, count: accounts.length });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/accounts/upload-csv', upload.single('file'), (req, res) => {
    try {
        if (!req.file) return res.status(400).json({ error: '未上传文件' });
        const text = req.file.buffer.toString('utf-8');
        const accounts = parseCSV(text);
        if (accounts.length === 0) return res.status(400).json({ error: 'CSV 中没有有效账户' });
        saveAccounts(accounts);
        res.json({ success: true, count: accounts.length, accounts: manager.getAccountList() });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/accounts/download-csv', (req, res) => {
    try {
        const csv = generateCSV(manager.accounts);
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="accounts.csv"');
        res.send('\uFEFF' + csv);
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.get('/api/accounts/template-csv', (req, res) => {
    const templatePath = path.join(__dirname, 'accounts_template.csv');
    if (fs.existsSync(templatePath)) {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="accounts_template.csv"');
        res.send('\uFEFF' + fs.readFileSync(templatePath, 'utf-8'));
    } else {
        res.setHeader('Content-Type', 'text/csv; charset=utf-8');
        res.setHeader('Content-Disposition', 'attachment; filename="accounts_template.csv"');
        res.send('\uFEFFuserId,userPwd,engName,examType,preferredCenters,lat,lng\n');
    }
});

app.post('/api/accounts/add', (req, res) => {
    try {
        const acc = req.body;
        if (!acc.userId || !acc.userPwd) return res.status(400).json({ error: '缺少 userId 或 userPwd' });
        const accounts = [...manager.accounts];
        const existing = accounts.findIndex(a => a.userId === acc.userId);
        if (existing >= 0) {
            accounts[existing] = acc;
        } else {
            accounts.push(acc);
        }
        saveAccounts(accounts);
        res.json({ success: true, count: accounts.length });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/accounts/remove', (req, res) => {
    try {
        const { userId } = req.body;
        const accounts = manager.accounts.filter(a => a.userId !== userId);
        saveAccounts(accounts);
        res.json({ success: true, count: accounts.length });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/start-all', async (req, res) => {
    if (manager.isAnyRunning()) return res.status(400).json({ error: '有账户正在运行中' });
    if (manager.accounts.length === 0) return res.status(400).json({ error: '没有账户，请先导入 CSV' });
    loadGlobalConfig();
    if (!manager.globalConfig.targetTime) return res.status(400).json({ error: '请先设置目标时间' });
    const results = await manager.startAll();
    res.json({ success: true, results });
});

app.post('/api/start-all-now', async (req, res) => {
    if (manager.isAnyRunning()) return res.status(400).json({ error: '有账户正在运行中' });
    if (manager.accounts.length === 0) return res.status(400).json({ error: '没有账户，请先导入 CSV' });
    loadGlobalConfig();
    const results = await manager.startAllNow();
    res.json({ success: true, results });
});

app.post('/api/start/:userId', async (req, res) => {
    try {
        loadGlobalConfig();
        if (!manager.globalConfig.targetTime) return res.status(400).json({ error: '请先设置目标时间' });
        const result = await manager.startOne(req.params.userId);
        res.json({ success: true, ...result });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/start-now/:userId', async (req, res) => {
    try {
        loadGlobalConfig();
        const result = await manager.startOneNow(req.params.userId);
        res.json({ success: true, ...result });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.post('/api/stop-all', async (req, res) => {
    const results = await manager.stopAll();
    res.json({ success: true, results });
});

app.post('/api/stop/:userId', async (req, res) => {
    try {
        const result = await manager.stopOne(req.params.userId);
        res.json({ success: true, ...result });
    } catch (e) {
        res.status(400).json({ error: e.message });
    }
});

app.get('/api/status', (req, res) => {
    res.json({ accounts: manager.getAccountList(), anyRunning: manager.isAnyRunning() });
});

app.get('/api/status/:userId', (req, res) => {
    res.json(manager.getStatus(req.params.userId));
});

app.get('/api/recordings', (req, res) => {
    const recDir = path.join(__dirname, 'recordings');
    try {
        if (!fs.existsSync(recDir)) return res.json([]);
        const files = fs.readdirSync(recDir).filter(f => f.endsWith('.mp4')).sort().reverse();
        res.json(files);
    } catch (e) {
        res.json([]);
    }
});

app.get('/api/audits', (req, res) => {
    const auditDir = path.join(__dirname, 'audits');
    try {
        if (!fs.existsSync(auditDir)) return res.json([]);
        const files = fs.readdirSync(auditDir)
            .filter(f => f.endsWith('.json'))
            .map(file => {
                const fullPath = path.join(auditDir, file);
                const stat = fs.statSync(fullPath);
                return {
                    file,
                    url: `/audits/${file}`,
                    size: stat.size,
                    modifiedAt: stat.mtime.toISOString(),
                };
            })
            .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt));
        res.json(files);
    } catch (e) {
        res.json([]);
    }
});

// ─── Single-account compatible routes (used by the frontend) ───
// The frontend calls /api/start, /api/start-now, /api/stop
// These mirror the single-account form into accounts.json before starting.

function ensureAccountFromConfig() {
    const config = loadGlobalConfig();
    saveAccounts([accountFromConfig(config)]);
}

app.post('/api/start', async (req, res) => {
    try {
        loadGlobalConfig();
        if (!manager.globalConfig.targetTime) return res.status(400).json({ error: '请先设置目标时间' });
        ensureAccountFromConfig();
        if (manager.accounts.length === 0) return res.status(400).json({ error: '没有账户信息，请先填写配置' });
        if (manager.isAnyRunning()) return res.status(400).json({ error: '已有任务在运行中' });
        const results = await manager.startAll();
        res.json({ success: true, results });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/start-now', async (req, res) => {
    try {
        loadGlobalConfig();
        ensureAccountFromConfig();
        if (manager.accounts.length === 0) return res.status(400).json({ error: '没有账户信息，请先填写配置' });
        if (manager.isAnyRunning()) return res.status(400).json({ error: '已有任务在运行中' });
        const results = await manager.startAllNow();
        res.json({ success: true, results });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

app.post('/api/stop', async (req, res) => {
    try {
        const results = await manager.stopAll();
        res.json({ success: true, results });
    } catch (e) {
        res.status(500).json({ error: e.message });
    }
});

wss.on('connection', (ws) => {
    ws.send(JSON.stringify({
        type: 'accounts_updated',
        data: manager.getAccountList(),
        ts: Date.now()
    }));
});

server.listen(PORT, HOST, () => {
    console.log(`\n  TOPIK Bot 多账户控制面板已启动`);
    console.log(`  打开浏览器访问: http://${HOST}:${PORT}`);
    console.log(`  已加载 ${manager.accounts.length} 个账户\n`);
});

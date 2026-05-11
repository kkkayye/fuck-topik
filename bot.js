const { connect } = require('puppeteer-real-browser');
const { PuppeteerScreenRecorder } = require('puppeteer-screen-recorder');
const EventEmitter = require('events');
const path = require('path');
const fs = require('fs');
const { TriggerAudit, writeAuditFile } = require('./audit');

// Korean region approximate coordinates for address-based geocoding
const REGION_COORDS = [
    { keywords: ['서울'], lat: 37.5665, lng: 126.9780 },
    { keywords: ['부산'], lat: 35.1796, lng: 129.0756 },
    { keywords: ['대구'], lat: 35.8714, lng: 128.6014 },
    { keywords: ['인천'], lat: 37.4563, lng: 126.7052 },
    { keywords: ['광주'], lat: 35.1595, lng: 126.8526 },
    { keywords: ['대전'], lat: 36.3504, lng: 127.3845 },
    { keywords: ['울산'], lat: 35.5384, lng: 129.3114 },
    { keywords: ['세종'], lat: 36.4800, lng: 127.2550 },
    { keywords: ['경기', '수원', '성남', '고양', '용인', '안양', '안산'], lat: 37.4138, lng: 127.5183 },
    { keywords: ['강원', '춘천', '원주', '강릉'], lat: 37.8228, lng: 128.1555 },
    { keywords: ['충북', '충청북', '청주', '충주'], lat: 36.6357, lng: 127.4917 },
    { keywords: ['충남', '충청남', '천안', '아산'], lat: 36.6588, lng: 126.6728 },
    { keywords: ['전북', '전라북', '전주', '익산', '군산'], lat: 35.8203, lng: 127.1089 },
    { keywords: ['전남', '전라남', '목포', '순천', '여수'], lat: 34.8161, lng: 126.4629 },
    { keywords: ['경북', '경상북', '포항', '구미', '경주'], lat: 36.4919, lng: 128.8889 },
    { keywords: ['경남', '경상남', '창원', '진주', '김해'], lat: 35.4606, lng: 128.2132 },
    { keywords: ['제주'], lat: 33.4996, lng: 126.5312 },
];

function geocodeByKeyword(text) {
    if (!text) return null;
    for (const region of REGION_COORDS) {
        for (const kw of region.keywords) {
            if (text.includes(kw)) return { lat: region.lat, lng: region.lng };
        }
    }
    return null;
}

function haversineDistance(lat1, lng1, lat2, lng2) {
    const R = 6371; // km
    const toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1);
    const dLng = toRad(lng2 - lng1);
    const a = Math.sin(dLat / 2) ** 2 +
              Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
    return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}
class TopikBot extends EventEmitter {
    constructor(accountId = 'default') {
        super();
        this.accountId = accountId;
        this.browser = null;
        this.page = null;
        this.status = 'idle';
        this.running = false;
        this.timer = null;
        this.step = 0;
        this.totalSteps = 4;
        this.queueStartTime = null;
        this.queueRank = null;
        this.queueRankHistory = [];
        this.queueReport = null;
        this.recorder = null;
        this.recordingFile = null;
        this.liveViewInterval = null;
        this.sleepResolve = null;
        this.dialogHandlerInstalled = false;
        this.lastDialogMessage = '';
        this.lastDialogAt = 0;
        this.serverOffset = 0;
        this.nfServerUrl = null;
        this.audit = null;
        this.auditFile = null;
        this.auditFinalized = false;
        this.auditDir = path.join(__dirname, 'audits');
    }

    log(msg) {
        const ts = new Date().toLocaleTimeString('ko-KR', { hour12: false });
        const line = `[${ts}] [${this.accountId}] ${msg}`;
        console.log(line);
        this.emit('log', line);
    }

    reqLog(msg) {
        const ts = new Date().toLocaleTimeString('ko-KR', { hour12: false });
        const line = `[${ts}] [${this.accountId}] ${msg}`;
        console.log(line);
        this.emit('req_log', line);
    }

    setStatus(status, detail = '') {
        this.status = status;
        this.emit('status', { accountId: this.accountId, status, detail, step: this.step, totalSteps: this.totalSteps });
    }
    async start(config) {
        if (this.running) {
            this.log('Bot already running');
            return;
        }
        this.running = true;
        this.step = 0;
        this.queueReport = null;
        this.config = config; // Store config for session checks during wait
        this.audit = new TriggerAudit({ accountId: this.accountId });
        this.auditFile = null;
        this.auditFinalized = false;
        this.audit.start(config);

        const hasLogin = !!(config.userId && config.userPwd);
        // New flow: 1.启动 → 2.预登录 → 3.安全验证 → 4.倒计时 → 5.排队 → 6.选考试 → 7.选考场
        this.totalSteps = hasLogin ? 7 : 4;

        try {
            // Step 1: Launch browser
            this.step = 1;
            this.setStatus('launching', '启动真实浏览器待命...');
            await this._launchBrowser();

            if (!this.running) return;

            // Step 2: Pre-login (if credentials provided)
            if (hasLogin) {
                this.step = 2;
                this.setStatus('logging_in', '提前登录 TOPIK 账号 (节省排队后时间)...');
                await this._preLogin(config);
                if (!this.running) return;
            }

            // Step 3 (or 2 if no login): Turnstile (Navigate to CDN page)
            this.step = hasLogin ? 3 : 2;
            this.setStatus('turnstile', '打开 CDN 页面并通过 Cloudflare 验证...');
            await this._navigateAndPassTurnstile();

            if (!this.running) return;

            // Sniff NetFUNNEL config + prewarm connections
            await this._sniffAndPrewarm();

            // Step 4 (or 3): Wait for target time
            this.step = hasLogin ? 4 : 3;
            this.setStatus('waiting', `等待目标时间: ${config.targetTime}`);
            await this._waitForTime(config.targetTime, config.earlyMs || 0);

            if (!this.running) return;

            // Step 5 (or 4): WebGate queue
            this.step = hasLogin ? 5 : 4;
            this.setStatus('queuing', '进入 WebGate 排队...');
            await this._clickRegistrationButton();

            if (!this.running) return;

            // After queue: if logged in, we should land on main.do directly (skip login!)
            if (hasLogin) {
                // Check if we landed on login.do (session expired) or main.do
                await this._sleep(2000);
                const postQueueUrl = this.page.url();
                this.log(`排队后页面: ${postQueueUrl}`);

                if (postQueueUrl.includes('login.do')) {
                    // Session expired during wait, need to re-login quickly
                    this.log('⚠️ 排队后 session 已过期，快速重新登录...');
                    await this._doLogin(config);
                } else {
                    this.log('✅ 预登录有效！已直接跳过登录页，节省时间！');
                }

                if (!this.running) return;

                // Step 6: Select exam
                this.step = 6;
                this.setStatus('selecting', '选择考试并填写基本信息...');
                await this._selectExam(config);

                if (!this.running) return;

                // Step 7: Select center
                this.step = 7;
                this.setStatus('selecting', '查询考场剩余座位...');
                const seatLocked = await this._selectCenter(config);

                if (!this.running) return;
                if (!seatLocked) {
                    this._finalizeAudit('seat_not_locked');
                    return;
                }

                this.setStatus('success', '考位已锁定！请在浏览器中填写详细信息并支付。');
                this.log('全自动流程完成！考位已锁定，请在浏览器中完成剩余信息填写和支付。');
                this._finalizeAudit('seat_locked');
            } else {
                this.setStatus('success', '已到达登录页！请在浏览器中手动继续。');
                this.log('自动排队完成！浏览器已保持打开状态，快去登录吧！');
                this._finalizeAudit('queue_success_manual_login');
            }

        } catch (err) {
            if (this.running) {
                this.log(`错误: ${err.message}`);
                this.setStatus('error', err.message);
                this._finalizeAudit('error', { error: err.message });
            } else {
                this.log(`已停止 (忽略错误: ${err.message})`);
                this._finalizeAudit('stopped', { error: err.message });
            }
        } finally {
            this.running = false;
            this._stopLiveView();
            this._clearSleep();
            this._finalizeAudit(this.auditFinalized ? undefined : 'stopped');
        }
    }

    async stop() {
        this.log('正在停止 Bot...');
        this.running = false;
        this._stopLiveView();
        this._clearSleep();
        this._finalizeAudit('stopped');
        if (this.recorder) {
            try { await this.recorder.stop(); } catch(e) {}
            if (this.recordingFile) {
                this.emit('recording', { accountId: this.accountId, file: this.recordingFile });
            }
            this.recorder = null;
        }
        if (this.browser) {
            try { await this.browser.close(); } catch (e) { }
            this.browser = null;
            this.page = null;
        }
        // Wait a moment then check again — browser might have been created during connect()
        await new Promise(r => setTimeout(r, 1000));
        if (this.browser) {
            try { await this.browser.close(); } catch (e) { }
            this.browser = null;
            this.page = null;
        }
        this.setStatus('idle', '已停止');
    }

    _finalizeAudit(status, extra = {}) {
        if (!this.audit || this.auditFinalized || !status) return;
        try {
            this.audit.finish({
                status,
                finalUrl: this.page ? this.page.url() : '',
                report: this.queueReport || null,
                ...extra,
            });
            this.auditFile = writeAuditFile(this.audit.toJSON(), this.auditDir);
            this.auditFinalized = true;
            this.log(`审计报告已保存: ${this.auditFile}`);
            this.emit('audit', { accountId: this.accountId, file: path.basename(this.auditFile), path: this.auditFile });
        } catch (e) {
            this.log(`审计报告保存失败: ${e.message}`);
        }
    }

    async _saveAuditScreenshot(label) {
        if (!this.audit || !this.page) return null;
        try {
            const screenshotDir = path.join(this.auditDir, 'screenshots');
            fs.mkdirSync(screenshotDir, { recursive: true });
            const filename = `${this.audit.toJSON().runId}-${label}.jpg`;
            const file = path.join(screenshotDir, filename);
            await this.page.screenshot({ path: file, type: 'jpeg', quality: 70, fullPage: false });
            this.audit.recordScreenshot(label, file);
            return file;
        } catch (e) {
            this.audit.event('screenshot_failed', { label, error: e.message });
            return null;
        }
    }

    async _collectBrowserTriggerInfo() {
        if (!this.page) return null;
        try {
            return await this.page.evaluate(() => ({
                channel: window.__triggerChannel || null,
                preClickTimestamp: window.__preClickTimestamp || null,
                normalClickTimestamp: window.__normalClickTimestamp || null,
                preClickPerfNow: window.__preClickPerfNow || null,
                normalClickPerfNow: window.__normalClickPerfNow || null,
                preFired: window.__preClickFired === true,
                normalFired: window.__normalClickFired === true,
                triggerFired: window.__triggerFired === true,
                triggerError: window.__triggerError || null,
                timerPlan: window.__auditTimerPlan || null,
                url: location.href,
                observedAt: Date.now(),
                observedPerfNow: performance.now(),
            }));
        } catch (e) {
            return { error: e.message, observedAt: Date.now() };
        }
    }

    _clearSleep() {
        if (this.timer) {
            clearTimeout(this.timer);
            this.timer = null;
        }
        if (this.sleepResolve) {
            const resolve = this.sleepResolve;
            this.sleepResolve = null;
            resolve();
        }
    }

    // ─── Optimization 1: Multi-sample time sync with IQR outlier filtering ───
    async _syncServerTime() {
        const axios = require('axios');
        const SAMPLES = 10;
        const results = [];

        // Sync against devy.kr (NetFUNNEL server that controls queue gate)
        const syncUrl = this.nfServerUrl || 'https://dist.devy.kr/jquery/jquery-3.7.1.min.js';
        this.log(`正在与 NetFUNNEL 服务器对时 (${SAMPLES} 次采样, IQR异常值过滤)...`);
        this.log(`  对时目标: ${new URL(syncUrl).hostname}`);

        for (let i = 0; i < SAMPLES; i++) {
            try {
                const t1 = Date.now();
                const res = await axios.head(syncUrl, { timeout: 5000 });
                const t2 = Date.now();
                const rtt = t2 - t1;
                const serverTime = new Date(res.headers.date).getTime();
                const offset = ((t1 + t2) / 2) - serverTime;
                results.push({ rtt, offset, serverTime });
                this.log(`  采样 ${i + 1}: RTT=${rtt}ms, offset=${offset.toFixed(0)}ms`);
            } catch (e) {
                this.log(`  采样 ${i + 1}: 失败 (${e.message})`);
            }
        }

        if (results.length === 0) {
            this.log('对时全部失败，使用本地时间');
            this.serverOffset = 0;
            if (this.audit) {
                this.audit.setTimeSync({
                    syncUrl,
                    samples: [],
                    filteredSamples: [],
                    selected: null,
                    serverOffset: this.serverOffset,
                    error: 'all_samples_failed',
                });
            }
            return;
        }

        // IQR-based outlier filtering on RTT values
        const sorted = [...results].sort((a, b) => a.rtt - b.rtt);
        const q1Idx = Math.floor(sorted.length * 0.25);
        const q3Idx = Math.floor(sorted.length * 0.75);
        const q1 = sorted[q1Idx].rtt;
        const q3 = sorted[q3Idx].rtt;
        const iqr = q3 - q1;
        const upperBound = q3 + 1.5 * iqr;

        const filtered = results.filter(r => r.rtt <= upperBound);
        const removed = results.length - filtered.length;
        if (removed > 0) {
            this.log(`  IQR过滤: 移除 ${removed} 个异常值 (RTT上限=${upperBound.toFixed(0)}ms)`);
        }

        const pool = filtered.length > 0 ? filtered : results;
        const best = pool.reduce((a, b) => a.rtt < b.rtt ? a : b);
        this.serverOffset = best.offset;
        if (this.audit) {
            this.audit.setTimeSync({
                syncUrl,
                samples: results,
                filteredSamples: pool,
                removedSamples: removed,
                selected: best,
                serverOffset: this.serverOffset,
            });
        }
        this.log(`对时完成: 最佳 RTT=${best.rtt}ms, 本地比服务器 ${best.offset > 0 ? '快' : '慢'} ${Math.abs(best.offset).toFixed(0)}ms (有效采样: ${pool.length}/${results.length})`);
    }

    // ─── Optimization 3: NetFUNNEL config sniffing + connection prewarm ───

    async _sniffAndPrewarm() {
        this.log('嗅探 NetFUNNEL 配置并预热连接...');

        // Extract NetFUNNEL server URL from page JS
        try {
            this.nfServerUrl = await this.page.evaluate(() => {
                // Common patterns for NF server URL in page scripts
                const scripts = Array.from(document.querySelectorAll('script'));
                for (const s of scripts) {
                    const src = s.src || '';
                    const text = s.textContent || '';
                    // Look for NetFunnel server URL patterns
                    const urlMatch = text.match(/(?:nfServer|ts_url|NetFunnel[._]?(?:url|server))\s*[:=]\s*['"]([^'"]+)['"]/i)
                        || text.match(/(https?:\/\/[^'"]*(?:devy\.kr|netfunnel)[^'"]*)/i)
                        || src.match(/(https?:\/\/[^'"]*(?:devy\.kr|netfunnel)[^'"]*)/i);
                    if (urlMatch) return urlMatch[1];
                }
                // Check global variables
                if (typeof nfServer !== 'undefined') return nfServer;
                if (window.$WG && window.$WG.nfServer) return window.$WG.nfServer;
                return null;
            });

            if (this.nfServerUrl) {
                this.log(`  发现 NetFUNNEL 服务器: ${this.nfServerUrl}`);
            } else {
                this.log('  未找到 NetFUNNEL 服务器地址 (将在触发时自动发现)');
            }
        } catch (e) {
            this.log(`  嗅探失败: ${e.message}`);
        }

        // Prewarm TCP+TLS connections
        await this._prewarmConnections();
    }
    async _prewarmConnections() {
        const axios = require('axios');
        const targets = [
            'https://cdn.topik.go.kr/register.html',
            'https://register.topik.go.kr/',
        ];
        if (this.nfServerUrl) {
            targets.push(this.nfServerUrl);
        }

        this.log('  预热 TCP+TLS 连接...');
        const warmups = targets.map(async (url) => {
            let hostname = url;
            try {
                hostname = new URL(url).hostname;
                await axios.head(url, { timeout: 5000, maxRedirects: 0, validateStatus: () => true });
                this.log(`    预热成功: ${hostname}`);
            } catch (e) {
                this.log(`    预热跳过: ${hostname} (${e.code || e.message})`);
            }
        });
        await Promise.allSettled(warmups);
    }

    // ─── Optimization 4: Browser-side dual precision timer ───

    async _injectPrecisionTimer(targetMs, preClickMs = 0) {
        const serverNow = Date.now() - this.serverOffset;
        const normalRemaining = targetMs - serverNow;
        const preClickRemaining = preClickMs > 0 ? (targetMs - preClickMs) - serverNow : -1;
        const injectedAt = Date.now();
        const timingPlan = {
            targetMs,
            preClickMs,
            plannedPreClickMs: preClickMs > 0 ? targetMs - preClickMs : null,
            plannedNormalMs: targetMs,
            injectedAt,
            serverOffset: this.serverOffset,
            normalRemaining,
            preClickRemaining,
        };

        if (normalRemaining <= 0) {
            this.log('目标时间已过，跳过定时器注入，直接触发');
            if (this.audit) {
                this.audit.event('timer_injection_skipped', timingPlan);
            }
            return;
        }

        if (preClickMs > 0) {
            this.log(`注入双触发定时器:`);
            this.log(`  ⚡ 预点击: ${Math.max(0, preClickRemaining)}ms 后 (提前 ${preClickMs}ms)`);
            this.log(`  🎯 正常点击: ${normalRemaining}ms 后 (精准时间)`);
        } else {
            this.log(`注入单次定时器: ${normalRemaining}ms 后触发`);
        }

        await this.page.evaluate((normalMs, preMs, hasPreClick, browserPlan) => {
            window.__auditTimerPlan = {
                ...browserPlan,
                browserInjectedDateNow: Date.now(),
                browserInjectedPerfNow: performance.now(),
            };
            window.__preClickFired = false;
            window.__normalClickFired = false;
            window.__preClickTimestamp = null;
            window.__normalClickTimestamp = null;
            window.__preClickPerfNow = null;
            window.__normalClickPerfNow = null;
            window.__triggerFired = false;
            window.__triggerChannel = null; // 'pre' or 'normal'
            window.__triggerError = null;

            function fireTrigger(channel) {
                try {
                    if (typeof startWebGate === 'function') {
                        startWebGate(823);
                        if (channel === 'pre') {
                            window.__preClickFired = true;
                            window.__preClickTimestamp = Date.now();
                            window.__preClickPerfNow = performance.now();
                        } else {
                            window.__normalClickFired = true;
                            window.__normalClickTimestamp = Date.now();
                            window.__normalClickPerfNow = performance.now();
                        }
                        if (!window.__triggerFired) {
                            window.__triggerFired = true;
                            window.__triggerChannel = channel;
                        }
                    }
                } catch (e) {
                    window.__triggerError = e.message;
                }
            }

            function busyWaitAndFire(msUntil, channel) {
                if (msUntil <= 0) {
                    fireTrigger(channel);
                    return;
                }
                const coarseWait = Math.max(0, msUntil - 50);
                const targetTime = performance.now() + msUntil;
                setTimeout(() => {
                    // Busy-wait final ~50ms
                    while (performance.now() < targetTime) { /* spin */ }
                    fireTrigger(channel);
                }, coarseWait);
            }

            // Schedule pre-click (if enabled and still in the future)
            if (hasPreClick && preMs > 0) {
                busyWaitAndFire(preMs, 'pre');
            } else if (hasPreClick && preMs <= 0) {
                // Pre-click time already passed, fire immediately
                fireTrigger('pre');
            }

            // Schedule normal click
            busyWaitAndFire(normalMs, 'normal');

        }, normalRemaining, preClickRemaining, preClickMs > 0, timingPlan);

        if (this.audit) {
            this.audit.setTimingPlan(timingPlan);
        }
        this.log('  浏览器双触发定时器已注入');
    }

    // ─── Main wait loop (rewritten) ───
    async _waitForTime(targetTimeStr, earlyMs = 0) {
        const targetMs = new Date(targetTimeStr).getTime();
        const preClickMs = Math.max(0, Number(earlyMs) || 0);
        this.log(`目标时间: ${new Date(targetMs).toLocaleString('ko-KR')}`);
        if (preClickMs > 0) {
            const preClickAt = targetMs - preClickMs;
            this.log(`提前量: ${preClickMs}ms → 预点击时间: ${new Date(preClickAt).toLocaleString('ko-KR')}.${preClickAt % 1000}ms`);
        }

        // Optimization 1: Multi-sample time sync
        await this._syncServerTime();

        let sessionCheckedAt10m = false;
        let refreshedAt60s = false;
        let checkedAt15s = false;
        let prewarmedAt5s = false;
        let timerInjectedAt3s = false;

        // Wait loop
        while (this.running) {
            const serverNow = Date.now() - this.serverOffset;
            const remaining = targetMs - serverNow;

            // ── T-10min: Check login session is still valid ──
            if (!sessionCheckedAt10m && remaining <= 600000 && remaining > 590000) {
                const hasLogin = !!(this.config && this.config.userId && this.config.userPwd);
                if (hasLogin) {
                    this.log('T-10min: 🔐 检查登录状态是否有效...');
                    this.setStatus('waiting', 'T-10min 检查登录状态...');
                    try {
                        // Save current CDN page URL
                        const savedUrl = this.page.url();

                        // Navigate to register.topik.go.kr to check session
                        await this.page.goto('https://register.topik.go.kr/main.do', {
                            waitUntil: 'domcontentloaded', timeout: 15000
                        });
                        await this._sleep(2000);
                        const checkUrl = this.page.url();

                        if (checkUrl.includes('main.do')) {
                            this.log('  ✅ 登录 Session 有效！');
                            // Extend session by calling the session extension API
                            try {
                                await this.page.evaluate(() => {
                                    if (typeof sessionExtension === 'function') sessionExtension();
                                });
                                this.log('  已延长 Session 有效期');
                            } catch (e) { /* ignore */ }
                        } else if (checkUrl.includes('login.do')) {
                            this.log('  ⚠️ Session 已过期，重新登录...');
                            await this._doLogin(this.config);
                            this.log('  ✅ 重新登录成功');
                        }

                        // Navigate back to CDN page
                        this.log('  返回 CDN 排队页面...');
                        await this.page.goto('https://cdn.topik.go.kr/register.html', {
                            waitUntil: 'domcontentloaded', timeout: 20000
                        });
                        await this._sleep(3000);

                        // Re-verify Turnstile
                        let tokenReady = false;
                        for (let i = 0; i < 30 && this.running; i++) {
                            tokenReady = await this.page.evaluate(() => {
                                try { return !!(window.$WG && window.$WG.mdsTurnstileToken); } catch(e) { return false; }
                            });
                            if (tokenReady) break;
                            await this._sleep(1000);
                        }
                        this.log(tokenReady ? '  Turnstile Token 已就绪' : '  Turnstile 未检测到 (继续)');

                    } catch (e) {
                        this.log(`  Session 检查出错: ${e.message}`);
                    }
                }
                sessionCheckedAt10m = true;
                continue;
            }

            // ── T-60s: Safe page refresh (plenty of time for Turnstile) ──
            if (!refreshedAt60s && remaining <= 60000 && remaining > 55000) {
                this.log('T-60s: 安全刷新页面，留足 Turnstile 验证时间...');
                this.setStatus('waiting', 'T-60s 安全刷新...');

                try {
                    await this.page.goto('https://cdn.topik.go.kr/register.html', {
                        waitUntil: 'domcontentloaded', timeout: 20000
                    });
                } catch (e) {
                    this.log(`  刷新超时 (继续): ${e.message}`);
                }

                await this._sleep(3000);

                // Wait for Turnstile (up to 40s, plenty of buffer)
                try {
                    this.log('  重新检测 Turnstile...');
                    let tokenReady = false;
                    for (let i = 0; i < 40 && this.running; i++) {
                        tokenReady = await this.page.evaluate(() => {
                            try { return !!(window.$WG && window.$WG.mdsTurnstileToken); } catch(e) { return false; }
                        });
                        if (tokenReady) {
                            this.log('  Turnstile Token 已就绪');
                            break;
                        }
                        await this._sleep(1000);
                    }
                    if (!tokenReady) {
                        this.log('  Turnstile 未检测到 (可能免验证通道，继续)');
                    }
                } catch(e) {
                    this.log(`  Turnstile 检测出错: ${e.message}`);
                }

                // Re-sniff after refresh
                await this._sniffAndPrewarm();
                refreshedAt60s = true;
                continue;
            }
            // ── T-15s: Lightweight function existence check (NO reload) ──
            if (!checkedAt15s && remaining <= 15000 && remaining > 12000) {
                this.log('T-15s: 轻量检查 startWebGate 函数存在性...');
                try {
                    const fnExists = await this.page.evaluate(() => typeof startWebGate === 'function');
                    this.log(`  startWebGate 存在: ${fnExists}`);
                    if (!fnExists) {
                        this.log('  函数不存在，但不刷新 (太危险)，将依赖备份触发');
                    }
                } catch (e) {
                    this.log(`  检查失败: ${e.message}`);
                }
                checkedAt15s = true;
            }

            // ── T-5s: Re-prewarm connections to keep them alive ──
            if (!prewarmedAt5s && remaining <= 5000 && remaining > 4000) {
                this.log('T-5s: 再次预热连接，保持 TCP+TLS 活跃...');
                // Fire-and-forget, don't await to avoid blocking
                this._prewarmConnections().catch(() => {});
                prewarmedAt5s = true;
            }

            // ── T-(earlyMs+3)s or T-3s: Inject browser-side precision timer (CORE) ──
            const injectAt = Math.max(3000, preClickMs + 3000);
            if (!timerInjectedAt3s && remaining <= injectAt && remaining > (injectAt - 1000)) {
                await this._injectPrecisionTimer(targetMs, preClickMs);
                timerInjectedAt3s = true;

                // Start recording
                if (!this.recorder) {
                    this._startRecording();
                }
            }

            // ── T+0: Time's up, return to trigger flow ──
            if (remaining <= 0) {
                this.log('时间到！进入触发流程...');
                return;
            }

            // ── Sleep scheduling ──
            if (remaining > 60000) {
                const mins = Math.floor(remaining / 60000);
                const secs = Math.floor((remaining % 60000) / 1000);
                if (remaining % 10000 < 1000) {
                    this.log(`还剩 ${mins}分${secs}秒...`);
                }
                this.setStatus('waiting', `还剩 ${mins}分${secs}秒`);
                await this._sleep(Math.min(remaining - 5000, 1000));
            } else if (remaining > 10000) {
                const secs = Math.floor(remaining / 1000);
                if (remaining % 1000 < 500) {
                    this.log(`倒计时 ${secs}秒...`);
                }
                this.setStatus('waiting', `倒计时 ${secs}秒`);
                await this._sleep(500);
            } else if (remaining > 100) {
                // Last 10s: high-frequency polling
                this.setStatus('waiting', `倒计时 ${(remaining / 1000).toFixed(1)}秒`);
                await this._sleep(50);
            } else {
                // Final 100ms: let the browser timer handle it, just spin
                await this._sleep(5);
            }
        }
    }

    // ─── Browser launch ───
    async _launchBrowser() {
        this.log('启动 puppeteer-real-browser (turnstile: true)...');
        const { browser, page } = await connect({
            headless: false,
            turnstile: true,
            connectOption: {},
            disableXvfb: process.env.USE_XVFB === '1' ? false : true,
            args: ['--no-sandbox', '--disable-setuid-sandbox', '--ignore-certificate-errors', '--window-size=1280,900']
        });

        // Check if we were stopped during the slow connect() call
        if (!this.running) {
            this.log('启动期间被停止，关闭浏览器...');
            try { await browser.close(); } catch(e) {}
            throw new Error('Bot 已停止');
        }

        this.browser = browser;
        this.page = page;

        // Monitor navigation
        page.on('framenavigated', frame => {
            if (frame === page.mainFrame()) {
                this.log(`页面跳转: ${frame.url()}`);
            }
        });

        // Intercept NetFUNNEL ACK and log network activity
        page.on('response', async (response) => {
            try {
                const url = response.url();

                if (url.includes('login.do')) {
                    if (this.audit) {
                        this.audit.recordNetwork({ url, status: response.status(), kind: 'login_redirect' });
                    }
                    this.reqLog(`[最终网关] 成功捕获登录页重定向:|${url}`);
                }

                if (url.includes('devy.kr') || url.includes('NetFunnel') || url.includes('ts.wseq')) {
                    if (response.status() === 200) {
                        const text = await response.text();
                        if (this.audit) {
                            this.audit.recordNetwork({ url, status: response.status(), kind: 'queue_response', preview: text });
                        }
                        this.reqLog(`[网络监控] 捕获到排队请求: ${url.split('?')[0]}...|URL:\n${url}\n\nPayload:\n${text}`);

                        if (text.includes('NetFunnel') && (text.includes('key=') || text.includes('WG_TOKEN') || text.includes('sid='))) {
                            this.reqLog(`[极限优化] 拦截到底层排队放行指令 (ACK)!`);
                            this.log('   底层放行指令已获取，正在直接跳入登录页！');
                        }
                    } else {
                        if (this.audit) {
                            this.audit.recordNetwork({ url, status: response.status(), kind: 'queue_response' });
                        }
                        this.reqLog(`[网络监控] 捕获到排队请求: ${url.split('?')[0]}... (状态: ${response.status()})|URL:\n${url}`);
                    }
                }
            } catch (e) {
                // Ignore errors from destroyed contexts
            }
        });

        const recDir = path.join(__dirname, 'recordings');
        if (!fs.existsSync(recDir)) {
            fs.mkdirSync(recDir);
        }

        this.log('浏览器已启动，底层拦截器已装备');
    }
    async _startRecording() {
        if (!this.page || this.recorder) return;
        this.log('距离抢票数秒，开始自动录屏...');
        try {
            this.recorder = new PuppeteerScreenRecorder(this.page, {
                followNewTab: false,
                fps: 15,
                videoFrame: { width: 1280, height: 900 }
            });
            const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
            const filename = `queue_${timestamp}.mp4`;
            const savePath = path.join(__dirname, 'recordings', filename);
            await this.recorder.start(savePath);
            this.recordingFile = filename;
            this.log(`   录制中，保存到: ${savePath}`);
        } catch (e) {
            this.log(`录屏启动失败 (不影响抢票): ${e.message}`);
        }

        // Start live screenshot stream
        this._startLiveView();
    }

    _stopRecording() {
        if (this.recorder) {
            this.recorder.stop().catch(() => {});
            if (this.recordingFile) {
                this.emit('recording', { accountId: this.accountId, file: this.recordingFile });
                this.log(`录屏已保存: ${this.recordingFile}`);
            }
            this.recorder = null;
        }
    }

    _startLiveView() {
        if (this.liveViewInterval) return;
        this.liveViewInterval = setInterval(async () => {
            if (!this.page || !this.running) {
                this._stopLiveView();
                return;
            }
            try {
                const buf = await this.page.screenshot({ type: 'jpeg', quality: 50 });
                this.emit('screenshot', { accountId: this.accountId, data: buf.toString('base64') });
            } catch (e) { /* ignore */ }
        }, 2000);
    }

    _stopLiveView() {
        if (this.liveViewInterval) {
            clearInterval(this.liveViewInterval);
            this.liveViewInterval = null;
        }
    }
    // ─── Step 3: Navigate to CDN page and pass Turnstile ───
    async _navigateAndPassTurnstile() {
        this.log('导航到 CDN 排队页面...');
        try {
            await this.page.goto('https://cdn.topik.go.kr/register.html', {
                waitUntil: 'domcontentloaded',
                timeout: 30000
            });
        } catch (e) {
            this.log(`  页面加载超时 (${e.message})，尝试继续...`);
        }

        this.log(`  当前页面: ${this.page.url()}`);
        await this._sleep(3000);

        // Wait for Turnstile token
        this.log('等待 Turnstile 验证通过...');
        let tokenReady = false;
        for (let i = 0; i < 120 && this.running; i++) {
            tokenReady = await this.page.evaluate(() => {
                try { return !!(window.$WG && window.$WG.mdsTurnstileToken); } catch(e) { return false; }
            });
            if (tokenReady) {
                this.log(`  ✅ Turnstile Token 已获取！(${i}s)`);
                break;
            }
            if (i % 5 === 0) this.log(`   等待 Turnstile... (${i}s)`);
            await this._sleep(1000);
        }
        if (!tokenReady) {
            throw new Error('Turnstile 验证超时 (120s)。请检查网络或手动勾选验证框。');
        }
    }

    // ─── Dual trigger with Turnstile verification + NF prewarm ───
    async _clickRegistrationButton() {
        this.log('准备触发 NetFUNNEL 排队...');
        this.queueStartTime = Date.now();
        if (this.audit) {
            this.audit.event('trigger_flow_started', {
                url: this.page ? this.page.url() : '',
                queueStartTime: this.queueStartTime,
            });
        }

        // Verify Turnstile token exists before triggering
        let hasToken = false;
        try {
            hasToken = await this.page.evaluate(() => {
                return !!(window.$WG && window.$WG.mdsTurnstileToken);
            });
        } catch(e) {}

        if (!hasToken) {
            this.log('⚠️ Turnstile Token 不存在，等待验证完成...');
            for (let i = 0; i < 30 && this.running; i++) {
                hasToken = await this.page.evaluate(() => {
                    try { return !!(window.$WG && window.$WG.mdsTurnstileToken); } catch(e) { return false; }
                });
                if (hasToken) break;
                await this._sleep(1000);
            }
        }
        this.log(hasToken ? '✅ Turnstile Token 已确认' : '⚠️ 无 Token，仍尝试触发');
        if (this.audit) {
            this.audit.event('turnstile_checked_before_trigger', {
                hasToken,
                url: this.page ? this.page.url() : '',
            });
        }

        // Check if browser timer already fired (pre-click or normal)
        let alreadyFired = false;
        try {
            alreadyFired = await this.page.evaluate(() => window.__triggerFired === true);
        } catch(e) {}

        if (alreadyFired) {
            const channel = await this.page.evaluate(() => window.__triggerChannel).catch(() => 'unknown');
            this.log(`✅ 浏览器定时器已触发 (${channel === 'pre' ? '⚡ 预点击通道' : '🎯 正常点击通道'})`);
            if (this.audit) {
                const browserTrigger = await this._collectBrowserTriggerInfo();
                this.audit.recordBrowserTrigger(browserTrigger || { triggerFired: true, channel });
                this.audit.recordNodeFallback({
                    skipped: true,
                    attemptedAt: Date.now(),
                    reason: 'browser_timer_already_fired',
                });
            }
        } else {
            this.log('浏览器定时器未触发，Node.js 备份触发...');
            const fallback = {
                skipped: false,
                attemptedAt: Date.now(),
                urlBefore: this.page ? this.page.url() : '',
            };
            try {
                await this.page.evaluate(() => {
                    if (typeof startWebGate === 'function') startWebGate(823);
                });
                fallback.completedAt = Date.now();
                fallback.success = true;
                fallback.urlAfter = this.page ? this.page.url() : '';
                this.log('  Node.js 备份触发完成');
            } catch (e) {
                fallback.completedAt = Date.now();
                fallback.success = false;
                fallback.error = e.message;
                this.log(`  触发失败: ${e.message}`);
            }
            if (this.audit) {
                this.audit.recordNodeFallback(fallback);
                const browserTrigger = await this._collectBrowserTriggerInfo();
                this.audit.recordBrowserTrigger(browserTrigger || {});
            }
        }
        await this._saveAuditScreenshot('after-trigger');

        // Wait for redirect to login.do (queue monitoring)
        this.log('等待 WebGate 排队系统响应 (最大 10 分钟)...');

        for (let i = 0; i < 6000 && this.running; i++) {
            const url = this.page.url();
            if (url.includes('login.do') || url.includes('register.topik.go.kr')) {
                if (url.includes('login.do')) {
                    // Detect which trigger channel succeeded
                    let triggerInfo = '';
                    try {
                        const info = await this.page.evaluate(() => ({
                            channel: window.__triggerChannel,
                            preTs: window.__preClickTimestamp,
                            normalTs: window.__normalClickTimestamp,
                            preFired: window.__preClickFired,
                            normalFired: window.__normalClickFired
                        }));
                        if (info.channel === 'pre') {
                            triggerInfo = ' (⚡ 预点击成功!)';
                        } else if (info.channel === 'normal') {
                            triggerInfo = ' (🎯 正常点击成功)';
                        }
                        if (info.preFired && info.normalFired) {
                            const gap = info.normalTs - info.preTs;
                            this.log(`  触发分析: 预点击 @${new Date(info.preTs).toLocaleTimeString()}, 正常 @${new Date(info.normalTs).toLocaleTimeString()}, 间隔 ${gap}ms`);
                        }
                    } catch(e) {}
                    this.log(`排队成功！到达登录页${triggerInfo}: ${url}`);
                    if (this.audit) {
                        this.audit.event('queue_success', { url, page: 'login' });
                    }
                    await this._saveAuditScreenshot('queue-success');
                    this._emitReport();
                    this._stopRecording();
                    return;
                }
                if (!url.includes('cdn.topik.go.kr')) {
                    this.log(`排队成功！到达最终页面: ${url}`);
                    if (this.audit) {
                        this.audit.event('queue_success', { url, page: 'final' });
                    }
                    await this._saveAuditScreenshot('queue-success');
                    this._emitReport();
                    this._stopRecording();
                    return;
                }
            }

            // Grab queue rank info
            if (i % 10 === 0) {
                try {
                    const rankInfo = await this.page.evaluate(() => {
                        const wgWrapper = document.getElementById('wg-ui-wrapper');
                        if (!wgWrapper || wgWrapper.style.display === 'none') return null;
                        const text = wgWrapper.innerText || '';
                        const rankMatch = text.match(/(대기\s*순서|순번|대기\s*인원|待機順番)[^\d]*(\d[\d,]*)/i);
                        const totalMatch = text.match(/(전체|총|대기자)[^\d]*(\d[\d,]*)/i);
                        return {
                            rank: rankMatch ? parseInt(rankMatch[2].replace(/,/g, '')) : null,
                            total: totalMatch ? parseInt(totalMatch[2].replace(/,/g, '')) : null,
                            rawText: text.substring(0, 300)
                        };
                    });
                    if (rankInfo && rankInfo.rank !== null) {
                        this.queueRank = rankInfo.rank;
                        this.queueRankHistory.push({ time: Date.now(), rank: rankInfo.rank, total: rankInfo.total });
                        if (i % 50 === 0) {
                            const totalStr = rankInfo.total ? ` / 总共 ${rankInfo.total}人` : '';
                            this.log(`当前排名: 第 ${rankInfo.rank} 位${totalStr}`);
                        }
                    }
                } catch (e) { /* ignore */ }
            }

            // Check for SweetAlert popups
            try {
                const alertInfo = await this.page.evaluate(() => {
                    const swal = document.querySelector('.swal2-popup');
                    if (swal && swal.offsetParent !== null) {
                        return { visible: true, html: swal.querySelector('.swal2-html-container')?.innerText || '' };
                    }
                    return { visible: false };
                });
                if (alertInfo.visible) {
                    this.log(`弹窗: "${alertInfo.html.substring(0, 100)}"`);
                    if (alertInfo.html.includes('매크로') || alertInfo.html.includes('식별')) {
                        this.log('   ⚠️ 反机器人检测触发！关闭弹窗，等待 Turnstile 刷新...');
                        await this.page.evaluate(() => { const b = document.querySelector('.swal2-confirm'); if (b) b.click(); });
                        
                        let tokenRefreshed = false;
                        await this.page.evaluate(() => {
                            try { if (window.$WG) window.$WG.mdsTurnstileToken = ''; } catch(e) {}
                        });
                        this.log('   等待 Turnstile 重新验证 (最大 30 秒)...');
                        for (let t = 0; t < 30 && this.running; t++) {
                            await this._sleep(1000);
                            tokenRefreshed = await this.page.evaluate(() => {
                                try { return !!(window.$WG && window.$WG.mdsTurnstileToken && window.$WG.mdsTurnstileToken.length > 10); } catch(e) { return false; }
                            });
                            if (tokenRefreshed) {
                                this.log(`   ✅ Turnstile Token 已刷新 (${t + 1}s)`);
                                break;
                            }
                            if (t % 5 === 4) this.log(`   等待 Turnstile... (${t + 1}s)`);
                        }
                        await this._sleep(2000);
                        this.log('   重新触发 startWebGate...');
                        await this.page.evaluate(() => startWebGate(823));
                    } else {
                        this.log('   非 Turnstile 弹窗: ' + alertInfo.html.substring(0, 200));
                        await this.page.evaluate(() => { const b = document.querySelector('.swal2-confirm'); if (b) b.click(); });
                        await this._sleep(3000);
                        await this.page.evaluate(() => startWebGate(823));
                    }
                }
            } catch (e) {
                const newUrl = this.page.url();
                if (newUrl.includes('login.do') || (newUrl.includes('register.topik.go.kr') && !newUrl.includes('cdn'))) {
                    this.log(`排队成功！到达最终页面: ${newUrl}`);
                    if (this.audit) {
                        this.audit.event('queue_success', { url: newUrl, page: 'final_after_context_change' });
                    }
                    await this._saveAuditScreenshot('queue-success');
                    this._emitReport();
                    this._stopRecording();
                    return;
                }
            }

            if (i % 50 === 0) this.log(`   排队等待中... (${(i/10).toFixed(1)}s)`);
            await this._sleep(100);
        }

        this._stopRecording();
        if (this.audit) {
            this.audit.event('queue_timeout', { url: this.page ? this.page.url() : '' });
            await this._saveAuditScreenshot('queue-timeout');
        }
        throw new Error('WebGate 排队超时 (10分钟)');
    }

    // ─── Step 2: Pre-Login (before queue, to save time) ───

    _installDialogHandler() {
        if (!this.page || this.dialogHandlerInstalled) return;
        this.dialogHandlerInstalled = true;
        this.page.on('dialog', async (dialog) => {
            const message = dialog.message();
            this.lastDialogMessage = message;
            this.lastDialogAt = Date.now();
            this.log(`  弹窗 [${dialog.type()}]: ${message.substring(0, 100)}`);
            try { await dialog.accept(); } catch (e) {}
        });
    }

    _consumeDialogSince(ts) {
        if (this.lastDialogAt >= ts && this.lastDialogMessage) {
            const message = this.lastDialogMessage;
            this.lastDialogMessage = '';
            this.lastDialogAt = 0;
            return message;
        }
        return null;
    }

    _isCredentialError(message) {
        return /아이디|패스워드|password|id/i.test(message || '');
    }

    async _submitLoginAndWait(maxSeconds = 15) {
        const submittedAt = Date.now();
        this.log('  点击登录...');
        await this.page.evaluate(() => {
            if (typeof login === 'function') {
                login();
                return;
            }
            const submit = document.querySelector('button[type="submit"], input[type="submit"], .login button, a[onclick*="login"]');
            if (submit) submit.click();
        });
        this.log('  已点击登录，等待响应...');

        for (let i = 0; i < maxSeconds && this.running; i++) {
            await this._sleep(1000);
            const dialogMessage = this._consumeDialogSince(submittedAt);
            if (dialogMessage) {
                return {
                    success: false,
                    error: dialogMessage,
                    credentialError: this._isCredentialError(dialogMessage),
                };
            }

            const url = this.page.url();
            if (url.includes('main.do')) {
                return { success: true };
            }

            try {
                const alertText = await this.page.evaluate(() => {
                    const swal = document.querySelector('.swal2-popup');
                    if (swal && swal.offsetParent !== null) return swal.innerText;
                    return null;
                });
                if (alertText) {
                    await this.page.evaluate(() => {
                        const b = document.querySelector('.swal2-confirm');
                        if (b) b.click();
                    });
                    return {
                        success: false,
                        error: alertText,
                        credentialError: /아이디|패스워드|password|id/i.test(alertText),
                    };
                }
            } catch (e) { /* ignore transient page changes */ }
        }

        return { success: false, timeout: true, error: `登录响应超时 (${maxSeconds}s)` };
    }

    async _preLogin(config, maxRetries = 3) {
        this.log('🔐 提前登录 register.topik.go.kr ...');
        this.log(`   (最多尝试 ${maxRetries} 次，排队前先登录，排队后直接进入选考页面)`);

        this._installDialogHandler();

        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            if (!this.running) return;

            this.log(`  ── 登录尝试 ${attempt}/${maxRetries} ──`);

            try {
                // Navigate to login page
                try {
                    await this.page.goto('https://register.topik.go.kr/login.do', {
                        waitUntil: 'domcontentloaded',
                        timeout: 30000
                    });
                } catch (e) {
                    this.log(`  登录页加载超时 (${e.message})，尝试继续...`);
                }

                this.log(`   当前页面: ${this.page.url()}`);

                // Check if already logged in
                if (this.page.url().includes('main.do')) {
                    this.log('  ✅ 已有有效登录 session，跳过登录');
                    return;
                }

                // Wait for login form
                await this._sleep(2000);
                try {
                    await this.page.waitForSelector('input[name="id"]', { timeout: 15000 });
                } catch (e) {
                    this.log('  等待登录表单加载...');
                    await this._sleep(3000);
                }

                // Check inputs exist
                const idInput = await this.page.$('input[name="id"]');
                const pwInput = await this.page.$('input[name="passwd"]');
                if (!idInput || !pwInput) {
                    this.log('  ⚠️ 登录页未找到输入框，重试...');
                    await this._sleep(2000);
                    continue;
                }

                // Type username slowly
                await this.page.click('input[name="id"]');
                await this._sleep(500);
                await this.page.evaluate(() => {
                    const el = document.querySelector('input[name="id"]');
                    if (el) el.value = '';
                });
                await this.page.type('input[name="id"]', config.userId, { delay: 50 });
                this.log('  已输入账号');

                await this._sleep(1000);

                // Type password slowly
                await this.page.click('input[name="passwd"]');
                await this._sleep(500);
                await this.page.evaluate(() => {
                    const el = document.querySelector('input[name="passwd"]');
                    if (el) el.value = '';
                });
                await this.page.type('input[name="passwd"]', config.userPwd, { delay: 50 });
                this.log('  已输入密码');

                // Wait before clicking login
                await this._sleep(1000);

                const result = await this._submitLoginAndWait(15);
                if (result.success) {
                    this.log(`  ✅ 预登录成功！(第 ${attempt} 次尝试) Session 已建立`);
                    this.log('  当前 Cookie 将在排队后自动生效');
                    return;
                }
                if (result.error) {
                    this.log(`  ⚠️ 登录错误: ${result.error.substring(0, 100)}`);
                }
                if (result.credentialError) {
                    throw new Error('TOPIK 登录失败: ID 或密码不正确。请手动确认账号密码，或清空账号密码改为排队后手动登录。');
                }

                // If not the last attempt, wait before retrying
                if (attempt < maxRetries) {
                    const retryDelay = attempt * 3000; // 3s, 6s
                    this.log(`  等待 ${retryDelay / 1000} 秒后重试...`);
                    await this._sleep(retryDelay);
                }

            } catch (e) {
                this.log(`  登录尝试 ${attempt} 出错: ${e.message}`);
                if (e.message.startsWith('TOPIK 登录失败')) {
                    throw e;
                }
                if (attempt < maxRetries) {
                    await this._sleep(3000);
                }
            }
        }

        throw new Error('预登录失败，请检查网络、账号状态或清空账号密码后手动登录');
    }

    // ─── Step 5 (fallback): Auto Login (if pre-login session expired) ───

    async _doLogin(config) {
        this.log('自动登录 register.topik.go.kr (最多 3 次重试)...');
        this._installDialogHandler();

        for (let attempt = 1; attempt <= 3; attempt++) {
            if (!this.running) return;

            this.log(`  ── 登录尝试 ${attempt}/3 ──`);

            // Wait for login page to fully load
            await this._sleep(2000);
            try {
                await this.page.waitForSelector('input[name="id"]', { timeout: 15000 });
            } catch (e) {
                this.log('  等待登录表单加载...');
                await this._sleep(3000);
            }

            // Check inputs exist
            const idInput = await this.page.$('input[name="id"]');
            const pwInput = await this.page.$('input[name="passwd"]');
            if (!idInput || !pwInput) {
                this.log('  ⚠️ 未找到输入框，重试...');
                if (attempt < 3) {
                    await this.page.goto('https://register.topik.go.kr/login.do', {
                        waitUntil: 'domcontentloaded', timeout: 15000
                    }).catch(() => {});
                    await this._sleep(2000);
                    continue;
                }
                throw new Error('登录页未找到账号/密码输入框');
            }

            // Type username slowly
            await this.page.click('input[name="id"]');
            await this._sleep(500);
            await this.page.evaluate(() => {
                const el = document.querySelector('input[name="id"]');
                if (el) el.value = '';
            });
            await this.page.type('input[name="id"]', config.userId, { delay: 50 });
            this.log('  已输入账号');

            await this._sleep(1000);

            // Type password slowly
            await this.page.click('input[name="passwd"]');
            await this._sleep(500);
            await this.page.evaluate(() => {
                const el = document.querySelector('input[name="passwd"]');
                if (el) el.value = '';
            });
            await this.page.type('input[name="passwd"]', config.userPwd, { delay: 50 });
            this.log('  已输入密码');

            await this._sleep(1000);

            const result = await this._submitLoginAndWait(15);
            if (result.success) {
                this.log(`  ✅ 登录成功！(第 ${attempt} 次尝试)`);
                return;
            }
            if (result.error) {
                this.log(`  ⚠️ 登录错误: ${result.error.substring(0, 100)}`);
            }
            if (result.credentialError) {
                throw new Error('TOPIK 登录失败: ID 或密码不正确。请手动确认账号密码。');
            }

            if (attempt < 3) {
                const retryDelay = attempt * 3000;
                this.log(`  等待 ${retryDelay / 1000} 秒后重试...`);
                await this._sleep(retryDelay);
                // Navigate back to login page for retry
                try {
                    await this.page.goto('https://register.topik.go.kr/login.do', {
                        waitUntil: 'domcontentloaded', timeout: 15000
                    });
                } catch (e) { /* ignore */ }
            }
        }

        throw new Error('登录失败 (3次重试后仍未成功)');
    }

    // ─── Step 6: Select Exam + Fill Basic Info ───

    async _selectExam(config) {
        const examType = config.examType || 'II';
        this.log(`选择 TOPIK ${examType} 考试...`);

        // Click the exam type button
        const clicked = await this.page.evaluate((type) => {
            const links = Array.from(document.querySelectorAll('a, button, [onclick]'));
            const target = type === 'I' ? 'Ⅰ' : 'Ⅱ';
            for (const el of links) {
                const text = (el.innerText || '').trim();
                if (text.includes('TOPIK') && text.includes(target) && text.includes('접수')) {
                    el.click();
                    return text;
                }
            }
            return null;
        }, examType);

        if (!clicked && examType === 'II') {
            // Fallback for TOPIK II by direct href pattern often seen
            const fallbackClicked = await this.page.evaluate(() => {
                const links = Array.from(document.querySelectorAll('a'));
                for (const el of links) {
                    const text = (el.innerText || '').trim();
                    if (text.includes('한국어능력시험') && text.includes('접수') && !text.includes('Ⅰ')) {
                        el.click();
                        return text;
                    }
                }
                return null;
            });
            if (!fallbackClicked) {
                 throw new Error(`未找到 TOPIK ${examType} 접수按钮`);
            }
            this.log(`  已点击 (Fallback): ${fallbackClicked}`);
        } else if (!clicked) {
            throw new Error(`未找到 TOPIK ${examType} 접수按钮`);
        } else {
            this.log(`  已点击: ${clicked}`);
        }

        // Wait for selectExmr.do (STEP01 basic info page)
        for (let i = 0; i < 30 && this.running; i++) {
            await this._sleep(1000);
            const url = this.page.url();
            if (url.includes('selectExmr.do')) {
                this.log('  已进入基本信息页 (STEP01)');
                break;
            }
        }

        await this._sleep(2000); // Wait for page to fully render

        // Fill English name if empty
        if (config.engName) {
            await this.page.evaluate((name) => {
                const el = document.querySelector('input[name="eng_nm"]');
                if (el && !el.value) el.value = name;
            }, config.engName);
            this.log(`  英文姓名已填入: ${config.engName}`);
        }

        // Check the agreement checkbox (try known IDs, then fallback to any unchecked checkbox)
        await this.page.evaluate(() => {
            const cb = document.querySelector('#basic-swear')
                || document.querySelector('input[type="checkbox"]:not(:checked)');
            if (cb && !cb.checked) {
                cb.checked = true;
                cb.dispatchEvent(new Event('change', { bubbles: true }));
                cb.dispatchEvent(new Event('click', { bubbles: true }));
            }
        });
        this.log('  确认复选框已勾选');

        // Override confirm() to auto-accept the name confirmation dialog
        await this.page.evaluate(() => {
            window.confirm = () => true;
            window.alert = (msg) => { console.log('alert:', msg); };
        });

        // Click "다음 단계로" (next step)
        await this.page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('a, button'));
            for (const el of buttons) {
                const text = (el.innerText || '').trim();
                if (text.includes('다음') && text.includes('단계')) {
                    el.click();
                    return;
                }
            }
        });
        this.log('  已点击下一步');

        // Wait for STEP02 (exam center selection)
        for (let i = 0; i < 30 && this.running; i++) {
            await this._sleep(1000);
            const hasExamContent = await this.page.evaluate(() => {
                const t = document.body.innerText;
                return t.includes('잔여') || t.includes('마감') ||
                    (t.includes('시험장') && t.includes('지역') && !t.includes('기본정보'));
            });
            if (hasExamContent) {
                this.log('  已进入考场选择页 (STEP02)');
                return;
            }
            // Handle any alerts
            const alert = await this.page.evaluate(() => {
                const swal = document.querySelector('.swal2-popup');
                if (swal && swal.offsetParent !== null) {
                    const text = swal.innerText;
                    const btn = document.querySelector('.swal2-confirm');
                    if (btn) btn.click();
                    return text;
                }
                return null;
            });
            if (alert) {
                this.log(`  弹窗已处理: ${alert.substring(0, 100)}`);
            }
        }
        throw new Error('进入考场选择页超时 (30s)');
    }

    // ─── Step 7: Select Exam Center ───

    async _selectCenter(config) {
        this.log('抓取考场剩余座位信息...');
        await this._sleep(2000);

        // Override confirm/alert for this page
        await this.page.evaluate(() => {
            window.confirm = () => true;
            window.alert = (msg) => console.log('alert:', msg);
        });

        // Scrape all exam centers using onclick selExmr() pattern
        const centers = await this.page.evaluate(() => {
            const results = [];
            // Find all elements with selExmr onclick (the actual selection mechanism)
            const onclickEls = document.querySelectorAll('[onclick*="selExmr"]');
            for (const el of onclickEls) {
                const onclick = el.getAttribute('onclick') || '';
                const container = el.closest('div, tr, li') || el;
                const text = container.innerText || '';
                const lines = text.split('\n').map(l => l.trim()).filter(l => l);

                // Extract name (first line that looks like a school/center name)
                const name = lines.find(l => l.match(/대학|학교|중학|고등/)) || lines[0] || '';
                // Extract address (line containing 시/도/구/로)
                const addr = lines.find(l => l.match(/시|도|구|로|길/) && l.length > 10) || '';
                // Extract seat status
                const seatsLine = lines.find(l => l.includes('잔여') || l === '마감') || '';
                const seatsMatch = seatsLine.match(/잔여\s*(\d+)/);

                results.push({
                    name,
                    address: addr,
                    seats: seatsMatch ? parseInt(seatsMatch[1]) : 0,
                    status: seatsMatch ? 'available' : 'full',
                    onclick
                });
            }

            // Fallback: text-based parsing if onclick approach found nothing
            if (results.length === 0) {
                const textContent = document.body.innerText;
                const allLines = textContent.split('\n').map(l => l.trim()).filter(l => l);
                let currentName = null;
                let currentAddr = null;
                for (let i = 0; i < allLines.length; i++) {
                    const line = allLines[i];
                    if (line === '약도') {
                        const statusLine = allLines[i + 1] || '';
                        const sm = statusLine.match(/잔여\s*(\d+)/);
                        if (currentName) {
                            results.push({
                                name: currentName,
                                address: currentAddr || '',
                                seats: sm ? parseInt(sm[1]) : 0,
                                status: sm ? 'available' : 'full',
                                onclick: ''
                            });
                        }
                        currentName = null;
                        currentAddr = null;
                        continue;
                    }
                    if (line.match(/대학교|대학|고등학교|중학교/) && !line.includes('경기도') && !line.includes('서울특별시') && line.length < 50) {
                        currentName = line;
                        currentAddr = allLines[i + 1] || '';
                    }
                }
            }
            return results;
        });

        this.log(`  共发现 ${centers.length} 个考场`);

        const available = centers.filter(c => c.status === 'available');
        const full = centers.filter(c => c.status === 'full');
        this.log(`  有剩余座位: ${available.length} 个, 已满: ${full.length} 个`);

        if (available.length > 0) {
            this.log('  有座位的考场:');
            for (const c of available) {
                this.log(`    ${c.name}: 剩余 ${c.seats} 座 (${c.address.substring(0, 30)})`);
            }
        }

        // Enrich centers with distance if userLocation is set
        const userLoc = config.userLocation;
        if (userLoc && Number.isFinite(Number(userLoc.lat)) && Number.isFinite(Number(userLoc.lng))) {
            for (const c of centers) {
                const coords = geocodeByKeyword(c.address) || geocodeByKeyword(c.name);
                if (coords) {
                    c.lat = coords.lat;
                    c.lng = coords.lng;
                    c.distance = haversineDistance(Number(userLoc.lat), Number(userLoc.lng), coords.lat, coords.lng);
                } else {
                    c.distance = null;
                }
            }
        }

        this.emit('seats', { accountId: this.accountId, centers, available, full, userLocation: userLoc || null });
        if (this.audit) {
            this.audit.event('centers_scraped', {
                total: centers.length,
                available: available.length,
                full: full.length,
                availablePreview: available.slice(0, 10).map(c => ({
                    name: c.name,
                    seats: c.seats,
                    address: c.address,
                    distance: c.distance,
                })),
            });
        }

        // ── Selection priority: distance (if userLocation) > preferredCenters > Seoul > most seats ──
        const preferred = config.preferredCenters || [];
        let selectedCenter = null;

        // 0. Distance-based: sort by nearest if userLocation is set
        if (userLoc && Number.isFinite(Number(userLoc.lat)) && Number.isFinite(Number(userLoc.lng))) {
            const withDistance = available.filter(c => c.distance != null);
            if (withDistance.length > 0) {
                withDistance.sort((a, b) => a.distance - b.distance);
                this.log('  按距离排序的考场:');
                for (const c of withDistance.slice(0, 5)) {
                    this.log(`    ${c.name}: ${c.distance.toFixed(1)}km, 剩余 ${c.seats} 座`);
                }
                selectedCenter = withDistance[0];
                this.log(`  自动选择最近考场: ${selectedCenter.name} (${selectedCenter.distance.toFixed(1)}km)`);
            }
        }

        // 1. Match by user preference order (fallback if no userLocation or no distance match)
        if (!selectedCenter) {
            for (const pref of preferred) {
                const match = available.find(c => c.name.includes(pref) || pref.includes(c.name));
                if (match) {
                    selectedCenter = match;
                    this.log(`  命中首选考场: ${match.name}`);
                    break;
                }
            }
        }

        // 2. Fallback: prefer Seoul centers
        if (!selectedCenter) {
            const seoulCenter = available.find(c => c.address.includes('서울'));
            if (seoulCenter) {
                selectedCenter = seoulCenter;
                this.log(`  首选未命中，自动选择首尔考场: ${seoulCenter.name}`);
            }
        }

        // 3. Fallback: center with most seats
        if (!selectedCenter && available.length > 0) {
            const sorted = [...available].sort((a, b) => b.seats - a.seats);
            selectedCenter = sorted[0];
            this.log(`  无首尔考场，选择座位最多的: ${selectedCenter.name} (${selectedCenter.seats}座)`);
        }

        if (!selectedCenter) {
            this.log('所有考场均已满员，浏览器保持打开供手动操作');
            this.setStatus('success', '所有考场已满，请在浏览器中手动查看');
            if (this.audit) this.audit.event('center_not_selected', { reason: 'all_full' });
            return false;
        }

        // ── Click the selected center ──
        this.log(`  选择考场: ${selectedCenter.name} (剩余 ${selectedCenter.seats} 座)`);
        if (this.audit) {
            this.audit.event('center_selected', {
                name: selectedCenter.name,
                address: selectedCenter.address,
                seats: selectedCenter.seats,
                distance: selectedCenter.distance,
            });
        }

        const clickResult = await this.page.evaluate((centerName) => {
            // Strategy 1: find onclick=selExmr element containing the center name
            const onclickEls = document.querySelectorAll('[onclick*="selExmr"]');
            for (const el of onclickEls) {
                const container = el.closest('div, tr, li') || el;
                if ((container.innerText || '').includes(centerName)) {
                    el.click();
                    return 'selExmr: ' + (el.getAttribute('onclick') || '').substring(0, 60);
                }
            }
            // Strategy 2: broader search
            const allEls = Array.from(document.querySelectorAll('[onclick], a, button'));
            for (const el of allEls) {
                const parent = el.closest('div, tr, li') || el;
                if ((parent.innerText || '').includes(centerName)) {
                    el.click();
                    return 'fallback click: ' + el.tagName;
                }
            }
            return null;
        }, selectedCenter.name);

        if (clickResult) {
            this.log(`  考场选择成功: ${clickResult}`);
        } else {
            this.log(`  未能自动点击考场，请在浏览器中手动选择: ${selectedCenter.name}`);
            if (this.audit) this.audit.event('center_click_failed', { name: selectedCenter.name });
            return false;
        }

        await this._sleep(2000);

        // ── Click "다음 단계로" to lock the seat (STEP02 → STEP03) ──
        this.log('  点击"다음 단계로"锁定考位...');
        await this.page.evaluate(() => {
            const buttons = Array.from(document.querySelectorAll('a, button'));
            for (const el of buttons) {
                const text = (el.innerText || '').trim();
                if (text.includes('다음') && text.includes('단계')) {
                    el.click();
                    return;
                }
            }
        });

        // Wait for STEP03 (enterInfo.do)
        for (let i = 0; i < 30 && this.running; i++) {
            await this._sleep(1000);
            const url = this.page.url();
            if (url.includes('enterInfo.do')) {
                this.log('  考位已锁定！进入 STEP03 (详细信息填写页)');
                if (this.audit) this.audit.event('seat_locked', { url });
                await this._saveAuditScreenshot('seat-locked');
                return true;
            }
            const bodyText = await this.page.evaluate(() => document.body.innerText.substring(0, 500));
            if (bodyText.includes('STEP03') && bodyText.includes('현재는')) {
                this.log('  考位已锁定！进入 STEP03 (详细信息填写页)');
                if (this.audit) this.audit.event('seat_locked', { url, detectedBy: 'body_text' });
                await this._saveAuditScreenshot('seat-locked');
                return true;
            }
            // Handle alerts
            try {
                await this.page.evaluate(() => {
                    const swal = document.querySelector('.swal2-confirm');
                    if (swal) swal.click();
                });
            } catch (e) { /* ignore */ }
        }
        this.log('  等待 STEP03 超时，请在浏览器中检查');
        if (this.audit) {
            this.audit.event('seat_lock_timeout', { url: this.page ? this.page.url() : '' });
            await this._saveAuditScreenshot('seat-lock-timeout');
        }
        return false;
    }

    _emitReport() {
        const elapsed = Date.now() - (this.queueStartTime || Date.now());
        const mins = Math.floor(elapsed / 60000);
        const secs = ((elapsed % 60000) / 1000).toFixed(1);
        const timeStr = mins > 0 ? `${mins}分${secs}秒` : `${secs}秒`;

        const firstRank = this.queueRankHistory.length > 0 ? this.queueRankHistory[0] : null;
        const lastRank = this.queueRankHistory.length > 0 ? this.queueRankHistory[this.queueRankHistory.length - 1] : null;

        const report = {
            accountId: this.accountId,
            success: true,
            totalTime: elapsed,
            totalTimeFormatted: timeStr,
            initialRank: firstRank ? firstRank.rank : null,
            initialTotal: firstRank ? firstRank.total : null,
            finalRank: lastRank ? lastRank.rank : null,
            finalTotal: lastRank ? lastRank.total : null,
            rankHistory: this.queueRankHistory,
            timestamp: new Date().toLocaleString('ko-KR', { hour12: false })
        };

        this.log('═══════════════════════════════════════');
        this.log('抢考位汇报');
        this.log(`  总用时: ${timeStr}`);
        if (firstRank) {
            const totalStr = firstRank.total ? ` (总共 ${firstRank.total} 人排队)` : '';
            this.log(`  初始排名: 第 ${firstRank.rank} 位${totalStr}`);
        } else {
            this.log('  初始排名: 未检测到 (可能瞬间通过)');
        }
        if (lastRank && firstRank && lastRank !== firstRank) {
            this.log(`  最终排名: 第 ${lastRank.rank} 位`);
        }
        this.log('═══════════════════════════════════════');

        this.queueReport = report;
        if (this.audit) {
            this.audit.event('queue_report', report);
        }
        this.emit('report', report);
        return report;
    }

    _sleep(ms) {
        return new Promise(resolve => {
            this.sleepResolve = resolve;
            this.timer = setTimeout(() => {
                this.timer = null;
                this.sleepResolve = null;
                resolve();
            }, ms);
        });
    }
}

module.exports = { TopikBot };

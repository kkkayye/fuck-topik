const EventEmitter = require('events');
const { TopikBot } = require('./bot');

class BotManager extends EventEmitter {
    constructor() {
        super();
        this.bots = new Map();
        this.accounts = [];
        this.globalConfig = { targetTime: '', earlyMs: 0 };
    }

    setAccounts(accounts) {
        this.accounts = accounts;
        this.emit('accounts_updated', this.getAccountList());
    }

    setGlobalConfig(config) {
        this.globalConfig = { ...this.globalConfig, ...config };
    }

    getAccountList() {
        return this.accounts.map(acc => {
            const bot = this.bots.get(acc.userId);
            return {
                userId: acc.userId,
                engName: acc.engName || '',
                examType: acc.examType || 'II',
                status: bot ? bot.status : 'idle',
                step: bot ? bot.step : 0,
                totalSteps: bot ? bot.totalSteps : 0,
                running: bot ? bot.running : false,
            };
        });
    }

    _createBot(account) {
        const bot = new TopikBot(account.userId);

        const events = ['log', 'req_log', 'status', 'report', 'seats', 'screenshot', 'recording', 'audit'];
        for (const evt of events) {
            bot.on(evt, (data) => {
                this.emit(evt, { accountId: account.userId, data });
            });
        }

        bot.on('status', () => {
            this.emit('accounts_updated', this.getAccountList());
        });

        return bot;
    }

    async _cleanupBot(userId) {
        const old = this.bots.get(userId);
        if (!old) return;
        try { await old.stop(); } catch (e) {}
        this.bots.delete(userId);
    }

    _buildConfig(account) {
        // Support both { userLocation: {lat,lng} } and { lat, lng } formats
        let userLocation = account.userLocation || null;
        const lat = Number(account.lat);
        const lng = Number(account.lng);
        if (!userLocation && Number.isFinite(lat) && Number.isFinite(lng)) {
            userLocation = { lat, lng };
        }
        return {
            targetTime: this.globalConfig.targetTime,
            earlyMs: this.globalConfig.earlyMs || 0,
            userId: account.userId,
            userPwd: account.userPwd,
            engName: account.engName || '',
            examType: account.examType || 'II',
            preferredCenters: account.preferredCenters || this.globalConfig.preferredCenters || [],
            userLocation: userLocation || this.globalConfig.userLocation || null,
        };
    }

    async startAll() {
        const results = [];
        for (const account of this.accounts) {
            // If a bot exists and is still running, skip
            if (this.bots.has(account.userId) && this.bots.get(account.userId).running) {
                results.push({ userId: account.userId, status: 'already_running' });
                continue;
            }
            // Clean up any old stopped/errored bot instance
            await this._cleanupBot(account.userId);
            const bot = this._createBot(account);
            this.bots.set(account.userId, bot);
            const config = this._buildConfig(account);
            bot.start(config).finally(() => {
                this.emit('accounts_updated', this.getAccountList());
            });
            results.push({ userId: account.userId, status: 'started' });
        }
        this.emit('accounts_updated', this.getAccountList());
        return results;
    }

    async startOne(userId) {
        const account = this.accounts.find(a => a.userId === userId);
        if (!account) throw new Error(`账户 ${userId} 不存在`);

        if (this.bots.has(userId) && this.bots.get(userId).running) {
            throw new Error(`账户 ${userId} 已在运行中`);
        }

        await this._cleanupBot(userId);
        const bot = this._createBot(account);
        this.bots.set(userId, bot);
        const config = this._buildConfig(account);
        bot.start(config).finally(() => {
            this.emit('accounts_updated', this.getAccountList());
        });
        this.emit('accounts_updated', this.getAccountList());
        return { userId, status: 'started' };
    }

    async startAllNow() {
        const saved = this.globalConfig.targetTime;
        this.globalConfig.targetTime = new Date().toISOString();
        const results = await this.startAll();
        this.globalConfig.targetTime = saved;
        return results;
    }

    async startOneNow(userId) {
        const account = this.accounts.find(a => a.userId === userId);
        if (!account) throw new Error(`账户 ${userId} 不存在`);

        if (this.bots.has(userId) && this.bots.get(userId).running) {
            throw new Error(`账户 ${userId} 已在运行中`);
        }

        await this._cleanupBot(userId);
        const bot = this._createBot(account);
        this.bots.set(userId, bot);
        const config = this._buildConfig(account);
        config.targetTime = new Date().toISOString();
        bot.start(config).finally(() => {
            this.emit('accounts_updated', this.getAccountList());
        });
        this.emit('accounts_updated', this.getAccountList());
        return { userId, status: 'started' };
    }

    async stopAll() {
        const promises = [];
        for (const [userId, bot] of this.bots) {
            promises.push(
                bot.stop()
                    .then(() => ({ userId, status: 'stopped' }))
                    .catch(e => ({ userId, status: 'error', error: e.message }))
            );
        }
        const results = await Promise.allSettled(promises);
        // Clear all bot instances so fresh starts work
        this.bots.clear();
        this.emit('accounts_updated', this.getAccountList());
        return results.map(r => r.status === 'fulfilled' ? r.value : { status: 'error' });
    }

    async stopOne(userId) {
        const bot = this.bots.get(userId);
        if (!bot) throw new Error(`账户 ${userId} 没有运行中的 Bot`);
        await bot.stop();
        this.bots.delete(userId);
        this.emit('accounts_updated', this.getAccountList());
        return { userId, status: 'stopped' };
    }

    getStatus(userId) {
        const bot = this.bots.get(userId);
        if (!bot) return { status: 'idle', step: 0, running: false };
        return { status: bot.status, step: bot.step, totalSteps: bot.totalSteps, running: bot.running };
    }

    isAnyRunning() {
        for (const bot of this.bots.values()) {
            if (bot.running) return true;
        }
        return false;
    }
}

module.exports = { BotManager };

const fs = require('fs');
const path = require('path');

const AUDIT_SCHEMA_VERSION = 1;

function isoFromMs(ms) {
    if (!Number.isFinite(ms)) return null;
    return new Date(ms).toISOString();
}

function safeRunId(accountId, nowMs) {
    const safeAccount = String(accountId || 'default')
        .replace(/[^a-zA-Z0-9_-]+/g, '_')
        .slice(0, 40) || 'default';
    return `${new Date(nowMs).toISOString().replace(/[:.]/g, '-')}-${safeAccount}`;
}

function redactConfig(config = {}) {
    return {
        targetTime: config.targetTime || '',
        earlyMs: Number(config.earlyMs) || 0,
        examType: config.examType || 'II',
        preferredCenters: Array.isArray(config.preferredCenters) ? [...config.preferredCenters] : [],
        userLocation: { configured: !!config.userLocation },
        hasUserId: !!config.userId,
        hasPassword: !!config.userPwd,
        hasEnglishName: !!config.engName,
    };
}

function computeTimingDeltas(audit) {
    const plan = audit.timingPlan || {};
    const trigger = audit.browserTrigger || {};
    const fallback = audit.nodeFallback || {};
    const deltas = {};

    if (Number.isFinite(plan.plannedPreClickMs) && Number.isFinite(trigger.preClickTimestamp)) {
        deltas.preClickDeltaMs = trigger.preClickTimestamp - plan.plannedPreClickMs;
    }
    if (Number.isFinite(plan.plannedNormalMs) && Number.isFinite(trigger.normalClickTimestamp)) {
        deltas.normalClickDeltaMs = trigger.normalClickTimestamp - plan.plannedNormalMs;
    }

    const firstChannel = trigger.channel || null;
    if (firstChannel) {
        deltas.firstTriggerChannel = firstChannel;
        const firstActual = firstChannel === 'pre'
            ? trigger.preClickTimestamp
            : trigger.normalClickTimestamp;
        const firstPlanned = firstChannel === 'pre'
            ? plan.plannedPreClickMs
            : plan.plannedNormalMs;
        if (Number.isFinite(firstActual) && Number.isFinite(firstPlanned)) {
            deltas.firstTriggerDeltaMs = firstActual - firstPlanned;
        }
    }

    if (Number.isFinite(fallback.attemptedAt) && Number.isFinite(plan.targetMs)) {
        deltas.nodeFallbackDeltaMs = fallback.attemptedAt - plan.targetMs;
    }

    return deltas;
}

function writeAuditFile(audit, dir) {
    fs.mkdirSync(dir, { recursive: true });
    const filename = `${audit.runId || safeRunId(audit.accountId, Date.now())}.json`;
    const file = path.join(dir, filename);
    fs.writeFileSync(file, JSON.stringify(audit, null, 2));
    return file;
}

class TriggerAudit {
    constructor({ accountId, runId, now = Date.now } = {}) {
        this.now = now;
        const startedMs = this.now();
        this.data = {
            schemaVersion: AUDIT_SCHEMA_VERSION,
            runId: runId || safeRunId(accountId, startedMs),
            accountId: accountId || 'default',
            startedAt: isoFromMs(startedMs),
            events: [],
            network: [],
            screenshots: [],
        };
    }

    start(config) {
        this.data.config = redactConfig(config);
        this.event('audit_started', { config: this.data.config });
    }

    event(type, data = {}) {
        this.data.events.push({
            at: isoFromMs(this.now()),
            type,
            ...data,
        });
    }

    setTimeSync(sync) {
        this.data.timeSync = sync;
        this.event('time_sync_complete', {
            serverOffset: sync && sync.serverOffset,
            selectedRtt: sync && sync.selected && sync.selected.rtt,
            syncUrl: sync && sync.syncUrl,
        });
    }

    setTimingPlan(plan) {
        const withIso = {
            ...plan,
            targetIso: isoFromMs(plan.targetMs),
            plannedPreClickIso: isoFromMs(plan.plannedPreClickMs),
            plannedNormalIso: isoFromMs(plan.plannedNormalMs),
            injectedAtIso: isoFromMs(plan.injectedAt),
        };
        this.data.timingPlan = withIso;
        this.event('timer_injected', withIso);
    }

    recordBrowserTrigger(trigger) {
        const withIso = {
            ...trigger,
            preClickIso: isoFromMs(trigger.preClickTimestamp),
            normalClickIso: isoFromMs(trigger.normalClickTimestamp),
        };
        this.data.browserTrigger = withIso;
        this.event('browser_trigger_observed', withIso);
    }

    recordNodeFallback(fallback) {
        const withIso = {
            ...fallback,
            attemptedAtIso: isoFromMs(fallback.attemptedAt),
        };
        this.data.nodeFallback = withIso;
        this.event('node_fallback_observed', withIso);
    }

    recordNetwork(entry) {
        const compact = {
            at: isoFromMs(this.now()),
            url: entry.url,
            status: entry.status,
            kind: entry.kind || 'response',
            preview: entry.preview ? String(entry.preview).slice(0, 500) : '',
        };
        this.data.network.push(compact);
    }

    recordScreenshot(label, file) {
        this.data.screenshots.push({
            at: isoFromMs(this.now()),
            label,
            file,
        });
        this.event('screenshot_saved', { label, file });
    }

    finish({ status, finalUrl, error, report } = {}) {
        this.data.finishedAt = isoFromMs(this.now());
        this.data.status = status || 'unknown';
        this.data.finalUrl = finalUrl || '';
        if (error) this.data.error = error;
        if (report) this.data.queueReport = report;
        this.data.timingDeltas = computeTimingDeltas(this.data);
        this.event('audit_finished', {
            status: this.data.status,
            finalUrl: this.data.finalUrl,
            timingDeltas: this.data.timingDeltas,
        });
    }

    toJSON() {
        return this.data;
    }
}

module.exports = {
    AUDIT_SCHEMA_VERSION,
    TriggerAudit,
    computeTimingDeltas,
    redactConfig,
    writeAuditFile,
};

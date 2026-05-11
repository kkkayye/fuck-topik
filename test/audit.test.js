const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
    TriggerAudit,
    computeTimingDeltas,
    redactConfig,
    writeAuditFile,
} = require('../audit');

function test(name, fn) {
    try {
        fn();
        console.log(`ok - ${name}`);
    } catch (error) {
        console.error(`not ok - ${name}`);
        throw error;
    }
}

test('redactConfig keeps replay fields and removes credentials', () => {
    const redacted = redactConfig({
        targetTime: '2026-05-12T01:00:00.000Z',
        earlyMs: 250,
        userId: 'real-user',
        userPwd: 'secret',
        engName: 'REAL NAME',
        examType: 'II',
        preferredCenters: ['Seoul'],
        userLocation: { lat: 37.5, lng: 127.0 },
    });

    assert.deepEqual(redacted, {
        targetTime: '2026-05-12T01:00:00.000Z',
        earlyMs: 250,
        examType: 'II',
        preferredCenters: ['Seoul'],
        userLocation: { configured: true },
        hasUserId: true,
        hasPassword: true,
        hasEnglishName: true,
    });
});

test('computeTimingDeltas compares planned and actual trigger times', () => {
    const deltas = computeTimingDeltas({
        timingPlan: {
            targetMs: 10000,
            preClickMs: 250,
            plannedPreClickMs: 9750,
            plannedNormalMs: 10000,
        },
        browserTrigger: {
            preClickTimestamp: 9740,
            normalClickTimestamp: 10012,
            channel: 'pre',
        },
        nodeFallback: {
            attemptedAt: 10035,
            skipped: true,
        },
    });

    assert.deepEqual(deltas, {
        preClickDeltaMs: -10,
        normalClickDeltaMs: 12,
        firstTriggerChannel: 'pre',
        firstTriggerDeltaMs: -10,
        nodeFallbackDeltaMs: 35,
    });
});

test('writeAuditFile persists deterministic audit JSON', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'topik-audit-'));
    const audit = new TriggerAudit({
        accountId: 'acct',
        now: () => 1700000000000,
        runId: 'fixed-run',
    });

    audit.start({ targetTime: '2026-05-12T01:00:00.000Z', userPwd: 'secret' });
    audit.setTimingPlan({
        targetMs: 10000,
        preClickMs: 0,
        plannedPreClickMs: null,
        plannedNormalMs: 10000,
    });
    audit.recordBrowserTrigger({ channel: 'normal', normalClickTimestamp: 10002 });
    audit.finish({ status: 'success', finalUrl: 'https://register.topik.go.kr/main.do' });

    const file = writeAuditFile(audit.toJSON(), dir);
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));

    assert.equal(saved.runId, 'fixed-run');
    assert.equal(saved.accountId, 'acct');
    assert.equal(saved.config.hasPassword, true);
    assert.equal(saved.config.userPwd, undefined);
    assert.equal(saved.timingDeltas.normalClickDeltaMs, 2);
    assert.equal(path.basename(file), 'fixed-run.json');
});

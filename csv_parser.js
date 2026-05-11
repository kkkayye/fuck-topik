/**
 * CSV Parser for TOPIK Bot multi-account system.
 * Parses CSV text (no external dependencies) into account config objects.
 */

function parseCSV(text) {
    const lines = text.split(/\r?\n/).filter(l => l.trim());
    if (lines.length < 2) return [];

    const headers = parseCSVLine(lines[0]);
    const accounts = [];

    for (let i = 1; i < lines.length; i++) {
        const values = parseCSVLine(lines[i]);
        if (values.length === 0 || values.every(v => !v.trim())) continue;

        const row = {};
        headers.forEach((h, idx) => {
            row[h.trim()] = (values[idx] || '').trim();
        });

        if (!row.userId) {
            console.warn(`CSV 第 ${i + 1} 行: 缺少 userId，已跳过`);
            continue;
        }
        if (!row.userPwd) {
            console.warn(`CSV 第 ${i + 1} 行: 缺少 userPwd，已跳过`);
            continue;
        }

        accounts.push({
            userId: row.userId,
            userPwd: row.userPwd,
            engName: row.engName || '',
            examType: row.examType || 'II',
            preferredCenters: row.preferredCenters
                ? row.preferredCenters.split(';').map(s => s.trim()).filter(Boolean)
                : [],
            userLocation: (row.lat && row.lng)
                ? { lat: parseFloat(row.lat), lng: parseFloat(row.lng) }
                : null,
        });
    }

    return accounts;
}

/**
 * Parse a single CSV line, handling quoted fields with commas/newlines.
 */
function parseCSVLine(line) {
    const result = [];
    let current = '';
    let inQuotes = false;

    for (let i = 0; i < line.length; i++) {
        const ch = line[i];
        if (inQuotes) {
            if (ch === '"') {
                if (i + 1 < line.length && line[i + 1] === '"') {
                    current += '"';
                    i++; // skip escaped quote
                } else {
                    inQuotes = false;
                }
            } else {
                current += ch;
            }
        } else {
            if (ch === '"') {
                inQuotes = true;
            } else if (ch === ',') {
                result.push(current);
                current = '';
            } else {
                current += ch;
            }
        }
    }
    result.push(current);
    return result;
}

/**
 * Generate CSV text from an array of account objects.
 */
function generateCSV(accounts) {
    const headers = ['userId', 'userPwd', 'engName', 'examType', 'preferredCenters', 'lat', 'lng'];
    const lines = [headers.join(',')];

    for (const acc of accounts) {
        const centers = (acc.preferredCenters || []).join(';');
        const lat = acc.userLocation ? acc.userLocation.lat : (acc.lat ?? '');
        const lng = acc.userLocation ? acc.userLocation.lng : (acc.lng ?? '');
        const row = [
            acc.userId,
            acc.userPwd,
            acc.engName || '',
            acc.examType || 'II',
            centers.includes(',') ? `"${centers}"` : centers,
            lat,
            lng,
        ];
        lines.push(row.join(','));
    }

    return lines.join('\n');
}

module.exports = { parseCSV, generateCSV, parseCSVLine };

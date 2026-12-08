const http = require('http');
const dns = require('dns');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const TICK_RATE = 20;
const SPAWN_INTERVAL_MS = 250;
const SPAWN_BATCH_SIZE = 1;
const DNS_PAUSE_MS = 15000;
const ARENA_HANDSHAKE_TIMEOUT_MS = 8000;

const botController = {
    started: false,
    name: 'ZeroTheLegend',
    targetAmount: 25,
    targetSite: 'agar.io',
    sip: '',
    arenaUrl: '',
    region: '',
    gameMode: '',
    client: 'auto',
    sendIntervalMs: 80,
    pulseBurstCount: 2,
    arenaBounds: {
        minX: -7071,
        maxX: 7071,
        minY: -7071,
        maxY: 7071
    },
    ai: false,
    vshield: false,
    scatter: false,
    mouseX: 0,
    mouseY: 0,
    hasCustomMouse: false,
    lastArenaError: '',
    arenaDnsStatus: 'idle', // idle | checking | ok | not_found
    arenaResolvedIp: ''
};

const bots = [];
let spawnTimer = null;
let dnsCheckSeq = 0;
let dnsPausedUntil = 0;
let dnsPausedHost = '';

function logServer(...args) {
    console.log('[ZTL-Server]', ...args);
}

function clampCoord(val, minVal, maxVal, fallback = 0) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(minVal, Math.min(maxVal, Math.round(n)));
}

function clampArenaX(val, fallback = 0) {
    return clampCoord(val, botController.arenaBounds.minX, botController.arenaBounds.maxX, fallback);
}

function clampArenaY(val, fallback = 0) {
    return clampCoord(val, botController.arenaBounds.minY, botController.arenaBounds.maxY, fallback);
}

function setFollowCoords(x, y) {
    botController.mouseX = clampArenaX(x, botController.mouseX);
    botController.mouseY = clampArenaY(y, botController.mouseY);
    botController.hasCustomMouse = true;
}

function extractArenaHost(cmd = {}) {
    const rawUrl = typeof cmd.arenaUrl === 'string' ? cmd.arenaUrl.trim() : '';
    const rawSip = typeof cmd.sip === 'string' ? cmd.sip.trim() : '';
    const candidate = rawUrl || rawSip;
    if (!candidate) return '';

    try {
        const withProto = /^wss?:\/\//i.test(candidate) ? candidate : `wss://${candidate}`;
        const parsed = new URL(withProto);
        return (parsed.hostname || '').trim();
    } catch {
        return candidate.replace(/^wss?:\/\//i, '').split('/')[0].split('?')[0].trim();
    }
}

function normalizeArenaEndpoint(cmd = {}) {
    const rawUrl = typeof cmd.arenaUrl === 'string' ? cmd.arenaUrl.trim() : '';
    const rawSip = typeof cmd.sip === 'string' ? cmd.sip.trim() : '';

    if (rawUrl && /^wss?:\/\//i.test(rawUrl)) {
        return rawUrl;
    }
    if (rawSip) {
        const cleanSip = rawSip.replace(/^wss?:\/\//i, '').replace(/\/+$/, '');
        return `wss://${cleanSip}`;
    }
    return '';
}

function isHostDnsPaused(host) {
    if (!host) return false;
    return dnsPausedHost === host && Date.now() < dnsPausedUntil;
}

function closeArenaSocket(bot, normalClose = false) {
    if (!bot) return;
    if (bot.openTimer) {
        clearTimeout(bot.openTimer);
        bot.openTimer = null;
    }
    if (!bot.arenaWs) {
        bot.connected = false;
        return;
    }

    const sock = bot.arenaWs;
    bot.arenaWs = null;
    bot.connected = false;

    try {
        sock.removeAllListeners();
        if (sock.readyState === WebSocket.OPEN) {
            if (normalClose) {
                sock.close(1000, 'stop');
            } else {
                sock.terminate();
            }
        } else if (sock.readyState === WebSocket.CONNECTING) {
            sock.terminate();
        }
    } catch {}
}

function onArenaSocketOpened(bot, arenaSocket, endpoint) {
    if (bot.arenaWs !== arenaSocket || !botController.started) {
        closeArenaSocket(bot, true);
        return;
    }

    if (bot.openTimer) {
        clearTimeout(bot.openTimer);
        bot.openTimer = null;
    }

    bot.connected = true;
    bot.lastAction = 'arena_open';
    botController.lastArenaError = '';
    botController.arenaDnsStatus = 'ok';
    logServer(`Arena socket aperto per ${bot.id} -> ${endpoint}`);
    broadcastState();
}

function connectBotToArena(bot, endpoint, host) {
    closeArenaSocket(bot, false);
    bot.endpoint = endpoint;
    bot.connected = false;

    if (!endpoint || !host) {
        bot.lastAction = 'no_sip';
        return;
    }

    if (isHostDnsPaused(host)) {
        bot.lastAction = 'dns_paused';
        return;
    }

    if (botController.arenaDnsStatus === 'not_found' && dnsPausedHost === host) {
        bot.lastAction = 'enotfound';
        return;
    }

    bot.lastAction = 'connecting';

    try {
        const arenaSocket = new WebSocket(endpoint, {
            handshakeTimeout: ARENA_HANDSHAKE_TIMEOUT_MS,
            headers: {
                'Origin': 'https://agar.io',
                'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
            }
        });

        bot.arenaWs = arenaSocket;

        bot.openTimer = setTimeout(() => {
            if (bot.arenaWs === arenaSocket && arenaSocket.readyState === WebSocket.CONNECTING) {
                bot.lastAction = 'connect_timeout';
                botController.lastArenaError = `Timeout connessione arena (${host})`;
                closeArenaSocket(bot, false);
                broadcastState();
            }
        }, ARENA_HANDSHAKE_TIMEOUT_MS);

        arenaSocket.on('open', () => {
            onArenaSocketOpened(bot, arenaSocket, endpoint);
        });

        arenaSocket.on('message', (data) => {
            if (bot.arenaWs !== arenaSocket) return;
            bot.lastPacketBytes = Buffer.isBuffer(data) ? data.length : String(data).length;
        });

        arenaSocket.on('error', (err) => {
            if (bot.arenaWs !== arenaSocket) return;
            const msg = err && err.message ? err.message : 'Arena WS error';
            bot.connected = false;
            bot.lastAction = /ENOTFOUND/i.test(msg) ? 'enotfound' : 'arena_error';
            botController.lastArenaError = msg;

            if (/ENOTFOUND/i.test(msg)) {
                botController.arenaDnsStatus = 'not_found';
                dnsPausedHost = host;
                dnsPausedUntil = Date.now() + DNS_PAUSE_MS;
                logServer(`Host arena non trovato (${host}): tentativi sospesi per ${DNS_PAUSE_MS / 1000}s.`);
            } else {
                logServer(`Errore arena su ${bot.id} (${endpoint}):`, msg);
            }
            broadcastState();
        });

        arenaSocket.on('close', (code, reason) => {
            if (bot.arenaWs !== arenaSocket) return;
            if (bot.openTimer) {
                clearTimeout(bot.openTimer);
                bot.openTimer = null;
            }
            const reasonText = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason || '');
            bot.connected = false;
            bot.arenaWs = null;
            bot.lastAction = `closed_${code}`;

            if (botController.started) {
                botController.lastArenaError = `Closed ${code}${reasonText ? `: ${reasonText}` : ''}`;
                if (botController.arenaDnsStatus !== 'not_found') {
                    logServer(`Arena socket chiuso per ${bot.id} (code=${code}, reason=${reasonText || 'n/a'})`);
                }
            }
            broadcastState();
        });
    } catch (err) {
        const msg = err && err.message ? err.message : 'Exception';
        bot.connected = false;
        bot.lastAction = 'arena_exception';
        botController.lastArenaError = msg;
        logServer(`Eccezione connessione arena su ${bot.id}:`, msg);
        broadcastState();
    }
}

function runArenaDnsPreflight(host, endpoint, onDone) {
    const seq = ++dnsCheckSeq;

    if (!host || !endpoint) {
        botController.arenaDnsStatus = 'idle';
        botController.arenaResolvedIp = '';
        botController.lastArenaError = 'Missing SIP / arenaUrl';
        if (typeof onDone === 'function') onDone(false);
        return;
    }

    if (isHostDnsPaused(host)) {
        const secLeft = Math.max(1, Math.ceil((dnsPausedUntil - Date.now()) / 1000));
        botController.arenaDnsStatus = 'not_found';
        botController.lastArenaError = `getaddrinfo ENOTFOUND ${host} (retry in ${secLeft}s)`;
        if (typeof onDone === 'function') onDone(false);
        return;
    }

    botController.arenaDnsStatus = 'checking';
    botController.arenaResolvedIp = '';
    logServer(`DNS lookup per arena: ${host}`);

    dns.lookup(host, (err, address) => {
        if (seq !== dnsCheckSeq) return;

        if (err) {
            const errMsg = err.code === 'ENOTFOUND'
                ? `getaddrinfo ENOTFOUND ${host}`
                : (err.message || `DNS error ${err.code || ''}`).trim();
            botController.arenaDnsStatus = 'not_found';
            botController.arenaResolvedIp = '';
            botController.lastArenaError = errMsg;
            dnsPausedHost = host;
            dnsPausedUntil = Date.now() + DNS_PAUSE_MS;
            logServer(`DNS lookup fallito per ${host}: ${errMsg} (pausa ${DNS_PAUSE_MS / 1000}s)`);

            for (const b of bots) {
                if (!b.connected) {
                    closeArenaSocket(b, false);
                    b.lastAction = 'enotfound';
                }
            }
            broadcastState();
            if (typeof onDone === 'function') onDone(false);
            return;
        }

        botController.arenaDnsStatus = 'ok';
        botController.arenaResolvedIp = address || '';
        if (dnsPausedHost === host) {
            dnsPausedHost = '';
            dnsPausedUntil = 0;
        }
        if (/ENOTFOUND/i.test(botController.lastArenaError)) {
            botController.lastArenaError = '';
        }
        logServer(`DNS risolto per ${host} -> ${address}`);
        broadcastState();
        if (typeof onDone === 'function') onDone(true);
    });
}

function clearSpawnTimer() {
    if (spawnTimer !== null) {
        clearInterval(spawnTimer);
        spawnTimer = null;
    }
}

function createBot(index, name) {
    const baseX = botController.hasCustomMouse
        ? clampArenaX(botController.mouseX + (Math.random() - 0.5) * 260)
        : clampArenaX((Math.random() - 0.5) * (botController.arenaBounds.maxX - botController.arenaBounds.minX));
    const baseY = botController.hasCustomMouse
        ? clampArenaY(botController.mouseY + (Math.random() - 0.5) * 260)
        : clampArenaY((Math.random() - 0.5) * (botController.arenaBounds.maxY - botController.arenaBounds.minY));

    return {
        id: `bot_${index}_${Math.random().toString(36).slice(2, 6)}`,
        name: name || 'ZeroTheLegend',
        x: baseX,
        y: baseY,
        mass: 50,
        connected: false,
        endpoint: '',
        lastAction: 'spawning',
        lastPacketBytes: 0,
        arenaWs: null,
        openTimer: null
    };
}

function syncBots(forceReconnect = false) {
    clearSpawnTimer();

    if (!botController.started) {
        while (bots.length > 0) {
            const b = bots.pop();
            closeArenaSocket(b, true);
        }
        return;
    }

    const desired = Math.max(1, Math.min(200, Number(botController.targetAmount) || 25));

    while (bots.length > desired) {
        const removed = bots.pop();
        closeArenaSocket(removed, true);
    }

    const endpoint = normalizeArenaEndpoint(botController);
    const host = extractArenaHost(botController);

    if (!endpoint || !host) {
        logServer('Avvio bot senza SIP/arenaUrl: impossibile aprire socket verso l\'arena.');
        botController.lastArenaError = 'Missing SIP / arenaUrl';
    }

    for (const b of bots) {
        b.name = botController.name || 'ZeroTheLegend';
        if (endpoint && host && !isHostDnsPaused(host) && botController.arenaDnsStatus !== 'not_found') {
            if (forceReconnect || !b.arenaWs || b.endpoint !== endpoint) {
                connectBotToArena(b, endpoint, host);
            }
        } else if (host && isHostDnsPaused(host)) {
            b.lastAction = 'enotfound';
        }
    }

    if (bots.length < desired) {
        spawnTimer = setInterval(() => {
            if (!botController.started) {
                clearSpawnTimer();
                return;
            }

            const target = Math.max(1, Math.min(200, Number(botController.targetAmount) || 25));
            if (bots.length >= target) {
                clearSpawnTimer();
                broadcastState();
                return;
            }

            const toAdd = Math.min(SPAWN_BATCH_SIZE, target - bots.length);
            const currentEndpoint = normalizeArenaEndpoint(botController);
            const currentHost = extractArenaHost(botController);
            const dnsBlocked = !currentHost || isHostDnsPaused(currentHost) || (botController.arenaDnsStatus === 'not_found' && dnsPausedHost === currentHost);

            for (let i = 0; i < toAdd; i++) {
                const newBot = createBot(bots.length, botController.name);
                if (dnsBlocked) {
                    newBot.lastAction = currentHost ? 'enotfound' : 'no_sip';
                }
                bots.push(newBot);
                if (!dnsBlocked && currentEndpoint && currentHost) {
                    connectBotToArena(newBot, currentEndpoint, currentHost);
                }
            }

            broadcastState();
        }, SPAWN_INTERVAL_MS);
    }
}

function getPublicState() {
    const connectedArenaCount = bots.filter((b) => b.connected).length;
    return {
        started: botController.started,
        activeBots: bots.length,
        connectedArenaBots: connectedArenaCount,
        targetAmount: botController.targetAmount,
        botName: botController.name,
        targetSite: botController.targetSite,
        sip: botController.sip,
        arenaUrl: botController.arenaUrl,
        region: botController.region,
        gameMode: botController.gameMode,
        client: botController.client,
        arenaDnsStatus: botController.arenaDnsStatus,
        arenaResolvedIp: botController.arenaResolvedIp,
        lastArenaError: botController.lastArenaError,
        ai: botController.ai,
        vshield: botController.vshield,
        scatter: botController.scatter,
        mouse: { x: botController.mouseX, y: botController.mouseY },
        bots: bots.map((b) => ({
            id: b.id,
            name: b.name,
            x: Math.round(b.x),
            y: Math.round(b.y),
            mass: Math.round(b.mass),
            connected: b.connected,
            lastAction: b.lastAction
        }))
    };
}

function applyStartConfig(cmd, forceReconnect = false) {
    if (typeof cmd.name === 'string' && cmd.name.trim()) botController.name = cmd.name.trim();
    if (cmd.amount !== undefined) botController.targetAmount = Math.max(1, Math.min(200, parseInt(cmd.amount, 10) || 25));
    if (typeof cmd.site === 'string' && cmd.site.trim()) botController.targetSite = cmd.site.trim();
    if (typeof cmd.sip === 'string') botController.sip = cmd.sip.trim();
    if (typeof cmd.arenaUrl === 'string') botController.arenaUrl = cmd.arenaUrl.trim();
    if (typeof cmd.region === 'string') botController.region = cmd.region.trim();
    if (typeof cmd.gameMode === 'string') botController.gameMode = cmd.gameMode.trim();
    if (typeof cmd.client === 'string' && cmd.client.trim()) botController.client = cmd.client.trim();
    if (Number.isFinite(Number(cmd.sendIntervalMs))) {
        botController.sendIntervalMs = Math.max(20, Math.min(1000, Math.round(Number(cmd.sendIntervalMs))));
    }
    if (Number.isFinite(Number(cmd.pulseBurstCount))) {
        botController.pulseBurstCount = Math.max(1, Math.min(8, Math.round(Number(cmd.pulseBurstCount))));
    }
    if (cmd.arenaBounds && typeof cmd.arenaBounds === 'object') {
        if (Number.isFinite(Number(cmd.arenaBounds.minX))) botController.arenaBounds.minX = Number(cmd.arenaBounds.minX);
        if (Number.isFinite(Number(cmd.arenaBounds.maxX))) botController.arenaBounds.maxX = Number(cmd.arenaBounds.maxX);
        if (Number.isFinite(Number(cmd.arenaBounds.minY))) botController.arenaBounds.minY = Number(cmd.arenaBounds.minY);
        if (Number.isFinite(Number(cmd.arenaBounds.maxY))) botController.arenaBounds.maxY = Number(cmd.arenaBounds.maxY);
    }
    if (Number.isFinite(Number(cmd.x)) && Number.isFinite(Number(cmd.y))) {
        setFollowCoords(Number(cmd.x), Number(cmd.y));
    }

    if (!forceReconnect) {
        clearSpawnTimer();
        while (bots.length > 0) {
            const b = bots.pop();
            closeArenaSocket(b, true);
        }
    }

    const endpoint = normalizeArenaEndpoint(botController);
    const host = extractArenaHost(botController);
    if (forceReconnect && host && dnsPausedHost === host) {
        dnsPausedHost = '';
        dnsPausedUntil = 0;
    }

    botController.started = true;
    botController.lastArenaError = '';
    logServer('Comando start/respawn:', {
        name: botController.name,
        amount: botController.targetAmount,
        sip: botController.sip || '(nessun sip)',
        host: host || '(nessun host)',
        region: botController.region || '(nessuna)',
        gameMode: botController.gameMode || '(nessuna)',
        client: botController.client
    });

    syncBots(forceReconnect);
    broadcastState();

    runArenaDnsPreflight(host, endpoint, (resolved) => {
        if (!botController.started || !resolved) return;
        for (const b of bots) {
            if (!b.connected && (!b.arenaWs || b.endpoint !== endpoint)) {
                connectBotToArena(b, endpoint, host);
            }
        }
    });
}

function sendJson(res, status, payload) {
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end(JSON.stringify(payload));
}

function readJson(req) {
    return new Promise((resolve) => {
        let body = '';
        req.on('data', (chunk) => {
            body += chunk;
            if (body.length > 1e6) req.destroy();
        });
        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                resolve({});
            }
        });
        req.on('error', () => resolve({}));
    });
}

const server = http.createServer(async (req, res) => {
    if (req.method === 'OPTIONS') {
        res.writeHead(204, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type'
        });
        res.end();
        return;
    }

    const path = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && path === '/') {
        res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
        res.end('ZeroTheLegend Render Bot Server attivo.');
        return;
    }

    if (req.method === 'GET' && path === '/status') {
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    if (req.method === 'POST' && path === '/bots/start') {
        const data = await readJson(req);
        applyStartConfig(data, false);
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    if (req.method === 'POST' && path === '/bots/stop') {
        botController.started = false;
        botController.ai = false;
        botController.vshield = false;
        botController.scatter = false;
        syncBots(false);
        broadcastState();
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    if (req.method === 'POST' && path === '/bots/mode') {
        const data = await readJson(req);
        if (typeof data.ai === 'boolean') botController.ai = data.ai;
        if (typeof data.vshield === 'boolean') botController.vshield = data.vshield;
        if (typeof data.scatter === 'boolean') botController.scatter = data.scatter;
        broadcastState();
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    if (req.method === 'POST' && path === '/bots/mouse') {
        const data = await readJson(req);
        if (Number.isFinite(Number(data.x)) && Number.isFinite(Number(data.y))) {
            setFollowCoords(Number(data.x), Number(data.y));
        }
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
});

const wss = new WebSocket.Server({ server });

function applyCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.action === 'start') {
        applyStartConfig(cmd, false);
    } else if (cmd.action === 'respawn') {
        applyStartConfig(cmd, true);
    } else if (cmd.action === 'stop') {
        botController.started = false;
        botController.ai = false;
        botController.vshield = false;
        botController.scatter = false;
        logServer('Comando stop ricevuto');
        syncBots(false);
        broadcastState();
    } else if (cmd.action === 'mode') {
        if (typeof cmd.ai === 'boolean') botController.ai = cmd.ai;
        if (typeof cmd.vshield === 'boolean') botController.vshield = cmd.vshield;
        if (typeof cmd.scatter === 'boolean') botController.scatter = cmd.scatter;
        broadcastState();
    } else if (cmd.action === 'saveConfig' && cmd.config && typeof cmd.config === 'object') {
        if (typeof cmd.config.botsName === 'string' && cmd.config.botsName.trim()) {
            botController.name = cmd.config.botsName.trim();
        }
        if (cmd.config.botsAmount !== undefined) {
            botController.targetAmount = Math.max(1, Math.min(200, parseInt(cmd.config.botsAmount, 10) || 25));
        }
        if (Number.isFinite(Number(cmd.config.sendIntervalMs))) {
            botController.sendIntervalMs = Math.max(20, Math.min(1000, Math.round(Number(cmd.config.sendIntervalMs))));
        }
        if (Number.isFinite(Number(cmd.config.pulseBurstCount))) {
            botController.pulseBurstCount = Math.max(1, Math.min(8, Math.round(Number(cmd.config.pulseBurstCount))));
        }
        if (cmd.arenaBounds && typeof cmd.arenaBounds === 'object') {
            if (Number.isFinite(Number(cmd.arenaBounds.minX))) botController.arenaBounds.minX = Number(cmd.arenaBounds.minX);
            if (Number.isFinite(Number(cmd.arenaBounds.maxX))) botController.arenaBounds.maxX = Number(cmd.arenaBounds.maxX);
            if (Number.isFinite(Number(cmd.arenaBounds.minY))) botController.arenaBounds.minY = Number(cmd.arenaBounds.minY);
            if (Number.isFinite(Number(cmd.arenaBounds.maxY))) botController.arenaBounds.maxY = Number(cmd.arenaBounds.maxY);
        }
        if (botController.started) {
            syncBots(false);
        }
        broadcastState();
    } else if (cmd.action === 'mouse') {
        if (Number.isFinite(Number(cmd.x)) && Number.isFinite(Number(cmd.y))) {
            setFollowCoords(Number(cmd.x), Number(cmd.y));
        }
    } else if (cmd.action === 'split') {
        for (const b of bots) {
            b.mass = Math.max(25, Math.round(b.mass * 0.7));
            b.lastAction = 'split';
        }
        broadcastState();
    } else if (cmd.action === 'feed' || cmd.action === 'pulse') {
        for (const b of bots) {
            b.mass = Math.min(500, Math.round(b.mass + 10));
            b.lastAction = cmd.action;
        }
        broadcastState();
    }
}

function broadcastState() {
    const msg = JSON.stringify({ type: 'state', data: getPublicState() });
    for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
            try { client.send(msg); } catch {}
        }
    }
}

wss.on('connection', (ws) => {
    logServer('Client overlay connesso a Render WS');
    try {
        ws.send(JSON.stringify({ type: 'state', data: getPublicState() }));
    } catch {}

    ws.on('message', (raw) => {
        try {
            const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
            applyCommand(JSON.parse(text));
        } catch {}
    });
});

setInterval(() => {
    if (!botController.started || bots.length === 0) return;

    const spanX = Math.max(1, botController.arenaBounds.maxX - botController.arenaBounds.minX);
    const spanY = Math.max(1, botController.arenaBounds.maxY - botController.arenaBounds.minY);
    const centerX = (botController.arenaBounds.minX + botController.arenaBounds.maxX) / 2;
    const centerY = (botController.arenaBounds.minY + botController.arenaBounds.maxY) / 2;

    for (let i = 0; i < bots.length; i++) {
        const bot = bots[i];
        const spreadAngle = (i - (bots.length - 1) / 2) * 0.16;
        const spreadDist = 30 + (i % 5) * 14;

        let targetX = botController.mouseX + Math.cos(spreadAngle) * spreadDist;
        let targetY = botController.mouseY + Math.sin(spreadAngle) * spreadDist;

        if (botController.scatter) {
            const angle = i * 2.39996 + Date.now() * 0.0002;
            const radius = Math.min(spanX, spanY) * 0.35;
            targetX = centerX + Math.cos(angle) * radius;
            targetY = centerY + Math.sin(angle) * radius;
        } else if (botController.vshield) {
            const angle = Date.now() * 0.002 + (i * Math.PI * 2) / Math.max(1, bots.length);
            targetX = botController.mouseX + Math.cos(angle) * 165;
            targetY = botController.mouseY + Math.sin(angle) * 165;
        } else if (botController.ai) {
            const angle = Date.now() * 0.001 + i * 0.7;
            targetX = centerX + Math.cos(angle) * (spanX * 0.25);
            targetY = centerY + Math.sin(angle * 0.8) * (spanY * 0.25);
        }

        targetX = clampArenaX(targetX);
        targetY = clampArenaY(targetY);

        const dx = targetX - bot.x;
        const dy = targetY - bot.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) {
            const step = Math.min(dist, 28);
            bot.x = clampArenaX(bot.x + (dx / dist) * step);
            bot.y = clampArenaY(bot.y + (dy / dist) * step);
        }
    }
}, 1000 / TICK_RATE);

setInterval(() => {
    if (botController.started && wss.clients.size > 0) {
        broadcastState();
    }
}, 250);

server.listen(PORT, () => {
    logServer(`ZeroTheLegend Render Bot Server attivo su porta ${PORT}`);
});

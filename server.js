const http = require('http');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const MAP_SIZE = 6000;
const TICK_RATE = 20;

const botController = {
    started: false,
    name: 'ZeroTheLegend',
    targetAmount: 25,
    targetSite: 'agar.io',
    ai: false,
    vshield: false,
    mouseX: MAP_SIZE / 2,
    mouseY: MAP_SIZE / 2,
    hasCustomMouse: false,
    playerAlive: false,
    playerName: ''
};

const bots = [];

function clampCoord(val, fallback = MAP_SIZE / 2) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(0, Math.min(MAP_SIZE, Math.round(n)));
}

function setFollowCoords(x, y) {
    botController.mouseX = clampCoord(x, botController.mouseX);
    botController.mouseY = clampCoord(y, botController.mouseY);
    botController.hasCustomMouse = true;
}

function createBot(index, name) {
    const baseX = botController.hasCustomMouse
        ? clampCoord(botController.mouseX + (Math.random() - 0.5) * 260)
        : Math.random() * MAP_SIZE;
    const baseY = botController.hasCustomMouse
        ? clampCoord(botController.mouseY + (Math.random() - 0.5) * 260)
        : Math.random() * MAP_SIZE;

    return {
        id: `bot_${index}_${Math.random().toString(36).slice(2, 6)}`,
        name: name || 'ZeroTheLegend',
        x: baseX,
        y: baseY,
        mass: 50,
        lastAction: ''
    };
}

function syncBots() {
    if (!botController.started) {
        bots.length = 0;
        return;
    }
    const desired = Math.max(1, Math.min(200, Number(botController.targetAmount) || 25));
    while (bots.length > desired) bots.pop();
    while (bots.length < desired) {
        bots.push(createBot(bots.length, botController.name));
    }
    for (const b of bots) {
        b.name = botController.name || 'ZeroTheLegend';
    }
}

function getPublicState() {
    return {
        started: botController.started,
        activeBots: bots.length,
        targetAmount: botController.targetAmount,
        botName: botController.name,
        targetSite: botController.targetSite,
        ai: botController.ai,
        vshield: botController.vshield,
        mouse: { x: botController.mouseX, y: botController.mouseY },
        bots: bots.map((b) => ({
            id: b.id,
            name: b.name,
            x: Math.round(b.x),
            y: Math.round(b.y),
            mass: Math.round(b.mass)
        }))
    };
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
        if (typeof data.name === 'string' && data.name.trim()) botController.name = data.name.trim();
        if (data.amount !== undefined) botController.targetAmount = Math.max(1, Math.min(200, parseInt(data.amount, 10) || 25));
        if (typeof data.site === 'string' && data.site.trim()) botController.targetSite = data.site.trim();
        if (Number.isFinite(data.x) && Number.isFinite(data.y)) setFollowCoords(data.x, data.y);
        botController.started = true;
        syncBots();
        broadcastState();
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    if (req.method === 'POST' && path === '/bots/stop') {
        botController.started = false;
        botController.ai = false;
        botController.vshield = false;
        syncBots();
        broadcastState();
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    if (req.method === 'POST' && path === '/bots/mode') {
        const data = await readJson(req);
        if (typeof data.ai === 'boolean') botController.ai = data.ai;
        if (typeof data.vshield === 'boolean') botController.vshield = data.vshield;
        broadcastState();
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    if (req.method === 'POST' && path === '/bots/mouse') {
        const data = await readJson(req);
        if (Number.isFinite(data.x) && Number.isFinite(data.y)) setFollowCoords(data.x, data.y);
        sendJson(res, 200, { ok: true, ...getPublicState() });
        return;
    }

    sendJson(res, 404, { ok: false, error: 'Not found' });
});

const wss = new WebSocket.Server({ server });

function applyCommand(cmd) {
    if (!cmd || typeof cmd !== 'object') return;
    if (cmd.action === 'start') {
        if (typeof cmd.name === 'string' && cmd.name.trim()) botController.name = cmd.name.trim();
        if (cmd.amount !== undefined) botController.targetAmount = Math.max(1, Math.min(200, parseInt(cmd.amount, 10) || 25));
        if (typeof cmd.site === 'string' && cmd.site.trim()) botController.targetSite = cmd.site.trim();
        if (Number.isFinite(cmd.x) && Number.isFinite(cmd.y)) setFollowCoords(cmd.x, cmd.y);
        botController.started = true;
        syncBots();
        broadcastState();
    } else if (cmd.action === 'stop') {
        botController.started = false;
        botController.ai = false;
        botController.vshield = false;
        syncBots();
        broadcastState();
    } else if (cmd.action === 'mode') {
        if (typeof cmd.ai === 'boolean') botController.ai = cmd.ai;
        if (typeof cmd.vshield === 'boolean') botController.vshield = cmd.vshield;
        broadcastState();
    } else if (cmd.action === 'mouse') {
        if (Number.isFinite(cmd.x) && Number.isFinite(cmd.y)) {
            setFollowCoords(cmd.x, cmd.y);
        }
    } else if (cmd.action === 'split') {
        for (const b of bots) {
            b.mass = Math.max(25, Math.round(b.mass * 0.7));
            b.lastAction = 'split';
        }
        broadcastState();
    } else if (cmd.action === 'feed') {
        for (const b of bots) {
            b.mass = Math.min(500, Math.round(b.mass + 10));
            b.lastAction = 'feed';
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

    for (let i = 0; i < bots.length; i++) {
        const bot = bots[i];
        const spreadAngle = (i - (bots.length - 1) / 2) * 0.16;
        const spreadDist = 30 + (i % 5) * 14;

        let targetX = botController.mouseX + Math.cos(spreadAngle) * spreadDist;
        let targetY = botController.mouseY + Math.sin(spreadAngle) * spreadDist;

        if (botController.vshield) {
            const angle = Date.now() * 0.002 + (i * Math.PI * 2) / Math.max(1, bots.length);
            targetX = botController.mouseX + Math.cos(angle) * 165;
            targetY = botController.mouseY + Math.sin(angle) * 165;
        } else if (botController.ai) {
            const angle = Date.now() * 0.001 + i * 0.7;
            targetX = ((Math.cos(angle) + 1) * 0.5) * MAP_SIZE;
            targetY = ((Math.sin(angle * 0.8) + 1) * 0.5) * MAP_SIZE;
        }

        targetX = clampCoord(targetX);
        targetY = clampCoord(targetY);

        const dx = targetX - bot.x;
        const dy = targetY - bot.y;
        const dist = Math.hypot(dx, dy);
        if (dist > 1) {
            const step = Math.min(dist, 14);
            bot.x = clampCoord(bot.x + (dx / dist) * step);
            bot.y = clampCoord(bot.y + (dy / dist) * step);
        }
    }
}, 1000 / TICK_RATE);

setInterval(() => {
    if (botController.started && wss.clients.size > 0) {
        broadcastState();
    }
}, 250);

server.listen(PORT, () => {
    console.log(`ZeroTheLegend Render Bot Server attivo su porta ${PORT}`);
});

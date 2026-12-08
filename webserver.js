const http = require('http');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const MAP_SIZE = 6000;
const TICK_RATE = 20;

const botController = {
    started: false,
    name: 'ZeroLegend',
    targetAmount: 25,
    targetSite: 'custom', // 'custom' | 'agar.io' | 'delt.io'
    ai: false,
    vshield: false,
    mouseX: MAP_SIZE / 2,
    mouseY: MAP_SIZE / 2,
    playerAlive: false,
    playerName: ''
};

const bots = [];

function createBotEntity(index, name) {
    return {
        id: `bot_${Date.now()}_${index}_${Math.random().toString(36).slice(2, 6)}`,
        name: name || 'ZeroLegend',
        x: Math.random() * MAP_SIZE,
        y: Math.random() * MAP_SIZE,
        mass: 50,
        vx: 0,
        vy: 0
    };
}

function syncBots() {
    if (!botController.started) {
        bots.length = 0;
        return;
    }
    const desired = Math.max(1, Math.min(200, Number(botController.targetAmount) || 25));
    while (bots.length > desired) {
        bots.pop();
    }
    while (bots.length < desired) {
        bots.push(createBotEntity(bots.length, botController.name));
    }
    for (const b of bots) {
        b.name = botController.name || 'ZeroLegend';
    }
}

function getStatusPayload() {
    return {
        ok: true,
        server: 'ZeroTheLegend WebServer',
        note: 'Controllo bot attivo sul server; non connesso ai server ufficiali di agar.io o delt.io',
        started: botController.started,
        activeBots: bots.length,
        targetAmount: botController.targetAmount,
        botName: botController.name,
        targetSite: botController.targetSite,
        ai: botController.ai,
        vshield: botController.vshield,
        mouse: { x: botController.mouseX, y: botController.mouseY },
        player: {
            alive: botController.playerAlive,
            name: botController.playerName
        }
    };
}

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
        'Access-Control-Allow-Headers': 'Content-Type'
    });
    res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
    return new Promise((resolve) => {
        let raw = '';
        req.on('data', (chunk) => {
            raw += chunk;
            if (raw.length > 1e6) req.destroy();
        });
        req.on('end', () => {
            try {
                resolve(raw ? JSON.parse(raw) : {});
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

    const urlPath = (req.url || '/').split('?')[0];

    if (req.method === 'GET' && urlPath === '/') {
        res.writeHead(200, {
            'Content-Type': 'text/plain; charset=utf-8',
            'Access-Control-Allow-Origin': '*'
        });
        res.end('ZeroTheLegend WebServer attivo.');
        return;
    }

    if (req.method === 'GET' && urlPath === '/status') {
        sendJson(res, 200, getStatusPayload());
        return;
    }

    if (req.method === 'POST' && urlPath === '/bots/start') {
        const body = await readJsonBody(req);
        if (typeof body.name === 'string' && body.name.trim()) {
            botController.name = body.name.trim();
        }
        if (body.amount !== undefined) {
            botController.targetAmount = Math.max(1, Math.min(200, parseInt(body.amount, 10) || 25));
        }
        if (typeof body.site === 'string' && body.site.trim()) {
            botController.targetSite = body.site.trim();
        }
        botController.started = true;
        syncBots();
        broadcastState();
        sendJson(res, 200, getStatusPayload());
        return;
    }

    if (req.method === 'POST' && urlPath === '/bots/stop') {
        botController.started = false;
        botController.ai = false;
        botController.vshield = false;
        syncBots();
        broadcastState();
        sendJson(res, 200, getStatusPayload());
        return;
    }

    if (req.method === 'POST' && urlPath === '/bots/mode') {
        const body = await readJsonBody(req);
        if (typeof body.ai === 'boolean') botController.ai = body.ai;
        if (typeof body.vshield === 'boolean') botController.vshield = body.vshield;
        broadcastState();
        sendJson(res, 200, getStatusPayload());
        return;
    }

    if (req.method === 'POST' && urlPath === '/bots/mouse') {
        const body = await readJsonBody(req);
        if (Number.isFinite(body.x)) botController.mouseX = Math.round(body.x);
        if (Number.isFinite(body.y)) botController.mouseY = Math.round(body.y);
        sendJson(res, 200, getStatusPayload());
        return;
    }

    sendJson(res, 404, { ok: false, error: 'Endpoint non trovato' });
});

const wss = new WebSocket.Server({ server });

function broadcastState() {
    const msg = JSON.stringify({ type: 'state', data: getStatusPayload() });
    for (const client of wss.clients) {
        if (client.readyState === WebSocket.OPEN) {
            try { client.send(msg); } catch {}
        }
    }
}

wss.on('connection', (ws) => {
    try {
        ws.send(JSON.stringify({ type: 'state', data: getStatusPayload() }));
    } catch {}

    ws.on('message', (raw) => {
        try {
            const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
            const cmd = JSON.parse(text);
            if (cmd.action === 'start') {
                if (typeof cmd.name === 'string' && cmd.name.trim()) botController.name = cmd.name.trim();
                if (cmd.amount !== undefined) {
                    botController.targetAmount = Math.max(1, Math.min(200, parseInt(cmd.amount, 10) || 25));
                }
                if (typeof cmd.site === 'string' && cmd.site.trim()) botController.targetSite = cmd.site.trim();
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
                if (Number.isFinite(cmd.x)) botController.mouseX = Math.round(cmd.x);
                if (Number.isFinite(cmd.y)) botController.mouseY = Math.round(cmd.y);
            }
        } catch {}
    });
});

setInterval(() => {
    if (!botController.started || bots.length === 0) return;

    for (let i = 0; i < bots.length; i++) {
        const bot = bots[i];
        let targetX = botController.mouseX;
        let targetY = botController.mouseY;

        if (botController.vshield) {
            const angle = Date.now() * 0.002 + (i * Math.PI * 2) / Math.max(1, bots.length);
            const radius = 160;
            targetX = botController.mouseX + Math.cos(angle) * radius;
            targetY = botController.mouseY + Math.sin(angle) * radius;
        } else if (botController.ai) {
            const angle = Date.now() * 0.001 + i * 0.7;
            targetX = ((Math.cos(angle) + 1) * 0.5) * MAP_SIZE;
            targetY = ((Math.sin(angle * 0.8) + 1) * 0.5) * MAP_SIZE;
        }

        const dx = targetX - bot.x;
        const dy = targetY - bot.y;
        const dist = Math.hypot(dx, dy) || 1;
        const speed = 8;

        bot.x = Math.max(0, Math.min(MAP_SIZE, bot.x + (dx / dist) * Math.min(dist, speed)));
        bot.y = Math.max(0, Math.min(MAP_SIZE, bot.y + (dy / dist) * Math.min(dist, speed)));
    }
}, 1000 / TICK_RATE);

server.listen(PORT, () => {
    console.log(`ZeroTheLegend WebServer attivo su porta ${PORT}`);
});
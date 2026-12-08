const http = require('http');
const WebSocket = require('ws');

const PORT = process.env.PORT || 8080;
const MAP_SIZE = 6000;
const TICK_RATE = 20;

const server = http.createServer((req, res) => {
    res.writeHead(200, {
        'Content-Type': 'text/plain; charset=utf-8',
        'Access-Control-Allow-Origin': '*'
    });
    res.end('Agar Clone Server (Protocollo 23 + Render Bot Spawner) attivo.');
});

const wss = new WebSocket.Server({ server });

// 0 = FFA, 1 = Teams, 2 = Experimental
let currentMode = 0;

let nextNodeId = 1;
const clients = new Map();
const nodes = new Map();
const foods = [];
const viruses = [];
const motherCells = [];
const bots = [];

const botController = {
    started: false,
    name: 'ZeroLegend',
    targetAmount: 20,
    serverUrl: '',
    ai: false,
    vshield: false,
    mouseX: MAP_SIZE / 2,
    mouseY: MAP_SIZE / 2,
    quadrant: null,
    playerAlive: false,
    playerName: ''
};

const TEAM_COLORS = [
    { r: 231, g: 76, b: 60 },   // 0: Rosso
    { r: 46, g: 204, b: 113 },  // 1: Verde
    { r: 52, g: 152, b: 219 }   // 2: Blu
];

const BOT_NAMES = [
    'Alpha', 'Viper', 'Shadow', 'Titan', 'Nova', 'Ghost',
    'Rex', 'Blaze', 'Apex', 'Zeus', 'Atlas', 'Kira'
];

function randColor() {
    return {
        r: Math.floor(Math.random() * 200) + 45,
        g: Math.floor(Math.random() * 200) + 45,
        b: Math.floor(Math.random() * 200) + 45
    };
}

function massToRadius(mass) {
    return Math.sqrt((mass * 100) / Math.PI);
}

function spawnFood(x, y, mass = 3, color = null, type = 1) {
    const id = nextNodeId++;
    const f = {
        id,
        type, // 1 = cibo, 3 = massa espulsa
        x: x !== undefined ? x : Math.random() * MAP_SIZE,
        y: y !== undefined ? y : Math.random() * MAP_SIZE,
        mass,
        vx: 0,
        vy: 0,
        get radius() { return massToRadius(this.mass); },
        color: color || randColor(),
        name: '',
        skin: ''
    };
    foods.push(f);
    nodes.set(id, f);
    return f;
}

function spawnVirus(x, y, vx = 0, vy = 0) {
    const id = nextNodeId++;
    const v = {
        id,
        type: 2, // Virus verde
        x: x !== undefined ? x : Math.random() * (MAP_SIZE - 400) + 200,
        y: y !== undefined ? y : Math.random() * (MAP_SIZE - 400) + 200,
        mass: 100,
        vx,
        vy,
        fedCount: 0,
        get radius() { return massToRadius(this.mass); },
        color: { r: 51, g: 255, b: 51 },
        name: '',
        skin: ''
    };
    viruses.push(v);
    nodes.set(id, v);
    return v;
}

function spawnMotherCell() {
    const id = nextNodeId++;
    const m = {
        id,
        type: 4, // Mothercell Experimental
        x: Math.random() * (MAP_SIZE - 600) + 300,
        y: Math.random() * (MAP_SIZE - 600) + 300,
        mass: 220,
        get radius() { return massToRadius(this.mass); },
        color: { r: 206, g: 51, b: 51 },
        name: '',
        skin: ''
    };
    motherCells.push(m);
    nodes.set(id, m);
}

function initWorld() {
    nodes.clear();
    foods.length = 0;
    viruses.length = 0;
    motherCells.length = 0;

    for (const c of clients.values()) c.cells = [];
    for (const b of bots) b.cells = [];

    for (let i = 0; i < 650; i++) spawnFood();
    for (let i = 0; i < 28; i++) spawnVirus();

    if (currentMode === 2) {
        for (let i = 0; i < 8; i++) spawnMotherCell();
    }

    if (botController.started) {
        syncBotsCount();
    }
}

function createBot(customName) {
    const team = Math.floor(Math.random() * 3);
    const bot = {
        isBot: true,
        name: customName || BOT_NAMES[Math.floor(Math.random() * BOT_NAMES.length)],
        skin: '',
        team,
        cells: [],
        mouseX: MAP_SIZE / 2,
        mouseY: MAP_SIZE / 2
    };
    bots.push(bot);
    spawnEntity(bot);
    return bot;
}

function clearControlledBots() {
    for (const b of bots) {
        for (const c of b.cells) nodes.delete(c.id);
        b.cells = [];
    }
    bots.length = 0;
}

function syncBotsCount() {
    if (!botController.started) {
        clearControlledBots();
        return;
    }
    const desired = Math.max(1, Math.min(200, Number(botController.targetAmount) || 20));
    while (bots.length > desired) {
        const removed = bots.pop();
        if (removed) {
            for (const c of removed.cells) nodes.delete(c.id);
            removed.cells = [];
        }
    }
    while (bots.length < desired) {
        createBot(botController.name || 'ZeroLegend');
    }
    for (const b of bots) {
        b.name = botController.name || 'ZeroLegend';
        for (const c of b.cells) c.name = b.name;
        if (b.cells.length === 0) spawnEntity(b);
    }
}

function sendBotStatePacket(ws, opcode, text = '') {
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    if (opcode === 1) {
        const buf = new ArrayBuffer(1);
        new DataView(buf).setUint8(0, 1);
        try { ws.send(buf); } catch {}
        return;
    }
    const encoded = new TextEncoder().encode(text);
    const buf = new ArrayBuffer(1 + encoded.length + 1);
    const view = new DataView(buf);
    view.setUint8(0, 0);
    for (let i = 0; i < encoded.length; i++) view.setUint8(1 + i, encoded[i]);
    view.setUint8(1 + encoded.length, 0);
    try { ws.send(buf); } catch {}
}

function broadcastBotState() {
    const label = botController.started ? `${bots.length}/${botController.targetAmount}` : 'Stopped';
    for (const client of clients.values()) {
        sendBotStatePacket(client.ws, botController.started ? 0 : 1, label);
    }
}

function spawnEntity(owner) {
    if (owner.cells.length > 0) return;
    if (currentMode === 1 && (owner.team === undefined || owner.team < 0 || owner.team > 2)) {
        owner.team = Math.floor(Math.random() * 3);
    }
    const x = Math.random() * (MAP_SIZE - 600) + 300;
    const y = Math.random() * (MAP_SIZE - 600) + 300;
    createCell(owner, x, y, 50);
}

function createCell(owner, x, y, mass) {
    const id = nextNodeId++;
    let color;
    if (currentMode === 1) {
        color = TEAM_COLORS[owner.team % 3];
    } else if (owner.cells.length > 0) {
        color = owner.cells[0].color;
    } else {
        color = randColor();
    }

    const cell = {
        id,
        type: 0,
        x,
        y,
        mass,
        vx: 0,
        vy: 0,
        mergeTimer: 0,
        get radius() { return massToRadius(this.mass); },
        color,
        name: owner.name,
        skin: owner.skin || '',
        owner
    };
    owner.cells.push(cell);
    nodes.set(id, cell);

    if (!owner.isBot && owner.ws && owner.ws.readyState === WebSocket.OPEN) {
        const buf = new ArrayBuffer(5);
        const view = new DataView(buf);
        view.setUint8(0, 32);
        view.setUint32(1, id, true);
        try {
            owner.ws.send(buf);
        } catch {}
    }
    return cell;
}

function splitEntity(owner) {
    const snapshot = [...owner.cells];
    for (const cell of snapshot) {
        if (cell.mass >= 55 && owner.cells.length < 16) {
            const half = cell.mass / 2;
            cell.mass = half;
            const mergeTicks = Math.floor((30 + half * 0.0233) * TICK_RATE);
            cell.mergeTimer = mergeTicks;

            const angle = Math.atan2(owner.mouseY - cell.y, owner.mouseX - cell.x);
            const sc = createCell(
                owner,
                cell.x + Math.cos(angle) * cell.radius,
                cell.y + Math.sin(angle) * cell.radius,
                half
            );
            sc.vx = Math.cos(angle) * 42;
            sc.vy = Math.sin(angle) * 42;
            sc.mergeTimer = mergeTicks;
        }
    }
}

function ejectEntityMass(owner) {
    for (const cell of owner.cells) {
        if (cell.mass >= 42) {
            cell.mass -= 14;
            const angle = Math.atan2(owner.mouseY - cell.y, owner.mouseX - cell.x);
            const f = spawnFood(
                cell.x + Math.cos(angle) * (cell.radius + 14),
                cell.y + Math.sin(angle) * (cell.radius + 14),
                12,
                cell.color,
                3
            );
            f.vx = Math.cos(angle) * 32;
            f.vy = Math.sin(angle) * 32;
        }
    }
}

function toDataView(rawData) {
    if (rawData instanceof ArrayBuffer) {
        return new DataView(rawData);
    }
    if (Array.isArray(rawData)) {
        const total = rawData.reduce((acc, part) => acc + part.byteLength, 0);
        const merged = new Uint8Array(total);
        let pos = 0;
        for (const part of rawData) {
            const view = new Uint8Array(part.buffer || part, part.byteOffset || 0, part.byteLength);
            merged.set(view, pos);
            pos += view.byteLength;
        }
        return new DataView(merged.buffer);
    }
    if (ArrayBuffer.isView(rawData)) {
        return new DataView(rawData.buffer, rawData.byteOffset, rawData.byteLength);
    }
    return new DataView(new ArrayBuffer(0));
}

function readUtf8CString(view, startOffset = 1) {
    const bytes = [];
    for (let i = startOffset; i < view.byteLength; i++) {
        const b = view.getUint8(i);
        if (b === 0) break;
        bytes.push(b);
    }
    return new TextDecoder('utf-8').decode(new Uint8Array(bytes));
}

function handleBotCommand(ws, view, op) {
    if (op === 0) {
        const bytes = [];
        let idx = 1;
        while (idx < view.byteLength && view.getUint8(idx) !== 0) {
            bytes.push(view.getUint8(idx++));
        }
        idx++;

        const nameBytes = [];
        while (idx < view.byteLength && view.getUint8(idx) !== 0) {
            nameBytes.push(view.getUint8(idx++));
        }
        idx++;

        const amount = idx + 1 < view.byteLength ? view.getUint16(idx, true) : 20;
        botController.serverUrl = new TextDecoder('utf-8').decode(new Uint8Array(bytes));
        botController.name = new TextDecoder('utf-8').decode(new Uint8Array(nameBytes)) || 'ZeroLegend';
        botController.targetAmount = Math.max(1, Math.min(200, amount || 20));
        botController.started = true;
        syncBotsCount();
        broadcastBotState();
        return true;
    }

    if (op === 1) {
        botController.started = false;
        botController.ai = false;
        botController.vshield = false;
        clearControlledBots();
        sendBotStatePacket(ws, 1);
        return true;
    }

    if (op === 2 && view.byteLength >= 3) {
        const modeType = view.getUint8(1);
        const flag = view.getUint8(2) !== 0;
        if (modeType === 1) botController.ai = flag;
        if (modeType === 2) botController.vshield = flag;
        return true;
    }

    if (op === 3) {
        for (const b of bots) ejectEntityMass(b);
        return true;
    }

    if (op === 4) {
        for (const b of bots) splitEntity(b);
        return true;
    }

    if (op === 5 && view.byteLength >= 9) {
        botController.mouseX = view.getInt32(1, true);
        botController.mouseY = view.getInt32(5, true);
        return true;
    }

    if (op === 6 && view.byteLength >= 2) {
        botController.playerAlive = view.getUint8(1) !== 0;
        botController.playerName = readUtf8CString(view, 2);
        return true;
    }

    if (op === 7 && view.byteLength >= 2) {
        botController.quadrant = view.getUint8(1);
        return true;
    }

    return false;
}

function getPrimaryPlayerCell() {
    for (const client of clients.values()) {
        if (client.cells.length > 0) {
            return client.cells.reduce((best, cur) => (cur.mass > best.mass ? cur : best), client.cells[0]);
        }
    }
    return null;
}

function updateBotTarget(bot, botIndex, totalBots, playerCell, allCells) {
    const main = bot.cells[0];
    if (!main) return;

    if (botController.vshield && playerCell) {
        let closestThreat = null;
        let minThreatDist = 1400;

        for (const other of allCells) {
            if (!other || other.owner?.isBot || other.owner === playerCell.owner) continue;
            if (other.mass > playerCell.mass * 1.15) {
                const d = Math.hypot(other.x - playerCell.x, other.y - playerCell.y);
                if (d < minThreatDist) {
                    minThreatDist = d;
                    closestThreat = other;
                }
            }
        }

        if (!closestThreat) {
            for (const v of viruses) {
                const d = Math.hypot(v.x - playerCell.x, v.y - playerCell.y);
                if (d < minThreatDist) {
                    minThreatDist = d;
                    closestThreat = v;
                }
            }
        }

        if (closestThreat) {
            const angle = Math.atan2(closestThreat.y - playerCell.y, closestThreat.x - playerCell.x);
            const spread = (botIndex - (totalBots - 1) / 2) * 0.22;
            const shieldDist = Math.max(120, Math.min(340, playerCell.radius + main.radius + 95));
            bot.mouseX = playerCell.x + Math.cos(angle + spread) * shieldDist;
            bot.mouseY = playerCell.y + Math.sin(angle + spread) * shieldDist;
            return;
        }

        const orbitAngle = Date.now() * 0.0018 + botIndex * ((Math.PI * 2) / Math.max(1, totalBots));
        const orbitRadius = playerCell.radius + main.radius + 110;
        bot.mouseX = playerCell.x + Math.cos(orbitAngle) * orbitRadius;
        bot.mouseY = playerCell.y + Math.sin(orbitAngle) * orbitRadius;
        return;
    }

    if (botController.ai) {
        let target = foods[0];
        let minDist = Infinity;
        for (let i = 0; i < 50; i++) {
            const f = foods[Math.floor(Math.random() * foods.length)];
            if (!f) continue;
            const d = Math.hypot(f.x - main.x, f.y - main.y);
            if (d < minDist) {
                minDist = d;
                target = f;
            }
        }
        if (target) {
            bot.mouseX = target.x;
            bot.mouseY = target.y;
        }
        return;
    }

    bot.mouseX = botController.mouseX;
    bot.mouseY = botController.mouseY;
}

wss.on('connection', (ws) => {
    ws.binaryType = 'arraybuffer';
    let packets = 0;
    const rateTimer = setInterval(() => { packets = 0; }, 1000);

    const client = {
        ws,
        isBot: false,
        cells: [],
        mouseX: MAP_SIZE / 2,
        mouseY: MAP_SIZE / 2,
        name: 'Ospite',
        skin: '',
        team: Math.floor(Math.random() * 3)
    };
    clients.set(ws, client);

    if (botController.started) {
        sendBotStatePacket(ws, 0, `${bots.length}/${botController.targetAmount}`);
    }

    ws.on('message', (data) => {
        packets++;
        if (packets > 140) {
            ws.close(1008, 'Rate limit');
            return;
        }

        const view = toDataView(data);
        if (view.byteLength === 0) return;
        const op = view.getUint8(0);

        if (op === 254) {
            const buf = new ArrayBuffer(33);
            const v = new DataView(buf);
            v.setUint8(0, 64);
            v.setFloat64(1, 0, true);
            v.setFloat64(9, 0, true);
            v.setFloat64(17, MAP_SIZE, true);
            v.setFloat64(25, MAP_SIZE, true);
            try {
                ws.send(buf);
            } catch {}
        } else if (op === 2 && view.byteLength >= 2 && view.byteLength <= 3) {
            if (view.byteLength === 3) {
                handleBotCommand(ws, view, op);
            } else {
                const newMode = view.getUint8(1);
                if ([0, 1, 2].includes(newMode) && newMode !== currentMode) {
                    currentMode = newMode;
                    initWorld();
                }
            }
        } else if (op === 3 && view.byteLength === 2) {
            const chosenTeam = view.getUint8(1);
            if (chosenTeam === 0 || chosenTeam === 1 || chosenTeam === 2) {
                client.team = chosenTeam;
            } else {
                client.team = Math.floor(Math.random() * 3);
            }
        } else if (op === 0) {
            let hasNullAscii = false;
            for (let i = 1; i < Math.min(view.byteLength, 128); i++) {
                if (view.getUint8(i) === 0) {
                    hasNullAscii = true;
                    break;
                }
            }
            if (hasNullAscii && view.byteLength >= 4 && view.getUint8(view.byteLength - 3) === 0) {
                handleBotCommand(ws, view, op);
                return;
            }

            let raw = '';
            for (let i = 1; i + 1 < view.byteLength; i += 2) {
                const c = view.getUint16(i, true);
                if (c === 0) break;
                raw += String.fromCharCode(c);
            }
            const match = raw.match(/^<([^>]+)>(.*)$/);
            if (match) {
                client.skin = match[1].toLowerCase().trim();
                client.name = match[2].trim() || 'Ospite';
            } else {
                client.skin = '';
                client.name = raw.trim() || 'Ospite';
            }
            spawnEntity(client);
        } else if (op === 16 && view.byteLength >= 9) {
            client.mouseX = view.getInt32(1, true);
            client.mouseY = view.getInt32(5, true);
            if (!botController.started || (!botController.ai && !botController.vshield)) {
                botController.mouseX = client.mouseX;
                botController.mouseY = client.mouseY;
            }
        } else if (op === 17) {
            splitEntity(client);
        } else if (op === 21) {
            ejectEntityMass(client);
        } else if ([1, 4, 5, 6, 7].includes(op)) {
            handleBotCommand(ws, view, op);
        }
    });

    ws.on('close', () => {
        clearInterval(rateTimer);
        for (const c of client.cells) nodes.delete(c.id);
        client.cells = [];
        clients.delete(ws);
    });
});

initWorld();

setInterval(() => {
    if (botController.started) syncBotsCount();

    const eatenIds = [];
    const allOwners = [...clients.values(), ...bots];
    const allCells = [];

    for (const owner of allOwners) {
        for (const c of owner.cells) allCells.push(c);
    }

    const primaryPlayer = getPrimaryPlayerCell();

    for (let idx = 0; idx < bots.length; idx++) {
        const bot = bots[idx];
        if (bot.cells.length === 0) spawnEntity(bot);
        updateBotTarget(bot, idx, bots.length, primaryPlayer, allCells);
    }

    for (const f of foods) {
        if (Math.abs(f.vx) > 0.1 || Math.abs(f.vy) > 0.1) {
            f.x = Math.max(f.radius, Math.min(MAP_SIZE - f.radius, f.x + f.vx));
            f.y = Math.max(f.radius, Math.min(MAP_SIZE - f.radius, f.y + f.vy));
            f.vx *= 0.85;
            f.vy *= 0.85;
        }
    }

    for (const v of viruses) {
        if (Math.abs(v.vx) > 0.1 || Math.abs(v.vy) > 0.1) {
            v.x = Math.max(v.radius, Math.min(MAP_SIZE - v.radius, v.x + v.vx));
            v.y = Math.max(v.radius, Math.min(MAP_SIZE - v.radius, v.y + v.vy));
            v.vx *= 0.88;
            v.vy *= 0.88;
        }
    }

    if (currentMode === 2) {
        for (const m of motherCells) {
            if (foods.length < 900 && Math.random() < 0.35) {
                const a = Math.random() * Math.PI * 2;
                const f = spawnFood(m.x + Math.cos(a) * m.radius, m.y + Math.sin(a) * m.radius, 3);
                f.vx = Math.cos(a) * 12;
                f.vy = Math.sin(a) * 12;
            }
        }
    }

    allCells.length = 0;
    for (const owner of allOwners) {
        for (const c of owner.cells) {
            if (c.mergeTimer > 0) c.mergeTimer--;
            if (c.mass > 100) c.mass -= c.mass * 0.00018;

            const dx = owner.mouseX - c.x;
            const dy = owner.mouseY - c.y;
            const dist = Math.hypot(dx, dy);
            const speed = Math.max(2.2, 14 * Math.pow(c.mass, -0.22));

            if (dist > 1) {
                c.x += (dx / dist) * Math.min(dist, speed);
                c.y += (dy / dist) * Math.min(dist, speed);
            }
            c.x += c.vx;
            c.y += c.vy;
            c.vx *= 0.85;
            c.vy *= 0.85;

            c.x = Math.max(c.radius, Math.min(MAP_SIZE - c.radius, c.x));
            c.y = Math.max(c.radius, Math.min(MAP_SIZE - c.radius, c.y));
            allCells.push(c);
        }
    }

    for (const c of allCells) {
        for (let i = foods.length - 1; i >= 0; i--) {
            const f = foods[i];
            if (Math.hypot(c.x - f.x, c.y - f.y) < c.radius) {
                c.mass += f.mass;
                eatenIds.push({ eater: c.id, eaten: f.id });
                nodes.delete(f.id);
                foods.splice(i, 1);
                if (f.type === 1) spawnFood();
            }
        }
    }

    for (let vi = viruses.length - 1; vi >= 0; vi--) {
        const v = viruses[vi];
        for (let fi = foods.length - 1; fi >= 0; fi--) {
            const f = foods[fi];
            if (f.type === 3 && Math.hypot(v.x - f.x, v.y - f.y) < v.radius) {
                eatenIds.push({ eater: v.id, eaten: f.id });
                nodes.delete(f.id);
                foods.splice(fi, 1);
                v.fedCount++;
                const angle = Math.atan2(f.vy, f.vx);
                if (currentMode === 2) {
                    v.vx = Math.cos(angle) * 28;
                    v.vy = Math.sin(angle) * 28;
                } else if (v.fedCount >= 7) {
                    v.fedCount = 0;
                    spawnVirus(v.x, v.y, Math.cos(angle) * 35, Math.sin(angle) * 35);
                }
            }
        }

        for (const c of allCells) {
            if (c.mass > v.mass * 1.25 && Math.hypot(c.x - v.x, c.y - v.y) < c.radius - v.radius * 0.3) {
                eatenIds.push({ eater: c.id, eaten: v.id });
                nodes.delete(v.id);
                viruses.splice(vi, 1);
                spawnVirus();

                const owner = c.owner;
                const pieces = Math.min(8, 16 - owner.cells.length);
                if (pieces > 0) {
                    const pieceMass = c.mass / (pieces + 1);
                    c.mass = pieceMass;
                    c.mergeTimer = Math.floor((30 + pieceMass * 0.0233) * TICK_RATE);
                    for (let p = 0; p < pieces; p++) {
                        const a = (Math.PI * 2 * p) / pieces;
                        const sc = createCell(owner, c.x, c.y, pieceMass);
                        sc.vx = Math.cos(a) * 30;
                        sc.vy = Math.sin(a) * 30;
                        sc.mergeTimer = c.mergeTimer;
                    }
                }
                break;
            }
        }
    }

    for (const owner of allOwners) {
        for (let i = 0; i < owner.cells.length; i++) {
            for (let j = i + 1; j < owner.cells.length; j++) {
                const c1 = owner.cells[i];
                const c2 = owner.cells[j];
                const dx = c2.x - c1.x;
                const dy = c2.y - c1.y;
                const dist = Math.hypot(dx, dy);
                const minDist = c1.radius + c2.radius;

                if (dist < minDist) {
                    if (c1.mergeTimer === 0 && c2.mergeTimer === 0) {
                        c1.mass += c2.mass;
                        eatenIds.push({ eater: c1.id, eaten: c2.id });
                        nodes.delete(c2.id);
                        owner.cells.splice(j, 1);
                        j--;
                    } else if (dist > 0) {
                        const overlap = (minDist - dist) * 0.15;
                        c1.x -= (dx / dist) * overlap;
                        c1.y -= (dy / dist) * overlap;
                        c2.x += (dx / dist) * overlap;
                        c2.y += (dy / dist) * overlap;
                    }
                }
            }
        }
    }

    for (let i = 0; i < allCells.length; i++) {
        const c1 = allCells[i];
        if (!nodes.has(c1.id)) continue;

        for (let j = i + 1; j < allCells.length; j++) {
            const c2 = allCells[j];
            if (!nodes.has(c2.id) || c1.owner === c2.owner) continue;

            const dx = c2.x - c1.x;
            const dy = c2.y - c1.y;
            const dist = Math.hypot(dx, dy);

            if (currentMode === 1 && c1.owner.team === c2.owner.team) {
                const minDist = c1.radius + c2.radius;
                if (dist < minDist && dist > 0) {
                    const overlap = (minDist - dist) * 0.12;
                    c1.x -= (dx / dist) * overlap;
                    c1.y -= (dy / dist) * overlap;
                    c2.x += (dx / dist) * overlap;
                    c2.y += (dy / dist) * overlap;
                }
                continue;
            }

            if (c1.mass > c2.mass * 1.25 && dist < c1.radius - c2.radius * 0.35) {
                c1.mass += c2.mass;
                eatenIds.push({ eater: c1.id, eaten: c2.id });
                nodes.delete(c2.id);
                const idx = c2.owner.cells.indexOf(c2);
                if (idx > -1) c2.owner.cells.splice(idx, 1);
            } else if (c2.mass > c1.mass * 1.25 && dist < c2.radius - c1.radius * 0.35) {
                c2.mass += c1.mass;
                eatenIds.push({ eater: c2.id, eaten: c1.id });
                nodes.delete(c1.id);
                const idx = c1.owner.cells.indexOf(c1);
                if (idx > -1) c1.owner.cells.splice(idx, 1);
                break;
            }
        }
    }

    let byteLen = 1 + 2 + eatenIds.length * 8;
    for (const n of nodes.values()) {
        const skinBytes = n.skin ? n.skin.length + 1 : 0;
        const nameBytes = (n.name ? n.name.length * 2 : 0) + 2;
        byteLen += 4 + 4 + 4 + 2 + 1 + 3 + 1 + skinBytes + nameBytes;
    }
    byteLen += 8;

    const buf = new ArrayBuffer(byteLen);
    const view = new DataView(buf);
    let offset = 0;

    view.setUint8(offset++, 16);
    view.setUint16(offset, eatenIds.length, true);
    offset += 2;
    for (const r of eatenIds) {
        view.setUint32(offset, r.eater, true);
        offset += 4;
        view.setUint32(offset, r.eaten, true);
        offset += 4;
    }

    for (const n of nodes.values()) {
        view.setUint32(offset, n.id, true);
        offset += 4;
        view.setInt32(offset, Math.round(n.x), true);
        offset += 4;
        view.setInt32(offset, Math.round(n.y), true);
        offset += 4;
        view.setUint16(offset, Math.round(n.radius), true);
        offset += 2;
        view.setUint8(offset++, n.type);
        view.setUint8(offset++, n.color.r);
        view.setUint8(offset++, n.color.g);
        view.setUint8(offset++, n.color.b);
        const flags = n.skin ? 4 : 0;
        view.setUint8(offset++, flags);

        if (n.skin) {
            for (let i = 0; i < n.skin.length; i++) view.setUint8(offset++, n.skin.charCodeAt(i));
            view.setUint8(offset++, 0);
        }
        if (n.name) {
            for (let i = 0; i < n.name.length; i++) {
                view.setUint16(offset, n.name.charCodeAt(i), true);
                offset += 2;
            }
        }
        view.setUint16(offset, 0, true);
        offset += 2;
    }
    view.setUint32(offset, 0, true);
    offset += 4;
    view.setUint32(offset, 0, true);
    offset += 4;

    let lbBuf;
    if (currentMode === 1) {
        const teamMass = [0, 0, 0];
        for (const o of allOwners) {
            for (const c of o.cells) teamMass[o.team % 3] += c.mass;
        }
        const tot = teamMass[0] + teamMass[1] + teamMass[2] || 1;
        lbBuf = new ArrayBuffer(1 + 4 + 12);
        const lv = new DataView(lbBuf);
        lv.setUint8(0, 50);
        lv.setUint32(1, 3, true);
        lv.setFloat32(5, teamMass[0] / tot, true);
        lv.setFloat32(9, teamMass[1] / tot, true);
        lv.setFloat32(13, teamMass[2] / tot, true);
    } else {
        const ranking = allOwners
            .map(o => ({ owner: o, name: o.name, mass: o.cells.reduce((s, c) => s + c.mass, 0) }))
            .filter(r => r.mass > 0)
            .sort((a, b) => b.mass - a.mass)
            .slice(0, 10);

        let lbLen = 5;
        for (const r of ranking) lbLen += 4 + (r.name.length + 1) * 2;
        lbBuf = new ArrayBuffer(lbLen);
        const lv = new DataView(lbBuf);
        let lo = 0;
        lv.setUint8(lo++, 49);
        lv.setUint32(lo, ranking.length, true);
        lo += 4;
        for (const r of ranking) {
            lv.setUint32(lo, 0, true);
            lo += 4;
            for (let i = 0; i < r.name.length; i++) {
                lv.setUint16(lo, r.name.charCodeAt(i), true);
                lo += 2;
            }
            lv.setUint16(lo, 0, true);
            lo += 2;
        }
    }

    for (const client of clients.values()) {
        if (client.ws.readyState === WebSocket.OPEN) {
            try {
                client.ws.send(buf);
                client.ws.send(lbBuf);
            } catch {}
        }
    }
}, 1000 / TICK_RATE);

server.listen(PORT, () => {
    console.log(`Server Agar Clone (Protocollo 23 + Render Bot Spawner) attivo su porta ${PORT}`);
});

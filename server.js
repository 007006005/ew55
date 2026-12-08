// ==UserScript==
// @name         ZeroTheLegend Render Bot Controller
// @namespace    https://zerothelegend.com/
// @version      1.0.0
// @description  Controlla i bot gestiti dal server Render e mostra la radar map in tempo reale
// @match        *://agar.io/*
// @match        *://*.agar.io/*
// @match        *://*/*
// @grant        none
// ==/UserScript==

(function () {
    'use strict';
    if (window.__ztlRenderBotLoaded) return;
    window.__ztlRenderBotLoaded = true;

    const MAP_SIZE = 6000;
    const DEFAULT_WS = 'wss://ew55.onrender.com';

    let ws = null;
    let lastMouseSend = 0;
    let state = {
        started: false,
        activeBots: 0,
        targetAmount: 25,
        botName: 'ZeroTheLegend',
        targetSite: 'agar.io',
        ai: false,
        vshield: false,
        mouse: { x: MAP_SIZE / 2, y: MAP_SIZE / 2 },
        bots: []
    };

    const style = document.createElement('style');
    style.textContent = `
      #ztl-bot-hud {
        position: fixed;
        top: 14px;
        left: 14px;
        width: 252px;
        background: rgba(8, 12, 20, 0.92);
        border: 1px solid rgba(0, 229, 255, 0.55);
        border-radius: 10px;
        padding: 10px;
        color: #eef6ff;
        font-family: "Segoe UI", Arial, sans-serif;
        font-size: 11px;
        z-index: 2147483647;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.65);
      }
      #ztl-bot-hud .ztl-title {
        font-size: 12px;
        font-weight: 700;
        color: #00e5ff;
        text-transform: uppercase;
        letter-spacing: 0.6px;
        margin-bottom: 6px;
        display: flex;
        justify-content: space-between;
        align-items: center;
      }
      #ztl-bot-hud .ztl-status {
        display: flex;
        justify-content: space-between;
        margin-bottom: 8px;
        padding-bottom: 6px;
        border-bottom: 1px solid rgba(255,255,255,0.12);
        color: #a9bdd6;
      }
      .ztl-ok { color: #38ef7d; font-weight: 700; }
      .ztl-off { color: #ff5e6c; font-weight: 700; }
      #ztl-bot-hud label {
        display: block;
        color: #b8cae0;
        margin-bottom: 2px;
        font-size: 10px;
      }
      #ztl-bot-hud input {
        width: 100%;
        box-sizing: border-box;
        background: rgba(255,255,255,0.08);
        border: 1px solid rgba(255,255,255,0.16);
        border-radius: 5px;
        color: #fff;
        padding: 5px 7px;
        font-size: 11px;
        margin-bottom: 6px;
        outline: none;
      }
      .ztl-grid2 {
        display: grid;
        grid-template-columns: 1fr 1fr;
        gap: 5px;
        margin-bottom: 5px;
      }
      #ztl-bot-hud button {
        border: none;
        border-radius: 5px;
        padding: 6px 6px;
        font-size: 10px;
        font-weight: 700;
        color: #fff;
        cursor: pointer;
      }
      .ztl-start { background: linear-gradient(135deg, #00c6ff, #0072ff); }
      .ztl-stop { background: linear-gradient(135deg, #ff416c, #c92a42); }
      .ztl-btn { background: rgba(255,255,255,0.12); border: 1px solid rgba(255,255,255,0.16); }
      .ztl-active { background: rgba(0,229,255,0.24) !important; border-color: #00e5ff !important; color: #00e5ff !important; }
      #ztl-radar {
        display: block;
        width: 100%;
        height: 130px;
        background: #05080f;
        border: 1px solid rgba(0, 229, 255, 0.3);
        border-radius: 6px;
        margin-top: 6px;
      }
    `;
    document.head.appendChild(style);

    const hud = document.createElement('div');
    hud.id = 'ztl-bot-hud';
    hud.innerHTML = `
      <div class="ztl-title">
        <span>ZeroTheLegend Bots</span>
        <span id="ztl-toggle-btn" style="cursor:pointer;color:#9fb3cc;">[–]</span>
      </div>
      <div id="ztl-body">
        <div class="ztl-status">
          <span>Render: <strong id="ztl-conn" class="ztl-off">Offline</strong></span>
          <span>Bots: <strong id="ztl-cnt">0/0</strong></span>
        </div>
        <label for="ztl-ws">Render WebSocket URL</label>
        <input id="ztl-ws" type="text" value="${DEFAULT_WS}" />
        <div class="ztl-grid2">
          <div>
            <label for="ztl-name">Bot Name</label>
            <input id="ztl-name" type="text" value="ZeroTheLegend" />
          </div>
          <div>
            <label for="ztl-amt">Amount (1-200)</label>
            <input id="ztl-amt" type="number" min="1" max="200" value="25" />
          </div>
        </div>
        <div class="ztl-grid2">
          <button id="ztl-start" class="ztl-start" type="button">Generate Bots</button>
          <button id="ztl-stop" class="ztl-stop" type="button">Stop Bots</button>
        </div>
        <div class="ztl-grid2">
          <button id="ztl-follow" class="ztl-btn ztl-active" type="button">Follow</button>
          <button id="ztl-ai" class="ztl-btn" type="button">AI Mode</button>
        </div>
        <div class="ztl-grid2">
          <button id="ztl-vshield" class="ztl-btn" type="button">vShield</button>
          <button id="ztl-reconn" class="ztl-btn" type="button">Reconnect</button>
        </div>
        <div class="ztl-grid2">
          <button id="ztl-split" class="ztl-btn" type="button">Split Bots</button>
          <button id="ztl-feed" class="ztl-btn" type="button">Feed Bots</button>
        </div>
        <canvas id="ztl-radar" width="230" height="130"></canvas>
      </div>
    `;
    document.body.appendChild(hud);

    const bodyEl = document.getElementById('ztl-body');
    const toggleBtn = document.getElementById('ztl-toggle-btn');
    const connEl = document.getElementById('ztl-conn');
    const cntEl = document.getElementById('ztl-cnt');
    const wsInput = document.getElementById('ztl-ws');
    const nameInput = document.getElementById('ztl-name');
    const amtInput = document.getElementById('ztl-amt');
    const startBtn = document.getElementById('ztl-start');
    const stopBtn = document.getElementById('ztl-stop');
    const followBtn = document.getElementById('ztl-follow');
    const aiBtn = document.getElementById('ztl-ai');
    const vshieldBtn = document.getElementById('ztl-vshield');
    const reconnBtn = document.getElementById('ztl-reconn');
    const splitBtn = document.getElementById('ztl-split');
    const feedBtn = document.getElementById('ztl-feed');
    const radar = document.getElementById('ztl-radar');
    const rctx = radar.getContext('2d');

    toggleBtn.addEventListener('click', () => {
        const hidden = bodyEl.style.display === 'none';
        bodyEl.style.display = hidden ? 'block' : 'none';
        toggleBtn.textContent = hidden ? '[–]' : '[+]';
    });

    function sendCmd(obj) {
        if (ws && ws.readyState === WebSocket.OPEN) {
            try { ws.send(JSON.stringify(obj)); } catch {}
        }
    }

    function updateUi() {
        const isFollow = !state.ai && !state.vshield;
        cntEl.textContent = `${state.activeBots}/${state.targetAmount}`;
        followBtn.classList.toggle('ztl-active', isFollow);
        aiBtn.classList.toggle('ztl-active', !!state.ai);
        vshieldBtn.classList.toggle('ztl-active', !!state.vshield);
    }

    function connect() {
        const url = (wsInput.value || DEFAULT_WS).trim();
        if (!url) return;
        if (ws) {
            try { ws.close(); } catch {}
            ws = null;
        }
        connEl.textContent = 'Connecting...';
        connEl.className = 'ztl-off';

        try {
            ws = new WebSocket(url);
            ws.onopen = () => {
                connEl.textContent = 'Online';
                connEl.className = 'ztl-ok';
            };
            ws.onmessage = (ev) => {
                try {
                    const msg = JSON.parse(ev.data);
                    if (msg && msg.type === 'state' && msg.data) {
                        state = { ...state, ...msg.data };
                        updateUi();
                    }
                } catch {}
            };
            ws.onclose = () => {
                connEl.textContent = 'Offline';
                connEl.className = 'ztl-off';
            };
            ws.onerror = () => {
                connEl.textContent = 'Error';
                connEl.className = 'ztl-off';
            };
        } catch {
            connEl.textContent = 'Error';
            connEl.className = 'ztl-off';
        }
    }

    startBtn.addEventListener('click', () => {
        const name = (nameInput.value || 'ZeroTheLegend').trim() || 'ZeroTheLegend';
        const amount = Math.max(1, Math.min(200, parseInt(amtInput.value, 10) || 25));
        amtInput.value = String(amount);
        sendCmd({
            action: 'start',
            name,
            amount,
            site: location.hostname || 'agar.io',
            x: state.mouse ? state.mouse.x : MAP_SIZE / 2,
            y: state.mouse ? state.mouse.y : MAP_SIZE / 2
        });
    });

    stopBtn.addEventListener('click', () => sendCmd({ action: 'stop' }));
    followBtn.addEventListener('click', () => sendCmd({ action: 'mode', ai: false, vshield: false }));
    aiBtn.addEventListener('click', () => sendCmd({ action: 'mode', ai: !state.ai, vshield: false }));
    vshieldBtn.addEventListener('click', () => sendCmd({ action: 'mode', vshield: !state.vshield, ai: false }));
    reconnBtn.addEventListener('click', connect);
    splitBtn.addEventListener('click', () => sendCmd({ action: 'split' }));
    feedBtn.addEventListener('click', () => sendCmd({ action: 'feed' }));

    window.addEventListener('mousemove', (e) => {
        const now = performance.now();
        if (now - lastMouseSend < 80) return;
        lastMouseSend = now;
        const wx = Math.round((e.clientX / Math.max(1, window.innerWidth)) * MAP_SIZE);
        const wy = Math.round((e.clientY / Math.max(1, window.innerHeight)) * MAP_SIZE);
        sendCmd({ action: 'mouse', x: wx, y: wy });
    });

    function drawRadar() {
        rctx.fillStyle = '#05080f';
        rctx.fillRect(0, 0, radar.width, radar.height);

        rctx.strokeStyle = 'rgba(0, 229, 255, 0.25)';
        rctx.strokeRect(1, 1, radar.width - 2, radar.height - 2);

        const sx = radar.width / MAP_SIZE;
        const sy = radar.height / MAP_SIZE;

        if (state.mouse) {
            rctx.beginPath();
            rctx.arc(state.mouse.x * sx, state.mouse.y * sy, 4, 0, Math.PI * 2);
            rctx.strokeStyle = '#00e5ff';
            rctx.lineWidth = 1.5;
            rctx.stroke();
        }

        if (Array.isArray(state.bots)) {
            for (const b of state.bots) {
                rctx.beginPath();
                rctx.arc(b.x * sx, b.y * sy, 2.5, 0, Math.PI * 2);
                rctx.fillStyle = state.vshield ? '#38ef7d' : (state.ai ? '#ffb703' : '#00b4db');
                rctx.fill();
            }
        }

        requestAnimationFrame(drawRadar);
    }

    connect();
    drawRadar();
})();

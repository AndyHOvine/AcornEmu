// A headless Chrome or Edge driven through the DevTools protocol, for the
// page tests (from C64Emu's browser test). findBrowser() gives null when
// there is none (set BROWSER to one).
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import http from 'node:http';
import crypto from 'node:crypto';
import os from 'node:os';
import { spawn } from 'node:child_process';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export function findBrowser() {
  const list = [process.env.BROWSER, 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
    'C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'].filter(Boolean);
  return list.find((b) => fs.existsSync(b)) || null;
}

const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };

// A static server for `root`, with extra files served from memory ({ '/x.prg': bytes }).
export function serve(root, extra = {}) {
  const port = 8000 + Math.floor(Math.random() * 900);
  const server = http.createServer((req, res) => {
    const url = decodeURIComponent(req.url.split('?')[0]);
    if (extra[url]) { res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(extra[url]); return; }
    const file = path.join(root, url === '/' ? 'index.html' : url);
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(404).end(); return; }
      res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' }).end(data);
    });
  }).listen(port);
  return { port, close: () => server.close() };
}

class Socket {
  constructor(url) {
    const u = new URL(url);
    this.waiting = new Map();
    this.events = [];
    this.id = 0;
    this.buf = Buffer.alloc(0);
    this.ready = new Promise((resolve) => {
      this.s = net.connect(Number(u.port), u.hostname, () => {
        const key = crypto.randomBytes(16).toString('base64');
        this.s.write(`GET ${u.pathname} HTTP/1.1\r\nHost: ${u.host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`);
      });
      // the browser closing its end at the close of a test is no error
      this.s.on('error', () => {});
      let upgraded = false;
      this.s.on('data', (d) => {
        this.buf = Buffer.concat([this.buf, d]);
        if (!upgraded) {
          const end = this.buf.indexOf('\r\n\r\n');
          if (end < 0) return;
          this.buf = this.buf.subarray(end + 4);
          upgraded = true;
          resolve();
        }
        this.frames();
      });
    });
  }

  frames() {
    for (;;) {
      if (this.buf.length < 2) return;
      let len = this.buf[1] & 0x7f, o = 2;
      if (len === 126) { if (this.buf.length < 4) return; len = this.buf.readUInt16BE(2); o = 4; }
      else if (len === 127) { if (this.buf.length < 10) return; len = Number(this.buf.readBigUInt64BE(2)); o = 10; }
      if (this.buf.length < o + len) return;
      const msg = JSON.parse(this.buf.subarray(o, o + len).toString());
      this.buf = this.buf.subarray(o + len);
      if (msg.id && this.waiting.has(msg.id)) { this.waiting.get(msg.id)(msg); this.waiting.delete(msg.id); }
      else this.events.push(msg);
    }
  }

  call(method, params = {}) {
    const id = ++this.id;
    const data = Buffer.from(JSON.stringify({ id, method, params }));
    const mask = crypto.randomBytes(4);
    const head = data.length < 126 ? Buffer.from([0x81, 0x80 | data.length]) : Buffer.from([0x81, 0x80 | 126, data.length >> 8, data.length & 0xff]);
    const body = Buffer.from(data.map((b, i) => b ^ mask[i & 3]));
    this.s.write(Buffer.concat([head, mask, body]));
    return new Promise((res) => this.waiting.set(id, res));
  }

  async eval(expr) {
    const r = await this.call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true });
    if (r.result.exceptionDetails) throw new Error(r.result.exceptionDetails.exception?.description || 'evaluate failed');
    return r.result.result.value;
  }

  // Script errors and console errors seen so far, as text.
  errors() {
    return this.events.filter((e) => e.method === 'Runtime.exceptionThrown' || (e.method === 'Runtime.consoleAPICalled' && e.params.type === 'error'))
      .map((e) => e.params.exceptionDetails?.exception?.description || e.params.args?.map((a) => a.value || a.description).join(' '));
  }

  async key(code, keyName, down) {
    const vk = { ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, KeyA: 65, ControlLeft: 17, F9: 120 }[code] || 0;
    await this.call('Input.dispatchKeyEvent', { type: down ? 'keyDown' : 'keyUp', code, key: keyName, windowsVirtualKeyCode: vk });
  }
}

// Start the browser and open `url`; returns { page, close }.
export async function openPage(browser, url) {
  const cdpPort = 9300 + Math.floor(Math.random() * 600);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'acornemu-test-'));
  const proc = spawn(browser, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', `--remote-debugging-port=${cdpPort}`,
    `--user-data-dir=${profile}`, '--autoplay-policy=no-user-gesture-required', '--window-size=1024,768', 'about:blank'], { stdio: 'ignore' });
  const close = () => {
    proc.kill();
    setTimeout(() => { try { fs.rmSync(profile, { recursive: true, force: true }); } catch { /* still in use */ } }, 500);
  };
  try {
    let targets = null;
    for (let i = 0; i < 50 && !targets; i++) {
      try {
        targets = await new Promise((res, rej) => http.get(`http://127.0.0.1:${cdpPort}/json`, (r) => {
          let d = ''; r.on('data', (c) => (d += c)); r.on('end', () => res(JSON.parse(d)));
        }).on('error', rej));
      } catch { await sleep(200); }
    }
    if (!targets) throw new Error('The browser did not answer');
    const page = new Socket(targets.find((t) => t.type === 'page').webSocketDebuggerUrl);
    await page.ready;
    await page.call('Runtime.enable');
    await page.call('Page.enable');
    await page.call('Page.navigate', { url });
    return { page, close };
  } catch (e) {
    close();
    throw e;
  }
}

// What the PET's screen RAM says (screen codes 1-26 as letters).
export const SCREEN_TEXT = `(() => { const m = window.petemu.machine; let s = ''; for (let i = 0; i < 2000; i++) {
  const c = m.mem[0x8000 + i] & 0x7f; s += c < 32 ? String.fromCharCode(c + 64) : c < 64 ? String.fromCharCode(c) : ' '; } return s; })()`;

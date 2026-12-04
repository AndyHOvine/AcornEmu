// A small two-pass 6502 assembler for the test programs.
//
//   const prg = assemble(`
//         * = $0801
//         basic 2061            ; 10 SYS 2061
//   start lda #1
//         sta $d020
//   loop  jmp loop
//   `);
//
// Lines: [label[:]] [mnemonic operand] [; comment]. Directives: `* = addr` (or
// .org), .byte, .word, .text "..." (as screen codes with .screen), .fill
// count[, value], .align n, name = expr, and `basic addr` for a BASIC line
// `10 SYS addr`. Expressions: decimal, $hex, %binary, 'c', labels, * (here),
// + - * / & | ^ << >> and <x / >x for the low / high byte. A label is a word
// at the start of a line; an indented first word is a mnemonic or directive.
// Undocumented opcodes: lax sax dcp isc slo rla sre rra anc alr arr sbx.

const OPS = {
  adc: { imm: 0x69, zp: 0x65, zpx: 0x75, abs: 0x6D, abx: 0x7D, aby: 0x79, izx: 0x61, izy: 0x71 },
  and: { imm: 0x29, zp: 0x25, zpx: 0x35, abs: 0x2D, abx: 0x3D, aby: 0x39, izx: 0x21, izy: 0x31 },
  asl: { acc: 0x0A, zp: 0x06, zpx: 0x16, abs: 0x0E, abx: 0x1E },
  bcc: { rel: 0x90 }, bcs: { rel: 0xB0 }, beq: { rel: 0xF0 }, bmi: { rel: 0x30 },
  bne: { rel: 0xD0 }, bpl: { rel: 0x10 }, bvc: { rel: 0x50 }, bvs: { rel: 0x70 },
  bit: { zp: 0x24, abs: 0x2C },
  brk: { imp: 0x00 }, clc: { imp: 0x18 }, cld: { imp: 0xD8 }, cli: { imp: 0x58 }, clv: { imp: 0xB8 },
  cmp: { imm: 0xC9, zp: 0xC5, zpx: 0xD5, abs: 0xCD, abx: 0xDD, aby: 0xD9, izx: 0xC1, izy: 0xD1 },
  cpx: { imm: 0xE0, zp: 0xE4, abs: 0xEC }, cpy: { imm: 0xC0, zp: 0xC4, abs: 0xCC },
  dec: { zp: 0xC6, zpx: 0xD6, abs: 0xCE, abx: 0xDE }, dex: { imp: 0xCA }, dey: { imp: 0x88 },
  eor: { imm: 0x49, zp: 0x45, zpx: 0x55, abs: 0x4D, abx: 0x5D, aby: 0x59, izx: 0x41, izy: 0x51 },
  inc: { zp: 0xE6, zpx: 0xF6, abs: 0xEE, abx: 0xFE }, inx: { imp: 0xE8 }, iny: { imp: 0xC8 },
  jmp: { abs: 0x4C, ind: 0x6C }, jsr: { abs: 0x20 },
  lda: { imm: 0xA9, zp: 0xA5, zpx: 0xB5, abs: 0xAD, abx: 0xBD, aby: 0xB9, izx: 0xA1, izy: 0xB1 },
  ldx: { imm: 0xA2, zp: 0xA6, zpy: 0xB6, abs: 0xAE, aby: 0xBE },
  ldy: { imm: 0xA0, zp: 0xA4, zpx: 0xB4, abs: 0xAC, abx: 0xBC },
  lsr: { acc: 0x4A, zp: 0x46, zpx: 0x56, abs: 0x4E, abx: 0x5E },
  nop: { imp: 0xEA },
  ora: { imm: 0x09, zp: 0x05, zpx: 0x15, abs: 0x0D, abx: 0x1D, aby: 0x19, izx: 0x01, izy: 0x11 },
  pha: { imp: 0x48 }, php: { imp: 0x08 }, pla: { imp: 0x68 }, plp: { imp: 0x28 },
  rol: { acc: 0x2A, zp: 0x26, zpx: 0x36, abs: 0x2E, abx: 0x3E },
  ror: { acc: 0x6A, zp: 0x66, zpx: 0x76, abs: 0x6E, abx: 0x7E },
  rti: { imp: 0x40 }, rts: { imp: 0x60 },
  sbc: { imm: 0xE9, zp: 0xE5, zpx: 0xF5, abs: 0xED, abx: 0xFD, aby: 0xF9, izx: 0xE1, izy: 0xF1 },
  sec: { imp: 0x38 }, sed: { imp: 0xF8 }, sei: { imp: 0x78 },
  sta: { zp: 0x85, zpx: 0x95, abs: 0x8D, abx: 0x9D, aby: 0x99, izx: 0x81, izy: 0x91 },
  stx: { zp: 0x86, zpy: 0x96, abs: 0x8E }, sty: { zp: 0x84, zpx: 0x94, abs: 0x8C },
  tax: { imp: 0xAA }, tay: { imp: 0xA8 }, tsx: { imp: 0xBA }, txa: { imp: 0x8A }, txs: { imp: 0x9A }, tya: { imp: 0x98 },
  lax: { zp: 0xA7, zpy: 0xB7, abs: 0xAF, aby: 0xBF, izx: 0xA3, izy: 0xB3 },
  sax: { zp: 0x87, zpy: 0x97, abs: 0x8F, izx: 0x83 },
  dcp: { zp: 0xC7, zpx: 0xD7, abs: 0xCF, abx: 0xDF, aby: 0xDB, izx: 0xC3, izy: 0xD3 },
  isc: { zp: 0xE7, zpx: 0xF7, abs: 0xEF, abx: 0xFF, aby: 0xFB, izx: 0xE3, izy: 0xF3 },
  slo: { zp: 0x07, zpx: 0x17, abs: 0x0F, abx: 0x1F, aby: 0x1B, izx: 0x03, izy: 0x13 },
  rla: { zp: 0x27, zpx: 0x37, abs: 0x2F, abx: 0x3F, aby: 0x3B, izx: 0x23, izy: 0x33 },
  sre: { zp: 0x47, zpx: 0x57, abs: 0x4F, abx: 0x5F, aby: 0x5B, izx: 0x43, izy: 0x53 },
  rra: { zp: 0x67, zpx: 0x77, abs: 0x6F, abx: 0x7F, aby: 0x7B, izx: 0x63, izy: 0x73 },
  anc: { imm: 0x0B }, alr: { imm: 0x4B }, arr: { imm: 0x6B }, sbx: { imm: 0xCB },
};

const SIZE = { imp: 1, acc: 1, imm: 2, zp: 2, zpx: 2, zpy: 2, izx: 2, izy: 2, rel: 2, abs: 3, abx: 3, aby: 3, ind: 3 };

export function assemble(src, { defines = {} } = {}) {
  const lines = src.split('\n');
  const labels = new Map(Object.entries(defines));
  let out, pc, start;

  const evaluate = (expr, pass) => {
    let e = expr.trim();
    if (!e) throw new Error('missing value');
    // low/high byte prefixes
    if (e[0] === '<') return evaluate(e.slice(1), pass) & 0xFF;
    if (e[0] === '>') return (evaluate(e.slice(1), pass) >> 8) & 0xFF;
    const js = e
      .replace(/'(.)'/g, (_, c) => String(c.charCodeAt(0)))
      .replace(/\$([0-9a-f]+)/gi, (_, h) => String(parseInt(h, 16)))
      .replace(/%([01]+)/g, (_, b) => String(parseInt(b, 2)))
      .replace(/(^|[^\w)])\*(?=$|[^\w(])/g, (_, a) => `${a}${pc}`)
      .replace(/[A-Za-z_.][\w.]*/g, (name) => {
        if (labels.has(name)) return String(labels.get(name));
        if (pass === FINAL) throw new Error(`unknown label ${name}`);
        return '0x1000';
      });
    if (!/^[\d\s+\-*/&|^<>()x]*$/i.test(js)) throw new Error(`bad expression ${expr}`);
    return Function(`return (${js})`)() | 0;
  };

  let lo = 0x10000, hi = 0;
  const emit = (...bytes) => {
    for (const b of bytes) {
      if (out) {
        out[pc & 0xFFFF] = b & 0xFF;
        lo = Math.min(lo, pc); hi = Math.max(hi, pc + 1);
      }
      pc++;
    }
  };

  const parseOperand = (op, pass) => {
    const s = op.trim();
    if (!s) return { mode: 'imp' };
    if (/^a$/i.test(s)) return { mode: 'acc' };
    if (s[0] === '#') return { mode: 'imm', v: evaluate(s.slice(1), pass) };
    let m = /^\((.+),\s*x\)$/i.exec(s);
    if (m) return { mode: 'izx', v: evaluate(m[1], pass) };
    m = /^\((.+)\),\s*y$/i.exec(s);
    if (m) return { mode: 'izy', v: evaluate(m[1], pass) };
    m = /^\((.+)\)$/.exec(s);
    if (m && !/[+\-*/&|^]\s*\(/.test(s)) return { mode: 'ind', v: evaluate(m[1], pass) };
    m = /^(.+),\s*([xy])$/i.exec(s);
    if (m) return { mode: m[2].toLowerCase(), v: evaluate(m[1], pass), indexed: true };
    return { mode: 'addr', v: evaluate(s, pass) };
  };

  // Passes until every label keeps its address (a label used before it is
  // defined can change an instruction's size), then the pass that makes the code.
  const FINAL = 99;
  let before = '';
  for (let pass = 1; pass <= FINAL; pass++) {
    if (pass > 1 && pass < FINAL) {
      const now = JSON.stringify([...labels]);
      if (now === before || pass > 8) pass = FINAL;
      before = now;
    }
    out = pass === FINAL ? new Uint8Array(0x10000) : null;
    pc = 0x0801;
    start = null;
    for (let n = 0; n < lines.length; n++) {
      let line = lines[n].replace(/;.*$/, '');
      if (!line.trim()) continue;
      try {
        // label at the start of the line
        let m = /^([A-Za-z_][\w.]*):?(\s|$)/.exec(line);
        if (m && !/^\s/.test(line)) {
          const name = m[1];
          const rest = line.slice(m[0].length);
          const assign = /^\s*=\s*(.+)$/.exec(rest);
          if (assign) { labels.set(name, evaluate(assign[1], pass)); continue; }
          if (!OPS[name.toLowerCase()] || line.includes(':') || /^\s*(\.|[a-z]{3}\b)/i.test(rest)) {
            labels.set(name, pc);
            line = rest;
          }
        }
        line = line.trim();
        if (!line) continue;
        m = /^(\*|\.org)\s*=?\s*(.+)$/i.exec(line);
        if (m) { pc = evaluate(m[2], pass); if (start === null) start = pc; continue; }
        if (start === null) start = pc;
        m = /^(\.?[A-Za-z]+)\s*(.*)$/.exec(line);
        const word = m[1].toLowerCase(), operand = m[2];
        if (word === '.byte' || word === '.text' || word === '.screen') {
          for (const part of splitArgs(operand)) {
            if (/^".*"$/.test(part)) {
              for (const ch of part.slice(1, -1)) {
                let c = ch.charCodeAt(0);
                if (word === '.screen') c = c >= 0x40 && c < 0x60 ? c - 0x40 : c >= 0x60 && c < 0x80 ? c - 0x60 : c;
                else if (c >= 0x61 && c <= 0x7A) c -= 0x20;
                emit(c);
              }
            } else emit(evaluate(part, pass));
          }
        } else if (word === '.word') {
          for (const part of splitArgs(operand)) { const v = evaluate(part, pass); emit(v, v >> 8); }
        } else if (word === '.fill') {
          const [cnt, val] = splitArgs(operand);
          const k = evaluate(cnt, pass), v = val ? evaluate(val, pass) : 0;
          for (let i = 0; i < k; i++) emit(v);
        } else if (word === '.align') {
          const a = evaluate(operand, pass);
          while (pc % a) emit(0);
        } else if (word === 'basic') {
          // 10 SYS <addr>
          const digits = String(evaluate(operand, pass));
          const next = pc + 2 + 2 + 1 + digits.length + 1;
          emit(next, next >> 8, 10, 0, 0x9E, ...[...digits].map((c) => c.charCodeAt(0)), 0, 0, 0);
        } else {
          const op = OPS[word];
          if (!op) throw new Error(`unknown instruction ${word}`);
          let { mode, v, indexed } = parseOperand(operand, pass);
          if (op.rel) {
            const d = v - (pc + 2);
            if (pass === FINAL && (d < -128 || d > 127)) throw new Error('branch out of range');
            emit(op.rel, d);
            continue;
          }
          if (mode === 'addr' || indexed) {
            const suffix = mode === 'addr' ? '' : mode;
            const zp = v >= 0 && v < 0x100 && op['zp' + suffix] !== undefined;
            mode = zp ? 'zp' + suffix : suffix ? 'ab' + suffix : 'abs';
          }
          if (mode === 'imp' && op.imp === undefined && op.acc !== undefined) mode = 'acc';
          const code = op[mode];
          if (code === undefined) throw new Error(`${word} has no ${mode} mode`);
          const size = SIZE[mode];
          if (size === 1) emit(code);
          else if (size === 2) emit(code, v);
          else emit(code, v, v >> 8);
        }
      } catch (e) {
        throw new Error(`line ${n + 1}: ${e.message}\n  ${lines[n]}`);
      }
    }
  }
  // the program runs from the first address given to the last byte made
  const prg = new Uint8Array(hi - start + 2);
  prg[0] = start & 0xFF; prg[1] = start >> 8;
  prg.set(out.subarray(start, hi), 2);
  prg.labels = labels;
  return prg;
}

function splitArgs(s) {
  const parts = [];
  let cur = '', q = false;
  for (const ch of s) {
    if (ch === '"') q = !q;
    if (ch === ',' && !q) { parts.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

// Makes web/js/emu/stubmos.js: AcornEmu's own small MOS, used in place of
// the Acorn MOS ROM when that isn't there. Run it after changing the source
// below (npm run stubmos); tools/test/stubmos.mjs checks the file is up to date.
//
// The stub fills $C000-$FFFF (16K, mostly empty) and gives a program what it
// needs from the MOS to start and take the machine over:
//   - reset: the vectors at $0200-$0235, an RTI at $0D00 (the MOS's NMI
//     entry), the hardware as after the MOS's reset in MODE 4 (the CRTC and
//     Video ULA or the Electron's ULA, the palette, the screen at $5800
//     cleared, the sound silent, the System VIA's vertical sync interrupt or
//     the ULA's display end interrupt on), then interrupts on and an idle loop
//   - the IRQ entry at ($FFFE) as the MOS's: STA $FC; PLA; PHA; AND #$10 to
//     tell BRK from IRQ; IRQs go through IRQ1V ($0204), BRK through BRKV
//     ($0202) with ($FD) pointing at the error number
//   - IRQ1V's default handler clears every interrupt and returns
//   - the MOS's entry points $FFB9-$FFF7, each through its vector: OSFILE
//     and OSCLI reach handlers that the machine runs in JavaScript (see
//     acorn.js, hleOsfile and hleOscli); every other call returns at once
//   - NMIs go to $0D00, as the MOS's do
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assemble } from './test/asm.mjs';

const OUT = fileURLToPath(new URL('../web/js/emu/stubmos.js', import.meta.url));

const BBC_INIT = `
        lda #$7F
        sta $FE4E               ; System VIA: every interrupt off
        sta $FE6E               ; User VIA: the same
        sta $FE4D
        sta $FE6D
        lda #$0F
        sta $FE42               ; port B bits 0-3: the addressable latch
        lda #$FF
        sta $FE43               ; port A: the slow data bus, all out
        ldx #7
latch   lda latchv,x            ; sound and speech off, keyboard scanning on its own,
        sta $FE40               ; C0 C1 = 1 1 (a 10K screen), the LEDs off
        dex
        bpl latch
        ldx #3
silence lda snoff,x             ; the four channels' volumes to 15 (off)
        sta $FE4F
        lda #$00                ; the sound chip's write enable (latch bit 0) low...
        sta $FE40
        nop
        nop
        nop
        nop
        lda #$08                ; ...and high again
        sta $FE40
        dex
        bpl silence
        lda #$04
        sta $FE4C               ; PCR: CA1 (vertical sync) and CB1 (ADC) on falling edges, CA2 (keys) rising
        lda #$82
        sta $FE4E               ; the vertical sync interrupt on
        ldx #13
crtc    stx $FE00               ; the CRTC as the MOS sets MODE 4, the screen at $5800
        lda crtcv,x
        sta $FE01
        dex
        bpl crtc
        lda #$88
        sta $FE20               ; Video ULA: MODE 4
        ldx #15
pal     lda palv,x              ; logical colour 0 black, 1 white
        sta $FE21
        dex
        bpl pal
        lda #ROMNUM
        sta $FE30
`;

const BBC_DATA = `
latchv  .byte $08, $09, $0A, $0B, $0C, $0D, $0E, $0F
snoff   .byte $9F, $BF, $DF, $FF
crtcv   .byte 63, 40, 49, $24, 38, 0, 32, 34, 0, 7, $20, 8, $0B, $00
palv    .byte $07, $17, $27, $37, $47, $57, $67, $77, $80, $90, $A0, $B0, $C0, $D0, $E0, $F0
`;

const BBC_IRQ = `
        lda #$7F                ; clear both VIAs' interrupts
        sta $FE4D
        sta $FE6D
`;

const ELK_INIT = `
        lda #$00
        sta $FE00               ; ULA: every interrupt off
        lda #$70+ROMNUM         ; clear them; page ROM 10 (BASIC's slot)
        sta $FE05
        lda #$20
        sta $FE07               ; MODE 4, sound off, cassette motor off
        lda #$00
        sta $FE02               ; the screen at $5800
        lda #$2C
        sta $FE03
        lda #$BB                ; logical colour 0 black, 1 white
        sta $FE08
        lda #$FB
        sta $FE09
        lda #$FF
        sta $FE0A
        sta $FE0B
        sta $FE0C
        sta $FE0D
        sta $FE0E
        sta $FE0F
        lda #$04
        sta $FE00               ; the display end interrupt on
`;

const ELK_IRQ = `
        lda $F4                 ; clear the ULA's interrupts, keeping the ROM paged
        ora #$70
        sta $FE05
`;

function source(model) {
  const elk = model === 'electron';
  return `
ROMNUM = ${elk ? 10 : 15}
        * = $C000
reset   sei
        cld
        ldx #$FF
        txs
        ldx #vecend-vectab-1
vec     lda vectab,x
        sta $0200,x
        dex
        bpl vec
        lda #$40                ; RTI where NMIs go
        sta $0D00
        lda #ROMNUM
        sta $F4
${elk ? ELK_INIT : BBC_INIT}
        lda #0                  ; clear the screen, $5800-$7FFF
        tay
        sta $70
        ldx #$58
        stx $71
clear   sta ($70),y
        iny
        bne clear
        inc $71
        bpl clear
        sta $71
        cli
idle    jmp idle

irq     sta $FC
        pla
        pha
        and #$10
        bne brk
        jmp ($0204)
brk     txa                     ; ($FD) to the error number after the BRK
        pha
        tsx
        lda $0103,x
        sec
        sbc #1
        sta $FD
        lda $0104,x
        sbc #0
        sta $FE
        pla
        tax
        lda $FC
        cli
        jmp ($0202)

irqdef
${elk ? ELK_IRQ : BBC_IRQ}
        lda $FC
        rti

brkdef  ldx #$FF                ; an error: back to the idle loop
        txs
        cli
        jmp idle

nmi     jmp $0D00

osfile  rts                     ; run by the machine (hleOsfile)
oscli   rts                     ; run by the machine (hleOscli)
autorun jmp idle                ; run by the machine (the auto-run queue)
none    rts

vectab  .word none, brkdef, irqdef, irqdef, oscli, none, none, none
        .word none, osfile, none, none, none, none, none, none
        .word none, none, none, none, none, none, none, none
        .word none, none, none
vecend
${elk ? '' : BBC_DATA}
        * = $FFB9
        jmp none                ; OSRDRM
        jmp none                ; VDUCHR
        jmp none                ; OSEVEN
        jmp none                ; GSINIT
        jmp none                ; GSREAD
        jmp none                ; NVRDCH
        jmp none                ; NVWRCH
        jmp ($021C)             ; OSFIND
        jmp ($021A)             ; OSGBPB
        jmp ($0218)             ; OSBPUT
        jmp ($0216)             ; OSBGET
        jmp ($0214)             ; OSARGS
        jmp ($0212)             ; OSFILE
        jmp ($0210)             ; OSRDCH
        cmp #13                 ; OSASCI
        bne $FFEE
        lda #10                 ; OSNEWL
        jsr $FFEE
        lda #13
        jmp ($020E)             ; OSWRCH
        jmp ($020C)             ; OSWORD
        jmp ($020A)             ; OSBYTE
        jmp ($0208)             ; OSCLI
        .word nmi, reset, irq
`;
}

function build(model) {
  const prg = assemble(source(model));
  const start = prg[0] | (prg[1] << 8);
  const rom = new Uint8Array(0x4000);
  rom.set(prg.subarray(2), start - 0xC000);
  if (rom[0x3FFE] === 0 && rom[0x3FFF] === 0) throw new Error('no vectors');
  const l = Object.fromEntries(prg.labels);
  const labels = {};
  for (const k of ['reset', 'idle', 'irq', 'irqdef', 'brkdef', 'osfile', 'oscli', 'autorun', 'none']) labels[k] = l[k];
  return { rom: Buffer.from(rom).toString('base64'), labels };
}

export function makeStub() {
  const bbc = build('bbc'), electron = build('electron');
  return `// AcornEmu's own MOS for machines without the Acorn ROMs. Made by
// tools/make-stubmos.mjs from the source there: change that, not this file.

const STUB = ${JSON.stringify({ bbc, electron }, null, 2)};

function bytes(b64) {
  const s = atob(b64);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

// The stub ROM ($C000-$FFFF) and its routines' addresses for 'bbc' or 'electron'.
export function stubMos(model) {
  const s = STUB[model === 'electron' ? 'electron' : 'bbc'];
  return { rom: bytes(s.rom), labels: { ...s.labels } };
}
`;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  fs.writeFileSync(OUT, makeStub());
  console.log(`wrote ${OUT}`);
}

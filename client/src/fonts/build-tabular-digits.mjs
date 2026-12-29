// Builds be-vietnam-pro-digits-<weight>.woff: the ten digits of Be Vietnam Pro on one width.
// The family has no tabular figures (no "tnum" feature: "1111" is 154 wide, "0000" is 270), so
// `font-variant-numeric: tabular-nums` alone never lined up a price column. Outlines are untouched,
// each digit is only centred on the advance its weight shares.
// Run by hand: node client/src/fonts/build-tabular-digits.mjs   (downloads the TTFs from Google Fonts)
import { writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';

// Advance per weight, in thousandths of an em: the widest digit (4) plus a normal gap.
const ADVANCES = { 400: 640, 500: 648, 600: 656, 700: 664 };
const WEIGHTS = Object.keys(ADVANCES);
const CSS_URL = `https://fonts.googleapis.com/css2?family=Be+Vietnam+Pro:wght@${WEIGHTS.join(';')}`;

function tablesOf(font) {
  const tables = {};
  for (let i = 0; i < font.readUInt16BE(4); i += 1) {
    const at = 12 + 16 * i;
    const start = font.readUInt32BE(at + 8);
    tables[font.toString('latin1', at, at + 4)] = font.subarray(start, start + font.readUInt32BE(at + 12));
  }
  return tables;
}

function glyphIndex({ cmap }, code) {
  for (let i = 0; i < cmap.readUInt16BE(2); i += 1) {
    const at = cmap.readUInt32BE(8 + 8 * i);
    if (cmap.readUInt16BE(at) !== 4) continue;
    const count = cmap.readUInt16BE(at + 6) / 2;
    for (let s = 0; s < count; s += 1) {
      const first = cmap.readUInt16BE(at + 16 + 2 * count + 2 * s);
      if (code > cmap.readUInt16BE(at + 14 + 2 * s) || code < first) continue;
      const delta = cmap.readInt16BE(at + 16 + 4 * count + 2 * s);
      const rangeAt = at + 16 + 6 * count + 2 * s;
      const range = cmap.readUInt16BE(rangeAt);
      const glyph = range ? cmap.readUInt16BE(rangeAt + range + 2 * (code - first)) : code;
      return (glyph + delta) & 0xffff;
    }
  }
  throw new Error('No glyph for ' + code);
}

function glyphData({ head, loca, glyf }, index) {
  const long = head.readInt16BE(50);
  const offset = (i) => (long ? loca.readUInt32BE(4 * i) : 2 * loca.readUInt16BE(2 * i));
  return glyf.subarray(offset(index), offset(index + 1));
}

/** Centres a simple glyph on the advance and drops its hinting. */
function centred(glyph, advance) {
  const contours = glyph.readInt16BE(0);
  if (contours < 1) throw new Error('Expected a simple outline');
  const [xMin, yMin, xMax, yMax] = [2, 4, 6, 8].map((at) => glyph.readInt16BE(at));
  const points = glyph.readUInt16BE(10 + 2 * (contours - 1)) + 1;
  let at = 10 + 2 * contours;
  at += 2 + glyph.readUInt16BE(at);
  const flags = [];
  while (flags.length < points) {
    const flag = glyph[at++];
    flags.push(flag);
    if (flag & 8) for (let n = glyph[at++]; n > 0; n -= 1) flags.push(flag);
  }
  const deltas = (short, same) =>
    flags.map((flag) => {
      if (flag & short) return flag & same ? glyph[at++] : -glyph[at++];
      if (flag & same) return 0;
      at += 2;
      return glyph.readInt16BE(at - 2);
    });
  const xs = deltas(2, 16);
  const ys = deltas(4, 32);
  const left = Math.round((advance - (xMax - xMin)) / 2);
  xs[0] += left - xMin;

  const out = [];
  const int16 = (...values) => values.forEach((v) => out.push((v >> 8) & 255, v & 255));
  int16(contours, left, yMin, left + xMax - xMin, yMax);
  out.push(...glyph.subarray(10, 10 + 2 * contours));
  int16(0);
  const pack = (values, short, same) =>
    values.map((v) => (v === 0 ? [same, []] : Math.abs(v) < 256 ? [short | (v > 0 ? same : 0), [Math.abs(v)]] : [0, [(v >> 8) & 255, v & 255]]));
  const px = pack(xs, 2, 16);
  const py = pack(ys, 4, 32);
  flags.forEach((flag, i) => out.push((flag & 1) | px[i][0] | py[i][0]));
  out.push(...px.flatMap(([, bytes]) => bytes), ...py.flatMap(([, bytes]) => bytes));
  while (out.length % 4) out.push(0);
  return { data: Buffer.from(out), left, xMax: left + xMax - xMin, points, contours };
}

function build(font, weight) {
  const source = tablesOf(font);
  const advance = ADVANCES[weight];
  const digits = Array.from({ length: 10 }, (_, d) => centred(glyphData(source, glyphIndex(source, 48 + d)), advance));
  const table = (size, fill) => {
    const buffer = Buffer.alloc(size);
    fill(buffer);
    return buffer;
  };
  const head = Buffer.from(source.head);
  head.writeUInt32BE(0, 8);
  head.writeInt16BE(1, 50);
  const hhea = Buffer.from(source.hhea);
  hhea.writeUInt16BE(advance, 10);
  hhea.writeUInt16BE(11, 34);
  const names = [
    [0, 'Copyright 2021 The Be Vietnam Pro Project Authors (https://github.com/bettergui/BeVietnamPro)'],
    [1, 'Sai Gon Guide Digits'],
    [2, 'Regular'],
    [4, `Sai Gon Guide Digits ${weight}`],
    [6, `SaiGonGuideDigits-${weight}`],
    [13, 'SIL Open Font License 1.1. Modified from Be Vietnam Pro: digits only, equal widths.'],
    [14, 'https://openfontlicense.org']
  ].map(([id, text]) => [id, Buffer.from(text, 'utf16le').swap16()]);
  const loca = [0, 0];
  digits.forEach(({ data }) => loca.push(loca[loca.length - 1] + data.length));

  const tables = {
    'OS/2': source['OS/2'],
    cmap: table(12 + 32, (b) => {
      [0, 1, 3, 1, 0, 12, 4, 32, 0, 4, 4, 1, 0, 57, 0xffff, 0, 48, 0xffff, 1 - 48, 1, 0, 0].forEach((v, i) => b.writeUInt16BE(v & 0xffff, 2 * i));
    }),
    glyf: Buffer.concat(digits.map(({ data }) => data)),
    head,
    hhea,
    hmtx: table(44, (b) => [0, ...digits.map(({ left }) => left)].forEach((left, i) => {
      b.writeUInt16BE(advance, 4 * i);
      b.writeInt16BE(left, 4 * i + 2);
    })),
    loca: table(4 * loca.length, (b) => loca.forEach((v, i) => b.writeUInt32BE(v, 4 * i))),
    maxp: table(32, (b) => {
      source.maxp.copy(b, 0, 0, 32);
      b.writeUInt16BE(11, 4);
      b.writeUInt16BE(Math.max(...digits.map(({ points }) => points)), 6);
      b.writeUInt16BE(Math.max(...digits.map(({ contours }) => contours)), 8);
      b.writeUInt16BE(0, 26);
    }),
    name: Buffer.concat([
      table(6 + 12 * names.length, (b) => {
        b.writeUInt16BE(names.length, 2);
        b.writeUInt16BE(b.length, 4);
        let offset = 0;
        names.forEach(([id, text], i) => {
          [3, 1, 0x409, id, text.length, offset].forEach((v, k) => b.writeUInt16BE(v, 6 + 12 * i + 2 * k));
          offset += text.length;
        });
      }),
      ...names.map(([, text]) => text)
    ]),
    post: table(32, (b) => {
      source.post.copy(b, 0, 0, 32);
      b.writeUInt32BE(0x00030000, 0);
    })
  };

  const tags = Object.keys(tables);
  const checksum = (data) => {
    const padded = Buffer.concat([data, Buffer.alloc((4 - (data.length % 4)) % 4)]);
    let sum = 0;
    for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
    return sum;
  };
  const power = 2 ** Math.floor(Math.log2(tags.length));
  const directory = table(12 + 16 * tags.length, (b) => {
    b.writeUInt32BE(0x00010000, 0);
    [tags.length, 16 * power, Math.log2(power), 16 * (tags.length - power)].forEach((v, i) => b.writeUInt16BE(v, 4 + 2 * i));
    let offset = b.length;
    tags.forEach((tag, i) => {
      b.write(tag, 12 + 16 * i, 'latin1');
      [checksum(tables[tag]), offset, tables[tag].length].forEach((v, k) => b.writeUInt32BE(v, 16 + 16 * i + 4 * k));
      offset += (tables[tag].length + 3) & ~3;
    });
  });
  const whole = [directory, ...tags.map((tag) => tables[tag])].reduce((sum, part) => (sum + checksum(part)) >>> 0, 0);
  const sums = Object.fromEntries(tags.map((tag) => [tag, checksum(tables[tag])]));
  head.writeUInt32BE((0xb1b0afba - whole) >>> 0, 8);

  const packed = tags.map((tag) => {
    const small = deflateSync(tables[tag], { level: 9 });
    return small.length < tables[tag].length ? small : tables[tag];
  });
  const padded = (length) => (length + 3) & ~3;
  const header = table(44 + 20 * tags.length, (b) => {
    b.write('wOFF', 0, 'latin1');
    b.writeUInt32BE(0x00010000, 4);
    b.writeUInt16BE(tags.length, 12);
    b.writeUInt32BE(directory.length + tags.reduce((sum, tag) => sum + padded(tables[tag].length), 0), 16);
    b.writeUInt16BE(1, 20);
    let offset = b.length;
    tags.forEach((tag, i) => {
      b.write(tag, 44 + 20 * i, 'latin1');
      [offset, packed[i].length, tables[tag].length, sums[tag]].forEach((v, k) => b.writeUInt32BE(v, 48 + 20 * i + 4 * k));
      offset += padded(packed[i].length);
    });
    b.writeUInt32BE(offset, 8);
  });
  return Buffer.concat([header, ...packed.flatMap((data) => [data, Buffer.alloc(padded(data.length) - data.length)])]);
}

// An old user agent makes Google Fonts answer with whole TTF files instead of WOFF2 subsets.
const css = await (await fetch(CSS_URL, { headers: { 'User-Agent': 'Mozilla/4.0' } })).text();
for (const [, weight, url] of css.matchAll(/font-weight: (\d+);[^}]*url\(([^)]+)\)/g)) {
  const font = Buffer.from(await (await fetch(url)).arrayBuffer());
  const out = new URL(`./be-vietnam-pro-digits-${weight}.woff`, import.meta.url);
  const data = build(font, Number(weight));
  writeFileSync(out, data);
  console.log(weight, data.length + ' bytes');
}

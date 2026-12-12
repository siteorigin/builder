// Draws the reference content's pictures (#5558). Run from the repository: node tests/import-corpus/reference/posts/pictures/make.mjs
// Each is drawn here, so nothing is anyone else's work. The HEIC copy needs macOS's sips; the rest need only sharp.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const here = dirname(fileURLToPath(import.meta.url));
const out = (name) => join(here, name);

const beds = (w, h, sky, ground) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 1280 720">
<defs><linearGradient id="s" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${sky}"/><stop offset="1" stop-color="#fdf6e3"/></linearGradient></defs>
<rect width="1280" height="720" fill="url(#s)"/><rect y="430" width="1280" height="290" fill="${ground}"/>
${[0, 1, 2, 3, 4, 5].map((i) => `<rect x="${60 + i * 200}" y="${470 + (i % 2) * 40}" width="170" height="90" rx="6" fill="#8b5a2b"/>${[0, 1, 2, 3].map((j) => `<circle cx="${85 + i * 200 + j * 40}" cy="${465 + (i % 2) * 40}" r="${16 + ((i + j) % 3) * 5}" fill="#3f8f3a"/>`).join('')}`).join('')}
<circle cx="1100" cy="120" r="60" fill="#f6c343"/></svg>`;

const compost = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="600" viewBox="0 0 800 600">
<rect x="150" y="120" width="500" height="400" rx="20" fill="none" stroke="#5b3a1a" stroke-width="10"/>
<rect x="160" y="380" width="480" height="130" fill="#6b4423"/><rect x="160" y="260" width="480" height="120" fill="#a0522d"/><rect x="160" y="160" width="480" height="100" fill="#7cb342"/>
<g font-family="Helvetica, Arial, sans-serif" font-size="30" fill="#1b1b1b"><text x="670" y="215">Greens</text><text x="670" y="325">Browns</text><text x="670" y="450">Compost</text></g>
<path d="M400 40 v70" stroke="#1b1b1b" stroke-width="6" marker-end="url(#a)"/><defs><marker id="a" markerWidth="10" markerHeight="10" refX="5" refY="5" orient="auto"><path d="M0 0 L10 5 L0 10 z" fill="#1b1b1b"/></marker></defs></svg>`;

const packet = (hue, label) => `<svg xmlns="http://www.w3.org/2000/svg" width="600" height="800" viewBox="0 0 600 800">
<rect width="600" height="800" fill="hsl(${hue},45%,92%)"/><rect x="60" y="60" width="480" height="680" rx="16" fill="hsl(${hue},55%,55%)"/>
<circle cx="300" cy="330" r="150" fill="hsl(${(hue + 40) % 360},60%,40%)"/><text x="300" y="620" text-anchor="middle" font-family="Helvetica, Arial, sans-serif" font-size="56" fill="#fff">${label}</text></svg>`;

const logo = `<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240" viewBox="0 0 240 240"><title>Hillside Notes</title>
<circle cx="120" cy="120" r="112" fill="#2f6f3e"/><path d="M40 170 Q120 60 200 170 Z" fill="#a5d6a7"/><path d="M120 170 V95 M120 120 Q90 100 85 80 M120 110 Q150 95 155 75" stroke="#fdf6e3" stroke-width="8" fill="none" stroke-linecap="round"/></svg>
`;

const raster = (svg) => sharp(Buffer.from(svg));
await raster(beds(1280, 720, '#9ecbe8', '#7a5c3a')).jpeg({ quality: 78, mozjpeg: true }).toFile(out('beds.jpg'));
await raster(compost).png({ compressionLevel: 9 }).toFile(out('compost-layers.png'));
await raster(packet(10, 'Tomato')).jpeg({ quality: 78, mozjpeg: true }).toFile(out('packet-tomato.jpg'));
await raster(packet(120, 'Pea')).webp({ quality: 75 }).toFile(out('packet-pea.webp'));
await raster(packet(45, 'Squash')).png({ compressionLevel: 9, palette: true }).toFile(out('packet-squash.png'));
await raster(packet(280, 'Bean')).jpeg({ quality: 85 }).toFile(out('packet-bean-source.jpg'));
execFileSync('sips', ['-s', 'format', 'heic', out('packet-bean-source.jpg'), '--out', out('packet-bean.heic')], { stdio: 'ignore' });
execFileSync('rm', [out('packet-bean-source.jpg')]);
await raster(beds(1600, 900, '#c5d8e8', '#5e7d3a')).webp({ quality: 70 }).toFile(out('greenhouse.webp'));
writeFileSync(out('logo.svg'), logo);

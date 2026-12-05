// From the worktree root: node client/scripts/build-landing-route.mjs
// Six serial OSRM driving requests. Only replace the snapshot after all six succeed.
import { readFile, writeFile, rename } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';

const snapshot = new URL('../src/lib/catalogSnapshot.json', import.meta.url);
const output = new URL('../src/data/landingRouteGeometry.json', import.meta.url);
const { sampleDayPlaces } = JSON.parse(await readFile(snapshot, 'utf8'));
const stops = sampleDayPlaces.map(({ longitude, latitude }) => [longitude, latitude]);

// Douglas–Peucker in local metres, retaining the snapped road endpoints.
function simplify(points) {
  if (points.length < 3) return points;
  const [lng, lat] = points[0];
  const metreX = 111195 * Math.cos(lat * Math.PI / 180);
  const meters = ([x, y]) => [(x - lng) * metreX, (y - lat) * 111195];
  const [dx, dy] = meters(points.at(-1));
  const squared = dx * dx + dy * dy;
  let largest = 5;
  let pivot = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = meters(points[i]);
    const t = squared ? Math.max(0, Math.min(1, (x * dx + y * dy) / squared)) : 0;
    const distance = Math.hypot(x - t * dx, y - t * dy);
    if (distance > largest) {
      largest = distance;
      pivot = i;
    }
  }
  if (!pivot) return [points[0], points.at(-1)];
  return [...simplify(points.slice(0, pivot + 1)).slice(0, -1), ...simplify(points.slice(pivot))];
}

const legs = [];
for (let i = 1; i < stops.length; i++) {
  if (i > 1) await delay(1100);
  const pair = stops.slice(i - 1, i + 1).join(';');
  const response = await fetch(`https://router.project-osrm.org/route/v1/driving/${pair}?overview=full&geometries=geojson`, {
    headers: { 'User-Agent': 'Travel-AI-HCMC/1.0 (static demo route generator)' },
    signal: AbortSignal.timeout(30000)
  });
  if (!response.ok) throw new Error(`OSRM leg ${i}: HTTP ${response.status}`);
  const result = await response.json();
  const coordinates = result.routes?.[0]?.geometry?.coordinates;
  if (result.code !== 'Ok' || !Array.isArray(coordinates) || coordinates.length < 2 ||
      !coordinates.every(p => p.length === 2 && p.every(Number.isFinite))) {
    throw new Error(`OSRM leg ${i}: invalid route (${result.code})`);
  }
  legs.push(simplify(coordinates));
  console.log(`Leg ${i}: ${coordinates.length} → ${legs.at(-1).length} vertices`);
}
const temporary = new URL(output.href + '.tmp-' + process.pid);
await writeFile(temporary, JSON.stringify({ stops, legs }) + '\n');
await rename(temporary, output);

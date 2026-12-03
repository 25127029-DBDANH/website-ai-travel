export const LEG_COLORS = [
  { color: '#C0392B', name: 'trip.route.color.red' },
  { color: '#2563EB', name: 'trip.route.color.blue' },
  { color: '#047857', name: 'trip.route.color.green' },
  { color: '#7C3AED', name: 'trip.route.color.purple' },
  { color: '#B45309', name: 'trip.route.color.amber' },
  { color: '#BE185D', name: 'trip.route.color.pink' }
];

export function legColor(index) {
  return LEG_COLORS[index % LEG_COLORS.length].color;
}

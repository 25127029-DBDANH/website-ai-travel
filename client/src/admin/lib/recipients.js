// T-263: who receives an admin notification. Pure helpers for AdminNotificationsPage.
export const AUDIENCES = ['selected', 'accounts', 'web'];
export const MATCH_PREVIEW = 8;
// The API takes at most this many ids in one send.
export const MAX_SELECTED = 10_000;
const MATCH_PAGE = 100;

/** `group` is the keyword while the people are exactly "everyone matching it", else null. */
export const NO_RECIPIENTS = Object.freeze({ people: [], group: null });

export function addPeople(selection, users) {
  const known = new Set(selection.people.map((person) => person.id));
  const added = users.filter((user) => user?.id && !known.has(user.id) && known.add(user.id));
  return added.length ? { people: [...selection.people, ...added], group: null } : selection;
}

export function removePerson(selection, id) {
  return { people: selection.people.filter((person) => person.id !== id), group: null };
}

export function addGroup(selection, { q, users, total }) {
  const next = addPeople(selection, users);
  const wholeGroup = selection.people.length === 0 && next.people.length === total;
  return wholeGroup ? { people: next.people, group: q } : next;
}

/** Reads every account matching `q`. Oldest first, so sign-ups meanwhile cannot shift the pages. */
export async function loadMatches(listUsers, q, { signal, onProgress } = {}) {
  const byId = new Map();
  for (let page = 1; ; page += 1) {
    const res = await listUsers({ q, sort: 'created_at', page, page_size: MATCH_PAGE }, { signal });
    const items = Array.isArray(res?.items) ? res.items : [];
    const total = Number(res?.total) || 0;
    items.forEach((user) => byId.set(user.id, user));
    onProgress?.(byId.size, total);
    if (items.length < MATCH_PAGE || page * MATCH_PAGE >= total) return { users: [...byId.values()], total };
  }
}

/** The API's target. A whole group goes by keyword, so the history can say which group it was. */
export function toTarget(audience, selection) {
  if (audience === 'accounts') return { mode: 'all' };
  if (selection.group) return { mode: 'search', q: selection.group };
  return { mode: 'selected', user_ids: selection.people.map((person) => person.id) };
}

/**
 * What to do after a failed send:
 * 'unknown'  the answer was lost, so it may have been sent
 * 'changed'  the number of recipients moved since the preview
 * 'already'  an earlier attempt with this key went through
 * 'nobody'   no recipient left
 * 'refused'  anything else: certainly not sent
 */
export function classifySendError(error) {
  if (error?.code === 'ADMIN_RECIPIENT_COUNT_CHANGED') return 'changed';
  if (error?.code === 'ADMIN_REQUEST_KEY_CONFLICT') return 'already';
  if (error?.code === 'ADMIN_NO_RECIPIENTS') return 'nobody';
  const status = Number(error?.status) || 0;
  return status === 0 || status === 408 || status >= 500 ? 'unknown' : 'refused';
}

export function personName(person) {
  return `@${person.username || person.id}`;
}

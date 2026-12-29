import { X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { adminApi } from '../../lib/adminApi.js';
import { isAbortError } from '../../lib/api.js';
import { useAdminI18n } from '../hooks/useAdminI18n.js';
import { formatAdminNumber } from '../lib/adminFormat.js';
import {
  addGroup,
  addPeople,
  loadMatches,
  MATCH_PREVIEW,
  MAX_SELECTED,
  NO_RECIPIENTS,
  personName,
  removePerson
} from '../lib/recipients.js';
import { FilterSearchInput } from './FilterBar.jsx';
import StatusBadge from './StatusBadge.jsx';

const SEARCH_DELAY_MS = 250;
const CHIPS_SHOWN = 12;
const QUERY_MAX = 254;

/** Search accounts by email, username or name; tick people one by one or take the whole match. */
export default function RecipientPicker({ selection, onChange }) {
  const id = useId();
  const { ta, lang } = useAdminI18n();
  const [draft, setDraft] = useState('');
  const [found, setFound] = useState(null);
  const [searching, setSearching] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [progress, setProgress] = useState(null);
  const [groupFailed, setGroupFailed] = useState(false);
  const groupRequest = useRef(null);
  const chips = useRef(null);

  const query = draft.trim().slice(0, QUERY_MAX);
  const count = (value) => formatAdminNumber(value, lang);
  const chosen = new Set(selection.people.map((person) => person.id));

  useEffect(() => {
    setFailed(false);
    setGroupFailed(false);
    if (!query) {
      setFound(null);
      setSearching(false);
      return undefined;
    }
    const controller = new AbortController();
    setSearching(true);
    const timer = window.setTimeout(() => {
      adminApi
        .listUsers({ q: query, page: 1, page_size: MATCH_PREVIEW }, { signal: controller.signal })
        .then((res) => {
          if (controller.signal.aborted) return;
          setFound({ q: query, items: Array.isArray(res?.items) ? res.items : [], total: Number(res?.total) || 0 });
          setSearching(false);
        })
        .catch((err) => {
          if (controller.signal.aborted || isAbortError(err)) return;
          setFound(null);
          setFailed(true);
          setSearching(false);
        });
    }, SEARCH_DELAY_MS);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [query, attempt]);

  useEffect(() => () => groupRequest.current?.abort(), []);

  async function chooseGroup() {
    if (progress) return;
    const controller = new AbortController();
    groupRequest.current = controller;
    setGroupFailed(false);
    setProgress({ done: 0, total: found.total });
    try {
      const { q } = found;
      const { users, total } = await loadMatches(adminApi.listUsers, q, {
        signal: controller.signal,
        onProgress: (done, all) => !controller.signal.aborted && setProgress({ done, total: all })
      });
      if (!controller.signal.aborted) onChange((current) => addGroup(current, { q, users, total }));
    } catch (err) {
      if (!controller.signal.aborted && !isAbortError(err)) setGroupFailed(true);
    } finally {
      if (!controller.signal.aborted) setProgress(null);
    }
  }

  function removeChip(person, index) {
    onChange((current) => removePerson(current, person.id));
    // The pressed button disappears: keep the keyboard next to where it was.
    requestAnimationFrame(() => {
      const buttons = chips.current?.querySelectorAll('button[data-chip]') ?? [];
      (buttons[Math.min(index, buttons.length - 1)] ?? document.getElementById(`${id}-search`))?.focus();
    });
  }

  const allShownChosen = found?.items.length > 0 && found.items.every((user) => chosen.has(user.id));
  const groupChosen = allShownChosen && (found.total <= found.items.length || selection.group === found.q);
  const tooMany = found?.total > MAX_SELECTED;

  let status = ta('admin.recipients.hint');
  if (searching && !found) status = ta('admin.recipients.searching');
  else if (failed) status = '';
  else if (found) {
    status = found.total
      ? ta('admin.recipients.matches', { total: count(found.total), shown: count(found.items.length) })
      : ta('admin.recipients.noMatch', { q: found.q });
  }

  return (
    <div className="space-y-4">
      <div
        onKeyDown={(event) => {
          // Enter in the search box must not submit the message form around it.
          if (event.key === 'Enter' && event.target.id === `${id}-search`) event.preventDefault();
        }}
      >
        <FilterSearchInput
          id={`${id}-search`}
          label={ta('admin.recipients.search')}
          placeholder={ta('admin.recipients.placeholder')}
          value={draft}
          onChange={setDraft}
        />
        <p role="status" className="mt-1.5 break-words text-xs text-vn-muted">
          {status}
        </p>
        {failed ? (
          <div role="alert" className="mt-1.5 flex flex-wrap items-center gap-3 text-sm font-medium text-vn-lacquer-deep">
            <span>{ta('admin.recipients.searchError')}</span>
            <button
              type="button"
              onClick={() => setAttempt((value) => value + 1)}
              className="btn-secondary !min-h-[44px] !px-4 !py-2 text-sm"
            >
              {ta('admin.retry')}
            </button>
          </div>
        ) : null}

        {found?.items.length ? (
          <div className="mt-2 overflow-hidden rounded-xl border border-vn-rule">
            <ul aria-label={ta('admin.recipients.results')} aria-busy={searching} className="m-0 list-none divide-y divide-vn-rule/70 p-0">
              {found.items.map((user) => (
                <li key={user.id}>
                  <label className="flex min-h-[52px] cursor-pointer items-center gap-3 px-3.5 py-2 transition-colors duration-150 hover:bg-vn-paper has-[:checked]:bg-vn-lacquer/[0.07]">
                    <input
                      type="checkbox"
                      checked={chosen.has(user.id)}
                      onChange={(event) => {
                        const { checked } = event.target;
                        onChange((current) => (checked ? addPeople(current, [user]) : removePerson(current, user.id)));
                      }}
                      className="h-[18px] w-[18px] shrink-0 accent-vn-lacquer"
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-semibold text-vn-ink">
                        {personName(user)}
                        {user.full_name ? <span className="font-normal text-vn-ink-2">{` · ${user.full_name}`}</span> : null}
                      </span>
                      <span className="block truncate text-xs text-vn-muted" title={user.email || undefined}>
                        {user.email || ta('admin.recipients.noEmail')}
                      </span>
                    </span>
                    {user.is_active === false ? (
                      <StatusBadge tone="danger">{ta('admin.users.statusInactive')}</StatusBadge>
                    ) : null}
                  </label>
                </li>
              ))}
            </ul>
            {groupChosen || found.total === 1 ? null : (
              <div className="border-t border-vn-rule bg-vn-paper px-3.5 py-2.5">
                {tooMany ? (
                  <p className="text-xs text-vn-ink-2">
                    {ta('admin.recipients.tooMany', { total: count(found.total), max: count(MAX_SELECTED) })}
                  </p>
                ) : (
                  <button
                    type="button"
                    onClick={chooseGroup}
                    aria-disabled={Boolean(progress) || searching}
                    className="btn-secondary !min-h-[44px] !px-4 !py-2 text-sm aria-disabled:opacity-60"
                  >
                    {progress
                      ? ta('admin.recipients.choosingAll', { done: count(progress.done), total: count(progress.total) })
                      : ta('admin.recipients.chooseAll', { total: count(found.total) })}
                  </button>
                )}
                <p role="alert" className="mt-1.5 text-xs font-medium text-vn-lacquer-deep empty:hidden">
                  {groupFailed ? ta('admin.recipients.chooseAllError') : ''}
                </p>
              </div>
            )}
          </div>
        ) : null}
      </div>

      {selection.people.length ? (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
            <p className="min-w-0 break-words text-sm font-semibold text-vn-ink">
              {selection.group
                ? ta('admin.recipients.chosenGroup', { count: count(selection.people.length), q: selection.group })
                : ta('admin.recipients.chosen', { count: count(selection.people.length) })}
            </p>
            <button
              type="button"
              onClick={() => {
                onChange(NO_RECIPIENTS);
                document.getElementById(`${id}-search`)?.focus();
              }}
              className="min-h-[44px] text-sm font-semibold text-vn-lacquer-deep underline underline-offset-2"
            >
              {ta('admin.recipients.clear')}
            </button>
          </div>
          <ul ref={chips} aria-label={ta('admin.recipients.chosenList')} className="m-0 mt-1 flex list-none flex-wrap gap-2 p-0">
            {selection.people.slice(0, CHIPS_SHOWN).map((person, index) => (
              <li
                key={person.id}
                className="inline-flex max-w-full items-center rounded-xl border border-vn-rule bg-vn-paper pl-3 text-sm font-medium text-vn-ink"
              >
                <span className="min-w-0 truncate" title={person.email || undefined}>
                  {personName(person)}
                </span>
                <button
                  type="button"
                  data-chip
                  onClick={() => removeChip(person, index)}
                  aria-label={ta('admin.recipients.remove', { name: personName(person) })}
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-xl text-vn-muted transition-colors duration-150 hover:bg-vn-paper-2 hover:text-vn-ink"
                >
                  <X className="h-4 w-4" aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
          {selection.people.length > CHIPS_SHOWN ? (
            <p className="mt-2 text-xs text-vn-muted">
              {ta('admin.recipients.more', { count: count(selection.people.length - CHIPS_SHOWN) })}
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

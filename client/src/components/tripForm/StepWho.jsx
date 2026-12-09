import { Bike, Bus, Car, CarFront, Check, Footprints, Heart, User, Users, UsersRound } from 'lucide-react';
import { useMemo } from 'react';
import { cn } from '../../lib/cn.js';
import { companionsPatch, groupSizeDropdownPatch } from '../../lib/tripFormLogic.js';
import { suggestTransport, TRIP_OPTION_VALUES } from '../../lib/tripOptions.js';
import { isGroupCompanion, isLargeGroupWalk } from '../../lib/tripWizardLogic.js';
import OptionSelect from '../form/OptionSelect.jsx';
import { FieldError, HIGHLIGHT_RING, StepHeader } from './controls.jsx';

const COMPANION_ICONS = { solo: User, couple: Heart, friends: Users, family: UsersRound };
const TRANSPORT_ICONS = {
  grab_bike: Bike,
  grab_car: Car,
  self_drive: CarFront,
  public: Bus,
  walk: Footprints
};
const GROUP_SIZES = Array.from({ length: 20 }, (_, i) => i + 1);

export default function StepWho({ form, onPatch, errors, t, highlighted, headingRef }) {
  const hl = (key) => (highlighted?.has(key) ? HIGHLIGHT_RING : '');
  const errorText = (field) => (errors?.[field] ? t(`form.validation.${errors[field]}`) : '');
  const suggested = suggestTransport(form);
  const walkDisabled = form.mobility === 'limited';

  const isGroupType = isGroupCompanion(form.companions);
  const largeGroupWalk = isLargeGroupWalk(form);
  const groupSizeOptions = useMemo(
    () =>
      GROUP_SIZES.map((count) => ({
        value: count,
        label: t('form.options.groupCount', { count }),
        icon: count === 1 ? User : Users,
        disabled: isGroupType && count < 2
      })),
    [t, isGroupType]
  );

  const transportOptions = useMemo(
    () =>
      TRIP_OPTION_VALUES.transport_mode.map((mode) => ({
        value: mode,
        label: t(`form.option.transport_mode.${mode}`),
        icon: TRANSPORT_ICONS[mode] || Car,
        badge: suggested === mode ? t('form.transport.suggested') : undefined,
        disabled: walkDisabled && mode === 'walk'
      })),
    [suggested, t, walkDisabled]
  );

  return (
    <div className="space-y-6">
      <StepHeader
        headingRef={headingRef}
        title={t('form.step.who.title')}
        hint={t('form.step.who.hint')}
      />

      <fieldset
        id="trip-companions"
        tabIndex={-1}
        aria-invalid={Boolean(errors?.companions) || undefined}
        aria-describedby={errors?.companions ? 'trip-companions-error' : undefined}
        className={cn('min-w-0 outline-none', hl('companions'))}
      >
        <legend className="label">
          {t('form.options.companions')} <span aria-hidden="true" className="text-rose-600">*</span>
        </legend>
        <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          {TRIP_OPTION_VALUES.companions.map((option) => {
            const Icon = COMPANION_ICONS[option];
            const selected = form.companions === option;
            return (
              <button
                key={option}
                type="button"
                aria-pressed={selected}
                onClick={() => onPatch(companionsPatch(form, option))}
                className={cn(
                  'relative flex min-h-20 flex-col items-center justify-center gap-1 rounded-xl border px-2 py-3 text-center transition-colors',
                  selected
                    ? 'border-vn-lacquer bg-vn-lacquer/10 text-vn-lacquer-deep'
                    : 'border-vn-rule bg-vn-paper-hi text-vn-ink hover:border-vn-lacquer-soft'
                )}
              >
                {selected && (
                  <span
                    aria-hidden="true"
                    className="absolute right-1.5 top-1.5 grid h-4 w-4 place-items-center rounded-full bg-vn-lacquer text-white"
                  >
                    <Check className="h-2.5 w-2.5" strokeWidth={3} />
                  </span>
                )}
                <Icon className="h-5 w-5 shrink-0" aria-hidden="true" />
                <span className="text-sm font-bold">{t(`form.option.companions.${option}`)}</span>
                <span className="text-[11px] font-medium leading-snug text-vn-ink-2">
                  {t(`form.companion.${option}.desc`)}
                </span>
              </button>
            );
          })}
        </div>
        <FieldError id="trip-companions-error" message={errorText('companions')} />
      </fieldset>

      <div className="grid gap-5 sm:grid-cols-2">
        <div className={cn('min-w-0', hl('group_size'))}>
          <span id="trip-group-size-label" className="label">
            {t('form.options.group_size')} <span aria-hidden="true" className="text-rose-600">*</span>
          </span>
          <OptionSelect
            id="trip-group-size"
            labelId="trip-group-size-label"
            describedBy={errors?.group_size ? 'trip-group-size-error' : undefined}
            invalid={Boolean(errors?.group_size)}
            options={groupSizeOptions}
            value={form.group_size}
            onChange={(size) => onPatch(groupSizeDropdownPatch(form, size))}
            dataSelect="group-size"
          />
          <FieldError id="trip-group-size-error" message={errorText('group_size')} />
        </div>

        <div className={cn('min-w-0', hl('transport_mode'))}>
          <span id="trip-transport-label" className="label">
            {t('form.options.transport_mode')}
          </span>
          <OptionSelect
            id="trip-transport-mode"
            labelId="trip-transport-label"
            describedBy="trip-transport-hint"
            options={transportOptions}
            value={form.transport_mode}
            onChange={(mode) => onPatch({ transport_mode: mode, transport_manual: true })}
            dataSelect="transport-mode"
          />
          <p
            id="trip-transport-hint"
            className={`mt-1.5 text-xs leading-relaxed ${!walkDisabled && largeGroupWalk ? 'font-medium text-amber-800' : 'text-vn-ink-2'}`}
          >
            {walkDisabled
              ? t('form.transportWalkDisabled')
              : largeGroupWalk
                ? t('form.transport.largeGroupWalkHint')
                : t('form.transport.hint')}
          </p>
        </div>
      </div>
    </div>
  );
}

import { useI18n } from '../../i18n/I18nContext.jsx';
import { VEHICLE_MODELS } from './dayRouteMapLogic.js';

const vehicleDir = '/images/landing/vehicles';

function VehicleImage({ model, className }) {
  return (
    <img
      src={`${vehicleDir}/${model}.webp`}
      srcSet={`${vehicleDir}/${model}.webp 1x, ${vehicleDir}/${model}@2x.webp 2x`}
      alt="" width="36" height="20" loading="lazy" decoding="async" draggable={false} className={className}
    />
  );
}

export default function RouteVehiclePicker({ groups = false, group, model, onSelect }) {
  const { t } = useI18n();
  const options = groups ? Object.keys(VEHICLE_MODELS) : VEHICLE_MODELS[group];
  const name = groups ? 'day-vehicle-group' : 'day-vehicle-model';
  return (
    <div role="radiogroup" aria-label={t(groups ? 'landing.vehicle.group' : 'landing.vehicle.model')}
      className={groups
        ? 'inline-flex shrink-0 rounded-xl border border-vn-rule bg-white p-0.5'
        : 'my-1 grid grid-cols-4 gap-1'}>
      {options.map((value) => (
        <label key={value} className="relative min-w-0 cursor-pointer">
          <input type="radio" className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0" name={name} value={value}
            checked={value === (groups ? group : model)}
            onChange={() => onSelect(groups ? (value === 'bike' ? 'scooter' : 'sedan') : value)} />
          <span className={`flex min-h-[44px] min-w-[44px] items-center justify-center gap-1 rounded-lg px-1 text-center text-xs font-bold leading-tight text-vn-ink peer-checked:bg-vn-lacquer-deep peer-checked:text-white peer-focus-visible:outline peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-vn-ink ${groups ? 'whitespace-nowrap px-2 sm:px-3' : 'h-full flex-col border border-vn-rule bg-white py-1 sm:flex-row'}`}>
            {!groups && <VehicleImage model={value} className="h-4 w-8 object-contain sm:h-5 sm:w-9" />}
            {t(`landing.vehicle.${value}`)}
          </span>
        </label>
      ))}
    </div>
  );
}

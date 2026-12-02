import { Settings, X } from 'lucide-react';
import { useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { usePreferences } from '../context/PreferencesContext.jsx';
import { useI18n } from '../i18n/I18nContext.jsx';
import { VEHICLE_MODELS } from './landing/dayRouteMapLogic.js';

function Choices({ label, options, value, change }) {
  return <fieldset><legend>{label}</legend><div className="quick-choices">
    {options.map(([key, name]) => <button key={key} aria-pressed={key === value}
      onClick={() => change(key)}>{name}</button>)}
  </div></fieldset>;
}

export default function QuickSettingsMenu() {
  const { prefs, update, clear } = usePreferences();
  const { t, lang, setLang } = useI18n();
  const q = key => t('quick.' + key);
  const id = useId();
  const dialog = useRef(null);
  const trigger = useRef(null);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState('');
  const close = () => dialog.current.close();
  function show() {
    const bounds = trigger.current.getBoundingClientRect();
    dialog.current.style.setProperty('--trigger-left', bounds.left + 'px');
    dialog.current.style.setProperty('--trigger-bottom', bounds.bottom + 6 + 'px');
    setStatus('');
    dialog.current.showModal();
    setOpen(true);
  }
  const choices = (field, label, values) => <Choices label={q(label)} value={prefs[field]}
    options={values.map(key => [key, q(key)])} change={value => update({ [field]: value })} />;
  const slider = (field, label, min, max, step, unit) => <label className="quick-range">
    <span>{q(label)}</span><output>{prefs[field]}{unit}</output>
    <input type="range" aria-label={q(label)} aria-valuetext={prefs[field] + unit}
      value={prefs[field]} min={min} max={max} step={step}
      onChange={event => update({ [field]: event.target.valueAsNumber })} />
  </label>;
  return <>
    <button ref={trigger} className="quick-trigger" aria-label={q('title')} aria-haspopup="dialog"
      aria-expanded={open} aria-controls={id} onClick={show}><Settings size={18} aria-hidden /></button>
    <dialog id={id} ref={dialog} aria-labelledby={id + '-title'} className="quick-dialog" data-lenis-prevent
      onClose={() => { setOpen(false); trigger.current?.focus(); }}
      onClick={event => {
        if (event.target !== dialog.current) return;
        const r = dialog.current.getBoundingClientRect();
        if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close();
      }}>
      <header><h2 id={id + '-title'}>{q('title')}</h2>
        <button aria-label={q('close')} onClick={close}><X size={18} aria-hidden /></button></header>
      <section><h3>{q('general')}</h3>
        <Choices label={q('language')} value={lang} options={ [['vi', 'Tiếng Việt'], ['en', 'English']] } change={setLang} />
        {choices('fontSize', 'font', ['sm', 'md', 'lg'])}
        {choices('reducedMotion', 'motion', ['system', 'on', 'off'])}
      </section>
      <section><h3>{q('image')}</h3>
        {slider('landingBgOpacity', 'opacity', 40, 100, 5, '%')}
        {slider('landingBgBlur', 'blur', 0, 12, 1, 'px')}
        <button onClick={() => update({ landingBgOpacity: 100, landingBgBlur: 0 })}>{q('reset')}</button>
      </section>
      <section><h3>{q('trip')}</h3>
        <label>{q('vehicle')}<select value={prefs.defaultVehicle} onChange={e => update({ defaultVehicle: e.target.value })}>
          {Object.entries(VEHICLE_MODELS).map(([group, models]) => <optgroup key={group} label={t('landing.vehicle.' + group)}>
            {models.map(model => <option value={model} key={model}>{t('landing.vehicle.' + model)}</option>)}
          </optgroup>)}
        </select></label>
        {[['tripReminders', 'reminders'], ['arrivalCheckDefault', 'arrival']].map(([field, label]) =>
          <button className="quick-switch" key={field} role="switch" aria-checked={prefs[field]}
            onClick={() => update({ [field]: !prefs[field] })}>{q(label)}<span aria-hidden>{q(prefs[field] ? 'on' : 'off')}</span></button>)}
      </section>
      <section><h3>{q('privacy')}</h3>
        {status === 'confirm' ? <div className="quick-choices">
          <button onClick={() => setStatus('')}>{q('cancel')}</button>
          <button onClick={() => setStatus(clear() ? 'cleared' : 'failed')}>{q('confirm')}</button>
        </div> : <button onClick={() => setStatus('confirm')}>{q('clear')}</button>}
        <p role="status">{['cleared', 'failed'].includes(status) && q(status)}</p>
        <Link to="/settings" onClick={close}>{q('account')}</Link>
      </section>
    </dialog>
  </>;
}

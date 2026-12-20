import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTripSentence } from '../src/lib/sentenceParser.js';
import { applyParsedToForm, defaultTripForm, describeFilledFields, quickSampleTravelDate } from '../src/lib/tripFormLogic.js';
import { hasParsedTripContent } from '../src/lib/tripOptions.js';
import { translations } from '../src/i18n/translations.js';

const now = new Date('2026-12-19T17:30:00Z'); // Sunday in HCMC
const parse = (text) => parseTripSentence(text, now);
for (const [text, start, end] of [
  ['từ 8h đến 21h','08:00','21:00'], ['8h30-20h','08:30','20:00'],
  ['08:30 đến 20:00','08:30','20:00'], ['9 giờ sáng đến 5 giờ chiều','09:00','17:00'],
  ['8 giờ rưỡi','08:30','21:00'], ['hôm nay 8h sáng tới 6h chiều','08:00','18:00'],
  ['bắt đầu 7h30 sáng kết thúc 10h tối','07:30','22:00'], ['9am to 8pm','09:00','20:00'],
  ['8:00-18:00','08:00','18:00'], ['8h đến 5h','08:00','17:00'],
  ['lúc 12h trưa','12:00','21:00'], ['until 11pm','08:30','23:00'],
  ['at 12am','00:00','21:00'], ['từ 7h tới 11h đêm','07:00','23:00'],
  ...['3 tiếng','chơi 3 giờ','trong 8h','24/7','mở cửa 24h','3 triệu, 4 người ở quận 1',
    '25/12 đến 28/12','from 7pm','until 9am','8h đến 10h','at 25:60'].map(s => [s,null,null])
]) test('hours: '+text, () => {
  const parsed = parse(text);
  assert.deepEqual([parsed.day_start ?? null, parsed.day_end ?? null], [start,end]);
});

for (const [text, date, days = null] of [
  ...['25-12-2026','25.12.2026','ngày 25 tháng 12','25 tháng 12 năm 2026','Dec 25',
    '25 December 2026'].map(s => [s,'2026-12-25']),
  ...['ngày mốt','ngày kia','day after tomorrow'].map(s => [s,'2026-12-22']),
  ['thứ 7 tuần sau','2026-12-26'], ['tuần sau',null], ['mùng 1 tết',null], ['31.02.2026',null],
  ...['25/12 đến 28/12','25/12 về 28/12','25-28/12','từ 25 đến 28/12'].map(s => [s,'2026-12-25',4]),
  ['30/12 đến 2/1','2026-12-30',4], ['25/12 về 28/12, đi 2 ngày','2026-12-25',2],
  ['25/12 đến 20/1','2026-12-25'], ['25/12 về 28/12, đi 15 ngày','2026-12-25']
]) test('calendar: '+text, () => {
  const parsed = parse(text);
  assert.deepEqual([parsed.travel_date, parsed.days], [date,days]);
});

for (const lang of ['en','vi']) test('placeholder: '+lang, () => {
  const parsed = parse(translations[lang]['form.quickFill.placeholder']);
  assert.deepEqual([parsed.travel_date,parsed.day_start,parsed.day_end],['2026-12-21','08:00','21:00']);
});

test('hour pair is reverted together and respects manual changes', () => {
  const parsed = parse('8am to 7pm');
  assert.ok(hasParsedTripContent(parsed));
  const first = applyParsedToForm(defaultTripForm(),parsed);
  assert.deepEqual([first.form.day_start,first.form.day_end],['08:00','19:00']);
  const replacement = applyParsedToForm(first.form,parse('cà phê'),first.parse);
  assert.deepEqual([replacement.form.day_start,replacement.form.day_end],['','']);
  const edited = applyParsedToForm({...first.form,day_end:'20:30'},parse('7am to 8pm'),first.parse);
  assert.deepEqual([edited.form.day_start,edited.form.day_end],['08:00','20:30']);
  const badge = describeFilledFields(['travel_date','day_start'],{...first.form, travel_date:'2026-12-25'},
    (key, args) => translations.vi[key].replace(/\{(\w+)\}/g,(_,k)=>args[k]),null,'vi');
  assert.match(badge.join(' '),/25\/12\/2026.*08:00–19:00/);
});

for (const [selected, expected] of [['','2026-12-21'],['2027-01-02','2027-01-02']]) {
  test('quick sample date: ' + (selected || 'tomorrow in HCMC'), () => {
    assert.equal(quickSampleTravelDate(selected, now), expected);
  });
}

for (const text of ['2 ngày quán mở 24/7', 'may 2 day trip for 2 people', 'march 5 people 2 days']) {
  test('not a date: ' + text, () => assert.equal(parse(text).travel_date, null));
}

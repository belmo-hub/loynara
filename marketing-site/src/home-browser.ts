/** Home page behaviour. Everything lives in page memory: no network, no storage. The page reads without this file. */
import { SITE } from './site.js';
import { compute, euro, signedEuro, wholeEuros } from './calc.js';

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;
const $$ = <T extends HTMLElement = HTMLElement>(selector: string) => [...document.querySelectorAll<T>(selector)];
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const STAMPS = 8;

// Menu sheet on phones: a popover, so the button, Esc, a tap outside and the expanded state need no script.
// A jump link stays on the page, so it closes the menu itself.
const sheet = $('#sheet');
sheet.addEventListener('click', event => { if ((event.target as Element).closest('a') && sheet.matches(':popover-open')) sheet.hidePopover(); });

// Hero: the visitor's tap books a stamp on the example card. The same card carries into the scene below.
const tap = $('#tap'), heroStamps = $$('#heroStamps .st'), banner = $('#heroBanner'), heroCard = $('#heroPhone .card'), heroCount = $('#heroCount');
let stamps = 3, queued = 0, hideBanner: ReturnType<typeof setTimeout> | undefined;
const goal = (have: number) => have < STAMPS ? `Noch ${STAMPS - have} Stempel bis zu deiner Prämie:` : 'Deine Prämie ist bereit:';
/** Restarts a CSS animation that is tied to a class. */
function replay(element: HTMLElement, name: string) { element.classList.remove(name); void element.offsetWidth; element.classList.add(name); }
/** Number ticker: inside its .tk box (CSS) a rising value rolls in from below, a falling one from above; with reduced
 *  motion it just changes. Duration and curve are --t-ui and --ease. */
const tokens = getComputedStyle(document.documentElement), tUi = parseFloat(tokens.getPropertyValue('--t-ui')), ease = tokens.getPropertyValue('--ease').trim();
const amount = (text: string) => Number(text.replace(/[^\d−]/g, '').replace('−', '-'));
function roll(element: HTMLElement, text: string) {
  const old = element.textContent ?? '';
  if (old === text) return;
  element.textContent = text;
  const from = amount(text) < amount(old) ? '-100%' : '100%';
  // While one roll runs (a held arrow key), later values just change, so the figure never shivers.
  if (!reduce && !element.getAnimations().length) element.animate({ transform: [`translateY(${from})`, 'none'] }, { duration: tUi, easing: ease });
}
// Every tap answers at once and books its own stamp, so a quick second tap is never swallowed.
tap.addEventListener('click', () => {
  tap.classList.add('done'); replay(tap, 'flash');
  if (stamps + queued >= STAMPS) {
    // A full card starts over only once its last stamp and the reward press have played.
    // With reduced motion nothing animates, so the reward holds while its banner shows.
    if (queued || heroCard.getAnimations({ subtree: true }).length || (reduce && banner.classList.contains('show'))) return;
    stamps = 3; heroCount.textContent = '3'; $('#heroGoal').textContent = goal(3);
    heroStamps.forEach((stamp, i) => { stamp.classList.remove('pop'); stamp.classList.toggle('on', i < 3); });
  }
  queued++;
  banner.classList.add('show'); clearTimeout(hideBanner);
  setTimeout(land, 420);
});
function land() {
  queued--;
  const stamp = heroStamps[stamps];
  stamp.style.setProperty('--rot', `${stamps % 2 ? 6 : -7}deg`);
  stamp.classList.add('on');
  if (!reduce) replay(stamp, 'pop');
  stamps++;
  roll(heroCount, String(stamps));
  $('#heroGoal').textContent = goal(stamps);
  $('#tapStatus').textContent = `Beispiel: Dein Team hat bestätigt. Stempel ${stamps} von ${STAMPS} gelandet.`;
  syncScene();
  if (stamps === STAMPS) replay(heroCard, 'press');
  if (!queued) hideBanner = setTimeout(() => banner.classList.remove('show'), 1600);
}

// Scene: four steps driven by scroll, on the hero's card. With reduced motion the steps are stacked stills (CSS).
const scene = $('#ablauf'), track = $$('.track i'), sceneStamps = $$('#sceneStamps .st'), passDots = $$('#passDots i');
let step = -1;
function syncScene(at = step) {
  const have = Math.min(STAMPS, stamps + (at >= 2 ? 1 : 0));
  sceneStamps.forEach((stamp, i) => stamp.classList.toggle('on', i < have));
  passDots.forEach((dot, i) => dot.classList.toggle('on', i < have));
  $('#sceneCount').textContent = `${have} von ${STAMPS}`;
  $('#sceneGoal').textContent = goal(have);
  return have;
}
function frame() {
  $('#top').classList.toggle('scrolled', scrollY > 8);
  if (reduce) return;
  const progress = Math.min(1, Math.max(0, -scene.getBoundingClientRect().top / (scene.offsetHeight - innerHeight)));
  const next = Math.min(3, Math.floor(progress * 4));
  if (next === step) return;
  const previous = step;
  step = next;
  scene.dataset.step = String(step);
  track.forEach((dot, i) => dot.classList.toggle('on', i <= step));
  $('#trackLabel').textContent = `${step + 1} von 4`;
  const have = syncScene(step);
  if (step === 2 && previous < 2) replay(sceneStamps[have - 1], 'pop');
}
let ticking = false;
addEventListener('scroll', () => { if (!ticking) { ticking = true; requestAnimationFrame(() => { ticking = false; frame(); }); } }, { passive: true });
frame(); syncScene(0);

// Phone bar: shows once the hero's two buttons have left the screen (at once on short screens), hides at the close.
const bar = $('#bar');
let actsGone = innerHeight <= 700, atClose = false;
// Hidden, the bar is also out of the tab order and the accessibility tree.
const showBar = () => { bar.inert = !bar.classList.toggle('show', actsGone && !atClose); };
new IntersectionObserver(([entry]) => { actsGone = innerHeight <= 700 || (!entry.isIntersecting && entry.boundingClientRect.top < 0); showBar(); }).observe($('#mobileActs'));
new IntersectionObserver(([entry]) => { atClose = entry.isIntersecting; showBar(); }, { rootMargin: '0px 0px -30% 0px' }).observe($('#anfrage'));
showBar();

// Feature tiles arrive once, as a list, the first time they come into view; the week's bars grow after them.
const bento = $('.bento');
if (!reduce && bento.getBoundingClientRect().top > innerHeight) {
  for (const list of [[...bento.children], $$('.bars i')]) list.forEach((item, i) => (item as HTMLElement).style.setProperty('--i', String(i)));
  bento.classList.add('arrive');
  // The tiles take the top of the grid; the bars sit lower, so they grow when they themselves come into view.
  for (const [target, name] of [[bento, 'in'], [$('.bars'), 'grow']] as const) {
    const seen = new IntersectionObserver(([entry]) => { if (entry.isIntersecting) { target.classList.add(name); seen.disconnect(); } }, { rootMargin: '0px 0px -15% 0px', threshold: target === bento ? 0 : 1 });
    seen.observe(target);
  }
}

// Shop chips on phones.
const chips = $$('.chips button');
chips.forEach(chip => chip.addEventListener('click', () => {
  chips.forEach(other => other.setAttribute('aria-pressed', String(other === chip)));
  $('.shops').classList.add('picked');
  $$('.shop').forEach(shop => shop.classList.toggle('show', shop.dataset.shop === chip.dataset.shop));
}));

// Calculator: the live maths (src/calc.ts) at 26 opening days.
const visits = $<HTMLInputElement>('#k'), basket = $<HTMLInputElement>('#w'), gain = $<HTMLInputElement>('#z');
function calc(announce: boolean) {
  const k = +visits.value, w = +basket.value, z = +gain.value;
  $('#ko').textContent = String(k); $('#wo').textContent = `${w} €`; $('#zo').textContent = `${z} %`;
  visits.setAttribute('aria-valuetext', `${k} Käufe`); basket.setAttribute('aria-valuetext', `${w} €`); gain.setAttribute('aria-valuetext', `${z} %`);
  const result = wholeEuros(compute({ visits: k, basket: w, days: 26, gain: z }, SITE.price.amount));
  const additional = euro(result.additional), net = signedEuro(result.net);
  // A tap on a slider's track rolls the figures in; a drag or a key moves them at once (no motion on keyboard actions).
  if (instant) { $('#res').textContent = additional; $('#net').textContent = net; }
  else { roll($('#res'), additional); roll($('#net'), net); }
  if (announce) $('#calcSay').textContent = `Zusätzlicher Monatsumsatz im Beispiel: ${additional}, nach Gebühr ${net}.`;
}
let instant = false;
$('#calcForm').addEventListener('keydown', () => { instant = true; });
$('#calcForm').addEventListener('pointerdown', () => { instant = false; });
$('#calcForm').addEventListener('pointermove', event => { instant = event.buttons > 0; });
$('#calcForm').addEventListener('input', () => calc(false));
$('#calcForm').addEventListener('change', () => calc(true));

// Request: prepares an e-mail the visitor sends themselves. Each action sets the wish it stands for.
const form = $<HTMLFormElement>('#rq'), shop = $<HTMLInputElement>('#rq-shop'), want = $<HTMLSelectElement>('#rq-want'), sent = $('#rq-sent');
$$('[data-want]').forEach(action => action.addEventListener('click', () => { want.value = action.dataset.want!; }));
// „Demo anfragen“ links here from every page; a reload or Back onto the hash keeps the wish.
if (location.hash === '#anfrage' || location.hash === '#rq') want.value = 'demo';
const requestText = () => `Geschäft: ${shop.value.trim() || '-'}\nBranche: ${$<HTMLSelectElement>('#rq-type').value || '-'}\nWunsch: ${want.selectedOptions[0].text}\n\n${$<HTMLTextAreaElement>('#rq-msg').value}`;
$('#rq-copy').addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(requestText()); sent.textContent = `Text kopiert. Schicke ihn an ${SITE.supportEmail}.`; }
  catch { sent.textContent = `Kopieren hat nicht geklappt. Schreibe uns an ${SITE.supportEmail}.`; }
  form.classList.add('ok');
});
form.addEventListener('submit', event => {
  event.preventDefault();
  const name = shop.value.trim();
  form.classList.toggle('invalid', !name);
  shop.setAttribute('aria-invalid', String(!name));
  if (!name) { form.classList.toggle('ok', false); sent.textContent = ''; shop.focus(); return; }
  form.classList.add('ok');
  sent.textContent = `Falls sich nichts öffnet, kopiere den Text und schicke ihn an ${SITE.supportEmail}.`;
  location.href = `mailto:${SITE.supportEmail}?subject=${encodeURIComponent(`Anfrage: ${name}`)}&body=${encodeURIComponent(requestText())}`;
});

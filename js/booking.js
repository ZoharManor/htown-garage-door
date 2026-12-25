// Forms and the booking popup.
//
//   details  ->  time and address  ->  done
//
// Sending the estimate form on a page opens the popup at "time and address". A "Book a Visit" button opens it at
// "details". Both send the same lead, so the business has the phone number even if no time is picked.
//
// The calendar lives in booking/Code.gs (Google Apps Script). Its address is BOOKING_URL in build.py. While that is
// empty, a sample calendar kept in this browser takes its place and the popup says so.
(() => {
  const dialog = document.getElementById('appointment');
  const api = dialog.dataset.api;
  const phone = dialog.querySelector('[data-step="done"] a').textContent;
  const $ = (selector) => dialog.querySelector(selector);
  const steps = [...dialog.querySelectorAll('[data-step]')];
  const bookForm = $('.book-form');

  const state = {
    lead: null,      // { id, name, email, zip } once the details were sent
    days: [],        // [{ date: '2026-12-25', slots: ['open', 'booked', 'past', ...] }]
    windows: [],     // ['7:00 AM - 9:00 AM', ...] in the same order as slots
    date: '',
    slot: -1,
    address: null,   // { text, zip }, only ever set by choosing from the list
    booked: null,
  };

  // Calendar ------------------------------------------------------------------------
  async function fetchJson(url, options = {}, ms = 25000, signal) {
    const stop = new AbortController();
    const timer = setTimeout(() => stop.abort(), ms);
    if (signal) signal.addEventListener('abort', () => stop.abort());
    try {
      const response = await fetch(url, { ...options, signal: stop.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }
  // A plain string body: Apps Script cannot answer the permission request browsers send before a JSON body.
  const post = (data) => fetchJson(api, { method: 'POST', body: JSON.stringify(data) });

  const live = {
    slots: () => fetchJson(`${api}?action=slots`),
    lead: (data) => post({ action: 'lead', ...data }),
    book: (data) => post({ action: 'book', ...data }),
    address: (text) => fetchJson(`${api}?action=address&q=${encodeURIComponent(text)}`),
  };

  const sample = {
    hours: [[7, 9], [9, 11], [11, 13], [13, 15], [15, 17], [17, 19], [20, 22]], // same as WINDOWS in booking/Code.gs
    key: 'htown-preview-visits',
    saved() {
      try { return JSON.parse(localStorage.getItem(this.key)) || []; } catch (e) { return []; }
    },
    async slots() {
      const now = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/Chicago', hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric',
      }).formatToParts(new Date()).map((p) => [p.type, Number(p.value)]));
      const clock = (h) => `${h % 12 || 12}:00 ${h < 12 ? 'AM' : 'PM'}`;
      const mine = this.saved();
      return {
        ok: true,
        windows: this.hours.map(([from, to]) => `${clock(from)} - ${clock(to)}`),
        days: Array.from({ length: 14 }, (_, i) => {
          const day = new Date(Date.UTC(now.year, now.month - 1, now.day + i));
          const date = day.toISOString().slice(0, 10);
          return {
            date,
            slots: this.hours.map(([from], s) => {
              if (i === 0 && now.hour * 60 + now.minute + 60 > from * 60) return 'past';
              return (day.getUTCDate() * 3 + s * 5) % 7 < 2 || mine.includes(`${date}|${s}`) ? 'booked' : 'open';
            }),
          };
        }),
      };
    },
    async lead() { return { ok: true, id: 'preview' }; },
    async book({ date, slot }) {
      const day = (await this.slots()).days.find((d) => d.date === date);
      if (!day || day.slots[slot] !== 'open') return { ok: false, error: 'taken' };
      try { localStorage.setItem(this.key, JSON.stringify([...this.saved(), `${date}|${slot}`])); } catch (e) { /* private window */ }
      return { ok: true };
    },
  };

  const calendar = api ? live : sample;
  $('[data-preview]').hidden = Boolean(api);

  // Small helpers -------------------------------------------------------------------
  function say(form, text, isError) {
    const status = form.querySelector('.form-status');
    status.hidden = !text;
    status.classList.toggle('error', Boolean(isError));
    status.textContent = text || '';
  }

  async function busy(button, text, work) {
    const label = button.textContent;
    button.disabled = true;
    button.textContent = text;
    try { return await work(); } finally {
      button.disabled = false;
      button.textContent = label;
    }
  }

  const dayText = (date, options) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', ...options });
  const longDay = (date) => dayText(date, { weekday: 'long', month: 'long', day: 'numeric' });

  // Google reCAPTCHA ------------------------------------------------------------------
  // Google calls onCaptchaReady once its script has loaded (see the script tag at the end of src/footer.html).
  const captchas = new Map(); // form -> widget number
  let captchaReady = false;

  function drawCaptcha(form) {
    const box = form.querySelector('[data-captcha]');
    if (!captchaReady || !box || captchas.has(form)) return;
    // Google's test key prints a red notice. Hide it only here and on the client preview: on the real domain it must
    // stay visible, because it means the form has no spam protection until the site's own key is in place.
    const testKey = box.dataset.sitekey.startsWith('6LeIxAcTAAAAAJcZ');
    const local = ['localhost', '127.0.0.1', 'zoharmanor.github.io'].includes(location.hostname);
    box.parentElement.classList.toggle('local-test', testKey && local);
    captchas.set(form, grecaptcha.render(box, { sitekey: box.dataset.sitekey, callback: () => say(form, '') }));
  }

  window.onCaptchaReady = () => {
    captchaReady = true;
    document.querySelectorAll('.js-form').forEach((form) => { if (!dialog.contains(form) || dialog.open) drawCaptcha(form); });
  };

  // Lead: the same handling for the form on the page and the first step of the popup ----
  const digits = (text) => text.replace(/\D/g, '');
  function isFilled(field) {
    if (!field.checkValidity() || !field.value.trim()) return false;
    if (field.name === 'phone') return digits(field.value).length >= 10;
    if (field.name === 'zip') return /^\s*\d{5}(-\d{4})?\s*$/.test(field.value);
    return true;
  }

  document.querySelectorAll('.js-form').forEach((form) => {
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fields = [...form.querySelectorAll('input[required]')];
      const wrong = fields.filter((f) => !isFilled(f));
      fields.forEach((f) => f.setAttribute('aria-invalid', wrong.includes(f)));
      if (wrong.length) {
        say(form, 'Please check the highlighted fields.', true);
        wrong[0].focus();
        return;
      }
      if (!captchas.has(form)) {
        say(form, `The "I'm not a robot" check did not load. Please refresh the page or call ${phone}.`, true);
        return;
      }
      const captcha = grecaptcha.getResponse(captchas.get(form));
      if (!captcha) {
        say(form, 'Please tick "I\'m not a robot".', true);
        return;
      }

      const data = Object.fromEntries([...new FormData(form)].filter(([k]) => k !== 'g-recaptcha-response').map(([k, v]) => [k, v.trim()]));
      say(form, '');
      let answer;
      try {
        answer = await busy(form.querySelector('[type="submit"]'), 'Sending...', () => calendar.lead({ ...data, page: document.title, captcha }));
      } catch (error) {
        answer = { ok: false };
      }
      grecaptcha.reset(captchas.get(form)); // every answer works once
      if (!answer.ok) {
        say(form, `We could not send your details. Please try again or call ${phone}.`, true);
        return;
      }
      Object.assign(state, { lead: { id: answer.id, name: data.name, email: data.email, zip: data.zip.slice(0, 5) }, booked: null });
      form.reset();
      if (!dialog.contains(form)) say(form, api ? 'Thank you. We have your details.' : 'Preview: nothing was sent.');
      openPopup();
    });
  });

  // Popup -----------------------------------------------------------------------------
  let refreshTimer;

  function showStep(name) {
    steps.forEach((step) => { step.hidden = step.dataset.step !== name; });
    $('[data-steps]').hidden = name === 'done';
    [...$('[data-steps]').children].forEach((li, i) => {
      i === (name === 'details' ? 0 : 1) ? li.setAttribute('aria-current', 'step') : li.removeAttribute('aria-current');
    });
    $('h2').textContent = { details: 'Book Your Visit', time: 'Pick a Time', done: "You're Booked" }[name];
    dialog.scrollTop = 0;
    clearInterval(refreshTimer);
    if (name === 'time') {
      const first = state.lead.name.split(/\s+/)[0];
      $('[data-hello]').textContent = `Thanks, ${first}. When should we come?`;
      loadSlots();
      refreshTimer = setInterval(loadSlots, 45000); // someone else may take a time while this is open
    }
  }

  function openPopup() {
    if (typeof setMenu === 'function') setMenu(false);
    if (!dialog.open) dialog.showModal();
    drawCaptcha($('[data-step="details"]'));
    showStep(state.booked ? 'done' : state.lead ? 'time' : 'details');
    $('h2').focus({ preventScroll: true });
  }

  document.querySelectorAll('[data-open-modal]').forEach((b) => b.addEventListener('click', openPopup));
  dialog.addEventListener('click', (e) => { if (e.target === dialog || e.target.closest('[data-close-modal]')) dialog.close(); });
  dialog.addEventListener('close', () => clearInterval(refreshTimer));

  // Days and times ----------------------------------------------------------------------
  const daysBox = $('[data-days]');
  const slotsBox = $('[data-slots]');

  function choice(group, value, disabled, checked, name) {
    const label = document.createElement('label');
    const input = document.createElement('input');
    Object.assign(input, { type: 'radio', name: group, value, disabled, checked });
    input.setAttribute('aria-label', name);
    label.append(input);
    return label;
  }
  const piece = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });

  function drawDays() {
    daysBox.replaceChildren(...state.days.map(({ date, slots }) => {
      const open = slots.filter((s) => s === 'open').length;
      const label = choice('day', date, !open, date === state.date, `${longDay(date)}, ${open ? `${open} times available` : 'no times available'}`);
      const text = document.createElement('span');
      text.append(piece('small', dayText(date, { weekday: 'short' })), piece('b', dayText(date, { day: 'numeric' })), piece('small', dayText(date, { month: 'short' })));
      label.append(text);
      return label;
    }));
  }

  function drawSlots() {
    const day = state.days.find((d) => d.date === state.date);
    $('[data-slots-title]').textContent = day ? `Arrival window on ${dayText(day.date, { weekday: 'long', month: 'short', day: 'numeric' })}` : 'Arrival window';
    slotsBox.replaceChildren(...(day ? day.slots : []).map((status, i) => {
      const note = { booked: 'Booked', past: 'Closed' }[status];
      const label = choice('slot', i, status !== 'open', i === state.slot, state.windows[i] + (note ? `, ${note.toLowerCase()}` : ''));
      const text = document.createElement('span');
      text.append(piece('b', state.windows[i].replace(/ (AM|PM)/g, '\u00a0$1'))); // breaks only at the dash
      if (note) text.append(piece('small', note));
      label.append(text);
      return label;
    }));
  }

  async function loadSlots() {
    if (!state.days.length) slotsBox.replaceChildren(piece('p', 'Loading available times...'));
    let answer;
    try { answer = await calendar.slots(); } catch (error) { answer = { ok: false }; }
    if (!answer.ok) {
      if (!state.days.length) slotsBox.replaceChildren(piece('p', `The calendar did not load. Please call ${phone} and we will book it for you.`));
      return;
    }
    // Keep the keyboard where it was: redrawing removes the button that has the focus.
    const active = dialog.contains(document.activeElement) && document.activeElement.type === 'radio' ? document.activeElement : null;
    const back = active && `input[name="${active.name}"][value="${active.value}"]`;
    state.days = answer.days;
    state.windows = answer.windows;
    const isOpen = (d) => d.slots.includes('open');
    const day = state.days.find((d) => d.date === state.date && isOpen(d)) || state.days.find(isOpen);
    if (!day || day.date !== state.date) state.slot = -1;
    state.date = day ? day.date : '';
    if (state.slot >= 0 && day.slots[state.slot] !== 'open') {
      state.slot = -1;
      say(bookForm, 'That time was just taken. Please pick another one.', true);
    }
    drawDays();
    drawSlots();
    if (back && dialog.querySelector(back)) dialog.querySelector(back).focus({ preventScroll: true });
  }

  daysBox.addEventListener('change', (e) => {
    state.date = e.target.value;
    state.slot = -1;
    say(bookForm, '');
    drawSlots();
  });
  slotsBox.addEventListener('change', (e) => {
    state.slot = Number(e.target.value);
    say(bookForm, '');
  });

  // Address: only a real one, chosen from the list -----------------------------------------
  // The list is the public address file of the State of Texas (the 911 districts). The City of Houston's own file is the
  // second source, and once the calendar is connected Google Maps is the third.
  const TEXAS = 'https://feature.geographic.texas.gov/arcgis/rest/services/Address_Points/stratmap_address_points_48_most_recent/MapServer/0/query';
  const HOUSTON = 'https://services.arcgis.com/NummVBqZSIJKUeVR/ArcGIS/rest/services/COH_SiteAddresses/FeatureServer/0/query';
  // Middle of every ZIP code around Houston (US Census), zip:latitude:longitude x 100. Asking only near the ZIP code
  // makes the state's list answer in half a second instead of five.
  const ZIPS = '77002:2976:9537 77003:2975:9535 77004:2972:9536 77005:2972:9542 77006:2974:9539 77007:2977:9541 77008:2980:9542 77009:2979:9537 77010:2975:9536 77011:2974:9531 77012:2972:9527 77013:2980:9524 77014:2998:9546 77015:2976:9517 77016:2986:9530 77017:2969:9525 77018:2983:9543 77019:2975:9541 77020:2977:9531 77021:2970:9536 77022:2983:9538 77023:2972:9532 77024:2977:9551 77025:2969:9544 77026:2980:9533 77027:2974:9545 77028:2982:9529 77029:2976:9526 77030:2971:9540 77031:2965:9555 77032:2997:9534 77033:2967:9534 77034:2962:9519 77035:2965:9548 77036:2970:9554 77037:2989:9539 77038:2992:9544 77039:2991:9534 77040:2988:9553 77041:2986:9558 77042:2974:9556 77043:2981:9558 77044:2990:9518 77045:2964:9543 77046:2973:9543 77047:2961:9539 77048:2962:9533 77049:2983:9515 77050:2990:9527 77051:2966:9538 77053:2959:9546 77054:2968:9540 77055:2980:9549 77056:2975:9547 77057:2975:9549 77058:2956:9509 77059:2961:9512 77060:2994:9540 77061:2965:9528 77062:2958:9513 77063:2974:9552 77064:2992:9555 77065:2993:9560 77066:2996:9550 77067:2995:9545 77068:3001:9549 77069:2999:9552 77070:2998:9557 77071:2965:9552 77072:2970:9559 77073:3000:9540 77074:2969:9552 77075:2962:9527 77076:2986:9538 77077:2975:9564 77078:2985:9525 77079:2978:9560 77080:2982:9552 77081:2971:9548 77082:2972:9564 77083:2969:9565 77084:2983:9566 77085:2962:9548 77086:2992:9549 77087:2969:9530 77088:2988:9545 77089:2959:9523 77090:3001:9544 77091:2985:9544 77092:2983:9548 77093:2986:9534 77094:2977:9570 77095:2991:9565 77096:2967:9548 77098:2973:9542 77099:2967:9558 77204:2972:9534 77301:3031:9543 77302:3023:9536 77303:3038:9538 77304:3033:9552 77306:3028:9531 77316:3031:9569 77318:3045:9554 77326:3050:9482 77327:3033:9492 77328:3041:9519 77336:3007:9510 77338:3001:9528 77339:3005:9522 77345:3005:9516 77346:2999:9518 77354:3021:9565 77355:3016:9575 77356:3045:9570 77357:3016:9518 77362:3016:9567 77363:3033:9586 77365:3012:9527 77368:3045:9484 77369:3044:9475 77371:3049:9498 77372:3024:9518 77373:3006:9538 77375:3009:9559 77377:3006:9568 77378:3046:9537 77379:3004:9553 77380:3014:9547 77381:3018:9550 77382:3020:9555 77384:3023:9550 77385:3019:9542 77386:3010:9536 77388:3006:9547 77389:3012:9551 77396:2995:9526 77401:2970:9546 77406:2965:9579 77407:2968:9571 77417:2947:9596 77420:2923:9592 77423:2983:9598 77429:2999:9566 77430:2926:9566 77433:2995:9574 77441:2970:9591 77444:2930:9578 77446:3009:9599 77447:3005:9583 77449:2984:9574 77450:2975:9574 77451:2946:9603 77453:2923:9602 77459:2953:9553 77461:2939:9577 77464:2962:9594 77466:2980:9601 77469:2949:9571 77471:2955:9587 77476:2968:9597 77477:2963:9557 77478:2962:9561 77479:2957:9563 77481:2947:9557 77484:3008:9593 77486:2915:9568 77489:2960:9552 77493:2985:9583 77494:2975:9582 77498:2964:9565 77502:2968:9520 77503:2969:9516 77504:2965:9519 77505:2965:9514 77506:2972:9519 77507:2962:9507 77510:2935:9509 77511:2939:9524 77515:2918:9545 77517:2936:9514 77518:2951:9499 77520:2974:9500 77521:2981:9496 77523:2978:9486 77530:2979:9511 77532:2993:9506 77534:2921:9530 77535:3005:9492 77536:2969:9512 77539:2946:9503 77545:2954:9547 77546:2951:9519 77547:2974:9524 77550:2931:9478 77551:2928:9484 77554:2924:9492 77555:2931:9478 77561:3013:9474 77562:2983:9505 77563:2931:9501 77565:2954:9503 77568:2937:9499 77571:2969:9506 77573:2950:9509 77575:3008:9474 77577:2926:9527 77578:2948:9537 77580:2986:9488 77581:2956:9528 77583:2938:9546 77584:2955:9535 77586:2958:9503 77587:2966:9523 77590:2938:9492 77591:2940:9500 77598:2954:9514 77830:3053:9601';
  const zipCenters = new Map(ZIPS.split(' ').map((z) => z.split(':')).map(([zip, lat, lon]) => [zip, [lat / 100, -lon / 100]]));

  const TYPES = {
    STREET: 'ST', DRIVE: 'DR', ROAD: 'RD', LANE: 'LN', COURT: 'CT', BOULEVARD: 'BLVD', AVENUE: 'AVE', PARKWAY: 'PKWY', CIRCLE: 'CIR',
    TRAIL: 'TRL', PLACE: 'PL', HIGHWAY: 'HWY', FREEWAY: 'FWY', TERRACE: 'TER', SQUARE: 'SQ', CROSSING: 'XING', COVE: 'CV', LOOP: 'LOOP', WAY: 'WAY',
  };
  const DIRECTIONS = { NORTH: 'N', SOUTH: 'S', EAST: 'E', WEST: 'W' };
  const shortTypes = new Set(Object.values(TYPES));
  const shortDirections = new Set([...Object.values(DIRECTIONS), 'NE', 'NW', 'SE', 'SW']);

  // "1704 north Heights Boulevard, Houston" -> number 1704, words to look for: HEIGHTS, extra hints: N, BLVD
  function readAddress(text) {
    const parts = text.toUpperCase().split(',')[0].replace(/[^A-Z0-9 ]+/g, ' ').trim().split(/\s+/);
    const number = /^\d+$/.test(parts[0]) ? parts.shift() : '';
    const words = [];
    const hints = [];
    for (const [i, part] of parts.entries()) {
      const type = TYPES[part] || (shortTypes.has(part) ? part : '');
      const direction = DIRECTIONS[part] || (shortDirections.has(part) ? part : '');
      if (words.length && type) { hints.push(type); break; } // whatever follows the street type is a city or a unit
      if (direction && parts.length > 1 && (i === 0 || words.length)) { hints.push(direction); continue; }
      words.push(part);
    }
    return { number, words, hints };
  }

  const niceCase = (text) => text.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, end) => n + end.toLowerCase())
    .replace(/\b(Ne|Nw|Se|Sw|Fm|Us)\b/g, (m) => m.toUpperCase());

  function asList(rows, { words, hints }, zip) {
    const seen = new Set();
    const found = rows
      .filter((r) => r.street && /^\d{5}/.test(r.zip || '') && !/^\d+ \d+\/\d+ /.test(r.street))
      .map((r) => {
        const have = r.street.toUpperCase().split(/\s+/);
        const city = r.city && !/UNINCORPORATED/i.test(r.city) ? `${niceCase(r.city)}, ` : '';
        return {
          text: `${niceCase(r.street.trim())}, ${city}TX ${r.zip.slice(0, 5)}`,
          key: `${have.join(' ')} ${r.zip}`,
          zip: r.zip.slice(0, 5),
          starts: words.every((w) => have.some((h) => h.startsWith(w))), // "he" is Heights, not Westheimer
          score: (r.zip.startsWith(zip) ? 4 : 0) + hints.filter((h) => have.includes(h)).length,
        };
      })
      .sort((a, b) => b.score - a.score || a.text.localeCompare(b.text, 'en', { numeric: true }))
      .filter((r) => !seen.has(r.key) && seen.add(r.key));
    const best = found.filter((r) => r.starts);
    return (best.length ? best : found).slice(0, 6);
  }

  const GREATER_HOUSTON = [-96.05, 29.15, -94.7, 30.55]; // west, south, east, north

  async function askList(url, where, fields, box, signal) {
    const query = new URLSearchParams({
      f: 'json', where, outFields: fields.join(), returnGeometry: false, resultRecordCount: 80,
      geometry: box.map((n) => n.toFixed(2)).join(), geometryType: 'esriGeometryEnvelope', inSR: 4326,
    });
    const answer = await fetchJson(`${url}?${query}`, {}, 8000, signal);
    if (answer.error) throw new Error(answer.error.message);
    return answer.features.map(({ attributes: a }) => ({ street: a[fields[0]], city: a[fields[1]], zip: a[fields[2]] }));
  }

  async function findAddresses(text, zip, signal) {
    const wanted = readAddress(text);
    const like = `${wanted.number} %${wanted.words.join('%')}%`; // letters, digits and spaces only, see readAddress
    const texas = (box) => askList(TEXAS, `add_number='${wanted.number}' AND full_addr LIKE '${like}'`, ['full_addr', 'post_comm', 'post_code'], box, signal);
    const houston = (box) => askList(HOUSTON, `addrnum='${wanted.number}' AND fulladdr LIKE '${like}'`, ['fulladdr', 'municipality', 'zipcode'], box, signal);
    let failed = false;
    const ask = async (job) => {
      failed = false;
      try { return asList(await job(), wanted, zip); } catch (error) {
        if (signal.aborted) throw error;
        failed = true;
        return [];
      }
    };

    const [lat, lon] = zipCenters.get(zip) || [];
    const close = lat ? [lon - 0.15, lat - 0.14, lon + 0.15, lat + 0.14] : GREATER_HOUSTON;
    let found = await ask(() => texas(close));                                            // half a second
    if (!found.length && lat) found = await ask(() => texas(GREATER_HOUSTON));            // the door is far from that ZIP code: about 4 seconds
    if (!found.length && failed) found = await ask(() => houston(close));
    if (!found.length && api) found = await ask(async () => (await calendar.address(`${text}, TX`)).list);
    if (!found.length && failed) throw new Error('address lists not reachable');
    return found;
  }

  const field = $('#book-address');
  const list = $('#book-address-list');
  const hint = $('#book-address-hint');
  const firstHint = hint.textContent;
  let options = [];
  let active = -1;
  let typing;
  let running = new AbortController();

  function setHint(text, isError) {
    hint.textContent = text;
    hint.classList.toggle('error', Boolean(isError));
  }
  function mark(i) {
    active = i;
    [...list.children].forEach((li, n) => li.setAttribute('aria-selected', n === i));
    i >= 0 ? field.setAttribute('aria-activedescendant', `book-address-${i}`) : field.removeAttribute('aria-activedescendant');
  }
  function showOptions(items) {
    options = items;
    list.replaceChildren(...items.map((item, i) => Object.assign(piece('li', item.text), { id: `book-address-${i}`, role: 'option' })));
    list.hidden = !items.length;
    field.setAttribute('aria-expanded', items.length > 0);
    mark(-1);
  }
  function pick(i) {
    state.address = options[i];
    field.value = options[i].text;
    field.parentElement.classList.add('picked');
    field.setAttribute('aria-invalid', false);
    showOptions([]);
    setHint(`We will come to: ${state.address.text}`);
    say(bookForm, '');
  }

  field.addEventListener('input', () => {
    state.address = null;
    field.parentElement.classList.remove('picked');
    clearTimeout(typing);
    running.abort();
    const { number, words } = readAddress(field.value);
    if (!field.value.trim()) { showOptions([]); setHint(firstHint); return; }
    if (!number) { showOptions([]); setHint('Start with the house number, for example 1200 Main St.'); return; }
    if (words.join('').length < 2) { showOptions([]); setHint('Now type the street name.'); return; }
    running = new AbortController();
    const { signal } = running;
    typing = setTimeout(async () => {
      setHint('Looking for your address...');
      try {
        const found = await findAddresses(field.value, state.lead.zip, signal);
        if (signal.aborted) return;
        showOptions(found);
        setHint(found.length ? 'Choose your address from the list.' : `No such address found. Check the house number and street, or call ${phone}.`, !found.length);
      } catch (error) {
        if (signal.aborted) return;
        showOptions([]);
        setHint(`The address list is not answering. Please try again or call ${phone}.`, true);
      }
    }, 300);
  });
  field.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault(); // never sends the form from here
      if (options.length) pick(Math.max(active, 0));
    } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
      e.preventDefault();
      const last = options.length - 1;
      if (e.key === 'ArrowDown') mark(active >= last ? 0 : active + 1);
      else mark(active <= 0 ? last : active - 1);
    } else if (e.key === 'Escape' && options.length) {
      e.preventDefault(); // closes the list, not the popup
      showOptions([]);
    }
  });
  list.addEventListener('pointerdown', (e) => e.preventDefault()); // keeps the field focused while choosing
  list.addEventListener('click', (e) => {
    const li = e.target.closest('li');
    if (li) pick([...list.children].indexOf(li));
  });

  // Booking ---------------------------------------------------------------------------------
  bookForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.slot < 0) {
      say(bookForm, 'Please pick a day and a time.', true);
      const open = slotsBox.querySelector('input:enabled');
      if (open) open.focus();
      return;
    }
    if (!state.address) {
      field.setAttribute('aria-invalid', true);
      say(bookForm, 'Please choose your address from the list.', true);
      field.focus();
      return;
    }
    say(bookForm, '');
    const visit = { date: state.date, slot: state.slot, time: state.windows[state.slot], address: state.address.text };
    let answer;
    try {
      answer = await busy(bookForm.querySelector('[type="submit"]'), 'Booking...', () => calendar.book({ lead: state.lead.id, date: visit.date, slot: visit.slot, address: visit.address }));
    } catch (error) {
      answer = { ok: false };
    }
    if (answer.ok) {
      state.booked = visit;
      $('[data-done-time]').replaceChildren(longDay(visit.date), document.createElement('br'), visit.time);
      $('[data-done-address]').textContent = visit.address;
      const note = api ? (answer.emailed ? `We sent the details to ${state.lead.email}.` : '') : 'This is a preview, so nobody was really booked.';
      $('[data-done-note]').textContent = note;
      $('[data-done-note]').hidden = !note;
      Object.assign(state, { slot: -1, address: null });
      field.value = '';
      field.parentElement.classList.remove('picked');
      setHint(firstHint);
      showStep('done');
      $('h2').focus({ preventScroll: true });
      return;
    }
    if (answer.error === 'taken') {
      state.slot = -1;
      await loadSlots();
      say(bookForm, 'Someone just booked that time. Please pick another one.', true);
      return;
    }
    say(bookForm, `We could not save the booking. Please try again or call ${phone}.`, true);
  });
})();

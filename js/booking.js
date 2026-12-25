// Forms and the booking popup.
//
//   details with a real address  ->  time  ->  done
//
// Sending the estimate form on a page opens the popup at "time". A "Book a Visit" button opens it at
// "details". Both forms work the same and send the same lead, so the business has the phone number even if no time is picked.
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
    lead: null,      // { id, name, address } once the details were sent
    days: [],        // [{ date: '2026-12-25', slots: ['open', 'booked', 'past', ...] }]
    windows: [],     // ['7:00 AM - 9:00 AM', ...] in the same order as slots
    date: '',
    slot: -1,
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

  // Address: only a real one, chosen from the list -----------------------------------------
  // The list opens with the first digit, because the site has its own copy of every address in Harris County and the counties around it: one file for
  // each ZIP code in addresses/ (made by update-addresses.py from the public list of the State of Texas and its 911
  // districts). An address that is not there, such as a new street, is looked up in the state's own list, then in the City
  // of Houston's, and once the calendar is connected in Google Maps.
  const TEXAS = 'https://feature.geographic.texas.gov/arcgis/rest/services/Address_Points/stratmap_address_points_48_most_recent/MapServer/0/query';
  const HOUSTON = 'https://services.arcgis.com/NummVBqZSIJKUeVR/ArcGIS/rest/services/COH_SiteAddresses/FeatureServer/0/query';
  // Middle of every ZIP code in Harris, Fort Bend, Montgomery, Brazoria, Galveston, Liberty, Chambers and Waller counties (US Census), zip:latitude:longitude x 100. Also the list of ZIP codes the forms accept.
  const ZIPS = '77002:2976:9537 77003:2975:9535 77004:2972:9536 77005:2972:9542 77006:2974:9539 77007:2977:9541 77008:2980:9542 77009:2979:9537 77010:2975:9536 77011:2974:9531 77012:2972:9527 77013:2980:9524 77014:2998:9546 77015:2976:9517 77016:2986:9530 77017:2969:9525 77018:2983:9543 77019:2975:9541 77020:2977:9531 77021:2970:9536 77022:2983:9538 77023:2972:9532 77024:2977:9551 77025:2969:9544 77026:2980:9533 77027:2974:9545 77028:2982:9529 77029:2976:9526 77030:2971:9540 77031:2965:9555 77032:2997:9534 77033:2967:9534 77034:2962:9519 77035:2965:9548 77036:2970:9554 77037:2989:9539 77038:2992:9544 77039:2991:9534 77040:2988:9553 77041:2986:9558 77042:2974:9556 77043:2981:9558 77044:2990:9518 77045:2964:9543 77046:2973:9543 77047:2961:9539 77048:2962:9533 77049:2983:9515 77050:2990:9527 77051:2966:9538 77053:2959:9546 77054:2968:9540 77055:2980:9549 77056:2975:9547 77057:2975:9549 77058:2956:9509 77059:2961:9512 77060:2994:9540 77061:2965:9528 77062:2958:9513 77063:2974:9552 77064:2992:9555 77065:2993:9560 77066:2996:9550 77067:2995:9545 77068:3001:9549 77069:2999:9552 77070:2998:9557 77071:2965:9552 77072:2970:9559 77073:3000:9540 77074:2969:9552 77075:2962:9527 77076:2986:9538 77077:2975:9564 77078:2985:9525 77079:2978:9560 77080:2982:9552 77081:2971:9548 77082:2972:9564 77083:2969:9565 77084:2983:9566 77085:2962:9548 77086:2992:9549 77087:2969:9530 77088:2988:9545 77089:2959:9523 77090:3001:9544 77091:2985:9544 77092:2983:9548 77093:2986:9534 77094:2977:9570 77095:2991:9565 77096:2967:9548 77098:2973:9542 77099:2967:9558 77204:2972:9534 77301:3031:9543 77302:3023:9536 77303:3038:9538 77304:3033:9552 77306:3028:9531 77316:3031:9569 77318:3045:9554 77326:3050:9482 77327:3033:9492 77328:3041:9519 77336:3007:9510 77338:3001:9528 77339:3005:9522 77345:3005:9516 77346:2999:9518 77354:3021:9565 77355:3016:9575 77356:3045:9570 77357:3016:9518 77358:3054:9544 77362:3016:9567 77363:3033:9586 77365:3012:9527 77368:3045:9484 77369:3044:9475 77371:3049:9498 77372:3024:9518 77373:3006:9538 77375:3009:9559 77377:3006:9568 77378:3046:9537 77379:3004:9553 77380:3014:9547 77381:3018:9550 77382:3020:9555 77384:3023:9550 77385:3019:9542 77386:3010:9536 77388:3006:9547 77389:3012:9551 77396:2995:9526 77401:2970:9546 77406:2965:9579 77407:2968:9571 77417:2947:9596 77420:2923:9592 77422:2897:9558 77423:2983:9598 77429:2999:9566 77430:2926:9566 77431:2913:9582 77433:2995:9574 77435:2952:9612 77441:2970:9591 77444:2930:9578 77445:3010:9606 77446:3009:9599 77447:3005:9583 77449:2984:9574 77450:2975:9574 77451:2946:9603 77453:2923:9602 77459:2953:9553 77461:2939:9577 77464:2962:9594 77466:2980:9601 77469:2949:9571 77471:2955:9587 77476:2968:9597 77477:2963:9557 77478:2962:9561 77479:2957:9563 77480:2909:9577 77481:2947:9557 77484:3008:9593 77485:2964:9606 77486:2915:9568 77489:2960:9552 77493:2985:9583 77494:2975:9582 77498:2964:9565 77502:2968:9520 77503:2969:9516 77504:2965:9519 77505:2965:9514 77506:2972:9519 77507:2962:9507 77510:2935:9509 77511:2939:9524 77514:2969:9463 77515:2918:9545 77517:2936:9514 77518:2951:9499 77520:2974:9500 77521:2981:9496 77523:2978:9486 77530:2979:9511 77531:2904:9540 77532:2993:9506 77533:3009:9460 77534:2921:9530 77535:3005:9492 77536:2969:9512 77538:2997:9452 77539:2946:9503 77541:2902:9533 77545:2954:9547 77546:2951:9519 77547:2974:9524 77550:2931:9478 77551:2928:9484 77554:2924:9492 77555:2931:9478 77560:2987:9459 77561:3013:9474 77562:2983:9505 77563:2931:9501 77564:3023:9466 77565:2954:9503 77566:2905:9547 77568:2937:9499 77571:2969:9506 77573:2950:9509 77575:3008:9474 77577:2926:9527 77578:2948:9537 77580:2986:9488 77581:2956:9528 77582:3001:9466 77583:2938:9546 77584:2955:9535 77586:2958:9503 77587:2966:9523 77590:2938:9492 77591:2940:9500 77597:2983:9470 77598:2954:9514 77617:2953:9447 77623:2956:9441 77629:2998:9443 77650:2944:9466 77661:2978:9437 77665:2979:9441 77830:3053:9601 77873:3058:9580';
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
    const parts = text.toUpperCase().split(',')[0].replace(/[^A-Z0-9/ ]+/g, ' ').trim().split(/\s+/);
    const number = /^\d+$/.test(parts[0]) ? parts.shift().replace(/^0+/, '') : '';
    const words = [];
    const hints = [];
    for (const [i, part] of parts.entries()) {
      const type = TYPES[part] || (shortTypes.has(part) ? part : '');
      const direction = DIRECTIONS[part] || (shortDirections.has(part) ? part : '');
      if (words.length && type) { hints.push(type); break; } // whatever follows the street type is a city or a unit
      if (direction && parts.length > 1 && (i === 0 || words.length)) { hints.push(direction); continue; }
      words.push(part);
    }
    return { number, words, hints, isWhole: /^\s*\d+\s/.test(text) }; // whole: the house number is finished
  }

  const niceCase = (text) => text.toLowerCase().replace(/\b[a-z]/g, (c) => c.toUpperCase())
    .replace(/\b(\d+)(St|Nd|Rd|Th)\b/g, (m, n, end) => n + end.toLowerCase())
    .replace(/\b(Ne|Nw|Se|Sw|Fm|Cr|Us)\b/g, (m) => m.toUpperCase());

  // Everything below works with streets: { parts: ['HEIGHTS', 'BLVD'], town: 'HOUSTON', zip: '77008', numbers: [101, 102, ...] }

  /** One file of addresses/. The format is described in update-addresses.py. */
  async function readFile(zip) {
    const response = await fetch(`addresses/${zip}.txt`);
    if (!response.ok) throw new Error(`addresses of ${zip}: HTTP ${response.status}`);
    return (await response.text()).trim().split('\n').map((line) => {
      const [name, town, steps] = line.split('|');
      let number = 0;
      return { parts: name.split(' '), town, zip, numbers: steps.split(' ').map((step) => (number += parseInt(step, 36))) };
    });
  }

  /** The answers of the state, the city and Google: one row for each address. */
  function readRows(rows) {
    const streets = new Map();
    rows.forEach((row) => {
      const [number, ...parts] = (row.street || '').trim().toUpperCase().split(/\s+/);
      const zip = (row.zip || '').slice(0, 5);
      if (!/^\d+$/.test(number) || !parts.length || /^\d+\/\d+$/.test(parts[0]) || !/^\d{5}$/.test(zip)) return;
      const key = `${parts.join(' ')} ${zip}`;
      if (!streets.has(key)) streets.set(key, { parts, town: '', zip, numbers: new Set() });
      const street = streets.get(key);
      street.numbers.add(Number(number));
      if (row.city && !/UNINCORPORATED/i.test(row.city)) street.town = row.city.trim().toUpperCase();
    });
    return [...streets.values()].map((street) => ({ ...street, numbers: [...street.numbers].sort((a, b) => a - b) }));
  }

  const byName = new Intl.Collator('en', { numeric: true });

  /** The best five: the exact house number first, and every street once before any street twice. */
  function bestFive(streets, { number, words, hints, isWhole }, zip) {
    const found = [];
    for (const street of streets) {
      const names = [...street.parts, ...street.town.split(' ')];
      if (!words.every((w) => names.some((p) => p.startsWith(w) || p === TYPES[w] || p === DIRECTIONS[w]))) continue;
      const score = (street.zip === zip ? 4 : 0) + hints.filter((h) => street.parts.includes(h)).length;
      let turn = 0;
      for (const n of street.numbers) {
        const isExact = String(n) === number;
        if (!isExact && (isWhole || !String(n).startsWith(number))) continue;
        found.push({ street, n, turn, score: score + (isExact ? 8 : 0) });
        turn += 1;
        if (turn === 5) break;
      }
    }
    return found
      .sort((a, b) => a.turn - b.turn || b.score - a.score || a.n - b.n || byName.compare(a.street.parts.join(' '), b.street.parts.join(' ')))
      .slice(0, 5)
      .map(({ street, n }) => ({
        text: `${n} ${niceCase(street.parts.join(' '))}, ${street.town ? `${niceCase(street.town)}, ` : ''}TX ${street.zip}`,
        zip: street.zip,
      }));
  }

  const files = new Map(); // zip -> its streets, or the promise of them
  function openFile(zip) {
    if (!files.has(zip)) {
      const job = readFile(zip).then((streets) => { files.set(zip, streets); return streets; });
      job.catch(() => files.delete(zip)); // the next try asks again
      files.set(zip, job);
    }
    return files.get(zip);
  }

  /** The ZIP codes next to this one, for a visitor who is not sure of theirs. */
  function neighbors(zip) {
    const [lat, lon] = zipCenters.get(zip);
    const distance = ([a, b]) => Math.hypot(a - lat, (b - lon) * 0.87);
    return [...zipCenters.keys()].filter((z) => z !== zip).sort((a, b) => distance(zipCenters.get(a)) - distance(zipCenters.get(b))).slice(0, 6);
  }

  async function askList(url, [street, city, zip], start) {
    const answer = await fetchJson(`${url}?${new URLSearchParams({
      f: 'json', where: `${street} LIKE '${start}%'`, outFields: [street, city, zip].join(), returnGeometry: false, resultRecordCount: 200,
      geometry: '-96.3,28.8,-94.3,30.75', geometryType: 'esriGeometryEnvelope', inSR: 4326, // Harris and the counties around it: west, south, east, north
    })}`, {}, 8000);
    if (answer.error) throw new Error(answer.error.message);
    return readRows(answer.features.map(({ attributes: a }) => ({ street: a[street], city: a[city], zip: a[zip] })));
  }

  const asked = new Map(); // what was already asked online
  function askOnline(start) {
    if (!asked.has(start)) {
      const job = askList(TEXAS, ['full_addr', 'post_comm', 'post_code'], start)
        .catch(() => askList(HOUSTON, ['fulladdr', 'municipality', 'zipcode'], start));
      job.catch(() => asked.delete(start));
      asked.set(start, job);
    }
    return asked.get(start);
  }

  const pause = (ms) => new Promise((done) => { setTimeout(done, ms); });

  /** The address field of one form. */
  function addressField(form, n) {
    const holder = form.querySelector('[data-address]');
    const field = holder.querySelector('input');
    const menu = holder.querySelector('.address-menu');
    const list = menu.querySelector('ul');
    const note = menu.querySelector('p');
    const zipField = form.elements.zip;
    let chosen = null; // { text, zip }, only ever set by choosing from the list
    let options = [];
    let active = -1;
    let turn = 0;
    list.id = `address-list-${n}`;
    field.setAttribute('aria-controls', list.id);

    function mark(i) {
      active = i;
      [...list.children].forEach((li, k) => li.setAttribute('aria-selected', k === i));
      i >= 0 ? field.setAttribute('aria-activedescendant', list.children[i].id) : field.removeAttribute('aria-activedescendant');
    }
    function show(items, text = '') {
      options = items;
      list.replaceChildren(...items.map((item, i) => Object.assign(document.createElement('li'), { textContent: item.text, id: `${list.id}-${i}`, role: 'option' })));
      note.textContent = text;
      note.hidden = !text;
      menu.hidden = !items.length && !text;
      field.setAttribute('aria-expanded', items.length > 0);
      mark(-1);
      if (!items.length) return;
      // All of it in view: above the phone's keyboard, and above the edge of the popup or the bar with the call button
      const isInPopup = dialog.contains(form);
      const edge = isInPopup ? dialog.getBoundingClientRect().bottom : (document.querySelector('.mobile-bar').getBoundingClientRect().top || Infinity);
      const screen = window.visualViewport ? visualViewport.offsetTop + visualViewport.height : innerHeight;
      const hiddenPart = menu.getBoundingClientRect().bottom + 8 - Math.min(screen, edge);
      if (hiddenPart > 0) (isInPopup ? dialog : window).scrollBy({ top: hiddenPart });
    }
    function close() {
      turn += 1;
      show([]);
    }
    function pick(i) {
      chosen = options[i];
      field.value = chosen.text;
      holder.classList.add('picked');
      zipField.value = chosen.zip;
      showWrong(zipField, '');
      showWrong(field, '');
      close();
    }
    function forget() {
      chosen = null;
      holder.classList.remove('picked');
    }

    async function look() {
      turn += 1;
      const mine = turn;
      const isCurrent = () => mine === turn;
      const wanted = readAddress(field.value);
      const { number, words, isWhole } = wanted;
      if (!field.value.trim()) { show([]); return; }
      if (!number) { show([], 'Start with the house number, for example 1200 Main St.'); return; }

      const zip = zipField.value;
      const hasZip = zipCenters.has(zip);
      const ready = files.get(zip);
      if (Array.isArray(ready)) {
        const found = bestFive(ready, wanted, zip);
        if (found.length) { show(found); return; }
      }
      show([], hasZip ? 'Searching...' : 'Searching... It is faster with your ZIP code.');

      // One place after the other, until something fits
      const start = number + (words.length ? ` %${TYPES[words[0]] || words[0]}` : isWhole ? ' ' : ''); // letters, digits and / only, see readAddress
      const places = [
        hasZip && (() => openFile(zip)),
        hasZip && (async () => (await Promise.all(neighbors(zip).map(openFile))).flat()),
        () => askOnline(start),
        api && words.length && (async () => readRows((await calendar.address(`${field.value}, TX`)).list)),
      ].filter(Boolean);
      let failed = false;
      for (const [i, place] of places.entries()) {
        if (i || !hasZip) await pause(250); // look further only when the typing stops
        if (!isCurrent()) return;
        try {
          const found = bestFive(await place(), wanted, zip);
          if (!isCurrent()) return;
          if (found.length) { show(found); return; }
          failed = false;
        } catch (error) {
          failed = true;
        }
      }
      if (!isCurrent()) return;
      show([], failed ? `The address list is not answering. Please try again or call ${phone}.` : `No such address found. Check the number and street, or call ${phone}.`);
    }

    field.addEventListener('input', () => {
      forget();
      showWrong(field, '');
      look();
    });
    field.addEventListener('focus', () => { if (!chosen && field.value.trim()) { showWrong(field, ''); look(); } });
    field.addEventListener('blur', () => {
      if (!chosen && options.length === 1 && readAddress(field.value).words.length) pick(0); // typed in full: there is nothing to choose
      close();
      if (!chosen && field.value.trim()) showWrong(field, wrongText.address());
    });
    field.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !chosen) {
        e.preventDefault(); // chooses, does not send the form
        if (options.length) pick(Math.max(active, 0));
      } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
        e.preventDefault();
        const last = options.length - 1;
        if (e.key === 'ArrowDown') mark(active >= last ? 0 : active + 1);
        else mark(active <= 0 ? last : active - 1);
      } else if (e.key === 'Escape' && !menu.hidden) {
        e.preventDefault(); // closes the list, not the popup
        close();
      }
    });
    menu.addEventListener('pointerdown', (e) => e.preventDefault()); // keeps the field focused while choosing
    menu.addEventListener('mousedown', (e) => e.preventDefault());
    list.addEventListener('click', (e) => {
      const li = e.target.closest('li');
      if (li) pick([...list.children].indexOf(li));
    });

    return {
      field,
      chosen: () => chosen,
      check() {
        if (!chosen) showWrong(field, wrongText.address());
        return Boolean(chosen);
      },
      clear() {
        field.value = '';
        forget();
        close();
      },
      zipChanged() {
        const zip = zipField.value;
        if (chosen && chosen.zip !== zip) forget();
        if (zipCenters.has(zip)) openFile(zip); // ready before the first digit of the address
      },
    };
  }

  // Checking the fields -----------------------------------------------------------------
  const digits = (text) => text.replace(/\D/g, '');
  const phoneDigits = (text) => digits(text).replace(/^1+/, '').slice(0, 10); // US numbers never start with 1

  // Ten digits that can exist in the US: no area code or exchange starts with 0 or 1 or ends in 11, and 555 is for films.
  function isRealPhone(text) {
    const number = digits(text).replace(/^1(?=\d{10}$)/, '');
    return /^[2-9][0-8]\d[2-9]\d{6}$/.test(number) && !/^(\d{3})?\d11/.test(number.slice(0, 6)) && !/^\d{3}555/.test(number) && !/(\d)\1{6}/.test(number);
  }

  const wrongText = {
    name: () => 'Enter your name.',
    phone: (value) => (digits(value).length < 10 ? 'Enter all 10 digits of your phone number.' : 'This is not a real US phone number.'),
    email: () => 'Enter a real email address.',
    zip: (value) => (/^\d{5}$/.test(value) ? `This ZIP code looks outside our area. Call ${phone} to check.` : 'Enter a 5 digit ZIP code.'),
    address: () => 'Choose your address from the list.',
  };
  const isRight = {
    name: (value) => value.length > 1,
    phone: isRealPhone,
    email: (value) => /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>.]{2,}$/.test(value),
    zip: (value) => zipCenters.has(value),
  };

  function showWrong(field, text) {
    const box = field.closest('.field');
    let note = box.querySelector('.field-note');
    if (!note) {
      if (!text) { field.removeAttribute('aria-invalid'); return; }
      note = Object.assign(document.createElement('small'), { className: 'field-note', id: `field-note-${document.querySelectorAll('.field-note').length}` });
      box.append(note);
      field.setAttribute('aria-describedby', note.id);
    }
    note.hidden = !text;
    note.textContent = text;
    text ? field.setAttribute('aria-invalid', true) : field.removeAttribute('aria-invalid');
  }

  /** Writes a phone number as (305) 967-1189 while it is typed. Nothing fits after the tenth digit. */
  function formatPhone(field, isDeleting) {
    const before = phoneDigits(field.value.slice(0, field.selectionStart)).length;
    const number = phoneDigits(field.value);
    if (isDeleting && field.selectionStart === field.value.length) return; // lets the brackets and the dash be deleted too
    const [area, middle, end] = [number.slice(0, 3), number.slice(3, 6), number.slice(6)];
    field.value = number.length < 4 ? number : `(${area}) ${middle}${end ? `-${end}` : ''}`;
    let caret = 0;
    for (let seen = 0; caret < field.value.length && seen < before; caret += 1) if (/\d/.test(field.value[caret])) seen += 1;
    field.setSelectionRange(caret, caret);
  }

  // Lead: the same handling for the form on the page and the first step of the popup ----
  document.querySelectorAll('.js-form').forEach((form, n) => {
    const { phone: phoneField, zip: zipField } = form.elements;
    const address = addressField(form, n);
    const fields = ['name', 'phone', 'email', 'zip'].map((name) => form.elements[name]);
    const check = (field) => {
      const text = isRight[field.name](field.value.trim()) ? '' : wrongText[field.name](field.value.trim());
      showWrong(field, text);
      return !text;
    };

    phoneField.addEventListener('input', (e) => formatPhone(phoneField, /^delete/.test(e.inputType || '')));
    zipField.addEventListener('input', () => {
      zipField.value = digits(zipField.value).slice(0, 5);
      address.zipChanged();
    });
    fields.forEach((field) => {
      field.addEventListener('blur', () => { if (field.value.trim()) check(field); });
      field.addEventListener('input', () => {
        const size = { phone: 10, zip: 5 }[field.name]; // these two are checked as soon as the last digit is in
        if (isRight[field.name](field.value.trim())) showWrong(field, '');
        else if (size && digits(field.value).length >= size) check(field);
      });
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      const wrong = fields.filter((field) => !check(field));
      if (!address.check()) wrong.push(address.field);
      if (wrong.length) {
        say(form, 'Please check the highlighted fields.', true);
        form.querySelector('[aria-invalid=true]').focus(); // the first one on the page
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
      data.address = address.chosen().text;
      say(form, '');
      let answer;
      try {
        answer = await busy(form.querySelector('[type="submit"]'), 'Sending...', () => calendar.lead({ ...data, page: document.title, captcha }));
      } catch (error) {
        answer = { ok: false };
      }
      grecaptcha.reset(captchas.get(form)); // every answer works once
      if (!answer.ok) {
        say(form, answer.error === 'captcha'
          ? `Google could not confirm the "I'm not a robot" check. Please refresh the page and try again, or call ${phone}.`
          : `We could not send your details. Please try again or call ${phone}.`, true);
        return;
      }
      Object.assign(state, { lead: { id: answer.id, name: data.name, address: data.address }, booked: null });
      form.reset();
      address.clear();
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
      $('[data-hello]').textContent = `Thanks, ${first}. When should we come to ${state.lead.address.split(',')[0]}?`;
      loadSlots();
      refreshTimer = setInterval(loadSlots, 45000); // someone else may take a time while this is open
    }
  }

  // Not showModal(): that puts the popup above everything and blocks the rest of the page, and with it the picture puzzle
  // Google adds to the page for visitors it is unsure about. They could never pass. So the page is held back by hand.
  const shade = document.querySelector('[data-shade]');

  function holdPage(on) {
    shade.hidden = !on;
    document.querySelectorAll('body > header, body > main, body > footer, body > .mobile-bar').forEach((part) => { part.inert = on; });
  }

  function closePopup() {
    clearInterval(refreshTimer);
    holdPage(false); // first, so the browser can put the focus back on the button that opened the popup
    dialog.close();
  }

  function openPopup() {
    if (typeof setMenu === 'function') setMenu(false);
    if (!dialog.open) {
      dialog.show();
      holdPage(true);
    }
    drawCaptcha($('[data-step="details"]'));
    showStep(state.booked ? 'done' : state.lead ? 'time' : 'details');
    $('h2').focus({ preventScroll: true });
  }

  document.querySelectorAll('[data-open-modal]').forEach((b) => b.addEventListener('click', openPopup));
  dialog.addEventListener('click', (e) => { if (e.target.closest('[data-close-modal]')) closePopup(); });
  shade.addEventListener('click', closePopup);
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && dialog.open && !e.defaultPrevented) closePopup(); });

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

  // Booking ---------------------------------------------------------------------------------
  bookForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (state.slot < 0) {
      say(bookForm, 'Please pick a day and a time.', true);
      const open = slotsBox.querySelector('input:enabled');
      if (open) open.focus();
      return;
    }
    say(bookForm, '');
    const visit = { date: state.date, slot: state.slot, time: state.windows[state.slot], address: state.lead.address };
    let answer;
    try {
      answer = await busy(bookForm.querySelector('[type="submit"]'), 'Booking...', () => calendar.book({ lead: state.lead.id, date: visit.date, slot: visit.slot }));
    } catch (error) {
      answer = { ok: false };
    }
    if (answer.ok) {
      state.booked = visit;
      $('[data-done-time]').replaceChildren(longDay(visit.date), document.createElement('br'), visit.time);
      $('[data-done-address]').textContent = visit.address;
      $('[data-done-note]').hidden = Boolean(api);
      state.slot = -1;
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

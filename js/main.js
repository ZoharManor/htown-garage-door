// Counting (Google Analytics) --------------------------------------------------
// Does nothing until ANALYTICS_ID is set in build.py. Never pass personal details here.
function track(event) {
  if (window.gtag) gtag('event', event);
}
document.addEventListener('click', (e) => {
  const link = e.target.closest('a[href^="tel:"], a[href^="mailto:"]');
  if (link) track(link.protocol === 'tel:' ? 'phone_click' : 'email_click');
});

// Navigation -----------------------------------------------------------------
const menu = document.getElementById('main-menu');
const navToggle = document.querySelector('.nav-toggle');
const dropdown = document.querySelector('.has-dropdown');
const dropdownToggle = dropdown.querySelector('.dropdown-toggle');
const hoverNav = matchMedia('(hover: hover) and (min-width: 992px)');

function setMenu(open) {
  menu.classList.toggle('open', open);
  navToggle.setAttribute('aria-expanded', open);
}
function setDropdown(open) {
  dropdown.classList.toggle('open', open);
  dropdownToggle.setAttribute('aria-expanded', open);
}
navToggle.addEventListener('click', () => setMenu(!menu.classList.contains('open')));
dropdown.addEventListener('mouseenter', () => hoverNav.matches && setDropdown(true));
dropdown.addEventListener('mouseleave', () => hoverNav.matches && setDropdown(false));
dropdownToggle.addEventListener('click', (e) => {
  // With a mouse the menu is already open from hovering, so only keyboard and touch toggle it.
  if (hoverNav.matches && e.detail > 0) return setDropdown(true);
  setDropdown(!dropdown.classList.contains('open'));
});
document.addEventListener('click', (e) => { if (!dropdown.contains(e.target)) setDropdown(false); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') { setDropdown(false); setMenu(false); } });
menu.querySelectorAll('a').forEach((a) => a.addEventListener('click', () => { setMenu(false); setDropdown(false); }));

// Looping sliders --------------------------------------------------------------
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

function createSlider(root, autoplayMs) {
  const track = root.querySelector('.track');
  let busy = false;
  // A second set of slides keeps the row full while the first one wraps round.
  [...track.children].forEach((slide) => {
    const copy = slide.cloneNode(true);
    copy.setAttribute('aria-hidden', 'true');
    track.append(copy);
  });
  const step = () => track.children[1].offsetLeft - track.children[0].offsetLeft;

  function move(dir) {
    if (busy) return;
    if (reducedMotion) {
      dir > 0 ? track.append(track.firstElementChild) : track.prepend(track.lastElementChild);
      return;
    }
    busy = true;
    const d = step();
    if (dir < 0) track.prepend(track.lastElementChild);
    const frames = dir > 0 ? [0, -d] : [-d, 0];
    track.animate(frames.map((x) => ({ transform: `translateX(${x}px)` })), { duration: 350, easing: 'ease' })
      .finished.finally(() => {
        if (dir > 0) track.append(track.firstElementChild);
        busy = false;
      });
  }

  if (autoplayMs && !reducedMotion) {
    let timer;
    const start = () => { clearInterval(timer); timer = setInterval(() => move(1), autoplayMs); };
    start();
    root.addEventListener('mouseenter', () => clearInterval(timer));
    root.addEventListener('mouseleave', start);
  }
}

const brands = document.querySelector('[data-slider="brands"]');
if (brands) createSlider(brands, 3000); // the privacy page has no brands and no reviews

// Reviews: swipe, arrows or dots. Add or remove cards in src/review-cards.html freely, the dots follow. --------
(function reviewSlider() {
  const root = document.getElementById('reviews');
  if (!root) return;
  const box = root.closest('[data-reviews]');
  const cards = [...root.querySelectorAll('.review')];
  const dots = box.querySelector('[data-dots]');
  let index = 0;
  let pages = 0;
  let moving = false; // true while an arrow or a dot is scrolling the row

  const step = () => (cards[1] ? cards[1].offsetLeft - cards[0].offsetLeft : root.clientWidth);
  const paint = () => [...dots.children].forEach((dot, i) => {
    i === index ? dot.setAttribute('aria-current', 'true') : dot.removeAttribute('aria-current');
  });
  const nearest = () => Math.min(pages - 1, Math.max(0, Math.round(root.scrollLeft / step())));

  function go(i) {
    index = (i + pages) % pages; // past the last one comes the first again
    moving = true;
    root.scrollTo({ left: index * step(), behavior: reducedMotion ? 'auto' : 'smooth' });
    paint();
  }

  function layout() {
    const visible = Math.max(1, Math.round(root.clientWidth / step()));
    const count = Math.max(1, cards.length - visible + 1);
    box.classList.toggle('fits', count === 1);
    if (count !== pages) {
      pages = count;
      dots.replaceChildren(...Array.from({ length: pages }, (_, i) => {
        const dot = document.createElement('button');
        dot.type = 'button';
        dot.setAttribute('aria-label', `Show review ${i + 1}`);
        dot.addEventListener('click', () => go(i));
        return dot;
      }));
    }
    moving = false;
    index = nearest();
    paint();
  }

  root.addEventListener('scroll', () => {
    if (moving) {
      if (Math.abs(root.scrollLeft - index * step()) < 2) moving = false; // arrived
      return;
    }
    index = nearest();
    paint();
  }, { passive: true });
  // A finger or a trackpad takes over from a running arrow movement.
  ['pointerdown', 'touchstart', 'wheel'].forEach((type) => root.addEventListener(type, () => { moving = false; }, { passive: true }));
  root.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
    e.preventDefault();
    go(index + (e.key === 'ArrowRight' ? 1 : -1));
  });
  box.querySelector('[data-next]').addEventListener('click', () => go(index + 1));
  box.querySelector('[data-prev]').addEventListener('click', () => go(index - 1));
  addEventListener('resize', layout);
  layout();
}());

// FAQ accordion ------------------------------------------------------------------
const faqItems = [...document.querySelectorAll('.faq-item')];
faqItems.forEach((item) => {
  item.querySelector('button').addEventListener('click', () => {
    const willOpen = !item.classList.contains('open');
    faqItems.forEach((other) => {
      const open = other === item && willOpen;
      other.classList.toggle('open', open);
      other.querySelector('button').setAttribute('aria-expanded', open);
    });
  });
});

// Problem cards --------------------------------------------------------------
// Tapping a card jumps to the estimate form with the problem already written in.
const estimateMessage = document.querySelector('#estimate textarea[name="message"]');
const issueTexts = [...document.querySelectorAll('[data-issue]')].map((card) => card.dataset.issue);
document.querySelectorAll('[data-issue]').forEach((card) => {
  card.addEventListener('click', () => {
    const current = estimateMessage.value.trim();
    // Never overwrite something the visitor typed.
    if (!current || issueTexts.includes(current)) estimateMessage.value = card.dataset.issue;
  });
});

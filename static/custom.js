document.addEventListener('DOMContentLoaded', function () {
  const btn = document.querySelector('.js-theme');
  if (!btn) return;

  // Clone to strip Shibuya's existing click handler
  const newBtn = btn.cloneNode(true);
  btn.parentNode.replaceChild(newBtn, btn);

  function setMode(mode) {
    const html = document.documentElement;
    html.setAttribute('data-color-mode', mode);
    html.classList.remove('light', 'dark');
    html.classList.add(mode);
    localStorage._theme = mode;
  }

  // Initialise: respect previous choice, else follow system preference
  let current;
  if (localStorage._theme === 'dark' || localStorage._theme === 'light') {
    current = localStorage._theme;
  } else {
    current = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  setMode(current);

  newBtn.addEventListener('click', function () {
    current = current === 'light' ? 'dark' : 'light';
    setMode(current);
  });
});

// Right sidebar on post listing pages and post pages. On listing pages each
// link opens its post and names the post's section on the page in
// data-section; on post pages links are #anchors. Shibuya highlights the
// first section that contains the top of the viewport, which is always the
// outer section when sections are nested (so subsections never light up), and
// nothing at all while the page is above the first section. Instead, highlight
// the last TOC section whose top has scrolled past the offset (the deepest one
// for nested sections), the first one above it and the last one at the bottom.
document.addEventListener('DOMContentLoaded', function () {
  const items = document.querySelectorAll('.post-toc li');
  if (!items.length) return;

  const toc = document.querySelector('.post-toc');
  function linkFor(section) {
    const id = CSS.escape(section.id);
    return toc.querySelector('a[data-section="' + id + '"], a[href="#' + id + '"]');
  }
  const sections = Array.from(document.querySelectorAll('.yue > section section[id]')).filter(function (section) {
    return linkFor(section);
  });
  if (!sections.length) return;

  const offset = parseFloat(getComputedStyle(sections[0]).scrollMarginTop) || 80;

  function highlight() {
    const atBottom = window.innerHeight + Math.round(window.scrollY) >= document.body.offsetHeight;
    let current = sections[0];
    if (atBottom) {
      current = sections[sections.length - 1];
    } else {
      sections.forEach(function (section) {
        if (section.getBoundingClientRect().top <= offset + 1) current = section;
      });
    }
    items.forEach(function (li) { li.classList.remove('active'); });
    linkFor(current).parentNode.classList.add('active');
  }

  highlight();
  window.addEventListener('scroll', highlight);

  // Jump straight to the clicked section. Smooth scrolling would pass through
  // the sections in between, briefly highlighting each of them on the way.
  // Links that open a post (listing pages) navigate normally.
  document.querySelectorAll('.post-toc li a[href^="#"]').forEach(function (link) {
    link.addEventListener('click', function (event) {
      const target = document.getElementById(link.getAttribute('href').slice(1));
      if (!target) return;
      event.preventDefault();
      target.scrollIntoView({ behavior: 'instant', block: 'start' });
      history.pushState(null, '', link.getAttribute('href'));
      items.forEach(function (li) { li.classList.remove('active'); });
      link.parentNode.classList.add('active');
    });
  });
});

// Home page post cards. The excerpt box gets whatever height the card has
// left, so cut the text to the last word that fits and end it with a "…".
// Runs again whenever the box changes size.
document.addEventListener('DOMContentLoaded', function () {
  document.querySelectorAll('.post-card-excerpt').forEach(function (box) {
    const paragraphs = Array.from(box.querySelectorAll('p')).map(function (p) {
      return p.textContent.trim().split(/\s+/);
    });
    const total = paragraphs.reduce(function (sum, words) { return sum + words.length; }, 0);

    // Show the first `count` words, followed by a "…" if any are left out
    function render(count) {
      box.textContent = '';
      let left = count;
      let last = null;
      paragraphs.forEach(function (words) {
        if (left <= 0) return;
        last = document.createElement('p');
        last.textContent = words.slice(0, left).join(' ');
        box.appendChild(last);
        left -= words.length;
      });
      if (!last) {
        last = document.createElement('p');
        box.appendChild(last);
      }
      if (count < total) {
        last.textContent = last.textContent.replace(/[\s.,;:]+$/, '') + '…';
      }
    }

    function fits() {
      return box.scrollHeight <= box.clientHeight + 1;
    }

    function fit() {
      render(total);
      if (fits()) return;
      let low = 0;
      let high = total;
      while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        render(middle);
        if (fits()) low = middle; else high = middle - 1;
      }
      render(low);
    }

    // On phones the box grows with its text up to a maximum height, so only
    // its width matters there; on larger screens its height is set by the card.
    let size = '';
    function refit() {
      const capped = getComputedStyle(box).maxHeight !== 'none';
      const current = box.clientWidth + 'x' + (capped ? 'capped' : box.clientHeight);
      if (current === size) return;
      size = current;
      fit();
    }

    refit();
    new ResizeObserver(refit).observe(box);
    if (document.fonts && document.fonts.ready) {
      document.fonts.ready.then(function () { size = ''; refit(); });
    }
  });
});

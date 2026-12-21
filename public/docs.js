(function () {
  "use strict";

  var reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  // Syntax highlighting
  if (window.hljs) {
    window.hljs.highlightAll();
  }

  // Copy buttons
  document.querySelectorAll("[data-copy]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var card = btn.closest(".code-card");
      var code = card ? card.querySelector("code") : null;
      if (!code) return;
      var text = code.innerText;

      function done() {
        btn.classList.add("copied");
        btn.innerHTML = '<i class="fa-solid fa-check"></i><span>Copied</span>';
        window.setTimeout(function () {
          btn.classList.remove("copied");
          btn.innerHTML = '<i class="fa-solid fa-copy"></i><span>Copy</span>';
        }, 1600);
      }

      function fallback() {
        var area = document.createElement("textarea");
        area.value = text;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        try { document.execCommand("copy"); } catch (_) {}
        document.body.removeChild(area);
        done();
      }

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(done, fallback);
      } else {
        fallback();
      }
    });
  });

  // Code tabs (CommonJS / ES Modules)
  document.querySelectorAll(".tab-btn").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var target = btn.getAttribute("data-tab");
      document.querySelectorAll(".tab-btn").forEach(function (b) {
        var active = b === btn;
        b.classList.toggle("active", active);
        b.setAttribute("aria-selected", active ? "true" : "false");
      });
      document.querySelectorAll(".tab-panel").forEach(function (panel) {
        panel.classList.toggle("active", panel.id === "tab-" + target);
      });
    });
  });

  // Demo video play overlay
  var demoVideo = document.getElementById("demoVideo");
  var demoPlay = document.querySelector("[data-play-demo]");
  if (demoVideo && demoPlay) {
    demoPlay.addEventListener("click", function () {
      var attempt = demoVideo.play();
      if (attempt && attempt.catch) attempt.catch(function () {});
    });
    demoVideo.addEventListener("play", function () { demoPlay.classList.add("is-hidden"); });
    demoVideo.addEventListener("pause", function () { demoPlay.classList.remove("is-hidden"); });
    demoVideo.addEventListener("ended", function () { demoPlay.classList.remove("is-hidden"); });
  }

  // Mobile sidebar
  var sidebar = document.getElementById("sidebar");
  var backdrop = document.getElementById("sidebarBackdrop");
  var menuBtn = document.getElementById("menuBtn");

  function setMenu(open) {
    if (!sidebar) return;
    sidebar.classList.toggle("open", open);
    if (backdrop) backdrop.classList.toggle("show", open);
    if (menuBtn) {
      menuBtn.setAttribute("aria-expanded", open ? "true" : "false");
      menuBtn.setAttribute("aria-label", open ? "Close navigation menu" : "Open navigation menu");
      menuBtn.innerHTML = open
        ? '<i class="fa-solid fa-xmark"></i>'
        : '<i class="fa-solid fa-bars"></i>';
    }
  }

  if (menuBtn) {
    menuBtn.addEventListener("click", function () {
      setMenu(!sidebar.classList.contains("open"));
    });
  }
  if (backdrop) backdrop.addEventListener("click", function () { setMenu(false); });
  document.querySelectorAll("#sidebar a").forEach(function (link) {
    link.addEventListener("click", function () { setMenu(false); });
  });
  document.addEventListener("keydown", function (event) {
    if (event.key === "Escape") setMenu(false);
  });

  // Back-to-top
  var toTop = document.getElementById("toTop");
  var ticking = false;

  function onScroll() {
    if (ticking) return;
    ticking = true;
    window.requestAnimationFrame(function () {
      if (toTop) toTop.classList.toggle("visible", window.scrollY > 620);
      ticking = false;
    });
  }
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  if (toTop) {
    toTop.addEventListener("click", function () {
      window.scrollTo({ top: 0, behavior: reduceMotion ? "auto" : "smooth" });
    });
  }

  // Scrollspy
  var navLinks = Array.prototype.slice.call(document.querySelectorAll("#sideNav a[href^='#']"));
  var sections = navLinks.map(function (link) {
    return document.getElementById(link.getAttribute("href").slice(1));
  }).filter(Boolean);

  function setActive(id) {
    navLinks.forEach(function (link) {
      link.classList.toggle("active", link.getAttribute("href") === "#" + id);
    });
  }

  if ("IntersectionObserver" in window && sections.length) {
    var spy = new IntersectionObserver(function (entries) {
      entries.forEach(function (entry) {
        if (entry.isIntersecting) setActive(entry.target.id);
      });
    }, { rootMargin: "-18% 0px -68% 0px", threshold: 0 });
    sections.forEach(function (section) { spy.observe(section); });
  }
})();

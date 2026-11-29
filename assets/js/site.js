/* CREW by Hoàng Sơn — Minimal progressive enhancement (no cookies, no tracking) */
(function () {
  "use strict";

  // 1. Load site.json and update download links / version metadata
  fetch("/assets/site.json")
    .then(function (res) {
      return res.ok ? res.json() : null;
    })
    .then(function (data) {
      if (!data) return;

      document.querySelectorAll("[data-site-version]").forEach(function (el) {
        if (data.version) el.textContent = data.version;
      });
      document.querySelectorAll("[data-site-size]").forEach(function (el) {
        if (data.size) el.textContent = data.size;
      });
      document.querySelectorAll("[data-site-macos]").forEach(function (el) {
        if (data.minMacOS) el.textContent = data.minMacOS;
      });
      document.querySelectorAll("[data-site-sha256]").forEach(function (el) {
        if (data.sha256) el.textContent = data.sha256;
      });
      document.querySelectorAll("[data-site-released]").forEach(function (el) {
        if (data.released) el.textContent = data.released;
      });
      document.querySelectorAll("[data-site-dl]").forEach(function (el) {
        if (data.downloadURL) {
          el.setAttribute("href", data.downloadURL);
        }
      });
      document.querySelectorAll("[data-site-filename]").forEach(function (el) {
        if (data.downloadURL) {
          var parts = data.downloadURL.split("/");
          el.textContent = parts[parts.length - 1] || "CREW.zip";
        }
      });
    })
    .catch(function () {
      // Fallback values already exist in HTML
    });

  // 2. Close mobile <details class="menu"> on outside click or Escape
  var menu = document.querySelector("[data-menu]");
  if (menu) {
    document.addEventListener("click", function (e) {
      if (menu.open && !menu.contains(e.target)) {
        menu.open = false;
      }
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && menu.open) {
        menu.open = false;
      }
    });
  }

  // 3. Home hero screenshot tabs (progressive enhancement)
  document.querySelectorAll("[data-board]").forEach(function (board) {
    var tabs = board.querySelectorAll("[data-board-tab]");
    var panels = board.querySelectorAll("[data-board-panel]");
    if (!tabs.length) return;

    tabs.forEach(function (tab) {
      tab.addEventListener("click", function () {
        var targetId = tab.getAttribute("data-board-tab");
        tabs.forEach(function (t) {
          t.setAttribute("aria-selected", t === tab ? "true" : "false");
        });
        panels.forEach(function (p) {
          if (p.id === targetId) {
            p.removeAttribute("hidden");
          } else {
            p.setAttribute("hidden", "");
          }
        });
      });
    });
  });

  // 4. Copy button (SHA-256 / terminal command)
  document.querySelectorAll("[data-copy-target]").forEach(function (btn) {
    btn.addEventListener("click", function () {
      var selector = btn.getAttribute("data-copy-target");
      var target = selector ? document.querySelector(selector) : null;
      if (!target || !navigator.clipboard) return;
      var text = target.textContent.trim();
      navigator.clipboard.writeText(text).then(function () {
        var label = btn.querySelector("[data-copy-label]") || btn;
        var prev = label.textContent;
        label.textContent = "Đã sao chép";
        setTimeout(function () {
          label.textContent = prev;
        }, 1800);
      }).catch(function () {});
    });
  });

  // 5. FAQ live filter
  var filterInput = document.querySelector("[data-filter-input]");
  if (filterInput) {
    var groups = document.querySelectorAll("[data-filter-group]");
    var emptyMsg = document.querySelector("[data-filter-empty]");
    filterInput.addEventListener("input", function () {
      var q = filterInput.value.trim().toLowerCase();
      var totalVisible = 0;

      groups.forEach(function (group) {
        var items = group.querySelectorAll(".qa");
        var visibleInGroup = 0;
        items.forEach(function (item) {
          var match = !q || item.textContent.toLowerCase().indexOf(q) !== -1;
          item.hidden = !match;
          if (match) visibleInGroup++;
        });
        group.hidden = visibleInGroup === 0;
        totalVisible += visibleInGroup;
      });

      if (emptyMsg) {
        emptyMsg.hidden = totalVisible > 0;
      }
    });
  }
  document.querySelectorAll("[data-demo]").forEach(function (video) {
    if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      video.autoplay = true;
      video.play().catch(function () {});
    }
  });
})();

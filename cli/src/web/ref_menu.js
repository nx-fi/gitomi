(function () {
  "use strict";

  // Branch and worktree menus ([data-ref-menu]) get a filter box with keyboard
  // navigation; list pages get a live filter ([data-list-search][data-list-filter]).

  function searchTokens(value) {
    const search = window.gitomiFuzzySearch;
    if (search) return search.searchTokens(value);
    return String(value || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
  }

  function itemScore(item, tokens) {
    const search = window.gitomiFuzzySearch;
    const name = (item.dataset.refName || "").toLowerCase();
    const extra = (name + " " + (item.dataset.refSearch || "")).toLowerCase();
    if (!search) {
      return tokens.every(function (token) { return extra.indexOf(token) !== -1; }) ? 0 : null;
    }
    let score = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      const nameScore = search.fuzzyScore(name, tokens[i]);
      const extraScore = search.fuzzyScore(extra, tokens[i]);
      if (nameScore === null && extraScore === null) return null;
      score += Math.min(
        nameScore === null ? Number.POSITIVE_INFINITY : nameScore,
        extraScore === null ? Number.POSITIVE_INFINITY : extraScore + 12,
      );
    }
    return score;
  }

  // Items in DOM order, grouped under the label that precedes them.
  function menuGroups(list) {
    const groups = [];
    let current = { label: null, items: [] };
    Array.prototype.forEach.call(list.children, function (child) {
      if (child.hasAttribute("data-ref-menu-group")) {
        if (current.label || current.items.length) groups.push(current);
        current = { label: child, items: [] };
      } else if (child.hasAttribute("data-ref-menu-item")) {
        current.items.push(child);
      }
    });
    if (current.label || current.items.length) groups.push(current);
    return groups;
  }

  function visibleItems(menu) {
    return Array.prototype.filter.call(menu.querySelectorAll("[data-ref-menu-item]"), function (item) {
      return !item.hidden;
    });
  }

  function setFocused(menu, item) {
    menu.querySelectorAll("[data-ref-menu-item].is-focused").forEach(function (other) {
      other.classList.remove("is-focused");
    });
    if (!item) return;
    item.classList.add("is-focused");
    item.scrollIntoView({ block: "nearest" });
  }

  function containsAll(item, tokens) {
    const text = ((item.dataset.refName || "") + " " + (item.dataset.refSearch || "")).toLowerCase();
    return tokens.every(function (token) { return text.indexOf(token) !== -1; });
  }

  function filterMenu(menu, value) {
    const list = menu.querySelector("[data-ref-menu-list]");
    if (!list) return;
    const tokens = searchTokens(value);
    const groups = menuGroups(list);
    // Scattered-letter matches over long branch names are mostly noise: use
    // them only when no ref contains the typed text outright.
    const all = groups.reduce(function (items, group) { return items.concat(group.items); }, []);
    const literal = tokens.length !== 0 && all.some(function (item) { return containsAll(item, tokens); });
    let shown = 0;
    groups.forEach(function (group) {
      const scored = group.items.map(function (item, index) {
        if (!item.dataset.refMenuOrder) item.dataset.refMenuOrder = String(index);
        if (!tokens.length) return { item: item, score: 0 };
        if (literal && !containsAll(item, tokens)) return { item: item, score: null };
        return { item: item, score: itemScore(item, tokens) };
      });
      // Best matches first while searching; the server's order otherwise.
      scored.sort(function (a, b) {
        if (tokens.length && a.score !== b.score) {
          if (a.score === null) return 1;
          if (b.score === null) return -1;
          return a.score - b.score;
        }
        return Number(a.item.dataset.refMenuOrder) - Number(b.item.dataset.refMenuOrder);
      });
      let anchor = group.label;
      let groupShown = 0;
      scored.forEach(function (entry) {
        entry.item.hidden = entry.score === null;
        if (!entry.item.hidden) groupShown += 1;
        if (anchor) anchor.after(entry.item);
        else list.prepend(entry.item);
        anchor = entry.item;
      });
      if (group.label) group.label.hidden = groupShown === 0;
      shown += groupShown;
    });
    const empty = menu.querySelector("[data-ref-menu-empty]");
    if (empty) empty.hidden = shown !== 0;
    setFocused(menu, tokens.length ? visibleItems(menu)[0] : null);
  }

  function moveFocus(menu, delta) {
    const items = visibleItems(menu);
    if (!items.length) return;
    const current = menu.querySelector("[data-ref-menu-item].is-focused");
    let index = current ? items.indexOf(current) : (delta > 0 ? -1 : items.length);
    index = Math.max(0, Math.min(items.length - 1, index + delta));
    setFocused(menu, items[index]);
  }

  function initRefMenu(menu) {
    if (menu.dataset.refMenuReady === "yes") return;
    menu.dataset.refMenuReady = "yes";
    const input = menu.querySelector("[data-ref-menu-filter]");
    if (!input) return;

    menu.addEventListener("toggle", function () {
      if (!menu.open) return;
      const active = menu.querySelector("[data-ref-menu-item].active");
      if (active && !input.value) active.scrollIntoView({ block: "nearest" });
      window.requestAnimationFrame(function () {
        input.focus();
        input.select();
      });
    });
    input.addEventListener("input", function () {
      filterMenu(menu, input.value);
    });
    input.addEventListener("keydown", function (event) {
      if (event.key === "ArrowDown" || event.key === "ArrowUp") {
        event.preventDefault();
        moveFocus(menu, event.key === "ArrowDown" ? 1 : -1);
      } else if (event.key === "Enter") {
        const target = menu.querySelector("[data-ref-menu-item].is-focused") || visibleItems(menu)[0];
        if (!target) return;
        event.preventDefault();
        window.location.href = target.href;
      }
    });
  }

  function initListSearch(input) {
    if (input.dataset.listSearchReady === "yes") return;
    input.dataset.listSearchReady = "yes";
    const selector = input.dataset.listFilter;
    // Without a selector the search is a plain form field the server answers.
    if (!selector) return;
    const apply = function () {
      const tokens = searchTokens(input.value);
      let shown = 0;
      document.querySelectorAll(selector).forEach(function (row) {
        const text = row.textContent.toLowerCase();
        const match = tokens.every(function (token) { return text.indexOf(token) !== -1; });
        row.hidden = !match;
        if (match) shown += 1;
      });
      document.querySelectorAll("[data-list-filter-empty]").forEach(function (empty) {
        empty.hidden = shown !== 0;
      });
    };
    input.addEventListener("input", apply);
    if (input.value) apply();
  }

  function initRefMenus() {
    document.querySelectorAll("[data-ref-menu]").forEach(initRefMenu);
    document.querySelectorAll("[data-list-search]").forEach(initListSearch);
  }

  window.gitomiRefMenus = { init: initRefMenus };

  function start() {
    initRefMenus();
  }

  // The root toolbar's menu arrives later as a partial.
  document.addEventListener("gitomi:partial-refresh", initRefMenus);

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();

(function () {
  "use strict";

  // Side-by-side file comparison ([data-compare-split]).
  //
  // Scroll sync borrows the anchoring idea of patience diff: a block (markdown)
  // or line (code) whose exact text occurs once on each side marks the same
  // place in both versions. The longest run of such pairs that is in order on
  // both sides gives anchor points, and scrolling maps between the sides by
  // linear interpolation from one anchor to the next. An inserted section on
  // one side then passes by while the other side waits, instead of the two
  // drifting apart as they would with proportional scrolling.

  const storage = {
    get: function (key, fallback) {
      try {
        const value = window.localStorage.getItem(key);
        return value === null ? fallback : value;
      } catch (_) {
        return fallback;
      }
    },
    set: function (key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch (_) {}
    },
  };

  const syncKey = "gitomi.compare.sync";
  const marksKey = "gitomi.compare.marks";
  const splitKey = "gitomi.compare.split";

  function paneBlocks(pane) {
    const markdown = pane.querySelector(".markdown-body");
    if (markdown) {
      // Tables and lists split into rows and items: one edited row should
      // neither mark the whole table nor cost the table its anchors.
      const blocks = [];
      Array.prototype.forEach.call(markdown.children, function (child) {
        if (child.tagName === "SCRIPT") return;
        const rows = child.matches(".markdown-table-wrap, table") ? child.querySelectorAll("tr") : null;
        const items = child.matches("ul, ol") ? child.querySelectorAll(":scope > li") : null;
        const parts = rows && rows.length ? rows : items && items.length ? items : null;
        if (parts) Array.prototype.push.apply(blocks, parts);
        else blocks.push(child);
      });
      return { code: false, blocks: blocks };
    }
    return { code: true, blocks: Array.prototype.slice.call(pane.querySelectorAll("[data-code-lines] > li")) };
  }

  function blockKey(block, code) {
    const source = code ? (block.querySelector("code") || block) : block;
    const text = source.textContent.replace(/\s+/g, " ").trim();
    if (!text) return "";
    return code ? text : block.tagName + "\u0000" + text;
  }

  function counts(keys) {
    const map = new Map();
    keys.forEach(function (key) {
      if (key) map.set(key, (map.get(key) || 0) + 1);
    });
    return map;
  }

  // Longest subsequence of pairs whose right indexes increase (pairs arrive
  // sorted by left index). O(n log n).
  function increasingPairs(pairs) {
    const tails = [];
    const previous = new Array(pairs.length);
    pairs.forEach(function (pair, index) {
      let low = 0;
      let high = tails.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (pairs[tails[mid]][1] < pair[1]) low = mid + 1;
        else high = mid;
      }
      previous[index] = low > 0 ? tails[low - 1] : -1;
      tails[low] = index;
    });
    const result = [];
    let cursor = tails.length ? tails[tails.length - 1] : -1;
    while (cursor !== -1) {
      result.push(pairs[cursor]);
      cursor = previous[cursor];
    }
    return result.reverse();
  }

  function offsetIn(pane, element) {
    return element.getBoundingClientRect().top - pane.getBoundingClientRect().top + pane.scrollTop;
  }

  function buildModel(state) {
    dropDuplicateIds(state.right);
    const left = paneBlocks(state.left);
    const right = paneBlocks(state.right);
    const leftKeys = left.blocks.map(function (block) { return blockKey(block, left.code); });
    const rightKeys = right.blocks.map(function (block) { return blockKey(block, right.code); });
    const leftCounts = counts(leftKeys);
    const rightCounts = counts(rightKeys);

    const rightIndex = new Map();
    rightKeys.forEach(function (key, index) {
      if (key && rightCounts.get(key) === 1) rightIndex.set(key, index);
    });
    const pairs = [];
    leftKeys.forEach(function (key, index) {
      if (key && leftCounts.get(key) === 1 && rightIndex.has(key)) pairs.push([index, rightIndex.get(key)]);
    });

    // Against a side that is missing or not text, every block would count as
    // changed: mark nothing rather than everything.
    const comparable = left.blocks.length !== 0 && right.blocks.length !== 0;
    markChanges(left.blocks, leftKeys, comparable ? rightCounts : null);
    markChanges(right.blocks, rightKeys, comparable ? leftCounts : null);

    const leftEnd = state.left.scrollHeight;
    const rightEnd = state.right.scrollHeight;
    const anchors = [[0, 0]];
    increasingPairs(pairs).forEach(function (pair) {
      const y0 = offsetIn(state.left, left.blocks[pair[0]]);
      const y1 = offsetIn(state.right, right.blocks[pair[1]]);
      const last = anchors[anchors.length - 1];
      if (y0 > last[0] && y1 > last[1] && y0 < leftEnd && y1 < rightEnd) anchors.push([y0, y1]);
    });
    anchors.push([Math.max(leftEnd, anchors[anchors.length - 1][0] + 1), Math.max(rightEnd, anchors[anchors.length - 1][1] + 1)]);
    state.anchors = anchors;
  }

  function markChanges(blocks, keys, otherCounts) {
    blocks.forEach(function (block, index) {
      const key = keys[index];
      block.classList.toggle("compare-changed", Boolean(otherCounts && key) && !otherCounts.has(key));
    });
  }

  // Map a content offset from one side to the other through the anchors.
  function mapOffset(anchors, y, from, to) {
    for (let i = 1; i < anchors.length; i += 1) {
      const a = anchors[i - 1];
      const b = anchors[i];
      if (y <= b[from] || i === anchors.length - 1) {
        const span = b[from] - a[from];
        const t = span > 0 ? Math.min(1, Math.max(0, (y - a[from]) / span)) : 0;
        return a[to] + t * (b[to] - a[to]);
      }
    }
    return y;
  }

  function syncFrom(state, source) {
    if (!state.sync || !state.anchors) return;
    const target = source === state.left ? state.right : state.left;
    const from = source === state.left ? 0 : 1;
    const to = 1 - from;
    const sourceMax = Math.max(1, source.scrollHeight - source.clientHeight);
    const targetMax = Math.max(0, target.scrollHeight - target.clientHeight);
    // The line being read slides from the top of the view to its bottom as
    // the scroll does, so both sides reach their ends together.
    const fraction = Math.min(1, source.scrollTop / sourceMax);
    const focus = source.scrollTop + source.clientHeight * fraction;
    const mapped = mapOffset(state.anchors, focus, from, to);
    const next = Math.max(0, Math.min(targetMax, mapped - target.clientHeight * fraction));
    if (Math.abs(target.scrollTop - next) < 1) return;
    state.ignore.set(target, next);
    target.scrollTop = next;
  }

  function onScroll(state, pane) {
    const expected = state.ignore.get(pane);
    if (expected !== undefined) {
      state.ignore.delete(pane);
      if (Math.abs(pane.scrollTop - expected) < 2) return;
    }
    syncFrom(state, pane);
  }

  function scheduleRebuild(state) {
    if (state.rebuildQueued) return;
    state.rebuildQueued = true;
    window.requestAnimationFrame(function () {
      state.rebuildQueued = false;
      buildModel(state);
      syncFrom(state, state.lastScrolled || state.left);
    });
  }

  function dropDuplicateIds(pane) {
    // Line and heading ids belong to the left side, which keeps #L12 links
    // and the outline pointing at one place.
    pane.querySelectorAll("[id]").forEach(function (element) {
      element.removeAttribute("id");
    });
  }

  function initDivider(split, panes) {
    const divider = panes.querySelector("[data-compare-divider]");
    if (!divider) return;
    const apply = function (percent) {
      const value = Math.max(20, Math.min(80, percent));
      split.style.setProperty("--compare-left", value + "%");
      return value;
    };
    const saved = Number(storage.get(splitKey, "50"));
    if (Number.isFinite(saved)) apply(saved);

    divider.addEventListener("pointerdown", function (event) {
      event.preventDefault();
      divider.setPointerCapture(event.pointerId);
      split.classList.add("is-resizing");
      const rect = panes.getBoundingClientRect();
      const move = function (moveEvent) {
        apply(((moveEvent.clientX - rect.left) / rect.width) * 100);
      };
      const up = function (upEvent) {
        divider.releasePointerCapture(upEvent.pointerId);
        divider.removeEventListener("pointermove", move);
        divider.removeEventListener("pointerup", up);
        split.classList.remove("is-resizing");
        const value = parseFloat(split.style.getPropertyValue("--compare-left"));
        if (Number.isFinite(value)) storage.set(splitKey, String(Math.round(value)));
      };
      divider.addEventListener("pointermove", move);
      divider.addEventListener("pointerup", up);
    });
    divider.addEventListener("dblclick", function () {
      apply(50);
      storage.set(splitKey, "50");
    });
    divider.addEventListener("keydown", function (event) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      event.preventDefault();
      const current = parseFloat(split.style.getPropertyValue("--compare-left")) || 50;
      const value = apply(current + (event.key === "ArrowLeft" ? -2 : 2));
      storage.set(splitKey, String(value));
    });
  }

  // The file head above is sticky and its height depends on wrapping; the bar
  // sticks under it and the panes take what is left of the viewport.
  function initStickyMeasures(split) {
    const panel = split.closest(".code-panel");
    const head = panel ? panel.querySelector(".code-panel-head") : null;
    const bar = split.querySelector(".compare-bar");
    const measure = function () {
      if (head) split.style.setProperty("--compare-head", head.offsetHeight + "px");
      if (bar) split.style.setProperty("--compare-bar", bar.offsetHeight + "px");
    };
    measure();
    // The split is the page's working area: bring it up under the file head,
    // unless a link asked for a particular place.
    if (!window.location.hash) split.scrollIntoView({ block: "start" });
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(measure);
      if (head) observer.observe(head);
      if (bar) observer.observe(bar);
    } else {
      window.addEventListener("resize", measure);
    }
  }

  function initToggle(split, input, key, onChange) {
    if (!input) return;
    input.checked = storage.get(key, "on") === "on";
    onChange(input.checked);
    input.addEventListener("change", function () {
      storage.set(key, input.checked ? "on" : "off");
      onChange(input.checked);
    });
  }

  function initCompareSplit(split) {
    if (split.dataset.compareReady === "yes") return;
    split.dataset.compareReady = "yes";
    const panes = split.querySelector("[data-compare-panes]");
    const left = split.querySelector('[data-compare-pane="left"]');
    const right = split.querySelector('[data-compare-pane="right"]');
    if (!panes || !left || !right) return;

    const state = { left: left, right: right, sync: true, anchors: null, ignore: new Map(), lastScrolled: null };

    initToggle(split, split.querySelector("[data-compare-sync]"), syncKey, function (on) {
      state.sync = on;
      if (on) syncFrom(state, state.lastScrolled || state.left);
    });
    initToggle(split, split.querySelector("[data-compare-marks]"), marksKey, function (on) {
      split.classList.toggle("compare-marks", on);
    });
    initDivider(split, panes);
    initStickyMeasures(split);

    [left, right].forEach(function (pane) {
      pane.addEventListener("scroll", function () {
        state.lastScrolled = pane;
        onScroll(state, pane);
      }, { passive: true });
    });

    buildModel(state);
    // Markdown, diagrams, math and images settle after first paint, and the
    // divider changes line wrapping: offsets must follow.
    if (typeof ResizeObserver === "function") {
      const observer = new ResizeObserver(function () { scheduleRebuild(state); });
      [left, right].forEach(function (pane) {
        observer.observe(pane);
        Array.prototype.forEach.call(pane.children, function (child) { observer.observe(child); });
      });
    }
  }

  function initCompare() {
    document.querySelectorAll("[data-compare-split]").forEach(initCompareSplit);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initCompare);
  } else {
    initCompare();
  }
})();

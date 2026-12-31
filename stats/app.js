(() => {
  "use strict";

  const DAY_MS = 24 * 60 * 60 * 1000;
  const PRIORITY_PACKAGES = [
    "tokenspeed",
    "tokenspeed-engine",
    "tokenspeed-kernel",
    "tokenspeed-kernel-amd",
  ];
  const PERIODS = [
    ["day", "Day"],
    ["week", "Week"],
    ["month", "Month"],
    ["quarter", "Quarter"],
  ];
  const PERIOD_LIMITS = {day: 90, week: 52, month: 24, quarter: 12};
  const MONTH_NAMES = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];

  const state = {
    data: null,
    history: [],
    platform: "all",
    period: "day",
  };

  const $ = (id) => document.getElementById(id);
  const escapeHtml = (value) =>
    String(value ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  const fmt = (value) => Number(value || 0).toLocaleString("en-US");
  const fmtCompact = (value) => {
    const n = Number(value || 0);
    if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
    if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1)}k`;
    return String(n);
  };
  const priorityRank = (name) => {
    const index = PRIORITY_PACKAGES.indexOf(name);
    return index === -1 ? PRIORITY_PACKAGES.length : index;
  };

  function initTheme() {
    // Storage access throws when the browser blocks site data.
    let saved = "auto";
    try {
      saved = localStorage.getItem("whl-stats-theme") || "auto";
    } catch {}
    const apply = (mode) => {
      document.documentElement.dataset.colorMode = mode;
      document.querySelectorAll("[data-theme-mode]").forEach((button) => {
        button.setAttribute("aria-pressed", String(button.dataset.themeMode === mode));
      });
    };
    apply(saved);
    document.querySelectorAll("[data-theme-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        const mode = button.dataset.themeMode;
        apply(mode);
        try {
          localStorage.setItem("whl-stats-theme", mode);
        } catch {}
      });
    });
  }

  const icon = (id) => `<svg aria-hidden="true"><use href="#${id}"/></svg>`;
  const pct = (value, total) => {
    if (!total) return "—";
    const share = value / total * 100;
    return share > 0 && share < 0.1 ? "&lt;0.1%" : `${share.toFixed(1)}%`;
  };
  const platformLabel = (key) => state.data.platform_labels[key] || key;
  const dateFormat = new Intl.DateTimeFormat("en-US", {
    year: "numeric", month: "short", day: "numeric", timeZone: "UTC",
  });
  const dateLabel = (date) => dateFormat.format(new Date(date));
  const metric = (label, value) => `<div><dt>${label}</dt><dd>${value}</dd></div>`;

  function renderDistribution(scope) {
    const platforms = Object.entries(scope.platforms).sort((a, b) => b[1].downloads - a[1].downloads);
    const total = state.pkg?.downloads ?? state.data.totals.downloads;
    let offset = 0;
    $("donut").innerHTML = platforms.map(([key, {downloads}]) => {
      const length = total ? downloads / total * 100 : 0;
      const gap = platforms.length > 1 ? Math.min(0.55, length / 4) : 0;
      const arc = `<circle data-platform="${escapeHtml(key)}" cx="50" cy="50" r="42" pathLength="100"
        stroke-dasharray="${length - gap} 100" stroke-dashoffset="${-offset}"/>`;
      offset += length;
      return arc;
    }).join("");
    $("ring-label").innerHTML = `<strong>${platforms.length}</strong>${platforms.length === 1 ? "Platform" : "Platforms"}`;
    $("legend").innerHTML = platforms.map(([key, {downloads}]) =>
      `<button data-platform="${escapeHtml(key)}" aria-pressed="false">
        <span class="key">${escapeHtml(platformLabel(key))}</span>
        <b>${fmt(downloads)}</b><span>${pct(downloads, total)}</span>
      </button>`
    ).join("");
    $("platform").replaceChildren(new Option("All platforms", "all"),
      ...platforms.map(([key]) => new Option(platformLabel(key), key)));
    $("platform").value = state.platform;
  }

  function indexNote(item, platform) {
    if (!item.indexed) return "Not indexed";
    const roots = item.indexed_in;
    const archived = platform === "all" ? roots.every((root) => root.startsWith("archive/"))
      : roots.includes("archive/" + platform) && !roots.includes(platform);
    return archived ? "Archive only" : "";
  }

  function renderSummary() {
    const {pkg, data, platform} = state;
    const scope = pkg || data;
    const filtered = platform !== "all";
    const totals = filtered ? scope.platforms[platform] : pkg || data.totals;
    const packages = pkg ? [pkg] : data.packages.filter((item) => !filtered || item.platforms[platform]);
    const releases = (item) => filtered ? item.release_list.filter((r) => r.platform === platform) : item.release_list;
    state.rows = pkg ? releases(pkg).map((r, order) => ({...r, name: r.tag, order})) : packages.map((item) => ({
      name: item.name, downloads: filtered ? item.platforms[platform].downloads : item.downloads,
      date: releases(item)[0].date,
      indexNote: indexNote(item, platform),
      platforms: filtered ? [platform] : Object.keys(item.platforms).sort(),
    }));
    const latestDate = pkg && state.rows[0].date;
    state.rows.sort((a, b) => b.downloads - a.downloads || a.name.localeCompare(b.name));
    state.rows.forEach((row, i) => { row.rank = i + 1; });
    state.total = totals.downloads;
    $("downloads").textContent = fmt(totals.downloads);
    $("metrics").innerHTML =
      (pkg ? "" : metric("Packages", fmt(packages.length))) +
      metric("Releases", fmt(totals.releases)) + metric("Files", fmt(totals.assets)) +
      (pkg ? metric("Latest release", dateLabel(latestDate)) : "");
    $("legend").querySelectorAll("button").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.platform === platform));
    });
    const ageTotals = Object.fromEntries(data.age_buckets.map((key) => [key, 0]));
    for (const item of packages) {
      for (const release of releases(item)) ageTotals[release.age] += release.downloads;
    }
    $("ages").innerHTML = Object.entries(ageTotals).map(([age, value]) =>
      metric(`${escapeHtml(age)} days`, fmt(value))).join("");
    renderTrend();
    renderRows();
  }

  function renderRows() {
    const {pkg, total, rows} = state;
    const sort = $("sort").value;
    // The package ranking and the release list have independent sort orders.
    const target = new URL(location.href);
    target.searchParams.delete("sort");
    target.hash = "";
    if (pkg) {
      if (state.listSort && state.listSort !== "downloads") target.searchParams.set("sort", state.listSort);
      $("back").href = target;
    }
    const normalize = (s) => s.toLowerCase().replace(/[-_.]+/g, "-");
    const query = normalize($("search").value.trim());
    const max = rows[0]?.downloads || 1;
    const visible = rows.filter((item) => normalize(item.name).includes(query));
    if (sort === "name") visible.sort((a, b) => a.name.localeCompare(b.name));
    // The collector orders releases by full publication time, including same-day builds.
    if (sort === "latest") visible.sort((a, b) => pkg ? a.order - b.order : b.date.localeCompare(a.date));
    if (sort === "priority") visible.sort((a, b) => priorityRank(a.name) - priorityRank(b.name));
    $("count").textContent = query ? `${visible.length} of ${rows.length}` : fmt(rows.length);
    $("no-results").hidden = visible.length > 0;
    $("rows").innerHTML = visible.map((item) => {
      const url = pkg ? item.url : target.pathname + target.search + "#" + encodeURIComponent(item.name);
      const platforms = pkg ? [item.platform] : item.platforms;
      return `<tr>
        <td class="rank">${item.rank}</td>
        <td class="name"><a href="${escapeHtml(url)}">${escapeHtml(item.name)}</a>
          ${item.indexNote ? `<small>${item.indexNote}</small>` : ""}</td>
        <td class="number"><div class="volume"><span class="track"><span style="width:${item.downloads / max * 100}%"></span></span>${fmt(item.downloads)}</div></td>
        <td class="share">${pct(item.downloads, total)}</td>
        <td class="platforms">${platforms.map((key) =>
          `<span class="key" data-platform="${escapeHtml(key)}">${escapeHtml(platformLabel(key))}</span>`).join("")}</td>
        <td class="date">${dateLabel(item.date)}</td>
        <td class="end">${pkg ? fmt(item.assets) : icon("arrow")}</td>
      </tr>`;
    }).join("");
  }

  function setFilter(param, value) {
    const url = new URL(location.href);
    if (value) url.searchParams.set(param, value);
    else url.searchParams.delete(param);
    history.pushState(null, "", url);
    renderPage();
  }

  function renderPage() {
    let name;
    try { name = decodeURIComponent(location.hash.slice(1)); } catch {}
    const pkg = state.data.packages.find((item) => item.name === name);
    const url = new URL(location.href);
    const key = url.searchParams.get("platform");
    const platforms = (pkg || state.data).platforms;
    const platform = key && Object.hasOwn(platforms, key) ? key : "all";
    if (platform === "all" && key !== null) url.searchParams.delete("platform");
    const defaultSort = pkg ? "latest" : "downloads";
    const requestedSort = url.searchParams.get("sort");
    const sorts = {downloads: "Most downloaded", latest: "Latest release", name: "Name A–Z"};
    if (!pkg) sorts.priority = "Core first";
    const sort = Object.hasOwn(sorts, requestedSort) ? requestedSort : defaultSort;
    if (sort === defaultSort && requestedSort !== null) url.searchParams.delete("sort");
    if (!url.hash) url.hash = "";
    if (url.href !== location.href) history.replaceState(null, "", url);

    // Keep search and keyboard focus when only the platform or sort changes.
    if (state.rows && pkg === state.pkg) {
      $("sort").value = sort;
      if (state.platform !== platform) {
        state.platform = platform;
        $("platform").value = platform;
        renderSummary();
      } else {
        renderRows();
      }
      return;
    }
    state.platform = platform;
    if (!state.pkg) {
      state.query = $("search").value;
      state.listSort = $("sort").value || "downloads";
    }
    state.pkg = pkg;
    $("back").hidden = !pkg;
    $("title").textContent = pkg ? pkg.name : "Package downloads";
    document.title = $("title").textContent + " · TokenSpeed";
    $("list-title").textContent = pkg ? "Releases" : "Packages";
    $("search").value = pkg ? "" : state.query;
    $("search").placeholder = pkg ? "Search releases…" : "Search packages…";
    $("search").setAttribute("aria-label", $("search").placeholder);
    $("sort").replaceChildren(...Object.entries(sorts).map(([key, label]) => new Option(label, key)));
    $("sort").value = sort;
    $("columns").innerHTML = `<tr>
      <th class="rank" title="Download rank">#</th><th>${pkg ? "Release tag" : "Package"}</th>
      <th class="number">Downloads</th><th class="share">Share</th>
      <th class="platforms">${pkg ? "Platform" : "Platforms"}</th>
      <th class="date">${pkg ? "Published" : "Latest release"}</th>
      <th class="end">${pkg ? "Files" : ""}</th></tr>`;
    $("columns").parentElement.classList.toggle("releases", Boolean(pkg));
    $("indexes").hidden = !pkg;
    if (pkg) {
      $("indexes").innerHTML = pkg.indexed_in.length ? "Wheel indexes " + pkg.indexed_in.map((root) =>
        `<a href="../${escapeHtml(root)}/${encodeURIComponent(pkg.name)}/">${escapeHtml(root)}</a>`).join(" ") :
        "This package is not listed in the wheel index.";
    }
    renderDistribution(pkg || state.data);
    renderSummary();
  }

  function trendSnapshotValue(snapshot) {
    const {pkg, platform} = state;
    if (pkg) return platform === "all" ? snapshot.packages?.[pkg.name] : snapshot.package_platforms?.[pkg.name]?.[platform];
    return platform === "all" ? snapshot.total : snapshot.platforms?.[platform];
  }

  function trendDailyRows() {
    const history = state.history.map((snapshot) => ({date: snapshot.date, total: trendSnapshotValue(snapshot)}))
      .filter((snapshot) => Number.isFinite(snapshot.total));
    const rows = [];
    for (let index = 1; index < history.length; index += 1) {
      const previous = history[index - 1];
      const current = history[index];
      const elapsedDays = Math.round((Date.parse(current.date) - Date.parse(previous.date)) / DAY_MS);
      if (elapsedDays <= 0) continue;
      const increase = current.total >= previous.total ? current.total - previous.total : null;
      if (elapsedDays > 1) {
        // Leave gaps in the daily view, but keep the known increase for longer periods.
        const days = Array.from({length: elapsedDays}, (_, day) =>
          new Date(Date.parse(previous.date) + (day + 1) * DAY_MS).toISOString().slice(0, 10)
        );
        const gap = {start: days[0], end: current.date, increase};
        rows.push(...days.map((date) => ({date, value: null, gap})));
        continue;
      }
      rows.push({date: current.date, value: increase});
    }
    return rows;
  }

  function periodKey(date, period) {
    if (period === "week") {
      const day = new Date(`${date}T00:00:00Z`);
      day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
      return day.toISOString().slice(0, 10);
    }
    if (period === "month") return date.slice(0, 7);
    if (period === "quarter") {
      const month = Number(date.slice(5, 7));
      return `${date.slice(0, 4)}-Q${Math.floor((month - 1) / 3) + 1}`;
    }
    return date;
  }

  function periodTitle(key, period) {
    if (period === "week") return `Week of ${key}`;
    if (period === "month") {
      const [year, month] = key.split("-");
      return `${MONTH_NAMES[Number(month) - 1]} ${year}`;
    }
    if (period === "quarter") return `${key.slice(0, 4)} ${key.slice(5)}`;
    return key;
  }

  function periodAxisLabel(key, period) {
    if (period === "day" || period === "week") return key.slice(5);
    if (period === "month") {
      const [year, month] = key.split("-");
      return `${MONTH_NAMES[Number(month) - 1]} ${year}`;
    }
    if (period === "quarter") return `${key.slice(5)} ${key.slice(0, 4)}`;
    return key;
  }

  function aggregateTrendRows(dailyRows, period) {
    if (period === "day") return dailyRows.slice(-PERIOD_LIMITS.day);
    const buckets = new Map();
    for (const row of dailyRows) {
      const key = periodKey(row.date, period);
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = {date: key, value: 0, hasValue: false, missing: false};
        buckets.set(key, bucket);
      }
      if (row.value === null && row.gap?.increase == null) {
        bucket.missing = true;
        continue;
      }
      if (row.gap) {
        // An increase across a bucket boundary can't be split between the buckets.
        if (periodKey(row.gap.start, period) !== periodKey(row.gap.end, period)) {
          bucket.missing = true;
          continue;
        }
        if (row.date !== row.gap.end) continue;
      }
      bucket.value += row.gap ? row.gap.increase : row.value;
      bucket.hasValue = true;
    }
    const rows = [...buckets.values()].map((bucket) => ({
      date: bucket.date,
      value: bucket.hasValue && !bucket.missing ? bucket.value : null,
    }));
    return rows.slice(-(PERIOD_LIMITS[period] || 90));
  }

  function renderPeriodTabs(container) {
    if (!container) return;
    if (!container.querySelector("button[data-period]")) {
      container.innerHTML = PERIODS.map(
        ([id, label]) => `<button type="button" data-period="${id}" aria-pressed="false">${label}</button>`
      ).join("");
    }
    container.querySelectorAll("button[data-period]").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.period === state.period));
    });
  }

  function trendChartHtml(rows, period, ariaLabel) {
    const width = Math.max(260, $("plot").clientWidth);
    const height = width < 500 ? 170 : 230;
    const padding = {top: 12, right: 12, bottom: 26, left: 48};
    const plotW = width - padding.left - padding.right;
    const plotH = height - padding.top - padding.bottom;
    const maxValue = Math.max(...rows.map((row) => row.value ?? 0), 1);
    const niceMax = maxValue <= 4 ? Math.max(4, maxValue) : Math.ceil(maxValue / 4) * 4;
    const x = (index) => padding.left + (rows.length === 1 ? plotW / 2 : (index / (rows.length - 1)) * plotW);
    const y = (value) => padding.top + plotH - (value / niceMax) * plotH;
    const points = rows.map((row, index) => ({...row, x: x(index), y: row.value === null ? null : y(row.value)}));
    const segments = [];
    points.forEach((point, index) => {
      if (point.value === null) return;
      if (!index || points[index - 1].value === null) segments.push([]);
      segments[segments.length - 1].push(point);
    });
    const segmentPath = (segment) =>
      segment.map((point, index) => `${index ? "L" : "M"}${point.x.toFixed(1)},${point.y.toFixed(1)}`).join(" ");
    const baseline = (padding.top + plotH).toFixed(1);
    const linePath = segments.map(segmentPath).join(" ");
    const areaPath = segments
      .map((segment) => `${segmentPath(segment)} L${segment[segment.length - 1].x.toFixed(1)},${baseline} L${segment[0].x.toFixed(1)},${baseline} Z`)
      .join(" ");

    const gridLines = [];
    for (let step = 0; step <= 4; step += 1) {
      const value = (niceMax / 4) * step;
      const yy = y(value);
      gridLines.push(
        `<line class="${step === 0 ? "trend-axis" : "trend-grid"}" x1="${padding.left}" x2="${width - padding.right}" y1="${yy.toFixed(1)}" y2="${yy.toFixed(1)}"></line>`,
        `<text class="trend-label" x="${padding.left - 8}" y="${(yy + 3).toFixed(1)}" text-anchor="end">${escapeHtml(fmtCompact(value))}</text>`
      );
    }
    const xIdx = rows.length === 1 ? [0] : [...new Set([0, Math.floor((rows.length - 1) / 2), rows.length - 1])];
    const xLabels = xIdx.map((index) => {
      const point = points[index];
      const anchor = rows.length === 1 ? "middle" : index === 0 ? "start" : index === rows.length - 1 ? "end" : "middle";
      return `<text class="trend-label" x="${point.x.toFixed(1)}" y="${height - 6}" text-anchor="${anchor}">${escapeHtml(periodAxisLabel(point.date, period))}</text>`;
    });
    // A single point has no line, so it always needs a dot.
    const dots = segments
      .flat()
      .map(
        (point) =>
          `<circle class="trend-point" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3"><title>${escapeHtml(periodTitle(point.date, period))}: +${fmt(point.value)} downloads</title></circle>`
      )
      .join("");
    return `<div class="trend-wrap">
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(ariaLabel)}">
        <defs>
          <linearGradient id="trend-gradient" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--bgColor-accent-emphasis)" stop-opacity="0.22"></stop>
            <stop offset="100%" stop-color="var(--bgColor-accent-emphasis)" stop-opacity="0"></stop>
          </linearGradient>
        </defs>
        ${gridLines.join("")}
        <path class="trend-area" d="${areaPath}" fill="url(#trend-gradient)" style="opacity:1"></path>
        <path class="trend-line" d="${linePath}"></path>
        ${dots}
        ${xLabels.join("")}
      </svg>
    </div>`;
  }

  function renderTrend() {
    const daily = trendDailyRows();
    $("trend").hidden = !daily.length;
    const last = daily.at(-1);
    let note = "Trends will appear after the next daily snapshot.";
    if (!state.history.length) note = "Download history unavailable.";
    else if (last && last.date === state.data.generated_at.slice(0, 10) && last.value !== null) {
      note = `+${fmt(last.value)} downloads since the previous daily snapshot`;
    } else if (last) note = "Latest daily change unavailable.";
    $("history-note").innerHTML = icon("octicon-graph") + note;
    if (!daily.length) return;
    // Only show rolling totals with a full window ending at the current snapshot.
    $("recent").innerHTML = [7, 30].map((days) => {
      const windowRows = daily.slice(-days);
      if (last.date !== state.data.generated_at.slice(0, 10) || windowRows.length < days ||
          windowRows.some((row) => row.value === null)) return "";
      return metric(`Last ${days} days`, fmt(windowRows.reduce((sum, row) => sum + row.value, 0)));
    }).join("");
    renderPeriodTabs($("trend-periods"));
    const rows = aggregateTrendRows(daily, state.period);
    const gaps = rows.some((row) => row.value === null);
    $("trend-caption").textContent = "Changes between daily snapshots (UTC)." +
      (state.period === "day" ? "" : " First and last periods may be partial.") +
      (gaps ? " Gaps indicate missing data or a counter decrease." : "");
    $("plot").innerHTML = rows.every((row) => row.value === null)
      ? "No comparable counts for this period."
      : trendChartHtml(rows, state.period, "Download changes by " + state.period);
  }

  function showView() {
    renderPage();
    $("title").focus({preventScroll: true});
    window.scrollTo(0, 0);
  }

  function followViewLink(event) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    history.pushState(null, "", event.target.closest("a").href);
    showView();
  }

  function bindEvents() {
    $("platform").addEventListener("change", (event) => setFilter("platform", event.target.value));
    $("legend").addEventListener("click", (event) => {
      const button = event.target.closest("button");
      if (!button) return;
      const key = button.dataset.platform;
      setFilter("platform", key === state.platform ? null : key);
    });
    $("trend-periods").addEventListener("click", (event) => {
      if (!event.target.dataset.period) return;
      state.period = event.target.dataset.period;
      renderTrend();
    });
    $("search").addEventListener("input", renderRows);
    $("sort").addEventListener("change", (event) => setFilter("sort", event.target.value));
    $("clear").addEventListener("click", () => {
      $("search").value = "";
      $("search").focus();
      renderRows();
    });
    $("back").addEventListener("click", followViewLink);
    $("rows").addEventListener("click", (event) => {
      if (event.target.closest("a")) {
        if (!state.pkg) followViewLink(event);
      } else if (!window.getSelection().toString()) {
        event.target.closest("tr")?.querySelector("a").click();
      }
    });
    // Keep SVG labels at their intended size when the layout changes.
    let plotWidth = 0;
    new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (width && width !== plotWidth) renderTrend();
      plotWidth = width;
    }).observe($("plot"));
    window.addEventListener("popstate", renderPage);
    window.addEventListener("hashchange", showView);
  }

  async function fetchJson(name) {
    const response = await fetch(`data/${name}.json`, {cache: "no-store"});
    if (!response.ok) throw new Error(`HTTP ${response.status} loading ${name}.json`);
    return response.json();
  }

  async function load() {
    // Older cached HTML may request the new script during a Pages rollout.
    if (!$("dashboard")) {
      const url = new URL(location.href);
      if (!url.searchParams.has("v")) {
        url.searchParams.set("v", "20261231-3");
        location.replace(url);
      }
      return;
    }
    initTheme();
    try {
      const history = fetchJson("history").catch(() => []);
      state.data = await fetchJson("latest");
      const time = state.data.generated_at;
      $("updated-at").dateTime = time;
      $("updated-at").textContent = dateLabel(time) + " at " + time.slice(11, 16) + " UTC";
      renderPage();
      bindEvents();
      $("status").hidden = true;
      $("dashboard").hidden = false;
      const snapshots = await history;
      if (Array.isArray(snapshots)) state.history = snapshots;
      renderTrend();
    } catch (error) {
      $("status").textContent = "Unable to load statistics. Please refresh the page.";
      console.error(error);
    }
  }

  load();
})();

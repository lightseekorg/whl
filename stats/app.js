(() => {
  "use strict";

  const PLATFORM_ORDER = ["cu129", "cu130", "cu134", "cu135", "rocm7.2", "generic"];
  const AGE_LABELS = [
    ["0-30", "Published ≤30 days ago", "≤30 days"],
    ["31-90", "Published 31–90 days ago", "31–90 days"],
    ["91-180", "Published 91–180 days ago", "91–180 days"],
    ["181+", "Published over 180 days ago", ">180 days"],
  ];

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

  let trendChartSequence = 0;

  const state = {
    data: null,
    history: [],
    platform: "all",
    search: "",
    sort: "priority",
    selectedPackage: null,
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
  const pct = (value, total) => (total > 0 ? `${((value / total) * 100).toFixed(1)}%` : "0%");
  const priorityRank = (name) => {
    const index = PRIORITY_PACKAGES.indexOf(name);
    return index === -1 ? PRIORITY_PACKAGES.length : index;
  };

  function platformLabel(platform) {
    if (platform === "all") return "All platforms";
    const labels = state.data?.platform_labels || {};
    if (labels[platform]) return labels[platform];
    if (platform === "generic") return "Generic / no CUDA tag";
    if (platform === "rocm7.2") return "ROCm 7.2";
    if (/^cu\d+$/.test(platform)) {
      const digits = platform.slice(2);
      return `CUDA ${digits.slice(0, -1)}.${digits.slice(-1)}`;
    }
    return platform;
  }

  function platformOrder(platforms) {
    return [...platforms].sort((a, b) => {
      const ia = PLATFORM_ORDER.indexOf(a);
      const ib = PLATFORM_ORDER.indexOf(b);
      if (ia !== -1 || ib !== -1) return (ia === -1 ? 99 : ia) - (ib === -1 ? 99 : ib);
      return a.localeCompare(b);
    });
  }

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

  function metricsForPackage(pkg, platform) {
    const releases =
      platform === "all"
        ? pkg.release_list
        : pkg.release_list.filter((release) => release.platform === platform);
    const platforms = {};
    const age = { "0-30": 0, "31-90": 0, "91-180": 0, "181+": 0 };
    let downloads = 0;
    let assets = 0;
    for (const release of releases) {
      downloads += release.downloads;
      assets += release.assets;
      const entry = (platforms[release.platform] ||= { downloads: 0, assets: 0, releases: 0 });
      entry.downloads += release.downloads;
      entry.assets += release.assets;
      entry.releases += 1;
      if (release.age && age[release.age] !== undefined) age[release.age] += release.downloads;
    }
    return {
      pkg,
      name: pkg.name,
      releases,
      releasesCount: releases.length,
      downloads,
      assets,
      latestDate: releases.length ? releases[0].date : "",
      latestTag: releases.length ? releases[0].tag : "",
      platforms,
      age,
    };
  }

  function packageMetricsList() {
    return state.data.packages
      .map((pkg) => metricsForPackage(pkg, state.platform))
      .filter((metric) => state.platform === "all" || metric.releasesCount > 0);
  }

  function totalForMetrics(list) {
    let downloads = 0;
    let assets = 0;
    const tags = new Set();
    let packages = 0;
    for (const metric of list) {
      downloads += metric.downloads;
      assets += metric.assets;
      if (metric.releasesCount > 0) packages += 1;
      for (const release of metric.releases) tags.add(release.tag);
    }
    return { downloads, assets, releases: tags.size, packages };
  }

  // Re-rendering replaces the focused control, so move focus to its new counterpart.
  function keepFocus(render) {
    const active = document.activeElement;
    const container = active?.closest("#top-packages, #platform-legend, #package-rows, #package-detail");
    const attribute = ["data-package", "data-platform", "data-detail-platform"].find((name) => active?.hasAttribute(name));
    render();
    if (!container || !attribute || active.isConnected) return;
    const value = CSS.escape(active.getAttribute(attribute));
    container.querySelector(`${active.tagName}[${attribute}="${value}"]`)?.focus({ preventScroll: true });
  }

  function buildPlatformFilter() {
    const container = $("platform-filter");
    const platforms = platformOrder(Object.keys(state.data.platforms));
    const buttons = [`<button type="button" data-platform="all" aria-pressed="true">All platforms</button>`];
    for (const platform of platforms) {
      buttons.push(
        `<button type="button" data-platform="${escapeHtml(platform)}" aria-pressed="false"><span class="swatch platform-dot" data-platform="${escapeHtml(platform)}"></span>${escapeHtml(platformLabel(platform))}</button>`
      );
    }
    container.innerHTML = buttons.join("");
    container.querySelectorAll("button").forEach((button) => {
      button.addEventListener("click", () => setPlatform(button.dataset.platform));
    });
  }

  function renderPlatformFilter() {
    $("platform-filter").querySelectorAll("button").forEach((button) => {
      button.setAttribute("aria-pressed", String(button.dataset.platform === state.platform));
    });
  }

  function setPlatform(platform) {
    state.platform = platform;
    keepFocus(renderAll);
  }

  function renderSummary() {
    const list = packageMetricsList();
    const totals = totalForMetrics(list);
    const label = platformLabel(state.platform);
    $("metric-downloads").textContent = fmt(totals.downloads);
    $("metric-packages").textContent = fmt(totals.packages);
    $("metric-releases").textContent = fmt(totals.releases);
    $("metric-assets").textContent = fmt(totals.assets);
    $("metric-downloads-foot").textContent =
      state.platform === "all" ? "Cumulative downloads across all releases" : `${label} releases · cumulative downloads`;
    $("metric-packages-foot").textContent =
      state.platform === "all" ? "Packages with published wheel assets" : `Packages with ${label} releases`;
    $("metric-releases-foot").textContent =
      state.platform === "all" ? "Distinct GitHub Releases with wheel assets" : `${label} GitHub Releases`;
    $("metric-assets-foot").textContent =
      state.platform === "all" ? "Distinct .whl / .tar.gz assets" : `${label} wheel / sdist assets`;
    const generatedDate = state.data.generated_at.slice(0, 10);
    $("updated-at").textContent = `Snapshot ${generatedDate}`;
    $("updated-detail").textContent = state.data.generated_at.replace("T", " ").replace("Z", " UTC");
    $("footer-snapshot").textContent = generatedDate;
    const sidebar = {
      "sidebar-snapshot": generatedDate,
      "sidebar-packages": fmt(state.data.totals.packages),
      "sidebar-releases": fmt(state.data.totals.releases),
      "sidebar-downloads": fmt(state.data.totals.downloads),
    };
    for (const [id, value] of Object.entries(sidebar)) {
      const node = $(id);
      if (node) node.textContent = value;
    }
  }

  function renderTopPackages() {
    const list = packageMetricsList()
      .filter((metric) => metric.downloads > 0)
      .sort(
        (a, b) =>
          priorityRank(a.name) - priorityRank(b.name) ||
          b.downloads - a.downloads ||
          a.name.localeCompare(b.name)
      )
      .slice(0, 10);
    const container = $("top-packages");
    const labelNode = $("top-platform-label");
    if (labelNode) labelNode.textContent = `${platformLabel(state.platform)} · top 10`;
    if (!list.length) {
      container.innerHTML = `<div class="empty-state"><svg><use href="#octicon-package"/></svg><div>No releases match this platform.</div></div>`;
      return;
    }
    const max = Math.max(...list.map((metric) => metric.downloads), 1);
    container.innerHTML = list
      .map((metric) => {
        const width = Math.max(1.5, (metric.downloads / max) * 100);
        const active = state.selectedPackage === metric.name ? " pkg-active" : "";
        return `<button type="button" class="bar-row" data-package="${escapeHtml(metric.name)}" title="${escapeHtml(metric.name)} · ${fmt(metric.downloads)} downloads">
          <span class="bar-name">${escapeHtml(metric.name)}</span>
          <span class="bar-track"><span class="bar-fill${active}" style="width:${width.toFixed(1)}%"></span></span>
          <span class="bar-value">${fmt(metric.downloads)}</span>
        </button>`;
      })
      .join("");
    container.querySelectorAll("button[data-package]").forEach((button) => {
      button.addEventListener("click", () => selectPackage(button.dataset.package, { scroll: true }));
    });
  }

  function renderPlatformShareFallback(entries, total) {
    const bar = $("platform-bar");
    const legend = $("platform-legend");
    if (!bar || !legend) return;
    const totalNode = $("platform-total");
    if (totalNode) totalNode.textContent = `${fmt(total)} downloads`;
    if (!total) {
      bar.innerHTML = "";
      legend.innerHTML = "";
      return;
    }
    const ordered = platformOrder(entries.map(([name]) => name)).map((name) => [name, state.data.platforms[name]]);
    bar.innerHTML = ordered
      .map(([platform, values]) => {
        const share = ((values.downloads || 0) / total) * 100;
        if (share <= 0) return "";
        return `<span data-platform="${escapeHtml(platform)}" style="width:${share.toFixed(4)}%;background:var(--platform-color)" title="${escapeHtml(platformLabel(platform))}: ${fmt(values.downloads)} downloads (${pct(values.downloads, total)})"></span>`;
      })
      .join("");
    legend.innerHTML = ordered
      .map(([platform, values]) => {
        const active = state.platform === platform ? " active" : "";
        return `<button type="button" class="language-legend-item${active}" data-platform="${escapeHtml(platform)}" title="Filter by ${escapeHtml(platformLabel(platform))} · ${fmt(values.downloads)} downloads">
          <span class="legend-dot" data-platform="${escapeHtml(platform)}"></span>
          <span>${escapeHtml(platformLabel(platform))}</span>
          <span>${fmt(values.downloads)} · ${pct(values.downloads, total)}</span>
        </button>`;
      })
      .join("");
    legend.querySelectorAll("button[data-platform]").forEach((button) => {
      button.addEventListener("click", () => {
        const platform = button.dataset.platform;
        setPlatform(state.platform === platform ? "all" : platform);
      });
    });
  }

  function renderPlatformDonut() {
    const entries = Object.entries(state.data.platforms);
    const total = entries.reduce((sum, [, values]) => sum + (values.downloads || 0), 0);
    const svg = $("platform-donut");
    if (!svg) {
      renderPlatformShareFallback(entries, total);
      return;
    }
    const totalNode = $("donut-total");
    if (totalNode) totalNode.textContent = fmtCompact(total);
    if (!total) {
      svg.innerHTML = "";
      $("platform-legend").innerHTML = "";
      return;
    }
    const ordered = platformOrder(entries.map(([name]) => name)).map((name) => [name, state.data.platforms[name]]);
    const radius = 15.91549430918954;
    let offset = 0;
    const circles = [
      `<circle cx="21" cy="21" r="${radius}" fill="none" stroke="var(--bgColor-muted)" stroke-width="5.2"></circle>`,
    ];
    for (const [platform, values] of ordered) {
      const share = ((values.downloads || 0) / total) * 100;
      if (share <= 0) continue;
      const dash = Math.max(0.4, share - 0.8);
      circles.push(
        `<circle cx="21" cy="21" r="${radius}" fill="none" stroke="var(--platform-color)" stroke-width="5.2" stroke-dasharray="${dash.toFixed(3)} ${(100 - dash).toFixed(3)}" stroke-dashoffset="${(-offset).toFixed(3)}" data-platform="${escapeHtml(platform)}"><title>${escapeHtml(platformLabel(platform))}: ${fmt(values.downloads)} downloads (${pct(values.downloads, total)})</title></circle>`
      );
      offset += share;
    }
    svg.innerHTML = circles.join("");
    $("platform-legend").innerHTML = ordered
      .map(([platform, values]) => {
        const active = state.platform === platform ? " active" : "";
        return `<button type="button" class="legend-item${active}" data-platform="${escapeHtml(platform)}" title="Filter by ${escapeHtml(platformLabel(platform))}">
          <span class="legend-swatch platform-dot" data-platform="${escapeHtml(platform)}"></span>
          <span class="legend-name">${escapeHtml(platformLabel(platform))}</span>
          <span class="legend-value">${fmt(values.downloads)} · ${pct(values.downloads, total)}</span>
        </button>`;
      })
      .join("");
    $("platform-legend").querySelectorAll("button[data-platform]").forEach((button) => {
      button.addEventListener("click", () => {
        const platform = button.dataset.platform;
        setPlatform(state.platform === platform ? "all" : platform);
      });
    });
  }

  function renderAgeChart() {
    const list = packageMetricsList();
    const totals = { "0-30": 0, "31-90": 0, "91-180": 0, "181+": 0 };
    for (const metric of list) {
      for (const [key, value] of Object.entries(metric.age)) totals[key] += value;
    }
    const max = Math.max(...Object.values(totals), 1);
    const html = AGE_LABELS.map(([key, title, shortLabel]) => {
      const value = totals[key];
      const height = value > 0 ? Math.max(4, (value / max) * 100) : 0;
      return `<div class="age-col" title="${escapeHtml(title)}: ${fmt(value)} cumulative downloads">
        <div class="age-value">${fmtCompact(value)}</div>
        <div class="age-track"><div class="age-fill" style="height:${height.toFixed(1)}%"></div></div>
        <div class="age-label">${escapeHtml(shortLabel)}</div>
      </div>`;
    }).join("");
    $("age-chart").innerHTML = html;
  }

  function trendSnapshotValue(snapshot, selectedPackage, platform) {
    if (selectedPackage) {
      if (platform !== "all") {
        // Older snapshots lack per-platform package totals.
        if (!snapshot.package_platforms) return null;
        return Number(snapshot.package_platforms[selectedPackage]?.[platform] || 0);
      }
      return Number(snapshot.packages?.[selectedPackage] || 0);
    }
    if (platform !== "all") return Number(snapshot.platforms?.[platform] || 0);
    return Number(snapshot.total || 0);
  }

  function trendDailyRows(selectedPackage, platform) {
    const history = (state.history || [])
      .map((snapshot) => ({date: snapshot.date, total: trendSnapshotValue(snapshot, selectedPackage, platform)}))
      .filter((snapshot) => snapshot.total !== null);
    const rows = [];
    for (let index = 1; index < history.length; index += 1) {
      const previous = history[index - 1];
      const current = history[index];
      const elapsedDays = Math.round((Date.parse(current.date) - Date.parse(previous.date)) / DAY_MS);
      if (elapsedDays <= 0) continue;
      const increase = Math.max(0, current.total - previous.total);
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

  function periodLabel(period) {
    return period === "day" ? "daily" : period === "week" ? "weekly" : period === "month" ? "monthly" : "quarterly";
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

  function emptyTrendHtml(period, subject) {
    const started = state.history?.[0]?.date || "today";
    const need = "snapshots from two consecutive days";
    const forSubject = subject ? ` for <strong>${escapeHtml(subject)}</strong>` : "";
    return `<div class="empty-state"><svg><use href="#octicon-calendar"/></svg><div>Download snapshots${forSubject} started on <strong>${escapeHtml(started)}</strong>. A ${escapeHtml(period)} trend needs ${need}.</div></div>`;
  }

  function trendChartHtml(rows, period, ariaLabel, subject) {
    if (!rows.some((row) => row.value !== null)) return emptyTrendHtml(period, subject);
    const width = 640;
    const height = 200;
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
    const gradientId = `trend-gradient-${++trendChartSequence}`;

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
      const anchor = index === 0 ? "start" : index === rows.length - 1 ? "end" : "middle";
      return `<text class="trend-label" x="${point.x.toFixed(1)}" y="${height - 6}" text-anchor="${anchor}">${escapeHtml(periodAxisLabel(point.date, period))}</text>`;
    });
    // A single point has no line, so it always needs a dot.
    const dots = segments
      .filter((segment) => points.length <= 60 || segment.length === 1)
      .flat()
      .map(
        (point) =>
          `<circle class="trend-point" cx="${point.x.toFixed(1)}" cy="${point.y.toFixed(1)}" r="3"><title>${escapeHtml(periodTitle(point.date, period))}: +${fmt(point.value)} downloads</title></circle>`
      )
      .join("");
    return `<div class="trend-wrap">
      <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(ariaLabel)}">
        <defs>
          <linearGradient id="${gradientId}" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--bgColor-accent-emphasis)" stop-opacity="0.22"></stop>
            <stop offset="100%" stop-color="var(--bgColor-accent-emphasis)" stop-opacity="0"></stop>
          </linearGradient>
        </defs>
        ${gridLines.join("")}
        <path class="trend-area" d="${areaPath}" fill="url(#${gradientId})" style="opacity:1"></path>
        <path class="trend-line" d="${linePath}"></path>
        ${dots}
        ${xLabels.join("")}
      </svg>
    </div>`;
  }

  function renderTrend() {
    const section = $("trend-section");
    const subtitle = $("trend-subtitle");
    renderPeriodTabs($("trend-periods"));
    const label =
      [state.selectedPackage, state.platform !== "all" && platformLabel(state.platform)].filter(Boolean).join(" · ") ||
      "All packages";
    if (state.selectedPackage && state.platform !== "all") {
      const pkg = state.data.packages.find((item) => item.name === state.selectedPackage);
      if (pkg && metricsForPackage(pkg, state.platform).releasesCount === 0) {
        subtitle.textContent = `${pkg.name} · no ${platformLabel(state.platform)} releases`;
        section.innerHTML = `<div class="empty-state"><svg><use href="#octicon-package"/></svg><div>No <strong>${escapeHtml(platformLabel(state.platform))}</strong> releases for <strong>${escapeHtml(pkg.name)}</strong>.</div></div>`;
        return;
      }
    }
    const rows = aggregateTrendRows(trendDailyRows(state.selectedPackage, state.platform), state.period);
    const gapNote = rows.some((row) => row.value === null) ? " · gaps mark missing snapshots" : "";
    subtitle.textContent = `${label} · ${periodLabel(state.period)} downloads${gapNote}`;
    section.innerHTML = trendChartHtml(rows, state.period, `${label} download trend by ${state.period}`, label);
  }

  function renderDetailTrend() {
    const content = $("detail-trend-body");
    const meta = $("detail-trend-meta");
    const pkg = state.data?.packages.find((item) => item.name === state.selectedPackage);
    if (!content || !pkg) return;
    const tabs = document.querySelector('[data-period-tabs="detail"]');
    renderPeriodTabs(tabs);
    if (meta) meta.textContent = `${periodLabel(state.period)} downloads · ${platformLabel(state.platform)}`;
    const metric = metricsForPackage(pkg, state.platform);
    if (state.platform !== "all" && metric.releasesCount === 0) {
      content.innerHTML = `<div class="empty-state"><svg><use href="#octicon-package"/></svg><div>No <strong>${escapeHtml(platformLabel(state.platform))}</strong> releases for <strong>${escapeHtml(pkg.name)}</strong>.</div></div>`;
      return;
    }
    const subject = state.platform === "all" ? pkg.name : `${pkg.name} · ${platformLabel(state.platform)}`;
    const rows = aggregateTrendRows(trendDailyRows(pkg.name, state.platform), state.period);
    content.innerHTML = trendChartHtml(rows, state.period, `${subject} download trend by ${state.period}`, subject);
  }

  function renderTable() {
    const query = state.search.trim().toLowerCase();
    const list = packageMetricsList().filter((metric) => metric.name.toLowerCase().includes(query));
    if (state.sort === "priority") {
      list.sort(
        (a, b) =>
          priorityRank(a.name) - priorityRank(b.name) ||
          b.downloads - a.downloads ||
          a.name.localeCompare(b.name)
      );
    } else if (state.sort === "name") {
      list.sort((a, b) => a.name.localeCompare(b.name));
    } else if (state.sort === "latest") {
      list.sort((a, b) => (b.latestDate || "").localeCompare(a.latestDate || "") || b.downloads - a.downloads);
    } else {
      list.sort((a, b) => b.downloads - a.downloads || a.name.localeCompare(b.name));
    }
    const allTotals = totalForMetrics(packageMetricsList());
    const label = platformLabel(state.platform);
    $("package-count").textContent = `${list.length} package${list.length === 1 ? "" : "s"} · ${label}`;
    if (!list.length) {
      $("package-rows").innerHTML = `<tr><td colspan="6"><div class="empty-state" style="margin:12px;"><svg><use href="#octicon-search"/></svg><div>No packages match “${escapeHtml(state.search)}”.</div></div></td></tr>`;
      return;
    }
    $("package-rows").innerHTML = list
      .map((metric, index) => {
        const pkg = metric.pkg;
        const platformKeys = platformOrder(Object.keys(metric.platforms)).filter(
          (platform) => metric.platforms[platform].downloads > 0 || metric.platforms[platform].releases > 0
        );
        const badges = platformKeys
          .map(
            (platform) =>
              `<span class="platform-badge" data-platform="${escapeHtml(platform)}"><span class="platform-dot"></span>${escapeHtml(platformLabel(platform))}</span>`
          )
          .join("");
        const indexed = pkg.indexed_in && pkg.indexed_in.length > 0;
        const selected = state.selectedPackage === metric.name ? " selected" : "";
        return `<tr data-package="${escapeHtml(metric.name)}" class="package-row${selected}">
          <td><div class="pkg-cell"><span class="pkg-rank">${index + 1}</span><a class="pkg-link pkg-name" data-package="${escapeHtml(metric.name)}" href="#${encodeURIComponent(metric.name)}">${escapeHtml(metric.name)}</a></div></td>
          <td class="num">${fmt(metric.downloads)}</td>
          <td class="num">${pct(metric.downloads, allTotals.downloads)}</td>
          <td>${escapeHtml(metric.latestDate || "—")}</td>
          <td><div class="badge-row">${badges || "—"}</div></td>
          <td>${indexed ? '<span class="status-badge status-indexed">Indexed</span>' : '<span class="status-badge status-unindexed">Not indexed</span>'}</td>
        </tr>`;
      })
      .join("");
  }

  function indexLinksFor(pkg) {
    const roots = pkg.indexed_in || [];
    const link = (root, label) => ({
      label,
      url: root === "tokenspeed-engine" ? "https://lightseek.org/whl/tokenspeed-engine/" : `https://lightseek.org/whl/${root}/${pkg.name}/`,
    });
    const match =
      state.platform === "all"
        ? roots[0]
        : roots.find((root) => root === state.platform) || roots.find((root) => root.endsWith(`/${state.platform}`));
    // Without an index for this platform, name each alternative instead of implying a match.
    return match ? [link(match, "View index")] : roots.map((root) => link(root, `View ${root} index`));
  }

  function renderDetail() {
    const container = $("package-detail");
    const pkg = state.data.packages.find((item) => item.name === state.selectedPackage);
    if (!pkg) {
      container.innerHTML = `<div class="blankslate">Select a package to see its details.</div>`;
      return;
    }
    const full = metricsForPackage(pkg, "all");
    const metric = metricsForPackage(pkg, state.platform);
    const indexed = pkg.indexed_in && pkg.indexed_in.length > 0;
    const platformEntries = platformOrder(Object.keys(full.platforms))
      .map((platform) => [platform, full.platforms[platform]])
      .sort((a, b) => b[1].downloads - a[1].downloads);
    const maxPlatform = Math.max(...platformEntries.map(([, values]) => values.downloads), 1);
    const platformBars = platformEntries
      .map(([platform, values]) => {
        const width = Math.max(2, (values.downloads / maxPlatform) * 100);
        return `<button type="button" class="mini-bar-row" data-detail-platform="${escapeHtml(platform)}" title="Filter by ${escapeHtml(platformLabel(platform))}">
          <span>${escapeHtml(platformLabel(platform))}</span>
          <span class="mini-bar-track"><span class="mini-bar-fill" data-platform="${escapeHtml(platform)}" style="width:${width.toFixed(1)}%"></span></span>
          <span class="mini-bar-value">${fmt(values.downloads)} · ${pct(values.downloads, full.downloads)}</span>
        </button>`;
      })
      .join("");

    const maxAge = Math.max(...Object.values(metric.age), 1);
    const ageBars = AGE_LABELS.map(([key, title, shortLabel]) => {
      const value = metric.age[key];
      const width = value > 0 ? Math.max(2, (value / maxAge) * 100) : 0;
      return `<div class="mini-bar-row static" title="${escapeHtml(title)}: ${fmt(value)} downloads">
        <span>${escapeHtml(shortLabel)}</span>
        <span class="mini-bar-track"><span class="mini-bar-fill" style="width:${width.toFixed(1)}%;background:var(--bgColor-accent-emphasis)"></span></span>
        <span class="mini-bar-value">${fmt(value)}</span>
      </div>`;
    }).join("");

    const releaseRows = metric.releases
      .slice(0, 150)
      .map(
        (release) => `<tr>
          <td><a class="release-tag" href="${escapeHtml(release.url)}" target="_blank" rel="noopener">${escapeHtml(release.tag)}</a></td>
          <td class="release-date">${escapeHtml(release.date)}</td>
          <td><span class="platform-badge" data-platform="${escapeHtml(release.platform)}"><span class="platform-dot"></span>${escapeHtml(platformLabel(release.platform))}</span></td>
          <td class="num">${fmt(release.downloads)}</td>
          <td class="num">${fmt(release.assets)}</td>
        </tr>`
      )
      .join("");
    const releaseNote =
      metric.releases.length > 150
        ? `<div class="detail-note" style="padding:8px 10px 0;">Showing the latest 150 of ${metric.releasesCount} releases.</div>`
        : "";

    container.innerHTML = `
      <div class="detail-header">
        <div>
          <h2 class="detail-title">${escapeHtml(pkg.name)}</h2>
          <div class="detail-meta">
            ${indexed ? '<span class="status-badge status-indexed">Indexed</span>' : '<span class="status-badge status-unindexed">Not indexed</span>'}
            <span>${metric.releasesCount} release${metric.releasesCount === 1 ? "" : "s"}${state.platform === "all" ? "" : ` · ${escapeHtml(platformLabel(state.platform))}`}</span>
            <span>· latest ${escapeHtml(metric.latestDate || "—")}</span>
            ${pkg.indexed_in?.length ? `<span>· <code>${escapeHtml(pkg.indexed_in.join(", "))}</code></span>` : ""}
          </div>
        </div>
        <div class="detail-actions">
          <button type="button" class="btn btn-sm" data-clear-selection>Clear selection</button>
          ${indexLinksFor(pkg)
            .map((link) => `<a class="btn btn-sm" href="${escapeHtml(link.url)}" target="_blank" rel="noopener"><svg><use href="#octicon-package"/></svg>${escapeHtml(link.label)}</a>`)
            .join("")}
          <a class="btn btn-sm" href="https://github.com/lightseekorg/whl/releases" target="_blank" rel="noopener"><svg><use href="#octicon-mark-github"/></svg>All releases</a>
        </div>
      </div>
      <div class="detail-body">
        <div class="kpi-row">
          <div class="kpi"><span>Downloads${state.platform === "all" ? "" : ` · ${escapeHtml(platformLabel(state.platform))}`}</span><strong>${fmt(metric.downloads)}</strong></div>
          <div class="kpi"><span>Releases</span><strong>${fmt(metric.releasesCount)}</strong></div>
          <div class="kpi"><span>Wheel assets</span><strong>${fmt(metric.assets)}</strong></div>
          <div class="kpi"><span>Latest release</span><strong>${escapeHtml(metric.latestDate || "—")}</strong></div>
        </div>
        <section class="detail-trend" aria-labelledby="detail-trend-title">
          <div class="detail-trend-head">
            <h3 class="subpanel-title" id="detail-trend-title">Download trend <span class="detail-trend-meta" id="detail-trend-meta"></span></h3>
            <div class="segmented period-tabs" data-period-tabs="detail" role="group" aria-label="Package download trend period"></div>
          </div>
          <div id="detail-trend-body"></div>
        </section>
        <div class="detail-grid">
          <div>
            <h3 class="subpanel-title">Downloads by platform (all time)</h3>
            <div class="mini-bars">${platformBars || '<div class="empty-state">No platform data.</div>'}</div>
            <h3 class="subpanel-title" style="margin-top:20px;">Release age attribution</h3>
            <div class="mini-bars">${ageBars}</div>
          </div>
          <div>
            <h3 class="subpanel-title">Releases${state.platform === "all" ? "" : ` · ${escapeHtml(platformLabel(state.platform))}`}</h3>
            <div class="release-table-wrap">
              <table class="release-table">
                <thead><tr><th>Release</th><th>Date</th><th>Platform</th><th class="num">Downloads</th><th class="num">Assets</th></tr></thead>
                <tbody>${releaseRows || `<tr><td colspan="5">No releases for this platform.</td></tr>`}</tbody>
              </table>
            </div>
            ${releaseNote}
          </div>
        </div>
        <div class="detail-note">Cumulative GitHub Release asset downloads for <strong>${escapeHtml(pkg.name)}</strong>. Click a platform bar to filter the whole dashboard.</div>
      </div>
    `;
    container.querySelectorAll("[data-detail-platform]").forEach((button) => {
      button.addEventListener("click", () => setPlatform(button.dataset.detailPlatform));
    });
    container.querySelector("[data-clear-selection]")?.addEventListener("click", clearSelection);
    renderDetailTrend();
  }

  function renderAll() {
    renderPlatformFilter();
    renderSummary();
    renderTopPackages();
    renderPlatformDonut();
    renderAgeChart();
    renderTrend();
    renderTable();
    renderDetail();
  }

  function selectPackage(name, { scroll = false, updateHash = true } = {}) {
    if (!state.data.packages.some((pkg) => pkg.name === name)) return;
    state.selectedPackage = name;
    if (updateHash && location.hash !== `#${encodeURIComponent(name)}`) {
      history.replaceState(null, "", `#${encodeURIComponent(name)}`);
    }
    renderSelection();
    if (scroll) scrollToDetail();
  }

  function renderSelection() {
    keepFocus(() => {
      renderTopPackages();
      renderTable();
      renderDetail();
      renderTrend();
    });
  }

  function clearSelection() {
    state.selectedPackage = null;
    history.replaceState(null, "", location.pathname + location.search);
    renderSelection();
    $("package-detail").focus({ preventScroll: true });
  }

  function setPeriod(period) {
    if (!PERIODS.some(([id]) => id === period) || state.period === period) return;
    state.period = period;
    renderTrend();
    renderDetailTrend();
  }

  function scrollToDetail() {
    $("package-detail").scrollIntoView({ behavior: "smooth", block: "start" });
  }

  function bindStaticEvents() {
    $("package-search").addEventListener("input", (event) => {
      state.search = event.target.value;
      renderTable();
    });
    $("package-sort").addEventListener("change", (event) => {
      state.sort = event.target.value;
      renderTable();
    });
    $("package-rows").addEventListener("click", (event) => {
      const row = event.target.closest("tr[data-package]");
      if (!row) return;
      if (event.target.closest("a")) {
        // Let modified clicks open a new tab; handle the rest here because re-selecting the same hash fires no event.
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
      }
      selectPackage(row.dataset.package, { scroll: true });
    });
    $("trend-periods")?.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-period]");
      if (button) setPeriod(button.dataset.period);
    });
    $("package-detail")?.addEventListener("click", (event) => {
      const button = event.target.closest("button[data-period]");
      if (button) setPeriod(button.dataset.period);
    });
    window.addEventListener("hashchange", () => {
      const name = decodeURIComponent(location.hash.slice(1));
      if (name && state.data?.packages.some((pkg) => pkg.name === name)) {
        selectPackage(name, { scroll: true, updateHash: false });
      }
    });
  }

  async function load() {
    try {
      const [latestResponse, historyResponse] = await Promise.all([
        fetch("data/latest.json", { cache: "no-store" }),
        fetch("data/history.json", { cache: "no-store" }),
      ]);
      if (!latestResponse.ok) throw new Error(`HTTP ${latestResponse.status} loading latest.json`);
      state.data = await latestResponse.json();
      state.history = historyResponse.ok ? await historyResponse.json() : [];
      if (!Array.isArray(state.history)) state.history = [];
      const hashName = decodeURIComponent(location.hash.slice(1));
      state.selectedPackage = state.data.packages.find((pkg) => pkg.name === hashName)?.name || null;
      bindStaticEvents();
      buildPlatformFilter();
      renderAll();
      if (state.selectedPackage) scrollToDetail();
    } catch (error) {
      const box = $("load-error");
      box.hidden = false;
      box.textContent = `Unable to load statistics data: ${error.message}`;
      $("updated-at").textContent = "Unavailable";
    }
  }

  initTheme();
  load();
})();

"use strict";

const DAY = 86400000;
const shortDate = new Intl.DateTimeFormat("en-US", {month: "short", day: "numeric", timeZone: "UTC"});
const fullDate = new Intl.DateTimeFormat("en-US", {dateStyle: "medium", timeZone: "UTC"});
const compact = new Intl.NumberFormat("en-US", {notation: "compact", maximumFractionDigits: 1});
const format = (count) => count.toLocaleString("en-US");
const buttons = [...document.querySelectorAll(".periods button")];
const charts = document.getElementById("charts");
const statusLine = document.getElementById("status");

function draw(chart, id, first, values) {
  const left = 40, top = 12, bottom = 150;
  const width = chart.clientWidth - left - 8;
  const last = values.length - 1;
  const date = (i) => first + i * DAY;
  const x = (i) => left + width * (last ? i / last : 0.5);
  const target = Math.max(1, Math.max(...values) / 4);
  const unit = 10 ** Math.floor(Math.log10(target));
  const step = Math.ceil(target / unit) * unit;
  const y = (count) => bottom - (bottom - top) * count / (4 * step);
  let svg = `<defs><linearGradient id="${id}" x2="0" y2="1">
    <stop stop-color="var(--color)" stop-opacity=".18"/>
    <stop offset="1" stop-color="var(--color)" stop-opacity=".02"/>
  </linearGradient></defs>`;
  for (let i = 0; i <= 4; i++) {
    const pos = y(step * i);
    svg += `<line class="trend-grid" x1="${left}" x2="${left + width}" y1="${pos}" y2="${pos}"/>
      <text class="trend-label" text-anchor="end" x="${left - 8}" y="${pos + 4}">${compact.format(step * i)}</text>`;
  }
  const ticks = Math.min(last, Math.max(1, Math.floor(width / 80)));
  for (let i = 0; i <= ticks; i++) {
    const index = ticks ? Math.round(i * last / ticks) : 0;
    const anchor = !ticks ? "middle" : i === 0 ? "start" : i === ticks ? "end" : "middle";
    svg += `<text class="trend-label" text-anchor="${anchor}" x="${x(index)}" y="174">${shortDate.format(date(index))}</text>`;
  }

  // Break the line at missing days. A reported zero is still a data point.
  let line = "", start = 0;
  values.forEach((count, i) => {
    if (count === null) return;
    if (!line) start = i;
    line += `${line ? "L" : "M"}${x(i)},${y(count)}`;
    const segmentEnd = values[i + 1] == null;
    if (segmentEnd) {
      svg += `<path fill="url(#${id})" d="${line}V${bottom}H${x(start)}Z"/>
        <path class="trend-line" d="${line}"/>`;
      line = "";
    }
    if (last < 7 || i === last || (i === start && segmentEnd)) {
      svg += `<circle cx="${x(i)}" cy="${y(count)}" r="4.5"/>`;
    }
  });
  chart.innerHTML = `<svg aria-hidden="true">${svg}
    <g visibility="hidden"><line class="guide" y1="${top}" y2="${bottom}"/><circle r="5"/></g>
    </svg><div class="readout" hidden></div>`;
  const guide = chart.querySelector("g");
  const point = guide.querySelector("circle");
  const tip = chart.querySelector(".readout");
  let index = last;
  chart.setAttribute("aria-valuemax", last);
  function show(i) {
    index = Math.min(last, Math.max(0, i));
    const count = values[index];
    const label = count === null ? "No data" : `${format(count)} downloads`;
    const day = fullDate.format(date(index));
    chart.setAttribute("aria-valuenow", index);
    chart.setAttribute("aria-valuetext", `${day}, ${label}`);
    const pos = x(index);
    guide.setAttribute("visibility", "visible");
    guide.setAttribute("transform", `translate(${pos},0)`);
    point.setAttribute("visibility", count === null ? "hidden" : "inherit");
    point.setAttribute("cy", y(count));
    tip.innerHTML = `${day}<strong>${label}</strong>`;
    tip.hidden = false;
    const room = chart.clientWidth - tip.offsetWidth;
    const offset = pos + 10 <= room ? pos + 10 : pos - tip.offsetWidth - 10;
    tip.style.left = `${Math.max(0, offset)}px`;
  }
  function hide() {
    guide.setAttribute("visibility", "hidden");
    tip.hidden = true;
  }
  chart.onpointerdown = chart.onpointermove = (event) => {
    const offset = event.clientX - chart.getBoundingClientRect().left - left;
    show(Math.round(offset / width * last));
  };
  chart.onpointerleave = (event) => {
    if (event.pointerType !== "touch") hide();
  };
  chart.onfocus = () => show(index);
  chart.onblur = hide;
  chart.onkeydown = (event) => {
    const keys = {ArrowLeft: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, ArrowDown: index - 1, Home: 0, End: last};
    if (event.key === "Escape") hide();
    if (Object.hasOwn(keys, event.key)) {
      event.preventDefault();
      show(keys[event.key]);
    }
  };
  show(last);
  hide();
}

function dateRange(first, end) {
  const from = new Date(first).getUTCFullYear() === new Date(end).getUTCFullYear() ? shortDate : fullDate;
  return first === end ? fullDate.format(end) : `${from.format(first)} – ${fullDate.format(end)}`;
}

let clearSelection;
document.addEventListener("pointerdown", () => clearSelection?.());

function drawPie(name, data) {
  const card = document.createElement("section");
  card.className = "panel";
  card.innerHTML = `<h2 class="key"></h2><p class="total"><strong></strong><span></span></p>`;
  card.querySelector("h2").textContent = name;
  if (!data) {
    card.querySelector(".total").textContent = "No version data for this period.";
    return card;
  }
  const rows = Object.entries(data.versions).sort((a, b) => b[1] - a[1]);
  const total = rows.reduce((sum, [, count]) => sum + count, 0);
  const badge = document.createElement("span");
  badge.textContent = rows.length === 1 ? "1 version" : `${rows.length} versions`;
  card.querySelector("h2").append(badge);
  card.querySelector("strong").textContent = format(total);
  card.querySelector(".total span").textContent = dateRange(Date.parse(data.first), Date.parse(data.last));
  const body = document.createElement("div");
  body.className = "pie-body";
  body.innerHTML = `<div class="pie">
    <svg viewBox="-101 -101 202 202" aria-hidden="true"></svg>
    <div class="readout" hidden><span></span><strong></strong></div>
    </div><div class="version-list"></div>`;
  card.append(body);
  const pie = body.querySelector("svg");
  const list = body.querySelector(".version-list");
  const tip = body.querySelector(".readout");
  const colors = ["#3269f5", "#12ac9c", "#8760dd", "#f3a332", "#ea6486", "#53afd9", "#496488"];
  const point = n => {
    const angle = n / total * Math.PI * 2;
    return `${100 * Math.sin(angle)},${-100 * Math.cos(angle)}`;
  };
  let offset = 0;
  rows.forEach(([version, count], i) => {
    const color = colors[i] || `hsl(${i * 137.5} 57% 57%)`;
    const share = count / total * 100;
    const percent = share < 0.01 ? "<0.01%" : `${share.toFixed(2)}%`;
    const slice = document.createElementNS(pie.namespaceURI, rows.length === 1 ? "circle" : "path");
    if (rows.length === 1) slice.setAttribute("r", 100);
    else slice.setAttribute("d", `M0,0 L${point(offset)} A100,100 0 ${share > 50 ? 1 : 0} 1 ${point(offset + count)} Z`);
    slice.setAttribute("fill", color);
    pie.append(slice);
    offset += count;

    // The list keeps every release reachable, including subpixel slices.
    const button = document.createElement("button");
    button.style.setProperty("--swatch", color);
    for (const text of [version, format(count), percent]) {
      const field = document.createElement("span");
      field.textContent = text;
      button.append(field);
    }
    list.append(button);
    function show() {
      clearSelection?.();
      clearSelection = clear;
      slice.classList.add("active");
      button.classList.add("active");
      tip.querySelector("span").textContent = version;
      tip.querySelector("strong").textContent = `${format(count)} downloads · ${percent}`;
      tip.hidden = false;
    }
    function clear() {
      slice.classList.remove("active");
      button.classList.remove("active");
      tip.hidden = true;
      clearSelection = null;
    }
    slice.onpointerenter = slice.onclick = show;
    button.onpointerenter = button.onfocus = button.onclick = show;
    button.onblur = clear;
  });
  body.onpointerleave = event => {
    if (event.pointerType !== "touch") clearSelection?.();
  };
  body.onkeydown = event => {
    if (event.key === "Escape") clearSelection?.();
  };
  return card;
}

function setup(data) {
  const pies = document.getElementById("pies");
  let versions, shownRange;
  const cards = Object.entries(data).map(([name, days], index) => {
    const card = document.createElement("section");
    card.className = "panel";
    card.innerHTML = `<h2><a class="key" href="https://pypistats.org/packages/${name}">${name}</a></h2>
      <p class="total"><strong></strong><span></span></p>
      <div class="chart" role="slider" tabindex="0" aria-label="${name} daily downloads" aria-valuemin="0"></div>`;
    charts.append(card);
    const counts = new Map(Object.entries(days).map(([day, count]) => [Date.parse(day), count]));
    return {card, counts, id: "fill-" + index};
  });
  const latest = Math.max(...cards.map(({counts}) => Math.max(...counts.keys())));

  function render() {
    const requested = new URLSearchParams(location.search).get("range");
    const range = buttons.find(button => button.value === requested)?.value || "30d";
    for (const button of buttons) button.setAttribute("aria-pressed", button.value === range);
    if (versions && shownRange !== range) {
      clearSelection?.();
      pies.replaceChildren(...Object.keys(data).map(name => drawPie(name, versions[name]?.[range])));
      shownRange = range;
    }
    const cutoff = range === "all" ? 0 : latest - (parseInt(range, 10) - 1) * DAY;
    for (const {card, counts, id} of cards) {
      const dates = [...counts.keys()].filter(day => day >= cutoff);
      const chart = card.querySelector(".chart");
      if (!dates.length) {
        card.querySelector("strong").textContent = "No data";
        card.querySelector("span").textContent = "";
        chart.hidden = true;
        continue;
      }
      chart.hidden = false;
      const first = dates[0], end = dates.at(-1);
      const values = [];
      for (let day = first; day <= end; day += DAY) {
        values.push(counts.get(day) ?? null);
      }
      card.querySelector("strong").textContent = format(values.reduce((sum, n) => sum + (n ?? 0), 0));
      card.querySelector("span").textContent = dateRange(first, end);
      draw(chart, id, first, values);
    }
  }
  for (const button of buttons) {
    button.onclick = () => {
      if (button.getAttribute("aria-pressed") === "true") return;
      const url = new URL(location.href);
      url.searchParams.set("range", button.value);
      history.pushState(null, "", url);
      render();
    };
  }
  window.addEventListener("popstate", render);
  new ResizeObserver(render).observe(charts);
  statusLine.hidden = true;
  load("pypi-versions").then(result => {
    versions = result;
    render();
  }).catch(() => { pies.textContent = "Unable to load version downloads."; });
}

async function load(name) {
  const response = await fetch(`../data/${name}.json`, {cache: "no-store"});
  if (!response.ok) throw new Error(response.status);
  return response.json();
}

load("pypi")
  .then(setup)
  .catch(() => { statusLine.textContent = "Unable to load daily downloads. Please refresh the page."; });

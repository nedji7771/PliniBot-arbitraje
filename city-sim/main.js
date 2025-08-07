"use strict";

// ===== Constants and Types =====
const TILE = Object.freeze({
  EMPTY: 0,
  ROAD: 1,
  RESIDENTIAL: 2,
  COMMERCIAL: 3,
  INDUSTRIAL: 4,
  PARK: 5,
  POWER: 6,
  WATER: 7,
});

const TILE_COLORS = {
  [TILE.EMPTY]: "#242b5a",
  [TILE.ROAD]: "#c0c9d6",
  [TILE.RESIDENTIAL]: "#4caf50",
  [TILE.COMMERCIAL]: "#0091ea",
  [TILE.INDUSTRIAL]: "#ff9800",
  [TILE.PARK]: "#8bc34a",
  [TILE.POWER]: "#e53935",
  [TILE.WATER]: "#00bcd4",
};

const TILE_COST = {
  [TILE.ROAD]: 5,
  [TILE.RESIDENTIAL]: 50,
  [TILE.COMMERCIAL]: 60,
  [TILE.INDUSTRIAL]: 60,
  [TILE.PARK]: 20,
  [TILE.POWER]: 200,
  [TILE.WATER]: 150,
};

const ZONE_CAPACITY = {
  [TILE.RESIDENTIAL]: { population: 12 },
  [TILE.COMMERCIAL]: { jobs: 8 },
  [TILE.INDUSTRIAL]: { jobs: 12 },
};

const UTILITY_SUPPLY = {
  [TILE.POWER]: { power: 120 },
  [TILE.WATER]: { water: 120 },
};

const EXPENSES_PER_TICK = {
  base: 30,
  perRoad: 0.2,
  perPop: 0.02,
};

const TAX_PER_CAPITA_PER_TICK = 0.2; // multiplied by tax rate
const TAX_PER_JOB_PER_TICK = 0.3;     // multiplied by tax rate

const GRID_SIZE = 32;
const TILE_SIZE = 24; // pixels
const CANVAS_SIZE = GRID_SIZE * TILE_SIZE;
const MAX_HISTORY = 240; // for charts

// ===== Utilities =====
function clamp(value, min, max) { return Math.max(min, Math.min(max, value)); }
function lerp(a, b, t) { return a + (b - a) * t; }
function formatMoney(v) {
  const sign = v < 0 ? "-" : "";
  return `${sign}$${Math.abs(v).toFixed(0)}`;
}

// Deep clone for simple objects
function deepClone(obj) { return JSON.parse(JSON.stringify(obj)); }

// ===== Model =====
class CityState {
  constructor() {
    this.grid = new Array(GRID_SIZE * GRID_SIZE).fill(TILE.EMPTY);
    this.budget = 1500;
    this.taxRate = 0.10; // 10%
    this.population = 0;
    this.jobs = 0;
    this.employed = 0;
    this.happiness = 0.5; // 0..1
    this.pollution = 0; // 0..100 arbitrary
    this.traffic = 0; // 0..1 congest
    this.powerSupply = 0;
    this.waterSupply = 0;

    this.tick = 0;
    this.history = {
      population: [],
      budget: [],
      happiness: [],
      unemployment: [],
      pollution: [],
      traffic: [],
    };
  }

  index(x, y) { return y * GRID_SIZE + x; }
  get(x, y) { return this.grid[this.index(x, y)]; }
  set(x, y, v) { this.grid[this.index(x, y)] = v; }

  countTiles(tileType) {
    let count = 0;
    for (const t of this.grid) if (t === tileType) count++;
    return count;
  }

  summarizeCapacities() {
    let populationCap = 0, jobsCap = 0, power = 0, water = 0, roads = 0, industrial = 0;
    for (const t of this.grid) {
      if (t === TILE.RESIDENTIAL) populationCap += ZONE_CAPACITY[t].population;
      if (t === TILE.COMMERCIAL || t === TILE.INDUSTRIAL) jobsCap += (ZONE_CAPACITY[t]?.jobs || 0);
      if (t === TILE.POWER) power += UTILITY_SUPPLY[t].power;
      if (t === TILE.WATER) water += UTILITY_SUPPLY[t].water;
      if (t === TILE.ROAD) roads += 1;
      if (t === TILE.INDUSTRIAL) industrial += 1;
    }
    return { populationCap, jobsCap, power, water, roads, industrial };
  }
}

// ===== Simulation Engine =====
class SimulationEngine {
  constructor(city) {
    this.city = city;
    this.speed = 1; // multiplier
    this.running = false;
    this.intervalId = null;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.intervalId = setInterval(() => this.step(), 500 / this.speed);
  }

  pause() {
    this.running = false;
    if (this.intervalId) clearInterval(this.intervalId);
    this.intervalId = null;
  }

  setSpeed(mult) {
    this.speed = mult;
    if (this.running) {
      this.pause();
      this.start();
    }
  }

  step() {
    this.city.tick++;
    const { populationCap, jobsCap, power, water, roads, industrial } = this.city.summarizeCapacities();

    // Utilities
    const powerNeeded = this.city.population * 0.6 + jobsCap * 0.2;
    const waterNeeded = this.city.population * 0.5 + jobsCap * 0.1;
    const powerRatio = power > 0 ? clamp(power / Math.max(1, powerNeeded), 0, 1) : 0;
    const waterRatio = water > 0 ? clamp(water / Math.max(1, waterNeeded), 0, 1) : 0;
    this.city.powerSupply = power;
    this.city.waterSupply = water;

    // Population dynamics
    const housingAvailable = Math.max(0, populationCap - this.city.population);
    const jobsAvailable = Math.max(0, jobsCap - this.city.employed);

    // Access proxy: assume connectivity grows with roads and decreases with grid size
    const connectivity = clamp(roads / (GRID_SIZE * 2), 0, 1); // rough

    // Happiness influences growth; parks improve, industry harms, utilities shortages harm
    const parks = this.city.countTiles(TILE.PARK);
    const parkFactor = clamp(parks / 50, 0, 0.25);
    const industryPenalty = clamp(industrial / 100, 0, 0.3);
    const utilityPenalty = (powerRatio < 0.9 ? (0.9 - powerRatio) * 0.5 : 0) + (waterRatio < 0.9 ? (0.9 - waterRatio) * 0.5 : 0);

    const targetHappiness = clamp(0.55 + parkFactor - industryPenalty - utilityPenalty, 0.05, 0.95);
    this.city.happiness = lerp(this.city.happiness, targetHappiness, 0.1);

    const growthBase = this.city.happiness - 0.5; // -0.5..+0.5
    const growthRate = clamp(0.01 + growthBase * 0.05 + connectivity * 0.02, -0.02, 0.05); // per tick

    let popDelta = Math.round(housingAvailable * growthRate);
    if (powerRatio < 0.6 || waterRatio < 0.6) popDelta = Math.min(popDelta, -Math.ceil(this.city.population * 0.01));
    this.city.population = clamp(this.city.population + popDelta, 0, populationCap);

    // Employment dynamics
    const laborForce = Math.round(this.city.population * 0.6); // portion employable
    const maxEmployment = Math.min(laborForce, jobsCap);
    const employmentChange = Math.round((maxEmployment - this.city.employed) * 0.2);
    this.city.employed = clamp(this.city.employed + employmentChange, 0, maxEmployment);

    const unemploymentRate = laborForce === 0 ? 0 : clamp(1 - this.city.employed / laborForce, 0, 1);

    // Budget
    const income = this.city.taxRate * (this.city.population * TAX_PER_CAPITA_PER_TICK + this.city.employed * TAX_PER_JOB_PER_TICK);
    const maintenance = EXPENSES_PER_TICK.base + roads * EXPENSES_PER_TICK.perRoad + this.city.population * EXPENSES_PER_TICK.perPop;
    const net = income - maintenance;
    this.city.budget += net;

    // Pollution and traffic (simplified)
    const industrialActivity = this.city.countTiles(TILE.INDUSTRIAL) * 0.3;
    const trafficLoad = clamp((this.city.population + this.city.employed) / Math.max(1, roads * 12), 0, 2);
    this.city.traffic = clamp(trafficLoad / 2, 0, 1);
    this.city.pollution = clamp(
      lerp(this.city.pollution, industrialActivity + this.city.traffic * 20, 0.05),
      0,
      100
    );

    // Save history
    pushHistory(this.city.history.population, this.city.population);
    pushHistory(this.city.history.budget, this.city.budget);
    pushHistory(this.city.history.happiness, this.city.happiness * 100);
    pushHistory(this.city.history.unemployment, unemploymentRate * 100);
    pushHistory(this.city.history.pollution, this.city.pollution);
    pushHistory(this.city.history.traffic, this.city.traffic * 100);

    UI.updateKpis(this.city, unemploymentRate);
    UI.updateBudget(income, maintenance);
    UI.renderDiagnostics(this.city, { populationCap, jobsCap, power, water, roads });
    Renderer.drawMap(this.city);
    Charts.redrawAll(this.city.history);
  }
}

function pushHistory(arr, value) {
  arr.push(value);
  if (arr.length > MAX_HISTORY) arr.shift();
}

// ===== Renderer =====
const Renderer = {
  init() {
    this.canvas = document.getElementById("map");
    this.ctx = this.canvas.getContext("2d");
    this.hud = document.createElement("div");
    this.hud.className = "hud";
    this.hud.style.display = "none";
    this.canvas.parentElement.appendChild(this.hud);

    this.canvas.addEventListener("mousemove", this.onMouseMove.bind(this));
    this.canvas.addEventListener("mouseleave", () => (this.hud.style.display = "none"));
    this.canvas.addEventListener("mousedown", UI.onCanvasPointer.bind(UI));
    this.canvas.addEventListener("mousemove", (e) => {
      if (e.buttons & 1) UI.onCanvasPointer(e);
    });
  },

  drawMap(city) {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, CANVAS_SIZE, CANVAS_SIZE);
    for (let y = 0; y < GRID_SIZE; y++) {
      for (let x = 0; x < GRID_SIZE; x++) {
        const t = city.get(x, y);
        ctx.fillStyle = TILE_COLORS[t];
        ctx.fillRect(x * TILE_SIZE, y * TILE_SIZE, TILE_SIZE, TILE_SIZE);
      }
    }

    // Grid lines (subtle)
    ctx.strokeStyle = "rgba(255,255,255,0.06)";
    ctx.lineWidth = 1;
    for (let i = 0; i <= GRID_SIZE; i++) {
      ctx.beginPath();
      ctx.moveTo(0, i * TILE_SIZE + 0.5);
      ctx.lineTo(CANVAS_SIZE, i * TILE_SIZE + 0.5);
      ctx.stroke();

      ctx.beginPath();
      ctx.moveTo(i * TILE_SIZE + 0.5, 0);
      ctx.lineTo(i * TILE_SIZE + 0.5, CANVAS_SIZE);
      ctx.stroke();
    }
  },

  onMouseMove(e) {
    const { x, y } = getCanvasGridCoords(this.canvas, e);
    if (x < 0 || y < 0 || x >= GRID_SIZE || y >= GRID_SIZE) {
      this.hud.style.display = "none";
      return;
    }
    const t = city.get(x, y);
    const tileName = tileToName(t);
    this.hud.innerHTML = `(${x},${y}) — ${tileName}`;
    this.hud.style.left = `${e.offsetX + 12}px`;
    this.hud.style.top = `${e.offsetY - 12}px`;
    this.hud.style.display = "block";
  },
};

function tileToName(t) {
  switch (t) {
    case TILE.EMPTY: return "Пусто";
    case TILE.ROAD: return "Дорога";
    case TILE.RESIDENTIAL: return "Жилая";
    case TILE.COMMERCIAL: return "Коммерческая";
    case TILE.INDUSTRIAL: return "Промышленная";
    case TILE.PARK: return "Парк";
    case TILE.POWER: return "Электро";
    case TILE.WATER: return "Вода";
    default: return "?";
  }
}

function getCanvasGridCoords(canvas, event) {
  const rect = canvas.getBoundingClientRect();
  const scaleX = canvas.width / rect.width;
  const scaleY = canvas.height / rect.height;
  const x = Math.floor((event.clientX - rect.left) * scaleX / TILE_SIZE);
  const y = Math.floor((event.clientY - rect.top) * scaleY / TILE_SIZE);
  return { x, y };
}

// ===== UI =====
const UI = {
  init() {
    this.btnPlay = document.getElementById("btn-play");
    this.btnPause = document.getElementById("btn-pause");
    this.speedSelect = document.getElementById("speed-select");
    this.taxRate = document.getElementById("tax-rate");
    this.taxRateValue = document.getElementById("tax-rate-value");

    this.income = document.getElementById("income");
    this.expense = document.getElementById("expense");

    this.kpiPopulation = document.getElementById("kpi-population");
    this.kpiBudget = document.getElementById("kpi-budget");
    this.kpiHappiness = document.getElementById("kpi-happiness");
    this.kpiUnemployment = document.getElementById("kpi-unemployment");
    this.kpiPollution = document.getElementById("kpi-pollution");
    this.kpiTraffic = document.getElementById("kpi-traffic");

    this.toolButtons = Array.from(document.querySelectorAll("[data-tool]"));
    this.brushSize = document.getElementById("brush-size");
    this.diagnostics = document.getElementById("diagnostics");

    this.whatIfTax = document.getElementById("whatif-tax");
    this.whatIfTaxValue = document.getElementById("whatif-tax-value");
    this.whatIfHorizon = document.getElementById("whatif-horizon");
    this.whatIfHorizonValue = document.getElementById("whatif-horizon-value");
    this.btnWhatIf = document.getElementById("btn-whatif");
    this.whatIfSummary = document.getElementById("whatif-summary");

    this.currentTool = "road";
    this.applyToolActiveState();

    this.btnPlay.addEventListener("click", () => engine.start());
    this.btnPause.addEventListener("click", () => engine.pause());
    this.speedSelect.addEventListener("change", () => engine.setSpeed(Number(this.speedSelect.value)));
    this.taxRate.addEventListener("input", () => {
      const v = Number(this.taxRate.value) / 100;
      city.taxRate = v;
      this.taxRateValue.textContent = `${Math.round(v * 100)}%`;
    });

    for (const btn of this.toolButtons) {
      btn.addEventListener("click", () => {
        this.currentTool = btn.dataset.tool;
        this.applyToolActiveState();
      });
    }

    this.brushSize.addEventListener("change", () => {});

    this.whatIfTax.addEventListener("input", () => {
      this.whatIfTaxValue.textContent = `${this.whatIfTax.value}%`;
    });
    this.whatIfHorizon.addEventListener("input", () => {
      this.whatIfHorizonValue.textContent = `${this.whatIfHorizon.value}`;
    });
    this.btnWhatIf.addEventListener("click", () => this.runWhatIf());
  },

  applyToolActiveState() {
    for (const btn of this.toolButtons) {
      btn.classList.toggle("active", btn.dataset.tool === this.currentTool);
    }
  },

  onCanvasPointer(e) {
    const { x, y } = getCanvasGridCoords(Renderer.canvas, e);
    if (x < 0 || y < 0 || x >= GRID_SIZE || y >= GRID_SIZE) return;
    const size = Number(UI.brushSize.value);

    for (let dy = 0; dy < size; dy++) {
      for (let dx = 0; dx < size; dx++) {
        const gx = x + dx, gy = y + dy;
        if (gx >= GRID_SIZE || gy >= GRID_SIZE) continue;

        if (UI.currentTool === "bulldoze") {
          if (city.get(gx, gy) !== TILE.EMPTY) {
            city.set(gx, gy, TILE.EMPTY);
          }
        } else {
          const tileType = toolToTile(UI.currentTool);
          if (!tileType) continue;
          const cost = TILE_COST[tileType] || 0;
          if (city.budget >= cost) {
            city.budget -= cost;
            city.set(gx, gy, tileType);
          }
        }
      }
    }

    Renderer.drawMap(city);
    UI.updateKpis(city, null);
  },

  updateKpis(city, unemploymentRateOrNull) {
    const unemploymentRate = unemploymentRateOrNull == null
      ? (city.population === 0 ? 0 : (1 - (city.employed / Math.max(1, Math.round(city.population * 0.6)))) )
      : unemploymentRateOrNull;

    this.kpiPopulation.textContent = `${city.population}`;
    this.kpiBudget.textContent = formatMoney(city.budget);
    this.kpiHappiness.textContent = `${Math.round(city.happiness * 100)}`;
    this.kpiUnemployment.textContent = `${Math.round(unemploymentRate * 100)}%`;
    this.kpiPollution.textContent = `${Math.round(city.pollution)}`;
    this.kpiTraffic.textContent = `${Math.round(city.traffic * 100)}%`;
  },

  updateBudget(income, maintenance) {
    this.income.textContent = formatMoney(income);
    this.expense.textContent = formatMoney(maintenance);
  },

  renderDiagnostics(city, caps) {
    const parts = [];
    parts.push(`Жильё: ${city.population}/${caps.populationCap}`);
    parts.push(`Рабочие места: ${city.employed}/${caps.jobsCap}`);
    const powerNeed = Math.round(city.population * 0.6 + caps.jobsCap * 0.2);
    const waterNeed = Math.round(city.population * 0.5 + caps.jobsCap * 0.1);
    parts.push(`Электро: ${caps.power}/${powerNeed}`);
    parts.push(`Вода: ${caps.water}/${waterNeed}`);
    parts.push(`Дороги: ${caps.roads}`);

    // Simple bottleneck analysis
    const bottlenecks = [];
    if (city.population >= caps.populationCap) bottlenecks.push("Не хватает жилья");
    if (city.employed >= caps.jobsCap) bottlenecks.push("Не хватает рабочих мест");
    if (caps.power < powerNeed) bottlenecks.push("Дефицит электроэнергии");
    if (caps.water < waterNeed) bottlenecks.push("Дефицит воды");
    if (city.traffic > 0.6) bottlenecks.push("Высокие пробки — добавьте дороги");
    if (city.pollution > 50) bottlenecks.push("Высокое загрязнение — больше парков");

    const html = `
      <div><strong>Сводка</strong></div>
      <div>${parts.join(" · ")}</div>
      <div style="margin-top:6px;"><strong>Узкие места</strong></div>
      <ul style="margin:4px 0 0 16px; padding:0;">${
        bottlenecks.length ? bottlenecks.map(s => `<li>${s}</li>`).join("") : "<li>Критичных проблем нет</li>"
      }</ul>
    `;
    this.diagnostics.innerHTML = html;
  },

  runWhatIf() {
    const horizon = Number(this.whatIfHorizon.value);
    const tax = Number(this.whatIfTax.value) / 100;

    const projection = Projector.project(city, horizon, { taxRate: tax });
    const final = projection.series[projection.series.length - 1];
    this.whatIfSummary.innerHTML = `
      Через ${horizon} тиков при налоге ${Math.round(tax * 100)}%:
      <ul>
        <li>Население: <strong>${final.population}</strong></li>
        <li>Бюджет: <strong>${formatMoney(final.budget)}</strong></li>
        <li>Счастье: <strong>${Math.round(final.happiness * 100)}</strong></li>
        <li>Безработица: <strong>${Math.round(final.unemployment * 100)}%</strong></li>
        <li>Загрязнение: <strong>${Math.round(final.pollution)}</strong></li>
      </ul>
    `;

    Charts.overlayProjection(projection);
  },
};

function toolToTile(tool) {
  switch (tool) {
    case "road": return TILE.ROAD;
    case "residential": return TILE.RESIDENTIAL;
    case "commercial": return TILE.COMMERCIAL;
    case "industrial": return TILE.INDUSTRIAL;
    case "park": return TILE.PARK;
    case "power": return TILE.POWER;
    case "water": return TILE.WATER;
    default: return null;
  }
}

// ===== Charts (sparklines) =====
const Charts = {
  init() {
    this.cfgs = [
      { id: "chart-pop", key: "population", color: "#7aa2ff" },
      { id: "chart-budget", key: "budget", color: "#64d2b6" },
      { id: "chart-happiness", key: "happiness", color: "#ffd166" },
      { id: "chart-unemployment", key: "unemployment", color: "#ff6b6b" },
      { id: "chart-pollution", key: "pollution", color: "#ff9800" },
      { id: "chart-traffic", key: "traffic", color: "#c0c9d6" },
    ];
    for (const c of this.cfgs) {
      c.canvas = document.getElementById(c.id);
      c.ctx = c.canvas.getContext("2d");
      c.overlay = []; // projection series if any
    }
  },

  redrawAll(history) {
    for (const c of this.cfgs) this.redraw(c, history[c.key]);
  },

  redraw(cfg, series) {
    const ctx = cfg.ctx;
    const w = cfg.canvas.width, h = cfg.canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (!series || series.length < 2) return;

    const min = Math.min(...series);
    const max = Math.max(...series);
    const span = Math.max(1e-6, max - min);

    // Axes baseline
    ctx.strokeStyle = "rgba(255,255,255,0.08)";
    ctx.beginPath();
    ctx.moveTo(0, h - 0.5);
    ctx.lineTo(w, h - 0.5);
    ctx.stroke();

    // Series
    ctx.strokeStyle = cfg.color;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    for (let i = 0; i < series.length; i++) {
      const x = (i / (MAX_HISTORY - 1)) * w;
      const y = h - ((series[i] - min) / span) * (h - 2) - 1;
      if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
    }
    ctx.stroke();

    // Overlay projection if present
    if (cfg.overlay && cfg.overlay.length > 1) {
      const ov = cfg.overlay;
      const ovMin = Math.min(min, ...ov);
      const ovMax = Math.max(max, ...ov);
      const ovSpan = Math.max(1e-6, ovMax - ovMin);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = "rgba(255,255,255,0.6)";
      ctx.beginPath();
      for (let i = 0; i < ov.length; i++) {
        const x = (i / (ov.length - 1)) * w;
        const y = h - ((ov[i] - ovMin) / ovSpan) * (h - 2) - 1;
        if (i === 0) ctx.moveTo(x, y); else ctx.lineTo(x, y);
      }
      ctx.stroke();
      ctx.setLineDash([]);
    }
  },

  overlayProjection(projection) {
    const last = projection.series; // array of objects with keys
    const pop = last.map(p => p.population);
    const bud = last.map(p => p.budget);
    const hap = last.map(p => p.happiness * 100);
    const unemp = last.map(p => p.unemployment * 100);
    const pol = last.map(p => p.pollution);
    const traf = last.map(p => p.traffic * 100);

    const map = {
      population: pop,
      budget: bud,
      happiness: hap,
      unemployment: unemp,
      pollution: pol,
      traffic: traf,
    };
    for (const cfg of this.cfgs) {
      cfg.overlay = map[cfg.key] || [];
    }
    this.redrawAll(city.history);

    // Clear overlay after a delay
    clearTimeout(this._overlayTimer);
    this._overlayTimer = setTimeout(() => {
      for (const cfg of this.cfgs) cfg.overlay = [];
      this.redrawAll(city.history);
    }, 8000);
  },
};

// ===== Projector (What-if) =====
const Projector = {
  project(baseCity, horizonTicks, overrides) {
    const simCity = deepClone(baseCity);
    // Convert back to class-like structure minimally
    const cityCopy = Object.assign(new CityState(), simCity);
    if (overrides?.taxRate != null) cityCopy.taxRate = overrides.taxRate;

    const series = [];
    for (let i = 0; i < horizonTicks; i++) {
      // One simplified step without history accumulation to speed up
      const { populationCap, jobsCap, power, water, roads, industrial } = cityCopy.summarizeCapacities();

      const powerNeeded = cityCopy.population * 0.6 + jobsCap * 0.2;
      const waterNeeded = cityCopy.population * 0.5 + jobsCap * 0.1;
      const powerRatio = power > 0 ? clamp(power / Math.max(1, powerNeeded), 0, 1) : 0;
      const waterRatio = water > 0 ? clamp(water / Math.max(1, waterNeeded), 0, 1) : 0;

      const housingAvailable = Math.max(0, populationCap - cityCopy.population);
      const connectivity = clamp(roads / (GRID_SIZE * 2), 0, 1);
      const parks = cityCopy.countTiles(TILE.PARK);
      const parkFactor = clamp(parks / 50, 0, 0.25);
      const industryPenalty = clamp(industrial / 100, 0, 0.3);
      const utilityPenalty = (powerRatio < 0.9 ? (0.9 - powerRatio) * 0.5 : 0) + (waterRatio < 0.9 ? (0.9 - waterRatio) * 0.5 : 0);
      const targetHappiness = clamp(0.55 + parkFactor - industryPenalty - utilityPenalty, 0.05, 0.95);
      cityCopy.happiness = lerp(cityCopy.happiness, targetHappiness, 0.1);
      const growthBase = cityCopy.happiness - 0.5;
      const growthRate = clamp(0.01 + growthBase * 0.05 + connectivity * 0.02, -0.02, 0.05);

      let popDelta = Math.round(housingAvailable * growthRate);
      if (powerRatio < 0.6 || waterRatio < 0.6) popDelta = Math.min(popDelta, -Math.ceil(cityCopy.population * 0.01));
      cityCopy.population = clamp(cityCopy.population + popDelta, 0, populationCap);

      const laborForce = Math.round(cityCopy.population * 0.6);
      const maxEmployment = Math.min(laborForce, jobsCap);
      const employmentChange = Math.round((maxEmployment - cityCopy.employed) * 0.2);
      cityCopy.employed = clamp(cityCopy.employed + employmentChange, 0, maxEmployment);
      const unemploymentRate = laborForce === 0 ? 0 : clamp(1 - cityCopy.employed / laborForce, 0, 1);

      const income = cityCopy.taxRate * (cityCopy.population * TAX_PER_CAPITA_PER_TICK + cityCopy.employed * TAX_PER_JOB_PER_TICK);
      const maintenance = EXPENSES_PER_TICK.base + roads * EXPENSES_PER_TICK.perRoad + cityCopy.population * EXPENSES_PER_TICK.perPop;
      const net = income - maintenance;
      cityCopy.budget += net;

      const industrialActivity = cityCopy.countTiles(TILE.INDUSTRIAL) * 0.3;
      const trafficLoad = clamp((cityCopy.population + cityCopy.employed) / Math.max(1, roads * 12), 0, 2);
      cityCopy.traffic = clamp(trafficLoad / 2, 0, 1);
      cityCopy.pollution = clamp(
        lerp(cityCopy.pollution, industrialActivity + cityCopy.traffic * 20, 0.05),
        0,
        100
      );

      series.push({
        population: cityCopy.population,
        budget: cityCopy.budget,
        happiness: cityCopy.happiness,
        unemployment: unemploymentRate,
        pollution: cityCopy.pollution,
        traffic: cityCopy.traffic,
      });
    }

    return { series };
  },
};

// ===== Bootstrap =====
const city = new CityState();
const engine = new SimulationEngine(city);

window.addEventListener("DOMContentLoaded", () => {
  // Wire sizes
  const canvas = document.getElementById("map");
  canvas.width = CANVAS_SIZE;
  canvas.height = CANVAS_SIZE;

  Renderer.init();
  UI.init();
  Charts.init();

  // Seed: a central road cross
  const mid = Math.floor(GRID_SIZE / 2);
  for (let x = 4; x < GRID_SIZE - 4; x++) city.set(x, mid, TILE.ROAD);
  for (let y = 4; y < GRID_SIZE - 4; y++) city.set(mid, y, TILE.ROAD);
  // Some starter zones
  for (let i = 0; i < 10; i++) {
    city.set(6 + i, mid - 2, TILE.RESIDENTIAL);
    city.set(6 + i, mid + 2, TILE.COMMERCIAL);
  }
  city.set(mid - 6, mid - 6, TILE.POWER);
  city.set(mid + 6, mid + 6, TILE.WATER);

  Renderer.drawMap(city);
  UI.updateKpis(city, 0);
  UI.updateBudget(0, 0);
  UI.renderDiagnostics(city, city.summarizeCapacities());
});
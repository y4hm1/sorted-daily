const CARD_W = 90;
const CARD_H = 160;
const DEFAULT_IMAGE_FILES = [];
const cameraState = {
  x: 0,
  y: 0,
  zoom: 1,
  targetX: 0,
  targetY: 0,
  targetZoom: 1
};

let clusters = [];
let mode = "overview";
let activeClusterId = null;
let activeCardId = null;
let hovered = null;
let followSelection = true;
let isDragging = false;
let dragMoved = false;
let pressStartX = 0;
let pressStartY = 0;
let lastMouseX = 0;
let lastMouseY = 0;
let galleryImages = [];
let imageLoadState = [];
let pendingImageQueue = [];
let currentImageLoads = 0;
const MAX_CONCURRENT_IMAGE_LOADS = 10;
let startupPreloadActive = true;
let startupTotalImages = 0;
let startupSettledImages = 0;
let startupFailedImages = 0;
let startupCriticalTotal = 0;
let startupCriticalSettled = 0;
let startupCriticalPending = new Set();
let startupCriticalIndexes = [];
let startupCriticalReady = false;
let startupStartedAtMs = 0;
let startupExitFade = 0;
let homeEnterFade = 0;
const STARTUP_MIN_MS = 2000;
let imageSources = [];
let imageMeta = [];
let manifestMonths = [];
let monthImageIndexes = {};
let monthLabels = {};
let clusterPosCache = new Map();
let ambientDoodles = [];
let drawStrokes = [];
let activeStroke = null;
let drawReturnMode = "overview";
let imageListLoadOk = false;
let uiFont = null;
let handFont = null;
const PICK_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December"
];
const pickState = {
  open: false,
  month: 0,
  day: 1,
  year: 2025,
  scanActive: false,
  scanIndex: 0,
  nextStepAt: 0,
  scanSequence: []
};
const LAYOUT_MODES = [
  { key: "zigzag", label: "ZIG ZAG" },
  { key: "random", label: "RANDOM PATH" },
  { key: "serpentine", label: "SERPENTINE" },
  { key: "spiral", label: "SPIRAL" }
];
let layoutModeIndex = 0;

function preload() {
  uiFont = loadFont(
    "fonts/Rakkas-Regular.ttf",
    () => {},
    () => {
      uiFont = null;
      console.warn("Rakkas font could not be loaded from fonts/Rakkas-Regular.ttf.");
    }
  );
  handFont = loadFont("fonts/GloriaHallelujah-Regular.ttf", () => {}, () => { handFont = null; });

  const groupedMonths = Array.isArray(window.SORTED_DAILY_MONTHS) ? window.SORTED_DAILY_MONTHS : [];
  const globalList = Array.isArray(window.SORTED_DAILY_IMAGES) ? window.SORTED_DAILY_IMAGES : [];

  imageSources = [];
  manifestMonths = [];
  monthImageIndexes = {};
  monthLabels = {};

  if (groupedMonths.length > 0) {
    for (const m of groupedMonths) {
      const key = String(m.key || "").trim();
      const label = String(m.label || key).trim();
      const urls = Array.isArray(m.images) ? m.images : [];
      if (!key || urls.length === 0) continue;

      manifestMonths.push(key);
      monthLabels[key] = label || key;
      monthImageIndexes[key] = [];

      for (const url of urls) {
        const normalized = optimizeDeliveryUrl(String(url || "").replace(/ /g, "%20"));
        if (!normalized) continue;
        monthImageIndexes[key].push(imageSources.length);
        imageSources.push(normalized);
      }
    }
  } else {
    imageSources = globalList
      .map((p) => optimizeDeliveryUrl(String(p || "").replace(/ /g, "%20")))
      .filter((p) => p.length > 0);

    if (imageSources.length > 0) {
      manifestMonths = ["2025-01"];
      monthLabels["2025-01"] = "Jan 2025";
      monthImageIndexes["2025-01"] = [...Array(imageSources.length).keys()];
    }
  }

  imageListLoadOk = imageSources.length > 0;
  if (!imageListLoadOk) {
    imageSources = DEFAULT_IMAGE_FILES.slice();
    manifestMonths = ["2025-01"];
    monthLabels = { "2025-01": "Jan 2025" };
    monthImageIndexes = { "2025-01": [...Array(max(1, imageSources.length)).keys()] };
    console.warn("No cloudinary image list found. Ensure assets/cloudinary/image-list.js is loaded.");
  }

  imageMeta = imageSources.map((src) => parseImageMeta(src));
  galleryImages = new Array(imageSources.length).fill(null);
  imageLoadState = new Array(imageSources.length).fill(0);
  pendingImageQueue = [];
  currentImageLoads = 0;
}
function setup() {
  pixelDensity(1);
  createCanvas(windowWidth, windowHeight);
  rectMode(CENTER);
  textFont(uiFont || "Georgia");
  smooth();
  noCursor();

  clusters = buildClusters();
  ambientDoodles = buildAmbientDoodles();

  startupTotalImages = imageSources.length;
  startupSettledImages = 0;
  startupFailedImages = 0;
  startupCriticalSettled = 0;
  startupCriticalPending = new Set();
  startupPreloadActive = true;
  startupCriticalReady = false;
  startupExitFade = 0;
  homeEnterFade = 0;
  startupStartedAtMs = millis();

  const critical = buildCriticalImageIndexes();
  startupCriticalIndexes = critical.slice();
  startupCriticalTotal = critical.length;
  for (const idx of critical) startupCriticalPending.add(idx);

  if (startupTotalImages > 0 && startupCriticalTotal > 0) {
    for (const idx of critical) queueImageLoad(idx);
  }
}

function draw() {
  pumpImageQueue();
  if (startupPreloadActive) {
    drawLoadingScreen();
    updateStartupTransition();
    drawDoodleCursor();
    return;
  }

  refreshClusterPositionCache();
  updatePickScan();
  updateCamera();
  hovered = mode === "draw" ? null : pickHovered();

  background("#f7f7f5");
  drawBackdrop();

  push();
  applyCameraTransform();
  drawWorldGrid();
  drawAmbientDoodles();
  drawConnections();
  drawClusters();
  drawStrokeOverlay();
  pop();

  drawHud();
  drawDoodleCursor();
  drawHomeEnterFade();
}

function handleCanvasClick() {
  const hit = pickHovered();

  if (mode === "overview") {
    if (hit && hit.type === "cluster") {
      enterCluster(hit.clusterId);
    }
    return;
  }

  if (mode === "cluster") {
    if (hit && hit.type === "card") {
      enterCard(hit.clusterId, hit.cardId);
      return;
    }
    if (hit && hit.type === "cluster") {
      enterCluster(hit.clusterId);
      return;
    }
    setOverviewView();
    return;
  }

  if (mode === "item") {
    if (hit && hit.type === "card" && hit.cardId === activeCardId) {
      return;
    }
    if (hit && hit.type === "card") {
      enterCard(hit.clusterId, hit.cardId);
      return;
    }
    if (hit && hit.type === "cluster") {
      enterCluster(hit.clusterId);
      return;
    }
    if (activeClusterId !== null) {
      enterCluster(activeClusterId);
    }
  }
}

function mousePressed() {
  if (startupPreloadActive) return;
  if (pickState.scanActive) return;

  if (pickState.open) {
    handlePickUiClick(mouseX, mouseY);
    return;
  }

  if (mode === "draw") {
    if (isInRect(mouseX, mouseY, getDrawExitRect())) {
      exitDrawMode();
      return;
    }
    startStroke(mouseX, mouseY);
    return;
  }

  const navHit = getNavHit(mouseX, mouseY);
  if (navHit) {
    handleNavClick(navHit.label);
    return;
  }

  isDragging = true;
  dragMoved = false;
  pressStartX = mouseX;
  pressStartY = mouseY;
  lastMouseX = mouseX;
  lastMouseY = mouseY;
}

function mouseDragged() {
  if (startupPreloadActive) return;
  if (mode === "draw") {
    appendStrokePoint(mouseX, mouseY);
    return;
  }

  if (!isDragging) return;

  const dx = mouseX - lastMouseX;
  const dy = mouseY - lastMouseY;
  lastMouseX = mouseX;
  lastMouseY = mouseY;

  const moved = abs(mouseX - pressStartX) + abs(mouseY - pressStartY);
  if (moved > 3) dragMoved = true;
  if (dragMoved) followSelection = false;

  const worldDx = dx / max(cameraState.zoom, 0.001);
  const worldDy = dy / max(cameraState.zoom, 0.001);

  cameraState.x -= worldDx;
  cameraState.y -= worldDy;
  cameraState.targetX -= worldDx;
  cameraState.targetY -= worldDy;
}

function mouseReleased() {
  if (startupPreloadActive) return;
  if (mode === "draw") {
    finishStroke();
    return;
  }

  if (!isDragging) return;
  isDragging = false;

  if (!dragMoved) {
    handleCanvasClick();
  }
}

function keyPressed() {
  if (startupPreloadActive) return;
  if (pickState.scanActive) return;

  if (mode === "item" && keyCode === RIGHT_ARROW) {
    goToAdjacentCard(1);
    return;
  }
  if (mode === "item" && keyCode === LEFT_ARROW) {
    goToAdjacentCard(-1);
    return;
  }

  if (mode === "cluster" && keyCode === RIGHT_ARROW) {
    goToAdjacentCluster(1);
    return;
  }
  if (mode === "cluster" && keyCode === LEFT_ARROW) {
    goToAdjacentCluster(-1);
    return;
  }

  if (keyCode === ESCAPE) {
    if (mode === "draw") {
      exitDrawMode();
      return;
    }
    if (mode === "item" && activeClusterId !== null) {
      enterCluster(activeClusterId);
      return;
    }
    setOverviewView();
  }
}

function mouseWheel(event) {
  if (startupPreloadActive) return false;
  const zoomStep = event.delta > 0 ? 0.92 : 1.08;
  cameraState.targetZoom = max(cameraState.targetZoom * zoomStep, 0.0005);
  return false;
}

function windowResized() {
  resizeCanvas(windowWidth, windowHeight);
}

function buildClusters() {
  const sourceMonths = manifestMonths.length > 0 ? manifestMonths : ["2025-01"];
  const centers = buildClusterCenters(sourceMonths.length);

  const palette = ["#e8f0ff", "#cfd7df", "#f6efe5", "#d7e5d4", "#e8d9d9", "#dce1ec"];
  const out = [];

  for (let i = 0; i < sourceMonths.length; i += 1) {
    const center = centers[i];
    const monthKey = sourceMonths[i];
    const monthLabel = monthLabels[monthKey] || monthKey.toUpperCase();
    const monthIndexes = monthImageIndexes[monthKey] && monthImageIndexes[monthKey].length > 0
      ? monthImageIndexes[monthKey]
      : [...Array(max(1, imageSources.length)).keys()];
    const cards = [];
    const cardCount = max(1, monthIndexes.length);
    const points = [];
    let attempts = 0;

    while (points.length < cardCount && attempts < 800) {
      const px = random(-235, 235);
      const py = random(-295, 295);
      let valid = true;

      for (const p of points) {
        if (dist(px, py, p.x, p.y) < 92) {
          valid = false;
          break;
        }
      }

      if (valid) points.push({ x: px, y: py });
      attempts += 1;
    }

    while (points.length < cardCount) {
      points.push({ x: random(-235, 235), y: random(-295, 295) });
    }

    for (let id = 0; id < cardCount; id += 1) {
      const point = points[id];
      cards.push({
        id,
        ox: point.x,
        oy: point.y,
        rot: random(-0.22, 0.22),
        shade: palette[(i + id + floor(random(0, palette.length))) % palette.length],
        imageIndex: monthIndexes[id % monthIndexes.length]
      });
    }

    out.push({
      id: i,
      name: monthLabel,
      x: center.x,
      y: center.y,
      featuredCardId: floor(random(0, cards.length)),
      driftAx: random(16, 40),
      driftAy: random(14, 34),
      driftSpeed: random(0.00035, 0.00072),
      driftPhase: random(TWO_PI),
      stackLayers: buildStackLayers(monthIndexes),
      doodles: buildClusterDoodles(),
      ringRadius: random(170, 230),
      ringSpeed: random(0.0002, 0.00055),
      ringPhase: random(TWO_PI),
      cards
    });
  }

  return out;
}

function setOverviewView(force = false) {
  mode = "overview";
  activeClusterId = null;
  activeCardId = null;
  followSelection = true;

  if (clusters.length > 0) {
    const bounds = getOverviewBounds();
    const fitW = width / max(1, bounds.w + 500);
    const fitH = height / max(1, bounds.h + 460);
    cameraState.targetX = bounds.cx;
    cameraState.targetY = bounds.cy;
    cameraState.targetZoom = constrain(min(fitW, fitH), 0.19, 0.62);
  } else {
    cameraState.targetX = 50;
    cameraState.targetY = 120;
    cameraState.targetZoom = 0.52;
  }

  if (force) {
    cameraState.x = cameraState.targetX;
    cameraState.y = cameraState.targetY;
    cameraState.zoom = cameraState.targetZoom;
  }
}

function enterCluster(clusterId) {
  const cluster = clusters.find((c) => c.id === clusterId);
  if (!cluster) return;
  const pos = getClusterPosition(cluster);

  mode = "cluster";
  activeClusterId = clusterId;
  activeCardId = null;
  followSelection = true;

  cameraState.targetX = pos.x;
  cameraState.targetY = pos.y;
  cameraState.targetZoom = 1.25;
}

function enterCard(clusterId, cardId) {
  const cluster = clusters.find((c) => c.id === clusterId);
  if (!cluster) return;
  const card = cluster.cards.find((c) => c.id === cardId);
  if (!card) return;
  const world = getCardWorldPosition(cluster, card);

  mode = "item";
  activeClusterId = clusterId;
  activeCardId = cardId;
  followSelection = true;

  cameraState.targetX = world.x;
  cameraState.targetY = world.y;
  cameraState.targetZoom = 4.1;
}

function updateCamera() {
  if (followSelection && mode === "cluster" && activeClusterId !== null) {
    const cluster = clusters.find((c) => c.id === activeClusterId);
    if (cluster) {
      const pos = getClusterPosition(cluster);
      cameraState.targetX = pos.x;
      cameraState.targetY = pos.y;
    }
  }

  if (followSelection && mode === "item" && activeClusterId !== null && activeCardId !== null) {
    const cluster = clusters.find((c) => c.id === activeClusterId);
    if (cluster) {
      const card = cluster.cards.find((c) => c.id === activeCardId);
      if (card) {
        const world = getCardWorldPosition(cluster, card);
        cameraState.targetX = world.x;
        cameraState.targetY = world.y;
      }
    }
  }

  const speed = 0.11;
  cameraState.x = lerp(cameraState.x, cameraState.targetX, speed);
  cameraState.y = lerp(cameraState.y, cameraState.targetY, speed);
  cameraState.zoom = lerp(cameraState.zoom, cameraState.targetZoom, speed);
}

function applyCameraTransform() {
  translate(width / 2, height / 2);
  scale(cameraState.zoom);
  translate(-cameraState.x, -cameraState.y);
}

function drawBackdrop() {
  noStroke();
  fill(0, 0, 0, 10);
  for (let i = 0; i < 8; i += 1) {
    const x = map(i, 0, 7, 0, width);
    circle(x, height * 0.14, 2);
    circle(width - x, height * 0.86, 2);
  }
}

function drawWorldGrid() {
  stroke(0, 0, 0, 20);
  strokeWeight(1.7 / max(cameraState.zoom, 0.001));

  const step = 200;
  const zoomSafe = max(cameraState.zoom, 0.001);
  const halfW = width / (2 * zoomSafe) + step * 2;
  const halfH = height / (2 * zoomSafe) + step * 2;
  const minX = floor((cameraState.x - halfW) / step) * step;
  const maxX = ceil((cameraState.x + halfW) / step) * step;
  const minY = floor((cameraState.y - halfH) / step) * step;
  const maxY = ceil((cameraState.y + halfH) / step) * step;

  for (let x = minX; x <= maxX; x += step) {
    line(x, minY, x, maxY);
  }
  for (let y = minY; y <= maxY; y += step) {
    line(minX, y, maxX, y);
  }
}

function drawConnections() {
  const weightBase = 2.4 / max(cameraState.zoom, 0.001);

  for (let i = 0; i < clusters.length - 1; i += 1) {
    const a = clusters[i];
    const b = clusters[i + 1];
    const aPos = getClusterPosition(a);
    const bPos = getClusterPosition(b);

    stroke(0, 0, 0, 24);
    strokeWeight(weightBase * 2.2);
    line(aPos.x, aPos.y, bPos.x, bPos.y);

    stroke(0, 0, 0, 96);
    strokeWeight(weightBase);
    line(aPos.x, aPos.y, bPos.x, bPos.y);
  }
}

function drawClusters() {
  for (const cluster of clusters) {
    const isActiveCluster = cluster.id === activeClusterId;
    const showLarge = mode !== "overview" && isActiveCluster;
    const fadeOther = mode !== "overview" && !isActiveCluster;
    const alphaScale = fadeOther ? 0.22 : 0.95;

    drawClusterDecor(cluster, showLarge, alphaScale);

    if (!showLarge) {
      drawClusterStack(cluster, alphaScale);
    } else {
      drawClusterDetail(cluster);
    }
  }
}

function drawClusterStack(cluster, alphaScale) {
  const pos = getClusterPosition(cluster);
  push();
  translate(pos.x, pos.y);

  const featuredCard = cluster.cards.find((c) => c.id === cluster.featuredCardId) || cluster.cards[0];
  const featuredImage = getCardImage(featuredCard);
  const edgeCards = getOrderedCards(cluster).filter((c) => c.id !== featuredCard.id).slice(0, 5);
  const edgeOffsets = [
    { x: -255, y: -210, r: -0.32, h: CARD_H * 0.9 },
    { x: 276, y: -192, r: 0.28, h: CARD_H * 0.84 },
    { x: -292, y: 180, r: -0.37, h: CARD_H * 0.78 },
    { x: 286, y: 202, r: 0.31, h: CARD_H * 0.76 },
    { x: 0, y: 286, r: 0.07, h: CARD_H * 0.72 }
  ];

  for (let i = 0; i < edgeCards.length; i += 1) {
    const ec = edgeCards[i];
    const o = edgeOffsets[i];
    if (!o) continue;
    push();
    translate(o.x, o.y);
    rotate(o.r);
    drawFloatingImage(getCardImage(ec), o.h, 200 * alphaScale);
    pop();
  }

  push();
  rotate(featuredCard ? featuredCard.rot * 0.35 : 0);
  drawFloatingImage(featuredImage, CARD_H * 2.88, 245 * alphaScale);
  pop();

  noStroke();
  fill(0, 0, 0, 210 * alphaScale);
  textAlign(CENTER, CENTER);
  textSize(26 / max(cameraState.zoom, 0.001));
  text(cluster.name, 0, CARD_H * 0.75);
  pop();
}

function drawClusterDetail(cluster) {
  for (const card of cluster.cards) {
    const isActiveCard = mode === "item" && cluster.id === activeClusterId && card.id === activeCardId;
    const cardAlpha = mode === "item" && !isActiveCard ? 0.22 : 1;
    const cardScale = isActiveCard ? 1.15 : 1;
    const world = getCardWorldPosition(cluster, card);

    push();
    translate(world.x, world.y);
    rotate(card.rot);
    scale(cardScale);

    drawFloatingImage(getCardImage(card), CARD_H, 245 * cardAlpha);
    pop();
  }
}

function drawHud() {
  drawTopTitle();
  if (pickState.open) {
    drawPickDayOverlay();
    return;
  }
  if (mode === "draw") {
    drawDrawExit();
    return;
  }
  drawBottomNav();
}

function drawTopTitle() {
  const padX = 26;
  const padY = 26;

  push();
  textAlign(LEFT, TOP);
  textFont(uiFont || "Georgia");

  const sortedSize = min(66, max(42, width * 0.072));
  const dailySize = sortedSize * 0.84;

  noStroke();
  fill(0, 0, 0, 20);
  textSize(sortedSize);
  text("Sorted", padX + 3, padY + 3);
  textSize(dailySize);
  text("Daily", padX + 5, padY + sortedSize * 0.88 + 3);

  fill(0, 0, 0, 238);
  textSize(sortedSize);
  text("Sorted", padX, padY);
  textSize(dailySize);
  text("Daily", padX + 2, padY + sortedSize * 0.88);
  pop();
}

function getBottomNavRect() {
  const pad = 22;
  const items = getNavItems().length;
  const w = min(width - pad * 2, max(340, items * 220));
  const h = min(74, max(50, height * 0.08));
  return { x: pad + w / 2, y: height - pad - h / 2, w, h };
}

function getNavItems() {
  const modeLabel = LAYOUT_MODES[layoutModeIndex]?.label || "ZIG ZAG";
  return ["DRAW", "PICK A DAY", `SORT: ${modeLabel}`];
}

function getNavRects() {
  const bar = getBottomNavRect();
  const items = getNavItems();
  const eachW = bar.w / items.length;
  const rects = [];
  for (let i = 0; i < items.length; i += 1) {
    rects.push({
      label: items[i],
      x: eachW * i + eachW / 2,
      y: bar.y,
      w: eachW,
      h: bar.h
    });
  }
  return rects;
}

function getNavHit(px, py) {
  const rects = getNavRects();
  for (const rect of rects) {
    if (isInRect(px, py, rect)) {
      return rect;
    }
  }
  return null;
}

function isInRect(px, py, rect) {
  return abs(px - rect.x) <= rect.w / 2 && abs(py - rect.y) <= rect.h / 2;
}

function drawBottomNav() {
  const navRects = getNavRects();
  textAlign(CENTER, CENTER);
  textStyle(BOLD);
  textFont(uiFont || "Georgia");
  for (const item of navRects) {
    const isHover = isInRect(mouseX, mouseY, item);
    let txtSize = item.label.length > 6 ? min(30, item.h * 0.45) : min(46, item.h * 0.62);
    if (item.label.startsWith("SORT:")) txtSize = min(25, item.h * 0.38);
    textSize(txtSize);
    fill(0, 0, 0, isHover ? 255 : 238);
    text(item.label, item.x, item.y + item.h * 0.04);
  }
  textStyle(NORMAL);
  textFont(uiFont || "Georgia");
}

function handleNavClick(label) {
  if (label === "DRAW") {
    enterDrawMode();
    return;
  }
  if (label === "PICK A DAY") {
    pickState.open = true;
    pickState.scanActive = false;
    return;
  }
  if (label.startsWith("SORT:")) {
    cycleLayoutMode(1);
    return;
  }
}

function getDrawExitRect() {
  return { x: width - 34, y: 34, w: 34, h: 34 };
}

function drawDrawExit() {
  const r = getDrawExitRect();
  stroke(0, 0, 0, 240);
  strokeWeight(3.1);
  line(r.x - 10, r.y - 10, r.x + 10, r.y + 10);
  line(r.x - 10, r.y + 10, r.x + 10, r.y - 10);
}

function enterDrawMode() {
  drawReturnMode = mode;
  mode = "draw";
  isDragging = false;
  dragMoved = false;
}

function exitDrawMode() {
  mode = drawReturnMode || "overview";
  activeStroke = null;
}

function startStroke(x, y) {
  const p = screenToWorld(x, y);
  activeStroke = [{ x: p.x, y: p.y }];
  drawStrokes.push(activeStroke);
}

function appendStrokePoint(x, y) {
  if (!activeStroke) return;
  const p = screenToWorld(x, y);
  const last = activeStroke[activeStroke.length - 1];
  if (!last || dist(last.x, last.y, p.x, p.y) > 2.2 / max(cameraState.zoom, 0.001)) {
    activeStroke.push({ x: p.x, y: p.y });
  }
}

function finishStroke() {
  activeStroke = null;
}

function drawStrokeOverlay() {
  if (!drawStrokes || drawStrokes.length === 0) return;

  noFill();
  stroke(0, 0, 0, 210);
  strokeWeight(2.6 / max(cameraState.zoom, 0.001));
  for (const strokePath of drawStrokes) {
    if (!strokePath || strokePath.length < 2) continue;
    beginShape();
    for (const p of strokePath) {
      curveVertex(p.x, p.y);
    }
    endShape();
  }
}

function pickHovered() {
  const world = screenToWorld(mouseX, mouseY);
  const active = clusters.find((c) => c.id === activeClusterId);

  if (active && (mode === "cluster" || mode === "item")) {
    for (let i = active.cards.length - 1; i >= 0; i -= 1) {
      const card = active.cards[i];
      const p = getCardWorldPosition(active, card);
      const hitSize = getCardHitSize(card);

      if (pointInRotatedRect(world.x, world.y, p.x, p.y, hitSize.w, hitSize.h, card.rot)) {
        return { type: "card", clusterId: active.id, cardId: card.id };
      }
    }
  }

  for (const cluster of clusters) {
    const pos = getClusterPosition(cluster);
    if (pointInRotatedRect(world.x, world.y, pos.x, pos.y, 150, 220, 0)) {
      return { type: "cluster", clusterId: cluster.id };
    }
  }

  return null;
}

function pointInRotatedRect(px, py, cx, cy, w, h, rot) {
  const dx = px - cx;
  const dy = py - cy;

  const c = cos(-rot);
  const s = sin(-rot);

  const lx = dx * c - dy * s;
  const ly = dx * s + dy * c;

  return abs(lx) <= w / 2 && abs(ly) <= h / 2;
}

function screenToWorld(sx, sy) {
  return {
    x: (sx - width / 2) / cameraState.zoom + cameraState.x,
    y: (sy - height / 2) / cameraState.zoom + cameraState.y
  };
}

function colorWithAlpha(hex, alpha) {
  const c = color(hex);
  c.setAlpha(alpha);
  return c;
}

function getClusterPosition(cluster) {
  return clusterPosCache.get(cluster.id) || { x: cluster.x, y: cluster.y };
}

function buildStackLayers(imageIndexPool) {
  const count = floor(random(4, 7));
  const layers = [];
  const pool = Array.isArray(imageIndexPool) && imageIndexPool.length > 0
    ? imageIndexPool
    : [...Array(max(1, imageSources.length)).keys()];

  for (let i = 0; i < count; i += 1) {
    layers.push({
      dx: random(-54, 54) + i * random(-2.2, 2.2),
      dy: random(-44, 44) + i * random(-1.8, 1.8),
      rot: random(-0.18, 0.18),
      scale: random(0.93, 1.08),
      wMul: random(0.9, 1.08),
      hMul: random(0.9, 1.1),
      imgIndex: pool[floor(random(0, pool.length))],
      fillA: random(120, 210),
      strokeA: random(30, 80)
    });
  }

  return layers;
}

function buildClusterDoodles() {
  const doodles = [];
  const strokeCount = floor(random(2, 4));

  for (let i = 0; i < strokeCount; i += 1) {
    const pointCount = floor(random(8, 15));
    const radius = random(260, 760);
    const startAngle = random(TWO_PI);
    const arc = random(1.1, 2.9);
    const points = [];

    for (let p = 0; p < pointCount; p += 1) {
      const t = pointCount <= 1 ? 0 : p / (pointCount - 1);
      const angle = startAngle + arc * t;
      const rad = radius + random(-120, 120);
      points.push({
        x: cos(angle) * rad + random(-44, 44),
        y: sin(angle) * rad + random(-44, 44),
        phase: random(TWO_PI)
      });
    }

    doodles.push({
      points,
      alpha: random(85, 170),
      thickness: random(1.2, 3.1),
      amp: random(3, 10),
      speed: random(0.9, 2.4),
      phase: random(TWO_PI)
    });
  }

  return doodles;
}

function buildAmbientDoodles() {
  const doodles = [];
  const worldSpan = 2400;
  const count = 6;

  for (let i = 0; i < count; i += 1) {
    const pointCount = floor(random(6, 12));
    const points = [];
    const cx = random(-worldSpan, worldSpan);
    const cy = random(-worldSpan, worldSpan);
    const radius = random(90, 240);
    const startAngle = random(TWO_PI);
    const arc = random(0.5, 2.1);

    for (let p = 0; p < pointCount; p += 1) {
      const t = pointCount <= 1 ? 0 : p / (pointCount - 1);
      const a = startAngle + arc * t;
      const r = radius + random(-36, 36);
      points.push({
        x: cos(a) * r + random(-16, 16),
        y: sin(a) * r + random(-16, 16),
        phase: random(TWO_PI)
      });
    }

    doodles.push({
      x: cx,
      y: cy,
      points,
      alpha: random(24, 68),
      thickness: random(0.8, 1.9),
      amp: random(1.2, 4.8),
      speed: random(0.6, 1.6),
      phase: random(TWO_PI),
      ringR: random(40, 120),
      ringPhase: random(TWO_PI)
    });
  }

  return doodles;
}

function drawAmbientDoodles() {
  const t = millis() * 0.001;
  const zoomSafe = max(cameraState.zoom, 0.001);

  for (const doodle of ambientDoodles) {
    push();
    translate(doodle.x, doodle.y);

    noFill();
    stroke(0, 0, 0, doodle.alpha);
    strokeWeight(doodle.thickness / zoomSafe);
    beginShape();
    for (const pt of doodle.points) {
      const wobble = sin(t * doodle.speed + pt.phase + doodle.phase) * doodle.amp;
      curveVertex(pt.x + wobble, pt.y - wobble * 0.5);
    }
    endShape();

    const rr = doodle.ringR + sin(t * 0.9 + doodle.ringPhase) * 4;
    stroke(0, 0, 0, doodle.alpha * 0.35);
    ellipse(0, 0, rr * 2.1, rr * 1.15);

    noStroke();
    fill(0, 0, 0, doodle.alpha * 0.6);
    const a = t * 0.7 + doodle.ringPhase;
    circle(cos(a) * rr * 0.7, sin(a * 1.2) * rr * 0.45, 4 / zoomSafe);

    pop();
  }
}

function drawClusterDecor(cluster, showLarge, alphaScale) {
  const pos = getClusterPosition(cluster);
  const t = millis() * 0.001;
  const zoomSafe = max(cameraState.zoom, 0.001);
  const accentAlphaScale = showLarge ? 1.18 : 1.04;

  push();
  translate(pos.x, pos.y);

  noFill();
  for (const doodle of cluster.doodles) {
    stroke(0, 0, 0, doodle.alpha * alphaScale * accentAlphaScale);
    strokeWeight((doodle.thickness / zoomSafe) * (showLarge ? 1.45 : 1.28));
    beginShape();
    for (const pt of doodle.points) {
      const wobble = sin(t * doodle.speed + pt.phase + doodle.phase) * doodle.amp;
      curveVertex(pt.x + wobble, pt.y - wobble * 0.5);
    }
    endShape();
  }

  const ringR = cluster.ringRadius + sin(t * cluster.ringSpeed * 1000 + cluster.ringPhase) * 8;
  stroke(0, 0, 0, 70 * alphaScale);
  strokeWeight(2.2 / zoomSafe);
  ellipse(0, 0, ringR * 2, ringR * 1.2);

  stroke(0, 0, 0, 62 * alphaScale);
  strokeWeight(1.8 / zoomSafe);
  ellipse(0, 0, ringR * 1.6, ringR * 1.9);

  noStroke();
  for (let i = 0; i < 7; i += 1) {
    const a = t * (0.7 + i * 0.23) + cluster.ringPhase + i * 2.1;
    const rx = cos(a) * (ringR * (0.6 + i * 0.08));
    const ry = sin(a * 1.17) * (ringR * (0.4 + i * 0.06));
    fill(0, 0, 0, max(26, 110 - i * 10) * alphaScale);
    circle(rx, ry, (8 - i * 0.65) / zoomSafe);
  }

  pop();
}

function getCardImage(card) {
  if (!galleryImages || galleryImages.length === 0) return null;
  const idx = ((card.imageIndex % galleryImages.length) + galleryImages.length) % galleryImages.length;
  if (!galleryImages[idx]) queueImageLoad(idx);
  return galleryImages[idx] || null;
}

function queueImageLoad(index) {
  if (!imageSources || imageSources.length === 0) return;
  if (index < 0 || index >= imageSources.length) return;
  const state = imageLoadState[index];
  if (state === 1 || state === 2 || state === -1 || state === 3) return;
  imageLoadState[index] = 3;
  pendingImageQueue.push(index);
}

function pumpImageQueue() {
  if (!pendingImageQueue || pendingImageQueue.length === 0) return;

  while (currentImageLoads < MAX_CONCURRENT_IMAGE_LOADS && pendingImageQueue.length > 0) {
    const idx = pendingImageQueue.shift();
    if (idx === undefined || idx === null) break;
    if (idx < 0 || idx >= imageSources.length) continue;
    if (imageLoadState[idx] !== 3) continue;

    imageLoadState[idx] = 1;
    currentImageLoads += 1;

    loadImage(
      imageSources[idx],
      (img) => {
        optimizeLoadedImage(img);
        galleryImages[idx] = img;
        imageLoadState[idx] = 2;
        currentImageLoads = max(0, currentImageLoads - 1);
        onImageSettled(idx, false);
      },
      () => {
        imageLoadState[idx] = -1;
        currentImageLoads = max(0, currentImageLoads - 1);
        onImageSettled(idx, true);
      }
    );
  }
}

function onImageSettled(index, failed = false) {
  startupSettledImages += 1;
  if (failed) startupFailedImages += 1;

  if (startupCriticalPending.has(index)) {
    startupCriticalPending.delete(index);
    startupCriticalSettled += 1;
  }

  if (!startupPreloadActive) return;
  if (startupCriticalPending.size > 0) return;
  startupCriticalReady = true;
}

function finishStartupPreload() {
  startupPreloadActive = false;
  startupExitFade = 0;
  homeEnterFade = 1;
  setOverviewView(true);

  for (let i = 0; i < imageSources.length; i += 1) {
    queueImageLoad(i);
  }
}

function updateStartupTransition() {
  if (!startupPreloadActive) return;

  const elapsed = millis() - startupStartedAtMs;
  const canFinish = startupCriticalReady || startupTotalImages === 0 || startupCriticalTotal === 0;
  const shouldExit = canFinish && elapsed >= STARTUP_MIN_MS;

  if (shouldExit) {
    startupExitFade = min(1, startupExitFade + 0.06);
  } else {
    startupExitFade = max(0, startupExitFade - 0.08);
  }

  if (startupExitFade > 0) {
    noStroke();
    fill(0, 0, 0, 255 * startupExitFade);
    rect(width / 2, height / 2, width, height);
  }

  if (startupExitFade >= 1) {
    finishStartupPreload();
  }
}

function drawHomeEnterFade() {
  if (homeEnterFade <= 0) return;
  noStroke();
  fill(0, 0, 0, 255 * homeEnterFade);
  rect(width / 2, height / 2, width, height);
  homeEnterFade = max(0, homeEnterFade - 0.055);
}

function buildCriticalImageIndexes() {
  if (!clusters || clusters.length === 0) return [];
  const out = new Set();

  for (const cluster of clusters) {
    const ordered = getOrderedCards(cluster);
    const featured = cluster.cards.find((c) => c.id === cluster.featuredCardId) || ordered[0];
    if (featured) out.add(featured.imageIndex % max(1, imageSources.length));

    // Keep startup quick: preload one extra per cluster beyond the featured image.
    const sampleCount = min(1, max(0, ordered.length - 1));
    for (let i = 0; i < sampleCount; i += 1) {
      out.add(ordered[i + 1].imageIndex % max(1, imageSources.length));
    }
  }

  return [...out];
}

function drawLoadingScreen() {
  const t = millis() * 0.001;
  const progress = startupCriticalTotal <= 0
    ? 1
    : constrain(startupCriticalSettled / startupCriticalTotal, 0, 1);

  background("#f7f7f5");
  drawBackdrop();

  const cx = width * 0.5;
  const cy = height * 0.5;
  const barW = min(560, width * 0.64);
  const barH = 18;

  push();
  translate(cx, cy - 36);
  noFill();
  stroke(0, 0, 0, 165);
  strokeWeight(3);
  const r = 28;
  arc(0, 0, r, r, t * 1.8, t * 1.8 + PI * 1.35);
  stroke(0, 0, 0, 80);
  strokeWeight(1.2);
  circle(0, 0, r + 12);
  pop();

  noStroke();
  fill(0, 0, 0, 230);
  textAlign(CENTER, CENTER);
  textFont(uiFont || "Georgia");
  textSize(min(42, width * 0.062));
  text("Loading Sorted Daily", cx, cy - 96);

  textSize(min(22, width * 0.03));
  const status = `${startupCriticalSettled} / ${startupCriticalTotal} ready`;
  text(status, cx, cy + 4);

  // Animated preview cards from already-loaded critical images.
  const loadedCritical = startupCriticalIndexes
    .map((idx) => galleryImages[idx])
    .filter((img) => img && img.width > 0 && img.height > 0)
    .slice(0, 10);

  if (loadedCritical.length > 0) {
    const orbitR = min(230, width * 0.24);
    for (let i = 0; i < loadedCritical.length; i += 1) {
      const img = loadedCritical[i];
      const a = t * 0.45 + (TWO_PI * i) / loadedCritical.length;
      const x = cx + cos(a) * orbitR;
      const y = cy - 34 + sin(a * 1.13) * orbitR * 0.52;
      const h = 56 + sin(t * 2.1 + i) * 6;
      const w = h * (img.width / img.height);
      push();
      translate(x, y);
      rotate(sin(t * 0.9 + i * 0.7) * 0.08);
      tint(255, 210);
      imageMode(CENTER);
      image(img, 0, 0, w, h);
      noTint();
      pop();
    }
  }

  noFill();
  stroke(0, 0, 0, 80);
  strokeWeight(2);
  rect(cx, cy + 40, barW, barH, 11);

  noStroke();
  fill(0, 0, 0, 200);
  const fillW = max(8, (barW - 8) * progress);
  rect(cx - (barW - 8) * 0.5 + fillW * 0.5, cy + 40, fillW, barH - 8, 7);

  if (startupFailedImages > 0) {
    fill(0, 0, 0, 170);
    textSize(min(16, width * 0.022));
    text(`${startupFailedImages} images failed, continuing`, cx, cy + 78);
  }

  fill(0, 0, 0, 145);
  textSize(min(14, width * 0.02));
  text("Loading gallery essentials first, then the rest in background", cx, cy + 100);
}

function getCardHitSize(card) {
  const img = getCardImage(card);
  if (img && img.width > 0 && img.height > 0) {
    const ratio = img.width / img.height;
    const drawW = CARD_H * ratio;
    return {
      w: max(CARD_W, drawW) * 1.05,
      h: CARD_H * 1.05
    };
  }
  return { w: CARD_W * 1.05, h: CARD_H * 1.05 };
}

function getDetailSpread() {
  if (mode === "item") return 1.42;
  if (mode === "cluster") return 1.35;
  return 1;
}

function getCardWorldPosition(cluster, card) {
  const pos = getClusterPosition(cluster);
  const spread = getDetailSpread();
  return {
    x: pos.x + card.ox * spread,
    y: pos.y + card.oy * spread
  };
}

function drawFloatingImage(img, targetH, alpha) {
  if (img && img.width > 0 && img.height > 0) {
    const ratio = img.width / img.height;
    const drawH = targetH;
    const drawW = drawH * ratio;
    tint(255, alpha);
    imageMode(CENTER);
    image(img, 0, 0, drawW, drawH);
    noTint();
    return;
  }

  fill(230, 230, 230, alpha);
  noStroke();
  rect(0, 0, CARD_W, CARD_H, 0);
}

function drawDoodleRect(x, y, w, h, r, alpha, baseWeight, jitter) {
  noFill();
  for (let i = 0; i < 3; i += 1) {
    const jx = random(-jitter, jitter);
    const jy = random(-jitter, jitter);
    const jw = random(-jitter * 0.8, jitter * 0.8);
    const jh = random(-jitter * 0.8, jitter * 0.8);
    stroke(0, 0, 0, alpha * (0.78 - i * 0.16));
    strokeWeight(max(0.4, baseWeight - i * 0.4));
    rect(x + jx, y + jy, w + jw, h + jh, r);
  }
}

function refreshClusterPositionCache() {
  const t = millis();
  clusterPosCache.clear();
  for (const cluster of clusters) {
    clusterPosCache.set(cluster.id, computeClusterPosition(cluster, t));
  }
}

function computeClusterPosition(cluster, t) {
  const x = cluster.x + sin(t * cluster.driftSpeed + cluster.driftPhase) * cluster.driftAx;
  const y = cluster.y + cos(t * cluster.driftSpeed * 0.93 + cluster.driftPhase * 1.31) * cluster.driftAy;
  return { x, y };
}

function optimizeLoadedImage(img) {
  if (!img || img.width <= 0 || img.height <= 0) return;
  const maxDim = 720;
  const biggest = max(img.width, img.height);
  if (biggest <= maxDim) return;
  if (img.width >= img.height) {
    img.resize(maxDim, 0);
  } else {
    img.resize(0, maxDim);
  }
}

function buildClusterCenters(count) {
  const mode = LAYOUT_MODES[layoutModeIndex]?.key || "zigzag";
  if (mode === "random") return buildRandomWalkCenters(count);
  if (mode === "serpentine") return buildSerpentineCenters(count);
  if (mode === "spiral") return buildSpiralCenters(count);
  return buildZigZagCenters(count);
}

function buildZigZagCenters(count) {
  const out = [];
  if (count <= 0) return out;

  const stepX = 820;
  const baseX = -((count - 1) * stepX) / 2;
  const zigAmp = 340;
  const slope = 34;
  let prevX = -Infinity;

  for (let i = 0; i < count; i += 1) {
    let x = baseX + i * stepX + random(-34, 34);
    const side = i % 2 === 0 ? -1 : 1;
    const y = side * zigAmp + (i - (count - 1) * 0.5) * slope + random(-44, 44);

    x = max(x, prevX + 560);
    prevX = x;
    out.push({ x, y });
  }

  return out;
}

function buildRandomWalkCenters(count) {
  const out = [];
  if (count <= 0) return out;

  // True random-walk timeline: can move up, down, left, right, or diagonal.
  let x = 0;
  let y = 0;
  out.push({ x, y });

  const minDist = 560;
  const bounds = 2500;
  const angles = [
    0,
    HALF_PI,
    PI,
    -HALF_PI,
    PI * 0.25,
    PI * 0.75,
    -PI * 0.25,
    -PI * 0.75
  ];

  let previousAngle = random(angles);

  for (let i = 1; i < count; i += 1) {
    let chosen = null;
    let fallback = null;

    for (let tries = 0; tries < 48; tries += 1) {
      let angle = random(angles);
      if (abs(angle - previousAngle) < 0.14) {
        angle += random([-0.22, 0.22]);
      }
      angle += random(-0.2, 0.2);

      const step = random(620, 980);
      let nx = x + cos(angle) * step + random(-80, 80);
      let ny = y + sin(angle) * step + random(-80, 80);

      nx = constrain(nx, -bounds, bounds);
      ny = constrain(ny, -bounds, bounds);

      let nearest = Infinity;
      for (const p of out) {
        nearest = min(nearest, dist(nx, ny, p.x, p.y));
      }

      const candidate = { x: nx, y: ny, angle, nearest };
      if (!fallback || nearest > fallback.nearest) fallback = candidate;
      if (nearest >= minDist) {
        chosen = candidate;
        break;
      }
    }

    const nextPoint = chosen || fallback || { x: x + random(-900, 900), y: y + random(-900, 900), angle: previousAngle };
    x = nextPoint.x;
    y = nextPoint.y;
    previousAngle = nextPoint.angle;
    out.push({ x, y });
  }

  const avgX = out.reduce((acc, p) => acc + p.x, 0) / out.length;
  const avgY = out.reduce((acc, p) => acc + p.y, 0) / out.length;
  for (const p of out) {
    p.x -= avgX;
    p.y -= avgY;
  }

  return out;
}

function buildSerpentineCenters(count) {
  const out = [];
  if (count <= 0) return out;

  const cols = max(2, floor(sqrt(count * 1.25)));
  const rowStep = 700;
  const colStep = 760;
  const rows = ceil(count / cols);
  const baseX = -((cols - 1) * colStep) / 2;
  const baseY = -((rows - 1) * rowStep) / 2;

  let idx = 0;
  for (let r = 0; r < rows; r += 1) {
    const leftToRight = r % 2 === 0;
    for (let c = 0; c < cols; c += 1) {
      if (idx >= count) break;
      const col = leftToRight ? c : cols - 1 - c;
      const x = baseX + col * colStep + random(-70, 70);
      const y = baseY + r * rowStep + random(-60, 60);
      out.push({ x, y });
      idx += 1;
    }
  }
  return out;
}

function buildSpiralCenters(count) {
  const out = [];
  if (count <= 0) return out;

  const startR = 220;
  const radialStep = 170;
  const angleStep = 0.95;

  for (let i = 0; i < count; i += 1) {
    const r = startR + i * radialStep + random(-50, 50);
    const a = i * angleStep + random(-0.16, 0.16);
    out.push({
      x: cos(a) * r,
      y: sin(a) * r
    });
  }
  return out;
}

function cycleLayoutMode(direction = 1) {
  layoutModeIndex = (layoutModeIndex + direction + LAYOUT_MODES.length) % LAYOUT_MODES.length;
  relayoutClusters();
}

function relayoutClusters() {
  if (!clusters || clusters.length === 0) return;
  const centers = buildClusterCenters(clusters.length);
  for (let i = 0; i < clusters.length; i += 1) {
    clusters[i].x = centers[i].x;
    clusters[i].y = centers[i].y;
    clusters[i].driftPhase = random(TWO_PI);
  }

  refreshClusterPositionCache();

  if (mode === "overview") {
    setOverviewView();
    return;
  }

  if (mode === "item" && activeClusterId !== null && activeCardId !== null) {
    enterCard(activeClusterId, activeCardId);
    return;
  }

  if (mode === "cluster" && activeClusterId !== null) {
    enterCluster(activeClusterId);
  }
}

function goToAdjacentCluster(direction) {
  if (!clusters || clusters.length < 2) return;

  const currentId = activeClusterId !== null ? activeClusterId : clusters[0].id;
  let idx = clusters.findIndex((c) => c.id === currentId);
  if (idx < 0) idx = 0;

  const nextIdx = constrain(idx + direction, 0, clusters.length - 1);
  if (nextIdx === idx) return;

  enterCluster(clusters[nextIdx].id);
}

function getOrderedCards(cluster) {
  return [...cluster.cards].sort((a, b) => {
    if (a.imageIndex !== b.imageIndex) return a.imageIndex - b.imageIndex;
    return a.id - b.id;
  });
}

function goToAdjacentCard(direction) {
  if (activeClusterId === null || activeCardId === null) return;
  const cluster = clusters.find((c) => c.id === activeClusterId);
  if (!cluster) return;

  const ordered = getOrderedCards(cluster);
  const idx = ordered.findIndex((c) => c.id === activeCardId);
  if (idx < 0) return;

  const nextIdx = constrain(idx + direction, 0, ordered.length - 1);
  if (nextIdx === idx) return;
  enterCard(cluster.id, ordered[nextIdx].id);
}

function getOverviewBounds() {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;

  for (const c of clusters) {
    minX = min(minX, c.x - 520);
    maxX = max(maxX, c.x + 520);
    minY = min(minY, c.y - 560);
    maxY = max(maxY, c.y + 560);
  }

  if (!isFinite(minX)) {
    return { cx: 0, cy: 0, w: 1, h: 1 };
  }
  return {
    cx: (minX + maxX) * 0.5,
    cy: (minY + maxY) * 0.5,
    w: maxX - minX,
    h: maxY - minY
  };
}

function optimizeDeliveryUrl(url) {
  if (!url || url.indexOf("res.cloudinary.com") === -1) return url;
  const tuned = "/image/upload/f_auto,q_auto:eco,dpr_auto,w_960,c_limit/";
  if (url.indexOf("/image/upload/f_auto,q_auto/") !== -1) {
    return url.replace("/image/upload/f_auto,q_auto/", tuned);
  }
  if (url.indexOf("/image/upload/") !== -1) {
    return url.replace("/image/upload/", tuned);
  }
  return url;
}

function parseImageMeta(src) {
  const m = String(src || "").match(/(\d{2})-(\d{2})-(\d{2})_(\d{2})(?:\.[a-z0-9]+)?(?:\?|$)/i);
  if (!m) return null;
  const yy = int(m[1]);
  const mm = int(m[2]);
  const dd = int(m[3]);
  const year = 2000 + yy;
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return null;
  const date = new Date(year, mm - 1, dd);
  return {
    year,
    month: mm,
    day: dd,
    dayKey: `${year}-${nf(mm, 2)}-${nf(dd, 2)}`,
    date
  };
}

function getDatedCards(targetYear = 2025) {
  const out = [];
  for (const cluster of clusters) {
    for (const card of cluster.cards) {
      const meta = imageMeta[card.imageIndex];
      if (!meta || !meta.date) continue;
      if (targetYear && meta.year !== targetYear) continue;
      out.push({
        clusterId: cluster.id,
        cardId: card.id,
        date: meta.date,
        dayKey: meta.dayKey
      });
    }
  }
  out.sort((a, b) => {
    const d = a.date - b.date;
    if (d !== 0) return d;
    if (a.clusterId !== b.clusterId) return a.clusterId - b.clusterId;
    return a.cardId - b.cardId;
  });
  return out;
}

function pickCardForDate(targetDate) {
  let cards = getDatedCards(2025);
  if (cards.length === 0) cards = getDatedCards(0);
  if (cards.length === 0) return null;

  const targetKey = `${targetDate.getFullYear()}-${nf(targetDate.getMonth() + 1, 2)}-${nf(targetDate.getDate(), 2)}`;
  const exact = cards.filter((c) => c.dayKey === targetKey);
  if (exact.length > 0) {
    return exact[floor(random(0, exact.length))];
  }

  let bestDiff = Infinity;
  let best = [];
  for (const c of cards) {
    const diff = abs(c.date.getTime() - targetDate.getTime());
    if (diff < bestDiff) {
      bestDiff = diff;
      best = [c];
    } else if (diff === bestDiff) {
      best.push(c);
    }
  }
  return best.length > 0 ? best[floor(random(0, best.length))] : cards[0];
}

function updatePickScan() {
  if (!pickState.scanActive) return;
  if (pickState.scanIndex >= pickState.scanSequence.length) {
    pickState.scanActive = false;
    return;
  }
  if (millis() < pickState.nextStepAt) return;

  const item = pickState.scanSequence[pickState.scanIndex];
  enterCard(item.clusterId, item.cardId);
  pickState.scanIndex += 1;

  const t = pickState.scanIndex / max(1, pickState.scanSequence.length);
  const stepMs = lerp(24, 95, pow(t, 1.6));
  pickState.nextStepAt = millis() + stepMs;
}

function startPickScan() {
  const target = pickCardForDate(new Date(2025, pickState.month, pickState.day));
  if (!target) return;

  const cards = getDatedCards(2025);
  if (cards.length === 0) return;

  const hops = min(34, max(16, cards.length));
  const seq = [];
  for (let i = 0; i < hops; i += 1) {
    const base = floor(map(i, 0, hops - 1, 0, cards.length - 1));
    const jitter = floor(random(-2, 3));
    const idx = constrain(base + jitter, 0, cards.length - 1);
    seq.push(cards[idx]);
  }
  seq.push(target);
  seq.push(target);

  pickState.open = false;
  pickState.scanSequence = seq;
  pickState.scanIndex = 0;
  pickState.nextStepAt = millis() + 20;
  pickState.scanActive = true;
}

function daysInMonth(year, monthIndex) {
  return new Date(year, monthIndex + 1, 0).getDate();
}

function stepMonth(delta) {
  pickState.month = constrain(pickState.month + delta, 0, 11);
  pickState.day = constrain(pickState.day, 1, daysInMonth(2025, pickState.month));
}

function stepDay(delta) {
  const maxDay = daysInMonth(2025, pickState.month);
  pickState.day += delta;
  if (pickState.day < 1) pickState.day = maxDay;
  if (pickState.day > maxDay) pickState.day = 1;
}

function getPickUiLayout() {
  const panelW = min(980, width * 0.9);
  const panelH = min(370, height * 0.52);
  const cx = width * 0.5;
  const cy = height * 0.36;
  const colY = cy + 26;
  const colW = panelW * 0.22;
  const colH = panelH * 0.46;
  const gap = panelW * 0.29;
  return {
    panel: { x: cx, y: cy, w: panelW, h: panelH },
    cols: [
      { key: "month", x: cx - gap, y: colY, w: colW, h: colH },
      { key: "day", x: cx, y: colY, w: colW * 0.8, h: colH },
      { key: "year", x: cx + gap, y: colY, w: colW, h: colH }
    ],
    go: { x: cx + panelW * 0.34, y: cy + panelH * 0.34, w: 120, h: 52 },
    close: { x: cx + panelW * 0.46, y: cy - panelH * 0.42, w: 32, h: 32 }
  };
}

function drawPickerArrow(x, y, up = true) {
  stroke(0, 0, 0, 240);
  strokeWeight(6);
  noFill();
  const s = 22;
  if (up) {
    line(x - s, y + s * 0.45, x, y - s * 0.45);
    line(x + s, y + s * 0.45, x, y - s * 0.45);
  } else {
    line(x - s, y - s * 0.45, x, y + s * 0.45);
    line(x + s, y - s * 0.45, x, y + s * 0.45);
  }
}

function drawPickDayOverlay() {
  const ui = getPickUiLayout();
  noStroke();
  fill(245, 245, 245, 165);
  rect(width / 2, height / 2, width, height);

  noFill();
  stroke(0, 0, 0, 70);
  strokeWeight(2.2);
  rect(ui.panel.x, ui.panel.y, ui.panel.w, ui.panel.h, 24);

  textAlign(LEFT, TOP);
  textFont(handFont || uiFont || "Georgia");
  fill(0, 0, 0, 245);
  textSize(min(42, width * 0.05));
  text("Pick a day", ui.panel.x - ui.panel.w * 0.44, ui.panel.y - ui.panel.h * 0.44);

  for (const col of ui.cols) {
    const slotTop = col.y - col.h * 0.30;
    const slotBottom = col.y + col.h * 0.30;
    const valueY = (slotTop + slotBottom) * 0.5 - col.h * 0.015;
    const upY = slotTop - col.h * 0.36;
    const downY = slotBottom + col.h * 0.36;
    if (col.key !== "year") {
      drawPickerArrow(col.x, upY, true);
      drawPickerArrow(col.x, downY, false);
    }

    stroke(0, 0, 0, 72);
    strokeWeight(8);
    line(col.x - col.w * 0.48, slotTop, col.x + col.w * 0.48, slotTop);
    line(col.x - col.w * 0.48, slotBottom, col.x + col.w * 0.48, slotBottom);

    noStroke();
    fill(0, 0, 0, 245);
    textAlign(CENTER, CENTER);
    textSize(col.key === "month" ? min(52, col.w * 0.31) : min(68, col.w * 0.42));
    if (col.key === "month") text(PICK_MONTHS[pickState.month], col.x, valueY);
    if (col.key === "day") text(nf(pickState.day, 2), col.x, valueY);
    if (col.key === "year") text("2025", col.x, valueY);
  }

  textAlign(CENTER, CENTER);
  textFont(handFont || uiFont || "Georgia");
  textSize(38);
  noFill();
  stroke(0, 0, 0, 210);
  strokeWeight(2.6);
  rect(ui.go.x, ui.go.y, ui.go.w, ui.go.h, 16);
  noStroke();
  fill(0, 0, 0, 245);
  const goY = ui.go.y - (textDescent() - textAscent()) * 0.06;
  text("Go", ui.go.x, goY);

  stroke(0, 0, 0, 235);
  strokeWeight(4);
  line(ui.close.x - 9, ui.close.y - 9, ui.close.x + 9, ui.close.y + 9);
  line(ui.close.x - 9, ui.close.y + 9, ui.close.x + 9, ui.close.y - 9);
}

function handlePickUiClick(px, py) {
  const ui = getPickUiLayout();
  if (isInRect(px, py, ui.close)) {
    pickState.open = false;
    return;
  }
  if (isInRect(px, py, ui.go)) {
    startPickScan();
    return;
  }

  for (const col of ui.cols) {
    if (col.key === "year") continue;
    const upRect = { x: col.x, y: col.y - col.h * 0.63, w: 56, h: 48 };
    const downRect = { x: col.x, y: col.y + col.h * 0.63, w: 56, h: 48 };
    if (isInRect(px, py, upRect)) {
      if (col.key === "month") stepMonth(1);
      if (col.key === "day") stepDay(1);
      return;
    }
    if (isInRect(px, py, downRect)) {
      if (col.key === "month") stepMonth(-1);
      if (col.key === "day") stepDay(-1);
      return;
    }
  }
}

function drawDoodleCursor() {
  const r = hovered ? 13 : 11;

  push();
  translate(mouseX, mouseY);
  noFill();
  stroke(0, 0, 0, 230);
  strokeWeight(3.2);
  line(-r, -r, r, r);
  line(-r, r, r, -r);
  pop();
}




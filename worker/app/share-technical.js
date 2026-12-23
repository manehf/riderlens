/* Public share motion lab. No app credentials or third-party chart runtime. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const lab = $('motionLab');
  if (!lab) return;
  const endpoint = `/s/${encodeURIComponent(lab.dataset.shareId)}/technical`;
  let data = null, index = 0, playing = false, raf = 0, clockStart = 0, timeStart = 0;
  let pollTimer = 0, activeRequest = false, lastPollStarted = 0, chartGeometry = null;
  const canvas = $('motionCanvas'), ctx = canvas.getContext('2d'), movie = $('motionVideo');
  const format = (value, digits = 1) => Number.isFinite(value) ? value.toFixed(digits) : '—';
  const title = (name) => name.replaceAll('_', ' ').replace(/\b\w/g, (c) => c.toUpperCase());
  const jointName = () => $('motionJoint').value;
  const videoMode = () => $('motionDisplay').value === 'video';
  const frame = () => data.frames[index];

  function setView(technical) {
    pause();
    $('clip').pause();
    lab.hidden = !technical;
    $('simplePlayer').hidden = technical;
    $('watchTab').setAttribute('aria-pressed', String(!technical));
    $('technicalTab').setAttribute('aria-pressed', String(technical));
    const url = new URL(location.href);
    if (technical) url.searchParams.set('view', 'technical'); else url.searchParams.delete('view');
    history.replaceState(null, '', url);
    clearTimeout(pollTimer);
    if (technical && !data) { lastPollStarted = Date.now(); checkStatus(); }
    if (technical && data) render();
  }
  $('watchTab').addEventListener('click', () => setView(false));
  $('technicalTab').addEventListener('click', () => setView(true));

  function message(text, action = null, progress = null) {
    $('labStatus').textContent = text;
    $('generateMotion').hidden = !action;
    $('generateMotion').textContent = action || 'Generate analysis';
    $('labProgress').hidden = progress === null;
    if (progress !== null) $('labProgress').value = progress;
  }
  async function request(method) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 20000);
    try {
      const response = await fetch(endpoint, { method, signal: controller.signal, cache: 'no-store' });
      const result = await response.json();
      if (!response.ok) throw new Error(result.detail || result.message || 'The server is unavailable. Please retry.');
      return result;
    } finally { clearTimeout(timeout); }
  }
  async function checkStatus() {
    if (activeRequest || lab.hidden) return;
    activeRequest = true;
    try {
      const result = await request('GET');
      if (result.status === 'ready' && result.data) { load(result.data); return; }
      if (result.status === 'queued' || result.status === 'processing') {
        message(result.status === 'queued' ? 'Waiting for the analysis server…' : `Tracking joints… ${result.progress || 0}%`, null, result.progress || 0);
        if (Date.now() - lastPollStarted < 600000) pollTimer = setTimeout(checkStatus, 3000);
        else message('Analysis is taking longer than expected. Check again in a moment.', 'Check analysis');
      } else if (result.status === 'failed') message(result.message, 'Retry analysis');
      else message('Generate joint positions and experimental motion graphs from this shared video. Processing can take a few minutes; the result is saved for everyone with this link.', 'Generate analysis');
    } catch (error) { message(error.name === 'AbortError' ? 'The server took too long to respond. Please retry.' : error.message, 'Check analysis'); }
    finally { activeRequest = false; }
  }
  $('generateMotion').addEventListener('click', async () => {
    if (activeRequest) return;
    if ($('generateMotion').textContent === 'Check analysis') { lastPollStarted = Date.now(); checkStatus(); return; }
    activeRequest = true;
    $('generateMotion').disabled = true;
    try {
      await request('POST');
      message('Preparing technical analysis…', null, 0);
      lastPollStarted = Date.now();
      pollTimer = setTimeout(checkStatus, 500);
    } catch (error) { message(error.name === 'AbortError' ? 'The request timed out. Check whether analysis started.' : error.message, 'Check analysis'); }
    finally { activeRequest = false; $('generateMotion').disabled = false; }
  });

  function load(result) {
    if (!result.frames?.length || !result.width || !result.height) {
      message('No readable frames were found in this clip.', 'Check analysis'); return;
    }
    data = result;
    $('labLoading').hidden = true;
    $('labWorkspace').hidden = false;
    $('motionJoint').replaceChildren(...data.joints.map((name) => {
      const option = document.createElement('option'); option.value = name; option.textContent = title(name); return option;
    }));
    $('motionJoint').value = 'left_knee';
    $('motionTimeRange').max = String(data.frames.length - 1);
    canvas.width = Math.min(960, data.width);
    canvas.height = Math.round(canvas.width * data.height / data.width);
    $('motionSourceNote').textContent = data.sourceKind === 'clean_video'
      ? 'Source: original shared clip. These are model estimates; inspect tracking before using the data.'
      : 'Source: shared video, which may already contain a skeleton overlay. Re-analysis of this video can be less reliable than analysis of the original footage. Inspect tracking before using the data.';
    $('motionMethodNote').textContent = `${data.frames.length} analyzed frames · source ${format(data.sourceFps, 2)} fps · ${data.timestampBasis === 'presentation_timestamps' ? 'video presentation timestamps' : 'frame-rate timestamp fallback'} · confidence threshold ${data.method.confidenceThreshold}. Centering the skeleton only changes its display; exports and graphs remain in image coordinates.`;
    render();
  }
  function nearest(t) {
    let lo = 0, hi = data.frames.length - 1;
    while (lo < hi) { const mid = Math.floor((lo + hi) / 2); if (data.frames[mid].t < t) lo = mid + 1; else hi = mid; }
    return lo > 0 && t - data.frames[lo - 1].t < data.frames[lo].t - t ? lo - 1 : lo;
  }
  function pause() {
    playing = false; cancelAnimationFrame(raf); movie.pause(); $('motionPlay').textContent = 'Play';
  }
  function seek(next) {
    pause(); if (!data) return;
    index = Math.max(0, Math.min(data.frames.length - 1, next));
    if (videoMode()) { ensureMovie(); movie.currentTime = frame().t; }
    render();
  }
  function ensureMovie() {
    if (!movie.getAttribute('src')) movie.src = $('clip').getAttribute('src');
  }
  function tick(now) {
    if (!playing || !data) return;
    const time = videoMode() ? movie.currentTime : timeStart + (now - clockStart) / 1000 * Number($('motionSpeed').value);
    const next = nearest(time);
    if (next !== index) { index = next; render(); }
    if (time >= data.duration || (videoMode() && movie.ended)) { seek(data.frames.length - 1); return; }
    raf = requestAnimationFrame(tick);
  }
  $('motionPlay').addEventListener('click', async () => {
    if (!data) return;
    if (playing) { pause(); return; }
    if (index >= data.frames.length - 1) index = 0;
    playing = true; $('motionPlay').textContent = 'Pause';
    timeStart = frame().t; clockStart = performance.now();
    if (videoMode()) {
      ensureMovie(); movie.currentTime = frame().t; movie.playbackRate = Number($('motionSpeed').value);
      try { await movie.play(); } catch { pause(); $('chartNote').textContent = 'Video playback is unavailable. Skeleton-only mode works independently.'; return; }
      if (!playing) { movie.pause(); return; }
    }
    render(); raf = requestAnimationFrame(tick);
  });
  movie.addEventListener('error', () => { pause(); $('chartNote').textContent = 'Video unavailable. You can still use the skeleton and graphs.'; });
  $('motionPrevious').addEventListener('click', () => seek(index - 1));
  $('motionNext').addEventListener('click', () => seek(index + 1));
  $('motionTimeRange').addEventListener('input', (event) => seek(Number(event.target.value)));
  $('motionSpeed').addEventListener('change', pause);
  $('motionJoint').addEventListener('change', render);
  $('motionMetric').addEventListener('change', render);
  $('motionTrail').addEventListener('change', render);
  $('motionCenter').addEventListener('change', render);
  $('motionDisplay').addEventListener('change', () => {
    pause();
    movie.hidden = !videoMode();
    $('motionStage').hidden = $('motionDisplay').value === 'graphs';
    document.querySelector('.lab-grid').classList.toggle('graphs-only', $('motionDisplay').value === 'graphs');
    $('motionCenter').disabled = videoMode();
    if (videoMode()) { ensureMovie(); movie.currentTime = frame().t; }
    render();
  });

  function drawSkeleton() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const row = frame(), scale = canvas.width / data.width;
    const centered = $('motionCenter').checked && !videoMode();
    let dx = 0, dy = 0;
    const hips = [row.joints.left_hip, row.joints.right_hip].filter((p) => p.x !== null);
    if (centered && hips.length) {
      dx = data.width / 2 - hips.reduce((sum, p) => sum + p.x, 0) / hips.length;
      dy = data.height / 2 - hips.reduce((sum, p) => sum + p.y, 0) / hips.length;
    }
    const screen = (p) => [(p.x + dx) * scale, (data.height - p.y - dy) * scale];
    $('stageLabel').textContent = centered ? 'SKELETON / CENTERED ON HIPS' : videoMode() ? 'VIDEO / JOINT TRACKING' : 'SKELETON / IMAGE POSITION';
    if ($('motionTrail').checked) {
      ctx.beginPath(); let connected = false;
      for (let i = Math.max(0, index - 90); i <= index; i++) {
        const past = data.frames[i], p = past.joints[jointName()];
        if (past.t < row.t - 1 || p.x === null || (i && past.t - data.frames[i - 1].t > .2)) { connected = false; continue; }
        const [x, y] = screen(p);
        if (connected) ctx.lineTo(x, y); else ctx.moveTo(x, y);
        connected = true;
      }
      ctx.strokeStyle = '#52dfff'; ctx.lineWidth = 2; ctx.stroke();
    }
    ctx.lineWidth = 3; ctx.lineCap = 'round';
    for (const [a, b] of data.edges) {
      const p = row.joints[a], q = row.joints[b]; if (p.x === null || q.x === null) continue;
      ctx.beginPath(); ctx.moveTo(...screen(p)); ctx.lineTo(...screen(q));
      ctx.strokeStyle = a.startsWith('left') ? '#b6ff2e' : '#d6e6cd'; ctx.stroke();
    }
    let visible = 0;
    for (const [name, p] of Object.entries(row.joints)) {
      if (p.x === null) continue; visible++;
      const [x, y] = screen(p), selected = name === jointName();
      ctx.beginPath(); ctx.arc(x, y, selected ? 7 : 3.5, 0, Math.PI * 2);
      ctx.fillStyle = selected ? '#52dfff' : '#b6ff2e'; ctx.fill();
      ctx.strokeStyle = '#101811'; ctx.lineWidth = 1.5; ctx.stroke();
    }
    if (!visible) {
      ctx.fillStyle = '#c0ceb6'; ctx.font = '14px sans-serif'; ctx.textAlign = 'center';
      ctx.fillText('No reliable pose at this moment', canvas.width / 2, canvas.height / 2);
    }
  }
  const NS = 'http://www.w3.org/2000/svg';
  function svgNode(tag, attrs, text) {
    const node = document.createElementNS(NS, tag);
    for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
    if (text !== undefined) node.textContent = text;
    return node;
  }
  function chartValue(row) {
    const metric = $('motionMetric').value;
    return metric === 'angle' ? row.angles[jointName()] ?? null : row.joints[jointName()][metric];
  }
  function drawChart() {
    const chart = $('motionChart'), metric = $('motionMetric').value;
    const chartWidth = Math.max(320, Math.min(900, chart.clientWidth || 900));
    const left = 64, right = chartWidth - 18;
    chart.setAttribute('viewBox', `0 0 ${chartWidth} 260`);
    const values = data.frames.map(chartValue), valid = values.filter(Number.isFinite);
    chart.replaceChildren();
    const units = { x:'px', y:'px', speed:'px/s', acceleration:'px/s²', angle:'°' }[metric];
    chart.setAttribute('aria-label', `${title(jointName())}: ${metric} over time in ${units}`);
    if (!valid.length) {
      chart.append(svgNode('text', {x:chartWidth / 2,y:130,'text-anchor':'middle',fill:'#60685f','font-size':12}, metric === 'angle' ? 'Choose an elbow, knee or hip.' : 'Not enough reliable observations.'));
      $('chartNote').textContent = 'No values are available for the selected joint and measurement.';
      chartGeometry = null; return;
    }
    let min = Math.min(...valid), max = Math.max(...valid);
    const padding = Math.max((max - min) * .12, 1); min -= padding; max += padding;
    const x = (t) => left + t / Math.max(data.duration, .001) * (right - left);
    const y = (v) => 214 - (v - min) / (max - min) * 185;
    for (let i = 0; i < 4; i++) {
      const value = min + (max - min) * i / 3;
      chart.append(svgNode('line', {x1:left,x2:right,y1:y(value),y2:y(value),stroke:'#e8ede3'}));
      chart.append(svgNode('text', {x:left - 10,y:y(value)+4,'text-anchor':'end',fill:'#60685f','font-size':12}, format(value, Math.abs(value) < 10 ? 1 : 0)));
    }
    const ticks = chartWidth < 500 ? 2 : 4;
    for (let i = 0; i <= ticks; i++) {
      const t = data.duration * i / ticks;
      chart.append(svgNode('text', {x:x(t),y:244,'text-anchor':i === ticks ? 'end' : 'middle',fill:'#60685f','font-size':12}, `${format(t, 2)}s`));
    }
    chart.append(svgNode('text', {x:left,y:16,fill:'#60685f','font-size':11}, units));
    let path = '', connected = false;
    const maxGap = 1.8 * data.sampleStride / data.sourceFps;
    values.forEach((value, i) => {
      if (!Number.isFinite(value)) { connected = false; return; }
      if (i && data.frames[i].t - data.frames[i - 1].t > maxGap) connected = false;
      path += `${connected ? 'L' : 'M'}${x(data.frames[i].t).toFixed(2)},${y(value).toFixed(2)} `;
      connected = true;
    });
    chart.append(svgNode('path', {d:path,fill:'none',stroke:'#2e7d32','stroke-width':2.5,'stroke-linejoin':'round'}));
    chart.append(svgNode('line', {x1:x(frame().t),x2:x(frame().t),y1:24,y2:218,stroke:'#18839a','stroke-width':1.5,'stroke-dasharray':'4 3'}));
    if (Number.isFinite(values[index])) chart.append(svgNode('circle', {cx:x(frame().t),cy:y(values[index]),r:5,fill:'#18839a'}));
    chartGeometry = {left,right,width:chartWidth};
    $('chartNote').textContent = `${title(jointName())} · ${format(values[index])} ${units} at ${format(frame().t, 3)} s. Select a point on the graph to inspect that moment. Gaps indicate unavailable data.`;
  }
  $('motionChart').addEventListener('pointerdown', (event) => {
    if (!chartGeometry) return;
    const rect = event.currentTarget.getBoundingClientRect();
    const x = (event.clientX - rect.left) / rect.width * chartGeometry.width;
    seek(nearest(Math.max(0, Math.min(1, (x - chartGeometry.left) / (chartGeometry.right - chartGeometry.left))) * data.duration));
  });
  function render() {
    if (!data) return;
    const p = frame().joints[jointName()];
    $('motionTimeRange').value = String(index);
    $('motionTime').textContent = `${format(frame().t, 3)} / ${format(data.duration, 3)} s`;
    $('jointTitle').textContent = title(jointName()).toUpperCase();
    $('valueX').textContent = format(p.x); $('valueY').textContent = format(p.y);
    $('valueSpeed').textContent = format(p.speed); $('valueAcceleration').textContent = format(p.acceleration);
    const coverage = data.frames.filter((row) => row.joints[jointName()].x !== null).length / data.frames.length;
    $('jointQuality').textContent = `${p.status === 'detected' ? `Confidence ${format(p.confidence * 100, 0)}%` : `Tracking ${p.status} · measurements omitted`} · ${format(coverage * 100, 0)}% usable frames`;
    drawSkeleton(); drawChart();
  }

  function download(name, content, type) {
    const url = URL.createObjectURL(new Blob([content], {type}));
    const a = document.createElement('a'); a.href = url; a.download = name; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    $('exportStatus').textContent = `Exported ${name}`;
  }
  $('motionCsv').addEventListener('click', () => {
    if (!data) return;
    const rows = [[
      'time_s','source_frame','joint','x_px','y_px_from_bottom','confidence','status',
      'smoothed_x_px','smoothed_y_px','vx_px_s','vy_px_s','speed_px_s','ax_px_s2','ay_px_s2','acceleration_px_s2','joint_angle_deg',
      'image_width_px','image_height_px','timestamp_basis','source_kind','derivative_method','confidence_threshold',
    ]];
    for (const row of data.frames) for (const name of data.joints) {
      const p = row.joints[name];
      rows.push([row.t,row.frame,name,p.x,p.y,p.confidence,p.status,p.smoothX,p.smoothY,p.vx,p.vy,p.speed,p.ax,p.ay,p.acceleration,row.angles[name] ?? '',data.width,data.height,data.timestampBasis,data.sourceKind,'centered_quadratic_7_samples',data.method.confidenceThreshold]);
    }
    const csv = rows.map((row) => row.map((value) => value == null ? '' : `"${String(value).replaceAll('"','""')}"`).join(',')).join('\r\n');
    download(`riderlens-${lab.dataset.shareId}-motion.csv`, '\uFEFF' + csv, 'text/csv;charset=utf-8');
  });
  $('motionJson').addEventListener('click', () => { if (data) download(`riderlens-${lab.dataset.shareId}-motion.json`, JSON.stringify(data, null, 2), 'application/json'); });
  $('motionLink').addEventListener('click', async () => {
    const url = new URL(location.href); url.searchParams.set('view','technical');
    try { await navigator.clipboard.writeText(url.href); $('exportStatus').textContent = 'Technical-view link copied.'; }
    catch { $('exportStatus').textContent = `Technical-view link: ${url.href}`; }
  });
  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('resize', () => { if (data && !lab.hidden) drawChart(); });
  window.addEventListener('pagehide', () => { pause(); clearTimeout(pollTimer); });
  if (new URL(location.href).searchParams.get('view') === 'technical') setView(true);
})();

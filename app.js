'use strict';
var C = window.VocalCore;
var $ = function (id) { return document.getElementById(id); };

/* ---------- 설정 (B10 표기 · B11 A4 · B4 지연/제외 · 호흡 패턴) ---------- */
var SETTINGS_KEY = 'jhpVocalSettings';
var settings = { notation: 'name', a4: 440, delayMs: 0, guideExclude: 0, noiseBaseline: 0,
  breath: { inSec: 4, holdSec: 0, outSec: 6, reps: 6, vibrate: 0 } };
try { Object.assign(settings, JSON.parse(localStorage.getItem(SETTINGS_KEY)) || {}); } catch (e) {}
function saveSettings() {
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  markSyncDirty();
}
function markSyncDirty() { if (window.__vocalMarkDirty) window.__vocalMarkDirty(); }
function fmtNote(midi, freq) { return C.formatNote(midi, settings.notation, freq, settings.a4); }

/* ---------- 탭 ---------- */
document.querySelectorAll('.tabs button').forEach(function (btn) {
  btn.addEventListener('click', function () {
    if (btn.classList.contains('active')) return;
    stopAllSound(); // 이전 메뉴에서 나던 소리는 전환 즉시 전부 정지 (마이크는 유지)
    document.querySelectorAll('.tabs button').forEach(function (b) { b.classList.toggle('active', b === btn); });
    document.querySelectorAll('.panel').forEach(function (p) {
      p.classList.toggle('active', p.id === 'tab-' + btn.dataset.tab);
    });
  });
});

/* ---------- 오디오 컨텍스트 / 가이드 톤 ---------- */
var audioCtx = null;
function ctx() {
  if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  if (audioCtx.state === 'suspended') audioCtx.resume();
  return audioCtx;
}
/* 소리 정지 장치: 재생 중인 오실레이터를 전부 추적하고, generation 토큰으로
   예약된 타이머/콜백이 정지 뒤에 소리를 다시 내지 못하게 막는다. */
var soundGate = C.createGenerationGate();
var guideToneUntil = 0; // B4 가이드음 구간 제외 판정용
var liveTones = new Set(); // {osc, gain}
var abAudios = new Set(); // A/B 비교 재생용 Audio 요소 (DOM에 없음)
function trackTone(osc, gain) {
  var entry = { osc: osc, gain: gain };
  liveTones.add(entry);
  osc.onended = function () {
    liveTones.delete(entry);
    try { osc.disconnect(); } catch (e) {}
  };
}
function stopLiveTones() {
  liveTones.forEach(function (entry) {
    try {
      entry.gain.gain.cancelScheduledValues(audioCtx.currentTime);
      entry.gain.gain.setValueAtTime(0, audioCtx.currentTime);
    } catch (e) {}
    try { entry.osc.stop(); } catch (e) {}
    try { entry.osc.disconnect(); } catch (e) {}
  });
  liveTones.clear();
}
function stopPlaybackAudios() {
  document.querySelectorAll('audio').forEach(function (a) {
    a.pause();
    try { a.currentTime = 0; } catch (e) {}
  });
  abAudios.forEach(function (a) {
    a.pause();
    try { a.currentTime = 0; } catch (e) {}
  });
}
// 가이드 톤·스케일·메트로놈·녹음 재생을 전부 정지하고 버튼 상태를 초기화한다.
// 마이크(피치 표시)는 끄지 않는다. humState 등은 아래에서 선언되는 var라
// 로드 직후 호출돼도 undefined 체크로 안전하다.
function stopAllSound(opts) {
  soundGate.invalidate();
  if (typeof humState !== 'undefined' && humState) humState.stop();
  if (typeof glideState !== 'undefined' && glideState) glideState.stop();
  if (typeof yaState !== 'undefined' && yaState) yaState.stop();
  stopStaccato();
  if (typeof stopToolsPlayers === 'function') stopToolsPlayers();
  stopLiveTones();
  stopPlaybackAudios();
  if (typeof stopTracks === 'function') stopTracks();
  if (opts && opts.suspend && audioCtx && audioCtx.state === 'running') {
    audioCtx.suspend().catch(function () {});
  }
}
// 백그라운드로 가면 소리를 전부 끊고 컨텍스트까지 멈춘다. 돌아와도 자동 재개하지
// 않으며, 재생 버튼을 다시 누르면 ctx()가 resume한다. 마이크가 켜져 있으면
// 피치 표시를 위해 컨텍스트만 깨운다(소리는 나지 않는다).
document.addEventListener('visibilitychange', function () {
  if (document.hidden) stopAllSound({ suspend: true });
  else if (micStream && audioCtx && audioCtx.state === 'suspended') audioCtx.resume().catch(function () {});
});
window.addEventListener('pagehide', function () { stopAllSound({ suspend: true }); });
// 피아노풍 합성음: 기본음 + 배음, 감쇠 엔벨로프
function playTone(midi, durSec, when) {
  var ac = ctx();
  var t = when || ac.currentTime;
  var freq = C.midiToFreq(midi, settings.a4);
  guideToneUntil = Math.max(guideToneUntil, performance.now() + ((t - ac.currentTime) + durSec) * 1000);
  var gain = ac.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.5, t + 0.01);
  gain.gain.exponentialRampToValueAtTime(0.18, t + Math.min(0.6, durSec * 0.5));
  gain.gain.setValueAtTime(0.18, t + Math.max(0.6, durSec - 0.15));
  gain.gain.linearRampToValueAtTime(0, t + durSec);
  gain.connect(ac.destination);
  [[1, 1], [2, 0.45], [3, 0.18], [4, 0.07]].forEach(function (h) {
    var osc = ac.createOscillator();
    osc.type = 'sine';
    osc.frequency.value = freq * h[0];
    var g = ac.createGain();
    g.gain.value = h[1];
    osc.connect(g); g.connect(gain);
    trackTone(osc, gain);
    osc.start(t); osc.stop(t + durSec + 0.05);
  });
}
function playClick(accent, when) {
  var ac = ctx();
  var t = when || ac.currentTime;
  var osc = ac.createOscillator();
  var g = ac.createGain();
  osc.frequency.value = accent ? 1560 : 1040;
  g.gain.setValueAtTime(accent ? 0.5 : 0.3, t);
  g.gain.exponentialRampToValueAtTime(0.001, t + 0.07);
  osc.connect(g); g.connect(ac.destination);
  trackTone(osc, g);
  osc.start(t); osc.stop(t + 0.09);
}

/* ---------- 마이크 / 피치 감지 ---------- */
var micStream = null, analyser = null, micBuf = null, micSource = null;
var micEnabling = false, micOffPending = false, pitchRafId = null;
var currentPitch = null, currentLevel = 0, currentClarity = null, currentPeak = 0;
var pitchListeners = [];

function micError(msg) {
  var el = $('micMsg');
  el.textContent = msg;
  el.hidden = !msg;
}
function updateMicStatus() {
  var el = $('micStatus');
  if (!el) return;
  if (!micStream) { el.hidden = true; return; }
  el.hidden = false;
  var clip = currentPeak >= 0.98;
  el.classList.toggle('warn', clip);
  el.textContent = clip ? '⚠ 입력이 너무 큽니다 (클리핑) — 마이크와 거리를 두세요'
    : '마이크 입력 정상 · 피크 ' + Math.round(currentPeak * 100) + '%' +
      (currentClarity !== null ? ' · 피치 신뢰도 ' + Math.round(currentClarity * 100) + '%' : '');
}
async function enableMic() {
  if (micStream) return true;
  if (micEnabling || micOffPending) return false;
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
    micError('이 브라우저에서는 마이크를 쓸 수 없습니다. HTTPS 주소에서 Chrome 등 최신 브라우저로 열어주세요.');
    return false;
  }
  micEnabling = true;
  try {
    micStream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
    });
  } catch (e) {
    micEnabling = false;
    micError('마이크 권한이 거부됐습니다. 브라우저 주소창의 사이트 설정에서 마이크를 허용한 뒤 다시 눌러주세요. 가이드 톤과 메트로놈은 마이크 없이도 재생됩니다.');
    return false;
  }
  micEnabling = false;
  micError('');
  var ac = ctx();
  micSource = ac.createMediaStreamSource(micStream);
  analyser = ac.createAnalyser();
  analyser.fftSize = 4096;
  micSource.connect(analyser);
  micBuf = new Float32Array(analyser.fftSize);
  $('micBtn').textContent = '마이크 끄기';
  $('micBtn').classList.add('on');
  updateMicStatus();
  if (pitchRafId === null) pitchRafId = requestAnimationFrame(pitchLoop);
  return true;
}
function finishDisableMic() {
  if (pitchRafId !== null) cancelAnimationFrame(pitchRafId);
  pitchRafId = null;
  if (micStream) micStream.getTracks().forEach(function (t) { t.stop(); });
  if (micSource) { try { micSource.disconnect(); } catch (e) {} }
  micStream = null; micSource = null; analyser = null; micBuf = null;
  currentPitch = null; currentLevel = 0; currentClarity = null; currentPeak = 0;
  updateMicStatus();
  pitchListeners.forEach(function (fn) { fn(null, 0, {}); });
  $('micBtn').textContent = '마이크 켜기';
  $('micBtn').classList.remove('on');
}
function disableMic() {
  if (!micStream || micOffPending) return;
  // 녹음 중이면 녹음을 먼저 안전하게 종료·저장한 뒤 마이크를 끈다 (onstop에서 마무리)
  if (typeof recorder !== 'undefined' && recorder && recorder.state === 'recording') {
    micOffPending = true;
    recorder.stop();
    return;
  }
  finishDisableMic();
}
$('micBtn').addEventListener('click', function () {
  if (micStream) disableMic();
  else enableMic();
});

var lastPitchAt = 0;
function pitchLoop(ts) {
  if (!analyser || !micStream) { pitchRafId = null; return; }
  pitchRafId = requestAnimationFrame(pitchLoop);
  analyser.getFloatTimeDomainData(micBuf);
  currentLevel = C.rms(micBuf);
  currentPeak = 0;
  for (var i = 0; i < micBuf.length; i++) { var av = Math.abs(micBuf[i]); if (av > currentPeak) currentPeak = av; }
  // 피치 계산은 약 60ms 간격 (autocorrelation 부하 조절)
  if (ts - lastPitchAt > 60) {
    lastPitchAt = ts;
    var det = C.detectPitchDetailed(micBuf, audioCtx.sampleRate);
    currentPitch = det ? det.freq : null;
    currentClarity = det ? det.clarity : null;
    // B7 소음 기준선보다 작은 입력은 음정으로 보지 않는다
    if (settings.noiseBaseline && currentLevel < settings.noiseBaseline) { currentPitch = null; currentClarity = null; }
    // B4 가이드음 구간 제외 옵션
    if (settings.guideExclude && performance.now() < guideToneUntil) { currentPitch = null; }
    if (typeof onPitchSample === 'function') onPitchSample(currentPitch, ts);
  }
  updateMicStatus();
  pitchListeners.forEach(function (fn) { fn(currentPitch, currentLevel, { clarity: currentClarity, peak: currentPeak, ts: ts }); });
}

/* ---------- 피치 표시 공통 ---------- */
function makePitchView(nowId, hzId, centsId, needleId, getTarget) {
  return function (pitch) {
    var target = getTarget();
    if (!pitch) {
      $(nowId).textContent = '–';
      $(hzId).textContent = micStream ? '소리를 내면 음이 표시됩니다' : '마이크를 켜면 음이 표시됩니다';
      $(centsId).textContent = target ? '목표음 ' + fmtNote(target) : '목표음 –';
      $(needleId).style.left = 'calc(50% - 6px)';
      $(needleId).classList.remove('in-tune');
      return;
    }
    var midi = C.freqToMidi(pitch, settings.a4);
    $(nowId).textContent = fmtNote(midi, pitch) + (settings.notation === 'name' ? ' ' + C.midiToSolfege(midi) : '');
    $(hzId).textContent = Math.round(pitch) + ' Hz';
    if (target) {
      var cents = C.centsBetween(pitch, target, settings.a4);
      var clamped = Math.max(-100, Math.min(100, cents));
      $(needleId).style.left = 'calc(' + (50 + clamped / 2) + '% - 6px)';
      $(needleId).classList.toggle('in-tune', Math.abs(cents) <= 25);
      $(centsId).textContent = '목표음 ' + fmtNote(target) + ' · ' +
        (cents === 0 ? '정확' : (cents > 0 ? '+' : '') + cents + '센트');
    } else {
      $(centsId).textContent = '목표음 –';
    }
  };
}

/* ---------- 스케일 재생 공통 (허밍 / 스케일) ---------- */
function fillRootSelect(sel, defaultMidi) { fillNoteSelect(sel, 41, 55, defaultMidi); } // F2 ~ G3
function fillNoteSelect(sel, minMidi, maxMidi, defaultMidi) {
  for (var m = minMidi; m <= maxMidi; m++) {
    var opt = document.createElement('option');
    opt.value = m;
    opt.textContent = C.midiToName(m) + ' ' + C.midiToSolfege(m) + ' · ' + (Math.floor(m / 12) - 4) + '옥타브';
    if (m === defaultMidi) opt.selected = true;
    sel.appendChild(opt);
  }
}
function renderNotes(container, notes, onTap) {
  container.innerHTML = '';
  notes.forEach(function (midi, i) {
    var d = document.createElement('div');
    d.className = 'note';
    d.innerHTML = fmtNote(midi) + '<small>' + C.midiToName(midi) + '</small>';
    d.addEventListener('click', function () { onTap(midi, i); });
    container.appendChild(d);
  });
}

function makeScalePlayer(cfg) {
  var state = { playing: false, timers: [], target: null, levels: [], repeats: 0 };
  function notes() { return C.scaleNotes(parseInt($(cfg.rootId).value, 10), 1); }
  function refresh() {
    renderNotes($(cfg.notesId), notes(), function (midi) {
      state.target = midi;
      playTone(midi, 1.6);
      highlight(notes().indexOf(midi));
    });
  }
  function highlight(idx) {
    Array.prototype.forEach.call($(cfg.notesId).children, function (el, i) {
      el.classList.toggle('target', i === idx);
    });
  }
  function stop() {
    state.timers.forEach(clearTimeout);
    state.timers = [];
    state.playing = false;
    state.target = null;
    state.repeats = 0;
    stopLiveTones(); // 지금 울리는 음도 즉시 끊는다
    $(cfg.playId).disabled = false;
    $(cfg.stopId).disabled = true;
    Array.prototype.forEach.call($(cfg.notesId).children, function (el) { el.classList.remove('target'); });
  }
  async function play() {
    if (state.playing) return;
    var token = soundGate.next();
    await enableMic(); // 실패해도 가이드 재생은 진행
    if (!soundGate.isCurrent(token)) return; // 기다리는 사이 탭 전환/백그라운드로 정지됨
    ctx();
    var list = notes();
    var stepMs = parseInt($(cfg.tempoId).value, 10);
    state.playing = true;
    $(cfg.playId).disabled = true;
    $(cfg.stopId).disabled = false;
    list.forEach(function (midi, i) {
      state.timers.push(setTimeout(function () {
        if (!soundGate.isCurrent(token)) return;
        if (cfg.onNoteEnd && i > 0) cfg.onNoteEnd(state.levels);
        state.levels = [];
        state.target = midi;
        highlight(i);
        playTone(midi, stepMs / 1000);
      }, i * stepMs));
    });
    state.timers.push(setTimeout(function () {
      if (!soundGate.isCurrent(token)) return;
      if (cfg.onNoteEnd) cfg.onNoteEnd(state.levels);
      var shift = cfg.shiftId ? parseInt($(cfg.shiftId).value, 10) : 0;
      if (shift !== 0 && state.repeats < 2) {
        var sel = $(cfg.rootId);
        var next = parseInt(sel.value, 10) + shift;
        var has = Array.prototype.some.call(sel.options, function (o) { return parseInt(o.value, 10) === next && !o.disabled; });
        if (has) {
          state.repeats++;
          sel.value = String(next);
          refresh();
          state.playing = false;
          play();
          return;
        }
      }
      state.repeats = 0;
      stop();
    }, list.length * stepMs));
  }
  $(cfg.rootId).addEventListener('change', refresh);
  $(cfg.playId).addEventListener('click', play);
  $(cfg.stopId).addEventListener('click', function () { soundGate.invalidate(); stop(); });
  state.stop = stop;
  refresh();
  return state;
}

fillRootSelect($('humRoot'), 48); // C3
fillRootSelect($('yaRoot'), 48);
var humState = makeScalePlayer({ rootId: 'humRoot', tempoId: 'humTempo', notesId: 'humNotes', playId: 'humPlay', stopId: 'humStop', shiftId: 'humShift' });
var yaState = makeScalePlayer({
  rootId: 'yaRoot', tempoId: 'yaTempo', notesId: 'yaNotes', playId: 'yaPlay', stopId: 'yaStop', shiftId: 'yaShift',
  onNoteEnd: function (levels) {
    var ratio = C.endHoldRatio(levels);
    $('yaHold').textContent = ratio === null ? '끝소리 유지 – (마이크 입력 부족)' : '끝소리 유지 ' + ratio + '%';
  }
});
var humView = makePitchView('humNow', 'humHz', 'humCents', 'humNeedle', function () { return humState.target; });
var yaView = makePitchView('yaNow', 'yaHz', 'yaCents', 'yaNeedle', function () { return yaState.target; });
var glideView = makePitchView('glideNow', 'glideHz', 'glideCents', 'glideNeedle', function () {
  return (typeof glideState !== 'undefined' && glideState) ? glideState.target : null;
});
pitchListeners.push(function (pitch, level) {
  humView(pitch); yaView(pitch); glideView(pitch);
  $('yaLevel').style.width = Math.min(100, level * 220) + '%';
  $('stLevel').style.width = Math.min(100, level * 220) + '%';
  if (yaState.playing && yaState.target) yaState.levels.push(level);
});
humView(null); yaView(null); glideView(null);


/* ---------- 허밍 글라이드(사이렌) ---------- */
fillNoteSelect($('glideRoot'), 41, 55, 47); // 기본 B2
fillNoteSelect($('glidePeak'), 60, 69, 65); // 기본 F4 (시작 음에서 약 한 옥타브 반 위)
var glideState = { playing: false, raf: null, target: null };
var GLIDE_TARGET_DEFAULT = '가이드음을 따라 올라갔다 내려오세요.';
function glideStop() {
  if (glideState.raf !== null) cancelAnimationFrame(glideState.raf);
  glideState.raf = null;
  glideState.playing = false;
  glideState.target = null;
  stopLiveTones(); // 지금 울리는 글라이드 음도 즉시 끊는다
  $('glidePlay').disabled = false;
  $('glideStop').disabled = true;
  $('glideTarget').textContent = GLIDE_TARGET_DEFAULT;
}
glideState.stop = glideStop;
async function playGlide() {
  if (glideState.playing) return;
  var token = soundGate.next();
  await enableMic(); // 실패해도 가이드 재생은 진행
  if (!soundGate.isCurrent(token)) return; // 기다리는 사이 탭 전환/백그라운드로 정지됨
  var ac = ctx();
  var startMidi = parseInt($('glideRoot').value, 10);
  var peakMidi = parseInt($('glidePeak').value, 10);
  var cycleSec = parseInt($('glideSec').value, 10);
  var reps = parseInt($('glideReps').value, 10);
  var totalSec = cycleSec * reps;
  var t = ac.currentTime + 0.05;
  var gain = ac.createGain();
  gain.gain.setValueAtTime(0, t);
  gain.gain.linearRampToValueAtTime(0.42, t + 0.15);
  gain.gain.setValueAtTime(0.42, t + Math.max(0.15, totalSec - 0.2));
  gain.gain.linearRampToValueAtTime(0, t + totalSec);
  gain.connect(ac.destination);
  [[1, 1], [2, 0.35], [3, 0.12]].forEach(function (h) {
    var osc = ac.createOscillator();
    osc.type = 'sine';
    // exponentialRamp = 로그 주파수 보간이라 미디 공간에서 일정 속도로 미끄러진다
    osc.frequency.setValueAtTime(C.midiToFreq(startMidi, settings.a4) * h[0], t);
    for (var i = 0; i < reps; i++) {
      osc.frequency.exponentialRampToValueAtTime(C.midiToFreq(peakMidi, settings.a4) * h[0], t + cycleSec * (i + 0.5));
      osc.frequency.exponentialRampToValueAtTime(C.midiToFreq(startMidi, settings.a4) * h[0], t + cycleSec * (i + 1));
    }
    var g = ac.createGain();
    g.gain.value = h[1];
    osc.connect(g); g.connect(gain);
    trackTone(osc, gain);
    osc.start(t); osc.stop(t + totalSec + 0.05);
  });
  glideState.playing = true;
  $('glidePlay').disabled = true;
  $('glideStop').disabled = false;
  var startAt = performance.now() + 50;
  function glideFrame(now) {
    if (!glideState.playing || !soundGate.isCurrent(token)) return;
    var elapsed = (now - startAt) / 1000;
    if (elapsed >= totalSec) { glideStop(); return; }
    if (elapsed >= 0) {
      var midi = C.glideMidiAt(startMidi, peakMidi, cycleSec, elapsed);
      glideState.target = midi; // 피치 오차 표시가 움직이는 목표음을 따라간다
      $('glideTarget').textContent = '목표음 ' + fmtNote(midi) + ' · ' +
        Math.round(C.midiToFreq(midi, settings.a4)) + ' Hz · ' +
        (Math.floor(elapsed / cycleSec) + 1) + '/' + reps + '회';
      glideView(currentPitch); // 마이크가 꺼져 있어도 목표음 표시를 갱신
    }
    glideState.raf = requestAnimationFrame(glideFrame);
  }
  glideState.raf = requestAnimationFrame(glideFrame);
}
$('glidePlay').addEventListener('click', playGlide);
$('glideStop').addEventListener('click', function () { soundGate.invalidate(); glideStop(); });

/* ---------- 스타카토 메트로놈 ---------- */
var stTimer = null, stBeat = 0, stCycles = 0;
function stBeats() { return C.staccatoCycle(parseInt($('stLong').value, 10)); }
function renderBeats() {
  var box = $('stBeats');
  box.innerHTML = '';
  stBeats().forEach(function (b) {
    var d = document.createElement('div');
    d.className = 'beat' + (b.accent ? ' accent' : '') + (b.long && !b.hold ? ' long' : '');
    d.innerHTML = b.label + '<small>' + (b.hold ? '길게 유지' : b.long ? '남은 숨 길게' : b.accent ? '쿵·따 강세' : '끊어서') + '</small>';
    box.appendChild(d);
  });
}
$('stLong').addEventListener('change', renderBeats);
$('stMode').addEventListener('change', function () {
  $('breathNote').hidden = $('stMode').value !== 'breath';
});
$('bpm').addEventListener('input', function () { $('bpmVal').textContent = $('bpm').value; });
renderBeats();

function stopStaccato() {
  clearTimeout(stTimer);
  stTimer = null;
  $('stPlay').disabled = false;
  $('stStop').disabled = true;
  Array.prototype.forEach.call($('stBeats').children, function (el) {
    el.classList.remove('now'); el.classList.remove('hold-now');
  });
}
function stStep(token) {
  if (!soundGate.isCurrent(token)) return;
  var beats = stBeats();
  var b = beats[stBeat % beats.length];
  if (stBeat > 0 && stBeat % beats.length === 0) {
    stCycles++;
    $('stCycle').textContent = '사이클 ' + stCycles + '회';
  }
  Array.prototype.forEach.call($('stBeats').children, function (el, i) {
    el.classList.toggle('now', i === stBeat % beats.length && !b.hold);
    el.classList.toggle('hold-now', i === stBeat % beats.length && !!b.hold);
  });
  var accentMode = $('stAccent').value;
  var isAccent = accentMode === 'every' ? !b.hold
    : accentMode === 'first' ? (stBeat % beats.length === 0)
    : accentMode === 'none' ? false : (b.accent && !b.hold);
  playClick(isAccent);
  if ($('stVibrate').value === '1' && navigator.vibrate) navigator.vibrate(isAccent ? 60 : 25);
  stBeat++;
  stTimer = setTimeout(function () { stStep(token); }, 60000 / parseInt($('bpm').value, 10));
}
$('stPlay').addEventListener('click', async function () {
  if (stTimer !== null) return;
  var token = soundGate.next();
  await enableMic();
  if (!soundGate.isCurrent(token)) return; // 기다리는 사이 탭 전환/백그라운드로 정지됨
  ctx();
  stBeat = 0; stCycles = 0;
  $('stCycle').textContent = '사이클 0회';
  $('stPlay').disabled = true;
  $('stStop').disabled = false;
  var countIn = parseInt($('stCountIn').value, 10) || 0;
  if (countIn > 0) {
    var ci = 0;
    var ciStep = function () {
      if (!soundGate.isCurrent(token)) return;
      if (ci >= countIn) { $('stCycle').textContent = '사이클 0회'; stStep(token); return; }
      $('stCycle').textContent = '카운트인 ' + (countIn - ci);
      playClick(ci === 0);
      ci++;
      stTimer = setTimeout(ciStep, 60000 / parseInt($('bpm').value, 10));
    };
    ciStep();
  } else stStep(token);
});
$('stStop').addEventListener('click', function () {
  soundGate.invalidate();
  stopStaccato();
  stopLiveTones();
});

/* ---------- 연습 기록 ---------- */
var RECORD_KEY = 'jhpVocalRecords';
function loadRecords() {
  try { return JSON.parse(localStorage.getItem(RECORD_KEY)) || []; } catch (e) { return []; }
}
function saveRecords(list) { localStorage.setItem(RECORD_KEY, JSON.stringify(list)); markSyncDirty(); if (typeof renderWeekly === 'function') renderWeekly(); }
function renderRecords() {
  var list = loadRecords();
  var today = C.todayKey();
  var todaySec = list.filter(function (r) { return r.date === today; })
    .reduce(function (s, r) { return s + r.seconds; }, 0);
  $('todaySummary').textContent = todaySec
    ? '오늘 ' + C.formatDuration(todaySec) + ' 연습했습니다.'
    : '오늘 기록 없음';
  var ul = $('recordList');
  ul.innerHTML = '';
  list.slice().reverse().forEach(function (r) {
    var li = document.createElement('li');
    var grow = document.createElement('span');
    grow.className = 'grow';
    grow.innerHTML = r.exercise + ' · ' + C.formatDuration(r.seconds) +
      '<span class="sub">' + r.date + ' ' + r.time + '</span>';
    var del = document.createElement('button');
    del.type = 'button';
    del.textContent = '삭제';
    del.addEventListener('click', function () {
      saveRecords(loadRecords().filter(function (x) { return x.id !== r.id; }));
      renderRecords();
    });
    li.appendChild(grow); li.appendChild(del);
    ul.appendChild(li);
  });
}
renderRecords();

var activeTimer = null;
document.querySelectorAll('.timer-btn').forEach(function (btn) {
  btn.addEventListener('click', function () {
    if (activeTimer && activeTimer.btn === btn) {
      var seconds = Math.round((Date.now() - activeTimer.start) / 1000);
      clearInterval(activeTimer.interval);
      btn.classList.remove('running');
      btn.textContent = '연습 시간 기록 시작';
      var now = new Date();
      if (seconds >= 5) {
        var list = loadRecords();
        list.push({
          id: Date.now(), exercise: btn.dataset.exercise, seconds: seconds,
          date: C.todayKey(now),
          time: String(now.getHours()).padStart(2, '0') + ':' + String(now.getMinutes()).padStart(2, '0')
        });
        saveRecords(list);
        renderRecords();
      }
      activeTimer = null;
      return;
    }
    if (activeTimer) return; // 다른 과제 기록 중이면 무시
    activeTimer = { btn: btn, start: Date.now() };
    btn.classList.add('running');
    var tick = function () {
      var s = Math.floor((Date.now() - activeTimer.start) / 1000);
      btn.textContent = '기록 중 ' + C.formatDuration(s) + ' · 눌러서 저장';
    };
    tick();
    activeTimer.interval = setInterval(tick, 1000);
  });
});

/* ---------- 녹음 (IndexedDB 영구 저장, 5/B5) ---------- */
var recorder = null, recChunks = [], recStart = 0, recInterval = null;
var abSlots = { A: null, B: null };
var recPitchTrack = [];
var recordingsCache = []; // {id,label,durationSec,size,url,pitchTrack,createdAt}
var trackSelected = {}; // id -> {muted:boolean}
var trackAudios = [];

function idbOpen() {
  return new Promise(function (resolve, reject) {
    var req = indexedDB.open('vocal-recordings', 1);
    req.onupgradeneeded = function () { req.result.createObjectStore('recordings', { keyPath: 'id' }); };
    req.onsuccess = function () { resolve(req.result); };
    req.onerror = function () { reject(req.error); };
  });
}
function idbTx(mode, fn) {
  return idbOpen().then(function (db) {
    return new Promise(function (resolve, reject) {
      var tx = db.transaction('recordings', mode);
      var store = tx.objectStore('recordings');
      var req = fn(store);
      tx.oncomplete = function () { resolve(req && req.result); };
      tx.onerror = function () { reject(tx.error); };
    });
  });
}
function recDbAll() { return idbTx('readonly', function (st) { return st.getAll(); }); }
function recDbPut(rec) { return idbTx('readwrite', function (st) { return st.put(rec); }); }
function recDbDelete(id) { return idbTx('readwrite', function (st) { return st.delete(id); }); }
function recDbClear() { return idbTx('readwrite', function (st) { return st.clear(); }); }

function formatBytes(n) {
  if (n < 1024) return n + 'B';
  if (n < 1024 * 1024) return Math.round(n / 1024) + 'KB';
  return (Math.round(n / 1024 / 102.4) / 10) + 'MB';
}
async function loadRecordings() {
  try {
    var rows = await recDbAll();
    recordingsCache.forEach(function (r) { URL.revokeObjectURL(r.url); });
    recordingsCache = (rows || []).sort(function (a, b) { return b.id - a.id; }).map(function (r) {
      return { id: r.id, label: r.label, durationSec: r.durationSec, size: r.blob.size,
        url: URL.createObjectURL(r.blob), pitchTrack: r.pitchTrack || [], createdAt: r.createdAt };
    });
  } catch (e) { recordingsCache = []; }
  renderRecordings();
}
function renderRecordings() {
  var ul = $('recList');
  ul.innerHTML = '';
  var totalSize = recordingsCache.reduce(function (sum, r) { return sum + r.size; }, 0);
  $('recStorage').textContent = recordingsCache.length
    ? '녹음 ' + recordingsCache.length + '개 · 총 ' + formatBytes(totalSize) + ' · 이 기기에 저장됨 (앱을 닫아도 남음)'
    : '녹음은 이 기기에 저장되며 앱을 닫아도 남습니다.';
  recordingsCache.forEach(function (r) {
    var li = document.createElement('li');
    li.className = 'rec';
    var label = document.createElement('span');
    label.textContent = r.label + ' · ' + formatBytes(r.size);
    var audio = document.createElement('audio');
    audio.controls = true;
    audio.src = r.url;
    audio.addEventListener('play', function () { drawRecGraph(r, audio); });
    audio.addEventListener('timeupdate', function () { drawRecGraph(r, audio); });
    var abRow = document.createElement('div');
    abRow.className = 'row btns';
    ['A', 'B'].forEach(function (slot) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = slot + '로 선택';
      b.addEventListener('click', function () {
        abSlots[slot] = { url: r.url, label: r.label };
        $('abNote').textContent = 'A: ' + (abSlots.A ? abSlots.A.label : '미선택') + ' / B: ' + (abSlots.B ? abSlots.B.label : '미선택');
        $('abPlay').disabled = !(abSlots.A && abSlots.B);
      });
      abRow.appendChild(b);
    });
    var trackBtn = document.createElement('button');
    trackBtn.type = 'button';
    trackBtn.textContent = trackSelected[r.id] ? '트랙에서 빼기' : '트랙으로 고르기';
    trackBtn.addEventListener('click', function () {
      if (trackSelected[r.id]) delete trackSelected[r.id];
      else trackSelected[r.id] = { muted: false };
      renderRecordings();
    });
    abRow.appendChild(trackBtn);
    var del = document.createElement('button');
    del.type = 'button';
    del.textContent = '삭제';
    del.addEventListener('click', async function () {
      if (!confirm('이 녹음을 삭제할까요?')) return;
      await recDbDelete(r.id);
      delete trackSelected[r.id];
      loadRecordings();
    });
    abRow.appendChild(del);
    li.appendChild(label); li.appendChild(audio); li.appendChild(abRow);
    ul.appendChild(li);
  });
  renderTracks();
}
function renderTracks() {
  var ul = $('trackList');
  if (!ul) return;
  ul.innerHTML = '';
  var ids = Object.keys(trackSelected);
  if (!ids.length) {
    ul.innerHTML = '<li><span class="grow">위 녹음에서 트랙으로 고르기를 눌러 추가하세요.</span></li>';
    return;
  }
  ids.forEach(function (id) {
    var r = recordingsCache.find(function (x) { return String(x.id) === String(id); });
    if (!r) return;
    var li = document.createElement('li');
    var grow = document.createElement('span');
    grow.className = 'grow';
    grow.textContent = r.label + (trackSelected[id].muted ? ' (음소거)' : '');
    var mute = document.createElement('button');
    mute.type = 'button';
    mute.textContent = trackSelected[id].muted ? '음소거 해제' : '음소거';
    mute.addEventListener('click', function () {
      trackSelected[id].muted = !trackSelected[id].muted;
      renderTracks();
    });
    var del = document.createElement('button');
    del.type = 'button';
    del.textContent = '빼기';
    del.addEventListener('click', function () { delete trackSelected[id]; renderRecordings(); });
    li.appendChild(grow); li.appendChild(mute); li.appendChild(del);
    ul.appendChild(li);
  });
}
function stopTracks() {
  trackAudios.forEach(function (a) { a.pause(); try { a.currentTime = 0; } catch (e) {} });
  trackAudios = [];
  var btn = $('trackStop'); if (btn) btn.disabled = true;
}
$('trackPlay').addEventListener('click', function () {
  stopTracks();
  var ids = Object.keys(trackSelected).filter(function (id) { return !trackSelected[id].muted; });
  if (!ids.length) { alert('재생할 트랙을 먼저 고르세요.'); return; }
  ids.forEach(function (id) {
    var r = recordingsCache.find(function (x) { return String(x.id) === String(id); });
    if (!r) return;
    var a = new Audio(r.url);
    trackAudios.push(a);
    abAudios.add(a);
    a.play();
  });
  $('trackStop').disabled = false;
});
$('trackStop').addEventListener('click', stopTracks);

$('recBtn').addEventListener('click', async function () {
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  if (!(await enableMic())) return;
  if (document.hidden) return;
  if (typeof MediaRecorder === 'undefined') {
    micError('이 브라우저에서는 녹음을 지원하지 않습니다.');
    return;
  }
  recChunks = [];
  recPitchTrack = [];
  recorder = new MediaRecorder(micStream);
  recorder.ondataavailable = function (e) { if (e.data.size) recChunks.push(e.data); };
  recorder.onstop = async function () {
    clearInterval(recInterval);
    $('recBtn').textContent = '녹음 시작';
    $('recTime').textContent = '';
    var blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
    var now = new Date();
    var durationSec = Math.round((Date.now() - recStart) / 1000);
    var rec = {
      id: Date.now(),
      label: '녹음 ' + C.todayKey(now) + ' ' + String(now.getHours()).padStart(2, '0') + ':' +
        String(now.getMinutes()).padStart(2, '0') + ' · ' + C.formatDuration(durationSec),
      durationSec: durationSec, createdAt: now.toISOString(),
      blob: blob, pitchTrack: recPitchTrack
    };
    try { await recDbPut(rec); } catch (e) { micError('녹음 저장에 실패했습니다 (' + (e && e.name || '오류') + ')'); }
    loadRecordings();
    if (micOffPending) { micOffPending = false; finishDisableMic(); }
  };
  recorder.start();
  recStart = Date.now();
  $('recBtn').textContent = '녹음 정지';
  recInterval = setInterval(function () {
    $('recTime').textContent = C.formatDuration((Date.now() - recStart) / 1000);
  }, 500);
});
loadRecordings();

/* ---------- 버전 표시 · 업데이트 확인 ---------- */
// 버전 단일 소스(core.js APP_VERSION)로 헤더/푸터 표시를 맞춘다.
$('appVersion').textContent = 'v' + C.APP_VERSION;
$('footerVersion').textContent = 'Vocal v' + C.APP_VERSION + ' · 2026-12-26 레슨 피드백 기준';

var swRegistration = null;
var updateState = 'idle'; // idle | checking | latest | waiting | applying | blocked | failed
var updateWaitTimer = null;
var deployedVersion = null;
var updateReloading = false;

// 상태 표시는 연습 중 대기·자동 업데이트 실패처럼 사용자가 알아야 할 때만 띄운다.
function setUpdateStatus(text) {
  var el = $('updateStatus');
  el.textContent = text || '';
  el.hidden = !text;
}

// 연습·녹음·재생·루틴 타이머 중 하나라도 돌면 업데이트를 미룬다.
// 마이크만 켜진 상태는 연습 중으로 보지 않는다.
function practiceBusy() {
  var playback = false;
  document.querySelectorAll('audio').forEach(function (a) { if (!a.paused && !a.ended) playback = true; });
  abAudios.forEach(function (a) { if (!a.paused && !a.ended) playback = true; });
  return C.isPracticeBusy({
    scalePlaying: !!((typeof humState !== 'undefined' && humState && humState.playing) ||
      (typeof yaState !== 'undefined' && yaState && yaState.playing)),
    glidePlaying: typeof glideState !== 'undefined' && !!glideState && glideState.playing,
    metronome: typeof stTimer !== 'undefined' && stTimer !== null,
    recording: typeof recorder !== 'undefined' && !!recorder && recorder.state === 'recording',
    playback: playback,
    routineTimer: typeof activeTimer !== 'undefined' && !!activeTimer,
    tonePlaying: liveTones.size > 0 || (typeof toolsBusy === 'function' && toolsBusy())
  });
}
function lastUpdateAttempt() {
  try { return Number(sessionStorage.getItem('jhpVocalUpdateTarget')) || null; } catch (e) { return null; }
}
// 연습이 끝나면 자동으로 적용한다.
function waitForPracticeEnd() {
  if (updateWaitTimer) return;
  updateWaitTimer = setInterval(function () {
    if (updateState !== 'waiting') { clearInterval(updateWaitTimer); updateWaitTimer = null; return; }
    if (!practiceBusy()) {
      clearInterval(updateWaitTimer); updateWaitTimer = null;
      applyUpdate();
    }
  }, 1000);
}

// 배포본 version.json을 캐시 없이 받아 실행 버전과 비교한다.
async function checkForUpdate() {
  if (updateState === 'checking' || updateState === 'applying' || updateState === 'waiting') return;
  updateState = 'checking';
  try {
    var res = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    if (!res.ok) throw new Error('HTTP ' + res.status);
    deployedVersion = C.parseDeployedVersion(await res.json());
    var decision = C.updateDecision({
      current: C.APP_VERSION, deployed: deployedVersion,
      busy: practiceBusy(), lastAttemptTarget: lastUpdateAttempt()
    });
    if (decision === 'apply') {
      // 강제 자동 새로고침: 클릭 없이 바로 캐시 갱신 + reload
      updateState = 'update';
      setUpdateStatus('');
      applyUpdate();
      return;
    } else if (decision === 'wait') {
      updateState = 'waiting';
      setUpdateStatus('새 버전 v' + deployedVersion + ' · 연습이 끝나면 자동 업데이트');
      waitForPracticeEnd();
    } else if (decision === 'blocked') {
      // 직전 자동 reload가 새 빌드를 못 가져온 경우. 무한 reload를 막고
      // 다음 자동 확인 주기(5분/복귀)에 다시 시도한다.
      updateState = 'blocked';
      setUpdateStatus('새 버전 v' + deployedVersion + ' · 자동 업데이트 실패');
    } else if (decision === 'latest') {
      updateState = 'latest';
      try { sessionStorage.removeItem('jhpVocalUpdateTarget'); } catch (e) {}
      setUpdateStatus('');
    } else {
      throw new Error('bad version.json');
    }
  } catch (e) {
    updateState = 'failed';
    setUpdateStatus('');
  }
}

// 중간 버전을 거치지 않고 최신 빌드로 바로 교체한 뒤 1회만 reload한다.
async function applyUpdate() {
  if ((updateState !== 'update' && updateState !== 'waiting' && updateState !== 'blocked') || updateReloading) return;
  updateState = 'applying';
  setUpdateStatus('');
  // reload 전에 재생 중 소리와 마이크를 정리한다.
  stopAllSound({ suspend: true });
  if (typeof recorder !== 'undefined' && recorder && recorder.state === 'recording') {
    try { recorder.stop(); } catch (e) {}
  }
  finishDisableMic();

  var reloaded = false;
  function reloadOnce() {
    if (reloaded || updateReloading) return;
    reloaded = true;
    updateReloading = true;
    try { sessionStorage.setItem('jhpVocalUpdateTarget', String(deployedVersion)); } catch (e) {}
    // 캐시버스터를 붙여 구 index가 HTTP 캐시에서 다시 뜨지 않게 한다.
    location.replace(location.pathname + '?v=' + deployedVersion);
  }

  try {
    if (swRegistration) {
      await swRegistration.update();
      var worker = swRegistration.waiting || swRegistration.installing;
      if (worker) {
        await new Promise(function (resolve) {
          var done = false;
          function finish() { if (!done) { done = true; resolve(); } }
          navigator.serviceWorker.addEventListener('controllerchange', finish, { once: true });
          worker.addEventListener('statechange', function () {
            if (worker.state === 'activated') finish();
          });
          if (swRegistration.waiting) {
            swRegistration.waiting.postMessage({ type: 'SKIP_WAITING' });
          }
          setTimeout(finish, 3000); // 새 SW가 안 떠도 아래 캐시 삭제로 진행
        });
      }
    }
    // 구 캐시를 지워 reload 때 최신 자산을 네트워크에서 받게 한다.
    if ('caches' in window) {
      var keys = await caches.keys();
      await Promise.all(keys.map(function (k) { return caches.delete(k); }));
    }
  } catch (e) { /* 실패해도 reload로 최신 빌드를 시도한다 */ }
  reloadOnce();
}

// 자동 업데이트가 실패해 막힌 경우, 다음 자동 확인 주기에 시도 기록을 지우고 재시도한다.
// 시도 간격이 최소 한 주기 이상이라 무한 reload는 되지 않는다.
function retryBlockedUpdate() {
  try { sessionStorage.removeItem('jhpVocalUpdateTarget'); } catch (e) {}
  updateState = 'idle';
  checkForUpdate();
}

/* ---------- PWA ---------- */
if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('sw.js').then(function (reg) {
    swRegistration = reg;
  }).catch(function () {});
}
// 로드 시 자동 확인. 새 버전이면 클릭 없이 자동 적용하고,
// 연습 중이면 끝날 때까지 기다렸다가 적용한다. 최신이면 reload하지 않는다.
checkForUpdate();
setInterval(function () {
  if (updateState === 'blocked') retryBlockedUpdate();
  else if (updateState === 'latest' || updateState === 'failed' || updateState === 'idle') checkForUpdate();
}, 5 * 60 * 1000);
document.addEventListener('visibilitychange', function () {
  if (document.hidden) return;
  if (updateState === 'waiting' && !practiceBusy()) applyUpdate();
  else if (updateState === 'blocked') retryBlockedUpdate();
  else if (updateState === 'latest' || updateState === 'failed') checkForUpdate();
});

/* ---------- 안정도 · 세션/일자 음역 ---------- */
var centsHist = { hum: [], ya: [], glide: [] };
var sessionMin = null, sessionMax = null;
var RANGE_KEY = 'jhpVocalRange';
function loadRange() { try { return JSON.parse(localStorage.getItem(RANGE_KEY)) || {}; } catch (e) { return {}; } }
function renderRange() {
  var data = loadRange();
  var ul = $('rangeList');
  ul.innerHTML = '';
  Object.keys(data).sort().reverse().slice(0, 14).forEach(function (date) {
    var r = data[date];
    var li = document.createElement('li');
    li.innerHTML = '<span class="grow">' + date + '<span class="sub">최저 ' +
      fmtNote(r.min) + ' · 최고 ' + fmtNote(r.max) + '</span></span>';
    ul.appendChild(li);
  });
  if (!ul.children.length) ul.innerHTML = '<li><span class="grow">마이크를 켜고 소리를 내면 날짜별 음역이 쌓입니다.</span></li>';
}
renderRange();
var rangeTracker = C.createRangeTracker(500); // B2: 0.5초 유지해야 음역 인정
var humCentsSamples = [];
pitchListeners.push(function (pitch, level, extra) {
  var ts = (extra && extra.ts) || performance.now();
  if (!pitch) { rangeTracker.feed(null, ts); return; }
  var midiFloat = C.freqToMidi(pitch, settings.a4);
  var midi = Math.round(midiFloat);
  if (midi < 36 || midi > 84) return;
  var confirmed = rangeTracker.feed(midi, ts);
  if (confirmed) {
    sessionMin = confirmed.min; sessionMax = confirmed.max;
    var text = '세션 음역 ' + fmtNote(sessionMin) + ' ~ ' + fmtNote(sessionMax);
    $('sessionRange1').textContent = text;
    $('sessionRange2').textContent = text;
    $('sessionRangeGlide').textContent = text;
    if (confirmed.expanded) {
      var data = loadRange(), today = C.todayKey();
      var cur = data[today] || { min: midi, max: midi };
      cur.min = Math.min(cur.min, confirmed.min); cur.max = Math.max(cur.max, confirmed.max);
      data[today] = cur;
      localStorage.setItem(RANGE_KEY, JSON.stringify(data));
      markSyncDirty();
      renderRange();
    }
  }
  [['hum', humState.target, 'humStability', 'humClarity'], ['ya', yaState.target, 'yaStability', 'yaClarity'],
   ['glide', (typeof glideState !== 'undefined' && glideState) ? glideState.target : null, 'glideStability', 'glideClarity']].forEach(function (cfg) {
    if (extra && extra.clarity !== null && extra.clarity !== undefined && $(cfg[3])) {
      $(cfg[3]).textContent = '신뢰도 ' + Math.round(extra.clarity * 100) + '%';
    }
    if (!cfg[1]) return;
    var hist = centsHist[cfg[0]];
    var cents = C.centsBetween(pitch, cfg[1], settings.a4);
    hist.push(cents);
    if (hist.length > 30) hist.shift();
    var st = C.stabilityStats(hist); // B3 지표 분리
    if (st) $(cfg[2]).textContent = '안정도 ' + st.label + ' · 평균 ' + (st.meanCents > 0 ? '+' : '') + st.meanCents +
      '센트 · ±25센트 ' + st.within25 + '% · ±50센트 ' + st.within50 + '%';
    if (cfg[0] === 'hum') {
      humCentsSamples.push({ t: ts, cents: cents });
      humCentsSamples = humCentsSamples.filter(function (x) { return ts - x.t <= 4000; });
      var vib = C.vibratoStats(humCentsSamples);
      if (vib) {
        $('humVibrato').textContent = '흔들림 폭 ±' + vib.extentCents + '센트 · 주기 ' + vib.rateHz + 'Hz';
        $('humSlope').textContent = '음정 이동 ' + (vib.slopeCentsPerSec > 0 ? '+' : '') + vib.slopeCentsPerSec + '센트/초';
      }
    }
  });
});
/* ---------- 오늘 루틴 · 레슨 과제 · 목 컨디션 ---------- */
var TASK_KEY = 'jhpVocalTasks';
function loadTasks() { try { return JSON.parse(localStorage.getItem(TASK_KEY)) || []; } catch (e) { return []; } }
function switchTab(name) {
  document.querySelectorAll('.tabs button').forEach(function (b) {
    if (b.dataset.tab === name) b.click();
  });
}
function renderRoutine() {
  var minutes = parseInt($('routineMinutes').value, 10);
  var condition = $('condition').value;
  var steps = C.routinePlan(minutes, loadTasks(), condition);
  var ul = $('routineList');
  ul.innerHTML = '';
  steps.forEach(function (step) {
    var li = document.createElement('li');
    var grow = document.createElement('span');
    grow.className = 'grow';
    grow.innerHTML = step.title + (step.minutes ? ' · ' + step.minutes + '분' : '') +
      '<span class="sub">' + step.desc + '</span>';
    li.appendChild(grow);
    if (step.tab && !step.excluded) {
      var go = document.createElement('button');
      go.type = 'button'; go.textContent = '이동';
      go.addEventListener('click', function () { switchTab(step.tab); });
      li.appendChild(go);
    }
    if (!step.excluded) {
      var done = document.createElement('button');
      done.type = 'button'; done.textContent = '완료';
      done.addEventListener('click', function () {
        li.classList.toggle('done-step');
        done.textContent = li.classList.contains('done-step') ? '취소' : '완료';
      });
      li.appendChild(done);
    }
    ul.appendChild(li);
  });
  // 과제 목록
  var tul = $('customTaskList');
  tul.innerHTML = '';
  loadTasks().forEach(function (t, i) {
    var li = document.createElement('li');
    var grow = document.createElement('span');
    grow.className = 'grow'; grow.textContent = t;
    var del = document.createElement('button');
    del.type = 'button'; del.textContent = '삭제';
    del.addEventListener('click', function () {
      var tasks = loadTasks(); tasks.splice(i, 1);
      localStorage.setItem(TASK_KEY, JSON.stringify(tasks)); markSyncDirty();
      renderRoutine();
    });
    li.appendChild(grow); li.appendChild(del);
    tul.appendChild(li);
  });
}
function applyCondition() {
  var bad = $('condition').value === 'bad';
  $('conditionNote').hidden = !bad;
  [['humRoot', 45], ['yaRoot', 45], ['glideRoot', 45], ['glidePeak', 60]].forEach(function (cfg) {
    var sel = $(cfg[0]), limit = cfg[1];
    Array.prototype.forEach.call(sel.options, function (o) {
      o.disabled = bad && parseInt(o.value, 10) > limit; // A2 위 시작 음, 글라이드 최고 음은 C4까지 제한
    });
    if (bad && parseInt(sel.value, 10) > limit) {
      sel.value = String(limit);
      sel.dispatchEvent(new Event('change'));
    }
  });
  renderRoutine();
}
$('routineMinutes').addEventListener('change', renderRoutine);
$('condition').addEventListener('change', applyCondition);
$('customTaskAdd').addEventListener('click', function () {
  var v = $('customTaskInput').value.trim();
  if (!v) return;
  var tasks = loadTasks(); tasks.push(v);
  localStorage.setItem(TASK_KEY, JSON.stringify(tasks)); markSyncDirty();
  $('customTaskInput').value = '';
  renderRoutine();
});
renderRoutine();

/* ---------- 녹음 A/B 비교 ---------- */
$('abPlay').addEventListener('click', function () {
  if (!abSlots.A || !abSlots.B) return;
  var token = soundGate.next();
  var a = new Audio(abSlots.A.url);
  abAudios.add(a);
  $('abNote').textContent = 'A 재생 중: ' + abSlots.A.label;
  a.onended = function () {
    if (!soundGate.isCurrent(token)) return; // 정지된 뒤에는 B를 이어 재생하지 않는다
    var b = new Audio(abSlots.B.url);
    abAudios.add(b);
    $('abNote').textContent = 'B 재생 중: ' + abSlots.B.label;
    b.onended = function () {
      if (soundGate.isCurrent(token)) $('abNote').textContent = 'A/B 재생 완료';
    };
    b.play();
  };
  a.play();
});

/* ---------- v16 도구 모듈 ---------- */
var pitchTrail = []; // {t, midiFloat, target}
var GRAPH_SEC = 20;
function activePanelId() {
  var el = document.querySelector('.panel.active');
  return el ? el.id : '';
}
function currentTargetMidi() {
  if (humState.playing) return humState.target;
  if (yaState.playing) return yaState.target;
  if (typeof glideState !== 'undefined' && glideState && glideState.playing) return glideState.target;
  if (comfortState.playing) return comfortState.midi;
  if (matchState.playing) return matchState.target;
  if (melodyState.playing) return melodyState.currentMidi;
  if (gameState.playing) return gameState.target;
  return null;
}
function onPitchSample(pitch, ts) {
  var midiFloat = pitch ? C.freqToMidi(pitch, settings.a4) : null;
  pitchTrail.push({ t: ts - settings.delayMs, midiFloat: midiFloat, target: currentTargetMidi() });
  var cutoff = ts - GRAPH_SEC * 1000;
  while (pitchTrail.length && pitchTrail[0].t < cutoff) pitchTrail.shift();
  if (recorder && recorder.state === 'recording' && midiFloat !== null) {
    recPitchTrack.push({ t: Date.now() - recStart, midi: Math.round(midiFloat * 100) / 100 });
  }
  drawPitchGraphs(ts);
  drawSpectrogram();
  comfortTick(pitch, ts);
  matchTick(pitch, ts);
  melodyTick(pitch, ts);
  gameTick(pitch, ts);
}
var lastGraphDraw = 0;
function drawPitchGraphs(now) {
  if (now - lastGraphDraw < 150) return;
  lastGraphDraw = now;
  var panel = activePanelId();
  var map = { 'tab-hum': 'humGraph', 'tab-glide': 'glideGraph', 'tab-ya': 'yaGraph' };
  if (map[panel]) drawTrail($(map[panel]), now);
}
function drawTrail(canvas, now) {
  if (!canvas) return;
  var g = canvas.getContext('2d');
  var W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  var vals = [];
  pitchTrail.forEach(function (s) {
    if (s.midiFloat !== null) vals.push(s.midiFloat);
    if (s.target) vals.push(s.target);
  });
  if (!vals.length) {
    g.fillStyle = '#7A5F6D'; g.font = '24px sans-serif';
    g.fillText('마이크를 켜고 소리를 내면 음정선이 그려집니다', 20, H / 2);
    return;
  }
  var lo = Math.min.apply(null, vals) - 2, hi = Math.max.apply(null, vals) + 2;
  if (hi - lo < 7) { var mid = (hi + lo) / 2; lo = mid - 3.5; hi = mid + 3.5; }
  function X(t) { return W - (now - t) / (GRAPH_SEC * 1000) * W; }
  function Y(m) { return H - (m - lo) / (hi - lo) * (H - 16) - 8; }
  g.strokeStyle = '#E7DACB'; g.lineWidth = 1;
  for (var m = Math.ceil(lo); m <= hi; m++) {
    if (m % 12 === 0) { g.beginPath(); g.moveTo(0, Y(m)); g.lineTo(W, Y(m)); g.stroke();
      g.fillStyle = '#7A5F6D'; g.font = '18px sans-serif'; g.fillText(fmtNote(m), 6, Y(m) - 4); }
  }
  // 목표음 점선
  g.strokeStyle = '#9A6B7A'; g.lineWidth = 3; g.setLineDash([8, 6]);
  g.beginPath();
  var started = false;
  pitchTrail.forEach(function (s) {
    if (!s.target) { started = false; return; }
    if (!started) { g.moveTo(X(s.t), Y(s.target)); started = true; }
    else g.lineTo(X(s.t), Y(s.target));
  });
  g.stroke(); g.setLineDash([]);
  // 내 음정 실선
  g.strokeStyle = '#4A2C3A'; g.lineWidth = 4; g.lineJoin = 'round';
  g.beginPath(); started = false;
  pitchTrail.forEach(function (s) {
    if (s.midiFloat === null) { started = false; return; }
    if (!started) { g.moveTo(X(s.t), Y(s.midiFloat)); started = true; }
    else g.lineTo(X(s.t), Y(s.midiFloat));
  });
  g.stroke();
}
function drawRecGraph(rec, audio) {
  var canvas = $('recGraph');
  if (!canvas || !rec.pitchTrack || !rec.pitchTrack.length) return;
  var g = canvas.getContext('2d');
  var W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  var durMs = Math.max(1000, (audio.duration && isFinite(audio.duration) ? audio.duration : rec.durationSec) * 1000);
  var vals = rec.pitchTrack.map(function (s) { return s.midi; });
  var lo = Math.min.apply(null, vals) - 2, hi = Math.max.apply(null, vals) + 2;
  if (hi - lo < 7) { var mid = (hi + lo) / 2; lo = mid - 3.5; hi = mid + 3.5; }
  g.strokeStyle = '#4A2C3A'; g.lineWidth = 4; g.lineJoin = 'round'; g.beginPath();
  rec.pitchTrack.forEach(function (s, i) {
    var x = s.t / durMs * W, y = H - (s.midi - lo) / (hi - lo) * (H - 16) - 8;
    if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
  });
  g.stroke();
  var px = (audio.currentTime * 1000) / durMs * W;
  g.strokeStyle = '#9A6B7A'; g.lineWidth = 3;
  g.beginPath(); g.moveTo(px, 0); g.lineTo(px, H); g.stroke();
}

/* ---------- 스펙트로그램 (7, 원자료만) ---------- */
var spectroX = 0;
function drawSpectrogram() {
  if (activePanelId() !== 'tab-tools' || !analyser) return;
  var canvas = $('spectroGraph');
  if (!canvas) return;
  var g = canvas.getContext('2d');
  var W = canvas.width, H = canvas.height;
  var freqData = new Float32Array(analyser.frequencyBinCount);
  analyser.getFloatFrequencyData(freqData);
  var img = g.getImageData(2, 0, W - 2, H);
  g.putImageData(img, 0, 0);
  var nyquist = audioCtx.sampleRate / 2;
  for (var y = 0; y < H; y++) {
    var frac = 1 - y / H;
    var freq = 80 * Math.pow(4000 / 80, frac); // 80Hz~4kHz 로그 축
    var bin = Math.min(freqData.length - 1, Math.round(freq / nyquist * freqData.length));
    var v = Math.max(0, Math.min(1, (freqData[bin] + 100) / 70));
    g.fillStyle = 'rgb(' + Math.round(243 - v * 169) + ',' + Math.round(236 - v * 192) + ',' + Math.round(228 - v * 170) + ')';
    g.fillRect(W - 2, y, 2, 1);
  }
}

/* ---------- 편안한 음역 측정 (2) ---------- */
var COMFORT_KEY = 'jhpVocalComfort';
function loadComfort() { try { return JSON.parse(localStorage.getItem(COMFORT_KEY)) || { levels: {} }; } catch (e) { return { levels: {} }; } }
function saveComfort(c) { localStorage.setItem(COMFORT_KEY, JSON.stringify(c)); markSyncDirty(); }
var comfortState = { playing: false, midi: null, holdSince: null, held: false, timer: null };
var comfortView = makePitchView('comfortNow', 'comfortGuide', 'comfortCents', 'comfortNeedle',
  function () { return comfortState.midi; });
function renderComfort() {
  var c = loadComfort();
  var sug = C.comfortSuggestion(c.levels);
  var counts = { easy: 0, normal: 0, hard: 0, falsetto: 0 };
  Object.keys(c.levels).forEach(function (m) { counts[c.levels[m]]++; });
  $('comfortSummary').textContent = sug
    ? '연습 범위 제안 ' + fmtNote(sug.low) + ' ~ ' + fmtNote(sug.high) +
      ' (편함 ' + counts.easy + ' · 보통 ' + counts.normal + ' · 힘듦 ' + counts.hard + ' · 가성 ' + counts.falsetto + ')'
    : '아직 측정 기록이 없습니다.';
  $('comfortApply').disabled = !sug;
  renderSongResult();
}
function comfortStep(midi) {
  comfortState.midi = midi;
  comfortState.holdSince = null;
  comfortState.held = false;
  $('comfortGuide').textContent = fmtNote(midi) + ' 를 따라 1.5초 유지하세요';
  document.querySelectorAll('#comfortLevels button').forEach(function (b) {
    b.classList.toggle('picked', loadComfort().levels[midi] === b.dataset.level);
  });
  playTone(midi, 1.6);
  comfortView(currentPitch);
  $('comfortGuide').textContent = fmtNote(midi) + ' 를 따라 1.5초 유지하세요';
}
async function comfortPlay() {
  if (comfortState.playing) return;
  var token = soundGate.next();
  await enableMic();
  if (!soundGate.isCurrent(token)) return;
  comfortState.playing = true;
  $('comfortPlay').disabled = true;
  $('comfortStop').disabled = false;
  comfortStep(43); // G2부터 반음씩
}
function comfortStop() {
  comfortState.playing = false;
  comfortState.midi = null;
  $('comfortPlay').disabled = false;
  $('comfortStop').disabled = true;
  $('comfortGuide').textContent = '시작을 누르면 낮은 음부터 안내합니다';
  comfortView(null);
}
function comfortTick(pitch, ts) {
  if (!comfortState.playing || comfortState.midi === null) return;
  comfortView(pitch);
  $('comfortGuide').textContent = comfortState.held
    ? fmtNote(comfortState.midi) + ' 유지 성공 — 어땠는지 고르세요'
    : fmtNote(comfortState.midi) + ' 를 따라 1.5초 유지하세요';
  if (!pitch) { comfortState.holdSince = null; return; }
  var cents = Math.abs(C.centsBetween(pitch, comfortState.midi, settings.a4));
  if (cents <= 50) {
    if (comfortState.holdSince === null) comfortState.holdSince = ts;
    if (ts - comfortState.holdSince >= 1500 && !comfortState.held) {
      comfortState.held = true;
      $('comfortGuide').textContent = fmtNote(comfortState.midi) + ' 유지 성공 — 어땠는지 고르세요';
      if (navigator.vibrate) navigator.vibrate(40);
    }
  } else comfortState.holdSince = null;
}
document.querySelectorAll('#comfortLevels button').forEach(function (btn) {
  btn.addEventListener('click', function () {
    if (comfortState.midi === null) return;
    var c = loadComfort();
    c.levels[comfortState.midi] = btn.dataset.level;
    c.updatedAt = Date.now();
    saveComfort(c);
    renderComfort();
    if (comfortState.midi >= 72) { comfortStop(); return; }
    comfortStep(comfortState.midi + 1);
  });
});
$('comfortPlay').addEventListener('click', comfortPlay);
$('comfortStop').addEventListener('click', function () { soundGate.invalidate(); comfortStop(); stopLiveTones(); });
$('comfortApply').addEventListener('click', function () {
  var sug = C.comfortSuggestion(loadComfort().levels);
  if (!sug) return;
  [['humRoot', sug.low], ['yaRoot', sug.low], ['glideRoot', sug.low], ['glidePeak', sug.high]].forEach(function (cfg) {
    var sel = $(cfg[0]);
    var opts = Array.prototype.map.call(sel.options, function (o) { return parseInt(o.value, 10); });
    var nearest = opts.reduce(function (a, b) { return Math.abs(b - cfg[1]) < Math.abs(a - cfg[1]) ? b : a; });
    sel.value = String(nearest);
    sel.dispatchEvent(new Event('change'));
  });
  $('comfortSummary').textContent += ' · 시작 음에 적용했습니다.';
});

/* ---------- 음정 따라 부르기 (3) ---------- */
var MATCH_KEY = 'jhpVocalPitchMatch';
function loadMatchHistory() { try { return JSON.parse(localStorage.getItem(MATCH_KEY)) || []; } catch (e) { return []; } }
var matchState = { playing: false, target: null, round: 0, rounds: 10, success: 0, holdSince: null, phase: 'idle', timer: null, centsSamples: [] };
var matchView = makePitchView('matchNow', 'matchGuide', 'matchCents', 'matchNeedle',
  function () { return matchState.phase === 'sing' ? matchState.target : null; });
function matchNext(token) {
  if (!matchState.playing || !soundGate.isCurrent(token)) return;
  if (matchState.round >= matchState.rounds) { matchFinish(); return; }
  matchState.round++;
  var q = C.pitchMatchQuestion();
  matchState.target = q.targetMidi;
  matchState.holdSince = null;
  matchState.centsSamples = [];
  var mode = $('matchMode').value;
  matchState.phase = 'listen';
  if (mode === 'interval') {
    $('matchGuide').textContent = matchState.round + '/' + matchState.rounds + ' 기준음 듣기';
    playTone(q.baseMidi, 1.0);
    matchState.timer = setTimeout(function () {
      if (!soundGate.isCurrent(token)) return;
      $('matchGuide').textContent = '목표음 듣기';
      playTone(q.targetMidi, 1.0);
      matchState.timer = setTimeout(function () { matchSingPhase(token); }, 1150);
    }, 1150);
  } else {
    $('matchGuide').textContent = matchState.round + '/' + matchState.rounds + ' 목표음 듣기';
    playTone(q.targetMidi, 1.0);
    matchState.timer = setTimeout(function () { matchSingPhase(token); }, 1150);
  }
}
function matchSingPhase(token) {
  if (!matchState.playing || !soundGate.isCurrent(token)) return;
  matchState.phase = 'sing';
  matchState.singStartedAt = performance.now();
  $('matchGuide').textContent = '목표음 ' + fmtNote(matchState.target) + ' 따라 부르기 (6초)';
  matchState.timer = setTimeout(function () { matchJudge(token, false); }, 6000);
}
function matchJudge(token, success) {
  if (!matchState.playing || matchState.phase !== 'sing') return;
  clearTimeout(matchState.timer);
  matchState.phase = 'judged';
  var medianCents = matchState.centsSamples.length ? Math.round(C.median(matchState.centsSamples)) : null;
  if (success) matchState.success++;
  var hist = loadMatchHistory();
  hist.push({ id: Date.now() + matchState.round, date: C.todayKey(), targetMidi: matchState.target,
    success: success, medianCents: medianCents });
  if (hist.length > 300) hist = hist.slice(-300);
  localStorage.setItem(MATCH_KEY, JSON.stringify(hist));
  markSyncDirty();
  $('matchScore').textContent = '성공 ' + matchState.success + '/' + matchState.round;
  $('matchLast').textContent = (success ? '성공' : '실패') + (medianCents !== null ? ' · 중앙 오차 ' + (medianCents > 0 ? '+' : '') + medianCents + '센트' : '');
  matchState.timer = setTimeout(function () { matchNext(token); }, 900);
}
function matchTick(pitch, ts) {
  if (!matchState.playing) return;
  matchView(pitch);
  if (matchState.phase === 'sing') $('matchGuide').textContent = '목표음 ' + fmtNote(matchState.target) + ' 따라 부르기';
  if (matchState.phase !== 'sing' || !pitch) { if (!pitch) matchState.holdSince = null; return; }
  var cents = C.centsBetween(pitch, matchState.target, settings.a4);
  matchState.centsSamples.push(cents);
  if (Math.abs(cents) <= 35) {
    if (matchState.holdSince === null) matchState.holdSince = ts;
    if (ts - matchState.holdSince >= 800) matchJudge(soundGate.current(), true);
  } else matchState.holdSince = null;
}
function matchFinish() {
  matchState.playing = false;
  matchState.phase = 'idle';
  $('matchGuide').textContent = '완료 — 성공 ' + matchState.success + '/' + matchState.rounds;
  $('matchPlay').disabled = false;
  $('matchStop').disabled = true;
  renderWeekly();
}
function matchStop() {
  clearTimeout(matchState.timer);
  matchState.playing = false;
  matchState.phase = 'idle';
  matchState.target = null;
  $('matchPlay').disabled = false;
  $('matchStop').disabled = true;
  matchView(null);
}
$('matchPlay').addEventListener('click', async function () {
  if (matchState.playing) return;
  var token = soundGate.next();
  await enableMic();
  if (!soundGate.isCurrent(token)) return;
  matchState.playing = true;
  matchState.round = 0;
  matchState.success = 0;
  matchState.rounds = parseInt($('matchRounds').value, 10);
  $('matchScore').textContent = '성공 0/0';
  $('matchPlay').disabled = true;
  $('matchStop').disabled = false;
  matchNext(token);
});
$('matchStop').addEventListener('click', function () { soundGate.invalidate(); matchStop(); stopLiveTones(); });

/* ---------- 멜로디 구간 연습 (4) ---------- */
var MELODY_KEY = 'jhpVocalMelody';
var melodyState = { playing: false, timers: [], schedule: [], samples: [], currentMidi: null, startedAt: 0, raf: null };
function saveMelodySettings() {
  localStorage.setItem(MELODY_KEY, JSON.stringify({
    text: $('melodyInput').value, tempo: $('melodyTempo').value,
    key: $('melodyKey').value, loop: $('melodyLoop').value
  }));
  markSyncDirty();
}
function melodyStop() {
  melodyState.timers.forEach(clearTimeout);
  melodyState.timers = [];
  if (melodyState.raf) cancelAnimationFrame(melodyState.raf);
  melodyState.raf = null;
  melodyState.playing = false;
  melodyState.currentMidi = null;
  $('melodyPlay').disabled = false;
  $('melodyStop').disabled = true;
}
function drawMelody(nowMs) {
  var canvas = $('melodyGraph');
  var g = canvas.getContext('2d');
  var W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  var sched = melodyState.schedule;
  if (!sched.length) {
    g.fillStyle = '#7A5F6D'; g.font = '24px sans-serif';
    g.fillText('멜로디를 입력하고 재생하면 음표 막대가 표시됩니다', 20, H / 2);
    return;
  }
  var total = sched[sched.length - 1].endMs;
  var midis = sched.filter(function (n) { return n.midi !== null; }).map(function (n) { return n.midi; });
  var lo = Math.min.apply(null, midis) - 2, hi = Math.max.apply(null, midis) + 2;
  function X(t) { return t / total * (W - 20) + 10; }
  function Y(m) { return H - (m - lo) / (hi - lo) * (H - 30) - 15; }
  sched.forEach(function (n) {
    if (n.midi === null) return;
    g.fillStyle = (nowMs >= n.startMs && nowMs < n.endMs) ? '#4A2C3A' : '#C9B8A6';
    var y = Y(n.midi);
    g.beginPath();
    g.roundRect(X(n.startMs), y - 9, Math.max(8, X(n.endMs) - X(n.startMs) - 4), 18, 9);
    g.fill();
    g.fillStyle = '#7A5F6D'; g.font = '18px sans-serif';
    g.fillText(fmtNote(n.midi), X(n.startMs), y - 14);
  });
  g.strokeStyle = '#9A6B7A'; g.lineWidth = 4; g.lineJoin = 'round'; g.beginPath();
  var started = false;
  melodyState.samples.forEach(function (s) {
    var x = X(s.t), y = Y(s.midiFloat);
    if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
  });
  g.stroke();
  g.strokeStyle = '#4A2C3A'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(X(nowMs), 0); g.lineTo(X(nowMs), H); g.stroke();
}
async function melodyPlay() {
  if (melodyState.playing) return;
  var parsed = C.parseMelody($('melodyInput').value);
  if (parsed.error) {
    $('melodyError').hidden = false;
    $('melodyError').textContent = parsed.error;
    return;
  }
  $('melodyError').hidden = true;
  saveMelodySettings();
  var token = soundGate.next();
  await enableMic();
  if (!soundGate.isCurrent(token)) return;
  var tempo = parseInt($('melodyTempo').value, 10);
  var keyShift = parseInt($('melodyKey').value, 10);
  var loops = parseInt($('melodyLoop').value, 10);
  var beatMs = 60000 / tempo;
  var schedule = [];
  var t = 0;
  for (var l = 0; l < loops; l++) {
    parsed.notes.forEach(function (n) {
      schedule.push({ midi: n.midi === null ? null : n.midi + keyShift, startMs: t, endMs: t + n.beats * beatMs });
      t += n.beats * beatMs;
    });
  }
  melodyState.schedule = schedule;
  melodyState.samples = [];
  melodyState.playing = true;
  melodyState.startedAt = performance.now() + 100;
  $('melodyPlay').disabled = true;
  $('melodyStop').disabled = false;
  $('melodyResult').innerHTML = '';
  var ac = ctx();
  schedule.forEach(function (n) {
    if (n.midi === null) return;
    playTone(n.midi, (n.endMs - n.startMs) / 1000, ac.currentTime + 0.1 + n.startMs / 1000);
  });
  var totalMs = t;
  function frame(now) {
    if (!melodyState.playing || !soundGate.isCurrent(token)) return;
    var elapsed = now - melodyState.startedAt;
    var cur = schedule.find(function (n) { return elapsed >= n.startMs && elapsed < n.endMs; });
    melodyState.currentMidi = cur ? cur.midi : null;
    drawMelody(Math.max(0, elapsed));
    if (elapsed >= totalMs) { melodyFinish(); return; }
    melodyState.raf = requestAnimationFrame(frame);
  }
  melodyState.raf = requestAnimationFrame(frame);
}
function melodyFinish() {
  var results = C.melodyScore(melodyState.schedule, melodyState.samples);
  melodyStop();
  drawMelody(melodyState.schedule.length ? melodyState.schedule[melodyState.schedule.length - 1].endMs : 0);
  var ul = $('melodyResult');
  ul.innerHTML = '';
  results.forEach(function (r, i) {
    if (r.midi === null) return;
    var li = document.createElement('li');
    li.innerHTML = '<span class="grow">' + (i + 1) + '. ' + fmtNote(r.midi) +
      '<span class="sub">' + (r.medianCents === null ? '입력 없음'
        : '중앙 오차 ' + (r.medianCents > 0 ? '+' : '') + r.medianCents + '센트' +
          (r.entryDelayMs !== null ? ' · 진입 ' + r.entryDelayMs + 'ms' : ' · 구간 내 진입 없음')) + '</span></span>';
    ul.appendChild(li);
  });
}
function melodyTick(pitch, ts) {
  if (!melodyState.playing || !pitch) return;
  melodyState.samples.push({ t: ts - melodyState.startedAt, midiFloat: C.freqToMidi(pitch, settings.a4) });
}
$('melodyPlay').addEventListener('click', melodyPlay);
$('melodyStop').addEventListener('click', function () { soundGate.invalidate(); melodyStop(); stopLiveTones(); });
$('melodyTempo').addEventListener('input', function () { $('melodyTempoVal').textContent = $('melodyTempo').value; });
['melodyInput', 'melodyTempo', 'melodyKey', 'melodyLoop'].forEach(function (id) {
  $(id).addEventListener('change', saveMelodySettings);
});

/* ---------- 호흡 가이드 (9) ---------- */
var breathState = { playing: false, timer: null, raf: null };
function breathStop() {
  clearTimeout(breathState.timer);
  if (breathState.raf) cancelAnimationFrame(breathState.raf);
  breathState.playing = false;
  $('breathPlay').disabled = false;
  $('breathStop').disabled = true;
  $('breathLabel').textContent = '준비';
  $('breathCircle').style.transform = 'scale(1)';
}
function breathPlay() {
  if (breathState.playing) return;
  var token = soundGate.next();
  settings.breath = { inSec: parseInt($('breathIn').value, 10), holdSec: parseInt($('breathHold').value, 10),
    outSec: parseInt($('breathOut').value, 10), reps: parseInt($('breathReps').value, 10),
    vibrate: parseInt($('breathVibrate').value, 10) };
  saveSettings();
  var phases = C.breathPhases(settings.breath);
  var total = phases.reduce(function (s, p) { return s + p.sec; }, 0) * settings.breath.reps;
  breathState.playing = true;
  $('breathPlay').disabled = true;
  $('breathStop').disabled = false;
  var startedAt = performance.now();
  var lastPhase = '';
  function frame(now) {
    if (!breathState.playing || !soundGate.isCurrent(token)) return;
    var elapsed = (now - startedAt) / 1000;
    if (elapsed >= total) { breathStop(); $('breathLabel').textContent = '완료'; return; }
    var cycle = phases.reduce(function (s, p) { return s + p.sec; }, 0);
    var inCycle = elapsed % cycle;
    var acc = 0, phase = phases[0], phaseElapsed = 0;
    for (var i = 0; i < phases.length; i++) {
      if (inCycle < acc + phases[i].sec) { phase = phases[i]; phaseElapsed = inCycle - acc; break; }
      acc += phases[i].sec;
    }
    var frac = phaseElapsed / phase.sec;
    var scale = phase.label === '들숨' ? 1 + frac * 0.45
      : phase.label === '날숨' ? 1.45 - frac * 0.45
      : (phases.indexOf(phase) === 1 ? 1.45 : 1);
    $('breathCircle').style.transform = 'scale(' + scale.toFixed(3) + ')';
    var label = phase.label + ' ' + Math.ceil(phase.sec - phaseElapsed);
    if (label !== lastPhase) {
      lastPhase = label;
      $('breathLabel').textContent = label;
      if (settings.breath.vibrate && navigator.vibrate && phaseElapsed < 0.1) navigator.vibrate(50);
    }
    breathState.raf = requestAnimationFrame(frame);
  }
  breathState.raf = requestAnimationFrame(frame);
}
$('breathPlay').addEventListener('click', breathPlay);
$('breathStop').addEventListener('click', function () { soundGate.invalidate(); breathStop(); });

/* ---------- 곡 키 계산기 (8) ---------- */
var SONG_KEY = 'jhpVocalSong';
fillNoteSelect($('songLow'), 41, 72, 48);
fillNoteSelect($('songHigh'), 41, 72, 65);
function renderSongResult() {
  var low = parseInt($('songLow').value, 10), high = parseInt($('songHigh').value, 10);
  var sug = C.comfortSuggestion(loadComfort().levels);
  var basis = sug ? { low: sug.low, high: sug.high, label: '편안한 음역' } : null;
  if (!basis) {
    var range = loadRange();
    var dates = Object.keys(range).sort();
    if (dates.length) {
      var last = range[dates[dates.length - 1]];
      basis = { low: last.min, high: last.max, label: '최근 음역 기록' };
    }
  }
  if (!basis) {
    $('songResult').textContent = '편안한 음역을 먼저 측정하면 더 정확합니다. 측정 전에는 날짜별 음역 기록을 기준으로 계산합니다.';
    return;
  }
  var best = null;
  for (var shift = -12; shift <= 12; shift++) {
    var over = Math.max(0, (high + shift) - basis.high) + Math.max(0, basis.low - (low + shift));
    var cost = over * 10 + Math.abs(shift);
    if (!best || cost < best.cost) best = { shift: shift, over: over, cost: cost };
  }
  var korean = function (m) { return C.formatNote(m, 'korean'); };
  $('songResult').textContent = basis.label + ' ' + fmtNote(basis.low) + ' ~ ' + fmtNote(basis.high) +
    ' 기준: 곡 ' + fmtNote(low) + '(' + korean(low) + ') ~ ' + fmtNote(high) + '(' + korean(high) + ')' +
    (best.shift === 0 ? ' — 원키 그대로 맞습니다.'
      : ' — ' + Math.abs(best.shift) + '반음 ' + (best.shift < 0 ? '낮추면' : '올리면') + ' ' +
        fmtNote(low + best.shift) + ' ~ ' + fmtNote(high + best.shift) + ' 가 됩니다.') +
    (best.over > 0 ? ' 그래도 ' + best.over + '반음은 범위를 벗어납니다.' : '');
}
function saveSong() {
  localStorage.setItem(SONG_KEY, JSON.stringify({
    title: $('songTitle').value, low: $('songLow').value, high: $('songHigh').value
  }));
  renderSongResult();
}
$('songSearch').addEventListener('click', function () {
  var title = $('songTitle').value.trim();
  if (!title) { alert('노래 제목을 입력하세요.'); return; }
  saveSong();
  window.open('https://www.google.com/search?q=' + encodeURIComponent(title + ' 음역 최고음 최저음'), '_blank');
});
['songTitle', 'songLow', 'songHigh'].forEach(function (id) { $(id).addEventListener('change', saveSong); });

/* ---------- 주간 흐름 (10) ---------- */
function renderWeekly() {
  var el = $('weeklySummary');
  if (!el) return;
  var records = loadRecords();
  var now = new Date();
  var day = (now.getDay() + 6) % 7; // 월=0
  var monday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - day);
  var weekKeys = [];
  for (var i = 0; i < 7; i++) {
    var d = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + i);
    weekKeys.push(C.todayKey(d));
  }
  var weekRecords = records.filter(function (r) { return weekKeys.indexOf(r.date) >= 0; });
  var practicedDays = weekKeys.filter(function (k) {
    return weekRecords.some(function (r) { return r.date === k; });
  }).length;
  var byExercise = {};
  weekRecords.forEach(function (r) { byExercise[r.exercise] = (byExercise[r.exercise] || 0) + r.seconds; });
  var exerciseText = Object.keys(byExercise).sort(function (a, b) { return byExercise[b] - byExercise[a]; })
    .map(function (k) { return k + ' ' + C.formatDuration(byExercise[k]); }).join(' · ');
  var hist = loadMatchHistory().slice(-50);
  var weakText = '';
  if (hist.length >= 5) {
    var byNote = {};
    hist.forEach(function (h) {
      byNote[h.targetMidi] = byNote[h.targetMidi] || { total: 0, success: 0 };
      byNote[h.targetMidi].total++;
      if (h.success) byNote[h.targetMidi].success++;
    });
    var weak = Object.keys(byNote).map(Number)
      .filter(function (m) { return byNote[m].total >= 2; })
      .sort(function (a, b) { return byNote[a].success / byNote[a].total - byNote[b].success / byNote[b].total; })
      .slice(0, 3);
    if (weak.length) weakText = ' 최근 약한 음정: ' + weak.map(function (m) {
      return fmtNote(m) + ' (' + byNote[m].success + '/' + byNote[m].total + ')';
    }).join(', ');
  }
  el.textContent = weekRecords.length
    ? '이번 주 ' + practicedDays + '일 연습 · 총 ' + C.formatDuration(weekRecords.reduce(function (s, r) { return s + r.seconds; }, 0)) +
      (exerciseText ? ' · ' + exerciseText : '') + weakText
    : '이번 주 기록이 없습니다. 과제별 누적 시간과 약한 음정은 기록이 쌓이면 표시됩니다.';
}

/* ---------- 피치 게임 (12) ---------- */
var gameState = { playing: false, target: null, startedAt: 0, inZoneMs: 0, lastTs: 0, raf: null, samples: [] };
function gameStop() {
  if (gameState.raf) cancelAnimationFrame(gameState.raf);
  gameState.playing = false;
  gameState.target = null;
  $('gamePlay').disabled = false;
  $('gameStop').disabled = true;
}
function gameTick(pitch, ts) {
  if (!gameState.playing) return;
  var dt = gameState.lastTs ? ts - gameState.lastTs : 0;
  gameState.lastTs = ts;
  if (pitch && gameState.target !== null &&
      Math.abs(C.centsBetween(pitch, gameState.target, settings.a4)) <= 50) {
    gameState.inZoneMs += dt;
  }
  if (pitch) gameState.samples.push({ t: ts - gameState.startedAt, midiFloat: C.freqToMidi(pitch, settings.a4) });
}
function drawGame(elapsedMs) {
  var canvas = $('gameGraph');
  var g = canvas.getContext('2d');
  var W = canvas.width, H = canvas.height;
  g.clearRect(0, 0, W, H);
  var lo = 43, hi = 72;
  function X(t) { return t / 30000 * (W - 20) + 10; }
  function Y(m) { return H - (m - lo) / (hi - lo) * (H - 30) - 15; }
  gameState.gates.forEach(function (gate) {
    g.fillStyle = '#E7DACB';
    g.fillRect(X(gate.startMs), Y(gate.midi + 0.5), X(gate.endMs) - X(gate.startMs), Y(gate.midi - 0.5) - Y(gate.midi + 0.5));
    g.fillStyle = '#7A5F6D'; g.font = '18px sans-serif';
    g.fillText(fmtNote(gate.midi), X(gate.startMs) + 4, Y(gate.midi + 0.5) - 6);
  });
  g.strokeStyle = '#4A2C3A'; g.lineWidth = 4; g.lineJoin = 'round'; g.beginPath();
  var started = false;
  gameState.samples.forEach(function (s) {
    var x = X(s.t), y = Y(Math.max(lo, Math.min(hi, s.midiFloat)));
    if (!started) { g.moveTo(x, y); started = true; } else g.lineTo(x, y);
  });
  g.stroke();
  g.strokeStyle = '#9A6B7A'; g.lineWidth = 2;
  g.beginPath(); g.moveTo(X(elapsedMs), 0); g.lineTo(X(elapsedMs), H); g.stroke();
}
async function gamePlay() {
  if (gameState.playing) return;
  var token = soundGate.next();
  await enableMic();
  if (!soundGate.isCurrent(token)) return;
  var sug = C.comfortSuggestion(loadComfort().levels);
  var lo = sug ? sug.low : 48, hi = sug ? sug.high : 65;
  gameState.gates = [];
  for (var i = 0; i < 10; i++) {
    gameState.gates.push({ midi: lo + Math.floor(Math.random() * (hi - lo + 1)),
      startMs: i * 3000, endMs: (i + 1) * 3000 });
  }
  gameState.playing = true;
  gameState.inZoneMs = 0;
  gameState.samples = [];
  gameState.lastTs = 0;
  gameState.startedAt = performance.now() + 100;
  $('gamePlay').disabled = true;
  $('gameStop').disabled = false;
  var lastGate = -1;
  function frame(now) {
    if (!gameState.playing || !soundGate.isCurrent(token)) return;
    var elapsed = now - gameState.startedAt;
    if (elapsed >= 30000) {
      var score = Math.round(gameState.inZoneMs / 300);
      $('gameScore').textContent = '최종 점수 ' + score + '점 (구간 유지 ' + (Math.round(gameState.inZoneMs / 100) / 10) + '초/30초)';
      $('gameTarget').textContent = '게임 완료';
      gameStop();
      return;
    }
    var idx = Math.floor(Math.max(0, elapsed) / 3000);
    if (idx !== lastGate && elapsed >= 0) {
      lastGate = idx;
      gameState.target = gameState.gates[idx].midi;
      playTone(gameState.target, 0.8);
      $('gameTarget').textContent = '목표음 ' + fmtNote(gameState.target);
    }
    $('gameScore').textContent = '유지 ' + (Math.round(gameState.inZoneMs / 100) / 10) + '초 · 남은 ' + Math.ceil((30000 - elapsed) / 1000) + '초';
    drawGame(Math.max(0, elapsed));
    gameState.raf = requestAnimationFrame(frame);
  }
  gameState.raf = requestAnimationFrame(frame);
}
$('gamePlay').addEventListener('click', gamePlay);
$('gameStop').addEventListener('click', function () { soundGate.invalidate(); gameStop(); stopLiveTones(); });

/* ---------- 설정 UI (B4·B7·B10·B11) ---------- */
function applySettingsToUi() {
  $('setNotation').value = settings.notation;
  $('setA4').value = settings.a4;
  $('setA4Val').textContent = settings.a4;
  $('setDelay').value = settings.delayMs;
  $('setDelayVal').textContent = settings.delayMs;
  $('setGuideExclude').value = String(settings.guideExclude || 0);
  if (settings.breath) {
    $('breathIn').value = String(settings.breath.inSec || 4);
    $('breathHold').value = String(settings.breath.holdSec || 0);
    $('breathOut').value = String(settings.breath.outSec || 6);
    $('breathReps').value = String(settings.breath.reps || 6);
    $('breathVibrate').value = String(settings.breath.vibrate || 0);
  }
  if (settings.noiseBaseline) {
    $('noiseNote').textContent = '소음 기준선 적용 중 (레벨 ' + settings.noiseBaseline.toFixed(3) + ' 미만은 음정으로 보지 않음)';
  }
}
function refreshNotation() {
  [humState, yaState].forEach(function (st) { /* 노트 칩 다시 그림 */ });
  document.querySelectorAll('#humRoot, #yaRoot').forEach(function (sel) {
    sel.dispatchEvent(new Event('change'));
  });
  renderRange(); renderComfort(); renderWeekly();
  humView(currentPitch); yaView(currentPitch); glideView(currentPitch);
}
$('setNotation').addEventListener('change', function () {
  settings.notation = $('setNotation').value;
  saveSettings(); refreshNotation();
});
$('setA4').addEventListener('input', function () {
  settings.a4 = parseInt($('setA4').value, 10);
  $('setA4Val').textContent = settings.a4;
  saveSettings();
});
$('setDelay').addEventListener('input', function () {
  settings.delayMs = parseInt($('setDelay').value, 10);
  $('setDelayVal').textContent = settings.delayMs;
  saveSettings();
});
$('setGuideExclude').addEventListener('change', function () {
  settings.guideExclude = parseInt($('setGuideExclude').value, 10);
  saveSettings();
});
$('noiseCalBtn').addEventListener('click', async function () {
  if (!(await enableMic())) return;
  $('noiseNote').textContent = '측정 중… 2초간 조용히 해주세요.';
  var levels = [];
  var iv = setInterval(function () { levels.push(currentLevel); }, 50);
  setTimeout(function () {
    clearInterval(iv);
    var avg = levels.reduce(function (s, v) { return s + v; }, 0) / Math.max(1, levels.length);
    settings.noiseBaseline = Math.round(avg * 2 * 1000) / 1000; // 평균의 2배를 기준선으로 (앱 기본값)
    saveSettings();
    applySettingsToUi();
  }, 2000);
});

/* ---------- 탭 템포 (B8) ---------- */
var tapTimes = [];
$('stTap').addEventListener('click', function () {
  var now = performance.now();
  tapTimes = tapTimes.filter(function (t) { return now - t < 3000; });
  tapTimes.push(now);
  if (tapTimes.length >= 3) {
    var intervals = [];
    for (var i = 1; i < tapTimes.length; i++) intervals.push(tapTimes[i] - tapTimes[i - 1]);
    var avg = intervals.reduce(function (s, v) { return s + v; }, 0) / intervals.length;
    var bpm = Math.max(40, Math.min(120, Math.round(60000 / avg)));
    $('bpm').value = bpm;
    $('bpmVal').textContent = bpm;
  }
});

/* ---------- Wake Lock (B9) ---------- */
var wakeLock = null;
async function updateWakeLock() {
  try {
    if (practiceBusy() && !wakeLock && 'wakeLock' in navigator) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', function () { wakeLock = null; });
    } else if (!practiceBusy() && wakeLock) {
      await wakeLock.release();
      wakeLock = null;
    }
  } catch (e) { wakeLock = null; }
}
setInterval(updateWakeLock, 2000);

/* ---------- 백업 (B6) ---------- */
function collectLocalData() {
  return {
    records: loadRecords(), range: loadRange(), tasks: loadTasks(),
    settings: settings, comfort: loadComfort(),
    melody: JSON.parse(localStorage.getItem(MELODY_KEY) || 'null'),
    pitchMatch: loadMatchHistory(),
    updatedAt: Number(localStorage.getItem('jhpVocalSyncUpdatedAt')) || 0
  };
}
function applyLocalData(data) {
  if (data.records) localStorage.setItem(RECORD_KEY, JSON.stringify(data.records));
  if (data.range) localStorage.setItem(RANGE_KEY, JSON.stringify(data.range));
  if (data.tasks) localStorage.setItem(TASK_KEY, JSON.stringify(data.tasks));
  if (data.settings) { Object.assign(settings, data.settings); localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }
  if (data.comfort) localStorage.setItem(COMFORT_KEY, JSON.stringify(data.comfort));
  if (data.melody) localStorage.setItem(MELODY_KEY, JSON.stringify(data.melody));
  if (data.pitchMatch) localStorage.setItem(MATCH_KEY, JSON.stringify(data.pitchMatch));
  applySettingsToUi(); restoreMelodyUi(); renderRecords(); renderRange(); renderRoutine();
  renderComfort(); renderWeekly(); refreshNotation();
}
$('backupExport').addEventListener('click', function () {
  var data = Object.assign({ app: 'vocal', version: C.APP_VERSION, exportedAt: new Date().toISOString() }, collectLocalData());
  var blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = 'vocal-backup-' + C.todayKey() + '.json';
  a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); }, 1000);
});
$('backupImportBtn').addEventListener('click', function () { $('backupImport').click(); });
$('backupImport').addEventListener('change', function () {
  var file = $('backupImport').files[0];
  if (!file) return;
  file.text().then(function (text) {
    var data;
    try { data = JSON.parse(text); } catch (e) { alert('백업 파일을 읽을 수 없습니다.'); return; }
    var err = C.validateBackup(data);
    if (err) { alert(err); return; }
    if (!confirm('백업 데이터를 현재 데이터와 합칠까요?')) return;
    applyLocalData(C.mergeSyncData(collectLocalData(), data));
    markSyncDirty();
    $('backupNote').textContent = '백업을 가져와 합쳤습니다.';
  });
  $('backupImport').value = '';
});
$('wipeBtn').addEventListener('click', async function () {
  if (!confirm('이 기기의 연습 기록·음역·과제·설정·녹음을 전부 삭제할까요? 계정에 동기화된 데이터는 남습니다.')) return;
  [RECORD_KEY, RANGE_KEY, TASK_KEY, SETTINGS_KEY, COMFORT_KEY, MELODY_KEY, MATCH_KEY, SONG_KEY,
   'jhpVocalSyncUpdatedAt'].forEach(function (k) { localStorage.removeItem(k); });
  try { await recDbClear(); } catch (e) {}
  location.reload();
});

/* ---------- 구글 로그인 동기화 ---------- */
var FIREBASE_CONFIG = {
  apiKey: 'AIzaSyAPF1e1n5jS6YALzl0bJDGmDvOH1jhSU_g',
  authDomain: 'exercise-abddb.firebaseapp.com',
  projectId: 'exercise-abddb',
  storageBucket: 'exercise-abddb.firebasestorage.app',
  messagingSenderId: '887574653012',
  appId: '1:887574653012:web:deac9acecc61763d325c1',
};
var syncUser = null, syncDb = null, syncPushTimer = null, syncFailureCode = null;
function renderSyncStatus() {
  var el = $('syncStatus');
  if (syncUser) {
    el.textContent = (syncUser.email || syncUser.displayName || 'Google 계정') + '으로 로그인됨 — 변경 사항이 계정에 동기화됩니다.' +
      (syncFailureCode ? ' (마지막 동기화 실패: ' + syncFailureCode + ')' : '');
    $('syncLogin').hidden = true;
    $('syncLogout').hidden = false;
  } else {
    el.textContent = '게스트로 사용 중입니다. 로그인 없이 모든 기능을 쓸 수 있고, 데이터는 이 기기에 저장됩니다.' +
      (syncFailureCode ? ' (동기화 실패: ' + syncFailureCode + ')' : '');
    $('syncLogin').hidden = false;
    $('syncLogout').hidden = true;
  }
}
async function pushSync() {
  if (!syncUser || !syncDb) return;
  var data = C.sanitizeForFirestore(collectLocalData());
  var updatedAt = data.updatedAt || Date.now();
  data.updatedAt = updatedAt;
  await syncDb.collection('vocalUsers').doc(syncUser.uid).set({
    app: 'vocal', data: data, updatedAt: updatedAt
  });
  localStorage.setItem('jhpVocalSyncUpdatedAt', String(updatedAt));
  syncFailureCode = null;
  renderSyncStatus();
}
function scheduleSyncPush() {
  localStorage.setItem('jhpVocalSyncUpdatedAt', String(Date.now()));
  if (!syncUser) return;
  clearTimeout(syncPushTimer);
  syncPushTimer = setTimeout(function () {
    pushSync().catch(function (e) {
      syncFailureCode = (e && e.code) || 'unknown';
      renderSyncStatus();
    });
  }, 800);
}
window.__vocalMarkDirty = scheduleSyncPush;
async function pullSync() {
  var snap = await syncDb.collection('vocalUsers').doc(syncUser.uid).get();
  var cloud = snap.exists ? snap.data() : null;
  var local = collectLocalData();
  if (!cloud || !cloud.data) { await pushSync(); return; }
  var merged = C.mergeSyncData(local, cloud.data);
  applyLocalData(merged);
  localStorage.setItem('jhpVocalSyncUpdatedAt', String(merged.updatedAt || Date.now()));
  await pushSync();
}
function initSync() {
  if (typeof firebase === 'undefined') {
    $('syncStatus').textContent = '게스트로 사용 중입니다. (동기화 모듈을 불러오지 못해 이 기기에만 저장됩니다)';
    $('syncLogin').disabled = true;
    return;
  }
  if (!firebase.apps.length) firebase.initializeApp(FIREBASE_CONFIG);
  syncDb = firebase.firestore();
  var auth = firebase.auth();
  auth.getRedirectResult().catch(function () {});
  auth.onAuthStateChanged(async function (user) {
    syncUser = user;
    renderSyncStatus();
    if (!user) return;
    try { await pullSync(); }
    catch (e) {
      syncFailureCode = (e && e.code) || 'unknown';
      renderSyncStatus();
    }
  });
  $('syncLogin').addEventListener('click', async function () {
    var provider = new firebase.auth.GoogleAuthProvider();
    try { await auth.signInWithPopup(provider); }
    catch (e) {
      if (e.code === 'auth/popup-blocked' || e.code === 'auth/popup-closed-by-user' ||
          e.code === 'auth/cancelled-popup-request') {
        try { await auth.signInWithRedirect(provider); }
        catch (e2) { syncFailureCode = (e2 && e2.code) || 'unknown'; renderSyncStatus(); }
      } else { syncFailureCode = (e && e.code) || 'unknown'; renderSyncStatus(); }
    }
  });
  $('syncLogout').addEventListener('click', async function () {
    await auth.signOut();
    renderSyncStatus();
  });
}

/* ---------- 도구 플레이어 정지/바쁨 ---------- */
function stopToolsPlayers() {
  if (typeof comfortStop === 'function') comfortStop();
  if (typeof matchStop === 'function') matchStop();
  if (typeof melodyStop === 'function') melodyStop();
  if (typeof breathStop === 'function') breathStop();
  if (typeof gameStop === 'function') gameStop();
}
function toolsBusy() {
  return !!(comfortState.playing || matchState.playing || melodyState.playing ||
    breathState.playing || gameState.playing);
}

/* ---------- 초기화 ---------- */
function restoreMelodyUi() {
  try {
    var m = JSON.parse(localStorage.getItem(MELODY_KEY) || 'null');
    if (m) {
      $('melodyInput').value = m.text || '';
      $('melodyTempo').value = m.tempo || 80;
      $('melodyTempoVal').textContent = m.tempo || 80;
      $('melodyKey').value = m.key || '0';
      $('melodyLoop').value = m.loop || '1';
    }
  } catch (e) {}
  try {
    var song = JSON.parse(localStorage.getItem(SONG_KEY) || 'null');
    if (song) {
      $('songTitle').value = song.title || '';
      $('songLow').value = song.low || '48';
      $('songHigh').value = song.high || '65';
    }
  } catch (e) {}
}
applySettingsToUi();
restoreMelodyUi();
renderComfort();
renderWeekly();
renderSongResult();
drawMelody(0);
comfortView(null);
matchView(null);
initSync();

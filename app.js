'use strict';
var C = window.VocalCore;
var $ = function (id) { return document.getElementById(id); };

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
  stopLiveTones();
  stopPlaybackAudios();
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
  var freq = C.midiToFreq(midi);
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
var currentPitch = null, currentLevel = 0;
var pitchListeners = [];

function micError(msg) {
  var el = $('micMsg');
  el.textContent = msg;
  el.hidden = !msg;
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
  if (pitchRafId === null) pitchRafId = requestAnimationFrame(pitchLoop);
  return true;
}
function finishDisableMic() {
  if (pitchRafId !== null) cancelAnimationFrame(pitchRafId);
  pitchRafId = null;
  if (micStream) micStream.getTracks().forEach(function (t) { t.stop(); });
  if (micSource) { try { micSource.disconnect(); } catch (e) {} }
  micStream = null; micSource = null; analyser = null; micBuf = null;
  currentPitch = null; currentLevel = 0;
  pitchListeners.forEach(function (fn) { fn(null, 0); });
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
  // 피치 계산은 약 60ms 간격 (autocorrelation 부하 조절)
  if (ts - lastPitchAt > 60) {
    lastPitchAt = ts;
    currentPitch = C.detectPitch(micBuf, audioCtx.sampleRate);
  }
  pitchListeners.forEach(function (fn) { fn(currentPitch, currentLevel); });
}

/* ---------- 피치 표시 공통 ---------- */
function makePitchView(nowId, hzId, centsId, needleId, getTarget) {
  return function (pitch) {
    var target = getTarget();
    if (!pitch) {
      $(nowId).textContent = '–';
      $(hzId).textContent = micStream ? '소리를 내면 음이 표시됩니다' : '마이크를 켜면 음이 표시됩니다';
      $(centsId).textContent = target ? '목표음 ' + C.midiToName(target) : '목표음 –';
      $(needleId).style.left = 'calc(50% - 6px)';
      $(needleId).classList.remove('in-tune');
      return;
    }
    var midi = C.freqToMidi(pitch);
    $(nowId).textContent = C.midiToName(midi) + ' ' + C.midiToSolfege(midi);
    $(hzId).textContent = Math.round(pitch) + ' Hz';
    if (target) {
      var cents = C.centsBetween(pitch, target);
      var clamped = Math.max(-100, Math.min(100, cents));
      $(needleId).style.left = 'calc(' + (50 + clamped / 2) + '% - 6px)';
      $(needleId).classList.toggle('in-tune', Math.abs(cents) <= 25);
      $(centsId).textContent = '목표음 ' + C.midiToName(target) + ' · ' +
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
    opt.textContent = C.midiToName(m) + ' ' + C.midiToSolfege(m);
    if (m === defaultMidi) opt.selected = true;
    sel.appendChild(opt);
  }
}
function renderNotes(container, notes, onTap) {
  container.innerHTML = '';
  notes.forEach(function (midi, i) {
    var d = document.createElement('div');
    d.className = 'note';
    d.innerHTML = C.midiToSolfege(midi) + '<small>' + C.midiToName(midi) + '</small>';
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
  $(cfg.playId).addEventListener('click', function () {
    if (cfg.playOverride && cfg.playOverride()) return;
    play();
  });
  $(cfg.stopId).addEventListener('click', function () {
    soundGate.invalidate(); stop();
    if (cfg.onStop) cfg.onStop();
  });
  state.stop = stop;
  refresh();
  return state;
}

fillRootSelect($('humRoot'), 48); // C3
fillRootSelect($('yaRoot'), 48);
var humState = makeScalePlayer({
  rootId: 'humRoot', tempoId: 'humTempo', notesId: 'humNotes', playId: 'humPlay', stopId: 'humStop', shiftId: 'humShift',
  playOverride: function () {
    if ($('humMode').value !== 'glide') return false;
    playGlide();
    return true;
  },
  onStop: function () { if (typeof glideState !== 'undefined' && glideState) glideState.stop(); }
});
var yaState = makeScalePlayer({
  rootId: 'yaRoot', tempoId: 'yaTempo', notesId: 'yaNotes', playId: 'yaPlay', stopId: 'yaStop', shiftId: 'yaShift',
  onNoteEnd: function (levels) {
    var ratio = C.endHoldRatio(levels);
    $('yaHold').textContent = ratio === null ? '끝소리 유지 – (마이크 입력 부족)' : '끝소리 유지 ' + ratio + '%';
  }
});
var humView = makePitchView('humNow', 'humHz', 'humCents', 'humNeedle', function () { return humState.target; });
var yaView = makePitchView('yaNow', 'yaHz', 'yaCents', 'yaNeedle', function () { return yaState.target; });
pitchListeners.push(function (pitch, level) {
  humView(pitch); yaView(pitch);
  $('yaLevel').style.width = Math.min(100, level * 220) + '%';
  $('stLevel').style.width = Math.min(100, level * 220) + '%';
  if (yaState.playing && yaState.target) yaState.levels.push(level);
});
humView(null); yaView(null);


/* ---------- 허밍 글라이드(사이렌) ---------- */
fillNoteSelect($('humGlideRoot'), 41, 55, 47); // 기본 B2
fillNoteSelect($('humGlidePeak'), 60, 69, 65); // 기본 F4 (시작 음에서 약 한 옥타브 반 위)
var glideState = { playing: false, raf: null, target: null };
var GLIDE_TARGET_DEFAULT = '흉성에서 두성으로 넘어가는 구간이 끊기지 않게, 앵앵 컨셉을 유지한 채 입을 다물고 미끄러지듯 오르내리세요. 소리를 키우거나 쥐어짜지 않기.';
function glideStop() {
  if (glideState.raf !== null) cancelAnimationFrame(glideState.raf);
  glideState.raf = null;
  glideState.playing = false;
  glideState.target = null;
  if (typeof humState !== 'undefined' && humState) humState.target = null;
  stopLiveTones(); // 지금 울리는 글라이드 음도 즉시 끊는다
  $('humPlay').disabled = false;
  $('humStop').disabled = true;
  $('humGlideTarget').textContent = GLIDE_TARGET_DEFAULT;
}
glideState.stop = glideStop;
async function playGlide() {
  if (glideState.playing || humState.playing) return;
  var token = soundGate.next();
  await enableMic(); // 실패해도 가이드 재생은 진행
  if (!soundGate.isCurrent(token)) return; // 기다리는 사이 탭 전환/백그라운드로 정지됨
  var ac = ctx();
  var startMidi = parseInt($('humGlideRoot').value, 10);
  var peakMidi = parseInt($('humGlidePeak').value, 10);
  var cycleSec = parseInt($('humGlideSec').value, 10);
  var reps = parseInt($('humGlideReps').value, 10);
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
    osc.frequency.setValueAtTime(C.midiToFreq(startMidi) * h[0], t);
    for (var i = 0; i < reps; i++) {
      osc.frequency.exponentialRampToValueAtTime(C.midiToFreq(peakMidi) * h[0], t + cycleSec * (i + 0.5));
      osc.frequency.exponentialRampToValueAtTime(C.midiToFreq(startMidi) * h[0], t + cycleSec * (i + 1));
    }
    var g = ac.createGain();
    g.gain.value = h[1];
    osc.connect(g); g.connect(gain);
    trackTone(osc, gain);
    osc.start(t); osc.stop(t + totalSec + 0.05);
  });
  glideState.playing = true;
  $('humPlay').disabled = true;
  $('humStop').disabled = false;
  var startAt = performance.now() + 50;
  function glideFrame(now) {
    if (!glideState.playing || !soundGate.isCurrent(token)) return;
    var elapsed = (now - startAt) / 1000;
    if (elapsed >= totalSec) { glideStop(); return; }
    if (elapsed >= 0) {
      var midi = C.glideMidiAt(startMidi, peakMidi, cycleSec, elapsed);
      glideState.target = midi;
      humState.target = midi; // 피치 오차 표시가 움직이는 목표음을 따라간다
      $('humGlideTarget').textContent = '목표음 ' + C.midiToName(midi) + ' · ' +
        Math.round(C.midiToFreq(midi)) + ' Hz · ' +
        (Math.floor(elapsed / cycleSec) + 1) + '/' + reps + '회';
      humView(currentPitch); // 마이크가 꺼져 있어도 목표음 표시를 갱신
    }
    glideState.raf = requestAnimationFrame(glideFrame);
  }
  glideState.raf = requestAnimationFrame(glideFrame);
}
$('humMode').addEventListener('change', function () {
  stopAllSound(); // 모드를 바꾸면 재생 중이던 소리부터 정지
  var glide = $('humMode').value === 'glide';
  $('humGlideControls').hidden = !glide;
  $('humScaleControls').hidden = glide;
  $('humPlay').textContent = glide ? '글라이드 재생 · 따라 부르기' : '스케일 재생 · 따라 부르기';
});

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
  playClick(b.accent && !b.hold);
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
  stStep(token);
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
function saveRecords(list) { localStorage.setItem(RECORD_KEY, JSON.stringify(list)); }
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

/* ---------- 녹음 ---------- */
var recorder = null, recChunks = [], recStart = 0, recInterval = null;
var abSlots = { A: null, B: null };
$('recBtn').addEventListener('click', async function () {
  if (recorder && recorder.state === 'recording') { recorder.stop(); return; }
  if (!(await enableMic())) return;
  if (document.hidden) return; // 백그라운드에서는 녹음을 시작하지 않는다
  if (typeof MediaRecorder === 'undefined') {
    micError('이 브라우저에서는 녹음을 지원하지 않습니다.');
    return;
  }
  recChunks = [];
  recorder = new MediaRecorder(micStream);
  recorder.ondataavailable = function (e) { if (e.data.size) recChunks.push(e.data); };
  recorder.onstop = function () {
    clearInterval(recInterval);
    $('recBtn').textContent = '녹음 시작';
    $('recTime').textContent = '';
    var blob = new Blob(recChunks, { type: recorder.mimeType || 'audio/webm' });
    var url = URL.createObjectURL(blob);
    var now = new Date();
    var li = document.createElement('li');
    li.className = 'rec';
    var label = document.createElement('span');
    label.textContent = '녹음 ' + String(now.getHours()).padStart(2, '0') + ':' +
      String(now.getMinutes()).padStart(2, '0') + ' · ' +
      C.formatDuration((Date.now() - recStart) / 1000);
    var audio = document.createElement('audio');
    audio.controls = true;
    audio.src = url;
    var abRow = document.createElement('div');
    abRow.className = 'row btns';
    ['A', 'B'].forEach(function (slot) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = slot + '로 선택';
      b.addEventListener('click', function () {
        abSlots[slot] = { url: url, label: label.textContent };
        $('abNote').textContent = 'A: ' + (abSlots.A ? abSlots.A.label : '미선택') + ' / B: ' + (abSlots.B ? abSlots.B.label : '미선택');
        $('abPlay').disabled = !(abSlots.A && abSlots.B);
      });
      abRow.appendChild(b);
    });
    li.appendChild(label); li.appendChild(audio); li.appendChild(abRow);
    $('recList').prepend(li);
    if (micOffPending) { micOffPending = false; finishDisableMic(); }
  };
  recorder.start();
  recStart = Date.now();
  $('recBtn').textContent = '녹음 정지';
  recInterval = setInterval(function () {
    $('recTime').textContent = C.formatDuration((Date.now() - recStart) / 1000);
  }, 500);
});

/* ---------- 버전 표시 · 업데이트 확인 ---------- */
// 버전 단일 소스(core.js APP_VERSION)로 헤더/푸터 표시를 맞춘다.
$('appVersion').textContent = 'v' + C.APP_VERSION;
$('footerVersion').textContent = 'JHP Vocal v' + C.APP_VERSION + ' · 2026-12-26 레슨 피드백 기준';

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
    tonePlaying: liveTones.size > 0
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
var centsHist = { hum: [], ya: [] };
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
      C.midiToName(r.min) + ' · 최고 ' + C.midiToName(r.max) + '</span></span>';
    ul.appendChild(li);
  });
  if (!ul.children.length) ul.innerHTML = '<li><span class="grow">마이크를 켜고 소리를 내면 날짜별 음역이 쌓입니다.</span></li>';
}
renderRange();
pitchListeners.push(function (pitch) {
  if (!pitch) return;
  var midi = Math.round(C.freqToMidi(pitch));
  if (midi < 36 || midi > 84) return;
  var expanded = false;
  if (sessionMin === null || midi < sessionMin) { sessionMin = midi; expanded = true; }
  if (sessionMax === null || midi > sessionMax) { sessionMax = midi; expanded = true; }
  var text = '세션 음역 ' + C.midiToName(sessionMin) + ' ~ ' + C.midiToName(sessionMax);
  $('sessionRange1').textContent = text;
  $('sessionRange2').textContent = text;
  if (expanded) {
    var data = loadRange(), today = C.todayKey();
    var cur = data[today] || { min: midi, max: midi };
    cur.min = Math.min(cur.min, midi); cur.max = Math.max(cur.max, midi);
    data[today] = cur;
    localStorage.setItem(RANGE_KEY, JSON.stringify(data));
    renderRange();
  }
  [['hum', humState.target, 'humStability'], ['ya', yaState.target, 'yaStability']].forEach(function (cfg) {
    if (!cfg[1]) return;
    var hist = centsHist[cfg[0]];
    hist.push(C.centsBetween(pitch, cfg[1]));
    if (hist.length > 30) hist.shift();
    var st = C.pitchStability(hist);
    if (st) $(cfg[2]).textContent = '안정도 ' + st.label + ' (±' + st.sd + '센트)';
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
      localStorage.setItem(TASK_KEY, JSON.stringify(tasks));
      renderRoutine();
    });
    li.appendChild(grow); li.appendChild(del);
    tul.appendChild(li);
  });
}
function applyCondition() {
  var bad = $('condition').value === 'bad';
  $('conditionNote').hidden = !bad;
  [['humRoot', 45], ['yaRoot', 45], ['humGlideRoot', 45], ['humGlidePeak', 60]].forEach(function (cfg) {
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
  localStorage.setItem(TASK_KEY, JSON.stringify(tasks));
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

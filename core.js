// Vocal 코어 로직 (브라우저/Node 공용)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VocalCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var APP_VERSION = 16; // 버전 단일 소스. version.json·자산 ?v=·SW 캐시 번호와 일치시킨다.
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var SOLFEGE = ['도', '도#', '레', '레#', '미', '파', '파#', '솔', '솔#', '라', '라#', '시'];

  function midiToFreq(midi, a4) { return (a4 || 440) * Math.pow(2, (midi - 69) / 12); }
  function freqToMidi(freq, a4) { return 69 + 12 * Math.log2(freq / (a4 || 440)); }
  function midiToName(midi) {
    var m = Math.round(midi);
    return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  }
  function midiToSolfege(midi) {
    var m = Math.round(midi);
    return SOLFEGE[((m % 12) + 12) % 12];
  }
  // 목표음 대비 오차(센트). 양수 = 높음, 음수 = 낮음
  function centsBetween(freq, targetMidi, a4) {
    if (!freq || freq <= 0) return null;
    return Math.round((freqToMidi(freq, a4) - targetMidi) * 100);
  }
  // 메이저 스케일: 올라갔다 내려오기 (꼭대기 중복 없음)
  function scaleNotes(rootMidi, octaves) {
    var steps = [0, 2, 4, 5, 7, 9, 11, 12];
    var up = [];
    var total = (octaves || 1) * 7;
    for (var i = 0; i <= total; i++) {
      var oct = Math.floor(i / 7);
      var idx = i % 7;
      up.push(rootMidi + oct * 12 + steps[idx]);
    }
    var down = up.slice(0, -1).reverse();
    return up.concat(down);
  }
  // 글라이드(사이렌) 궤적: cycleSec 동안 시작 음 -> 최고 음 -> 시작 음을
  // 미디(로그 주파수) 공간에서 삼각파로 오르내린다. elapsedSec는 재생 시작 후 경과.
  function glideMidiAt(startMidi, peakMidi, cycleSec, elapsedSec) {
    if (!(cycleSec > 0)) return startMidi;
    var phase = ((elapsedSec % cycleSec) + cycleSec) % cycleSec / cycleSec; // 0..1
    var t = phase < 0.5 ? phase * 2 : (1 - phase) * 2; // 0->1->0
    return startMidi + (peakMidi - startMidi) * t;
  }
  function glideFreqAt(startMidi, peakMidi, cycleSec, elapsedSec, a4) {
    return midiToFreq(glideMidiAt(startMidi, peakMidi, cycleSec, elapsedSec), a4);
  }
  function rms(buffer) {
    var sum = 0;
    for (var i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
    return Math.sqrt(sum / buffer.length);
  }
  // autocorrelation 피치 감지. 반환: {freq, clarity} 또는 null (B1: 신뢰도 병행)
  function detectPitchDetailed(buffer, sampleRate) {
    var level = rms(buffer);
    if (level < 0.01) return null;
    var size = buffer.length;
    var maxLag = Math.floor(sampleRate / 60);   // 최저 60Hz
    var minLag = Math.floor(sampleRate / 1200); // 최고 1200Hz
    if (maxLag >= size) maxLag = size - 1;
    var bestLag = -1, bestCorr = 0;
    // 정규화 상관
    var corr = new Float32Array(maxLag + 1);
    for (var lag = minLag; lag <= maxLag; lag++) {
      var sum = 0, normA = 0, normB = 0;
      for (var i = 0; i + lag < size; i++) {
        sum += buffer[i] * buffer[i + lag];
        normA += buffer[i] * buffer[i];
        normB += buffer[i + lag] * buffer[i + lag];
      }
      var c = (normA > 0 && normB > 0) ? sum / Math.sqrt(normA * normB) : 0;
      corr[lag] = c;
      if (c > bestCorr) { bestCorr = c; bestLag = lag; }
    }
    if (bestLag < 0 || bestCorr < 0.85) return null;
    // 옥타브 오류 방지: 상관값이 최고치에 근접하는 가장 작은 lag의 피크를 선택
    var thresh = Math.max(0.9, bestCorr - 0.03);
    for (var l = Math.max(minLag, 2); l < bestLag; l++) {
      if (corr[l] >= thresh && corr[l] >= corr[l - 1] && corr[l] >= corr[l + 1]) { bestLag = l; break; }
    }
    // 포물선 보간
    var shift = 0;
    if (bestLag > minLag && bestLag < maxLag) {
      var a = corr[bestLag - 1], b = corr[bestLag], c2 = corr[bestLag + 1];
      var denom = a - 2 * b + c2;
      if (denom !== 0) shift = 0.5 * (a - c2) / denom;
    }
    return { freq: sampleRate / (bestLag + shift), clarity: Math.round(bestCorr * 1000) / 1000 };
  }
  function detectPitch(buffer, sampleRate) {
    var r = detectPitchDetailed(buffer, sampleRate);
    return r ? r.freq : null;
  }
  // 스타카토 1사이클: 야 하 야 하(길게). 박 단위 배열
  function staccatoCycle(longBeats) {
    var lb = longBeats || 4;
    var beats = [
      { label: '야', accent: true, long: false },
      { label: '하', accent: false, long: false },
      { label: '야', accent: true, long: false },
      { label: '하', accent: false, long: true }
    ];
    for (var i = 1; i < lb; i++) beats.push({ label: '하~', accent: false, long: true, hold: true });
    return beats;
  }
  // 끝소리 유지: 앞부분 평균 레벨 대비 마지막 구간 평균 레벨 비율(%)
  function endHoldRatio(levels) {
    if (!levels || levels.length < 4) return null;
    var n = levels.length;
    var headEnd = Math.max(1, Math.floor(n * 0.5));
    var tailStart = Math.floor(n * 0.75);
    function avg(arr) { return arr.reduce(function (s, v) { return s + v; }, 0) / arr.length; }
    var head = avg(levels.slice(0, headEnd));
    var tail = avg(levels.slice(tailStart));
    if (head <= 0) return null;
    return Math.round((tail / head) * 100);
  }
  function formatDuration(sec) {
    sec = Math.max(0, Math.round(sec));
    var m = Math.floor(sec / 60), s = sec % 60;
    if (m === 0) return s + '초';
    return m + '분' + (s ? ' ' + s + '초' : '');
  }
  function todayKey(date) {
    var d = date || new Date();
    var mm = String(d.getMonth() + 1).padStart(2, '0');
    var dd = String(d.getDate()).padStart(2, '0');
    return d.getFullYear() + '-' + mm + '-' + dd;
  }
  // 오늘 연습 루틴 구성. 강사가 횟수·시간을 지정하지 않았으므로 참고용 구성이다.
  // condition: 'good' | 'normal' | 'bad'(통증·쉰 목소리 -> 고음 구간 제외)
  function routinePlan(minutes, customTasks, condition) {
    var base = {
      10: [1, 2, 2, 2, 2, 1],
      20: [2, 5, 4, 4, 3, 2],
      30: [3, 8, 6, 6, 4, 3]
    }[minutes] || [2, 5, 4, 4, 3, 2];
    var steps = [
      { title: '워밍업 · 낮은 음 허밍', tab: 'hum', minutes: base[0], desc: '앵앵 느낌을 약하게 먼저 만들기' },
      { title: '과제 1 · 허밍 · 컨셉 유지', tab: 'hum', minutes: base[1], desc: '저음부터 고음까지 풀리지 않게' },
      { title: '글라이드 · 흉성-두성 연결', tab: 'glide', minutes: base[2], desc: '전환 구간이 끊기지 않게 미끄러지듯' },
      { title: '과제 2 · 스타카토 호흡', tab: 'staccato', minutes: base[3], desc: '각각 끊어서, 마지막 하 길게' },
      { title: '과제 3 · 스케일 발성', tab: 'ya', minutes: base[4], desc: '안 커지게, 끝소리 유지' },
      { title: '모음 · 아·에·이·오·우', tab: 'hum', minutes: base[5], desc: '가이드음에 맞춰 모음 강조, 받침은 살짝' }
    ];
    if (condition === 'bad') {
      steps[4] = { title: '스케일 발성 제외 (목 컨디션)', tab: 'ya', minutes: 0, desc: '통증·쉰 목소리일 때는 고음 구간을 빼고 낮은 음역만', excluded: true };
      steps[1].desc += ' · 낮은 음역으로 제한';
    }
    (customTasks || []).forEach(function (t) {
      steps.push({ title: '레슨 과제 · ' + t, tab: null, minutes: null, desc: '직접 입력한 과제' });
    });
    steps.push({ title: '곡 한 소절 (선택)', tab: null, minutes: null, desc: '발성 단계가 끝나면 비중을 늘리기', optional: true });
    return steps;
  }
  // 최근 센트 오차들의 표준편차로 본 안정도
  function pitchStability(centsList) {
    if (!centsList || centsList.length < 5) return null;
    var mean = centsList.reduce(function (s, v) { return s + v; }, 0) / centsList.length;
    var variance = centsList.reduce(function (s, v) { return s + (v - mean) * (v - mean); }, 0) / centsList.length;
    var sd = Math.round(Math.sqrt(variance));
    return { sd: sd, label: sd <= 15 ? '안정' : sd <= 35 ? '보통' : '흔들림' };
  }
  // 소리 재생 세대 토큰: 정지(invalidate) 이후에 뒤늦게 실행되는 타이머/콜백이
  // 소리를 다시 내지 못하게 막는다. 재생 시작 시 next()로 새 토큰을 받고,
  // 콜백마다 isCurrent(token)를 확인한다.
  function createGenerationGate() {
    var generation = 0;
    return {
      next: function () { return ++generation; },
      current: function () { return generation; },
      invalidate: function () { return ++generation; },
      isCurrent: function (token) { return token === generation; }
    };
  }
  // 배포본 version.json 파싱. 유효한 양의 정수 버전만 인정한다.
  function parseDeployedVersion(data) {
    if (!data || typeof data !== 'object') return null;
    var v = Number(data.version);
    if (!Number.isInteger(v) || v <= 0) return null;
    return v;
  }
  // 실행 버전 vs 배포 버전: 'update'(새 버전 있음) | 'latest' | 'unknown'(비교 불가)
  function compareVersions(current, deployed) {
    var c = Number(current), d = Number(deployed);
    if (!Number.isInteger(c) || c <= 0 || !Number.isInteger(d) || d <= 0) return 'unknown';
    return d > c ? 'update' : 'latest';
  }
  // 연습 중 판정: 하나라도 동작 중이면 업데이트 reload를 미룬다.
  function isPracticeBusy(flags) {
    if (!flags) return false;
    return !!(flags.scalePlaying || flags.glidePlaying || flags.metronome || flags.recording ||
      flags.playback || flags.routineTimer || flags.tonePlaying);
  }
  // 업데이트 결정: 'apply'(즉시 자동 적용) | 'wait'(연습 종료 대기) |
  // 'latest' | 'blocked'(직전 자동 reload가 새 빌드를 못 가져옴, 무한 reload 방지) | 'unknown'
  function updateDecision(opts) {
    var cmp = compareVersions(opts && opts.current, opts && opts.deployed);
    if (cmp === 'unknown') return 'unknown';
    if (cmp === 'latest') return 'latest';
    if (Number(opts.lastAttemptTarget) === Number(opts.deployed)) return 'blocked';
    return opts.busy ? 'wait' : 'apply';
  }

  /* ---------- v16 추가 ---------- */
  // 표기 방식 (B10): 'name'(C4) | 'solfege'(도) | 'korean'(1옥타브 도) | 'hz'
  function formatNote(midi, mode, freq, a4) {
    var m = Math.round(midi);
    if (mode === 'solfege') return midiToSolfege(m);
    if (mode === 'korean') return (Math.floor(m / 12) - 4) + '옥타브 ' + midiToSolfege(m);
    if (mode === 'hz') return Math.round(freq || midiToFreq(m, a4)) + 'Hz';
    return midiToName(m);
  }
  function median(arr) {
    if (!arr.length) return null;
    var a = arr.slice().sort(function (x, y) { return x - y; });
    var mid = Math.floor(a.length / 2);
    return a.length % 2 ? a[mid] : (a[mid - 1] + a[mid]) / 2;
  }
  // 안정도 지표 분리 (B3)
  function stabilityStats(centsList) {
    if (!centsList || centsList.length < 5) return null;
    var n = centsList.length;
    var mean = centsList.reduce(function (s, v) { return s + v; }, 0) / n;
    var variance = centsList.reduce(function (s, v) { return s + (v - mean) * (v - mean); }, 0) / n;
    var sd = Math.round(Math.sqrt(variance));
    var abs = centsList.map(Math.abs);
    return {
      sd: sd, label: sd <= 15 ? '안정' : sd <= 35 ? '보통' : '흔들림',
      meanCents: Math.round(mean),
      medianAbs: Math.round(median(abs)),
      within25: Math.round(abs.filter(function (v) { return v <= 25; }).length / n * 100),
      within50: Math.round(abs.filter(function (v) { return v <= 50; }).length / n * 100)
    };
  }
  // 음역 오검출 방지 (B2): 같은 음이 holdMs 이상 이어져야 음역으로 인정한다.
  function createRangeTracker(holdMs) {
    var hold = holdMs || 500;
    var candMidi = null, candSince = 0, lastAt = 0;
    var min = null, max = null;
    return {
      feed: function (midi, ts) {
        if (midi === null || midi === undefined) { candMidi = null; return null; }
        var m = Math.round(midi);
        if (m !== candMidi || ts - lastAt > 250) { candMidi = m; candSince = ts; }
        lastAt = ts;
        if (ts - candSince >= hold) {
          var expanded = false;
          if (min === null || m < min) { min = m; expanded = true; }
          if (max === null || m > max) { max = m; expanded = true; }
          return { min: min, max: max, expanded: expanded, confirmed: m };
        }
        return null;
      },
      reset: function () { candMidi = null; min = null; max = null; },
      range: function () { return min === null ? null : { min: min, max: max }; }
    };
  }
  // 비브라토·음정 이동 지표 (6): samples = [{t(ms), cents}]
  function vibratoStats(samples) {
    if (!samples || samples.length < 10) return null;
    var t0 = samples[0].t, t1 = samples[samples.length - 1].t;
    if (t1 - t0 < 800) return null;
    var n = samples.length;
    var mt = samples.reduce(function (s, x) { return s + (x.t - t0) / 1000; }, 0) / n;
    var mc = samples.reduce(function (s, x) { return s + x.cents; }, 0) / n;
    var num = 0, den = 0;
    samples.forEach(function (x) {
      var dt = (x.t - t0) / 1000 - mt;
      num += dt * (x.cents - mc); den += dt * dt;
    });
    var slope = den ? num / den : 0;
    var detrended = samples.map(function (x) {
      return x.cents - (mc + slope * ((x.t - t0) / 1000 - mt));
    });
    var sorted = detrended.slice().sort(function (a, b) { return a - b; });
    var p5 = sorted[Math.floor(n * 0.05)], p95 = sorted[Math.min(n - 1, Math.floor(n * 0.95))];
    var extent = Math.round((p95 - p5) / 2);
    var crossings = 0;
    for (var i = 1; i < n; i++) {
      if ((detrended[i - 1] < 0 && detrended[i] >= 0) || (detrended[i - 1] > 0 && detrended[i] <= 0)) crossings++;
    }
    var rate = Math.round((crossings / 2) / ((t1 - t0) / 1000) * 10) / 10;
    return { extentCents: extent, rateHz: rate, slopeCentsPerSec: Math.round(slope) };
  }
  // 멜로디 입력 파싱 (4): "C4:1 E4:1 G4:2 R:1" (R=쉼표, :박수 생략 시 1)
  var NOTE_INDEX = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
  function parseMelody(text) {
    if (!text || !String(text).trim()) return { notes: [], error: '멜로디를 입력하세요. 예: C4:1 E4:1 G4:2' };
    var tokens = String(text).trim().split(/[\s,]+/);
    var notes = [];
    for (var i = 0; i < tokens.length; i++) {
      var tok = tokens[i];
      var m = tok.match(/^([A-Ga-gRr])([#b]?)(-?\d)?(?::(\d+(?:\.\d+)?))?$/);
      if (!m) return { notes: [], error: '읽을 수 없는 음표: ' + tok + ' (예: C4:1, F#3:2, R:1)' };
      var beats = m[4] ? parseFloat(m[4]) : 1;
      if (!(beats > 0) || beats > 16) return { notes: [], error: '박수는 0보다 크고 16 이하여야 합니다: ' + tok };
      if (m[1].toUpperCase() === 'R') { notes.push({ midi: null, beats: beats }); continue; }
      var octave = m[3] !== undefined ? parseInt(m[3], 10) : 4;
      var midi = (octave + 1) * 12 + NOTE_INDEX[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
      if (midi < 36 || midi > 84) return { notes: [], error: '음역 범위를 벗어났습니다: ' + tok };
      notes.push({ midi: midi, beats: beats });
    }
    var totalBeats = notes.reduce(function (s, x) { return s + x.beats; }, 0);
    if (totalBeats > 64) return { notes: [], error: '전체 길이는 64박 이하로 입력하세요 (4~8마디 권장).' };
    return { notes: notes, totalBeats: totalBeats, error: null };
  }
  // 멜로디 채점 (4): schedule=[{midi,startMs,endMs}], samples=[{t, midiFloat}]
  function melodyScore(schedule, samples) {
    return schedule.map(function (note) {
      if (note.midi === null) return { midi: null, medianCents: null, entryDelayMs: null, frames: 0 };
      var inWindow = samples.filter(function (s) { return s.t >= note.startMs && s.t < note.endMs; });
      if (!inWindow.length) return { midi: note.midi, medianCents: null, entryDelayMs: null, frames: 0 };
      var cents = inWindow.map(function (s) { return (s.midiFloat - note.midi) * 100; });
      var entry = null;
      for (var i = 0; i < inWindow.length; i++) {
        if (Math.abs(cents[i]) <= 50) { entry = Math.round(inWindow[i].t - note.startMs); break; }
      }
      return { midi: note.midi, medianCents: Math.round(median(cents)), entryDelayMs: entry, frames: inWindow.length };
    });
  }
  // 음정 따라 부르기 문제 생성 (3)
  function pitchMatchQuestion(rand, baseMidi) {
    var r = rand || Math.random;
    var intervals = [0, 2, 3, 4, 5, 7, 9, 12, -2, -3, -4, -5, -7];
    var base = baseMidi || (48 + Math.floor(r() * 9));
    var interval = intervals[Math.floor(r() * intervals.length)];
    return { baseMidi: base, interval: interval, targetMidi: base + interval };
  }
  // 호흡 패턴 단계 (9)
  function breathPhases(pattern) {
    var p = pattern || {};
    var phases = [{ label: '들숨', sec: Math.max(1, p.inSec || 4) }];
    if (p.holdSec > 0) phases.push({ label: '멈춤', sec: p.holdSec });
    phases.push({ label: '날숨', sec: Math.max(1, p.outSec || 6) });
    if (p.hold2Sec > 0) phases.push({ label: '멈춤', sec: p.hold2Sec });
    return phases;
  }
  // 편안한 음역 제안 (2): levels = {midi: 'easy'|'normal'|'hard'|'falsetto'}
  function comfortSuggestion(levels) {
    var easy = Object.keys(levels || {}).map(Number)
      .filter(function (m) { return levels[m] === 'easy' || levels[m] === 'normal'; })
      .sort(function (a, b) { return a - b; });
    if (!easy.length) return null;
    return { low: easy[0], high: easy[easy.length - 1] };
  }
  // 동기화 병합
  function mergeSyncData(local, cloud) {
    local = local || {}; cloud = cloud || {};
    var byId = {};
    (cloud.records || []).concat(local.records || []).forEach(function (r) { if (r && r.id) byId[r.id] = r; });
    var records = Object.keys(byId).map(function (k) { return byId[k]; })
      .sort(function (a, b) { return a.id - b.id; });
    var range = {};
    [cloud.range || {}, local.range || {}].forEach(function (src) {
      Object.keys(src).forEach(function (d) {
        if (!range[d]) range[d] = { min: src[d].min, max: src[d].max };
        else {
          range[d].min = Math.min(range[d].min, src[d].min);
          range[d].max = Math.max(range[d].max, src[d].max);
        }
      });
    });
    var tasks = [];
    (cloud.tasks || []).concat(local.tasks || []).forEach(function (t) {
      if (tasks.indexOf(t) < 0) tasks.push(t);
    });
    var newer = (local.updatedAt || 0) >= (cloud.updatedAt || 0) ? local : cloud;
    var older = newer === local ? cloud : local;
    function pick(key) { return newer[key] !== undefined ? newer[key] : older[key]; }
    var pmById = {};
    (cloud.pitchMatch || []).concat(local.pitchMatch || []).forEach(function (r) { if (r && r.id) pmById[r.id] = r; });
    return {
      records: records, range: range, tasks: tasks,
      settings: pick('settings'), comfort: pick('comfort'), melody: pick('melody'),
      pitchMatch: Object.keys(pmById).map(function (k) { return pmById[k]; })
        .sort(function (a, b) { return a.id - b.id; }),
      updatedAt: Math.max(local.updatedAt || 0, cloud.updatedAt || 0)
    };
  }
  function sanitizeForFirestore(value) {
    if (value === undefined || typeof value === 'function') return null;
    if (typeof value === 'number' && !isFinite(value)) return null;
    if (Array.isArray(value)) return value.map(sanitizeForFirestore);
    if (value && typeof value === 'object') {
      var out = {};
      Object.keys(value).forEach(function (k) {
        if (value[k] !== undefined) out[k] = sanitizeForFirestore(value[k]);
      });
      return out;
    }
    return value;
  }
  function validateBackup(data) {
    if (!data || typeof data !== 'object' || data.app !== 'vocal') return 'Vocal 백업 파일이 아닙니다.';
    if (!Array.isArray(data.records)) return '백업 파일에 연습 기록이 없습니다.';
    return null;
  }
  return {
    APP_VERSION: APP_VERSION,
    isPracticeBusy: isPracticeBusy, updateDecision: updateDecision,
    parseDeployedVersion: parseDeployedVersion, compareVersions: compareVersions,
    NOTE_NAMES: NOTE_NAMES, midiToFreq: midiToFreq, freqToMidi: freqToMidi,
    createGenerationGate: createGenerationGate,
    midiToName: midiToName, midiToSolfege: midiToSolfege, centsBetween: centsBetween,
    scaleNotes: scaleNotes, glideMidiAt: glideMidiAt, glideFreqAt: glideFreqAt,
    rms: rms, detectPitch: detectPitch, detectPitchDetailed: detectPitchDetailed,
    formatNote: formatNote, stabilityStats: stabilityStats, createRangeTracker: createRangeTracker,
    vibratoStats: vibratoStats, parseMelody: parseMelody, melodyScore: melodyScore,
    pitchMatchQuestion: pitchMatchQuestion, breathPhases: breathPhases,
    comfortSuggestion: comfortSuggestion, mergeSyncData: mergeSyncData,
    sanitizeForFirestore: sanitizeForFirestore, validateBackup: validateBackup, median: median,
    staccatoCycle: staccatoCycle, endHoldRatio: endHoldRatio,
    formatDuration: formatDuration, todayKey: todayKey,
    routinePlan: routinePlan, pitchStability: pitchStability
  };
});

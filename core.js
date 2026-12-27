// JHP Vocal 코어 로직 (브라우저/Node 공용)
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.VocalCore = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';
  var APP_VERSION = 7; // 버전 단일 소스. version.json·자산 ?v=·SW 캐시 번호와 일치시킨다.
  var NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  var SOLFEGE = ['도', '도#', '레', '레#', '미', '파', '파#', '솔', '솔#', '라', '라#', '시'];

  function midiToFreq(midi) { return 440 * Math.pow(2, (midi - 69) / 12); }
  function freqToMidi(freq) { return 69 + 12 * Math.log2(freq / 440); }
  function midiToName(midi) {
    var m = Math.round(midi);
    return NOTE_NAMES[((m % 12) + 12) % 12] + (Math.floor(m / 12) - 1);
  }
  function midiToSolfege(midi) {
    var m = Math.round(midi);
    return SOLFEGE[((m % 12) + 12) % 12];
  }
  // 목표음 대비 오차(센트). 양수 = 높음, 음수 = 낮음
  function centsBetween(freq, targetMidi) {
    if (!freq || freq <= 0) return null;
    return Math.round((freqToMidi(freq) - targetMidi) * 100);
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
  function glideFreqAt(startMidi, peakMidi, cycleSec, elapsedSec) {
    return midiToFreq(glideMidiAt(startMidi, peakMidi, cycleSec, elapsedSec));
  }
  function rms(buffer) {
    var sum = 0;
    for (var i = 0; i < buffer.length; i++) sum += buffer[i] * buffer[i];
    return Math.sqrt(sum / buffer.length);
  }
  // autocorrelation 피치 감지. 반환: Hz 또는 null
  function detectPitch(buffer, sampleRate) {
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
    return sampleRate / (bestLag + shift);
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
  return {
    APP_VERSION: APP_VERSION,
    isPracticeBusy: isPracticeBusy, updateDecision: updateDecision,
    parseDeployedVersion: parseDeployedVersion, compareVersions: compareVersions,
    NOTE_NAMES: NOTE_NAMES, midiToFreq: midiToFreq, freqToMidi: freqToMidi,
    createGenerationGate: createGenerationGate,
    midiToName: midiToName, midiToSolfege: midiToSolfege, centsBetween: centsBetween,
    scaleNotes: scaleNotes, glideMidiAt: glideMidiAt, glideFreqAt: glideFreqAt,
    rms: rms, detectPitch: detectPitch,
    staccatoCycle: staccatoCycle, endHoldRatio: endHoldRatio,
    formatDuration: formatDuration, todayKey: todayKey,
    routinePlan: routinePlan, pitchStability: pitchStability
  };
});

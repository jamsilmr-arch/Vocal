const assert = require('assert');
const C = require('../core.js');
let n = 0;
function eq(a, b, msg) { assert.strictEqual(a, b, msg); n++; }
function near(a, b, tol, msg) { assert.ok(Math.abs(a - b) <= tol, `${msg}: ${a} vs ${b}`); n++; }

// 주파수/음 이름
near(C.midiToFreq(69), 440, 0.001, 'A4=440');
near(C.midiToFreq(60), 261.63, 0.01, 'C4');
near(C.freqToMidi(440), 69, 0.001, '440->A4');
eq(C.midiToName(60), 'C4'); eq(C.midiToName(48), 'C3'); eq(C.midiToName(61), 'C#4');
eq(C.midiToSolfege(60), '도'); eq(C.midiToSolfege(67), '솔');

// 센트 오차
eq(C.centsBetween(440, 69), 0);
eq(C.centsBetween(C.midiToFreq(69.5), 69), 50);
eq(C.centsBetween(C.midiToFreq(68), 69), -100);
eq(C.centsBetween(0, 69), null);

// 스케일
assert.deepStrictEqual(C.scaleNotes(48, 1), [48,50,52,53,55,57,59,60,59,57,55,53,52,50,48]); n++;
eq(C.scaleNotes(48, 1).length, 15);
eq(Math.max(...C.scaleNotes(45, 1)), 57);

// 피치 감지: 합성 사인파
function sine(freq, sr, len, amp) {
  const buf = new Float32Array(len);
  for (let i = 0; i < len; i++) buf[i] = (amp || 0.5) * Math.sin(2 * Math.PI * freq * i / sr);
  return buf;
}
near(C.detectPitch(sine(220, 48000, 4096), 48000), 220, 3, 'pitch 220');
near(C.detectPitch(sine(130.81, 48000, 4096), 48000), 130.81, 3, 'pitch C3');
near(C.detectPitch(sine(523.25, 48000, 4096), 48000), 523.25, 6, 'pitch C5');
eq(C.detectPitch(new Float32Array(4096), 48000), null, 'silence null');
near(C.rms(sine(220, 48000, 4800, 1)), Math.SQRT1_2, 0.02, 'rms sine');

// 스타카토 사이클
const cyc = C.staccatoCycle(4);
eq(cyc.length, 7);
eq(cyc[0].label, '야'); eq(cyc[0].accent, true);
eq(cyc[3].long, true); eq(cyc[6].hold, true);
eq(C.staccatoCycle(2).length, 5);

// 끝소리 유지
eq(C.endHoldRatio([1,1,1,1,1,1,1,1]), 100);
eq(C.endHoldRatio([1,1,1,1,0.5,0.5,0.5,0.5]), 50);
eq(C.endHoldRatio([1,1]), null);

// 포맷/날짜
eq(C.formatDuration(45), '45초'); eq(C.formatDuration(120), '2분'); eq(C.formatDuration(125), '2분 5초');
eq(C.todayKey(new Date(2026, 11, 27)), '2026-12-27');

console.log(`core tests: ${n}/${n} passed`);

// 루틴/안정도 (추가 지시 반영분)
const plan20 = C.routinePlan(20, ['호흡 5분'], 'normal');
eq(plan20.filter(s => s.minutes).reduce((a, s) => a + s.minutes, 0), 20, 'routine 20 total');
eq(C.routinePlan(10, [], 'normal').filter(s => s.minutes).reduce((a, s) => a + s.minutes, 0), 10);
eq(C.routinePlan(30, [], 'normal').filter(s => s.minutes).reduce((a, s) => a + s.minutes, 0), 30);
assert.ok(plan20.some(s => s.title.includes('호흡 5분'))); n++;
assert.ok(plan20[plan20.length - 1].optional); n++;
const bad = C.routinePlan(20, [], 'bad');
assert.ok(bad.some(s => s.excluded)); n++;
// 메뉴 정식 명칭 (v4): 루틴 단계 제목에 발음 표기 라벨이 남지 않는다
const planTitles = plan20.concat(bad).map(s => s.title).join(' ');
assert.ok(planTitles.includes('허밍') && planTitles.includes('스타카토') && planTitles.includes('스케일')); n++;
assert.ok(!/음~|야하야하|“야”/.test(planTitles), 'no pronunciation labels in routine titles'); n++;
eq(C.pitchStability([0, 2, -2, 1, -1]).label, '안정');
eq(C.pitchStability([-60, 40, -50, 55, 0]).label, '흔들림');
eq(C.pitchStability([0, 1]), null);
// 소리 정지 세대 토큰 (v2: 탭 전환/백그라운드 정지)
const gate = C.createGenerationGate();
const t1 = gate.next();
assert.ok(gate.isCurrent(t1)); n++;
gate.invalidate(); // 정지
assert.ok(!gate.isCurrent(t1), 'stale token after stop'); n++;
const t2 = gate.next(); // 다시 재생
assert.ok(gate.isCurrent(t2) && !gate.isCurrent(t1)); n++;
const t3 = gate.next(); // 새 재생이 이전 토큰을 무효화
assert.ok(gate.isCurrent(t3) && !gate.isCurrent(t2)); n++;
eq(gate.current(), t3);
// 버전 비교 (v3: 업데이트 확인)
eq(C.APP_VERSION, 17, 'APP_VERSION');
eq(C.parseDeployedVersion({ version: 3 }), 3);
eq(C.parseDeployedVersion({ version: '4' }), 4);
eq(C.parseDeployedVersion({}), null);
eq(C.parseDeployedVersion(null), null);
eq(C.parseDeployedVersion({ version: 0 }), null);
eq(C.parseDeployedVersion({ version: 2.5 }), null);
eq(C.compareVersions(3, 3), 'latest');
eq(C.compareVersions(3, 4), 'update');
eq(C.compareVersions(3, 9), 'update', 'jump straight to newest');
eq(C.compareVersions(3, 2), 'latest');
eq(C.compareVersions(3, null), 'unknown');
eq(C.compareVersions(null, 3), 'unknown');
// 강제 자동 업데이트: 대기→적용 전이 (v3)
eq(C.isPracticeBusy({}), false);
eq(C.isPracticeBusy(null), false);
eq(C.isPracticeBusy({ scalePlaying: true }), true);
eq(C.isPracticeBusy({ metronome: true }), true);
eq(C.isPracticeBusy({ recording: true }), true);
eq(C.isPracticeBusy({ playback: true }), true);
eq(C.isPracticeBusy({ routineTimer: true }), true);
eq(C.isPracticeBusy({ tonePlaying: true }), true);
// 유휴 상태 감지 -> 즉시 자동 적용
eq(C.updateDecision({ current: 3, deployed: 4, busy: false }), 'apply');
// 연습 중 감지 -> 대기, 연습 종료(busy=false) -> 적용
eq(C.updateDecision({ current: 3, deployed: 4, busy: true }), 'wait');
eq(C.updateDecision({ current: 3, deployed: 4, busy: C.isPracticeBusy({ recording: false }) }), 'apply');
// 최신이면 reload 금지
eq(C.updateDecision({ current: 3, deployed: 3, busy: false }), 'latest');
eq(C.updateDecision({ current: 3, deployed: 3, busy: true }), 'latest');
// 중간 버전 건너뛰고 최신으로
eq(C.updateDecision({ current: 3, deployed: 9, busy: false }), 'apply');
// 무한 reload 방지: 같은 대상 자동 reload 실패 후에는 차단, 새 대상이면 허용
eq(C.updateDecision({ current: 3, deployed: 4, busy: false, lastAttemptTarget: 4 }), 'blocked');
eq(C.updateDecision({ current: 3, deployed: 5, busy: false, lastAttemptTarget: 4 }), 'apply');
eq(C.updateDecision({ current: 3, deployed: null, busy: false }), 'unknown');
console.log(`core tests total: ${n}/${n} passed`);

// 글라이드 궤적 (v6: 허밍 글라이드 모드)
near(C.glideMidiAt(47, 65, 4, 0), 47, 1e-9, 'glide start');
near(C.glideMidiAt(47, 65, 4, 2), 65, 1e-9, 'glide peak at half cycle');
near(C.glideMidiAt(47, 65, 4, 4), 47, 1e-9, 'glide back to start');
near(C.glideMidiAt(47, 65, 4, 1), 56, 1e-9, 'glide midpoint up (log interpolation)');
near(C.glideMidiAt(47, 65, 4, 3), 56, 1e-9, 'glide midpoint down');
near(C.glideMidiAt(47, 65, 4, 6), 65, 1e-9, 'glide second cycle peak');
near(C.glideFreqAt(47, 65, 4, 1), Math.sqrt(C.midiToFreq(47) * C.midiToFreq(65)), 1e-9, 'glide freq geometric mean');
near(C.glideFreqAt(47, 65, 4, 0), C.midiToFreq(47), 1e-9, 'glide freq start');
eq(C.isPracticeBusy({ glidePlaying: true }), true, 'glide blocks auto update');
console.log(`core tests total with glide: ${n}/${n} passed`);

// 루틴 글라이드 단계 (v7: 별도 탭)
assert.ok(plan20.some(s2 => s2.tab === 'glide' && s2.title.includes('글라이드'))); n++;
eq(C.routinePlan(10, [], 'bad').filter(s2 => s2.minutes).reduce((a, s2) => a + s2.minutes, 0), 8, 'bad condition excludes scale minutes');
console.log(`core tests total with glide tab: ${n}/${n} passed`);

// v16 추가 기능
eq(C.APP_VERSION, 17, 'APP_VERSION v17');
near(C.midiToFreq(69, 442), 442, 0.001, 'A4 조절');
eq(C.centsBetween(442, 69, 442), 0, 'A4 기준 센트');
eq(C.formatNote(60, 'name'), 'C4');
eq(C.formatNote(60, 'solfege'), '도');
eq(C.formatNote(60, 'korean'), '1옥타브 도');
eq(C.formatNote(48, 'korean'), '0옥타브 도');
eq(C.formatNote(69, 'hz'), '440Hz');
const det = C.detectPitchDetailed(sine(220, 48000, 4096), 48000);
near(det.freq, 220, 3, 'detailed pitch');
assert.ok(det.clarity > 0.9, 'clarity high'); n++;
// 배음 강한 신호에서도 기본음 유지 (옥타브 오류 방지)
const harm = new Float32Array(4096);
for (let i = 0; i < 4096; i++) {
  const t = i / 48000;
  harm[i] = 0.3 * Math.sin(2 * Math.PI * 196 * t) + 0.45 * Math.sin(2 * Math.PI * 392 * t) + 0.2 * Math.sin(2 * Math.PI * 588 * t);
}
near(C.detectPitch(harm, 48000), 196, 6, 'harmonic fundamental');
const stats = C.stabilityStats([0, 10, -10, 20, -20, 60]);
eq(stats.within25, 83); eq(stats.within50, 83); eq(stats.meanCents, 10);
assert.ok(stats.medianAbs >= 10 && stats.medianAbs <= 20); n++;
// 음역 게이트: 순간 오검출은 인정 안 됨, 0.5초 유지 시 인정
const tracker = C.createRangeTracker(500);
eq(tracker.feed(84, 0), null, 'spike not confirmed');
eq(tracker.feed(60, 100), null);
eq(tracker.feed(60, 300), null, 'not held long enough');
tracker.feed(60, 500);
const conf = tracker.feed(60, 650);
assert.ok(conf && conf.min === 60 && conf.max === 60, 'held note confirmed'); n++;
tracker.feed(72, 700); tracker.feed(72, 900); tracker.feed(72, 1100);
eq(tracker.feed(72, 1250).max, 72, 'range expands after hold');
// 비브라토: 5Hz, ±30센트
const vibSamples = [];
for (let i = 0; i <= 200; i++) vibSamples.push({ t: i * 10, cents: 30 * Math.sin(2 * Math.PI * 5 * i / 100) });
const vib = C.vibratoStats(vibSamples);
assert.ok(vib.extentCents >= 24 && vib.extentCents <= 32, 'vibrato extent ' + vib.extentCents); n++;
assert.ok(vib.rateHz >= 4.5 && vib.rateHz <= 5.5, 'vibrato rate ' + vib.rateHz); n++;
const slopeSamples = [];
for (let i = 0; i <= 100; i++) slopeSamples.push({ t: i * 10, cents: i }); // +100센트/초
eq(C.vibratoStats(slopeSamples).slopeCentsPerSec, 100, 'slope');
// 멜로디 파싱/채점
assert.ok(C.parseMelody('').error); n++;
assert.ok(C.parseMelody('H4:1').error); n++;
eq(C.parseMelody('F#3:2 Bb3').notes[0].midi, 54);
eq(C.parseMelody('F#3:2 Bb3').notes[1].midi, 58);
const score = C.melodyScore(
  [{ midi: 60, startMs: 0, endMs: 1000 }, { midi: null, startMs: 1000, endMs: 1500 }],
  [{ t: 200, midiFloat: 60.1 }, { t: 400, midiFloat: 60.2 }, { t: 600, midiFloat: 59.9 }]);
eq(score[0].medianCents, 10); eq(score[0].entryDelayMs, 200); eq(score[1].medianCents, null);
// 음정 문제/호흡/편안한 음역
const q = C.pitchMatchQuestion(() => 0.5, 48);
assert.ok(q.targetMidi >= 41 && q.targetMidi <= 60); n++;
assert.deepStrictEqual(C.breathPhases({ inSec: 4, holdSec: 0, outSec: 6 }).map(p => p.label), ['들숨', '날숨']); n++;
assert.deepStrictEqual(C.comfortSuggestion({ 48: 'easy', 55: 'normal', 65: 'hard', 67: 'falsetto' }), { low: 48, high: 55 }); n++;
eq(C.comfortSuggestion({ 65: 'hard' }), null);
// 병합/정제/백업 검증
const merged = C.mergeSyncData(
  { records: [{ id: 2 }], range: { '2027-01-01': { min: 48, max: 60 } }, tasks: ['a'], updatedAt: 10, settings: { a4: 442 } },
  { records: [{ id: 1 }, { id: 2 }], range: { '2027-01-01': { min: 45, max: 58 } }, tasks: ['b'], updatedAt: 5, settings: { a4: 440 } });
eq(merged.records.length, 2);
assert.deepStrictEqual(merged.range['2027-01-01'], { min: 45, max: 60 }); n++;
eq(merged.tasks.length, 2); eq(merged.settings.a4, 442);
assert.deepStrictEqual(C.sanitizeForFirestore({ a: undefined, b: NaN, c: [1, undefined] }), { b: null, c: [1, null] }); n++;
eq(C.validateBackup({ app: 'vocal', records: [] }), null);
assert.ok(C.validateBackup({ app: 'other', records: [] })); n++;
console.log(`core tests total v16: ${n}/${n} passed`);

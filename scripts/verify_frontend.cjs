const fs = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const Module = require('node:module');
const ts = require('typescript');

const root = path.resolve(__dirname, '..');
const sourceRoot = path.join(root, 'frontend', 'src');
const sourceFiles = [];
function walk(directory) {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(full);
    else if (/\.(ts|tsx)$/.test(entry.name)) sourceFiles.push(full);
  }
}
walk(sourceRoot);
const diagnostics = [];
for (const filename of sourceFiles) {
  const result = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    reportDiagnostics: true,
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
      jsx: ts.JsxEmit.ReactJSX,
      strict: true,
    },
  });
  for (const diagnostic of result.diagnostics || []) {
    if (diagnostic.category === ts.DiagnosticCategory.Error) diagnostics.push({ filename, diagnostic });
  }
}
if (diagnostics.length) {
  for (const { filename, diagnostic } of diagnostics) {
    const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n');
    process.stderr.write(`${path.relative(root, filename)}: ${message}\n`);
  }
  process.exit(1);
}
process.stdout.write(`TS/TSX syntax: ${sourceFiles.length} files parsed without diagnostics (TypeScript ${ts.version})\n`);

function loadTs(relativePath) {
  const filename = path.join(root, relativePath);
  const compiled = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const loaded = new Module(filename, module);
  loaded.filename = filename;
  loaded.paths = Module._nodeModulePaths(path.dirname(filename));
  loaded._compile(compiled, filename);
  return loaded.exports;
}
const timeline = loadTs('frontend/src/lib/timeline.ts');
const clip = (overrides = {}) => ({
  id: 'clip-a', assetId: 'asset-a', start: 4, offset: 0, duration: 10,
  gainDb: 0, fadeIn: 0, fadeOut: 0, pitchShift: 0, muted: false, midi: null,
  ...overrides,
});
let passed = 0;
function check(name, assertion) {
  assertion();
  passed += 1;
  process.stdout.write(`PASS ${name}\n`);
}
check('split preserves audio source offsets and fade shape', () => {
  const [left, right] = timeline.splitClip(clip({ offset: 12, fadeIn: 3, fadeOut: 3 }), 12, 'left', 'right');
  assert.deepEqual([left.duration, left.offset, left.fadeIn, left.fadeOut], [8, 12, 3, 1]);
  assert.deepEqual([right.start, right.duration, right.offset, right.fadeIn, right.fadeOut], [12, 2, 20, 0, 2]);
});
check('split carries MIDI notes, bends and expression into relative clip coordinates', () => {
  const input = clip({ midi: { instrumentId: 'sitar', notes: [
    { start: 1, end: 8, pitch: 60, velocity: 90, bends: [
      { time: 0.5, semitones: 1 }, { time: 3, semitones: 4 }, { time: 5, semitones: 2 },
    ] },
  ], expression: [{ time: 1, value: 80 }, { time: 5, value: 100 }, { time: 9, value: 64 }] } });
  const [left, right] = timeline.splitClip(input, 8, 'left-midi', 'right-midi');
  assert.deepEqual(left.midi.notes[0].bends, [{ time: 0.5, semitones: 1 }]);
  assert.deepEqual(right.midi.notes[0].bends, [{ time: 0, semitones: 4 }, { time: 2, semitones: 2 }]);
  assert.deepEqual(left.midi.expression, [{ time: 1, value: 80 }]);
  assert.deepEqual(right.midi.expression, [{ time: 1, value: 100 }, { time: 5, value: 64 }]);
});
check('head trim adjusts source offset, note start and bend-relative times', () => {
  const input = clip({ offset: 2, midi: { instrumentId: 'sitar', notes: [
    { start: 1, end: 7, pitch: 62, velocity: 90, bends: [
      { time: 1, semitones: 2 }, { time: 4, semitones: 5 },
    ] },
  ], expression: [{ time: 2, value: 80 }, { time: 6, value: 100 }] } });
  const trimmed = timeline.trimClip(input, 'head', 8);
  assert.deepEqual([trimmed.start, trimmed.offset, trimmed.duration], [8, 6, 6]);
  assert.deepEqual(trimmed.midi.notes[0].bends, [{ time: 1, semitones: 5 }]);
  assert.deepEqual(trimmed.midi.expression, [{ time: 2, value: 100 }]);
});
check('tail trim clips notes, bends and expression at the clip boundary', () => {
  const input = clip({ midi: { instrumentId: 'sitar', notes: [
    { start: 1, end: 9, pitch: 60, velocity: 90, bends: [
      { time: 1, semitones: 1 }, { time: 6, semitones: 3 },
    ] },
  ], expression: [{ time: 2, value: 80 }, { time: 8, value: 100 }] } });
  const trimmed = timeline.trimClip(input, 'tail', 10);
  assert.equal(trimmed.duration, 6);
  assert.equal(trimmed.midi.notes[0].end, 6);
  assert.deepEqual(trimmed.midi.notes[0].bends, [{ time: 1, semitones: 1 }]);
  assert.deepEqual(trimmed.midi.expression, [{ time: 2, value: 80 }]);
});
check('glue merges contiguous regions of the same audio asset', () => {
  const merged = timeline.mergeClips([
    clip({ id: 'two', start: 4, offset: 4, duration: 3, fadeIn: 0.5, fadeOut: 0.2 }),
    clip({ id: 'one', start: 0, offset: 0, duration: 4, fadeOut: 0.5 }),
  ]);
  assert.deepEqual([merged.start, merged.offset, merged.duration, merged.fadeOut], [0, 0, 7, 0.2]);
  assert.notEqual(merged.id, 'one');
});
check('fade handles remain bounded and do not overlap', () => {
  const faded = timeline.setFade(clip({ duration: 5 }), 'head', 4);
  assert.equal(faded.fadeIn, 4);
  assert.equal(timeline.setFade(faded, 'tail', 4).fadeOut, 1);
});
check('crossfade envelopes are added for overlapping, unmuted clips', () => {
  const result = timeline.withTrackCrossfades([
    clip({ id: 'left', start: 0, duration: 5 }),
    clip({ id: 'right', start: 4, duration: 4 }),
  ]);
  assert.deepEqual(result.map(item => [item.fadeIn, item.fadeOut]), [[0, 1], [1, 0]]);
});
check('project timeline respects the 15-minute maximum and five-minute default', () => {
  const project = { bpm: 120, sections: [], tracks: [] };
  assert.equal(timeline.projectLength(project), 300);
  assert.equal(timeline.projectLength({ ...project, tracks: [{ clips: [clip({ start: 890, duration: 10 })] }] }), 900);
  assert.equal(timeline.projectLength({ ...project, sections: [{ endBar: 100 }] }, 16), 800);
});
check('snap modes respect bar, beat, quarter-beat and off grids', () => {
  assert.equal(timeline.snapTime(11, 120, 'bar', 16), 8);
  assert.equal(timeline.snapTime(1.1, 120, 'beat'), 1);
  assert.equal(timeline.snapTime(0.2, 120, 'quarter'), 0.25);
  assert.equal(timeline.snapTime(1.234, 120, 'off'), 1.234);
});
process.stdout.write(`Timeline operation tests: ${passed} passed\n`);

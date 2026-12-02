import { FilesetResolver, PoseLandmarker } from '@mediapipe/tasks-vision';
import { evaluatePose as currentEvaluatePose } from './utils/poseStages.js';
import { evaluatePose as previousEvaluatePose } from './benchmark-baseline-poseStages.js';

const files = [
  ['Chai pose wrong.png', 'Chair Pose'],
  ['Chair pose correct.png', 'Chair Pose'],
  ['Squats Correct.png', 'Squat'],
  ['Squats wrong.png', 'Squat'],
  ['Tree Correct.png', 'Tree Pose'],
  ['Tree wrong.png', 'Tree Pose'],
  ['Warrior correct.png', 'Warrior II'],
  ['Warrior Wrong.png', 'Warrior II'],
];
const resultNode = document.getElementById('results');
const loadCanvas = async (name, exercise) => {
  const image = new Image();
  image.src = new URL(`../public/benchmark-screenshots/${encodeURIComponent(name)}`, import.meta.url).href;
  await image.decode();
  const canvas = document.createElement('canvas');
  canvas.width = 1280;
  canvas.height = 720;
  const context = canvas.getContext('2d');
  const sx = image.naturalWidth * 0.195;
  const sy = image.naturalHeight * 0.2;
  const sw = image.naturalWidth * 0.375;
  const sh = image.naturalHeight * 0.735;
  context.drawImage(image, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);
  return { canvas, exercise };
};
const summarize = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const sum = values.reduce((a, b) => a + b, 0);
  const q = p => sorted[Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))];
  return {
    n: values.length,
    mean_ms: sum / values.length,
    min_ms: sorted[0],
    median_ms: q(0.5),
    p95_ms: q(0.95),
    max_ms: sorted[sorted.length - 1],
  };
};
const getGraphicsInfo = () => {
  try {
    const gl = document.createElement('canvas').getContext('webgl2') || document.createElement('canvas').getContext('webgl');
    const ext = gl?.getExtension('WEBGL_debug_renderer_info');
    return gl && ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'Unavailable';
  } catch { return 'Unavailable'; }
};

try {
  const inputs = await Promise.all(files.map(([name, exercise]) => loadCanvas(name, exercise)));
  const initStart = performance.now();
  const fileset = await FilesetResolver.forVisionTasks(new URL('../node_modules/@mediapipe/tasks-vision/wasm/', import.meta.url).href);
  const landmarker = await PoseLandmarker.createFromOptions(fileset, {
    baseOptions: { modelAssetPath: new URL('../public/models/pose_landmarker_full.task', import.meta.url).href },
    runningMode: 'VIDEO',
    numPoses: 1,
    minPoseDetectionConfidence: 0.65,
    minPosePresenceConfidence: 0.6,
    minTrackingConfidence: 0.6,
  });
  const initMs = performance.now() - initStart;
  let timestamp = 1;
  const runFrame = input => {
    timestamp += 34;
    return landmarker.detectForVideo(input.canvas, timestamp);
  };
  for (let i = 0; i < 20; i += 1) {
    const input = inputs[i % inputs.length];
    const out = runFrame(input);
    const landmarks = out.landmarks?.[0] || [];
    previousEvaluatePose(input.exercise, landmarks, { aspectRatio: 16 / 9 });
    currentEvaluatePose(input.exercise, landmarks, { aspectRatio: 16 / 9 });
  }
  const inferMs = [];
  const oldMs = [];
  const newMs = [];
  const combinedMs = [];
  const detectionCounts = [];
  const ITERATIONS = 300;
  for (let i = 0; i < ITERATIONS; i += 1) {
    const input = inputs[i % inputs.length];
    const t0 = performance.now();
    const out = runFrame(input);
    const t1 = performance.now();
    const landmarks = out.landmarks?.[0] || [];
    let oldStart, oldEnd, newStart, newEnd;
    const allStart = t0;
    if (i % 2 === 0) {
      newStart = performance.now();
      currentEvaluatePose(input.exercise, landmarks, { aspectRatio: 16 / 9 });
      newEnd = performance.now();
      oldStart = performance.now();
      previousEvaluatePose(input.exercise, landmarks, { aspectRatio: 16 / 9 });
      oldEnd = performance.now();
    } else {
      oldStart = performance.now();
      previousEvaluatePose(input.exercise, landmarks, { aspectRatio: 16 / 9 });
      oldEnd = performance.now();
      newStart = performance.now();
      currentEvaluatePose(input.exercise, landmarks, { aspectRatio: 16 / 9 });
      newEnd = performance.now();
    }
    inferMs.push(t1 - t0);
    oldMs.push(oldEnd - oldStart);
    newMs.push(newEnd - newStart);
    combinedMs.push(newEnd - allStart);
    detectionCounts.push(landmarks.length > 0 ? 1 : 0);
  }
  landmarker.close();
  const canvas = document.createElement('canvas');
  const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
  const gpuInfo = getGraphicsInfo();
  const payload = {
    status: 'complete',
    browser: navigator.userAgent,
    hardware_concurrency: navigator.hardwareConcurrency || null,
    device_memory_gib: navigator.deviceMemory || null,
    webgl_renderer: gpuInfo,
    input: { count: inputs.length, size: '1280x720', source: 'cropped existing project screenshots; static frames, no live camera' },
    configuration: { iterations: ITERATIONS, warmup: 20, mode: 'VIDEO', model: 'pose_landmarker_full.task', min_pose_detection_confidence: 0.65, min_pose_presence_confidence: 0.6, min_tracking_confidence: 0.6, init_ms: initMs, wasm: 'local @mediapipe/tasks-vision package' },
    inference: summarize(inferMs),
    previous_correction: summarize(oldMs),
    current_correction: summarize(newMs),
    current_combined: summarize(combinedMs),
    inference_throughput_fps: 1000 / (inferMs.reduce((a,b)=>a+b,0) / inferMs.length),
    combined_throughput_fps: 1000 / (combinedMs.reduce((a,b)=>a+b,0) / combinedMs.length),
    app_configured_analysis_ceiling_fps: 10,
    pose_outputs_present: detectionCounts.reduce((a,b)=>a+b,0),
    iterations: ITERATIONS,
  };
  resultNode.textContent = JSON.stringify(payload);
  document.body.dataset.status = 'complete';
} catch (error) {
  const payload = { status: 'error', error: String(error?.stack || error) };
  resultNode.textContent = JSON.stringify(payload);
  document.body.dataset.status = 'error';
}

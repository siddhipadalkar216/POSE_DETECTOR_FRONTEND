import { useCallback, useEffect, useRef, useState } from 'react';
import { createLog, fetchExercises, getTtsStatus } from '../services/api';
import CanvasOverlay from '../components/CanvasOverlay';
import { evaluatePose, findAlternateExercise } from '../utils/poseStages';
import {
  buildSessionSummary,
  createSessionMetrics,
  getSessionRisk,
  recordSessionSample,
} from '../utils/sessionMetrics';
import {
  findSpeechVoice,
  getLanguageOption,
  LANGUAGE_OPTIONS,
  translateCoachText,
} from '../utils/language';
import { cancelCoachSpeech, getInstalledSpeechVoices, isCoachSpeechActive, speakCoachText, unlockCoachAudio } from '../utils/speech';
import { createExerciseCounter, getCounterLabel, updateExerciseCounter } from '../utils/repetitions';

const POSE_INTERVAL_MS = 100;
const MODEL_WASM_VERSION = '0.10.22-rc.20250304';
const SMOOTH_ALPHA = 0.35;
const FULL_BODY_LANDMARKS = [0, 11, 12, 23, 24, 25, 26, 27, 28];
const MIN_SESSION_SECONDS = 10;
const MAX_SESSION_SECONDS = 3600;
const EXERCISE_REFERENCES = {
  warrior: 'https://tse2.mm.bing.net/th/id/OIP.UME09AOxLsE6SNsBMT05cgHaEK?pid=Api&P=0&h=180',
  tree: 'https://bod-blog-assets.prod.cd.beachbodyondemand.com/bod-blog/wp-content/uploads/2024/04/30135217/tree-pose-960.png',
  chair: 'https://i.pinimg.com/originals/96/9d/bf/969dbfeedc6dc79234bf56acacf59650.jpg',
  squat: 'https://musculation-nutrition.fr/wp-content/uploads/2021/04/position-squat.jpeg',
  lunge: '/exercises/lunges.avif',
  pushup: 'https://as2.ftcdn.net/v2/jpg/01/11/89/51/1000_F_111895122_s77Gn99UZqsc3XPwjJDVC8VhnE61id5R.jpg',
  jumpingJacks: '/exercises/jumping-jacks.jpg',
  dumbbellCurls: '/exercises/dumbbell-curls.jpg',
  shoulderPress: '/exercises/dumbbell-shoulder-press.jpg',
  dips: '/exercises/dips.webp',
};

function getExerciseReferenceImage(exerciseName = '') {
  const name = exerciseName.toLowerCase();
  if (name.includes('jumping jack')) return EXERCISE_REFERENCES.jumpingJacks;
  if (name.includes('curl') && name.includes('dumbbell')) return EXERCISE_REFERENCES.dumbbellCurls;
  if (name.includes('shoulder press')) return EXERCISE_REFERENCES.shoulderPress;
  if (name.includes('dip')) return EXERCISE_REFERENCES.dips;
  if (name.includes('lunge')) return EXERCISE_REFERENCES.lunge;
  if (name.includes('warrior')) return EXERCISE_REFERENCES.warrior;
  if (name.includes('tree')) return EXERCISE_REFERENCES.tree;
  if (name.includes('chair')) return EXERCISE_REFERENCES.chair;
  if (name.includes('squat')) return EXERCISE_REFERENCES.squat;
  if (name.includes('push')) return EXERCISE_REFERENCES.pushup;
  return '';
}

function cameraConstraints(facingMode, exact = false) {
  return {
    facingMode: exact ? { exact: facingMode } : { ideal: facingMode },
    width: { ideal: 1280 },
    height: { ideal: 720 },
    frameRate: { ideal: 30, max: 30 },
  };
}

async function openInitialCameraStream(facingMode) {
  try {
    return await navigator.mediaDevices.getUserMedia({
      video: cameraConstraints(facingMode, true),
      audio: false,
    });
  } catch (error) {
    if (!['OverconstrainedError', 'ConstraintNotSatisfiedError', 'NotFoundError'].includes(error?.name)) throw error;
    return navigator.mediaDevices.getUserMedia({
      video: cameraConstraints(facingMode),
      audio: false,
    });
  }
}

function getStreamFacingMode(stream, fallback = 'environment') {
  const actualMode = stream?.getVideoTracks?.()[0]?.getSettings?.().facingMode;
  return actualMode === 'user' || actualMode === 'environment' ? actualMode : fallback;
}

function formatDuration(seconds) {
  const safeSeconds = Math.max(0, Math.floor(seconds || 0));
  if (safeSeconds < 60) return `${safeSeconds}s`;
  const minutes = Math.floor(safeSeconds / 60);
  const remainder = String(safeSeconds % 60).padStart(2, '0');
  return `${minutes}:${remainder}`;
}

function hasFullBodyPose(landmarks) {
  return Array.isArray(landmarks)
    && landmarks.length >= 33
    && FULL_BODY_LANDMARKS.every(index => {
      const landmark = landmarks[index];
      const visibility = landmark?.visibility ?? landmark?.presence ?? 0;
      return Number.isFinite(landmark?.x)
        && Number.isFinite(landmark?.y)
        && landmark.x >= 0 && landmark.x <= 1
        && landmark.y >= 0 && landmark.y <= 1
        && visibility >= (index === 0 ? 0.35 : 0.45);
    });
}

function isPoseUsable(exerciseName, landmarks, evaluation) {
  if (!evaluation?.detected || evaluation.confidence < 0.35) return false;
  const name = (exerciseName || '').toLowerCase();
  // Keep the stricter whole-body gate for the static balance poses. Other
  // evaluators already verify the joints they need (knees, elbows, plank line).
  if (name.includes('warrior') || name.includes('tree')) return hasFullBodyPose(landmarks);
  return true;
}

function isFatBurningExercise(exercise) {
  const category = exercise?.metadata_json?.category;
  const name = (exercise?.name || '').toLowerCase();
  return category === 'fat-burning'
    || name.includes('dumbbell')
    || name.includes('jumping jack')
    || name.includes('lunge')
    || name.includes('dip');
}

export default function ExercisesPage({ language = 'en', onLanguageChange = () => {}, voiceStyle = 'female', onVoiceStyleChange = () => {} }) {
  const [selectedExerciseId, setSelectedExerciseId] = useState('');
  const [analysis, setAnalysis] = useState(null);
  const [running, setRunning] = useState(false);
  const [cameraStarting, setCameraStarting] = useState(false);
  const [cameraSwitching, setCameraSwitching] = useState(false);
  const [cameraFacingMode, setCameraFacingMode] = useState('environment');
  const [durationSeconds, setDurationSeconds] = useState(40);
  const [remainingSeconds, setRemainingSeconds] = useState(40);
  const [sessionTimerStarted, setSessionTimerStarted] = useState(false);
  const [timeProgress, setTimeProgress] = useState(0);
  const [sessionScorePercent, setSessionScorePercent] = useState(null);
  const [sessionCoveragePercent, setSessionCoveragePercent] = useState(null);
  const [repCount, setRepCount] = useState(0);
  const [cameraError, setCameraError] = useState('');
  const [modelStatus, setModelStatus] = useState('Choose an exercise, then start your camera.');
  const [exercises, setExercises] = useState([]);
  const [voiceEnabled, setVoiceEnabled] = useState(true);
  const [availableVoices, setAvailableVoices] = useState(getInstalledSpeechVoices);
  const [ttsConfigured, setTtsConfigured] = useState(false);
  const [speechMessage, setSpeechMessage] = useState('');
  const [risk, setRisk] = useState(getSessionRisk(null));

  const videoRef = useRef(null);
  const streamRef = useRef(null);
  const rafRef = useRef(0);
  const lastPoseRef = useRef(0);
  const landmarkerRef = useRef(null);
  const sessionRef = useRef(null);
  const startInProgressRef = useRef(false);
  const cameraSwitchInProgressRef = useRef(false);
  const cameraFacingModeRef = useRef('environment');
  const voiceEnabledRef = useRef(true);
  const cameraStartVersionRef = useRef(0);
  const lastSpokenRef = useRef({ text: '', timestamp: 0 });
  const smoothedScoreRef = useRef(null);
  const speechGateRef = useRef(false);
  const latestCueRef = useRef('');
  const counterRef = useRef(createExerciseCounter());
  const latestRepCountRef = useRef(0);
  const alternateExerciseRef = useRef({ name: '', frames: 0 });
  const sessionDurationMsRef = useRef(0);
  const sessionStartedAtRef = useRef(0);
  const lastScoreUiUpdateRef = useRef(0);
  const stopCameraRef = useRef(null);

  voiceEnabledRef.current = voiceEnabled;

  const SpeechUtterance = typeof window !== 'undefined'
    ? window.SpeechSynthesisUtterance || globalThis.SpeechSynthesisUtterance
    : null;
  const speechSupported = typeof window !== 'undefined'
    && 'speechSynthesis' in window
    && typeof SpeechUtterance === 'function';
  const selectedVoice = findSpeechVoice(availableVoices, language);
  const browserDefaultIsEnglish = language === 'en'
    && speechSupported
    && availableVoices.length === 0
    && typeof navigator !== 'undefined'
    && navigator.language?.toLowerCase().startsWith('en');
  const localVoiceAvailable = Boolean(selectedVoice) || browserDefaultIsEnglish;
  const voiceAvailable = ttsConfigured || localVoiceAvailable;
  const voiceAvailabilityMessage = ttsConfigured
    ? language === 'bho'
      ? 'Natural coaching speech is ready. Bhojpuri uses the Hindi speech model as a fallback.'
      : `Natural ${getLanguageOption(language).label.split(' (')[0]} speech is ready.`
    : localVoiceAvailable
      ? 'Using an installed device voice. Configure a server voice provider for consistent language support.'
      : `No ${getLanguageOption(language).label.split(' (')[0]} voice is installed on this device. Configure a server voice provider to enable it.`;

  useEffect(() => {
    if (!speechSupported) return undefined;
    const synthesis = window.speechSynthesis;
    const refreshVoices = () => {
      const voices = getInstalledSpeechVoices();
      if (!voices.length) return;
      const signature = voices.map(voice => [voice.name, voice.lang, voice.default].join(':')).join('|');
      setAvailableVoices(current => (
        current.map(voice => [voice.name, voice.lang, voice.default].join(':')).join('|') === signature
          ? current
          : voices
      ));
    };
    refreshVoices();
    const retryTimers = [250, 1000].map(delay => window.setTimeout(refreshVoices, delay));
    const supportsVoiceEvents = typeof synthesis.addEventListener === 'function';
    if (supportsVoiceEvents) synthesis.addEventListener('voiceschanged', refreshVoices);
    else synthesis.onvoiceschanged = refreshVoices;
    return () => {
      retryTimers.forEach(timer => window.clearTimeout(timer));
      if (supportsVoiceEvents) synthesis.removeEventListener('voiceschanged', refreshVoices);
      else if (synthesis.onvoiceschanged === refreshVoices) synthesis.onvoiceschanged = null;
    };
  }, [speechSupported]);

  useEffect(() => {
    let active = true;
    getTtsStatus()
      .then(status => {
        if (active) setTtsConfigured(Boolean(
          status?.configured && (status?.mode === 'sarvam' || status?.reachable),
        ));
      })
      .catch(() => { if (active) setTtsConfigured(false); });
    return () => { active = false; };
  }, []);

  const speakCoach = useCallback((text, force = false) => {
    if (!speechGateRef.current || !voiceEnabledRef.current || !text) return;
    const spokenText = translateCoachText(text, language);
    if (!spokenText) return;
    const now = Date.now();
    const previous = lastSpokenRef.current;
    if (!force && now - previous.timestamp < 4200) return;
    if (!force && previous.text === spokenText && now - previous.timestamp < 12000) return;
    if (isCoachSpeechActive()) return;
    lastSpokenRef.current = { text: spokenText, timestamp: now };
    speakCoachText(spokenText, { language, voiceStyle, ttsConfigured, voices: availableVoices })
      .then(result => setSpeechMessage(result?.message || ''))
      .catch(error => setSpeechMessage(error?.message || 'Voice feedback could not be played.'));
  }, [language, voiceStyle, ttsConfigured, availableVoices]);

  const updateSpeechGate = useCallback((active, cue = '') => {
    const wasActive = speechGateRef.current;
    if (!active) {
      speechGateRef.current = false;
      latestCueRef.current = '';
      if (wasActive) cancelCoachSpeech();
      return;
    }

    speechGateRef.current = true;
    if (cue) latestCueRef.current = cue;
    if (cue) speakCoach(cue, !wasActive);
  }, [speakCoach]);

  useEffect(() => {
    fetchExercises().then(setExercises).catch(() => setExercises([]));
  }, []);

  useEffect(() => {
    setAnalysis(null);
    setRisk(getSessionRisk(null));
    smoothedScoreRef.current = null;
    counterRef.current = createExerciseCounter();
    latestRepCountRef.current = 0;
    setRepCount(0);
    setSessionScorePercent(null);
    setSessionCoveragePercent(null);
    setSessionTimerStarted(false);
    setTimeProgress(0);
    speechGateRef.current = false;
    latestCueRef.current = '';
    cancelCoachSpeech();
  }, [selectedExerciseId]);

  const previousLanguageRef = useRef(language);
  useEffect(() => {
    const changed = previousLanguageRef.current !== language;
    previousLanguageRef.current = language;
    if (!changed) return;
    lastSpokenRef.current = { text: '', timestamp: 0 };
    cancelCoachSpeech();
  }, [language]);

  function finishSession() {
    const session = sessionRef.current;
    sessionRef.current = null;
    if (!session || session.totalFrames < 8) return null;

    const summary = buildSessionSummary(session);
    const token = localStorage.getItem('auth_token');
    if (!token || !summary) return Promise.resolve(false);

    return createLog(token, {
      exercise_id: session.exerciseId,
      score: summary.averageFormScore ?? 0,
      suggestions: summary.formIssues.map(issue => issue.label).slice(0, 5),
      landmarks: summary,
    }).then(() => true).catch(() => false);
  }

  function updateRisk(nextRisk) {
    setRisk(previous => previous.level === nextRisk.level
      && previous.eventKey === nextRisk.eventKey
      && previous.message === nextRisk.message
      ? previous
      : nextRisk);
  }

  function stopCamera(reason = 'manual') {
    const endedAt = Date.now();
    const elapsedMs = sessionStartedAtRef.current
      ? Math.min(endedAt - sessionStartedAtRef.current, sessionDurationMsRef.current)
      : 0;
    if (sessionDurationMsRef.current > 0) {
      setTimeProgress(Math.min(100, Math.round((elapsedMs / sessionDurationMsRef.current) * 100)));
      setRemainingSeconds(Math.max(0, Math.ceil((sessionDurationMsRef.current - elapsedMs) / 1000)));
    }
    const liveSession = sessionRef.current;
    if (liveSession?.totalFrames) {
      setSessionScorePercent(liveSession.sampleCount
        ? Math.round((liveSession.scoreTotal / liveSession.sampleCount) * 100)
        : null);
      setSessionCoveragePercent(Math.round((liveSession.sampleCount / liveSession.totalFrames) * 100));
    }
    const completedByTimer = reason === 'time';
    cameraStartVersionRef.current += 1;
    startInProgressRef.current = false;
    cameraSwitchInProgressRef.current = false;
    setCameraStarting(false);
    setCameraSwitching(false);
    updateSpeechGate(false);
    const savePromise = finishSession();
    cancelCoachSpeech();
    const stream = streamRef.current;
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      streamRef.current = null;
    }
    const video = videoRef.current;
    if (video) video.srcObject = null;
    if (landmarkerRef.current) {
      try { landmarkerRef.current.close(); } catch { /* The tracker may already be closed. */ }
      landmarkerRef.current = null;
    }
    cancelAnimationFrame(rafRef.current);
    setRunning(false);
    setSessionTimerStarted(false);
    sessionStartedAtRef.current = 0;
    if (savePromise) {
      setModelStatus('Saving your movement summary...');
      savePromise.then(saved => {
        if (streamRef.current) return;
        setModelStatus(saved
          ? completedByTimer
            ? 'Time limit reached. Session summary saved to Profile history.'
            : 'Session summary saved to Profile history.'
          : 'Session ended, but the summary could not be saved. Check the server connection.');
      });
    } else {
      setModelStatus(completedByTimer
        ? 'Time limit reached. Keep your full body visible longer to save a movement summary.'
        : 'Session stopped. Keep your full body visible for a movement summary next time.');
    }
  }

  stopCameraRef.current = stopCamera;

  useEffect(() => () => {
    cameraStartVersionRef.current += 1;
    speechGateRef.current = false;
    cancelCoachSpeech();
    finishSession();
    const stream = streamRef.current;
    if (stream) stream.getTracks().forEach(track => track.stop());
    if (landmarkerRef.current) {
      try { landmarkerRef.current.close(); } catch { /* The tracker may already be closed. */ }
    }
    cancelAnimationFrame(rafRef.current);
  }, []);

  async function startCamera(requestedFacingMode = cameraFacingModeRef.current) {
    unlockCoachAudio();
    if (running || startInProgressRef.current) return;
    if (!selectedExerciseId) {
      setCameraError('Choose an exercise before starting your session.');
      return;
    }
    if (!Number.isFinite(durationSeconds)
      || durationSeconds < MIN_SESSION_SECONDS
      || durationSeconds > MAX_SESSION_SECONDS) {
      setCameraError(`Choose a session time from ${MIN_SESSION_SECONDS} to ${MAX_SESSION_SECONDS} seconds.`);
      return;
    }

    const startVersion = cameraStartVersionRef.current + 1;
    cameraStartVersionRef.current = startVersion;
    startInProgressRef.current = true;
    sessionStartedAtRef.current = 0;
    setSessionTimerStarted(false);
    setRemainingSeconds(durationSeconds);
    setTimeProgress(0);
    setCameraStarting(true);
    try {
      setCameraError('');
      setModelStatus('Starting camera and loading the on-device pose model...');
      updateSpeechGate(false);
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Camera access is unavailable in this browser.');
      }

      const stream = await openInitialCameraStream(requestedFacingMode);
      if (startVersion !== cameraStartVersionRef.current) {
        stream.getTracks().forEach(track => track.stop());
        return;
      }
      streamRef.current = stream;
      const actualFacingMode = getStreamFacingMode(stream, requestedFacingMode);
      cameraFacingModeRef.current = actualFacingMode;
      setCameraFacingMode(actualFacingMode);
      const video = videoRef.current;
      if (!video) {
        stream.getTracks().forEach(track => track.stop());
        streamRef.current = null;
        return;
      }

      video.srcObject = stream;
      await video.play();
      if (startVersion !== cameraStartVersionRef.current) return;

      try {
        const vision = await import('@mediapipe/tasks-vision');
        const { FilesetResolver, PoseLandmarker } = vision;
        const fileset = await FilesetResolver.forVisionTasks(
          'https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@' + MODEL_WASM_VERSION + '/wasm',
        );
        const landmarker = await PoseLandmarker.createFromOptions(fileset, {
          baseOptions: { modelAssetPath: '/models/pose_landmarker_full.task' },
          runningMode: 'VIDEO',
          numPoses: 1,
          minPoseDetectionConfidence: 0.65,
          minPosePresenceConfidence: 0.6,
          minTrackingConfidence: 0.6,
        });
        if (startVersion !== cameraStartVersionRef.current) {
          try { landmarker.close(); } catch { /* The tracker may already be closed. */ }
          return;
        }
        landmarkerRef.current = landmarker;
      } catch {
        if (startVersion !== cameraStartVersionRef.current) return;
        throw new Error('The on-device pose model could not load. Check your connection and try again.');
      }

      const exercise = exercises.find(item => String(item.id) === String(selectedExerciseId));
      sessionRef.current = createSessionMetrics(
        /^\d+$/.test(selectedExerciseId) ? Number(selectedExerciseId) : null,
        exercise?.name || 'Exercise',
      );
      sessionRef.current.startedAt = 0;
      sessionRef.current.movementLabel = getCounterLabel(exercise?.name || '');
      sessionDurationMsRef.current = durationSeconds * 1000;
      sessionStartedAtRef.current = 0;
      lastScoreUiUpdateRef.current = 0;
      counterRef.current = createExerciseCounter(exercise?.name || '');
      latestRepCountRef.current = 0;
      alternateExerciseRef.current = { name: '', frames: 0 };
      setRepCount(0);
      setSessionScorePercent(null);
      setSessionCoveragePercent(null);
      setRemainingSeconds(durationSeconds);
      setTimeProgress(0);
      lastPoseRef.current = 0;
      smoothedScoreRef.current = null;
      setRisk(getSessionRisk(null));
      setModelStatus('Camera is ready. Move back until your full body is visible; the timer starts then.');
      setSpeechMessage('');
      lastSpokenRef.current = { text: '', timestamp: 0 };
      updateSpeechGate(false);
      setRunning(true);
    } catch (error) {
      if (startVersion !== cameraStartVersionRef.current) return;
      setCameraError(error?.message || 'Camera permission denied or unavailable.');
      setModelStatus('Camera could not be started.');
      setRunning(false);
      setSessionTimerStarted(false);
      sessionStartedAtRef.current = 0;
      const stream = streamRef.current;
      if (stream) stream.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      const video = videoRef.current;
      if (video) video.srcObject = null;
      if (landmarkerRef.current) {
        try { landmarkerRef.current.close(); } catch { /* The model may not have finished initializing. */ }
        landmarkerRef.current = null;
      }
      sessionRef.current = null;
    } finally {
      if (startVersion === cameraStartVersionRef.current) {
        startInProgressRef.current = false;
        setCameraStarting(false);
      }
    }
  }

  async function switchCamera() {
    if (!running || cameraSwitchInProgressRef.current || !streamRef.current) return;
    cameraSwitchInProgressRef.current = true;
    setCameraSwitching(true);
    setCameraError('');
    const previousMode = cameraFacingModeRef.current;
    const nextMode = previousMode === 'environment' ? 'user' : 'environment';
    const currentStream = streamRef.current;
    const video = videoRef.current;

    currentStream.getTracks().forEach(track => track.stop());
    streamRef.current = null;
    if (video) video.srcObject = null;

    try {
      const nextStream = await navigator.mediaDevices.getUserMedia({
        video: cameraConstraints(nextMode, true),
        audio: false,
      });
      if (!video) {
        nextStream.getTracks().forEach(track => track.stop());
        throw new Error('The camera preview is unavailable.');
      }
      streamRef.current = nextStream;
      video.srcObject = nextStream;
      await video.play();
      const actualFacingMode = getStreamFacingMode(nextStream, nextMode);
      cameraFacingModeRef.current = actualFacingMode;
      setCameraFacingMode(actualFacingMode);
      setModelStatus(actualFacingMode === 'environment'
        ? 'Using the back camera. Keep the exercise area in view.'
        : 'Using the front camera. Keep your full body in view.');
    } catch (error) {
      const failedStream = streamRef.current;
      if (failedStream) failedStream.getTracks().forEach(track => track.stop());
      streamRef.current = null;
      if (video) video.srcObject = null;
      try {
        const restoredStream = await navigator.mediaDevices.getUserMedia({
          video: cameraConstraints(previousMode),
          audio: false,
        });
        if (!video) throw new Error('The camera preview is unavailable.');
        streamRef.current = restoredStream;
        video.srcObject = restoredStream;
        await video.play();
        const restoredMode = getStreamFacingMode(restoredStream, previousMode);
        cameraFacingModeRef.current = restoredMode;
        setCameraFacingMode(restoredMode);
        setCameraError(`Could not switch cameras. Continuing with the ${restoredMode === 'environment' ? 'back' : 'front'} camera.`);
      } catch {
        setCameraError(error?.message || 'Could not open the selected camera.');
        stopCamera();
      }
    } finally {
      cameraSwitchInProgressRef.current = false;
      setCameraSwitching(false);
    }
  }

  useEffect(() => {
    if (!running || !sessionTimerStarted) return undefined;
    const tick = () => {
      const durationMs = sessionDurationMsRef.current;
      const startedAt = sessionStartedAtRef.current;
      if (!durationMs || !startedAt) return;
      const elapsedMs = Math.min(Date.now() - startedAt, durationMs);
      const remainingMs = Math.max(0, durationMs - elapsedMs);
      setRemainingSeconds(Math.ceil(remainingMs / 1000));
      setTimeProgress(Math.min(100, Math.round((elapsedMs / durationMs) * 100)));
      if (remainingMs <= 0) stopCameraRef.current?.('time');
    };
    tick();
    const timer = window.setInterval(tick, 250);
    return () => window.clearInterval(timer);
  }, [running, sessionTimerStarted]);

  function handleExerciseChange(event) {
    if (running || startInProgressRef.current) stopCamera();
    setSelectedExerciseId(event.target.value);
  }

  function toggleVoice() {
    const nextEnabled = !voiceEnabledRef.current;
    voiceEnabledRef.current = nextEnabled;
    setVoiceEnabled(nextEnabled);
    if (nextEnabled && speechGateRef.current && latestCueRef.current) speakCoach(latestCueRef.current, true);
    else cancelCoachSpeech();
  }

  useEffect(() => {
    function loop(timestamp) {
      if (!running) return;
      const video = videoRef.current;

      if (video && video.readyState >= 2 && video.videoWidth && video.videoHeight) {
        const landmarker = landmarkerRef.current;
        if (landmarker && timestamp - lastPoseRef.current >= POSE_INTERVAL_MS) {
          lastPoseRef.current = timestamp;
          try {
            const detected = landmarker.detectForVideo(video, timestamp);
            const rawLandmarks = detected?.landmarks?.[0] || [];
            const landmarks = rawLandmarks.map(point => ({
              x: point.x,
              y: point.y,
              z: point.z || 0,
              visibility: point.visibility ?? point.presence ?? 1,
            }));
            const exerciseName = exercises.find(item => String(item.id) === String(selectedExerciseId))?.name || '';
            const evaluation = evaluatePose(exerciseName, landmarks, {
              aspectRatio: video.videoWidth / video.videoHeight,
            });
            const fullBodyVisible = hasFullBodyPose(landmarks);
            let timedSessionActive = Boolean(sessionStartedAtRef.current);
            if (fullBodyVisible && !timedSessionActive) {
              sessionStartedAtRef.current = Date.now();
              if (sessionRef.current) {
                sessionRef.current.startedAt = sessionStartedAtRef.current;
                sessionRef.current.lastSampleAt = sessionStartedAtRef.current;
              }
              timedSessionActive = true;
              setSessionTimerStarted(true);
              setModelStatus('Full body detected. Your timer has started; keep the movement in frame for coaching.');
            }
            const alternateExercise = findAlternateExercise(
              exerciseName,
              exercises.map(item => item.name),
              landmarks,
              { aspectRatio: video.videoWidth / video.videoHeight },
              evaluation,
            );
            if (alternateExercise) {
              alternateExerciseRef.current = alternateExerciseRef.current.name === alternateExercise
                ? { name: alternateExercise, frames: alternateExerciseRef.current.frames + 1 }
                : { name: alternateExercise, frames: 1 };
            } else {
              alternateExerciseRef.current = { name: '', frames: 0 };
            }
            const mismatchConfirmed = alternateExerciseRef.current.frames >= 5;
            const mismatchCue = mismatchConfirmed
              ? `This looks like ${alternateExerciseRef.current.name}, not the selected ${exerciseName}. Switch the exercise or return to ${exerciseName}.`
              : '';
            const poseUsable = timedSessionActive
              && isPoseUsable(exerciseName, landmarks, evaluation)
              && !mismatchConfirmed;
            const sampleTime = Date.now();
            counterRef.current = updateExerciseCounter(
              exerciseName,
              poseUsable ? evaluation : { ...evaluation, detected: false },
              counterRef.current,
              sampleTime,
            );
            if (counterRef.current.count !== latestRepCountRef.current) {
              latestRepCountRef.current = counterRef.current.count;
              if (sessionRef.current) sessionRef.current.movementCount = counterRef.current.count;
              setRepCount(counterRef.current.count);
            }

            if (poseUsable) {
              recordSessionSample(sessionRef.current, evaluation, sampleTime);
              if (sessionRef.current && sampleTime - lastScoreUiUpdateRef.current >= 500) {
                const { scoreTotal, sampleCount, totalFrames } = sessionRef.current;
                if (totalFrames) {
                  setSessionScorePercent(sampleCount ? Math.round((scoreTotal / sampleCount) * 100) : null);
                  setSessionCoveragePercent(Math.round((sampleCount / totalFrames) * 100));
                }
                lastScoreUiUpdateRef.current = sampleTime;
              }
              const previousScore = smoothedScoreRef.current;
              smoothedScoreRef.current = previousScore == null
                ? evaluation.score
                : SMOOTH_ALPHA * evaluation.score + (1 - SMOOTH_ALPHA) * previousScore;
              const currentRisk = getSessionRisk(sessionRef.current);
              updateRisk(currentRisk);
              const score = smoothedScoreRef.current;
              setAnalysis({
                ...evaluation,
                overall_score: score,
                client_progress: evaluation.progress,
                landmarks,
              });
              const cue = currentRisk.level !== 'low' ? currentRisk.message : evaluation.suggestions[0];
              updateSpeechGate(fullBodyVisible, cue);
            } else {
              const unavailableSuggestions = mismatchCue
                ? [mismatchCue]
                : !timedSessionActive
                  ? ['Move back until your head, hips, knees and feet are visible. The timer starts when your full body is in frame.']
                  : evaluation.detected && !fullBodyVisible
                    ? ['Keep your full body in frame for live coaching.']
                  : evaluation.suggestions;
              if (timedSessionActive) {
                recordSessionSample(sessionRef.current, {
                  ...evaluation,
                  detected: false,
                  poseMismatch: mismatchConfirmed,
                  issueKeys: mismatchConfirmed ? ['different_exercise'] : evaluation.issueKeys,
                  suggestions: unavailableSuggestions,
                }, sampleTime);
              }
              if (sessionRef.current && sampleTime - lastScoreUiUpdateRef.current >= 500) {
                const { scoreTotal, sampleCount, totalFrames } = sessionRef.current;
                if (totalFrames) {
                  setSessionScorePercent(sampleCount ? Math.round((scoreTotal / sampleCount) * 100) : null);
                  setSessionCoveragePercent(Math.round((sampleCount / totalFrames) * 100));
                }
                lastScoreUiUpdateRef.current = sampleTime;
              }
              const currentRisk = getSessionRisk(timedSessionActive ? sessionRef.current : null);
              updateRisk(currentRisk);
              smoothedScoreRef.current = null;
              setAnalysis({
                ...evaluation,
                detected: false,
                overall_score: evaluation.detected && !mismatchConfirmed ? evaluation.score : 0,
                phase: 'unavailable',
                poseMismatch: mismatchConfirmed,
                suggestions: unavailableSuggestions,
                landmarks: evaluation.detected ? landmarks : [],
              });
              const cue = mismatchCue || (currentRisk.level !== 'low'
                ? currentRisk.message
                : evaluation.detected && !fullBodyVisible
                  ? 'Keep your head, hips, knees and feet in frame for this balance pose.'
                  : evaluation.suggestions[0] || 'Keep your full body in view so I can coach your movement.');
              updateSpeechGate(timedSessionActive && fullBodyVisible, cue);
            }
          } catch {
            updateSpeechGate(false);
            setModelStatus('Pose tracking paused briefly. Keep your full body in view.');
          }
        }

      }
      rafRef.current = requestAnimationFrame(loop);
    }

    if (running) {
      rafRef.current = requestAnimationFrame(loop);
      return () => cancelAnimationFrame(rafRef.current);
    }
  }, [running, selectedExerciseId, exercises, language, voiceStyle, ttsConfigured, availableVoices, updateSpeechGate]);

  const selectedExercise = exercises.find(item => String(item.id) === String(selectedExerciseId));
  const fatBurningExercises = exercises.filter(isFatBurningExercise);
  const selectedName = (selectedExercise?.name || '').toLowerCase();
  const referenceImage = getExerciseReferenceImage(selectedName);
  return (
    <div className="neo-page exercise-page">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-xs uppercase tracking-[0.2em] text-emerald-300">Pose Coach · Live session</p>
          <h1 className="mt-2 text-3xl font-semibold text-white">Move with clearer feedback</h1>
          <p className="mt-2 max-w-2xl text-sm text-neutral-400">
            Keep your full body visible. Form cues are spoken as you move; range-of-motion and mobility notes appear after you stop.
          </p>
        </div>
        <label className="block text-sm text-neutral-300">
          <span className="mb-1 block">Exercise</span>
          <select
            className="min-w-52 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2.5 text-sm text-white"
            value={selectedExerciseId}
            onChange={handleExerciseChange}
          >
            <option value="">Choose an exercise</option>
            {exercises.map(exercise => (
              <option key={exercise.id} value={String(exercise.id)}>{exercise.name}</option>
            ))}
          </select>
        </label>
        <label className="block text-sm text-neutral-300">
          <span className="mb-1 block">Language</span>
          <select
            className="min-w-52 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2.5 text-sm text-white"
            value={language}
            onChange={event => onLanguageChange(event.target.value)}
          >
            {LANGUAGE_OPTIONS.map(option => (
              <option key={option.code} value={option.code}>{option.label}</option>
            ))}
          </select>
        </label>
        <label className="block text-sm text-neutral-300">
          <span className="mb-1 block">Voice</span>
          <select
            className="min-w-40 rounded-lg border border-neutral-700 bg-neutral-900 px-3 py-2.5 text-sm text-white"
            value={voiceStyle}
            onChange={event => onVoiceStyleChange(event.target.value)}
          >
            <option value="female">Female</option>
            <option value="male">Male</option>
          </select>
        </label>
        <label className="block text-sm text-neutral-300">
          <span className="mb-1 block">Time limit (seconds)</span>
          <input
            className="neo-input"
            type="number"
            min={MIN_SESSION_SECONDS}
            max={MAX_SESSION_SECONDS}
            step="1"
            value={durationSeconds}
            disabled={running || cameraStarting}
            onChange={event => {
              const value = event.target.value === '' ? '' : Number(event.target.value);
              setDurationSeconds(value);
              if (!running && Number.isFinite(value)) {
                setRemainingSeconds(value);
                setTimeProgress(0);
              }
            }}
            aria-label="Session time limit in seconds"
          />
          <small className="text-[10px] font-normal">10–3600 seconds; 300 seconds = 5 minutes</small>
        </label>
      </header>

      {fatBurningExercises.length > 0 && (
        <section className="fat-burning-section" aria-labelledby="fat-burning-title">
          <div className="fat-burning-heading">
            <div>
              <p className="eyebrow">CARDIO & STRENGTH</p>
              <h2 id="fat-burning-title">Fat-burning workouts</h2>
              <p>Choose a movement for live form coaching and camera-counted reps.</p>
            </div>
            <span className="fat-burning-badge">REP TRACKING</span>
          </div>
          <div className="fat-burning-grid">
            {fatBurningExercises.map(exercise => {
              const exerciseImage = getExerciseReferenceImage(exercise.name);
              return (
                <button
                  key={exercise.id}
                  type="button"
                  className={`fat-burning-card ${String(exercise.id) === String(selectedExerciseId) ? 'is-selected' : ''}`}
                  onClick={() => setSelectedExerciseId(String(exercise.id))}
                  disabled={running || cameraStarting}
                  aria-pressed={String(exercise.id) === String(selectedExerciseId)}
                >
                  {exerciseImage && <img className="fat-burning-image" src={exerciseImage} alt="" loading="lazy" />}
                  <span className="fat-burning-card-title">{exercise.name}</span>
                  <span className="fat-burning-card-equipment">
                    {exercise.metadata_json?.equipment === 'none' ? 'No equipment' : exercise.metadata_json?.equipment || 'Bodyweight'}
                  </span>
                  <span className="fat-burning-card-action">
                    {String(exercise.id) === String(selectedExerciseId) ? 'Selected' : 'Select workout'}
                  </span>
                </button>
              );
            })}
          </div>
          <p className="fat-burning-note">Camera rep counts follow visible joint movement; the camera cannot verify that dumbbells are being held.</p>
        </section>
      )}

      <div className="grid grid-cols-1 items-start gap-5 xl:grid-cols-[minmax(0,1.45fr)_minmax(320px,0.9fr)]">
        <section className="overflow-hidden rounded-2xl border border-neutral-800 bg-neutral-900">
          <div className="camera-stage">
            <video
              ref={videoRef}
              muted
              playsInline
              autoPlay
              className="absolute inset-0 h-full w-full object-contain"
            />
            {analysis?.landmarks?.length > 0 && (
              <CanvasOverlay
                landmarks={analysis.landmarks}
                width={videoRef.current?.videoWidth || 640}
                height={videoRef.current?.videoHeight || 480}
                score={analysis.overall_score || 0}
              />
            )}
            {!running && !cameraStarting && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/25">
                <button
                  onClick={() => startCamera()}
                  disabled={!selectedExerciseId || !Number.isFinite(durationSeconds) || durationSeconds < MIN_SESSION_SECONDS || durationSeconds > MAX_SESSION_SECONDS}
                  className="rounded-xl bg-emerald-300 px-5 py-3 text-sm font-semibold text-neutral-950 transition hover:bg-emerald-200"
                >
                  Start camera
                </button>
              </div>
            )}
            {cameraStarting && (
              <div className="absolute inset-0 flex items-center justify-center bg-black/65 px-5 text-center text-white">
                <p className="text-sm font-semibold">Opening camera and preparing live coaching…</p>
              </div>
            )}
            {running && (
              <div className="camera-live">
                {sessionTimerStarted ? 'Live coaching · timer running' : 'Show your full body to start the timer'}
              </div>
            )}
          </div>
          <div className="camera-controls">
            <div className="text-xs text-neutral-400">
              <div>{modelStatus}</div>
              <div className="mt-1">The back camera is selected when available. Your timer and voice cues start after your full body is detected.</div>
            </div>
            <div className="flex flex-wrap gap-3">
              {running && (
                <button onClick={switchCamera} disabled={cameraSwitching}>
                  {cameraSwitching ? 'Switching…' : `Use ${cameraFacingMode === 'environment' ? 'front' : 'back'} camera`}
                </button>
              )}
              {cameraStarting ? (
                <button disabled>Starting…</button>
              ) : running ? (
                <button onClick={() => stopCamera()}>
                  Stop and save
                </button>
              ) : (
                <button
                  onClick={() => startCamera()}
                  disabled={!selectedExerciseId || !Number.isFinite(durationSeconds) || durationSeconds < MIN_SESSION_SECONDS || durationSeconds > MAX_SESSION_SECONDS}
                >
                  Start camera
                </button>
              )}
            </div>
          </div>
          <div className="session-meter">
            <div className="session-meter-row">
      <div><span>{running ? sessionTimerStarted ? 'Time left' : 'Waiting for full body' : 'Session limit'}</span><strong>{formatDuration(running ? remainingSeconds : durationSeconds)}</strong></div>
              <div><span>{getCounterLabel(selectedExercise?.name || '')} completed</span><strong>{repCount}</strong></div>
            <div><span>Pose tracking</span><strong>{sessionCoveragePercent == null ? '—' : `${sessionCoveragePercent}%`}</strong></div>
              <div><span>Time progress</span><strong>{timeProgress}%</strong></div>
            </div>
            <div className="session-meter-track" role="progressbar" aria-label="Session time progress" aria-valuemin="0" aria-valuemax="100" aria-valuenow={timeProgress}>
              <div className="session-meter-fill" style={{ width: `${timeProgress}%` }} />
            </div>
          </div>
          {cameraError && <div className="px-4 pb-3 text-sm text-rose-300">{cameraError}</div>}
        </section>

        <CoachPanel
          analysis={analysis}
          exerciseName={selectedExercise?.name}
          referenceImage={referenceImage}
          running={running}
          risk={risk}
          voiceEnabled={voiceEnabled}
          speechSupported={speechSupported}
          voiceAvailable={voiceAvailable}
          voiceAvailabilityMessage={voiceAvailabilityMessage}
          speechMessage={speechMessage}
          ttsConfigured={ttsConfigured}
          language={language}
          sessionScorePercent={sessionScorePercent}
          onStopSession={stopCamera}
          onToggleVoice={toggleVoice}
        />
      </div>
    </div>
  );
}

function CoachPanel({
  analysis,
  exerciseName,
  referenceImage,
  running,
  risk,
  voiceEnabled,
  speechSupported,
  voiceAvailable,
  voiceAvailabilityMessage,
  speechMessage,
  ttsConfigured,
  language,
  sessionScorePercent,
  onStopSession,
  onToggleVoice,
}) {
  const score = Number.isFinite(sessionScorePercent)
    ? Math.max(0, Math.min(100, sessionScorePercent))
    : null;
  const suggestions = (analysis?.suggestions || []).map(suggestion => translateCoachText(suggestion, language));
  const angleEntries = Object.entries(analysis?.angles || {})
    .filter(([, value]) => Number.isFinite(value))
    .slice(0, 4);
  const frameScore = Number.isFinite(analysis?.overall_score)
    ? Math.round(Math.max(0, Math.min(1, analysis.overall_score)) * 100)
    : 0;
  const formLooksAligned = Boolean(analysis?.detected && frameScore >= 75 && !(analysis.issueKeys || []).length);
  const formStatus = analysis?.poseMismatch
    ? 'Different exercise detected'
    : !analysis?.detected
    ? (running ? 'Waiting for exercise-specific landmarks' : 'Start the camera to assess your form')
    : formLooksAligned ? 'Within the target range' : 'Form correction needed';
  const riskStyle = risk.level === 'elevated'
    ? 'border-rose-500/40 bg-rose-950/35 text-rose-100'
    : risk.level === 'watch'
      ? 'border-amber-500/40 bg-amber-950/30 text-amber-100'
      : 'border-emerald-500/25 bg-emerald-950/20 text-emerald-100';

  return (
    <aside className="space-y-4">
      <section className="neo-card">
        <div className="coach-reference">
          {referenceImage ? (
            <img
              src={referenceImage}
              alt={exerciseName ? `${exerciseName} reference pose` : 'Exercise reference pose'}
              className="h-full w-full object-contain"
            />
          ) : (
            <div className="flex h-full items-center justify-center px-8 text-center text-sm text-neutral-500">
              {exerciseName ? 'Your detected pose will appear here.' : 'Choose an exercise to begin.'}
            </div>
          )}
          <div className="score-card">
            <div className="text-xs font-medium text-neutral-300">Session form average</div>
            <div className="mt-1 flex items-baseline gap-1">
              <span className="text-2xl font-semibold text-white">{score == null ? '—' : score}</span>
              <span className="text-xs text-neutral-400">/ 100</span>
            </div>
            <div className="mt-1 h-1.5 w-32 overflow-hidden rounded-full bg-neutral-700">
              <div className="h-full rounded-full bg-emerald-400 transition-all" style={{ width: `${score ?? 0}%` }} />
            </div>
            <div className="mt-1 max-w-36 text-[10px]">Average across recognized exercise frames. Pose tracking is measured separately.</div>
          </div>
        </div>

        <div className="coach-content">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="font-semibold text-white">Coach feedback</h2>
              <p className="mt-1 text-xs text-neutral-500">{exerciseName || 'No exercise selected'}</p>
              <p className={`mt-1 text-xs font-semibold ${formLooksAligned ? 'text-emerald-700' : analysis?.detected ? 'text-amber-700' : 'text-neutral-500'}`} role="status">
                {formStatus}
              </p>
            </div>
            <button
              onClick={onToggleVoice}
              disabled={(!speechSupported && !ttsConfigured) || !voiceAvailable}
              aria-pressed={voiceEnabled}
              className="voice-toggle"
            >
              {voiceAvailable && (speechSupported || ttsConfigured) ? (voiceEnabled ? 'Voice on' : 'Voice off') : 'Voice unavailable'}
            </button>
          </div>

          <p className="text-[11px] leading-relaxed text-neutral-500">{voiceAvailabilityMessage}</p>
          {speechMessage && <p className="text-xs" role="status">{speechMessage}</p>}

          {suggestions.length ? (
            <ul className="space-y-2">
              {suggestions.slice(0, 3).map((suggestion, index) => (
                <li key={index} className="flex gap-2 text-sm text-neutral-300">
                  <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-emerald-300" />
                  <span>{suggestion}</span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-neutral-500">
              {running ? 'Waiting for a clear pose...' : 'Start a session to get spoken and on-screen cues.'}
            </p>
          )}

          {angleEntries.length > 0 && (
            <div className="flex flex-wrap gap-2 border-t border-neutral-800 pt-3">
              {angleEntries.map(([name, value]) => (
                <span key={name} className="rounded-full bg-neutral-800 px-2.5 py-1 text-xs text-neutral-300">
                  {name.replaceAll('_', ' ')} {Math.round(value)}°
                </span>
              ))}
            </div>
          )}

          <div className={`risk-card ${risk.level} ${riskStyle}`} role="status" aria-live="polite">
            <div className="flex items-center justify-between gap-2">
              <span className="text-sm font-medium">{translateCoachText(risk.label, language)}</span>
              <span className="text-[10px] uppercase tracking-wider opacity-75">{translateCoachText(risk.level, language)}</span>
            </div>
            <p className="mt-1 text-xs leading-relaxed opacity-80">{translateCoachText(risk.message, language)}</p>
            <details className="risk-next-step mt-2">
              <summary>Why this alert? Show next steps</summary>
              <p className="mt-2 text-xs leading-relaxed">{translateCoachText(risk.action, language)}</p>
            </details>
            {running && risk.level === 'elevated' && (
              <button className="risk-stop-button mt-2" onClick={() => onStopSession()}>
                Stop and save this session
              </button>
            )}
            <p className="risk-disclaimer mt-2 text-[10px] leading-relaxed opacity-60">
              Camera-estimated form patterns are not a medical diagnosis or a prediction of injury. Stop if you feel pain, dizziness, or unusual discomfort.
            </p>
          </div>
        </div>
      </section>
    </aside>
  );
}


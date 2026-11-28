"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { transcribeAudio } from "@/lib/api";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
  confidence: number;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  length: number;
  [index: number]: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionResultListLike {
  length: number;
  [index: number]: SpeechRecognitionResultLike;
}

interface SpeechRecognitionEventLike extends Event {
  resultIndex: number;
  results: SpeechRecognitionResultListLike;
}

interface SpeechRecognitionErrorEventLike extends Event {
  error: string;
  message?: string;
}

interface SpeechRecognitionInstance extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

interface WindowWithSpeech extends Window {
  SpeechRecognition?: SpeechRecognitionConstructor;
  webkitSpeechRecognition?: SpeechRecognitionConstructor;
  webkitAudioContext?: typeof AudioContext;
}

export type VoiceInputStatus = "idle" | "recording" | "transcribing";

export interface UseVoiceInputOptions {
  onTranscribed: (text: string, autoSend: boolean) => void;
  language?: string;
}

export interface UseVoiceInputResult {
  status: VoiceInputStatus;
  elapsedSeconds: number;
  levels: number[];
  liveTranscript: string;
  error: string | null;
  clearError: () => void;
  startRecording: () => Promise<void>;
  stopRecording: (options?: { autoSend?: boolean }) => Promise<void>;
  cancelRecording: () => void;
}

const IDLE_LEVELS = [0.15, 0.15, 0.15, 0.15, 0.15, 0.15, 0.15];

function pickSupportedAudioMimeType(): string | undefined {
  if (typeof MediaRecorder === "undefined") return undefined;
  const candidates = [
    "audio/webm;codecs=opus",
    "audio/webm",
    "audio/mp4",
    "audio/ogg;codecs=opus",
    "audio/ogg",
  ];
  for (const candidate of candidates) {
    if (
      typeof MediaRecorder.isTypeSupported === "function" &&
      MediaRecorder.isTypeSupported(candidate)
    ) {
      return candidate;
    }
  }
  return undefined;
}

function resolveAudioFilename(mimeType: string): string {
  const lower = mimeType.toLowerCase();
  if (lower.includes("mp4") || lower.includes("m4a") || lower.includes("aac")) {
    return "gravacao.m4a";
  }
  if (lower.includes("ogg")) return "gravacao.ogg";
  if (lower.includes("wav")) return "gravacao.wav";
  if (lower.includes("mpeg") || lower.includes("mp3")) return "gravacao.mp3";
  if (lower.includes("flac")) return "gravacao.flac";
  return "gravacao.webm";
}

function getMicErrorMessage(err: unknown): string {
  if (err instanceof DOMException) {
    if (
      err.name === "NotAllowedError" ||
      err.name === "PermissionDeniedError" ||
      err.name === "SecurityError"
    ) {
      return "Permissão de microfone negada. Autorize o acesso ao microfone no navegador para gravar.";
    }
    if (err.name === "NotFoundError" || err.name === "DevicesNotFoundError") {
      return "Nenhum microfone foi encontrado neste dispositivo.";
    }
    if (err.name === "NotReadableError" || err.name === "TrackStartError") {
      return "O microfone está sendo usado por outro aplicativo no momento.";
    }
  }
  return "Permissão de microfone negada ou navegador sem suporte a captura de áudio.";
}

export function useVoiceInput({
  onTranscribed,
  language = "pt-BR",
}: UseVoiceInputOptions): UseVoiceInputResult {
  const [status, setStatus] = useState<VoiceInputStatus>("idle");
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [levels, setLevels] = useState<number[]>(IDLE_LEVELS);
  const [liveTranscript, setLiveTranscript] = useState("");
  const [error, setError] = useState<string | null>(null);

  const statusRef = useRef<VoiceInputStatus>("idle");
  const onTranscribedRef = useRef(onTranscribed);
  const languageRef = useRef(language);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const audioContextRef = useRef<AudioContext | null>(null);
  const analyserRef = useRef<AnalyserNode | null>(null);
  const rafRef = useRef<number | null>(null);
  const timerRef = useRef<number | null>(null);
  const recognitionRef = useRef<SpeechRecognitionInstance | null>(null);
  const liveTranscriptRef = useRef("");
  const cancelledRef = useRef(false);

  useEffect(() => {
    onTranscribedRef.current = onTranscribed;
  }, [onTranscribed]);

  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  const updateStatus = useCallback((next: VoiceInputStatus) => {
    statusRef.current = next;
    setStatus(next);
  }, []);

  const stopStreamTracks = useCallback(() => {
    const stream = streamRef.current;
    if (stream) {
      for (const track of stream.getTracks()) {
        try {
          track.stop();
        } catch {
          // ignore
        }
      }
      streamRef.current = null;
    }
  }, []);

  const cleanupAudioPipeline = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearInterval(timerRef.current);
      timerRef.current = null;
    }
    if (rafRef.current !== null) {
      window.cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    analyserRef.current = null;
    if (audioContextRef.current) {
      const ctx = audioContextRef.current;
      audioContextRef.current = null;
      void ctx.close().catch(() => {
        // ignore close errors
      });
    }
    setLevels(IDLE_LEVELS);
  }, []);

  const stopRecognition = useCallback((abortMode: boolean) => {
    const rec = recognitionRef.current;
    if (!rec) return;
    recognitionRef.current = null;
    rec.onresult = null;
    rec.onerror = null;
    rec.onend = null;
    try {
      if (abortMode) {
        rec.abort();
      } else {
        rec.stop();
      }
    } catch {
      // ignore recognition stop errors
    }
  }, []);

  const clearError = useCallback(() => {
    setError(null);
  }, []);

  const cancelRecording = useCallback(() => {
    cancelledRef.current = true;
    stopRecognition(true);
    cleanupAudioPipeline();

    const recorder = mediaRecorderRef.current;
    mediaRecorderRef.current = null;
    if (recorder && recorder.state !== "inactive") {
      try {
        recorder.ondataavailable = null;
        recorder.onstop = null;
        recorder.stop();
      } catch {
        // ignore
      }
    }

    stopStreamTracks();
    chunksRef.current = [];
    liveTranscriptRef.current = "";
    setLiveTranscript("");
    setElapsedSeconds(0);
    updateStatus("idle");
  }, [cleanupAudioPipeline, stopRecognition, stopStreamTracks, updateStatus]);

  const startRecording = useCallback(async () => {
    if (statusRef.current !== "idle") return;

    setError(null);
    liveTranscriptRef.current = "";
    setLiveTranscript("");
    setElapsedSeconds(0);
    setLevels(IDLE_LEVELS);
    chunksRef.current = [];
    cancelledRef.current = false;

    if (
      typeof navigator === "undefined" ||
      !navigator.mediaDevices ||
      typeof navigator.mediaDevices.getUserMedia !== "function"
    ) {
      setError(
        "Permissão de microfone negada ou navegador sem suporte a captura de áudio."
      );
      return;
    }

    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      setError(getMicErrorMessage(err));
      return;
    }

    if (cancelledRef.current) {
      for (const track of stream.getTracks()) {
        track.stop();
      }
      return;
    }

    streamRef.current = stream;

    try {
      const mimeType = pickSupportedAudioMimeType();
      const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType })
        : new MediaRecorder(stream);

      recorder.ondataavailable = (event: BlobEvent) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
        }
      };

      mediaRecorderRef.current = recorder;
      recorder.start(250);
    } catch {
      stopStreamTracks();
      setError("Não foi possível iniciar o gravador de áudio neste navegador.");
      return;
    }

    // Analisador de onda sonora via Web Audio API
    try {
      const win = window as WindowWithSpeech;
      const AudioCtx = window.AudioContext || win.webkitAudioContext;
      if (AudioCtx) {
        const ctx = new AudioCtx();
        const source = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 64;
        analyser.smoothingTimeConstant = 0.72;
        source.connect(analyser);

        audioContextRef.current = ctx;
        analyserRef.current = analyser;

        const bins = new Uint8Array(analyser.frequencyBinCount);
        const sampleLevels = () => {
          const activeAnalyser = analyserRef.current;
          if (!activeAnalyser || statusRef.current !== "recording") return;

          activeAnalyser.getByteFrequencyData(bins);
          const barCount = 7;
          const usableBins = Math.min(bins.length, 28);
          const step = Math.max(1, Math.floor(usableBins / barCount));
          const nextLevels: number[] = [];

          for (let i = 0; i < barCount; i += 1) {
            let sum = 0;
            const start = i * step;
            const end = Math.min(bins.length, start + step);
            for (let j = start; j < end; j += 1) {
              sum += bins[j];
            }
            const avg = end > start ? sum / (end - start) : 0;
            const normalized = Math.min(1, Math.max(0.15, 0.15 + (avg / 255) * 0.85));
            nextLevels.push(Number(normalized.toFixed(2)));
          }

          setLevels(nextLevels);
          rafRef.current = window.requestAnimationFrame(sampleLevels);
        };

        rafRef.current = window.requestAnimationFrame(sampleLevels);
      }
    } catch {
      // Visualizador é opcional; gravação continua normalmente
    }

    // Cronômetro de segundos
    timerRef.current = window.setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    // Prévia ao vivo via Web Speech API (quando disponível)
    try {
      const win = window as WindowWithSpeech;
      const SpeechCtor = win.SpeechRecognition || win.webkitSpeechRecognition;
      if (SpeechCtor) {
        const recognition = new SpeechCtor();
        recognition.lang = languageRef.current || "pt-BR";
        recognition.continuous = true;
        recognition.interimResults = true;

        recognition.onresult = (event: SpeechRecognitionEventLike) => {
          let finalStr = "";
          let interimStr = "";
          for (let i = 0; i < event.results.length; i += 1) {
            const result = event.results[i];
            const text = result[0]?.transcript ?? "";
            if (result.isFinal) {
              finalStr += ` ${text}`;
            } else {
              interimStr += ` ${text}`;
            }
          }
          const combined = `${finalStr} ${interimStr}`
            .replace(/\s+/g, " ")
            .trim();
          liveTranscriptRef.current = combined;
          setLiveTranscript(combined);
        };

        recognition.onerror = () => {
          // Fallback automático para transcrição via backend ao encerrar
        };

        recognitionRef.current = recognition;
        recognition.start();
      }
    } catch {
      // Navegador sem suporte ativo ao Web Speech; fallback no backend
    }

    updateStatus("recording");
  }, [stopStreamTracks, updateStatus]);

  const stopRecording = useCallback(
    async (options?: { autoSend?: boolean }) => {
      const autoSend = Boolean(options?.autoSend);
      if (statusRef.current !== "recording") return;

      stopRecognition(false);
      cleanupAudioPipeline();

      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;

      const audioBlob = await new Promise<Blob>((resolve) => {
        if (!recorder || recorder.state === "inactive") {
          stopStreamTracks();
          resolve(
            new Blob(chunksRef.current, {
              type: recorder?.mimeType || "audio/webm",
            })
          );
          return;
        }

        const handleStop = () => {
          const mime = recorder.mimeType || "audio/webm";
          const blob = new Blob(chunksRef.current, { type: mime });
          stopStreamTracks();
          resolve(blob);
        };

        recorder.onstop = handleStop;
        try {
          recorder.stop();
        } catch {
          handleStop();
        }
      });

      if (cancelledRef.current) {
        chunksRef.current = [];
        liveTranscriptRef.current = "";
        setLiveTranscript("");
        setElapsedSeconds(0);
        updateStatus("idle");
        return;
      }

      const liveText = liveTranscriptRef.current.trim();
      chunksRef.current = [];

      if (liveText.length > 0) {
        liveTranscriptRef.current = "";
        setLiveTranscript("");
        setElapsedSeconds(0);
        updateStatus("idle");
        onTranscribedRef.current(liveText, autoSend);
        return;
      }

      if (audioBlob.size === 0) {
        setElapsedSeconds(0);
        updateStatus("idle");
        setError("Nenhuma fala detectada no áudio.");
        return;
      }

      updateStatus("transcribing");
      try {
        const mime = audioBlob.type || "audio/webm";
        const filename = resolveAudioFilename(mime);
        const res = await transcribeAudio(
          audioBlob,
          filename,
          languageRef.current || "pt-BR"
        );
        if (cancelledRef.current) return;

        const transcribedText = res.text?.trim() || "";
        if (transcribedText.length > 0) {
          onTranscribedRef.current(transcribedText, autoSend);
        } else {
          setError("Nenhuma fala detectada no áudio.");
        }
      } catch (err) {
        if (!cancelledRef.current) {
          setError(
            err instanceof Error
              ? err.message
              : "Não foi possível transcrever o áudio gravado."
          );
        }
      } finally {
        stopStreamTracks();
        liveTranscriptRef.current = "";
        setLiveTranscript("");
        setElapsedSeconds(0);
        updateStatus("idle");
      }
    },
    [cleanupAudioPipeline, stopRecognition, stopStreamTracks, updateStatus]
  );

  // Limpeza garantida ao desmontar para nunca vazar microfone aberto
  useEffect(() => {
    return () => {
      cancelledRef.current = true;
      stopRecognition(true);
      cleanupAudioPipeline();
      const recorder = mediaRecorderRef.current;
      mediaRecorderRef.current = null;
      if (recorder && recorder.state !== "inactive") {
        try {
          recorder.ondataavailable = null;
          recorder.onstop = null;
          recorder.stop();
        } catch {
          // ignore
        }
      }
      stopStreamTracks();
    };
  }, [cleanupAudioPipeline, stopRecognition, stopStreamTracks]);

  return {
    status,
    elapsedSeconds,
    levels,
    liveTranscript,
    error,
    clearError,
    startRecording,
    stopRecording,
    cancelRecording,
  };
}

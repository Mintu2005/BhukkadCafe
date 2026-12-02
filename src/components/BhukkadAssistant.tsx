import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  Check,
  LoaderCircle,
  Mic,
  Plus,
  Send,
  Trash2,
  User,
  Volume2,
  X,
} from 'lucide-react';
import { Capacitor, type PluginListenerHandle } from '@capacitor/core';
import { SpeechRecognition } from '@capacitor-community/speech-recognition';
import { QueueStrategy, TextToSpeech } from '@capacitor-community/text-to-speech';
import { useCart } from '@/lib/cart-context';
import { getOptimizedImageUrl } from '@/lib/image-utils';
import { supabase } from '@/lib/supabase';
import type { Category, MenuItem } from '@/lib/types';
import vineetAvatar from '../../images/ai.jpeg';

interface MenuResultGroup {
  category: Category | null;
  items: MenuItem[];
}

interface AssistantMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  menuResults?: MenuResultGroup[];
}

interface AssistantResponse {
  reply: string;
  menuResults?: MenuResultGroup[];
}

type VoiceState =
  | 'idle'
  | 'connecting'
  | 'listening'
  | 'user-speaking'
  | 'processing'
  | 'assistant-speaking'
  | 'reconnecting'
  | 'ended'
  | 'error';
type VoiceLanguage = 'en-IN' | 'hi-IN';

interface SendMessageOptions {
  voiceMode?: boolean;
  signal?: AbortSignal;
  onReplyChunk?: (chunk: string) => void;
  onReader?: (reader: ReadableStreamDefaultReader<Uint8Array> | null) => void;
  onMenuResults?: (menuResults: MenuResultGroup[]) => void;
}

interface AvailableSpeechVoice {
  default: boolean;
  lang: string;
  localService: boolean;
  name: string;
  voiceURI: string;
}

interface ScreenWakeLockHandle extends EventTarget {
  released: boolean;
  release: () => Promise<void>;
}

interface ScreenWakeLockApi {
  request: (type: 'screen') => Promise<ScreenWakeLockHandle>;
}

interface BrowserRecognitionAlternative {
  transcript: string;
}

interface BrowserRecognitionResult extends ArrayLike<BrowserRecognitionAlternative> {
  isFinal: boolean;
}

interface BrowserRecognitionEvent extends Event {
  results: ArrayLike<BrowserRecognitionResult>;
}

interface BrowserRecognitionErrorEvent extends Event {
  error: string;
}

interface BrowserRecognition extends EventTarget {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: BrowserRecognitionEvent) => void) | null;
  onerror: ((event: BrowserRecognitionErrorEvent) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
  abort: () => void;
}

interface BrowserRecognitionWindow extends Window {
  SpeechRecognition?: new () => BrowserRecognition;
  webkitSpeechRecognition?: new () => BrowserRecognition;
}

function cleanSpokenText(text: string) {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/https?:\/\/\S+/gi, ' ')
    .replace(/^\s{0,3}#{1,6}\s/gm, '')
    .replace(/[*_~`>|]/g, '')
    .replace(/[\p{Extended_Pictographic}\uFE0F]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function takeSpeechChunks(text: string, flush = false) {
  const chunks: string[] = [];
  let remaining = text;
  const sentenceBoundary = /[.!?।](?:["'”’)]*)\s+/u;

  while (true) {
    const boundary = sentenceBoundary.exec(remaining);
    if (!boundary) break;
    const end = boundary.index + boundary[0].length;
    const chunk = cleanSpokenText(remaining.slice(0, end));
    if (chunk) chunks.push(chunk);
    remaining = remaining.slice(end);
    sentenceBoundary.lastIndex = 0;
  }

  if (flush) {
    const chunk = cleanSpokenText(remaining);
    if (chunk) chunks.push(chunk);
    return { chunks, remaining: '' };
  }

  if (remaining.length > 170) {
    const splitAt = remaining.lastIndexOf(' ', 170);
    if (splitAt > 100) {
      const chunk = cleanSpokenText(remaining.slice(0, splitAt));
      if (chunk) chunks.push(chunk);
      remaining = remaining.slice(splitAt + 1);
    }
  }

  return { chunks, remaining };
}

async function readSseReply(
  response: Response,
  options: Pick<SendMessageOptions, 'signal' | 'onReplyChunk' | 'onReader'>
): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('The voice response did not include a readable stream.');
  options.onReader?.(reader);

  const decoder = new TextDecoder();
  let buffer = '';
  let reply = '';
  let streamFinished = false;

  const readEvent = (event: string) => {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trimStart())
      .join('\n');
    if (!data) return;
    if (data === '[DONE]') {
      streamFinished = true;
      return;
    }

    const parsed: unknown = JSON.parse(data);
    if (typeof parsed !== 'object' || parsed === null) return;
    if ('error' in parsed) throw new Error('The voice response stream returned an error.');
    if (!('choices' in parsed) || !Array.isArray(parsed.choices)) return;
    const choice: unknown = parsed.choices[0];
    if (typeof choice !== 'object' || choice === null || !('delta' in choice)) return;
    const delta = choice.delta;
    if (typeof delta !== 'object' || delta === null || !('content' in delta)) return;
    const content = delta.content;
    if (typeof content !== 'string' || !content) return;
    reply += content;
    options.onReplyChunk?.(content);
  };

  const handleAbort = () => {
    void reader.cancel();
  };
  options.signal?.addEventListener('abort', handleAbort, { once: true });

  try {
    if (options.signal?.aborted) throw new DOMException('The voice response was interrupted.', 'AbortError');
    while (!streamFinished) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const events = buffer.split(/\r?\n\r?\n/);
      buffer = events.pop() ?? '';
      for (const event of events) readEvent(event);
    }
    buffer += decoder.decode();
    if (buffer.trim() && !streamFinished) readEvent(buffer);
    if (options.signal?.aborted) throw new DOMException('The voice response was interrupted.', 'AbortError');
    return reply.trim();
  } finally {
    options.signal?.removeEventListener('abort', handleAbort);
    options.onReader?.(null);
    reader.releaseLock();
  }
}

const suggestedQuestions = [
  'What do you have on your menu?',
  'Show me everything under ₹150',
  'Bhai kuch spicy suggest karo',
  'Mujhe vegetarian options batao',
];

function VineetAvatar({ className, alt = '' }: { className: string; alt?: string }) {
  return <img src={vineetAvatar} alt={alt} className={className} />;
}

interface BhukkadAssistantProps {
  onOpenChange: (open: boolean) => void;
}

function messageId() {
  return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

async function getAssistantFailureMessage(error: unknown): Promise<string> {
  const context =
    typeof error === 'object' && error !== null && 'context' in error ? error.context : null;
  const diagnostics: Record<string, string | number> = {
    errorName: error instanceof Error ? error.name : 'UnknownError',
  };
  let code = '';
  let upstreamType = '';
  let upstreamStatus: number | undefined;

  if (context instanceof Response) {
    diagnostics.status = context.status;
    const body: unknown = await context.clone().json().catch(() => null);
    if (typeof body === 'object' && body !== null) {
      const details = body as Record<string, unknown>;
      for (const field of ['code', 'upstreamType', 'requestId'] as const) {
        const value = details[field];
        if (typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value)) {
          diagnostics[field] = value;
          if (field === 'code') code = value;
          if (field === 'upstreamType') upstreamType = value;
        }
      }
      if (typeof details.upstreamStatus === 'number') {
        diagnostics.upstreamStatus = details.upstreamStatus;
        upstreamStatus = details.upstreamStatus;
      }
    }
  }

  console.error('Vineet assistant request failed', diagnostics);

  if (context instanceof Response && context.status === 413) {
    return 'This request had too much chat or menu context. Please shorten your message or start a new conversation.';
  }
  if (code === 'credit_balance_exhausted' || upstreamType === 'insufficient_quota') {
    return "Vineet is temporarily unavailable because the cafe's AI service needs more credits. You can still browse the menu; please try again later.";
  }
  if (
    code === 'rate_limit_exceeded' ||
    (context instanceof Response && context.status === 429) ||
    upstreamStatus === 429
  ) {
    return 'Vineet is receiving too many requests right now. Please try again in a moment.';
  }
  if (code === 'invalid_api_key' || (context instanceof Response && context.status === 401)) {
    return 'Vineet is temporarily unavailable because its service configuration needs attention. Please try again later.';
  }
  if (context instanceof Response && context.status === 503) {
    return 'Vineet is not fully configured yet. Please try again later.';
  }
  if (error instanceof Error && error.name === 'FunctionsFetchError') {
    return 'I could not reach Vineet just now. Please check your connection and try again.';
  }
  return 'Vineet could not complete that request. Please try again shortly.';
}

function MenuResults({
  groups,
  onAdd,
  getQuantity,
}: {
  groups: MenuResultGroup[];
  onAdd: (item: MenuItem) => void;
  getQuantity: (itemId: string) => number;
}) {
  return (
    <div className="mt-3 space-y-4">
      {groups.map((group) => (
        <section key={group.category?.id ?? 'uncategorized'}>
          <h4 className="mb-2 border-b border-charcoal-700 pb-1.5 font-heading text-xs font-bold uppercase tracking-wider text-cream-400">
            {group.category?.name ?? 'More items'}
          </h4>
          <div className="space-y-2">
            {group.items.map((item) => {
              const quantity = getQuantity(item.id);
              return (
                <article
                  key={item.id}
                  className="flex items-center gap-2.5 rounded-xl border border-charcoal-700/70 bg-charcoal-900/70 p-2"
                >
                  {item.image_url && (
                    <img
                      src={getOptimizedImageUrl(item.image_url, 120)}
                      alt=""
                      loading="lazy"
                      className="h-12 w-12 shrink-0 rounded-lg object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-heading text-xs font-semibold leading-snug text-cream-50">
                      {item.name}
                    </p>
                    {!item.is_available && (
                      <p className="mt-0.5 text-[10px] font-semibold text-rust-300">Currently unavailable</p>
                    )}
                    {item.description && (
                      <p className="mt-0.5 line-clamp-2 text-[10px] leading-snug text-charcoal-300">
                        {item.description}
                      </p>
                    )}
                    <p className="mt-1 text-xs font-bold text-cream-400">
                      ₹{item.price}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => onAdd(item)}
                    disabled={!item.is_available}
                    aria-label={quantity > 0 ? `${item.name} added to cart` : `Add ${item.name} to cart`}
                    title={quantity > 0 ? 'Add one more' : 'Add to cart'}
                    className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cream-400 text-charcoal-900 transition-colors hover:bg-cream-300 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    {!item.is_available ? <X size={15} /> : quantity > 0 ? <Check size={15} /> : <Plus size={16} />}
                  </button>
                </article>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

export default function BhukkadAssistant({ onOpenChange }: BhukkadAssistantProps) {
  const { addToCart, getQuantity } = useCart();
  const [isOpen, setIsOpen] = useState(false);
  const [isVoiceModeOpen, setIsVoiceModeOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [voiceState, setVoiceState] = useState<VoiceState>('idle');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceSpeaker, setVoiceSpeaker] = useState<'user' | 'assistant'>('user');
  const [voiceMenuResults, setVoiceMenuResults] = useState<MenuResultGroup[]>([]);
  const [voiceError, setVoiceError] = useState('');
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguage>('en-IN');
  const messageListRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const messagesRef = useRef(messages);
  const isLoadingRef = useRef(false);
  const voiceModeActiveRef = useRef(false);
  const voiceStateRef = useRef<VoiceState>('idle');
  const voiceLanguageRef = useRef<VoiceLanguage>('en-IN');
  const browserRecognitionRef = useRef<BrowserRecognition | null>(null);
  const browserSpeechCompletionsRef = useRef(new Set<() => void>());
  const nativeListeningRef = useRef(false);
  const nativeVoiceReadyRef = useRef(false);
  const nativeListenersRef = useRef<PluginListenerHandle[]>([]);
  const voiceTranscriptRef = useRef('');
  const processingVoiceRef = useRef(false);
  const queuedVoiceMessageRef = useRef('');
  const voiceTurnIdRef = useRef(0);
  const responseAbortControllerRef = useRef<AbortController | null>(null);
  const recognitionRestartTimerRef = useRef<number | null>(null);
  const nativeFinalizeTimerRef = useRef<number | null>(null);
  const nativeWatchdogTimerRef = useRef<number | null>(null);
  const recognitionRestartAttemptsRef = useRef(0);
  const speechStreamReaderRef = useRef<ReadableStreamDefaultReader<Uint8Array> | null>(null);
  const audioStreamRef = useRef<MediaStream | null>(null);
  const audioContextRef = useRef<AudioContext | null>(null);
  const audioSourceRef = useRef<MediaStreamAudioSourceNode | null>(null);
  const audioAnalyserRef = useRef<AnalyserNode | null>(null);
  const bargeInFrameRef = useRef<number | null>(null);
  const screenWakeLockRef = useRef<ScreenWakeLockHandle | null>(null);
  const assistantSpokenTextRef = useRef('');
  const echoGuardUntilRef = useRef(0);
  const bargeInAvailableRef = useRef(false);
  const selectedNativeVoicesRef = useRef<Partial<Record<VoiceLanguage, number>>>({});
  const orbRef = useRef<HTMLDivElement>(null);

  const updateVoiceState = (state: VoiceState) => {
    voiceStateRef.current = state;
    setVoiceState(state);
  };

  const setChatLoading = (loading: boolean) => {
    isLoadingRef.current = loading;
    setIsLoading(loading);
  };

  const updateMessages = (update: (current: AssistantMessage[]) => AssistantMessage[]) => {
    const next = update(messagesRef.current);
    messagesRef.current = next;
    setMessages(next);
  };

  const setVoiceTranscriptText = (transcript: string, speaker: 'user' | 'assistant') => {
    voiceTranscriptRef.current = transcript;
    setVoiceTranscript(transcript);
    setVoiceSpeaker(speaker);
  };

  useEffect(() => {
    messagesRef.current = messages;
  }, [messages]);

  useEffect(() => {
    messageListRef.current?.scrollTo({
      top: messageListRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [messages, isLoading, isOpen]);

  useEffect(() => {
    onOpenChange(isOpen);
  }, [isOpen, onOpenChange]);

  useEffect(() => {
    if (!isOpen) return;

    const rootStyle = document.documentElement.style;
    const previousHeight = rootStyle.getPropertyValue('--bhukkad-ai-viewport-height');
    const previousTop = rootStyle.getPropertyValue('--bhukkad-ai-viewport-top');
    const previousRootOverflow = rootStyle.overflow;
    const previousOverflow = document.body.style.overflow;
    const viewport = window.visualViewport;
    const updateViewport = () => {
      rootStyle.setProperty(
        '--bhukkad-ai-viewport-height',
        `${viewport?.height ?? window.innerHeight}px`
      );
      rootStyle.setProperty('--bhukkad-ai-viewport-top', `${viewport?.offsetTop ?? 0}px`);
    };

    rootStyle.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    updateViewport();
    window.addEventListener('resize', updateViewport);
    viewport?.addEventListener('resize', updateViewport);
    viewport?.addEventListener('scroll', updateViewport);

    return () => {
      window.removeEventListener('resize', updateViewport);
      viewport?.removeEventListener('resize', updateViewport);
      viewport?.removeEventListener('scroll', updateViewport);
      rootStyle.overflow = previousRootOverflow;
      document.body.style.overflow = previousOverflow;
      if (previousHeight) {
        rootStyle.setProperty('--bhukkad-ai-viewport-height', previousHeight);
      } else {
        rootStyle.removeProperty('--bhukkad-ai-viewport-height');
      }
      if (previousTop) {
        rootStyle.setProperty('--bhukkad-ai-viewport-top', previousTop);
      } else {
        rootStyle.removeProperty('--bhukkad-ai-viewport-top');
      }
    };
  }, [isOpen]);

  useEffect(() => {
    if (isOpen && window.matchMedia('(min-width: 768px)').matches) {
      inputRef.current?.focus({ preventScroll: true });
    }
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen) return;

    const viewport = window.visualViewport;
    const scrollToLatest = () => {
      const messageList = messageListRef.current;
      messageList?.scrollTo({ top: messageList.scrollHeight, behavior: 'smooth' });
    };

    viewport?.addEventListener('resize', scrollToLatest);
    return () => viewport?.removeEventListener('resize', scrollToLatest);
  }, [isOpen]);

  const sendMessage = async (
    text: string,
    options: SendMessageOptions = {}
  ): Promise<string | null> => {
    const content = text.trim();
    if (!content || isLoadingRef.current) return null;

    const userMessage: AssistantMessage = {
      id: messageId(),
      role: 'user',
      content,
    };
    const nextMessages = [...messagesRef.current, userMessage];
    updateMessages(() => nextMessages);
    setDraft('');
    setChatLoading(true);

    try {
      const { data, error } = await supabase.functions.invoke('bhukkad-ai', {
        body: {
          messages: nextMessages.map(({ role, content: messageContent }) => ({
            role,
            content: messageContent,
          })),
          ...(options.voiceMode ? { voiceMode: true, stream: true } : {}),
        },
      });

      if (error) throw error;
      if (options.signal?.aborted) throw new DOMException('The voice response was interrupted.', 'AbortError');

      let response: AssistantResponse;
      if (data instanceof Response) {
        const reply = await readSseReply(data, {
          signal: options.signal,
          onReplyChunk: options.onReplyChunk,
          onReader: options.onReader,
        });
        if (!reply) throw new Error('The assistant returned an empty response.');
        response = { reply };
      } else {
        const responseData: unknown = data;
        if (
          typeof responseData !== 'object' ||
          responseData === null ||
          !('reply' in responseData) ||
          typeof responseData.reply !== 'string' ||
          !responseData.reply.trim()
        ) {
          throw new Error('The assistant returned an empty response.');
        }
        response = responseData as AssistantResponse;
      }
      if (options.signal?.aborted) throw new DOMException('The voice response was interrupted.', 'AbortError');

      updateMessages((current) => [
        ...current,
        {
          id: messageId(),
          role: 'assistant',
          content: response.reply,
          menuResults: response.menuResults,
        },
      ]);
      options.onMenuResults?.(response.menuResults ?? []);
      return response.reply;
    } catch (error) {
      if (options.signal?.aborted || (error instanceof DOMException && error.name === 'AbortError')) {
        updateMessages((current) => current.filter((message) => message.id !== userMessage.id));
        return null;
      }
      const failureMessage = await getAssistantFailureMessage(error);
      updateMessages((current) => [
        ...current,
        {
          id: messageId(),
          role: 'assistant',
          content: failureMessage,
        },
      ]);
      return failureMessage;
    } finally {
      setChatLoading(false);
    }
  };

  const getVoiceErrorMessage = (error: unknown) => {
    const code = typeof error === 'string'
      ? error.toLowerCase()
      : error instanceof Error
        ? error.message.toLowerCase()
        : '';

    if (
      code.includes('permission') ||
      code.includes('not-allowed') ||
      code.includes('service-not-allowed') ||
      code.includes('audio-capture')
    ) {
      return 'Microphone access is blocked. Allow microphone access in your device or browser settings, then try again.';
    }
    if (
      code.includes('voice_recognition_unavailable') ||
      code.includes('not supported') ||
      code.includes('not available') ||
      code.includes('not found')
    ) {
      return 'Voice input is not available on this device. You can continue chatting by text.';
    }
    if (code.includes('no-speech') || code.includes('no speech')) {
      return 'I didn’t catch that. I’ll keep listening; speak whenever you’re ready.';
    }
    return 'Voice recognition paused unexpectedly. Reconnecting now.';
  };

  const isFatalVoiceError = (error: unknown) => {
    const code = typeof error === 'string'
      ? error.toLowerCase()
      : error instanceof Error
        ? error.message.toLowerCase()
        : '';
    return (
      code.includes('permission') ||
      code.includes('not-allowed') ||
      code.includes('service-not-allowed') ||
      code.includes('audio-capture') ||
      code.includes('audio recording error') ||
      code.includes('not supported') ||
      code.includes('not available') ||
      code.includes('not found')
    );
  };

  const clearVoiceTimers = () => {
    if (recognitionRestartTimerRef.current !== null) {
      window.clearTimeout(recognitionRestartTimerRef.current);
      recognitionRestartTimerRef.current = null;
    }
    if (nativeFinalizeTimerRef.current !== null) {
      window.clearTimeout(nativeFinalizeTimerRef.current);
      nativeFinalizeTimerRef.current = null;
    }
    if (nativeWatchdogTimerRef.current !== null) {
      window.clearInterval(nativeWatchdogTimerRef.current);
      nativeWatchdogTimerRef.current = null;
    }
  };

  const removeNativeListeners = async () => {
    const listeners = nativeListenersRef.current;
    nativeListenersRef.current = [];
    await Promise.all(listeners.map((listener) => listener.remove()));
  };

  const stopBargeInMonitor = async () => {
    if (bargeInFrameRef.current !== null) {
      window.cancelAnimationFrame(bargeInFrameRef.current);
      bargeInFrameRef.current = null;
    }
    audioSourceRef.current?.disconnect();
    audioSourceRef.current = null;
    audioAnalyserRef.current?.disconnect();
    audioAnalyserRef.current = null;
    audioStreamRef.current?.getTracks().forEach((track) => track.stop());
    audioStreamRef.current = null;
    orbRef.current?.style.setProperty('--voice-scale', '1');
  };

  const releaseScreenWakeLock = async () => {
    const wakeLock = screenWakeLockRef.current;
    screenWakeLockRef.current = null;
    if (!wakeLock || wakeLock.released) return;
    try {
      await wakeLock.release();
    } catch {
      console.warn('Vineet screen wake lock could not be released');
    }
  };

  const requestScreenWakeLock = async () => {
    const wakeLockApi = (navigator as Navigator & { wakeLock?: ScreenWakeLockApi }).wakeLock;
    if (!wakeLockApi || screenWakeLockRef.current) return;
    try {
      screenWakeLockRef.current = await wakeLockApi.request('screen');
    } catch {
      console.info('Screen wake lock is unavailable; the device may sleep during a voice session.');
    }
  };

  const stopAudioContext = async () => {
    const context = audioContextRef.current;
    audioContextRef.current = null;
    if (context && context.state !== 'closed') {
      try {
        await context.close();
      } catch {
        console.warn('Vineet audio monitor could not be closed cleanly');
      }
    }
  };

  const stopSpeechPlayback = async () => {
    if (Capacitor.isNativePlatform()) {
      await TextToSpeech.stop();
    } else {
      window.speechSynthesis?.cancel();
      for (const complete of [...browserSpeechCompletionsRef.current]) complete();
    }
  };

  const selectNativeTtsVoices = async () => {
    try {
      const { voices } = await TextToSpeech.getSupportedVoices();
      for (const language of ['en-IN', 'hi-IN'] as const) {
        const locale = language.toLowerCase();
        const languageCode = locale.slice(0, 2);
        const matching = voices
          .map((voice, index) => ({ voice: voice as AvailableSpeechVoice, index }))
          .filter(({ voice }) => voice.lang.toLowerCase().startsWith(languageCode));
        const preferred =
          matching.find(({ voice }) => /(?:^|[-_ ])male(?:$|[-_ ])/i.test(`${voice.name} ${voice.voiceURI}`)) ??
          matching.find(({ voice }) => voice.lang.toLowerCase() === locale && !voice.localService) ??
          matching.find(({ voice }) => voice.lang.toLowerCase() === locale) ??
          matching[0];
        if (preferred) selectedNativeVoicesRef.current[language] = preferred.index;
      }
    } catch (error) {
      console.info('Vineet will use the default device voice.', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
    }
  };

  const getSpeechLanguage = (text: string): VoiceLanguage =>
    /[\u0900-\u097f]/.test(text) ? 'hi-IN' : 'en-IN';

  const speakChunk = async (text: string) => {
    const language = getSpeechLanguage(text);

    if (Capacitor.isNativePlatform()) {
      const voiceIndex = selectedNativeVoicesRef.current[language];
      await TextToSpeech.speak({
        text,
        lang: language,
        rate: 0.96,
        pitch: 0.92,
        volume: 1,
        ...(voiceIndex === undefined ? {} : { voice: voiceIndex }),
        queueStrategy: QueueStrategy.Add,
      });
      return;
    }

    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      throw new Error('Voice playback is not supported in this browser.');
    }

    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;
    const browserVoices = window.speechSynthesis.getVoices();
    const matchingVoices = browserVoices.filter((voice) =>
      voice.lang.toLowerCase().startsWith(language.slice(0, 2))
    );
    utterance.voice =
      matchingVoices.find((voice) => /(?:^|[-_ ])male(?:$|[-_ ])/i.test(`${voice.name} ${voice.voiceURI}`)) ??
      matchingVoices.find((voice) => voice.lang.toLowerCase() === language.toLowerCase()) ??
      matchingVoices[0] ??
      null;
    utterance.rate = 0.96;
    utterance.pitch = 0.92;

    await new Promise<void>((resolve, reject) => {
      let completed = false;
      const finish = () => {
        if (completed) return;
        completed = true;
        browserSpeechCompletionsRef.current.delete(cancel);
        resolve();
      };
      const cancel = () => finish();
      browserSpeechCompletionsRef.current.add(cancel);
      utterance.onend = finish;
      utterance.onerror = (event) => {
        if (completed) return;
        completed = true;
        browserSpeechCompletionsRef.current.delete(cancel);
        reject(new Error(event.error || 'Speech playback failed.'));
      };
      window.speechSynthesis.speak(utterance);
    });
  };

  const isLikelySpeechEcho = (transcript: string) => {
    if (Date.now() > echoGuardUntilRef.current) return false;
    const words = transcript.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
    if (words.length < 5) return false;
    const spokenWords = new Set(assistantSpokenTextRef.current.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    const overlap = words.filter((word) => spokenWords.has(word)).length / words.length;
    return overlap >= 0.78;
  };

  const scheduleRecognitionRestart = (delay = 350) => {
    if (!voiceModeActiveRef.current || voiceStateRef.current === 'error') return;
    if (recognitionRestartTimerRef.current !== null) {
      window.clearTimeout(recognitionRestartTimerRef.current);
    }
    updateVoiceState('reconnecting');
    const backoff = Math.min(delay + recognitionRestartAttemptsRef.current * 250, 2200);
    recognitionRestartAttemptsRef.current += 1;
    recognitionRestartTimerRef.current = window.setTimeout(() => {
      recognitionRestartTimerRef.current = null;
      if (voiceModeActiveRef.current) void beginListeningCycle();
    }, backoff);
  };

  const finalizeNativeUtterance = () => {
    if (nativeFinalizeTimerRef.current !== null) {
      window.clearTimeout(nativeFinalizeTimerRef.current);
      nativeFinalizeTimerRef.current = null;
    }
    nativeListeningRef.current = false;
    void removeNativeListeners().catch(() => {
      console.warn('Vineet voice listener cleanup failed');
    });
    if (!voiceModeActiveRef.current || processingVoiceRef.current) return;

    const transcript = voiceTranscriptRef.current.trim();
    if (transcript && !isLikelySpeechEcho(transcript)) {
      recognitionRestartAttemptsRef.current = 0;
      void processVoiceMessage(transcript);
    } else {
      scheduleRecognitionRestart();
    }
  };

  const scheduleNativeFinalization = () => {
    if (nativeFinalizeTimerRef.current !== null) {
      window.clearTimeout(nativeFinalizeTimerRef.current);
    }
    nativeListeningRef.current = false;
    nativeFinalizeTimerRef.current = window.setTimeout(finalizeNativeUtterance, 450);
  };

  const startBargeInMonitor = async (turnId: number) => {
    if (!bargeInAvailableRef.current || !navigator.mediaDevices?.getUserMedia) return;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
      });
      if (
        !voiceModeActiveRef.current ||
        turnId !== voiceTurnIdRef.current ||
        voiceStateRef.current !== 'assistant-speaking'
      ) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }

      const context = audioContextRef.current;
      if (!context || context.state === 'closed') {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      if (context.state === 'suspended') await context.resume();

      const source = context.createMediaStreamSource(stream);
      const analyser = context.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      audioStreamRef.current = stream;
      audioSourceRef.current = source;
      audioAnalyserRef.current = analyser;

      const samples = new Float32Array(analyser.fftSize);
      const monitorStartedAt = performance.now();
      let voicedFrames = 0;
      const monitor = () => {
        if (
          !voiceModeActiveRef.current ||
          turnId !== voiceTurnIdRef.current ||
          voiceStateRef.current !== 'assistant-speaking'
        ) {
          void stopBargeInMonitor();
          return;
        }

        analyser.getFloatTimeDomainData(samples);
        let energy = 0;
        for (const sample of samples) energy += sample * sample;
        const rms = Math.sqrt(energy / samples.length);
        orbRef.current?.style.setProperty('--voice-scale', String(1 + Math.min(0.08, rms * 1.6)));

        if (performance.now() - monitorStartedAt > 450 && rms > 0.055) voicedFrames += 1;
        else if (rms < 0.03) voicedFrames = 0;

        if (voicedFrames >= 8) {
          void interruptAssistant(turnId);
          return;
        }
        bargeInFrameRef.current = window.requestAnimationFrame(monitor);
      };
      bargeInFrameRef.current = window.requestAnimationFrame(monitor);
    } catch (error) {
      bargeInAvailableRef.current = false;
      console.info('Vineet barge-in monitoring is unavailable on this device.', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      await stopBargeInMonitor();
    }
  };

  const processVoiceMessage = async (text: string) => {
    const content = text.trim();
    if (!content || !voiceModeActiveRef.current) return;
    if (isLikelySpeechEcho(content)) {
      scheduleRecognitionRestart();
      return;
    }
    if (processingVoiceRef.current || isLoadingRef.current) {
      queuedVoiceMessageRef.current = content;
      return;
    }

    processingVoiceRef.current = true;
    setVoiceTranscriptText(content, 'user');
    setVoiceMenuResults([]);
    setVoiceError('');
    updateVoiceState('processing');
    assistantSpokenTextRef.current = '';
    const turnId = ++voiceTurnIdRef.current;
    const abortController = new AbortController();
    responseAbortControllerRef.current = abortController;
    let speechBuffer = '';
    let hasQueuedSpeech = false;
    let bargeInMonitorStarted = false;
    let playbackError: unknown = null;
    const playbackPromises: Promise<void>[] = [];

    const queueSpeech = (chunk: string) => {
      if (!chunk || !voiceModeActiveRef.current || turnId !== voiceTurnIdRef.current) return;
      hasQueuedSpeech = true;
      assistantSpokenTextRef.current = `${assistantSpokenTextRef.current} ${chunk}`.trim();
      updateVoiceState('assistant-speaking');
      if (!bargeInMonitorStarted) {
        bargeInMonitorStarted = true;
        void startBargeInMonitor(turnId);
      }
      playbackPromises.push(
        speakChunk(chunk).catch((error: unknown) => {
          if (voiceModeActiveRef.current && turnId === voiceTurnIdRef.current) playbackError = error;
          console.warn('Vineet speech playback failed', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
        })
      );
    };

    try {
      const reply = await sendMessage(content, {
        voiceMode: true,
        signal: abortController.signal,
        onReader: (reader) => {
          speechStreamReaderRef.current = reader;
        },
        onMenuResults: setVoiceMenuResults,
        onReplyChunk: (chunk) => {
          if (turnId !== voiceTurnIdRef.current || abortController.signal.aborted) return;
          speechBuffer += chunk;
          const extracted = takeSpeechChunks(speechBuffer);
          speechBuffer = extracted.remaining;
          extracted.chunks.forEach(queueSpeech);
        },
      });
      if (turnId !== voiceTurnIdRef.current || !voiceModeActiveRef.current) return;
      if (!reply) {
        scheduleRecognitionRestart();
        return;
      }

      setVoiceTranscriptText(reply, 'assistant');
      if (!hasQueuedSpeech) {
        takeSpeechChunks(reply, true).chunks.forEach(queueSpeech);
      } else {
        takeSpeechChunks(speechBuffer, true).chunks.forEach(queueSpeech);
      }
      await Promise.all(playbackPromises);
      if (turnId !== voiceTurnIdRef.current || !voiceModeActiveRef.current) return;
      await stopBargeInMonitor();

      if (playbackError) {
        setVoiceError('Vineet replied, but the installed system voice could not finish playback.');
      } else {
        setVoiceError('');
      }
      scheduleRecognitionRestart(250);
    } catch (error) {
      console.warn('Vineet voice turn failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      if (voiceModeActiveRef.current && turnId === voiceTurnIdRef.current) {
        setVoiceError('Vineet could not finish that voice turn. Reconnecting now.');
        scheduleRecognitionRestart();
      }
    } finally {
      if (turnId === voiceTurnIdRef.current) processingVoiceRef.current = false;
      if (responseAbortControllerRef.current === abortController) {
        responseAbortControllerRef.current = null;
      }
      const queuedMessage = queuedVoiceMessageRef.current;
      if (queuedMessage && voiceModeActiveRef.current && !processingVoiceRef.current) {
        queuedVoiceMessageRef.current = '';
        window.setTimeout(() => void processVoiceMessage(queuedMessage), 0);
      }
    }
  };

  const startBrowserRecognition = () => {
    const browserWindow = window as BrowserRecognitionWindow;
    const Recognition = browserWindow.SpeechRecognition ?? browserWindow.webkitSpeechRecognition;
    if (!Recognition) throw new Error('VOICE_RECOGNITION_UNAVAILABLE');

    const recognition = new Recognition();
    recognition.lang = voiceLanguageRef.current;
    recognition.continuous = true;
    recognition.interimResults = true;
    browserRecognitionRef.current = recognition;
    updateVoiceState('listening');
    let finalSubmitted = false;

    recognition.onresult = (event) => {
      let finalTranscript = '';
      let interimTranscript = '';
      for (let index = 0; index < event.results.length; index += 1) {
        const result = event.results[index];
        const resultText = result[0]?.transcript ?? '';
        if (result.isFinal) finalTranscript += resultText;
        else interimTranscript += resultText;
      }
      const currentTranscript = (finalTranscript || interimTranscript).trim();
      if (currentTranscript) {
        setVoiceTranscriptText(currentTranscript, 'user');
        updateVoiceState(finalTranscript.trim() ? 'processing' : 'user-speaking');
      }
      if (finalTranscript.trim() && !finalSubmitted) {
        finalSubmitted = true;
        recognition.stop();
        void processVoiceMessage(finalTranscript);
      }
    };

    recognition.onerror = (event) => {
      browserRecognitionRef.current = null;
      if (!voiceModeActiveRef.current || processingVoiceRef.current) return;
      if (isFatalVoiceError(event.error)) {
        failVoiceSession(getVoiceErrorMessage(event.error));
      } else {
        scheduleRecognitionRestart(event.error === 'no-speech' ? 250 : 700);
      }
    };

    recognition.onend = () => {
      browserRecognitionRef.current = null;
      if (!voiceModeActiveRef.current || processingVoiceRef.current) return;
      if (voiceStateRef.current === 'assistant-speaking' || voiceStateRef.current === 'processing') return;
      const transcript = voiceTranscriptRef.current.trim();
      if (transcript && !finalSubmitted && !isLikelySpeechEcho(transcript)) {
        finalSubmitted = true;
        void processVoiceMessage(transcript);
      } else {
        scheduleRecognitionRestart(300);
      }
    };

    recognition.start();
  };

  const beginListeningCycle = async () => {
    if (
      !voiceModeActiveRef.current ||
      processingVoiceRef.current ||
      nativeListeningRef.current ||
      browserRecognitionRef.current
    ) return;
    if (recognitionRestartTimerRef.current !== null) {
      window.clearTimeout(recognitionRestartTimerRef.current);
      recognitionRestartTimerRef.current = null;
    }
    setVoiceTranscriptText('', 'user');
    updateVoiceState(recognitionRestartAttemptsRef.current > 0 ? 'reconnecting' : 'connecting');

    try {
      if (!Capacitor.isNativePlatform()) {
        startBrowserRecognition();
        return;
      }

      if (!nativeVoiceReadyRef.current) {
        const { available } = await SpeechRecognition.available();
        if (!voiceModeActiveRef.current) return;
        if (!available) throw new Error('VOICE_RECOGNITION_UNAVAILABLE');
        let permissions = await SpeechRecognition.checkPermissions();
        if (permissions.speechRecognition !== 'granted') {
          permissions = await SpeechRecognition.requestPermissions();
        }
        if (!voiceModeActiveRef.current) return;
        if (permissions.speechRecognition !== 'granted') throw new Error('MIC_PERMISSION_DENIED');
        nativeVoiceReadyRef.current = true;
      }

      const partialResultsListener = await SpeechRecognition.addListener('partialResults', ({ matches }) => {
        const transcript = matches[0]?.trim();
        if (transcript && voiceModeActiveRef.current) {
          setVoiceTranscriptText(transcript, 'user');
          updateVoiceState('user-speaking');
          recognitionRestartAttemptsRef.current = 0;
        }
      });
      const listeningStateListener = await SpeechRecognition.addListener('listeningState', ({ status }) => {
        if (!voiceModeActiveRef.current) return;
        if (status === 'started') {
          updateVoiceState('user-speaking');
          recognitionRestartAttemptsRef.current = 0;
        } else {
          scheduleNativeFinalization();
        }
      });
      nativeListenersRef.current = [partialResultsListener, listeningStateListener];
      nativeListeningRef.current = true;
      updateVoiceState('listening');

      await SpeechRecognition.start({
        language: voiceLanguageRef.current,
        maxResults: 1,
        partialResults: true,
        popup: false,
      });
      if (voiceModeActiveRef.current && nativeListeningRef.current && voiceStateRef.current === 'connecting') {
        updateVoiceState('listening');
      }

      if (nativeWatchdogTimerRef.current === null) {
        nativeWatchdogTimerRef.current = window.setInterval(() => {
          if (
            !voiceModeActiveRef.current ||
            !nativeListeningRef.current ||
            (voiceStateRef.current !== 'listening' && voiceStateRef.current !== 'user-speaking')
          ) return;
          void SpeechRecognition.isListening()
            .then(({ listening }) => {
              if (!listening && nativeListeningRef.current) scheduleNativeFinalization();
            })
            .catch(() => scheduleNativeFinalization());
        }, 900);
      }
    } catch (error) {
      nativeListeningRef.current = false;
      await removeNativeListeners().catch(() => {
        console.warn('Vineet voice listener cleanup failed');
      });
      console.warn('Vineet voice input failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      if (voiceModeActiveRef.current) {
        if (isFatalVoiceError(error)) failVoiceSession(getVoiceErrorMessage(error));
        else scheduleRecognitionRestart(700);
      }
    }
  };

  const scheduleRecognitionRestartOnNativeStop = () => {
    if (!voiceModeActiveRef.current) return;
    scheduleRecognitionRestart(500);
  };

  const interruptAssistant = async (turnId: number) => {
    if (
      !voiceModeActiveRef.current ||
      turnId !== voiceTurnIdRef.current ||
      voiceStateRef.current !== 'assistant-speaking'
    ) return;
    voiceTurnIdRef.current += 1;
    echoGuardUntilRef.current = Date.now() + 1800;
    processingVoiceRef.current = false;
    responseAbortControllerRef.current?.abort();
    if (speechStreamReaderRef.current) {
      void speechStreamReaderRef.current.cancel().catch(() => {
        console.warn('Vineet response stream could not be cancelled cleanly');
      });
    }
    updateVoiceState('user-speaking');
    setVoiceTranscriptText('', 'user');
    await stopBargeInMonitor();
    await stopSpeechPlayback().catch(() => {
      console.warn('Vineet speech playback interruption failed');
    });
    if (voiceModeActiveRef.current) scheduleRecognitionRestartOnNativeStop();
  };

  const failVoiceSession = (message: string) => {
    voiceModeActiveRef.current = false;
    voiceTurnIdRef.current += 1;
    clearVoiceTimers();
    responseAbortControllerRef.current?.abort();
    responseAbortControllerRef.current = null;
    browserRecognitionRef.current?.abort();
    browserRecognitionRef.current = null;
    if (nativeListeningRef.current) {
      nativeListeningRef.current = false;
      void SpeechRecognition.stop().catch(() => {
        console.warn('Vineet voice recognition stop failed');
      });
    }
    void removeNativeListeners().catch(() => {
      console.warn('Vineet voice listener cleanup failed');
    });
    void stopBargeInMonitor();
    void stopSpeechPlayback().catch(() => {
      console.warn('Vineet speech playback stop failed');
    });
    void stopAudioContext();
    void releaseScreenWakeLock();
    processingVoiceRef.current = false;
    setVoiceError(message);
    updateVoiceState('error');
  };

  const startVoiceSession = async () => {
    voiceModeActiveRef.current = true;
    nativeVoiceReadyRef.current = false;
    recognitionRestartAttemptsRef.current = 0;
    updateVoiceState('connecting');
    setVoiceTranscriptText('', 'user');
    setVoiceMenuResults([]);
    setVoiceError('');

    if (typeof AudioContext !== 'undefined') {
      try {
        audioContextRef.current = new AudioContext();
        void audioContextRef.current.resume().catch(() => {
          console.info('Audio monitoring is unavailable until playback starts.');
        });
      } catch {
        bargeInAvailableRef.current = false;
      }
    }

    try {
      await requestScreenWakeLock();
      await selectNativeTtsVoices();
      if (Capacitor.isNativePlatform()) {
        const { available } = await SpeechRecognition.available();
        if (!available) throw new Error('VOICE_RECOGNITION_UNAVAILABLE');
        let permissions = await SpeechRecognition.checkPermissions();
        if (permissions.speechRecognition !== 'granted') {
          permissions = await SpeechRecognition.requestPermissions();
        }
        if (permissions.speechRecognition !== 'granted') throw new Error('MIC_PERMISSION_DENIED');
        nativeVoiceReadyRef.current = true;
      } else {
        const browserWindow = window as BrowserRecognitionWindow;
        if (!browserWindow.SpeechRecognition && !browserWindow.webkitSpeechRecognition) {
          throw new Error('VOICE_RECOGNITION_UNAVAILABLE');
        }
      }

      if (!voiceModeActiveRef.current) return;
      if (navigator.mediaDevices?.getUserMedia) {
        try {
          const stream = await navigator.mediaDevices.getUserMedia({
            audio: {
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          });
          bargeInAvailableRef.current = true;
          stream.getTracks().forEach((track) => track.stop());
        } catch (error) {
          bargeInAvailableRef.current = false;
          console.info('Vineet will continue without voice interruption monitoring.', {
            errorName: error instanceof Error ? error.name : 'UnknownError',
          });
        }
      }
      if (voiceModeActiveRef.current) await beginListeningCycle();
    } catch (error) {
      if (voiceModeActiveRef.current) failVoiceSession(getVoiceErrorMessage(error));
    }
  };

  const openVoiceMode = () => {
    setIsVoiceModeOpen(true);
    void startVoiceSession();
  };

  const selectVoiceLanguage = (language: VoiceLanguage) => {
    voiceLanguageRef.current = language;
    setVoiceLanguage(language);
    if (!voiceModeActiveRef.current) return;
    if (nativeListeningRef.current) {
      void SpeechRecognition.stop().catch(() => {
        console.warn('Vineet could not switch recognition language immediately');
      });
    } else if (browserRecognitionRef.current) {
      browserRecognitionRef.current.stop();
    }
  };

  const endVoiceSession = () => {
    voiceModeActiveRef.current = false;
    voiceTurnIdRef.current += 1;
    clearVoiceTimers();
    responseAbortControllerRef.current?.abort();
    responseAbortControllerRef.current = null;
    if (speechStreamReaderRef.current) {
      void speechStreamReaderRef.current.cancel().catch(() => {
        console.warn('Vineet response stream could not be cancelled cleanly');
      });
    }
    browserRecognitionRef.current?.abort();
    browserRecognitionRef.current = null;
    if (nativeListeningRef.current) {
      nativeListeningRef.current = false;
      void SpeechRecognition.stop().catch(() => {
        console.warn('Vineet voice recognition stop failed');
      });
    }
    void removeNativeListeners().catch(() => {
      console.warn('Vineet voice listener cleanup failed');
    });
    void stopBargeInMonitor();
    void stopSpeechPlayback().catch(() => {
      console.warn('Vineet speech playback stop failed');
    });
    void stopAudioContext();
    void releaseScreenWakeLock();
    processingVoiceRef.current = false;
    queuedVoiceMessageRef.current = '';
    updateVoiceState('ended');
    setVoiceError('');
    setIsVoiceModeOpen(false);
  };

  const closeVoiceMode = endVoiceSession;

  useEffect(() => {
    const browserSpeechCompletions = browserSpeechCompletionsRef.current;
    return () => {
      voiceModeActiveRef.current = false;
      clearVoiceTimers();
      responseAbortControllerRef.current?.abort();
      browserRecognitionRef.current?.abort();
      window.speechSynthesis?.cancel();
      if (Capacitor.isNativePlatform()) {
        if (nativeListeningRef.current) {
          void SpeechRecognition.stop().catch(() => {
            console.warn('Vineet voice recognition cleanup failed');
          });
        }
        void TextToSpeech.stop().catch(() => {
          console.warn('Vineet voice playback cleanup failed');
        });
      }
      const listeners = nativeListenersRef.current;
      nativeListenersRef.current = [];
      listeners.forEach((listener) => {
        void listener.remove().catch(() => {
          console.warn('Vineet voice listener cleanup failed');
        });
      });
      audioStreamRef.current?.getTracks().forEach((track) => track.stop());
      if (audioContextRef.current && audioContextRef.current.state !== 'closed') {
        void audioContextRef.current.close();
      }
      if (screenWakeLockRef.current && !screenWakeLockRef.current.released) {
        void screenWakeLockRef.current.release();
      }
      for (const complete of [...browserSpeechCompletions]) complete();
    };
  }, []);

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void sendMessage(draft);
  };

  const handleInputKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      void sendMessage(draft);
    }
  };

  return (
    <>
    <div
      className={`fixed z-[60] ${
        isOpen
          ? 'bhukkad-ai-open inset-x-0 md:inset-auto md:bottom-6 md:right-6'
          : 'bottom-32 right-4 md:bottom-6 md:right-6'
      }`}
    >
      {isOpen && (
        <section
          role="dialog"
          aria-modal="true"
          aria-label="Vineet chat"
          className="absolute inset-0 flex min-h-0 flex-col overflow-hidden bg-charcoal-900 bhukkad-chat-safe-area md:inset-auto md:bottom-16 md:right-0 md:h-[min(680px,calc(100dvh-7rem))] md:w-[min(400px,calc(100vw-2rem))] md:rounded-2xl md:border md:border-charcoal-700 md:bg-charcoal-800 md:shadow-2xl md:shadow-black/50 md:animate-scale-in"
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-charcoal-700 bg-charcoal-950/95 px-4 py-3">
            <VineetAvatar
              alt="Vineet, your personal food assistant"
              className="h-11 w-11 shrink-0 rounded-full border border-cream-400/60 bg-charcoal-800 object-cover shadow-md shadow-black/30"
            />
            <div className="min-w-0 flex-1">
              <h2 className="font-heading text-base font-semibold leading-tight text-cream-50">Vineet</h2>
              <p className="mt-0.5 text-xs text-charcoal-300">Your Personal Food Buddy</p>
            </div>
            <button
              type="button"
              onClick={() => updateMessages(() => [])}
              disabled={isLoading || messages.length === 0}
              aria-label="Clear conversation"
              title="Clear conversation"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-charcoal-300 transition-colors hover:bg-charcoal-800 hover:text-cream-50 disabled:opacity-40"
            >
              <Trash2 size={16} />
            </button>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Close Vineet"
              title="Close chat"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-charcoal-300 transition-colors hover:bg-charcoal-800 hover:text-cream-50"
            >
              <X size={20} />
            </button>
          </header>

          <div
            ref={messageListRef}
            className={`min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 py-5 sm:px-5 ${
              messages.length === 0 ? 'flex flex-col justify-center' : 'space-y-4'
            }`}
            aria-live="polite"
          >
            <div className="flex items-start gap-2">
              <VineetAvatar className="mt-1 h-8 w-8 shrink-0 rounded-full border border-cream-400/40 object-cover" />
              <div className="max-w-[88%] rounded-2xl rounded-tl-sm border border-charcoal-600 bg-charcoal-800 px-3.5 py-3 text-sm leading-relaxed text-cream-50">
                Hi, I’m Vineet, your personal food buddy at Bhukkad Cafe. I can help you explore
                the menu, find something for your budget, or choose something delicious. What are
                you craving?
                {messages.length === 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {suggestedQuestions.map((question) => (
                      <button
                        key={question}
                        type="button"
                        disabled={isLoading}
                        onClick={() => void sendMessage(question)}
                        className="rounded-full border border-charcoal-500 bg-charcoal-900/60 px-3 py-2 text-left text-xs leading-snug text-cream-200 transition-colors hover:border-cream-500 hover:bg-charcoal-600 disabled:opacity-50"
                      >
                        {question}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {messages.map((message) => (
              <div
                key={message.id}
                className={`flex items-start gap-2 ${message.role === 'user' ? 'flex-row-reverse' : ''}`}
              >
                <div
                  className={`mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${
                    message.role === 'user'
                      ? 'bg-rust-500/20 text-rust-300'
                      : ''
                  }`}
                >
                  {message.role === 'user' ? (
                    <User size={15} />
                  ) : (
                    <VineetAvatar className="h-7 w-7 rounded-full border border-cream-400/40 object-cover" />
                  )}
                </div>
                <div
                  className={`max-w-[88%] rounded-2xl px-3 py-2.5 text-sm leading-relaxed ${
                    message.role === 'user'
                      ? 'rounded-tr-sm bg-cream-500 px-3.5 py-3 text-charcoal-950'
                      : 'rounded-tl-sm border border-charcoal-600 bg-charcoal-800 px-3.5 py-3 text-cream-50'
                  }`}
                >
                  <p className="whitespace-pre-wrap break-words">{message.content}</p>
                  {message.menuResults && message.menuResults.length > 0 && (
                    <MenuResults
                      groups={message.menuResults}
                      onAdd={addToCart}
                      getQuantity={getQuantity}
                    />
                  )}
                </div>
              </div>
            ))}

            {isLoading && (
              <div className="flex items-start gap-2" role="status" aria-label="Vineet is typing">
                <VineetAvatar className="mt-1 h-8 w-8 shrink-0 rounded-full border border-cream-400/40 object-cover" />
                <div className="flex items-center gap-1.5 rounded-2xl rounded-tl-sm bg-charcoal-700 px-4 py-3">
                  {[0, 1, 2].map((dot) => (
                    <span
                      key={dot}
                      className="h-1.5 w-1.5 animate-bounce rounded-full bg-cream-400"
                      style={{ animationDelay: `${dot * 150}ms` }}
                    />
                  ))}
                </div>
              </div>
            )}
          </div>

          <form onSubmit={handleSubmit} className="shrink-0 border-t border-charcoal-700 bg-charcoal-950/70 px-4 pb-3 pt-3 sm:px-5">
            <div className="flex items-end gap-2 rounded-2xl border border-charcoal-600 bg-charcoal-900 px-3 py-2 focus-within:border-cream-500/70">
              <button
                type="button"
                onClick={openVoiceMode}
                disabled={isLoading}
                aria-label="Start a voice conversation with Vineet"
                title="Talk to Vineet"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-cream-400 transition-colors hover:bg-charcoal-700 hover:text-cream-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Mic size={19} />
              </button>
              <textarea
                ref={inputRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="Ask Vineet about the menu..."
                aria-label="Message Vineet"
                rows={1}
                maxLength={2000}
                className="max-h-24 min-h-10 flex-1 resize-none bg-transparent py-2 text-sm leading-5 text-cream-50 outline-none placeholder:text-charcoal-400"
              />
              <button
                type="submit"
                disabled={!draft.trim() || isLoading}
                aria-label="Send message"
                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-cream-400 text-charcoal-900 transition-colors hover:bg-cream-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send size={18} />
              </button>
            </div>
            <p className="mt-1.5 text-center text-[10px] text-charcoal-400">
              Menu details come from Bhukkad Cafe’s current menu.
            </p>
          </form>
        </section>
      )}

      <button
        type="button"
        onClick={() => setIsOpen((open) => !open)}
        aria-label={isOpen ? 'Close Vineet' : 'Chat with Vineet'}
        aria-expanded={isOpen}
        className={`${isOpen ? 'hidden md:flex' : 'flex'} h-14 w-14 items-center justify-center rounded-full shadow-xl shadow-black/30 transition-all duration-200 hover:scale-105 ${
          isOpen
            ? 'bg-charcoal-700 text-cream-50 hover:bg-charcoal-600'
            : 'bg-cream-400 text-charcoal-950 hover:bg-cream-300'
        }`}
      >
        {isOpen ? (
          <X size={23} />
        ) : (
          <VineetAvatar className="h-full w-full rounded-full object-cover" />
        )}
      </button>
    </div>
    {isVoiceModeOpen && (
      <section
        role="dialog"
        aria-modal="true"
        aria-label="Vineet voice conversation"
        className="vineet-voice-screen bhukkad-chat-safe-area"
      >
        <div className="flex h-full min-h-0 flex-col bg-charcoal-950">
          <header className="flex shrink-0 items-center gap-3 border-b border-charcoal-700/80 bg-charcoal-950/90 px-4 py-3 sm:px-6">
            <VineetAvatar
              alt="Vineet"
              className="h-11 w-11 shrink-0 rounded-full border border-cream-400/60 object-cover shadow-md shadow-black/30"
            />
            <div className="min-w-0 flex-1">
              <h2 className="font-heading text-base font-semibold leading-tight text-cream-50">Vineet</h2>
              <p className="mt-0.5 text-xs text-charcoal-300">Your Personal Food Buddy</p>
            </div>
            <button
              type="button"
              onClick={closeVoiceMode}
              aria-label="Close voice mode"
              title="Close voice mode"
              className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-charcoal-300 transition-colors hover:bg-charcoal-800 hover:text-cream-50"
            >
              <X size={20} />
            </button>
          </header>

          <main className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto overscroll-contain px-5 py-5 text-center sm:px-8">
            <div
              className={`vineet-voice-orb mb-7 ${voiceState}`}
              ref={orbRef}
              aria-hidden="true"
            >
              <span className="vineet-voice-orb-ring vineet-voice-orb-ring-one" />
              <span className="vineet-voice-orb-ring vineet-voice-orb-ring-two" />
              <div className="vineet-voice-orb-core">
                <VineetAvatar className="h-full w-full rounded-full object-cover" />
              </div>
            </div>

            <p
              className="mb-2 inline-flex items-center gap-2 rounded-full border border-cream-400/20 bg-charcoal-800/80 px-3 py-1.5 text-xs font-medium text-cream-300"
              aria-live="polite"
            >
              {(voiceState === 'connecting' || voiceState === 'processing' || voiceState === 'reconnecting') && (
                <LoaderCircle size={13} className="animate-spin text-cream-400" />
              )}
              {voiceState === 'listening' && <Mic size={13} className="text-cream-400" />}
              {voiceState === 'user-speaking' && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cream-400" />}
              {voiceState === 'assistant-speaking' && <Volume2 size={13} className="text-cream-400" />}
              {voiceState === 'error' && <AlertCircle size={13} className="text-rust-400" />}
              {voiceState === 'idle' && 'Ready'}
              {voiceState === 'connecting' && 'Connecting'}
              {voiceState === 'listening' && 'Listening'}
              {voiceState === 'user-speaking' && 'Listening to you'}
              {voiceState === 'processing' && 'Thinking'}
              {voiceState === 'assistant-speaking' && 'Speaking'}
              {voiceState === 'reconnecting' && 'Listening again'}
              {voiceState === 'ended' && 'Conversation ended'}
              {voiceState === 'error' && 'Voice unavailable'}
            </p>
            <h3 className="font-heading text-2xl font-semibold text-cream-50 sm:text-3xl">
              {voiceState === 'idle' && 'What are you craving?'}
              {voiceState === 'connecting' && 'Connecting to Vineet…'}
              {voiceState === 'listening' && 'I’m listening'}
              {voiceState === 'user-speaking' && 'Go ahead, I’m listening'}
              {voiceState === 'processing' && 'Thinking…'}
              {voiceState === 'assistant-speaking' && 'Here’s what I think'}
              {voiceState === 'reconnecting' && 'Listening again…'}
              {voiceState === 'ended' && 'Conversation ended'}
              {voiceState === 'error' && 'Let’s try that again'}
            </h3>
            <p className={`mt-2 flex max-w-md items-center justify-center gap-2 text-sm leading-relaxed ${
              voiceState === 'error' ? 'text-rust-200' : 'text-charcoal-300'
            }`}>
              {voiceState === 'idle' && 'Start a voice session and talk naturally in English, Hindi, or Hinglish.'}
              {voiceState === 'connecting' && 'Getting the microphone and voice session ready.'}
              {voiceState === 'listening' && 'Speak naturally; Vineet listens again after each reply.'}
              {voiceState === 'user-speaking' && 'You can finish your thought whenever you’re ready.'}
              {voiceState === 'processing' && 'Vineet is preparing a concise spoken reply.'}
              {voiceState === 'assistant-speaking' && 'Interrupt naturally at any time; Vineet will stop and listen.'}
              {voiceState === 'reconnecting' && 'Reopening speech recognition automatically.'}
              {voiceState === 'ended' && 'You can return to chat whenever you like.'}
              {voiceState === 'error' && (voiceError || 'Voice input is temporarily unavailable.')}
            </p>

            {voiceError && voiceState !== 'error' && (
              <p className="mt-4 flex max-w-md items-center gap-2 rounded-xl border border-rust-400/30 bg-rust-500/10 px-3 py-2 text-left text-xs leading-relaxed text-rust-200">
                <AlertCircle size={16} className="shrink-0" />
                {voiceError}
              </p>
            )}

            {voiceTranscript && (
              <div
                className="mt-6 max-h-40 w-full max-w-xl overflow-y-auto rounded-2xl border border-charcoal-700 bg-charcoal-900/80 px-4 py-3 text-left"
                aria-live="polite"
              >
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-cream-400">
                  {voiceSpeaker === 'user' ? 'You said' : 'Vineet'}
                </p>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-cream-100">
                  {voiceTranscript}
                </p>
              </div>
            )}
            {voiceMenuResults.length > 0 && (
              <div className="mt-4 w-full max-w-xl text-left">
                <MenuResults
                  groups={voiceMenuResults}
                  onAdd={addToCart}
                  getQuantity={getQuantity}
                />
              </div>
            )}
          </main>

          <footer className="flex shrink-0 flex-col items-center border-t border-charcoal-700/80 bg-charcoal-950/90 px-4 pb-4 pt-4 sm:pb-6">
            <div className="mb-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => selectVoiceLanguage('en-IN')}
                disabled={voiceState === 'user-speaking' || voiceState === 'processing'}
                aria-pressed={voiceLanguage === 'en-IN'}
                className={`rounded-full border px-3 py-1.5 text-xs transition-colors disabled:opacity-50 ${
                  voiceLanguage === 'en-IN'
                    ? 'border-cream-400/70 bg-cream-400/10 text-cream-200'
                    : 'border-charcoal-700 text-charcoal-300 hover:border-charcoal-500'
                }`}
              >
                English / Hinglish
              </button>
              <button
                type="button"
                onClick={() => selectVoiceLanguage('hi-IN')}
                disabled={voiceState === 'user-speaking' || voiceState === 'processing'}
                aria-pressed={voiceLanguage === 'hi-IN'}
                className={`rounded-full border px-3 py-1.5 text-xs transition-colors disabled:opacity-50 ${
                  voiceLanguage === 'hi-IN'
                    ? 'border-cream-400/70 bg-cream-400/10 text-cream-200'
                    : 'border-charcoal-700 text-charcoal-300 hover:border-charcoal-500'
                }`}
              >
                हिन्दी
              </button>
            </div>
            {voiceState === 'error' && (
              <button
                type="button"
                onClick={() => void startVoiceSession()}
                className="mb-3 min-h-11 rounded-full border border-cream-400/40 px-5 text-sm font-semibold text-cream-200 transition-colors hover:bg-cream-400/10"
              >
                Try Voice Again
              </button>
            )}
            <button
              type="button"
              onClick={endVoiceSession}
              className="flex min-h-12 items-center justify-center gap-2 rounded-full border border-rust-400/40 bg-rust-500/10 px-6 text-sm font-semibold text-rust-200 transition-colors hover:bg-rust-500/20"
            >
              <X size={17} />
              End Conversation
            </button>
            <p className="mt-3 text-center text-[11px] text-charcoal-400">
              Stays active until you end it · only recognized text goes to chat
            </p>
          </footer>
        </div>
      </section>
    )}
    </>
  );
}

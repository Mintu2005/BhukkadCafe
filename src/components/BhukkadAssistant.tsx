import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  AlertCircle,
  Check,
  LoaderCircle,
  Mic,
  MicOff,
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

type VoiceState = 'ready' | 'listening' | 'processing' | 'speaking' | 'error';
type VoiceLanguage = 'en-IN' | 'hi-IN';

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
  const [voiceState, setVoiceState] = useState<VoiceState>('ready');
  const [voiceTranscript, setVoiceTranscript] = useState('');
  const [voiceSpeaker, setVoiceSpeaker] = useState<'user' | 'assistant'>('user');
  const [voiceError, setVoiceError] = useState('');
  const [voiceLanguage, setVoiceLanguage] = useState<VoiceLanguage>('en-IN');
  const messageListRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const voiceModeActiveRef = useRef(false);
  const voiceStateRef = useRef<VoiceState>('ready');
  const browserRecognitionRef = useRef<BrowserRecognition | null>(null);
  const browserSpeechCompletionRef = useRef<(() => void) | null>(null);
  const nativeListeningRef = useRef(false);
  const nativeListenersRef = useRef<PluginListenerHandle[]>([]);
  const voiceTranscriptRef = useRef('');
  const processingVoiceRef = useRef(false);

  const updateVoiceState = (state: VoiceState) => {
    voiceStateRef.current = state;
    setVoiceState(state);
  };

  const setVoiceTranscriptText = (transcript: string, speaker: 'user' | 'assistant') => {
    voiceTranscriptRef.current = transcript;
    setVoiceTranscript(transcript);
    setVoiceSpeaker(speaker);
  };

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

  const sendMessage = async (text: string): Promise<string | null> => {
    const content = text.trim();
    if (!content || isLoading) return null;

    const userMessage: AssistantMessage = {
      id: messageId(),
      role: 'user',
      content,
    };
    const nextMessages = [...messages, userMessage];
    setMessages(nextMessages);
    setDraft('');
    setIsLoading(true);

    try {
      const { data, error } = await supabase.functions.invoke('bhukkad-ai', {
        body: {
          messages: nextMessages.map(({ role, content: messageContent }) => ({
            role,
            content: messageContent,
          })),
        },
      });

      if (error) throw error;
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
      const response = responseData as AssistantResponse;

      setMessages((current) => [
        ...current,
        {
          id: messageId(),
          role: 'assistant',
          content: response.reply,
          menuResults: response.menuResults,
        },
      ]);
      return response.reply;
    } catch (error) {
      const failureMessage = await getAssistantFailureMessage(error);
      setMessages((current) => [
        ...current,
        {
          id: messageId(),
          role: 'assistant',
          content: failureMessage,
        },
      ]);
      return failureMessage;
    } finally {
      setIsLoading(false);
    }
  };

  const getVoiceErrorMessage = (error: unknown) => {
    const code = typeof error === 'string'
      ? error.toLowerCase()
      : error instanceof Error
        ? error.message.toLowerCase()
        : '';

    if (code.includes('permission') || code.includes('not-allowed') || code.includes('service-not-allowed')) {
      return 'Microphone access is blocked. Allow microphone access in your device or browser settings, then try again.';
    }
    if (code.includes('voice_recognition_unavailable') || code.includes('not supported')) {
      return 'Voice input is not available on this device. You can continue chatting by text.';
    }
    if (code.includes('no-speech') || code.includes('no speech')) {
      return 'I didn’t catch that. Tap the microphone and try speaking again.';
    }
    return 'Voice input could not start. Check your microphone access and try again.';
  };

  const removeNativeListeners = async () => {
    const listeners = nativeListenersRef.current;
    nativeListenersRef.current = [];
    await Promise.all(listeners.map((listener) => listener.remove()));
  };

  const speakReply = async (text: string) => {
    const language = /[\u0900-\u097f]/.test(text) ? 'hi-IN' : 'en-IN';

    if (Capacitor.isNativePlatform()) {
      await TextToSpeech.speak({
        text,
        lang: language,
        rate: 1,
        pitch: 1,
        volume: 1,
        queueStrategy: QueueStrategy.Flush,
      });
      return;
    }

    if (!('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') {
      throw new Error('Voice playback is not supported in this browser.');
    }

    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = language;

    await new Promise<void>((resolve, reject) => {
      let completed = false;
      const finish = () => {
        if (completed) return;
        completed = true;
        browserSpeechCompletionRef.current = null;
        resolve();
      };
      browserSpeechCompletionRef.current = finish;
      utterance.onend = finish;
      utterance.onerror = (event) => {
        if (completed) return;
        completed = true;
        browserSpeechCompletionRef.current = null;
        reject(new Error(event.error || 'Speech playback failed.'));
      };
      window.speechSynthesis.speak(utterance);
    });
  };

  const processVoiceMessage = async (text: string) => {
    const content = text.trim();
    if (!content || processingVoiceRef.current || !voiceModeActiveRef.current) return;

    processingVoiceRef.current = true;
    setVoiceTranscriptText(content, 'user');
    setVoiceError('');
    updateVoiceState('processing');

    try {
      const reply = await sendMessage(content);
      if (!reply) {
        if (voiceModeActiveRef.current) updateVoiceState('ready');
        return;
      }
      if (!voiceModeActiveRef.current) return;

      setVoiceTranscriptText(reply, 'assistant');
      updateVoiceState('speaking');
      await speakReply(reply);
      if (voiceModeActiveRef.current && voiceStateRef.current === 'speaking') {
        updateVoiceState('ready');
      }
    } catch (error) {
      console.warn('Vineet voice playback failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      if (voiceModeActiveRef.current) {
        setVoiceError('Vineet replied, but voice playback is unavailable. You can still read the response in chat.');
        updateVoiceState('error');
      }
    } finally {
      processingVoiceRef.current = false;
    }
  };

  const startBrowserRecognition = () => {
    const browserWindow = window as BrowserRecognitionWindow;
    const Recognition = browserWindow.SpeechRecognition ?? browserWindow.webkitSpeechRecognition;
    if (!Recognition) throw new Error('VOICE_RECOGNITION_UNAVAILABLE');

    const recognition = new Recognition();
    recognition.lang = voiceLanguage;
    recognition.continuous = false;
    recognition.interimResults = true;
    browserRecognitionRef.current = recognition;
    updateVoiceState('listening');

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
      if (currentTranscript) setVoiceTranscriptText(currentTranscript, 'user');
      if (finalTranscript.trim()) void processVoiceMessage(finalTranscript);
    };

    recognition.onerror = (event) => {
      browserRecognitionRef.current = null;
      if (!voiceModeActiveRef.current || processingVoiceRef.current) return;
      setVoiceError(getVoiceErrorMessage(event.error));
      updateVoiceState('error');
    };

    recognition.onend = () => {
      browserRecognitionRef.current = null;
      if (!voiceModeActiveRef.current || processingVoiceRef.current || voiceStateRef.current !== 'listening') {
        return;
      }
      const transcript = voiceTranscriptRef.current.trim();
      if (transcript) {
        void processVoiceMessage(transcript);
      } else {
        setVoiceError(getVoiceErrorMessage('no-speech'));
        updateVoiceState('error');
      }
    };

    recognition.start();
  };

  const startVoiceRecognition = async () => {
    if (!voiceModeActiveRef.current || isLoading || voiceStateRef.current === 'processing') return;

    processingVoiceRef.current = false;
    setVoiceTranscriptText('', 'user');
    setVoiceError('');

    try {
      if (!Capacitor.isNativePlatform()) {
        startBrowserRecognition();
        return;
      }

      const { available } = await SpeechRecognition.available();
      if (!voiceModeActiveRef.current) return;
      if (!available) {
        startBrowserRecognition();
        return;
      }

      let permissions = await SpeechRecognition.checkPermissions();
      if (permissions.speechRecognition !== 'granted') {
        permissions = await SpeechRecognition.requestPermissions();
      }
      if (!voiceModeActiveRef.current) return;
      if (permissions.speechRecognition !== 'granted') {
        throw new Error('MIC_PERMISSION_DENIED');
      }

      const partialResultsListener = await SpeechRecognition.addListener('partialResults', ({ matches }) => {
        const transcript = matches[0]?.trim();
        if (transcript && voiceModeActiveRef.current) {
          setVoiceTranscriptText(transcript, 'user');
        }
      });
      const listeningStateListener = await SpeechRecognition.addListener('listeningState', ({ status }) => {
        if (status !== 'stopped') return;
        nativeListeningRef.current = false;
        void removeNativeListeners().catch(() => {
          console.warn('Vineet voice listener cleanup failed');
        });
        if (!voiceModeActiveRef.current || processingVoiceRef.current) return;

        const transcript = voiceTranscriptRef.current.trim();
        if (transcript) {
          void processVoiceMessage(transcript);
        } else {
          setVoiceError(getVoiceErrorMessage('no-speech'));
          updateVoiceState('error');
        }
      });
      nativeListenersRef.current = [partialResultsListener, listeningStateListener];
      nativeListeningRef.current = true;
      updateVoiceState('listening');

      await SpeechRecognition.start({
        language: voiceLanguage,
        maxResults: 1,
        partialResults: true,
        popup: false,
      });
    } catch (error) {
      nativeListeningRef.current = false;
      await removeNativeListeners().catch(() => {
        console.warn('Vineet voice listener cleanup failed');
      });
      console.warn('Vineet voice input failed', {
        errorName: error instanceof Error ? error.name : 'UnknownError',
      });
      if (voiceModeActiveRef.current) {
        setVoiceError(getVoiceErrorMessage(error));
        updateVoiceState('error');
      }
    }
  };

  const stopVoiceRecognition = async () => {
    if (nativeListeningRef.current) {
      await SpeechRecognition.stop();
    } else {
      browserRecognitionRef.current?.stop();
    }
  };

  const stopVoicePlayback = async () => {
    if (Capacitor.isNativePlatform()) {
      await TextToSpeech.stop();
    } else {
      window.speechSynthesis?.cancel();
      browserSpeechCompletionRef.current?.();
    }
    if (voiceModeActiveRef.current) updateVoiceState('ready');
  };

  const openVoiceMode = () => {
    voiceModeActiveRef.current = true;
    processingVoiceRef.current = false;
    setVoiceError('');
    setVoiceTranscriptText('', 'user');
    updateVoiceState('ready');
    setIsVoiceModeOpen(true);
  };

  const closeVoiceMode = () => {
    voiceModeActiveRef.current = false;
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
    if (Capacitor.isNativePlatform()) {
      void TextToSpeech.stop().catch(() => {
        console.warn('Vineet voice playback stop failed');
      });
    } else {
      window.speechSynthesis?.cancel();
      browserSpeechCompletionRef.current?.();
    }
    processingVoiceRef.current = false;
    updateVoiceState('ready');
    setVoiceError('');
    setIsVoiceModeOpen(false);
  };

  const handleVoiceControl = () => {
    if (voiceState === 'listening') {
      void stopVoiceRecognition().catch((error: unknown) => {
        console.warn('Vineet voice recognition stop failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    } else if (voiceState === 'speaking') {
      void stopVoicePlayback().catch((error: unknown) => {
        console.warn('Vineet voice playback stop failed', {
          errorName: error instanceof Error ? error.name : 'UnknownError',
        });
      });
    } else if (voiceState !== 'processing') {
      void startVoiceRecognition();
    }
  };

  useEffect(() => {
    return () => {
      voiceModeActiveRef.current = false;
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
              onClick={() => setMessages([])}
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
              aria-hidden="true"
            >
              <span className="vineet-voice-orb-ring vineet-voice-orb-ring-one" />
              <span className="vineet-voice-orb-ring vineet-voice-orb-ring-two" />
              <div className="vineet-voice-orb-core">
                <VineetAvatar className="h-full w-full rounded-full object-cover" />
              </div>
            </div>

            <p className="mb-2 inline-flex items-center gap-2 rounded-full border border-cream-400/20 bg-charcoal-800/80 px-3 py-1.5 text-xs font-medium text-cream-300">
              <span className={`h-1.5 w-1.5 rounded-full ${voiceState === 'error' ? 'bg-rust-400' : 'bg-cream-400'}`} />
              {voiceState === 'ready' && 'Ready'}
              {voiceState === 'listening' && 'Listening'}
              {voiceState === 'processing' && 'Thinking'}
              {voiceState === 'speaking' && 'Speaking'}
              {voiceState === 'error' && 'Voice unavailable'}
            </p>
            <h3 className="font-heading text-2xl font-semibold text-cream-50 sm:text-3xl">
              {voiceState === 'ready' && 'What are you craving?'}
              {voiceState === 'listening' && 'I’m listening'}
              {voiceState === 'processing' && 'One moment…'}
              {voiceState === 'speaking' && 'Here’s what I think'}
              {voiceState === 'error' && 'Let’s try that again'}
            </h3>
            <p className={`mt-2 flex max-w-md items-center justify-center gap-2 text-sm leading-relaxed ${
              voiceState === 'error' ? 'text-rust-200' : 'text-charcoal-300'
            }`}>
              {voiceState === 'error' && <AlertCircle size={16} className="shrink-0" />}
              {voiceState === 'ready' && 'Tap the microphone and talk naturally in English, Hindi, or Hinglish.'}
              {voiceState === 'listening' && 'Speak when you’re ready. Tap the microphone again when you’re done.'}
              {voiceState === 'processing' && 'Vineet is preparing a reply using your conversation.'}
              {voiceState === 'speaking' && 'Vineet is replying aloud. You can stop playback with the button below.'}
              {voiceState === 'error' && (voiceError || 'Voice input is temporarily unavailable.')}
            </p>

            {voiceTranscript && (
              <div className="mt-6 max-h-40 w-full max-w-xl overflow-y-auto rounded-2xl border border-charcoal-700 bg-charcoal-900/80 px-4 py-3 text-left">
                <p className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-cream-400">
                  {voiceSpeaker === 'user' ? 'You said' : 'Vineet'}
                </p>
                <p className="whitespace-pre-wrap break-words text-sm leading-relaxed text-cream-100">
                  {voiceTranscript}
                </p>
              </div>
            )}

          </main>

          <footer className="flex shrink-0 flex-col items-center border-t border-charcoal-700/80 bg-charcoal-950/90 px-4 pb-4 pt-4 sm:pb-6">
            <div className="mb-4 flex items-center gap-2">
              <button
                type="button"
                onClick={() => setVoiceLanguage('en-IN')}
                disabled={voiceState === 'listening'}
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
                onClick={() => setVoiceLanguage('hi-IN')}
                disabled={voiceState === 'listening'}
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
            <button
              type="button"
              onClick={handleVoiceControl}
              disabled={voiceState === 'processing' || isLoading}
              aria-label={
                voiceState === 'listening'
                  ? 'Stop listening'
                  : voiceState === 'speaking'
                    ? 'Stop speaking'
                    : 'Start listening'
              }
              title={
                voiceState === 'listening'
                  ? 'Stop listening'
                  : voiceState === 'speaking'
                    ? 'Stop speaking'
                    : 'Start listening'
              }
              className={`flex h-[4.5rem] w-[4.5rem] items-center justify-center rounded-full border border-cream-200/20 bg-cream-400 text-charcoal-950 shadow-[0_0_35px_rgba(218,179,105,0.2)] transition-all hover:scale-105 hover:bg-cream-300 disabled:cursor-wait disabled:opacity-60 ${
                voiceState === 'listening' ? 'animate-pulse' : ''
              }`}
            >
              {voiceState === 'processing' ? (
                <LoaderCircle size={26} className="animate-spin" />
              ) : voiceState === 'listening' ? (
                <MicOff size={25} />
              ) : voiceState === 'speaking' ? (
                <Volume2 size={25} />
              ) : (
                <Mic size={25} />
              )}
            </button>
            <p className="mt-3 text-xs text-charcoal-400">
              {voiceState === 'listening' ? 'Tap to finish speaking' : 'Only the recognized transcript is sent to chat'}
            </p>
          </footer>
        </div>
      </section>
    )}
    </>
  );
}

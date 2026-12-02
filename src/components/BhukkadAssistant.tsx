import { useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import {
  Bot,
  Check,
  ChevronDown,
  MessageCircle,
  Plus,
  Send,
  Sparkles,
  Trash2,
  User,
  X,
} from 'lucide-react';
import { useCart } from '@/lib/cart-context';
import { getOptimizedImageUrl } from '@/lib/image-utils';
import { supabase } from '@/lib/supabase';
import type { Category, MenuItem } from '@/lib/types';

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

const suggestedQuestions = [
  'What do you have on your menu?',
  'Show me everything under ₹150',
  'Bhai kuch spicy suggest karo',
  'Mujhe vegetarian options batao',
];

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

  console.error('Bhukkad AI request failed', diagnostics);

  if (context instanceof Response && context.status === 413) {
    return 'This AI request had too much chat or menu context. Please shorten your message or start a new conversation.';
  }
  if (code === 'credit_balance_exhausted' || upstreamType === 'insufficient_quota') {
    return "Bhukkad AI is temporarily unavailable because the cafe's AI service needs more credits. You can still browse the menu; please try again later.";
  }
  if (
    code === 'rate_limit_exceeded' ||
    (context instanceof Response && context.status === 429) ||
    upstreamStatus === 429
  ) {
    return 'Bhukkad AI is receiving too many requests right now. Please try again in a moment.';
  }
  if (code === 'invalid_api_key' || (context instanceof Response && context.status === 401)) {
    return 'Bhukkad AI is temporarily unavailable because its service configuration needs attention. Please try again later.';
  }
  if (context instanceof Response && context.status === 503) {
    return 'Bhukkad AI is not fully configured yet. Please try again later.';
  }
  if (error instanceof Error && error.name === 'FunctionsFetchError') {
    return 'I could not reach Bhukkad AI. Please check your connection and try again.';
  }
  return 'Bhukkad AI could not complete that request. Please try again shortly.';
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

export default function BhukkadAssistant() {
  const { addToCart, getQuantity } = useCart();
  const [isOpen, setIsOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [messages, setMessages] = useState<AssistantMessage[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const messageListRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    messageListRef.current?.scrollTo({
      top: messageListRef.current.scrollHeight,
      behavior: 'smooth',
    });
  }, [messages, isLoading, isOpen]);

  useEffect(() => {
    if (isOpen) inputRef.current?.focus();
  }, [isOpen]);

  const sendMessage = async (text: string) => {
    const content = text.trim();
    if (!content || isLoading) return;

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
    } finally {
      setIsLoading(false);
    }
  };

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
    <div className="fixed bottom-32 right-4 z-50 md:bottom-6 md:right-6">
      {isOpen && (
        <section
          aria-label="Bhukkad AI chat"
          className="absolute bottom-16 right-0 flex w-[min(400px,calc(100vw-2rem))] flex-col overflow-hidden rounded-2xl border border-charcoal-700 bg-charcoal-800 shadow-2xl shadow-black/50 animate-scale-in"
          style={{ height: 'min(680px, calc(100dvh - 13rem))' }}
        >
          <header className="flex shrink-0 items-center gap-3 border-b border-charcoal-700 bg-charcoal-900/90 px-4 py-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-full bg-cream-400 text-charcoal-900">
              <Sparkles size={20} />
            </div>
            <div className="min-w-0 flex-1">
              <h2 className="font-heading text-sm font-bold text-cream-50">Bhukkad AI</h2>
              <p className="text-xs text-charcoal-300">Your Personal Food Buddy</p>
            </div>
            <button
              type="button"
              onClick={() => setMessages([])}
              disabled={isLoading || messages.length === 0}
              aria-label="Clear conversation"
              title="Clear conversation"
              className="flex h-9 w-9 items-center justify-center rounded-full text-charcoal-300 transition-colors hover:bg-charcoal-800 hover:text-cream-50 disabled:opacity-40"
            >
              <Trash2 size={16} />
            </button>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              aria-label="Minimize chat"
              title="Minimize chat"
              className="flex h-9 w-9 items-center justify-center rounded-full text-charcoal-300 transition-colors hover:bg-charcoal-800 hover:text-cream-50"
            >
              <ChevronDown size={20} />
            </button>
          </header>

          <div
            ref={messageListRef}
            className="min-h-0 flex-1 space-y-4 overflow-y-auto px-3 py-4 sm:px-4"
            aria-live="polite"
          >
            <div className="flex items-start gap-2">
              <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cream-400/15 text-cream-400">
                <Bot size={16} />
              </div>
              <div className="max-w-[88%] rounded-2xl rounded-tl-sm bg-charcoal-700 px-3 py-2.5 text-sm leading-relaxed text-cream-50">
                Hey! I’m Bhukkad AI, your personal food buddy. I can explore our full menu, find
                something within your budget, or help you pick your next favourite. What sounds
                good?
                {messages.length === 0 && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    {suggestedQuestions.map((question) => (
                      <button
                        key={question}
                        type="button"
                        disabled={isLoading}
                        onClick={() => void sendMessage(question)}
                        className="rounded-full border border-charcoal-500 px-2.5 py-1.5 text-left text-[11px] leading-snug text-cream-200 transition-colors hover:border-cream-500 hover:bg-charcoal-600 disabled:opacity-50"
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
                      : 'bg-cream-400/15 text-cream-400'
                  }`}
                >
                  {message.role === 'user' ? <User size={15} /> : <Sparkles size={15} />}
                </div>
                <div
                  className={`max-w-[88%] rounded-2xl px-3 py-2.5 text-sm leading-relaxed ${
                    message.role === 'user'
                      ? 'rounded-tr-sm bg-cream-500 text-charcoal-950'
                      : 'rounded-tl-sm bg-charcoal-700 text-cream-50'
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
              <div className="flex items-start gap-2" role="status" aria-label="Bhukkad AI is typing">
                <div className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-cream-400/15 text-cream-400">
                  <Sparkles size={15} />
                </div>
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

          <form onSubmit={handleSubmit} className="shrink-0 border-t border-charcoal-700 p-3">
            <div className="flex items-end gap-2 rounded-2xl border border-charcoal-600 bg-charcoal-900 px-3 py-2 focus-within:border-cream-500/70">
              <textarea
                ref={inputRef}
                value={draft}
                onChange={(event) => setDraft(event.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="Ask me about the menu..."
                aria-label="Message Bhukkad AI"
                rows={1}
                maxLength={2000}
                className="max-h-24 min-h-8 flex-1 resize-none bg-transparent py-1.5 text-sm text-cream-50 outline-none placeholder:text-charcoal-400"
              />
              <button
                type="submit"
                disabled={!draft.trim() || isLoading}
                aria-label="Send message"
                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-cream-400 text-charcoal-900 transition-colors hover:bg-cream-300 disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Send size={15} />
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
        aria-label={isOpen ? 'Close Bhukkad AI' : 'Chat with Bhukkad AI'}
        aria-expanded={isOpen}
        className={`flex h-14 w-14 items-center justify-center rounded-full shadow-xl shadow-black/30 transition-all duration-200 hover:scale-105 ${
          isOpen
            ? 'bg-charcoal-700 text-cream-50 hover:bg-charcoal-600'
            : 'bg-cream-400 text-charcoal-950 hover:bg-cream-300'
        }`}
      >
        {isOpen ? <X size={23} /> : <MessageCircle size={24} />}
      </button>
    </div>
  );
}

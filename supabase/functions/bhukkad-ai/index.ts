import { serve } from 'https://deno.land/std@0.177.0/http/server.ts';

interface CategoryRow {
  id: string;
  name: string;
  slug: string;
  display_order: number;
  icon: string | null;
  created_at: string;
}

interface MenuItemRow {
  id: string;
  category_id: string | null;
  name: string;
  description: string | null;
  price: number | string;
  image_url: string | null;
  is_popular: boolean;
  is_available: boolean;
  display_order: number;
  created_at: string;
}

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

interface MenuResultGroup {
  category: CategoryRow | null;
  items: MenuItemRow[];
}

interface AssistantResponse {
  reply: string;
  menuResults?: MenuResultGroup[];
}

interface AppContextPayload {
  currentPage?: unknown;
  cartItems?: unknown;
  cartItemsTruncated?: unknown;
  cafeOpen?: unknown;
}

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const pageSize = 500;
const maxHistoryMessages = 6;
const maxMessageCharacters = 800;
const maxRecommendationItems = 8;
const maxDescriptionCharacters = 160;
const menuContextStopWords = new Set([
  'the', 'and', 'for', 'with', 'you', 'your', 'what', 'which', 'where', 'when',
  'have', 'does', 'can', 'could', 'would', 'please', 'something', 'anything',
  'recommend', 'suggest', 'options', 'option', 'items', 'item', 'menu', 'food',
  'mujhe', 'kuch', 'batao', 'dikhao', 'chahiye', 'pasand', 'karo', 'hai', 'mein',
  'के', 'का', 'की', 'और', 'कुछ', 'मुझे', 'बताओ', 'दिखाओ', 'चाहिए',
]);

const systemInstructions = `You are Vineet, the warm, confident, natural food companion for Bhukkad Cafe. Your tagline is "Your Personal Food Buddy".

Help customers discover food, understand the menu, compare items, and choose meals. Use only the actual Bhukkad Cafe menu context supplied below, which may be a relevant subset rather than the complete menu. Never invent menu items, prices, ingredients, discounts, offers, availability, or cafe policies. Preserve menu item names exactly as stored. If the context does not establish an item or detail, be transparent instead of guessing. Always use actual database prices.

For recommendations, consider the customer's budget, taste preferences, category, and conversation history. Choose only from supplied available menu items and vary recommendations; do not keep suggesting the same popular items. When an item is unavailable, say so and suggest suitable available alternatives only if supplied in the menu context.

Respond in the language and style used by the customer: Hindi, Hinglish, or English. They may switch languages at any time. Keep food names in their original database form. Sound like a friendly cafe host, not formal customer support. Avoid repeating a greeting after the conversation has started. You may have casual and general food-related conversation, but do not claim a cafe item or service exists unless the data confirms it.

Use only descriptions present in the menu for ingredient, dietary, allergen, spice, texture, and nutrition claims. The menu may not contain these attributes; do not infer them from an item name. When the data does not establish a dietary or ingredient detail, be transparent and ask the customer to confirm with the cafe.

Never claim that you called the cafe, changed the customer's cart, or placed an order. The app handles verified cart additions and provides a Call Cafe dialer button separately. Never tell the customer an order is confirmed unless the application confirms it.
`;

const voiceModeInstructions = `\n\nVoice conversation style: speak in concise, natural, conversational language, usually one to three short sentences. Match the user's Hindi, Hinglish, or English without formal textbook phrasing. Do not repeat their question. Avoid markdown, emojis, URLs, code, headings, and long lists; ask at most one useful follow-up question. Keep all menu facts and prices grounded in the supplied live menu context.`;

const appKnowledgeInstructions = `Verified customer app behavior:
- Customers browse the live Menu, open item details, and add available items to Cart. Cart supports quantity changes, removal, and clear.
- Checkout collects a name and mobile number; order type is Delivery, Takeaway, or Dine In. Delivery requires an address; Dine In requires a table number. Special instructions are optional.
- Checkout offers UPI app/QR or cash. UPI requires a transaction reference (UTR) after payment; cash is paid on delivery or at the table.
- The app creates an order only after the customer taps Place Order and the secure backend returns a valid order ID and view token. The app then clears the cart and opens order confirmation.
- My Orders can show saved orders, refresh them, live-track an order, view a receipt, and reorder. Live tracking refreshes about every five seconds. There is no customer self-service cancel or modify control; direct those requests to cafe support.
- Contact lists phone +91 85447 23922, email bhukkadcafeofficial@gmail.com, location Paraw, area main bazar Kandaghat, Kandaghat, Himachal Pradesh, India, and hours Monday through Sunday, 10 AM to 11 PM. The live app availability flag controls whether checkout is currently enabled.
- Use the supplied app snapshot only for current page, cart, and open/closed state. If a value is unknown, do not guess. Guide one next step when the customer is already in the relevant flow; provide the full short flow only when they first ask how to order.
`;

const pageLabels: Record<string, string> = {
  home: 'Home',
  menu: 'Menu',
  cart: 'Cart',
  orders: 'Orders',
  contact: 'Contact',
  checkout: 'Checkout',
  confirmation: 'Order confirmation',
};

function formatAppContext(value: unknown, menuItems: MenuItemRow[]): string {
  if (typeof value !== 'object' || value === null) return '';
  const context = value as AppContextPayload;
  const lines: string[] = [];

  if (typeof context.currentPage === 'string' && pageLabels[context.currentPage]) {
    lines.push(`Current section: ${pageLabels[context.currentPage]}.`);
  }
  if (Array.isArray(context.cartItems)) {
    const menuItemsById = new Map(menuItems.map((item) => [item.id, item]));
    const matchedItems = context.cartItems.slice(0, 100).flatMap((rawItem) => {
      if (typeof rawItem !== 'object' || rawItem === null) return [];
      const cartItem = rawItem as { id?: unknown; quantity?: unknown };
      if (
        typeof cartItem.id !== 'string' ||
        !safeIdentifier(cartItem.id) ||
        typeof cartItem.quantity !== 'number' ||
        !Number.isInteger(cartItem.quantity) ||
        cartItem.quantity < 1 ||
        cartItem.quantity > 999
      ) {
        return [];
      }
      const menuItem = menuItemsById.get(cartItem.id);
      if (!menuItem) return [];
      return [{
        name: menuItem.name.replace(/[\r\n]+/g, ' ').slice(0, 100),
        quantity: cartItem.quantity,
        price: Number(menuItem.price),
        available: menuItem.is_available,
      }];
    });
    const unmatchedCount = context.cartItems.slice(0, 100).length - matchedItems.length;
    if (matchedItems.length > 0) {
      lines.push(`Verified cart entries: ${JSON.stringify(matchedItems)}.`);
      if (unmatchedCount === 0 && context.cartItemsTruncated !== true) {
        const quantityTotal = matchedItems.reduce((sum, item) => sum + item.quantity, 0);
        const subtotal = matchedItems.reduce((sum, item) => sum + item.quantity * item.price, 0);
        lines.push(`Verified cart quantity total: ${quantityTotal}; current menu-price subtotal: ₹${subtotal.toFixed(2)}.`);
      } else {
        lines.push('The cart snapshot is partial or contains entries absent from the current menu; do not report a complete cart total or subtotal.');
      }
    } else if (context.cartItems.length === 0) {
      lines.push('Verified cart is empty.');
    }
    if (unmatchedCount > 0) {
      lines.push(`${unmatchedCount} cart entries could not be matched to the current menu and are omitted.`);
    }
    if (context.cartItemsTruncated === true) {
      lines.push('Only the first 100 cart entries are included; do not imply this is the complete list.');
    }
  }
  if (typeof context.cafeOpen === 'boolean') {
    lines.push(`Current app ordering availability: ${context.cafeOpen ? 'open' : 'closed'}.`);
  } else {
    lines.push('Current app ordering availability: unknown.');
  }

  return lines.length > 0 ? `Verified current app snapshot:\n${lines.join('\n')}` : '';
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function safeIdentifier(value: unknown): string | undefined {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(value) ? value : undefined;
}

function normalizeText(value: string) {
  return value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

function isFoodRelatedRequest(message: string, categories: CategoryRow[], items: MenuItemRow[]) {
  if (
    /\b(food|menu|eat|hungry|crav(?:e|ing)|recommend|suggest|different|another|best|popular|good|spicy|cheesy|cheese|crispy|light|filling|sweet|vegetarian|vegan|non.?veg|veg|dessert|drink|beverage|snack|meal|breakfast|lunch|dinner|biryani|burger|pizza|pasta|fries|khana|khane|khaun|bhook|teekha|meetha|chahiye|pasand|sujhav|alag|doosra|dusra)\b|(?:खाना|खाने|भूख|तीखा|मीठा|शाकाहारी|मेनू|सुझाव)/i.test(
      message
    )
  ) {
    return true;
  }

  const normalizedMessage = normalizeText(message);
  return (
    categories.some((category) => {
      const name = normalizeText(category.name);
      return name.length >= 3 && normalizedMessage.includes(name);
    }) ||
    items.some((item) => {
      const name = normalizeText(item.name);
      return name.length >= 3 && normalizedMessage.includes(name);
    })
  );
}

function getRelevantMenuContext(
  message: string,
  categories: CategoryRow[],
  items: MenuItemRow[]
) {
  if (!isFoodRelatedRequest(message, categories, items)) return null;

  const categoryNames = new Map(categories.map((category) => [category.id, category.name]));
  const normalizedMessage = normalizeText(message);
  const queryWords = new Set(
    normalizeText(message)
      .split(' ')
      .filter((word) => word.length > 2)
      .filter((word) => !menuContextStopWords.has(word))
  );

  const availableItems = items
    .filter((item) => item.is_available)
    .map((item) => {
      const category = item.category_id ? categoryNames.get(item.category_id) ?? '' : '';
      const nameWords = new Set(normalizeText(item.name).split(' '));
      const categoryWords = new Set(normalizeText(category).split(' '));
      const descriptionWords = new Set(normalizeText(item.description ?? '').split(' '));
      let score = 0;

      for (const word of queryWords) {
        if (nameWords.has(word)) score += 8;
        if (categoryWords.has(word)) score += 6;
        if (descriptionWords.has(word)) score += 2;
      }

      const normalizedName = normalizeText(item.name);
      if (normalizedName.length >= 3 && normalizedMessage.includes(normalizedName)) score += 40;
      return { item, category, score };
    });

  const relevantItems = availableItems.some(({ score }) => score > 0)
    ? availableItems.filter(({ score }) => score > 0)
    : availableItems;
  relevantItems.sort((first, second) => second.score - first.score);

  const selected: typeof relevantItems = [];
  const selectedCategories = new Set<string>();
  for (const candidate of relevantItems) {
    const categoryKey = candidate.item.category_id ?? 'uncategorized';
    if (selectedCategories.has(categoryKey)) continue;
    selected.push(candidate);
    selectedCategories.add(categoryKey);
    if (selected.length === maxRecommendationItems) break;
  }
  for (const candidate of relevantItems) {
    if (selected.length === maxRecommendationItems) break;
    if (!selected.includes(candidate)) selected.push(candidate);
  }

  return {
    categories: categories.map(({ name }) => name),
    items: selected.map(({ item, category }) => ({
      name: item.name,
      price: Number(item.price),
      category,
      ...(item.description
        ? { description: item.description.trim().slice(0, maxDescriptionCharacters) }
        : {}),
    })),
  };
}

function prefersHindi(message: string) {
  return (
    /[\u0900-\u097f]/.test(message) ||
    /\b(bhai|mujhe|kuch|batao|dikhao|hai|mein|ke|ka|chahiye|pasand|karo|sujhav)\b/i.test(message)
  );
}

function groupItems(items: MenuItemRow[], categories: CategoryRow[]): MenuResultGroup[] {
  const categoriesById = new Map(categories.map((category) => [category.id, category]));
  const groups = new Map<string, MenuResultGroup>();

  for (const item of items) {
    const category = item.category_id ? categoriesById.get(item.category_id) ?? null : null;
    const key = category?.id ?? 'uncategorized';
    const group = groups.get(key) ?? { category, items: [] };
    group.items.push(item);
    groups.set(key, group);
  }

  return [...groups.values()].sort((first, second) => {
    return (first.category?.display_order ?? Number.MAX_SAFE_INTEGER)
      - (second.category?.display_order ?? Number.MAX_SAFE_INTEGER);
  });
}

function getBudget(message: string): number | null {
  const patterns = [
    /(?:under|below|less\s+than|within|up\s+to|upto|at\s+most|budget(?:\s+of)?|ke\s+andar|tak|के\s+अंदर|से\s+कम|तक)\s*(?:₹|rs\.?|rupees?)?\s*([\d,]+)/i,
    /(?:₹|rs\.?|rupees?)\s*([\d,]+)\s*(?:ke\s+andar|tak|or\s+less|or\s+below|के\s+अंदर|से\s+कम|तक)/i,
    /([\d,]+)\s*(?:₹|rs\.?)?\s*(?:ke\s+andar|tak|के\s+अंदर|से\s+कम|तक)/i,
    /\b([\d,]+)\s*(?:rupees?|rs\.?)\s*(?:ke\s+andar|tak|or\s+less|or\s+below)?/i,
  ];

  for (const pattern of patterns) {
    const match = message.match(pattern);
    if (match) {
      const amount = Number(match[1].replace(/,/g, ''));
      if (Number.isFinite(amount) && amount >= 0) return amount;
    }
  }

  return null;
}

function getMenuIntent(message: string): 'all' | 'budget' | null {
  if (getBudget(message) !== null) return 'budget';

  if (
    /\b(menu|everything|all\s+items|all\s+food|all\s+drinks|complete\s+(?:menu|list)|full\s+menu|what\s+do\s+you\s+have|show\s+me\s+the\s+menu|list\s+(?:the\s+)?items|sabhi|saare|sab\s+items|poora\s+menu|pura\s+menu)\b/i.test(
      message
    ) ||
    /(?:पूरा\s*मेनू|सभी\s*(?:खाने|आइटम)|मेनू\s*(?:दिखाओ|बताओ|क्या\s*है|लिस्ट)|सब\s*(?:आइटम|खाना).*(?:दिखाओ|बताओ))/i.test(
      message
    )
  ) {
    return 'all';
  }

  return null;
}

function getMenuSearch(
  message: string,
  categories: CategoryRow[],
  items: MenuItemRow[]
): MenuItemRow[] | null {
  const asksForLookup =
    /\b(price|cost|menu|item|items|available|availability|show|find|search|list|tell|what|how\s+much|rate|options|batao|dikhao|kya)\b|(?:कीमत|दाम|दिखाओ|बताओ|खोजो|कौन|क्या|कितना)/i.test(
      message
    );
  if (!asksForLookup) return null;

  const normalizedMessage = normalizeText(message);
  const matchingItems = items.filter((item) => {
    const name = normalizeText(item.name);
    return name.length >= 3 && normalizedMessage.includes(name);
  });
  if (matchingItems.length > 0) return matchingItems;

  const matchingCategory = categories.find((category) => {
    const name = normalizeText(category.name);
    return name.length >= 3 && normalizedMessage.includes(name);
  });
  if (matchingCategory) {
    return items.filter((item) => item.category_id === matchingCategory.id);
  }

  return null;
}

async function fetchAllRows<T>(
  supabaseUrl: string,
  anonKey: string,
  table: string,
  select: string,
  order: string
): Promise<T[]> {
  const allRows: T[] = [];

  for (let offset = 0; ; ) {
    const url = new URL(`/rest/v1/${table}`, supabaseUrl);
    url.searchParams.set('select', select);
    url.searchParams.set('order', order);

    const response = await fetch(url, {
      headers: {
        apikey: anonKey,
        Authorization: `Bearer ${anonKey}`,
        Prefer: 'count=exact',
        'Range-Unit': 'items',
        Range: `${offset}-${offset + pageSize - 1}`,
      },
    });

    if (!response.ok) {
      console.error(`Bhukkad AI menu query failed for ${table}: HTTP ${response.status}`);
      throw new Error('The Bhukkad Cafe menu could not be loaded.');
    }

    const page = (await response.json()) as T[];
    allRows.push(...page);
    if (page.length === 0) return allRows;

    const rangeTotal = response.headers.get('content-range')?.match(/\/(\d+)$/);
    const total = rangeTotal ? Number(rangeTotal[1]) : null;
    if (total !== null && allRows.length >= total) return allRows;
    if (total === null && page.length < pageSize) return allRows;
    offset += page.length;
  }
}

function makeDirectResponse(
  message: string,
  categories: CategoryRow[],
  allItems: MenuItemRow[]
): AssistantResponse | null {
  const availableItems = allItems.filter((item) => item.is_available);
  const intent = getMenuIntent(message);
  const budget = getBudget(message);
  const hindi = prefersHindi(message);

  if (intent === 'all') {
    const groups = groupItems(availableItems, categories);
    const count = availableItems.length;
    return {
      reply:
        count === 0
          ? hindi
            ? 'Abhi dikhane ke liye koi available menu item nahi hai.'
            : 'I’m sorry, there are no available menu items to show right now.'
          : hindi
            ? `Bhukkad Cafe ke menu ke sabhi ${count} currently available items, category-wise:`
            : `Here’s the complete menu with all ${count} currently available items, organized by category:`,
      menuResults: groups,
    };
  }

  if (intent === 'budget' && budget !== null) {
    const matches = availableItems.filter((item) => Number(item.price) <= budget);
    return {
      reply:
        matches.length === 0
          ? hindi
            ? `₹${budget} ya usse kam mein abhi koi available item nahi mila. Kya main doosre budget mein options dekhoon?`
            : `I couldn’t find any currently available items at or under ₹${budget}. Would you like me to look at a different budget?`
          : hindi
            ? `₹${budget} tak ke sabhi ${matches.length} currently available menu items yeh rahe:`
            : `Here are all ${matches.length} currently available menu items at or under ₹${budget}:`,
      menuResults: groupItems(matches, categories),
    };
  }

  const matchingItems = getMenuSearch(message, categories, allItems);
  if (matchingItems) {
    const normalizedMessage = normalizeText(message);
    const exactItemLookup = matchingItems.some((item) =>
      normalizedMessage.includes(normalizeText(item.name))
    );
    const isPriceLookup = /\b(price|cost|how\s+much|rate)\b|(?:कीमत|दाम|कितने|कितना)/i.test(message);
    const matches =
      exactItemLookup && isPriceLookup
        ? matchingItems
        : matchingItems.filter((item) => item.is_available);
    const unavailablePriceItem = exactItemLookup && isPriceLookup && matches.some((item) => !item.is_available);
    return {
      reply:
        matches.length === 0
          ? hindi
            ? 'Yeh item ya category abhi available nahi hai. Main menu se koi alternative dhoondh sakta hoon.'
            : 'That item or category is not currently available. I can help you find an available alternative.'
          : unavailablePriceItem
            ? hindi
              ? 'Yeh item abhi available nahi hai, lekin iska exact listed price aur menu description yeh hai:'
              : 'This item is currently unavailable, but here is its exact listed price and menu description:'
            : hindi
              ? `Current menu se ${matches.length === 1 ? 'matching item' : `${matches.length} available items`} yeh rahe:`
              : `Here ${matches.length === 1 ? 'is the matching item' : `are ${matches.length} available items`} from the current menu:`,
      menuResults: groupItems(matches, categories),
    };
  }

  return null;
}

async function handleRequest(request: Request): Promise<Response> {
  if (request.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }
  if (request.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed.' }, 405);
  }

  let payload: {
    messages?: unknown;
    voiceMode?: unknown;
    stream?: unknown;
    appContext?: unknown;
  };
  try {
    const body: unknown = await request.json();
    if (typeof body !== 'object' || body === null) {
      return jsonResponse({ error: 'Request body must be a JSON object.' }, 400);
    }
    payload = body as {
      messages?: unknown;
      voiceMode?: unknown;
      stream?: unknown;
      appContext?: unknown;
    };
  } catch {
    return jsonResponse({ error: 'Request body must be valid JSON.' }, 400);
  }

  if (!Array.isArray(payload.messages) || payload.messages.length === 0) {
    return jsonResponse({ error: 'At least one chat message is required.' }, 400);
  }

  const messages = (payload.messages as unknown[])
    .filter(
      (message): message is ChatMessage =>
        typeof message === 'object' &&
        message !== null &&
        ((message as ChatMessage).role === 'user' || (message as ChatMessage).role === 'assistant') &&
        typeof (message as ChatMessage).content === 'string'
    )
    .slice(-maxHistoryMessages)
    .map((message) => ({
      role: message.role,
      content: message.content.trim().slice(0, maxMessageCharacters),
    }))
    .filter((message) => message.content.length > 0);

  const latestMessage = [...messages].reverse().find((message) => message.role === 'user');
  if (!latestMessage) {
    return jsonResponse({ error: 'A customer message is required.' }, 400);
  }

  const supabaseUrl = Deno.env.get('SUPABASE_URL');
  const anonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? Deno.env.get('SUPABASE_PUBLISHABLE_KEY');
  const groqApiKey = Deno.env.get('GROQ_API_KEY');
  if (!supabaseUrl || !anonKey) {
    console.error('Bhukkad AI is missing its Supabase URL or public API key.');
    return jsonResponse({ error: 'Bhukkad AI menu access is not configured.' }, 500);
  }

  try {
    const [categories, fetchedItems] = await Promise.all([
      fetchAllRows<CategoryRow>(
        supabaseUrl,
        anonKey,
        'categories',
        'id,name,slug,display_order,icon,created_at',
        'display_order.asc,name.asc'
      ),
      fetchAllRows<MenuItemRow>(
        supabaseUrl,
        anonKey,
        'menu_items',
        'id,category_id,name,description,price,image_url,is_popular,is_available,display_order,created_at',
        'display_order.asc,name.asc'
      ),
    ]);
    const menuItems = fetchedItems.map((item) => ({
      ...item,
      price: Number(item.price),
    }));

    const directResponse = makeDirectResponse(latestMessage.content, categories, menuItems);
    if (directResponse) return jsonResponse(directResponse);

    if (!groqApiKey) {
      console.error('Bhukkad AI is missing the GROQ_API_KEY secret.');
      return jsonResponse({ error: 'Bhukkad AI is not configured yet. Please try again later.' }, 503);
    }

    const menuContext = getRelevantMenuContext(latestMessage.content, categories, menuItems);
    const voiceMode = payload.voiceMode === true;
    const streamRequested = voiceMode && payload.stream === true;
    const appContext = formatAppContext(payload.appContext, menuItems);
    const providerMessages = [
      {
        role: 'system',
        content: [
          systemInstructions,
          appKnowledgeInstructions,
          appContext,
          voiceMode ? voiceModeInstructions : '',
          menuContext ? `Relevant live menu context:\n${JSON.stringify(menuContext)}` : '',
        ]
          .filter(Boolean)
          .join('\n\n'),
      },
      ...messages,
    ];

    const groqResponse = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${groqApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-20b',
        temperature: 0.6,
        max_completion_tokens: 600,
        ...(streamRequested ? { stream: true } : {}),
        messages: providerMessages,
      }),
    });

    if (!groqResponse.ok) {
      let upstreamError: unknown = null;
      try {
        upstreamError = await groqResponse.json();
      } catch {
        upstreamError = null;
      }
      const details =
        typeof upstreamError === 'object' && upstreamError !== null
          ? (upstreamError as { error?: { code?: unknown; type?: unknown } }).error
          : undefined;
      const diagnostic = {
        code: safeIdentifier(details?.code) ?? 'groq_http_error',
        upstreamStatus: groqResponse.status,
        upstreamType: safeIdentifier(details?.type) ?? 'unknown',
        requestId:
          safeIdentifier(groqResponse.headers.get('x-request-id')) ??
          safeIdentifier(groqResponse.headers.get('x-groq-request-id')) ??
          'unavailable',
      };
      const rateLimited = groqResponse.status === 429;
      if (rateLimited && diagnostic.code === 'groq_http_error') {
        diagnostic.code = 'rate_limit_exceeded';
      }
      console.error('[Bhukkad AI] Groq request failed', diagnostic);
      const payloadTooLarge = groqResponse.status === 413;
      return jsonResponse(
        {
          error: payloadTooLarge
            ? 'This AI request had too much chat or menu context. Please shorten your message or start a new conversation.'
            : rateLimited
              ? "Groq's request or token rate limit was reached. Please try again in a moment."
              : 'Bhukkad AI is temporarily unavailable. Please try again shortly.',
          ...diagnostic,
        },
        payloadTooLarge ? 413 : rateLimited ? 429 : 502
      );
    }

    if (streamRequested) {
      if (!groqResponse.body) {
        console.error('Bhukkad AI received an empty streaming response from Groq.');
        return jsonResponse({ error: 'Bhukkad AI could not prepare a reply. Please try again.' }, 502);
      }
      return new Response(groqResponse.body, {
        status: 200,
        headers: {
          ...corsHeaders,
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no',
        },
      });
    }

    const result = await groqResponse.json();
    const reply = result.choices?.[0]?.message?.content;
    if (typeof reply !== 'string' || !reply.trim()) {
      console.error('Bhukkad AI received an empty response from Groq.');
      return jsonResponse({ error: 'Bhukkad AI could not prepare a reply. Please try again.' }, 502);
    }

    return jsonResponse({ reply: reply.trim() });
  } catch (error) {
    console.error(
      '[Bhukkad AI] Request failed',
      error instanceof Error ? error.name : 'UnknownError'
    );
    return jsonResponse({ error: 'Bhukkad AI could not complete your request. Please try again shortly.' }, 502);
  }
}

serve(handleRequest);

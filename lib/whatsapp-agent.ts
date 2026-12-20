import { generateText, stepCountIs, tool } from 'ai';
import { openai } from '@ai-sdk/openai';
import { google } from '@ai-sdk/google';
import { z } from 'zod';
import { db } from '@/src/prisma/db';
import { getCityMartProducts, getCityMartProduct } from '@/app/actions/commerce';
import { sendWhatsAppText } from '@/lib/whatsapp';

export interface WhatsAppCartItem {
  productId: string;
  name: string;
  price: number;
  quantity: number;
  organizationId: string;
  storeName: string;
  unit?: string;
}

/**
 * Model-agnostic provider selector.
 * Configure via AI_PROVIDER ("openai" | "google") and AI_MODEL.
 */
export function resolveAgentModel() {
  const provider = (process.env.AI_PROVIDER || (process.env.OPENAI_API_KEY ? 'openai' : 'google'))
    .trim()
    .toLowerCase();

  if (provider === 'google' || provider === 'gemini') {
    const modelId = process.env.AI_MODEL || 'gemini-2.5-flash';
    return google(modelId);
  }

  const modelId = process.env.AI_MODEL || 'gpt-4o-mini';
  return openai(modelId);
}

function parseCart(raw?: string | null): WhatsAppCartItem[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export async function getOrCreateWhatsAppSession(waId: string, profileName?: string | null) {
  const cleanWaId = waId.replace(/\D/g, '');
  let session = await db.orm.public.WhatsAppSession.where({ waId: cleanWaId }).all().first();

  if (!session) {
    // Try linking to an existing Person via PHONE identifier
    let personId: string | undefined;
    try {
      const phoneIdent = await db.orm.public.PersonIdentifier.where({
        type: 'PHONE',
        normalizedValue: `+${cleanWaId}`,
      })
        .all()
        .first();
      if (phoneIdent) personId = phoneIdent.personId;
    } catch {}

    session = await db.orm.public.WhatsAppSession.create({
      waId: cleanWaId,
      personId: personId ?? null,
      profileName: profileName ?? null,
      mode: 'AI',
      cartJson: '[]',
    });
  } else if (profileName && !session.profileName) {
    await db.orm.public.WhatsAppSession.where({ id: session.id }).update({
      profileName,
    });
  }

  return session;
}

export async function handleInboundWhatsAppMessage(input: {
  waId: string;
  waMessageId: string;
  text: string;
  profileName?: string | null;
}) {
  const { waId, waMessageId, text, profileName } = input;
  const trimmedText = text.trim();
  if (!trimmedText) return;

  // 1. Deduplicate Meta webhook retries
  const existingMsg = await db.orm.public.WhatsAppMessage.where({ waMessageId }).all().first();
  if (existingMsg) {
    return { skipped: true as const, reason: 'duplicate_message' as const };
  }

  // 2. Load or create session
  const session = await getOrCreateWhatsAppSession(waId, profileName);

  // 3. Persist inbound user message
  await db.orm.public.WhatsAppMessage.create({
    sessionId: session.id,
    waMessageId,
    direction: 'INBOUND',
    role: 'user',
    content: trimmedText,
    messageType: 'text',
  });

  // 4. Respect Human Handover mode (pause automated AI replies)
  if (session.mode === 'HUMAN_HANDOVER') {
    return { skipped: true as const, reason: 'human_handover_active' as const };
  }

  // 5. Load recent conversation history for context
  const historyRows = await db.orm.public.WhatsAppMessage.where({ sessionId: session.id })
    .orderBy((m: any) => m.createdAt.desc())
    .limit(12)
    .all();

  const messages = historyRows
    .reverse()
    .filter((m: any) => m.role === 'user' || m.role === 'assistant')
    .map((m: any) => ({
      role: m.role as 'user' | 'assistant',
      content: m.content,
    }));

  let cart = parseCart(session.cartJson);
  let activeOrgId = session.activeOrgId || null;
  let handoverTriggered = false;

  const persistCart = async () => {
    await db.orm.public.WhatsAppSession.where({ id: session.id }).update({
      cartJson: JSON.stringify(cart),
      activeOrgId,
    });
  };

  // 6. Run model-agnostic AI agent with controlled CityStores tools
  const result = await generateText({
    model: resolveAgentModel(),
    stopWhen: stepCountIs(5),
    system: [
      'You are the CityStores WhatsApp AI Shopping Assistant for 9jaLive (Calabar, Nigeria).',
      'Help customers discover products, check prices and stock, manage their shopping cart, and answer product questions.',
      'Rules:',
      '1. ALWAYS use the provided tools to look up products, prices, and stock. NEVER invent prices, products, or availability.',
      '2. Prices are in Nigerian Naira (₦). Format amounts clearly (e.g. ₦15,000).',
      '3. Single-merchant cart rule: a cart can only hold items from one store at a time. If a customer tries to add from a different store, explain clearly and ask if they want to clear the current cart first.',
      '4. Keep responses concise, friendly, and formatted cleanly for WhatsApp (use *bold* for product names and prices, bullet points for lists).',
      '5. If the customer asks for a human agent or you cannot resolve their issue, call requestHumanHandover.',
      profileName ? `Customer name: ${profileName}.` : '',
    ]
      .filter(Boolean)
      .join('\n'),
    messages,
    tools: {
      searchProducts: tool({
        description:
          'Search the CityStores product catalogue by keyword, category, or maximum price.',
        inputSchema: z.object({
          query: z.string().optional().describe('Search keywords (e.g. "rice", "power bank", "iphone charger")'),
          category: z.string().optional().describe('Category name or "All"'),
          maxPrice: z.number().optional().describe('Maximum price in Naira'),
          limit: z.number().min(1).max(10).optional().default(5),
        }),
        execute: async ({ query, category, maxPrice, limit }) => {
          const all = await getCityMartProducts('calabar', category || 'All');
          const q = (query || '').trim().toLowerCase();
          const filtered = all.filter((p: any) => {
            if (maxPrice !== undefined && Number(p.price) > maxPrice) return false;
            if (q) {
              const hay = `${p.name} ${p.globalCategory || ''} ${p.categoryName || ''} ${p.brand || ''} ${p.storeName || ''}`.toLowerCase();
              const terms = q.split(/\s+/).filter(Boolean);
              if (!terms.every((t) => hay.includes(t))) return false;
            }
            return true;
          });
          return {
            totalMatches: filtered.length,
            products: filtered.slice(0, limit ?? 5).map((p: any) => ({
              id: p.id,
              name: p.name,
              price: p.price,
              stockQuantity: p.stockQuantity,
              storeName: p.storeName,
              organizationId: p.organizationId,
              category: p.globalCategory || p.categoryName,
              area: p.area,
            })),
          };
        },
      }),

      getProductDetails: tool({
        description: 'Get full details, description, variations, and stock for a specific product ID.',
        inputSchema: z.object({
          productId: z.string(),
        }),
        execute: async ({ productId }) => {
          const detail = await getCityMartProduct(productId);
          if (!detail) return { found: false };
          return {
            found: true,
            id: detail.id,
            name: detail.name,
            price: detail.price,
            compareAtPrice: detail.compareAtPrice,
            description: detail.description,
            stockQuantity: detail.stockQuantity,
            storeName: detail.storeName,
            organizationId: detail.organizationId,
            variants: (detail.variants || []).map((v: any) => ({
              id: v.id,
              name: v.name,
              price: v.price,
              stockQuantity: v.stockQuantity,
            })),
          };
        },
      }),

      addToCart: tool({
        description: 'Add a product to the customer WhatsApp shopping cart.',
        inputSchema: z.object({
          productId: z.string(),
          quantity: z.number().int().min(1).max(50).default(1),
        }),
        execute: async ({ productId, quantity }) => {
          const detail = await getCityMartProduct(productId);
          if (!detail) return { success: false, error: 'Product not found.' };
          if ((detail.stockQuantity ?? 0) < quantity) {
            return {
              success: false,
              error: `Only ${detail.stockQuantity ?? 0} unit(s) available in stock.`,
            };
          }

          if (activeOrgId && activeOrgId !== detail.organizationId && cart.length > 0) {
            return {
              success: false,
              error: `Your cart already has items from ${cart[0].storeName}. Clear the cart first before ordering from ${detail.storeName || 'another store'}.`,
            };
          }

          activeOrgId = detail.organizationId;
          const existing = cart.find((c) => c.productId === detail.id);
          if (existing) {
            existing.quantity += quantity;
            existing.price = Number(detail.price);
          } else {
            cart.push({
              productId: detail.id,
              name: detail.name,
              price: Number(detail.price),
              quantity,
              organizationId: detail.organizationId,
              storeName: detail.storeName || 'CityStores Merchant',
              unit: detail.unit || 'ea',
            });
          }

          await persistCart();
          const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
          return { success: true, cart, subtotal };
        },
      }),

      updateCartQuantity: tool({
        description: 'Update the quantity of an item already in the cart (set 0 to remove).',
        inputSchema: z.object({
          productId: z.string(),
          quantity: z.number().int().min(0).max(50),
        }),
        execute: async ({ productId, quantity }) => {
          if (quantity === 0) {
            cart = cart.filter((c) => c.productId !== productId);
          } else {
            const item = cart.find((c) => c.productId === productId);
            if (!item) return { success: false, error: 'Item not in cart.' };
            item.quantity = quantity;
          }
          if (cart.length === 0) activeOrgId = null;
          await persistCart();
          const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
          return { success: true, cart, subtotal };
        },
      }),

      clearCart: tool({
        description: 'Remove all items from the customer cart.',
        inputSchema: z.object({}),
        execute: async () => {
          cart = [];
          activeOrgId = null;
          await persistCart();
          return { success: true, cart: [], subtotal: 0 };
        },
      }),

      viewCart: tool({
        description: 'View current items and subtotal in the customer cart.',
        inputSchema: z.object({}),
        execute: async () => {
          const subtotal = cart.reduce((sum, item) => sum + item.price * item.quantity, 0);
          return { cart, subtotal, itemCount: cart.reduce((s, i) => s + i.quantity, 0) };
        },
      }),

      requestHumanHandover: tool({
        description: 'Escalate the conversation to a human support representative and pause AI replies.',
        inputSchema: z.object({
          reason: z.string().describe('Short summary of why human help is needed'),
        }),
        execute: async ({ reason }) => {
          handoverTriggered = true;
          await db.orm.public.WhatsAppSession.where({ id: session.id }).update({
            mode: 'HUMAN_HANDOVER',
            metadata: JSON.stringify({ handoverReason: reason, handoverAt: new Date().toISOString() }),
          });
          return { escalated: true, reason };
        },
      }),
    },
  });

  const replyText =
    result.text?.trim() ||
    (handoverTriggered
      ? 'I have transferred your conversation to a human support agent. Someone will be with you shortly.'
      : 'Sorry, I could not process that request. Please try rephrasing what you are looking for.');

  // 7. Save outbound reply & send via WhatsApp Cloud API
  await db.orm.public.WhatsAppMessage.create({
    sessionId: session.id,
    direction: 'OUTBOUND',
    role: 'assistant',
    content: replyText,
    messageType: 'text',
  });

  await sendWhatsAppText(waId, replyText);

  return { sent: true as const, replyText };
}

import crypto from 'crypto';

/**
 * WhatsApp integration for CityOS.
 * Provides WhatsApp Cloud API order notifications (Retail),
 * conversational shopping agent messaging, and deep link generation.
 */

type WhatsAppOrderItem = {
  name: string;
  quantity: number;
  unitPrice: number;
};

export function formatWhatsAppNumber(phone?: string | null): string {
  if (!phone) return '';
  const digits = phone.replace(/[^0-9]/g, '');
  if (digits.startsWith('0') && digits.length === 11) {
    return '234' + digits.slice(1);
  }
  if (digits.startsWith('234')) {
    return digits;
  }
  return digits;
}

function normalizeWhatsAppPhone(phone: string): string | null {
  const digits = phone.replace(/\D/g, '');
  if (!digits) return null;
  if (phone.trim().startsWith('+')) return digits;
  if (digits.startsWith('0')) return `234${digits.slice(1)}`;
  return digits;
}

export async function sendWhatsAppOrderNotification(input: {
  phone?: string | null;
  orderId: string;
  storeName?: string | null;
  items: WhatsAppOrderItem[];
  totalAmount: number;
  currencySymbol?: string | null;
}) {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!accessToken || !phoneNumberId || !input.phone) return { sent: false as const, reason: 'not_configured' as const };

  const recipient = normalizeWhatsAppPhone(input.phone);
  if (!recipient) return { sent: false as const, reason: 'invalid_phone' as const };

  const symbol = input.currencySymbol ?? '₦';
  const lines = input.items.map((item) => `${item.quantity} x ${item.name} - ${symbol}${item.unitPrice.toFixed(2)}`);
  const body = [
    `Order confirmed${input.storeName ? ` at ${input.storeName}` : ''}.`,
    `Order #${input.orderId.slice(0, 8).toUpperCase()}`,
    ...lines,
    `Total: ${symbol}${input.totalAmount.toFixed(2)}`,
    'Thank you for shopping with us.',
  ].join('\n');

  const version = process.env.WHATSAPP_API_VERSION ?? 'v20.0';
  const response = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: recipient,
      type: 'text',
      text: { preview_url: false, body },
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => 'Unknown WhatsApp API error');
    throw new Error(`WhatsApp API request failed (${response.status}): ${detail.slice(0, 300)}`);
  }

  return { sent: true as const };
}

export function buildWhatsAppServiceUrl(params: {
  phone: string;
  orgName: string;
  serviceName: string;
  price?: number;
  date?: string;
  timeSlot?: string;
  address?: string;
  notes?: string;
}): string {
  const cleanPhone = formatWhatsAppNumber(params.phone);
  const lines: string[] = [
    `👋 Hello ${params.orgName}!`,
    ``,
    `I would like to book your service via *9jaLive*:`,
    `🛠️ *Service:* ${params.serviceName}`,
  ];

  if (params.price && params.price > 0) {
    lines.push(`💰 *Fee:* ₦${params.price.toLocaleString()}`);
  }

  if (params.date) {
    lines.push(`📅 *Preferred Date:* ${params.date} (${params.timeSlot || 'Anytime'})`);
  }
  if (params.address) {
    lines.push(`📍 *Service Location:* ${params.address}`);
  } else {
    lines.push(`📍 *Location:* Provider's Hub / Workshop`);
  }
  if (params.notes) {
    lines.push(`📝 *Notes/Issues:* ${params.notes}`);
  }

  lines.push(``);
  lines.push(`Please confirm your availability and booking details. Thank you!`);

  const text = lines.join('\n');
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
}

export function buildWhatsAppInquiryUrl(params: {
  phone: string;
  orgName: string;
  cityName?: string;
}): string {
  const cleanPhone = formatWhatsAppNumber(params.phone);
  const text = `👋 Hello ${params.orgName}! I found your business on 9jaLive ${
    params.cityName ? `(${params.cityName})` : ''
  } and would like to inquire about your services.`;
  return `https://wa.me/${cleanPhone}?text=${encodeURIComponent(text)}`;
}

/**
 * Verify Meta WhatsApp Cloud API webhook X-Hub-Signature-256 header.
 * Fails closed if WHATSAPP_APP_SECRET is set and signature is missing/invalid.
 */
export function verifyWhatsAppSignature(rawBody: string, signatureHeader: string | null): boolean {
  const appSecret = process.env.WHATSAPP_APP_SECRET;
  if (!appSecret) {
    // Allow local dev when WHATSAPP_APP_SECRET is not configured
    return process.env.NODE_ENV !== 'production';
  }
  if (!signatureHeader || !signatureHeader.startsWith('sha256=')) {
    return false;
  }
  const expected =
    'sha256=' + crypto.createHmac('sha256', appSecret).update(rawBody, 'utf8').digest('hex');
  try {
    return crypto.timingSafeEqual(Buffer.from(signatureHeader), Buffer.from(expected));
  } catch {
    return false;
  }
}

async function postWhatsAppCloudMessage(payload: Record<string, unknown>) {
  const accessToken = process.env.WHATSAPP_ACCESS_TOKEN;
  const phoneNumberId = process.env.WHATSAPP_PHONE_NUMBER_ID;
  if (!accessToken || !phoneNumberId) {
    return { sent: false as const, reason: 'not_configured' as const };
  }

  const version = process.env.WHATSAPP_API_VERSION ?? 'v20.0';
  const response = await fetch(`https://graph.facebook.com/${version}/${phoneNumberId}/messages`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${accessToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      ...payload,
    }),
  });

  if (!response.ok) {
    const detail = await response.text().catch(() => 'Unknown WhatsApp API error');
    throw new Error(`WhatsApp API request failed (${response.status}): ${detail.slice(0, 300)}`);
  }

  const data = await response.json().catch(() => ({}));
  return { sent: true as const, messageId: data?.messages?.[0]?.id as string | undefined };
}

export async function sendWhatsAppText(to: string, body: string) {
  const recipient = normalizeWhatsAppPhone(to);
  if (!recipient) return { sent: false as const, reason: 'invalid_phone' as const };
  return postWhatsAppCloudMessage({
    to: recipient,
    type: 'text',
    text: { preview_url: false, body: body.slice(0, 4096) },
  });
}

export async function sendWhatsAppImage(to: string, imageUrl: string, caption?: string) {
  const recipient = normalizeWhatsAppPhone(to);
  if (!recipient) return { sent: false as const, reason: 'invalid_phone' as const };
  return postWhatsAppCloudMessage({
    to: recipient,
    type: 'image',
    image: {
      link: imageUrl,
      ...(caption ? { caption: caption.slice(0, 1024) } : {}),
    },
  });
}

export async function sendWhatsAppInteractiveButtons(
  to: string,
  bodyText: string,
  buttons: Array<{ id: string; title: string }>
) {
  const recipient = normalizeWhatsAppPhone(to);
  if (!recipient) return { sent: false as const, reason: 'invalid_phone' as const };
  return postWhatsAppCloudMessage({
    to: recipient,
    type: 'interactive',
    interactive: {
      type: 'button',
      body: { text: bodyText.slice(0, 1024) },
      action: {
        buttons: buttons.slice(0, 3).map((b) => ({
          type: 'reply',
          reply: {
            id: b.id.slice(0, 256),
            title: b.title.slice(0, 20),
          },
        })),
      },
    },
  });
}

export async function sendWhatsAppInteractiveList(
  to: string,
  bodyText: string,
  buttonText: string,
  sections: Array<{
    title: string;
    rows: Array<{ id: string; title: string; description?: string }>;
  }>
) {
  const recipient = normalizeWhatsAppPhone(to);
  if (!recipient) return { sent: false as const, reason: 'invalid_phone' as const };
  return postWhatsAppCloudMessage({
    to: recipient,
    type: 'interactive',
    interactive: {
      type: 'list',
      body: { text: bodyText.slice(0, 1024) },
      action: {
        button: buttonText.slice(0, 20),
        sections: sections.slice(0, 10).map((s) => ({
          title: s.title.slice(0, 24),
          rows: s.rows.slice(0, 10).map((r) => ({
            id: r.id.slice(0, 200),
            title: r.title.slice(0, 24),
            ...(r.description ? { description: r.description.slice(0, 72) } : {}),
          })),
        })),
      },
    },
  });
}

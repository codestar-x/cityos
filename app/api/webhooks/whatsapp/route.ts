import { NextRequest, NextResponse, after } from 'next/server';
import { verifyWhatsAppSignature } from '@/lib/whatsapp';
import { handleInboundWhatsAppMessage } from '@/lib/whatsapp-agent';

/**
 * Meta WhatsApp Cloud API Webhook Verification (GET)
 */
export async function GET(req: NextRequest) {
  const { searchParams } = new URL(req.url);
  const mode = searchParams.get('hub.mode');
  const token = searchParams.get('hub.verify_token');
  const challenge = searchParams.get('hub.challenge');

  const expectedToken = process.env.WHATSAPP_VERIFY_TOKEN;
  if (mode === 'subscribe' && expectedToken && token === expectedToken && challenge) {
    return new NextResponse(challenge, { status: 200 });
  }

  return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
}

/**
 * Meta WhatsApp Cloud API Inbound Webhook (POST)
 * Returns 200 OK immediately and processes AI + tool calls asynchronously via Next.js `after()`.
 */
export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get('x-hub-signature-256');

  if (!verifyWhatsAppSignature(rawBody, signature)) {
    return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
  }

  let payload: any;
  try {
    payload = JSON.parse(rawBody);
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 });
  }

  const entries = Array.isArray(payload?.entry) ? payload.entry : [];
  const inboundTasks: Array<{
    waId: string;
    waMessageId: string;
    text: string;
    profileName?: string | null;
  }> = [];

  for (const entry of entries) {
    const changes = Array.isArray(entry?.changes) ? entry.changes : [];
    for (const change of changes) {
      const value = change?.value;
      const contacts = Array.isArray(value?.contacts) ? value.contacts : [];
      const messages = Array.isArray(value?.messages) ? value.messages : [];

      for (const msg of messages) {
        const waId = msg?.from;
        const waMessageId = msg?.id;
        if (!waId || !waMessageId) continue;

        let text = '';
        if (msg.type === 'text') {
          text = msg.text?.body || '';
        } else if (msg.type === 'interactive') {
          text =
            msg.interactive?.button_reply?.title ||
            msg.interactive?.list_reply?.title ||
            msg.interactive?.button_reply?.id ||
            msg.interactive?.list_reply?.id ||
            '';
        }

        if (!text.trim()) continue;

        const contact = contacts.find((c: any) => c.wa_id === waId);
        inboundTasks.push({
          waId,
          waMessageId,
          text,
          profileName: contact?.profile?.name ?? null,
        });
      }
    }
  }

  if (inboundTasks.length > 0) {
    after(async () => {
      for (const task of inboundTasks) {
        try {
          await handleInboundWhatsAppMessage(task);
        } catch (err) {
          console.error('[WhatsApp Webhook] Error processing inbound message:', err);
        }
      }
    });
  }

  return NextResponse.json({ received: true }, { status: 200 });
}

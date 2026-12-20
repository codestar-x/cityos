import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'crypto';
import { verifyWhatsAppSignature, formatWhatsAppNumber } from './whatsapp';
import { resolveAgentModel } from './whatsapp-agent';

test('WhatsApp AI Shopping Agent - Phase 1 Unit Suite', async (t) => {
  await t.test('1. formatWhatsAppNumber normalizes Nigerian numbers', () => {
    assert.equal(formatWhatsAppNumber('08012345678'), '2348012345678');
    assert.equal(formatWhatsAppNumber('+234 801 234 5678'), '2348012345678');
    assert.equal(formatWhatsAppNumber('2348012345678'), '2348012345678');
    assert.equal(formatWhatsAppNumber(null), '');
  });

  await t.test('2. verifyWhatsAppSignature validates HMAC SHA-256 signatures', () => {
    const prevSecret = process.env.WHATSAPP_APP_SECRET;
    process.env.WHATSAPP_APP_SECRET = 'test_app_secret_123';
    const body = JSON.stringify({ entry: [] });
    const validSig =
      'sha256=' + crypto.createHmac('sha256', 'test_app_secret_123').update(body, 'utf8').digest('hex');

    assert.equal(verifyWhatsAppSignature(body, validSig), true);
    assert.equal(verifyWhatsAppSignature(body, 'sha256=deadbeef'), false);
    assert.equal(verifyWhatsAppSignature(body, null), false);

    if (prevSecret === undefined) delete process.env.WHATSAPP_APP_SECRET;
    else process.env.WHATSAPP_APP_SECRET = prevSecret;
  });

  await t.test('3. resolveAgentModel switches cleanly between OpenAI and Google', () => {
    const prevProvider = process.env.AI_PROVIDER;
    const prevModel = process.env.AI_MODEL;

    process.env.AI_PROVIDER = 'openai';
    process.env.AI_MODEL = 'gpt-4o-mini';
    const openaiModel = resolveAgentModel() as any;
    assert.equal(openaiModel.modelId, 'gpt-4o-mini');

    process.env.AI_PROVIDER = 'google';
    process.env.AI_MODEL = 'gemini-2.5-flash';
    const googleModel = resolveAgentModel() as any;
    assert.equal(googleModel.modelId, 'gemini-2.5-flash');

    if (prevProvider === undefined) delete process.env.AI_PROVIDER;
    else process.env.AI_PROVIDER = prevProvider;
    if (prevModel === undefined) delete process.env.AI_MODEL;
    else process.env.AI_MODEL = prevModel;
  });
});

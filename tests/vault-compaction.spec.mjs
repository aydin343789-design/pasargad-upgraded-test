import { test, expect } from '@playwright/test';

test('large vault media moves to IndexedDB and is restored without bloating localStorage', async ({ page }) => {
  await page.goto('/');
  const result = await page.evaluate(async () => {
    const { compactVaultState, hydrateVaultState, hasVaultReferences } = await import('/src/core/vaultMedia.ts');
    const largeData = `data:image/jpeg;base64,${'A'.repeat(120_000)}`;
    const largeWire = `GEREH1:${'B'.repeat(120_000)}`;
    const message = {
      id: 'large-message', chatId: 'chat', senderId: 'me', senderName: 'me', outgoing: true,
      text: 'large attachment', timestamp: Date.now(), status: 'queued', transport: 'manual',
      media: { kind: 'image', name: 'large.jpg', mimeType: 'image/jpeg', sizeBytes: 90000, chunkCount: 1, chunkSize: 1000, sha256Hex: '', dataUrl: largeData },
      proof: { wirePacket: largeWire, protocol: 'local-vault', cipher: 'ChaCha20-Poly1305', envelopeId: 'env', mailboxTag: 'box', ciphertextPreviewHex: '', totalBytes: largeWire.length, transportUsed: 'manual', sealedSenderHidden: true },
    };
    const state = { messages: { chat: Array.from({ length: 8 }, (_, i) => ({ ...message, id: `message-${i}` })) } };
    const originalSize = JSON.stringify(state).length;
    const compact = compactVaultState(state);
    const compactSize = JSON.stringify(compact).length;
    const hasReferences = hasVaultReferences(compact);
    const restored = await hydrateVaultState(compact);
    return {
      originalSize,
      compactSize,
      hasReferences,
      restoredDataLength: restored.messages.chat[0].media.dataUrl.length,
      restoredWireLength: restored.messages.chat[0].proof.wirePacket.length,
      restoredReferences: hasVaultReferences(restored),
    };
  });

  expect(result.hasReferences).toBe(true);
  expect(result.compactSize).toBeLessThan(result.originalSize / 2);
  expect(result.restoredDataLength).toBeGreaterThan(100_000);
  expect(result.restoredWireLength).toBeGreaterThan(100_000);
  expect(result.restoredReferences).toBe(false);
});

// The frame head, read the cheap way, says what yjs's own parser says.
import { describe, expect, test } from 'vitest';
import * as Y from 'yjs';
import { soleClientOf } from '../src/modules/realtime/realtime.js';

// yjs's own answer: the clients an update carries, as the keys of the state vector it parses to
const clientsOf = (update: Uint8Array) => [...Y.parseUpdateMeta(update).to.keys()];

describe('soleClientOf', () => {
  test('the update of one client at work', () => {
    const doc = new Y.Doc();
    let update: Uint8Array | null = null;
    doc.on('update', (u) => {
      update = u;
    });
    for (let i = 0; i < 50; i++) {
      doc.getText('text').insert(0, `keystroke ${i} `);
      const clients = clientsOf(update!);
      expect(clients).toEqual([doc.clientID]);
      expect(soleClientOf(update!)).toBe(doc.clientID);
    }
  });

  test('an update that carries several clients: said so, by null', () => {
    const a = new Y.Doc();
    const b = new Y.Doc();
    a.getText('text').insert(0, 'from a');
    b.getText('text').insert(0, 'from b');
    const merged = Y.mergeUpdates([Y.encodeStateAsUpdate(a), Y.encodeStateAsUpdate(b)]);
    expect(clientsOf(merged).sort()).toEqual([a.clientID, b.clientID].sort());
    expect(soleClientOf(merged)).toBeNull();
  });

  test('a state update of one whole client, and of none', () => {
    const doc = new Y.Doc();
    doc.getText('text').insert(0, 'whole');
    const whole = Y.encodeStateAsUpdate(doc);
    expect(clientsOf(whole)).toEqual([doc.clientID]);
    expect(soleClientOf(whole)).toBe(doc.clientID);
    // the empty update carries no client: the count is nought
    const empty = Y.encodeStateAsUpdate(new Y.Doc());
    expect(clientsOf(empty)).toEqual([]);
    expect(soleClientOf(empty)).toBeNull();
  });

  test('garbage does not throw', () => {
    expect(typeof soleClientOf(new Uint8Array([255, 255]))).toBe('object');
  });
});

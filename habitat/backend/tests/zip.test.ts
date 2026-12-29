// Fidelity Step 7 — the ZIP helper: CRC-32 against the known vector,
// and a create/read round-trip including deflated, stored, empty, and
// nested entries.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crc32, createZip, readZip } from '../src/zip';

test('zip: crc32 matches the standard check value', () => {
  assert.equal(crc32(Buffer.from('123456789', 'utf8')), 0xcbf43926);
  assert.equal(crc32(Buffer.alloc(0)), 0);
});

test('zip: round-trips entries byte-exactly', () => {
  const big = Buffer.alloc(5000);
  for (let i = 0; i < big.length; i++) big[i] = i % 7; // highly compressible → deflate path
  const entries = [
    { name: 'space.yaml', data: Buffer.from('title: Home\n', 'utf8') },
    { name: 'widgets/clock/widget.ts', data: big },
    { name: 'empty.txt', data: Buffer.alloc(0) },
    { name: 'random.bin', data: Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 137) % 251)) },
  ];
  const zip = createZip(entries);
  assert.equal(zip.readUInt32LE(0), 0x04034b50, 'starts with a local header');
  const back = readZip(zip);
  assert.equal(back.length, entries.length);
  for (let i = 0; i < entries.length; i++) {
    assert.equal(back[i].name, entries[i].name);
    assert.ok(back[i].data.equals(entries[i].data), `${entries[i].name} survives the round-trip`);
  }
  assert.throws(() => readZip(Buffer.from('not a zip at all')), /not a zip/);
});
